const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const store = require('../server/secure-store.js');

const CLI = path.join(__dirname, '..', 'server', 'cli.js');

// Runs `envelo ...` as a separate process (asynchronously, so a fake server
// in this process can answer it).
function run(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...process.env, ENVELO_TEST_NO_SYSTEMCTL: '1', ...env } }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

// A data folder like the server leaves it: encrypted db.json, the
// .encrypted marker, a receipt, and the key in a separate folder.
function makeInstall(budgetName = 'Home') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-cli-'));
  const dataDir = path.join(root, 'data');
  const etc = path.join(root, 'etc');
  fs.mkdirSync(path.join(dataDir, 'receipts', 'u1'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(etc, { mode: 0o700 });
  const keyFile = path.join(etc, 'secret.key');
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, `${key.toString('base64')}\n`, { mode: 0o640 });
  const db = { users: { u1: { email: 'a@example.com' } }, budgets: { u1: { name: budgetName } }, sessions: {} };
  fs.writeFileSync(path.join(dataDir, 'db.json'), store.encrypt(key, Buffer.from(JSON.stringify(db)), 'envelo:db'), { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, '.encrypted'), '', { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'receipts', 'u1', 'r1.bin'), store.encrypt(key, Buffer.from('image/png\nreceipt'), 'envelo:receipt:u1:r1'), { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'admin.token'), 'ab'.repeat(24), { mode: 0o600 });
  const out = path.join(root, 'out');
  fs.mkdirSync(out);
  return { root, dataDir, etc, keyFile, key, out, env: { DATA_DIR: dataDir, KEY_FILE: keyFile } };
}

function readDb(dataDir, keyFile) {
  const key = store.loadKey(keyFile);
  return JSON.parse(store.decrypt(key, fs.readFileSync(path.join(dataDir, 'db.json')), { context: 'envelo:db', allowPlain: false }));
}

test('backup writes a private tarball with the data, receipts and key', async () => {
  const s = makeInstall();
  const r = await run(['backup', s.out], s.env);
  assert.equal(r.code, 0, r.stderr);
  const files = fs.readdirSync(s.out);
  assert.equal(files.length, 1);
  assert.match(files[0], /^envelo-backup-\d{8}-\d{6}\.tar\.gz$/);
  const file = path.join(s.out, files[0]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.match(r.stdout, new RegExp(files[0]));
  assert.match(r.stdout, /keep it somewhere safe/);
  const { execFileSync } = require('node:child_process');
  const list = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).split('\n').filter(Boolean).map((e) => e.replace(/\/$/, ''));
  for (const want of ['db.json', '.encrypted', 'receipts', 'receipts/u1/r1.bin', 'secret.key']) assert.ok(list.includes(want), `${want} in ${list}`);
  assert.ok(!list.includes('admin.token'));
});

test('backup leaves out the CRM documents cache, and restore does not trip over it', async () => {
  const s = makeInstall('WithFinance');
  fs.mkdirSync(path.join(s.dataDir, 'finance'), { mode: 0o700 });
  fs.writeFileSync(path.join(s.dataDir, 'finance', 'ab12.json'), store.encrypt(s.key, Buffer.from('{}'), 'envelo:finance:a@example.com'), { mode: 0o600 });
  const b = await run(['backup', s.out], s.env);
  assert.equal(b.code, 0, b.stderr);
  const file = path.join(s.out, fs.readdirSync(s.out)[0]);
  const { execFileSync } = require('node:child_process');
  const list = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' });
  assert.ok(!list.includes('finance'), list);
  // The documents are pulled from the CRM again after a restore.
  const r = await run(['restore', file], s.env);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(readDb(s.dataDir, s.keyFile).budgets.u1.name, 'WithFinance');
  assert.ok(!fs.existsSync(path.join(s.dataDir, 'finance')));
});

test('backup fails clearly without a database or key', async () => {
  const s = makeInstall();
  fs.rmSync(s.keyFile);
  let r = await run(['backup', s.out], s.env);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /No encryption key/);
  fs.rmSync(path.join(s.dataDir, 'db.json'));
  r = await run(['backup', s.out], s.env);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /db\.json does not exist/);
  assert.deepEqual(fs.readdirSync(s.out), []);
});

