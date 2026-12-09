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
  for (const bad of ['TRUST_PROXY="1; rm"', 'TRUST_PROXY=yes', 'PORT=0', 'REF=../x', 'REGISTRATION=all']) {
    const r = bash(`source "$SCRIPT"; REPO=a/b REF=main PORT=3000; ${bad}; check_settings`, { SCRIPT });
    assert.notEqual(r.code, 0, bad);
  }
  const ok = bash(`source "$SCRIPT"; REPO=a/b REF=main PORT=3000 TRUST_PROXY=172.16.0.5,fd00::1; check_settings`, { SCRIPT });
  assert.equal(ok.code, 0, ok.stderr);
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

test('the update and envelo commands no longer take DATA_DIR from the settings', () => {
  for (const name of ['UPDATER', 'CLI']) {
    const text = heredoc(name);
    const loadEnv = text.match(/case "\$key" in\n\s*(.*)\)/)[1];
    assert.ok(!loadEnv.includes('DATA_DIR'), `${name}: ${loadEnv}`);
  }
  assert.match(heredoc('CLI'), /DATA_DIR=\/var\/lib\/envelo KEY_FILE=\/etc\/envelo\/secret\.key/);
  const updater = heredoc('UPDATER');
  assert.match(updater, /cp -a \/opt\/envelo \/opt\/envelo\.prev/);
  assert.match(updater, /\/api\/health/);
  assert.match(updater, /The update was rolled back/);
});
