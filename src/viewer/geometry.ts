import { SeriesManifest } from '../types/manifest';

export type Vec3 = [number, number, number];
export type Plane = 'ax' | 'cor' | 'sag';

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => mul(a, 1 / (len(a) || 1));
/** Rotation de v autour de l'axe unitaire k (Rodrigues). */
export function rotate(v: Vec3, k: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return add(add(mul(v, c), cross(k, v), s), k, dot(k, v) * (1 - c));
}

/** Repères standard (LPS) : u = droite de l'écran, v = bas de l'écran. */
export const PLANE_AXES: Record<Plane, { u: Vec3; v: Vec3 }> = {
  ax: { u: [1, 0, 0], v: [0, 1, 0] },
  cor: { u: [1, 0, 0], v: [0, 0, -1] },
  sag: { u: [0, 1, 0], v: [0, 0, -1] },
};
export const PLANE_LABEL: Record<Plane, string> = { ax: 'Axial', cor: 'Coronal', sag: 'Sagittal' };

export type Calibration =
  | { kind: 'patient' | 'detector' | 'manual'; sx: number; sy: number }
  | { kind: 'none'; reason: string };

/**
 * Décide si des millimètres peuvent être affichés.
 * Des .tpack réels contiennent un espacement faux (genou de plus d'un mètre) ou la valeur par défaut 1×1 :
 * dans ces cas la mesure en mm est refusée.
 */
export function calibrate(s: SeriesManifest, packHasBadMr: boolean): Calibration {
  const p = s.pixelSpacing;
  if (!p || s.spacingSource === 'none' || !(p[0] > 0) || !(p[1] > 0)) {
    return { kind: 'none', reason: 'Échelle absente du fichier' };
  }
  const trusted = s.spacingSource !== undefined;
  const fovMax = Math.max(p[0] * s.height, p[1] * s.width);
  const fovMin = Math.min(p[0] * s.height, p[1] * s.width);
  if (!trusted && Math.abs(p[0] - 1) < 1e-6 && Math.abs(p[1] - 1) < 1e-6) {
    return { kind: 'none', reason: 'Échelle absente du fichier' };
  }
  // Champ physiquement impossible : refusé même si le DICOM l'annonçait.
  const bad =
    (s.modality === 'MR' && (fovMax > 500 || (packHasBadMr && !trusted))) ||
    (s.modality === 'CT' && fovMax > 800) ||
    (s.modality !== 'MR' && s.modality !== 'CT' && fovMin > 500);
  if (bad) return { kind: 'none', reason: 'Échelle du fichier incohérente' };
  const projection = s.modality !== 'MR' && s.modality !== 'CT' && s.modality !== 'US';
  const kind = s.spacingSource === 'ImagerPixelSpacing' || (projection && !trusted) ? 'detector' : 'patient';
  return { kind, sx: p[1], sy: p[0] };
}

export function packHasImplausibleMr(series: SeriesManifest[]): boolean {
  return series.some(
    (s) =>
      s.modality === 'MR' &&
      s.pixelSpacing !== undefined &&
      s.spacingSource === undefined &&
      Math.max(s.pixelSpacing[0] * s.height, s.pixelSpacing[1] * s.width) > 500
  );
}

/** Plan d'acquisition : calculé si l'orientation est connue, sinon lu dans le nom de la série. */
export function planeOf(s: SeriesManifest): Plane | null {
  if (s.orientation) {
    const o = s.orientation;
    const n = cross([o[0], o[1], o[2]], [o[3], o[4], o[5]]).map(Math.abs);
    return n[2] >= n[0] && n[2] >= n[1] ? 'ax' : n[1] >= n[0] ? 'cor' : 'sag';
  }
  const d = s.description.toLowerCase();
  if (/(^|[^a-z])e?sag/.test(d)) return 'sag';
  if (/(^|[^a-z])e?cor/.test(d)) return 'cor';
  if (/(^|[^a-z])e?(ax|tra|transv)/.test(d)) return 'ax';
  return null;
}

/** Géométrie d'une série : origine et axes permettant de placer chaque pixel dans l'espace. */
export interface SeriesGeometry {
  /** true : repère patient réel (nouveaux .tpack). false : repère reconstitué, côté non garanti. */
  oriented: boolean;
  /** Deux séries de même clé partagent le même espace. */
  space: string;
  plane: Plane | null;
  u: Vec3;
  v: Vec3;
  /** Centre du premier pixel de chaque coupe. */
  positions: Vec3[];
  /** Empilement utilisable en volume : coupes triées, sans doublon, avec leur position en mm le long de l'axe. */
  stack?: { index: number[]; t: number[]; base: Vec3 };
  /** Vecteur d'une coupe à la suivante dans ce volume. */
  step?: Vec3;
  /** Il manque des coupes : ces zones resteront noires. */
  holes?: boolean;
  sx: number;
  sy: number;
  /** Pourquoi le volume est impossible. */
  noVolume?: string;
}

