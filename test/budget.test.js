const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../src/budget.js');

function sample() {
  const b = B.create();
  const rent = B.addEnvelope(b, { name: 'Rent', group: 'Bills' });
  const food = B.addEnvelope(b, { name: 'Groceries', group: 'Daily' });
  const fund = B.addEnvelope(b, { name: 'Emergency', group: 'Savings', goal: 100000 });
  return { b, rent, food, fund };
}

test('income fills Ready to Assign only up to its month', () => {
  const { b } = sample();
  B.addTransaction(b, { kind: 'income', date: '2026-09-30', amount: 300000, payee: 'Salary' });
  B.addTransaction(b, { kind: 'income', date: '2026-10-02', amount: 300000, payee: 'Salary' });
  assert.equal(B.readyToAssign(b, '2026-09'), 300000);
  assert.equal(B.readyToAssign(b, '2026-10'), 600000);
});

test('assigning moves money out of Ready to Assign', () => {
  const { b, rent } = sample();
  B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 200000 });
  B.setAssigned(b, '2026-10', rent.id, 150000);
  assert.equal(B.readyToAssign(b, '2026-10'), 50000);
});

test('over-assigning shows as negative Ready to Assign', () => {
  const { b, rent } = sample();
  B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 100000 });
  B.setAssigned(b, '2026-10', rent.id, 120000);
  assert.equal(B.readyToAssign(b, '2026-10'), -20000);
});

test('unspent money rolls over into the next month', () => {
  const { b, food } = sample();
  B.addTransaction(b, { kind: 'income', date: '2026-09-01', amount: 50000 });
  B.setAssigned(b, '2026-09', food.id, 50000);
  B.addTransaction(b, { kind: 'spend', date: '2026-09-10', amount: 12000, envelopeId: food.id });
  const oct = B.envelopeStatus(b, food.id, '2026-10');
  assert.equal(oct.carryover, 38000);
  assert.equal(oct.available, 38000);
  assert.equal(oct.activity, 0);
});

test('spending in the current month reduces available, not assigned', () => {
  const { b, food } = sample();
  B.setAssigned(b, '2026-10', food.id, 40000);
  B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 15000, envelopeId: food.id });
  const s = B.envelopeStatus(b, food.id, '2026-10');
  assert.equal(s.assigned, 40000);
  assert.equal(s.activity, -15000);
  assert.equal(s.available, 25000);
  assert.equal(s.overspent, false);
});

test('overspending resets to zero next month and comes out of Ready to Assign', () => {
  const { b, food } = sample();
  B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 50000 });
  B.setAssigned(b, '2026-10', food.id, 10000);
  B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 25000, envelopeId: food.id });
  assert.equal(B.envelopeStatus(b, food.id, '2026-10').overspent, true);
  assert.equal(B.envelopeStatus(b, food.id, '2026-10').available, -15000);
  // October's Ready to Assign is unchanged; November pays for the overspending.
  assert.equal(B.readyToAssign(b, '2026-10'), 40000);
  assert.equal(B.envelopeStatus(b, food.id, '2026-11').available, 0);
  assert.equal(B.envelopeStatus(b, food.id, '2026-11').carryover, 0);
  assert.equal(B.readyToAssign(b, '2026-11'), 25000);
});

test('an envelope can carry its overspending forward instead', () => {
  const { b, food } = sample();
  B.updateEnvelope(b, food.id, { name: 'Groceries', group: 'Daily', carryOverspending: true });
  B.setAssigned(b, '2026-10', food.id, 10000);
  B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 25000, envelopeId: food.id });
  assert.equal(B.envelopeStatus(b, food.id, '2026-11').available, -15000);
  assert.equal(B.readyToAssign(b, '2026-11'), -10000);
});

test('negative assigned amounts move money back to Ready to Assign', () => {
  const { b, food } = sample();
  B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 10000 });
  B.setAssigned(b, '2026-10', food.id, -500);
  assert.equal(B.readyToAssign(b, '2026-10'), 10500);
});

test('goal shows how much is still needed to reach the target balance', () => {
  const { b, fund } = sample();
  B.setAssigned(b, '2026-10', fund.id, 30000);
  assert.equal(B.envelopeStatus(b, fund.id, '2026-10').needed, 70000);
  B.setAssigned(b, '2026-11', fund.id, 90000);
  assert.equal(B.envelopeStatus(b, fund.id, '2026-11').needed, 0);
});

test('monthView groups envelopes by group name', () => {
  const { b } = sample();
  const view = B.monthView(b, '2026-10');
  assert.deepEqual(view.groups.map((g) => g.name), ['Bills', 'Daily', 'Savings']);
});

test('spend requires an existing envelope and positive amount', () => {
  const { b } = sample();
  assert.throws(() => B.addTransaction(b, { kind: 'spend', date: '2026-10-01', amount: 100 }), /Pick an envelope/);
  assert.throws(() => B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 0 }), /greater than zero/);
  assert.throws(() => B.addTransaction(b, { kind: 'income', date: '2026-13-01', amount: 100 }), /YYYY-MM-DD/);
});

test('an envelope with transactions cannot be removed', () => {
  const { b, food } = sample();
  B.addTransaction(b, { kind: 'spend', date: '2026-10-01', amount: 100, envelopeId: food.id });
  assert.throws(() => B.removeEnvelope(b, food.id), /Move or delete this envelope's transactions/);
});

test('removing an envelope clears its assignments', () => {
  const { b, rent } = sample();
  B.setAssigned(b, '2026-10', rent.id, 5000);
  B.removeEnvelope(b, rent.id);
  assert.equal(b.assignments['2026-10'], undefined);
});

test('shiftMonth wraps across years', () => {
  assert.equal(B.shiftMonth('2026-01', -1), '2025-12');
  assert.equal(B.shiftMonth('2026-12', 1), '2027-01');
});

test('parseMoney handles common separators', () => {
  assert.equal(B.parseMoney('1234.56'), 123456);
  assert.equal(B.parseMoney('1,234.56'), 123456);
  assert.equal(B.parseMoney('1.234,56'), 123456);
  assert.equal(B.parseMoney('12,5'), 1250);
  assert.equal(B.parseMoney('1,234'), 123400);
  assert.equal(B.parseMoney('-40'), -4000);
  assert.equal(B.parseMoney('.'), NaN);
  assert.equal(B.parseMoney('abc'), NaN);
  assert.equal(B.parseMoney(''), NaN);
});

test('fromJSON rejects files that are not backups', () => {
  assert.throws(() => B.fromJSON({ foo: 1 }), /not an Envelo backup/);
  const ok = B.fromJSON({ envelopes: [], transactions: [], assignments: {} });
  assert.equal(ok.currency, 'EUR');
});

test('imports an Actual Budget CSV export', () => {
  const b = B.create();
  const csv = [
    'Account,Date,Payee,Notes,Category,Amount,Split_Amount,Cleared',
    'Checking,2026-10-01,Employer,,Income,2500.00,0,true',
    'Checking,2026-10-03,Market,"weekly, big shop",Groceries,-82.40,0,true',
    'Checking,2026-10-04,Landlord,,Bills: Rent,-900,0,true',
    'Checking,2026-10-05,Transfer : Savings,,,-200,0,true',
    'Checking,2026-10-06,Shop refund,,Groceries,10.00,0,true',
  ].join('\n');
  const r = B.importTransactionsCsv(b, csv);
  assert.equal(r.imported, 4);
  assert.equal(r.income, 1);
  assert.equal(r.skipped, 1);
  assert.equal(r.envelopesCreated, 2);
  const rent = b.envelopes.find((e) => e.name === 'Rent');
  assert.equal(rent.group, 'Bills');
  assert.equal(B.readyToAssign(b, '2026-10'), 250000);
  const groc = b.envelopes.find((e) => e.name === 'Groceries');
  assert.equal(B.envelopeStatus(b, groc.id, '2026-10').activity, -7240);
  assert.equal(b.transactions.find((t) => t.payee === 'Market').note, 'weekly, big shop');

  const again = B.importTransactionsCsv(b, csv);
  assert.equal(again.imported, 0);
  assert.equal(again.duplicates, 4);
});

test('CSV import supports Inflow/Outflow columns and DD/MM/YYYY dates', () => {
  const b = B.create();
  const csv = 'Date,Payee,Category Group,Category,Outflow,Inflow\n13/10/2026,Cafe,Fun,Coffee,3.50,\n';
  const r = B.importTransactionsCsv(b, csv);
  assert.equal(r.imported, 1);
  assert.equal(b.transactions[0].date, '2026-10-13');
  assert.equal(b.transactions[0].amount, -350);
  assert.equal(b.envelopes[0].group, 'Fun');
});

test('CSV import rejects files without the needed columns', () => {
  assert.throws(() => B.importTransactionsCsv(B.create(), 'foo,bar\n1,2'), /Date and Amount/);
});

function withTarget(target) {
  const b = B.create();
  const env = B.addEnvelope(b, { name: 'T', group: 'G' });
  B.setTarget(b, env.id, target);
  return { b, id: env.id, st: (m) => B.envelopeStatus(b, env.id, m) };
}

test('monthly target asks for the amount every month, until its end', () => {
  const { b, id, st } = withTarget({ type: 'monthly', amount: 5000, until: '2026-11' });
  assert.equal(st('2026-10').needed, 5000);
  B.setAssigned(b, '2026-10', id, 2000);
  assert.equal(st('2026-10').needed, 3000);
  assert.equal(st('2026-10').underfunded, true);
  B.setAssigned(b, '2026-10', id, 5000);
  assert.equal(st('2026-10').needed, 0);
  assert.equal(st('2026-11').needed, 5000);
  assert.equal(st('2026-12').needed, 0);
});

test('weekly target counts the weekday in the month', () => {
  // October 2026 has 4 Mondays, November 2026 has 5.
  const { st } = withTarget({ type: 'weekly', amount: 2000, weekday: 1 });
  assert.equal(B.weekdaysInMonth('2026-10', 1), 4);
  assert.equal(st('2026-10').needed, 8000);
  assert.equal(B.weekdaysInMonth('2026-11', 1), 5);
  assert.equal(st('2026-11').needed, 10000);
});

test('refill target tops up to the amount, ignoring this month\'s spending', () => {
  const { b, id, st } = withTarget({ type: 'refill', amount: 40000 });
  B.setAssigned(b, '2026-10', id, 40000);
  B.addTransaction(b, { kind: 'spend', date: '2026-10-10', amount: 30000, envelopeId: id });
  assert.equal(st('2026-10').needed, 0);
  // November starts with 100 left, so it needs 300 to refill.
  assert.equal(st('2026-11').needed, 30000);
});

test('balance target needs whatever is missing', () => {
  const { b, id, st } = withTarget({ type: 'balance', amount: 200000 });
  B.setAssigned(b, '2026-10', id, 50000);
  assert.equal(st('2026-10').needed, 150000);
  assert.ok(Math.abs(st('2026-10').progress - 0.25) < 1e-9);
});

test('by-date target spreads the amount and asks more after a missed month', () => {
  const { b, id, st } = withTarget({ type: 'byDate', amount: 120000, date: '2027-03' });
  // Oct..Mar = 6 months
  assert.equal(st('2026-10').needed, 20000);
  B.setAssigned(b, '2026-10', id, 20000);
  // Skip November entirely.
  assert.equal(st('2026-11').needed, 20000);
  // December: 100000 missing over 4 months = 25000
  assert.equal(st('2026-12').needed, 25000);
  // After the date, everything missing is due at once.
  assert.equal(st('2027-05').needed, 100000);
});

test('repeating bill restarts after it is paid', () => {
  const { b, id, st } = withTarget({ type: 'repeating', amount: 48000, every: 12, next: '2027-03' });
  assert.equal(st('2026-10').needed, 8000); // 480 over 6 months
  assert.equal(st('2026-10').due, '2027-03');
  for (const m of ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03']) {
    B.setAssigned(b, m, id, 8000);
  }
  B.addTransaction(b, { kind: 'spend', date: '2027-03-15', amount: 48000, envelopeId: id });
  assert.equal(st('2027-04').due, '2028-03');
  assert.equal(st('2027-04').needed, 4000); // 480 over 12 months
});

test('fund all targets assigns what is needed while money lasts', () => {
  const b = B.create();
  const a = B.addEnvelope(b, { name: 'A', target: { type: 'monthly', amount: 30000 } });
  const c = B.addEnvelope(b, { name: 'C', target: { type: 'monthly', amount: 50000 } });
  B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 60000 });
  assert.equal(B.monthView(b, '2026-10').underfunded, 80000);
  assert.equal(B.fundAllTargets(b, '2026-10'), 60000);
  assert.equal(B.assignedIn(b, '2026-10', a.id), 30000);
  assert.equal(B.assignedIn(b, '2026-10', c.id), 30000);
  assert.equal(B.readyToAssign(b, '2026-10'), 0);
});

test('targets validate their fields', () => {
  const b = B.create();
  const e = B.addEnvelope(b, { name: 'X' });
  assert.throws(() => B.setTarget(b, e.id, { type: 'byDate', amount: 100 }), /month/);
  assert.throws(() => B.setTarget(b, e.id, { type: 'monthly', amount: 0 }), /greater than zero/);
  assert.throws(() => B.setTarget(b, e.id, { type: 'repeating', amount: 100, every: 0, next: '2027-01' }), /1 to 120/);
  B.setTarget(b, e.id, null);
  assert.equal(B.envelopeStatus(b, e.id, '2026-10').needed, null);
});

test('accounts: starting balance is income, transfers do not touch the budget', () => {
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking', balance: 100000, date: '2026-10-01' });
  const sav = B.addAccount(b, { name: 'Savings', balance: 0 });
  assert.equal(B.readyToAssign(b, '2026-10'), 100000);
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-02', amount: 30000, accountId: chk.id, toAccountId: sav.id });
  assert.equal(B.accountBalance(b, chk.id), 70000);
  assert.equal(B.accountBalance(b, sav.id), 30000);
  assert.equal(B.readyToAssign(b, '2026-10'), 100000);
  // Deleting one leg removes both.
  const leg = b.transactions.find((t) => t.transferId && t.accountId === sav.id);
  B.removeTransaction(b, leg.id);
  assert.equal(b.transactions.filter((t) => t.transferId).length, 0);
});

test('reconcile adds an adjustment for the difference and marks transactions', () => {
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking', balance: 50000, date: '2026-10-01' });
  const env = B.addEnvelope(b, { name: 'Food' });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 2000, envelopeId: env.id, accountId: chk.id });
  assert.equal(B.reconcileAccount(b, chk.id, 47500, '2026-10-10'), -500);
  assert.equal(B.accountBalance(b, chk.id), 47500);
  assert.equal(b.accounts[0].reconciledBalance, 47500);
  assert.ok(b.transactions.filter((t) => t.accountId === chk.id).every((t) => t.reconciled));
  assert.equal(B.reconcileAccount(b, chk.id, 47500, '2026-10-11'), 0);
});

test('old budgets get a Main account holding their transactions', () => {
  const old = { envelopes: [], transactions: [{ id: 't', date: '2026-10-01', amount: 100, envelopeId: null }], assignments: {} };
  const b = B.fromJSON(old);
  assert.equal(b.accounts.length, 1);
  assert.equal(b.accounts[0].name, 'Main account');
  assert.equal(b.transactions[0].accountId, b.accounts[0].id);
});

test('envelopes can be renamed, regrouped and deleted with their transactions moved', () => {
  const b = B.create();
  const a = B.addEnvelope(b, { name: 'Food' });
  const c = B.addEnvelope(b, { name: 'Groceries' });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 2000, envelopeId: a.id });
  B.updateEnvelope(b, a.id, { name: 'Eating out', group: 'Fun' });
  assert.equal(a.name, 'Eating out');
  assert.equal(a.group, 'Fun');
  assert.throws(() => B.deleteEnvelope(b, a.id, null), /Pick an envelope/);
  B.deleteEnvelope(b, a.id, c.id);
  assert.equal(b.envelopes.length, 1);
  assert.equal(b.transactions[0].envelopeId, c.id);
});

test('transactions can be edited, including changing their type', () => {
  const b = B.create();
  const env = B.addEnvelope(b, { name: 'Food' });
  const t = B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 2000, envelopeId: env.id, payee: 'Shop' });
  B.updateTransaction(b, t.id, { kind: 'spend', date: '2026-10-06', amount: 2500, envelopeId: env.id, payee: 'Market' });
  assert.equal(b.transactions.length, 1);
  assert.equal(b.transactions[0].id, t.id);
  assert.equal(b.transactions[0].amount, -2500);
  assert.equal(b.transactions[0].payee, 'Market');
  B.updateTransaction(b, t.id, { kind: 'income', date: '2026-10-06', amount: 2500 });
  assert.equal(B.transactionKind(b.transactions[0]), 'income');
});

test('recurring transactions are created when due, and month ends are clamped', () => {
  const b = B.create();
  const env = B.addEnvelope(b, { name: 'Rent' });
  B.addRecurring(b, { kind: 'spend', amount: 90000, payee: 'Landlord', envelopeId: env.id, freq: 'monthly', every: 1, next: '2026-01-31' });
  assert.equal(B.applyRecurring(b, '2026-03-15'), 2);
  assert.deepEqual(b.transactions.map((t) => t.date), ['2026-01-31', '2026-02-28']);
  assert.equal(b.recurring[0].next, '2026-03-31');
  assert.equal(B.applyRecurring(b, '2026-03-15'), 0);
  B.addRecurring(b, { kind: 'income', amount: 5000, freq: 'weekly', every: 2, next: '2026-03-02' });
  // Rent on the 31st, plus pay every 2 weeks on the 2nd, 16th and 30th.
  assert.equal(B.applyRecurring(b, '2026-03-31'), 4);
});

test('report sums spending per envelope and income per month', () => {
  const b = B.create();
  const food = B.addEnvelope(b, { name: 'Food' });
  B.addTransaction(b, { kind: 'income', date: '2026-09-01', amount: 100000 });
  B.addTransaction(b, { kind: 'spend', date: '2026-09-10', amount: 3000, envelopeId: food.id });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-10', amount: 5000, envelopeId: food.id });
  const r = B.report(b, '2026-10', 3);
  assert.deepEqual(r.months, ['2026-08', '2026-09', '2026-10']);
  assert.deepEqual(r.income, [0, 100000, 0]);
  assert.deepEqual(r.spending, [0, 3000, 5000]);
  assert.equal(r.rows[0].name, 'Food');
  assert.equal(r.rows[0].total, 8000);
});

