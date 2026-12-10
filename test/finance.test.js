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
    doc('sale_credit_note', '2026-11-05', [{ rate: 23, base: 20000 }]),
    doc('sale_invoice', '2026-11-08', [{ rate: 23, base: 999900 }], { over: { status: 'void' } }),
    doc('sale_invoice', '2026-06-30', [{ rate: 23, base: 1000000 }]), // Q2, long filed and paid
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
  assert.equal(r.filingDeadline, '2027-02-22'); // 20 Feb is a Saturday
  assert.equal(r.paymentDeadline, '2027-02-25');
  assert.equal(r.deadline, r.filingDeadline);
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
  assert.equal(r.filingDeadline, '2027-01-20');
  assert.equal(r.paymentDeadline, '2027-01-25');
});

test('ivaPeriod: filing on the 20th and payment on the 25th of the second month after, moved to a working day', () => {
  const f = (period, today) => { const r = F.ivaPeriod([], { period, today }); return [r.filingDeadline, r.paymentDeadline]; };
  assert.deepEqual(f('quarter', '2026-02-10'), ['2026-05-20', '2026-05-25']); // Q1
  assert.deepEqual(f('quarter', '2026-05-01'), ['2026-09-21', '2026-09-25']); // Q2: 20 Sep 2026 is a Sunday
  assert.deepEqual(f('quarter', '2026-09-30'), ['2026-11-20', '2026-11-25']); // Q3
  assert.deepEqual(f('quarter', '2026-12-31'), ['2027-02-22', '2027-02-25']); // Q4: 20 Feb 2027 is a Saturday
  assert.deepEqual(f('month', '2026-01-31'), ['2026-03-20', '2026-03-25']);
  assert.deepEqual(f('month', '2026-06-10'), ['2026-09-21', '2026-09-25']); // June
  assert.deepEqual(f('month', '2027-01-10'), ['2027-03-22', '2027-03-25']); // January 2027
  assert.equal(F.ivaPeriod([], { period: 'month', today: '2028-02-10' }).end, '2028-02-29');
  assert.equal(F.ivaPeriod([], { period: 'quarter', today: '2026-05-01' }).deadline, '2026-09-21');
});

test('ivaPeriod: deadlines skip Portuguese national holidays', () => {
  // Easter 2026 is 5 Apr (Good Friday 3 Apr). Monthly April 2026 -> filing 20 Jun, a Saturday -> Mon 22 Jun.
  assert.equal(F.ivaPeriod([], { period: 'month', today: '2026-04-10' }).filingDeadline, '2026-06-22');
  // Monthly Feb 2027 -> payment 25 Apr 2027: a Sunday and a holiday -> Mon 26 Apr.
  assert.equal(F.ivaPeriod([], { period: 'month', today: '2027-02-10' }).paymentDeadline, '2027-04-26');
  // Monthly Oct 2026 -> payment 25 Dec 2026: a Friday and a holiday -> Mon 28 Dec.
  assert.equal(F.ivaPeriod([], { period: 'month', today: '2026-10-10' }).paymentDeadline, '2026-12-28');
  // Monthly Mar 2026 -> filing 20 May 2026 (Wed): working day; 25 May a Monday.
  assert.deepEqual(['filingDeadline', 'paymentDeadline'].map((k) => F.ivaPeriod([], { period: 'month', today: '2026-03-10' })[k]), ['2026-05-20', '2026-05-25']);
  // Monthly Mar 2028 -> 20 May 2028 is a Saturday -> Mon 22 May.
  assert.equal(F.ivaPeriod([], { period: 'month', today: '2028-03-10' }).filingDeadline, '2028-05-22');
  // Corpus Christi 2026 is 4 Jun: a monthly filing falling on it moves on. Quarter-less check on the helper via Easter 2027 (28 Mar): Good Friday 26 Mar.
  // Monthly Jan 2027 -> 25 Mar 2027 is a Thursday: unchanged.
  assert.equal(F.ivaPeriod([], { period: 'month', today: '2027-01-10' }).paymentDeadline, '2027-03-25');
});

test('ivaPeriod: earlier periods still to pay are listed and counted in totalDue', () => {
  const docs = [
    doc('sale_invoice', '2026-08-10', [{ rate: 23, base: 100000 }]), // Q3: 23000
    doc('purchase_invoice', '2026-09-10', [{ rate: 23, base: 80000 }]), // Q3: -18400  => 4600
    doc('sale_invoice', '2026-05-10', [{ rate: 23, base: 100000 }]), // Q2: 23000, payment 25 Sep has passed; paid 20 Sep
    doc('sale_invoice', '2026-11-02', [{ rate: 23, base: 10000 }]), // Q4: 2300
  ];
  const payments = [{ date: '2026-09-20', amount: 23000 }];
  const r = F.ivaPeriod(docs, { period: 'quarter', today: '2026-11-15', payments });
  assert.equal(r.due, 2300);
  assert.equal(r.previous.length, 1);
  assert.deepEqual(r.previous[0], { start: '2026-07-01', end: '2026-09-30', due: 4600, carryIn: 0, payment: 4600, carryOut: 0, paid: false, overdue: false, filingDeadline: '2026-11-20', paymentDeadline: '2026-11-25' });
  assert.equal(r.totalDue, 6900);
  assert.deepEqual(F.ivaSetAside(r, 1000), { setAsideMore: 5900 });
  // Once the payment deadline passes with no payment seen, the period is overdue (still counted)...
  const after = F.ivaPeriod(docs, { period: 'quarter', today: '2026-11-26', payments });
  assert.deepEqual(after.previous.map((p) => [p.start, p.payment, p.overdue]), [['2026-07-01', 4600, true]]);
  assert.equal(after.totalDue, 6900);
  // ...and once it is paid it drops off.
  assert.deepEqual(F.ivaPeriod(docs, { period: 'quarter', today: '2026-11-26', payments: [...payments, { date: '2026-11-24', amount: 4600 }] }).previous, []);
  // Without Q2's payment seen, Q2 is overdue too until 60 days after 25 Sep (24 Nov).
  assert.deepEqual(F.ivaPeriod(docs, { period: 'quarter', today: '2026-11-15' }).previous.map((p) => [p.start, p.overdue]), [['2026-04-01', true], ['2026-07-01', false]]);
});

test('ivaPeriod: a monthly filer can have two earlier months unpaid', () => {
  const docs = [
    doc('sale_invoice', '2026-10-05', [{ rate: 23, base: 10000 }]), // Oct 2300, payment 28 Dec
    doc('sale_invoice', '2026-11-05', [{ rate: 23, base: 20000 }]), // Nov 4600, payment 25 Jan
    doc('sale_invoice', '2026-12-05', [{ rate: 23, base: 30000 }]), // Dec 6900
    doc('sale_invoice', '2026-09-05', [{ rate: 23, base: 50000 }]), // Sep 11500: paid on 24 Nov, by its 25 Nov deadline
  ];
  const r = F.ivaPeriod(docs, { period: 'month', today: '2026-12-10', payments: [{ date: '2026-11-24', amount: 11500 }] });
  assert.deepEqual(r.previous.map((p) => [p.start, p.due]), [['2026-10-01', 2300], ['2026-11-01', 4600]]);
  assert.equal(r.totalDue, 6900 + 4600 + 2300);
  // No payment seen for September: overdue and counted.
  const unseen = F.ivaPeriod(docs, { period: 'month', today: '2026-12-10' });
  assert.deepEqual(unseen.previous.map((p) => [p.start, p.due, p.overdue]), [['2026-09-01', 11500, true], ['2026-10-01', 2300, false], ['2026-11-01', 4600, false]]);
  assert.equal(unseen.totalDue, 6900 + 4600 + 2300 + 11500);
});

test('ivaSetAside: plans against the total of all unpaid periods', () => {
  const r = { due: 1860, totalDue: 6860 };
  assert.deepEqual(F.ivaSetAside(r, 0), { setAsideMore: 6860 });
  assert.deepEqual(F.ivaSetAside(r, 7000), { setAsideMore: 0 });
});

test('sale credit notes reduce revenue and IVA charged; purchase credit notes reduce costs and IVA deductible', () => {
  const docs = [
    doc('sale_invoice', '2026-11-02', [{ rate: 23, base: 100000 }]),
    doc('purchase_invoice', '2026-11-03', [{ rate: 23, base: 50000 }]),
    doc('sale_credit_note', '2026-11-05', [{ rate: 23, base: 10000 }]),
    doc('purchase_credit_note', '2026-11-06', [{ rate: 23, base: 20000 }]),
    doc('sale_credit_note', '2026-11-07', [{ rate: 23, base: 40000 }], { over: { status: 'void' } }),
  ];
  const r = F.ivaPeriod(docs, { period: 'month', today: '2026-11-15' });
  assert.equal(r.charged, 23000 - 2300);
  assert.equal(r.deductible, 11500 - 4600);
  const p = F.profit(docs, { months: 1, today: '2026-11-15' }).months[0];
  assert.equal(p.revenue, 100000 - 10000);
  assert.equal(p.costs, 50000 - 20000);
  // Amounts are non-negative; a negative one still reduces, never adds.
  const neg = doc('sale_credit_note', '2026-11-08', [{ rate: 23, base: -5000 }]);
  assert.equal(F.ivaPeriod([neg], { period: 'month', today: '2026-11-15' }).charged, -1150);
  assert.equal(F.profit([neg], { months: 1, today: '2026-11-15' }).months[0].revenue, -5000);
  // The old kind and side are no longer understood.
  const old = doc('credit_note', '2026-11-08', [{ rate: 23, base: 5000 }]);
  assert.equal(F.ivaPeriod([old], { period: 'month', today: '2026-11-15' }).charged, 0);
});

test('matchInvoice: a NIF with a country prefix matches with or without the prefix', () => {
  const a = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10', party: { name: 'Alfa', nif: 'PT509123456', country: 'PT' } });
  const c = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10', party: { name: 'Beta', nif: 'PT508000111', country: 'PT' } });
  for (const memo of ['PT509123456', '509123456', 'pagamento nif 509123456 obrigado']) {
    const r = F.matchInvoice({ date: '2026-11-10', amount: 12300, payee: '', memo }, [a, c]);
    assert.deepEqual(r.map((m) => m.id), [a.id], memo);
    assert.match(r[0].reason, /NIF/);
  }
  // Beta's NIF in the text counts against Alfa.
  const other = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 50000 }], { due_date: '2026-11-10', party: { name: 'Beta', nif: 'PT508000111', country: 'PT' } });
  assert.deepEqual(F.matchInvoice({ date: '2026-11-10', amount: 12300, payee: 'PT508000111', memo: '' }, [a, other]), []);
});

test('ivaSetAside: how much more to put in the IVA envelope, never negative', () => {
  // Q2's 2,300.00 was paid from the envelope on 18 Sep (by its 25 Sep deadline).
  const r = F.ivaPeriod(q4Docs(), { period: 'quarter', today: '2026-11-15', payments: [{ date: '2026-09-18', amount: 230000 }] });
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
  // A credit note is never a row of its own (and this one is another client's).
  const note = doc('sale_credit_note', '2026-10-01', [{ rate: 23, base: 9000 }], { party: { name: 'Outra Empresa', nif: '508000222', country: 'PT' } });
  const r = F.owedToYou([future, dueToday, later, paid, voided, bill, note, late], today);
  assert.deepEqual(r.rows.map((x) => x.number), ['FT 1', 'FT 2', 'FT 3', 'FT 4']);
  assert.deepEqual(r.rows.map((x) => x.overdue), [true, true, false, false]);
  assert.deepEqual(r.rows.map((x) => x.daysOverdue), [14, 5, 0, 0]);
  assert.equal(r.rows[0].outstanding, 12300 - 2500);
  assert.equal(r.rows[0].vat, 1833); // the IVA in what is left: 2300 x 9800 / 12300
  assert.equal(r.rows[1].vat, 2300);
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
  assert.deepEqual(F.owedToYou([], '2026-11-15'), { rows: [], total: 0, overdueTotal: 0, credited: 0, leftover: [], leftoverTotal: 0 });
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

test('profit: only Moloni documents count; Shopify is a separate cash breakdown', () => {
  const shop = (kind, date, net) => ({ ...doc(kind, date, [{ rate: 0, base: net }]), source: 'shopify' });
  const docs = [
    shop('payout', '2026-11-10', 80000),
    shop('fee', '2026-11-10', 2500),
    shop('refund', '2026-11-12', 1000),
    shop('payout', '2026-10-30', 5000),
    shop('payout', '2026-11-20', -3000), // a negative payout stays negative
    doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 40000 }]),
  ];
  const p = F.profit(docs, { months: 2, today: '2026-11-25' });
  const nov = p.months.find((m) => m.month === '2026-11');
  assert.equal(nov.revenue, 40000);
  assert.equal(nov.costs, 0);
  assert.equal(nov.profit, 40000);
  // net is what the payouts put in the bank; sales adds the fees and refunds back.
  assert.deepEqual(p.shopify.months.find((m) => m.month === '2026-11'), { month: '2026-11', sales: 80500, fees: 2500, refunds: 1000, net: 77000 });
  assert.deepEqual(p.shopify.months.find((m) => m.month === '2026-10'), { month: '2026-10', sales: 5000, fees: 0, refunds: 0, net: 5000 });
  assert.deepEqual(p.shopify.total, { sales: 85500, fees: 2500, refunds: 1000, net: 82000 });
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
  B.addTransaction(b, { kind: 'income', date: '2026-06-05', amount: 100, payee: 'Client', accountId: chk.id });
  B.addTransaction(b, { kind: 'income', date: '2026-09-05', amount: 90000, payee: 'Client', accountId: chk.id });
  const r = F.runway(b, '2026-11-15');
  assert.equal(r.avgMonthlyBurn, -30000);
  assert.equal(r.months, null);
  assert.equal(r.cash, 690100);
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
  assert.deepEqual(r.map((m) => m.id), [c.id]); // same amount, but only c has identity evidence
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

// ---- Fix round 1 ----
test('matchInvoice: an unknown payer needs a unique amount; identity evidence otherwise', () => {
  const a = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10', party: { name: 'Alfa', nif: '509123456', country: 'PT' } });
  const c = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10', party: { name: 'Beta', nif: '508000111', country: 'PT' } });
  const tx = { date: '2026-11-10', amount: 12300, payee: 'Unknown payer', memo: '' };
  assert.deepEqual(F.matchInvoice(tx, [a, c]), []);
  assert.equal(F.matchInvoice(tx, [a]).length, 1);
});

test('matchInvoice: a NIF of a different known party is a strong negative', () => {
  const a = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10', party: { name: 'Alfa', nif: '509123456', country: 'PT' } });
  const c = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 50000 }], { due_date: '2026-11-10', party: { name: 'Beta', nif: '508000111', country: 'PT' } });
  // Same amount as Alfa's invoice (unique), but the transfer carries Beta's NIF.
  assert.deepEqual(F.matchInvoice({ date: '2026-11-10', amount: 12300, payee: 'NIF 508000111', memo: '' }, [a, c]), []);
});

test('matchInvoice: ties at the top score suggest nothing', () => {
  const mk = (n) => doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { number: n, due_date: '2026-11-10', party: { name: 'Mesmo Cliente', nif: '509123456', country: 'PT' } });
  assert.deepEqual(F.matchInvoice({ date: '2026-11-10', amount: 12300, payee: '509123456', memo: '' }, [mk('FT 1'), mk('FT 2')]), []);
});

test('matchInvoice: invoice numbers match ignoring spaces, but not as part of a longer number', () => {
  const a = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { number: 'FT 26/101', due_date: '2026-11-10', party: { name: 'A', nif: '', country: 'PT' } });
  const c = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { number: 'FT 26/10', due_date: '2026-11-10', party: { name: 'B', nif: '', country: 'PT' } });
  const r = F.matchInvoice({ date: '2026-11-10', amount: 12300, payee: '', memo: 'FT26/101' }, [a, c]);
  assert.deepEqual(r.map((m) => m.id), [a.id]);
});

test('matchInvoice: the reason names the date it measured from', () => {
  const a = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 10000 }], { due_date: '2026-11-10' });
  const r = F.matchInvoice({ date: '2026-11-12', amount: 12300, payee: '', memo: '' }, [a]);
  assert.match(r[0].reason, /2 days from the due date \(2026-11-10\)/);
  const r2 = F.matchInvoice({ date: '2026-11-03', amount: 12300, payee: '', memo: '' }, [a]);
  assert.match(r2[0].reason, /2 days from the invoice date \(2026-11-01\)/);
});

test('linked documents count as already paid in owed, bills and forecast', () => {
  const inv = doc('sale_invoice', '2026-11-01', [{ rate: 0, base: 30000 }], { due_date: '2026-11-20' });
  const bill = doc('purchase_invoice', '2026-11-01', [{ rate: 0, base: 10000 }], { due_date: '2026-11-20' });
  const linked = new Set([inv.id, bill.id]);
  assert.equal(F.owedToYou([inv], '2026-11-15', { linkedDocIds: linked }).rows.length, 0);
  assert.equal(F.billsToPay([bill], '2026-11-15', { linkedDocIds: linked }).total, 0);
  assert.equal(F.owedToYou([inv], '2026-11-15', { linkedDocIds: new Set() }).total, 30000);
  const { b } = cashBudget();
  const f = F.forecast(b, [inv, bill], { days: 10, today: '2026-11-15', linkedDocIds: linked });
  assert.equal(f.points.at(-1).balance, 600000);
  assert.equal(F.forecast(b, [inv, bill], { days: 10, today: '2026-11-15' }).points.at(-1).balance, 620000);
});

test('forecast includes transactions already entered with future dates', () => {
  const { b, chk, food } = cashBudget();
  spend(b, food, chk, '2026-11-18', 70000);
  spend(b, food, chk, '2027-03-01', 99999); // beyond the horizon
  const f = F.forecast(b, [], { days: 10, today: '2026-11-15' });
  assert.equal(f.points[0].balance, 600000);
  assert.equal(f.points.find((p) => p.date === '2026-11-18').balance, 530000);
  assert.equal(f.points.at(-1).balance, 530000);
});

