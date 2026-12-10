// Checks of the container installer that run without root, systemd or /etc:
// the scripts parse, and the functions that change files work on temp
// folders (ENVELO_ETC / ENVELO_DATA_DIR).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'install', 'envelo-container.sh');

function bash(code, env = {}) {
  const r = spawnSync('bash', ['-c', code], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Runs `code` with the installer's functions loaded and its folders moved
// into a temp folder.
function withScript(code) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  const etc = path.join(tmp, 'etc');
  const data = path.join(tmp, 'data');
  fs.mkdirSync(etc);
  fs.mkdirSync(data);
  const r = bash(`source "$SCRIPT"\n${code}`, { SCRIPT, ENVELO_ETC: etc, ENVELO_DATA_DIR: data });
  return { ...r, etc, data };
}

// The scripts the installer writes out (the update and envelo commands).
function heredoc(name) {
  const text = fs.readFileSync(SCRIPT, 'utf8');
  const m = text.match(new RegExp(`<<'${name}'\\n([\\s\\S]*?)\\n${name}\\n`));
  assert.ok(m, `heredoc ${name}`);
  return m[1];
}

test('the install scripts parse (bash -n)', () => {
  const files = [SCRIPT, path.join(ROOT, 'scripts', 'install.sh'), path.join(ROOT, 'scripts', 'install-proxmox.sh')];
  for (const file of files) {
    const r = spawnSync('bash', ['-n', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${file}: ${r.stderr}`);
  }
  for (const name of ['UPDATER', 'CLI']) {
    const r = spawnSync('bash', ['-n'], { input: heredoc(name), encoding: 'utf8' });
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
  }
});

test('write_config keeps unknown lines and only changes known keys', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  fs.writeFileSync(path.join(tmp, 'envelo.env'), [
    '# my notes',
    'REPO=old/repo',
    'PUBLIC_ORIGIN=https://budget.example.com',
    'PORT=8080',
    'GITHUB_TOKEN=ghp_old',
    'DATA_DIR=/srv/envelo',
    '',
    'PORT=9999',
    'TRUST_PROXY=10.0.0.2',
  ].join('\n'));
  fs.writeFileSync(path.join(tmp, 'update.env'), '# token for a private repo\nGITHUB_TOKEN=ghp_old\nEXTRA=1\n');
  const r = bash(`source "$SCRIPT"
    load_env "$ENVELO_ETC/envelo.env"; load_env "$ENVELO_ETC/update.env"
    REF=main; check_settings; write_config
    echo "data_dir=[\${DATA_DIR:-}]"`, { SCRIPT, ENVELO_ETC: tmp });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /data_dir=\[\]/, 'load_env no longer takes DATA_DIR');
  assert.equal(fs.readFileSync(path.join(tmp, 'envelo.env'), 'utf8'), [
    '# my notes',
    'REPO=old/repo',
    'PUBLIC_ORIGIN=https://budget.example.com',
    'PORT=9999',
    'DATA_DIR=/srv/envelo',
    '',
    'TRUST_PROXY=10.0.0.2',
    'REF=main',
    'AUTOLOGIN=0',
    'REGISTRATION=invite',
    '',
  ].join('\n'));
  assert.equal(fs.readFileSync(path.join(tmp, 'update.env'), 'utf8'), '# token for a private repo\nGITHUB_TOKEN=ghp_old\nEXTRA=1\n');
  assert.equal(fs.statSync(path.join(tmp, 'envelo.env')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(tmp, 'update.env')).mode & 0o777, 0o600);
  assert.ok(!fs.existsSync(path.join(tmp, 'envelo.env.new')));
});

test('write_config creates fresh files on a new install', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  const r = bash(`source "$SCRIPT"; REPO=a/b REF=main PORT=3000 GITHUB_TOKEN=tok; check_settings; write_config`, { SCRIPT, ENVELO_ETC: path.join(tmp, 'etc') });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(tmp, 'etc', 'envelo.env'), 'utf8'), 'REPO=a/b\nREF=main\nPORT=3000\nAUTOLOGIN=0\nTRUST_PROXY=1\nREGISTRATION=invite\n');
  assert.equal(fs.readFileSync(path.join(tmp, 'etc', 'update.env'), 'utf8'), 'GITHUB_TOKEN=tok\n');
});

test('check_settings rejects unsafe values', () => {
  for (const bad of ['TRUST_PROXY="1; rm"', 'TRUST_PROXY=yes', 'TRUST_PROXY=true', 'PORT=0', 'REF=../x', 'REGISTRATION=all']) {
    const r = bash(`source "$SCRIPT"; REPO=a/b REF=main PORT=3000; ${bad}; check_settings`, { SCRIPT });
    assert.notEqual(r.code, 0, bad);
  }
  // Exactly what the server accepts: 0, 1, empty, or literal IP addresses.
  for (const bad of ['10.0.0.0/8', '1,10.0.0.2', '0,10.0.0.2', '10.0.0.256', '10.0.0', '10.0.0.2,', ',10.0.0.2', '10.0.0.2,,10.0.0.3', 'fd00::1/64', 'proxy.lan', 'abc']) {
    const r = bash(`source "$SCRIPT"; REPO=a/b REF=main PORT=3000 TRUST_PROXY="$TP"; check_settings`, { SCRIPT, TP: bad });
    assert.notEqual(r.code, 0, bad);
    assert.match(r.stderr, /TRUST_PROXY/, bad);
  }
  for (const good of ['0', '1', '', '172.16.0.5,fd00::1', '10.0.0.2, 10.0.0.3', '::1', '::ffff:10.0.0.2']) {
    const r = bash(`source "$SCRIPT"; REPO=a/b REF=main PORT=3000 TRUST_PROXY="$TP"; check_settings`, { SCRIPT, TP: good });
    assert.equal(r.code, 0, `${good}: ${r.stderr}`);
  }
});

test('is_ip_list without Node still rejects ranges, names and 1 in a list', () => {
  const nodeDir = path.dirname(process.execPath);
  const pathWithoutNode = (process.env.PATH || '').split(':').filter((p) => p && p !== nodeDir && !fs.existsSync(path.join(p, 'node'))).join(':');
  const check = (list) => spawnSync('bash', ['-c', 'source "$SCRIPT"; is_ip_list "$L"'], { env: { PATH: pathWithoutNode, SCRIPT, L: list } }).status;
  assert.notEqual(spawnSync('bash', ['-c', 'command -v node'], { env: { PATH: pathWithoutNode } }).status, 0, 'node must be off the PATH here');
  for (const good of ['10.0.0.2', '10.0.0.2,fd00::1', '::1']) assert.equal(check(good), 0, good);
  for (const bad of ['10.0.0.0/8', '1,10.0.0.2', '10.0.0.256', 'proxy.lan', '10.0.0.2,', '']) assert.notEqual(check(bad), 0, bad);
});

test('install_key never makes a new key when data exists', () => {
  for (const file of ['db.json', '.encrypted']) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
    fs.mkdirSync(path.join(tmp, 'data'));
    fs.writeFileSync(path.join(tmp, 'data', file), 'x');
    const r = bash(`source "$SCRIPT"; set_key_owner() { :; }; install_key`, { SCRIPT, ENVELO_ETC: path.join(tmp, 'etc'), ENVELO_DATA_DIR: path.join(tmp, 'data') });
    assert.notEqual(r.code, 0, file);
    assert.match(r.stderr, /key .* is missing/);
    assert.match(r.stderr, /envelo restore/);
    assert.ok(!fs.existsSync(path.join(tmp, 'etc', 'secret.key')), file);
  }
});

test('install_key makes a key for a new install and moves an old one', () => {
  let s = withScript('set_key_owner() { echo "owner $1"; }; install_key');
  assert.equal(s.code, 0, s.stderr);
  assert.equal(Buffer.from(fs.readFileSync(path.join(s.etc, 'secret.key'), 'utf8').trim(), 'base64').length, 32);
  assert.match(s.stdout, /owner .*secret\.key/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  fs.mkdirSync(path.join(tmp, 'data'));
  fs.writeFileSync(path.join(tmp, 'data', 'db.json'), 'x');
  fs.writeFileSync(path.join(tmp, 'data', 'secret.key'), 'OLDKEY\n');
  const r = bash(`source "$SCRIPT"; set_key_owner() { :; }; install_key`, { SCRIPT, ENVELO_ETC: path.join(tmp, 'etc'), ENVELO_DATA_DIR: path.join(tmp, 'data') });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(tmp, 'etc', 'secret.key'), 'utf8'), 'OLDKEY\n');
  assert.ok(!fs.existsSync(path.join(tmp, 'data', 'secret.key')));

  // An existing key is left as it is.
  s = withScript('echo KEEP > "$ENVELO_ETC/secret.key"; touch "$ENVELO_DATA_DIR/db.json"; set_key_owner() { :; }; install_key; cat "$ENVELO_ETC/secret.key"');
  assert.equal(s.code, 0, s.stderr);
  assert.equal(s.stdout.trim(), 'KEEP');
});

test('only sandboxing errors in the log count as sandboxing errors', () => {
  const yes = [
    'envelo.service: Main process exited, code=exited, status=226/NAMESPACE',
    'envelo.service: Failed to set up mount namespacing: /run/systemd/unit-root/proc: Permission denied',
    'envelo.service: Failed at step NAMESPACE spawning /usr/bin/node: Permission denied',
    'envelo.service: Main process exited, code=exited, status=228/SECCOMP',
  ];
  const no = [
    'envelo.service: Main process exited, code=exited, status=1/FAILURE',
    'Error: Cannot decrypt /var/lib/envelo/db.json: the encryption key does not match.',
    '',
  ];
  for (const line of yes) assert.equal(bash(`source "$SCRIPT"; is_sandbox_error <<<"$LOG"`, { SCRIPT, LOG: `Started Envelo.\n${line}\n` }).code, 0, line);
  for (const line of no) assert.notEqual(bash(`source "$SCRIPT"; is_sandbox_error <<<"$LOG"`, { SCRIPT, LOG: `Started Envelo.\n${line}\n` }).code, 0, line);
});

// ---- fix round 1 ---------------------------------------------------------

test('PUBLIC_ORIGIN is loaded, validated and merged only when set', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  fs.writeFileSync(path.join(tmp, 'envelo.env'), 'REPO=a/b\nREF=main\nPORT=3000\nPUBLIC_ORIGIN=https://old.example.com\n');
  let r = bash(`source "$SCRIPT"; load_env "$ENVELO_ETC/envelo.env"; echo "po=[$PUBLIC_ORIGIN]"; PUBLIC_ORIGIN=https://budget.example.com:8443; check_settings; write_config`, { SCRIPT, ENVELO_ETC: tmp });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /po=\[https:\/\/old\.example\.com\]/);
  assert.match(fs.readFileSync(path.join(tmp, 'envelo.env'), 'utf8'), /^PUBLIC_ORIGIN=https:\/\/budget\.example\.com:8443$/m);

  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  r = bash(`source "$SCRIPT"; REPO=a/b REF=main PORT=3000; check_settings; write_config`, { SCRIPT, ENVELO_ETC: fresh });
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(fs.readFileSync(path.join(fresh, 'envelo.env'), 'utf8'), /PUBLIC_ORIGIN/);

  for (const bad of ['javascript:alert(1)', 'https://a.example.com/path', 'ftp://a.example.com', 'https://a b']) {
    r = bash(`source "$SCRIPT"; REPO=a/b REF=main PORT=3000 PUBLIC_ORIGIN="$PO"; check_settings`, { SCRIPT, PO: bad });
    assert.notEqual(r.code, 0, bad);
    assert.match(r.stderr, /PUBLIC_ORIGIN/);
  }
  for (const good of ['', 'http://10.0.0.5:3000', 'https://budget.example.com']) {
    r = bash(`source "$SCRIPT"; REPO=a/b REF=main PORT=3000 PUBLIC_ORIGIN="$PO"; check_settings`, { SCRIPT, PO: good });
    assert.equal(r.code, 0, `${good}: ${r.stderr}`);
  }
});

test('TRUST_PROXY: spaces after commas are dropped, empty stays empty', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  fs.writeFileSync(path.join(tmp, 'envelo.env'), 'REPO=a/b\nREF=main\nPORT=3000\nTRUST_PROXY=10.0.0.2, 10.0.0.3,  fd00::1\n');
  let r = bash(`source "$SCRIPT"; load_env "$ENVELO_ETC/envelo.env"; check_settings; write_config`, { SCRIPT, ENVELO_ETC: tmp });
  assert.equal(r.code, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(tmp, 'envelo.env'), 'utf8'), /^TRUST_PROXY=10\.0\.0\.2,10\.0\.0\.3,fd00::1$/m);

  fs.writeFileSync(path.join(tmp, 'envelo.env'), 'REPO=a/b\nREF=main\nPORT=3000\nTRUST_PROXY=\n');
  r = bash(`source "$SCRIPT"; load_env "$ENVELO_ETC/envelo.env"; check_settings; write_config`, { SCRIPT, ENVELO_ETC: tmp });
  assert.equal(r.code, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(tmp, 'envelo.env'), 'utf8'), /^TRUST_PROXY=$/m);
});

test('a bad TRUST_PROXY or PUBLIC_ORIGIN during --refresh is reported and left alone', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  fs.writeFileSync(path.join(tmp, 'envelo.env'), 'REPO=a/b\nREF=main\nPORT=3000\nTRUST_PROXY=proxy.lan\nPUBLIC_ORIGIN=https://x.example.com/app\nREGISTRATION=open\n');
  const r = bash(`source "$SCRIPT"; load_env "$ENVELO_ETC/envelo.env"; check_settings --refresh; write_config; echo done`, { SCRIPT, ENVELO_ETC: tmp });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /done/);
  assert.match(r.stderr, /TRUST_PROXY=proxy\.lan/);
  assert.match(r.stderr, /PUBLIC_ORIGIN=https:\/\/x\.example\.com\/app/);
  const text = fs.readFileSync(path.join(tmp, 'envelo.env'), 'utf8');
  assert.match(text, /^TRUST_PROXY=proxy\.lan$/m);
  assert.match(text, /^PUBLIC_ORIGIN=https:\/\/x\.example\.com\/app$/m);
  assert.match(text, /^REGISTRATION=open$/m);
});