test('off-budget accounts keep a balance but never touch the budget', () => {
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking', balance: 100000, date: '2026-10-01' });
  const loan = B.addAccount(b, { name: 'Mortgage', balance: -20000000, date: '2026-10-01', offBudget: true });
  const inv = B.addAccount(b, { name: 'Investments', balance: 500000, date: '2026-10-01', offBudget: true });
  const env = B.addEnvelope(b, { name: 'Mortgage' });
  // Starting balances of off-budget accounts are not income.
  assert.equal(B.readyToAssign(b, '2026-10'), 100000);
  // Spending inside an off-budget account needs no envelope and changes nothing.
  B.addTransaction(b, { kind: 'spend', date: '2026-10-02', amount: 1000, accountId: inv.id });
  assert.equal(B.readyToAssign(b, '2026-10'), 100000);
  assert.equal(B.accountBalance(b, inv.id), 499000);
  // Paying the mortgage from Checking is spending and needs an envelope.
  assert.throws(() => B.addTransaction(b, { kind: 'transfer', date: '2026-10-03', amount: 50000, accountId: chk.id, toAccountId: loan.id }), /pick an envelope/);
  B.setAssigned(b, '2026-10', env.id, 50000);
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-03', amount: 50000, accountId: chk.id, toAccountId: loan.id, envelopeId: env.id });
  assert.equal(B.envelopeStatus(b, env.id, '2026-10').available, 0);
  assert.equal(B.accountBalance(b, loan.id), -19950000);
  assert.equal(B.readyToAssign(b, '2026-10'), 50000);
  // Money coming into the budget from an off-budget account is income.
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-04', amount: 20000, accountId: inv.id, toAccountId: chk.id });
  assert.equal(B.readyToAssign(b, '2026-10'), 70000);
  // Reports leave off-budget activity out, and a starting balance is money
  // you already had, not income.
  const r = B.report(b, '2026-10', 1);
  assert.deepEqual(r.income, [20000]);
  assert.deepEqual(r.spending, [50000]);
  // Reconciling an off-budget account does not touch Ready to Assign.
  B.reconcileAccount(b, inv.id, 480000, '2026-10-05');
  assert.equal(B.readyToAssign(b, '2026-10'), 70000);
});

test('hidden envelopes and groups stay in totals but not in Fund all targets', () => {
  const b = B.create();
  const a = B.addEnvelope(b, { name: 'Old', group: 'Archive', target: { type: 'monthly', amount: 1000 } });
  const c = B.addEnvelope(b, { name: 'Food', group: 'Daily', target: { type: 'monthly', amount: 2000 } });
  B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 10000 });
  B.setAssigned(b, '2026-10', a.id, 500);
  B.updateEnvelope(b, a.id, { name: 'Old', group: 'Archive', hidden: true });
  assert.equal(B.envelopeStatus(b, a.id, '2026-10').hidden, true);
  assert.equal(B.monthView(b, '2026-10').underfunded, 2000);
  B.fundAllTargets(b, '2026-10');
  assert.equal(B.assignedIn(b, '2026-10', a.id), 500);
  assert.equal(B.assignedIn(b, '2026-10', c.id), 2000);
  assert.equal(B.readyToAssign(b, '2026-10'), 7500);
  B.setGroupHidden(b, 'Daily', true);
  assert.equal(B.envelopeStatus(b, c.id, '2026-10').hidden, true);
  assert.deepEqual(B.fromJSON(JSON.parse(JSON.stringify(b))).hiddenGroups, ['Daily']);
  B.setGroupHidden(b, 'Daily', false);
  assert.equal(B.envelopeStatus(b, c.id, '2026-10').hidden, false);
});

test('account register lists transactions oldest first with a running balance', () => {
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking', balance: 10000, date: '2026-10-01' });
  const env = B.addEnvelope(b, { name: 'Food' });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 2500, envelopeId: env.id, accountId: chk.id });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-03', amount: 1000, envelopeId: env.id, accountId: chk.id });
  const reg = B.accountRegister(b, chk.id);
  assert.deepEqual(reg.map((r) => r.t.date), ['2026-10-01', '2026-10-03', '2026-10-05']);
  assert.deepEqual(reg.map((r) => r.balance), [10000, 9000, 6500]);
});

test('net worth series splits on and off budget at each month end', () => {
  const b = B.create();
  B.addAccount(b, { name: 'Checking', balance: 100000, date: '2026-09-15' });
  const loan = B.addAccount(b, { name: 'Loan', balance: -500000, date: '2026-10-02', offBudget: true });
  B.addTransaction(b, { kind: 'income', date: '2026-10-20', amount: 5000, accountId: loan.id });
  const s = B.netWorthSeries(b, ['2026-09', '2026-10']);
  assert.deepEqual(s.map((x) => [x.onBudget, x.offBudget, x.total]), [[100000, 0, 100000], [100000, -495000, -395000]]);
});

test('group spending folds small groups into Other', () => {
  const b = B.create();
  const names = ['A', 'B', 'C'];
  names.forEach((g, i) => {
    const e = B.addEnvelope(b, { name: `E${g}`, group: g });
    B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 1000 * (i + 1), envelopeId: e.id });
  });
  const r = B.groupSpending(b, ['2026-10'], 2);
  assert.deepEqual(r.map((x) => [x.name, x.values[0]]), [['C', 3000], ['B', 2000], ['Other', 1000]]);
});

test('month forecast projects spending pace and flags envelopes at risk', () => {
  const b = B.create();
  const food = B.addEnvelope(b, { name: 'Food' });
  const fun = B.addEnvelope(b, { name: 'Fun' });
  B.setAssigned(b, '2026-10', food.id, 30000);
  B.setAssigned(b, '2026-10', fun.id, 30000);
  B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 15000, envelopeId: food.id });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 2000, envelopeId: fun.id });
  // Day 10 of 31: Food has spent 150, on pace for 465, with 150 left -> short 165.
  const f = B.monthForecast(b, '2026-10', '2026-10-10');
  assert.equal(f.spent, 17000);
  assert.equal(f.atRisk.length, 1);
  assert.equal(f.atRisk[0].name, 'Food');
  assert.equal(f.atRisk[0].short, 16500);
  assert.equal(B.monthForecast(b, '2026-09', '2026-10-10'), null);
});

test('target forecasts estimate when savings targets are reached', () => {
  const b = B.create();
  const fund = B.addEnvelope(b, { name: 'Emergency', target: { type: 'byDate', amount: 120000, date: '2027-03' } });
  for (const m of ['2026-08', '2026-09', '2026-10']) B.setAssigned(b, m, fund.id, 10000);
  const [f] = B.targetForecasts(b, '2026-10');
  assert.equal(f.rate, 10000);
  assert.equal(f.remaining, 90000);
  assert.equal(f.eta, '2027-07');
  assert.equal(f.onTrack, false);
});

test('a brand-new budget has every list the app reads', () => {
  const b = B.create();
  for (const key of ['accounts', 'envelopes', 'transactions', 'recurring', 'hiddenGroups']) assert.ok(Array.isArray(b[key]), key);
  assert.deepEqual(B.monthView(b, '2026-10').groups, []);
});

test('goals track accounts, envelopes or net worth', () => {
  const b = B.create();
  const checking = B.addAccount(b, { name: 'Checking', balance: 100000, date: '2026-08-01' });
  const savings = B.addAccount(b, { name: 'Savings', balance: 200000, date: '2026-08-01', offBudget: true });
  const fund = B.addEnvelope(b, { name: 'Emergency', group: 'Savings' });
  B.setAssigned(b, '2026-08', fund.id, 30000);
  B.setAssigned(b, '2026-09', fund.id, 30000);
  B.setAssigned(b, '2026-10', fund.id, 30000);
  const g1 = B.addGoal(b, { name: 'Cushion', amount: 400000, source: 'accounts', ids: [savings.id] });
  const g2 = B.addGoal(b, { name: 'Emergency', amount: 180000, source: 'envelopes', ids: [fund.id], by: '2027-01' });
  const g3 = B.addGoal(b, { name: 'Worth', amount: 600000, source: 'networth' });
  const s1 = B.goalStatus(b, g1, '2026-10');
  assert.equal(s1.value, 200000);
  assert.equal(s1.milestone, 50);
  const s2 = B.goalStatus(b, g2, '2026-10');
  assert.equal(s2.value, 90000);
  assert.equal(s2.rate, 30000);
  assert.equal(s2.eta, '2027-01');
  assert.equal(s2.neededPerMonth, 30000);
  assert.equal(s2.onTrack, true);
  assert.equal(s2.milestones.find((m) => m.percent === 25).month, '2026-09');
  assert.equal(B.goalStatus(b, g3, '2026-10').value, 300000);
  assert.ok(checking);
});

test('goals are validated and survive a reload', () => {
  const b = B.create();
  assert.throws(() => B.addGoal(b, { name: '', amount: 100, source: 'networth' }), /name/);
  assert.throws(() => B.addGoal(b, { name: 'X', amount: 100, source: 'accounts', ids: [] }), /account/);
  B.addGoal(b, { name: 'House', amount: 5000000, source: 'networth', by: '2030-01' });
  const copy = B.fromJSON(JSON.parse(JSON.stringify(b)));
  assert.equal(copy.goals.length, 1);
  assert.equal(copy.goals[0].by, '2030-01');
});

test('groups get distinct colours, neighbours never match, and choices are kept', () => {
  const b = B.create();
  for (let i = 0; i < 20; i++) B.addEnvelope(b, { name: `E${i}`, group: `G${i}` });
  assert.equal(B.ensureGroupColors(b), true);
  const names = B.groupNames(b);
  const colors = names.map((n) => b.groupColors[n]);
  assert.equal(new Set(colors.slice(0, 16)).size, 16);
  for (let i = 1; i < colors.length; i++) assert.notEqual(colors[i], colors[i - 1]);
  B.setGroupColor(b, 'G3', 7);
  assert.equal(B.ensureGroupColors(b), false);
  assert.equal(b.groupColors.G3, 7);
  assert.throws(() => B.setGroupColor(b, 'G3', 16), /colour/);
  const copy = B.fromJSON(JSON.parse(JSON.stringify(b)));
  assert.equal(copy.groupColors.G3, 7);
});

test('split transactions spread one purchase over envelopes and delete together', () => {
  const { b, rent, food } = sample();
  B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 100000 });
  const first = B.addSplit(b, { date: '2026-10-05', payee: 'Hipermercado', lines: [{ envelopeId: food.id, amount: 3000 }, { envelopeId: rent.id, amount: 1500 }] });
  assert.equal(B.envelopeStatus(b, food.id, '2026-10').activity, -3000);
  assert.equal(B.envelopeStatus(b, rent.id, '2026-10').activity, -1500);
  assert.equal(B.splitLegs(b, first.id).length, 2);
  assert.throws(() => B.addSplit(b, { date: '2026-10-05', lines: [{ envelopeId: food.id, amount: 100 }] }), /two lines/);
  B.removeTransaction(b, first.id);
  assert.equal(b.transactions.length, 1);
});

test('moving money between envelopes and to Ready to Assign', () => {
  const { b, rent, food } = sample();
  B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 100000 });
  B.setAssigned(b, '2026-10', rent.id, 50000);
  B.moveMoney(b, '2026-10', rent.id, food.id, 20000);
  assert.equal(B.assignedIn(b, '2026-10', rent.id), 30000);
  assert.equal(B.assignedIn(b, '2026-10', food.id), 20000);
  B.moveMoney(b, '2026-10', null, food.id, 10000);
  assert.equal(B.readyToAssign(b, '2026-10'), 40000);
  B.moveMoney(b, '2026-10', food.id, null, 30000);
  assert.equal(B.assignedIn(b, '2026-10', food.id), 0);
  assert.throws(() => B.moveMoney(b, '2026-10', food.id, food.id, 1), /different/);
});

test('payee memory suggests the last envelope and search finds transactions', () => {
  const { b, food, rent } = sample();
  B.addTransaction(b, { kind: 'spend', date: '2026-09-01', amount: 1000, payee: 'Lidl', envelopeId: rent.id });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-01', amount: 2340, payee: 'Lidl', envelopeId: food.id, note: 'weekly shop' });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-02', amount: 500, payee: 'Galp', envelopeId: rent.id });
  assert.deepEqual(B.payees(b).slice(0, 2), ['Lidl', 'Galp']);
  assert.equal(B.payeeMemory(b, ' lidl ').envelopeId, food.id);
  assert.equal(B.payeeMemory(b, 'nobody'), null);
  assert.equal(B.searchTransactions(b, { q: 'weekly' }).length, 1);
  assert.equal(B.searchTransactions(b, { q: '23,4' }).length, 1);
  assert.equal(B.searchTransactions(b, { envelopeId: rent.id }).length, 2);
  assert.equal(B.searchTransactions(b, { from: '2026-10-01' }).length, 2);
});

test('recap and streaks describe a month, including overspending', () => {
  const { b, food, rent } = sample();
  for (const m of ['07', '08', '09', '10']) {
    B.addTransaction(b, { kind: 'income', date: `2026-${m}-01`, amount: 100000 });
    B.setAssigned(b, `2026-${m}`, food.id, 20000);
    B.setAssigned(b, `2026-${m}`, rent.id, 80000);
    B.addTransaction(b, { kind: 'spend', date: `2026-${m}-10`, amount: 26000, envelopeId: food.id, payee: 'Shop' });
  }
  const r = B.recap(b, '2026-10');
  assert.equal(r.income, 100000);
  assert.equal(r.spending, 26000);
  assert.equal(r.overspent[0].name, 'Groceries');
  assert.equal(r.overspent[0].amount, 6000);
  assert.equal(r.hints[0].name, 'Groceries');
  assert.equal(r.hints[0].suggest, 26000);
  const s = B.streaks(b, '2026-10');
  assert.equal(s.noOverspending, 0);
  assert.equal(s.saving, 4);
});

test('groups and envelopes can be reordered', () => {
  const { b, rent, food } = sample();
  const water = B.addEnvelope(b, { name: 'Water', group: 'Bills' });
  const names = () => b.envelopes.map((e) => e.name).join(',');
  assert.equal(names(), 'Rent,Groceries,Emergency,Water');
  assert.deepEqual(B.monthView(b, '2026-10').groups.map((g) => g.name), ['Bills', 'Daily', 'Savings']);
  assert.ok(B.moveGroup(b, 'Savings', -1));
  assert.deepEqual(B.monthView(b, '2026-10').groups.map((g) => g.name), ['Bills', 'Savings', 'Daily']);
  assert.equal(B.moveGroup(b, 'Bills', -1), false);
  assert.ok(B.moveEnvelope(b, water.id, -1));
  assert.deepEqual(B.monthView(b, '2026-10').groups[0].envelopes.map((e) => e.name), ['Water', 'Rent']);
  assert.equal(B.moveEnvelope(b, water.id, -1), false);
  assert.equal(B.moveEnvelope(b, food.id, 1), false);
  // Moving to another group puts it at the end of that group.
  B.updateEnvelope(b, rent.id, { name: 'Rent', group: 'Daily' });
  assert.deepEqual(B.monthView(b, '2026-10').groups.map((g) => [g.name, g.envelopes.map((e) => e.name).join('+')]),
    [['Bills', 'Water'], ['Savings', 'Emergency'], ['Daily', 'Groceries+Rent']]);
});

test('sub-envelopes live in their parent group and move with it', () => {
  const { b, rent, food, fund } = sample();
  const veg = B.addEnvelope(b, { name: 'Vegetables', group: 'Ignored', parentId: food.id });
  const meat = B.addEnvelope(b, { name: 'Meat', parentId: food.id });
  assert.equal(veg.group, 'Daily');
  assert.equal(B.envelopeStatus(b, meat.id, '2026-10').parentId, food.id);
  assert.equal(b.envelopes.map((e) => e.name).join(','), 'Rent,Groceries,Vegetables,Meat,Emergency');
  assert.throws(() => B.addEnvelope(b, { name: 'X', parentId: veg.id }), /own sub-envelopes/);
  assert.throws(() => B.updateEnvelope(b, food.id, { name: 'Groceries', group: 'Daily', parentId: rent.id }), /has sub-envelopes/);
  B.moveEnvelope(b, meat.id, -1);
  assert.equal(b.envelopes.map((e) => e.name).join(','), 'Rent,Groceries,Meat,Vegetables,Emergency');
  // The parent changes group: the family moves together.
  B.updateEnvelope(b, food.id, { name: 'Groceries', group: 'Savings' });
  assert.equal(b.envelopes.map((e) => `${e.name}:${e.group}`).join(','), 'Rent:Bills,Emergency:Savings,Groceries:Savings,Meat:Savings,Vegetables:Savings');
  // Hiding the parent hides its sub-envelopes.
  B.updateEnvelope(b, food.id, { name: 'Groceries', group: 'Savings', hidden: true });
  assert.equal(B.envelopeStatus(b, veg.id, '2026-10').hidden, true);
  // Out of the parent, then deleting the parent frees the rest.
  B.updateEnvelope(b, veg.id, { name: 'Vegetables', group: 'Bills', parentId: null });
  assert.equal(veg.parentId, undefined);
  assert.equal(veg.group, 'Bills');
  B.deleteEnvelope(b, food.id, null);
  assert.equal(meat.parentId, undefined);
  assert.ok(fund);
});

test('future transactions wait for their date and count nowhere until then', () => {
  const { b, food } = sample();
  B.addAccount(b, { name: 'Bank', balance: 0 });
  B.addRecurring(b, { kind: 'income', freq: 'once', amount: 200000, payee: 'Bonus', next: '2026-11-05' });
  B.addRecurring(b, { kind: 'spend', freq: 'once', amount: 3000, payee: 'Concert', envelopeId: food.id, next: '2026-10-20', receiptId: 'r1', receiptType: 'pdf', receiptName: 'ticket.pdf' });
  B.addRecurring(b, { kind: 'spend', freq: 'monthly', amount: 1000, payee: 'Phone', envelopeId: food.id, next: '2026-10-25' });
  assert.equal(B.applyRecurring(b, '2026-10-18'), 0);
  assert.equal(B.readyToAssign(b, '2026-11'), 0);
  const up = B.upcoming(b, '2026-10-18', '2026-11-30');
  assert.deepEqual(up.map((u) => [u.date, u.payee, u.amount]), [
    ['2026-10-20', 'Concert', -3000], ['2026-10-25', 'Phone', -1000], ['2026-11-05', 'Bonus', 200000], ['2026-11-25', 'Phone', -1000],
  ]);
  assert.equal(B.applyRecurring(b, '2026-10-21'), 1);
  const concert = b.transactions.find((t) => t.payee === 'Concert');
  assert.equal(concert.receiptType, 'pdf');
  assert.equal(concert.recurringId, undefined);
  assert.equal(b.recurring.length, 2);
  const bonus = b.recurring.find((r) => r.payee === 'Bonus');
  B.updateRecurring(b, bonus.id, { ...bonus, amount: 250000 });
  B.applyRecurring(b, '2026-11-06');
  // October went 4,000 overspent, which comes out of November.
  assert.equal(B.readyToAssign(b, "2026-11"), 246000);
  assert.equal(b.recurring.length, 1);
  // Transfers can repeat (0.4.1), but still need an account to go to.
  assert.throws(() => B.addRecurring(b, { kind: 'transfer', freq: 'monthly', amount: 1, next: '2026-12-01' }), /different account/);
});

