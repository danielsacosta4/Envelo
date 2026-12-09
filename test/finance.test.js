const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../src/budget.js');
const F = require('../src/finance.js');

let seq = 0;
// Build a document from lines [{ rate, base }]: IVA per line is rounded to the cent.
function doc(kind, date, lines, o = {}) {
  const vat = lines.map((l) => ({ rate: l.rate, base: l.base, amount: Math.round((l.base * l.rate) / 100), ...(l.ex ? { exemption_code: l.ex } : {}) }));
  const net = lines.reduce((s, l) => s + l.base, 0);
  const total = net + vat.reduce((s, v) => s + v.amount, 0);
  const id = o.id || `moloni:D${++seq}`;
  return {
    id, source: 'moloni', kind, number: o.number || `FT 26/${seq}`, date, due_date: o.due_date === undefined ? date : o.due_date,
    party: o.party || { name: 'Cliente Lda', nif: '509123456', country: 'PT' }, currency: 'EUR',
    net, vat, total, status: 'open', paid_amount: 0, paid_at: null, updated_at: `${date}T10:00:00Z`, url: '', ...o.over,
  };
}

// ---- IVA: Q4 2026 worked by hand ----
// Sales (charged):
//   23%: 100000 -> 23000;  10000 -> 2300;  credit note 20000 -> -4600   = 20700
//   13%:  50000 -> 6500                                                  =  6500
//    6%:  20000 -> 1200                                                  =  1200
//   exempt 30000 -> 0                                                    =     0     total 28400
// Purchases (deductible): 23% 40000 -> 9200; 6% 10000 -> 600             total  9800
// due = 28400 - 9800 = 18600
function q4Docs() {
  return [
    doc('sale_invoice', '2026-10-05', [{ rate: 23, base: 100000 }]),
    doc('sale_invoice', '2026-10-20', [{ rate: 13, base: 50000 }]),
    doc('sale_invoice', '2026-11-02', [{ rate: 6, base: 20000 }, { rate: 23, base: 10000 }]),
    doc('sale_invoice', '2026-12-01', [{ rate: 0, base: 30000, ex: 'M07' }]),
    doc('credit_note', '2026-11-05', [{ rate: 23, base: 20000 }]),
    doc('sale_invoice', '2026-11-08', [{ rate: 23, base: 999900 }], { over: { status: 'void' } }),
    doc('sale_invoice', '2026-09-30', [{ rate: 23, base: 1000000 }]), // Q3
    doc('sale_invoice', '2027-01-02', [{ rate: 23, base: 1000000 }]), // Q1 2027
    doc('purchase_invoice', '2026-10-10', [{ rate: 23, base: 40000 }]),
    doc('purchase_invoice', '2026-11-03', [{ rate: 6, base: 10000 }]),
    doc('purchase_invoice', '2026-11-04', [{ rate: 23, base: 500000 }], { over: { status: 'void' } }),
  ];
}

test('ivaPeriod: quarter totals by hand, mixed rates, credit note, exempt and void ignored', () => {
  const r = F.ivaPeriod(q4Docs(), { period: 'quarter', today: '2026-11-15' });
  assert.equal(r.start, '2026-10-01');
  assert.equal(r.end, '2026-12-31');
  assert.equal(r.charged, 28400);
  assert.equal(r.deductible, 9800);
  assert.equal(r.due, 18600);
  assert.equal(r.deadline, '2027-02-20');
  assert.deepEqual(r.byRate, [
    { rate: 23, charged: 20700, deductible: 9200 },
    { rate: 13, charged: 6500, deductible: 0 },
    { rate: 6, charged: 1200, deductible: 600 },
    { rate: 0, charged: 0, deductible: 0 },
  ]);
});

test('ivaPeriod: monthly period uses only that month', () => {
  // November: 6% 1200 + 23% 2300 - credit note 4600 = -1100; purchases 600
  const r = F.ivaPeriod(q4Docs(), { period: 'month', today: '2026-11-15' });
  assert.equal(r.start, '2026-11-01');
  assert.equal(r.end, '2026-11-30');
  assert.equal(r.charged, -1100);
  assert.equal(r.deductible, 600);
  assert.equal(r.due, -1700);
  assert.equal(r.deadline, '2027-01-20');
});

