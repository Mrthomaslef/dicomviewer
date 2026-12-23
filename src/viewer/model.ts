import { LoadedTPackArchive } from '../core/tpackLoader';
import { SeriesManifest } from '../types/manifest';
import {
  Calibration, Plane, SeriesGeometry, Vec3, add, calibrate, cross, dot, geometryOf, mul, packHasImplausibleMr, planeOf, sub, unit,
} from './geometry';
import { ImagePlane, SlabMode, Volume, planeThrough } from './volume';
import { Wl } from './window';

export type Tool =
  | 'pointer' | 'window' | 'zoom' | 'pan' | 'swivel'
  | 'line' | 'angle' | 'ellipse' | 'arrow' | 'text' | 'calibrate';
export const isDrawTool = (t: Tool) => ['line', 'angle', 'ellipse', 'arrow', 'text', 'calibrate'].includes(t);

export interface MprState {
  role: Plane | 'free';
  center: Vec3;
  u: Vec3;
  v: Vec3;
}

export interface View {
  seriesId: string;
  windowKey: string;
  slice: number;
  zoom: number;
  panX: number;
  panY: number;
  rot: number;
  flipH: boolean;
  flipV: boolean;
  invert: boolean;
  wl: Wl | null;
  slab: SlabMode;
  /** Épaisseur en mm (MPR) et en nombre de coupes (acquisition). */
  slabMm: number;
  slabN: number;
  mpr: MprState | null;
}

export interface Graphic {
  id: string;
  type: 'line' | 'angle' | 'ellipse' | 'arrow' | 'text';
  /** Coupe ou plan auquel appartient le tracé. */
  key: string;
  pts: [number, number][];
  text?: string;
}

export const newView = (s: SeriesManifest): View => ({
  seriesId: s.id,
  windowKey: s.availableWindows[0].key,
  slice: 0,
  zoom: 1,
  panX: 0,
  panY: 0,
  rot: 0,
  flipH: false,
  flipV: false,
  invert: false,
  wl: null,
  slab: 'none',
  slabMm: 10,
  slabN: 5,
  mpr: null,
});

/** Tout ce que le lecteur sait de la géométrie du fichier, calculé une fois. */
export class PackModel {
  readonly series: SeriesManifest[];
  private badMr: boolean;
  private manual = new Map<string, number>();
  private geo = new Map<string, SeriesGeometry | { noVolume: string }>();

  constructor(readonly archive: LoadedTPackArchive) {
    this.series = archive.manifest.series;
    this.badMr = packHasImplausibleMr(this.series);
  }
  manifest(id: string): SeriesManifest {
    return this.archive.seriesMap[id].manifest;
  }
  calibration(id: string): Calibration {
    const m = this.manual.get(id);
    return m ? { kind: 'manual', sx: m, sy: m } : calibrate(this.manifest(id), this.badMr);
  }
  setManual(id: string, mmPerPixel: number) {
    this.manual.set(id, mmPerPixel);
  }
  geometry(id: string): SeriesGeometry | null {
    const g = this.geoOf(id);
    return 'positions' in g ? g : null;
  }
  whyNoVolume(id: string): string | null {
    return this.geoOf(id).noVolume ?? null;
  }
  private geoOf(id: string) {
    let g = this.geo.get(id);
    if (!g) {
      const s = this.manifest(id);
      g = geometryOf(s, calibrate(s, this.badMr));
      this.geo.set(id, g);
    }
    return g;
  }
  plane(id: string): Plane | null {
    return planeOf(this.manifest(id));
  }
  /** Position d'une coupe le long de l'empilement : mm réels, ou null si le fichier n'en contient pas. */
  hasRealZ(id: string): boolean {
    const s = this.manifest(id);
    if (s.sliceCount < 2) return false;
    if (s.pixelSpacing || s.orientation) {
      const z = s.slices.map((x) => x.zPosition);
      return Math.abs(z[z.length - 1] - z[0]) > 0.05;
    }
    return false; // zPosition = simple numéro de coupe
  }
}

/** Plan affiché : dimensions en pixels image, mm par pixel, et position dans l'espace si connue. */
export interface ShownPlane {
  W: number;
  H: number;
  px: number;
  py: number;
  mm: Calibration;
  space: string | null;
  oriented: boolean;
  O: Vec3 | null;
  u: Vec3;
  v: Vec3;
  n: Vec3;
  image?: ImagePlane;
}

