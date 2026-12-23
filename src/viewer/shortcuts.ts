/**
 * Raccourcis clavier.
 * - Lettres : comparées au caractère imprimé sur la touche (AZERTY et QWERTY).
 * - Chiffres : comparés à la touche physique (event.code), donc sans Maj en AZERTY, pavé numérique compris.
 */
export type ActionId =
  | 'preset1' | 'preset2' | 'preset3' | 'preset4' | 'planeAx' | 'planeSag' | 'planeCor' | 'mprSwivel' | 'mpr3' | 'mip'
  | 'pointer' | 'window' | 'zoom' | 'pan'
  | 'line' | 'angle' | 'ellipse' | 'arrow' | 'text' | 'calibrate' | 'undo' | 'redo' | 'delete' | 'graphics'
  | 'next' | 'prev' | 'next10' | 'prev10' | 'first' | 'last' | 'cine' | 'keySlice'
  | 'nextSeries' | 'prevSeries' | 'nextView' | 'maximize' | 'fullscreen'
  | 'layout11' | 'layout12' | 'layout13' | 'layout22' | 'layout23' | 'link' | 'unlink' | 'refLines'
  | 'reset' | 'fit' | 'oneToOne' | 'invert' | 'flipH' | 'flipV' | 'rotR' | 'rotL' | 'slabUp' | 'slabDown'
  | 'overlay' | 'strip' | 'teaching' | 'report' | 'annotations' | 'help';

interface ActionDef {
  id: ActionId;
  label: string;
  group: string;
  keys: string[];
  /** Raccourci par défaut documenté dans le guide Vue PACS. */
  vue?: string;
}