test('install_key also counts non-empty backups/ or receipts/ as data', () => {
  for (const dir of ['backups', 'receipts']) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
    fs.mkdirSync(path.join(tmp, 'data', dir), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data', dir, 'x'), 'x');
    const r = bash(`source "$SCRIPT"; set_key_owner() { :; }; install_key`, { SCRIPT, ENVELO_ETC: path.join(tmp, 'etc'), ENVELO_DATA_DIR: path.join(tmp, 'data') });
    assert.notEqual(r.code, 0, dir);
    assert.ok(!fs.existsSync(path.join(tmp, 'etc', 'secret.key')), dir);
  }
  // Empty folders are not data.
  const s = withScript('mkdir "$ENVELO_DATA_DIR/backups" "$ENVELO_DATA_DIR/receipts"; set_key_owner() { :; }; install_key');
  assert.equal(s.code, 0, s.stderr);
  assert.ok(fs.existsSync(path.join(s.etc, 'secret.key')));
});

test('drop_data_dir removes a leftover DATA_DIR line and says so', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  fs.writeFileSync(path.join(tmp, 'envelo.env'), '# keep\nREPO=a/b\nDATA_DIR=/srv/envelo\nPORT=3000\n');
  let r = bash('source "$SCRIPT"; drop_data_dir', { SCRIPT, ENVELO_ETC: tmp });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /DATA_DIR=\/srv\/envelo/);
  assert.equal(fs.readFileSync(path.join(tmp, 'envelo.env'), 'utf8'), '# keep\nREPO=a/b\nPORT=3000\n');
  r = bash('source "$SCRIPT"; drop_data_dir', { SCRIPT, ENVELO_ETC: tmp });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, '');
});