test('transfers imported from two bank files are found and linked', () => {
  const { b, food } = sample();
  const main = B.addAccount(b, { name: 'Main', balance: 0 });
  const save = B.addAccount(b, { name: 'Savings', balance: 0 });
  const t = (accountId, date, amount, envelopeId = null) => {
    const tx = { id: `${accountId}-${date}-${amount}`, date, payee: 'x', note: '', amount, envelopeId, accountId, importKey: 'bank:k' };
    b.transactions.push(tx);
    return tx;
  };
  t(main.id, '2026-10-01', 300000);
  const out = t(main.id, '2026-10-03', -50000, food.id);
  const inn = t(save.id, '2026-10-05', 50000);
  t(save.id, '2026-10-30', 2000); // too far from anything
  assert.equal(B.readyToAssign(b, '2026-10'), 350000 + 2000);
  const pairs = B.findTransferPairs(b);
  assert.equal(pairs.length, 1);
  assert.deepEqual([pairs[0].outId, pairs[0].inId], [out.id, inn.id]);
  B.linkTransfer(b, out.id, inn.id);
  assert.equal(B.readyToAssign(b, '2026-10'), 302000);
  assert.equal(B.envelopeStatus(b, food.id, '2026-10').activity, 0);
  assert.equal(B.findTransferPairs(b).length, 0);
});

test('history imported before a starting balance is not counted twice', () => {
  const b = B.create();
  const acct = B.addAccount(b, { name: 'Bank', balance: 100000, date: '2026-10-20' });
  const rows = [
    { date: '2026-10-01', amount: 250000, payee: 'Salary' },
    { date: '2026-10-10', amount: -40000, payee: 'Shop' },
    { date: '2026-10-21', amount: -1000, payee: 'Cafe' },
  ];
  const o = B.startingBalanceOverlap(b, acct.id, rows);
  assert.equal(o.count, 2);
  assert.equal(o.overlap, 210000);
  assert.equal(o.newAmount, -110000);
  assert.equal(o.newDate, '2026-09-30');
  for (const r of rows) b.transactions.push({ id: r.payee, ...r, note: '', envelopeId: null, accountId: acct.id, importKey: `bank:${r.payee}` });
  assert.equal(B.accountBalance(b, acct.id), 309000);
  B.fixStartingBalance(b, acct.id);
  // Back to the bank's balance on the 20th, minus the coffee after it.
  assert.equal(B.accountBalance(b, acct.id), 99000);
  assert.equal(B.startingBalanceOverlap(b, acct.id), null);
});

test('all or only imported transactions of an account can be deleted at once', () => {
  const { b, food } = sample();
  const main = B.addAccount(b, { name: 'Main', balance: 10000, date: '2026-09-01' });
  const save = B.addAccount(b, { name: 'Savings', balance: 0 });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-02', amount: 500, envelopeId: food.id, accountId: main.id });
  b.transactions.push({ id: 'imp', date: '2026-10-05', payee: 'Shop', note: '', amount: -700, envelopeId: food.id, accountId: main.id, importKey: 'bank:x' });
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-06', amount: 1000, accountId: main.id, toAccountId: save.id });
  B.addSplit(b, { date: '2026-10-07', payee: 'Mixed', accountId: main.id, lines: [{ envelopeId: food.id, amount: 100 }, { envelopeId: food.id, amount: 200 }] });
  assert.equal(B.accountTransactionsToDelete(b, main.id, { only: 'imported' }).length, 1);
  assert.equal(B.deleteAccountTransactions(b, main.id, { only: 'imported' }), 1);
  assert.equal(B.accountTransactionsToDelete(b, main.id, { from: '2026-10-06' }).length, 3);
  // Everything but the starting balance; the transfer's other half goes too.
  assert.equal(B.deleteAccountTransactions(b, main.id), 5);
  assert.deepEqual(b.transactions.map((t) => t.payee), ['Starting balance']);
  assert.equal(B.deleteAccountTransactions(b, main.id, { keepStart: false }), 1);
  assert.equal(b.transactions.length, 0);
});

test('uncategorised imported spending comes off Ready to Assign at once', () => {
  const b = B.create();
  const acct = B.addAccount(b, { name: 'Bank', balance: 0 });
  const inbox = B.addEnvelope(b, { name: '📥 To categorise', group: 'Imported' });
  const food = B.addEnvelope(b, { name: 'Food', group: 'Daily' });
  B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 100000, accountId: acct.id });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-05', amount: 30000, envelopeId: inbox.id, accountId: acct.id });
  // The money is gone: 700 left, not 1000.
  assert.equal(B.readyToAssign(b, '2026-10'), 70000);
  const st = B.envelopeStatus(b, inbox.id, '2026-10');
  assert.equal(st.inbox, true);
  assert.equal(st.available, 0);
  assert.equal(st.activity, -30000);
  assert.equal(B.readyToAssign(b, '2026-11'), 70000);
  // Normal envelopes keep the usual rule: overspending comes off next month.
  B.addTransaction(b, { kind: 'spend', date: '2026-10-06', amount: 5000, envelopeId: food.id, accountId: acct.id });
  assert.equal(B.readyToAssign(b, '2026-10'), 70000);
  assert.equal(B.readyToAssign(b, '2026-11'), 65000);
});

test('payees can be listed, renamed, merged and given rules', () => {
  const { b, food, rent } = sample();
  const acct = B.addAccount(b, { name: 'Bank', balance: 0 });
  const inbox = B.addEnvelope(b, { name: '📥 To categorise', group: 'Imported' });
  const tx = (payee, amount, envelopeId, date = '2026-10-05') => B.addTransaction(b, { kind: 'spend', date, payee, amount, envelopeId, accountId: acct.id });
  tx('Pingo Doce', 1000, food.id, '2026-10-01');
  tx('pingo  doce ', 500, food.id, '2026-10-02');
  tx('COMPRA 1234 PINGO DOCE LISBOA', 700, inbox.id);
  tx('Landlord', 50000, rent.id);
  const list = B.payeeList(b);
  assert.deepEqual(list.map((p) => [p.name, p.count]), [['pingo  doce ', 2], ['COMPRA 1234 PINGO DOCE LISBOA', 1], ['Landlord', 1]].map(([n, c]) => [n.trim(), c]));
  assert.equal(list[0].envelopeId, food.id);
  // Rename (case-insensitive) and merge
  assert.equal(B.renamePayees(b, ['Pingo Doce'], 'Pingo Doce'), 1);
  assert.equal(B.renamePayees(b, ['COMPRA 1234 PINGO DOCE LISBOA', 'Pingo Doce'], 'Supermarket'), 3);
  assert.equal(B.payeeList(b).length, 2);
  // Rules
  assert.throws(() => B.savePayeeRule(b, { match: 'contains', text: 'x' }), /needs a new name/);
  const rule = B.savePayeeRule(b, { match: 'contains', text: 'pingo doce', rename: 'Pingo Doce', envelopeId: food.id });
  tx('COMPRA 9 PINGO DOCE PORTO', 300, inbox.id);
  tx('Pingo Doce', 200, rent.id);
  assert.deepEqual(B.applyPayeeRule(b, 'compra 5 PINGO DOCE x'), { payee: 'Pingo Doce', envelopeId: food.id, rule });
  assert.equal(B.payeeMemory(b, 'COMPRA 77 PINGO DOCE').envelopeId, food.id);
  assert.deepEqual(B.applyPayeeRules(b), { renamed: 1, categorised: 1 });
  // Spending already in another envelope keeps it unless asked.
  assert.equal(b.transactions.find((t) => t.amount === -200).envelopeId, rent.id);
  assert.deepEqual(B.applyPayeeRules(b, { recategorise: true }), { renamed: 0, categorised: 1 });
  B.removePayeeRule(b, rule.id);
  assert.equal(B.matchPayeeRule(b, 'Pingo Doce'), null);
  assert.deepEqual(B.fromJSON(JSON.parse(JSON.stringify(b))).payeeRules, []);
});

test('savings targets on envelopes show up as goals', () => {
  const { b, rent, food, fund } = sample();
  const trip = B.addEnvelope(b, { name: '🇩🇪 Viagem Alemanha 2026', group: 'Desejos', target: { type: 'byDate', amount: 30000, date: '2026-12' } });
  const hidden = B.addEnvelope(b, { name: 'Old', group: 'Desejos', target: { type: 'balance', amount: 1000 } });
  B.updateEnvelope(b, hidden.id, { name: 'Old', group: 'Desejos', hidden: true });
  B.setTarget(b, rent.id, { type: 'monthly', amount: 50000 });
  B.setTarget(b, food.id, { type: 'refill', amount: 20000 });
  B.addAccount(b, { name: 'Bank', balance: 0 });
  B.addTransaction(b, { kind: 'income', date: '2026-10-01', amount: 100000 });
  B.setAssigned(b, '2026-10', trip.id, 10000);
  const goals = B.envelopeGoals(b);
  assert.deepEqual(goals.map((g) => g.name), ['Emergency', '🇩🇪 Viagem Alemanha 2026']);
  const g = goals[1];
  assert.equal(g.by, '2026-12');
  const st = B.goalStatus(b, g, '2026-10');
  assert.equal(st.value, 10000);
  assert.equal(st.remaining, 20000);
  assert.equal(st.neededPerMonth, 10000);
  // Already tracked by its own goal: not shown twice.
  B.addGoal(b, { name: 'Fund', amount: 100000, source: 'envelopes', ids: [fund.id] });
  assert.deepEqual(B.envelopeGoals(b).map((x) => x.envelopeId), [trip.id]);
});

test('a goal started this month is on track when this month put aside its share', () => {
  const b = B.create();
  B.addAccount(b, { name: 'Bank', balance: 0 });
  B.addTransaction(b, { kind: 'income', date: '2026-01-01', amount: 100000 });
  const trip = B.addEnvelope(b, { name: 'Toulouse', group: 'Trips', target: { type: 'byDate', amount: 15000, date: '2027-01' } });
  // October, November, December, January: 37.50 a month.
  B.setAssigned(b, '2026-10', trip.id, 3750);
  const st = B.goalStatus(b, B.envelopeGoals(b)[0], '2026-10');
  assert.equal(st.value, 3750);
  assert.equal(st.rate, 3750);
  assert.equal(st.neededPerMonth, 3750);
  assert.equal(st.eta, '2027-01');
  assert.equal(st.onTrack, true);
  // Saving for three months already: the pace is the three-month average.
  B.setAssigned(b, '2026-08', trip.id, 1000);
  B.setAssigned(b, '2026-09', trip.id, 1000);
  assert.equal(B.goalStatus(b, B.envelopeGoals(b)[0], '2026-10').rate, Math.round(5750 / 3));
});

// ---- 0.3.1 regression tests (audit) ----

test('editing money out with no envelope keeps it money out', () => {
  const b = B.create();
  const loan = B.addAccount(b, { name: 'Car loan', offBudget: true, balance: -1000000, date: '2026-01-01' });
  const t = B.addTransaction(b, { kind: 'spend', date: '2026-02-01', amount: 500, payee: 'Interest', accountId: loan.id });
  assert.equal(t.amount, -500);
  assert.equal(B.transactionKind(t), 'spend');
  const edited = B.updateTransaction(b, t.id, { kind: B.transactionKind(t), date: '2026-02-01', amount: 600, payee: 'Interest', accountId: loan.id });
  assert.equal(edited.amount, -600);
  // On budget, too: an outflow saved without an envelope stays one.
  const chk = B.addAccount(b, { name: 'Checking' });
  const o = B.addTransaction(b, { kind: 'income', date: '2026-02-02', amount: 100, accountId: chk.id });
  o.amount = -100; // as an import or older version may have left it
  assert.equal(B.transactionKind(o), 'spend');
  const kept = B.updateTransaction(b, o.id, { kind: 'spend', date: '2026-02-02', amount: 100, accountId: chk.id, noEnvelope: true });
  assert.equal(kept.amount, -100);
  assert.equal(kept.envelopeId, null);
});

test('editing a transaction keeps its import key, attachment and transfer twin', () => {
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking' });
  const sav = B.addAccount(b, { name: 'Savings' });
  const t = B.addTransaction(b, { kind: 'income', date: '2026-03-01', amount: 1000, accountId: chk.id });
  Object.assign(t, { importKey: 'bank|abc', receiptId: 'r1', receiptType: 'pdf', reconciled: true });
  const e = B.updateTransaction(b, t.id, { kind: 'income', date: '2026-03-01', amount: 1000, payee: 'Client', accountId: chk.id });
  assert.equal(e.importKey, 'bank|abc');
  assert.equal(e.receiptId, 'r1');
  assert.equal(e.reconciled, true);
  // A changed amount is no longer what was reconciled.
  const e2 = B.updateTransaction(b, t.id, { kind: 'income', date: '2026-03-01', amount: 1200, accountId: chk.id });
  assert.equal(e2.reconciled, undefined);
  assert.equal(e2.importKey, 'bank|abc');
  const tr = B.addTransaction(b, { kind: 'transfer', date: '2026-03-02', amount: 500, accountId: chk.id, toAccountId: sav.id });
  const twin = b.transactions.find((x) => x.transferId === tr.transferId && x.id !== tr.id);
  twin.importKey = 'sav|1';
  B.updateTransaction(b, tr.id, { kind: 'transfer', date: '2026-03-02', amount: 700, accountId: chk.id, toAccountId: sav.id });
  const twin2 = b.transactions.find((x) => x.accountId === sav.id && x.transferId);
  assert.equal(twin2.id, twin.id);
  assert.equal(twin2.importKey, 'sav|1');
  assert.equal(twin2.amount, 700);
});

test('a scheduled transfer protects its target account, and broken rules never stop loading', () => {
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking' });
  const sav = B.addAccount(b, { name: 'Savings' });
  B.addRecurring(b, { kind: 'transfer', freq: 'once', amount: 100, accountId: chk.id, toAccountId: sav.id, next: '2026-05-01' });
  assert.throws(() => B.deleteAccount(b, sav.id), /recurring/i);
  // Damaged data (from an older version or a backup) is skipped and flagged.
  b.recurring[0].toAccountId = 'gone';
  const env = B.addEnvelope(b, { name: 'Rent', group: 'Bills' });
  b.recurring.push({ id: 'old', kind: 'spend', amount: 100, envelopeId: env.id, accountId: chk.id, freq: 'monthly', next: '2026-04-30' });
  assert.doesNotThrow(() => B.applyRecurring(b, '2026-06-15'));
  assert.ok(b.recurring.find((r) => r.toAccountId === 'gone').broken);
  // A rule with no `day` or `every` uses its date's day and every 1.
  const old = b.recurring.find((r) => r.id === 'old');
  assert.equal(old.next, '2026-06-30');
  assert.deepEqual(b.transactions.filter((t) => t.recurringId === 'old').map((t) => t.date), ['2026-04-30', '2026-05-30']);
  assert.deepEqual(B.validateBudget(b), []);
  assert.ok(B.validateBudget({ ...b, recurring: [{ id: 'x', amount: 1, freq: 'daily', next: '2026-01-01' }] }).length);
});

test('editing a rule on the 31st keeps the 31st', () => {
  const b = B.create();
  const env = B.addEnvelope(b, { name: 'Rent', group: 'Bills' });
  const r = B.addRecurring(b, { kind: 'spend', amount: 100, envelopeId: env.id, freq: 'monthly', every: 1, next: '2026-01-31' });
  B.applyRecurring(b, '2026-02-01');
  assert.equal(b.recurring[0].next, '2026-02-28');
  B.updateRecurring(b, r.id, { ...b.recurring[0], amount: 200 });
  B.applyRecurring(b, '2026-03-01');
  assert.equal(b.recurring[0].next, '2026-03-31');
});

test('a group named "constructor" never makes the budget unsaveable', () => {
  const b = B.create();
  B.addEnvelope(b, { name: 'A', group: 'constructor' });
  B.addEnvelope(b, { name: 'B', group: '__proto__' });
  B.ensureGroupColors(b);
  assert.deepEqual(B.validateBudget(JSON.parse(JSON.stringify(b))), []);
  assert.equal(B.groupColor(b, 'constructor'), 0);
  assert.throws(() => B.setGroupColor(b, 'constructor', 3), /Rename/);
});

test('CSV import refuses dates that do not exist', () => {
  const b = B.create();
  const csv = 'Date,Payee,Category,Amount\n2024-31-12,Shop,Food,-5\n30/02/2024,Shop,Food,-5\n2024-02-29,Shop,Food,-5\n';
  const res = B.importTransactionsCsv(b, csv);
  assert.deepEqual(b.transactions.map((t) => t.date), ['2024-02-29']);
  assert.ok(res);
  assert.deepEqual(B.validateBudget(b), []);
});

test('moving money or adding an account fails without changing anything', () => {
  const { b, rent } = sample();
  const before = JSON.stringify(b);
  assert.throws(() => B.moveMoney(b, '2026-10', rent.id, 'nope', 100));
  assert.throws(() => B.addAccount(b, { name: 'X', balance: 1.5 }));
  assert.throws(() => B.addAccount(b, { name: 'X', balance: 100, date: '2026-02-30x' }));
  assert.equal(JSON.stringify(b), before);
});

test('bank files: thousands, same-day order, and links that would orphan rows', () => {
  const C = require('../src/bank-csv.js');
  assert.equal(C.detectDecimal(['1.000', '2.500']), ',');
  assert.equal(C.detectDecimal(['1,000', '2,500']), '.');
  // Every row on one day, newest first: the running balance tells the order.
  const rows = [
    { date: '2026-05-01', amount: -500, balance: 9000 },
    { date: '2026-05-01', amount: -500, balance: 9500 },
    { date: '2026-05-01', amount: 10000, balance: 10000 },
  ];
  assert.deepEqual(C.endBalance(rows), { date: '2026-05-01', balance: 9000 });
  assert.deepEqual(C.endBalance([...rows].reverse()), { date: '2026-05-01', balance: 9000 });
  const b = B.create();
  const a1 = B.addAccount(b, { name: 'A' });
  const a2 = B.addAccount(b, { name: 'B' });
  const t = B.addTransaction(b, { kind: 'transfer', date: '2026-05-02', amount: 100, accountId: a1.id, toAccountId: a2.id });
  const other = B.addTransaction(b, { kind: 'income', date: '2026-05-02', amount: 100, accountId: a2.id });
  assert.throws(() => B.linkTransfer(b, t.id, other.id), /already/);
});

