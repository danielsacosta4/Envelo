const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server/server.js');

const ROOT = path.join(__dirname, '..');

// Start a server on a random port with its own data directory.
async function start(options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-'));
  const server = createApp({ dataDir, publicDir: ROOT, registration: 'open', ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    dataDir,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

// Small client that keeps the session cookie, like a browser does.
function client(base) {
  let cookie = '';
  const call = async function call(method, url, body, ifMatch) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (method === 'PUT_IF') { method = 'PUT'; headers['If-Match'] = String(ifMatch); }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
  };
  call.cookie = () => cookie;
  return call;
}

const sampleBudget = () => ({
  version: 1,
  currency: 'EUR',
  envelopes: [{ id: 'e1', name: 'Groceries', group: 'Daily', goal: null }],
  transactions: [],
  assignments: { '2026-10': { e1: 30000 } },
});

test('register, then the session works; logout ends it', async () => {
  const s = await start();
  try {
    const call = client(s.base);
    assert.equal((await call('GET', '/api/me')).status, 401);

    const reg = await call('POST', '/api/register', { email: 'Ana@Example.com', password: 'correct horse' });
    assert.equal(reg.status, 201);
    assert.equal(reg.body.user.email, 'ana@example.com');

    assert.equal((await call('GET', '/api/me')).body.user.email, 'ana@example.com');

    await call('POST', '/api/logout');
    assert.equal((await call('GET', '/api/me')).status, 401);
  } finally {
    await s.close();
  }
});

test('login with the right password works, wrong password is refused', async () => {
  const s = await start();
  try {
    const call = client(s.base);
    await call('POST', '/api/register', { email: 'bo@example.com', password: 'longenough1' });
    await call('POST', '/api/logout');

    const bad = await call('POST', '/api/login', { email: 'bo@example.com', password: 'wrongpass1' });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error, 'Email or password is wrong.');

    const good = await call('POST', '/api/login', { email: 'bo@example.com', password: 'longenough1' });
    assert.equal(good.status, 200);
  } finally {
    await s.close();
  }
});

test('registration rejects bad input and duplicates', async () => {
  const s = await start();
  try {
    const call = client(s.base);
    assert.equal((await call('POST', '/api/register', { email: 'not-an-email', password: 'longenough1' })).status, 400);
    assert.equal((await call('POST', '/api/register', { email: 'c@example.com', password: 'short' })).status, 400);
    assert.equal((await call('POST', '/api/register', { email: 'c@example.com', password: 'longenough1' })).status, 201);
    assert.equal((await call('POST', '/api/register', { email: 'C@example.com', password: 'longenough1' })).status, 409);
  } finally {
    await s.close();
  }
});

test('budget is stored on the server and survives a new client', async () => {
  const s = await start();
  try {
    const first = client(s.base);
    await first('POST', '/api/register', { email: 'd@example.com', password: 'longenough1' });
    assert.equal((await first('GET', '/api/budget')).body.budget, null);

    const put = await first('PUT', '/api/budget', sampleBudget());
    assert.equal(put.status, 200);
    assert.ok(put.body.savedAt);

    // A brand-new client (another device) signs in and sees the same data.
    const second = client(s.base);
    await second('POST', '/api/login', { email: 'd@example.com', password: 'longenough1' });
    const got = await second('GET', '/api/budget');
    assert.deepEqual(got.body.budget, sampleBudget());
  } finally {
    await s.close();
  }
});

test("users cannot see or overwrite each other's budgets", async () => {
  const s = await start();
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'a@example.com', password: 'longenough1' });
    await a('PUT', '/api/budget', sampleBudget());

    const b = client(s.base);
    await b('POST', '/api/register', { email: 'b@example.com', password: 'longenough1' });
    assert.equal((await b('GET', '/api/budget')).body.budget, null);

    const other = { ...sampleBudget(), currency: 'USD' };
    await b('PUT', '/api/budget', other);
    assert.deepEqual((await a('GET', '/api/budget')).body.budget, sampleBudget());
  } finally {
    await s.close();
  }
});

test('budget endpoint refuses malformed data and anonymous callers', async () => {
  const s = await start();
  try {
    const anon = client(s.base);
    assert.equal((await anon('GET', '/api/budget')).status, 401);
    assert.equal((await anon('PUT', '/api/budget', sampleBudget())).status, 401);

    const call = client(s.base);
    await call('POST', '/api/register', { email: 'e@example.com', password: 'longenough1' });
    assert.equal((await call('PUT', '/api/budget', { envelopes: 'nope' })).status, 400);
    assert.equal((await call('PUT', '/api/budget', [])).status, 400);
  } finally {
    await s.close();
  }
});

test('login is rate limited after repeated failures', async () => {
  const s = await start();
  try {
    const call = client(s.base);
    await call('POST', '/api/register', { email: 'f@example.com', password: 'longenough1' });
    await call('POST', '/api/logout');
    let last;
    for (let i = 0; i < 11; i++) {
      last = await call('POST', '/api/login', { email: 'f@example.com', password: 'nope-nope-1' });
    }
    assert.equal(last.status, 429);
  } finally {
    await s.close();
  }
});

test('passwords are not stored in plain text and the data file is private', async () => {
  const s = await start();
  try {
    const call = client(s.base);
    await call('POST', '/api/register', { email: 'g@example.com', password: 'plaintext-secret' });
    const raw = fs.readFileSync(path.join(s.dataDir, 'db.json'), 'utf8');
    assert.equal(raw.includes('plaintext-secret'), false);
    const mode = fs.statSync(path.join(s.dataDir, 'db.json')).mode & 0o777;
    assert.equal(mode, 0o600);
  } finally {
    await s.close();
  }
});

test('only the app is served publicly; data and server code are not', async () => {
  const s = await start();
  try {
    const page = await fetch(s.base + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>Envelo<\/title>/);
    assert.equal((await fetch(s.base + '/src/app.js')).status, 200);
    assert.equal((await fetch(s.base + '/server/server.js')).status, 404);
    assert.equal((await fetch(s.base + '/package.json')).status, 404);
    assert.equal((await fetch(s.base + '/src/../package.json')).status, 404);
    assert.equal((await fetch(s.base + '/data/db.json')).status, 404);
  } finally {
    await s.close();
  }
});

test('API writes require a JSON content type (basic CSRF protection)', async () => {
  const s = await start();
  try {
    const res = await fetch(s.base + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ email: 'h@example.com', password: 'longenough1' }),
    });
    assert.equal(res.status, 415);
  } finally {
    await s.close();
  }
});

test('a save based on an old revision is refused with the latest data', async () => {
  const s = await start();
  try {
    const call = client(s.base);
    await call('POST', '/api/register', { email: 'r@example.com', password: 'longenough1' });
    const put = (rev, body) => fetchWith(s.base, call, rev, body);
    const first = await put(0, sampleBudget());
    assert.equal(first.status, 200);
    assert.equal(first.body.revision, 1);
    // Another device saved revision 2 meanwhile.
    const second = await put(1, { ...sampleBudget(), currency: 'USD' });
    assert.equal(second.body.revision, 2);
    // This device still thinks it is on revision 1.
    const stale = await put(1, { ...sampleBudget(), currency: 'GBP' });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.revision, 2);
    assert.equal(stale.body.budget.currency, 'USD');
    assert.equal((await call('GET', '/api/budget')).body.revision, 2);
  } finally {
    await s.close();
  }
});

test('the server keeps a daily backup of the data file', async () => {
  const s = await start();
  try {
    const call = client(s.base);
    await call('POST', '/api/register', { email: 'k@example.com', password: 'longenough1' });
    const files = fs.readdirSync(path.join(s.dataDir, 'backups'));
    assert.equal(files.length, 1);
    assert.match(files[0], /^db-\d{4}-\d{2}-\d{2}\.json$/);
  } finally {
    await s.close();
  }
});

// PUT /api/budget with an If-Match revision, reusing the client's cookie.
async function fetchWith(base, call, revision, body) {
  const res = await call('PUT_IF', '/api/budget', body, revision);
  return res;
}

test('the Actual import endpoint converts a zip without saving it', { skip: (() => { try { require('node:child_process').execFileSync('python3', ['--version']); return false; } catch { return true; } })() }, async () => {
  const s = await start();
  try {
    const file = path.join(s.dataDir, 'actual.zip');
    require('node:child_process').execFileSync('python3', [path.join(__dirname, 'fixtures', 'make-actual-zip.py'), file]);
    const zip = fs.readFileSync(file);
    const anon = await fetch(s.base + '/api/import/actual', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip });
    assert.equal(anon.status, 401);

    const call = client(s.base);
    await call('POST', '/api/register', { email: 'z@example.com', password: 'longenough1' });
    const cookie = (await fetch(s.base + '/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'z@example.com', password: 'longenough1' }),
    })).headers.get('set-cookie').split(';')[0];
    const wrongType = await fetch(s.base + '/api/import/actual', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'text/plain' }, body: zip });
    assert.equal(wrongType.status, 415);
    const ok = await fetch(s.base + '/api/import/actual', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/zip' }, body: zip });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.summary.transactions, 13);
    assert.equal(body.budget.accounts.length, 3);
    // Nothing saved until the app confirms.
    assert.equal((await call('GET', '/api/budget')).body.budget, null);
    const bad = await fetch(s.base + '/api/import/actual', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/zip' }, body: Buffer.from('nope') });
    assert.equal(bad.status, 400);
  } finally {
    await s.close();
  }
});

test('the server reports its version', async () => {
  const s = await start();
  try {
    const res = await fetch(s.base + '/api/version');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).version, require('../package.json').version);
  } finally {
    await s.close();
  }
});

const sharedBudget = () => ({
  version: 1,
  currency: 'EUR',
  accounts: [{ id: 'a1', name: 'Joint', offBudget: false }, { id: 'a2', name: 'Mortgage', offBudget: true }],
  envelopes: [
    { id: 'e1', name: 'Groceries', group: 'Daily', target: null },
    { id: 'e2', name: 'Secret gift', group: 'Fun', target: null },
  ],
  transactions: [
    { id: 't1', date: '2026-10-01', payee: 'Salary', note: '', amount: 300000, envelopeId: null, accountId: 'a1' },
    { id: 't2', date: '2026-10-02', payee: 'Shop', note: '', amount: -2000, envelopeId: 'e1', accountId: 'a1' },
    { id: 't3', date: '2026-10-03', payee: 'Jeweller', note: '', amount: -9000, envelopeId: 'e2', accountId: 'a1' },
  ],
  assignments: { '2026-10': { e1: 40000, e2: 10000 } },
});

test('sharing envelopes: members see only those, and can add spending when allowed', async () => {
  const s = await start();
  try {
    const owner = client(s.base);
    const member = client(s.base);
    const stranger = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await member('POST', '/api/register', { email: 'member@example.com', password: 'longenough1' });
    await stranger('POST', '/api/register', { email: 'stranger@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sharedBudget());

    assert.equal((await owner('POST', '/api/shares', { member: 'owner@example.com', envelopeIds: ['e1'] })).status, 400);
    assert.equal((await owner('POST', '/api/shares', { member: 'member@example.com', envelopeIds: [] })).status, 400);
    const made = await owner('POST', '/api/shares', { member: 'Member@Example.com', envelopeIds: ['e1', 'nope'], role: 'view' });
    assert.equal(made.status, 200);
    assert.deepEqual(made.body.share.envelopeIds, ['e1']);
    const id = made.body.share.id;

    const incoming = await member('GET', '/api/shares');
    assert.equal(incoming.body.incoming.length, 1);
    assert.equal(incoming.body.incoming[0].owner, 'owner@example.com');

    const view = await member('GET', `/api/shared/${id}`);
    assert.equal(view.status, 200);
    assert.deepEqual(view.body.budget.envelopes.map((e) => e.name), ['Groceries']);
    assert.deepEqual(view.body.budget.transactions.map((t) => t.payee), ['Shop']);
    assert.deepEqual(view.body.budget.assignments, { '2026-10': { e1: 40000 } });
    assert.deepEqual(view.body.budget.accounts.map((a) => a.name), ['Joint']);
    assert.equal((await stranger('GET', `/api/shared/${id}`)).status, 404);

    // View only: no writes.
    const spend = { date: '2026-10-05', payee: 'Market', amount: 1500, envelopeId: 'e1', accountId: 'a1' };
    assert.equal((await member('POST', `/api/shared/${id}/transactions`, spend)).status, 403);

    await owner('POST', '/api/shares', { member: 'member@example.com', envelopeIds: ['e1'], role: 'edit' });
    assert.equal((await member('POST', `/api/shared/${id}/transactions`, { ...spend, envelopeId: 'e2' })).status, 400);
    assert.equal((await member('POST', `/api/shared/${id}/transactions`, { ...spend, accountId: 'a2' })).status, 400);
    const added = await member('POST', `/api/shared/${id}/transactions`, spend);
    assert.equal(added.status, 201);
    const mine = added.body.budget.transactions.find((t) => t.payee === 'Market');
    assert.equal(mine.createdBy, 'member@example.com');

    // The owner's budget has it, with a new revision.
    const ob = await owner('GET', '/api/budget');
    assert.equal(ob.body.revision, 2);
    assert.ok(ob.body.budget.transactions.some((t) => t.payee === 'Market' && t.amount === -1500));

    // Members can add money to a shared envelope, into one of the owner's accounts.
    const add = { date: '2026-10-06', amount: 5000, envelopeId: 'e1', accountId: 'a1' };
    assert.equal((await member('POST', `/api/shared/${id}/money`, { ...add, envelopeId: 'e2' })).status, 400);
    assert.equal((await member('POST', `/api/shared/${id}/money`, { ...add, amount: -5 })).status, 400);
    assert.equal((await stranger('POST', `/api/shared/${id}/money`, add)).status, 404);
    const gave = await member('POST', `/api/shared/${id}/money`, add);
    assert.equal(gave.status, 201);
    const gift = gave.body.budget.transactions.find((t) => t.amount === 5000);
    assert.equal(gift.payee, 'From member@example.com');
    assert.equal(gift.contribution, true);
    const after = await owner('GET', '/api/budget');
    const B = require('../src/budget.js');
    const ob2 = B.fromJSON(after.body.budget);
    // Groceries: 40000 assigned - 2000 - 1500 spent + 5000 added = 41500; Ready to Assign unchanged.
    assert.equal(B.envelopeStatus(ob2, 'e1', '2026-10').available, 41500);
    assert.equal(B.readyToAssign(ob2, '2026-10'), 300000 - 50000);
    assert.equal((await member('DELETE', `/api/shared/${id}/transactions/${gift.id}`)).status, 200);

    // Members can delete only what they added.
    assert.equal((await member('DELETE', `/api/shared/${id}/transactions/t2`)).status, 403);
    assert.equal((await member('DELETE', `/api/shared/${id}/transactions/${mine.id}`)).status, 200);

    // The member can leave; then the share is gone.
    assert.equal((await member('DELETE', `/api/shares/${id}`)).status, 200);
    assert.equal((await member('GET', `/api/shared/${id}`)).status, 404);
  } finally {
    await s.close();
  }
});

test('a member cannot add money or spending with a mistyped year like 0226', async () => {
  const s = await start();
  try {
    const owner = client(s.base);
    const member = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await member('POST', '/api/register', { email: 'member@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sharedBudget());
    const id = (await owner('POST', '/api/shares', { member: 'member@example.com', envelopeIds: ['e1'], role: 'edit' })).body.share.id;
    const before = (await owner('GET', '/api/budget')).body;
    // The form's date field takes 0226; one such row made every month show year 226's figures.
    for (const date of ['0226-10-06', '1899-12-31', '2201-01-01', '2226-10-06']) {
      for (const route of ['money', 'transactions']) {
        const r = await member('POST', `/api/shared/${id}/${route}`, { date, amount: 500, envelopeId: 'e1', accountId: 'a1', payee: 'Market' });
        assert.equal(r.status, 400, `${route} ${date}`);
        assert.equal(r.body.error, 'Year must be between 1900 and 2200.', `${route} ${date}`);
      }
    }
    const after = (await owner('GET', '/api/budget')).body;
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.budget, before.budget);
    // The first and last years allowed still work.
    for (const date of ['1900-01-01', '2200-12-31']) {
      for (const route of ['money', 'transactions']) {
        assert.equal((await member('POST', `/api/shared/${id}/${route}`, { date, amount: 500, envelopeId: 'e1', accountId: 'a1', payee: 'Market' })).status, 201, `${route} ${date}`);
      }
    }
  } finally {
    await s.close();
  }
});

test('open tabs get live events when the budget changes', async () => {
  const s = await start();
  const ctrl = new AbortController();
  try {
    const call = client(s.base);
    await call('POST', '/api/register', { email: 'live@example.com', password: 'longenough1' });
    assert.equal((await fetch(`${s.base}/api/events`)).status, 401);
    const res = await fetch(`${s.base}/api/events`, { headers: { Cookie: call.cookie() }, signal: ctrl.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const got = readStream(reader, 'event: budget');
    await call('PUT', '/api/budget', sampleBudget());
    const text = await got;
    assert.match(text, /"revision":1/);
  } finally {
    ctrl.abort();
    await s.close();
  }
});

// Reads a live-update stream until `needle` arrives. It fails, instead of hanging `npm test`, when
// the stream ends first or nothing comes within `ms`.
async function readStream(reader, needle, ms = 5000) {
  let text = '';
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no "${needle}" within ${ms} ms; read ${JSON.stringify(text)}`)), ms);
  });
  const read = (async () => {
    const decoder = new TextDecoder();
    while (!text.includes(needle)) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`the stream ended before "${needle}"; read ${JSON.stringify(text)}`);
      text += decoder.decode(value, { stream: true });
    }
    return text;
  })();
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

test('open tabs get live events when the budget changes', async () => {
  const s = await start();
  const ctrl = new AbortController();
  try {
    const call = client(s.base);
    await call('POST', '/api/register', { email: 'live@example.com', password: 'longenough1' });
    assert.equal((await fetch(`${s.base}/api/events`)).status, 401);
    const res = await fetch(`${s.base}/api/events`, { headers: { Cookie: call.cookie() }, signal: ctrl.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const got = readStream(reader, 'event: budget');
    await call('PUT', '/api/budget', sampleBudget());
    const text = await got;
    assert.match(text, /"revision":1/);
  } finally {
    ctrl.abort();
    await s.close();
  }
});

const totp = require('../server/totp.js');

test('the data file is encrypted at rest and still loads after a restart', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-'));
  const keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-key-')), 'secret.key');
  const boot = async () => {
    const server = createApp({ dataDir, publicDir: ROOT, keyFile });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  };
  let { server, base } = await boot();
  const call = client(base);
  await call('POST', '/api/register', { email: 'enc@example.com', password: 'longenough1' });
  await call('PUT', '/api/budget', sampleBudget());
  const raw = fs.readFileSync(path.join(dataDir, 'db.json'));
  assert.equal(raw.subarray(0, 4).toString(), 'ENV2');
  assert.ok(!raw.includes(Buffer.from('Groceries')));
  assert.ok(!raw.includes(Buffer.from('enc@example.com')));
  await new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  ({ server, base } = await boot());
  const again = client(base);
  await again('POST', '/api/login', { email: 'enc@example.com', password: 'longenough1' });
  assert.equal((await again('GET', '/api/budget')).body.budget.envelopes[0].name, 'Groceries');
  await new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
});

test('changing the password signs out other devices', async () => {
  const s = await start();
  try {
    const a = client(s.base);
    const b = client(s.base);
    await a('POST', '/api/register', { email: 'pw@example.com', password: 'longenough1' });
    await b('POST', '/api/login', { email: 'pw@example.com', password: 'longenough1' });
    assert.equal((await a('POST', '/api/password', { current: 'wrong-one!', next: 'brand-new-pass' })).status, 403);
    assert.equal((await a('POST', '/api/password', { current: 'longenough1', next: 'short' })).status, 400);
    assert.equal((await a('POST', '/api/password', { current: 'longenough1', next: 'brand-new-pass' })).status, 200);
    assert.equal((await a('GET', '/api/me')).status, 200);
    assert.equal((await b('GET', '/api/me')).status, 401);
    assert.equal((await client(s.base)('POST', '/api/login', { email: 'pw@example.com', password: 'brand-new-pass' })).status, 200);
  } finally {
    await s.close();
  }
});

test('two-step sign-in: setup, sign in with a code or a recovery code, and turn off', async () => {
  const s = await start();
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'tf@example.com', password: 'longenough1' });
    // A stolen session alone cannot turn on two-step sign-in.
    assert.equal((await a('POST', '/api/2fa/setup', {})).status, 403);
    assert.equal((await a('POST', '/api/2fa/setup', { password: 'wrong-one' })).status, 403);
    const other = client(s.base);
    await other('POST', '/api/login', { email: 'tf@example.com', password: 'longenough1' });
    const setup = await a('POST', '/api/2fa/setup', { password: 'longenough1' });
    assert.match(setup.body.uri, /^otpauth:\/\/totp\/Envelo:tf%40example.com\?secret=/);
    assert.equal((await a('POST', '/api/2fa/enable', { code: '000000' })).status, 400);
    const step = Math.floor(Date.now() / 30000);
    const on = await a('POST', '/api/2fa/enable', { code: totp.codeAt(setup.body.secret, step) });
    assert.equal(on.status, 200);
    assert.equal(on.body.recoveryCodes.length, 10);
    assert.equal(on.body.user.twofa, true);
    // Turning it on signs out every other device.
    assert.equal((await other('GET', '/api/me')).status, 401);
    assert.equal((await a('GET', '/api/me')).status, 200);

    const b = client(s.base);
    const noCode = await b('POST', '/api/login', { email: 'tf@example.com', password: 'longenough1' });
    assert.equal(noCode.status, 401);
    assert.equal(noCode.body.needCode, true);
    assert.equal((await b('GET', '/api/me')).status, 401);
    // The code used to enable cannot be used again.
    assert.equal((await b('POST', '/api/login', { email: 'tf@example.com', password: 'longenough1', code: totp.codeAt(setup.body.secret, step) })).status, 401);
    const rc = on.body.recoveryCodes[0];
    assert.equal((await b('POST', '/api/login', { email: 'tf@example.com', password: 'longenough1', code: rc.toLowerCase() })).status, 200);
    assert.equal((await b('GET', '/api/me')).body.user.recoveryLeft, 9);
    // A recovery code works once.
    assert.equal((await client(s.base)('POST', '/api/login', { email: 'tf@example.com', password: 'longenough1', code: rc })).status, 401);

    assert.equal((await a('POST', '/api/2fa/disable', { password: 'nope-nope' })).status, 403);
    assert.equal((await a('POST', '/api/2fa/disable', { password: 'longenough1' })).body.user.twofa, false);
    assert.equal((await b('GET', '/api/me')).status, 401);
    assert.equal((await client(s.base)('POST', '/api/login', { email: 'tf@example.com', password: 'longenough1' })).status, 200);
  } finally {
    await s.close();
  }
});

test('admin commands: temporary password must be changed at the next sign-in', async () => {
  const s = await start();
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'adm@example.com', password: 'longenough1' });
    const token = fs.readFileSync(path.join(s.dataDir, 'admin.token'), 'utf8');
    const admin = (cmd, body, t = token) => fetch(`${s.base}/api/admin/${cmd}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': t }, body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.equal((await admin('users', {}, 'x'.repeat(token.length))).status, 403);
    assert.deepEqual((await admin('users', {})).body.users.map((u) => u.email), ['adm@example.com']);
    const reset = await admin('reset-password', { email: 'adm@example.com' });
    assert.equal(reset.status, 200);
    assert.equal((await a('GET', '/api/me')).status, 401);
    const b = client(s.base);
    const first = await b('POST', '/api/login', { email: 'adm@example.com', password: reset.body.temporaryPassword });
    assert.equal(first.status, 403);
    assert.equal(first.body.needNewPassword, true);
    assert.equal((await b('POST', '/api/login', { email: 'adm@example.com', password: reset.body.temporaryPassword, newPassword: 'my-new-password' })).status, 200);
    assert.equal((await client(s.base)('POST', '/api/login', { email: 'adm@example.com', password: 'my-new-password' })).status, 200);
  } finally {
    await s.close();
  }
});

test('receipts are stored encrypted, only for their owner, and go with a deleted account', async () => {
  const s = await start();
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'rc@example.com', password: 'longenough1' });
    const image = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 '), Buffer.alloc(200, 7)]);
    const up = await fetch(`${s.base}/api/receipts`, { method: 'POST', headers: { Cookie: a.cookie(), 'Content-Type': 'image/webp' }, body: image });
    assert.equal(up.status, 201);
    const { id } = await up.json();
    const bad = await fetch(`${s.base}/api/receipts`, { method: 'POST', headers: { Cookie: a.cookie(), 'Content-Type': 'text/html' }, body: 'x' });
    assert.equal(bad.status, 415);
    const got = await fetch(`${s.base}/api/receipts/${id}`, { headers: { Cookie: a.cookie() } });
    assert.equal(got.headers.get('content-type'), 'image/webp');
    assert.ok(Buffer.from(await got.arrayBuffer()).equals(image));
    const files = fs.readdirSync(path.join(s.dataDir, 'receipts'), { recursive: true }).filter((f) => String(f).endsWith('.bin'));
    assert.equal(files.length, 1);
    // PDFs: checked, served for the browser's viewer, and limited in size.
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(300, 32)]);
    const upPdf = await fetch(`${s.base}/api/receipts`, { method: 'POST', headers: { Cookie: a.cookie(), 'Content-Type': 'application/pdf' }, body: pdf });
    assert.equal(upPdf.status, 201);
    const gotPdf = await fetch(`${s.base}/api/receipts/${(await upPdf.json()).id}`, { headers: { Cookie: a.cookie() } });
    assert.equal(gotPdf.headers.get('content-type'), 'application/pdf');
    assert.equal(gotPdf.headers.get('content-security-policy'), null);
    assert.ok(Buffer.from(await gotPdf.arrayBuffer()).equals(pdf));
    const fake = await fetch(`${s.base}/api/receipts`, { method: 'POST', headers: { Cookie: a.cookie(), 'Content-Type': 'application/pdf' }, body: 'not a pdf' });
    assert.equal(fake.status, 415);
    const huge = await fetch(`${s.base}/api/receipts`, { method: 'POST', headers: { Cookie: a.cookie(), 'Content-Type': 'image/jpeg' }, body: Buffer.alloc(4 * 1024 * 1024, 1) });
    assert.equal(huge.status, 413);
    assert.match((await huge.json()).error, /3 MB/);
    assert.ok(!fs.readFileSync(path.join(s.dataDir, 'receipts', String(files[0]))).includes(Buffer.from('WEBP')));
    const other = client(s.base);
    await other('POST', '/api/register', { email: 'other@example.com', password: 'longenough1' });
    assert.equal((await fetch(`${s.base}/api/receipts/${id}`, { headers: { Cookie: other.cookie() } })).status, 404);

    assert.equal((await a('POST', '/api/account/delete', { password: 'wrong-password' })).status, 403);
    assert.equal((await a('POST', '/api/account/delete', { password: 'longenough1' })).status, 200);
    assert.equal((await client(s.base)('POST', '/api/login', { email: 'rc@example.com', password: 'longenough1' })).status, 401);
    assert.equal(fs.readdirSync(path.join(s.dataDir, 'receipts')).length, 0);
  } finally {
    await s.close();
  }
});