// Runs the `update` command against fake folders, a fake download and fake
// curl/systemctl/sleep. Healthy means: the code in ENVELO_OPT/envelo has a
// server/healthy marker (copied with the code) and, if it also has
// server/needs-no-hardening, the hardening drop-in is absent.
function fakeUpdate({ newHealthy, oldNeedsNoHardening = false, noKey = false, data = null, envText = null, same = false, setupChanged = false, setupKept = true }) {
  const updater = heredoc('UPDATER');
  // Never run an updater whose folders cannot be moved into the test folder.
  for (const v of ['ENVELO_ETC', 'ENVELO_DATA_DIR', 'ENVELO_OPT', 'ENVELO_SYSTEMD_DIR', 'ENVELO_HEALTH_WAIT']) {
    assert.match(updater, new RegExp(`\\$\\{${v}:-`), `the updater must honour ${v}`);
  }
  const commands = updater.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n').replace(/\$\{ENVELO_[A-Z_]+:-[^}]*\}/g, '');
  assert.doesNotMatch(commands, /\/opt\/envelo|\/etc\/systemd|\/etc\/envelo|\/var\/lib\/envelo/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-update-'));
  const d = (...p) => path.join(root, ...p);
  for (const p of ['opt/envelo/server', 'etc', 'data', 'systemd/envelo.service.d', 'bin', 'src/Envelo-main/server', 'src/Envelo-main/src', 'src/Envelo-main/scripts/install']) fs.mkdirSync(d(p), { recursive: true });
  fs.writeFileSync(d('opt/envelo/package.json'), '{ "version": "0.3.1" }');
  fs.writeFileSync(d('opt/envelo/server/healthy'), '');
  if (oldNeedsNoHardening) fs.writeFileSync(d('opt/envelo/server/needs-no-hardening'), '');
  fs.writeFileSync(d('etc/envelo.env'), envText === null ? 'REPO=a/b\nREF=main\nPORT=3000\n' : envText);
  if (!noKey) fs.writeFileSync(d('etc/secret.key'), 'k');
  if (data) data(d('data'));
  fs.writeFileSync(d('systemd/envelo.service'), 'OLD UNIT\n');
  fs.writeFileSync(d('systemd/envelo.service.d/hardening.conf'), 'OLD DROPIN\n');
  const code = d('src/Envelo-main');
  fs.writeFileSync(path.join(code, 'package.json'), '{ "version": "0.3.2" }');
  fs.writeFileSync(path.join(code, 'index.html'), '');
  fs.writeFileSync(path.join(code, 'server/server.js'), '');
  if (newHealthy) fs.writeFileSync(path.join(code, 'server', 'healthy'), '');
  // A setup change that breaks Envelo: the code runs, but not under the new service file.
  if (setupChanged && !newHealthy) for (const f of ['healthy', 'new-unit-breaks']) fs.writeFileSync(path.join(code, 'server', f), '');
  fs.writeFileSync(path.join(code, 'scripts/install/envelo-container.sh'),
    'printf "NEW UNIT\\n" > "$ENVELO_SYSTEMD_DIR/envelo.service"\nprintf "NEW DROPIN\\n" > "$ENVELO_SYSTEMD_DIR/envelo.service.d/hardening.conf"\n');
  fs.writeFileSync(path.join(code, 'src', 'app.js'), '');
  if (same) {
    // The running copy is the same as what will be downloaded.
    fs.rmSync(d('opt/envelo'), { recursive: true });
    fs.cpSync(path.join(code, 'server'), d('opt/envelo/server'), { recursive: true });
    fs.cpSync(path.join(code, 'src'), d('opt/envelo/src'), { recursive: true });
    fs.copyFileSync(path.join(code, 'index.html'), d('opt/envelo/index.html'));
    fs.copyFileSync(path.join(code, 'package.json'), d('opt/envelo/package.json'));
    // The container setup it was installed with, the same too (FINAL SERVER m4), or not: a change to the
    // setup alone (setupChanged). An install updated by 0.4.1 or earlier kept none (setupKept false).
    if (setupKept) {
      fs.cpSync(path.join(code, 'scripts', 'install'), d('opt/envelo/scripts/install'), { recursive: true });
      if (setupChanged) fs.writeFileSync(d('opt/envelo/scripts/install/envelo-container.sh'), 'printf "OLD SETUP\\n"\n');
    }
  }
  spawnSync('tar', ['-czf', d('code.tar.gz'), '-C', d('src'), 'Envelo-main']);
  fs.writeFileSync(d('bin/curl'), `#!/usr/bin/env bash
url="\${@: -1}"
case "$url" in
  *codeload.github.com*) cat "$FAKE_TARBALL" ;;
  */api/health)
    code=503
    if [[ -f "$ENVELO_OPT/envelo/server/healthy" ]] && { [[ ! -f "$ENVELO_OPT/envelo/server/needs-no-hardening" ]] || [[ ! -f "$ENVELO_SYSTEMD_DIR/envelo.service.d/hardening.conf" ]]; }; then code=200; fi
    if [[ -f "$ENVELO_OPT/envelo/server/new-unit-breaks" ]] && grep -q "NEW UNIT" "$ENVELO_SYSTEMD_DIR/envelo.service"; then code=503; fi
    if [[ "$*" == *http_code* ]]; then printf '%s' "$code"; exit 0; fi
    [[ "$code" == 200 ]] ;;
  *) exit 7 ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(d('bin/systemctl'), '#!/bin/sh\necho "systemctl $*" >> "$FAKE_LOG"\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(d('bin/sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(d('update.sh'), updater);
  const r = spawnSync('bash', [d('update.sh')], {
    encoding: 'utf8',
    env: {
      PATH: `${d('bin')}:${process.env.PATH}`,
      ENVELO_ETC: d('etc'),
      ENVELO_DATA_DIR: d('data'),
      ENVELO_OPT: d('opt'),
      ENVELO_SYSTEMD_DIR: d('systemd'),
      ENVELO_HEALTH_WAIT: '2',
      FAKE_TARBALL: d('code.tar.gz'),
      FAKE_LOG: d('systemctl.log'),
    },
  });
  const read = (p) => (fs.existsSync(d(p)) ? fs.readFileSync(d(p), 'utf8') : null);
  return { ...r, read, exists: (p) => fs.existsSync(d(p)), list: (p) => fs.readdirSync(d(p)).sort(), log: read('systemctl.log') || '' };
}

test('update keeps the new version when it is healthy', () => {
  const u = fakeUpdate({ newHealthy: true });
  assert.equal(u.status, 0, u.stderr + u.stdout);
  assert.match(u.stdout, /updated to 0\.3\.2/);
  assert.match(u.read('opt/envelo/package.json'), /0\.3\.2/);
  assert.match(u.read('opt/envelo.prev/package.json'), /0\.3\.1/);
  assert.equal(u.read('systemd/envelo.service'), 'NEW UNIT\n');
});

test('update rolls back the code, unit and drop-in when the new version is unhealthy', () => {
  const u = fakeUpdate({ newHealthy: false });
  assert.equal(u.status, 1, u.stderr + u.stdout);
  assert.match(u.stderr, /The update was rolled back: Envelo 0\.3\.1 is running again/);
  assert.match(u.read('opt/envelo/package.json'), /0\.3\.1/);
  assert.match(u.read('opt/envelo.failed/package.json'), /0\.3\.2/);
  assert.equal(u.read('systemd/envelo.service'), 'OLD UNIT\n');
  assert.equal(u.read('systemd/envelo.service.d/hardening.conf'), 'OLD DROPIN\n');
  const after = u.log.slice(u.log.lastIndexOf('daemon-reload'));
  assert.match(after, /restart envelo/, u.log);
});

test('rollback drops the sandbox drop-in once if the old version only runs without it', () => {
  const u = fakeUpdate({ newHealthy: false, oldNeedsNoHardening: true });
  assert.equal(u.status, 1, u.stderr + u.stdout);
  assert.match(u.stderr, /rolled back/);
  assert.match(u.stderr, /without the extra sandboxing/);
  assert.match(u.stderr, /running again/);
  assert.equal(u.read('systemd/envelo.service'), 'OLD UNIT\n');
  assert.equal(u.exists('systemd/envelo.service.d/hardening.conf'), false);
});

test('the update and envelo commands no longer take DATA_DIR from the settings', () => {
  for (const name of ['UPDATER', 'CLI']) {
    const text = heredoc(name);
    const loadEnv = text.match(/case "\$key" in\n\s*(.*)\)/)[1];
    assert.ok(!loadEnv.includes('DATA_DIR'), `${name}: ${loadEnv}`);
  }
  assert.match(heredoc('CLI'), /DATA_DIR=\/var\/lib\/envelo KEY_FILE=\/etc\/envelo\/secret\.key/);
  const updater = heredoc('UPDATER');
  assert.match(updater, /cp -a "\$OPT\/envelo" "\$OPT\/envelo\.prev"/);
  assert.match(updater, /\/api\/health/);
  assert.match(updater, /The update was rolled back/);
});

// ---- follow-ups ----------------------------------------------------------

test('PUBLIC_ORIGIN may end in a slash, which is dropped when written', () => {
  for (const [given, written] of [['https://x.example/', 'https://x.example'], ['http://10.0.0.5:3000/', 'http://10.0.0.5:3000']]) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
    const r = bash('source "$SCRIPT"; REPO=a/b REF=main PORT=3000 PUBLIC_ORIGIN="$PO"; check_settings; write_config; echo "po=[$PUBLIC_ORIGIN]"', { SCRIPT, PO: given, ENVELO_ETC: tmp });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes(`po=[${written}]`), r.stdout);
    assert.ok(fs.readFileSync(path.join(tmp, 'envelo.env'), 'utf8').split('\n').includes(`PUBLIC_ORIGIN=${written}`));
  }
  // Still no path, and only one slash.
  for (const bad of ['https://x.example//', 'https://x.example/a/', 'https://x.example/?']) {
    const r = bash('source "$SCRIPT"; REPO=a/b REF=main PORT=3000 PUBLIC_ORIGIN="$PO"; check_settings', { SCRIPT, PO: bad });
    assert.notEqual(r.code, 0, bad);
  }
  // During --refresh a slash from an older envelo.env is cleaned up too.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  fs.writeFileSync(path.join(tmp, 'envelo.env'), 'REPO=a/b\nREF=main\nPORT=3000\nPUBLIC_ORIGIN=https://x.example/\n');
  const r = bash('source "$SCRIPT"; load_env "$ENVELO_ETC/envelo.env"; check_settings --refresh; write_config', { SCRIPT, ENVELO_ETC: tmp });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(fs.readFileSync(path.join(tmp, 'envelo.env'), 'utf8').split('\n').includes('PUBLIC_ORIGIN=https://x.example'));
});

test('the updater refuses to download when data exists but the key is missing (backups/ or receipts/ count)', () => {
  for (const setup of [
    (d) => fs.writeFileSync(path.join(d, 'db.json'), 'x'),
    (d) => { fs.mkdirSync(path.join(d, 'backups')); fs.writeFileSync(path.join(d, 'backups', 'a.json'), 'x'); },
    (d) => { fs.mkdirSync(path.join(d, 'receipts')); fs.writeFileSync(path.join(d, 'receipts', 'a'), 'x'); },
  ]) {
    const u = fakeUpdate({ newHealthy: true, noKey: true, data: setup });
    assert.equal(u.status, 1, u.stdout + u.stderr);
    assert.match(u.stderr, /encryption key .* is missing/);
    assert.doesNotMatch(u.stdout, /Downloading/);
    assert.match(u.read('opt/envelo/package.json'), /0\.3\.1/);
  }
  // Empty folders are not data: the update goes ahead.
  const u = fakeUpdate({ newHealthy: true, noKey: true, data: (d) => { fs.mkdirSync(path.join(d, 'backups')); fs.mkdirSync(path.join(d, 'receipts')); } });
  assert.equal(u.status, 0, u.stdout + u.stderr);
});

test('install-proxmox.sh hands TRUST_PROXY and PUBLIC_ORIGIN to the container only when they are set', () => {
  const text = fs.readFileSync(path.join(ROOT, 'scripts', 'install-proxmox.sh'), 'utf8');
  const m = text.match(/# BEGIN container env\n([\s\S]*?)# END container env\n/);
  assert.ok(m, 'the container env block');
  const show = (env) => {
    const r = spawnSync('bash', ['-c', `set -Eeuo pipefail; REPO=a/b REF=main PORT=80 GITHUB_TOKEN=tok AUTOLOGIN=0\n${m[1]}\nprintf '%s\\n' "\${CT_ENV[@]}"`], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.split('\n').filter(Boolean);
  };
  assert.deepEqual(show({}), ['REPO=a/b', 'REF=main', 'PORT=80', 'GITHUB_TOKEN=tok', 'AUTOLOGIN=0']);
  assert.deepEqual(show({ TRUST_PROXY: '10.0.0.5', PUBLIC_ORIGIN: 'https://b.example/' }).slice(5), ['TRUST_PROXY=10.0.0.5', 'PUBLIC_ORIGIN=https://b.example/']);
  // An empty TRUST_PROXY set on purpose is passed on (it means "trust nobody").
  assert.deepEqual(show({ TRUST_PROXY: '' }).slice(5), ['TRUST_PROXY=']);
  assert.ok(text.includes('pct exec "$CTID" -- env "${CT_ENV[@]}"'));
});

test('the README says the Proxmox installer takes TRUST_PROXY and PUBLIC_ORIGIN, and lists envelo health', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const row = (name) => readme.split('\n').find((l) => l.startsWith(`| \`${name}\``));
  for (const name of ['TRUST_PROXY', 'PUBLIC_ORIGIN']) assert.match(row(name), /Proxmox installer/, name);
  assert.doesNotMatch(row('PUBLIC_ORIGIN'), /In a container install, set it in/);
  assert.match(readme, /^\| `envelo health` \|/m);
});

