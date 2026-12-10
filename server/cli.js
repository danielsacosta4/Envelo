#!/usr/bin/env node
'use strict';

// Admin commands, run on the server itself:
//
//   envelo users                     list accounts
//   envelo reset-password <email>    set a temporary password (changed at next sign-in)
//   envelo reset-2fa <email>         turn off two-step sign-in for someone who lost their phone
//   envelo delete-user <email>       delete an account and its data
//   envelo invite <email>            print a one-time sign-up link for someone
//   envelo registration [open|invite|closed]   who may create an account
//   envelo unlock <email>            clear the sign-in limits on an account
//   envelo backup [folder]           a .tar.gz of the data, receipts and key
//   envelo restore <file>            put such a backup back (stops the service),
//                                    or a daily copy of db.json from DATA_DIR/backups
//   envelo health                    version, last save, newest backup, free disk
//
// The account commands talk to the running server on this machine, proving
// themselves with the token the server writes to DATA_DIR/admin.token.
// backup and restore work on the files directly.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('./secure-store.js');

const DATA_DIR = process.env.DATA_DIR || '/var/lib/envelo';
const KEY_FILE = process.env.KEY_FILE || '/etc/envelo/secret.key';
const PORT = Number(process.env.PORT || 3000);

function usage() {
  console.log(`Envelo admin

  envelo users                     list accounts
  envelo reset-password <email>    give someone a temporary password
  envelo reset-2fa <email>         turn off two-step sign-in for someone
  envelo delete-user <email>       delete an account and all its data
  envelo invite <email>            print a one-time link that lets someone
                                   create an account (send it to them)
  envelo registration [mode]       show or set who may sign up:
                                   open, invite (default) or closed
  envelo unlock <email>            let someone sign in again after too many
                                   failed attempts
  envelo backup [folder]           save the data, receipts and encryption key
                                   to a .tar.gz (default folder: /root)
  envelo restore <file>            replace the data with such a backup
                                   (stops Envelo, keeps the current data aside);
                                   given a daily copy from ${path.join(DATA_DIR, 'backups')}
                                   (db-YYYY-MM-DD.json), replaces only db.json
  envelo health                    show the version, last save, newest backup
                                   and free disk space; exits with an error if
                                   Envelo is not answering or a warning shows
`);
}