test('the installable-app files are served from the root', async () => {
  const s = await start();
  try {
    const m = await fetch(`${s.base}/manifest.webmanifest`);
    assert.equal(m.status, 200);
    assert.match(m.headers.get('content-type'), /manifest\+json/);
    const sw = await fetch(`${s.base}/sw.js`);
    assert.equal(sw.status, 200);
    assert.equal(sw.headers.get('service-worker-allowed'), '/');
    assert.match((await fetch(`${s.base}/`)).headers.get('content-security-policy'), /default-src 'self'/);
  } finally {
    await s.close();
  }
});

test('the page links scripts with a fingerprint so caches cannot serve old code', async () => {
  const s = await start();
  try {
    const res = await fetch(`${s.base}/`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const html = await res.text();
    assert.match(html, /<script src="src\/app\.js\?v=[0-9a-f]{10}"><\/script>/);
    assert.match(html, /href="src\/styles\.css\?v=[0-9a-f]{10}"/);
    const { version } = await (await fetch(`${s.base}/api/version`)).json();
    assert.ok(html.includes(`<meta name="envelo-version" content="${version}">`));
    const js = await fetch(`${s.base}/src/app.js?v=123`);
    assert.equal(js.status, 200);
  } finally {
    await s.close();
  }
});

test('a budget with "__proto__" cannot pollute the server or forge a session', async () => {
  const s = await start();
  try {
    const a = client(s.base);
    const b = client(s.base);
    await a('POST', '/api/register', { email: 'a@example.com', password: 'longenough1' });
    await b('POST', '/api/register', { email: 'b@example.com', password: 'longenough1' });
    await a('POST', '/api/register', { email: 'victim@example.com', password: 'longenough1' });
    const token = 'forged-token';
    const H = require('node:crypto').createHash('sha256').update(token).digest('hex');
    // The exploit from the audit: sent as raw JSON so "__proto__" stays a key.
    const raw = `{"envelopes":[{"id":"${H}","name":"x"}],"transactions":[],"accounts":[],"assignments":{"__proto__":{"${H}":{"email":"victim@example.com","expires":9e15}}}}`;
    const put = await fetch(`${s.base}/api/budget`, { method: 'PUT', headers: { Cookie: a.cookie(), 'Content-Type': 'application/json' }, body: raw });
    assert.equal(put.status, 400);
    assert.match((await put.json()).error, /__proto__/);
    // Even an innocent-looking budget cannot make an unknown token work.
    assert.equal(Object.prototype[H], undefined);
    const me = await fetch(`${s.base}/api/me`, { headers: { Cookie: `envelo_session=${token}` } });
    assert.equal(me.status, 401);
    for (const k of ['__proto__', 'constructor', 'toString']) {
      const r = await fetch(`${s.base}/api/me`, { headers: { Cookie: `envelo_session=${k}` } });
      assert.equal(r.status, 401);
    }
    // Emails that are property names are just unknown accounts.
    const login = await client(s.base)('POST', '/api/login', { email: 'constructor', password: 'longenough1' });
    assert.notEqual(login.status, 200);
    // IDs that could break out of HTML attributes are refused too.
    const xss = await a('PUT', '/api/budget', { envelopes: [{ id: 'x"><meta http-equiv=refresh>', name: 'n' }], transactions: [], assignments: {} });
    assert.equal(xss.status, 400);
    // Sharing still works with normal data.
    assert.equal((await a('PUT', '/api/budget', sampleBudget())).status, 200);
    const sh = await a('POST', '/api/shares', { member: 'b@example.com', envelopeIds: ['e1'] });
    const view = await b('GET', `/api/shared/${sh.body.share.id}`);
    assert.equal(view.status, 200);
    assert.deepEqual(view.body.budget.assignments, { '2026-10': { e1: 30000 } });
  } finally {
    await s.close();
  }
});

test('guessing is limited per account, even with your own successful sign-ins in between', async () => {
  const s = await start();
  try {
    await client(s.base)('POST', '/api/register', { email: 'victim@example.com', password: 'longenough1' });
    await client(s.base)('POST', '/api/register', { email: 'me@example.com', password: 'longenough1' });
    const att = client(s.base);
    let blocked = false;
    for (let i = 0; i < 12 && !blocked; i++) {
      const r = await att('POST', '/api/login', { email: 'victim@example.com', password: `guess-${i}` });
      if (r.status === 429) blocked = true;
      // The old weakness: a good sign-in to another account reset the counter.
      assert.equal((await att('POST', '/api/login', { email: 'me@example.com', password: 'longenough1' })).status, 200);
    }
    assert.ok(blocked, 'the victim account gets locked');
    // Even the right password waits now, so guessing cannot continue.
    assert.equal((await att('POST', '/api/login', { email: 'victim@example.com', password: 'longenough1' })).status, 429);
    // Other accounts are unaffected.
    assert.equal((await client(s.base)('POST', '/api/login', { email: 'me@example.com', password: 'longenough1' })).status, 200);
  } finally {
    await s.close();
  }
});

test('behind a trusted proxy, limits use the real client address', async () => {
  const s = await start({ trustProxy: true });
  try {
    await client(s.base)('POST', '/api/register', { email: 'p@example.com', password: 'longenough1' });
    const from = (ip, body) => fetch(`${s.base}/api/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, 'X-Forwarded-Proto': 'https' }, body: JSON.stringify(body),
    });
    // One client hammers made-up accounts until its address is blocked...
    let status = 0;
    for (let i = 0; i < 40 && status !== 429; i++) status = (await from('203.0.113.9', { email: `x${i}@example.com`, password: 'wrongwrong' })).status;
    assert.equal(status, 429);
    // ...while everyone else behind the same proxy can still sign in.
    const ok = await from('198.51.100.7', { email: 'p@example.com', password: 'longenough1' });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('set-cookie'), /; Secure/);
    assert.match(ok.headers.get('strict-transport-security'), /max-age=/);
  } finally {
    await s.close();
  }
});

test('invite-only sign-up: the first account, then only invited emails', async () => {
  const s = await start({ registration: 'invite' });
  try {
    const owner = client(s.base);
    assert.equal((await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' })).status, 201);
    const stranger = await client(s.base)('POST', '/api/register', { email: 'stranger@example.com', password: 'longenough1' });
    assert.equal(stranger.status, 403);
    assert.equal((await client(s.base)('GET', '/api/registration')).body.mode, 'invite');
    const inv = await owner('POST', '/api/invites', { email: 'Friend@Example.com' });
    assert.equal(inv.status, 200);
    assert.deepEqual((await owner('GET', '/api/invites')).body.invites, ['friend@example.com']);
    assert.equal((await client(s.base)('POST', '/api/register', { email: 'friend@example.com', password: 'longenough1', invite: inviteToken(inv.body) })).status, 201);
    // Used up.
    assert.deepEqual((await owner('GET', '/api/invites')).body.invites, []);
    // Sharing invites too: the link comes with the share.
    await owner('PUT', '/api/budget', sampleBudget());
    const sh = await owner('POST', '/api/shares', { member: 'partner@example.com', envelopeIds: ['e1'] });
    assert.equal(sh.body.registered, undefined);
    assert.equal((await client(s.base)('POST', '/api/register', { email: 'partner@example.com', password: 'longenough1', invite: inviteToken(sh.body.invite) })).status, 201);
    // The admin can close sign-up entirely.
    const token = fs.readFileSync(path.join(s.dataDir, 'admin.token'), 'utf8');
    const admin = (cmd, body) => fetch(`${s.base}/api/admin/${cmd}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token }, body: JSON.stringify(body) });
    const late = await admin('invite', { email: 'late@example.com' });
    assert.equal(late.status, 200);
    const lateToken = inviteToken(await late.json());
    assert.equal((await admin('registration', { mode: 'closed' })).status, 200);
    assert.equal((await client(s.base)('POST', '/api/register', { email: 'late@example.com', password: 'longenough1', invite: lateToken })).status, 403);
  } finally {
    await s.close();
  }
});

test('requests from other sites are refused; sign out everywhere ends other sessions and streams', async () => {
  const s = await start();
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'cs@example.com', password: 'longenough1' });
    const evil = await fetch(`${s.base}/api/budget`, {
      method: 'PUT', headers: { Cookie: a.cookie(), 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify(sampleBudget()),
    });
    assert.equal(evil.status, 403);
    const sneaky = await fetch(`${s.base}/api/budget`, {
      method: 'PUT', headers: { Cookie: a.cookie(), 'Content-Type': 'text/plain; x=application/json' }, body: JSON.stringify(sampleBudget()),
    });
    assert.equal(sneaky.status, 415);
    const crossSite = await fetch(`${s.base}/api/budget`, {
      method: 'PUT', headers: { Cookie: a.cookie(), 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-site', Origin: 'https://other.example' }, body: JSON.stringify(sampleBudget()),
    });
    assert.equal(crossSite.status, 403);
    // A proxy that rewrites Host does not break the app's own requests.
    const viaProxy = await fetch(`${s.base}/api/budget`, {
      method: 'PUT', headers: { Cookie: a.cookie(), 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', Origin: 'https://envelo.example' }, body: JSON.stringify(sampleBudget()),
    });
    assert.equal(viaProxy.status, 200);
    const own = await fetch(`${s.base}/api/budget`, {
      method: 'PUT', headers: { Cookie: a.cookie(), 'Content-Type': 'application/json', Origin: s.base }, body: JSON.stringify(sampleBudget()),
    });
    assert.equal(own.status, 200);

    const b = client(s.base);
    await b('POST', '/api/login', { email: 'cs@example.com', password: 'longenough1' });
    const stream = await fetch(`${s.base}/api/events`, { headers: { Cookie: b.cookie() } });
    const reader = stream.body.getReader();
    await reader.read();
    assert.equal((await a('POST', '/api/sessions/revoke', {})).status, 200);
    assert.equal((await b('GET', '/api/me')).status, 401);
    assert.equal((await a('GET', '/api/me')).status, 200);
    // b's live stream is closed with its session.
    let done = false;
    for (let i = 0; i < 5 && !done; i++) ({ done } = await reader.read());
    assert.equal(done, true);
    const out = await a('POST', '/api/logout');
    assert.equal(out.headers.get('clear-site-data'), '"cache"');
  } finally {
    await s.close();
  }
});

test('accounts from before this update still sign in, and get the stronger hash', async () => {
  const crypto = require('node:crypto');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-'));
  const salt = 'abcd';
  // How passwords were stored until now: scryptSync with its default cost.
  const hash = crypto.scryptSync('old-password', salt, 64).toString('hex');
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({ users: { 'old@example.com': { email: 'old@example.com', salt, hash } }, budgets: {}, sessions: {} }));
  const server = createApp({ dataDir, publicDir: ROOT });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await client(base)('POST', '/api/login', { email: 'old@example.com', password: 'old-password' })).status, 200);
    assert.equal((await client(base)('POST', '/api/login', { email: 'old@example.com', password: 'old-password' })).status, 200);
    assert.equal((await client(base)('POST', '/api/login', { email: 'old@example.com', password: 'wrong-password' })).status, 401);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('attachments have a quota per person, and unused old files are removed', async () => {
  const s = await start({ receiptQuotaMb: 1 });
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'q@example.com', password: 'longenough1' });
    const up = (size) => fetch(`${s.base}/api/receipts`, { method: 'POST', headers: { Cookie: a.cookie(), 'Content-Type': 'image/jpeg' }, body: Buffer.alloc(size, 1) });
    const first = await up(700 * 1024);
    assert.equal(first.status, 201);
    const { id } = await first.json();
    const second = await up(700 * 1024);
    assert.equal(second.status, 413);
    // Make the unused file look old, then save a budget that does not use it.
    const dir = fs.readdirSync(path.join(s.dataDir, 'receipts'))[0];
    const file = path.join(s.dataDir, 'receipts', dir, `${id}.bin`);
    // Unused for 8 days: still kept (backups may point at it).
    const days = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
    fs.utimesSync(file, days(8), days(8));
    assert.equal((await a('PUT', '/api/budget', sampleBudget())).status, 200);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.existsSync(file), true);
    // Unused for longer than the backups are kept: removed.
    fs.utimesSync(file, days(16), days(16));
    assert.equal((await a('PUT', '/api/budget', sampleBudget())).status, 200);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.existsSync(file), false);
    assert.equal((await up(700 * 1024)).status, 201);
  } finally {
    await s.close();
  }
});

test('encrypted files are bound to what they are; plain text is refused once encrypted', async () => {
  const store = require('../server/secure-store.js');
  const crypto = require('node:crypto');
  const key = crypto.randomBytes(32);
  const a = store.encrypt(key, Buffer.from('receipt A'), 'envelo:receipt:u1:1');
  assert.equal(store.decrypt(key, a, { context: 'envelo:receipt:u1:1' }).toString(), 'receipt A');
  // Moved into another user's folder: the context no longer matches.
  assert.throws(() => store.decrypt(key, a, { context: 'envelo:receipt:u2:1' }));
  // Files from before the context still read.
  const old = store.encrypt(key, Buffer.from('old'));
  assert.equal(store.decrypt(key, old, { context: 'anything' }).toString(), 'old');
  assert.throws(() => store.decrypt(key, Buffer.from('{"plain":true}'), { allowPlain: false }), /not encrypted/);

  // The server: after an encrypted save, a plain db.json dropped in is refused.
  const s = await start();
  await client(s.base)('POST', '/api/register', { email: 'm@example.com', password: 'longenough1' });
  await s.close();
  fs.writeFileSync(path.join(s.dataDir, 'db.json'), JSON.stringify({ users: {}, budgets: {}, sessions: {} }));
  assert.throws(() => createApp({ dataDir: s.dataDir, publicDir: ROOT }), /not encrypted/);
});

test('a budget too large to save gets a clear 413, not a broken connection', async () => {
  const s = await start();
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'big@example.com', password: 'longenough1' });
    // 6 MB: over the general limit, under the budget limit.
    const b = sampleBudget();
    b.transactions = [];
    for (let i = 0; i < 40000; i++) b.transactions.push({ id: `t${i}`, date: '2026-01-01', amount: -100, payee: 'x'.repeat(100), note: '', envelopeId: null, accountId: null });
    assert.ok(JSON.stringify(b).length > 5 * 1024 * 1024);
    assert.equal((await a('PUT', '/api/budget', b)).status, 200);
    // Over 50 MB: refused with an answer the app can show.
    const huge = Buffer.alloc(51 * 1024 * 1024, 32);
    huge.write('{"a":1}');
    const res = await fetch(`${s.base}/api/budget`, { method: 'PUT', headers: { Cookie: a.cookie(), 'Content-Type': 'application/json' }, body: huge });
    assert.equal(res.status, 413);
    assert.match((await res.json()).error, /too large/);
  } finally {
    await s.close();
  }
});

test('a failed disk write is undone in memory and answered with 503', async () => {
  const s = await start();
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'disk@example.com', password: 'longenough1' });
    assert.equal((await a('PUT', '/api/budget', sampleBudget())).status, 200);
    const before = (await a('GET', '/api/budget')).body;
    // A folder where the temporary file goes makes the write fail.
    const tmp = path.join(s.dataDir, 'db.json.tmp');
    fs.mkdirSync(tmp);
    const changed = sampleBudget();
    changed.envelopes[0].name = 'Changed';
    assert.equal((await a('PUT', '/api/budget', changed)).status, 503);
    fs.rmdirSync(tmp);
    const after = (await a('GET', '/api/budget')).body;
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.budget, before.budget);
  } finally {
    await s.close();
  }
});

// ---- Operations and lockout safety (0.3.2) ----

// A sign-in from a given client address, through a trusted proxy on 127.0.0.1.
const loginFrom = (base, ip, body) => fetch(`${base}/api/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body),
});
const adminCall = (s) => {
  const token = fs.readFileSync(path.join(s.dataDir, 'admin.token'), 'utf8');
  return (cmd, body) => fetch(`${s.base}/api/admin/${cmd}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token }, body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
};

test('a stranger cannot lock the owner out: guesses from one address do not block another', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  try {
    await client(s.base)('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    let last;
    for (let i = 0; i < 7; i++) last = await loginFrom(s.base, '203.0.113.1', { email: 'owner@example.com', password: `guess-${i}` });
    assert.equal(last.status, 429, 'the guessing address is stopped');
    // Even the right password waits on the guessing address.
    assert.equal((await loginFrom(s.base, '203.0.113.1', { email: 'owner@example.com', password: 'longenough1' })).status, 429);
    // The owner, elsewhere, gets in.
    assert.equal((await loginFrom(s.base, '198.51.100.2', { email: 'owner@example.com', password: 'longenough1' })).status, 200);
  } finally {
    await s.close();
  }
});

test('many failures from many addresses slow an account down, but never shut out a clean address', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  try {
    await client(s.base)('POST', '/api/register', { email: 'slow@example.com', password: 'longenough1' });
    // 10 failures spread over 6 addresses: none of them hits its own limit.
    const from = ['10.0.0.3', '10.0.0.4', '10.0.0.5', '10.0.0.6', '10.0.0.2', '10.0.0.2', '10.0.0.2', '10.0.0.1', '10.0.0.1', '10.0.0.1'];
    for (let i = 0; i < 10; i++) {
      const r = await loginFrom(s.base, from[i], { email: 'slow@example.com', password: `guess-${i}` });
      assert.equal(r.status, 401, `failure ${i + 1} is an ordinary wrong password`);
    }
    // From an address that has failed 3 times itself, the next try must wait
    // (1 second after 10 failures, counted from its own last failure).
    assert.equal((await loginFrom(s.base, '10.0.0.1', { email: 'slow@example.com', password: 'guess-x' })).status, 429);
    assert.equal((await loginFrom(s.base, '10.0.0.1', { email: 'slow@example.com', password: 'longenough1' })).status, 429);
    // After the backoff (1 second after 10 failures), it may try again...
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal((await loginFrom(s.base, '10.0.0.2', { email: 'slow@example.com', password: 'guess-y' })).status, 401);
    // ...and then waits longer.
    assert.equal((await loginFrom(s.base, '10.0.0.2', { email: 'slow@example.com', password: 'guess-z' })).status, 429);
    // An address with no failures for this account and the right password gets in.
    assert.equal((await loginFrom(s.base, '10.0.0.99', { email: 'slow@example.com', password: 'longenough1' })).status, 200);
    // Which also ends the backoff for the account.
    assert.equal((await loginFrom(s.base, '10.0.0.3', { email: 'slow@example.com', password: 'longenough1' })).status, 200);
  } finally {
    await s.close();
  }
});