test('runway: a partial first month is not averaged in, and transfers are not burn', () => {
  const { b, chk, food } = cashBudget();
  spend(b, food, chk, '2026-08-20', 30000); // first activity: August is partial
  spend(b, food, chk, '2026-09-10', 60000);
  spend(b, food, chk, '2026-10-10', 60000);
  const loan = B.addAccount(b, { name: 'Loan', balance: 0, offBudget: true });
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-15', amount: 500000, accountId: loan.id, toAccountId: chk.id });
  const r = F.runway(b, '2026-11-15');
  assert.equal(r.avgMonthlyBurn, 60000); // Sep and Oct only
});

test('runway: with no complete month of activity there is no burn yet', () => {
  const { b, chk, food } = cashBudget();
  spend(b, food, chk, '2026-11-02', 30000);
  const r = F.runway(b, '2026-11-15');
  assert.equal(r.avgMonthlyBurn, 0);
  assert.equal(r.months, null);
});

test('finance.js can load before budget.js and looks Budget up when called', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(require.resolve('../src/finance.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(require.resolve('../src/budget.js'), 'utf8'), ctx);
  const out = vm.runInContext(`(() => {
    const b = Budget.create();
    Budget.addAccount(b, { name: 'Checking', balance: 12345, date: '2026-01-01' });
    return Finance.runway(b, '2026-11-15').cash;
  })()`, ctx);
  assert.equal(out, 12345);
});

// ---- 0.4.0 final review ----
test('runway: loan repayments to an off-budget account are outflow; budget-to-budget transfers and drawdowns are not', () => {
  // EUR 100,000 of cash falling by EUR 5,000 a month through loan payments.
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking', balance: 10000000, date: '2026-01-01' });
  const sav = B.addAccount(b, { name: 'Savings', balance: 0, date: '2026-01-01' });
  const loan = B.addAccount(b, { name: 'Bank loan', balance: -20000000, offBudget: true, date: '2026-01-01' });
  const env = B.addEnvelope(b, { name: 'Loan payment', group: 'Debt' });
  for (const mo of ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']) {
    B.addTransaction(b, { kind: 'transfer', date: `${mo}-05`, amount: 500000, accountId: chk.id, toAccountId: loan.id, envelopeId: env.id });
  }
  const r = F.runway(b, '2026-11-15');
  assert.equal(r.cash, 10000000 - 7 * 500000);
  assert.equal(r.avgMonthlyBurn, 500000);
  assert.equal(r.months, 13);
  // Moving money between two budget accounts changes neither cash nor burn.
  B.addTransaction(b, { kind: 'transfer', date: '2026-09-20', amount: 2000000, accountId: chk.id, toAccountId: sav.id });
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-20', amount: 700000, accountId: sav.id, toAccountId: chk.id });
  assert.deepEqual(F.runway(b, '2026-11-15'), r);
  // A drawdown from the loan is cash, but not negative burn.
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-25', amount: 3000000, accountId: loan.id, toAccountId: chk.id });
  const d = F.runway(b, '2026-11-15');
  assert.equal(d.cash, r.cash + 3000000);
  assert.equal(d.avgMonthlyBurn, 500000);
  assert.equal(d.months, 19);
});

test('forecast: money leaving for an off-budget account lowers the balance, budget-to-budget transfers do not', () => {
  const { b, chk } = cashBudget();
  const sav = B.addAccount(b, { name: 'Savings', balance: 0 });
  const loan = B.addAccount(b, { name: 'Bank loan', balance: -1000000, offBudget: true });
  const env = B.addEnvelope(b, { name: 'Loan payment', group: 'Debt' });
  B.addRecurring(b, { kind: 'transfer', amount: 50000, accountId: chk.id, toAccountId: loan.id, envelopeId: env.id, freq: 'once', next: '2026-11-18' });
  B.addTransaction(b, { kind: 'transfer', date: '2026-11-19', amount: 40000, accountId: chk.id, toAccountId: loan.id, envelopeId: env.id });
  B.addTransaction(b, { kind: 'transfer', date: '2026-11-20', amount: 70000, accountId: chk.id, toAccountId: sav.id });
  // A drawdown really puts cash in the bank, so the projected balance rises.
  B.addTransaction(b, { kind: 'transfer', date: '2026-11-22', amount: 200000, accountId: loan.id, toAccountId: chk.id });
  const f = F.forecast(b, [], { days: 10, today: '2026-11-15' });
  const at = (d) => f.points.find((p) => p.date === d).balance;
  assert.equal(at('2026-11-17'), 600000);
  assert.equal(at('2026-11-18'), 550000);
  assert.equal(at('2026-11-19'), 510000);
  assert.equal(at('2026-11-20'), 510000);
  assert.equal(at('2026-11-22'), 710000);
});

test('profit: Shopify uses document totals; refunds include their IVA', () => {
  const shop = (kind, date, lines) => ({ ...doc(kind, date, lines), source: 'shopify' });
  // Gross sales 100000, less a 3200 fee and a refund of 1000 + 23% IVA = 1230: 95570 reaches the bank.
  const refund = shop('refund', '2026-11-12', [{ rate: 23, base: 1000 }]);
  assert.deepEqual([refund.net, refund.total], [1000, 1230]);
  const docs = [
    shop('payout', '2026-11-14', [{ rate: 0, base: 95570 }]),
    shop('fee', '2026-11-13', [{ rate: 0, base: 3200 }]),
    refund,
    { ...shop('payout', '2026-11-20', [{ rate: 0, base: 99999 }]), status: 'void' },
  ];
  const p = F.profit(docs, { months: 1, today: '2026-11-25' });
  assert.deepEqual(p.shopify.total, { sales: 100000, fees: 3200, refunds: 1230, net: 95570 });
  assert.deepEqual(p.shopify.months, [{ month: '2026-11', sales: 100000, fees: 3200, refunds: 1230, net: 95570 }]);
  // Shopify never reaches profit.
  assert.deepEqual(p.months, [{ month: '2026-11', revenue: 0, costs: 0, profit: 0 }]);
});

test('demo Shopify payouts are gross less fees and refunds, so the figures add back to gross', () => {
  const { demoFinanceDocs } = require('../scripts/demo-finance.js');
  const today = '2026-12-09';
  const s = F.profit(demoFinanceDocs({ today }), { months: 7, today }).shopify.total;
  // Six payouts of gross 1208800 less fees 36856 and the two paid refunds (10455 + 15867).
  assert.equal(s.net, 1208800 - 36856 - 10455 - 15867);
  assert.equal(s.fees, 36856);
  // The third refund (7872) is still open: not yet taken from a payout.
  assert.equal(s.refunds, 10455 + 15867 + 7872);
  assert.equal(s.sales, 1208800 + 7872);
});

test('an invoice with no due date is due 30 days after its date', () => {
  const today = '2026-11-15';
  const fresh = doc('sale_invoice', '2026-11-01', [{ rate: 0, base: 10000 }], { number: 'FT 1', due_date: null }); // due 1 Dec
  const old = doc('sale_invoice', '2026-10-01', [{ rate: 0, base: 20000 }], { number: 'FT 2', due_date: null }); // due 31 Oct
  const set = doc('sale_invoice', '2026-11-01', [{ rate: 0, base: 5000 }], { number: 'FT 3', due_date: '2026-11-20' });
  const r = F.owedToYou([fresh, old, set], today);
  assert.deepEqual(r.rows.map((x) => [x.number, x.due_date, x.dueDate, x.dueAssumed, x.overdue, x.daysOverdue]), [
    ['FT 2', null, '2026-10-31', true, true, 15],
    ['FT 3', '2026-11-20', '2026-11-20', false, false, 0],
    ['FT 1', null, '2026-12-01', true, false, 0],
  ]);
  assert.equal(r.total, 35000);
  assert.equal(r.overdueTotal, 20000);
  const bill = doc('purchase_invoice', '2026-11-01', [{ rate: 0, base: 7000 }], { due_date: null });
  const bills = F.billsToPay([bill], today);
  assert.deepEqual([bills.rows[0].dueDate, bills.rows[0].dueAssumed, bills.rows[0].overdue, bills.overdueTotal], ['2026-12-01', true, false, 0]);
  // The forecast expects both on the assumed due date, not straight away.
  const { b } = cashBudget();
  const f = F.forecast(b, [fresh, bill], { days: 30, today });
  const at = (d) => f.points.find((p) => p.date === d).balance;
  assert.equal(at('2026-11-30'), 600000);
  assert.equal(at('2026-12-01'), 600000 + 10000 - 7000);
  // With no date at all there is nothing to count from: never overdue.
  const undated = doc('sale_invoice', '2026-11-01', [{ rate: 0, base: 100 }], { due_date: null, over: { date: null } });
  const u = F.owedToYou([undated], today).rows[0];
  assert.deepEqual([u.dueDate, u.dueAssumed, u.overdue, u.daysOverdue], [null, false, false, 0]);
});

test('ivaPeriod: an IVA credit from the period just before carries until this period is paid', () => {
  const docs = [
    doc('purchase_invoice', '2026-08-10', [{ rate: 23, base: 100000 }]), // Q3: a 23000 credit
    doc('sale_invoice', '2026-11-02', [{ rate: 23, base: 200000 }]), // Q4: 46000
  ];
  const q3 = { start: '2026-07-01', end: '2026-09-30', due: -23000, carryIn: 0, payment: 0, carryOut: -23000, paid: false, overdue: false, filingDeadline: '2026-11-20', paymentDeadline: '2026-11-25' };
  const before = F.ivaPeriod(docs, { period: 'quarter', today: '2026-11-15' });
  assert.deepEqual(before.previous, [q3]);
  assert.deepEqual([before.carryIn, before.payment], [-23000, 23000]);
  assert.equal(before.totalDue, 23000);
  // Q3's own payment date has passed, but the credit carries into the Q4 return.
  for (const today of ['2026-11-26', '2026-12-31']) {
    const after = F.ivaPeriod(docs, { period: 'quarter', today });
    assert.deepEqual(after.previous, [], today);
    assert.deepEqual([after.carryIn, after.payment], [-23000, 23000], today);
    assert.equal(after.totalDue, 23000, today);
    assert.deepEqual(F.ivaSetAside(after, 0), { setAsideMore: 23000 });
  }
  // Monthly: a credit keeps moving forward, past its own date, until a return uses it.
  const monthly = [
    doc('purchase_invoice', '2026-10-05', [{ rate: 23, base: 10000 }]), // Oct: -2300, payment 28 Dec
    doc('purchase_invoice', '2026-11-05', [{ rate: 23, base: 20000 }]), // Nov: -4600, payment 25 Jan
    doc('sale_invoice', '2026-12-05', [{ rate: 23, base: 30000 }]), // Dec: 6900
  ];
  const m = F.ivaPeriod(monthly, { period: 'month', today: '2026-12-30' });
  assert.deepEqual(m.previous.map((p) => [p.start, p.due, p.carryIn, p.carryOut]), [['2026-11-01', -4600, -2300, -6900]]);
  assert.deepEqual([m.carryIn, m.payment, m.carryOut], [-6900, 0, 0]);
  assert.equal(m.totalDue, 0); // 0.4.0 dropped October's credit here and asked for 2300
  const m2 = F.ivaPeriod(monthly, { period: 'month', today: '2026-12-10' });
  assert.deepEqual(m2.previous.map((p) => [p.start, p.due, p.carryIn, p.carryOut]), [['2026-10-01', -2300, 0, -2300], ['2026-11-01', -4600, -2300, -6900]]);
  assert.equal(m2.totalDue, 0);
});

// The bank-import preview (app.js fillInvoiceSlots) re-matches only the rows a document can affect
// when it is accepted (taken out of the pool) or unlinked (put back): a row whose answer changes
// must be one the document is suggested for on its own, or one with its outstanding amount.
test('matchInvoice: taking a document out changes only rows it matches alone or shares an amount with', () => {
  let a = 7;
  const r = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = (list) => list[Math.floor(r() * list.length)];
  const day = (n) => new Date(Date.UTC(2026, 11, 10) + n * 864e5).toISOString().slice(0, 10);
  const mayChange = (row, d) => Math.abs(row.amount) === (d.total || 0) - (d.paid_amount || 0) || F.matchInvoice(row, [d]).length > 0;
  const top = (list) => (list[0] ? list[0].id : '');
  let changed = 0;
  for (let world = 0; world < 150; world++) {
    const parties = Array.from({ length: 2 + Math.floor(r() * 5) }, (_, i) => ({ name: pick(['Cliente Exemplo Lda', 'Fornecedor Teste SA', 'Atlas Motores', 'Beta Servicos Lda']), nif: String(500000000 + i * 7 + world) }));
    const amounts = [12300, 49200, 10000, 25000, 7777];
    const docs = Array.from({ length: 3 + Math.floor(r() * 8) }, (_, i) => {
      const sale = r() < 0.6;
      const total = pick(amounts);
      const status = pick(['open', 'open', 'partial', 'paid']);
      return { id: `d${i}`, kind: sale ? 'sale_invoice' : 'purchase_invoice', number: `${sale ? 'FT' : 'FC'} 26/${100 + Math.floor(r() * 15)}`, date: day(-Math.floor(r() * 30)), due_date: day(Math.floor(r() * 20) - 5),
        party: pick(parties), total, paid_amount: status === 'partial' ? pick([0, 2300]) : status === 'paid' ? total : 0, status };
    });
    const open = docs.filter((d) => d.status !== 'paid');
    const rows = Array.from({ length: 10 }, () => {
      const d = pick(docs);
      const sign = d.kind === 'sale_invoice' ? 1 : -1;
      const amount = sign * (r() < 0.6 ? d.total - d.paid_amount : pick(amounts));
      const payee = pick([`TRF ${d.party.name}`, `PAG ${d.number}`, `NIF ${d.party.nif}`, `NIF ${pick(parties).nif} ${d.number}`, 'COMPRA LOJA', `${pick(parties).name} ${d.number}`]);
      return { date: day(-Math.floor(r() * 25)), amount, payee, memo: '' };
    });
    for (let k = 0; k < 4 && open.length; k++) {
      const taken = open.filter(() => r() < 0.3).map((d) => d.id);
      const d = pick(open);
      const withIt = new Set(taken.filter((x) => x !== d.id));
      const without = new Set([...taken, d.id]);
      for (const row of rows) {
        const before = top(F.matchInvoice(row, docs, { linkedDocIds: withIt }));
        const after = top(F.matchInvoice(row, docs, { linkedDocIds: without }));
        if (before === after) continue;
        changed++;
        assert.ok(mayChange(row, d), `${JSON.stringify(row)}: ${before} -> ${after} when ${d.id} is taken`);
      }
    }
  }
  assert.ok(changed > 100, `the fixture changed only ${changed} answers`);
});

// ---- 0.4.1 audit fixes ----

// matchInvoice as it was in 0.4.0 (commit 83ebcf6), kept verbatim as the reference the faster
// version must agree with on every case.
const ref040 = (() => {
  const DAY = 86400000;
  const toMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const diffDays = (a, b) => Math.round((toMs(a) - toMs(b)) / DAY);
  const live = (docs) => (docs || []).filter((d) => d && d.status !== 'void');
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const NAME_NOISE = new Set(['lda', 'limitada', 'sa', 'unipessoal', 'sociedade', 'de', 'da', 'do', 'dos', 'das', 'e', 'the', 'ltd', 'inc', 'sl', 'llc', 'gmbh']);
  function nameInText(name, text) {
    const tokens = norm(name).split(' ').filter((t) => t.length >= 2 && !NAME_NOISE.has(t));
    if (!tokens.length || tokens.join('').length < 3) return false;
    const words = new Set(text.split(' '));
    return tokens.every((t) => words.has(t));
  }
  function numberInText(number, lowerText) {
    const chars = String(number || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (chars.length < 3) return false;
    const re = new RegExp(`(^|[^a-z0-9])${chars.split('').join('[^a-z0-9]*')}($|[^a-z0-9])`);
    return re.test(lowerText);
  }
  const hasNif = (raw, nif) => nif.length >= 5 && new RegExp(`(^|\\D)${nif}(\\D|$)`).test(raw);
  return function matchInvoice(tx, docs, { windowDays = 10, linkedDocIds } = {}) {
    const amount = Number(tx && tx.amount) || 0;
    if (!amount) return [];
    const kind = amount > 0 ? 'sale_invoice' : 'purchase_invoice';
    const raw = `${tx.payee || ''} ${tx.memo || ''}`;
    const text = norm(raw);
    const lower = raw.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const allNifs = new Set(live(docs).map((d) => String((d.party && d.party.nif) || '').replace(/\D/g, '')).filter((n) => n.length >= 5));
    const candidates = [];
    for (const d of live(docs)) {
      if (d.kind !== kind || (d.status !== 'open' && d.status !== 'partial')) continue;
      if (linkedDocIds && linkedDocIds.has(d.id)) continue;
      const outstanding = (d.total || 0) - (d.paid_amount || 0);
      if (outstanding > 0) candidates.push({ d, outstanding });
    }
    const sameAmount = candidates.filter((c) => c.outstanding === Math.abs(amount)).length;
    const out = [];
    for (const { d, outstanding } of candidates) {
      let score = 0;
      const why = [];
      const exact = outstanding === Math.abs(amount);
      if (exact) { score += 50; why.push('exact amount'); }
      const dates = [['due date', d.due_date], ['invoice date', d.date]].filter((x) => x[1])
        .map(([label, date]) => ({ label, date, dist: Math.abs(diffDays(tx.date, date)) }))
        .sort((a, c) => a.dist - c.dist);
      const near = dates[0];
      if (near && near.dist <= windowDays) {
        score += 20;
        why.push(`${near.dist} day${near.dist === 1 ? '' : 's'} from the ${near.label} (${near.date})`);
      }
      const party = d.party || {};
      const nif = String(party.nif || '').replace(/\D/g, '');
      let identity = false;
      if (hasNif(raw, nif)) { score += 40; identity = true; why.push('NIF in the description'); }
      else if (party.name && nameInText(party.name, text)) { score += 25; identity = true; why.push('client name in the description'); }
      if (numberInText(d.number, lower)) { score += 30; identity = true; why.push('invoice number in the description'); }
      for (const other of allNifs) {
        if (other !== nif && hasNif(raw, other)) { score -= 100; why.push('NIF of a different party in the description'); break; }
      }
      if (!identity && !(exact && sameAmount === 1)) continue;
      if (score >= 70) out.push({ id: d.id, number: d.number, party: d.party, score, reason: why.join(', '), _dist: near ? near.dist : 1e9 });
    }
    out.sort((a, b) => b.score - a.score || a._dist - b._dist || String(a.number).localeCompare(String(b.number)));
    if (out.length > 1 && out[0].score === out[1].score) return [];
    return out.map(({ _dist, ...m }) => m);
  };
})();

// A small seeded generator, so a failing case can be replayed.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Random pools of documents and bank rows built from the same parties, names and numbers, so
// NIFs, names, invoice numbers, amounts and dates collide often.
function matchFixture(seed) {
  const r = rng(seed);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const words = ['Ação', 'Verde', 'Oficina', 'Exemplo', 'Moto', 'Clube', 'Fictício', 'Peças', 'Demo', 'Lda', 'SA', 'Unipessoal', 'da', 'Ribeira', 'Studio', 'Beta', 'Gama', 'Ló', 'X', 'Ab'];
  const parties = Array.from({ length: 2 + Math.floor(r() * 7) }, (_, i) => {
    const digits = String(500000000 + Math.floor(r() * 2000));
    const nif = pick([digits, `PT${digits}`, `PT ${digits.slice(0, 3)} ${digits.slice(3)}`, digits.slice(0, 4), '', null, `${digits}1`]);
    const name = pick([null, '', ...Array.from({ length: 4 }, () => Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(words)).join(' '))]);
    return pick([null, { name, nif, country: 'PT' }, { name, nif, country: 'PT' }, { name: `Cliente ${i}`, nif, country: 'PT' }]);
  });
  const amounts = [12300, 61500, 123000, 24600, 5000, 99999];
  const days = ['2026-11-01', '2026-11-05', '2026-11-10', '2026-11-11', '2026-11-20', '2026-11-21', '2026-10-31', '2026-12-02'];
  const numbers = ['FT 26/150', 'FT 26/151', 'FT26/1510', 'FC 2026/09', 'NC 26/7', 'A1', 'FT 26/15', null, 'Fatura nº 26-150'];
  const docs = Array.from({ length: 3 + Math.floor(r() * 25) }, (_, i) => {
    const total = pick(amounts);
    const status = pick(['open', 'open', 'partial', 'paid', 'void']);
    return {
      id: `moloni:R${seed}-${i}`, source: 'moloni',
      kind: pick(['sale_invoice', 'sale_invoice', 'purchase_invoice', 'purchase_invoice', 'sale_credit_note', 'receipt']),
      number: pick(numbers), date: pick([...days, null]), due_date: pick([...days, null, null]), party: pick(parties), net: total, vat: [], total,
      status, paid_amount: status === 'partial' ? pick([1000, 2300, total]) : status === 'paid' ? total : pick([0, null]),
    };
  });
  const linkedDocIds = r() < 0.3 ? new Set(docs.filter(() => r() < 0.2).map((d) => d.id)) : undefined;
  const texts = () => {
    const bits = [];
    for (let k = Math.floor(r() * 4); k > 0; k--) {
      const p = pick(parties);
      const d = pick(docs);
      bits.push(pick(['TRF', 'SEPA', 'PAG', '123456', 'ref 9876543', p && p.nif ? String(p.nif) : '', p && p.nif ? String(p.nif).replace(/\D/g, '') : '',
        p && p.name ? String(p.name).toUpperCase() : '', p && p.name ? String(p.name).normalize('NFD').replace(/[̀-ͯ]/g, '') : '',
        d.number ? String(d.number).replace(/\s/g, '') : '', d.number || '', `${String(500000000 + Math.floor(r() * 2000))}9`, 'PT500000001']));
    }
    return bits.join(pick([' ', '-', '', '/']));
  };
  const rows = Array.from({ length: 12 }, () => ({
    date: pick(days), amount: pick([...amounts, ...amounts.map((a) => -a), 0, 10000, -2300, 11300]),
    payee: pick([texts(), texts(), '', undefined]), memo: pick([texts(), '', undefined]),
  }));
  return { docs, rows, linkedDocIds, windowDays: pick([undefined, 10, 15, 0]) };
}

test('matchInvoice: the same suggestions as 0.4.0 with the 0.4.2 rules on thousands of random cases', () => {
  let compared = 0;
  let suggested = 0;
  let changed = 0;
  for (let seed = 1; seed <= 600; seed++) {
    const { docs, rows, linkedDocIds, windowDays } = matchFixture(seed);
    const opts = { linkedDocIds, ...(windowDays === undefined ? {} : { windowDays }) };
    for (const tx of rows) {
      const want = ref042(tx, docs, opts);
      assert.deepEqual(F.matchInvoice(tx, docs, opts), want, `seed ${seed}, row ${JSON.stringify(tx)}`);
      compared++;
      if (want.length) suggested++;
      if (JSON.stringify(want) !== JSON.stringify(ref040(tx, docs, opts))) changed++;
    }
  }
  assert.equal(compared, 7200);
  assert.ok(suggested > 500, `only ${suggested} rows had a suggestion: the fixture does not exercise matching`);
  assert.ok(changed > 20, `the 0.4.2 rules changed only ${changed} answers: the fixture does not exercise them`);
});

test('matchInvoice: the same suggestions as 0.4.0 on the audit cases, but for the two refunds (CO-7)', () => {
  const C1 = { name: 'Oficina Exemplo Lda', nif: '500000001', country: 'PT' };
  const C2 = { name: 'Moto Clube Fictício', nif: 'PT500000002', country: 'PT' };
  const S1 = { name: 'Peças Demo Distribuição SA', nif: '500000101', country: 'PT' };
  const docs = [
    doc('sale_invoice', '2026-11-20', [{ rate: 23, base: 100000 }], { id: 'moloni:FT 26/150', number: 'FT 26/150', party: C1, due_date: '2026-11-30' }),
    doc('sale_invoice', '2026-11-21', [{ rate: 23, base: 50000 }], { id: 'moloni:FT 26/151', number: 'FT 26/151', party: C2, due_date: '2026-12-01' }),
    doc('purchase_invoice', '2026-10-01', [{ rate: 23, base: 20000 }], { id: 'moloni:FC 26/9', number: 'FC 26/9', party: S1, over: { status: 'paid', paid_amount: 24600 } }),
    doc('purchase_invoice', '2026-11-22', [{ rate: 23, base: 30000 }], { id: 'moloni:FC 26/10', number: 'FC 26/10', party: S1, due_date: '2026-12-02' }),
  ];
  const rows = [
    { date: '2026-11-28', amount: 123000, payee: 'TRF 500000001' },
    { date: '2026-11-28', amount: 61500, payee: 'TRF PT500000002' },
    { date: '2026-11-28', amount: 61500, payee: 'MOTO CLUBE FICTICIO' },
    { date: '2026-12-20', amount: 61500, payee: 'PAG FT26/151' },
    { date: '2026-11-28', amount: -123000, payee: 'X' },
    { date: '2026-11-28', amount: 123000, payee: 'TRF PECAS DEMO DISTRIBUICAO SA DEVOLUCAO' },
    { date: '2026-11-28', amount: 123000, payee: 'TRF 500000101 DEVOLUCAO' },
    { date: '2026-11-28', amount: -36900, payee: 'TRF OFICINA EXEMPLO LDA REEMBOLSO' },
    { date: '2026-12-25', amount: 123000, payee: 'X' },
    { date: '2026-10-05', amount: -24600, payee: 'FC 26/9' },
    { date: '2026-11-28', amount: 123000, payee: 'TRF 5000000011 FT 26/1500' },
  ];
  // A supplier's refund (5) and a refund to a client (7) name another known party: no suggestion.
  rows.forEach((tx, i) => assert.deepEqual(F.matchInvoice(tx, docs), i === 5 || i === 7 ? [] : ref040(tx, docs), JSON.stringify(tx)));
  for (const tx of rows) assert.deepEqual(F.matchInvoice(tx, docs), ref042(tx, docs), JSON.stringify(tx));
  assert.equal(F.matchInvoice(rows[0], docs)[0].number, 'FT 26/150');
});

test('matchInvoice: 200 bank rows against 1,000 known NIFs take under 200 ms', () => {
  // A motorcycle shop: one paid invoice per past client, 40 open invoices and 40 open bills, in
  // the pool the bank import builds (the open documents plus one document per other known NIF).
  const mk = (i, kind, status, nif, total, date) => ({ id: `moloni:X${i}`, source: 'moloni', kind, number: `FT 26/${i}`, date, due_date: date,
    party: { name: `Cliente ${i} Exemplo`, nif: String(nif), country: 'PT' }, net: total, vat: [], total, status, paid_amount: status === 'paid' ? total : 0 });
  const docs = [];
  let i = 0;
  for (let k = 0; k < 1000; k++) docs.push(mk(i++, 'sale_invoice', 'paid', 500000000 + k, 10000 + k, '2026-06-01'));
  for (let k = 0; k < 40; k++) docs.push(mk(i++, 'sale_invoice', 'open', 600000000 + k, 50000 + k * 7, '2026-11-20'));
  for (let k = 0; k < 40; k++) docs.push(mk(i++, 'purchase_invoice', 'open', 700000000 + k, 40000 + k * 7, '2026-11-20'));
  const rows = Array.from({ length: 200 }, (_, r) => ({ date: '2026-11-25', amount: r % 2 ? 50000 + (r % 40) * 7 : -(9999 + r),
    payee: r % 5 ? `TRF SEPA ${r} PAGAMENTO` : `TRF ${600000000 + (r % 40)} CLIENTE`, memo: r % 3 ? 'ref 123456' : `NIF ${500000000 + r}` }));
  const run = () => { const t0 = performance.now(); let hits = 0; for (const tx of rows) hits += F.matchInvoice(tx, docs).length; return { ms: performance.now() - t0, hits }; };
  run(); // warm up
  const runs = [run(), run(), run()];
  const best = Math.min(...runs.map((x) => x.ms));
  assert.ok(best < 200, `200 rows took ${Math.round(best)} ms`);
  assert.ok(runs[0].hits > 0, 'the fixture never matches');
  // And the answers are still the 0.4.0 ones.
  for (const tx of rows.slice(0, 40)) assert.deepEqual(F.matchInvoice(tx, docs), ref040(tx, docs));
});

// IVA credit only moves forward: it goes into the next return and never reduces what an
// earlier return asks for. Each open period: due, credit carried in, payment, credit carried out.
const ivaRow = (p) => ({ start: p.start, due: p.due, carryIn: p.carryIn, payment: p.payment, carryOut: p.carryOut, paymentDeadline: p.paymentDeadline });

test('ivaPeriod: a later credit never nets against an earlier payment (case A, quarterly)', () => {
  const docs = [
    doc('sale_invoice', '2026-11-10', [{ rate: 23, base: 100000 }]), // Q4 charged 23000
    doc('purchase_invoice', '2026-11-12', [{ rate: 23, base: 19130 }]), // Q4 deductible 4400 -> 18600 due
    doc('purchase_invoice', '2027-01-15', [{ rate: 23, base: 130435 }]), // Q1 deductible 30000 -> a credit
  ];
  const r = F.ivaPeriod(docs, { period: 'quarter', today: '2027-02-10' });
  assert.deepEqual(r.previous.map(ivaRow), [{ start: '2026-10-01', due: 18600, carryIn: 0, payment: 18600, carryOut: 0, paymentDeadline: '2027-02-25' }]);
  assert.deepEqual([r.due, r.carryIn, r.payment, r.carryOut], [-30000, 0, 0, -30000]);
  assert.equal(r.totalDue, 18600);
  assert.deepEqual(r.toPay, [{ start: '2026-10-01', end: '2026-12-31', amount: 18600, paymentDeadline: '2027-02-25' }]);
  assert.deepEqual(F.ivaSetAside(r, 0), { setAsideMore: 18600 });
});

test('ivaPeriod: a later credit never nets against an earlier payment (case B, monthly)', () => {
  const docs = [
    doc('sale_invoice', '2027-01-10', [{ rate: 23, base: 100000 }]), // January owes 23000
    doc('purchase_invoice', '2027-02-10', [{ rate: 23, base: 200000 }]), // February: a 46000 credit
  ];
  const r = F.ivaPeriod(docs, { period: 'month', today: '2027-03-10' });
  assert.deepEqual(r.previous.map(ivaRow), [
    { start: '2027-01-01', due: 23000, carryIn: 0, payment: 23000, carryOut: 0, paymentDeadline: '2027-03-25' },
    { start: '2027-02-01', due: -46000, carryIn: 0, payment: 0, carryOut: -46000, paymentDeadline: '2027-04-26' }, // 25 Apr 2027: Sunday and a holiday
  ]);
  assert.deepEqual([r.due, r.carryIn, r.payment, r.carryOut], [0, -46000, 0, -46000]);
  assert.equal(r.totalDue, 23000);
  assert.deepEqual(r.toPay.map((p) => [p.start, p.amount, p.paymentDeadline]), [['2027-01-01', 23000, '2027-03-25']]);
});

test('ivaPeriod: an earlier credit goes into the next return, before and after its own deadline (case C)', () => {
  const docs = [
    doc('purchase_invoice', '2027-01-10', [{ rate: 23, base: 200000 }]), // January: a 46000 credit
    doc('sale_invoice', '2027-02-10', [{ rate: 23, base: 100000 }]), // February owes 23000 before the credit
  ];
  const feb = { start: '2027-02-01', due: 23000, carryIn: -46000, payment: 0, carryOut: -23000, paymentDeadline: '2027-04-26' };
  const before = F.ivaPeriod(docs, { period: 'month', today: '2027-03-20' });
  assert.deepEqual(before.previous.map(ivaRow), [{ start: '2027-01-01', due: -46000, carryIn: 0, payment: 0, carryOut: -46000, paymentDeadline: '2027-03-25' }, feb]);
  assert.equal(before.totalDue, 0);
  assert.deepEqual(before.toPay, []);
  // After January's own deadline its credit still reaches February's return.
  const after = F.ivaPeriod(docs, { period: 'month', today: '2027-03-28' });
  assert.deepEqual(after.previous.map(ivaRow), [feb]);
  assert.deepEqual([after.carryIn, after.payment, after.carryOut], [-23000, 0, -23000]);
  assert.equal(after.totalDue, 0);
  assert.deepEqual(F.ivaSetAside(after, 0), { setAsideMore: 0 });
  // And on into March's return, after February's deadline too.
  const later = F.ivaPeriod(docs, { period: 'month', today: '2027-04-27' });
  assert.deepEqual([later.carryIn, later.payment, later.totalDue], [-23000, 0, 0]);
});

test('ivaPeriod: each period keeps its own payment deadline', () => {
  const q = [
    doc('sale_invoice', '2026-11-10', [{ rate: 23, base: 80870 }]), // Q4 2026: 18600, pay by 25 Feb
    doc('sale_invoice', '2027-01-20', [{ rate: 23, base: 217391 }]), // Q1 2027 so far: 50000, pay by 25 May
  ];
  const r = F.ivaPeriod(q, { period: 'quarter', today: '2027-02-10' });
  assert.equal(r.totalDue, 68600);
  assert.deepEqual(r.toPay, [
    { start: '2026-10-01', end: '2026-12-31', amount: 18600, paymentDeadline: '2027-02-25' },
    { start: '2027-01-01', end: '2027-03-31', amount: 50000, paymentDeadline: '2027-05-25' },
  ]);
  // Monthly: October (25 Dec is a holiday), November and December each by their own date.
  const m = [
    doc('sale_invoice', '2026-10-05', [{ rate: 23, base: 10000 }]),
    doc('sale_invoice', '2026-11-05', [{ rate: 23, base: 20000 }]),
    doc('sale_invoice', '2026-12-05', [{ rate: 23, base: 30000 }]),
  ];
  assert.deepEqual(F.ivaPeriod(m, { period: 'month', today: '2026-12-10' }).toPay.map((p) => [p.start, p.amount, p.paymentDeadline]),
    [['2026-10-01', 2300, '2026-12-28'], ['2026-11-01', 4600, '2027-01-25'], ['2026-12-01', 6900, '2027-02-25']]);
  // June and July are both paid in September (the August deadline moves), August in October.
  const summer = [
    doc('sale_invoice', '2027-06-05', [{ rate: 23, base: 10000 }]),
    doc('sale_invoice', '2027-07-05', [{ rate: 23, base: 20000 }]),
    doc('purchase_invoice', '2027-08-05', [{ rate: 23, base: 5000 }]), // August: a 1150 credit, into September's return
    doc('sale_invoice', '2027-09-05', [{ rate: 23, base: 10000 }]),
  ];
  const s = F.ivaPeriod(summer, { period: 'month', today: '2027-09-10' });
  assert.deepEqual(s.previous.map((p) => [p.start, p.payment, p.carryOut, p.filingDeadline, p.paymentDeadline]), [
    ['2027-06-01', 2300, 0, '2027-09-20', '2027-09-27'],
    ['2027-07-01', 4600, 0, '2027-09-20', '2027-09-27'],
    ['2027-08-01', 0, -1150, '2027-10-20', '2027-10-25'],
  ]);
  assert.deepEqual([s.carryIn, s.payment, s.paymentDeadline], [-1150, 1150, '2027-11-25']);
  assert.equal(s.totalDue, 2300 + 4600 + 1150);
});

test('ivaPeriod: an earlier period counts as paid when the IVA envelope has spent its payment since the period ended', () => {
  const docs = [
    doc('sale_invoice', '2026-11-10', [{ rate: 23, base: 100000 }]), // Q4 2026: 23000
    doc('sale_invoice', '2027-01-20', [{ rate: 23, base: 20000 }]), // Q1 2027 so far: 4600
  ];
  const today = '2027-02-15';
  const at = (payments) => F.ivaPeriod(docs, { period: 'quarter', today, payments });
  // Nothing known: Q4 may not be paid yet.
  const unknown = at(undefined);
  assert.deepEqual(unknown.previous.map((p) => [p.payment, p.paid]), [[23000, false]]);
  assert.equal(unknown.totalDue, 27600);
  // Paid from the envelope on 12 Feb: only Q1 so far is owed, and the envelope's 46.00 covers it.
  const paid = at([{ date: '2027-02-12', amount: 23000 }]);
  assert.deepEqual(paid.previous.map((p) => [p.payment, p.paid, p.paidOn]), [[23000, true, '2027-02-12']]);
  assert.equal(paid.totalDue, 4600);
  assert.deepEqual(paid.toPay.map((p) => [p.start, p.amount]), [['2027-01-01', 4600]]);
  assert.deepEqual(F.ivaSetAside(paid, 4600), { setAsideMore: 0 });
  // Two payments that add up to it do not count (IVA is paid with one reference; review round 2).
  assert.equal(at([{ date: '2027-01-30', amount: 13000 }, { date: '2027-02-12', amount: 10000 }]).totalDue, 27600);
  // Too little, spent before the period ended, or dated after today: not paid.
  for (const payments of [[{ date: '2027-02-12', amount: 22999 }], [{ date: '2026-12-20', amount: 23000 }], [{ date: '2027-02-20', amount: 23000 }]]) {
    const r = at(payments);
    assert.equal(r.previous[0].paid, false, JSON.stringify(payments));
    assert.equal(r.totalDue, 27600, JSON.stringify(payments));
  }
});

test('ivaPeriod: a payment for a closed period is not taken as paying a later one', () => {
  const docs = [
    doc('sale_invoice', '2026-09-10', [{ rate: 23, base: 10000 }]), // September: 2300, paid by 25 Nov
    doc('sale_invoice', '2026-10-10', [{ rate: 23, base: 20000 }]), // October: 4600, pay by 28 Dec
  ];
  const sept = { date: '2026-11-24', amount: 2300 }; // after October ended, but it paid September
  const r = F.ivaPeriod(docs, { period: 'month', today: '2026-12-10', payments: [sept] });
  assert.deepEqual(r.previous.map((p) => [p.start, p.payment, p.paid]), [['2026-10-01', 4600, false], ['2026-11-01', 0, false]]);
  assert.equal(r.totalDue, 4600);
  const both = F.ivaPeriod(docs, { period: 'month', today: '2026-12-10', payments: [sept, { date: '2026-12-05', amount: 4600 }] });
  assert.deepEqual(both.previous.map((p) => [p.start, p.paid]), [['2026-10-01', true], ['2026-11-01', false]]);
  assert.equal(both.totalDue, 0);
});

// Open credit notes: the CRM's documents do not say which invoice a credit note belongs to, so
// an open one is taken off the same party's open invoices (by NIF, else by name).
test('open credit notes reduce Owed to you, Bills to pay and the forecast', () => {
  const C1 = { name: 'Oficina Exemplo Lda', nif: '500000001', country: 'PT' };
  const S1 = { name: 'Peças Demo Distribuição SA', nif: '500000101', country: 'PT' };
  const docs = [
    doc('sale_invoice', '2026-11-20', [{ rate: 23, base: 100000 }], { id: 'moloni:FT 26/150', number: 'FT 26/150', party: C1, due_date: '2026-12-20' }), // 1,230.00
    doc('sale_credit_note', '2026-11-25', [{ rate: 23, base: 20000 }], { id: 'moloni:NC 26/7', number: 'NC 26/7', party: C1, due_date: '2026-12-20' }), // 246.00 back
    doc('purchase_invoice', '2026-11-22', [{ rate: 23, base: 300000 }], { id: 'moloni:FC 26/10', number: 'FC 26/10', party: S1, due_date: '2026-12-22' }), // 3,690.00
    doc('purchase_credit_note', '2026-11-28', [{ rate: 23, base: 50000 }], { id: 'moloni:NCF 26/3', number: 'NCF 26/3', party: S1, due_date: '2026-12-22' }), // 615.00 back
  ];
  const today = '2026-12-10';
  const owed = F.owedToYou(docs, today);
  assert.equal(owed.total, 98400);
  assert.equal(owed.credited, 24600);
  // The IVA column is the IVA in what is still owed: 230.00 x 984 / 1,230.
  assert.deepEqual(owed.rows.map((r) => [r.number, r.outstanding, r.credited, r.creditNotes, r.vat]), [['FT 26/150', 98400, 24600, ['NC 26/7'], 18400]]);
  const bills = F.billsToPay(docs, today);
  assert.equal(bills.total, 307500);
  assert.deepEqual(bills.rows.map((r) => [r.number, r.outstanding, r.credited, r.creditNotes]), [['FC 26/10', 307500, 61500, ['NCF 26/3']]]);
  const b = B.create();
  B.addAccount(b, { name: 'Conta', balance: 0, date: '2026-01-01' });
  const fc = F.forecast(b, docs, { days: 90, today });
  assert.equal(fc.points.find((p) => p.date === '2027-01-01').balance, 98400 - 307500);
});

test('credit notes: same party only, earliest due first, never below zero; settled ones ignored', () => {
  const today = '2026-12-10';
  const A = { name: 'Ação Verde, Lda.', nif: 'PT 500 000 001', country: 'PT' };
  const Z = { name: 'Outro Cliente', nif: '500000009', country: 'PT' };
  const inv = (number, due, base, party, over) => doc('sale_invoice', '2026-10-01', [{ rate: 0, base }], { number, due_date: due, party, over });
  const cn = (number, base, party, over) => doc('sale_credit_note', '2026-11-30', [{ rate: 0, base }], { number, party, over });
  const docs = [
    inv('FT 1', '2026-12-20', 24600, A),
    inv('FT 2', '2026-11-01', 12300, A), // overdue: credited first
    inv('FT 3', '2026-12-15', 50000, Z),
    cn('NC 1', 18450, { name: 'Acao Verde Lda', nif: '500000001', country: 'PT' }), // the same NIF without "PT"
  ];
  const r = F.owedToYou(docs, today);
  assert.deepEqual(r.rows.map((x) => [x.number, x.outstanding, x.credited || 0, x.overdue]), [['FT 3', 50000, 0, false], ['FT 1', 18450, 6150, false]]);
  assert.deepEqual([r.total, r.overdueTotal, r.credited], [68450, 0, 18450]);
  // Without a NIF the name decides (accents, case and "Lda" ignored); a nameless note decides nothing.
  const byName = F.owedToYou([inv('FT 4', '2026-12-20', 10000, { name: 'Ação Verde Lda', nif: '', country: 'PT' }),
    cn('NC 2', 4000, { name: 'ACAO VERDE, LDA', nif: null, country: 'PT' }), cn('NC 3', 1000, null)], today);
  assert.deepEqual([byName.total, byName.rows[0].credited], [6000, 4000]);
  // More credit than the party owes: that party owes nothing, and nobody else is touched.
  const big = F.owedToYou([inv('FT 5', '2026-12-20', 10000, A), inv('FT 6', '2026-12-20', 7000, Z), cn('NC 4', 25000, A)], today);
  assert.deepEqual(big.rows.map((x) => [x.number, x.outstanding]), [['FT 6', 7000]]);
  assert.deepEqual([big.total, big.credited], [7000, 10000]);
  // Paid, void, linked or partly settled credit notes.
  const settled = [cn('NC 5', 1000, A, { status: 'paid', paid_amount: 1000 }), cn('NC 6', 1000, A, { status: 'void' }),
    cn('NC 7', 1000, A, { id: 'moloni:NC7' }), cn('NC 8', 3000, A, { status: 'partial', paid_amount: 2000 })];
  const s = F.owedToYou([inv('FT 7', '2026-12-20', 10000, A), ...settled], today, { linkedDocIds: new Set(['moloni:NC7']) });
  assert.deepEqual([s.total, s.rows[0].creditNotes], [9000, ['NC 8']]);
  // A part-paid invoice's IVA column is the IVA in what is left (CO-13): 230.00 x 30 / 1,230.
  const part = doc('sale_invoice', '2026-11-01', [{ rate: 23, base: 100000 }], { over: { status: 'partial', paid_amount: 120000 } });
  assert.equal(F.owedToYou([part], today).rows[0].vat, 561);
});

// A van loan tracked on an off-budget account, 285.00 a month paid from the bank on the 26th.
function loanBudget() {
  const L = require('../src/loans.js');
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Conta', balance: 300000, date: '2026-06-01' });
  const loan = B.addAccount(b, { name: 'Empréstimo carrinha', balance: -1450000, date: '2026-06-01', offBudget: true });
  loan.loan = L.normalizeLoan({ rate: 4.2, payment: 28500, original: 1800000, startDate: '2026-06-01' });
  const env = B.addEnvelope(b, { name: 'Prestação', group: 'Negócio' });
  for (const m of ['06', '07', '08', '09', '10', '11']) {
    B.addTransaction(b, { kind: 'income', date: `2026-${m}-01`, payee: 'Vendas', amount: 28500, accountId: chk.id });
    B.addTransaction(b, { kind: 'transfer', date: `2026-${m}-26`, payee: 'Prestação', amount: 28500, envelopeId: env.id, accountId: chk.id, toAccountId: loan.id });
  }
  return { b, chk, loan, env, L };
}
// A repeating transfer as a scheduled rule stores it (batch TX lets transfers repeat).
const monthlyTransfer = (b, from, to, amount, next, envelopeId = null) => {
  const rule = { id: `rule-${to}-${next}`, kind: 'transfer', amount, payee: 'Transfer', note: '', envelopeId, accountId: from, toAccountId: to, freq: 'monthly', every: 1, next, day: Number(next.slice(8, 10)) };
  b.recurring.push(rule);
  return rule;
};

test('forecast: tracked loan repayments come off on the day the loan is paid each month', () => {
  const { b } = loanBudget();
  const today = '2026-12-10';
  const f = F.forecast(b, [], { days: 90, today });
  const at = (d) => f.points.find((p) => p.date === d).balance;
  assert.equal(at('2026-12-25'), 300000);
  assert.equal(at('2026-12-26'), 300000 - 28500);
  assert.equal(at('2027-01-26'), 300000 - 2 * 28500);
  assert.equal(at('2027-02-26'), 300000 - 3 * 28500);
  assert.equal(f.points.at(-1).balance, 214500); // 9 Mar 2027
});

test('forecast: a loan repayment already scheduled or entered is not counted twice', () => {
  const { b, chk, loan, env } = loanBudget();
  const today = '2026-12-10';
  const last = () => F.forecast(b, [], { days: 90, today }).points.at(-1).balance;
  // December's repayment entered ahead with a future date: January and February come from the loan.
  B.addTransaction(b, { kind: 'transfer', date: '2026-12-26', payee: 'Prestação', amount: 28500, envelopeId: env.id, accountId: chk.id, toAccountId: loan.id });
  assert.equal(last(), 214500);
  // The repayment as a monthly scheduled transfer from January: still three in all.
  monthlyTransfer(b, chk.id, loan.id, 28500, '2027-01-26', env.id);
  const f = F.forecast(b, [], { days: 90, today });
  assert.equal(f.points.at(-1).balance, 214500);
  assert.equal(f.points.find((p) => p.date === '2027-01-26').balance, 300000 - 2 * 28500);
});

test('forecast: monthly transfers to an off-budget account repeat; between budget accounts they cancel', () => {
  const { b, chk } = loanBudget();
  const savings = B.addAccount(b, { name: 'Poupança', balance: 0, date: '2026-06-01', offBudget: true });
  const other = B.addAccount(b, { name: 'Conta 2', balance: 0, date: '2026-06-01' });
  monthlyTransfer(b, chk.id, savings.id, 10000, '2026-12-15', b.envelopes[0].id);
  monthlyTransfer(b, chk.id, other.id, 50000, '2026-12-16');
  const f = F.forecast(b, [], { days: 90, today: '2026-12-10' });
  assert.equal(f.points.find((p) => p.date === '2026-12-15').balance, 290000);
  assert.equal(f.points.find((p) => p.date === '2027-01-15').balance, 300000 - 28500 - 20000);
  assert.equal(f.points.at(-1).balance, 214500 - 3 * 10000);
});

test('forecast: loans paid from outside the budget, paid off or on budget are not projected; the last payment is what is left', () => {
  const today = '2026-12-10';
  const L = require('../src/loans.js');
  const make = ({ owed, payment = 28500, offBudget = true, from = 'budget', rate = 0 }) => {
    const b = B.create();
    const chk = B.addAccount(b, { name: 'Conta', balance: 300000, date: '2026-06-01' });
    const ext = B.addAccount(b, { name: 'Conta pessoal', balance: 900000, date: '2026-06-01', offBudget: true });
    const loan = B.addAccount(b, { name: 'Empréstimo', balance: -(owed + 28500), date: '2026-06-01', offBudget });
    loan.loan = L.normalizeLoan({ rate, payment, original: null, startDate: null });
    B.addTransaction(b, { kind: 'transfer', date: '2026-11-03', amount: 28500, accountId: from === 'budget' ? chk.id : ext.id, toAccountId: loan.id,
      envelopeId: from === 'budget' && offBudget ? B.addEnvelope(b, { name: 'Prestação', group: 'Negócio' }).id : null });
    return F.forecast(b, [], { days: 90, today }).points;
  };
  const end = (points) => points.at(-1).balance;
  assert.equal(end(make({ owed: 1000000 })), 300000 - 28500 - 3 * 28500); // 3 Dec passed unpaid: 3 Jan, 3 Feb, 3 Mar
  assert.equal(end(make({ owed: 1000000, from: 'outside' })), 300000);
  assert.equal(end(make({ owed: 0 })), 300000 - 28500);
  assert.equal(end(make({ owed: 1000000, offBudget: false })), 300000 - 28500 - 1000000 - 28500 + 28500); // on budget: only its balance counts
  // 300.00 left at 0%: 285.00 on 3 Jan and the last 15.00 on 3 Feb.
  const short = make({ owed: 30000 });
  assert.equal(short.find((p) => p.date === '2027-01-03').balance, 300000 - 28500 - 28500);
  assert.equal(end(short), 300000 - 28500 - 30000);
});

// ---- 0.4.1 review, round 1 ----

// I8: a return counts as paid only from IVA-envelope spending in its own window (after the period
// ended, up to 30 days after its payment deadline) that is exactly its payment, or adds up to it
// exactly. A payment pays one return at most. When unsure, it is still to pay.
const q4AndQ1 = () => [
  doc('sale_invoice', '2026-11-10', [{ rate: 23, base: 80870 }]), // Q4 2026: 18600, pay by 25 Feb 2027
  doc('sale_invoice', '2027-01-20', [{ rate: 23, base: 20000 }]), // Q1 2027 so far: 4600
];

test('ivaPeriod: a paid return stays paid when the earlier returns of the year were paid elsewhere', () => {
  // The reviewer's case: 2026's Q1-Q3 returns were paid from the bank, Q4's from the IVA envelope on 12 Feb.
  const docs = [
    doc('sale_invoice', '2026-02-10', [{ rate: 23, base: 304348 }]), // Q1 2026: 70000
    doc('sale_invoice', '2026-05-10', [{ rate: 23, base: 260870 }]), // Q2 2026: 60000
    doc('sale_invoice', '2026-08-10', [{ rate: 23, base: 217391 }]), // Q3 2026: 50000
    ...q4AndQ1(),
  ];
  const r = F.ivaPeriod(docs, { period: 'quarter', today: '2027-02-15', payments: [{ date: '2027-02-12', amount: 18600 }] });
  assert.deepEqual(r.previous.map((p) => [p.start, p.payment, p.paid, p.paidOn, p.overdue]), [['2026-10-01', 18600, true, '2027-02-12', false]]);
  assert.equal(r.totalDue, 4600);
  assert.deepEqual(F.ivaSetAside(r, 23200 - 18600), { setAsideMore: 0 });
});

test('ivaPeriod: other spending from the compared envelope never makes a return look paid', () => {
  const at = (payments) => F.ivaPeriod(q4AndQ1(), { period: 'quarter', today: '2027-02-15', payments });
  // "Impostos" also paid Segurança Social (300.00 on 20 Jan): Q4's 186.00 is still to pay by 25 Feb.
  const ss = at([{ date: '2027-01-20', amount: 30000 }]);
  assert.deepEqual(ss.previous.map((p) => [p.payment, p.paid, p.paymentDeadline]), [[18600, false, '2027-02-25']]);
  assert.equal(ss.totalDue, 23200);
  assert.deepEqual(F.ivaSetAside(ss, 60000 - 30000), { setAsideMore: 0 }); // the envelope still holds 300.00
  assert.deepEqual(F.ivaSetAside(ss, 0), { setAsideMore: 23200 });
  // Payments that do not add up exactly: not paid.
  assert.equal(at([{ date: '2027-01-20', amount: 30000 }, { date: '2027-02-12', amount: 18000 }]).totalDue, 23200);
  // The exact payment beside other spending is found.
  const paid = at([{ date: '2027-01-20', amount: 30000 }, { date: '2027-02-12', amount: 18600 }]);
  assert.deepEqual(paid.previous.map((p) => [p.paid, p.paidOn]), [[true, '2027-02-12']]);
  assert.equal(paid.totalDue, 4600);
});

test('ivaPeriod: two payments that add up never pay a return; one outside its window does not', () => {
  const at = (today, payments) => F.ivaPeriod(q4AndQ1(), { period: 'quarter', today, payments });
  // Review round 2: only a single payment of exactly the return's amount pays it (one DUC reference).
  // Two Segurança Social payments that happen to add up must not make Q4 look paid.
  const two = at('2027-02-15', [{ date: '2027-02-02', amount: 10000 }, { date: '2027-02-12', amount: 8600 }]);
  assert.deepEqual(two.previous.map((p) => [p.paid, p.paidOn]), [[false, undefined]]);
  assert.equal(two.totalDue, 23200);
  // 1.00 short, or paid before the quarter ended: not paid.
  assert.equal(at('2027-02-15', [{ date: '2027-02-12', amount: 18500 }]).totalDue, 23200);
  assert.equal(at('2027-02-15', [{ date: '2026-12-30', amount: 18600 }]).totalDue, 23200);
  // Up to 30 days after the 25 Feb deadline (27 Mar) a payment still counts; later, the return is overdue.
  const late = at('2027-03-27', [{ date: '2027-03-27', amount: 18600 }]);
  assert.deepEqual(late.previous, []);
  assert.equal(late.totalDue, 4600);
  const tooLate = at('2027-03-28', [{ date: '2027-03-28', amount: 18600 }]);
  assert.deepEqual(tooLate.previous.map((p) => [p.start, p.paid, p.overdue]), [['2026-10-01', false, true]]);
  assert.equal(tooLate.totalDue, 23200);
});

test('ivaPeriod: an overdue return with no payment seen stays counted for 60 days after its deadline', () => {
  const docs = [doc('sale_invoice', '2026-08-10', [{ rate: 23, base: 434783 }])]; // Q3 2026: 100000, pay by 25 Nov
  const at = (today, payments) => F.ivaPeriod(docs, { period: 'quarter', today, payments });
  const q3 = (r) => r.previous.filter((p) => p.start === '2026-07-01').map((p) => [p.payment, p.paid, p.overdue, p.paymentDeadline]);
  assert.deepEqual(q3(at('2026-11-25')), [[100000, false, false, '2026-11-25']]);
  // The day after its deadline: overdue, still counted, with its own date.
  const next = at('2026-11-26');
  assert.deepEqual(q3(next), [[100000, false, true, '2026-11-25']]);
  assert.equal(next.totalDue, 100000);
  assert.deepEqual(next.toPay, [{ start: '2026-07-01', end: '2026-09-30', amount: 100000, paymentDeadline: '2026-11-25' }]);
  assert.deepEqual(F.ivaSetAside(next, 40000), { setAsideMore: 60000 });
  // 60 days after (24 Jan 2027) it still is; 61 days after it is taken as dealt with.
  assert.deepEqual(q3(at('2027-01-24')), [[100000, false, true, '2026-11-25']]);
  assert.equal(at('2027-01-24').totalDue, 100000);
  assert.deepEqual(q3(at('2027-01-25')), []);
  assert.equal(at('2027-01-25').totalDue, 0);
  // Paid on time, or late within its window: gone once its deadline has passed.
  for (const [today, date] of [['2026-12-05', '2026-11-20'], ['2026-12-20', '2026-12-18']]) {
    const r = at(today, [{ date, amount: 100000 }]);
    assert.deepEqual(q3(r), [], date);
    assert.equal(r.totalDue, 0, date);
  }
  // Not the exact amount: still overdue.
  assert.equal(at('2026-12-05', [{ date: '2026-11-20', amount: 99000 }]).totalDue, 100000);
});

test('ivaPeriod: one payment pays one return at most, the oldest first', () => {
  const docs = [
    doc('sale_invoice', '2026-10-05', [{ rate: 23, base: 20000 }]), // October: 4600, pay by 28 Dec
    doc('sale_invoice', '2026-11-05', [{ rate: 23, base: 20000 }]), // November: 4600, pay by 25 Jan
  ];
  const one = F.ivaPeriod(docs, { period: 'month', today: '2026-12-20', payments: [{ date: '2026-12-15', amount: 4600 }] });
  assert.deepEqual(one.previous.map((p) => [p.start, p.paid]), [['2026-10-01', true], ['2026-11-01', false]]);
  assert.equal(one.totalDue, 4600);
  const both = F.ivaPeriod(docs, { period: 'month', today: '2026-12-20', payments: [{ date: '2026-12-15', amount: 4600 }, { date: '2026-12-18', amount: 4600 }] });
  assert.deepEqual(both.previous.map((p) => [p.start, p.paid, p.paidOn]), [['2026-10-01', true, '2026-12-15'], ['2026-11-01', true, '2026-12-18']]);
  assert.equal(both.totalDue, 0);
});

test('credit notes: the final-consumer NIF and generic names never net one customer against another', () => {
  const party = (name, nif = '999999990') => ({ name, nif, country: 'PT' });
  const sale = (n, p, base) => doc('sale_invoice', '2026-11-20', [{ rate: 23, base }], { id: `moloni:FT 26/${n}`, number: `FT 26/${n}`, party: p, due_date: '2026-12-20' });
  const note = (n, p, base) => doc('sale_credit_note', '2026-11-25', [{ rate: 23, base }], { id: `moloni:NC 26/${n}`, number: `NC 26/${n}`, party: p, due_date: null });
  const docs = [
    sale(1, party('Consumidor final'), 10000), note(1, party('Consumidor Final'), 2000), // generic name and NIF: never netted
    sale(2, party('Maria Exemplo'), 5000), note(2, party('Maria Exemplo'), 1000), // the same named consumer: netted by name
    sale(3, party('João Fictício', '999999999'), 5000), note(3, party('Ana Demo'), 1000), // different consumers
    sale(4, party('Cliente', ''), 5000), note(4, party('Cliente', null), 1000), // no NIF and a generic name
    sale(5, party('Oficina Exemplo Lda', '500000001'), 5000), note(5, party('Oficina Exemplo', 'PT 500 000 001'), 1000), // a real NIF still nets
  ];
  const r = F.owedToYou(docs, '2026-12-01');
  const by = Object.fromEntries(r.rows.map((row) => [row.number, [row.outstanding, row.credited || 0]]));
  assert.deepEqual(by['FT 26/1'], [12300, 0]);
  assert.deepEqual(by['FT 26/2'], [6150 - 1230, 1230]);
  assert.deepEqual(by['FT 26/3'], [6150, 0]);
  assert.deepEqual(by['FT 26/4'], [6150, 0]);
  assert.deepEqual(by['FT 26/5'], [6150 - 1230, 1230]);
  assert.equal(r.credited, 2460);
});

// For the bank-import preview: one matcher per pool, the linked documents passed on each call.
test('invoiceMatcher: a linkedDocIds given to a call replaces the one it was built with', () => {
  let compared = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const { docs, rows, windowDays } = matchFixture(seed);
    const r = rng(seed * 7919);
    const opts = windowDays === undefined ? {} : { windowDays };
    const built = new Set(docs.filter(() => r() < 0.3).map((d) => d.id));
    const match = F.invoiceMatcher(docs, { ...opts, linkedDocIds: built });
    for (const tx of rows) {
      const now = new Set(docs.filter(() => r() < 0.3).map((d) => d.id));
      assert.deepEqual(match(tx, { linkedDocIds: now }), F.matchInvoice(tx, docs, { ...opts, linkedDocIds: now }), `seed ${seed}`);
      assert.deepEqual(match(tx), F.matchInvoice(tx, docs, { ...opts, linkedDocIds: built }), `seed ${seed}`);
      compared++;
    }
  }
  assert.equal(compared, 3600);
  const C = { name: 'Oficina Exemplo Lda', nif: '500000001', country: 'PT' };
  const inv = doc('sale_invoice', '2026-11-20', [{ rate: 23, base: 100000 }], { id: 'moloni:FT 26/150', number: 'FT 26/150', party: C });
  const tx = { date: '2026-11-21', amount: 123000, payee: 'TRF OFICINA EXEMPLO' };
  const m = F.invoiceMatcher([inv]);
  assert.deepEqual(m(tx).map((s) => s.id), ['moloni:FT 26/150']);
  assert.deepEqual(m(tx, { linkedDocIds: new Set(['moloni:FT 26/150']) }), []);
  assert.deepEqual(m(tx).map((s) => s.id), ['moloni:FT 26/150']); // a later call without one: the build-time set again
});