// ---- 0.4.0 final review ----------------------------------------------------

// Runs check_hardening against a drop-in in a temp folder, with fake
// systemctl, journalctl and health check. systemd is modelled closely:
// daemon-reload reads whether the drop-in is there, restart runs what was
// last read. `when` says when Envelo answers: 'always', 'never', or
// 'without-dropin' (only when it runs without the extra sandboxing).
// `journal` is what journalctl prints; null is a container without journald.
function fakeHardening({ when, journal = null }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-hardening-'));
  const dropin = path.join(tmp, 'envelo.service.d', 'hardening.conf');
  const code = `
    HARDENING="$DROPIN"
    install_hardening
    systemctl() {
      echo "systemctl $*" >> "$TMPD/systemctl.log"
      case "$1" in
        daemon-reload) if [[ -f "$HARDENING" ]]; then echo on > "$TMPD/loaded"; else echo off > "$TMPD/loaded"; fi ;;
        restart) cp "$TMPD/loaded" "$TMPD/running"; echo "restart dropin=$(cat "$TMPD/running")" >> "$TMPD/systemctl.log" ;;
      esac
      return 0
    }
    if [[ "$HAS_JOURNAL" == 1 ]]; then journalctl() { printf '%s\\n' "$JOURNAL"; }; else journalctl() { return 127; }; fi
    sleep() { :; }
    healthy() {
      case "$WHEN" in
        always) return 0 ;;
        never) return 1 ;;
        without-dropin) [[ "$(cat "$TMPD/running" 2>/dev/null)" == off ]] ;;
      esac
    }
    check_hardening
  `;
  const r = bash(`source "$SCRIPT"\n${code}`, { SCRIPT, DROPIN: dropin, TMPD: tmp, WHEN: when, HAS_JOURNAL: journal === null ? '0' : '1', JOURNAL: journal || '' });
  const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  const log = read(path.join(tmp, 'systemctl.log')) || '';
  return {
    ...r,
    dropin: read(dropin),
    running: (read(path.join(tmp, 'running')) || '').trim(),
    restarts: log.split('\n').filter((l) => l.startsWith('restart dropin=')).map((l) => l.slice('restart dropin='.length)),
  };
}