test('the unlock admin command clears every failed-attempt record for an account', async () => {
  const s = await start();
  try {
    await client(s.base)('POST', '/api/register', { email: 'lk@example.com', password: 'longenough1' });
    const c = client(s.base);
    for (let i = 0; i < 7; i++) await c('POST', '/api/login', { email: 'lk@example.com', password: `guess-${i}` });
    assert.equal((await c('POST', '/api/login', { email: 'lk@example.com', password: 'longenough1' })).status, 429);
    const admin = adminCall(s);
    assert.equal((await admin('unlock', { email: 'nobody@example.com' })).status, 404);
    const r = await admin('unlock', { email: 'LK@example.com' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { email: 'lk@example.com' });
    assert.equal((await c('POST', '/api/login', { email: 'lk@example.com', password: 'longenough1' })).status, 200);
  } finally {
    await s.close();
  }
});

test('TRUST_PROXY as a list: forwarded headers count only from a listed proxy', async () => {
  const listed = await start({ trustProxy: ['::ffff:127.0.0.1', '10.0.0.5'] });
  const unlisted = await start({ trustProxy: ['10.0.0.5'] });
  try {
    const reg = (s) => fetch(`${s.base}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.9', 'X-Forwarded-Proto': 'https' },
      body: JSON.stringify({ email: 'tp@example.com', password: 'longenough1' }),
    });
    const a = await reg(listed);
    assert.match(a.headers.get('set-cookie'), /; Secure/);
    const b = await reg(unlisted);
    assert.doesNotMatch(b.headers.get('set-cookie'), /; Secure/);
    assert.equal(b.headers.get('strict-transport-security'), null);
    // From an unlisted socket, a changing X-Forwarded-For does not dodge the limit.
    for (let i = 0; i < 6; i++) await loginFrom(unlisted.base, `203.0.113.${i}`, { email: 'tp@example.com', password: `guess-${i}` });
    assert.equal((await loginFrom(unlisted.base, '203.0.113.200', { email: 'tp@example.com', password: 'longenough1' })).status, 429);
  } finally {
    await listed.close();
    await unlisted.close();
  }
});

test('PUBLIC_ORIGIN lets the app through when a proxy rewrites Host', async () => {
  const s = await start({ publicOrigin: 'https://envelo.example.com/' });
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'po@example.com', password: 'longenough1' });
    const put = (origin) => fetch(`${s.base}/api/budget`, {
      method: 'PUT', headers: { Cookie: a.cookie(), 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(sampleBudget()),
    });
    assert.equal((await put('https://envelo.example.com')).status, 200);
    assert.equal((await put('https://evil.example')).status, 403);
    assert.equal((await put('http://envelo.example.com')).status, 403);
  } finally {
    await s.close();
  }
});

test('/api/health reports the last write, the backup age and free disk space', async () => {
  const s = await start();
  try {
    const before = await (await fetch(`${s.base}/api/health`)).json();
    assert.equal(before.ok, true);
    assert.equal(before.lastWriteAt, null);
    await client(s.base)('POST', '/api/register', { email: 'h@example.com', password: 'longenough1' });
    const res = await fetch(`${s.base}/api/health`);
    assert.equal(res.status, 200);
    const h = await res.json();
    assert.deepEqual(Object.keys(h).sort(), ['backupAgeHours', 'freeDiskBytes', 'lastBackupAt', 'lastWriteAt', 'notes', 'ok', 'version']);
    assert.equal(h.ok, true);
    assert.equal(typeof h.version, 'string');
    assert.ok(Date.now() - Date.parse(h.lastWriteAt) < 60000);
    assert.ok(Date.now() - Date.parse(h.lastBackupAt) < 60000);
    assert.ok(h.backupAgeHours >= 0 && h.backupAgeHours < 1);
    assert.ok(h.freeDiskBytes === null || h.freeDiskBytes > 0);
    assert.doesNotMatch(JSON.stringify(h), /h@example\.com/);
  } finally {
    await s.close();
  }
});

// A server whose connections look as if they came from `remote` (what the
// socket itself reports, as for a client on another machine).
async function startFrom(remote, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-'));
  const server = createApp({ dataDir, publicDir: ROOT, registration: 'open', ...options });
  server.on('connection', (socket) => Object.defineProperty(socket, 'remoteAddress', { value: remote, configurable: true }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, dataDir, close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }) };
}

test('/api/health shows the details only to the machine itself, by its socket address', async () => {
  const health = async (base, headers = {}) => {
    const res = await fetch(`${base}/api/health`, { headers });
    assert.equal(res.status, 200);
    return res.json();
  };
  const full = ['backupAgeHours', 'freeDiskBytes', 'lastBackupAt', 'lastWriteAt', 'notes', 'ok', 'version'];
  // Another machine gets only { ok, version }, with or without a proxy, and
  // X-Forwarded-For never makes it local (even from a trusted proxy).
  for (const [remote, options, headers] of [
    ['203.0.113.7', {}, {}],
    ['192.168.1.20', {}, {}],
    ['2001:db8::7', {}, {}],
    ['10.0.0.5', { trustProxy: true }, { 'X-Forwarded-For': '127.0.0.1' }],
    ['10.0.0.5', { trustProxy: ['10.0.0.5'] }, { 'X-Forwarded-For': '::1' }],
    ['203.0.113.7', {}, { 'X-Forwarded-For': '127.0.0.1', 'X-Real-IP': '127.0.0.1' }],
  ]) {
    const s = await startFrom(remote, options);
    try {
      const h = await health(s.base, headers);
      assert.deepEqual(Object.keys(h).sort(), ['ok', 'version'], `${remote} ${JSON.stringify(headers)}`);
      assert.equal(h.ok, true);
      assert.equal(typeof h.version, 'string');
    } finally {
      await s.close();
    }
  }
  // The machine itself, over IPv4, IPv6 or a dual-stack socket, gets everything.
  for (const remote of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    const s = await startFrom(remote);
    try {
      assert.deepEqual(Object.keys(await health(s.base)).sort(), full, remote);
    } finally {
      await s.close();
    }
  }
  // A reverse proxy on the same machine connects from 127.0.0.1 but says it
  // forwards someone else's request: that gets no details either.
  const s = await startFrom('127.0.0.1', { trustProxy: true });
  try {
    for (const headers of [{ 'X-Forwarded-For': '203.0.113.7' }, { Forwarded: 'for=203.0.113.7' }, { 'X-Real-IP': '203.0.113.7' }]) {
      assert.deepEqual(Object.keys(await health(s.base, headers)).sort(), ['ok', 'version'], JSON.stringify(headers));
    }
  } finally {
    await s.close();
  }
});

test('the server refuses to start empty when data existed before', async () => {
  const s = await start();
  await client(s.base)('POST', '/api/register', { email: 'e@example.com', password: 'longenough1' });
  await s.close();
  fs.rmSync(path.join(s.dataDir, 'db.json'));
  assert.throws(() => createApp({ dataDir: s.dataDir, publicDir: ROOT }), /db\.json is missing/);
  // Backups alone are enough to refuse.
  fs.rmSync(path.join(s.dataDir, '.encrypted'));
  assert.throws(() => createApp({ dataDir: s.dataDir, publicDir: ROOT }), /backups/);
  // A truly new data folder still starts.
  fs.rmSync(path.join(s.dataDir, 'backups'), { recursive: true });
  createApp({ dataDir: s.dataDir, publicDir: ROOT }).close();
});

test('startup removes the folders an Actual import stopped half way left behind, and nothing else', async () => {
  const { TEMP_PREFIX } = require('../server/actual-import.js');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-'));
  const tmp = path.join(dataDir, 'tmp');
  fs.mkdirSync(tmp, { mode: 0o700 });
  // Made the way the import makes its folder; a stop mid-import leaves the
  // plain-text budget in it.
  const left = fs.mkdtempSync(path.join(tmp, TEMP_PREFIX));
  fs.writeFileSync(path.join(left, 'db.sqlite'), 'plain text budget');
  fs.writeFileSync(path.join(left, 'export.zip'), 'zip');
  const second = fs.mkdtempSync(path.join(tmp, TEMP_PREFIX));
  // Anything else in there is not the import's to remove.
  fs.writeFileSync(path.join(tmp, 'notes.txt'), 'mine');
  fs.mkdirSync(path.join(tmp, 'other'));
  fs.writeFileSync(path.join(tmp, `${TEMP_PREFIX}notes.txt`), 'a file, not an import folder');
  fs.mkdirSync(path.join(tmp, `${TEMP_PREFIX}longer-name`));
  const s = await startOn(dataDir);
  try {
    assert.equal(fs.existsSync(left), false);
    assert.equal(fs.existsSync(second), false);
    assert.deepEqual(fs.readdirSync(tmp).sort(), [`${TEMP_PREFIX}longer-name`, `${TEMP_PREFIX}notes.txt`, 'notes.txt', 'other']);
    assert.equal(fs.readFileSync(path.join(tmp, 'notes.txt'), 'utf8'), 'mine');
  } finally {
    await s.close();
  }
  // No tmp folder at all is fine too.
  fs.rmSync(tmp, { recursive: true });
  const s2 = await startOn(dataDir);
  await s2.close();
  // A plain file where the import's folder goes would make every import fail: it is removed.
  fs.writeFileSync(tmp, 'stray');
  const s3 = await startOn(dataDir);
  await s3.close();
  assert.equal(fs.existsSync(tmp), false);
  // A link there is left alone, and so is what it points to.
  if (process.platform !== 'win32') {
    const target = path.join(dataDir, 'kept.txt');
    fs.writeFileSync(target, 'mine');
    fs.symlinkSync(target, tmp);
    const s4 = await startOn(dataDir);
    await s4.close();
    assert.equal(fs.lstatSync(tmp).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(target, 'utf8'), 'mine');
  }
});

test('the daily backup is taken before the first write of the day', async () => {
  const s = await start();
  await client(s.base)('POST', '/api/register', { email: 'bk@example.com', password: 'longenough1' });
  await s.close();
  // As if the data were from yesterday: no backup yet today.
  fs.rmSync(path.join(s.dataDir, 'backups'), { recursive: true });
  const preWrite = fs.readFileSync(path.join(s.dataDir, 'db.json'));
  const s2 = await start({ dataDir: s.dataDir });
  try {
    assert.equal((await client(s2.base)('POST', '/api/login', { email: 'bk@example.com', password: 'longenough1' })).status, 200);
    const today = new Date().toISOString().slice(0, 10);
    const backup = fs.readFileSync(path.join(s.dataDir, 'backups', `db-${today}.json`));
    assert.ok(backup.equals(preWrite), 'the backup holds the data from before the write');
    assert.ok(!fs.readFileSync(path.join(s.dataDir, 'db.json')).equals(preWrite));
  } finally {
    await s2.close();
  }
});

test('startup errors say whether the file is cut short, the key is wrong or access is denied', async () => {
  const crypto = require('node:crypto');
  const s = await start();
  await client(s.base)('POST', '/api/register', { email: 'se@example.com', password: 'longenough1' });
  await s.close();
  const open = () => createApp({ dataDir: s.dataDir, publicDir: ROOT });
  const dbFile = path.join(s.dataDir, 'db.json');
  const good = fs.readFileSync(dbFile);
  // Cut off in the header, or empty.
  fs.writeFileSync(dbFile, good.subarray(0, 20));
  assert.throws(open, /cut short/);
  fs.writeFileSync(dbFile, Buffer.alloc(0));
  assert.throws(open, /cut short/);
  // Cut off in the body: the key still opens the backup, so it is the file.
  fs.writeFileSync(dbFile, good.subarray(0, good.length - 10));
  assert.throws(open, (err) => /damaged or cut short/.test(err.message) && !/key does not match/.test(err.message));
  // Another key opens neither.
  fs.writeFileSync(dbFile, good);
  const keyFile = path.join(s.dataDir, 'secret.key');
  fs.writeFileSync(keyFile, `${crypto.randomBytes(32).toString('base64')}\n`);
  assert.throws(open, /key does not match/);
  // Unreadable (root can read anything, so only checked as another user).
  if (process.getuid && process.getuid() !== 0) {
    fs.chmodSync(dbFile, 0o000);
    assert.throws(open, /permission/i);
  }
});

test('a tab over the live-update limit is told to retry later, not given an error', async () => {
  const s = await start();
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'tabs@example.com', password: 'longenough1' });
    const open = [];
    for (let i = 0; i < 8; i++) {
      const r = await fetch(`${s.base}/api/events`, { headers: { Cookie: a.cookie() } });
      const reader = r.body.getReader();
      await reader.read();
      open.push(reader);
    }
    const extra = await fetch(`${s.base}/api/events`, { headers: { Cookie: a.cookie() } });
    assert.equal(extra.status, 200);
    assert.match(extra.headers.get('content-type'), /text\/event-stream/);
    assert.match(await extra.text(), /^retry: \d+/m);
    // A closed tab frees its place.
    await open.pop().cancel();
    await new Promise((r) => setTimeout(r, 100));
    const again = await fetch(`${s.base}/api/events`, { headers: { Cookie: a.cookie() } });
    const reader = again.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /retry: 3000/);
    // Saving still announces to every open stream without trouble.
    assert.equal((await a('PUT', '/api/budget', sampleBudget())).status, 200);
    await reader.cancel();
    for (const r of open) await r.cancel();
  } finally {
    await s.close();
  }
});

// ---- Fix round 1 ----

test('IPv6 clients are limited per /64, however the address is written', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  try {
    await client(s.base)('POST', '/api/register', { email: 'v6@example.com', password: 'longenough1' });
    const forms = (i) => [`2001:db8:1:2::${i.toString(16)}`, `2001:DB8:1:2:0:0:${i.toString(16)}:1`, `2001:0db8:0001:0002:abcd::${i.toString(16)}`][i % 3];
    let blockedAt = 0;
    for (let i = 1; i <= 25 && !blockedAt; i++) {
      const r = await loginFrom(s.base, forms(i), { email: 'v6@example.com', password: `guess-${i}` });
      if (r.status === 429) blockedAt = i;
    }
    assert.ok(blockedAt > 0 && blockedAt <= 7, `one /64 is one address (blocked at ${blockedAt})`);
    // Another /64 with the right password is a clean address.
    assert.equal((await loginFrom(s.base, '2001:db8:1:3::1', { email: 'v6@example.com', password: 'longenough1' })).status, 200);
  } finally {
    await s.close();
  }
});

test('a stranger cannot stall the owner: one typo does not inherit the account backoff', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  try {
    await client(s.base)('POST', '/api/register', { email: 'stall@example.com', password: 'longenough1' });
    for (let i = 0; i < 25; i++) await loginFrom(s.base, `10.1.0.${i % 5}`, { email: 'stall@example.com', password: `guess-${i}` });
    assert.equal((await loginFrom(s.base, '198.51.100.7', { email: 'stall@example.com', password: 'typo-typo' })).status, 401);
    assert.equal((await loginFrom(s.base, '198.51.100.7', { email: 'stall@example.com', password: 'longenough1' })).status, 200);
  } finally {
    await s.close();
  }
});

test('a missing key file with existing data stops startup and no new key is made', async () => {
  const s = await start();
  await client(s.base)('POST', '/api/register', { email: 'nokey@example.com', password: 'longenough1' });
  await s.close();
  const localKey = path.join(s.dataDir, 'secret.key');
  fs.rmSync(localKey);
  assert.throws(() => createApp({ dataDir: s.dataDir, publicDir: ROOT }), (err) => err.message.includes(`encryption key file missing at ${localKey}`));
  assert.equal(fs.existsSync(localKey), false);
  // With KEY_FILE set elsewhere, that path is named and not created either.
  const elsewhere = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-key-')), 'secret.key');
  assert.throws(() => createApp({ dataDir: s.dataDir, publicDir: ROOT, keyFile: elsewhere }), (err) => err.message.includes(`encryption key file missing at ${elsewhere}`));
  assert.equal(fs.existsSync(elsewhere), false);
  assert.equal(fs.existsSync(localKey), false);
});

test('TRUST_PROXY entries must be addresses; addresses match in any spelling', () => {
  const { parseTrustProxy, canonicalIp } = require('../server/server.js');
  assert.equal(parseTrustProxy('1'), true);
  assert.equal(parseTrustProxy('0'), false);
  assert.equal(parseTrustProxy(''), false);
  assert.deepEqual(parseTrustProxy('10.0.0.5, ::FFFF:10.0.0.6'), ['10.0.0.5', '10.0.0.6']);
  for (const bad of ['true', 'yes', '10.0.0.0/8', '10.0.0.5,nope']) {
    assert.throws(() => parseTrustProxy(bad), /TRUST_PROXY/, bad);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-'));
  assert.throws(() => createApp({ dataDir: dir, publicDir: ROOT, trustProxy: ['yes'] }), /TRUST_PROXY/);
  assert.equal(canonicalIp('2001:DB8::1'), canonicalIp('2001:0db8:0:0:0:0:0:1'));
  assert.equal(canonicalIp('::ffff:127.0.0.1'), '127.0.0.1');
  assert.equal(canonicalIp('::1'), canonicalIp('0:0:0:0:0:0:0:1'));
});

test('failure counts that are still in use are not the first to be forgotten', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'], maxTracked: 6 });
  try {
    await client(s.base)('POST', '/api/register', { email: 'lru@example.com', password: 'longenough1' });
    // A: one failure at the owner (3 entries), then B elsewhere (3 more).
    await loginFrom(s.base, '203.0.113.1', { email: 'lru@example.com', password: 'guess-0' });
    await loginFrom(s.base, '203.0.113.2', { email: 'x1@example.com', password: 'guess' });
    // A keeps guessing: its entries are now the most recently used.
    for (let i = 1; i < 6; i++) await loginFrom(s.base, '203.0.113.1', { email: 'lru@example.com', password: `guess-${i}` });
    // C adds 3 entries: B's are dropped, not A's.
    await loginFrom(s.base, '203.0.113.3', { email: 'x2@example.com', password: 'guess' });
    assert.equal((await loginFrom(s.base, '203.0.113.1', { email: 'lru@example.com', password: 'longenough1' })).status, 429);
  } finally {
    await s.close();
  }
});

// ---- CRM connection: business documents pulled from the owner's CRM ----

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 5000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(10);
  }
}

const CRM_HEALTH = {
  moloni: { ok: true, last_sync: '2026-12-09T10:00:00Z', error: null },
  shopify: { ok: false, last_sync: null, error: 'Missing the Payments permission.' },
  documents: 2,
};

// A fake CRM: `pages` maps a `since` value to the page it answers (the first
// call, with no `since`, gets pages['']); `handler` replaces the whole
// behaviour when set. `token` may be one token or a list. Every request is
// recorded.
async function fakeCrm() {
  const http = require('node:http');
  const crm = { requests: [], pages: {}, health: CRM_HEALTH, handler: null, delayMs: 0 };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    crm.requests.push({ path: u.pathname, since: u.searchParams.get('since'), limit: u.searchParams.get('limit'), auth: req.headers.authorization, at: Date.now() });
    if (crm.handler) return crm.handler(req, res, u);
    if (crm.delayMs) await sleep(crm.delayMs);
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (![].concat(crm.token).some((t) => req.headers.authorization === `Bearer ${t}`)) return json(401, { error: 'bad token' });
    if (u.pathname === '/api/finance/health') return json(200, crm.health);
    if (u.pathname === '/api/finance/feed') {
      // T363: no `since` means "everything"; an empty one is a client bug.
      if (u.searchParams.get('since') === '') return json(400, { error: 'empty since' });
      const page = crm.pages[u.searchParams.get('since') ?? ''];
      return page ? json(200, page) : json(200, { cursor: u.searchParams.get('since'), has_more: false, documents: [] });
    }
    return json(404, {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  crm.url = `http://127.0.0.1:${server.address().port}`;
  crm.close = () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
  return crm;
}

// A feed that never ends: page n (cursor "pn") holds `per` new documents
// dated one day after the page before. hangAt: the page that never answers.
function endlessFeed(crm, { status = 'paid', per = 5, hangAt = -1 } = {}) {
  crm.handler = (req, res, u) => {
    const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (u.pathname === '/api/finance/health') return json(200, CRM_HEALTH);
    const since = u.searchParams.get('since');
    const n = since === null ? 0 : Number(since.slice(1));
    if (n === hangAt) return undefined;
    const date = new Date(Date.UTC(2025, 0, 1) + n * 86400000).toISOString().slice(0, 10);
    const documents = Array.from({ length: per }, (_, k) => crmDoc({
      id: `shopify:payout/${n}-${k}`, source: 'shopify', kind: 'payout', date, due_date: null, party: null,
      net: 100, vat: [], total: 100, status, paid_amount: null, url: null,
    }));
    return json(200, { cursor: `p${n + 1}`, has_more: true, documents });
  };
}

const crmDoc = (over = {}) => ({
  id: 'moloni:FT 26/284', source: 'moloni', kind: 'sale_invoice', number: 'FT 26/284',
  date: '2026-11-03', due_date: '2026-12-03', party: { name: 'Cliente Lda', nif: 'PT500000000', country: 'PT' },
  currency: 'EUR', net: 10000, vat: [{ rate: 23, base: 10000, amount: 2300 }], total: 12300,
  status: 'open', paid_amount: 0, paid_at: null, updated_at: '2026-11-03T10:00:00Z', url: 'https://moloni.example/doc/284',
  ...over,
});

const CRM_TOKEN = 'crm-secret-token-0123456789abcdef';
const OWNER = 'owner@example.com';

// The documents file of a user, decrypted: { cursor, documents }, or null.
function financeFileOf(dataDir, email) {
  const file = path.join(dataDir, 'finance', `${require('node:crypto').createHash('sha256').update(email).digest('hex')}.json`);
  if (!fs.existsSync(file)) return null;
  const store = require('../server/secure-store.js');
  const key = Buffer.from(fs.readFileSync(path.join(dataDir, 'secret.key'), 'utf8').trim(), 'base64');
  return { file, raw: fs.readFileSync(file), data: JSON.parse(store.decrypt(key, fs.readFileSync(file), { context: `envelo:finance:${email}`, allowPlain: false })) };
}

// A server on an existing data folder (a restart).
async function startOn(dataDir, options = {}) {
  const server = createApp({ dataDir, publicDir: ROOT, registration: 'open', ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, dataDir, close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }) };
}

// A signed-in Envelo user and a fake CRM with two pages of documents.
async function crmSetup(options = {}) {
  const s = await start(options);
  const crm = await fakeCrm();
  crm.token = CRM_TOKEN;
  crm.pages[''] = { cursor: 'c1', has_more: true, documents: [crmDoc()] };
  crm.pages.c1 = {
    cursor: 'c2', has_more: false, documents: [crmDoc({
      id: 'shopify:payout/7781', source: 'shopify', kind: 'payout', number: '7781', date: '2026-10-28', due_date: null,
      party: null, net: 50000, vat: [], total: 50000, status: 'paid', paid_amount: 50000, paid_at: '2026-10-29', url: null,
    })],
  };
  const call = client(s.base);
  await call('POST', '/api/register', { email: OWNER, password: 'longenough1' });
  const t = { s, crm, call, extra: [] };
  t.connect = (url = crm.url, token = CRM_TOKEN) => call('PUT', '/api/crm', { url, token });
  t.close = async () => { for (const c of t.extra) await c.close(); await crm.close(); await t.s.close(); };
  return t;
}
const feedRequests = (crm) => crm.requests.filter((r) => r.path === '/api/finance/feed');

test('CRM sync pulls every page with the cursor and keeps documents in their own file', async () => {
  const t = await crmSetup();
  try {
    assert.deepEqual((await t.call('GET', '/api/crm')).body, {
      configured: false, url: null, lastSyncAt: null, lastError: null, skipped: 0, lastWarning: null, documentCount: 0,
      health: null, healthAt: null, healthError: null, running: false,
    });
    const put = await t.connect();
    assert.equal(put.status, 200);
    assert.equal(put.body.configured, true);
    assert.equal(put.body.url, `${t.crm.url}/`);
    assert.equal(put.body.skipped, 0);
    assert.equal(put.body.lastWarning, null);

    const sync = await t.call('POST', '/api/crm/sync');
    assert.equal(sync.status, 200);
    assert.equal(sync.body.lastError, null);
    assert.equal(sync.body.documentCount, 2);
    assert.equal(sync.body.running, false);
    assert.ok(sync.body.lastSyncAt);

    const feed = feedRequests(t.crm);
    assert.deepEqual(feed.map((r) => r.since), [null, 'c1']); // no `since` at all on the first call
    assert.ok(feed.every((r) => r.limit === '500' && r.auth === `Bearer ${CRM_TOKEN}`));

    const docs = (await t.call('GET', '/api/finance')).body.documents;
    assert.deepEqual(docs.map((d) => d.id), ['shopify:payout/7781', 'moloni:FT 26/284']); // by date
    assert.deepEqual(docs[1], crmDoc());

    // In DATA_DIR/finance/<sha256(email)>.json, not in db.json or the budget.
    const f = financeFileOf(t.s.dataDir, OWNER);
    assert.equal(f.data.cursor, 'c2');
    assert.deepEqual(Object.keys(f.data.documents).sort(), ['moloni:FT 26/284', 'shopify:payout/7781']);
    const store = require('../server/secure-store.js');
    const key = Buffer.from(fs.readFileSync(path.join(t.s.dataDir, 'secret.key'), 'utf8').trim(), 'base64');
    const plainDb = store.decrypt(key, fs.readFileSync(path.join(t.s.dataDir, 'db.json')), { context: 'envelo:db' }).toString('utf8');
    assert.ok(!plainDb.includes('FT 26/284'));
    await t.call('PUT', '/api/budget', sampleBudget());
    assert.ok(!JSON.stringify((await t.call('GET', '/api/budget')).body).includes('7781'));

    // The next sync starts from the stored cursor.
    await t.call('POST', '/api/crm/sync');
    assert.equal(feedRequests(t.crm).at(-1).since, 'c2');
  } finally {
    await t.close();
  }
});

test('CRM health keeps only the known fields, and its failure is reported apart', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    t.crm.health = {
      moloni: { ok: true, last_sync: '2026-12-09T10:00:00Z', error: null, secret: 'drop me' },
      shopify: { ok: false, last_sync: null, error: 'e'.repeat(500) },
      documents: 2,
      internal: { anything: 'drop me' },
    };
    const sync = await t.call('POST', '/api/crm/sync');
    assert.deepEqual(sync.body.health, {
      moloni: { ok: true, last_sync: '2026-12-09T10:00:00Z', error: null },
      shopify: { ok: false, last_sync: null, error: 'e'.repeat(200) },
      documents: 2,
    });
    assert.ok(sync.body.healthAt);
    assert.equal(sync.body.healthError, null);
    const healthAt = sync.body.healthAt;

    // An answer over 4 KB is refused; the documents still sync.
    t.crm.health = { moloni: { ok: true, last_sync: null, error: 'x'.repeat(5000) } };
    const big = await t.call('POST', '/api/crm/sync');
    assert.equal(big.body.lastError, null);
    assert.match(big.body.healthError, /too large/);
    assert.equal(big.body.healthAt, healthAt);
    assert.equal(big.body.health.moloni.ok, true); // the last good answer is kept
  } finally {
    await t.close();
  }
});

test('CRM sync updates a document by id and keeps a voided one as void', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    t.crm.pages.c2 = {
      cursor: 'c3', has_more: false, documents: [
        crmDoc({ status: 'paid', paid_amount: 12300, paid_at: '2026-12-01', updated_at: '2026-12-01T09:00:00Z' }),
        crmDoc({ id: 'shopify:payout/7781', source: 'shopify', kind: 'payout', date: '2026-10-28', party: null, vat: [], net: 50000, total: 50000, status: 'void' }),
        crmDoc({ id: 'moloni:NC 26/3', kind: 'sale_credit_note', number: 'NC 26/3', url: undefined }),
        crmDoc({ id: 'moloni:NCF 26/9', kind: 'purchase_credit_note', number: 'NCF 26/9' }),
      ],
    };
    const sync = await t.call('POST', '/api/crm/sync');
    assert.equal(sync.body.lastError, null);
    assert.equal(sync.body.documentCount, 4);
    const docs = (await t.call('GET', '/api/finance')).body.documents;
    const inv = docs.find((d) => d.id === 'moloni:FT 26/284');
    assert.equal(inv.status, 'paid');
    assert.equal(inv.paid_amount, 12300);
    assert.equal(docs.find((d) => d.id === 'shopify:payout/7781').status, 'void');
    assert.equal(docs.find((d) => d.id === 'moloni:NC 26/3').kind, 'sale_credit_note');
    assert.equal(docs.find((d) => d.id === 'moloni:NC 26/3').url, null);
    assert.equal(docs.find((d) => d.id === 'moloni:NCF 26/9').kind, 'purchase_credit_note');
  } finally {
    await t.close();
  }
});

test('CRM sync skips a document it cannot read, says which, and goes on past it', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync'); // the cursor is now c2
    const id = 'moloni:FT 26/999';
    const bads = [
      crmDoc({ id, date: '2026-02-30' }),
      crmDoc({ id, due_date: '2026-13-01' }),
      crmDoc({ id, total: 12.5 }),
      crmDoc({ id, total: 1e14 }),
      crmDoc({ id, total: -1 }),
      crmDoc({ id, net: -100 }),
      crmDoc({ id, paid_amount: -5 }),
      crmDoc({ id, vat: [{ rate: 23, base: -100, amount: -23 }] }),
      crmDoc({ id, currency: 'USD' }),
      crmDoc({ id, kind: 'gift' }),
      crmDoc({ id, kind: 'credit_note' }),
      crmDoc({ id, source: 'stripe' }),
      crmDoc({ id, status: 'lost' }),
      crmDoc({ id, vat: [{ rate: 23, base: 'x', amount: 1 }] }),
      crmDoc({ id, vat: null }),
      crmDoc({ id, party: { name: 'x'.repeat(1000) } }),
      crmDoc({ id, url: 'javascript:alert(1)' }),
      crmDoc({ id: 'x'.repeat(121) }),
      crmDoc({ id: '<script>' }),
      crmDoc({ id: '__proto__' }),
      crmDoc({ id: 'moloni:FT 26/9é' }),
      crmDoc({ id, due_date: 'soon' }),
      crmDoc({ id, paid_at: '2026-12-01 25:00:00' }),
      null,
    ];
    let count = (await t.call('GET', '/api/crm')).body.documentCount;
    let k = 2;
    const warnings = [];
    for (const bad of bads) {
      const what = JSON.stringify(bad).slice(0, 80);
      const good = crmDoc({ id: `moloni:FT 26/${300 + k}`, total: 1 });
      t.crm.pages[`c${k}`] = { cursor: `c${k + 1}`, has_more: false, documents: [good, bad] };
      const sync = await t.call('POST', '/api/crm/sync');
      assert.equal(sync.body.lastError, null, what);
      assert.equal(sync.body.skipped, 1, what);
      assert.match(sync.body.lastWarning, /^Skipped 1 document the CRM sent in a form Envelo can't read \(.+: .+\)$/, what);
      if (bad && bad.id === id) assert.ok(sync.body.lastWarning.includes(`(${id}: `), sync.body.lastWarning);
      warnings.push(sync.body.lastWarning);
      // Only the good document of the page was added, and the cursor moved on.
      count += 1;
      assert.equal(sync.body.documentCount, count, what);
      assert.ok((await t.call('GET', '/api/finance')).body.documents.some((d) => d.id === good.id), what);
      k += 1;
      assert.equal(financeFileOf(t.s.dataDir, OWNER).data.cursor, `c${k}`, what);
      // A run with nothing new keeps the warning (the document is still
      // missing); disconnecting and connecting again clears it.
      const quiet = await t.call('POST', '/api/crm/sync');
      assert.equal(quiet.body.lastError, null, what);
      assert.equal(quiet.body.skipped, 1, what);
      assert.equal(quiet.body.lastWarning, sync.body.lastWarning, what);
      await t.call('DELETE', '/api/crm');
      const clean = await t.connect();
      assert.equal(clean.body.skipped, 0, what);
      assert.equal(clean.body.lastWarning, null, what);
      assert.equal(clean.body.documentCount, count, what);
    }
    assert.match(warnings.at(-1), /\(number 2 on the page: not a record\)/);
    // An id with an accented letter is named as it is.
    t.crm.pages[`c${k}`] = { cursor: `c${k + 1}`, has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/400' }), crmDoc({ id: 'moloni:FT 26/9é' })] };
    assert.match((await t.call('POST', '/api/crm/sync')).body.lastWarning, /\(moloni:FT 26\/9é: bad id\)$/);
  } finally {
    await t.close();
  }
});

test('CRM sync counts skipped documents over the whole run and names the first', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync'); // the cursor is now c2
    t.crm.pages.c2 = { cursor: 'c3', has_more: true, documents: [crmDoc({ id: 'moloni:FT 26/9', due_date: '2026-13-01' }), crmDoc({ id: 'moloni:FT 26/301' })] };
    t.crm.pages.c3 = { cursor: 'c4', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/302' }), crmDoc({ id: 'moloni:FT 26/10', total: -1 })] };
    const sync = await t.call('POST', '/api/crm/sync');
    assert.equal(sync.body.lastError, null);
    assert.equal(sync.body.skipped, 2);
    assert.equal(sync.body.lastWarning, "Skipped 2 documents the CRM sent in a form Envelo can't read (first: moloni:FT 26/9: bad due date)");
    assert.equal(sync.body.documentCount, 4);
    assert.equal(financeFileOf(t.s.dataDir, OWNER).data.cursor, 'c4');
    // The status keeps them, and so does saving the same CRM again (the
    // documents are still missing); disconnecting starts clean.
    const status = (await t.call('GET', '/api/crm')).body;
    assert.equal(status.skipped, 2);
    assert.equal(status.lastWarning, sync.body.lastWarning);
    const again = await t.connect();
    assert.equal(again.body.skipped, 2);
    assert.equal(again.body.lastWarning, sync.body.lastWarning);
    t.crm.pages.c4 = { cursor: 'c5', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/11', total: -1 })] };
    assert.equal((await t.call('POST', '/api/crm/sync')).body.skipped, 3);
    const off = await t.call('DELETE', '/api/crm');
    assert.equal(off.body.skipped, 0);
    assert.equal(off.body.lastWarning, null);
  } finally {
    await t.close();
  }
});

