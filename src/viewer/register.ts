import { LoadedTPackArchive } from '../core/tpackLoader';
import { SeriesGeometry, Vec3, add, cross, dot, mul, sub, unit } from './geometry';

/**
 * Recalage de deux séries sans repère commun (deux examens, scanner et IRM) : translation qui superpose au mieux
 * l'anatomie. Mesure : information mutuelle normalisée, valable d'une modalité à l'autre.
 */
interface Coarse {
  base: Vec3;
  u: Vec3;
  v: Vec3;
  n: Vec3;
  /** Position de chaque coupe le long de n, croissante (mm). */
  t: number[];
  cell: number;
  w: number;
  h: number;
  data: Uint8Array[];
  center: Vec3;
}
const BINS = 24;
const CELL = 3;

async function coarse(a: LoadedTPackArchive, id: string, g: SeriesGeometry): Promise<Coarse | null> {
  const s = a.seriesMap[id].manifest;
  const n = unit(cross(g.u, g.v));
  const all = g.positions.map((p, i) => ({ i, t: dot(sub(p, g.positions[0]), n) })).sort((x, y) => x.t - y.t);
  const count = Math.min(56, all.length);
  const picked = Array.from({ length: count }, (_, k) => all[Math.round((k * (all.length - 1)) / Math.max(1, count - 1))]);
  const w = Math.max(4, Math.floor((s.width * g.sx) / CELL));
  const h = Math.max(4, Math.floor((s.height * g.sy) / CELL));
  const data: Uint8Array[] = [];
  let hi = 1;
  for (const { i } of picked) {
    const f = await a.frames.load(id, s.availableWindows[0].key, i);
    if (!f) return null;
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor((y * f.height) / h);
      const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * f.height) / h));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor((x * f.width) / w);
        const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * f.width) / w));
        let sum = 0;
        for (let j = y0; j < y1; j++) for (let k = x0; k < x1; k++) sum += f.gray[j * f.width + k];
        out[y * w + x] = sum / ((y1 - y0) * (x1 - x0));
      }
    }
    data.push(out);
    await new Promise((r) => setTimeout(r));
  }
  // Contraste étalé : une IRM sombre garde assez de niveaux.
  const hist = new Uint32Array(256);
  let total = 0;
  for (const d of data) for (const x of d) if (x > 8) (hist[x]++, total++);
  for (let c = 0, k = 0; k < 256; k++) if ((c += hist[k]) >= total * 0.98) { hi = Math.max(24, k); break; }
  for (const d of data) for (let k = 0; k < d.length; k++) d[k] = Math.min(BINS - 1, (d[k] * BINS) / hi);
  const base = add(g.positions[picked[0].i], n, 0);
  const t = picked.map((x) => x.t - picked[0].t);
  const center = add(add(add(base, g.u, (s.width * g.sx) / 2), g.v, (s.height * g.sy) / 2), n, t[t.length - 1] / 2);
  return { base, u: g.u, v: g.v, n, t, cell: CELL, w, h, data, center };
}

/** Points d'une série et leur niveau de gris. */
function points(c: Coarse, max: number) {
  const step = Math.max(1, Math.cbrt((c.w * c.h * c.data.length) / max));
  const sk = Math.max(1, Math.min(step, c.data.length / 10));
  const sp = Math.max(1, Math.sqrt((c.w * c.h * (c.data.length / sk)) / max));
  const at: number[] = [];
  const g: number[] = [];
  for (let k = 0; k < c.data.length; k += sk)
    for (let y = 0; y < c.h; y += sp)
      for (let x = 0; x < c.w; x += sp) {
        const [kk, yy, xx] = [Math.floor(k), Math.floor(y), Math.floor(x)];
        const p = add(add(add(c.base, c.u, (xx + 0.5) * c.cell), c.v, (yy + 0.5) * c.cell), c.n, c.t[kk]);
        at.push(p[0], p[1], p[2]);
        g.push(c.data[kk][yy * c.w + xx]);
      }
  return { at: new Float32Array(at), g: Uint8Array.from(g), n: g.length };
}

function scorer(b: Coarse, pts: ReturnType<typeof points>, mirror: boolean) {
  const joint = new Float64Array(BINS * BINS);
  // Coupe la plus proche, par pas de 0,5 mm.
  const span = b.t[b.t.length - 1];
  const table = new Int16Array(Math.ceil(span * 2) + 6);
  for (let i = 0, k = 0; i < table.length; i++) {
    while (k < b.t.length - 1 && Math.abs(b.t[k + 1] - i / 2) <= Math.abs(b.t[k] - i / 2)) k++;
    table[i] = k;
  }
  const mx = mirror ? -1 : 1;
  return (d: Vec3): { score: number; share: number } => {
    joint.fill(0);
    let inside = 0;
    const o = sub(d, b.base);
    for (let i = 0, q = 0; i < pts.n; i++, q += 3) {
      const X = mx * pts.at[q] + o[0], Y = pts.at[q + 1] + o[1], Z = pts.at[q + 2] + o[2];
      const t = X * b.n[0] + Y * b.n[1] + Z * b.n[2];
      if (t < -1.5 || t > span + 1.5) continue;
      const x = Math.floor((X * b.u[0] + Y * b.u[1] + Z * b.u[2]) / b.cell);
      const y = Math.floor((X * b.v[0] + Y * b.v[1] + Z * b.v[2]) / b.cell);
      if (x < 0 || y < 0 || x >= b.w || y >= b.h) continue;
      joint[pts.g[i] * BINS + b.data[table[Math.max(0, Math.round(t * 2))]][y * b.w + x]]++;
      inside++;
    }
    const share = inside / pts.n;
    if (inside < 300) return { score: 0, share };
    let hab = 0, ha = 0, hb = 0;
    for (let i = 0; i < BINS; i++) {
      let ra = 0, rb = 0;
      for (let j = 0; j < BINS; j++) {
        const p = joint[i * BINS + j];
        ra += p;
        rb += joint[j * BINS + i];
        if (p) hab -= (p / inside) * Math.log(p / inside);
      }
      if (ra) ha -= (ra / inside) * Math.log(ra / inside);
      if (rb) hb -= (rb / inside) * Math.log(rb / inside);
    }
    return { score: hab > 0 ? (ha + hb) / hab - 1 : 0, share };
  };
}

