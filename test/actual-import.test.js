const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const B = require('../src/budget.js');
const { importActualZip, readZipEntry } = require('../server/actual-import.js');

const hasPython = (() => { try { execFileSync('python3', ['--version']); return true; } catch { return false; } })();
const hasSqliteCli = (() => { try { execFileSync('sqlite3', ['--version']); return true; } catch { return false; } })();
const hasNodeSqlite = (() => { try { require('node:sqlite'); return true; } catch { return false; } })();

function fixture() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-fx-')), 'actual.zip');
  execFileSync('python3', [path.join(__dirname, 'fixtures', 'make-actual-zip.py'), file]);
  return fs.readFileSync(file);
}

async function check(engine) {
  const { budget, summary } = await importActualZip(fixture(), { currency: 'EUR', engine });
  assert.equal(summary.name, 'Home budget');
  assert.deepEqual(budget.accounts.map((a) => `${a.name}${a.offBudget ? ' (off budget)' : ''}`), ['Checking', 'Savings', 'Mortgage (off budget)']);
  assert.equal(summary.offBudgetAccounts, 1);
  assert.deepEqual(budget.envelopes.map((e) => `${e.group}/${e.name}`).sort(), ['Bills/Rent', 'Daily/Groceries', 'Imported/Uncategorized']);
  assert.equal(summary.transactions, 13);
  assert.equal(summary.transfers, 2);
  assert.equal(summary.uncategorized, 1);

  const b = B.fromJSON(budget);
  const env = (n) => b.envelopes.find((e) => e.name === n).id;
  const acct = (n) => b.accounts.find((a) => a.name === n).id;
  // Income 2500 + starting balance 1000, minus 900 + 300 - 1 assigned. The
  // mortgage (off budget) and its starting balance do not count.
  assert.equal(B.readyToAssign(b, '2026-10'), 230100);
  assert.equal(B.assignedIn(b, '2026-10', env('Rent')), 90000);
  // 300 from the merged category plus a negative -1.
  assert.equal(B.assignedIn(b, '2026-10', env('Groceries')), 29900);
  // Merged category + split child land in Groceries; the other split child in Rent.
  assert.equal(B.envelopeStatus(b, env('Groceries'), '2026-10').activity, -7000);
  // Rent: 900 + split 20 + the 500 mortgage payment categorized as Rent.
  assert.equal(B.envelopeStatus(b, env('Rent'), '2026-10').activity, -142000);
  assert.equal(B.accountBalance(b, acct('Checking')), 180300);
  assert.equal(B.accountBalance(b, acct('Savings')), 20000);
  // Off-budget: -10 spend + 500 payment in - 200,000 loan starting balance.
  assert.equal(B.accountBalance(b, acct('Mortgage')), -19951000);
  assert.equal(b.transactions.filter((t) => t.transferId).length, 4);
  assert.ok(b.transactions.filter((t) => t.accountId === acct('Mortgage')).every((t) => !t.envelopeId));
  assert.ok(b.transactions.find((t) => t.payee === 'Landlord').reconciled);
  assert.equal(b.transactions.filter((t) => t.payee === 'Market').length, 3);
  assert.equal(b.transactions.find((t) => t.payee === 'Starting balance' && t.accountId === acct('Checking')).date, '2026-09-30');
  B.monthView(b, '2026-10');
}

test('imports an Actual export with node:sqlite', { skip: !hasPython || !hasNodeSqlite }, () => check('node'));
test('imports an Actual export with the sqlite3 command', { skip: !hasPython || !hasSqliteCli }, () => check('cli'));

test('rejects files that are not Actual exports', () => {
  assert.throws(() => readZipEntry(Buffer.from('not a zip at all, definitely not'), 'db.sqlite'), /not a zip/);
});

test('a zip that unpacks to far more than it says is refused', () => {
  const zlib = require('node:zlib');
  const { readZipEntry } = require('../server/actual-import.js');
  const raw = zlib.deflateRawSync(Buffer.alloc(250 * 1024 * 1024));
  const name = Buffer.from('db.sqlite');
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(raw.length, 18); lh.writeUInt32LE(1000, 22); lh.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(raw.length, 20); cd.writeUInt32LE(1000, 24); cd.writeUInt16LE(name.length, 28);
  const body = Buffer.concat([lh, name, raw]);
  const cdBuf = Buffer.concat([cd, name]);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(body.length, 16);
  assert.throws(() => readZipEntry(Buffer.concat([body, cdBuf, eocd]), 'db.sqlite'), /too large/);
});