export const ACTIONS: ActionDef[] = [
  { id: 'preset1', group: 'Fenêtrage', label: 'Os (scanner) ou standard', keys: ['1'] },
  { id: 'preset2', group: 'Fenêtrage', label: 'Parties molles ou contrasté', keys: ['2'] },
  { id: 'preset3', group: 'Fenêtrage', label: 'Poumon (scanner)', keys: ['3'] },
  { id: 'preset4', group: 'Fenêtrage', label: 'Crâne (scanner)', keys: ['4'] },
  { id: 'window', group: 'Fenêtrage', label: 'Outil fenêtrage', keys: ['W'] },
  { id: 'invert', group: 'Fenêtrage', label: 'Inverser', keys: ['N', 'Alt+I'], vue: 'Alt+I' },

  { id: 'planeAx', group: 'MPR et MIP', label: 'Axial', keys: ['A'] },
  { id: 'planeSag', group: 'MPR et MIP', label: 'Sagittal', keys: ['S'] },
  { id: 'planeCor', group: 'MPR et MIP', label: 'Coronal', keys: ['C'] },
  { id: 'mprSwivel', group: 'MPR et MIP', label: 'MPR oblique', keys: ['M'] },
  { id: 'mpr3', group: 'MPR et MIP', label: 'MPR 3 plans', keys: ['Shift+M'] },
  { id: 'mip', group: 'MPR et MIP', label: 'MIP', keys: ['I'] },
  { id: 'slabUp', group: 'MPR et MIP', label: 'Épaisseur +', keys: ['+'] },
  { id: 'slabDown', group: 'MPR et MIP', label: 'Épaisseur −', keys: ['-'] },

  { id: 'line', group: 'Mesures', label: 'Distance', keys: ['D', 'Alt+L'], vue: 'Alt+L' },
  { id: 'angle', group: 'Mesures', label: 'Angle', keys: ['Y'] },
  { id: 'ellipse', group: 'Mesures', label: 'Zone (ROI)', keys: ['E', 'Ctrl+Alt+O'], vue: 'Ctrl+Alt+O' },
  { id: 'arrow', group: 'Mesures', label: 'Flèche', keys: ['F'] },
  { id: 'text', group: 'Mesures', label: 'Texte', keys: ['T', 'Alt+T'], vue: 'Alt+T' },
  { id: 'calibrate', group: 'Mesures', label: 'Étalonner', keys: ['Shift+D'] },
  { id: 'delete', group: 'Mesures', label: 'Supprimer', keys: ['Delete', 'Backspace'] },
  { id: 'undo', group: 'Mesures', label: 'Annuler', keys: ['Ctrl+Z'] },
  { id: 'redo', group: 'Mesures', label: 'Rétablir', keys: ['Ctrl+Shift+Z', 'Ctrl+Y'] },
  { id: 'graphics', group: 'Mesures', label: 'Masquer les tracés', keys: ['G', 'Alt+G'], vue: 'Alt+G' },

  { id: 'link', group: 'Comparaison', label: 'Lier / délier', keys: ['L', 'Ctrl+L'], vue: 'Ctrl+L' },
  { id: 'unlink', group: 'Comparaison', label: 'Tout délier', keys: ['Ctrl+U'], vue: 'Ctrl+U' },
  { id: 'refLines', group: 'Comparaison', label: 'Lignes de repère', keys: ['Shift+L', 'Alt+R'], vue: 'Alt+R' },
  { id: 'layout11', group: 'Comparaison', label: '1 image', keys: ['Alt+1'] },
  { id: 'layout12', group: 'Comparaison', label: '2 images', keys: ['Alt+2'] },
  { id: 'layout13', group: 'Comparaison', label: '3 images', keys: ['Alt+3'] },
  { id: 'layout22', group: 'Comparaison', label: '4 images', keys: ['Alt+4'] },
  { id: 'layout23', group: 'Comparaison', label: '6 images', keys: ['Alt+6'] },
  { id: 'nextView', group: 'Comparaison', label: 'Fenêtre suivante', keys: ['X'] },
  { id: 'maximize', group: 'Comparaison', label: 'Agrandir la fenêtre', keys: ['Enter', 'Ctrl+E'], vue: 'Ctrl+E' },

  { id: 'next', group: 'Défilement', label: 'Coupe suivante', keys: ['ArrowDown'] },
  { id: 'prev', group: 'Défilement', label: 'Coupe précédente', keys: ['ArrowUp'] },
  { id: 'next10', group: 'Défilement', label: '+10 coupes', keys: ['PageDown'] },
  { id: 'prev10', group: 'Défilement', label: '−10 coupes', keys: ['PageUp'] },
  { id: 'first', group: 'Défilement', label: 'Première coupe', keys: ['Home'] },
  { id: 'last', group: 'Défilement', label: 'Dernière coupe', keys: ['End'] },
  { id: 'nextSeries', group: 'Défilement', label: 'Série suivante', keys: ['Tab', 'ArrowRight'] },
  { id: 'prevSeries', group: 'Défilement', label: 'Série précédente', keys: ['Shift+Tab', 'ArrowLeft'] },
  { id: 'cine', group: 'Défilement', label: 'Ciné', keys: ['Shift+C', 'Ctrl+ArrowUp'], vue: 'Ctrl+ArrowUp' },
  { id: 'keySlice', group: 'Défilement', label: 'Coupe clé', keys: ['K'] },

  { id: 'pointer', group: 'Image', label: 'Pointeur', keys: ['V', 'Ctrl+I'], vue: 'Ctrl+I' },
  { id: 'zoom', group: 'Image', label: 'Zoom', keys: ['Z'] },
  { id: 'pan', group: 'Image', label: 'Déplacer', keys: ['P'] },
  { id: 'reset', group: 'Image', label: 'Réinitialiser', keys: ['R'] },
  { id: 'fit', group: 'Image', label: 'Ajuster', keys: ['0'] },
  { id: 'oneToOne', group: 'Image', label: 'Pixels 1:1', keys: ['Shift+Z'] },
  { id: 'flipH', group: 'Image', label: 'Miroir droite-gauche', keys: ['H'] },
  { id: 'flipV', group: 'Image', label: 'Miroir vertical', keys: ['Shift+H'] },
  { id: 'rotR', group: 'Image', label: 'Rotation à droite', keys: ['Shift+ArrowRight'] },
  { id: 'rotL', group: 'Image', label: 'Rotation à gauche', keys: ['Shift+ArrowLeft'] },

  { id: 'strip', group: 'Affichage', label: 'Bandeau des séries', keys: ['B'] },
  { id: 'overlay', group: 'Affichage', label: 'Infos sur l’image', keys: ['O'] },
  { id: 'report', group: 'Affichage', label: 'Pré-compte rendu', keys: ['Shift+R'] },
  { id: 'teaching', group: 'Affichage', label: 'Cas et réponse', keys: ['Q'] },
  { id: 'annotations', group: 'Affichage', label: 'Annotations du cas', keys: ['Shift+A'] },
  { id: 'fullscreen', group: 'Affichage', label: 'Plein écran', keys: ['Shift+Enter'] },
  { id: 'help', group: 'Affichage', label: 'Raccourcis', keys: ['?'] },
];