// A page of `size` documents of which the first `bad` are not valid.
const mixedPage = (size, bad, from = 500) => Array.from({ length: size }, (_, i) => crmDoc({ id: `moloni:FT 26/${from + i}`, ...(i < bad ? { total: -1 } : {}) }));

test('CRM sync refuses a page of 10 or more documents when more than half are bad, and keeps the old data', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync'); // the cursor is now c2
    const before = (await t.call('GET', '/api/finance')).body.documents;
    for (const [size, bad] of [[12, 7], [10, 6], [500, 251]]) {
      t.crm.pages.c2 = { cursor: 'c3', has_more: false, documents: mixedPage(size, bad) };
      const sync = await t.call('POST', '/api/crm/sync');
      assert.equal(sync.body.lastError, `${bad} of ${size} documents on a page from the CRM are not valid (first: moloni:FT 26/500: bad total); this page was not saved.`);
      assert.equal(sync.body.skipped, 0);
      assert.equal(sync.body.lastWarning, null);
      assert.deepEqual((await t.call('GET', '/api/finance')).body.documents, before);
    }
    // The cursor did not move past the refused page.
    assert.equal(feedRequests(t.crm).at(-1).since, 'c2');
    assert.equal(financeFileOf(t.s.dataDir, OWNER).data.cursor, 'c2');
    // Exactly half is skipped, not refused; the error clears.
    t.crm.pages.c2 = { cursor: 'c3', has_more: false, documents: mixedPage(12, 6) };
    const ok = await t.call('POST', '/api/crm/sync');
    assert.equal(ok.body.lastError, null);
    assert.equal(ok.body.skipped, 6);
    assert.equal(ok.body.documentCount, before.length + 6);
    assert.equal(financeFileOf(t.s.dataDir, OWNER).data.cursor, 'c3');
  } finally {
    await t.close();
  }
});

test('CRM sync skips bad documents on a page of fewer than 10, even all of them, and goes on', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync'); // the cursor is now c2
    const before = (await t.call('GET', '/api/crm')).body.documentCount;
    // An incremental sync whose only changed document is bad.
    t.crm.pages.c2 = { cursor: 'c3', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/9', due_date: '2026-13-01' })] };
    const one = await t.call('POST', '/api/crm/sync');
    assert.equal(one.body.lastError, null);
    assert.equal(one.body.skipped, 1);
    assert.equal(one.body.lastWarning, "Skipped 1 document the CRM sent in a form Envelo can't read (moloni:FT 26/9: bad due date)");
    assert.equal(one.body.documentCount, before);
    assert.equal(financeFileOf(t.s.dataDir, OWNER).data.cursor, 'c3');
    await t.call('POST', '/api/crm/sync');
    assert.equal(feedRequests(t.crm).at(-1).since, 'c3', 'the next run asks after the bad document');
    // Nine bad out of nine: still below the size where a page is refused
    // (counted with the one before, which is still missing).
    t.crm.pages.c3 = { cursor: 'c4', has_more: false, documents: mixedPage(9, 9) };
    const nine = await t.call('POST', '/api/crm/sync');
    assert.equal(nine.body.lastError, null);
    assert.equal(nine.body.skipped, 10);
    assert.equal(financeFileOf(t.s.dataDir, OWNER).data.cursor, 'c4');
  } finally {
    await t.close();
  }
});

test('the skipped warning stays through failed, partial and empty runs until the documents arrive valid', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync'); // the cursor is now c2
    t.crm.pages.c2 = { cursor: 'c3', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/301' }), crmDoc({ id: 'moloni:FT 26/9', due_date: '2026-13-01' })] };
    const first = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(first.lastWarning, "Skipped 1 document the CRM sent in a form Envelo can't read (moloni:FT 26/9: bad due date)");
    // A later run with more bad documents adds to the count; the first stays named.
    t.crm.pages.c3 = { cursor: 'c4', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/10', total: -1 })] };
    const more = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(more.skipped, 2);
    assert.equal(more.lastWarning, "Skipped 2 documents the CRM sent in a form Envelo can't read (first: moloni:FT 26/9: bad due date)");
    // A clean run that stops before the end (an error part way): kept.
    t.crm.pages.c4 = { cursor: 'c5', has_more: true, documents: [crmDoc({ id: 'moloni:FT 26/302' })] };
    t.crm.pages.c5 = { cursor: 'c6', has_more: true, documents: 'not a list' };
    const broken = (await t.call('POST', '/api/crm/sync')).body;
    assert.match(broken.lastError, /not a page of documents/);
    assert.equal(broken.skipped, 2);
    assert.equal(broken.lastWarning, more.lastWarning);
    // A clean run that stops at the 50-page limit, with more to come: kept.
    endlessFeed(t.crm, { per: 2 });
    const asked = feedRequests(t.crm).length;
    const partial = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(partial.lastError, null);
    assert.equal(feedRequests(t.crm).length - asked, 50);
    assert.equal(partial.skipped, 2);
    assert.equal(partial.lastWarning, more.lastWarning);
    assert.equal((await t.call('GET', '/api/crm')).body.lastWarning, more.lastWarning);
    // A clean run to the end of the feed with nothing new: still kept.
    t.crm.handler = null;
    const quiet = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(quiet.lastError, null);
    assert.equal(quiet.skipped, 2);
    assert.equal(quiet.lastWarning, more.lastWarning);
    // Both arrive valid: cleared.
    const cursor = financeFileOf(t.s.dataDir, OWNER).data.cursor;
    t.crm.pages[cursor] = { cursor: `${cursor}-next`, has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/9' }), crmDoc({ id: 'moloni:FT 26/10' })] };
    const full = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(full.lastError, null);
    assert.equal(full.skipped, 0);
    assert.equal(full.lastWarning, null);
  } finally {
    await t.close();
  }
});

test('CRM sync reads empty optional fields as missing', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    const blank = crmDoc({ id: 'moloni:FT 26/301', due_date: '', paid_at: '', url: '', party: { name: 'Cliente Lda', nif: '', country: '' } });
    t.crm.pages.c2 = { cursor: 'c3', has_more: false, documents: [blank] };
    const sync = await t.call('POST', '/api/crm/sync');
    assert.equal(sync.body.lastError, null);
    assert.equal(sync.body.skipped, 0);
    assert.equal(sync.body.lastWarning, null);
    const doc = (await t.call('GET', '/api/finance')).body.documents.find((d) => d.id === 'moloni:FT 26/301');
    assert.equal(doc.due_date, null);
    assert.equal(doc.paid_at, null);
    assert.equal(doc.url, null);
    assert.deepEqual(doc.party, { name: 'Cliente Lda', nif: null, country: null });
  } finally {
    await t.close();
  }
});

test('CRM times may use a space instead of T, with or without a zone (none is UTC)', async () => {
  const { crmStamp } = require('../server/server.js');
  const good = {
    '2026-12-09': '2026-12-09',
    '2026-12-09 10:00:00': '2026-12-09T10:00:00Z',
    '2026-12-09T10:00:00': '2026-12-09T10:00:00Z',
    '2026-12-09 10:00': '2026-12-09T10:00:00Z',
    '2026-12-09T10:00:00Z': '2026-12-09T10:00:00Z',
    '2026-12-09T10:00:00.000Z': '2026-12-09T10:00:00.000Z',
    '2026-12-09 10:00:00+01:00': '2026-12-09T10:00:00+01:00',
    '2026-12-09T10:00+0100': '2026-12-09T10:00:00+01:00',
    '2026-12-09 10:00:00.123456+00': '2026-12-09T10:00:00.123+00:00',
    '2026-12-09 23:59:59-03:30': '2026-12-09T23:59:59-03:30',
  };
  for (const [given, want] of Object.entries(good)) {
    assert.equal(crmStamp(given), want, given);
    assert.ok(!Number.isNaN(Date.parse(want)), want);
  }
  assert.equal(Date.parse(crmStamp('2026-12-09 10:00:00')), Date.UTC(2026, 11, 9, 10));
  for (const bad of ['', 'yesterday', '2026-12-09 25:00:00', '2026-12-09 10:60:00', '2026-12-09 10:00:61', '2026-12-09  10:00:00',
    '2026-12-09x10:00', '2026-02-30 10:00:00', '2026-12-09 10:00:00 UTC', '2026-12-09 10:00:00+25:00', '1899-12-31', '2200-01-01', 20261209, null]) {
    assert.equal(crmStamp(bad), null, String(bad));
  }

  // In documents and in the health check.
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    t.crm.pages.c2 = { cursor: 'c3', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/301', status: 'paid', paid_at: '2026-12-01 09:30:00', updated_at: '2026-12-01 09:30:00+01:00' })] };
    t.crm.health = { ...CRM_HEALTH, moloni: { ok: true, last_sync: '2026-12-09 10:00:00', error: null } };
    const sync = await t.call('POST', '/api/crm/sync');
    assert.equal(sync.body.skipped, 0, sync.body.lastWarning);
    assert.equal(sync.body.health.moloni.last_sync, '2026-12-09T10:00:00Z');
    const doc = (await t.call('GET', '/api/finance')).body.documents.find((d) => d.id === 'moloni:FT 26/301');
    assert.equal(doc.paid_at, '2026-12-01T09:30:00Z');
    assert.equal(doc.updated_at, '2026-12-01T09:30:00+01:00');
  } finally {
    await t.close();
  }
});

test('CRM sync gives up on a CRM that does not answer, answers too much, or redirects', async () => {
  const t = await crmSetup({ crmTimeoutMs: 300 });
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    t.crm.handler = () => { /* never answers */ };
    const started = Date.now();
    const sync = await t.call('POST', '/api/crm/sync');
    assert.ok(Date.now() - started < 5000);
    assert.match(sync.body.lastError, /did not answer/);
    assert.equal(sync.body.documentCount, 2);

    t.crm.handler = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(`{"cursor":"c9","has_more":false,"documents":[],"pad":"${'x'.repeat(11 * 1024 * 1024)}"}`);
    };
    const big = await t.call('POST', '/api/crm/sync');
    assert.match(big.body.lastError, /too large/);

    // A redirect is not followed: the token would go wherever it points.
    const elsewhere = await fakeCrm();
    t.extra.push(elsewhere);
    elsewhere.token = CRM_TOKEN;
    t.crm.handler = (req, res) => { res.writeHead(302, { Location: `${elsewhere.url}/api/finance/feed` }); res.end(); };
    const moved = await t.call('POST', '/api/crm/sync');
    assert.match(moved.body.lastError, /redirect/);
    assert.equal(elsewhere.requests.length, 0);
    assert.equal((await t.call('GET', '/api/finance')).body.documents.length, 2);
  } finally {
    await t.close();
  }
});

test('a CRM that refuses the token sets lastError, and the token never leaks', async () => {
  const t = await crmSetup();
  const logged = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...args) => { logged.push(args.map(String).join(' ')); };
  const seen = [];
  const call = async (...args) => {
    const r = await t.call(...args);
    seen.push(JSON.stringify(r.body), JSON.stringify([...r.headers]));
    return r;
  };
  try {
    await call('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN });
    await call('POST', '/api/crm/sync');
    t.crm.token = 'rotated';
    const sync = await call('POST', '/api/crm/sync');
    assert.match(sync.body.lastError, /401/);
    assert.equal(sync.body.documentCount, 2);
    await call('GET', '/api/crm');
    await call('GET', '/api/finance');
    await call('GET', '/api/budget');
    for (const text of seen) assert.ok(!text.includes(CRM_TOKEN), text);
    assert.ok(logged.length > 0);
    for (const text of logged) assert.ok(!text.includes(CRM_TOKEN), text);
    // Not in the data file, nor in the data once decrypted: the token has its
    // own encryption, bound to the user. Not in the documents file either.
    const raw = fs.readFileSync(path.join(t.s.dataDir, 'db.json'));
    assert.ok(!raw.includes(CRM_TOKEN));
    const store = require('../server/secure-store.js');
    const key = Buffer.from(fs.readFileSync(path.join(t.s.dataDir, 'secret.key'), 'utf8').trim(), 'base64');
    assert.ok(!store.decrypt(key, raw, { context: 'envelo:db' }).toString('utf8').includes(CRM_TOKEN));
    const f = financeFileOf(t.s.dataDir, OWNER);
    assert.ok(!f.raw.includes(CRM_TOKEN));
    assert.ok(!JSON.stringify(f.data).includes(CRM_TOKEN));
  } finally {
    Object.assign(console, orig);
    await t.close();
  }
});

test('sealed text opens only as ENV2 with its own context', () => {
  const store = require('../server/secure-store.js');
  const key = require('node:crypto').randomBytes(32);
  const sealed = store.sealText(key, 'tok', 'envelo:crm:a@example.com');
  assert.equal(store.openText(key, sealed, 'envelo:crm:a@example.com'), 'tok');
  assert.throws(() => store.openText(key, sealed, 'envelo:crm:b@example.com'));
  assert.throws(() => store.openText(key, store.encrypt(key, Buffer.from('tok')).toString('base64'), 'envelo:crm:a@example.com'), /ENV2/);
  assert.throws(() => store.openText(key, Buffer.from('plain token that is long enough to look encrypted').toString('base64'), 'x'), /ENV2/);
});

test('documents and CRM settings belong to one user only', async () => {
  // A second account connects the same CRM on 127.0.0.1: allowed for everyone here (CO-12).
  const t = await crmSetup({ crmLocalNetwork: 'everyone' });
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    const other = client(t.s.base);
    assert.equal((await other('GET', '/api/finance')).status, 401);
    assert.equal((await other('GET', '/api/crm')).status, 401);
    await other('POST', '/api/register', { email: 'other@example.com', password: 'longenough1' });
    assert.deepEqual((await other('GET', '/api/finance')).body.documents, []);
    assert.equal((await other('GET', '/api/crm')).body.configured, false);
    assert.equal((await other('POST', '/api/crm/sync')).status, 400);
    await other('DELETE', '/api/crm?purge=1');
    assert.equal((await t.call('GET', '/api/finance')).body.documents.length, 2);
    // Deleting an account deletes its documents file.
    await other('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN });
    await other('POST', '/api/crm/sync');
    assert.ok(financeFileOf(t.s.dataDir, 'other@example.com'));
    assert.equal((await other('POST', '/api/account/delete', { password: 'longenough1' })).status, 200);
    assert.equal(financeFileOf(t.s.dataDir, 'other@example.com'), null);
    assert.ok(financeFileOf(t.s.dataDir, OWNER));
  } finally {
    await t.close();
  }
});

test('CRM settings are validated; disconnecting keeps documents unless purged', async () => {
  const t = await crmSetup();
  try {
    const bad = [
      { url: 'ftp://192.168.1.65', token: 'x' },
      { url: 'http://user:pw@192.168.1.65:8080', token: 'x' },
      { url: 'http://192.168.1.65:8080/crm', token: 'x' },
      { url: 'http://192.168.1.65:8080/?a=1', token: 'x' },
      { url: 'not a url', token: 'x' },
      { url: t.crm.url, token: '' },
      { url: t.crm.url, token: 'x'.repeat(513) },
      { url: t.crm.url },
    ];
    for (const body of bad) assert.equal((await t.call('PUT', '/api/crm', body)).status, 400, JSON.stringify(body).slice(0, 80));
    const ok = await t.call('PUT', '/api/crm', { url: 'HTTP://192.168.1.65:8080', token: 'x'.repeat(512) });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.url, 'http://192.168.1.65:8080/');
    await t.connect();
    await t.call('POST', '/api/crm/sync');

    const del = await t.call('DELETE', '/api/crm');
    assert.equal(del.status, 200);
    assert.equal(del.body.configured, false);
    assert.equal(del.body.documentCount, 2);
    assert.equal((await t.call('GET', '/api/finance')).body.documents.length, 2);
    assert.equal((await t.call('POST', '/api/crm/sync')).status, 400);

    const purge = await t.call('DELETE', '/api/crm?purge=1');
    assert.equal(purge.body.documentCount, 0);
    assert.deepEqual((await t.call('GET', '/api/finance')).body.documents, []);
    assert.equal(financeFileOf(t.s.dataDir, OWNER), null);
  } finally {
    await t.close();
  }
});

test('CRM routes that change something refuse other sites', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    const evil = (method, url, body) => fetch(t.s.base + url, {
      method,
      headers: { Cookie: t.call.cookie(), 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal((await evil('PUT', '/api/crm', { url: 'http://10.0.0.1', token: 'stolen' })).status, 403);
    assert.equal((await evil('DELETE', '/api/crm?purge=1')).status, 403);
    const before = t.crm.requests.length;
    assert.equal((await evil('POST', '/api/crm/sync')).status, 403);
    assert.equal(t.crm.requests.length, before);
    const crm = (await t.call('GET', '/api/crm')).body;
    assert.equal(crm.url, `${t.crm.url}/`);
    assert.equal(crm.documentCount, 2);
  } finally {
    await t.close();
  }
});

test('only one CRM sync runs per user at a time; a long one answers 202 and runs on', async () => {
  const t = await crmSetup({ crmSyncWaitMs: 150 });
  try {
    await t.connect();
    t.crm.delayMs = 100;
    const [a, b] = await Promise.all([t.call('POST', '/api/crm/sync'), t.call('POST', '/api/crm/sync')]);
    assert.equal(a.status, 202);
    assert.equal(a.body.running, true);
    assert.equal(b.status, 202);
    assert.equal((await t.call('GET', '/api/crm')).body.running, true);
    let done;
    for (let i = 0; i < 100 && (!done || done.running); i++) {
      await sleep(20);
      done = (await t.call('GET', '/api/crm')).body;
    }
    assert.equal(done.running, false);
    assert.equal(done.documentCount, 2);
    assert.deepEqual(feedRequests(t.crm).map((r) => r.since), [null, 'c1']);
  } finally {
    await t.close();
  }
});

test('disconnecting stops a running sync: no more requests with the old token, nothing stored', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    t.crm.delayMs = 300;
    const pending = t.call('POST', '/api/crm/sync');
    await waitFor(() => feedRequests(t.crm).length === 1);
    const del = await t.call('DELETE', '/api/crm');
    assert.equal(del.status, 200);
    assert.equal(del.body.running, false); // the stopped run no longer counts
    const count = t.crm.requests.length;
    const result = await pending;
    assert.equal(result.status, 409);
    assert.equal(result.body.error, 'The connection changed during the sync. Press Sync now again.');
    await sleep(500);
    assert.equal(t.crm.requests.length, count);
    assert.deepEqual((await t.call('GET', '/api/finance')).body.documents, []);
    assert.equal(financeFileOf(t.s.dataDir, OWNER), null);
    const status = (await t.call('GET', '/api/crm')).body;
    assert.equal(status.lastSyncAt, null);
    assert.equal(status.lastError, null);
  } finally {
    await t.close();
  }
});

test('reconnecting to another CRM stops the old sync, and Sync now reaches the new one', async () => {
  const t = await crmSetup();
  try {
    const second = await fakeCrm();
    t.extra.push(second);
    second.token = 'second-token';
    second.pages[''] = { cursor: 's1', has_more: false, documents: [crmDoc({ id: 'moloni:FT 27/1', number: 'FT 27/1' })] };
    await t.connect();
    t.crm.delayMs = 300;
    const pending = t.call('POST', '/api/crm/sync');
    await waitFor(() => feedRequests(t.crm).length === 1);
    const put = await t.connect(second.url, 'second-token');
    assert.equal(put.status, 200);
    assert.equal(put.body.running, false);
    const count = t.crm.requests.length;
    const sync = await t.call('POST', '/api/crm/sync');
    assert.equal(sync.body.lastError, null);
    assert.deepEqual((await t.call('GET', '/api/finance')).body.documents.map((d) => d.id), ['moloni:FT 27/1']);
    assert.deepEqual(feedRequests(second).map((r) => r.since), [null]);
    assert.equal((await pending).status, 409);
    await sleep(400);
    assert.equal(t.crm.requests.length, count);
    assert.deepEqual((await t.call('GET', '/api/finance')).body.documents.map((d) => d.id), ['moloni:FT 27/1']);
  } finally {
    await t.close();
  }
});

test('a feed that never ends stops at 50 pages, keeps its cursor, and the document cap holds', async () => {
  const t = await crmSetup({ financeMaxDocs: 120 });
  try {
    endlessFeed(t.crm, { status: 'paid', per: 5 });
    await t.connect();
    const first = await t.call('POST', '/api/crm/sync');
    assert.equal(first.body.lastError, null);
    assert.equal(feedRequests(t.crm).length, 50);
    assert.equal(feedRequests(t.crm).at(-1).since, 'p49');
    // 250 documents came, the oldest paid ones were dropped down to the cap.
    assert.equal(first.body.documentCount, 120);
    const docs = (await t.call('GET', '/api/finance')).body.documents;
    assert.equal(docs[0].id, 'shopify:payout/26-0');
    assert.equal(docs.at(-1).id, 'shopify:payout/49-4');
    assert.equal(financeFileOf(t.s.dataDir, OWNER).data.cursor, 'p50');

    // The next run continues from the saved cursor.
    const second = await t.call('POST', '/api/crm/sync');
    assert.equal(feedRequests(t.crm)[50].since, 'p50');
    assert.equal(feedRequests(t.crm).length, 100);
    assert.equal(second.body.documentCount, 120);

    // So does a run after a restart.
    await t.s.close();
    t.s = await startOn(t.s.dataDir, { financeMaxDocs: 120 });
    const again = client(t.s.base);
    await again('POST', '/api/login', { email: OWNER, password: 'longenough1' });
    assert.equal((await again('GET', '/api/crm')).body.documentCount, 120);
    await again('POST', '/api/crm/sync');
    assert.equal(feedRequests(t.crm)[100].since, 'p100');
  } finally {
    await t.close();
  }
});

test('progress is saved every 10 pages, so a failure part way keeps the pages before it', async () => {
  const t = await crmSetup({ crmTimeoutMs: 1500 });
  try {
    endlessFeed(t.crm, { per: 2, hangAt: 15 });
    await t.connect();
    const pending = t.call('POST', '/api/crm/sync');
    await waitFor(() => feedRequests(t.crm).some((r) => r.since === 'p15'));
    const mid = financeFileOf(t.s.dataDir, OWNER).data;
    assert.equal(mid.cursor, 'p10');
    assert.equal(Object.keys(mid.documents).length, 20);
    const sync = await pending;
    assert.match(sync.body.lastError, /did not answer/);
    assert.equal(sync.body.documentCount, 30);
    assert.equal(financeFileOf(t.s.dataDir, OWNER).data.cursor, 'p15');
  } finally {
    await t.close();
  }
});

test('over the cap, paid and void documents go first; open ones are never dropped', async () => {
  const t = await crmSetup({ financeMaxDocs: 8 });
  try {
    const docs = (from, status, day) => Array.from({ length: 5 }, (_, k) => crmDoc({ id: `moloni:FT ${from + k}`, status, date: `2026-0${day}-1${k}` }));
    t.crm.pages[''] = { cursor: 'c1', has_more: true, documents: docs(1, 'open', 1) };
    t.crm.pages.c1 = { cursor: 'c2', has_more: true, documents: docs(10, 'paid', 2) };
    t.crm.pages.c2 = { cursor: 'c3', has_more: false, documents: docs(20, 'partial', 3) };
    await t.connect();
    const sync = await t.call('POST', '/api/crm/sync');
    assert.equal(sync.body.lastError, 'The CRM sent more documents than Envelo keeps (limit 8).');
    assert.equal(sync.body.documentCount, 8);
    const ids = (await t.call('GET', '/api/finance')).body.documents.map((d) => d.id);
    // All open ones, and the newest paid ones.
    assert.deepEqual(ids, ['moloni:FT 1', 'moloni:FT 2', 'moloni:FT 3', 'moloni:FT 4', 'moloni:FT 5', 'moloni:FT 12', 'moloni:FT 13', 'moloni:FT 14']);
    assert.equal(financeFileOf(t.s.dataDir, OWNER).data.cursor, 'c2');
  } finally {
    await t.close();
  }
  const small = await crmSetup({ financeMaxBytes: 300 });
  try {
    await small.connect();
    const sync = await small.call('POST', '/api/crm/sync');
    assert.match(sync.body.lastError, /more documents than Envelo keeps/);
    assert.equal(sync.body.documentCount, 0);
  } finally {
    await small.close();
  }
});

test('a missing or unreadable documents file is pulled again from the start', async () => {
  const t = await crmSetup();
  const logged = [];
  const orig = console.warn;
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    const { file } = financeFileOf(t.s.dataDir, OWNER);
    for (const damage of [() => fs.writeFileSync(file, 'not encrypted at all, just some text'), () => fs.rmSync(file)]) {
      await t.s.close();
      damage();
      console.warn = (...args) => logged.push(args.join(' '));
      t.s = await startOn(t.s.dataDir);
      const again = client(t.s.base);
      await again('POST', '/api/login', { email: OWNER, password: 'longenough1' });
      assert.equal((await again('GET', '/api/crm')).body.documentCount, 0);
      console.warn = orig;
      const before = feedRequests(t.crm).length;
      const sync = await again('POST', '/api/crm/sync');
      assert.equal(sync.body.documentCount, 2);
      assert.equal(feedRequests(t.crm)[before].since, null);
    }
    assert.equal(logged.filter((l) => /pulled from the CRM again/.test(l)).length, 2);
  } finally {
    console.warn = orig;
    await t.close();
  }
});

test('the scheduled sync skips users that no longer exist', async () => {
  const t = await crmSetup({ crmLocalNetwork: 'everyone' }); // the ghost's CRM is on 127.0.0.1 (CO-12)
  try {
    t.crm.token = [CRM_TOKEN, 'ghost-token'];
    await t.connect();
    const ghost = client(t.s.base);
    await ghost('POST', '/api/register', { email: 'ghost@example.com', password: 'longenough1' });
    await ghost('PUT', '/api/crm', { url: t.crm.url, token: 'ghost-token' });
    await t.s.close();
    // The account is gone but its connection was left behind (an old backup).
    const store = require('../server/secure-store.js');
    const key = Buffer.from(fs.readFileSync(path.join(t.s.dataDir, 'secret.key'), 'utf8').trim(), 'base64');
    const dbFile = path.join(t.s.dataDir, 'db.json');
    const db = JSON.parse(store.decrypt(key, fs.readFileSync(dbFile), { context: 'envelo:db' }));
    delete db.users['ghost@example.com'];
    assert.ok(db.finance['ghost@example.com'].crm);
    fs.writeFileSync(dbFile, store.encrypt(key, Buffer.from(JSON.stringify(db)), 'envelo:db'));

    t.s = await startOn(t.s.dataDir, { crmFirstSyncMs: 20, crmSyncEveryMs: 100 });
    await waitFor(() => feedRequests(t.crm).filter((r) => r.since === 'c2').length >= 1);
    assert.ok(t.crm.requests.length > 0);
    assert.ok(t.crm.requests.every((r) => r.auth === `Bearer ${CRM_TOKEN}`));
  } finally {
    await t.close();
  }
});