test('backup, wipe, restore brings back the data and key and keeps the old ones aside', async () => {
  const s = makeInstall('Original');
  const b = await run(['backup', s.out], s.env);
  assert.equal(b.code, 0, b.stderr);
  const file = path.join(s.out, fs.readdirSync(s.out)[0]);

  // Lose everything: new key, new empty data folder with other data.
  fs.rmSync(s.dataDir, { recursive: true });
  fs.mkdirSync(s.dataDir, { mode: 0o700 });
  fs.writeFileSync(path.join(s.dataDir, 'db.json'), 'something else');
  const newKey = crypto.randomBytes(32).toString('base64');
  fs.writeFileSync(s.keyFile, `${newKey}\n`, { mode: 0o640 });

  const r = await run(['restore', file], s.env);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /decrypts with its key/);
  assert.equal(readDb(s.dataDir, s.keyFile).budgets.u1.name, 'Original');
  assert.equal(fs.readFileSync(path.join(s.dataDir, 'receipts', 'u1', 'r1.bin')).length > 0, true);
  assert.equal(fs.statSync(s.dataDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(s.dataDir, 'receipts', 'u1')).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(s.dataDir, 'db.json')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(s.keyFile).mode & 0o777, 0o640);
  assert.equal(fs.readFileSync(s.keyFile, 'utf8').trim(), s.key.toString('base64'));

  // Nothing was deleted: the replaced data and key are kept.
  const aside = fs.readdirSync(s.root).filter((n) => n.startsWith('data.before-restore-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(s.root, aside[0], 'db.json'), 'utf8'), 'something else');
  const oldKeys = fs.readdirSync(s.etc).filter((n) => n.startsWith('secret.key.before-restore-'));
  assert.equal(oldKeys.length, 1);
  assert.equal(fs.readFileSync(path.join(s.etc, oldKeys[0]), 'utf8').trim(), newKey);
  assert.deepEqual(fs.readdirSync(s.root).filter((n) => n.includes('restoring')), []);
});

test('restore into a missing data folder with the same key leaves the key alone', async () => {
  const s = makeInstall('Same');
  await run(['backup', s.out], s.env);
  const file = path.join(s.out, fs.readdirSync(s.out)[0]);
  fs.rmSync(s.dataDir, { recursive: true });
  const r = await run(['restore', file], s.env);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readDb(s.dataDir, s.keyFile).budgets.u1.name, 'Same');
  assert.deepEqual(fs.readdirSync(s.etc), ['secret.key']);
});

test('restore refuses a backup whose database does not decrypt with its key', async () => {
  const s = makeInstall('Keep me');
  // A tarball with a db.json and an unrelated key.
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-bad-'));
  fs.copyFileSync(path.join(s.dataDir, 'db.json'), path.join(bad, 'db.json'));
  fs.writeFileSync(path.join(bad, '.encrypted'), '');
  fs.writeFileSync(path.join(bad, 'secret.key'), crypto.randomBytes(32).toString('base64'));
  const file = path.join(s.out, 'bad.tar.gz');
  require('node:child_process').execFileSync('tar', ['-czf', file, '-C', bad, 'db.json', '.encrypted', 'secret.key']);
  const r = await run(['restore', file], s.env);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /does not decrypt with the key in the backup/);
  assert.equal(readDb(s.dataDir, s.keyFile).budgets.u1.name, 'Keep me');
  assert.deepEqual(fs.readdirSync(s.root).sort(), ['data', 'etc', 'out']);
});

test('restore refuses a truncated backup and unexpected files', async () => {
  const s = makeInstall();
  await run(['backup', s.out], s.env);
  const file = path.join(s.out, fs.readdirSync(s.out)[0]);
  const truncated = path.join(s.out, 'truncated.tar.gz');
  const buf = fs.readFileSync(file);
  fs.writeFileSync(truncated, buf.subarray(0, Math.floor(buf.length / 2)));
  let r = await run(['restore', truncated], s.env);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /truncated or damaged/);

  const odd = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-odd-'));
  fs.writeFileSync(path.join(odd, 'db.json'), '{}');
  fs.writeFileSync(path.join(odd, 'notes.txt'), 'x');
  const oddFile = path.join(s.out, 'odd.tar.gz');
  require('node:child_process').execFileSync('tar', ['-czf', oddFile, '-C', odd, 'db.json', 'notes.txt']);
  r = await run(['restore', oddFile], s.env);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /unexpected file/);

  r = await run(['restore', path.join(s.out, 'missing.tar.gz')], s.env);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /does not exist/);
  assert.deepEqual(fs.readdirSync(s.root).sort(), ['data', 'etc', 'out']);
});

