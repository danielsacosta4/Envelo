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