// ---- 0.4.1 review, round 2 ----

// Monthly windows overlap (October's runs to 27 Jan, November's from 1 Dec): a payment can fit
// two returns. Only an exact single payment pays a return; one that fits only one return goes to
// it first, then the returns take the earliest payment left, oldest first.
test('ivaPeriod: overlapping monthly windows never pay a return with another return\'s payment', () => {
  const vat = (cents) => [{ rate: 23, base: Math.round(cents / 0.23) }];
  // October 300.00 (pay by 28 Dec), November 100.00 (pay by 25 Jan), January so far 5.00.
  const docs = [doc('sale_invoice', '2026-10-05', vat(30000)), doc('sale_invoice', '2026-11-05', vat(10000)), doc('sale_invoice', '2027-01-05', vat(500))];
  const rows = (r) => r.previous.filter((p) => p.payment > 0).map((p) => [p.start, p.payment, p.paid, p.overdue]);
  // The reviewer's #2: October not paid; the envelope paid 200.00 of something else on 5 Jan and
  // November's exact 100.00 on 20 Jan. October stays overdue and counted: 300.00 + 5.00.
  const two = F.ivaPeriod(docs, { period: 'month', today: '2027-01-22', payments: [{ date: '2027-01-05', amount: 20000 }, { date: '2027-01-20', amount: 10000 }] });
  assert.deepEqual(rows(two), [['2026-10-01', 30000, false, true], ['2026-11-01', 10000, true, false]]);
  assert.equal(two.totalDue, 30500);
  // The reviewer's #4: October paid in two parts in December. Not one payment of its amount, so it
  // stays "if not paid yet", before and after November's exact payment (no flip either way).
  const split = [{ date: '2026-12-10', amount: 15000 }, { date: '2026-12-20', amount: 15000 }];
  const before = F.ivaPeriod(docs, { period: 'month', today: '2027-01-15', payments: split });
  assert.deepEqual(rows(before), [['2026-10-01', 30000, false, true], ['2026-11-01', 10000, false, false]]);
  const after = F.ivaPeriod(docs, { period: 'month', today: '2027-01-22', payments: [...split, { date: '2027-01-20', amount: 10000 }] });
  assert.deepEqual(rows(after), [['2026-10-01', 30000, false, true], ['2026-11-01', 10000, true, false]]);
  assert.equal(after.totalDue, 30500);
});

