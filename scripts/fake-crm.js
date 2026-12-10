#!/usr/bin/env node
'use strict';
// Tiny fake CRM serving the finance feed contract, for developing Envelo's CRM connection.
//   node scripts/fake-crm.js [--port 8099] [--token devtoken] [--page 15]
// or: const { startFakeCrm } = require('./fake-crm'); const crm = await startFakeCrm({...});
const http = require('node:http');
const crypto = require('node:crypto');
const { demoFinanceDocs } = require('./demo-finance.js');

// Cursor = base64url("<updated_at>|<id>") of the last document returned. Ordering is
// (updated_at, id), so it is stable even when several documents share a timestamp.
const enc = (d) => Buffer.from(`${d.updated_at}|${d.id}`).toString('base64url');
function dec(c) {
  if (!c) return null;
  try {
    const s = Buffer.from(c, 'base64url').toString('utf8');
    const i = s.indexOf('|');
    if (i > 0 && !Number.isNaN(Date.parse(s.slice(0, i)))) return { at: s.slice(0, i), id: s.slice(i + 1) };
  } catch { /* fall through */ }
  if (!Number.isNaN(Date.parse(c))) return { at: new Date(c).toISOString(), id: '￿' }; // plain timestamp: strictly newer
  return undefined;
}
const cmp = (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function startFakeCrm({ port = 0, token = 'devtoken', docs, pageSize = 500, host = '127.0.0.1' } = {}) {
  let store = docs || demoFinanceDocs({ today: new Date().toISOString().slice(0, 10) });
  let failStatus = null;
  const key = (d) => ({ at: d.updated_at, id: d.id });
  const sorted = () => store.slice().sort((a, b) => cmp(key(a), key(b)));
  const send = (res, status, body) => {
    const s = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(s) });
    res.end(s);
  };
  const okToken = (h) => {
    const m = /^Bearer (.+)$/.exec(h || '');
    if (!m) return false;
    const a = crypto.createHash('sha256').update(m[1]).digest();
    const b = crypto.createHash('sha256').update(token).digest();
    return crypto.timingSafeEqual(a, b);
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (failStatus) { const s = failStatus; failStatus = null; return send(res, s, { error: 'simulated failure' }); }
    if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
    if (!okToken(req.headers.authorization)) return send(res, 401, { error: 'unauthorized' });
    // The CRM spec's shape: { moloni: {ok, last_sync, error}, shopify: {ok, last_sync, error}, documents }.
    if (u.pathname === '/api/finance/health') {
      const source = (src) => ({ ok: true, last_sync: store.filter((d) => d.source === src).map((d) => d.updated_at).sort().pop() || null, error: null });
      return send(res, 200, { moloni: source('moloni'), shopify: source('shopify'), documents: store.length });
    }
    if (u.pathname === '/api/finance/feed') {
      const since = u.searchParams.get('since');
      const after = since ? dec(since) : null;
      if (after === undefined) return send(res, 400, { error: 'bad cursor' });
      let limit = parseInt(u.searchParams.get('limit') || '500', 10);
      if (!(limit > 0)) limit = 500;
      limit = Math.min(limit, 500, pageSize);
      const rest = sorted().filter((d) => !after || cmp(key(d), after) > 0);
      const page = rest.slice(0, limit);
      const cursor = page.length ? enc(page[page.length - 1]) : (since || null);
      return send(res, 200, { cursor, has_more: rest.length > page.length, documents: page });
    }
    send(res, 404, { error: 'not found' });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      resolve({
        url: `http://${host}:${server.address().port}`,
        close: () => new Promise((r) => { server.close(() => r()); if (server.closeAllConnections) server.closeAllConnections(); }),
        setDocs: (d) => { store = d; },
        failNext: (status = 500) => { failStatus = status; },
      });
    });
  });
}

module.exports = { startFakeCrm };

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
  const port = parseInt(opt('port', '8099'), 10);
  const token = opt('token', 'devtoken');
  const pageSize = parseInt(opt('page', '15'), 10);
  startFakeCrm({ port, token, pageSize }).then((crm) => {
    console.log(`Fake CRM listening on ${crm.url} (page size ${pageSize})`);
    console.log('Connect Envelo: Settings > Connect the CRM');
    console.log(`  URL:   ${crm.url}`);
    console.log(`  Token: ${token}`);
    console.log(`Try:   curl -H 'Authorization: Bearer ${token}' '${crm.url}/api/finance/feed?limit=5'`);
  }, (e) => { console.error(e.message); process.exit(1); });
}
