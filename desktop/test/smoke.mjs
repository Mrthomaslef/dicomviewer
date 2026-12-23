// Lance l'application fabriquée, ouvre le fantôme mathématique (aucune donnée patient) et contrôle l'essentiel.
import { _electron } from 'playwright-core';
import path from 'node:path';
const exe = process.argv[2];
delete process.env.ELECTRON_RUN_AS_NODE; // présent dans certains terminaux intégrés
const file = path.resolve(import.meta.dirname, 'fantome.tpack');
const t0 = Date.now();
const app = await _electron.launch({ executablePath: exe, args: exe ? [file] : [path.resolve(import.meta.dirname, '..'), file] });
const errors = [];
const p = await app.firstWindow();
p.on('pageerror', (e) => errors.push(e.message));
p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const check = (name, ok, info = '') => {
  console.log(ok ? ' ok ' : 'FAIL', name, info);
  if (!ok) process.exitCode = 1;
};
await p.waitForSelector('.vp > canvas[data-ready="1"]', { timeout: 60000 });
check('fichier ouvert par double-clic', true, `${Date.now() - t0} ms`);
const text = (s) => p.locator(s).first().innerText();
for (let i = 0; i < 74; i++) await p.keyboard.press('ArrowDown');
check('défilement', (await text('.vp-tr b')).startsWith('75'));
const b = await p.locator('.vp').boundingBox();
const f = Math.min(b.width, b.height) / 160;
const at = (x, y) => [b.x + b.width / 2 + x * f, b.y + b.height / 2 + y * f];
await p.keyboard.press('d');
await p.mouse.move(...at(-25, 40));
await p.mouse.down();
await p.mouse.move(...at(25, 40), { steps: 4 });
await p.mouse.up();
check('distance de 50 mm', /^(50,[0-2]|49,[89]) mm/.test(await p.locator('.sr li').first().innerText()));
await p.keyboard.press('v');
await p.keyboard.press('2');
check('préréglage 2', /C 50\s+L 350/.test(await text('.vp-bl')));
await p.keyboard.press('Alt+Digit2');
check('Alt+2 : deux images', (await p.locator('.vp').count()) === 2);
await p.keyboard.press('Alt+Digit1');
await p.keyboard.press('Shift+M');
await p.waitForFunction(() => document.querySelectorAll('.vp').length === 3, null, { timeout: 60000 });
check('MPR 3 plans', true);
// Fluidité : images par seconde pendant une rotation continue des trois plans
await p.keyboard.press('m');
const fps = await p.evaluate(async () => {
  const c = document.querySelector('.vp > canvas');
  const r = c.getBoundingClientRect();
  const ev = (t, x, y) => c.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: y }));
  Element.prototype.setPointerCapture = () => {};
  const x = r.left + r.width * 0.2, y = r.top + r.height * 0.2;
  ev('pointerdown', x, y);
  const t = performance.now();
  for (let i = 1; i <= 60; i++) {
    ev('pointermove', x + i * 2, y + i);
    await new Promise(requestAnimationFrame);
  }
  const ms = (performance.now() - t) / 60;
  ev('pointerup', x + 120, y + 60);
  return Math.round(1000 / ms);
});
check('rotation MPR', fps >= (process.env.CI ? 4 : 30), `${fps} images/s`);
check('aucune erreur', errors.length === 0, errors.join(' | '));
if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
await app.close();