// The documents file cannot be removed (here: a folder stands in its place,
// which stops root too).
function jamFinanceFile(dataDir, email) {
  const file = path.join(dataDir, 'finance', `${require('node:crypto').createHash('sha256').update(email).digest('hex')}.json`);
  fs.rmSync(file, { force: true });
  fs.mkdirSync(file);
  fs.writeFileSync(path.join(file, 'keep'), 'x');
  return file;
}

test('deleting an account finishes even when the documents file cannot be removed', async () => {
  const t = await crmSetup();
  const orig = { warn: console.warn, error: console.error };
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    await t.call('PUT', '/api/budget', sampleBudget());
    assert.equal((await t.call('POST', '/api/shares', { member: 'member@example.com', envelopeIds: ['e1'] })).status, 200);
    const up = await fetch(`${t.s.base}/api/receipts`, { method: 'POST', headers: { Cookie: t.call.cookie(), 'Content-Type': 'image/png' }, body: Buffer.from('fake png bytes') });
    assert.equal(up.status, 201);
    const receipts = path.join(t.s.dataDir, 'receipts', require('node:crypto').createHash('sha256').update(OWNER).digest('hex').slice(0, 32));
    assert.ok(fs.existsSync(receipts));
    const jammed = jamFinanceFile(t.s.dataDir, OWNER);
    const cookie = t.call.cookie();

    console.warn = () => {};
    console.error = () => {};
    const del = await t.call('POST', '/api/account/delete', { password: 'longenough1' });
    assert.equal(del.status, 200);
    Object.assign(console, orig);
    // Everything else went: sessions, shares, receipts, and on disk too.
    assert.equal((await fetch(`${t.s.base}/api/me`, { headers: { Cookie: cookie } })).status, 401);
    assert.ok(!fs.existsSync(receipts));
    const store = require('../server/secure-store.js');
    const key = Buffer.from(fs.readFileSync(path.join(t.s.dataDir, 'secret.key'), 'utf8').trim(), 'base64');
    const db = JSON.parse(store.decrypt(key, fs.readFileSync(path.join(t.s.dataDir, 'db.json')), { context: 'envelo:db' }));
    assert.equal(db.users[OWNER], undefined);
    assert.equal(db.finance[OWNER], undefined);
    assert.deepEqual(db.shares, []);
    assert.ok(Object.values(db.sessions).every((x) => x.email !== OWNER));
    assert.ok(fs.existsSync(jammed));
  } finally {
    Object.assign(console, orig);
    await t.close();
  }
});

test('purging documents that cannot be removed changes nothing and says so', async () => {
  const t = await crmSetup();
  const orig = console.error;
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    jamFinanceFile(t.s.dataDir, OWNER);
    console.error = () => {};
    const purge = await t.call('DELETE', '/api/crm?purge=1');
    console.error = orig;
    assert.equal(purge.status, 503);
    const status = (await t.call('GET', '/api/crm')).body;
    assert.equal(status.configured, true);
    assert.equal(status.url, `${t.crm.url}/`);
    assert.equal(status.documentCount, 2);
    const store = require('../server/secure-store.js');
    const key = Buffer.from(fs.readFileSync(path.join(t.s.dataDir, 'secret.key'), 'utf8').trim(), 'base64');
    const db = JSON.parse(store.decrypt(key, fs.readFileSync(path.join(t.s.dataDir, 'db.json')), { context: 'envelo:db' }));
    assert.ok(db.finance[OWNER].crm);
  } finally {
    console.error = orig;
    await t.close();
  }
});

test('a documents file left by a deleted account is never shown to a new account with that email', async () => {
  const t = await crmSetup({ crmLocalNetwork: 'everyone' }); // the new account is not the owner, and its CRM is on 127.0.0.1 (CO-12)
  const orig = console.warn;
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    const { file } = financeFileOf(t.s.dataDir, OWNER);
    const kept = fs.readFileSync(file);
    assert.equal((await t.call('POST', '/api/account/delete', { password: 'longenough1' })).status, 200);
    // Say the file could not be removed: it is back after the deletion...
    fs.writeFileSync(file, kept);
    console.warn = () => {};
    const again = client(t.s.base);
    await again('POST', '/api/register', { email: OWNER, password: 'longenough1' });
    // ...and signing up with that email tries once more to remove it.
    assert.ok(!fs.existsSync(file));
    // Even if it still stays, it is not this account's.
    fs.writeFileSync(file, kept);
    assert.deepEqual((await again('GET', '/api/finance')).body.documents, []);
    assert.equal((await again('GET', '/api/crm')).body.documentCount, 0);
    await again('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN });
    assert.deepEqual((await again('GET', '/api/finance')).body.documents, []);
    const before = feedRequests(t.crm).length;
    const sync = await again('POST', '/api/crm/sync');
    assert.equal(feedRequests(t.crm)[before].since, null); // the old cursor is not used
    assert.equal(sync.body.documentCount, 2);
  } finally {
    console.warn = orig;
    await t.close();
  }
});

test('a documents file without an owner stamp counts as missing', async () => {
  const t = await crmSetup();
  const orig = console.warn;
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    const { file, data } = financeFileOf(t.s.dataDir, OWNER);
    assert.ok(data.owner);
    await t.s.close();
    // As saved before files were stamped.
    const store = require('../server/secure-store.js');
    const key = Buffer.from(fs.readFileSync(path.join(t.s.dataDir, 'secret.key'), 'utf8').trim(), 'base64');
    const old = { url: data.url, cursor: data.cursor, documents: data.documents };
    fs.writeFileSync(file, store.encrypt(key, Buffer.from(JSON.stringify(old)), `envelo:finance:${OWNER}`));
    const logged = [];
    console.warn = (...args) => logged.push(args.join(' '));
    t.s = await startOn(t.s.dataDir);
    const again = client(t.s.base);
    await again('POST', '/api/login', { email: OWNER, password: 'longenough1' });
    assert.equal((await again('GET', '/api/crm')).body.documentCount, 0);
    console.warn = orig;
    assert.ok(logged.some((l) => /pulled from the CRM again/.test(l)));
    const before = feedRequests(t.crm).length;
    await again('POST', '/api/crm/sync');
    assert.equal(feedRequests(t.crm)[before].since, null);
    assert.equal(financeFileOf(t.s.dataDir, OWNER).data.owner, data.owner); // overwritten, stamped
  } finally {
    console.warn = orig;
    await t.close();
  }
});

// ---- 0.4.1: invites are one-time links ------------------------------------

// The token from an invite answer ({ path: '/?invite=<token>', ... }).
function inviteToken(answer) {
  const m = /^\/\?invite=([A-Za-z0-9_-]{43})$/.exec(answer && answer.path);
  assert.ok(m, `no invite link in ${JSON.stringify(answer)}`);
  return m[1];
}

test('an invite is a one-time link for one email: forged, expired, reused or someone else\'s link gets 403', async () => {
  const s = await start({ registration: 'invite' });
  const realNow = Date.now;
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    const inv = await owner('POST', '/api/invites', { email: 'friend@example.com' });
    assert.equal(inv.status, 200);
    const token = inviteToken(inv.body);
    const days = (Date.parse(inv.body.expiresAt) - Date.now()) / 864e5;
    assert.ok(days > 13.9 && days <= 14, `expires in ${days} days`);
    const reg = (email, invite) => client(s.base)('POST', '/api/register', { email, password: 'longenough1', ...(invite === undefined ? {} : { invite }) });
    // The email alone is not enough any more.
    assert.equal((await reg('friend@example.com')).status, 403);
    // A made-up link, or a cut one.
    assert.equal((await reg('friend@example.com', 'A'.repeat(43))).status, 403);
    assert.equal((await reg('friend@example.com', token.slice(0, 20))).status, 403);
    // Someone else with the link: it is bound to the invited email.
    const other = await reg('other@example.com', token);
    assert.equal(other.status, 403);
    assert.match(other.body.error, /different email/);
    // Only the hash is kept on the server: not the token, even in the data once decrypted.
    const store = require('../server/secure-store.js');
    const key = Buffer.from(fs.readFileSync(path.join(s.dataDir, 'secret.key'), 'utf8').trim(), 'base64');
    const plainDb = store.decrypt(key, fs.readFileSync(path.join(s.dataDir, 'db.json')), { context: 'envelo:db' }).toString('utf8');
    assert.ok(!plainDb.includes(token), 'the raw invite token is in the decrypted data');
    const hash = require('node:crypto').createHash('sha256').update(token).digest('hex');
    assert.ok(plainDb.includes(hash), 'the invite token\'s sha256 is not in the decrypted data');
    assert.ok(JSON.parse(plainDb).invites.some((i) => i.hash === hash && i.email === 'friend@example.com'));
    // The invited person, with the link.
    assert.equal((await reg('Friend@Example.com', token)).status, 201);
    // Used once: it is gone.
    const again = await reg('friend2@example.com', token);
    assert.equal(again.status, 403);
    assert.match(again.body.error, /expired or was already used/);
    // After 14 days it no longer works.
    const late = inviteToken((await owner('POST', '/api/invites', { email: 'late@example.com' })).body);
    Date.now = () => realNow() + 14 * 864e5 + 60000;
    assert.equal((await reg('late@example.com', late)).status, 403);
    const listed = (await owner('GET', '/api/invites')).body.items.find((i) => i.email === 'late@example.com');
    assert.equal(listed.status, 'expired');
    Date.now = realNow;
    // A new link for the same email replaces the old one.
    const first = inviteToken((await owner('POST', '/api/invites', { email: 'twice@example.com' })).body);
    const second = inviteToken((await owner('POST', '/api/invites', { email: 'twice@example.com' })).body);
    assert.equal((await reg('twice@example.com', first)).status, 403);
    assert.equal((await reg('twice@example.com', second)).status, 201);
    // A bad escape in the address is a bad request, not a server error.
    assert.equal((await owner('DELETE', '/api/invites/%E0%A4%A')).status, 400);
  } finally {
    Date.now = realNow;
    await s.close();
  }
});

test('registering an invited email without the link does not get what was shared; the link attaches it', async () => {
  const s = await start(); // open sign-up: anyone can register any email
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sampleBudget());
    const made = await owner('POST', '/api/shares', { member: 'partner@example.com', role: 'edit', envelopeIds: ['e1'] });
    assert.equal(made.status, 200);
    assert.equal(made.body.share.pending, true);
    const token = inviteToken(made.body.invite);
    const id = made.body.share.id;
    const out = (await owner('GET', '/api/shares')).body.outgoing[0];
    assert.equal(out.pending, true);
    assert.equal(out.invite.status, 'waiting');

    // Whoever registers the address first gets an account, but not the share.
    const squatter = client(s.base);
    assert.equal((await squatter('POST', '/api/register', { email: 'partner@example.com', password: 'longenough1' })).status, 201);
    assert.deepEqual((await squatter('GET', '/api/shares')).body.incoming, []);
    assert.equal((await squatter('GET', `/api/shared/${id}`)).status, 404);
    const spend = { date: '2026-10-05', payee: 'Outsider', amount: 99999, envelopeId: 'e1', accountId: 'a1' };
    assert.equal((await squatter('POST', `/api/shared/${id}/transactions`, spend)).status, 404);
    assert.equal((await squatter('POST', `/api/shared/${id}/money`, { ...spend, payee: undefined })).status, 404);
    assert.equal((await squatter('DELETE', `/api/shares/${id}`)).status, 404);
    // Still waiting, for the owner.
    assert.equal((await owner('GET', '/api/shares')).body.outgoing[0].pending, true);

    // A signed-in account with another email cannot use the link...
    const stranger = client(s.base);
    await stranger('POST', '/api/register', { email: 'stranger@example.com', password: 'longenough1' });
    const wrong = await stranger('POST', '/api/invites/accept', { invite: token });
    assert.equal(wrong.status, 403);
    assert.deepEqual((await stranger('GET', '/api/shares')).body.incoming, []);
    assert.equal((await stranger('POST', '/api/invites/accept', { invite: 'B'.repeat(43) })).status, 403);
    // ...and trying does not use it up. Signing in to the invited email through the link does.
    const info = await client(s.base)('POST', '/api/invites/check', { invite: token });
    assert.equal(info.status, 200);
    assert.equal(info.body.email, 'partner@example.com');
    assert.equal(info.body.from, 'owner@example.com');
    assert.equal(info.body.sharing, true);
    const partner = client(s.base);
    await partner('POST', '/api/login', { email: 'partner@example.com', password: 'longenough1' });
    const ok = await partner('POST', '/api/invites/accept', { invite: token });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.shares.length, 1);
    assert.equal((await partner('GET', '/api/shares')).body.incoming.length, 1);
    assert.equal((await partner('GET', `/api/shared/${id}`)).status, 200);
    assert.equal((await owner('GET', '/api/shares')).body.outgoing[0].pending, undefined);
    assert.equal((await partner('POST', '/api/invites/accept', { invite: token })).status, 403);
    assert.equal((await client(s.base)('POST', '/api/invites/check', { invite: token })).status, 403);

    // Registering through the link attaches it at once.
    const made2 = await owner('POST', '/api/shares', { member: 'new@example.com', envelopeIds: ['e1'] });
    const fresh = client(s.base);
    assert.equal((await fresh('POST', '/api/register', { email: 'new@example.com', password: 'longenough1', invite: inviteToken(made2.body.invite) })).status, 201);
    assert.equal((await fresh('GET', '/api/shares')).body.incoming.length, 1);
    // Sharing with an email that already has an account works as before: at once, no link.
    const direct = await owner('POST', '/api/shares', { member: 'stranger@example.com', envelopeIds: ['e1'] });
    assert.equal(direct.body.share.pending, undefined);
    assert.equal(direct.body.invite, undefined);
    assert.equal((await stranger('GET', '/api/shares')).body.incoming.length, 1);
  } finally {
    await s.close();
  }
});

test('an invite ends with its share and with the account that sent it', async () => {
  const s = await start({ registration: 'invite' });
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sampleBudget());
    const made = await owner('POST', '/api/shares', { member: 'friend@example.com', envelopeIds: ['e1'] });
    const token = inviteToken(made.body.invite);
    assert.deepEqual((await owner('GET', '/api/invites')).body.invites, ['friend@example.com']);
    assert.equal((await owner('DELETE', `/api/shares/${made.body.share.id}`)).status, 200);
    assert.deepEqual((await owner('GET', '/api/invites')).body.invites, []);
    assert.equal((await client(s.base)('POST', '/api/register', { email: 'friend@example.com', password: 'longenough1', invite: token })).status, 403);

    // A member invites someone, then deletes their account: the link dies too.
    const m = client(s.base);
    const mInv = await owner('POST', '/api/invites', { email: 'member@example.com' });
    assert.equal((await m('POST', '/api/register', { email: 'member@example.com', password: 'longenough1', invite: inviteToken(mInv.body) })).status, 201);
    const later = inviteToken((await m('POST', '/api/invites', { email: 'later@example.com' })).body);
    assert.equal((await m('POST', '/api/account/delete', { password: 'longenough1' })).status, 200);
    assert.equal((await client(s.base)('POST', '/api/register', { email: 'later@example.com', password: 'longenough1', invite: later })).status, 403);
  } finally {
    await s.close();
  }
});

test('plain invites from before 0.4.1 are expired: they no longer let anyone register, and a new link can be made', async () => {
  const s = await start({ registration: 'invite' });
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sampleBudget());
    await s.close();
    // As 0.4.0 left it: invites are just emails, and a share waits for an account.
    const store = require('../server/secure-store.js');
    const key = Buffer.from(fs.readFileSync(path.join(s.dataDir, 'secret.key'), 'utf8').trim(), 'base64');
    const dbFile = path.join(s.dataDir, 'db.json');
    const db = JSON.parse(store.decrypt(key, fs.readFileSync(dbFile), { context: 'envelo:db' }));
    db.invites = [
      { email: 'old@example.com', by: 'owner@example.com', at: '2026-11-01T10:00:00.000Z' },
      { email: 'partner@example.com', by: 'owner@example.com', at: '2026-11-01T10:00:00.000Z' },
    ];
    db.shares = [{ id: 'sh-old', owner: 'owner@example.com', member: 'partner@example.com', role: 'edit', envelopeIds: ['e1'], createdAt: '2026-11-01T10:00:00.000Z' }];
    fs.writeFileSync(dbFile, store.encrypt(key, Buffer.from(JSON.stringify(db)), 'envelo:db'));

    const s2 = await startOn(s.dataDir, { registration: 'invite' });
    try {
      for (const email of ['old@example.com', 'partner@example.com']) {
        assert.equal((await client(s2.base)('POST', '/api/register', { email, password: 'longenough1' })).status, 403);
      }
      const o = client(s2.base);
      await o('POST', '/api/login', { email: 'owner@example.com', password: 'longenough1' });
      const items = (await o('GET', '/api/invites')).body.items;
      assert.deepEqual(items.map((i) => [i.email, i.status]), [['old@example.com', 'expired'], ['partner@example.com', 'expired']]);
      const sh = (await o('GET', '/api/shares')).body.outgoing[0];
      assert.equal(sh.pending, true);
      assert.equal(sh.invite.status, 'expired');
      // A new link for the waiting share.
      const fresh = await o('POST', '/api/invites', { email: 'partner@example.com' });
      const p = client(s2.base);
      assert.equal((await p('POST', '/api/register', { email: 'partner@example.com', password: 'longenough1', invite: inviteToken(fresh.body) })).status, 201);
      assert.equal((await p('GET', '/api/shares')).body.incoming.length, 1);
      assert.equal((await p('GET', '/api/shared/sh-old')).status, 200);
    } finally {
      await s2.close();
    }
  } finally {
    await s.close().catch(() => {});
  }
});

test('a share from before 0.4.1 stays waiting when the first save after the upgrade fails (open sign-up)', async () => {
  const s = await start();
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sampleBudget());
    await s.close();
    // As 0.4.0 left it: a share to an email with no account, with no pending mark.
    const store = require('../server/secure-store.js');
    const key = Buffer.from(fs.readFileSync(path.join(s.dataDir, 'secret.key'), 'utf8').trim(), 'base64');
    const dbFile = path.join(s.dataDir, 'db.json');
    const db = JSON.parse(store.decrypt(key, fs.readFileSync(dbFile), { context: 'envelo:db' }));
    db.invites = [{ email: 'partner@example.com', by: 'owner@example.com', at: '2026-11-01T10:00:00.000Z' }];
    db.shares = [{ id: 'sh-old', owner: 'owner@example.com', member: 'partner@example.com', role: 'edit', envelopeIds: ['e1'], createdAt: '2026-11-01T10:00:00.000Z' }];
    delete db.registration;
    fs.writeFileSync(dbFile, store.encrypt(key, Buffer.from(JSON.stringify(db)), 'envelo:db'));

    const s2 = await startOn(s.dataDir, { registration: 'open' });
    try {
      // The first save fails (a folder where the temporary file goes stands
      // in for a full disk), so the data is read back from the 0.4.0 file.
      const tmp = path.join(s.dataDir, 'db.json.tmp');
      fs.mkdirSync(tmp);
      const o = client(s2.base);
      assert.equal((await o('POST', '/api/login', { email: 'owner@example.com', password: 'longenough1' })).status, 503);
      fs.rmdirSync(tmp);
      assert.equal((await o('POST', '/api/login', { email: 'owner@example.com', password: 'longenough1' })).status, 200);
      assert.equal((await o('PUT', '/api/budget', sampleBudget())).status, 200);
      const sh = (await o('GET', '/api/shares')).body.outgoing[0];
      assert.equal(sh.pending, true);
      assert.equal(sh.invite.status, 'expired');
      // A stranger who signs up with that email (no link) gets nothing.
      const stranger = client(s2.base);
      assert.equal((await stranger('POST', '/api/register', { email: 'partner@example.com', password: 'stranger-pass' })).status, 201);
      assert.equal((await stranger('GET', '/api/shares')).body.incoming.length, 0);
      assert.notEqual((await stranger('GET', '/api/shared/sh-old')).status, 200);
    } finally {
      await s2.close();
    }
  } finally {
    await s.close().catch(() => {});
  }
});

test('on a new install, a failed first save does not break the next sign-up', async () => {
  const s = await start();
  try {
    const tmp = path.join(s.dataDir, 'db.json.tmp');
    fs.mkdirSync(tmp);
    assert.equal((await client(s.base)('POST', '/api/register', { email: 'first@example.com', password: 'longenough1' })).status, 503);
    fs.rmdirSync(tmp);
    const a = client(s.base);
    assert.equal((await a('POST', '/api/register', { email: 'first@example.com', password: 'longenough1' })).status, 201);
    assert.equal((await a('GET', '/api/shares')).status, 200);
    assert.equal((await a('GET', '/api/invites')).status, 200);
    assert.equal((await client(s.base)('GET', '/api/registration')).body.mode, 'open');
  } finally {
    await s.close();
  }
});

test('envelo invite: the admin gets a link, with PUBLIC_ORIGIN in front when it is set; not for an existing account', async () => {
  const s = await start({ registration: 'invite', publicOrigin: 'https://budget.example.com' });
  try {
    await client(s.base)('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    const token = fs.readFileSync(path.join(s.dataDir, 'admin.token'), 'utf8');
    const admin = (cmd, body) => fetch(`${s.base}/api/admin/${cmd}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token }, body: JSON.stringify(body) });
    const r = await admin('invite', { email: 'Guest@Example.com' });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.email, 'guest@example.com');
    assert.equal(body.url, `https://budget.example.com${body.path}`);
    assert.equal((await client(s.base)('POST', '/api/register', { email: 'guest@example.com', password: 'longenough1', invite: inviteToken(body) })).status, 201);
    const exists = await admin('invite', { email: 'owner@example.com' });
    assert.equal(exists.status, 409);
    assert.match((await exists.json()).error, /already has an account/);
  } finally {
    await s.close();
  }
});

test("using an invite link tells the owner's open tabs, so the share stops showing as waiting", async () => {
  const s = await start();
  const ctrl = new AbortController();
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sampleBudget());
    const made = await owner('POST', '/api/shares', { member: 'tab@example.com', envelopeIds: ['e1'] });
    const res = await fetch(`${s.base}/api/events`, { headers: { Cookie: owner.cookie() }, signal: ctrl.signal });
    const reader = res.body.getReader();
    const got = readStream(reader, 'event: shared');
    await client(s.base)('POST', '/api/register', { email: 'tab@example.com', password: 'longenough1', invite: inviteToken(made.body.invite) });
    assert.match(await got, new RegExp(`event: shared\\ndata: \\{"shareId":"${made.body.share.id}"`));
  } finally {
    ctrl.abort();
    await s.close();
  }
});

// ---- 0.4.1: request hardening, sign-in limits under load, CRM switching ----

// One raw HTTP/1.1 request; resolves whatever came back (the status line first).
function rawRequest(base, text, timeoutMs = 5000) {
  const net = require('node:net');
  return new Promise((resolve) => {
    const sock = net.connect(Number(new URL(base).port), '127.0.0.1', () => sock.write(text));
    let buf = '';
    sock.on('data', (d) => { buf += d; });
    sock.on('close', () => resolve(buf));
    sock.on('error', () => resolve(buf));
    sock.setTimeout(timeoutMs, () => sock.destroy());
  });
}
const statusOf = (raw) => Number((/^HTTP\/1\.1 (\d{3})/.exec(raw) || [])[1]) || null;