test('a payee starting with "Transfer" (Transferência, TransferWise) is imported', () => {
  const b = B.create();
  const csv = 'Date,Payee,Category,Amount\n2026-05-01,Transferência MB Way,Food,-5\n2026-05-02,Transfer : Savings,,-5\n';
  B.importTransactionsCsv(b, csv);
  assert.deepEqual(b.transactions.map((t) => t.payee), ['Transferência MB Way']);
});

test('money parsing refuses typos instead of reading a bigger amount', () => {
  assert.equal(B.parseMoney('1.234,56'), 123456);
  assert.equal(B.parseMoney('€ 12,50'), 1250);
  assert.equal(B.parseMoney('-€5'), -500);
  assert.ok(Number.isNaN(B.parseMoney('1.2345')));
  assert.ok(Number.isNaN(B.parseMoney('1,2,3')));
  assert.ok(Number.isNaN(B.parseMoney('12,345.6.7')));
});

test('goal pace counts months spent in the negative', () => {
  const b = B.create();
  const acct = B.addAccount(b, { name: 'Checking', balance: -400000, date: '2026-01-01' });
  for (const [d, amt] of [['2026-02-01', 100000], ['2026-03-01', 100000], ['2026-04-01', 200000]]) {
    B.addTransaction(b, { kind: 'income', date: d, amount: amt, accountId: acct.id });
  }
  // -4000, -3000, -2000, 0: 4000 gained over three months.
  const st = B.goalStatus(b, { amount: 500000, source: 'accounts', ids: [acct.id] }, '2026-04', 4);
  assert.equal(st.rate, 133333);
});

test('envelope insight: six months of spending, average, pace and recent rows', () => {
  const { b, food } = sample();
  // 100, 0, 200, 300, 400 in May..Sep; 50 so far on 2026-10-10
  for (const [d, a] of [['2026-05-03', 10000], ['2026-07-03', 20000], ['2026-08-03', 30000], ['2026-09-03', 40000], ['2026-10-02', 5000]]) {
    B.addTransaction(b, { kind: 'spend', date: d, amount: a, envelopeId: food.id, payee: 'Shop' });
  }
  const i = B.envelopeInsight(b, food.id, '2026-10', '2026-10-10');
  assert.deepEqual(i.history.map((h) => h.spent), [10000, 0, 20000, 30000, 40000, 5000]); // May..Oct
  assert.equal(i.average, 25000); // (100+200+300+400)/4: June had no activity
  assert.equal(i.pace, 15500);    // 50 / 10 days * 31
  assert.equal(i.recent.length, 5);
  assert.equal(i.recent[0].date, '2026-10-02');
  assert.equal(B.envelopeInsight(b, food.id, '2026-09', '2026-10-10').pace, null);
  assert.throws(() => B.envelopeInsight(b, 'nope', '2026-10', '2026-10-10'), /Unknown envelope/);
});

test('envelope insight counts refunds against spending', () => {
  const { b, food } = sample();
  B.addTransaction(b, { kind: 'spend', date: '2026-10-02', amount: 5000, envelopeId: food.id });
  const refund = B.addTransaction(b, { kind: 'spend', date: '2026-10-03', amount: 1000, envelopeId: food.id });
  refund.amount = 1000; // money back into the envelope
  assert.equal(B.envelopeInsight(b, food.id, '2026-10', '2026-10-31').history[5].spent, 4000);
});

// ---- "% of income" target ----

test('percent target asks for its share of the month\'s income, rounded to the cent', () => {
  const { b, id, st } = withTarget({ type: 'percent', percent: 23 });
  B.addTransaction(b, { kind: 'income', date: '2026-10-05', amount: 100050, payee: 'Client' });
  // 23% of 1000.50 = 230.115 -> 230.12
  assert.equal(st('2026-10').monthAmount, 23012);
  assert.equal(st('2026-10').needed, 23012);
  assert.equal(st('2026-10').underfunded, true);
  B.setAssigned(b, '2026-10', id, 10000);
  assert.equal(st('2026-10').needed, 13012);
  assert.ok(Math.abs(st('2026-10').progress - 10000 / 23012) < 1e-9);
  B.setAssigned(b, '2026-10', id, 23012);
  assert.equal(st('2026-10').needed, 0);
  assert.equal(st('2026-10').underfunded, false);
  // Another month with no income asks for nothing.
  assert.equal(st('2026-11').needed, 0);
  assert.equal(st('2026-11').monthAmount, 0);
});

test('percent target counts only real income: no starting balances, adjustments, transfers or other months', () => {
  const { b, st } = withTarget({ type: 'percent', percent: 10.5 });
  const chk = B.addAccount(b, { name: 'Checking', balance: 500000, date: '2026-10-01' });
  const sav = B.addAccount(b, { name: 'Savings', balance: 0 });
  B.addTransaction(b, { kind: 'income', date: '2026-10-03', amount: 200000, payee: 'Client', accountId: chk.id });
  B.addTransaction(b, { kind: 'income', date: '2026-09-28', amount: 900000, payee: 'Old', accountId: chk.id });
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-04', amount: 50000, accountId: chk.id, toAccountId: sav.id });
  B.reconcileAccount(b, chk.id, B.accountBalance(b, chk.id) + 7777, '2026-10-20');
  assert.equal(st('2026-10').monthAmount, 21000); // 10.5% of 2000.00
});

test('percent target feeds Fund all targets and is capped by Ready to Assign', () => {
  const b = B.create();
  const iva = B.addEnvelope(b, { name: 'IVA', group: 'Impostos', target: { type: 'percent', percent: 23 } });
  B.addTransaction(b, { kind: 'income', date: '2026-10-02', amount: 100000, payee: 'Client' });
  assert.equal(B.fundAllTargets(b, '2026-10'), 23000);
  assert.equal(B.assignedIn(b, '2026-10', iva.id), 23000);
  assert.equal(B.fundAllTargets(b, '2026-10'), 0);
});

test('percent target validates: 0 < p <= 100 with at most 2 decimals', () => {
  const b = B.create();
  const e = B.addEnvelope(b, { name: 'X' });
  for (const p of [0, -5, 100.01, 101, 12.345, NaN, 'abc', undefined]) {
    assert.throws(() => B.setTarget(b, e.id, { type: 'percent', percent: p }), /percent/i, String(p));
  }
  B.setTarget(b, e.id, { type: 'percent', percent: 100 });
  B.setTarget(b, e.id, { type: 'percent', percent: 0.01 });
  B.setTarget(b, e.id, { type: 'percent', percent: '23.5' });
  assert.deepEqual(e.target, { type: 'percent', percent: 23.5 });
});

test('validateBudget rejects a bad percent target', () => {
  const b = B.create();
  const e = B.addEnvelope(b, { name: 'X', target: { type: 'percent', percent: 23 } });
  assert.deepEqual(B.validateBudget(JSON.parse(JSON.stringify(b))), []);
  for (const p of [0, 150, 1.234, 'x', null]) {
    const copy = JSON.parse(JSON.stringify(b));
    copy.envelopes.find((x) => x.id === e.id).target = { type: 'percent', percent: p };
    assert.ok(B.validateBudget(copy).length, `percent ${p}`);
  }
});

test('targetText describes every target type, percent included', () => {
  const money = (c) => `€${(c / 100).toFixed(2)}`;
  assert.equal(B.targetText({ type: 'percent', percent: 23 }, { monthAmount: 23000, money }), '23% of income (€230.00 this month)');
  assert.equal(B.targetText({ type: 'percent', percent: 12.5 }, { money }), '12.5% of income');
  assert.equal(B.targetText({ type: 'monthly', amount: 5000 }, { money }), '€50.00 every month');
});

test("envelopeInsight carries the percent target status", () => {
  const { b, id } = withTarget({ type: "percent", percent: 23 });
  B.addTransaction(b, { kind: "income", date: "2026-10-05", amount: 100000, payee: "Client" });
  B.setAssigned(b, "2026-10", id, 5000);
  const s = B.envelopeInsight(b, id, "2026-10", "2026-10-10").status;
  assert.equal(s.monthAmount, 23000);
  assert.equal(s.needed, 18000);
  assert.equal(s.underfunded, true);
  assert.equal(s.target.type, "percent");
});

test('percent target: no transfers count as income, even from an off-budget account', () => {
  const { b, st } = withTarget({ type: 'percent', percent: 10 });
  const chk = B.addAccount(b, { name: 'Checking', balance: 0 });
  const loan = B.addAccount(b, { name: 'Loan', balance: 0, offBudget: true });
  B.addTransaction(b, { kind: 'income', date: '2026-10-03', amount: 100000, payee: 'Client', accountId: chk.id });
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-04', amount: 500000, accountId: loan.id, toAccountId: chk.id });
  assert.equal(st('2026-10').monthAmount, 10000);
});

test('percent target parsing: strings need d+(.dd)?, non-numbers are refused, 0.00 is not a percent', () => {
  const b = B.create();
  const e = B.addEnvelope(b, { name: 'X' });
  for (const p of ['0.00', '0', ' 5', '5 ', '1e1', '12.345', '-1', '.5', '5.', true, [], {}, null, 0.004, 0.001]) {
    assert.throws(() => B.setTarget(b, e.id, { type: 'percent', percent: p }), /percent/i, JSON.stringify(p));
  }
  B.setTarget(b, e.id, { type: 'percent', percent: '0.01' });
  assert.equal(e.target.percent, 0.01);
});

test('validateBudget rejects string percents and values below 0.01', () => {
  const b = B.create();
  const e = B.addEnvelope(b, { name: 'X', target: { type: 'percent', percent: 23 } });
  for (const p of ['23', 0.001, 0.004]) {
    const copy = JSON.parse(JSON.stringify(b));
    copy.envelopes.find((x) => x.id === e.id).target = { type: 'percent', percent: p };
    assert.ok(B.validateBudget(copy).length, JSON.stringify(p));
  }
});

test('docId links a transaction to a finance document and is validated', () => {
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking' });
  const t = B.addTransaction(b, { kind: 'income', date: '2026-03-01', amount: 123000, payee: 'Cliente Exemplo Lda', accountId: chk.id });
  assert.deepEqual(B.validateBudget(b), []);
  // Document ids look like "moloni:FT 26/284": colons, slashes and spaces are fine.
  for (const ok of ['moloni:FT 26/284', 'shopify:payout-77', 'a'.repeat(120)]) {
    t.docId = ok;
    assert.deepEqual(B.validateBudget(b), [], ok);
  }
  // Too long, wrong type, or characters that do not belong in an id.
  for (const bad of ['a'.repeat(121), '', 42, {}, ['x'], '<img src=x>', 'a"b', 'line\nbreak']) {
    t.docId = bad;
    assert.ok(B.validateBudget(b).some((p) => /docId/.test(p)), JSON.stringify(bad));
  }
  delete t.docId;
  assert.deepEqual(B.validateBudget(JSON.parse(JSON.stringify(b))), []);
  // The link survives editing the transaction.
  t.docId = 'moloni:FT 26/284';
  const e = B.updateTransaction(b, t.id, { kind: 'income', date: '2026-03-02', amount: 123000, payee: 'Cliente Exemplo Lda', accountId: chk.id });
  assert.equal(e.docId, 'moloni:FT 26/284');
  assert.deepEqual(B.validateBudget(JSON.parse(JSON.stringify(b))), []);
});

test('DOC_ID_RE is exported for the client to check ids before linking', () => {
  assert.ok(B.DOC_ID_RE.test('moloni:FT 26/284'));
  for (const bad of ['', 'x'.repeat(121), 'a<b>', 'a"b']) assert.equal(B.DOC_ID_RE.test(bad), false, bad);
});

// ---- 0.4.0 final review ----
test('linking two rows as a transfer drops their invoice links', () => {
  const { b, food } = sample();
  const main = B.addAccount(b, { name: 'Main', balance: 0 });
  const save = B.addAccount(b, { name: 'Savings', balance: 0 });
  const out = B.addTransaction(b, { kind: 'spend', date: '2026-10-03', amount: 50000, envelopeId: food.id, accountId: main.id });
  const inn = B.addTransaction(b, { kind: 'income', date: '2026-10-04', amount: 50000, accountId: save.id });
  out.docId = 'moloni:FC 26/101';
  inn.docId = 'moloni:FT 26/101';
  B.linkTransfer(b, out.id, inn.id);
  assert.equal(out.transferId, inn.transferId);
  assert.equal('docId' in out, false);
  assert.equal('docId' in inn, false);
  assert.deepEqual(B.validateBudget(b), []);
});

test('split lines and transfer legs never inherit an invoice link', () => {
  const { b, rent, food } = sample();
  const chk = B.addAccount(b, { name: 'Checking', balance: 0 });
  const sav = B.addAccount(b, { name: 'Savings', balance: 0 });
  // Editing a linked transaction into a split: the app keeps its history with keepHistory.
  const t = B.addTransaction(b, { kind: 'spend', date: '2026-03-01', amount: 12300, envelopeId: food.id, accountId: chk.id, payee: 'Fornecedor' });
  Object.assign(t, { docId: 'moloni:FC 26/101', importKey: 'bank:k1' });
  const oldCopy = { ...t };
  B.removeTransaction(b, t.id);
  const main = B.addSplit(b, { date: '2026-03-01', payee: 'Fornecedor', accountId: chk.id, keepId: t.id,
    lines: [{ envelopeId: food.id, amount: 10000 }, { envelopeId: rent.id, amount: 2300 }] });
  B.keepHistory(oldCopy, main);
  assert.equal(main.id, t.id);
  assert.equal(main.importKey, 'bank:k1'); // the rest of its history is kept
  const legs = B.splitLegs(b, main.id);
  assert.equal(legs.length, 2);
  for (const leg of legs) assert.equal('docId' in leg, false);
  // Editing a linked transaction into a transfer leaves no link on either leg.
  const u = B.addTransaction(b, { kind: 'income', date: '2026-03-02', amount: 5000, accountId: chk.id });
  u.docId = 'moloni:FT 26/102';
  const e = B.updateTransaction(b, u.id, { kind: 'transfer', date: '2026-03-02', amount: 5000, accountId: chk.id, toAccountId: sav.id });
  for (const leg of b.transactions.filter((x) => x.transferId === e.transferId)) assert.equal('docId' in leg, false);
  // A plain edit still keeps the link.
  const v = B.addTransaction(b, { kind: 'income', date: '2026-03-03', amount: 7000, accountId: chk.id });
  v.docId = 'moloni:FT 26/103';
  assert.equal(B.updateTransaction(b, v.id, { kind: 'income', date: '2026-03-04', amount: 7000, accountId: chk.id }).docId, 'moloni:FT 26/103');
});

// ---- 0.4.1 fixes: transactions (TX) ----

// What the edit drawer sends back when a transaction is opened and saved with
// nothing changed (app.js editTransaction + the #tx-form submit handler): a
// transfer is edited from its sending side, a refund opens as money in with
// its envelope, a split comes back as its lines.
function saveUnchanged(b, id) {
  const t = b.transactions.find((x) => x.id === id);
  const main = t.transferId && t.amount > 0 ? b.transactions.find((x) => x.transferId === t.transferId && x.amount < 0) || t : t;
  const legs = main.splitId ? B.splitLegs(b, main.id) : [main];
  const kind = B.transactionKind(main);
  const from = main.accountId;
  const to = main.toAccountId || null;
  const needsEnvelope = kind === 'spend' || kind === 'refund'
    ? B.isOnBudget(b, from)
    : kind === 'transfer' && !!to && B.transferNeedsEnvelope(b, from, to);
  const lines = legs.length > 1 ? legs.map((l) => ({ envelopeId: l.envelopeId, amount: B.parseMoney(B.toInput(-l.amount)) })) : null;
  const fields = {
    kind, date: main.date, payee: main.payee, note: main.note,
    amount: B.parseMoney(B.toInput(Math.abs(legs.reduce((s, l) => s + l.amount, 0)))),
    envelopeId: needsEnvelope && !lines ? main.envelopeId || '' : null,
    noEnvelope: !main.transferId && !main.envelopeId && main.amount < 0,
    accountId: main.accountId, toAccountId: kind === 'transfer' ? main.toAccountId : null,
  };
  return B.updateTransaction(b, main.id, lines ? { ...fields, lines } : fields);
}
// Everything an unchanged save must leave alone: balances, Ready to Assign,
// every envelope, and each row's money and history.
function moneyPicture(b) {
  const out = {};
  for (const a of b.accounts) out[`acct ${a.name}`] = B.accountBalance(b, a.id);
  const months = [...new Set(b.transactions.map((t) => t.date.slice(0, 7)))].sort();
  months.push(B.shiftMonth(months[months.length - 1], 1));
  for (const m of months) {
    out[`RTA ${m}`] = B.readyToAssign(b, m);
    for (const e of b.envelopes) out[`${e.name} ${m}`] = B.envelopeStatus(b, e.id, m).available;
  }
  for (const t of b.transactions) {
    out[`tx ${t.id}`] = [t.date, t.payee, t.note, t.amount, t.envelopeId, t.accountId, t.toAccountId || '', t.splitId || '',
      t.importKey || '', t.reconciled || '', t.createdBy || '', t.contribution || '', t.receiptId || '', t.docId || ''].join('|');
  }
  return out;
}