test('ivaPeriod: deadlines are the 20th of the second month after the period', () => {
  const q = (today) => F.ivaPeriod([], { period: 'quarter', today }).deadline;
  assert.equal(q('2026-02-10'), '2026-05-20'); // Q1 -> 20 May
  assert.equal(q('2026-05-01'), '2026-08-20'); // Q2 -> 20 Aug
  assert.equal(q('2026-09-30'), '2026-11-20'); // Q3 -> 20 Nov
  assert.equal(q('2026-12-31'), '2027-02-20'); // Q4 -> 20 Feb next year
  const m = (today) => F.ivaPeriod([], { period: 'month', today }).deadline;
  assert.equal(m('2026-01-31'), '2026-03-20');
  assert.equal(m('2026-11-01'), '2027-01-20');
  assert.equal(m('2026-12-15'), '2027-02-20');
  const feb = F.ivaPeriod([], { period: 'month', today: '2028-02-10' });
  assert.equal(feb.end, '2028-02-29');
  assert.deepEqual(F.ivaPeriod([], { period: 'quarter', today: '2026-02-10' }), {
    start: '2026-01-01', end: '2026-03-31', charged: 0, deductible: 0, due: 0, deadline: '2026-05-20', byRate: [],
  });
});

test('ivaSetAside: how much more to put in the IVA envelope, never negative', () => {
  const r = F.ivaPeriod(q4Docs(), { period: 'quarter', today: '2026-11-15' });
  assert.deepEqual(F.ivaSetAside(r, 10000), { setAsideMore: 8600 });
  assert.deepEqual(F.ivaSetAside(r, 18600), { setAsideMore: 0 });
  assert.deepEqual(F.ivaSetAside(r, 99999), { setAsideMore: 0 });
  assert.deepEqual(F.ivaSetAside({ due: -500 }, 0), { setAsideMore: 0 });
});

// ---- Owed to you / bills ----
test('owedToYou: outstanding, overdue flags, ordering and totals', () => {
  const today = '2026-11-15';
  const late = doc('sale_invoice', '2026-10-01', [{ rate: 23, base: 10000 }], { number: 'FT 1', due_date: '2026-11-01', over: { status: 'partial', paid_amount: 2500 } });
  const later = doc('sale_invoice', '2026-10-01', [{ rate: 23, base: 10000 }], { number: 'FT 2', due_date: '2026-11-10' });
  const dueToday = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 5000 }], { number: 'FT 3', due_date: '2026-11-15' });
  const future = doc('sale_invoice', '2026-11-05', [{ rate: 23, base: 20000 }], { number: 'FT 4', due_date: '2026-12-01' });
  const paid = doc('sale_invoice', '2026-10-01', [{ rate: 23, base: 9000 }], { over: { status: 'paid', paid_amount: 11070 } });
  const voided = doc('sale_invoice', '2026-10-01', [{ rate: 23, base: 9000 }], { over: { status: 'void' } });
  const bill = doc('purchase_invoice', '2026-10-01', [{ rate: 23, base: 9000 }], { due_date: '2026-11-01' });
  const note = doc('credit_note', '2026-10-01', [{ rate: 23, base: 9000 }]);
  const r = F.owedToYou([future, dueToday, later, paid, voided, bill, note, late], today);
  assert.deepEqual(r.rows.map((x) => x.number), ['FT 1', 'FT 2', 'FT 3', 'FT 4']);
  assert.deepEqual(r.rows.map((x) => x.overdue), [true, true, false, false]);
  assert.deepEqual(r.rows.map((x) => x.daysOverdue), [14, 5, 0, 0]);
  assert.equal(r.rows[0].outstanding, 12300 - 2500);
  assert.equal(r.rows[0].vat, 2300);
  assert.equal(r.rows[0].due_date, '2026-11-01');
  assert.equal(r.rows[0].party.name, 'Cliente Lda');
  assert.equal(r.total, 9800 + 12300 + 6150 + 24600);
  assert.equal(r.overdueTotal, 9800 + 12300);
});

test('owedToYou: overdue rows come first, then the rest by due date', () => {
  const a = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 100 }], { number: 'A', due_date: '2026-11-20' });
  const b = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 100 }], { number: 'B', due_date: '2026-11-30' });
  const c = doc('sale_invoice', '2026-09-01', [{ rate: 23, base: 100 }], { number: 'C', due_date: '2026-10-01' });
  assert.deepEqual(F.owedToYou([b, a, c], '2026-11-15').rows.map((x) => x.number), ['C', 'A', 'B']);
  assert.deepEqual(F.owedToYou([], '2026-11-15'), { rows: [], total: 0, overdueTotal: 0 });
});

