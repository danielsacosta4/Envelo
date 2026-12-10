const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/bank-csv.js');

test('amounts in European and English formats', () => {
  assert.equal(C.parseAmount('-1.234,56', ','), -123456);
  assert.equal(C.parseAmount('1,234.56', '.'), 123456);
  assert.equal(C.parseAmount('12,50 €', ','), 1250);
  assert.equal(C.parseAmount('(45.00)', '.'), -4500);
  assert.equal(C.parseAmount('45.00-', '.'), -4500);
  assert.ok(Number.isNaN(C.parseAmount('abc', '.')));
  assert.equal(C.detectDecimal(['-12,50', '1.200,00', '3,99']), ',');
  assert.equal(C.detectDecimal(['-12.50', '1,200.00']), '.');
});

test('dates: ISO, day first, month first and compact', () => {
  assert.equal(C.parseDate('2026-10-14 13:45:00', 'YYYY-MM-DD'), '2026-10-14');
  assert.equal(C.parseDate('14/10/2026', 'DD-MM-YYYY'), '2026-10-14');
  assert.equal(C.parseDate('31.02.2026', 'DD-MM-YYYY'), null);
  assert.equal(C.detectDateFormat(['01/02/2026', '14/10/2026']), 'DD-MM-YYYY');
  assert.equal(C.detectDateFormat(['10/14/2026', '01/02/2026']), 'MM-DD-YYYY');
  assert.equal(C.detectDateFormat(['20261014']), 'YYYYMMDD');
});

test('a Portuguese bank export with a title, semicolons and debit/credit columns', () => {
  const csv = [
    'Consulta de movimentos;;;;',
    'Conta: 0000 1234;;;;',
    'Data Movimento;Data Valor;Descrição;Débito;Crédito;Saldo',
    '14-10-2026;14-10-2026;COMPRA LIDL LISBOA;23,40;;1.234,56',
    '13-10-2026;13-10-2026;TRF SALARIO;;1.450,00;1.257,96',
  ].join('\n');
  const layout = C.analyze(csv);
  assert.equal(layout.delimiter, ';');
  assert.equal(layout.decimal, ',');
  assert.equal(layout.dateFormat, 'DD-MM-YYYY');
  assert.equal(layout.header[layout.columns.payee], 'Descrição');
  const { transactions, errors } = C.toTransactions(layout);
  assert.equal(errors.length, 0);
  assert.deepEqual(transactions.map((t) => [t.date, t.payee, t.amount]), [
    ['2026-10-14', 'COMPRA LIDL LISBOA', -2340],
    ['2026-10-13', 'TRF SALARIO', 145000],
  ]);
});

test('Revolut preset skips pending rows and includes the fee', () => {
  const csv = [
    'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
    'CARD_PAYMENT,Current,2026-10-01 10:00:00,2026-10-02 09:00:00,Lidl,-23.40,0.00,EUR,COMPLETED,100.00',
    'TRANSFER,Current,2026-10-03 10:00:00,,To Ana,-50.00,0.50,EUR,PENDING,50.00',
    'EXCHANGE,Current,2026-10-04 10:00:00,2026-10-04 10:00:00,Exchanged to USD,-10.00,0.20,EUR,COMPLETED,39.80',
  ].join('\n');
  const layout = C.analyze(csv);
  assert.equal(layout.preset, 'revolut');
  const { transactions } = C.toTransactions(layout);
  assert.deepEqual(transactions.map((t) => [t.date, t.payee, t.amount]), [
    ['2026-10-02', 'Lidl', -2340],
    ['2026-10-04', 'Exchanged to USD', -1020],
  ]);
});

test('N26 preset and a remembered layout', () => {
  const csv = [
    '"Booking Date","Value Date","Partner Name","Partner Iban",Type,"Payment Reference","Account Name","Amount (EUR)","Original Amount","Original Currency","Exchange Rate"',
    '2026-10-05,2026-10-05,"Pingo Doce",,Presentment,"",Main,-12.3,,,',
  ].join('\n');
  const layout = C.analyze(csv);
  assert.equal(layout.preset, 'n26');
  const saved = C.layoutToSave(layout);
  const again = C.analyze(csv, saved);
  assert.deepEqual(again.columns, layout.columns);
  assert.deepEqual(C.toTransactions(again).transactions[0], { line: 1, date: '2026-10-05', payee: 'Pingo Doce', note: '', amount: -1230, balance: null });
});