async function call(command, body = {}) {
  let token;
  try {
    // The data folder belongs to the service user, so the token file is
    // opened without following links and must be a small plain file: this
    // command runs as root and must not be tricked into sending another file.
    const fd = fs.openSync(path.join(DATA_DIR, 'admin.token'), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > 200) throw new Error('not a token');
      token = fs.readFileSync(fd, 'utf8').trim();
    } finally {
      fs.closeSync(fd);
    }
    if (!/^[0-9a-f]{20,100}$/.test(token)) throw new Error('not a token');
  } catch {
    throw new Error(`Cannot read ${path.join(DATA_DIR, 'admin.token')}. Run this as root on the Envelo server while Envelo is running.`);
  }
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${PORT}/api/admin/${command}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(`Envelo is not answering on port ${PORT}. Is it running? (systemctl status envelo)`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed (${res.status}).`);
  return data;
}

// ---- health ------------------------------------------------------------

// The daily backup is taken at the first save of each day (and at startup
// when the data changed after the newest one), so a save more than this long
// after the newest backup means backups have stopped. (An idle instance makes
// no new backups, restarts included, and that is fine.)
const BACKUP_BEHIND_HOURS = 24;
const DISK_WARN_BYTES = 1024 ** 3;

const gb = (bytes) => `${Math.round((bytes / 1024 ** 3) * 10) / 10} GB`;
const hours = (h) => `${Math.round(h * 10) / 10} ${h === 1 ? 'hour' : 'hours'}`;
const when = (v) => {
  const d = typeof v === 'string' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

// GET /api/health on the local server (no sign-in needed). It is asked at
// 127.0.0.1: Envelo only shows the details to the machine itself. Prints a
// summary and returns false if a warning was printed.
async function health() {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${PORT}/api/health`);
  } catch {
    throw new Error(`Envelo is not answering on port ${PORT}. Is it running? (systemctl status envelo)`);
  }
  if (!res.ok) throw new Error(`Envelo answered ${res.status} on /api/health. See: journalctl -u envelo -n 50`);
  const answer = await res.json().catch(() => null);
  const h = answer && typeof answer === 'object' ? answer : {};
  const warnings = [];
  console.log(`Envelo ${h.version || '(unknown version)'} is running.`);
  if (!('lastWriteAt' in h)) {
    console.log(`Warning: Envelo gave no details (last save, backups, disk). It shows them only to requests from this machine; run this on the Envelo server itself, where port ${PORT} is Envelo.`);
    return false;
  }
  const saved = when(h.lastWriteAt);
  console.log(`Last save:      ${saved ? saved.toISOString() : 'none yet'}`);
  const backup = when(h.lastBackupAt);
  if (typeof h.backupAgeHours === 'number') {
    console.log(`Newest backup:  ${h.lastBackupAt || 'unknown time'} (${hours(h.backupAgeHours)} old)`);
  } else {
    console.log('Newest backup:  none yet');
  }
  const check = 'Check that the data folder is writable, and look for "Backup failed" in: journalctl -u envelo';
  if (saved && !backup) {
    warnings.push(`There is data but no backup of it. ${check}`);
  } else if (saved && saved.getTime() - backup.getTime() > BACKUP_BEHIND_HOURS * 3600000) {
    warnings.push(`The last save is more than ${BACKUP_BEHIND_HOURS} hours newer than the newest backup: the daily backups have stopped. ${check}`);
  }
  if (typeof h.freeDiskBytes === 'number') {
    console.log(`Free disk:      ${gb(h.freeDiskBytes)}`);
    if (h.freeDiskBytes < DISK_WARN_BYTES) warnings.push('Less than 1 GB of disk space is free. Free some space or give the container more disk.');
  } else {
    console.log('Free disk:      unknown');
  }
  // Advice about how Envelo is set up (ALLOWED_HOSTS, TRUST_PROXY, who may use a CRM on this
  // network): worth acting on, but not a fault, so it does not fail the check.
  for (const n of Array.isArray(h.notes) ? h.notes : []) if (typeof n === 'string' && n) console.log(`Note: ${n}`);
  for (const w of warnings) console.log(`Warning: ${w}`);
  return warnings.length === 0;
}

async function main() {
  const [command, email] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help') return usage();
  const needEmail = ['reset-password', 'reset-2fa', 'delete-user', 'invite', 'unlock'];
  if (needEmail.includes(command) && !email) throw new Error(`Usage: envelo ${command} <email>`);
  if (command === 'users') {
    const { users, invites = [], registration } = await call('users');
    if (!users.length) console.log('No accounts yet.');
    for (const u of users) console.log(`${u.email}${u.twofa ? '  (two-step sign-in on)' : ''}  created ${String(u.createdAt || '').slice(0, 10)}`);
    if (invites.length) console.log(`Invited, no account yet: ${invites.join(', ')}`);
    if (registration) console.log(`Sign-up: ${registration}`);
  } else if (command === 'invite') {
    // A one-time link, bound to this email: only its hash is kept, so it is
    // shown this once. Envelo sends no email; pass the link on yourself.
    const r = await call('invite', { email });
    const origin = String(process.env.PUBLIC_ORIGIN || '').trim().replace(/\/+$/, '');
    const link = r.url || (origin ? origin + r.path : null);
    const until = String(r.expiresAt || '').slice(0, 10);
    console.log(`Invite link for ${r.email} (it works once, for that email only${until ? `, until ${until}` : ''}):`);
    console.log('');
    console.log(`  ${link || r.path}`);
    console.log('');
    if (!link) console.log('Put the address of this Envelo in front, like https://budget.example.com/?invite=..., then send it to them.');
    else console.log('Send it to them. Opening it lets them create their account.');
  } else if (command === 'registration') {
    if (!email) {
      const { registration } = await call('users');
      console.log(`Sign-up is ${registration}. Change it with: envelo registration open|invite|closed`);
    } else {
      const r = await call('registration', { mode: email });
      console.log(`Sign-up is now ${r.registration}.`);
    }
  } else if (command === 'reset-password') {
    const r = await call('reset-password', { email });
    console.log(`Temporary password for ${r.email}: ${r.temporaryPassword}`);
    console.log('They will choose a new one when they sign in. Their other sessions were signed out.');
  } else if (command === 'reset-2fa') {
    const r = await call('reset-2fa', { email });
    console.log(`Two-step sign-in is off for ${r.email}. They can turn it on again in Settings.`);
  } else if (command === 'unlock') {
    const r = await call('unlock', { email });
    console.log(`${r.email} can sign in again (the failed attempts were cleared).`);
  } else if (command === 'backup') {
    const file = backup(email || '/root');
    console.log(`Backup written to ${file}`);
    console.log('It holds the encryption key: keep it somewhere safe, away from this container.');
  } else if (command === 'restore') {
    if (!email) throw new Error('Usage: envelo restore <backup file>');
    await restore(email);
  } else if (command === 'health') {
    if (!(await health())) process.exitCode = 1;
  } else if (command === 'delete-user') {
    const r = await call('delete-user', { email });
    console.log(`Deleted ${r.email} and all their data.`);
  } else {
    usage();
    process.exitCode = 1;
  }
}