function everyKind() {
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking', balance: 300000, date: '2026-10-01' });
  const sav = B.addAccount(b, { name: 'Savings', balance: 100000, date: '2026-10-01' });
  const loan = B.addAccount(b, { name: 'Car loan', balance: -1500000, date: '2026-10-01', offBudget: true });
  const shop = B.addEnvelope(b, { name: 'Shopping', group: 'Everyday' });
  const food = B.addEnvelope(b, { name: 'Food', group: 'Everyday' });
  const car = B.addEnvelope(b, { name: 'Car', group: 'Bills' });
  B.setAssigned(b, '2026-10', shop.id, 10000);
  B.setAssigned(b, '2026-10', food.id, 20000);
  const add = (f) => B.addTransaction(b, { accountId: chk.id, date: '2026-10-05', payee: 'Shop', ...f });
  add({ kind: 'spend', amount: 6000, envelopeId: shop.id });
  add({ kind: 'income', amount: 250000, payee: 'Employer' });
  // A refund, as the bank import, the Actual import and a shared member's "add money" store it.
  b.transactions.push({ id: 'refund-1', date: '2026-10-06', payee: 'Shop refund', note: '', amount: 2500, envelopeId: shop.id, accountId: chk.id, importKey: 'bank:2026-10-06|2500|shop refund', reconciled: true });
  b.transactions.push({ id: 'gift-1', date: '2026-10-07', payee: 'From partner', note: '', amount: 4000, envelopeId: food.id, accountId: chk.id, createdBy: 'partner@example.com', contribution: true });
  add({ kind: 'transfer', amount: 30000, toAccountId: sav.id });
  add({ kind: 'transfer', amount: 28500, toAccountId: loan.id, envelopeId: car.id, payee: 'Car loan payment' });
  B.addTransaction(b, { kind: 'transfer', date: '2026-10-08', amount: 50000, accountId: loan.id, toAccountId: chk.id });
  B.addTransaction(b, { kind: 'spend', date: '2026-10-09', amount: 4100, payee: 'Interest', accountId: loan.id });
  B.addTransaction(b, { kind: 'income', date: '2026-10-09', amount: 1000, payee: 'Cashback', accountId: loan.id });
  // An off-budget → budget transfer that Actual categorised on the budget side.
  b.transactions.push(
    { id: 'act-out', date: '2026-10-10', payee: 'Drawdown', note: '', amount: -500000, envelopeId: null, accountId: loan.id, transferId: 'actual:a:b', toAccountId: chk.id, importKey: 'actual:a' },
    { id: 'act-in', date: '2026-10-10', payee: 'Drawdown', note: '', amount: 500000, envelopeId: car.id, accountId: chk.id, transferId: 'actual:a:b', toAccountId: loan.id, importKey: 'actual:b' },
  );
  B.reconcileAccount(b, sav.id, 99000, '2026-10-11'); // a negative adjustment with no envelope
  const split = B.addSplit(b, { date: '2026-10-12', payee: 'PINGO DOCE', accountId: chk.id, lines: [{ envelopeId: food.id, amount: 5000 }, { envelopeId: shop.id, amount: 3000 }, { envelopeId: food.id, amount: 1000 }] });
  split.importKey = 'bank:2026-10-12|-9000|pingo doce';
  for (const l of B.splitLegs(b, split.id)) l.reconciled = true;
  return { b, chk, sav, loan, shop, food, car };
}

test('an unchanged edit of a refund keeps it money in with its envelope', () => {
  const { b, chk, shop } = everyKind();
  const before = B.envelopeStatus(b, shop.id, '2026-10').available;
  const balance = B.accountBalance(b, chk.id);
  const r = b.transactions.find((t) => t.id === 'refund-1');
  assert.equal(B.transactionKind(r), 'refund');
  const e = saveUnchanged(b, 'refund-1');
  assert.equal(e.id, 'refund-1');
  assert.equal(e.amount, 2500);
  assert.equal(e.envelopeId, shop.id);
  assert.equal(e.importKey, 'bank:2026-10-06|2500|shop refund');
  assert.equal(e.reconciled, true);
  assert.equal(B.envelopeStatus(b, shop.id, '2026-10').available, before);
  assert.equal(B.accountBalance(b, chk.id), balance);
  // A refund can be changed like anything else, and needs its envelope.
  assert.equal(B.updateTransaction(b, 'refund-1', { kind: 'refund', date: '2026-10-06', amount: 3000, envelopeId: shop.id, accountId: chk.id }).amount, 3000);
  assert.throws(() => B.updateTransaction(b, 'refund-1', { kind: 'refund', date: '2026-10-06', amount: 3000, envelopeId: '', accountId: chk.id }), /envelope/);
  assert.equal(B.updateTransaction(b, 'refund-1', { kind: 'spend', date: '2026-10-06', amount: 3000, envelopeId: shop.id, accountId: chk.id }).amount, -3000);
  assert.deepEqual(B.validateBudget(b), []);
});

test('an unchanged edit of any kind of transaction, from any of its rows, changes nothing', () => {
  const { b } = everyKind();
  const json = JSON.stringify(b);
  const before = moneyPicture(b);
  for (const t of b.transactions) {
    const copy = B.fromJSON(JSON.parse(json), { trusted: true });
    saveUnchanged(copy, t.id);
    assert.deepEqual(moneyPicture(copy), before, `${t.payee} ${t.amount}`);
    assert.deepEqual(B.validateBudget(copy), []);
  }
});

test('a split edited from any line keeps its bank import key: the same file imports nothing again', () => {
  const C = require('../src/bank-csv.js');
  const b = B.create();
  const acct = B.addAccount(b, { name: 'Checking', balance: 0 });
  const food = B.addEnvelope(b, { name: 'Groceries', group: 'Everyday' });
  const home = B.addEnvelope(b, { name: 'Household', group: 'Everyday' });
  const file = 'Date;Description;Amount\n03-10-2026;PINGO DOCE LISBOA;-80,00\n';
  const importFile = () => {
    const { transactions } = C.toTransactions(C.analyze(file));
    const fresh = C.markDuplicates(transactions, b.transactions.filter((t) => t.accountId === acct.id)).filter((t) => !t.duplicate);
    for (const t of fresh) B.addTransaction(b, { kind: 'spend', date: t.date, payee: t.payee, amount: -t.amount, envelopeId: food.id, accountId: acct.id }).importKey = `bank:${C.dupKey(t)}`;
    return fresh.length;
  };
  assert.equal(importFile(), 1);
  const row = b.transactions.find((t) => t.importKey);
  row.reconciled = true;
  row.createdBy = 'partner@example.com';
  const edit = (id, lines) => B.updateTransaction(b, id, { kind: 'spend', date: '2026-10-03', payee: 'PINGO DOCE LISBOA', amount: 8000, accountId: acct.id, lines });
  edit(row.id, [{ envelopeId: food.id, amount: 5000 }, { envelopeId: home.id, amount: 3000 }]);
  assert.equal(importFile(), 0);
  // Fixed later from its second line (as from the Household envelope's list).
  const second = b.transactions.find((t) => t.envelopeId === home.id);
  edit(second.id, [{ envelopeId: food.id, amount: 4500 }, { envelopeId: home.id, amount: 3500 }]);
  const legs = B.splitLegs(b, second.id);
  assert.equal(legs.length, 2);
  assert.equal(legs.filter((l) => l.importKey).length, 1);
  assert.ok(legs.some((l) => l.id === row.id), 'the first line keeps its id');
  assert.ok(legs.some((l) => l.id === second.id), 'the second line keeps its id');
  assert.ok(legs.some((l) => l.createdBy === 'partner@example.com'));
  assert.equal(importFile(), 0);
  assert.equal(B.accountBalance(b, acct.id), -8000);
  // Removing the line that held the key, or making it one transaction again, keeps it too.
  const keyed = legs.find((l) => l.importKey);
  const rest = legs.filter((l) => l !== keyed).map((l) => ({ envelopeId: l.envelopeId, amount: -l.amount }));
  const restSum = rest.reduce((s, l) => s + l.amount, 0);
  edit(legs.find((l) => l !== keyed).id, [...rest, { envelopeId: food.id, amount: 8000 - restSum - 100 }, { envelopeId: home.id, amount: 100 }]);
  assert.equal(importFile(), 0);
  const now = B.splitLegs(b, legs.find((l) => l !== keyed).id);
  assert.equal(now.length, 3);
  const one = B.updateTransaction(b, now[1].id, { kind: 'spend', date: '2026-10-03', payee: 'PINGO DOCE LISBOA', amount: 8000, envelopeId: food.id, accountId: acct.id });
  assert.equal(one.splitId, undefined);
  assert.equal(b.transactions.length, 1);
  assert.equal(importFile(), 0);
  assert.deepEqual(B.validateBudget(b), []);
});

test('transactions CSV: identical rows on one day all import, and the same file again adds none', () => {
  const b = B.create();
  B.addAccount(b, { name: 'Checking' });
  const csv = [
    'Account,Date,Payee,Notes,Category,Amount',
    'Checking,2026-10-01,Employer,,Income,1000.00',
    'Checking,2026-10-03,Cafe Central,,Food,-2.50',
    'Checking,2026-10-03,Cafe Central,,Food,-2.50',
    'Checking,2026-10-03,Parking,,Car,-1.20',
    'Checking,2026-10-03,Parking,,Car,-1.20',
    'Checking,2026-10-03,Parking,,Car,-1.20',
  ].join('\n');
  const r = B.importTransactionsCsv(b, csv);
  assert.equal(r.imported, 6);
  assert.equal(r.duplicates, 0);
  assert.equal(b.transactions.reduce((s, t) => s + t.amount, 0), 100000 - 250 * 2 - 120 * 3);
  const again = B.importTransactionsCsv(b, csv);
  assert.equal(again.imported, 0);
  assert.equal(again.duplicates, 6);
  // A file with one more of them adds just that one.
  const more = B.importTransactionsCsv(b, `${csv}\nChecking,2026-10-03,Parking,,Car,-1.20`);
  assert.equal(more.imported, 1);
  assert.equal(more.duplicates, 6);
});

test('transactions CSV: rows in an off-budget account get no envelope; without an Account column they go to a budget account', () => {
  const b = B.create();
  B.addAccount(b, { name: 'Checking', balance: 300000, date: '2026-10-01' });
  const line = B.addAccount(b, { name: 'Credit line', balance: 0, offBudget: true });
  const r = B.importTransactionsCsv(b, 'Account,Date,Payee,Category,Amount\nCredit line,2026-10-05,Hardware store,Home,-400.00\nCredit line,2026-10-06,Bank,,-3.00\n');
  assert.equal(r.imported, 2);
  for (const t of b.transactions.filter((x) => x.accountId === line.id)) assert.equal(t.envelopeId, null);
  assert.equal(b.envelopes.length, 0, 'no envelope is created for off-budget rows');
  assert.equal(B.readyToAssign(b, '2026-11'), 300000);

  const c = B.create();
  B.addAccount(c, { name: 'Car loan', balance: -1500000, date: '2026-10-01', offBudget: true });
  const chk = B.addAccount(c, { name: 'Checking', balance: 300000, date: '2026-10-01' });
  B.importTransactionsCsv(c, 'Date,Payee,Category,Amount\n2026-10-02,Employer,Income,2000.00\n2026-10-05,Grocer,Food,-150.00\n');
  assert.equal(c.transactions.find((t) => t.payee === 'Employer').accountId, chk.id);
  assert.equal(c.transactions.find((t) => t.payee === 'Grocer').accountId, chk.id);
  const food = c.envelopes.find((e) => e.name === 'Food');
  assert.equal(B.readyToAssign(c, '2026-10') + B.envelopeStatus(c, food.id, '2026-10').available, B.accountBalance(c, chk.id));
  assert.deepEqual(B.validateBudget(c), []);
});

test('an unchanged edit of an Actual off-budget → budget transfer keeps its envelope', () => {
  const { b, car, chk, sav, loan } = everyKind();
  const carBefore = B.envelopeStatus(b, car.id, '2026-10').available;
  const rta = B.readyToAssign(b, '2026-10');
  saveUnchanged(b, 'act-in');
  assert.equal(b.transactions.find((t) => t.id === 'act-in').envelopeId, car.id);
  assert.equal(B.envelopeStatus(b, car.id, '2026-10').available, carBefore);
  assert.equal(B.readyToAssign(b, '2026-10'), rta);
  // A changed amount keeps it too: the form never showed it.
  B.updateTransaction(b, 'act-out', { kind: 'transfer', date: '2026-10-10', amount: 400000, accountId: loan.id, toAccountId: chk.id });
  assert.equal(b.transactions.find((t) => t.id === 'act-in').envelopeId, car.id);
  assert.equal(B.envelopeStatus(b, car.id, '2026-10').available, carBefore - 100000);
  // Turned into a transfer between two budget accounts, it has none.
  B.updateTransaction(b, 'act-out', { kind: 'transfer', date: '2026-10-10', amount: 400000, accountId: sav.id, toAccountId: chk.id });
  assert.equal(b.transactions.find((t) => t.accountId === chk.id && t.date === '2026-10-10').envelopeId, null);
  assert.deepEqual(B.validateBudget(b), []);
});

test('formatMoney output is unchanged and builds one formatter per currency', () => {
  const Real = Intl.NumberFormat;
  const amounts = [0, 1, -1, 99, 100, -2500, 123456, -987654321, 1e12, -0];
  const currencies = ['EUR', 'USD', 'GBP', 'JPY', 'CHF'];
  const expected = [];
  for (const c of currencies) for (const a of amounts) expected.push(new Real(undefined, { style: 'currency', currency: c }).format(a / 100));
  let made = 0;
  Intl.NumberFormat = function NumberFormat(...args) { made++; return new Real(...args); };
  try {
    let got = [];
    for (let i = 0; i < 3; i++) {
      got = [];
      for (const c of currencies) for (const a of amounts) got.push(B.formatMoney(a, c));
    }
    assert.deepEqual(got, expected);
    assert.equal(B.formatMoney(1234), new Real(undefined, { style: 'currency', currency: 'EUR' }).format(12.34));
    assert.ok(made <= currencies.length, `${made} formatters for ${currencies.length} currencies`);
  } finally {
    Intl.NumberFormat = Real;
  }
  assert.throws(() => B.formatMoney(100, 'not a currency'), RangeError);
});

test('a monthly transfer rule makes both halves of each transfer', () => {
  const b = B.create();
  const chk = B.addAccount(b, { name: 'Checking', balance: 300000, date: '2026-05-01' });
  const van = B.addAccount(b, { name: 'Van loan', balance: -1000000, date: '2026-05-01', offBudget: true });
  const bills = B.addEnvelope(b, { name: 'Van', group: 'Bills' });
  const rule = B.addRecurring(b, { kind: 'transfer', freq: 'monthly', every: 1, amount: 28500, payee: 'Van loan payment', envelopeId: bills.id, accountId: chk.id, toAccountId: van.id, next: '2026-06-26' });
  assert.equal(rule.toAccountId, van.id);
  assert.equal(rule.freq, 'monthly');
  const coming = B.upcoming(b, '2026-06-01', '2026-08-31');
  assert.deepEqual(coming.map((u) => [u.date, u.kind, u.amount, u.accountId, u.toAccountId]), [
    ['2026-06-26', 'transfer', -28500, chk.id, van.id],
    ['2026-07-26', 'transfer', -28500, chk.id, van.id],
    ['2026-08-26', 'transfer', -28500, chk.id, van.id],
  ]);
  assert.equal(B.applyRecurring(b, '2026-08-30'), 3);
  const legs = b.transactions.filter((t) => t.transferId);
  assert.equal(legs.length, 6);
  assert.deepEqual(legs.filter((t) => t.accountId === chk.id).map((t) => [t.date, t.amount, t.envelopeId]),
    [['2026-06-26', -28500, bills.id], ['2026-07-26', -28500, bills.id], ['2026-08-26', -28500, bills.id]]);
  assert.equal(B.accountBalance(b, van.id), -1000000 + 3 * 28500);
  assert.equal(b.recurring[0].next, '2026-09-26');
  assert.throws(() => B.deleteAccount(b, van.id));
  assert.deepEqual(B.validateBudget(b), []);
  // Editing it keeps it a repeating transfer.
  B.updateRecurring(b, rule.id, { ...b.recurring[0], amount: 30000 });
  assert.equal(b.recurring[0].toAccountId, van.id);
  assert.equal(b.recurring[0].amount, 30000);
});

test('a refund can become income for Ready to Assign and back, keeping its history', () => {
  const { b, chk, shop } = everyKind();
  const history = { importKey: 'bank:salary', reconciled: true, receiptId: 'r-1', receiptType: 'pdf', receiptName: 'payslip.pdf', docId: 'moloni:FT 26/284', createdBy: 'partner@example.com' };
  b.transactions.push({ id: 'salary', date: '2026-10-13', payee: 'Salary', note: '', amount: 200000, envelopeId: shop.id, accountId: chk.id, ...history });
  const rta = B.readyToAssign(b, '2026-10');
  const shopBefore = B.envelopeStatus(b, shop.id, '2026-10').available;
  const fields = { date: '2026-10-13', payee: 'Salary', amount: 200000, accountId: chk.id };
  const income = B.updateTransaction(b, 'salary', { ...fields, kind: 'income', envelopeId: '' });
  assert.equal(income.amount, 200000);
  assert.equal(income.envelopeId, null);
  for (const [k, v] of Object.entries(history)) assert.equal(income[k], v, k);
  assert.equal(B.readyToAssign(b, '2026-10'), rta + 200000);
  assert.equal(B.envelopeStatus(b, shop.id, '2026-10').available, shopBefore - 200000);
  const refund = B.updateTransaction(b, 'salary', { ...fields, kind: 'refund', envelopeId: shop.id });
  assert.equal(refund.amount, 200000);
  assert.equal(refund.envelopeId, shop.id);
  for (const [k, v] of Object.entries(history)) assert.equal(refund[k], v, k);
  assert.equal(B.readyToAssign(b, '2026-10'), rta);
  assert.deepEqual(B.validateBudget(b), []);
});

// ---- 0.4.1 month figures from one ledger index (C4, I13) ----
// test/fixtures/budget-0.4.0.js is `git show 83ebcf6:src/budget.js`, frozen:
// every month figure must stay exactly what 0.4.0 worked out.
const Old = require('./fixtures/budget-0.4.0.js');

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

