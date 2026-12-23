// Remplacement complet de l'application installée : bouton, téléchargement vérifié, relance. Usage : <exécutable> <installeur>
import { _electron } from 'playwright-core';
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

delete process.env.ELECTRON_RUN_AS_NODE;
const [exe, installer] = process.argv.slice(2);
const bytes = fs.readFileSync(installer);
const sha = crypto.createHash('sha256').update(bytes).digest('hex');
const key = crypto.createPrivateKey({ key: Buffer.from(process.env.TPACK_UPDATE_KEY.trim(), 'base64'), format: 'der', type: 'pkcs8' });
let hashServed = '0'.repeat(64);
const server = http.createServer((q, a) => {
  if (q.url.startsWith('/update.json')) {
    const payload = JSON.stringify({ build: 1, minShell: '2.1.0', sha256: '', shell: '99.0.0', installers: { [path.basename(installer)]: hashServed } });
    return a.end(JSON.stringify({ payload, signature: crypto.sign(null, Buffer.from(payload), key).toString('base64') }));
  }
  a.setHeader('content-length', bytes.length);
  a.end(bytes);
});
await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}`;
const env = { ...process.env, TPACK_UPDATE_URL: url, TPACK_DOWNLOAD_URL: `${url}/` };
const check = (name, ok) => {
  console.log(ok ? ' ok ' : 'FAIL', name);
  if (!ok) process.exitCode = 1;
};
const app = await _electron.launch({ executablePath: exe, env });
const p = await app.firstWindow();
const button = p.getByRole('button', { name: 'Mettre à jour' });
await button.waitFor({ timeout: 30000 });
await button.click();
await p.getByText('Échec').waitFor({ timeout: 120000 });
check('installeur falsifié refusé', true);
hashServed = sha;
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('window.tpackDesktop.checkUpdate().then(() => null)'));
const before = fs.statSync(exe).ino + ':' + fs.statSync(exe).ctimeMs;
const closed = new Promise((r) => app.process().once('exit', r));
await p.locator('button', { hasText: /Échec|Mettre à jour/ }).click();
await closed;
check('application fermée pour la mise à jour', true);
const running = () => {
  const out = process.platform === 'win32' ? execSync('tasklist /FI "IMAGENAME eq TPack PACS.exe"').toString() : execSync('ps axo args').toString();
  return process.platform === 'win32' ? out.includes('TPack PACS.exe') : out.split('\n').some((l) => l.startsWith(exe));
};
let ok = false;
for (let i = 0; i < 120 && !ok; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  ok = fs.existsSync(exe) && fs.statSync(exe).ino + ':' + fs.statSync(exe).ctimeMs !== before && running();
}
check('nouvelle application en place et relancée', ok);
execSync(process.platform === 'win32' ? 'taskkill /F /IM "TPack PACS.exe"' : `pkill -f "${exe}"`);
server.close();
server.closeAllConnections();
process.exit();