// ---- backup and restore ------------------------------------------------

// A backup holds db.json, .encrypted, receipts/ and the key (under this
// name). `backups/` only holds older copies of db.json, and `admin.token` is
// made fresh at each start.
const BACKUP_KEY = 'secret.key';
const BACKUP_PARTS = ['db.json', '.encrypted', 'receipts'];

function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

function tar(args) {
  const bin = (testMode() && process.env.ENVELO_TEST_TAR) || 'tar';
  const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`Cannot run tar: ${r.error.message}`);
  return r;
}

// The key the service uses: KEY_FILE, or one an older setup kept next to the data.
function currentKeyFile() {
  if (fs.existsSync(KEY_FILE)) return KEY_FILE;
  const local = path.join(DATA_DIR, 'secret.key');
  if (fs.existsSync(local)) return local;
  return null;
}

function explain(err, what) {
  if (err && (err.code === 'EACCES' || err.code === 'EPERM')) return `No permission to read ${what}. Run this as root.`;
  if (err && err.code === 'ENOENT') return `${what} does not exist.`;
  return `Cannot read ${what}: ${err.message}`;
}

function backup(dir) {
  const dataDir = path.resolve(DATA_DIR);
  const db = path.join(dataDir, 'db.json');
  try { fs.accessSync(db, fs.constants.R_OK); } catch (err) { throw new Error(explain(err, db)); }
  const keyFile = currentKeyFile();
  if (!keyFile) throw new Error(`No encryption key found (${KEY_FILE}). A backup without it could not be read.`);
  let key;
  try { key = fs.readFileSync(keyFile); } catch (err) { throw new Error(explain(err, keyFile)); }
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`${dir} is not a folder.`);

  // The key must open the database, or the backup could never be restored.
  try {
    const buf = fs.readFileSync(db);
    store.decrypt(readKeyFile(keyFile), buf, { context: 'envelo:db', allowPlain: !fs.existsSync(path.join(dataDir, '.encrypted')) });
  } catch (err) {
    if (err.code === 'EACCES' || err.code === 'EPERM') throw new Error(explain(err, db));
    if (/is not a 32-byte base64 key/.test(err.message)) throw new Error(`The encryption key is damaged: ${err.message} A backup with it could not be restored.`);
    throw new Error(`The encryption key ${keyFile} does not open the database ${db} (wrong key, or the file is damaged). Nothing was backed up. If the database is damaged, restore an older backup with "envelo restore <file>" (a daily copy in ${path.join(dataDir, 'backups')} or an earlier "envelo backup"), then make a new backup.`);
  }
  const base = path.join(path.resolve(dir), `envelo-backup-${stamp()}`);
  // Two backups in the same second get -2, -3, ... instead of failing.
  let out;
  for (let n = 1; ; n++) {
    out = n === 1 ? `${base}.tar.gz` : `${base}-${n}.tar.gz`;
    if (!fs.existsSync(out)) break;
  }
  // The key goes into the archive under a fixed name, from a private folder.
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-key-'));
  try {
    fs.writeFileSync(path.join(keyDir, BACKUP_KEY), key, { mode: 0o600 });
    // Created private before tar writes into it.
    fs.closeSync(fs.openSync(out, 'wx', 0o600));
    const parts = BACKUP_PARTS.filter((p) => fs.existsSync(path.join(dataDir, p)));
    // A .tmp file is one the server is still writing (or a leftover of one
    // that never finished): never part of a backup.
    const r = tar(['-czf', out, '--exclude=*.tmp', '-C', dataDir, ...parts, '-C', keyDir, BACKUP_KEY]);
    if (r.status === 1) {
      // GNU tar: some file changed while it was read (Envelo was saving).
      // db.json is replaced in one rename, so the copy in the archive is whole.
      console.error(`Warning: a file changed while it was being read; the backup was kept.\n${(r.stderr || '').trim()}`);
    } else if (r.status !== 0) {
      fs.rmSync(out, { force: true });
      throw new Error(`tar could not write the backup: ${(r.stderr || '').trim()}`);
    }
    fs.chmodSync(out, 0o600);
  } finally {
    fs.rmSync(keyDir, { recursive: true, force: true });
  }
  return out;
}

