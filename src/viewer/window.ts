import { LoadedTPackArchive } from '../core/tpackLoader';
import { SeriesManifest } from '../types/manifest';

/** Fenêtre exprimée dans l'unité des pixels stockés (0-255, ou Int16 d'origine). */
export interface Wl {
  c: number;
  w: number;
}

/** Correspondance linéaire valeur stockée -> valeur physique, si elle est connue. */
export interface Domain {
  hd: boolean;
  slope: number;
  intercept: number;
  known: boolean;
  unit: 'HU' | 'signal' | null;
  base: Wl;
}

export const BASE8: Wl = { c: 127.5, w: 255 };

/** Fenêtre d'origine d'une série d'images 8 bits : champ explicite (1.1) ou libellé « WL 400 / WW 1800 ». */
function sourceWindow(s: SeriesManifest, key: string): Wl | null {
  const win = s.availableWindows.find((w) => w.key === key) ?? s.availableWindows[0];
  if (win.windowCenter !== undefined && win.windowWidth) return { c: win.windowCenter, w: win.windowWidth };
  const m = /WL\s*(-?[\d.]+)\s*\/\s*WW\s*([\d.]+)/i.exec(win.label);
  return m && +m[2] > 0 ? { c: +m[1], w: +m[2] } : null;
}

export function domainOf(archive: LoadedTPackArchive, s: SeriesManifest, key: string): Domain {
  const src = sourceWindow(s, key);
  if (s.hd && archive.frames.hasHd(s.id)) {
    const { slope, intercept, unit } = s.hd;
    const base = src ? { c: (src.c - intercept) / slope, w: src.w / slope } : { c: 1000, w: 2000 };
    return { hd: true, slope, intercept, known: true, unit, base };
  }
  if (!src) return { hd: false, slope: 1, intercept: 0, known: false, unit: null, base: BASE8 };
  return {
    hd: false,
    slope: src.w / 255,
    intercept: src.c - src.w / 2,
    known: true,
    unit: s.modality === 'CT' ? 'HU' : 'signal',
    base: BASE8,
  };
}

export const toPhysical = (d: Domain, wl: Wl): Wl => ({ c: wl.c * d.slope + d.intercept, w: wl.w * d.slope });
export const toStored = (d: Domain, wl: Wl): Wl => ({ c: (wl.c - d.intercept) / d.slope, w: wl.w / d.slope });

export interface Preset {
  label: string;
  windowKey: string;
  /** null : fenêtre d'origine de la série. */
  wl: Wl | null;
  custom?: boolean;
  /** Le fichier ne contient pas les densités nécessaires. */
  missing?: boolean;
}

const STORE = 'tpack_presets_v1';
type Saved = Record<string, Wl>;
const readSaved = (): Saved => {
  try {
    return JSON.parse(localStorage.getItem(STORE) || '{}') as Saved;
  } catch {
    return {};
  }
};
const slotKey = (s: SeriesManifest, slot: number) => `${s.modality}:${slot}`;

/** TDM : mémorisé en UH. Autres : en proportion de la fenêtre d'origine, seule façon valable d'un examen à l'autre. */
export function savePreset(archive: LoadedTPackArchive, s: SeriesManifest, key: string, slot: number, wl: Wl | null) {
  const all = readSaved();
  if (!wl) delete all[slotKey(s, slot)];
  else {
    const d = domainOf(archive, s, key);
    all[slotKey(s, slot)] =
      s.modality === 'CT' && d.known
        ? toPhysical(d, wl)
        : { c: (wl.c - d.base.c) / d.base.w, w: wl.w / d.base.w };
  }
  try {
    localStorage.setItem(STORE, JSON.stringify(all));
  } catch {
    // Stockage indisponible.
  }
}

const CT = {
  bone: { label: 'Os', wl: { c: 400, w: 1800 } },
  soft: { label: 'Parties molles', wl: { c: 50, w: 350 } },
  lung: { label: 'Poumon', wl: { c: -600, w: 1500 } },
  brain: { label: 'Crâne', wl: { c: 40, w: 80 } },
};

/** Images 8 bits : nombre de niveaux de gris disponibles dans cette fenêtre, 0 si elle sort du fichier. */
function levels(d: Domain, wl: Wl): number {
  if (d.hd) return Infinity;
  return d.known && covers(d, wl) ? wl.w / d.slope : 0;
}

/** Préréglages des touches 1 à 4. Scanner : os, parties molles, poumon, crâne. */
export function presetsOf(archive: LoadedTPackArchive, s: SeriesManifest, currentKey: string): Preset[] {
  const has = (k: string) => s.availableWindows.some((w) => w.key === k);
  const first = s.availableWindows[0].key;
  let out: Preset[];
  if (s.modality === 'CT') {
    const pick = (k: keyof typeof CT): Preset => {
      const def = CT[k];
      if (has(k) && !domainOf(archive, s, k).hd) return { label: def.label, windowKey: k, wl: null };
      // Parmi les fenêtres enregistrées, celle qui rend cette plage avec le plus de nuances.
      const best = s.availableWindows
        .map((w) => ({ key: w.key, d: domainOf(archive, s, w.key) }))
        .map((x) => ({ ...x, n: levels(x.d, def.wl) }))
        .reduce((a, b) => (b.n > a.n ? b : a));
      if (best.n >= 40) return { label: def.label, windowKey: best.key, wl: toStored(best.d, def.wl) };
      if (k === 'bone') return { label: 'Standard', windowKey: first, wl: null };
      if (k === 'soft') return { label: 'Contrasté', windowKey: first, wl: relative(domainOf(archive, s, first), 0, 0.6) };
      return { label: def.label, windowKey: first, wl: null, missing: true };
    };
    out = [pick('bone'), pick('soft'), pick('lung'), pick('brain')];
  } else {
    const d = domainOf(archive, s, first);
    out = [
      { label: 'Standard', windowKey: first, wl: null },
      { label: 'Contrasté', windowKey: first, wl: relative(d, 0, 0.6) },
      { label: 'Clair', windowKey: first, wl: relative(d, -0.15, 0.7) },
    ];
  }
  const saved = readSaved();
  return out.map((p, i) => {
    const mine = saved[slotKey(s, i + 1)];
    if (!mine) return p;
    const key = s.modality === 'CT' ? (has(currentKey) ? currentKey : first) : first;
    const d = domainOf(archive, s, key);
    const wl = s.modality === 'CT' && d.known ? toStored(d, mine) : relative(d, mine.c, mine.w);
    return { label: 'Personnel', windowKey: key, wl, custom: true };
  });
}

function covers(d: Domain, wl: Wl): boolean {
  if (d.hd) return true;
  const lo = Math.max(d.intercept, wl.c - wl.w / 2);
  const hi = Math.min(d.intercept + 255 * d.slope, wl.c + wl.w / 2);
  return (hi - lo) / wl.w > 0.9;
}

const relative = (d: Domain, dc: number, kw: number): Wl => ({ c: d.base.c + dc * d.base.w, w: d.base.w * kw });