test('check_hardening keeps the sandboxing when Envelo comes up with it', () => {
  const h = fakeHardening({ when: 'always' });
  assert.equal(h.code, 0, h.stderr);
  assert.match(h.dropin, /ProtectHome=true/);
  assert.deepEqual(h.restarts, ['on']);
});

test('check_hardening drops the sandboxing when the log shows a sandboxing error', () => {
  const h = fakeHardening({ when: 'without-dropin', journal: 'envelo.service: Main process exited, code=exited, status=226/NAMESPACE' });
  assert.equal(h.code, 0, h.stderr);
  assert.equal(h.dropin, null);
  assert.equal(h.running, 'off');
  assert.match(h.stdout, /sandboxing error/);
});

test('check_hardening tries once without the sandboxing when the log says nothing (no journald, other wording)', () => {
  for (const journal of [null, '', "envelo.service: Failed with result 'exit-code'."]) {
    const h = fakeHardening({ when: 'without-dropin', journal });
    assert.equal(h.code, 0, h.stderr);
    assert.equal(h.dropin, null, `journal: ${journal}`);
    assert.equal(h.running, 'off');
    assert.deepEqual(h.restarts, ['on', 'off']);
    assert.match(h.stdout, /without the extra sandboxing/);
  }
});

test('check_hardening puts the sandboxing back when Envelo fails without it too', () => {
  for (const journal of [null, 'envelo.service: Main process exited, code=exited, status=1/FAILURE']) {
    const h = fakeHardening({ when: 'never', journal });
    assert.equal(h.code, 0, h.stderr);
    assert.match(h.dropin, /ProtectHome=true/, 'the drop-in is back');
    assert.equal(h.running, 'on', 'and the service runs with it again (the original failure stands)');
    assert.deepEqual(h.restarts, ['on', 'off', 'on']);
    assert.match(h.stdout, /sandboxing is not the cause/);
  }
});

