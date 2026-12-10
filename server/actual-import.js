'use strict';

// Import a full Actual Budget export (the .zip from Settings > Export).
// The zip holds db.sqlite and metadata.json. We read the zip with zlib,
// query the database with node:sqlite when available (Node 22.5+) or the
// sqlite3 command line tool otherwise, and map it to an Envelo budget.
//
// The file comes from a user, and SQLite runs whatever its schema says, so the
// server never reads it on its own event loop: importActualZip runs the work
// in a separate Node process (actual-import-worker.js) with a time limit and
// a memory limit, and kills that process, and any sqlite3 it started, when
// either is reached. Before reading, the worker checks that each table it
// reads is a plain table (not a view, a virtual table or one with computed
// columns) and not absurdly large.
//
// What the sandbox does and does not do: with node:sqlite, and a Node that
// has the permission model, the worker's own JavaScript may read only the
// server's code folder and its own temp folder and write only that temp
// folder, so a bug in this file's JavaScript cannot open secret.key or
// db.json. It does NOT confine SQLite: that is native code, which Node's
// checks do not cover (ATTACH can reach other files, and a memory-safety bug
// in SQLite bypasses the model altogether). Real isolation of the SQLite
// reader needs a separate user or an OS sandbox. With the sqlite3 command
// (what the installer's Node 18/20 uses) the worker has to start a process,
// which the model would forbid, so there the worker is limited by time,
// memory, a cleaned environment and fixed sqlite3 arguments only.

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFile, execFileSync, spawn } = require('node:child_process');

const newId = () => crypto.randomUUID();
const MB = 1024 * 1024;

// Limits for one import. A real Actual export of many years is a few MB with
// tens of thousands of rows, and the budget it makes must fit the 50 MB that
// the server saves (an import that size needs about 500 MB), so these leave
// a margin.
const IMPORT_TIMEOUT_MS = 60 * 1000;
const IMPORT_MAX_MEMORY_MB = 640; // the worker process as a whole
const SQLITE_MAX_HEAP = 128 * MB; // what the sqlite3 command itself may allocate
const MAX_ROWS = 1000000; // per table
const MAX_RESULT_BYTES = 64 * MB; // the budget JSON the worker sends back
const MAX_RUNNING = 2; // imports at the same time, server-wide
const RESULT_START = '{"budget":'; // how the worker's answer begins when it worked
const RESULT_HEAD = Buffer.from(RESULT_START);
const WORKER = path.join(__dirname, 'actual-import-worker.js');
// Each import works in its own folder, made with mkdtemp from this prefix
// (six letters and digits follow). The server removes the ones a stop left.
const TEMP_PREFIX = 'envelo-actual-';
const WORKER_FAILED = 3; // the worker's exit code when it reports an error

const TOO_LARGE = 'This file is too large to import.';
const TOO_LONG = 'The import took too long and was stopped. Check that the file is the export from Actual (Settings > Export data).';
const TOO_MUCH_MEMORY = 'The import needed more memory than the server allows and was stopped.';
const BUSY = 'Another Actual import is running on this server. Try again in a minute.';
const BUSY_OWN = 'You already have an Actual import running. Wait for it to finish, or close it and try again in a minute.';
const notPlain = (table) => `This file does not look like an Actual export (${table} is not a plain table), so Envelo did not read it.`;

// Return the bytes of one file in a zip, or null if it is not there.
// An Actual budget is a few MB; anything that unpacks to more than this is
// refused before it can fill the memory (a "zip bomb").
const MAX_UNPACKED = 200 * 1024 * 1024;

function readZipEntry(buf, wanted) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This file is not a zip archive.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('The zip archive is damaged.');
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const declaredSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name !== wanted && !name.endsWith(`/${wanted}`)) continue;

    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('The zip archive is damaged.');
    const start = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    if (declaredSize > MAX_UNPACKED) throw new Error('This file is too large to import.');
    const data = buf.subarray(start, start + compressedSize);
    if (method === 0) return data;
    if (method === 8) {
      // The declared size can lie, so the unpacking itself is capped too.
      try {
        return zlib.inflateRawSync(data, { maxOutputLength: MAX_UNPACKED });
      } catch (err) {
        if (err.code === 'ERR_BUFFER_TOO_LARGE' || /larger than|too large/i.test(err.message)) throw new Error('This file is too large to import.');
        throw new Error('The zip archive is damaged.');
      }
    }
    throw new Error('The zip uses a compression method Envelo cannot read.');
  }
  return null;
}

