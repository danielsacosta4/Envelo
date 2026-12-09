# Studio Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Envelo 0.4.0 with the Studio look as the default (sidebar, KPI row, calm envelope table, envelope inspector) on every page, keeping today's poster look as a "Classic" style.

**Architecture:** One shared page structure (new markup in `index.html`, render functions in `src/app.js`). Look is chosen by `data-style="studio|classic"` on `<html>`. `src/styles.css` keeps the Classic look but reads borders, shadows and radii from tokens; `src/layout.css` holds the new structure for both styles; `src/studio.css` holds the Studio skin, scoped to `:root[data-style="studio"]`. Envelope detail numbers come from a new pure function in `src/budget.js`, so they are unit-tested.

**Tech Stack:** Vanilla JS (IIFE modules `B`, `L`, `C`), plain CSS, Node test runner, Playwright (pre-installed at `/opt/node22/lib/node_modules/playwright`, Chromium at `/opt/pw-browsers/chromium`) for the UI check script.

**Spec:** `docs/superpowers/specs/2026-12-09-studio-redesign-design.md`

## Global Constraints

- No build step, no new runtime dependencies; fonts self-hosted in `src/fonts`.
- Studio colours (light): ground `#fbfaf7`, panels `#ffffff`, ink `#16171a`, rules `#ebe8e1`, coral `#ff5a3c` only for Ready to Assign, the selected row and focus. Dark: ground `#121314`, panels `#1b1c1e`.
- Inter 400/500/600/700 for text and numbers with `font-variant-numeric: tabular-nums`; DM Serif Display italic only for the logo.
- 1px borders, 8–10px radius, no offset shadows in Studio.
- Red stays the danger colour (overspent, negative Ready to Assign, delete). Amber = underfunded. Green = funded/positive. Grey = zero.
- Breakpoints: sidebar ≥ 900px; inspector as fixed column ≥ 1200px, right sheet 900–1199px, bottom sheet < 900px.
- Style preference per device in `localStorage['envelo.style']`, default `studio`; existing theme, row size and sound settings work in both styles; "Font for numbers and titles" shows only under Classic.
- Every existing `data-action`, `data-view`, `input[data-env]`, keyboard shortcut (`/`, Ctrl+Z, Tab through Assigned) and print output keeps working.
- Screenshots for the README use fictional demo data only (never the owner's real budget).
- Commit after every task; push only at release (Task 10).

## Review Focus

1. **A very long group or envelope name, or 60+ envelopes:** the table and the sidebar must not overflow sideways at 390px and 1000px; names truncate with an ellipsis and keep a `title`.
2. **The selected envelope disappears** (deleted, hidden, moved to a collapsed group, budget replaced from another device): the inspector falls back to the overview without a script error.
3. **Overspent envelope:** its Available pill stays red and clicking it still opens "cover overspending", in both styles.
4. **Keyboard:** Tab from one Assigned input to the next keeps focus with the inspector open; Escape closes the sheet and returns focus to the envelope name.
5. **Dark mode in both styles:** no dark text on dark panels (sidebar, KPI cards, pills, dialogs).

Each line's check is added to `scripts/ui-check.js` by the task that owns the code (noted in the tasks).

---

### Task 1: Demo data and the UI check script

**Files:**
- Create: `scripts/demo-budget.js`
- Create: `scripts/ui-check.js`
- Modify: `package.json` (script `"ui": "node scripts/ui-check.js"`)

**Interfaces:**
- Produces: `demoBudget({ month = '2026-10' } = {}) -> budget` (exported from `scripts/demo-budget.js`): 3 accounts (Checking, Savings, Car loan off-budget with a loan), groups Bills / Everyday / Savings with targets (one underfunded, one overspent, one hidden, one sub-envelope), ~6 months of fictional Portuguese-style transactions, one goal, one scheduled transaction. Built only with `B.*` functions.
- Produces: `scripts/ui-check.js` exports nothing; it starts `createApp` on a temp data dir and free port, registers `demo@example.com`, PUTs `demoBudget()`, then for each `style` in `['studio','classic']`, `theme` in `['light','dark']` and width in `[1440, 1000, 390]` opens each view and runs a list of named checks `check(name, fn)` printing `ok`/`FAIL` and exiting non-zero on any failure. Screenshots go to `$SHOTS` (default `/tmp/envelo-shots`).

- [ ] **Step 1:** Write `demoBudget` and a first check `no-horizontal-scroll`: for every view and width, `document.documentElement.scrollWidth <= innerWidth`.
- [ ] **Step 2:** Add check `no-page-errors` (fails on any `pageerror`).
- [ ] **Step 3:** Run `node scripts/ui-check.js`. Expected: both pass on the current app for `classic` (the style attribute is ignored before Task 2), or the failures printed are real existing bugs to note in the commit message.
- [ ] **Step 4:** Commit `test: demo budget and UI check script`.

### Task 2: Style switch, Inter font, token-based Classic CSS

**Files:**
- Create: `src/fonts/inter-latin-{400,500,600,700}-normal.woff2` (from the npm package `@fontsource/inter`, `npm pack` then copy; do not add it to dependencies)
- Create: `src/studio.css` (only the `@font-face` rules and `:root[data-style="studio"]` tokens for now)
- Modify: `src/styles.css` (tokens), `index.html` (link `src/layout.css`, `src/studio.css`; Settings `#style` select), `src/app.js:60-95` (style preference), `src/sw.js` (precache the new files)

**Interfaces:**
- Produces: CSS tokens on `:root`, Classic values = today's: `--bw` (3px), `--bw-thin` (2px where today uses 2px), `--shadow-x`/`--shadow-y` (today's offsets, e.g. 4px), `--radius` (0), `--radius-lg` (0), `--font-ui` (today's `--sans`), `--font-num` (today's `--display`). Every hard-coded `3px solid`/`2px solid` border and offset `box-shadow` in `styles.css` (about 71) reads these.
- Produces: `readStyle() -> 'studio'|'classic'`, `applyStyle(style)` in `app.js` (same pattern as `applyTheme`), key `envelo.style`; `#style` select in "Look and feel" with options `studio` "Studio" and `classic` "Classic"; the `#font` label wrapper gets `id="font-field"` and is hidden unless Classic.