// Steps that change the system go through these two, so tests can run
// without systemd or root: with ENVELO_TEST_NO_SYSTEMCTL=1 they do nothing
// (chown only notes what it would do in ENVELO_TEST_LOG, if set).
const testMode = () => process.env.ENVELO_TEST_NO_SYSTEMCTL === '1';
function systemctl(action) {
  if (testMode()) return;
  const r = spawnSync('systemctl', [action, 'envelo'], { stdio: 'inherit' });
  if (r.error || r.status !== 0) throw new Error(`systemctl ${action} envelo failed.`);
}
function chown(file, uid, gid) {
  if (testMode()) {
    if (process.env.ENVELO_TEST_LOG) fs.appendFileSync(process.env.ENVELO_TEST_LOG, `chown ${file} ${uid}:${gid}\n`);
    return;
  }
  fs.lchownSync(file, uid, gid);
}

// The envelo service user's { uid, gid }, or null when there is none.
function serviceUser() {
  if (testMode() && process.env.ENVELO_TEST_ENVELO_IDS) {
    const [uid, gid] = process.env.ENVELO_TEST_ENVELO_IDS.split(':').map(Number);
    return { uid, gid };
  }
  const id = (flag) => {
    const r = spawnSync('id', [flag, 'envelo'], { encoding: 'utf8' });
    return r.status === 0 ? Number(r.stdout.trim()) : null;
  };
  const uid = id('-u');
  const gid = id('-g');
  return uid !== null && gid !== null ? { uid, gid } : null;
}

// Reads a key file. Unlike secure-store's loadKey it never creates one.
function readKeyFile(file) {
  const key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error(`${file} is not a 32-byte base64 key.`);
  return key;
}

// Checks an extracted backup: only the expected plain files and folders, a
// key, and a database that decrypts with that key. Returns the key.
function checkExtracted(dir) {
  const walk = (rel) => {
    const st = fs.lstatSync(path.join(dir, rel));
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(path.join(dir, rel))) walk(path.join(rel, name));
    } else if (!st.isFile()) {
      throw new Error(`The backup holds ${rel}, which is not a plain file. Refusing to restore it.`);
    }
  };
  for (const name of fs.readdirSync(dir)) {
    if (![...BACKUP_PARTS, BACKUP_KEY].includes(name)) {
      throw new Error(`The backup holds an unexpected file (${name}). Is it an Envelo backup?`);
    }
    walk(name);
    // Some tar builds unpack a symlink as a plain file: receipts must still be a folder.
    if (name === 'receipts' && !fs.lstatSync(path.join(dir, name)).isDirectory()) {
      throw new Error('The backup holds receipts as a file, not a folder. Refusing to restore it.');
    }
  }
  const keyPath = path.join(dir, BACKUP_KEY);
  const dbPath = path.join(dir, 'db.json');
  if (!fs.existsSync(dbPath)) throw new Error('The backup has no db.json. Is it an Envelo backup?');
  if (!fs.existsSync(keyPath)) throw new Error('The backup has no encryption key (secret.key).');
  let key;
  try {
    key = readKeyFile(keyPath);
  } catch (err) {
    throw new Error(`The key in the backup is damaged: ${err.message}`);
  }
  const buf = fs.readFileSync(dbPath);
  const marked = fs.existsSync(path.join(dir, '.encrypted'));
  let text;
  try {
    text = store.decrypt(key, buf, { context: 'envelo:db', allowPlain: !marked }).toString('utf8');
  } catch (err) {
    if (/not encrypted/.test(err.message)) {
      if (buf.length < 32) throw new Error('The database in the backup is truncated (the file is too short).');
      throw new Error('The database in the backup is not encrypted, although that Envelo had saved encrypted data. Refusing to restore it.');
    }
    throw new Error('The database in the backup does not decrypt with the key in the backup (wrong key, or the file is damaged or truncated). Nothing was changed.');
  }
  try {
    const db = JSON.parse(text);
    if (!db || typeof db !== 'object' || !db.users) throw new Error('no users');
  } catch {
    throw new Error('The database in the backup decrypts but is not a valid Envelo database (truncated or damaged). Nothing was changed.');
  }
  return { key, ...checkReceipts(dir, key, marked) };
}

