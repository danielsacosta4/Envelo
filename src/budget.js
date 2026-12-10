// Envelope budgeting core. Pure functions over a plain data object so the
// math can be tested without a browser. All money is integer cents.
//
// Model:
//   - Income transactions (no envelope) fill "Ready to Assign".
//   - Assignments move Ready to Assign into an envelope for a given month.
//   - Spending transactions draw an envelope down (stored as negative cents).
//   - An envelope's available balance is everything assigned to it plus all
//     of its activity, up to and including the month being viewed. Unspent
//     money rolls over automatically; nothing ever resets.

(function (root) {
  const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
  const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  // A new date (a transaction, a reconciliation, a rule's next date) must
  // have a year in this range, like realDate() and the server's CRM dates. A
  // date field takes a year like 0226, and one such transaction upset every
  // month's figures. Data already saved is loaded as it is.
  const YEAR_MIN = 1900;
  const YEAR_MAX = 2200;
  // Amounts the server saves: |cents| <= 1e13 (100,000,000,000.00). Refused at
  // entry, so a typo with one zero too many cannot make the budget unsaveable.
  const MAX_CENTS = 1e13;
  function checkCents(cents) {
    if (Math.abs(cents) > MAX_CENTS) throw new Error('That amount is too large: Envelo takes up to 100,000,000,000.00.');
  }
  function checkYear(date) {
    const year = Number(String(date).slice(0, 4));
    if (!(year >= YEAR_MIN && year <= YEAR_MAX)) throw new Error(`Year must be between ${YEAR_MIN} and ${YEAR_MAX}.`);
  }

  const newId = () =>
    (globalThis.crypto && globalThis.crypto.randomUUID)
      ? globalThis.crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36);

  const monthOf = (date) => date.slice(0, 7);
  const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  function create() {
    return { version: 1, currency: 'EUR', accounts: [], envelopes: [], transactions: [], assignments: {}, recurring: [], hiddenGroups: [], goals: [], groupColors: {}, payeeRules: [] };
  }

  // Older budgets have no accounts. Put their transactions in one "Main account".
  function ensureAccounts(b) {
    if (!Array.isArray(b.accounts)) b.accounts = [];
    if (!Array.isArray(b.recurring)) b.recurring = [];
    if (!Array.isArray(b.hiddenGroups)) b.hiddenGroups = [];
    if (!Array.isArray(b.goals)) b.goals = [];
    if (!b.groupColors || typeof b.groupColors !== 'object' || Array.isArray(b.groupColors)) b.groupColors = {};
    if (!Array.isArray(b.payeeRules)) b.payeeRules = [];
    if (b.transactions.some((t) => !t.accountId)) {
      const main = b.accounts[0] || addAccount(b, { name: 'Main account' });
      for (const t of b.transactions) if (!t.accountId) t.accountId = main.id;
    }
    return b;
  }

  function addEnvelope(b, { name, group, goal, target, parentId }) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Envelope needs a name.');
    let t = target ? normalizeTarget(target) : null;
    if (!t && goal != null && goal !== '') t = normalizeTarget({ type: 'balance', amount: Number(goal) });
    const env = {
      id: newId(),
      name: clean,
      group: String(group || '').trim() || 'General',
      target: t,
    };
    if (parentId) {
      const parent = checkParent(b, env, parentId);
      env.parentId = parent.id;
      env.group = parent.group;
      // Right after the parent's last sub-envelope.
      let at = b.envelopes.indexOf(parent);
      b.envelopes.forEach((e, i) => { if (e.parentId === parent.id) at = i; });
      b.envelopes.splice(at + 1, 0, env);
      return env;
    }
    b.envelopes.push(env);
    return env;
  }

  // Sub-envelopes: one level deep. A sub-envelope lives in its parent's group.
  function checkParent(b, env, parentId) {
    const parent = b.envelopes.find((e) => e.id === parentId);
    if (!parent) throw new Error('Unknown parent envelope.');
    if (parent.id === env.id) throw new Error('An envelope cannot be inside itself.');
    if (parent.parentId) throw new Error('Sub-envelopes cannot have their own sub-envelopes.');
    if (b.envelopes.some((e) => e.parentId === env.id)) throw new Error('This envelope has sub-envelopes, so it cannot go inside another.');
    return parent;
  }

  function childrenOf(b, id) {
    return b.envelopes.filter((e) => e.parentId === id);
  }

  // Targets
  //   monthly   { amount, until? }      set aside `amount` every month (until a month, optional)
  //   weekly    { amount, weekday }     set aside `amount` for each weekday 0-6 (0 = Sunday) in the month
  //   refill    { amount }              top the envelope up to `amount` every month
  //   balance   { amount }              have `amount` in the envelope, no deadline
  //   byDate    { amount, date }        have `amount` by `date` (YYYY-MM), spread over the months left
  //   repeating { amount, every, next } a bill of `amount` due every `every` months, next due `next`
  //   percent   { percent }             set aside `percent`% of the month's income (0 < p <= 100, 2 decimals)
  // Shortfalls from earlier months are spread over the months left, so a skipped
  // month raises what later months ask for.
  const TARGET_TYPES = ['monthly', 'weekly', 'refill', 'balance', 'byDate', 'repeating', 'percent'];

  // Percent as a number with at most 2 decimals, or null when it is not valid.
  function validPercent(v) {
    let p = v;
    if (typeof v === 'string') p = /^\d+(\.\d{1,2})?$/.test(v) ? Number(v) : NaN;
    if (typeof p !== 'number' || !Number.isFinite(p) || p > 100) return null;
    const cents = Math.round(p * 100);
    if (cents <= 0 || Math.abs(p * 100 - cents) > 1e-7) return null;
    return cents / 100;
  }

  function normalizeTarget(t) {
    if (!t || !TARGET_TYPES.includes(t.type)) throw new Error('Pick a target type.');
    if (t.type === 'percent') {
      const percent = validPercent(t.percent);
      if (percent === null) throw new Error('Percent must be above 0 and at most 100, with up to 2 decimals.');
      return { type: 'percent', percent };
    }
    const amount = Number(t.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw new Error('Target amount must be greater than zero.');
    const out = { type: t.type, amount };
    if (t.type === 'monthly' && t.until) {
      if (!MONTH_RE.test(t.until)) throw new Error('Until must be a month.');
      out.until = t.until;
    }
    if (t.type === 'weekly') {
      const wd = Number(t.weekday);
      if (!Number.isInteger(wd) || wd < 0 || wd > 6) throw new Error('Pick a day of the week.');
      out.weekday = wd;
    }
    if (t.type === 'byDate') {
      if (!MONTH_RE.test(t.date || '')) throw new Error('Pick the month you want to reach the target.');
      out.date = t.date;
    }
    if (t.type === 'repeating') {
      const every = Number(t.every);
      if (!Number.isInteger(every) || every < 1 || every > 120) throw new Error('Repeat every 1 to 120 months.');
      if (!MONTH_RE.test(t.next || '')) throw new Error('Pick the month the bill is next due.');
      out.every = every;
      out.next = t.next;
    }
    return out;
  }

  function setTarget(b, envId, target) {
    const env = b.envelopes.find((e) => e.id === envId);
    if (!env) throw new Error('Unknown envelope.');
    env.target = target ? normalizeTarget(target) : null;
    delete env.goal;
  }

  const monthsBetween = (a, b) => {
    const [ay, am] = a.split('-').map(Number);
    const [by, bm] = b.split('-').map(Number);
    return (by - ay) * 12 + (bm - am);
  };

  function weekdaysInMonth(month, weekday) {
    const [y, m] = month.split('-').map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    let n = 0;
    for (let d = 1; d <= days; d++) if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === weekday) n++;
    return n;
  }

  // Next due month on or after `month` for a repeating bill.
  function nextDue(t, month) {
    let due = t.next;
    while (due < month) due = shiftMonth(due, t.every);
    return due;
  }

  // Income for `month` that a percent-of-income target is worked out from:
  // money in that is not a starting balance, a reconciliation adjustment or a
  // transfer of any kind. Unlike the Reports page (report()), a loan drawdown
  // from an off-budget account is not income here.
  function monthIncome(b, month) {
    let sum = 0;
    for (const t of b.transactions) {
      if (monthOf(t.date) !== month || t.envelopeId) continue;
      if (t.transferId || !countsAsIncome(b, t) || t.payee === 'Starting balance' || t.adjustment) continue;
      sum += t.amount;
    }
    return sum;
  }

  // Plain-text description of a target. `opts`: money(cents) formatter,
  // fmtMonth(YYYY-MM), weekdays[], plus monthAmount / due from envelopeStatus.
  function targetText(t, opts = {}) {
    const money = opts.money || ((c) => (c / 100).toFixed(2));
    const fm = opts.fmtMonth || ((m) => m);
    const days = opts.weekdays || ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    if (t.type === 'percent') {
      return `${t.percent}% of income${opts.monthAmount != null ? ` (${money(opts.monthAmount)} this month)` : ''}`;
    }
    const amt = money(t.amount);
    switch (t.type) {
      case 'monthly': return `${amt} every month${t.until ? ` until ${fm(t.until)}` : ''}`;
      case 'weekly': return `${amt} every ${days[t.weekday]}${opts.monthAmount != null ? ` (${money(opts.monthAmount)} this month)` : ''}`;
      case 'refill': return `Refill up to ${amt}`;
      case 'balance': return `Have ${amt}`;
      case 'byDate': return `Have ${amt} by ${fm(t.date)}`;
      case 'repeating': return `${amt} every ${t.every === 1 ? 'month' : `${t.every} months`}, due ${fm(opts.due || t.next)}`;
      default: return '';
    }
  }

  // What the target asks for this month, given the envelope's balance at the
  // start of the month (carryover) and what is assigned this month.
  function targetNeed(t, month, carryover, assigned, income = 0) {
    const ceilDiv = (a, n) => Math.ceil(a / n);
    switch (t.type) {
      case 'monthly': {
        if (t.until && month > t.until) return { needed: 0, monthAmount: 0 };
        return { needed: Math.max(0, t.amount - assigned), monthAmount: t.amount };
      }
      case 'percent': {
        // Integer maths on hundredths of a percent, rounded half up to the cent.
        const monthAmount = Math.max(0, Math.round((income * Math.round(t.percent * 100)) / 10000));
        return { needed: Math.max(0, monthAmount - assigned), monthAmount };
      }
      case 'weekly': {
        const monthAmount = t.amount * weekdaysInMonth(month, t.weekday);
        return { needed: Math.max(0, monthAmount - assigned), monthAmount };
      }
      case 'refill':
      case 'balance':
        return { needed: Math.max(0, t.amount - carryover - assigned), monthAmount: null };
      case 'byDate':
      case 'repeating': {
        const due = t.type === 'byDate' ? t.date : nextDue(t, month);
        const monthsLeft = Math.max(1, monthsBetween(month, due) + 1);
        const missing = Math.max(0, t.amount - carryover);
        const perMonth = ceilDiv(missing, monthsLeft);
        return { needed: Math.max(0, perMonth - assigned), monthAmount: perMonth, due };
      }
      default:
        return { needed: 0, monthAmount: null };
    }
  }

  function removeEnvelope(b, id) {
    if (b.transactions.some((t) => t.envelopeId === id)) {
      throw new Error("Move or delete this envelope's transactions first.");
    }
    deleteEnvelope(b, id, null);
  }

  // Carry overspending: in a month that carries, what is below zero at the end
  // of the month starts the next month in the envelope, instead of coming off
  // next month's Ready to Assign (Actual's per-month "rollover overspending").
  // 0.4.0 kept one flag for every month, `carryOverspending: true`, and it
  // still means that. The envelope dialog records months instead, so ticking
  // or unticking the box never changes a month before the one on screen:
  // `carryRanges: [{ from, until }]`, months YYYY-MM, both included; no `from`
  // is since the first month, no `until` is from then on. When `carryRanges`
  // is there it decides.
  function carryRangeAt(env, month) {
    const ranges = env.carryRanges;
    if (!Array.isArray(ranges)) return env.carryOverspending ? {} : null;
    for (const r of ranges) {
      if (r && typeof r === 'object' && (!r.from || r.from <= month) && (!r.until || month <= r.until)) return r;
    }
    return null;
  }
  function carriesIn(env, month) {
    return !!carryRangeAt(env, month);
  }
  // The months around `month` that carry, for the envelope dialog: `from` is
  // the budget's first month for the 0.4.0 flag; null if `month` does not carry.
  function carrySpan(b, env, month) {
    const r = carryRangeAt(env, month);
    if (!r) return null;
    const first = firstMonth(b);
    return { from: r.from || (first && first < month ? first : month), until: r.until || null };
  }

  // Carry overspending, or stop, from `month` on. Earlier months keep theirs.
  function setCarryFrom(env, month, on) {
    if (!MONTH_RE.test(month)) throw new Error('Bad month.');
    if (carriesIn(env, month) === on) return;
    const [y, mo] = month.split('-').map(Number);
    const before = mo === 1 ? `${String(y - 1).padStart(4, '0')}-12` : `${month.slice(0, 5)}${String(mo - 1).padStart(2, '0')}`;
    const after = (m) => (m.endsWith('-12') ? `${String(Number(m.slice(0, 4)) + 1).padStart(4, '0')}-01` : `${m.slice(0, 5)}${String(Number(m.slice(5)) + 1).padStart(2, '0')}`);
    const old = Array.isArray(env.carryRanges) ? env.carryRanges : env.carryOverspending ? [{}] : [];
    const ranges = [];
    for (const r of old) {
      if (!r || typeof r !== 'object' || (r.from && r.from >= month)) continue;
      const until = r.until && r.until < month ? r.until : before;
      if (!MONTH_RE.test(until)) continue;
      ranges.push(r.from ? { from: r.from, until } : { until });
    }
    if (on) ranges.push({ from: month });
    ranges.sort((p, q) => ((p.from || '') < (q.from || '') ? -1 : (p.from || '') > (q.from || '') ? 1 : 0));
    const kept = [];
    for (const r of ranges) {
      const last = kept[kept.length - 1];
      if (!last || (last.until && r.from && r.from > after(last.until))) kept.push(r);
      else if (last.until && (!r.until || r.until > last.until)) {
        if (r.until) last.until = r.until; else delete last.until;
      }
    }
    if (kept.length === 1 && !kept[0].from && !kept[0].until) {
      delete env.carryRanges;
      env.carryOverspending = true;
    } else if (!kept.length) {
      delete env.carryRanges;
      env.carryOverspending = false;
    } else {
      env.carryRanges = kept;
      delete env.carryOverspending;
    }
  }

  //   parentId: undefined keeps it, null or '' makes it a top-level envelope
  //   carryOverspending with `month` (the month on screen): from that month
  //   on; without `month`, every month, as in 0.4.0.
  function updateEnvelope(b, id, { name, group, carryOverspending, hidden, parentId, month }) {
    const env = b.envelopes.find((e) => e.id === id);
    if (!env) throw new Error('Unknown envelope.');
    if (month !== undefined && !MONTH_RE.test(month)) throw new Error('Bad month.');
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Envelope needs a name.');
    const newGroup = String(group || '').trim() || 'General';
    if (parentId !== undefined) {
      if (parentId) {
        const parent = checkParent(b, env, parentId);
        if (env.parentId !== parent.id) {
          env.parentId = parent.id;
          env.group = parent.group;
          placeAfterFamily(b, env, parent);
        }
      } else if (env.parentId) {
        delete env.parentId;
        env.group = newGroup;
        placeLastInGroup(b, env);
      } else if (env.group !== newGroup) {
        env.group = newGroup;
        placeLastInGroup(b, env);
      }
    } else if (!env.parentId && env.group !== newGroup) {
      env.group = newGroup;
      placeLastInGroup(b, env);
    }
    env.name = clean;
    // Sub-envelopes follow their parent's group.
    if (!env.parentId) for (const c of childrenOf(b, env.id)) c.group = env.group;
    if (carryOverspending !== undefined && month !== undefined) setCarryFrom(env, month, !!carryOverspending);
    else if (carryOverspending !== undefined) {
      delete env.carryRanges;
      env.carryOverspending = !!carryOverspending;
    }
    if (hidden !== undefined) env.hidden = !!hidden;
  }

  function placeAfterFamily(b, env, parent) {
    b.envelopes.splice(b.envelopes.indexOf(env), 1);
    let at = b.envelopes.indexOf(parent);
    b.envelopes.forEach((e, i) => { if (e.parentId === parent.id) at = i; });
    b.envelopes.splice(at + 1, 0, env);
  }

  // Moving an envelope to another group puts it (and its sub-envelopes) at the
  // end of that group, so groups stay together.
  function placeLastInGroup(b, env) {
    const family = [env, ...childrenOf(b, env.id)];
    b.envelopes = b.envelopes.filter((e) => !family.includes(e));
    let at = -1;
    b.envelopes.forEach((e, i) => { if (e.group === env.group) at = i; });
    if (at === -1) b.envelopes.push(...family);
    else b.envelopes.splice(at + 1, 0, ...family);
  }

  // Reordering. Groups show in the order their envelopes first appear, so a
  // group moves as a block. dir: -1 up, 1 down.
  function moveGroup(b, group, dir) {
    const names = groupNames(b);
    const i = names.indexOf(group);
    const j = i + dir;
    if (i === -1 || j < 0 || j >= names.length) return false;
    [names[i], names[j]] = [names[j], names[i]];
    b.envelopes = names.flatMap((n) => b.envelopes.filter((e) => e.group === n));
    return true;
  }

  // Move an envelope up or down among its siblings (same group, same parent).
  // A top-level envelope takes its sub-envelopes with it.
  function moveEnvelope(b, id, dir) {
    const env = b.envelopes.find((e) => e.id === id);
    if (!env) throw new Error('Unknown envelope.');
    const siblings = b.envelopes.filter((e) => e.group === env.group && (e.parentId || null) === (env.parentId || null));
    const i = siblings.indexOf(env);
    const j = i + dir;
    if (j < 0 || j >= siblings.length) return false;
    [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
    const others = b.envelopes.filter((e) => e.group !== env.group);
    let ordered;
    if (env.parentId) {
      const groupEnvs = b.envelopes.filter((e) => e.group === env.group);
      let k = 0;
      ordered = groupEnvs.map((e) => (e.parentId === env.parentId ? siblings[k++] : e));
    } else {
      ordered = siblings.flatMap((e) => [e, ...childrenOf(b, e.id)]);
      // Orphans (parent missing) keep their place at the end.
      for (const e of b.envelopes) if (e.group === env.group && !ordered.includes(e)) ordered.push(e);
    }
    // Put the group back where it was.
    const names = groupNames(b);
    b.envelopes = names.flatMap((n) => (n === env.group ? ordered : others.filter((e) => e.group === n)));
    return true;
  }

  // Delete an envelope. Its transactions and recurring rules move to `moveToId`.
  // Money assigned to it goes back to Ready to Assign.
  function deleteEnvelope(b, id, moveToId) {
    if (!b.envelopes.some((e) => e.id === id)) throw new Error('Unknown envelope.');
    const used = b.transactions.some((t) => t.envelopeId === id)
      || (b.recurring || []).some((r) => r.envelopeId === id);
    if (used) {
      if (!moveToId || moveToId === id || !b.envelopes.some((e) => e.id === moveToId)) {
        throw new Error('Pick an envelope to move its transactions to.');
      }
      for (const t of b.transactions) if (t.envelopeId === id) t.envelopeId = moveToId;
      for (const r of b.recurring || []) if (r.envelopeId === id) r.envelopeId = moveToId;
    }
    b.envelopes = b.envelopes.filter((e) => e.id !== id);
    for (const e of b.envelopes) if (e.parentId === id) delete e.parentId;
    for (const m of Object.keys(b.assignments)) {
      delete b.assignments[m][id];
      if (!Object.keys(b.assignments[m]).length) delete b.assignments[m];
    }
  }

  // kind: 'spend' draws from an envelope; 'income' adds to Ready to Assign.
  // amount: positive integer cents.
  // Accounts

  // offBudget accounts (mortgage, investments, pension) track a balance but
  // never touch Ready to Assign or envelopes.
  function addAccount(b, { name, balance = 0, date, offBudget = false }) {
    if (!Array.isArray(b.accounts)) b.accounts = [];
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Account needs a name.');
    const start = Number(balance) || 0;
    if (!Number.isInteger(start) || Math.abs(start) > 1e13) throw new Error('Starting balance must be an amount.');
    if (date !== undefined && date !== null && date !== '' && !DATE_RE.test(String(date))) throw new Error('Pick the date of the starting balance.');
    const acct = { id: newId(), name: clean, offBudget: !!offBudget, reconciledAt: null, reconciledBalance: null };
    b.accounts.push(acct);
    if (start !== 0) {
      b.transactions.push({
        id: newId(), date: date || todayISO(), payee: 'Starting balance', note: '',
        amount: start, envelopeId: null, accountId: acct.id,
      });
    }
    return acct;
  }

  function updateAccount(b, id, { name }) {
    const acct = (b.accounts || []).find((a) => a.id === id);
    if (!acct) throw new Error('Unknown account.');
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Account needs a name.');
    acct.name = clean;
  }

  function deleteAccount(b, id) {
    if (b.transactions.some((t) => t.accountId === id || t.toAccountId === id)) {
      throw new Error('This account has transactions. Delete or move them first.');
    }
    if ((b.recurring || []).some((r) => r.accountId === id || r.toAccountId === id)) {
      throw new Error('A recurring transaction uses this account. Remove it first.');
    }
    b.accounts = b.accounts.filter((a) => a.id !== id);
  }

  function isOnBudget(b, accountId) {
    const acct = (b.accounts || []).find((a) => a.id === accountId);
    return !acct || !acct.offBudget;
  }

  // Does this transaction add to (or take from) Ready to Assign? Income in an
  // on-budget account does, as does money coming in from an off-budget
  // account. Transfers between two on-budget accounts and anything in an
  // off-budget account do not.
  function countsAsIncome(b, t) {
    if (t.envelopeId || !isOnBudget(b, t.accountId)) return false;
    if (t.transferId && isOnBudget(b, t.toAccountId)) return false;
    return true;
  }

  // Envelope a transfer's on-budget leg needs: only when money leaves the
  // budget for an off-budget account.
  function transferNeedsEnvelope(b, fromId, toId) {
    return isOnBudget(b, fromId) && !isOnBudget(b, toId);
  }

  function accountBalance(b, id, upToDate) {
    return b.transactions
      .filter((t) => t.accountId === id && (!upToDate || t.date <= upToDate))
      .reduce((sum, t) => sum + t.amount, 0);
  }

  // Import checks.
  //
  // A transfer between two of your accounts, imported from two bank files,
  // arrives as money out of one account and money into the other. Unlinked,
  // the money in counts as income (Ready to Assign goes up) while the money
  // out is spending. These find such pairs so they can become one transfer.
  const dayDiff = (a, c) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${c}T00:00:00Z`)) / 86400000;
  const isPlain = (b, t) => !t.transferId && !t.splitId && !t.recurringId && t.payee !== 'Starting balance'
    && t.payee !== 'Reconciliation adjustment' && isOnBudget(b, t.accountId);

  // Candidate pairs among `incoming` and `outgoing` (transactions or rows with
  // accountId, date, amount). Each one is used at most once, closest dates first.
  function matchTransfers(b, incoming, outgoing, days = 4) {
    const pairs = [];
    for (const inT of incoming) {
      for (const outT of outgoing) {
        if (inT.amount <= 0 || outT.amount !== -inT.amount || inT.accountId === outT.accountId) continue;
        const d = dayDiff(inT.date, outT.date);
        if (d <= days) pairs.push({ inT, outT, d });
      }
    }
    pairs.sort((x, y) => x.d - y.d);
    const used = new Set();
    return pairs.filter((p) => {
      if (used.has(p.inT) || used.has(p.outT)) return false;
      used.add(p.inT); used.add(p.outT);
      return true;
    });
  }

  // Pairs already in the budget: [{ outId, inId, amount, outAccountId, inAccountId, outDate, inDate }].
  function findTransferPairs(b, days = 4) {
    const plain = b.transactions.filter((t) => isPlain(b, t));
    return matchTransfers(b, plain.filter((t) => t.amount > 0), plain.filter((t) => t.amount < 0), days)
      .map(({ inT, outT }) => ({ outId: outT.id, inId: inT.id, amount: inT.amount, outAccountId: outT.accountId, inAccountId: inT.accountId, outDate: outT.date, inDate: inT.date }));
  }

  // Turn two existing transactions into the two legs of a transfer.
  function linkTransfer(b, outId, inId) {
    const out = b.transactions.find((t) => t.id === outId);
    const inn = b.transactions.find((t) => t.id === inId);
    if (!out || !inn || out.amount !== -inn.amount || out.accountId === inn.accountId) throw new Error('These do not make a transfer.');
    if (!isOnBudget(b, out.accountId) || !isOnBudget(b, inn.accountId)) throw new Error('Only transfers between budget accounts can be linked.');
    // Linking a row that is already half of a transfer, or one line of a
    // split, would leave its other half or lines behind.
    if (out.transferId || inn.transferId) throw new Error('One of these is already a transfer.');
    if (out.splitId || inn.splitId) throw new Error('A split transaction cannot be linked as a transfer.');
    if (out.amount >= 0) throw new Error('These do not make a transfer.');
    const transferId = newId();
    Object.assign(out, { transferId, toAccountId: inn.accountId, envelopeId: null });
    Object.assign(inn, { transferId, toAccountId: out.accountId, envelopeId: null });
    // Money moved between your own accounts pays no invoice: a link left on
    // either leg would keep that invoice counted as settled.
    delete out.docId;
    delete inn.docId;
  }

  // An account created with today's balance, then given its history from a
  // bank file, counts that history twice: the starting balance already holds
  // it. The fix moves the starting balance to before the first imported row
  // and lowers it by what those rows add up to, so today's balance stays put.
  //   extra: rows about to be imported (not yet in the budget)
  // Returns null when nothing overlaps.
  function startingBalanceOverlap(b, accountId, extra = []) {
    const start = b.transactions
      .filter((t) => t.accountId === accountId && t.payee === 'Starting balance' && !t.transferId)
      .sort((x, y) => (x.date < y.date ? -1 : 1))[0];
    if (!start) return null;
    const imported = b.transactions.filter((t) => t.accountId === accountId && t.id !== start.id
      && String(t.importKey || '').startsWith('bank:') && t.date <= start.date);
    const rows = [...imported, ...extra.filter((t) => t.date <= start.date)];
    if (!rows.length) return null;
    const overlap = rows.reduce((sum, t) => sum + t.amount, 0);
    const first = rows.reduce((d, t) => (t.date < d ? t.date : d), rows[0].date);
    const before = new Date(`${first}T00:00:00Z`);
    before.setUTCDate(before.getUTCDate() - 1);
    return {
      startId: start.id, startDate: start.date, startAmount: start.amount,
      count: rows.length, overlap, newAmount: start.amount - overlap, newDate: before.toISOString().slice(0, 10),
    };
  }

  function fixStartingBalance(b, accountId, extra = []) {
    const o = startingBalanceOverlap(b, accountId, extra);
    if (!o) return null;
    const start = b.transactions.find((t) => t.id === o.startId);
    start.amount = o.newAmount;
    start.date = o.newDate;
    return o;
  }

  // Every transaction in an account, oldest first, with the balance after it.
  function accountRegister(b, id) {
    const rows = b.transactions
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.accountId === id)
      .sort((x, y) => (x.t.date < y.t.date ? -1 : x.t.date > y.t.date ? 1 : x.i - y.i));
    let balance = 0;
    return rows.map(({ t }) => {
      balance += t.amount;
      return { t, balance };
    });
  }

  // Where a transaction given no account goes: the first budget account, made
  // if there is no account at all. An off-budget account only when there is
  // nothing else.
  function defaultAccountId(b) {
    if (!Array.isArray(b.accounts)) b.accounts = [];
    return (b.accounts.find((a) => !a.offBudget) || b.accounts[0] || addAccount(b, { name: 'Main account' })).id;
  }

  // Bring an account in line with the bank. Any difference becomes an
  // adjustment that goes to Ready to Assign, and everything up to `date` is
  // marked reconciled. Returns the adjustment in cents (0 if it matched).
  function reconcileAccount(b, id, bankBalance, date) {
    const acct = (b.accounts || []).find((a) => a.id === id);
    if (!acct) throw new Error('Unknown account.');
    if (!Number.isInteger(bankBalance)) throw new Error('Enter the balance your bank shows.');
    checkCents(bankBalance);
    const day = date || todayISO();
    if (!DATE_RE.test(day)) throw new Error('Date must be YYYY-MM-DD.');
    checkYear(day);
    const diff = bankBalance - accountBalance(b, id, day);
    checkCents(diff);
    if (diff !== 0) {
      b.transactions.push({
        id: newId(), date: day, payee: 'Reconciliation adjustment', note: '',
        amount: diff, envelopeId: null, accountId: id, adjustment: true,
      });
    }
    for (const t of b.transactions) if (t.accountId === id && t.date <= day) t.reconciled = true;
    acct.reconciledAt = day;
    acct.reconciledBalance = bankBalance;
    return diff;
  }

  // Transactions

  // kind: 'spend' draws from an envelope; 'income' adds to Ready to Assign;
  // 'refund' is money in that goes back into an envelope; 'transfer' moves
  // money between two accounts and does not touch the budget.
  // amount: positive integer cents.
  //   noEnvelope: an outflow in a budget account that has no envelope (a
  //     negative starting balance or reconciliation adjustment) stays that way
  //     when edited, instead of having to pick an envelope.
  function buildTransaction(b, { kind, date, payee, amount, envelopeId, note, accountId, toAccountId, noEnvelope = false }) {
    if (!DATE_RE.test(date || '')) throw new Error('Date must be YYYY-MM-DD.');
    checkYear(date);
    const cents = Number(amount);
    if (!Number.isInteger(cents) || cents <= 0) throw new Error('Amount must be greater than zero.');
    checkCents(cents);
    const acctId = accountId || defaultAccountId(b);
    if (!b.accounts.some((a) => a.id === acctId)) throw new Error('Pick an account.');
    const base = {
      date,
      payee: String(payee || '').trim(),
      note: String(note || '').trim(),
      accountId: acctId,
    };
    const onBudget = isOnBudget(b, acctId);
    if (kind === 'income') return [{ ...base, amount: cents, envelopeId: null }];
    if (kind === 'spend') {
      // Off-budget accounts have no envelopes.
      if (!onBudget) return [{ ...base, amount: -cents, envelopeId: null }];
      if (noEnvelope && !envelopeId) return [{ ...base, amount: -cents, envelopeId: null }];
      if (!b.envelopes.some((e) => e.id === envelopeId)) throw new Error('Pick an envelope.');
      return [{ ...base, amount: -cents, envelopeId }];
    }
    if (kind === 'refund') {
      if (!onBudget) return [{ ...base, amount: cents, envelopeId: null }];
      if (!b.envelopes.some((e) => e.id === envelopeId)) throw new Error('Pick an envelope.');
      return [{ ...base, amount: cents, envelopeId }];
    }
    if (kind === 'transfer') {
      if (!toAccountId || toAccountId === acctId || !b.accounts.some((a) => a.id === toAccountId)) {
        throw new Error('Pick a different account to transfer to.');
      }
      const transferId = newId();
      const toName = b.accounts.find((a) => a.id === toAccountId).name;
      const fromName = b.accounts.find((a) => a.id === acctId).name;
      // Money leaving the budget (to an off-budget account) is spending from an envelope.
      let outEnvelope = null;
      if (transferNeedsEnvelope(b, acctId, toAccountId)) {
        if (!b.envelopes.some((e) => e.id === envelopeId)) {
          throw new Error('Money moving to an off-budget account is spending: pick an envelope.');
        }
        outEnvelope = envelopeId;
      }
      return [
        { ...base, payee: base.payee || `Transfer to ${toName}`, amount: -cents, envelopeId: outEnvelope, transferId, toAccountId },
        { ...base, payee: base.payee || `Transfer from ${fromName}`, amount: cents, envelopeId: null, transferId, accountId: toAccountId, toAccountId: acctId },
      ];
    }
    throw new Error('Unknown transaction type.');
  }

  function addTransaction(b, fields) {
    const legs = buildTransaction(b, fields).map((t) => ({ id: newId(), ...t }));
    b.transactions.push(...legs);
    return legs[0];
  }

  // What kind of transaction this is, for the edit form. Money out without an
  // envelope (off-budget spending, loan interest, a negative starting balance
  // or adjustment) is spending: calling it income would flip its sign on save.
  // Money in with an envelope (a refund from a bank file or the Actual import,
  // a shared member's "add money") is a refund, for the same reason.
  function transactionKind(t) {
    if (t.transferId) return 'transfer';
    if (t.envelopeId) return t.amount > 0 ? 'refund' : 'spend';
    return t.amount < 0 ? 'spend' : 'income';
  }

  // Fields that belong to a transaction's history, not to what the edit form
  // shows: kept when it is edited. `reconciled` only while amount and date
  // stay the same. The invoice link (docId) is not kept on a split line or a
  // transfer leg: neither pays one whole invoice, and a link left there would
  // keep the invoice counted as settled.
  const KEPT_FIELDS = ['importKey', 'adjustment', 'createdBy', 'contribution', 'recurringId', 'receiptId', 'receiptType', 'receiptName', 'docId'];
  // `tick` false: leave out the reconciled ✓ (a line that is gone passes the rest of its history on, not its ✓).
  function keepHistory(from, to, tick = true) {
    if (!from || !to) return;
    for (const f of KEPT_FIELDS) {
      if (f === 'docId' && (to.splitId || to.transferId)) continue;
      if (from[f] !== undefined && to[f] === undefined) to[f] = from[f];
    }
    if (tick && from.reconciled && from.amount === to.amount && from.date === to.date) to.reconciled = true;
  }

  // Edit a transaction: `fields` as for addTransaction, plus `lines` (as for
  // addSplit) to make it, or keep it, a split. Returns its (first) row.
  function updateTransaction(b, id, fields) {
    const old = b.transactions.find((t) => t.id === id);
    if (!old) throw new Error('Unknown transaction.');
    if (fields.lines || old.splitId) return updateSplit(b, old, fields);
    const oldLegs = old.transferId ? b.transactions.filter((t) => t.transferId === old.transferId) : [old];
    const legs = buildTransaction(b, fields);
    removeTransaction(b, id);
    legs[0].id = old.id;
    for (let i = 1; i < legs.length; i++) {
      // The other half of a transfer keeps its own id when it still exists.
      const twin = oldLegs.find((t) => t.id !== old.id && t.accountId === legs[i].accountId);
      legs[i].id = twin ? twin.id : newId();
      keepHistory(twin, legs[i]);
      // An unchanged payee leaves the other half its own ("Transfer from …").
      if (twin && legs[i].payee === old.payee && twin.toAccountId === legs[i].toAccountId) legs[i].payee = twin.payee;
      // Money in from an off-budget account that has an envelope (the Actual
      // import keeps the category Actual gives such a transfer on the budget
      // side) keeps it: the form does not show it, so saving must not move
      // that money to Ready to Assign.
      // The receiving account may have been changed too, so the old incoming
      // leg is found by its sign when no leg is in the same account.
      const incoming = twin || oldLegs.find((t) => t.id !== old.id && t.amount > 0);
      if (incoming && incoming.amount > 0 && incoming.envelopeId && !legs[i].envelopeId
        && isOnBudget(b, legs[i].accountId) && !isOnBudget(b, legs[i].toAccountId)
        && b.envelopes.some((e) => e.id === incoming.envelopeId)) legs[i].envelopeId = incoming.envelopeId;
    }
    keepHistory(old, legs[0]);
    b.transactions.push(...legs);
    return legs[0];
  }

  // A split edited, or a transaction made into one or out of one. Every old
  // line's history is kept, not just the edited one's: each new line takes the
  // id and history of the old line it replaces (the same envelope and amount
  // first, then the rest in order), and history on a line that is gone moves
  // to a line that has none, above all the bank's import key, so the next
  // import of the same bank file still recognises the purchase.
  function updateSplit(b, old, fields) {
    const oldLegs = old.splitId ? b.transactions.filter((t) => t.splitId === old.splitId) : [old];
    const legs = fields.lines ? buildSplit(b, fields) : buildTransaction(b, fields);
    if (fields.lines) {
      const sid = old.splitId || newId();
      for (const leg of legs) leg.splitId = sid;
    }
    removeTransaction(b, old.id);
    // The other half of a transfer is new: only rows in the edited account replace old lines.
    const mine = fields.lines ? legs : [legs[0]];
    const from = new Map();
    const free = new Set(oldLegs);
    const take = (leg, o) => { from.set(leg, o); free.delete(o); };
    for (const leg of mine) {
      const same = oldLegs.find((o) => free.has(o) && o.envelopeId === leg.envelopeId && o.amount === leg.amount);
      if (same) take(leg, same);
    }
    for (const leg of mine) {
      const next = from.has(leg) ? null : oldLegs.find((o) => free.has(o));
      if (next) take(leg, next);
    }
    for (const leg of legs) {
      leg.id = from.has(leg) ? from.get(leg).id : newId();
      keepHistory(from.get(leg), leg);
    }
    for (const gone of oldLegs.filter((o) => free.has(o))) keepHistory(gone, mine.find((l) => !l.importKey) || mine[0], false);
    b.transactions.push(...legs);
    return legs[0];
  }

  function removeTransaction(b, id) {
    const t = b.transactions.find((x) => x.id === id);
    if (!t) return;
    b.transactions = b.transactions.filter((x) => x.id !== id
      && !(t.transferId && x.transferId === t.transferId)
      && !(t.splitId && x.splitId === t.splitId));
  }

  // Delete many transactions of one account at once.
  //   only: 'all' | 'imported' (from bank files or Actual)
  //   from, to: optional YYYY-MM-DD limits (inclusive)
  //   keepStart: keep the "Starting balance" transaction
  // A transfer goes with its other half in the other account, and a split
  // with all its lines, as when deleting one by one.
  function accountTransactionsToDelete(b, accountId, { only = 'all', from = null, to = null, keepStart = true } = {}) {
    return b.transactions.filter((t) => t.accountId === accountId
      && (only !== 'imported' || !!t.importKey)
      && (!from || t.date >= from) && (!to || t.date <= to)
      && !(keepStart && t.payee === 'Starting balance' && !t.transferId));
  }
  function deleteAccountTransactions(b, accountId, opts = {}) {
    const picked = accountTransactionsToDelete(b, accountId, opts);
    const ids = new Set(picked.map((t) => t.id));
    const transfers = new Set(picked.filter((t) => t.transferId).map((t) => t.transferId));
    const splits = new Set(picked.filter((t) => t.splitId).map((t) => t.splitId));
    const before = b.transactions.length;
    b.transactions = b.transactions.filter((t) => !ids.has(t.id) && !(t.transferId && transfers.has(t.transferId)) && !(t.splitId && splits.has(t.splitId)));
    return before - b.transactions.length;
  }

  // Split transactions: one purchase spread over several envelopes. Each line
  // is stored as its own spending transaction sharing a splitId, so every
  // total and report works without knowing about splits.
  //   lines: [{ envelopeId, amount }] with positive cents
  function buildSplit(b, { date, payee, note, accountId, lines }) {
    if (!Array.isArray(lines) || lines.length < 2) throw new Error('A split needs at least two lines.');
    const acctId = accountId || defaultAccountId(b);
    if (!isOnBudget(b, acctId)) throw new Error('Splits are for on-budget accounts.');
    return lines.map((l, i) => {
      if (!Number.isInteger(l.amount) || l.amount <= 0) throw new Error(`Line ${i + 1} needs an amount.`);
      return buildTransaction(b, { kind: 'spend', date, payee, note, amount: l.amount, envelopeId: l.envelopeId, accountId: acctId })[0];
    });
  }
  function addSplit(b, { date, payee, note, accountId, lines, splitId, keepId, receiptId }) {
    const legs = buildSplit(b, { date, payee, note, accountId, lines });
    const sid = splitId || newId();
    legs.forEach((leg, i) => {
      leg.id = i === 0 && keepId ? keepId : newId();
      leg.splitId = sid;
      if (i === 0 && receiptId) leg.receiptId = receiptId;
    });
    b.transactions.push(...legs);
    return legs[0];
  }
  function splitLegs(b, id) {
    const t = b.transactions.find((x) => x.id === id);
    if (!t || !t.splitId) return t ? [t] : [];
    return b.transactions.filter((x) => x.splitId === t.splitId);
  }

  // Move money between envelopes this month. null means Ready to Assign.
  function moveMoney(b, month, fromId, toId, cents) {
    if (!Number.isInteger(cents) || cents <= 0) throw new Error('Enter an amount to move.');
    if (fromId === toId) throw new Error('Pick two different places.');
    // Check both ends first, so a failure never leaves money taken but not given.
    if (!MONTH_RE.test(month)) throw new Error('Bad month.');
    for (const id of [fromId, toId]) if (id && !b.envelopes.some((e) => e.id === id)) throw new Error('Unknown envelope.');
    const fromTo = fromId ? assignedIn(b, month, fromId) - cents : 0;
    const toTo = toId ? assignedIn(b, month, toId) + cents : 0;
    checkCents(fromTo); checkCents(toTo);
    if (fromId) setAssigned(b, month, fromId, fromTo);
    if (toId) setAssigned(b, month, toId, toTo);
  }

  // Payees: names used before, most used first, and what they were last used for.
  function payees(b) {
    const count = new Map();
    for (const t of b.transactions) {
      const name = (t.payee || '').trim();
      if (!name || t.transferId || name === 'Starting balance' || t.adjustment) continue;
      count.set(name, (count.get(name) || 0) + 1);
    }
    return [...count].sort((x, y) => y[1] - x[1]).map(([name]) => name);
  }
  function payeeMemory(b, payee) {
    const key = String(payee || '').trim().toLowerCase();
    if (!key) return null;
    // A payee rule with an envelope wins over what was used last time.
    const rule = matchPayeeRule(b, payee);
    if (rule && rule.envelopeId && b.envelopes.some((e) => e.id === rule.envelopeId)) {
      return { kind: 'spend', envelopeId: rule.envelopeId, accountId: null, amount: null, rule: true };
    }
    let best = null;
    for (const t of b.transactions) {
      if ((t.payee || '').trim().toLowerCase() !== key || t.transferId) continue;
      if (!best || t.date > best.date) best = t;
    }
    if (!best) return null;
    return {
      kind: best.envelopeId ? 'spend' : 'income',
      envelopeId: best.envelopeId && b.envelopes.some((e) => e.id === best.envelopeId) ? best.envelopeId : null,
      accountId: best.accountId,
      amount: Math.abs(best.amount),
    };
  }

  // Payees
  //
  // Payees are the names on transactions. Managing them means renaming or
  // merging names everywhere, and rules:
  //   { id, match: 'is'|'contains', text, rename, envelopeId }
  // A rule renames payees that match (bank text like "COMPRA 4532 PINGO DOCE
  // LISBOA" becomes "Pingo Doce") and/or gives them an envelope. Rules run on
  // bank imports and can be applied to what is already there.
  const payeeKey = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

  // Every payee with how often it is used, the total, the last date and its
  // usual envelope. Names differing only in case or spaces are one payee.
  function payeeList(b) {
    const map = new Map();
    for (const t of b.transactions) {
      const name = (t.payee || '').trim();
      if (!name || t.transferId || name === 'Starting balance' || name === 'Reconciliation adjustment') continue;
      const k = payeeKey(name);
      let p = map.get(k);
      if (!p) { p = { name, count: 0, total: 0, last: '', envelopes: new Map() }; map.set(k, p); }
      p.count++;
      p.total += t.amount;
      if (t.date > p.last) { p.last = t.date; p.name = name; }
      if (t.envelopeId) p.envelopes.set(t.envelopeId, (p.envelopes.get(t.envelopeId) || 0) + 1);
    }
    return [...map.values()].map((p) => {
      const top = [...p.envelopes].sort((x, y) => y[1] - x[1])[0];
      const rule = matchPayeeRule(b, p.name);
      return { name: p.name, count: p.count, total: p.total, last: p.last, envelopeId: top ? top[0] : null, rule: rule ? rule.id : null };
    }).sort((x, y) => y.count - x.count || x.name.localeCompare(y.name));
  }

  // Rename every transaction (and recurring rule) whose payee is one of `from`
  // to `to`. Merging is renaming several names to one. Returns how many changed.
  function renamePayees(b, from, to) {
    const name = String(to || '').trim().slice(0, 80);
    if (!name) throw new Error('Give the payee a name.');
    const keys = new Set((Array.isArray(from) ? from : [from]).map(payeeKey));
    let n = 0;
    for (const t of b.transactions) {
      if (t.transferId || !keys.has(payeeKey(t.payee)) || t.payee === name) continue;
      t.payee = name;
      n++;
    }
    for (const r of b.recurring || []) if (keys.has(payeeKey(r.payee))) r.payee = name;
    return n;
  }

  function normalizePayeeRule(b, r) {
    const text = String(r.text || '').trim();
    if (!text) throw new Error('Say what the payee contains or is.');
    if (!['is', 'contains'].includes(r.match)) throw new Error('Pick how the rule matches.');
    const rename = String(r.rename || '').trim().slice(0, 80) || null;
    const envelopeId = r.envelopeId && b.envelopes.some((e) => e.id === r.envelopeId) ? r.envelopeId : null;
    if (!rename && !envelopeId) throw new Error('A rule needs a new name, an envelope or both.');
    return { id: r.id || newId(), match: r.match, text, rename, envelopeId };
  }
  function savePayeeRule(b, r) {
    if (!Array.isArray(b.payeeRules)) b.payeeRules = [];
    const rule = normalizePayeeRule(b, r);
    const i = b.payeeRules.findIndex((x) => x.id === rule.id);
    if (i === -1) b.payeeRules.push(rule); else b.payeeRules[i] = rule;
    return rule;
  }
  function removePayeeRule(b, id) {
    b.payeeRules = (b.payeeRules || []).filter((r) => r.id !== id);
  }
  // The first rule that matches a payee name.
  function matchPayeeRule(b, payee) {
    const k = payeeKey(payee);
    if (!k) return null;
    return (b.payeeRules || []).find((r) => (r.match === 'is' ? payeeKey(r.text) === k : k.includes(payeeKey(r.text)))) || null;
  }
  // What a rule makes of a bank row or transaction: { payee, envelopeId }.
  function applyPayeeRule(b, payee) {
    const rule = matchPayeeRule(b, payee);
    if (!rule) return { payee, envelopeId: null, rule: null };
    const envelopeId = rule.envelopeId && b.envelopes.some((e) => e.id === rule.envelopeId) ? rule.envelopeId : null;
    return { payee: rule.rename || payee, envelopeId, rule };
  }
  // Run the rules over existing transactions: rename matches, and give an
  // envelope to spending that has none yet (in "To categorise"). Spending
  // already in an envelope keeps it unless `recategorise` is set.
  function applyPayeeRules(b, { recategorise = false } = {}) {
    let renamed = 0;
    let categorised = 0;
    for (const t of b.transactions) {
      if (t.transferId || !t.payee) continue;
      const r = applyPayeeRule(b, t.payee);
      if (!r.rule) continue;
      if (r.payee !== t.payee) { t.payee = r.payee; renamed++; }
      const env = b.envelopes.find((e) => e.id === t.envelopeId);
      if (r.envelopeId && t.amount < 0 && isOnBudget(b, t.accountId) && t.envelopeId !== r.envelopeId
        && (!env || isInbox(env) || recategorise)) {
        t.envelopeId = r.envelopeId;
        categorised++;
      }
    }
    return { renamed, categorised };
  }

  // Find transactions. q matches payee, note, envelope, account or amount.
  function searchTransactions(b, { q = '', accountId = '', envelopeId = '', from = '', to = '' } = {}) {
    const envName = new Map(b.envelopes.map((e) => [e.id, e.name]));
    const acctName = new Map((b.accounts || []).map((a) => [a.id, a.name]));
    const needle = String(q).trim().toLowerCase();
    const amountNeedle = needle.replace(',', '.').replace(/[^\d.]/g, '');
    return b.transactions.filter((t) => {
      if (accountId && t.accountId !== accountId) return false;
      if (envelopeId && t.envelopeId !== envelopeId) return false;
      if (from && t.date < from) return false;
      if (to && t.date > to) return false;
      if (!needle) return true;
      const text = `${t.payee} ${t.note} ${envName.get(t.envelopeId) || ''} ${acctName.get(t.accountId) || ''}`.toLowerCase();
      if (text.includes(needle)) return true;
      return !!amountNeedle && /^\d+(\.\d+)?$/.test(amountNeedle) && (Math.abs(t.amount) / 100).toFixed(2).startsWith(amountNeedle);
    }).sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0));
  }

  // Recurring and scheduled transactions
  //   { id, kind: 'spend'|'income'|'transfer', amount, payee, note, envelopeId,
  //     accountId, toAccountId, freq: 'once'|'weekly'|'monthly'|'yearly',
  //     every, next: 'YYYY-MM-DD', day, receiptId?, receiptType?, receiptName? }
  // 'once' is a future transaction: it is added on its date and then removed,
  // and until then it counts nowhere (not in balances, envelopes or Ready to
  // Assign). A transfer rule (a loan repayment, money put aside each month)
  // makes both halves of the transfer each time.

  function normalizeRecurring(b, r) {
    const freq = r.freq;
    if (!['once', 'weekly', 'monthly', 'yearly'].includes(freq)) throw new Error('Pick how often it repeats.');
    const every = Number(r.every || 1);
    if (!Number.isInteger(every) || every < 1 || every > 52) throw new Error('Repeat every 1 to 52 periods.');
    if (!DATE_RE.test(r.next || '')) throw new Error('Pick the next date.');
    checkYear(r.next);
    // Validate amount, envelope and account the same way as a real transaction.
    buildTransaction(b, { ...r, date: r.next });
    const rule = {
      id: r.id || newId(),
      kind: r.kind,
      amount: Number(r.amount),
      payee: String(r.payee || '').trim(),
      note: String(r.note || '').trim(),
      envelopeId: r.kind === 'income' ? null : r.envelopeId || null,
      accountId: r.accountId || defaultAccountId(b),
      freq,
      every,
      next: r.next,
      day: Number(r.next.slice(8, 10)),
    };
    if (r.kind === 'transfer') rule.toAccountId = r.toAccountId;
    if (r.receiptId) {
      rule.receiptId = r.receiptId;
      if (r.receiptType) rule.receiptType = r.receiptType;
      if (r.receiptName) rule.receiptName = r.receiptName;
    }
    return rule;
  }

  function addRecurring(b, r) {
    if (!['spend', 'income', 'transfer'].includes(r.kind)) throw new Error('Pick spending, income or a transfer.');
    const rule = normalizeRecurring(b, r);
    b.recurring.push(rule);
    return rule;
  }

  function updateRecurring(b, id, r) {
    const i = (b.recurring || []).findIndex((x) => x.id === id);
    if (i === -1) throw new Error('Unknown scheduled transaction.');
    if (!['spend', 'income', 'transfer'].includes(r.kind)) throw new Error('Pick spending, income or a transfer.');
    const old = b.recurring[i];
    const rule = normalizeRecurring(b, { ...r, id });
    // The next date of a rule on the 31st can be the 30th or 28th: editing
    // something else must not move the rule to that shorter day for good.
    if (rule.next === old.next && rule.freq !== 'weekly' && Number(old.day) > rule.day) rule.day = Number(old.day);
    b.recurring[i] = rule;
    return rule;
  }

  // Every scheduled occurrence from `from` to `to` (inclusive), soonest first.
  // amount is signed like a transaction: spending negative, income positive.
  function upcoming(b, from, to) {
    const out = [];
    for (const rule of b.recurring || []) {
      let date = rule.next;
      let guard = 0;
      while (date && date <= to && guard++ < 400) {
        if (date >= from) {
          out.push({
            ruleId: rule.id, date, kind: rule.kind, payee: rule.payee, note: rule.note,
            envelopeId: rule.envelopeId, accountId: rule.accountId, toAccountId: rule.toAccountId || null,
            amount: rule.kind === 'income' ? rule.amount : -rule.amount,
            once: rule.freq === 'once', first: date === rule.next,
          });
        }
        date = rule.freq === 'once' ? null : nextRecurringDate(rule, date);
      }
    }
    return out.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  }

  function removeRecurring(b, id) {
    b.recurring = (b.recurring || []).filter((r) => r.id !== id);
  }

  function nextRecurringDate(rule, date) {
    const [y, m] = date.split('-').map(Number);
    const every = Number.isInteger(rule.every) && rule.every > 0 ? rule.every : 1;
    if (rule.freq === 'weekly') {
      const d = new Date(`${date}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 7 * every);
      return d.toISOString().slice(0, 10);
    }
    const months = rule.freq === 'yearly' ? 12 * every : every;
    const target = new Date(Date.UTC(y, m - 1 + months, 1));
    const ty = target.getUTCFullYear();
    const tm = target.getUTCMonth();
    const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
    // Rules saved by older versions may have no day: use the date's own.
    const day = Math.min(Number(rule.day) || Number(date.slice(8, 10)), lastDay);
    return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  // Create every recurring transaction due on or before `today`. Returns how many.
  // A rule that can no longer be applied (its account or envelope was
  // removed, its data is damaged) is skipped and marked `broken` with the
  // reason, instead of stopping the whole budget from loading.
  function applyRecurring(b, today) {
    let created = 0;
    for (const rule of b.recurring || []) {
      let guard = 0;
      delete rule.broken;
      while (rule.next && rule.next <= today && guard++ < 500) {
        let t;
        try {
          if (!DATE_RE.test(rule.next)) throw new Error('Its next date is not a date.');
          t = addTransaction(b, { ...rule, date: rule.next });
        } catch (e) {
          rule.broken = String((e && e.message) || e).slice(0, 200);
          break;
        }
        // An attachment goes on the first transaction the rule creates.
        if (rule.receiptId) {
          t.receiptId = rule.receiptId;
          if (rule.receiptType) t.receiptType = rule.receiptType;
          if (rule.receiptName) t.receiptName = rule.receiptName;
          delete rule.receiptId; delete rule.receiptType; delete rule.receiptName;
        }
        if (rule.freq === 'once') {
          rule.next = null;
        } else {
          t.recurringId = rule.id;
          rule.next = nextRecurringDate(rule, rule.next);
        }
        created++;
      }
    }
    b.recurring = (b.recurring || []).filter((r) => r.next);
    return created;
  }

  // Reports: spending per envelope and income per month for the `count`
  // months ending with `endMonth`. Transfers between budget accounts are left
  // out; money in from an off-budget account (a loan drawdown) counts as
  // income, as it does for Ready to Assign.
  function report(b, endMonth, count = 6) {
    const months = [];
    for (let i = count - 1; i >= 0; i--) months.push(shiftMonth(endMonth, -i));
    const index = new Map(months.map((m, i) => [m, i]));
    const income = months.map(() => 0);
    const spending = months.map(() => 0);
    const byEnv = new Map();
    for (const t of b.transactions) {
      const i = index.get(monthOf(t.date));
      if (i === undefined) continue;
      if (!t.envelopeId) {
        // Money you already had (starting balances) and reconciliation fixes
        // are not income you earned that month.
        if (!countsAsIncome(b, t) || t.payee === 'Starting balance' || t.adjustment) continue;
        income[i] += t.amount;
        continue;
      }
      if (!byEnv.has(t.envelopeId)) byEnv.set(t.envelopeId, months.map(() => 0));
      byEnv.get(t.envelopeId)[i] -= t.amount;
      spending[i] -= t.amount;
    }
    const rows = [];
    for (const [id, perMonth] of byEnv) {
      const env = b.envelopes.find((e) => e.id === id);
      const total = perMonth.reduce((a, v) => a + v, 0);
      if (total === 0) continue;
      rows.push({ id, name: env ? env.name : 'Deleted envelope', group: env ? env.group : '', perMonth, total, average: Math.round(total / count) });
    }
    rows.sort((a, c) => c.total - a.total);
    return { months, income, spending, rows };
  }

  function assignedIn(b, month, envId) {
    return (b.assignments[month] || {})[envId] || 0;
  }

  function setAssigned(b, month, envId, cents) {
    if (!MONTH_RE.test(month)) throw new Error('Bad month.');
    if (!b.envelopes.some((e) => e.id === envId)) throw new Error('Unknown envelope.');
    // Negative amounts are allowed (as in YNAB and Actual): they move money
    // back to Ready to Assign.
    if (!Number.isInteger(cents)) throw new Error('Assigned amount must be a number.');
    checkCents(cents);
    const row = (b.assignments[month] ||= {});
    if (cents === 0) {
      delete row[envId];
      if (!Object.keys(row).length) delete b.assignments[month];
    } else {
      row[envId] = cents;
    }
  }

  // Money income through the end of `month`, minus everything assigned through `month`.
  // Negative means you have assigned more than you have.
  function readyToAssign(b, month) {
    return readyIn(ledgerIndex(b), month);
  }

  function readyIn(ix, month) {
    const b = ix.b;
    let income = 0;
    for (const t of b.transactions) if (monthOf(t.date) <= month && countsAsIncome(b, t)) income += t.amount;
    let assigned = 0;
    for (const m of Object.keys(b.assignments)) {
      if (m <= month) for (const v of Object.values(b.assignments[m])) assigned += v;
    }
    // Overspending from earlier months is taken from Ready to Assign.
    let overspent = 0;
    for (const env of b.envelopes) overspent += ix.ledger(env, month).absorbed;
    return income - assigned - overspent;
  }

  function firstMonth(b) {
    let first = null;
    for (const t of b.transactions) {
      const m = monthOf(t.date);
      if (!first || m < first) first = m;
    }
    return firstAssignedMonth(b, first);
  }

  // `first`, or an earlier month with assignments.
  function firstAssignedMonth(b, first) {
    for (const m of Object.keys(b.assignments)) if (!first || m < first) first = m;
    return first;
  }

  // Walk an envelope month by month up to `month`. Like YNAB and Actual, an
  // envelope overspent at the end of a month starts the next month at zero,
  // and the overspent amount comes out of the next month's Ready to Assign
  // (counted in `absorbed`). In a month that carries overspending (see
  // carriesIn) the envelope keeps the negative balance instead.
  // The "To categorise" envelope holds imported spending that has no envelope
  // yet. No money is ever assigned to it, so what it spends comes straight off
  // Ready to Assign in the same month instead of next month like normal
  // overspending: spent money is never shown as money left to assign.
  const INBOX_NAME = /^(📥\s*)?To categorise$/;
  function isInbox(env) {
    return !!env && (!!env.inbox || INBOX_NAME.test(env.name));
  }

  // The ledger behind every month figure, built for one call and dropped when
  // it returns (nothing is cached between calls, so a change to the budget
  // never meets an old index). One pass over the transactions sums each
  // envelope's activity per month; each envelope is then walked forward once
  // from the budget's first month, and every month asked for reads its row.
  // A month view costs one pass plus envelopes x months, instead of a pass per
  // envelope per month.
  //   ix.firstMonth()       -> firstMonth(b)
  //   ix.ledger(env, month) -> { carryover, assigned, activity, available, absorbed }
  //   ix.find(id)           -> the envelope b.envelopes.find would return
  //   ix.income(month)      -> monthIncome(b, month), once per month
  //   ix.forget(id)         -> walk envelope `id` again (its assignment changed)
  // `only`: a Set of the envelope ids the caller will ask about, to skip the rest.
  function ledgerIndex(b, only = null) {
    let activity = null; // envelope id -> Map(month -> sum of its transactions)
    let first = null;
    let byId = null;
    const walked = []; // the months every walk visits: `first`, then shiftMonth by shiftMonth
    const reached = new Map(); // month -> how many of `walked` its walk visits
    const walks = new Map(); // envelope -> { end, absorbed, rows, inbox, activity }
    const incomes = new Map();
    const load = () => {
      activity = new Map();
      // The same pass finds firstMonth: the month of the earliest date is the
      // earliest month. Dates that are not non-empty strings go through
      // firstMonth itself.
      let earliest = null;
      let plain = true;
      for (const t of b.transactions) {
        const d = t.date;
        if (typeof d !== 'string' || !d) plain = false;
        else if (earliest === null || d < earliest) earliest = d;
        if (only && !only.has(t.envelopeId)) continue;
        const m = monthOf(d);
        let row = activity.get(t.envelopeId);
        if (!row) activity.set(t.envelopeId, (row = new Map()));
        row.set(m, (row.get(m) || 0) + t.amount);
      }
      first = plain ? firstAssignedMonth(b, earliest === null ? null : monthOf(earliest)) : firstMonth(b);
      if (first) walked.push(first);
    };
    // The walk up to `month` stops at the first month after it.
    const reach = (month) => {
      let n = reached.get(month);
      if (n === undefined) {
        for (n = 0; ; n++) {
          if (n === walked.length) walked.push(shiftMonth(walked[n - 1], 1));
          if (walked[n] > month) break;
        }
        reached.set(month, n);
      }
      return n;
    };
    const fresh = (env) => ({ end: 0, absorbed: 0, rows: [], inbox: isInbox(env), activity: activity.get(env.id), last: null });
    // One month of an envelope's walk. `w.last` is the month before `m`,
    // whose overspending is `start`.
    const step = (env, w, m) => {
      let start = w.end;
      if (start < 0 && !carriesIn(env, w.last)) {
        w.absorbed += -start;
        start = 0;
      }
      w.last = m;
      const assigned = assignedIn(b, m, env.id);
      const act = (w.activity && w.activity.get(m)) || 0;
      let end = start + assigned + act;
      if (w.inbox && end < 0) {
        w.absorbed += -end;
        end = 0;
      }
      w.end = end;
      return { carryover: start, assigned, activity: act, available: end, absorbed: w.absorbed };
    };
    return {
      b,
      firstMonth() {
        if (!activity) load();
        return first;
      },
      ledger(env, month) {
        if (!activity) load();
        if (!(first && first < month)) {
          // Up to the budget's first month the walk is just this month.
          const w = fresh(env);
          let row = { carryover: 0, assigned: 0, activity: 0, available: 0, absorbed: 0 };
          for (let m = month; m <= month; m = shiftMonth(m, 1)) row = step(env, w, m);
          return row;
        }
        const n = reach(month);
        let w = walks.get(env);
        if (!w) walks.set(env, (w = fresh(env)));
        while (w.rows.length < n) w.rows.push(step(env, w, walked[w.rows.length]));
        return w.rows[n - 1];
      },
      find(id) {
        if (!byId) {
          byId = new Map();
          for (const e of b.envelopes) if (!byId.has(e.id)) byId.set(e.id, e);
        }
        return byId.get(id);
      },
      income(month) {
        if (!incomes.has(month)) incomes.set(month, monthIncome(b, month));
        return incomes.get(month);
      },
      forget(id) {
        for (const env of walks.keys()) if (env.id === id) walks.delete(env);
      },
    };
  }

  function envelopeStatus(b, envId, month) {
    return statusIn(ledgerIndex(b, new Set([envId])), envId, month);
  }

  function statusIn(ix, envId, month) {
    const b = ix.b;
    const env = ix.find(envId);
    if (!env) throw new Error('Unknown envelope.');

    const { carryover, assigned, activity: activityThisMonth, available } = ix.ledger(env, month);
    const target = envTarget(env);
    const need = target ? targetNeed(target, month, carryover, assigned, target.type === 'percent' ? ix.income(month) : 0) : null;
    let progress = null;
    if (target) {
      const goalAmount = ['monthly', 'weekly', 'percent'].includes(target.type) ? need.monthAmount : target.amount;
      const have = ['monthly', 'weekly', 'percent'].includes(target.type) ? assigned
        : target.type === 'refill' ? carryover + assigned
        : available;
      progress = goalAmount ? Math.max(0, Math.min(1, have / goalAmount)) : 1;
    }
    return {
      id: env.id,
      name: env.name,
      group: env.group,
      parentId: env.parentId || null,
      inbox: isInbox(env),
      hidden: isHidden(b, env),
      target,
      carryover,
      assigned,
      activity: activityThisMonth,
      available,
      overspent: available < 0,
      // What the target still asks for this month (null when there is no target).
      needed: need ? need.needed : null,
      underfunded: !!need && need.needed > 0,
      monthAmount: need ? need.monthAmount : null,
      due: need ? need.due || null : null,
      progress,
    };
  }

  // Hidden envelopes (or envelopes in a hidden group) stay in every total but
  // are tucked away on screen and left out of "Fund all targets".
  function isHidden(b, env) {
    if (env.hidden || (b.hiddenGroups || []).includes(env.group)) return true;
    const parent = env.parentId && b.envelopes.find((e) => e.id === env.parentId);
    return !!(parent && parent.hidden);
  }

  function setGroupHidden(b, group, hidden) {
    const list = new Set(b.hiddenGroups || []);
    if (hidden) list.add(group); else list.delete(group);
    b.hiddenGroups = [...list];
  }

  // Older data stored a plain goal balance on the envelope.
  function envTarget(env) {
    if (env.target) return env.target;
    if (env.goal) return { type: 'balance', amount: env.goal };
    return null;
  }

  // Assign what each underfunded target needs, in order, while Ready to Assign
  // has money. Returns the total assigned.
  function fundAllTargets(b, month) {
    const ix = ledgerIndex(b);
    let left = readyIn(ix, month);
    let total = 0;
    for (const env of b.envelopes) {
      if (left <= 0) break;
      const st = statusIn(ix, env.id, month);
      if (!st.underfunded || st.hidden) continue;
      const give = Math.min(st.needed, left);
      setAssigned(b, month, env.id, st.assigned + give);
      ix.forget(env.id);
      left -= give;
      total += give;
    }
    return total;
  }

  function monthView(b, month) {
    return viewIn(ledgerIndex(b), month);
  }

  function viewIn(ix, month) {
    const b = ix.b;
    const groups = new Map();
    for (const env of b.envelopes) {
      const status = statusIn(ix, env.id, month);
      if (!groups.has(status.group)) groups.set(status.group, []);
      groups.get(status.group).push(status);
    }
    return {
      month,
      readyToAssign: readyIn(ix, month),
      underfunded: [...groups.values()].flat().reduce((sum, e) => sum + (e.hidden ? 0 : e.needed || 0), 0),
      groups: [...groups].map(([name, envelopes]) => ({ name, envelopes })),
    };
  }

  function shiftMonth(month, delta) {
    const [y, m] = month.split('-').map(Number);
    // Date.UTC reads years 0-99 as 19xx: set the year on its own.
    const d = new Date(Date.UTC(2000, 0, 1));
    d.setUTCFullYear(y, m - 1 + delta, 1);
    return `${Number.isNaN(d.getTime()) ? 'NaN' : String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  // Accepts "1234.56", "1,234.56", "1.234,56", "12,5", "-40". Returns cents or NaN.
  // "12,50", "12.50", "1.234,56", "1,234.56", "€ 12", "-5" -> cents.
  // Anything else (three or more decimals, mixed separators that make no
  // sense, letters) is NaN, so a typo is refused instead of being read as
  // a much bigger amount.
  const CURRENCY_MARK = /^(?:EUR|€|\$|£)|(?:EUR|€|\$|£)$/gi;
  function parseMoney(text) {
    let s = String(text ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(CURRENCY_MARK, '');
    let neg = false;
    if (/^[-−]/.test(s)) { neg = true; s = s.slice(1).replace(CURRENCY_MARK, ''); }
    let int;
    let frac;
    let m = s.match(/^(\d*)(?:[.,](\d{1,2}))?$/);
    if (m && (m[1] || m[2])) {
      int = m[1] || '0';
      frac = m[2] || '';
    } else {
      m = s.match(/^([1-9]\d{0,2}(?:([.,'])\d{3})(?:\2\d{3})*)(?:([.,])(\d{1,2}))?$/);
      if (!m || (m[3] && m[3] === m[2])) return NaN;
      int = m[1].replace(/[.,']/g, '');
      frac = m[4] || '';
    }
    const cents = Number(int) * 100 + Number(frac.padEnd(2, '0'));
    if (!Number.isSafeInteger(cents)) return NaN;
    return neg ? -cents : cents;
  }

  // One formatter per currency: making one is far slower than using it, and
  // a long register formats thousands of amounts.
  const moneyFormats = new Map();
  function formatMoney(cents, currency = 'EUR') {
    let fmt = moneyFormats.get(currency);
    if (!fmt) {
      fmt = new Intl.NumberFormat(undefined, { style: 'currency', currency });
      moneyFormats.set(currency, fmt);
    }
    return fmt.format(cents / 100);
  }

  function toInput(cents) {
    return (cents / 100).toFixed(2);
  }

  // Safety check for a whole budget that came from outside this app: a backup
  // file, another device, or (on the server) any client. Not a full schema:
  // it stops what could hurt, which is property names that reach object
  // prototypes, IDs that are not plain tokens (they end up in HTML attributes
  // and lookups), and values of the wrong type or absurd size.
  // Returns a list of problems; empty means fine.
  const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
  // Finance document ids ("moloni:FT 26/284") also allow slashes and spaces, up to 120 characters.
  const DOC_ID_RE = /^[A-Za-z0-9_.:/ -]{1,120}$/;
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const ID_FIELDS = ['id', 'envelopeId', 'accountId', 'toAccountId', 'transferId', 'splitId', 'recurringId', 'receiptId', 'parentId'];
  function validateBudget(b) {
    const problems = [];
    const bad = (msg) => { if (problems.length < 20) problems.push(msg); };
    if (!b || typeof b !== 'object' || Array.isArray(b)) return ['not a budget'];
    // Every key at every level, without recursing forever.
    let nodes = 0;
    const scan = (v, depth, where) => {
      if (++nodes > 2e6 || depth > 12) { bad('too deeply nested'); return; }
      if (!v || typeof v !== 'object') return;
      for (const k of Object.keys(v)) {
        if (FORBIDDEN_KEYS.has(k)) bad(`forbidden name "${k}" in ${where}`);
        scan(v[k], depth + 1, where);
      }
    };
    scan(b, 0, 'the budget');
    const isId = (v) => typeof v === 'string' && ID_RE.test(v);
    const checkIds = (rec, where) => {
      for (const f of ID_FIELDS) {
        if (rec[f] === undefined || rec[f] === null || (f !== 'id' && rec[f] === '')) continue;
        if (!isId(rec[f])) bad(`bad ${f} in ${where}`);
      }
    };
    const list = (name) => (b[name] === undefined ? [] : Array.isArray(b[name]) ? b[name] : (bad(`${name} is not a list`), []));
    const records = (name, check) => list(name).forEach((r, i) => {
      if (!r || typeof r !== 'object' || Array.isArray(r)) { bad(`${name} ${i + 1} is not a record`); return; }
      checkIds(r, `${name} ${i + 1}`);
      if (r.id === undefined && name !== 'hiddenGroups') bad(`${name} ${i + 1} has no id`);
      check(r, `${name} ${i + 1}`);
    });
    const text = (v, max) => v === undefined || v === null || (typeof v === 'string' && v.length <= max);
    const cents = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_CENTS;
    records('envelopes', (e, w) => {
      if (!text(e.name, 200) || !e.name) bad(`bad name in ${w}`);
      if (!text(e.group, 200)) bad(`bad group in ${w}`);
      if (e.target && e.target.type === 'percent' && (typeof e.target.percent !== 'number' || validPercent(e.target.percent) === null)) bad(`bad percent target in ${w}`);
      if (e.carryRanges !== undefined) {
        const month = (v) => v === undefined || (typeof v === 'string' && MONTH_RE.test(v));
        const range = (r) => !!r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).every((k) => k === 'from' || k === 'until')
          && month(r.from) && month(r.until) && !(r.from && r.until && r.from > r.until);
        if (!Array.isArray(e.carryRanges) || e.carryRanges.length > 1000 || !e.carryRanges.every(range)) bad(`bad carry months in ${w}`);
      }
    });
    records('accounts', (a, w) => { if (!text(a.name, 200) || !a.name) bad(`bad name in ${w}`); });
    records('transactions', (t, w) => {
      if (typeof t.date !== 'string' || !DATE_RE.test(t.date)) bad(`bad date in ${w}`);
      if (!cents(t.amount)) bad(`bad amount in ${w}`);
      if (!text(t.payee, 500) || !text(t.note, 2000)) bad(`text too long in ${w}`);
      if (t.docId !== undefined && t.docId !== null && !(typeof t.docId === 'string' && DOC_ID_RE.test(t.docId))) bad(`bad docId in ${w}`);
    });
    records('recurring', (r, w) => {
      if (!cents(r.amount)) bad(`bad amount in ${w}`);
      if (!['once', 'weekly', 'monthly', 'yearly'].includes(r.freq)) bad(`bad repeat in ${w}`);
      if (r.next != null && !(typeof r.next === 'string' && DATE_RE.test(r.next))) bad(`bad next date in ${w}`);
      if (r.every !== undefined && !(Number.isInteger(r.every) && r.every >= 1 && r.every <= 52)) bad(`bad repeat count in ${w}`);
      if (!text(r.payee, 500) || !text(r.note, 2000) || !text(r.broken, 300)) bad(`text too long in ${w}`);
    });
    records('goals', (g, w) => {
      if (!cents(g.amount)) bad(`bad amount in ${w}`);
      if (g.ids !== undefined && (!Array.isArray(g.ids) || !g.ids.every(isId))) bad(`bad ids in ${w}`);
    });
    records('payeeRules', () => {});
    list('hiddenGroups').forEach((g) => { if (typeof g !== 'string') bad('bad hidden group'); });
    const a = b.assignments;
    if (!a || typeof a !== 'object' || Array.isArray(a)) bad('assignments missing');
    else {
      for (const [m, byEnv] of Object.entries(a)) {
        if (!/^\d{4}-\d{2}$/.test(m)) { bad(`bad month "${String(m).slice(0, 20)}"`); continue; }
        if (!byEnv || typeof byEnv !== 'object' || Array.isArray(byEnv)) { bad(`bad month ${m}`); continue; }
        for (const [id, v] of Object.entries(byEnv)) {
          if (!ID_RE.test(id) || !cents(v)) bad(`bad amount assigned in ${m}`);
        }
      }
    }
    if (b.groupColors !== undefined && (typeof b.groupColors !== 'object' || Array.isArray(b.groupColors)
        || !Object.values(b.groupColors).every((c) => Number.isInteger(c)))) bad('bad group colours');
    if (b.currency !== undefined && !(typeof b.currency === 'string' && /^[A-Z]{3}$/.test(b.currency))) bad('bad currency');
    return problems;
  }

  //   trusted: the user's own budget as stored by the server (checked when it
  //   was saved). Everything else (files, shared budgets) is checked here.
  function fromJSON(obj, { trusted = false } = {}) {
    if (!obj || !Array.isArray(obj.envelopes) || !Array.isArray(obj.transactions)
        || !obj.assignments || typeof obj.assignments !== 'object') {
      throw new Error('This file is not an Envelo backup.');
    }
    const problems = trusted ? [] : validateBudget(obj);
    if (problems.length) throw new Error(`This budget has data Envelo cannot accept: ${problems.slice(0, 3).join('; ')}.`);
    // A month key like "2025-13" (a mistyped or foreign file) would hold money no month shows:
    // fold it into the month it rolls over to ("2026-01"), adding to what is there.
    const assignments = {};
    for (const [m, row] of Object.entries(obj.assignments)) {
      // Only when the result is a month validateBudget accepts ("9999-13" would roll to year 10000): else it stays as it was.
      let key = m;
      if (!MONTH_RE.test(m) && /^\d{4}-\d{2}$/.test(m)) {
        const folded = shiftMonth(m, 0);
        if (/^\d{4}-\d{2}$/.test(folded) && MONTH_RE.test(folded)) key = folded;
      }
      if (key === m && !(key in assignments)) { assignments[key] = row; continue; }
      const into = (assignments[key] = { ...(assignments[key] || {}) });
      for (const [id, v] of Object.entries(row)) into[id] = (into[id] || 0) + v;
    }
    return ensureAccounts({
      version: 1,
      currency: obj.currency || 'EUR',
      envelopes: obj.envelopes,
      transactions: obj.transactions,
      assignments,
      accounts: Array.isArray(obj.accounts) ? obj.accounts : [],
      recurring: Array.isArray(obj.recurring) ? obj.recurring : [],
      hiddenGroups: Array.isArray(obj.hiddenGroups) ? obj.hiddenGroups : [],
      goals: Array.isArray(obj.goals) ? obj.goals : [],
      groupColors: obj.groupColors && typeof obj.groupColors === 'object' && !Array.isArray(obj.groupColors) ? obj.groupColors : {},
      payeeRules: Array.isArray(obj.payeeRules) ? obj.payeeRules : [],
      // The Company page's settings kept with the budget (the IVA credit marks), only when set.
      ...(obj.company && typeof obj.company === 'object' && !Array.isArray(obj.company) ? { company: obj.company } : {}),
    });
  }


  // Minimal RFC 4180 CSV parser: quoted fields, escaped quotes, CRLF.
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    const src = String(text).replace(/^﻿/, '');
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (quoted) {
        if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && src[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.some((f) => f !== '')) rows.push(row);
        row = [];
      } else field += c;
    }
    row.push(field);
    if (row.some((f) => f !== '')) rows.push(row);
    return rows;
  }

  const INCOME_CATEGORIES = ['income', 'to budget', 'ready to assign', 'inflow: ready to assign', 'starting balances'];

  // Import transactions exported from Actual Budget (Account > Export) or any
  // CSV with Date, Payee, Category, Amount columns. Optional: Notes, Category
  // Group, Account, Inflow/Outflow (instead of Amount).
  // Budgeted amounts are not part of the export, so assign money afterwards.
  function importTransactionsCsv(b, text) {
    const rows = parseCsv(text);
    if (rows.length < 2) throw new Error('The file has no transactions.');
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const col = (...names) => names.map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1;
    const iDate = col('date');
    const iPayee = col('payee');
    const iNotes = col('notes', 'memo');
    const iCat = col('category');
    const iGroup = col('category group', 'category_group', 'group');
    const iAccount = col('account');
    const iAmount = col('amount');
    const iIn = col('inflow');
    const iOut = col('outflow');
    if (iDate < 0 || (iAmount < 0 && iIn < 0 && iOut < 0)) {
      throw new Error('The CSV needs at least Date and Amount columns.');
    }

    // Rows already imported, counted: a file can hold the same purchase twice
    // on one day, and only copies beyond what the budget holds are new (as in
    // the bank file import).
    const have = new Map();
    for (const t of b.transactions) if (t.importKey) have.set(t.importKey, (have.get(t.importKey) || 0) + 1);
    const byName = new Map(b.envelopes.map((e) => [e.name.toLowerCase(), e]));
    if (!Array.isArray(b.accounts)) b.accounts = [];
    const result = { imported: 0, income: 0, duplicates: 0, skipped: 0, envelopesCreated: 0 };

    for (const r of rows.slice(1)) {
      const get = (i) => (i >= 0 && r[i] != null ? String(r[i]).trim() : '');
      const date = normalizeDate(get(iDate));
      let cents;
      if (iAmount >= 0) cents = parseMoney(get(iAmount));
      else cents = (parseMoney(get(iIn) || '0') || 0) - (parseMoney(get(iOut) || '0') || 0);
      // Cut to what a saved budget allows (as the Actual import does), so a long
      // field cannot make the budget unsaveable; an amount past the limit is skipped.
      const payee = get(iPayee).slice(0, 500);
      if (!date || Number.isNaN(cents) || cents === 0 || Math.abs(cents) > MAX_CENTS || /^transfer\s*(?::|to\s|from\s)/i.test(payee)) {
        result.skipped++;
        continue;
      }
      let category = get(iCat);
      let group = get(iGroup);
      // "Group: Category" in one column
      if (!group && category.includes(':') && !INCOME_CATEGORIES.includes(category.toLowerCase())) {
        const idx = category.indexOf(':');
        group = category.slice(0, idx).trim();
        category = category.slice(idx + 1).trim();
      }
      category = category.slice(0, 200);
      group = group.slice(0, 200);
      const notes = get(iNotes).slice(0, 2000);
      const key = [date, payee, cents, category, notes].join('|');
      if (have.get(key) > 0) {
        have.set(key, have.get(key) - 1);
        result.duplicates++;
        continue;
      }

      // The account first: a row in an off-budget account has no envelope.
      // Without an Account column rows go to the first budget account; an
      // account the file names that does not exist yet is made on budget.
      const accountName = get(iAccount).slice(0, 200);
      const acct = accountName
        ? b.accounts.find((a) => a.name.toLowerCase() === accountName.toLowerCase())
        : b.accounts.find((a) => !a.offBudget) || b.accounts[0];
      const onBudget = !acct || !acct.offBudget;
      const isIncome = INCOME_CATEGORIES.includes(category.toLowerCase())
        || group.toLowerCase() === 'income'
        || (!category && cents > 0);
      let envelopeId = null;
      if (!isIncome && onBudget) {
        if (!category) { result.skipped++; continue; }
        let env = byName.get(category.toLowerCase());
        if (!env) {
          env = addEnvelope(b, { name: category, group: group || 'Imported' });
          byName.set(category.toLowerCase(), env);
          result.envelopesCreated++;
        }
        envelopeId = env.id;
      }
      const accountId = acct ? acct.id : accountName ? addAccount(b, { name: accountName }).id : defaultAccountId(b);
      b.transactions.push({ id: newId(), date, payee, note: notes, amount: cents, envelopeId, accountId, importKey: key });
      result.imported++;
      if (isIncome && onBudget) result.income++;
    }
    return result;
  }

  // Accepts YYYY-MM-DD, YYYY/MM/DD and DD/MM/YYYY.
  // A real calendar date, or null (no 2024-31-12 or 2024-02-30).
  function realDate(y, m, d) {
    const yy = Number(y); const mm = Number(m); const dd = Number(d);
    if (yy < 1900 || yy > 2200 || mm < 1 || mm > 12 || dd < 1) return null;
    if (new Date(Date.UTC(yy, mm - 1, dd)).getUTCMonth() !== mm - 1) return null;
    return `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  }
  function normalizeDate(text) {
    let m = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m) return realDate(m[1], m[2], m[3]);
    m = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (m) return realDate(m[3], m[2], m[1]);
    return null;
  }

  // ---- Insights for the Reports page ----

  const monthEnd = (m) => {
    const [y, mo] = m.split('-').map(Number);
    return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`;
  };

  // Balance of on-budget and off-budget accounts at the end of each month.
  function netWorthSeries(b, months) {
    return months.map((m) => {
      const end = monthEnd(m);
      let onBudget = 0;
      let offBudget = 0;
      for (const t of b.transactions) {
        if (t.date > end) continue;
        if (isOnBudget(b, t.accountId)) onBudget += t.amount; else offBudget += t.amount;
      }
      return { month: m, onBudget, offBudget, total: onBudget + offBudget };
    });
  }

  // Spending per envelope group per month. Groups beyond `maxGroups` (by total)
  // fold into "Other" so a chart never needs more colours than it can show.
  function groupSpending(b, months, maxGroups = 6) {
    const index = new Map(months.map((m, i) => [m, i]));
    const groupOf = new Map(b.envelopes.map((e) => [e.id, e.group]));
    const totals = new Map();
    for (const t of b.transactions) {
      const i = index.get(monthOf(t.date));
      if (i === undefined || !t.envelopeId) continue;
      const g = groupOf.get(t.envelopeId) || 'Other';
      if (!totals.has(g)) totals.set(g, months.map(() => 0));
      totals.get(g)[i] -= t.amount;
    }
    const sum = (arr) => arr.reduce((a, v) => a + v, 0);
    const ranked = [...totals].filter(([, v]) => sum(v) > 0).sort((x, y) => sum(y[1]) - sum(x[1]));
    const keep = ranked.slice(0, maxGroups).map(([name, values]) => ({ name, values: values.map((v) => Math.max(0, v)) }));
    const rest = ranked.slice(maxGroups);
    if (rest.length) {
      keep.push({ name: 'Other', values: months.map((_, i) => Math.max(0, rest.reduce((a, [, v]) => a + v[i], 0))) });
    }
    return keep;
  }

  // Month-end forecast at the current spending pace. Only meaningful for the
  // month that contains `today`; returns null otherwise.
  function monthForecast(b, month, today) {
    if (monthOf(today) !== month) return null;
    const day = Number(today.slice(8, 10));
    const days = Number(monthEnd(month).slice(8, 10));
    const pace = days / Math.max(1, day);
    let spent = 0;
    const atRisk = [];
    const ix = ledgerIndex(b);
    for (const env of b.envelopes) {
      if (isHidden(b, env)) continue;
      const st = statusIn(ix, env.id, month);
      const out = Math.max(0, -st.activity);
      spent += out;
      if (out === 0) continue;
      const projected = Math.round(out * pace);
      const short = projected - out - st.available;
      if (short > 0) atRisk.push({ id: env.id, name: env.name, projected, short });
    }
    atRisk.sort((x, y) => y.short - x.short);
    return { day, days, spent, projected: Math.round(spent * pace), atRisk };
  }

  // What an envelope has done lately: six months of spending ending at `month`,
  // the average of earlier active months, a month-end pace and the latest rows.
  function envelopeInsight(b, envId, month, today) {
    const status = envelopeStatus(b, envId, month);
    const months = [];
    for (let i = 5; i >= 0; i--) months.push(shiftMonth(month, -i));
    const history = months.map((m) => ({ month: m, spent: 0 }));
    const active = new Set();
    const end = monthEnd(month);
    const rows = [];
    for (const t of b.transactions) {
      if (t.envelopeId !== envId || t.date > end) continue;
      rows.push(t);
      const h = history.find((x) => x.month === monthOf(t.date));
      if (h) { h.spent -= t.amount; active.add(h.month); }
    }
    const earlier = history.slice(0, 5).filter((h) => active.has(h.month));
    const average = earlier.length ? Math.round(earlier.reduce((a, h) => a + h.spent, 0) / earlier.length) : null;
    let pace = null;
    if (today && monthOf(today) === month) {
      const day = Number(today.slice(8, 10));
      const days = Number(end.slice(8, 10));
      pace = Math.round(history[5].spent / Math.max(1, day) * days);
    }
    const recent = rows
      .sort((x, y) => (y.date < x.date ? -1 : y.date > x.date ? 1 : 0))
      .slice(0, 5)
      .map((t) => ({ id: t.id, date: t.date, payee: t.payee, amount: t.amount }));
    return { status, history, average, pace, recent };
  }

  // When will each savings target be reached at the recent saving rate?
  // Uses the average assigned over the last 3 months.
  function targetForecasts(b, month) {
    const out = [];
    const ix = ledgerIndex(b);
    for (const env of b.envelopes) {
      const t = envTarget(env);
      if (!t || !['balance', 'byDate'].includes(t.type) || isHidden(b, env)) continue;
      const st = statusIn(ix, env.id, month);
      const remaining = t.amount - st.available;
      let assigned = 0;
      for (let k = 0; k < 3; k++) assigned += assignedIn(b, shiftMonth(month, -k), env.id);
      const rate = Math.round(assigned / 3);
      let eta = null;
      if (remaining <= 0) eta = month;
      else if (rate > 0) eta = shiftMonth(month, Math.ceil(remaining / rate));
      const onTrack = t.type === 'byDate' ? !!eta && eta <= t.date : null;
      out.push({ id: env.id, name: env.name, amount: t.amount, available: st.available, remaining: Math.max(0, remaining), rate, eta, due: t.date || null, onTrack });
    }
    return out;
  }

  // Goals sit above envelopes: an amount to reach across some accounts, some
  // envelopes, or your whole net worth, optionally by a month.
  //   { id, name, amount, by: 'YYYY-MM' | null, source: 'accounts' | 'envelopes' | 'networth', ids: [], celebrated: 0 }
  const GOAL_SOURCES = ['accounts', 'envelopes', 'networth'];
  const MILESTONES = [25, 50, 75, 100];

  function normalizeGoal(b, g) {
    const name = String(g.name || '').trim();
    if (!name) throw new Error('Give the goal a name.');
    const amount = Number(g.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw new Error('The goal amount must be more than zero.');
    checkCents(amount);
    const by = g.by || null;
    if (by && !MONTH_RE.test(by)) throw new Error('The goal date must be a month.');
    if (!GOAL_SOURCES.includes(g.source)) throw new Error('Choose what the goal tracks.');
    const known = g.source === 'accounts' ? (b.accounts || []).map((a) => a.id)
      : g.source === 'envelopes' ? b.envelopes.map((e) => e.id) : [];
    const ids = g.source === 'networth' ? [] : [...new Set(g.ids || [])].filter((id) => known.includes(id));
    if (g.source !== 'networth' && !ids.length) {
      throw new Error(g.source === 'accounts' ? 'Pick at least one account.' : 'Pick at least one envelope.');
    }
    return { name, amount, by, source: g.source, ids };
  }

  function addGoal(b, g) {
    if (!Array.isArray(b.goals)) b.goals = [];
    const goal = { id: newId(), ...normalizeGoal(b, g), celebrated: 0, createdAt: todayISO() };
    b.goals.push(goal);
    return goal;
  }

  function updateGoal(b, id, g) {
    const goal = (b.goals || []).find((x) => x.id === id);
    if (!goal) throw new Error('Unknown goal.');
    Object.assign(goal, normalizeGoal(b, g));
    // A higher amount can un-reach milestones; let them be celebrated again.
    goal.celebrated = Math.min(goal.celebrated || 0, goalStatus(b, goal, monthOf(todayISO())).milestone);
    return goal;
  }

  function removeGoal(b, id) {
    b.goals = (b.goals || []).filter((g) => g.id !== id);
  }

  // Savings targets set on envelopes ("Have a balance", "Have a balance by a
  // date") as goals, so the Goals page shows them too. Built fresh each time;
  // the celebrated milestone lives on the envelope.
  function envelopeGoals(b) {
    const tracked = new Set((b.goals || []).filter((g) => g.source === 'envelopes' && g.ids.length === 1).map((g) => g.ids[0]));
    return b.envelopes
      .filter((env) => env.target && ['balance', 'byDate'].includes(env.target.type) && env.target.amount > 0
        && !isHidden(b, env) && !tracked.has(env.id))
      .map((env) => ({
        id: `env:${env.id}`, envelopeId: env.id, name: env.name, amount: env.target.amount,
        by: env.target.type === 'byDate' ? env.target.date || null : null,
        source: 'envelopes', ids: [env.id], fromEnvelope: true, celebrated: env.goalCelebrated || 0,
      }));
  }

  // What the goal's money adds up to at the end of `month`.
  function goalValue(b, goal, month) {
    return goalValuesIn(goalIndex(b, goal), goal, [month])[0];
  }

  // A ledger index of just the goal's envelopes.
  function goalIndex(b, goal) {
    return ledgerIndex(b, goal.source === 'envelopes' && Array.isArray(goal.ids) ? new Set(goal.ids) : null);
  }

  // goalValue for each of `months`; account and net worth goals in one pass.
  function goalValuesIn(ix, goal, months) {
    const b = ix.b;
    const ends = months.map(monthEnd);
    if (goal.source === 'envelopes') {
      return months.map((month) => goal.ids.reduce((sum, id) => (b.envelopes.some((e) => e.id === id) ? sum + ix.ledger(ix.find(id), month).available : sum), 0));
    }
    const ids = goal.source === 'accounts' ? new Set(goal.ids) : null;
    const sums = months.map(() => 0);
    for (const t of b.transactions) {
      if (ids && !ids.has(t.accountId)) continue;
      for (let k = 0; k < ends.length; k++) if (t.date <= ends[k]) sums[k] += t.amount;
    }
    return sums;
  }

  // Progress, history and a forecast for one goal, as of `month`.
  function goalStatus(b, goal, month, historyMonths = 12) {
    return goalStatusIn(goalIndex(b, goal), goal, month, historyMonths);
  }

  // goalStatus of each of `goals` (the Goals page and the side card show them
  // all), sharing one ledger index instead of one pass per goal.
  function goalStatuses(b, goals, month, historyMonths = 12) {
    const ix = ledgerIndex(b);
    return goals.map((goal) => goalStatusIn(ix, goal, month, historyMonths));
  }

  function goalStatusIn(ix, goal, month, historyMonths) {
    const months = [];
    for (let k = historyMonths - 1; k >= 0; k--) months.push(shiftMonth(month, -k));
    const values = goalValuesIn(ix, goal, months);
    const history = months.map((m, i) => ({ month: m, value: values[i] }));
    const value = history[history.length - 1].value;
    const progress = Math.max(0, Math.min(1, value / goal.amount));
    const remaining = Math.max(0, goal.amount - value);
    // Average change over the last three months, counted only from when
    // saving started: money put aside this month for a new goal is a pace
    // of that much a month, not a third of it.
    const last = history.length - 1;
    let from = Math.max(0, last - 3);
    // A negative value (net worth while in debt) is progress too, not "not started".
    while (from < last - 1 && history[from].value === 0 && history[from + 1].value === 0) from++;
    const span = last - from || 1;
    const rate = Math.round((value - history[from].value) / span);
    let eta = null;
    if (remaining === 0) eta = month;
    else if (rate > 0) eta = shiftMonth(month, Math.ceil(remaining / rate));
    let monthsLeft = null;
    let neededPerMonth = null;
    let onTrack = null;
    if (goal.by) {
      const [y1, m1] = month.split('-').map(Number);
      const [y2, m2] = goal.by.split('-').map(Number);
      monthsLeft = (y2 - y1) * 12 + (m2 - m1);
      neededPerMonth = remaining === 0 ? 0 : monthsLeft > 0 ? Math.ceil(remaining / monthsLeft) : remaining;
      onTrack = remaining === 0 || (!!eta && eta <= goal.by);
    }
    const pct = progress * 100;
    const milestone = MILESTONES.filter((m) => pct >= m).pop() || 0;
    // First month in the history each milestone was reached.
    const reached = MILESTONES.map((m) => {
      const hit = history.find((h) => h.value >= (goal.amount * m) / 100);
      return { percent: m, month: pct >= m ? (hit ? hit.month : month) : null };
    });
    return { value, progress, remaining, rate, eta, monthsLeft, neededPerMonth, onTrack, milestone, milestones: reached, history };
  }

  // Group colours: one of GROUP_COLORS poster colours per group, kept in
  // b.groupColors by group name. New groups get the least used colour that
  // differs from the group above them, so neighbours never match.
  const GROUP_COLORS = 16;
  function groupNames(b) {
    return [...new Set(b.envelopes.map((e) => e.group))];
  }
  // Colours are stored by group name, so a name such as "constructor" or
  // "__proto__" would be an unsafe key that the save check refuses: those
  // groups get a colour worked out each time and nothing is stored for them.
  const colorKey = (name) => typeof name === 'string' && !FORBIDDEN_KEYS.has(name);
  function groupColor(b, name) {
    const c = b.groupColors && Object.prototype.hasOwnProperty.call(b.groupColors, name) ? b.groupColors[name] : undefined;
    return Number.isInteger(c) && c >= 0 && c < GROUP_COLORS ? c : 0;
  }
  function ensureGroupColors(b) {
    if (!b.groupColors || typeof b.groupColors !== 'object') b.groupColors = {};
    const names = groupNames(b).filter(colorKey);
    let changed = false;
    names.forEach((name, i) => {
      const c = Object.prototype.hasOwnProperty.call(b.groupColors, name) ? b.groupColors[name] : undefined;
      if (Number.isInteger(c) && c >= 0 && c < GROUP_COLORS) return;
      const used = new Array(GROUP_COLORS).fill(0);
      for (const n of names) {
        const v = Object.prototype.hasOwnProperty.call(b.groupColors, n) ? b.groupColors[n] : undefined;
        if (Number.isInteger(v) && v >= 0 && v < GROUP_COLORS) used[v]++;
      }
      const above = i > 0 ? b.groupColors[names[i - 1]] : -1;
      let best = -1;
      for (let k = 0; k < GROUP_COLORS; k++) {
        if (k === above) continue;
        if (best < 0 || used[k] < used[best]) best = k;
      }
      b.groupColors[name] = best;
      changed = true;
    });
    // Forget colours of groups that no longer exist.
    for (const n of Object.keys(b.groupColors)) {
      if (!names.includes(n)) { delete b.groupColors[n]; changed = true; }
    }
    return changed;
  }
  function setGroupColor(b, group, color) {
    if (!Number.isInteger(color) || color < 0 || color >= GROUP_COLORS) throw new Error('Unknown colour.');
    if (!groupNames(b).includes(group)) throw new Error('Unknown group.');
    if (!colorKey(group)) throw new Error('Rename this group to give it its own colour.');
    b.groupColors[group] = color;
  }

  // Monthly recap: what happened in `month`, including overspending and
  // envelopes that keep running short.
  function recap(b, month) {
    const prev = shiftMonth(month, -1);
    const r = report(b, month, 2);
    const income = r.income[1];
    const spending = r.spending[1];
    const ix = ledgerIndex(b);
    const view = viewIn(ix, month);
    const envs = view.groups.flatMap((g) => g.envelopes);
    const assigned = envs.reduce((s, e) => s + e.assigned, 0);
    const overspent = envs.filter((e) => e.available < 0).map((e) => {
      const env = b.envelopes.find((x) => x.id === e.id);
      return { id: e.id, name: e.name, amount: -e.available, carried: !!(env && carriesIn(env, month)) };
    }).sort((x, y) => y.amount - x.amount);
    // Envelopes overspent in at least 3 of the last 4 months.
    const hints = [];
    for (const env of b.envelopes) {
      let count = 0;
      let spent = 0;
      for (let k = 0; k < 4; k++) {
        const m = shiftMonth(month, -k);
        const st = statusIn(ix, env.id, m);
        if (st.available < 0) count++;
        if (k < 3) spent -= st.activity;
      }
      if (count >= 3) {
        const avg = Math.round(spent / 3);
        const suggest = Math.ceil(avg / 500) * 500; // round up to 5
        // Only a real raise: not "0.00", and never below what the target already asks.
        const now = env.target ? (targetNeed(env.target, month, 0, 0, r.income[1]).monthAmount || 0) : 0;
        if (suggest <= 0 || suggest <= now) continue;
        hints.push({ id: env.id, name: env.name, months: count, suggest });
      }
    }
    const top = r.rows.map((row) => ({ id: row.id, name: row.name, amount: row.perMonth[1], before: row.perMonth[0] }))
      .filter((x) => x.amount > 0).sort((x, y) => y.amount - x.amount).slice(0, 5);
    const txs = b.transactions.filter((t) => monthOf(t.date) === month && t.envelopeId && t.amount < 0);
    const biggest = txs.sort((x, y) => x.amount - y.amount)[0] || null;
    const goals = [...(b.goals || []), ...envelopeGoals(b)].map((g) => {
      const [now, before] = goalValuesIn(ix, g, [month, prev]);
      return { id: g.id, name: g.name, now, change: now - before, amount: g.amount, progress: Math.max(0, Math.min(1, now / g.amount)) };
    });
    const worth = netWorthSeries(b, [prev, month]);
    return {
      month,
      income,
      spending,
      saved: income - spending,
      savedBefore: r.income[0] - r.spending[0],
      spendingBefore: r.spending[0],
      assigned,
      readyToAssign: view.readyToAssign,
      overspent,
      hints,
      top,
      biggest: biggest ? { payee: biggest.payee, amount: -biggest.amount, date: biggest.date, envelopeId: biggest.envelopeId } : null,
      transactions: b.transactions.filter((t) => monthOf(t.date) === month).length,
      goals,
      netWorth: worth[1].total,
      netWorthChange: worth[1].total - worth[0].total,
    };
  }

  // What is overspent in `month` and comes off next month's Ready to Assign:
  // envelopes that carry their overspending do not count (it stays in them).
  // Pass the month's view when there is one: it is not built again.
  function overspentComingOff(b, month, view) {
    const envs = (view || viewIn(ledgerIndex(b), month)).groups.flatMap((g) => g.envelopes);
    return envs.filter((e) => e.available < 0 && !e.inbox && !carriesIn(b.envelopes.find((x) => x.id === e.id) || {}, month))
      .reduce((t, e) => t - e.available, 0);
  }

  // Streaks, counted back from `month` (inclusive) while the condition holds.
  // One ledger index serves every month (each envelope is walked forward
  // once), and income, spending and assignments are added up once for all
  // months, instead of the whole history again for every month counted.
  function streaks(b, month) {
    const ix = ledgerIndex(b);
    const first = ix.firstMonth();
    if (!first) return { noOverspending: 0, allAssigned: 0, saving: 0 };
    // The months a streak can count, newest first.
    const back = [];
    for (let m = month; m >= first && back.length < 240; m = shiftMonth(m, -1)) back.push(m);
    const count = (test) => {
      let n = 0;
      while (n < back.length && test(back[n])) n++;
      return n;
    };
    const active = new Set(); // months with transactions
    const ready = readyByMonth(ix, active);
    const hasActivity = (m) => active.has(m) || !!b.assignments[m];
    // report(b, m, 1) for each month, read from one report over all of them.
    let all = null;
    let at = null;
    const monthReport = (m) => {
      if (!all) {
        all = report(b, month, back.length);
        at = new Map(all.months.map((x, i) => [x, i]));
      }
      const i = at.get(shiftMonth(m, 0));
      if (i !== undefined) return { income: all.income[i], spending: all.spending[i] };
      const one = report(b, m, 1);
      return { income: one.income[0], spending: one.spending[0] };
    };
    return {
      noOverspending: count((m) => hasActivity(m) && b.envelopes.every((e) => ix.ledger(ix.find(e.id), m).available >= 0)),
      allAssigned: count((m) => hasActivity(m) && ready(m) === 0),
      saving: count((m) => {
        const r = monthReport(m);
        return hasActivity(m) && r.income > 0 && r.income > r.spending;
      }),
    };
  }

  // Ready to Assign for many months of one budget. Whole cents whose total
  // stays within Number.MAX_SAFE_INTEGER add up exactly in any order, so then
  // income and assignments are summed once, month by month, and each month
  // reads the running totals: the same number readyToAssign gives. Anything
  // else (fractions of a cent, odd values) goes through readyIn, which adds
  // up in readyToAssign's own order. The same pass puts every transaction's
  // month in `active`.
  function readyByMonth(ix, active) {
    const b = ix.b;
    let exact = true;
    let size = 0;
    const income = new Map();
    for (const t of b.transactions) {
      const m = monthOf(t.date);
      active.add(m);
      if (!exact || !countsAsIncome(b, t)) continue;
      if (!Number.isSafeInteger(t.amount)) { exact = false; continue; }
      size += Math.abs(t.amount);
      income.set(m, (income.get(m) || 0) + t.amount);
    }
    const assigned = new Map();
    for (const m of Object.keys(b.assignments)) {
      const row = b.assignments[m];
      if (!exact || !row || typeof row !== 'object') { exact = false; break; }
      for (const v of Object.values(row)) {
        if (!Number.isSafeInteger(v)) { exact = false; break; }
        size += Math.abs(v);
        assigned.set(m, (assigned.get(m) || 0) + v);
      }
    }
    if (!exact || size > Number.MAX_SAFE_INTEGER) return (m) => readyIn(ix, m);
    // Total of the months up to and including `m`.
    const upTo = (byMonth) => {
      const keys = [...byMonth.keys()].sort();
      const sums = [];
      let sum = 0;
      for (const k of keys) sums.push((sum += byMonth.get(k)));
      return (m) => {
        let lo = 0;
        let hi = keys.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (keys[mid] <= m) lo = mid + 1; else hi = mid;
        }
        return lo ? sums[lo - 1] : 0;
      };
    };
    const incomeTo = upTo(income);
    const assignedTo = upTo(assigned);
    return (m) => {
      let overspent = 0;
      for (const env of b.envelopes) overspent += ix.ledger(env, m).absorbed;
      return incomeTo(m) - assignedTo(m) - overspent;
    };
  }

  const api = {
    create, addEnvelope, removeEnvelope, addTransaction, removeTransaction,
    setAssigned, assignedIn, readyToAssign, envelopeStatus, envelopeInsight, monthView,
    shiftMonth, parseMoney, formatMoney, toInput, fromJSON,
    DOC_ID_RE, setTarget, normalizeTarget, targetText, monthIncome, fundAllTargets, weekdaysInMonth,
    updateEnvelope, carriesIn, carrySpan, deleteEnvelope, updateTransaction, transactionKind,
    moveGroup, moveEnvelope, childrenOf, updateRecurring, upcoming,
    accountTransactionsToDelete, deleteAccountTransactions, isInbox,
    overspentComingOff, envelopeGoals, validateBudget, keepHistory, groupColor,
    payeeList, renamePayees, savePayeeRule, removePayeeRule, matchPayeeRule, applyPayeeRule, applyPayeeRules,
    matchTransfers, findTransferPairs, linkTransfer, startingBalanceOverlap, fixStartingBalance,
    addAccount, updateAccount, deleteAccount, accountBalance, reconcileAccount, ensureAccounts,
    isOnBudget, transferNeedsEnvelope, countsAsIncome, isHidden, setGroupHidden, accountRegister,
    addRecurring, removeRecurring, applyRecurring, nextRecurringDate, report,
    netWorthSeries, groupSpending, monthForecast, targetForecasts,
    parseCsv, importTransactionsCsv,
    addGoal, updateGoal, removeGoal, goalValue, goalStatus, goalStatuses,
    GROUP_COLORS, ensureGroupColors, setGroupColor, groupNames,
    addSplit, splitLegs, moveMoney, payees, payeeMemory, searchTransactions, recap, streaks, monthEnd,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Budget = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