test('restore given a folder says it is a folder, not a backup file, and changes nothing', async () => {
  const s = makeInstall();
  const before = fs.readFileSync(path.join(s.dataDir, 'db.json'));
  const r = await run(['restore', s.out], s.env);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /is a folder, not a backup file\. Nothing was changed\./);
  assert.doesNotMatch(r.stderr, /EISDIR/);
  assert.deepEqual(fs.readFileSync(path.join(s.dataDir, 'db.json')), before);
  assert.deepEqual(fs.readdirSync(s.root).sort(), ['data', 'etc', 'out']);
});

test('unlock calls the admin API with the token', async () => {
  const s = makeInstall();
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, token: req.headers['x-admin-token'], body: JSON.parse(body) });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ email: 'a@example.com' }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const r = await run(['unlock', 'a@example.com'], { ...s.env, PORT: String(server.address().port) });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /a@example\.com can sign in again/);
    assert.deepEqual(seen, [{ url: '/api/admin/unlock', token: 'ab'.repeat(24), body: { email: 'a@example.com' } }]);
    const missing = await run(['unlock'], s.env);
    assert.notEqual(missing.code, 0);
    assert.match(missing.stderr, /Usage: envelo unlock <email>/);
  } finally {
    server.close();
  }
});

// ---- fix round 1 ---------------------------------------------------------

// Lines `chown <file> <uid>:<gid>` that the CLI would have run.
function chownLog(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

async function backupOf(s) {
  const b = await run(['backup', s.out], s.env);
  assert.equal(b.code, 0, b.stderr);
  return path.join(s.out, fs.readdirSync(s.out)[0]);
}

test('restore with no live key installs it 0640 root:envelo in a new 0750 folder', async () => {
  const s = makeInstall('No key');
  const file = await backupOf(s);
  fs.rmSync(s.etc, { recursive: true });
  const log = path.join(s.root, 'chown.log');
  const r = await run(['restore', file], { ...s.env, ENVELO_TEST_ENVELO_IDS: '1234:2345', ENVELO_TEST_LOG: log });
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /old key/);
  assert.deepEqual(fs.readdirSync(s.etc), ['secret.key']);
  assert.equal(fs.statSync(s.keyFile).mode & 0o777, 0o640);
  assert.equal(fs.statSync(s.etc).mode & 0o777, 0o750);
  assert.equal(fs.readFileSync(s.keyFile, 'utf8').trim(), s.key.toString('base64'));
  const lines = chownLog(log);
  assert.ok(lines.includes(`chown ${s.etc} 0:2345`), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith(`chown ${s.keyFile}`) && l.endsWith(' 0:2345')), lines.join('\n'));
});

test('restore installs a different key as root:envelo 0640 whatever the old key mode was', async () => {
  const s = makeInstall();
  const file = await backupOf(s);
  fs.writeFileSync(s.keyFile, `${crypto.randomBytes(32).toString('base64')}\n`);
  fs.chmodSync(s.keyFile, 0o600);
  const log = path.join(s.root, 'chown.log');
  const r = await run(['restore', file], { ...s.env, ENVELO_TEST_ENVELO_IDS: '1234:2345', ENVELO_TEST_LOG: log });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /old key is kept/);
  assert.equal(fs.statSync(s.keyFile).mode & 0o777, 0o640);
  assert.ok(chownLog(log).some((l) => l.startsWith(`chown ${s.keyFile}`) && l.endsWith(' 0:2345')));
});

test('restored data belongs to the envelo user, not the old folder owner', async () => {
  const s = makeInstall();
  const file = await backupOf(s);
  const log = path.join(s.root, 'chown.log');
  const r = await run(['restore', file], { ...s.env, ENVELO_TEST_ENVELO_IDS: '1234:2345', ENVELO_TEST_LOG: log });
  assert.equal(r.code, 0, r.stderr);
  const dataLines = chownLog(log).filter((l) => l.includes(`${s.dataDir}.restoring-`));
  assert.ok(dataLines.length >= 3, dataLines.join('\n'));
  for (const l of dataLines) assert.ok(l.endsWith(' 1234:2345'), l);
});

test('restore says where the old data is before starting, and fails if Envelo never gets healthy', async () => {
  const s = makeInstall();
  const file = await backupOf(s);
  // Nothing listens on this port.
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const r = await run(['restore', file], { ...s.env, PORT: String(port), ENVELO_TEST_HEALTH_SECONDS: '1' });
  assert.notEqual(r.code, 0);
  assert.ok(r.stdout.includes('kept in') && r.stdout.indexOf('kept in') < r.stdout.indexOf('Starting Envelo'), r.stdout);
  assert.match(r.stderr, /did not report healthy/);
  // The data was restored all the same.
  assert.equal(readDb(s.dataDir, s.keyFile).budgets.u1.name, 'Home');
});