test('ivaPeriod: equal returns with overlapping windows: a payment that fits only one goes to it', () => {
  // September, October and November 2026 each 100.00. Windows: Sep 1 Oct - 25 Dec, Oct 1 Nov - 27 Jan, Nov 1 Dec - 24 Feb.
  const docs = ['2026-09-05', '2026-10-05', '2026-11-05'].map((d) => doc('sale_invoice', d, [{ rate: 23, base: 43478 }])); // 10000 each
  const pays = (...dates) => dates.map((date) => ({ date, amount: 10000 }));
  const paid = (r) => Object.fromEntries(r.previous.filter((p) => p.payment > 0).map((p) => [p.start.slice(0, 7), p.paid ? p.paidOn : p.overdue ? 'overdue' : 'unpaid']));
  // 10 Feb fits only November; 20 Nov fits September and October; 22 Dec fits all three. On 15 Feb
  // October and November would still show as overdue if unpaid: each is paid, so nothing shows.
  const all = F.ivaPeriod(docs, { period: 'month', today: '2027-02-15', payments: pays('2026-11-20', '2026-12-22', '2027-02-10') });
  assert.deepEqual(paid(all), {});
  assert.equal(all.totalDue, 0);
  // Without 10 Feb, November is the one left: overdue and counted.
  const noFeb = F.ivaPeriod(docs, { period: 'month', today: '2027-02-15', payments: pays('2026-11-20', '2026-12-22') });
  assert.deepEqual(paid(noFeb), { '2026-11': 'overdue' });
  assert.equal(noFeb.totalDue, 10000);
  // 22 Dec and 10 Feb: 10 Feb is November's; 22 Dec goes to September, the oldest, so October stays
  // overdue (September is past its 60 days either way: counting October is the safe side).
  const late = F.ivaPeriod(docs, { period: 'month', today: '2027-02-15', payments: pays('2026-12-22', '2027-02-10') });
  assert.deepEqual(paid(late), { '2026-10': 'overdue' });
  assert.equal(late.totalDue, 10000);
  // Only one payment, fitting all three: the oldest return takes it; the others stay counted.
  const one = F.ivaPeriod(docs, { period: 'month', today: '2026-12-23', payments: pays('2026-12-22') });
  assert.deepEqual(paid(one), { '2026-10': 'unpaid', '2026-11': 'unpaid' }); // September paid and closed
  assert.equal(one.totalDue, 20000);
  // A payment is never used twice, and a return never takes two.
  const twice = F.ivaPeriod(docs, { period: 'month', today: '2026-12-23', payments: [{ date: '2026-12-22', amount: 10000 }, { date: '2026-12-22', amount: 10000 }] });
  assert.equal(twice.totalDue, 10000);
});