// ---- 0.4.2 (OPS-5, OPS-7, OPS-11) ----

test('a no-op update keeps envelo.prev and the pre-update copies (OPS-5)', () => {
  const names = [1, 2, 3, 4, 5].map((n) => `pre-update-0.3.0-2026010${n}-000000.json`);
  const u = fakeUpdate({
    newHealthy: true,
    same: true,
    data: (dir) => {
      fs.writeFileSync(path.join(dir, 'db.json'), '{}');
      fs.mkdirSync(path.join(dir, 'backups'));
      for (const n of names) fs.writeFileSync(path.join(dir, 'backups', n), '{}');
      const prev = path.join(dir, '..', 'opt', 'envelo.prev');
      fs.mkdirSync(prev, { recursive: true });
      fs.writeFileSync(path.join(prev, 'package.json'), '{ "version": "0.2.9" }');
    },
  });
  assert.equal(u.status, 0, u.stderr + u.stdout);
  assert.match(u.stdout, /already up to date/);
  assert.match(u.read('opt/envelo.prev/package.json'), /0\.2\.9/);
  for (const n of names) assert.ok(u.exists(`data/backups/${n}`), `${n} is still there`);
});

test('update reads an envelo.env with Windows line endings or a BOM (OPS-7)', () => {
  for (const text of ['REPO=a/b\r\nREF=main\r\nPORT=3000\r\n', '﻿REPO=a/b\nREF=main\nPORT=3000\n']) {
    const u = fakeUpdate({ newHealthy: true, envText: text });
    assert.equal(u.status, 0, JSON.stringify(text) + u.stderr + u.stdout);
    assert.match(u.stdout, /updated to 0\.3\.2/);
  }
});

