'use strict';
// Fictional finance documents for developing against the CRM feed contract.
// Every name and NIF below is made up. The NIFs (5000xxxxx) fail the Portuguese
// check digit, so none can be a valid NIF. Amounts are integer cents.

function parseDay(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function fmtDay(ms) { return new Date(ms).toISOString().slice(0, 10); }
function shift(day, n) { return fmtDay(parseDay(day) + n * 86400000); }

const PARTIES = {
  c1: { name: 'Oficina Exemplo Lda', nif: '500000001', country: 'PT' },
  c2: { name: 'Moto Clube Fictício', nif: '500000002', country: 'PT' },
  c3: { name: 'Garagem Teste Unipessoal', nif: '500000003', country: 'PT' },
  c4: { name: 'Pedro Exemplo (consumidor)', nif: '500000004', country: 'PT' },
  c5: { name: 'Taller Ejemplo SL', nif: '500000005', country: 'ES' },
  c6: { name: 'Ana Modelo (consumidora)', nif: '500000006', country: 'PT' },
  s1: { name: 'Peças Demo Distribuição SA', nif: '500000101', country: 'PT' },
  s2: { name: 'Importadora Fictícia de Motos Lda', nif: '500000102', country: 'PT' },
  s3: { name: 'Transportes Exemplo Lda', nif: '500000103', country: 'PT' },
  s4: { name: 'Software Demo Lda', nif: '500000104', country: 'PT' },
  s5: { name: 'Contabilidade Modelo Lda', nif: '500000105', country: 'PT' },
  sh: { name: 'Plataforma Loja Demo', nif: '500000900', country: 'IE' },
};

function demoFinanceDocs({ today } = {}) {
  today = today || fmtDay(Date.now());
  const docs = [];
  const seq = {};
  const nextNo = (prefix) => {
    seq[prefix] = (seq[prefix] || 0) + 1;
    return `${prefix} 26/${String(100 + seq[prefix]).padStart(3, '0')}`;
  };

  // lines: [[rate, base, exemption_code?]]. Amounts follow vat = round(base*rate/100).
  function add(o) {
    const vat = (o.lines || []).map(([rate, base, ex]) => {
      const v = { rate, base, amount: Math.round(base * rate / 100) };
      if (ex) v.exemption_code = ex;
      return v;
    });
    const net = vat.reduce((s, v) => s + v.base, 0);
    const total = net + vat.reduce((s, v) => s + v.amount, 0);
    const date = shift(today, -o.ago);
    const due = o.due === undefined ? null : shift(date, o.due);
    let paid = 0;
    if (o.status === 'paid') paid = total;
    if (o.status === 'partial') paid = Math.round(total * (o.frac || 0.5));
    let paidAt = paid > 0 ? shift(date, o.paidAfter === undefined ? 12 : o.paidAfter) : null;
    if (paidAt && paidAt > today) paidAt = today;
    const number = o.number || nextNo(o.prefix);
    const last = paidAt && paidAt > date ? paidAt : date;
    const hh = String(8 + (docs.length % 10)).padStart(2, '0');
    const mm = String((docs.length * 7) % 60).padStart(2, '0');
    docs.push({
      id: `${o.source}:${number}`,
      source: o.source,
      kind: o.kind,
      number,
      date,
      due_date: due,
      party: { ...PARTIES[o.party] },
      currency: 'EUR',
      net,
      vat,
      total,
      status: o.status,
      paid_amount: paid,
      paid_at: paidAt,
      updated_at: `${last}T${hh}:${mm}:00.000Z`,
      url: `https://crm.example.test/finance/${encodeURIComponent(o.source + '-' + number.replace(/[\s/]+/g, '-'))}`,
    });
  }

  const sale = (ago, party, lines, status, extra) =>
    add({ source: 'moloni', kind: 'sale_invoice', prefix: 'FT', ago, party, lines, status, due: 30, ...extra });
  const buy = (ago, party, lines, status, extra) =>
    add({ source: 'moloni', kind: 'purchase_invoice', prefix: 'FC', ago, party, lines, status, due: 30, ...extra });

  // Sale invoices (Moloni): 23% standard, 13% and 6% reduced, one exempt.
  sale(175, 'c1', [[23, 84000]], 'paid');
  sale(160, 'c2', [[23, 126500]], 'paid');
  sale(148, 'c3', [[13, 45000], [23, 20000]], 'paid');
  sale(131, 'c1', [[23, 98000]], 'paid');
  sale(118, 'c5', [[0, 150000, 'M07']], 'paid', { paidAfter: 20 });
  sale(104, 'c2', [[6, 32000], [23, 54000]], 'paid');
  sale(90, 'c3', [[23, 73500]], 'void');
  sale(82, 'c1', [[23, 112000]], 'paid');
  sale(66, 'c2', [[13, 61000]], 'paid');
  sale(58, 'c5', [[0, 88000, 'M07']], 'partial', { frac: 0.4 });
  sale(49, 'c3', [[23, 91000]], 'open');                 // overdue by ~19 days
  sale(44, 'c1', [[23, 67000], [6, 12000]], 'partial', { frac: 0.6 }); // overdue
  sale(36, 'c2', [[23, 139000]], 'open');                // overdue by ~6 days
  sale(27, 'c1', [[23, 52500]], 'paid', { paidAfter: 9 });
  sale(21, 'c3', [[13, 38000]], 'open', { due: 25 });    // due in ~4 days
  sale(14, 'c2', [[23, 76000]], 'open', { due: 20 });    // due in ~6 days
  sale(9, 'c1', [[23, 118000]], 'open');
  sale(4, 'c3', [[6, 24000], [23, 41000]], 'open');
  sale(2, 'c2', [[23, 58000]], 'open', { due: 8 });      // due soon

  // Credit note against an earlier invoice (positive amounts; the kind says it reduces revenue).
  add({ source: 'moloni', kind: 'sale_credit_note', prefix: 'NC', ago: 40, party: 'c1', lines: [[23, 15000]], status: 'paid', due: 0, paidAfter: 0 });
  // Supplier credit note (reduces costs and deductible IVA).
  add({ source: 'moloni', kind: 'purchase_credit_note', prefix: 'NCF', ago: 60, party: 's1', lines: [[23, 12000]], status: 'paid', due: 0, paidAfter: 0 });

  // Purchase invoices (Moloni)
  buy(170, 's1', [[23, 210000]], 'paid');
  buy(150, 's2', [[23, 185000]], 'paid');
  buy(120, 's3', [[23, 18400]], 'paid');
  buy(95, 's1', [[23, 164000]], 'paid');
  buy(72, 's4', [[23, 4900]], 'paid', { due: 15 });
  buy(60, 's5', [[23, 15000]], 'paid');
  buy(46, 's2', [[23, 143000]], 'open');                 // overdue bill
  buy(33, 's3', [[23, 21200]], 'partial', { frac: 0.5 });
  buy(25, 's1', [[23, 128500]], 'open', { due: 45 });
  buy(12, 's4', [[23, 4900]], 'open', { due: 17 });      // due in ~5 days
  buy(6, 's5', [[23, 15000]], 'open', { due: 14 });
  buy(3, 's2', [[23, 99000]], 'void');

  // Shopify (online store) payouts, fees, refunds. A payout is what reaches the
  // bank: the period's gross sales less its fee and less any refund paid since
  // the previous payout. Fees and refunds also come as their own documents, so
  // payouts + fees + refunds add back to the gross (the open refund has not been
  // taken from a payout yet).
  const ago6 = [165, 135, 105, 75, 45, 15];
  const gross6 = [182000, 214500, 176300, 238900, 205400, 191700];
  const refunds = [
    { number: 'REFUND-3001', ago: 100, party: 'c4', lines: [[23, 8500]], status: 'paid', paidAfter: 0 },
    { number: 'REFUND-3002', ago: 52, party: 'c6', lines: [[23, 12900]], status: 'paid', paidAfter: 0 },
    { number: 'REFUND-3003', ago: 8, party: 'c4', lines: [[23, 6400]], status: 'open', due: 7 },
  ];
  const refundTotal = (r) => r.lines.reduce((s, [rate, base]) => s + base + Math.round(base * rate / 100), 0);
  const refundedIn = (i) => refunds
    .filter((r) => r.status === 'paid' && r.ago >= ago6[i] && (i === 0 || r.ago < ago6[i - 1]))
    .reduce((s, r) => s + refundTotal(r), 0);
  ago6.forEach((ago, i) => {
    const fee = Math.round(gross6[i] * 0.029) + 300;
    add({ source: 'shopify', kind: 'fee', number: `FEE-${1001 + i}`, ago: ago - 1, party: 'sh', lines: [[0, fee]], status: 'paid', paidAfter: 0 });
    add({ source: 'shopify', kind: 'payout', number: `PAYOUT-${2001 + i}`, ago, party: 'sh', lines: [[0, gross6[i] - fee - refundedIn(i)]], status: i === 5 ? 'open' : 'paid', paidAfter: 1 });
  });
  for (const r of refunds) add({ source: 'shopify', kind: 'refund', ...r });

  return docs;
}

module.exports = { demoFinanceDocs };