test('backup keeps the archive when tar only warns that a file changed', async () => {
  const s = makeInstall();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-tar-'));
  const fake = path.join(bin, 'tar');
  fs.writeFileSync(fake, '#!/bin/sh\ntar "$@" || exit $?\necho "tar: receipts/u1: file changed as we read it" >&2\nexit 1\n', { mode: 0o755 });
  const r = await run(['backup', s.out], { ...s.env, ENVELO_TEST_TAR: fake });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /changed while it was being read/);
  const files = fs.readdirSync(s.out);
  assert.equal(files.length, 1);
  assert.equal(fs.statSync(path.join(s.out, files[0])).mode & 0o777, 0o600);
  // A real failure (exit 2) still removes it.
  fs.writeFileSync(fake, '#!/bin/sh\necho "tar: boom" >&2\nexit 2\n', { mode: 0o755 });
  fs.rmSync(path.join(s.out, files[0]));
  const bad = await run(['backup', s.out], { ...s.env, ENVELO_TEST_TAR: fake });
  assert.notEqual(bad.code, 0);
  assert.deepEqual(fs.readdirSync(s.out), []);
});

// ---- follow-ups: receipt check, health -------------------------------------

async function tarballWith(s, mutate) {
  const file = await backupOf(s);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-mut-'));
  require('node:child_process').execFileSync('tar', ['-xzf', file, '-C', dir]);
  mutate(dir);
  const out = path.join(s.out, 'mutated.tar.gz');
  require('node:child_process').execFileSync('tar', ['-czf', out, '-C', dir, ...fs.readdirSync(dir)]);
  return out;
}

test('restore skips a receipt that does not decrypt, says which, and restores the rest', async () => {
  const receipt = (dir) => path.join(dir, 'receipts', 'u1', 'r1.bin');
  const keyOf = (dir) => Buffer.from(fs.readFileSync(path.join(dir, 'secret.key'), 'utf8').trim(), 'base64');
  const cases = {
    damaged: (dir) => {
      const buf = fs.readFileSync(receipt(dir));
      buf[buf.length - 1] ^= 0xff;
      fs.writeFileSync(receipt(dir), buf);
    },
    'other key': (dir) => fs.writeFileSync(receipt(dir), store.encrypt(crypto.randomBytes(32), Buffer.from('x'), 'envelo:receipt:u1:r1')),
    'wrong context': (dir) => fs.writeFileSync(receipt(dir), store.encrypt(keyOf(dir), Buffer.from('x'), 'envelo:receipt:u2:r1')),
    truncated: (dir) => fs.writeFileSync(receipt(dir), 'short'),
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const s = makeInstall('From the backup');
    fs.writeFileSync(path.join(s.dataDir, 'receipts', 'u1', 'r2.bin'), store.encrypt(s.key, Buffer.from('image/png\ngood'), 'envelo:receipt:u1:r2'));
    const file = await tarballWith(s, mutate);
    fs.writeFileSync(path.join(s.dataDir, 'db.json'), 'something else');
    const r = await run(['restore', file], s.env);
    assert.equal(r.code, 0, `${name}: ${r.stderr}`);
    assert.match(r.stderr, /skipp/i, name);
    assert.match(r.stderr, /receipts\/u1\/r1\.bin/, name);
    assert.match(r.stdout, /1 receipt decrypts/, name);
    assert.equal(readDb(s.dataDir, s.keyFile).budgets.u1.name, 'From the backup', name);
    assert.ok(!fs.existsSync(path.join(s.dataDir, 'receipts', 'u1', 'r1.bin')), name);
    assert.ok(fs.existsSync(path.join(s.dataDir, 'receipts', 'u1', 'r2.bin')), name);
  }
});

test('restore accepts receipts made by the server and older unbound ones, and says it checked them', async () => {
  const s = makeInstall('Receipts ok');
  fs.writeFileSync(path.join(s.dataDir, 'receipts', 'u1', 'r2.bin'), store.encrypt(s.key, Buffer.from('image/png\nold')));
  fs.writeFileSync(path.join(s.dataDir, 'receipts', 'u1', 'notes.txt'), 'not a receipt');
  const file = await backupOf(s);
  const r = await run(['restore', file], s.env);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /2 receipts decrypt/i);
});