test('billsToPay: purchase invoices only, same rules', () => {
  const today = '2026-11-15';
  const bill = doc('purchase_invoice', '2026-10-01', [{ rate: 23, base: 10000 }], { number: 'FC 9', due_date: '2026-11-12', party: { name: 'Fornecedor SA', nif: '500000001', country: 'PT' } });
  const sale = doc('sale_invoice', '2026-10-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-12' });
  const r = F.billsToPay([sale, bill], today);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].number, 'FC 9');
  assert.equal(r.rows[0].daysOverdue, 3);
  assert.equal(r.overdueTotal, 12300);
  assert.equal(r.total, 12300);
});

// ---- Profit ----
test('profit: monthly and quarterly, net of IVA, accrual by document date', () => {
  const docs = q4Docs();
  const p = F.profit(docs, { months: 3, today: '2026-12-10' });
  const by = Object.fromEntries(p.months.map((m) => [m.month, m]));
  assert.deepEqual(p.months.map((m) => m.month), ['2026-10', '2026-11', '2026-12']);
  // Oct: 100000 + 50000 revenue, 40000 costs
  assert.deepEqual([by['2026-10'].revenue, by['2026-10'].costs, by['2026-10'].profit], [150000, 40000, 110000]);
  // Nov: 20000 + 10000 - 20000 credit note = 10000 revenue (void ignored), 10000 costs
  assert.deepEqual([by['2026-11'].revenue, by['2026-11'].costs, by['2026-11'].profit], [10000, 10000, 0]);
  // Dec: exempt sale 30000
  assert.deepEqual([by['2026-12'].revenue, by['2026-12'].costs, by['2026-12'].profit], [30000, 0, 30000]);
  const q4 = p.quarters.find((q) => q.quarter === '2026-Q4');
  assert.deepEqual([q4.revenue, q4.costs, q4.profit], [190000, 50000, 140000]);
});

test('profit: Shopify payouts are sales, with fees and refunds broken out', () => {
  const shop = (kind, date, net) => ({ ...doc(kind, date, [{ rate: 0, base: net }]), source: 'shopify' });
  const docs = [
    shop('payout', '2026-11-10', 80000),
    shop('fee', '2026-11-10', 2500),
    shop('refund', '2026-11-12', 1000),
    shop('payout', '2026-10-30', 5000),
    doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 40000 }]),
  ];
  const p = F.profit(docs, { months: 2, today: '2026-11-20' });
  const nov = p.months.find((m) => m.month === '2026-11');
  assert.equal(nov.revenue, 40000 + 80000 - 1000);
  assert.equal(nov.costs, 2500);
  assert.equal(nov.profit, 119000 - 2500);
  assert.deepEqual(p.shopify.months.find((m) => m.month === '2026-11'), { month: '2026-11', sales: 80000, fees: 2500, refunds: 1000, net: 76500 });
  assert.deepEqual(p.shopify.total, { sales: 85000, fees: 2500, refunds: 1000, net: 81500 });
});

// ---- Runway / forecast ----
function cashBudget() {
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking', balance: 600000, date: '2026-01-01' });
  const food = B.addEnvelope(b, { name: 'Food', group: 'Daily' });
  return { b, chk, food };
}
const spend = (b, food, chk, date, amount) => B.addTransaction(b, { kind: 'spend', date, amount, envelopeId: food.id, accountId: chk.id });

test('runway: cash over the average net outflow of the last 3 complete months', () => {
  const { b, chk, food } = cashBudget();
  spend(b, food, chk, '2026-07-10', 100000); // too old, outside the window
  spend(b, food, chk, '2026-08-10', 90000);
  spend(b, food, chk, '2026-09-10', 60000);
  spend(b, food, chk, '2026-10-10', 30000);
  spend(b, food, chk, '2026-11-02', 10000); // current month: not in the average, but is cash
  const sav = B.addAccount(b, { name: 'Savings', balance: 0 });
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-12', amount: 50000, accountId: chk.id, toAccountId: sav.id });
  const r = F.runway(b, '2026-11-15');
  assert.equal(r.cash, 600000 - 100000 - 90000 - 60000 - 30000 - 10000);
  assert.equal(r.avgMonthlyBurn, 60000);
  assert.equal(r.months, Math.round((r.cash / 60000) * 10) / 10);
});

