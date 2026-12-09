// Browser checks over the demo budget: every style x theme x width x view.
// Add a check with one call: check('name', async (page, ctx) => { ... }),
// where ctx is { style, theme, width, view }. Throw (or assert) to fail.
// Screenshots go to $SHOTS (default /tmp/envelo-shots) at scale $DSF (default 1).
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

check('rta-classic-yellow', async (page, ctx) => {
  if (ctx.view !== 'budget' || ctx.style !== 'classic') return;
  const r = await page.evaluate(() => {
    const p = document.createElement('i'); p.style.color = 'var(--yellow)'; document.body.appendChild(p);
    const y = getComputedStyle(p).color; p.remove();
    return { bg: getComputedStyle(document.querySelector('#kpis .kpi.rta')).backgroundColor, y };
  });
  if (r.bg !== r.y) throw new Error(`Classic RTA background ${r.bg}, expected yellow ${r.y}`);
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
    const r = await page.evaluate(() => ['#sidebar', '.bottom-nav', '#page-head'].map((s) => { const el = document.querySelector(s); return [s, el ? getComputedStyle(el).display : 'missing']; }));
    for (const [s, d] of r) if (d !== 'none') throw new Error(`${s} is display:${d} in print`);
  } finally { await page.emulateMedia({ media: 'screen' }); }
});

// no-page-errors is handled per page (errors are collected as they happen).

// ---- runner ----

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
            for (const c of checks) {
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

main().catch((err) => { console.error(err); process.exit(1); });