export interface Shift {
  d: Vec3;
  /** Vrai si l'un des examens est vu en miroir (comparaison droite / gauche). */
  mirror: boolean;
}
export const carry = (s: Shift, p: Vec3): Vec3 => add([s.mirror ? -p[0] : p[0], p[1], p[2]], s.d, 1);

export const back = (s: Shift): Shift => ({ d: [s.mirror ? s.d[0] : -s.d[0], -s.d[1], -s.d[2]], mirror: s.mirror });

/**
 * Décalage de la série a vers la série b. Calculé dans les deux sens : si les deux résultats se contredisent,
 * ou si l'accord n'est pas nettement meilleur qu'au hasard, renvoie null plutôt qu'un faux recalage.
 */
export async function register(
  archive: LoadedTPackArchive, a: string, ga: SeriesGeometry, b: string, gb: SeriesGeometry, mirror: boolean
): Promise<Shift | null> {
  const A = await coarse(archive, a, ga);
  const B = await coarse(archive, b, gb);
  if (!A || !B) return null;
  const there = await solve(A, B, mirror);
  const again = there && (await solve(B, A, mirror));
  if (!there || !again) return null;
  const gap = sub(there.d, back(again).d);
  const apart = (c: Coarse) => c.t[c.t.length - 1] / Math.max(1, c.t.length - 1);
  const slack = Math.max(6, 1.6 * apart(A), 1.6 * apart(B));
  if (Math.abs(dot(gap, B.n)) > slack || Math.hypot(...gap) > slack * 2.5 || Math.min(there.gain, again.gain) < 1.6) return null;
  return { d: sub(there.d, mul(gap, 0.5)), mirror };
}

async function solve(A: Coarse, B: Coarse, mirror: boolean): Promise<(Shift & { gain: number }) | null> {
  const mid: Vec3 = sub(B.center, [mirror ? -A.center[0] : A.center[0], A.center[1], A.center[2]]);
  const la = A.t[A.t.length - 1];
  const lb = B.t[B.t.length - 1];
  const volume = (c: Coarse, l: number) => c.w * c.h * l;
  const best = Math.min(1, volume(B, lb) / Math.max(1, volume(A, la)));
  const search = (pts: ReturnType<typeof points>) => {
    const f = scorer(B, pts, mirror);
    // Un petit recouvrement donne des scores trompeurs : il doit valoir au moins 45 % du maximum possible.
    return (d: Vec3) => {
      const { score, share } = f(d);
      const r = share / best;
      return r < 0.45 ? 0 : score * Math.min(1, 0.7 + 0.3 * r);
    };
  };
  let rate = search(points(A, 5000));
  const at = (x: number, y: number, z: number): Vec3 => add(add(add(mid, B.u, x), B.v, y), B.n, z);
  const far = Math.max(24, Math.abs(la - lb) / 2 + Math.min(la, lb) * 0.5);
  const found: { q: [number, number, number]; s: number }[] = [];
  let last = performance.now();
  for (let z = -Math.ceil(far / 8) * 8; z <= far; z += 8)
    for (let y = -60; y <= 60; y += 12) {
      for (let x = -60; x <= 60; x += 12) found.push({ q: [x, y, z], s: rate(at(x, y, z)) });
      if (performance.now() - last > 12) {
        await new Promise((r) => setTimeout(r));
        last = performance.now();
      }
    }
  const scores = found.map((f) => f.s).filter((s) => s > 0).sort((x, y) => x - y);
  if (!scores.length) return null;
  const usual = scores[scores.length >> 1];
  rate = search(points(A, 24000));
  const tops = found.sort((x, y) => y.s - x.s).slice(0, 8).map((f) => ({ q: f.q, s: rate(at(...f.q)) }));
  for (const top of tops)
    for (const step of [6, 3, 1.5, 0.75])
      for (let moved = true, turns = 0; moved && turns < 12; turns++) {
        moved = false;
        for (let k = 0; k < 3; k++)
          for (const sign of [-1, 1]) {
            const q = [...top.q] as [number, number, number];
            q[k] += sign * step;
            const s = rate(at(...q));
            if (s > top.s) {
              top.s = s;
              top.q = q;
              moved = true;
            }
          }
        if (performance.now() - last > 12) {
          await new Promise((r) => setTimeout(r));
          last = performance.now();
        }
      }
  const win = tops.reduce((x, y) => (y.s > x.s ? y : x));
  return { d: at(...win.q), mirror, gain: win.s / Math.max(1e-6, usual) };
}