test('a malformed request target answers 400, and the server keeps answering', async () => {
  const s = await start();
  try {
    for (const target of ['//', '///', '/\\', 'http://a:b/', '//x/api/health', '/src/%E0%A4%A', '/api/%ZZ']) {
      const raw = await rawRequest(s.base, `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
      assert.equal(statusOf(raw), 400, `${target}: ${raw.split('\r\n')[0]}`);
      assert.equal((await fetch(`${s.base}/api/health`)).status, 200, target);
    }
  } finally {
    await s.close();
  }
});

// Statuses of requests sent all at once.
const statusesOf = (requests) => Promise.all(requests.map((p) => p.then((r) => r.status)));
const countOf = (list, status) => list.filter((x) => x === status).length;

test('sign-ins sent at once are limited like ones sent one by one', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  try {
    await client(s.base)('POST', '/api/register', { email: 'burst@example.com', password: 'longenough1' });
    const burst = (ip) => statusesOf(Array.from({ length: 20 }, (_, i) => loginFrom(s.base, ip, { email: 'burst@example.com', password: `guess-${ip}-${i}` })));
    const first = await burst('203.0.113.20');
    assert.equal(countOf(first, 401), 6, first.join(' '));
    assert.equal(countOf(first, 429), 14, first.join(' '));
    // Even the right password waits on that address.
    assert.equal((await loginFrom(s.base, '203.0.113.20', { email: 'burst@example.com', password: 'longenough1' })).status, 429);
    // As one by one: a second address gets 4 tries, which bring the account
    // to 10 failures, and then waits; a third address gets 3 before its own
    // wait starts.
    const second = await burst('203.0.113.21');
    assert.equal(countOf(second, 401), 4, second.join(' '));
    assert.equal(countOf(second, 429), 16, second.join(' '));
    const third = await burst('203.0.113.22');
    assert.equal(countOf(third, 401), 3, third.join(' '));
    assert.equal(countOf(third, 429), 17, third.join(' '));
    // A clean address with the right password still gets in.
    assert.equal((await loginFrom(s.base, '198.51.100.20', { email: 'burst@example.com', password: 'longenough1' })).status, 200);
  } finally {
    await s.close();
  }
});

test('two-step codes sent at once are limited like ones sent one by one', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  try {
    const email = 'codes@example.com';
    const a = client(s.base);
    await a('POST', '/api/register', { email, password: 'longenough1' });
    const { secret } = (await a('POST', '/api/2fa/setup', { password: 'longenough1' })).body;
    const step = Math.floor(Date.now() / 30000);
    assert.equal((await a('POST', '/api/2fa/enable', { code: totp.codeAt(secret, step) })).status, 200);
    const valid = new Set([-1, 0, 1, 2, 3].map((d) => totp.codeAt(secret, step + d)));
    const wrong = [];
    for (let n = 1; wrong.length < 20; n++) {
      const code = String((n * 7919) % 1000000).padStart(6, '0');
      if (!valid.has(code)) wrong.push(code);
    }
    const got = await statusesOf(wrong.map((code) => loginFrom(s.base, '203.0.113.30', { email, password: 'longenough1', code })));
    assert.equal(countOf(got, 401), 6, got.join(' '));
    assert.equal(countOf(got, 429), 14, got.join(' '));
    // The password without a code yet is no failure, and gives its place back.
    for (let i = 0; i < 8; i++) {
      const r = await loginFrom(s.base, '198.51.100.30', { email, password: 'longenough1' });
      assert.equal(r.status, 401, `try ${i + 1}`);
      assert.equal((await r.json()).needCode, true);
    }
    // The right code from a clean address gets in.
    assert.equal((await loginFrom(s.base, '198.51.100.31', { email, password: 'longenough1', code: totp.codeAt(secret, step + 1) })).status, 200);
  } finally {
    await s.close();
  }
});

test('password checks inside the app sent at once are limited like ones sent one by one', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  try {
    const email = 'pwcheck@example.com';
    const a = client(s.base);
    await a('POST', '/api/register', { email, password: 'longenough1' });
    const got = await statusesOf(Array.from({ length: 20 }, (_, i) => a('POST', '/api/password', { current: `wrong-${i}`, next: 'anotherpassword1' })));
    assert.equal(countOf(got, 403), 6, got.join(' '));
    assert.equal(countOf(got, 429), 14, got.join(' '));
    assert.equal((await a('POST', '/api/password', { current: 'longenough1', next: 'anotherpassword1' })).status, 429);
    // The password is unchanged, and a clean address signs in with it.
    assert.equal((await loginFrom(s.base, '198.51.100.40', { email, password: 'longenough1' })).status, 200);
  } finally {
    await s.close();
  }
});

test('a burst of sign-ins from many addresses does not hold up the app\'s own files', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  try {
    // (Sign-ins past the hashing queue's limit are refused at once with 503;
    // only the checked ones, 401, count here.)
    let checked = 0;
    const burst = Array.from({ length: 40 }, (_, i) => loginFrom(s.base, `203.0.113.${100 + i}`, { email: `nobody${i}@example.com`, password: 'wrong-password' })
      .then((r) => { if (r.status === 401) checked += 1; return r.status; }));
    await waitFor(() => checked >= 1, 10000); // the queue is working; then the file asks for its turn
    const file = await fetch(`${s.base}/src/app.js`);
    await file.arrayBuffer();
    const checkedFirst = checked;
    assert.deepEqual([...new Set(await Promise.all(burst))].filter((x) => x !== 401 && x !== 503), []);
    // The file did not wait for the password checks queued before it.
    assert.ok(checkedFirst <= 10, `${checkedFirst} of 40 sign-ins were checked before the file`);
  } finally {
    await s.close();
  }
});

test('a sign-in body over 64 KB is refused before it is read; the server sets connection limits', async () => {
  const s = await start();
  try {
    const http = require('node:http');
    // Says 5 MB, sends 1 KB, and waits for the answer.
    const status = await new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1', port: Number(new URL(s.base).port), method: 'POST', path: '/api/login', agent: false,
        headers: { 'Content-Type': 'application/json', 'Content-Length': 5 * 1024 * 1024 },
      }, (res) => { res.resume(); resolve(res.statusCode); req.destroy(); });
      req.on('error', () => {});
      req.write(`{"email":"x@example.com","password":"${'x'.repeat(1000)}`);
      setTimeout(() => { resolve('no answer'); req.destroy(); }, 3000).unref();
    });
    assert.equal(status, 413);
    const over = await fetch(`${s.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'x@example.com', password: 'x'.repeat(70 * 1024) }) });
    assert.equal(over.status, 413);
    assert.equal((await fetch(`${s.base}/api/health`)).status, 200);
  } finally {
    await s.close();
  }
  // Connection limits are per address (tests further down).
  const app = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-')), publicDir: ROOT });
  assert.ok(app.headersTimeout > 0 && app.headersTimeout <= 30000, String(app.headersTimeout));
  assert.ok(app.requestTimeout > 0 && app.requestTimeout <= 300000, String(app.requestTimeout));
  app.close();
});

test('a receipt write that fails part way leaves no file behind and answers 503', { skip: process.platform === 'win32' }, async () => {
  const { spawn } = require('node:child_process');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-'));
  const script = `const { createApp } = require(${JSON.stringify(path.join(ROOT, 'server', 'server.js'))});
const s = createApp({ dataDir: process.env.DATA_DIR, publicDir: ${JSON.stringify(ROOT)}, registration: 'open' });
s.listen(0, '127.0.0.1', () => console.log('PORT ' + s.address().port));`;
  // No file can grow past 64 KB: a disk that fills up half way through.
  const child = spawn('bash', ['-c', 'ulimit -f 64; exec "$0" -e "$1"', process.execPath, script], { env: { ...process.env, DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stderr.on('data', (d) => { out += d; });
  try {
    const port = await new Promise((resolve, reject) => {
      child.stdout.on('data', (d) => { out += d; const m = /PORT (\d+)/.exec(out); if (m) resolve(Number(m[1])); });
      child.on('exit', () => reject(new Error(`server exited: ${out}`)));
      setTimeout(() => reject(new Error(`server did not start: ${out}`)), 10000).unref();
    });
    const base = `http://127.0.0.1:${port}`;
    const a = client(base);
    assert.equal((await a('POST', '/api/register', { email: 'full@example.com', password: 'longenough1' })).status, 201);
    const upload = (bytes) => fetch(`${base}/api/receipts`, { method: 'POST', headers: { Cookie: a.cookie(), 'Content-Type': 'image/png' }, body: Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(bytes, 9)]) });
    const big = await upload(200 * 1024);
    assert.equal(big.status, 503);
    assert.match((await big.json()).error, /could not save/i);
    const receipts = path.join(dataDir, 'receipts');
    const files = fs.existsSync(receipts) ? fs.readdirSync(receipts, { recursive: true }).filter((f) => fs.statSync(path.join(receipts, String(f))).isFile()) : [];
    assert.deepEqual(files, []);
    // A receipt that fits is saved as usual.
    assert.equal((await upload(10 * 1024)).status, 201);
  } finally {
    child.kill('SIGKILL');
  }
});

test('connecting a different CRM drops the old documents and status; a new token for the same CRM keeps them', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    const first = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(first.documentCount, 2);
    assert.ok(first.health && first.healthAt && first.lastSyncAt);
    // A new token for the same CRM: everything stays.
    t.crm.token = [CRM_TOKEN, 'rotated-token'];
    const rotated = (await t.connect(t.crm.url, 'rotated-token')).body;
    assert.equal(rotated.documentCount, 2);
    assert.deepEqual(rotated.health, first.health);
    assert.equal(rotated.healthAt, first.healthAt);
    assert.equal(rotated.lastSyncAt, first.lastSyncAt);
    // Another CRM: nothing of the first is left, before or after its sync.
    const second = await fakeCrm();
    t.extra.push(second);
    second.token = 'second-token';
    second.pages[''] = { cursor: 's1', has_more: false, documents: [crmDoc({ id: 'moloni:FT 27/1', number: 'FT 27/1' })] };
    const other = (await t.connect(second.url, 'second-token')).body;
    assert.equal(other.documentCount, 0);
    assert.equal(other.health, null);
    assert.equal(other.healthAt, null);
    assert.equal(other.healthError, null);
    assert.equal(other.lastSyncAt, null);
    assert.equal(other.lastError, null);
    assert.deepEqual((await t.call('GET', '/api/finance')).body.documents, []);
    await t.call('POST', '/api/crm/sync');
    assert.deepEqual((await t.call('GET', '/api/finance')).body.documents.map((d) => d.id), ['moloni:FT 27/1']);
    assert.deepEqual(feedRequests(second).map((r) => r.since), [null]);
    // Disconnecting keeps the documents; connecting another address then drops them.
    assert.equal((await t.call('DELETE', '/api/crm')).body.documentCount, 1);
    const back = (await t.connect(t.crm.url, CRM_TOKEN)).body;
    assert.equal(back.documentCount, 0);
    assert.equal(back.lastSyncAt, null);
    const before = feedRequests(t.crm).length;
    await t.call('POST', '/api/crm/sync');
    assert.equal(feedRequests(t.crm)[before].since, null);
    assert.deepEqual((await t.call('GET', '/api/finance')).body.documents.map((d) => d.id).sort(), ['moloni:FT 26/284', 'shopify:payout/7781']);
  } finally {
    await t.close();
  }
});

test('the skipped warning stays through runs with nothing new, until each document arrives valid', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync'); // the cursor is now c2
    t.crm.pages.c2 = { cursor: 'c3', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/9', due_date: '2026-13-01' }), crmDoc({ id: 'moloni:FT 26/10', total: -1 })] };
    const two = "Skipped 2 documents the CRM sent in a form Envelo can't read (first: moloni:FT 26/9: bad due date)";
    assert.equal((await t.call('POST', '/api/crm/sync')).body.lastWarning, two);
    // Runs that read to the end with nothing new: the documents are still missing.
    for (let i = 0; i < 2; i++) {
      const quiet = (await t.call('POST', '/api/crm/sync')).body;
      assert.equal(quiet.lastError, null);
      assert.equal(quiet.skipped, 2);
      assert.equal(quiet.lastWarning, two);
    }
    // Kept over a restart.
    await t.s.close();
    t.s = await startOn(t.s.dataDir);
    t.call = client(t.s.base);
    await t.call('POST', '/api/login', { email: OWNER, password: 'longenough1' });
    assert.equal((await t.call('GET', '/api/crm')).body.lastWarning, two);
    // FT 26/9 arrives valid: one left, and it is the one named.
    t.crm.pages.c3 = { cursor: 'c4', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/9' })] };
    const one = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(one.skipped, 1);
    assert.equal(one.lastWarning, "Skipped 1 document the CRM sent in a form Envelo can't read (moloni:FT 26/10: bad total)");
    // Sent bad again: still counted once.
    t.crm.pages.c4 = { cursor: 'c5', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/10', net: -1 })] };
    const again = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(again.skipped, 1);
    assert.equal(again.lastWarning, "Skipped 1 document the CRM sent in a form Envelo can't read (moloni:FT 26/10: bad net)");
    // FT 26/10 arrives valid: none left.
    t.crm.pages.c5 = { cursor: 'c6', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/10' })] };
    const none = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(none.skipped, 0);
    assert.equal(none.lastWarning, null);
    assert.equal(none.documentCount, 4);
  } finally {
    await t.close();
  }
});

test('a skipped count saved by 0.4.0 (no ids) is kept until the connection changes', async () => {
  const t = await crmSetup();
  try {
    await t.connect();
    await t.call('POST', '/api/crm/sync');
    await t.s.close();
    // As 0.4.0 saved it: a count and the first one's name, no list.
    const store = require('../server/secure-store.js');
    const key = Buffer.from(fs.readFileSync(path.join(t.s.dataDir, 'secret.key'), 'utf8').trim(), 'base64');
    const dbFile = path.join(t.s.dataDir, 'db.json');
    const saved = JSON.parse(store.decrypt(key, fs.readFileSync(dbFile), { context: 'envelo:db', allowPlain: false }));
    const warning = "Skipped 3 documents the CRM sent in a form Envelo can't read (first: moloni:FT 26/9: bad due date)";
    Object.assign(saved.finance[OWNER], { skipped: 3, firstSkip: 'moloni:FT 26/9: bad due date', lastWarning: warning });
    for (const field of ['skips', 'skipKeys', 'skipsLost', 'skipsOld']) delete saved.finance[OWNER][field];
    fs.writeFileSync(dbFile, store.encrypt(key, Buffer.from(JSON.stringify(saved)), 'envelo:db'));
    t.s = await startOn(t.s.dataDir);
    t.call = client(t.s.base);
    await t.call('POST', '/api/login', { email: OWNER, password: 'longenough1' });
    assert.equal((await t.call('GET', '/api/crm')).body.lastWarning, warning);
    // A run with nothing new, and one with a new bad document: still counted.
    assert.equal((await t.call('POST', '/api/crm/sync')).body.lastWarning, warning);
    t.crm.pages.c2 = { cursor: 'c3', has_more: false, documents: [crmDoc({ id: 'moloni:FT 26/12', total: -1 })] };
    const more = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(more.skipped, 4);
    assert.equal(more.lastWarning, "Skipped 4 documents the CRM sent in a form Envelo can't read (first: moloni:FT 26/12: bad total)");
    // Disconnecting clears them.
    assert.equal((await t.call('DELETE', '/api/crm')).body.skipped, 0);
  } finally {
    await t.close();
  }
});

// ---- 0.4.1 review: connections per address, "at once", past 200 skipped ----

// Idle connections from a local address (on Linux all of 127/8 is this
// machine, so 127.0.0.2 is another client). Each notes when it is closed.
async function holdConnections(base, from, n) {
  const net = require('node:net');
  const port = Number(new URL(base).port);
  const socks = [];
  await Promise.all(Array.from({ length: n }, () => new Promise((resolve) => {
    const x = net.connect({ port, host: '127.0.0.1', localAddress: from }, resolve);
    x.on('close', () => { x.gone = true; resolve(); });
    x.on('error', () => {});
    socks.push(x);
  })));
  return socks;
}
const stillOpen = (socks) => socks.filter((x) => !x.gone).length;
const dropAll = (socks) => { for (const x of socks) x.destroy(); };
// A GET on a new connection from a local address: the status, or 'refused'.
function getFrom(base, from, urlPath) {
  const http = require('node:http');
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: Number(new URL(base).port), path: urlPath, localAddress: from, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', () => resolve('refused'));
    req.setTimeout(5000, () => req.destroy());
  });
}
const linuxOnly = { skip: process.platform !== 'linux' && 'needs a second loopback address (127.0.0.2)' };

test('one address holding idle connections cannot keep another address out', linuxOnly, async () => {
  const s = await start();
  let held = [];
  try {
    held = await holdConnections(s.base, '127.0.0.2', 260);
    // Another address is answered at once...
    assert.equal(await getFrom(s.base, '127.0.0.1', '/api/health'), 200);
    // ...because one address may hold only 200 connections (the surplus closes; wait for it, not a fixed time).
    await waitFor(() => stillOpen(held) <= 200);
    assert.equal(stillOpen(held), 200);
    assert.equal(await getFrom(s.base, '127.0.0.2', '/api/health'), 'refused');
    // A connection it closes gives its place back.
    dropAll(held.filter((x) => !x.gone).slice(0, 10));
    await waitFor(() => stillOpen(held) <= 190);
    assert.equal(await getFrom(s.base, '127.0.0.2', '/api/health'), 200);
  } finally {
    dropAll(held);
    await s.close();
  }
});

test('a trusted proxy is not held to the per-address limit; with TRUST_PROXY=1 only a proxy on this machine is not', linuxOnly, async () => {
  const listed = await start({ trustProxy: ['127.0.0.2'] });
  let held = [];
  try {
    held = await holdConnections(listed.base, '127.0.0.2', 260);
    assert.equal(await getFrom(listed.base, '127.0.0.2', '/api/health'), 200);
    await sleep(200);
    assert.equal(stillOpen(held), 260);
  } finally {
    dropAll(held);
    await listed.close();
  }
  const any = await start({ trustProxy: true });
  let local = [];
  let other = [];
  try {
    local = await holdConnections(any.base, '127.0.0.1', 260);
    other = await holdConnections(any.base, '127.0.0.2', 260);
    assert.equal(await getFrom(any.base, '127.0.0.1', '/api/health'), 200);
    await waitFor(() => stillOpen(other) <= 200);
    assert.equal(stillOpen(local), 260);
    assert.equal(stillOpen(other), 200);
  } finally {
    dropAll(local);
    dropAll(other);
    await any.close();
  }
});

test('a connection that sends nothing is closed; a live-update stream stays open', async () => {
  const s = await start({ firstRequestMs: 300 });
  const ctrl = new AbortController();
  try {
    const call = client(s.base);
    await call('POST', '/api/register', { email: 'quiet@example.com', password: 'longenough1' });
    const [idle] = await holdConnections(s.base, '127.0.0.1', 1);
    const res = await fetch(`${s.base}/api/events`, { headers: { Cookie: call.cookie() }, signal: ctrl.signal });
    const reader = res.body.getReader();
    await reader.read();
    await sleep(1000);
    assert.equal(idle.gone, true);
    // The stream, quiet for longer than that, still gets the next change.
    const got = readStream(reader, 'event: budget');
    assert.equal((await call('PUT', '/api/budget', sampleBudget())).status, 200);
    assert.match(await got, /"revision":1/);
  } finally {
    ctrl.abort();
    await s.close();
  }
});

test('a refusal caused only by attempts still being checked says to try again in a moment', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  try {
    const email = 'many@example.com';
    await client(s.base)('POST', '/api/register', { email, password: 'longenough1' });
    // The right password, 20 times at once: nothing has failed.
    const answers = await Promise.all(Array.from({ length: 20 }, () => loginFrom(s.base, '203.0.113.60', { email, password: 'longenough1' })
      .then(async (r) => ({ status: r.status, error: (await r.json()).error }))));
    const refused = answers.filter((a) => a.status === 429);
    assert.ok(refused.length && answers.some((a) => a.status === 200), answers.map((a) => a.status).join(' '));
    for (const a of refused) assert.equal(a.error, 'Too many attempts at once. Try again in a moment.');
    // Six wrong passwords: then it is the 15 minutes.
    for (let i = 0; i < 6; i++) assert.equal((await loginFrom(s.base, '203.0.113.61', { email, password: `wrong-${i}` })).status, 401);
    const late = await loginFrom(s.base, '203.0.113.61', { email, password: 'longenough1' });
    assert.equal(late.status, 429);
    assert.match((await late.json()).error, /Wait 15 minutes/);
  } finally {
    await s.close();
  }
});

test('past 200 skipped documents the count stays exact; past what Envelo can follow it says "more than"', async () => {
  const t = await crmSetup();
  try {
    const bad = (n) => crmDoc({ id: `moloni:FT X/${n}`, number: `FT X/${n}`, total: -1 });
    const good = (n) => crmDoc({ id: `moloni:FT X/${n}`, number: `FT X/${n}` });
    const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);
    const warn = (n, first) => `Skipped ${n} document${n === 1 ? '' : 's'} the CRM sent in a form Envelo can't read (${n === 1 ? '' : 'first: '}${first})`;
    // 270 bad documents, 9 to a page (a page under 10 is never refused).
    t.crm.pages = {};
    for (let p = 0; p < 30; p++) t.crm.pages[p ? `x${p}` : ''] = { cursor: `x${p + 1}`, has_more: p < 29, documents: range(p * 9, p * 9 + 9).map(bad) };
    await t.connect();
    let st = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(st.lastError, null);
    assert.equal(st.skipped, 270);
    assert.equal(st.lastWarning, warn(270, 'moloni:FT X/0: bad total'));
    let at = 30;
    const next = async (documents) => {
      t.crm.pages[`x${at}`] = { cursor: `x${at + 1}`, has_more: false, documents };
      at += 1;
      return (await t.call('POST', '/api/crm/sync')).body;
    };
    // The first 100 arrive valid, then the 70 past the first 200.
    st = await next(range(0, 100).map(good));
    assert.equal(st.skipped, 170);
    assert.equal(st.lastWarning, warn(170, 'moloni:FT X/100: bad total'));
    st = await next(range(200, 270).map(good));
    assert.equal(st.skipped, 100);
    // Sent bad again, and one with no id sent twice: each counted once.
    const noId = crmDoc({ id: null, number: 'FT ?', total: -1 });
    st = await next([bad(100), bad(101), noId]);
    assert.equal(st.skipped, 101);
    st = await next([noId, bad(150)]);
    assert.equal(st.skipped, 101);
    // The rest arrive valid: only the one with no id is left, named by its place.
    st = await next(range(100, 200).map(good));
    assert.equal(st.skipped, 1);
    assert.equal(st.lastWarning, warn(1, 'number 1 on the page: bad id'));
    // A CRM with 5,250 bad documents (half of each page of 500): Envelo
    // follows 5,200 of them, and says there are more.
    const other = await fakeCrm();
    t.extra.push(other);
    other.token = 'other-token';
    for (let p = 0; p < 21; p++) {
      other.pages[p ? `y${p}` : ''] = { cursor: `y${p + 1}`, has_more: p < 20, documents: range(p * 250, p * 250 + 250).flatMap((n) => [bad(n), good(100000 + n)]) };
    }
    await t.connect(other.url, 'other-token');
    st = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(st.lastError, null);
    assert.equal(st.skipped, 5200);
    const moreThan = "Skipped more than 5,200 documents the CRM sent in a form Envelo can't read (first: moloni:FT X/0: bad total)";
    assert.equal(st.lastWarning, moreThan);
    // Sent bad again, followed or not: not counted twice.
    other.pages.y21 = { cursor: 'y22', has_more: false, documents: [bad(0), bad(4000), bad(5249)] };
    st = (await t.call('POST', '/api/crm/sync')).body;
    assert.equal(st.skipped, 5200);
    assert.equal(st.lastWarning, moreThan);
    // One it follows arrives valid: one fewer.
    other.pages.y22 = { cursor: 'y23', has_more: false, documents: [good(4000)] };
    assert.equal((await t.call('POST', '/api/crm/sync')).body.skipped, 5199);
    // Disconnecting ends it.
    assert.equal((await t.call('DELETE', '/api/crm')).body.lastWarning, null);
  } finally {
    await t.close();
  }
});

test('sign-ins past the hashing queue are refused at once as busy, not counted, and the owner gets in after', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  try {
    const email = 'busy@example.com';
    await client(s.base)('POST', '/api/register', { email, password: 'longenough1' });
    // Node's thread pool is kept busy, so no password check can finish while
    // the burst arrives: what the server holds is then all it let in.
    const crypto = require('node:crypto');
    const threads = Number(process.env.UV_THREADPOOL_SIZE) || 4;
    const blockers = Promise.all(Array.from({ length: threads }, () => new Promise((r) => crypto.scrypt('x', 'y', 16, { N: 2 ** 14, r: 8, p: 40 }, r))));
    // 30 from one address (other emails), 10 more from 10 addresses at the owner.
    const from = [...Array(30).fill('203.0.113.70'), ...Array.from({ length: 10 }, (_, i) => `198.51.100.${150 + i}`)];
    const t0 = Date.now();
    const answers = await Promise.all(from.map((ip, i) => loginFrom(s.base, ip, { email: i < 30 ? `nobody${i}@example.com` : email, password: `wrong-${i}` })
      .then(async (r) => ({ status: r.status, at: Date.now() - t0, retry: r.headers.get('retry-after'), error: (await r.json()).error }))));
    await blockers;
    const checked = answers.filter((a) => a.status === 401);
    const busy = answers.filter((a) => a.status === 503);
    // Two being hashed and 16 waiting, never more; the rest refused...
    assert.equal(checked.length, 18, answers.map((a) => a.status).join(' '));
    assert.equal(busy.length, 22, answers.map((a) => a.status).join(' '));
    // ...at once, before any check could finish, and told when to come back.
    const firstChecked = Math.min(...checked.map((a) => a.at));
    for (const a of busy) {
      assert.ok(a.at < firstChecked, `a busy answer took ${a.at} ms; the first check ended at ${firstChecked} ms`);
      assert.equal(a.error, 'Envelo is busy checking other sign-ins. Try again in a moment.');
      assert.equal(a.retry, '2');
    }
    // Refused is not failed, and gives its place back: the address that sent
    // 30 (at most 18 of them checked) is still under its 30, and the right
    // password gets in at once.
    const t1 = Date.now();
    assert.equal((await loginFrom(s.base, '203.0.113.70', { email, password: 'longenough1' })).status, 200);
    assert.equal((await loginFrom(s.base, '192.0.2.10', { email, password: 'longenough1' })).status, 200);
    assert.ok(Date.now() - t1 < 3000, `the owner waited ${Date.now() - t1} ms`);
  } finally {
    await s.close();
  }
});

// An account with two-step sign-in that the admin has reset: { email, temp, codes }.
async function resetWithTwoStep(s, email) {
  const a = client(s.base);
  await a('POST', '/api/register', { email, password: 'longenough1' });
  const setup = await a('POST', '/api/2fa/setup', { password: 'longenough1' });
  const on = await a('POST', '/api/2fa/enable', { code: totp.codeAt(setup.body.secret, Math.floor(Date.now() / 30000)) });
  assert.equal(on.status, 200);
  const reset = await adminCall(s)('reset-password', { email });
  assert.equal(reset.status, 200);
  return { email, temp: reset.body.temporaryPassword, codes: on.body.recoveryCodes };
}

test('after an admin reset, a refused new password leaves the two-step code for the next try', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  const crypto = require('node:crypto');
  const realScrypt = crypto.scrypt;
  const realError = console.error;
  try {
    const { email, temp, codes } = await resetWithTwoStep(s, 'reset-2fa@example.com');
    const rc = codes[0];
    const signIn = (newPassword) => loginFrom(s.base, '198.51.100.60', { email, password: temp, code: rc, newPassword });
    // Too short: refused before the code is looked at.
    assert.equal((await signIn('short')).status, 400);
    // The new password's hash fails after the password check (where a full hashing
    // queue would refuse it): nothing changed, and the recovery code is not used up.
    const NEW = 'my-new-password-1';
    crypto.scrypt = (password, ...rest) => (password === NEW
      ? process.nextTick(rest[rest.length - 1], new Error('simulated hashing failure'))
      : realScrypt(password, ...rest));
    console.error = () => {};
    const failed = await signIn(NEW);
    crypto.scrypt = realScrypt;
    console.error = realError;
    assert.equal(failed.status, 500);
    assert.equal(failed.headers.get('set-cookie'), null);
    // The same recovery code still works, once.
    const ok = await signIn(NEW);
    assert.equal(ok.status, 200);
    const me = await fetch(`${s.base}/api/me`, { headers: { Cookie: ok.headers.get('set-cookie').split(';')[0] } }).then((r) => r.json());
    assert.equal(me.user.recoveryLeft, codes.length - 1);
    assert.equal((await loginFrom(s.base, '198.51.100.61', { email, password: NEW, code: rc })).status, 401);
    assert.equal((await loginFrom(s.base, '198.51.100.61', { email, password: NEW, code: codes[1] })).status, 200);
  } finally {
    crypto.scrypt = realScrypt;
    console.error = realError;
    await s.close();
  }
});