// Every receipt (receipts/<folder>/<id>.bin) must decrypt with the backup's
// key. The server binds each one to its folder and id
// (`envelo:receipt:<folder>:<id>`, see server.js), so a file that is damaged
// or moved in the archive is found here instead of when someone opens it.
// A damaged receipt (say, half written when the disk filled up) must not
// make the whole backup useless: it is listed and left out, and its
// transaction shows no attachment. Returns { receipts: how many decrypt,
// damaged: their paths in the backup }.
function checkReceipts(dir, key, marked) {
  const root = path.join(dir, 'receipts');
  const damaged = [];
  let receipts = 0;
  if (!fs.existsSync(root)) return { receipts, damaged };
  for (const folder of fs.readdirSync(root)) {
    const folderPath = path.join(root, folder);
    if (!fs.statSync(folderPath).isDirectory()) continue;
    for (const name of fs.readdirSync(folderPath)) {
      if (!name.endsWith('.bin')) continue;
      try {
        store.decrypt(key, fs.readFileSync(path.join(folderPath, name)), { context: `envelo:receipt:${folder}:${name.slice(0, -4)}`, allowPlain: !marked });
        receipts++;
      } catch {
        damaged.push(`receipts/${folder}/${name}`);
      }
    }
  }
  return { receipts, damaged };
}

// Copies the extracted backup into the new data folder with the given owner
// and private modes (0700 folders, 0600 files).
function copyInto(src, dest, uid, gid) {
  if (fs.lstatSync(src).isDirectory()) {
    fs.mkdirSync(dest, { mode: 0o700 });
    fs.chmodSync(dest, 0o700);
    chown(dest, uid, gid);
    for (const name of fs.readdirSync(src)) copyInto(path.join(src, name), path.join(dest, name), uid, gid);
  } else {
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(dest, 0o600);
    chown(dest, uid, gid);
  }
}

// Owner for the restored data: the envelo user (the service runs as it),
// else the old data folder's owner, else whoever runs this.
function dataOwner(dataDir) {
  const user = serviceUser();
  if (user) return user;
  try {
    const st = fs.statSync(dataDir);
    return { uid: st.uid, gid: st.gid };
  } catch { /* no data folder */ }
  return { uid: process.getuid(), gid: process.getgid() };
}