export type Bindings = Record<ActionId, string[]>;
const STORE = 'tpack_shortcuts_v1';
/** Réglages d'origine de la première version, remplacés depuis. */
const FORMER: Partial<Record<ActionId, string>> = { angle: 'A', strip: 'S', cine: 'C,Ctrl+ArrowUp', nextView: 'Tab', nextSeries: 'ArrowRight', prevSeries: 'ArrowLeft' };

export const defaultBindings = (): Bindings =>
  Object.fromEntries(ACTIONS.map((a) => [a.id, [...a.keys]])) as Bindings;

export function loadBindings(): Bindings {
  const out = defaultBindings();
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || '{}') as Partial<Bindings>;
    for (const a of ACTIONS) {
      const mine = saved[a.id];
      // Une touche jamais personnalisée suit le nouveau réglage d'origine.
      if (Array.isArray(mine) && mine.join() !== FORMER[a.id]) out[a.id] = mine;
    }
    // Touches réattribuées depuis l'enregistrement des réglages : une touche ne sert qu'une fois.
    for (const id of ['planeAx', 'planeSag', 'planeCor', 'nextSeries', 'prevSeries'] as ActionId[]) {
      if (saved[id] && saved[id]!.join() !== FORMER[id]) continue;
      for (const a of ACTIONS) if (a.id !== id) out[a.id] = out[a.id].filter((c) => !out[id].includes(c));
    }
  } catch {
    // Réglages illisibles : on garde les valeurs par défaut.
  }
  return out;
}

export function saveBindings(b: Bindings | null) {
  try {
    if (b) localStorage.setItem(STORE, JSON.stringify(b));
    else localStorage.removeItem(STORE);
  } catch {
    // Stockage indisponible (navigation privée) : réglages valables pour la session.
  }
}

/** Attribue une touche. Un raccourci n'existe qu'une fois : il est retiré de l'ancienne action. */
export function assign(b: Bindings, id: ActionId, combo: string): { next: Bindings; taken?: ActionId } {
  const next = Object.fromEntries(Object.entries(b).map(([k, v]) => [k, [...v]])) as Bindings;
  let taken: ActionId | undefined;
  for (const k of Object.keys(next) as ActionId[]) {
    if (k !== id && next[k].includes(combo)) {
      taken = k;
      next[k] = next[k].filter((c) => c !== combo);
    }
  }
  next[id] = [combo, ...next[id].slice(1).filter((c) => c !== combo)];
  return { next, taken };
}

// Alt modifie le caractère produit (Alt+L donne « ¬ » sur Mac) : on retient la lettre de chaque touche physique.
const letterOfCode: Record<string, string> = {};

/** Traduit un événement clavier en combinaison normalisée, ex. "Ctrl+Shift+Z". Null pour une touche seule de modification. */
export function comboOf(e: KeyboardEvent): string | null {
  if (['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead'].includes(e.key) && !e.altKey) return null;
  if (['Shift', 'Control', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return null;
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
  let key: string;
  let shift = e.shiftKey;
  if (digit) {
    key = digit[1];
    shift = false; // En AZERTY, Maj+1 et 1 sont la même intention.
  } else if (/^[a-z]$/i.test(e.key) && !e.altKey) {
    key = e.key.toUpperCase();
    letterOfCode[e.code] = key;
  } else if (e.altKey && /^Key[A-Z]$/.test(e.code)) {
    key = letterOfCode[e.code] ?? e.code.slice(3);
  } else if (e.key.length === 1 && e.key !== ' ') {
    key = e.key === '=' && e.code !== 'NumpadEqual' ? '+' : e.key;
    shift = false; // Le caractère tient déjà compte de Maj.
  } else {
    key = e.key === ' ' ? 'Space' : e.key;
  }
  const mods = [
    e.ctrlKey || e.metaKey ? 'Ctrl' : '',
    e.altKey ? 'Alt' : '',
    shift ? 'Shift' : '',
  ].filter(Boolean);
  return [...mods, key].join('+');
}

const PRETTY: Record<string, string> = {
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: 'Entrée', Delete: 'Suppr',
  Backspace: '⌫', PageUp: 'Page ↑', PageDown: 'Page ↓', Home: 'Début', End: 'Fin', Shift: 'Maj', Space: 'Espace', '-': '−',
};
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function prettyCombo(c: string): string {
  if (c === '+') return '+';
  return c
    .split('+')
    .map((p) => (p === 'Alt' && isMac ? '⌥' : PRETTY[p] ?? p))
    .join(' ');
}