// A random budget built the way the app builds one (ported from the audit's
// money/fuzz.js), with the 0.4.0 functions so the budgets never change.
// `corrupt` adds data the model allows but never makes itself.
function randomBudget(seed, { corrupt = false } = {}) {
  const O = Old;
  const r = rng(seed);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const int = (a, c) => a + Math.floor(r() * (c - a + 1));
  // A few months with gaps, across a year end.
  const start = O.shiftMonth('2024-10', int(0, 9));
  const months = [...new Set(Array.from({ length: int(2, 6) }, () => O.shiftMonth(start, int(0, 16))))].sort();
  const day = (list = months) => `${pick(list)}-${String(int(1, 28)).padStart(2, '0')}`;
  const later = () => O.shiftMonth(months[months.length - 1], int(1, 8));
  const amt = () => pick([1, 99, 100, 1250, 5000, 12345, 99999, 250000]);
  const b = O.create();
  const ops = {
    addEnvelope() {
      const target = r() < 0.4 ? null : pick([
        { type: 'monthly', amount: amt() }, { type: 'monthly', amount: amt(), until: pick(months) },
        { type: 'weekly', amount: amt(), weekday: int(0, 6) },
        { type: 'refill', amount: amt() }, { type: 'balance', amount: amt() },
        { type: 'byDate', amount: amt(), date: pick(months) }, { type: 'repeating', amount: amt(), every: int(1, 12), next: pick(months) },
        { type: 'percent', percent: pick([1, 10, 12.5, 33.33, 100]) },
      ]);
      const parent = r() < 0.2 ? b.envelopes.find((e) => !e.parentId) : null;
      O.addEnvelope(b, { name: `Envelope ${int(1, 99)}`, group: `Group ${int(1, 4)}`, target, parentId: parent ? parent.id : undefined });
    },
    addAccount() {
      // Negative starting balances are credit cards and loans.
      O.addAccount(b, { name: `Account ${int(1, 9)}`, balance: r() < 0.7 ? int(-50000, 500000) : 0, date: day(), offBudget: r() < 0.25 });
    },
    addTx() {
      const kind = pick(['income', 'spend', 'spend', 'transfer']);
      O.addTransaction(b, { kind, date: r() < 0.1 ? day([later()]) : day(), payee: `Payee ${int(1, 9)}`, amount: amt(),
        envelopeId: pick(b.envelopes)?.id, accountId: pick(b.accounts)?.id, toAccountId: pick(b.accounts)?.id });
    },
    editTx() {
      // Like app.js: a transfer is edited from its sending side.
      const t0 = pick(b.transactions); if (!t0) return;
      const t = t0.transferId && t0.amount > 0 ? b.transactions.find((x) => x.transferId === t0.transferId && x.amount < 0) || t0 : t0;
      const kind = r() < 0.5 ? O.transactionKind(t) : pick(['income', 'spend', 'transfer']);
      const fields = { kind, date: r() < 0.5 ? t.date : day(), payee: t.payee, note: '', amount: r() < 0.5 ? Math.abs(t.amount) : amt(),
        envelopeId: r() < 0.5 ? t.envelopeId : pick(b.envelopes)?.id, noEnvelope: !t.transferId && !t.envelopeId && t.amount < 0,
        accountId: r() < 0.7 ? t.accountId : pick(b.accounts).id, toAccountId: kind === 'transfer' ? (t.toAccountId || pick(b.accounts).id) : null };
      const oldCopy = { ...t };
      if (t.splitId) {
        O.removeTransaction(b, t.id);
        const main = O.addTransaction(b, fields); main.id = t.id; O.keepHistory(oldCopy, main);
      } else O.updateTransaction(b, t.id, fields);
    },
    removeTx() { const t = pick(b.transactions); if (t) O.removeTransaction(b, t.id); },
    addSplit() {
      const a = pick(b.accounts.filter((x) => !x.offBudget)); if (!a || !b.envelopes.length) return;
      O.addSplit(b, { date: day(), payee: 'Split shop', accountId: a.id, lines: [{ envelopeId: pick(b.envelopes).id, amount: amt() }, { envelopeId: pick(b.envelopes).id, amount: amt() }] });
    },
    assign() { const e = pick(b.envelopes); if (e) O.setAssigned(b, r() < 0.1 ? O.shiftMonth(months[0], -int(1, 3)) : pick(months), e.id, int(-30000, 300000)); },
    assign2() { const e = pick(b.envelopes); if (e) O.setAssigned(b, pick(months), e.id, int(0, 300000)); },
    move() { O.moveMoney(b, pick(months), r() < 0.3 ? null : pick(b.envelopes)?.id || null, r() < 0.3 ? null : pick(b.envelopes)?.id || null, amt()); },
    fundAll() { O.fundAllTargets(b, pick(months)); },
    coverAll() {
      const m = pick(months);
      const over = O.monthView(b, m).groups.flatMap((g) => g.envelopes).filter((e) => e.available < 0 && !e.inbox);
      for (const e of over) O.setAssigned(b, m, e.id, e.assigned - e.available);
    },
    deleteEnvelope() {
      const e = pick(b.envelopes); if (!e) return;
      const other = pick(b.envelopes.filter((x) => x.id !== e.id));
      O.deleteEnvelope(b, e.id, other ? other.id : null);
    },
    updateEnvelope() {
      const e = pick(b.envelopes); if (!e) return;
      O.updateEnvelope(b, e.id, { name: r() < 0.1 ? 'To categorise' : e.name, group: `Group ${int(1, 4)}`, carryOverspending: r() < 0.3, hidden: r() < 0.2 });
    },
    reconcile() { const a = pick(b.accounts); if (a) O.reconcileAccount(b, a.id, int(-10000, 900000), day()); },
    recurring() {
      const a = pick(b.accounts); if (!a) return;
      O.addRecurring(b, { kind: pick(['spend', 'income']), amount: amt(), payee: 'Rent co', envelopeId: pick(b.envelopes)?.id, accountId: a.id,
        freq: pick(['weekly', 'monthly', 'yearly', 'once']), every: int(1, 3), next: day() });
    },
    applyRecurring() { O.applyRecurring(b, day()); },
    link() { const p = O.findTransferPairs(b)[0]; if (p) O.linkTransfer(b, p.outId, p.inId); },
    fixStart() { const a = pick(b.accounts); if (a) O.fixStartingBalance(b, a.id); },
    bulkDelete() { const a = pick(b.accounts); if (a) O.deleteAccountTransactions(b, a.id, { from: day(), keepStart: r() < 0.5 }); },
    deleteAccount() { const a = pick(b.accounts); if (a) O.deleteAccount(b, a.id); },
    hideGroup() { const g = pick(O.groupNames(b)); if (g) O.setGroupHidden(b, g, r() < 0.5); },
    goal() {
      const source = pick(['accounts', 'envelopes', 'networth']);
      const ids = source === 'accounts' ? b.accounts.filter(() => r() < 0.5).map((a) => a.id)
        : source === 'envelopes' ? b.envelopes.filter(() => r() < 0.5).map((e) => e.id) : [];
      O.addGoal(b, { name: `Goal ${int(1, 9)}`, amount: amt() * int(1, 20), by: r() < 0.5 ? O.shiftMonth(pick(months), int(-2, 12)) : null, source, ids });
    },
    csv() {
      // 0.4.0 gives off-budget CSV rows an envelope (MONEY-4): leave that out.
      if (!b.accounts[0] || b.accounts[0].offBudget) return;
      const rows = ['Date,Payee,Category,Amount'];
      for (let i = 0; i < 3; i++) rows.push(`${day()},Shop ${int(1, 3)},${pick(['Food', 'Income', 'Rent', ''])},${pick(['-12.50', '1.234,56', '300', '-0.99'])}`);
      O.importTransactionsCsv(b, rows.join('\n'));
    },
  };
  const names = Object.keys(ops);
  for (let i = 0; i < 3; i++) { ops.addAccount(); ops.addEnvelope(); }
  const steps = int(10, 90);
  for (let step = 0; step < steps; step++) {
    const name = pick(names);
    const before = JSON.stringify(b);
    try { ops[name](); } catch {
      // The app restores its snapshot when a change throws.
      const restored = JSON.parse(before);
      for (const k of Object.keys(b)) delete b[k];
      Object.assign(b, restored);
    }
  }
  // A tidy budgeter covers overspending and assigns all of Ready to Assign
  // every month, so the streaks run long.
  const keep = b.envelopes.find((x) => !O.isInbox(x));
  if (keep && r() < 0.35) {
    for (const m of monthsToCheck(b, months)) {
      for (const x of O.monthView(b, m).groups.flatMap((g) => g.envelopes)) {
        if (x.available < 0 && !x.inbox) O.setAssigned(b, m, x.id, x.assigned - x.available);
      }
      const left = O.readyToAssign(b, m);
      if (left) O.setAssigned(b, m, keep.id, O.assignedIn(b, m, keep.id) + left);
    }
  }
  if (corrupt) {
    const e = () => pick(b.envelopes);
    const kinds = ['dangling', 'duplicate', 'oddMonth', 'fraction', 'inboxFlag', 'legacyGoal', 'emptyRow'];
    for (let i = int(1, 3); i > 0; i--) {
      const kind = pick(kinds);
      if (kind === 'dangling' && b.envelopes.length > 1) b.envelopes.splice(int(0, b.envelopes.length - 1), 1);
      if (kind === 'duplicate' && e()) { const d = e(); b.envelopes.push({ ...d, name: `${d.name} copy`, carryOverspending: !d.carryOverspending }); }
      if (kind === 'oddMonth' && e()) b.assignments[`${pick(months).slice(0, 4)}-${pick(['00', '13', '99'])}`] = { [e().id]: int(-5000, 50000) };
      if (kind === 'fraction' && b.transactions.length) pick(b.transactions).amount += pick([0.5, 0.25, -0.1]);
      if (kind === 'fraction' && e()) { const m = pick(months); b.assignments[m] = { ...b.assignments[m], [e().id]: 1000.5 }; }
      if (kind === 'inboxFlag' && e()) e().inbox = true;
      if (kind === 'legacyGoal' && e()) { const x = e(); delete x.target; x.goal = amt(); }
      if (kind === 'emptyRow') b.assignments[later()] = {};
    }
  }
  return { b, months };
}

// The months to look at: every month from before the first to after the
// last one with data (empty months and future-dated rows included).
function monthsToCheck(b, months) {
  const seen = [...months];
  for (const t of b.transactions) seen.push(t.date.slice(0, 7));
  for (const m of Object.keys(b.assignments)) if (/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) seen.push(m);
  seen.sort();
  const out = [];
  for (let m = Old.shiftMonth(seen[0], -2); m <= Old.shiftMonth(seen[seen.length - 1], 2); m = Old.shiftMonth(m, 1)) out.push(m);
  return out;
}

// Same result, or the same error, from 0.4.0 and from now.
function same(label, f) {
  let want; let got; let wantErr = null; let gotErr = null;
  try { want = f(Old); } catch (e) { wantErr = e; }
  try { got = f(B); } catch (e) { gotErr = e; }
  if (wantErr || gotErr) {
    assert.equal(gotErr && gotErr.message, wantErr && wantErr.message, `${label}: error`);
    return;
  }
  assert.deepStrictEqual(got, want, label);
}

test('month figures equal 0.4.0 on 520 random budgets: views, Ready to Assign, statuses, goals, recap, streaks', () => {
  for (let seed = 1; seed <= 520; seed++) {
    const { b, months } = randomBudget(seed, { corrupt: seed % 3 === 0 });
    const qs = monthsToCheck(b, months);
    if (seed % 7 === 0) qs.push(`${qs[1].slice(0, 4)}-13`, `${qs[1].slice(0, 4)}-00`);
    const ids = [...new Set(b.envelopes.map((e) => e.id)), 'no-such-envelope'];
    const goals = () => [...(b.goals || []), ...Old.envelopeGoals(b)];
    qs.forEach((q, i) => {
      const at = `seed ${seed} month ${q}`;
      same(`${at} monthView`, (X) => X.monthView(b, q));
      same(`${at} readyToAssign`, (X) => X.readyToAssign(b, q));
      for (const id of ids) same(`${at} envelopeStatus ${id}`, (X) => X.envelopeStatus(b, id, q));
      same(`${at} targetForecasts`, (X) => X.targetForecasts(b, q));
      same(`${at} monthForecast`, (X) => X.monthForecast(b, q, `${q}-${String(1 + (seed % 28)).padStart(2, '0')}`));
      for (const g of goals()) {
        same(`${at} goalValue ${g.name}`, (X) => X.goalValue(b, g, q));
        same(`${at} goalStatus(2) ${g.name}`, (X) => X.goalStatus(b, g, q, 2));
      }
      // goalStatuses (new in 0.4.1) is goalStatus for each goal.
      same(`${at} goalStatuses(2)`, (X) => (X === Old ? goals().map((g) => Old.goalStatus(b, g, q, 2)) : X.goalStatuses(b, goals(), q, 2)));
      if (i % 3 !== seed % 3 && i !== qs.length - 3) return;
      same(`${at} streaks`, (X) => X.streaks(b, q));
      // Hints differ on purpose since 0.4.2 (none for 0.00 or below the target): the rest is equal.
      same(`${at} recap`, (X) => { const r = X.recap(b, q); return { ...r, hints: [] }; });
      assert.ok(B.recap(b, q).hints.every((h) => Old.recap(b, q).hints.some((o) => o.id === h.id && o.suggest === h.suggest)), `${at} hints`);
      for (const g of goals()) same(`${at} goalStatus ${g.name}`, (X) => X.goalStatus(b, g, q));
      same(`${at} goalStatuses`, (X) => (X === Old ? goals().map((g) => Old.goalStatus(b, g, q)) : X.goalStatuses(b, goals(), q)));
      if (b.envelopes.length) same(`${at} envelopeInsight`, (X) => X.envelopeInsight(b, b.envelopes[seed % b.envelopes.length].id, q, `${q}-15`));
      same(`${at} fundAllTargets`, (X) => {
        const c = JSON.parse(JSON.stringify(b));
        const total = X.fundAllTargets(c, q);
        return { total, assignments: c.assignments };
      });
    });
  }
});

// On-budget money is all somewhere: Ready to Assign plus what the envelopes
// hold, at the end of every month. A transfer between two budget accounts
// whose other half is dated after the month is money in transit.
test('Ready to Assign plus every envelope equals the on-budget balance, every month of 300 random budgets', () => {
  for (let seed = 1001; seed <= 1300; seed++) {
    const { b, months } = randomBudget(seed);
    for (const q of monthsToCheck(b, months)) {
      const end = B.monthEnd(q);
      let inTransit = 0;
      for (const t of b.transactions) {
        if (!t.transferId || t.date > end || t.envelopeId || !B.isOnBudget(b, t.accountId)) continue;
        const twin = b.transactions.find((x) => x.transferId === t.transferId && x.id !== t.id);
        if (twin && B.isOnBudget(b, twin.accountId) && twin.date > end) inTransit += t.amount;
      }
      const view = B.monthView(b, q);
      const held = view.groups.flatMap((g) => g.envelopes).reduce((s, e) => s + e.available, 0);
      assert.equal(view.readyToAssign + held, B.netWorthSeries(b, [q])[0].onBudget - inTransit, `seed ${seed} month ${q}`);
    }
  }
});

// A disciplined budget like the audit's perf data: three budget accounts, a
// loan, transfers and splits; every month is assigned in full and nothing is
// ever overspent, so all three streaks run the whole history (the worst case).
function disciplinedBudget({ years, envelopes: nEnv, transactions: nTx, seed }) {
  const O = Old;
  const r = rng(seed);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const int = (a, c) => a + Math.floor(r() * (c - a + 1));
  const b = O.create();
  const months = [];
  for (let i = years * 12 - 1; i >= 0; i--) months.push(O.shiftMonth('2026-11', -i));
  const day = (m) => `${m}-${String(int(1, 28)).padStart(2, '0')}`;
  const on = [1, 2, 3].map((i) => O.addAccount(b, { name: `Account ${i}`, balance: int(50000, 500000), date: `${months[0]}-01` }));
  const loan = O.addAccount(b, { name: 'Loan', balance: -int(2000000, 9000000), date: `${months[0]}-01`, offBudget: true });
  const envs = Array.from({ length: nEnv }, (_, i) => O.addEnvelope(b, { name: `Envelope ${i + 1}`, group: `Group ${(i % 6) + 1}`,
    target: i % 5 === 0 ? { type: 'monthly', amount: int(2000, 60000) } : i % 5 === 1 ? { type: 'balance', amount: int(100000, 900000) } : null }));
  const perMonth = Math.floor(nTx / months.length) - 3;
  for (const m of months) {
    let spent = 0;
    for (let made = 0; made < perMonth;) {
      const k = made % 20;
      if (k === 5) {
        const lines = [{ envelopeId: pick(envs).id, amount: int(500, 8000) }, { envelopeId: pick(envs).id, amount: int(500, 8000) }];
        O.addSplit(b, { date: day(m), payee: 'Shop', accountId: pick(on).id, lines });
        spent += lines[0].amount + lines[1].amount;
        made += 2;
      } else if (k === 7) {
        O.addTransaction(b, { kind: 'transfer', date: day(m), amount: int(5000, 90000), accountId: on[0].id, toAccountId: on[1].id });
        made += 2;
      } else if (k === 9) {
        O.addTransaction(b, { kind: 'transfer', date: day(m), amount: 50000, accountId: on[0].id, toAccountId: loan.id, envelopeId: envs[1].id });
        spent += 50000;
        made += 2;
      } else {
        const amount = int(150, 25000);
        O.addTransaction(b, { kind: 'spend', date: day(m), payee: `Payee ${int(1, 300)}`, amount, envelopeId: pick(envs).id, accountId: pick(on).id });
        spent += amount;
        made++;
      }
    }
    for (let i = 0; i < 3; i++) O.addTransaction(b, { kind: 'income', date: `${m}-${String(1 + i * 9).padStart(2, '0')}`, payee: 'Employer', amount: Math.round((spent * 1.15 + 100000) / 3), accountId: on[i].id });
  }
  const spendBy = new Map();
  const incomeBy = new Map();
  for (const t of b.transactions) {
    const m = t.date.slice(0, 7);
    if (t.envelopeId) {
      if (!spendBy.has(m)) spendBy.set(m, new Map());
      spendBy.get(m).set(t.envelopeId, (spendBy.get(m).get(t.envelopeId) || 0) - t.amount);
    } else if (O.countsAsIncome(b, t)) incomeBy.set(m, (incomeBy.get(m) || 0) + t.amount);
  }
  for (const m of months) {
    let total = 0;
    for (const e of envs) {
      const a = (spendBy.get(m)?.get(e.id) || 0) + (e.target && e.target.type === 'monthly' ? 1000 : 0);
      if (a) { O.setAssigned(b, m, e.id, a); total += a; }
    }
    O.setAssigned(b, m, envs[2].id, O.assignedIn(b, m, envs[2].id) + (incomeBy.get(m) || 0) - total);
  }
  return b;
}

// Fastest of three runs, so a busy machine does not fail the test.
function fastest(fn) {
  let best = Infinity;
  let out;
  for (let i = 0; i < 3; i++) {
    const t0 = process.hrtime.bigint();
    out = fn();
    best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
  }
  return { ms: best, out };
}

test('streaks on a disciplined year equal 0.4.0 and run the whole history', () => {
  const b = disciplinedBudget({ years: 1, envelopes: 25, transactions: 1200, seed: 5 });
  assert.deepEqual(B.streaks(b, '2026-11'), { noOverspending: 12, allAssigned: 12, saving: 12 });
  for (const m of ['2026-11', '2026-12', '2026-06', '2025-12', '2025-11', '2025-10']) {
    same(`streaks ${m}`, (X) => X.streaks(b, m));
    same(`recap ${m}`, (X) => X.recap(b, m));
  }
});