- [ ] **Step 1:** Add check `classic-unchanged`: with `style=classic` at 1440 light, the budget view screenshot equals one taken from `HEAD~` (Task 1 commit) byte-for-byte or differs in < 0.5% of pixels (compare with a small PNG decode via Playwright `page.evaluate` on two `<img>` canvases).
- [ ] **Step 2:** Run it before tokenizing to record the baseline; expected PASS trivially.
- [ ] **Step 3:** Tokenize `styles.css`; add the style switch and fonts.
- [ ] **Step 4:** Run `node scripts/ui-check.js`; expected `classic-unchanged` PASS, and with `style=studio` the root has `data-style="studio"` and computed `font-family` of `body` starts with `Inter` (check `studio-fonts`).
- [ ] **Step 5:** `npm test` passes; commit `feat: style switch with Classic tokens and Inter`.

### Task 3: Envelope insight (pure logic)

**Files:**
- Modify: `src/budget.js` (new function, export it)
- Test: `test/budget.test.js`

**Interfaces:**
- Produces: `B.envelopeInsight(b, envId, month, today) -> { status, history, average, pace, recent }` where
  - `status` = `envelopeStatus(b, envId, month)`;
  - `history` = 6 items `{ month, spent }` for the 6 months ending at `month`, `spent` = positive cents of money out of that envelope that month (refunds subtract; transfers to off-budget with this envelope count);
  - `average` = rounded mean `spent` of the 5 earlier months that have any activity, or `null` if none;
  - `pace` = projected `spent` for `month` when `month` is `today`'s month (`spent / dayOfMonth * daysInMonth`, rounded), else `null`;
  - `recent` = up to 5 transactions of this envelope (and its split lines) dated on or before the end of `month`, newest first, each `{ id, date, payee, amount }`.
  - Unknown `envId` throws `Unknown envelope.` like `envelopeStatus`.

- [ ] **Step 1: Write the failing tests**

```js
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
```

- [ ] **Step 2:** Run `node --test test/budget.test.js`. Expected: FAIL `B.envelopeInsight is not a function`.
- [ ] **Step 3:** Implement `envelopeInsight` in `src/budget.js`, reusing `envelopeStatus`, `shiftMonth`, `monthOf`.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit `feat: envelope insight for the inspector`.

### Task 4: Shell: sidebar, page header, bottom tabs

**Files:**
- Modify: `index.html:44-80` (replace `header.topbar` tabs and `#hero` with `<aside id="sidebar">` and `<header id="page-head">`), `index.html:446-452` (bottom tabs keep their buttons)
- Create: `src/layout.css`
- Modify: `src/app.js` (`render()` at ~791, new `renderSidebar()`)

**Interfaces:**
- Produces markup: `#sidebar` containing `.side-brand` (logo, `data-view="budget"`), `nav.side-nav` with `button[data-view]` for budget, accounts, search ("Transactions"), reports, goals, loans, payees, shared (`.nav-shared`, hidden when no shares), then `#side-accounts` (filled by `renderSidebar`), then a footer with `button[data-view="settings"]` and the signed-in email `#account`.
- Produces markup: `#page-head` with `.month-nav` (existing `prev-month`/`next-month`/`this-month` actions and `#month-label`) and `#page-actions` (filled per view: budget → Move money, + Envelope, Reorder, + Transaction (`data-action="new-tx"`)).
- Produces: `renderSidebar()` — accounts on-budget first then off-budget, each `button[data-action="open-account"][data-id]` with name and balance (negative in red); active item gets `aria-current="page"` (replaces the `.active` toggling in `render()`; keep `.active` on bottom tabs).
- `.layout` grid in `layout.css`: `#sidebar` 220px column ≥ 900px; hidden below, where `.bottom-nav` shows.

