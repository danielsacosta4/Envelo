// Company finance maths: what clients owe you, what you owe, IVA for the
// period, profit, runway, a cash forecast and matching bank rows to invoices.
// Pure functions over integer cents, like budget.js, so they can be tested
// without a browser. Every function takes `today` (YYYY-MM-DD) as a parameter.
//
// Documents come from the server (see the finance feed contract):
//   { id, source: 'moloni'|'shopify', kind, number, date, due_date, party: {name, nif, country},
//     net, vat: [{rate, base, amount}], total, status: 'open'|'partial'|'paid'|'void', paid_amount, ... }
// Void documents are always ignored. Amounts in the feed are non-negative and
// the kind gives the direction: sale_credit_note reduces revenue and IVA
// charged, purchase_credit_note reduces costs and IVA deductible.
// A document linked to a bank transaction (the app stores transaction.docId)
// counts as paid: pass { linkedDocIds: Set } to leave those out.

(function (root) {
  // Looked up when a function runs, not at load, so the script order in the
  // page does not matter (budget.js may load after this file).
  const budget = () => (typeof require === 'function' && typeof module !== 'undefined' && module.exports
    ? require('./budget.js')
    : root.Budget);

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
  const isPurchaseSide = (d) => d.kind === 'purchase_invoice' || d.kind === 'purchase_credit_note';
  const isSaleSide = (d) => d.kind === 'sale_invoice' || d.kind === 'sale_credit_note';
  const isCreditNote = (d) => d.kind === 'sale_credit_note' || d.kind === 'purchase_credit_note';
  // Credit notes are stored as positive amounts; they always reduce.
  const signed = (d, cents) => (isCreditNote(d) ? -Math.abs(cents) : cents);
  const vatTotal = (d) => (d.vat || []).reduce((s, v) => s + (Number(v.amount) || 0), 0);

  // ---- owed to you / bills to pay ----
  // An invoice without a due date is due 30 days after its date, the usual
  // Portuguese payment term. Rows keep the document's own due_date (null when
  // it has none) and add dueDate, the date used, with dueAssumed: true when it
  // was worked out that way.
  const DEFAULT_TERM_DAYS = 30;
  const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
  function dueOf(d) {
    if (d.due_date) return { dueDate: d.due_date, dueAssumed: false };
    if (ISO_DAY.test(d.date || '') && Number.isFinite(toMs(d.date))) return { dueDate: addDays(d.date, DEFAULT_TERM_DAYS), dueAssumed: true };
    return { dueDate: null, dueAssumed: false };
  }

  // Two parties are the same when their NIFs match (country prefix and spaces
  // ignored) or, when one has no NIF, their names do (accents, case and
  // "Lda"-like words ignored). The final-consumer NIF 999999990 (and any
  // all-9s NIF) is shared by every walk-in customer, so it counts as no NIF;
  // and a generic name never matches, nor does no name, so one consumer's
  // credit note never reduces another's invoice. A name is generic when all
  // of it is a generic name ("Consumidor final", "Cliente 12", "Cliente Nº 5",
  // "Consumidor Final Loja 2": a number, "nº" before it and a shop word at the
  // end do not count), or when a generic name is followed by a qualifier after
  // "(", " - ", "–", "/" or "," ("Consumidor final (balcão)"). "Cliente Feliz
  // Lda" and "Cliente-Feliz Lda" are real names.
  const partyNif = (p) => {
    const nif = String((p && p.nif) || '').replace(/\D/g, '');
    return nif === '999999990' || /^9+$/.test(nif) ? '' : nif;
  };
  const GENERIC_NAMES = new Set([
    'consumidor', 'consumidores', 'consumidor final', 'consumidores finais', 'consumidor indiferenciado', 'consumidor final indiferenciado',
    'consumidor anonimo', 'consumidor final anonimo', 'cons final', 'c final',
    'cliente', 'clientes', 'cliente final', 'clientes finais', 'cliente final indiferenciado', 'cliente diverso', 'clientes diversos',
    'cliente indiferenciado', 'clientes indiferenciados', 'cliente generico', 'cliente anonimo', 'cliente ocasional', 'clientes ocasionais',
    'cliente balcao', 'cliente particular', 'particular', 'particulares', 'diverso', 'diversos', 'indiferenciado', 'anonimo',
    'venda a dinheiro', 'vendas a dinheiro', 'final consumer', 'consumer', 'consumers', 'customer', 'customers', 'end customer',
    'retail customer', 'walk in', 'walk in customer', 'guest', 'guests', 'cash sale', 'cash sales', 'cash customer',
    'fornecedor', 'fornecedores', 'fornecedor diverso', 'fornecedores diversos', 'fornecedor indiferenciado', 'supplier', 'suppliers',
  ]);
  const nameKey = (s) => norm(s).split(' ').filter((t) => t && !NAME_NOISE.has(t)).join(' ');
  const NUMBER_WORDS = new Set(['n', 'no', 'nr', 'nro', 'num', 'numero']);
  const SHOP_WORDS = new Set(['loja', 'lojas', 'balcao', 'caixa']);
  const isGeneric = (s) => {
    const words = nameKey(s).split(' ').filter(Boolean);
    const kept = words.filter((w, i) => !(NUMBER_WORDS.has(w) && /^\d+$/.test(words[i + 1] || '')));
    while (kept.length > 1 && (/^\d+$/.test(kept[kept.length - 1]) || SHOP_WORDS.has(kept[kept.length - 1]))) kept.pop();
    return GENERIC_NAMES.has(kept.join(' '));
  };
  // A party's name key, '' when generic (remembered: every document asks).
  const nameOf = remember((name) => {
    // A hyphen is a separator only with a space beside it: "Cliente-Feliz" is one name.
    const head = name.split(/[(–—\/,]|\s-|-\s/)[0];
    return isGeneric(name) || (head !== name && isGeneric(head)) ? '' : nameKey(name);
  });
  const partyName = (p) => nameOf(String((p && p.name) || ''));
  function sameParty(a, b) {
    const na = partyNif(a);
    const nb = partyNif(b);
    if (na.length >= 5 && nb.length >= 5) return na === nb;
    const ka = partyName(a);
    return !!ka && ka === partyName(b);
  }

  // Open invoices of one kind, with what is still outstanding. Open credit notes
  // on the same side are still to be settled too: the CRM's documents do not
  // say which invoice a credit note belongs to, so each one is taken off the
  // same party's open invoices, earliest due first (credited, creditNotes on the
  // row). A party never owes less than nothing: credit beyond its open invoices
  // is not moved to anyone else; it is listed in `leftover` ({ id, number,
  // party, date, amount: what is left, total: what the note had open }, with
  // `leftoverTotal`), and counts in no total. `vat` is the IVA in what is still
  // outstanding.
  //
  // openDocs gives the open invoices of one kind (`rows`, in the order credit is
  // taken off them: overdue first, then by due date and number) and the open
  // credit notes on that side (`credits`, by date). invoiceMatcher nets in the
  // same order, but only over the documents it is given. The app gives it its
  // invoice pool (invoicePool in app.js), which leaves out documents linked to a
  // transaction except one per NIF no other document brings. So a supplier's
  // credit note that a linked bill takes here is usually taken off that
  // supplier's next bill there: a suggestion can read "exact amount less credit
  // note" for a bill that Bills to pay still shows in full.
  //
  // A linked bill is paid, but it still takes its supplier's open credit notes
  // (before the bills not linked, then in that order) before it is left out
  // (I1, m2): the payment may have been the
  // bill less the note, so the note is not moved on to the next bill, and Bills
  // to pay errs high. Such rows are marked `_linked`. A linked sales invoice is
  // simply left out (its client's notes go to the next one: Owed to you errs low).
  const linkedTakesCredit = (kind) => kind === 'purchase_invoice';
  function openDocs(docs, kind, today, linked) {
    const creditKind = kind === 'sale_invoice' ? 'sale_credit_note' : 'purchase_credit_note';
    const rows = [];
    const credits = [];
    for (const d of live(docs)) {
      if ((d.kind !== kind && d.kind !== creditKind) || (d.status !== 'open' && d.status !== 'partial')) continue;
      const isLinked = !!linked && linked.has(d.id);
      if (isLinked && (d.kind === creditKind || !linkedTakesCredit(kind))) continue;
      const outstanding = (d.total || 0) - (d.paid_amount || 0);
      if (outstanding <= 0) continue;
      if (d.kind === creditKind) {
        credits.push({ d, open: outstanding, left: outstanding });
        continue;
      }
      const { dueDate, dueAssumed } = dueOf(d);
      const overdue = !!dueDate && dueDate < today;
      rows.push({
        id: d.id, number: d.number, party: d.party, date: d.date, due_date: d.due_date || null, dueDate, dueAssumed,
        outstanding, vat: vatTotal(d), overdue, daysOverdue: overdue ? diffDays(today, dueDate) : 0,
        _total: d.total || 0, _d: d, _linked: isLinked,
      });
    }
    const key = (r) => r.dueDate || '';
    rows.sort((a, b) => (a.overdue !== b.overdue ? (a.overdue ? -1 : 1)
      : key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : String(a.number).localeCompare(String(b.number))));
    credits.sort((a, b) => (String(a.d.date || '') < String(b.d.date || '') ? -1 : String(a.d.date || '') > String(b.d.date || '') ? 1 : 0));
    return { rows, credits };
  }

  function openRows(docs, kind, today, linked) {
    const { rows, credits } = openDocs(docs, kind, today, linked);
    // Linked bills take their supplier's credit first (m2): it may have gone into their payment.
    const takers = [...rows.filter((r) => r._linked), ...rows.filter((r) => !r._linked)];
    let credited = 0;
    for (const c of credits) {
      for (const r of takers) {
        if (c.left <= 0) break;
        if (r.outstanding <= 0 || !sameParty(c.d.party, r.party)) continue;
        const used = Math.min(c.left, r.outstanding);
        r.outstanding -= used;
        r.credited = (r.credited || 0) + used;
        (r.creditNotes || (r.creditNotes = [])).push(c.d.number || 'a credit note');
        c.left -= used;
        if (!r._linked) credited += used;
      }
    }
    const leftover = credits.filter((c) => c.left > 0)
      .map((c) => ({ id: c.d.id, number: c.d.number, party: c.d.party, date: c.d.date, amount: c.left, total: c.open }));
    const leftoverTotal = leftover.reduce((s, c) => s + c.amount, 0);
    const kept = [];
    let total = 0;
    let overdueTotal = 0;
    for (const { _total, _d, _linked, ...r } of rows) {
      if (_linked || r.outstanding <= 0) continue;
      if (_total > 0 && r.outstanding < _total) r.vat = Math.round((r.vat * r.outstanding) / _total);
      kept.push(r);
      total += r.outstanding;
      if (r.overdue) overdueTotal += r.outstanding;
    }
    return { rows: kept, total, overdueTotal, credited, leftover, leftoverTotal };
  }

  const owedToYou = (docs, today, { linkedDocIds } = {}) => openRows(docs, 'sale_invoice', today, linkedDocIds);
  const billsToPay = (docs, today, { linkedDocIds } = {}) => openRows(docs, 'purchase_invoice', today, linkedDocIds);

  // ---- IVA ----
  // Portuguese rules. CIVA art. 41: the periodic return is filed by the 20th of
  // the second month after the period (monthly regime: after the month;
  // quarterly regime: after the quarter). CIVA art. 27: the tax is paid by the
  // 25th of that same month. Since DL 49/2025 both apply to the monthly and the
  // quarterly regime, and the August deadline moves to September (June and Q2:
  // filing 20 Sep, payment 25 Sep). A deadline that
  // falls on a weekend or a national holiday moves to the next working day.
  function easter(year) {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return `${year}-${pad(month)}-${pad(day)}`;
  }
  const FIXED_HOLIDAYS = ['01-01', '04-25', '05-01', '06-10', '08-15', '10-05', '11-01', '12-01', '12-08', '12-25'];
  function isHoliday(iso) {
    const year = iso.slice(0, 4);
    if (FIXED_HOLIDAYS.includes(iso.slice(5))) return true;
    const easterDay = easter(Number(year));
    return [addDays(easterDay, -2), easterDay, addDays(easterDay, 60)].includes(iso); // Good Friday, Easter, Corpus Christi
  }
  function workingDayOnOrAfter(iso) {
    let day = iso;
    for (let guard = 0; guard < 10; guard++) {
      const wd = new Date(toMs(day)).getUTCDay();
      if (wd !== 0 && wd !== 6 && !isHoliday(day)) return day;
      day = addDays(day, 1);
    }
    return day;
  }

  function ivaTotals(docs, start, end) {
    const rates = new Map();
    const slot = (rate) => {
      if (!rates.has(rate)) rates.set(rate, { rate, charged: 0, deductible: 0 });
      return rates.get(rate);
    };
    let charged = 0;
    let deductible = 0;
    for (const d of live(docs)) {
      if (!['sale_invoice', 'purchase_invoice', 'sale_credit_note', 'purchase_credit_note'].includes(d.kind)) continue;
      if (!d.date || d.date < start || d.date > end) continue;
      const sale = isSaleSide(d);
      for (const v of d.vat || []) {
        const amount = signed(d, Number(v.amount) || 0);
        const row = slot(Number(v.rate) || 0);
        if (sale) { row.charged += amount; charged += amount; }
        else { row.deductible += amount; deductible += amount; }
      }
    }
    return { charged, deductible, due: charged - deductible, byRate: [...rates.values()].sort((a, b) => b.rate - a.rate) };
  }

  function periodBounds(firstMonth, lastMonth) {
    // The August deadline (June and Q2 returns) falls in September instead.
    let due = shiftMonth(lastMonth, 2);
    if (due.endsWith('-08')) due = shiftMonth(due, 1);
    return {
      start: `${firstMonth}-01`,
      end: lastDayOf(lastMonth),
      filingDeadline: workingDayOnOrAfter(`${due}-20`),
      paymentDeadline: workingDayOnOrAfter(`${due}-25`),
    };
  }

  const IVA_KINDS = ['sale_invoice', 'purchase_invoice', 'sale_credit_note', 'purchase_credit_note'];
  const monthNumber = (iso) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;

  // IVA due (charged less deductible) for each of `periods` (in date order, back
  // to back), in one pass over the documents.
  function ivaDues(docs, periods) {
    const dues = periods.map(() => 0);
    const from = periods[0].start;
    const to = periods[periods.length - 1].end;
    for (const d of live(docs)) {
      if (!IVA_KINDS.includes(d.kind)) continue;
      if (!d.date || d.date < from || d.date > to) continue;
      // The first period that ends on or after the date (a binary search: the
      // walk can cover years of returns).
      let i = 0;
      let hi = periods.length - 1;
      while (i < hi) {
        const mid = (i + hi) >> 1;
        if (d.date <= periods[mid].end) hi = mid; else i = mid + 1;
      }
      const sale = isSaleSide(d);
      for (const v of d.vat || []) {
        const amount = signed(d, Number(v.amount) || 0);
        dues[i] += sale ? amount : -amount;
      }
    }
    return dues;
  }

  // How far back a credit is carried: a year of returns. A credit from a
  // period that started more than 12 months before the return it would go
  // into is taken as used or refunded (CIVA art. 22 lets it be refunded after
  // 12 months), so Envelo never lets it hide a payment. The age is counted
  // from each return, not from today, so a return keeps the credit it was
  // filed with. To know what is left of each credit, the returns are worked
  // out from the period of the earliest IVA document (at least a year back).
  const IVA_CARRY_MONTHS = 12;

  // A payment from the IVA envelope can pay a return only when it is dated after
  // the period ended and no later than this many days after its payment deadline.
  const IVA_PAY_GRACE_DAYS = 30;
  // A return with no payment seen stays listed (overdue, "if not paid yet", and
  // counted) for this many days after its payment deadline; after that it is
  // taken as dealt with.
  const IVA_OVERDUE_DAYS = 60;

  // The period that contains `today` and the earlier periods whose payment
  // deadline has not passed yet (`previous`, oldest first: a monthly filer can
  // owe two or three earlier months), plus the returns that are overdue with no
  // payment seen (overdue: true, for IVA_OVERDUE_DAYS after their deadline).
  //
  // Portuguese IVA credit only moves forward: a return with more deductible
  // than charged IVA carries the excess into the next return ("crédito a
  // reportar"); it never reduces what an earlier return asks for. So every
  // period, in date order over the last year, has
  //   due       charged less deductible in the period
  //   carryIn   the credit carried into its return (0 or negative): what is
  //             left of the credits of the periods that started in the 12
  //             months before it (IVA_CARRY_MONTHS), oldest used first
  //   payment   max(0, due + carryIn): what its return asks to pay
  //   carryOut  min(0, due + carryIn): the credit it passes on
  // and keeps its own filing and payment deadline. The current period's figures
  // are those so far.
  //
  // payments: optional [{ date, amount }], money spent (positive cents) from the
  // envelope IVA is kept in, which may pay other things too. A return counts as
  // paid (paid: true, paidOn) only by one payment that equals its payment to the
  // cent, dated after its period ended, by today and no more than
  // IVA_PAY_GRACE_DAYS after its payment deadline. IVA is paid with one
  // reference, so payments that only add up to it never count: two other
  // payments can add up by chance. A payment pays one return at most. Monthly
  // windows overlap, so a payment that fits only one return goes to it first;
  // then each return, oldest first, takes the earliest payment left that fits.
  // Anything else, or no payments, is paid: false: the payment may not be made
  // yet, so it is still counted. When unsure, Envelo asks to set aside more,
  // never less. An overdue row also has countsUntil (the last day a payment
  // counts for it) and, when there is one, samePayment { date, takenBy }: a
  // payment of exactly its amount, after the period ended, that did not count
  // for it (too late, or taken by the older return takenBy { start, end }).
  //
  // totalDue is what is still to pay: the unpaid payments of earlier periods
  // (overdue ones included) plus this period's payment so far (never
  // negative). toPay lists those payments with their own deadlines, oldest
  // first.
  //
  // creditMarks: optional { "<start>/<end>": mark }, the owner's word on the
  // credit of the period from start to end (a credit is known by the period it
  // came from). "refunded": a refund was asked for (CIVA art. 22), so it no
  // longer goes into any return not filed yet (filing deadline today or later,
  // and this period); returns already filed keep what they used. It also holds
  // for every credit whose period lies inside the marked one (a quarter's mark
  // covers its months, when the page shows months) or holds it (a month's mark
  // covers its quarter, when the page shows quarters). "carrying": it is still
  // being carried, so it goes on past 12 months until used up (that period
  // only, and a "refunded" mark that covers it wins). Without marks (or with
  // any other value) the cautious default above holds.
  // credits lists, oldest first, each earlier credit with something left that
  // goes into this period's return (status "carried"), each one dropped over
  // the last year by age ("dropped") or by its mark ("refunded"), and each
  // marked one used up over the last year ("used", usedIn: { start, end } of
  // the return that used the last of it, so a mark stays in sight while it
  // can change anything): { key, start, end, amount, status, mark, markKey,
  // until }, amount being what was left of it then, markKey the mark's own key
  // (null without a mark) and until the start of the last period it can go
  // into (null when marked "carrying").
  function ivaPeriod(docs, { period = 'quarter', today, payments, creditMarks } = {}) {
    const month = monthOf(today);
    const [y, m] = month.split('-').map(Number);
    const step = period === 'month' ? 1 : 3;
    const firstMonth = period === 'month' ? month : `${y}-${pad(Math.floor((m - 1) / 3) * 3 + 1)}`;
    const bounds = (first) => periodBounds(first, shiftMonth(first, step - 1));
    const cur = bounds(firstMonth);
    const totals = ivaTotals(docs, cur.start, cur.end);
    // From the period of the earliest IVA document: a credit that settled a
    // return may have depended on any credit before it (the oldest is used first).
    let earliest = null;
    for (const d of docs || []) {
      if (!d || d.status === 'void' || typeof d.date !== 'string' || d.date < '1900' || !IVA_KINDS.includes(d.kind)) continue;
      if ((earliest === null || d.date < earliest) && ISO_DAY.test(d.date)) earliest = d.date;
    }
    const back = earliest ? Math.ceil((monthNumber(firstMonth) - monthNumber(earliest)) / step) : 0;
    const walk = [];
    for (let k = Math.max(IVA_CARRY_MONTHS / step, back); k >= 1; k--) walk.push(bounds(shiftMonth(firstMonth, -step * k)));
    const dues = ivaDues(docs, walk);
    walk.forEach((p, i) => { p.due = dues[i]; });
    const current = { ...cur, due: totals.due };
    walk.push(current);
    const marks = creditMarks && typeof creditMarks === 'object' ? creditMarks : {};
    const markOf = (key) => {
      const m = Object.prototype.hasOwnProperty.call(marks, key) ? marks[key] : null;
      return m === 'refunded' || m === 'carrying' ? m : null;
    };
    // "refunded" marks also cover the credits of the periods inside them, and of the periods
    // that hold them (m1: a month's mark, when the page shows quarters; the whole quarter's
    // credit then drops, which errs high). Periods are whole months or quarters, so two that
    // overlap are one inside the other.
    const refundSpans = Object.keys(marks).filter((k) => markOf(k) === 'refunded' && /^\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/.test(k))
      .map((k) => ({ k, start: k.slice(0, 10), end: k.slice(11) }));
    // Its own "refunded", then any overlapping "refunded", then its own "carrying" (n1: when two
    // devices marked the month and the quarter differently, the refund wins, so the figure errs
    // high, and markKey names it, so Clear mark removes that one).
    const markFor = (c) => {
      const own = markOf(c.key);
      if (own === 'refunded') return { mark: own, markKey: c.key };
      const span = refundSpans.find((x) => x.start <= c.end && c.from <= x.end);
      if (span) return { mark: 'refunded', markKey: span.k };
      return own ? { mark: own, markKey: c.key } : { mark: null, markKey: null };
    };
    const listedFrom = walk[Math.max(0, walk.length - (IVA_CARRY_MONTHS / step + 1))].start;
    const listed = [];
    const entry = (c, amount, status, extra) => {
      const { mark, markKey } = markFor(c);
      return { key: c.key, start: c.from, end: c.end, amount, status, mark, markKey, until: mark === 'carrying' ? null : `${shiftMonth(monthOf(c.from), IVA_CARRY_MONTHS)}-01`, ...extra };
    };
    // The credit carried, as what is left of each period's excess (from: the
    // start of the period it came from; amount in positive cents), oldest first.
    let credits = [];
    for (const p of walk) {
      const oldest = `${shiftMonth(monthOf(p.start), -IVA_CARRY_MONTHS)}-01`;
      const unfiled = p === current || p.filingDeadline >= today;
      credits = credits.filter((c) => {
        const { mark } = markFor(c);
        const refunded = unfiled && mark === 'refunded';
        if (!refunded && (c.from >= oldest || mark === 'carrying')) return true;
        if (p.start >= listedFrom) listed.push(entry(c, c.amount, refunded || mark === 'refunded' ? 'refunded' : 'dropped'));
        return false;
      });
      if (p === current) for (const c of credits) listed.push(entry(c, c.amount, 'carried'));
      let carry = 0;
      for (const c of credits) carry -= c.amount;
      const net = p.due + carry;
      p.carryIn = carry;
      p.payment = net > 0 ? net : 0;
      p.carryOut = net < 0 ? net : 0;
      if (p.due < 0) {
        credits.push({ from: p.start, end: p.end, key: `${p.start}/${p.end}`, amount: -p.due });
      } else {
        let owed = p.due;
        for (const c of credits) {
          const used = Math.min(owed, c.amount);
          // A marked credit this return uses up stays listed (with its mark) for the last year.
          if (used > 0 && used === c.amount && p !== current && p.start >= listedFrom && markFor(c).mark) {
            listed.push(entry(c, c.amount, 'used', { usedIn: { start: p.start, end: p.end } }));
          }
          c.amount -= used;
          owed -= used;
        }
        credits = credits.filter((c) => c.amount > 0);
      }
    }
    // The last year's returns and this period: only these can be listed, and
    // only these take payments (as before the walk went further back).
    const periods = walk.slice(-(IVA_CARRY_MONTHS / step + 1));

    // What left the IVA envelope, matched to returns by amount and date.
    const spent = (Array.isArray(payments) ? payments : [])
      .filter((x) => x && typeof x.date === 'string' && ISO_DAY.test(x.date) && x.date <= today && Number(x.amount) > 0)
      .map((x) => ({ date: x.date, amount: Math.round(Number(x.amount)), usedBy: null }))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    // The date each return was paid on.
    const fits = (s, p) => s.amount === p.payment && s.date > p.end && s.date <= addDays(p.paymentDeadline, IVA_PAY_GRACE_DAYS);
    const owing = periods.filter((p) => p !== current && p.payment > 0);
    const paidOn = new Map();
    for (const s of spent) {
      const only = owing.filter((p) => fits(s, p));
      if (only.length === 1 && !paidOn.has(only[0])) {
        paidOn.set(only[0], s.date);
        s.usedBy = only[0];
      }
    }
    for (const p of owing) {
      if (paidOn.has(p)) continue;
      const s = spent.find((x) => !x.usedBy && fits(x, p));
      if (s) {
        s.usedBy = p;
        paidOn.set(p, s.date);
      }
    }
    const previous = [];
    for (const p of periods) {
      if (p === current) continue;
      const on = paidOn.get(p) || null;
      const open = p.paymentDeadline >= today;
      // Past its deadline: listed while it may still be unpaid, for a while; else taken as dealt with.
      const overdue = !open && !on && p.payment > 0 && today <= addDays(p.paymentDeadline, IVA_OVERDUE_DAYS);
      if (!open && !overdue) continue;
      const row = {
        start: p.start, end: p.end, due: p.due, carryIn: p.carryIn, payment: p.payment, carryOut: p.carryOut, paid: !!on, overdue,
        filingDeadline: p.filingDeadline, paymentDeadline: p.paymentDeadline,
      };
      if (on) row.paidOn = on;
      if (overdue) {
        // Until when a payment counts for it, and a payment of exactly its amount that did not:
        // made after that day, or taken by an older return (one no return took first).
        row.countsUntil = addDays(p.paymentDeadline, IVA_PAY_GRACE_DAYS);
        const same = spent.filter((x) => x.amount === p.payment && x.date > p.end);
        const s = same.find((x) => !x.usedBy) || same[0];
        if (s) row.samePayment = { date: s.date, takenBy: s.usedBy ? { start: s.usedBy.start, end: s.usedBy.end } : null };
      }
      previous.push(row);
    }
    const toPay = [...previous.filter((p) => !p.paid), current]
      .filter((p) => p.payment > 0)
      .map((p) => ({ start: p.start, end: p.end, amount: p.payment, paymentDeadline: p.paymentDeadline }));
    const totalDue = toPay.reduce((s, p) => s + p.amount, 0);
    return {
      start: cur.start, end: cur.end, charged: totals.charged, deductible: totals.deductible, due: totals.due,
      filingDeadline: cur.filingDeadline, paymentDeadline: cur.paymentDeadline, deadline: cur.filingDeadline,
      byRate: totals.byRate, carryIn: current.carryIn, payment: current.payment, carryOut: current.carryOut,
      previous, toPay, totalDue, credits: listed.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0)),
    };
  }

  // How much more to put in the IVA envelope to cover every unpaid period.
  function ivaSetAside(iva, envelopeAvailableCents) {
    const owed = iva.totalDue !== undefined ? iva.totalDue : iva.due || 0;
    return { setAsideMore: Math.max(0, owed - (envelopeAvailableCents || 0)) };
  }

  // ---- profit ----
  // Accrual by document date, net of IVA, from the Moloni documents only:
  // sale invoices and purchase invoices, less credit notes. Every sale is
  // invoiced in Moloni, so Shopify payouts would count the same revenue twice.
  // Receipts are cash, so ignored.
  //
  // Shopify is reported separately as a cash view, from document totals (with
  // IVA). A payout's total is what reached the bank, already net of fees and
  // refunds, which also come as their own documents. So:
  //   net     = sum of payouts (a negative payout stays negative)
  //   fees    = sum of fees
  //   refunds = sum of refunds
  //   sales   = net + fees + refunds, the gross before fees and refunds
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
      if (d.source === 'shopify') {
        const row = shop.get(mo);
        const total = Number(d.total) || 0;
        if (row && d.kind === 'payout') row.net += total;
        else if (row && d.kind === 'fee') row.fees += Math.abs(total);
        else if (row && d.kind === 'refund') row.refunds += Math.abs(total);
        continue;
      }
      let rev = 0;
      let cost = 0;
      if (d.kind === 'sale_invoice') rev = net;
      else if (d.kind === 'purchase_invoice') cost = net;
      else if (d.kind === 'sale_credit_note') rev = -Math.abs(net);
      else if (d.kind === 'purchase_credit_note') cost = -Math.abs(net);
      else continue;
      if (mrow.has(mo)) add(mrow.get(mo), rev, cost);
      const q = quarterOf(mo);
      if (qrow.has(q)) add(qrow.get(q), rev, cost);
    }
    const shopMonths = [...shop.values()].map((r) => ({ ...r, sales: r.net + r.fees + r.refunds }));
    const total = shopMonths.reduce((t, r) => ({ sales: t.sales + r.sales, fees: t.fees + r.fees, refunds: t.refunds + r.refunds, net: t.net + r.net }),
      { sales: 0, fees: 0, refunds: 0, net: 0 });
    return {
      months: [...mrow.values()],
      quarters: [...qrow.values()],
      shopify: { months: shopMonths, total },
    };
  }

  // ---- cash: runway and forecast ----
  const onBudgetAccounts = (b) => (b.accounts || []).filter((a) => !a.offBudget);

  function cashOnBudget(b, today) {
    return onBudgetAccounts(b).reduce((s, a) => s + budget().accountBalance(b, a.id, today), 0);
  }

  // Money leaving the budget for an off-budget account (a loan repayment, or
  // savings moved off budget) is outflow, as in the forecast. Transfers between
  // two budget accounts are not, and neither is money arriving from an
  // off-budget account (a loan drawdown is not negative burn).
  const leavesBudget = (b, t) => t.amount < 0 && budget().isOnBudget(b, t.accountId) && !budget().isOnBudget(b, t.toAccountId);

  // Cash on the on-budget accounts over the average monthly net outflow of the
  // last 3 complete months. Averaging starts at the first full month after the
  // first real transaction (a partial first month would understate the burn;
  // the starting-balance date is ignored). Adjustments, starting balances and
  // transfers other than money leaving the budget are not outflow.
  function runway(b, today) {
    const cash = cashOnBudget(b, today);
    const thisMonth = monthOf(today);
    const window = [-3, -2, -1].map((d) => shiftMonth(thisMonth, d));
    let first = null;
    for (const t of b.transactions || []) {
      if (!budget().isOnBudget(b, t.accountId) || t.payee === 'Starting balance') continue;
      const mo = monthOf(t.date);
      if (first === null || mo < first) first = mo;
    }
    const counted = first === null ? [] : window.filter((mo) => mo > first);
    const inWindow = new Set(counted);
    let outflow = 0;
    for (const t of b.transactions || []) {
      if (!budget().isOnBudget(b, t.accountId) || !inWindow.has(monthOf(t.date))) continue;
      if (t.payee === 'Starting balance' || t.adjustment) continue;
      if (t.transferId && !leavesBudget(b, t)) continue;
      outflow -= t.amount;
    }
    const avgMonthlyBurn = counted.length ? Math.round(outflow / counted.length) : 0;
    const months = avgMonthlyBurn > 0 ? Math.round((Math.max(0, cash) / avgMonthlyBurn) * 10) / 10 : null;
    // monthsCounted: how many complete months the average is of (0: no burn yet,
    // not "no outflow"); countsFrom: with none yet, the day the first one counts.
    const monthsCounted = counted.length;
    const countsFrom = !monthsCounted && first !== null ? `${shiftMonth(first, 2)}-01` : null;
    return { cash, avgMonthlyBurn, months, monthsCounted, countsFrom };
  }

  // Repayments of the loans tracked on off-budget accounts (account.loan, see
  // loans.js) from `today` to `end`: { date, amount } with amount positive. A
  // loan is repaid from the budget when its last repayment came from a budget
  // account (or none came in yet); one repaid from outside the budget is left
  // out. The monthly payment falls on the day of the month of the last
  // repayment, from the month after it (with none yet, on the day of the start
  // date, after it); a day that has passed this month unpaid is not counted.
  // The last one is only what is left, with the interest at the loan's rate.
  // A month in `covered` ("<account id> YYYY-MM") already has a transfer to
  // the loan in the forecast (scheduled, or entered with a future date), so it
  // is not counted twice.
  // `extras` ("<account id> YYYY-MM" to cents) is what transfers already in the
  // forecast pay into the loan that month: what they add up to above the
  // monthly payment lowers what is owed. `ruleStarts` (account id to the
  // first date of a repeating transfer into it) drops a payment that falls
  // within a month before such a rule starts: the rule replaces it.
  function loanRepayments(b, today, end, covered, extras = new Map(), ruleStarts = new Map()) {
    const out = [];
    for (const a of b.accounts || []) {
      const loan = a && a.loan;
      const payment = loan ? Number(loan.payment) : 0;
      if (!a || !a.offBudget || !Number.isInteger(payment) || payment <= 0) continue;
      // What is owed and the last repayment are as of today; later-dated rows
      // are in the forecast as transfers and their months are in `covered`.
      const txs = (b.transactions || []).filter((t) => t.accountId === a.id && t.date <= today);
      let owed = -txs.reduce((s, t) => s + (Number(t.amount) || 0), 0);
      if (!(owed > 0)) continue;
      let last = null;
      for (const t of txs) {
        if (!(t.amount > 0) || t.adjustment || t.payee === 'Starting balance') continue;
        if (!last || t.date > last.date) last = t;
      }
      if (last && !(last.transferId && budget().isOnBudget(b, last.toAccountId))) continue;
      const anchor = last ? last.date : loan.startDate || txs.map((t) => t.date).sort()[0];
      if (!anchor || !ISO_DAY.test(anchor)) continue;
      const day = Number(anchor.slice(8, 10));
      const rate = Number(loan.rate) || 0;
      let month = last ? shiftMonth(monthOf(last.date), 1) : monthOf(anchor);
      if (month < monthOf(today)) month = monthOf(today);
      for (let guard = 0; owed > 0 && guard < 60; guard++, month = shiftMonth(month, 1)) {
        const date = `${month}-${pad(Math.min(day, Number(lastDayOf(month).slice(8))))}`;
        if (date > end) break;
        if (date < today && covered.has(`${a.id} ${month}`)) owed = Math.max(0, owed - (extras.get(`${a.id} ${month}`) || 0)); // paid later this month
        if (date < today || (!last && date <= anchor)) continue;
        const interest = Math.round((owed * rate) / 1200);
        const pay = Math.min(owed + interest, payment);
        // A month with a transfer already in the forecast lowers what is owed by
        // what that transfer pays in, not by the full payment.
        const entered = extras.get(`${a.id} ${month}`) || 0;
        owed = Math.max(0, owed + interest - (covered.has(`${a.id} ${month}`) ? entered : pay));
        const start = ruleStarts.get(a.id);
        const replaced = start && start > date && start < `${shiftMonth(month, 1)}-${pad(Math.min(day, Number(lastDayOf(shiftMonth(month, 1)).slice(8))))}`;
        if (!covered.has(`${a.id} ${month}`) && !replaced) out.push({ date, amount: pay });
      }
    }
    return out;
  }

  // Daily projected balance for `days` days starting today. Scheduled items
  // (repeating transfers too), transactions already entered with a future
  // date, repayments of tracked loans (loanRepayments), open sales invoices (on
  // their due date, overdue ones a week from today) and open bills (on their
  // due date, overdue ones today: they are still owed). An invoice without a
  // due date is due 30 days after its date. Documents in `linkedDocIds` are
  // already paid and left out. Transfers count where they move cash on budget
  // accounts: money leaving for an off-budget account lowers the balance,
  // transfers between budget accounts cancel out, and a loan drawdown is cash
  // in (this is a balance, not a burn rate).
  function forecast(b, docs, { days = 90, today, linkedDocIds } = {}) {
    const end = addDays(today, days - 1);
    const delta = new Map();
    const put = (date, cents) => {
      if (!cents) return;
      if (date < today) date = today;
      if (date > end) return;
      delta.set(date, (delta.get(date) || 0) + cents);
    };
    // Months that already have a transfer into an account: "<account id> YYYY-MM".
    const covered = new Set();
    const extras = new Map(); // one-off extra payments into a loan, on top of its monthly one
    const ruleStarts = new Map();
    const loanPayment = (id) => {
      const a = (b.accounts || []).find((x) => x.id === id);
      const p = a && a.loan ? Number(a.loan.payment) : 0;
      return p > 0 ? p : 0;
    };
    // The entered transfer is the month's cash, so it covers the month; what it
    // adds up to above the monthly payment is an extra that lowers what is owed.
    const cover = (id, date, amount) => {
      const key = `${id} ${monthOf(date < today ? today : date)}`;
      covered.add(key);
      if (loanPayment(id)) extras.set(key, (extras.get(key) || 0) + amount);
    };
    for (const t of b.transactions || []) {
      if (t.date <= today) continue;
      if (t.transferId && t.amount > 0) cover(t.accountId, t.date, t.amount);
      if (budget().isOnBudget(b, t.accountId)) put(t.date, t.amount);
    }
    for (const u of budget().upcoming(b, '0000-01-01', end)) {
      if (u.kind === 'transfer') {
        cover(u.toAccountId, u.date, Math.abs(u.amount));
        if (!u.once && u.first && (!ruleStarts.has(u.toAccountId) || u.date < ruleStarts.get(u.toAccountId))) ruleStarts.set(u.toAccountId, u.date);
        const from = budget().isOnBudget(b, u.accountId);
        const to = budget().isOnBudget(b, u.toAccountId);
        if (from && !to) put(u.date, u.amount);
        else if (!from && to) put(u.date, -u.amount);
      } else if (budget().isOnBudget(b, u.accountId)) {
        put(u.date, u.amount);
      }
    }
    for (const r of loanRepayments(b, today, end, covered, extras, ruleStarts)) put(r.date, -r.amount);
    for (const r of owedToYou(docs, today, { linkedDocIds }).rows) if (r.dueDate) put(r.overdue ? addDays(today, 7) : r.dueDate, r.outstanding);
    for (const r of billsToPay(docs, today, { linkedDocIds }).rows) if (r.dueDate) put(r.overdue ? today : r.dueDate, -r.outstanding);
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

  // Pure functions of one value, remembered: a bank import asks about the same
  // names, numbers and NIFs for every row.
  function remember(fn, limit = 20000) {
    const cache = new Map();
    return (key) => {
      if (cache.has(key)) return cache.get(key);
      if (cache.size >= limit) cache.clear();
      const value = fn(key);
      cache.set(key, value);
      return value;
    };
  }

  // The words of a party's name that must all appear in the bank text, or null
  // when the name is too short to tell anyone apart.
  const nameTokens = remember((name) => {
    const tokens = norm(name).split(' ').filter((t) => t.length >= 2 && !NAME_NOISE.has(t));
    return !tokens.length || tokens.join('').length < 3 ? null : tokens;
  });
  // A name that tells its party apart in bank text: { key (partyName's), tokens }, or null
  // when it is generic or too short.
  const nameEntry = remember((name) => {
    const key = nameOf(name);
    const tokens = key ? nameTokens(name) : null;
    return tokens ? { key, tokens } : null;
  });

  // "FT 26/101" matches "FT26/101" (spaces and separators are optional) but not
  // inside a longer number such as "FT 26/1011". The pattern for a number, or
  // null when it is too short to look for.
  const numberPattern = remember((number) => {
    const chars = String(number || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (chars.length < 3) return null;
    return new RegExp(`(^|[^a-z0-9])${chars.split('').join('[^a-z0-9]*')}($|[^a-z0-9])`);
  });

  const nifOf = remember((nif) => String(nif || '').replace(/\D/g, ''));
  const nifDigits = (party) => nifOf(party && party.nif);

  // Everything about the documents that does not depend on the bank row, worked
  // out once: the open invoices and bills that can be suggested, each party's
  // NIF digits, name words and number pattern, and every NIF the documents know.
  // matcher(tx) then suggests documents for one row: a row's NIFs are its runs
  // of digits, so a NIF counts only as a whole number (not inside a longer one).
  // Documents already linked to a transaction are never suggested: the set given
  // here, or one given to a call, matcher(tx, { linkedDocIds }), which replaces
  // it for that call (so one matcher serves a whole import while rows are
  // linked). Either way the answer is matchInvoice(tx, docs, { linkedDocIds }).
  //
  // An invoice that open credit notes reduce (as Owed to you and Bills to pay
  // show it) also matches what is left after them: the credit is taken off as
  // openRows does, at `today` (by default every dated invoice counts as due).
  // matcher.nets(id) is true for the documents that share a credit note that
  // way: taking one of them out can change what is left of the others.
  function invoiceMatcher(docs, { windowDays = 10, linkedDocIds, today = '9999-12-31' } = {}) {
    const allNifs = new Set();
    const sides = { sale_invoice: [], purchase_invoice: [] };
    // Every party with a name that tells it apart (generic ones never count), by the
    // first of its name words ({ key, tokens }), and the NIFs seen with each name key
    // (a NIF, or a Set of them when there are several).
    const namedBy = new Map();
    const nameNifs = new Map();
    const noteSides = new Set();
    for (const d of live(docs)) {
      const nif = nifDigits(d.party);
      if (nif.length >= 5) allNifs.add(nif);
      const p = d.party;
      const e = p && p.name ? nameEntry(String(p.name)) : null;
      if (e) {
        const seen = nameNifs.get(e.key);
        if (seen === undefined) {
          nameNifs.set(e.key, nif.length >= 5 ? nif : '');
          if (!namedBy.has(e.tokens[0])) namedBy.set(e.tokens[0], []);
          namedBy.get(e.tokens[0]).push(e);
        } else if (nif.length >= 5 && seen !== nif) {
          if (seen instanceof Set) seen.add(nif);
          else nameNifs.set(e.key, seen ? new Set([seen, nif]) : nif);
        }
      }
      if ((d.kind === 'sale_credit_note' || d.kind === 'purchase_credit_note') && (d.status === 'open' || d.status === 'partial')) {
        noteSides.add(d.kind === 'sale_credit_note' ? 'sale_invoice' : 'purchase_invoice');
      }
      if ((d.kind !== 'sale_invoice' && d.kind !== 'purchase_invoice') || (d.status !== 'open' && d.status !== 'partial')) continue;
      const outstanding = (d.total || 0) - (d.paid_amount || 0);
      if (!(outstanding > 0)) continue;
      const party = d.party || {};
      const tokens = party.name ? nameTokens(party.name) : null;
      sides[d.kind].push({
        d, outstanding, nif, tokens,
        own: { key: e ? e.key : '', tokens: new Set(tokens || []) },
        number: numberPattern(d.number),
        dates: [['due date', d.due_date], ['invoice date', d.date]].filter((x) => x[1]),
      });
    }
    const nameHasNif = (key, nif) => {
      const seen = nameNifs.get(key);
      return seen === nif || (seen instanceof Set && seen.has(nif));
    };
    // Credit notes: each open one with the open invoices of the same party, in the order
    // openRows takes credit off them. What is left of each invoice depends on which of
    // these are linked, so it is worked out per set of linked members, and remembered.
    const nets = new Set();
    const netting = { sale_invoice: null, purchase_invoice: null };
    for (const kind of noteSides) {
      const { rows, credits } = openDocs(docs, kind, today, null);
      const byDoc = new Map(sides[kind].map((c) => [c.d, c]));
      const plan = [];
      for (const c of credits) {
        const own = rows.filter((r) => sameParty(c.d.party, r.party)).map((r) => byDoc.get(r._d)).filter(Boolean);
        if (!own.length) continue;
        plan.push({ d: c.d, open: c.open, rows: own });
        nets.add(c.d.id);
        for (const r of own) nets.add(r.d.id);
      }
      const members = [...new Set(plan.flatMap((c) => [c.d.id, ...c.rows.map((r) => r.d.id)]))];
      netting[kind] = plan.length ? { plan, members, cache: new Map() } : null;
    }
    // What is left of each credited candidate when `linked` are linked: Map candidate ->
    // { left, notes }, only for those a credit note reduces.
    function netted(kind, linked) {
      const n = netting[kind];
      if (!n) return null;
      const sig = linked ? n.members.filter((id) => linked.has(id)).join('\n') : '';
      if (n.cache.has(sig)) return n.cache.get(sig);
      const out = new Map();
      // A linked bill still takes its supplier's credit (see openDocs); it is not a candidate.
      const absorbs = linkedTakesCredit(kind);
      for (const c of n.plan) {
        if (linked && linked.has(c.d.id)) continue;
        let rest = c.open;
        const takers = absorbs && linked ? [...c.rows.filter((r) => linked.has(r.d.id)), ...c.rows.filter((r) => !linked.has(r.d.id))] : c.rows;
        for (const r of takers) {
          if (rest <= 0) break;
          if (linked && linked.has(r.d.id) && !absorbs) continue;
          const was = out.get(r) || { left: r.outstanding, notes: [] };
          if (was.left <= 0) continue;
          const used = Math.min(rest, was.left);
          out.set(r, { left: was.left - used, notes: [...was.notes, c.d.number || 'a credit note'] });
          rest -= used;
        }
      }
      if (linked) for (const r of [...out.keys()]) if (linked.has(r.d.id)) out.delete(r);
      if (n.cache.size >= 1000) n.cache.clear();
      n.cache.set(sig, out);
      return out;
    }
    // The candidates of each side by amount: "an amount no other candidate shares"
    // counts only those not linked.
    const byAmount = {};
    for (const [kind, list] of Object.entries(sides)) {
      const m = new Map();
      for (const c of list) {
        if (!m.has(c.outstanding)) m.set(c.outstanding, []);
        m.get(c.outstanding).push(c);
      }
      byAmount[kind] = m;
    }

    // Suggest open invoices for a bank row. A suggestion needs identity evidence
    // (NIF, client name or invoice number) or an amount no other candidate on
    // that side shares (the whole outstanding, or what is left after credit
    // notes). Another known party's NIF in the text counts against it, and so
    // does another known party's name (CO-7: a supplier's refund is not a
    // client's payment) unless the document's own NIF or number is there too;
    // a name inside the document's own party name is not another party. A tie
    // at the top suggests nothing.
    function matcher(tx, call) {
      const amount = Number(tx && tx.amount) || 0;
      if (!amount) return [];
      const linked = call && call.linkedDocIds != null ? call.linkedDocIds : linkedDocIds;
      const isLinked = (c) => !!linked && linked.has(c.d.id);
      const kind = amount > 0 ? 'sale_invoice' : 'purchase_invoice';
      const raw = `${tx.payee || ''} ${tx.memo || ''}`;
      const text = norm(raw);
      const words = new Set(text.split(' '));
      const lower = raw.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      const runs = new Set(raw.match(/\d+/g) || []);
      const knownInText = [...runs].filter((n) => allNifs.has(n));
      const namesInText = [];
      for (const w of words) for (const e of namedBy.get(w) || []) if (e.tokens.every((t) => words.has(t))) namesInText.push(e);
      const net = netted(kind, linked);
      const want = Math.abs(amount);
      let sameAmount = (byAmount[kind].get(want) || []).filter((c) => !isLinked(c)).length;
      if (net) for (const v of net.values()) if (v.left === want) sameAmount++;
      const txMs = toMs(tx.date);
      const out = [];
      for (const c of sides[kind]) {
        if (isLinked(c)) continue;
        const { d, outstanding, nif, tokens, own, number, dates: dated } = c;
        let score = 0;
        const why = [];
        const left = net && net.get(c);
        const exact = outstanding === want || (!!left && left.left === want);
        if (outstanding === want) { score += 50; why.push('exact amount'); }
        else if (exact) { score += 50; why.push(`exact amount less credit note${left.notes.length > 1 ? 's' : ''} ${left.notes.join(', ')}`); }
        const dates = dated.map(([label, date]) => ({ label, date, dist: Math.abs(Math.round((txMs - toMs(date)) / DAY)) }))
          .sort((a, c) => a.dist - c.dist);
        const near = dates[0];
        if (near && near.dist <= windowDays) {
          score += 20;
          why.push(`${near.dist} day${near.dist === 1 ? '' : 's'} from the ${near.label} (${near.date})`);
        }
        let identity = false;
        const nifHit = nif.length >= 5 && runs.has(nif);
        const numberHit = !!number && number.test(lower);
        if (nifHit) { score += 40; identity = true; why.push('NIF in the description'); }
        else if (tokens && tokens.every((t) => words.has(t))) { score += 25; identity = true; why.push('client name in the description'); }
        if (numberHit) { score += 30; identity = true; why.push('invoice number in the description'); }
        if (knownInText.some((other) => other !== nif)) { score -= 100; why.push('NIF of a different party in the description'); }
        if (!nifHit && !numberHit && namesInText.some((e) => e.key !== own.key && !(nif.length >= 5 && nameHasNif(e.key, nif)) && !e.tokens.every((t) => own.tokens.has(t)))) {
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
    matcher.nets = (id) => nets.has(id);
    return matcher;
  }

  // One bank row: invoiceMatcher(docs, opts)(tx). To match many rows against
  // the same documents, make the matcher once and call it per row.
  function matchInvoice(tx, docs, opts = {}) {
    if (!(Number(tx && tx.amount) || 0)) return [];
    return invoiceMatcher(docs, opts || {})(tx);
  }

  // ---- starter template for the welcome guide ----
  const businessStarter = [
    { group: 'Negócio', blurb: 'Vendas, fornecedores e envios', envelopes: ['🧾 Faturação', '📦 Fornecedores', '🚚 Envios'] },
    { group: 'Ferramentas e serviços', blurb: 'Software e contabilidade', envelopes: ['💻 Software', '🧮 Contabilista'] },
    { group: 'Impostos e contribuições', blurb: 'O que reservar para o Estado', envelopes: ['🏛️ Segurança Social', '🧾 IVA a entregar', '📑 IRC'] },
    { group: 'Pessoas', blurb: 'Quem trabalha consigo', envelopes: ['👥 Salários'] },
  ];

  const api = { owedToYou, billsToPay, ivaPeriod, ivaSetAside, profit, runway, forecast, matchInvoice, invoiceMatcher, businessStarter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Finance = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