test('load_env and merge_env cope with CRLF and a BOM, and write clean lines (OPS-7)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  fs.writeFileSync(path.join(tmp, 'envelo.env'), '﻿REPO=a/b\r\nREF=main\r\nPORT=8080\r\nTRUST_PROXY=10.0.0.5\r\nREGISTRATION=open\r\n');
  const r = bash(`source "$SCRIPT"
    load_env "$ENVELO_ETC/envelo.env"
    check_settings --refresh; write_config
    echo "[$REPO][$REF][$PORT][$TRUST_PROXY]"`, { SCRIPT, ENVELO_ETC: tmp });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\[a\/b\]\[main\]\[8080\]\[10\.0\.0\.5\]/);
  const out = fs.readFileSync(path.join(tmp, 'envelo.env'), 'utf8');
  assert.doesNotMatch(out, /\r|﻿/);
  assert.equal(out.split('\n').filter((l) => l.startsWith('REPO=')).length, 1, out);
  assert.match(out, /^REGISTRATION=open$/m);
});

test('running the container script again on an installed Envelo changes nothing (OPS-11)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-'));
  const env = 'REPO=a/b\nREF=v1\nPORT=8080\nTRUST_PROXY=10.0.0.5\nREGISTRATION=open\n';
  fs.writeFileSync(path.join(tmp, 'envelo.env'), env);
  const r = bash('bash "$SCRIPT"', { SCRIPT, ENVELO_ETC: tmp, REPO: 'a/b', REF: 'main', PORT: '3000' });
  assert.notEqual(r.code, 0);
  assert.match(r.stderr + r.stdout, /already installed/);
  assert.match(r.stderr + r.stdout, /update/);
  assert.equal(fs.readFileSync(path.join(tmp, 'envelo.env'), 'utf8'), env);
});