test('credit notes: generic consumer or client names, and those with a qualifier after a separator, never net', () => {
  const party = (name, nif = '999999990') => ({ name, nif, country: 'PT' });
  const pair = (a, b, side = 'sale') => {
    const inv = doc(`${side}_invoice`, '2026-11-20', [{ rate: 23, base: 40000 }], { party: a, due_date: '2026-12-20' });
    const note = doc(`${side}_credit_note`, '2026-11-25', [{ rate: 23, base: 20000 }], { party: b, due_date: null });
    return (side === 'sale' ? F.owedToYou : F.billsToPay)([inv, note], '2026-12-01').credited;
  };
  for (const [a, b] of [
    ['Consumidor Final (balcão)', 'Consumidor Final (balcao)'], ['Consumidor final - loja', 'Consumidor final - loja'],
    ['Cliente Final Indiferenciado', 'Cliente final indiferenciado'], ['Clientes Diversos 2026', 'Clientes diversos 2026'],
    ['C. Final', 'C Final'], ['Consumidor', 'Consumidor'], ['Venda a Dinheiro - Loja', 'Venda a dinheiro, loja'],
  ]) {
    assert.equal(pair(party(a), party(b)), 0, `${a} / ${b}`);
    assert.equal(pair(party(a, ''), party(b, null)), 0, `${a} / ${b}, no NIF`);
  }
  assert.equal(pair(party('Fornecedor Diverso Lda', ''), party('Fornecedor diverso lda', ''), 'purchase'), 0);
  // A named consumer still nets with the same name, and a real NIF still nets whatever the name.
  assert.equal(pair(party('Maria Exemplo'), party('Maria Exemplo')), 24600);
  assert.equal(pair(party('Consumidor final', '500000001'), party('Consumidor final', 'PT500000001')), 24600);
});

// ---- 0.4.1 review, round 3 ----

// An overdue return says until when a payment of its amount counts, and points at a payment of
// exactly its amount that did not count for it: made after that day, or taken by an older return.
test('ivaPeriod: an overdue return says until when a payment counts and which payment of its amount may be it', () => {
  // Q3 2026: 1,000.00, pay by 25 Nov; a payment counts up to 25 Dec.
  const q3 = [doc('sale_invoice', '2026-08-10', [{ rate: 23, base: 434783 }])];
  const late = F.ivaPeriod(q3, { period: 'quarter', today: '2027-01-10', payments: [{ date: '2026-09-20', amount: 100000 }, { date: '2027-01-05', amount: 100000 }] });
  const row = late.previous.find((p) => p.start === '2026-07-01');
  assert.deepEqual([row.paid, row.overdue, row.countsUntil, row.samePayment], [false, true, '2026-12-25', { date: '2027-01-05', takenBy: null }]);
  assert.equal(late.totalDue, 100000); // still counted, as ruled
  const none = F.ivaPeriod(q3, { period: 'quarter', today: '2027-01-10', payments: [{ date: '2026-09-20', amount: 100000 }] }); // before the quarter ended
  assert.deepEqual([none.previous[0].countsUntil, 'samePayment' in none.previous[0]], ['2026-12-25', false]);
  // September and October 2026, 100.00 each. October's exact payment on 20 Dec went to September,
  // the oldest return it fits; October, overdue, points at it.
  const months = ['2026-09-05', '2026-10-05'].map((d) => doc('sale_invoice', d, [{ rate: 23, base: 43478 }]));
  const taken = F.ivaPeriod(months, { period: 'month', today: '2027-01-05', payments: [{ date: '2026-12-20', amount: 10000 }] });
  const oct = taken.previous.find((p) => p.start === '2026-10-01');
  assert.deepEqual([oct.overdue, oct.countsUntil, oct.samePayment], [true, '2027-01-27', { date: '2026-12-20', takenBy: { start: '2026-09-01', end: '2026-09-30' } }]);
  // A payment no return took comes first.
  const both = F.ivaPeriod(months, { period: 'month', today: '2027-02-01', payments: [{ date: '2026-12-20', amount: 10000 }, { date: '2027-01-30', amount: 10000 }] });
  assert.deepEqual(both.previous.find((p) => p.start === '2026-10-01').samePayment, { date: '2027-01-30', takenBy: null });
  // Returns still open carry neither.
  const open = F.ivaPeriod(q3, { period: 'quarter', today: '2026-11-15' }).previous[0];
  assert.deepEqual(['countsUntil' in open, 'samePayment' in open], [false, false]);
});

