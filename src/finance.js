// Company finance maths: what clients owe you, what you owe, IVA for the
// period, profit, runway, a cash forecast and matching bank rows to invoices.
// Pure functions over integer cents, like budget.js, so they can be tested
// without a browser. Every function takes `today` (YYYY-MM-DD) as a parameter.
//
// Documents come from the server (see the finance feed contract):
//   { id, source: 'moloni'|'shopify', kind, number, date, due_date, party: {name, nif, country},
//     net, vat: [{rate, base, amount}], total, status: 'open'|'partial'|'paid'|'void', paid_amount, ... }
// Void documents are always ignored. Credit notes reduce the side they belong
// to: a credit note is a SALES credit note (you credited a client) unless it
// carries side: 'purchase' (a supplier credited you).

(function (root) {
  const Budget = typeof require === 'function' && typeof module !== 'undefined' && module.exports
    ? require('./budget.js')
    : root.Budget;

  // ---- dates (UTC, so daylight saving never shifts a day) ----
  const DAY = 86400000;
  const toMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
  const addDays = (iso, n) => fromMs(toMs(iso) + n * DAY);
  const diffDays = (a, b) => Math.round((toMs(a) - toMs(b)) / DAY); // a - b
  const monthOf = (iso) => iso.slice(0, 7);
  const pad = (n) => String(n).padStart(2, '0');
  const shiftMonth = (month, delta) => {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
  };
  const lastDayOf = (month) => {
    const [y, m] = month.split('-').map(Number);
    return `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
  };
  const quarterOf = (month) => {
    const [y, m] = month.split('-').map(Number);
    return `${y}-Q${Math.floor((m - 1) / 3) + 1}`;
  };

  // ---- documents ----
  const live = (docs) => (docs || []).filter((d) => d && d.status !== 'void');
  const isPurchaseSide = (d) => d.kind === 'purchase_invoice' || (d.kind === 'credit_note' && (d.side === 'purchase' || d.side === 'supplier'));
  const isSaleSide = (d) => d.kind === 'sale_invoice' || (d.kind === 'credit_note' && !isPurchaseSide(d));
  // Credit notes are stored as positive amounts; they always reduce.
  const signed = (d, cents) => (d.kind === 'credit_note' ? -Math.abs(cents) : cents);
  const vatTotal = (d) => (d.vat || []).reduce((s, v) => s + (Number(v.amount) || 0), 0);

  // ---- owed to you / bills to pay ----
  function openRows(docs, kind, today) {
    const rows = [];
    for (const d of live(docs)) {
      if (d.kind !== kind || (d.status !== 'open' && d.status !== 'partial')) continue;
      const outstanding = (d.total || 0) - (d.paid_amount || 0);
      if (outstanding <= 0) continue;
      const due = d.due_date || d.date;
      const overdue = due < today;
      rows.push({
        id: d.id, number: d.number, party: d.party, date: d.date, due_date: d.due_date || null,
        outstanding, vat: vatTotal(d), overdue, daysOverdue: overdue ? diffDays(today, due) : 0, _due: due,
      });
    }
    rows.sort((a, b) => (a.overdue !== b.overdue ? (a.overdue ? -1 : 1)
      : a._due < b._due ? -1 : a._due > b._due ? 1 : String(a.number).localeCompare(String(b.number))));
    let total = 0;
    let overdueTotal = 0;
    for (const r of rows) {
      total += r.outstanding;
      if (r.overdue) overdueTotal += r.outstanding;
      delete r._due;
    }
    return { rows, total, overdueTotal };
  }

  const owedToYou = (docs, today) => openRows(docs, 'sale_invoice', today);
  const billsToPay = (docs, today) => openRows(docs, 'purchase_invoice', today);

  // ---- IVA ----
  // Portuguese rules (CIVA art. 41, with the deadlines unified by the 2023
  // State Budget): the periodic return and its payment are due by the 20th of
  // the second month after the period ends, for both the quarterly and the
  // monthly regime (Q1 -> 20 May; January -> 20 March). Weekend and holiday
  // shifts are not applied.
  function ivaPeriod(docs, { period = 'quarter', today } = {}) {
    const month = monthOf(today);
    const [y, m] = month.split('-').map(Number);
    const firstMonth = period === 'month' ? month : `${y}-${pad(Math.floor((m - 1) / 3) * 3 + 1)}`;
    const lastMonth = period === 'month' ? month : shiftMonth(firstMonth, 2);
    const start = `${firstMonth}-01`;
    const end = lastDayOf(lastMonth);
    const deadline = `${shiftMonth(lastMonth, 2)}-20`;
    const rates = new Map();
    const slot = (rate) => {
      if (!rates.has(rate)) rates.set(rate, { rate, charged: 0, deductible: 0 });
      return rates.get(rate);
    };
    let charged = 0;
    let deductible = 0;
    for (const d of live(docs)) {
      if (!['sale_invoice', 'purchase_invoice', 'credit_note'].includes(d.kind)) continue;
      if (!d.date || d.date < start || d.date > end) continue;
      const sale = isSaleSide(d);
      for (const v of d.vat || []) {
        const amount = signed(d, Number(v.amount) || 0);
        const row = slot(Number(v.rate) || 0);
        if (sale) { row.charged += amount; charged += amount; }
        else { row.deductible += amount; deductible += amount; }
      }
    }
    const byRate = [...rates.values()].sort((a, b) => b.rate - a.rate);
    return { start, end, charged, deductible, due: charged - deductible, deadline, byRate };
  }

  function ivaSetAside(iva, envelopeAvailableCents) {
    return { setAsideMore: Math.max(0, (iva.due || 0) - (envelopeAvailableCents || 0)) };
  }

  // ---- profit ----
  // Accrual by document date, net of IVA. Revenue: sales invoices, Shopify
  // payouts (sales) less credit notes and Shopify refunds. Costs: purchase
  // invoices and Shopify fees, less supplier credit notes. Receipts are cash,
  // not income, so they are ignored.
  function profit(docs, { months = 6, today } = {}) {
    const thisMonth = monthOf(today);
    const list = [];
    for (let i = months - 1; i >= 0; i--) list.push(shiftMonth(thisMonth, -i));
    const quarterKeys = [...new Set(list.map(quarterOf))];
    const mrow = new Map(list.map((mo) => [mo, { month: mo, revenue: 0, costs: 0, profit: 0 }]));
    const qrow = new Map(quarterKeys.map((q) => [q, { quarter: q, revenue: 0, costs: 0, profit: 0 }]));
    const shop = new Map(list.map((mo) => [mo, { month: mo, sales: 0, fees: 0, refunds: 0, net: 0 }]));
    const add = (row, rev, cost) => { row.revenue += rev; row.costs += cost; row.profit = row.revenue - row.costs; };
    for (const d of live(docs)) {
      if (!d.date) continue;
      const mo = monthOf(d.date);
      const net = Number(d.net) || 0;
      let rev = 0;
      let cost = 0;
      let s = null;
      if (d.kind === 'sale_invoice') rev = net;
      else if (d.kind === 'purchase_invoice') cost = net;
      else if (d.kind === 'credit_note') { if (isPurchaseSide(d)) cost = -Math.abs(net); else rev = -Math.abs(net); }
      else if (d.kind === 'payout') { rev = net; s = 'sales'; }
      else if (d.kind === 'refund') { rev = -Math.abs(net); s = 'refunds'; }
      else if (d.kind === 'fee') { cost = Math.abs(net); s = 'fees'; }
      else continue;
      if (mrow.has(mo)) add(mrow.get(mo), rev, cost);
      const q = quarterOf(mo);
      if (qrow.has(q)) add(qrow.get(q), rev, cost);
      if (s && d.source === 'shopify' && shop.has(mo)) shop.get(mo)[s] += Math.abs(net);
    }
    const shopMonths = [...shop.values()].map((r) => ({ ...r, net: r.sales - r.fees - r.refunds }));
    const total = shopMonths.reduce((t, r) => ({ sales: t.sales + r.sales, fees: t.fees + r.fees, refunds: t.refunds + r.refunds }), { sales: 0, fees: 0, refunds: 0 });
    return {
      months: [...mrow.values()],
      quarters: [...qrow.values()],
      shopify: { months: shopMonths, total: { ...total, net: total.sales - total.fees - total.refunds } },
    };
  }

  // ---- cash: runway and forecast ----
  const onBudgetAccounts = (b) => (b.accounts || []).filter((a) => !a.offBudget);

  function cashOnBudget(b, today) {
    return onBudgetAccounts(b).reduce((s, a) => s + Budget.accountBalance(b, a.id, today), 0);
  }

  // Cash on the on-budget accounts over the average monthly net outflow of the
  // last 3 complete months (fewer when the budget is younger). Starting
  // balances, reconciliation adjustments and transfers between on-budget
  // accounts are not outflow.
  function runway(b, today) {
    const cash = cashOnBudget(b, today);
    const thisMonth = monthOf(today);
    const window = [-3, -2, -1].map((d) => shiftMonth(thisMonth, d));
    const inWindow = new Set(window);
    let first = null;
    let outflow = 0;
    for (const t of b.transactions || []) {
      if (!Budget.isOnBudget(b, t.accountId)) continue;
      const mo = monthOf(t.date);
      if (first === null || mo < first) first = mo;
      if (!inWindow.has(mo)) continue;
      if (t.payee === 'Starting balance' || t.adjustment) continue;
      if (t.transferId && Budget.isOnBudget(b, t.toAccountId)) continue;
      outflow -= t.amount;
    }
    const count = first === null ? 1 : Math.max(1, window.filter((mo) => mo >= first).length);
    const avgMonthlyBurn = Math.round(outflow / count);
    const months = avgMonthlyBurn > 0 ? Math.round((Math.max(0, cash) / avgMonthlyBurn) * 10) / 10 : null;
    return { cash, avgMonthlyBurn, months };
  }

  // Daily projected balance for `days` days starting today. Open sales
  // invoices arrive on their due date (overdue ones a week from today), open
  // bills leave on their due date (overdue ones today, they are still owed).
  function forecast(b, docs, { days = 90, today } = {}) {
    const end = addDays(today, days - 1);
    const delta = new Map();
    const put = (date, cents) => {
      if (!cents) return;
      if (date < today) date = today;
      if (date > end) return;
      delta.set(date, (delta.get(date) || 0) + cents);
    };
    for (const u of Budget.upcoming(b, '0000-01-01', end)) {
      if (u.kind === 'transfer') {
        const from = Budget.isOnBudget(b, u.accountId);
        const to = Budget.isOnBudget(b, u.toAccountId);
        if (from && !to) put(u.date, u.amount);
        else if (!from && to) put(u.date, -u.amount);
      } else if (Budget.isOnBudget(b, u.accountId)) {
        put(u.date, u.amount);
      }
    }
    for (const r of owedToYou(docs, today).rows) put(r.overdue ? addDays(today, 7) : r.due_date || r.date, r.outstanding);
    for (const r of billsToPay(docs, today).rows) put(r.overdue ? today : r.due_date || r.date, -r.outstanding);
    let balance = cashOnBudget(b, today);
    const points = [];
    let firstNegative = null;
    let low = null;
    for (let i = 0; i < days; i++) {
      const date = addDays(today, i);
      balance += delta.get(date) || 0;
      points.push({ date, balance });
      if (balance < 0 && firstNegative === null) firstNegative = date;
      if (low === null || balance < low.balance) low = { date, balance };
    }
    return { points, firstNegative, low };
  }

  // ---- matching bank rows to invoices ----
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const NAME_NOISE = new Set(['lda', 'limitada', 'sa', 'unipessoal', 'sociedade', 'de', 'da', 'do', 'dos', 'das', 'e', 'the', 'ltd', 'inc', 'sl', 'llc', 'gmbh']);

  function nameInText(name, text) {
    const tokens = norm(name).split(' ').filter((t) => t.length >= 2 && !NAME_NOISE.has(t));
    if (!tokens.length || tokens.join('').length < 3) return false;
    const words = new Set(text.split(' '));
    return tokens.every((t) => words.has(t));
  }

  function matchInvoice(tx, docs, { windowDays = 10 } = {}) {
    const amount = Number(tx && tx.amount) || 0;
    if (!amount) return [];
    const kind = amount > 0 ? 'sale_invoice' : 'purchase_invoice';
    const raw = `${tx.payee || ''} ${tx.memo || ''}`;
    const text = norm(raw);
    const padded = ` ${text} `;
    const out = [];
    for (const d of live(docs)) {
      if (d.kind !== kind || (d.status !== 'open' && d.status !== 'partial')) continue;
      const outstanding = (d.total || 0) - (d.paid_amount || 0);
      if (outstanding <= 0) continue;
      let score = 0;
      const why = [];
      if (outstanding === Math.abs(amount)) { score += 50; why.push('exact amount'); }
      const dist = Math.min(...[d.due_date, d.date].filter(Boolean).map((x) => Math.abs(diffDays(tx.date, x))));
      if (Number.isFinite(dist) && dist <= windowDays) { score += 20; why.push(`${dist} day${dist === 1 ? '' : 's'} from the invoice date`); }
      const party = d.party || {};
      const nif = String(party.nif || '').replace(/\D/g, '');
      if (nif.length >= 5 && new RegExp(`(^|\\D)${nif}(\\D|$)`).test(raw)) { score += 40; why.push('NIF in the description'); }
      else if (party.name && nameInText(party.name, text)) { score += 25; why.push('client name in the description'); }
      const num = norm(d.number);
      if (num.length >= 3 && padded.includes(` ${num} `)) { score += 30; why.push('invoice number in the description'); }
      if (score >= 70) out.push({ id: d.id, number: d.number, party: d.party, score, reason: why.join(', '), _dist: Number.isFinite(dist) ? dist : 1e9 });
    }
    out.sort((a, b) => b.score - a.score || a._dist - b._dist || String(a.number).localeCompare(String(b.number)));
    return out.map(({ _dist, ...m }) => m);
  }

  // ---- starter template for the welcome guide ----
  const businessStarter = [
    { group: 'Negócio', blurb: 'Vendas, fornecedores e envios', envelopes: ['🧾 Faturação', '📦 Fornecedores', '🚚 Envios'] },
    { group: 'Ferramentas e serviços', blurb: 'Software e contabilidade', envelopes: ['💻 Software', '🧮 Contabilista'] },
    { group: 'Impostos e contribuições', blurb: 'O que reservar para o Estado', envelopes: ['🏛️ Segurança Social', '🧾 IVA a entregar', '📑 IRC'] },
    { group: 'Pessoas', blurb: 'Quem trabalha consigo', envelopes: ['👥 Salários'] },
  ];

  const api = { owedToYou, billsToPay, ivaPeriod, ivaSetAside, profit, runway, forecast, matchInvoice, businessStarter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Finance = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