// Run queries against a SQLite file. Missing tables return no rows, so older
// and newer Actual versions both work. Functions in the file's schema may only
// be harmless ones (trusted_schema off). The sqlite3 command's own memory is
// capped (hard_heap_limit) and it is killed when the deadline passes.
function openDatabase(file, engine, { deadline = Infinity } = {}) {
  let sqlite = null;
  if (engine !== 'cli') {
    try {
      // node:sqlite exists from Node 22.5. Older Node falls back to the CLI.
      sqlite = require('node:sqlite');
    } catch {
      sqlite = null;
    }
  }
  if (sqlite && engine !== 'cli') {
    const db = new sqlite.DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA trusted_schema = OFF');
    // No heap limit here: the SQLite built into Node is compiled without
    // memory statistics, so PRAGMA hard_heap_limit does nothing. The memory
    // of this process is capped by the server (resident size, and the
    // out-of-memory preference) and the database is at most MAX_UNPACKED.
    return {
      all(sql) {
        try {
          return db.prepare(sql).all();
        } catch (err) {
          if (/no such table/i.test(err.message)) return [];
          throw err;
        }
      },
      close: () => db.close(),
    };
  }
  return {
    all(sql) {
      try {
        // The shell already has trusted_schema off; the heap limit is set
        // with its result sent to /dev/null so only the query's JSON is printed.
        const args = ['-readonly', '-json', '-cmd', '.output /dev/null', '-cmd', `PRAGMA hard_heap_limit=${SQLITE_MAX_HEAP}`, '-cmd', '.output', file, sql];
        const out = execFileSync('sqlite3', args, {
          encoding: 'utf8',
          maxBuffer: 256 * MB,
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: Number.isFinite(deadline) ? Math.max(1, deadline - Date.now()) : 0,
          killSignal: 'SIGKILL',
        });
        return out.trim() ? JSON.parse(out) : [];
      } catch (err) {
        if (err.code === 'ENOENT') {
          throw new Error('The server needs SQLite to read Actual files. Run `update` in the container to install it.');
        }
        if (err.code === 'ETIMEDOUT') throw new Error(TOO_LONG);
        if (err.code === 'ENOBUFS') throw new Error(TOO_LARGE);
        if (/out of memory/i.test(String(err.stderr))) throw new Error(TOO_MUCH_MEMORY);
        if (/no such table/i.test(String(err.stderr || err.message))) return [];
        throw new Error('Could not read the Actual database.');
      }
    },
    close() {},
  };
}

// The tables the import reads, by their key in the rows actualToEnvelo takes.
const TABLES = {
  accounts: 'accounts',
  groups: 'category_groups',
  categories: 'categories',
  categoryMapping: 'category_mapping',
  payees: 'payees',
  payeeMapping: 'payee_mapping',
  transactions: 'transactions',
  budgets: 'zero_budgets',
  budgetMonths: 'zero_budget_months',
};

// Refuse a crafted file before reading it: a view, virtual table or computed
// column under one of those names would run the file's own SQL when read (an
// endless recursive view hangs SQLite), anything else under them (a trigger)
// has no place in an export, and absurd row counts would only fill the
// memory. Names are compared without case, as SQLite does.
function checkTables(db, maxRows) {
  const wanted = new Set(Object.values(TABLES));
  const present = [];
  for (const o of db.all('SELECT type, name, sql FROM sqlite_master')) {
    const name = String(o.name).toLowerCase();
    if (!wanted.has(name)) continue;
    if (o.type !== 'table' || /^\s*create\s+virtual\b/i.test(String(o.sql))) throw new Error(notPlain(name));
    present.push(name);
  }
  if (!present.length) return;
  // One query for all, so the sqlite3 command starts only once.
  const sql = present.map((t) => `SELECT '${t}' AS t, (SELECT count(*) FROM "${t}") AS n, `
    + `(SELECT count(*) FROM pragma_table_xinfo('${t}') WHERE hidden <> 0) AS computed`).join(' UNION ALL ');
  for (const { t, n, computed } of db.all(sql)) {
    if (Number(computed)) throw new Error(notPlain(t));
    if (Number(n) > maxRows) throw new Error(`This file is too large to import (${t} has more than ${maxRows.toLocaleString('en')} rows).`);
  }
}