test('credit notes: real companies whose name starts with a generic word still net by name', () => {
  const party = (name, nif) => ({ name, nif, country: 'PT' });
  const pair = (name, nif, side = 'sale') => {
    const inv = doc(`${side}_invoice`, '2026-11-20', [{ rate: 23, base: 40000 }], { party: party(name, nif), due_date: '2026-12-20' });
    const note = doc(`${side}_credit_note`, '2026-11-25', [{ rate: 23, base: 20000 }], { party: party(name, nif), due_date: null });
    return (side === 'sale' ? F.owedToYou : F.billsToPay)([inv, note], '2026-12-01').credited;
  };
  for (const name of ['Particular Motors, Lda', 'Cliente Feliz Unipessoal', 'Diversos & Cia, Lda', 'Guest House Lisboa, Lda', 'Consumer Lab Portugal, Lda',
    'Walk-In Closet, Lda', 'Customer Care Solutions SA', 'Anónimo Café, Lda', 'Consumidores Unidos Associação', 'Cash Sale Store', 'Loja do Cliente, Lda']) {
    assert.equal(pair(name, ''), 24600, `${name}, no NIF`);
    assert.equal(pair(name, '999999990'), 24600, `${name}, final-consumer NIF`);
  }
  for (const name of ['Fornecedor Express, Lda', 'Supplier Hub Europe Ltd']) assert.equal(pair(name, '', 'purchase'), 24600, name);
  // Generic: the whole name is a generic term (a number after it allowed), or one followed by a
  // qualifier after "(", "-", "–", "/" or ",".
  for (const name of ['Consumidor Final (balcão)', 'Consumidor final - loja', 'Consumidor Final – Lisboa', 'Cliente / Loja 2', 'Clientes Diversos, 2026',
    'Particular', 'Cliente', 'Cliente 123', 'Cons. Final', 'Cliente Final Indiferenciado', 'Consumidor Final Lda', 'Walk-in customer']) {
    assert.equal(pair(name, ''), 0, `${name}, no NIF`);
    assert.equal(pair(name, '999999990'), 0, `${name}, final-consumer NIF`);
  }
  assert.equal(pair('Fornecedores Diversos (vários)', '', 'purchase'), 0);
});

// ---- 0.4.1 final review ----

test('ivaPeriod: a credit is dropped 12 months after its period, counted from the return it goes into, not from today', () => {
  // A new company, quarterly: a 10,000.00 stock credit in Q1 2026, then 2,000.00 due each quarter.
  const docs = [
    doc('purchase_invoice', '2026-02-10', [{ rate: 23, base: 4347826 }]), // Q1 2026: 1000000 deductible
    doc('sale_invoice', '2026-05-10', [{ rate: 23, base: 869565 }]), // Q2 2026: 200000 charged
    doc('sale_invoice', '2026-08-10', [{ rate: 23, base: 869565 }]), // Q3 2026
    doc('sale_invoice', '2026-11-10', [{ rate: 23, base: 869565 }]), // Q4 2026
    doc('sale_invoice', '2027-02-10', [{ rate: 23, base: 869565 }]), // Q1 2027
    doc('sale_invoice', '2027-04-05', [{ rate: 23, base: 217391 }]), // Q2 2027 so far: 50000
  ];
  const at = (today) => F.ivaPeriod(docs, { period: 'quarter', today });
  const rows = (r) => r.previous.map((p) => [p.start, p.carryIn, p.payment, p.carryOut, p.overdue]);
  // 10 Mar 2027: nothing to pay, 2,000.00 credit left after Q1 2027.
  const mar = at('2027-03-10');
  assert.deepEqual(rows(mar), []);
  assert.deepEqual([mar.carryIn, mar.payment, mar.carryOut, mar.totalDue], [-400000, 0, -200000, 0]);
  // 10 Apr 2027: Q4 2026 and Q1 2027 keep the credit they were filed with, so neither asks
  // for anything and none is overdue (this was 4,500.00, with Q4 2026 "was due 25 Feb").
  // Q2 2027 is the first return more than 12 months after Q1 2026: what is left of that
  // credit (2,000.00) is taken as refunded, as ruled, so it asks for its own 500.00.
  const apr = at('2027-04-10');
  assert.deepEqual(rows(apr), [['2027-01-01', -400000, 0, -200000, false]]);
  assert.deepEqual([apr.carryIn, apr.payment, apr.carryOut], [0, 50000, 0]);
  assert.equal(apr.totalDue, 50000);
  assert.deepEqual(apr.toPay.map((p) => [p.start, p.amount]), [['2027-04-01', 50000]]);
  assert.deepEqual(F.ivaSetAside(apr, 0), { setAsideMore: 50000 });
  // 1 Jul 2027: Q1 2027 is past its deadline and owed nothing, so it is not overdue.
  const jul = at('2027-07-01');
  assert.deepEqual(rows(jul), [['2027-04-01', 0, 50000, 0, false]]);
  assert.equal(jul.totalDue, 50000);
  // Q1 2027 asks for the same on any day while it is listed.
  for (const today of ['2027-04-10', '2027-05-25']) {
    const q1 = at(today).previous.find((p) => p.start === '2027-01-01');
    assert.deepEqual([q1.carryIn, q1.payment, q1.carryOut], [-400000, 0, -200000], today);
  }
});

test('ivaPeriod: a return settled by a credit keeps its figure when what decided that credit is more than 24 months back', () => {
  // The oldest credit is used first. Q1 2026's 2,000.00 comes out of Q1 2025's credit (under
  // 12 months old then), so Q4 2025's 2,000.00 credit is left for Q4 2026, which owes nothing.
  // Started 24 months back, the walk missed Q1 2025: Q1 2026 used Q4 2025's credit instead,
  // and on 10 Apr 2027 Q4 2026 showed 2,000.00 "was due 25 Feb", with no new documents.
  const quarterly = [
    doc('purchase_invoice', '2025-02-10', [{ rate: 23, base: 4347826 }]), // Q1 2025: 1000000 credit
    doc('purchase_invoice', '2025-11-10', [{ rate: 23, base: 869565 }]), // Q4 2025: 200000 credit
    doc('sale_invoice', '2026-02-10', [{ rate: 23, base: 869565 }]), // Q1 2026: owes 200000
    doc('sale_invoice', '2026-11-10', [{ rate: 23, base: 869565 }]), // Q4 2026: owes 200000
  ];
  for (const today of ['2026-12-10', '2027-01-10', '2027-03-10', '2027-04-10', '2027-04-20']) {
    const r = F.ivaPeriod(quarterly, { period: 'quarter', today });
    assert.deepEqual(r.previous.filter((p) => p.payment > 0 || p.overdue), [], today);
    assert.equal(r.totalDue, 0, today);
    const q4 = r.start === '2026-10-01' ? r : r.previous.find((p) => p.start === '2026-10-01');
    if (q4) assert.deepEqual([q4.carryIn, q4.payment, q4.carryOut], [-200000, 0, 0], today);
  }
  // A monthly filer, the same shape: December 2026 owes nothing, before and after its deadline.
  const monthly = [
    doc('purchase_invoice', '2025-01-10', [{ rate: 23, base: 4347826 }]),
    doc('purchase_invoice', '2025-12-10', [{ rate: 23, base: 869565 }]),
    doc('sale_invoice', '2026-01-10', [{ rate: 23, base: 869565 }]),
    doc('sale_invoice', '2026-12-10', [{ rate: 23, base: 869565 }]),
  ];
  for (const today of ['2027-01-10', '2027-02-10', '2027-03-10']) {
    const r = F.ivaPeriod(monthly, { period: 'month', today });
    assert.deepEqual(r.previous.filter((p) => p.payment > 0 || p.overdue), [], today);
    assert.equal(r.totalDue, 0, today);
    const dec = r.previous.find((p) => p.start === '2026-12-01');
    if (dec) assert.deepEqual([dec.carryIn, dec.payment, dec.carryOut], [-200000, 0, 0], today);
  }
});

// ---- 0.4.2: loan forecast gaps ----

test('forecast: a transfer into a loan is that month\'s cash; only what is above the payment lowers what is owed', () => {
  const { b, loan, chk, env } = loanBudget();
  const today = '2026-12-10';
  const end = () => F.forecast(b, [], { days: 90, today }).points.at(-1).balance;
  assert.equal(end(), 214500);
  // 100.00 over the payment, scheduled once: December costs 1,000.00, not 1,285.00; January and February as usual.
  b.recurring.push({ id: 'extra', kind: 'transfer', amount: 100000, payee: 'Extra', note: '', envelopeId: env.id, accountId: chk.id, toAccountId: loan.id, freq: 'once', next: '2026-12-15' });
  assert.equal(end(), 300000 - 100000 - 2 * 28500);
  // Entered ahead as a dated transfer: the same.
  b.recurring.length = 0;
  B.addTransaction(b, { kind: 'transfer', date: '2026-12-15', payee: 'Extra', amount: 100000, envelopeId: env.id, accountId: chk.id, toAccountId: loan.id });
  assert.equal(end(), 300000 - 100000 - 2 * 28500);
});

test('forecast: paying 300.00 against a 285.00 payment costs the same cash as 285.00; a second transfer in the month is cash too', () => {
  const run = (amount, second = 0) => {
    const { b, loan, chk, env } = loanBudget();
    B.addTransaction(b, { kind: 'transfer', date: '2026-12-26', payee: 'Prestação', amount, envelopeId: env.id, accountId: chk.id, toAccountId: loan.id });
    if (second) B.addTransaction(b, { kind: 'transfer', date: '2026-12-27', payee: 'Extra', amount: second, envelopeId: env.id, accountId: chk.id, toAccountId: loan.id });
    return F.forecast(b, [], { days: 90, today: '2026-12-10' }).points;
  };
  const at = (pts, d) => pts.find((p) => p.date === d).balance;
  assert.equal(at(run(28500), '2026-12-31'), 300000 - 28500);
  assert.equal(at(run(30000), '2026-12-31'), 300000 - 30000); // not 28500 + 30000
  assert.equal(at(run(30000), '2027-01-31'), 300000 - 30000 - 28500);
  assert.equal(at(run(28500, 50000), '2026-12-31'), 300000 - 28500 - 50000);
  assert.equal(at(run(28500, 50000), '2027-01-31'), 300000 - 28500 - 50000 - 28500);
});

test('forecast: a payment entered ahead for next month does not hide this month\'s payment', () => {
  const { b, loan, chk, env } = loanBudget();
  B.addTransaction(b, { kind: 'transfer', date: '2027-01-26', payee: 'Prestação', amount: 28500, envelopeId: env.id, accountId: chk.id, toAccountId: loan.id });
  const f = F.forecast(b, [], { days: 90, today: '2026-12-10' });
  assert.equal(f.points.find((p) => p.date === '2026-12-26').balance, 300000 - 28500);
  assert.equal(f.points.at(-1).balance, 214500); // 26 Dec, 26 Jan (entered), 26 Feb
});

test('forecast: a repeating transfer that starts just after the loan\'s own day takes over from it (M-3)', () => {
  const { b, chk, loan, env } = loanBudget();
  // Moved to the 1st from January: 1 Jan, 1 Feb, 1 Mar. The 26 Dec payment is that same payment, early.
  monthlyTransfer(b, chk.id, loan.id, 28500, '2027-01-01', env.id);
  const f = F.forecast(b, [], { days: 90, today: '2026-12-10' });
  assert.equal(f.points.at(-1).balance, 300000 - 3 * 28500);
  assert.equal(f.points.find((p) => p.date === '2026-12-31').balance, 300000);
});

test('forecast: a transfer smaller than the payment covers the month and lowers what is owed by only that much', () => {
  const L = require('../src/loans.js');
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Conta', balance: 300000, date: '2026-06-01' });
  const loan = B.addAccount(b, { name: 'Empréstimo', balance: -(60000 + 28500), date: '2026-06-01', offBudget: true });
  loan.loan = L.normalizeLoan({ rate: 0, payment: 28500, original: null, startDate: null });
  const env = B.addEnvelope(b, { name: 'Prestação', group: 'Negócio' });
  B.addTransaction(b, { kind: 'transfer', date: '2026-11-03', amount: 28500, accountId: chk.id, toAccountId: loan.id, envelopeId: env.id });
  B.addTransaction(b, { kind: 'transfer', date: '2026-12-20', amount: 20000, accountId: chk.id, toAccountId: loan.id, envelopeId: env.id });
  const f = F.forecast(b, [], { days: 90, today: '2026-12-10' });
  assert.equal(f.points.find((p) => p.date === '2026-12-31').balance, 300000 - 28500 - 20000); // December costs 200.00
  // 600.00 owed: 200.00 in December, 285.00 on 3 Jan, the last 115.00 on 3 Feb.
  assert.equal(f.points.at(-1).balance, 300000 - 28500 - 60000);
});


// ---- 0.4.2 ----

// The audit's matching fixture (CO-7, M-2).
const C1 = { name: 'Oficina Exemplo Lda', nif: '500000001', country: 'PT' };
const C2 = { name: 'Moto Clube Fictício', nif: 'PT500000002', country: 'PT' };
const S1 = { name: 'Peças Demo Distribuição SA', nif: '500000101', country: 'PT' };
function auditMatchDocs() {
  return [
    doc('sale_invoice', '2026-11-20', [{ rate: 23, base: 100000 }], { id: 'moloni:FT 26/150', number: 'FT 26/150', party: C1, due_date: '2026-11-30' }), // 1,230.00
    doc('sale_invoice', '2026-11-21', [{ rate: 23, base: 50000 }], { id: 'moloni:FT 26/151', number: 'FT 26/151', party: C2, due_date: '2026-12-01' }), // 615.00
    doc('purchase_invoice', '2026-10-01', [{ rate: 23, base: 20000 }], { id: 'moloni:FC 26/9', number: 'FC 26/9', party: S1, over: { status: 'paid', paid_amount: 24600 } }),
    doc('purchase_invoice', '2026-11-22', [{ rate: 23, base: 30000 }], { id: 'moloni:FC 26/10', number: 'FC 26/10', party: S1, due_date: '2026-12-02' }), // 369.00
  ];
}

test('matchInvoice: another known party\'s name in the description counts against a match (CO-7)', () => {
  const docs = auditMatchDocs();
  const top = (tx, list = docs) => F.matchInvoice(tx, list).map((m) => m.number);
  // A supplier's refund is not a client's payment, and a refund to a client is not a bill.
  assert.deepEqual(top({ date: '2026-11-28', amount: 123000, payee: 'TRF PECAS DEMO DISTRIBUICAO SA DEVOLUCAO' }), []);
  assert.deepEqual(top({ date: '2026-11-28', amount: -36900, payee: 'TRF OFICINA EXEMPLO LDA REEMBOLSO' }), []);
  // Unchanged: the party's own name, an amount with no name, its NIF or its number.
  assert.deepEqual(top({ date: '2026-11-28', amount: 61500, payee: 'MOTO CLUBE FICTICIO' }), ['FT 26/151']);
  assert.deepEqual(top({ date: '2026-11-28', amount: 123000, payee: 'TRF SEPA' }), ['FT 26/150']);
  // Its own NIF or invoice number outweighs another name in the text.
  assert.deepEqual(top({ date: '2026-11-28', amount: 123000, payee: 'TRF 500000001 PECAS DEMO DISTRIBUICAO' }), ['FT 26/150']);
  assert.deepEqual(top({ date: '2026-11-28', amount: 123000, payee: 'PECAS DEMO DISTRIBUICAO FT 26/150' }), ['FT 26/150']);
  // A name inside the document's own party name is not another party.
  const club = doc('purchase_invoice', '2026-09-01', [{ rate: 23, base: 1000 }], { party: { name: 'Moto Clube', nif: '', country: 'PT' }, over: { status: 'paid', paid_amount: 1230 } });
  assert.deepEqual(top({ date: '2026-11-28', amount: 61500, payee: 'MOTO CLUBE FICTICIO' }, [...docs, club]), ['FT 26/151']);
  // ... but the longer name of another party counts against the shorter one.
  const clubInv = doc('sale_invoice', '2026-11-21', [{ rate: 23, base: 50000 }], { number: 'FT 26/170', party: { name: 'Moto Clube', nif: '', country: 'PT' }, due_date: '2026-12-01' });
  assert.deepEqual(top({ date: '2026-11-28', amount: 61500, payee: 'MOTO CLUBE FICTICIO' }, [docs[1], clubInv]), ['FT 26/151']);
  // The same party under another spelling (same NIF) does not count against it.
  const alias = doc('purchase_invoice', '2026-09-01', [{ rate: 23, base: 1000 }], { party: { name: 'Oficina Ex. Porto', nif: 'PT500000001', country: 'PT' }, over: { status: 'paid', paid_amount: 1230 } });
  assert.deepEqual(top({ date: '2026-11-28', amount: 123000, payee: 'TRF OFICINA EX PORTO' }, [...docs, alias]), ['FT 26/150']);
  // Generic names ("Consumidor final") never count against anything.
  const walkIn = doc('sale_invoice', '2026-09-01', [{ rate: 23, base: 1000 }], { party: { name: 'Consumidor Final', nif: '999999990', country: 'PT' }, over: { status: 'paid', paid_amount: 1230 } });
  assert.deepEqual(top({ date: '2026-11-28', amount: 123000, payee: 'PAG CONSUMIDOR FINAL' }, [...docs, walkIn]), ['FT 26/150']);
  // Two parties named: nothing is suggested for either.
  assert.deepEqual(top({ date: '2026-11-28', amount: 123000, payee: 'OFICINA EXEMPLO PECAS DEMO DISTRIBUICAO' }), []);
});