export function shownPlane(model: PackModel, view: View, vol: Volume | null): ShownPlane {
  const s = model.manifest(view.seriesId);
  const geo = model.geometry(view.seriesId);
  if (view.mpr && vol) {
    const p = planeThrough(vol, view.mpr.center, view.mpr.u, view.mpr.v);
    return {
      W: p.W, H: p.H, px: p.ps, py: p.ps, mm: { kind: 'patient', sx: p.ps, sy: p.ps },
      space: geo!.space, oriented: geo!.oriented, O: p.O, u: p.u, v: p.v, n: p.n, image: p,
    };
  }
  const mm = model.calibration(view.seriesId);
  const px = mm.kind === 'none' ? 1 : mm.sx;
  const py = mm.kind === 'none' ? 1 : mm.sy;
  if (!geo) {
    return { W: s.width, H: s.height, px, py, mm, space: null, oriented: false, O: null, u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
  }
  const p0 = geo.positions[view.slice];
  return {
    W: s.width, H: s.height, px, py, mm, space: geo.space, oriented: geo.oriented,
    O: add(add(p0, geo.u, -geo.sx / 2), geo.v, -geo.sy / 2),
    u: geo.u, v: geo.v, n: unit(cross(geo.u, geo.v)),
  };
}

/** Clé du plan pour les tracés : une mesure ne réapparaît que sur le plan où elle a été faite. */
export function graphicKey(view: View): string {
  if (!view.mpr) return `${view.seriesId}|${view.slice}`;
  const n = unit(cross(view.mpr.u, view.mpr.v));
  const r = (x: number) => (Math.round(x * 500) / 500 + 0).toFixed(3);
  return `${view.seriesId}|mpr|${view.mpr.u.map(r)}|${n.map(r)}|${(Math.round(dot(view.mpr.center, n) * 4) / 4).toFixed(2)}`;
}

/** Image <-> écran (pixels CSS), avec proportions physiques, rotation, miroir, zoom et déplacement. */
export class Transform {
  readonly s: number;
  private a: number;
  constructor(readonly p: ShownPlane, readonly view: View, readonly vw: number, readonly vh: number, volumeExtent?: number) {
    this.a = p.py / p.px;
    const w = p.W;
    const h = p.H * this.a;
    const odd = view.rot % 2 === 1;
    // En MPR l'échelle reste constante pendant la rotation du plan.
    const fit = volumeExtent
      ? Math.min(vw, vh) / (volumeExtent / p.px)
      : Math.min(vw / (odd ? h : w), vh / (odd ? w : h));
    this.s = fit * view.zoom;
  }
  toScreen(ix: number, iy: number): [number, number] {
    const [x, y] = this.turn((ix - this.p.W / 2) * this.s, (iy - this.p.H / 2) * this.s * this.a);
    return [x + this.vw / 2 + this.view.panX, y + this.vh / 2 + this.view.panY];
  }
  /** Vecteur image -> écran, sans translation. */
  turn(x: number, y: number): [number, number] {
    if (this.view.flipH) x = -x;
    if (this.view.flipV) y = -y;
    for (let i = 0; i < this.view.rot; i++) [x, y] = [-y, x];
    return [x, y];
  }
  toImage(sx: number, sy: number): [number, number] {
    let x = sx - this.vw / 2 - this.view.panX;
    let y = sy - this.vh / 2 - this.view.panY;
    for (let i = 0; i < this.view.rot; i++) [x, y] = [y, -x];
    if (this.view.flipH) x = -x;
    if (this.view.flipV) y = -y;
    return [x / this.s + this.p.W / 2, y / this.s / this.a + this.p.H / 2];
  }
  /** Point patient (mm) -> image. */
  patientToImage(q: Vec3): [number, number] {
    const d = sub(q, this.p.O!);
    return [dot(d, this.p.u) / this.p.px, dot(d, this.p.v) / this.p.py];
  }
  imageToPatient(ix: number, iy: number): Vec3 {
    return add(add(this.p.O!, this.p.u, ix * this.p.px), this.p.v, iy * this.p.py);
  }
}

export const distance = (p: ShownPlane, a: [number, number], b: [number, number]) =>
  Math.hypot((b[0] - a[0]) * p.px, (b[1] - a[1]) * p.py);

/** Angle au sommet b, en degrés. */
export function angleDeg(p: ShownPlane, a: [number, number], b: [number, number], c: [number, number]): number {
  const x1 = (a[0] - b[0]) * p.px, y1 = (a[1] - b[1]) * p.py, x2 = (c[0] - b[0]) * p.px, y2 = (c[1] - b[1]) * p.py;
  return (Math.abs(Math.atan2(x1 * y2 - y1 * x2, x1 * x2 + y1 * y2)) * 180) / Math.PI;
}

/** Trace du plan source sur le plan cible, limitée au cadre de l'image source. Null si parallèle ou hors champ. */
export function crossLine(target: ShownPlane, source: ShownPlane): [Vec3, Vec3] | null {
  if (!target.O || !source.O || target.space !== source.space) return null;
  if (Math.abs(dot(target.n, source.n)) > 0.985) return null;
  const w = mul(source.u, source.W * source.px);
  const h = mul(source.v, source.H * source.py);
  const c = [source.O, add(source.O, w), add(add(source.O, w), h), add(source.O, h)];
  const d = c.map((q) => dot(sub(q, target.O!), target.n));
  const hits: Vec3[] = [];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    if (d[i] < 0 !== d[j] < 0) hits.push(add(c[i], sub(c[j], c[i]), d[i] / (d[i] - d[j])));
  }
  return hits.length === 2 ? [hits[0], hits[1]] : null;
}
