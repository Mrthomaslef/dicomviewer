// Mise à jour de bout en bout avec une clé et un serveur de test : proposée, appliquée, conservée, refusée si falsifiée.
import { _electron } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

delete process.env.ELECTRON_RUN_AS_NODE;
const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tpack-'));
const appDir = path.join(tmp, 'app');
for (const f of ['main.cjs', 'preload.cjs', 'updater.cjs', 'ai.cjs', 'package.json', 'web']) fs.cpSync(path.join(root, f), path.join(appDir, f), { recursive: true });
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(path.join(appDir, 'update-key.pub'), publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
const base = JSON.parse(fs.readFileSync(path.join(root, 'web/build.json'))).build;

let served = {};
const offer = ({ build, minShell = version, title, broken = false, forged = false }) => {
  const files = {};
  for (const f of fs.readdirSync(path.join(root, 'web'), { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const full = path.join(f.parentPath, f.name);
    let b = fs.readFileSync(full);
    if (f.name === 'index.html') b = Buffer.from(broken ? '<title>Cassée</title>' : b.toString().replace(/<title>.*<\/title>/, `<title>${title}</title>`));
    files[path.relative(path.join(root, 'web'), full).split(path.sep).join('/')] = b.toString('base64');
  }
  const bundle = zlib.gzipSync(JSON.stringify(files));
  const payload = JSON.stringify({ build, minShell, sha256: crypto.createHash('sha256').update(bundle).digest('hex') });
  const key = forged ? crypto.generateKeyPairSync('ed25519').privateKey : privateKey;
  served = { '/update.json': JSON.stringify({ payload, signature: crypto.sign(null, Buffer.from(payload), key).toString('base64') }), '/interface.bin': bundle };
};
const server = http.createServer((q, a) => {
  const b = served[new URL(q.url, 'http://x').pathname];
  a.writeHead(b ? 200 : 404);
  a.end(b);
});
await new Promise((r) => server.listen(0, r));
const { port } = server.address();
const start = (args = []) =>
  _electron.launch({ args: [appDir, `--user-data-dir=${path.join(tmp, 'data')}`, ...args], env: { ...process.env, TPACK_UPDATE_URL: `http://localhost:${port}` } });
const check = (name, ok, info = '') => {
  console.log(ok ? ' ok ' : 'FAIL', name, info);
  if (!ok) process.exitCode = 1;
};
const button = (p) => p.getByRole('button', { name: 'Mettre à jour' });
const seen = (loc, ms) => loc.waitFor({ timeout: ms }).then(() => true, () => false);

offer({ build: base + 1, title: 'V+1', forged: true });
let app = await start();
let p = await app.firstWindow();
check('signature falsifiée ignorée', !(await seen(button(p), 7000)));
await app.close();

offer({ build: base + 1, title: 'V+1' });
app = await start([path.join(import.meta.dirname, 'fantome.tpack')]);
p = await app.firstWindow();
await p.waitForSelector('.vp > canvas[data-ready="1"]', { timeout: 60000 });
check('mise à jour proposée', await seen(button(p), 15000));
if (process.env.SHOT_UPDATE) await p.screenshot({ path: process.env.SHOT_UPDATE });
await button(p).click();
await p.waitForFunction(() => document.title === 'V+1', null, { timeout: 20000 });
check('nouvelle interface chargée', true);
await p.waitForSelector('.vp > canvas[data-ready="1"]', { timeout: 60000 });
check('examen rouvert après la mise à jour', true);
await app.close();

server.close();
server.closeAllConnections();
app = await start();
p = await app.firstWindow();
await p.waitForLoadState();
check('conservée au redémarrage, hors connexion', (await p.title()) === 'V+1');
await app.close();

const again = http.createServer(server.listeners('request')[0]);
await new Promise((r) => again.listen(0, r));
const start2 = () => _electron.launch({ args: [appDir, `--user-data-dir=${path.join(tmp, 'data')}`], env: { ...process.env, TPACK_UPDATE_URL: `http://localhost:${again.address().port}` } });
offer({ build: base + 2, broken: true });
app = await start2();
p = await app.firstWindow();
await button(p).click({ timeout: 15000 });
await p.waitForFunction(() => document.title === 'Cassée', null, { timeout: 20000 });
const back = await p.waitForFunction(() => document.title.startsWith('TPack'), null, { timeout: 25000 }).then(() => true, () => false);
check('interface défectueuse abandonnée automatiquement', back);
await app.close();
offer({ build: base + 3, minShell: '99.0.0', title: 'X' });
app = await start2();
p = await app.firstWindow();
check('version complète signalée si nécessaire', await seen(p.getByRole('button', { name: 'Mettre à jour' }), 15000));
await app.close();
again.close();
again.closeAllConnections();
fs.rmSync(tmp, { recursive: true, force: true });