// A fake server for `envelo health`.
async function withHealth(payload, fn, status = 200) {
  const server = http.createServer((req, res) => {
    res.statusCode = req.url === '/api/health' ? status : 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(payload));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { return await fn(String(server.address().port)); } finally { server.close(); }
}
const GB = 1024 ** 3;
const goodHealth = () => ({ ok: true, version: '0.3.2', lastWriteAt: new Date(Date.now() - 5 * 60000).toISOString(), lastBackupAt: new Date(Date.now() - 3600000).toISOString(), backupAgeHours: 1, freeDiskBytes: 20 * GB });

test('health prints the version, last save, newest backup and free disk, and exits 0', async () => {
  const s = makeInstall();
  const r = await withHealth(goodHealth(), (port) => run(['health'], { ...s.env, PORT: port }));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /0\.3\.2/);
  assert.match(r.stdout, /Last save/i);
  assert.match(r.stdout, /Newest backup.*1(\.0)? hours? old/i);
  assert.match(r.stdout, /Free disk.*20(\.0)? GB/i);
  assert.doesNotMatch(r.stdout + r.stderr, /warning/i);
});

test('health warns, and exits non-zero, when saves go on without backups, or for little free disk', async () => {
  const s = makeInstall();
  const iso = (ms) => new Date(ms).toISOString();
  const now = Date.now();
  const HOUR = 3600000;
  const at = (write, backup) => ({ ...goodHealth(), lastWriteAt: iso(write), lastBackupAt: backup === null ? null : iso(backup), backupAgeHours: backup === null ? null : (now - backup) / HOUR });
  // Saved 6 minutes ago, newest backup 30 hours old: backups have stopped.
  let r = await withHealth(at(now - 0.1 * HOUR, now - 30 * HOUR), (port) => run(['health'], { ...s.env, PORT: port }));
  assert.notEqual(r.code, 0);
  assert.match(r.stdout + r.stderr, /warning.*more than 24 hours/i);
  // Data, but no backup at all.
  r = await withHealth(at(now - HOUR, null), (port) => run(['health'], { ...s.env, PORT: port }));
  assert.notEqual(r.code, 0);
  assert.match(r.stdout + r.stderr, /warning.*no backup/i);
  // Exactly 24 hours between the backup and the last save is fine.
  r = await withHealth(at(now - HOUR, now - 25 * HOUR), (port) => run(['health'], { ...s.env, PORT: port }));
  assert.equal(r.code, 0, r.stdout);
  r = await withHealth({ ...goodHealth(), freeDiskBytes: 0.5 * GB }, (port) => run(['health'], { ...s.env, PORT: port }));
  assert.notEqual(r.code, 0);
  assert.match(r.stdout + r.stderr, /warning.*1 GB.*disk/i);
  assert.match(r.stdout, /0\.5 GB/);
});

test('health does not warn about an idle instance: no saves, so no new backups', async () => {
  // Daily backups are taken at the first save of a day. Nothing saved for
  // three days: the newest backup is old, and that is fine.
  const s = makeInstall();
  const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
  const r = await withHealth({ ...goodHealth(), lastWriteAt: ago(72), lastBackupAt: ago(72.01), backupAgeHours: 72.01 }, (port) => run(['health'], { ...s.env, PORT: port }));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Newest backup.*72 hours old/);
  assert.doesNotMatch(r.stdout + r.stderr, /warning/i);
});

test('health asks 127.0.0.1, and says so if Envelo gives no details', async () => {
  const s = makeInstall();
  let host = null;
  const server = http.createServer((req, res) => {
    host = req.headers.host;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, version: '0.4.0' }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    const port = String(server.address().port);
    const r = await run(['health'], { ...s.env, PORT: port });
    assert.equal(host, `127.0.0.1:${port}`);
    // Only { ok, version }: Envelo did not see this as the machine itself.
    assert.notEqual(r.code, 0);
    assert.match(r.stdout, /0\.4\.0/);
    assert.match(r.stdout, /warning.*details/i);
    assert.doesNotMatch(r.stdout, /none yet/);
  } finally {
    server.close();
  }
});

test('health gets the details from a real Envelo server on this machine', async () => {
  const { createApp } = require('../server/server.js');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-cli-health-'));
  // Behind a proxy that trusts every socket, too: the details still need
  // the socket to be this machine's.
  const server = createApp({ dataDir, publicDir: path.join(__dirname, '..'), registration: 'open', trustProxy: true });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    const port = String(server.address().port);
    const r = await run(['health'], { DATA_DIR: dataDir, KEY_FILE: path.join(dataDir, 'secret.key'), PORT: port });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Last save:\s+none yet/);
    assert.match(r.stdout, /Free disk:\s+(\d|unknown)/);
    assert.doesNotMatch(r.stdout, /warning/i);
  } finally {
    server.closeAllConnections?.();
    await new Promise((done) => server.close(done));
  }
});