test('runway: income offsets burn, and zero or negative burn gives months = null', () => {
  const { b, chk } = cashBudget();
  B.addTransaction(b, { kind: 'income', date: '2026-09-05', amount: 90000, payee: 'Client', accountId: chk.id });
  const r = F.runway(b, '2026-11-15');
  assert.equal(r.avgMonthlyBurn, -30000);
  assert.equal(r.months, null);
  assert.equal(r.cash, 690000);
  const empty = F.runway(cashBudget().b, '2026-11-15');
  assert.equal(empty.avgMonthlyBurn, 0);
  assert.equal(empty.months, null);
  assert.equal(empty.cash, 600000);
});

test('runway: off-budget accounts are not cash', () => {
  const { b } = cashBudget();
  B.addAccount(b, { name: 'Mortgage', balance: -9000000, offBudget: true });
  assert.equal(F.runway(b, '2026-11-15').cash, 600000);
});

function forecastBudget() {
  const { b, chk, food } = cashBudget();
  spend(b, food, chk, '2026-06-01', 500000); // leaves 100000
  B.addRecurring(b, { kind: 'spend', amount: 60000, payee: 'Rent', envelopeId: food.id, accountId: chk.id, freq: 'monthly', next: '2026-11-20' });
  return b;
}

test('forecast: scheduled items drag the balance negative and firstNegative finds the day', () => {
  const b = forecastBudget();
  const f = F.forecast(b, [], { days: 90, today: '2026-11-15' });
  assert.equal(f.points.length, 90);
  assert.deepEqual(f.points[0], { date: '2026-11-15', balance: 100000 });
  assert.equal(f.points.find((p) => p.date === '2026-11-20').balance, 40000);
  assert.equal(f.firstNegative, '2026-12-20');
  assert.equal(f.points.at(-1).date, '2027-02-12');
  assert.ok(f.low.balance < 0);
  assert.equal(f.low.balance, Math.min(...f.points.map((p) => p.balance)));
});

test('forecast: open invoices land on their due date, overdue ones on today + 7, bills on their due date', () => {
  const b = forecastBudget();
  const inv = doc('sale_invoice', '2026-11-20', [{ rate: 0, base: 30000 }], { due_date: '2026-12-05' });
  const overdue = doc('sale_invoice', '2026-09-01', [{ rate: 0, base: 5000 }], { due_date: '2026-10-01', over: { status: 'partial', paid_amount: 1000 } });
  const bill = doc('purchase_invoice', '2026-11-01', [{ rate: 0, base: 15000 }], { due_date: '2026-11-25' });
  const voided = doc('sale_invoice', '2026-11-20', [{ rate: 0, base: 99999 }], { due_date: '2026-12-06', over: { status: 'void' } });
  const f = F.forecast(b, [inv, overdue, bill, voided], { days: 90, today: '2026-11-15' });
  const at = (d) => f.points.find((p) => p.date === d).balance;
  assert.equal(at('2026-11-21'), 40000);
  assert.equal(at('2026-11-22'), 40000 + 4000); // overdue, 4000 outstanding, expected on today + 7
  assert.equal(at('2026-11-25'), 44000 - 15000);
  assert.equal(at('2026-12-05'), 29000 + 30000);
  assert.equal(at('2026-12-19'), 59000);
  assert.equal(at('2026-12-20'), -1000);
  assert.equal(f.firstNegative, '2026-12-20');
});

test('forecast: an overdue bill is still owed, so it is paid today', () => {
  const b = forecastBudget();
  const bill = doc('purchase_invoice', '2026-10-01', [{ rate: 0, base: 25000 }], { due_date: '2026-10-20' });
  const f = F.forecast(b, [bill], { days: 5, today: '2026-11-15' });
  assert.equal(f.points[0].balance, 75000);
});

test('forecast: healthy budget never goes negative', () => {
  const { b } = cashBudget();
  const f = F.forecast(b, [], { days: 30, today: '2026-11-15' });
  assert.equal(f.firstNegative, null);
  assert.deepEqual(f.low, { date: '2026-11-15', balance: 600000 });
});

test('forecast: transfers between on-budget accounts do not move the total', () => {
  const { b, chk } = cashBudget();
  const sav = B.addAccount(b, { name: 'Savings', balance: 0 });
  B.addRecurring(b, { kind: 'transfer', amount: 100000, accountId: chk.id, toAccountId: sav.id, freq: 'once', next: '2026-11-18' });
  const f = F.forecast(b, [], { days: 10, today: '2026-11-15' });
  assert.equal(f.points.at(-1).balance, 600000);
});