// ---- 0.4.2 fix round 1 ----

test('--refresh enables the service at boot, so a half-finished install ends up enabled (OPS-11)', () => {
  const text = fs.readFileSync(SCRIPT, 'utf8');
  const refresh = text.slice(text.indexOf('if [[ "$MODE" == "--refresh" ]]; then\n  # Older installs'), text.indexOf('\n# Full install\n'));
  assert.match(refresh, /\n  enable_service\n/);
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-install-')), 'log');
  const r = bash(`source "$SCRIPT"
    systemctl() { echo "systemctl $*" >> "$LOG"; }
    enable_service; enable_service`, { SCRIPT, LOG: log });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fs.readFileSync(log, 'utf8'), 'systemctl enable envelo\nsystemctl enable envelo\n');
});

test('an unchanged, unhealthy update says nothing was updated (OPS-5)', () => {
  const u = fakeUpdate({ newHealthy: false, same: true });
  assert.equal(u.status, 1);
  assert.match(u.stderr, /Nothing was updated/);
  assert.doesNotMatch(u.stderr, /was updated but did not start/);
});

// ---- 0.4.2 final review ----

test('an update that changes only the container setup is an update: the setup is kept with the code, and rolled back with it (FINAL SERVER m4)', () => {
  // Healthy: updated, with the previous version (and its setup) kept to go back to.
  const ok = fakeUpdate({ newHealthy: true, same: true, setupChanged: true });
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.doesNotMatch(ok.stdout, /already up to date/);
  assert.match(ok.stdout, /Envelo updated to 0\.3\.2 and running/);
  assert.equal(ok.read('opt/envelo.prev/scripts/install/envelo-container.sh'), 'printf "OLD SETUP\\n"\n');
  assert.match(ok.read('opt/envelo/scripts/install/envelo-container.sh'), /NEW UNIT/);
  assert.equal(ok.read('systemd/envelo.service'), 'NEW UNIT\n');
  // Unhealthy with the new setup: the unit and drop-in go back too, and it is not "Nothing was updated".
  const bad = fakeUpdate({ newHealthy: false, same: true, setupChanged: true });
  assert.equal(bad.status, 1, bad.stderr + bad.stdout);
  assert.doesNotMatch(bad.stderr, /Nothing was updated/);
  assert.match(bad.stderr, /The update was rolled back: Envelo 0\.3\.2 is running again/);
  assert.equal(bad.read('systemd/envelo.service'), 'OLD UNIT\n');
  assert.equal(bad.read('systemd/envelo.service.d/hardening.conf'), 'OLD DROPIN\n');
  // An install from before this release has no setup kept with its code: an update with new code puts it there.
  const old = fakeUpdate({ newHealthy: true });
  assert.equal(old.status, 0, old.stderr + old.stdout);
  assert.match(old.read('opt/envelo/scripts/install/envelo-container.sh'), /NEW UNIT/);
});

test('an install updated by 0.4.1 or earlier keeps no setup to compare: with the same code, update is still a no-op and only puts the setup in place (FINAL SERVER m4, re-review N1)', () => {
  const names = [1, 2, 3, 4, 5].map((n) => `pre-update-0.3.0-2026010${n}-000000.json`);
  const u = fakeUpdate({
    newHealthy: true,
    same: true,
    setupKept: false,
    data: (dir) => {
      fs.writeFileSync(path.join(dir, 'db.json'), '{}');
      fs.mkdirSync(path.join(dir, 'backups'));
      for (const n of names) fs.writeFileSync(path.join(dir, 'backups', n), '{}');
      const prev = path.join(dir, '..', 'opt', 'envelo.prev');
      fs.mkdirSync(prev, { recursive: true });
      fs.writeFileSync(path.join(prev, 'package.json'), '{ "version": "0.2.9" }');
    },
  });
  assert.equal(u.status, 0, u.stderr + u.stdout);
  assert.match(u.stdout, /already up to date/);
  assert.doesNotMatch(u.stdout, /Envelo updated/);
  // The known-good copy and the pre-update copies are left as they were: no new copy, none pushed out.
  assert.equal(u.read('opt/envelo.prev/package.json'), '{ "version": "0.2.9" }');
  assert.equal(u.exists('opt/envelo.prev/scripts'), false);
  assert.deepEqual(u.list('data/backups'), names);
  // The setup now sits with the running code, so the next update can compare it.
  assert.match(u.read('opt/envelo/scripts/install/envelo-container.sh'), /NEW UNIT/);
  assert.equal(u.read('opt/envelo/package.json'), '{ "version": "0.3.2" }');
  assert.equal(u.exists('opt/envelo.new'), false);
});
