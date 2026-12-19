// WCAG 2.1 AA audit (axe-core), 2G load test and offline reload for the live frontend.
// usage: node audit.cjs <baseUrl> <outDir>
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');
const AXE = fs.readFileSync(path.join(__dirname, 'node_modules/axe-core/axe.min.js'), 'utf8');
const base = process.argv[2] || 'https://wakago.netlify.app';
const out = process.argv[3] || '.';
const PAGES = ['/', '/map', '/ward/04-15-13', '/unit/04-15-13-001', '/buddy', '/reporter', '/staff', '/guide', '/listen'];

(async () => {
  const browser = await chromium.launch();
  const report = { base, date: new Date().toISOString(), axe: [], network: [], offline: null };

  // 1. axe on each page, phone viewport
  const ctx = await browser.newContext({ ...devices['Pixel 5'], bypassCSP: true }); // axe is injected as an inline script
  for (const p of PAGES) {
    const page = await ctx.newPage();
    await page.goto(base + p, { waitUntil: 'networkidle', timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(1500);
    await page.addScriptTag({ content: AXE });
    const r = await page.evaluate(async () => {
      const res = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
      return { violations: res.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, sample: v.nodes[0]?.target?.join(' ') })), passes: res.passes.length };
    });
    report.axe.push({ page: p, ...r });
    console.log(`axe ${p}: ${r.violations.length} violation types, ${r.passes} rules passed`, r.violations.map((v) => `${v.id}(${v.impact},${v.nodes})`).join(' '));
    await page.close();
  }
  await ctx.close();

  // 2. load over emulated networks (fresh context = cold cache)
  const PROFILES = {
    '2G (250 kbps, 300 ms RTT)': { latency: 300, downloadThroughput: (250 * 1024) / 8, uploadThroughput: (50 * 1024) / 8 },
    '3G (750 kbps, 100 ms RTT)': { latency: 100, downloadThroughput: (750 * 1024) / 8, uploadThroughput: (250 * 1024) / 8 },
  };
  for (const [name, cond] of Object.entries(PROFILES)) {
    for (const p of ['/', '/buddy']) {
      const c = await browser.newContext({ ...devices['Pixel 5'] });
      const page = await c.newPage();
      const cdp = await c.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, ...cond });
      let bytes = 0;
      cdp.on('Network.loadingFinished', (e) => (bytes += e.encodedDataLength));
      const t0 = Date.now();
      await page.goto(base + p, { waitUntil: 'commit', timeout: 180000 });
      await page.locator('h1').first().waitFor({ timeout: 180000 });
      const paint = Date.now() - t0; // time until the page heading is on screen
      await page.waitForLoadState('load', { timeout: 180000 });
      const loadMs = Date.now() - t0;
      await page.waitForLoadState('networkidle', { timeout: 180000 }).catch(() => {});
      report.network.push({ profile: name, page: p, headingVisibleMs: paint, loadMs, transferredKB: Math.round(bytes / 1024) });
      console.log(`${name} ${p}: heading visible ${paint} ms, load ${loadMs} ms, ${Math.round(bytes / 1024)} KB`);
      await c.close();
    }
  }

  // 3. offline: load once, go offline, reload (service worker / PWA)
  {
    const c = await browser.newContext({ ...devices['Pixel 5'] });
    const page = await c.newPage();
    await page.goto(base + '/buddy', { waitUntil: 'networkidle', timeout: 90000 });
    await page.waitForTimeout(3000);
    await page.reload({ waitUntil: 'networkidle' });
    await c.setOffline(true);
    let ok = false, text = '';
    try {
      await page.reload({ waitUntil: 'load', timeout: 30000 });
      text = (await page.locator('body').innerText()).slice(0, 120).replace(/\s+/g, ' ');
      ok = text.length > 20;
    } catch (e) { text = String(e.message).slice(0, 120); }
    report.offline = { page: '/buddy', rendersOffline: ok, sample: text };
    console.log('offline reload:', ok, text);
    await c.close();
  }

  // 4. screenshots for the README
  const shots = await browser.newContext({ ...devices['Pixel 5'] });
  for (const [name, p] of [['home', '/'], ['gap-map', '/map'], ['ward', '/ward/04-15-13'], ['unit', '/unit/04-15-13-001'], ['buddy', '/buddy'], ['reporter', '/reporter']]) {
    const page = await shots.newPage();
    await page.goto(base + p, { waitUntil: 'networkidle', timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(2500);
    await page.screenshot({ path: path.join(out, `${name}.png`) });
    await page.close();
  }
  fs.writeFileSync(path.join(out, 'audit.json'), JSON.stringify(report, null, 2));
  await browser.close();
})();