// A guard only: with the hashing queue full, this "busy" refusal comes from the
// temporary password's own check, before the code is looked at. (The queue cannot
// refuse the new password's hash right after that check: a finished hash hands its
// place straight to a waiter.) The test above is the one that covers the order of
// the new password's hash and the code.
test('after an admin reset, a sign-in refused as "busy" at the password check leaves the two-step code usable', async () => {
  const s = await start({ trustProxy: ['127.0.0.1'] });
  const crypto = require('node:crypto');
  const realScrypt = crypto.scrypt;
  const parked = [];
  let hold = true;
  try {
    const { email, temp, codes } = await resetWithTwoStep(s, 'reset-busy@example.com');
    const rc = codes[0];
    const NEW = 'my-new-password-2';
    // Sign-ins at unknown emails hash a stand-in password: those hashes are held, so
    // two run and 16 wait (the most the queue holds) until they are let go. They are
    // sent until one is refused as busy, so the queue is known to be full.
    crypto.scrypt = (password, ...rest) => {
      if (hold && password === 'not-a-password') parked.push(() => realScrypt(password, ...rest));
      else realScrypt(password, ...rest);
    };
    const fill = [];
    for (let i = 0; ; i++) {
      assert.ok(i < 40, 'the hashing queue never filled');
      const sent = loginFrom(s.base, `198.51.100.${150 + i}`, { email: `nobody-${i}@example.com`, password: 'wrong-pass-1' }).then((r) => r.status);
      fill.push(sent);
      if (await Promise.race([sent, new Promise((r) => setTimeout(r, 20, 'waiting'))]) === 503) break;
    }
    assert.ok(fill.length >= 19, `refused as busy after only ${fill.length} sign-ins`);
    const busy = await Promise.race([
      loginFrom(s.base, '198.51.100.70', { email, password: temp, code: rc, newPassword: NEW })
        .then(async (r) => ({ status: r.status, error: (await r.json()).error })),
      new Promise((r) => setTimeout(() => r({ status: 'no answer: the queue was not full' }), 3000)),
    ]);
    assert.equal(busy.status, 503);
    assert.equal(busy.error, 'Envelo is busy checking other sign-ins. Try again in a moment.');
    // Let the queue drain.
    hold = false;
    parked.splice(0).forEach((go) => go());
    // Each one held was answered as a wrong password; the rest were refused as busy.
    const statuses = await Promise.all(fill);
    assert.equal(statuses.filter((x) => x === 401).length, 18, `answers: ${statuses.join(',')}`);
    assert.ok(statuses.every((x) => x === 401 || x === 503), `answers: ${statuses.join(',')}`);
    crypto.scrypt = realScrypt;
    // The code was not used up: it signs in with the new password, once.
    const ok = await loginFrom(s.base, '198.51.100.70', { email, password: temp, code: rc, newPassword: NEW });
    assert.equal(ok.status, 200);
    assert.equal((await loginFrom(s.base, '198.51.100.71', { email, password: NEW, code: rc })).status, 401);
    assert.equal((await loginFrom(s.base, '198.51.100.71', { email, password: NEW, code: codes[1] })).status, 200);
  } finally {
    hold = false;
    parked.splice(0).forEach((go) => go());
    crypto.scrypt = realScrypt;
    await s.close();
  }
});

test('an older password hash that fails to upgrade does not fail the two-step sign-in', async () => {
  const crypto = require('node:crypto');
  const store = require('../server/secure-store.js');
  const realScrypt = crypto.scrypt;
  const realError = console.error;
  const email = 'legacy-2fa@example.com';
  let s = await start();
  let codes;
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email, password: 'longenough1' });
    const setup = await a('POST', '/api/2fa/setup', { password: 'longenough1' });
    const on = await a('POST', '/api/2fa/enable', { code: totp.codeAt(setup.body.secret, Math.floor(Date.now() / 30000)) });
    assert.equal(on.status, 200);
    codes = on.body.recoveryCodes;
  } finally {
    await s.close();
  }
  // Store the password the way it was stored before the stronger hash (no kdf).
  const dataDir = s.dataDir;
  const file = path.join(dataDir, 'db.json');
  const key = Buffer.from(fs.readFileSync(path.join(dataDir, 'secret.key'), 'utf8').trim(), 'base64');
  const db = JSON.parse(store.decrypt(key, fs.readFileSync(file), { context: 'envelo:db' }).toString('utf8'));
  const user = db.users[email];
  user.hash = crypto.scryptSync('longenough1', user.salt, 64).toString('hex');
  delete user.kdf;
  fs.writeFileSync(file, store.encrypt(key, Buffer.from(JSON.stringify(db)), 'envelo:db'));
  s = await start({ dataDir });
  try {
    // The upgrade's hash (the stronger cost) fails after the recovery code is used up.
    crypto.scrypt = (password, salt, len, opts, cb) => (opts && opts.N === 2 ** 16 && password === 'longenough1'
      ? process.nextTick(cb, new Error('simulated hashing failure'))
      : realScrypt(password, salt, len, opts, cb));
    console.error = () => {};
    const res = await loginFrom(s.base, '198.51.100.90', { email, password: 'longenough1', code: codes[0] });
    crypto.scrypt = realScrypt;
    console.error = realError;
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('set-cookie'));
    // The code was used once, by that sign-in; the next code works, and the upgrade happens then.
    assert.equal((await loginFrom(s.base, '198.51.100.91', { email, password: 'longenough1', code: codes[0] })).status, 401);
    assert.equal((await loginFrom(s.base, '198.51.100.91', { email, password: 'longenough1', code: codes[1] })).status, 200);
  } finally {
    crypto.scrypt = realScrypt;
    console.error = realError;
    await s.close();
  }
});

// ---- 0.4.2: server security, invites, health ----------------------------------

test('a request target that reads as another host ("/\\x/", "\\\\x") answers 400, like "//x/"', async () => {
  const s = await start();
  try {
    const a = client(s.base);
    await a('POST', '/api/register', { email: 'slash@example.com', password: 'longenough1' });
    // The URL parser takes "\" for "/", so these read as "//x/api/me": they
    // were routed as /api/me.
    for (const target of ['/\\x/api/me', '/\\/api/me', '\\\\x/api/me', '/\\x/api/health', '\\/x/api/health']) {
      const raw = await rawRequest(s.base, `GET ${target} HTTP/1.1\r\nHost: x\r\nCookie: ${a.cookie()}\r\nConnection: close\r\n\r\n`);
      assert.equal(statusOf(raw), 400, `${target}: ${raw.split('\r\n')[0]}`);
    }
    // A backslash further on is still part of an ordinary path.
    const raw = await rawRequest(s.base, 'GET /src/a\\b.js HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    assert.equal(statusOf(raw), 404);
    assert.equal((await a('GET', '/api/me')).status, 200);
  } finally {
    await s.close();
  }
});

test("invites are capped per sender: one account's many links never push out anyone else's", async () => {
  const s = await start({ registration: 'invite' });
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sampleBudget());
    const shared = await owner('POST', '/api/shares', { member: 'partner@example.com', envelopeIds: ['e1'] });
    const partnerToken = inviteToken(shared.body.invite);
    const busy = client(s.base);
    const busyLink = await owner('POST', '/api/invites', { email: 'busy@example.com' });
    assert.equal((await busy('POST', '/api/register', { email: 'busy@example.com', password: 'longenough1', invite: inviteToken(busyLink.body) })).status, 201);
    // More links than the whole server used to keep (1000).
    for (let i = 0; i <= 1000; i++) {
      assert.equal((await busy('POST', '/api/invites', { email: `spam-${i}@example.com` })).status, 200);
    }
    // The busy account keeps its newest 50; the oldest went first.
    const mine = (await busy('GET', '/api/invites')).body.invites;
    assert.equal(mine.length, 50);
    assert.equal(mine[0], 'spam-951@example.com');
    assert.equal(mine[49], 'spam-1000@example.com');
    // The owner's link still works.
    assert.equal((await owner('GET', '/api/shares')).body.outgoing[0].invite.status, 'waiting');
    const partner = client(s.base);
    assert.equal((await partner('POST', '/api/register', { email: 'partner@example.com', password: 'longenough1', invite: partnerToken })).status, 201);
    assert.equal((await partner('GET', '/api/shares')).body.incoming.length, 1);
  } finally {
    await s.close();
  }
});

test('a sender over the invite cap loses an expired link before a live one', async () => {
  const s = await start({ registration: 'invite' });
  const realNow = Date.now;
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    // The oldest link is still live; the expired one comes after it (made
    // with the clock 15 days back, so its 14 days are already over).
    assert.equal((await owner('POST', '/api/invites', { email: 'live-old@example.com' })).status, 200);
    Date.now = () => realNow() - 15 * 864e5;
    assert.equal((await owner('POST', '/api/invites', { email: 'expired@example.com' })).status, 200);
    Date.now = realNow;
    const before = (await owner('GET', '/api/invites')).body.items;
    assert.deepEqual(before.map((i) => [i.email, i.status]), [['live-old@example.com', 'waiting'], ['expired@example.com', 'expired']]);
    // Up to the cap, then one past it.
    for (let i = 0; i < 48; i++) await owner('POST', '/api/invites', { email: `more-${i}@example.com` });
    assert.equal((await owner('GET', '/api/invites')).body.invites.length, 50);
    await owner('POST', '/api/invites', { email: 'one-more@example.com' });
    const list = (await owner('GET', '/api/invites')).body.invites;
    assert.equal(list.length, 50);
    assert.ok(!list.includes('expired@example.com'), 'the expired link went first');
    assert.equal(list[0], 'live-old@example.com', 'the oldest live link stays');
    assert.equal(list[49], 'one-more@example.com');
  } finally {
    Date.now = realNow;
    await s.close();
  }
});

test('a new link says when it replaced a live one, so the sender knows the earlier link stopped working', async () => {
  const s = await start({ registration: 'invite' });
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sampleBudget());
    const first = await owner('POST', '/api/invites', { email: 'partner@example.com' });
    assert.equal(first.body.replaced, false);
    // Sharing with the same email makes a new link: the one from Settings ends.
    const shared = await owner('POST', '/api/shares', { member: 'partner@example.com', envelopeIds: ['e1'] });
    assert.equal(shared.body.invite.replaced, true);
    assert.equal((await client(s.base)('POST', '/api/invites/check', { invite: inviteToken(first.body) })).status, 403);
    const again = await owner('POST', '/api/invites', { email: 'partner@example.com' });
    assert.equal(again.body.replaced, true);
    // Another sender's link, or an expired one of the same sender, is not replaced.
    const token = fs.readFileSync(path.join(s.dataDir, 'admin.token'), 'utf8');
    const admin = await fetch(`${s.base}/api/admin/invite`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token }, body: JSON.stringify({ email: 'partner@example.com' }) });
    assert.equal((await admin.json()).replaced, false);
    const realNow = Date.now;
    try {
      const later = realNow() + 15 * 864e5;
      Date.now = () => later;
      assert.equal((await owner('POST', '/api/invites', { email: 'partner@example.com' })).body.replaced, false);
    } finally {
      Date.now = realNow;
    }
  } finally {
    await s.close();
  }
});

test('the owner of a waiting share is told when an account for its email was made without the link', async () => {
  const s = await start(); // open sign-up: anyone can register any email
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sampleBudget());
    const made = await owner('POST', '/api/shares', { member: 'partner@example.com', envelopeIds: ['e1'] });
    assert.equal(made.body.share.pending, true);
    assert.equal(made.body.share.accountMade, undefined);
    const squatter = client(s.base);
    assert.equal((await squatter('POST', '/api/register', { email: 'partner@example.com', password: 'longenough1' })).status, 201);
    const out = (await owner('GET', '/api/shares')).body.outgoing[0];
    assert.equal(out.pending, true);
    assert.equal(out.accountMade, true);
    // Still nothing for that account, and nothing about it once the share is live.
    assert.deepEqual((await squatter('GET', '/api/shares')).body.incoming, []);
    const partner = client(s.base);
    await partner('POST', '/api/login', { email: 'partner@example.com', password: 'longenough1' });
    assert.equal((await partner('POST', '/api/invites/accept', { invite: inviteToken(made.body.invite) })).status, 200);
    const live = (await owner('GET', '/api/shares')).body.outgoing[0];
    assert.equal(live.pending, undefined);
    assert.equal(live.accountMade, undefined);
    assert.equal((await partner('GET', '/api/shares')).body.incoming[0].accountMade, undefined);
  } finally {
    await s.close();
  }
});

