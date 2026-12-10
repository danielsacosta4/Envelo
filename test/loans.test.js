const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/loans.js');

test('monthly payment matches the standard annuity formula', () => {
  // €200,000 over 30 years at 3%: €843.21 a month.
  assert.equal(L.monthlyPayment(20000000, 3, 360), 84321);
  assert.equal(L.monthlyPayment(1200000, 0, 12), 100000);
});

test('a term-based schedule pays off in exactly that many months', () => {
  const s = L.schedule({ principal: 20000000, annualRate: 3, months: 360, startMonth: '2026-11' });
  assert.equal(s.months, 360);
  assert.equal(s.rows[0].interest, 50000);
  assert.equal(s.rows[0].month, '2026-11');
  assert.equal(s.rows.at(-1).balance, 0);
  assert.equal(s.payoffMonth, '2056-10');
  assert.ok(Math.abs(s.totalInterest - 10355600) < 2000); // about €103,556
});

test('extra payments finish sooner and save interest', () => {
  const base = L.schedule({ principal: 20000000, annualRate: 3, months: 360 });
  const fast = L.schedule({ principal: 20000000, annualRate: 3, months: 360, extra: 20000 });
  assert.ok(fast.months < base.months);
  assert.ok(fast.totalInterest < base.totalInterest);
});

test('a variable rate recalculates the payment over the remaining term', () => {
  const s = L.schedule({ principal: 10000000, annualRate: 2, months: 240, rateChanges: [{ after: 12, rate: 4 }] });
  assert.equal(s.months, 240);
  assert.ok(s.rows[12].payment > s.rows[11].payment);
  assert.equal(s.rows[12].rate, 4);
});

test('a payment below the interest never pays off', () => {
  const s = L.schedule({ principal: 10000000, annualRate: 6, payment: 40000 });
  assert.equal(s.neverPaysOff, true);
});

test('loan status from an account: owed, interest paid and payoff', () => {
  const txs = [
    { amount: -15000000, date: '2020-01-01' }, // starting balance
    { amount: 80000, date: '2020-02-01' },
    { amount: 80000, date: '2020-03-01' },
  ];
  const st = L.loanStatus({ rate: 3, payment: 80000, original: 15000000 }, txs, { today: '2026-10-14', extra: 10000 });
  assert.equal(st.owed, 14840000);
  assert.equal(st.principalRepaid, 160000);
  assert.equal(st.interestPaid, 0);
  assert.equal(st.monthlyInterest, 37100);
  assert.equal(st.plan.rows[0].month, '2026-11');
  assert.ok(st.interestSaved > 0 && st.monthsSaved > 0);
});

test('loan details are validated', () => {
  assert.throws(() => L.normalizeLoan({ rate: -1, payment: 100 }), /rate/);
  assert.throws(() => L.normalizeLoan({ rate: 3, payment: 0 }), /payment/);
  assert.deepEqual(L.normalizeLoan({ rate: '3.5', payment: 50000, original: 1000000, startDate: '2024-01-15' }),
    { rate: 3.5, payment: 50000, original: 1000000, startDate: '2024-01-15' });
});

test('interest paid so far counts from what was owed when tracking started', () => {
  // Borrowed 180,000.00; tracked with 145,000.00 still owed. A year of 1,000.00 payments, with
  // "Record interest" each month (as the Loans page does): 5,685.05 of interest in all.
  const B = require('../src/budget.js');
  const b = B.create();
  const checking = B.addAccount(b, { name: 'Checking', balance: 1000000, date: '2026-01-01' });
  const acct = B.addAccount(b, { name: 'Mortgage', balance: -14500000, date: '2026-01-01', offBudget: true });
  const loan = L.normalizeLoan({ rate: 4, payment: 100000, original: 18000000, startDate: '2020-01-01' });
  const pay = B.addEnvelope(b, { name: 'Mortgage payment', group: 'Bills' });
  const own = () => b.transactions.filter((t) => t.accountId === acct.id);
  let recorded = 0;
  for (let m = 1; m <= 12; m++) {
    const month = `2026-${String(m).padStart(2, '0')}`;
    const interest = L.loanStatus(loan, own(), { today: `${month}-01` }).monthlyInterest;
    B.addTransaction(b, { kind: 'spend', date: `${month}-01`, payee: 'Interest', amount: interest, accountId: acct.id });
    recorded += interest;
    B.addTransaction(b, { kind: 'transfer', date: `${month}-02`, amount: 100000, accountId: checking.id, toAccountId: acct.id, envelopeId: pay.id });
  }
  assert.equal(recorded, 568505);
  const st = L.loanStatus(loan, own(), { today: '2026-12-15' });
  assert.equal(st.paidIn, 1200000);
  assert.equal(st.owed, 14500000 + 568505 - 1200000);
  assert.equal(st.interestPaid, 568505);
  assert.equal(st.principalRepaid, 18000000 - st.owed); // since the loan began
  // Interest recorded but not paid yet is not interest paid.
  const unpaid = [{ amount: -14500000, date: '2026-01-01', payee: 'Starting balance' }, { amount: -48333, date: '2026-01-01', payee: 'Interest' }];
  assert.equal(L.loanStatus(loan, unpaid, { today: '2026-01-15' }).interestPaid, 0);
  assert.equal(L.loanStatus(loan, [...unpaid, { amount: 30000, date: '2026-01-02', transferId: 't' }], { today: '2026-01-15' }).interestPaid, 30000);
});