test('matchInvoice: an invoice is matched by what is left after open credit notes too (M-2)', () => {
  const inv = doc('sale_invoice', '2026-11-20', [{ rate: 23, base: 100000 }], { id: 'moloni:FT 26/150', number: 'FT 26/150', party: C1, due_date: '2026-12-20' }); // 1,230.00
  const note = doc('sale_credit_note', '2026-11-25', [{ rate: 23, base: 20000 }], { id: 'moloni:NC 26/7', number: 'NC 26/7', party: C1, due_date: null }); // 246.00
  const later = doc('sale_invoice', '2026-11-22', [{ rate: 23, base: 50000 }], { id: 'moloni:FT 26/160', number: 'FT 26/160', party: C1, due_date: '2027-01-20' }); // 615.00
  const docs = [inv, note, later];
  // Owed to you says 984.00 for FT 26/150 (the credit note comes off the earliest due).
  assert.equal(F.owedToYou(docs, '2026-12-10').rows.find((r) => r.number === 'FT 26/150').outstanding, 98400);
  const net = F.matchInvoice({ date: '2026-12-18', amount: 98400, payee: 'TRF SEPA' }, docs);
  assert.deepEqual(net.map((m) => [m.number, m.reason]), [['FT 26/150', 'exact amount less credit note NC 26/7, 2 days from the due date (2026-12-20)']]);
  // The whole amount still matches.
  assert.deepEqual(F.matchInvoice({ date: '2026-12-18', amount: 123000, payee: 'TRF SEPA' }, docs).map((m) => m.number), ['FT 26/150']);
  // FT 26/150 linked: the credit comes off FT 26/160 instead (369.00 left), for a matcher built
  // once and called with the linked set, as for matchInvoice.
  const linked = new Set(['moloni:FT 26/150']);
  const tx = { date: '2027-01-18', amount: 36900, payee: 'TRF SEPA' };
  assert.deepEqual(F.matchInvoice(tx, docs, { linkedDocIds: linked }).map((m) => m.number), ['FT 26/160']);
  const matcher = F.invoiceMatcher(docs);
  assert.deepEqual(matcher(tx), []);
  assert.deepEqual(matcher(tx, { linkedDocIds: linked }), F.matchInvoice(tx, docs, { linkedDocIds: linked }));
  assert.deepEqual(matcher(tx), []);
  // A linked credit note takes nothing off.
  assert.deepEqual(matcher({ date: '2026-12-18', amount: 98400, payee: 'TRF SEPA' }, { linkedDocIds: new Set(['moloni:NC 26/7']) }), []);
  // Another invoice whose whole amount is 984.00 makes the amount shared: nothing is suggested.
  const other = doc('sale_invoice', '2026-11-20', [{ rate: 0, base: 98400 }], { number: 'FT 26/161', party: C2, due_date: '2026-12-20' });
  assert.deepEqual(F.matchInvoice({ date: '2026-12-18', amount: 98400, payee: 'TRF SEPA' }, [...docs, other]), []);
  // The matcher says which documents share a credit note, so a bank import matches every row
  // again when one of them is taken or put back.
  assert.deepEqual(['moloni:FT 26/150', 'moloni:FT 26/160', 'moloni:NC 26/7', 'moloni:FC 26/10'].map((id) => matcher.nets(id)), [true, true, true, false]);
});

test('runway: with no complete month yet it says so, and when it will count (CO-9)', () => {
  const { b, chk, food } = cashBudget();
  spend(b, food, chk, '2026-11-02', 30000);
  const r = F.runway(b, '2026-11-15');
  assert.deepEqual([r.avgMonthlyBurn, r.months, r.monthsCounted, r.countsFrom], [0, null, 0, '2027-01-01']);
  // A complete month counts from the 1st of the month after it.
  assert.deepEqual([F.runway(b, '2027-01-01').monthsCounted, F.runway(b, '2027-01-01').avgMonthlyBurn], [1, 0]);
  spend(b, food, chk, '2026-12-05', 20000);
  const jan = F.runway(b, '2027-01-10');
  assert.deepEqual([jan.monthsCounted, jan.avgMonthlyBurn, jan.countsFrom], [1, 20000, null]);
  assert.deepEqual([F.runway(b, '2027-04-10').monthsCounted, F.runway(b, '2027-02-10').monthsCounted], [3, 2]);
  // No transactions at all: nothing to count from.
  const empty = F.runway(cashBudget().b, '2026-11-15');
  assert.deepEqual([empty.monthsCounted, empty.countsFrom], [0, null]);
});

test('credit notes: numbered walk-in names and shop qualifiers are generic; a hyphen inside a name is not a separator', () => {
  const party = (name, nif = '') => ({ name, nif, country: 'PT' });
  const pair = (a, b) => {
    const inv = doc('sale_invoice', '2026-11-20', [{ rate: 23, base: 40000 }], { party: a, due_date: '2026-12-20' });
    const note = doc('sale_credit_note', '2026-11-25', [{ rate: 23, base: 20000 }], { party: b, due_date: null });
    return F.owedToYou([inv, note], '2026-12-01').credited;
  };
  for (const [a, b] of [['Cliente Nº 5', 'Cliente Nº 7'], ['Cliente n.º 5', 'Cliente n.º 5'], ['Cliente No. 12', 'Cliente no 12'], ['Cliente nr 3', 'Cliente nr 3'],
    ['Consumidor Final Loja 2', 'Consumidor Final Loja 2'], ['Venda a Dinheiro Loja', 'Venda a Dinheiro Loja'], ['Consumidor Final Balcão 1', 'Consumidor final balcao 1'],
    ['Consumidor final - loja', 'Consumidor final - loja'], ['Cliente / Loja 2', 'Cliente / Loja 2']]) {
    assert.equal(pair(party(a), party(b)), 0, `${a} / ${b}`);
    assert.equal(pair(party(a, '999999990'), party(b, '999999990')), 0, `${a} / ${b}, final-consumer NIF`);
  }
  // A hyphen with no space around it is part of the name.
  for (const name of ['Cliente-Feliz Lda', 'Particular-Motors', 'Consumidor-Lab, Lda']) assert.equal(pair(party(name), party(name)), 24600, name);
  // Real names with these words still net.
  for (const name of ['Loja do Cliente, Lda', 'Cash Sale Store', 'Nova Loja Motos']) assert.equal(pair(party(name), party(name)), 24600, name);
});

test('credit notes: credit that nets with no open invoice is listed, never moved to another party', () => {
  const today = '2026-12-10';
  const A = { name: 'Ação Verde Lda', nif: '500000001', country: 'PT' };
  const Z = { name: 'Outro Cliente', nif: '500000009', country: 'PT' };
  const inv = (number, base, party) => doc('sale_invoice', '2026-10-01', [{ rate: 0, base }], { number, due_date: '2026-12-20', party });
  const cn = (number, base, party, kind = 'sale_credit_note') => doc(kind, '2026-11-30', [{ rate: 0, base }], { number, party, id: `moloni:${number}` });
  const r = F.owedToYou([inv('FT 5', 10000, A), inv('FT 6', 7000, Z), cn('NC 4', 25000, A), cn('NC 9', 3000, { name: 'Sem Faturas Lda', nif: '500000077', country: 'PT' }),
    cn('NC 10', 2000, { name: 'Consumidor final', nif: '999999990', country: 'PT' })], today);
  assert.deepEqual([r.total, r.credited], [7000, 10000]);
  assert.deepEqual(r.leftover.map((c) => [c.id, c.number, c.party && c.party.name, c.amount, c.total]),
    [['moloni:NC 4', 'NC 4', 'Ação Verde Lda', 15000, 25000], ['moloni:NC 9', 'NC 9', 'Sem Faturas Lda', 3000, 3000], ['moloni:NC 10', 'NC 10', 'Consumidor final', 2000, 2000]]);
  assert.equal(r.leftoverTotal, 20000);
  // Bills to pay: the same for a supplier's credit note.
  const s = F.billsToPay([cn('NCF 1', 4000, A, 'purchase_credit_note')], today);
  assert.deepEqual([s.total, s.leftover.map((c) => [c.number, c.amount]), s.leftoverTotal], [0, [['NCF 1', 4000]], 4000]);
  // Fully used credit notes are not listed.
  assert.deepEqual(F.owedToYou([inv('FT 7', 10000, A), cn('NC 11', 4000, A)], today).leftover, []);
  assert.equal(F.owedToYou([], today).leftoverTotal, 0);
});

// A quarterly company with a 10,000.00 stock credit in Q1 2026, then 2,000.00 due each quarter
// and 500.00 so far in Q2 2027 (as in the 0.4.1 final review's case).
function oldCreditDocs() {
  return [
    doc('purchase_invoice', '2026-02-10', [{ rate: 23, base: 4347826 }]),
    doc('sale_invoice', '2026-05-10', [{ rate: 23, base: 869565 }]),
    doc('sale_invoice', '2026-08-10', [{ rate: 23, base: 869565 }]),
    doc('sale_invoice', '2026-11-10', [{ rate: 23, base: 869565 }]),
    doc('sale_invoice', '2027-02-10', [{ rate: 23, base: 869565 }]),
    doc('sale_invoice', '2027-04-05', [{ rate: 23, base: 217391 }]),
  ];
}
const Q1_2026 = '2026-01-01/2026-03-31';

test('ivaPeriod: without marks nothing changes, and the credits are listed with how long they count', () => {
  const docs = oldCreditDocs();
  for (const today of ['2026-12-10', '2027-02-10', '2027-03-10', '2027-04-10', '2027-07-01']) {
    const plain = F.ivaPeriod(docs, { period: 'quarter', today });
    for (const marks of [undefined, {}, { '2025-01-01/2025-03-31': 'refunded', [Q1_2026]: 'nonsense' }]) {
      const r = F.ivaPeriod(docs, { period: 'quarter', today, creditMarks: marks });
      assert.deepEqual(r, plain, `${today} ${JSON.stringify(marks)}`);
    }
  }
  // 10 Mar 2027: 4,000.00 of the Q1 2026 credit goes into Q1 2027's return, the last it can.
  assert.deepEqual(F.ivaPeriod(docs, { period: 'quarter', today: '2027-03-10' }).credits,
    [{ key: Q1_2026, start: '2026-01-01', end: '2026-03-31', amount: 400000, status: 'carried', mark: null, markKey: null, until: '2027-01-01' }]);
  // 10 Apr 2027: the 2,000.00 left is dropped from Q2 2027's return (taken as refunded).
  assert.deepEqual(F.ivaPeriod(docs, { period: 'quarter', today: '2027-04-10' }).credits,
    [{ key: Q1_2026, start: '2026-01-01', end: '2026-03-31', amount: 200000, status: 'dropped', mark: null, markKey: null, until: '2027-01-01' }]);
});

test('ivaPeriod: a credit marked "still carrying" is used past 12 months until it runs out', () => {
  const docs = oldCreditDocs();
  const marks = { [Q1_2026]: 'carrying' };
  const apr = F.ivaPeriod(docs, { period: 'quarter', today: '2027-04-10', creditMarks: marks });
  assert.deepEqual([apr.carryIn, apr.payment, apr.carryOut, apr.totalDue], [-200000, 0, -150000, 0]);
  assert.deepEqual(apr.credits, [{ key: Q1_2026, start: '2026-01-01', end: '2026-03-31', amount: 200000, status: 'carried', mark: 'carrying', markKey: Q1_2026, until: null }]);
  assert.deepEqual(F.ivaSetAside(apr, 0), { setAsideMore: 0 });
  // Once it is used up it is listed as used up, with its mark, for a year (I4: its mark is still
  // what makes Q2 2027 ask for 500.00 instead of 2,500.00, so it can be seen and cleared).
  const more = [...docs, doc('sale_invoice', '2027-04-06', [{ rate: 23, base: 869565 }])]; // 2,000.00 more in Q2 2027
  const used = F.ivaPeriod(more, { period: 'quarter', today: '2027-04-10', creditMarks: marks });
  assert.deepEqual([used.carryIn, used.payment, used.totalDue], [-200000, 50000, 50000]);
  const jul = F.ivaPeriod(more, { period: 'quarter', today: '2027-07-10', creditMarks: marks });
  assert.equal(jul.carryIn, 0);
  assert.deepEqual(jul.credits, [{ key: Q1_2026, start: '2026-01-01', end: '2026-03-31', amount: 200000, status: 'used', mark: 'carrying', markKey: Q1_2026, until: null,
    usedIn: { start: '2027-04-01', end: '2027-06-30' } }]);
  assert.deepEqual(F.ivaPeriod(more, { period: 'quarter', today: '2027-07-10' }).credits.map((c) => [c.status, c.amount]), [['dropped', 200000]]);
  // A year on, it is no longer listed.
  assert.deepEqual(F.ivaPeriod(more, { period: 'quarter', today: '2028-07-10', creditMarks: marks }).credits, []);
});

test('ivaPeriod: a credit marked "refunded" stops counting for the returns not filed yet', () => {
  const docs = oldCreditDocs();
  const marks = { [Q1_2026]: 'refunded' };
  // 10 Mar 2027: Q4 2026 was filed by 20 Feb and keeps the credit it had; Q1 2027 loses it.
  const mar = F.ivaPeriod(docs, { period: 'quarter', today: '2027-03-10', creditMarks: marks });
  assert.deepEqual([mar.carryIn, mar.payment, mar.carryOut, mar.totalDue], [0, 200000, 0, 200000]);
  assert.deepEqual(mar.previous, []);
  assert.deepEqual(mar.credits, [{ key: Q1_2026, start: '2026-01-01', end: '2026-03-31', amount: 400000, status: 'refunded', mark: 'refunded', markKey: Q1_2026, until: '2027-01-01' }]);
  // 10 Feb 2027: Q4 2026 is not filed yet (20 Feb), so it asks for its 2,000.00 too.
  const feb = F.ivaPeriod(docs, { period: 'quarter', today: '2027-02-10', creditMarks: marks });
  assert.deepEqual(feb.previous.map((p) => [p.start, p.carryIn, p.payment]), [['2026-10-01', 0, 200000]]);
  assert.deepEqual([feb.payment, feb.totalDue], [200000, 400000]);
  assert.equal(feb.credits[0].amount, 600000);
  // A monthly filer: the mark works on the month's own key.
  const monthly = [
    doc('purchase_invoice', '2026-10-10', [{ rate: 23, base: 869565 }]), // October: 2,000.00 credit
    doc('sale_invoice', '2026-11-10', [{ rate: 23, base: 217391 }]), // November: owes 500.00
    doc('sale_invoice', '2026-12-05', [{ rate: 23, base: 217391 }]), // December so far: 500.00
  ];
  const plain = F.ivaPeriod(monthly, { period: 'month', today: '2026-12-10' });
  assert.deepEqual([plain.carryIn, plain.totalDue], [-150000, 0]);
  const refunded = F.ivaPeriod(monthly, { period: 'month', today: '2026-12-10', creditMarks: { '2026-10-01/2026-10-31': 'refunded' } });
  // October's and November's returns are not filed yet (20 Dec, 20 Jan): November asks for its
  // 500.00, and December for its own.
  assert.deepEqual([refunded.carryIn, refunded.totalDue], [0, 100000]);
});