- [ ] **Step 1:** Add checks `sidebar-visible-desktop` (1440, 1000: `#sidebar` visible, 8 or 9 nav items, `#side-accounts` lists 3 accounts) and `bottom-tabs-phone` (390: `#sidebar` hidden, `.bottom-nav` visible), plus Review Focus 1 for the sidebar (`demoBudget` adds an account named with 80 characters; `#side-accounts` has no horizontal overflow).
- [ ] **Step 2:** Run `npm run ui`; expected FAIL on the new checks.
- [ ] **Step 3:** Implement the markup, `layout.css` and `renderSidebar`; remove the old top tabs, hero and `#stats` strip markup (their content moves in Task 5).
- [ ] **Step 4:** Run `npm run ui` and `npm test`; expected PASS (Task 5's KPI checks don't exist yet).
- [ ] **Step 5:** Commit `feat: sidebar shell and page header`.

### Task 5: KPI row

**Files:**
- Modify: `src/app.js:646-715` (`renderReady`, `renderStats` → `renderKpis(view)`), `index.html` (`<div id="kpis" class="kpis" aria-live="polite">` under `#page-head` in the budget view), `src/layout.css`

**Interfaces:**
- Produces: `renderKpis(view)` writing four cards into `#kpis`: `.kpi.rta` (Ready to Assign amount; inside it "Targets need X" and the existing Fund all `data-action`; class `neg` and text "Assigned too much" when negative; the zero-celebration stamp and cheer kept), `.kpi` Assigned, `.kpi` Spent, `.kpi` "Day N of M" with % spent and today's line bar. Keeps every side effect of `renderReady` (celebration, `celebrateZeroArmed`).
- 2×2 grid below 900px.

- [ ] **Step 1:** Add checks `kpi-row` (4 cards; `.kpi.rta` text contains the Ready to Assign of the demo budget formatted with `Intl` en-GB EUR) and `rta-negative-red` (assign 1,000,000 to an envelope via the input, `.kpi.rta.neg` present, then Ctrl+Z).
- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run ui`; PASS. Commit `feat: KPI row`.

### Task 6: Envelope table

**Files:**
- Modify: `src/app.js:600-645` (`envelopeRow`, `groupCard`), `src/layout.css`, `src/studio.css`

**Interfaces:**
- Row markup: `.env-row[data-id]` grid with 5 cells: name cell (emoji icon inline 18px, `button.env-link[data-action="select-envelope"][data-id]`, Overspent/Shared pills, thin target bar `.tbar`, target line `.goal`), Assigned (`input[data-env]`, unchanged), Spent, Available (`.avail` pill: `.pos` / `.zero` / `.neg`; `.neg` keeps today's cover-overspending `data-action`), status cell (Funded/Underfunded pill plus existing Assign €X / Unhide buttons; reorder arrows when `reordering`).
- Group header: same 5-column grid; colour square = `.color-dot`; toggle, `+`, Hide and colour buttons inside `.g-act`, visible on `:hover`/`:focus-within`, always when `(hover: none)`.
- "Edit envelope" moves to the inspector (Task 7); until then `select-envelope` falls back to the old `edit-target` behaviour.
- Below 900px: name cell full width on the first line; Assigned, Spent, Available on the second; status cell hidden (status shown as the pill colour).

- [ ] **Step 1:** Add checks `overspent-red-and-coverable` (Review Focus 3: the demo's overspent envelope has `.avail.neg`, computed colour is red in both styles; clicking opens the cover dialog), `long-names` (Review Focus 1: 80-character envelope name truncates, `scrollWidth` check passes at 390), `tab-through-assigned` (focus first `input[data-env]`, type `12`, Tab: `document.activeElement` is the next `input[data-env]` and its text is selected).
- [ ] **Step 2:** Run; expected FAIL on the new checks.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run ui` and `npm test`; PASS. Commit `feat: Studio envelope table`.

### Task 7: Inspector

**Files:**
- Modify: `index.html` (`<aside id="inspector" class="inspector" aria-label="Details">` replacing `#budget-side`; its overview part keeps the ids `side-latest`, `side-upcoming`, `side-goal`, `side-loan`, `side-streak` so `renderSideCards` still works), `src/app.js` (state + render), `src/layout.css`, `src/studio.css`