test('streaks on 5 years of a disciplined budget (9,000 transactions) take well under 200 ms (C4)', () => {
  const b = disciplinedBudget({ years: 5, envelopes: 40, transactions: 9000, seed: 5 });
  const { ms, out } = fastest(() => B.streaks(b, '2026-11'));
  assert.deepEqual(out, { noOverspending: 60, allAssigned: 60, saving: 60 });
  assert.ok(ms < 200, `streaks took ${ms.toFixed(1)} ms`);
});

test('Fund all reads an envelope again after funding it, as 0.4.0 did (two envelopes sharing an id)', () => {
  const b = Old.create();
  const x = Old.addEnvelope(b, { name: 'Phone', group: 'Bills', target: { type: 'monthly', amount: 5000 } });
  b.envelopes.push({ ...x, name: 'Phone copy' });
  Old.addTransaction(b, { kind: 'income', date: '2026-01-02', amount: 100000 });
  Old.addTransaction(b, { kind: 'income', date: '2026-03-02', amount: 100000 });
  same('fundAllTargets', (X) => {
    const c = JSON.parse(JSON.stringify(b));
    return { total: X.fundAllTargets(c, '2026-03'), assignments: c.assignments };
  });
});

test('streaks add up Ready to Assign in 0.4.0 order past Number.MAX_SAFE_INTEGER and with fractions of a cent', () => {
  // Amounts whose float sum depends on the order they are added in: added
  // month by month, February's Ready to Assign would come out exactly 0.
  const cases = {
    huge: [['2026-02', 2], ...Array.from({ length: 1000 }, () => ['2026-01', 9999999999999])],
    fraction: [['2026-01', 0.1], ['2026-02', 0.1], ['2026-01', 0.4]],
  };
  for (const [kind, rows] of Object.entries(cases)) {
    const b = Old.create();
    const e = Old.addEnvelope(b, { name: 'Savings', group: 'Goals' });
    Old.addTransaction(b, { kind: 'income', date: '2026-01-04', amount: 1 });
    b.transactions[0].amount = rows[0][1];
    b.transactions[0].date = `${rows[0][0]}-04`;
    for (const [m, amount] of rows.slice(1)) b.transactions.push({ ...b.transactions[0], id: `t${b.transactions.length}`, date: `${m}-04`, amount });
    let jan = 0;
    let feb = 0;
    for (const [m, amount] of rows) if (m === '2026-01') jan += amount; else feb += amount;
    b.assignments['2026-01'] = { [e.id]: jan + feb };
    assert.notEqual(Old.readyToAssign(b, '2026-02'), 0);
    for (const m of ['2026-01', '2026-02', '2026-03']) {
      same(`${kind} streaks ${m}`, (X) => X.streaks(b, m));
      same(`${kind} readyToAssign ${m}`, (X) => X.readyToAssign(b, m));
    }
  }
});

test('the month walk starts where 0.4.0 starts it: an odd first month ("2025-13"), odd dates', () => {
  // validateBudget accepts any \d{4}-\d{2} month key; shiftMonth("2025-13", 1)
  // is "2027-02", so 0.4.0 walks straight past 2026. Kept as it was.
  const b = Old.create();
  const e = Old.addEnvelope(b, { name: 'Food', group: 'Daily', target: { type: 'refill', amount: 9000 } });
  Old.addTransaction(b, { kind: 'income', date: '2026-01-05', amount: 50000 });
  Old.addTransaction(b, { kind: 'spend', date: '2026-02-07', amount: 7000, envelopeId: e.id });
  b.assignments['2025-13'] = { [e.id]: 500 };
  Old.setAssigned(b, '2026-01', e.id, 10000);
  Old.addGoal(b, { name: 'Food fund', amount: 20000, source: 'envelopes', ids: [e.id] });
  for (let m = '2025-11'; m <= '2027-04'; m = Old.shiftMonth(m, 1)) {
    same(`monthView ${m}`, (X) => X.monthView(b, m));
    same(`streaks ${m}`, (X) => X.streaks(b, m));
    same(`recap ${m}`, (X) => X.recap(b, m));
    same(`goalStatus ${m}`, (X) => X.goalStatus(b, b.goals[0], m));
  }
  // Dates that are not plain YYYY-MM-DD (a trusted budget is not checked again).
  for (const date of ['', '2026', '2025-12-31T23:00', 20260105]) {
    const c = JSON.parse(JSON.stringify(b));
    delete c.assignments['2025-13'];
    c.transactions.push({ ...c.transactions[1], id: 'early', date: '2025-12-15' });
    c.transactions.unshift({ ...c.transactions[1], id: 'odd', date });
    for (const m of ['2025-12', '2026-02']) {
      same(`${date} monthView ${m}`, (X) => X.monthView(c, m));
      same(`${date} envelopeStatus ${m}`, (X) => X.envelopeStatus(c, e.id, m));
      same(`${date} streaks ${m}`, (X) => X.streaks(c, m));
    }
  }
});

test('monthView on 15,000 transactions equals 0.4.0 and is at least twice as fast as 0.4.0 (I13)', () => {
  const b = disciplinedBudget({ years: 5, envelopes: 60, transactions: 15000, seed: 11 });
  same('monthView 15k', (X) => X.monthView(b, '2026-11'));
  const { ms } = fastest(() => B.monthView(b, '2026-11'));
  // Against 0.4.0 on the same machine in the same moment (an absolute bound passed for 0.4.0 too:
  // about 76 ms then, 13 ms now), so a busy machine slows both and the test still tells them apart.
  const old = fastest(() => Old.monthView(b, '2026-11')).ms;
  assert.ok(ms < old / 2, `monthView took ${ms.toFixed(1)} ms; 0.4.0 took ${old.toFixed(1)} ms`);
});

// ---- 0.4.1 carry overspending from a month (I5: MONEY-9, MONEY-13) ----
// The envelope dialog's box changes the month on screen and the months after
// it. A month that carries keeps its own overspending: what is below zero at
// its end starts the next month in the envelope.

const { isDeepStrictEqual } = require('node:util');
const monthsFrom = (a, z) => { const out = []; for (let m = a; m <= z; m = B.shiftMonth(m, 1)) out.push(m); return out; };
const figuresFor = (X, b, months) => months.map((m) => X.monthView(b, m));
const sameAs = (b, want, months, label) => months.forEach((m, i) => assert.deepStrictEqual(B.monthView(b, m), want[i], `${label}: ${m}`));
const setCarry = (b, env, month, on) => B.updateEnvelope(b, env.id, { name: env.name, group: env.group, carryOverspending: on, month });

// The audit's carry-retro probe: Groceries overspent by 40.00 in March and by
// 25.00 in July, both already taken from the next month's Ready to Assign.
function carryBudget(X = B) {
  const b = X.create();
  const a = X.addAccount(b, { name: 'Checking', balance: 300000, date: '2026-01-01' });
  const g = X.addEnvelope(b, { name: 'Groceries', group: 'Everyday' });
  for (const m of ['2026-03', '2026-07']) {
    X.setAssigned(b, m, g.id, 20000);
    X.addTransaction(b, { kind: 'spend', date: `${m}-15`, amount: m === '2026-03' ? 24000 : 22500, envelopeId: g.id, accountId: a.id });
  }
  X.setAssigned(b, '2026-12', g.id, 30000);
  // December overspent by 50.00 too.
  X.addTransaction(b, { kind: 'spend', date: '2026-12-20', amount: 35000, envelopeId: g.id, accountId: a.id });
  return { b, a, g };
}

test('ticking "Carry overspending" leaves the month on screen and every month before it as they were (MONEY-13)', () => {
  const all = monthsFrom('2026-01', '2027-03');
  // Ticked in December (the probe): nothing up to December moves.
  {
    const { b, g } = carryBudget();
    const before = figuresFor(B, b, all);
    setCarry(b, g, '2026-12', true);
    sameAs(b, before, monthsFrom('2026-01', '2026-12'), 'ticked in December');
    assert.deepStrictEqual(g.carryRanges, [{ from: '2026-12' }]);
    assert.equal(g.carryOverspending, undefined);
    assert.equal(B.envelopeStatus(b, g.id, '2026-12').available, -5000);
    assert.equal(B.readyToAssign(b, '2026-04'), 300000 - 20000 - 4000);
    // December's overspending stays in the envelope instead of coming off
    // January's Ready to Assign.
    assert.equal(B.envelopeStatus(b, g.id, '2027-01').carryover, -5000);
    assert.equal(B.readyToAssign(b, '2027-01'), B.readyToAssign(b, '2026-12'));
    assert.equal(before[12].readyToAssign, B.readyToAssign(b, '2026-12') - 5000);
  }
  // Ticked in June, mid-history: March stays taken from April; July carries.
  {
    const { b, g } = carryBudget();
    const before = figuresFor(B, b, all);
    setCarry(b, g, '2026-06', true);
    sameAs(b, before, monthsFrom('2026-01', '2026-06'), 'ticked in June');
    assert.equal(B.envelopeStatus(b, g.id, '2026-04').carryover, 0);
    assert.equal(B.envelopeStatus(b, g.id, '2026-08').carryover, -2500);
    assert.equal(B.envelopeStatus(b, g.id, '2026-12').available, -2500 + 30000 - 35000);
    assert.equal(B.readyToAssign(b, '2026-08'), B.readyToAssign(b, '2026-07'));
    // Money is all somewhere, every month.
    for (const m of all) {
      const view = B.monthView(b, m);
      const held = view.groups.flatMap((x) => x.envelopes).reduce((s, e) => s + e.available, 0);
      assert.equal(view.readyToAssign + held, B.netWorthSeries(b, [m])[0].onBudget, m);
    }
  }
});

test('unticking "Carry overspending" keeps the months before it; ticking again later keeps both (MONEY-13)', () => {
  const all = monthsFrom('2026-01', '2027-03');
  const { b, g } = carryBudget();
  const never = figuresFor(B, b, all);
  setCarry(b, g, '2026-02', true);
  // March's 40.00 now stays in Groceries, month after month.
  assert.equal(B.envelopeStatus(b, g.id, '2026-05').available, -4000);
  let before = figuresFor(B, b, all);
  setCarry(b, g, '2026-05', false);
  sameAs(b, before, monthsFrom('2026-01', '2026-05'), 'unticked in May');
  assert.deepStrictEqual(g.carryRanges, [{ from: '2026-02', until: '2026-04' }]);
  // May's overspending (the carried 40.00) comes off June's Ready to Assign.
  assert.equal(B.envelopeStatus(b, g.id, '2026-06').carryover, 0);
  assert.equal(B.readyToAssign(b, '2026-06'), B.readyToAssign(b, '2026-05') - 4000);
  assert.equal(B.envelopeStatus(b, g.id, '2026-08').carryover, 0);
  before = figuresFor(B, b, all);
  setCarry(b, g, '2026-09', true);
  sameAs(b, before, monthsFrom('2026-01', '2026-09'), 'ticked again in September');
  assert.deepStrictEqual(g.carryRanges, [{ from: '2026-02', until: '2026-04' }, { from: '2026-09' }]);
  assert.equal(B.envelopeStatus(b, g.id, '2027-01').carryover, -5000);
  // Saving the dialog with the box as it was shown changes nothing.
  const saved = JSON.stringify(b);
  for (const [m, on] of [['2026-03', true], ['2026-07', false], ['2026-12', true], ['2025-06', false]]) setCarry(b, g, m, on);
  assert.equal(JSON.stringify(b), saved);
  // Ticked in the month it was unticked: one range again.
  setCarry(b, g, '2026-05', true);
  assert.deepStrictEqual(g.carryRanges, [{ from: '2026-02' }]);
  // Unticked in its first month: as if it was never ticked.
  setCarry(b, g, '2026-02', false);
  assert.equal(g.carryRanges, undefined);
  assert.equal(B.carriesIn(g, '2026-03'), false);
  sameAs(b, never, all, 'unticked where it started');
});

test('an envelope with the 0.4.0 all-time flag carries from the first month as 0.4.0 did, until it is unticked (I5)', () => {
  const all = monthsFrom('2025-12', '2027-03');
  const { b, g } = carryBudget(Old);
  Old.updateEnvelope(b, g.id, { name: g.name, group: g.group, carryOverspending: true });
  const json = JSON.stringify(b);
  const old = figuresFor(Old, JSON.parse(json), all);
  // Loads, checks and works out every month exactly as in 0.4.0.
  assert.deepEqual(B.validateBudget(JSON.parse(json)), []);
  assert.equal(JSON.stringify(B.fromJSON(JSON.parse(json))), JSON.stringify(Old.fromJSON(JSON.parse(json))));
  sameAs(b, old, all, '0.4.0 flag');
  for (const m of ['1999-01', '2026-03', '2099-12']) assert.equal(B.carriesIn(g, m), true, m);
  assert.deepEqual(B.carrySpan(b, g, '2026-10'), { from: '2026-01', until: null });
  // Saving the dialog with the box still ticked keeps the flag as it is.
  setCarry(b, g, '2026-12', true);
  assert.equal(JSON.stringify(b), json);
  // Unticked in September: up to September every month is still 0.4.0's.
  setCarry(b, g, '2026-09', false);
  sameAs(b, old, monthsFrom('2025-12', '2026-09'), 'unticked in September');
  assert.deepStrictEqual(g.carryRanges, [{ until: '2026-08' }]);
  assert.equal(g.carryOverspending, undefined);
  assert.equal(B.envelopeStatus(b, g.id, '2026-10').carryover, 0);
  assert.deepEqual(B.validateBudget(b), []);
  // Ticked again in September: every month again, stored the 0.4.0 way.
  setCarry(b, g, '2026-09', true);
  assert.equal(JSON.stringify(b), json);
  // Without a month, updateEnvelope sets every month, as 0.4.0 did.
  setCarry(b, g, '2026-09', false);
  B.updateEnvelope(b, g.id, { name: g.name, group: g.group, carryOverspending: true });
  assert.equal(JSON.stringify(b), json);
});

test('validateBudget takes carry ranges, refuses malformed ones and answers every 0.4.0 budget as 0.4.0 did (I5)', () => {
  const { b, g } = carryBudget();
  const check = (ranges) => { g.carryRanges = ranges; return B.validateBudget(b); };
  for (const good of [[], [{}], [{ from: '2026-03' }], [{ until: '2026-05' }], [{ from: '2026-03', until: '2026-03' }],
    [{ from: '2026-03', until: '2026-05' }, { from: '2026-09' }]]) {
    assert.deepEqual(check(good), [], JSON.stringify(good));
  }
  for (const bad of [null, '2026-03', { from: '2026-03' }, [null], [[]], ['2026-03'], [{ from: '2026-13' }], [{ from: '2026-3' }],
    [{ until: 202603 }], [{ from: null }], [{ from: '2026-05', until: '2026-03' }], [{ from: '2026-03', note: 'x' }],
    Array.from({ length: 1001 }, (_, i) => ({ from: `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}` }))]) {
    assert.match(check(bad).join('; '), /bad carry months in envelopes 1/, JSON.stringify(bad).slice(0, 60));
  }
  delete g.carryRanges;
  // Whatever 0.4.0 accepted in the old flag it still accepts.
  for (const v of [true, false, 1, 0, 'yes', null, {}, []]) {
    g.carryOverspending = v;
    assert.deepEqual(B.validateBudget(b), Old.validateBudget(b), JSON.stringify(v));
  }
  for (let seed = 1; seed <= 200; seed++) {
    const { b: r } = randomBudget(seed, { corrupt: seed % 2 === 0 });
    assert.deepEqual(B.validateBudget(r), Old.validateBudget(r), `seed ${seed}`);
  }
});

test('ticking and unticking carry at random months of 150 random budgets never moves that month or an earlier one (I5)', () => {
  let moved = 0; // toggles that changed some later month
  for (let seed = 2001; seed <= 2150; seed++) {
    const { b, months } = randomBudget(seed);
    const qs = monthsToCheck(b, months);
    const r = rng(seed);
    for (let k = 0; k < 4 && b.envelopes.length; k++) {
      const env = b.envelopes[Math.floor(r() * b.envelopes.length)];
      const at = qs[Math.floor(r() * qs.length)];
      const before = figuresFor(B, b, qs);
      setCarry(b, env, at, !B.carriesIn(env, at));
      const label = `seed ${seed} step ${k} at ${at}`;
      sameAs(b, before.slice(0, qs.indexOf(at) + 1), qs.slice(0, qs.indexOf(at) + 1), label);
      if (qs.some((q, i) => i > qs.indexOf(at) && !isDeepStrictEqual(B.monthView(b, q), before[i]))) moved++;
      assert.deepEqual(B.validateBudget(b), [], label);
      for (const q of qs) {
        const end = B.monthEnd(q);
        let inTransit = 0;
        for (const t of b.transactions) {
          if (!t.transferId || t.date > end || t.envelopeId || !B.isOnBudget(b, t.accountId)) continue;
          const twin = b.transactions.find((x) => x.transferId === t.transferId && x.id !== t.id);
          if (twin && B.isOnBudget(b, twin.accountId) && twin.date > end) inTransit += t.amount;
        }
        const view = B.monthView(b, q);
        const held = view.groups.flatMap((g) => g.envelopes).reduce((s, e) => s + e.available, 0);
        assert.equal(view.readyToAssign + held, B.netWorthSeries(b, [q])[0].onBudget - inTransit, `${label}: ${q}`);
      }
    }
  }
  assert.ok(moved > 60, `only ${moved} toggles changed a later month`);
});

