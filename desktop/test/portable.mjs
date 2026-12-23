// La version portable se décompresse puis lance l'application : on s'y connecte une fois démarrée.
import { chromium } from 'playwright-core';
const until = Date.now() + 120000;
let browser;
while (!browser && Date.now() < until) {
  browser = await chromium.connectOverCDP('http://127.0.0.1:9333').catch(() => null);
  if (!browser) await new Promise((r) => setTimeout(r, 1000));
}
if (!browser) throw new Error('Version portable non démarrée');
const page = browser.contexts()[0].pages()[0] ?? (await browser.contexts()[0].waitForEvent('page'));
await page.waitForSelector('.vp > canvas[data-ready="1"]', { timeout: 60000 });
console.log(' ok  version portable : examen ouvert');
await browser.close();
process.exit(0);