// ---- 0.4.2 ----

test('MONEY-15: a loan for N months is paid off in exactly N payments, the last takes what is left', () => {
  for (const [principal, rate, months] of [[2000000, 1.5, 12], [2000000, 4.2, 24], [1000000, 2.5, 120]]) {
    const s = L.schedule({ principal, annualRate: rate, months });
    assert.equal(s.months, months, `${principal} at ${rate}% over ${months} months`);
    assert.equal(s.rows.at(-1).balance, 0);
    assert.ok(Math.abs(s.rows.at(-1).payment - s.payment) <= 5); // a few cents off the others, never a month more
  }
  assert.equal(L.schedule({ principal: 2000000, annualRate: 1.5, months: 12, rateChanges: [{ after: 6, rate: 3 }] }).months, 12);
});

test('interest paid ignores money drawn later on the loan', () => {
  const loan = { rate: 6, payment: 100000, original: 10000000 };
  const start = { amount: -10000000, date: '2026-01-01', payee: 'Starting balance' };
  const interest = (amount, date) => ({ amount: -amount, date, payee: 'Interest' });
  const paid = (amount, date) => ({ amount, date, transferId: `t${date}` });
  const draw = (amount, date) => ({ amount: -amount, date, transferId: `d${date}` });
  const base = [start, interest(50000, '2026-02-01'), paid(100000, '2026-02-02')];
  assert.equal(L.loanStatus(loan, base, { today: '2026-03-01' }).interestPaid, 50000);
  assert.equal(L.loanStatus(loan, [...base, draw(2000000, '2026-02-15')], { today: '2026-03-01' }).interestPaid, 50000);
  const two = [start, interest(50000, '2026-02-01'), interest(50000, '2026-03-01'), paid(70000, '2026-02-02')];
  assert.equal(L.loanStatus(loan, two, { today: '2026-03-02' }).interestPaid, 70000);
});

test('interest paid: without a Starting balance the money drawn before the first repayment is the loan itself (FINAL I1)', () => {
  // An off-budget account opened at 0.00 (no Starting balance row); the 10,000.00 reaches Checking
  // as a transfer. 6% with 860.67 a month: six repayments and six "Interest" rows, 238.79 in all.
  const loan = { rate: 6, payment: 86067, original: 1000000, startDate: '2026-01-05' };
  const txs = [{ amount: -1000000, date: '2026-01-05', transferId: 'T0', payee: 'Transfer to Checking' }];
  let owed = 1000000;
  let interest = 0;
  for (let i = 0; i < 6; i++) {
    const m = `2026-${String(i + 2).padStart(2, '0')}`;
    const due = Math.round((owed * 6) / 1200);
    interest += due;
    owed += due - 86067;
    txs.push({ amount: -due, date: `${m}-04`, payee: 'Interest', adjustment: true });
    txs.push({ amount: 86067, date: `${m}-05`, transferId: `P${i}`, payee: 'Transfer from Checking' });
  }
  assert.equal(interest, 23879);
  assert.equal(L.loanStatus(loan, txs, { today: '2026-07-10' }).interestPaid, 23879);
  // A top-up drawn after the repayments began is still not interest.
  const topUp = { amount: -300000, date: '2026-07-06', transferId: 'X', payee: 'Transfer to Checking' };
  assert.equal(L.loanStatus(loan, [...txs, topUp], { today: '2026-07-10' }).interestPaid, 23879);
  // The loan money recorded as a plain payment on the loan account, then a top-up as a transfer.
  const plain = [{ amount: -1000000, date: '2026-01-05', payee: 'Car dealer' }, ...txs.slice(1), topUp];
  assert.equal(L.loanStatus(loan, plain, { today: '2026-07-10' }).interestPaid, 23879);
});

test('interest paid: a loan paid out in parts, one after the first repayment, is still the loan itself (FINAL I1, re-review O1)', () => {
  // No Starting balance; 10,000.00 at 6% paid out as 6,000.00 on 5 Jan and 4,000.00 on 20 Mar, both
  // as transfers to Checking, with 50.00 repaid on the 5th of each month from February: 259.10 in all.
  const loan = { rate: 6, payment: 5000, original: 1000000, startDate: '2026-01-05' };
  const txs = [{ amount: -600000, date: '2026-01-05', transferId: 'T0', payee: 'Transfer to Checking' }];
  let owed = 600000;
  let interest = 0;
  for (let i = 0; i < 6; i++) {
    const m = `2026-${String(i + 2).padStart(2, '0')}`;
    const due = Math.round((owed * 6) / 1200);
    interest += due;
    owed += due - 5000;
    txs.push({ amount: -due, date: `${m}-04`, payee: 'Interest', adjustment: true });
    txs.push({ amount: 5000, date: `${m}-05`, transferId: `P${i}`, payee: 'Transfer from Checking' });
    if (m === '2026-03') {
      owed += 400000;
      txs.push({ amount: -400000, date: '2026-03-20', transferId: 'T1', payee: 'Transfer to Checking' });
    }
  }
  assert.equal(interest, 25910);
  assert.equal(L.loanStatus(loan, txs, { today: '2026-08-01' }).interestPaid, 25910);
});
