import { LoadedTPackArchive } from '../core/tpackLoader';
import { MAX_BRIDGE, SeriesGeometry, Vec3, add, cross, dot, len, mul, sub, unit } from './geometry';

export type SlabMode = 'none' | 'mip' | 'minip' | 'avg';

export interface Volume {
  nx: number;
  ny: number;
  nz: number;
  data: Uint8Array | Int16Array;
  min: number;
  origin: Vec3;
  center: Vec3;
  /** Lignes de la matrice patient (mm) -> indices voxel. */
  inv: [Vec3, Vec3, Vec3];
  corners: Vec3[];
  /** Plus petit espacement (mm). */
  fine: number;
  /** Espacement entre coupes (mm). */
  gap: number;
}

export async function buildVolume(
  archive: LoadedTPackArchive,
  seriesId: string,
  windowKey: string,
  geo: SeriesGeometry,
  onProgress: (ratio: number) => void,
  /** Rend la main à l'affichage. Plus long quand le volume se prépare en arrière-plan. */
  pause: () => Promise<void>,
  /** Durée de calcul entre deux pauses (ms). */
  burst: () => number
): Promise<Volume> {
  const s = archive.seriesMap[seriesId].manifest;
  const { index, t, base } = geo.stack!;
  const gap = len(geo.step!);
  const nz = Math.round(t[t.length - 1] / gap) + 1;
  const hd = archive.frames.hasHd(seriesId);
  // Divise la matrice par 2 au-delà de ~180 Mo pour rester utilisable sur iPhone / iPad.
  const bytes = s.width * s.height * nz * (hd ? 2 : 1);
  const f = bytes > archive.frames.budget * 0.45 ? 2 : 1;
  const nx = Math.floor(s.width / f);
  const ny = Math.floor(s.height / f);
  const plane = nx * ny;
  const data = hd ? new Int16Array(plane * nz) : new Uint8Array(plane * nz);
  let min = hd ? 32767 : 0;
  let last = performance.now();
  const read = async (i: number): Promise<Uint8Array | Int16Array> => {
    const src = hd ? await archive.frames.loadHd(seriesId, i) : (await archive.frames.load(seriesId, windowKey, i))?.gray;
    if (!src || src.length !== s.width * s.height) throw new Error(`Coupe ${i + 1} illisible`);
    if (f === 1) return src;
    const out = hd ? new Int16Array(plane) : new Uint8Array(plane);
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const a = y * 2 * s.width + x * 2;
        out[y * nx + x] = (src[a] + src[a + 1] + src[a + s.width] + src[a + s.width + 1]) >> 2;
      }
    return out;
  };
  // Deux coupes encadrantes suffisent : on avance avec l'empilement.
  let at = 0;
  let low = await read(index[0]);
  let high = low;
  let lowAt = 0;
  let highAt = 0;
  const blank: number[] = [];
  for (let k = 0; k < nz; k++) {
    const z = k * gap;
    while (at < t.length - 1 && t[at + 1] <= z + 0.02 * gap) at++;
    if (lowAt !== at) {
      low = highAt === at ? high : await read(index[at]);
      lowAt = at;
    }
    const rest = z - t[at];
    if (Math.abs(rest) <= 0.02 * gap || at === t.length - 1) data.set(low, k * plane);
    else if (t[at + 1] - t[at] <= MAX_BRIDGE * gap) {
      if (highAt !== at + 1) {
        high = await read(index[at + 1]);
        highAt = at + 1;
      }
      const w = rest / (t[at + 1] - t[at]);
      const o = k * plane;
      for (let i = 0; i < plane; i++) data[o + i] = Math.round(low[i] + (high[i] - low[i]) * w);
    } else blank.push(k);
    if (hd) for (let i = 0; i < plane; i += 7) if (low[i] < min) min = low[i];
    if (performance.now() - last > burst()) {
      onProgress((k + 1) / nz);
      await pause();
      last = performance.now();
    }
  }
  for (const k of blank) data.fill(min, k * plane, (k + 1) * plane);
  const sx = geo.sx * f;
  const sy = geo.sy * f;
  const origin = add(add(base, geo.u, ((f - 1) / 2) * geo.sx), geo.v, ((f - 1) / 2) * geo.sy);
  const a = mul(geo.u, sx);
  const b = mul(geo.v, sy);
  const c = geo.step!;
  const det = dot(a, cross(b, c));
  const inv: [Vec3, Vec3, Vec3] = [mul(cross(b, c), 1 / det), mul(cross(c, a), 1 / det), mul(cross(a, b), 1 / det)];
  const corners: Vec3[] = [];
  for (const i of [-0.5, nx - 0.5])
    for (const j of [-0.5, ny - 0.5])
      for (const k of [-0.5, nz - 0.5]) corners.push(add(add(add(origin, a, i), b, j), c, k));
  const center = mul(corners.reduce((p, q) => add(p, q), [0, 0, 0] as Vec3), 1 / 8);
  return { nx, ny, nz, data, min, origin, center, inv, corners, fine: Math.min(sx, sy, len(c)), gap: len(c) };
}

/** Plus grande dimension du volume (mm). */
export const extentOf = (v: Volume) =>
  Math.max(...[0, 1, 2].map((a) => Math.max(...v.corners.map((c) => c[a])) - Math.min(...v.corners.map((c) => c[a]))));

/** Ramène un point dans le volume. */
export function inside(vol: Volume, c: Vec3): Vec3 {
  const half = [vol.nx / 2, vol.ny / 2, vol.nz / 2];
  const vox = [0, 1, 2].map((k) => Math.abs(dot(vol.inv[k], sub(c, vol.center))));
  const k = Math.min(1, ...vox.map((x, q) => (x > half[q] ? half[q] / x : 1)));
  return k === 1 ? c : add(vol.center, sub(c, vol.center), k);
}