test('health copes with a fresh server: no save, no backup, unknown disk', async () => {
  const s = makeInstall();
  const r = await withHealth({ ok: true, version: '0.3.2', lastWriteAt: null, lastBackupAt: null, backupAgeHours: null, freeDiskBytes: null }, (port) => run(['health'], { ...s.env, PORT: port }));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Last save.*none yet/i);
  assert.match(r.stdout, /Newest backup.*none yet/i);
  assert.match(r.stdout, /Free disk.*unknown/i);
});

test('health exits non-zero when the server is unreachable or unhealthy', async () => {
  const s = makeInstall();
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  let r = await run(['health'], { ...s.env, PORT: String(port) });
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /not answering on port/);
  r = await withHealth({ error: 'x' }, (p) => run(['health'], { ...s.env, PORT: p }), 503);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /503/);
});

test('health is in the help text and needs no admin token', async () => {
  const s = makeInstall();
  fs.rmSync(path.join(s.dataDir, 'admin.token'));
  const h = await run(['help'], s.env);
  assert.match(h.stdout, /envelo health/);
  const r = await withHealth(goodHealth(), (port) => run(['health'], { ...s.env, PORT: port }));
  assert.equal(r.code, 0, r.stderr);
});

// ---- 0.4.1 --------------------------------------------------------------