async function waitHealthy(seconds) {
  for (let i = 0; i < seconds; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/health`);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

// Starts Envelo after a restore and waits until it answers.
async function startRestored() {
  console.log('Starting Envelo...');
  systemctl('start');
  const healthSeconds = testMode() ? Number(process.env.ENVELO_TEST_HEALTH_SECONDS || 0) : 30;
  if (!healthSeconds) {
    console.log('Restored.');
  } else if (await waitHealthy(healthSeconds)) {
    console.log('Envelo is running with the restored data.');
  } else {
    throw new Error(`The data was restored, but Envelo did not report healthy within ${healthSeconds} seconds. See: journalctl -u envelo -n 50`);
  }
}

// A copy of db.json (the server's daily DATA_DIR/backups/db-YYYY-MM-DD.json,
// the updater's pre-update-*.json) rather than a .tar.gz from `envelo backup`:
// encrypted ("ENV1"/"ENV2") or plain JSON. A gzip file never is.
function isDbCopy(file) {
  const head = Buffer.alloc(32);
  const fd = fs.openSync(file, 'r');
  let n;
  try { n = fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  const start = head.subarray(0, n);
  if (start[0] === 0x1f && start[1] === 0x8b) return false;
  return /^ENV[12]/.test(start.toString('latin1')) || start.toString('utf8').trimStart().startsWith('{');
}

// Puts a copy of db.json back: only db.json changes. The key and receipts
// stay as they are, and the copy must decrypt with the key in use. The
// current db.json is kept next to it as db.json.before-restore-<time>.
async function restoreDbCopy(file, dataDir) {
  const keyFile = currentKeyFile();
  if (!keyFile) throw new Error(`No encryption key found (${KEY_FILE}). A copy of db.json can only be read with the key it was saved with. Nothing was changed.`);
  let key;
  try {
    key = readKeyFile(keyFile);
  } catch (err) {
    throw new Error(`${err.code ? explain(err, keyFile) : err.message} Nothing was changed.`);
  }
  const marked = fs.existsSync(path.join(dataDir, '.encrypted'));
  let text;
  try {
    text = store.decrypt(key, fs.readFileSync(file), { context: 'envelo:db', allowPlain: !marked }).toString('utf8');
  } catch (err) {
    if (/not encrypted/.test(err.message)) throw new Error(`${file} is not encrypted, although this Envelo has saved encrypted data. Refusing to restore it. Nothing was changed.`);
    throw new Error(`${file} does not decrypt with the current key (${keyFile}): it was saved with another key, or it is damaged or cut short. Nothing was changed.`);
  }
  try {
    const db = JSON.parse(text);
    if (!db || typeof db !== 'object' || !db.users) throw new Error('no users');
  } catch {
    throw new Error(`${file} decrypts but is not a valid Envelo database (cut short or damaged). Nothing was changed.`);
  }
  console.log(`${file} is a complete copy of the database and decrypts with the current key.`);

  const when = stamp();
  const { uid, gid } = dataOwner(dataDir);
  const dbFile = path.join(dataDir, 'db.json');
  const aside = `${dbFile}.before-restore-${when}`;
  let staged = null;
  let movedAside = false;
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      chown(dataDir, uid, gid);
    }
    // Copied in under another name first, so the swap is two renames.
    staged = `${dbFile}.restoring-${when}`;
    fs.copyFileSync(file, staged, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(staged, 0o600);
    chown(staged, uid, gid);
    console.log('Stopping Envelo...');
    systemctl('stop');
    try {
      if (fs.existsSync(dbFile)) {
        fs.renameSync(dbFile, aside);
        movedAside = true;
      }
      fs.renameSync(staged, dbFile);
      staged = null;
    } catch (err) {
      let undone = true;
      try {
        if (movedAside && !fs.existsSync(dbFile)) fs.renameSync(aside, dbFile);
      } catch (undoErr) {
        undone = false;
        console.error(`Could not put the previous database back: ${undoErr.message}. It is in ${aside}.`);
      }
      try { systemctl('start'); } catch { /* reported by systemctl */ }
      throw new Error(`Restore failed; ${undone ? 'the previous database was put back' : 'the previous database could NOT be put back automatically'}. ${err.message}`);
    }
  } finally {
    if (staged) fs.rmSync(staged, { force: true });
  }
  if (movedAside) console.log(`The database from before the restore is kept as ${aside}.`);
  await startRestored();
}

async function restore(file) {
  const dataDir = path.resolve(DATA_DIR);
  const keyFile = path.resolve(KEY_FILE);
  try { fs.accessSync(file, fs.constants.R_OK); } catch (err) { throw new Error(explain(err, file)); }
  // Tab completion easily stops at the folder the backup is in.
  const kind = fs.statSync(file);
  if (!kind.isFile()) throw new Error(`${file} is ${kind.isDirectory() ? 'a folder' : 'a special file'}, not a backup file. Nothing was changed.`);
  if (!testMode() && process.getuid && process.getuid() !== 0) throw new Error('Run envelo restore as root.');
  if (isDbCopy(file)) return restoreDbCopy(file, dataDir);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-restore-'));
  let staged = null;
  try {
    const list = tar(['-tzf', file]);
    if (list.status !== 0) throw new Error(`${file} is not a readable .tar.gz (truncated or damaged). Nothing was changed.\n${(list.stderr || '').trim()}`);
    for (const entry of list.stdout.split('\n').filter(Boolean)) {
      const clean = entry.replace(/^\.\//, '');
      if (path.isAbsolute(clean) || clean.split('/').includes('..')) throw new Error(`The backup holds an unsafe path (${entry}). Refusing to restore it.`);
    }
    const x = tar(['-xzf', file, '-C', tmp, '--no-same-owner', '--no-same-permissions']);
    if (x.status !== 0) throw new Error(`Cannot extract ${file} (truncated or damaged). Nothing was changed.\n${(x.stderr || '').trim()}`);
    const { key, receipts, damaged } = checkExtracted(tmp);
    console.log('The backup is complete and decrypts with its key.');
    if (receipts) console.log(`${receipts} ${receipts === 1 ? 'receipt decrypts' : 'receipts decrypt'} too.`);
    if (damaged.length) {
      console.error(`Warning: skipping ${damaged.length} damaged ${damaged.length === 1 ? 'receipt' : 'receipts'} that ${damaged.length === 1 ? 'does' : 'do'} not decrypt with the key in the backup (damaged or cut short); ${damaged.length === 1 ? 'its transaction' : 'their transactions'} will show no attachment:\n  ${damaged.join('\n  ')}`);
      for (const rel of damaged) fs.rmSync(path.join(tmp, rel), { force: true });
    }

    const when = stamp();
    const { uid, gid } = dataOwner(dataDir);
    // The new data folder is built next to the old one first, so the swap
    // below is two renames.
    staged = `${dataDir}.restoring-${when}`;
    fs.mkdirSync(staged, { mode: 0o700 });
    fs.chmodSync(staged, 0o700);
    chown(staged, uid, gid);
    for (const name of fs.readdirSync(tmp)) {
      if (name !== BACKUP_KEY) copyInto(path.join(tmp, name), path.join(staged, name), uid, gid);
    }

    console.log('Stopping Envelo...');
    systemctl('stop');
    const aside = `${dataDir}.before-restore-${when}`;
    let movedAside = false;
    let keyAside = null;
    try {
      if (fs.existsSync(dataDir)) {
        fs.renameSync(dataDir, aside);
        movedAside = true;
      }
      fs.renameSync(staged, dataDir);
      staged = null;

      // Install the key from the backup unless it is the one already in use.
      // The live key file is only read, never created here; an existing one
      // that differs is kept next to it. The service (group envelo) reads it.
      const keyExists = fs.existsSync(keyFile);
      let current = null;
      if (keyExists) {
        try { current = readKeyFile(keyFile); } catch { /* damaged: replaced below */ }
      }
      if (!current || !current.equals(key)) {
        const keyGid = (serviceUser() || { gid }).gid;
        if (keyExists) {
          keyAside = `${keyFile}.before-restore-${when}`;
          fs.renameSync(keyFile, keyAside);
        }
        const keyDir = path.dirname(keyFile);
        if (!fs.existsSync(keyDir)) {
          fs.mkdirSync(keyDir, { recursive: true, mode: 0o750 });
          fs.chmodSync(keyDir, 0o750);
          chown(keyDir, 0, keyGid);
        }
        const tmpKey = `${keyFile}.new`;
        fs.rmSync(tmpKey, { force: true });
        fs.writeFileSync(tmpKey, fs.readFileSync(path.join(tmp, BACKUP_KEY)), { mode: 0o600, flag: 'wx' });
        chown(tmpKey, 0, keyGid);
        fs.chmodSync(tmpKey, 0o640);
        fs.renameSync(tmpKey, keyFile);
        console.log(`Installed the key from the backup in ${keyFile}${keyAside ? ` (the old key is kept as ${keyAside})` : ''}.`);
      }
    } catch (err) {
      // Put the old data and key back, and start Envelo again.
      let undone = true;
      try {
        if (movedAside) {
          if (fs.existsSync(dataDir)) fs.renameSync(dataDir, `${dataDir}.failed-restore-${when}`);
          fs.renameSync(aside, dataDir);
        }
        if (keyAside) fs.renameSync(keyAside, keyFile);
      } catch (undoErr) {
        undone = false;
        console.error(`Could not put the previous data back: ${undoErr.message}`);
        if (movedAside) console.error(`The previous data is in ${aside}${keyAside ? ` and the previous key in ${keyAside}` : ''}.`);
      }
      try { systemctl('start'); } catch { /* reported by systemctl */ }
      if (!undone) throw new Error(`Restore failed and the previous data could NOT be put back automatically. ${err.message}`);
      throw new Error(`Restore failed; the previous data was put back. ${err.message}`);
    }
    if (movedAside) console.log(`The data from before the restore is kept in ${aside}.`);
    await startRestored();
  } finally {
    if (staged) fs.rmSync(staged, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = { backup, restore, stamp };