// ---- 0.4.1: the import runs in a separate, limited process (I15 / SEC-3) ----

const { actualToEnvelo } = require('../server/actual-import.js');
const engines = [hasNodeSqlite && 'node', hasSqliteCli && 'cli'].filter(Boolean);
const ENDLESS = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c)';

// A zip holding a db.sqlite built from the given SQL (fictional data).
function zipFromSql(sql) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-fx-')), 'actual.zip');
  const py = [
    'import json, os, sqlite3, sys, tempfile, zipfile',
    'out, sql = sys.argv[1], sys.argv[2]',
    "p = os.path.join(tempfile.mkdtemp(), 'db.sqlite')",
    'db = sqlite3.connect(p); db.executescript(sql); db.commit(); db.close()',
    "z = zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED); z.write(p, 'db.sqlite')",
    "z.writestr('metadata.json', json.dumps({'budgetName': 'Crafted'})); z.close()",
  ].join('\n');
  execFileSync('python3', ['-I', '-c', py, file, sql]);
  return fs.readFileSync(file);
}

// Ids are random; number them in order of appearance so two imports compare.
function sameIds(result) {
  const seen = new Map();
  return JSON.parse(JSON.stringify(result).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
    if (!seen.has(id)) seen.set(id, `id${seen.size}`);
    return seen.get(id);
  }));
}