// ---- Matching ----
test('matchInvoice: exact amount plus NIF ranks first', () => {
  const a = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 100000 }], { number: 'FT 26/284', due_date: '2026-11-10', party: { name: 'Alfa Lda', nif: '509123456', country: 'PT' } });
  const c = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 100000 }], { number: 'FT 26/285', due_date: '2026-11-10', party: { name: 'Beta Lda', nif: '508000111', country: 'PT' } });
  const tx = { date: '2026-11-12', amount: 123000, payee: 'TRF SEPA 509123456', memo: '' };
  const r = F.matchInvoice(tx, [c, a]);
  assert.equal(r[0].id, a.id);
  assert.equal(r[0].number, 'FT 26/284');
  assert.ok(r[0].score > (r[1] ? r[1].score : 0));
  assert.match(r[0].reason, /amount/i);
  assert.match(r[0].reason, /NIF/);
  assert.equal(r[0].party.name, 'Alfa Lda');
});

test('matchInvoice: client name in the memo, accents and company suffixes ignored', () => {
  const a = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10', party: { name: 'Ação Verde, Lda.', nif: '', country: 'PT' } });
  const c = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10', party: { name: 'Outro Cliente', nif: '', country: 'PT' } });
  const r = F.matchInvoice({ date: '2026-11-11', amount: 12300, payee: '', memo: 'PAGAMENTO ACAO VERDE' }, [c, a]);
  assert.equal(r[0].id, a.id);
  assert.match(r[0].reason, /name/i);
});

test('matchInvoice: a positive amount matches sales and a negative one matches bills', () => {
  const sale = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10' });
  const bill = doc('purchase_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10' });
  const row = (amount) => ({ date: '2026-11-10', amount, payee: '', memo: '' });
  assert.deepEqual(F.matchInvoice(row(12300), [sale, bill]).map((m) => m.id), [sale.id]);
  assert.deepEqual(F.matchInvoice(row(-12300), [sale, bill]).map((m) => m.id), [bill.id]);
});

test('matchInvoice: partial invoices match on what is still outstanding', () => {
  const inv = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10', over: { status: 'partial', paid_amount: 2300 } });
  assert.equal(F.matchInvoice({ date: '2026-11-10', amount: 10000, payee: '', memo: '' }, [inv]).length, 1);
  assert.equal(F.matchInvoice({ date: '2026-11-10', amount: 12300, payee: '', memo: '' }, [inv]).length, 0);
});

test('matchInvoice: date window, paid and void documents, and weak matches are left out', () => {
  const inv = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10' });
  const paid = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10', over: { status: 'paid', paid_amount: 12300 } });
  const voided = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10', over: { status: 'void' } });
  const tx = (date, amount) => ({ date, amount, payee: 'x', memo: '' });
  assert.equal(F.matchInvoice(tx('2026-11-20', 12300), [inv, paid, voided]).length, 1); // exactly 10 days after due
  assert.equal(F.matchInvoice(tx('2026-11-21', 12300), [inv]).length, 0); // 11 days after due, 20 after date
  assert.equal(F.matchInvoice(tx('2026-11-21', 12300), [inv], { windowDays: 15 }).length, 1);
  assert.equal(F.matchInvoice(tx('2026-11-10', 12301), [inv]).length, 0); // amount off by a cent
  // NIF alone, with the wrong amount, is not good enough.
  assert.equal(F.matchInvoice({ date: '2026-11-10', amount: 5000, payee: '509123456', memo: '' }, [inv]).length, 0);
  assert.deepEqual(F.matchInvoice({ date: '2026-11-10', amount: 0, payee: '', memo: '' }, [inv]), []);
});

test('matchInvoice: the invoice number in the memo helps', () => {
  const a = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { number: 'FT 26/284', due_date: '2026-11-10', party: { name: 'A', nif: '', country: 'PT' } });
  const c = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { number: 'FT 26/290', due_date: '2026-11-10', party: { name: 'B', nif: '', country: 'PT' } });
  const r = F.matchInvoice({ date: '2026-11-10', amount: 12300, payee: '', memo: 'Pagamento FT 26/290' }, [a, c]);
  assert.deepEqual(r.map((m) => m.id), [c.id, a.id]);
});

// ---- Template ----
test('businessStarter lists the business groups and envelopes', () => {
  const names = F.businessStarter.flatMap((g) => g.envelopes).join('|');
  for (const n of ['Faturação', 'Fornecedores', 'Software', 'Contabilista', 'Segurança Social', 'IVA a entregar', 'IRC', 'Salários', 'Envios']) {
    assert.ok(names.includes(n), n);
  }
  assert.ok(F.businessStarter.length >= 3);
  for (const g of F.businessStarter) assert.ok(g.group && g.envelopes.length);
});