// A date field takes a year like 0226: one such transaction made every envelope show the
// figures of year 226. New dates must have a year from 1900 to 2200.
test('a mistyped year (0226, 2226) is refused when a transaction, reconciliation or rule is made', () => {
  const { b, food } = sample();
  const a = B.addAccount(b, { name: 'Checking', balance: 300000, date: '2026-01-01' });
  B.setAssigned(b, '2026-11', food.id, 40000);
  const t = B.addTransaction(b, { kind: 'spend', date: '2026-11-05', amount: 10000, envelopeId: food.id, accountId: a.id });
  const before = JSON.stringify(b);
  const view = JSON.stringify(B.monthView(b, '2026-12'));
  const YEAR = /Year must be between 1900 and 2200\.$/;
  for (const date of ['0226-12-05', '2226-12-05', '1899-12-31', '2201-01-01', '0001-01-01', '9999-12-31']) {
    assert.throws(() => B.addTransaction(b, { kind: 'spend', date, amount: 500, envelopeId: food.id, accountId: a.id }), YEAR, date);
    assert.throws(() => B.addTransaction(b, { kind: 'income', date, amount: 500, accountId: a.id }), YEAR, date);
    assert.throws(() => B.updateTransaction(b, t.id, { kind: 'spend', date, amount: 10000, envelopeId: food.id, accountId: a.id }), YEAR, date);
    assert.throws(() => B.addSplit(b, { date, accountId: a.id, lines: [{ envelopeId: food.id, amount: 100 }, { envelopeId: food.id, amount: 200 }] }), YEAR, date);
    assert.throws(() => B.reconcileAccount(b, a.id, 123400, date), YEAR, date);
    assert.throws(() => B.addRecurring(b, { kind: 'spend', amount: 500, envelopeId: food.id, accountId: a.id, freq: 'monthly', next: date }), YEAR, date);
  }
  // Nothing changed, and the month's figures are as they were.
  assert.equal(JSON.stringify(b), before);
  assert.equal(JSON.stringify(B.monthView(b, '2026-12')), view);
  // The first and last years allowed still work.
  B.addTransaction(b, { kind: 'spend', date: '1900-01-01', amount: 100, envelopeId: food.id, accountId: a.id });
  B.addTransaction(b, { kind: 'spend', date: '2200-12-31', amount: 100, envelopeId: food.id, accountId: a.id });
  B.addRecurring(b, { kind: 'spend', amount: 500, envelopeId: food.id, accountId: a.id, freq: 'monthly', next: '2200-12-01' });
  assert.equal(B.reconcileAccount(b, a.id, B.accountBalance(b, a.id, '1900-01-01'), '1900-01-01'), 0);
});

test('a budget that already holds a year like 0226 still loads as it is', () => {
  const { b, food } = sample();
  const a = B.addAccount(b, { name: 'Checking', balance: 300000, date: '2026-01-01' });
  const saved = JSON.parse(JSON.stringify(b));
  saved.transactions.push({ id: 'old-typo', date: '0226-12-05', payee: '', note: '', amount: -500, envelopeId: food.id, accountId: a.id });
  saved.recurring.push({ id: 'old-rule', kind: 'spend', amount: 500, payee: '', note: '', envelopeId: food.id, accountId: a.id, freq: 'monthly', every: 1, next: '0226-01-01' });
  assert.deepEqual(B.validateBudget(saved), []);
  const loaded = B.fromJSON(saved);
  assert.equal(loaded.transactions.find((x) => x.id === 'old-typo').date, '0226-12-05');
  // Its rule is not run from year 226: it says what is wrong instead.
  assert.equal(B.applyRecurring(loaded, '2026-12-10'), 0);
  assert.match(loaded.recurring.find((r) => r.id === 'old-rule').broken, /Year must be between 1900 and 2200/);
  // Fixing the date of the old transaction works.
  B.updateTransaction(loaded, 'old-typo', { kind: 'spend', date: '2026-12-05', amount: 500, envelopeId: food.id, accountId: a.id });
  assert.equal(loaded.transactions.find((x) => x.id === 'old-typo').date, '2026-12-05');
});

// ---- 0.4.2 money model minors ----

test('parseMoney: a lone dot or comma after a 0 is not thousands (MONEY-12)', () => {
  for (const s of ['0.125', '0,125', '0,999', '00.125', '01.234']) assert.ok(Number.isNaN(B.parseMoney(s)), s);
  assert.equal(B.parseMoney('1.234'), 123400);
  assert.equal(B.parseMoney('0.12'), 12);
  assert.equal(B.parseMoney('0,5'), 50);
  assert.equal(B.parseMoney('1.234,56'), 123456);
});

test('amounts above the save limit are refused at entry, with a message (MONEY-11)', () => {
  const { b, food } = sample();
  const a = B.addAccount(b, { name: 'Checking', balance: 1000, date: '2026-01-01' });
  const big = 1e13 + 1;
  const msg = /too large/;
  const tx = (kind) => () => B.addTransaction(b, { kind, date: '2026-12-01', amount: big, envelopeId: food.id, accountId: a.id });
  assert.throws(tx('spend'), msg);
  assert.throws(tx('income'), msg);
  assert.throws(() => B.setAssigned(b, '2026-12', food.id, big), msg);
  assert.throws(() => B.setAssigned(b, '2026-12', food.id, -big), msg);
  assert.throws(() => B.reconcileAccount(b, a.id, big, '2026-12-01'), msg);
  assert.throws(() => B.addSplit(b, { date: '2026-12-01', accountId: a.id, lines: [{ envelopeId: food.id, amount: big }, { envelopeId: food.id, amount: 5 }] }), msg);
  B.setAssigned(b, '2026-12', food.id, 1e13 - 5);
  assert.throws(() => B.moveMoney(b, '2026-12', null, food.id, 100), msg);
  assert.equal(B.assignedIn(b, '2026-12', food.id), 1e13 - 5, 'a refused move changes nothing');
  assert.equal(b.transactions.filter((t) => Math.abs(t.amount) === big).length, 0);
  // The limit itself is fine, and what is saved validates.
  B.addTransaction(b, { kind: 'income', date: '2026-12-02', amount: 1e13 });
  assert.deepEqual(B.validateBudget(JSON.parse(JSON.stringify(b))), []);
});

test('shiftMonth keeps four-digit years for years below 1000 (year 0226)', () => {
  assert.equal(B.shiftMonth('0226-12', 1), '0227-01');
  assert.equal(B.shiftMonth('0226-01', -1), '0225-12');
  assert.equal(B.shiftMonth('0099-01', -1), '0098-12');
  assert.equal(B.shiftMonth('0099-12', 1), '0100-01');
  assert.equal(B.shiftMonth('2026-12', 1), '2027-01');
  assert.equal(B.shiftMonth('2026-01', -13), '2024-12');
});

test('a saved budget with a year-0226 transaction shows its month figures, and still loads', () => {
  const { b, food } = sample();
  const a = B.addAccount(b, { name: 'Checking', balance: 300000, date: '2026-01-01' });
  const saved = JSON.parse(JSON.stringify(b));
  saved.transactions.push({ id: 'old-typo', date: '0226-12-05', payee: '', note: '', amount: -500, envelopeId: food.id, accountId: a.id });
  const loaded = B.fromJSON(saved);
  const row = (m) => B.monthView(loaded, m).groups.flatMap((g) => g.envelopes).find((e) => e.id === food.id);
  assert.equal(row('0226-12').activity, -500);
  assert.equal(row('0227-01').activity, 0);
  assert.equal(row('0226-12').available, -500);
});

test('recap hints skip a zero suggestion and one that would not raise the target (MONEY-14)', () => {
  const b = B.create();
  const a = B.addAccount(b, { name: 'Checking', balance: 1000000, date: '2026-01-01' });
  const old = B.addEnvelope(b, { name: 'Old overspend', group: 'x' });
  B.updateEnvelope(b, old.id, { name: old.name, group: old.group, carryOverspending: true, month: '2026-05' });
  const high = B.addEnvelope(b, { name: 'High target', group: 'x' });
  const low = B.addEnvelope(b, { name: 'Low target', group: 'x' });
  B.setTarget(b, high.id, { type: 'monthly', amount: 50000 });
  B.setTarget(b, low.id, { type: 'monthly', amount: 10000 });
  // Old overspend: spent long ago, nothing in the last three months.
  B.addTransaction(b, { kind: 'spend', date: '2026-05-10', amount: 90000, envelopeId: old.id, accountId: a.id });
  for (const e of [high, low]) {
    for (const m of ['2026-09', '2026-10', '2026-11', '2026-12']) {
      B.addTransaction(b, { kind: 'spend', date: `${m}-10`, amount: 30000, envelopeId: e.id, accountId: a.id });
    }
  }
  const r = B.recap(b, '2026-12');
  const names = r.hints.map((h) => h.name);
  assert.ok(!names.includes('Old overspend'), 'no "raise to 0.00"');
  assert.ok(!names.includes('High target'), 'would lower a 500.00 target to 300.00');
  assert.ok(names.includes('Low target'), 'a real raise is still suggested');
  assert.ok(r.hints.every((h) => h.suggest > 0));
});

test('a removed split line does not hand its reconciled tick to another line (TX minor)', () => {
  const { b, rent, food } = sample();
  const a = B.addAccount(b, { name: 'Checking', balance: 500000, date: '2026-01-01' });
  const first = B.addSplit(b, { date: '2026-12-05', payee: 'Shop', accountId: a.id, lines: [{ envelopeId: rent.id, amount: 1000 }, { envelopeId: food.id, amount: 1000 }] });
  b.transactions.find((t) => t.id === first.id).reconciled = true; // only the rent line was ticked
  // The split becomes one Groceries purchase of 10.00: the rent line is gone.
  const one = B.updateTransaction(b, first.id, { kind: 'spend', date: '2026-12-05', payee: 'Shop', accountId: a.id, amount: 1000, envelopeId: food.id });
  assert.ok(!b.transactions.find((t) => t.id === one.id).reconciled, 'the tick went with the removed line');
  // An edit that keeps a ticked line keeps its tick.
  const s2 = B.addSplit(b, { date: '2026-12-06', payee: 'Shop', accountId: a.id, lines: [{ envelopeId: rent.id, amount: 1000 }, { envelopeId: food.id, amount: 1000 }] });
  b.transactions.find((t) => t.id === s2.id).reconciled = true;
  B.updateTransaction(b, s2.id, { kind: 'spend', date: '2026-12-06', payee: 'Shop', note: 'x', accountId: a.id, lines: [{ envelopeId: rent.id, amount: 1000 }, { envelopeId: food.id, amount: 1000 }] });
  const lines = b.transactions.filter((t) => t.date === '2026-12-06');
  assert.ok(lines.find((t) => t.envelopeId === rent.id).reconciled);
  assert.ok(!lines.find((t) => t.envelopeId === food.id).reconciled);
});

test('streaks stop at 240 months, whatever the history holds (0.4.0 does too)', () => {
  const b = B.create();
  const a = B.addAccount(b, { name: 'Checking', balance: 0, date: '2000-01-01' });
  const e = B.addEnvelope(b, { name: 'Food', group: 'x' });
  for (let i = 0; i < 300; i++) {
    const m = B.shiftMonth('2026-11', -i);
    B.addTransaction(b, { kind: 'income', date: `${m}-01`, amount: 10000, accountId: a.id });
    B.addTransaction(b, { kind: 'spend', date: `${m}-02`, amount: 4000, envelopeId: e.id, accountId: a.id });
    B.setAssigned(b, m, e.id, 10000);
  }
  const s = B.streaks(b, '2026-11');
  assert.equal(s.saving, 240);
  assert.equal(s.allAssigned, 240);
  same('streaks 300 months', (X) => X.streaks(b, '2026-11'));
});

test('streaks and Ready to Assign agree with 0.4.0 when the total is too big to add exactly (size guard alone)', () => {
  // Every value is a safe integer; their total is not, so the shortcut must not be used.
  const b = Old.create();
  const envs = [0, 1, 2, 3].map((i) => Old.addEnvelope(b, { name: `E${i}`, group: 'G' }));
  const base = { payee: 'x', note: '', accountId: null, envelopeId: null };
  b.transactions.push({ ...base, id: 'f', date: '2026-02-04', amount: 2 });
  let jan = 0;
  for (let i = 0; i < 1000; i++) { b.transactions.push({ ...base, id: `j${i}`, date: '2026-01-04', amount: 9999999999999 }); jan += 9999999999999; }
  const total = jan + 2;
  const q = Math.floor(total / 4 / 2) * 2;
  b.assignments['2026-01'] = { [envs[0].id]: q, [envs[1].id]: q, [envs[2].id]: q, [envs[3].id]: total - 3 * q };
  assert.ok(Object.values(b.assignments['2026-01']).every(Number.isSafeInteger));
  same('streaks size guard', (X) => X.streaks(b, '2026-02'));
  same('rta size guard', (X) => X.readyToAssign(b, '2026-02'));
});

test('streaks and month views: an empty date after real ones gives what 0.4.0 gives', () => {
  const b = Old.create();
  const e = Old.addEnvelope(b, { name: 'Food', group: 'G' });
  const base = { payee: 'x', note: '', accountId: null };
  b.transactions.push({ ...base, id: 'a', date: '2026-01-05', amount: 50000, envelopeId: null });
  b.transactions.push({ ...base, id: 'a2', date: '2026-01-06', amount: -7000, envelopeId: e.id });
  b.transactions.push({ ...base, id: 'b', date: '', amount: 100, envelopeId: null });
  b.transactions.push({ ...base, id: 'c', date: '2026-03-01', amount: -100, envelopeId: e.id });
  for (const m of ['2026-02', '2026-03', '2026-04']) {
    same(`monthView ${m}`, (X) => X.monthView(b, m));
    same(`streaks ${m}`, (X) => X.streaks(b, m));
    same(`rta ${m}`, (X) => X.readyToAssign(b, m));
  }
});

test('monthView on 15,000 transactions is much faster than the 0.4.0 algorithm in the same run (I13)', () => {
  const b = disciplinedBudget({ years: 5, envelopes: 60, transactions: 15000, seed: 11 });
  // Alternate the two so a busy machine slows both alike; the fastest of five each.
  let now = Infinity; let was = Infinity;
  for (let i = 0; i < 5; i++) {
    let t0 = process.hrtime.bigint(); B.monthView(b, '2026-11'); now = Math.min(now, Number(process.hrtime.bigint() - t0));
    t0 = process.hrtime.bigint(); Old.monthView(b, '2026-11'); was = Math.min(was, Number(process.hrtime.bigint() - t0));
  }
  assert.ok(now * 2 < was, `new ${(now / 1e6).toFixed(1)} ms vs 0.4.0 ${(was / 1e6).toFixed(1)} ms`);
});

test('a month key like 2025-13 is folded into the month it rolls over to on load, money kept (M1)', () => {
  const { b, food } = sample();
  B.addAccount(b, { name: 'Checking', balance: 100000, date: '2025-01-01' });
  const saved = JSON.parse(JSON.stringify(b));
  saved.assignments['2025-12'] = { [food.id]: 1000 };
  saved.assignments['2026-01'] = { [food.id]: 500 };
  const valid = B.fromJSON(JSON.parse(JSON.stringify(saved)));
  saved.assignments['2025-13'] = { [food.id]: 300 };
  const loaded = B.fromJSON(saved);
  assert.equal(B.assignedIn(loaded, '2026-01', food.id), 800);
  assert.equal(B.assignedIn(loaded, '2025-12', food.id), 1000);
  assert.ok(!('2025-13' in loaded.assignments));
  assert.equal(B.readyToAssign(loaded, '2026-01'), B.readyToAssign(valid, '2026-01') - 300);
  assert.deepEqual(B.validateBudget(JSON.parse(JSON.stringify(loaded))), []);
  assert.deepEqual(valid.assignments, { '2025-12': { [food.id]: 1000 }, '2026-01': { [food.id]: 500 } });
});

test('importing a CSV cuts long text and skips amounts past the save limit, so the budget still saves (FLOW-8)', () => {
  const b = B.create();
  B.addAccount(b, { name: 'Checking' });
  const note = 'x'.repeat(2100);
  const cat = 'C'.repeat(210);
  const r = B.importTransactionsCsv(b, `Date,Payee,Category,Notes,Amount\n2026-10-03,Shop,Food,"${note}",-2.50\n2026-10-04,Shop,${cat},,-1.00\n2026-10-05,${'P'.repeat(600)},Food,,-1.00\n2026-10-06,Big,Food,,-200000000000.00\n`);
  assert.equal(r.imported, 3);
  assert.equal(r.skipped, 1);
  assert.deepEqual(B.validateBudget(JSON.parse(JSON.stringify(b))), []);
  assert.ok(b.transactions.every((t) => t.payee.length <= 500 && t.note.length <= 2000));
  assert.equal(B.importTransactionsCsv(b, `Date,Payee,Category,Notes,Amount\n2026-10-03,Shop,Food,"${note}",-2.50\n`).duplicates, 1);
  const b2 = B.create();
  B.importTransactionsCsv(b2, `Date,Payee,Category,Group,Account,Amount\n2026-10-03,Shop,Food,${'G'.repeat(300)},${'A'.repeat(300)},-2.50\n`);
  assert.deepEqual(B.validateBudget(JSON.parse(JSON.stringify(b2))), []);
});

test('the "comes off next month" figure leaves out envelopes that carry, also with a view passed in', () => {
  const { b, food, rent } = sample();
  const a = B.addAccount(b, { name: 'Checking', balance: 100000, date: '2026-01-01' });
  B.updateEnvelope(b, rent.id, { name: rent.name, group: rent.group, carryOverspending: true, month: '2026-12' });
  B.addTransaction(b, { kind: 'spend', date: '2026-12-03', amount: 500, envelopeId: rent.id, accountId: a.id });
  B.addTransaction(b, { kind: 'spend', date: '2026-12-03', amount: 700, envelopeId: food.id, accountId: a.id });
  assert.equal(B.overspentComingOff(b, '2026-12'), 700);
  assert.equal(B.overspentComingOff(b, '2026-12', B.monthView(b, '2026-12')), 700);
});

test('a month key whose fold would not be a valid month stays as it was (9999-13, 0000-00)', () => {
  const { b, food } = sample();
  B.addAccount(b, { name: 'Checking', balance: 100000, date: '2025-01-01' });
  const saved = JSON.parse(JSON.stringify(b));
  saved.assignments['2026-01'] = { [food.id]: 500 };
  const valid = B.fromJSON(JSON.parse(JSON.stringify(saved)));
  saved.assignments['9999-13'] = { [food.id]: 300 };
  saved.assignments['0000-00'] = { [food.id]: 200 };
  const loaded = B.fromJSON(saved);
  assert.deepEqual(B.validateBudget(JSON.parse(JSON.stringify(loaded))), []);
  assert.deepEqual(Object.keys(loaded.assignments).sort(), ['0000-00', '2026-01', '9999-13']);
  // Kept as 0.4.x kept them: the early key still counts in Ready to Assign and carries 200 into the envelope, as before; assigned and activity are unchanged.
  assert.equal(B.readyToAssign(loaded, '2026-01'), B.readyToAssign(valid, '2026-01') - 200);
  assert.equal(B.assignedIn(loaded, '2026-01', food.id), 500);
  const row = (x) => B.monthView(x, '2026-01').groups.flatMap((g) => g.envelopes).find((e) => e.id === food.id);
  assert.equal(row(loaded).assigned, row(valid).assigned);
  assert.equal(row(loaded).activity, row(valid).activity);
});