// Is the process gone (or only a zombie waiting to be reaped)?
async function gone(pid) {
  for (let i = 0; i < 40; i++) {
    try {
      const state = /State:\s+(\w)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'));
      if (state && state[1] === 'Z') return true;
    } catch {
      try { process.kill(pid, 0); } catch { return true; }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

// The longest the event loop was blocked while fn ran: the server must keep
// answering other people during an import.
async function maxLag(fn) {
  let max = 0;
  let last = Date.now();
  const tick = setInterval(() => { const now = Date.now(); max = Math.max(max, now - last - 20); last = now; }, 20);
  try { await fn(); } finally { clearInterval(tick); }
  return max;
}

test('both engines give the same budget for the fixture', { skip: !hasPython || engines.length < 2 }, async () => {
  const zip = fixture();
  const [a, b] = await Promise.all(engines.map((engine) => importActualZip(zip, { currency: 'EUR', engine })));
  assert.deepEqual(sameIds(a), sameIds(b));
});

test('the tables the import reads must be plain tables: views and computed columns are refused before any query', { skip: !hasPython || !engines.length }, async () => {
  const crafted = [
    ['accounts', `CREATE VIEW accounts AS ${ENDLESS} SELECT x AS id, 'A' AS name, 0 AS offbudget, 0 AS tombstone FROM c WHERE x < 0;`],
    ['transactions', `CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER, tombstone INTEGER);
      CREATE VIEW "TRANSACTIONS" AS ${ENDLESS} SELECT x AS id FROM c WHERE x < 0;`],
    ['categories', `CREATE TABLE categories (id TEXT, name TEXT GENERATED ALWAYS AS (hex(zeroblob(1000))), cat_group TEXT, is_income INTEGER, tombstone INTEGER);
      INSERT INTO categories (id) VALUES ('c1');`],
    ['payees', `CREATE TABLE payees (id TEXT, name TEXT, tombstone INTEGER); CREATE TABLE notes (id TEXT);
      CREATE TRIGGER payees AFTER INSERT ON notes BEGIN SELECT 1; END;`],
  ];
  for (const engine of engines) {
    for (const [name, sql] of crafted) {
      const t0 = Date.now();
      await assert.rejects(importActualZip(zipFromSql(sql), { engine, timeoutMs: 20000 }), new RegExp(`\\(${name} is not a plain table\\)`, 'i'), `${engine}: ${name}`);
      assert.ok(Date.now() - t0 < 10000, `${engine}: ${name} refused at once`);
    }
  }
});

test('a table with an absurd number of rows is refused', { skip: !hasPython || !engines.length }, async () => {
  for (const engine of engines) {
    await assert.rejects(importActualZip(fixture(), { engine, maxRows: 10 }), /too large to import \(transactions has more than 10 rows\)/);
  }
});

test('a hanging sqlite3 query is killed at the time limit, sqlite3 included', { skip: process.platform === 'win32' || !hasPython }, async () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-fake-sqlite-'));
  const pidFile = path.join(bin, 'pid');
  fs.writeFileSync(path.join(bin, 'sqlite3'), `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 300\n`, { mode: 0o755 });
  const zip = fixture();
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
  const t0 = Date.now();
  let lag;
  try {
    lag = await maxLag(() => assert.rejects(importActualZip(zip, { engine: 'cli', timeoutMs: 1500 }), /took too long/));
  } finally {
    process.env.PATH = savedPath;
  }
  const took = Date.now() - t0;
  assert.ok(took >= 1400 && took < 5000, `stopped after ${took} ms`);
  assert.ok(lag < 200, `event loop blocked ${lag} ms`);
  assert.ok(await gone(Number(fs.readFileSync(pidFile, 'utf8'))), 'the hanging sqlite3 was killed');
  fs.rmSync(bin, { recursive: true, force: true });
});

test('a hanging node:sqlite query is killed at the time limit or the memory limit; the event loop stays free', { skip: !hasNodeSqlite || !hasPython }, async () => {
  // Every query the worker prepares becomes an endless recursive one, which
  // runs inside SQLite's C code where only killing the process stops it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-hang-'));
  const preload = path.join(dir, 'hang.js');
  fs.writeFileSync(preload, `const { DatabaseSync } = require('node:sqlite');
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function () { return prepare.call(this, ${JSON.stringify(`${ENDLESS} SELECT x FROM c WHERE x < 0`)}); };\n`);
  const zip = fixture();
  const saved = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `${saved ? `${saved} ` : ''}--require ${preload}`;
  try {
    const t0 = Date.now();
    const lag = await maxLag(() => assert.rejects(importActualZip(zip, { engine: 'node', timeoutMs: 1500 }), /took too long/));
    const took = Date.now() - t0;
    assert.ok(took >= 1400 && took < 5000, `stopped after ${took} ms`);
    assert.ok(lag < 200, `event loop blocked ${lag} ms`);
    // Two imports at a time, server-wide; a third is turned away at once.
    const two = [1, 2].map(() => assert.rejects(importActualZip(zip, { engine: 'node', timeoutMs: 1500 }), /took too long/));
    await assert.rejects(importActualZip(zip, { engine: 'node' }), (err) => err.status === 503 && /Another Actual import is running/.test(err.message));
    await Promise.all(two);
    if (fs.existsSync('/proc/self/status')) {
      const t1 = Date.now();
      await assert.rejects(importActualZip(zip, { engine: 'node', timeoutMs: 20000, maxMemoryMb: 24 }), /more memory/);
      assert.ok(Date.now() - t1 < 10000, 'stopped for memory, not time');
    }
  } finally {
    if (saved === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('carryover flags: 5,000 categories x 20,000 carryover rows map in under a second', () => {
  const rows = {
    accounts: [{ id: 'a1', name: 'Checking', offbudget: 0, tombstone: 0 }],
    groups: [{ id: 'g1', name: 'Group', is_income: 0, tombstone: 0 }],
    categories: Array.from({ length: 5000 }, (_, i) => ({ id: `c${i}`, name: `Envelope ${i}`, cat_group: 'g1', is_income: 0, tombstone: 0 })),
    categoryMapping: [], payees: [], payeeMapping: [], transactions: [],
    budgets: Array.from({ length: 20000 }, (_, i) => ({ id: `z${i}`, month: 202601, category: 'c4999', amount: 0, carryover: 1 })),
  };
  const t0 = Date.now();
  const { budget } = actualToEnvelo(rows);
  const took = Date.now() - t0;
  assert.ok(took < 1000, `took ${took} ms`);
  assert.deepEqual(budget.envelopes.filter((e) => B.carriesIn(e, '2026-01')).map((e) => e.name), ['Envelope 4999']);
});

// ---- 0.4.1: Actual's per-month "rollover overspending" (I5 / MONEY-9) ----

// Actual's envelope budget worked out month by month (loot-core envelope.ts),
// written out here so the import is checked against Actual, not against
// Envelo. A category's leftover is budgeted + spent + what last month passed
// on; last month passes its whole leftover on when its own carryover flag is
// set (zero_budgets.carryover; a month with no row has it off), else only a
// positive leftover, and the overspending it kept back comes off this month's
// To Budget.
const ym = (n) => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}`;
function actualFigures(rows, months) {
  const cats = rows.categories.filter((c) => !c.is_income).map((c) => c.id);
  const income = new Set(rows.categories.filter((c) => c.is_income).map((c) => c.id));
  const budgeted = new Map();
  const carry = new Map();
  for (const z of rows.budgets) {
    budgeted.set(`${z.category}|${ym(z.month)}`, z.amount);
    carry.set(`${z.category}|${ym(z.month)}`, !!z.carryover);
  }
  const prev = new Map(cats.map((c) => [c, { leftover: 0, carry: false }]));
  let toBudget = 0;
  return months.map((m) => {
    const inMonth = rows.transactions.filter((t) => ym(Math.floor(t.date / 100)) === m);
    let overspent = 0;
    let assigned = 0;
    const leftover = {};
    for (const c of cats) {
      const p = prev.get(c);
      if (!p.carry && p.leftover < 0) overspent += p.leftover;
      const start = p.carry ? p.leftover : Math.max(0, p.leftover);
      const b = budgeted.get(`${c}|${m}`) || 0;
      const spent = inMonth.filter((t) => t.category === c).reduce((s, t) => s + t.amount, 0);
      leftover[c] = start + b + spent;
      assigned += b;
      prev.set(c, { leftover: leftover[c], carry: carry.get(`${c}|${m}`) || false });
    }
    toBudget += inMonth.filter((t) => income.has(t.category)).reduce((s, t) => s + t.amount, 0) - assigned + overspent;
    return { month: m, toBudget, leftover };
  });
}

function compareWithActual(rows, months, label) {
  const { budget } = actualToEnvelo(rows);
  assert.deepEqual(B.validateBudget(budget), [], label);
  const b = B.fromJSON(budget);
  const env = new Map(rows.categories.filter((c) => !c.is_income).map((c) => [c.id, b.envelopes.find((e) => e.name === c.name).id]));
  for (const want of actualFigures(rows, months)) {
    assert.equal(B.readyToAssign(b, want.month), want.toBudget, `${label}: To Budget ${want.month}`);
    for (const [c, v] of Object.entries(want.leftover)) {
      assert.equal(B.envelopeStatus(b, env.get(c), want.month).available, v, `${label}: ${c} ${want.month}`);
    }
  }
  return b;
}

const carryRows = (extra = {}) => ({
  accounts: [{ id: 'a1', name: 'Checking', offbudget: 0, tombstone: 0 }],
  groups: [{ id: 'g1', name: 'Fun', is_income: 0 }, { id: 'gi', name: 'Income', is_income: 1 }],
  categories: [{ id: 'c1', name: 'Hobbies', cat_group: 'g1', is_income: 0, tombstone: 0 }, { id: 'ci', name: 'Salary', cat_group: 'gi', is_income: 1, tombstone: 0 }],
  categoryMapping: [], payees: [], payeeMapping: [], transactions: [], budgets: [], ...extra,
});

test('Actual import: rollover overspending from March leaves January and February as Actual has them (MONEY-9)', () => {
  // The audit's probe: Hobbies overspent by 300.00 in January; rollover is
  // switched on from March only.
  const rows = carryRows({
    transactions: [
      { id: 't1', acct: 'a1', category: 'ci', amount: 100000, date: 20260105, tombstone: 0 },
      { id: 't2', acct: 'a1', category: 'c1', amount: -40000, date: 20260110, tombstone: 0 },
      { id: 't3', acct: 'a1', category: 'c1', amount: -5000, date: 20260320, tombstone: 0 },
    ],
    budgets: [
      { month: 202601, category: 'c1', amount: 10000, carryover: 0 },
      { month: 202602, category: 'c1', amount: 0, carryover: 0 },
      { month: 202603, category: 'c1', amount: 0, carryover: 1 },
      { month: 202604, category: 'c1', amount: 0, carryover: 1 },
    ],
  });
  const b = compareWithActual(rows, ['2026-01', '2026-02', '2026-03', '2026-04'], 'probe');
  const hobbies = b.envelopes.find((e) => e.name === 'Hobbies');
  assert.equal(B.envelopeStatus(b, hobbies.id, '2026-02').available, 0);
  assert.equal(B.readyToAssign(b, '2026-02'), 60000);
  // March's 50.00 overspending stays in Hobbies.
  assert.equal(B.envelopeStatus(b, hobbies.id, '2026-04').available, -5000);
  assert.deepEqual(hobbies.carryRanges, [{ from: '2026-03' }]);
  assert.equal(hobbies.carryOverspending, undefined);
});

test('Actual import: per-month rollover matches Actual month by month on 300 random budgets (MONEY-9)', () => {
  const cats = ['c1', 'c2', 'c3'];
  const months = Array.from({ length: 10 }, (_, i) => B.shiftMonth('2025-10', i));
  const num = (m) => Number(m.replace('-', ''));
  let seen = { carriedSomewhere: 0, gaps: 0 };
  for (let seed = 1; seed <= 300; seed++) {
    let s = seed;
    const r = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
    const int = (a, z) => a + Math.floor(r() * (z - a + 1));
    const transactions = [];
    const budgets = [];
    let n = 0;
    for (const m of months) {
      if (r() < 0.8) transactions.push({ id: `t${n++}`, acct: 'a1', category: 'ci', amount: int(1000, 200000), date: num(m) * 100 + int(1, 28), tombstone: 0 });
      for (const c of cats) {
        for (let k = int(0, 2); k > 0; k--) transactions.push({ id: `t${n++}`, acct: 'a1', category: c, amount: -int(100, 90000), date: num(m) * 100 + int(1, 28), tombstone: 0 });
        if (r() < 0.15) continue; // no row this month: Actual reads carryover as off
        budgets.push({ id: `${num(m)}-${c}`, month: num(m), category: c, amount: r() < 0.3 ? 0 : int(-5000, 60000), carryover: r() < 0.45 ? 1 : 0 });
      }
    }
    const rows = carryRows({
      categories: [...cats.map((c) => ({ id: c, name: `Envelope ${c}`, cat_group: 'g1', is_income: 0, tombstone: 0 })),
        { id: 'ci', name: 'Salary', cat_group: 'gi', is_income: 1, tombstone: 0 }],
      transactions,
      budgets,
    });
    const b = compareWithActual(rows, months, `seed ${seed}`);
    for (const e of b.envelopes) {
      if (e.carryRanges) seen.carriedSomewhere++;
      if (e.carryRanges && e.carryRanges.length > 1) seen.gaps++;
    }
  }
  assert.ok(seen.carriedSomewhere > 500 && seen.gaps > 300, JSON.stringify(seen));
});

test('Actual import: a rollover run that ends before the file does stops there; one that reaches the end stays on (MONEY-9)', () => {
  const rows = carryRows({
    categories: [
      { id: 'c1', name: 'Card', cat_group: 'g1', is_income: 0, tombstone: 0 },
      { id: 'c2', name: 'Gifts', cat_group: 'g1', is_income: 0, tombstone: 0 },
      { id: 'c3', name: 'Old gifts', cat_group: 'g1', is_income: 0, tombstone: 1 },
    ],
    categoryMapping: [{ id: 'c1', transferId: 'c1' }, { id: 'c2', transferId: 'c2' }, { id: 'c3', transferId: 'c2' }],
    transactions: [{ id: 't1', acct: 'a1', category: 'c1', amount: -1000, date: 20261115, tombstone: 0 }],
    budgets: [
      { month: 202601, category: 'c1', amount: 0, carryover: 1 },
      { month: 202602, category: 'c1', amount: 0, carryover: 1 },
      { month: 202605, category: 'c1', amount: 0, carryover: 1 },
      { month: 202606, category: 'c1', amount: 0, carryover: 1 },
      { month: 202609, category: 'c1', amount: 0, carryover: 1 },
      { month: 202610, category: 'c1', amount: 0, carryover: 0 },
      { month: 202611, category: 'c2', amount: 0, carryover: 1 },
      { month: 202612, category: 'c2', amount: 0, carryover: 1 },
      // A month that does not exist, and a merged category's own row: Actual
      // never reads either.
      { month: 202613, category: 'c1', amount: 0, carryover: 1 },
      { month: 202603, category: 'c3', amount: 0, carryover: 1 },
    ],
  });
  const { budget } = actualToEnvelo(rows);
  assert.deepEqual(B.validateBudget(budget), []);
  const by = (n) => budget.envelopes.find((e) => e.name === n);
  assert.deepEqual(by('Card').carryRanges, [{ from: '2026-01', until: '2026-02' }, { from: '2026-05', until: '2026-06' }, { from: '2026-09', until: '2026-09' }]);
  assert.deepEqual(by('Gifts').carryRanges, [{ from: '2026-11' }]);
});
