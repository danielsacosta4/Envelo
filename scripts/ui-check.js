// Browser checks over the demo budget: every style x theme x width x view.
// Add a check with one call: check('name', async (page, ctx) => { ... }),
// where ctx is { style, theme, width, view }. Throw (or assert) to fail.
// Screenshots go to $SHOTS (default /tmp/envelo-shots) at scale $DSF (default 1).
// ONLY=name1,name2 runs just those checks (handy while working on one).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// Playwright and its browser: env overrides, then the sandbox's install, then the defaults.
const PW_SANDBOX = '/opt/node22/lib/node_modules/playwright';
const { chromium } = require(process.env.PLAYWRIGHT_PATH || (fs.existsSync(PW_SANDBOX) ? PW_SANDBOX : 'playwright'));
const CHROMIUM_SANDBOX = '/opt/pw-browsers/chromium';
const chromiumPath = process.env.CHROMIUM_PATH || (fs.existsSync(CHROMIUM_SANDBOX) ? CHROMIUM_SANDBOX : undefined);
const { createApp } = require('../server/server.js');
const { demoBudget } = require('./demo-budget.js');

const ROOT = path.join(__dirname, '..');
const SHOTS = process.env.SHOTS || '/tmp/envelo-shots';
const DSF = Number(process.env.DSF) || 1;
const STYLES = ['studio', 'classic'];
const THEMES = ['light', 'dark'];
const WIDTHS = [1440, 1000, 390];
const VIEWS = ['budget', 'accounts', 'reports', 'goals', 'loans', 'payees', 'search', 'settings'];

const checks = [];
const check = (name, fn) => checks.push({ name, fn });

// ---- checks ----

check('no-horizontal-scroll', async (page) => {
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  if (sw > iw) throw new Error(`scrollWidth ${sw} > innerWidth ${iw}`);
});

// classic-unchanged (Task 2) is retired: the sidebar shell (Task 4) changes Classic's layout too.

check('studio-fonts', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const { style, family } = await page.evaluate(() => ({
    style: document.documentElement.dataset.style,
    family: getComputedStyle(document.body).fontFamily,
  }));
  if (style !== ctx.style) throw new Error(`data-style is ${style}, expected ${ctx.style}`);
  if (ctx.style === 'studio' && !/^"?Inter/.test(family)) throw new Error(`body font-family is ${family}`);
  if (ctx.style === 'classic' && /Inter/.test(family)) throw new Error(`classic body font-family is ${family}`);
});

const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

// Desktop and tablet: the sidebar lists every page and every account (the demo has 4).
check('sidebar-visible-desktop', async (page, ctx) => {
  if (ctx.width < 900) return;
  const r = await page.evaluate((vis) => {
    const isVis = new Function(`return ${vis}`)();
    const side = document.getElementById('sidebar');
    const items = side ? [...side.querySelectorAll('.side-nav button[data-view], .side-foot button[data-view]')].filter(isVis).length : 0;
    const accts = document.querySelectorAll('#side-accounts [data-action="open-account"]').length;
    return { shown: isVis(side), items, accts };
  }, visible.toString());
  if (!r.shown) throw new Error('#sidebar is not visible');
  if (r.items < 8 || r.items > 9) throw new Error(`sidebar has ${r.items} page items, expected 8 or 9`);
  if (r.accts !== 4) throw new Error(`#side-accounts lists ${r.accts} accounts, expected 4`);
});

// Review focus: the 80-character account name must not push the sidebar sideways.
check('sidebar-no-overflow', async (page, ctx) => {
  if (ctx.width < 900) return;
  const bad = await page.evaluate(() => {
    if (!document.getElementById('side-accounts')) return ['#side-accounts is missing'];
    const out = [];
    for (const el of [document.getElementById('sidebar'), document.getElementById('side-accounts'), ...document.querySelectorAll('#side-accounts [data-action="open-account"]')]) {
      if (el && el.scrollWidth > el.clientWidth + 1) out.push(`${el.id || el.className}: ${el.scrollWidth} > ${el.clientWidth}`);
    }
    return out;
  });
  if (bad.length) throw new Error(`horizontal overflow: ${bad.join('; ')}`);
});

// Phones: no sidebar, the bottom tabs instead.
check('bottom-tabs-phone', async (page, ctx) => {
  if (ctx.width >= 900) return;
  const r = await page.evaluate((vis) => {
    const isVis = new Function(`return ${vis}`)();
    const sb = document.getElementById('sidebar');
    return { exists: !!sb, side: isVis(sb), tabs: isVis(document.querySelector('.bottom-nav')) };
  }, visible.toString());
  if (!r.exists) throw new Error('#sidebar is missing');
  if (r.side) throw new Error('#sidebar is visible on a phone');
  if (!r.tabs) throw new Error('.bottom-nav is not visible on a phone');
});

// KPI row (Task 5): four cards; Ready to Assign shows the demo budget's real figure.
const EUR = (cents) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const demoReady = () => {
  const B = require('../src/budget.js');
  const month = new Date().toISOString().slice(0, 7);
  return B.monthView(demoBudget({ month }), month).readyToAssign;
};

check('kpi-row', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const r = await page.evaluate(() => {
    const k = document.getElementById('kpis');
    const rta = document.querySelector('#kpis .kpi.rta');
    return { cards: k ? k.querySelectorAll('.kpi').length : 0, rta: rta ? rta.textContent : '', old: !!document.getElementById('ready') || !!document.getElementById('stats') };
  });
  if (r.cards !== 4) throw new Error(`#kpis has ${r.cards} .kpi cards, expected 4`);
  const want = EUR(demoReady()).replace(/\u00a0/g, ' ');
  if (!r.rta.replace(/\u00a0/g, ' ').includes(want)) throw new Error(`.kpi.rta "${r.rta}" lacks ${want}`);
  if (r.old) throw new Error('old #ready/#stats placeholders still exist');
});

check('rta-not-yellow-studio', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'studio') return;
  const r = await page.evaluate(() => {
    const colour = (v) => { const p = document.createElement('i'); p.style.color = `var(${v})`; document.body.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; };
    return { bg: getComputedStyle(document.querySelector('#kpis .kpi.rta')).backgroundColor, yellow: colour('--yellow'), coral: colour('--coral') };
  });
  if (r.bg === r.yellow) throw new Error('Ready to Assign card is yellow in Studio');
  if (r.bg !== r.coral) throw new Error(`Ready to Assign background ${r.bg}, expected coral ${r.coral}`);
});

// Reports and Calculator tiles share the .kpis class and must keep their own layout (compare computed styles).
check('kpis-no-collision', async (page, ctx) => {
  if (ctx.view !== 'reports' && ctx.view !== 'loans') return;
  const id = ctx.view === 'reports' ? 'report-kpis' : 'calc-kpis';
  const r = await page.evaluate((i) => {
    const cs = getComputedStyle(document.getElementById(i));
    return { mb: cs.marginBottom, pad: cs.paddingLeft, max: cs.maxWidth, cols: cs.gridTemplateColumns.split(' ').filter(Boolean).length };
  }, id);
  if (parseFloat(r.mb) <= 0) throw new Error(`#${id} margin-bottom ${r.mb}`);
  if (parseFloat(r.pad) !== 0 || r.max !== 'none') throw new Error(`#${id} picked up budget-row rules: ${JSON.stringify(r)}`);
  if (id === 'calc-kpis' && parseFloat(r.mb) !== 18) throw new Error(`#calc-kpis margin-bottom ${r.mb}, expected 18px`);
  if (id === 'report-kpis' && ctx.width >= 1101 && r.cols !== 4) throw new Error(`#report-kpis has ${r.cols} columns, expected 4`);
});

// WCAG contrast of computed colours (small text needs 4.5:1).
const contrastFn = () => {
  const rgb = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
  const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
  return (a, b) => { const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
};

check('rta-contrast', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const res = await page.evaluate((fn) => {
    const ratio = new Function(`return (${fn})()`)();
    const card = document.querySelector('#kpis .kpi.rta');
    const bg = getComputedStyle(card).backgroundColor;
    const out = [];
    for (const sel of ['.label', '.amount', '.under-line']) {
      const el = card.querySelector(sel);
      if (el) out.push([sel, ratio(getComputedStyle(el).color, bg)]);
    }
    const ov = card.querySelector('.over-line');
    if (ov) { const s = getComputedStyle(ov); out.push(['.over-line', ratio(s.color, s.backgroundColor)]); }
    return out;
  }, contrastFn.toString());
  for (const [sel, r] of res) if (r < 4.5) throw new Error(`${sel} contrast ${r.toFixed(2)} < 4.5`);
});

// Final review: a coral focus ring on the coral card vanishes. Every button on the Ready to Assign
// card ("Fund all", "Cover it now") shows a ring that stands out 3:1 from what is behind it.
check('rta-focus-ring', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'studio') return;
  if (!await page.locator('#kpis .kpi.rta [data-action="fund-all"]').count()) throw new Error('no Fund all button on the Ready to Assign card');
  const n = await page.locator('#kpis .kpi.rta button').count();
  const bad = [];
  await page.keyboard.press('Shift'); // keyboard modality, so focus() shows :focus-visible
  try {
    for (let i = 0; i < n; i++) {
      await page.locator('#kpis .kpi.rta button').nth(i).focus();
      const r = await page.evaluate((fn) => {
        const ratio = new Function(`return (${fn})()`)();
        const el = document.activeElement;
        const cs = getComputedStyle(el);
        let p = el.parentElement;
        let bg = getComputedStyle(p).backgroundColor;
        while (/rgba\(.*, 0\)$/.test(bg) && p.parentElement) { p = p.parentElement; bg = getComputedStyle(p).backgroundColor; }
        return { label: el.textContent.trim(), fv: el.matches(':focus-visible'), style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), color: cs.outlineColor, bg, ratio: ratio(cs.outlineColor, bg) };
      }, contrastFn.toString());
      if (!r.fv) { bad.push(`"${r.label}" did not get :focus-visible`); continue; }
      if (r.style === 'none' || r.width < 2) bad.push(`"${r.label}" has no focus ring (${r.style} ${r.width}px)`);
      else if (r.ratio < 3) bad.push(`"${r.label}" ring ${r.color} on ${r.bg} is ${r.ratio.toFixed(2)}:1`);
    }
  } finally {
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
  }
  if (bad.length) throw new Error(bad.join('; '));
});

check('rta-classic-yellow', async (page, ctx) => {
  // Task 9: Classic's Ready to Assign is a black sticker with a yellow edge (the yellow moved from the fill to the border).
  if (ctx.view !== 'budget' || ctx.style !== 'classic') return;
  const r = await page.evaluate(() => {
    const p = document.createElement('i'); p.style.color = 'var(--yellow)'; document.body.appendChild(p);
    const y = getComputedStyle(p).color; p.remove();
    const cs = getComputedStyle(document.querySelector('#kpis .kpi.rta'));
    return { bg: cs.backgroundColor, edge: cs.borderTopColor, y };
  });
  if (r.bg !== 'rgb(22, 22, 22)') throw new Error(`Classic RTA background ${r.bg}, expected black`);
  if (r.edge !== r.y) throw new Error(`Classic RTA edge ${r.edge}, expected yellow ${r.y}`);
});

check('rta-live-region', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const live = () => page.evaluate(() => { const el = document.getElementById('rta-live'); window.__liveEl = window.__liveEl || el; return { same: el === window.__liveEl, text: el.textContent, inKpis: !!el.closest('#kpis'), live: el.getAttribute('aria-live') }; });
  const before = await live();
  if (before.inKpis || before.live !== 'polite') throw new Error('#rta-live must sit outside #kpis with aria-live=polite');
  const input = page.locator('#envelope-rows input[data-env]').first();
  const old = await input.inputValue();
  await input.fill(String(Number(old) + 7));
  await input.press('Enter');
  await page.waitForFunction((t) => document.getElementById('rta-live').textContent !== t, before.text, { timeout: 3000 });
  const after = await live();
  if (!after.same) throw new Error('#rta-live node was replaced by a render');
  if (!/Ready to Assign/.test(after.text)) throw new Error(`live text: ${after.text}`);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('Control+z');
  await page.waitForFunction((t) => document.getElementById('rta-live').textContent === t, before.text, { timeout: 3000 });
});

check('rta-negative-red', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const input = page.locator('#envelope-rows input[data-env]').first();
  await input.fill('1000000');
  await input.press('Enter');
  await page.waitForSelector('#kpis .kpi.rta.neg', { timeout: 3000 });
  const text = await page.locator('#kpis .kpi.rta').textContent();
  if (!/Assigned too much/.test(text)) throw new Error(`negative card text: ${text}`);
  const c = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--bad)';
    document.body.appendChild(probe);
    const bad = getComputedStyle(probe).color;
    probe.remove();
    return { bad, amount: getComputedStyle(document.querySelector('#kpis .kpi.rta .amount')).color };
  });
  if (c.amount !== c.bad) throw new Error(`negative amount colour ${c.amount}, expected the red token ${c.bad}`);
  await page.evaluate(() => document.activeElement && document.activeElement.blur()); // Ctrl+Z is ignored while typing
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => !document.querySelector('#kpis .kpi.rta.neg'), null, { timeout: 3000 });
});

// Envelope table (Task 6).
check('overspent-red-and-coverable', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const r = await page.evaluate((fn) => {
    const ratio = new Function(`return (${fn})()`)();
    const probe = document.createElement('i'); probe.style.color = 'var(--bad)'; document.body.appendChild(probe);
    const bad = getComputedStyle(probe).color; probe.remove();
    const el = document.querySelector('#envelope-rows .env-row .avail.neg');
    if (!el) return { missing: true };
    const s = getComputedStyle(el);
    let bgc = s.backgroundColor; let n = el;
    while (/rgba\(.*, 0\)$/.test(bgc) && n.parentElement) { n = n.parentElement; bgc = getComputedStyle(n).backgroundColor; }
    return { bad, color: s.color, bg: s.backgroundColor, action: el.dataset.action, contrast: ratio(s.color, bgc) };
  }, contrastFn.toString());
  if (r.missing) throw new Error('no .env-row .avail.neg in the demo budget');
  if (r.color !== r.bad && r.bg !== r.bad) throw new Error(`.avail.neg colour ${r.color} / background ${r.bg}, expected red ${r.bad}`);
  if (r.action !== 'cover') throw new Error(`.avail.neg data-action is ${r.action}`);
  if (ctx.style === 'studio' && r.contrast < 4.5) throw new Error(`.avail.neg contrast ${r.contrast.toFixed(2)} < 4.5`);
  await page.locator('#envelope-rows .env-row .avail.neg').first().click();
  await page.waitForSelector('#move-dialog[open]', { timeout: 3000 });
  const title = await page.locator('#move-title').textContent();
  if (!/Cover overspending/.test(title)) throw new Error(`dialog title: ${title}`);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
});

// Classic's poster pills (white on green) predate this check; Task 9 restyles Classic.
check('envelope-pills-contrast', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'studio') return;
  const res = await page.evaluate((fn) => {
    const ratio = new Function(`return (${fn})()`)();
    const out = [];
    for (const el of document.querySelectorAll('#envelope-rows .env-row .avail:not(.neg), #envelope-rows .env-row .pill')) {
      const row = el.closest('.env-row');
      const s = getComputedStyle(el);
      let bg = s.backgroundColor; let n = el;
      while (/rgba\(.*, 0\)$/.test(bg) && n.parentElement) { n = n.parentElement; bg = getComputedStyle(n).backgroundColor; }
      out.push([el.className, ratio(s.color, bg)]);
    }
    return out;
  }, contrastFn.toString());
  if (!res.length) throw new Error('no .avail / .pill elements');
  for (const [c, r] of res) if (r < 4.5) throw new Error(`${c} contrast ${r.toFixed(2)} < 4.5`);
});

check('long-names', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const r = await page.evaluate(() => {
    const link = [...document.querySelectorAll('#envelope-rows .env-row button.env-link[data-action="select-envelope"]')].find((b) => b.textContent.length >= 70);
    if (!link) return { missing: true };
    const row = link.closest('.env-row');
    const out = { rowOver: row.scrollWidth - row.clientWidth, docOver: document.documentElement.scrollWidth - window.innerWidth, truncated: getComputedStyle(link).textOverflow };
    const box = row.getBoundingClientRect();
    out.numsInside = [...row.querySelectorAll('input[data-env], .avail')].map((el) => el.getBoundingClientRect()).every((b) => b.right <= box.right + 1 && b.left >= box.left - 1);
    return out;
  });
  if (r.missing) throw new Error('the 80-character envelope has no select-envelope button');
  if (r.docOver > 0) throw new Error(`page scrolls sideways by ${r.docOver}px`);
  if (r.rowOver > 1) throw new Error(`row overflows by ${r.rowOver}px`);
  if (!r.numsInside) throw new Error('assigned/available spill outside the row');
  if (r.truncated !== 'ellipsis') throw new Error(`name does not truncate (text-overflow ${r.truncated})`);
});

check('tab-through-assigned', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const ids = await page.evaluate(() => [...document.querySelectorAll('#envelope-rows input[data-env]')].map((i) => i.dataset.env));
  if (ids.length < 2) throw new Error('need two assigned inputs');
  const first = page.locator('#envelope-rows input[data-env]').first();
  const old = await first.inputValue();
  await first.focus();
  await page.keyboard.type('12');
  await page.keyboard.press('Tab');
  await page.waitForFunction((id) => document.activeElement && document.activeElement.dataset && document.activeElement.dataset.env === id, ids[1], { timeout: 3000 });
  const r = await page.evaluate(() => { const a = document.activeElement; return { selected: a.selectionStart === 0 && a.selectionEnd === a.value.length && a.value.length > 0 }; });
  if (!r.selected) throw new Error('the next assigned input text is not selected');
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Control+z');
  await page.waitForFunction((v) => document.querySelector('#envelope-rows input[data-env]').value === v, old, { timeout: 3000 });
});

check('row-actions-kept', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const r = await page.evaluate(() => {
    const q = (s) => document.querySelectorAll(`#envelope-rows ${s}`).length;
    return { dot: q('.gh .color-dot'), act: q('.gh .g-act [data-action="new-envelope"]'), hide: q('.gh .g-act [data-action="hide-group"]'), toggle: q('.gh [data-action="toggle-group"]'), fund: q('.env-row [data-action="fund"]'), sel: q('.env-row button.env-link[data-action="select-envelope"]') };
  });
  for (const [k, v] of Object.entries(r)) if (!v) throw new Error(`missing ${k} in the envelope table`);
});

check('underfunded-status-one-line', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width < 900) return;
  const r = await page.evaluate(() => {
    const btn = document.querySelector('#envelope-rows .env-row .fund-cell .btn[data-action="fund"]');
    if (!btn) return { missing: true };
    const cell = btn.closest('.fund-cell');
    return { cell: cell.getBoundingClientRect().height, btn: btn.getBoundingClientRect().height, over: btn.scrollWidth - btn.clientWidth, pill: !!cell.querySelector('.pill') };
  });
  if (r.missing) throw new Error('no underfunded row with an Assign button');
  if (r.cell > r.btn + 4) throw new Error(`status cell is ${r.cell}px tall, button ${r.btn}px`);
  if (r.over > 0) throw new Error(`Assign button overflows by ${r.over}px`);
  if (r.pill) throw new Error('Underfunded pill should not sit beside the Assign button');
});

check('phone-values-aligned', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 390) return;
  const r = await page.evaluate(() => {
    const row = document.querySelector('#envelope-rows .env-row');
    const mid = (el) => { const b = el.getBoundingClientRect(); return b.top + b.height / 2; };
    const textMid = (el) => { const g = document.createRange(); g.selectNodeContents(el); return mid(g); };
    return [mid(row.querySelector('input[data-env]')), textMid(row.querySelector('.spent')), mid(row.querySelector('.avail'))];
  });
  if (Math.max(...r) - Math.min(...r) > 2) throw new Error(`values at different heights: ${r.map((n) => n.toFixed(1)).join(', ')}`);
});

// Width sweep: the name column and the page must survive every desktop width (the sidebar and side column eat room).
check('envelope-table-width-sweep', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440) return;
  const widths = [999, 1000, 1199, 1201, 1399, 1400, 1480, 1490, 1499, 1500];
  for (let w = 900; w <= 1600; w += 50) widths.push(w);
  const bad = [];
  for (const w of widths) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.waitForTimeout(60);
    const r = await page.evaluate(() => {
      const link = [...document.querySelectorAll('#envelope-rows .env-link')].find((b) => b.textContent.length >= 70);
      const text = link && link.closest('.env-text');
      return {
        text: text ? text.getBoundingClientRect().width : 0,
        doc: document.documentElement.scrollWidth - window.innerWidth,
        rows: [...document.querySelectorAll('#envelope-rows .env-row')].filter((r) => r.scrollWidth > r.clientWidth + 1).length,
        cards: [...document.querySelectorAll('#budget-side .card')].filter((c) => c.scrollWidth > c.clientWidth + 1).length,
      };
    });
    if (r.text < 140) bad.push(`${w}: .env-text ${Math.round(r.text)}px`);
    if (r.doc > 0) bad.push(`${w}: page scrolls ${r.doc}px`);
    if (r.rows) bad.push(`${w}: ${r.rows} rows overflow`);
    if (r.cards) bad.push(`${w}: ${r.cards} side cards overflow`);
  }
  await page.setViewportSize({ width: ctx.width, height: 900 });
  if (bad.length) throw new Error(bad.join('; '));
});

// Print: the sidebar, tabs and page header stay out of the printout; every stylesheet's braces balance.
check('print-and-css-balance', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440) return;
  for (const f of fs.readdirSync(path.join(ROOT, 'src')).filter((n) => n.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const open = (css.match(/\{/g) || []).length, close = (css.match(/\}/g) || []).length;
    if (open !== close) throw new Error(`${f}: ${open} "{" vs ${close} "}"`);
  }
  await page.emulateMedia({ media: 'print' });
  try {
    const r = await page.evaluate(() => ['#sidebar', '.bottom-nav', '#page-head', '#inspector', '#inspector-backdrop'].map((s) => { const el = document.querySelector(s); return [s, el ? getComputedStyle(el).display : 'missing']; }));
    for (const [s, d] of r) if (d !== 'none') throw new Error(`${s} is display:${d} in print`);
  } finally { await page.emulateMedia({ media: 'screen' }); }
});

// Inspector (Task 7): a fixed column from 1200px, a sheet below.
const nameBtn = (page, name) => page.locator('#envelope-rows button.env-link[data-action="select-envelope"]', { hasText: new RegExp(`^${name}$`) }).first();
async function selectEnv(page, name) {
  await nameBtn(page, name).click();
  await page.waitForSelector('#inspector #inspector-detail:not([hidden])', { timeout: 3000 });
}
async function closeInspector(page) {
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  const btn = page.locator('#inspector [data-action="close-inspector"]');
  if (await btn.count() && await btn.isVisible()) await btn.click();
  await page.waitForFunction(() => { const d = document.getElementById('inspector-detail'); return !d || d.hidden; }, null, { timeout: 3000 });
}
const tokenColour = (page, v) => page.evaluate((name) => { const p = document.createElement('i'); p.style.color = `var(${name})`; document.body.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; }, v);

check('inspector-detail', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  try {
    await selectEnv(page, 'Groceries');
    const r = await page.evaluate(() => {
      const ins = document.getElementById('inspector');
      const d = document.getElementById('inspector-detail');
      const row = [...document.querySelectorAll('#envelope-rows .env-row')].find((x) => x.querySelector('.env-link').textContent === 'Groceries');
      const box = d.getBoundingClientRect();
      const cur = d.querySelector('.insp-bar.current .insp-fill');
      return {
        name: (d.querySelector('.insp-name') || {}).textContent,
        bars: d.querySelectorAll('.insp-bars .insp-bar').length,
        recent: d.querySelectorAll('.insp-recent [data-action="edit-tx"]').length,
        avail: (d.querySelector('.insp-avail') || {}).textContent,
        rowAvail: row.querySelector('.avail').textContent,
        selected: row.classList.contains('selected'),
        others: document.querySelectorAll('#envelope-rows .env-row.selected').length,
        sheet: ins.classList.contains('sheet') && ins.classList.contains('open'),
        onScreen: box.width > 0 && box.left >= -1 && box.right <= window.innerWidth + 1,
        over: d.scrollWidth - d.clientWidth,
        doc: document.documentElement.scrollWidth - window.innerWidth,
        actions: ['edit-target', 'new-tx', 'move-money', 'close-inspector'].filter((a) => !d.querySelector(`[data-action="${a}"]`)),
        overview: getComputedStyle(document.getElementById('budget-side')).display,
        cur: cur ? getComputedStyle(cur).backgroundColor : null,
        tbar: !!d.querySelector('.tbar'),
      };
    });
    if (r.name !== 'Groceries') throw new Error(`inspector name "${r.name}"`);
    if (r.bars !== 6) throw new Error(`${r.bars} bars, expected 6`);
    if (r.recent < 1 || r.recent > 5) throw new Error(`${r.recent} recent rows`);
    if (!r.avail || r.avail.trim() !== r.rowAvail.trim()) throw new Error(`Available "${r.avail}" vs row "${r.rowAvail}"`);
    if (!r.selected || r.others !== 1) throw new Error(`selected row: ${r.selected}, ${r.others} selected rows`);
    if (r.sheet !== (ctx.width < 1200)) throw new Error(`sheet ${r.sheet} at ${ctx.width}`);
    if (!r.onScreen) throw new Error('detail is off screen');
    if (r.over > 1 || r.doc > 0) throw new Error(`overflow: detail ${r.over}px, page ${r.doc}px`);
    if (r.actions.length) throw new Error(`missing actions ${r.actions.join(', ')}`);
    if (ctx.width >= 1200 && r.overview !== 'none') throw new Error('overview still shows beside the detail');
    if (ctx.width < 1200 && r.overview === 'none') throw new Error('overview cards vanished from under the table');
    if (!r.tbar) throw new Error('no target bar');
    // 0.4.2 VIS-7: Studio's current-month bar is ink (coral is kept for Ready to Assign, the selected row and focus); Classic keeps coral.
    const curWant = ctx.style === 'studio' ? '--ink' : '--coral';
    if (r.cur !== await tokenColour(page, curWant)) throw new Error(`current month bar ${r.cur}, expected ${curWant.slice(2)}`);
    // Add transaction and Move money come preselected.
    const id = await page.evaluate(() => [...document.querySelectorAll('#envelope-rows .env-link')].find((b) => b.textContent === 'Groceries').dataset.id);
    await page.click('#inspector-detail [data-action="new-tx"]');
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    const txEnv = await page.evaluate(() => document.querySelector('#tx-form').envelopeId.value);
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    if (txEnv !== id) throw new Error(`Add transaction envelope ${txEnv}, expected ${id}`);
    await page.click('#inspector-detail [data-action="move-money"]');
    await page.waitForSelector('#move-dialog[open]', { timeout: 3000 });
    const from = await page.evaluate(() => document.querySelector('#move-form').from.value);
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    if (from !== id) throw new Error(`Move money from ${from}, expected ${id}`);
    // Overspent: Available in red.
    await closeInspector(page);
    await selectEnv(page, 'Fun money');
    const neg = await page.evaluate(() => { const a = document.querySelector('#inspector-detail .insp-avail'); return { cls: a.className, color: getComputedStyle(a).color }; });
    if (!/\bneg\b/.test(neg.cls) || neg.color !== await tokenColour(page, '--bad')) throw new Error(`overspent Available ${neg.cls} ${neg.color}`);
    await closeInspector(page);
    const left = await page.evaluate(() => ({ sel: document.querySelectorAll('#envelope-rows .env-row.selected').length, open: document.getElementById('inspector').classList.contains('open') }));
    if (left.sel || left.open) throw new Error(`after Close: ${JSON.stringify(left)}`);
  } finally {
    // A failure above must not leave the sheet and its backdrop over the page for the checks that follow.
    if (await page.evaluate(() => document.getElementById('inspector').classList.contains('open'))) await closeInspector(page).catch(() => {});
  }
});

check('inspector-survives-delete', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const errs = [];
  const onErr = (e) => errs.push(e.message);
  page.on('pageerror', onErr);
  try {
    await selectEnv(page, 'Emergency fund');
    await page.click('#inspector-detail [data-action="edit-target"]');
    await page.waitForSelector('#target-dialog[open]', { timeout: 3000 });
    await page.evaluate(() => { document.querySelector('#target-form .danger-zone').open = true; });
    await page.click('#target-dialog [data-action="delete-envelope"]');
    await page.waitForFunction(() => !document.querySelector('#target-dialog[open]'), null, { timeout: 3000 });
    await page.waitForTimeout(100);
    const r = await page.evaluate(() => {
      const ins = document.getElementById('inspector');
      const bd = document.getElementById('inspector-backdrop');
      const side = document.getElementById('budget-side');
      return {
        gone: ![...document.querySelectorAll('#envelope-rows .env-link')].some((b) => b.textContent === 'Emergency fund'),
        detail: !document.getElementById('inspector-detail').hidden,
        open: ins.classList.contains('open'),
        backdrop: !!bd && bd.getClientRects().length > 0,
        overview: side.getClientRects().length > 0 && !!document.getElementById('side-latest'),
      };
    });
    if (!r.gone) throw new Error('the envelope was not deleted');
    if (r.detail || r.open || r.backdrop) throw new Error(`inspector still open after delete: ${JSON.stringify(r)}`);
    if (!r.overview) throw new Error('overview not shown after delete');
    if (errs.length) throw new Error(`page errors: ${errs.join(' | ')}`);
  } finally {
    page.off('pageerror', onErr);
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    if (!await nameBtn(page, 'Emergency fund').count()) {
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => [...document.querySelectorAll('#envelope-rows .env-link')].some((b) => b.textContent === 'Emergency fund'), null, { timeout: 3000 });
    }
  }
});

check('inspector-sheet-escape', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width >= 1200) return;
  const state = () => page.evaluate(() => {
    const ins = document.getElementById('inspector');
    const bd = document.getElementById('inspector-backdrop');
    const a = document.activeElement;
    return {
      open: ins.classList.contains('sheet') && ins.classList.contains('open'),
      backdrop: !!bd && bd.getClientRects().length > 0,
      inside: !!a && ins.contains(a),
      focus: a && a.matches('#envelope-rows button.env-link[data-action="select-envelope"]') ? a.textContent : null,
      pos: getComputedStyle(document.getElementById('inspector-detail')).position,
    };
  });
  for (const how of ['Escape', 'backdrop']) {
    await selectEnv(page, 'Groceries');
    await page.waitForTimeout(50);
    const s = await state();
    if (!s.open || !s.backdrop) throw new Error(`sheet not open with a backdrop: ${JSON.stringify(s)}`);
    if (s.pos !== 'fixed') throw new Error(`sheet position ${s.pos}`);
    if (!s.inside) throw new Error('focus did not move into the sheet');
    if (how === 'Escape') await page.keyboard.press('Escape');
    else await page.mouse.click(4, 4);
    await page.waitForFunction(() => !document.getElementById('inspector').classList.contains('open'), null, { timeout: 3000 });
    const t = await state();
    if (t.backdrop) throw new Error(`backdrop still shown after ${how}`);
    if (t.focus !== 'Groceries') throw new Error(`after ${how} focus is on ${t.focus}`);
  }
});

check('tab-with-inspector', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440) return;
  await selectEnv(page, 'Groceries');
  const ids = await page.evaluate(() => [...document.querySelectorAll('#envelope-rows input[data-env]')].map((i) => i.dataset.env));
  const first = page.locator('#envelope-rows input[data-env]').first();
  const old = await first.inputValue();
  const old2 = await page.locator('#envelope-rows input[data-env]').nth(1).inputValue();
  await first.focus();
  await page.keyboard.type('12');
  await page.keyboard.press('Tab');
  await page.waitForFunction((id) => document.activeElement && document.activeElement.dataset && document.activeElement.dataset.env === id, ids[1], { timeout: 3000 })
    .catch(() => { throw new Error('first Tab did not reach the second Assigned input'); });
  await page.keyboard.type('5');
  await page.keyboard.press('Tab');
  await page.waitForFunction((id) => document.activeElement && document.activeElement.dataset && document.activeElement.dataset.env === id, ids[2], { timeout: 3000 })
    .catch(() => { throw new Error('second Tab did not reach the third Assigned input'); });
  const r = await page.evaluate(() => ({ inTable: !!document.activeElement.closest('#envelope-rows'), name: (document.querySelector('#inspector-detail .insp-name') || {}).textContent, hidden: document.getElementById('inspector-detail').hidden }));
  if (!r.inTable) throw new Error('focus left the table');
  if (r.hidden || r.name !== 'Groceries') throw new Error(`inspector lost its envelope: ${r.name}`);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Control+z');
  await page.waitForFunction((v) => document.querySelectorAll('#envelope-rows input[data-env]')[1].value === v, old2, { timeout: 3000 })
    .catch(() => { throw new Error('first undo did not restore the second input'); });
  await page.keyboard.press('Control+z');
  await page.waitForFunction((v) => document.querySelector('#envelope-rows input[data-env]').value === v, old, { timeout: 3000 })
    .catch(() => { throw new Error('second undo did not restore the first input'); });
  await closeInspector(page);
});

// Fix round 1: a hidden envelope's Add transaction keeps it picked; closing Hidden closes its inspector.
check('inspector-hidden-envelope', async (page, ctx) => {
  if (ctx.view !== 'budget') return;
  const toggle = page.locator('#envelope-rows [data-action="toggle-hidden"]');
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await selectEnv(page, 'Old gym membership');
  const id = await page.evaluate(() => [...document.querySelectorAll('#envelope-rows .env-link')].find((b) => b.textContent === 'Old gym membership').dataset.id);
  await page.click('#inspector-detail [data-action="new-tx"]');
  await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
  const r = await page.evaluate(() => { const s = document.querySelector('#tx-form').envelopeId; return { value: s.value, index: s.selectedIndex }; });
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  if (r.value !== id || r.index < 0) throw new Error(`envelope select ${JSON.stringify(r)}, expected ${id}`);
  if (ctx.width < 1200) await closeInspector(page);
  // Closing Hidden removes the row: the inspector closes, and focus stays on the toggle.
  if (ctx.width >= 1200) {
    await page.locator('#envelope-rows [data-action="toggle-hidden"]').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('inspector-detail').hidden, null, { timeout: 3000 })
      .catch(() => { throw new Error('inspector stayed open after Hidden was closed'); });
    const f = await page.evaluate(() => (document.activeElement || document.body).dataset.action || document.activeElement.tagName);
    if (f !== 'toggle-hidden') throw new Error(`focus on ${f} after closing Hidden`);
  } else {
    await page.locator('#envelope-rows [data-action="toggle-hidden"]').click();
  }
});

check('inspector-collapsed-group', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width < 1200) return;
  await selectEnv(page, 'Groceries');
  const t = page.locator('#envelope-rows [data-action="toggle-group"][data-group="Everyday"]');
  await t.focus();
  await page.keyboard.press('Enter');
  try {
    await page.waitForFunction(() => document.getElementById('inspector-detail').hidden, null, { timeout: 3000 })
      .catch(() => { throw new Error('inspector stayed open after its group was collapsed'); });
    const r = await page.evaluate(() => ({ f: document.activeElement.dataset.action || document.activeElement.tagName, sel: document.querySelectorAll('#envelope-rows .env-row.selected').length, open: document.getElementById('inspector').classList.contains('open') }));
    if (r.f !== 'toggle-group' || r.sel || r.open) throw new Error(`after collapsing: ${JSON.stringify(r)}`);
  } finally {
    const again = page.locator('#envelope-rows [data-action="toggle-group"][data-group="Everyday"]');
    if (await again.getAttribute('aria-expanded') === 'false') await again.click();
  }
});

// The sheet is modal: no single-key shortcuts and an inert page behind it; edits from Recent hand focus back.
check('inspector-sheet-modal', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width >= 1200) return;
  await selectEnv(page, 'Groceries');
  const inert = () => page.evaluate(() => ['#sidebar', '#kpis', '#view-budget .budget-main', '#budget-side', '.bottom-nav'].map((s) => document.querySelector(s)).filter(Boolean).map((el) => el.inert));
  const on = await inert();
  if (on.some((v) => !v)) throw new Error(`page behind the sheet is not inert: ${on}`);
  await page.keyboard.press('n');
  await page.waitForTimeout(150);
  if (await page.locator('#tx-dialog[open]').count()) {
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    throw new Error('"n" opened a transaction behind the sheet');
  }
  await page.click('#inspector-detail .insp-recent [data-action="edit-tx"]');
  await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
  await page.click('#tx-submit');
  await page.waitForFunction(() => !document.querySelector('#tx-dialog[open]'), null, { timeout: 3000 });
  await page.waitForTimeout(100);
  const inside = await page.evaluate(() => { const a = document.activeElement; return a && document.getElementById('inspector-detail').contains(a) ? 'inside' : a ? a.tagName : 'none'; });
  if (inside !== 'inside') throw new Error(`after editing a Recent transaction focus is on ${inside}`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('inspector').classList.contains('open'), null, { timeout: 3000 });
  const off = await inert();
  if (off.some((v) => v)) throw new Error(`page still inert after closing: ${off}`);
});

// 1200-1399px: the Assign button never spills out of its 128px column, whatever the currency and amount.
check('assign-button-fits-band', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440) return;
  const setCurrency = (c) => page.evaluate((v) => { const s = document.getElementById('currency'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }, c);
  await setCurrency('CHF');
  let changed = 1;
  try {
    await selectEnv(page, 'Electricity');
    await page.click('#inspector-detail [data-action="edit-target"]');
    await page.waitForSelector('#target-dialog[open]', { timeout: 3000 });
    await page.evaluate(() => { const f = document.getElementById('target-form'); f.type.value = 'monthly'; f.type.dispatchEvent(new Event('change')); f.amount.value = '123546.78'; f.requestSubmit(); });
    await page.waitForFunction(() => !document.querySelector('#target-dialog[open]'), null, { timeout: 3000 });
    changed = 2;
    await closeInspector(page);
    const label = await page.evaluate(() => [...document.querySelectorAll('#envelope-rows .fund-cell .btn[data-action="fund"]')].map((b) => b.textContent).find((t) => /123,456\.78/.test(t)));
    if (!label || !/CHF/.test(label)) throw new Error(`no "Assign CHF 123,456.78" button (${label})`);
    const bad = [];
    for (const w of [1200, 1300, 1399]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.waitForTimeout(60);
      const r = await page.evaluate(() => [...document.querySelectorAll('#envelope-rows .fund-cell .btn')].filter((b) => {
        const cell = b.closest('.fund-cell').getBoundingClientRect(); const bb = b.getBoundingClientRect();
        return b.scrollWidth > b.clientWidth || bb.left < cell.left - 1 || bb.right > cell.right + 1;
      }).map((b) => `${b.textContent} ${b.scrollWidth}>${b.clientWidth}`));
      if (r.length) bad.push(`${w}: ${r.join(', ')}`);
    }
    if (bad.length) throw new Error(bad.join('; '));
  } finally {
    await page.setViewportSize({ width: ctx.width, height: 900 });
    await page.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); document.activeElement && document.activeElement.blur(); });
    if (changed === 2) {
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => ![...document.querySelectorAll('#envelope-rows .fund-cell .btn')].some((b) => /123,456/.test(b.textContent)), null, { timeout: 3000 });
    }
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.getElementById('currency').value === 'EUR', null, { timeout: 3000 });
  }
});

// With an envelope open, the column still leaves the name its 140px at every width from 1200.
check('inspector-width-sweep', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440) return;
  await selectEnv(page, 'Groceries');
  const bad = [];
  for (const w of [1200, 1201, 1250, 1300, 1350, 1399, 1400, 1450, 1499, 1500, 1600]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.waitForTimeout(60);
    const r = await page.evaluate(() => {
      const link = [...document.querySelectorAll('#envelope-rows .env-link')].find((b) => b.textContent.length >= 70);
      const d = document.getElementById('inspector-detail');
      const ins = document.getElementById('inspector');
      return {
        text: link.closest('.env-text').getBoundingClientRect().width,
        doc: document.documentElement.scrollWidth - window.innerWidth,
        rows: [...document.querySelectorAll('#envelope-rows .env-row')].filter((x) => x.scrollWidth > x.clientWidth + 1).length,
        detail: d.hidden ? -1 : d.scrollWidth - d.clientWidth,
        sheet: ins.classList.contains('sheet'),
        width: ins.getBoundingClientRect().width,
      };
    });
    if (r.text < 140) bad.push(`${w}: .env-text ${Math.round(r.text)}px`);
    if (r.doc > 0) bad.push(`${w}: page scrolls ${r.doc}px`);
    if (r.rows) bad.push(`${w}: ${r.rows} rows overflow`);
    if (r.detail < 0 || r.detail > 1) bad.push(`${w}: detail ${r.detail}`);
    if (r.sheet) bad.push(`${w}: inspector is a sheet`);
    if (r.width < 280 || r.width > 340) bad.push(`${w}: inspector ${Math.round(r.width)}px wide`);
  }
  await page.setViewportSize({ width: ctx.width, height: 900 });
  await closeInspector(page);
  if (bad.length) throw new Error(bad.join('; '));
});

// ---- Final review (0.4.0): inspector ----
const focusedName = (page) => page.evaluate(() => {
  const a = document.activeElement;
  if (!a || a === document.body) return 'BODY';
  if (a.matches('#envelope-rows button.env-link[data-action="select-envelope"]')) return a.textContent;
  return `${a.tagName}${a.id ? `#${a.id}` : ''}${a.dataset && a.dataset.action ? `[${a.dataset.action}]` : ''}`;
});
const visibleNames = (page) => page.evaluate(() => [...document.querySelectorAll('#envelope-rows button.env-link[data-action="select-envelope"]')]
  .filter((b) => b.getClientRects().length).map((b) => b.textContent));

// Hiding or deleting the open envelope from its inspector hands focus to the next envelope's name
// (the one before it when it was the last).
check('inspector-hide-delete-focus', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'studio' || ctx.theme !== 'light') return;
  const toggle = page.locator('#envelope-rows [data-action="toggle-hidden"]');
  if (await toggle.count() && await toggle.getAttribute('aria-expanded') === 'true') await toggle.click();
  for (const [how, name] of [['hide', 'Electricity'], ['delete', 'Emergency fund']]) {
    // The next envelope, or the one before when it is the last one shown.
    const before = await visibleNames(page);
    const next = before[before.indexOf(name) + 1] || before[before.indexOf(name) - 1];
    if (!before.includes(name) || !next) throw new Error(`fixture: ${name} is not shown with another envelope`);
    await selectEnv(page, name);
    await page.click('#inspector-detail [data-action="edit-target"]');
    await page.waitForSelector('#target-dialog[open]', { timeout: 3000 });
    if (how === 'hide') {
      await page.check('#target-form input[name="envHidden"]');
      await page.click('#target-form button[type="submit"]');
    } else {
      await page.evaluate(() => { document.querySelector('#target-form .danger-zone').open = true; });
      await page.click('#target-dialog [data-action="delete-envelope"]');
    }
    try {
      await page.waitForFunction(() => !document.querySelector('#target-dialog[open]'), null, { timeout: 3000 });
      await page.waitForTimeout(150);
      if ((await visibleNames(page)).includes(name)) throw new Error(`${name} is still shown after ${how}`);
      const f = await focusedName(page);
      if (f !== next) throw new Error(`after ${how} of ${name} focus is on ${f}, expected the next envelope "${next}"`);
    } finally {
      await page.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); document.activeElement && document.activeElement.blur(); });
      if (!(await visibleNames(page)).includes(name)) {
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => [...document.querySelectorAll('#envelope-rows .env-link')].some((b) => b.textContent === n), name, { timeout: 3000 });
        // The undo is saved before the next check starts (it may route saves elsewhere).
        await page.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 4000 });
      }
    }
  }
});

// Signing out with the details open and back in again: the details stay closed and nothing is inert.
check('inspector-closed-after-sign-in', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'studio' || ctx.theme !== 'light') return;
  const me = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user);
  const auth = [
    [(u) => u.pathname === '/api/logout', (route) => coJson(route, { ok: true })],
    [(u) => u.pathname === '/api/login', (route) => coJson(route, { user: me })],
  ];
  for (const [m, h] of auth) await page.route(m, h);
  try {
    await selectEnv(page, 'Groceries');
    await page.evaluate(() => document.querySelector('[data-action="logout"]').click());
    await page.waitForSelector('#auth:not([hidden])', { timeout: 4000 });
    await page.fill('#auth-form input[name="email"]', me.email);
    await page.fill('#auth-password', 'fictional-password-1');
    await page.click('#auth-submit');
    await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await page.waitForTimeout(150);
    const r = await page.evaluate(() => ({
      open: document.getElementById('inspector').classList.contains('open'),
      detail: !document.getElementById('inspector-detail').hidden,
      backdrop: document.getElementById('inspector-backdrop').getClientRects().length > 0,
      selected: document.querySelectorAll('#envelope-rows .env-row.selected').length,
      inert: ['#sidebar', '#page-head', '#kpis', '#error', '#view-budget .budget-main', '#budget-side', '.bottom-nav']
        .filter((s) => { const el = document.querySelector(s); return el && el.inert; }),
    }));
    if (r.open || r.detail || r.backdrop || r.selected) throw new Error(`the details reopened after signing in again: ${JSON.stringify(r)}`);
    if (r.inert.length) throw new Error(`still inert after signing in again: ${r.inert.join(', ')}`);
  } finally {
    for (const [m, h] of auth) await page.unroute(m, h);
    if (await page.locator('#inspector.open').count()) await closeInspector(page);
  }
});

// An error while the sheet is open shows above the backdrop, is not inert, and leaves the sheet's Close usable.
check('error-above-sheet', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width >= 1200 || ctx.theme !== 'light') return;
  const refuse = (route) => (route.request().method() === 'PUT'
    ? coJson(route, { error: 'This budget has data Envelo cannot accept: a fictional refusal for the check.' }, 400)
    : route.fallback());
  await selectEnv(page, 'Groceries');
  await page.route('**/api/budget', refuse);
  try {
    await page.click('#inspector-detail .insp-recent [data-action="edit-tx"]');
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    await page.click('#tx-submit');
    await page.waitForFunction(() => !document.querySelector('#tx-dialog[open]'), null, { timeout: 3000 });
    await page.waitForSelector('#error:not([hidden])', { timeout: 3000 });
    await page.waitForTimeout(100);
    const r = await page.evaluate(() => {
      const e = document.getElementById('error');
      const b = e.getBoundingClientRect();
      const hit = (x, y) => document.elementFromPoint(x, y);
      const mid = hit(b.left + b.width / 2, b.top + Math.min(b.height / 2, 12));
      const close = document.querySelector('#inspector-detail [data-action="close-inspector"]');
      // The sheet may be scrolled (the edited row was further down): bring its Close button back first.
      close.scrollIntoView({ block: 'nearest' });
      const cb = close.getBoundingClientRect();
      const d = document.getElementById('inspector-detail').getBoundingClientRect();
      return {
        clear: b.bottom <= d.top + 0.5 || b.right <= d.left + 0.5 || b.top >= d.bottom - 0.5 || b.left >= d.right - 0.5,
        sheet: document.getElementById('inspector').classList.contains('open'),
        inert: !!e.closest('[inert]'),
        onTop: !!mid && e.contains(mid),
        top: mid ? `${mid.tagName}#${mid.id}.${String(mid.className).split(' ')[0]}` : null,
        inView: b.width > 0 && b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth,
        closeFree: close.contains(hit(cb.left + cb.width / 2, cb.top + cb.height / 2)),
      };
    });
    if (!r.sheet) throw new Error('the sheet closed when the error appeared');
    if (r.inert) throw new Error('#error is inert behind the sheet');
    if (!r.inView) throw new Error('#error is off screen while the sheet is open');
    if (!r.onTop) throw new Error(`#error is covered by ${r.top}`);
    if (!r.clear) throw new Error('#error overlaps the sheet');
    if (!r.closeFree) throw new Error('#error covers the sheet\'s Close button');
  } finally {
    await page.unroute('**/api/budget', refuse);
    if (await page.locator('#inspector.open').count()) await closeInspector(page);
    // The refused save is still pending: undoing the edit saves again, for real this time.
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.getElementById('error').hidden && /Saved/.test(document.getElementById('sync').textContent), null, { timeout: 4000 })
      .catch(async () => {
        const st = await page.evaluate(() => ({ error: document.getElementById('error').hidden ? '' : document.getElementById('error').textContent, sync: document.getElementById('sync').textContent, dialogs: [...document.querySelectorAll('dialog[open]')].map((d) => d.id) }));
        throw new Error(`undoing the refused edit did not save it: ${JSON.stringify(st)}`);
      });
  }
});

// ---- Task 8: reports ----
// Each check inspects the Reports page, then opens the Monthly recap, inspects it too, and returns to Reports.
const reportsPages = async (page, inspect, arg) => {
  const out = [];
  out.push(...await page.evaluate(inspect, ['view-reports', arg]));
  await page.evaluate(() => document.querySelector('#view-reports [data-action="open-recap"]').click());
  await page.waitForFunction(() => !document.getElementById('view-recap').hidden);
  await page.waitForTimeout(150);
  if (process.env.RECAP_SHOTS) await page.screenshot({ path: path.join(SHOTS, `recap-${await page.evaluate(() => document.documentElement.dataset.style + '-' + document.documentElement.dataset.theme)}-${page.viewportSize().width}.png`), fullPage: true });
  out.push(...await page.evaluate(inspect, ['view-recap', arg]));
  await page.evaluate(() => document.querySelector('#view-recap [data-view="reports"]').click());
  await page.waitForFunction(() => !document.getElementById('view-reports').hidden);
  return out;
};

check('reports-no-offset-shadows', async (page, ctx) => {
  if (ctx.view !== 'reports' || ctx.style !== 'studio') return;
  const bad = await reportsPages(page, ([id]) => {
    const root = document.getElementById(id);
    const found = [];
    for (const el of [root, ...root.querySelectorAll('*'), ...document.querySelectorAll('.chart-tip')]) {
      const s = getComputedStyle(el).boxShadow;
      if (!s || s === 'none') continue;
      for (const part of s.split(/,(?![^(]*\))/)) {
        const nums = part.replace(/rgba?\([^)]*\)/g, '').match(/-?[\d.]+px/g) || [];
        const [x, , blur] = nums.map(parseFloat);
        if (x !== 0 && (blur || 0) === 0) found.push(`${id} ${el.tagName}.${el.getAttribute('class')}: ${part.trim()}`);
      }
    }
    return found;
  });
  if (bad.length) throw new Error(bad.slice(0, 4).join('; '));
});

check('reports-dark-contrast', async (page, ctx) => {
  if (ctx.view !== 'reports' || ctx.style !== 'studio' || ctx.theme !== 'dark') return;
  const bad = await reportsPages(page, ([id, cf]) => {
    const ratio = new Function(`return (${cf})()`)();
    const nums = (c) => c.match(/[\d.]+/g).map(Number);
    const opaqueBg = (el) => {
      for (let n = el; n; n = n.parentElement) {
        const c = nums(getComputedStyle(n).backgroundColor);
        if (c.length < 4 || c[3] >= 0.99) return getComputedStyle(n).backgroundColor;
      }
      return 'rgb(18, 19, 20)';
    };
    const out = [];
    const walker = document.createTreeWalker(document.getElementById(id), NodeFilter.SHOW_TEXT);
    const seen = new Set();
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const el = t.parentElement;
      if (!t.nodeValue.trim() || seen.has(el) || !el.getClientRects().length) continue;
      seen.add(el);
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden') continue;
      const size = parseFloat(cs.fontSize);
      const large = size >= 18 || (size >= 14 && parseInt(cs.fontWeight, 10) >= 700);
      const r = ratio(el instanceof SVGElement ? cs.fill : cs.color, opaqueBg(el));
      if (r < (large ? 3 : 4.5)) out.push(`${el.tagName}.${el.getAttribute('class')} "${t.nodeValue.trim().slice(0, 18)}" ${r.toFixed(2)}`);
    }
    return out;
  }, contrastFn.toString());
  if (bad.length) throw new Error(bad.slice(0, 5).join('; '));
});

check('reports-no-overflow', async (page, ctx) => {
  if (ctx.view !== 'reports' || ctx.style !== 'studio' || ctx.theme !== 'light') return;
  const bad = await reportsPages(page, ([id]) => {
    const out = [];
    if (document.documentElement.scrollWidth > window.innerWidth) out.push(`${id} page scrolls horizontally`);
    for (const el of document.getElementById(id).querySelectorAll('*')) {
      if (!el.getClientRects().length || el instanceof SVGElement || el.closest('.table-wrap')) continue;
      if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible') {
        out.push(`${id} ${el.tagName}.${el.getAttribute('class')} overflows ${el.scrollWidth}>${el.clientWidth}`);
      }
      if (el.getBoundingClientRect().right > window.innerWidth + 1) out.push(`${id} ${el.tagName}.${el.getAttribute('class')} sticks out`);
    }
    return out;
  });
  if (bad.length) throw new Error(bad.slice(0, 4).join('; '));
});

// ---- Task 8: ledger ----
// The ledger area is Accounts, a single account (register + reconcile), Transactions/Search, Payees,
// Shared and the bank-CSV import dialog. The runner visits accounts, search and payees; from accounts we
// also step into one account and the CSV preview, then step back out.
const LEDGER_VIEWS = ['accounts', 'search', 'payees', 'shared'];
const CSV_SAMPLE = 'Date,Description,Amount\n2026-01-03,Pingo Doce,-23.40\n2026-01-04,Salary,1500.00\n2026-01-05,A very long payee name that keeps going and going for the overflow check,-9.99\n';
async function ledgerSurfaces(page, ctx, fn) {
  const out = [];
  if (!LEDGER_VIEWS.includes(ctx.view)) return out;
  out.push(...(await fn(`#view-${ctx.view}`, ctx.view)));
  if (ctx.view !== 'accounts') return out;
  // The single account page: open the account with the 80-character name if there is one, else the first.
  const id = await page.evaluate(() => {
    const links = [...document.querySelectorAll('#accounts-list [data-action="open-account"]')];
    const long = links.find((l) => l.textContent.trim().length >= 70) || links[0];
    return long ? long.dataset.id : null;
  });
  if (id) {
    await page.evaluate((i) => document.querySelector(`#accounts-list [data-action="open-account"][data-id="${i}"]`).click(), id);
    await page.waitForFunction(() => !document.getElementById('view-account').hidden, null, { timeout: 3000 });
    await page.waitForTimeout(150);
    out.push(...(await fn('#view-account', 'account')));
    await page.evaluate(() => document.querySelector('[data-action="back-to-accounts"]').click());
    await page.waitForFunction(() => !document.getElementById('view-accounts').hidden, null, { timeout: 3000 });
  }
  // The bank-file dialog, on its preview step.
  await page.evaluate(() => document.querySelector('#view-accounts [data-action="bank-import"]').click());
  await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
  await page.setInputFiles('#csv-file', { name: 'bank.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV_SAMPLE) });
  await page.waitForSelector('#csv-dialog .csv-preview', { timeout: 3000 });
  await page.waitForTimeout(150);
  out.push(...(await fn('#csv-dialog', 'csv-dialog')));
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  return out;
}

check('ledger-no-offset-shadows', async (page, ctx) => {
  if (ctx.style !== 'studio') return;
  const bad = await ledgerSurfaces(page, ctx, (sel, name) => page.evaluate(([s, n]) => {
    const root = document.querySelector(s);
    const out = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      for (const pseudo of [null, '::before', '::after']) {
        const sh = getComputedStyle(el, pseudo).boxShadow;
        if (!sh || sh === 'none') continue;
        // Computed form: "rgb(...) 4px 4px 0px 0px". Flag any layer with an x offset and no blur.
        for (const part of sh.split(/,(?![^(]*\))/)) {
          const nums = (part.replace(/rgba?\([^)]*\)/g, '').match(/-?[\d.]+px/g) || []).map(parseFloat);
          const [x = 0, , blur = 0] = nums;
          if (x !== 0 && blur === 0) out.push(`${n}: ${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String(el.className).split(' ')[0]}${pseudo || ''} ${part.trim()}`);
        }
      }
    }
    return out;
  }, [sel, name]));
  if (bad.length) throw new Error(bad.slice(0, 6).join('; '));
});

check('ledger-dark-contrast', async (page, ctx) => {
  if (ctx.style !== 'studio' || ctx.theme !== 'dark') return;
  const bad = await ledgerSurfaces(page, ctx, (sel, name) => page.evaluate(([s, n]) => {
    const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(parseFloat); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const bgOf = (el) => {
      for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0.95) return c; }
      return parse(getComputedStyle(document.body).backgroundColor) || { r: 18, g: 19, b: 20, a: 1 };
    };
    const root = document.querySelector(s);
    const out = []; const seen = new Set();
    const test = (el, label) => {
      if (seen.has(el)) return; seen.add(el);
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || !el.getClientRects().length || parseFloat(cs.opacity) < 0.5) return;
      const fg = parse(cs.color); const bg = bgOf(el);
      const L1 = lum(fg), L2 = lum(bg); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const px = parseFloat(cs.fontSize); const need = px >= 18 || (px >= 14 && parseInt(cs.fontWeight, 10) >= 700) ? 3 : 4.5;
      if (ratio < need) out.push(`${n}: ${label} "${(el.textContent || el.value || '').trim().slice(0, 24)}" ${ratio.toFixed(2)} < ${need}`);
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.nodeValue.trim()) continue;
      const el = t.parentElement;
      if (!el || el.closest('option, script, style') || el.closest('[hidden]')) continue;
      if (el.closest('.dup')) continue; // rows already in Envelo are deliberately dimmed
      test(el, el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]);
    }
    for (const el of root.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), select, textarea')) {
      if (el.closest('[hidden]') || (el.value === '' && el.tagName === 'INPUT')) continue;
      test(el, 'field');
    }
    return out;
  }, [sel, name]));
  if (bad.length) throw new Error(bad.slice(0, 6).join('; '));
});

check('ledger-no-overflow', async (page, ctx) => {
  const bad = await ledgerSurfaces(page, ctx, (sel, name) => page.evaluate(([s, n]) => {
    const out = [];
    const iw = window.innerWidth;
    if (document.documentElement.scrollWidth > iw) out.push(`${n}: page scrolls ${document.documentElement.scrollWidth - iw}px`);
    const root = document.querySelector(s);
    if (root.tagName === 'DIALOG') { const r = root.getBoundingClientRect(); if (r.left < -1 || r.right > iw + 1) out.push(`${n}: dialog spans ${Math.round(r.left)}..${Math.round(r.right)}`); }
    const clipped = (el) => { for (let e = el.parentElement; e && e !== root.parentElement; e = e.parentElement) { if (getComputedStyle(e).overflowX !== 'visible') return true; } return false; };
    for (const el of root.querySelectorAll('*')) {
      if (!el.getClientRects().length || el.closest('[hidden]')) continue;
      const cs = getComputedStyle(el);
      if (![...el.childNodes].some((c) => c.nodeType === 3 && c.nodeValue.trim())) continue;
      const r = el.getBoundingClientRect();
      const tag = `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`;
      if (r.right > iw + 1 && !clipped(el)) out.push(`${n}: ${tag} reaches ${Math.round(r.right)} > ${iw}`);
      else if (cs.display !== 'inline' && cs.overflowX === 'visible' && el.scrollWidth > el.clientWidth + 1) out.push(`${n}: ${tag} text overflows by ${el.scrollWidth - el.clientWidth}px`);
    }
    return out;
  }, [sel, name]));
  if (bad.length) throw new Error(bad.slice(0, 6).join('; '));
});

// ---- Task 8: core ----
// Shared helpers for the global components: every <dialog>, the auth screen and Settings.
const CORE_DIALOGS = ['tx-dialog', 'env-dialog', 'move-dialog', 'color-dialog', 'target-dialog', 'reconcile-dialog', 'conflict-dialog', 'share-dialog',
  'goal-dialog', 'loan-dialog', 'rule-dialog', 'bulk-dialog', 'twofa-dialog', 'welcome-dialog', 'keys-dialog', 'more-dialog'];
const CORE_TRIGGER = { 'tx-dialog': '[data-action="new-tx"]', 'move-dialog': '[data-action="move-money"]', 'env-dialog': '[data-action="new-envelope"]' };
const closeCoreDialogs = (page) => page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
const openCoreDialog = async (page, id) => {
  await closeCoreDialogs(page);
  await page.evaluate(([i, trig]) => {
    const d = document.getElementById(i);
    if (trig) { const el = [...document.querySelectorAll(trig)].find((e) => e.offsetParent !== null); if (el) el.click(); }
    if (!d.open) d.showModal();
  }, [id, CORE_TRIGGER[id] || '']);
  await page.waitForTimeout(280); // the drawer slides in
};
// Opens each core dialog in turn and collects fn(id)'s messages.
const eachCoreDialog = async (page, fn) => {
  const out = [];
  for (const id of CORE_DIALOGS) {
    await openCoreDialog(page, id);
    try { out.push(...(await fn(id)).map((m) => `#${id}: ${m}`)); } finally { await closeCoreDialogs(page); }
  }
  return out;
};
// An unauthenticated page (the sign-in screen), optionally showing the 2FA code step.
const authPage = async (page, ctx, step) => {
  const base = new URL(page.url()).origin;
  const context = await page.context().browser().newContext({ viewport: { width: ctx.width, height: 900 } });
  await context.addInitScript(([s, t]) => { try { localStorage.setItem('envelo.style', s); localStorage.setItem('envelo.theme', t); } catch { /* ignore */ } }, [ctx.style, ctx.theme]);
  const p = await context.newPage();
  await p.goto(base + '/');
  await p.waitForSelector('#auth:not([hidden])', { timeout: 5000 });
  if (step === '2fa') await p.evaluate(() => { document.getElementById('auth-code-field').hidden = false; const m = document.getElementById('auth-message'); m.hidden = false; m.textContent = 'That code is not right.'; });
  await p.waitForTimeout(150);
  return { p, context };
};

const shadowScan = () => {
  const bad = [];
  for (const el of document.querySelectorAll('#app *, dialog[open], dialog[open] *, #auth, #auth *, .toast, .update-bar')) {
    if (!el.getClientRects().length) continue;
    const bs = getComputedStyle(el).boxShadow;
    if (!bs || bs === 'none') continue;
    for (const part of bs.split(/,(?![^(]*\))/)) { // computed form: "rgb(..) 4px 4px 0px 0px"
      const nums = part.replace(/rgba?\([^)]*\)/g, '').match(/-?[\d.]+px/g) || [];
      const [x, , blur] = nums.map(parseFloat);
      if (x !== 0 && blur === 0) bad.push(`${el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]} ${part.trim()}`);
    }
  }
  return [...new Set(bad)].slice(0, 8);
};

check('studio-no-offset-shadows', async (page, ctx) => {
  if (ctx.style !== 'studio') return;
  const bad = await page.evaluate(`(${shadowScan})()`);
  if (ctx.view === 'budget') {
    bad.push(...await eachCoreDialog(page, () => page.evaluate(`(${shadowScan})()`)));
    const a = await authPage(page, ctx);
    try { bad.push(...(await a.p.evaluate(`(${shadowScan})()`)).map((m) => `auth: ${m}`)); } finally { await a.context.close(); }
  }
  if (bad.length) throw new Error(`offset shadows: ${bad.join('; ')}`);
});

const contrastScan = (scopeSel) => {
  const parse = (c) => { const m = c.match(/[\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
  const bgOf = (el) => { // composite translucent layers up to the first opaque one
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c.a > 0) { layers.push(c); if (c.a >= 0.99) break; }
    }
    let acc = parse(getComputedStyle(document.body).backgroundColor);
    if (acc.a < 0.99) acc = { r: 255, g: 255, b: 255, a: 1 };
    if (layers.length && layers[layers.length - 1].a >= 0.99) acc = layers.pop();
    while (layers.length) acc = over(layers.pop(), acc);
    return acc;
  };
  const out = [];
  for (const root of document.querySelectorAll(scopeSel)) {
    if (!root.getClientRects().length) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue.trim()) continue;
      const el = n.parentElement;
      if (!el || !el.getClientRects().length || el.closest('[hidden], script, style, option')) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0 || el.closest('[disabled]')) continue;
      const bg = bgOf(el);
      const f = over(parse(cs.color), bg);
      const [a, b] = [lum(f), lum(bg)].sort((p, q) => q - p);
      const ratio = (a + 0.05) / (b + 0.05);
      const need = parseFloat(cs.fontSize) >= 18 ? 3 : 4.5;
      if (ratio < need) out.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''} "${n.nodeValue.trim().slice(0, 24)}" ${ratio.toFixed(2)}`);
    }
  }
  return [...new Set(out)].slice(0, 8);
};

check('dark-contrast', async (page, ctx) => {
  if (ctx.style !== 'studio' || ctx.theme !== 'dark') return;
  const bad = [];
  if (ctx.view === 'budget') {
    bad.push(...await page.evaluate(`(${contrastScan})("#sidebar, #kpis, #inspector, .env-row")`));
    bad.push(...await eachCoreDialog(page, () => page.evaluate(`(${contrastScan})("dialog[open]")`)));
    for (const step of ['signin', '2fa']) {
      const a = await authPage(page, ctx, step);
      try { bad.push(...(await a.p.evaluate(`(${contrastScan})("#auth")`)).map((m) => `auth ${step}: ${m}`)); } finally { await a.context.close(); }
    }
  }
  if (ctx.view === 'settings') bad.push(...await page.evaluate(`(${contrastScan})("#view-settings")`));
  if (bad.length) throw new Error(`low contrast: ${bad.join('; ')}`);
});

// Classic dark contrast is informational here (Task 9 owns Classic): it prints, never fails.
check('dark-contrast-classic-info', async (page, ctx) => {
  if (ctx.style !== 'classic' || ctx.theme !== 'dark' || ctx.view !== 'budget') return;
  const bad = await page.evaluate(`(${contrastScan})("#sidebar, #kpis, #inspector, .env-row")`);
  if (bad.length) console.log(`     (info) classic dark contrast: ${bad.join('; ')}`);
});

const overflowScan = (scopeSel) => {
  const out = [];
  const iw = window.innerWidth;
  if (document.documentElement.scrollWidth > iw) out.push(`page scrolls ${document.documentElement.scrollWidth} > ${iw}`);
  for (const root of document.querySelectorAll(scopeSel)) {
    if (!root.getClientRects().length) continue;
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!el.getClientRects().length || el.closest('[hidden]') || el.closest('svg') || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const name = `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''}`;
      if (r.width && r.right > iw + 1 && !el.closest('.table-wrap')) out.push(`${name} right edge ${Math.round(r.right)} > ${iw}`);
      if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'visible' && cs.display !== 'inline') out.push(`${name} overflows ${el.scrollWidth} > ${el.clientWidth}`);
      if (el === root && root.matches('dialog') && el.scrollWidth > el.clientWidth + 1) out.push(`${name} scrolls sideways`);
    }
  }
  return [...new Set(out)].slice(0, 8);
};

check('core-no-overflow', async (page, ctx) => {
  const bad = [];
  if (ctx.view === 'settings') bad.push(...await page.evaluate(`(${overflowScan})("#view-settings")`));
  if (ctx.view === 'budget') {
    bad.push(...await eachCoreDialog(page, () => page.evaluate(`(${overflowScan})("dialog[open]")`)));
    const a = await authPage(page, ctx, '2fa');
    try { bad.push(...(await a.p.evaluate(`(${overflowScan})("#auth")`)).map((m) => `auth: ${m}`)); } finally { await a.context.close(); }
  }
  if (bad.length) throw new Error(`overflow: ${bad.join('; ')}`);
});

// Printing gives a light page whatever the screen theme: Studio in both themes, and Classic dark
// (whose dark token blocks used to beat its print block). The status colours stay readable on white,
// and so does every piece of text on the printed budget.
check('studio-print-tokens', async (page, ctx) => {
  if (ctx.view !== 'budget' || (ctx.style !== 'studio' && ctx.theme !== 'dark')) return;
  await page.emulateMedia({ media: 'print' });
  try {
    const r = await page.evaluate((fn) => {
      const ratio = new Function(`return (${fn})()`)();
      const c = (v) => { const p = document.createElement('i'); p.style.color = `var(${v})`; document.body.appendChild(p); const x = getComputedStyle(p).color; p.remove(); return x; };
      const b = getComputedStyle(document.body);
      const status = Object.fromEntries(['--good', '--bad', '--amber', '--chip-ok-bg'].map((v) => [v, ratio(c(v), 'rgb(255, 255, 255)')]));
      return { edge: c('--edge'), rule: c('--rule'), paper: c('--paper'), card: c('--card'), ink: c('--ink'), color: b.color, bg: b.backgroundColor, status };
    }, contrastFn.toString());
    if (r.edge !== 'rgb(0, 0, 0)') throw new Error(`--edge is ${r.edge} in print`);
    if (r.rule !== 'rgb(187, 187, 187)') throw new Error(`--rule is ${r.rule} in print`);
    if (r.paper !== 'rgb(255, 255, 255)' || r.card !== 'rgb(255, 255, 255)' || r.ink !== 'rgb(0, 0, 0)') throw new Error(`print tokens --paper ${r.paper}, --card ${r.card}, --ink ${r.ink}`);
    if (r.color !== 'rgb(0, 0, 0)' || r.bg !== 'rgb(255, 255, 255)') throw new Error(`print body ${r.color} on ${r.bg}`);
    for (const [v, x] of Object.entries(r.status)) if (x < 4.5) throw new Error(`${v} is ${x.toFixed(2)}:1 on white in print`);
    const low = await page.evaluate(`(${contrastScan})("#view-budget .budget-main, .print-title")`);
    if (low.length) throw new Error(`low contrast in print: ${low.join('; ')}`);
  } finally { await page.emulateMedia({ media: 'screen' }); }
});

// ---- Targets, template, matching ----
// These change the budget and run once (Studio, light, 1440, Budget). Saving is intercepted
// (the server keeps the demo budget; the page is reloaded afterwards), and the company
// server is mocked with fictional fixtures.
const MATCH_ONCE = (ctx) => ctx.view === 'budget' && ctx.style === 'studio' && ctx.theme === 'light' && ctx.width === 1440;
// Opens a transaction's edit dialog the way its "edit-tx" buttons do, wherever it is listed.
const editTxById = (page, id) => page.evaluate((i) => {
  const b = document.createElement('button');
  b.type = 'button'; b.hidden = true; b.dataset.action = 'edit-tx'; b.dataset.id = i;
  document.getElementById('app').appendChild(b);
  b.click();
  b.remove();
}, id);
const isoDay = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const FICTIONAL_DOCS = () => [
  { id: 'moloni:FT 26/284', source: 'moloni', kind: 'sale_invoice', number: 'FT 26/284', date: isoDay(-6), due_date: isoDay(9),
    party: { name: 'Cliente Exemplo Lda', nif: '500000000', country: 'PT' }, currency: 'EUR', net: 100000,
    vat: [{ rate: 23, base: 100000, amount: 23000 }], total: 123000, status: 'open', paid_amount: 0, paid_at: null, updated_at: `${isoDay(-6)}T09:00:00Z`, url: null },
  { id: 'moloni:FC 26/41', source: 'moloni', kind: 'purchase_invoice', number: 'FC 26/41', date: isoDay(-9), due_date: isoDay(5),
    party: { name: 'Fornecedor Teste SA', nif: '500000001', country: 'PT' }, currency: 'EUR', net: 40000,
    vat: [{ rate: 23, base: 40000, amount: 9200 }], total: 49200, status: 'open', paid_amount: 0, paid_at: null, updated_at: `${isoDay(-9)}T09:00:00Z`, url: null },
];
// Mock the company server and capture budget saves. Returns { saved(): last saved budget, done() }.
async function mockCompany(page, { extraDocs = [] } = {}) {
  const docs = [...FICTIONAL_DOCS(), ...extraDocs];
  const puts = [];
  const counts = { finance: 0 };
  await page.route('**/api/crm*', (r) => r.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ configured: true, url: 'http://crm.example.test', lastSyncAt: new Date().toISOString(), lastError: null, skipped: 0, lastWarning: null, documentCount: docs.length }) }));
  await page.route('**/api/finance', (r) => { counts.finance++; return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ documents: docs }) }); });
  await page.route('**/api/budget', (r) => {
    if (r.request().method() !== 'PUT') return r.continue();
    puts.push(r.request().postDataJSON());
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ revision: 1000 + puts.length, savedAt: new Date().toISOString() }) });
  });
  return {
    saved: () => puts[puts.length - 1],
    counts,
    async done() {
      await page.unroute('**/api/crm*');
      await page.unroute('**/api/finance');
      await page.unroute('**/api/budget');
      await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
      await page.reload();
      await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
      await page.waitForTimeout(400);
    },
  };
}
const waitSaved = async (mock, test) => {
  const t0 = Date.now();
  while (Date.now() - t0 < 4000) {
    const b = mock.saved();
    if (b && test(b)) return b;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the budget was not saved as expected');
};

check('percent-target-dialog', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  try {
    await selectEnv(page, 'Fun money');
    await page.click('#inspector-detail [data-action="edit-target"]');
    await page.waitForSelector('#target-dialog[open]', { timeout: 3000 });
    await page.selectOption('#target-form select[name="type"]', 'percent');
    const r = await page.evaluate(() => {
      const f = document.getElementById('target-form');
      const shown = (el) => !!el && !el.closest('[hidden]') && el.getClientRects().length > 0;
      return { percent: shown(f.percent), amount: shown(f.amount), help: (document.getElementById('target-percent-help') || {}).textContent || '', helpShown: shown(document.getElementById('target-percent-help')) };
    });
    if (!r.percent) throw new Error('no percent input for "% of income"');
    if (r.amount) throw new Error('the amount input is still shown for "% of income"');
    if (!r.helpShown || !/share of the money that came in/.test(r.help)) throw new Error(`explanation missing: "${r.help}"`);
    await page.fill('#target-form input[name="percent"]', '0');
    await page.click('#target-form button[type="submit"]');
    await page.waitForSelector('#target-error:not([hidden])', { timeout: 3000 });
    for (const junk of ['12abc', '1e1', '5.123', '-3']) {
      await page.fill('#target-form input[name="percent"]', junk);
      await page.click('#target-form button[type="submit"]');
      await page.waitForSelector('#target-error:not([hidden])', { timeout: 3000 });
      if (!await page.evaluate(() => document.querySelector('#target-dialog').open)) throw new Error(`"${junk}" was accepted as a percent`);
    }
    await page.fill('#target-form input[name="percent"]', '23');
    await page.click('#target-form button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#target-dialog[open]'), null, { timeout: 3000 });
    const row = await page.evaluate(() => {
      const link = [...document.querySelectorAll('#envelope-rows .env-link')].find((b) => b.textContent === 'Fun money');
      const el = link && link.closest('.env-row');
      return el ? el.textContent : '';
    });
    if (!/23\s?% of income/.test(row)) throw new Error(`the envelope row does not show the target: "${row.replace(/\s+/g, ' ').slice(0, 160)}"`);
    const saved = await waitSaved(mock, (b) => b.envelopes.some((e) => e.name === 'Fun money' && e.target && e.target.type === 'percent'));
    if (saved.envelopes.find((e) => e.name === 'Fun money').target.percent !== 23) throw new Error('saved percent is not 23');
  } finally {
    await mock.done();
  }
});

check('business-starter', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  const runWelcome = async () => {
    await page.evaluate(() => document.querySelector('[data-action="open-welcome"]').click());
    await page.waitForSelector('#welcome-dialog[open]', { timeout: 3000 });
    await page.click('#w-next'); // currency
    await page.click('#w-next'); // account
    await page.click('#welcome-dialog label:has(input[name="w-kind"][value="business"])');
    const text = await page.textContent('#welcome-body');
    // CO-11: 21.4% of 70% of service income before IVA is 12.18% of income with IVA (14.98% of income
    // with no IVA in it); about 3.48% selling goods.
    if (!/12\.18\s?%/.test(text) || !/21\.4\s?% on 70\s?%/.test(text) || !/no IVA in it .*14\.98\s?%/.test(text) || !/3\.48\s?%/.test(text) || !/change/i.test(text)) throw new Error(`the guide does not say Segurança Social starts at 12.18% (21.4% on 70% of service income; about 3.48% selling goods) and can be changed: "${text.replace(/\s+/g, ' ').slice(0, 600)}"`);
    // IVA: 18.7% of income, the IVA inside income that includes it at 23% (23/123), not 23% of it.
    if (!/18\.7\s?%/.test(text) || !/IVA included in your income at 23\s?%/.test(text)) throw new Error(`the guide does not explain the IVA preset (18.7%, IVA included at 23%): "${text.replace(/\s+/g, ' ').slice(0, 400)}"`);
    await page.click('#w-next'); // create
    await page.waitForSelector('#welcome-dialog [data-action="close-dialog"]', { timeout: 3000 });
    await page.click('#welcome-dialog [data-action="close-dialog"]');
  };
  const names = () => page.evaluate(() => [...document.querySelectorAll('#envelope-rows .env-link')].map((b) => b.textContent));
  try {
    const before = await names();
    await runWelcome();
    const first = await names();
    const iva = first.filter((n) => /IVA a entregar/.test(n));
    const ss = first.filter((n) => /Segurança Social/.test(n));
    if (iva.length !== 1 || ss.length !== 1) throw new Error(`expected one IVA and one Segurança Social envelope, got ${iva.length} and ${ss.length}`);
    if (first.length <= before.length) throw new Error('no envelopes were created');
    await runWelcome();
    const second = await names();
    if (second.length !== first.length) throw new Error(`a second run created duplicates: ${first.length} -> ${second.length}`);
    const saved = await waitSaved(mock, (b) => b.envelopes.some((e) => /IVA a entregar/.test(e.name)));
    const tgt = (re) => (saved.envelopes.find((e) => re.test(e.name)) || {}).target || {};
    if (tgt(/IVA a entregar/).type !== 'percent' || tgt(/IVA a entregar/).percent !== 18.7) throw new Error(`IVA target is ${JSON.stringify(tgt(/IVA a entregar/))}`);
    if (tgt(/Segurança Social/).type !== 'percent' || tgt(/Segurança Social/).percent !== 12.18) throw new Error(`Segurança Social target is ${JSON.stringify(tgt(/Segurança Social/))}`);
    const newGroups = new Set(saved.envelopes.filter((e) => /IVA a entregar|Segurança Social/.test(e.name)).map((e) => e.group));
    if (newGroups.size < 1) throw new Error('the business envelopes have no group');
  } finally {
    await mock.done();
  }
});

const INVOICE_CSV = () => `Date,Description,Amount\n${isoDay(0)},TRF CLIENTE EXEMPLO LDA,1230.00\n${isoDay(-1)},Padaria Teste,-3.50\n${isoDay(-2)},Deposito sem fatura,77.77\n`;

check('csv-invoice-suggestion', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  try {
    await page.evaluate(() => document.querySelector('[data-action="bank-import"]').click());
    await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
    await page.setInputFiles('#csv-file', { name: 'extrato.csv', mimeType: 'text/csv', buffer: Buffer.from(INVOICE_CSV()) });
    await page.waitForSelector('#csv-dialog .csv-preview', { timeout: 3000 });
    await page.waitForSelector('#csv-dialog .inv-suggest', { timeout: 3000 });
    const hints = await page.$$eval('#csv-dialog .inv-suggest', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    if (hints.length !== 1) throw new Error(`expected exactly one suggestion, got ${hints.length}: ${JSON.stringify(hints)}`);
    if (!/Looks like FT 26\/284 from Cliente Exemplo Lda/.test(hints[0])) throw new Error(`suggestion text: "${hints[0]}"`);
    await page.click('#csv-dialog .inv-suggest button');
    const payee = await page.$eval('#csv-dialog .inv-suggest', (e) => e.closest('tr').children[1].textContent);
    if (!/Cliente Exemplo Lda/.test(payee)) throw new Error(`payee after accepting: "${payee}"`);
    await page.click('#csv-go');
    await page.waitForFunction(() => !document.querySelector('#csv-dialog[open]'), null, { timeout: 3000 });
    const saved = await waitSaved(mock, (b) => b.transactions.some((t) => t.docId));
    const t = saved.transactions.find((x) => x.docId);
    if (t.docId !== 'moloni:FT 26/284' || t.payee !== 'Cliente Exemplo Lda' || t.amount !== 123000) throw new Error(`linked transaction: ${JSON.stringify(t)}`);
    if (saved.transactions.filter((x) => x.docId).length !== 1) throw new Error('more than one transaction was linked');
  } finally {
    await mock.done();
  }
});

check('tx-dialog-invoice-suggestion', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  try {
    await page.evaluate(() => document.querySelector('[data-action="new-tx"]').click());
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    await page.check('#tx-form input[name="kind"][value="income"]', { force: true });
    await page.fill('#tx-form input[name="amount"]', '1230.00');
    await page.fill('#tx-form input[name="date"]', isoDay(0));
    await page.waitForSelector('#tx-invoice .inv-suggest', { timeout: 3000 });
    const hint = await page.textContent('#tx-invoice .inv-suggest');
    if (!/Looks like FT 26\/284 from Cliente Exemplo Lda/.test(hint.replace(/\s+/g, ' '))) throw new Error(`suggestion text: "${hint}"`);
    await page.fill('#tx-form input[name="amount"]', '55.00');
    await page.waitForFunction(() => !document.querySelector('#tx-invoice .inv-suggest'), null, { timeout: 3000 });
    await page.fill('#tx-form input[name="amount"]', '1230.00');
    await page.waitForSelector('#tx-invoice .inv-suggest button', { timeout: 3000 });
    await page.click('#tx-invoice .inv-suggest button');
    const payee = await page.inputValue('#tx-form input[name="payee"]');
    if (payee !== 'Cliente Exemplo Lda') throw new Error(`payee after accepting: "${payee}"`);
    await page.click('#tx-submit');
    const saved = await waitSaved(mock, (b) => b.transactions.some((t) => t.docId));
    const t = saved.transactions.find((x) => x.docId);
    if (t.docId !== 'moloni:FT 26/284' || t.payee !== 'Cliente Exemplo Lda' || t.amount !== 123000) throw new Error(`linked transaction: ${JSON.stringify(t)}`);
  } finally {
    await mock.done();
  }
});

// Review round 1: ids, caching, in-place accepting, ineligible transactions, focus ring.
const openTxIncome = async (page, amount) => {
  await page.evaluate(() => document.querySelector('[data-action="new-tx"]').click());
  await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
  await page.check('#tx-form input[name="kind"][value="income"]', { force: true });
  await page.fill('#tx-form input[name="amount"]', amount);
  await page.fill('#tx-form input[name="date"]', isoDay(0));
};

check('invoice-unusable-documents', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const longName = 'Cliente Com Um Nome Muito Comprido '.repeat(4).trim();
  const mk = (id, number, total, name) => ({ ...FICTIONAL_DOCS()[0], id, number, total, net: total, vat: [], party: { name, nif: '500000002', country: 'PT' } });
  const mock = await mockCompany(page, { extraDocs: [mk('bad<id>"', 'FT 26/999', 77777, 'Cliente Estranho Lda'), mk('moloni:FT 26/300', 'FT 26/300', 55500, longName)] });
  try {
    await openTxIncome(page, '777.77');
    await page.waitForTimeout(500);
    if (await page.locator('#tx-invoice .inv-suggest').count()) throw new Error('a document with an unsaveable id was suggested');
    await page.fill('#tx-form input[name="amount"]', '555.00');
    await page.waitForSelector('#tx-invoice .inv-suggest button', { timeout: 3000 });
    await page.click('#tx-invoice .inv-suggest button');
    const payee = await page.inputValue('#tx-form input[name="payee"]');
    if (payee.length > 80 || !payee) throw new Error(`payee is ${payee.length} characters; hint: ${await page.textContent('#tx-invoice')}`);
    await page.click('#tx-submit');
    const saved = await waitSaved(mock, (b) => b.transactions.some((t) => t.docId));
    if (saved.transactions.find((t) => t.docId).docId !== 'moloni:FT 26/300') throw new Error('wrong document linked');
  } finally {
    await mock.done();
  }
});

check('invoice-cache-ttl', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  const open = async () => {
    await page.evaluate(() => document.querySelector('[data-action="new-tx"]').click());
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  };
  try {
    await open();
    await open();
    if (mock.counts.finance !== 1) throw new Error(`fresh documents were fetched ${mock.counts.finance} times`);
    await page.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 6 * 60 * 1000; });
    await open();
    if (mock.counts.finance !== 2) throw new Error(`stale documents were not refetched (${mock.counts.finance} fetches)`);
  } finally {
    await mock.done();
  }
});

check('csv-accept-in-place', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  const filler = Array.from({ length: 40 }, (_, i) => `${isoDay(-3)},Loja Teste ${i},-${(i + 2).toString().padStart(2, '0')}.10`).join('\n');
  const csvText = `Date,Description,Amount\n${filler}\n${isoDay(0)},TRF CLIENTE EXEMPLO LDA,1230.00\n`;
  try {
    await page.evaluate(() => document.querySelector('[data-action="bank-import"]').click());
    await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
    await page.setInputFiles('#csv-file', { name: 'extrato.csv', mimeType: 'text/csv', buffer: Buffer.from(csvText) });
    await page.waitForSelector('#csv-dialog .inv-suggest button', { timeout: 3000 });
    const before = await page.evaluate(() => {
      const wrap = document.querySelector('#csv-dialog .table-wrap');
      wrap.scrollTop = wrap.scrollHeight;
      document.querySelector('#csv-dialog .csv-preview').dataset.mark = 'same';
      return wrap.scrollTop;
    });
    if (before < 100) throw new Error('the preview did not scroll');
    await page.click('#csv-dialog .inv-suggest button');
    const after = await page.evaluate(() => ({
      mark: (document.querySelector('#csv-dialog .csv-preview') || {}).dataset && document.querySelector('#csv-dialog .csv-preview').dataset.mark,
      top: document.querySelector('#csv-dialog .table-wrap').scrollTop,
      max: (() => { const w = document.querySelector('#csv-dialog .table-wrap'); return w.scrollHeight - w.clientHeight; })(),
      focus: !!document.activeElement && !!document.activeElement.closest('.inv-suggest'),
      payee: document.querySelector('#csv-dialog .inv-suggest').closest('tr').children[1].textContent,
    }));
    if (after.mark !== 'same') throw new Error('accepting re-rendered the whole table');
    // Scrolled to the very bottom, a row that gets shorter lowers the maximum, so allow that clamp.
    if (Math.abs(after.top - Math.min(before, after.max)) > 2) throw new Error(`scroll moved from ${before} to ${after.top}`);
    if (!after.focus) throw new Error('focus left the suggestion');
    if (!/Cliente Exemplo Lda/.test(after.payee)) throw new Error(`payee: "${after.payee}"`);
    await page.click('#csv-dialog .inv-suggest button'); // Unlink
    const back = await page.evaluate(() => document.querySelector('#csv-dialog .inv-suggest').closest('td').firstChild.nodeValue);
    if (back !== 'TRF CLIENTE EXEMPLO LDA') throw new Error(`payee after unlinking: "${back}"`);
  } finally {
    await mock.done();
  }
});

check('tx-invoice-ineligible-kinds', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  const hint = (linked) => page.locator(linked ? '#tx-invoice .inv-suggest.linked' : '#tx-invoice .inv-suggest:not(.linked)').count();
  try {
    await openTxIncome(page, '1230.00');
    await page.waitForSelector('#tx-invoice .inv-suggest button', { timeout: 3000 });
    await page.click('#tx-invoice .inv-suggest button');
    if (!await hint(true)) throw new Error('no linked hint after accepting');
    await page.check('#tx-form input[name="kind"][value="transfer"]', { force: true });
    if (await page.locator('#tx-invoice .inv-suggest').count()) throw new Error('a transfer shows an invoice hint');
    await page.check('#tx-form input[name="kind"][value="income"]', { force: true });
    if (await hint(true)) throw new Error('the link survived becoming a transfer');
    if (!await hint(false)) throw new Error('the suggestion did not come back');
    await page.click('#tx-invoice .inv-suggest button');
    // A new transaction dated in the future is scheduled, and a schedule carries no link
    // (tx-new-future-drops-link covers saving it).
    await page.fill('#tx-form input[name="date"]', isoDay(3));
    if (await page.locator('#tx-invoice .inv-suggest').count()) throw new Error('a new transaction dated in the future shows an invoice hint');
    await page.fill('#tx-form input[name="date"]', isoDay(0));
    if (await hint(true)) throw new Error('the link came back with today\'s date');
    await page.selectOption('#tx-form select[name="repeat"]', 'monthly');
    if (await page.locator('#tx-invoice .inv-suggest').count()) throw new Error('a repeating transaction shows an invoice hint');
    await page.selectOption('#tx-form select[name="repeat"]', '');
    await page.check('#tx-form input[name="kind"][value="spend"]', { force: true });
    // Accepting above made the client the payee: a bill from another party is not suggested for it (CO-7).
    await page.fill('#tx-form input[name="payee"]', '');
    await page.fill('#tx-form input[name="amount"]', '492.00');
    await page.waitForSelector('#tx-invoice .inv-suggest button', { timeout: 3000 });
    await page.click('#split-toggle');
    if (await page.locator('#tx-invoice .inv-suggest').count()) throw new Error('a split shows an invoice hint');
    // A linked transaction split into lines later: no line keeps the link (it would be invisible and could not be removed).
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await page.evaluate(() => document.querySelector('[data-action="new-tx"]').click());
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    await page.check('#tx-form input[name="kind"][value="spend"]', { force: true });
    await page.fill('#tx-form input[name="amount"]', '492.00');
    await page.fill('#tx-form input[name="date"]', isoDay(0));
    await page.waitForSelector('#tx-invoice .inv-suggest button', { timeout: 3000 });
    await page.click('#tx-invoice .inv-suggest button');
    await page.click('#tx-submit');
    const linked = await waitSaved(mock, (b) => b.transactions.some((t) => t.docId === 'moloni:FC 26/41'));
    const id = linked.transactions.find((t) => t.docId === 'moloni:FC 26/41').id;
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await editTxById(page, id);
    await page.waitForSelector('#tx-dialog[open] #tx-invoice .inv-suggest.linked', { timeout: 3000 });
    await page.click('#split-toggle');
    await page.waitForSelector('#split-rows .split-row:nth-child(2)', { timeout: 3000 });
    await page.evaluate(() => {
      const [a, b] = document.querySelectorAll('#split-rows .split-row');
      const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
      set(a.querySelector('input'), '300.00');
      const other = [...b.querySelector('select').options].find((o) => o.value && o.value !== a.querySelector('select').value);
      set(b.querySelector('select'), other.value);
      set(b.querySelector('input'), '192.00');
    });
    await page.click('#tx-submit');
    const split = await waitSaved(mock, (b) => b.transactions.some((t) => t.splitId && t.amount === -19200));
    const legs = split.transactions.filter((t) => t.payee === 'Fornecedor Teste SA' && t.splitId);
    if (legs.length !== 2) throw new Error(`expected 2 split lines, saved ${legs.length}`);
    if (legs.some((t) => t.docId)) throw new Error(`a split line kept the invoice link: ${JSON.stringify(legs.map((t) => t.docId))}`);
  } finally {
    await mock.done();
  }
});

check('csv-transfer-row-drops-link', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  // The other half of a transfer: money out of Savings for the same amount, same day.
  await page.route('**/api/budget', async (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    const res = await r.fetch();
    const body = await res.json();
    const sav = body.budget.accounts.find((a) => a.name === 'Savings');
    body.budget.transactions.push({ id: 'xfer-test-out', date: isoDay(0), payee: 'Saida', note: '', amount: -123000, accountId: sav.id, envelopeId: null });
    return r.fulfill({ response: res, body: JSON.stringify(body) });
  });
  try {
    await page.reload();
    await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
    await page.waitForTimeout(400);
    await page.evaluate(() => document.querySelector('[data-action="bank-import"]').click());
    await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
    await page.selectOption('#csv-account', { label: 'Checking' }).catch(() => {});
    await page.setInputFiles('#csv-file', { name: 'extrato.csv', mimeType: 'text/csv', buffer: Buffer.from(`Date,Description,Amount\n${isoDay(0)},TRF CLIENTE EXEMPLO LDA,1230.00\n`) });
    await page.waitForSelector('#csv-dialog .csv-preview', { timeout: 3000 });
    await page.waitForTimeout(500);
    const sel = '#csv-dialog select[data-csv-env="0"]';
    if (await page.inputValue(sel) !== '__transfer') throw new Error('the row was not recognised as a transfer');
    if (await page.locator('#csv-dialog .inv-suggest').count()) throw new Error('a transfer row shows an invoice suggestion');
    await page.selectOption(sel, '');
    await page.waitForSelector('#csv-dialog .inv-suggest button', { timeout: 3000 });
    await page.click('#csv-dialog .inv-suggest button');
    await page.selectOption(sel, '__transfer');
    if (await page.locator('#csv-dialog .inv-suggest').count()) throw new Error('the link stayed on a row turned into a transfer');
    const payee = await page.$eval(sel, (e) => e.closest('tr').children[1].textContent);
    if (/Cliente Exemplo Lda/.test(payee)) throw new Error(`payee kept the party name: "${payee}"`);
    await page.click('#csv-go');
    await page.waitForFunction(() => !document.querySelector('#csv-dialog[open]'), null, { timeout: 3000 });
    const saved = await waitSaved(mock, (b) => b.transactions.some((t) => t.importKey));
    if (saved.transactions.some((t) => t.docId)) throw new Error('a transfer was written with a docId');
  } finally {
    await mock.done();
  }
});

check('invoice-button-focus-ring', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  try {
    await openTxIncome(page, '1230.00');
    await page.waitForSelector('#tx-invoice .inv-suggest button', { timeout: 3000 });
    await page.keyboard.press('Shift');
    await page.focus('#tx-invoice .inv-suggest button');
    const r = await page.$eval('#tx-invoice .inv-suggest button', (b) => { const c = getComputedStyle(b); return { style: c.outlineStyle, width: parseFloat(c.outlineWidth), focusVisible: b.matches(':focus-visible') }; });
    if (!r.focusVisible) throw new Error('could not get :focus-visible');
    if (r.style === 'none' || r.width < 2) throw new Error(`no visible focus ring: ${JSON.stringify(r)}`);
  } finally {
    await mock.done();
  }
});

// Final review: a NEW transaction dated in the future is saved as a scheduled one, which carries no
// link, so it shows no suggestion and no "Linked to" (else the forecast counts that money twice).
// Editing an existing linked transaction keeps its link whatever the date.
check('tx-new-future-drops-link', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  const hints = () => page.$$eval('#tx-invoice .inv-suggest', (els) => els.map((e) => e.className));
  try {
    await openTxIncome(page, '1230.00');
    await page.waitForSelector('#tx-invoice .inv-suggest button', { timeout: 3000 });
    await page.click('#tx-invoice .inv-suggest button');
    if (!(await hints()).some((c) => /linked/.test(c))) throw new Error('no linked hint after accepting');
    await page.fill('#tx-form input[name="date"]', isoDay(3));
    if ((await hints()).length) throw new Error(`a new transaction dated in the future shows ${JSON.stringify(await hints())}`);
    // Back to today: the suggestion is offered again, not the old link.
    await page.fill('#tx-form input[name="date"]', isoDay(0));
    await page.waitForSelector('#tx-invoice .inv-suggest:not(.linked)', { timeout: 3000 });
    await page.click('#tx-invoice .inv-suggest button');
    await page.fill('#tx-form input[name="date"]', isoDay(3));
    await page.click('#tx-submit');
    const saved = await waitSaved(mock, (b) => (b.recurring || []).some((r) => r.payee === 'Cliente Exemplo Lda'));
    const rule = saved.recurring.find((r) => r.payee === 'Cliente Exemplo Lda');
    if (rule.docId) throw new Error(`the scheduled transaction carries the link ${rule.docId}`);
    if (saved.transactions.some((t) => t.docId)) throw new Error('a transaction was saved with the link');
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    // An existing linked transaction keeps its link when moved to a later date.
    await openTxIncome(page, '1230.00');
    await page.waitForSelector('#tx-invoice .inv-suggest button', { timeout: 3000 });
    await page.click('#tx-invoice .inv-suggest button');
    await page.click('#tx-submit');
    const first = await waitSaved(mock, (b) => b.transactions.some((t) => t.docId === 'moloni:FT 26/284'));
    const id = first.transactions.find((t) => t.docId === 'moloni:FT 26/284').id;
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await editTxById(page, id);
    await page.waitForSelector('#tx-dialog[open] #tx-invoice .inv-suggest.linked', { timeout: 3000 });
    await page.fill('#tx-form input[name="date"]', isoDay(3));
    if (!(await hints()).some((c) => /linked/.test(c))) throw new Error('editing a linked transaction to a later date dropped its link');
    await page.click('#tx-submit');
    const moved = await waitSaved(mock, (b) => b.transactions.some((t) => t.id === id && t.date === isoDay(3)));
    if (moved.transactions.find((t) => t.id === id).docId !== 'moloni:FT 26/284') throw new Error('the edited transaction lost its link');
  } finally {
    await mock.done();
  }
});

// Final review: a realistic company (fictional) imports a bank file without freezing. 1,500
// documents, 3,000 transactions and a 200-row file. 0.4.1 (I12): with 1,000 parties (a shop with
// many one-off clients), picking an envelope, accepting and unlinking a suggestion each take under
// 300 ms: only the rows they affect are matched again.
check('csv-invoice-perf', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const parties = Array.from({ length: 1000 }, (_, i) => ({ name: `Empresa Ficticia ${i} Lda`, nif: String(500100000 + i), country: 'PT' }));
  const docs = Array.from({ length: 1500 }, (_, i) => {
    const sale = i % 2 === 0;
    const status = i % 10 < 8 ? 'paid' : i % 10 === 8 ? 'open' : 'partial';
    const total = 5000 + ((i * 7919) % 400000);
    const number = `${sale ? 'FT' : 'FC'} 25/${1000 + i}`;
    return { id: `moloni:${number}`, source: 'moloni', kind: sale ? 'sale_invoice' : 'purchase_invoice', number, date: isoDay(-(i % 400)), due_date: isoDay(30 - (i % 400)),
      party: parties[i % parties.length], currency: 'EUR', net: total, vat: [], total, status, paid_amount: status === 'paid' ? total : status === 'partial' ? 1000 : 0,
      paid_at: null, updated_at: `${isoDay(0)}T09:00:00Z`, url: null };
  });
  const mock = await mockCompany(page, { extraDocs: docs });
  await page.route('**/api/budget', async (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    const res = await r.fetch();
    const body = await res.json();
    const acct = body.budget.accounts.find((a) => a.name === 'Savings');
    const env = body.budget.envelopes[0];
    for (let i = 0; i < 3000; i++) {
      body.budget.transactions.push({ id: `perf-tx-${i}`, date: isoDay(-70 - (i % 600)), payee: `Loja Teste ${i % 300}`, note: '', amount: -(100 + ((i * 37) % 9000)),
        accountId: acct.id, envelopeId: env.id, ...(i < 1200 ? { docId: docs[i].id } : {}) });
    }
    return r.fulfill({ response: res, body: JSON.stringify(body) });
  });
  const rows = Array.from({ length: 199 }, (_, i) => `${isoDay(-(i % 60))},COMPRA LOJA ${i} LISBOA,${i % 3 ? '-' : ''}${(10 + ((i * 104729) % 3000)).toFixed(2)}`);
  const csvText = `Date,Description,Amount\n${isoDay(0)},TRF CLIENTE EXEMPLO LDA,1230.00\n${rows.join('\n')}\n`;
  try {
    await page.reload();
    await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
    await page.waitForTimeout(400);
    await page.evaluate(() => document.querySelector('[data-action="bank-import"]').click());
    await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
    await page.selectOption('#csv-account', { label: 'Checking' }).catch(() => {});
    await page.setInputFiles('#csv-file', { name: 'extrato.csv', mimeType: 'text/csv', buffer: Buffer.from(csvText) });
    await page.waitForSelector('#csv-dialog .inv-slot[data-inv="0"] .inv-suggest', { timeout: 120000 });
    const r = await page.evaluate(() => {
      const slots = document.querySelectorAll('#csv-dialog .inv-slot').length;
      const sel = document.querySelector('#csv-dialog select[data-csv-env="0"]');
      sel.focus(); // a row's envelope list is filled in when it is first used (0.4.2 PERF-11)
      const values = [...sel.options].map((o) => o.value).filter((v) => v && !v.startsWith('__'));
      const hint = () => document.querySelector('#csv-dialog .inv-slot[data-inv="0"] .inv-suggest');
      const times = [];
      for (let i = 0; i < 3; i++) {
        sel.value = values[i % values.length];
        const t0 = performance.now();
        sel.dispatchEvent(new Event('change'));
        times.push(performance.now() - t0);
      }
      const kept = !!hint() && !hint().classList.contains('linked');
      const accept = [];
      const unlink = [];
      let linked = true;
      let back = true;
      for (let i = 0; i < 3; i++) {
        let t0 = performance.now();
        hint().querySelector('button').click(); // Accept
        accept.push(performance.now() - t0);
        linked = linked && !!hint() && hint().classList.contains('linked');
        t0 = performance.now();
        hint().querySelector('button').click(); // Unlink
        unlink.push(performance.now() - t0);
        back = back && !!hint() && !hint().classList.contains('linked');
      }
      return { slots, times, accept, unlink, kept, linked, back };
    });
    if (r.slots !== 200) throw new Error(`fixture: ${r.slots} rows with a suggestion slot, expected 200`);
    if (!r.kept) throw new Error('the suggestion went away after an envelope pick');
    if (!r.linked || !r.back) throw new Error(`accept/unlink did not update the row (linked ${r.linked}, back ${r.back})`);
    const median = (list) => [...list].sort((a, b) => a - b)[1];
    const show = (list) => list.map(Math.round).join(', ');
    if (median(r.times) >= 300) throw new Error(`an envelope pick took ${Math.round(median(r.times))} ms (${show(r.times)})`);
    if (median(r.accept) >= 300) throw new Error(`accepting took ${Math.round(median(r.accept))} ms (${show(r.accept)})`);
    if (median(r.unlink) >= 300) throw new Error(`unlinking took ${Math.round(median(r.unlink))} ms (${show(r.unlink)})`);
  } finally {
    await mock.done();
  }
});

// I12 (integration): a bank import indexes the documents once per pool (Finance.invoiceMatcher)
// and matches each row with it, not with Finance.matchInvoice (which indexes them again per row).
// 20,000 fictional documents from 600 made-up parties (one in ten open or part-paid), 200 rows: the
// first pass stays quick (about 0.35 s here, 0.6 s before), and an Accept or a date-format change
// reuses the same index.
check('csv-invoice-matcher-once', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const parties = Array.from({ length: 600 }, (_, i) => ({ name: `Firma Inventada ${i} Lda`, nif: String(500200000 + i), country: 'PT' }));
  const docs = Array.from({ length: 20000 }, (_, i) => {
    const sale = i % 2 === 0;
    const status = i % 20 < 18 ? 'paid' : i % 20 === 18 ? 'open' : 'partial';
    const total = 5000 + ((i * 7919) % 400000);
    const number = `${sale ? 'FT' : 'FC'} 24/${10000 + i}`;
    return { id: `moloni:${number}`, source: 'moloni', kind: sale ? 'sale_invoice' : 'purchase_invoice', number, date: isoDay(-(i % 400)), due_date: isoDay(30 - (i % 400)),
      party: parties[i % parties.length], currency: 'EUR', net: total, vat: [], total, status, paid_amount: status === 'paid' ? total : status === 'partial' ? 1000 : 0,
      paid_at: null, updated_at: `${isoDay(0)}T09:00:00Z`, url: null };
  });
  const mock = await mockCompany(page, { extraDocs: docs });
  const rows = Array.from({ length: 199 }, (_, i) => `${isoDay(-(i % 60))},COMPRA LOJA ${i} LISBOA,${i % 3 ? '-' : ''}${(10 + ((i * 104729) % 3000)).toFixed(2)}`);
  const csvText = `Date,Description,Amount\n${isoDay(0)},TRF CLIENTE EXEMPLO LDA,1230.00\n${rows.join('\n')}\n`;
  try {
    await page.reload();
    await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
    await page.waitForTimeout(400);
    // Count and time every index build and every match the page makes.
    await page.evaluate(() => {
      const F = window.Finance;
      const n = { builds: 0, matches: 0, single: 0, ms: 0 };
      window.__matching = n;
      const build = F.invoiceMatcher;
      const single = F.matchInvoice;
      const timed = (fn) => { const t0 = performance.now(); try { return fn(); } finally { n.ms += performance.now() - t0; } };
      F.invoiceMatcher = (...args) => {
        n.builds++;
        const m = timed(() => build(...args));
        return (...a) => { n.matches++; return timed(() => m(...a)); };
      };
      F.matchInvoice = (...args) => { n.single++; return timed(() => single(...args)); };
    });
    await page.evaluate(() => document.querySelector('[data-action="bank-import"]').click());
    await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
    // Opening the import loads the 20,000 documents.
    const t0 = Date.now();
    while (!mock.counts.finance && Date.now() - t0 < 10000) await page.waitForTimeout(50);
    await page.waitForTimeout(800);
    await page.evaluate(() => Object.assign(window.__matching, { builds: 0, matches: 0, single: 0, ms: 0 }));
    await page.setInputFiles('#csv-file', { name: 'extrato.csv', mimeType: 'text/csv', buffer: Buffer.from(csvText) });
    await page.waitForSelector('#csv-dialog .inv-slot[data-inv="0"] .inv-suggest', { timeout: 60000 });
    const first = await page.evaluate(() => ({ ...window.__matching, slots: document.querySelectorAll('#csv-dialog .inv-slot').length }));
    if (first.slots !== 200) throw new Error(`fixture: ${first.slots} rows with a suggestion slot, expected 200`);
    if (first.builds !== 1) throw new Error(`the first pass indexed the documents ${first.builds} times, expected once`);
    if (first.single) throw new Error(`the first pass called Finance.matchInvoice ${first.single} times (it indexes the documents on every call)`);
    if (first.matches < 200) throw new Error(`the first pass matched ${first.matches} rows with the index, expected 200`);
    if (first.ms >= 1000) throw new Error(`matching the first pass took ${Math.round(first.ms)} ms`);
    // Accept, then a new date format (every row matched again): the same index.
    await page.evaluate(() => Object.assign(window.__matching, { builds: 0, matches: 0, single: 0, ms: 0 }));
    await page.click('#csv-dialog .inv-slot[data-inv="0"] button');
    await page.waitForSelector('#csv-dialog .inv-slot[data-inv="0"] .inv-suggest.linked', { timeout: 3000 });
    const fmt = await page.$eval('#csv-datefmt', (s) => s.value);
    await page.selectOption('#csv-datefmt', fmt === 'YYYY-MM-DD' ? 'DD-MM-YYYY' : 'YYYY-MM-DD');
    await page.selectOption('#csv-datefmt', fmt);
    await page.waitForSelector('#csv-dialog .inv-slot[data-inv="0"] .inv-suggest.linked', { timeout: 3000 });
    const again = await page.evaluate(() => ({ ...window.__matching }));
    if (again.builds) throw new Error(`Accept and a date-format change indexed the documents again (${again.builds} times)`);
    if (again.matches < 199) throw new Error(`after a date-format change, ${again.matches} rows were matched with the index, expected 199 or more`);
  } finally {
    await mock.done();
  }
});

// ---- Company page ----
// The CRM is mocked with page.route and small fictional fixtures (made-up companies, NIFs 5000000xx).
// Each Company check also swaps in a small fictional business budget (GET and PUT /api/budget are
// mocked too, so the demo budget on the server is never touched), so every figure below can be
// worked out by hand. Dates are relative to today. The checks run while the Settings view is open
// and put the page back (routes removed, reloaded, Settings reopened) when they finish.
const coDay = (n) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const CO_LONG_CLIENT = 'Atlântico Design e Comunicação Visual para Marcas Sustentáveis Lda';
const CO_URL = 'http://crm.example.test:8080';
const coAgo = (min) => new Date(Date.now() - min * 60000).toISOString();
const CO_SHOPIFY_ERROR = 'Missing the read_shopify_payments_payouts permission.';
const coHealth = () => ({
  moloni: { ok: true, last_sync: coAgo(120), error: null },
  shopify: { ok: false, last_sync: coAgo(1500), error: CO_SHOPIFY_ERROR },
  documents: 15,
});
const coStatus = (extra = {}) => ({
  configured: true, url: `${CO_URL}/`, lastSyncAt: coAgo(4), lastError: null, skipped: 0, lastWarning: null, documentCount: 15,
  health: coHealth(), healthAt: coAgo(4), healthError: null, running: false, ...extra,
});
// The server's status shape, in its key order.
const CO_OFF = { configured: false, url: null, lastSyncAt: null, lastError: null, skipped: 0, lastWarning: null, documentCount: 0, health: null, healthAt: null, healthError: null, running: false };

function coDocs({ bigBill = true, earlier = false } = {}) {
  const T = coDay(0);
  const doc = (id, kind, number, name, nif, date, due, net, vat, total, status = 'open', extra = {}) => ({
    id, source: 'moloni', kind, number, date, due_date: due, party: name ? { name, nif, country: 'PT' } : null, currency: 'EUR',
    net, vat: Array.isArray(vat) ? vat : vat ? [{ rate: 23, base: net, amount: vat }] : [], total, status, paid_amount: 0, paid_at: null,
    updated_at: `${T}T09:00:00Z`, url: null, ...extra,
  });
  const shop = (id, kind, date, net) => ({ ...doc(id, kind, null, 'Shopify', null, date, null, net, 0, net, 'paid'), source: 'shopify' });
  const docs = [
    // Owed to you: 2,460.00 + 415.00 (615.00, 200.00 paid) + 1,230.00 (20 days overdue) + 369.00 (5 days overdue)
    // + 123.00 (no number, client, due date or link) = 4,597.00, of which 1,599.00 overdue.
    doc('moloni:FT 26/301', 'sale_invoice', 'FT 26/301', CO_LONG_CLIENT, '500000001', T, coDay(30), 200000, 46000, 246000, 'open', { url: 'https://crm.example.test/invoices/301' }),
    doc('moloni:FT 26/302', 'sale_invoice', 'FT 26/302', 'Ribeira Studio Unipessoal', '500000002', T, coDay(10), 50000, 11500, 61500, 'partial', { paid_amount: 20000 }),
    doc('moloni:FT 26/250', 'sale_invoice', 'FT 26/250', 'Casa Fictícia Lda', '500000003', coDay(-100), coDay(-20), 100000, 23000, 123000, 'open', { url: 'https://crm.example.test/invoices/250' }),
    doc('moloni:FT 26/251', 'sale_invoice', 'FT 26/251', 'Pastelaria Imaginária', '500000004', coDay(-100), coDay(-5), 30000, 6900, 36900, 'open', { url: 'javascript:alert(1)' }),
    (({ due_date, url, ...d }) => d)(doc('moloni:draft-7', 'sale_invoice', null, null, null, T, null, 10000, 2300, 12300)),
    // Paid, void and a credit note: none of them is owed.
    doc('moloni:FT 26/303', 'sale_invoice', 'FT 26/303', 'Loja Exemplo', '500000005', T, coDay(30), 40000, 9200, 49200, 'paid', { paid_amount: 49200, paid_at: T }),
    doc('moloni:FT 26/304', 'sale_invoice', 'FT 26/304', 'Casa Fictícia Lda', '500000003', T, coDay(30), 100000, 23000, 123000, 'void'),
    doc('moloni:NC 26/12', 'sale_credit_note', 'NC 26/12', 'Loja Exemplo', '500000005', T, null, 10000, 2300, 12300, 'paid', { paid_amount: 12300 }),
    // Bills to pay: 9,840.00 (issued 100 days ago, due in 12 days) + 246.00 (3 days overdue) + 246.00 = 10,332.00.
    // Everything issued 100 days ago (an earlier IVA period) balances: 230.00 + 69.00 charged = 253.00 + 46.00
    // deductible, so no earlier period has IVA left to pay or carry over, whatever rule ivaPeriod uses.
    doc('moloni:FC 2026/118', 'purchase_invoice', 'FC 2026/118', 'Fornecedor Alfa Lda', '500000011', coDay(-100), coDay(12), 958700,
      [{ rate: 23, base: 110000, amount: 25300 }, { rate: 0, base: 848700, amount: 0, exemption_code: 'M07' }], 984000),
    doc('moloni:FC 2026/097', 'purchase_invoice', 'FC 2026/097', 'Gráfica Beta Unipessoal', '500000012', coDay(-100), coDay(-3), 20000, 4600, 24600),
    doc('moloni:FC 2026/131', 'purchase_invoice', 'FC 2026/131', 'Software Gama Lda', '500000013', T, coDay(20), 20000, 4600, 24600),
    // Shopify: sales, fees and refunds (no IVA lines; nothing owed).
    shop('shopify:payout-88', 'payout', T, 150000),
    shop('shopify:fee-88', 'fee', T, 4500),
    shop('shopify:refund-88', 'refund', T, 6000),
    shop('shopify:payout-87', 'payout', coDay(-35), 120000),
  ];
  if (earlier) {
    // Last month: 92.00 IVA charged and not paid yet (it is due by the 25th of next month).
    // The month before: 23.00 deductible, a credit to recover while that period is still open.
    const B = require('../src/budget.js');
    const m1 = `${B.shiftMonth(T.slice(0, 7), -1)}-15`;
    const m2 = `${B.shiftMonth(T.slice(0, 7), -2)}-15`;
    docs.push(
      doc('moloni:FT 26/290', 'sale_invoice', 'FT 26/290', 'Cliente Anterior Lda', '500000006', m1, m1, 40000, 9200, 49200, 'paid', { paid_amount: 49200, paid_at: m1 }),
      doc('moloni:FC 2026/090', 'purchase_invoice', 'FC 2026/090', 'Fornecedor Delta Lda', '500000014', m2, m2, 10000, 2300, 12300, 'paid', { paid_amount: 12300, paid_at: m2 }),
    );
  }
  return bigBill ? docs : docs.filter((d) => d.id !== 'moloni:FC 2026/118');
}
// IVA this period (everything dated today; the rest is from an earlier period and nets to zero; void never counts):
//   charged 460.00 + 115.00 + 92.00 + 23.00 - 23.00 (credit note) = 667.00; deductible 46.00; due 621.00.
//   Nothing earlier is unpaid, so totalDue is 621.00 too. The "🧾 IVA a entregar" envelope holds 300.00,
//   so: "Set aside €321.00 more".
const CO_IVA = { charged: 66700, deductible: 4600, due: 62100, envelope: 30000, aside: 32100 };

// Cash: 10,000.00 starting balance, then 3 months of 4,000.00 in and 5,500.00 out = 5,500.00 today.
// Runway: 5,500.00 / 1,500.00 a month = 3.7 months. Forecast: -246.00 today, -800.00 rent in 5 days,
// +1,599.00 (the overdue invoices, a week from today), +415.00 in 10 days, then the 9,840.00 bill in
// 12 days takes it below zero from coDay(12). The 246.00 bill in 20 days makes the lowest point; the
// invoice without a due date (+123.00) counts 30 days after its date, so the check asks Finance.
function coBudget() {
  const B = require('../src/budget.js');
  const b = B.create();
  const month = coDay(0).slice(0, 7);
  const acct = B.addAccount(b, { name: 'Conta empresa', balance: 1000000, date: `${B.shiftMonth(month, -4)}-01` });
  const env = (name, group) => B.addEnvelope(b, { name, group });
  const supply = env('📦 Fornecedores', 'Negócio');
  const office = env('Escritório', 'Negócio');
  const iva = env('🧾 IVA a entregar', 'Impostos e contribuições');
  env('🏛️ Segurança Social', 'Impostos e contribuições');
  const reserve = env('Reserva de tesouraria', 'Impostos e contribuições');
  for (const k of [-3, -2, -1]) {
    const m = B.shiftMonth(month, k);
    B.addTransaction(b, { kind: 'income', date: `${m}-05`, payee: 'Ribeira Studio Unipessoal', amount: 400000, accountId: acct.id });
    B.addTransaction(b, { kind: 'spend', date: `${m}-08`, payee: 'Fornecedor Alfa Lda', amount: 470000, envelopeId: supply.id, accountId: acct.id });
    B.addTransaction(b, { kind: 'spend', date: `${m}-10`, payee: 'Escritório Partilhado', amount: 80000, envelopeId: office.id, accountId: acct.id });
    B.setAssigned(b, m, supply.id, 470000);
    B.setAssigned(b, m, office.id, 80000);
  }
  B.setAssigned(b, month, iva.id, CO_IVA.envelope);
  B.setAssigned(b, month, reserve.id, 100000);
  B.addRecurring(b, { kind: 'spend', payee: 'Escritório Partilhado', amount: 80000, envelopeId: office.id, accountId: acct.id, freq: 'monthly', every: 1, next: coDay(5) });
  // As the app would set them, so opening the budget changes nothing and saves nothing.
  if (B.ensureGroupColors) B.ensureGroupColors(b);
  return JSON.parse(JSON.stringify(b));
}

const coJson = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

async function coOpen(page, view) {
  await page.evaluate((v) => {
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    const els = [...document.querySelectorAll(`[data-view="${v}"]`)];
    const el = els.find((e) => e.offsetParent !== null) || els[0];
    if (el) el.click();
  }, view);
  await page.waitForFunction((v) => { const el = document.getElementById(`view-${v}`); return !!el && !el.hidden; }, view, { timeout: 3000 });
}
// The Company page has drawn this state ('ready', 'empty', 'disconnected', 'error', 'loading').
const coState = (page, state) => page.waitForFunction((s) => { const v = document.getElementById('view-company'); return !!v && !v.hidden && v.dataset.state === s; }, state, { timeout: 4000 })
  .catch(async () => { throw new Error(`Company page state is "${await page.evaluate(() => (document.getElementById('view-company') || {}).dataset?.state)}", expected "${state}"`); });
// Settings has drawn the CRM status (it is empty until GET /api/crm answers).
const coCrmShown = (page, re) => page.waitForFunction((src) => new RegExp(src).test((document.getElementById('crm-status') || {}).textContent || ''), re.source, { timeout: 4000 })
  .catch(async () => { throw new Error(`#crm-status "${await page.evaluate(() => (document.getElementById('crm-status') || {}).textContent)}" does not match ${re}`); });

// Routes the CRM, the documents and the budget, reloads, runs fn(state) and always puts the page back.
async function withCompany(page, ctx, opts, fn) {
  const st = { crm: opts.crm === undefined ? coStatus() : opts.crm, docs: opts.docs || coDocs(), financeStatus: 200, syncError: null, healthError: null, slowSync: false, runningUntil: 0, requests: [] };
  // A slow sync answers 202 {running: true}; GET /api/crm then says running until it is done.
  const finishSync = () => { st.crm = { ...st.crm, running: false, lastSyncAt: new Date().toISOString(), lastError: st.syncError, documentCount: st.docs.length,
    // A failed health check keeps the last health it had and only sets healthError.
    ...(st.healthError ? { healthError: st.healthError } : { health: coHealth(), healthAt: new Date().toISOString(), healthError: null }) }; };
  const budget = opts.budget || coBudget();
  const routes = [
    [(u) => u.pathname === '/api/crm' || u.pathname.startsWith('/api/crm/'), async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      st.requests.push({ method: req.method(), path: u.pathname + u.search, body: req.postData() });
      if (st.crm === null) return coJson(route, { error: 'Not found.' }, 404); // a server without the CRM feature
      if (req.method() === 'PUT') {
        const body = JSON.parse(req.postData() || '{}');
        st.crm = { ...coStatus(), url: new URL(body.url).href, lastSyncAt: null, documentCount: 0, health: null }; // the server normalises the address
      } else if (req.method() === 'DELETE') {
        const purge = u.searchParams.get('purge') === '1';
        if (purge) st.docs = []; // the stored documents go too
        st.crm = { ...CO_OFF, documentCount: purge ? 0 : st.crm.documentCount };
      } else if (u.pathname === '/api/crm/sync') {
        if (st.slowSync) {
          st.runningUntil = Date.now() + (st.syncMs || 2500);
          st.crm = { ...st.crm, running: true };
          return coJson(route, { ...st.crm, running: true }, 202);
        }
        finishSync();
      } else if (st.crm.running && Date.now() >= st.runningUntil) {
        finishSync();
      }
      return coJson(route, st.crm);
    }],
    [(u) => u.pathname === '/api/finance', async (route) => {
      st.requests.push({ method: 'GET', path: '/api/finance' });
      // What this request gets is fixed when it arrives; st.financeDelay makes it answer late.
      const docs = st.docs;
      const status = st.financeStatus;
      if (st.financeDelay) await new Promise((r) => setTimeout(r, st.financeDelay));
      st.financeServed = docs.length;
      try {
        return await (status === 200 ? coJson(route, { documents: docs }) : coJson(route, { error: 'The documents could not be read.' }, status));
      } catch { /* the page went away meanwhile */ }
    }],
    [(u) => u.pathname === '/api/budget', (route) => (route.request().method() === 'GET'
      ? coJson(route, { budget, revision: 424242, savedAt: new Date().toISOString() })
      : coJson(route, { revision: 424242, savedAt: new Date().toISOString() }))],
  ];
  for (const [match, handler] of routes) await page.route(match, handler);
  const reload = async () => {
    await page.reload();
    await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await page.waitForTimeout(150);
  };
  st.reload = reload;
  try {
    await reload();
    await fn(st);
  } finally {
    // A save of the fictional budget still on its way must never reach the server: budget
    // writes are swallowed until the page has loaded the real budget again.
    const isBudget = (u) => u.pathname === '/api/budget';
    const swallow = (route) => (route.request().method() === 'GET' ? route.continue()
      : coJson(route, { revision: 424242, savedAt: new Date().toISOString() }));
    await page.route(isBudget, swallow);
    for (const [match, handler] of routes) await page.unroute(match, handler);
    await page.waitForTimeout(400); // longer than the app's 300 ms save delay
    await page.evaluate(() => {
      try { for (const k of Object.keys(localStorage)) if (/^envelo\.(pending\.|iva|profit|nav\.company)/.test(k)) localStorage.removeItem(k); } catch { /* ignore */ }
    });
    await reload();
    await page.unroute(isBudget, swallow);
    await coOpen(page, ctx.view);
  }
}

const coText = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); return el ? el.textContent.replace(/\s+/g, ' ').trim() : null; }, sel);
const coMoney = (page, cents) => page.evaluate((c) => Budget.formatMoney(c, 'EUR'), cents);

check('company-hidden-when-not-configured', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light') return;
  const nav = () => page.evaluate(() => {
    const vis = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const side = [...document.querySelectorAll('#sidebar [data-view="company"]')];
    const more = [...document.querySelectorAll('#more-dialog [data-view="company"]')];
    return { side: side.length, more: more.length, sideHidden: side.every((e) => e.hidden), moreHidden: more.every((e) => e.hidden), sideVisible: side.some(vis) };
  });
  await withCompany(page, ctx, { crm: CO_OFF }, async (st) => {
    for (const [label, crm, re] of [['not configured', CO_OFF, /Not connected/], ['no CRM feature (404)', null, /Not connected/]]) {
      st.crm = crm;
      await st.reload();
      await coCrmShown(page, re);
      const r = await nav();
      if (r.side !== 1 || r.more !== 1) throw new Error(`expected one Company item in the sidebar and in More, found ${r.side} and ${r.more}`);
      if (!r.sideHidden || !r.moreHidden || r.sideVisible) throw new Error(`Company shown when ${label}: ${JSON.stringify(r)}`);
    }
    st.crm = coStatus();
    await st.reload();
    await coCrmShown(page, /Connected/);
    const on = await nav();
    if (on.sideHidden || on.moreHidden) throw new Error(`Company still hidden once configured: ${JSON.stringify(on)}`);
    if (ctx.width >= 900 && !on.sideVisible) throw new Error('Company is not visible in the sidebar');
    if (ctx.width < 900) {
      await page.click('.bottom-nav [data-action="more"]');
      await page.waitForSelector('#more-dialog[open] [data-view="company"]', { state: 'visible', timeout: 3000 });
      await page.click('#more-dialog [data-view="company"]');
      await coState(page, 'ready');
    }
  });
});

check('company-owed-and-overdue', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.width !== 1440) return;
  await withCompany(page, ctx, {}, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const r = await page.evaluate(() => {
      const colour = (v) => { const p = document.createElement('i'); p.style.color = `var(${v})`; document.body.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; };
      const rows = (sel) => [...document.querySelectorAll(`${sel} tbody tr`)].map((tr) => ({
        overdue: tr.classList.contains('overdue'),
        number: (tr.querySelector('.co-num') || {}).textContent,
        out: getComputedStyle(tr.querySelector('.co-out')).color,
        due: getComputedStyle(tr.querySelector('.co-due')).color,
        badge: (tr.querySelector('.co-late') || { textContent: '' }).textContent.trim(),
        link: (() => { const a = tr.querySelector('a'); return a ? { href: a.getAttribute('href'), rel: a.getAttribute('rel'), target: a.getAttribute('target') } : null; })(),
        party: (tr.querySelector('.co-party') || {}).textContent,
      }));
      return {
        bad: colour('--bad'), owed: rows('#co-owed'), bills: rows('#co-bills'),
        owedTotal: (document.getElementById('co-owed-total') || {}).textContent, billsTotal: (document.getElementById('co-bills-total') || {}).textContent,
        jsLinks: document.querySelectorAll('#view-company a[href^="javascript"]').length,
      };
    });
    const want = { owed: await coMoney(page, 459700), bills: await coMoney(page, 1033200) };
    if (r.owed.length !== 5) throw new Error(`Owed to you has ${r.owed.length} rows, expected 5`);
    if (r.bills.length !== 3) throw new Error(`Bills to pay has ${r.bills.length} rows, expected 3`);
    if (!r.owedTotal || !r.owedTotal.includes(want.owed)) throw new Error(`Owed total "${r.owedTotal}", expected ${want.owed}`);
    if (!r.billsTotal || !r.billsTotal.includes(want.bills)) throw new Error(`Bills total "${r.billsTotal}", expected ${want.bills}`);
    const late = r.owed.filter((x) => x.overdue);
    if (late.length !== 2 || r.bills.filter((x) => x.overdue).length !== 1) throw new Error(`overdue rows: ${late.length} owed, ${r.bills.filter((x) => x.overdue).length} bills`);
    for (const x of [...r.owed, ...r.bills]) {
      if (x.overdue && (x.out !== r.bad || x.due !== r.bad)) throw new Error(`overdue row ${x.number} is not red (${x.out}, ${x.due}, red is ${r.bad})`);
      if (!x.overdue && (x.out === r.bad || x.badge)) throw new Error(`row ${x.number} is red or has a badge but is not overdue`);
    }
    const badges = late.map((x) => x.badge).sort();
    if (badges[0] !== '20 days overdue' || badges[1] !== '5 days overdue') throw new Error(`badges: ${badges.join(' / ')}`);
    const first = r.owed.find((x) => /FT 26\/301/.test(x.number));
    if (!first || !first.link || first.link.href !== 'https://crm.example.test/invoices/301' || first.link.rel !== 'noopener noreferrer' || first.link.target !== '_blank') throw new Error(`FT 26/301 link: ${JSON.stringify(first && first.link)}`);
    if (r.owed.find((x) => /FT 26\/302/.test(x.number)).link) throw new Error('FT 26/302 has no url but is a link');
    if (r.jsLinks) throw new Error('a javascript: url was turned into a link');
    const bare = r.owed.find((x) => !/FT/.test(x.number));
    if (!bare || /null|undefined/.test(bare.party + bare.number)) throw new Error(`the document without number or client reads "${bare && bare.party}" / "${bare && bare.number}"`);
  });
});

check('company-iva-set-aside', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width === 1000) return;
  await withCompany(page, ctx, {}, async (st) => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const fig = async () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#co-iva [data-k]')].map((el) => [el.dataset.k, el.textContent.trim()])));
    const want = { charged: await coMoney(page, CO_IVA.charged), deductible: await coMoney(page, CO_IVA.deductible), due: await coMoney(page, CO_IVA.due) };
    const f = await fig();
    for (const k of Object.keys(want)) if (f[k] !== want[k]) throw new Error(`IVA ${k} "${f[k]}", expected ${want[k]}`);
    const env = await page.evaluate(() => { const s = document.getElementById('co-iva-env'); return s && s.selectedOptions[0] ? s.selectedOptions[0].textContent : null; });
    if (!/IVA a entregar/.test(env || '')) throw new Error(`compared with "${env}", expected the IVA a entregar envelope`);
    const aside = `Set aside ${await coMoney(page, CO_IVA.aside)} more`;
    const text = await coText(page, '#co-iva-aside');
    if (!text || !text.includes(aside)) throw new Error(`"${text}" lacks "${aside}"`);
    // Month instead of quarter: everything is dated today, so the same figures; the choice is kept on this device.
    await page.click('#co-iva [data-period="month"]');
    await page.waitForFunction(() => document.querySelector('#co-iva [data-period="month"]').getAttribute('aria-pressed') === 'true', null, { timeout: 3000 });
    const m = await fig();
    if (m.due !== want.due) throw new Error(`monthly IVA due "${m.due}"`);
    if (!/this month/i.test(await coText(page, '#co-iva-h'))) throw new Error('heading does not say "this month"');
    // Another envelope: the reserve holds 1,000.00, which covers 621.00.
    await page.selectOption('#co-iva-env', { label: 'Reserva de tesouraria' });
    await page.waitForFunction(() => /Covered ✓/.test(document.getElementById('co-iva-aside').textContent), null, { timeout: 3000 })
      .catch(async () => { throw new Error(`after picking the reserve: "${await coText(page, '#co-iva-aside')}"`); });
    const saved = await page.evaluate(() => ({ period: localStorage.getItem('envelo.ivaPeriod'), env: localStorage.getItem('envelo.ivaEnvelope') }));
    if (saved.period !== 'month' || !saved.env) throw new Error(`not kept on this device: ${JSON.stringify(saved)}`);
    await st.reload();
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const after = await page.evaluate(() => ({ pressed: document.querySelector('#co-iva [data-period="month"]').getAttribute('aria-pressed'), env: document.getElementById('co-iva-env').selectedOptions[0].textContent, aside: document.getElementById('co-iva-aside').textContent }));
    if (after.pressed !== 'true' || after.env !== 'Reserva de tesouraria' || !/Covered ✓/.test(after.aside)) throw new Error(`after reload: ${JSON.stringify(after)}`);
  });
});

check('company-forecast-warning', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width === 1000) return;
  await withCompany(page, ctx, {}, async (st) => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const warn = () => page.evaluate(() => {
      const w = document.getElementById('co-forecast-warn');
      return { shown: !!w && !w.hidden && w.getClientRects().length > 0, date: w && w.dataset.date, text: w ? w.textContent : '', chart: !!document.querySelector('#co-forecast-chart svg'), runway: (document.getElementById('co-runway') || {}).textContent || '' };
    });
    const r = await warn();
    if (!r.shown) throw new Error('no below-zero warning');
    if (r.date !== coDay(12)) throw new Error(`warning date ${r.date}, expected ${coDay(12)}`);
    if (!/below zero/i.test(r.text)) throw new Error(`warning text: ${r.text}`);
    // The lowest point as Finance works it out (an invoice without a due date counts 30 days after its date).
    const fc = await page.evaluate(([b, docs, today]) => {
      const f = Finance.forecast(Budget.fromJSON(b, { trusted: true }), docs, { days: 90, today, linkedDocIds: new Set() });
      return { firstNegative: f.firstNegative, low: f.low.balance };
    }, [coBudget(), coDocs(), coDay(0)]);
    if (fc.firstNegative !== coDay(12)) throw new Error(`fixture: Finance says below zero from ${fc.firstNegative}, expected ${coDay(12)}`);
    const low = await coMoney(page, fc.low);
    if (fc.low > -349500 || !r.text.includes(low)) throw new Error(`warning "${r.text}" lacks the lowest balance ${low}`);
    if (!r.chart) throw new Error('no forecast chart');
    if (!/3\.7/.test(r.runway)) throw new Error(`runway "${r.runway}", expected 3.7 months`);
    // Without the big bill it stays above zero. Sync now (a slow one: 202, then polled while running)
    // fetches the documents again once it is done.
    st.docs = coDocs({ bigBill: false });
    st.slowSync = true;
    const before = st.requests.length;
    await page.click('#view-company [data-action="crm-sync"]');
    // Busy, not disabled: a disabled button would drop the keyboard focus (A11Y-1).
    await page.waitForFunction(() => { const b = document.getElementById('co-sync-btn'); return !b.disabled && b.getAttribute('aria-disabled') === 'true' && /Syncing/.test(b.textContent); }, null, { timeout: 2000 })
      .catch(() => { throw new Error('no "Syncing…" state while the sync runs'); });
    await page.waitForFunction(() => { const w = document.getElementById('co-forecast-warn'); return !w || w.hidden; }, null, { timeout: 9000 })
      .catch(() => { throw new Error('warning still shown after the bill went away'); });
    const sent = st.requests.slice(before).map((q) => `${q.method} ${q.path}`);
    const polls = sent.filter((q) => q === 'GET /api/crm').length;
    if (!sent.includes('POST /api/crm/sync') || !sent.includes('GET /api/finance') || !polls) throw new Error(`Sync now sent: ${sent.join(', ')}`);
    if (sent.lastIndexOf('GET /api/finance') < sent.indexOf('GET /api/crm')) throw new Error(`documents were not fetched after the sync finished: ${sent.join(', ')}`);
    const idle = await page.evaluate(() => { const b = document.getElementById('co-sync-btn'); return !b.disabled && b.getAttribute('aria-disabled') !== 'true' && b.textContent.trim() === 'Sync now'; });
    if (!idle) throw new Error('Sync now button did not come back');
  });
});

check('crm-settings-token-never-shown', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width === 1000) return;
  const TOKEN = 'fict-Tok3n-9Qx7Lw2Zr8';
  const leaks = () => page.evaluate((t) => {
    const out = [];
    if (document.documentElement.outerHTML.includes(t)) out.push('HTML');
    for (const el of document.querySelectorAll('input, textarea, select')) if (String(el.value).includes(t)) out.push(`#${el.id || el.name} value`);
    try { for (const s of [localStorage, sessionStorage]) for (const k of Object.keys(s)) if (String(s.getItem(k)).includes(t)) out.push(`storage ${k}`); } catch { /* ignore */ }
    return out;
  }, TOKEN);
  await withCompany(page, ctx, { crm: CO_OFF }, async (st) => {
    await coOpen(page, 'settings');
    await coCrmShown(page, /Not connected/);
    const before = await page.evaluate(() => ({
      hint: document.getElementById('crm-card').textContent.replace(/\s+/g, ' '),
      sync: document.getElementById('crm-sync').hidden, disc: document.getElementById('crm-disconnect').hidden,
      type: document.getElementById('crm-token').type,
    }));
    if (!before.hint.includes("Create a token with scope finance:read in the CRM's Settings.")) throw new Error('token hint missing');
    if (!before.sync || !before.disc) throw new Error('Sync now / Disconnect shown before connecting');
    if (before.type !== 'password') throw new Error(`token field is type ${before.type}`);
    await page.fill('#crm-url', CO_URL);
    await page.fill('#crm-token', TOKEN);
    await page.click('#crm-save');
    await coCrmShown(page, /Connected/);
    const put = st.requests.find((q) => q.method === 'PUT' && q.path === '/api/crm');
    if (!put) throw new Error('Save sent no PUT /api/crm');
    const body = JSON.parse(put.body);
    if (body.url !== CO_URL || body.token !== TOKEN) throw new Error(`PUT body ${put.body.replace(TOKEN, '<token>')}`);
    await page.waitForTimeout(300);
    const left = await leaks();
    if (left.length) throw new Error(`token found after save in: ${left.join(', ')}`);
    if (await page.inputValue('#crm-token') !== '') throw new Error('token input is not empty after save');
    // Each source's state from the CRM's health check.
    await page.waitForFunction(() => /Moloni ✓ synced/.test((document.getElementById('crm-health') || {}).textContent || ''), null, { timeout: 4000 })
      .catch(async () => { throw new Error(`sources: "${await coText(page, '#crm-health')}"`); });
    const sources = await coText(page, '#crm-health');
    if (!sources.includes(`Shopify ✗ ${CO_SHOPIFY_ERROR}`)) throw new Error(`sources: "${sources}"`);
    // A failed sync shows its error as an alert, in red.
    st.syncError = 'The CRM refused the token (401). Check the token in Settings.';
    await page.click('#crm-sync');
    await page.waitForFunction(() => { const e = document.getElementById('crm-error'); return e && !e.hidden && /refused the token/.test(e.textContent); }, null, { timeout: 4000 })
      .catch(() => { throw new Error('sync error not shown'); });
    if (await page.getAttribute('#crm-error', 'role') !== 'alert') throw new Error('#crm-error has no role="alert"');
    const red = await page.evaluate(() => { const p = document.createElement('i'); p.style.color = 'var(--bad)'; document.body.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return getComputedStyle(document.getElementById('crm-error')).color === c; });
    if (!red) throw new Error('the sync error is not red');
    // A failed health check is a warning next to the sources, not a sync failure.
    st.syncError = null;
    st.healthError = 'The health check timed out after 10 s.';
    await page.click('#crm-sync');
    await page.waitForFunction(() => /timed out after 10 s/.test((document.getElementById('crm-health') || {}).textContent || ''), null, { timeout: 4000 })
      .catch(async () => { throw new Error(`health error not shown: "${await coText(page, '#crm-health')}"`); });
    const warn = await page.evaluate(() => {
      const li = [...document.querySelectorAll('#crm-health li')].find((l) => /timed out/.test(l.textContent));
      const p = document.createElement('i'); p.style.color = 'var(--bad)'; document.body.appendChild(p); const bad = getComputedStyle(p).color; p.remove();
      return { errHidden: document.getElementById('crm-error').hidden, cls: li.className, red: getComputedStyle(li).color === bad };
    });
    if (!warn.errHidden) throw new Error('a failed health check is shown as a sync failure');
    if (warn.cls !== 'warn' || warn.red) throw new Error(`the health check failure is not a warning: ${JSON.stringify(warn)}`);
    st.healthError = null;
    // Disconnect asks first, and can delete the stored documents.
    await page.click('#crm-disconnect');
    await page.waitForSelector('#crm-dialog[open]', { timeout: 3000 });
    const dialog = await coText(page, '#crm-dialog');
    if (!/downloaded invoices/.test(dialog) || !/[Rr]evoke the token/.test(dialog)) throw new Error(`dialog: "${dialog}"`);
    await page.check('#crm-purge');
    await page.click('#crm-dialog [data-action="crm-disconnect-confirm"]');
    await coCrmShown(page, /Not connected/);
    if (!st.requests.some((q) => q.method === 'DELETE' && q.path === '/api/crm?purge=1')) throw new Error('Disconnect did not send DELETE /api/crm?purge=1');
    const hidden = await page.evaluate(() => [...document.querySelectorAll('[data-view="company"]')].every((e) => e.hidden));
    if (!hidden) throw new Error('Company still in the menus after Disconnect');
    const after = await leaks();
    if (after.length) throw new Error(`token found after disconnect in: ${after.join(', ')}`);
  });
});

check('company-states', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  await withCompany(page, ctx, { crm: CO_OFF }, async (st) => {
    await coOpen(page, 'company');
    await coState(page, 'disconnected');
    if (!await page.$('#view-company [data-action="crm-settings"]')) throw new Error('not connected: no link to Settings');
    await page.click('#view-company [data-action="crm-settings"]');
    await page.waitForFunction(() => !document.getElementById('view-settings').hidden, null, { timeout: 3000 });
    // Connected, nothing synced yet.
    st.crm = coStatus({ documentCount: 0 });
    st.docs = [];
    await st.reload();
    await coOpen(page, 'company');
    await coState(page, 'empty');
    // The last sync failed: its error is an alert above the documents.
    st.crm = coStatus({ lastError: 'Could not reach the CRM (ECONNREFUSED).' });
    st.docs = coDocs();
    await st.reload();
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const a = await page.evaluate(() => { const el = document.getElementById('co-alert'); return { role: el.getAttribute('role'), shown: !el.hidden, text: el.textContent }; });
    if (a.role !== 'alert' || !a.shown || !/ECONNREFUSED/.test(a.text)) throw new Error(`sync error alert: ${JSON.stringify(a)}`);
    // The documents cannot be loaded at all.
    st.crm = coStatus();
    st.financeStatus = 500;
    await st.reload();
    await coOpen(page, 'company');
    await coState(page, 'error');
    const e = await page.evaluate(() => { const el = document.getElementById('co-alert'); return { shown: !el.hidden, text: el.textContent }; });
    if (!e.shown || !/could not be read/.test(e.text)) throw new Error(`load error alert: ${JSON.stringify(e)}`);
    // Opening the page again asks again: a failure is never kept for the Company page.
    st.financeStatus = 200;
    await coOpen(page, 'budget');
    await coOpen(page, 'company');
    await coState(page, 'ready');
  });
});

check('company-no-overflow', async (page, ctx) => {
  if (ctx.view !== 'settings') return;
  await withCompany(page, ctx, {}, async (st) => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(SHOTS, `company-${ctx.style}-${ctx.theme}-${ctx.width}.png`), fullPage: true });
    const r = await page.evaluate(() => {
      const view = document.getElementById('view-company');
      const box = view.getBoundingClientRect();
      const out = [];
      for (const el of view.querySelectorAll('*')) {
        if (el instanceof SVGElement || !el.getClientRects().length) continue;
        const cs = getComputedStyle(el);
        const b = el.getBoundingClientRect();
        const id = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${String(el.className).split(' ')[0]}`;
        if (b.right > box.right + 1 || b.left < box.left - 1) out.push(`${id} sticks out (${Math.round(b.left)}-${Math.round(b.right)})`);
        if (cs.display !== 'inline' && el.scrollWidth > el.clientWidth + 1 && !(cs.textOverflow === 'ellipsis' && cs.overflowX === 'hidden')) out.push(`${id} overflows by ${el.scrollWidth - el.clientWidth}px`);
      }
      return { doc: document.documentElement.scrollWidth - window.innerWidth, out: out.slice(0, 6), sections: ['co-owed', 'co-bills', 'co-iva', 'co-profit', 'co-cash'].filter((s) => !document.getElementById(s) || !document.getElementById(s).getClientRects().length) };
    });
    if (r.doc > 0) throw new Error(`page scrolls sideways by ${r.doc}px`);
    if (r.out.length) throw new Error(r.out.join('; '));
    if (r.sections.length) throw new Error(`sections not shown: ${r.sections.join(', ')}`);
    // The Settings card, connected, with a health check that could not run.
    st.crm = coStatus({ healthError: 'The health check timed out after 10 s.' });
    await st.reload();
    await coOpen(page, 'settings');
    await coCrmShown(page, /Connected/);
    await page.locator('#crm-card').screenshot({ path: path.join(SHOTS, `crm-card-${ctx.style}-${ctx.theme}-${ctx.width}.png`) });
    const card = await page.evaluate(() => {
      const c = document.getElementById('crm-card').getBoundingClientRect();
      return [...document.querySelectorAll('#crm-card *')].filter((el) => el.getClientRects().length && (el.getBoundingClientRect().right > c.right + 1)).map((el) => el.id || el.className || el.tagName);
    });
    if (card.length) throw new Error(`sticks out of the CRM card: ${card.slice(0, 4).join(', ')}`);
  });
});

check('company-dark-contrast', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'dark') return;
  const measure = (root) => page.evaluate(([sel, fn]) => {
    const ratio = new Function(`return (${fn})()`)();
    const bgOf = (el) => { let n = el; while (n) { const c = getComputedStyle(n).backgroundColor; if (c && !/rgba\(.*, 0\)$|transparent/.test(c)) return c; n = n.parentElement; } return getComputedStyle(document.body).backgroundColor; };
    const out = [];
    const walker = document.createTreeWalker(document.querySelector(sel), NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const el = t.parentElement;
      if (!t.textContent.trim() || !el || !el.getClientRects().length) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      const svg = el instanceof SVGElement;
      const fg = svg ? cs.fill : cs.color;
      const host = svg ? el.ownerSVGElement.parentElement : el;
      const r = ratio(fg, bgOf(host));
      if (r < 4.5) out.push(`"${t.textContent.trim().slice(0, 30)}" ${r.toFixed(2)} (${fg} on ${bgOf(host)})`);
    }
    return out;
  }, [root, contrastFn.toString()]);
  await withCompany(page, ctx, {}, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const bad = await measure('#view-company');
    await coOpen(page, 'settings');
    await coCrmShown(page, /Connected/);
    bad.push(...await measure('#crm-card'));
    if (bad.length) throw new Error(`low contrast: ${bad.slice(0, 5).join('; ')}`);
  });
});

// Sign out while a Company page load is on its way, sign in again: the page loads (it is not left on
// "Loading…") and the previous session's late answer never shows. Signing out and in are mocked, so
// the real session the other checks use stays signed in.
check('company-sign-out-and-in', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const me = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user);
  await withCompany(page, ctx, {}, async (st) => {
    const auth = [
      [(u) => u.pathname === '/api/logout', (route) => coJson(route, { ok: true })],
      [(u) => u.pathname === '/api/login', (route) => coJson(route, { user: me })],
    ];
    for (const [m, h] of auth) await page.route(m, h);
    try {
      await coOpen(page, 'company');
      await coState(page, 'ready');
      const OLD = 'Sessão Anterior Lda';
      st.docs = [{ ...coDocs()[0], id: 'moloni:FT 26/999', number: 'FT 26/999', party: { name: OLD, nif: '500000099', country: 'PT' } }];
      st.financeDelay = 2500;
      const asked = st.requests.length;
      await page.click('#co-sync-btn');
      const t0 = Date.now();
      while (!st.requests.slice(asked).some((q) => q.path === '/api/finance') && Date.now() - t0 < 4000) await page.waitForTimeout(50);
      if (!st.requests.slice(asked).some((q) => q.path === '/api/finance')) throw new Error('Sync now did not reload the documents');
      await page.evaluate(() => document.querySelector('[data-action="logout"]').click());
      await page.waitForSelector('#auth:not([hidden])', { timeout: 4000 });
      st.docs = coDocs();
      st.financeDelay = 0;
      await page.fill('#auth-form input[name="email"]', me.email);
      await page.fill('#auth-password', 'fictional-password-1');
      await page.click('#auth-submit');
      await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
      const shown = await page.evaluate(() => [...document.querySelectorAll('[id^="view-"]')].filter((v) => /^(MAIN|SECTION)$/.test(v.tagName) && !v.hidden).map((v) => v.id));
      if (shown.join() !== 'view-budget') throw new Error(`after signing in again the page shows ${shown.join(', ') || 'nothing'}, not the budget`);
      await coOpen(page, 'company');
      await coState(page, 'ready');
      for (const wait of [0, 3000]) {
        await page.waitForTimeout(wait); // the previous session's answer arrives meanwhile
        const r = await page.evaluate(() => ({ text: document.getElementById('view-company').textContent, rows: document.querySelectorAll('#co-owed tbody tr').length, state: document.getElementById('view-company').dataset.state }));
        if (r.text.includes(OLD)) throw new Error(`a document from before signing out is shown (${wait} ms)`);
        if (r.state !== 'ready' || r.rows !== 5) throw new Error(`after signing in again: state ${r.state}, ${r.rows} rows owed (${wait} ms)`);
      }
    } finally {
      for (const [m, h] of auth) await page.unroute(m, h);
    }
  });
});

// A sync that goes on in the background is polled; the polls must never redraw the page under
// someone typing in a budget amount.
check('company-sync-keeps-typing', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  await withCompany(page, ctx, {}, async (st) => {
    st.slowSync = true;
    st.syncMs = 7000;
    await coOpen(page, 'settings');
    await coCrmShown(page, /Connected/);
    await page.click('#crm-sync');
    await page.waitForFunction(() => /Syncing/.test(document.getElementById('crm-sync').textContent), null, { timeout: 4000 });
    await coOpen(page, 'budget');
    const input = page.locator('#envelope-rows input[data-env]').first();
    await input.fill('123.45');
    const polls = () => st.requests.filter((q) => q.method === 'GET' && q.path === '/api/crm').length;
    const typed = () => page.evaluate(() => { const a = document.activeElement; return { value: a && a.value, env: a && a.dataset && a.dataset.env, attached: !!(a && a.isConnected) }; });
    const before = await typed();
    if (before.value !== '123.45') throw new Error(`could not type into a budget amount: ${JSON.stringify(before)}`);
    // Past a poll while the sync still runs, then past the poll that sees it finish.
    const p0 = polls();
    let t0 = Date.now();
    while (polls() === p0 && Date.now() - t0 < 5000) await page.waitForTimeout(100);
    if (polls() === p0) throw new Error('no poll of GET /api/crm within 5 s');
    await page.waitForTimeout(200);
    const mid = await typed();
    if (mid.value !== '123.45' || mid.env !== before.env || !mid.attached) throw new Error(`a poll wiped the typing: ${JSON.stringify(mid)}`);
    t0 = Date.now();
    while (Date.now() - t0 < 12000 && !await page.evaluate(() => document.getElementById('crm-sync').textContent === 'Sync now')) await page.waitForTimeout(200);
    if (!await page.evaluate(() => document.getElementById('crm-sync').textContent === 'Sync now')) throw new Error('the sync never finished');
    const after = await typed();
    if (after.value !== '123.45' || after.env !== before.env || !after.attached) throw new Error(`the end of the sync wiped the typing: ${JSON.stringify(after)}`);
    await page.keyboard.press('Escape');
  });
});

// Signing out stops the polling of a sync that runs on the server; signing in again polls only when
// the new session's own status says a sync is running.
check('company-poll-stops-on-sign-out', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const me = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user);
  await withCompany(page, ctx, {}, async (st) => {
    const auth = [
      [(u) => u.pathname === '/api/logout', (route) => coJson(route, { ok: true })],
      [(u) => u.pathname === '/api/login', (route) => coJson(route, { user: me })],
    ];
    for (const [m, h] of auth) await page.route(m, h);
    const gets = () => st.requests.filter((q) => q.method === 'GET' && q.path === '/api/crm').length;
    const waitMore = async (n, ms) => { const t0 = Date.now(); while (gets() <= n && Date.now() - t0 < ms) await page.waitForTimeout(100); return gets() > n; };
    const signOut = async () => {
      await page.evaluate(() => document.querySelector('[data-action="logout"]').click());
      await page.waitForSelector('#auth:not([hidden])', { timeout: 4000 });
    };
    const signIn = async () => {
      await page.fill('#auth-form input[name="email"]', me.email);
      await page.fill('#auth-password', 'fictional-password-1');
      await page.click('#auth-submit');
      await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
      await coCrmShown(page, /Connected/);
    };
    try {
      st.slowSync = true;
      st.syncMs = 10 * 60 * 1000; // still running whenever it is asked
      await coOpen(page, 'settings');
      await coCrmShown(page, /Connected/);
      await page.click('#crm-sync');
      if (!await waitMore(gets(), 5000)) throw new Error('the running sync was not polled');
      await signOut();
      const n0 = gets();
      await page.waitForTimeout(7000);
      if (gets() !== n0) throw new Error(`${gets() - n0} GET /api/crm after signing out`);
      // The new session's status says nothing runs: nothing polls.
      st.crm = coStatus();
      await signIn();
      const n1 = gets();
      await page.waitForTimeout(4000);
      if (gets() !== n1) throw new Error(`${gets() - n1} GET /api/crm after signing in, with no sync running`);
      // It does say a sync runs: that one is polled.
      await signOut();
      st.crm = coStatus({ running: true });
      st.runningUntil = Date.now() + 10 * 60 * 1000;
      await signIn();
      if (!await waitMore(gets(), 5000)) throw new Error('a sync the new session reports as running is not polled');
    } finally {
      for (const [m, h] of auth) await page.unroute(m, h);
    }
  });
});

// An address being edited is never replaced by a status that arrives meanwhile.
check('crm-url-edit-survives-poll', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  await withCompany(page, ctx, {}, async (st) => {
    const gets = () => st.requests.filter((q) => q.method === 'GET' && q.path === '/api/crm').length;
    st.slowSync = true;
    st.syncMs = 10 * 60 * 1000;
    await coOpen(page, 'settings');
    await coCrmShown(page, /Connected/);
    await page.click('#crm-sync');
    await page.waitForFunction(() => /Syncing/.test(document.getElementById('crm-sync').textContent), null, { timeout: 4000 });
    const EDIT = 'http://crm-novo.example.test:9090';
    await page.fill('#crm-url', EDIT);
    await page.press('#crm-url', 'Tab');
    const focused = await page.evaluate(() => document.activeElement && document.activeElement.id);
    if (focused !== 'crm-token') throw new Error(`Tab went to #${focused}, not the token`);
    const n = gets();
    const t0 = Date.now();
    while (gets() === n && Date.now() - t0 < 5000) await page.waitForTimeout(100);
    if (gets() === n) throw new Error('no poll within 5 s');
    await page.waitForTimeout(200);
    const value = await page.inputValue('#crm-url');
    if (value !== EDIT) throw new Error(`a poll replaced the edited address with "${value}"`);
  });
});

// IVA from an earlier period that is not paid yet (and one with a credit) adds up to the tile.
// A credit from the period just before is carried into this one: "credit carried from", no "pay by".
check('company-iva-earlier-period', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const B = require('../src/budget.js');
  const lastMonth = `${B.shiftMonth(coDay(0).slice(0, 7), -1)}-15`;
  const credit = [...coDocs(), { ...coDocs()[9], id: 'moloni:FC 2026/101', number: 'FC 2026/101', date: lastMonth, due_date: lastMonth,
    net: 20000, vat: [{ rate: 23, base: 20000, amount: 4600 }], total: 24600, status: 'paid', paid_amount: 24600, paid_at: lastMonth }];
  const fixtures = [['earlier', coDocs({ earlier: true })], ['carried credit', credit]];
  await withCompany(page, ctx, { docs: fixtures[0][1] }, async (st) => {
    for (const [label, docs] of fixtures) {
      if (st.docs !== docs) { st.docs = docs; await st.reload(); }
      await coOpen(page, 'company');
      await coState(page, 'ready');
      await page.click('#co-iva [data-action="co-iva-period"][data-period="month"]');
      await page.waitForFunction(() => /this month/.test(document.getElementById('co-iva-h').textContent), null, { timeout: 3000 });
      const r = await page.evaluate(([list, today]) => {
        // The IVA envelope has spent nothing, so no earlier period counts as paid.
        const iva = Finance.ivaPeriod(list, { period: 'month', today, payments: [] });
        const eur = (c) => Budget.formatMoney(c, 'EUR');
        const fmtDate = (d) => { const [y, mo, day] = d.split('-').map(Number); const o = { day: 'numeric', month: 'short' }; if (y !== new Date().getFullYear()) o.year = 'numeric'; return new Date(y, mo - 1, day).toLocaleDateString(undefined, o); };
        const name = (start) => { const [y, m] = start.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' }); };
        const shown = iva.previous.filter((p) => p.due || p.carryIn);
        const due = shown.filter((p) => p.payment > 0);
        const net = (p) => (p.carryIn ? `${eur(p.due)} less ${eur(-p.carryIn)} credit carried in` : '');
        // Each return keeps its own payment date.
        const byDate = new Map();
        for (const p of iva.toPay) byDate.set(p.paymentDeadline, (byDate.get(p.paymentDeadline) || 0) + p.amount);
        const dates = [...byDate.keys()].sort();
        const tile = [...document.querySelectorAll('#co-kpis .co-kpi')].find((k) => /IVA/.test(k.querySelector('.co-kpi-label').textContent));
        const t = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
        const sel = document.getElementById('co-iva-env');
        const envName = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex].textContent : '';
        return {
          dueCount: due.length,
          subHtml: tile ? tile.querySelector('.co-kpi-sub').innerHTML : '',
          dateCount: dates.length,
          carryIn: iva.carryIn,
          creditLines: [...document.querySelectorAll('#co-iva-more .co-prev')].map(t).filter((x) => /credit carried into the next return/.test(x)),
          want: {
            label: 'IVA to pay',
            value: eur(iva.totalDue),
            // An overdue return "was due" its date (for 60 days at most). Several: one line each.
            sub: dates.length <= 1 ? ((dates[0] || iva.paymentDeadline) < today ? `was due ${fmtDate(dates[0])}` : `pay by ${fmtDate(dates[0] || iva.paymentDeadline)}`)
              : dates.map((d) => `${eur(byDate.get(d))} ${d < today ? 'was due' : 'by'} ${fmtDate(d)}`).join(' '),
            lines: [
              ...due.map((p) => (p.overdue ? `Overdue: ${eur(p.payment)} for ${name(p.start)} was due ${fmtDate(p.paymentDeadline)}, if not paid yet. Envelo looks for one payment of exactly ${eur(p.payment)} from ${envName} by ${fmtDate(p.countsUntil)}.`
                : `plus ${eur(p.payment)} still due for ${name(p.start)} (${net(p) ? `${net(p)}; ` : ''}pay by ${fmtDate(p.paymentDeadline)}), if not paid yet`)),
              ...shown.filter((p) => !p.payment).map((p) => `${name(p.start)}: nothing to pay${net(p) ? ` (${net(p)})` : ''}${p.carryOut ? `, ${eur(-p.carryOut)} credit carried into the next return` : ''}`),
              `${eur(iva.totalDue)} to pay in all`,
            ],
            aside: `Set aside ${eur(iva.totalDue - 30000)} more`,
          },
          got: {
            label: t(tile && tile.querySelector('.co-kpi-label')), value: t(tile && tile.querySelector('.co-kpi-value')), sub: t(tile && tile.querySelector('.co-kpi-sub')),
            more: t(document.getElementById('co-iva-more')), figures: t(document.getElementById('co-iva-figures')), aside: t(document.getElementById('co-iva-aside')),
          },
        };
      }, [docs, coDay(0)]);
      if (label === 'earlier' && !r.dueCount) throw new Error('fixture: no earlier period with IVA due');
      if (label === 'carried credit' && r.carryIn !== -4600) throw new Error(`fixture: ${r.carryIn} carried into this month, expected -4600`);
      if (label === 'carried credit' && !/Credit from earlier returns/.test(r.got.figures)) throw new Error(`${label}: the carried credit is not shown: "${r.got.figures}"`);
      if (r.got.label !== r.want.label) throw new Error(`${label}: tile label "${r.got.label}"`);
      if (r.got.value !== r.want.value) throw new Error(`${label}: tile shows ${r.got.value}, expected ${r.want.value}`);
      if (r.got.sub !== r.want.sub) throw new Error(`${label}: tile says "${r.got.sub}", expected "${r.want.sub}"`);
      if (/·/.test(r.subHtml) || (r.subHtml.match(/class="co-kpi-line"/g) || []).length !== (r.dateCount > 1 ? r.dateCount : 0)) throw new Error(`${label}: tile items are not one per line: "${r.subHtml}"`);
      for (const line of r.want.lines) if (!r.got.more.includes(line)) throw new Error(`${label}: missing "${line}" in "${r.got.more}"`);
      for (const line of r.creditLines) if (/pay by/.test(line)) throw new Error(`${label}: a credit says when to pay: "${line}"`);
      if (!/Payment due/.test(r.got.figures)) throw new Error(`${label}: no "Payment due": "${r.got.figures}"`);
      if (!r.got.aside.startsWith(r.want.aside)) throw new Error(`${label}: aside "${r.got.aside}", expected "${r.want.aside}"`);
      if (label === 'earlier') {
        await page.locator('#co-iva').screenshot({ path: path.join(SHOTS, 'company-iva-earlier.png') });
        await page.locator('#co-kpis').screenshot({ path: path.join(SHOTS, 'company-kpis-earlier.png') });
      }
    }
  });
});

// Profit by month and by quarter from the Moloni documents only; Shopify is its own cash breakdown.
check('company-profit-and-shopify', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const docs = coDocs();
  const B = require('../src/budget.js');
  const month = coDay(0).slice(0, 7);
  const sums = new Map();
  for (const d of docs) {
    if (d.status === 'void' || !d.date || d.source === 'shopify') continue;
    const m = d.date.slice(0, 7);
    const row = sums.get(m) || { revenue: 0, costs: 0 };
    if (d.kind === 'sale_invoice') row.revenue += d.net;
    if (d.kind === 'sale_credit_note') row.revenue -= d.net;
    if (d.kind === 'purchase_invoice') row.costs += d.net;
    if (d.kind === 'purchase_credit_note') row.costs -= d.net;
    sums.set(m, row);
  }
  const months = [0, -1, -2, -3, -4, -5].map((k) => B.shiftMonth(month, k));
  const quarterOf = (m) => `${m.slice(0, 4)}-Q${Math.floor((Number(m.slice(5, 7)) - 1) / 3) + 1}`;
  const qMonths = [];
  for (let k = 0; k < 9 + ((Number(month.slice(5, 7)) - 1) % 3) + 1; k++) qMonths.push(B.shiftMonth(month, -k));
  const quarters = new Map();
  for (const m of qMonths) {
    const q = quarters.get(quarterOf(m)) || { revenue: 0, costs: 0 };
    const v = sums.get(m) || { revenue: 0, costs: 0 };
    q.revenue += v.revenue;
    q.costs += v.costs;
    quarters.set(quarterOf(m), q);
  }
  const thisMonth = sums.get(month);
  if (!thisMonth || thisMonth.revenue !== 290000 || thisMonth.costs !== 20000) throw new Error(`fixture: this month ${JSON.stringify(thisMonth)}`);
  await withCompany(page, ctx, { docs }, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const table = () => page.evaluate(() => [...document.querySelectorAll('#co-profit-table tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent.trim())));
    const fmt = (rows) => page.evaluate((list) => list.map(([label, v]) => [label, ...[v.revenue, v.costs, v.revenue - v.costs].map((c) => Budget.formatMoney(c, 'EUR'))]), rows);
    await page.click('#co-profit [data-action="co-profit-by"][data-by="month"]');
    const wantMonths = await fmt(await page.evaluate((list) => list.map(([m, v]) => { const [y, mo] = m.split('-').map(Number); return [new Date(y, mo - 1, 1).toLocaleString(undefined, { month: 'short', year: 'numeric' }), v]; }),
      months.map((m) => [m, sums.get(m) || { revenue: 0, costs: 0 }])));
    const gotMonths = await table();
    if (JSON.stringify(gotMonths) !== JSON.stringify(wantMonths)) throw new Error(`months:\n got  ${JSON.stringify(gotMonths)}\n want ${JSON.stringify(wantMonths)}`);
    // Shopify is not revenue: this month would show 4,295.00 more if the payout counted.
    const withShopify = await coMoney(page, 290000 + 150000);
    if (gotMonths[0][1] === withShopify) throw new Error('a Shopify payout is counted as revenue');
    await page.click('#co-profit [data-action="co-profit-by"][data-by="quarter"]');
    await page.waitForFunction(() => /Quarter/.test(document.querySelector('#co-profit-table thead th').textContent), null, { timeout: 3000 });
    const wantQuarters = await fmt([...quarters].map(([q, v]) => [`Q${q.slice(-1)} ${q.slice(0, 4)}`, v]));
    const gotQuarters = await table();
    if (JSON.stringify(gotQuarters) !== JSON.stringify(wantQuarters)) throw new Error(`quarters:\n got  ${JSON.stringify(gotQuarters)}\n want ${JSON.stringify(wantQuarters)}`);
    // The Shopify figures come from Finance.profit on the same documents (sales is the gross,
    // net what was paid out to the bank), so only the labels and their order are fixed here.
    const cash = await page.evaluate(() => [...document.querySelectorAll('#co-shopify dl > div')].map((d) => [d.querySelector('dt').textContent.trim(), d.querySelector('dd').textContent.trim()]));
    const wantCash = await page.evaluate(([list, today]) => {
      const t = Finance.profit(list, { months: 6, today }).shopify.total;
      const eur = (c) => Budget.formatMoney(c, 'EUR');
      return [['Sales (before fees and refunds)', eur(t.sales)], ['Fees', eur(-Math.abs(t.fees))], ['Refunds', eur(-Math.abs(t.refunds))], ['Paid out to your bank', eur(t.net)]];
    }, [docs, coDay(0)]);
    if (JSON.stringify(cash) !== JSON.stringify(wantCash)) throw new Error(`Shopify cash ${JSON.stringify(cash)}, expected ${JSON.stringify(wantCash)}`);
    const heading = await coText(page, '#co-profit .co-sub');
    if (!/Shopify cash/.test(heading)) throw new Error(`Shopify heading "${heading}"`);
    await page.click('#co-profit [data-action="co-profit-by"][data-by="month"]');
  });
});

// Whatever the CRM sends is shown as text: party names, numbers, the last error, the health check.
check('company-crm-text-is-text', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const H = {
    party: '<img src="/x-co-1" onerror="window.__coXss=1">Bad <b>Lda</b>',
    number: '<script>window.__coXss=2</script>FT 9/1',
    lastError: '<img src="/x-co-3" onerror="window.__coXss=3">sync failed',
    healthError: '<svg onload="window.__coXss=4"></svg>health check failed',
    moloni: '<b id="co-xss-moloni">Moloni</b> is down',
  };
  const docs = [...coDocs(), { ...coDocs()[1], id: 'moloni:FT 9/1', number: H.number, party: { name: H.party, nif: '500000098', country: 'PT' }, url: 'https://crm.example.test/invoices/9' }];
  const crm = coStatus({ lastError: H.lastError, healthError: H.healthError, health: { ...coHealth(), moloni: { ok: false, last_sync: coAgo(60), error: H.moloni } } });
  await withCompany(page, ctx, { docs, crm }, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    await page.waitForTimeout(200);
    const company = await page.evaluate(() => ({ owed: document.getElementById('co-owed').textContent, alert: document.getElementById('co-alert').textContent }));
    for (const s of [H.party, H.number]) if (!company.owed.includes(s)) throw new Error(`"${s}" not shown as text in Owed to you`);
    if (!company.alert.includes(H.lastError)) throw new Error(`the last error is not shown as text: "${company.alert}"`);
    await coOpen(page, 'settings');
    await coCrmShown(page, /Connected/);
    const settings = await page.evaluate(() => ({ error: document.getElementById('crm-error').textContent, health: document.getElementById('crm-health').textContent }));
    if (!settings.error.includes(H.lastError)) throw new Error(`#crm-error: "${settings.error}"`);
    for (const s of [H.healthError, H.moloni]) if (!settings.health.includes(s)) throw new Error(`"${s}" not shown as text in #crm-health`);
    const injected = await page.evaluate(() => ({
      flag: window.__coXss || null,
      els: [...document.querySelectorAll('#app [onerror], #app [onload], #app script, #co-xss-moloni, #app img[src^="/x-co"]')].map((e) => e.outerHTML.slice(0, 60)),
    }));
    if (injected.flag || injected.els.length) throw new Error(`markup from the CRM was injected: ${JSON.stringify(injected)}`);
  });
});

// Disconnect keeps the downloaded documents unless the purge box is ticked.
check('crm-disconnect-keeps-or-purges', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  await withCompany(page, ctx, {}, async (st) => {
    const disconnect = async (purge) => {
      await coOpen(page, 'settings');
      await coCrmShown(page, /Connected/);
      await page.click('#crm-disconnect');
      await page.waitForSelector('#crm-dialog[open]', { timeout: 3000 });
      if (await page.isChecked('#crm-purge') !== false) throw new Error('the purge box starts ticked');
      if (purge) await page.check('#crm-purge');
      await page.click('#crm-dialog [data-action="crm-disconnect-confirm"]');
      await coCrmShown(page, /Not connected/);
      const want = purge ? '/api/crm?purge=1' : '/api/crm';
      if (!st.requests.some((q) => q.method === 'DELETE' && q.path === want)) throw new Error(`Disconnect did not send DELETE ${want}`);
    };
    const reconnect = async () => {
      await page.fill('#crm-url', CO_URL);
      await page.fill('#crm-token', 'fict-Tok3n-keep-4Lq');
      await page.click('#crm-save');
      await coCrmShown(page, /Connected/);
      await page.waitForFunction(() => document.getElementById('crm-sync').textContent === 'Sync now', null, { timeout: 5000 });
    };
    await disconnect(false);
    const kept = await coText(page, '#crm-status');
    if (!/15 documents from before are still stored here/.test(kept)) throw new Error(`after Disconnect: "${kept}"`);
    await reconnect();
    let asked = st.requests.length;
    await coOpen(page, 'company');
    await coState(page, 'ready');
    if (!st.requests.slice(asked).some((q) => q.path === '/api/finance')) throw new Error('no GET /api/finance after reconnecting');
    if (st.financeServed !== 15 || await page.locator('#co-owed tbody tr').count() !== 5) throw new Error(`documents not kept: ${st.financeServed} served`);
    await disconnect(true);
    await reconnect();
    asked = st.requests.length;
    await coOpen(page, 'company');
    await coState(page, 'empty');
    if (!st.requests.slice(asked).some((q) => q.path === '/api/finance') || st.financeServed !== 0) throw new Error(`documents not deleted: ${st.financeServed} served`);
  });
});

// Final review: an invoice or bill without a due date is due 30 days after its date
// (Finance sets dueAssumed and dueDate); the Due column says so instead of a date.
check('company-due-assumed', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const docs = coDocs();
  await withCompany(page, ctx, { docs }, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const r = await page.evaluate(([list, today]) => {
      const rows = Finance.owedToYou(list, today).rows;
      const shown = [...document.querySelectorAll('#co-owed tbody tr')].map((tr) => (tr.querySelector('.co-due') || {}).textContent.replace(/\s+/g, ' ').trim());
      return { assumed: rows.map((x, i) => [x.dueAssumed === true, x.due_date, shown[i]]) };
    }, [docs, coDay(0)]);
    const assumed = r.assumed.filter(([a]) => a);
    if (assumed.length !== 1) throw new Error(`fixture: ${assumed.length} rows with an assumed due date, expected 1 (is the finance fix merged?)`);
    for (const [a, due, text] of r.assumed) {
      if (a && text !== 'no due date (30 days assumed)') throw new Error(`a row with an assumed due date shows "${text}"`);
      if (!a && (/assumed/.test(text) || !due)) throw new Error(`a row with its own due date ${due} shows "${text}"`);
    }
  });
});

// Final review: the server reports documents it skipped (lastWarning): an amber warning in the
// Settings card and a small amber note on the Company page; neither is an error.
check('crm-last-warning', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width === 1000) return;
  const WARN = "Skipped 2 documents the CRM sent in a form Envelo can't read (first: moloni:FT 26/9: bad due date)";
  await withCompany(page, ctx, { crm: coStatus({ skipped: 2, lastWarning: WARN }) }, async (st) => {
    await coOpen(page, 'settings');
    await coCrmShown(page, /Connected/);
    const card = await page.evaluate((w) => {
      const li = [...document.querySelectorAll('#crm-health li')].find((l) => l.textContent.includes(w));
      const p = document.createElement('i'); p.style.color = 'var(--bad)'; document.body.appendChild(p); const bad = getComputedStyle(p).color; p.remove();
      return { found: !!li, cls: li ? li.className : '', red: li ? getComputedStyle(li).color === bad : false, visible: !!li && li.getClientRects().length > 0, err: !document.getElementById('crm-error').hidden };
    }, WARN);
    if (!card.found || !card.visible) throw new Error(`the warning is not shown in Settings: "${await coText(page, '#crm-card')}"`);
    if (card.cls !== 'warn' || card.red) throw new Error(`the warning is not an amber warning: ${JSON.stringify(card)}`);
    if (card.err) throw new Error('the warning is shown as a sync failure');
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const co = await page.evaluate(() => {
      const n = document.getElementById('co-crm-warn');
      return { shown: !!n && !n.hidden && n.getClientRects().length > 0, text: n ? n.textContent.replace(/\s+/g, ' ').trim() : '', border: n ? getComputedStyle(n).borderLeftColor : '' };
    });
    const amber = await tokenColour(page, '--amber');
    if (!co.shown || !/could not be read/.test(co.text) || !/Settings/.test(co.text)) throw new Error(`Company page note: ${JSON.stringify(co)}`);
    if (co.border !== amber) throw new Error(`the Company page note is not amber (${co.border}, amber is ${amber})`);
    // A clean sync clears it in both places.
    st.crm = coStatus();
    await st.reload();
    await coOpen(page, 'company');
    await coState(page, 'ready');
    if (await page.evaluate(() => { const n = document.getElementById('co-crm-warn'); return !!n && !n.hidden; })) throw new Error('the Company note stayed after a clean sync');
    await coOpen(page, 'settings');
    await coCrmShown(page, /Connected/);
    if ((await coText(page, '#crm-health')).includes('Skipped')) throw new Error('the Settings warning stayed after a clean sync');
  });
});

// Final review: changes kept on this device from an older revision (made offline) are sent only
// once the person has picked a version: not while the app opens, not when the tab is hidden and not
// when the connection comes back. "Take the latest" never sends them; "Keep mine" does.
check('conflict-dialog-blocks-save', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const KEY = 'envelo.pending.demo@example.com';
  const R1 = 7001;
  const R2 = 7002;
  const copies = await page.evaluate(async (today) => {
    const res = await (await fetch('/api/budget')).json();
    const copy = () => Budget.fromJSON(JSON.parse(JSON.stringify(res.budget)), { trusted: true });
    const theirs = copy();
    Budget.addEnvelope(theirs, { name: 'Other device', group: theirs.envelopes[0].group });
    Budget.ensureGroupColors(theirs);
    const mine = copy();
    // A new group (it needs a colour) and a scheduled payment due today: opening the app
    // changes this copy straight away, a change that would normally be saved at once.
    const env = Budget.addEnvelope(mine, { name: 'Offline edit', group: 'Offline group' });
    Budget.addRecurring(mine, { kind: 'spend', payee: 'Offline rent', amount: 1000, envelopeId: env.id, accountId: mine.accounts[0].id, freq: 'monthly', every: 1, next: today });
    return { theirs: JSON.parse(JSON.stringify(theirs)), mine: JSON.parse(JSON.stringify(mine)) };
  }, isoDay(0));
  const server = { budget: copies.theirs, revision: R2 };
  const puts = [];
  const handler = (route) => {
    const req = route.request();
    if (req.method() === 'GET') return coJson(route, { budget: server.budget, revision: server.revision, savedAt: new Date().toISOString() });
    const ifMatch = req.headers()['if-match'];
    const body = req.postDataJSON();
    puts.push({ ifMatch, names: body.envelopes.map((e) => e.name) });
    if (Number(ifMatch) !== server.revision) {
      return coJson(route, { error: 'Your budget was changed on another device.', budget: server.budget, savedAt: new Date().toISOString(), revision: server.revision }, 409);
    }
    server.budget = body;
    server.revision += 1;
    return coJson(route, { revision: server.revision, savedAt: new Date().toISOString() });
  };
  const open = () => page.evaluate(() => document.getElementById('conflict-dialog').open);
  const seed = async () => {
    server.budget = copies.theirs;
    server.revision = R2;
    puts.length = 0;
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify({ revision: R1, budget: copies.mine })]);
    await page.reload();
    await page.waitForFunction(() => document.getElementById('conflict-dialog').open, null, { timeout: 5000 });
    // The tab is hidden (the browser may close it), then shown again, and the connection comes back.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    await page.waitForTimeout(900);
    if (puts.length) throw new Error(`the copy on this device was sent before a version was picked (If-Match ${puts.map((p) => p.ifMatch).join(', ')})`);
    if (!await open()) throw new Error('the conflict dialog closed by itself');
  };
  await page.route('**/api/budget', handler);
  try {
    await seed();
    await page.click('#conflict-theirs');
    await page.waitForTimeout(800);
    const shown = await page.evaluate(() => [...document.querySelectorAll('#envelope-rows .env-link')].map((b) => b.textContent));
    if (!shown.includes('Other device') || shown.includes('Offline edit')) throw new Error(`"Take the latest" shows ${shown.includes('Offline edit') ? "this device's copy" : 'something else'}`);
    if (puts.some((p) => p.names.includes('Offline edit'))) throw new Error('"Take the latest" still sent this device\'s copy');
    if (await page.evaluate((k) => localStorage.getItem(k), KEY) !== null) throw new Error('"Take the latest" kept the copy on this device');

    await seed();
    await page.click('#conflict-mine');
    const t0 = Date.now();
    while (!puts.some((p) => p.ifMatch === String(R2) && p.names.includes('Offline edit')) && Date.now() - t0 < 4000) await page.waitForTimeout(100);
    if (!puts.some((p) => p.ifMatch === String(R2) && p.names.includes('Offline edit'))) throw new Error(`"Keep mine" did not send this device's copy over revision ${R2}: ${JSON.stringify(puts.map((p) => p.ifMatch))}`);
    if (await open()) throw new Error('the conflict dialog is still open after "Keep mine"');
  } finally {
    // Nothing from the fictional copies may reach the real server.
    const swallow = (route) => (route.request().method() === 'GET' ? route.continue() : coJson(route, { revision: 1, savedAt: new Date().toISOString() }));
    await page.route('**/api/budget', swallow);
    await page.unroute('**/api/budget', handler);
    await page.waitForTimeout(400);
    await page.evaluate((k) => {
      try { delete document.visibilityState; } catch { /* ignore */ }
      try { localStorage.removeItem(k); } catch { /* ignore */ }
      document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    }, KEY);
    await clearPendingCopies(page); // a copy kept during the version choice is in IndexedDB
    await page.reload();
    await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
    await page.waitForTimeout(400);
    await page.unroute('**/api/budget', swallow);
  }
});

// Final review: drawing never changes the budget. Group colours that are missing are filled in
// when a budget is loaded and saved the normal way, not while the budget is drawn.
check('render-never-writes', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const calls = await page.evaluate(async () => {
    const orig = Budget.ensureGroupColors;
    let n = 0;
    Budget.ensureGroupColors = function counted(...a) { n++; return orig.apply(this, a); };
    const wait = () => new Promise((r) => setTimeout(r, 60));
    try {
      for (const a of ['next-month', 'prev-month', 'prev-month', 'next-month']) { document.querySelector(`[data-action="${a}"]`).click(); await wait(); }
      for (const v of ['reports', 'budget', 'settings', 'budget']) {
        const el = [...document.querySelectorAll(`[data-view="${v}"]`)].find((e) => e.offsetParent !== null);
        if (el) { el.click(); await wait(); }
      }
    } finally {
      Budget.ensureGroupColors = orig;
    }
    return n;
  });
  if (calls) throw new Error(`drawing the budget called ensureGroupColors ${calls} times (drawing must not write)`);
  // A budget saved without colours (an older version) gets them once, through the normal save.
  const puts = [];
  const handler = async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      const res = await route.fetch();
      const j = await res.json();
      if (j.budget) delete j.budget.groupColors;
      return coJson(route, j);
    }
    puts.push(req.postDataJSON());
    return coJson(route, { revision: 999999, savedAt: new Date().toISOString() });
  };
  await page.route('**/api/budget', handler);
  try {
    await page.reload();
    await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    const t0 = Date.now();
    while (!puts.length && Date.now() - t0 < 3000) await page.waitForTimeout(100);
    if (!puts.length) throw new Error('missing group colours were not saved');
    const b = puts[puts.length - 1];
    const groups = [...new Set(b.envelopes.map((e) => e.group).filter(Boolean))];
    const missing = groups.filter((g) => !Number.isInteger((b.groupColors || {})[g]));
    if (missing.length) throw new Error(`saved without a colour for ${missing.join(', ')}`);
  } finally {
    const swallow = (route) => (route.request().method() === 'GET' ? route.continue() : coJson(route, { revision: 1, savedAt: new Date().toISOString() }));
    await page.route('**/api/budget', swallow);
    await page.unroute('**/api/budget', handler);
    await page.waitForTimeout(400);
    await page.evaluate(() => { try { localStorage.removeItem('envelo.pending.demo@example.com'); } catch { /* ignore */ } });
    await clearPendingCopies(page);
    await page.reload();
    await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
    await page.waitForTimeout(400);
    await page.unroute('**/api/budget', swallow);
  }
});

// Final review: the browser bar matches the page: Studio light #fbfaf7, Studio dark #121314,
// Classic keeps coral. The manifest has Studio light's, the default style.
check('theme-color', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440) return;
  const meta = () => page.evaluate(() => { const m = document.querySelectorAll('meta[name="theme-color"]'); return m.length === 1 ? m[0].content.toLowerCase() : `${m.length} theme-color metas`; });
  const want = (style, dark) => (style === 'classic' ? '#ff5a3c' : dark ? '#121314' : '#fbfaf7');
  const now = await meta();
  if (now !== want(ctx.style, ctx.theme === 'dark')) throw new Error(`theme-color is ${now} for ${ctx.style}/${ctx.theme}`);
  if (ctx.style !== 'studio' || ctx.theme !== 'light') return;
  const manifest = await page.evaluate(async () => (await (await fetch(document.querySelector('link[rel="manifest"]').href)).json()).theme_color);
  if (String(manifest).toLowerCase() !== '#fbfaf7') throw new Error(`the manifest's theme_color is ${manifest}`);
  // Settings changes, and "Match device" following the system, update it at once.
  const set = (sel, v) => page.evaluate(([s, val]) => { const el = document.querySelector(s); el.value = val; el.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, v]);
  const expect = async (label, c) => { await page.waitForTimeout(60); const m = await meta(); if (m !== c) throw new Error(`${label}: theme-color is ${m}, expected ${c}`); };
  try {
    await set('#theme', 'dark');
    await expect('Studio, dark', '#121314');
    await set('#style', 'classic');
    await expect('Classic, dark', '#ff5a3c');
    await set('#style', 'studio');
    await set('#theme', 'auto');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect('Studio, match device (dark)', '#121314');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect('Studio, match device (light)', '#fbfaf7');
  } finally {
    await page.emulateMedia({ colorScheme: 'light' });
    await set('#style', ctx.style);
    await set('#theme', ctx.theme);
  }
});

// Final review: every bundled font family ships with its licence; Inter's has its own copyright line.
check('font-licences', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const dir = path.join(ROOT, 'src', 'fonts');
  const files = fs.readdirSync(dir);
  const body = fs.readFileSync(path.join(dir, 'OFL-space-grotesk.txt'), 'utf8').split('\n').slice(1).join('\n');
  const inter = path.join(dir, 'inter-OFL.txt');
  if (!fs.existsSync(inter)) throw new Error('src/fonts/inter-OFL.txt is missing (Inter is bundled under the SIL OFL)');
  const lines = fs.readFileSync(inter, 'utf8').split('\n');
  if (lines[0] !== 'Copyright (c) 2016 The Inter Project Authors (https://github.com/rsms/inter)') throw new Error(`inter-OFL.txt starts "${lines[0]}"`);
  if (lines.slice(1).join('\n') !== body) throw new Error('inter-OFL.txt: the licence text is not the same as the other OFL files');
  const licences = files.filter((f) => f.endsWith('.txt')).join(' ');
  for (const fam of new Set(files.filter((f) => f.endsWith('.woff2')).map((f) => f.split('-latin-')[0]))) {
    if (!licences.includes(fam)) throw new Error(`no licence file for the bundled font ${fam}`);
  }
});

// no-page-errors is handled per page (errors are collected as they happen).

// ---- Task 8: plans ----
const plansView = (ctx) => (ctx.view === 'goals' || ctx.view === 'loans');

check('plans-no-offset-shadows', async (page, ctx) => {
  if (ctx.style !== 'studio' || !plansView(ctx)) return;
  const bad = await page.evaluate((view) => {
    const root = document.getElementById(`view-${view}`);
    const out = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      for (const part of getComputedStyle(el).boxShadow.split(/,(?![^(]*\))/)) {
        const nums = part.replace(/rgba?\([^)]*\)/g, '').match(/-?[\d.]+px/g) || [];
        if (nums.length >= 3 && parseFloat(nums[0]) !== 0 && parseFloat(nums[2]) === 0) out.push(`${el.tagName}.${typeof el.className === 'string' ? el.className : ''}: ${part.trim()}`);
      }
    }
    return out.slice(0, 5);
  }, ctx.view);
  if (bad.length) throw new Error(`offset shadows: ${bad.join(' | ')}`);
});

check('plans-dark-contrast', async (page, ctx) => {
  if (ctx.style !== 'studio' || ctx.theme !== 'dark' || !plansView(ctx)) return;
  const bad = await page.evaluate((view) => {
    const parse = (c) => { const m = c.match(/[\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
    const lum = ({ r, g, b }) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const bgOf = (el) => {
      for (let e = el; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c.a > 0.95) return c;
      }
      return { r: 18, g: 19, b: 20, a: 1 };
    };
    const root = document.getElementById(`view-${view}`);
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue.trim()) continue;
      const el = n.parentElement;
      if (!el.getClientRects().length || el.closest('[hidden]')) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden') continue;
      const fg = parse(el.closest('svg') ? cs.fill : cs.color);
      const size = parseFloat(cs.fontSize);
      const bold = parseInt(cs.fontWeight, 10) >= 700;
      const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
      const r = ratio(fg, bgOf(el));
      if (r < need) out.push(`"${n.nodeValue.trim().slice(0, 24)}" ${r.toFixed(2)} < ${need} (${el.tagName}.${typeof el.className === 'string' ? el.className : ''})`);
    }
    return out.slice(0, 6);
  }, ctx.view);
  if (bad.length) throw new Error(`low contrast: ${bad.join(' | ')}`);
});

// Both styles (final review C-F1: Classic's calculator tiles clipped their amounts too).
check('plans-no-overflow', async (page, ctx) => {
  if (!plansView(ctx)) return;
  const bad = await page.evaluate((view) => {
    const out = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > window.innerWidth) out.push(`page scrolls ${doc.scrollWidth} > ${window.innerWidth}`);
    const root = document.getElementById(`view-${view}`);
    for (const el of root.querySelectorAll('*')) {
      if (el.closest('.table-wrap, svg, .chart') || !el.getClientRects().length) continue;
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && getComputedStyle(el).display !== 'inline') {
        const ox = getComputedStyle(el).overflowX;
        if (ox === 'visible' || ox === 'hidden') out.push(`${el.tagName}.${typeof el.className === 'string' ? el.className : ''}: ${el.scrollWidth} > ${el.clientWidth}`);
      }
    }
    return out.slice(0, 6);
  }, ctx.view);
  if (bad.length) throw new Error(bad.join(' | '));
});

check('plans-dialogs-studio', async (page, ctx) => {
  if (ctx.style !== 'studio' || ctx.view !== 'goals') return;
  const bad = await page.evaluate(() => {
    const out = [];
    const offset = (v) => { const sh = v.replace(/rgba?\([^)]*\)/g, '').match(/-?[\d.]+px/g) || []; return sh.length >= 3 && parseFloat(sh[0]) !== 0 && parseFloat(sh[2]) === 0; };
    for (const id of ['goal-dialog', 'loan-dialog']) {
      const d = document.getElementById(id);
      d.showModal();
      const cs = getComputedStyle(d);
      if (offset(cs.boxShadow)) out.push(`#${id} offset shadow ${cs.boxShadow}`);
      if (parseFloat(cs.borderTopLeftRadius) < 8) out.push(`#${id} radius ${cs.borderTopLeftRadius}`);
      for (const b of d.querySelectorAll('.btn')) if (offset(getComputedStyle(b).boxShadow)) out.push(`#${id} .btn offset shadow`);
      if (d.scrollWidth > d.clientWidth + 1) out.push(`#${id} overflows`);
      d.close();
    }
    return out;
  });
  if (bad.length) throw new Error(bad.join(' | '));
});

check('plans-progress-thin', async (page, ctx) => {
  if (ctx.style !== 'studio' || !plansView(ctx)) return;
  const r = await page.evaluate((view) => [...document.querySelectorAll(`#view-${view} .goal-bar, #view-${view} .loan-progress .tbar`)]
    .map((b) => b.getBoundingClientRect().height), ctx.view);
  for (const h of r) if (h > 8) throw new Error(`progress bar ${h}px tall, expected thin (<= 8px)`);
});

check('plans-stamps-quiet', async (page, ctx) => {
  if (ctx.style !== 'studio' || ctx.view !== 'loans') return;
  const r = await page.evaluate(() => {
    const host = document.getElementById('view-loans');
    const el = document.createElement('span'); el.className = 'stamp shared'; el.textContent = 'x';
    host.appendChild(el);
    const cs = getComputedStyle(el);
    const out = { transform: cs.transform, radius: parseFloat(cs.borderTopLeftRadius) };
    el.remove();
    return out;
  });
  if (r.transform !== 'none') throw new Error(`stamp is transformed: ${r.transform}`);
  if (r.radius < 8) throw new Error(`stamp is not a pill (radius ${r.radius})`);
});

// ---- Task 9: classic ----
check('classic-has-character', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'classic') return;
  const r = await page.evaluate(() => {
    const tok = (v) => { const p = document.createElement('i'); p.style.color = `var(${v})`; document.body.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; };
    const rta = document.querySelector('#kpis .kpi.rta');
    const side = document.getElementById('sidebar');
    return { shadow: getComputedStyle(rta).boxShadow, sideBg: getComputedStyle(side).backgroundColor, coral: tok('--coral') };
  });
  const m = r.shadow.match(/rgba?\([^)]*\)\s+(-?[\d.]+)px\s+(-?[\d.]+)px/);
  if (!m || Number(m[1]) === 0) throw new Error(`Ready to Assign box-shadow has no x-offset: ${r.shadow}`);
  if (ctx.width >= 900 && r.sideBg !== r.coral) throw new Error(`#sidebar background ${r.sideBg}, expected coral ${r.coral}`);
});

check('classic-dark-contrast', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'classic' || ctx.theme !== 'dark') return;
  const bad = await page.evaluate(() => {
    const parse = (c) => { const m = c.match(/[\d.]+/g).map(Number); return { rgb: m.slice(0, 3), a: m.length > 3 ? m[3] : 1 }; };
    const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const over = (top, under) => top.rgb.map((v, i) => v * top.a + under[i] * (1 - top.a));
    const bgOf = (el) => {
      const stack = [];
      for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) { stack.push(c); if (c.a >= 1) break; } }
      let base = [18, 18, 18];
      for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base);
      return base;
    };
    const out = [];
    const seen = new Set();
    for (const root of document.querySelectorAll('#sidebar, #kpis, #inspector, .env-row')) {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) {
        if (!n.textContent.trim()) continue;
        const el = n.parentElement;
        if (seen.has(el) || !el.getClientRects().length) continue;
        seen.add(el);
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
        if (el.closest('[hidden], [aria-hidden="true"], .sr-only')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) continue;
        const bg = bgOf(el);
        const r = ratio(over(parse(cs.color), bg), bg);
        const need = parseFloat(cs.fontSize) >= 18 ? 3 : 4.5;
        if (r < need) out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} "${n.textContent.trim().slice(0, 20)}" ${r.toFixed(2)}<${need}`);
      }
    }
    return out;
  });
  if (bad.length) throw new Error(`${bad.length} low-contrast: ${bad.slice(0, 8).join('; ')}`);
});

// ---- 0.4.1 CSS-BASE ----
const setSize = async (page, w, h = 900) => { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(150); };

// I27: an amount never breaks inside the number ("€10,890." / "00", "-" / "€1,178.50").
check('money-no-midword-wrap', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440 || ctx.theme !== 'light') return;
  try {
    for (const w of [320, 375, 1024, 1200, 1280, 1399]) {
      await setSize(page, w);
      const bad = await page.evaluate(() => {
        const lines = (el) => { const rg = document.createRange(); rg.selectNodeContents(el); return new Set([...rg.getClientRects()].map((x) => Math.round(x.top))).size; };
        const money = [...document.querySelectorAll('#kpis .amount, #envelope-rows .gh .tot, #envelope-rows .c.spent, #envelope-rows .chip')]
          .filter((e) => e.getClientRects().length && /\d/.test(e.textContent));
        return money.filter((e) => lines(e) > 1).map((e) => `${e.className.split(' ')[0]} "${e.textContent.trim()}"`);
      });
      if (bad.length) throw new Error(`${w}px: ${bad.length} amounts wrap: ${bad.slice(0, 4).join('; ')}`);
      // The same rule holds for a larger number.
      const big = await page.evaluate(() => {
        const lines = (el) => { const rg = document.createRange(); rg.selectNodeContents(el); return new Set([...rg.getClientRects()].map((x) => Math.round(x.top))).size; };
        const out = [];
        for (const e of document.querySelectorAll('#kpis .amount, #envelope-rows .c.spent')) {
          if (!e.getClientRects().length) continue;
          const old = e.textContent;
          e.textContent = e.matches('.amount') ? '€108,900.00' : '-€75,000.00';
          if (lines(e) > 1) out.push(e.textContent);
          e.textContent = old;
        }
        return out;
      });
      if (big.length) throw new Error(`${w}px: larger amounts wrap: ${big.slice(0, 3).join('; ')}`);
    }
  } finally { await setSize(page, ctx.width); }
});

// Final review C-F1: the Reports and Loans calculator tiles keep every digit of a large amount on
// one line inside the tile on phones, in both styles. The app draws the figures itself (Reports
// with fictional 7-digit totals, the calculator with a €2,000,000 loan), so --len is its own.
check('kpi-tiles-fit-phones', async (page, ctx) => {
  if ((ctx.view !== 'reports' && ctx.view !== 'loans') || ctx.width !== 390 || ctx.theme !== 'light') return;
  const id = ctx.view === 'reports' ? 'report-kpis' : 'calc-kpis';
  const draw = async (large) => {
    if (ctx.view === 'loans') {
      await page.fill('#calc-form input[name="amount"]', large ? '2000000' : '200000');
      await page.waitForTimeout(400);
      return;
    }
    await page.evaluate((on) => {
      if (on) {
        window.__realReport = Budget.report;
        window.__realWorth = Budget.netWorthSeries;
        Budget.report = function (...a) { const r = window.__realReport.apply(this, a); return { ...r, income: r.income.map(() => 98765432), spending: r.spending.map(() => 123456789) }; };
        Budget.netWorthSeries = function (...a) { return window.__realWorth.apply(this, a).map((p) => ({ ...p, total: 123456789, onBudget: 23456789, offBudget: 100000000 })); };
      } else if (window.__realReport) {
        Budget.report = window.__realReport;
        Budget.netWorthSeries = window.__realWorth;
      }
      document.getElementById('report-months').dispatchEvent(new Event('change', { bubbles: true }));
    }, large);
  };
  const bad = [];
  try {
    await draw(true);
    for (const w of [320, 360, 390]) {
      await setSize(page, w);
      const tiles = await page.evaluate((i) => [...document.querySelectorAll(`#${i} .kpi`)].map((k) => {
        const v = k.querySelector('.kpi-value');
        const cs = getComputedStyle(k);
        const b = k.getBoundingClientRect();
        const inner = { l: b.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth), r: b.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth) };
        const rg = document.createRange();
        rg.selectNodeContents(v);
        const rs = [...rg.getClientRects()];
        return { text: v.textContent, lines: new Set(rs.map((x) => Math.round(x.top))).size, spill: Math.max(...rs.map((x) => x.right)) - inner.r,
          under: inner.l - Math.min(...rs.map((x) => x.left)), sw: v.scrollWidth, cw: v.clientWidth, fs: getComputedStyle(v).fontSize, len: v.style.getPropertyValue('--len') };
      }), id);
      if (!tiles.some((t) => /\d,\d{3},\d{3}/.test(t.text))) bad.push(`${w}px: fixture: no 7-digit amount in #${id} (${tiles.map((t) => t.text).join(', ')})`);
      for (const t of tiles) {
        if (t.lines > 1 || t.spill > 0.5 || t.under > 0.5 || t.sw > t.cw + 1) bad.push(`${w}px "${t.text}" at ${t.fs}: ${t.lines} line(s), ${t.spill.toFixed(1)}px past the tile`);
        if (String(t.len).trim() !== String(t.text.length)) bad.push(`${w}px "${t.text}": --len is "${t.len}"`);
      }
    }
  } finally {
    await setSize(page, ctx.width);
    await draw(false);
  }
  if (bad.length) throw new Error(bad.slice(0, 5).join('; '));
});

// I28: the toast and the update bar clear the bottom tabs, and are full width on phones.
check('toast-clear-of-tabs', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440 || ctx.theme !== 'light') return;
  try {
    for (const w of [390, 600, 768, 880]) {
      await setSize(page, w, 800);
      const r = await page.evaluate(() => {
        let t = document.getElementById('toast');
        if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.append(t); }
        t.innerHTML = '<span>Rent: €750.00 → €12.00</span><button type="button">Undo</button>';
        t.classList.add('show');
        const bar = document.createElement('div'); bar.className = 'update-bar'; bar.innerHTML = '<span>Envelo 0.4.1 is ready. This page is still running 0.4.0.</span><button type="button" class="btn sm">Reload</button>';
        document.body.append(bar);
        return new Promise((res) => setTimeout(() => {
          const box = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width }; };
          const out = { toast: box(t), bar: box(bar), nav: box(document.querySelector('.bottom-nav')), iw: innerWidth };
          t.classList.remove('show'); bar.remove();
          res(out);
        }, 400));
      });
      if (r.toast.bottom > r.nav.top - 2) throw new Error(`${w}px: toast bottom ${Math.round(r.toast.bottom)} reaches the tabs at ${Math.round(r.nav.top)}`);
      if (w <= 700) {
        for (const k of ['toast', 'bar']) {
          if (r[k].w < r.iw - 40) throw new Error(`${w}px: ${k} is ${Math.round(r[k].w)}px wide, expected about ${r.iw - 32}`);
          if (r[k].left < 0 || r[k].right > r.iw) throw new Error(`${w}px: ${k} leaves the screen`);
        }
      }
    }
  } finally { await setSize(page, ctx.width); }
});

// I26: iPhone safe areas (CDP inset override): nothing sits under the status bar or the notch.
check('safe-area-insets', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440 || ctx.theme !== 'light') return;
  const cdp = await page.context().newCDPSession(page);
  const goView = (v) => page.evaluate((view) => { const els = [...document.querySelectorAll(`[data-view="${view}"]`)]; (els.find((e) => e.offsetParent) || els[0]).click(); }, v);
  try {
    // Portrait: top 59, bottom 34.
    await setSize(page, 390, 844);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
    for (const v of ['settings', 'loans', 'budget']) {
      await goView(v);
      await page.waitForTimeout(300);
      await page.evaluate(() => scrollTo(0, 0));
      const top = await page.evaluate(() => {
        const sec = [...document.querySelectorAll('main.layout, section.layout')].find((e) => !e.hidden);
        const head = document.getElementById('page-head');
        const els = [...(head && !head.hidden ? head.querySelectorAll('h1, button') : []), ...sec.querySelectorAll('h1, h2, h3, button, input, select, .card, .kpi')]
          .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; });
        return Math.min(...els.map((e) => e.getBoundingClientRect().top));
      });
      if (top < 59) throw new Error(`${v}: first element at y=${Math.round(top)}, under the 59px status bar`);
    }
    await page.evaluate(() => document.querySelector('.bottom-nav [data-action="new-tx"]').click());
    await page.waitForTimeout(500);
    const head = await page.evaluate(() => { const d = document.querySelector('dialog[open]'); const b = d.querySelector('.drawer-head h2, h2').getBoundingClientRect(); const c = d.querySelector('.drawer-head button, .drawer-head .icon').getBoundingClientRect(); return { h: b.top, c: c.top }; });
    if (head.h < 59 || head.c < 59) throw new Error(`drawer title y=${Math.round(head.h)}, close y=${Math.round(head.c)}, under the status bar`);
    await page.keyboard.press('Escape');
    // Landscape: left and right 59.
    await setSize(page, 844, 390);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 21, left: 59, right: 59 } });
    for (const v of ['budget', 'settings']) {
      await goView(v);
      await page.waitForTimeout(300);
      const edge = await page.evaluate(() => {
        const nav = [...document.querySelectorAll('.bottom-nav button')].map((b) => b.getBoundingClientRect());
        const sec = [...document.querySelectorAll('main.layout, section.layout')].find((e) => !e.hidden);
        const inner = [...sec.querySelectorAll('.card, .group, h1, h2, .env, .env-row')].filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.getBoundingClientRect());
        const head = document.querySelector('#page-head:not([hidden]) h1');
        return { navL: Math.min(...nav.map((r) => r.left)), navR: Math.max(...nav.map((r) => r.right)), l: Math.min(...inner.map((r) => r.left), head ? head.getBoundingClientRect().left : 999), r: Math.max(...inner.map((r) => r.right)), iw: innerWidth };
      });
      if (edge.navL < 59 || edge.navR > edge.iw - 59) throw new Error(`${v}: tab buttons span ${Math.round(edge.navL)}-${Math.round(edge.navR)}, inside the notch`);
      if (edge.l < 59 || edge.r > edge.iw - 59) throw new Error(`${v}: content spans ${Math.round(edge.l)}-${Math.round(edge.r)}, inside the notch`);
    }
  } finally {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0 } }).catch(() => {});
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await setSize(page, ctx.width);
    await goView('budget');
  }
});

// I31: Tab never leaves the focused control under the fixed bottom tabs.
check('focus-not-under-tabbar', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440 || ctx.theme !== 'light') return;
  const goView = (v) => page.evaluate((view) => { const els = [...document.querySelectorAll(`[data-view="${view}"]`)]; (els.find((e) => e.offsetParent) || els[0]).click(); }, v);
  try {
    await setSize(page, 390, 700);
    for (const v of ['search', 'settings', 'budget']) {
      await goView(v);
      await page.waitForTimeout(300);
      await page.evaluate(() => { scrollTo(0, 0); document.activeElement && document.activeElement.blur(); });
      for (let i = 0; i < 70; i++) {
        await page.keyboard.press('Tab');
        const r = await page.evaluate(() => {
          const a = document.activeElement; const nav = document.querySelector('.bottom-nav');
          if (!a || a === document.body || nav.contains(a) || a.closest('dialog')) return null;
          const b = a.getBoundingClientRect(); const n = nav.getBoundingClientRect();
          return b.width && b.height && b.bottom > n.top + 1 && b.top < n.bottom ? `${a.tagName.toLowerCase()} "${(a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 24)}" y ${Math.round(b.top)}-${Math.round(b.bottom)} vs tabs at ${Math.round(n.top)}` : null;
        });
        if (r) throw new Error(`${v}: focused control sits under the tab bar: ${r}`);
      }
    }
  } finally { await setSize(page, ctx.width); await goView('budget'); }
});

// I25: every view prints (not a blank sheet), with the app chrome hidden.
// F2: and under its own heading. The Budget's month title prints only on the Budget; the other
// views print their own heading without the toolbar's buttons and fields, and Reports says which
// months it covers. A register's "Show more" button and the confetti never print (the line saying how
// many rows are shown does: 0.4.2 APPFLOWS).
check('print-any-view', async (page, ctx) => {
  if (ctx.width !== 1440 || ctx.theme !== 'light') return;
  await page.emulateMedia({ media: 'print' });
  try {
    const r = await page.evaluate((view) => {
      const sec = document.getElementById(`view-${view}`);
      const cs = getComputedStyle(sec);
      const chrome = ['#sidebar', '.bottom-nav', '#page-head'].map((s) => [s, getComputedStyle(document.querySelector(s)).display]);
      const shown = (el) => !!el && el.getClientRects().length > 0;
      const head = sec.querySelector('.page-h');
      const tools = [...sec.querySelectorAll('.toolbar :is(button, label, select, input)')].filter(shown)
        .map((e) => `${e.tagName.toLowerCase()} "${(e.textContent || e.value || '').trim().slice(0, 20)}"`);
      const range = document.getElementById('report-range');
      // The app's own markup for these two (register rows and app.js celebrate()).
      const tb = document.createElement('tbody');
      tb.innerHTML = '<tr class="register-more"><td colspan="6" class="empty"><button type="button" class="btn sm">Show 200 more</button><span class="hint">Showing the newest 200 of 260</span></td></tr>';
      const table = document.createElement('table'); table.appendChild(tb); sec.appendChild(table);
      const confetti = document.createElement('div'); confetti.className = 'confetti'; confetti.innerHTML = '<i></i>'; document.body.appendChild(confetti);
      const stray = [['tr.register-more button', shown(tb.querySelector('button'))], ['.confetti', shown(confetti.firstElementChild)]].filter(([, s]) => s).map(([n]) => n);
      table.remove(); confetti.remove();
      return {
        display: cs.display, h: sec.getBoundingClientRect().height, chrome,
        title: shown(document.querySelector('.print-title')),
        head: head && { shown: shown(head), text: head.textContent.trim() },
        tools, range: { shown: shown(range), text: range ? range.textContent.trim() : '(none)' }, stray,
      };
    }, ctx.view);
    if (r.display === 'none' || r.h < 50) throw new Error(`#view-${ctx.view} prints blank (display ${r.display}, height ${Math.round(r.h)})`);
    for (const [s, d] of r.chrome) if (d !== 'none') throw new Error(`${s} is display:${d} in print`);
    if (r.title !== (ctx.view === 'budget')) throw new Error(`the Budget's print title is ${r.title ? 'printed' : 'missing'} on ${ctx.view}`);
    if (ctx.view !== 'budget' && r.head && !r.head.shown) throw new Error(`${ctx.view} prints without its heading "${r.head.text}"`);
    if (r.tools.length) throw new Error(`${ctx.view} prints its toolbar controls: ${r.tools.join(', ')}`);
    if (ctx.view === 'reports' && !(r.range.shown && /^Last \d+ months: \S+ \d{4} – \S+ \d{4}$/.test(r.range.text))) {
      throw new Error(`printed Reports does not say which months it covers (${r.range.shown ? 'shown' : 'hidden'}: "${r.range.text}")`);
    }
    if (ctx.view !== 'reports' && r.range.shown) throw new Error(`the Reports range prints on ${ctx.view}`);
    if (r.stray.length) throw new Error(`printed: ${r.stray.join(', ')}`);
  } finally { await page.emulateMedia({ media: 'screen' }); }
  // On screen the range line stays hidden (the month picker says it).
  if (ctx.view === 'reports' && await page.evaluate(() => !!document.getElementById('report-range')?.getClientRects().length)) {
    throw new Error('the printed range line shows on screen');
  }
});

// I29: Classic's keyboard ring reads on cream, yellow and dark surfaces (at least 3:1 for one of its two colours).
check('classic-focus-ring', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'classic' || ctx.width !== 1440) return;
  const bad = await page.evaluate(() => {
    const parse = (c) => { const m = c.match(/[\d.]+/g).map(Number); return { rgb: m.slice(0, 3), a: m.length > 3 ? m[3] : 1 }; };
    const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const bgOf = (el) => { for (let e = el.parentElement; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a >= 1) return c.rgb; } return [255, 255, 255]; };
    const out = [];
    const targets = [...document.querySelectorAll('.btn, .link, .icon-text, .env-link, #side-accounts button, .recap-banner button, select, input.amt')].filter((e) => e.getClientRects().length);
    const banner = document.querySelector('.recap-banner');
    const extra = banner ? [...banner.querySelectorAll('button, a')].slice(0, 3) : [];
    for (const el of targets.slice(0, 40).concat(extra)) {
      el.focus({ focusVisible: true });
      const cs = getComputedStyle(el);
      const bg = bgOf(el);
      const cols = [];
      if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) cols.push(parse(cs.outlineColor).rgb);
      for (const m of cs.boxShadow.matchAll(/(rgba?\([^)]*\))\s+0px\s+0px\s+0px\s+([\d.]+)px/g)) cols.push(parse(m[1]).rgb);
      const best = Math.max(0, ...cols.map((c) => ratio(c, bg)));
      if (best < 3) out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0] || ''} "${(el.textContent || '').trim().slice(0, 14)}" ${best.toFixed(2)}`);
      el.blur();
    }
    return out;
  });
  if (bad.length) throw new Error(`${bad.length} focus rings under 3:1: ${bad.slice(0, 5).join('; ')}`);
});

// ---- 0.4.1 accounts: two-step sign-in, Shared, invite links ----
// These use accounts of their own (fictional), each in a browser context of its own. Every
// sign-up counts against the address's limit (30 per 15 minutes), so each account is
// registered once per run and signed in again after that.
const ACCT_PASS = 'fictional-password-1';
const acctCall = async (base, cookie, method, url, body) => {
  const res = await fetch(base + url, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const set = res.headers.get('set-cookie');
  return { status: res.status, body: text ? JSON.parse(text) : null, cookie: set ? set.split(';')[0] : null };
};
const acctBudget = () => ({
  version: 1, currency: 'EUR',
  accounts: [{ id: 'a1', name: 'Joint', offBudget: false }],
  envelopes: [{ id: 'e1', name: 'Groceries', group: 'Daily', target: null }],
  transactions: [{ id: 't1', date: `${new Date().toISOString().slice(0, 7)}-01`, payee: 'Salary', note: '', amount: 300000, envelopeId: null, accountId: 'a1' }],
  assignments: { [new Date().toISOString().slice(0, 7)]: { e1: 40000 } },
});
const acctMade = new Set();
// The session cookie of `email`: registered (with a small budget) the first time.
const acctSession = async (base, email) => {
  if (!acctMade.has(email)) {
    const r = await acctCall(base, null, 'POST', '/api/register', { email, password: ACCT_PASS });
    if (r.status !== 201) throw new Error(`register ${email}: ${r.status} ${JSON.stringify(r.body)}`);
    acctMade.add(email);
    const put = await acctCall(base, r.cookie, 'PUT', '/api/budget', acctBudget());
    if (put.status !== 200) throw new Error(`budget of ${email}: ${put.status}`);
    return r.cookie;
  }
  const r = await acctCall(base, null, 'POST', '/api/login', { email, password: ACCT_PASS });
  if (r.status !== 200) throw new Error(`sign in ${email}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.cookie;
};
// A page in a context of its own, signed in with `cookie` (or not), recording page errors.
const acctPage = async (page, ctx, cookie, url = '/') => {
  const base = new URL(page.url()).origin;
  const context = await page.context().browser().newContext({ viewport: { width: ctx.width, height: 900 } });
  await context.addInitScript(([s, t]) => { try { localStorage.setItem('envelo.style', s); localStorage.setItem('envelo.theme', t); } catch { /* ignore */ } }, [ctx.style, ctx.theme]);
  if (cookie) await context.addCookies([{ name: cookie.slice(0, cookie.indexOf('=')), value: cookie.slice(cookie.indexOf('=') + 1), url: base }]);
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(base + url);
  return { p, context, errors, base };
};
const acctView = async (p, view) => {
  await p.evaluate((v) => { const els = [...document.querySelectorAll(`[data-view="${v}"]`)]; (els.find((e) => e.offsetParent !== null) || els[0]).click(); }, view);
  await p.waitForFunction((v) => !document.getElementById(`view-${v}`).hidden, view, { timeout: 3000 });
};

// Two-step sign-in: "New recovery codes" and "Turn off" both ask for the password and then
// work; a double click on "Turn on" sends one request and throws no page error.
check('2fa-turn-off-and-new-codes', async (page, ctx) => {
  if (ctx.view !== 'settings') return;
  const totp = require('../server/totp.js');
  const base = new URL(page.url()).origin;
  const email = 'twofa-ui@example.com';
  const cookie = await acctSession(base, email);
  const setup = await acctCall(base, cookie, 'POST', '/api/2fa/setup', { password: ACCT_PASS });
  const on = await acctCall(base, cookie, 'POST', '/api/2fa/enable', { code: totp.codeAt(setup.body.secret, Math.floor(Date.now() / 30000)) });
  if (on.status !== 200) throw new Error(`turning it on for the check: ${on.status}`);
  const a = await acctPage(page, ctx, cookie);
  try {
    await a.p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await acctView(a.p, 'settings');
    const askPassword = async (button) => {
      await a.p.click('#twofa-btn');
      await a.p.click(button);
      await a.p.waitForSelector('#ask-pass-form input[name=password]', { state: 'visible', timeout: 3000 });
      await a.p.fill('#ask-pass-form input[name=password]', ACCT_PASS);
      await a.p.click('#ask-pass-form button[type=submit]');
    };
    // New recovery codes: shown, and different from the ones given when it was turned on.
    await askPassword('#tf-new');
    await a.p.waitForFunction(() => document.getElementById('twofa-dialog').open && document.querySelectorAll('#twofa-body .codes span').length === 10, null, { timeout: 4000 })
      .catch(() => { throw new Error('"New recovery codes" showed no codes'); });
    const codes = await a.p.$$eval('#twofa-body .codes span', (s) => s.map((x) => x.textContent));
    if (codes.some((c) => on.body.recoveryCodes.includes(c))) throw new Error('the "new" recovery codes are the old ones');
    await a.p.click('#twofa-body [data-action="close-dialog"]');
    // Turn off.
    await askPassword('#tf-off');
    await a.p.waitForFunction(() => /^Off\./.test(document.getElementById('twofa-status').textContent), null, { timeout: 4000 })
      .catch(() => { throw new Error('"Turn off" did not turn two-step sign-in off'); });
    const me = await acctCall(base, cookie, 'GET', '/api/me');
    if (me.body.user.twofa) throw new Error('the server still has two-step sign-in on');
    if (await a.p.evaluate(() => [...document.querySelectorAll('dialog')].some((d) => d.open))) throw new Error('a dialog is still open after turning it off');
    // Turn it on again in the page, with a double click on "Turn on".
    let enables = 0;
    a.p.on('request', (r) => { if (r.url().endsWith('/api/2fa/enable')) enables++; });
    await a.p.click('#twofa-btn');
    await a.p.waitForSelector('#ask-pass-form input[name=password]', { state: 'visible', timeout: 3000 });
    await a.p.fill('#ask-pass-form input[name=password]', ACCT_PASS);
    await a.p.click('#ask-pass-form button[type=submit]');
    await a.p.waitForSelector('#tf-form input[name=code]', { state: 'visible', timeout: 4000 });
    const secret = (await a.p.textContent('#twofa-body .secret')).replace(/\s/g, '');
    await a.p.fill('#tf-form input[name=code]', totp.codeAt(secret, Math.floor(Date.now() / 30000)));
    await a.p.dblclick('#tf-form button[type=submit]');
    await a.p.waitForFunction(() => document.querySelectorAll('#twofa-body .codes span').length === 10, null, { timeout: 4000 })
      .catch(() => { throw new Error('"Turn on" showed no recovery codes'); });
    await a.p.waitForTimeout(400);
    if (enables !== 1) throw new Error(`a double click on "Turn on" sent ${enables} requests`);
    if (a.errors.length) throw new Error(`page errors: ${a.errors.join(' | ')}`);
  } finally {
    await a.context.close();
    // Off again, so the next run signs in with the password alone.
    await acctCall(base, cookie, 'POST', '/api/2fa/disable', { password: ACCT_PASS });
  }
});

// Shared: a double click on "Add spending" or "Add money" adds one transaction, not two.
const SHARE_OWNER = 'share-owner-ui@example.com';
const SHARE_MEMBER = 'share-member-ui@example.com';
let shareReady = null;
const shareSetup = async (base) => {
  if (!shareReady) {
    shareReady = (async () => {
      const owner = await acctSession(base, SHARE_OWNER);
      await acctSession(base, SHARE_MEMBER);
      const sh = await acctCall(base, owner, 'POST', '/api/shares', { member: SHARE_MEMBER, role: 'edit', envelopeIds: ['e1'] });
      if (sh.status !== 200 || sh.body.share.pending) throw new Error(`share: ${sh.status} ${JSON.stringify(sh.body)}`);
      return owner;
    })();
  }
  return shareReady;
};
check('shared-double-submit', async (page, ctx) => {
  if (ctx.view !== 'settings') return;
  const base = new URL(page.url()).origin;
  const owner = await shareSetup(base);
  const tag = `${ctx.style}-${ctx.theme}-${ctx.width}`;
  const a = await acctPage(page, ctx, await acctSession(base, SHARE_MEMBER));
  try {
    await a.p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await a.p.waitForFunction(() => [...document.querySelectorAll('.nav-shared')].some((e) => !e.hidden), null, { timeout: 5000 });
    await acctView(a.p, 'shared');
    await a.p.waitForSelector('.shared-form button[type=submit]', { timeout: 3000 });
    const count = async (note) => (await acctCall(base, owner, 'GET', '/api/budget')).body.budget.transactions.filter((t) => t.note === note).length;
    for (const mode of ['spend', 'money']) {
      const note = `double ${mode} ${tag}`;
      await a.p.click(`.shared-form input[name=mode][value=${mode}] + span`);
      await a.p.fill('.shared-form input[name=amount]', '12.34');
      if (mode === 'spend') await a.p.fill('.shared-form input[name=payee]', 'Double click');
      await a.p.fill('.shared-form input[name=note]', note);
      await a.p.dblclick('.shared-form button[type=submit]');
      await a.p.waitForTimeout(1200);
      const n = await count(note);
      if (n !== 1) throw new Error(`a double click on "${mode === 'spend' ? 'Add spending' : 'Add money'}" made ${n} transactions`);
    }
    if (a.errors.length) throw new Error(`page errors: ${a.errors.join(' | ')}`);
  } finally {
    await a.context.close();
  }
});

// Invites: sharing with an email that has no account shows a one-time link (with Copy);
// opening it shows the sign-up for that email, and registering through it gets the share.
let inviteRuns = 0;
check('invite-link-register', async (page, ctx) => {
  if (ctx.view !== 'settings') return;
  // Each run registers a new account: a few runs are enough (see ACCT_PASS above).
  const pick = `${ctx.style}/${ctx.theme}/${ctx.width}`;
  if (!['studio/light/1440', 'classic/dark/390', 'studio/dark/1000'].includes(pick)) return;
  const base = new URL(page.url()).origin;
  const owner = await shareSetup(base);
  const invitee = `invitee-${++inviteRuns}-${ctx.width}@example.com`;
  const o = await acctPage(page, ctx, owner);
  let link;
  try {
    await o.p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await acctView(o.p, 'settings');
    await o.p.click('[data-action="new-share"]');
    await o.p.fill('#share-form input[name=member]', invitee);
    await o.p.check('#share-picks input[name=pick][value="e1"]');
    await o.p.click('#share-form button[type=submit]');
    await o.p.waitForSelector('#link-dialog[open]', { timeout: 4000 }).catch(() => { throw new Error('no link was shown after sharing with a new email'); });
    link = await o.p.inputValue('#link-url');
    if (!link.startsWith(`${base}/?invite=`)) throw new Error(`the link shown is "${link}"`);
    if (!(await o.p.isVisible('#link-copy'))) throw new Error('no Copy button for the link');
    const text = await o.p.textContent('#link-dialog');
    if (!text.includes(invitee) || !/send/i.test(text)) throw new Error(`the link dialog does not say to send it to ${invitee}: ${text.replace(/\s+/g, ' ').trim()}`);
    await o.p.click('#link-dialog [data-action="close-dialog"]');
    await o.p.waitForFunction((m) => document.getElementById('share-list').textContent.includes(m), invitee, { timeout: 3000 });
    if (!/link/i.test(await o.p.textContent('#share-list'))) throw new Error('the waiting share does not say it waits for the link');
    if (o.errors.length) throw new Error(`owner page errors: ${o.errors.join(' | ')}`);
  } finally {
    await o.context.close();
  }
  const n = await acctPage(page, ctx, null, link.slice(base.length));
  try {
    await n.p.waitForSelector('#auth:not([hidden])', { timeout: 5000 });
    await n.p.waitForFunction((m) => document.querySelector('#auth-form input[name=email]').value === m, invitee, { timeout: 3000 })
      .catch(() => { throw new Error('the sign-up form is not filled in with the invited email'); });
    if (!(await n.p.evaluate(() => document.querySelector('[data-auth-mode="register"]').classList.contains('active')))) throw new Error('the link does not open "Create account"');
    if (!(await n.p.textContent('#auth-hint')).includes(SHARE_OWNER)) throw new Error('the sign-up page does not say who sent the invite');
    if (new URL(n.p.url()).search.includes('invite')) throw new Error('the token stays in the address bar');
    await n.p.fill('#auth-password', ACCT_PASS);
    await n.p.click('#auth-submit');
    await n.p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await n.p.evaluate(() => { const w = document.getElementById('welcome-dialog'); if (w.open) w.close(); });
    await n.p.waitForFunction(() => [...document.querySelectorAll('.nav-shared')].some((e) => !e.hidden), null, { timeout: 5000 })
      .catch(() => { throw new Error('after registering through the link, Shared is not there'); });
    await acctView(n.p, 'shared');
    if (!(await n.p.textContent('#shared-list')).includes(`From ${SHARE_OWNER}`)) throw new Error('the shared envelopes are not shown');
    if (n.errors.length) throw new Error(`page errors: ${n.errors.join(' | ')}`);
  } finally {
    await n.context.close();
  }
});

// Final review A-inv: an invite link copied with the punctuation after it (".", ")", a quote...)
// still opens the sign-up for the invited email; one cut short says on the sign-in page (or over
// the app, signed in) that it looks incomplete, instead of nothing. No one registers here.
check('invite-link-incomplete', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.theme !== 'light' || ctx.width !== 390) return;
  const base = new URL(page.url()).origin;
  const owner = await shareSetup(base);
  const email = `invite-punct-${ctx.style}@example.com`;
  const made = await acctCall(base, owner, 'POST', '/api/invites', { email });
  if (made.status !== 200 || !/^\/\?invite=[A-Za-z0-9_-]{43}$/.test(made.body.path)) throw new Error(`invite: ${made.status} ${JSON.stringify(made.body)}`);
  const link = made.body.path;
  const opened = async (url, cookie = null) => {
    const a = await acctPage(page, ctx, cookie, url);
    try {
      await a.p.waitForSelector(cookie ? '#app:not([hidden])' : '#auth:not([hidden])', { timeout: 5000 });
      await a.p.waitForTimeout(400); // the link is checked with the server
      const shown = (id) => { const el = document.getElementById(id); return el.hidden ? '' : el.textContent; };
      const r = await a.p.evaluate((fn) => {
        const text = new Function(`return ${fn}`)();
        return {
          email: document.querySelector('#auth-form input[name=email]').value,
          register: document.querySelector('[data-auth-mode="register"]').classList.contains('active'),
          message: text('auth-message'), error: text('error'), search: location.search,
        };
      }, shown.toString());
      return { ...r, errors: a.errors };
    } finally {
      await a.context.close();
    }
  };
  const bad = [];
  for (const tail of ['.', ')', ').', '%22', "'", '>', ',', '!']) {
    const r = await opened(link + tail);
    if (r.email !== email || !r.register || r.message) bad.push(`"${tail}" after the link: ${JSON.stringify(r)}`);
  }
  for (const cut of [link.slice(0, -6), link.slice(0, -1) + '.', '/?invite=']) {
    const r = await opened(cut);
    if (!/incomplete/i.test(r.message) || !/whole link/i.test(r.message) || r.register || r.email) bad.push(`"${cut.replace(/^.{20}/, '…')}" (cut short): ${JSON.stringify(r)}`);
    if (r.search.includes('invite')) bad.push('a cut-short link stays in the address bar');
    if (r.errors.length) bad.push(`page errors: ${r.errors.join(' | ')}`);
  }
  const signedIn = await opened(link.slice(0, -6), owner);
  if (!/incomplete/i.test(signedIn.error)) bad.push(`signed in, a cut-short link says nothing: ${JSON.stringify(signedIn)}`);
  if (bad.length) throw new Error(bad.join('; '));
});

// The service worker never caches an invite link (/?invite=<token>: a one-time secret) and never
// answers one from the cache, even an entry an older version left there. Offline, the link gets the
// app shell, like any other page. A browser context of its own (a fresh worker and cache), signed out,
// at localhost (the app registers its worker only there or over HTTPS); the tokens are made up.
check('sw-invite-not-cached', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const base = new URL(page.url()).origin.replace('127.0.0.1', 'localhost');
  const context = await page.context().browser().newContext();
  const cachedUrls = (p) => p.evaluate(async () => {
    const out = [];
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) out.push(r.url);
    return out;
  });
  try {
    const p = await context.newPage();
    await p.goto(`${base}/`);
    await p.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 })
      .catch(() => { throw new Error('the service worker did not take control of the page'); });
    // Online: the link goes to the network and nothing of it is kept.
    const token = 'FictionalInviteToken0123456789abcdefABCD';
    await p.goto(`${base}/?invite=${token}`);
    await p.waitForSelector('#auth:not([hidden])', { timeout: 5000 });
    await p.waitForTimeout(600); // a cache write would have landed by now
    const urls = await cachedUrls(p);
    if (!urls.some((u) => new URL(u).pathname === '/')) throw new Error(`fixture: the app shell is not cached (${urls.length} entries)`);
    const leaked = urls.filter((u) => /invite|FictionalInviteToken/i.test(u));
    if (leaked.length) throw new Error(`the cache holds the invite link: ${leaked.join(', ')}`);
    // Offline: an invite link gets the app shell, as a plain page does.
    await context.setOffline(true);
    for (const u of ['/?view=budget', `/?invite=${token}`]) {
      await p.goto(base + u);
      if (!(await p.$('#auth'))) throw new Error(`offline, ${u.replace(token, '<token>')} did not get the app shell (title "${await p.title()}")`);
    }
    // An invite page an older version cached, ahead of the shell: offline, it is not what answers.
    await p.evaluate(async () => {
      const c = await caches.open((await caches.keys())[0]);
      const shell = await c.match('/');
      await c.delete('/');
      await c.put('/?invite=FictionalStaleToken', new Response('<!doctype html><title>Stale invite page</title><p id="stale-invite">stale</p>', { headers: { 'Content-Type': 'text/html' } }));
      await c.put('/', shell);
    });
    await p.goto(`${base}/?invite=FictionalStaleToken`);
    if (await p.$('#stale-invite')) throw new Error('offline, the invite link was answered from the cache');
    if (!(await p.$('#auth'))) throw new Error(`offline, the invite link did not get the app shell (title "${await p.title()}")`);
  } finally {
    await context.setOffline(false).catch(() => {});
    await context.close();
  }
});

// ---- 0.4.1: transactions ----
// Serve the demo budget with extra transactions (saves are captured by mockCompany).
async function withExtraTransactions(page, add) {
  await page.route('**/api/budget', async (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    const res = await r.fetch();
    const body = await res.json();
    add(body.budget);
    return r.fulfill({ response: res, body: JSON.stringify(body) });
  });
  await page.reload();
  await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
  await page.waitForTimeout(400);
}
const txFormState = (page) => page.evaluate(() => {
  const f = document.getElementById('tx-form');
  const shown = (el) => !!el && !el.closest('[hidden]') && el.getClientRects().length > 0;
  return { kind: f.querySelector('input[name="kind"]:checked').value, amount: f.amount.value, envelopeShown: shown(document.getElementById('tx-envelope')), envelopeId: f.envelopeId.value };
});

// C1: a refund (money in with an envelope, as a bank file, the Actual import or a shared
// member's "add money" stores it) opens as Income with its envelope and stays money in.
check('edit-refund-keeps-sign', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  let envId = null;
  try {
    await withExtraTransactions(page, (b) => {
      const chk = b.accounts.find((a) => a.name === 'Checking');
      envId = b.envelopes.find((e) => !e.hidden && !e.inbox).id;
      b.transactions.push({ id: 'refund-test', date: isoDay(0), payee: 'Shop refund', note: '', amount: 2500, accountId: chk.id, envelopeId: envId, importKey: 'bank:refund-test', reconciled: true });
    });
    await editTxById(page, 'refund-test');
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    const form = await txFormState(page);
    if (form.kind !== 'income') throw new Error(`a refund opens as "${form.kind}", expected income`);
    if (!form.envelopeShown || form.envelopeId !== envId) throw new Error(`the refund's envelope is not shown: ${JSON.stringify(form)}`);
    if (form.amount !== '25.00') throw new Error(`amount ${form.amount}`);
    await page.fill('#tx-form input[name="note"]', 'just a note');
    await page.click('#tx-submit');
    const saved = await waitSaved(mock, (b) => b.transactions.some((t) => t.id === 'refund-test' && t.note === 'just a note'));
    const t = saved.transactions.find((x) => x.id === 'refund-test');
    if (t.amount !== 2500 || t.envelopeId !== envId) throw new Error(`saved as ${t.amount} in ${t.envelopeId}`);
    if (t.importKey !== 'bank:refund-test' || t.reconciled !== true) throw new Error(`history lost: ${JSON.stringify(t)}`);
    // Spending stays a choice: picked on purpose, it becomes money out.
    await editTxById(page, 'refund-test');
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    await page.check('#tx-form input[name="kind"][value="spend"]', { force: true });
    await page.click('#tx-submit');
    const spent = await waitSaved(mock, (b) => b.transactions.some((x) => x.id === 'refund-test' && x.amount === -2500));
    if (spent.transactions.find((x) => x.id === 'refund-test').envelopeId !== envId) throw new Error('the envelope was lost');
  } finally {
    await mock.done();
  }
});

// I1: a split opened from its second line and saved keeps every line's import key and ticks.
check('edit-split-from-second-line', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  try {
    let ids = [];
    await withExtraTransactions(page, (b) => {
      const chk = b.accounts.find((a) => a.name === 'Checking');
      const envs = b.envelopes.filter((e) => !e.hidden && !e.inbox);
      ids = ['split-a', 'split-b'];
      b.transactions.push(
        { id: 'split-a', date: isoDay(0), payee: 'Pingo Doce', note: '', amount: -5000, accountId: chk.id, envelopeId: envs[0].id, splitId: 'split-test', importKey: 'bank:split-test', reconciled: true },
        { id: 'split-b', date: isoDay(0), payee: 'Pingo Doce', note: '', amount: -3000, accountId: chk.id, envelopeId: envs[1].id, splitId: 'split-test', reconciled: true },
      );
    });
    await editTxById(page, 'split-b');
    await page.waitForSelector('#tx-dialog[open] #split-box:not([hidden])', { timeout: 3000 });
    await page.click('#tx-submit');
    const saved = await waitSaved(mock, (b) => b.transactions.some((t) => t.splitId === 'split-test'));
    const legs = saved.transactions.filter((t) => t.splitId === 'split-test');
    if (legs.map((t) => t.id).sort().join() !== ids.join()) throw new Error(`lines are now ${legs.map((t) => t.id).join()}`);
    if (legs.filter((t) => t.importKey === 'bank:split-test').length !== 1) throw new Error('the import key was lost');
    if (!legs.every((t) => t.reconciled)) throw new Error('reconciled ticks were lost');
  } finally {
    await mock.done();
  }
});

// C1, review round 1: money in can move between an envelope and Ready to Assign from the
// drawer (a salary filed in an envelope by mistake), both ways, keeping all its history.
check('edit-refund-to-income', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  const HISTORY = { importKey: 'bank:inflow-test', reconciled: true, receiptId: 'rcpt-inflow-test', receiptType: 'pdf', receiptName: 'payslip.pdf', docId: 'moloni:FT 26/284', createdBy: 'partner@example.com' };
  const lost = (t) => Object.keys(HISTORY).filter((k) => t[k] !== HISTORY[k]);
  let envId = null;
  try {
    await withExtraTransactions(page, (b) => {
      const chk = b.accounts.find((a) => a.name === 'Checking');
      envId = b.envelopes.find((e) => !e.hidden && !e.inbox).id;
      b.transactions.push({ id: 'inflow-test', date: isoDay(0), payee: 'Salary', note: '', amount: 200000, accountId: chk.id, envelopeId: envId, ...HISTORY });
    });
    await editTxById(page, 'inflow-test');
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    const none = await page.$$eval('#tx-envelope option', (os) => os.filter((o) => o.value === '').map((o) => o.textContent));
    if (none.length !== 1 || !/Ready to Assign/.test(none[0])) throw new Error(`no "income to Ready to Assign" choice: ${JSON.stringify(none)}`);
    await page.selectOption('#tx-envelope', '');
    await page.click('#tx-submit');
    const asIncome = await waitSaved(mock, (b) => b.transactions.some((t) => t.id === 'inflow-test' && !t.envelopeId));
    const t = asIncome.transactions.find((x) => x.id === 'inflow-test');
    if (t.amount !== 200000) throw new Error(`saved as ${t.amount}`);
    if (lost(t).length) throw new Error(`refund -> income lost ${lost(t).join(', ')}`);
    // And back: income opens with "None" picked; picking an envelope makes it a refund.
    await editTxById(page, 'inflow-test');
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    const form = await txFormState(page);
    if (form.kind !== 'income' || !form.envelopeShown || form.envelopeId !== '') throw new Error(`income opens as ${JSON.stringify(form)}`);
    // "None" (Ready to Assign) is offered for money in only.
    const offered = () => page.$$eval('#tx-envelope option', (os) => os.filter((o) => !o.hidden).map((o) => o.textContent).join(' | '));
    await page.check('#tx-form input[name="kind"][value="spend"]', { force: true });
    if (/None|Ready to Assign/.test(await offered())) throw new Error(`spending offers: ${await offered()}`);
    await page.check('#tx-form input[name="kind"][value="income"]', { force: true });
    if (!/None: income to Ready to Assign/.test(await offered())) throw new Error(`income offers: ${await offered()}`);
    await page.selectOption('#tx-envelope', envId);
    await page.click('#tx-submit');
    const asRefund = await waitSaved(mock, (b) => b.transactions.some((x) => x.id === 'inflow-test' && x.envelopeId === envId));
    const r = asRefund.transactions.find((x) => x.id === 'inflow-test');
    if (r.amount !== 200000) throw new Error(`refund saved as ${r.amount}`);
    if (lost(r).length) throw new Error(`income -> refund lost ${lost(r).join(', ')}`);
  } finally {
    await mock.done();
  }
});

// C1, review round 2: a starting balance or reconciliation adjustment is money already had:
// it edits without an envelope picker (as in 0.4.0) and stays Ready to Assign money.
check('edit-starting-balance-no-envelope', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  let startId = null;
  try {
    await withExtraTransactions(page, (b) => {
      const chk = b.accounts.find((a) => a.name === 'Checking');
      startId = b.transactions.find((t) => t.accountId === chk.id && t.payee === 'Starting balance').id;
      b.transactions.push({ id: 'adjust-test', date: isoDay(0), payee: 'Reconciliation adjustment', note: '', amount: 1234, accountId: chk.id, envelopeId: null, adjustment: true });
    });
    for (const id of [startId, 'adjust-test']) {
      await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
      await editTxById(page, id);
      await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
      const form = await txFormState(page);
      if (form.kind !== 'income' || form.envelopeShown) throw new Error(`${id === startId ? 'starting balance' : 'adjustment'} opens as ${JSON.stringify(form)}`);
    }
    // The drawer puts the cursor in Amount a moment after it opens: typing in Note before
    // that would land in Amount.
    await page.waitForFunction(() => document.activeElement === document.querySelector('#tx-form input[name="amount"]'), null, { timeout: 3000 });
    await page.fill('#tx-form input[name="note"]', 'checked');
    await page.click('#tx-submit');
    const saved = await waitSaved(mock, (b) => b.transactions.some((t) => t.id === 'adjust-test' && t.note === 'checked'));
    const t = saved.transactions.find((x) => x.id === 'adjust-test');
    if (t.envelopeId || t.amount !== 1234 || !t.adjustment) throw new Error(`adjustment saved as ${JSON.stringify(t)}`);
  } finally {
    await mock.done();
  }
});

// I11: a transfer can repeat (a loan repayment every month). The "Coming up" card counts one
// that leaves the budget (to an off-budget account) as money out, not one between budget accounts.
// Final review A-m2: one that comes into the budget (from an off-budget account) counts as money in.
const upcomingSum = (page, which) => page.evaluate((w) => {
  const s = [...document.querySelectorAll('#side-upcoming .upcoming-sum span')].find((e) => new RegExp(`\\b${w}$`).test(e.textContent.trim()));
  return s ? Number(s.textContent.replace(/[^\d]/g, '')) : 0;
}, which);
const upcomingOut = (page) => upcomingSum(page, 'out');
check('schedule-repeating-transfer', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  try {
    const outBefore = await upcomingOut(page);
    const inBefore = await upcomingSum(page, 'in');
    await page.evaluate(() => document.querySelector('[data-action="new-tx"]').click());
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    const schedule = async (payee, to, from = 'Checking') => {
      await page.check('#tx-form input[name="kind"][value="transfer"]', { force: true });
      if (!await page.isVisible('#tx-form select[name="repeat"]')) throw new Error('no Repeat field for a transfer');
      await page.fill('#tx-form input[name="amount"]', '285.00');
      await page.fill('#tx-form input[name="payee"]', payee);
      await page.fill('#tx-form input[name="date"]', isoDay(3));
      await page.selectOption('#tx-account', { label: from });
      await page.selectOption('#tx-to', { label: to });
      if (await page.isVisible('#tx-envelope')) await page.selectOption('#tx-envelope', { index: 0 });
      await page.selectOption('#tx-form select[name="repeat"]', 'monthly');
      await page.click('#tx-submit');
      const saved = await waitSaved(mock, (b) => (b.recurring || []).some((r) => r.payee === payee));
      const r = saved.recurring.find((x) => x.payee === payee);
      const acct = saved.accounts.find((a) => a.name === to);
      if (r.kind !== 'transfer' || r.freq !== 'monthly' || r.toAccountId !== acct.id || r.amount !== 28500) throw new Error(`rule: ${JSON.stringify(r)}`);
      if (await page.isVisible('#tx-error')) throw new Error(`refused: ${await page.textContent('#tx-error')}`);
    };
    await schedule('Monthly saving', 'Savings');
    if (await upcomingOut(page) !== outBefore) throw new Error(`a transfer between budget accounts counts as out: ${outBefore} -> ${await upcomingOut(page)}`);
    if (await upcomingSum(page, 'in') !== inBefore) throw new Error(`a transfer between budget accounts counts as in: ${inBefore} -> ${await upcomingSum(page, 'in')}`);
    await schedule('Van loan repayment', 'Car loan');
    if (await upcomingOut(page) !== outBefore + 28500) throw new Error(`a repayment to an off-budget account is not counted as out: ${outBefore} -> ${await upcomingOut(page)}`);
    if (await upcomingSum(page, 'in') !== inBefore) throw new Error(`a repayment to an off-budget account counts as in: ${inBefore} -> ${await upcomingSum(page, 'in')}`);
    await schedule('Loan top-up', 'Checking', 'Car loan');
    if (await upcomingSum(page, 'in') !== inBefore + 28500) throw new Error(`a transfer from an off-budget account is not counted as in: ${inBefore} -> ${await upcomingSum(page, 'in')}`);
    if (await upcomingOut(page) !== outBefore + 28500) throw new Error(`a transfer from an off-budget account changed out: ${outBefore + 28500} -> ${await upcomingOut(page)}`);
  } finally {
    await mock.done();
  }
});

// ---- 0.4.1: ledger (APP-LEDGER) ----
// Saves are answered without reaching the server (the server keeps the demo budget). With `rows`,
// GET /api/budget also gets a fictional account with that many transactions; with `rules`, that
// many fictional monthly bills due in the next days. done() removes the routes and reloads the demo.
async function ledgerMock(page, { rows = 0, rules = 0 } = {}) {
  const B = require('../src/budget.js');
  const out = { budget: null, id: null };
  await page.route('**/api/budget', async (r) => {
    if (r.request().method() === 'PUT') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ revision: 9000, savedAt: new Date().toISOString() }) });
    if ((!rows && !rules) || r.request().method() !== 'GET') return r.fallback();
    const res = await r.fetch();
    const body = await res.json();
    if (!out.budget) { // the page may ask more than once: always the same budget
      const acct = rows ? B.addAccount(body.budget, { name: 'Big account', balance: 100000, date: isoDay(-1700) }) : null;
      const env = body.budget.envelopes[0];
      for (let i = 0; i < rules; i++) {
        B.addRecurring(body.budget, { kind: 'spend', payee: `Fictional Bill ${i}`, amount: 1000 + i, envelopeId: env.id,
          accountId: body.budget.accounts[0].id, freq: 'monthly', every: 1, next: isoDay(1 + i) });
      }
      for (let i = 0; i < rows; i++) {
        body.budget.transactions.push({ id: `big-${i}`, date: isoDay(-1 - (i % 1500)), payee: i % 50 === 7 ? `Zebra Kiosk ${i}` : `Loja Teste ${i % 300}`, note: '',
          amount: i % 7 ? -(100 + ((i * 37) % 9000)) : 25000 + i, accountId: acct.id, envelopeId: i % 7 ? env.id : null });
      }
      out.budget = body.budget;
      out.id = acct && acct.id;
    }
    body.budget = out.budget;
    return r.fulfill({ response: res, body: JSON.stringify(body) });
  });
  if (rows || rules) {
    await page.reload();
    await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
    await page.waitForTimeout(400);
  }
  out.done = async () => {
    await page.unroute('**/api/budget');
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await page.reload();
    await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
    await page.waitForTimeout(400);
  };
  return out;
}
const REGISTER_ROWS = '#register-rows tr:not(.register-more)';

// I14: an 11,000-row account opens and searches quickly. The register draws the newest 200 rows and
// "Show more"; the count, the balance and every running balance still cover all the rows; search
// waits for a pause in typing (one redraw) and the caret stays in the box.
check('register-large-fast', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const N = 11000;
  const big = await ledgerMock(page, { rows: N });
  const norm = (t) => String(t).replace(/\u00a0/g, ' ').trim();
  try {
    if (!big.id) throw new Error('fixture: the big account was not served');
    const want = B.accountRegister(big.budget, big.id).reverse();
    const openMs = await page.evaluate((id) => {
      const btn = document.querySelector(`[data-action="open-account"][data-id="${id}"]`);
      if (!btn) return `no button; accounts: ${[...document.querySelectorAll('[data-action="open-account"]')].map((b) => b.textContent.trim()).join('|')}; error: ${(document.getElementById('error') || {}).textContent}`;
      const t0 = performance.now();
      btn.click();
      return performance.now() - t0;
    }, big.id);
    if (typeof openMs === 'string') throw new Error(openMs);
    await page.waitForFunction(() => !document.getElementById('view-account').hidden, null, { timeout: 5000 });
    const shown = () => page.evaluate((sel) => ({
      balances: [...document.querySelectorAll(sel)].map((tr) => tr.children[4].textContent),
      count: document.getElementById('acct-count').textContent,
      balance: document.getElementById('acct-balance').textContent,
      more: !!document.getElementById('register-more'),
      focus: document.activeElement && document.activeElement.closest('#register-rows') ? document.activeElement.dataset.action || document.activeElement.id : document.activeElement.tagName,
    }), REGISTER_ROWS);
    const first = await shown();
    if (first.balances.length !== 200) throw new Error(`the register drew ${first.balances.length} rows, expected the newest 200`);
    if (!first.more) throw new Error('no "Show more" button');
    if (!first.count.replace(/[,.\s]/g, '').startsWith(`${want.length}transaction`)) throw new Error(`count "${first.count}" does not cover all ${want.length} rows`);
    if (norm(first.balance) !== norm(EUR(B.accountBalance(big.budget, big.id)))) throw new Error(`balance ${first.balance}, expected ${EUR(B.accountBalance(big.budget, big.id))}`);
    const wrong = (list, from) => list.map((b, i) => [b, want[from + i]]).filter(([b, w]) => norm(b) !== norm(EUR(w.balance)));
    const bad1 = wrong(first.balances, 0);
    if (bad1.length) throw new Error(`${bad1.length} running balances differ, e.g. ${bad1[0][0]} vs ${EUR(bad1[0][1].balance)}`);
    if (openMs >= 1500) throw new Error(`opening the account took ${Math.round(openMs)} ms`);

    // Show more: the next 200 (older) rows, with their running balances, and focus on the first of them.
    await page.focus('#register-more');
    await page.keyboard.press('Enter');
    const second = await shown();
    if (second.balances.length !== 400) throw new Error(`after Show more: ${second.balances.length} rows, expected 400`);
    const bad2 = wrong(second.balances, 0);
    if (bad2.length) throw new Error(`after Show more, ${bad2.length} running balances differ`);
    if (second.focus === 'BODY') throw new Error('Show more dropped the focus to <body>');

    // Search: five quick keys, one redraw after the pause, focus and caret kept.
    await page.focus('#acct-search');
    await page.evaluate(() => {
      window.__regDraws = 0;
      new MutationObserver((recs) => { window.__regDraws += recs.length; }).observe(document.getElementById('register-rows'), { childList: true });
    });
    const t0 = Date.now();
    await page.keyboard.type('zebra', { delay: 25 });
    const typeMs = Date.now() - t0;
    await page.waitForTimeout(600);
    const after = await page.evaluate((sel) => {
      const el = document.activeElement;
      return {
        focus: el.id, caret: el.selectionStart, value: el.value, draws: window.__regDraws,
        payees: [...document.querySelectorAll(sel)].map((tr) => tr.children[1].textContent),
        count: document.getElementById('acct-count').textContent,
      };
    }, REGISTER_ROWS);
    if (after.focus !== 'acct-search' || after.caret !== 5 || after.value !== 'zebra') throw new Error(`search box lost focus or caret: ${JSON.stringify({ focus: after.focus, caret: after.caret, value: after.value })}`);
    const zebras = want.filter(({ t }) => /zebra/i.test(t.payee)).length;
    if (after.payees.length !== Math.min(200, zebras) || after.payees.some((p) => !/Zebra/.test(p))) throw new Error(`search shows ${after.payees.length} rows, expected ${zebras} Zebra rows`);
    if (!after.count.startsWith(`${zebras} `)) throw new Error(`count "${after.count}", expected ${zebras}`);
    if (after.draws > 2) throw new Error(`typing 5 letters redrew the register ${after.draws} times`);
    if (typeMs >= 1500) throw new Error(`typing 5 letters took ${typeMs} ms`);
  } finally {
    await big.done();
  }
});

// I30 (A11Y-1, FLOW-14): deleting a transaction from an account's register or from Transactions
// moves focus to the next row's delete button (the previous one on the last row), and ticking a
// payee keeps focus on its checkbox; never <body>.
check('ledger-focus-kept', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await ledgerMock(page);
  const delIds = (sel) => page.$$eval(`${sel} [data-action="delete-tx"]`, (els) => els.map((e) => e.dataset.id));
  const focused = () => page.evaluate(() => {
    const el = document.activeElement;
    return { tag: el.tagName, action: el.dataset.action || '', id: el.dataset.id || '', sel: el.dataset.payeeSel || '', checked: !!el.checked, rows: el.closest('tbody') ? el.closest('tbody').id : '' };
  });
  // Deletes row `at` (from the end when negative) with the keyboard. A split or a transfer takes
  // its other lines with it, so the expected focus is the first remaining row after it, else before it.
  const pressDelete = async (sel, at) => {
    const ids = await delIds(sel);
    const i = at < 0 ? ids.length + at : at;
    await page.focus(`${sel} [data-action="delete-tx"][data-id="${ids[i]}"]`);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    const left = new Set(await delIds(sel));
    const want = [...ids.slice(i + 1), ...ids.slice(0, i).reverse()].find((x) => left.has(x));
    const f = await focused();
    if (left.has(ids[i])) throw new Error(`${sel}: the row was not deleted`);
    if (f.rows !== sel.slice(1) || f.action !== 'delete-tx' || f.id !== want) throw new Error(`${sel}: after deleting row ${i + 1} of ${ids.length}, focus is ${JSON.stringify(f)}, expected the delete button of ${want}`);
  };
  const openView = async (v) => {
    await page.evaluate((x) => { const els = [...document.querySelectorAll(`[data-view="${x}"]`)]; (els.find((e) => e.offsetParent) || els[0]).click(); }, v);
    await page.waitForFunction((x) => !document.getElementById(`view-${x}`).hidden, v, { timeout: 3000 });
    await page.waitForTimeout(150);
  };
  try {
    // An account's register.
    const acct = await page.evaluate(() => { const b = document.querySelector('[data-action="open-account"]'); b.click(); return b.dataset.id; });
    await page.waitForFunction(() => !document.getElementById('view-account').hidden, null, { timeout: 3000 });
    const n = (await delIds('#register-rows')).length;
    if (n < 4) throw new Error(`fixture: account ${acct} has ${n} rows`);
    await pressDelete('#register-rows', 1);
    await pressDelete('#register-rows', -1); // the last row: focus goes to the row above

    // Transactions (search).
    await openView('search');
    await pressDelete('#search-rows', 0);

    // Payees: ticking two checkboxes from the keyboard.
    let f;
    await openView('payees');
    const names = await page.$$eval('#payee-rows [data-payee-sel]', (els) => els.slice(0, 2).map((e) => e.dataset.payeeSel));
    for (const [i, n] of names.entries()) {
      await page.focus(`#payee-rows [data-payee-sel="${n.replace(/"/g, '\\"')}"]`);
      await page.keyboard.press('Space');
      await page.waitForTimeout(80);
      f = await focused();
      if (f.sel !== n || !f.checked) throw new Error(`Payees: after ticking "${n}", focus is ${JSON.stringify(f)}`);
      const merge = await page.evaluate(() => ({ hidden: document.getElementById('payee-merge').hidden, text: document.getElementById('payee-merge-text').textContent }));
      if (i === 1 && (merge.hidden || !/2 selected/.test(merge.text))) throw new Error(`Payees: merge bar ${JSON.stringify(merge)} after ticking two`);
    }
  } finally {
    await mock.done();
  }
});

// The register of a fictional account of `rows` plain transactions (ledgerMock), opened.
const openBigAccount = async (page, rows) => {
  const mock = await ledgerMock(page, { rows });
  await page.evaluate((id) => document.querySelector(`[data-action="open-account"][data-id="${id}"]`).click(), mock.id);
  await page.waitForFunction(() => !document.getElementById('view-account').hidden, null, { timeout: 3000 });
  await page.waitForTimeout(150);
  return mock;
};
const registerDeleteIds = (page) => page.$$eval('#register-rows [data-action="delete-tx"]', (els) => els.map((e) => e.dataset.id));
const focusedControl = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return { tag: el.tagName, action: el.dataset.action || '', id: el.dataset.id || '', rows: el.closest('tbody') ? el.closest('tbody').id : '' };
});
// How far the page and every box around the register are scrolled.
const registerScroll = (page) => page.evaluate(() => {
  const out = [document.scrollingElement.scrollTop];
  for (let el = document.getElementById('register-rows'); el; el = el.parentElement) out.push(el.scrollTop);
  return out.join(',');
});

// I30: deleting from the transaction drawer puts focus where deleting the row from its list would:
// from the keyboard the next row's ×, else the one before; never <body>. With the mouse (final
// review A-I1) it goes to the register's table, never another row's ×, and does not scroll the
// page, even when the next row is below the fold; nor does a mouse click on a row's own ×.
check('drawer-delete-focus', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await openBigAccount(page, 60);
  const drawerDelete = async (id, how) => {
    if (how === 'keyboard') {
      await page.focus(`#register-rows [data-action="edit-tx"][data-id="${id}"]`);
      await page.keyboard.press('Enter');
    } else { // opened where it is, without scrolling it into view first
      await page.evaluate((x) => document.querySelector(`#register-rows [data-action="edit-tx"][data-id="${x}"]`).click(), id);
    }
    await page.waitForSelector('#tx-dialog[open] #tx-delete:not([hidden])', { timeout: 3000 });
    await page.waitForFunction(() => document.activeElement && document.activeElement.name === 'amount', null, { timeout: 3000 }); // the drawer focuses Amount itself
    const before = await registerScroll(page);
    if (how === 'keyboard') {
      await page.focus('#tx-delete');
      await page.keyboard.press('Enter');
    } else {
      await page.click('#tx-delete');
    }
    await page.waitForFunction(() => !document.querySelector('#tx-dialog[open]'), null, { timeout: 3000 });
    await page.waitForTimeout(100);
    return { before, after: await registerScroll(page) };
  };
  const expectFocus = async (ids, i, what) => {
    const left = new Set(await registerDeleteIds(page));
    if (left.has(ids[i])) throw new Error(`${what}: the transaction was not deleted`);
    const want = [...ids.slice(i + 1), ...ids.slice(0, i).reverse()].find((x) => left.has(x));
    const f = await focusedControl(page);
    if (f.rows !== 'register-rows' || f.action !== 'delete-tx' || f.id !== want) throw new Error(`${what}: focus is ${JSON.stringify(f)}, expected the delete button of ${want}`);
  };
  const expectOnTable = async (ids, i, what) => {
    if ((await registerDeleteIds(page)).includes(ids[i])) throw new Error(`${what}: the transaction was not deleted`);
    const f = await page.evaluate(() => { const el = document.activeElement; return { tag: el.tagName, action: el.dataset.action || '', id: el.dataset.id || '', table: el.contains(document.getElementById('register-rows')) }; });
    if (f.tag !== 'TABLE' || !f.table) throw new Error(`${what}: focus is ${JSON.stringify(f)}, expected the register's table`);
  };
  try {
    // Keyboard, on the second row.
    let ids = await registerDeleteIds(page);
    if (ids.length < 30) throw new Error(`fixture: the account has ${ids.length} rows`);
    await drawerDelete(ids[1], 'keyboard');
    await expectFocus(ids, 1, 'keyboard delete from the drawer');
    // Mouse, on a row cut in half by the bottom of the window: the next row's × takes its place,
    // half hidden. Focus goes to the table, and that must not scroll either.
    // Scrolls the row's × to sit across the bottom of the window; returns the middle of its visible half.
    const cutByFold = (id) => page.evaluate((x) => {
      const del = document.querySelector(`#register-rows [data-action="delete-tx"][data-id="${x}"]`);
      const r = del.getBoundingClientRect();
      window.scrollBy(0, Math.round(r.top + r.height / 2 - window.innerHeight));
      const r2 = del.getBoundingClientRect();
      return r2.top < window.innerHeight && r2.bottom > window.innerHeight ? { x: r2.left + r2.width / 2, y: (r2.top + window.innerHeight) / 2 } : null;
    }, id);
    ids = await registerDeleteIds(page);
    const i = 15;
    if (!await cutByFold(ids[i])) throw new Error('fixture: the row is not cut by the bottom of the window');
    const s = await drawerDelete(ids[i], 'mouse');
    await expectOnTable(ids, i, 'mouse delete from the drawer');
    if (s.after !== s.before) throw new Error(`a mouse delete from the drawer scrolled the page (${s.before} -> ${s.after})`);
    // The same from the list: a mouse click on the visible half of a row's own ×.
    ids = await registerDeleteIds(page);
    const j = 20;
    const at = await cutByFold(ids[j]);
    if (!at) throw new Error('fixture: the row is not cut by the bottom of the window');
    const before = await registerScroll(page);
    await page.mouse.click(at.x, at.y);
    await page.waitForFunction((x) => !document.querySelector(`#register-rows [data-action="delete-tx"][data-id="${x}"]`), ids[j], { timeout: 3000 });
    await page.waitForTimeout(100);
    await expectOnTable(ids, j, "mouse click on a row's ×");
    const after = await registerScroll(page);
    if (after !== before) throw new Error(`a mouse click on a row's × scrolled the page (${before} -> ${after})`);
    // The last row: the one before it.
    ids = await registerDeleteIds(page);
    await drawerDelete(ids[ids.length - 1], 'keyboard');
    await expectFocus(ids, ids.length - 1, 'keyboard delete of the last row from the drawer');
  } finally {
    await mock.done();
  }
});

// The drawer's Delete on a scheduled bill does the same: from the keyboard focus goes to the next
// bill's ×, else the one before, else the page's heading when the list itself goes away; never
// <body>. With the mouse it goes to the list, never another bill's ×, and does not scroll the page.
check('drawer-delete-rule-focus', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await ledgerMock(page, { rules: 6 });
  const ruleIds = (list) => page.$$eval(`#${list} [data-action="remove-recurring"]`, (els) => [...new Set(els.map((e) => e.dataset.id))]);
  const focused = () => page.evaluate(() => {
    const el = document.activeElement;
    return { tag: el.tagName, action: el.dataset.action || '', id: el.dataset.id || '', list: el.closest('ul[id]') ? el.closest('ul[id]').id : '', text: (el.textContent || '').trim().slice(0, 20) };
  });
  const showView = async (v) => {
    await page.evaluate((x) => { const els = [...document.querySelectorAll(`[data-view="${x}"]`)]; (els.find((e) => e.offsetParent) || els[0]).click(); }, v);
    await page.waitForFunction((x) => !document.getElementById(`view-${x}`).hidden, v, { timeout: 3000 });
    await page.waitForTimeout(150);
  };
  const drawerDelete = async (list, id, how) => {
    const opener = `#${list} [data-action="edit-rule"][data-id="${id}"]`;
    if (how === 'keyboard') {
      await page.focus(opener);
      await page.keyboard.press('Enter');
    } else { // opened where it is, without scrolling it into view first
      await page.evaluate((s) => document.querySelector(s).click(), opener);
    }
    await page.waitForSelector('#tx-dialog[open] #tx-delete:not([hidden])', { timeout: 3000 });
    await page.waitForFunction(() => document.activeElement && document.activeElement.name === 'amount', null, { timeout: 3000 }); // the drawer focuses Amount itself
    const before = await page.evaluate(() => document.scrollingElement.scrollTop);
    if (how === 'keyboard') {
      await page.focus('#tx-delete');
      await page.keyboard.press('Enter');
    } else {
      await page.click('#tx-delete');
    }
    await page.waitForFunction(() => !document.querySelector('#tx-dialog[open]'), null, { timeout: 3000 });
    await page.waitForTimeout(100);
    return { before, after: await page.evaluate(() => document.scrollingElement.scrollTop) };
  };
  const expectNext = async (list, ids, i, what) => {
    const left = new Set(await ruleIds(list));
    if (left.has(ids[i])) throw new Error(`${what}: the scheduled bill was not deleted`);
    const want = [...ids.slice(i + 1), ...ids.slice(0, i).reverse()].find((x) => left.has(x));
    const f = await focused();
    if (f.list !== list || f.action !== 'remove-recurring' || f.id !== want) throw new Error(`${what}: focus is ${JSON.stringify(f)}, expected the × of ${want}`);
  };
  try {
    // Accounts page, "Coming up and repeating": keyboard, on the second bill, then on the last.
    await showView('accounts');
    let ids = await ruleIds('recurring-list');
    if (ids.length < 7) throw new Error(`fixture: ${ids.length} scheduled bills`);
    await drawerDelete('recurring-list', ids[1], 'keyboard');
    await expectNext('recurring-list', ids, 1, 'keyboard delete of a scheduled bill');
    ids = await ruleIds('recurring-list');
    await drawerDelete('recurring-list', ids[ids.length - 1], 'keyboard');
    await expectNext('recurring-list', ids, ids.length - 1, 'keyboard delete of the last scheduled bill');
    // Budget page, "Coming up" card: the mouse puts focus on the list and does not scroll.
    await showView('budget');
    ids = await ruleIds('upcoming-list');
    if (ids.length < 4) throw new Error(`fixture: the Coming up card shows ${ids.length} bills`);
    const s = await drawerDelete('upcoming-list', ids[2], 'mouse');
    if ((await ruleIds('upcoming-list')).includes(ids[2])) throw new Error('mouse delete of a scheduled bill: it was not deleted');
    const fm = await focused();
    if (fm.tag !== 'UL' || fm.list !== 'upcoming-list') throw new Error(`mouse delete of a scheduled bill: focus is ${JSON.stringify(fm)}, expected the Coming up list`);
    if (s.after !== s.before) throw new Error(`a mouse delete of a scheduled bill scrolled the page (${s.before} -> ${s.after})`);
    // The last bill on the card: the card goes away, and focus goes to the page's heading.
    for (ids = await ruleIds('upcoming-list'); ids.length > 1; ids = await ruleIds('upcoming-list')) await drawerDelete('upcoming-list', ids[0], 'keyboard');
    await drawerDelete('upcoming-list', ids[0], 'keyboard');
    if (await page.$('#upcoming-list')) throw new Error('fixture: the Coming up card is still shown');
    const f = await focused();
    if (f.tag !== 'H2' || f.text !== 'Envelopes') throw new Error(`after the card's last bill, focus is ${JSON.stringify(f)}, not the page's heading`);
  } finally {
    await mock.done();
  }
});

// Holding Enter on a row's × (or on the drawer's Delete) deletes one transaction: the key's
// auto-repeats land on the next row's ×, where focus went, and must not delete it too.
check('delete-hold-enter-once', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await openBigAccount(page, 40);
  const hold = async () => {
    await page.keyboard.down('Enter');
    for (let n = 0; n < 6; n++) { await page.waitForTimeout(40); await page.keyboard.down('Enter'); } // repeat: true
    await page.keyboard.up('Enter');
    await page.waitForTimeout(150);
  };
  const gone = async (before) => { const left = new Set(await registerDeleteIds(page)); return before.filter((x) => !left.has(x)); };
  try {
    // A row's ×.
    let ids = await registerDeleteIds(page);
    await page.focus(`#register-rows [data-action="delete-tx"][data-id="${ids[2]}"]`);
    await hold();
    let g = await gone(ids);
    if (g.length !== 1 || g[0] !== ids[2]) throw new Error(`holding Enter on a row's × deleted ${g.length} rows (${g.join(', ')})`);
    // The drawer's Delete.
    ids = await registerDeleteIds(page);
    await page.focus(`#register-rows [data-action="edit-tx"][data-id="${ids[2]}"]`);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#tx-dialog[open] #tx-delete:not([hidden])', { timeout: 3000 });
    await page.waitForFunction(() => document.activeElement && document.activeElement.name === 'amount', null, { timeout: 3000 }); // the drawer focuses Amount itself
    await page.focus('#tx-delete');
    await hold();
    g = await gone(ids);
    if (g.length !== 1 || g[0] !== ids[2]) throw new Error(`holding Enter on the drawer's Delete deleted ${g.length} rows (${g.join(', ')})`);
  } finally {
    await mock.done();
  }
});

// Final review A-I1 and A-m1: a mouse click on a row's × (account register, Transactions), on the
// drawer's Delete (a transaction or a scheduled bill) or on "Show more" leaves no unseen focus on
// another row's button, so a following Space (to scroll) deletes or opens nothing more.
check('click-delete-then-space-once', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await ledgerMock(page, { rows: 250, rules: 4 });
  const idsIn = (list, action) => page.$$eval(`#${list} [data-action="${action}"]`, (els) => [...new Set(els.map((e) => e.dataset.id))]);
  const stray = () => page.evaluate(() => {
    const a = document.activeElement;
    return a && a.dataset && a.dataset.action ? `${a.tagName}[${a.dataset.action}] ${a.dataset.id || ''}` : '';
  });
  const showView = async (v) => {
    await page.evaluate((x) => { const els = [...document.querySelectorAll(`[data-view="${x}"]`)]; (els.find((e) => e.offsetParent) || els[0]).click(); }, v);
    await page.waitForFunction((x) => !document.getElementById(`view-${x}`).hidden, v, { timeout: 3000 });
    await page.waitForTimeout(150);
  };
  const bad = [];
  // Clicks `clicker`, which deletes `id` from `list` (a transfer takes its other leg with it), then
  // presses Space: focus is on no other action, nothing more is deleted and no drawer opens.
  const clickThenSpace = async (what, list, action, id, clicker) => {
    await clicker();
    await page.waitForFunction(([l, a, x]) => !document.querySelector(`#${l} [data-action="${a}"][data-id="${x}"]`) && !document.querySelector('dialog[open]'), [list, action, id], { timeout: 3000 });
    await page.waitForTimeout(100);
    const s = await stray();
    if (s) bad.push(`${what}: focus is on ${s}`);
    const clicked = await idsIn(list, action);
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    const left = new Set(await idsIn(list, action));
    const more = clicked.filter((x) => !left.has(x));
    if (more.length) bad.push(`${what}, then Space: ${more.length} more deleted (${more.join(', ')})`);
    if (await page.$('dialog[open]')) { bad.push(`${what}, then Space: a dialog opened`); await page.keyboard.press('Escape'); }
  };
  const drawerDelete = (list, opener, id) => async () => {
    await page.click(`#${list} [data-action="${opener}"][data-id="${id}"]`);
    await page.waitForSelector('#tx-dialog[open] #tx-delete:not([hidden])', { timeout: 3000 });
    await page.click('#tx-delete');
  };
  try {
    await page.evaluate((id) => document.querySelector(`[data-action="open-account"][data-id="${id}"]`).click(), mock.id);
    await page.waitForFunction(() => !document.getElementById('view-account').hidden, null, { timeout: 3000 });
    let ids = await idsIn('register-rows', 'delete-tx');
    if (ids.length !== 200) throw new Error(`fixture: the register shows ${ids.length} rows`);
    await clickThenSpace("register: a click on a row's ×", 'register-rows', 'delete-tx', ids[2],
      () => page.click(`#register-rows [data-action="delete-tx"][data-id="${ids[2]}"]`));
    ids = await idsIn('register-rows', 'delete-tx');
    await clickThenSpace("register: the drawer's Delete clicked", 'register-rows', 'delete-tx', ids[3], drawerDelete('register-rows', 'edit-tx', ids[3]));
    // Show more, clicked: then Space opens no drawer.
    await page.click('#register-more');
    await page.waitForFunction(() => document.querySelectorAll('#register-rows [data-action="delete-tx"]').length > 200, null, { timeout: 3000 });
    const s = await stray();
    if (s) bad.push(`a click on Show more: focus is on ${s}`);
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    if (await page.$('dialog[open]')) { bad.push('a click on Show more, then Space: a dialog opened'); await page.keyboard.press('Escape'); }
    // Transactions.
    await showView('search');
    ids = await idsIn('search-rows', 'delete-tx');
    if (ids.length < 5) throw new Error(`fixture: Transactions shows ${ids.length} rows`);
    await clickThenSpace("Transactions: a click on a row's ×", 'search-rows', 'delete-tx', ids[1],
      () => page.click(`#search-rows [data-action="delete-tx"][data-id="${ids[1]}"]`));
    // A scheduled bill, from the drawer.
    await showView('accounts');
    ids = await idsIn('recurring-list', 'remove-recurring');
    if (ids.length < 4) throw new Error(`fixture: ${ids.length} scheduled bills`);
    await clickThenSpace("scheduled bills: the drawer's Delete clicked", 'recurring-list', 'remove-recurring', ids[1], drawerDelete('recurring-list', 'edit-rule', ids[1]));
  } finally {
    await savedToMock(page);
    await showView('budget'); // the reload opens the page it is on
    await mock.done();
  }
  if (bad.length) throw new Error(bad.join('; '));
});

// Tables and headings the app focuses itself (tabindex="-1") show no ring after a mouse action, and
// the style's own ring from the keyboard: Studio's coral --focus-c, Classic's white-and-ink ring.
// In the register's scrolling box the ring sits inside the table's edge so the box cannot clip it.
check('code-focus-ring', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440) return;
  const ring = (sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
    el.blur();
    el.focus({ preventScroll: true }); // as the app does after a delete
    const cs = getComputedStyle(el);
    const probe = document.createElement('i');
    probe.style.color = 'var(--focus-c, #000)';
    document.body.appendChild(probe);
    const focusC = getComputedStyle(probe).color;
    probe.remove();
    return { tag: el.tagName, focused: document.activeElement === el, fv: el.matches(':focus-visible'), style: cs.outlineStyle, w: parseFloat(cs.outlineWidth),
      color: cs.outlineColor, offset: parseFloat(cs.outlineOffset), shadow: cs.boxShadow, focusC };
  }, sel);
  const keyboardRing = (r, what, inside) => {
    const bad = (why) => new Error(`${ctx.style}/${ctx.theme} ${what}, from the keyboard: ${why} (${JSON.stringify(r)})`);
    if (!r || !r.focused || !r.fv) throw bad('not focused, or not :focus-visible');
    if (r.style !== 'solid' || r.w < 2) throw bad('no 2px solid ring');
    if (ctx.style === 'studio' && r.color !== r.focusC) throw bad(`the ring is ${r.color}, not Studio's ${r.focusC}`);
    if (ctx.style === 'classic' && !/rgb\(22, 22, 22\)/.test(r.shadow + r.color)) throw bad("no ink in Classic's ring");
    if (inside && r.offset > -2) throw bad(`the ring sits outside the scrolling box's table (offset ${r.offset}px)`);
  };
  const noRing = (r, what) => {
    if (!r || !r.focused) throw new Error(`${ctx.style}/${ctx.theme} ${what}: not focused (${JSON.stringify(r)})`);
    if (r.style !== 'none' && r.w > 0) throw new Error(`${ctx.style}/${ctx.theme} ${what}, after a mouse action: a ${r.style} ${r.w}px ${r.color} ring shows`);
  };
  // The envelope table (focused when no envelope is left to focus), after a click on a button that then goes away.
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.id = 'code-focus-click'; b.textContent = 'Fictional button';
    b.style.cssText = 'position:fixed;top:8px;left:300px;z-index:99999';
    b.addEventListener('click', () => b.remove());
    document.body.appendChild(b);
  });
  await page.click('#code-focus-click');
  noRing(await ring('#envelope-rows'), 'the envelope table');
  await page.keyboard.press('Shift');
  keyboardRing(await ring('#envelope-rows'), 'the envelope table', false);
  // The register's table, after deleting its last transaction with the mouse (the account's starting
  // balance and one more).
  const mock = await openBigAccount(page, 1);
  try {
    for (let ids = await registerDeleteIds(page), n = 0; ids.length; ids = await registerDeleteIds(page), n++) {
      if (n > 4) throw new Error(`the register still has ${ids.length} rows after 5 deletes`);
      await page.click(`#register-rows [data-action="delete-tx"][data-id="${ids[0]}"]`);
      await page.waitForFunction((x) => !document.querySelector(`#register-rows [data-action="delete-tx"][data-id="${x}"]`), ids[0], { timeout: 3000 });
      await page.waitForTimeout(100);
    }
    const got = await page.evaluate(() => {
      const el = document.activeElement; const cs = getComputedStyle(el);
      return { tag: el.tagName, inRegister: !!el.querySelector('#register-rows'), style: cs.outlineStyle, w: parseFloat(cs.outlineWidth), color: cs.outlineColor };
    });
    if (got.tag !== 'TABLE' || !got.inRegister) throw new Error(`${ctx.style}/${ctx.theme} after deleting the last transaction, focus is on ${got.tag}, not the register's table`);
    if (got.style !== 'none' && got.w > 0) throw new Error(`${ctx.style}/${ctx.theme} the register's table, after a mouse delete: a ${got.style} ${got.w}px ${got.color} ring shows`);
    await page.keyboard.press('Shift');
    keyboardRing(await ring('.table-wrap table:has(#register-rows)'), "the register's table", true);
  } finally {
    // The last delete's save must reach the mock: sent after done() it would reach the server
    // and give the demo budget the fictional "Big account" for every later check.
    await savedToMock(page);
    await mock.done();
  }
});

// I12: accepting a suggestion takes its document away from other rows that suggested it too, and
// unlinking gives it back, even though only the affected rows are matched again.
check('csv-accept-updates-other-rows', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  const filler = Array.from({ length: 12 }, (_, i) => `${isoDay(-3)},Loja Teste ${i},-${(i + 2).toString().padStart(2, '0')}.10`).join('\n');
  const csvText = `Date,Description,Amount\n${isoDay(0)},TRF CLIENTE EXEMPLO LDA,1230.00\n${filler}\n${isoDay(-1)},TRANSF CLIENTE EXEMPLO LDA,1230.00\n`;
  const hints = () => page.$$eval('#csv-dialog .inv-slot', (els) => els.map((s) => {
    const h = s.querySelector('.inv-suggest');
    return h ? (h.classList.contains('linked') ? 'linked' : 'suggest') : '';
  }).join(','));
  const blank = ','.repeat(11); // with the commas around it: the 12 filler rows, no suggestion
  try {
    await page.evaluate(() => document.querySelector('[data-action="bank-import"]').click());
    await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
    await page.setInputFiles('#csv-file', { name: 'extrato.csv', mimeType: 'text/csv', buffer: Buffer.from(csvText) });
    await page.waitForSelector('#csv-dialog .inv-slot[data-inv="13"] .inv-suggest', { timeout: 3000 });
    if (await hints() !== `suggest,${blank},suggest`) throw new Error(`before: ${await hints()}`);
    await page.click('#csv-dialog .inv-slot[data-inv="0"] button');
    if (await hints() !== `linked,${blank},`) throw new Error(`after accepting row 1, the other row still suggests the same invoice: ${await hints()}`);
    await page.selectOption('#csv-dialog select[data-csv-env="13"]', '__skip');
    await page.selectOption('#csv-dialog select[data-csv-env="13"]', '');
    if (await hints() !== `linked,${blank},`) throw new Error(`after an envelope pick: ${await hints()}`);
    await page.click('#csv-dialog .inv-slot[data-inv="0"] button'); // Unlink
    if (await hints() !== `suggest,${blank},suggest`) throw new Error(`after unlinking, the invoice was not offered again: ${await hints()}`);
    await page.click('#csv-dialog .inv-slot[data-inv="13"] button');
    if (await hints() !== `,${blank},linked`) throw new Error(`after accepting the last row: ${await hints()}`);
  } finally {
    await mock.done();
  }
});

// Bank import: an envelope pick on a row that Accept or a payee rule renamed survives a change of
// date format (as of columns or decimals). It was stored under the row's new name and looked up under
// the bank's, so "Don't import" quietly went back and the row was imported. Saves are captured.
check('csv-pick-kept-after-rename', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  await page.route('**/api/budget', async (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    const res = await r.fetch();
    const body = await res.json();
    body.budget.payeeRules = [...(body.budget.payeeRules || []), { id: 'rule-pick-check', match: 'contains', text: 'LOJA RENOMEAR', rename: 'Loja Renomeada', envelopeId: null }];
    return r.fulfill({ response: res, body: JSON.stringify(body) });
  });
  // Day and month alike, so DD-MM-YYYY and MM-DD-YYYY read the same dates.
  const year = new Date().getFullYear();
  const csvText = ['Date,Description,Amount', 'TRF CLIENTE EXEMPLO LDA,1230.00', 'COMPRA LOJA RENOMEAR 4411,-12.50', 'Mercado Controlo,-7.25', 'Padaria Teste,-3.50']
    .map((l, i) => (i ? `01/01/${year},${l}` : l)).join('\n') + '\n';
  const picks = () => page.$$eval('#csv-dialog select[data-csv-env]', (els) => els.map((s) => s.value));
  const payees = () => page.$$eval('#csv-dialog .csv-preview tbody tr', (trs) => trs.map((tr) => (tr.children[1].firstChild ? tr.children[1].firstChild.nodeValue.trim() : '')));
  try {
    await page.reload();
    await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
    await page.waitForTimeout(400);
    await page.evaluate(() => document.querySelector('[data-action="bank-import"]').click());
    await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
    await page.setInputFiles('#csv-file', { name: 'extrato.csv', mimeType: 'text/csv', buffer: Buffer.from(csvText) });
    await page.waitForSelector('#csv-dialog .inv-slot[data-inv="0"] .inv-suggest', { timeout: 5000 });
    // Row 1 takes the invoice's client name (Accept); row 2 has the rule's name; row 3 keeps the bank's.
    await page.click('#csv-dialog .inv-slot[data-inv="0"] button');
    const names = await payees();
    if (names[0] !== 'Cliente Exemplo Lda' || names[1] !== 'Loja Renomeada' || names[2] !== 'Mercado Controlo') throw new Error(`fixture: payees ${JSON.stringify(names)}`);
    for (const i of [0, 1, 2]) await page.selectOption(`#csv-dialog select[data-csv-env="${i}"]`, '__skip');
    const fmt = await page.$eval('#csv-datefmt', (s) => s.value);
    const other = fmt === 'MM-DD-YYYY' ? 'DD-MM-YYYY' : 'MM-DD-YYYY';
    await page.selectOption('#csv-datefmt', other);
    const after = await picks();
    if (after.length !== 4 || after.slice(0, 3).some((v) => v !== '__skip')) throw new Error(`after changing the date format to ${other}, the picks are ${JSON.stringify(after)} (expected "Don't import" on the first three)`);
    if (!(await page.$('#csv-dialog .inv-slot[data-inv="0"] .inv-suggest.linked'))) throw new Error('after changing the date format, row 1 is no longer linked to its invoice');
    // The import leaves those three rows out.
    await page.click('#csv-go');
    await page.waitForFunction(() => !document.querySelector('#csv-dialog[open]'), null, { timeout: 3000 });
    const saved = await waitSaved(mock, (b) => b.transactions.some((t) => t.payee === 'Padaria Teste' && t.amount === -350));
    const day = `${year}-01-01`;
    const wrong = saved.transactions.filter((t) => t.date === day && ['Cliente Exemplo Lda', 'Loja Renomeada', 'Mercado Controlo'].includes(t.payee));
    if (wrong.length) throw new Error(`rows marked "Don't import" were imported: ${wrong.map((t) => t.payee).join(', ')}`);
  } finally {
    await mock.done();
  }
});

// ---- 0.4.1: budget (APP-BUDGET) ----
// Before a mock is undone: the last change's save has reached it (a later one would reach the server).
const savedToMock = (page) => page.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 4000 }).catch(() => {});

// C3: Reconcile shows, prefills and compares one balance: the one up to the reconcile date (today
// unless changed), and says which date. The loaded budget gets an account of its own with a row
// before and a row after the page's today (so any day of the month works), and accepting the
// prefilled amount must book no adjustment. What is compared is always the figure in the field:
// if the budget changes while the dialog is open (Ctrl+Z), an untouched submit is not "matches".
// Saves are intercepted.
check('reconcile-later-dated', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const mock = await mockCompany(page);
  const NAME = 'Reconcile test';
  const today = await page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  const day = (n) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  await page.route('**/api/budget', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const body = await res.json();
    const b = B.fromJSON(body.budget, { trusted: true });
    const env = b.envelopes.find((e) => !B.isInbox(e) && !B.isHidden(b, e));
    const acct = B.addAccount(b, { name: NAME, balance: 100000, date: day(-20) });
    B.addTransaction(b, { kind: 'spend', date: day(-2), payee: 'Earlier', amount: 4000, envelopeId: env.id, accountId: acct.id });
    B.addTransaction(b, { kind: 'spend', date: day(3), payee: 'Later', amount: 2500, envelopeId: env.id, accountId: acct.id });
    return route.fulfill({ response: res, json: { ...body, budget: b } });
  });
  try {
    await page.reload();
    await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
    await page.waitForTimeout(400);
    const fmt = (c) => page.evaluate((x) => Budget.formatMoney(x, 'EUR'), c);
    const upToMoney = await fmt(96000);
    const allMoney = await fmt(93500);
    const open = async () => {
      await page.evaluate(() => { const els = [...document.querySelectorAll('[data-view="accounts"]')]; (els.find((e) => e.offsetParent) || els[0]).click(); });
      await page.waitForSelector('#view-accounts:not([hidden])', { timeout: 3000 });
      const acctId = await page.evaluate((n) => {
        const row = [...document.querySelectorAll('#accounts-list .account-row')].find((x) => x.querySelector('.env-link').textContent === n);
        return row ? row.querySelector('[data-action="reconcile"]').dataset.id : null;
      }, NAME);
      if (!acctId) throw new Error(`fixture: no "${NAME}" account`);
      await page.click(`#accounts-list [data-action="reconcile"][data-id="${acctId}"]`);
      await page.waitForSelector('#reconcile-dialog[open]', { timeout: 3000 });
      return acctId;
    };
    const read = () => page.evaluate(() => {
      const f = document.getElementById('reconcile-form');
      return { info: document.getElementById('reconcile-info').textContent, bank: f.bank.value, date: f.date.value };
    });
    const toastNow = () => page.evaluate(() => (document.getElementById('toast') || {}).textContent || '');
    const submit = async () => {
      await page.click('#reconcile-form button[type="submit"]');
      await page.waitForFunction(() => !document.querySelector('#reconcile-dialog[open]'), null, { timeout: 3000 });
      return toastNow();
    };
    const id = await open();
    const adjOf = (b) => b.transactions.filter((t) => t.accountId === id && t.adjustment).map((t) => t.amount);
    let r = await read();
    if (r.date !== today) throw new Error(`the date is ${r.date}, expected today ${today}`);
    if (r.bank !== '960.00') throw new Error(`prefilled ${r.bank}, expected the balance up to today 960.00 (all dates: 935.00)`);
    if (!r.info.includes(upToMoney)) throw new Error(`the dialog shows "${r.info}", expected ${upToMoney}`);
    if (!/today/i.test(r.info)) throw new Error(`the dialog does not say which date: "${r.info}"`);
    if (r.info.includes(allMoney)) throw new Error(`the dialog still shows the all-dates balance: "${r.info}"`);
    // A later date: the shown balance and the prefill follow it.
    await page.fill('#reconcile-form input[name="date"]', day(10));
    r = await read();
    if (r.bank !== '935.00' || !r.info.includes(allMoney)) throw new Error(`as of ${day(10)}: prefilled ${r.bank}, "${r.info}"; expected 935.00`);
    // A number the user typed is kept when the date changes.
    await page.fill('#reconcile-form input[name="bank"]', '123.45');
    await page.fill('#reconcile-form input[name="date"]', today);
    r = await read();
    if (r.bank !== '123.45') throw new Error(`the typed balance became ${r.bank} when the date changed`);
    if (!r.info.includes(upToMoney)) throw new Error(`back to today the dialog shows "${r.info}"`);
    // Accepting Envelo's number books nothing.
    await page.fill('#reconcile-form input[name="bank"]', '960.00');
    let toastText = await submit();
    if (!/matches your bank/.test(toastText)) throw new Error(`toast after accepting the prefill: "${toastText}"`);
    let saved = await waitSaved(mock, (b) => (b.accounts.find((a) => a.id === id) || {}).reconciledAt === today);
    if (adjOf(saved).length) throw new Error(`accepting the prefilled balance added adjustments ${adjOf(saved)}`);
    if (saved.accounts.find((a) => a.id === id).reconciledBalance !== 96000) throw new Error('the reconciled balance is not the balance up to today');
    // A different bank balance books the difference.
    await open();
    await page.fill('#reconcile-form input[name="bank"]', '970.00');
    toastText = await submit();
    if (!/adjustment of €10\.00/.test(toastText)) throw new Error(`toast for 970.00: "${toastText}"`);
    saved = await waitSaved(mock, (b) => adjOf(b).length === 1);
    // The budget changes under the open dialog (Ctrl+Z undoes that adjustment): the untouched
    // 970.00 is compared with Envelo's 960.00 of now, not taken as a match.
    await open();
    r = await read();
    if (r.bank !== '970.00') throw new Error(`prefilled ${r.bank} after the adjustment, expected 970.00`);
    await page.focus('#reconcile-form button[type="submit"]');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => /Undone/.test((document.getElementById('toast') || {}).textContent || ''), null, { timeout: 3000 });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('#reconcile-dialog[open]'), null, { timeout: 3000 });
    toastText = await toastNow();
    if (!/adjustment of €10\.00/.test(toastText)) throw new Error(`untouched submit after the budget changed: "${toastText}", expected an adjustment of €10.00`);
    await waitSaved(mock, (b) => adjOf(b).length === 1 && b.accounts.find((a) => a.id === id).reconciledBalance === 97000);
  } finally {
    await savedToMock(page);
    // The reload in mock.done() opens the page it is on: back to the Budget for the checks after.
    await page.evaluate(() => {
      document.querySelectorAll('dialog[open]').forEach((d) => d.close());
      const els = [...document.querySelectorAll('[data-view="budget"]')];
      (els.find((e) => e.offsetParent) || els[0]).click();
    });
    await page.waitForFunction(() => !document.getElementById('view-budget').hidden, null, { timeout: 3000 }).catch(() => {});
    await mock.done();
  }
});

// I30: the budget's buttons that redraw themselves keep keyboard focus on the page: the same
// control when it is still there, else the same control on the next row or group, else the Ready
// to Assign card or the Envelopes heading. Reorder moves are announced. Saves are intercepted.
check('focus-kept-after-action', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.theme !== 'light') return;
  const mock = await mockCompany(page);
  const active = () => page.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body || !a.isConnected) return { body: true };
    return { tag: a.tagName, action: a.dataset.action || '', id: a.dataset.id || '', group: a.dataset.group || '', dir: a.dataset.dir || '', cls: String(a.className), text: a.textContent.trim().slice(0, 40) };
  });
  const keys = (action, attr) => page.evaluate(([act, k]) => [...document.querySelectorAll(`[data-action="${act}"]`)]
    .filter((b) => b.getClientRects().length).map((b) => b.dataset[k]), [action, attr]);
  const enterOn = async (sel) => {
    await page.locator(sel).first().focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
  };
  const say = (a) => (a.body ? 'BODY' : `${a.tag}[${a.action}] ${a.id || a.group} "${a.text}"`);
  const bad = [];
  try {
    // Assign: the next row's Assign button (its own if it is still there).
    const funds = await keys('fund', 'id');
    if (funds.length < 2) throw new Error(`fixture: ${funds.length} Assign buttons shown`);
    await enterOn(`#envelope-rows [data-action="fund"][data-id="${funds[0]}"]`);
    let a = await active();
    let want = (await keys('fund', 'id')).includes(funds[0]) ? funds[0] : funds[1];
    if (a.body || a.action !== 'fund' || a.id !== want) bad.push(`Assign: focus on ${say(a)}, expected the Assign button of the next row`);
    // Cover it now: the over-line goes; the Ready to Assign card.
    if ((await keys('cover-all', 'action')).length) {
      await enterOn('#kpis [data-action="cover-all"]');
      a = await active();
      if (a.body || !(a.action === 'cover-all' || /\brta\b/.test(a.cls))) bad.push(`Cover it now: focus on ${say(a)}`);
    } else bad.push('fixture: no "Cover it now"');
    // Fund all: the Ready to Assign card (the button itself while targets still need money).
    if ((await keys('fund-all', 'action')).length) {
      await enterOn('#kpis [data-action="fund-all"]');
      a = await active();
      const still = (await keys('fund-all', 'action')).length > 0;
      if (a.body || !(still ? a.action === 'fund-all' : /\brta\b/.test(a.cls))) bad.push(`Fund all: focus on ${say(a)}`);
    } else bad.push('fixture: no "Fund all"');
    // Hide group: the next group's Hide.
    const groups = await keys('hide-group', 'group');
    if (groups.length < 2) throw new Error(`fixture: ${groups.length} groups`);
    await enterOn(`#envelope-rows [data-action="hide-group"][data-group="${groups[0]}"]`);
    a = await active();
    if (a.body || a.action !== 'hide-group' || a.group !== groups[1]) bad.push(`Hide group: focus on ${say(a)}, expected Hide of ${groups[1]}`);
    // Dismiss the recap (offered in the first ten days of a month): the Envelopes heading.
    if ((await keys('dismiss-recap', 'action')).length) {
      await enterOn('[data-action="dismiss-recap"]');
      a = await active();
      if (a.body || a.tag !== 'H2' || !/Envelopes/.test(a.text)) bad.push(`Dismiss recap: focus on ${say(a)}`);
    }
    // Reorder: the moved item's same arrow, and the move is announced.
    await enterOn('#reorder-btn');
    const envs = await keys('move-env', 'id');
    await enterOn(`#envelope-rows [data-action="move-env"][data-id="${envs[0]}"][data-dir="1"]`);
    a = await active();
    if (a.body || a.action !== 'move-env' || a.id !== envs[0] || a.dir !== '1') bad.push(`Move down: focus on ${say(a)}`);
    let live = await page.evaluate(() => document.getElementById('rta-live').textContent);
    const envName = await page.evaluate((id) => (document.querySelector(`#envelope-rows .env-link[data-id="${id}"]`) || {}).textContent, envs[0]);
    if (!live.includes(envName) || !/2 of \d+/.test(live)) bad.push(`Move down announced "${live}", expected "${envName} … 2 of …"`);
    await enterOn(`#envelope-rows [data-action="move-env"][data-id="${envs[0]}"][data-dir="-1"]`);
    a = await active();
    if (a.body || a.action !== 'move-env' || a.id !== envs[0] || a.dir !== '-1') bad.push(`Move up: focus on ${say(a)}`);
    const shownGroups = await keys('move-group', 'group');
    await enterOn(`#envelope-rows [data-action="move-group"][data-group="${shownGroups[0]}"][data-dir="1"]`);
    a = await active();
    if (a.body || a.action !== 'move-group' || a.group !== shownGroups[0] || a.dir !== '1') bad.push(`Move group down: focus on ${say(a)}`);
    live = await page.evaluate(() => document.getElementById('rta-live').textContent);
    if (!live.includes(shownGroups[0])) bad.push(`Move group announced "${live}"`);
  } finally {
    await savedToMock(page);
    await mock.done();
  }
  if (bad.length) throw new Error(bad.join('; '));
});

// I25: Settings' "Print this month's budget" prints this month's Budget view (Settings itself has
// nothing to print), then goes back to Settings. window.print is stubbed.
check('print-from-settings', async (page, ctx) => {
  if (ctx.view !== 'settings') return;
  await page.evaluate(() => {
    window.__realPrint = window.print;
    window.__printed = null;
    window.print = () => {
      window.__printed = {
        budget: !document.getElementById('view-budget').hidden,
        settings: !document.getElementById('view-settings').hidden,
        title: document.getElementById('print-month').textContent,
        month: document.getElementById('month-label').textContent,
        thisMonth: new Date().toLocaleString(undefined, { month: 'long' }),
        rows: [...document.querySelectorAll('#envelope-rows .env-row')].filter((r) => r.getClientRects().length).length,
      };
    };
  });
  try {
    await page.locator('#view-settings [data-action="print"]').click();
    const p = await page.evaluate(() => window.__printed);
    if (!p) throw new Error('window.print was not called');
    if (!p.budget || p.settings) throw new Error(`printed with Budget ${p.budget ? 'shown' : 'hidden'} and Settings ${p.settings ? 'shown' : 'hidden'}`);
    if (!p.month.includes(p.thisMonth) || !p.title.includes(p.thisMonth)) throw new Error(`printed "${p.title}" / "${p.month}", expected ${p.thisMonth}`);
    if (!p.rows) throw new Error('no envelope rows to print');
    await page.emulateMedia({ media: 'print' });
    const shown = await page.evaluate(() => { const v = document.getElementById('view-budget'); return getComputedStyle(v).display !== 'none' && v.getBoundingClientRect().height > 0; });
    await page.emulateMedia({ media: 'screen' });
    if (!shown) throw new Error('the Budget view is not shown in print media');
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await page.waitForFunction(() => !document.getElementById('view-settings').hidden && document.getElementById('view-budget').hidden, null, { timeout: 3000 })
      .catch(() => { throw new Error('did not go back to Settings after printing'); });
    // A browser that never sends afterprint: once the page is used again (a key, or a click, even
    // a synthetic one), the pending return is dropped, so a later print or afterprint does not
    // jump back to Settings.
    const go = (v) => page.evaluate((x) => { const els = [...document.querySelectorAll(`[data-view="${x}"]`)]; (els.find((e) => e.offsetParent) || els[0]).click(); }, v);
    const where = () => page.evaluate(() => ({ budget: !document.getElementById('view-budget').hidden, settings: !document.getElementById('view-settings').hidden }));
    for (const use of ['a key press', 'clicks']) {
      if ((await where()).budget) await go('settings');
      await page.evaluate(() => { window.__printed = null; });
      await page.locator('#view-settings [data-action="print"]').click();
      if (!await page.evaluate(() => !!window.__printed)) throw new Error('window.print was not called again');
      if (use === 'a key press') await page.keyboard.press('Shift');
      else { await go('reports'); await go('budget'); }
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await page.waitForTimeout(100);
      const v = await where();
      if (!v.budget || v.settings) throw new Error(`a later afterprint went back to Settings after ${use} on the page`);
    }
  } finally {
    await page.evaluate(() => {
      window.print = window.__realPrint;
      if (document.getElementById('view-settings').hidden) {
        const els = [...document.querySelectorAll('[data-view="settings"]')];
        (els.find((e) => e.offsetParent) || els[0]).click();
      }
    });
  }
});

// I13: Assigned + Tab and Assign work out the month's figures once (the redraw), not again for
// the money animation and the overspending check. Saves are intercepted.
check('assign-one-month-view', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  await page.evaluate(() => {
    window.__mv = 0;
    window.__realMV = Budget.monthView;
    Budget.monthView = function (...args) { window.__mv++; return window.__realMV.apply(this, args); };
  });
  try {
    const ids = await page.evaluate(() => [...document.querySelectorAll('#envelope-rows input[data-env]')].filter((i) => i.offsetParent).map((i) => i.dataset.env));
    const input = page.locator(`#envelope-rows input[data-env="${ids[0]}"]`);
    const old = Number(await input.inputValue()) || 0;
    await input.focus();
    await page.keyboard.type((old + 25).toFixed(2));
    await page.evaluate(() => { window.__mv = 0; });
    await page.keyboard.press('Tab');
    await page.waitForFunction((id) => document.activeElement && document.activeElement.dataset.env === id, ids[1], { timeout: 3000 });
    let n = await page.evaluate(() => window.__mv);
    if (n > 1) throw new Error(`Assigned + Tab worked out the month view ${n} times`);
    const fund = page.locator('#envelope-rows [data-action="fund"]').first();
    if (await fund.count()) {
      await page.evaluate(() => { window.__mv = 0; });
      await fund.click();
      n = await page.evaluate(() => window.__mv);
      if (n > 1) throw new Error(`Assign worked out the month view ${n} times`);
    }
  } finally {
    await page.evaluate(() => { Budget.monthView = window.__realMV; });
    await savedToMock(page);
    await mock.done();
  }
});

// Final review M-4: the Goals page and the budget's goal card work out every goal's status in one
// B.goalStatuses call per draw (one ledger index), never goalStatus once per goal, with the same
// results as goalStatus gives each goal.
check('goal-statuses-once', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  await page.evaluate(() => {
    window.__gs = { one: 0, many: [], diff: [] };
    window.__realGS = Budget.goalStatus;
    window.__realGSS = Budget.goalStatuses;
    Budget.goalStatus = function (...a) { window.__gs.one++; return window.__realGS.apply(this, a); };
    Budget.goalStatuses = function (b, goals, month, hm) {
      const got = window.__realGSS.call(this, b, goals, month, hm);
      const each = goals.map((g) => window.__realGS.call(this, b, g, month, hm));
      window.__gs.many.push({ goals: goals.length, hm: hm || 12 });
      goals.forEach((g, i) => { if (JSON.stringify(got[i]) !== JSON.stringify(each[i])) window.__gs.diff.push(`${g.name} (${hm || 12} months)`); });
      return got;
    };
  });
  const go = (v) => page.evaluate((x) => { const els = [...document.querySelectorAll(`[data-view="${x}"]`)]; (els.find((e) => e.offsetParent) || els[0]).click(); }, v);
  const take = () => page.evaluate(() => { const r = window.__gs; window.__gs = { one: 0, many: [], diff: [] }; return r; });
  const bad = [];
  try {
    await take();
    for (const [view, hm] of [['goals', 12], ['budget', 2]]) {
      await go(view);
      await page.waitForFunction((x) => !document.getElementById(`view-${x}`).hidden, view, { timeout: 3000 });
      await page.waitForTimeout(150);
      const r = await take();
      const calls = r.many.filter((c) => c.hm === hm);
      if (r.one) bad.push(`${view}: goalStatus was called ${r.one} times`);
      if (calls.length !== 1) bad.push(`${view}: ${calls.length} goalStatuses calls for ${hm} months, expected 1`);
      else if (calls[0].goals < 2) bad.push(`fixture: ${view} has ${calls[0].goals} goals`);
      if (r.diff.length) bad.push(`${view}: goalStatuses differs from goalStatus for ${r.diff.join(', ')}`);
    }
    const cards = await page.evaluate(() => document.getElementById('side-goal').textContent.trim());
    if (!/Goal ·/.test(cards)) bad.push('the budget page shows no goal card');
  } finally {
    await page.evaluate(() => { Budget.goalStatus = window.__realGS; Budget.goalStatuses = window.__realGSS; });
  }
  if (bad.length) throw new Error(bad.join('; '));
});

// I30 review: a mouse click or tap on Assign or Hide never leaves (invisible) focus on another
// envelope's Assign or another group's Hide, so a following Space (to scroll) or Enter changes
// nothing else. Saves are intercepted.
check('click-then-space-safe', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.theme !== 'light') return;
  const mock = await mockCompany(page);
  const keys = (action, attr) => page.evaluate(([act, k]) => [...document.querySelectorAll(`[data-action="${act}"]`)]
    .filter((b) => b.getClientRects().length).map((b) => b.dataset[k]), [action, attr]);
  const assigned = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#envelope-rows input[data-env]')].map((i) => [i.dataset.env, i.value])));
  // An action button other than the one clicked, if focus is on one.
  const strayFocus = (same) => page.evaluate((s) => {
    const a = document.activeElement;
    if (!a || !a.dataset || !a.dataset.action || a.dataset.action === 'select-envelope') return '';
    return (a.dataset.id || a.dataset.group) === s ? '' : `${a.dataset.action} ${a.dataset.id || a.dataset.group} "${a.textContent.trim()}"`;
  }, same);
  const bad = [];
  try {
    const funds = await keys('fund', 'id');
    if (funds.length < 2) throw new Error(`fixture: ${funds.length} Assign buttons shown`);
    const before = await assigned();
    await page.locator(`#envelope-rows [data-action="fund"][data-id="${funds[0]}"]`).click();
    await page.waitForTimeout(150);
    let stray = await strayFocus(funds[0]);
    if (stray) bad.push(`after a click on Assign focus is on ${stray}`);
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    const after = await assigned();
    const changed = Object.keys(after).filter((id) => id !== funds[0] && after[id] !== before[id]);
    if (changed.length) bad.push(`click on Assign then Space changed ${changed.length} other envelope(s)`);
    const groups = await keys('hide-group', 'group');
    if (groups.length < 2) throw new Error(`fixture: ${groups.length} groups`);
    await page.locator(`#envelope-rows [data-action="hide-group"][data-group="${groups[0]}"]`).click();
    await page.waitForTimeout(150);
    stray = await strayFocus(groups[0]);
    if (stray) bad.push(`after a click on Hide focus is on ${stray}`);
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    const left = await keys('hide-group', 'group');
    if (left.join('|') !== groups.slice(1).join('|')) bad.push(`click on Hide ${groups[0]} then Space: groups ${groups.join(', ')} -> ${left.join(', ')}`);
  } finally {
    await savedToMock(page);
    await mock.done();
  }
  if (bad.length) throw new Error(bad.join('; '));
});

// I30 / A11Y-1: Sync now is busy, not disabled, while the sync runs, so the keyboard focus stays
// on it (Company header, Settings and the empty state's button), and pressing it again sends nothing.
check('company-sync-keeps-focus', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  await withCompany(page, ctx, {}, async (st) => {
    st.slowSync = true;
    st.syncMs = 1500;
    const posts = () => st.requests.filter((q) => q.method === 'POST' && q.path === '/api/crm/sync').length;
    const state = (sel) => page.evaluate((s) => {
      const b = document.querySelector(s);
      const a = document.activeElement;
      return { text: b ? b.textContent.trim() : null, aria: b && b.getAttribute('aria-disabled'), disabled: !!(b && b.disabled), focused: !!b && a === b,
        pointer: b ? getComputedStyle(b).pointerEvents : null,
        active: a ? `${a.tagName.toLowerCase()}${a.id ? `#${a.id}` : ''}${a.dataset && a.dataset.action ? `[${a.dataset.action}]` : ''}` : '' };
    }, sel);
    const run = async (where, sel) => {
      await page.focus(sel);
      const before = posts();
      await page.keyboard.press('Enter');
      await page.waitForFunction((s) => { const b = document.querySelector(s); return !!b && /Syncing/.test(b.textContent); }, sel, { timeout: 3000 })
        .catch(() => { throw new Error(`${where}: no "Syncing…" state`); });
      const busy = await state(sel);
      if (busy.disabled || busy.aria !== 'true') throw new Error(`${where}: while syncing the button is ${JSON.stringify(busy)}`);
      // Busy, it still takes the pointer (a click focuses it); it has no hover or press look
      // (company-busy-button-keeps-pointer checks that, Classic's press offset included).
      if (busy.pointer === 'none') throw new Error(`${where}: the busy button does not take the pointer, so a click drops the focus`);
      if (!busy.focused) throw new Error(`${where}: the focus moved to ${busy.active || 'nothing'} while syncing`);
      await page.keyboard.press('Enter'); // ignored while the sync runs
      await page.waitForTimeout(250);
      if (posts() !== before + 1) throw new Error(`${where}: ${posts() - before} syncs sent, expected 1`);
      await page.waitForFunction((s) => { const b = document.querySelector(s); return !!b && b.textContent.trim() === 'Sync now' && b.getAttribute('aria-disabled') !== 'true'; }, sel, { timeout: 8000 })
        .catch(async () => { throw new Error(`${where}: Sync now did not come back: ${JSON.stringify(await state(sel))}`); });
      await page.waitForTimeout(300); // the documents are fetched again
      const idle = await state(sel);
      if (!idle.focused) throw new Error(`${where}: the focus moved to ${idle.active || 'nothing'} after the sync`);
      if (idle.pointer === 'none') throw new Error(`${where}: Sync now cannot be clicked after the sync`);
    };
    await coOpen(page, 'company');
    await coState(page, 'ready');
    await run('Company', '#co-sync-btn');
    await coOpen(page, 'settings');
    await coCrmShown(page, /Connected/);
    await run('Settings', '#crm-sync');
    // Connected, nothing fetched yet: the empty state has its own Sync now, drawn again as it changes.
    st.crm = coStatus({ documentCount: 0, lastSyncAt: null, health: null });
    st.docs = [];
    await st.reload();
    await coOpen(page, 'company');
    await coState(page, 'empty');
    await run('Company (no documents yet)', '#co-message [data-action="crm-sync"]');
  });
});

// I9 / VS-15: after the CRM address changes, nothing from the previous CRM is shown: not its
// documents (the server keeps none, batch SERVER), the ticks of its sources, nor its last sync.
check('company-crm-change-clears-old', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  await withCompany(page, ctx, {}, async (st) => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    await coOpen(page, 'settings');
    await coCrmShown(page, /last sync 4 minutes ago · 15 documents/);
    if (!/✓/.test(await coText(page, '#crm-health') || '')) throw new Error('fixture: the first CRM shows no sources');
    // The new address cannot be reached. As the server does, a failed sync leaves the last sync unset.
    const ERR = 'Could not reach the CRM (ECONNREFUSED).';
    const isSync = (u) => u.pathname === '/api/crm/sync';
    const failSync = (route) => {
      st.requests.push({ method: 'POST', path: '/api/crm/sync' });
      st.crm = { ...st.crm, lastError: ERR, healthError: ERR };
      return coJson(route, st.crm);
    };
    await page.route(isSync, failSync);
    try {
      st.docs = [];
      st.financeDelay = 1500;
      await page.fill('#crm-url', 'http://crm-novo.example.test:9090');
      await page.fill('#crm-token', 'fict-Tok3n-novo-7Rp');
      await page.click('#crm-save');
      await coCrmShown(page, /crm-novo\.example\.test:9090 · not synced yet · 0 documents/);
      await page.waitForFunction(() => { const e = document.getElementById('crm-error'); return !!e && !e.hidden && /ECONNREFUSED/.test(e.textContent); }, null, { timeout: 4000 })
        .catch(() => { throw new Error('the failed sync is not shown'); });
      const health = await coText(page, '#crm-health') || '';
      if (/✓|synced/.test(health)) throw new Error(`Settings still shows the previous CRM's sources: "${health}"`);
      // The Company page never shows the previous CRM's documents, not even while the new ones load.
      await coOpen(page, 'company');
      const t0 = Date.now();
      for (;;) {
        const s = await page.evaluate(() => ({ state: document.getElementById('view-company').dataset.state,
          rows: document.querySelectorAll('#co-owed tbody tr').length, body: !document.getElementById('company-body').hidden }));
        if (s.state === 'ready' || (s.body && s.rows)) throw new Error(`the previous CRM's documents are shown: ${JSON.stringify(s)}`);
        if (s.state === 'error' || Date.now() - t0 > 4000) break;
        await page.waitForTimeout(50);
      }
      await coState(page, 'error');
      const line = await coText(page, '#co-sync-line');
      if (line !== 'Not synced yet · 0 documents') throw new Error(`Company sync line "${line}"`);
      const alert = await coText(page, '#co-alert');
      if (!/ECONNREFUSED/.test(alert || '') || /fetched before/.test(alert)) throw new Error(`Company alert "${alert}"`);
    } finally {
      await page.unroute(isSync, failSync);
    }
  });
});

// I10: an open credit note is taken off the same client's open invoices, earliest due first (the
// CRM does not say which invoice it belongs to), and the page says so.
check('company-credit-notes-shown', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width === 1000) return;
  const docs = coDocs();
  const ft = docs.find((d) => d.id === 'moloni:FT 26/250');
  docs.push({ ...ft, id: 'moloni:NC 26/13', kind: 'sale_credit_note', number: 'NC 26/13', date: coDay(0), due_date: null,
    net: 20000, vat: [{ rate: 23, base: 20000, amount: 4600 }], total: 24600, status: 'open', url: null });
  await withCompany(page, ctx, { docs }, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const r = await page.evaluate(() => {
      const t = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
      const row = [...document.querySelectorAll('#co-owed tbody tr')].find((tr) => /FT 26\/250/.test(t(tr.querySelector('.co-num'))));
      return {
        total: t(document.getElementById('co-owed-total')), late: t(document.querySelector('#co-owed .co-foot-late')),
        out: t(row && row.querySelector('.co-out')), vat: t(row && row.querySelector('.co-vat')),
        note: t(document.querySelector('#co-owed .co-credit-note')),
        rows: document.querySelectorAll('#co-owed tbody tr').length,
        bills: t(document.querySelector('#co-bills .co-credit-note')),
      };
    });
    // Owed: 4,597.00 less 246.00 = 4,351.00. FT 26/250 (1,230.00, 20 days overdue) is now 984.00, so 1,353.00 is overdue;
    // its IVA column shows the IVA in what is still owed: 230.00 × 984 / 1,230 = 184.00.
    const m = async (c) => coMoney(page, c);
    if (!r.total.includes(await m(435100))) throw new Error(`Owed total "${r.total}", expected ${await m(435100)}`);
    if (!r.late.includes(await m(135300))) throw new Error(`overdue "${r.late}", expected ${await m(135300)}`);
    if (r.rows !== 5) throw new Error(`Owed to you has ${r.rows} rows, expected 5`);
    if (!r.out.startsWith(await m(98400)) || !r.out.includes(`less ${await m(24600)} credit note NC 26/13`)) throw new Error(`FT 26/250 reads "${r.out}"`);
    if (r.vat !== await m(18400)) throw new Error(`FT 26/250 IVA "${r.vat}", expected ${await m(18400)}`);
    if (!r.note.includes(`Open credit notes (${await m(24600)})`) || !/same client's open invoices, earliest due first/.test(r.note)) throw new Error(`note "${r.note}"`);
    if (r.bills) throw new Error(`Bills to pay mentions credit notes: "${r.bills}"`);
    await page.locator('#co-owed').screenshot({ path: path.join(SHOTS, `company-credit-note-${ctx.width}.png`) });
  });
});

// I8: an earlier return counts as paid once the IVA envelope has spent its amount after that period
// ended; the page says so and stops asking to set it aside.
check('company-iva-paid-period', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const budget = coBudget();
  const iva = budget.envelopes.find((e) => /IVA a entregar/.test(e.name));
  const acct = budget.accounts[0];
  const B = require('../src/budget.js');
  // Last month's return: 92.00 charged less the 23.00 credit carried in from the month before = 69.00, paid today.
  B.addTransaction(budget, { kind: 'spend', date: coDay(0), payee: 'Autoridade Tributária', amount: 6900, envelopeId: iva.id, accountId: acct.id });
  await withCompany(page, ctx, { docs: coDocs({ earlier: true }), budget: JSON.parse(JSON.stringify(budget)) }, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    await page.click('#co-iva [data-action="co-iva-period"][data-period="month"]');
    await page.waitForFunction(() => /this month/.test(document.getElementById('co-iva-h').textContent), null, { timeout: 3000 });
    const r = await page.evaluate(() => {
      const t = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
      const tile = [...document.querySelectorAll('#co-kpis .co-kpi')].find((k) => /IVA/.test(t(k.querySelector('.co-kpi-label'))));
      return { value: t(tile && tile.querySelector('.co-kpi-value')), more: t(document.getElementById('co-iva-more')), aside: t(document.getElementById('co-iva-aside')) };
    });
    const m = async (c) => coMoney(page, c);
    if (!new RegExp(`: ${(await m(6900)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} paid from 🧾 IVA a entregar on .+ ✓`).test(r.more)) throw new Error(`no paid line: "${r.more}"`);
    if (/still due|if not paid yet/.test(r.more)) throw new Error(`the paid return is still asked for: "${r.more}"`);
    if (r.value !== await m(62100)) throw new Error(`tile shows ${r.value}, expected ${await m(62100)}`);
    // 621.00 to pay; the envelope holds 300.00 less the 69.00 paid = 231.00.
    if (!r.aside.startsWith(`Set aside ${await m(39000)} more`)) throw new Error(`aside "${r.aside}"`);
  });

  // Review round 1: the same envelope paid 300.00 to Segurança Social instead (not the return's
  // amount, so nothing counts as paid), and a return a few months back is past its payment date
  // with no payment seen: it is listed as overdue and counted, inside the IVA section.
  const F = require('../src/finance.js');
  const T = coDay(0);
  const payments = [{ date: T, amount: 30000 }];
  let docs = null;
  let want = null;
  for (const k of [3, 4]) {
    const d = `${B.shiftMonth(T.slice(0, 7), -k)}-15`;
    const list = [...coDocs({ earlier: true }), { ...coDocs()[5], id: 'moloni:FT 26/280', number: 'FT 26/280', party: { name: 'Cliente Antigo Lda', nif: '500000007', country: 'PT' },
      date: d, due_date: d, net: 20000, vat: [{ rate: 23, base: 20000, amount: 4600 }], total: 24600, status: 'paid', paid_amount: 24600, paid_at: d }];
    const r = F.ivaPeriod(list, { period: 'month', today: T, payments });
    const late = r.previous.find((p) => p.overdue);
    if (late) { docs = list; want = { late, totalDue: r.totalDue, unpaid: r.previous.filter((p) => p.payment > 0 && !p.overdue && !p.paid) }; break; }
  }
  if (!docs) throw new Error('fixture: no overdue return three or four months back');
  if (want.late.payment !== 4600 || want.totalDue !== 4600 + 6900 + 62100) throw new Error(`fixture: ${JSON.stringify(want)}`);
  const other = coBudget();
  const env = other.envelopes.find((e) => /IVA a entregar/.test(e.name));
  B.addTransaction(other, { kind: 'spend', date: T, payee: 'Segurança Social', amount: 30000, envelopeId: env.id, accountId: other.accounts[0].id });
  await withCompany(page, ctx, { docs, budget: JSON.parse(JSON.stringify(other)) }, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    await page.click('#co-iva [data-action="co-iva-period"][data-period="month"]');
    await page.waitForFunction(() => /this month/.test(document.getElementById('co-iva-h').textContent), null, { timeout: 3000 });
    const r = await page.evaluate(([late, total]) => {
      const t = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
      const eur = (c) => Budget.formatMoney(c, 'EUR');
      const fmtDate = (d) => { const [y, mo, day] = d.split('-').map(Number); const o = { day: 'numeric', month: 'short' }; if (y !== new Date().getFullYear()) o.year = 'numeric'; return new Date(y, mo - 1, day).toLocaleDateString(undefined, o); };
      const name = (start) => { const [y, mo] = start.split('-').map(Number); return new Date(y, mo - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' }); };
      const tile = [...document.querySelectorAll('#co-kpis .co-kpi')].find((k) => /IVA/.test(t(k.querySelector('.co-kpi-label'))));
      const iva = document.getElementById('co-iva');
      return {
        value: t(tile && tile.querySelector('.co-kpi-value')), sub: t(tile && tile.querySelector('.co-kpi-sub')),
        more: t(document.getElementById('co-iva-more')), aside: t(document.getElementById('co-iva-aside')),
        inIva: !!iva.querySelector('.co-prev-late'),
        want: {
          line: `Overdue: ${eur(late.payment)} for ${name(late.start)} was due ${fmtDate(late.paymentDeadline)}, if not paid yet. Envelo looks for one payment of exactly ${eur(late.payment)} from 🧾 IVA a entregar by ${fmtDate(late.countsUntil)}.`,
          sub: `${eur(late.payment)} was due ${fmtDate(late.paymentDeadline)}`, value: eur(total),
        },
      };
    }, [want.late, want.totalDue]);
    const m = async (c) => coMoney(page, c);
    if (/paid from/.test(r.more)) throw new Error(`Segurança Social's payment counted as IVA: "${r.more}"`);
    if (!r.more.includes(r.want.line) || !r.inIva) throw new Error(`no overdue line "${r.want.line}" in "${r.more}"`);
    if (!/still due for .+, if not paid yet/.test(r.more)) throw new Error(`last month's return is not asked for: "${r.more}"`);
    if (r.value !== r.want.value) throw new Error(`tile shows ${r.value}, expected ${r.want.value}`);
    if (!r.sub.startsWith(r.want.sub)) throw new Error(`tile says "${r.sub}", expected it to start "${r.want.sub}"`);
    // 736.00 to pay; the envelope's 300.00 went to Segurança Social.
    if (!r.aside.startsWith(`Set aside ${await m(want.totalDue)} more`) || !/if not paid yet/.test(r.aside)) throw new Error(`aside "${r.aside}"`);
    await page.locator('#co-iva').screenshot({ path: path.join(SHOTS, 'company-iva-overdue.png') });
    await page.locator('#co-kpis').screenshot({ path: path.join(SHOTS, 'company-kpis-overdue.png') });
  });
});

// Review round 2: the IVA tile's lines stay inside the tile, one item per line. On 20 January (so an
// overdue date carries its year) with big amounts, by month and by quarter, at every width down to
// 320 px, in both styles and themes. A page of its own, with the clock fixed on that day.
// Round 3: also in en-GB and pt-PT, and every tile's amount stays on one line (never "€17,851.8 / 2").
check('company-iva-tile-fits', async (page, ctx) => {
  if (ctx.view !== 'settings') return;
  const doc = (n, date, vat) => {
    const net = Math.round(vat / 0.23);
    return { id: `moloni:FT ${n}`, source: 'moloni', kind: 'sale_invoice', number: `FT ${n}`, date, due_date: date,
      party: { name: 'Cliente Exemplo Lda', nif: '500000009', country: 'PT' }, currency: 'EUR', net, vat: [{ rate: 23, base: net, amount: vat }],
      total: net + vat, status: 'paid', paid_amount: net + vat, paid_at: date, updated_at: `${date}T09:00:00Z`, url: null };
  };
  // September 2026's 12,345.67 (due 25 Nov 2026) and October's 2,839.50 (due 28 Dec 2026) are overdue;
  // November, December and January so far are still to pay. By quarter, Q3 2026 is the overdue one.
  const today = '2027-01-20';
  const docs = [doc('26/901', '2026-09-15', 1234567), doc('26/902', '2026-10-15', 283950), doc('26/903', '2026-11-15', 154321),
    doc('26/904', '2026-12-15', 99999), doc('27/1', '2027-01-10', 12345)];
  for (const locale of [null, 'en-GB', 'pt-PT']) {
    // A context of its own (en-US, else that locale) with the same sign-in, style and theme: the
    // fixed clock below stays in it, so later checks on the page's context see today's date.
    const other = await page.context().browser().newContext({ viewport: { width: ctx.width, height: 900 }, deviceScaleFactor: DSF, ...(locale ? { locale } : {}) });
    await other.addCookies(await page.context().cookies());
    await other.addInitScript(([st, th]) => { try { localStorage.setItem('envelo.style', st); localStorage.setItem('envelo.theme', th); } catch { /* ignore */ } }, [ctx.style, ctx.theme]);
    const p2 = await other.newPage();
    const errors = [];
    p2.on('pageerror', (e) => errors.push(e.message));
    try {
      await p2.clock.setFixedTime(new Date(`${today}T12:00:00`));
      await p2.goto(page.url());
      await p2.waitForSelector('#app:not([hidden])', { timeout: 5000 });
      await withCompany(p2, ctx, { docs }, async () => {
        await coOpen(p2, 'company');
        await coState(p2, 'ready');
        for (const [period, late] of [['month', 2], ['quarter', 1]]) {
          await p2.click(`#co-iva [data-action="co-iva-period"][data-period="${period}"]`);
          await p2.waitForFunction((p) => new RegExp(`this ${p}`).test(document.getElementById('co-iva-h').textContent), period, { timeout: 3000 });
          for (const w of ctx.width === 390 ? [390, 360, 320] : [ctx.width]) {
            await p2.setViewportSize({ width: w, height: 900 });
            await p2.evaluate(() => document.fonts.ready);
            await p2.waitForTimeout(80);
            const r = await p2.evaluate(([list, day, per]) => {
              const out = [];
              // Every piece of text inside the box's content area (1 px of rounding), and nothing to scroll.
              const inside = (box, what) => {
                const b = box.getBoundingClientRect();
                const cs = getComputedStyle(box);
                const left = b.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft) - 1;
                const right = b.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight) + 1;
                const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
                for (let n = walk.nextNode(); n; n = walk.nextNode()) {
                  if (!n.textContent.trim() || n.parentElement.closest('select')) continue;
                  const range = document.createRange();
                  range.selectNodeContents(n);
                  for (const q of range.getClientRects()) {
                    if (q.width > 0 && (q.left < left || q.right > right)) out.push(`${what}: "${n.textContent.trim()}" at ${Math.round(q.left)}-${Math.round(q.right)}, box ${Math.round(left)}-${Math.round(right)}`);
                  }
                }
                if (box.scrollWidth > box.clientWidth + 1) out.push(`${what} scrolls: ${box.scrollWidth} > ${box.clientWidth}`);
              };
              const tiles = [...document.querySelectorAll('#co-kpis .co-kpi')];
              for (const k of tiles) inside(k, `tile "${k.querySelector('.co-kpi-label').textContent}"`);
              for (const el of document.querySelectorAll('#co-iva .co-prev, #co-iva-aside')) inside(el, `IVA "${el.textContent.trim().slice(0, 30)}"`);
              // Each tile's amount on one line: no taller than one line box.
              const split = tiles.map((k) => k.querySelector('.co-kpi-value'))
                .filter((v) => v.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(v).lineHeight))
                .map((v) => `"${v.textContent.trim()}" is ${Math.round(v.getBoundingClientRect().height)}px tall at ${getComputedStyle(v).fontSize}`);
              // What the tile should say: each return's amount and date on a line of its own.
              const iva = Finance.ivaPeriod(list, { period: per, today: day, payments: [] });
              const eur = (c) => Budget.formatMoney(c, 'EUR');
              const fmtDate = (d) => { const [y, mo, dd] = d.split('-').map(Number); const o = { day: 'numeric', month: 'short' }; if (y !== new Date().getFullYear()) o.year = 'numeric'; return new Date(y, mo - 1, dd).toLocaleDateString(undefined, o); };
              const byDate = new Map();
              for (const p of iva.toPay) byDate.set(p.paymentDeadline, (byDate.get(p.paymentDeadline) || 0) + p.amount);
              const dates = [...byDate.keys()].sort();
              const tile = tiles.find((k) => /IVA/.test(k.querySelector('.co-kpi-label').textContent));
              const sub = tile.querySelector('.co-kpi-sub');
              return {
                out, split, html: sub.innerHTML, text: sub.textContent.replace(/\s+/g, ' ').trim(), dates: dates.length,
                want: dates.map((d) => `${eur(byDate.get(d))} ${d < day ? 'was due' : 'by'} ${fmtDate(d)}`).join(' ').replace(/\s+/g, ' '),
                value: tile.querySelector('.co-kpi-value').textContent.replace(/\s+/g, ' ').trim(), wantValue: eur(iva.totalDue).replace(/\s+/g, ' '),
                year: dates.filter((d) => d < day).every((d) => fmtDate(d).includes(d.slice(0, 4))),
                late: document.querySelectorAll('#co-iva .co-prev-late').length,
                pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              };
            }, [docs, today, period]);
            const tag = `${locale || 'en-US'}, ${period} at ${w}px`;
            if (r.late !== late || !r.year) throw new Error(`fixture (${tag}): ${r.late} overdue lines, dates with their year: ${r.year}`);
            if (r.out.length) throw new Error(`${tag}: ${r.out.slice(0, 4).join(' | ')}`);
            if (r.pageScroll > 0) throw new Error(`${tag}: the page scrolls sideways by ${r.pageScroll}px`);
            if (r.split.length) throw new Error(`${tag}: an amount breaks across lines: ${r.split.join(' | ')}`);
            if (r.value !== r.wantValue) throw new Error(`${tag}: tile shows ${r.value}, expected ${r.wantValue}`);
            if (r.text !== r.want) throw new Error(`${tag}: tile says "${r.text}", expected "${r.want}"`);
            if (/·/.test(r.html) || (r.html.match(/class="co-kpi-line"/g) || []).length !== r.dates) throw new Error(`${tag}: not one item per line: "${r.html}"`);
            if (period === 'month' && w <= 390) await p2.locator('#co-kpis').screenshot({ path: path.join(SHOTS, `company-iva-tile-${ctx.style}-${ctx.theme}-${w}${locale ? `-${locale}` : ''}.png`) });
          }
        }
      });
      if (errors.length) throw new Error(`page errors: ${errors.join(' | ')}`);
    } finally {
      await p2.close();
      await other.close();
    }
  }
});

// Review round 3: the overdue line is hedged and says what clears it: the payment Envelo looks for,
// or a payment of exactly its amount that may be it but did not count. On 10 Jan 2027 (fixed clock):
// Q3 2026's 1,000.00 was paid on 5 Jan, after its 25 Dec cut-off; and by month, October's 100.00
// payment on 20 Dec went to September, the oldest return it fits.
check('company-iva-overdue-says-why', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.theme !== 'light' || ctx.width === 1000) return;
  const B = require('../src/budget.js');
  const doc = (n, date, vat) => {
    const net = Math.round(vat / 0.23);
    return { id: `moloni:FT ${n}`, source: 'moloni', kind: 'sale_invoice', number: `FT ${n}`, date, due_date: date,
      party: { name: 'Cliente Exemplo Lda', nif: '500000009', country: 'PT' }, currency: 'EUR', net, vat: [{ rate: 23, base: net, amount: vat }],
      total: net + vat, status: 'paid', paid_amount: net + vat, paid_at: date, updated_at: `${date}T09:00:00Z`, url: null };
  };
  const today = '2027-01-10';
  const cases = [
    { period: 'quarter', docs: [doc('26/950', '2026-08-10', 100000)], paid: [['2027-01-05', 100000]], start: '2026-07-01' },
    { period: 'month', docs: [doc('26/951', '2026-09-05', 10000), doc('26/952', '2026-10-05', 10000)], paid: [['2026-12-20', 10000]], start: '2026-10-01' },
  ];
  // A context of its own: the fixed clock stays in it (later checks on the page's context see today's date).
  const other = await page.context().browser().newContext({ viewport: { width: ctx.width, height: 900 }, deviceScaleFactor: DSF });
  await other.addCookies(await page.context().cookies());
  await other.addInitScript(([st, th]) => { try { localStorage.setItem('envelo.style', st); localStorage.setItem('envelo.theme', th); } catch { /* ignore */ } }, [ctx.style, ctx.theme]);
  const p2 = await other.newPage();
  const errors = [];
  p2.on('pageerror', (e) => errors.push(e.message));
  try {
    await p2.clock.setFixedTime(new Date(`${today}T12:00:00`));
    await p2.goto(page.url());
    await p2.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    for (const c of cases) {
      const budget = coBudget();
      const env = budget.envelopes.find((e) => /IVA a entregar/.test(e.name));
      for (const [date, amount] of c.paid) B.addTransaction(budget, { kind: 'spend', date, payee: 'Autoridade Tributária', amount, envelopeId: env.id, accountId: budget.accounts[0].id });
      await withCompany(p2, ctx, { docs: c.docs, budget: JSON.parse(JSON.stringify(budget)) }, async () => {
        await coOpen(p2, 'company');
        await coState(p2, 'ready');
        await p2.click(`#co-iva [data-action="co-iva-period"][data-period="${c.period}"]`);
        await p2.waitForFunction((p) => new RegExp(`this ${p}`).test(document.getElementById('co-iva-h').textContent), c.period, { timeout: 3000 });
        const r = await p2.evaluate(([cs, day]) => {
          const t = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
          const eur = (x) => Budget.formatMoney(x, 'EUR');
          const fmtDate = (d) => { const [y, mo, dd] = d.split('-').map(Number); const o = { day: 'numeric', month: 'short' }; if (y !== new Date().getFullYear()) o.year = 'numeric'; return new Date(y, mo - 1, dd).toLocaleDateString(undefined, o); };
          const name = (s, e) => { const [y, m] = s.split('-').map(Number); return s.slice(0, 7) === e.slice(0, 7) ? new Date(y, m - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' }) : `Q${Math.floor((m - 1) / 3) + 1} ${y}`; };
          const iva = Finance.ivaPeriod(cs.docs, { period: cs.period, today: day, payments: cs.paid.map(([date, amount]) => ({ date, amount })) });
          const p = iva.previous.find((x) => x.start === cs.start);
          const same = p && p.samePayment;
          const why = !same ? '' : same.takenBy ? `it was counted for ${name(same.takenBy.start, same.takenBy.end)}.` : `only payments up to ${fmtDate(p.countsUntil)} count.`;
          return {
            lines: [...document.querySelectorAll('#co-iva .co-prev-late')].map(t), row: p,
            want: p && same ? `Overdue: ${eur(p.payment)} for ${name(p.start, p.end)} was due ${fmtDate(p.paymentDeadline)}, if not paid yet. The ${eur(p.payment)} paid on ${fmtDate(same.date)} may be this one; ${why}` : null,
            total: t(document.querySelector('#co-iva-more [data-k="total"]')), totalDue: eur(iva.totalDue),
          };
        }, [c, today]);
        if (!r.want) throw new Error(`fixture (${c.period}): ${JSON.stringify(r.row)}`);
        if (r.lines.length !== 1 || r.lines[0] !== r.want) throw new Error(`${c.period}: overdue line ${JSON.stringify(r.lines)}, expected "${r.want}"`);
        if (/seen yet/.test(r.lines[0])) throw new Error(`${c.period}: says nothing was seen: "${r.lines[0]}"`);
        if (!r.total.startsWith(`${r.totalDue} to pay in all`)) throw new Error(`${c.period}: "${r.total}", expected ${r.totalDue} to pay (still counted)`);
        if (ctx.width === 390) await p2.locator('#co-iva').screenshot({ path: path.join(SHOTS, `company-iva-overdue-why-${c.period}-${ctx.style}.png`) });
      });
    }
    if (errors.length) throw new Error(`page errors: ${errors.join(' | ')}`);
  } finally {
    await p2.close();
    await other.close();
  }
});

// ---- runner ----

// 0.4.1 CSS-STUDIO: every text input shows a focus indicator (outline, ring or border change) that stands
// 3:1 from the surface behind it. Budget, accounts, one register, Transactions, Payees, Shared, the bank-file
// and Reconcile dialogs.
check('inputs-show-focus', async (page, ctx) => {
  if (ctx.style !== 'studio') return;
  const scan = async (scope, label) => {
    await page.keyboard.press('Shift');
    const n = await page.evaluate((sc) => {
      const els = [...document.querySelectorAll(`${sc} input`)].filter((e) => !/^(checkbox|radio|file|hidden|range|button|submit)$/.test(e.type) && e.getClientRects().length && !e.disabled);
      els.forEach((e, i) => e.setAttribute('data-ifx', i));
      return els.length;
    }, scope);
    const bad = [];
    for (let i = 0; i < Math.min(n, 12); i++) {
      const sel = `${scope} input[data-ifx="${i}"]`;
      const read = () => page.evaluate(([s, f]) => {
        const el = document.querySelector(s);
        const ratio = new Function(`return (${f})()`)();
        const cs = getComputedStyle(el);
        let q = el.parentElement; let surf = 'rgb(255, 255, 255)';
        while (q) { const b = getComputedStyle(q).backgroundColor; if (!/rgba\(.*, 0\)$/.test(b) && b !== 'transparent') { surf = b; break; } q = q.parentElement; }
        const shadow = cs.boxShadow === 'none' ? null : (cs.boxShadow.match(/rgba?\([^)]*\)/) || [null])[0];
        const ring = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 ? cs.outlineColor : null;
        return { ring, shadow, border: cs.borderTopColor, surf, ringR: ring ? ratio(ring, surf) : 0, shadowR: shadow ? ratio(shadow, surf) : 0, borderR: ratio(cs.borderTopColor, surf) };
      }, [sel, contrastFn.toString()]);
      await page.locator(sel).first().evaluate((e) => e.blur());
      const before = await read();
      await page.locator(sel).first().focus();
      await page.waitForTimeout(260);
      const after = await read();
      const changed = after.ring !== before.ring || after.shadow !== before.shadow || after.border !== before.border;
      const best = Math.max(after.ringR, after.shadowR, after.borderR);
      if (!changed || best < 3) bad.push(`${label} input #${i}: changed=${changed} best ${best.toFixed(2)} ${JSON.stringify(after)}`);
      await page.locator(sel).first().evaluate((e) => e.blur());
    }
    await page.evaluate((sc) => document.querySelectorAll(`${sc} input[data-ifx]`).forEach((e) => e.removeAttribute('data-ifx')), scope);
    return bad;
  };
  const out = [];
  if (['budget', 'accounts', 'search', 'payees', 'shared', 'goals', 'loans'].includes(ctx.view)) out.push(...await scan(`#view-${ctx.view}`, ctx.view));
  if (ctx.view === 'accounts') {
    await page.evaluate(() => document.querySelector('#view-accounts [data-action="bank-import"]').click());
    await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
    await page.setInputFiles('#csv-file', { name: 'bank.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV_SAMPLE) });
    await page.waitForSelector('#csv-dialog .csv-preview', { timeout: 3000 });
    out.push(...await scan('#csv-dialog', 'csv-dialog'));
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await page.evaluate(() => document.querySelector('#view-accounts [data-action="open-account"]').click());
    await page.waitForFunction(() => !document.getElementById('view-account').hidden, null, { timeout: 3000 });
    out.push(...await scan('#view-account', 'account'));
    await page.evaluate(() => document.querySelector('#acct-reconcile, [data-action="reconcile"]').click());
    await page.waitForSelector('#reconcile-dialog[open]', { timeout: 3000 });
    out.push(...await scan('#reconcile-dialog', 'reconcile-dialog'));
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await page.evaluate(() => document.querySelector('[data-action="back-to-accounts"]').click());
    await page.waitForFunction(() => !document.getElementById('view-accounts').hidden, null, { timeout: 3000 });
  }
  if (out.length) throw new Error(out.join('; '));
});

// ---- 0.4.1 APP-CORE: saving state, session end, history, toast ----

// Pending copies of unsent changes live in IndexedDB (localStorage as a fallback): a check that
// leaves one behind would have it sent by the next page load, so they are cleared with the rest.
async function clearPendingCopies(page) {
  await page.evaluate(() => new Promise((resolve) => {
    try { for (const k of Object.keys(localStorage)) if (k.startsWith('envelo.pending.')) localStorage.removeItem(k); } catch { /* ignore */ }
    if (!window.indexedDB) return resolve();
    let r;
    try { r = indexedDB.open('envelo'); } catch { return resolve(); }
    r.onupgradeneeded = () => r.transaction.abort(); // no database yet: do not create one
    r.onerror = () => resolve();
    r.onsuccess = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('pending')) { db.close(); return resolve(); }
      const tx = db.transaction('pending', 'readwrite');
      tx.objectStore('pending').clear();
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    };
  }));
}
// Budget saves answered here, never reaching the server: the page is then reloaded with the real budget.
async function withFakeSaves(page, answer, fn) {
  const handler = (route) => (route.request().method() === 'PUT' ? answer(route) : route.continue());
  await page.route('**/api/budget', handler);
  try {
    await fn();
  } finally {
    const swallow = (route) => (route.request().method() === 'PUT' ? coJson(route, { revision: 1, savedAt: new Date().toISOString() }) : route.continue());
    await page.route('**/api/budget', swallow);
    await page.unroute('**/api/budget', handler);
    await page.context().setOffline(false);
    await page.waitForTimeout(400);
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await clearPendingCopies(page);
    await page.reload();
    await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await page.waitForTimeout(400);
    await clearPendingCopies(page);
    await page.unroute('**/api/budget', swallow);
  }
}
const visibleView = (page) => page.evaluate(() => [...document.querySelectorAll('[id^="view-"]')].filter((v) => /^(MAIN|SECTION)$/.test(v.tagName) && !v.hidden).map((v) => v.id).join());
const clickVisible = (page, sel) => page.evaluate((s) => {
  const el = [...document.querySelectorAll(s)].find((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  if (!el) throw new Error(`nothing visible matches ${s}`);
  el.click();
}, sel);
// Opens a page the way a person does: the sidebar or tabs, or the More sheet on phones.
const navTo = async (page, view) => {
  const direct = page.locator(`#sidebar [data-view="${view}"]:visible, .bottom-nav [data-view="${view}"]:visible`).first();
  if (await direct.count()) await direct.click();
  else {
    await page.locator('.bottom-nav [data-action="more"]').click();
    await page.locator(`#more-dialog [data-view="${view}"]`).click();
  }
  await page.waitForFunction((v) => !document.getElementById(`view-${v}`).hidden, view, { timeout: 3000 });
  await page.waitForTimeout(100);
};
const setAssigned = async (page, nth, value) => {
  const input = page.locator('#envelope-rows input[data-env]:visible').nth(nth);
  await input.scrollIntoViewIfNeeded();
  await input.fill(value);
  await input.press('Tab');
};

// MONEY-8 + VS-3: a save that fails, or no connection, shows on every page and stays in view when
// the page is scrolled; the unsent copy is kept on this device even when localStorage is full, and
// when nothing can store it the page says so.
check('save-error-visible', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.theme !== 'light' || ctx.width === 1000) return;
  const inView = () => page.evaluate(() => {
    const out = {};
    for (const id of ['error', 'save-status']) {
      const el = document.getElementById(id);
      if (!el || el.hidden) { out[id] = null; continue; }
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + Math.min(b.height / 2, 10));
      out[id] = { text: el.textContent.trim(), inView: b.height > 0 && b.top >= 0 && b.bottom <= innerHeight + 0.5, onTop: !!hit && el.contains(hit) };
    }
    return out;
  });
  let offline = false;
  await withFakeSaves(page, (route) => (offline ? route.abort('internetdisconnected') : coJson(route, { error: 'This budget has data Envelo cannot accept: a fictional refusal for the check.' }, 400)), async () => {
    // A refused save while scrolled to the bottom of the budget.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const n = await page.locator('#envelope-rows input[data-env]:visible').count();
    await setAssigned(page, n - 1, '7.77');
    await page.waitForSelector('#error:not([hidden])', { timeout: 4000 })
      .catch(async () => { throw new Error(`no error banner after a refused save: ${JSON.stringify(await page.evaluate(() => ({ sync: document.getElementById('sync').textContent, error: document.getElementById('error').outerHTML.slice(0, 200) })))}`); });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(150);
    let r = await inView();
    if (!r.error || !r.error.inView || !r.error.onTop) throw new Error(`the "Not saved" banner is not in view when the page is scrolled: ${JSON.stringify(r.error)}`);
    if (!r['save-status'] || !/not saved/i.test(r['save-status'].text) || !r['save-status'].inView) throw new Error(`no "Not saved" indicator in view: ${JSON.stringify(r['save-status'])}`);
    await navTo(page, 'reports');
    await page.waitForTimeout(150);
    r = await inView();
    if (!r['save-status'] || !r['save-status'].inView) throw new Error(`the "Not saved" indicator is gone on Reports: ${JSON.stringify(r['save-status'])}`);
    await navTo(page, 'budget');
    await page.waitForTimeout(150);

    // Offline with localStorage full: the copy goes to IndexedDB and the page says it is kept.
    await page.evaluate(() => {
      window.__realSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function setItem(k, v) {
        if (String(k).startsWith('envelo.pending.')) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        return window.__realSetItem.call(this, k, v);
      };
    });
    try {
      offline = true;
      await page.context().setOffline(true);
      await setAssigned(page, n - 1, '8.88');
      await page.waitForFunction(() => /offline/i.test((document.getElementById('save-status') || {}).textContent || ''), null, { timeout: 4000 })
        .catch(() => { throw new Error('no offline indicator after a change while offline'); });
      await page.waitForTimeout(600);
      r = await inView();
      if (!/kept on this device/i.test(r['save-status'].text)) throw new Error(`offline indicator says: ${r['save-status'].text}`);
      const stored = await page.evaluate(() => new Promise((resolve) => {
        const req = indexedDB.open('envelo');
        req.onupgradeneeded = () => req.transaction.abort();
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('pending')) { db.close(); return resolve(null); }
          // Each tab keeps its copy under envelo.pending.<email>#<tab>.
          const g = db.transaction('pending').objectStore('pending').getAll(IDBKeyRange.bound('envelo.pending.demo@example.com#', 'envelo.pending.demo@example.com#\uffff'));
          g.onsuccess = () => { db.close(); resolve(g.result.length ? String(g.result[0]).length : null); };
          g.onerror = () => { db.close(); resolve(null); };
        };
      }));
      if (!stored) throw new Error('the unsent copy was not stored in IndexedDB while localStorage was full');
      await navTo(page, 'accounts');
      await page.waitForTimeout(150);
      r = await inView();
      if (!r['save-status'] || !r['save-status'].inView || !/offline/i.test(r['save-status'].text)) throw new Error(`the offline indicator is gone on Accounts: ${JSON.stringify(r['save-status'])}`);
      await navTo(page, 'budget');
      await page.waitForTimeout(150);

      // Nothing can store it: the page says plainly the changes are only in this tab.
      await page.evaluate(() => {
        window.__realPut = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function put() { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
      });
      await setAssigned(page, n - 1, '9.99');
      await page.waitForFunction(() => /only in this tab/i.test((document.getElementById('save-status') || {}).textContent || ''), null, { timeout: 4000 })
        .catch(async () => { throw new Error(`when nothing can store the changes the page says: ${await page.evaluate(() => (document.getElementById('save-status') || {}).textContent)}`); });
      const sync = await page.evaluate(() => document.getElementById('sync').textContent);
      if (/kept on this device/i.test(sync)) throw new Error(`Settings still says the changes are kept: ${sync}`);
    } finally {
      await page.evaluate(() => {
        if (window.__realSetItem) Storage.prototype.setItem = window.__realSetItem;
        if (window.__realPut) IDBObjectStore.prototype.put = window.__realPut;
      });
      await page.context().setOffline(false);
    }
  });
});

// FLOW-5 + VS-2 + FLOW-12: when the session ends, the sign-in screen is all that shows: no drawer,
// no toast with an Undo that would later save the undone value, no error from the old session.
check('session-end-closes-dialogs', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'studio' || ctx.theme !== 'light') return;
  const me = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user);
  let status = 400;
  const login = (route) => coJson(route, { user: me });
  await page.route('**/api/login', login);
  try {
    await withFakeSaves(page, (route) => (status === 401
      ? coJson(route, { error: 'Sign in first.' }, 401)
      : status === 400 ? coJson(route, { error: 'This budget has data Envelo cannot accept: a fictional refusal for the check.' }, 400)
        : coJson(route, { revision: 1, savedAt: new Date().toISOString() })), async () => {
      await setAssigned(page, 0, '3.21');
      await page.waitForSelector('#error:not([hidden])', { timeout: 4000 });
      await clickVisible(page, '[data-action="new-tx"]');
      await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
      await page.fill('#tx-form input[name="amount"]', '12.34');
      status = 401;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.waitForSelector('#auth:not([hidden])', { timeout: 4000 });
      await page.waitForTimeout(150);
      const r = await page.evaluate(() => {
        const t = document.getElementById('toast');
        const btn = t && t.querySelector('button');
        let focusable = false;
        if (btn) { btn.focus(); focusable = document.activeElement === btn; btn.blur(); }
        return {
          open: [...document.querySelectorAll('dialog[open]')].map((d) => d.id),
          toast: !!t && t.classList.contains('show'),
          undo: focusable,
          error: !document.getElementById('error').hidden,
          sheet: document.getElementById('inspector').classList.contains('open'),
        };
      });
      if (r.open.length) throw new Error(`still open over the sign-in screen: ${r.open.join(', ')}`);
      if (r.toast || r.undo) throw new Error(`the toast${r.undo ? ' and its Undo' : ''} stayed on the sign-in screen`);
      if (r.error) throw new Error('the error from the ended session is still shown');
      if (r.sheet) throw new Error('the details sheet stayed open');
      // Signing in again sends the change kept on this device, and there is nothing left to undo.
      status = 200;
      await page.fill('#auth-form input[name="email"]', me.email);
      await page.fill('#auth-password', 'fictional-password-1');
      await page.click('#auth-submit');
      await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
      await page.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 4000 });
      const after = await page.evaluate(() => ({ value: document.querySelector('#envelope-rows input[data-env]').value, error: !document.getElementById('error').hidden }));
      if (after.value !== '3.21') throw new Error(`after signing in again the change kept on this device shows ${after.value}`);
      if (after.error) throw new Error('an error banner shows after signing in again');
    });
  } finally {
    await page.unroute('**/api/login', login);
  }
});

// A11Y-3: the toast is a live region from the start; its timer waits while it is hovered or
// focused; once it fades nothing in it can be reached with Tab.
check('toast-hidden-not-focusable', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const fresh = await page.context().newPage();
  try {
    await fresh.goto(page.url().replace(/#.*$/, ''));
    await fresh.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    const t = await fresh.evaluate(() => { const el = document.getElementById('toast'); return el ? { role: el.getAttribute('role'), text: el.textContent.trim() } : null; });
    if (!t || t.role !== 'status') throw new Error(`no status region for toasts at start-up: ${JSON.stringify(t)}`);
  } finally {
    await fresh.close();
  }
  await withFakeSaves(page, (route) => coJson(route, { revision: 1, savedAt: new Date().toISOString() }), async () => {
    await setAssigned(page, 0, '4.56');
    await page.waitForSelector('#toast.show button', { timeout: 3000 });
    await page.hover('#toast');
    await page.waitForTimeout(7600);
    if (!await page.evaluate(() => document.getElementById('toast').classList.contains('show'))) throw new Error('the Undo toast faded while hovered');
    await page.mouse.move(5, 450);
    await page.focus('#toast button');
    await page.waitForTimeout(7600);
    if (!await page.evaluate(() => document.getElementById('toast').classList.contains('show'))) throw new Error('the Undo toast faded while its button had focus');
    await page.evaluate(() => document.activeElement.blur());
    await page.waitForFunction(() => !document.getElementById('toast').classList.contains('show'), null, { timeout: 9000 })
      .catch(() => { throw new Error('the toast never faded once left alone'); });
    await page.waitForTimeout(400);
    const r = await page.evaluate(() => {
      const el = document.getElementById('toast');
      const btn = el.querySelector('button, a, [tabindex]');
      let focused = false;
      if (btn) { btn.focus(); focused = document.activeElement === btn; }
      return { focused, hidden: el.inert || getComputedStyle(el).visibility === 'hidden' || !btn };
    });
    if (r.focused) throw new Error('the faded toast\'s button can still take focus');
    if (!r.hidden) throw new Error('the faded toast is neither inert, hidden nor empty');
    // Tab through the page: focus never lands inside the faded toast.
    await page.evaluate(() => [...document.querySelectorAll('[data-action="new-tx"]')].find((e) => e.offsetParent).focus());
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      if (await page.evaluate(() => !!document.activeElement.closest('#toast'))) throw new Error('Tab reached the faded toast');
    }
  });
});

// FLOW-7: Back closes an open drawer or sheet first, then goes to the page before, inside Envelo.
// Pages have their own address (#reports), which opens that page. ?add=1 still opens the drawer once.
check('back-closes-dialog', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width === 1000) return;
  const origin = new URL(page.url()).origin;
  const back = async () => { await page.goBack({ waitUntil: 'commit', timeout: 3000 }).catch(() => {}); await page.waitForTimeout(250); };
  try {
    await page.goto(`${origin}/`);
    await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await page.waitForTimeout(200);
    await navTo(page, 'accounts');
    await page.waitForTimeout(150);
    await navTo(page, 'reports');
    await page.waitForTimeout(150);
    if (!page.url().endsWith('#reports')) throw new Error(`Reports has no address of its own: ${page.url()}`);
    await page.keyboard.press('n'); // the N shortcut: Reports has no + Transaction button
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    await page.fill('#tx-form input[name="amount"]', '12.34');
    await back();
    if (!page.url().startsWith(origin)) throw new Error(`Back with the drawer open left Envelo (${page.url()})`);
    if (await page.evaluate(() => document.getElementById('tx-dialog').open)) throw new Error('Back did not close the drawer');
    if (await visibleView(page) !== 'view-reports') throw new Error(`Back with the drawer open went to ${await visibleView(page)}, not back to Reports`);
    await back();
    if (await visibleView(page) !== 'view-accounts') throw new Error(`Back from Reports shows ${await visibleView(page)} (${page.url()}), not Accounts`);
    await back();
    if (await visibleView(page) !== 'view-budget') throw new Error(`Back from Accounts shows ${await visibleView(page)}, not the budget`);
    await page.goForward({ waitUntil: 'commit', timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(250);
    if (await visibleView(page) !== 'view-accounts') throw new Error(`Forward shows ${await visibleView(page)}, not Accounts`);
    // A dialog closed with its own button leaves no step behind: Back then goes to the page before.
    await navTo(page, 'reports');
    await page.waitForTimeout(150);
    await page.keyboard.press('n'); // the N shortcut: Reports has no + Transaction button
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    await page.click('#tx-cancel');
    await page.waitForTimeout(250);
    await back();
    if (await visibleView(page) !== 'view-accounts') throw new Error(`after Cancel, Back shows ${await visibleView(page)}, not Accounts`);
    // The details sheet (below 1200px) closes with Back too.
    if (ctx.width < 1200) {
      await navTo(page, 'budget');
      await page.waitForTimeout(150);
      await selectEnv(page, 'Groceries');
      await back();
      if (await page.evaluate(() => document.getElementById('inspector').classList.contains('open'))) throw new Error('Back did not close the details sheet');
      if (await visibleView(page) !== 'view-budget') throw new Error(`Back with the sheet open went to ${await visibleView(page)}`);
    }
    // Deep links.
    await page.goto(`${origin}/#reports`);
    await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await page.waitForTimeout(200);
    if (await visibleView(page) !== 'view-reports') throw new Error(`/#reports opens ${await visibleView(page)}`);
    await page.goto(`${origin}/?add=1`);
    await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await page.waitForTimeout(300);
    if (!await page.evaluate(() => document.getElementById('tx-dialog').open)) throw new Error('?add=1 no longer opens the drawer');
    if (page.url().includes('add=1')) throw new Error(`?add=1 stays in the address: ${page.url()}`);
    await back();
    if (await page.evaluate(() => document.getElementById('tx-dialog').open)) throw new Error('Back did not close the drawer opened by ?add=1');
    if (!page.url().startsWith(origin)) throw new Error('Back from the ?add=1 drawer left Envelo');
  } finally {
    await page.goto(`${origin}/`);
    await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await page.waitForTimeout(300);
  }
});

// The checks on copies of unsent changes run a second time (`<name>-nolocks`, at the end) with
// `mode.noLocks`: their browser context then has no Web Locks, as on plain http.
async function withoutLocks(context, mode) {
  if (mode && mode.noLocks) await context.addInitScript(() => { delete Navigator.prototype.locks; });
}

// FLOW-2: a reload while offline, after an earlier save, shows this device's latest copy (not an
// older cached one) and no "changed on another device" choice; the change is sent once back online.
// Runs on localhost (the service worker only registers there) with its own fictional account.
check('offline-reload-no-false-conflict', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const api = new URL(page.url()).origin;
  const local = api.replace('127.0.0.1', 'localhost');
  const email = `offline-${Date.now()}@example.com`;
  const reg = await fetch(`${api}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: api }, body: JSON.stringify({ email, password: 'fictional-password-1' }) });
  if (reg.status !== 201) throw new Error(`register ${reg.status}`);
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  const month = new Date().toISOString().slice(0, 7);
  const put = await fetch(`${api}/api/budget`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: api }, body: JSON.stringify(demoBudget({ month })) });
  if (put.status !== 200) throw new Error(`PUT ${put.status}`);
  const server = async () => (await fetch(`${api}/api/budget`, { headers: { Cookie: cookie } })).json();
  const B = require('../src/budget.js');
  const groceries = (await server()).budget.envelopes.find((e) => e.name === 'Groceries').id;
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await withoutLocks(context, mode);
  await context.addCookies([{ name: cookie.slice(0, cookie.indexOf('=')), value: cookie.slice(cookie.indexOf('=') + 1), url: local }]);
  const p = await context.newPage();
  const value = () => p.$eval(`#envelope-rows input[data-env="${groceries}"]`, (i) => i.value);
  const set = async (v) => { const i = p.locator(`#envelope-rows input[data-env="${groceries}"]`); await i.fill(v); await i.press('Tab'); };
  const open = async () => { await p.waitForSelector('#app:not([hidden])', { timeout: 8000 }); await p.waitForTimeout(600); };
  try {
    await p.goto(`${local}/`);
    await open();
    await p.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 10000 });
    await p.reload(); // the service worker now keeps /api/budget
    await open();
    await set('411');
    await p.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 4000 });
    await p.waitForTimeout(400);
    // Offline reload with nothing unsent: the copy just saved, not the one from when the page opened.
    await context.setOffline(true);
    await p.reload();
    await open();
    if (await p.evaluate(() => document.getElementById('conflict-dialog').open)) throw new Error('offline reload after a save asks which version to keep');
    if (await value() !== '411.00') throw new Error(`offline reload after a save shows ${await value()}, not the saved 411.00`);
    // An offline change, then an offline reload: the change stays, with no false conflict.
    await set('412');
    await p.waitForTimeout(800);
    await p.reload();
    await open();
    if (await p.evaluate(() => document.getElementById('conflict-dialog').open)) throw new Error('offline reload with an unsent change asks "Changed on another device"');
    if (await value() !== '412.00') throw new Error(`offline reload shows ${await value()}, not this device's 412.00`);
    await context.setOffline(false);
    await p.evaluate(() => window.dispatchEvent(new Event('online')));
    await p.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 8000 })
      .catch(async () => { throw new Error(`not saved back online: ${await p.evaluate(() => document.getElementById('sync').textContent)}`); });
    const s = await server();
    const saved = B.assignedIn(B.fromJSON(s.budget), month, groceries);
    if (saved !== 41200) throw new Error(`the server has ${saved}, not the offline 41200`);
    if (await p.evaluate(() => document.getElementById('conflict-dialog').open)) throw new Error('a conflict dialog opened back online');
    // A save the server took whose answer never came back (the connection dropped on the way):
    // the next try is refused as stale, but the server holds this very copy, so nothing is asked.
    let lose = true;
    await p.route(/\/api\/budget/, async (route) => {
      if (route.request().method() !== 'PUT' || !lose) return route.continue();
      lose = false;
      await route.fetch().catch(() => {}); // it reaches the server...
      await route.abort('internetdisconnected'); // ...but the page never hears back
    });
    await set('413');
    await p.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 12000 })
      .catch(async () => { throw new Error(`a save whose answer was lost ends as "${await p.evaluate(() => document.getElementById('sync').textContent)}"${await p.evaluate(() => document.getElementById('conflict-dialog').open) ? ', asking which version to keep' : ''}`); });
    if (await p.evaluate(() => document.getElementById('conflict-dialog').open)) throw new Error('a save whose answer was lost asks which version to keep');
    const lost = B.assignedIn(B.fromJSON((await server()).budget), month, groceries);
    if (lost !== 41300) throw new Error(`after a lost answer the server has ${lost}, not 41300`);
  } finally {
    await context.close();
  }
});

// A fictional account of its own, with the demo budget, for checks that change saved data.
// `again`: the name of an account made before in this run (another check's prefix) to start over
// in, signed in afresh and with a new budget, instead of signing up once more. Every sign-up counts
// against the server's 30 per address in 15 minutes, and a full run already comes close to that.
const ownAccountsMade = new Map(); // prefix -> email
async function ownAccount(api, prefix, budget = null, again = null) {
  const json = { 'Content-Type': 'application/json', Origin: api };
  let email = again ? ownAccountsMade.get(again) : null;
  let res = email ? await fetch(`${api}/api/login`, { method: 'POST', headers: json, body: JSON.stringify({ email, password: 'fictional-password-1' }) }) : null;
  if (!res || res.status !== 200) {
    email = `${prefix}-${Date.now()}@example.com`;
    res = await fetch(`${api}/api/register`, { method: 'POST', headers: json, body: JSON.stringify({ email, password: 'fictional-password-1' }) });
    if (res.status !== 201) throw new Error(`register ${res.status}`);
    if (again) ownAccountsMade.set(again, email);
  }
  ownAccountsMade.set(prefix, email);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const month = new Date().toISOString().slice(0, 7);
  const put = await fetch(`${api}/api/budget`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: api }, body: JSON.stringify(budget || demoBudget({ month })) });
  if (put.status !== 200) throw new Error(`PUT ${put.status}`);
  const server = async () => (await fetch(`${api}/api/budget`, { headers: { Cookie: cookie } })).json();
  const ids = Object.fromEntries((await server()).budget.envelopes.map((e) => [e.name, e.id]));
  const cookieFor = (url) => [{ name: cookie.slice(0, cookie.indexOf('=')), value: cookie.slice(cookie.indexOf('=') + 1), url }];
  return { email, cookie, cookieFor, month, server, ids };
}

// Review of I7: two tabs of one person. A save in one tab must not delete the other tab's unsent
// copy, and one tab's copy must not replace another's: an edit survives a reload (or a closed tab)
// of the tab that was told "changed on another device".
check('two-tabs-keep-unsent-copy', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const api = new URL(page.url()).origin;
  const u = await ownAccount(api, 'tabs');
  const B = require('../src/budget.js');
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await withoutLocks(context, mode);
  await context.addCookies(u.cookieFor(api));
  const open = async () => {
    const p = await context.newPage();
    await p.goto(`${api}/`);
    await p.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await p.waitForTimeout(500);
    return p;
  };
  const set = async (p, name, v) => { const i = p.locator(`#envelope-rows input[data-env="${u.ids[name]}"]`); await i.fill(v); await i.press('Tab'); };
  const value = (p, name) => p.$eval(`#envelope-rows input[data-env="${u.ids[name]}"]`, (i) => i.value);
  const choice = (p) => p.evaluate(() => document.getElementById('conflict-dialog').open);
  const saved = (p) => p.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 6000 });
  try {
    // 1. B's save fails and its copy is kept; A saves; B's retry is refused as stale.
    const A = await open();
    const Bt = await open();
    await Bt.route('**/api/budget', (r) => (r.request().method() === 'PUT' ? r.abort('connectionreset') : r.continue()));
    await set(Bt, 'Groceries', '222');
    await Bt.waitForTimeout(1200);
    await set(A, 'Rent', '333');
    await saved(A).catch(() => { throw new Error('tab A did not save'); });
    await A.waitForTimeout(400);
    await Bt.unroute('**/api/budget');
    await Bt.waitForFunction(() => document.getElementById('conflict-dialog').open, null, { timeout: 9000 })
      .catch(() => { throw new Error("tab B's retry did not ask which version to keep"); });
    await Bt.waitForTimeout(600);
    // B is closed and opened again (or reloaded): its 222.00 is still offered.
    await Bt.reload();
    await Bt.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await Bt.waitForTimeout(800);
    if (!await choice(Bt)) throw new Error(`after reloading the tab that was asked, its edit is gone: no version choice, Groceries ${await value(Bt, 'Groceries')}`);
    if (await value(Bt, 'Groceries') !== '222.00') throw new Error(`after reloading the tab that was asked, Groceries shows ${await value(Bt, 'Groceries')}, not its 222.00`);
    await Bt.click('#conflict-mine');
    await saved(Bt).catch(() => { throw new Error('"Keep mine" did not save'); });
    await Bt.close();
    await A.close();

    // 2. Both tabs offline, each changes something. B is closed; A comes back online and saves.
    // B's change must still be on the device for the next tab, not replaced by A's copy.
    const A2 = await open();
    const B2 = await open();
    await context.setOffline(true);
    await set(B2, 'Groceries', '555');
    await B2.waitForTimeout(900);
    await set(A2, 'Rent', '444');
    await A2.waitForTimeout(900);
    await B2.close();
    await context.setOffline(false);
    await A2.evaluate(() => window.dispatchEvent(new Event('online')));
    await saved(A2).catch(() => { throw new Error('tab A did not save back online'); });
    await A2.waitForTimeout(400);
    const C = await open();
    await C.waitForTimeout(400);
    if (!await choice(C)) throw new Error(`the closed tab's offline change is gone: a new tab shows Groceries ${await value(C, 'Groceries')} with no version choice`);
    if (await value(C, 'Groceries') !== '555.00') throw new Error(`a new tab offers Groceries ${await value(C, 'Groceries')}, not the closed tab's 555.00`);
    const s = await u.server();
    if (B.assignedIn(B.fromJSON(s.budget), u.month, u.ids.Rent) !== 44400) throw new Error("tab A's change was not saved");
  } finally {
    await context.close();
  }
});

// Review of I19: a save still on its way when the person signs out, answered after someone else
// has signed in on the same tab, changes nothing for the new person: not their revision (no false
// "changed on another device"), and not the service worker's offline copy of their budget.
// Runs on localhost (the service worker only registers there) with two fictional accounts.
check('late-save-answer-after-sign-out', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const api = new URL(page.url()).origin;
  const local = api.replace('127.0.0.1', 'localhost');
  const month = new Date().toISOString().slice(0, 7);
  const u1 = await ownAccount(api, 'late-first');
  const second = demoBudget({ month });
  second.currency = 'USD';
  second.envelopes = second.envelopes.slice(0, 3);
  const u2 = await ownAccount(api, 'late-second', second);
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await withoutLocks(context, mode);
  await context.addCookies(u1.cookieFor(local));
  const p = await context.newPage();
  const cached = () => p.evaluate(async () => {
    const r = await caches.match('/api/budget');
    if (!r) return null;
    const j = await r.json();
    return { currency: j.budget && j.budget.currency, envelopes: j.budget && j.budget.envelopes.length };
  });
  let release;
  const answer = new Promise((r) => { release = r; });
  let held = false;
  try {
    await p.goto(`${local}/`);
    await p.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await p.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 10000 });
    await p.reload(); // the service worker now keeps /api/budget
    await p.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await p.waitForTimeout(600);
    await p.route(/\/api\/budget/, async (route) => {
      if (route.request().method() !== 'PUT' || held) return route.continue();
      held = true;
      const res = await route.fetch(); // the server takes it...
      await answer; // ...and the answer comes back late
      await route.fulfill({ response: res }).catch(() => {});
    });
    const i = p.locator(`#envelope-rows input[data-env="${u1.ids.Groceries}"]`);
    await i.fill('401');
    await i.press('Tab');
    await p.waitForFunction(() => /Saving/.test(document.getElementById('sync').textContent), null, { timeout: 3000 }).catch(() => {});
    await p.waitForTimeout(600);
    await p.evaluate(() => document.querySelector('[data-action="logout"]').click());
    await p.waitForSelector('#auth:not([hidden])', { timeout: 8000 });
    await p.fill('#auth-form input[name="email"]', u2.email);
    await p.fill('#auth-password', 'fictional-password-1');
    await p.click('#auth-submit');
    await p.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await p.waitForTimeout(800);
    release();
    await p.waitForTimeout(1500);
    const copy = await cached();
    if (copy && copy.currency !== 'USD') throw new Error(`after the late answer the offline copy is the first person's budget (${copy.currency}, ${copy.envelopes} envelopes)`);
    // The second person's next change saves, with no version choice.
    const mine = p.locator(`#envelope-rows input[data-env="${u2.ids[second.envelopes[0].name]}"]`);
    await mine.fill('12');
    await mine.press('Tab');
    await p.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 6000 })
      .catch(async () => { throw new Error(`the second person's change after the late answer: "${await p.textContent('#sync')}"${await p.evaluate(() => document.getElementById('conflict-dialog').open) ? ' with a version choice' : ''}`); });
  } finally {
    release();
    await context.close();
  }
});

// Review of the status strip (WCAG 2.4.11): with the strip and a long error showing on a phone, a
// field reached with the keyboard is scrolled clear of them, never left underneath.
check('focus-clear-of-save-strip', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.theme !== 'light' || ctx.width !== 390) return;
  await withFakeSaves(page, (route) => coJson(route, { error: 'This budget has data Envelo cannot accept: a fictional refusal for the check, long enough to wrap onto a second line on a phone.' }, 400), async () => {
    const inputs = page.locator('#envelope-rows input[data-env]:visible');
    const n = await inputs.count();
    await setAssigned(page, n - 1, '7.77');
    await page.waitForSelector('#error:not([hidden])', { timeout: 4000 });
    await page.waitForTimeout(300);
    await inputs.nth(n - 1).focus();
    const hidden = [];
    for (let k = 0; k < 25; k++) {
      await page.keyboard.press('Shift+Tab');
      await page.waitForTimeout(60);
      const r = await page.evaluate(() => {
        const a = document.activeElement;
        if (!a || a === document.body || a.closest('#error, #save-status')) return null;
        const b = a.getBoundingClientRect();
        const e = document.getElementById('error');
        const cover = Math.max(document.getElementById('save-status').getBoundingClientRect().bottom, e.hidden ? 0 : e.getBoundingClientRect().bottom);
        return { what: `${a.tagName} ${(a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 30)}`, top: Math.round(b.top), cover: Math.round(cover) };
      });
      if (r && r.top < r.cover - 1) hidden.push(`${r.what} at ${r.top} under ${r.cover}`);
    }
    if (hidden.length) throw new Error(`${hidden.length} focused fields under the strip and banner: ${hidden.slice(0, 3).join('; ')}`);
  });
});

// Review of I28: Undo from the toast puts focus back on the control that was changed (drawn anew),
// or on the page heading, never on nothing.
check('undo-returns-focus', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width === 1000) return;
  const focused = () => page.evaluate(() => {
    const a = document.activeElement;
    return { body: !a || a === document.body, env: a && a.dataset ? a.dataset.env || null : null, inToast: !!(a && a.closest && a.closest('#toast')), what: a ? `${a.tagName}#${a.id}` : '' };
  });
  await withFakeSaves(page, (route) => coJson(route, { revision: 1, savedAt: new Date().toISOString() }), async () => {
    // Keyboard: the changed Assigned field, then Tab to the toast's Undo and Enter.
    const input = page.locator('#envelope-rows input[data-env]:visible').first();
    const env = await input.getAttribute('data-env');
    await input.fill('1.23');
    await input.press('Enter');
    await page.waitForSelector('#toast.show button', { timeout: 4000 });
    await page.evaluate((id) => document.querySelector(`#envelope-rows input[data-env="${id}"]`).focus(), env);
    await page.evaluate(() => document.querySelector('#toast button').focus());
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    let f = await focused();
    if (f.env !== env) throw new Error(`after Undo from the keyboard focus is on ${f.body ? 'nothing (body)' : f.what}, not the Assigned field that was restored`);
    // Mouse: Undo clicked with nothing focused before.
    await page.waitForTimeout(400);
    await input.fill('3.45');
    await input.press('Enter');
    await page.waitForSelector('#toast.show button', { timeout: 4000 });
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.click('#toast button');
    await page.waitForTimeout(200);
    f = await focused();
    if (f.body || f.inToast) throw new Error(`after Undo with the mouse focus is on ${f.body ? 'nothing (body)' : 'the faded toast'}`);
  });
});

// Tabs of one fictional account, in a browser context of their own, for the checks on the copies
// of unsent changes that several tabs keep.
async function ownTabs(page, prefix, mode = {}, again = null) {
  const api = new URL(page.url()).origin;
  const u = await ownAccount(api, prefix, null, again);
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await withoutLocks(context, mode);
  await context.addCookies(u.cookieFor(api));
  // unroute removes a route only when given the same matcher: failPuts and unfail share this one.
  const budgetUrl = /\/api\/budget/;
  const failPuts = (p) => p.route(budgetUrl, (r) => (r.request().method() === 'PUT' ? r.abort('connectionreset') : r.continue()));
  const unfail = (p) => p.unroute(budgetUrl); // the tab's saves reach the server again
  const ready = async (p) => { await p.waitForSelector('#app:not([hidden])', { timeout: 8000 }); await p.waitForTimeout(500); };
  return {
    u, api, context, failPuts, unfail, ready,
    // A tab; `failing`: its saves fail (no connection to the server).
    open: async ({ failing = false, init = null } = {}) => {
      const p = await context.newPage();
      if (init) await p.addInitScript(init);
      if (failing) await failPuts(p);
      await p.goto(`${api}/`);
      await ready(p);
      return p;
    },
    set: async (p, name, v) => { const i = p.locator(`#envelope-rows input[data-env="${u.ids[name]}"]`); await i.fill(v); await i.press('Tab'); },
    value: (p, name) => p.$eval(`#envelope-rows input[data-env="${u.ids[name]}"]`, (i) => i.value),
    choice: (p) => p.evaluate(() => document.getElementById('conflict-dialog').open),
    // Closes a tab whose saves still fail on the way out.
    closeFailing: async (p) => {
      await p.evaluate(() => { const f = window.fetch; window.fetch = (url, o) => (o && o.method === 'PUT' ? Promise.reject(new TypeError('Failed to fetch')) : f(url, o)); });
      await p.close();
    },
    // How many copies on the device hold `cents` for that envelope.
    holding: async (p, name, cents) => {
      const texts = await p.evaluate((email) => new Promise((resolve) => {
        const out = [];
        const mine = (k) => typeof k === 'string' && k.startsWith(`envelo.pending.${email}`);
        try { for (let i = 0; i < localStorage.length; i++) if (mine(localStorage.key(i))) out.push(localStorage.getItem(localStorage.key(i))); } catch { /* blocked */ }
        const r = indexedDB.open('envelo');
        r.onupgradeneeded = () => r.transaction.abort();
        r.onerror = () => resolve(out);
        r.onsuccess = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('pending')) { db.close(); resolve(out); return; }
          const s = db.transaction('pending').objectStore('pending');
          const ks = s.getAllKeys();
          const vs = s.getAll();
          vs.onsuccess = () => { db.close(); resolve(out.concat(vs.result.filter((v, i) => mine(ks.result[i])))); };
          vs.onerror = () => { db.close(); resolve(out); };
        };
      }), u.email);
      const B = require('../src/budget.js');
      return texts.filter((x) => B.assignedIn(B.fromJSON(JSON.parse(x).budget), u.month, u.ids[name]) === cents).length;
    },
  };
}

// Re-review of I7 (race): opening a tab must leave alone the copy of a tab that is still open. The
// open tab stores a newer edit just after the new tab could have read its copy. IndexedDB runs
// overlapping transactions in the order they were asked for, so a held transaction puts the
// steps in that order every time: the newer edit must stay on the device after the open tab's
// retries, and be offered once that tab is closed.
check('opening-tab-leaves-open-tabs-copy', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const t = await ownTabs(page, 'race', mode);
  try {
    const Bt = await t.open({ failing: true, init: () => {
      window.__puts = 0;
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...a) { window.__puts++; return put.apply(this, a); };
    } });
    await t.set(Bt, 'Groceries', '111');
    await Bt.waitForFunction(() => window.__puts > 0, null, { timeout: 5000 });
    await Bt.waitForTimeout(300);
    // The new tab C: its first look at the copies is kept open until told to go on, and it notes
    // whether it reads any copy.
    const C = await t.context.newPage();
    await C.addInitScript(() => {
      window.__inKeys = false; window.__goC = false; window.__readCopy = false;
      const keys = IDBObjectStore.prototype.getAllKeys;
      IDBObjectStore.prototype.getAllKeys = function (...a) {
        const req = keys.apply(this, a);
        if (!window.__inKeys) {
          window.__inKeys = true;
          const s = this;
          const spin = () => { s.count().onsuccess = () => { if (!window.__goC) spin(); }; };
          spin();
        }
        return req;
      };
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (...a) { if (typeof a[0] === 'string' && a[0].includes('#')) window.__readCopy = true; return get.apply(this, a); };
    });
    await t.failPuts(C);
    await C.goto(`${t.api}/`, { waitUntil: 'commit' });
    await C.waitForFunction(() => window.__inKeys, null, { timeout: 8000 });
    // A page of the same origin asks for a write transaction on the copies: it starts once C's
    // look is done, and every later transaction of either tab waits behind it.
    const H = await t.context.newPage();
    await H.goto(`${t.api}/api/version`);
    await H.evaluate(() => {
      window.__go = false; window.__held = false; window.__asked = false;
      const r = indexedDB.open('envelo', 1);
      r.onsuccess = () => {
        const db = r.result;
        const s = db.transaction('pending', 'readwrite').objectStore('pending');
        const spin = () => { s.count().onsuccess = () => { window.__held = true; if (!window.__go) spin(); }; };
        spin();
        window.__asked = true;
        db.close();
      };
    });
    await H.waitForFunction(() => window.__asked, null, { timeout: 5000 });
    await C.evaluate(() => { window.__goC = true; });
    await H.waitForFunction(() => window.__held, null, { timeout: 5000 });
    // Before the fix C reads B's copy now; it then stores its own and deletes B's.
    await C.waitForFunction(() => window.__readCopy, null, { timeout: 3000 }).catch(() => {});
    // B stores a newer edit (it waits behind the hold too, after C's read).
    const before = await Bt.evaluate(() => window.__puts);
    await t.set(Bt, 'Groceries', '222.37');
    await Bt.waitForFunction((n) => window.__puts > n, before, { timeout: 3000 }).catch(() => {});
    await H.evaluate(() => { window.__go = true; });
    await t.ready(C);
    // B retries its save (it fails again).
    await Bt.evaluate(() => window.dispatchEvent(new Event('online')));
    await Bt.waitForTimeout(1200);
    const kept = await t.holding(Bt, 'Groceries', 22237);
    if (!kept) throw new Error("the open tab's newer edit (Groceries 222.37) is in no copy on the device after the new tab opened");
    await t.closeFailing(Bt);
    await t.closeFailing(C);
    await H.close();
    const D = await t.open();
    if (await t.value(D, 'Groceries') !== '222.37') throw new Error(`after the tab with the unsent edit was closed, the next tab shows Groceries ${await t.value(D, 'Groceries')}, not its 222.37`);
  } finally {
    await t.context.close();
  }
});

// Re-review of I7: "Take the latest version" in a new tab must not delete the unsent copy of a tab
// that is still open (that tab's edit then survives it being closed).
check('take-latest-in-new-tab-keeps-open-tabs-copy', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const t = await ownTabs(page, 'latest', mode);
  try {
    const Bt = await t.open({ failing: true });
    await t.set(Bt, 'Groceries', '222');
    await Bt.waitForTimeout(1200);
    // Another device saves meanwhile.
    const s = await t.u.server();
    const other = B.fromJSON(s.budget);
    B.setAssigned(other, t.u.month, t.u.ids.Rent, 11100);
    const put = await fetch(`${t.api}/api/budget`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: t.u.cookie, Origin: t.api, 'If-Match': String(s.revision) }, body: JSON.stringify(other) });
    if (put.status !== 200) throw new Error(`the other device's save: ${put.status}`);
    const C = await t.open();
    if (await t.choice(C)) await C.click('#conflict-theirs');
    await C.waitForTimeout(600);
    // B retries (it fails again) and is closed.
    await Bt.evaluate(() => window.dispatchEvent(new Event('online')));
    await Bt.waitForTimeout(1200);
    await t.closeFailing(Bt);
    await C.close();
    const D = await t.open();
    if (await t.value(D, 'Groceries') !== '222.00') throw new Error(`after "Take the latest version" in a new tab and closing the tab with the unsent edit, the next tab shows Groceries ${await t.value(D, 'Groceries')}, not its 222.00`);
  } finally {
    await t.context.close();
  }
});

// Re-review of I7: a tab opened and closed while another tab could not save leaves no stale copy
// behind: once the other tab has saved, the next tab opens with no version choice (whose "Keep
// this device's version" would undo a saved edit).
check('closed-tab-leaves-no-stale-copy', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const t = await ownTabs(page, 'stale', mode);
  try {
    const Bt = await t.open({ failing: true });
    await t.set(Bt, 'Groceries', '222');
    await Bt.waitForTimeout(1200);
    const C = await t.open({ failing: true });
    await C.waitForTimeout(800);
    await t.closeFailing(C);
    await t.set(Bt, 'Rent', '333');
    await Bt.waitForTimeout(1200);
    await t.unfail(Bt);
    await Bt.evaluate(() => window.dispatchEvent(new Event('online')));
    await Bt.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 8000 })
      .catch(() => { throw new Error('the tab did not save once back online'); });
    await Bt.waitForTimeout(400);
    await Bt.close();
    const D = await t.open();
    if (await t.choice(D)) throw new Error(`the next tab asks "Changed on another device" about a stale copy (it shows Rent ${await t.value(D, 'Rent')}; the saved Rent is 333.00)`);
    const shown = `${await t.value(D, 'Groceries')} / ${await t.value(D, 'Rent')}`;
    if (shown !== '222.00 / 333.00') throw new Error(`the next tab shows Groceries / Rent ${shown}, not the saved 222.00 / 333.00`);
  } finally {
    await t.context.close();
  }
});

// Re-review of I7: a reloaded tab opens its own unsent copy, not a newer one of another open tab.
check('reloaded-tab-opens-own-copy', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const t = await ownTabs(page, 'reload', mode);
  try {
    const A = await t.open({ failing: true });
    const Bt = await t.open({ failing: true });
    const groceries = await t.value(A, 'Groceries');
    await t.set(A, 'Rent', '444');
    await A.waitForTimeout(1200);
    await t.set(Bt, 'Groceries', '555');
    await Bt.waitForTimeout(1200);
    await A.reload();
    await t.ready(A);
    await A.waitForTimeout(400);
    const shown = `${await t.value(A, 'Rent')} / ${await t.value(A, 'Groceries')}`;
    if (shown !== `444.00 / ${groceries}`) throw new Error(`the reloaded tab shows Rent / Groceries ${shown}, not its own 444.00 / ${groceries}`);
    if (!await t.holding(Bt, 'Groceries', 55500)) throw new Error("the other open tab's copy (Groceries 555) is gone");
  } finally {
    await t.context.close();
  }
});

// Re-review of I28: Undo clicked with nothing focused leaves the page where it was (focus goes to
// the heading without scrolling to it).
check('undo-keeps-scroll', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width === 1000) return;
  await withFakeSaves(page, (route) => coJson(route, { revision: 1, savedAt: new Date().toISOString() }), async () => {
    const inputs = page.locator('#envelope-rows input[data-env]:visible');
    const last = inputs.nth((await inputs.count()) - 1);
    await last.scrollIntoViewIfNeeded();
    await last.fill('5.67');
    await last.press('Enter');
    await page.waitForSelector('#toast.show button', { timeout: 4000 });
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    const y0 = await page.evaluate(() => Math.round(window.scrollY));
    await page.click('#toast button');
    await page.waitForTimeout(300);
    const y1 = await page.evaluate(() => Math.round(window.scrollY));
    await page.evaluate(() => window.scrollTo(0, 0));
    if (y0 < 100) throw new Error(`the page did not scroll down for the check (scrollY ${y0})`);
    // (At 390 the redrawn rows can move it by some 17 px, as in 0.4.0.)
    if (Math.abs(y1 - y0) > 40) throw new Error(`Undo with the mouse scrolled the page from ${y0} to ${y1}`);
  });
});

// Re-review of I7 (plain http): one tab whose save failed is reloaded once the server answers. It
// sends its copy and leaves no copy behind: after the next saved edit, reloads ask nothing (there
// "Keep this device's version" would put the saved edit back to its old value).
check('reload-after-failed-save-leaves-no-copy', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const t = await ownTabs(page, 'onetab', mode);
  const rent = async () => B.assignedIn(B.fromJSON((await t.u.server()).budget), t.u.month, t.u.ids.Rent);
  try {
    const A = await t.open({ failing: true });
    await t.set(A, 'Groceries', '222');
    await A.waitForTimeout(1200);
    // Its last save on the way out fails too; the reloaded page reaches the server.
    await A.evaluate(() => { const f = window.fetch; window.fetch = (url, o) => (o && o.method === 'PUT' ? Promise.reject(new TypeError('Failed to fetch')) : f(url, o)); });
    await t.unfail(A);
    await A.reload();
    await t.ready(A);
    await A.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 8000 })
      .catch(() => { throw new Error('the reloaded tab did not send its copy'); });
    await t.set(A, 'Rent', '333');
    for (let i = 0; i < 40 && await rent() !== 33300; i++) await A.waitForTimeout(200);
    if (await rent() !== 33300) throw new Error('Rent 333 was not saved');
    await A.waitForTimeout(400);
    if (await t.holding(A, 'Groceries', 22200)) throw new Error('a copy of the change already sent is still on the device');
    for (let i = 1; i <= 2; i++) {
      await A.reload();
      await t.ready(A);
      await A.waitForTimeout(400);
      if (await t.choice(A)) throw new Error(`reload #${i} after the saved edit asks "Changed on another device" (it shows Rent ${await t.value(A, 'Rent')}; the saved Rent is 333.00)`);
      const shown = `${await t.value(A, 'Groceries')} / ${await t.value(A, 'Rent')}`;
      if (shown !== '222.00 / 333.00') throw new Error(`reload #${i} shows Groceries / Rent ${shown}, not the saved 222.00 / 333.00`);
    }
  } finally {
    await t.context.close();
  }
});

// Keeps a page busy for `ms` (a long task), as a tab that cannot answer the others in time.
const busy = (p, ms) => p.evaluate((n) => { setTimeout(() => { const t0 = performance.now(); while (performance.now() - t0 < n); }, 0); }, ms);

// Re-review of I7 (plain http): "Duplicate tab" while the original is busy, so it cannot answer
// in time and for a moment both tabs have one id. Both keep editing while their saves fail: the
// original's edit must still be on the device once it is closed, and be offered next.
check('duplicate-tab-keeps-originals-edit', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const t = await ownTabs(page, 'dup', mode);
  try {
    const A = await t.open({ failing: true });
    await t.set(A, 'Groceries', '111');
    await A.waitForTimeout(1200);
    const id = await A.evaluate(() => sessionStorage.getItem('envelo.tab'));
    await busy(A, 3000);
    const D = await t.open({ failing: true, init: `try { sessionStorage.setItem('envelo.tab', ${JSON.stringify(id)}); } catch (e) { /* blocked */ }` });
    await D.waitForTimeout(3000);
    await t.set(A, 'Rent', '444');
    await A.waitForTimeout(1500);
    await t.set(D, 'Eating out', '555');
    await D.waitForTimeout(1500);
    // Both retry (their saves fail again); then the original is closed.
    await A.evaluate(() => window.dispatchEvent(new Event('online')));
    await D.evaluate(() => window.dispatchEvent(new Event('online')));
    await A.waitForTimeout(1200);
    await t.closeFailing(A);
    if (!await t.holding(D, 'Rent', 44400)) throw new Error("the original tab's unsent Rent 444 is in no copy once it is closed");
    await t.unfail(D);
    await D.evaluate(() => window.dispatchEvent(new Event('online')));
    await D.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent), null, { timeout: 8000 })
      .catch(() => { throw new Error('the duplicate did not save once back online'); });
    await D.waitForTimeout(400);
    await D.close();
    const Q = await t.open();
    if (await t.value(Q, 'Rent') !== '444.00') throw new Error(`the next tab shows Rent ${await t.value(Q, 'Rent')}, not the closed original's unsent 444.00`);
  } finally {
    await t.context.close();
  }
});

// APP-CORE fix-4 review (P1, plain http): the same, but the duplicate's session ends (a save
// answered 401, the sign-in screen) before the original answers and the duplicate moves to an id
// of its own. Its unsent edit moves with it, so the original cannot write over it: signing in
// again in the duplicate opens it, and it is still there once both are closed.
check('duplicate-tab-signed-out-keeps-edit', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const t = await ownTabs(page, 'dup401', mode, 'dup'); // the account of duplicate-tab-keeps-originals-edit, when it ran
  try {
    const A = await t.open({ failing: true });
    await t.set(A, 'Groceries', '111');
    await A.waitForTimeout(1200);
    const id = await A.evaluate(() => sessionStorage.getItem('envelo.tab'));
    const t0 = Date.now();
    await busy(A, 9000);
    const D = await t.open({ failing: true, init: `try { sessionStorage.setItem('envelo.tab', ${JSON.stringify(id)}); } catch (e) { /* blocked */ }` });
    await t.set(D, 'Eating out', '555');
    await D.waitForTimeout(1500);
    await t.unfail(D);
    await D.route('**/api/budget', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Not signed in."}' }) : r.continue()));
    await D.evaluate(() => window.dispatchEvent(new Event('online')));
    await D.waitForSelector('#auth:not([hidden])', { timeout: 9000 }).catch(() => { throw new Error('the duplicate did not show the sign-in screen after a 401'); });
    // The original answers again (the duplicate moves) and retries its own failing save.
    await D.waitForTimeout(Math.max(0, 9500 - (Date.now() - t0)) + 6000);
    await D.unroute('**/api/budget');
    await t.failPuts(D);
    await D.fill('#auth-form input[name="email"]', t.u.email);
    await D.fill('#auth-password', 'fictional-password-1');
    await D.click('#auth-submit');
    await D.waitForSelector('#app:not([hidden])', { timeout: 9000 });
    await D.waitForTimeout(1500);
    if (await t.value(D, 'Eating out') !== '555.00') throw new Error(`signed in again, the duplicate shows Eating out ${await t.value(D, 'Eating out')}, not its unsent 555.00`);
    await t.closeFailing(A);
    await t.closeFailing(D);
    const Q = await t.open();
    if (await t.value(Q, 'Eating out') !== '555.00' && !await t.holding(Q, 'Eating out', 55500)) throw new Error(`once both are closed, the next tab shows Eating out ${await t.value(Q, 'Eating out')} and no copy holds the duplicate's 555.00`);
  } finally {
    await t.context.close();
  }
});

// APP-CORE fix-4 review (P2): signing out while a refused save waits leaves no copy on the device,
// even when the 5 s copy check comes due while signing out is still under way (the cache cleanup,
// slowed down here).
check('sign-out-stops-copy-check', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const t = await ownTabs(page, 'signout', {}, 'dup');
  try {
    const A = await t.open();
    await A.route('**/api/budget', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Fictional refusal.' }) }) : r.continue()));
    await t.set(A, 'Groceries', '222');
    await A.waitForTimeout(1500);
    if (!await t.holding(A, 'Groceries', 22200)) throw new Error('fixture: the refused change is in no copy');
    await A.waitForTimeout(2000);
    await A.evaluate(() => { if (window.caches) { const keys = caches.keys.bind(caches); caches.keys = () => new Promise((r) => setTimeout(() => r(keys()), 6000)); } });
    await A.evaluate(() => document.querySelector('[data-action="logout"]').click());
    await A.waitForSelector('#auth:not([hidden])', { timeout: 15000 });
    await A.waitForTimeout(6500);
    const n = await t.holding(A, 'Groceries', 22200);
    if (n) throw new Error(`after signing out, ${n} copy(ies) on the device still hold the refused change`);
  } finally {
    await t.context.close();
  }
});

// Re-review of I7 (plain http): a tab waiting on its own version choice is busy while a new tab
// opens, takes its copy and gets "Take the latest version". The waiting tab sends nothing until a
// version is picked, so it must store its changes on the device again by itself.
check('waiting-tab-stores-copy-again', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const t = await ownTabs(page, 'waiting', mode);
  try {
    const Bt = await t.open({ failing: true });
    await t.set(Bt, 'Groceries', '222');
    await Bt.waitForTimeout(1200);
    const s = await t.u.server();
    const other = B.fromJSON(s.budget);
    B.setAssigned(other, t.u.month, t.u.ids.Rent, 11100);
    const put = await fetch(`${t.api}/api/budget`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: t.u.cookie, Origin: t.api, 'If-Match': String(s.revision) }, body: JSON.stringify(other) });
    if (put.status !== 200) throw new Error(`the other device's save: ${put.status}`);
    await t.unfail(Bt);
    await Bt.evaluate(() => window.dispatchEvent(new Event('online')));
    await Bt.waitForFunction(() => document.getElementById('conflict-dialog').open, null, { timeout: 9000 })
      .catch(() => { throw new Error('the tab was not asked which version to keep'); });
    await Bt.waitForTimeout(500);
    await busy(Bt, 3000);
    const C = await t.open();
    if (await t.choice(C)) await C.click('#conflict-theirs');
    await C.waitForTimeout(3000 + 6500); // B is busy, then has had time to check its copy
    if (!await t.holding(C, 'Groceries', 22200)) throw new Error('the tab waiting on its version choice did not store its Groceries 222 on the device again');
  } finally {
    await t.context.close();
  }
});

// Re-review of I7 (HTTPS): a tab whose own Web Lock claim fails still leaves alone the copy of a
// tab that holds its lock.
check('failed-lock-claim-leaves-open-tabs-copy', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const t = await ownTabs(page, 'claim');
  try {
    const Bt = await t.open({ failing: true });
    const groceries = await t.value(Bt, 'Groceries');
    await t.set(Bt, 'Groceries', '222');
    await Bt.waitForTimeout(1200);
    const C = await t.open({ failing: true, init: () => {
      const request = LockManager.prototype.request;
      LockManager.prototype.request = function (name, opts, cb) {
        if (typeof name === 'string' && name.startsWith('envelo.tab.')) {
          const signal = opts && opts.signal;
          return new Promise((_, reject) => { if (signal) signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); });
        }
        return request.call(this, name, opts, cb);
      };
    } });
    await C.waitForTimeout(800);
    if (await t.value(C, 'Groceries') !== groceries) throw new Error(`a tab whose lock claim failed opened the copy of a tab that holds its lock (Groceries ${await t.value(C, 'Groceries')})`);
    if (!await t.holding(Bt, 'Groceries', 22200)) throw new Error("the open tab's copy (Groceries 222) is gone");
  } finally {
    await t.context.close();
  }
});

// The checks on copies of unsent changes again, without Web Locks (plain http).
for (const name of ['offline-reload-no-false-conflict', 'two-tabs-keep-unsent-copy', 'late-save-answer-after-sign-out',
  'opening-tab-leaves-open-tabs-copy', 'take-latest-in-new-tab-keeps-open-tabs-copy', 'closed-tab-leaves-no-stale-copy',
  'reloaded-tab-opens-own-copy', 'reload-after-failed-save-leaves-no-copy', 'duplicate-tab-keeps-originals-edit', 'duplicate-tab-signed-out-keeps-edit',
  'waiting-tab-stores-copy-again']) {
  const { fn } = checks.find((c) => c.name === name);
  check(`${name}-nolocks`, (page, ctx) => fn(page, ctx, { noLocks: true }));
}

// ---- runner ----

// 0.4.1 CSS-STUDIO: every text input shows a focus indicator (outline, ring or border change) that stands
// 3:1 from the surface behind it. Budget, accounts, one register, Transactions, Payees, Shared, the bank-file
// and Reconcile dialogs.
check('inputs-show-focus', async (page, ctx) => {
  if (ctx.style !== 'studio') return;
  const scan = async (scope, label) => {
    await page.keyboard.press('Shift');
    const n = await page.evaluate((sc) => {
      const els = [...document.querySelectorAll(`${sc} input`)].filter((e) => !/^(checkbox|radio|file|hidden|range|button|submit)$/.test(e.type) && e.getClientRects().length && !e.disabled);
      els.forEach((e, i) => e.setAttribute('data-ifx', i));
      return els.length;
    }, scope);
    const bad = [];
    for (let i = 0; i < Math.min(n, 12); i++) {
      const sel = `${scope} input[data-ifx="${i}"]`;
      const read = () => page.evaluate(([s, f]) => {
        const el = document.querySelector(s);
        const ratio = new Function(`return (${f})()`)();
        const cs = getComputedStyle(el);
        let q = el.parentElement; let surf = 'rgb(255, 255, 255)';
        while (q) { const b = getComputedStyle(q).backgroundColor; if (!/rgba\(.*, 0\)$/.test(b) && b !== 'transparent') { surf = b; break; } q = q.parentElement; }
        const shadow = cs.boxShadow === 'none' ? null : (cs.boxShadow.match(/rgba?\([^)]*\)/) || [null])[0];
        const ring = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 ? cs.outlineColor : null;
        return { ring, shadow, border: cs.borderTopColor, surf, ringR: ring ? ratio(ring, surf) : 0, shadowR: shadow ? ratio(shadow, surf) : 0, borderR: ratio(cs.borderTopColor, surf) };
      }, [sel, contrastFn.toString()]);
      await page.locator(sel).first().evaluate((e) => e.blur());
      const before = await read();
      await page.locator(sel).first().focus();
      await page.waitForTimeout(260);
      const after = await read();
      const changed = after.ring !== before.ring || after.shadow !== before.shadow || after.border !== before.border;
      const best = Math.max(after.ringR, after.shadowR, after.borderR);
      if (!changed || best < 3) bad.push(`${label} input #${i}: changed=${changed} best ${best.toFixed(2)} ${JSON.stringify(after)}`);
      await page.locator(sel).first().evaluate((e) => e.blur());
    }
    await page.evaluate((sc) => document.querySelectorAll(`${sc} input[data-ifx]`).forEach((e) => e.removeAttribute('data-ifx')), scope);
    return bad;
  };
  const out = [];
  if (['budget', 'accounts', 'search', 'payees', 'shared', 'goals', 'loans'].includes(ctx.view)) out.push(...await scan(`#view-${ctx.view}`, ctx.view));
  if (ctx.view === 'accounts') {
    await page.evaluate(() => document.querySelector('#view-accounts [data-action="bank-import"]').click());
    await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
    await page.setInputFiles('#csv-file', { name: 'bank.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV_SAMPLE) });
    await page.waitForSelector('#csv-dialog .csv-preview', { timeout: 3000 });
    out.push(...await scan('#csv-dialog', 'csv-dialog'));
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await page.evaluate(() => document.querySelector('#view-accounts [data-action="open-account"]').click());
    await page.waitForFunction(() => !document.getElementById('view-account').hidden, null, { timeout: 3000 });
    out.push(...await scan('#view-account', 'account'));
    await page.evaluate(() => document.querySelector('#acct-reconcile, [data-action="reconcile"]').click());
    await page.waitForSelector('#reconcile-dialog[open]', { timeout: 3000 });
    out.push(...await scan('#reconcile-dialog', 'reconcile-dialog'));
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await page.evaluate(() => document.querySelector('[data-action="back-to-accounts"]').click());
    await page.waitForFunction(() => !document.getElementById('view-accounts').hidden, null, { timeout: 3000 });
  }
  if (out.length) throw new Error(out.join('; '));
});

// 0.4.1 CSS-STUDIO: a money value in the KPI cards never wraps mid-number.
check('studio-kpi-no-wrap', async (page, ctx) => {
  if (ctx.style !== 'studio' || ctx.view !== 'budget') return;
  const bad = await page.evaluate(() => [...document.querySelectorAll('#kpis .kpi .amount')].filter((e) => e.getClientRects().length).flatMap((e) => {
    const r = document.createRange(); r.selectNodeContents(e);
    const lines = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
    const out = [];
    if (lines.size > 1) out.push(`"${e.textContent}" wraps onto ${lines.size} lines`);
    if (e.scrollWidth > e.clientWidth + 1) out.push(`"${e.textContent}" overflows (${e.scrollWidth} > ${e.clientWidth})`);
    return out;
  }));
  if (bad.length) throw new Error(bad.join('; '));
  // Round 1: long amounts (and negatives) fit their card at every width: no clipping, no overlap, no break.
  const vp = page.viewportSize();
  const long = [];
  try {
    for (const w of [320, 375, 390, 768, 1024, 1200, 1280, 1300, 1399, 1440]) {
      await page.setViewportSize({ width: w, height: vp.height });
      await page.waitForTimeout(120);
      const res = await page.evaluate(() => {
        const out = [];
        const kpis = [...document.querySelectorAll('#kpis .kpi')].filter((k) => k.getClientRects().length);
        for (const text of ['\u20ac999,999,999.99', '-\u20ac999,999,999.99', '\u20ac1,089,000.00']) {
          const saved = kpis.map((k) => { const a = k.querySelector('.amount'); const t = a.innerHTML; const l = a.style.getPropertyValue('--len'); a.textContent = text; a.style.setProperty('--len', text.length); return [a, t, l]; });
          for (const k of kpis) {
            const a = k.querySelector('.amount'); if (!a) continue;
            const r = document.createRange(); r.selectNodeContents(a);
            const rects = [...r.getClientRects()]; const kr = k.getBoundingClientRect();
            const lines = new Set(rects.map((x) => Math.round(x.top)));
            const right = Math.max(...rects.map((x) => x.right)); const left = Math.min(...rects.map((x) => x.left));
            if (lines.size > 1) out.push(`${text} wraps (${lines.size} lines)`);
            if (right > kr.right - 1 || left < kr.left + 1 || a.scrollWidth > a.clientWidth + 1) out.push(`${text} spills the card by ${Math.round(Math.max(right - kr.right, kr.left - left, a.scrollWidth - a.clientWidth))}px`);
          }
          saved.forEach(([a, t, l]) => { a.innerHTML = t; a.style.setProperty('--len', l); });
        }
        return out;
      });
      if (res.length) long.push(`@${w}: ${[...new Set(res)].join(', ')}`);
      if (w === 1280 || w === 1440) {
        const sizes = await page.evaluate(() => ({ rta: parseFloat(getComputedStyle(document.querySelector('#kpis .kpi.rta .amount')).fontSize), others: [...document.querySelectorAll('#kpis .kpi:not(.rta):not(.pace) .amount')].map((a) => parseFloat(getComputedStyle(a).fontSize)) }));
        if (sizes.rta < 30) long.push(`@${w}: Ready to Assign amount is ${sizes.rta}px, expected 30+`);
        if (sizes.others.some((x) => x < 26)) long.push(`@${w}: other KPI amounts are ${sizes.others.join('/')}px, expected 26+`);
        if (sizes.rta <= Math.max(...sizes.others)) long.push(`@${w}: Ready to Assign (${sizes.rta}px) is not larger than the others`);
      }
    }
  } finally {
    await page.setViewportSize(vp);
  }
  if (long.length) throw new Error(long.join(' | '));
});

// 0.4.1 CSS-STUDIO round 1: the focus ring stays 3:1 on the tinted sidebar cards and the recap banner (dark and light).
check('studio-card-focus-ring', async (page, ctx) => {
  if (ctx.style !== 'studio' || ctx.view !== 'budget') return;
  await page.keyboard.press('Shift');
  const sels = '#side-goal a, #side-goal button, #side-loan a, #side-loan button, #side-streak a, #side-streak button, .recap-banner a, .recap-banner button';
  const n = await page.locator(sels).count();
  const bad = [];
  let seen = 0;
  for (let i = 0; i < n; i++) {
    const loc = page.locator(sels).nth(i);
    if (!await loc.isVisible()) continue;
    seen++;
    await loc.focus();
    const r = await page.evaluate((fn) => {
      const ratio = new Function(`return (${fn})()`)();
      const el = document.activeElement; const cs = getComputedStyle(el);
      let q = el.parentElement; let bg = 'rgb(255, 255, 255)';
      while (q) { const b = getComputedStyle(q).backgroundColor; if (!/rgba\(.*, 0\)$/.test(b) && b !== 'transparent') { bg = b; break; } q = q.parentElement; }
      return { label: (el.textContent || '').trim().slice(0, 20), fv: el.matches(':focus-visible'), style: cs.outlineStyle, w: parseFloat(cs.outlineWidth), color: cs.outlineColor, bg, ratio: ratio(cs.outlineColor, bg) };
    }, contrastFn.toString());
    if (!r.fv || r.style === 'none' || r.w < 2 || r.ratio < 3) bad.push(`"${r.label}" ring ${r.color} on ${r.bg}: ${r.ratio.toFixed(2)}:1 (${r.style} ${r.w}px, fv ${r.fv})`);
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
  }
  if (ctx.width >= 1200 && !seen) throw new Error('no focusable control found on the sidebar cards or recap banner');
  if (bad.length) throw new Error(bad.join('; '));
});

// 0.4.1 CARRY (I5): the envelope dialog says from which month overspending
// carries; ticking or unticking it changes that month on, never earlier ones.
// The demo's Fun money is overspent by 13.00 this month.
check('carry-overspending-dialog', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  const nav = async (action) => {
    await page.evaluate((a) => {
      const els = [...document.querySelectorAll(`[data-action="${a}"]`)];
      (els.find((e) => e.offsetParent !== null) || els[0]).click();
    }, action);
    await page.waitForTimeout(150);
  };
  const rta = () => page.$eval('#kpis .kpi.rta .amount', (el) => el.textContent.trim());
  const funAvail = () => page.evaluate(() => {
    const link = [...document.querySelectorAll('#envelope-rows .env-link')].find((b) => b.textContent === 'Fun money');
    const chip = link && link.closest('.env-row').querySelector('.avail');
    return chip ? chip.textContent.trim() : '';
  });
  const openDialog = async () => {
    await selectEnv(page, 'Fun money');
    await page.click('#inspector-detail [data-action="edit-target"]');
    await page.waitForSelector('#target-dialog[open]', { timeout: 3000 });
  };
  const box = () => page.evaluate(() => {
    const f = document.getElementById('target-form');
    const text = document.getElementById('carry-text');
    return { checked: f.carryOverspending.checked, text: text ? text.textContent.replace(/\s+/g, ' ').trim() : '(no #carry-text)' };
  });
  const save = async () => {
    await page.click('#target-form button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#target-dialog[open]'), null, { timeout: 3000 });
  };
  const { now, fm } = await page.evaluate(() => {
    const d = new Date();
    const [y, m] = [d.getFullYear(), d.getMonth()];
    const name = (k) => new Date(y, m + k, 1).toLocaleString(undefined, { month: 'short', year: 'numeric' });
    return { now: `${y}-${String(m + 1).padStart(2, '0')}`, fm: { now: name(0), next: name(1) } };
  });
  const expect = (got, want, what) => { if (got !== want) throw new Error(`${what}: "${got}", expected "${want}"`); };
  try {
    // Before: this month, last month, and next month (which pays for the 13.00).
    const before = { now: await rta(), fun: await funAvail() };
    await nav('prev-month'); before.prev = await rta();
    await nav('next-month'); await nav('next-month'); before.next = await rta();
    await nav('prev-month');
    if (before.next === before.now) throw new Error(`next month's Ready to Assign ${before.next} does not pay for the overspending`);
    // Ticked this month: "from <this month>", saved as a range from it.
    await openDialog();
    let r = await box();
    if (r.checked) throw new Error('the carry box is ticked before ticking it');
    expect(r.text, `Carry overspending from ${fm.now}`, 'unticked label');
    await page.check('#target-form input[name="carryOverspending"]');
    expect((await box()).text, `Carry overspending from ${fm.now}`, 'label after ticking');
    await save();
    const saved = await waitSaved(mock, (b) => b.envelopes.some((e) => e.name === 'Fun money' && Array.isArray(e.carryRanges)));
    const fun = saved.envelopes.find((e) => e.name === 'Fun money');
    expect(JSON.stringify(fun.carryRanges), JSON.stringify([{ from: now }]), 'saved carry months');
    if (fun.carryOverspending) throw new Error('the all-months flag was saved');
    // This month and last month read as before; next month keeps the 13.00 in Fun money.
    expect(await rta(), before.now, "this month's Ready to Assign");
    expect(await funAvail(), before.fun, "this month's Fun money");
    await nav('prev-month'); expect(await rta(), before.prev, "last month's Ready to Assign");
    await nav('next-month'); await nav('next-month');
    expect(await rta(), before.now, "next month's Ready to Assign (the overspending stays in Fun money)");
    expect(await funAvail(), before.fun, "next month's Fun money");
    // Next month: ticked, "from <this month>". Unticked there: "from <next month>".
    await openDialog();
    r = await box();
    if (!r.checked) throw new Error('the carry box is not ticked next month');
    expect(r.text, `Carry overspending from ${fm.now}`, 'ticked label next month');
    await page.uncheck('#target-form input[name="carryOverspending"]');
    expect((await box()).text, `Carry overspending from ${fm.next}`, 'label after unticking next month');
    await save();
    const saved2 = await waitSaved(mock, (b) => { const e = b.envelopes.find((x) => x.name === 'Fun money'); return e && JSON.stringify(e.carryRanges) !== JSON.stringify([{ from: now }]); });
    expect(JSON.stringify(saved2.envelopes.find((e) => e.name === 'Fun money').carryRanges), JSON.stringify([{ from: now, until: now }]), 'saved after unticking');
    expect(await rta(), before.now, "next month's Ready to Assign after unticking");
    // Back to this month: it still carries, this month only.
    await nav('prev-month');
    await openDialog();
    r = await box();
    if (!r.checked) throw new Error('the carry box is not ticked this month after unticking next month');
    expect(r.text, `Carry overspending in ${fm.now}`, 'label for one month');
    await page.click('#target-form [data-action="close-target"]');
    expect(await rta(), before.now, "this month's Ready to Assign at the end");
  } finally {
    await mock.done();
  }
});

// ---- 0.4.2 VISCLASSIC ----

// VS-6: form fields read at body size, normal weight (Classic's label caption font used to leak into them).
check('classic-field-font', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'classic' || ctx.theme !== 'light') return;
  const bad = await page.evaluate(() => [...document.querySelectorAll('#view-settings .stack label :is(input, select, textarea)')]
    .filter((e) => e.getClientRects().length && !['checkbox', 'radio', 'range', 'file', 'color'].includes(e.type))
    .map((e) => ({ n: e.name || e.id || e.type, s: parseFloat(getComputedStyle(e).fontSize), w: Number(getComputedStyle(e).fontWeight) }))
    .filter((f) => f.s < 15 || f.w > 500).map((f) => `${f.n} ${f.s}px/${f.w}`));
  if (bad.length) throw new Error(`Settings fields too small or heavy: ${bad.join(', ')}`);
});

// VS-8: Classic at tablet widths keeps envelope names readable and the Assigned box inside its column.
check('classic-names-readable', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'classic' || ctx.theme !== 'light' || ctx.width !== 1000) return;
  try {
    for (const w of [900, 1000, 1100, 1199]) {
      await setSize(page, w);
      const r = await page.evaluate(() => ({
        cut: [...document.querySelectorAll('#envelope-rows .env-link')]
          .filter((e) => e.getClientRects().length && e.textContent.trim().length <= 20 && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1))
          .map((e) => e.textContent.trim()),
        out: [...document.querySelectorAll('#envelope-rows input.amt')].filter((i) => i.getBoundingClientRect().right > i.parentElement.getBoundingClientRect().right + 0.5).length,
      }));
      if (r.cut.length) throw new Error(`at ${w}px envelope names are cut: ${r.cut.join(', ')}`);
      if (r.out) throw new Error(`at ${w}px ${r.out} Assigned boxes overflow their column`);
    }
  } finally { await setSize(page, ctx.width); }
});

// VS-7: the printed Budget is a table at A4 width in both styles: full short names, the three group totals,
// no phone card labels, and the Fund column's space given to the numbers.
check('print-budget-table', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  try {
    await setSize(page, 688, 1000);
    await page.emulateMedia({ media: 'print' });
    const r = await page.evaluate(() => {
      const shown = (e) => e.getClientRects().length > 0;
      const rows = [...document.querySelectorAll('#envelope-rows .env-row')].filter(shown);
      const gh = [...document.querySelectorAll('#envelope-rows .gh')].filter(shown)[0];
      return {
        cut: rows.map((x) => x.querySelector('.env-link')).filter((e) => e.textContent.trim().length <= 20 && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.trim()),
        cols: getComputedStyle(rows[0]).gridTemplateColumns.split(' ').length,
        labels: rows.filter((x) => getComputedStyle(x.querySelector('.c[data-label]'), '::before').content !== 'none').length,
        totals: gh ? [...gh.querySelectorAll('.tot')].filter(shown).length : 0,
        over: document.documentElement.scrollWidth - innerWidth,
      };
    });
    if (r.cut.length) throw new Error(`printed names are cut: ${r.cut.join(', ')}`);
    if (r.cols !== 4) throw new Error(`printed rows have ${r.cols} columns, expected 4`);
    if (r.labels) throw new Error(`${r.labels} printed rows still carry the phone card labels`);
    if (r.totals !== 3) throw new Error(`printed group header shows ${r.totals} totals, expected Assigned, Spent and Available`);
    if (r.over > 0) throw new Error(`the printed Budget is ${r.over}px wider than the page`);
  } finally { await page.emulateMedia({ media: 'screen' }); await setSize(page, ctx.width); }
});

// A second browser context with the same session and saved look, without the service worker
// (page.route does not see requests a service worker answers).
const freshContext = async (page, ctx) => {
  const c = await page.context().browser().newContext({ serviceWorkers: 'block', viewport: { width: ctx.width, height: 900 } });
  await c.addCookies(await page.context().cookies());
  await c.addInitScript(([st, th]) => { try { localStorage.setItem('envelo.style', st); localStorage.setItem('envelo.theme', th); } catch { /* ignore */ } }, [ctx.style, ctx.theme]);
  return c;
};

// VS-10: the first paint uses the saved style and theme (a blocking script in the head), before app.js runs.
check('first-paint-theme', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440) return;
  const c = await freshContext(page, ctx);
  const p = await c.newPage();
  try {
    await p.route(/\/src\/app\.js/, (route) => route.abort());
    await p.goto(page.url().split('#')[0]);
    const r = await p.evaluate(() => ({
      style: document.documentElement.dataset.style, theme: document.documentElement.dataset.theme,
      bar: document.querySelector('meta[name="theme-color"]').content, bg: getComputedStyle(document.body).backgroundColor,
    }));
    const want = ctx.style === 'classic' ? '#ff5a3c' : ctx.theme === 'dark' ? '#121314' : '#fbfaf7';
    if (r.style !== ctx.style || r.theme !== ctx.theme) throw new Error(`before app.js: style ${r.style}, theme ${r.theme}; saved ${ctx.style}/${ctx.theme}`);
    if (r.bar !== want) throw new Error(`before app.js the theme-color is ${r.bar}, expected ${want}`);
    const lum = r.bg.match(/\d+/g).slice(0, 3).map(Number).reduce((a, b) => a + b, 0) / 3;
    if ((ctx.theme === 'dark') !== (lum < 128)) throw new Error(`before app.js the page is ${r.bg} for the ${ctx.theme} theme`);
  } finally { await c.close(); }
});

// VS-16: while the budget loads there is a brand and a "Loading" line, not a blank page; it goes once the app shows.
check('loading-state', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 1440 || ctx.theme !== 'light') return;
  const c = await freshContext(page, ctx);
  const p = await c.newPage();
  let release;
  const gate = new Promise((res) => { release = res; });
  try {
    await p.route(/\/api\/budget/, async (route) => { await gate; await route.continue(); });
    await p.goto(page.url().split('#')[0]);
    await p.waitForTimeout(300);
    const text = await p.evaluate(() => document.body.innerText.trim());
    if (!/Loading/.test(text)) throw new Error(`the page is blank while loading (text: "${text.slice(0, 60)}")`);
    release();
    await p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    const after = await p.evaluate(() => !!document.getElementById('boot'));
    if (after) throw new Error('the loading block stays in the page after the app shows (browsers without :has() would be covered by it)');
  } finally { release(); await c.close(); }
});

// VS-12: an all-zero chart draws a sensible axis, not five "€0" ticks.
check('empty-chart-axis', async (page, ctx) => {
  if (ctx.view !== 'reports' || ctx.width !== 1440 || ctx.theme !== 'light') return;
  const out = await page.evaluate(() => {
    const fmtAxis = (v) => `€${Math.round(v / 100)}`;
    const ticks = (draw) => {
      const div = document.createElement('div'); div.style.width = '600px'; document.body.appendChild(div);
      draw(div);
      const t = [...div.querySelectorAll('.chart-axis')].map((x) => x.textContent).filter((x) => x.startsWith('€'));
      div.remove();
      return t;
    };
    const series = [{ name: 's', color: '#000', values: [0, 0] }];
    return {
      columns: ticks((d) => Charts.columns(d, { labels: ['a', 'b'], series, fmt: fmtAxis, fmtAxis, label: 'x' })),
      lines: ticks((d) => Charts.lines(d, { labels: ['a', 'b'], series, fmt: fmtAxis, fmtAxis, label: 'y' })),
    };
  });
  for (const [n, l] of Object.entries(out)) if (l.length > 1 && new Set(l).size < 2) throw new Error(`${n}: every y-axis tick reads ${l[0]} (${l.join(' ')})`);
});

// Print: Settings prints under its own heading; Goals says which month its progress is for.
check('print-settings-goals-heading', async (page, ctx) => {
  if (ctx.width !== 1440 || ctx.theme !== 'light' || (ctx.view !== 'settings' && ctx.view !== 'goals')) return;
  await page.emulateMedia({ media: 'print' });
  try {
    const r = await page.evaluate((view) => {
      const shown = (e) => e.getClientRects().length > 0;
      const sec = document.getElementById(`view-${view}`);
      const heads = [...sec.querySelectorAll('.page-h')].filter(shown).map((e) => e.textContent.trim());
      const note = document.getElementById('goals-month');
      const pad = getComputedStyle(sec).paddingTop;
      return { heads, note: note && shown(note) ? note.textContent.trim() : '', pad };
    }, ctx.view);
    const want = ctx.view === 'settings' ? 'Settings' : 'Goals';
    if (!r.heads.includes(want)) throw new Error(`${ctx.view} prints without the heading "${want}" (${r.heads.join(', ') || 'none'})`);
    if (ctx.view === 'goals' && !/^Progress as of \S+ \d{4}$/.test(r.note)) throw new Error(`printed Goals does not name its month ("${r.note}")`);
    if (r.pad !== '0px') throw new Error(`#view-${ctx.view} prints with ${r.pad} of top padding`);
  } finally { await page.emulateMedia({ media: 'screen' }); }
});

// VS-17: an empty list says why: nothing yet (no filter) or nothing matching (a filter), and the
// message spans the whole phone card layout instead of a ~60px column.
check('empty-state-wording', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width !== 390 || ctx.theme !== 'light') return;
  const c = await freshContext(page, ctx);
  const p = await c.newPage();
  try {
    await p.route(/\/api\/budget/, (route) => (route.request().method() === 'GET'
      ? route.fulfill({ contentType: 'application/json', body: JSON.stringify({ budget: null, revision: 0 }) }) : route.continue()));
    await p.goto(page.url().split('#')[0]);
    await p.waitForSelector('#app:not([hidden])');
    const open = async (v) => {
      await p.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
      await p.evaluate((view) => { const els = [...document.querySelectorAll(`[data-view="${view}"]`)]; (els.find((e) => e.offsetParent) || els[0]).click(); }, v);
      await p.waitForFunction((view) => !document.getElementById(`view-${view}`).hidden, v);
    };
    const empty = (sel) => p.evaluate((q) => { const td = document.querySelector(`${q} td.empty`); const t = td && td.closest('table'); return td && { text: td.textContent.trim(), w: td.getBoundingClientRect().width, tw: t.getBoundingClientRect().width }; }, sel);
    await open('payees');
    let r = await empty('#payee-rows');
    if (!r || !/^No payees yet/.test(r.text)) throw new Error(`Payees with no transactions says "${r && r.text}"`);
    if (r.w < r.tw * 0.7) throw new Error(`the Payees empty message is ${Math.round(r.w)}px wide in a ${Math.round(r.tw)}px table`);
    await p.fill('#payee-q', 'zzz'); // still nothing at all: the empty message stays as it was, full width
    r = await empty('#payee-rows');
    if (!r || r.w < r.tw * 0.7) throw new Error(`a filtered empty Payees list is ${r && Math.round(r.w)}px wide in a ${r && Math.round(r.tw)}px table`);
    await open('search');
    r = await empty('#search-rows');
    if (!r || !/^No transactions yet/.test(r.text)) throw new Error(`Transactions with none and no filter says "${r && r.text}"`);
  } finally { await c.close(); }
  // With data and a filter that matches nothing the old wording stays.
  const goTo = (v) => page.evaluate((view) => { const els = [...document.querySelectorAll(`[data-view="${view}"]`)]; (els.find((e) => e.offsetParent) || els[0]).click(); }, v);
  const emptyText = (sel) => page.evaluate((q) => (document.querySelector(`${q} td.empty`) || {}).textContent, sel);
  const typed = {};
  try {
    await goTo('payees'); await page.fill('#payee-q', 'zzz'); await page.waitForTimeout(150); typed.payees = await emptyText('#payee-rows');
    await goTo('search'); await page.fill('#search-q', 'zzz'); await page.waitForTimeout(150); typed.search = await emptyText('#search-rows');
  } finally {
    await page.fill('#search-q', ''); await goTo('payees'); await page.fill('#payee-q', ''); await goTo('budget');
  }
  if (typed.payees !== 'No payees match.') throw new Error(`Payees with a filter says "${typed.payees}"`);
  if (typed.search !== 'Nothing matches.') throw new Error(`Transactions with a filter says "${typed.search}"`);
});

// ---- 0.4.2 VISSTUDIO: Studio look fixes ----
const studioOnce = (ctx, view, theme = 'light') => ctx.style === 'studio' && ctx.view === view && ctx.width === 1440 && (!theme || ctx.theme === theme);
const withSize = async (page, w, fn, h = 900) => {
  const vp = page.viewportSize();
  try { await setSize(page, w, h); return await fn(); } finally { await page.setViewportSize(vp); await page.waitForTimeout(100); }
};

// VIS-5: the page header, KPI row, banner, envelope table and inspector share one left and one right edge.
check('studio-content-edges', async (page, ctx) => {
  if (!studioOnce(ctx, 'budget')) return;
  const bad = [];
  for (const w of [768, 900, 1000, 1200, 1280, 1399, 1440]) {
    const r = await withSize(page, w, () => page.evaluate(() => {
      const box = (s) => { const e = document.querySelector(s); return e && e.getClientRects().length ? e.getBoundingClientRect() : null; };
      const kpis = [...document.querySelectorAll('#kpis .kpi')];
      const insp = box('#inspector');
      return {
        head: box('#page-head .arr').left, kpiL: kpis[0].getBoundingClientRect().left, kpiR: kpis[kpis.length - 1].getBoundingClientRect().right,
        groupL: box('#envelope-rows .group').left, groupR: box('#envelope-rows .group').right, banner: box('.recap-banner') ? box('.recap-banner').left : null,
        inspR: insp && innerWidth >= 1200 ? insp.right : null,
      };
    }));
    const near = (a, b) => Math.abs(a - b) <= 1;
    if (!near(r.head, r.kpiL) || !near(r.kpiL, r.groupL)) bad.push(`@${w}: left edges head ${r.head} / KPIs ${r.kpiL} / table ${r.groupL}`);
    if (r.banner !== null && !near(r.banner, r.groupL)) bad.push(`@${w}: banner ${r.banner} vs table ${r.groupL}`);
    if (!near(r.kpiR, r.inspR !== null ? r.inspR : r.groupR)) bad.push(`@${w}: right edges KPIs ${r.kpiR} / ${r.inspR !== null ? 'inspector' : 'table'} ${r.inspR !== null ? r.inspR : r.groupR}`);
  }
  if (bad.length) throw new Error(bad.join(' | '));
});

// VIS-6, 7, 15: calm recap and streak cards, no coral outside Ready to Assign / selection / focus, quiet Assigned inputs.
check('studio-calm-cards-no-stray-coral', async (page, ctx) => {
  if (!studioOnce(ctx, 'budget', null)) return;
  const lum = (c) => { const m = c.match(/[\d.]+/g).map(Number); const k = c.startsWith('color(') ? 1 : 255; return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / k; };
  const r = await page.evaluate(() => {
    const cs = (s, p) => { const e = document.querySelector(s); return e && e.getClientRects().length ? getComputedStyle(e)[p] : null; };
    const colour = (v) => { const p = document.createElement('i'); p.style.color = `var(${v})`; document.body.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; };
    return {
      coral: colour('--coral'), card: colour('--card'), banner: cs('.recap-banner', 'backgroundColor'), bannerW: cs('.recap-banner', 'fontWeight'), bannerB: cs('.recap-banner', 'borderTopColor'),
      streak: cs('.side-streak', 'backgroundColor'), bigbar: cs('.bigbar', 'height'), amt: cs('#envelope-rows input.amt', 'backgroundColor'), marker: cs('#kpis .pbar b', 'backgroundColor'),
    };
  });
  const bad = [];
  for (const [name, bg] of [['recap banner', r.banner], ['streak card', r.streak]]) {
    if (!bg) continue;
    // Within 0.12 of the card's brightness: a tint of the card, not the yellow poster (dark #e9d68a is 0.84 bright).
    if (Math.abs(lum(bg) - lum(r.card)) > 0.12) bad.push(`${name} background ${bg} is not a tint of the card ${r.card}`);
  }
  if (r.banner && Number(r.bannerW) > 600) bad.push(`recap banner weight ${r.bannerW}`);
  if (r.banner && r.bannerB === 'rgb(22, 22, 22)') bad.push('recap banner keeps the black poster border');
  if (r.bigbar && parseFloat(r.bigbar) > 8) bad.push(`goal bar is ${r.bigbar} tall`);
  if (r.amt !== 'rgba(0, 0, 0, 0)') bad.push(`Assigned input background ${r.amt}, expected transparent`);
  if (r.marker === r.coral) bad.push('the pace marker is coral');
  await selectEnv(page, 'Groceries');
  const cur = await page.evaluate(() => { const e = document.querySelector('.insp-bar.current .insp-fill'); return e && e.getClientRects().length ? getComputedStyle(e).backgroundColor : null; });
  if (cur === r.coral) bad.push('the current-month bar in the details is coral');
  await closeInspector(page);
  if (bad.length) throw new Error(bad.join('; '));
});

// VIS-8: money keeps tabular figures wherever it is shown (the font shorthand used to reset them).
check('studio-money-tabular', async (page, ctx) => {
  if (ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const bad = await page.evaluate((view) => {
    const root = document.getElementById(`view-${view}`);
    const out = new Set();
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      if (!/[€$£]\s?\d|\d+[.,]\d\d/.test(n.nodeValue)) continue;
      const el = n.parentElement;
      if (!el.getClientRects().length || el.closest('svg, #kpis .amount')) continue;
      if (!/tabular/.test(getComputedStyle(el).fontVariantNumeric)) out.add(`${el.tagName.toLowerCase()}.${String(el.className).split(' ').join('.')} "${n.nodeValue.trim().slice(0, 20)}"`);
    }
    return [...out].slice(0, 6);
  }, ctx.view);
  if (bad.length) throw new Error(`not tabular: ${bad.join('; ')}`);
});

// VIS-23: the money that flies over the page uses the Studio face, not Classic's serif.
check('studio-flying-money-font', async (page, ctx) => {
  if (!studioOnce(ctx, 'budget')) return;
  const f = await page.evaluate(() => {
    const b = document.createElement('div'); b.className = 'bill'; b.innerHTML = '<span>€</span>'; b.style.cssText = 'position:fixed;left:-999px';
    document.body.appendChild(b);
    const s = getComputedStyle(b.firstChild); const out = { family: s.fontFamily, style: s.fontStyle };
    b.remove();
    return out;
  });
  if (!/Inter/.test(f.family) || /DM Serif|Georgia/.test(f.family) || f.style !== 'normal') throw new Error(`flying money font is ${f.style} ${f.family}`);
});

// Leftover from CSS-STUDIO: Ready to Assign and its sibling cards shrink together (no 10% step for one extra character).
check('studio-kpi-same-size', async (page, ctx) => {
  if (!studioOnce(ctx, 'budget')) return;
  const bad = [];
  for (const w of [320, 390, 1000]) {
    const sizes = await withSize(page, w, () => page.evaluate(() => [...document.querySelectorAll('#kpis .kpi:not(.pace) .amount')].map((a) => parseFloat(getComputedStyle(a).fontSize))));
    if (Math.max(...sizes) - Math.min(...sizes) > 0.5) bad.push(`@${w}: ${sizes.map((x) => x.toFixed(1)).join('/')}`);
  }
  if (bad.length) throw new Error(`KPI amounts differ in size: ${bad.join(' | ')}`);
});

// VIS-14: group totals line up with the row columns, and on phones the three labels share one line.
check('studio-group-totals-align', async (page, ctx) => {
  if (!studioOnce(ctx, 'budget')) return;
  const bad = [];
  const desk = await page.evaluate(() => {
    const gh = document.querySelector('#envelope-rows .gh'); const row = document.querySelector('#envelope-rows .env-row');
    const edge = (el, extra) => { const s = getComputedStyle(el); return el.getBoundingClientRect().right - parseFloat(s.paddingRight) - (extra ? parseFloat(s.borderRightWidth) : 0); };
    return { tot: edge(gh.querySelector('.tot:nth-child(2)')), input: edge(row.querySelector('input.amt'), true) };
  });
  if (Math.abs(desk.tot - desk.input) > 1.5) bad.push(`@1440: Assigned total ends at ${desk.tot.toFixed(1)}, the row amounts at ${desk.input.toFixed(1)}`);
  for (const w of [390, 768]) {
    const r = await withSize(page, w, () => page.evaluate(() => {
      const gh = document.querySelector('#envelope-rows .gh'); const row = document.querySelector('#envelope-rows .env-row');
      const cells = [...row.querySelectorAll(':scope > .c[data-label]')].map((c) => Math.round(c.getBoundingClientRect().top));
      const avail = row.querySelectorAll(':scope > .c[data-label]')[2].getBoundingClientRect().left;
      return { total: gh.querySelector('.tot-avail').getBoundingClientRect().left, avail, cells };
    }));
    if (Math.abs(r.total - r.avail) > 1.5) bad.push(`@${w}: group total starts at ${r.total.toFixed(1)}, the Available column at ${r.avail.toFixed(1)}`);
    if (new Set(r.cells).size > 1) bad.push(`@${w}: Assigned/Spent/Available start at heights ${r.cells.join('/')}`);
  }
  if (bad.length) throw new Error(bad.join(' | '));
});

// VIS-28: a very long group total shortens in place (full value in the tooltip) instead of overlapping its neighbour.
check('studio-group-total-no-overlap', async (page, ctx) => {
  if (!studioOnce(ctx, 'budget')) return;
  const bad = [];
  for (const w of [320, 1000, 1440]) {
    const r = await withSize(page, w, () => page.evaluate(() => {
      const gh = document.querySelector('#envelope-rows .gh');
      const tots = [...gh.querySelectorAll('.tot')].filter((t) => t.getClientRects().length);
      const saved = tots.map((t) => t.textContent);
      tots.forEach((t) => { t.textContent = '€999,999,999,999.99'; });
      const rects = [...gh.children].filter((c) => c.getClientRects().length).map((c) => c.getBoundingClientRect()).sort((x, y) => x.left - y.left);
      let overlap = 0;
      for (let i = 0; i < rects.length - 1; i++) overlap = Math.max(overlap, rects[i].right - rects[i + 1].left);
      const out = { overlap: Math.round(overlap), spill: Math.round(Math.max(...rects.map((r) => r.right)) - gh.getBoundingClientRect().right), titled: tots.every((t) => t.title) };
      tots.forEach((t, i) => { t.textContent = saved[i]; });
      return out;
    }));
    if (r.overlap > 0) bad.push(`@${w}: group header cells overlap by ${r.overlap}px`);
    if (r.spill > 0) bad.push(`@${w}: group header runs ${r.spill}px past its card`);
    if (!r.titled) bad.push(`@${w}: group totals have no tooltip`);
  }
  if (bad.length) throw new Error(bad.join(' | '));
});

// VIS-17: one title size, a Settings title on the same left edge as the other pages, matching sidebar labels, aligned invite row.
check('studio-page-titles-and-forms', async (page, ctx) => {
  if (!studioOnce(ctx, 'settings')) return;
  const r = await page.evaluate(() => {
    const t = document.querySelector('#view-settings .settings-title');
    const co = document.createElement('h2'); co.className = 'page-h'; document.getElementById('view-company').appendChild(co);
    const coSize = getComputedStyle(co).fontSize; co.remove();
    const side = (s) => { const e = document.querySelector(s); const c = getComputedStyle(e); return `${c.fontSize}/${c.fontWeight}/${c.textTransform}`; };
    const input = document.querySelector('#invite-form input'); const btn = document.querySelector('#invite-form button[type="submit"], #invite-form button');
    return { title: t ? [getComputedStyle(t).fontSize, Math.round(t.getBoundingClientRect().left)] : null, coSize, sideH: side('.side-h'), sideSub: side('.side-sub'),
      invite: input && btn ? [Math.round(input.getBoundingClientRect().bottom), Math.round(btn.getBoundingClientRect().bottom)] : null, card: Math.round(document.querySelector('#view-settings .card').getBoundingClientRect().left) };
  });
  const bad = [];
  if (!r.title) bad.push('Settings has no page title');
  else {
    if (r.title[0] !== '22px') bad.push(`Settings title is ${r.title[0]}`);
    if (r.title[1] !== 252) bad.push(`Settings title starts at x=${r.title[1]}, the other pages at 252`);
  }
  if (r.coSize !== '22px') bad.push(`Company title size ${r.coSize}`);
  if (r.sideH !== r.sideSub) bad.push(`sidebar "Accounts" is ${r.sideH} but "Off budget" is ${r.sideSub}`);
  if (r.invite && Math.abs(r.invite[0] - r.invite[1]) > 1) bad.push(`invite input ends at ${r.invite[0]}, its button at ${r.invite[1]}`);
  if (bad.length) throw new Error(bad.join('; '));
});

// VIS-18: Transactions filters share a baseline and Payee is the widest text column.
check('studio-search-layout', async (page, ctx) => {
  if (!studioOnce(ctx, 'search')) return;
  const r = await page.evaluate(() => {
    const f = [...document.querySelectorAll('#view-search .search-filters select, #view-search .search-filters input[type="date"]')].map((e) => [Math.round(e.getBoundingClientRect().top), Math.round(e.getBoundingClientRect().height)]);
    const th = [...document.querySelectorAll('#view-search table thead th')].map((e) => [e.textContent.trim(), Math.round(e.getBoundingClientRect().width)]);
    return { f, th };
  });
  const bad = [];
  if (new Set(r.f.map((x) => x[0])).size > 1 || new Set(r.f.map((x) => x[1])).size > 1) bad.push(`filters (top,height): ${JSON.stringify(r.f)}`);
  const w = Object.fromEntries(r.th);
  if (!(w.Payee >= w.Envelope && w.Payee >= w.Account)) bad.push(`Payee ${w.Payee}px is narrower than Envelope ${w.Envelope} / Account ${w.Account}`);
  if (bad.length) throw new Error(bad.join('; '));
});

// VIS-20: Reports toolbar: sentence-case label, same-height controls.
check('studio-reports-toolbar', async (page, ctx) => {
  if (!studioOnce(ctx, 'reports')) return;
  const r = await page.evaluate(() => ({
    tt: getComputedStyle(document.querySelector('#view-reports .toolbar .inline-label')).textTransform,
    h: [...document.querySelectorAll('#view-reports .toolbar select, #view-reports .toolbar .btn')].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height)),
  }));
  if (r.tt !== 'none') throw new Error(`the "Last" label is ${r.tt}`);
  if (new Set(r.h).size > 1) throw new Error(`toolbar controls have heights ${r.h.join('/')}`);
});

// VIS-11 + 22: chart labels stay inside the card, and every page's charts get the Studio look.
check('studio-charts-labels-and-style', async (page, ctx) => {
  if (!studioOnce(ctx, 'reports')) return;
  const bad = [];
  for (const w of [390, 1024, 1440]) {
    const r = await withSize(page, w, async () => {
      await page.waitForTimeout(250);
      return page.evaluate(() => {
        const svg = document.querySelector('#chart-top svg'); if (!svg) return null;
        const s = svg.getBoundingClientRect();
        return [...svg.querySelectorAll('.chart-label')].map((t) => t.getBoundingClientRect()).filter((b) => b.width).map((b) => Math.round(s.left - b.left)).filter((x) => x > 0);
      });
    });
    if (r && r.length) bad.push(`@${w}: ${r.length} label(s) start up to ${Math.max(...r)}px left of the chart`);
  }
  const style = await page.evaluate(() => {
    const out = {};
    for (const v of ['goals', 'loans', 'company']) {
      const root = document.getElementById(`view-${v}`);
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'chart-svg');
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line'); line.setAttribute('class', 'chart-zero'); svg.appendChild(line);
      const txt = document.createElementNS('http://www.w3.org/2000/svg', 'text'); txt.setAttribute('class', 'chart-axis'); svg.appendChild(txt);
      root.appendChild(svg);
      out[v] = [getComputedStyle(line).strokeWidth, getComputedStyle(txt).fontWeight];
      svg.remove();
    }
    return out;
  });
  for (const [v, [sw, fw]] of Object.entries(style)) if (sw !== '1px' || fw !== '400') bad.push(`${v} charts: zero line ${sw}, axis weight ${fw}`);
  if (bad.length) throw new Error(bad.join(' | '));
});

// VIS-12 + 21: truncated text has a tooltip, goal milestones are not cut, dates read the same way everywhere.
check('studio-tooltips-milestones-dates', async (page, ctx) => {
  if (!studioOnce(ctx, 'goals')) return;
  const iso = /\b\d{4}-\d{2}-\d{2}\b/;
  const bad = [];
  const ms = await page.evaluate(() => [...document.querySelectorAll('#view-goals .milestones li')].filter((e) => e.getClientRects().length).map((e) => [getComputedStyle(e).whiteSpace, e.scrollWidth > e.clientWidth + 1, e.textContent.replace(/\s+/g, ' ').trim()]));
  if (ms.some(([ws, cut]) => ws === 'nowrap' || cut)) bad.push(`milestones are cut: ${JSON.stringify(ms.filter(([ws, cut]) => ws === 'nowrap' || cut).slice(0, 2))}`);
  await navTo(page, 'budget');
  await selectEnv(page, 'Groceries');
  const tips = await page.evaluate(() => ({ payees: [...document.querySelectorAll('.insp-tx-payee')].filter((e) => !e.title).length, vals: [...document.querySelectorAll('.insp-val')].filter((e) => !e.title).length }));
  if (tips.payees || tips.vals) bad.push(`inspector: ${tips.payees} payee(s) and ${tips.vals} month value(s) without a tooltip`);
  await closeInspector(page);
  await navTo(page, 'payees');
  const meta = await page.evaluate(() => [...document.querySelectorAll('#view-payees .payee-meta')].map((e) => e.textContent).filter((t) => /\d{4}-\d{2}-\d{2}/.test(t)));
  if (meta.length) bad.push(`payees show a raw date: "${meta[0]}"`);
  await navTo(page, 'budget');
  const opened = await page.evaluate(() => { const b = document.querySelector('[data-action="see-recap"]'); if (b) b.click(); return !!b; });
  if (opened) {
    await page.waitForFunction(() => !document.getElementById('view-recap').hidden, null, { timeout: 3000 });
    const big = await page.evaluate(() => [...document.querySelectorAll('#view-recap .hint')].map((e) => e.textContent).filter((t) => /Biggest purchase/.test(t)));
    if (big.some((t) => iso.test(t))) bad.push(`the recap shows a raw date: "${big[0]}"`);
    await navTo(page, 'budget');
  }
  await navTo(page, ctx.view);
  if (bad.length) throw new Error(bad.join(' | '));
});

// VIS-13 + 21: the Shared "This month" list shows the payee first, then the readable date; and (VIS-26) the sidebar keeps its optional
// pages at first paint on the next load instead of adding them a moment later.
check('studio-shared-list-and-nav', async (page, ctx) => {
  if (!studioOnce(ctx, 'settings')) return;
  const base = new URL(page.url()).origin;
  await shareSetup(base);
  const a = await acctPage(page, ctx, await acctSession(base, SHARE_MEMBER));
  try {
    await a.p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await a.p.waitForFunction(() => [...document.querySelectorAll('.nav-shared')].some((e) => !e.hidden), null, { timeout: 5000 });
    await acctView(a.p, 'shared');
    await a.p.waitForSelector('.shared-form button[type=submit]', { timeout: 3000 });
    await a.p.fill('.shared-form input[name=amount]', '4.56');
    await a.p.fill('.shared-form input[name=payee]', 'Order check');
    await a.p.click('.shared-form button[type=submit]');
    await a.p.waitForSelector('#view-shared .tx-list li strong', { timeout: 4000 });
    const li = await a.p.evaluate(() => {
      const el = [...document.querySelectorAll('#view-shared .tx-list li')].find((x) => /Order check/.test(x.textContent));
      const kids = [...el.children]; const b = kids.map((k) => k.getBoundingClientRect());
      return { first: kids[0].textContent.trim(), meta: el.querySelector('.tx-meta').textContent, payeeLeft: b[0].left, amountLeft: el.querySelector('.tx-amt').getBoundingClientRect().left, payeeTop: b[0].top, metaTop: el.querySelector('.tx-meta').getBoundingClientRect().top };
    });
    const bad = [];
    if (li.first !== 'Order check') bad.push(`the first line is "${li.first}", not the payee`);
    if (/\d{4}-\d{2}-\d{2}/.test(li.meta)) bad.push(`the meta line shows a raw date: "${li.meta}"`);
    if (li.payeeLeft > li.amountLeft || li.payeeTop >= li.metaTop) bad.push('the payee is not above the meta line at the left');
    // Reload with the shares request left hanging: the Shared page is in the sidebar already.
    await a.context.route('**/api/shares*', () => {});
    await a.p.reload();
    await a.p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    const shown = await a.p.evaluate(() => [...document.querySelectorAll('.nav-shared')].some((e) => !e.hidden && e.getClientRects().length));
    if (!shown) bad.push('the Shared page is not in the sidebar before the shares answer');
    if (bad.length) throw new Error(bad.join('; '));
  } finally {
    await a.context.close();
  }
});

// VIS-27: Payees and Shared fit the screen at 320, 768 and 900 (no sideways scroll inside the card).
check('studio-ledger-tables-fit', async (page, ctx) => {
  if (!studioOnce(ctx, 'payees')) return;
  const bad = [];
  for (const w of [320, 768, 900]) {
    const r = await withSize(page, w, () => page.evaluate(() => [...document.querySelectorAll('#view-payees .table-wrap')].map((e) => [e.scrollWidth, e.clientWidth]).filter(([s, c]) => s > c + 1)));
    if (r.length) bad.push(`@${w}: payees scroll ${JSON.stringify(r)}`);
  }
  if (bad.length) throw new Error(bad.join(' | '));
});

// Leftover from CSS-BASE: Loans and Goals start 20px (plus the status-bar inset) below the top at every width.
check('studio-loans-top-padding', async (page, ctx) => {
  if (!studioOnce(ctx, 'loans')) return;
  const bad = [];
  for (const w of [390, 800, 1440]) {
    const pt = await withSize(page, w, () => page.evaluate(() => getComputedStyle(document.getElementById('view-loans')).paddingTop));
    if (pt !== '20px') bad.push(`@${w}: ${pt}`);
  }
  if (bad.length) throw new Error(`Loans top padding is not 20px: ${bad.join(', ')}`);
});

// VIS-16: buttons, input focus and dialogs use the same Studio sizes on every page family.
check('studio-one-button-and-dialog-style', async (page, ctx) => {
  if (!studioOnce(ctx, 'budget')) return;
  const bad = [];
  for (const v of ['accounts', 'goals', 'loans', 'payees']) {
    await navTo(page, v);
    const b = await page.evaluate((view) => {
      const e = [...document.querySelectorAll(`#view-${view} .btn:not(.primary):not(.sm)`)].find((x) => x.getClientRects().length);
      if (!e) return null;
      const s = getComputedStyle(e);
      return `${s.fontSize}/${s.fontWeight}/${s.borderTopColor}`;
    }, v);
    if (b && !/^14px\/600\//.test(b)) bad.push(`${v} button is ${b}`);
  }
  await navTo(page, 'budget');
  const d = await page.evaluate(() => {
    const ref = document.querySelector('.modal'); const rs = getComputedStyle(ref);
    return ['goal-dialog', 'loan-dialog'].map((id) => { const e = document.getElementById(id); const s = getComputedStyle(e); return [id, s.padding, getComputedStyle(e.querySelector('h2')).fontSize, s.boxShadow === rs.boxShadow]; }).concat([['modal', rs.padding, getComputedStyle(ref.querySelector('h2')).fontSize, true]]);
  });
  for (const [id, pad, h2, shadow] of d) if (pad !== d[2][1] || h2 !== d[2][2] || !shadow) bad.push(`${id}: padding ${pad}, h2 ${h2}, same shadow ${shadow} (modal: ${d[2][1]} / ${d[2][2]})`);
  if (bad.length) throw new Error(bad.join('; '));
});

// F4: an amount in a Reports tile's sub-line never breaks after its minus sign.
check('reports-subline-amounts-no-break', async (page, ctx) => {
  if (ctx.view !== 'reports' || ctx.width !== 390) return;
  const bad = await page.evaluate(() => [...document.querySelectorAll('#report-kpis .kpi-sub')].flatMap((sub) => {
    const out = [];
    const w = document.createTreeWalker(sub, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      for (const m of n.nodeValue.matchAll(/-?[\u20ac$\u00a3]\s?[\d.,]+/g)) {
        if (getComputedStyle(n.parentElement).whiteSpace !== 'nowrap') out.push(`"${m[0]}" can wrap`);
      }
    }
    return out;
  }));
  if (bad.length) throw new Error(bad.join('; '));
});

// F3: a 5-digit Spent or group total stays inside its column at 900-1399 (it ran 5-14px into the next column).
check('studio-envelope-numbers-fit-columns', async (page, ctx) => {
  if (!studioOnce(ctx, 'budget')) return;
  const bad = [];
  for (const w of [900, 1000, 1200, 1280, 1399]) {
    const r = await withSize(page, w, () => page.evaluate(() => {
      const out = [];
      const cells = [document.querySelector('#envelope-rows .env-row .spent'), ...document.querySelectorAll('#envelope-rows .gh .tot')].filter((e) => e && e.getClientRects().length);
      const saved = cells.map((c) => [c.textContent, c.style.getPropertyValue('--len')]);
      for (const text of ['-\u20ac12,345.67', '\u20ac98,765.43']) {
        cells.forEach((c) => { c.textContent = text; c.style.setProperty('--len', text.length); });
        for (const c of cells) {
          const rg = document.createRange(); rg.selectNodeContents(c);
          const over = rg.getBoundingClientRect().right - (c.getBoundingClientRect().right - parseFloat(getComputedStyle(c).paddingRight));
          if (over > 0.5 || c.scrollWidth > c.clientWidth + 1) out.push(`${text} in .${c.className.split(' ')[0]} runs ${Math.round(Math.max(over, c.scrollWidth - c.clientWidth))}px over`);
        }
      }
      cells.forEach((c, i) => { c.textContent = saved[i][0]; if (saved[i][1]) c.style.setProperty('--len', saved[i][1]); else c.style.removeProperty('--len'); });
      return [...new Set(out)];
    }));
    if (r.length) bad.push(`@${w}: ${r.join(', ')}`);
  }
  if (bad.length) throw new Error(bad.join(' | '));
});

// VIS-26 review: the sidebar hint belongs to the account, so another person on the same browser does not see the previous
// person's Shared entry, and blocked storage only means the entry pops in as before.
check('studio-nav-hint-per-account', async (page, ctx) => {
  if (!studioOnce(ctx, 'settings')) return;
  const base = new URL(page.url()).origin;
  const owner = await shareSetup(base);
  const member = await acctSession(base, SHARE_MEMBER);
  const a = await acctPage(page, ctx, member);
  try {
    await a.p.waitForFunction(() => [...document.querySelectorAll('.nav-shared')].some((e) => !e.hidden), null, { timeout: 5000 });
    const keys = await a.p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('envelo.nav.')));
    if (keys.join() !== `envelo.nav.shared.${SHARE_MEMBER}`) throw new Error(`hint keys: ${keys.join() || 'none'}`);
    // The owner signs in on the same browser (same storage); their shares answer never comes.
    await a.context.clearCookies();
    await a.context.addCookies([{ name: owner.slice(0, owner.indexOf('=')), value: owner.slice(owner.indexOf('=') + 1), url: base }]);
    await a.context.route('**/api/shares*', () => {});
    await a.p.reload();
    await a.p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    const shown = await a.p.evaluate(() => [...document.querySelectorAll('.nav-shared')].some((e) => !e.hidden && e.getClientRects().length));
    if (shown) throw new Error('the previous account\'s Shared entry shows for another account');
  } finally {
    await a.context.close();
  }
  const b = await acctPage(page, ctx, member);
  try {
    await b.context.addInitScript(() => { const boom = () => { throw new Error('blocked'); }; Storage.prototype.getItem = boom; Storage.prototype.setItem = boom; Storage.prototype.removeItem = boom; });
    await b.p.reload();
    await b.p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await b.p.waitForFunction(() => [...document.querySelectorAll('.nav-shared')].some((e) => !e.hidden), null, { timeout: 5000 });
    if (b.errors.length) throw new Error(`page errors with blocked storage: ${b.errors.join(' | ')}`);
  } finally {
    await b.context.close();
  }
});

// Studio form fields are 16px at 701-899px (iOS zooms into smaller ones on focus).
check('studio-fields-16px-tablet', async (page, ctx) => {
  if (ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  if (!['search', 'settings', 'payees', 'loans'].includes(ctx.view)) return;
  const small = await withSize(page, 800, () => page.evaluate((v) => [...document.querySelectorAll(`#view-${v} input, #view-${v} select, #view-${v} textarea`)]
    .filter((e) => e.getClientRects().length && !['checkbox', 'radio', 'range', 'file', 'hidden'].includes(e.type) && parseFloat(getComputedStyle(e).fontSize) < 16)
    .map((e) => `${e.tagName.toLowerCase()}#${e.id || e.name || e.type} ${getComputedStyle(e).fontSize}`), ctx.view));
  if (small.length) throw new Error(`fields under 16px at 800: ${small.slice(0, 4).join(', ')}`);
});


// ---- 0.4.2 APPFLOWS: undo, saving, first run, search, print ----

const pressAction = (page, action) => page.evaluate((a) => {
  const b = document.createElement('button');
  b.type = 'button'; b.hidden = true; b.dataset.action = a;
  document.getElementById('app').appendChild(b);
  b.click();
  b.remove();
}, action);

// MONEY-10: a change made without an Undo toast (here a transactions CSV import) is an undo step of
// its own: Ctrl+Z takes back that change and says so, not it and the change before it, unnamed.
check('undo-unlabelled-change-own-step', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const hasEnv = (name) => page.evaluate((n) => [...document.querySelectorAll('#envelope-rows .env-link')].some((b) => b.textContent.includes(n)), name);
  const toastText = () => page.evaluate(() => document.getElementById('toast').textContent);
  await withFakeSaves(page, (route) => coJson(route, { revision: 1, savedAt: new Date().toISOString() }), async () => {
    const input = page.locator('#envelope-rows input[data-env]:visible').first();
    const env = await input.getAttribute('data-env');
    const old = await input.inputValue();
    await input.fill('12.34');
    await input.press('Enter');
    await page.waitForSelector('#toast.show button', { timeout: 4000 });
    const day = isoDay(0);
    await page.setInputFiles('#import-actual-file', { name: 'transactions.csv', mimeType: 'text/csv',
      buffer: Buffer.from(`Date,Payee,Category,Amount\n${day},Fictional Undo Shop,Fictional Undo Envelope,-2.50\n${day},Fictional Undo Cafe,Fictional Undo Envelope,-3.00\n`) });
    await page.waitForFunction(() => [...document.querySelectorAll('#envelope-rows .env-link')].some((b) => b.textContent.includes('Fictional Undo Envelope')), null, { timeout: 4000 })
      .catch(() => { throw new Error('fixture: the CSV import did not happen'); });
    const assigned = () => page.$eval(`#envelope-rows input[data-env="${env}"]`, (i) => i.value);
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => /Undone/.test(document.getElementById('toast').textContent), null, { timeout: 3000 });
    const first = { toast: await toastText(), imported: await hasEnv('Fictional Undo Envelope'), assigned: await assigned() };
    if (first.imported) throw new Error(`Ctrl+Z after the import did not take the import back (toast "${first.toast}")`);
    if (first.assigned !== '12.34') throw new Error(`Ctrl+Z after the import also took back the earlier change: Assigned ${first.assigned}, not 12.34 (toast "${first.toast}")`);
    if (!/Undone: Imported/.test(first.toast)) throw new Error(`Ctrl+Z after the import says "${first.toast}"`);
    await page.waitForTimeout(300);
    await page.keyboard.press('Control+z');
    await page.waitForFunction((v) => document.querySelector(`#envelope-rows input[data-env="${v.env}"]`).value === v.old, { env, old }, { timeout: 3000 })
      .catch(async () => { throw new Error(`the second Ctrl+Z did not take back the Assigned change (${await assigned()}, toast "${await toastText()}")`); });
  });
});

// FLOW-10: a currency picked in the setup guide counts at once, also when the guide is then
// skipped: the page shows it and it is saved (it used to stay unseen and be saved, unasked, with
// the next unrelated change). A fictional account of its own with an empty budget.
check('welcome-currency-then-skip', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const api = new URL(page.url()).origin;
  const u = await ownAccount(api, 'welcome', B.create(), 'tabs');
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(u.cookieFor(api));
  try {
    const p = await context.newPage();
    await p.goto(`${api}/`);
    await p.waitForSelector('#welcome-dialog[open] #w-currency', { timeout: 8000 });
    await p.selectOption('#w-currency', 'GBP');
    await p.click('#welcome-body [data-action="close-dialog"]');
    await p.waitForFunction(() => !document.getElementById('welcome-dialog').open, null, { timeout: 3000 });
    const shown = await p.$eval('#currency', (s) => s.value);
    if (shown !== 'GBP') throw new Error(`after picking GBP and skipping the guide the page uses ${shown}`);
    let saved = null;
    for (let i = 0; i < 40 && saved !== 'GBP'; i++) { await p.waitForTimeout(100); saved = (await u.server()).budget.currency; }
    if (saved !== 'GBP') throw new Error(`the server has ${saved}, not the GBP picked`);
  } finally {
    await context.close();
  }
});

// FLOW-13: the home-screen shortcut (/?add=1) opened by someone with a brand-new budget shows the
// setup guide alone, not the transaction drawer stacked over it (there is nothing to add to yet).
check('add-shortcut-not-over-welcome', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const api = new URL(page.url()).origin;
  const u = await ownAccount(api, 'addlink', B.create(), 'welcome');
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(u.cookieFor(api));
  try {
    const p = await context.newPage();
    await p.goto(`${api}/?add=1`);
    await p.waitForSelector('#welcome-dialog[open]', { timeout: 8000 });
    await p.waitForTimeout(400);
    const r = await p.evaluate(() => ({ open: [...document.querySelectorAll('dialog[open]')].map((d) => d.id), search: location.search }));
    if (r.open.join() !== 'welcome-dialog') throw new Error(`open over a new budget: ${r.open.join(', ')}`);
    if (/add=1/.test(r.search)) throw new Error(`the address still asks for the form (${r.search})`);
  } finally {
    await context.close();
  }
});

// FLOW-11: "/" from another page starts a new search: an empty box and no filters left from the
// last search (typing used to append to the old words).
check('slash-starts-new-search', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  let r = null;
  try {
    await navTo(page, 'search');
    await page.fill('#search-q', 'Fictional old words');
    const acct = await page.$eval('#search-account', (s) => (s.options[1] || {}).value || '');
    if (acct) await page.selectOption('#search-account', acct);
    await page.waitForTimeout(250);
    await navTo(page, 'budget');
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press('/');
    await page.waitForFunction(() => !document.getElementById('view-search').hidden && document.activeElement === document.getElementById('search-q'), null, { timeout: 3000 });
    await page.keyboard.type('zq');
    r = await page.evaluate(() => ({ q: document.getElementById('search-q').value, acct: document.getElementById('search-account').value }));
  } finally {
    await page.evaluate(() => {
      const q = document.getElementById('search-q');
      q.value = '';
      q.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('search-account').value = '';
    });
    await navTo(page, 'budget');
  }
  if (r.q !== 'zq') throw new Error(`after "/" and typing "zq" the search box reads "${r.q}"`);
  if (r.acct !== '') throw new Error('after "/" the account filter from the last search is still set');
});

// FLOW-15: no sound sends the browser a frequency above what it can play (a console warning on
// every coin sound). The random pitch is held at its highest for the check.
check('sounds-no-range-warnings', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const warnings = [];
  const onConsole = (m) => { if (m.type() === 'warning' || m.type() === 'error') warnings.push(m.text()); };
  page.on('console', onConsole);
  try {
    await page.evaluate(async () => {
      const random = Math.random;
      Math.random = () => 0.999;
      try { for (const n of Sounds.names) await Sounds.render(n, 44100); } finally { Math.random = random; }
    });
    await page.waitForTimeout(200);
  } finally {
    page.off('console', onConsole);
  }
  const bad = warnings.filter((w) => /nominal range|clamped/i.test(w));
  if (bad.length) throw new Error(`console: ${bad[0]}${bad.length > 1 ? ` (and ${bad.length - 1} more)` : ''}`);
});

// PERF-11: the bank-file preview does not build every row's envelope list up front (1,000 rows times
// every envelope was some 60,000 options, most of the preview's second). A row's list is filled in
// when its select is first used, by keyboard or pointer, and a pick from it far down is imported.
// Review M2: after the first paint the other lists are filled in while the page is idle, a few at a
// time (the check holds the idle callbacks back, then runs them).
// Second review, minor 1: in both styles every row's list has one fixed width, at most 220 px (not
// the width of the longest name in it), before and after the filling, with an income row and a
// transfer to the 80-character account among the rows: the column never moves. At 320 px neither
// the page nor the dialog scrolls sideways.
check('csv-preview-lazy-envelope-lists', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const puts = [];
  const N = 300;
  await withFakeSaves(page, (route) => { puts.push(route.request().postDataJSON()); return coJson(route, { revision: 1, savedAt: new Date().toISOString() }); }, async () => {
    // The other half of a transfer: money into the 80-character account, today.
    const inject = async (r) => {
      if (r.request().method() !== 'GET') return r.fallback();
      const res = await r.fetch();
      const body = await res.json();
      const long = body.budget.accounts.reduce((a, b) => (b.name.length > a.name.length ? b : a));
      body.budget.transactions.push({ id: 'lazy-xfer-in', date: isoDay(0), payee: 'Fictional Lazy In', note: '', amount: 4321, accountId: long.id, envelopeId: null });
      return r.fulfill({ response: res, body: JSON.stringify(body) });
    };
    await page.route('**/api/budget', inject);
    const vp = page.viewportSize();
    try {
      await page.reload();
      await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
      await page.waitForTimeout(400);
      await page.evaluate(() => document.querySelector('[data-action="bank-import"]').click());
      await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
      await page.selectOption('#csv-account', { label: 'Checking' }).catch(() => {});
      const lines = ['Date,Description,Amount'];
      for (let i = 0; i < N; i++) lines.push(`${isoDay(-(i % 20))},Fictional Lazy Shop ${i},-${(i % 90) + 1}.25`);
      lines.push(`${isoDay(0)},Fictional Lazy Pay,12.34`, `${isoDay(0)},Fictional Lazy Transfer,-43.21`);
      await page.evaluate(() => { window.__idleQueue = []; window.requestIdleCallback = (cb) => window.__idleQueue.push(cb); });
      await page.setInputFiles('#csv-file', { name: 'lazy.csv', mimeType: 'text/csv', buffer: Buffer.from(`${lines.join('\n')}\n`) });
      await page.waitForSelector('#csv-dialog .csv-preview', { timeout: 10000 });
      const count = await page.evaluate(() => {
        const sels = [...document.querySelectorAll('#csv-body select[data-csv-env]')];
        const row = (name) => sels.find((s) => s.closest('tr').children[1].textContent.startsWith(name));
        const pay = row('Fictional Lazy Pay');
        const xfer = row('Fictional Lazy Transfer');
        return {
          selects: sels.length, options: document.querySelectorAll('#csv-body select[data-csv-env] option').length,
          income: pay ? pay.options[0].textContent : '', transfer: xfer ? `${xfer.value} ${xfer.options[0].textContent}` : '',
        };
      });
      if (count.selects !== N + 2) throw new Error(`fixture: ${count.selects} rows with an envelope list, expected ${N + 2}`);
      if (count.options > count.selects * 4) throw new Error(`the preview built ${count.options} options for ${count.selects} rows up front`);
      if (!/^Income/.test(count.income)) throw new Error(`fixture: the income row's list starts "${count.income}"`);
      if (!/^__transfer ↔ Transfer to .{60}/.test(count.transfer)) throw new Error(`fixture: the transfer row reads "${count.transfer}"`);
      // Where the columns start, how tall the table is, and how wide each row's list is: filling in
      // a list must not change them.
      const size = () => page.evaluate(() => { const t = document.querySelector('#csv-body .csv-preview'); return `${[...t.querySelectorAll('th')].map((h) => h.offsetLeft).join(',')} / ${t.offsetWidth}x${t.offsetHeight}`; });
      const widths = () => page.evaluate(() => [...new Set([...document.querySelectorAll('#csv-body select[data-csv-env]')].map((s) => s.offsetWidth))].join(','));
      const firstSize = await size();
      const firstWidths = await widths();
      if (firstWidths.includes(',')) throw new Error(`the envelope lists are not all as wide: ${firstWidths} px`);
      if (Number(firstWidths) > 220) throw new Error(`the envelope lists are ${firstWidths} px wide, as wide as the longest name in them`);
      const envOptions = (sel) => page.$$eval(`${sel} option`, (os) => os.map((o) => o.value).filter((v) => v && !v.startsWith('__')));
      // Keyboard: a row far down, focused.
      const sel = '#csv-body select[data-csv-env="250"]';
      await page.focus(sel);
      const envs = await envOptions(sel);
      if (envs.length < 5) throw new Error(`a focused row lists ${envs.length} envelopes`);
      await page.selectOption(sel, envs[2]);
      // Pointer: pressing another row's select fills it in before its list opens.
      const other = '#csv-body select[data-csv-env="120"]';
      await page.evaluate((s) => document.querySelector(s).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), other);
      if ((await envOptions(other)).length !== envs.length) throw new Error('pressing a row\'s list did not fill it in');
      const idle = await page.evaluate(() => {
        let calls = 0;
        while (window.__idleQueue.length && calls < 1000) { calls++; window.__idleQueue.shift()({ didTimeout: false, timeRemaining: () => 50 }); }
        const sels = [...document.querySelectorAll('#csv-body select[data-csv-env]')];
        return { calls, lazy: sels.filter((x) => x.dataset.lazy || x.options.length < 5).length, v250: document.querySelector('#csv-body select[data-csv-env="250"]').value };
      });
      if (idle.lazy) throw new Error(`while the page was idle ${idle.lazy} of ${N + 2} envelope lists were not filled in (${idle.calls} idle callbacks)`);
      if (idle.calls < 2) throw new Error(`the idle filling did all the lists in ${idle.calls} callback(s), not a few at a time`);
      if (idle.v250 !== envs[2]) throw new Error(`filling the lists while idle changed the pick on row 250 to ${idle.v250}`);
      if (await widths() !== firstWidths) throw new Error(`filling in the lists changed their width: ${firstWidths} → ${await widths()} px`);
      if (await size() !== firstSize) throw new Error(`filling in the lists moved the table: ${firstSize} → ${await size()}`);
      // A phone: the table scrolls in its own box; the page and the dialog do not.
      await page.setViewportSize({ width: 320, height: vp.height });
      await page.waitForTimeout(150);
      const narrow = await page.evaluate(() => {
        const d = document.getElementById('csv-dialog');
        const r = d.getBoundingClientRect();
        const out = [];
        if (document.documentElement.scrollWidth > innerWidth) out.push(`the page is ${document.documentElement.scrollWidth} px wide`);
        if (r.left < 0 || r.right > innerWidth + 0.5) out.push(`the dialog spans ${Math.round(r.left)}..${Math.round(r.right)} px`);
        if (d.scrollWidth > d.clientWidth + 1) out.push(`the dialog's content is ${d.scrollWidth} px in ${d.clientWidth} px`);
        return out;
      });
      if (narrow.length) throw new Error(`at 320 px: ${narrow.join('; ')}`);
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);
      await page.click('#csv-go');
      await page.waitForFunction(() => !document.querySelector('#csv-dialog[open]'), null, { timeout: 5000 });
      let tx = null;
      for (let i = 0; i < 40 && !tx; i++) {
        await page.waitForTimeout(100);
        const b = puts[puts.length - 1];
        tx = b && b.transactions.find((t) => t.payee === 'Fictional Lazy Shop 250');
      }
      if (!tx) throw new Error('the row picked was not imported');
      if (tx.envelopeId !== envs[2]) throw new Error(`the row picked was imported with envelope ${tx.envelopeId}, not ${envs[2]}`);
    } finally {
      await page.setViewportSize(vp);
      await page.unroute('**/api/budget', inject);
    }
  });
});

// A save the server took whose answer never came back, then another edit before the 5 s retry:
// the server's newer copy is this tab's own save, not another device's. Nothing is asked, and both
// edits reach the server. (0.4.1 handled the lost answer alone; APP-CORE minor.) Review I2: also
// after six edits made offline in between (each one tried and failed on the device).
check('lost-answer-then-edit-no-conflict', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const api = new URL(page.url()).origin;
  const u = await ownAccount(api, 'lostedit', null, 'tabs');
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(u.cookieFor(api));
  const p = await context.newPage();
  const set = async (name, v) => { const i = p.locator(`#envelope-rows input[data-env="${u.ids[name]}"]`); await i.fill(v); await i.press('Tab'); };
  try {
    await p.goto(`${api}/`);
    await p.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await p.waitForTimeout(500);
    let lost = 0;
    await p.route('**/api/budget', async (route) => {
      if (route.request().method() !== 'PUT' || lost) return route.continue();
      lost++;
      await route.fetch().catch(() => {}); // it reaches the server...
      await route.abort('internetdisconnected'); // ...but the page never hears back
    });
    await set('Groceries', '413');
    await p.waitForFunction(() => /Retrying/.test(document.getElementById('save-status').textContent), null, { timeout: 4000 })
      .catch(() => { throw new Error('fixture: the lost answer did not leave the save to be retried'); });
    await context.setOffline(true);
    for (const v of ['771', '772', '773', '774', '775', '776']) {
      await set('Rent', v);
      await p.waitForTimeout(450); // sent 300 ms after the edit, and failed
    }
    await context.setOffline(false);
    await set('Rent', '777');
    await p.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent) || document.getElementById('conflict-dialog').open, null, { timeout: 9000 })
      .catch(async () => { throw new Error(`not saved: ${await p.evaluate(() => document.getElementById('sync').textContent)}`); });
    if (await p.evaluate(() => document.getElementById('conflict-dialog').open)) throw new Error('an edit made after a lost answer and six offline edits asks "Changed on another device"');
    const s = B.fromJSON((await u.server()).budget);
    const got = [B.assignedIn(s, u.month, u.ids.Groceries), B.assignedIn(s, u.month, u.ids.Rent)];
    if (got[0] !== 41300 || got[1] !== 77700) throw new Error(`the server has Groceries ${got[0]} and Rent ${got[1]}, not 41300 and 77700`);
  } finally {
    await context.close();
  }
});

// The same, with a reload in place of the retry: the copy kept on this device is based on the
// revision before the lost answer, and the server's newer copy is that very save.
check('lost-answer-then-reload-no-conflict', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const api = new URL(page.url()).origin;
  const u = await ownAccount(api, 'lostreload', null, 'lostedit');
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(u.cookieFor(api));
  const p = await context.newPage();
  const set = async (name, v) => { const i = p.locator(`#envelope-rows input[data-env="${u.ids[name]}"]`); await i.fill(v); await i.press('Tab'); };
  try {
    await p.goto(`${api}/`);
    await p.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await p.waitForTimeout(500);
    let lost = 0;
    await p.route('**/api/budget', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      if (lost++) return route.abort('connectionreset'); // later saves fail on the way out
      await route.fetch().catch(() => {}); // the first reaches the server...
      await route.abort('internetdisconnected'); // ...but the page never hears back
    });
    await set('Groceries', '414');
    await p.waitForFunction(() => /Retrying/.test(document.getElementById('save-status').textContent), null, { timeout: 4000 })
      .catch(() => { throw new Error('fixture: the lost answer did not leave the save to be retried'); });
    await set('Rent', '778');
    await p.waitForTimeout(1500); // its save fails too; the copy is kept on this device
    if (lost < 2) throw new Error('fixture: the second edit was not sent');
    await p.unroute('**/api/budget');
    await p.reload();
    await p.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await p.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent) || document.getElementById('conflict-dialog').open, null, { timeout: 9000 })
      .catch(async () => { throw new Error(`not saved after the reload: ${await p.evaluate(() => document.getElementById('sync').textContent)}`); });
    if (await p.evaluate(() => document.getElementById('conflict-dialog').open)) throw new Error('a reload after a lost answer and another edit asks "Changed on another device"');
    const s = B.fromJSON((await u.server()).budget);
    const got = [B.assignedIn(s, u.month, u.ids.Groceries), B.assignedIn(s, u.month, u.ids.Rent)];
    if (got[0] !== 41400 || got[1] !== 77800) throw new Error(`the server has Groceries ${got[0]} and Rent ${got[1]}, not 41400 and 77800`);
  } finally {
    await context.close();
  }
});

// Review of I7 (minor): a new tab shows the server's version; when another open tab has changes not
// saved yet, it says so (editing here too would later ask that tab which version to keep).
check('new-tab-notes-open-tabs-changes', async (page, ctx, mode = {}) => {
  if (!MATCH_ONCE(ctx)) return;
  const t = await ownTabs(page, 'tabnote', mode, 'tabs');
  const NOTE = /Another open tab has changes that are not saved yet/;
  const toastOf = (p) => p.evaluate(() => document.getElementById('toast').textContent);
  try {
    const C0 = await t.open();
    if (NOTE.test(await toastOf(C0))) throw new Error('a new tab speaks of unsaved changes in another tab when there are none');
    await C0.close();
    const Bt = await t.open({ failing: true });
    await t.set(Bt, 'Groceries', '123');
    await Bt.waitForTimeout(1200); // its save fails; the copy is kept on the device
    const C = await t.open();
    await C.waitForFunction((src) => new RegExp(src).test(document.getElementById('toast').textContent), NOTE.source, { timeout: 3000 })
      .catch(async () => { throw new Error(`a new tab says nothing of the open tab's unsaved change (toast "${await toastOf(C)}")`); });
    await t.closeFailing(Bt);
  } finally {
    await t.context.close();
  }
});
{
  const { fn } = checks.find((c) => c.name === 'new-tab-notes-open-tabs-changes');
  check('new-tab-notes-open-tabs-changes-nolocks', (page, ctx) => fn(page, ctx, { noLocks: true }));
}

// APP-LEDGER minor: Undo of a row deleted from the keyboard (Ctrl+Z, or Enter on the toast's Undo)
// puts focus on the row it brings back, not on <body> or the next row.
check('undo-delete-focus-on-row', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await openBigAccount(page, 30);
  const del = async (id) => {
    await page.focus(`#register-rows [data-action="delete-tx"][data-id="${id}"]`);
    await page.keyboard.press('Enter');
    await page.waitForFunction((x) => !document.querySelector(`#register-rows [data-action="delete-tx"][data-id="${x}"]`), id, { timeout: 3000 });
  };
  const back = (id) => page.waitForFunction((x) => !!document.querySelector(`#register-rows [data-action="delete-tx"][data-id="${x}"]`), id, { timeout: 3000 });
  try {
    const ids = await registerDeleteIds(page);
    if (ids.length < 10) throw new Error(`fixture: the account has ${ids.length} rows`);
    await del(ids[3]);
    await page.keyboard.press('Control+z');
    await back(ids[3]);
    await page.waitForTimeout(100);
    let f = await focusedControl(page);
    if (f.action !== 'delete-tx' || f.id !== ids[3]) throw new Error(`after Ctrl+Z focus is on ${JSON.stringify(f)}, not the restored row's ×`);
    await page.waitForTimeout(300);
    await del(ids[3]);
    await page.waitForSelector('#toast.show button', { timeout: 3000 });
    await page.focus('#toast button');
    await page.keyboard.press('Enter');
    await back(ids[3]);
    await page.waitForTimeout(100);
    f = await focusedControl(page);
    if (f.action !== 'delete-tx' || f.id !== ids[3]) throw new Error(`after Enter on the toast's Undo focus is on ${JSON.stringify(f)}, not the restored row's ×`);
  } finally {
    await mock.done();
  }
});

// Final review B (minor): a printed register longer than the rows drawn still says so ("Showing the
// newest 200 of N"); only the "Show more" button is left out.
check('print-register-says-how-many', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await openBigAccount(page, 260);
  try {
    await page.emulateMedia({ media: 'print' });
    const r = await page.evaluate(() => {
      const shown = (el) => !!el && el.getClientRects().length > 0;
      const hint = document.querySelector('#register-rows .register-more .hint');
      return { button: shown(document.getElementById('register-more')), hint: shown(hint), text: hint ? hint.textContent.replace(/[,.\s  ]/g, '') : '' };
    });
    if (r.button) throw new Error('the "Show more" button prints');
    const of = Number((/^Showingthenewest200of(\d+)$/.exec(r.text) || [])[1]);
    if (!r.hint || !(of >= 260)) throw new Error(`the printed register does not say it shows the newest 200 of its ${260}+ rows (${r.hint ? r.text : 'hidden'})`);
  } finally {
    await page.emulateMedia({ media: 'screen' });
    await mock.done();
  }
});

// Flaky-check follow-up: the drawer focuses Amount 30 ms after it opens; a field the person has
// already moved to keeps focus (what they type stays there). Left alone, Amount gets it as before.
check('tx-drawer-keeps-moved-focus', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const open = () => clickVisible(page, '[data-action="new-tx"]');
  try {
    await page.evaluate(() => {
      [...document.querySelectorAll('[data-action="new-tx"]')].find((b) => b.getClientRects().length).click();
      document.querySelector('#tx-form input[name="note"]').focus();
    });
    await page.waitForTimeout(200);
    const moved = await page.evaluate(() => document.activeElement && document.activeElement.name);
    await page.evaluate(() => document.getElementById('tx-dialog').close());
    await open();
    await page.waitForTimeout(200);
    const plain = await page.evaluate(() => document.activeElement && document.activeElement.name);
    if (moved !== 'note') throw new Error(`focus moved from Note to ${moved} after the drawer opened`);
    if (plain !== 'amount') throw new Error(`the drawer opened with focus on ${plain}, not Amount`);
  } finally {
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  }
});

// VS-18: the setup guide's Personal / Business toggle fills its track at 390 px, each label on one line.
check('welcome-starter-toggle-fits', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.theme !== 'light' || ctx.width !== 390) return;
  try {
    await pressAction(page, 'open-welcome');
    await page.waitForSelector('#welcome-dialog[open] #w-next', { timeout: 3000 });
    await page.click('#w-next');
    await page.waitForSelector('#w-acct', { timeout: 3000 });
    await page.click('#w-next');
    await page.waitForSelector('#welcome-body .segmented', { timeout: 3000 });
    const r = await page.evaluate(() => {
      const seg = document.querySelector('#welcome-body .segmented');
      const inner = seg.clientWidth;
      const used = [...seg.querySelectorAll('label')].reduce((t, l) => t + l.getBoundingClientRect().width, 0);
      const lines = [...seg.querySelectorAll('span')].map((s) => {
        const rg = document.createRange();
        rg.selectNodeContents(s);
        return [s.textContent, new Set([...rg.getClientRects()].map((q) => Math.round(q.top))).size];
      });
      return { inner, used, lines };
    });
    if (r.used < r.inner - 2) throw new Error(`the toggle fills ${Math.round(r.used)} of its ${r.inner}px`);
    const wrapped = r.lines.filter(([, n]) => n > 1);
    if (wrapped.length) throw new Error(`wraps: ${wrapped.map(([t, n]) => `"${t}" on ${n} lines`).join(', ')}`);
  } finally {
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  }
});

// VS-18: the Recap never goes back before the budget's first month with anything in it, and a
// brand-new budget gets a plain empty state instead of a celebrated empty month.
check('recap-not-before-first-month', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const api = new URL(page.url()).origin;
  // The demo budget: ‹ stops at its first month.
  const first = await page.evaluate(async () => {
    const { budget } = await (await fetch('/api/budget')).json();
    return [...budget.transactions.map((t) => t.date.slice(0, 7)), ...Object.keys(budget.assignments)].sort()[0];
  });
  try {
    await pressAction(page, 'open-recap');
    await page.waitForFunction(() => !document.getElementById('view-recap').hidden, null, { timeout: 3000 });
    let shownMonth = null;
    for (let i = 0; i < 80; i++) {
      const nav = await page.evaluate(() => {
        const bs = [...document.querySelectorAll('#recap [data-action="recap-month"]')];
        const prev = bs.find((b) => b.textContent.trim().startsWith('‹'));
        const next = bs.find((b) => b.textContent.trim().endsWith('›'));
        return { prev: prev ? prev.dataset.month : null, next: next ? next.dataset.month : null };
      });
      if (!nav.prev) { shownMonth = nav.next ? B.shiftMonth(nav.next, -1) : null; break; }
      if (nav.prev < first) throw new Error(`the Recap offers ${nav.prev}, before the budget's first month ${first}`);
      await page.click(`#recap [data-action="recap-month"][data-month="${nav.prev}"]`);
    }
    if (shownMonth !== first) throw new Error(`going back stopped at ${shownMonth}, not at the first month ${first}`);
  } finally {
    await navTo(page, 'budget');
  }
  // A brand-new budget, opened on the Recap.
  const u = await ownAccount(api, 'recapnew', B.create(), 'addlink');
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(u.cookieFor(api));
  try {
    const p = await context.newPage();
    await p.goto(`${api}/#recap`);
    await p.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await p.waitForTimeout(400);
    await p.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await p.waitForFunction(() => !document.getElementById('view-recap').hidden, null, { timeout: 3000 });
    const r = await p.evaluate(() => ({
      text: document.getElementById('recap').textContent.replace(/\s+/g, ' '),
      nav: document.querySelectorAll('#recap [data-action="recap-month"]').length,
      month: new Date().toLocaleString(undefined, { month: 'long' }),
    }));
    if (!r.text.includes(`Your first recap arrives at the end of ${r.month}`)) throw new Error(`a new budget's Recap reads "${r.text.slice(0, 160)}"`);
    if (/Nothing was overspent|You kept/.test(r.text)) throw new Error('a new budget\'s Recap reports on a month before it existed');
    if (r.nav) throw new Error('a new budget\'s Recap offers other months');
  } finally {
    await context.close();
  }
});

// ---- 0.4.2 APPFLOWS, review fixes ----

// Review I1: a toast's Undo takes back the change it names, never a later one made without a toast
// of its own. Assigned is changed (toast with Undo), then Reorder and ▼ move an envelope: the toast's
// Undo is gone, or using it does not take back the move instead.
check('toast-undo-only-its-own-change', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  await withFakeSaves(page, (route) => coJson(route, { revision: 1, savedAt: new Date().toISOString() }), async () => {
    const input = page.locator('#envelope-rows input[data-env]:visible').first();
    await input.fill('12.34');
    await input.press('Enter');
    await page.waitForSelector('#toast.show button', { timeout: 4000 });
    await page.click('#reorder-btn');
    const before = (await visibleNames(page)).join('|');
    await page.click('#envelope-rows [data-action="move-env"][data-dir="1"] >> nth=0');
    await page.waitForFunction((b) => [...document.querySelectorAll('#envelope-rows button.env-link[data-action="select-envelope"]')]
      .filter((x) => x.getClientRects().length).map((x) => x.textContent).join('|') !== b, before, { timeout: 3000 })
      .catch(() => { throw new Error('fixture: ▼ did not move the envelope'); });
    const moved = (await visibleNames(page)).join('|');
    const offered = await page.evaluate(() => { const b = document.querySelector('#toast.show button'); return !!b && !b.inert && b.getClientRects().length > 0; });
    if (!offered) return;
    await page.click('#toast.show button', { timeout: 2000 });
    await page.waitForTimeout(300);
    const said = await page.evaluate(() => document.getElementById('toast').textContent);
    if ((await visibleNames(page)).join('|') !== moved) throw new Error(`the Undo on the Assigned change's toast took back the move instead ("${said}")`);
  });
});

// Review M1: a change that changes nothing (▲ on the first envelope, ▲ on the first group, the colour
// a group already has) is no undo step and sends no save.
check('no-op-change-no-undo-step', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  let puts = 0;
  await withFakeSaves(page, (route) => { puts++; return coJson(route, { revision: 1, savedAt: new Date().toISOString() }); }, async () => {
    await page.click('#reorder-btn');
    await page.click('#envelope-rows [data-action="move-env"][data-dir="-1"] >> nth=0');
    await page.click('#envelope-rows [data-action="move-group"][data-dir="-1"] >> nth=0');
    await page.click('#reorder-btn');
    await page.evaluate(() => document.querySelector('[data-action="group-color"]').click());
    await page.waitForSelector('#color-dialog[open] #color-swatches button.on', { timeout: 3000 });
    await page.click('#color-swatches button.on');
    await page.waitForFunction(() => !document.getElementById('color-dialog').open, null, { timeout: 3000 });
    await page.waitForTimeout(700);
    if (puts) throw new Error(`${puts} save(s) sent for changes that changed nothing`);
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => /undo/i.test(document.getElementById('toast').textContent), null, { timeout: 3000 });
    const said = await page.evaluate(() => document.getElementById('toast').textContent);
    if (/Moved|colour/.test(said)) throw new Error(`Ctrl+Z after changes that changed nothing says "${said}"`);
  });
});

// Review M3: Ctrl+Z pressed while the toast's Undo button has focus puts focus back where it was
// before the toast (the Assigned field, drawn anew), not on <body>.
check('undo-shortcut-on-toast-returns-focus', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  await withFakeSaves(page, (route) => coJson(route, { revision: 1, savedAt: new Date().toISOString() }), async () => {
    const input = page.locator('#envelope-rows input[data-env]:visible').first();
    const env = await input.getAttribute('data-env');
    await input.fill('2.34');
    await input.press('Enter');
    await page.waitForSelector('#toast.show button', { timeout: 4000 });
    await page.evaluate((id) => document.querySelector(`#envelope-rows input[data-env="${id}"]`).focus(), env);
    await page.evaluate(() => document.querySelector('#toast button').focus());
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => /Undone/.test(document.getElementById('toast').textContent), null, { timeout: 3000 });
    await page.waitForTimeout(100);
    const f = await page.evaluate(() => { const a = document.activeElement; return { env: a && a.dataset ? a.dataset.env || null : null, what: a ? a.tagName : '' }; });
    if (f.env !== env) throw new Error(`after Ctrl+Z on the toast's Undo focus is on ${f.what}, not the Assigned field it came from`);
  });
});

// ---- 0.4.2 APPFLOWS, second review ----

// Second review, minor 2: a save sent online whose answer is lost because the connection drops while
// it is on the way. The server took it, so once back online the next save's 409 is this tab's own
// copy: nothing is asked, and both edits (one made offline) reach the server.
check('lost-answer-when-connection-drops-no-conflict', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const B = require('../src/budget.js');
  const api = new URL(page.url()).origin;
  const u = await ownAccount(api, 'lostwifi', null, 'lostreload');
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(u.cookieFor(api));
  const p = await context.newPage();
  const set = async (name, v) => { const i = p.locator(`#envelope-rows input[data-env="${u.ids[name]}"]`); await i.fill(v); await i.press('Tab'); };
  try {
    await p.goto(`${api}/`);
    await p.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await p.waitForTimeout(500);
    let lost = 0;
    await p.route('**/api/budget', async (route) => {
      if (route.request().method() !== 'PUT' || lost) return route.continue();
      lost++;
      await route.fetch().catch(() => {}); // it reaches the server...
      await context.setOffline(true); // ...the connection drops...
      await p.waitForFunction(() => navigator.onLine === false, null, { timeout: 2000 }).catch(() => {});
      await route.abort('internetdisconnected'); // ...and the page never hears back
    });
    await set('Groceries', '415');
    await p.waitForFunction(() => /^Offline/.test(document.getElementById('save-status').textContent), null, { timeout: 4000 })
      .catch(() => { throw new Error('fixture: the connection did not drop with the save on its way'); });
    await set('Rent', '779');
    await p.waitForTimeout(450); // sent 300 ms after the edit, and failed: offline
    await context.setOffline(false);
    await p.waitForFunction(() => /^Saved/.test(document.getElementById('sync').textContent) || document.getElementById('conflict-dialog').open, null, { timeout: 9000 })
      .catch(async () => { throw new Error(`not saved: ${await p.evaluate(() => document.getElementById('sync').textContent)}`); });
    if (await p.evaluate(() => document.getElementById('conflict-dialog').open)) throw new Error('a save whose answer was lost when the connection dropped asks "Changed on another device" once back online');
    const s = B.fromJSON((await u.server()).budget);
    const got = [B.assignedIn(s, u.month, u.ids.Groceries), B.assignedIn(s, u.month, u.ids.Rent)];
    if (got[0] !== 41500 || got[1] !== 77900) throw new Error(`the server has Groceries ${got[0]} and Rent ${got[1]}, not 41500 and 77900`);
  } finally {
    await context.close();
  }
});

// Second review: a toast's Undo acts only while its own change is the last step. Two Assigned
// changes, Ctrl+Z takes back the second; the second's toast, clicked after, takes back nothing more.
check('toast-undo-after-ctrl-z-undoes-nothing-more', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  await withFakeSaves(page, (route) => coJson(route, { revision: 1, savedAt: new Date().toISOString() }), async () => {
    const inputs = page.locator('#envelope-rows input[data-env]:visible');
    const ids = [await inputs.nth(0).getAttribute('data-env'), await inputs.nth(1).getAttribute('data-env')];
    const field = (id) => page.locator(`#envelope-rows input[data-env="${id}"]`);
    const values = () => page.evaluate((xs) => xs.map((x) => document.querySelector(`#envelope-rows input[data-env="${x}"]`).value), ids);
    const start = await values();
    await field(ids[0]).fill('1.11');
    await field(ids[0]).press('Enter');
    await page.waitForSelector('#toast.show button', { timeout: 4000 });
    await page.evaluate(() => { window.__firstUndo = document.querySelector('#toast button'); });
    await field(ids[1]).fill('2.22');
    await field(ids[1]).press('Enter');
    await page.waitForFunction(() => { const b = document.querySelector('#toast.show button'); return b && b !== window.__firstUndo; }, null, { timeout: 4000 })
      .catch(() => { throw new Error('fixture: the second change showed no toast of its own'); });
    const changed = await values();
    if (changed[0] === start[0] || changed[1] === start[1]) throw new Error(`fixture: the changes did not take (${start} → ${changed})`);
    await page.evaluate(() => { window.__oldUndo = document.querySelector('#toast button'); document.activeElement && document.activeElement.blur(); });
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => /Undone/.test(document.getElementById('toast').textContent), null, { timeout: 3000 });
    const undone = await values();
    if (undone[0] !== changed[0] || undone[1] !== start[1]) throw new Error(`fixture: Ctrl+Z left ${undone}, not ${[changed[0], start[1]]}`);
    await page.evaluate(() => window.__oldUndo.click());
    await page.waitForTimeout(300);
    const after = await values();
    if (after[0] !== changed[0]) throw new Error(`the old toast's Undo, clicked after Ctrl+Z, took back the first change too (${changed[0]} → ${after[0]})`);
  });
});


// ---- 0.4.2 A11Y ----

const A11Y_TWO = (ctx) => (ctx.style === 'studio' && ctx.theme === 'light' && ctx.width === 1440) || (ctx.style === 'classic' && ctx.theme === 'dark' && ctx.width === 390);
const A11Y_VIEW_NAMES = { budget: 'Budget', accounts: 'Accounts', reports: 'Reports', goals: 'Goals', loans: 'Loans', payees: 'Payees', search: 'Transactions', settings: 'Settings' };
const a11yClickView = (page, v) => page.evaluate((view) => {
  const els = [...document.querySelectorAll(`[data-view="${view}"]`)];
  (els.find((e) => e.offsetParent !== null) || els[0]).click();
}, v).then(() => page.waitForFunction((view) => !document.getElementById(`view-${view}`).hidden, v, { timeout: 3000 }));

// A11Y-6: every dialog has an accessible name: its heading (dialogs whose content is built when
// they open take the heading put in then), or a label for the two without one.
check('a11y-dialogs-named', async (page, ctx) => {
  if (ctx.view !== 'budget' || !A11Y_TWO(ctx)) return;
  const names = () => page.evaluate(() => [...document.querySelectorAll('dialog')].map((d) => {
    const by = (d.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((i) => document.getElementById(i));
    const name = d.getAttribute('aria-label') || by.map((e) => (e ? e.textContent : '')).join(' ');
    return { id: d.id, name: name.replace(/\s+/g, ' ').trim() };
  }));
  // The built-on-open bodies get a heading the way the app builds them.
  await page.evaluate(() => {
    for (const id of ['check-body', 'csv-body', 'twofa-body', 'pass-body', 'link-body', 'welcome-body']) {
      const b = document.getElementById(id);
      if (b && !b.innerHTML.trim()) { b.innerHTML = `<span class="dots"></span><h2>Heading of ${id}</h2><p>text</p>`; b.dataset.a11yFilled = '1'; }
    }
  });
  await page.waitForTimeout(50);
  try {
    const bad = (await names()).filter((n) => !n.name).map((n) => `#${n.id}`);
    if (bad.length) throw new Error(`dialogs without a name: ${bad.join(', ')}`);
    // A body rebuilt for its next step names the dialog by its new heading.
    await page.evaluate(() => { document.getElementById('csv-body').innerHTML = '<h2>Second step</h2>'; });
    await page.waitForTimeout(50);
    const csv = (await names()).find((n) => n.id === 'csv-dialog');
    if (csv.name !== 'Second step') throw new Error(`#csv-dialog after a rebuild is named "${csv.name}"`);
  } finally {
    await page.evaluate(() => document.querySelectorAll('[data-a11y-filled], #csv-body').forEach((b) => { b.innerHTML = ''; delete b.dataset.a11yFilled; }));
  }
  // The real setup guide, read from the accessibility tree.
  await a11yClickView(page, 'settings');
  await page.click('#view-settings [data-action="open-welcome"]');
  await page.waitForSelector('#welcome-dialog[open]', { timeout: 3000 });
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#welcome-dialog' });
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
    const name = nodes[0].name ? nodes[0].name.value : '';
    if (!/Welcome/.test(name)) throw new Error(`the setup guide dialog is named "${name}" in the accessibility tree`);
  } finally {
    await cdp.detach();
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await a11yClickView(page, 'budget');
  }
});

// A11Y-8: one <main>, one level-1 heading naming the page, a page title naming it, and a skip
// link (the first stop of the page) that lands on that heading.
check('a11y-page-structure', async (page, ctx) => {
  if (!A11Y_TWO(ctx) || !A11Y_VIEW_NAMES[ctx.view]) return;
  const want = A11Y_VIEW_NAMES[ctx.view];
  const r = await page.evaluate((v) => {
    const shown = (e) => !e.closest('[hidden]') && getComputedStyle(e).display !== 'none';
    const mains = [...document.querySelectorAll('main, [role="main"]')].filter(shown);
    const h1 = [...document.querySelectorAll('h1, [role="heading"][aria-level="1"]')]
      .filter((e) => shown(e) && (!e.hasAttribute('aria-level') || e.getAttribute('aria-level') === '1'));
    const first = [...document.querySelectorAll('#app a[href], #app button, #app input, #app select')].find((e) => !e.closest('[hidden]') && !e.disabled);
    return {
      mains: mains.length,
      inMain: mains.length === 1 && mains[0].contains(document.getElementById(`view-${v}`)),
      h1: h1.map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
      title: document.title,
      first: first ? `${first.tagName}.${first.className} ${first.getAttribute('href') || ''}` : '',
    };
  }, ctx.view);
  const bad = [];
  if (r.mains !== 1 || !r.inMain) bad.push(`${r.mains} visible <main> (view inside: ${r.inMain})`);
  if (r.h1.length !== 1 || r.h1[0] !== want) bad.push(`level-1 headings ${JSON.stringify(r.h1)}, expected ["${want}"]`);
  if (r.title !== `${want} · Envelo`) bad.push(`title "${r.title}"`);
  if (!/^A\.skip-link/.test(r.first)) bad.push(`first stop is ${r.first}, not the skip link`);
  else {
    await page.keyboard.press('Shift');
    await page.focus('#app a.skip-link');
    await page.keyboard.press('Enter');
    const at = await page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName} ${a.textContent.trim()}` : ''; });
    if (at !== `H1 ${want}`) bad.push(`the skip link lands on "${at}"`);
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
  }
  if (bad.length) throw new Error(bad.join('; '));
});

// A11Y-21: a page change moves focus to the new page's heading; a month change says the month;
// the details panel takes focus when opened from the keyboard; the Company sync line is live.
check('a11y-changes-announced', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const active = () => page.evaluate(() => { const a = document.activeElement; return a ? { id: a.id, text: a.textContent.trim().slice(0, 40), inInspector: !!a.closest('#inspector-detail') } : {}; });
  const bad = [];
  try {
    await page.keyboard.press('Shift');
    await page.focus('#sidebar .side-nav [data-view="reports"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('view-reports').hidden, null, { timeout: 3000 });
    let a = await active();
    if (a.id !== 'view-title' || a.text !== 'Reports') bad.push(`after Reports focus is on #${a.id} "${a.text}"`);
    await page.focus('#sidebar .side-nav [data-view="budget"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('view-budget').hidden, null, { timeout: 3000 });
    a = await active();
    if (a.id !== 'view-title' || a.text !== 'Budget') bad.push(`after Budget focus is on #${a.id} "${a.text}"`);
    // The month is said with Ready to Assign.
    const next = await page.evaluate(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + 1, 1).toLocaleString(undefined, { month: 'long' }); });
    await page.focus('#page-head [data-action="next-month"]');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    const live = await page.evaluate(() => document.getElementById('rta-live').textContent);
    if (!live.includes(next) || !/Ready to Assign/.test(live)) bad.push(`next month announced "${live}", expected the month ${next}`);
    await page.focus('#page-head [data-action="this-month"]');
    await page.keyboard.press('Enter');
    // The details panel (a column at 1440) takes focus when opened with the keyboard.
    await page.focus('#envelope-rows .env-link[data-action="select-envelope"]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#inspector-detail:not([hidden])', { timeout: 3000 });
    a = await active();
    if (!a.inInspector) bad.push(`details opened from the keyboard: focus on #${a.id} "${a.text}"`);
    await page.keyboard.press('Escape');
    const liveSync = await page.evaluate(() => document.getElementById('co-sync-line').getAttribute('aria-live'));
    if (liveSync !== 'polite') bad.push(`#co-sync-line aria-live is ${liveSync}`);
  } finally {
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
  }
  if (bad.length) throw new Error(bad.join('; '));
});

// A11Y-9: single-key shortcuts can be turned off in Settings (on by default, kept on this device);
// the arrow keys change the month from a focused button, but not in a table that scrolls with them.
check('a11y-shortcuts-setting', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const month = () => page.evaluate(() => document.getElementById('month-label').textContent);
  const dialogOpen = () => page.evaluate(() => !!document.querySelector('#tx-dialog[open]'));
  try {
    await a11yClickView(page, 'settings');
    if (!await page.locator('#keys-on').count()) throw new Error('no #keys-on switch in Settings');
    if (!await page.isChecked('#keys-on')) throw new Error('shortcuts are off by default');
    await page.uncheck('#keys-on');
    await a11yClickView(page, 'budget');
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    const m0 = await month();
    for (const k of ['n', 'e', 'm', '?', '3', 'ArrowRight']) await page.keyboard.press(k);
    await page.waitForTimeout(150);
    if (await page.evaluate(() => !!document.querySelector('dialog[open]'))) throw new Error('a shortcut opened a dialog while shortcuts are off');
    if (await page.evaluate(() => document.getElementById('view-budget').hidden)) throw new Error('"3" changed the page while shortcuts are off');
    if (await month() !== m0) throw new Error('ArrowRight changed the month while shortcuts are off');
    if (await page.evaluate(() => localStorage.getItem('envelo.keys')) !== 'off') throw new Error('the choice is not kept on this device');
    await a11yClickView(page, 'settings');
    await page.check('#keys-on');
    await a11yClickView(page, 'budget');
    // On again: the arrow keys change the month from an ordinary focused button (as in 0.4.1),
    // but not from a table that scrolls with them; N works.
    await page.focus('#page-actions [data-action="move-money"]');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    if (await month() === m0) throw new Error('ArrowRight on a focused button (Move money) does not change the month');
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(100);
    if (await month() !== m0) throw new Error('ArrowLeft on a focused button does not change the month back');
    await a11yClickView(page, 'reports');
    await page.focus('#report');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    if (await month() !== m0) throw new Error('ArrowRight in the scrollable Reports table changed the month');
    await a11yClickView(page, 'budget');
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press('n');
    await page.waitForTimeout(150);
    if (!await dialogOpen()) throw new Error('N does not open the drawer once shortcuts are back on');
  } finally {
    await page.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); try { localStorage.removeItem('envelo.keys'); } catch { /* ignore */ } });
    await a11yClickView(page, 'budget');
  }
});

// A11Y-7: the envelope table has column headers people can see (desktop) and screen readers use.
check('a11y-envelope-columns', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.theme !== 'light' || ctx.width === 1000) return;
  const r = await page.evaluate(() => {
    const t = document.getElementById('envelope-rows');
    const heads = [...t.querySelectorAll('[role="columnheader"]')];
    const head = heads.length ? heads[0].closest('[role="row"]') : null;
    const row = t.querySelector('.env-row');
    const cells = row ? [...row.children].map((c) => c.getAttribute('role')) : [];
    const box = (e) => e.getBoundingClientRect();
    const col = (name) => heads.find((h) => h.textContent.trim() === name);
    const edge = (name, sel) => { const h = col(name); const c = row && row.querySelector(sel); return h && c ? Math.round(box(h).right - box(c).right) : null; };
    return {
      role: t.getAttribute('role'), label: t.getAttribute('aria-label') || '',
      heads: heads.map((h) => h.textContent.trim()),
      headShown: !!head && head.getClientRects().length > 0,
      rowRole: row && row.getAttribute('role'), cells,
      ghRole: (t.querySelector('.gh') || {}).getAttribute?.('role'),
      off: { Assigned: edge('Assigned', '.c:has(input.amt)'), Spent: edge('Spent', '.c.spent'), Available: edge('Available', '.c:has(.avail)') },
    };
  });
  const bad = [];
  if (r.role !== 'table' || !r.label) bad.push(`#envelope-rows role "${r.role}" label "${r.label}"`);
  for (const n of ['Assigned', 'Spent', 'Available']) if (!r.heads.includes(n)) bad.push(`no "${n}" column header (${JSON.stringify(r.heads)})`);
  if (r.rowRole !== 'row' || r.cells.length !== 5 || r.cells.some((c) => c !== 'cell')) bad.push(`envelope row ${r.rowRole} cells ${JSON.stringify(r.cells)}`);
  if (r.ghRole !== 'row') bad.push(`group header role ${r.ghRole}`);
  if (ctx.width >= 1200) {
    if (!r.headShown) bad.push('the column headers are not shown on desktop');
    for (const [n, d] of Object.entries(r.off)) if (d === null || Math.abs(d) > 8) bad.push(`"${n}" header is ${d}px off its column`);
  } else if (r.headShown) bad.push('the column header row shows on a phone (the cells carry their own labels)');
  if (bad.length) throw new Error(bad.join('; '));
});

// A11Y-17: controls say what they act on; decorative chevrons are hidden; no empty table headers.
check('a11y-control-names', async (page, ctx) => {
  if (ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440 || !['budget', 'search', 'payees'].includes(ctx.view)) return;
  const bad = await page.evaluate((v) => {
    const out = [];
    const label = (b) => b.getAttribute('aria-label') || '';
    const emptyTh = (sel) => [...document.querySelectorAll(sel)].filter((th) => !th.textContent.trim()).length;
    if (v === 'budget') {
      if ([...document.querySelectorAll('#envelope-rows .chev')].some((c) => c.getAttribute('aria-hidden') !== 'true')) out.push('a group chevron is read out');
      for (const b of document.querySelectorAll('[data-action="hide-group"]')) if (!label(b).includes(b.dataset.group) || !/Hide/.test(label(b))) out.push(`Hide button "${label(b)}"`);
      for (const b of document.querySelectorAll('[data-action="fund"]')) {
        const name = b.closest('.env-row').querySelector('.env-link').textContent.trim();
        if (!label(b).startsWith(b.textContent.trim()) || !label(b).includes(name)) out.push(`Assign button "${label(b) || b.textContent.trim()}"`);
      }
      for (const b of document.querySelectorAll('[data-action="cover"]')) {
        const name = b.closest('.env-row').querySelector('.env-link').textContent.trim();
        if (!label(b).includes(b.textContent.trim()) || !label(b).includes(name)) out.push(`overspent chip "${label(b) || b.textContent.trim()}"`);
      }
      if (document.getElementById('reorder-btn').hasAttribute('aria-pressed')) out.push('Reorder both renames itself and has aria-pressed');
      if (emptyTh('#view-account thead th')) out.push('empty register header cells');
    }
    if (v === 'search') {
      const dels = [...document.querySelectorAll('#search-rows [data-action="delete-tx"]')].map(label);
      if (!dels.length || dels.some((l) => l === 'Delete transaction' || !/^Delete /.test(l))) out.push(`delete buttons "${dels[0]}"`);
      if (new Set(dels).size < dels.length * 0.8) out.push(`delete buttons repeat names (${new Set(dels).size} of ${dels.length})`);
      if (emptyTh('#view-search thead th')) out.push('empty Transactions header cells');
    }
    if (v === 'payees') {
      for (const b of document.querySelectorAll('#payee-rows [data-action="rename-payee"]')) if (!label(b).includes(b.dataset.payee) || !/Rename/.test(label(b))) { out.push(`Rename "${label(b)}"`); break; }
      for (const b of document.querySelectorAll('#payee-rows [data-action="new-payee-rule"], #payee-rows [data-action="edit-payee-rule"]')) {
        const payee = b.closest('tr').querySelector('[data-payee]').dataset.payee;
        if (!label(b).includes(payee) || !/rule/i.test(label(b))) { out.push(`rule button "${label(b)}"`); break; }
      }
      if (emptyTh('#view-payees thead th')) out.push('empty Payees header cells');
    }
    return out;
  }, ctx.view);
  if (ctx.view === 'budget') {
    await page.click('#envelope-rows .color-dot');
    await page.waitForSelector('#color-dialog[open]', { timeout: 3000 });
    const sw = await page.evaluate(() => [...document.querySelectorAll('#color-swatches button')].map((b) => ({ l: b.getAttribute('aria-label') || '', on: b.classList.contains('on'), p: b.getAttribute('aria-pressed') })));
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    if (sw.some((s) => /^Colour \d+$/.test(s.l) || !s.l) || new Set(sw.map((s) => s.l)).size !== sw.length) bad.push(`colour swatches named ${JSON.stringify(sw.map((s) => s.l).slice(0, 4))}`);
    if (sw.some((s) => (s.on ? 'true' : 'false') !== s.p)) bad.push('the current colour is not marked pressed');
  }
  if (bad.length) throw new Error(bad.join('; '));
});

// A11Y-18: a form error is tied to its field (aria-invalid, described by the message).
check('a11y-errors-on-fields', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  const field = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return e ? { inv: e.getAttribute('aria-invalid'), by: (e.getAttribute('aria-describedby') || '').split(/\s+/) } : null; }, sel);
  const bad = [];
  try {
    // An Assigned amount that is not a number.
    const id = await page.evaluate(() => document.querySelector('#envelope-rows input[data-env]').dataset.env);
    const sel = `#envelope-rows input[data-env="${id}"]`;
    await page.fill(sel, 'abc');
    await page.keyboard.press('Tab');
    await page.waitForTimeout(150);
    let f = await field(sel);
    if (f.inv !== 'true' || !f.by.includes('error')) bad.push(`Assigned field after "abc": ${JSON.stringify(f)}`);
    await page.fill(sel, '1.23');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    f = await field(sel);
    if (f.inv === 'true') bad.push('Assigned field still invalid after a good amount');
    // The transaction drawer and Move money.
    await page.evaluate(() => [...document.querySelectorAll('[data-action="new-tx"]')].find((b) => b.offsetParent).click());
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    await page.fill('#tx-form input[name="amount"]', 'abc');
    await page.click('#tx-submit');
    f = await field('#tx-form input[name="amount"]');
    if (f.inv !== 'true' || !f.by.includes('tx-error')) bad.push(`drawer amount: ${JSON.stringify(f)}`);
    await page.click('#tx-cancel');
    await page.evaluate(() => [...document.querySelectorAll('[data-action="new-tx"]')].find((b) => b.offsetParent).click());
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    f = await field('#tx-form input[name="amount"]');
    if (f.inv === 'true') bad.push('drawer amount still invalid when the drawer opens again');
    await page.click('#tx-cancel');
    await page.click('#page-actions [data-action="move-money"]');
    await page.waitForSelector('#move-dialog[open]', { timeout: 3000 });
    await page.fill('#move-form input[name="amount"]', 'abc');
    await page.click('#move-form button[type="submit"]');
    f = await field('#move-form input[name="amount"]');
    if (f.inv !== 'true' || !f.by.includes('move-error')) bad.push(`Move money amount: ${JSON.stringify(f)}`);
  } finally {
    await mock.done();
  }
  if (bad.length) throw new Error(bad.join('; '));
});

// A11Y-16: the sign-in / create-account switch is two buttons that say which is chosen (not
// half-made tabs).
check('a11y-auth-switch', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const context = await page.context().browser().newContext({ viewport: { width: 900, height: 800 } });
  try {
    const p = await context.newPage();
    await p.goto(new URL(page.url()).origin + '/');
    await p.waitForSelector('#auth:not([hidden])', { timeout: 5000 });
    const read = () => p.evaluate(() => ({
      tablist: !!document.querySelector('.auth-tabs[role="tablist"], .auth-tabs [role="tab"]'),
      pressed: [...document.querySelectorAll('.auth-tabs [data-auth-mode]')].map((b) => `${b.dataset.authMode}:${b.getAttribute('aria-pressed')}`).join(' '),
    }));
    let r = await read();
    if (r.tablist) throw new Error('the switch still says tablist/tab');
    if (r.pressed !== 'login:true register:false') throw new Error(`at first: ${r.pressed}`);
    await p.click('.auth-tabs [data-auth-mode="register"]');
    r = await read();
    if (r.pressed !== 'login:false register:true') throw new Error(`after Create account: ${r.pressed}`);
  } finally {
    await context.close();
  }
});

// Text contrast (A11Y-12, VS-11, A11Y-11, VIS-9) on every page, plus the recap, and the non-text
// colours: partly funded bars (A11Y-13), chart series (VS-13) and the recap banner's ×.
const a11yTextScan = () => {
  // color-mix() comes back as color(srgb r g b / a) with channels from 0 to 1.
  const parse = (c) => { const m = c.match(/[\d.]+/g).map(Number); const k = /^color\(/.test(c) ? 255 : 1; return { r: m[0] * k, g: m[1] * k, b: m[2] * k, a: m.length > 3 ? m[3] : 1 }; };
  const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
  const lum = (c) => [c.r, c.g, c.b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const bgOf = (el) => { const chain = []; for (let e = el; e; e = e.parentElement) chain.push(getComputedStyle(e)); let bg = { r: 255, g: 255, b: 255, a: 1 }; for (let i = chain.length - 1; i >= 0; i--) { const c = parse(chain[i].backgroundColor); if (c.a > 0) bg = over(c, bg); } return bg; };
  const opac = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity); return o; };
  const out = [];
  const seen = new Set();
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = w.nextNode())) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !el || seen.has(el) || !el.getClientRects().length) continue;
    // Not shown, decorative or a logotype (WCAG 1.4.3 exempts brand names).
    if (el.closest('[hidden], script, style, .sr-only, [inert], svg, dialog:not([open]), .side-brand, [aria-hidden="true"], [disabled], [aria-disabled="true"]')) continue;
    const cs = getComputedStyle(el);
    const o = opac(el);
    if (cs.visibility === 'hidden' || o === 0) continue;
    let hasImg = false;
    for (let e = el; e; e = e.parentElement) if (getComputedStyle(e).backgroundImage !== 'none') { hasImg = true; break; }
    seen.add(el);
    const bg = bgOf(el);
    const fg = parse(cs.color); fg.a *= o;
    const rt = ratio(over(fg, bg), bg);
    const px = parseFloat(cs.fontSize); const bold = parseInt(cs.fontWeight, 10) >= 700;
    const need = px >= 24 || (px >= 18.66 && bold) ? 3 : 4.5;
    if (rt < need - 0.005 && !hasImg) out.push(`"${n.textContent.trim().slice(0, 24)}" ${rt.toFixed(2)}:1 (${px}px, needs ${need})`);
    else if (rt < need - 0.005 && hasImg) out.push(`"${n.textContent.trim().slice(0, 24)}" on an image/gradient ${rt.toFixed(2)}:1`);
  }
  return out;
};
check('a11y-contrast', async (page, ctx) => {
  if (ctx.width === 1000 && ctx.theme === 'dark') return;
  // Text is measured at rest: a toast caught in its .25 s fade read as 1.02:1 (white on #161616 at 1% opacity).
  // Running transitions and finite animations finish first (at most 2 s), and the scan follows with none running.
  const scan = async (where) => (await page.evaluate(`(async () => {
    const until = performance.now() + 2000;
    for (;;) {
      const moving = document.getAnimations().filter((a) => a.playState === 'running' && Number.isFinite(a.effect ? a.effect.getComputedTiming().endTime : Infinity));
      if (!moving.length || performance.now() >= until) break;
      await Promise.race([Promise.all(moving.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, until - performance.now()))]);
    }
    return (${a11yTextScan.toString()})();
  })()`)).map((s) => `${where}: ${s}`);
  const bad = await scan(ctx.view);
  const nonText = await page.evaluate((fn) => {
    const ratio = new Function(`return (${fn})()`)();
    const out = [];
    const surf = (el) => { for (let q = el; q; q = q.parentElement) { const b = getComputedStyle(q).backgroundColor; if (!/rgba\(.*, 0\)$/.test(b) && b !== 'transparent') return b; } return 'rgb(255, 255, 255)'; };
    for (const bar of document.querySelectorAll('#view-budget:not([hidden]) .tbar.fund-partial')) {
      const fill = getComputedStyle(bar.querySelector('i')).backgroundColor;
      const track = surf(bar);
      const card = surf(bar.parentElement);
      if (ratio(fill, track) < 3 || ratio(fill, card) < 3) { out.push(`partly funded bar ${fill}: ${ratio(fill, track).toFixed(2)} on its track, ${ratio(fill, card).toFixed(2)} on the card`); break; }
    }
    if (!document.getElementById('view-reports').hidden) {
      const card = surf(document.querySelector('#view-reports .card'));
      for (let k = 1; k <= 7; k++) {
        const p = document.createElement('i'); p.style.color = `var(--series-${k})`; document.querySelector('#view-reports .card').appendChild(p);
        const c = getComputedStyle(p).color; p.remove();
        if (ratio(c, card) < 3) out.push(`chart series ${k} ${c} is ${ratio(c, card).toFixed(2)}:1 on the card`);
      }
    }
    return out;
  }, contrastFn.toString());
  bad.push(...nonText);
  if (ctx.view === 'reports' && ctx.width !== 1000) {
    await page.click('#view-reports [data-action="open-recap"]');
    await page.waitForFunction(() => !document.getElementById('view-recap').hidden, null, { timeout: 3000 });
    await page.waitForTimeout(200);
    bad.push(...await scan('recap'));
    await a11yClickView(page, 'reports');
  }
  if (bad.length) throw new Error(bad.slice(0, 6).join('; ') + (bad.length > 6 ? ` (+${bad.length - 6} more)` : ''));
});

// VIS-10 + A11Y-5: the Reports table fits on desktop; the tables that can scroll sideways are
// named regions the keyboard can reach.
check('a11y-report-table', async (page, ctx) => {
  if (ctx.view !== 'reports' || ctx.theme !== 'light') return;
  const r = await page.evaluate(() => {
    const one = (id) => { const e = document.getElementById(id); return { sw: e.scrollWidth, cw: e.clientWidth, tab: e.getAttribute('tabindex'), role: e.getAttribute('role'), label: e.getAttribute('aria-label') || '' }; };
    return { report: one('report'), calc: one('calc-table') };
  });
  const bad = [];
  // From 1200 up it fits; narrower (nine columns of money beside the sidebar) it scrolls, from the keyboard too.
  if (ctx.width >= 1200 && r.report.sw > r.report.cw + 1) bad.push(`#report is ${r.report.sw}px wide in ${r.report.cw}px`);
  for (const [k, v] of Object.entries(r)) if (v.tab !== '0' || v.role !== 'region' || !v.label) bad.push(`${k}: tabindex ${v.tab} role ${v.role} label "${v.label}"`);
  if (bad.length) throw new Error(bad.join('; '));
});

// VS-13 + A11Y-15: a chart can be read without a mouse: it takes focus, the arrow keys step through
// its values (without changing the month), and a table of its values is there for screen readers.
check('a11y-charts', async (page, ctx) => {
  if (ctx.view !== 'reports' || !A11Y_TWO(ctx)) return;
  const r = await page.evaluate(() => [...document.querySelectorAll('#view-reports .chart')].map((c) => ({
    id: c.id, tab: (c.querySelector('svg') || { getAttribute: () => null }).getAttribute('tabindex'),
    rows: c.querySelectorAll('table tbody tr').length, hidden: !!c.querySelector('table') && (c.querySelector('table').closest('.sr-only') || c.querySelector('table')).getBoundingClientRect().width > 2,
    // The chart's description is that table (read by screen readers, hidden from view).
    desc: (() => { const s = c.querySelector('svg'); const d = s && document.getElementById(s.getAttribute('aria-describedby') || ''); return !!d && c.contains(d) && d.querySelectorAll('tbody tr').length > 0; })(),
  })));
  const bad = r.filter((c) => c.tab !== '0' || !c.rows || c.hidden || !c.desc).map((c) => `#${c.id}: tabindex ${c.tab}, ${c.rows} table rows${c.hidden ? ', table shown' : ''}${c.desc ? '' : ', not the chart\'s description'}`);
  const m0 = await page.evaluate(() => document.getElementById('month-label').textContent);
  await page.keyboard.press('Shift');
  await page.focus('#chart-income svg');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(100);
  const tip = await page.evaluate(() => { const t = document.getElementById('chart-tip'); return t && !t.hidden ? t.textContent.trim() : ''; });
  if (!tip) bad.push('no values shown when stepping through a chart with the keyboard');
  if (await page.evaluate(() => document.getElementById('month-label').textContent) !== m0) bad.push('the arrow key in a chart changed the month');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  if (await page.evaluate(() => { const t = document.getElementById('chart-tip'); return t && !t.hidden; })) bad.push('the values stay shown after the chart loses focus');
  if (bad.length) throw new Error(bad.join('; '));
});

// VS-9 + A11Y-20: on phones every target is at least 24x24 (or has room around it), and the bottom
// tabs, the More sheet and the close/dismiss × buttons are 44px.
const a11ySmallTargets = () => {
  const sel = 'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], label.file-btn';
  const rects = [...document.querySelectorAll(sel)].filter((e) => {
    if (e.closest('[hidden], dialog:not([open]), [inert], .sr-only')) return false;
    const cs = getComputedStyle(e);
    if (cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  }).map((e) => ({ e, r: e.getBoundingClientRect() }));
  const small = (x) => x.r.width < 23.5 || x.r.height < 23.5;
  const out = [];
  for (const s of rects.filter(small)) {
    // A small target passes if a 24px circle on its centre touches no other target (WCAG 2.5.8).
    const cx = s.r.left + s.r.width / 2; const cy = s.r.top + s.r.height / 2;
    const crowded = rects.some((o) => {
      if (o === s || o.e.contains(s.e) || s.e.contains(o.e)) return false;
      if (small(o)) return Math.hypot(o.r.left + o.r.width / 2 - cx, o.r.top + o.r.height / 2 - cy) < 24;
      return Math.hypot(Math.max(o.r.left - cx, 0, cx - o.r.right), Math.max(o.r.top - cy, 0, cy - o.r.bottom)) < 12;
    });
    if (crowded) out.push(`${s.e.tagName.toLowerCase()} "${(s.e.getAttribute('aria-label') || s.e.textContent || s.e.className).trim().replace(/\s+/g, ' ').slice(0, 24)}" ${Math.round(s.r.width)}x${Math.round(s.r.height)}`);
  }
  return out;
};
check('a11y-touch-targets', async (page, ctx) => {
  if (ctx.width !== 390 || ctx.theme !== 'light') return;
  const bad = new Set();
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  try {
    for (let y = 0; y < h; y += 600) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(40);
      for (const s of await page.evaluate(`(${a11ySmallTargets.toString()})()`)) bad.add(s);
    }
  } finally { await page.evaluate(() => window.scrollTo(0, 0)); }
  const size = (sel) => page.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return { t: (e.textContent || e.getAttribute('aria-label') || '').trim(), w: Math.round(r.width), h: Math.round(r.height) }; }), sel);
  for (const b of await size('.bottom-nav button')) if (b.h < 44) bad.add(`bottom tab "${b.t}" ${b.w}x${b.h}`);
  if (ctx.view === 'budget') {
    await page.click('.bottom-nav [data-action="more"]');
    await page.waitForSelector('#more-dialog[open]', { timeout: 3000 });
    for (const b of await size('#more-dialog button')) if (b.h < 44) bad.add(`More sheet "${b.t}" ${b.w}x${b.h}`);
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    for (const b of await size('#recap-banner .icon, .arr')) if (b.h < 44 || b.w < 44) bad.add(`"${b.t}" ${b.w}x${b.h}`);
    await page.click('.bottom-nav [data-action="new-tx"]');
    await page.waitForSelector('#tx-dialog[open]', { timeout: 3000 });
    for (const b of await size('#tx-dialog .drawer-head .icon')) if (b.h < 44 || b.w < 44) bad.add(`drawer close ${b.w}x${b.h}`);
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  }
  if (bad.size) throw new Error([...bad].slice(0, 8).join('; ') + (bad.size > 8 ? ` (+${bad.size - 8} more)` : ''));
});

// Parked 0.4.1 minor: the Assigned field of a funded envelope shows a 3:1 focus indicator in every
// style and theme (an outline, a ring or a border), read once its transition has run.
check('a11y-fund-full-focus', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.width === 1000) return;
  const sel = '#envelope-rows input.amt.fund-full';
  if (!await page.locator(sel).count()) throw new Error('fixture: no funded envelope shown');
  await page.keyboard.press('Shift');
  await page.locator(sel).first().focus();
  await page.waitForTimeout(300);
  const r = await page.evaluate((fn) => {
    const ratio = new Function(`return (${fn})()`)();
    const el = document.activeElement; const cs = getComputedStyle(el);
    let surf = 'rgb(255, 255, 255)';
    for (let q = el.parentElement; q; q = q.parentElement) { const b = getComputedStyle(q).backgroundColor; if (!/rgba\(.*, 0\)$/.test(b) && b !== 'transparent') { surf = b; break; } }
    const shadow = cs.boxShadow === 'none' ? null : (cs.boxShadow.match(/rgba?\([^)]*\)/) || [null])[0];
    const ring = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 ? ratio(cs.outlineColor, surf) : 0;
    return { best: Math.max(ring, shadow ? ratio(shadow, surf) : 0, ratio(cs.borderBottomColor, surf)), cs: `${cs.outlineStyle} ${cs.outlineColor} / ${cs.boxShadow}`, surf };
  }, contrastFn.toString());
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  if (r.best < 3) throw new Error(`focused funded Assigned field: best indicator ${r.best.toFixed(2)}:1 (${r.cs} on ${r.surf})`);
});

// ---- 0.4.2 A11Y, review round 1 ----
const a11yFocus = (page) => page.evaluate(() => { const a = document.activeElement; return !a || a === document.body ? 'BODY' : `${a.tagName}#${a.id}${a.closest('.chart') ? ` in #${a.closest('.chart').id}` : ''}`; });

// I1: the details column opened from the keyboard keeps focus on its heading when it is redrawn
// (a month change with the arrow keys or T).
check('a11y-details-focus-kept', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const bad = [];
  try {
    await page.keyboard.press('Shift');
    await page.focus('#envelope-rows button.env-link[data-action="select-envelope"]');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    if (await a11yFocus(page) !== 'H2#insp-name') bad.push(`opened from the keyboard: focus on ${await a11yFocus(page)}`);
    for (const k of ['ArrowRight', 't']) {
      await page.keyboard.press(k);
      await page.waitForTimeout(150);
      const at = await a11yFocus(page);
      if (at !== 'H2#insp-name') bad.push(`after ${k}: focus on ${at}`);
    }
  } finally {
    await page.evaluate(() => { const b = document.querySelector('#inspector-detail [data-action="close-inspector"]'); if (b) b.click(); });
    await page.keyboard.press('t');
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
  }
  if (bad.length) throw new Error(bad.join('; '));
});

// I2: a focused chart that is redrawn (T, a resize) keeps focus and goes on showing the values.
check('a11y-chart-focus-kept', async (page, ctx) => {
  if (ctx.view !== 'reports' || !A11Y_TWO(ctx)) return;
  const bad = [];
  const tip = () => page.evaluate(() => { const t = document.getElementById('chart-tip'); return t && !t.hidden ? t.textContent.trim() : ''; });
  try {
    await page.keyboard.press('Shift');
    await page.focus('#chart-income svg');
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(100);
    const before = await tip();
    await page.keyboard.press('t');
    await page.waitForTimeout(200);
    let at = await a11yFocus(page);
    if (!/^svg#? in #chart-income$/i.test(at)) bad.push(`after T: focus on ${at}`);
    else if (await tip() !== before) bad.push(`after T: the chart shows "${await tip()}", was "${before}"`);
    await setSize(page, ctx.width - 40);
    await page.waitForTimeout(400);
    at = await a11yFocus(page);
    if (!/^svg#? in #chart-income$/i.test(at)) bad.push(`after a resize: focus on ${at}`);
  } finally {
    await setSize(page, ctx.width);
    await page.waitForTimeout(300);
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
  }
  if (bad.length) throw new Error(bad.join('; '));
});

// M2: signing out puts the plain app title back (not the last page's), and signing in names the page again.
check('a11y-title-signed-out', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const me = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user);
  const auth = [
    [(u) => u.pathname === '/api/logout', (route) => coJson(route, { ok: true })],
    [(u) => u.pathname === '/api/login', (route) => coJson(route, { user: me })],
  ];
  for (const [m, h] of auth) await page.route(m, h);
  const bad = [];
  try {
    await a11yClickView(page, 'settings');
    await page.evaluate(() => document.querySelector('[data-action="logout"]').click());
    await page.waitForSelector('#auth:not([hidden])', { timeout: 4000 });
    const out = await page.title();
    if (out !== 'Envelo') bad.push(`signed out, the title is "${out}"`);
    await page.fill('#auth-form input[name="email"]', me.email);
    await page.fill('#auth-password', 'fictional-password-1');
    await page.click('#auth-submit');
    await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await page.waitForTimeout(150);
    const back = await page.title();
    if (back !== 'Budget · Envelo') bad.push(`signed in again, the title is "${back}"`);
  } finally {
    for (const [m, h] of auth) await page.unroute(m, h);
    if (await page.evaluate(() => document.getElementById('view-budget').hidden)) await a11yClickView(page, 'budget');
  }
  if (bad.length) throw new Error(bad.join('; '));
});


// 0.4.2: a new invite link for an email says that the earlier one (still live) stopped working,
// and the first link says nothing of the kind. A waiting share whose email got an account without
// the link tells the owner so (served by a mocked /api/shares), without overflowing at 390 px.
check('invite-link-replaced-and-claimed', async (page, ctx) => {
  if (ctx.view !== 'settings') return;
  // Each run makes two links for the shared owner account: a few runs are enough.
  const pick = `${ctx.style}/${ctx.theme}/${ctx.width}`;
  if (!['studio/light/1440', 'classic/dark/390', 'studio/dark/390', 'classic/light/1000'].includes(pick)) return;
  const base = new URL(page.url()).origin;
  const owner = await shareSetup(base);
  const email = `relink-${ctx.style}-${ctx.theme}-${ctx.width}@example.com`;
  const o = await acctPage(page, ctx, owner);
  try {
    await o.p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await acctView(o.p, 'settings');
    const dialogText = async () => {
      await o.p.waitForSelector('#link-dialog[open]', { timeout: 4000 });
      const text = (await o.p.textContent('#link-dialog')).replace(/\s+/g, ' ').trim();
      await o.p.click('#link-dialog [data-action="close-dialog"]');
      await o.p.waitForSelector('#link-dialog[open]', { state: 'detached', timeout: 2000 });
      return text;
    };
    await o.p.fill('#invite-form input[name=email]', email);
    await o.p.click('#invite-form button[type=submit]');
    const first = await dialogText();
    if (/no longer works/i.test(first)) throw new Error(`the first link says an earlier one stopped working: ${first}`);
    await o.p.waitForSelector(`#invite-list [data-action="new-invite-link"][data-email="${email}"]`, { timeout: 3000 });
    await o.p.click(`#invite-list [data-action="new-invite-link"][data-email="${email}"]`);
    const second = await dialogText();
    if (!second.includes(`The earlier link you made for ${email} no longer works`)) throw new Error(`a new link does not say the earlier one stopped working: ${second}`);
    // The waiting share of an email someone registered without the link.
    const claimed = 'claimed-partner@example.com';
    await o.p.route('**/api/shares', (r) => (r.request().method() !== 'GET' ? r.fallback() : r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ incoming: [], outgoing: [{ id: 'sh-claimed', owner: SHARE_OWNER, member: claimed, role: 'view', envelopeIds: ['e1'], createdAt: new Date().toISOString(), pending: true, invite: { status: 'waiting', expiresAt: new Date(Date.now() + 864e5).toISOString() }, accountMade: true }] }),
    })));
    await o.p.reload();
    await o.p.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    await acctView(o.p, 'settings');
    await o.p.waitForFunction((m) => document.getElementById('share-list').textContent.includes(m), claimed, { timeout: 4000 });
    const row = await o.p.evaluate(() => {
      const li = document.querySelector('#share-list li');
      const note = li && li.querySelector('.share-claimed');
      return { text: note ? note.textContent.replace(/\s+/g, ' ').trim() : '', over: li ? li.scrollWidth - li.clientWidth : -1, page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    if (!/made without your link/.test(row.text) || !/ask whoever runs this Envelo/.test(row.text)) throw new Error(`the waiting share does not warn about the account: "${row.text}"`);
    if (row.over > 1 || row.page > 1) throw new Error(`the warning overflows (row ${row.over}px, page ${row.page}px)`);
    if (o.errors.length) throw new Error(`page errors: ${o.errors.join(' | ')}`);
  } finally {
    await o.context.close();
  }
});

// ---- 0.4.2 Company fixes ----
// The IVA tile's amount and a Company text, as shown.
const coIvaTile = (page) => page.evaluate(() => {
  const t = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const tile = [...document.querySelectorAll('#co-kpis .co-kpi')].find((k) => /IVA/.test(t(k.querySelector('.co-kpi-label'))));
  return t(tile && tile.querySelector('.co-kpi-value'));
});
const coFmtDate = (page, d) => page.evaluate((iso) => {
  const [y, m, day] = iso.split('-').map(Number);
  const o = { day: 'numeric', month: 'short' };
  if (y !== new Date().getFullYear()) o.year = 'numeric';
  return new Date(y, m - 1, day).toLocaleDateString(undefined, o);
}, d);

// CO-9: with no complete month of history yet, Runway says so and when it starts counting,
// instead of "cash is not running down"; with 3 complete months it says which months it averages.
check('company-runway-no-history', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const Bm = require('../src/budget.js');
  const b = Bm.create();
  const month = coDay(0).slice(0, 7);
  const last = Bm.shiftMonth(month, -1);
  const acct = Bm.addAccount(b, { name: 'Conta empresa', balance: 3000000, date: `${last}-01` });
  const supply = Bm.addEnvelope(b, { name: '📦 Fornecedores', group: 'Negócio' });
  for (const m of [last, month]) {
    Bm.addTransaction(b, { kind: 'income', date: `${m}-01`, payee: 'Cliente Exemplo Lda', amount: 200000, accountId: acct.id });
    Bm.addTransaction(b, { kind: 'spend', date: `${m}-01`, payee: 'Fornecedor Alfa Lda', amount: 500000, envelopeId: supply.id, accountId: acct.id });
  }
  if (Bm.ensureGroupColors) Bm.ensureGroupColors(b);
  const budget = JSON.parse(JSON.stringify(b));
  await withCompany(page, ctx, { budget }, async (st) => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const runway = () => coText(page, '#co-runway');
    const r = await runway();
    const from = await coFmtDate(page, `${Bm.shiftMonth(last, 2)}-01`);
    if (/not running down/.test(r)) throw new Error(`with one month of history, Runway says cash is not running down: "${r}"`);
    if (!r.includes(`Not enough history yet: runway needs a complete month of transactions, so it starts counting on ${from}.`)) throw new Error(`Runway reads "${r}", expected it to say it starts counting on ${from}`);
    if (!/Average net outflow a month\s*not known yet/.test(r)) throw new Error(`the average reads as known: "${r}"`);
    // The Runway tile at the top says why it has no figure (M4).
    const tile = await page.evaluate(() => {
      const k = [...document.querySelectorAll('#co-kpis .co-kpi')].find((el) => /Runway/.test(el.querySelector('.co-kpi-label').textContent));
      return k ? { value: k.querySelector('.co-kpi-value').textContent.trim(), sub: k.querySelector('.co-kpi-sub').textContent.trim() } : null;
    });
    if (!tile || tile.value !== '—' || !/^Not enough history yet/.test(tile.sub)) throw new Error(`the Runway tile reads ${JSON.stringify(tile)}`);
    // The usual fixture: transactions from 3 months ago, the first of them partial (it may start
    // mid-month), so the average is of the 2 complete months since, and says so.
    const full = coBudget();
    for (const k of Object.keys(budget)) delete budget[k];
    Object.assign(budget, full);
    await st.reload();
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const r3 = await runway();
    if (!r3.includes('Cash divided by the average net outflow of the last 2 complete months.')) throw new Error(`Runway with 2 complete months reads "${r3}"`);
  });
});

// Open credit notes that no open invoice of the same party is left for: listed under the table,
// never taken off another party's invoices, and not in the total.
check('company-leftover-credit-note', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const docs = coDocs();
  const nc = docs.find((d) => d.id === 'moloni:NC 26/12');
  docs.push({ ...nc, id: 'moloni:NC 26/14', number: 'NC 26/14', party: { name: 'Cliente Sem Faturas Lda', nif: '500000099', country: 'PT' },
    status: 'open', paid_amount: 0, net: 20000, vat: [{ rate: 23, base: 20000, amount: 4600 }], total: 24600 });
  await withCompany(page, ctx, { docs }, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const note = await coText(page, '#co-owed .co-leftover');
    const total = await coText(page, '#co-owed-total');
    const want = `NC 26/14 from Cliente Sem Faturas Lda, ${await coMoney(page, 24600)}`;
    if (!note || !note.includes(want) || !/left out of the total/.test(note)) throw new Error(`the credit note with nothing to go against is not listed: "${note}"`);
    if (total !== await coMoney(page, 459700)) throw new Error(`Owed total ${total}, expected ${await coMoney(page, 459700)} (the credit note is not taken off anything)`);
    if (await coText(page, '#co-bills .co-leftover')) throw new Error('Bills to pay lists a leftover credit note');
  });
});

// IVA credit ruling: a credit older than 12 months is taken as refunded unless marked "Still
// carrying"; a credit marked "Refunded" stops counting now. Marks are saved with the budget and undo.
check('company-iva-credit-marks', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const docs = coDocs();
  const fc = docs.find((d) => d.id === 'moloni:FC 2026/131');
  const bill = (id, date, net, vat) => ({ ...fc, id: `moloni:${id}`, number: id, date, due_date: date, net, vat: [{ rate: 23, base: net, amount: vat }], total: net + vat, status: 'paid', paid_amount: net + vat });
  // 230.00 of IVA credit from about 15 months ago (past 12 months), 115.00 from an earlier period this year.
  docs.push(bill('FC 2025/050', coDay(-460), 100000, 23000), bill('FC 2026/060', coDay(-100), 50000, 11500));
  const saves = [];
  const capture = (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    saves.push(route.request().postDataJSON());
    return coJson(route, { revision: 424242, savedAt: new Date().toISOString() });
  };
  await withCompany(page, ctx, { docs }, async () => {
    await page.route('**/api/budget', capture);
    try {
      await coOpen(page, 'company');
      await coState(page, 'ready');
      const m = (c) => coMoney(page, c);
      const lines = () => page.evaluate(() => [...document.querySelectorAll('#co-iva-more .co-credit')].map((el) => ({
        key: el.dataset.key, text: el.querySelector('.co-prev').textContent.replace(/\s+/g, ' ').trim(),
        marks: [...el.querySelectorAll('[data-action="co-credit-mark"]')].map((b) => b.dataset.mark),
      })));
      const tileIs = async (cents, when) => {
        const want = await m(cents);
        await page.waitForFunction(([w]) => [...document.querySelectorAll('#co-kpis .co-kpi')].some((k) => /IVA/.test(k.textContent) && k.querySelector('.co-kpi-value').textContent.replace(/\s+/g, ' ').trim() === w), [want], { timeout: 3000 })
          .catch(async () => { throw new Error(`${when}: the IVA tile shows ${await coIvaTile(page)}, expected ${want}`); });
      };
      // No marks: the old credit is taken as refunded, the recent one goes into this return: 621.00 - 115.00.
      await tileIs(50600, 'without marks');
      let ls = await lines();
      const [m230, m115] = [await m(23000), await m(11500)];
      const old = ls.find((l) => l.text.startsWith(`${m230} credit from`));
      const recent = ls.find((l) => l.text.startsWith(`${m115} credit from`));
      if (ls.length !== 2 || !old || !recent) throw new Error(`credits listed: ${JSON.stringify(ls)}`);
      if (!/was not used within 12 months, so Envelo takes it as refunded/.test(old.text) || old.marks.join() !== 'refunded,carrying') throw new Error(`old credit: ${JSON.stringify(old)}`);
      if (!/goes into this return\. It counts up to the return for .+, then as refunded\./.test(recent.text) || recent.marks.join() !== 'refunded,carrying') throw new Error(`recent credit: ${JSON.stringify(recent)}`);
      const click = (key, mark) => page.click(`#co-iva-more [data-action="co-credit-mark"][data-key="${key}"][data-mark="${mark}"]`);
      // Still carrying: the old credit counts again, 506.00 - 230.00. Saved with the budget; the focus stays on its line.
      await click(old.key, 'carrying');
      await tileIs(27600, 'old credit marked still carrying');
      const focus = await page.evaluate(() => ({ key: document.activeElement.dataset.key, mark: document.activeElement.dataset.mark }));
      if (focus.key !== old.key || focus.mark !== '') throw new Error(`after marking, the focus is on ${JSON.stringify(focus)}, expected the line's "Clear mark"`);
      ls = await lines();
      if (!/Marked as still carrying: it counts until used up\./.test(ls.find((l) => l.key === old.key).text)) throw new Error(`marked line: ${JSON.stringify(ls)}`);
      const t0 = Date.now();
      while (!saves.some((b) => b.company && b.company.ivaCredits && b.company.ivaCredits[old.key] === 'carrying') && Date.now() - t0 < 4000) await page.waitForTimeout(100);
      const saved = saves[saves.length - 1];
      if (!saved || JSON.stringify(saved.company) !== JSON.stringify({ ivaCredits: { [old.key]: 'carrying' } })) throw new Error(`saved company settings: ${JSON.stringify(saved && saved.company)}`);
      // Refunded: the recent credit stops counting in this return, 621.00 - 230.00.
      await click(recent.key, 'refunded');
      await tileIs(39100, 'recent credit marked refunded');
      ls = await lines();
      if (!/marked as refunded, so it no longer goes into returns not filed yet/.test(ls.find((l) => l.key === recent.key).text)) throw new Error(`refunded line: ${JSON.stringify(ls)}`);
      // Undo (the toast's button) takes the last mark back.
      await page.click('#toast button');
      await tileIs(27600, 'after Undo');
      // Clear mark: back to the cautious default, and no company settings left in the budget.
      await click(old.key, '');
      await tileIs(50600, 'after clearing the mark');
      const t1 = Date.now();
      while (!(saves.length && !('company' in saves[saves.length - 1])) && Date.now() - t1 < 4000) await page.waitForTimeout(100);
      if ('company' in saves[saves.length - 1]) throw new Error(`with no marks left the budget still has ${JSON.stringify(saves[saves.length - 1].company)}`);
    } finally {
      await page.unroute('**/api/budget', capture);
    }
  });
});

// VS-14: offline after a reload, Company stays in the menu and its page says it is offline (not
// "Loading documents…" for ever); Try again loads it once the server answers.
check('company-offline-keeps-nav', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  await withCompany(page, ctx, {}, async (st) => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const isCrm = (u) => u.pathname === '/api/crm' || u.pathname.startsWith('/api/crm/') || u.pathname === '/api/finance';
    const cut = (route) => route.abort('internetdisconnected');
    await page.route(isCrm, cut);
    try {
      await st.reload();
      await page.waitForFunction(() => {
        const el = document.querySelector('#sidebar [data-view="company"]');
        return !!el && !el.hidden && el.getClientRects().length > 0;
      }, null, { timeout: 3000 }).catch(() => { throw new Error('offline after a reload, Company is gone from the sidebar'); });
      await coOpen(page, 'company');
      await coState(page, 'offline');
      const msg = await coText(page, '#co-message');
      if (!/You are offline/.test(msg) || !/Try again/.test(msg)) throw new Error(`offline message: "${msg}"`);
      await page.unroute(isCrm, cut);
      // Try again from the keyboard: once the page loads, the focus is on Sync now, not lost (I3).
      await page.focus('#co-message [data-action="co-retry"]');
      await page.keyboard.press('Enter');
      await coState(page, 'ready');
      const active = await page.evaluate(() => (document.activeElement ? document.activeElement.id || document.activeElement.tagName : ''));
      if (active !== 'co-sync-btn') throw new Error(`after Try again the focus is on ${active}, not on Sync now`);
    } finally {
      await page.unroute(isCrm, cut).catch(() => {});
    }
  });
});

// A busy Sync now (aria-disabled while the sync runs) still takes the pointer: a click focuses it and
// does nothing else, the not-allowed cursor shows, and neither hover, a mouse press nor Space changes
// its look (Classic used to press it down).
check('company-busy-button-keeps-pointer', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  await withCompany(page, ctx, {}, async (st) => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    st.slowSync = true;
    st.syncMs = 8000;
    await page.click('#co-sync-btn');
    await page.waitForFunction(() => document.getElementById('co-sync-btn').getAttribute('aria-disabled') === 'true', null, { timeout: 3000 });
    const syncs = () => st.requests.filter((r) => r.path === '/api/crm/sync').length;
    const before = syncs();
    const look = () => page.evaluate(() => {
      const b = document.getElementById('co-sync-btn');
      const cs = getComputedStyle(b);
      return { busy: b.getAttribute('aria-disabled'), pe: cs.pointerEvents, cursor: cs.cursor, bg: cs.backgroundColor, border: cs.borderColor, transform: cs.transform, shadow: cs.boxShadow, filter: cs.filter, focused: document.activeElement === b };
    });
    await page.mouse.move(2, 2);
    await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    await page.waitForTimeout(300);
    const idle = await look();
    const same = (a, what, base = idle) => {
      for (const k of ['bg', 'border', 'transform', 'shadow', 'filter']) if (a[k] !== base[k]) throw new Error(`${ctx.style}: ${what} changes the busy button's ${k}: ${base[k]} -> ${a[k]}`);
    };
    const box = await page.locator('#co-sync-btn').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(300);
    const hover = await look();
    if (hover.busy !== 'true') throw new Error('the sync finished before the check');
    if (hover.pe === 'none') throw new Error(`${ctx.style}: the busy button has pointer-events: none`);
    if (hover.cursor !== 'not-allowed') throw new Error(`${ctx.style}: the busy button's cursor is ${hover.cursor}`);
    same(hover, 'hovering');
    await page.mouse.down();
    await page.waitForTimeout(250);
    same(await look(), 'a mouse press');
    await page.mouse.up();
    const clicked = await look();
    if (!clicked.focused) throw new Error(`${ctx.style}: a click on the busy button leaves the focus on ${await page.evaluate(() => document.activeElement.tagName)}`);
    // From the keyboard the focus ring shows: holding Space changes nothing more.
    await page.keyboard.press('Shift');
    await page.waitForTimeout(250);
    const ring = await look();
    await page.keyboard.down(' ');
    await page.waitForTimeout(250);
    same(await look(), 'holding Space', ring);
    await page.keyboard.up(' ');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    if (syncs() !== before) throw new Error(`${ctx.style}: pressing the busy button started ${syncs() - before} more syncs`);
    await page.mouse.move(2, 2);
  });
});

// CO-10: six- and seven-figure amounts in the Profit table fit their cells on 320, 360 and 375 px phones.
check('company-profit-narrow', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.theme !== 'light' || ctx.width !== 390) return;
  const Bm = require('../src/budget.js');
  const docs = coDocs();
  const ft = docs.find((d) => d.id === 'moloni:FT 26/303');
  const fc = docs.find((d) => d.id === 'moloni:FC 2026/131');
  const T = coDay(0);
  const prev = `${Bm.shiftMonth(T.slice(0, 7), -1)}-10`;
  const big = (base, id, date, kind) => ({ ...base, id: `moloni:${id}`, number: id, kind, date, due_date: date, net: 187669321,
    vat: [{ rate: 23, base: 187669321, amount: 43163944 }], total: 230833265, status: 'paid', paid_amount: 230833265 });
  docs.push(big(ft, 'FT 26/900', prev, 'sale_invoice'), big(fc, 'FC 2026/900', T, 'purchase_invoice'));
  await withCompany(page, ctx, { docs }, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    try {
      for (const by of ['month', 'quarter']) {
        await page.click(`#co-profit [data-action="co-profit-by"][data-by="${by}"]`);
        for (const w of [320, 360, 375]) {
          await page.setViewportSize({ width: w, height: 900 });
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const r = await page.evaluate(() => {
            const table = document.querySelector('#co-profit-table table');
            const card = document.getElementById('co-profit');
            const cut = [...table.querySelectorAll('th, td')].filter((c) => c.getClientRects().length && c.scrollWidth > c.clientWidth)
              .map((c) => `"${c.textContent.trim()}" ${c.scrollWidth}>${c.clientWidth}`);
            const text = table.textContent;
            // Laid out as a grid, the table keeps its meaning for screen readers through roles (M3).
            const role = (sel, want) => [...table.querySelectorAll(sel)].filter((el) => el.getAttribute('role') !== want).map((el) => `${el.tagName} ${el.textContent.trim()}`);
            const roles = [table.getAttribute('role') === 'table' ? [] : ['table'], role('tr', 'row'), role('thead th', 'columnheader'), role('tbody th', 'rowheader'), role('td', 'cell')].flat();
            return { cut, wide: table.getBoundingClientRect().right > card.getBoundingClientRect().right - 1, text, page: document.documentElement.scrollWidth > window.innerWidth, roles };
          });
          if (!/\d,\d{3},\d{3}\.\d{2}/.test(r.text)) throw new Error(`fixture: the table has no seven-figure amount: ${r.text}`);
          if (r.roles.length) throw new Error(`${ctx.style} ${w}px by ${by}: no table role on ${r.roles.slice(0, 4).join(', ')}`);
          if (r.cut.length) throw new Error(`${ctx.style} ${w}px by ${by}: cut off ${r.cut.join(', ')}`);
          if (r.wide || r.page) throw new Error(`${ctx.style} ${w}px by ${by}: the table is wider than its card`);
        }
        await page.setViewportSize({ width: ctx.width, height: 900 });
      }
      await page.setViewportSize({ width: 320, height: 900 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.locator('#co-profit').screenshot({ path: path.join(SHOTS, `company-profit-320-${ctx.style}.png`) });
    } finally {
      await page.setViewportSize({ width: ctx.width, height: 900 });
    }
  });
});

// M-2: a bank row for what is left of an invoice after the client's open credit note is suggested,
// and taking the invoice moves the credit note on to the client's next invoice: rows are matched again.
check('csv-invoice-net-of-credit-note', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const [ft] = FICTIONAL_DOCS();
  const extraDocs = [
    { ...ft, id: 'moloni:FT 26/290', number: 'FT 26/290', date: isoDay(-2), due_date: isoDay(20), net: 50000, vat: [{ rate: 23, base: 50000, amount: 11500 }], total: 61500 },
    { ...ft, id: 'moloni:NC 26/9', kind: 'sale_credit_note', number: 'NC 26/9', date: isoDay(-3), due_date: null, net: 20000, vat: [{ rate: 23, base: 20000, amount: 4600 }], total: 24600 },
  ];
  const mock = await mockCompany(page, { extraDocs });
  // 1,230.00: FT 26/284 in full. 369.00: FT 26/290 less the credit note, once FT 26/284 is taken.
  // 984.00: FT 26/284 less the credit note (246.00 taken off the client's earliest due invoice).
  const csvText = `Date,Description,Amount\n${isoDay(0)},TRF CLIENTE EXEMPLO LDA,1230.00\n${isoDay(0)},TRF CLIENTE EXEMPLO LDA,369.00\n${isoDay(-1)},TRF CLIENTE EXEMPLO LDA,984.00\n`;
  const hints = () => page.$$eval('#csv-dialog .inv-slot', (els) => els.map((s) => {
    const h = s.querySelector('.inv-suggest');
    return h ? `${h.classList.contains('linked') ? 'linked' : 'suggest'} ${(h.querySelector('.inv-text').textContent.match(/F[TC] \d+\/\d+/) || [''])[0]}` : '';
  }).join(','));
  try {
    await page.evaluate(() => document.querySelector('[data-action="bank-import"]').click());
    await page.waitForSelector('#csv-dialog[open] #csv-file', { state: 'attached', timeout: 3000 });
    await page.setInputFiles('#csv-file', { name: 'extrato.csv', mimeType: 'text/csv', buffer: Buffer.from(csvText) });
    await page.waitForSelector('#csv-dialog .inv-slot[data-inv="0"] .inv-suggest', { timeout: 3000 });
    // The rows' hints as wanted, within 3 s.
    const expect = async (want, what) => {
      const until = Date.now() + 3000;
      let got = await hints();
      while (got !== want && Date.now() < until) { await page.waitForTimeout(50); got = await hints(); }
      if (got !== want) throw new Error(`${what}: ${got}`);
    };
    await expect('suggest FT 26/284,,suggest FT 26/284', 'before');
    await page.click('#csv-dialog .inv-slot[data-inv="0"] button');
    await expect('linked FT 26/284,suggest FT 26/290,', 'after taking FT 26/284 in full');
    await page.click('#csv-dialog .inv-slot[data-inv="0"] button'); // Unlink
    await expect('suggest FT 26/284,,suggest FT 26/284', 'after unlinking');
  } finally {
    await mock.done();
  }
});

// ---- 0.4.2 integration (FLOWS) ----

// A11Y-21 + I30: right after a page change focus is on the page's heading. A click or tap on a
// row's × that does not focus it (Safari, touch) still puts focus on the register's table, not
// the heading, and does not scroll the page.
check('row-delete-after-page-change-focus', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await openBigAccount(page, 40);
  const open = async () => { // a page change: away from the account and back
    await page.evaluate(() => document.querySelector('[data-view="budget"]').click());
    await page.waitForFunction(() => !document.getElementById('view-budget').hidden, null, { timeout: 3000 });
    await page.evaluate((id) => document.querySelector(`[data-action="open-account"][data-id="${id}"]`).click(), mock.id);
    await page.waitForFunction(() => !document.getElementById('view-account').hidden, null, { timeout: 3000 });
    await page.waitForTimeout(150);
  };
  try {
    for (const pointerType of ['mouse', 'touch']) {
      await open();
      const ids = await registerDeleteIds(page);
      const at = await page.evaluate(() => document.activeElement.id);
      if (at !== 'view-title') throw new Error(`fixture: after opening the account focus is on #${at}, not the page's heading`);
      await page.evaluate((x) => document.querySelector(`#register-rows [data-action="delete-tx"][data-id="${x}"]`).scrollIntoView({ block: 'center' }), ids[5]);
      const before = await registerScroll(page);
      await page.evaluate(([x, type]) => { // a click that does not move focus to the ×
        document.querySelector(`#register-rows [data-action="delete-tx"][data-id="${x}"]`)
          .dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, detail: 1, pointerType: type }));
      }, [ids[5], pointerType]);
      await page.waitForFunction((x) => !document.querySelector(`#register-rows [data-action="delete-tx"][data-id="${x}"]`), ids[5], { timeout: 3000 });
      await page.waitForTimeout(100);
      const f = await page.evaluate(() => { const el = document.activeElement; return { tag: el.tagName, id: el.id, action: el.dataset.action || '', table: el.contains(document.getElementById('register-rows')) }; });
      if (f.tag !== 'TABLE' || !f.table) throw new Error(`a ${pointerType} delete of a row's × after a page change: focus is ${JSON.stringify(f)}, expected the register's table`);
      const after = await registerScroll(page);
      if (after !== before) throw new Error(`a ${pointerType} delete of a row's × after a page change scrolled the page (${before} -> ${after})`);
    }
  } finally {
    await mock.done();
  }
});

// PERF-12: a choice on the Company page (Profit by quarter, IVA by month) draws what it changes and
// leaves the document tables as they are (0.4.1 put every open document in again, twice on opening).
check('company-draws-once', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  await withCompany(page, ctx, {}, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    await page.evaluate(() => {
      window.__coWrites = { owed: 0, bills: 0 };
      for (const key of ['owed', 'bills']) {
        new MutationObserver((list) => { window.__coWrites[key] += list.length; })
          .observe(document.getElementById(`co-${key}-table`), { childList: true, subtree: true, characterData: true });
      }
    });
    const before = await page.evaluate(() => ({ profit: document.getElementById('co-profit-table').innerHTML, iva: document.getElementById('co-iva-period').textContent }));
    await page.click('#co-profit [data-action="co-profit-by"][data-by="quarter"]');
    await page.waitForFunction((html) => document.getElementById('co-profit-table').innerHTML !== html, before.profit, { timeout: 3000 })
      .catch(() => { throw new Error('Quarters did not draw the Profit table again'); });
    await page.click('[data-action="co-iva-period"][data-period="month"]');
    await page.waitForFunction((text) => document.getElementById('co-iva-period').textContent !== text, before.iva, { timeout: 3000 })
      .catch(() => { throw new Error('Month did not draw the IVA tile again'); });
    const writes = await page.evaluate(() => window.__coWrites);
    if (writes.owed || writes.bills) throw new Error(`the document tables were put in again for a choice that does not change them: ${JSON.stringify(writes)}`);
  });
});

// I4: a credit marked "Still carrying" that a later return used up stays listed, with "Clear mark";
// clearing it keeps the focus on that credit's line (now "Refunded" / "Still carrying").
check('company-iva-mark-used-up', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const docs = coDocs();
  const fc = docs.find((d) => d.kind === 'purchase_invoice');
  const ft = docs.find((d) => d.kind === 'sale_invoice');
  // Quarters counted back from this one: a 230.00 credit eight quarters ago, and a return three
  // quarters ago that owes 300.00 (past the credit's 12 months, inside the last year, and clear of
  // the fixture's documents from 100 days ago).
  const now = new Date();
  const q0 = Math.floor(now.getMonth() / 3) * 3;
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const quarter = (k) => ({ start: iso(new Date(now.getFullYear(), q0 - 3 * k, 1)), mid: iso(new Date(now.getFullYear(), q0 - 3 * k + 1, 15)), end: iso(new Date(now.getFullYear(), q0 - 3 * k + 3, 0)) });
  const paid = (base, id, kind, date, net, vat) => ({ ...base, id: `moloni:${id}`, kind, number: id, date, due_date: date, net, vat: [{ rate: 23, base: net, amount: vat }], total: net + vat, status: 'paid', paid_amount: net + vat });
  const qc = quarter(8);
  const qs = quarter(3);
  docs.push(paid(fc, 'FC 2025/070', 'purchase_invoice', qc.mid, 100000, 23000), paid(ft, 'FT 2026/070', 'sale_invoice', qs.mid, 130435, 30000));
  const key = `${qc.start}/${qc.end}`;
  const budget = coBudget();
  budget.company = { ivaCredits: { [key]: 'carrying' } };
  await withCompany(page, ctx, { docs, budget }, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const line = () => page.evaluate((k) => {
      const el = [...document.querySelectorAll('#co-iva-more .co-credit')].find((x) => x.dataset.key === k);
      return el ? { text: el.querySelector('.co-prev').textContent.replace(/\s+/g, ' ').trim(), buttons: [...el.querySelectorAll('button')].map((b) => b.textContent.trim()) } : null;
    }, key);
    const used = await line();
    const amt = await coMoney(page, 23000);
    if (!used || !used.text.startsWith(`${amt} credit from`) || !/marked as still carrying, used up in the return for Q\d \d{4}\./.test(used.text) || used.buttons.join() !== 'Clear mark') {
      throw new Error(`the used-up credit is not listed with its mark: ${JSON.stringify(used)}`);
    }
    await page.focus(`#co-iva-more .co-credit[data-key="${key}"] button`);
    await page.keyboard.press('Enter');
    await page.waitForFunction((k) => {
      const el = [...document.querySelectorAll('#co-iva-more .co-credit')].find((x) => x.dataset.key === k);
      return el && /was not used within 12 months/.test(el.textContent);
    }, key, { timeout: 3000 }).catch(async () => { throw new Error(`after Clear mark the line reads ${JSON.stringify(await line())}`); });
    const focus = await page.evaluate(() => ({ credit: document.activeElement.dataset.credit || '', label: document.activeElement.textContent.trim() }));
    if (focus.credit !== key || focus.label !== 'Refunded') throw new Error(`after Clear mark the focus is on ${JSON.stringify(focus)}, expected the line's "Refunded"`);
  });
});

check('company-iva-month-mark-by-quarter', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  // m1: a monthly filer marked a month "refunded"; the page shows quarters (the default), and the
  // quarter holding that month stops counting its credit. The line names the month's mark, and
  // Clear mark clears that one.
  const docs = coDocs();
  const fc = docs.find((d) => d.kind === 'purchase_invoice');
  const now = new Date();
  const q0 = Math.floor(now.getMonth() / 3) * 3;
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  // A 230.00 credit from the middle month of the quarter three quarters back (inside its 12 months,
  // and clear of the fixture's documents from 100 days ago).
  const at = (m, d) => iso(new Date(now.getFullYear(), q0 - 9 + m, d));
  docs.push({ ...fc, id: 'moloni:FC 2026/080', number: 'FC 2026/080', date: at(1, 15), due_date: at(1, 15), net: 100000, vat: [{ rate: 23, base: 100000, amount: 23000 }], total: 123000, status: 'paid', paid_amount: 123000 });
  const quarterKey = `${at(0, 1)}/${at(3, 0)}`;
  const monthKey = `${at(1, 1)}/${at(2, 0)}`;
  const budget = coBudget();
  budget.company = { ivaCredits: { [monthKey]: 'refunded' } };
  await withCompany(page, ctx, { docs, budget }, async () => {
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const line = () => page.evaluate((k) => {
      const el = [...document.querySelectorAll('#co-iva-more .co-credit')].find((x) => x.dataset.key === k);
      return el ? { text: el.querySelector('.co-prev').textContent.replace(/\s+/g, ' ').trim(), buttons: [...el.querySelectorAll('button')].map((b) => [b.textContent.trim(), b.dataset.key]) } : null;
    }, quarterKey);
    const tileIs = async (cents, when) => {
      const want = await coMoney(page, cents);
      await page.waitForFunction(([w]) => [...document.querySelectorAll('#co-kpis .co-kpi')].some((k) => /IVA/.test(k.textContent) && k.querySelector('.co-kpi-value').textContent.replace(/\s+/g, ' ').trim() === w), [want], { timeout: 3000 })
        .catch(async () => { throw new Error(`${when}: the IVA tile shows ${await coIvaTile(page)}, expected ${want}`); });
    };
    // The month's mark: the quarter's 230.00 no longer goes into this return (621.00).
    await tileIs(62100, 'with the month marked refunded');
    const month = await page.evaluate((d) => new Date(d).toLocaleString(undefined, { month: 'long', year: 'numeric' }), `${at(1, 1)}T12:00:00`);
    const marked = await line();
    if (!marked || !marked.text.startsWith(`${await coMoney(page, 23000)} credit from Q`) || !marked.text.includes(`: ${month} is marked as refunded, so it no longer goes into returns not filed yet.`)
      || JSON.stringify(marked.buttons) !== JSON.stringify([['Clear mark', monthKey]])) {
      throw new Error(`the quarter's credit does not show the month's mark: ${JSON.stringify(marked)}`);
    }
    // Clear mark clears the month's mark: the credit goes into this return again (621.00 - 230.00).
    await page.focus(`#co-iva-more .co-credit[data-key="${quarterKey}"] button`);
    await page.keyboard.press('Enter');
    await tileIs(39100, 'after Clear mark');
    const cleared = await line();
    if (!cleared || !/goes into this return\. It counts up to the return for/.test(cleared.text)) throw new Error(`after Clear mark the line reads ${JSON.stringify(cleared)}`);
    const focus = await page.evaluate(() => ({ credit: document.activeElement.dataset.credit || '', label: document.activeElement.textContent.trim() }));
    if (focus.credit !== quarterKey || focus.label !== 'Refunded') throw new Error(`after Clear mark the focus is on ${JSON.stringify(focus)}, expected the line's "Refunded"`);
  });
});

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-ui-'));
  const server = createApp({ dataDir, publicDir: ROOT, registration: 'open' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  fs.mkdirSync(SHOTS, { recursive: true });

  const reg = await fetch(`${base}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'demo@example.com', password: 'demo-password-1' }),
  });
  if (reg.status !== 201) throw new Error(`register failed: ${reg.status}`);
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  const [cname, cvalue] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  const put = await fetch(`${base}/api/budget`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(demoBudget({ month: new Date().toISOString().slice(0, 7) })), // the app opens on the current month
  });
  if (put.status !== 200) throw new Error(`PUT budget failed: ${put.status} ${await put.text()}`);

  const browser = await chromium.launch(chromiumPath ? { executablePath: chromiumPath } : {});
  let failures = 0;
  let passes = 0;
  const report = (ok, label, err) => {
    if (ok) { passes++; console.log(`ok   ${label}`); } else { failures++; console.log(`FAIL ${label}: ${err && err.message || err}`); }
  };

  try {
    for (const style of STYLES) {
      for (const theme of THEMES) {
        for (const width of WIDTHS) {
          const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: DSF });
          await context.addCookies([{ name: cname, value: cvalue, url: base }]);
          await context.addInitScript(([s, t]) => {
            try { localStorage.setItem('envelo.style', s); localStorage.setItem('envelo.theme', t); } catch { /* ignore */ }
          }, [style, theme]);
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await page.goto(base + '/');
          await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
          await page.waitForTimeout(500);

          for (const view of VIEWS) {
            const ctx = { style, theme, width, view };
            const tag = `${style}/${theme}/${width}/${view}`;
            await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
            const clicked = await page.evaluate((v) => {
              const els = [...document.querySelectorAll(`[data-view="${v}"]`)];
              const el = els.find((e) => e.offsetParent !== null) || els[0];
              if (el) el.click();
              return !!el;
            }, view);
            if (!clicked) throw new Error(`no [data-view="${view}"] element to open ${tag}`);
            const shown = await page.waitForFunction(
              (v) => { const el = document.getElementById(`view-${v}`); return !!el && !el.hidden; }, view, { timeout: 3000 },
            ).then(() => true, () => false);
            if (!shown) throw new Error(`view "${view}" did not become visible (${tag})`);
            await page.waitForTimeout(250);
            await page.screenshot({ path: path.join(SHOTS, `${style}-${theme}-${width}-${view}.png`) });
            for (const c of checks.filter((k) => !process.env.ONLY || process.env.ONLY.split(",").includes(k.name))) {
              try { await c.fn(page, ctx); report(true, `${c.name} ${tag}`); } catch (err) { report(false, `${c.name} ${tag}`, err); }
            }
          }
          report(errors.length === 0, `no-page-errors ${style}/${theme}/${width}`, new Error(errors.join(' | ')));
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(`\n${passes} ok, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

// 0.4.2 LOANS (VIS-19): the loan's rate is written with a decimal point like every other number ("4.2%", not "4,2%").
check('loan-rate-decimal-point', async (page, ctx) => {
  if (ctx.view !== 'loans' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const text = await page.$eval('#loan-list .loan-head .hint', (el) => el.textContent.trim());
  if (!/^4\.2% a year/.test(text)) throw new Error(`loan rate reads "${text}", expected "4.2% a year ..."`);
});

// ---- 0.4.2 final review fixes ----

// FINAL UI I1: on a wide screen the Settings title spans the page and the two columns of cards sit side by side under
// it, in both styles (Classic put the title in the first column's cell: the columns moved right and down).
check('settings-title-spans-grid', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const r = await page.evaluate(() => {
      const box = (el) => { const b = el.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }; };
      const view = document.getElementById('view-settings');
      return { title: box(view.querySelector(':scope > .settings-title')), cols: [...view.querySelectorAll(':scope > .settings-col')].map(box) };
    });
    if (r.cols.length !== 2) throw new Error(`fixture: ${r.cols.length} settings columns`);
    const [a, b] = r.cols;
    if (Math.abs(r.title.l - a.l) > 1 || Math.abs(r.title.r - b.r) > 1 || r.title.b > a.t) {
      throw new Error(`${ctx.style} 1280px: the title ${JSON.stringify(r.title)} does not span the columns ${JSON.stringify(r.cols)}`);
    }
    if (Math.abs(a.t - b.t) > 1 || a.r > b.l) throw new Error(`${ctx.style} 1280px: the columns are not side by side on one row: ${JSON.stringify(r.cols)}`);
  } finally {
    await page.setViewportSize({ width: ctx.width, height: 900 });
  }
});

// FINAL UI m1: a printed Budget shows the column headings over the printed columns, in both styles, on A4 (688px),
// US Letter (710px) and landscape (1100px), and above the first group, not over it.
check('print-env-head-aligned', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const bad = [];
  try {
    await page.emulateMedia({ media: 'print' });
    for (const w of [688, 710, 1100]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const r = await page.evaluate(() => {
        const head = document.querySelector('#envelope-rows .env-head');
        const row = document.querySelector('#envelope-rows .env-row');
        const gh = document.querySelector('#envelope-rows .gh');
        if (!head || !row || !gh) return null;
        const edges = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right)]; };
        const shown = head.getClientRects().length > 0;
        return { shown, head: shown ? [...head.children].slice(0, 4).map(edges) : [], cells: [...row.children].slice(0, 4).map(edges),
          headBottom: head.getBoundingClientRect().bottom, groupTop: gh.getBoundingClientRect().top };
      });
      if (!r) throw new Error('fixture: no envelope rows');
      if (!r.shown) { bad.push(`${w}px: the column headings are not printed`); continue; }
      // The Envelope heading starts where the names do; the three amounts end where their cells do.
      const off = r.head.map((h, i) => (i === 0 ? h[0] - r.cells[i][0] : h[1] - r.cells[i][1]));
      if (off.some((d) => Math.abs(d) > 3)) bad.push(`${w}px: headings ${JSON.stringify(r.head)} vs cells ${JSON.stringify(r.cells)} (off by ${off.join(', ')}px)`);
      if (r.headBottom > r.groupTop + 1) bad.push(`${w}px: the headings run ${Math.round(r.headBottom - r.groupTop)}px over the first group`);
    }
  } finally {
    await page.emulateMedia({ media: null });
    await page.setViewportSize({ width: ctx.width, height: 900 });
  }
  if (bad.length) throw new Error(`${ctx.style}: ${bad.join('; ')}`);
});

// FINAL UI m2 (A11Y-21): right after a page change focus is on the page's heading. A click or tap on Assign, Hide or
// Fund all that does not focus the button (Safari, touch) puts focus where 0.4.1 did (the button again, the list or the
// Ready to Assign card), not back on the heading. Saves are intercepted.
check('focus-after-page-change-pointer', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  const pageChange = async () => {
    await page.evaluate(() => document.querySelector('[data-view="accounts"]').click());
    await page.waitForFunction(() => !document.getElementById('view-accounts').hidden, null, { timeout: 3000 });
    await page.evaluate(() => document.querySelector('[data-view="budget"]').click());
    await page.waitForFunction(() => !document.getElementById('view-budget').hidden, null, { timeout: 3000 });
    await page.waitForTimeout(150);
    const at = await page.evaluate(() => document.activeElement.id);
    if (at !== 'view-title') throw new Error(`fixture: after a page change focus is on #${at}, not the page's heading`);
  };
  const tap = (sel, type) => page.evaluate(([s, t]) => document.querySelector(s)
    .dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, detail: 1, pointerType: t })), [sel, type]);
  const focus = () => page.evaluate(() => {
    const a = document.activeElement;
    return { id: a.id, action: a.dataset.action || '', list: !!a.closest('#envelope-rows'), rta: !!a.closest('#kpis .kpi.rta') };
  });
  const bad = [];
  try {
    const fund = await page.evaluate(() => [...document.querySelectorAll('#envelope-rows [data-action="fund"]')].filter((b) => b.getClientRects().length).map((b) => b.dataset.id)[0]);
    const group = await page.evaluate(() => [...document.querySelectorAll('#envelope-rows [data-action="hide-group"]')].map((b) => b.dataset.group)[0]);
    if (!fund || !group) throw new Error(`fixture: Assign ${fund}, Hide ${group}`);
    await pageChange();
    await tap(`#envelope-rows [data-action="fund"][data-id="${fund}"]`, 'mouse');
    await page.waitForTimeout(150);
    let f = await focus();
    if (!f.list) bad.push(`a click on Assign: focus on ${JSON.stringify(f)}, expected the list`);
    await pageChange();
    await tap(`#envelope-rows [data-action="hide-group"][data-group="${group}"]`, 'touch');
    await page.waitForTimeout(150);
    f = await focus();
    if (!f.list) bad.push(`a tap on Hide: focus on ${JSON.stringify(f)}, expected the list`);
    if (await page.locator('#kpis [data-action="fund-all"]').count()) {
      await pageChange();
      await tap('#kpis [data-action="fund-all"]', 'mouse');
      await page.waitForTimeout(150);
      f = await focus();
      if (!f.rta) bad.push(`a click on Fund all: focus on ${JSON.stringify(f)}, expected the Ready to Assign card`);
    }
  } finally {
    await savedToMock(page);
    await mock.done();
  }
  if (bad.length) throw new Error(`after a page change, ${bad.join('; ')}`);
});

// FINAL UI m3: Company has one sidebar hint (envelo.nav.company.<email>, like Shared's): Company shows at first paint
// after a reload, before the server answers, and the hint goes on sign-out. Signing out and in are mocked.
check('company-nav-one-key', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  const me = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user);
  await withCompany(page, ctx, {}, async (st) => {
    const keys = () => page.evaluate(() => Object.keys(localStorage).filter((k) => /^envelo\.(nav\.company|crmOn)/.test(k)).sort().join());
    await coOpen(page, 'company');
    await coState(page, 'ready');
    const on = await keys();
    if (on !== `envelo.nav.company.${me.email}`) throw new Error(`with the CRM connected the Company keys are ${on || 'none'}`);
    const isCrm = (u) => u.pathname === '/api/crm';
    const hold = () => {}; // GET /api/crm never answers
    await page.route(isCrm, hold);
    try {
      await st.reload();
      const shown = await page.evaluate(() => [...document.querySelectorAll('.nav-company')].some((e) => !e.hidden && e.getClientRects().length));
      if (!shown) throw new Error('after a reload Company is not in the sidebar until the server answers');
    } finally {
      await page.unroute(isCrm, hold);
    }
    await st.reload();
    const auth = [
      [(u) => u.pathname === '/api/logout', (route) => coJson(route, { ok: true })],
      [(u) => u.pathname === '/api/login', (route) => coJson(route, { user: me })],
    ];
    for (const [m, h] of auth) await page.route(m, h);
    try {
      await page.evaluate(() => document.querySelector('[data-action="logout"]').click());
      await page.waitForSelector('#auth:not([hidden])', { timeout: 4000 });
      const off = await keys();
      if (off) throw new Error(`after signing out the Company keys are still ${off}`);
      await page.fill('#auth-form input[name="email"]', me.email);
      await page.fill('#auth-password', 'fictional-password-1');
      await page.click('#auth-submit');
      await page.waitForSelector('#app:not([hidden])', { timeout: 5000 });
    } finally {
      for (const [m, h] of auth) await page.unroute(m, h);
    }
  });
});

// FINAL UI m4: a proxy's HTML error page (a 502) for GET /api/crm or /api/finance reads "The server did not answer." on
// the Company page, not the JSON parser's text.
check('company-proxy-error-plain', async (page, ctx) => {
  if (ctx.view !== 'settings' || ctx.style !== 'studio' || ctx.theme !== 'light' || ctx.width !== 1440) return;
  await withCompany(page, ctx, {}, async (st) => {
    const html = (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<html><body><h1>502 Bad Gateway</h1></body></html>' });
    const parser = /Unexpected token|JSON|<html|DOCTYPE/i;
    const isCrm = (u) => u.pathname === '/api/crm';
    await page.route(isCrm, html);
    try {
      await st.reload();
      await coOpen(page, 'company');
      await coState(page, 'offline');
      const msg = await coText(page, '#co-message');
      if (!/could not reach its server/.test(msg) || !/The server did not answer\./.test(msg) || parser.test(msg)) throw new Error(`/api/crm answers a 502 page: "${msg}"`);
    } finally {
      await page.unroute(isCrm, html);
    }
    const isFinance = (u) => u.pathname === '/api/finance';
    await page.route(isFinance, html);
    try {
      await st.reload();
      await coOpen(page, 'company');
      await coState(page, 'error');
      const alert = await coText(page, '#co-alert');
      if (!/The documents could not be loaded: The server did not answer\./.test(alert) || parser.test(alert)) throw new Error(`/api/finance answers a 502 page: "${alert}"`);
    } finally {
      await page.unroute(isFinance, html);
    }
  });
});

// FINAL M4: the Add-transaction form builds its invoice matcher once per documents and budget version, not on every
// typing pause; a change to the budget (a transaction linked to the invoice) builds it again, and that invoice is no
// longer suggested. Saves are intercepted.
check('tx-invoice-matcher-once', async (page, ctx) => {
  if (!MATCH_ONCE(ctx)) return;
  const mock = await mockCompany(page);
  try {
    await page.evaluate(() => {
      window.__builds = 0;
      for (const name of ['invoiceMatcher', 'matchInvoice']) {
        const real = Finance[name];
        Finance[name] = function counted(...args) { window.__builds++; return real.apply(this, args); };
      }
    });
    const builds = () => page.evaluate(() => window.__builds);
    await openTxIncome(page, '1230.00');
    await page.waitForSelector('#tx-invoice .inv-suggest button', { timeout: 3000 });
    for (const amount of ['55.00', '1230', '1230.00']) {
      await page.fill('#tx-form input[name="amount"]', amount);
      await page.waitForTimeout(250);
    }
    await page.fill('#tx-form input[name="payee"]', 'Cliente');
    await page.waitForTimeout(250);
    const hint = await page.textContent('#tx-invoice');
    if (!/Looks like FT 26\/284 from Cliente Exemplo Lda/.test(hint.replace(/\s+/g, ' '))) throw new Error(`suggestion text: "${hint}"`);
    const typed = await builds();
    if (typed !== 1) throw new Error(`typing in the form built the invoice matcher ${typed} times, expected once`);
    await page.click('#tx-invoice .inv-suggest button');
    await page.click('#tx-submit');
    await waitSaved(mock, (b) => b.transactions.some((t) => t.docId === 'moloni:FT 26/284'));
    await openTxIncome(page, '1230.00');
    await page.waitForTimeout(400);
    if (await page.locator('#tx-invoice .inv-suggest').count()) throw new Error(`an invoice already linked is suggested again: "${await page.textContent('#tx-invoice')}"`);
    if (await builds() !== 2) throw new Error(`after linking a transaction the matcher was built ${await builds() - 1} more times, expected once`);
  } finally {
    await mock.done();
  }
});

main().catch((err) => { console.error(err); process.exit(1); });