test('duplicates already in the account are marked, extra identical rows are not', () => {
  const existing = [{ date: '2026-10-01', amount: -250, payee: 'Café' }];
  const incoming = [
    { date: '2026-10-01', amount: -250, payee: 'café' },
    { date: '2026-10-01', amount: -250, payee: 'Café' },
    { date: '2026-10-02', amount: -900, payee: 'Galp' },
  ];
  assert.deepEqual(C.markDuplicates(incoming, existing).map((t) => t.duplicate), [true, false, false]);
});

test('a headerless file is read from its values', () => {
  const csv = '2026-10-01,Lidl,-23.40\n2026-10-02,Salary,1450.00\n';
  const layout = C.analyze(csv);
  assert.equal(layout.hasHeader, false);
  const { transactions } = C.toTransactions(layout);
  assert.deepEqual(transactions.map((t) => t.amount), [-2340, 145000]);
  assert.equal(transactions[0].payee, 'Lidl');
});

test('a balance column is found and gives the bank balance after the newest row', () => {
  const text = 'Date;Description;Amount;Balance\n03-10-2026;Shop;-10,00;90,00\n01-10-2026;Salary;100,00;100,00\n';
  const L = C.analyze(text);
  assert.equal(L.columns.amount, 2);
  assert.equal(L.columns.balance, 3);
  const { transactions } = C.toTransactions(L);
  assert.deepEqual(C.endBalance(transactions), { date: '2026-10-03', balance: 9000 });
  assert.equal(C.endBalance([{ date: '2026-10-01', balance: null }]), null);
});

test('Revolut exports in other languages: reverted rows skipped, fees counted', () => {
  const text = [
    'Tipo,Produto,Data de início,Data de Conclusão,Descrição,Montante,Comissão,Moeda,Estado,Saldo',
    'Carregamento,Atual,2026-10-01 10:00:00,,Carregamento com cartão,50.00,0.00,EUR,REVERTIDA,',
    'Carregamento,Atual,2026-10-01 10:05:00,2026-10-01 10:05:09,Carregamento com cartão,100.00,0.00,EUR,CONCLUÍDA,100.00',
    'Pagamento com cartão,Atual,2026-10-02 12:00:00,2026-10-03 09:00:00,Pingo Doce,-20.00,0.04,EUR,CONCLUÍDA,79.96',
  ].join('\n');
  const L = C.analyze(text);
  assert.equal(L.presetName, 'Revolut');
  const { transactions } = C.toTransactions(L);
  assert.deepEqual(transactions.map((t) => [t.date, t.amount]), [['2026-10-01', 10000], ['2026-10-03', -2004]]);
  assert.deepEqual(C.endBalance(transactions), { date: '2026-10-03', balance: 7996 });
});

test('an imported row stays a duplicate after its payee is renamed', () => {
  const row = { date: '2026-10-05', amount: -700, payee: 'COMPRA 1234 PINGO DOCE' };
  const existing = [{ ...row, payee: 'Pingo Doce', importKey: `bank:${C.dupKey(row)}` }];
  assert.equal(C.markDuplicates([row], existing)[0].duplicate, true);
  assert.equal(C.markDuplicates([row, row], existing)[1].duplicate, false);
});

test('rows the budget could not save are left out as errors: huge amounts and years like 0226 (FLOW-8)', () => {
  const text = [
    'Date,Description,Amount',
    '2026-10-01,Coffee,-3.50',
    '2026-10-02,Typo,-99999999999999.00',
    '0226-10-03,Old,-1.00',
    '2026-10-04,' + 'P'.repeat(900) + ',-2.00',
  ].join('\n');
  const { transactions, errors } = C.toTransactions(C.analyze(text));
  assert.deepEqual(transactions.map((t) => t.payee.length), [6, 80]);
  assert.deepEqual(errors.map((e) => [e.row, e.reason]), [[2, 'amount'], [3, 'date']]);
});

test('payee and note are cut to the save limits on import, even from a long field (FLOW-8)', () => {
  const text = ['Date,Description,Reference,Amount', `2026-10-01,${'D'.repeat(3000)},${'R'.repeat(5000)},-5.00`].join('\n');
  const { transactions } = C.toTransactions(C.analyze(text));
  assert.equal(transactions.length, 1);
  assert.ok(transactions[0].payee.length <= 500 && transactions[0].note.length <= 2000);
});