test('invite prints a one-time link: the full address when known, else the path to put it after', async () => {
  const s = makeInstall();
  const token = 'T'.repeat(43);
  let answer = null;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { email } = JSON.parse(body);
      res.setHeader('Content-Type', 'application/json');
      if (email === 'taken@example.com') {
        res.statusCode = 409;
        return res.end(JSON.stringify({ error: 'taken@example.com already has an account.' }));
      }
      return res.end(JSON.stringify({ email, path: `/?invite=${token}`, url: answer, expiresAt: '2026-12-24T10:00:00.000Z' }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const env = { ...s.env, PORT: String(server.address().port), PUBLIC_ORIGIN: '' };
  try {
    // No PUBLIC_ORIGIN anywhere: the path, and what to put in front.
    const bare = await run(['invite', 'friend@example.com'], env);
    assert.equal(bare.code, 0, bare.stderr);
    assert.match(bare.stdout, new RegExp(`/\\?invite=${token}`));
    assert.match(bare.stdout, /Put the address of this Envelo in front/);
    assert.match(bare.stdout, /once/);
    assert.match(bare.stdout, /2026-12-24/);
    // The server knows its address (PUBLIC_ORIGIN).
    answer = `https://budget.example.com/?invite=${token}`;
    const full = await run(['invite', 'friend@example.com'], env);
    assert.match(full.stdout, new RegExp(`https://budget\\.example\\.com/\\?invite=${token}`));
    assert.doesNotMatch(full.stdout, /in front/);
    // PUBLIC_ORIGIN set for the command only.
    answer = null;
    const own = await run(['invite', 'friend@example.com'], { ...env, PUBLIC_ORIGIN: 'https://home.example.org/' });
    assert.match(own.stdout, new RegExp(`https://home\\.example\\.org/\\?invite=${token}`));
    // An existing account gets no link.
    const taken = await run(['invite', 'taken@example.com'], env);
    assert.notEqual(taken.code, 0);
    assert.match(taken.stderr, /already has an account/);
  } finally {
    server.close();
  }
});

// ---- 0.4.1: half-written receipts, restoring a daily copy -------------------

test('backup leaves out a receipt that was still being written', async () => {
  const s = makeInstall();
  fs.writeFileSync(path.join(s.dataDir, 'receipts', 'u1', 'r3.bin.tmp'), 'half a rece');
  const file = await backupOf(s);
  const list = require('node:child_process').execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.ok(list.includes('receipts/u1/r1.bin'), list.join(' '));
  assert.ok(!list.some((e) => e.endsWith('.tmp')), list.join(' '));
});

test('restore also takes a daily copy from backups/: only db.json changes, the key and receipts stay', async () => {
  const s = makeInstall('Today');
  fs.mkdirSync(path.join(s.dataDir, 'backups'), { mode: 0o700 });
  const copy = path.join(s.dataDir, 'backups', 'db-2026-12-09.json');
  const yesterday = { users: { u1: { email: 'a@example.com' } }, budgets: { u1: { name: 'Yesterday' } }, sessions: {} };
  fs.writeFileSync(copy, store.encrypt(s.key, Buffer.from(JSON.stringify(yesterday)), 'envelo:db'), { mode: 0o600 });
  const r1 = path.join(s.dataDir, 'receipts', 'u1', 'r1.bin');
  const receipt = fs.readFileSync(r1);
  const log = path.join(s.root, 'chown.log');
  const r = await run(['restore', copy], { ...s.env, ENVELO_TEST_ENVELO_IDS: '1234:2345', ENVELO_TEST_LOG: log });
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(readDb(s.dataDir, s.keyFile).budgets.u1.name, 'Yesterday');
  assert.equal(fs.statSync(path.join(s.dataDir, 'db.json')).mode & 0o777, 0o600);
  assert.ok(chownLog(log).some((l) => l.includes('db.json') && l.endsWith(' 1234:2345')), chownLog(log).join('\n'));
  // The key, the receipts and the copy itself are untouched.
  assert.ok(fs.readFileSync(r1).equals(receipt));
  assert.equal(fs.readFileSync(s.keyFile, 'utf8').trim(), s.key.toString('base64'));
  assert.deepEqual(fs.readdirSync(s.etc), ['secret.key']);
  assert.ok(fs.existsSync(copy));
  // The database it replaced is kept next to it, and the output says where.
  const kept = fs.readdirSync(s.dataDir).filter((n) => n.startsWith('db.json.before-restore-'));
  assert.equal(kept.length, 1);
  assert.deepEqual(fs.readdirSync(s.dataDir).sort(), ['.encrypted', 'admin.token', 'backups', 'db.json', kept[0], 'receipts']);
  const before = JSON.parse(store.decrypt(s.key, fs.readFileSync(path.join(s.dataDir, kept[0])), { context: 'envelo:db', allowPlain: false }));
  assert.equal(before.budgets.u1.name, 'Today');
  assert.ok(r.stdout.includes(kept[0]), r.stdout);
  assert.deepEqual(fs.readdirSync(s.root).sort(), ['chown.log', 'data', 'etc', 'out']);
});

test('restore refuses a db copy the current key does not open, or a damaged one, and changes nothing', async () => {
  const s = makeInstall('Keep me');
  const copy = path.join(s.out, 'db-2026-12-01.json');
  const good = fs.readFileSync(path.join(s.dataDir, 'db.json'));
  const cases = [
    ['other key', store.encrypt(crypto.randomBytes(32), Buffer.from('{"users":{}}'), 'envelo:db'), /does not decrypt with the current key/],
    ['cut short', good.subarray(0, good.length - 10), /does not decrypt with the current key/],
    ['plain text', Buffer.from('{"users":{}}'), /not encrypted/],
    ['not a database', store.encrypt(s.key, Buffer.from('[1, 2'), 'envelo:db'), /not a valid Envelo database/],
  ];
  for (const [name, buf, message] of cases) {
    fs.writeFileSync(copy, buf);
    const r = await run(['restore', copy], s.env);
    assert.notEqual(r.code, 0, name);
    assert.match(r.stderr, message, name);
    assert.match(r.stderr, /Nothing was changed/, name);
    assert.equal(readDb(s.dataDir, s.keyFile).budgets.u1.name, 'Keep me', name);
    assert.deepEqual(fs.readdirSync(s.dataDir).sort(), ['.encrypted', 'admin.token', 'db.json', 'receipts'], name);
  }
});

test('the server\'s own advice for a damaged db.json works: envelo restore on its daily copy', async () => {
  const { createApp } = require('../server/server.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-cli-'));
  const dataDir = path.join(root, 'data');
  const listen = async () => {
    const server = createApp({ dataDir, publicDir: path.join(__dirname, '..'), registration: 'open' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  };
  let { server, base } = await listen();
  const reg = await fetch(`${base}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'kept@example.com', password: 'longenough1' }) });
  assert.equal(reg.status, 201);
  await new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  // The daily copy is taken at the first save; then db.json is cut short.
  const daily = fs.readdirSync(path.join(dataDir, 'backups')).filter((n) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(n));
  assert.equal(daily.length, 1);
  const dbFile = path.join(dataDir, 'db.json');
  fs.writeFileSync(dbFile, fs.readFileSync(dbFile).subarray(0, 40));
  let advice = '';
  try { await listen(); } catch (err) { advice = err.message; }
  const command = /envelo restore (\S+\.json)/.exec(advice);
  assert.ok(command, advice);
  const file = command[1].replace('db-YYYY-MM-DD.json', daily[0]);
  assert.equal(file, path.join(dataDir, 'backups', daily[0]));
  const r = await run(['restore', file], { DATA_DIR: dataDir, KEY_FILE: path.join(dataDir, 'secret.key') });
  assert.equal(r.code, 0, r.stderr + r.stdout);
  ({ server, base } = await listen());
  try {
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'kept@example.com', password: 'longenough1' }) });
    assert.equal(login.status, 200);
  } finally {
    await new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  }
});

// ---- 0.4.2 (OPS-10, OPS-12) ----

test('two backups in the same second both succeed with different names (OPS-10)', async () => {
  const s = makeInstall();
  const a = await run(['backup', s.out], s.env);
  const b = await run(['backup', s.out], s.env);
  assert.equal(a.code, 0, a.stderr);
  assert.equal(b.code, 0, b.stderr);
  assert.equal(fs.readdirSync(s.out).filter((f) => f.endsWith('.tar.gz')).length, 2);
});

test('backup refuses when the key does not open the database, and leaves no archive (OPS-10)', async () => {
  const s = makeInstall();
  fs.writeFileSync(s.keyFile, `${crypto.randomBytes(32).toString('base64')}\n`);
  const r = await run(['backup', s.out], s.env);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /does not open the database/);
  assert.doesNotMatch(r.stderr, /EEXIST|at .*\.js:/);
  assert.deepEqual(fs.readdirSync(s.out), []);
  fs.writeFileSync(s.keyFile, 'junk\n');
  const r2 = await run(['backup', s.out], s.env);
  assert.notEqual(r2.code, 0);
  assert.match(r2.stderr, /key/i);
  assert.deepEqual(fs.readdirSync(s.out), []);
});

test('restore answers a folder or a symlinked receipts folder in plain words (OPS-12)', async () => {
  const s = makeInstall();
  const folder = await run(['restore', s.out], s.env);
  assert.notEqual(folder.code, 0);
  assert.match(folder.stderr, /not a backup file/);
  assert.doesNotMatch(folder.stderr, /gzip|tar:/);
  const { execFileSync } = require('node:child_process');
  const w = path.join(s.root, 'sl');
  fs.mkdirSync(w);
  fs.copyFileSync(path.join(s.dataDir, 'db.json'), path.join(w, 'db.json'));
  fs.writeFileSync(path.join(w, 'secret.key'), fs.readFileSync(s.keyFile));
  fs.symlinkSync(s.keyFile, path.join(w, 'receipts'));
  const tgz = path.join(s.root, 'sym.tgz');
  execFileSync('tar', ['-czf', tgz, '-C', w, '.']);
  const r = await run(['restore', tgz], s.env);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /not a plain file|not a folder/);
  assert.doesNotMatch(r.stderr, /ENOTDIR|scandir/);
});

test('backup with a damaged database says what to do next and leaves no archive (OPS-10)', async () => {
  const s = makeInstall();
  fs.writeFileSync(path.join(s.dataDir, 'db.json'), 'damaged');
  const r = await run(['backup', s.out], s.env);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /envelo restore/);
  assert.deepEqual(fs.readdirSync(s.out), []);
});

test('health prints the setup notes Envelo gives (ALLOWED_HOSTS, TRUST_PROXY); they do not fail the check', async () => {
  const s = makeInstall();
  const notes = ['ALLOWED_HOSTS is not set, so Envelo answers requests for any host name.', 'TRUST_PROXY=1 believes X-Forwarded-For from every connection.'];
  const r = await withHealth({ ...goodHealth(), notes: [...notes, 42, { not: 'text' }] }, (port) => run(['health'], { ...s.env, PORT: port }));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  for (const n of notes) assert.ok(r.stdout.includes(`Note: ${n}`), r.stdout);
  assert.doesNotMatch(r.stdout, /Note: (42|\[object)/);
});

test('health prints the server\'s notes (CO-12: who may use a CRM on the local network) without failing', async () => {
  const s = makeInstall();
  const note = 'Sign-up is open, so only the owner\'s account can connect a CRM on this server\'s own network. Set CRM_LOCAL_NETWORK=everyone.';
  const r = await withHealth({ ...goodHealth(), notes: [note, 42, ''] }, (port) => run(['health'], { ...s.env, PORT: port }));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(`Note: ${note}`), r.stdout);
  assert.equal((r.stdout.match(/Note:/g) || []).length, 1, r.stdout);
  assert.doesNotMatch(r.stdout + r.stderr, /warning/i);
});
