const test = require('node:test');
const assert = require('node:assert/strict');
const { startFakeCrm } = require('../scripts/fake-crm.js');
const { demoFinanceDocs } = require('../scripts/demo-finance.js');

const TODAY = '2026-12-09';
const get = (crm, path, token = 'tok') =>
  fetch(crm.url + path, { headers: { authorization: `Bearer ${token}` } });

async function pullAll(crm, since) {
  const out = [];
  let cursor = since;
  for (let i = 0; i < 100; i++) {
    const r = await get(crm, `/api/finance/feed?limit=500${cursor ? '&since=' + encodeURIComponent(cursor) : ''}`);
    const j = await r.json();
    out.push(...j.documents);
    cursor = j.cursor;
    if (!j.has_more) return { docs: out, cursor };
  }
  throw new Error('too many pages');
}

test('pagination covers every document exactly once', async () => {
  const docs = demoFinanceDocs({ today: TODAY });
  const crm = await startFakeCrm({ token: 'tok', docs, pageSize: 7 });
  try {
    const { docs: got } = await pullAll(crm);
    assert.equal(got.length, docs.length);
    assert.equal(new Set(got.map((d) => d.id)).size, docs.length);
    const ats = got.map((d) => d.updated_at);
    assert.deepEqual(ats, ats.slice().sort());
  } finally { await crm.close(); }
});

test('since cursor returns only newer documents', async () => {
  const docs = demoFinanceDocs({ today: TODAY });
  const crm = await startFakeCrm({ token: 'tok', docs, pageSize: 10 });
  try {
    const first = await pullAll(crm);
    assert.equal((await pullAll(crm, first.cursor)).docs.length, 0);
    const changed = { ...docs[0], status: 'void', updated_at: '2026-12-09T23:00:00.000Z' };
    crm.setDocs([changed, ...docs.slice(1)]);
    const next = await pullAll(crm, first.cursor);
    assert.deepEqual(next.docs.map((d) => d.id), [changed.id]);
    assert.equal(next.docs[0].status, 'void');
  } finally { await crm.close(); }
});

test('bad or missing token gets 401, health works, failNext simulates errors', async () => {
  const crm = await startFakeCrm({ token: 'tok', docs: demoFinanceDocs({ today: TODAY }) });
  try {
    assert.equal((await get(crm, '/api/finance/feed', 'nope')).status, 401);
    assert.equal((await fetch(crm.url + '/api/finance/feed')).status, 401);
    assert.equal((await get(crm, '/api/finance/health', 'nope')).status, 401);
    const h = await (await get(crm, '/api/finance/health')).json();
    assert.ok(h.moloni.last_sync_at && h.shopify.last_sync_at);
    crm.failNext(503);
    assert.equal((await get(crm, '/api/finance/feed')).status, 503);
    assert.equal((await get(crm, '/api/finance/feed')).status, 200);
  } finally { await crm.close(); }
});

test('demo data is internally consistent', () => {
  const docs = demoFinanceDocs({ today: TODAY });
  assert.ok(docs.length >= 38 && docs.length <= 50);
  assert.equal(new Set(docs.map((d) => d.id)).size, docs.length);
  const rates = new Set();
  for (const d of docs) {
    for (const v of d.vat) {
      assert.equal(v.amount, Math.round(v.base * v.rate / 100), d.id);
      rates.add(v.rate);
    }
    assert.equal(d.net, d.vat.reduce((s, v) => s + v.base, 0), d.id);
    assert.equal(d.total, d.net + d.vat.reduce((s, v) => s + v.amount, 0), d.id);
    assert.ok(Number.isInteger(d.total) && Number.isInteger(d.paid_amount));
    assert.ok(d.paid_amount <= d.total);
    assert.ok(d.date <= TODAY && d.date >= '2026-06-01', d.id);
  }
  for (const r of [23, 13, 6]) assert.ok(rates.has(r));
  assert.ok(docs.some((d) => d.vat.some((v) => v.exemption_code === 'M07')));
  for (const s of ['open', 'partial', 'paid', 'void']) assert.ok(docs.some((d) => d.status === s), s);
  for (const k of ['sale_invoice', 'purchase_invoice', 'sale_credit_note', 'purchase_credit_note', 'payout', 'fee', 'refund']) assert.ok(docs.some((d) => d.kind === k), k);
  const unpaid = docs.filter((d) => ['open', 'partial'].includes(d.status) && d.due_date);
  assert.ok(unpaid.some((d) => d.due_date < TODAY), 'overdue');
  assert.ok(unpaid.some((d) => d.due_date >= TODAY && d.due_date <= '2026-12-16'), 'due soon');
});

test('demo data has no real-looking NIFs', () => {
  for (const d of demoFinanceDocs({ today: TODAY })) {
    assert.match(d.party.nif, /^5000\d{5}$/, d.id);
  }
});