const live = (r) => !Number(r.tombstone);
const flag = (v) => v === true || v === 1 || v === '1' || v === 'true';

function intDate(n) {
  const s = String(n);
  if (!/^\d{8}$/.test(s)) return null;
  const y = Number(s.slice(0, 4)); const m = Number(s.slice(4, 6)); const d = Number(s.slice(6, 8));
  if (m < 1 || m > 12 || d < 1 || new Date(Date.UTC(y, m - 1, d)).getUTCMonth() !== m - 1) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

// Text cut to the lengths the budget check accepts, so an import never
// produces a budget that can't be saved.
const cut = (v, max) => String(v || '').slice(0, max);

function intMonth(n) {
  const s = String(n);
  if (!/^\d{6}$/.test(s)) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}`;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
function nextMonth(m) {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${String(y + 1).padStart(4, '0')}-01` : `${m.slice(0, 5)}${String(mo + 1).padStart(2, '0')}`;
}

// Map rows read from Actual's tables to an Envelo budget.
function actualToEnvelo(rows, { currency = 'EUR' } = {}) {
  const budget = {
    version: 1, currency, accounts: [], envelopes: [], transactions: [], assignments: {}, recurring: [],
  };
  const summary = {
    accounts: 0, offBudgetAccounts: 0, envelopes: 0, transactions: 0, transfers: 0, months: 0,
    uncategorized: 0,
  };

  // Accounts, on and off budget. Off-budget accounts (mortgage, investments)
  // keep their balance but never touch Ready to Assign or envelopes.
  const accountIds = new Map();
  const offBudget = new Set();
  for (const a of rows.accounts.filter(live)) {
    const id = newId();
    accountIds.set(a.id, id);
    const off = flag(a.offbudget);
    if (off) offBudget.add(a.id);
    budget.accounts.push({ id, name: cut(a.name || 'Account', 200), offBudget: off, reconciledAt: null, reconciledBalance: null });
  }
  summary.accounts = budget.accounts.length;
  summary.offBudgetAccounts = offBudget.size;

  // Categories: expense categories become envelopes; income ones feed Ready to Assign.
  const groups = new Map(rows.groups.map((g) => [g.id, g]));
  const categoryMap = new Map(rows.categoryMapping.map((m) => [m.id, m.transferId]));
  const resolveCategory = (id) => (id && categoryMap.has(id) ? categoryMap.get(id) : id);
  const envelopeIds = new Map();
  const incomeCategories = new Set();
  for (const c of rows.categories.filter(live)) {
    const group = groups.get(c.cat_group);
    if (flag(c.is_income) || (group && flag(group.is_income))) {
      incomeCategories.add(c.id);
      continue;
    }
    const id = newId();
    envelopeIds.set(c.id, id);
    budget.envelopes.push({ id, name: cut(c.name || 'Envelope', 200), group: group ? cut(group.name, 200) || 'General' : 'General', target: null });
  }
  let uncategorizedId = null;
  const uncategorized = () => {
    if (!uncategorizedId) {
      uncategorizedId = newId();
      budget.envelopes.push({ id: uncategorizedId, name: 'Uncategorized', group: 'Imported', target: null });
    }
    return uncategorizedId;
  };

  // Payees
  const payeeMap = new Map(rows.payeeMapping.map((m) => [m.id, m.targetId]));
  const payees = new Map(rows.payees.map((p) => [p.id, p]));
  const payeeName = (id) => {
    const p = payees.get(payeeMap.get(id) || id);
    return p && p.name ? String(p.name) : '';
  };

  // Transactions. Split parents are skipped; their children carry the amounts.
  const all = rows.transactions.filter(live);
  const byId = new Map(all.map((t) => [t.id, t]));
  for (const t of all) {
    if (flag(t.isParent) || flag(t.is_parent)) continue;
    const accountId = accountIds.get(t.acct);
    if (!accountId) continue; // account was deleted in Actual
    const date = intDate(t.date);
    const amount = Number(t.amount);
    if (!date || !Number.isInteger(amount) || amount === 0) continue;
    const parent = t.parent_id ? byId.get(t.parent_id) : null;
    const tx = {
      id: newId(),
      date,
      payee: flag(t.starting_balance_flag) ? 'Starting balance' : cut(payeeName(t.description || (parent && parent.description)), 500),
      note: cut(t.notes, 2000),
      amount,
      envelopeId: null,
      accountId,
      importKey: `actual:${t.id}`,
    };
    if (flag(t.reconciled)) tx.reconciled = true;

    const other = t.transferred_id ? byId.get(t.transferred_id) : null;
    const isTransfer = !!(other && accountIds.has(other.acct));
    if (isTransfer) {
      // Both legs share an id.
      tx.transferId = `actual:${[t.id, other.id].sort().join(':')}`;
      tx.toAccountId = accountIds.get(other.acct);
      summary.transfers++;
    }
    if (offBudget.has(t.acct)) {
      tx.envelopeId = null; // off-budget: no envelopes
    } else if (isTransfer && !offBudget.has(other.acct)) {
      tx.envelopeId = null; // between two on-budget accounts: budget-neutral
    } else {
      // On-budget spending or income, including transfers to or from an
      // off-budget account (Actual categorizes those on the budget side).
      const cat = resolveCategory(t.category);
      if (cat && envelopeIds.has(cat)) {
        tx.envelopeId = envelopeIds.get(cat);
      } else if ((cat && incomeCategories.has(cat)) || (!cat && amount > 0)) {
        tx.envelopeId = null; // income
      } else {
        tx.envelopeId = uncategorized();
        summary.uncategorized++;
      }
    }
    budget.transactions.push(tx);
  }
  summary.transactions = budget.transactions.length;
  summary.transfers = Math.round(summary.transfers / 2);

  // Budgeted amounts per month (envelope budgeting is stored in zero_budgets).
  const months = new Set();
  const envelopeById = new Map(budget.envelopes.map((e) => [e.id, e]));
  const carryMonths = new Map(); // envelope id -> Set of months that carry
  let lastMonth = null; // the last month the file has rows or transactions for
  for (const t of budget.transactions) if (!lastMonth || t.date.slice(0, 7) > lastMonth) lastMonth = t.date.slice(0, 7);
  for (const z of rows.budgets) {
    const month = intMonth(z.month);
    // A merged category's own rows are not counted: Actual's sheet reads only
    // a live category's own row (the merge already moved the balance into the
    // target's row), so adding the old rows would count that money twice.
    const envId = envelopeIds.get(z.category);
    const amount = Number(z.amount);
    if (month && MONTH_RE.test(month) && (!lastMonth || month > lastMonth)) lastMonth = month;
    // Actual's "rollover overspending" is a flag on each month's row: that
    // month's overspending stays in the category. Only the category's own
    // rows count (Actual does not read a merged category's).
    const own = envelopeIds.get(z.category);
    if (own && month && MONTH_RE.test(month) && flag(z.carryover)) {
      if (!carryMonths.has(own)) carryMonths.set(own, new Set());
      carryMonths.get(own).add(month);
    }
    if (!month || !envId || !Number.isInteger(amount) || amount === 0) continue;
    // Negative amounts are kept: in Actual they move money back to To Budget.
    budget.assignments[month] = budget.assignments[month] || {};
    budget.assignments[month][envId] = (budget.assignments[month][envId] || 0) + amount;
    months.add(month);
  }
  // Each run of months that carry becomes one carry range (a month with no
  // row does not carry, as in Actual). A run that reaches the file's last
  // month stays on after it.
  for (const [envId, set] of carryMonths) {
    const ranges = [];
    for (const m of [...set].sort()) {
      const last = ranges[ranges.length - 1];
      if (last && nextMonth(last.until) === m) last.until = m;
      else ranges.push({ from: m, until: m });
    }
    const tail = ranges[ranges.length - 1];
    if (tail.until >= lastMonth) delete tail.until;
    envelopeById.get(envId).carryRanges = ranges;
  }
  summary.months = months.size;
  summary.envelopes = budget.envelopes.length;

  // "Hold for next month": Actual keeps the held amount out of To Budget.
  // Envelo has no holds, so that money shows in Ready to Assign; the summary
  // tells the user how much was held, in the latest month that has a hold.
  let held = null;
  for (const m of rows.budgetMonths || []) {
    const raw = String(m.id);
    const month = MONTH_RE.test(raw) ? raw : intMonth(raw);
    const amount = Number(m.buffered);
    if (!month || !MONTH_RE.test(month) || !Number.isInteger(amount) || amount === 0) continue;
    if (!held || month > held.month) held = { month, amount };
  }
  // Only a hold in the file's last month is news: older ones were released.
  if (held && (!lastMonth || held.month >= lastMonth)) summary.held = held;
  return { budget, summary };
}

