// Regenerates the README screenshots in docs/screenshots/ (or $OUT) from the made-up demo data.
// Usage: npm run shots     (needs Playwright and Chromium, like scripts/ui-check.js)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { createApp } = require('../server/server.js');
const { demoBudget } = require('./demo-budget.js');
const { demoFinanceDocs } = require('./demo-finance.js');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.OUT || path.join(ROOT, 'docs', 'screenshots');

const settle = async (page, ms = 500) => {
  await page.evaluate(() => document.fonts && document.fonts.ready);
  // Scroll everything back to the top and hide the demo sign-in email, so the pictures show no account detail.
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    document.querySelectorAll('*').forEach((el) => { if (el.scrollTop && !el.closest('dialog')) el.scrollTop = 0; });
    document.querySelectorAll('#app *').forEach((el) => { if (!el.children.length && el.textContent.trim() === 'demo@example.com') el.style.visibility = 'hidden'; });
  });
  await page.waitForTimeout(ms);
};
const closeDialogs = (page) => page.evaluate(() => {
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
});
const openView = async (page, view) => {
  await closeDialogs(page);
  await page.evaluate((v) => {
    const els = [...document.querySelectorAll(`[data-view="${v}"]`)];
    (els.find((e) => e.offsetParent !== null) || els[0]).click();
  }, view);
  await page.waitForFunction((v) => { const el = document.getElementById(`view-${v}`); return !!el && !el.hidden; }, view, { timeout: 5000 });
  await page.mouse.move(0, 0);
};
const selectEnvelope = async (page, name) => {
  await page.locator('#envelope-rows button.env-link[data-action="select-envelope"]', { hasText: new RegExp(`^${name}$`) }).first().click();
  await page.waitForSelector('#inspector #inspector-detail:not([hidden])', { timeout: 5000 });
  await page.mouse.move(0, 0);
};
const openTxDialog = async (page, { payee, amount, envelope } = {}) => {
  await page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-action="new-tx"]')];
    (els.find((e) => e.offsetParent !== null) || els[0]).click();
  });
  await page.waitForSelector('#tx-dialog[open]', { timeout: 5000 });
  await page.waitForTimeout(600); // let the open animation finish
  if (payee) await page.fill('#tx-form [name="payee"]', payee);
  if (envelope) await page.selectOption('#tx-form [name="envelopeId"]', { label: envelope });
  if (amount) await page.fill('#tx-form [name="amount"]', amount);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.mouse.move(0, 0);
};

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'envelo-shots-'));
  const server = createApp({ dataDir, publicDir: ROOT, registration: 'open' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  fs.mkdirSync(OUT, { recursive: true });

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
    body: JSON.stringify(demoBudget({ month: new Date().toISOString().slice(0, 7) })),
  });
  if (put.status !== 200) throw new Error(`PUT budget failed: ${put.status}`);

  const browser = await chromium.launch();
  // One fresh page per shot: style, theme, size, and what to do before the picture.
  const shot = async (file, { style = 'studio', theme = 'light', width = 1440, height = 900, company = false }, prepare) => {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    await context.addCookies([{ name: cname, value: cvalue, url: base }]);
    await context.addInitScript(([s, t]) => {
      try { localStorage.setItem('envelo.style', s); localStorage.setItem('envelo.theme', t); } catch { /* ignore */ }
    }, [style, theme]);
    const page = await context.newPage();
    if (company) {
      // Make the CRM look connected and feed it the fictional documents from scripts/demo-finance.js.
      const docs = demoFinanceDocs();
      await page.route('**/api/crm*', (r) => r.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ configured: true, url: 'http://crm.example.test', lastSyncAt: new Date().toISOString(), lastError: null, skipped: 0, lastWarning: null, documentCount: docs.length }) }));
      await page.route('**/api/finance', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ documents: docs }) }));
    }
    await page.goto(base + '/');
    await page.addStyleTag({ content: '.toast, .update-bar { display: none !important; }' }); // no passing toasts in the frame
    await page.waitForSelector('[data-view="budget"]', { state: 'attached' });
    await settle(page, 700);
    try {
      await prepare(page);
      await settle(page);
      await page.screenshot({ path: path.join(OUT, file) });
      console.log(`wrote ${file}`);
    } finally { await context.close(); }
  };

  try {
    await shot('budget.png', {}, (p) => selectEnvelope(p, 'Groceries'));
    await shot('budget-dark.png', { theme: 'dark' }, (p) => selectEnvelope(p, 'Groceries'));
    await shot('transaction.png', {}, (p) => openTxDialog(p, { payee: 'Pingo Doce', amount: '42.50', envelope: 'Everyday · Groceries' }));
    await shot('reports.png', {}, (p) => openView(p, 'reports'));
    await shot('recap.png', {}, async (p) => {
      await openView(p, 'reports');
      await p.evaluate(() => document.querySelector('#view-reports [data-action="open-recap"]').click());
      await p.waitForFunction(() => !document.getElementById('view-recap').hidden);
      await p.mouse.move(0, 0);
    });
    await shot('goals.png', {}, (p) => openView(p, 'goals'));
    await shot('loans.png', {}, async (p) => {
      await openView(p, 'loans');
      const extra = p.locator('[data-loan-extra]').first();
      if (await extra.count()) { await extra.fill('100'); await p.waitForTimeout(800); await extra.blur(); }
      await p.mouse.move(0, 0);
    });
    await shot('phone-budget.png', { width: 390, height: 844 }, (p) => p.mouse.move(0, 0));
    await shot('phone-transaction-dark.png', { theme: 'dark', width: 390, height: 844 }, (p) => openTxDialog(p, { payee: 'Pingo Doce', amount: '42.50', envelope: 'Everyday · Groceries' }));
    await shot('company.png', { company: true, height: 1900 }, async (p) => {
      await openView(p, 'company');
      await p.waitForFunction(() => document.getElementById('view-company').dataset.state === 'ready', null, { timeout: 5000 });
    });
    await shot('classic.png', { style: 'classic' }, (p) => selectEnvelope(p, 'Groceries'));
  } finally {
    await browser.close();
    await new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
