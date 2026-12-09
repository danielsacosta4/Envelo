# Envelo "Studio" redesign

## Why

The owner is coming back to Envelo to run Bruma Motors' money (in a separate
login) as well as their personal budget. Today's poster look (thick black
borders, offset shadows, tilted stamps, emoji tiles, a huge italic month) reads
as playful rather than professional, and the budget screen shows numbers but
not explanations. They asked for "more professional, a deeper version of the
one we have now" and picked direction **B, Studio**, from the mockups at
https://claude.ai/artifact/SXqy5vpD9N2sowaX4L1XDN.

## What Studio is

- **Sidebar** (desktop): logo, every page (Budget, Accounts, Transactions
  (search), Reports, Goals, Loans, Payees, Shared when present), then the
  accounts with their balances (on-budget first, off-budget after, each
  clickable to its account page), Settings at the bottom. Replaces the
  current top tabs and the coral header.
- **Page header**: month switcher (‹ October 2026 ›, Today) and the page's
  actions (Move money, + Envelope, + Transaction) on one row.
- **KPI row**: Ready to Assign as the single coral card (with "Targets need
  X · Fund all" inside it), then Assigned, Spent, Day N of M / % spent.
  Replaces the hero and the black stats strip.
- **Envelope table**: one white panel, thin rules, groups as quiet header rows
  with a small colour square (the group colour kept), envelope name with a thin
  target bar under it and the target line small under that, Assigned (still
  editable inline), Spent, Available as a soft pill (green positive, grey
  zero, **red when overspent, and clicking it still covers the overspending**),
  and a narrow fifth column with the status pill (Funded / amber Underfunded)
  and the existing "Assign €X" / Unhide buttons. Overspent and Shared become
  small pills after the name; emoji envelope icons stay but small and inline,
  not as tiles. Group header buttons (+ envelope, Hide, colour, collapse) show
  on hover or focus, always on touch. Reorder mode works as today. Red stays
  the danger colour (overspent, negative Ready to Assign, delete buttons).
- **Inspector panel** (the new depth), right column:
  - Nothing selected: today's side cards (Latest, Coming up, goal, loan),
    restyled.
  - Envelope selected (clicking its name): name and group (envelopes have no
    account, so none is shown); available
    in large type; target and its progress with the plain-language status;
    carried over / assigned / spent this month; spending per month for the last
    6 months as small bars with average and "on pace for"; its 5 most recent
    transactions; buttons Edit envelope (opens today's dialog), Add
    transaction, Move money. Close returns to the overview. Selection survives
    re-renders and month changes; it clears if the envelope is deleted.
- **Phone (< 900px)**: no sidebar; today's bottom tabs stay (restyled). KPI
  row becomes two-by-two. Tapping an envelope opens the inspector as a bottom
  sheet. Below 1200px the overview cards (Latest, Coming up, goal, loan) stay
  under the table as today. Between 900 and 1200px the sidebar stays and the inspector appears as
  a sheet from the right instead of a fixed column.
- **Look**: Inter for text and numbers (tabular figures), DM Serif italic only
  for the logo. Warm off-white ground #fbfaf7, white panels, ink #16171a,
  rules #ebe8e1, coral #ff5a3c only for Ready to Assign, the selected row and
  the primary button's focus. 8-10px radius, 1px borders, no offset shadows.
  Dark mode: the same at night (ground ~#121314, panels ~#1b1c1e).

## Classic stays

Settings → Look and feel gets **Style: Studio (default) / Classic**. Classic
keeps today's poster colours, thick borders, offset shadows, display font
choice and stamps, applied to the **new layout** (sidebar, KPI row, inspector).
The page structure is shared; only tokens and a block of Classic overrides
differ. The "Font for numbers and titles" setting shows only under Classic.
Theme (light/dark/auto), row size and sounds work in both. Existing users get
Studio on first load after updating; the choice is per device like the theme.

## Release plan

- **One release, 0.4.0** (decided: no half-styled pages in between): style
  switch and tokens, sidebar shell, header + KPI row, budget table, inspector
  (desktop column, tablet sheet, phone sheet), bottom tabs, dialogs, toasts,
  auth screen, and every other page (Accounts and account page,
  Transactions/search, Reports and recap, Goals, Loans, Payees, Shared,
  Settings) in Studio.
- Then Phase 2 (operations safety), then the Company page built straight into
  this layout.

## Goals, non-goals, anti-goals

- Goals: feels like a calm professional finance tool; budget screen answers
  "why is this envelope at this number" without a dialog; nothing a user can do
  today is lost.
- Non-goals: changing budget logic, server, or data format; new features
  beyond the inspector; multi-budget switching.
- Anti-goals: a generic grey admin template (that was direction C); breaking
  keyboard use (Tab through Assigned, `/` for search, Ctrl+Z); print output
  getting worse; slower renders on large budgets.

## Constraints

- Vanilla JS, no build step, no new dependencies; fonts self-hosted in
  `src/fonts` like today (add Inter woff2, latin, 400/500/600/700).
- Service worker cache name bumps with the version.
- Existing Playwright-style checks and `npm test` keep passing; the README
  screenshots are regenerated from fictional demo data only.

## Approaches considered

1. Replace the look completely: simplest code, but drops the poster look and
   the existing appearance settings.
2. **Studio default + Classic theme (chosen)**: shared new structure, two
   token sets. More styling work, nothing lost.
3. Studio skin on the current layout: quick, but no sidebar or inspector, so
   not the "deeper" version asked for.

## Left to the builder

Exact spacing, icon drawing for the sidebar (simple inline SVG line icons),
how the 71 hard-coded thick borders and offset shadows are turned into tokens,
animation of the sheet, and the empty state of the inspector when the month
has no activity.