// Unpack db.sqlite from the zip file to `file` and return the budget's name.
// The zip and the unpacked bytes are dropped here, before the queries run.
function unpack(zipFile, file) {
  const zip = fs.readFileSync(zipFile);
  const dbBytes = readZipEntry(zip, 'db.sqlite');
  if (!dbBytes) {
    throw new Error('This zip has no db.sqlite. In Actual, use Settings > Export data and import that file.');
  }
  fs.writeFileSync(file, dbBytes, { mode: 0o600 });
  let name = '';
  const meta = readZipEntry(zip, 'metadata.json');
  if (meta) {
    try { name = JSON.parse(meta.toString('utf8')).budgetName || ''; } catch { /* name is optional */ }
  }
  return name;
}

// Read an export in this process; db.sqlite is unpacked next to the zip. Only
// the worker calls this: files from users go through importActualZip.
function readActualExport(zipFile, { currency, engine, deadline, maxRows = MAX_ROWS } = {}) {
  const file = path.join(path.dirname(zipFile), 'db.sqlite');
  const name = unpack(zipFile, file);
  const db = openDatabase(file, engine, { deadline });
  try {
    checkTables(db, maxRows);
    const rows = {
      accounts: db.all('SELECT * FROM accounts'),
      groups: db.all('SELECT * FROM category_groups'),
      categories: db.all('SELECT * FROM categories'),
      categoryMapping: db.all('SELECT * FROM category_mapping'),
      payees: db.all('SELECT * FROM payees'),
      payeeMapping: db.all('SELECT * FROM payee_mapping'),
      transactions: db.all('SELECT * FROM transactions'),
      budgets: db.all('SELECT * FROM zero_budgets'),
      budgetMonths: db.all('SELECT * FROM zero_budget_months'),
    };
    const result = actualToEnvelo(rows, { currency });
    result.summary.name = name;
    return result;
  } finally {
    db.close();
  }
}

