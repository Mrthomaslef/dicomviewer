const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const newer = (a, b) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

/**
 * Interface affichée : celle livrée avec l'application, ou une plus récente téléchargée et signée.
 * La signature est vérifiée à chaque démarrage, et une interface qui ne démarre pas est abandonnée.
 */
class Interface {
  constructor({ packaged, store, publicKey, shell, url, fetch }) {
    Object.assign(this, { packaged, store, shell, url, fetch });
    this.key = crypto.createPublicKey({ key: Buffer.from(publicKey.trim(), 'base64'), format: 'der', type: 'spki' });
    this.packagedBuild = JSON.parse(fs.readFileSync(path.join(packaged, 'build.json'), 'utf8')).build;
    this.build = this.packagedBuild;
    this.files = null;
    this.next = null;
    try {
      const saved = this.verify(fs.readFileSync(this.file('json'), 'utf8'), fs.readFileSync(this.file('bin')));
      if (saved.build > this.packagedBuild && !newer(saved.minShell, shell)) this.use(saved);
    } catch {
      // Aucune mise à jour enregistrée, ou fichier abîmé : interface d'origine.
    }
  }

  file(ext) {
    return path.join(this.store, `interface.${ext}`);
  }

  info(text) {
    const { payload, signature } = JSON.parse(text);
    if (!crypto.verify(null, Buffer.from(payload), this.key, Buffer.from(signature, 'base64'))) throw new Error('Signature invalide');
    return JSON.parse(payload);
  }

  verify(text, bundle) {
    const info = this.info(text);
    if (crypto.createHash('sha256').update(bundle).digest('hex') !== info.sha256) throw new Error('Fichier incomplet');
    const files = new Map(Object.entries(JSON.parse(zlib.gunzipSync(bundle))).map(([k, v]) => [k, Buffer.from(v, 'base64')]));
    if (!files.has('index.html')) throw new Error('Interface incomplète');
    return { ...info, files };
  }

  use(x) {
    this.build = x.build;
    this.files = x.files;
  }

  read(rel) {
    if (this.files) return this.files.get(rel) ?? null;
    const full = path.join(this.packaged, rel);
    return full.startsWith(this.packaged + path.sep) && fs.existsSync(full) ? fs.readFileSync(full) : null;
  }

  /** null, { full: true } si l'application entière doit être remplacée, ou { full: false } si la mise à jour est prête. */
  async check() {
    const get = async (name) => {
      const r = await this.fetch(`${this.url}/${name}?t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    };
    const text = (await get('update.json')).toString('utf8');
    const info = this.info(text);
    this.latest = info;
    if (info.build <= this.build) return info.shell && newer(info.shell, this.shell) ? { full: true, build: info.build } : null;
    if (newer(info.minShell, this.shell)) return { full: true, build: info.build };
    if (this.next?.build !== info.build) {
      const bundle = await get('interface.bin');
      this.next = { ...this.verify(text, bundle), text, bundle };
    }
    return { full: false, build: info.build };
  }

  apply() {
    if (!this.next) return false;
    fs.writeFileSync(this.file('bin'), this.next.bundle);
    fs.writeFileSync(this.file('json'), this.next.text);
    this.use(this.next);
    this.next = null;
    return true;
  }

  /** Retour à l'interface livrée avec l'application. */
  discard() {
    for (const e of ['json', 'bin']) fs.rmSync(this.file(e), { force: true });
    this.files = null;
    this.build = this.packagedBuild;
  }
}
/** Télécharge l'installeur dans `target` et vérifie son empreinte, elle-même signée avec la mise à jour. */
async function download(fetch, url, sha256, target, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const total = Number(r.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(target);
  let got = 0;
  for await (const chunk of r.body) {
    hash.update(chunk);
    got += chunk.length;
    if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok));
    if (total) onProgress(Math.min(0.99, got / total));
  }
  await new Promise((ok, no) => out.end((e) => (e ? no(e) : ok())));
  if (hash.digest('hex') !== sha256) {
    fs.rmSync(target, { force: true });
    throw new Error('Fichier incomplet');
  }
}

module.exports = { Interface, download };
