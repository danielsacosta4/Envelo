(function () {
  const B = Budget;
  const F = typeof Finance !== 'undefined' ? Finance : null; // company calculations, when loaded

  const $ = (sel) => document.querySelector(sel);

  // Month fields. <input type="month"> is a plain text box in some browsers
  // (Firefox on desktop, older Safari), where "12" is not a month. Each one
  // becomes a month list and a year list; the original input stays (hidden)
  // and its value reads and writes "YYYY-MM" through them, so code that uses
  // form.field.value is unchanged.
  function monthPickers() {
    const year = new Date().getFullYear();
    const names = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleString(undefined, { month: 'long' }));
    document.querySelectorAll('input[type="month"]').forEach((input) => {
      const box = document.createElement('span');
      box.className = 'month-pick';
      const m = document.createElement('select');
      m.setAttribute('aria-label', 'Month');
      m.innerHTML = `<option value="">—</option>${names.map((n, i) => `<option value="${String(i + 1).padStart(2, '0')}">${n}</option>`).join('')}`;
      const y = document.createElement('select');
      y.setAttribute('aria-label', 'Year');
      const years = [];
      for (let k = year - 40; k <= year + 40; k++) years.push(k);
      y.innerHTML = `<option value="">—</option>${years.map((k) => `<option value="${k}">${k}</option>`).join('')}`;
      input.type = 'hidden';
      input.after(box);
      box.append(m, y);
      // Picking a month alone fills in the year (this year, or next if the month has passed).
      m.addEventListener('change', () => {
        if (m.value && !y.value) {
          const now = new Date();
          y.value = String(Number(m.value) < now.getMonth() + 1 ? year + 1 : year);
        }
        if (!m.value) y.value = '';
      });
      y.addEventListener('change', () => { if (y.value && !m.value) m.value = '01'; if (!y.value) m.value = ''; });
      Object.defineProperty(input, 'value', {
        configurable: true,
        get: () => (m.value && y.value ? `${y.value}-${m.value}` : ''),
        set: (v) => {
          const match = /^(\d{4})-(\d{2})/.exec(String(v || ''));
          if (match && !y.querySelector(`option[value="${match[1]}"]`)) y.insertAdjacentHTML('beforeend', `<option value="${match[1]}">${match[1]}</option>`);
          y.value = match ? match[1] : '';
          m.value = match ? match[2] : '';
        },
      });
    });
  }
  monthPickers();
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const thisMonth = () => todayISO().slice(0, 7);
  const money = (c) => B.formatMoney(c, budget.currency);
  // Building an Intl formatter costs far more than using one (a long register asks for
  // thousands), so each set of options gets one, kept for the page's life.
  const intlFormats = new Map();
  function intlFormat(kind, opts) {
    const key = `${kind} ${JSON.stringify(opts)}`;
    let f = intlFormats.get(key);
    if (!f) {
      f = kind === 'date' ? new Intl.DateTimeFormat(undefined, opts) : new Intl.NumberFormat(undefined, opts);
      intlFormats.set(key, f);
    }
    return f;
  }

  // Theme: a per-device preference, so it lives in this browser only.
  const THEME_KEY = 'envelo.theme';
  function readTheme() {
    try { return localStorage.getItem(THEME_KEY) || 'auto'; } catch { return 'auto'; }
  }
  function applyTheme(theme) {
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* storage blocked: theme still applies now */ }
    syncThemeColor();
  }
  // The browser's bar matches the page: Studio's paper (light or dark), Classic's coral.
  const darkMQ = window.matchMedia('(prefers-color-scheme: dark)');
  function syncThemeColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const root = document.documentElement;
    const dark = root.dataset.theme === 'dark' || (root.dataset.theme !== 'light' && darkMQ.matches);
    meta.content = root.dataset.style === 'classic' ? '#ff5a3c' : dark ? '#121314' : '#fbfaf7';
  }
  darkMQ.addEventListener('change', syncThemeColor);
  applyTheme(readTheme());

  // Style: Studio (default) or Classic. Per device.
  const STYLE_KEY = 'envelo.style';
  function readStyle() {
    try { return localStorage.getItem(STYLE_KEY) === 'classic' ? 'classic' : 'studio'; } catch { return 'studio'; }
  }
  function applyStyle(style) {
    document.documentElement.dataset.style = style;
    const field = document.getElementById('font-field');
    if (field) {
      field.hidden = style !== 'classic';
      const preview = document.getElementById('font-preview');
      if (preview) preview.hidden = style !== 'classic';
    }
    try { localStorage.setItem(STYLE_KEY, style); } catch { /* applies until reload */ }
    syncThemeColor();
  }
  applyStyle(readStyle());

  // Row size: a per-device preference, like the theme.
  const DENSITY_KEY = 'envelo.density';
  function readDensity() {
    try { return localStorage.getItem(DENSITY_KEY) || 'normal'; } catch { return 'normal'; }
  }
  function applyDensity(d) {
    document.documentElement.dataset.density = d;
    try { localStorage.setItem(DENSITY_KEY, d); } catch { /* applies until reload */ }
  }
  applyDensity(readDensity());

  // Font for numbers and titles: Poster (default), Classic or Modern. Per device.
  const FONT_KEY = 'envelo.font';
  function readFont() {
    try { return localStorage.getItem(FONT_KEY) || 'poster'; } catch { return 'poster'; }
  }
  function applyFont(f) {
    document.documentElement.dataset.font = f;
    try { localStorage.setItem(FONT_KEY, f); } catch { /* applies until reload */ }
  }
  applyFont(readFont());

  // Single-key shortcuts (N, E, M, T, /, ?, 1-5, the arrow keys): on unless turned off. Per device.
  // (WCAG 2.1.4: speech input and stray key presses must be able to avoid them.)
  const KEYS_KEY = 'envelo.keys';
  function readKeysOn() {
    try { return localStorage.getItem(KEYS_KEY) !== 'off'; } catch { return true; }
  }
  let keysOn = readKeysOn();
  function applyKeysOn(on) {
    keysOn = on;
    try { if (on) localStorage.removeItem(KEYS_KEY); else localStorage.setItem(KEYS_KEY, 'off'); } catch { /* applies until reload */ }
  }

  let budget = B.create();
  let month = thisMonth();
  let account = null;
  let revision = 0; // server revision this copy is based on
  let currentView = 'budget';
  let openAccountId = null;
  let editingTx = null;
  let editingDocId = null; // finance document this transaction is linked to
  let txSuggestion = null;
  let editingNoEnvelope = false; // the edited transaction is money out with no envelope

  // API

  // Identifies this tab, so it can ignore live updates about its own saves.
  const clientId = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;

  async function api(method, url, body, extraHeaders = {}) {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), 'X-Client-Id': clientId, ...extraHeaders },
      // The budget comes already as JSON (worked out once per change, see budgetJSON).
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status}).`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // Saving. Changes are sent to the server a moment after the last edit.
  // If a save fails, the data stays on screen and we retry.

  let saveTimer = null;
  let inFlight = false;
  let dirty = false;
  // Counts sessions in this tab (it goes up when one ends): a save, or a write of the offline
  // copy, started in an earlier session must not act on the next one.
  let sessionEpoch = 0;
  // Set while the conflict dialog waits for a choice: nothing is sent until then.
  let conflictPending = false;
  // Fingerprints (textHash) of the copies this tab sent whose answer never came back: the server
  // may hold one of them. Its "newer" copy is then this tab's own save, not another device's.
  let lostSends = [];
  const LOST_SENDS = 64; // at most, the oldest kept (about 1 KB in the copy kept on the device)
  // Set while the only unsaved changes are the ones opening the budget made (recurring
  // transactions that came due, group colours). The next open makes them again, so no copy of
  // them alone is kept on the device: it would come back later as a stale version.
  let settledOnly = false;

  function setSync(text, isError = false) {
    const el = $('#sync');
    el.textContent = text;
    el.classList.toggle('sync-error', isError);
  }

  // Why changes are not saved yet: null (nothing waiting), 'offline', 'retry' (a failed request,
  // tried again), 'refused' (the server will not take this copy) or 'conflict' (a version to pick).
  // It shows in Settings and in the status strip at the top of every page, which stays in view.
  let saveIssue = null;
  let saveIssueDetail = '';
  // Whether the last copy of unsent changes could be stored on this device. If not, closing
  // the tab loses them, and the page says so instead of saying they are kept.
  let pendingKept = true;
  const NOT_STORED = 'They could not be stored on this device, so they are only in this tab: keep it open';
  function saveIssueText() {
    switch (saveIssue) {
      case 'offline': return pendingKept
        ? 'Offline: changes are kept on this device and sent when you are back online.'
        : `Offline: changes are not saved. ${NOT_STORED} until you are back online.`;
      case 'retry': return `Not saved: ${saveIssueDetail} Retrying…${pendingKept ? '' : ` ${NOT_STORED}.`}`;
      case 'refused': return pendingKept ? 'Not saved. Your changes are kept on this device.' : `Not saved. ${NOT_STORED}.`;
      case 'conflict': return 'Not saved: waiting for your choice of version.';
      default: return '';
    }
  }
  function setSaveIssue(kind, detail = '') {
    saveIssue = kind;
    saveIssueDetail = detail;
    if (kind) setSync(saveIssueText(), true);
    renderSaveStatus();
  }
  function renderSaveStatus() {
    const el = $('#save-status');
    if (!el) return;
    const text = saveIssue ? saveIssueText()
      : account && navigator.onLine === false ? 'Offline: changes you make are kept on this device and sent when you are back online.' : '';
    if (el.textContent !== text) el.textContent = text;
    el.classList.toggle('bad', !!saveIssue);
  }
  // The error banner sticks below the status strip, however tall the strip is, and a field reached
  // with the keyboard scrolls clear of both (status.css uses the heights for scroll-padding-top).
  if (window.ResizeObserver && $('#save-status')) {
    const ro = new ResizeObserver(() => {
      const root = document.documentElement.style;
      root.setProperty('--save-status-h', `${$('#save-status').offsetHeight}px`);
      root.setProperty('--save-error-h', `${$('#error').hidden ? 0 : $('#error').offsetHeight}px`);
    });
    ro.observe($('#save-status'));
    ro.observe($('#error'));
  }
  window.addEventListener('offline', renderSaveStatus);

  // Streaks walk the whole history: worked out once per change of the budget,
  // not on every redraw. Every change goes through scheduleSave, and a budget
  // from elsewhere is a new object, so either one starts a fresh cache.
  let changeCount = 0;
  const streakCache = new WeakMap();
  function streaksFor(m) {
    let c = streakCache.get(budget);
    if (!c || c.changeCount !== changeCount) { c = { changeCount, byMonth: new Map() }; streakCache.set(budget, c); }
    if (!c.byMonth.has(m)) c.byMonth.set(m, B.streaks(budget, m));
    return c.byMonth.get(m);
  }
  // The budget as JSON, once per change: the save sends it, the copy kept on this device stores
  // it, and the next change keeps it to undo (or to go back to if the change fails).
  const jsonCache = { budget: null, changeCount: -1, text: '' };
  function budgetJSON() {
    if (jsonCache.budget !== budget || jsonCache.changeCount !== changeCount) {
      Object.assign(jsonCache, { budget, changeCount, text: JSON.stringify(budget) });
    }
    return jsonCache.text;
  }

  function scheduleSave() {
    // Every change is saved through here: a group it added gets its colour now,
    // before the budget is drawn (drawing never changes the budget).
    B.ensureGroupColors(budget);
    changeCount++;
    dirty = true;
    settledOnly = false;
    if (!conflictPending) setSync('Saving…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 300);
  }

  async function flush() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (inFlight || !dirty || !account) return;
    if (conflictPending) {
      // Not until a version is picked; keep the latest changes on this device meanwhile.
      keepPending();
      return;
    }
    inFlight = true;
    dirty = false;
    const body = budgetJSON();
    const online = navigator.onLine !== false; // sent while offline, it never leaves the device
    // An answer that comes after the session ended (signed out; maybe someone else has signed in
    // on this tab since) belongs to nobody here: it changes nothing, not the revision, not the
    // copies kept on this device and not the service worker's offline copy.
    const epoch = sessionEpoch;
    const ended = () => {
      if (epoch === sessionEpoch) return false;
      if (dirty && !saveTimer) scheduleSave(); // the new session's own changes, as after any save
      return true;
    };
    const saved = (rev, savedAt) => {
      revision = rev;
      lostSends = [];
      dropOwnPending();
      setSaveIssue(null);
      refreshCachedBudget(body, rev, savedAt);
      setSync(`Saved ${new Date(savedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`);
    };
    try {
      const res = await api('PUT', '/api/budget', body, { 'If-Match': String(revision) });
      if (ended()) return;
      saved(res.revision, res.savedAt);
    } catch (err) {
      if (ended()) return;
      if (err.status === 409 && sameCopy(err.data, body)) {
        // The server already holds this very copy: an earlier try reached it but its answer was
        // lost on the way back (the connection dropped). Nothing to choose: it is saved.
        saved(err.data.revision || 0, err.data.savedAt);
        if (dirty && !saveTimer) scheduleSave(); // changes made meanwhile, as after any save
        return;
      }
      if (err.status === 409 && ownLostSave(err.data)) {
        // The server holds an earlier copy from this tab whose answer was lost, and the changes
        // made since go on top of it: sent again right away, based on that revision.
        revision = err.data.revision || 0;
        lostSends = [];
        dirty = true;
        if (!saveTimer) scheduleSave();
        return;
      }
      if (err.status === 401) {
        // Keep the edits: they are sent once you sign in again.
        dirty = true;
        const kept = keepPending();
        inFlight = false;
        forgetCachedData();
        const ended = 'Your session ended. Sign in again: your unsaved changes are kept on this device and sent when you do.';
        showAuth(ended);
        kept.then((ok) => {
          if (ok || account || $('#auth-message').textContent !== ended) return;
          $('#auth-message').textContent = 'Your session ended. Sign in again in this tab: your unsaved changes could not be stored on this device, and they are sent when you sign in as long as this tab stays open.';
        });
        return;
      }
      if (err.status === 409) {
        // Another device saved first. Ask which version to keep.
        dirty = true;
        keepPending();
        inFlight = false;
        askConflict(err.data);
        return;
      }
      if (err.status === 400 || err.status === 413) {
        // Sending the same budget again would fail the same way: keep it on
        // this device and try again only after the next change.
        dirty = true;
        keepPending();
        setSaveIssue('refused');
        keepChecking();
        // Whether the changes could be kept on this device is in the status strip above.
        showError(err.status === 413
          ? `${err.message} Remove old transactions or attachments you no longer need, or ask whoever runs Envelo to raise the proxy's upload limit.`
          : `Not saved: ${err.message} Undo the last change (Ctrl+Z) or fix the record named, and Envelo will try again.`);
        // Nothing left to undo (the page was reopened): offer the saved copy.
        if (err.status === 400 && !undoStack.length) {
          api('GET', '/api/budget').then((latest) => askConflict(latest, {
            title: 'These changes cannot be saved',
            text: `The server refused this device's copy: ${err.message} Keep it to fix it here, or go back to the last saved version.`,
          })).catch(() => {});
        }
        return;
      }
      dirty = true;
      // No answer, or a failure on the way back: the server may have saved it all the same, even
      // when the connection dropped on the way. Not a send made offline (it never left the device).
      // The oldest stays whatever follows: every later copy is built on it, and the server may hold it.
      if ((!err.status || err.status >= 500) && online) {
        const sent = textHash(body);
        if (!lostSends.includes(sent)) {
          lostSends = lostSends.concat(sent);
          if (lostSends.length > LOST_SENDS) lostSends.splice(1, 1);
        }
      }
      keepPending({ again: true });
      setSaveIssue(navigator.onLine === false ? 'offline' : 'retry', err.message);
      saveTimer = setTimeout(flush, 5000);
    } finally {
      inFlight = false;
    }
    if (dirty && !saveTimer) scheduleSave();
  }

  function showError(msg) {
    const el = $('#error');
    el.textContent = msg;
    el.hidden = !msg;
    if (!msg && assignedError) {
      assignedError = null;
      document.querySelectorAll('#envelope-rows input[aria-invalid]').forEach((i) => { i.removeAttribute('aria-invalid'); i.removeAttribute('aria-describedby'); });
    }
  }
  // A11Y-18: a form error is tied to its field: marked invalid and described by the message.
  function markInvalid(field, msgEl) {
    if (!field) return;
    field.setAttribute('aria-invalid', 'true');
    const by = (field.getAttribute('aria-describedby') || '').split(/\s+/).filter((i) => i && i !== msgEl.id);
    field.setAttribute('aria-describedby', [...by, msgEl.id].join(' '));
  }
  function clearInvalid(form) {
    form.querySelectorAll('[aria-invalid]').forEach((field) => {
      field.removeAttribute('aria-invalid');
      const by = (field.getAttribute('aria-describedby') || '').split(/\s+/).filter((i) => i && !/-error$/.test(i));
      if (by.length) field.setAttribute('aria-describedby', by.join(' ')); else field.removeAttribute('aria-describedby');
    });
  }

  // Two devices changed the budget: this one has unsent changes and the
  // server has a newer version. Nothing is thrown away until you choose.
  let conflictLatest = null;
  const CONFLICT_TEXT = {
    title: 'Changed on another device',
    text: 'Your budget was saved from another device while this one had changes that were not sent yet. Which version do you want to keep?',
  };
  // Whether the copy a refused save got back from the server is this device's own budget.
  function sameCopy(latest, body) {
    if (!latest || !latest.budget) return false;
    try {
      return JSON.stringify(B.fromJSON(latest.budget, { trusted: true })) === body;
    } catch {
      return false;
    }
  }
  // Whether that copy is one this tab sent earlier and never heard back about.
  function ownLostSave(latest) {
    if (!lostSends.length || !latest || !latest.budget) return false;
    try {
      return lostSends.includes(textHash(JSON.stringify(B.fromJSON(latest.budget, { trusted: true }))));
    } catch {
      return false;
    }
  }
  // A budget's JSON in short: its length and a 53-bit hash (cyrb53).
  function textHash(text) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return `${text.length}.${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
  }
  // While a version choice waits, or after a refused save, nothing is sent by itself: every 5 s
  // the tab checks that the device still holds its copy, and stores it again if not (a tab that
  // opened meanwhile may have taken it over and removed it).
  let keepTimer = null;
  function keepChecking() {
    clearTimeout(keepTimer);
    keepTimer = setTimeout(() => {
      keepTimer = null;
      if (!account || !dirty || !(conflictPending || saveIssue === 'refused')) return;
      keepPending({ again: true });
      keepChecking();
    }, 5000);
  }
  function askConflict(latest, words = CONFLICT_TEXT) {
    conflictLatest = latest || {};
    conflictPending = true;
    $('#conflict-title').textContent = words.title;
    $('#conflict-text').textContent = words.text;
    const when = conflictLatest.savedAt ? new Date(conflictLatest.savedAt).toLocaleString() : '';
    $('#conflict-info').textContent = when ? `The other version was saved ${when}.` : '';
    setSaveIssue('conflict');
    const d = $('#conflict-dialog');
    if (!d.open) d.showModal();
    keepChecking();
  }
  function resolveConflict(keepMine) {
    const latest = conflictLatest || {};
    conflictLatest = null;
    conflictPending = false;
    lostSends = [];
    setSaveIssue(null);
    $('#conflict-dialog').close();
    if (keepMine) {
      revision = latest.revision || 0;
      scheduleSave();
    } else {
      budget = latest.budget ? B.fromJSON(latest.budget, { trusted: true }) : B.create();
      revision = latest.revision || 0;
      dirty = false;
      clearTimeout(saveTimer);
      saveTimer = null;
      dropOwnPending();
      undoStack.length = 0;
      setSync('Showing the latest version');
      settleLoaded();
      render();
    }
  }
  // A budget just loaded: add the scheduled transactions that came due, and give groups
  // saved without a colour (by an older version) theirs. Both are changes, saved as usual.
  function settleLoaded() {
    const due = B.applyRecurring(budget, todayISO()) > 0;
    if (B.ensureGroupColors(budget) || due) {
      const changed = dirty;
      scheduleSave();
      settledOnly = !changed;
    }
  }

  // Run a change, surface any validation error, then re-render and save.
  // The budget before the change is kept so the change can be undone from
  // the toast or with Ctrl+Z.
  const undoStack = [];
  // The caller keeps the undo step itself (pushed before or after the change).
  const OWN_UNDO = Symbol('own undo');
  // Returned by a change that turned out to change nothing (▲ on the first envelope): no undo
  // step, no save.
  const NO_CHANGE = Symbol('no change');
  // Run a change to the budget. All or nothing: if it fails part way, the
  // budget goes back to exactly how it was, so a half-done change (a split
  // removed but not re-added, money taken from one envelope but not given to
  // the other) can never be saved.
  // Every change is an undo step of its own, so Ctrl+Z never takes one back unnamed along with
  // the change before it. `undoLabel` names the step and is said in a toast with Undo; without
  // one, the step is named `quiet` and nothing is said. `focus` ({ action, id }): the control
  // Undo from the keyboard puts focus on (the row a delete took away).
  function attempt(fn, undoLabel = null, { quiet = 'the last change', focus = null } = {}) {
    const snapshot = budgetJSON();
    try {
      if (fn() === NO_CHANGE) {
        showError('');
        return true;
      }
      showError('');
      if (undoLabel !== OWN_UNDO) {
        undoStack.push({ label: undoLabel || quiet, snapshot, focus });
        if (undoStack.length > 25) undoStack.shift();
      }
      if (typeof undoLabel === 'string' && undoLabel) toast(undoLabel, { action: 'Undo', onAction: undo });
      else if (undoLabel !== OWN_UNDO) hideUndoToast();
      scheduleSave();
      render();
      return true;
    } catch (err) {
      budget = B.fromJSON(JSON.parse(snapshot), { trusted: true });
      showError(err.message);
      render();
      return false;
    }
  }

  // For dialogs that show their own error: run the change all-or-nothing and
  // return the error message (or null). On success it can be undone.
  function tryChange(fn, undoLabel) {
    const snapshot = budgetJSON();
    try {
      fn();
    } catch (err) {
      budget = B.fromJSON(JSON.parse(snapshot), { trusted: true });
      return err.message;
    }
    undoStack.push({ label: undoLabel, snapshot });
    if (undoStack.length > 25) undoStack.shift();
    hideUndoToast();
    showError('');
    scheduleSave();
    render();
    return null;
  }
  // A step kept without a toast of its own: a toast still offering Undo for an earlier change
  // goes, so its Undo can never take back this one instead.
  function hideUndoToast() {
    if (toastState.step && $('#toast').classList.contains('show')) hideToast();
  }

  // `ev`: Ctrl+Z, or the click on the toast's Undo.
  function undo(ev = null) {
    if (!account) return; // signed out: the next session starts with nothing to undo
    const last = undoStack.pop();
    if (!last) {
      toast('Nothing to undo');
      return;
    }
    const had = document.activeElement;
    const fromToast = !!had && $('#toast').contains(had);
    // Where focus was before it went to the toast (the toast drawn next forgets it).
    const toastBack = fromToast ? toastState.back : null;
    budget = B.fromJSON(JSON.parse(last.snapshot), { trusted: true });
    showError('');
    scheduleSave();
    render();
    Sounds.play('undo');
    toast(`Undone: ${last.label}`);
    // From the keyboard, focus the redraw took away comes back: to the row the undone change had
    // taken away (a delete), else the same control drawn anew. After a click or tap on Undo the
    // toast puts it back (never on a row's button, where an unseen focus would let Space act).
    const lost = () => !document.activeElement || document.activeElement === document.body || $('#toast').contains(document.activeElement);
    if (byPointer(ev) || !had || had === document.body || !lost()) return;
    const row = last.focus && [...document.querySelectorAll(`[data-action="${CSS.escape(last.focus.action)}"][data-id="${CSS.escape(last.focus.id)}"]`)].find(canFocus);
    if (row) row.focus();
    else focusAgain(fromToast ? toastBack : had);
  }

  // Animations. Skipped entirely when the device asks for reduced motion.
  const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Toasts: one message at a time, with an optional action such as Undo. #toast is a status
  // region in the page from the start (screen readers only hear changes to a region that already
  // exists). It waits while it is hovered or focused, and once it has faded it is emptied, so
  // nothing invisible can be reached with Tab.
  // `step`: the undo step a toast's Undo takes back (null for a toast without Undo).
  const toastState = { timer: null, gone: null, left: 0, started: 0, hover: false, focus: false, back: null, step: null };
  function hideToast() {
    const el = $('#toast');
    clearTimeout(toastState.timer);
    clearTimeout(toastState.gone);
    toastState.timer = null;
    toastState.hover = false;
    toastState.focus = false;
    el.classList.remove('show');
    el.querySelectorAll('button').forEach((b) => { b.inert = true; });
    toastState.gone = setTimeout(() => { el.textContent = ''; }, 300); // after the .25 s fade
  }
  function runToastTimer() {
    clearTimeout(toastState.timer);
    toastState.timer = null;
    if (toastState.hover || toastState.focus || !$('#toast').classList.contains('show')) return;
    toastState.started = Date.now();
    toastState.timer = setTimeout(hideToast, toastState.left);
  }
  function pauseToastTimer() {
    if (!toastState.timer) return;
    clearTimeout(toastState.timer);
    toastState.timer = null;
    // Left alone again, it stays at least long enough to read.
    toastState.left = Math.max(2000, toastState.left - (Date.now() - toastState.started));
  }
  const canFocus = (e) => !!e && e.nodeType === 1 && e.isConnected && !e.closest('[inert], [hidden], dialog:not([open])') && e.getClientRects().length > 0;
  // Focus on a control, or on the same control as the page draws it now (the same id, or the same
  // tag and data-* attributes), else on the heading of the page (without scrolling to it).
  function focusAgain(old) {
    let target = canFocus(old) ? old : null;
    if (!target && old && old.nodeType === 1) {
      const data = [...old.attributes].filter((a) => a.name.startsWith('data-'));
      const sel = old.id ? `#${CSS.escape(old.id)}`
        : data.length ? old.tagName.toLowerCase() + data.map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('') : '';
      if (sel) target = [...document.querySelectorAll(sel)].find(canFocus) || null;
    }
    if (!target) {
      const view = document.getElementById(`view-${currentView}`);
      target = [currentView === 'budget' ? $('#month-label') : null, ...(view ? view.querySelectorAll('h1, h2') : []), $('#month-label')].find(canFocus) || null;
      if (target && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      if (target) target.focus({ preventScroll: true });
      return;
    }
    target.focus();
  }
  function toast(message, { action = null, onAction = null, ms = action ? 5000 : 3200 } = {}) {
    const el = $('#toast');
    clearTimeout(toastState.gone);
    el.innerHTML = `<span>${esc(message)}</span>${action ? `<button type="button">${esc(action)}</button>` : ''}`;
    toastState.back = null;
    // Undo takes back the change this toast names, and only while it is still the last one.
    const step = onAction === undo ? undoStack[undoStack.length - 1] || null : null;
    toastState.step = step;
    if (action) {
      el.querySelector('button').addEventListener('click', (ev) => {
        const back = toastState.back;
        hideToast();
        if (!step || undoStack[undoStack.length - 1] === step) onAction(ev);
        // Unless the action moved focus itself, it goes back to where it was before the toast
        // (drawn anew by the action, as Undo does), else to the page's heading: never to nothing.
        const now = document.activeElement;
        if (!now || now === document.body || el.contains(now)) focusAgain(back);
      });
    }
    el.classList.remove('show');
    void el.offsetWidth; // restart the transition
    el.classList.add('show');
    toastState.left = action ? ms + 2000 : ms;
    runToastTimer();
  }
  {
    const el = $('#toast');
    el.addEventListener('mouseenter', () => { toastState.hover = true; pauseToastTimer(); });
    el.addEventListener('mouseleave', () => { toastState.hover = false; runToastTimer(); });
    el.addEventListener('focusin', (ev) => {
      if (!el.contains(ev.relatedTarget)) toastState.back = ev.relatedTarget;
      toastState.focus = true;
      pauseToastTimer();
    });
    el.addEventListener('focusout', (ev) => {
      if (el.contains(ev.relatedTarget)) return;
      toastState.focus = false;
      runToastTimer();
    });
  }

  function celebrate(message) {
    toast(message);
    if (reduceMotion() || !document.body.animate) return;
    const colors = ['#ff5a3c', '#1f8a5b', '#ffd23f', '#2d5bff', '#ff8fb1', '#f4efe4'];
    const layer = document.createElement('div');
    layer.className = 'confetti';
    document.body.appendChild(layer);
    const w = window.innerWidth;
    for (let i = 0; i < 70; i++) {
      const piece = document.createElement('i');
      piece.style.background = colors[i % colors.length];
      piece.style.left = `${Math.random() * w}px`;
      layer.appendChild(piece);
      const drift = (Math.random() - 0.5) * 240;
      const spin = (Math.random() - 0.5) * 1080;
      piece.animate([
        { transform: 'translate(0, -20px) rotate(0deg)', opacity: 1 },
        { transform: `translate(${drift}px, ${window.innerHeight + 40}px) rotate(${spin}deg)`, opacity: 0.9 },
      ], { duration: 1600 + Math.random() * 1200, delay: Math.random() * 300, easing: 'cubic-bezier(.2,.6,.4,1)', fill: 'forwards' });
    }
    setTimeout(() => layer.remove(), 3400);
  }

  // Money moving into envelopes. `prev` is the month view from before the
  // change; the page has already been re-rendered with the new numbers.
  // Banknotes arc from Ready to Assign into each envelope, the totals count
  // to their new values, progress bars grow, and the row shows what it got.
  function tweenMoney(el, from, to, duration) {
    if (!el || from === to) return;
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - t) ** 3;
      el.textContent = money(Math.round(from + (to - from) * eased));
      if (t < 1) requestAnimationFrame(step);
    };
    el.textContent = money(from);
    requestAnimationFrame(step);
  }

  function burst(x, y, colors) {
    for (let i = 0; i < 12; i++) {
      const s = document.createElement('i');
      s.className = 'spark';
      s.style.left = `${x}px`;
      s.style.top = `${y}px`;
      s.style.background = colors[i % colors.length];
      document.body.appendChild(s);
      const a = (i / 12) * Math.PI * 2;
      const r = 34 + Math.random() * 22;
      s.animate([
        { transform: 'translate(-50%, -50%) scale(1)', opacity: 1 },
        { transform: `translate(calc(-50% + ${Math.cos(a) * r}px), calc(-50% + ${Math.sin(a) * r}px)) rotate(${a}rad) scale(.3)`, opacity: 0 },
      ], { duration: 650, easing: 'cubic-bezier(.15,.7,.3,1)', fill: 'forwards' })
        .finished.then(() => s.remove(), () => s.remove());
    }
  }

  function fundFx(prev, envIds) {
    const before = new Map(prev.groups.flatMap((g) => g.envelopes).map((e) => [e.id, e]));
    const after = viewFor(month);
    const now = new Map(after.groups.flatMap((g) => g.envelopes).map((e) => [e.id, e]));
    const changed = envIds.filter((id) => before.has(id) && now.has(id) && now.get(id).assigned > before.get(id).assigned);
    if (!changed.length) return;
    // A target that became fully funded gets a stamp sound; otherwise coins.
    const funded = changed.some((id) => before.get(id).underfunded && !now.get(id).underfunded);
    if (reduceMotion() || !document.body.animate) {
      Sounds.play(funded ? 'stamp' : 'coin');
      return;
    }
    changed.slice(0, 6).forEach((_, i) => setTimeout(() => Sounds.play('coin', 0), 950 + i * 90));
    if (funded) setTimeout(() => Sounds.play('stamp'), 1150);

    const readyAmount = $('#kpis .rta .amount');
    const FLIGHT = 950;
    tweenMoney(readyAmount, prev.readyToAssign, after.readyToAssign, FLIGHT + changed.length * 90);
    if (readyAmount) {
      readyAmount.animate([
        { transform: 'scale(1)' }, { transform: 'scale(.94) rotate(-1deg)', offset: 0.25 }, { transform: 'scale(1)' },
      ], { duration: 420, easing: 'ease-out' });
    }
    const src = (readyAmount || $('#kpis .rta')).getBoundingClientRect();
    // When Ready to Assign is scrolled away, the notes enter from the top edge.
    const sx = src.left + src.width / 2;
    const sy = Math.max(-20, Math.min(window.innerHeight, src.top + src.height / 2));

    changed.slice(0, 8).forEach((id, k) => {
      const old = before.get(id);
      const env = now.get(id);
      const row = document.querySelector(`[data-env-row="${CSS.escape(id)}"]`);
      const input = row && row.querySelector('input[data-env]');
      if (!row || !input || !input.offsetParent) return;
      const delay = k * 90;
      const landAt = delay + FLIGHT;

      // Numbers and the progress bar start from their old values.
      const avail = row.querySelector('.chip');
      const bar = row.querySelector('.tbar > i');
      if (avail) avail.textContent = money(old.available);
      if (bar) {
        bar.style.transition = 'none';
        bar.style.width = `${Math.round((old.progress || 0) * 100)}%`;
        void bar.offsetWidth;
        bar.style.transition = '';
      }

      // More notes for bigger amounts.
      const added = env.assigned - old.assigned;
      const count = changed.length > 1 ? 3 : Math.max(4, Math.min(9, Math.ceil(Math.log10(Math.max(100, added)) * 2)));
      const dst = input.getBoundingClientRect();
      const dx = dst.left + dst.width / 2 - sx;
      const dy = dst.top + dst.height / 2 - sy;
      for (let n = 0; n < count; n++) {
        const note = document.createElement('div');
        note.className = 'bill';
        note.innerHTML = '<span>€</span>';
        note.style.left = `${sx - 27}px`;
        note.style.top = `${sy - 16}px`;
        document.body.appendChild(note);
        // A curved path through a random point above the line between the two.
        const cx = dx * (0.3 + Math.random() * 0.3) + (Math.random() - 0.5) * 160;
        const cy = Math.min(0, dy) * 0.5 - 80 - Math.random() * 90;
        const spin = (Math.random() - 0.5) * 50;
        const frames = [];
        for (let i = 0; i <= 12; i++) {
          const t = i / 12;
          const x = 2 * (1 - t) * t * cx + t * t * dx;
          const y = 2 * (1 - t) * t * cy + t * t * dy;
          const flutter = Math.cos(t * Math.PI * 3 + n);
          frames.push({
            transform: `translate(${x}px, ${y}px) rotate(${spin * Math.sin(t * Math.PI * 2) + t * 8}deg) scale(${(1.15 - t * 0.6).toFixed(3)}, ${((1.15 - t * 0.6) * (0.55 + 0.45 * Math.abs(flutter))).toFixed(3)})`,
            opacity: t < 0.08 ? t / 0.08 : t > 0.9 ? (1 - t) * 10 : 1,
            offset: t,
          });
        }
        note.animate(frames, { duration: FLIGHT, delay: delay + n * 55, easing: 'cubic-bezier(.45,0,.4,1)', fill: 'both' })
          .finished.then(() => note.remove(), () => note.remove());
      }

      setTimeout(() => {
        if (!row.isConnected) return;
        input.classList.remove('pulse');
        void input.offsetWidth;
        input.classList.add('pulse');
        row.classList.remove('got-money');
        void row.offsetWidth;
        row.classList.add('got-money');
        setTimeout(() => row.classList.remove('got-money'), 1200);
        if (avail) tweenMoney(avail, old.available, env.available, 600);
        if (bar) bar.style.width = `${Math.round((env.progress || 0) * 100)}%`;

        // "+€50.00" rises from the envelope.
        const box = (avail || input).getBoundingClientRect();
        const plus = document.createElement('div');
        plus.className = 'plus-money';
        plus.textContent = `+${money(added)}`;
        plus.style.left = `${box.left + box.width / 2}px`;
        plus.style.top = `${box.top}px`;
        document.body.appendChild(plus);
        plus.animate([
          { transform: 'translate(-50%, 6px) scale(.6)', opacity: 0 },
          { transform: 'translate(-50%, -14px) scale(1.15)', opacity: 1, offset: 0.25 },
          { transform: 'translate(-50%, -46px) scale(1)', opacity: 0 },
        ], { duration: 1300, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'forwards' })
          .finished.then(() => plus.remove(), () => plus.remove());

        // A target that is now fully funded gets a burst on its badge.
        const done = row.querySelector('.stamp.done');
        if (done && old.underfunded && !env.underfunded) {
          done.animate([
            { transform: 'scale(0)' }, { transform: 'scale(1.25)', offset: 0.6 }, { transform: 'scale(1)' },
          ], { duration: 450, easing: 'cubic-bezier(.3,1.6,.5,1)' });
          const d = done.getBoundingClientRect();
          burst(d.left + d.width / 2, d.top + d.height / 2, ['#ffd23f', '#1f8a5b', '#ff5a3c', '#2d5bff']);
        }
      }, landAt);
    });
  }

  // Collapsed groups are a per-device preference.
  const COLLAPSED_KEY = 'envelo.collapsed';
  function readCollapsed() {
    try { return JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]'); } catch { return []; }
  }
  function toggleCollapsed(name) {
    const list = new Set(readCollapsed());
    if (list.has(name)) list.delete(name); else list.add(name);
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...list])); } catch { /* still toggles until reload */ }
  }
  let showHidden = false;
  let reordering = false; // Reorder mode: arrows on groups and envelopes
  let assignedError = null; // A11Y-18: the envelope whose Assigned amount was refused (its field points at #error)

  // A month's figures, worked out once per change of the budget (like the streaks): the redraw,
  // the money animation and the checks around a change share them. Read-only.
  const viewCache = new WeakMap();
  function viewFor(m) {
    let c = viewCache.get(budget);
    if (!c || c.changeCount !== changeCount) { c = { changeCount, byMonth: new Map() }; viewCache.set(budget, c); }
    if (!c.byMonth.has(m)) c.byMonth.set(m, B.monthView(budget, m));
    return c.byMonth.get(m);
  }

  // Funding state of an envelope with a target: full, partial or none.
  function fundState(e) {
    if (!e.target) return '';
    if (!e.underfunded) return 'fund-full';
    return e.assigned > 0 || (e.progress || 0) > 0 ? 'fund-partial' : 'fund-none';
  }

  // The leading emoji of a name becomes its sticker; otherwise its first letter.
  const EMOJI_RE = /^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*|[\u{1F1E6}-\u{1F1FF}]{2})\s*/u;
  function splitEmoji(name) {
    const m = String(name || '').match(EMOJI_RE);
    return m ? { icon: m[1], text: name.slice(m[0].length) || name } : { icon: null, text: name };
  }
  function tile(name) {
    const { icon, text } = splitEmoji(name);
    return icon ? `<span class="tile" aria-hidden="true">${esc(icon)}</span>`
      : `<span class="tile letter" aria-hidden="true">${esc((text || '?').trim().charAt(0).toUpperCase())}</span>`;
  }

  // Available as a chip: green with money, yellow while a target still needs
  // money, red (and clickable, to cover it) when overspent, grey at zero.
  function chip(e) {
    if (e.available < 0) {
      const name = splitEmoji(e.name).text;
      return `<button type="button" class="chip avail neg" data-action="cover" data-id="${esc(e.id)}" title="Cover this overspending" aria-label="${esc(money(e.available))} overspent in ${esc(name)}: cover it">${esc(money(e.available))}</button>`;
    }
    const cls = e.available === 0 ? 'zero' : `pos ${e.underfunded ? 'low' : 'ok'}`;
    return `<span class="chip avail ${cls}">${esc(money(e.available))}</span>`;
  }

  // Sub-envelopes sit right under their parent. Returns rows in display order,
  // each with `kids` (on a parent) for its summary line.
  function familyOrder(list) {
    const ids = new Set(list.map((e) => e.id));
    const out = [];
    for (const e of list) {
      if (e.parentId && ids.has(e.parentId)) continue;
      const kids = list.filter((c) => c.parentId === e.id);
      out.push({ ...e, kids, isSub: false }, ...kids.map((c) => ({ ...c, isSub: true })));
    }
    return out;
  }
  function moveButtons(action, attr, label) {
    return `<span class="mover"><button type="button" class="icon-text" data-action="${action}" ${attr} data-dir="-1" aria-label="Move ${esc(label)} up" title="Move up">▲</button><button type="button" class="icon-text" data-action="${action}" ${attr} data-dir="1" aria-label="Move ${esc(label)} down" title="Move down">▼</button></span>`;
  }

  function envelopeRow(e, isHiddenRow = false) {
    const state = fundState(e);
    const pct = Math.round((e.progress || 0) * 100);
    const shared = sharedEnvelopeIds().has(e.id);
    const goal = e.target
      ? `<div class="goal ${e.underfunded ? 'short' : ''}">${esc(describeTarget(e))}${e.underfunded ? ` · needs ${esc(money(e.needed))}` : ''}</div>
        <div class="tbar ${state}" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"
          aria-label="${esc(e.name)} target ${pct}%"><i style="width:${pct}%"></i></div>`
      : '';
    const fund = isHiddenRow
      ? `<button type="button" class="btn sm" data-action="unhide-envelope" data-id="${esc(e.id)}">Unhide</button>`
      : e.underfunded
        ? `<button type="button" class="btn sm fund" data-action="fund" data-id="${esc(e.id)}" data-amount="${e.needed}" title="Assign ${esc(money(e.needed))}" aria-label="Assign ${esc(money(e.needed))} to ${esc(splitEmoji(e.name).text)}">Assign ${esc(money(e.needed))}</button>`
        : e.target ? '<span class="stamp pill funded done">Funded ✓</span>' : '';
    const { text } = splitEmoji(e.name);
    const kids = e.kids || [];
    const family = kids.length
      ? `<div class="family">${kids.length} inside · ${esc(money(kids.reduce((t, c) => t + c.available, e.available)))} available in all</div>`
      : '';
    const cell = reordering && !isHiddenRow ? moveButtons('move-env', `data-id="${esc(e.id)}"`, text) : fund;
    const inboxNote = e.inbox && e.activity < 0
      ? `<div class="goal short">${esc(money(-e.activity))} spent without an envelope, already taken from Ready to Assign. <button type="button" class="link" data-action="categorise" data-id="${esc(e.id)}">Give them envelopes →</button></div>`
      : '';
    return `<div class="env env-row${e.isSub ? ' sub' : ''}${kids.length ? ' parent' : ''}${e.id === selectedEnv ? ' selected' : ''}" data-env-row="${esc(e.id)}" data-id="${esc(e.id)}" role="row">
      <div class="env-cell" role="cell">${tile(e.name)}<div class="env-text">
        <div class="env-name"><button type="button" class="env-link" data-action="select-envelope" data-id="${esc(e.id)}" title="${esc(text)}">${esc(text)}</button>${e.overspent ? '<span class="stamp pill over">Overspent</span>' : ''}${shared ? '<span class="stamp pill shared" title="Shared with someone">Shared</span>' : ''}</div>
        ${goal}${family}${inboxNote}</div></div>
      <div class="c" data-label="Assigned" role="cell"><input type="text" inputmode="decimal" class="amt ${state}" aria-label="Assigned to ${esc(e.name)}" value="${B.toInput(e.assigned)}" data-env="${esc(e.id)}"${e.id === assignedError ? ' aria-invalid="true" aria-describedby="error"' : ''}></div>
      <div class="c spent" data-label="Spent" role="cell" style="--len:${money(e.activity).length}">${esc(money(e.activity))}</div>
      <div class="c" data-label="Available" role="cell">${chip(e)}</div>
      <div class="c fund-cell" role="cell">${cell}</div>
    </div>`;
  }

  function groupCard(g, visible, isCollapsed) {
    const color = B.groupColor(budget, g.name);
    const sum = (key) => visible.reduce((t, e) => t + e[key], 0);
    const availSum = sum('available');
    return `<section class="group gc-${color}${isCollapsed ? ' is-collapsed' : ''}" role="rowgroup">
      <div class="gh" role="row">
        <div class="gh-name" role="cell">
          <button type="button" class="color-dot" data-action="group-color" data-group="${esc(g.name)}" title="Change colour" aria-label="Change the colour of ${esc(g.name)}"></button>
          <button type="button" class="group-toggle" data-action="toggle-group" data-group="${esc(g.name)}" aria-expanded="${!isCollapsed}">
            <span class="chev" aria-hidden="true">${isCollapsed ? '▸' : '▾'}</span>${esc(g.name)}</button>
        </div>
        <div class="tot" role="cell" style="--len:${money(sum('assigned')).length}" title="${esc(money(sum('assigned')))}">${esc(money(sum('assigned')))}</div>
        <div class="tot" role="cell" style="--len:${money(sum('activity')).length}" title="${esc(money(sum('activity')))}">${esc(money(sum('activity')))}</div>
        <div class="tot tot-avail ${availSum < 0 ? 'neg' : ''}" role="cell" style="--len:${money(availSum).length}" title="${esc(money(availSum))}">${esc(money(availSum))}</div>
        <div class="g-act" role="cell">${reordering ? moveButtons('move-group', `data-group="${esc(g.name)}"`, g.name)
          : `<button type="button" class="icon-text" data-action="new-envelope" data-group="${esc(g.name)}" title="Add an envelope to this group" aria-label="Add an envelope to ${esc(g.name)}">+</button><button type="button" class="icon-text" data-action="hide-group" data-group="${esc(g.name)}" title="Hide this group" aria-label="Hide the group ${esc(g.name)}">Hide</button>`}</div>
      </div>
      ${familyOrder(visible).map((e) => envelopeRow(e)).join('')}
    </section>`;
  }

  function fmtMonthLong(m) {
    const [y, mo] = m.split('-').map(Number);
    return new Date(y, mo - 1, 1).toLocaleString(undefined, { month: 'long' });
  }

  // The KPI row: Ready to Assign, Assigned, Spent and the month's pace.
  // At exactly zero, with money assigned this month, the Ready card turns green
  // and gets a stamp; the first time each month it cheers.
  function renderKpis(view) {
    const envs = view.groups.flatMap((g) => g.envelopes);
    const sum = (k) => envs.reduce((t, e) => t + e[k], 0);
    const assigned = sum('assigned');
    const spent = -sum('activity') || 0;
    const assignedThisMonth = Object.values(budget.assignments[month] || {}).some((v) => v !== 0);
    const allAssigned = view.readyToAssign === 0 && assignedThisMonth && budget.envelopes.length > 0;
    const hasTargets = budget.envelopes.some((e) => e.target && !B.isHidden(budget, e));
    // Overspending this month only comes off Ready to Assign next month; say so.
    // Envelopes that carry their overspending keep it: it does not come off.
    const over = B.overspentComingOff(budget, month, view);
    const overLine = over > 0 && month === thisMonth()
      ? `<div class="over-line">${esc(money(over))} overspent: it comes off next month. <button type="button" class="link" data-action="cover-all">Cover it now</button></div>`
      : '';
    const rtaHtml = `<div class="kpi rta${view.readyToAssign < 0 ? ' neg' : ''}${allAssigned ? ' zero-done' : ''}">
      ${allAssigned ? `<div class="zero-stamp">Every ${esc(currencyWord())} has a job</div>` : ''}
      <div class="label">${view.readyToAssign < 0 ? 'Assigned too much' : 'Ready to assign'}</div>
      <div class="amount">${esc(money(view.readyToAssign))}</div>
      ${view.underfunded > 0
        ? `<div class="under-line">Targets need ${esc(money(view.underfunded))} <button type="button" class="btn sm yellow" data-action="fund-all">Fund all</button></div>`
        : hasTargets ? '<div class="under-line">✓ All targets funded</div>' : '<div class="under-line"></div>'}${overLine}</div>`;

    let paceHtml;
    const [y, m] = month.split('-').map(Number);
    const days = new Date(y, m, 0).getDate();
    if (month === thisMonth()) {
      const day = Number(todayISO().slice(8, 10));
      const usedPct = assigned > 0 ? Math.round((spent / assigned) * 100) : 0;
      paceHtml = `<div class="kpi pace"><div class="label">Day ${day} of ${days}</div>
        <div class="amount">${usedPct}% spent</div>
        <div class="pbar" title="Spent ${usedPct}% of what is assigned"><i style="width:${Math.min(100, Math.max(0, usedPct))}%"></i><b style="left:${Math.round((day / days) * 100)}%"></b></div>
        <small>of assigned · the line is today</small></div>`;
    } else {
      const overAll = envs.filter((e) => e.available < 0).reduce((t, e) => t - e.available, 0);
      paceHtml = `<div class="kpi pace"><div class="label">Overspent</div><div class="amount${overAll ? ' neg' : ''}">${esc(money(overAll))}</div></div>`;
    }
    $('#kpis').innerHTML = `${rtaHtml}
      <div class="kpi"><div class="label">Assigned</div><div class="amount">${esc(money(assigned))}</div></div>
      <div class="kpi"><div class="label">Spent</div><div class="amount">${esc(money(spent))}</div></div>
      ${paceHtml}`;
    // Studio sizes each amount by its length (studio.css), so a long one shrinks and a normal one does not.
    // The four cards share the longest length, so Ready to Assign and its siblings shrink together (--kpi-len).
    const kpiAmounts = [...$('#kpis').querySelectorAll('.amount')];
    kpiAmounts.forEach((a) => a.style.setProperty('--len', a.textContent.length));
    $('#kpis').style.setProperty('--kpi-len', Math.max(1, ...kpiAmounts.map((a) => a.textContent.length)));

    // A persistent live region (the cards are rebuilt each render): announce only real changes.
    // It also says reorder moves: what it last said about Ready to Assign is kept apart.
    const live = $('#rta-live');
    const newMonth = live && live.dataset.month && live.dataset.month !== month;
    const liveText = `${newMonth ? `${fmtMonthLong(month)} ${month.slice(0, 4)}: ` : ''}${view.readyToAssign < 0 ? 'Assigned too much' : 'Ready to Assign'} ${money(view.readyToAssign)}`;
    if (live) live.dataset.month = month;
    if (live && live.dataset.said !== liveText) { live.dataset.said = liveText; live.textContent = liveText; }
    const ready = $('#kpis .kpi.rta');
    const key = `envelo.cheered.${account ? account.email : ''}`;
    let cheered = '';
    try { cheered = localStorage.getItem(key) || ''; } catch { /* ignore */ }
    if (allAssigned && cheered !== month && month === thisMonth()) {
      try { localStorage.setItem(key, month); } catch { /* ignore */ }
      if (celebrateZeroArmed) {
        const stamp = ready.querySelector('.zero-stamp');
        if (stamp) stamp.classList.add('fresh');
        ready.classList.remove('cheer');
        void ready.offsetWidth;
        ready.classList.add('cheer');
        setTimeout(() => {
          celebrate(`🎉 Every ${currencyWord()} has a job`);
          Sounds.play('fanfare');
        }, 350);
      }
    }
  }
  // Only cheer for a change made on this screen, not on first load.
  let celebrateZeroArmed = false;

  // "euro", "dollar", "pound"... for the stamp, from the budget's currency.
  function currencyWord() {
    const names = { EUR: 'euro', USD: 'dollar', CAD: 'dollar', AUD: 'dollar', MXN: 'peso', GBP: 'pound', BRL: 'real', CHF: 'franc', JPY: 'yen', SEK: 'krona', NOK: 'krone', DKK: 'krone', PLN: 'złoty', CZK: 'koruna' };
    return names[budget.currency] || 'coin';
  }

  // Tab from an assigned amount commits it (a change event) before focus moves,
  // and the redraw replaces the next input; remember where Tab was heading.
  let tabTarget = null;
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Tab' || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    const t = ev.target;
    if (!t || !t.matches || !t.matches('#envelope-rows input[data-env]')) return;
    const all = [...document.querySelectorAll('#envelope-rows input[data-env]')].filter((i) => i.offsetParent);
    const next = all[all.indexOf(t) + (ev.shiftKey ? -1 : 1)];
    tabTarget = next ? next.dataset.env : null;
    setTimeout(() => { tabTarget = null; }, 0);
  });

  function renderBudget(view) {
    const collapsed = readCollapsed();
    const parts = [];
    const hiddenRows = [];
    for (const g of view.groups) {
      const groupHidden = (budget.hiddenGroups || []).includes(g.name);
      const visible = g.envelopes.filter((e) => !e.hidden);
      for (const e of g.envelopes) if (e.hidden) hiddenRows.push(e);
      if (groupHidden || !visible.length) continue;
      parts.push(groupCard(g, visible, collapsed.includes(g.name)));
    }
    const hiddenGroups = (budget.hiddenGroups || []).filter((name) => budget.envelopes.some((e) => e.group === name));
    if (hiddenRows.length) {
      parts.push(`<section class="group hidden-group" role="rowgroup">
        <div class="gh" role="row"><div class="gh-name" role="cell"><button type="button" class="group-toggle" data-action="toggle-hidden" aria-expanded="${showHidden}">
          <span class="chev" aria-hidden="true">${showHidden ? '▾' : '▸'}</span>Hidden (${hiddenRows.length})</button></div>
          <div role="cell"></div><div role="cell"></div><div role="cell"></div><div role="cell"></div></div>
        ${showHidden ? `${hiddenGroups.length ? `<div class="env" role="row"><div class="row" role="cell">${hiddenGroups.map((name) => `<button type="button" class="btn sm" data-action="show-group" data-group="${esc(name)}">Show group "${esc(name)}"</button>`).join(' ')}</div></div>` : ''}
          ${hiddenRows.map((e) => envelopeRow(e, true)).join('')}` : ''}
      </section>`);
    }
    // Redrawing replaces the inputs: keep the cursor in the amount it was in
    // (tabbing from one amount to the next redraws in between).
    const act = document.activeElement;
    const focusEnv = tabTarget || (act && act.matches && act.matches('#envelope-rows input[data-env]') ? act.dataset.env : null);
    tabTarget = null; // used once: a later redraw (an undo right after Tab) must not pull focus back
    // A11Y-7: the rows are a table with column headers (shown where the rows are columns; on
    // phones each value carries its own label instead).
    if (parts.length) {
      parts.unshift(`<div class="env env-head" role="row"><span role="columnheader">Envelope</span><span role="columnheader">Assigned</span>
        <span role="columnheader">Spent</span><span role="columnheader">Available</span><span role="columnheader"><span class="sr-only">Target</span></span></div>`);
    }
    // A table named "Envelopes" only while there are rows (a name on a plain div is not allowed).
    const rowsEl = $('#envelope-rows');
    if (parts.length) { rowsEl.setAttribute('role', 'table'); rowsEl.setAttribute('aria-label', 'Envelopes'); } else { rowsEl.removeAttribute('role'); rowsEl.removeAttribute('aria-label'); }
    $('#envelope-rows').innerHTML = parts.join('');
    if (focusEnv) {
      const again = $('#envelope-rows').querySelector(`input[data-env="${CSS.escape(focusEnv)}"]`);
      if (again) { again.focus(); again.select(); }
    }
    $('#envelope-rows').classList.toggle('reordering', reordering);
    $('#reorder-btn').textContent = reordering ? 'Done' : 'Reorder'; // the name says the state (no aria-pressed as well)
    $('#reorder-btn').classList.toggle('primary', reordering);
    $('#empty').hidden = budget.envelopes.length > 0;
    renderSideCards();
    renderRecapBanner();
  }

  // Latest transactions, the closest goal and the biggest loan, at a glance.
  function renderSideCards() {
    renderTransactions();
    renderUpcomingCard();
    const allGoals = [...(budget.goals || []), ...B.envelopeGoals(budget)];
    const goals = B.goalStatuses(budget, allGoals, month, 2).map((st, i) => [allGoals[i], st]).filter(([, st]) => st.remaining > 0)
      .sort((x, y) => y[1].progress - x[1].progress);
    $('#side-goal').innerHTML = goals.length ? (() => {
      const [g, st] = goals[0];
      const pct = Math.round(st.progress * 100);
      return `<section class="card side-card side-goal"><h2>Goal · ${esc(g.name)}</h2>
        <div class="side-big">${pct}<small>%</small></div>
        <div class="bigbar"><i style="width:${pct}%"></i><b style="left:25%"></b><b style="left:50%"></b><b style="left:75%"></b></div>
        <p>${esc(money(st.value))} of ${esc(money(g.amount))}${st.eta ? ` · around ${esc(fmtMonth(st.eta))}` : ''}</p>
        <button type="button" class="link" data-view="goals">All goals →</button></section>`;
    })() : '';
    const loans = budget.accounts.filter((a) => a.loan);
    $('#side-loan').innerHTML = loans.length ? (() => {
      const a = loans[0];
      const st = L.loanStatus(a.loan, loanTransactions(a.id), { today: todayISO() });
      return `<section class="card side-card side-loan"><h2>Loan · ${esc(a.name)}</h2>
        <div class="side-big">${esc(money(st.owed))}</div>
        <p>${st.paidOff ? 'Paid off 🎉' : st.plan.neverPaysOff ? 'The payment does not cover the interest' : `Debt free ${esc(fmtMonth(st.plan.payoffMonth))}`}${st.progress != null ? ` · ${Math.round(st.progress * 100)}% repaid` : ''}</p>
        <button type="button" class="link" data-view="loans">Loans →</button></section>`;
    })() : '';
    const sk = streaksFor(B.shiftMonth(thisMonth(), -1));
    const best = [
      [sk.allAssigned, `month${sk.allAssigned === 1 ? '' : 's'} with every ${currencyWord()} assigned`],
      [sk.noOverspending, `month${sk.noOverspending === 1 ? '' : 's'} without overspending`],
      [sk.saving, `month${sk.saving === 1 ? '' : 's'} spending less than you earn`],
    ].filter(([n]) => n >= 2).sort((x, y) => y[0] - x[0]);
    $('#side-streak').innerHTML = best.length ? `<section class="card side-card side-streak"><h2>Streak 🔥</h2>
      <div class="streak-n">${best[0][0]}</div><p>${esc(best[0][1])} in a row</p>
      ${best.slice(1).map(([n, t]) => `<p class="hint">${n} ${esc(t)}</p>`).join('')}</section>` : '';
  }

  // Inspector: the selected envelope's details. A fixed column from 1200px;
  // below that the overview cards sit under the table and the details open as a sheet.
  let selectedEnv = null;
  let inspectorHtmlCache = '';
  const sheetMQ = window.matchMedia('(max-width: 1199px)');
  const envNameButton = (id) => document.querySelector(`#envelope-rows button.env-link[data-action="select-envelope"][data-id="${CSS.escape(id)}"]`);

  function selectEnvelope(id, { keyboard = false } = {}) {
    const prev = selectedEnv;
    selectedEnv = id && budget.envelopes.some((e) => e.id === id) ? id : null;
    renderInspector();
    if (selectedEnv && sheetMQ.matches) {
      const close = $('#inspector-detail [data-action="close-inspector"]');
      if (close) close.focus();
    } else if (selectedEnv && keyboard) {
      // The column (1200px and up) comes last in the page: from the keyboard, go to it (Escape comes back).
      const name = $('#insp-name');
      if (name) name.focus();
    } else if (!selectedEnv && prev) {
      const b = envNameButton(prev);
      if (b) b.focus();
    }
  }

  function shortMoney(c) {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: budget.currency, minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(Math.round(c / 100));
    } catch { return money(c); }
  }

  function inspectorHtml({ status: e, history, average, pace, recent }) {
    const id = esc(e.id);
    const { text } = splitEmoji(e.name);
    const pct = Math.round((e.progress || 0) * 100);
    const target = e.target
      ? `<div class="insp-target">
        <div class="insp-label">Target</div>
        <div class="insp-target-text">${esc(describeTarget(e))}</div>
        <div class="tbar ${fundState(e)}" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(e.name)} target ${pct}%"><i style="width:${pct}%"></i></div>
        <p class="insp-target-status ${e.underfunded ? 'short' : 'done'}">${e.underfunded ? `Needs ${esc(money(e.needed))} more this month` : 'Funded ✓ nothing more needed this month'}</p></div>`
      : '<div class="insp-target none"><div class="insp-label">Target</div><p class="insp-target-status">No target yet. Edit the envelope to set one.</p></div>';
    const max = Math.max(1, ...history.map((h) => h.spent));
    const bars = history.map((h, i) => {
      const height = Math.round((Math.max(0, h.spent) / max) * 100);
      return `<li class="insp-bar${i === history.length - 1 ? ' current' : ''}${h.spent < 0 ? ' neg' : ''}">
        <span class="sr-only">${esc(fmtMonth(h.month))}: </span><span class="insp-val" title="${esc(money(h.spent))}">${esc(shortMoney(h.spent))}</span>
        <span class="insp-track" aria-hidden="true"><i class="insp-fill" style="height:${height}%"></i></span>
        <span class="insp-mon" aria-hidden="true">${esc(new Date(Number(h.month.slice(0, 4)), Number(h.month.slice(5, 7)) - 1, 1).toLocaleString(undefined, { month: 'short' }))}</span></li>`;
    }).join('');
    const paceParts = [average != null ? `Average ${money(average)}` : '', pace != null ? `on pace for ${money(pace)}` : ''].filter(Boolean).join(' · ');
    const paceLine = paceParts ? `<p class="insp-pace">${esc(paceParts.charAt(0).toUpperCase() + paceParts.slice(1))}</p>` : '';
    const recentHtml = recent.length
      ? `<ul class="insp-recent">${recent.map((t) => `<li><button type="button" class="insp-tx" data-action="edit-tx" data-id="${esc(t.id)}">
          <span class="insp-tx-main"><span class="insp-tx-payee" title="${esc(t.payee || (t.amount > 0 ? 'Income' : 'Spending'))}">${esc(t.payee || (t.amount > 0 ? 'Income' : 'Spending'))}</span><span class="insp-tx-date">${esc(fmtDay(t.date))}</span></span>
          <span class="insp-tx-amt${t.amount > 0 ? ' in' : ''}">${t.amount > 0 ? '+' : ''}${esc(money(t.amount))}</span></button></li>`).join('')}</ul>`
      : '<p class="insp-empty">No transactions yet.</p>';
    const availCls = e.available < 0 ? 'neg' : e.available === 0 ? 'zero' : 'pos';
    return `<div class="insp-head">
        <div class="insp-title"><h2 class="insp-name" id="insp-name" tabindex="-1">${esc(text)}</h2><div class="insp-group">${esc(e.group)}</div></div>
        <button type="button" class="insp-close" data-action="close-inspector" aria-label="Close details" title="Close">✕</button>
      </div>
      <div class="insp-label">Available</div>
      <div class="insp-avail ${availCls}">${esc(money(e.available))}</div>
      ${target}
      <dl class="insp-rows">
        <div><dt>Carried over</dt><dd>${esc(money(e.carryover))}</dd></div>
        <div><dt>Assigned</dt><dd>${esc(money(e.assigned))}</dd></div>
        <div><dt>Spent</dt><dd>${esc(money(e.activity))}</dd></div>
      </dl>
      <h3 class="insp-h">Spent per month</h3>
      <ol class="insp-bars">${bars}</ol>
      ${paceLine}
      <h3 class="insp-h">Recent</h3>
      ${recentHtml}
      <div class="insp-actions">
        <button type="button" class="btn primary" data-action="new-tx" data-envelope="${id}">Add transaction</button>
        <button type="button" class="btn" data-action="move-money" data-from="${id}">Move money</button>
        <button type="button" class="btn" data-action="edit-target" data-id="${id}">Edit envelope</button>
      </div>`;
  }

  function renderInspector() {
    const ins = $('#inspector');
    const detail = $('#inspector-detail');
    if (!ins || !detail) return;
    // The envelope may be gone (deleted, or a new budget loaded), or its row not shown
    // (group collapsed, Hidden closed): fall back to the overview so focus always has a home.
    if (selectedEnv && !budget.envelopes.some((e) => e.id === selectedEnv)) selectedEnv = null;
    if (selectedEnv && !$('#view-budget').hidden) {
      const nameBtn = envNameButton(selectedEnv);
      if (!nameBtn || !nameBtn.getClientRects().length) selectedEnv = null;
    }
    document.querySelectorAll('#envelope-rows .env-row.selected').forEach((r) => { if (r.dataset.id !== selectedEnv) r.classList.remove('selected'); });
    if (selectedEnv) {
      const row = document.querySelector(`#envelope-rows .env-row[data-id="${CSS.escape(selectedEnv)}"]`);
      if (row) row.classList.add('selected');
    }
    const open = !!selectedEnv;
    const sheet = sheetMQ.matches;
    ins.classList.toggle('open', open);
    ins.classList.toggle('sheet', sheet);
    $('#inspector-backdrop').hidden = !(open && sheet);
    setSheetInert(open && sheet);
    detail.hidden = !open;
    if (!open) {
      detail.innerHTML = '';
      inspectorHtmlCache = '';
      detail.removeAttribute('role');
      detail.removeAttribute('aria-modal');
      return;
    }
    detail.setAttribute('role', sheet ? 'dialog' : 'region');
    if (sheet) detail.setAttribute('aria-modal', 'true'); else detail.removeAttribute('aria-modal');
    detail.setAttribute('aria-labelledby', 'insp-name');
    const html = inspectorHtml(B.envelopeInsight(budget, selectedEnv, month, todayISO()));
    if (html === inspectorHtmlCache) return;
    const act = document.activeElement;
    const keep = act && detail.contains(act) ? focusKey(act) : null;
    const onName = act && act.id === 'insp-name'; // opened from the keyboard: its heading has focus
    detail.innerHTML = html;
    inspectorHtmlCache = html;
    if (onName) $('#insp-name').focus({ preventScroll: true });
    else if (keep) refocusInspector(keep);
  }

  // Inspector buttons are found again by data-action + data-id after a rebuild.
  const focusKey = (el) => (el && el.dataset && el.dataset.action ? { action: el.dataset.action, id: el.dataset.id || null } : null);
  function refocusInspector(key) {
    const detail = $('#inspector-detail');
    if (!detail || detail.hidden) return false;
    const sel = `[data-action="${CSS.escape(key.action)}"]${key.id ? `[data-id="${CSS.escape(key.id)}"]` : ''}`;
    const el = detail.querySelector(sel) || detail.querySelector('[data-action="close-inspector"]');
    if (el) el.focus();
    return !!el;
  }
  // A dialog opened from the inspector hands focus back to it on close, even if the
  // inspector was rebuilt meanwhile (the opener the browser remembers is gone).
  // If the dialog hides or deletes the envelope, the details close with it: focus then goes
  // to the next envelope's name (or the one before it), so it never falls to the page.
  let inspectorOpener = null;
  let inspectorRows = null;
  const shownEnvIds = () => [...document.querySelectorAll('#envelope-rows button.env-link[data-action="select-envelope"]')]
    .filter((b) => b.getClientRects().length).map((b) => b.dataset.id);
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest && ev.target.closest('#inspector-detail [data-action]');
    if (b) {
      inspectorOpener = focusKey(b);
      inspectorRows = { id: selectedEnv, order: shownEnvIds() };
    }
  }, true);
  function focusNearRow({ id, order }) {
    const i = order.indexOf(id);
    // Its own name if it is still shown, else the next one, else the one before.
    const near = i < 0 ? [] : [id, ...order.slice(i + 1), ...order.slice(0, i).reverse()];
    for (const other of near) {
      const b = envNameButton(other);
      if (b && b.getClientRects().length) { b.focus(); return; }
    }
    // No envelope left to show: the table itself.
    const rows = $('#envelope-rows');
    if (rows) {
      if (!rows.hasAttribute('tabindex')) rows.tabIndex = -1;
      rows.focus();
    }
  }
  document.addEventListener('close', (ev) => {
    if (!(ev.target instanceof HTMLDialogElement) || !inspectorOpener) return;
    const key = inspectorOpener;
    const rows = inspectorRows;
    setTimeout(() => {
      if (document.querySelector('dialog[open]')) return;
      inspectorOpener = null;
      inspectorRows = null;
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected) return;
      if (selectedEnv) refocusInspector(key);
      else if (rows && rows.id && account && !$('#view-budget').hidden) focusNearRow(rows);
    }, 0);
  }, true);

  // While the sheet is open the rest of the page is inert (dialogs and toasts stay usable).
  // #error is not inert: a save that fails while the sheet is open shows above it (layout.css).
  const SHEET_INERT = ['#sidebar', '#page-head', '#kpis', '#view-budget .budget-main', '#budget-side', '.bottom-nav'];
  function setSheetInert(on) {
    for (const sel of SHEET_INERT) {
      const el = document.querySelector(sel);
      if (el) el.inert = on;
    }
    $('#app').classList.toggle('sheet-open', on);
  }
  sheetMQ.addEventListener('change', () => { if (budget) renderInspector(); });

  // Escape closes the details; in a sheet, Tab stays inside it.
  document.addEventListener('keydown', (ev) => {
    if (!selectedEnv || document.querySelector('dialog[open]') || $('#view-budget').hidden) return;
    const sheet = sheetMQ.matches;
    if (ev.key === 'Escape') {
      if (!sheet && ev.target.closest && ev.target.closest('input, textarea, select')) return;
      ev.preventDefault();
      selectEnvelope(null);
    } else if (ev.key === 'Tab' && sheet) {
      const detail = $('#inspector-detail');
      const items = [...detail.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter((el) => !el.disabled && el.getClientRects().length);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const a = document.activeElement;
      if (!detail.contains(a)) { ev.preventDefault(); first.focus(); }
      else if (ev.shiftKey && a === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && a === last) { ev.preventDefault(); first.focus(); }
    }
  });

  function render() {
    const view = viewFor(month);
    const [y] = month.split('-');
    $('#month-label').innerHTML = `${esc(fmtMonthLong(month))} <span class="yr">${esc(y)}</span>`;
    $('#currency').value = budget.currency;
    $('#print-month').textContent = `${fmtMonthLong(month)} ${y} · Ready to assign ${money(view.readyToAssign)}`;
    $('#account').textContent = account ? account.email : '';
    $('#account-email').textContent = account ? account.email : '';

    if (currentView === 'account' && !budget.accounts.some((a) => a.id === openAccountId)) currentView = 'accounts';
    if (currentView === 'shared' && !shares.incoming.length) currentView = 'budget';
    const VIEWS = ['budget', 'accounts', 'account', 'reports', 'recap', 'loans', 'goals', 'shared', 'search', 'payees', 'company', 'settings'];
    for (const v of VIEWS) $(`#view-${v}`).hidden = v !== currentView;
    const tab = currentView === 'account' ? 'accounts' : currentView === 'recap' ? 'reports' : currentView;
    document.querySelectorAll('.bottom-nav [data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === tab));
    // A11Y-8: the page's level-1 heading (read by screen readers) and the browser title name it.
    const pageName = currentView === 'account' ? accountName(openAccountId) : PAGE_NAMES[currentView] || 'Envelo';
    if ($('#view-title').textContent !== pageName) $('#view-title').textContent = pageName;
    document.title = `${pageName} · Envelo`;
    // The page header: the month switcher where the month matters, and this page's actions.
    const monthless = ['settings', 'search', 'shared', 'accounts', 'loans', 'recap', 'company'].includes(currentView);
    $('#page-head .month-nav').hidden = monthless;
    let anyActions = false;
    document.querySelectorAll('#page-actions [data-for]').forEach((g) => {
      g.hidden = !g.dataset.for.split(' ').includes(currentView);
      if (!g.hidden) anyActions = true;
    });
    $('#page-head').hidden = monthless && !anyActions;
    $('.bottom-nav').hidden = false;

    renderSidebar(tab);

    $('#kpis').hidden = currentView !== 'budget';
    renderKpis(view);
    if (currentView !== 'budget') selectedEnv = null;
    renderBudget(view);
    renderInspector();
    renderEnvelopeOptions();
    syncKind();
    renderAccounts();
    renderRecurring();
    renderShareList();
    renderSettings();
    if (currentView === 'account') renderAccountPage();
    if (currentView === 'reports') renderReport();
    if (currentView === 'loans') renderLoans();
    if (currentView === 'goals') renderGoals();
    if (currentView === 'shared') renderShared();
    if (currentView === 'search') renderSearch();
    if (currentView === 'payees') renderPayees();
    if (currentView === 'recap') renderRecap();
    if (currentView === 'company') renderCompany();
    renderSaveStatus();
    syncHistory(); // the address follows the page (also when it moved on its own, e.g. an account deleted)
  }

  const PAGE_NAMES = {
    budget: 'Budget', accounts: 'Accounts', search: 'Transactions', reports: 'Reports', recap: 'Monthly recap', goals: 'Goals',
    loans: 'Loans', payees: 'Payees', shared: 'Shared with you', company: 'Company', settings: 'Settings',
  };

  // The sidebar: the current page, and every account with its balance (on budget first).
  function renderSidebar(tab) {
    document.querySelectorAll('#sidebar [data-view]').forEach((b) => {
      if (b.classList.contains('side-brand')) return;
      if (b.dataset.view === tab && currentView !== 'account') b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    const list = [...budget.accounts].sort((a, c) => Number(!!a.offBudget) - Number(!!c.offBudget));
    const item = (a) => {
      const bal = B.accountBalance(budget, a.id);
      const current = currentView === 'account' && a.id === openAccountId;
      return `<button type="button" class="side-acct" data-action="open-account" data-id="${esc(a.id)}" title="${esc(a.name)}"${current ? ' aria-current="page"' : ''}>
        <span class="side-acct-name">${esc(a.name)}</span><span class="side-acct-bal${bal < 0 ? ' neg' : ''}">${esc(money(bal))}</span></button>`;
    };
    const on = list.filter((a) => !a.offBudget);
    const off = list.filter((a) => a.offBudget);
    $('#side-accounts').innerHTML = list.length
      ? `${on.map(item).join('')}${off.length ? `<div class="side-sub">Off budget</div>${off.map(item).join('')}` : ''}`
      : '<p class="side-empty">No accounts yet</p>';
  }

  const accountName = (id) => (budget.accounts.find((a) => a.id === id) || {}).name || 'Unknown account';

  function renderAccounts() {
    // On-budget accounts first, then off-budget ones.
    const list = [...budget.accounts].sort((a, c) => Number(!!a.offBudget) - Number(!!c.offBudget));
    const sumOf = (accts) => accts.reduce((sum, a) => sum + B.accountBalance(budget, a.id), 0);
    const on = list.filter((a) => !a.offBudget);
    const off = list.filter((a) => a.offBudget);
    $('#accounts-total').textContent = list.length
      ? `On budget ${money(sumOf(on))}${off.length ? ` · Off budget ${money(sumOf(off))}` : ''}`
      : '';
    $('#accounts-list').innerHTML = list.length ? list.map((a) => {
      const bal = B.accountBalance(budget, a.id);
      const rec = a.reconciledAt ? `Reconciled ${esc(a.reconciledAt)} at ${esc(money(a.reconciledBalance))}` : 'Never reconciled';
      return `<div class="account-row">
        <div><div class="env-name"><button type="button" class="env-link" data-action="open-account" data-id="${esc(a.id)}">${esc(a.name)}</button>${a.offBudget ? '<span class="stamp off">Off budget</span>' : ''}${a.loan ? '<span class="stamp shared">Loan</span>' : ''}</div><div class="goal">${rec}</div></div>
        <div class="acct-bal ${bal < 0 ? 'neg' : ''}">${esc(money(bal))}</div>
        <div class="row acct-actions">
          <button type="button" class="btn sm" data-action="reconcile" data-id="${esc(a.id)}">Reconcile</button>
          <button type="button" class="btn sm" data-action="rename-account" data-id="${esc(a.id)}">Rename</button>
          <button type="button" class="btn sm danger" data-action="delete-account" data-id="${esc(a.id)}">Delete</button>
        </div>
      </div>`;
    }).join('') : '<p class="empty">No accounts yet. Add the bank accounts and cash you budget with.</p>';
  }

  function periodStart(period) {
    const today = todayISO();
    if (period === 'month') return `${month}-01`;
    if (period === '3m') return `${B.shiftMonth(today.slice(0, 7), -2)}-01`;
    if (period === 'year') return `${today.slice(0, 4)}-01-01`;
    return null;
  }

  // The register draws the newest rows, REGISTER_PAGE at a time, so a long account opens
  // quickly; the count, the balance and every running balance still cover all of them.
  const REGISTER_PAGE = 200;
  const registerShown = { key: '', limit: REGISTER_PAGE, rows: [], names: {} };
  function renderAccountPage() {
    const acct = budget.accounts.find((a) => a.id === openAccountId);
    const bal = B.accountBalance(budget, acct.id);
    $('#acct-title').innerHTML = `${esc(acct.name)}${acct.offBudget ? '<span class="stamp off">Off budget</span>' : ''}`;
    $('#acct-balance').textContent = money(bal);
    $('#acct-balance').classList.toggle('neg', bal < 0);
    // Imported budgets have reconciled transactions but no reconcile date yet.
    const lastReconciled = budget.transactions
      .filter((t) => t.accountId === acct.id && t.reconciled)
      .reduce((d, t) => (t.date > d ? t.date : d), '');
    $('#acct-reconciled').textContent = acct.reconciledAt
      ? `${acct.reconciledAt} at ${money(acct.reconciledBalance)}`
      : lastReconciled ? `Up to ${lastReconciled}` : 'Never';
    $('#acct-reconcile').dataset.id = acct.id;
    $('#acct-loan').hidden = !acct.offBudget;
    $('#acct-loan').dataset.id = acct.id;
    $('#acct-loan').textContent = acct.loan ? 'Loan details' : 'Track as a loan';

    const names = Object.fromEntries(budget.envelopes.map((e) => [e.id, e.name]));
    const from = periodStart($('#acct-period').value);
    const to = $('#acct-period').value === 'month' ? `${month}-31` : null;
    const q = $('#acct-search').value.trim().toLowerCase();
    const rows = B.accountRegister(budget, acct.id).reverse().filter(({ t }) => {
      if (from && t.date < from) return false;
      if (to && t.date > to) return false;
      if (!q) return true;
      const where = t.envelopeId ? names[t.envelopeId] || '' : '';
      return `${t.payee} ${t.note} ${where}`.toLowerCase().includes(q);
    });
    $('#acct-count').textContent = `${rows.length} transaction${rows.length === 1 ? '' : 's'}`;
    // Another account, search or period starts again from the newest rows; a redraw after a
    // change keeps what "Show more" has opened.
    const key = `${acct.id}\n${from}\n${to}\n${q}`;
    if (registerShown.key !== key) registerShown.limit = REGISTER_PAGE;
    Object.assign(registerShown, { key, rows, names });
    $('#register-rows').innerHTML = rows.length
      ? rows.slice(0, registerShown.limit).map((r) => registerRow(r, names)).join('') + registerMoreRow()
      : '<tr><td colspan="6" class="empty">No transactions match.</td></tr>';
  }

  // A11Y-17: each row's × says which transaction it deletes.
  function deleteTxLabel(t) {
    const [y, mo, d] = String(t.date).split('-').map(Number);
    const day = y ? intlFormat('date', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(y, mo - 1, d)) : t.date;
    return `Delete ${t.payee || (t.amount > 0 ? 'income' : 'spending')}, ${money(t.amount)}, ${day}`;
  }
  function registerRow({ t, balance }, names) {
    const where = t.envelopeId ? names[t.envelopeId] || 'Deleted envelope'
      : t.transferId ? `Transfer · ${accountName(t.toAccountId)}`
      : B.countsAsIncome(budget, t) ? 'Ready to Assign' : '—';
    return `<tr>
        <td class="nowrap tx-date">${ledgerDate(t.date)}</td>
        <td><button type="button" class="env-link" data-action="edit-tx" data-id="${esc(t.id)}">${esc(t.payee || (t.amount > 0 ? 'Income' : 'Spending'))}</button>${t.splitId ? '<span class="split-mark">split</span>' : ''}${receiptBtn(t)}
          ${t.note ? `<div class="goal">${esc(t.note)}</div>` : ''}</td>
        <td>${esc(where)}</td>
        <td class="num ${t.amount > 0 ? 'in' : ''}">${t.amount > 0 ? '+' : ''}${esc(money(t.amount))}</td>
        <td class="num ${balance < 0 ? 'neg' : ''}">${esc(money(balance))}</td>
        <td class="num">${t.reconciled ? '<span title="Reconciled">✓</span>' : ''}
          <button type="button" class="icon" data-action="delete-tx" data-id="${esc(t.id)}" aria-label="${esc(deleteTxLabel(t))}">&times;</button></td>
      </tr>`;
  }
  function registerMoreRow() {
    const total = registerShown.rows.length;
    const shown = Math.min(registerShown.limit, total);
    if (shown >= total) return '';
    return `<tr class="register-more"><td colspan="6" class="empty">
        <button type="button" class="btn sm" id="register-more">Show ${Math.min(REGISTER_PAGE, total - shown).toLocaleString()} more</button>
        <span class="hint">Showing the newest ${shown.toLocaleString()} of ${total.toLocaleString()}</span></td></tr>`;
  }
  // A click from a mouse, a pen or a touch (not Enter or Space on the focused button).
  const byPointer = (ev) => !!ev && (ev.detail > 0 || !!ev.pointerType);
  // Focus a list's table (or the list itself) without making it a tab stop.
  function focusList(list, preventScroll) {
    const box = list.closest('table') || list;
    box.tabIndex = -1;
    box.focus({ preventScroll });
  }
  // "Show more" adds the next (older) rows under the ones shown. From the keyboard, focus moves to
  // the first of them; a mouse click or tap puts it on the table (an unseen focus on a row's button
  // would let Space open it) and does not scroll.
  $('#register-rows').addEventListener('click', (ev) => {
    if (!ev.target.closest('#register-more')) return;
    const from = registerShown.limit;
    registerShown.limit += REGISTER_PAGE;
    const more = $('#register-rows tr.register-more');
    more.insertAdjacentHTML('beforebegin', registerShown.rows.slice(from, registerShown.limit).map((r) => registerRow(r, registerShown.names)).join(''));
    more.insertAdjacentHTML('afterend', registerMoreRow());
    more.remove();
    if (byPointer(ev)) { focusList($('#register-rows'), true); return; }
    const first = $('#register-rows').children[from];
    const target = first && first.querySelector('[data-action="edit-tx"]');
    if (target) target.focus();
  });

  // Deleting a row from a list (an account's register, Transactions) redraws the list. From the
  // keyboard, focus then goes to the delete button of the next row, else the previous row, else
  // the table; not <body>. A mouse click or tap puts it on the table, never on another row's button
  // (an unseen focus there would let the next Space or Enter delete a second row), and does not
  // scroll. `btn` may also be another per-row button (the same button on the next row, else the
  // list); `ev` is the click. Call before the change; run what it returns after the redraw.
  // Focus still on the page's heading, where a page change put it (A11Y-21), counts as lost: a
  // click or tap that did not focus the × (Safari, touch) left it there.
  function focusAfterRowDelete(btn, ev) {
    const list = btn.closest('tbody[id], ul[id]');
    if (!list) return () => {};
    const pointer = byPointer(ev);
    const action = btn.dataset.action;
    const buttons = [...list.querySelectorAll(`[data-action="${CSS.escape(action)}"]`)];
    const at = buttons.indexOf(btn);
    const order = pointer ? [] : [...buttons.slice(at + 1), ...buttons.slice(0, Math.max(at, 0)).reverse()].map((b) => b.dataset.id);
    const listId = list.id;
    return () => {
      const now = document.getElementById(listId);
      if (!now || now.closest('[hidden]') || document.querySelector('dialog[open]')) return;
      if (document.activeElement && document.activeElement !== document.body && document.activeElement.id !== 'view-title') return;
      for (const id of order) {
        const next = now.querySelector(`[data-action="${CSS.escape(action)}"][data-id="${CSS.escape(id)}"]`);
        if (next) { next.focus(); return; }
      }
      focusList(now, pointer);
    };
  }
  // The transaction drawer's delete closes it and redraws the list it was opened from, so the
  // opener is gone. Focus goes back to the opener's row if it is still listed, else where deleting
  // that row from its list would put it (above: the next row's × from the keyboard, the list after
  // a mouse click or tap), else the page's heading; never to <body>. A mouse delete does not scroll.
  // `back` is where closing the drawer put focus: where it was when the drawer opened. After a
  // page change that is the page's heading (A11Y-21) when the opener was clicked or tapped without
  // taking focus (Safari, touch); it is not where this delete leaves focus.
  let txOpener = null; // the edit-tx or edit-rule button that opened the drawer
  function focusAfterDrawerDelete(ev) {
    const opener = txOpener;
    const item = opener && opener.isConnected ? opener.closest('tr, li') : null;
    if (!item || !item.parentElement || !item.parentElement.id) return () => {}; // e.g. the envelope details refocus themselves
    const listId = item.parentElement.id;
    const { id, action } = opener.dataset;
    const rowDelete = action === 'edit-rule' ? 'remove-recurring' : 'delete-tx';
    const preventScroll = byPointer(ev);
    const near = focusAfterRowDelete(item.querySelector(`[data-action="${rowDelete}"]`) || opener, ev);
    const lost = () => !document.activeElement || document.activeElement === document.body;
    return (back) => {
      if (back && back !== document.body && document.activeElement === back && !document.querySelector('dialog[open]')) back.blur();
      const list = document.getElementById(listId);
      const again = list && list.querySelector(`[data-action="${CSS.escape(action)}"][data-id="${CSS.escape(id)}"]`);
      if (again && lost()) again.focus({ preventScroll });
      else near();
      const heading = lost() && [...document.querySelectorAll('.page-h')].find(isShown); // the list itself went away
      if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll }); }
    };
  }

  const FREQ_LABEL = { weekly: 'week', monthly: 'month', yearly: 'year' };
  function ruleWhen(r) {
    if (r.freq === 'once') return `On ${fmtDay(r.next)}`;
    const n = r.every || 1;
    const every = n === 1 ? `Every ${FREQ_LABEL[r.freq]}` : `Every ${n} ${FREQ_LABEL[r.freq]}s`;
    return `${every} · next ${fmtDay(r.next)}`;
  }
  function ruleWhere(r) {
    if (r.kind === 'income') return 'Income';
    const acct = (id) => (budget.accounts.find((a) => a.id === id) || {}).name || 'an account';
    if (r.kind === 'transfer') return `Transfer to ${acct(r.toAccountId)}`;
    const env = budget.envelopes.find((e) => e.id === r.envelopeId);
    return env ? env.name : 'No envelope';
  }
  function ruleRow(r, date = r.next) {
    const sign = r.kind === 'income' ? '+' : '-';
    return `<li class="upcoming-row">
      <div class="tx-main"><button type="button" class="env-link" data-action="edit-rule" data-id="${esc(r.id)}">${esc(r.payee || (r.kind === 'income' ? 'Income' : r.kind === 'transfer' ? 'Transfer' : 'Spending'))}</button>${r.receiptId ? ` ${r.receiptType === 'pdf' ? '📄' : '📎'}` : ''}
        <div class="tx-meta">${esc(r.freq === 'once' || date !== r.next ? fmtDay(date) : ruleWhen(r))}${r.freq === 'once' ? '' : ' · repeats'} · ${esc(ruleWhere(r))}</div>${r.broken ? `<div class="tx-meta error" role="alert">Not created: ${esc(r.broken)} Edit or remove it.</div>` : ''}</div>
      <div class="tx-amt ${r.kind === 'income' ? 'in' : ''}">${sign}${esc(money(r.amount))}</div>
      <button type="button" class="icon tx-del" data-action="remove-recurring" data-id="${esc(r.id)}" aria-label="${r.freq === 'once' ? 'Cancel this scheduled transaction' : 'Stop repeating'}">&times;</button>
    </li>`;
  }
  function renderRecurring() {
    const rules = [...(budget.recurring || [])].sort((x, y) => (x.next < y.next ? -1 : x.next > y.next ? 1 : 0));
    $('#recurring-list').innerHTML = rules.length ? rules.map((r) => ruleRow(r)).join('') : '<li class="tx-meta">Nothing coming up.</li>';
  }
  // The next 30 days on the budget page.
  function renderUpcomingCard() {
    const from = todayISO();
    const d = new Date(`${from}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 30);
    const items = B.upcoming(budget, from, d.toISOString().slice(0, 10));
    if (!items.length) { $('#side-upcoming').innerHTML = ''; return; }
    // In: income, and transfers that come into the budget (from an off-budget account: the reverse
    // of a loan repayment). B.upcoming gives a transfer a negative amount.
    const inSum = items.filter((u) => u.kind === 'income' || (u.kind === 'transfer' && !B.isOnBudget(budget, u.accountId) && B.isOnBudget(budget, u.toAccountId)))
      .reduce((t, u) => t + (u.kind === 'transfer' ? -u.amount : u.amount), 0);
    // Out: spending, and transfers that leave the budget (a loan repayment to an off-budget account).
    const outSum = items.filter((u) => u.kind === 'spend' || (u.kind === 'transfer' && B.transferNeedsEnvelope(budget, u.accountId, u.toAccountId))).reduce((t, u) => t - u.amount, 0);
    const rules = new Map((budget.recurring || []).map((r) => [r.id, r]));
    $('#side-upcoming').innerHTML = `<section class="card side-card side-upcoming">
      <div class="card-head"><h2>Coming up</h2><span class="hint">next 30 days</span></div>
      <p class="upcoming-sum">${inSum ? `<span class="in">+${esc(money(inSum))} in</span>` : ''}${outSum ? `<span>−${esc(money(outSum))} out</span>` : ''}</p>
      <ul class="tx-list" id="upcoming-list">${items.slice(0, 5).map((u) => ruleRow(rules.get(u.ruleId), u.date)).join('')}</ul>
      ${items.length > 5 ? `<button type="button" class="link" data-view="accounts">All ${items.length} coming up →</button>` : ''}
    </section>`;
  }

  // The drawer, filled from a scheduled or repeating transaction.
  function editRule(id) {
    const r = (budget.recurring || []).find((x) => x.id === id);
    if (!r) return;
    openTx();
    editingRule = r.id;
    const f = $('#tx-form');
    { const radio = f.querySelector(`input[name="kind"][value="${CSS.escape(String(r.kind))}"]`); if (radio) radio.checked = true; }
    f.date.value = r.next;
    f.payee.value = r.payee || '';
    f.amount.value = B.toInput(r.amount);
    f.note.value = r.note || '';
    f.accountId.value = r.accountId;
    renderEnvelopeOptions({ include: r.envelopeId });
    if (r.envelopeId) f.envelopeId.value = r.envelopeId;
    if (r.toAccountId) f.toAccountId.value = r.toAccountId;
    f.repeat.value = r.freq === 'once' ? '' : r.freq === 'weekly' && r.every === 2 ? 'biweekly' : r.freq;
    envTouched = true;
    receiptKeep = r.receiptId ? { id: r.receiptId, type: r.receiptType || null, name: r.receiptName || null } : null;
    showReceiptPreview(receiptKeep ? { url: `/api/receipts/${encodeURIComponent(receiptKeep.id)}`, kind: receiptKeep.type === 'pdf' ? 'pdf' : 'image', name: receiptKeep.name } : null);
    $('#tx-heading').textContent = r.freq === 'once' ? 'Scheduled transaction' : 'Repeating transaction';
    $('#tx-submit').textContent = 'Update';
    $('#tx-delete').textContent = r.freq === 'once' ? 'Cancel this scheduled transaction' : 'Stop repeating';
    $('#tx-delete').hidden = false;
    syncKind();
    syncFutureHint();
  }

  // Under the date: what happens with a date in the future.
  function syncFutureHint() {
    const f = $('#tx-form');
    const hint = $('#tx-future-hint');
    const future = f.date.value > todayISO();
    if (editingTx) { hint.hidden = true; return; }
    if (f.repeat.value) {
      hint.textContent = future ? `First one on ${fmtDay(f.date.value)}, then it repeats.` : 'Added now, then it repeats.';
      hint.hidden = false;
    } else if (future) {
      hint.textContent = `Scheduled: added on ${fmtDay(f.date.value)}. Until then it waits under Coming up and does not touch balances or envelopes.`;
      hint.hidden = false;
    } else {
      hint.hidden = true;
    }
  }
  $('#tx-form').date.addEventListener('change', syncFutureHint);
  $('#tx-form').date.addEventListener('input', syncFutureHint);
  $('#tx-form').repeat.addEventListener('change', syncFutureHint);

  // Chart colours: the validated categorical order, read from CSS so light
  // and dark themes use their own steps.
  const seriesColor = (k) => `var(--series-${(k % 7) + 1})`;
  const compact = (cents) => {
    try {
      return intlFormat('number', { style: 'currency', currency: budget.currency, notation: 'compact', maximumFractionDigits: 1 }).format(cents / 100);
    } catch {
      return money(cents);
    }
  };

  // Reports and calculator tiles: each amount is sized by its length (--len, styles.css) to stay
  // whole on one line in its tile, as the budget's KPI cards are.
  function sizeKpiValues(box) {
    box.querySelectorAll('.kpi-value').forEach((v) => v.style.setProperty('--len', v.textContent.length));
  }
  function renderReport() {
    renderReportTable();
    const count = Number($('#report-months').value) || 6;
    const r = B.report(budget, month, count);
    const labels = r.months.map((m) => {
      const [y, mo] = m.split('-').map(Number);
      return new Date(y, mo - 1, 1).toLocaleString(undefined, { month: 'short' });
    });
    const sum = (arr) => arr.reduce((a, v) => a + v, 0);
    const income = sum(r.income);
    const spending = sum(r.spending);
    const net = income - spending;
    const worth = B.netWorthSeries(budget, r.months);
    const now = worth[worth.length - 1];
    // Printed, the page says which months it covers (the month picker is not printed).
    $('#report-range').textContent = `Last ${count} months: ${fmtMonth(r.months[0])} – ${fmtMonth(r.months[r.months.length - 1])}`;

    const nb = (text) => `<span style="white-space:nowrap">${esc(text)}</span>`;
    $('#report-kpis').innerHTML = [
      ['Average income', money(Math.round(income / count)), 'per month'],
      ['Average spending', money(Math.round(spending / count)), 'per month'],
      ['Saved', money(net), income > 0 ? `${Math.round((net / income) * 100)}% of income` : ''],
      // The amounts here never break after their minus sign ("off -" / "€12,790.00"): each sits in a no-wrap span.
      ['Net worth', money(now.total), `on budget ${nb(money(now.onBudget))} · off ${nb(money(now.offBudget))}`],
    ].map(([k, v, sub]) => `<div class="kpi"><div class="kpi-label">${esc(k)}</div><div class="kpi-value">${esc(v)}</div><div class="kpi-sub">${sub.includes('<span') ? sub : esc(sub)}</div></div>`).join('');
    sizeKpiValues($('#report-kpis'));

    Charts.columns($('#chart-income'), {
      labels,
      series: [
        { name: 'Income', color: seriesColor(0), values: r.income.map((v) => Math.max(0, v)) },
        { name: 'Spending', color: seriesColor(1), values: r.spending.map((v) => Math.max(0, v)) },
      ],
      fmt: money, fmtAxis: compact, label: 'Income and spending per month',
    });

    const groups = B.groupSpending(budget, r.months, 6);
    if (groups.length) {
      Charts.columns($('#chart-groups'), {
        labels,
        series: groups.map((g, k) => ({ name: g.name, color: seriesColor(k), values: g.values })),
        stacked: true, fmt: money, fmtAxis: compact, label: 'Spending by group per month',
      });
    } else {
      $('#chart-groups').innerHTML = '<p class="empty">No spending in these months.</p>';
    }

    Charts.lines($('#chart-networth'), {
      labels,
      series: [
        { name: 'Total', color: seriesColor(0), values: worth.map((w) => w.total) },
        { name: 'On budget', color: seriesColor(1), values: worth.map((w) => w.onBudget) },
        { name: 'Off budget', color: seriesColor(2), values: worth.map((w) => w.offBudget) },
      ],
      fmt: money, fmtAxis: compact, label: 'Net worth at the end of each month',
    });

    const top = r.rows.slice(0, 8).map((row) => ({ label: row.name, value: row.total, note: `${money(row.average)} a month` }));
    if (top.length) {
      Charts.hbars($('#chart-top'), { items: top, color: seriesColor(0), fmt: money, label: 'Envelopes with the most spending' });
    } else {
      $('#chart-top').innerHTML = '<p class="empty">No spending in these months.</p>';
    }

    const f = B.monthForecast(budget, month, todayISO());
    $('#forecast').innerHTML = f
      ? `<p class="forecast-lead">Day ${f.day} of ${f.days}: spent <b>${esc(money(f.spent))}</b>, on pace for <b>${esc(money(f.projected))}</b> by the end of the month.</p>
        ${f.atRisk.length ? `<ul class="insight-list">${f.atRisk.slice(0, 6).map((a) => `<li><span class="status bad">⚠ At risk</span>
          <b>${esc(a.name)}</b> is on pace to be <b>${esc(money(a.short))}</b> short.</li>`).join('')}</ul>`
          : '<p class="status good">✓ Every envelope has enough at this pace.</p>'}`
      : `<p class="hint">Forecasts are for the current month. Use "Today" to jump to it.</p>`;

    const etas = B.targetForecasts(budget, month);
    $('#target-eta').innerHTML = etas.length ? `<ul class="insight-list">${etas.map((t) => {
      const when = t.remaining === 0 ? 'Reached'
        : t.eta ? `Around ${fmtMonth(t.eta)}` : 'Not yet: nothing assigned in the last 3 months';
      const status = t.onTrack === null ? ''
        : t.onTrack ? '<span class="status good">✓ On track</span>' : '<span class="status bad">⚠ Behind</span>';
      return `<li>${status} <b>${esc(t.name)}</b>: ${esc(money(t.available))} of ${esc(money(t.amount))}.
        ${esc(when)}${t.rate > 0 && t.remaining > 0 ? ` at ${esc(money(t.rate))}/month` : ''}${t.due ? ` (due ${esc(fmtMonth(t.due))})` : ''}.</li>`;
    }).join('')}</ul>` : '<p class="hint">Add a "Have a balance" target to an envelope to see when you will reach it.</p>';
  }

  // Redraw charts when the window size changes.
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (currentView === 'reports') renderReport();
      if (currentView === 'loans') renderLoans();
      if (currentView === 'goals') renderGoals();
      if (currentView === 'company') renderCompany();
    }, 150);
  });

  function renderReportTable() {
    const count = Number($('#report-months').value) || 6;
    const r = B.report(budget, month, count);
    const head = r.months.map((m) => `<th class="num month-col">${esc(fmtMonth(m))}</th>`).join('');
    const cells = (arr) => arr.map((v) => `<td class="num month-col">${v ? esc(money(v)) : '—'}</td>`).join('');
    const rows = r.rows.map((row) => `<tr>
      <td><div class="env-name">${esc(row.name)}</div><div class="goal">${esc(row.group)}</div></td>
      ${cells(row.perMonth)}
      <td class="num"><strong>${esc(money(row.total))}</strong></td>
      <td class="num">${esc(money(row.average))}</td>
    </tr>`).join('');
    const net = r.income.map((v, i) => v - r.spending[i]);
    const sum = (arr) => arr.reduce((a, v) => a + v, 0);
    $('#report').innerHTML = r.rows.length || sum(r.income) ? `<table class="report-table">
      <thead><tr><th>Envelope</th>${head}<th class="num">Total</th><th class="num">Average</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr><td>Spending</td>${cells(r.spending)}<td class="num"><strong>${esc(money(sum(r.spending)))}</strong></td><td class="num">${esc(money(Math.round(sum(r.spending) / count)))}</td></tr>
        <tr><td>Income</td>${cells(r.income)}<td class="num"><strong>${esc(money(sum(r.income)))}</strong></td><td class="num">${esc(money(Math.round(sum(r.income) / count)))}</td></tr>
        <tr><td>Net</td>${net.map((v) => `<td class="num month-col ${v < 0 ? 'neg' : ''}">${esc(money(v))}</td>`).join('')}<td class="num ${sum(net) < 0 ? 'neg' : ''}"><strong>${esc(money(sum(net)))}</strong></td><td class="num">${esc(money(Math.round(sum(net) / count)))}</td></tr>
      </tfoot>
    </table>` : '<p class="empty">No transactions in these months yet.</p>';
  }

  //   include: an envelope to offer even when hidden (the one the edited
  //     transaction uses)
  //   noEnvelope: also offer "No envelope" (editing money out that never had one)
  function renderEnvelopeOptions({ include = null, noEnvelope = false } = {}) {
    const sel = $('#tx-envelope');
    const current = include || sel.value;
    // Hidden envelopes stay out of the picker, unless the transaction being
    // edited already uses one.
    const pickable = budget.envelopes.filter((e) => !B.isHidden(budget, e) || e.id === current);
    sel.innerHTML = (noEnvelope ? '<option value="">No envelope (as it was)</option>' : '') + (pickable.length
      ? pickable.map((e) => `<option value="${esc(e.id)}">${esc(e.group)} · ${esc(e.name)}</option>`).join('')
      : (noEnvelope ? '' : '<option value="">Add an envelope first</option>'));
    if (budget.envelopes.some((e) => e.id === current)) sel.value = current;
    else if (noEnvelope) sel.value = '';

    const acctOptions = budget.accounts.length
      ? budget.accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')
      : '<option value="">Main account (created automatically)</option>';
    for (const id of ['#tx-account', '#tx-to']) {
      const el = $(id);
      const keep = el.value;
      el.innerHTML = acctOptions;
      if (budget.accounts.some((a) => a.id === keep)) el.value = keep;
    }

    $('#payee-list').innerHTML = B.payees(budget).slice(0, 300).map((p) => `<option value="${esc(p)}">`).join('');
  }

  // Rows for transaction lists: split lines show as one purchase.
  function groupSplits(txs) {
    const seen = new Set();
    const out = [];
    for (const t of txs) {
      if (t.splitId) {
        if (seen.has(t.splitId)) continue;
        seen.add(t.splitId);
        const legs = txs.filter((x) => x.splitId === t.splitId);
        const withFile = legs.find((l) => l.receiptId);
        out.push({ ...t, amount: legs.reduce((sum, l) => sum + l.amount, 0), legs, receiptId: withFile ? withFile.receiptId : undefined, receiptType: withFile ? withFile.receiptType : undefined });
      } else out.push(t);
    }
    return out;
  }
  const whereText = (t, names) => (t.legs ? `Split · ${t.legs.length} envelopes`
    : t.envelopeId ? names[t.envelopeId] || 'Deleted envelope'
    : t.transferId ? 'Transfer'
    : B.isOnBudget(budget, t.accountId) ? 'Ready to Assign' : 'Off budget');
  const receiptBtn = (t) => {
    if (!t.receiptId) return '';
    const pdf = t.receiptType === 'pdf';
    return `<button type="button" class="receipt-btn" data-action="view-receipt" data-id="${esc(t.receiptId)}" data-tx="${esc(t.id)}"${pdf ? ' data-type="pdf"' : ''} title="${pdf ? 'Open the PDF' : 'See the photo'}" aria-label="${pdf ? 'Open the PDF' : 'See the photo'}">${pdf ? '📄' : '📎'}</button>`;
  };

  function renderTransactions() {
    const all = budget.transactions
      .filter((t) => t.date.slice(0, 7) === month)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const txs = groupSplits(all);
    const names = Object.fromEntries(budget.envelopes.map((e) => [e.id, e.name]));
    $('#tx-count').textContent = txs.length ? `${txs.length} this month` : '';
    $('#tx-list').innerHTML = txs.length ? txs.slice(0, 6).map((t) => {
      const label = t.payee || (t.envelopeId || t.legs ? 'Spending' : 'Income');
      const by = t.createdBy && account && t.createdBy !== account.email ? ` · by ${esc(t.createdBy)}` : '';
      return `<li>
        <div class="tx-main"><button type="button" class="env-link" data-action="edit-tx" data-id="${esc(t.id)}">${esc(label)}</button>${receiptBtn(t)}
          <div class="tx-meta">${esc(t.date.slice(8))} · ${esc(whereText(t, names))}${by}</div></div>
        <div class="tx-amt ${t.amount > 0 ? 'in' : ''}">${t.amount > 0 ? '+' : ''}${esc(money(t.amount))}</div>
      </li>`;
    }).join('') : '<li class="tx-empty tx-meta">No transactions this month yet.</li>';
  }

  // Search across every transaction.
  // Jumping to Search from another page starts from a clean search, so an
  // old account or date filter can't hide what you came to see.
  function resetSearchFilters() {
    $('#search-q').value = '';
    $('#search-account').innerHTML = '<option value=""></option>';
    $('#search-envelope').innerHTML = '<option value=""></option>';
    $('#search-from').value = '';
    $('#search-to').value = '';
  }
  function renderSearch() {
    const acctSel = $('#search-account');
    const envSel = $('#search-envelope');
    const keepA = acctSel.value;
    const keepE = envSel.value;
    acctSel.innerHTML = `<option value="">All</option>${budget.accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}`;
    envSel.innerHTML = `<option value="">All</option>${budget.envelopes.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('')}`;
    acctSel.value = budget.accounts.some((a) => a.id === keepA) ? keepA : '';
    envSel.value = budget.envelopes.some((e) => e.id === keepE) ? keepE : '';
    const found = B.searchTransactions(budget, {
      q: $('#search-q').value, accountId: acctSel.value, envelopeId: envSel.value,
      from: $('#search-from').value, to: $('#search-to').value,
    });
    const names = Object.fromEntries(budget.envelopes.map((e) => [e.id, e.name]));
    const total = found.reduce((sum, t) => sum + t.amount, 0);
    $('#search-count').textContent = `${found.length} transaction${found.length === 1 ? '' : 's'} · total ${money(total)}`;
    const shown = found.slice(0, 400);
    $('#search-rows').innerHTML = shown.length ? shown.map((t) => `<tr>
      <td class="nowrap tx-date">${ledgerDate(t.date)}</td>
      <td><button type="button" class="env-link" data-action="edit-tx" data-id="${esc(t.id)}">${esc(t.payee || (t.amount > 0 ? 'Income' : 'Spending'))}</button>${t.splitId ? '<span class="split-mark">split</span>' : ''}${receiptBtn(t)}
        ${t.note ? `<div class="goal">${esc(t.note)}</div>` : ''}</td>
      <td>${esc(t.envelopeId ? names[t.envelopeId] || 'Deleted envelope' : t.transferId ? 'Transfer' : '—')}</td>
      <td>${esc(accountName(t.accountId))}</td>
      <td class="num ${t.amount > 0 ? 'in' : ''}">${t.amount > 0 ? '+' : ''}${esc(money(t.amount))}</td>
      <td class="num"><button type="button" class="icon" data-action="delete-tx" data-id="${esc(t.id)}" aria-label="${esc(deleteTxLabel(t))}">&times;</button></td>
    </tr>`).join('') + (found.length > shown.length ? `<tr><td colspan="6" class="empty">Showing the newest ${shown.length}. Narrow the search to see the rest.</td></tr>` : '')
      : `<tr><td colspan="6" class="empty">${budget.transactions.length ? 'Nothing matches.' : 'No transactions yet. They appear here as you add them.'}</td></tr>`;
  }

  // Settings page
  // Invites are one-time links (/?invite=<token>) for one email, made here or
  // by sharing with an email that has no account. The server keeps only a
  // hash, so a link is shown once, when it is made; a lost or expired one is
  // replaced with "New link".
  const inviteUntil = (iso) => {
    const d = iso ? new Date(iso) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  };
  async function renderInvites() {
    try {
      const res = await api('GET', '/api/invites');
      $('#invite-mode').textContent = res.mode === 'open' ? 'Anyone can create an account on this Envelo right now. An invite gives you a link to send them.'
        : res.mode === 'closed' ? 'New accounts are switched off on this Envelo (change it with the envelo command on the server).'
        : 'Only people with an invite link can create an account here. Invite someone to get a link to send them; sharing envelopes with someone gives you one too.';
      const items = res.items || res.invites.map((email) => ({ email, status: 'waiting' }));
      $('#invite-list').innerHTML = items.map((i) => `<li><div class="tx-main">${esc(i.email)}
          <div class="tx-meta">${i.status === 'waiting' ? `Link not used yet${i.expiresAt ? ` · works until ${esc(inviteUntil(i.expiresAt))}` : ''}` : 'Link expired: send a new one'}${i.sharing ? ' · with shared envelopes' : ''}</div>
          <button type="button" class="icon-text" data-action="new-invite-link" data-email="${esc(i.email)}">New link</button></div>
        <button type="button" class="icon tx-del" data-action="remove-invite" data-email="${esc(i.email)}" aria-label="Cancel the invite for ${esc(i.email)}">&times;</button></li>`).join('');
    } catch { /* offline */ }
  }
  // A new link, shown once with a Copy button. `sharing`: it also brings shared envelopes.
  function showInviteLink(email, inv, sharing) {
    const url = inv.url || new URL(inv.path, location.origin).href;
    const until = inviteUntil(inv.expiresAt);
    $('#link-body').innerHTML = `<h2>Invite link</h2>
      <p>Send this link to <strong>${esc(email)}</strong>. ${sharing ? 'Opening it lets them create their account (or sign in) with that email and see the envelopes you shared.' : 'Opening it lets them create an account on this Envelo with that email.'}
        Envelo sends no emails: copy the link into a message to them.${inv.replaced ? `
        <strong class="link-replaced">The earlier link you made for ${esc(email)} no longer works:</strong> if you already sent it, send this one instead.` : ''}</p>
      <div class="row grow-row"><label>Link <input type="text" id="link-url" readonly value="${esc(url)}"></label>
        <button type="button" class="btn primary" id="link-copy">Copy</button></div>
      <p class="hint">It works once, only for ${esc(email)}${until ? `, until ${esc(until)}` : ''}. It is only shown now: if it gets lost, make a new link.</p>
      <div class="row"><button type="button" class="btn" data-action="close-dialog">Done</button></div>`;
    $('#link-copy').addEventListener('click', async () => {
      const input = $('#link-url');
      try {
        await navigator.clipboard.writeText(input.value);
        toast('Link copied');
      } catch {
        // No clipboard access (plain http): select it for copying by hand.
        input.focus();
        input.select();
        let copied = false;
        try { copied = document.execCommand('copy'); } catch { /* not allowed */ }
        toast(copied ? 'Link copied' : 'The link is selected: copy it with Ctrl+C or the menu');
      }
    });
    $('#link-dialog').showModal();
    setTimeout(() => $('#link-copy').focus(), 30);
  }
  const sharingWith = (email) => shares.outgoing.some((sh) => sh.pending && sh.member === email);
  let inviteBusy = false;
  async function makeInvite(email, btn) {
    if (inviteBusy) return null;
    inviteBusy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await api('POST', '/api/invites', { email });
      showInviteLink(res.email, res, sharingWith(res.email));
      renderInvites();
      if (sharingWith(res.email)) loadShares();
      return res;
    } catch (err) {
      showError(err.message);
      return null;
    } finally {
      inviteBusy = false;
      if (btn) btn.disabled = false;
    }
  }
  $('#invite-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    if (await makeInvite(f.email.value, f.querySelector('button[type=submit]'))) f.reset();
  });
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-action="new-invite-link"]');
    if (btn && !btn.disabled) makeInvite(btn.dataset.email, btn);
  });

  // Opening an invite link: /?invite=<token>. The token leaves the address bar
  // at once (it is kept for this tab only). Signed in, it is used straight
  // away; otherwise the sign-up form is set up for the invited email, and
  // registering or signing in through it takes up what was shared.
  // A link copied with the punctuation after it (".", ")", a quote) still works; one that was cut
  // short says so instead of being dropped.
  const INVITE_KEY = 'envelo.invite';
  const INVITE_INCOMPLETE = 'This invite link looks incomplete. Copy the whole link you were sent and open it again.';
  let pendingInvite = null;
  let inviteInfo = null; // what /api/invites/check said: { email, from, sharing }
  let inviteChecking = false;
  let inviteBroken = false; // the link opened had no usable token: said once
  try {
    const params = new URLSearchParams(location.search);
    const given = params.get('invite');
    if (given !== null) {
      params.delete('invite');
      const rest = params.toString();
      history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
      const token = given.trim().replace(/[.,;:!?)\]}>'"]+$/, '');
      if (/^[A-Za-z0-9_-]{43}$/.test(token)) sessionStorage.setItem(INVITE_KEY, token);
      else {
        inviteBroken = true;
        sessionStorage.removeItem(INVITE_KEY);
      }
    }
    pendingInvite = sessionStorage.getItem(INVITE_KEY);
  } catch { /* storage blocked: no invite */ }
  // Says that the link opened was incomplete (once), on the sign-in screen or over the app.
  function sayInviteBroken(onAuth) {
    if (!inviteBroken) return;
    inviteBroken = false;
    if (!onAuth) { showError(INVITE_INCOMPLETE); return; }
    const m = $('#auth-message');
    m.textContent = m.hidden || !m.textContent ? INVITE_INCOMPLETE : `${m.textContent} ${INVITE_INCOMPLETE}`;
    m.hidden = false;
  }
  function forgetInvite() {
    pendingInvite = null;
    inviteInfo = null;
    try { sessionStorage.removeItem(INVITE_KEY); } catch { /* ignore */ }
  }
  // The sign-up form, for the invited email (called whenever the sign-in screen shows).
  function inviteOnAuth() {
    sayInviteBroken(true);
    if (!pendingInvite) return;
    if (inviteInfo) {
      authMode = 'register';
      document.querySelectorAll('[data-auth-mode]').forEach((b) => b.classList.toggle('active', b.dataset.authMode === 'register'));
      authStep('password');
      $('#auth-password').autocomplete = 'new-password';
      const email = $('#auth-form').email;
      if (!email.value) email.value = inviteInfo.email;
      $('#auth-hint').textContent = `${inviteInfo.from ? `${inviteInfo.from} invited you` : 'You are invited'}${inviteInfo.sharing ? ' and shared envelopes with you' : ''}. `
        + `Create your account with ${inviteInfo.email} (a password of at least 8 characters), or sign in if you already have one.`;
      return;
    }
    if (inviteChecking) return;
    inviteChecking = true;
    const token = pendingInvite;
    api('POST', '/api/invites/check', { invite: token }).then((info) => {
      if (pendingInvite !== token) return;
      inviteInfo = info;
      if (!account && !$('#auth').hidden) inviteOnAuth();
    }, (err) => {
      if (err.status !== 403 || pendingInvite !== token) return;
      forgetInvite();
      if (!account && !$('#auth').hidden) {
        $('#auth-message').textContent = err.message;
        $('#auth-message').hidden = false;
      }
    }).finally(() => { inviteChecking = false; });
  }
  // Signed in through the link: the server attaches what was shared.
  async function useInvite() {
    sayInviteBroken(false);
    const token = pendingInvite;
    if (!token) return;
    forgetInvite();
    try {
      const res = await api('POST', '/api/invites/accept', { invite: token });
      if (res.shares && res.shares.length) {
        toast(`${res.from || 'Someone'} shared envelopes with you. They are under Shared.`);
        loadShares();
      }
    } catch (err) {
      showError(err.message);
    }
  }

  // The invite list is asked for when Settings is opened, not on every
  // redraw of every page.
  let invitesShown = false;
  function renderSettings() {
    if (currentView !== 'settings') invitesShown = false;
    else if (!invitesShown) { invitesShown = true; renderInvites(); }
    $('#theme').value = readTheme();
    $('#density').value = readDensity();
    $('#style').value = readStyle();
    applyStyle(readStyle());
    $('#font').value = readFont();
    $('#font-preview').textContent = money(123456);
    $('#sound-on').checked = Sounds.on;
    $('#keys-on').checked = keysOn;
    $('#sound-volume').value = Math.round(Sounds.volume * 100);
    $('#volume-field').hidden = !Sounds.on;
    const on = !!(account && account.twofa);
    $('#twofa-status').textContent = on
      ? `On. Signing in needs a code from your authenticator app. ${account.recoveryLeft} recovery code${account.recoveryLeft === 1 ? '' : 's'} left.`
      : 'Off. Turn it on so a stolen password is not enough to get in.';
    $('#twofa-btn').textContent = on ? 'Manage two-step sign-in' : 'Turn on two-step sign-in';
    renderCrmSettings();
  }

  $('#password-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const msg = $('#password-msg');
    msg.classList.remove('ok');
    msg.hidden = true;
    if (f.next.value !== f.repeat.value) {
      msg.textContent = 'The two new passwords are not the same.';
      msg.hidden = false;
      return;
    }
    try {
      await api('POST', '/api/password', { current: f.current.value, next: f.next.value });
      f.reset();
      msg.textContent = 'Password changed. Your other devices were signed out.';
      msg.classList.add('ok');
      msg.hidden = false;
    } catch (err) {
      msg.textContent = err.message;
      msg.hidden = false;
    }
  });

  // A small dialog of its own that asks for the password before something
  // sensitive: resolves to the password, or null when it is closed. (It used
  // to borrow the two-step dialog, which was just being closed, so the answer
  // was always "cancelled".) It closes itself once the password is given.
  function askPassword(title, text, action, danger = false) {
    return new Promise((resolve) => {
      const d = $('#pass-dialog');
      $('#pass-body').innerHTML = `<h2>${esc(title)}</h2><p>${esc(text)}</p>
        <form class="stack" id="ask-pass-form"><label>Your password <input type="password" name="password" required autocomplete="current-password"></label>
        <div class="row"><button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${esc(action)}</button>
        <button type="button" class="btn" data-action="close-dialog">Cancel</button></div></form>`;
      // A close still on its way from an earlier use finds the dialog open again: not an answer.
      const onClose = () => { if (!d.open) finish(null); };
      function finish(value) {
        d.removeEventListener('close', onClose);
        resolve(value);
      }
      $('#ask-pass-form').addEventListener('submit', (ev) => {
        ev.preventDefault();
        finish(ev.target.password.value);
        d.close();
      });
      d.addEventListener('close', onClose);
      if (!d.open) d.showModal();
      setTimeout(() => d.querySelector('input').focus(), 30);
    });
  }

  async function deleteMyAccount() {
    const pass = await askPassword('Delete your account', 'This deletes your account, your budget, your receipts and anything you share. It cannot be undone. Export a backup first if you want to keep a copy.', 'Delete my account', true);
    if (!pass) return;
    try {
      await api('POST', '/api/account/delete', { password: pass });
    } catch (err) {
      showError(err.message);
      return;
    }
    // Nothing of the deleted account stays on this device: not the copy kept
    // for offline use, nor changes waiting to be sent.
    dropPending();
    await forgetCachedData();
    showAuth('Your account was deleted.');
  }

  function downloadText(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function showRecoveryCodes(codes) {
    const body = $('#twofa-body');
    body.innerHTML = `<h2>Recovery codes</h2>
      <p>Keep these somewhere safe, like a password manager. Each one signs you in once if you lose your phone.</p>
      <div class="codes">${codes.map((c) => `<span>${esc(c)}</span>`).join('')}</div>
      <div class="row"><button type="button" class="btn" id="codes-dl">Download</button>
      <button type="button" class="btn primary" data-action="close-dialog">I saved them</button></div>`;
    $('#codes-dl').addEventListener('click', () => downloadText('envelo-recovery-codes.txt', `Envelo recovery codes for ${account.email}\n\n${codes.join('\n')}\n`));
  }

  async function twofaFlow() {
    const d = $('#twofa-dialog');
    const body = $('#twofa-body');
    if (account.twofa) {
      body.innerHTML = `<h2>Two-step sign-in</h2><p>It is on. ${account.recoveryLeft} recovery code${account.recoveryLeft === 1 ? '' : 's'} left.</p>
        <div class="row"><button type="button" class="btn" id="tf-new">New recovery codes</button>
        <button type="button" class="btn danger" id="tf-off">Turn off</button>
        <button type="button" class="btn" data-action="close-dialog">Close</button></div>`;
      d.showModal();
      $('#tf-new').addEventListener('click', async () => {
        d.close();
        const pass = await askPassword('New recovery codes', 'Your old recovery codes stop working.', 'Make new codes');
        if (!pass) return;
        try {
          const res = await api('POST', '/api/2fa/recovery', { password: pass });
          account = res.user;
          showRecoveryCodes(res.recoveryCodes);
          if (!d.open) d.showModal();
          renderSettings();
        } catch (err) { showError(err.message); }
      });
      $('#tf-off').addEventListener('click', async () => {
        d.close();
        const pass = await askPassword('Turn off two-step sign-in', 'Signing in will only need your password.', 'Turn off', true);
        if (!pass) return;
        try {
          const res = await api('POST', '/api/2fa/disable', { password: pass });
          account = res.user;
          renderSettings();
          toast('Two-step sign-in is off');
        } catch (err) { showError(err.message); }
      });
      return;
    }
    const pass = await askPassword('Turn on two-step sign-in', 'Enter your password to start.', 'Continue');
    if (!pass) return;
    let setup;
    try {
      setup = await api('POST', '/api/2fa/setup', { password: pass });
    } catch (err) {
      showError(err.message);
      return;
    }
    let qr = '';
    try {
      const q = qrcode(0, 'M');
      q.addData(setup.uri);
      q.make();
      qr = q.createSvgTag({ cellSize: 5, margin: 2, scalable: false });
    } catch { qr = ''; }
    body.innerHTML = `<h2>Two-step sign-in</h2>
      <p>1. Scan this with an authenticator app (Google Authenticator, Aegis, 1Password, Bitwarden…).</p>
      ${qr ? `<div class="qr">${qr}</div>` : ''}
      <p class="hint">Or type this key into the app:</p><div class="secret">${esc(setup.secret.replace(/(.{4})/g, '$1 ').trim())}</div>
      <form class="stack" id="tf-form"><label>2. Enter the 6-digit code it shows
        <input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></label>
        <p class="auth-message" id="tf-err" hidden></p>
        <div class="row"><button type="submit" class="btn primary">Turn on</button><button type="button" class="btn" data-action="close-dialog">Cancel</button></div></form>`;
    if (!d.open) d.showModal();
    // One request at a time: a double click must not send the code twice.
    let busy = false;
    $('#tf-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (busy) return;
      busy = true;
      const btn = ev.target.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        const res = await api('POST', '/api/2fa/enable', { code: ev.target.code.value });
        account = res.user;
        renderSettings();
        Sounds.play('stamp');
        showRecoveryCodes(res.recoveryCodes);
      } catch (err) {
        const e = $('#tf-err');
        if (e) {
          e.textContent = err.message;
          e.hidden = false;
        }
      } finally {
        busy = false;
        btn.disabled = false;
      }
    });
  }

  // Auth

  let authMode = 'login';
  function showAuth(message = '') {
    document.getElementById('boot')?.remove(); // the loading screen is done (CSS hides it too, but not in browsers without :has)
    // A session ends (signed out, expired, account deleted): what is still on its way for it
    // is ignored, and the service worker's copies of its data go, whatever the way out.
    const leaving = account ? account.email : '';
    if (account) {
      sessionEpoch++;
      forgetCachedData();
    }
    account = null;
    clearTimeout(keepTimer); // the 5 s copy check belongs to the session that ended
    keepTimer = null;
    invalidateFinance();
    stopLive();
    shares = { outgoing: [], incoming: [] };
    document.querySelectorAll('.nav-shared').forEach((el) => { el.hidden = true; });
    if (leaving) { rememberNav('shared', false, leaving); rememberNav('company', false, leaving); }
    forgetCrm();
    currentView = 'budget';
    document.title = 'Envelo'; // the page title named the page just left (A11Y-8)
    budget = B.create();
    // Signing in again starts with the details closed and nothing inert. A version choice
    // still waiting is asked again after signing in (the copy stays on this device).
    selectedEnv = null;
    renderInspector();
    conflictPending = false;
    conflictLatest = null;
    lostSends = [];
    // Nothing from the session that ended stays over the sign-in screen or acts after it: every
    // dialog, drawer and sheet closes (the version choice too: it is asked again after signing in),
    // the toast and its Undo go, Undo forgets the old changes, and the old error and status clear.
    closeDialogs();
    hideToast();
    undoStack.length = 0;
    showError('');
    setSaveIssue(null);
    $('#app').hidden = true;
    $('.bottom-nav').hidden = true;
    $('#auth').hidden = false;
    $('#auth-message').textContent = message;
    $('#auth-message').hidden = !message;
    $('#auth-password').value = '';
    // Always come back to "Sign in", whatever tab was used before.
    authMode = 'login';
    document.querySelectorAll('[data-auth-mode]').forEach((b) => b.classList.toggle('active', b.dataset.authMode === 'login'));
    $('#auth-hint').textContent = '';
    authStep('password');
    inviteOnAuth(); // opened from an invite link: sign up for the invited email
  }

  // Company and Shared appear once their data is known. This browser remembers what it saw last time, so
  // the sidebar draws them at first paint instead of pushing the account list down twice a moment later.
  // The hint is kept per account (like envelo.cheered.<email>), and only written for the account that is signed in.
  const navHintKey = (page, email) => `envelo.nav.${page}.${email}`;
  function rememberNav(page, show, email = account ? account.email : '') {
    if (!email || (account && account.email !== email) || (!account && show)) return;
    try { if (show) localStorage.setItem(navHintKey(page, email), '1'); else localStorage.removeItem(navHintKey(page, email)); } catch { /* storage blocked: the page just pops in */ }
  }
  function restoreNav() {
    if (!account) return;
    for (const page of ['company', 'shared']) {
      let on = false;
      try { on = localStorage.getItem(navHintKey(page, account.email)) === '1'; } catch { /* ignore */ }
      if (on) document.querySelectorAll(`.nav-${page}`).forEach((el) => { el.hidden = false; });
    }
  }

  function showApp() {
    document.getElementById('boot')?.remove();
    $('#auth').hidden = true;
    $('#app').hidden = false;
    restoreNav();
    // A link to a page (#reports), opened directly or before signing in, opens that page.
    const link = bootLink;
    bootLink = null;
    if (link && (link.view !== 'account' || budget.accounts.some((a) => a.id === link.acct))) {
      currentView = link.view;
      if (link.view === 'account') openAccountId = link.acct;
    }
    render();
    if (currentView === 'search') setTimeout(() => $('#search-q').focus(), 0);
    startLive();
    loadShares();
    useInvite(); // signed in through an invite link: take up what was shared
    // Back on the Company page (a reload, or signed in again): load its documents.
    loadCrm().then(() => { if (currentView === 'company' && crm.configured) refreshCompany(); });
    celebrateZeroArmed = true;
    // A brand-new budget gets the setup guide.
    const firstRun = !budget.envelopes.length && !budget.accounts.length && !budget.transactions.length;
    if (firstRun) openWelcome();
    // The home-screen shortcut "Add a transaction" opens the form (not over the setup guide:
    // there is nothing to add to yet).
    if (new URLSearchParams(location.search).get('add') === '1') {
      if (!firstRun) openTx();
      // Only once: reloading the page must not open the form again.
      try { history.replaceState(history.state, '', location.pathname + location.hash); } catch { /* ignore */ }
    }
  }

  // Steps of signing in: the password, then (if needed) a code or a new password.
  function authStep(step) {
    $('#auth-fields').hidden = step !== 'password';
    $('#auth-code-field').hidden = step !== 'code';
    $('#auth-newpass-field').hidden = step !== 'newpass';
    $('#auth-code').required = step === 'code';
    $('#auth-newpass').required = step === 'newpass';
    document.querySelector('.auth-tabs').hidden = step !== 'password';
    $('#auth-submit').textContent = step === 'code' ? 'Check code' : step === 'newpass' ? 'Save and sign in'
      : authMode === 'login' ? 'Sign in' : 'Create account';
    if (step === 'code') setTimeout(() => $('#auth-code').focus(), 0);
    if (step === 'newpass') setTimeout(() => $('#auth-newpass').focus(), 0);
  }
  // A11Y-16: the two buttons say which one is chosen; aria-pressed follows the .active class
  // wherever the mode is switched (here, an invite link, signing out).
  const syncAuthPressed = () => document.querySelectorAll('[data-auth-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.classList.contains('active'))));
  new MutationObserver(syncAuthPressed).observe(document.querySelector('.auth-tabs'), { subtree: true, attributes: true, attributeFilter: ['class'] });
  document.querySelectorAll('[data-auth-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      authMode = btn.dataset.authMode;
      document.querySelectorAll('[data-auth-mode]').forEach((b) => b.classList.toggle('active', b === btn));
      authStep('password');
      $('#auth-hint').textContent = authMode === 'login'
        ? ''
        : 'Passwords must be at least 8 characters. Your budget is stored on this server, so you can use it from any device.';
      if (authMode === 'register') {
        fetch('/api/registration').then((r) => r.json()).then((r) => {
          if (authMode !== 'register') return;
          if (r.mode === 'invite') $('#auth-hint').textContent = 'This Envelo is invite-only: open the invite link you were sent, and use the email it was sent to. Passwords must be at least 8 characters.';
          if (r.mode === 'closed') $('#auth-hint').textContent = 'New accounts are switched off on this Envelo.';
          if (inviteInfo) inviteOnAuth();
        }).catch(() => {});
      }
      $('#auth-password').autocomplete = authMode === 'login' ? 'current-password' : 'new-password';
      $('#auth-message').hidden = true;
    });
  });

  $('#conflict-mine').addEventListener('click', () => resolveConflict(true));
  $('#conflict-theirs').addEventListener('click', () => resolveConflict(false));
  // Escape must not dismiss the choice and leave the edits in limbo, and nothing else may:
  // closed while the choice still waits, the dialog opens again (nothing is sent until then).
  $('#conflict-dialog').addEventListener('cancel', (ev) => ev.preventDefault());
  $('#conflict-dialog').addEventListener('close', () => {
    if (!conflictPending) return;
    setTimeout(() => {
      const d = $('#conflict-dialog');
      if (conflictPending && account && !d.open) d.showModal();
    }, 0);
  });

  $('#auth-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const btn = $('#auth-submit');
    btn.disabled = true;
    try {
      const path = authMode === 'login' ? '/api/login' : '/api/register';
      const body = { email: f.email.value, password: f.password.value };
      if (!$('#auth-code-field').hidden) body.code = f.code.value;
      if (!$('#auth-newpass-field').hidden) body.newPassword = f.newPassword.value;
      if (authMode === 'register' && pendingInvite) body.invite = pendingInvite;
      const { user } = await api('POST', path, body);
      if (body.invite) forgetInvite(); // used up by registering
      account = user;
      f.code.value = '';
      f.newPassword.value = '';
      await loadBudget();
      showApp();
    } catch (err) {
      if (err.data && err.data.needCode) authStep('code');
      if (err.data && err.data.needNewPassword) authStep('newpass');
      const quiet = err.data && ((err.data.needCode && $('#auth-code').value === '') || (err.data.needNewPassword && !f.newPassword.value));
      $('#auth-message').textContent = err.message;
      $('#auth-message').hidden = !!quiet;
    } finally {
      btn.disabled = false;
    }
  });

  // Unsaved changes are also kept on this device, so closing the app while offline loses
  // nothing: they are sent the next time it opens. IndexedDB holds a budget of any size
  // (localStorage only about 5 MB, some 17,000 transactions) and localStorage is the fallback.
  // Each tab keeps its own copy, under envelo.pending.<email>#<tab> (a copy from 0.4.0 has no
  // #<tab>). A tab writes only its own, so a save in one tab never deletes another tab's unsent
  // changes, and one tab's state never replaces another's. A copy of a tab still open is left
  // alone. Opening Envelo takes over the newest copy of a closed tab: stored as this tab's own
  // first, and only then removed from where it was, if it still holds what was read. The latest
  // copy also stays in this tab, so signing in again here sends it even when the device could
  // store nothing. Writes run one after another: an older copy never lands last.
  //
  // The tab's id stays the same across reloads (sessionStorage is per tab), so a reloaded tab
  // opens its own copy. While open, a tab holds a Web Lock named after its id: a copy whose lock
  // is free was left by a closed tab. "Duplicate tab" copies sessionStorage too, so an id whose
  // lock another tab holds is replaced by a new one. Without Web Locks (plain http), the open
  // tabs answer with their ids on a BroadcastChannel instead. With neither, each page load has
  // an id of its own and every other copy counts as a closed tab's. Taking over a copy of a tab
  // that is in fact open (one too busy, or frozen, to answer in time) loses nothing either: the
  // copy is removed only if unchanged, its content is then this tab's, and its own tab stores it
  // again within 5 s (keepPending({ again: true }) checks that the device holds its last copy).
  let tabId = clientId;
  const tabsChannel = !navigator.locks && globalThis.BroadcastChannel ? new BroadcastChannel('envelo.tabs') : null;
  const loadedAt = Date.now();
  let tabAnswers = false;
  const tabNote = () => ({ tab: tabId, at: loadedAt, client: clientId });
  if (tabsChannel) {
    tabsChannel.onmessage = (e) => {
      const m = e.data || {};
      if (!tabAnswers) return;
      // Another tab has this tab's id: "Duplicate tab" while the first could not answer. The one
      // opened later takes a new id.
      if (m.tab === tabId && m.client !== clientId && (m.at < loadedAt || (m.at === loadedAt && m.client < clientId))) newTabId();
      if (m.who) tabsChannel.postMessage(tabNote());
    };
  }
  // The ids the other open tabs give within 150 ms.
  function askTabs() {
    return new Promise((resolve) => {
      const ids = new Set();
      const ask = new BroadcastChannel('envelo.tabs');
      ask.onmessage = (e) => { if (e.data && !e.data.who && typeof e.data.tab === 'string') ids.add(e.data.tab); };
      ask.postMessage({ who: true, ...(tabAnswers ? tabNote() : {}) });
      setTimeout(() => { ask.close(); resolve(ids); }, 150);
    });
  }
  // This tab moves to a new id, and its copy with it: stored under the new key, and the old key
  // released if it still holds what this tab stored there (otherwise it is the other tab's).
  // Signed out meanwhile (its session ended), the copy it holds moves as it is, under the email
  // it belongs to, so the other tab cannot write over it and signing in again here still sends it.
  function newTabId() {
    const last = pendingLast;
    tabId = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    try { sessionStorage.setItem('envelo.tab', tabId); } catch { /* blocked */ }
    pendingLast = null;
    if (last) pendingTaken = pendingTaken.concat({ key: last.key, text: last.text });
    if (dirty && account) keepPending();
    else if (pendingInTab) {
      const moved = { key: pendingInTab.key.replace(/#[^#]*$/, `#${tabId}`), text: pendingInTab.text };
      const taken = pendingTaken;
      pendingInTab = moved;
      pendingChain = pendingChain.then(() => storePending(moved.key, moved.text)).then(async (ok) => {
        if (ok && taken.length) {
          if (pendingTaken === taken) pendingTaken = [];
          await releaseCopies(taken);
        }
        return ok;
      }).catch(() => false);
    }
  }
  // How this tab tells which tabs are open: 'locks', 'channel' or null (it cannot).
  const tabClaim = (async () => {
    let id = null;
    try { id = sessionStorage.getItem('envelo.tab'); } catch { /* blocked */ }
    let how = null;
    if (navigator.locks) {
      const hold = (tab) => new Promise((resolve) => {
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(), 300); // a reload: the page it replaces lets go
        navigator.locks.request(`envelo.tab.${tab}`, { signal: stop.signal }, () => {
          clearTimeout(timer);
          resolve(true);
          return new Promise(() => {}); // held while the tab is open
        }).catch((err) => resolve(err && err.name === 'AbortError' ? false : null));
      });
      let held = id ? await hold(id) : false;
      if (held === false) held = await hold(id = clientId);
      if (held) how = 'locks';
    } else if (tabsChannel) {
      if (!id || (await askTabs()).has(id)) id = clientId;
      how = 'channel';
      tabAnswers = true;
    }
    if (!how) return null;
    tabId = id;
    try { sessionStorage.setItem('envelo.tab', id); } catch { /* blocked */ }
    return how;
  })();
  // The ids of the other tabs open now (an empty set when that cannot be told).
  async function openTabs() {
    const how = await tabClaim;
    if (how === 'channel') return askTabs();
    try {
      // Even when this tab's own claim failed: the others still hold theirs.
      if (navigator.locks) return new Set((await navigator.locks.query()).held.map((l) => l.name.slice('envelo.tab.'.length)));
    } catch { /* cannot tell */ }
    return new Set();
  }
  const pendingPrefix = () => `envelo.pending.${account ? account.email : ''}`;
  const ownPendingKey = () => `${pendingPrefix()}#${tabId}`;
  let pendingInTab = null; // { key, text }
  let pendingLast = null; // { key, json, revision, sent, text }: the copy this tab last stored (a retry skips rewriting it)
  // Copies of other tabs this tab opened ({ key, text }): removed (if unchanged) once this tab's
  // own copy is stored, or once they are dealt with (saved, or a version picked).
  let pendingTaken = [];
  let pendingChain = Promise.resolve(true);
  let pendingSeq = 0;
  let pendingDb = null;
  function openPendingDb() {
    if (!pendingDb) {
      pendingDb = new Promise((resolve, reject) => {
        const req = indexedDB.open('envelo', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('pending');
        req.onsuccess = () => {
          const db = req.result;
          // Another tab (or a newer version) needs it: let go.
          db.onversionchange = () => { db.close(); pendingDb = null; };
          resolve(db);
        };
        req.onerror = () => reject(req.error);
      });
      pendingDb.catch(() => { pendingDb = null; });
    }
    return pendingDb;
  }
  async function pendingStore(mode, fn) {
    const db = await openPendingDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('pending', mode);
      const req = fn(tx.objectStore('pending'));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Not stored.'));
    });
  }
  async function storePending(key, text) {
    try {
      await pendingStore('readwrite', (s) => s.put(text, key));
      try { localStorage.removeItem(key); } catch { /* ignore */ }
      return true;
    } catch { /* no IndexedDB here, or it is full */ }
    try {
      localStorage.setItem(key, text);
      // An older copy left in IndexedDB must not be read instead of this one.
      await pendingStore('readwrite', (s) => s.delete(key)).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }
  async function deleteStored(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
    await pendingStore('readwrite', (s) => s.delete(key)).catch(() => {});
  }
  // Removes a copy only if it still holds `text`: its tab may have stored a newer one since.
  async function releaseStored(key, text) {
    try { if (localStorage.getItem(key) === text) localStorage.removeItem(key); } catch { /* ignore */ }
    await pendingStore('readwrite', (s) => {
      const req = s.get(key);
      req.onsuccess = () => { if (req.result === text) s.delete(key); };
      return req;
    }).catch(() => {});
  }
  async function readStored(key) {
    let text = null;
    try { text = localStorage.getItem(key); } catch { /* blocked */ }
    if (!text) {
      try { text = await pendingStore('readonly', (s) => s.get(key)); } catch { /* none */ }
    }
    return typeof text === 'string' ? text : null;
  }
  // Whether the device still holds exactly `text` under `key` (a tab opening may have removed it;
  // a tab sharing this tab's id for a moment may have replaced it).
  async function holdsStored(key, text) {
    try {
      const t = localStorage.getItem(key);
      if (t !== null) return t === text;
    } catch { /* blocked */ }
    try { return (await pendingStore('readonly', (s) => s.get(key))) === text; } catch { return false; }
  }
  // The keys of every copy this person has on the device (any tab, and one from 0.4.0).
  async function storedPendingKeys(prefix) {
    const theirs = (k) => typeof k === 'string' && (k === prefix || k.startsWith(`${prefix}#`));
    const keys = new Set();
    try {
      for (let i = 0; i < localStorage.length; i++) if (theirs(localStorage.key(i))) keys.add(localStorage.key(i));
    } catch { /* blocked */ }
    try {
      const found = await pendingStore('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}#\uffff`)));
      found.filter(theirs).forEach((k) => keys.add(k));
    } catch { /* none */ }
    return [...keys];
  }
  const pendingAt = (text) => Number((/^\{"revision":-?\d+,"at":(\d+)/.exec(text) || [])[1]) || 0;
  // Stores this tab's copy; resolves to whether the device holds it. `again`: a retry of the same
  // save, which does not rewrite the copy this tab stored while the device still holds it.
  function keepPending({ again = false } = {}) {
    if (settledOnly) return pendingChain.then(() => true, () => true);
    const key = ownPendingKey();
    const json = budgetJSON();
    const rev = Number(revision) || 0;
    // With the saves whose answer was lost: opened again, the copy tells its own save on the
    // server from another device's.
    const sent = lostSends.length ? `"sent":${JSON.stringify(lostSends)},` : '';
    const text = `{"revision":${rev},"at":${Date.now()},${sent}"budget":${json}}`;
    pendingInTab = { key, text };
    const seq = ++pendingSeq;
    const taken = pendingTaken;
    const last = again && pendingLast && pendingLast.key === key && pendingLast.json === json && pendingLast.revision === rev && pendingLast.sent === sent ? pendingLast : null;
    pendingChain = pendingChain.then(async () => {
      if (last && await holdsStored(key, last.text)) return last.text;
      return (await storePending(key, text)) ? text : null;
    }).then(async (stored) => {
      const ok = stored !== null;
      if (ok && taken.length) {
        if (pendingTaken === taken) pendingTaken = [];
        await releaseCopies(taken);
      }
      if (seq === pendingSeq) {
        pendingLast = ok ? { key, json, revision: rev, sent, text: stored } : null;
        if (ok !== pendingKept) {
          pendingKept = ok;
          if (saveIssue) setSaveIssue(saveIssue, saveIssueDetail);
        }
      }
      return ok;
    }).catch(() => false);
    return pendingChain;
  }
  function forgetOwnPending() {
    pendingInTab = null;
    pendingLast = null;
    pendingKept = true;
    ++pendingSeq;
  }
  async function releaseCopies(list) {
    for (const c of list) await releaseStored(c.key, c.text);
  }
  // This tab's copy is no longer needed (saved, or the latest version was picked), nor the ones
  // it opened. Other tabs' copies stay: they hold changes this tab never had.
  function dropOwnPending() {
    const key = ownPendingKey();
    const taken = pendingTaken;
    pendingTaken = [];
    forgetOwnPending();
    pendingChain = pendingChain.then(() => deleteStored(key)).then(() => releaseCopies(taken)).then(() => true, () => true);
    return pendingChain;
  }
  // Every copy of this person on the device (signing out, deleting the account). The 5 s check
  // stops first, so it cannot store the copy again before the sign-in screen shows.
  function dropPending() {
    const prefix = pendingPrefix();
    clearTimeout(keepTimer);
    keepTimer = null;
    forgetOwnPending();
    pendingTaken = [];
    pendingChain = pendingChain.then(async () => {
      for (const k of await storedPendingKeys(prefix)) await deleteStored(k);
      return true;
    }).catch(() => true);
    return pendingChain;
  }
  // A copy's budget as JSON, as budgetJSON writes it (null if the copy is damaged).
  function pendingJSON(text) {
    try {
      const head = /^\{"revision":-?\d+,"at":\d+,(?:"sent":\[[^\]]*\],)?"budget":/.exec(text);
      return head ? text.slice(head[0].length, -1) : JSON.stringify(B.fromJSON(JSON.parse(text).budget, { trusted: true }));
    } catch {
      return null;
    }
  }
  // The copy to open with, { key, text, releases }: this tab's own (signed in again here, or
  // reloaded), else the newest one a closed tab left. A copy holding just what the server has
  // (serverJSON()) has nothing unsent: it is removed, not offered. `releases`: the closed tabs'
  // copies to remove once this tab has stored its own (the one opened, and any holding the same).
  let openTabsUnsent = false;
  async function readPending(serverJSON) {
    const open = await openTabs();
    await pendingChain.catch(() => {});
    const prefix = pendingPrefix();
    const own = ownPendingKey();
    const copies = [];
    const openTabsCopies = [];
    if (pendingInTab && pendingInTab.key === own) copies.push({ key: own, text: pendingInTab.text, mine: true });
    else {
      for (const key of await storedPendingKeys(prefix)) {
        const tab = key.slice(prefix.length + 1); // '' for a copy from 0.4.0
        const text = await readStored(key);
        if (key !== own && tab && open.has(tab)) { if (text) openTabsCopies.push(text); continue; } // that tab's
        if (text) copies.push({ key, text, mine: key === own });
      }
    }
    let server = null;
    // Left to their tabs, but said: another open tab has changes the server does not have yet.
    openTabsUnsent = openTabsCopies.some((text) => {
      const json = pendingJSON(text);
      if (json === null) return false;
      if (server === null) server = serverJSON();
      return json !== server;
    });
    const left = [];
    for (const c of copies) {
      c.json = pendingJSON(c.text);
      if (c.json === null) continue; // damaged: left as it is
      if (server === null) server = serverJSON();
      if (c.json !== server) left.push(c);
      else if (c.mine) dropOwnPending();
      else pendingChain = pendingChain.then(() => releaseStored(c.key, c.text)).then(() => true, () => true);
    }
    left.sort((a, b) => (b.mine - a.mine) || (pendingAt(b.text) - pendingAt(a.text)));
    const best = left[0];
    if (!best) return null;
    best.releases = left.filter((c) => !c.mine && c.json === best.json);
    return best;
  }

  // The service worker keeps the last budget it fetched, for opening Envelo offline. After a save
  // that copy is out of date: it is replaced, so an offline reload shows what was saved, with its
  // revision, and not the copy from when the page was opened. Only while the session that saved
  // it lasts: signing out removes the copy, and a late write must not bring it back.
  function refreshCachedBudget(body, rev, savedAt) {
    if (!window.caches || !navigator.serviceWorker || !navigator.serviceWorker.controller) return;
    const epoch = sessionEpoch;
    const text = `{"budget":${body},"savedAt":${JSON.stringify(savedAt || null)},"revision":${Number(rev) || 0}}`;
    caches.keys().then((names) => Promise.all(names.filter((n) => n.startsWith('envelo-')).map(async (n) => {
      const c = await caches.open(n);
      if (await c.match('/api/budget') && epoch === sessionEpoch) await c.put('/api/budget', new Response(text, { headers: { 'Content-Type': 'application/json' } }));
    }))).catch(() => { /* storage blocked */ });
  }

  async function loadBudget() {
    const res = await api('GET', '/api/budget');
    financeCache = null;
    budget = res.budget ? B.fromJSON(res.budget, { trusted: true }) : B.create();
    revision = res.revision || 0;
    setSync('');
    setSaveIssue(null);
    undoStack.length = 0;
    conflictPending = false;
    conflictLatest = null;
    settledOnly = false;
    pendingTaken = [];
    lostSends = [];
    const loaded = budget;
    const kept = await readPending(() => JSON.stringify(loaded));
    try {
      const pending = JSON.parse(kept ? kept.text : 'null');
      if (pending && pending.budget) {
        const latest = { budget: res.budget, revision: res.revision || 0, savedAt: res.savedAt };
        budget = B.fromJSON(pending.budget, { trusted: true });
        // Based on the copy loaded, or on a newer one this device saved itself: opened offline,
        // the service worker's copy can be older than this device's last save. Either way it is
        // sent as it is; if another device has saved meanwhile, the server refuses it and the
        // choice is asked then, with the server's copy.
        // The server's newer copy may be this device's own save whose answer was lost: then
        // the changes are sent on top of it, nothing to choose.
        const sent = Array.isArray(pending.sent) ? pending.sent.filter((h) => typeof h === 'string').slice(0, LOST_SENDS) : [];
        const ownSave = (Number(pending.revision) || 0) < revision && sent.length && sent.includes(textHash(JSON.stringify(loaded)));
        lostSends = ownSave ? [] : sent;
        if (ownSave || (Number(pending.revision) || 0) >= revision) {
          if (!ownSave) revision = Number(pending.revision) || 0;
          scheduleSave();
          setSync('Sending changes made offline…');
        } else {
          // Changed elsewhere since: ask instead of throwing either away. Nothing is sent
          // until a version is picked, and this copy keeps the revision it was based on,
          // so the server would refuse it anyway.
          revision = pending.revision;
          dirty = true;
          conflictPending = true;
          setTimeout(() => askConflict(latest), 0);
        }
        // From now on this tab holds these changes (a closed tab's copy becomes this one's).
        pendingTaken = kept.releases;
        keepPending();
      }
    } catch { /* ignore a damaged copy */ }
    // Create any recurring transactions that came due since the last visit.
    settleLoaded();
    if (openTabsUnsent) toast('Another open tab has changes that are not saved yet. This tab shows the last saved version.', { ms: 8000 });
  }

  async function logout() {
    await flush();
    try {
      await api('POST', '/api/logout');
    } catch (err) {
      // Offline: the server still has the session, so signing out has not
      // happened. Say so instead of pretending.
      if (!err.status) {
        showError('Could not sign out: there is no connection to Envelo. Try again when you are online.');
        return;
      }
    }
    dropPending();
    await forgetCachedData();
    showAuth();
  }
  // Nothing from this account stays on the device after signing out.
  async function forgetCachedData() {
    try {
      if (window.caches) {
        for (const name of await caches.keys()) {
          const c = await caches.open(name);
          await Promise.all(['/api/me', '/api/budget', '/api/shares', '/api/version'].map((p2) => c.delete(p2)));
        }
      }
    } catch { /* storage blocked */ }
  }

  // Events

  function closeDialogs() {
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  }

  // A11Y-6: every dialog is named by its heading. Those whose content is built when they open
  // (or rebuilt for each step) point at whatever heading they hold now.
  function nameByHeading(d) {
    const h = d.querySelector('h2, h1, h3');
    if (!h) return;
    if (!h.id) h.id = `${d.id}-h`;
    if (d.getAttribute('aria-labelledby') !== h.id) d.setAttribute('aria-labelledby', h.id);
  }
  for (const d of document.querySelectorAll('dialog:not([aria-labelledby]):not([aria-label])')) {
    nameByHeading(d);
    new MutationObserver(() => nameByHeading(d)).observe(d, { childList: true, subtree: true });
  }

  // A11Y-8: "Skip to content" lands on the page's heading (the address is left alone: it names the page).
  $('#app .skip-link').addEventListener('click', (ev) => {
    ev.preventDefault();
    $('#view-title').focus();
  });

  function goTo(view) {
    currentView = view;
    closeDialogs();
    histPush = true; // a new page: a new history entry (render writes it)
    render();
    window.scrollTo(0, 0);
    // A11Y-21: the new page's heading takes focus, so a screen reader says where you are and Tab
    // goes on from the page (Transactions puts it in its search box instead).
    if (view !== 'search') $('#view-title').focus({ preventScroll: true });
    viewOpened(view);
  }
  function viewOpened(view) {
    if (view === 'search') setTimeout(() => $('#search-q').focus(), 0);
    if (view === 'company') openCompany();
    if (view === 'settings') crmSettingsOpened();
  }

  // Browser history. Each page, and each dialog, drawer or sheet open over it, has an entry:
  // Back closes what is open first, then goes to the page before, inside Envelo (on Android it
  // no longer closes the app). The address names the page (#reports, #account/<id>), so it can
  // be bookmarked or opened directly. An entry is { envelo: 1, view, acct, layer }, where layer
  // counts what is open over the page. The page is the source of truth: render and the opening
  // or closing of anything bring the history in line with it.
  const LINK_VIEWS = ['budget', 'accounts', 'account', 'search', 'reports', 'recap', 'goals', 'loans', 'payees', 'shared', 'company', 'settings'];
  function parseLink(hash) {
    const m = /^#([a-z]+)(?:\/(.+))?$/.exec(hash || '');
    if (!m || !LINK_VIEWS.includes(m[1]) || (m[1] === 'account') !== !!m[2]) return null;
    try {
      return { view: m[1], acct: m[2] ? decodeURIComponent(m[2]) : null };
    } catch {
      return null;
    }
  }
  const linkFor = (view, acct) => (view === 'account' && acct ? `#account/${encodeURIComponent(acct)}` : `#${view}`);
  let bootLink = parseLink(location.hash);
  let histReady = false; // this page has written its first entry
  let histPush = false; // the page changed by navigation (else an entry is corrected in place)
  let histBusy = false; // a step back asked of the browser has not arrived yet
  let histBusyTimer = null;
  // What is open over the page, in the order it opened: dialogs, and the details sheet (phones).
  const openOrder = [];
  const isSheetOpen = () => $('#inspector').classList.contains('open') && $('#inspector').classList.contains('sheet');
  const layerOpen = (el) => (el.tagName === 'DIALOG' ? el.open : isSheetOpen());
  function openLayers() {
    const els = [...document.querySelectorAll('dialog[open]')];
    if (isSheetOpen()) els.push($('#inspector'));
    const rank = (el) => { const i = openOrder.indexOf(el); return i < 0 ? Infinity : i; };
    return els.sort((a, b) => rank(a) - rank(b));
  }
  // Closes one layer as Escape would. False if it stays open (the version choice waits for an answer).
  function closeLayer(el) {
    if (el.tagName !== 'DIALOG') {
      selectEnvelope(null);
      return !isSheetOpen();
    }
    const ev = new Event('cancel', { cancelable: true });
    el.dispatchEvent(ev);
    if (ev.defaultPrevented) return false;
    el.close();
    return !el.open;
  }
  function stepBack(n) {
    histBusy = true;
    clearTimeout(histBusyTimer);
    // Should the step never arrive, carry on from where the history is.
    histBusyTimer = setTimeout(() => { histBusy = false; syncHistory(); }, 1000);
    history.go(-n);
  }
  function syncHistory() {
    if (histBusy || !account || $('#app').hidden) return;
    const view = currentView;
    const acct = view === 'account' ? openAccountId : null;
    const url = linkFor(view, acct);
    const entry = (layer) => ({ envelo: 1, view, acct, layer });
    const layers = openLayers().length;
    const s = history.state && history.state.envelo ? history.state : null;
    try {
      let at; // how many layers the current entry stands for
      if (!s || !histReady) {
        // The first entry of this page (a reload included): it is the page itself.
        history.replaceState(entry(0), '', url);
        histReady = true;
        at = 0;
      } else if (s.view !== view || s.acct !== acct) {
        // Another page: the entries of what was open over the old one go first.
        if (s.layer > 0) { stepBack(s.layer); return; }
        if (histPush) history.pushState(entry(0), '', url);
        else history.replaceState(entry(0), '', url);
        at = 0;
      } else {
        at = s.layer;
      }
      histPush = false;
      // Something was closed in the page (Cancel, Escape, a save): its entries go too.
      if (at > layers) { stepBack(at - layers); return; }
      for (let l = at + 1; l <= layers; l++) history.pushState(entry(l), '', url);
    } catch { /* no history here (a sandboxed frame): Envelo works without it */ }
  }
  const layerWatch = new MutationObserver((records) => {
    let changed = false;
    for (const r of records) {
      const el = r.target;
      if (el.tagName !== 'DIALOG' && el.id !== 'inspector') continue;
      const i = openOrder.indexOf(el);
      const isOpen = layerOpen(el);
      if (isOpen === (i >= 0)) continue;
      if (isOpen) openOrder.push(el);
      else openOrder.splice(i, 1);
      changed = true;
    }
    if (changed) syncHistory();
  });
  layerWatch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
  layerWatch.observe($('#inspector'), { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('popstate', (ev) => {
    if (histBusy) {
      // The step back the page asked for: now write what the page shows.
      histBusy = false;
      clearTimeout(histBusyTimer);
      syncHistory();
      return;
    }
    if (!account || $('#app').hidden) return;
    const s = ev.state && ev.state.envelo ? ev.state : { ...(parseLink(location.hash) || { view: 'budget', acct: null }), layer: 0 };
    // Back with something open closes it, the top one first.
    let layers = openLayers();
    while (layers.length > s.layer && closeLayer(layers[layers.length - 1])) layers = openLayers();
    if (!layers.length && (s.view !== currentView || (s.view === 'account' && s.acct !== openAccountId))) {
      let view = LINK_VIEWS.includes(s.view) ? s.view : 'budget';
      if (view === 'account') {
        if (budget.accounts.some((a) => a.id === s.acct)) openAccountId = s.acct;
        else view = 'accounts';
      }
      currentView = view;
      render();
      window.scrollTo(0, 0);
      viewOpened(view);
    }
    syncHistory();
  });

  const envName = (id) => (budget.envelopes.find((e) => e.id === id) || {}).name || 'envelope';

  // Settings' "Print this month's budget": the Budget view of this month is what prints (the
  // print styles show only that view), and the page goes back to where it was afterwards.
  // Only one return is ever pending: a new print replaces it, and if afterprint never comes,
  // the next key press or click on the page drops it.
  let dropPrintReturn = null;
  function printBudget(btn) {
    if (dropPrintReturn) dropPrintReturn();
    const back = { view: currentView, month, scroll: window.scrollY };
    if (back.view === 'budget' && back.month === thisMonth()) { window.print(); return; }
    const drop = () => {
      window.removeEventListener('afterprint', restore);
      document.removeEventListener('keydown', drop, true);
      document.removeEventListener('click', drop, true);
      if (dropPrintReturn === drop) dropPrintReturn = null;
    };
    const restore = () => {
      drop();
      if (currentView !== 'budget' || month !== thisMonth()) return; // moved on meanwhile
      currentView = back.view;
      month = back.month;
      render();
      window.scrollTo(0, back.scroll);
      if (btn && btn.isConnected && btn.getClientRects().length) btn.focus({ preventScroll: true });
    };
    dropPrintReturn = drop;
    window.addEventListener('afterprint', restore);
    currentView = 'budget';
    month = thisMonth();
    render();
    window.print();
    if (dropPrintReturn === drop) {
      document.addEventListener('keydown', drop, true);
      document.addEventListener('click', drop, true);
    }
  }

  // Buttons that redraw themselves give focus back after the change, so it never falls to the
  // page: to the same control when it is still shown; else, from the keyboard, the same control
  // on the next item (or the one before), then `next` (selectors); else `safe` (selectors of
  // things that do nothing on Space or Enter), else the table. A mouse click or tap never lands
  // on another action (an unseen focus there would let Space change it) and does not scroll.
  // `attr` names the data attribute that tells the items apart.
  const isShown = (el) => !!el && el.getClientRects().length > 0;
  function focusAfter(btn, ev, { attr = null, next = [], safe = [] } = {}) {
    const action = btn.dataset.action;
    const dir = btn.dataset.dir ? `[data-dir="${CSS.escape(btn.dataset.dir)}"]` : '';
    const key = attr ? btn.dataset[attr] : null;
    const order = attr ? [...document.querySelectorAll(`[data-action="${action}"]${dir}`)].filter(isShown).map((b) => b.dataset[attr]) : [];
    const pointer = ev.detail > 0 || !!ev.pointerType;
    return () => {
      const a = document.activeElement;
      // Focus is still somewhere. On the page's heading (a page change put it there and the click did not move it,
      // as on Safari or touch) it counts as lost, as for a row's × (A11Y-21).
      if (a && a !== document.body && a.isConnected && a.id !== 'view-title') return;
      const i = order.indexOf(key);
      const near = !attr ? [null] : pointer || i < 0 ? [key] : [key, ...order.slice(i + 1), ...order.slice(0, i).reverse()];
      const sel = (k) => `[data-action="${action}"]${k == null ? '' : `[data-${attr}="${CSS.escape(k)}"]`}${dir}`;
      const sels = [...near.map(sel), ...(pointer ? [] : next), ...safe, '#envelope-rows'];
      for (const sel of sels) {
        const el = [...document.querySelectorAll(sel)].find(isShown);
        if (!el) continue;
        if (!el.matches('a[href], button, input, select, textarea, [tabindex]')) el.tabIndex = -1;
        el.focus({ preventScroll: pointer });
        return;
      }
    };
  }

  // Reorder moves are said in the polite live region (otherwise it says Ready to Assign).
  function announce(text) {
    const live = $('#rta-live');
    if (live) live.textContent = live.textContent === text ? `${text}\u00a0` : text; // said again
  }
  function announceMove(kind, key, dir, moved) {
    const way = dir > 0 ? 'down' : 'up';
    if (kind === 'group') {
      const shown = [...document.querySelectorAll('#envelope-rows [data-action="toggle-group"]')].map((b) => b.dataset.group);
      const n = shown.indexOf(key) + 1;
      announce(moved && n ? `${key} moved ${way}: ${n} of ${shown.length} groups` : `${key} is already ${dir > 0 ? 'last' : 'first'}`);
      return;
    }
    const env = budget.envelopes.find((e) => e.id === key);
    if (!env) return;
    const siblings = budget.envelopes.filter((e) => e.group === env.group && (e.parentId || null) === (env.parentId || null) && !B.isHidden(budget, e));
    const name = splitEmoji(env.name).text;
    const where = env.parentId ? splitEmoji(envName(env.parentId)).text : env.group;
    announce(moved ? `${name} moved ${way}: ${siblings.indexOf(env) + 1} of ${siblings.length} in ${where}` : `${name} is already ${dir > 0 ? 'last' : 'first'} in ${where}`);
  }

  // Holding Enter on a delete button deletes once. Focus moves on to the next row's delete button
  // (focusAfterRowDelete), and a button acts on every auto-repeated Enter, so the repeats would
  // delete row after row.
  const DELETE_ONCE = '[data-action="delete-tx"], [data-action="delete-editing-tx"]';
  for (const type of ['keydown', 'keypress']) {
    document.addEventListener(type, (ev) => {
      if (ev.repeat && ev.key === 'Enter' && ev.target.closest && ev.target.closest(DELETE_ONCE)) ev.preventDefault();
    }, true);
  }

  document.addEventListener('click', (ev) => {
    const viewBtn = ev.target.closest('[data-view]');
    if (viewBtn && !viewBtn.closest('[data-action]')) {
      goTo(viewBtn.dataset.view);
      return;
    }
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    switch (btn.dataset.action) {
      case 'prev-month': month = B.shiftMonth(month, -1); render(); break;
      case 'next-month': month = B.shiftMonth(month, 1); render(); break;
      case 'this-month': month = thisMonth(); render(); break;
      case 'fund': {
        const back = focusAfter(btn, ev, { attr: 'id', next: [`#envelope-rows .env-link[data-id="${CSS.escape(btn.dataset.id)}"]`] });
        const cur = B.assignedIn(budget, month, btn.dataset.id);
        const prev = viewFor(month);
        const amount = Number(btn.dataset.amount);
        if (attempt(() => B.setAssigned(budget, month, btn.dataset.id, cur + amount), `Assigned ${money(amount)} to ${envName(btn.dataset.id)}`)) {
          fundFx(prev, [btn.dataset.id]);
        }
        back();
        break;
      }
      case 'delete-tx': {
        const t = budget.transactions.find((x) => x.id === btn.dataset.id);
        if (!t) break;
        const refocus = focusAfterRowDelete(btn, ev); // a mouse delete leaves focus on the list and does not scroll
        if (attempt(() => B.removeTransaction(budget, t.id), `Deleted ${t.payee || 'transaction'} ${money(t.amount)}`, { focus: { action: 'delete-tx', id: t.id } })) Sounds.play('crumple');
        refocus();
        break;
      }
      case 'fund-all': {
        const back = focusAfter(btn, ev, { safe: ['#kpis .kpi.rta'] });
        let total = 0;
        const prev = viewFor(month);
        const snapshot = JSON.stringify(budget);
        const ok = attempt(() => { total = B.fundAllTargets(budget, month); }, OWN_UNDO);
        if (ok && total === 0) showError('There is no money in Ready to Assign to fund targets.');
        if (ok && total > 0) {
          undoStack.push({ label: `Assigned ${money(total)} to your targets`, snapshot });
          fundFx(prev, budget.envelopes.map((e) => e.id));
          toast(`Assigned ${money(total)} to your targets`, { action: 'Undo', onAction: undo });
        }
        back();
        break;
      }
      case 'cover': openMove({ to: btn.dataset.id, cover: true }); break;
      case 'cover-all': {
        const back = focusAfter(btn, ev, { safe: ['#kpis .kpi.rta'] });
        // Like the line says: an envelope that carries its overspending keeps it.
        const over = viewFor(month).groups.flatMap((g) => g.envelopes)
          .filter((e) => e.available < 0 && !e.inbox && !B.carriesIn(budget.envelopes.find((x) => x.id === e.id) || {}, month));
        const total = over.reduce((t, e) => t - e.available, 0);
        if (over.length) {
          attempt(() => { for (const e of over) B.setAssigned(budget, month, e.id, e.assigned - e.available); },
            `Covered ${money(total)} of overspending from Ready to Assign`);
        }
        back();
        break;
      }
      case 'move-money': openMove({ from: btn.dataset.from || '' }); break;
      case 'select-envelope': selectEnvelope(btn.dataset.id, { keyboard: ev.detail === 0 && !ev.pointerType }); break;
      case 'close-inspector': selectEnvelope(null); break;
      case 'edit-target': openTarget(btn.dataset.id); break;
      case 'edit-tx': editTransaction(btn.dataset.id); txOpener = btn; break;
      case 'new-tx': openTx({ envelopeId: btn.dataset.envelope || null }); break;
      case 'edit-rule': editRule(btn.dataset.id); txOpener = btn; break;
      case 'delete-editing-tx': {
        if (editingRule) {
          const r = (budget.recurring || []).find((x) => x.id === editingRule);
          const refocus = r ? focusAfterDrawerDelete(ev) : () => {};
          $('#tx-dialog').close();
          const back = document.activeElement;
          if (r && attempt(() => B.removeRecurring(budget, r.id), `${r.freq === 'once' ? 'Cancelled' : 'Stopped'} ${r.payee || 'a scheduled transaction'}`)) Sounds.play('crumple');
          refocus(back);
          break;
        }
        const t = budget.transactions.find((x) => x.id === editingTx);
        const refocus = t ? focusAfterDrawerDelete(ev) : () => {};
        $('#tx-dialog').close();
        const back = document.activeElement;
        if (t && attempt(() => B.removeTransaction(budget, t.id), `Deleted ${t.payee || 'transaction'}`)) Sounds.play('crumple');
        refocus(back);
        break;
      }
      case 'close-tx': $('#tx-dialog').close(); break;
      case 'split-tx': startSplit(); break;
      case 'add-split': addSplitRow('', ''); updateSplitLeft(); break;
      case 'remove-split': btn.closest('.split-row').remove(); if ($('#split-rows').children.length < 2) stopSplit(); else updateSplitLeft(); break;
      case 'remove-receipt-draft': clearReceiptDraft(); break;
      case 'view-receipt':
        if (btn.dataset.type === 'pdf') window.open(`/api/receipts/${encodeURIComponent(btn.dataset.id)}`, '_blank', 'noopener');
        else openReceipt(btn.dataset.id, btn.dataset.tx);
        break;
      case 'delete-receipt': deleteReceipt(); break;
      case 'new-envelope': openNewEnvelope({ group: btn.dataset.group || null }); break;
      case 'add-sub-envelope': {
        const parent = budget.envelopes.find((e) => e.id === editingTarget);
        $('#target-dialog').close();
        if (parent) openNewEnvelope({ parentId: parent.id });
        break;
      }
      case 'pick-sticker': toggleStickers(btn.closest('form')); break;
      case 'set-sticker': setSticker(btn.closest('form'), btn.dataset.emoji || ''); break;
      case 'reorder': reordering = !reordering; render(); break;
      case 'check-accounts': openCheckAccounts(); break;
      case 'new-payee-rule': openRule(null, btn.dataset.payee || ''); break;
      case 'edit-payee-rule': openRule(btn.dataset.id); break;
      case 'delete-payee-rule': {
        const r = (budget.payeeRules || []).find((x) => x.id === editingRuleId);
        $('#rule-dialog').close();
        if (r) attempt(() => B.removePayeeRule(budget, r.id), `Deleted the rule for "${r.text}"`);
        break;
      }
      case 'apply-payee-rules': {
        let res;
        if (attempt(() => { res = B.applyPayeeRules(budget); }, 'Applied payee rules')) {
          toast(`Renamed ${res.renamed}, gave an envelope to ${res.categorised}.`, { action: 'Undo', onAction: undo });
        }
        break;
      }
      case 'rename-payee': {
        const name = btn.dataset.payee;
        const to = prompt(`Rename "${name}" on every transaction to:`, name);
        if (to && to.trim() && to.trim() !== name) {
          let n = 0;
          if (attempt(() => { n = B.renamePayees(budget, [name], to); }, `Renamed ${name}`)) toast(`Renamed ${n} transaction${n === 1 ? '' : 's'} to ${to.trim()}`, { action: 'Undo', onAction: undo });
        }
        break;
      }
      case 'payee-transactions': {
        resetSearchFilters();
        $('#search-q').value = btn.dataset.payee;
        goTo('search');
        break;
      }
      case 'merge-payees': {
        const names = [...payeeSelection];
        if (names.length < 2) break;
        const list = B.payeeList(budget).filter((p) => payeeSelection.has(p.name));
        const to = prompt(`Merge ${names.length} payees into one. Name:`, list[0] ? list[0].name : names[0]);
        if (to && to.trim()) {
          let n = 0;
          if (attempt(() => { n = B.renamePayees(budget, names, to); }, `Merged ${names.length} payees`)) {
            payeeSelection.clear();
            toast(`Merged into ${to.trim()} (${n} transaction${n === 1 ? '' : 's'} renamed)`, { action: 'Undo', onAction: undo });
            render();
          }
        }
        break;
      }
      case 'clear-payee-selection': payeeSelection.clear(); renderPayees(); break;
      case 'categorise': {
        resetSearchFilters();
        const sel = $('#search-envelope');
        sel.innerHTML = `<option value="${esc(btn.dataset.id)}"></option>`;
        sel.value = btn.dataset.id;
        goTo('search');
        break;
      }
      case 'bulk-delete': openBulkDelete(); break;
      case 'move-group':
      case 'move-env': {
        // Focus stays on the moved item's arrow, and where it went is said.
        const isGroup = btn.dataset.action === 'move-group';
        const key = isGroup ? btn.dataset.group : btn.dataset.id;
        const dir = Number(btn.dataset.dir);
        const back = focusAfter(btn, ev, { attr: isGroup ? 'group' : 'id' });
        let moved = false;
        if (attempt(() => {
          moved = isGroup ? B.moveGroup(budget, key, dir) : B.moveEnvelope(budget, key, dir);
          return moved ? undefined : NO_CHANGE; // already first or last
        }, null, { quiet: `Moved ${isGroup ? key : envName(key)}` })) {
          Sounds.play('tick');
          announceMove(isGroup ? 'group' : 'envelope', key, dir, moved);
        }
        back();
        break;
      }
      case 'toggle-group': {
        toggleCollapsed(btn.dataset.group);
        render();
        const again = document.querySelector(`#envelope-rows [data-action="toggle-group"][data-group="${CSS.escape(btn.dataset.group)}"]`);
        if (again) again.focus(); // the redraw replaced the button
        break;
      }
      case 'toggle-hidden': {
        showHidden = !showHidden;
        render();
        const again = document.querySelector('#envelope-rows [data-action="toggle-hidden"]');
        if (again) again.focus();
        break;
      }
      case 'group-color': openColor(btn.dataset.group); break;
      case 'set-color':
        if (attempt(() => (budget.groupColors[colorGroup] === Number(btn.dataset.color) ? NO_CHANGE // its colour already
          : B.setGroupColor(budget, colorGroup, Number(btn.dataset.color))), null, { quiet: `Changed the colour of ${colorGroup}` })) $('#color-dialog').close();
        break;
      case 'hide-group': {
        const back = focusAfter(btn, ev, { attr: 'group', next: ['#envelope-rows [data-action="toggle-hidden"]'] });
        attempt(() => B.setGroupHidden(budget, btn.dataset.group, true), `Hid ${btn.dataset.group}`);
        back();
        break;
      }
      case 'show-group': attempt(() => B.setGroupHidden(budget, btn.dataset.group, false), null, { quiet: `Showed ${btn.dataset.group}` }); break;
      case 'unhide-envelope': {
        const env = budget.envelopes.find((x) => x.id === btn.dataset.id);
        if (env) {
          attempt(() => {
            B.updateEnvelope(budget, env.id, { name: env.name, group: env.group, hidden: false });
            B.setGroupHidden(budget, env.group, false);
          }, null, { quiet: `Showed ${env.name}` });
        }
        break;
      }
      case 'print': printBudget(btn); break;
      case 'delete-envelope': {
        const f = $('#target-form');
        const env = budget.envelopes.find((e) => e.id === editingTarget);
        if (!env) break;
        const snapshot = JSON.stringify(budget);
        try {
          B.deleteEnvelope(budget, editingTarget, f.moveTo.value || null);
        } catch (err) {
          $('#target-error').textContent = err.message;
          $('#target-error').hidden = false;
          break;
        }
        $('#target-dialog').close();
        undoStack.push({ label: `Deleted ${env.name}`, snapshot });
        attempt(() => {}, OWN_UNDO);
        toast(`Deleted ${env.name}`, { action: 'Undo', onAction: undo });
        Sounds.play('crumple');
        break;
      }
      case 'remove-recurring': {
        const r = (budget.recurring || []).find((x) => x.id === btn.dataset.id);
        if (r) attempt(() => B.removeRecurring(budget, r.id), `${r.freq === 'once' ? 'Cancelled' : 'Stopped'} ${r.payee || 'a scheduled transaction'}`);
        break;
      }
      case 'rename-account': {
        const acct = budget.accounts.find((a) => a.id === btn.dataset.id);
        const name = acct && prompt('New name for this account', acct.name);
        if (name) attempt(() => B.updateAccount(budget, acct.id, { name }), `Renamed ${acct.name}`);
        break;
      }
      case 'delete-account': {
        const acct = budget.accounts.find((a) => a.id === btn.dataset.id);
        if (acct && confirm(`Delete the account "${acct.name}"?`)) attempt(() => B.deleteAccount(budget, acct.id), `Deleted ${acct.name}`);
        break;
      }
      case 'reconcile': openReconcile(btn.dataset.id); break;
      case 'open-account':
        openAccountId = btn.dataset.id;
        $('#acct-search').value = '';
        goTo('account');
        break;
      case 'new-share': flush(); openShare(null); break;
      case 'edit-share': openShare(btn.dataset.id); break;
      case 'close-share': $('#share-dialog').close(); break;
      case 'stop-share': {
        const sh = shares.outgoing.find((x) => x.id === editingShare);
        if (sh && confirm(`Stop sharing with ${sh.member}? Spending they added stays in your budget.`)) {
          api('DELETE', `/api/shares/${esc(sh.id)}`).then(() => { $('#share-dialog').close(); loadShares(); })
            .catch((e) => { $('#share-error').textContent = e.message; $('#share-error').hidden = false; });
        }
        break;
      }
      case 'leave-share': {
        const sh = shares.incoming.find((x) => x.id === btn.dataset.id);
        if (sh && confirm(`Leave the envelopes ${sh.owner} shared with you?`)) {
          api('DELETE', `/api/shares/${esc(sh.id)}`).then(loadShares).catch((e) => showError(e.message));
        }
        break;
      }
      case 'delete-shared-tx':
        if (confirm('Delete this spending?')) {
          api('DELETE', `/api/shared/${btn.dataset.share}/transactions/${esc(btn.dataset.id)}`)
            .then((res) => { sharedData[btn.dataset.share] = { ...res, budget: B.fromJSON(res.budget) }; render(); Sounds.play('crumple'); })
            .catch((e) => showError(e.message));
        }
        break;
      case 'new-goal': openGoal(null); break;
      case 'edit-goal': openGoal(btn.dataset.id); break;
      case 'close-goal': $('#goal-dialog').close(); break;
      case 'delete-goal': {
        const g = (budget.goals || []).find((x) => x.id === editingGoal);
        if (g) {
          $('#goal-dialog').close();
          attempt(() => B.removeGoal(budget, g.id), `Deleted the goal ${g.name}`);
        }
        break;
      }
      case 'new-loan': openLoan(null); break;
      case 'edit-loan': openLoan(btn.dataset.id); break;
      case 'close-loan': $('#loan-dialog').close(); break;
      case 'remove-loan': {
        const acct = budget.accounts.find((a) => a.id === editingLoan);
        if (acct) {
          $('#loan-dialog').close();
          attempt(() => { delete acct.loan; }, `Stopped tracking ${acct.name} as a loan`);
        }
        break;
      }
      case 'loan-interest': {
        const acct = budget.accounts.find((a) => a.id === btn.dataset.id);
        const amount = Number(btn.dataset.amount);
        if (!acct || !(amount > 0)) break;
        const done = loanTransactions(acct.id).some((t) => t.payee === 'Interest' && t.date.slice(0, 7) === thisMonth());
        if (done && !confirm('Interest was already recorded this month. Record it again?')) break;
        attempt(() => B.addTransaction(budget, { kind: 'spend', date: todayISO(), payee: 'Interest', amount, accountId: acct.id }),
          `Added ${money(amount)} interest to ${acct.name}`);
        break;
      }
      case 'add-rate-change': {
        const rows = document.querySelectorAll('#rate-change-rows .rc-row').length;
        addRateChangeRow(String((rows + 1) * 5), '');
        renderCalculator();
        break;
      }
      case 'remove-rate-change': btn.closest('.rc-row').remove(); renderCalculator(); break;
      case 'calc-track':
        if (!lastCalc) break;
        openLoan(null, {
          name: '', owed: lastCalc.amount, original: lastCalc.amount, rate: lastCalc.rate,
          payment: lastCalc.payment + lastCalc.extra, startDate: `${lastCalc.start}-01`,
        });
        break;
      case 'calc-envelope': {
        if (!lastCalc) break;
        const name = prompt('Name of the envelope for the loan payment', 'Loan payment');
        if (!name) break;
        attempt(() => B.addEnvelope(budget, { name, group: 'Loans', target: { type: 'monthly', amount: lastCalc.payment + lastCalc.extra } }),
          `Created "${name}" with a target of ${money(lastCalc.payment + lastCalc.extra)} a month`);
        break;
      }
      case 'back-to-accounts': goTo('accounts'); break;
      case 'close-reconcile': $('#reconcile-dialog').close(); break;
      case 'close-target': $('#target-dialog').close(); break;
      case 'close-dialog': { const d = btn.closest('dialog'); if (d) d.close(); break; }
      case 'more': $('#more-dialog').showModal(); break;
      case 'crm-sync': crmSync(); break;
      case 'crm-check': pollCrmNow(); break;
      case 'crm-settings': openCrmSettings(); break;
      case 'crm-disconnect': openCrmDisconnect(); break;
      case 'crm-disconnect-confirm': crmDisconnect($('#crm-purge').checked); break;
      case 'co-iva-period': writeKey(IVA_PERIOD_KEY, btn.dataset.period); renderCompany(); break;
      case 'co-retry': openCompany(); break;
      case 'co-credit-mark': markIvaCredit(btn.dataset.key || '', btn.dataset.mark || '', btn.dataset.credit || ''); break;
      case 'co-profit-by': writeKey(PROFIT_BY_KEY, btn.dataset.by); renderCompany(); break;
      case 'export': exportBackup(); break;
      case 'import': $('#import-file').click(); break;
      case 'import-actual': $('#import-actual-file').click(); break;
      case 'bank-import': openBankImport(currentView === 'account' ? openAccountId : null); break;
      case 'logout': logout(); break;
      case 'revoke-sessions':
        api('POST', '/api/sessions/revoke', {}).then(() => toast('Signed out on every other device')).catch((err) => showError(err.message));
        break;
      case 'remove-invite':
        api('DELETE', `/api/invites/${encodeURIComponent(btn.dataset.email)}`).then(renderInvites).catch((err) => showError(err.message));
        break;
      case 'reset':
        if (confirm('Erase every envelope and transaction on your account? You can undo this right after.')) {
          attempt(() => { budget = B.create(); }, 'Erased all budget data');
        }
        break;
      case 'delete-my-account': deleteMyAccount(); break;
      case 'twofa': twofaFlow(); break;
      case 'test-sound': {
        const was = Sounds.on;
        Sounds.set({ on: true });
        Sounds.play('register');
        Sounds.set({ on: was });
        break;
      }
      case 'show-keys': $('#keys-dialog').showModal(); break;
      case 'open-welcome': openWelcome(); break;
      case 'open-recap': {
        // The month shown, or (for the current month) the last one with transactions.
        let m = month === thisMonth() ? B.shiftMonth(month, -1) : month;
        for (let i = 0; i < 24 && !budget.transactions.some((t) => t.date.slice(0, 7) === m); i++) m = B.shiftMonth(m, -1);
        recapMonth = budget.transactions.some((t) => t.date.slice(0, 7) === m) ? m : B.shiftMonth(thisMonth(), -1);
        goTo('recap');
        break;
      }
      case 'recap-month': recapMonth = btn.dataset.month; renderRecap(); break;
      case 'dismiss-recap': {
        const back = focusAfter(btn, ev, { safe: ['#view-budget .budget-main .toolbar .page-h'] });
        markRecapSeen();
        renderRecapBanner();
        back();
        break;
      }
      case 'see-recap': markRecapSeen(); recapMonth = B.shiftMonth(thisMonth(), -1); goTo('recap'); break;
      case 'apply-hint': {
        const amount = Number(btn.dataset.amount);
        attempt(() => B.setTarget(budget, btn.dataset.id, { type: 'monthly', amount }), `Set ${envName(btn.dataset.id)} to ${money(amount)} a month`);
        break;
      }
    }
  });

  let reconcilingAccount = null;
  let reconcilePrefill = '';
  // The balance shown, the one prefilled and the one compared with the bank are all as of
  // the reconcile date (today unless changed): rows dated after it are not in the bank yet.
  function showReconcileBalance() {
    const f = $('#reconcile-form');
    const day = f.date.value;
    if (!reconcilingAccount || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    const upTo = B.accountBalance(budget, reconcilingAccount, day);
    const later = B.accountBalance(budget, reconcilingAccount) - upTo;
    const when = day === todayISO() ? `today (${fmtDay(day)})` : fmtDay(day);
    $('#reconcile-info').textContent = `As of ${when}, Envelo shows ${money(upTo)} in this account.`
      + (later ? ` Transactions dated after that (${money(later)}) are not counted.` : '');
    // The prefill follows the date, unless a balance was typed in.
    if (f.bank.value === reconcilePrefill) f.bank.value = B.toInput(upTo);
    reconcilePrefill = B.toInput(upTo);
  }
  function openReconcile(id) {
    const acct = budget.accounts.find((a) => a.id === id);
    if (!acct) return;
    reconcilingAccount = id;
    const f = $('#reconcile-form');
    $('#reconcile-title').textContent = `Reconcile ${acct.name}`;
    $('#reconcile-error').hidden = true;
    clearInvalid(f);
    f.date.value = todayISO();
    f.bank.value = '';
    reconcilePrefill = '';
    showReconcileBalance();
    $('#reconcile-dialog').showModal();
  }
  $('#reconcile-form').date.addEventListener('input', showReconcileBalance);
  $('#reconcile-form').date.addEventListener('change', showReconcileBalance);

  $('#reconcile-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    // The figure in the field against Envelo's balance for that date now (reconcileAccount).
    const bank = B.parseMoney(f.bank.value);
    let diff = 0;
    const snapshot = JSON.stringify(budget);
    clearInvalid(f);
    try {
      if (Number.isNaN(bank)) throw new Error('Enter the balance your bank shows.');
      diff = B.reconcileAccount(budget, reconcilingAccount, bank, f.date.value);
    } catch (err) {
      $('#reconcile-error').textContent = err.message;
      $('#reconcile-error').hidden = false;
      markInvalid(Number.isNaN(bank) ? f.bank : null, $('#reconcile-error'));
      return;
    }
    $('#reconcile-dialog').close();
    undoStack.push({ label: 'Reconciled', snapshot });
    attempt(() => {}, OWN_UNDO);
    const acct = budget.accounts.find((a) => a.id === reconcilingAccount);
    Sounds.play('register');
    celebrate(diff === 0
      ? `🎉 ${acct ? acct.name : 'Account'} matches your bank`
      : `🎉 Reconciled. Added an adjustment of ${money(diff)} to match your bank`);
  });

  $('#account-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const bal = f.balance.value.trim() ? B.parseMoney(f.balance.value) : 0;
    const ok = attempt(() => {
      if (Number.isNaN(bal)) throw new Error('Balance must be an amount like 1200.00.');
      B.addAccount(budget, { name: f.acctName.value, balance: bal, date: todayISO(), offBudget: f.offBudget.checked });
    }, `Added the account ${f.acctName.value}`);
    if (ok) f.reset();
  });

  // Assigned amounts are replaced, not appended to: typing after "1.50"
  // would otherwise give "1.500", which reads as one thousand five hundred.
  document.addEventListener('focusin', (ev) => {
    if (ev.target.matches && ev.target.matches('input[data-env]')) ev.target.select();
  });

  document.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.matches('input[data-env]')) {
      const cents = B.parseMoney(t.value);
      if (Number.isNaN(cents)) {
        showError('Assigned amount must be a number like 120.00.');
        assignedError = t.dataset.env;
        render();
        return;
      }
      if (assignedError === t.dataset.env) showError('');
      const before = B.assignedIn(budget, month, t.dataset.env);
      if (cents === before) return;
      // One month view per change: the one from before (already drawn) and the redraw's.
      const prev = viewFor(month);
      const find = (v) => v.groups.flatMap((g) => g.envelopes).find((e) => e.id === t.dataset.env);
      const wasOk = find(prev);
      if (attempt(() => B.setAssigned(budget, month, t.dataset.env, cents), `${envName(t.dataset.env)}: ${money(before)} → ${money(cents)}`)) {
        fundFx(prev, [t.dataset.env]);
        const after = find(viewFor(month));
        if (wasOk && wasOk.available >= 0 && after && after.available < 0) Sounds.play('thud');
      }
    } else if (t.id === 'currency') {
      attempt(() => { budget.currency = t.value; }, `Currency set to ${t.value}`);
    } else if (t.id === 'acct-period') {
      renderAccountPage();
    } else if (t.id === 'report-months') {
      renderReport();
    } else if (t.id === 'density') {
      applyDensity(t.value);
    } else if (t.id === 'theme') {
      applyTheme(t.value);
    } else if (t.id === 'style') {
      applyStyle(t.value);
    } else if (t.id === 'font') {
      applyFont(t.value);
      render();
    } else if (t.id === 'keys-on') {
      applyKeysOn(t.checked);
    } else if (t.id === 'sound-on') {
      Sounds.set({ on: t.checked });
      if (t.checked) Sounds.play('coin');
      renderSettings();
    } else if (t.id === 'sound-volume') {
      Sounds.set({ volume: Number(t.value) / 100 });
      Sounds.play('coin');
    } else if (t.id === 'import-actual-file') {
      importActual(t.files[0]);
      t.value = '';
    } else if (t.id === 'import-file') {
      importBackup(t.files[0]);
      t.value = '';
    } else if (t.id === 'tx-receipt') {
      takeReceipt(t.files[0]);
      t.value = '';
    } else if (t.matches('#search-account, #search-envelope, #search-from, #search-to')) {
      renderSearch();
    }
  });

  // The register redraws once typing pauses; the box keeps its focus and caret (only the rows change).
  let acctSearchTimer = null;
  $('#acct-search').addEventListener('input', () => {
    clearTimeout(acctSearchTimer);
    acctSearchTimer = setTimeout(() => { if (currentView === 'account') renderAccountPage(); }, 150);
  });
  $('#search-q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderSearch, 120); });
  let searchTimer = null;

  // Flush pending changes when the tab is hidden, e.g. before the browser closes it.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') {
      flush();
      return;
    }
    // Coming back to the tab: add anything scheduled that came due (the app
    // may have stayed open past midnight), then pick up other devices' changes.
    if (account && B.applyRecurring(budget, todayISO()) > 0) { scheduleSave(); render(); }
    reloadFromServer();
  });
  window.addEventListener('online', () => { renderSaveStatus(); if (dirty) flush(); });

  // Keyboard shortcuts. Ignored while typing, except Escape (dialogs close by themselves).
  document.addEventListener('keydown', (ev) => {
    if (!account || $('#app').hidden) return;
    const typing = ev.target.closest && ev.target.closest('input, textarea, select, [contenteditable="true"]');
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z' && !typing) {
      ev.preventDefault();
      undo(ev);
      return;
    }
    if (typing || ev.ctrlKey || ev.metaKey || ev.altKey || document.querySelector('dialog[open]')) return;
    if (selectedEnv && sheetMQ.matches) return; // the inspector sheet is modal: no single-key shortcuts behind it
    if (!keysOn || ev.defaultPrevented) return; // turned off in Settings, or a chart took the key
    const views = { 1: 'budget', 2: 'accounts', 3: 'reports', 4: 'goals', 5: 'loans' };
    const k = ev.key;
    // The arrow keys change the month from anywhere but what uses them itself: a table that
    // scrolls with them (fields are left above; a chart takes them first).
    if ((k === 'ArrowLeft' || k === 'ArrowRight') && ev.target.closest && ev.target.closest('[tabindex]:not([tabindex="-1"])')) return;
    if (k === 'n' || k === 'N') { ev.preventDefault(); openTx(); }
    else if (k === 'e' || k === 'E') { ev.preventDefault(); openNewEnvelope(); }
    else if (k === 'm' || k === 'M') { ev.preventDefault(); openMove({}); }
    else if (k === '/') {
      // A new search: from another page, the box and filters of the last one are cleared.
      ev.preventDefault();
      if (currentView !== 'search') resetSearchFilters();
      goTo('search');
    }
    else if (k === 'ArrowLeft') { month = B.shiftMonth(month, -1); render(); }
    else if (k === 'ArrowRight') { month = B.shiftMonth(month, 1); render(); }
    else if (k === 't' || k === 'T') { month = thisMonth(); render(); }
    else if (k === '?') { $('#keys-dialog').showModal(); }
    else if (views[k]) goTo(views[k]);
  });

  // Transaction drawer

  let envTouched = false;
  let splitOn = false;
  let receiptDraft = null; // { blob, url, kind: 'image'|'pdf', name } waiting to be uploaded
  let receiptKeep = null; // { id, type, name } already on the transaction being edited
  let editingRule = null; // id of the scheduled transaction being edited
  // The edited transaction is money in (income, or a refund: money in with an
  // envelope). It shows as Income with an envelope picker whose "None" sends
  // it to Ready to Assign; picking an envelope makes it a refund.
  let editingMoneyIn = false;
  let moneyInNone = false; // "None" is picked
  const NONE_TEXT = 'None: income to Ready to Assign';
  const NONE_OPTION = `<option value="" data-none>${NONE_TEXT}</option>`;
  let txInvoiceTimer = null;
  const LAST_ACCOUNT = 'envelo.lastAccount';

  function openTx({ accountId = null, envelopeId = null } = {}) {
    txOpener = null; // set again by an edit-tx button
    editingTx = null;
    editingRule = null;
    editingNoEnvelope = false;
    editingMoneyIn = false;
    editingDocId = null;
    const f = $('#tx-form');
    f.reset();
    stopSplit();
    clearReceiptDraft();
    receiptKeep = null;
    envTouched = !!envelopeId;
    f.date.value = todayISO();
    renderEnvelopeOptions({ include: envelopeId }); // a hidden envelope (opened from its inspector) stays pickable
    let acct = accountId || (currentView === 'account' ? openAccountId : null);
    if (!acct) { try { acct = localStorage.getItem(LAST_ACCOUNT); } catch { acct = null; } }
    if (acct && budget.accounts.some((a) => a.id === acct)) f.accountId.value = acct;
    if (envelopeId) f.envelopeId.value = envelopeId;
    $('#tx-heading').textContent = 'Add transaction';
    $('#tx-submit').textContent = 'Save transaction';
    $('#tx-delete').hidden = true;
    $('#tx-delete').textContent = 'Delete this transaction';
    $('#tx-repeat-field').hidden = false;
    $('#tx-error').hidden = true;
    clearInvalid(f);
    syncKind();
    syncFutureHint();
    if (!$('#tx-dialog').open) { $('#tx-dialog').showModal(); Sounds.play('whoosh'); }
    // Amount first, unless the user already moved to another field of the form meanwhile.
    const opened = document.activeElement;
    setTimeout(() => {
      const now = document.activeElement;
      if (now !== opened && now !== f.amount && f.contains(now)) return;
      f.amount.focus();
    }, 30);
    syncTxInvoice();
    refreshFinanceIfStale().catch(() => null).then((docs) => { if (docs) syncTxInvoice(); });
  }

  // "Looks like FT 26/284 from ...": an open invoice or bill that fits what is typed.
  function syncTxInvoice() {
    clearTimeout(txInvoiceTimer);
    txInvoiceTimer = null;
    const box = $('#tx-invoice');
    const f = $('#tx-form');
    txSuggestion = null;
    let html = '';
    // Splits, repeats, scheduled transactions and transfers carry no link. A new transaction
    // dated in the future is scheduled, so it drops a link too. Editing a saved transaction,
    // a later date only stops new suggestions: its link stays.
    const scheduled = !editingTx && !!f.date.value && f.date.value > todayISO();
    const blocked = f.kind.value === 'transfer' || splitOn || !!editingRule || !!f.repeat.value || scheduled;
    if (blocked) editingDocId = null;
    if (blocked) {
      html = '';
    } else if (editingDocId) {
      const d = ((financeCache && financeCache.docs) || []).find((x) => x.id === editingDocId);
      html = invoiceHint(d || { number: editingDocId, party: '' }, true);
    } else if (f.date.value <= todayISO()) {
      const c = B.parseMoney(f.amount.value);
      if (!Number.isNaN(c) && c > 0 && f.date.value) {
        txSuggestion = invoiceSuggestion({ date: f.date.value, amount: f.kind.value === 'spend' ? -c : c, payee: f.payee.value, memo: f.note.value }, undefined, txInvoicePool());
        if (txSuggestion) html = invoiceHint(txSuggestion, false);
      }
    }
    // Same hint: leave the buttons alone, or a click that blurs a field would lose its target.
    if (box.dataset.shown !== html) { box.dataset.shown = html; box.innerHTML = html; }
  }
  $('#tx-invoice').addEventListener('click', (ev) => {
    const f = $('#tx-form');
    if (ev.target.closest('.inv-use') && txSuggestion) {
      editingDocId = txSuggestion.id;
      if (partyName(txSuggestion)) f.payee.value = partyName(txSuggestion);
    } else if (ev.target.closest('.inv-undo')) {
      editingDocId = null;
    } else return;
    syncTxInvoice();
  });
  // Typing waits for a pause before matching against every open document;
  // a change (a pick, leaving a field) matches at once.
  $('#tx-form').addEventListener('input', () => {
    clearTimeout(txInvoiceTimer);
    txInvoiceTimer = setTimeout(syncTxInvoice, 150);
  });
  $('#tx-form').addEventListener('change', () => syncTxInvoice());

  document.querySelectorAll('input[name="kind"]').forEach((r) => r.addEventListener('change', () => { if (splitOn) stopSplit(); syncKind(); }));
  $('#tx-account').addEventListener('change', syncKind);
  $('#tx-to').addEventListener('change', syncKind);
  $('#tx-envelope').addEventListener('change', () => { envTouched = true; moneyInNone = $('#tx-envelope').value === ''; });
  function syncKind() {
    const kind = document.querySelector('input[name="kind"]:checked').value;
    const from = $('#tx-account').value;
    const to = $('#tx-to').value;
    // Envelopes apply to spending in on-budget accounts, to money in being
    // edited (an envelope makes it a refund, "None" income), and to transfers
    // that move money out of the budget into an off-budget account.
    const moneyIn = kind === 'income' && editingMoneyIn;
    const needsEnvelope = kind === 'spend' || moneyIn
      ? B.isOnBudget(budget, from)
      : kind === 'transfer' && !!to && B.transferNeedsEnvelope(budget, from, to);
    // The page redrew the envelope list: give "None" back, as it was picked.
    const sel = $('#tx-envelope');
    if (editingMoneyIn && !sel.querySelector('option[data-none]')) {
      sel.insertAdjacentHTML('afterbegin', NONE_OPTION);
      if (moneyInNone) sel.value = '';
    }
    // "None" is a choice only for money in; for spending it is just the empty pick.
    const none = sel.querySelector('option[data-none]');
    if (none) {
      none.textContent = moneyIn ? NONE_TEXT : 'Pick an envelope';
      none.hidden = !moneyIn;
    }
    $('#tx-envelope-field').hidden = !needsEnvelope || splitOn;
    sel.required = needsEnvelope && !splitOn && !editingNoEnvelope && !moneyIn;
    $('#split-toggle').hidden = !(kind === 'spend' && B.isOnBudget(budget, from)) || splitOn;
    $('#split-box').hidden = !splitOn;
    $('#tx-to-field').hidden = kind !== 'transfer';
    $('#tx-account-label').textContent = kind === 'transfer' ? 'From account' : 'Account';
    $('#tx-repeat-field').hidden = !!editingTx || splitOn;
  }

  // Payee memory: a known payee fills in the envelope and account used last time.
  $('#tx-form').payee.addEventListener('change', (ev) => {
    if (editingTx) return;
    const mem = B.payeeMemory(budget, ev.target.value);
    if (!mem) return;
    const f = $('#tx-form');
    if (!envTouched && !splitOn) {
      { const radio = f.querySelector(`input[name="kind"][value="${CSS.escape(String(mem.kind))}"]`); if (radio) radio.checked = true; }
      if (mem.envelopeId) f.envelopeId.value = mem.envelopeId;
    }
    if (mem.accountId && budget.accounts.some((a) => a.id === mem.accountId)) f.accountId.value = mem.accountId;
    syncKind();
  });

  // Splits
  function envelopeOptionsHtml(selected) {
    const pickable = budget.envelopes.filter((e) => !B.isHidden(budget, e) || e.id === selected);
    return `<option value="">Pick an envelope</option>${pickable.map((e) => `<option value="${esc(e.id)}" ${e.id === selected ? 'selected' : ''}>${esc(e.group)} · ${esc(e.name)}</option>`).join('')}`;
  }
  function addSplitRow(envelopeId, amount) {
    const row = document.createElement('div');
    row.className = 'split-row';
    row.innerHTML = `<select aria-label="Envelope">${envelopeOptionsHtml(envelopeId)}</select>
      <input type="text" inputmode="decimal" aria-label="Amount" placeholder="0.00" value="${esc(amount)}">
      <button type="button" class="icon" data-action="remove-split" aria-label="Remove this line">&times;</button>`;
    row.querySelector('input').addEventListener('input', updateSplitLeft);
    $('#split-rows').appendChild(row);
  }
  function startSplit(lines = null) {
    const f = $('#tx-form');
    splitOn = true;
    $('#split-rows').innerHTML = '';
    if (lines) lines.forEach((l) => addSplitRow(l.envelopeId, B.toInput(l.amount)));
    else {
      addSplitRow(f.envelopeId.value, f.amount.value);
      addSplitRow('', '');
    }
    syncKind();
    updateSplitLeft();
    syncTxInvoice();
  }
  function stopSplit() {
    splitOn = false;
    $('#split-rows').innerHTML = '';
    syncKind();
    syncTxInvoice();
  }
  function splitLines() {
    return [...document.querySelectorAll('#split-rows .split-row')].map((r) => ({
      envelopeId: r.querySelector('select').value,
      amount: B.parseMoney(r.querySelector('input').value || '0'),
    }));
  }
  function updateSplitLeft() {
    const total = B.parseMoney($('#tx-form').amount.value || '0');
    const used = splitLines().reduce((s, l) => s + (Number.isNaN(l.amount) ? 0 : l.amount), 0);
    const left = (Number.isNaN(total) ? 0 : total) - used;
    const el = $('#split-left');
    el.textContent = left === 0 ? '✓ Adds up' : left > 0 ? `${money(left)} left` : `${money(-left)} too much`;
    el.classList.toggle('split-left-bad', left !== 0);
  }
  $('#tx-form').amount.addEventListener('input', () => { if (splitOn) updateSplitLeft(); });

  // Attachments: photos are shrunk and turned into WebP on the device (JPEG
  // where the browser cannot make WebP) before upload; PDFs go as they are.
  const PDF_LIMIT = 10 * 1024 * 1024;
  async function takeReceipt(file) {
    if (!file) return;
    const err = $('#tx-error');
    err.hidden = true;
    try {
      let draft;
      if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) {
        if (file.size > PDF_LIMIT) throw new Error('That PDF is over 10 MB. Try a smaller one.');
        draft = { blob: new Blob([file], { type: 'application/pdf' }), kind: 'pdf', name: file.name || 'document.pdf' };
      } else {
        draft = { blob: await shrinkImage(file), kind: 'image', name: null };
      }
      clearReceiptDraft();
      draft.url = URL.createObjectURL(draft.blob);
      receiptDraft = draft;
      showReceiptPreview(draft);
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    }
  }
  const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const UPLOAD_TARGET = 900 * 1024; // stays under the 1 MB some reverse proxies allow
  async function decodeImage(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* try an <img> */ }
    }
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('load')); };
      img.src = url;
    });
  }
  function encode(canvas, type, quality) {
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  }
  async function shrinkImage(file) {
    let img;
    try {
      img = await decodeImage(file);
    } catch {
      // The browser cannot open it. A normal photo can still go up as it is.
      if (PHOTO_TYPES.includes(file.type) && file.size <= 3 * 1024 * 1024) return file;
      if (/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name || '')) {
        throw new Error('This browser cannot open HEIC photos. Take the photo from Envelo, or choose "Most Compatible" in the iPhone camera settings.');
      }
      throw new Error('Could not open that photo. Try a JPEG or PNG.');
    }
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) throw new Error('Could not open that photo. Try a JPEG or PNG.');
    let best = null;
    for (const [max, quality] of [[1600, 0.8], [1280, 0.7], [1024, 0.6]]) {
      const scale = Math.min(1, max / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      let blob = await encode(canvas, 'image/webp', quality);
      if (!blob || blob.type !== 'image/webp') blob = await encode(canvas, 'image/jpeg', quality);
      if (!blob) continue;
      best = blob;
      if (blob.size <= UPLOAD_TARGET) break;
    }
    if (img.close) img.close();
    if (!best) {
      if (PHOTO_TYPES.includes(file.type) && file.size <= 3 * 1024 * 1024) return file;
      throw new Error('Could not process that photo on this device.');
    }
    return best;
  }
  // a: { url, kind, name } or null
  function showReceiptPreview(a) {
    if (!a) { $('#tx-receipt-preview').innerHTML = ''; return; }
    const what = a.kind === 'pdf'
      ? `<a class="pdf-chip" href="${esc(a.url)}" target="_blank" rel="noopener">📄 ${esc(a.name || 'PDF')}</a>`
      : `<img src="${esc(a.url)}" alt="Attached photo">`;
    $('#tx-receipt-preview').innerHTML = `${what}<button type="button" class="link" data-action="remove-receipt-draft">Remove</button>`;
  }
  function clearReceiptDraft() {
    if (receiptDraft) URL.revokeObjectURL(receiptDraft.url);
    receiptDraft = null;
    receiptKeep = null;
    showReceiptPreview(null);
  }
  async function uploadReceipt(blob) {
    let res;
    try {
      res = await fetch('/api/receipts', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': blob.type, 'X-Client-Id': clientId }, body: blob,
      });
    } catch {
      throw new Error('Could not upload the attachment: no connection to the server.');
    }
    const data = await res.json().catch(() => null);
    if (res.ok && data && data.id) return data.id;
    if (data && data.error) throw new Error(data.error);
    // No answer from Envelo itself: something in between refused it.
    if (res.status === 413) {
      throw new Error(`The file (${Math.ceil(blob.size / 1024)} KB) was refused as too large before it reached Envelo. Raise the upload limit on your reverse proxy (for nginx: client_max_body_size 20m;).`);
    }
    throw new Error(`The attachment could not be uploaded (HTTP ${res.status}).`);
  }
  let viewingReceipt = null;
  function openReceipt(id, txId) {
    viewingReceipt = { id, txId };
    $('#receipt-img').src = `/api/receipts/${encodeURIComponent(id)}`;
    $('#receipt-dialog').showModal();
  }
  function deleteReceipt() {
    if (!viewingReceipt || !confirm('Remove this photo? This cannot be undone.')) return;
    const { id, txId } = viewingReceipt;
    api('DELETE', `/api/receipts/${encodeURIComponent(id)}`).catch(() => {});
    $('#receipt-dialog').close();
    attempt(() => {
      for (const t of budget.transactions) {
        if (t.receiptId === id && (!txId || t.id === txId || t.splitId)) { delete t.receiptId; delete t.receiptType; delete t.receiptName; }
      }
    }, OWN_UNDO);
    // The file is gone from the server: no undo step may bring back a link to it.
    undoStack.length = 0;
  }

  function editTransaction(id) {
    const t = budget.transactions.find((x) => x.id === id);
    if (!t) return;
    // For a transfer, always edit from the sending side.
    const main = t.transferId && t.amount > 0
      ? budget.transactions.find((x) => x.transferId === t.transferId && x.amount < 0) || t
      : t;
    openTx();
    editingTx = main.id;
    const f = $('#tx-form');
    const legs = main.splitId ? B.splitLegs(budget, main.id) : [main];
    const kind = B.transactionKind(main);
    // Money out of a budget account without an envelope (a negative starting
    // balance or adjustment) can stay without one.
    editingNoEnvelope = !main.transferId && !main.envelopeId && main.amount < 0;
    // Money in shows as Income: a refund with the envelope it goes back to,
    // income with "None" (Ready to Assign). Either can become the other. A
    // starting balance or reconciliation adjustment is money you already had:
    // it edits without an envelope picker, as before.
    editingMoneyIn = kind === 'refund' || (kind === 'income' && main.payee !== 'Starting balance' && !main.adjustment);
    moneyInNone = !main.envelopeId;
    renderEnvelopeOptions({ include: main.envelopeId, noEnvelope: editingNoEnvelope });
    if (editingMoneyIn) {
      $('#tx-envelope').insertAdjacentHTML('afterbegin', NONE_OPTION);
      if (moneyInNone) f.envelopeId.value = '';
    }
    { const radio = f.querySelector(`input[name="kind"][value="${CSS.escape(kind === 'refund' ? 'income' : String(kind))}"]`); if (radio) radio.checked = true; }
    f.date.value = main.date;
    f.payee.value = main.payee || '';
    f.amount.value = B.toInput(Math.abs(legs.reduce((s, l) => s + l.amount, 0)));
    f.note.value = main.note || '';
    f.accountId.value = main.accountId;
    if (main.envelopeId) f.envelopeId.value = main.envelopeId;
    if (main.toAccountId) f.toAccountId.value = main.toAccountId;
    envTouched = true;
    editingDocId = main.docId || null;
    syncTxInvoice();
    const withFile = legs.find((l) => l.receiptId);
    receiptKeep = withFile ? { id: withFile.receiptId, type: withFile.receiptType || null, name: withFile.receiptName || null } : null;
    showReceiptPreview(receiptKeep ? { url: `/api/receipts/${encodeURIComponent(receiptKeep.id)}`, kind: receiptKeep.type === 'pdf' ? 'pdf' : 'image', name: receiptKeep.name } : null);
    $('#tx-repeat-field').hidden = true;
    if (legs.length > 1) startSplit(legs.map((l) => ({ envelopeId: l.envelopeId, amount: -l.amount })));
    $('#tx-heading').textContent = 'Edit transaction';
    $('#tx-submit').textContent = 'Update transaction';
    $('#tx-delete').hidden = false;
    syncKind();
  }

  $('#tx-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    if (txInvoiceTimer) syncTxInvoice();
    // Money in being edited (Income picked, in a budget account): an envelope
    // makes it a refund, "None" income for Ready to Assign.
    const kind = f.kind.value === 'income' && editingMoneyIn && !$('#tx-envelope-field').hidden && f.envelopeId.value ? 'refund' : f.kind.value;
    const cents = B.parseMoney(f.amount.value);
    const err = $('#tx-error');
    err.hidden = true;
    clearInvalid(f);
    const fail = (msg, field = null) => { err.textContent = msg; err.hidden = false; markInvalid(field, err); };
    if (Number.isNaN(cents) || cents === 0) return fail('Enter an amount like 12.50.', f.amount);
    let lines = null;
    if (splitOn) {
      lines = splitLines().filter((l) => l.envelopeId || l.amount);
      if (lines.some((l) => !l.envelopeId)) return fail('Pick an envelope for every line.');
      if (lines.some((l) => Number.isNaN(l.amount) || l.amount <= 0)) return fail('Every line needs an amount.');
      if (lines.reduce((s, l) => s + l.amount, 0) !== Math.abs(cents)) return fail('The lines must add up to the total.');
    }
    const today = todayISO();
    const future = f.date.value > today;
    const repeat = f.repeat.value;
    // A new transaction with a later date waits under "Coming up" until then.
    const asRule = !!editingRule || (!editingTx && (repeat || future));
    if (asRule && lines) return fail('A split transaction cannot be scheduled. Use today or an earlier date.');
    let att = receiptKeep ? { ...receiptKeep } : null;
    if (receiptDraft) {
      try {
        $('#tx-submit').disabled = true;
        att = { id: await uploadReceipt(receiptDraft.blob), type: receiptDraft.kind === 'pdf' ? 'pdf' : null, name: receiptDraft.name };
      } catch (e) {
        $('#tx-submit').disabled = false;
        return fail(e.message);
      }
      $('#tx-submit').disabled = false;
    }
    const receiptId = att ? att.id : null;
    const putFile = (t) => {
      delete t.receiptId; delete t.receiptType; delete t.receiptName;
      if (!att) return;
      t.receiptId = att.id;
      if (att.type) t.receiptType = att.type;
      if (att.name) t.receiptName = att.name;
    };
    let scheduled = false;
    const fields = {
      kind,
      date: f.date.value,
      payee: f.payee.value,
      note: f.note.value,
      amount: Math.abs(cents),
      envelopeId: $('#tx-envelope-field').hidden ? null : f.envelopeId.value,
      noEnvelope: editingNoEnvelope,
      accountId: f.accountId.value || null,
      toAccountId: kind === 'transfer' ? f.toAccountId.value : null,
    };
    const wasEditing = !!editingTx || !!editingRule;
    const what = `${fields.payee || (kind === 'income' ? 'income' : 'transaction')} ${money(kind === 'spend' ? -fields.amount : fields.amount)}`;
    const label = asRule ? `${wasEditing ? 'Updated' : 'Scheduled'} ${what}` : `${wasEditing ? 'Updated' : 'Added'} ${what}`;
    const ok = attempt(() => {
      let main;
      if (asRule) {
        const freq = repeat ? (repeat === 'biweekly' ? 'weekly' : repeat) : 'once';
        const every = repeat === 'biweekly' ? 2 : 1;
        const rule = { ...fields, freq, every, next: fields.date };
        if (att) Object.assign(rule, { receiptId: att.id, receiptType: att.type, receiptName: att.name });
        if (editingRule) B.updateRecurring(budget, editingRule, rule);
        else B.addRecurring(budget, rule);
        scheduled = B.applyRecurring(budget, today) === 0;
      } else if (editingTx) {
        // Into, within or out of a split, every old line's history (import key,
        // reconciled ticks) is kept, whichever line was opened.
        main = B.updateTransaction(budget, editingTx, lines ? { ...fields, lines } : fields);
      } else if (lines) {
        main = B.addSplit(budget, { ...fields, lines, receiptId });
      } else {
        main = B.addTransaction(budget, fields);
      }
      if (main && !lines) {
        if (editingDocId && kind !== 'transfer') main.docId = editingDocId; else delete main.docId;
      }
      if (main) {
        const legs = lines ? B.splitLegs(budget, main.id) : [main];
        legs.forEach((leg, i) => {
          if (i === 0) putFile(leg);
          else { delete leg.receiptId; delete leg.receiptType; delete leg.receiptName; }
        });
      }
    }, label);
    if (!ok) {
      fail($('#error').textContent);
      showError('');
      return;
    }
    try { if (fields.accountId) localStorage.setItem(LAST_ACCOUNT, fields.accountId); } catch { /* ignore */ }
    receiptDraft = null;
    receiptKeep = null;
    Sounds.play('tick');
    if (scheduled) toast(`Scheduled for ${fmtDay(fields.date)}. It shows under Coming up until then.`);
    if (wasEditing) {
      $('#tx-dialog').close();
    } else {
      // Stay open for the next one, keeping the date and account.
      const keepDate = f.date.value;
      const keepAcct = f.accountId.value;
      openTx({ accountId: keepAcct });
      f.date.value = keepDate;
    }
  });

  $('#env-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const goalText = f.goal.value.trim();
    const goal = goalText ? B.parseMoney(goalText) : null;
    let fields;
    const ok = attempt(() => {
      if (goal !== null && Number.isNaN(goal)) throw new Error('Goal must be an amount like 500.00.');
      fields = readEnvFields(f, 'name', 'group');
      B.addEnvelope(budget, { ...fields, goal });
    }, `Added the envelope ${f.name.value}`);
    if (ok) {
      f.reset();
      $('#env-dialog').close();
    }
  });

  // Move money between envelopes (or from and to Ready to Assign).
  function openMove({ to = '', from = '', cover = false }) {
    const f = $('#move-form');
    f.reset();
    $('#move-error').hidden = true;
    clearInvalid(f);
    const view = B.monthView(budget, month);
    const envs = view.groups.flatMap((g) => g.envelopes).filter((e) => !e.hidden || e.id === to || e.id === from);
    const opt = (e) => `<option value="${esc(e.id)}">${esc(e.name)} (${esc(money(e.available))})</option>`;
    const rta = `<option value="">Ready to Assign (${esc(money(view.readyToAssign))})</option>`;
    f.from.innerHTML = rta + envs.map(opt).join('');
    f.to.innerHTML = rta + envs.map(opt).join('');
    $('#move-title').textContent = cover ? 'Cover overspending' : 'Move money';
    $('#move-info').textContent = '';
    if (cover) {
      const target = envs.find((e) => e.id === to);
      const need = target ? -target.available : 0;
      // Take it from the envelope with the most money, or Ready to Assign.
      const donor = envs.filter((e) => e.id !== to && e.available >= need).sort((x, y) => y.available - x.available)[0];
      f.to.value = to;
      f.from.value = view.readyToAssign >= need ? '' : donor ? donor.id : '';
      f.amount.value = B.toInput(need);
      $('#move-info').textContent = target ? `${target.name} is overspent by ${money(need)}. Pick where the money comes from.` : '';
    } else {
      if (to) f.to.value = to;
      if (from) f.from.value = from;
    }
    $('#move-dialog').showModal();
    setTimeout(() => (cover ? f.from : f.amount).focus(), 30);
  }
  $('#move-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const cents = B.parseMoney(f.amount.value);
    const from = f.from.value || null;
    const to = f.to.value || null;
    const prev = B.monthView(budget, month);
    clearInvalid(f);
    try {
      if (Number.isNaN(cents)) throw new Error('Enter an amount like 25.00.');
      const test = B.fromJSON(JSON.parse(JSON.stringify(budget)), { trusted: true });
      B.moveMoney(test, month, from, to, cents);
    } catch (err) {
      $('#move-error').textContent = err.message;
      $('#move-error').hidden = false;
      if (Number.isNaN(cents) || cents <= 0) markInvalid(f.amount, $('#move-error'));
      return;
    }
    $('#move-dialog').close();
    const label = `Moved ${money(cents)} ${from ? `from ${envName(from)}` : 'from Ready to Assign'} to ${to ? envName(to) : 'Ready to Assign'}`;
    if (attempt(() => B.moveMoney(budget, month, from, to, cents), label) && to) fundFx(prev, [to]);
  });

  let colorGroup = null;
  // A11Y-17: the swatches by name, in the palette's order (styles.css .sw-0 ... .sw-15).
  const COLOUR_NAMES = ['Coral', 'Blue', 'Mint', 'Yellow', 'Pink', 'Lavender', 'Orange', 'Teal',
    'Lime', 'Red', 'Peach', 'Indigo', 'Sage', 'Sand', 'Sky blue', 'Orchid'];
  function openColor(group) {
    colorGroup = group;
    const current = B.groupColor(budget, group);
    $('#color-title').textContent = `Colour of ${group}`;
    $('#color-swatches').innerHTML = Array.from({ length: B.GROUP_COLORS }, (_, i) =>
      `<button type="button" class="sw-${i}${i === current ? ' on' : ''}" data-action="set-color" data-color="${i}" aria-label="${esc(COLOUR_NAMES[i] || `Colour ${i + 1}`)}" aria-pressed="${i === current}"></button>`).join('');
    $('#color-dialog').showModal();
  }

  // Live updates. The server announces every save; this tab then loads the
  // new version, unless it has unsaved changes of its own (its save will be
  // refused and it reloads then) or someone is typing or has a dialog open
  // (it waits until they finish).

  let events = null;
  let reloadTimer = null;
  function busy() {
    const a = document.activeElement;
    if (a && a.closest('#app') && a.matches('input, select, textarea')) return true;
    return !!document.querySelector('dialog[open]');
  }
  async function reloadFromServer() {
    clearTimeout(reloadTimer);
    if (!account || dirty || inFlight || saveTimer) return;
    if (busy()) {
      reloadTimer = setTimeout(reloadFromServer, 1500);
      return;
    }
    try {
      const res = await api('GET', '/api/budget');
      if ((res.revision || 0) !== revision && !dirty && !inFlight) {
        budget = res.budget ? B.fromJSON(res.budget, { trusted: true }) : B.create();
        revision = res.revision || 0;
        // Undo would bring back this device's older copy over the new one.
        undoStack.length = 0;
        if (B.ensureGroupColors(budget)) scheduleSave();
        render();
        setSync(`Updated from another device at ${new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`);
      }
    } catch {
      // Offline or signed out: keep what is on screen.
    }
  }
  function startLive() {
    if (events || !window.EventSource) return;
    events = new EventSource('/api/events');
    events.addEventListener('budget', (ev) => {
      let d = {};
      try { d = JSON.parse(ev.data); } catch { /* ignore */ }
      if (d.clientId === clientId || d.revision === revision) return;
      reloadFromServer();
    });
    events.addEventListener('shared', () => sharesSoon());
    // Reconnecting after the server restarts can miss an update.
    events.addEventListener('open', () => { if (account) reloadFromServer(); });
  }
  let sharesTimer = null;
  function sharesSoon() {
    clearTimeout(sharesTimer);
    sharesTimer = setTimeout(() => (busy() ? sharesSoon() : loadShares()), busy() ? 1500 : 0);
  }
  function stopLive() {
    if (events) events.close();
    events = null;
  }

  // Sharing

  let shares = { outgoing: [], incoming: [] };
  const sharedData = {}; // share id -> { share, budget, revision }
  const sharedBusy = new Set(); // share ids with an add on its way to the server

  async function loadShares() {
    if (!account) return;
    const who = account.email;
    const before = JSON.stringify(shares);
    let got;
    try {
      got = await api('GET', '/api/shares');
    } catch {
      return;
    }
    if (!account || account.email !== who) return; // signed out (or someone else signed in) while this was on its way
    shares = got;
    // Nothing shared, before or now (most budgets): nothing to redraw (the first load drew once).
    const same = !shares.incoming.length && JSON.stringify(shares) === before;
    await Promise.all(shares.incoming.map(async (sh) => {
      try {
        const res = await api('GET', `/api/shared/${esc(sh.id)}`);
        sharedData[sh.id] = { ...res, budget: B.fromJSON(res.budget) };
      } catch {
        delete sharedData[sh.id];
      }
    }));
    for (const id of Object.keys(sharedData)) if (!shares.incoming.some((sh) => sh.id === id)) delete sharedData[id];
    document.querySelectorAll('.nav-shared').forEach((el) => { el.hidden = !shares.incoming.length; });
    rememberNav('shared', shares.incoming.length > 0, who);
    if (currentView === 'shared' && !shares.incoming.length) currentView = 'budget';
    else if (same) return;
    render();
  }

  const sharedEnvelopeIds = () => new Set(shares.outgoing.flatMap((sh) => sh.envelopeIds));

  function renderShareList() {
    const names = Object.fromEntries(budget.envelopes.map((e) => [e.id, e.name]));
    $('#share-list').innerHTML = shares.outgoing.map((sh) => {
      const envs = sh.envelopeIds.map((id) => names[id]).filter(Boolean);
      // Waiting for its member to register or sign in through the invite link.
      const waiting = sh.pending ? `<div class="tx-meta">${sh.invite && sh.invite.status === 'waiting'
        ? `Waiting for them to open the invite link${sh.invite.expiresAt ? ` (works until ${esc(inviteUntil(sh.invite.expiresAt))})` : ''}`
        : 'The invite link expired: send them a new one'}
        <button type="button" class="icon-text" data-action="new-invite-link" data-email="${esc(sh.member)}">New link</button></div>${sh.accountMade
        ? `<div class="tx-meta share-claimed"><strong>An account for this email was made without your link.</strong> If it is theirs, they see the envelopes once they open your link while signed in.
          If you are not sure it is theirs, don't stop and share again (a new share goes to that account at once): ask whoever runs this Envelo.</div>` : ''}` : '';
      return `<li>
        <div class="tx-meta">${sh.role === 'edit' ? 'Can add spending and money' : 'Can see'} · ${envs.length} envelope${envs.length === 1 ? '' : 's'}</div>
        <div><button type="button" class="env-link" data-action="edit-share" data-id="${esc(sh.id)}">${esc(sh.member)}</button></div>
        <div class="tx-meta share-envs">${esc(envs.join(', '))}</div>
        ${waiting}
      </li>`;
    }).join('');
  }

  let editingShare = null;
  function openShare(id) {
    const sh = id && shares.outgoing.find((x) => x.id === id);
    editingShare = sh ? sh.id : null;
    const f = $('#share-form');
    f.reset();
    $('#share-error').hidden = true;
    $('#share-title').textContent = sh ? `Shared with ${sh.member}` : 'Share envelopes';
    f.member.value = sh ? sh.member : '';
    f.member.readOnly = !!sh;
    f.role.value = sh ? sh.role : 'view';
    $('#share-stop').hidden = !sh;
    const picked = new Set(sh ? sh.envelopeIds : []);
    const groups = new Map();
    for (const e of budget.envelopes) {
      if (B.isHidden(budget, e) && !picked.has(e.id)) continue;
      if (!groups.has(e.group)) groups.set(e.group, []);
      groups.get(e.group).push(e);
    }
    $('#share-picks').innerHTML = `<legend>Envelopes</legend>${[...groups].map(([group, envs]) => `<div class="pick-group">
      <label class="check pick-group-head"><input type="checkbox" data-pick-group="${esc(group)}" ${envs.every((e) => picked.has(e.id)) ? 'checked' : ''}>
        <span>${esc(group)}</span></label>
      ${envs.map((e) => `<label class="check"><input type="checkbox" name="pick" value="${esc(e.id)}" data-group="${esc(group)}" ${picked.has(e.id) ? 'checked' : ''}><span>${esc(e.name)}</span></label>`).join('')}
    </div>`).join('') || '<p class="hint">Add envelopes first.</p>'}`;
    $('#share-dialog').showModal();
  }

  $('#share-picks').addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.dataset.pickGroup !== undefined) {
      $('#share-picks').querySelectorAll('input[name=pick]').forEach((i) => {
        if (i.dataset.group === t.dataset.pickGroup) i.checked = t.checked;
      });
    } else if (t.name === 'pick') {
      const all = [...$('#share-picks').querySelectorAll('input[name=pick]')].filter((i) => i.dataset.group === t.dataset.group);
      const head = [...$('#share-picks').querySelectorAll('[data-pick-group]')].find((i) => i.dataset.pickGroup === t.dataset.group);
      if (head) head.checked = all.every((i) => i.checked);
    }
  });

  let shareBusy = false;
  $('#share-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (shareBusy) return; // a double click would make a second link, and the first would stop working
    shareBusy = true;
    const f = ev.target;
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    const envelopeIds = [...f.querySelectorAll('input[name=pick]:checked')].map((i) => i.value);
    try {
      await flush(); // the server checks the envelopes against the saved budget
      const res = await api('POST', '/api/shares', { member: f.member.value, role: f.role.value, envelopeIds });
      $('#share-dialog').close();
      const what = `${envelopeIds.length} envelope${envelopeIds.length === 1 ? '' : 's'}`;
      // No account yet for that email: the share waits for them to use the link.
      if (res.invite) showInviteLink(res.share.member, res.invite, true);
      else toast(`Shared ${what} with ${res.share.member}.${res.share.pending ? ' They see them once they open your invite link.' : ''}`);
      await loadShares();
      renderInvites();
    } catch (err) {
      $('#share-error').textContent = err.message;
      $('#share-error').hidden = false;
    } finally {
      shareBusy = false;
      btn.disabled = false;
    }
  });

  function renderShared() {
    const me = account ? account.email : '';
    $('#shared-list').innerHTML = shares.incoming.map((sh) => {
      const data = sharedData[sh.id];
      if (!data) return `<section class="card"><p class="empty">Could not load what ${esc(sh.owner)} shared.</p></section>`;
      const b = data.budget;
      const view = B.monthView(b, month);
      const fmt = (c) => B.formatMoney(c, b.currency);
      const rows = view.groups.flatMap((g) => g.envelopes.map((e) => `<tr>
        <td class="env-cell"><div class="env-name">${esc(e.name)}</div><div class="goal">${esc(g.name)}</div></td>
        <td class="num" data-label="Assigned">${esc(fmt(e.assigned))}</td>
        <td class="num" data-label="In / out">${esc(fmt(e.activity))}</td>
        <td class="num" data-label="Available"><span class="chip ${e.available < 0 ? "neg" : e.available === 0 ? "zero" : "ok"}">${esc(fmt(e.available))}</span></td>
      </tr>`)).join('');
      const txs = b.transactions.filter((t) => t.date.slice(0, 7) === month).sort((x, y) => (x.date < y.date ? 1 : -1));
      const envName = Object.fromEntries(b.envelopes.map((e) => [e.id, e.name]));
      const canEdit = sh.role === 'edit';
      return `<section class="card shared-card" data-share="${esc(sh.id)}">
        <div class="card-head">
          <h2>From ${esc(sh.owner)}</h2>
          <span class="hint">${canEdit ? 'You can add spending and money' : 'You can see these envelopes'}</span>
        </div>
        <div class="table-wrap"><table class="shared-table">
          <thead><tr><th>Envelope</th><th class="num">Assigned</th><th class="num">In / out</th><th class="num">Available</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="4" class="empty">Nothing shared right now.</td></tr>'}</tbody>
        </table></div>
        ${canEdit && b.envelopes.length ? `<form class="shared-form" data-share="${esc(sh.id)}" autocomplete="off">
          <div class="segmented two" role="radiogroup" aria-label="What to add">
            <label><input type="radio" name="mode" value="spend" checked><span>Add spending</span></label>
            <label><input type="radio" name="mode" value="money"><span>Add money</span></label>
          </div>
          <p class="hint mode-hint">Spending you paid from ${esc(sh.owner)}'s account.</p>
          <div class="shared-grid">
            <label>Amount <input type="text" name="amount" inputmode="decimal" required placeholder="0.00"></label>
            <label>Envelope <select name="envelopeId">${b.envelopes.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('')}</select></label>
            <label><span class="acct-label">Paid from</span> <select name="accountId">${b.accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select></label>
            <label>Date <input type="date" name="date" required value="${todayISO()}"></label>
            <label class="payee-field">Payee <input type="text" name="payee" maxlength="80" placeholder="Where it went"></label>
            <label>Note <input type="text" name="note" maxlength="140" placeholder="Optional"></label>
          </div>
          <button type="submit" class="btn primary"${sharedBusy.has(sh.id) ? ' disabled' : ''}>Add spending</button>
          <p class="auth-message" hidden></p>
        </form>` : ''}
        <h3 class="sub-h">This month</h3>
        <ul class="tx-list">${txs.length ? txs.map((t) => `<li>
          <div><strong>${esc(t.payee || (t.amount > 0 ? 'Money added' : 'Spending'))}</strong></div>
          <div class="tx-meta">${esc(fmtDay(t.date))} · ${esc(envName[t.envelopeId] || '')}${t.createdBy && t.createdBy !== me ? ` · by ${esc(t.createdBy)}` : ' · by you'}${t.note ? ` · ${esc(t.note)}` : ''}</div>
          <div class="tx-amt ${t.amount > 0 ? 'in' : ''}">${t.amount > 0 ? '+' : ''}${esc(fmt(t.amount))}</div>
          ${canEdit && t.createdBy === me ? `<button type="button" class="icon tx-del" data-action="delete-shared-tx" data-share="${esc(sh.id)}" data-id="${esc(t.id)}" aria-label="Delete">&times;</button>` : ''}
        </li>`).join('') : '<li class="tx-meta">Nothing added or spent this month.</li>'}</ul>
        <button type="button" class="icon-text" data-action="leave-share" data-id="${esc(sh.id)}">Leave this share</button>
      </section>`;
    }).join('') || '<section class="card"><p class="empty">Nobody has shared envelopes with you.</p></section>';
  }

  // Switching a shared form between adding spending and adding money.
  document.addEventListener('change', (ev) => {
    const t = ev.target;
    if (!t.matches('.shared-form input[name=mode]')) return;
    const f = t.closest('form');
    const adding = f.mode.value === 'money';
    const sh = shares.incoming.find((x) => x.id === f.dataset.share);
    f.querySelector('.acct-label').textContent = adding ? 'Put into' : 'Paid from';
    f.querySelector('.payee-field').hidden = adding;
    f.querySelector('button[type=submit]').textContent = adding ? 'Add money' : 'Add spending';
    f.querySelector('.mode-hint').textContent = adding
      ? `Money you put into ${sh ? sh.owner : 'their'}'s account for this envelope, like a transfer to a joint account. It goes straight into the envelope.`
      : `Spending you paid from ${sh ? sh.owner : 'their'}'s account.`;
  });

  document.addEventListener('submit', async (ev) => {
    const f = ev.target;
    if (!f.matches('.shared-form')) return;
    ev.preventDefault();
    // One add at a time per share: a double click must not add it twice.
    const id = f.dataset.share;
    if (sharedBusy.has(id)) return;
    const err = f.querySelector('.auth-message');
    const cents = B.parseMoney(f.amount.value);
    if (Number.isNaN(cents) || cents <= 0) {
      err.textContent = 'Enter an amount like 12.50.';
      err.hidden = false;
      return;
    }
    const adding = f.mode.value === 'money';
    sharedBusy.add(id);
    f.querySelector('button[type=submit]').disabled = true;
    try {
      const res = await api('POST', `/api/shared/${f.dataset.share}/${adding ? 'money' : 'transactions'}`, {
        date: f.date.value, payee: adding ? undefined : f.payee.value, amount: cents, envelopeId: f.envelopeId.value,
        accountId: f.accountId.value, note: f.note.value,
      });
      sharedData[f.dataset.share] = { ...res, budget: B.fromJSON(res.budget) };
      render();
      const env = res.budget.envelopes.find((e) => e.id === f.envelopeId.value);
      toast(adding ? `Added ${B.formatMoney(cents, res.budget.currency)} to ${env ? env.name : 'the envelope'}` : `Added spending of ${B.formatMoney(cents, res.budget.currency)}`);
      Sounds.play(adding ? 'coin' : 'tick');
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    } finally {
      sharedBusy.delete(id);
      // The form may have been drawn again meanwhile: whichever is on the page now.
      document.querySelectorAll('.shared-form').forEach((x) => { if (x.dataset.share === id) x.querySelector('button[type=submit]').disabled = false; });
    }
  });

  // Finance documents come from the company server, only when the CRM
  // connection is set up. One shared cache for invoice matching and the
  // Company page: documents are kept 5 minutes; "not configured" is kept a
  // minute, so setting it up shows soon. loadFinanceDocs({ force, status })
  // resolves to the documents (those whose id can be saved on a transaction), to
  // null when no CRM is connected, and rejects when a request fails. `status` is a
  // GET /api/crm answer the caller has just had (the Company page): it is not
  // asked for again. A failure is kept a minute as "nothing" for the callers that
  // pass no status (invoice suggestions); the Company page always asks again.
  const FINANCE_TTL = 5 * 60 * 1000; // loaded documents are refetched after this
  const FINANCE_OFF_TTL = 60 * 1000; // "not configured" is asked again after this
  let financeCache = null; // { at, docs: array | null, failed?: true }
  let financeLoading = null;
  let financeGen = 0; // bumped on sign-out and invalidation: a late answer must not fill the cache
  let txPool = null; // the transaction form's pool and matcher (txInvoicePool below)
  // Forget what was loaded (after the CRM settings change, a sync, or signing out).
  function invalidateFinance() {
    financeGen++;
    financeCache = null;
    financeLoading = null;
    txPool = null;
  }
  // Documents whose id could not be saved on a transaction are never offered.
  const usableDoc = (d) => d && typeof d.id === 'string' && B.DOC_ID_RE.test(d.id);
  function loadFinanceDocs({ force = false, status } = {}) {
    if (!F) return Promise.resolve(null);
    if (force) invalidateFinance();
    // The Company page (it passes the status it has) does not take a remembered failure, nor a
    // remembered "not configured" once it knows the CRM is connected.
    if (financeCache && !financeCache.docs && status !== undefined && (financeCache.failed || (status && status.configured))) invalidateFinance();
    if (financeCache) {
      const age = Date.now() - financeCache.at;
      if (age < (financeCache.docs ? FINANCE_TTL : FINANCE_OFF_TTL)) return Promise.resolve(financeCache.docs);
    }
    if (!financeLoading) {
      const gen = financeGen;
      const job = (async () => {
        let st = status;
        let docs = null;
        try {
          if (st === undefined) {
            try {
              st = await api('GET', '/api/crm');
            } catch (err) {
              if (err.status !== 404) throw err;
              st = null; // a server without the CRM connection
            }
          }
          if (st && st.configured) {
            const r = await api('GET', '/api/finance');
            docs = Array.isArray(r && r.documents) ? r.documents.filter(usableDoc) : [];
          }
        } catch (err) {
          // Remembered for a minute as "nothing to offer"; this caller still gets the error.
          if (gen === financeGen) financeCache = { at: Date.now(), docs: null, failed: true };
          throw err;
        }
        if (gen !== financeGen) return account ? loadFinanceDocs() : null; // invalidated meanwhile: ask again
        financeCache = { at: Date.now(), docs };
        return docs;
      })();
      financeLoading = job;
      job.then(() => {}, () => {}).then(() => { if (financeLoading === job) financeLoading = null; });
    }
    return financeLoading;
  }
  // Opening a dialog refreshes documents that have gone stale; it never refetches fresh ones.
  function refreshFinanceIfStale() {
    if (financeCache && Date.now() - financeCache.at >= (financeCache.docs ? FINANCE_TTL : FINANCE_OFF_TTL)) invalidateFinance();
    return loadFinanceDocs();
  }
  const partyName = (m) => String((m && (typeof m.party === 'string' ? m.party : m.party && m.party.name)) || '').trim().slice(0, 80);
  // What suggestions come from, worked out once per pass (an import can have hundreds of rows and
  // a CRM thousands of documents): the open or part-paid documents, less those linked to a
  // transaction or picked in this import (`taken`). Matching also reads every party's NIF from the
  // documents it gets, to rule out a row that names another party, so one document for each other
  // known NIF comes along; paid, linked and taken ones are never suggested.
  function invoicePool(taken = new Set()) {
    if (!F || !financeCache || !financeCache.docs) return null;
    const skip = new Set(taken);
    for (const t of budget.transactions) if (t.docId) skip.add(t.docId);
    const nifOf = (d) => String((d.party && d.party.nif) || '').replace(/\D/g, '');
    const docs = [];
    const rest = [];
    const nifs = new Set();
    for (const d of financeCache.docs) {
      if (!usableDoc(d) || d.status === 'void') continue;
      if ((d.status === 'open' || d.status === 'partial') && !skip.has(d.id)) {
        docs.push(d);
        nifs.add(nifOf(d));
      } else {
        rest.push(d);
      }
    }
    for (const d of rest) {
      const nif = nifOf(d);
      if (nif.length >= 5 && !nifs.has(nif)) { nifs.add(nif); docs.push(d); }
    }
    return { docs, skip };
  }
  // The best open document for a bank row or a hand-made transaction, or null.
  function invoiceSuggestion(tx, taken = new Set(), pool = invoicePool(taken)) {
    if (!pool) return null;
    // A pool that keeps its matcher (a bank import's) matches without indexing the documents again.
    const found = pool.matcher ? pool.matcher(tx, { linkedDocIds: pool.skip }) : F.matchInvoice(tx, pool.docs, { linkedDocIds: pool.skip, today: todayISO() });
    const best = Array.isArray(found) ? found[0] : found;
    return best && usableDoc(best) ? best : null;
  }
  // The transaction form matches on every typing pause, so it keeps one pool and its matcher (with
  // open credit notes, slow to build for a large CRM) until the documents, the budget (links are
  // on its transactions: every change goes through scheduleSave) or the day change. invalidateFinance
  // drops it with the rest of the documents.
  function txInvoicePool() {
    if (!F || !financeCache || !financeCache.docs) return null;
    const today = todayISO();
    const p = txPool;
    if (p && p.from === financeCache.docs && p.budget === budget && p.changeCount === changeCount && p.today === today) return p.pool;
    const pool = invoicePool();
    pool.matcher = F.invoiceMatcher(pool.docs, { today });
    txPool = { from: financeCache.docs, budget, changeCount, today, pool };
    return pool;
  }
  function invoiceHint(m, linked) {
    const what = `${esc(m.number || 'an invoice')}${partyName(m) ? ` from ${esc(partyName(m))}` : ''}`;
    return linked
      ? `<div class="inv-suggest linked"><span class="inv-text">Linked to ${what}</span><button type="button" class="inv-undo">Unlink</button></div>`
      : `<div class="inv-suggest"><span class="inv-text">Looks like ${what} \u2014 use as payee</span><button type="button" class="inv-use">Accept</button></div>`;
  }
  // A bank import matches its rows against one pool, built once per import (again only if the
  // documents or the budget change). Documents picked in this import stay in it, so every row is
  // checked against the same NIFs, and are left out when matching instead (see fillInvoiceSlots).
  function csvInvoicePool() {
    if (!F || !csv || !financeCache || !financeCache.docs) return null;
    const c = csv.pool;
    if (c && c.from === financeCache.docs && c.budget === budget && c.txCount === budget.transactions.length) return c;
    const { docs, skip } = invoicePool();
    // The documents are indexed once per pool (F.invoiceMatcher); each row then passes the
    // documents linked or taken at that moment.
    csv.pool = { from: financeCache.docs, budget, txCount: budget.transactions.length, docs, skip, byId: new Map(docs.map((d) => [d.id, d])), matcher: F.invoiceMatcher(docs, { today: todayISO() }) };
    return csv.pool;
  }
  const csvMatchTx = (row) => ({ date: row.date, amount: row.amount, payee: row.bankPayee || row.payee, memo: row.note });
  const csvPoolDocs = (id) => { const p = csvInvoicePool(); const d = p && p.byId.get(id); return d ? [d] : []; };

  // Bank file import

  const C = BankCsv;
  let csv = null; // { accountId, layout, text }
  const ROLES = [['date', 'Date'], ['payee', 'Payee / description'], ['amount', 'Amount'], ['debit', 'Money out'], ['credit', 'Money in'], ['note', 'Note']];

  function openBankImport(accountId) {
    refreshFinanceIfStale().catch(() => null);
    csv = { accountId: accountId || (budget.accounts[0] || {}).id || '', layout: null, text: '' };
    renderCsv();
    if (!$('#csv-dialog').open) $('#csv-dialog').showModal();
  }

  function csvSteps(n) {
    return `<div class="csv-steps">${['Choose the file', 'Check the columns', 'Import'].map((t, i) => `<span class="${i === n ? 'on' : ''}">${i + 1}. ${t}</span>`).join('')}</div>`;
  }

  let csvFillGen = 0; // the preview drawn last: its lists are the ones filled while idle
  function renderCsv() {
    const body = $('#csv-body');
    if (!budget.accounts.length) {
      body.innerHTML = `<h2>Import a bank file</h2><p>Add the account first, on the Accounts page, then import its file.</p>
        <div class="row"><button type="button" class="btn" data-action="close-dialog">Close</button></div>`;
      return;
    }
    if (!csv.layout) {
      body.innerHTML = `<h2>Import a bank file</h2>${csvSteps(0)}
        <label>Into account <select id="csv-account">${budget.accounts.map((a) => `<option value="${esc(a.id)}" ${a.id === csv.accountId ? 'selected' : ''}>${esc(a.name)}${a.csvLayout ? ' · layout remembered' : ''}</option>`).join('')}</select></label>
        <label class="btn file-btn">Choose a CSV file<input type="file" id="csv-file" accept=".csv,.txt,text/csv" hidden></label>
        <p class="hint">Download a CSV of the account from your bank's website or app. Revolut: Statement → Excel/CSV. N26: Downloads → CSV.
          Any bank works: Envelo works out the columns the first time and remembers them for this account.</p>
        <p class="auth-message" id="csv-err" hidden></p>
        <div class="row"><button type="button" class="btn" data-action="close-dialog">Cancel</button></div>`;
      $('#csv-account').addEventListener('change', (ev) => { csv.accountId = ev.target.value; });
      $('#csv-file').addEventListener('change', (ev) => readCsvFile(ev.target.files[0]));
      return;
    }
    const acct = budget.accounts.find((a) => a.id === csv.accountId);
    const onBudget = acct && !acct.offBudget;
    const L = csv.layout;
    const { transactions, errors } = C.toTransactions(L);
    const marked = C.markDuplicates(transactions, budget.transactions.filter((t) => t.accountId === csv.accountId));
    csv.rows = marked;
    // Envelope picks made by hand survive changing a column or the date format.
    if (!csv.picks) csv.picks = new Map();
    if (!csv.docPicks) csv.docPicks = new Map();
    const pickKey = (t) => `${C.dupKey(t)}|${t.occurrence || 0}`;
    { const n = new Map(); for (const t of marked) { const k = C.dupKey(t); t.occurrence = n.get(k) || 0; n.set(k, t.occurrence + 1); } }
    // pickId is the bank's own row (its payee before rules or an accepted invoice rename it): every
    // reader and writer of csv.picks and csv.docPicks uses it.
    for (const t of marked) t.pickId = pickKey(t);
    for (const t of marked) if (csv.picks.has(t.pickId)) t.envelopeId = csv.picks.get(t.pickId);
    const fresh = marked.filter((t) => !t.duplicate);
    // Rows that mirror a transaction in another account are a transfer.
    if (onBudget) {
      const rows = fresh.map((t) => ({ ...t, accountId: csv.accountId, row: t }));
      const others = budget.transactions.filter((t) => t.accountId !== csv.accountId && !t.transferId && !t.splitId
        && t.payee !== 'Starting balance' && t.payee !== 'Reconciliation adjustment' && B.isOnBudget(budget, t.accountId));
      const pairs = [
        ...B.matchTransfers(budget, rows.filter((r) => r.amount > 0), others.filter((t) => t.amount < 0)).map((p) => [p.inT, p.outT]),
        ...B.matchTransfers(budget, others.filter((t) => t.amount > 0), rows.filter((r) => r.amount < 0)).map((p) => [p.outT, p.inT]),
      ];
      for (const [r, other] of pairs) {
        r.row.matchId = other.id;
        if (r.row.envelopeId === undefined) r.row.envelopeId = '__transfer';
      }
    }
    const acctName = (id) => (budget.accounts.find((a) => a.id === id) || {}).name || 'another account';
    // Payee memory, once per name: the transactions are grouped by name once (case and spaces
    // ignored, so each group holds every one B.payeeMemory could pick), and it reads only that group.
    const looseName = (p) => String(p || '').toLowerCase().replace(/\s+/g, '');
    const memory = new Map();
    let byName = null;
    const payeeMemo = (payee) => {
      if (memory.has(payee)) return memory.get(payee);
      if (!byName) {
        byName = new Map();
        for (const x of budget.transactions) {
          const k = looseName(x.payee);
          const list = byName.get(k);
          if (list) list.push(x); else byName.set(k, [x]);
        }
      }
      const mem = B.payeeMemory({ ...budget, transactions: byName.get(looseName(payee)) || [] }, payee);
      memory.set(payee, mem);
      return mem;
    };
    // Payee rules: tidy names and pick envelopes. The bank's own text stays
    // on the row for recognising it next time.
    for (const t of fresh) {
      t.bankPayee = t.bankPayee || t.payee;
      const r = B.applyPayeeRule(budget, t.bankPayee);
      t.payee = r.payee;
      t.rulePayee = r.payee;
      const linkedDoc = csv.docPicks.get(t.pickId);
      if (linkedDoc) { if (linkedDoc.payee) t.payee = linkedDoc.payee; t.docId = linkedDoc.id; }
      if (onBudget && r.envelopeId && t.amount < 0 && t.envelopeId === undefined) t.envelopeId = r.envelopeId;
      // Payee memory for every row, not only the ones shown.
      if (onBudget && t.envelopeId === undefined) {
        const mem = payeeMemo(t.payee);
        if (mem && mem.envelopeId && (t.amount < 0) === (mem.kind === 'spend')) t.envelopeId = mem.envelopeId;
      }
    }
    const colOptions = (role) => `<option value="-1">—</option>${L.header.map((h, i) => `<option value="${i}" ${L.columns[role] === i ? 'selected' : ''}>${esc(h || `Column ${i + 1}`)}</option>`).join('')}`;
    const how = L.preset ? `Recognised a <b>${esc(L.presetName)}</b> export.`
      : acct && acct.csvLayout && acct.csvLayout.signature === L.signature ? 'Using the layout from last time.'
      : 'Worked out the layout. Check the columns below.';
    // The envelope list is the same on every row: built once, with the row's pick marked in its copy.
    const envList = budget.envelopes.filter((e) => !B.isHidden(budget, e)).map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('');
    const envById = new Map(budget.envelopes.map((e) => [e.id, e]));
    // `lean`: only the row's own pick among the envelopes. Every row's full list up front was most of
    // the preview's time on a long file (1,000 rows times every envelope); a row's list is filled in
    // when its select is first used.
    const envOpts = (t, lean = false) => {
      const pick = t.envelopeId !== undefined ? t.envelopeId : '';
      t.envelopeId = pick;
      const first = t.amount > 0 ? 'Income → Ready to Assign' : 'To categorise';
      const other = t.matchId && budget.transactions.find((x) => x.id === t.matchId);
      const transfer = other ? `<option value="__transfer" ${pick === '__transfer' ? 'selected' : ''}>↔ Transfer ${t.amount > 0 ? 'from' : 'to'} ${esc(acctName(other.accountId))}</option>` : '';
      const mark = `<option value="${esc(pick)}">`;
      const list = lean ? (pick && envById.has(pick) && !pick.startsWith('__') ? `<option value="${esc(pick)}" selected>${esc(envById.get(pick).name)}</option>` : '')
        : !pick || pick.startsWith('__') ? envList
        : envList.includes(mark) ? envList.replace(mark, () => `<option value="${esc(pick)}" selected>`)
        // A hidden envelope is listed only on the row that already uses it.
        : budget.envelopes.filter((e) => !B.isHidden(budget, e) || e.id === pick).map((e) => `<option value="${esc(e.id)}" ${e.id === pick ? 'selected' : ''}>${esc(e.name)}</option>`).join('');
      return `${transfer}<option value="" ${pick === '' ? 'selected' : ''}>${first}</option>
        <option value="__skip" ${pick === '__skip' ? 'selected' : ''}>Don't import</option>
        ${list}`;
    };
    const shown = marked.slice(0, 1000);
    // The first row's list is complete from the start: it sets the column's width, so filling in
    // another row's list later never moves the table.
    const fullAt = shown.findIndex((t) => !t.duplicate);
    $('#csv-body').innerHTML = `<h2>Import into ${esc(acct ? acct.name : '')}</h2>${csvSteps(1)}
      <p>${how} ${fresh.length} new transaction${fresh.length === 1 ? '' : 's'}${marked.length - fresh.length ? `, ${marked.length - fresh.length} already in Envelo (skipped)` : ''}${errors.length ? `, ${errors.length} row${errors.length === 1 ? '' : 's'} could not be read` : ''}.</p>
      <div class="csv-map">
        ${ROLES.map(([role, label]) => `<label>${label}<select data-csv-role="${role}">${colOptions(role)}</select></label>`).join('')}
        <label>Date format<select id="csv-datefmt">${C.DATE_FORMATS.map((f) => `<option ${f === L.dateFormat ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
        <label>Decimals<select id="csv-decimal"><option value="," ${L.decimal === ',' ? 'selected' : ''}>12,50</option><option value="." ${L.decimal === '.' ? 'selected' : ''}>12.50</option></select></label>
      </div>
      <p class="hint">Use Amount when the file has one column with minus signs, or Money out and Money in when it has two.${onBudget ? ' Envelopes come from what you used for the same payee before; anything new goes to "To categorise".' : ''}</p>
      <div class="table-wrap" style="max-height:46vh;overflow:auto"><table class="csv-preview">
        <thead><tr><th>Date</th><th>Payee</th><th class="num">Amount</th>${onBudget ? '<th>Envelope</th>' : ''}</tr></thead>
        <tbody>${shown.map((t, i) => `<tr class="${t.duplicate ? 'dup' : ''}" title="${t.duplicate ? 'Already in Envelo' : ''}">
          <td>${esc(t.date)}</td><td>${esc(t.payee)}${t.duplicate ? '' : `<div class="inv-slot" data-inv="${i}"></div>`}</td><td class="num">${esc(money(t.amount))}</td>
          ${onBudget ? `<td>${t.duplicate ? '' : `<select data-csv-env="${i}"${i === fullAt ? '' : ' data-lazy="1"'}>${envOpts(t, i !== fullAt)}</select>`}</td>` : ''}</tr>`).join('')}</tbody>
      </table></div>
      <div id="csv-summary" class="csv-summary"></div>
      <div class="row">
        <button type="button" class="btn primary" id="csv-go" ${fresh.length ? '' : 'disabled'}>Import ${fresh.length} transaction${fresh.length === 1 ? '' : 's'}</button>
        <button type="button" class="btn" id="csv-back">Choose another file</button>
        <button type="button" class="btn" data-action="close-dialog">Cancel</button>
      </div>`;
    document.querySelectorAll('[data-csv-role]').forEach((sel) => sel.addEventListener('change', () => {
      L.columns[sel.dataset.csvRole] = Number(sel.value);
      if (sel.dataset.csvRole === 'amount' && Number(sel.value) >= 0) { L.columns.debit = -1; L.columns.credit = -1; }
      if (['debit', 'credit'].includes(sel.dataset.csvRole) && Number(sel.value) >= 0) L.columns.amount = -1;
      L.preset = null;
      renderCsv();
    }));
    $('#csv-datefmt').addEventListener('change', (ev) => { L.dateFormat = ev.target.value; renderCsv(); });
    $('#csv-decimal').addEventListener('change', (ev) => { L.decimal = ev.target.value; renderCsv(); });
    const fills = [];
    document.querySelectorAll('[data-csv-env]').forEach((sel) => {
      // Filled in before its list opens: on focus (keyboard), or on the press that opens it.
      const fill = () => {
        if (!sel.dataset.lazy) return;
        delete sel.dataset.lazy;
        sel.innerHTML = envOpts(csv.rows[Number(sel.dataset.csvEnv)]);
      };
      for (const type of ['focus', 'pointerdown', 'mousedown']) sel.addEventListener(type, fill);
      fills.push(fill);
    });
    // After the first paint, the other lists are filled a few at a time while the page is idle, so
    // a list opened without focus (as some screen readers do) is complete too.
    const gen = ++csvFillGen;
    const later = window.requestIdleCallback ? (cb) => window.requestIdleCallback(cb, { timeout: 2000 }) : (cb) => setTimeout(cb, 50);
    const fillSome = (deadline) => {
      if (gen !== csvFillGen || !csv || !$('#csv-dialog').open) return; // drawn again, or closed
      for (let n = 0; fills.length && n < 50 && (n === 0 || !deadline || deadline.didTimeout || deadline.timeRemaining() > 2); n++) fills.shift()();
      if (fills.length) later(fillSome);
    };
    if (fills.length) later(fillSome);
    document.querySelectorAll('[data-csv-env]').forEach((sel) => sel.addEventListener('change', () => {
      const row = csv.rows[Number(sel.dataset.csvEnv)];
      const wasTransfer = row.envelopeId === '__transfer';
      row.envelopeId = sel.value;
      csv.picks.set(row.pickId, sel.value);
      // A transfer between own accounts is not an invoice payment: drop any link.
      let freed = [];
      if (sel.value === '__transfer' && csv.docPicks.has(row.pickId)) {
        freed = csvPoolDocs(csv.docPicks.get(row.pickId).id);
        csv.docPicks.delete(row.pickId);
        delete row.docId;
        row.payee = row.rulePayee !== undefined ? row.rulePayee : row.bankPayee || row.payee;
        const td = document.querySelector(`#csv-body .inv-slot[data-inv="${sel.dataset.csvEnv}"]`);
        if (td && td.parentNode.firstChild.nodeType === 3) td.parentNode.firstChild.nodeValue = row.payee;
      }
      renderCsvSummary();
      // The envelope does not change what a row looks like; becoming (or no longer being) a
      // transfer does, for this row and for the rows its dropped link can go to.
      if (wasTransfer !== (sel.value === '__transfer')) fillInvoiceSlots(null, { keys: new Set([row.pickId]), docs: freed });
    }));
    // Ticked by default; unticking it sticks until another file is chosen.
    if (csv.fixStart === undefined) csv.fixStart = true;
    csv.endBalance = C.endBalance(transactions);
    renderCsvSummary();
    fillInvoiceSlots();
    $('#csv-back').addEventListener('click', () => { csv.layout = null; renderCsv(); });
    $('#csv-go').addEventListener('click', importCsvRows);
  }

  // Suggestions under the payee of rows that look like an open invoice or bill.
  // Accepting or unlinking changes the row and its slot in place: the table
  // keeps its scroll position and the focus stays on the button.
  // Without `changed`, every row is matched. With `changed` ({ keys, docs }: the rows acted on,
  // and the documents taken from or given back to the pool), only those rows and the rows those
  // documents can change are matched again: taking a document out (or putting it back) can only
  // change a row it would be suggested for on its own, or one with its amount (the "only document
  // with this amount" rule). Every other row would get the same answer.
  function fillInvoiceSlots(focusKey = null, changed = null) {
    const slots = document.querySelectorAll('#csv-body .inv-slot');
    if (!slots.length || !csv) return;
    if (!financeCache || !financeCache.docs) {
      refreshFinanceIfStale().catch(() => null).then((docs) => { if (docs && csv && csv.layout && $('#csv-dialog').open) fillInvoiceSlots(); });
      return;
    }
    const pool = csvInvoicePool();
    if (changed && csv.matchedWith !== pool) changed = null; // new documents: match every row
    // A document open credit notes are taken off (M-2): taking it or giving it back moves the
    // credit to another of that party's documents, whose amount left changes. Every row again.
    if (changed && pool && typeof pool.matcher.nets === 'function' && changed.docs.some((d) => pool.matcher.nets(d.id))) changed = null;
    if (!changed) csv.matchedWith = pool;
    const taken = new Set([...csv.docPicks.values()].map((p) => p.id));
    const passPool = pool && { docs: pool.docs, matcher: pool.matcher, skip: new Set([...pool.skip, ...taken]) };
    const mayChange = (row, d) => Math.abs(Number(row.amount) || 0) === (d.total || 0) - (d.paid_amount || 0)
      || F.matchInvoice(csvMatchTx(row), [d]).length > 0;
    const setPayee = (slot, text) => { const td = slot.closest('td'); if (!td) return; if (td.firstChild && td.firstChild.nodeType === 3) td.firstChild.nodeValue = text; else td.insertBefore(document.createTextNode(text), td.firstChild); };
    slots.forEach((slot) => {
      const row = csv.rows[Number(slot.dataset.inv)];
      const key = row && row.pickId;
      const picked = row && csv.docPicks.get(key);
      if (changed && row && !changed.keys.has(key)
        && (picked || row.duplicate || row.envelopeId === '__transfer' || !changed.docs.some((d) => mayChange(row, d)))) return;
      slot.innerHTML = '';
      if (!row || row.duplicate) return;
      if (picked) {
        slot.innerHTML = invoiceHint(picked, true);
        slot.querySelector('button').addEventListener('click', () => {
          csv.docPicks.delete(key);
          delete row.docId;
          row.payee = row.rulePayee !== undefined ? row.rulePayee : row.bankPayee || row.payee;
          setPayee(slot, row.payee);
          fillInvoiceSlots(key, { keys: new Set([key]), docs: csvPoolDocs(picked.id) });
        });
      } else {
        if (row.envelopeId === '__transfer') return; // a transfer between own accounts
        const m = invoiceSuggestion(csvMatchTx(row), taken, passPool);
        if (!m) return;
        slot.innerHTML = invoiceHint(m, false);
        slot.querySelector('button').addEventListener('click', () => {
          csv.docPicks.set(key, { id: m.id, number: m.number, party: m.party, payee: partyName(m) });
          row.docId = m.id;
          if (partyName(m)) { row.payee = partyName(m); setPayee(slot, row.payee); }
          fillInvoiceSlots(key, { keys: new Set([key]), docs: csvPoolDocs(m.id) });
        });
      }
      if (focusKey === key) { const b = slot.querySelector('button'); if (b) b.focus(); }
    });
  }

  async function readCsvFile(file) {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      let text = new TextDecoder('utf-8').decode(buf);
      // Older bank exports are often in Windows-1252, not UTF-8.
      if (text.includes('�')) text = new TextDecoder('windows-1252').decode(buf);
      const acct = budget.accounts.find((a) => a.id === csv.accountId);
      csv.text = text;
      csv.picks = new Map();
      csv.docPicks = new Map();
      csv.fixStart = undefined;
      csv.layout = C.analyze(text, acct && acct.csvLayout);
      renderCsv();
    } catch (err) {
      const el = $('#csv-err');
      if (el) { el.textContent = `Could not read the file: ${err.message}`; el.hidden = false; }
    }
  }

  // What the import will do, before it does it: money into Ready to Assign,
  // transfers found, history that overlaps the starting balance, and whether
  // the balance will match the bank's.
  function renderCsvSummary() {
    const box = $('#csv-summary');
    if (!box) return;
    const acct = budget.accounts.find((a) => a.id === csv.accountId);
    if (!acct) return;
    const onBudget = !acct.offBudget;
    const rows = csv.rows.filter((t) => !t.duplicate && t.envelopeId !== '__skip');
    const sum = (list) => list.reduce((t, r) => t + r.amount, 0);
    const income = onBudget ? rows.filter((t) => t.amount > 0 && !t.envelopeId) : [];
    const uncat = onBudget ? rows.filter((t) => t.amount < 0 && !t.envelopeId) : [];
    const transfers = rows.filter((t) => t.envelopeId === '__transfer');
    const overlap = B.startingBalanceOverlap(budget, acct.id, rows);
    const items = [];
    if (onBudget) {
      items.push(`<li><b>${income.length ? `+${esc(money(sum(income)))}` : 'Nothing'}</b> to Ready to Assign${income.length ? ` from ${income.length} incoming payment${income.length === 1 ? '' : 's'}` : ''}.
        ${income.length ? '<span class="hint">Refunds or money from your own accounts are not income: pick an envelope, a transfer or "Don\'t import" for those rows.</span>' : ''}</li>`);
      if (uncat.length) items.push(`<li><b>${esc(money(sum(uncat)))}</b> to "To categorise" (${uncat.length} row${uncat.length === 1 ? '' : 's'}).
        <span class="hint">Spent money is taken from Ready to Assign straight away. Give these rows envelopes now or later.</span></li>`);
    }
    if (transfers.length) items.push(`<li><b>${transfers.length}</b> transfer${transfers.length === 1 ? '' : 's'} between your accounts recognised: not counted as income or spending.</li>`);
    let warn = '';
    if (overlap) {
      warn = `<div class="csv-warn">
        <p><b>${overlap.count} row${overlap.count === 1 ? ' is' : 's are'} dated on or before ${esc(fmtDay(overlap.startDate))}</b>, the day of this account's starting balance (${esc(money(overlap.startAmount))}).
          That balance already includes ${overlap.count === 1 ? 'it' : 'them'}, so ${overlap.count === 1 ? 'it' : 'they'} would be counted twice${overlap.overlap > 0 ? ` and add ${esc(money(overlap.overlap))} too much` : ''}.</p>
        <label class="check"><input type="checkbox" id="csv-fix-start" ${csv.fixStart ? 'checked' : ''}>
          <span>Move the starting balance to ${esc(fmtDay(overlap.newDate))} and make it ${esc(money(overlap.newAmount))}, so the balance stays right</span></label>
      </div>`;
    }
    let check = '';
    const end = csv.endBalance;
    if (end) {
      let after = B.accountBalance(budget, acct.id, end.date) + sum(rows.filter((t) => t.date <= end.date));
      // With the fix, the starting balance moves before the first row and changes amount.
      if (overlap && csv.fixStart) after += overlap.newAmount - (overlap.startDate <= end.date ? overlap.startAmount : 0);
      const diff = after - end.balance;
      check = diff === 0
        ? `<p class="csv-ok">✓ After the import, ${esc(acct.name)} shows ${esc(money(after))} on ${esc(fmtDay(end.date))}, the same as your bank file.</p>`
        : `<div class="csv-warn"><p>Your bank file shows <b>${esc(money(end.balance))}</b> on ${esc(fmtDay(end.date))}; after this import Envelo would show <b>${esc(money(after))}</b> (${diff > 0 ? `${esc(money(diff))} too much` : `${esc(money(-diff))} too little`}).</p>
          <p class="hint">Usually the starting balance or rows already entered by hand. After importing, use Reconcile on the account to set it to the bank's balance.</p></div>`;
    }
    box.innerHTML = `<h3 class="sub-h">What this import does</h3><ul class="csv-effects">${items.join('')}</ul>${warn}${check}`;
    const cb = $('#csv-fix-start');
    if (cb) cb.addEventListener('change', () => { csv.fixStart = cb.checked; renderCsvSummary(); });
  }

  // Delete many transactions of the open account at once.
  function bulkOptions() {
    const f = $('#bulk-form');
    return { only: f.only.value, from: f.from.value || null, to: f.to.value || null, keepStart: f.keepStart.checked };
  }
  function renderBulkInfo() {
    const acct = budget.accounts.find((a) => a.id === openAccountId);
    if (!acct) return;
    const picked = B.accountTransactionsToDelete(budget, acct.id, bulkOptions());
    const transfers = picked.filter((t) => t.transferId);
    const others = [...new Set(transfers.map((t) => t.toAccountId))].map((id) => (budget.accounts.find((a) => a.id === id) || {}).name).filter(Boolean);
    const total = picked.reduce((sum, t) => sum + t.amount, 0);
    $('#bulk-info').innerHTML = picked.length
      ? `<p><b>${picked.length} transaction${picked.length === 1 ? '' : 's'}</b> will be deleted; the balance changes by ${esc(money(-total))}.</p>
        ${transfers.length ? `<p>${transfers.length} of them ${transfers.length === 1 ? 'is a transfer' : 'are transfers'}: the other half in ${esc(others.join(', '))} goes too.</p>` : ''}
        <p class="hint">You can undo this straight after with Undo or Ctrl+Z.</p>`
      : '<p>Nothing matches.</p>';
    $('#bulk-go').disabled = !picked.length;
    $('#bulk-go').textContent = picked.length ? `Delete ${picked.length}` : 'Delete';
  }
  function openBulkDelete() {
    const acct = budget.accounts.find((a) => a.id === openAccountId);
    if (!acct) return;
    const f = $('#bulk-form');
    f.reset();
    $('#bulk-title').textContent = `Delete transactions in ${acct.name}`;
    renderBulkInfo();
    $('#bulk-dialog').showModal();
  }
  $('#bulk-form').addEventListener('input', renderBulkInfo);
  $('#bulk-form').addEventListener('change', renderBulkInfo);
  $('#bulk-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const acct = budget.accounts.find((a) => a.id === openAccountId);
    if (!acct) return;
    let n = 0;
    const ok = attempt(() => {
      n = B.accountTransactionsToDelete(budget, acct.id, bulkOptions()).length;
      B.deleteAccountTransactions(budget, acct.id, bulkOptions());
    }, `Deleted transactions in ${acct.name}`);
    if (ok) {
      $('#bulk-dialog').close();
      toast(`Deleted ${n} transaction${n === 1 ? '' : 's'} from ${acct.name}`, { action: 'Undo', onAction: undo });
      Sounds.play('crumple');
    }
  });

  // Payees page
  const payeeSelection = new Set();
  function ruleText(r) {
    const env = r.envelopeId && budget.envelopes.find((e) => e.id === r.envelopeId);
    const what = [r.rename ? `rename to <b>${esc(r.rename)}</b>` : '', env ? `put in <b>${esc(env.name)}</b>` : ''].filter(Boolean).join(' and ');
    return `Payee ${r.match === 'is' ? 'is' : 'contains'} "<b>${esc(r.text)}</b>" → ${what}`;
  }
  function renderPayees() {
    const rules = budget.payeeRules || [];
    $('#rules-list').innerHTML = rules.length
      ? rules.map((r) => `<li><div class="tx-main"><button type="button" class="env-link" data-action="edit-payee-rule" data-id="${esc(r.id)}">${ruleText(r)}</button></div></li>`).join('')
      : '<li class="tx-empty tx-meta">No rules yet. Make one from a payee below, or with + Rule.</li>';
    $('#rules-count').textContent = rules.length ? `${rules.length} rule${rules.length === 1 ? '' : 's'}` : '';
    $('#apply-rules').hidden = !rules.length;
    const all = B.payeeList(budget);
    const q = $('#payee-q').value.trim().toLowerCase();
    const shown = (q ? all.filter((p) => p.name.toLowerCase().includes(q)) : all).slice(0, 400);
    const envName = (id) => (budget.envelopes.find((e) => e.id === id) || {}).name || '';
    for (const n of [...payeeSelection]) if (!all.some((p) => p.name === n)) payeeSelection.delete(n);
    $('#payee-count').textContent = `${all.length} payee${all.length === 1 ? '' : 's'}${q ? ` · ${shown.length} shown` : ''}`;
    $('#payee-rows').innerHTML = shown.length ? shown.map((p) => `<tr>
      <td class="sel"><input type="checkbox" data-payee-sel="${esc(p.name)}" ${payeeSelection.has(p.name) ? 'checked' : ''} aria-label="Select ${esc(p.name)}"></td>
      <td><button type="button" class="env-link" data-action="payee-transactions" data-payee="${esc(p.name)}" title="See its transactions">${esc(p.name)}</button>${p.rule ? ' <span class="stamp shared">Rule</span>' : ''}
        <div class="payee-meta tx-meta">${p.count}× · ${esc(envName(p.envelopeId) || 'no envelope')} · ${esc(p.last ? fmtDay(p.last) : '')}</div></td>
      <td class="num">${p.count}</td>
      <td class="num ${p.total > 0 ? 'in' : ''}">${esc(money(p.total))}</td>
      <td>${esc(envName(p.envelopeId))}</td>
      <td class="tx-meta tx-date">${ledgerDate(p.last)}</td>
      <td class="num actions"><button type="button" class="btn sm" data-action="rename-payee" data-payee="${esc(p.name)}" aria-label="Rename ${esc(p.name)}">Rename</button>
        <button type="button" class="btn sm" ${p.rule ? `data-action="edit-payee-rule" data-id="${p.rule}"` : `data-action="new-payee-rule" data-payee="${esc(p.name)}"`} aria-label="${p.rule ? `Rule for ${esc(p.name)}` : `+ Rule for ${esc(p.name)}`}">${p.rule ? 'Rule' : '+ Rule'}</button></td>
    </tr>`).join('') : `<tr><td colspan="7" class="empty">${all.length ? 'No payees match.' : 'No payees yet. They appear when you add transactions.'}</td></tr>`;
    syncPayeeMerge();
  }
  function syncPayeeMerge() {
    const n = payeeSelection.size;
    $('#payee-merge').hidden = n < 2;
    $('#payee-merge-text').textContent = `${n} selected`;
  }
  $('#payee-q').addEventListener('input', () => renderPayees());
  // Ticking a payee only updates the merge bar: the list stays, so focus stays on the checkbox.
  document.addEventListener('change', (ev) => {
    const cb = ev.target.closest && ev.target.closest('[data-payee-sel]');
    if (!cb) return;
    if (cb.checked) payeeSelection.add(cb.dataset.payeeSel); else payeeSelection.delete(cb.dataset.payeeSel);
    syncPayeeMerge();
  });

  let editingRuleId = null;
  function openRule(id, payee = '') {
    const r = id ? (budget.payeeRules || []).find((x) => x.id === id) : null;
    editingRuleId = r ? r.id : null;
    const f = $('#rule-form');
    f.reset();
    $('#rule-error').hidden = true;
    $('#rule-title').textContent = r ? 'Payee rule' : 'New payee rule';
    f.envelopeId.innerHTML = `<option value="">Don't change the envelope</option>${budget.envelopes.map((e) => `<option value="${esc(e.id)}">${esc(e.group)} · ${esc(e.name)}</option>`).join('')}`;
    f.match.value = r ? r.match : payee ? 'is' : 'contains';
    f.text.value = r ? r.text : payee;
    f.rename.value = r ? r.rename || '' : '';
    f.envelopeId.value = r ? r.envelopeId || '' : (payee && (B.payeeList(budget).find((p) => p.name === payee) || {}).envelopeId) || '';
    $('#rule-delete').hidden = !r;
    rulePreview();
    $('#rule-dialog').showModal();
    setTimeout(() => (payee ? f.rename : f.text).focus(), 30);
  }
  function rulePreview() {
    const f = $('#rule-form');
    const text = f.text.value.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!text) { $('#rule-preview').textContent = ''; return; }
    const hit = B.payeeList(budget).filter((p) => {
      const k = p.name.toLowerCase().replace(/\s+/g, ' ');
      return f.match.value === 'is' ? k === text : k.includes(text);
    });
    const count = hit.reduce((t, p) => t + p.count, 0);
    $('#rule-preview').textContent = hit.length
      ? `Matches ${hit.length} payee${hit.length === 1 ? '' : 's'} (${count} transaction${count === 1 ? '' : 's'}): ${hit.slice(0, 4).map((p) => p.name).join(', ')}${hit.length > 4 ? '…' : ''}`
      : 'Matches no payee yet; it will apply to future imports.';
  }
  $('#rule-form').addEventListener('input', rulePreview);
  $('#rule-form').addEventListener('change', rulePreview);
  $('#rule-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    let res = null;
    try {
      B.savePayeeRule(structuredClone(budget), { id: editingRuleId, match: f.match.value, text: f.text.value, rename: f.rename.value, envelopeId: f.envelopeId.value });
    } catch (err) {
      $('#rule-error').textContent = err.message;
      $('#rule-error').hidden = false;
      return;
    }
    const ok = attempt(() => {
      B.savePayeeRule(budget, { id: editingRuleId, match: f.match.value, text: f.text.value, rename: f.rename.value, envelopeId: f.envelopeId.value });
      if (f.applyNow.checked) res = B.applyPayeeRules(budget);
    }, 'Saved a payee rule');
    if (ok) {
      $('#rule-dialog').close();
      if (res) toast(`Rule saved. Renamed ${res.renamed}, gave an envelope to ${res.categorised}.`, { action: 'Undo', onAction: undo });
    }
  });

  // Check accounts: repairs for data already imported.
  function toCategoriseEnvelopes() {
    return budget.envelopes.filter((e) => B.isInbox(e));
  }
  function openCheckAccounts() {
    const pairs = B.findTransferPairs(budget);
    const overlaps = budget.accounts.map((a) => [a, B.startingBalanceOverlap(budget, a.id)]).filter(([, o]) => o);
    const buckets = toCategoriseEnvelopes();
    const acctName = (id) => (budget.accounts.find((a) => a.id === id) || {}).name || '?';
    const txName = (id) => (budget.transactions.find((t) => t.id === id) || {}).payee || '';
    const found = pairs.length + overlaps.length + (buckets.length > 1 ? 1 : 0);
    $('#check-body').innerHTML = `<div class="stack"><h2>Check accounts</h2>
      ${found ? '<p>Envelo found these. Untick anything that is not right, then fix.</p>' : '<p class="csv-ok">✓ Nothing to fix: no transfers counted as income, no history counted twice.</p>'}
      ${overlaps.length ? `<h3 class="sub-h">History counted twice</h3>
        ${overlaps.map(([a, o]) => `<label class="check"><input type="checkbox" data-fix-start="${esc(a.id)}" checked>
          <span><b>${esc(a.name)}</b>: ${o.count} imported row${o.count === 1 ? '' : 's'} on or before the starting balance (${esc(money(o.startAmount))} on ${esc(fmtDay(o.startDate))}) add ${esc(money(o.overlap))}.
          Fix: starting balance ${esc(money(o.newAmount))} on ${esc(fmtDay(o.newDate))}.</span></label>`).join('')}` : ''}
      ${pairs.length ? `<h3 class="sub-h">Transfers between your accounts</h3>
        <p class="hint">Money out of one account and the same amount into another within 4 days. Linked, it no longer counts as income and spending.</p>
        <div class="table-wrap" style="max-height:40vh;overflow:auto"><table class="csv-preview"><thead><tr><th></th><th>From</th><th>To</th><th class="num">Amount</th></tr></thead><tbody>
        ${pairs.map((p, i) => `<tr><td><input type="checkbox" data-fix-pair="${i}" checked aria-label="Link this transfer"></td>
          <td>${esc(acctName(p.outAccountId))}<div class="tx-meta">${esc(p.outDate)} · ${esc(txName(p.outId))}</div></td>
          <td>${esc(acctName(p.inAccountId))}<div class="tx-meta">${esc(p.inDate)} · ${esc(txName(p.inId))}</div></td>
          <td class="num">${esc(money(p.amount))}</td></tr>`).join('')}
        </tbody></table></div>` : ''}
      ${buckets.length > 1 ? `<h3 class="sub-h">Duplicate envelopes</h3>
        <label class="check"><input type="checkbox" id="fix-buckets" checked><span>Merge the ${buckets.length} "To categorise" envelopes into one.</span></label>` : ''}
      <div class="row">
        ${found ? '<button type="button" class="btn primary" id="check-go">Fix</button>' : ''}
        <button type="button" class="btn" data-action="close-dialog">Close</button>
      </div></div>`;
    if (found) {
      $('#check-go').addEventListener('click', () => {
        const before = B.readyToAssign(budget, month);
        const ok = attempt(() => {
          document.querySelectorAll('[data-fix-start]:checked').forEach((cb) => B.fixStartingBalance(budget, cb.dataset.fixStart));
          document.querySelectorAll('[data-fix-pair]:checked').forEach((cb) => {
            const p = pairs[Number(cb.dataset.fixPair)];
            B.linkTransfer(budget, p.outId, p.inId);
          });
          const merge = $('#fix-buckets');
          if (merge && merge.checked) {
            const [keep, ...rest] = toCategoriseEnvelopes();
            for (const e of rest) B.deleteEnvelope(budget, e.id, keep.id);
          }
        }, 'Fixed the accounts');
        if (ok) {
          $('#check-dialog').close();
          const after = B.readyToAssign(budget, month);
          toast(`Fixed. Ready to Assign ${after === before ? 'is unchanged' : `went from ${money(before)} to ${money(after)}`}.`, { action: 'Undo', onAction: undo });
        }
      });
    }
    $('#check-dialog').showModal();
  }

  function importCsvRows() {
    const acct = budget.accounts.find((a) => a.id === csv.accountId);
    if (!acct) return;
    const rows = csv.rows.filter((t) => !t.duplicate && t.envelopeId !== '__skip');
    const onBudget = !acct.offBudget;
    const newId = () => ((globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
    const ok = attempt(() => {
      let bucket = null;
      const toCategorise = () => {
        if (!bucket) {
          bucket = budget.envelopes.find((e) => B.isInbox(e));
          if (!bucket) {
            bucket = B.addEnvelope(budget, { name: '📥 To categorise', group: 'Imported' });
            bucket.inbox = true;
          }
        }
        return bucket.id;
      };
      for (const t of rows) {
        const other = t.envelopeId === '__transfer' && budget.transactions.find((x) => x.id === t.matchId && !x.transferId);
        let envelopeId = onBudget && t.envelopeId && !t.envelopeId.startsWith('__') ? t.envelopeId : null;
        if (onBudget && !envelopeId && !other && t.amount < 0) envelopeId = toCategorise();
        const tx = {
          id: newId(), date: t.date, payee: String(t.payee || '').slice(0, 500), note: String(t.note || '').slice(0, 2000), amount: t.amount,
          envelopeId, accountId: acct.id, ...(t.docId && !other && t.envelopeId !== '__transfer' ? { docId: t.docId } : {}), importKey: `bank:${C.dupKey({ ...t, payee: t.bankPayee || t.payee })}`,
        };
        budget.transactions.push(tx);
        if (other) {
          if (tx.amount < 0) B.linkTransfer(budget, tx.id, other.id);
          else B.linkTransfer(budget, other.id, tx.id);
        }
      }
      if (csv.fixStart) B.fixStartingBalance(budget, acct.id);
      acct.csvLayout = C.layoutToSave(csv.layout);
    }, `Imported ${rows.length} transaction${rows.length === 1 ? '' : 's'} into ${acct.name}`);
    if (ok) {
      $('#csv-dialog').close();
      Sounds.play('register');
    }
  }

  // First-run setup guide

  const TEMPLATES = [
    { group: 'Bills', blurb: 'Rent, utilities, internet, phone', envelopes: ['🏠 Rent or mortgage', '💡 Electricity', '🚰 Water', '📶 Internet', '📱 Phone'] },
    { group: 'Everyday', blurb: 'Food, eating out, getting around', envelopes: ['🛒 Groceries', '🍴 Restaurants', '⛽ Fuel', '🚌 Transport'] },
    { group: 'Fun', blurb: 'Subscriptions, gifts, hobbies', envelopes: ['🎬 Subscriptions', '🎁 Gifts', '🎨 Hobbies'] },
    { group: 'Savings', blurb: 'Emergencies, holidays, repairs', envelopes: ['🆘 Emergency fund', '✈️ Holidays', '🔧 Repairs'] },
  ];
  // The business starter: groups and envelopes from Finance.businessStarter, none
  // twice (names compared without emoji), with a share of income preset for the taxes.
  const plainName = (n) => String(n).replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
  // IVA: income is counted with its IVA, so at 23% the IVA inside it is 23/123 of it: 18.7%.
  // Segurança Social (self-employed): 21.4% of the relevant income, 70% of service income
  // without IVA, so 21.4% x 70% / 1.23 = 12.18% of income with IVA (CO-11).
  const STARTER_PERCENTS = [['iva a entregar', 18.7], ['seguranca social', 12.18]];
  function addBusinessStarter(groups) {
    const key = (n) => plainName(n).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (const g of F.businessStarter) {
      if (!groups.has(g.group)) continue;
      for (const name of g.envelopes) {
        if (budget.envelopes.some((e) => key(e.name) === key(name))) continue;
        const env = B.addEnvelope(budget, { name, group: g.group });
        const pre = STARTER_PERCENTS.find(([n]) => key(name) === n);
        if (pre) B.setTarget(budget, env.id, { type: 'percent', percent: pre[1] });
      }
    }
  }
  let welcome = null;
  function openWelcome() {
    welcome = { step: 0, currency: budget.currency || 'EUR', account: '', balance: '', templates: new Set(['Bills', 'Everyday', 'Savings']), kind: 'personal', biz: new Set(F ? F.businessStarter.map((g) => g.group) : []) };
    renderWelcome();
    if (!$('#welcome-dialog').open) $('#welcome-dialog').showModal();
  }
  function renderWelcome() {
    const w = welcome;
    const dots = `<div class="dots">${[0, 1, 2, 3].map((i) => `<i class="${i <= w.step ? 'on' : ''}"></i>`).join('')}</div>`;
    const body = $('#welcome-body');
    if (w.step === 0) {
      body.innerHTML = `${dots}<h2>Welcome to Envelo</h2>
        <p>Every ${esc(currencyWord())} you have gets a job: you put money into envelopes like Groceries or Holidays, and spend from them. Three quick steps and you are set.</p>
        <label>Your currency <select id="w-currency">${[...$('#currency').options].map((o) => `<option ${o.value === w.currency ? 'selected' : ''}>${o.value}</option>`).join('')}</select></label>
        <div class="row"><button type="button" class="btn primary" id="w-next">Next</button><button type="button" class="btn" data-action="close-dialog">Skip the guide</button></div>`;
      // Taken at once (shown and saved), so skipping the guide keeps it too.
      $('#w-currency').addEventListener('change', (ev) => {
        w.currency = ev.target.value;
        if (budget.currency !== w.currency) attempt(() => { budget.currency = w.currency; }, null, { quiet: `Currency set to ${w.currency}` });
      });
    } else if (w.step === 1) {
      body.innerHTML = `${dots}<h2>Your main account</h2>
        <p>Where your money is today, like your current account. You can add more later.</p>
        <label>Name <input type="text" id="w-acct" placeholder="Current account" value="${esc(w.account)}"></label>
        <label>Balance today <input type="text" id="w-bal" inputmode="decimal" placeholder="0.00" value="${esc(w.balance)}"></label>
        <p class="auth-message" id="w-err" hidden></p>
        <div class="row"><button type="button" class="btn primary" id="w-next">Next</button><button type="button" class="btn" id="w-back">Back</button></div>`;
    } else if (w.step === 2) {
      body.innerHTML = `${dots}<h2>Pick some envelopes</h2>
        <p>Start with a few ready-made groups. Rename, delete or add envelopes any time.</p>
        ${F ? `<div class="segmented two" role="radiogroup" aria-label="Starter">
          <label><input type="radio" name="w-kind" value="personal" ${w.kind === 'personal' ? 'checked' : ''}><span>Personal</span></label>
          <label><input type="radio" name="w-kind" value="business" ${w.kind === 'business' ? 'checked' : ''}><span>Business (PT)</span></label></div>` : ''}
        <div class="templates" id="w-personal" ${w.kind === 'business' ? 'hidden' : ''}>${TEMPLATES.map((t) => `<div class="template"><label class="check"><input type="checkbox" data-tpl="${esc(t.group)}" ${w.templates.has(t.group) ? 'checked' : ''}><span>${esc(t.group)}</span></label>
          <p>${esc(t.envelopes.join(', '))}</p></div>`).join('')}</div>
        ${F ? `<div id="w-business" ${w.kind === 'business' ? '' : 'hidden'}>
          <div class="templates">${F.businessStarter.map((t) => `<div class="template"><label class="check"><input type="checkbox" data-biz="${esc(t.group)}" ${w.biz.has(t.group) ? 'checked' : ''}><span>${esc(t.group)}</span></label>
            <p>${esc(t.envelopes.join(', '))}</p></div>`).join('')}</div>
          <p class="hint">"IVA a entregar" starts at 18.7% of income: the IVA included in your income at 23% (23 of every 123). "Seguran\u00e7a Social" starts at 12.18%: self-employed, you pay 21.4% on 70% of what you charge for services, before IVA. For service income with no IVA in it (exempt, reverse charge, exports) that is about 14.98%. Selling goods, it is 20% of sales instead, about 3.48%; a company pays on salaries, not on income. Those are usual starting points, not advice: you can change both in each envelope's target.</p></div>` : ''}
        <div class="row"><button type="button" class="btn primary" id="w-next">Create my budget</button><button type="button" class="btn" id="w-back">Back</button></div>`;
      document.querySelectorAll('[data-tpl]').forEach((c) => c.addEventListener('change', () => {
        if (c.checked) w.templates.add(c.dataset.tpl); else w.templates.delete(c.dataset.tpl);
      }));
      document.querySelectorAll('[data-biz]').forEach((c) => c.addEventListener('change', () => {
        if (c.checked) w.biz.add(c.dataset.biz); else w.biz.delete(c.dataset.biz);
      }));
      document.querySelectorAll('input[name="w-kind"]').forEach((r) => r.addEventListener('change', () => {
        w.kind = r.value;
        $('#w-personal').hidden = w.kind === 'business';
        $('#w-business').hidden = w.kind !== 'business';
      }));
    } else {
      body.innerHTML = `${dots}<h2>You're set 🎉</h2>
        <p>Now give your money jobs: type amounts into the <b>Assigned</b> column until Ready to Assign reaches zero.</p>
        <ul class="insight-list">
          <li>Add spending with the <b>+</b> button${matchMedia('(pointer:fine)').matches ? ' or press <kbd>N</kbd>' : ''}.</li>
          <li>Click an envelope's name to give it a target, like €300 a month.</li>
          <li>Overspent? Click the red amount to cover it from another envelope.</li>
          ${matchMedia('(pointer:fine)').matches ? '<li>Press <kbd>?</kbd> for all keyboard shortcuts.</li>' : ''}
        </ul>
        <div class="row"><button type="button" class="btn primary" data-action="close-dialog">Start budgeting</button></div>`;
    }
    const next = $('#w-next');
    const back = $('#w-back');
    if (back) back.addEventListener('click', () => { w.step--; renderWelcome(); });
    if (!next) return;
    next.addEventListener('click', () => {
      if (w.step === 1) {
        w.account = $('#w-acct').value.trim();
        w.balance = $('#w-bal').value.trim();
        if (w.balance && Number.isNaN(B.parseMoney(w.balance))) {
          $('#w-err').textContent = 'Balance must be an amount like 1200.00.';
          $('#w-err').hidden = false;
          return;
        }
      }
      if (w.step === 2) {
        const ok = attempt(() => {
          budget.currency = w.currency;
          if (w.account || w.balance) {
            B.addAccount(budget, { name: w.account || 'Current account', balance: w.balance ? B.parseMoney(w.balance) : 0, date: todayISO() });
          }
          if (w.kind === 'business' && F) addBusinessStarter(w.biz);
          else for (const t of TEMPLATES) {
            if (!w.templates.has(t.group)) continue;
            for (const name of t.envelopes) {
              if (!budget.envelopes.some((e) => e.name === name)) B.addEnvelope(budget, { name, group: t.group });
            }
          }
        }, null, { quiet: 'Set up the budget' });
        if (!ok) return;
        Sounds.play('fanfare');
      }
      w.step++;
      renderWelcome();
    });
  }

  // Monthly recap

  let recapMonth = null;
  const recapSeenKey = () => `envelo.recapSeen.${account ? account.email : ''}`;
  function markRecapSeen() {
    try { localStorage.setItem(recapSeenKey(), B.shiftMonth(thisMonth(), -1)); } catch { /* ignore */ }
  }
  // In the first ten days of a month, offer last month's recap once.
  function renderRecapBanner() {
    const el = $('#recap-banner');
    const last = B.shiftMonth(thisMonth(), -1);
    let seen = '';
    try { seen = localStorage.getItem(recapSeenKey()) || ''; } catch { /* ignore */ }
    const day = Number(todayISO().slice(8, 10));
    const hasData = budget.transactions.some((t) => t.date.slice(0, 7) === last);
    if (month !== thisMonth() || day > 10 || seen === last || !hasData) {
      el.innerHTML = '';
      return;
    }
    el.innerHTML = `<div class="recap-banner"><span>Your <b>${esc(fmtMonthLong(last))}</b> recap is ready</span>
      <span class="row"><button type="button" class="btn sm primary" data-action="see-recap">See it</button>
      <button type="button" class="icon" data-action="dismiss-recap" aria-label="Dismiss">&times;</button></span></div>`;
  }

  // The first month with anything in it (a transaction or money assigned), or null for none.
  function firstDataMonth() {
    let first = null;
    for (const t of budget.transactions) { const tm = t.date.slice(0, 7); if (!first || tm < first) first = tm; }
    for (const k of Object.keys(budget.assignments || {})) if (!first || k < first) first = k;
    return first;
  }

  function renderRecap() {
    const m = recapMonth || B.shiftMonth(thisMonth(), -1);
    // No recap of the months before the budget had anything in it: a plain note instead.
    const first = firstDataMonth();
    if (!first || m < first) {
      const start = first && first > thisMonth() ? first : thisMonth();
      $('#recap').innerHTML = `<div class="recap"><section class="card hero-card"><h2>Monthly recap</h2>
        <p>Your first recap arrives at the end of ${esc(fmtMonthLong(start))}.</p></section></div>`;
      return;
    }
    const r = B.recap(budget, m);
    const [y] = m.split('-');
    const sk = streaksFor(m);
    const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
    const saveRate = pct(r.saved, r.income);
    const vsBefore = r.spendingBefore ? r.spending - r.spendingBefore : null;
    const names = Object.fromEntries(budget.envelopes.map((e) => [e.id, e.name]));
    const prevM = B.shiftMonth(m, -1);
    const nextM = B.shiftMonth(m, 1);
    $('#recap').innerHTML = `<div class="recap">
      <section class="card hero-card">
        <div class="row" style="justify-content:space-between">
          <h2>Monthly recap</h2>
          <span class="row">${prevM >= first ? `<button type="button" class="btn sm" data-action="recap-month" data-month="${prevM}">‹ ${esc(fmtMonth(prevM))}</button>` : ''}
          ${nextM < thisMonth() ? `<button type="button" class="btn sm" data-action="recap-month" data-month="${nextM}">${esc(fmtMonth(nextM))} ›</button>` : ''}</span>
        </div>
        <div class="recap-title">${esc(fmtMonthLong(m))} ${esc(y)}</div>
        <p style="font-weight:800;font-size:18px;margin:0">${r.saved >= 0
          ? `You kept ${esc(money(r.saved))}${r.income ? `, ${saveRate}% of what came in` : ''}.`
          : `You spent ${esc(money(-r.saved))} more than came in.`}</p>
      </section>
      <section class="card recap-yellow"><h2>Came in</h2><div class="recap-big">${esc(money(r.income))}</div></section>
      <section class="card"><h2>Went out</h2><div class="recap-big">${esc(money(r.spending))}</div>
        ${vsBefore === null ? '' : `<p class="hint">${vsBefore === 0 ? 'The same as' : `${vsBefore < 0 ? `${esc(money(-vsBefore))} less` : `${esc(money(vsBefore))} more`} than`} ${esc(fmtMonthLong(prevM))}</p>`}</section>
      <section class="card recap-lilac"><h2>Net worth</h2><div class="recap-big">${esc(money(r.netWorth))}</div>
        <p>${r.netWorthChange >= 0 ? '▲' : '▼'} ${esc(money(Math.abs(r.netWorthChange)))} this month</p></section>
      <section class="card wide recap-over"><h2>Overspent</h2>
        ${r.overspent.length ? `<ul class="insight-list">${r.overspent.map((o) => `<li><span><b>${esc(o.name)}</b>
          <span class="hint">${o.carried ? 'carried into next month' : 'taken from next month\'s Ready to Assign'}</span></span>
          <span class="chip neg">${esc(money(-o.amount))}</span></li>`).join('')}</ul>
          <p class="hint">Total ${esc(money(r.overspent.reduce((t, o) => t + o.amount, 0)))}.</p>`
          : r.transactions ? '<p class="status good">✓ Nothing was overspent</p><p>Every envelope stayed within what it had. 🎉</p>'
          : '<p class="hint">Nothing was spent this month.</p>'}
        ${r.hints.map((h) => `<div class="hint-box"><span><b>${esc(h.name)}</b> was overspent in ${h.months} of the last 4 months.
          Raise its target to <b>${esc(money(h.suggest))}</b> a month?</span>
          <button type="button" class="btn sm" data-action="apply-hint" data-id="${esc(h.id)}" data-amount="${h.suggest}">Set ${esc(money(h.suggest))}/month</button></div>`).join('')}
      </section>
      <section class="card wide"><h2>Where it went</h2>
        ${r.top.length ? `<ul class="insight-list">${r.top.map((t) => `<li class="row" style="justify-content:space-between"><b>${esc(t.name)}</b>
          <span>${esc(money(t.amount))}${t.before ? ` <span class="hint">(${t.amount > t.before ? '▲' : '▼'} ${esc(money(Math.abs(t.amount - t.before)))})</span>` : ''}</span></li>`).join('')}</ul>` : '<p class="hint">No spending this month.</p>'}
        ${r.biggest ? `<p class="hint">Biggest purchase: <b>${esc(r.biggest.payee || 'Unnamed')}</b>, ${esc(money(r.biggest.amount))} on ${esc(fmtDay(r.biggest.date))}${r.biggest.envelopeId ? ` (${esc(names[r.biggest.envelopeId] || '')})` : ''}.</p>` : ''}
      </section>
      ${r.goals.length ? `<section class="card full recap-mint"><h2>Goals</h2><ul class="insight-list">${r.goals.map((g) => `<li class="row" style="justify-content:space-between">
        <b>${esc(g.name)}</b><span>${Math.round(g.progress * 100)}% · ${g.change >= 0 ? '▲' : '▼'} ${esc(money(Math.abs(g.change)))}</span></li>`).join('')}</ul></section>` : ''}
      <section class="card full"><h2>Streaks</h2>
        <div class="row" style="gap:28px">
          <div><div class="recap-big">${sk.allAssigned}</div><p class="hint">month${sk.allAssigned === 1 ? '' : 's'} with every ${esc(currencyWord())} assigned</p></div>
          <div><div class="recap-big">${sk.noOverspending}</div><p class="hint">month${sk.noOverspending === 1 ? '' : 's'} without overspending</p></div>
          <div><div class="recap-big">${sk.saving}</div><p class="hint">month${sk.saving === 1 ? '' : 's'} spending less than you earn</p></div>
          <div><div class="recap-big">${r.transactions}</div><p class="hint">transactions recorded</p></div>
        </div>
      </section>
    </div>`;
  }

  // Goals

  function goalSourceText(g) {
    if (g.source === 'networth') return 'Net worth';
    const list = g.source === 'accounts' ? budget.accounts : budget.envelopes;
    const names = g.ids.map((id) => (list.find((x) => x.id === id) || {}).name).filter(Boolean);
    return names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
  }

  function goalCard(g, st) {
    const pct = Math.round(st.progress * 100);
    const done = st.remaining === 0;
    const forecast = done ? '<p class="status good">🎉 Reached!</p>'
      : g.by ? `<p>${st.onTrack ? '<span class="status good">✓ On track</span>' : '<span class="status bad">⚠ Behind</span>'}
          Put aside <b>${esc(money(st.neededPerMonth))}</b> a month to reach it by ${esc(fmtMonth(g.by))}.
          ${st.eta ? `At your recent pace (${esc(money(st.rate))}/month) you get there around <b>${esc(fmtMonth(st.eta))}</b>.` : 'It has not grown in the last 3 months.'}</p>`
      : st.eta ? `<p>Growing ${esc(money(st.rate))} a month: you get there around <b>${esc(fmtMonth(st.eta))}</b>.</p>`
      : '<p>It has not grown in the last 3 months. Add money to reach it.</p>';
    const ticks = [25, 50, 75].map((m) => `<span class="tick ${pct >= m ? 'hit' : ''}" style="left:${m}%"></span>`).join('');
    const stones = st.milestones.map((m) => `<li class="${m.month ? 'hit' : ''}"><b>${m.percent}%</b>
      <span>${m.month ? esc(fmtMonth(m.month)) : esc(money(Math.round((g.amount * m.percent) / 100)))}</span></li>`).join('');
    const edit = g.fromEnvelope
      ? `<button type="button" class="icon-text" data-action="edit-target" data-id="${esc(g.envelopeId)}">Edit</button>`
      : `<button type="button" class="icon-text" data-action="edit-goal" data-id="${esc(g.id)}">Edit</button>`;
    const { icon, text } = splitEmoji(g.name);
    const title = g.fromEnvelope && icon ? `<span class="goal-sticker" aria-hidden="true">${esc(icon)}</span>${esc(text)}` : esc(g.name);
    const source = g.fromEnvelope ? 'Envelope target' : goalSourceText(g);
    return `<article class="card goal-card ${done ? 'done' : g.by && !st.onTrack ? 'behind' : ''}">
      <header class="loan-head">
        <h3>${title}</h3>
        ${edit}
      </header>
      <div class="hint">${esc(source)}${g.by ? ` · by ${esc(fmtMonth(g.by))}` : ''}</div>
      <div class="goal-top">
        <div class="goal-pct">${pct}<small>%</small></div>
        <div class="goal-amounts"><b>${esc(money(st.value))}</b> of ${esc(money(g.amount))}
          ${done ? '' : `<div class="hint">${esc(money(st.remaining))} to go</div>`}</div>
      </div>
      <div class="goal-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(g.name)} progress">
        <i style="width:${pct}%"></i>${ticks}</div>
      <ol class="milestones">${stones}</ol>
      <div class="goal-forecast">${forecast}</div>
      <div class="chart goal-chart" id="goal-chart-${esc(g.id.replace(':', '-'))}"></div>
    </article>`;
  }

  function renderGoals() {
    $('#goals-month').textContent = `Progress as of ${fmtMonth(month)}`; // printed under the heading
    const ownGoals = budget.goals || [];
    const allGoals = [...ownGoals, ...B.envelopeGoals(budget)];
    const statuses = B.goalStatuses(budget, allGoals, month).map((st, i) => [allGoals[i], st]); // one pass for all of them
    const own = statuses.slice(0, ownGoals.length);
    const fromEnv = statuses.slice(ownGoals.length);
    const parts = [];
    if (own.length) {
      if (fromEnv.length) parts.push('<h3 class="sub-h goal-section">Your goals</h3>');
      parts.push(...own.map(([g, st]) => goalCard(g, st)));
    }
    if (fromEnv.length) {
      parts.push(`<div class="goal-section"><h3 class="sub-h">From envelope targets</h3>
        <p class="hint">Envelopes with a "Have a balance" target. Edit them from the envelope.</p></div>`);
      parts.push(...fromEnv.map(([g, st]) => goalCard(g, st)));
    }
    $('#goal-list').innerHTML = parts.length ? parts.join('') : `<section class="card"><p class="empty">No goals yet. Use "New goal" to set one, such as an emergency fund
      across your savings accounts or a net worth you want to reach. Envelopes with a "Have a balance" target show here too.</p></section>`;

    for (const [g, st] of statuses) {
      const el = document.getElementById(`goal-chart-${g.id.replace(':', '-')}`);
      Charts.lines(el, {
        labels: st.history.map((h) => fmtMonth(h.month).split(' ')[0]),
        series: [
          { name: 'Saved', color: seriesColor(2), values: st.history.map((h) => h.value) },
          { name: 'Goal', color: seriesColor(6), values: st.history.map(() => g.amount) },
        ],
        fmt: money, fmtAxis: compact, label: `${g.name} over the last 12 months`, height: 170,
      });
    }

    // Celebrate each milestone once, the first time it is seen this month or later.
    // An envelope target keeps its celebrated milestone on the envelope.
    if (month >= thisMonth()) setTimeout(() => celebrateGoals(statuses, fromEnv), 0);
  }

  // Run after drawing, so drawing the page never changes the budget itself.
  function celebrateGoals(statuses, fromEnv) {
    if (currentView !== 'goals') return;
    {
      // An envelope target seen here for the first time starts from where it is.
      let silent = false;
      for (const [g, st] of fromEnv) {
        const env = budget.envelopes.find((e) => e.id === g.envelopeId);
        if (env && env.goalCelebrated === undefined) { env.goalCelebrated = st.milestone; g.celebrated = st.milestone; silent = true; }
      }
      if (silent) scheduleSave();
      const fresh = statuses.filter(([g, st]) => st.milestone > (g.celebrated || 0));
      if (fresh.length) {
        const [g, st] = fresh[0];
        for (const [goal, s2] of fresh) {
          if (goal.fromEnvelope) {
            const env = budget.envelopes.find((e) => e.id === goal.envelopeId);
            if (env) env.goalCelebrated = s2.milestone;
          } else goal.celebrated = s2.milestone;
        }
        scheduleSave();
        celebrate(st.milestone === 100 ? `🎉 You reached ${g.name}!` : `🎉 ${g.name} is ${st.milestone}% there`);
        Sounds.play(st.milestone === 100 ? 'bigFanfare' : 'chime');
      }
    }
  }

  let editingGoal = null;
  function renderGoalPicks(selected = []) {
    const f = $('#goal-form');
    const source = f.source.value;
    const box = $('#goal-picks');
    if (source === 'networth') {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    box.hidden = false;
    const items = source === 'accounts'
      ? budget.accounts.map((a) => ({ id: a.id, label: a.name, sub: money(B.accountBalance(budget, a.id)) }))
      : budget.envelopes.filter((e) => !B.isHidden(budget, e) || selected.includes(e.id)).map((e) => ({ id: e.id, label: e.name, sub: e.group }));
    box.innerHTML = `<legend>${source === 'accounts' ? 'Accounts' : 'Envelopes'}</legend>${items.length ? items.map((it) => `<label class="check">
      <input type="checkbox" name="pick" value="${esc(it.id)}" ${selected.includes(it.id) ? 'checked' : ''}>
      <span>${esc(it.label)} <span class="optional">${esc(it.sub)}</span></span></label>`).join('') : '<p class="hint">None yet.</p>'}`;
  }
  $('#goal-form').source.addEventListener('change', () => renderGoalPicks());

  function openGoal(id) {
    const g = id && (budget.goals || []).find((x) => x.id === id);
    editingGoal = g ? g.id : null;
    const f = $('#goal-form');
    f.reset();
    $('#goal-error').hidden = true;
    clearInvalid(f);
    $('#goal-title').textContent = g ? g.name : 'New goal';
    $('#goal-delete').hidden = !g;
    f.name.value = g ? g.name : '';
    f.amount.value = g ? B.toInput(g.amount) : '';
    f.by.value = g && g.by ? g.by : '';
    f.source.value = g ? g.source : 'accounts';
    renderGoalPicks(g ? g.ids : []);
    $('#goal-dialog').showModal();
  }

  $('#goal-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const fields = {
      name: f.name.value,
      amount: B.parseMoney(f.amount.value),
      by: f.by.value || null,
      source: f.source.value,
      ids: [...f.querySelectorAll('input[name=pick]:checked')].map((i) => i.value),
    };
    const problem = tryChange(() => {
      if (Number.isNaN(fields.amount)) throw new Error('Enter an amount like 10000.00.');
      if (editingGoal) B.updateGoal(budget, editingGoal, fields);
      else B.addGoal(budget, fields);
    }, `${editingGoal ? 'Changed' : 'Added'} the goal ${fields.name}`);
    clearInvalid(f);
    if (problem) {
      $('#goal-error').textContent = problem;
      $('#goal-error').hidden = false;
      markInvalid(Number.isNaN(fields.amount) ? f.amount : !fields.name.trim() ? f.name : null, $('#goal-error'));
      return;
    }
    $('#goal-dialog').close();
  });

  // Loans: off-budget accounts with loan details, plus a calculator.

  const L = Loans;
  const loanExtra = {}; // what-if extra payment per loan, not saved
  const parseRate = (v) => {
    const text = String(v ?? '').replace('%', '').replace(',', '.').trim();
    return text === '' ? NaN : Number(text);
  };
  function duration(months) {
    const y = Math.floor(months / 12);
    const m = months % 12;
    const parts = [];
    if (y) parts.push(`${y} year${y === 1 ? '' : 's'}`);
    if (m || !y) parts.push(`${m} month${m === 1 ? '' : 's'}`);
    return parts.join(' ');
  }
  // Balance at the end of each year, for charts. Shorter schedules pad with 0.
  function yearlyBalances(schedules, startBalance) {
    const longest = Math.max(...schedules.map((s) => s.rows.length));
    const points = [];
    for (let i = 0; i <= longest; i += 12) points.push(i);
    if (points[points.length - 1] !== longest) points.push(longest);
    const labels = points.map((i) => {
      const row = schedules[0].rows[Math.max(0, i - 1)] || schedules.find((s) => s.rows[i - 1]).rows[i - 1];
      return i === 0 ? 'Now' : row && row.month ? row.month.slice(0, 4) : `Year ${Math.ceil(i / 12)}`;
    });
    const series = schedules.map((s) => points.map((i) => (i === 0 ? startBalance : s.rows[i - 1] ? s.rows[i - 1].balance : 0)));
    return { labels, series };
  }

  function loanTransactions(id) {
    return budget.transactions.filter((t) => t.accountId === id);
  }

  function whatIfText(a, st) {
    if (st.paidOff) return '';
    if (!loanExtra[a.id]) return 'Enter an amount to see how much sooner you would be debt free.';
    if (st.faster.neverPaysOff) return 'Still not enough to cover the interest.';
    if (st.interestSaved == null) return `Debt free in <b>${esc(fmtMonth(st.faster.payoffMonth))}</b>.`;
    return `Debt free in <b>${esc(fmtMonth(st.faster.payoffMonth))}</b>, <b>${esc(duration(st.monthsSaved))}</b> sooner, saving <b>${esc(money(st.interestSaved))}</b> in interest.`;
  }

  function drawLoanChart(a, st) {
    const el = document.getElementById(`loan-chart-${esc(a.id)}`);
    if (!el) return;
    if (st.paidOff || st.plan.neverPaysOff) { el.hidden = true; return; }
    el.hidden = false;
    const scheds = st.faster && !st.faster.neverPaysOff ? [st.plan, st.faster] : [st.plan];
    const { labels, series } = yearlyBalances(scheds, st.owed);
    Charts.lines(el, {
      labels,
      series: series.map((values, k) => ({ name: k ? 'With extra payments' : 'Owed', color: seriesColor(k ? 2 : 1), values })),
      fmt: money, fmtAxis: compact, label: `${a.name}: amount owed over time`,
    });
  }

  // Typing an extra payment updates only that loan's what-if line and chart,
  // so the page is never rebuilt under the cursor.
  let extraTimer = null;
  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (!t.matches('[data-loan-extra]')) return;
    clearTimeout(extraTimer);
    extraTimer = setTimeout(() => {
      const a = budget.accounts.find((x) => x.id === t.dataset.loanExtra);
      if (!a || !a.loan) return;
      const text = t.value.trim();
      const cents = text ? B.parseMoney(text) : 0;
      loanExtra[a.id] = Number.isNaN(cents) || cents < 0 ? 0 : cents;
      const st = L.loanStatus(a.loan, loanTransactions(a.id), { today: todayISO(), extra: loanExtra[a.id] });
      const box = document.querySelector(`.what-if[data-loan="${CSS.escape(a.id)}"] p`);
      if (box) box.innerHTML = whatIfText(a, st);
      drawLoanChart(a, st);
    }, 200);
  });

  function renderLoans() {
    const loans = budget.accounts.filter((a) => a.loan);
    const today = todayISO();
    $('#loan-list').innerHTML = loans.length ? loans.map((a) => {
      const st = L.loanStatus(a.loan, loanTransactions(a.id), { today, extra: loanExtra[a.id] || 0 });
      const pct = st.progress == null ? null : Math.round(st.progress * 100);
      const interestThisMonth = loanTransactions(a.id).some((t) => t.payee === 'Interest' && t.date.slice(0, 7) === today.slice(0, 7));
      const payoff = st.paidOff ? 'Paid off'
        : st.plan.neverPaysOff ? 'Never at this payment: it does not cover the interest'
        : `${fmtMonth(st.plan.payoffMonth)} · in ${duration(st.plan.months)}`;
      return `<article class="card loan-card">
        <header class="loan-head">
          <h3>${esc(a.name)}</h3>
          <span class="hint">${esc(String(a.loan.rate))}% a year · ${esc(money(a.loan.payment))} a month</span>
        </header>
        <div class="loan-top">
          <div><div class="label">Owed</div><div class="loan-owed">${esc(money(st.owed))}</div></div>
          ${pct == null ? '' : `<div class="loan-progress"><div class="label">${pct}% repaid</div>
            <div class="tbar fund-full" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(a.name)} repaid"><i style="width:${pct}%"></i></div>
            <div class="hint">${esc(money(st.principalRepaid))} of ${esc(money(a.loan.original))}</div></div>`}
        </div>
        <dl class="facts">
          <div><dt>Paid off</dt><dd>${esc(payoff)}</dd></div>
          ${st.paidOff ? '' : `<div><dt>Interest this month</dt><dd>${esc(money(st.monthlyInterest))}</dd></div>`}
          ${st.interestPaid == null ? '' : `<div><dt>Interest paid so far</dt><dd>${esc(money(st.interestPaid))}</dd></div>`}
          ${st.paidOff || st.plan.neverPaysOff ? '' : `<div><dt>Interest still to pay</dt><dd>${esc(money(st.plan.totalInterest))}</dd></div>`}
        </dl>
        ${st.paidOff ? '' : `<div class="what-if" data-loan="${esc(a.id)}">
          <label class="inline-label">Pay extra each month <input type="text" inputmode="decimal" data-loan-extra="${esc(a.id)}" value="${loanExtra[a.id] ? B.toInput(loanExtra[a.id]) : ''}" placeholder="0.00"></label>
          <p>${whatIfText(a, st)}</p>
        </div>
        <div class="chart loan-chart" id="loan-chart-${esc(a.id)}"></div>`}
        <div class="row">
          ${st.paidOff ? '' : `<button type="button" class="btn sm" data-action="loan-interest" data-id="${esc(a.id)}" data-amount="${st.monthlyInterest}"
            title="Adds the interest to the amount owed">${interestThisMonth ? '✓ Interest recorded this month' : `Record interest (${esc(money(st.monthlyInterest))})`}</button>`}
          <button type="button" class="btn sm" data-action="edit-loan" data-id="${esc(a.id)}">Edit details</button>
          <button type="button" class="btn sm" data-action="open-account" data-id="${esc(a.id)}">Open account</button>
        </div>
      </article>`;
    }).join('') : `<section class="card"><p class="empty">No loans tracked yet. Use "Track a loan" to add a mortgage, car loan or personal loan,
      or try the calculator below and track the result.</p></section>`;

    for (const a of loans) drawLoanChart(a, L.loanStatus(a.loan, loanTransactions(a.id), { today, extra: loanExtra[a.id] || 0 }));
    renderCalculator();
  }

  // Calculator

  function calcInput() {
    const f = $('#calc-form');
    const amount = B.parseMoney(f.amount.value);
    const rate = parseRate(f.rate.value);
    const years = Number(f.years.value);
    const extraText = f.extra.value.trim();
    const extra = extraText ? B.parseMoney(extraText) : 0;
    if (!f.start.value) f.start.value = B.shiftMonth(thisMonth(), 1);
    const rateChanges = f.kind.value === 'variable'
      ? [...document.querySelectorAll('#rate-change-rows .rc-row')].map((row) => ({
        after: Math.round(Number(row.querySelector('[name=rcYear]').value) * 12),
        rate: parseRate(row.querySelector('[name=rcRate]').value),
      })).filter((c) => c.after > 0 && Number.isFinite(c.rate))
      : [];
    if (Number.isNaN(amount) || amount <= 0) return { error: 'Enter the amount to borrow.' };
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) return { error: 'Enter an interest rate between 0 and 100.' };
    if (!(years >= 1 && years <= 50)) return { error: 'Enter a term between 1 and 50 years.' };
    if (Number.isNaN(extra) || extra < 0) return { error: 'Extra payment must be an amount.' };
    return { amount, rate, months: Math.round(years * 12), extra, rateChanges, start: f.start.value };
  }

  let lastCalc = null;
  function renderCalculator() {
    $('#rate-changes').hidden = $('#calc-form').kind.value !== 'variable';
    const c = calcInput();
    if (c.error) {
      lastCalc = null;
      $('#calc-kpis').innerHTML = `<p class="status bad">${esc(c.error)}</p>`;
      $('#calc-chart').innerHTML = '';
      $('#calc-table').innerHTML = '';
      return;
    }
    const base = L.schedule({ principal: c.amount, annualRate: c.rate, months: c.months, rateChanges: c.rateChanges, startMonth: c.start });
    const fast = c.extra > 0
      ? L.schedule({ principal: c.amount, annualRate: c.rate, months: c.months, rateChanges: c.rateChanges, extra: c.extra, startMonth: c.start })
      : null;
    lastCalc = { ...c, payment: base.payment };
    const tiles = [
      ['Monthly payment', money(base.payment), c.rateChanges.length ? 'at the starting rate' : 'fixed for the whole term'],
      ['Total interest', money(base.totalInterest), `${Math.round((base.totalInterest / c.amount) * 100)}% of the amount borrowed`],
      ['Total paid', money(base.totalPaid), `over ${duration(base.months)}`],
      ['Paid off', fmtMonth(base.payoffMonth), duration(base.months)],
    ];
    if (fast) {
      tiles.push(['With extra payments', fmtMonth(fast.payoffMonth), `${duration(base.months - fast.months)} sooner`]);
      tiles.push(['Interest saved', money(base.totalInterest - fast.totalInterest), `paying ${money(base.payment + c.extra)} a month`]);
    }
    $('#calc-kpis').innerHTML = tiles.map(([k, v, sub]) => `<div class="kpi"><div class="kpi-label">${esc(k)}</div><div class="kpi-value">${esc(v)}</div><div class="kpi-sub">${esc(sub)}</div></div>`).join('');
    sizeKpiValues($('#calc-kpis'));

    const { labels, series } = yearlyBalances(fast ? [base, fast] : [base], c.amount);
    Charts.lines($('#calc-chart'), {
      labels,
      series: series.map((values, k) => ({ name: k ? 'With extra payments' : 'Owed', color: seriesColor(k ? 2 : 1), values })),
      fmt: money, fmtAxis: compact, label: 'Amount owed over time',
    });

    const shown = fast || base;
    if ($('#calc-table-mode').value === 'month') {
      $('#calc-table').innerHTML = `<table class="report-table calc-table"><thead><tr><th>Month</th><th class="num">Rate</th><th class="num">Payment</th><th class="num">Interest</th><th class="num">Principal</th><th class="num">Owed after</th></tr></thead>
        <tbody>${shown.rows.map((r) => `<tr><td>${esc(fmtMonth(r.month))}</td><td class="num">${esc(String(r.rate))}%</td><td class="num">${esc(money(r.payment))}</td>
          <td class="num">${esc(money(r.interest))}</td><td class="num">${esc(money(r.principal))}</td><td class="num">${esc(money(r.balance))}</td></tr>`).join('')}</tbody></table>`;
    } else {
      $('#calc-table').innerHTML = `<table class="report-table calc-table"><thead><tr><th>Year</th><th class="num">Paid</th><th class="num">Interest</th><th class="num">Principal</th><th class="num">Owed at the end</th></tr></thead>
        <tbody>${L.byYear(shown.rows).map((y) => `<tr><td>${esc(y.year)}</td><td class="num">${esc(money(y.payment))}</td>
          <td class="num">${esc(money(y.interest))}</td><td class="num">${esc(money(y.principal))}</td><td class="num">${esc(money(y.balance))}</td></tr>`).join('')}</tbody></table>`;
    }
  }

  let calcTimer = null;
  $('#calc-form').addEventListener('input', () => {
    clearTimeout(calcTimer);
    calcTimer = setTimeout(renderCalculator, 150);
  });
  $('#calc-form').addEventListener('submit', (ev) => ev.preventDefault());
  $('#calc-table-mode').addEventListener('change', renderCalculator);

  function addRateChangeRow(year = '', rate = '') {
    const row = document.createElement('div');
    row.className = 'rc-row';
    row.innerHTML = `<label>After year <input type="number" name="rcYear" min="1" max="50" value="${esc(year)}"></label>
      <label>New rate (%) <input type="text" name="rcRate" inputmode="decimal" value="${esc(rate)}"></label>
      <button type="button" class="icon" data-action="remove-rate-change" aria-label="Remove this rate change">&times;</button>`;
    $('#rate-change-rows').appendChild(row);
  }

  // Loan details dialog. accountId: edit that account; null: track a new one.
  let editingLoan = null;
  function openLoan(accountId, prefill = null) {
    const f = $('#loan-form');
    f.reset();
    $('#loan-error').hidden = true;
    editingLoan = accountId;
    const acct = accountId && budget.accounts.find((a) => a.id === accountId);
    const free = budget.accounts.filter((a) => a.offBudget && !a.loan);
    f.account.innerHTML = `${free.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (owes ${esc(money(-B.accountBalance(budget, a.id)))})</option>`).join('')}
      <option value="new">A new account…</option>`;
    if (prefill) f.account.value = 'new';
    $('#loan-account-field').hidden = !!acct;
    $('#loan-remove').hidden = !(acct && acct.loan);
    $('#loan-title').textContent = acct ? `${acct.name}: loan details` : 'Track a loan';
    const loan = acct && acct.loan;
    const src = prefill || loan || {};
    f.rate.value = src.rate != null ? String(src.rate) : '';
    f.payment.value = src.payment ? B.toInput(src.payment) : '';
    f.original.value = src.original ? B.toInput(src.original) : '';
    f.startDate.value = src.startDate || '';
    f.name.value = prefill ? prefill.name || '' : '';
    f.owed.value = prefill && prefill.owed ? B.toInput(prefill.owed) : '';
    syncLoanFields();
    $('#loan-dialog').showModal();
  }
  function syncLoanFields() {
    const isNew = !editingLoan && $('#loan-form').account.value === 'new';
    $('#loan-name-field').hidden = !isNew;
    $('#loan-owed-field').hidden = !isNew;
  }
  $('#loan-form').account.addEventListener('change', syncLoanFields);

  $('#loan-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const fail = (msg) => { $('#loan-error').textContent = msg; $('#loan-error').hidden = false; };
    let loan;
    try {
      const original = f.original.value.trim() ? B.parseMoney(f.original.value) : null;
      if (Number.isNaN(original)) throw new Error('Original amount must be an amount like 150000.00.');
      loan = L.normalizeLoan({ rate: parseRate(f.rate.value), payment: B.parseMoney(f.payment.value), original, startDate: f.startDate.value || null });
    } catch (err) {
      fail(err.message);
      return;
    }
    const problem = tryChange(() => {
      let target = editingLoan && budget.accounts.find((a) => a.id === editingLoan);
      if (!target) {
        if (f.account.value === 'new') {
          const owed = B.parseMoney(f.owed.value);
          if (!f.name.value.trim()) throw new Error('Give the loan a name.');
          if (Number.isNaN(owed) || owed <= 0) throw new Error('Enter how much is owed today.');
          target = B.addAccount(budget, { name: f.name.value, balance: -owed, date: todayISO(), offBudget: true });
        } else {
          target = budget.accounts.find((a) => a.id === f.account.value);
        }
      }
      if (!target) throw new Error('Pick an account.');
      target.loan = loan;
    }, 'Saved the loan details');
    if (problem) { fail(problem); return; }
    $('#loan-dialog').close();
  });

  // Backup

  function exportBackup() {
    const blob = new Blob([JSON.stringify(budget, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), {
      href: url,
      download: `envelo-backup-${todayISO()}.json`,
    });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importBackup(file) {
    if (!file) return;
    try {
      const next = B.fromJSON(JSON.parse(await file.text()));
      if (!confirm(`Replace your current data with ${next.envelopes.length} envelopes and ${next.transactions.length} transactions?`)) return;
      attempt(() => { budget = next; }, null, { quiet: 'Imported the backup' });
    } catch (err) {
      showError('Import failed: ' + err.message);
    }
  }

  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  // "Tue 20 Oct" (with the year when it is not this year).
  // A register date: the ISO text for Classic, a readable one for Studio (CSS picks which shows).
  function ledgerDate(d) {
    const [y, mo, day] = String(d).split('-').map(Number);
    const nice = y ? intlFormat('date', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(y, mo - 1, day)) : d;
    return `<time datetime="${esc(d)}" title="${esc(d)}"><span class="d-iso">${esc(d)}</span><span class="d-nice">${esc(nice)}</span></time>`;
  }
  function fmtDay(d) {
    const [y, mo, day] = d.split('-').map(Number);
    const opts = { weekday: 'short', day: 'numeric', month: 'short' };
    if (y !== new Date().getFullYear()) opts.year = 'numeric';
    return new Date(y, mo - 1, day).toLocaleDateString(undefined, opts);
  }
  function fmtMonth(m) {
    const [y, mo] = m.split('-').map(Number);
    return new Date(y, mo - 1, 1).toLocaleString(undefined, { month: 'short', year: 'numeric' });
  }

  function describeTarget(e) {
    const t = e.target;
    if (t.type === 'percent') return B.targetText(t, { money, monthAmount: e.monthAmount });
    const amt = money(t.amount);
    switch (t.type) {
      case 'monthly': return `${amt} every month${t.until ? ` until ${fmtMonth(t.until)}` : ''}`;
      case 'weekly': return `${amt} every ${WEEKDAYS[t.weekday]} (${money(e.monthAmount)} this month)`;
      case 'refill': return `Refill up to ${amt}`;
      case 'balance': return `Have ${amt}`;
      case 'byDate': return `Have ${amt} by ${fmtMonth(t.date)}`;
      case 'repeating': return `${amt} every ${t.every === 1 ? 'month' : `${t.every} months`}, due ${fmtMonth(e.due)}`;
      default: return '';
    }
  }

  // Envelope dialogs: sticker, name, group (or a new one) and parent envelope.
  const STICKERS = ['🛒', '🍎', '🥖', '☕', '🍽️', '🍕', '🍷', '🏠', '🔑', '⚡', '💧', '🔥', '📶', '📱', '💻', '🚗', '⛽', '🚌', '🚲', '✈️',
    '🏖️', '🧳', '🎁', '🎉', '🎬', '🎮', '🎵', '📚', '🎨', '🏃', '💪', '💊', '🩺', '🦷', '👕', '👟', '💇', '🧴', '🐶', '🐱',
    '👶', '🎓', '🧸', '🛠️', '🔧', '🪴', '🧾', '💳', '🏦', '💰', '🐷', '🛟', '📈', '🎯', '❤️', '⭐'];
  function envFieldsFor(f) {
    return { sticker: f.sticker, btn: f.querySelector('.sticker-btn'), grid: f.querySelector('.sticker-grid'),
      group: f.querySelector('.group-select'), newGroup: f.newGroup, newField: f.querySelector('.new-group-field'),
      parent: f.querySelector('.parent-select') };
  }
  function setSticker(f, emoji) {
    const el = envFieldsFor(f);
    el.sticker.value = emoji;
    el.btn.textContent = emoji || '＋';
    el.btn.classList.toggle('empty', !emoji);
    el.grid.hidden = true;
    el.btn.setAttribute('aria-expanded', 'false');
  }
  function toggleStickers(f) {
    const el = envFieldsFor(f);
    if (!el.grid.innerHTML) {
      el.grid.innerHTML = `${STICKERS.map((e) => `<button type="button" data-action="set-sticker" data-emoji="${e}" aria-label="${e}">${e}</button>`).join('')}
        <button type="button" class="none" data-action="set-sticker" data-emoji="">No sticker</button>`;
    }
    el.grid.hidden = !el.grid.hidden;
    el.btn.setAttribute('aria-expanded', String(!el.grid.hidden));
  }
  // Fill the fields. selfId: the envelope being edited (it cannot be its own parent).
  function fillEnvFields(f, nameField, { name = '', group = null, parentId = null, selfId = null } = {}) {
    const el = envFieldsFor(f);
    const { icon, text } = splitEmoji(name);
    f[nameField].value = icon ? text : name;
    setSticker(f, icon || '');
    const groups = B.groupNames(budget);
    const pick = group || groups[0] || 'General';
    const all = groups.includes(pick) ? groups : [...groups, pick];
    el.group.innerHTML = `${all.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}
      <option value="__new">＋ New group…</option>`;
    el.group.value = pick;
    el.newGroup.value = '';
    el.newField.hidden = true;
    const hasChildren = !!selfId && budget.envelopes.some((e) => e.parentId === selfId);
    const parents = budget.envelopes.filter((e) => !e.parentId && e.id !== selfId);
    el.parent.innerHTML = `<option value="">No, it is a main envelope</option>
      ${groups.map((g) => {
        const list = parents.filter((e) => e.group === g);
        return list.length ? `<optgroup label="${esc(g)}">${list.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('')}</optgroup>` : '';
      }).join('')}`;
    el.parent.value = parentId || '';
    el.parent.disabled = hasChildren;
    el.parent.title = hasChildren ? 'This envelope has sub-envelopes, so it stays a main envelope.' : '';
    syncEnvGroup(f);
  }
  function syncEnvGroup(f) {
    const el = envFieldsFor(f);
    const parent = el.parent.value && budget.envelopes.find((e) => e.id === el.parent.value);
    if (parent) el.group.value = parent.group;
    el.group.disabled = !!parent;
    el.newField.hidden = !!parent || el.group.value !== '__new';
    if (!el.newField.hidden && document.activeElement === el.group) setTimeout(() => el.newGroup.focus(), 0);
  }
  function readEnvFields(f, nameField) {
    const el = envFieldsFor(f);
    const text = f[nameField].value.trim();
    if (!text && !el.sticker.value) throw new Error('Give the envelope a name.');
    const name = el.sticker.value ? `${el.sticker.value} ${text}`.trim() : text;
    const parentId = el.parent.disabled ? undefined : el.parent.value || null;
    let group = el.group.value;
    if (group === '__new') {
      group = el.newGroup.value.trim();
      if (!group) throw new Error('Give the new group a name.');
    }
    return { name, group, parentId };
  }
  for (const f of [$('#env-form'), $('#target-form')]) {
    f.querySelector('.group-select').addEventListener('change', () => syncEnvGroup(f));
    f.querySelector('.parent-select').addEventListener('change', () => syncEnvGroup(f));
  }
  function openNewEnvelope({ group = null, parentId = null } = {}) {
    const f = $('#env-form');
    f.reset();
    fillEnvFields(f, 'name', { group, parentId });
    $('#env-dialog').showModal();
    setTimeout(() => f.name.focus(), 30);
  }

  let editingTarget = null;
  function openTarget(envId) {
    const env = budget.envelopes.find((e) => e.id === envId);
    if (!env) return;
    editingTarget = envId;
    const t = env.target || (env.goal ? { type: 'balance', amount: env.goal } : null);
    const f = $('#target-form');
    $('#target-title').textContent = env.name;
    $('#target-error').hidden = true;
    fillEnvFields(f, 'envName', { name: env.name, group: env.group, parentId: env.parentId, selfId: env.id });
    $('#add-sub-btn').hidden = !!env.parentId;
    carryMonth = month;
    f.carryOverspending.checked = B.carriesIn(env, month);
    syncCarryText();
    f.envHidden.checked = !!env.hidden;
    const others = budget.envelopes.filter((e) => e.id !== envId);
    const used = budget.transactions.some((t) => t.envelopeId === envId)
      || (budget.recurring || []).some((r) => r.envelopeId === envId);
    f.moveTo.innerHTML = others.map((e) => `<option value="${esc(e.id)}">${esc(e.group)} · ${esc(e.name)}</option>`).join('');
    $('#move-to-field').hidden = !used;
    f.querySelector('.danger-zone').open = false;
    f.type.value = t ? t.type : '';
    f.amount.value = t && t.type !== 'percent' ? B.toInput(t.amount) : '';
    f.percent.value = t && t.type === 'percent' ? String(t.percent) : '';
    f.until.value = t && t.until ? t.until : '';
    f.date.value = t && t.date ? t.date : '';
    f.every.value = t && t.every ? t.every : 12;
    f.next.value = t && t.next ? t.next : month;
    f.weekday.value = t && t.weekday != null ? t.weekday : 1;
    syncTargetFields();
    $('#target-dialog').showModal();
  }

  function syncTargetFields() {
    const type = $('#target-form').type.value;
    document.querySelectorAll('#target-form [data-for]').forEach((el) => {
      el.hidden = !el.dataset.for.split(' ').includes(type);
    });
  }
  $('#target-form').type.addEventListener('change', syncTargetFields);

  // The carry box says from which month overspending carries: where the
  // carrying that reaches the month on screen started, or that month itself
  // (ticking or unticking the box changes that month on, never earlier ones).
  let carryMonth = null;
  function syncCarryText() {
    const f = $('#target-form');
    const env = budget.envelopes.find((e) => e.id === editingTarget);
    const span = env && f.carryOverspending.checked ? B.carrySpan(budget, env, carryMonth) : null;
    $('#carry-text').textContent = !span ? `Carry overspending from ${fmtMonth(carryMonth)}`
      : span.until === span.from ? `Carry overspending in ${fmtMonth(span.from)}`
        : `Carry overspending from ${fmtMonth(span.from)}${span.until ? ` until ${fmtMonth(span.until)}` : ''}`;
  }
  $('#target-form').carryOverspending.addEventListener('change', syncCarryText);

  $('#target-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const type = f.type.value;
    let target = null;
    if (type === 'percent') {
      const raw = String(f.percent.value).trim();
      target = { type, percent: /^\d+([.,]\d{1,2})?$/.test(raw) ? Number(raw.replace(',', '.')) : NaN };
    } else if (type) {
      const amount = B.parseMoney(f.amount.value);
      target = { type, amount: Number.isNaN(amount) ? 0 : amount };
      if (type === 'monthly' && f.until.value) target.until = f.until.value;
      if (type === 'byDate') target.date = f.date.value;
      if (type === 'repeating') { target.every = Number(f.every.value); target.next = f.next.value; }
      if (type === 'weekly') target.weekday = Number(f.weekday.value);
    }
    const problem = tryChange(() => {
      B.updateEnvelope(budget, editingTarget, {
        ...readEnvFields(f, 'envName'), carryOverspending: f.carryOverspending.checked, month: carryMonth,
        hidden: f.envHidden.checked,
      });
      B.setTarget(budget, editingTarget, target);
    }, 'Changed the envelope');
    if (problem) {
      $('#target-error').textContent = problem;
      $('#target-error').hidden = false;
      return;
    }
    $('#target-error').hidden = true;
    $('#target-dialog').close();
  });

  async function importActual(file) {
    if (!file) return;
    if (/\.zip$/i.test(file.name) || /zip/.test(file.type)) {
      await importActualZip(file);
      return;
    }
    try {
      const text = await file.text();
      let result;
      const ok = attempt(() => { result = B.importTransactionsCsv(budget, text); }, null, { quiet: 'Imported transactions from a CSV file' });
      if (!ok) return;
      const parts = [`Imported ${result.imported} transactions (${result.income} income).`];
      if (result.envelopesCreated) parts.push(`Created ${result.envelopesCreated} envelopes.`);
      if (result.duplicates) parts.push(`Skipped ${result.duplicates} already imported.`);
      if (result.skipped) parts.push(`Skipped ${result.skipped} transfers or uncategorized rows.`);
      parts.push('Budgeted amounts are not in the export, so assign money to your envelopes now.');
      alert(parts.join('\n'));
    } catch (err) {
      showError('Import failed: ' + err.message);
    }
  }

  // Full Actual export: the server reads the zip and returns a budget, which
  // replaces the current one only after the user confirms.
  async function importActualZip(file) {
    setSync('Reading the Actual export…');
    let res;
    try {
      const r = await fetch('/api/import/actual', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/zip' },
        body: file,
      });
      res = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(res.error || `Import failed (${r.status}).`);
    } catch (err) {
      setSync('');
      showError('Import failed: ' + err.message);
      return;
    }
    setSync('');
    const s = res.summary;
    const lines = [
      `Import "${s.name || 'Actual budget'}"?`,
      '',
      `${s.accounts} accounts, ${s.envelopes} envelopes, ${s.transactions} transactions (${s.transfers} transfers), budgeted amounts for ${s.months} months.`,
    ];
    if (s.offBudgetSkipped) lines.push(`${s.offBudgetSkipped} transactions in off-budget accounts are left out.`);
    if (s.uncategorized) lines.push(`${s.uncategorized} uncategorized transactions go to an "Uncategorized" envelope.`);
    if (s.negativeBudgetsSkipped) lines.push(`${s.negativeBudgetsSkipped} negative budgeted amounts are left out.`);
    if (s.held) lines.push(`Actual was holding ${B.formatMoney(s.held.amount, res.budget.currency)} for next month (${s.held.month}). Envelo has no holds: that money shows in Ready to Assign.`);
    lines.push('', 'This REPLACES everything currently in Envelo. Export a backup first if unsure.');
    if (!confirm(lines.join('\n'))) return;
    const next = B.fromJSON(res.budget, { trusted: true });
    attempt(() => { budget = next; }, null, { quiet: 'Imported the Actual budget' });
  }

  // ---- Company page and the CRM connection ----
  // Business documents (Moloni invoices and bills, Shopify payouts) come from
  // the owner's CRM through Envelo's server, which keeps them apart from the
  // budget: the budget stays the cash view, the documents explain it. The CRM
  // token is write-only: sent once when saved, never shown or sent back.
  // Everything the CRM sends is outside text: it goes in with esc() or
  // textContent only, and a document link is used only when it is http(s).
  // The server's status shape (GET /api/crm), in its key order.
  const CRM_OFF = { configured: false, url: null, lastSyncAt: null, lastError: null, skipped: 0, lastWarning: null, documentCount: 0, health: null, healthAt: null, healthError: null, running: false };
  const IVA_PERIOD_KEY = 'envelo.ivaPeriod';
  const IVA_ENV_KEY = 'envelo.ivaEnvelope';
  const PROFIT_BY_KEY = 'envelo.profitBy';
  let crm = { ...CRM_OFF };
  let crmKnown = false; // GET /api/crm has answered since signing in
  let crmUnreachable = ''; // before it has: 'offline', or why the server did not answer (VS-14)
  let crmBusy = ''; // 'save', 'sync' or 'disconnect' while that request runs
  let crmNote = ''; // a CRM request that failed (failed syncs are crm.lastError)
  let crmPoll = null; // the next status check while a sync runs on the server
  let crmPollSpent = 0; // visible time spent checking this round (hidden time does not count)
  let crmPollMark = 0; // when the current visible stretch of checking began, 0 when not counting
  let crmPollParked = false; // the tab was hidden: checks wait until it is visible again
  let crmUrlEdited = false; // the address field was changed since the last save
  let crmGaveUp = false; // checked for 10 minutes; the sync goes on in the background
  let crmEpoch = 0; // bumped on sign-out: an answer meant for the previous session is dropped
  const CRM_POLL_MS = 3000;
  const CRM_POLL_LIMIT = 10 * 60 * 1000;
  const CRM_STILL = 'Still syncing in the background — check back in a few minutes.';
  let co = { docs: null, error: '', loading: false }; // what the Company page shows
  let coSeq = 0;
  let coAlertText = '';
  let coMessageHtml = '';
  let ivaOptionsHtml = '';
  let coDrawnWith = null; // what the Company page was last drawn from (see renderCompany)

  const readKey = (k, fallback) => { try { return localStorage.getItem(k) || fallback; } catch { return fallback; } };
  const writeKey = (k, v) => { try { localStorage.setItem(k, v); } catch { /* applies until reload */ } };
  // Whether this account's CRM was connected when last seen on this device is the sidebar's Company hint
  // (rememberNav): offline, the menu keeps its Company item and the page says it is offline (VS-14).
  // A request that never reached the server (fetch rejects), as opposed to an answer with an error.
  const isOffline = (err) => !!err && !err.status
    && (navigator.onLine === false || (err.name === 'TypeError' && /fetch|network|load failed/i.test(String(err.message))));
  // An error in plain words. A proxy's error page (HTML, say a 502) fails in api() as it is parsed, before
  // its status is read: an error that is a SyntaxError or has no status says the server did not answer.
  const plainError = (err, fallback) => (err && (err.name === 'SyntaxError' || (!err.status && !isOffline(err)))
    ? 'The server did not answer.' : (err && err.message) || fallback);
  const showCompanyNav = (on) => document.querySelectorAll('.nav-company').forEach((el) => { el.hidden = !on; });
  const eur = (c) => B.formatMoney(c, 'EUR');
  const compactEur = (c) => {
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR', notation: 'compact', maximumFractionDigits: 1 }).format(c / 100); } catch { return eur(c); }
  };
  const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\/\S+$/i.test(u) ? u : null);
  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const fmtNum = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 1 });
  // "20 Nov", with the year when it is not this year. The two formatters are made once: the
  // Company page dates every open document (PERF-12).
  const dateFormats = new Map();
  function fmtDate(d) {
    const [y, mo, day] = String(d || '').split('-').map(Number);
    if (!y || !mo || !day) return '—';
    const withYear = y !== new Date().getFullYear();
    let f = dateFormats.get(withYear);
    if (!f) {
      f = new Intl.DateTimeFormat(undefined, withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
      dateFormats.set(withYear, f);
    }
    return f.format(new Date(y, mo - 1, day));
  }
  const monthShort = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(y, mo - 1, 1).toLocaleString(undefined, { month: 'short' }); };
  const dayNumber = (d) => Date.parse(`${d}T00:00:00Z`) / 86400000;
  function inDays(d) {
    const n = Math.round(dayNumber(d) - dayNumber(todayISO()));
    if (!Number.isFinite(n)) return '';
    return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago`;
  }
  // "4 minutes ago", "yesterday".
  function ago(iso) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const s = Math.round((t - Date.now()) / 1000);
    const a = Math.abs(s);
    if (a < 60) return 'just now';
    const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
    if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
    if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
    if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), 'day');
    return `on ${fmtDate(new Date(t).toISOString().slice(0, 10))}`;
  }
  // "Q4 2026", "November 2026", or the two dates.
  function periodName(start, end) {
    const [y, m] = String(start || '').split('-').map(Number);
    const [y2, m2] = String(end || '').split('-').map(Number);
    if (!y || !m) return '';
    if (y === y2 && m === m2) return new Date(y, m - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' });
    if (y === y2 && m2 - m === 2 && (m - 1) % 3 === 0) return `Q${(m - 1) / 3 + 1} ${y}`;
    return `${fmtDate(start)} – ${fmtDate(end)}`;
  }
  const quarterName = (q) => { const m = /^(\d{4})-Q([1-4])$/.exec(q || ''); return m ? `Q${m[2]} ${m[1]}` : String(q || ''); };

  // The CRM's address as the server normalises it ("http://host:8080/").
  const crmAddress = (u) => String(u || '').replace(/\/+$/, '').toLowerCase();
  function applyCrm(status) {
    const before = crm;
    crm = status && typeof status === 'object' ? { ...CRM_OFF, ...status } : { ...CRM_OFF };
    crmKnown = true;
    crmUnreachable = '';
    showCompanyNav(crm.configured);
    rememberNav('company', !!crm.configured);
    const field = $('#crm-url');
    if (crm.url && !crmUrlEdited && document.activeElement !== field) field.value = String(crm.url).replace(/\/$/, '');
    // Nothing from another CRM is shown (I9): after the address changes, or once the server says
    // it holds nothing and has never synced, documents fetched before are dropped and loaded again.
    const moved = before.configured && crm.configured && crmAddress(before.url) !== crmAddress(crm.url);
    const emptied = crm.configured && !crm.lastSyncAt && !Number(crm.documentCount) && !!(co.docs && co.docs.length);
    if (!crm.configured || moved || emptied) {
      invalidateFinance();
      coSeq++; // a Company page load still on its way is from before: dropped
      co = { docs: null, error: '', loading: false };
    }
    if (!crm.running) crmGaveUp = false;
    if (crm.running && crm.configured && !crmPoll && !crmPollParked && !crmGaveUp) pollCrm();
  }
  function forgetCrm() {
    crmEpoch++;
    clearTimeout(crmPoll);
    crmPoll = null;
    crmPollSpent = 0;
    crmPollMark = 0;
    crmPollParked = false;
    crmGaveUp = false;
    crmUrlEdited = false;
    crm = { ...CRM_OFF };
    crmKnown = false;
    crmUnreachable = '';
    crmBusy = '';
    crmNote = '';
    invalidateFinance();
    // A Company page load still on its way belongs to the previous session: drop it.
    coSeq++;
    co = { docs: null, error: '', loading: false };
    showCompanyNav(false);
    $('#crm-form').reset();
    crmFormError('');
  }
  async function loadCrm() {
    if (!account) return;
    const epoch = crmEpoch;
    // Connected when last seen here: the menu item shows before the server answers (and offline).
    if (!crmKnown && readKey(navHintKey('company', account.email), '') === '1') showCompanyNav(true);
    try {
      const status = await api('GET', '/api/crm');
      if (epoch !== crmEpoch) return;
      applyCrm(status);
    } catch (err) {
      if (epoch !== crmEpoch) return;
      if (err.status !== 404) {
        // Offline, or no answer: keep what is shown. Not known yet, the Company page says why.
        if (!crmKnown) {
          crmUnreachable = isOffline(err) ? 'offline' : plainError(err, 'The server did not answer.');
          renderCrm();
        }
        return;
      }
      applyCrm(null); // a server without the CRM connection
    }
    renderCrm();
  }
  window.addEventListener('online', () => {
    if (!account) return;
    if (currentView === 'company') openCompany();
    else if (!crmKnown) loadCrm();
  });
  const crmSyncing = () => crmBusy === 'sync' || (!!crm.running && !crmGaveUp);

  // Redraw only what shows the CRM: the Settings card and the Company page (applyCrm sets the
  // menu item). Never the whole app: an answer that arrives while someone types must not wipe it.
  function renderCrm() {
    renderCrmSettings();
    if (currentView === 'company') renderCompany();
  }

  // A long sync answers 202 and goes on in the background: ask every 3 seconds until it is
  // done, not while the tab is hidden, and for 10 minutes of visible time at most. Then the
  // Settings card offers "Check again" (and opening Settings checks once).
  const pollClock = () => crmPollSpent + (crmPollMark ? Date.now() - crmPollMark : 0);
  function resetPollClock() {
    crmPollSpent = 0;
    crmPollMark = 0;
  }
  function pollCrm(delay = CRM_POLL_MS) {
    clearTimeout(crmPoll);
    if (!crmPollMark && !document.hidden) crmPollMark = Date.now();
    crmPoll = setTimeout(pollCrmNow, delay);
  }
  async function pollCrmNow() {
    clearTimeout(crmPoll);
    crmPoll = null;
    if (!account) return;
    if (document.hidden) {
      // Hidden: stop the clock and wait for the page to be shown again.
      if (crmPollMark) crmPollSpent += Date.now() - crmPollMark;
      crmPollMark = 0;
      crmPollParked = true;
      return;
    }
    if (!crmPollMark && !crmGaveUp) crmPollMark = Date.now();
    const epoch = crmEpoch;
    let status = null;
    try {
      status = await api('GET', '/api/crm');
    } catch {
      // Offline for a moment: ask again next time.
    }
    if (epoch !== crmEpoch || !account) return;
    if (status) applyCrm(status); // a finished sync clears crmGaveUp
    if (crm.running && crm.configured) {
      // Still running: give up after 10 minutes of looking, only ever after asking.
      if (!crmGaveUp && pollClock() >= CRM_POLL_LIMIT) {
        crmGaveUp = true;
        resetPollClock();
      }
      if (crmGaveUp) {
        clearTimeout(crmPoll);
        crmPoll = null;
      } else if (!crmPoll) pollCrm();
      renderCrm();
      return;
    }
    resetPollClock();
    await syncFinished();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !crmPollParked) return;
    crmPollParked = false;
    // Back on the page: ask straight away, before anything is given up.
    if (account) pollCrmNow();
  });
  // Opening Settings after giving up checks once more.
  function crmSettingsOpened() {
    if (crmGaveUp && crm.running && crm.configured && account) pollCrmNow();
  }
  async function syncFinished() {
    invalidateFinance();
    renderCrm();
    if (currentView === 'company') await refreshCompany({ force: true });
  }
  async function crmSync() {
    if (crmBusy || crmSyncing() || !crm.configured) return;
    const epoch = crmEpoch;
    crmBusy = 'sync';
    crmNote = '';
    crmGaveUp = false;
    resetPollClock();
    renderCrm();
    try {
      const res = await api('POST', '/api/crm/sync', {});
      if (epoch !== crmEpoch) return;
      if (res && res.running && res.configured === undefined) crm = { ...crm, running: true };
      else applyCrm(res);
    } catch (err) {
      if (epoch !== crmEpoch) return;
      crmNote = plainError(err, 'The server did not answer.');
    }
    crmBusy = '';
    if (crm.running && crm.configured) {
      if (!crmPoll) pollCrm();
      renderCrm();
      return;
    }
    await syncFinished();
  }

  // Settings: Connect the CRM.
  function crmFormError(msg) {
    const el = $('#crm-form-error');
    el.textContent = msg || '';
    el.hidden = !msg;
  }
  // The address the CRM answers on: http(s), a host and maybe a port, nothing more.
  function crmOrigin(value) {
    let u;
    try { u = new URL(value); } catch { return null; }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.pathname !== '/' || u.search || u.hash) return null;
    return u.origin;
  }
  $('#crm-url').addEventListener('input', () => { crmUrlEdited = true; });
  $('#crm-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (crmBusy) return;
    const urlField = $('#crm-url');
    const tokenField = $('#crm-token');
    const url = crmOrigin(urlField.value.trim());
    const token = tokenField.value.trim();
    if (!url) {
      crmFormError("Enter the CRM's address only, like http://192.168.1.50:8080 (no path, user name or password).");
      urlField.focus();
      return;
    }
    if (!token || /\s/.test(token)) {
      crmFormError(token ? 'The token has a space in it. Copy it again from the CRM.'
        : crm.configured ? 'Paste the token again to save a change. Envelo never shows the saved one.' : 'Paste the token you created in the CRM.');
      tokenField.focus();
      return;
    }
    crmFormError('');
    // Write-only: the field is emptied straight away, so the token never stays in the page.
    tokenField.value = '';
    crmBusy = 'save';
    crmNote = '';
    renderCrm();
    const epoch = crmEpoch;
    let ok = false;
    try {
      const status = await api('PUT', '/api/crm', { url, token });
      if (epoch !== crmEpoch) return;
      crmUrlEdited = false;
      applyCrm(status);
      ok = true;
    } catch (err) {
      if (epoch !== crmEpoch) return;
      crmFormError(`${plainError(err, 'The server did not answer.')} Paste the token again to retry.`);
    }
    crmBusy = '';
    invalidateFinance();
    renderCrm();
    if (ok) {
      toast('Saved. Fetching documents from the CRM…');
      crmSync();
    }
  });
  function openCrmSettings() {
    goTo('settings');
    setTimeout(() => {
      $('#crm-card').scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
      $('#crm-url').focus({ preventScroll: true });
    }, 0);
  }
  function openCrmDisconnect() {
    const n = Number(crm.documentCount) || 0;
    $('#crm-purge').checked = false;
    $('#crm-purge-text').textContent = n ? `Also delete the downloaded invoices (${plural(n, 'document')})` : 'Also delete the downloaded invoices';
    $('#crm-dialog').showModal();
  }
  async function crmDisconnect(purge) {
    $('#crm-dialog').close();
    if (crmBusy) return;
    crmBusy = 'disconnect';
    renderCrm();
    const epoch = crmEpoch;
    try {
      const status = await api('DELETE', `/api/crm${purge ? '?purge=1' : ''}`);
      if (epoch !== crmEpoch) return;
      crmUrlEdited = false;
      applyCrm(status);
      invalidateFinance();
      crmNote = '';
      crmFormError('');
      $('#crm-token').value = '';
      toast(`Disconnected${purge ? ', and the downloaded invoices deleted' : ''}. Revoke the token in the CRM's Settings too.`);
    } catch (err) {
      if (epoch !== crmEpoch) return;
      crmNote = plainError(err, 'The server did not answer.');
    }
    crmBusy = '';
    renderCrm();
  }
  function crmStatusText() {
    if (!crmKnown) return '';
    const n = Number(crm.documentCount) || 0;
    if (!crm.configured) return n ? `Not connected. ${plural(n, 'document')} from before ${n === 1 ? 'is' : 'are'} still stored here.` : 'Not connected.';
    if (crmGaveUp && crm.running) return `Connected to ${String(crm.url || 'the CRM').replace(/\/$/, '')} · ${plural(n, 'document')}. ${CRM_STILL}`;
    const when = crmSyncing() ? 'syncing…' : crm.lastSyncAt ? `last sync ${ago(crm.lastSyncAt)}` : 'not synced yet';
    // The server normalises the address ("http://host:8080/"); shown without the trailing slash.
    const where = crm.url ? String(crm.url).replace(/\/$/, '') : 'the CRM';
    return `Connected to ${where} · ${when} · ${plural(n, 'document')}`;
  }
  // Each source as the CRM's health check sees it: "Moloni ✓ synced 2 hours ago", "Shopify ✗ <its error>".
  function crmSourcesHtml() {
    if (!crm.configured) return '';
    const h = crm.health && typeof crm.health === 'object' ? crm.health : null;
    const lines = [];
    for (const [key, name] of [['moloni', 'Moloni'], ['shopify', 'Shopify']]) {
      const src = h && h[key];
      if (!src || typeof src !== 'object') continue;
      if (src.ok === false) {
        lines.push(`<li class="bad">${name} ✗ ${esc(typeof src.error === 'string' && src.error ? src.error : 'not working')}</li>`);
      } else {
        const when = src.last_sync ? ago(src.last_sync) : '';
        lines.push(`<li class="ok">${name} ✓ ${when ? `synced ${esc(when)}` : 'connected'}</li>`);
      }
    }
    // The health check failing is not a failed sync: a warning, with the last health known above it.
    if (crm.healthError) lines.push(`<li class="warn">Could not check the sources just now: ${esc(String(crm.healthError))}</li>`);
    // Documents the last syncs skipped (the CRM sent them in a form Envelo cannot read): a warning too.
    if (crm.lastWarning) lines.push(`<li class="warn">${esc(String(crm.lastWarning))}</li>`);
    return lines.length ? `<ul class="crm-sources">${lines.join('')}</ul>` : '';
  }
  // Sync now while a request runs: busy, not disabled, so the keyboard focus stays on it
  // (a disabled button drops it to the page). crmSync ignores the press meanwhile.
  function busyButton(btn, busy) {
    btn.disabled = false;
    if (busy) btn.setAttribute('aria-disabled', 'true');
    else btn.removeAttribute('aria-disabled');
  }
  function renderCrmSettings() {
    const on = crm.configured;
    const syncing = crmSyncing();
    $('#crm-sync').hidden = !on;
    $('#crm-check').hidden = !(on && crmGaveUp && crm.running);
    $('#crm-check').disabled = !!crmBusy;
    $('#crm-disconnect').hidden = !on;
    $('#crm-save').disabled = !!crmBusy;
    busyButton($('#crm-sync'), !!crmBusy || syncing);
    $('#crm-disconnect').disabled = !!crmBusy;
    $('#crm-save').textContent = crmBusy === 'save' ? 'Saving…' : 'Save';
    $('#crm-sync').textContent = syncing ? 'Syncing…' : 'Sync now';
    $('#crm-token').placeholder = on ? 'Saved (hidden)' : 'Paste the token from the CRM';
    $('#crm-status').textContent = crmStatusText();
    const sources = crmSourcesHtml();
    const health = $('#crm-health');
    if (health.dataset.html !== sources) { health.innerHTML = sources; health.dataset.html = sources; }
    health.hidden = !sources;
    const err = crmNote || (on && crm.lastError ? `Last sync failed: ${crm.lastError}` : '');
    const box = $('#crm-error');
    if (box.textContent !== err) box.textContent = err;
    box.hidden = !err;
  }

  // The Company page.
  async function openCompany() {
    await loadCrm();
    await refreshCompany();
  }
  async function refreshCompany({ force = false } = {}) {
    const seq = ++coSeq;
    if (!crm.configured) {
      co = { docs: null, error: '', loading: false };
      if (currentView === 'company') renderCompany();
      return;
    }
    co = { ...co, loading: true };
    if (currentView === 'company') renderCompany();
    let next;
    try {
      // The status loadCrm has just fetched: no second GET /api/crm.
      const docs = await loadFinanceDocs({ force, status: crmKnown ? crm : undefined });
      next = { docs: docs || [], error: '', loading: false };
    } catch (err) {
      next = { docs: co.docs, error: plainError(err, 'The documents could not be loaded.'), offline: isOffline(err), loading: false };
    }
    if (seq !== coSeq) return;
    co = next;
    if (currentView === 'company') renderCompany();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && account && currentView === 'company') openCompany();
  });

  function companyState() {
    if (!crm.configured) return crmKnown ? 'disconnected' : crmUnreachable ? 'offline' : 'loading';
    if (!F) return 'error';
    if (co.docs === null) return co.error ? (co.offline ? 'offline' : 'error') : 'loading';
    if (co.docs.length) return 'ready';
    return crm.lastError || co.error ? 'error' : 'empty';
  }

  function renderCompany() {
    const view = $('#view-company');
    let state = companyState();
    const syncing = crmSyncing();
    const n = Number(crm.documentCount) || 0;
    $('#co-sync-line').textContent = !crm.configured ? ''
      : syncing ? 'Syncing with the CRM…'
      : crmGaveUp && crm.running ? CRM_STILL
      : `${crm.lastSyncAt ? `Last sync ${ago(crm.lastSyncAt)}` : 'Not synced yet'} · ${plural(n, 'document')}`;
    const btn = $('#co-sync-btn');
    btn.hidden = !crm.configured;
    busyButton(btn, !!crmBusy || syncing);
    btn.textContent = syncing ? 'Syncing…' : 'Sync now';

    const problems = [];
    if (crm.configured) {
      if (crmNote) problems.push(crmNote);
      if (!F) problems.push('The company calculations did not load. Reload the page.');
      // Offline with nothing loaded yet, the message below says so; with documents, they stay.
      if (co.error && !co.offline) problems.push(`The documents could not be loaded: ${co.error}`);
      else if (co.error && co.docs) problems.push('You are offline: showing the documents loaded before.');
      if (crm.lastError) problems.push(`The last sync failed: ${crm.lastError}${co.docs && co.docs.length ? ' Showing what was fetched before.' : ''}`);
    }
    if (state === 'ready') {
      // Charts measure their container, so the body is shown before drawing.
      $('#company-body').hidden = false;
      // Drawn again only when what it shows can have changed: the documents, the budget, the day,
      // a choice on this page, the look or the window's width (PERF-12: opening the page drew it
      // twice, once more when the documents came back the same).
      const root = document.documentElement;
      const drawKey = [co.docs, budget, changeCount, todayISO(), readKey(IVA_PERIOD_KEY, ''), readKey(IVA_ENV_KEY, ''), readKey(PROFIT_BY_KEY, ''),
        root.dataset.style, root.dataset.theme, window.innerWidth];
      if (!coDrawnWith || drawKey.some((v, i) => v !== coDrawnWith[i])) {
        coDrawnWith = null;
        try {
          drawCompany();
          coDrawnWith = drawKey;
        } catch (err) {
          state = 'error';
          problems.push(`Envelo could not read these documents: ${err.message}`);
        }
      }
    }
    const alertBox = $('#co-alert');
    const alertText = problems.join('\n');
    if (alertText !== coAlertText) {
      coAlertText = alertText;
      alertBox.innerHTML = problems.map((p) => `<p>${esc(p)}</p>`).join('');
    }
    alertBox.hidden = !alertText;
    // Some documents were skipped: the figures leave them out. Details are in Settings.
    const warnBox = $('#co-crm-warn');
    const warnHtml = crm.configured && crm.lastWarning
      ? '<b>Some documents from the CRM could not be read</b> and are left out here. <button type="button" class="link" data-action="crm-settings">See Settings</button>'
      : '';
    if (warnBox.dataset.html !== warnHtml) { warnBox.innerHTML = warnHtml; warnBox.dataset.html = warnHtml; }
    warnBox.hidden = !warnHtml;

    view.dataset.state = state;
    view.setAttribute('aria-busy', String(state === 'loading'));
    $('#company-body').hidden = state !== 'ready';
    const msg = $('#co-message');
    // The message is drawn again as a sync starts and ends: the focus stays on its button, or
    // moves to the header's Sync now when the message goes (checked before it is hidden).
    const focused = msg.contains(document.activeElement) && document.activeElement !== msg ? document.activeElement.dataset.action || '' : '';
    msg.hidden = state === 'ready';
    const html = state === 'ready' ? '' : companyMessage(state, syncing);
    if (html !== coMessageHtml) {
      coMessageHtml = html;
      msg.innerHTML = html;
      if (focused) {
        // Its button gone (Try again loads the page, a sync ends): the header's Sync now, else the
        // page's title, so the focus never drops to the page (I3).
        const same = msg.hidden ? null : msg.querySelector(`[data-action="${focused}"]`);
        let target = same || (!btn.hidden ? btn : null);
        if (!target && currentView === 'company') {
          target = $('#co-title');
          target.setAttribute('tabindex', '-1');
        }
        if (target) target.focus({ preventScroll: true });
      }
    }
  }

  function companyMessage(state, syncing) {
    const syncBtn = (cls) => `<button type="button" class="btn ${cls}" data-action="crm-sync"${syncing || crmBusy ? ' aria-disabled="true"' : ''}>${syncing ? 'Syncing…' : 'Sync now'}</button>`;
    if (state === 'loading') return '<p class="co-loading">Loading documents…</p>';
    if (state === 'offline') {
      const offline = crm.configured || crmUnreachable === 'offline';
      return `<div class="co-empty"><h3 class="co-h">${offline ? 'You are offline' : 'Envelo could not reach its server'}</h3>
        <p>${offline ? 'The Company page loads its documents from the server, so it needs a connection. Your budget still works offline.'
          : `${esc(crmUnreachable)} The Company page loads its documents from the server.`}</p>
        <button type="button" class="btn primary" data-action="co-retry">Try again</button></div>`;
    }
    if (state === 'disconnected') {
      return `<div class="co-empty"><h3 class="co-h">Connect your CRM</h3>
        <p>See what clients owe you, the bills to pay, IVA for the quarter, profit and how long your cash lasts, worked out from your CRM's invoices, bills and Shopify payouts.</p>
        <button type="button" class="btn primary" data-action="crm-settings">Open Settings</button></div>`;
    }
    if (state === 'empty') {
      return `<div class="co-empty"><h3 class="co-h">No documents yet</h3>
        <p>${crm.lastSyncAt ? `The last sync (${esc(ago(crm.lastSyncAt))}) found no invoices, bills or payouts.` : 'Envelo has not fetched anything from the CRM yet.'} Sync now to fetch them.</p>
        ${syncBtn('primary')}</div>`;
    }
    return `<div class="co-empty"><h3 class="co-h">Nothing to show yet</h3>
      <p>The problem is described above. Check the address and token in Settings, then sync again.</p>
      <div class="row">${syncBtn('primary')}<button type="button" class="btn" data-action="crm-settings">Open Settings</button></div></div>`;
  }

  function drawCompany() {
    const today = todayISO();
    const docs = co.docs;
    const byId = new Map(docs.map((d) => [d.id, d]));
    // Documents already linked to a transaction count as paid.
    const linkedDocIds = new Set(budget.transactions.filter((t) => t.docId).map((t) => t.docId));
    const owed = F.owedToYou(docs, today, { linkedDocIds });
    const bills = F.billsToPay(docs, today, { linkedDocIds });
    const period = readKey(IVA_PERIOD_KEY, 'quarter') === 'month' ? 'month' : 'quarter';
    const ivaEnv = ivaEnvelope();
    const iva = F.ivaPeriod(docs, { period, today, payments: ivaPayments(ivaEnv, today), creditMarks: ivaCreditMarks() });
    const run = F.runway(budget, today);
    const fc = F.forecast(budget, docs, { days: 90, today, linkedDocIds });
    // What is still to pay: never less than zero, as a credit only moves on to later returns.
    const ivaOwing = Math.max(0, Number.isFinite(iva.totalDue) ? iva.totalDue : Number(iva.due) || 0);
    const ivaCredit = -Math.min(0, Number(iva.carryOut) || 0);

    const late = (r) => (r.overdueTotal > 0 ? `<span class="co-bad">${esc(eur(r.overdueTotal))} overdue</span>` : 'Nothing overdue');
    const kpi = (label, value, sub) => `<div class="co-kpi"><div class="co-kpi-label">${esc(label)}</div><div class="co-kpi-value">${value}</div><div class="co-kpi-sub">${sub}</div></div>`;
    $('#co-kpis').innerHTML = [
      kpi('Owed to you', esc(eur(owed.total)), late(owed)),
      kpi('Bills to pay', esc(eur(bills.total)), late(bills)),
      kpi('IVA to pay', esc(eur(ivaOwing)), ivaOwing > 0 ? ivaPayBy(iva, today)
        : ivaCredit > 0 ? `${esc(eur(ivaCredit))} credit to carry forward` : 'Nothing to pay'),
      kpi('Runway', run.months === null ? '—' : `${esc(fmtNum(run.months))} <small>${run.months === 1 ? 'month' : 'months'}</small>`,
        run.monthsCounted === 0 ? 'Not enough history yet' : `cash ${esc(money(run.cash))}`),
    ].join('');
    // Each amount stays on one line, sized by its length to fit its tile (company.css); the
    // smaller "months" counts for about half its letters.
    $('#co-kpis').querySelectorAll('.co-kpi-value').forEach((v) => {
      const small = v.querySelector('small');
      v.style.setProperty('--len', String(Math.max(1, v.textContent.trim().length - (small ? small.textContent.length / 2 : 0))));
    });

    drawDocs('owed', owed, 'sale', byId);
    drawDocs('bills', bills, 'purchase', byId);
    drawIva(iva, period, ivaOwing, ivaEnv);
    drawProfit(docs, today);
    drawCash(run, fc);
  }

  // What each list last drew: the page is drawn again on every change (a sync, a toggle, an
  // edit) and the same thousands of rows are not put in again (PERF-12).
  const coDrawn = new Map();
  function drawHtml(id, html) {
    const el = $(`#${id}`);
    if (coDrawn.get(id) === html && el.innerHTML) return;
    coDrawn.set(id, html);
    el.innerHTML = html;
  }
  function drawDocs(key, res, side, byId) {
    const rows = res.rows || [];
    const lateRows = rows.filter((r) => r.overdue).length;
    const who = side === 'sale' ? 'Client' : 'Supplier';
    $(`#co-${key}-note`).innerHTML = rows.length
      ? `${esc(plural(rows.length, side === 'sale' ? 'open invoice' : 'open bill'))}${lateRows ? ` · <span class="co-bad">${lateRows} overdue</span>` : ''}`
      : '';
    // Open credit notes with no open document of the same party left to go against: listed,
    // never taken off another party's documents, and left out of the total.
    const left = (Array.isArray(res.leftover) ? res.leftover : []).filter((c) => c && Number(c.amount) > 0);
    const noteName = (c) => `${c.number ? String(c.number) : 'No number'}${c.party && typeof c.party.name === 'string' && c.party.name.trim() ? ` from ${c.party.name.trim()}` : ''}`;
    const leftHtml = left.length
      ? `<p class="co-period co-leftover">${left.length === 1 ? 'An open credit note is' : `${left.length} open credit notes are`} not taken off anything: no open ${side === 'sale' ? 'invoice of the same client' : 'bill of the same supplier'} is left. ${left.slice(0, 5).map((c) => esc(`${noteName(c)}, ${eur(c.amount)}${Number(c.total) > c.amount ? ` left of ${eur(c.total)}` : ''}`)).join('; ')}${left.length > 5 ? `; and ${left.length - 5} more` : ''}. ${left.length === 1 ? 'It is' : 'They are'} left out of the total.</p>`
      : '';
    if (!rows.length) {
      drawHtml(`co-${key}-table`, `<p class="co-none">${side === 'sale' ? 'Nothing is owed to you right now.' : 'No bills to pay right now.'}</p>${leftHtml}`);
      return;
    }
    const vatTotal = rows.reduce((t, r) => t + (Number(r.vat) || 0), 0);
    const body = rows.map((r) => {
      const doc = byId.get(r.id) || {};
      const name = r.party && typeof r.party.name === 'string' && r.party.name.trim() ? r.party.name.trim() : `${who} not named`;
      const num = r.number ? String(r.number) : '';
      const href = safeUrl(doc.url);
      const numHtml = !num ? '<span class="co-muted">No number</span>'
        : href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="Open ${esc(num)} in the CRM">${esc(num)}</a>` : esc(num);
      // Without a due date of its own a document is due 30 days after its date (Finance's dueDate).
      const dueDate = r.dueDate || r.due_date;
      const due = r.dueAssumed ? '<span class="co-muted">no due date (30 days assumed)</span>'
        : dueDate ? esc(fmtDate(dueDate))
          : `<span class="co-muted">${r.date ? `Issued ${esc(fmtDate(r.date))}` : 'No date'}</span>`;
      const badge = r.overdue ? `<span class="co-late">${esc(plural(Number(r.daysOverdue) || 0, 'day'))} overdue</span>` : '';
      const total = Number(doc.total) || 0;
      const credit = Number(r.credited) > 0
        ? `<span class="co-of">less ${esc(eur(r.credited))} credit note${(r.creditNotes || []).length > 1 ? 's' : ''} ${esc((r.creditNotes || []).join(', '))}</span>` : '';
      const of = (total > r.outstanding ? `<span class="co-of">of ${esc(eur(total))}</span>` : '') + credit;
      return `<tr class="co-row${r.overdue ? ' overdue' : ''}">
        <td class="co-party"><span class="co-name" title="${esc(name)}">${esc(name)}</span></td>
        <td class="co-num">${numHtml}</td>
        <td class="co-due">${due}${badge}</td>
        <td class="num co-out">${esc(eur(r.outstanding))}${of}</td>
        <td class="num co-vat" data-label="IVA">${esc(eur(Number(r.vat) || 0))}</td>
      </tr>`;
    }).join('');
    drawHtml(`co-${key}-table`, `<table class="co-table co-docs">
      <colgroup><col class="c-party"><col class="c-num"><col class="c-due"><col class="c-amt"><col class="c-vat"></colgroup>
      <thead><tr><th scope="col">${who}</th><th scope="col">Number</th><th scope="col">Due</th><th scope="col" class="num">Outstanding</th><th scope="col" class="num">IVA</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><th scope="row" colspan="3">Total${res.overdueTotal ? ` <span class="co-foot-late">· ${esc(eur(res.overdueTotal))} overdue</span>` : ''}</th>
        <td class="num co-out" id="co-${key}-total">${esc(eur(res.total))}</td><td class="num co-vat" data-label="IVA">${esc(eur(vatTotal))}</td></tr></tfoot>
    </table>${Number(res.credited) > 0 ? `<p class="co-period co-credit-note">Open credit notes (${esc(eur(res.credited))}) are taken off the same ${side === 'sale' ? "client's" : "supplier's"} open ${side === 'sale' ? 'invoices' : 'bills'}, earliest due first: the CRM does not say which one each belongs to.</p>` : ''}${leftHtml}`);
  }

  // The envelope IVA is kept in: the one picked on this device, else "IVA a entregar" by name.
  function ivaEnvelope() {
    const saved = readKey(IVA_ENV_KEY, '');
    if (saved === 'none') return null;
    const chosen = saved && budget.envelopes.find((e) => e.id === saved);
    if (chosen) return chosen;
    const named = budget.envelopes.filter((e) => String(e.name).toLowerCase().replace(/\s+/g, ' ').includes('iva a entregar'));
    return named.find((e) => !B.isHidden(budget, e)) || named[0] || null;
  }
  $('#co-iva-env').addEventListener('change', (ev) => {
    writeKey(IVA_ENV_KEY, ev.target.value || 'none');
    renderCompany();
  });

  // The owner's marks on earlier IVA credits, kept with the budget (budget.company.ivaCredits,
  // { "<start>/<end>": "refunded" | "carrying" }, see Finance.ivaPeriod). Without any, the
  // budget has no "company" key at all, as before.
  const IVA_CREDIT_KEY = /^\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/;
  const plainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const ivaCreditMarks = () => (plainObject(budget.company) && plainObject(budget.company.ivaCredits) ? budget.company.ivaCredits : null);
  // key: the mark's own period (a quarter's "Refunded" can cover a month's credit); credit: the
  // credit's line, which keeps the focus.
  function markIvaCredit(key, mark, credit = key) {
    if (!IVA_CREDIT_KEY.test(key) || !['refunded', 'carrying', ''].includes(mark)) return;
    const [start, end] = key.split('/');
    const name = periodName(start, end);
    const label = mark === 'refunded' ? `Credit from ${name} marked as refunded`
      : mark === 'carrying' ? `Credit from ${name} marked as still carrying` : `Mark cleared on the credit from ${name}`;
    attempt(() => {
      const company = plainObject(budget.company) ? { ...budget.company } : {};
      const marks = { ...(ivaCreditMarks() || {}) };
      if (mark) marks[key] = mark; else delete marks[key];
      if (Object.keys(marks).length) company.ivaCredits = marks; else delete company.ivaCredits;
      if (Object.keys(company).length) budget.company = company; else delete budget.company;
    }, label);
    // The line is drawn again: the focus goes to its first button (Undo is in the toast); with the
    // line gone, to another credit's button, else to the IVA card's title, never to the page.
    const buttons = [...document.querySelectorAll('#co-iva-more [data-action="co-credit-mark"]')];
    let again = buttons.find((b) => b.dataset.credit === credit) || buttons[0];
    if (!again) {
      again = $('#co-iva-h');
      again.setAttribute('tabindex', '-1');
    }
    again.focus({ preventScroll: true });
  }

  // What was spent from the IVA envelope. Finance counts a return as paid only when one of
  // these, in its window, is exactly its payment, so other spending from the same envelope
  // never makes IVA look paid. Null without an envelope.
  function ivaPayments(env, today) {
    if (!env) return null;
    return budget.transactions.filter((t) => t.envelopeId === env.id && t.amount < 0 && !t.transferId && t.date <= today)
      .map((t) => ({ date: t.date, amount: -t.amount }));
  }

  // When the IVA tile's amount is to be paid. Each return keeps its own deadline, so
  // "pay by 25 Feb" for one, or "€186.00 by 25 Feb" and "€500.00 by 25 May" on lines of
  // their own for several; an overdue one "was due 25 Nov". In a narrow tile a line wraps
  // after its amount or before an overdue date, indented, never inside an amount or a date.
  function ivaPayBy(iva, today) {
    const byDate = new Map();
    for (const p of Array.isArray(iva.toPay) ? iva.toPay : []) {
      if (!p || !(Number(p.amount) > 0) || !p.paymentDeadline) continue;
      byDate.set(p.paymentDeadline, (byDate.get(p.paymentDeadline) || 0) + Number(p.amount));
    }
    const dates = [...byDate.keys()].sort();
    const keep = (text) => esc(text).replace(/ /g, '\u00a0');
    const by = (d) => (d < today ? `${keep('was due')} ${keep(fmtDate(d))}` : keep(`by ${fmtDate(d)}`));
    if (dates.length <= 1) {
      const d = dates[0] || iva.paymentDeadline || iva.deadline;
      return d < today ? by(d) : `pay ${by(d)}`;
    }
    return dates.map((d) => `<span class="co-kpi-line">${keep(eur(byDate.get(d)))} ${by(d)}</span>`).join(' ');
  }
  function drawIva(iva, period, owing, env) {
    $('#co-iva-h').textContent = period === 'month' ? 'IVA this month' : 'IVA this quarter';
    document.querySelectorAll('#co-iva [data-period]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.period === period)));
    const name = periodName(iva.start, iva.end);
    $('#co-iva-period').textContent = period === 'month' ? name : `${name} · ${fmtDate(iva.start)} – ${fmtDate(iva.end)}`;
    const due = Number(iva.due) || 0;
    const carryIn = Math.min(0, Number(iva.carryIn) || 0);
    const payment = Number.isFinite(iva.payment) ? iva.payment : Math.max(0, due);
    const credit = -Math.min(0, Number(iva.carryOut) || 0);
    const filing = iva.filingDeadline || iva.deadline;
    const paying = iva.paymentDeadline || null;
    const when = (d) => `${esc(fmtDate(d))} <span class="co-muted">· ${esc(inDays(d))}</span>`;
    // A credit from earlier returns goes into this one: what is left to pay, or to carry on.
    $('#co-iva-figures').innerHTML = `
      <div><dt>IVA charged on sales</dt><dd data-k="charged">${esc(eur(iva.charged))}</dd></div>
      <div><dt>IVA deductible on purchases</dt><dd data-k="deductible">${esc(eur(iva.deductible))}</dd></div>
      <div class="co-dl-total"><dt>${due >= 0 ? 'IVA due' : 'IVA credit'}</dt><dd data-k="due">${esc(eur(Math.abs(due)))}</dd></div>
      ${carryIn < 0 ? `<div><dt>Credit from earlier returns</dt><dd data-k="carry">${esc(eur(carryIn))}</dd></div>
      <div class="co-dl-total"><dt>${payment > 0 ? 'To pay for this period' : 'Credit to carry forward'}</dt><dd data-k="payment">${esc(eur(payment > 0 ? payment : credit))}</dd></div>` : ''}
      <div><dt>Return due</dt><dd>${when(filing)}</dd></div>
      ${paying && payment > 0 ? `<div><dt>Payment due</dt><dd>${when(paying)}</dd></div>` : ''}`;
    // Earlier returns not yet past their payment date, each with its own deadline, and the
    // ones past it with no payment seen (for 60 days). A credit never reduces an earlier
    // payment: it goes into the next return. A payment counts as made once the IVA envelope
    // has spent exactly that amount, in one payment, after the period ended; until then it
    // reads "if not paid yet", or for an overdue one, which payment would clear it. The
    // unpaid lines and this period's payment add up to the tile.
    const prev = (Array.isArray(iva.previous) ? iva.previous : []).filter((p) => p && (Number(p.due) || Number(p.carryIn)));
    const unpaid = prev.filter((p) => Number(p.payment) > 0 && !p.paid);
    const prevLine = (p) => {
      const pname = esc(periodName(p.start, p.end));
      const pay = Number(p.payment) || 0;
      const out = -Math.min(0, Number(p.carryOut) || 0);
      const cin = -Math.min(0, Number(p.carryIn) || 0);
      const net = cin ? `${esc(eur(p.due))} less ${esc(eur(cin))} credit carried in` : '';
      if (pay > 0 && p.paid) {
        return `<p class="co-prev">${pname}: <b>${esc(eur(pay))}</b> paid from ${esc(env ? env.name : 'the IVA envelope')}${p.paidOn ? ` on ${esc(fmtDate(p.paidOn))}` : ''} ✓</p>`;
      }
      if (pay > 0 && p.overdue) {
        // Hedged, and says what clears it: the payment Envelo looks for, or a payment of exactly
        // this amount that may be it but did not count (too late, or counted for an older return).
        const day = (d) => esc(fmtDate(d)).replace(/ /g, '\u00a0'); // a date never splits
        const amt = esc(eur(pay));
        const same = p.samePayment;
        const hint = !env ? 'Pick the envelope you keep IVA in to see if it was paid.'
          : same && same.takenBy ? `The ${amt} paid on ${day(same.date)} may be this one; it was counted for ${esc(periodName(same.takenBy.start, same.takenBy.end))}.`
            : same ? `The ${amt} paid on ${day(same.date)} may be this one; only payments up to ${day(p.countsUntil)} count.`
              : `Envelo looks for one payment of exactly ${amt} from ${esc(env.name)} by ${day(p.countsUntil)}.`;
        return `<p class="co-prev co-prev-late">Overdue: <b>${amt}</b> for ${pname} was due ${day(p.paymentDeadline || p.filingDeadline)}, if not paid yet. ${hint}</p>`;
      }
      if (pay > 0) {
        return `<p class="co-prev">plus <b>${esc(eur(pay))}</b> still due for ${pname} (${net ? `${net}; ` : ''}pay by ${esc(fmtDate(p.paymentDeadline || p.filingDeadline))}), if not paid yet</p>`;
      }
      return `<p class="co-prev">${pname}: nothing to pay${net ? ` (${net})` : ''}${out ? `, <b>${esc(eur(out))}</b> credit carried into the next return` : ''}</p>`;
    };
    const rates = (Array.isArray(iva.byRate) ? iva.byRate : []).filter((r) => r && (r.charged || r.deductible));
    // Earlier credits: each one going into this return, and each one that stopped counting in the
    // last year, by age (12 months, from the return it went into) or by the owner's mark. A mark
    // says what Envelo cannot know: "Refunded" (a refund was asked for, so it stops counting now)
    // or "Still carrying" (it counts past 12 months, until used up).
    const credits = (Array.isArray(iva.credits) ? iva.credits : []).filter((c) => c && Number(c.amount) > 0 && IVA_CREDIT_KEY.test(String(c.key)));
    const lastReturn = (c) => periodName(c.until, `${B.shiftMonth(String(c.until).slice(0, 7), period === 'month' ? 0 : 2)}-01`);
    const creditLine = (c) => {
      const cname = periodName(c.start, c.end);
      const amt = `<b>${esc(eur(c.amount))}</b>`;
      // The mark may be on a period that holds this one (a quarter seen by month) or lies inside it
      // (a "refunded" month seen by quarter).
      const markKey = c.mark && IVA_CREDIT_KEY.test(String(c.markKey)) ? String(c.markKey) : c.key;
      const marked = markKey === c.key ? 'marked' : `${esc(periodName(...markKey.split('/')))} is marked`;
      const usedIn = c.usedIn && c.usedIn.start ? periodName(c.usedIn.start, c.usedIn.end) : '';
      const text = c.status === 'used' ? `${amt} credit from ${esc(cname)}: ${marked} as ${c.mark === 'refunded' ? 'refunded' : 'still carrying'}, used up in the return for ${esc(usedIn)}.`
        : c.mark === 'carrying' ? `${amt} credit from ${esc(cname)} goes into this return. Marked as still carrying: it counts until used up.`
          : c.mark === 'refunded' ? `${amt} credit from ${esc(cname)}: ${marked} as refunded, so it no longer goes into returns not filed yet.`
            : c.status === 'carried' ? `${amt} credit from ${esc(cname)} goes into this return. It counts up to the return for ${esc(lastReturn(c))}, then as refunded.`
              : `${amt} credit from ${esc(cname)} was not used within 12 months, so Envelo takes it as refunded.`;
      const act = (mark, label) => `<button type="button" class="btn sm" data-action="co-credit-mark" data-credit="${esc(c.key)}" data-key="${esc(mark ? c.key : markKey)}" data-mark="${mark}" aria-label="${esc(`${label}: the credit from ${cname}`)}">${label}</button>`;
      return `<div class="co-credit" data-key="${esc(c.key)}"><p class="co-prev">${text}</p>
        <div class="co-credit-acts">${c.mark ? act('', 'Clear mark') : `${act('refunded', 'Refunded')}${act('carrying', 'Still carrying')}`}</div></div>`;
    };
    $('#co-iva-more').innerHTML = prev.map(prevLine).join('')
      + (prev.length ? `<p class="co-prev co-prev-total" data-k="total">${owing > 0 ? `<b>${esc(eur(owing))}</b> to pay in all` : 'Nothing to pay in all'}${credit ? ` · <b>${esc(eur(credit))}</b> credit to carry forward` : ''}</p>` : '')
      + (credits.length ? `<div class="co-credits">${credits.map(creditLine).join('')}
        <p class="co-period">Refunded: you asked for it back, so it stops counting now. Still carrying: it is still carried forward, so it counts past 12 months until used up.</p></div>` : '')
      + (rates.length > 1 ? `<p class="co-period">By rate: ${rates.map((r) => esc(`${r.rate}%: ${eur(r.charged)} charged, ${eur(r.deductible)} deductible`)).join(' · ')}</p>` : '');

    const sel = $('#co-iva-env');
    const groups = new Map();
    for (const e of budget.envelopes) {
      if (B.isHidden(budget, e) && (!env || e.id !== env.id)) continue;
      if (!groups.has(e.group)) groups.set(e.group, []);
      groups.get(e.group).push(e);
    }
    const opts = `<option value="none">No envelope</option>${[...groups].map(([g, list]) => `<optgroup label="${esc(g)}">${list.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('')}</optgroup>`).join('')}`;
    if (opts !== ivaOptionsHtml) { ivaOptionsHtml = opts; sel.innerHTML = opts; }
    sel.value = env ? env.id : 'none';

    const aside = $('#co-iva-aside');
    // Earlier payments not seen leaving the envelope are counted, and said so.
    const unpaidSum = unpaid.reduce((s, p) => s + (Number(p.payment) || 0), 0);
    const names = unpaid.map((p) => esc(periodName(p.start, p.end)));
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');
    const maybe = unpaidSum ? ` ${esc(eur(unpaidSum))} of it is for ${list}, if not paid yet.` : '';
    if (owing <= 0) {
      aside.className = 'co-aside ok';
      aside.innerHTML = `<b>Nothing to set aside</b> <span>${prev.some((p) => p.paid) ? 'Earlier returns are paid. ' : ''}${due <= 0 ? 'The deductible IVA is at least the IVA charged.' : 'The credit from earlier returns covers it.'}</span>`;
    } else if (!env) {
      aside.className = 'co-aside';
      aside.innerHTML = `<b>${esc(eur(owing))} to pay</b> <span>Pick the envelope you keep IVA in to see how much more to set aside.${maybe}</span>`;
    } else {
      const available = B.envelopeStatus(budget, env.id, thisMonth()).available;
      const more = Number(F.ivaSetAside(iva, available).setAsideMore) || 0;
      aside.className = `co-aside ${more > 0 ? 'need' : 'ok'}`;
      aside.innerHTML = more > 0
        ? `<b>Set aside ${esc(eur(more))} more</b> <span>${esc(env.name)} has ${esc(eur(available))} of the ${esc(eur(owing))} to pay.${maybe}</span>`
        : `<b>Covered ✓</b> <span>${esc(env.name)} has ${esc(eur(available))} for the ${esc(eur(owing))} to pay.${maybe}</span>`;
    }
  }

  function drawProfit(docs, today) {
    const by = readKey(PROFIT_BY_KEY, 'month') === 'quarter' ? 'quarter' : 'month';
    document.querySelectorAll('#co-profit [data-by]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.by === by)));
    const six = F.profit(docs, { months: 6, today });
    let rows;
    if (by === 'quarter') {
      // The last 3 complete quarters and this one so far.
      const m = Number(today.slice(5, 7));
      const p = F.profit(docs, { months: 9 + ((m - 1) % 3) + 1, today });
      rows = (p.quarters || []).map((q) => ({ ...q, label: quarterName(q.quarter), short: quarterName(q.quarter) }));
    } else {
      rows = (six.months || []).map((r) => ({ ...r, label: fmtMonth(r.month), short: monthShort(r.month) }));
    }
    $('#co-profit-note').textContent = 'From the invoices and bills in the CRM, net of IVA, by document date.';
    Charts.columns($('#co-profit-chart'), {
      labels: rows.map((r) => r.short),
      series: [
        { name: 'Revenue', color: seriesColor(0), values: rows.map((r) => Math.max(0, r.revenue)) },
        { name: 'Costs', color: seriesColor(1), values: rows.map((r) => Math.max(0, r.costs)) },
      ],
      fmt: eur, fmtAxis: compactEur, label: `Revenue and costs per ${by}`,
    });
    const tone = (v) => (v < 0 ? 'neg' : v > 0 ? 'pos' : 'zero');
    // The roles keep it a table for screen readers when narrow phones lay it out as a grid.
    $('#co-profit-table').innerHTML = `<table class="co-table co-profit-table" role="table">
      <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">${by === 'quarter' ? 'Quarter' : 'Month'}</th><th scope="col" role="columnheader" class="num">Revenue</th><th scope="col" role="columnheader" class="num">Costs</th><th scope="col" role="columnheader" class="num">Profit</th></tr></thead>
      <tbody role="rowgroup">${[...rows].reverse().map((r) => `<tr role="row"><th scope="row" role="rowheader">${esc(r.label)}</th><td role="cell" class="num">${esc(eur(r.revenue))}</td><td role="cell" class="num">${esc(eur(r.costs))}</td><td role="cell" class="num co-pl ${tone(r.profit)}">${esc(eur(r.profit))}</td></tr>`).join('')}</tbody>
    </table>`;
    const sh = six.shopify && six.shopify.total ? six.shopify.total : null;
    const has = sh && (sh.sales || sh.fees || sh.refunds);
    $('#co-shopify').innerHTML = has
      ? `<dl class="co-dl co-dl-cols">
          <div><dt>Sales (before fees and refunds)</dt><dd>${esc(eur(sh.sales))}</dd></div>
          <div><dt>Fees</dt><dd>${esc(eur(-Math.abs(sh.fees)))}</dd></div>
          <div><dt>Refunds</dt><dd>${esc(eur(-Math.abs(sh.refunds)))}</dd></div>
          <div class="co-dl-total"><dt>Paid out to your bank</dt><dd>${esc(eur(Number.isFinite(sh.net) ? sh.net : sh.sales - sh.fees - sh.refunds))}</dd></div>
        </dl>`
      : '<p class="co-none">No Shopify payouts in the last 6 months.</p>';
  }

  function drawCash(run, fc) {
    const months = run.months;
    const burn = Number(run.avgMonthlyBurn) || 0;
    // The average is of the complete months since the first transaction, up to 3 (CO-9): with
    // none yet there is nothing to divide by, which is not "cash is not running down".
    const counted = Number.isInteger(run.monthsCounted) ? run.monthsCounted : 3;
    const span = counted === 1 ? 'the last complete month' : `the last ${counted} complete months`;
    $('#co-cash-note').textContent = 'Next 90 days';
    $('#co-runway').innerHTML = `
      <div class="co-kpi-label">Runway</div>
      <div class="co-big${months !== null && months < 3 ? ' short' : ''}">${months === null ? '—' : `${esc(fmtNum(months))} <small>${months === 1 ? 'month' : 'months'}</small>`}</div>
      <dl class="co-dl">
        <div><dt>Cash on budget accounts</dt><dd${run.cash < 0 ? ' class="co-bad"' : ''}>${esc(money(run.cash))}</dd></div>
        <div><dt>${burn >= 0 ? 'Average net outflow a month' : 'Average net inflow a month'}</dt><dd>${counted ? esc(money(Math.abs(burn))) : '<span class="co-muted">not known yet</span>'}</dd></div>
      </dl>
      <p class="co-period">${!counted
        ? `Not enough history yet: runway needs a complete month of transactions${run.countsFrom ? `, so it starts counting on ${esc(fmtDate(run.countsFrom))}` : ' on budget accounts'}.`
        : months === null
          ? `Money in covered money out over ${span}, so cash is not running down.`
          : `Cash divided by the average net outflow of ${span}.`}</p>`;
    const pts = Array.isArray(fc.points) ? fc.points : [];
    if (pts.length) {
      Charts.lines($('#co-forecast-chart'), {
        labels: pts.map((p) => fmtDate(p.date)),
        series: [{ name: 'Projected balance', color: seriesColor(0), values: pts.map((p) => p.balance) }],
        fmt: money, fmtAxis: compact, label: 'Projected balance for the next 90 days', height: 220,
      });
    } else {
      $('#co-forecast-chart').innerHTML = '';
    }
    const low = fc.low && typeof fc.low === 'object' ? fc.low : { balance: Number(fc.low) || 0, date: null };
    const warn = $('#co-forecast-warn');
    if (fc.firstNegative) {
      warn.hidden = false;
      warn.dataset.date = fc.firstNegative;
      warn.innerHTML = `<b>The balance goes below zero on ${esc(fmtDay(fc.firstNegative))}</b> <span>(${esc(inDays(fc.firstNegative))}). Lowest: <span class="co-bad">${esc(money(low.balance))}</span>${low.date ? ` on ${esc(fmtDate(low.date))}` : ''}.</span>`;
    } else {
      warn.hidden = true;
      delete warn.dataset.date;
    }
    const last = pts[pts.length - 1];
    $('#co-forecast-note').textContent = last
      ? `In 90 days: ${money(last.balance)}.${!fc.firstNegative && low.date ? ` Lowest ${money(low.balance)} on ${fmtDate(low.date)}.` : ''} From scheduled transactions, loan repayments, open invoices and open bills by due date.`
      : '';
  }

  // The page knows its own version; when the server has a newer one (an
  // update while the page was open, or a cache somewhere keeping old files),
  // offer a reload instead of running old code.
  const PAGE_VERSION = (document.querySelector('meta[name="envelo-version"]') || {}).content || null;
  let updateShown = false;
  function checkVersion() {
    fetch('/api/version', { cache: 'no-store' }).then((r) => r.json()).then((v) => {
      $('#version').textContent = `Envelo ${v.version}`;
      if (!PAGE_VERSION || v.version === PAGE_VERSION || updateShown) return;
      updateShown = true;
      const bar = document.createElement('div');
      bar.className = 'update-bar';
      bar.setAttribute('role', 'status');
      bar.innerHTML = `<span>Envelo ${esc(v.version)} is ready. This page is still running ${esc(PAGE_VERSION)}.</span>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn sm yellow';
      btn.textContent = 'Reload';
      btn.addEventListener('click', () => location.reload());
      bar.append(btn);
      document.body.append(bar);
    }).catch(() => {});
  }
  checkVersion();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });

  // Installable app: the service worker keeps it working offline. Browsers
  // only allow it over HTTPS (or on localhost).
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Start: restore the session if there is one.
  (async function boot() {
    try {
      const { user } = await api('GET', '/api/me');
      account = user;
      await loadBudget();
      showApp();
    } catch (err) {
      if (err.status === 401) {
        showAuth();
      } else {
        showAuth('Could not reach the Envelo server. Check the connection and reload.');
      }
    }
  })();
})();