// The worker's side of one import: what it prints and its exit code. Errors
// written for people are passed on as such; others are for the server's log.
function runJob(job) {
  try {
    const result = readActualExport(job.zipFile, {
      currency: job.currency,
      engine: job.engine,
      maxRows: job.maxRows,
      // A backstop for sqlite3: the server normally stops the worker first.
      deadline: Date.now() + job.timeoutMs + 2000,
    });
    return { code: 0, data: JSON.stringify(result) };
  } catch (err) {
    let e = err;
    if (/out of memory/i.test(String(err && err.message))) e = new Error(TOO_MUCH_MEMORY);
    else if (err instanceof RangeError && /string length/i.test(err.message)) e = new Error(TOO_LARGE);
    const friendly = e && e.constructor === Error && !e.code && e.message.length < 200;
    return { code: WORKER_FAILED, data: JSON.stringify({ friendly, error: friendly ? e.message : String((e && e.stack) || e) }) };
  }
}

// Node's permission model for the worker, when the worker reads with
// node:sqlite (SQLite then runs inside it) and this Node can do both: have the
// model with the flags below, and load node:sqlite without an extra flag
// (22.13+, 23.4+). Older Nodes need --experimental-sqlite, so there the worker
// would fall back to the sqlite3 command, which the model forbids: no flags.
// A trial load in the worker's own environment (NODE_OPTIONS included) decides,
// once per environment. Returns the flags, or [] when not used.
const probed = new Map();
function nodeSqliteLoads() {
  const key = process.env.NODE_OPTIONS || '';
  if (!probed.has(key)) {
    probed.set(key, new Promise((resolve) => {
      const env = { PATH: process.env.PATH || '/usr/bin:/bin' };
      if (key) env.NODE_OPTIONS = key;
      execFile(process.execPath, ['-e', "try { require('node:sqlite'); } catch { process.exit(1); }"], { env, timeout: 10000 }, (err) => resolve(!err));
    }));
  }
  return probed.get(key);
}

