// Prépare la mise à jour légère publiée avec le site : tous les fichiers de l'interface, compressés et signés.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { build } from './build-number.mjs';

const dist = path.resolve(import.meta.dirname, '../dist');
const out = path.join(dist, 'desktop');
fs.rmSync(out, { recursive: true, force: true });
const files = {};
for (const f of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
  if (!f.isFile()) continue;
  const full = path.join(f.parentPath, f.name);
  files[path.relative(dist, full).split(path.sep).join('/')] = fs.readFileSync(full).toString('base64');
}
const bundle = zlib.gzipSync(JSON.stringify(files), { level: 9 });
const { minShell } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'package.json'), 'utf8'));
// Dernière application publiée et empreintes de ses installeurs, pour qu'elle puisse se remplacer elle-même.
const app = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'installers.json'), 'utf8'));
const info = { build: build(), minShell, shell: app.version, installers: app.files, sha256: crypto.createHash('sha256').update(bundle).digest('hex') };
const key = crypto.createPrivateKey({ key: Buffer.from(process.env.TPACK_UPDATE_KEY.trim(), 'base64'), format: 'der', type: 'pkcs8' });
const payload = JSON.stringify(info);
fs.mkdirSync(out);
fs.writeFileSync(path.join(out, 'interface.bin'), bundle);
fs.writeFileSync(path.join(out, 'update.json'), JSON.stringify({ payload, signature: crypto.sign(null, Buffer.from(payload), key).toString('base64') }));
console.log(payload, bundle.length, 'octets');
