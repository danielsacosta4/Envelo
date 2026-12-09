// Fictional demo budget for UI checks and screenshots. Built only with the
// public Budget functions, so it is always a valid budget.
const B = require('../src/budget.js');
const L = require('../src/loans.js');

const LONG_ACCOUNT = 'Joint household account for everything we share with the whole extended family o';
const LONG_ENVELOPE = 'Gifts, birthdays, weddings, christenings and every party we promise to attend ok';

if (LONG_ACCOUNT.length !== 80 || LONG_ENVELOPE.length !== 80) throw new Error('demo long names must be 80 characters');

function demoBudget({ month = '2026-10' } = {}) {
  const b = B.create();
  const day = (m, d) => `${m}-${String(d).padStart(2, '0')}`;
  const months = [-5, -4, -3, -2, -1, 0].map((n) => B.shiftMonth(month, n));

  const checking = B.addAccount(b, { name: 'Checking', balance: 250000, date: day(months[0], 1) });
  const savings = B.addAccount(b, { name: 'Savings', balance: 800000, date: day(months[0], 1) });
  const car = B.addAccount(b, { name: 'Car loan', balance: -1450000, date: day(months[0], 1), offBudget: true });
  car.loan = L.normalizeLoan({ rate: 4.2, payment: 28500, original: 1800000, startDate: day(months[0], 1) });
  const long = B.addAccount(b, { name: LONG_ACCOUNT, balance: 120000, date: day(months[0], 1) });
  void long;

  const env = (name, group, target, extra = {}) => B.addEnvelope(b, { name, group, target, ...extra });
  const rent = env('Rent', 'Bills', { type: 'monthly', amount: 75000 });
  const power = env('Electricity', 'Bills', { type: 'monthly', amount: 9000 });
  const internet = env('Internet and phone', 'Bills', { type: 'monthly', amount: 4500 });
  const carPay = env('Car loan payment', 'Bills', { type: 'monthly', amount: 28500 });
  const insurance = env('Car insurance', 'Bills', { type: 'repeating', amount: 48000, every: 12, next: B.shiftMonth(month, 4) });
  const groceries = env('Groceries', 'Everyday', { type: 'monthly', amount: 38000 });
  env('Fresh bread', 'Everyday', null, { parentId: groceries.id });
  const eating = env('Eating out', 'Everyday', { type: 'monthly', amount: 12000 });
  const fun = env('Fun money', 'Everyday', { type: 'monthly', amount: 8000 });
  const gifts = env(LONG_ENVELOPE, 'Everyday', { type: 'monthly', amount: 5000 });
  const holiday = env('Holiday', 'Savings', { type: 'byDate', amount: 240000, date: B.shiftMonth(month, 8) });
  const emergency = env('Emergency fund', 'Savings', { type: 'balance', amount: 1000000 });
  const old = env('Old gym membership', 'Savings');
  old.hidden = true;

  const spend = (m, d, payee, amount, envelope, accountId = checking.id) =>
    B.addTransaction(b, { kind: 'spend', date: day(m, d), payee, amount, envelopeId: envelope.id, accountId });
  const income = (m, d, payee, amount, accountId = checking.id) =>
    B.addTransaction(b, { kind: 'income', date: day(m, d), payee, amount, accountId });

  months.forEach((m, i) => {
    const last = i === months.length - 1;
    income(m, 1, 'Studio Lisboa salary', 195000);
    if (i % 2 === 0) income(m, 14, 'Freelance invoice', 32000 + i * 1500);
    spend(m, 2, 'Landlord Senhorio', 75000, rent);
    spend(m, 5, 'EDP', 7600 + i * 450, power);
    spend(m, 6, 'NOS', 4500, internet);
    spend(m, 3, 'Pingo Doce', 6420 + i * 310, groceries);
    spend(m, 9, 'Continente', 9875, groceries);
    spend(m, 16, 'Pingo Doce', 8110, groceries);
    spend(m, 23, 'Mercado de Campo de Ourique', 5230, groceries);
    spend(m, 4, 'Padaria Portuguesa', 640, groceries);
    spend(m, 11, 'Time Out Market', 3850, eating);
    spend(m, 20, 'Cervejaria Ramiro', 5400 + i * 700, eating);
    spend(m, 13, 'Cinema NOS', 1800, fun);
    spend(m, 25, 'FNAC', last ? 11500 : 2600, fun); // overspent in the last month
    spend(m, 18, 'Florista Rosa', 2400, gifts);
    B.addTransaction(b, { kind: 'transfer', date: day(m, 26), payee: 'Car loan payment', amount: 28500, envelopeId: carPay.id, accountId: checking.id, toAccountId: car.id });
    B.addTransaction(b, { kind: 'transfer', date: day(m, 27), amount: 30000, accountId: checking.id, toAccountId: savings.id, envelopeId: holiday.id });
  });
  void insurance; void emergency;

  const fund = (m, id, cents) => B.setAssigned(b, m, id, cents);
  months.forEach((m, i) => {
    const last = i === months.length - 1;
    fund(m, rent.id, 75000);
    fund(m, carPay.id, 28500);
    fund(m, power.id, 9000);
    fund(m, internet.id, 4500);
    fund(m, groceries.id, 38000);
    fund(m, eating.id, 12000);
    fund(m, fun.id, last ? 4000 : 8000);
    fund(m, gifts.id, 5000);
    fund(m, holiday.id, last ? 10000 : 30000); // underfunded in the last month
    fund(m, emergency.id, 20000);
  });

  B.addGoal(b, { name: 'Holiday fund', amount: 240000, by: B.shiftMonth(month, 8), source: 'envelopes', ids: [holiday.id] });
  B.addRecurring(b, { kind: 'spend', payee: 'NOS', amount: 4500, envelopeId: internet.id, accountId: checking.id, freq: 'monthly', every: 1, next: day(B.shiftMonth(month, 3), 6) });
  return b;
}

module.exports = { demoBudget };
