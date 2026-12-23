// Compte rendu assisté : fait tourner le Claude Code déjà installé et connecté sur cet ordinateur.
// L'application ne voit jamais l'identifiant du compte. Aucun outil n'est donné à l'IA : elle lit des images et répond.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const EXE = process.platform === 'win32' ? 'claude.exe' : 'claude';
function findClaude() {
  if (process.env.TPACK_CLAUDE) return process.env.TPACK_CLAUDE;
  const dirs = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH || '').split(path.delimiter)];
  return dirs.filter(Boolean).map((d) => path.join(d, EXE)).find((f) => fs.existsSync(f)) || null;
}

/** Parties du fichier de trames utiles à ce type d'examen. Les sections commencent par « ######## NOM ». */
function framesFor(text, modality) {
  const parts = text.split(/^(?=#{8,} )/m);
  const name = (p) => p.slice(0, p.indexOf('\n')).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  const want = { MR: /IRM/, CT: /SCANNER|TDM/, US: /ECHO/ }[modality] || /RADIO(?!LOGIE)/;
  const kept = parts.filter((p) => /^#{8,} /.test(p) && (want.test(name(p)) || /COMPLEMENTAIRE/.test(name(p))));
  return (kept.length ? kept.join('\n') : text).slice(0, 120_000);
}

/** Version de la règle d'envoi : pixels redessinés, aucune donnée du fichier, images confirmées. Une interface plus ancienne ne la connaît pas : elle est refusée. */
const RULE = 2;
const PERSONAL = /\^|\d{7,}|\b\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b/;

class Assistant {
  constructor(store) {
    this.settings = path.join(store, 'compte-rendu.json');
    this.cwd = path.join(store, 'compte-rendu');
    this.child = null;
    this.waiting = null;
  }
  folder() {
    try {
      const { folder } = JSON.parse(fs.readFileSync(this.settings, 'utf8'));
      return fs.statSync(folder).isDirectory() ? folder : null;
    } catch {
      return null;
    }
  }
  setFolder(folder) {
    fs.writeFileSync(this.settings, JSON.stringify({ folder }));
  }
  /** Consignes de style et trames, lues sur cet ordinateur à chaque examen. */
  style(modality) {
    const dir = this.folder();
    if (!dir) return '';
    const read = (test) => {
      const f = fs.readdirSync(dir).filter((x) => /\.(md|txt)$/i.test(x)).find((x) => test.test(x));
      return f ? fs.readFileSync(path.join(dir, f), 'utf8') : '';
    };
    const rules = read(/^(PROJET_CLAUDE|CONSIGNES|STYLE)\.(md|txt)$/i).slice(0, 40_000);
    const frames = read(/(CR.?TYPES|TRAMES)/i);
    return [rules && `\n\n===== CONSIGNES DE STYLE DU RADIOLOGUE =====\n${rules}`, frames && `\n\n===== TRAMES DU RADIOLOGUE =====\n${framesFor(frames, modality)}`].filter(Boolean).join('');
  }
  status() {
    return { available: Boolean(findClaude()), style: Boolean(this.folder()), rule: RULE };
  }
  start({ system, modality, proof } = {}) {
    this.stop();
    // Second verrou, indépendant du panneau : sans cet engagement, Claude n'est même pas lancé.
    if (proof?.ok !== true || proof.rule !== RULE || !['CT', 'MR'].includes(modality)) return;
    fs.mkdirSync(this.cwd, { recursive: true });
    const env = { ...process.env };
    for (const k of ['ELECTRON_RUN_AS_NODE', 'CLAUDECODE']) delete env[k];
    const args = [
      '-p', '--model', 'opus', '--effort', 'high', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--safe-mode',
      // Rien n'est gardé sur le disque : ni images, ni conversation.
      '--no-session-persistence',
      '--system-prompt', String(system).slice(0, 40_000) + this.style(modality),
    ];
    const child = spawn(findClaude(), args, { cwd: this.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    let buffer = '';
    let trouble = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buffer += d;
      for (let i; (i = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(i + 1)) {
        let m;
        try {
          m = JSON.parse(buffer.slice(0, i));
        } catch {
          continue;
        }
        if (m.type === 'result' && this.child === child) this.finish(m.is_error ? { error: explain(String(m.result || m.subtype)) } : { text: String(m.result) });
      }
    });
    child.stderr.on('data', (d) => (trouble = (trouble + d).slice(-600)));
    child.stdin.on('error', () => {});
    const end = () => {
      if (this.child !== child) return;
      this.child = null;
      this.finish({ error: explain(trouble) });
    };
    child.on('error', end);
    child.on('close', end);
  }
  finish(reply) {
    const w = this.waiting;
    this.waiting = null;
    if (!w) return;
    clearTimeout(w.timer);
    w.resolve(reply);
  }
  ask({ text, images, confirmed } = {}) {
    if (images?.length && confirmed !== true) return Promise.resolve({ error: 'Images non confirmées : rien n’a été envoyé.' });
    if (PERSONAL.test(String(text))) return Promise.resolve({ error: 'Texte refusé : date complète, numéro long ou nom. Rien n’a été envoyé.' });
    if (!this.child) return Promise.resolve({ error: 'Conversation interrompue. Relancez la lecture.' });
    if (this.waiting) return Promise.resolve({ error: 'Une réponse est déjà en cours.' });
    const content = (images || []).slice(0, 60).map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: String(data) } }));
    content.push({ type: 'text', text: String(text) });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.finish({ error: 'Pas de réponse après 10 minutes.' });
        this.stop();
      }, 600_000);
      this.waiting = { resolve, timer };
      this.child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
    });
  }
  stop() {
    const child = this.child;
    this.child = null;
    this.finish({ error: 'Arrêté' });
    child?.kill();
  }
}

function explain(t) {
  if (/authenticat|oauth|log ?in|401/i.test(t)) return 'Claude n’est pas connecté sur cet ordinateur. Ouvrez Claude Code et connectez-vous.';
  if (/limit|quota|429|overloaded|529/i.test(t)) return 'Limite d’utilisation de Claude atteinte. Réessayez plus tard.';
  return 'Claude n’a pas pu répondre. Vérifiez la connexion internet puis réessayez.';
}

module.exports = { Assistant, framesFor, RULE };