**Interfaces:**
- Consumes: `B.envelopeInsight` (Task 3).
- Produces state `let selectedEnv = null;` and `selectEnvelope(id|null)`; `renderInspector()` called from `render()`: if `selectedEnv` is not in `budget.envelopes` (deleted, or budget replaced) it resets to `null` silently (Review Focus 2).
- Detail markup: name, group, Available large (red when negative), target box with `.tbar` and plain-language status from the existing target text helper, rows Carried over / Assigned / Spent, "Spent per month" bars from `history` (current month coral), "Average X · on pace for Y" (omit the parts that are `null`), Recent (5 rows, each `data-action="edit-tx"`), buttons Edit envelope (`data-action="edit-target"`), Add transaction (`data-action="new-tx"` with the envelope preselected), Move money (`data-action="move-money"` with `from` preselected), Close (`data-action="close-inspector"`).
- Layout: ≥ 1200px fixed right column (overview when nothing selected); 900–1199px and < 900px: overview cards render under the table, and the detail opens as a sheet (`.inspector.sheet.open`, right or bottom) with a backdrop; Escape or backdrop click closes and returns focus to the envelope's name button (Review Focus 4).
- Selected row gets `.selected` (coral left edge).

- [ ] **Step 1:** Add checks `inspector-detail` (click Groceries: inspector shows its name, 6 bars, ≤ 5 recent rows, Available equals the row's), `inspector-survives-delete` (select, delete the envelope through its dialog, no page error, overview shown), `inspector-sheet-escape` (at 1000 and 390: click name, sheet open, Escape closes, focus on that name button), `tab-with-inspector` (1440, inspector open: Tab through two Assigned inputs keeps focus in the table).
- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run ui` and `npm test`; PASS. Commit `feat: envelope inspector`.

### Task 8: Studio skin for the whole app

**Files:**
- Modify: `src/studio.css` (buttons, inputs, selects, dialogs, drawer, toasts, auth screen, cards, tables, charts' colours via the existing `--series-*` tokens, stamps → pills, all pages: accounts, account page, search, reports, recap, goals, loans, payees, shared, settings, CSV import, welcome), small markup tweaks in `src/app.js` render functions only where a class is needed.

**Interfaces:**
- No new JS names. Studio tokens light and dark per Global Constraints; dark rules under `@media (prefers-color-scheme: dark) :root[data-style="studio"]:not([data-theme="light"])` and `:root[data-style="studio"][data-theme="dark"]`.

- [ ] **Step 1:** Add check `dark-contrast` (Review Focus 5): in dark theme for both styles, for every visible text node in `#sidebar`, `#kpis`, `#inspector`, `.env-row`, open dialogs, contrast of its colour against the nearest opaque background ≥ 4.5 (3 for text ≥ 18px), computed in `page.evaluate`.
- [ ] **Step 2:** Add check `studio-no-offset-shadows`: in Studio no element under `#app` has a computed `box-shadow` with a non-zero x offset and zero blur.
- [ ] **Step 3:** Run; expected FAIL.
- [ ] **Step 4:** Implement the skin page by page, taking screenshots at the three widths after each page.
- [ ] **Step 5:** Run `npm run ui`; PASS. Commit `feat: Studio skin across all pages`.

### Task 9: Classic on the new layout

**Files:**
- Modify: `src/styles.css` / `src/layout.css` (Classic rules for `#sidebar` (coral, white text, black active item), `#kpis` (Ready to Assign as today's black sticker with yellow edge; other cards with thick borders), `#inspector` (cream card, thick border), `.env-row` keeps group colour bands and stamps).

- [ ] **Step 1:** Extend `dark-contrast` and `no-horizontal-scroll` to run for `classic` (already looping) and add `classic-has-character`: in Classic, `.kpi.rta` has a non-zero offset shadow and `#sidebar` background is coral.
- [ ] **Step 2:** Run; expected FAIL on `classic-has-character`.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run ui`; PASS (the Task 2 `classic-unchanged` check is retired here: delete it, since Classic now uses the new layout). Commit `feat: Classic style on the new layout`.

### Task 10: Release 0.4.0

**Files:**
- Modify: `package.json` (`0.4.0`), `src/sw.js` (cache `envelo-0.4.0`, precache list complete), `README.md` (feature text and screenshots), `docs/screenshots/*` (regenerated from `demoBudget` with `SHOTS=docs/screenshots npm run ui`, at deviceScaleFactor 2), `docs/release-notes/v0.4.0.md`

- [ ] **Step 1:** Run `npm test` and `npm run ui`; both pass.
- [ ] **Step 2:** Regenerate screenshots; open each and check it shows only demo data.
- [ ] **Step 3:** Write release notes: what Studio is, where to switch to Classic (Settings → Look and feel → Style), the inspector, nothing to do after updating.
- [ ] **Step 4:** Commit `Release 0.4.0: Studio look`; push to `claude/lucid-albattani-nmo61n` and fast-forward `main`.
