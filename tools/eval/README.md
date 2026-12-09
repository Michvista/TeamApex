# Accessibility and low-bandwidth audit

`a11y-audit.cjs` loads the web app in a phone-sized Chromium and:

1. runs axe-core's WCAG 2.0/2.1/2.2 A and AA rules on 7 pages;
2. measures time-to-heading and bytes transferred on emulated 2G (250 kbps, 300 ms RTT) and 3G, with a cold cache;
3. reloads `/buddy` offline to check the PWA works without a connection;
4. saves the screenshots used in the README.

```bash
cd tools/eval
npm init -y >/dev/null && npm i axe-core@4.10.2 playwright@1.49.1
npx playwright install chromium
node a11y-audit.cjs https://wakago.netlify.app ./out
```

Results for this release are in `docs/evaluation/accessibility_network_*.json`.