async function permissionFlags(engine, dir) {
  if (engine === 'cli') return [];
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13) || (major === 23 && minor < 4)) return [];
  const flags = process.allowedNodeEnvironmentFlags;
  const switchOn = ['--permission', '--experimental-permission'].find((f) => flags.has(f));
  if (!switchOn || !flags.has('--allow-fs-read') || !flags.has('--allow-fs-write') || !flags.has('--allow-worker')) return [];
  // A comma ends a path in these flags, so a folder with one is not sandboxed.
  if ([__dirname, dir].some((d) => d.includes(','))) return [];
  if (!await nodeSqliteLoads()) return [];
  return [switchOn, `--allow-fs-read=${__dirname}`, `--allow-fs-read=${dir}`, `--allow-fs-write=${dir}`,
    '--allow-fs-write=/proc/self/oom_score_adj', '--allow-worker'];
}

// The worker's answer is the result JSON and nothing else: it begins with
// RESULT_START and its last byte that is not JSON whitespace is the closing
// brace. Read on the bytes, so an answer of up to 64 MB is not turned into a
// string on the event loop (the route sends it as it is).
function isResultAnswer(body) {
  if (body.length <= RESULT_HEAD.length || !body.subarray(0, RESULT_HEAD.length).equals(RESULT_HEAD)) return false;
  let end = body.length - 1;
  while (body[end] === 0x20 || body[end] === 0x0a || body[end] === 0x0d || body[end] === 0x09) end -= 1;
  return body[end] === 0x7d;
}

// Start the worker and collect its answer, killing it when it runs out of time
// or memory or sends too much.
function runWorker(job, { dir, timeoutMs, maxMemoryMb, signal, flags = [] }) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(aborted());
    const started = Date.now();
    // Its own process group (not on Windows), so one kill also stops any
    // sqlite3 it started.
    const group = process.platform !== 'win32';
    // Only what it needs from the environment: none of the server's secrets.
    const env = { PATH: process.env.PATH || '/usr/bin:/bin', SQLITE_TMPDIR: dir, TMPDIR: dir };
    if (process.env.NODE_OPTIONS) env.NODE_OPTIONS = process.env.NODE_OPTIONS;
    const child = spawn(process.execPath, [`--max-old-space-size=${maxMemoryMb}`, ...flags, WORKER, JSON.stringify({ ...job, group, engine: flags.length ? 'node' : job.engine })], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: group,
      env,
    });
    const out = [];
    let outBytes = 0;
    let errText = '';
    let stopped = '';
    let settled = false;
    const stop = (why) => {
      if (stopped) return;
      stopped = why;
      try { process.kill(group ? -child.pid : child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => stop('time'), timeoutMs);
    // The person who asked has gone away (closed the tab, lost the line): stop
    // at once instead of holding the place until the time limit.
    const onAbort = () => stop('aborted');
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    // On Linux, also watch the resident memory, which counts SQLite and
    // buffers, not only the JavaScript heap that --max-old-space-size caps.
    const memory = setInterval(() => {
      fsp.readFile(`/proc/${child.pid}/status`, 'utf8').then((status) => {
        const kb = /VmRSS:\s+(\d+)/.exec(status);
        if (kb && Number(kb[1]) * 1024 > maxMemoryMb * MB) stop('memory');
      }, () => {});
    }, 100);
    const finish = (settle) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(memory);
      if (signal) signal.removeEventListener('abort', onAbort);
      settle();
    };
    const failed = (message) => Object.assign(new Error(message), { code: 'ACTUAL_IMPORT_FAILED' });

    child.stdout.on('data', (chunk) => {
      outBytes += chunk.length;
      if (outBytes > MAX_RESULT_BYTES) stop('size');
      else out.push(chunk);
    });
    child.stderr.on('data', (chunk) => { if (errText.length < 65536) errText += chunk; });
    child.on('error', (err) => finish(() => reject(failed(`Could not start the Actual import: ${err.message}`))));
    child.on('close', (code, signal) => finish(() => {
      if (stopped === 'aborted') return reject(aborted());
      if (stopped === 'time') return reject(new Error(TOO_LONG));
      if (stopped === 'memory') return reject(new Error(TOO_MUCH_MEMORY));
      if (stopped === 'size') return reject(new Error(TOO_LARGE));
      const body = Buffer.concat(out);
      // Anything but the result JSON on stdout (something preloaded through
      // NODE_OPTIONS wrote there too) is a failed import, not a 200.
      if (code === 0) {
        if (isResultAnswer(body)) return resolve(body);
        return reject(failed(`Actual import worker gave an unexpected answer: ${body.subarray(0, 200).toString('utf8')}`));
      }
      if (code === WORKER_FAILED) {
        let report = null;
        try { report = JSON.parse(body.toString('utf8')); } catch { /* logged below */ }
        if (report && report.friendly) return reject(new Error(report.error));
        return reject(failed(`Actual import failed: ${report ? report.error : errText}`));
      }
      // Stopped from outside: its own watchdog after the time limit, the
      // system's out-of-memory killer, or V8's heap limit.
      if (signal === 'SIGKILL' && Date.now() - started >= timeoutMs) return reject(new Error(TOO_LONG));
      if (signal === 'SIGKILL' || signal === 'SIGABRT' || /out of memory/i.test(errText)) return reject(new Error(TOO_MUCH_MEMORY));
      return reject(failed(`Actual import worker stopped (${signal || code}): ${errText.slice(-2000)}`));
    }));
  });
}