// matchInvoice as 0.4.0 had it (ref040, kept verbatim above) with the two 0.4.2 rules added, written
// plainly as the reference the matcher must agree with:
//  - M-2: an invoice also matches what Owed to you / Bills to pay leave of it after open credit
//    notes (taken from F.owedToYou / F.billsToPay, the definition), and that amount counts in
//    "an amount no other candidate shares";
//  - CO-7: another known party's name in the text (a name that tells a party apart: not generic,
//    not too short) counts -100, unless the document's own NIF or number is in the text; a party
//    with the same name key or the same NIF, or a name inside the document's own name, is not
//    another party.
// Whether a name is generic is asked of Finance itself: two documents with that name and no NIF
// net only when the name tells a party apart.
function ref042(tx, docs, { windowDays = 10, linkedDocIds, today = '9999-12-31' } = {}) {
  const DAY = 86400000;
  const toMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const diffDays = (a, b) => Math.round((toMs(a) - toMs(b)) / DAY);
  const live = (list) => (list || []).filter((d) => d && d.status !== 'void');
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const NAME_NOISE = new Set(['lda', 'limitada', 'sa', 'unipessoal', 'sociedade', 'de', 'da', 'do', 'dos', 'das', 'e', 'the', 'ltd', 'inc', 'sl', 'llc', 'gmbh']);
  const tokensOf = (name) => {
    const tokens = norm(name).split(' ').filter((t) => t.length >= 2 && !NAME_NOISE.has(t));
    return !tokens.length || tokens.join('').length < 3 ? null : tokens;
  };
  const keyOf = (name) => norm(name).split(' ').filter((t) => t && !NAME_NOISE.has(t)).join(' ');
  const generic = (name) => {
    const p = { name, nif: '', country: 'PT' };
    const inv = { id: 'g:1', kind: 'sale_invoice', status: 'open', total: 100, paid_amount: 0, party: p, date: '2026-01-01', due_date: '2026-01-01' };
    const note = { id: 'g:2', kind: 'sale_credit_note', status: 'open', total: 10, paid_amount: 0, party: p, date: '2026-01-01' };
    return F.owedToYou([inv, note], '2026-06-01').credited === 0;
  };
  function numberInText(number, lowerText) {
    const chars = String(number || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (chars.length < 3) return false;
    return new RegExp(`(^|[^a-z0-9])${chars.split('').join('[^a-z0-9]*')}($|[^a-z0-9])`).test(lowerText);
  }
  const digits = (p) => String((p && p.nif) || '').replace(/\D/g, '');
  const hasNif = (raw, nif) => nif.length >= 5 && new RegExp(`(^|\\D)${nif}(\\D|$)`).test(raw);
  const amount = Number(tx && tx.amount) || 0;
  if (!amount) return [];
  const kind = amount > 0 ? 'sale_invoice' : 'purchase_invoice';
  const raw = `${tx.payee || ''} ${tx.memo || ''}`;
  const text = norm(raw);
  const words = new Set(text.split(' '));
  const lower = raw.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const allNifs = new Set(live(docs).map((d) => digits(d.party)).filter((n) => n.length >= 5));
  // Known names: key -> { tokens, nifs }.
  const names = new Map();
  for (const d of live(docs)) {
    const name = d.party && d.party.name;
    if (!name || generic(String(name))) continue;
    const key = keyOf(name);
    const tokens = tokensOf(name);
    if (!key || !tokens) continue;
    if (!names.has(key)) names.set(key, { key, tokens, nifs: new Set() });
    if (digits(d.party).length >= 5) names.get(key).nifs.add(digits(d.party));
  }
  const inText = [...names.values()].filter((e) => e.tokens.every((t) => words.has(t)));
  // What is left after open credit notes, for the invoices they reduce.
  const netted = new Map();
  for (const r of (kind === 'sale_invoice' ? F.owedToYou : F.billsToPay)(docs, today, { linkedDocIds }).rows) {
    if (r.credited > 0) netted.set(r.id, r);
  }
  const candidates = [];
  for (const d of live(docs)) {
    if (d.kind !== kind || (d.status !== 'open' && d.status !== 'partial')) continue;
    if (linkedDocIds && linkedDocIds.has(d.id)) continue;
    const outstanding = (d.total || 0) - (d.paid_amount || 0);
    if (outstanding > 0) candidates.push({ d, outstanding, net: netted.get(d.id) || null });
  }
  const want = Math.abs(amount);
  const sameAmount = candidates.filter((c) => c.outstanding === want || (c.net && c.net.outstanding === want)).length;
  const out = [];
  for (const { d, outstanding, net } of candidates) {
    let score = 0;
    const why = [];
    if (outstanding === want) { score += 50; why.push('exact amount'); }
    else if (net && net.outstanding === want) { score += 50; why.push(`exact amount less credit note${net.creditNotes.length > 1 ? 's' : ''} ${net.creditNotes.join(', ')}`); }
    const exact = outstanding === want || (net && net.outstanding === want);
    const dates = [['due date', d.due_date], ['invoice date', d.date]].filter((x) => x[1])
      .map(([label, date]) => ({ label, date, dist: Math.abs(diffDays(tx.date, date)) }))
      .sort((a, c) => a.dist - c.dist);
    const near = dates[0];
    if (near && near.dist <= windowDays) {
      score += 20;
      why.push(`${near.dist} day${near.dist === 1 ? '' : 's'} from the ${near.label} (${near.date})`);
    }
    const party = d.party || {};
    const nif = digits(party);
    const ownTokens = new Set((party.name && tokensOf(party.name)) || []);
    const ownKey = party.name && !generic(String(party.name)) ? keyOf(party.name) : '';
    let identity = false;
    const nifHit = hasNif(raw, nif);
    const numberHit = numberInText(d.number, lower);
    if (nifHit) { score += 40; identity = true; why.push('NIF in the description'); }
    else if (party.name && ownTokens.size && tokensOf(party.name).every((t) => words.has(t))) { score += 25; identity = true; why.push('client name in the description'); }
    if (numberHit) { score += 30; identity = true; why.push('invoice number in the description'); }
    for (const other of allNifs) {
      if (other !== nif && hasNif(raw, other)) { score -= 100; why.push('NIF of a different party in the description'); break; }
    }
    if (!nifHit && !numberHit && inText.some((e) => e.key !== ownKey && !(nif.length >= 5 && e.nifs.has(nif)) && !e.tokens.every((t) => ownTokens.has(t)))) {
      score -= 100;
      why.push('name of a different party in the description');
    }
    if (!identity && !(exact && sameAmount === 1)) continue;
    if (score >= 70) out.push({ id: d.id, number: d.number, party: d.party, score, reason: why.join(', '), _dist: near ? near.dist : 1e9 });
  }
  out.sort((a, b) => b.score - a.score || a._dist - b._dist || String(a.number).localeCompare(String(b.number)));
  if (out.length > 1 && out[0].score === out[1].score) return [];
  return out.map(({ _dist, ...m }) => m);
}

test('ivaPeriod: the credit marks are kept with the budget, and a budget without them loads as before', () => {
  const b = B.create();
  const plain = JSON.stringify(B.fromJSON(JSON.parse(JSON.stringify(b))));
  assert.deepEqual(JSON.parse(plain), JSON.parse(JSON.stringify(b)), 'a budget without marks comes back the same');
  assert.equal('company' in JSON.parse(plain), false);
  b.company = { ivaCredits: { [Q1_2026]: 'carrying' } };
  const back = B.fromJSON(JSON.parse(JSON.stringify(b)));
  assert.deepEqual(back.company, { ivaCredits: { [Q1_2026]: 'carrying' } });
  // The undo snapshot and the server's copy for shared budgets go through the trusted path.
  assert.deepEqual(B.fromJSON(JSON.parse(JSON.stringify(b)), { trusted: true }).company, b.company);
  // Anything else in its place is left out rather than refused.
  for (const bad of [null, 'x', 5, ['carrying']]) {
    const copy = B.fromJSON({ ...JSON.parse(plain), company: bad });
    assert.equal('company' in copy, false, JSON.stringify(bad));
  }
  // Marks Finance does not know are ignored: the cautious default holds.
  const docs = oldCreditDocs();
  const today = '2027-06-10';
  const none = F.ivaPeriod(docs, { today });
  assert.deepEqual(F.ivaPeriod(docs, { today, creditMarks: { [Q1_2026]: 'maybe', __proto__: { [Q1_2026]: 'carrying' } } }), none);
});

test('credit notes: a linked bill still takes its supplier\'s open credit notes, so Bills to pay and the forecast err high (I1)', () => {
  const sup = { name: 'Fornecedor Alfa Lda', nif: '509111222', country: 'PT' };
  const bill1 = doc('purchase_invoice', '2026-11-02', [{ rate: 0, base: 100000 }], { id: 'm:B1', number: 'FC 26/1', party: sup, due_date: '2026-12-02' });
  const note = doc('purchase_credit_note', '2026-11-10', [{ rate: 0, base: 20000 }], { id: 'm:NC', number: 'NCF 26/1', party: sup, due_date: null });
  const bill2 = doc('purchase_invoice', '2026-11-20', [{ rate: 0, base: 50000 }], { id: 'm:B2', number: 'FC 26/2', party: sup, due_date: '2026-12-20' });
  const docs = [bill1, note, bill2];
  const today = '2026-12-05';
  // A -800.00 payment is FC 26/1 less the credit note.
  const pay = { id: 't1', date: '2026-12-03', amount: -80000, payee: 'TRF FORNECEDOR ALFA', memo: '' };
  assert.deepEqual(F.matchInvoice(pay, docs, { today }).map((m) => m.number), ['FC 26/1']);
  // Linked to it: the credit note went into that payment, so FC 26/2 is still owed in full.
  const linkedDocIds = new Set(['m:B1']);
  const bills = F.billsToPay(docs, today, { linkedDocIds });
  assert.deepEqual([bills.total, bills.rows.map((r) => [r.number, r.outstanding]), bills.credited, bills.leftover], [50000, [['FC 26/2', 50000]], 0, []]);
  // The forecast pays 500.00 on FC 26/2's due date, beside what the budget itself has then.
  const f = F.forecast(forecastBudget(), docs, { days: 30, today, linkedDocIds });
  const base = F.forecast(forecastBudget(), [], { days: 30, today });
  const drop = (fc, d) => fc.points.find((p) => p.date === d).balance - fc.points.find((p) => p.date === '2026-12-19').balance;
  assert.equal(drop(base, '2026-12-20') - drop(f, '2026-12-20'), 50000);
  assert.equal(f.points[f.points.length - 1].balance, base.points[base.points.length - 1].balance - 50000);
  // The bank matcher agrees: 500.00 is FC 26/2 in full, and 300.00 is not "less credit note".
  const matcher = F.invoiceMatcher(docs, { today });
  assert.deepEqual(matcher({ date: '2026-12-19', amount: -50000, payee: 'TRF FORNECEDOR ALFA' }, { linkedDocIds }).map((m) => [m.number, m.reason.split(',')[0]]), [['FC 26/2', 'exact amount']]);
  assert.ok(!matcher({ date: '2026-12-19', amount: -30000, payee: 'TRF' }, { linkedDocIds }).some((m) => /less credit note/.test(m.reason)));
  // Not linked: as before, the credit note comes off FC 26/1 (earliest due).
  assert.deepEqual(F.billsToPay(docs, today).rows.map((r) => [r.number, r.outstanding]), [['FC 26/1', 80000], ['FC 26/2', 50000]]);
  // The sale side is unchanged: a linked invoice leaves its client's credit note to the next one.
  const C = { name: 'Cliente Beta Lda', nif: '509333444', country: 'PT' };
  const sales = [
    doc('sale_invoice', '2026-11-02', [{ rate: 0, base: 100000 }], { id: 'm:S1', number: 'FT 26/1', party: C, due_date: '2026-12-02' }),
    doc('sale_credit_note', '2026-11-10', [{ rate: 0, base: 20000 }], { id: 'm:SN', number: 'NC 26/1', party: C, due_date: null }),
    doc('sale_invoice', '2026-11-20', [{ rate: 0, base: 50000 }], { id: 'm:S2', number: 'FT 26/2', party: C, due_date: '2026-12-20' }),
  ];
  assert.equal(F.owedToYou(sales, today, { linkedDocIds: new Set(['m:S1']) }).total, 30000);
});

test('ivaPeriod: a "still carrying" credit used up stays listed with its mark (I4); "refunded" covers the months inside a marked quarter (M1)', () => {
  // The review's case: 10,000.00 credit in Q1 2026, 2,000.00 due each quarter to Q1 2027,
  // 2,500.00 in Q2 2027 and 500.00 so far in Q3 2027.
  const docs = [...oldCreditDocs(), doc('sale_invoice', '2027-05-10', [{ rate: 23, base: 869565 }]), doc('sale_invoice', '2027-07-05', [{ rate: 23, base: 217391 }])];
  const today = '2027-07-10';
  const plain = F.ivaPeriod(docs, { period: 'quarter', today });
  assert.deepEqual(plain.credits.map((c) => [c.key, c.amount, c.status]), [[Q1_2026, 200000, 'dropped']]);
  const marked = F.ivaPeriod(docs, { period: 'quarter', today, creditMarks: { [Q1_2026]: 'carrying' } });
  // Q2 2027 asks for 500.00, not 2,500.00: the mark still changes that, so the credit stays in sight.
  assert.deepEqual(marked.previous.map((p) => [p.start, p.payment]), [['2027-04-01', 50000]]);
  assert.deepEqual(marked.credits, [{ key: Q1_2026, start: '2026-01-01', end: '2026-03-31', amount: 200000, status: 'used', mark: 'carrying', markKey: Q1_2026, until: null,
    usedIn: { start: '2027-04-01', end: '2027-06-30' } }]);

  // M1: a quarter marked "refunded" also holds when the page shows months (Feb 2026's credit is inside it).
  const FEB_2026 = '2026-02-01/2026-02-28';
  const month = (marks) => F.ivaPeriod(oldCreditDocs(), { period: 'month', today: '2027-01-10', creditMarks: marks });
  const byMonth = month();
  assert.deepEqual([byMonth.totalDue, byMonth.credits.map((c) => [c.key, c.status, c.mark])], [0, [[FEB_2026, 'carried', null]]]);
  const refunded = month({ [Q1_2026]: 'refunded' });
  // November 2026 is not filed yet (20 Jan 2027), so it asks for its 2,000.00.
  assert.deepEqual(refunded.previous.map((p) => [p.start, p.carryIn, p.payment]), [['2026-11-01', 0, 200000], ['2026-12-01', 0, 0]]);
  assert.equal(refunded.totalDue, 200000);
  assert.deepEqual(refunded.credits, [{ key: FEB_2026, start: '2026-02-01', end: '2026-02-28', amount: 600000, status: 'refunded', mark: 'refunded', markKey: Q1_2026, until: '2027-02-01' }]);
  // "Still carrying" stays with its own period (a month's "refunded" in the quarter view: see m1).
  assert.deepEqual(month({ [Q1_2026]: 'carrying' }), byMonth);
});

test('credit notes: a linked bill takes its supplier\'s open credit notes before the bills not linked (m2)', () => {
  // The review's case: FC 26/2 was paid as 500.00 less the credit note (-300.00) and linked;
  // FC 26/1 came later from the CRM, is overdue, and so sorts first. It is still owed in full.
  const sup = { name: 'Fornecedor Alfa Lda', nif: '509111222', country: 'PT' };
  const docs = [
    doc('purchase_invoice', '2026-11-02', [{ rate: 0, base: 100000 }], { id: 'm:A', number: 'FC 26/1', party: sup, due_date: '2026-11-30' }),
    doc('purchase_credit_note', '2026-11-10', [{ rate: 0, base: 20000 }], { id: 'm:NC', number: 'NCF 26/1', party: sup, due_date: null }),
    doc('purchase_invoice', '2026-11-20', [{ rate: 0, base: 50000 }], { id: 'm:B', number: 'FC 26/2', party: sup, due_date: '2026-12-20' }),
  ];
  const today = '2026-12-05';
  const linkedDocIds = new Set(['m:B']);
  const bills = F.billsToPay(docs, today, { linkedDocIds });
  assert.deepEqual([bills.total, bills.overdueTotal, bills.rows.map((r) => [r.number, r.outstanding]), bills.credited, bills.leftover],
    [100000, 100000, [['FC 26/1', 100000]], 0, []]);
  // The forecast pays the 1,000.00 too.
  const f = F.forecast(forecastBudget(), docs, { days: 30, today, linkedDocIds });
  const base = F.forecast(forecastBudget(), [], { days: 30, today });
  assert.equal(f.points[f.points.length - 1].balance, base.points[base.points.length - 1].balance - 100000);
  // And the bank matcher: 1,000.00 is FC 26/1 in full; 800.00 is not "less credit note".
  const matcher = F.invoiceMatcher(docs, { today });
  assert.deepEqual(matcher({ date: '2026-12-06', amount: -100000, payee: 'TRF FORNECEDOR ALFA' }, { linkedDocIds }).map((m) => [m.number, m.reason.split(',')[0]]), [['FC 26/1', 'exact amount']]);
  assert.ok(!matcher({ date: '2026-12-06', amount: -80000, payee: 'TRF FORNECEDOR ALFA' }, { linkedDocIds }).some((m) => /less credit note/.test(m.reason)));
  // Nothing linked: as before, the note comes off the overdue FC 26/1.
  assert.deepEqual(F.billsToPay(docs, today).rows.map((r) => [r.number, r.outstanding]), [['FC 26/1', 80000], ['FC 26/2', 50000]]);
});

test('ivaPeriod: a month marked "refunded" also counts when the page shows quarters; "still carrying" stays exact (m1)', () => {
  // The review's case: 10,000.00 credit from Feb 2026, 2,000.00 due each quarter after it.
  // A monthly filer marked February refunded; a device that shows quarters must not ask for less.
  const FEB_2026 = '2026-02-01/2026-02-28';
  const see = (period, today, marks) => F.ivaPeriod(oldCreditDocs(), { period, today, creditMarks: marks });
  // On 10 Feb 2027 the quarter view asks for Q4 2026 (filed by 20 Feb) and Q1 2027 so far.
  for (const [today, byQuarter] of [['2026-12-10', 200000], ['2027-02-10', 400000]]) {
    assert.equal(see('month', today, { [FEB_2026]: 'refunded' }).totalDue, 200000, `${today} by month`);
    assert.equal(see('quarter', today).totalDue, 0, `${today} by quarter, no mark`);
    assert.equal(see('quarter', today, { [FEB_2026]: 'refunded' }).totalDue, byQuarter, `${today} by quarter, Feb marked`);
  }
  // The whole quarter's credit drops (which errs high), and the line names the month's mark,
  // so Clear mark clears that one.
  assert.deepEqual(see('quarter', '2026-12-10', { [FEB_2026]: 'refunded' }).credits,
    [{ key: Q1_2026, start: '2026-01-01', end: '2026-03-31', amount: 600000, status: 'refunded', mark: 'refunded', markKey: FEB_2026, until: '2027-01-01' }]);
  // A refund comes before the quarter's own "still carrying" (n1), so the figure errs high.
  assert.deepEqual(see('quarter', '2026-12-10', { [FEB_2026]: 'refunded', [Q1_2026]: 'carrying' }).credits.map((c) => [c.status, c.mark, c.markKey]), [['refunded', 'refunded', FEB_2026]]);
  // "Still carrying" on a month does nothing to its quarter, and a month marked in another quarter neither.
  assert.deepEqual(see('quarter', '2026-12-10', { [FEB_2026]: 'carrying' }), see('quarter', '2026-12-10'));
  assert.deepEqual(see('quarter', '2026-12-10', { '2026-04-01/2026-04-30': 'refunded' }), see('quarter', '2026-12-10'));
});

test('ivaPeriod: a "refunded" mark on an overlapping period beats the credit\'s own "still carrying", in both views (n1)', () => {
  // The review's case: 10,000.00 credit from Feb 2026, 2,000.00 due each quarter after it, on
  // 10 Dec 2026. One device marked the quarter, the other the month; the refund wins, so IVA to
  // pay errs high, and the line names the refund's mark, so Clear mark removes that one.
  const FEB_2026 = '2026-02-01/2026-02-28';
  const see = (period, marks) => F.ivaPeriod(oldCreditDocs(), { period, today: '2026-12-10', creditMarks: marks });
  const byQuarter = see('quarter', { [Q1_2026]: 'carrying', [FEB_2026]: 'refunded' });
  assert.equal(byQuarter.totalDue, 200000);
  assert.deepEqual(byQuarter.credits.map((c) => [c.key, c.status, c.mark, c.markKey]), [[Q1_2026, 'refunded', 'refunded', FEB_2026]]);
  const byMonth = see('month', { [Q1_2026]: 'refunded', [FEB_2026]: 'carrying' });
  assert.equal(byMonth.totalDue, 200000);
  assert.deepEqual(byMonth.credits.map((c) => [c.key, c.status, c.mark, c.markKey]), [[FEB_2026, 'refunded', 'refunded', Q1_2026]]);
  // Once the refund is cleared, the own "still carrying" holds again.
  assert.deepEqual(see('quarter', { [Q1_2026]: 'carrying' }).credits.map((c) => [c.status, c.mark, c.markKey]), [['carried', 'carrying', Q1_2026]]);
  assert.deepEqual(see('month', { [FEB_2026]: 'carrying' }).credits.map((c) => [c.status, c.mark, c.markKey]), [['carried', 'carrying', FEB_2026]]);
});