const MIN_SLICES = 5;

/**
 * Trie les coupes le long de l'axe et mesure leur écart habituel. Accepte les doublons, un ordre quelconque
 * et des coupes manquantes ; refuse seulement ce qui ne forme pas un bloc (coupes en éventail ou décalées).
 */
function stackOf(p: Vec3[], normal: Vec3): Pick<SeriesGeometry, 'stack' | 'step' | 'holes'> | string {
  const along = p.map((q, i) => ({ i, t: dot(sub(q, p[0]), normal) })).sort((a, b) => a.t - b.t || a.i - b.i);
  const kept = along.filter((x, k) => k === 0 || x.t - along[k - 1].t > 0.05);
  if (kept.length < MIN_SLICES) return 'Trop peu de coupes';
  const base = p[kept[0].i];
  const span = sub(p[kept[kept.length - 1].i], base);
  const axis = unit(span);
  if (dot(axis, normal) < 0.5) return 'Coupes en éventail';
  const t = kept.map((x) => dot(sub(p[x.i], base), axis));
  if (kept.some((x, k) => len(sub(p[x.i], add(base, axis, t[k]))) > 1.5)) return 'Coupes en éventail';
  const gaps = t.slice(1).map((x, k) => x - t[k]);
  const gap = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
  return { stack: { index: kept.map((x) => x.i), t, base }, step: mul(axis, gap), holes: gaps.some((g) => g > MAX_BRIDGE * gap) };
}
/** Au-delà de cet écart (en coupes habituelles), on n'invente pas d'image entre deux coupes. */
export const MAX_BRIDGE = 1.9;

export function geometryOf(s: SeriesManifest, cal: Calibration): SeriesGeometry | { noVolume: string } {
  if (cal.kind !== 'patient') {
    return { noVolume: cal.kind === 'none' ? cal.reason : 'Radiographie : pas de volume' };
  }
  const o = s.orientation;
  const plane = planeOf(s);
  let u: Vec3;
  let v: Vec3;
  let positions: Vec3[];
  const real = Boolean(o && s.slices.every((x) => x.position));
  if (real && o) {
    u = unit([o[0], o[1], o[2]]);
    v = unit([o[3], o[4], o[5]]);
    positions = s.slices.map((x) => x.position as Vec3);
  } else {
    ({ u, v } = PLANE_AXES[plane ?? 'ax']);
    const n = cross(u, v);
    const cx = ((s.width - 1) / 2) * cal.sx;
    const cy = ((s.height - 1) / 2) * cal.sy;
    const z0 = s.slices[0].zPosition;
    const zc = (s.slices[s.slices.length - 1].zPosition - z0) / 2;
    positions = s.slices.map((x) =>
      add(add(mul(u, -cx), v, -cy), n, x.zPosition - z0 - zc)
    );
  }
  const geo: SeriesGeometry = {
    oriented: real,
    space: real && s.frameOfReference !== undefined ? `for:${s.frameOfReference}` : `serie:${s.id}`,
    plane,
    u,
    v,
    positions,
    sx: cal.sx,
    sy: cal.sy,
  };
  if (s.sliceCount < MIN_SLICES) geo.noVolume = 'Trop peu de coupes';
  else if (s.modality !== 'CT' && s.modality !== 'MR') geo.noVolume = 'Radiographie : pas de volume';
  else {
    const found = stackOf(positions, unit(cross(u, v)));
    if (typeof found === 'string') geo.noVolume = found;
    else Object.assign(geo, found);
  }
  return geo;
}

/** Lettre anatomique (LPS) de la direction dominante, avec une seconde lettre en oblique. */
export function directionLabel(d: Vec3): string {
  const names: [string, string][] = [
    ['L', 'R'],
    ['P', 'A'],
    ['S', 'I'],
  ];
  return d
    .map((x, i) => ({ a: Math.abs(x), c: x > 0 ? names[i][0] : names[i][1] }))
    .filter((x) => x.a > 0.35)
    .sort((a, b) => b.a - a.a)
    .slice(0, 2)
    .map((x) => x.c)
    .join('');
}