let running = 0;

// Take one of the import places, or throw the "busy" answer. The server takes
// it before it reads the upload, so a third import is turned away without
// being uploaded. release() is safe to call more than once.
// One import at a time per `account`, so one person cannot hold both places.
const accountsRunning = new Set();
function reserveImportSlot(account) {
  if (account !== undefined && accountsRunning.has(account)) throw Object.assign(new Error(BUSY_OWN), { status: 503 });
  if (running >= MAX_RUNNING) throw Object.assign(new Error(BUSY), { status: 503 });
  running++;
  if (account !== undefined) accountsRunning.add(account);
  let held = true;
  return { release() { if (held) { held = false; running--; if (account !== undefined) accountsRunning.delete(account); } } };
}

const aborted = () => Object.assign(new Error('The import was cancelled.'), { code: 'ACTUAL_IMPORT_ABORTED' });

// Import an Actual export in a worker process and return its result, the JSON
// text of { budget, summary }, as a Buffer ready to send. Errors with a
// message for people are plain Errors (with `status` 503 when the server is
// busy); others carry a code and belong in the log.
async function importActualZipJson(zipBuffer, {
  currency = 'EUR', engine, tmpDir, timeoutMs = IMPORT_TIMEOUT_MS, maxMemoryMb = IMPORT_MAX_MEMORY_MB, maxRows = MAX_ROWS,
  signal, slot,
} = {}) {
  // `slot` is one reserved earlier (reserveImportSlot); it is released here.
  const place = slot || reserveImportSlot();
  let dir = null;
  try {
    // tmpDir lets the server use a folder it can write to; under systemd's
    // ProtectSystem=strict the system /tmp may be read-only.
    const base = tmpDir || os.tmpdir();
    await fsp.mkdir(base, { recursive: true, mode: 0o700 });
    dir = await fsp.mkdtemp(path.join(base, TEMP_PREFIX));
    const zipFile = path.join(dir, 'export.zip');
    await fsp.writeFile(zipFile, zipBuffer, { mode: 0o600 });
    const flags = await permissionFlags(engine, dir);
    return await runWorker({ zipFile, currency, engine, maxRows, timeoutMs }, { dir, timeoutMs, maxMemoryMb, signal, flags });
  } finally {
    place.release();
    if (dir) {
      await fsp.rm(dir, { recursive: true, force: true })
        .catch((err) => console.error('Could not remove the Actual import folder:', err.message));
    }
  }
}

// The same, parsed: { budget, summary }.
async function importActualZip(zipBuffer, options) {
  return JSON.parse((await importActualZipJson(zipBuffer, options)).toString('utf8'));
}

module.exports = {
  readZipEntry, actualToEnvelo, readActualExport, runJob, importActualZip, importActualZipJson, reserveImportSlot, TEMP_PREFIX,
  isResultAnswer,
};