test('with open sign-up, a tab opened from an invite link can still register another email', async () => {
  const s = await start(); // open sign-up
  try {
    const owner = client(s.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    await owner('PUT', '/api/budget', sampleBudget());
    const made = await owner('POST', '/api/shares', { member: 'partner@example.com', envelopeIds: ['e1'] });
    const token = inviteToken(made.body.invite);
    // The tab sends the link along with whatever email is typed in.
    const other = client(s.base);
    const reg = await other('POST', '/api/register', { email: 'someone-else@example.com', password: 'longenough1', invite: token });
    assert.equal(reg.status, 201);
    assert.deepEqual((await other('GET', '/api/shares')).body.incoming, []);
    // The link is not used up: it is still for the partner.
    const partner = client(s.base);
    assert.equal((await partner('POST', '/api/register', { email: 'partner@example.com', password: 'longenough1', invite: token })).status, 201);
    assert.equal((await partner('GET', '/api/shares')).body.incoming.length, 1);
  } finally {
    await s.close();
  }
  // Invite-only: the link is the only way in, so another email is still told the link is not theirs.
  const t = await start({ registration: 'invite' });
  try {
    const owner = client(t.base);
    await owner('POST', '/api/register', { email: 'owner@example.com', password: 'longenough1' });
    const token = inviteToken((await owner('POST', '/api/invites', { email: 'friend@example.com' })).body);
    const reg = await client(t.base)('POST', '/api/register', { email: 'someone-else@example.com', password: 'longenough1', invite: token });
    assert.equal(reg.status, 403);
    assert.match(reg.body.error, /different email/);
  } finally {
    await t.close();
  }
});

// A raw request for `host` (null: no Host header at all, as HTTP/1.0 allows).
function requestFor(base, host, target = '/', { method = 'GET', headers = '', body = '' } = {}) {
  const hostLine = host === null ? '' : `Host: ${host}\r\n`;
  const version = host === null ? 'HTTP/1.0' : 'HTTP/1.1';
  const length = body ? `Content-Length: ${Buffer.byteLength(body)}\r\n` : '';
  return rawRequest(base, `${method} ${target} ${version}\r\n${hostLine}${headers}${length}Connection: close\r\n\r\n${body}`);
}

test('with ALLOWED_HOSTS set, requests for other host names are refused (DNS rebinding); listed names, IPs, localhost and local names still work', async () => {
  const s = await start({ allowedHosts: ['Budget.Example.com.', 'second.example.org:8443'] });
  const realWarn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(' '));
  try {
    const port = new URL(s.base).port;
    for (const host of ['budget.example.com', 'BUDGET.example.com.', 'budget.example.com:443', 'second.example.org', `127.0.0.1:${port}`, `localhost:${port}`, 'app.localhost',
      `[::1]:${port}`, '192.168.1.20:3000', '[fd00::20]', 'envelo:3000', 'nas.local', 'envelo.lan', 'envelo.home.arpa', 'envelo.home:3000', null]) {
      assert.equal(statusOf(await requestFor(s.base, host, '/')), 200, `GET / for ${host}`);
      assert.equal(statusOf(await requestFor(s.base, host, '/api/registration')), 200, `GET /api/registration for ${host}`);
    }
    // A page on another site whose name now points at this machine: its own
    // requests are "same-origin" to the browser, so only the Host tells.
    const body = JSON.stringify({ email: 'first@example.com', password: 'longenough1' });
    for (const host of ['rebind.attacker.example:3000', 'budget.example.com.evil.example', 'example.com', 'evil.local.example', 'www.budget.example.com']) {
      // A page gets a short text, not JSON, and does not say which names are answered.
      const page = await requestFor(s.base, host, '/');
      assert.equal(statusOf(page), 403, `GET / for ${host}`);
      assert.match(page, /\r\nContent-Type: text\/plain; charset=utf-8\r\n/i);
      const text = page.split('\r\n\r\n')[1];
      assert.match(text, /^Envelo does not answer at the name "/);
      assert.match(text, /ALLOWED_HOSTS/);
      assert.ok(!text.includes('"budget.example.com"') && !text.includes('second.example.org'), text);
      assert.equal(page.split('\r\n\r\n')[1], (await requestFor(s.base, host, '/index.html')).split('\r\n\r\n')[1]);
      assert.equal((await requestFor(s.base, host, '/', { method: 'HEAD' })).split('\r\n\r\n')[1], '');
      const reg = await requestFor(s.base, host, '/api/register', {
        method: 'POST', body, headers: `Content-Type: application/json\r\nOrigin: http://${host}\r\nSec-Fetch-Site: same-origin\r\n`,
      });
      assert.equal(statusOf(reg), 403, `POST /api/register for ${host}`);
      assert.match(reg, /"error":"Envelo does not answer at the name .*ALLOWED_HOSTS/);
    }
    // Nobody got the first account that way, and monitoring may still ask for health by any name.
    assert.equal((await client(s.base)('GET', '/api/registration')).body.mode, 'open');
    assert.equal(statusOf(await requestFor(s.base, 'rebind.attacker.example', '/api/health')), 200);
    // The refusals are logged once per host name, for `journalctl -u envelo`.
    assert.equal(warned.filter((w) => w.includes('rebind.attacker.example')).length, 1);
    assert.match(warned.find((w) => w.includes('rebind.attacker.example')), /ALLOWED_HOSTS/);
    // No note about the Host check in the health details.
    const h = await (await fetch(`${s.base}/api/health`)).json();
    assert.ok(!(h.notes || []).some((n) => /ALLOWED_HOSTS/.test(n)), JSON.stringify(h.notes));
  } finally {
    console.warn = realWarn;
    await s.close();
  }
  // With ALLOWED_HOSTS, PUBLIC_ORIGIN's own name is answered too.
  const u = await start({ allowedHosts: ['envelo.example.net'], publicOrigin: 'https://budget.example.com' });
  try {
    assert.equal(statusOf(await requestFor(u.base, 'budget.example.com', '/')), 200);
    assert.equal(statusOf(await requestFor(u.base, 'envelo.example.net', '/')), 200);
    assert.equal(statusOf(await requestFor(u.base, 'rebind.attacker.example', '/')), 403);
  } finally {
    await u.close();
  }
  // A name that cannot be one stops startup, naming the setting.
  for (const bad of [['budget.example.com/app'], ['*.example.com'], ['two words']]) {
    assert.throws(() => createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-')), publicDir: ROOT, allowedHosts: bad }), /^Error: ALLOWED_HOSTS /);
  }
  // Without ALLOWED_HOSTS every name is answered as before, and the health details say so.
  const t = await start();
  try {
    assert.equal(statusOf(await requestFor(t.base, 'rebind.attacker.example:3000', '/')), 200);
    const h = await (await fetch(`${t.base}/api/health`)).json();
    assert.ok(h.notes.some((n) => /ALLOWED_HOSTS is not set/.test(n) && /any host name/.test(n)), JSON.stringify(h.notes));
    // Only the machine itself sees the notes.
    assert.deepEqual(Object.keys(await healthFrom(t.base, '203.0.113.7')).sort(), ['ok', 'version']);
  } finally {
    await t.close();
  }
});

// /api/health as another machine sees it.
async function healthFrom(base, remote) {
  const s = await startFrom(remote);
  try {
    return await (await fetch(`${s.base}/api/health`)).json();
  } finally {
    await s.close();
  }
}

test('TRUST_PROXY=1 while listening on every address: a warning at startup and in the health details', async () => {
  const realWarn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(' '));
  const listen = async (options, host) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-'));
    const server = createApp({ dataDir, publicDir: ROOT, registration: 'open', ...options });
    await new Promise((resolve) => server.listen(0, host, resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const h = await (await fetch(`${base}/api/health`)).json();
    await new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
    return h;
  };
  try {
    const open = await listen({ trustProxy: true }, '0.0.0.0');
    const note = open.notes.find((n) => /TRUST_PROXY=1/.test(n));
    assert.ok(note, JSON.stringify(open.notes));
    assert.match(note, /sign-in limits/);
    assert.match(note, /TRUST_PROXY=<the proxy's IP address>/);
    assert.equal(warned.filter((w) => /TRUST_PROXY=1/.test(w)).length, 1);
    assert.match(warned.find((w) => /TRUST_PROXY=1/.test(w)), /^Warning: /);
    // A list of proxies, no trust at all, or only this machine listening: nothing to warn about.
    for (const [options, host] of [[{ trustProxy: ['10.0.0.5'] }, '0.0.0.0'], [{}, '0.0.0.0'], [{ trustProxy: true }, '127.0.0.1']]) {
      const h = await listen(options, host);
      assert.ok(!h.notes.some((n) => /TRUST_PROXY=1/.test(n)), `${JSON.stringify(options)} on ${host}: ${JSON.stringify(h.notes)}`);
    }
    assert.equal(warned.filter((w) => /TRUST_PROXY/.test(w)).length, 1);
  } finally {
    console.warn = realWarn;
  }
});

test('after a restore set the old backups aside, starting up takes today\'s copy, so health shows a backup', async () => {
  const s = await start();
  await client(s.base)('POST', '/api/register', { email: 'restored@example.com', password: 'longenough1' });
  await s.close();
  // What `envelo restore` leaves: the data, but none of the old daily copies.
  fs.rmSync(path.join(s.dataDir, 'backups'), { recursive: true });
  const data = fs.readFileSync(path.join(s.dataDir, 'db.json'));
  const s2 = await startOn(s.dataDir);
  try {
    const today = new Date().toISOString().slice(0, 10);
    assert.ok(fs.readFileSync(path.join(s.dataDir, 'backups', `db-${today}.json`)).equals(data));
    const h = await (await fetch(`${s2.base}/api/health`)).json();
    assert.ok(h.lastBackupAt, JSON.stringify(h));
    assert.ok(h.backupAgeHours < 1);
  } finally {
    await s2.close();
  }
  // A new install has nothing to copy yet.
  const fresh = await start();
  try {
    assert.equal(fs.existsSync(path.join(fresh.dataDir, 'backups')), false);
  } finally {
    await fresh.close();
  }
});

test('bad settings stop the server with a plain message that names the setting, and no stack trace', async () => {
  const { spawnSync, spawn } = require('node:child_process');
  const serverJs = path.join(ROOT, 'server', 'server.js');
  const runWith = (env, dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-'))) => {
    const r = spawnSync(process.execPath, [serverJs], { env: { ...process.env, DATA_DIR: dataDir, HOST: '127.0.0.1', PORT: '0', KEY_FILE: '', TRUST_PROXY: '', PUBLIC_ORIGIN: '', ALLOWED_HOSTS: '', ...env }, encoding: 'utf8', timeout: 15000 });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const cases = [
    [{ PORT: 'abc' }, /PORT/],
    [{ PORT: '0' }, /PORT/],
    [{ PORT: '70000' }, /PORT/],
    [{ PORT: '80.5' }, /PORT/],
    [{ PORT: '3000', HOST: '192.0.2.1' }, /HOST=192\.0\.2\.1/],
    [{ PORT: '3000', TRUST_PROXY: 'yes' }, /TRUST_PROXY/],
    [{ PORT: '3000', PUBLIC_ORIGIN: 'nonsense' }, /PUBLIC_ORIGIN/],
    [{ PORT: '3000', ALLOWED_HOSTS: 'budget.example.com, two words' }, /ALLOWED_HOSTS/],
  ];
  for (const [env, message] of cases) {
    const r = runWith(env);
    assert.equal(r.code, 1, `${JSON.stringify(env)}: ${r.out}`);
    assert.match(r.out, message, JSON.stringify(env));
    assert.doesNotMatch(r.out, /^\s+at /m, `${JSON.stringify(env)} printed a stack trace: ${r.out}`);
  }
  // A damaged data file: its own message, no stack.
  const damaged = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-'));
  fs.writeFileSync(path.join(damaged, 'db.json'), '{ not json');
  const d = runWith({ PORT: '3000' }, damaged);
  assert.equal(d.code, 1);
  assert.match(d.out, /db\.json/);
  assert.doesNotMatch(d.out, /^\s+at /m);
  // A port in use is named as such.
  const busy = require('node:net').createServer();
  await new Promise((resolve) => busy.listen(0, '127.0.0.1', resolve));
  try {
    const port = String(busy.address().port);
    const child = spawn(process.execPath, [serverJs], { env: { ...process.env, DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-')), HOST: '127.0.0.1', PORT: port, KEY_FILE: '', TRUST_PROXY: '', PUBLIC_ORIGIN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    const code = await new Promise((resolve) => child.on('exit', resolve));
    clearTimeout(timer);
    assert.equal(code, 1, out);
    assert.match(out, new RegExp(`PORT=${port}`));
    assert.match(out, /already in use/);
    assert.doesNotMatch(out, /^\s+at /m);
  } finally {
    busy.close();
  }
});

test('PUBLIC_ORIGIN alone refuses no host name: behind a proxy that rewrites Host, every request is answered as in 0.4.1', async () => {
  const s = await start({ publicOrigin: 'https://budget.example.com', trustProxy: ['127.0.0.1'] });
  try {
    // nginx `proxy_pass http://envelo-ct.home.example.net:3000` (with and
    // without X-Forwarded-Host), Apache without ProxyPreserveHost, a second
    // public name, a Tailscale name, a router's `.home` name.
    const cases = [
      ['envelo-ct.home.example.net:3000', 'X-Forwarded-Host: budget.example.com\r\nX-Forwarded-For: 203.0.113.9\r\n'],
      ['envelo-ct.home.example.net:3000', 'X-Forwarded-For: 203.0.113.9\r\n'],
      ['www.budget.example.com', ''],
      ['envelo.tail1234.ts.net', ''],
      ['envelo.home:3000', ''],
    ];
    for (const [host, headers] of cases) {
      assert.equal(statusOf(await requestFor(s.base, host, '/', { headers })), 200, `GET / for ${host} ${headers}`);
      assert.equal(statusOf(await requestFor(s.base, host, '/api/registration', { headers })), 200, `GET /api/registration for ${host} ${headers}`);
    }
    // Signing up through the proxy works: the Origin is PUBLIC_ORIGIN whatever Host the proxy passes on.
    const body = JSON.stringify({ email: 'first@example.com', password: 'longenough1' });
    const reg = await requestFor(s.base, 'envelo-ct.home.example.net:3000', '/api/register', {
      method: 'POST', body, headers: 'Content-Type: application/json\r\nOrigin: https://budget.example.com\r\nX-Forwarded-For: 203.0.113.9\r\n',
    });
    assert.equal(statusOf(reg), 201, reg.split('\r\n')[0]);
    // The health details suggest ALLOWED_HOSTS, the setting that refuses other names.
    const h = await (await fetch(`${s.base}/api/health`)).json();
    const note = h.notes.find((n) => /ALLOWED_HOSTS is not set/.test(n));
    assert.ok(note, JSON.stringify(h.notes));
    assert.match(note, /DNS rebinding/);
    assert.match(note, /ALLOWED_HOSTS=budget\.example\.com/);
  } finally {
    await s.close();
  }
});

test('with ALLOWED_HOSTS set, a proxy in the TRUST_PROXY list may name the host in X-Forwarded-Host; with TRUST_PROXY=1 that header is not believed', async () => {
  const realWarn = console.warn;
  console.warn = () => {};
  const upstream = 'envelo-ct.home.example.net:3000';
  const forwarded = (name) => `X-Forwarded-Host: ${name}\r\nX-Forwarded-For: 203.0.113.9\r\n`;
  try {
    // The tests connect from 127.0.0.1: the listed proxy.
    const s = await start({ allowedHosts: ['budget.example.com'], trustProxy: ['127.0.0.1'] });
    try {
      for (const name of ['budget.example.com', 'Budget.Example.com.:443', 'rebind.attacker.example, budget.example.com']) {
        assert.equal(statusOf(await requestFor(s.base, upstream, '/', { headers: forwarded(name) })), 200, `X-Forwarded-Host: ${name}`);
        assert.equal(statusOf(await requestFor(s.base, upstream, '/api/registration', { headers: forwarded(name) })), 200, `X-Forwarded-Host: ${name}`);
      }
      // The name the proxy passes on is not listed, or the nearest proxy (the last name) says another one.
      for (const name of ['rebind.attacker.example', 'budget.example.com, rebind.attacker.example']) {
        assert.equal(statusOf(await requestFor(s.base, upstream, '/', { headers: forwarded(name) })), 403, `X-Forwarded-Host: ${name}`);
      }
      assert.equal(statusOf(await requestFor(s.base, upstream, '/')), 403, 'no X-Forwarded-Host');
      // A listed Host needs no X-Forwarded-Host.
      assert.equal(statusOf(await requestFor(s.base, 'budget.example.com', '/', { headers: forwarded('rebind.attacker.example') })), 200);
    } finally {
      await s.close();
    }
    // TRUST_PROXY=1, or a list without this address: anyone could send the header.
    for (const trustProxy of [true, ['10.0.0.5'], false]) {
      const t = await start({ allowedHosts: ['budget.example.com'], trustProxy });
      try {
        assert.equal(statusOf(await requestFor(t.base, upstream, '/', { headers: forwarded('budget.example.com') })), 403, `TRUST_PROXY ${JSON.stringify(trustProxy)}`);
        assert.equal(statusOf(await requestFor(t.base, 'budget.example.com', '/')), 200);
      } finally {
        await t.close();
      }
    }
  } finally {
    console.warn = realWarn;
  }
});

test('with ALLOWED_HOSTS set, a listed proxy\'s X-Forwarded-Host must itself be listed: a local name, an IP or an empty value does not let another Host through', async () => {
  const realWarn = console.warn;
  console.warn = () => {};
  const upstream = 'envelo-ct.home.example.net:3000';
  try {
    const s = await start({ allowedHosts: ['budget.example.com'], publicOrigin: 'https://own.example.org', trustProxy: ['127.0.0.1'] });
    try {
      for (const name of ['envelo', '127.0.0.1', '', 'localhost', 'budget.example.com, envelo']) {
        const headers = `X-Forwarded-Host: ${name}\r\nX-Forwarded-For: 203.0.113.9\r\n`;
        assert.equal(statusOf(await requestFor(s.base, upstream, '/', { headers })), 403, `X-Forwarded-Host: "${name}"`);
        assert.equal(statusOf(await requestFor(s.base, upstream, '/api/registration', { headers })), 403, `X-Forwarded-Host: "${name}"`);
      }
      // A listed name, or PUBLIC_ORIGIN's, still passes.
      for (const name of ['budget.example.com', 'own.example.org']) {
        const headers = `X-Forwarded-Host: ${name}\r\nX-Forwarded-For: 203.0.113.9\r\n`;
        assert.equal(statusOf(await requestFor(s.base, upstream, '/', { headers })), 200, `X-Forwarded-Host: "${name}"`);
      }
      // The Host header keeps its own rules: a local name or an IP there passes.
      for (const host of ['envelo:3000', '127.0.0.1']) {
        assert.equal(statusOf(await requestFor(s.base, host, '/', { headers: 'X-Forwarded-Host: rebind.attacker.example\r\n' })), 200, `Host: ${host}`);
      }
    } finally {
      await s.close();
    }
  } finally {
    console.warn = realWarn;
  }
});

// ---- 0.4.2: CO-12, the CRM on the server's own network ----
// A lookup with made-up names (no DNS needed); `names` can change between calls.
const fakeDns = (names) => (hostname, options, callback) => {
  const address = names[hostname];
  if (!address) return require('node:dns').lookup(hostname, options, callback);
  return options && options.all ? callback(null, [{ address, family: 4 }]) : callback(null, address, 4);
};
const LAN_REFUSED = /on Envelo's own network.*CRM_LOCAL_NETWORK=everyone in \/etc\/envelo\/envelo\.env/;
// db.json as the server keeps it (decrypted), and written back.
function readDbJson(dataDir) {
  const store = require('../server/secure-store.js');
  const key = Buffer.from(fs.readFileSync(path.join(dataDir, 'secret.key'), 'utf8').trim(), 'base64');
  return JSON.parse(store.decrypt(key, fs.readFileSync(path.join(dataDir, 'db.json')), { context: 'envelo:db' }));
}
function writeDbJson(dataDir, db) {
  const store = require('../server/secure-store.js');
  const key = Buffer.from(fs.readFileSync(path.join(dataDir, 'secret.key'), 'utf8').trim(), 'base64');
  fs.writeFileSync(path.join(dataDir, 'db.json'), store.encrypt(key, Buffer.from(JSON.stringify(db)), 'envelo:db'));
}
// Only the CRM notes: the setup notes (ALLOWED_HOSTS, TRUST_PROXY) are tested on their own.
const healthNotes = async (base) => ((await client(base)('GET', '/api/health')).body.notes || []).filter((n) => /CRM/.test(n));

test('CRM on the local network: with open sign-up, a new account other than the owner may not use it, by address or by name (CO-12)', async () => {
  const names = { 'crm.example.test': '127.0.0.1', 'crm.example.com': '203.0.113.7', 'moves.example.com': '203.0.113.8' };
  const t = await crmSetup({ crmLookup: fakeDns(names) });
  try {
    const port = new URL(t.crm.url).port;
    // The owner (the first account): the LAN CRM keeps working, by address or by a name for it.
    assert.equal((await t.call('PUT', '/api/crm', { url: 'http://192.168.1.65:8080', token: CRM_TOKEN })).status, 200);
    assert.equal((await t.connect()).status, 200);
    const own = await t.call('POST', '/api/crm/sync');
    assert.equal(own.body.lastError, null);
    assert.equal(own.body.documentCount, 2);
    assert.equal((await t.connect(`http://crm.example.test:${port}`)).status, 200);
    assert.equal((await t.call('POST', '/api/crm/sync')).body.lastError, null);
    // `envelo health` says so, and names the setting.
    assert.ok((await healthNotes(t.s.base)).some((n) => /open/.test(n) && /CRM_LOCAL_NETWORK=everyone/.test(n)), 'a health note about the setting');

    const member = client(t.s.base);
    await member('POST', '/api/register', { email: 'member@example.com', password: 'longenough1' });
    const before = t.crm.requests.length;
    for (const url of [t.crm.url, `http://crm.example.test:${port}`, 'http://192.168.1.65:8080', 'http://10.1.2.3', 'http://172.20.0.5:9000',
      'http://169.254.169.254', 'http://100.64.0.1', 'http://0.0.0.0:8080', 'http://localhost:8080', 'http://crm.localhost', 'http://[::1]:8080',
      'http://[::ffff:192.168.1.65]:8080', 'http://[fd12:3456::1]', 'http://[fe80::1]', 'http://[64:ff9b::a00:1]', 'https://127.1.2.3']) {
      const put = await member('PUT', '/api/crm', { url, token: CRM_TOKEN });
      assert.equal(put.status, 403, url);
      assert.match(put.body.error, LAN_REFUSED, url);
    }
    assert.equal((await member('GET', '/api/crm')).body.configured, false);
    // A public address is fine. A name that moves to the local network afterwards is refused
    // when syncing, before anything is sent to it.
    assert.equal((await member('PUT', '/api/crm', { url: 'https://crm.example.com', token: CRM_TOKEN })).status, 200);
    assert.equal((await member('PUT', '/api/crm', { url: `http://moves.example.com:${port}`, token: CRM_TOKEN })).status, 200);
    names['moves.example.com'] = '127.0.0.1';
    const sync = await member('POST', '/api/crm/sync');
    assert.match(sync.body.lastError, LAN_REFUSED);
    assert.equal(sync.body.documentCount, 0);
    assert.equal(t.crm.requests.length, before, 'nothing reached the CRM on 127.0.0.1');
    // The owner's own sync is untouched.
    assert.equal((await t.call('POST', '/api/crm/sync')).body.lastError, null);
  } finally {
    await t.close();
  }
});

test('CRM on the local network: invite-only sign-up keeps 0.4.1, CRM_LOCAL_NETWORK=everyone allows it, =owner limits it (CO-12)', async () => {
  assert.throws(() => createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-')), publicDir: ROOT, crmLocalNetwork: 'anyone' }), /CRM_LOCAL_NETWORK must be "owner" or "everyone"/);
  // Invite-only, the setting unset: every account was invited, so any of them may (as in 0.4.1).
  const t = await crmSetup({ registration: 'invite' });
  const invited = async (email) => {
    const token = inviteToken((await t.call('POST', '/api/invites', { email })).body);
    const c = client(t.s.base);
    assert.equal((await c('POST', '/api/register', { email, password: 'longenough1', invite: token })).status, 201);
    return c;
  };
  try {
    assert.deepEqual(await healthNotes(t.s.base), []);
    const friend = await invited('friend@example.com');
    assert.equal((await friend('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 200);
    assert.equal((await friend('POST', '/api/crm/sync')).body.documentCount, 2);
    await t.s.close();
    // CRM_LOCAL_NETWORK=owner: only the owner and the accounts kept from before 0.4.2.
    t.s = await startOn(t.s.dataDir, { registration: 'invite', crmLocalNetwork: 'owner' });
    const owner = client(t.s.base);
    await owner('POST', '/api/login', { email: OWNER, password: 'longenough1' });
    assert.equal((await owner('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 200);
    const again = client(t.s.base);
    await again('POST', '/api/login', { email: 'friend@example.com', password: 'longenough1' });
    assert.match((await again('POST', '/api/crm/sync')).body.lastError, LAN_REFUSED);
    assert.equal((await again('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 403);
    assert.deepEqual(await healthNotes(t.s.base), []);
    await t.s.close();
    // Sign-up opened later (as `envelo registration open` does), the setting unset: the invited
    // account had no CRM when 0.4.2 first ran, so it may no longer; `envelo health` says why.
    writeDbJson(t.s.dataDir, { ...readDbJson(t.s.dataDir), registration: 'open' });
    t.s = await startOn(t.s.dataDir);
    const opened = client(t.s.base);
    await opened('POST', '/api/login', { email: 'friend@example.com', password: 'longenough1' });
    assert.match((await opened('POST', '/api/crm/sync')).body.lastError, LAN_REFUSED);
    assert.equal((await healthNotes(t.s.base)).length, 1);
    await t.s.close();
    // CRM_LOCAL_NETWORK=everyone, with open sign-up: any account.
    t.s = await startOn(t.s.dataDir, { crmLocalNetwork: 'everyone' });
    const back = client(t.s.base);
    await back('POST', '/api/login', { email: 'friend@example.com', password: 'longenough1' });
    assert.equal((await back('POST', '/api/crm/sync')).body.lastError, null);
    const anyone = client(t.s.base);
    assert.equal((await anyone('POST', '/api/register', { email: 'new@example.com', password: 'longenough1' })).status, 201);
    assert.equal((await anyone('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 200);
    assert.equal((await anyone('POST', '/api/crm/sync')).body.documentCount, 2);
    assert.deepEqual(await healthNotes(t.s.base), []);
  } finally {
    await t.close();
  }
});

test('CRM on the local network: an account that had a CRM when 0.4.2 first ran keeps it for good (CO-12)', async () => {
  // Data as 0.4.1 left it: a second account (the company login) with a CRM on 127.0.0.1, synced,
  // and a third account with no CRM. Sign-up is open.
  const t = await crmSetup({ crmLocalNetwork: 'everyone' });
  try {
    await t.connect();
    const company = client(t.s.base);
    await company('POST', '/api/register', { email: 'company@example.com', password: 'longenough1' });
    assert.equal((await company('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 200);
    assert.equal((await company('POST', '/api/crm/sync')).body.documentCount, 2);
    await client(t.s.base)('POST', '/api/register', { email: 'late@example.com', password: 'longenough1' });
    await t.s.close();
    const db = readDbJson(t.s.dataDir);
    delete db.crmKept; // 0.4.1 had no such list
    writeDbJson(t.s.dataDir, db);

    // 0.4.2 with the setting unset: the company login keeps its LAN CRM through disconnecting,
    // a new token, another LAN address and a purge; the late account may not use one.
    t.s = await startOn(t.s.dataDir);
    const login = async (email) => {
      const c = client(t.s.base);
      assert.equal((await c('POST', '/api/login', { email, password: 'longenough1' })).status, 200);
      return c;
    };
    let co = await login('company@example.com');
    assert.equal((await co('POST', '/api/crm/sync')).body.lastError, null);
    assert.equal((await co('DELETE', '/api/crm')).status, 200);
    assert.equal((await co('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 200);
    assert.equal((await co('PUT', '/api/crm', { url: t.crm.url, token: `${CRM_TOKEN}-new` })).status, 200);
    assert.equal((await co('PUT', '/api/crm', { url: 'http://192.168.1.65:8080', token: CRM_TOKEN })).status, 200);
    assert.equal((await co('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 200);
    assert.equal((await co('DELETE', '/api/crm?purge=1')).status, 200);
    assert.equal((await co('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 200);
    const synced = await co('POST', '/api/crm/sync');
    assert.equal(synced.body.lastError, null);
    assert.equal(synced.body.documentCount, 2);
    const late = await login('late@example.com');
    assert.equal((await late('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 403);
    await t.s.close();
    assert.deepEqual(readDbJson(t.s.dataDir).crmKept.map((k) => k.email), [OWNER, 'company@example.com']);

    // Kept for good: after a restart, and with CRM_LOCAL_NETWORK=owner too.
    t.s = await startOn(t.s.dataDir, { crmLocalNetwork: 'owner' });
    co = await login('company@example.com');
    assert.equal((await co('PUT', '/api/crm', { url: 'http://192.168.1.65:8080', token: CRM_TOKEN })).status, 200);
    assert.equal((await (await login('late@example.com'))('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 403);
    // A deleted account's place is not passed on to a new account with the same email.
    assert.equal((await co('POST', '/api/account/delete', { password: 'longenough1' })).status, 200);
    const reborn = client(t.s.base);
    assert.equal((await reborn('POST', '/api/register', { email: 'company@example.com', password: 'longenough1' })).status, 201);
    assert.equal((await reborn('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 403);
  } finally {
    await t.close();
  }
});

test('CRM on the local network: a CRM 0.4.1 saved after a rollback, or in a restored copy, is kept; a new account with a deleted one\'s email is not (CO-12, m3)', async () => {
  // To set up, every account may: the owner, the company login and x connect the CRM on 127.0.0.1.
  const t = await crmSetup({ crmLocalNetwork: 'everyone' });
  const as041 = (f) => ({ ...f, crm: { url: f.crm.url, token: f.crm.token } }); // a connection as 0.4.1 saves it
  try {
    await t.connect();
    const company = client(t.s.base);
    await company('POST', '/api/register', { email: 'company@example.com', password: 'longenough1' });
    assert.equal((await company('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 200);
    const x = client(t.s.base);
    await x('POST', '/api/register', { email: 'x@example.com', password: 'longenough1' });
    assert.equal((await x('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 200);
    await t.s.close();
    // Data as 0.4.1 left it: the owner and the company login have a CRM; x has none yet.
    const db = readDbJson(t.s.dataDir);
    const xLater = as041(db.finance['x@example.com']);
    delete db.finance['x@example.com'];
    for (const email of Object.keys(db.finance)) db.finance[email] = as041(db.finance[email]);
    delete db.crmKept;
    delete db.owner;
    writeDbJson(t.s.dataDir, db);

    // 0.4.2 (open sign-up, the setting unset) runs and saves its list.
    t.s = await startOn(t.s.dataDir);
    const login = async (email) => {
      const c = client(t.s.base);
      assert.equal((await c('POST', '/api/login', { email, password: 'longenough1' })).status, 200);
      return c;
    };
    assert.equal((await (await login('company@example.com'))('POST', '/api/crm/sync')).body.lastError, null);
    assert.equal((await (await login('x@example.com'))('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 403);
    await t.s.close();
    assert.equal(readDbJson(t.s.dataDir).crmKept.length, 2);

    // Rolled back to 0.4.1 (update does that when its health check fails, and keeps db.json),
    // which keeps the list as it is: x connects the CRM on 127.0.0.1, and the company login is
    // deleted and its email registered again by someone else.
    const back = readDbJson(t.s.dataDir);
    back.finance['x@example.com'] = xLater;
    delete back.finance['company@example.com'];
    const { 'company@example.com': gone, ...others } = back.users;
    back.users = { ...others, 'company@example.com': { ...gone, createdAt: new Date(Date.parse(gone.createdAt) + 60000).toISOString() } };
    writeDbJson(t.s.dataDir, back);
    const copy = fs.readFileSync(path.join(t.s.dataDir, 'db.json')); // a daily copy made under 0.4.1

    // Updated again: x keeps its CRM, as 0.4.1 let it; the new company@ does not inherit the old one's place.
    t.s = await startOn(t.s.dataDir);
    const x2 = await login('x@example.com');
    const synced = await x2('POST', '/api/crm/sync');
    assert.equal(synced.body.lastError, null);
    assert.equal(synced.body.documentCount, 2);
    assert.equal((await x2('PUT', '/api/crm', { url: 'http://192.168.1.65:8080', token: CRM_TOKEN })).status, 200);
    assert.equal((await (await login('company@example.com'))('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 403);
    await t.s.close();
    assert.deepEqual(readDbJson(t.s.dataDir).crmKept.map((k) => k.email).sort(), [OWNER, 'x@example.com']);

    // Restoring the copy made under 0.4.1 (envelo restore puts back db.json only): the same,
    // also with CRM_LOCAL_NETWORK=owner.
    fs.writeFileSync(path.join(t.s.dataDir, 'db.json'), copy);
    t.s = await startOn(t.s.dataDir, { crmLocalNetwork: 'owner' });
    assert.equal((await (await login('x@example.com'))('PUT', '/api/crm', { url: t.crm.url, token: `${CRM_TOKEN}-new` })).status, 200);
    assert.equal((await (await login('company@example.com'))('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN })).status, 403);
  } finally {
    await t.close();
  }
});

test('CRM on the local network: the owner is recorded once, and when that account is deleted nobody takes its place (CO-12)', async () => {
  const t = await crmSetup(); // open sign-up, the setting unset; OWNER is the first account
  const login = async (email) => {
    const c = client(t.s.base);
    assert.equal((await c('POST', '/api/login', { email, password: 'longenough1' })).status, 200);
    return c;
  };
  const lan = (c) => c('PUT', '/api/crm', { url: t.crm.url, token: CRM_TOKEN }).then((r) => r.status);
  try {
    await client(t.s.base)('POST', '/api/register', { email: 'member@example.com', password: 'longenough1' });
    await t.s.close();
    // Data from 0.4.1 has no owner: the first account is recorded the first time 0.4.2 loads it.
    const db = readDbJson(t.s.dataDir);
    delete db.owner;
    writeDbJson(t.s.dataDir, db);
    t.s = await startOn(t.s.dataDir);
    assert.equal(await lan(await login('member@example.com')), 403);
    const owner = await login(OWNER);
    assert.equal(await lan(owner), 200);
    await t.s.close();
    const before = fs.readFileSync(path.join(t.s.dataDir, 'db.json'));

    // The owner deletes their account: the member is now the oldest one, but not the owner;
    // nor is anyone who signs up later, with that email or another.
    t.s = await startOn(t.s.dataDir);
    assert.equal((await (await login(OWNER))('POST', '/api/account/delete', { password: 'longenough1' })).status, 200);
    assert.equal(await lan(await login('member@example.com')), 403);
    for (const email of ['stranger@example.com', OWNER]) {
      const c = client(t.s.base);
      assert.equal((await c('POST', '/api/register', { email, password: 'longenough1' })).status, 201);
      assert.equal(await lan(c), 403, email);
    }
    await t.s.close();
    t.s = await startOn(t.s.dataDir);
    assert.equal(await lan(await login('member@example.com')), 403);
    await t.s.close();
    // The setting still applies.
    t.s = await startOn(t.s.dataDir, { crmLocalNetwork: 'everyone' });
    assert.equal(await lan(await login('member@example.com')), 200);
    await t.s.close();

    // 0.4.1 (after a rollback) deleted the owner and someone registered that email again: not the owner.
    fs.writeFileSync(path.join(t.s.dataDir, 'db.json'), before);
    const back = readDbJson(t.s.dataDir);
    const { [OWNER]: gone, ...others } = back.users;
    back.users = { ...others, [OWNER]: { ...gone, createdAt: new Date(Date.parse(gone.createdAt) + 60000).toISOString() } };
    delete back.finance[OWNER];
    writeDbJson(t.s.dataDir, back);
    t.s = await startOn(t.s.dataDir);
    assert.equal(await lan(await login(OWNER)), 403);
    assert.equal(await lan(await login('member@example.com')), 403);
  } finally {
    await t.close();
  }
});

test('restarts of an idle Envelo take no startup copy, so they never push older, different daily copies out; a changed db.json still gets one (FINAL SERVER m2)', async () => {
  const s = await start();
  await client(s.base)('POST', '/api/register', { email: 'idle@example.com', password: 'longenough1' });
  await s.close();
  const backups = path.join(s.dataDir, 'backups');
  const dbFile = path.join(s.dataDir, 'db.json');
  const today = new Date().toISOString().slice(0, 10);
  // Fourteen daily copies from before today, all taken after the last save (nothing changed since).
  fs.rmSync(backups, { recursive: true });
  fs.mkdirSync(backups);
  const saved = Date.now() / 1000 - 30 * 86400;
  fs.utimesSync(dbFile, saved, saved);
  const days = Array.from({ length: 14 }, (_, i) => new Date(Date.now() - (20 - i) * 86400000).toISOString().slice(0, 10));
  for (const [i, day] of days.entries()) {
    const copy = path.join(backups, `db-${day}.json`);
    fs.writeFileSync(copy, `copy ${i}`); // each one different: the oldest holds what was there before a mistake
    fs.utimesSync(copy, saved + 60 + i, saved + 60 + i);
  }
  const listed = () => fs.readdirSync(backups).sort();
  const before = listed();
  for (let restart = 0; restart < 2; restart++) {
    const again = await startOn(s.dataDir);
    await again.close();
  }
  assert.deepEqual(listed(), before, 'an idle restart took a copy and pushed the oldest one out');
  // db.json changed after the newest copy (a restored one, or a save after it): today's copy is taken.
  const later = saved + 3600;
  fs.utimesSync(dbFile, later, later);
  const s3 = await startOn(s.dataDir);
  await s3.close();
  assert.ok(fs.readFileSync(path.join(backups, `db-${today}.json`)).equals(fs.readFileSync(dbFile)));
  assert.equal(listed().length, 14);
});

test('a CRM_LOCAL_NETWORK other than owner or everyone still counts as owner, with one warning at startup and a health note naming it (FINAL SERVER m5)', async () => {
  const { spawn } = require('node:child_process');
  const serverJs = path.join(ROOT, 'server', 'server.js');
  const freePort = async () => {
    const probe = require('node:net').createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address();
    await new Promise((resolve) => probe.close(resolve));
    return String(port);
  };
  // The real start: the setting as written in envelo.env.
  const run = async (value) => {
    const port = await freePort();
    const child = spawn(process.execPath, [serverJs], {
      env: { ...process.env, DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-test-')), HOST: '127.0.0.1', PORT: port, KEY_FILE: '', TRUST_PROXY: '', PUBLIC_ORIGIN: '', ALLOWED_HOSTS: 'budget.example.com', REGISTRATION: 'invite', CRM_LOCAL_NETWORK: value },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    const exited = new Promise((resolve) => child.on('exit', resolve));
    try {
      const t0 = Date.now();
      while (!/listening/.test(out) && child.exitCode === null && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 50));
      assert.match(out, /listening/, `CRM_LOCAL_NETWORK=${JSON.stringify(value)} did not start: ${out}`);
      const h = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
      return { out, notes: (h.notes || []).filter((n) => /CRM_LOCAL_NETWORK/.test(n)) };
    } finally {
      child.kill('SIGTERM');
      await exited;
    }
  };
  for (const typo of ['everyon', 'yes', '1']) {
    const r = await run(typo);
    const warnings = r.out.split('\n').filter((l) => /^Warning:/.test(l));
    assert.equal(warnings.length, 1, r.out);
    assert.ok(warnings[0].includes(`CRM_LOCAL_NETWORK="${typo}"`), warnings[0]);
    assert.match(warnings[0], /counts as owner/);
    assert.equal(r.notes.length, 1, JSON.stringify(r.notes));
    assert.ok(r.notes[0].includes(`CRM_LOCAL_NETWORK="${typo}"`) && /systemctl restart envelo/.test(r.notes[0]), r.notes[0]);
  }
  // The values it knows, in any case and with spaces around: no warning, no note (invite-only sign-up).
  for (const fine of [' Everyone ', 'OWNER', '']) {
    const r = await run(fine);
    assert.doesNotMatch(r.out, /Warning/, `${JSON.stringify(fine)}: ${r.out}`);
    assert.deepEqual(r.notes, [], JSON.stringify(fine));
  }
  // It fails closed: the mistyped value limits a LAN CRM to the owner, and the refusal says how to restart.
  const t = await crmSetup({ registration: 'invite', crmLocalNetwork: 'owner', crmLocalNetworkBad: 'everyon' });
  try {
    const member = client(t.s.base);
    const token = inviteToken((await t.call('POST', '/api/invites', { email: 'member@example.com' })).body);
    assert.equal((await member('POST', '/api/register', { email: 'member@example.com', password: 'longenough1', invite: token })).status, 201);
    const put = await member('PUT', '/api/crm', { url: 'http://192.168.1.65:8080', token: CRM_TOKEN });
    assert.equal(put.status, 403);
    assert.match(put.body.error, LAN_REFUSED);
    assert.match(put.body.error, /then run: systemctl restart envelo/);
  } finally {
    await t.close();
  }
});