/** Plan image en mm : O = coin haut-gauche, u/v unitaires, ps = mm par pixel. */
export interface ImagePlane {
  O: Vec3;
  u: Vec3;
  v: Vec3;
  n: Vec3;
  ps: number;
  W: number;
  H: number;
}

export function planeThrough(vol: Volume, point: Vec3, uIn: Vec3, vIn: Vec3): ImagePlane {
  const u = unit(uIn);
  const v = unit(vIn);
  const n = unit(cross(u, v));
  let hu = 0;
  let hv = 0;
  for (const c of vol.corners) {
    const d = sub(c, vol.center);
    hu = Math.max(hu, Math.abs(dot(d, u)));
    hv = Math.max(hv, Math.abs(dot(d, v)));
  }
  const ps = Math.max(vol.fine, (2 * Math.max(hu, hv)) / 900);
  const W = Math.max(8, Math.round((2 * hu) / ps));
  const H = Math.max(8, Math.round((2 * hv) / ps));
  const onPlane = add(vol.center, n, dot(sub(point, vol.center), n));
  return { O: add(add(onPlane, u, (-W * ps) / 2), v, (-H * ps) / 2), u, v, n, ps, W, H };
}

let nsPerSample = 12;
/** Réduction nécessaire pour qu'un geste reste fluide : aucune pour une coupe simple sur un ordinateur courant. */
export function shrinkFor(vol: Volume, p: ImagePlane, mode: SlabMode, slabMm: number): number {
  const samples = p.W * p.H * (mode === 'none' ? 1 : slabMm / (Math.max(vol.fine, slabMm / 60) * 1.6) + 1);
  return Math.max(1, Math.min(2.5, Math.sqrt((samples * nsPerSample) / 28e6)));
}

/** Rééchantillonne le volume. `shrink` réduit la définition pendant un geste pour rester fluide. */
export function reslice(vol: Volume, p: ImagePlane, mode: SlabMode, slabMm: number, shrink: number, moving = false) {
  const begin = performance.now();
  const W = Math.max(4, Math.round(p.W / shrink));
  const H = Math.max(4, Math.round(p.H / shrink));
  const stepX = (p.W * p.ps) / W;
  const stepY = (p.H * p.ps) / H;
  const { nx, ny, nz, data, inv, min } = vol;
  const nxy = nx * ny;
  const toVox = (d: Vec3): Vec3 => [dot(inv[0], d), dot(inv[1], d), dot(inv[2], d)];
  const du = toVox(mul(p.u, stepX));
  const dv = toVox(mul(p.v, stepY));
  const sampleGap = Math.max(vol.fine, slabMm / 60) * (moving ? 1.6 : 1);
  const count = mode === 'none' ? 1 : Math.max(1, Math.round(slabMm / sampleGap) + 1);
  const dn = toVox(mul(p.n, count > 1 ? slabMm / (count - 1) : 0));
  const start = toVox(
    sub(add(add(add(p.O, p.u, stepX / 2), p.v, stepY / 2), p.n, count > 1 ? -slabMm / 2 : 0), vol.origin)
  );
  const out = data instanceof Int16Array ? new Int16Array(W * H) : new Uint8Array(W * H);
  const X = nx - 1;
  const Y = ny - 1;
  const Z = nz - 1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let px = start[0] + du[0] * x + dv[0] * y;
      let py = start[1] + du[1] * x + dv[1] * y;
      let pz = start[2] + du[2] * x + dv[2] * y;
      let acc = mode === 'minip' ? Infinity : mode === 'avg' ? 0 : -Infinity;
      let hits = 0;
      for (let k = 0; k < count; k++, px += dn[0], py += dn[1], pz += dn[2]) {
        if (px < -0.5 || py < -0.5 || pz < -0.5 || px > X + 0.5 || py > Y + 0.5 || pz > Z + 0.5) continue;
        const cx = px < 0 ? 0 : px > X ? X : px;
        const cy = py < 0 ? 0 : py > Y ? Y : py;
        const cz = pz < 0 ? 0 : pz > Z ? Z : pz;
        const ix = cx | 0;
        const iy = cy | 0;
        const iz = cz | 0;
        const fx = cx - ix;
        const fy = cy - iy;
        const fz = cz - iz;
        const ax = ix < X ? 1 : 0;
        const ay = iy < Y ? nx : 0;
        const az = iz < Z ? nxy : 0;
        const i = iz * nxy + iy * nx + ix;
        const a0 = data[i] + (data[i + ax] - data[i]) * fx;
        const a1 = data[i + ay] + (data[i + ay + ax] - data[i + ay]) * fx;
        const j = i + az;
        const b0 = data[j] + (data[j + ax] - data[j]) * fx;
        const b1 = data[j + ay] + (data[j + ay + ax] - data[j + ay]) * fx;
        const c0 = a0 + (a1 - a0) * fy;
        const val = c0 + (b0 + (b1 - b0) * fy - c0) * fz;
        hits++;
        if (mode === 'minip') {
          if (val < acc) acc = val;
        } else if (mode === 'avg') acc += val;
        else if (val > acc) acc = val;
      }
      out[y * W + x] = hits === 0 ? min : Math.round(mode === 'avg' ? acc / hits : acc);
    }
  }
  // La vitesse réelle de l'appareil règle la définition du geste suivant.
  if (W * H > 50_000) nsPerSample += (((performance.now() - begin) * 1e6) / (W * H * count) - nsPerSample) * 0.3;
  return { data: out, W, H };
}
