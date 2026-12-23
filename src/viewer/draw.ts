import { AnnotationItem } from '../types/manifest';
import { Graphic, ShownPlane, Transform, angleDeg, distance } from './model';
import { Domain } from './window';

export interface PixelBuffer {
  key: string;
  data: Uint8Array | Int16Array;
  W: number;
  H: number;
}

let table: { key: string; lut: Uint32Array } | null = null;
/** Table de gris pour toutes les valeurs Int16, refaite seulement quand la fenêtre change. */
function lut16(wl: { c: number; w: number }, invert: boolean, map: (v: number) => number): Uint32Array {
  const key = `${wl.c}|${wl.w}|${invert}`;
  if (table?.key !== key) {
    const lut = table?.lut ?? new Uint32Array(65536);
    for (let i = 0; i < 65536; i++) lut[i] = 0xff000000 | (map(i - 32768) * 0x010101);
    table = { key, lut };
  }
  return table!.lut;
}

export function paintPixels(
  canvas: HTMLCanvasElement,
  buf: PixelBuffer,
  wl: { c: number; w: number },
  invert: boolean,
  rgba?: Uint8ClampedArray
) {
  if (canvas.width !== buf.W || canvas.height !== buf.H) {
    canvas.width = buf.W;
    canvas.height = buf.H;
  }
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(buf.W, buf.H);
  const out = new Uint32Array(img.data.buffer);
  const lo = wl.c - wl.w / 2;
  const k = 255 / Math.max(1e-6, wl.w);
  const map = (v: number) => {
    let g = (v - lo) * k;
    g = g < 0 ? 0 : g > 255 ? 255 : g;
    return Math.round(invert ? 255 - g : g);
  };
  const d = buf.data;
  if (rgba) {
    for (let i = 0; i < rgba.length; i += 4) {
      img.data[i] = map(rgba[i]);
      img.data[i + 1] = map(rgba[i + 1]);
      img.data[i + 2] = map(rgba[i + 2]);
      img.data[i + 3] = 255;
    }
  } else if (d instanceof Uint8Array) {
    const lut = new Uint32Array(256);
    for (let i = 0; i < 256; i++) lut[i] = 0xff000000 | (map(i) * 0x010101);
    for (let i = 0; i < d.length; i++) out[i] = lut[d[i]];
  } else {
    const lut = lut16(wl, invert, map);
    for (let i = 0; i < d.length; i++) out[i] = lut[d[i] + 32768];
  }
  ctx.putImageData(img, 0, 0);
}

const nf = (x: number, d: number) => x.toFixed(d).replace('.', ',');

export function formatLength(p: ShownPlane, a: [number, number], b: [number, number]): string {
  if (p.mm.kind === 'none') return `${Math.round(distance(p, a, b))} px`;
  const mm = distance(p, a, b);
  return `${p.mm.kind === 'detector' ? '≈ ' : ''}${nf(mm, 1)} mm`;
}

/** Statistiques des pixels d'une ellipse. Uniquement sur les valeurs d'origine, jamais sur l'image 8 bits. */
export function ellipseStats(buf: PixelBuffer, d: Domain, a: [number, number], b: [number, number]) {
  if (!d.hd) return null;
  const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
  const rx = Math.abs(b[0] - a[0]) / 2, ry = Math.abs(b[1] - a[1]) / 2;
  if (rx < 0.5 || ry < 0.5) return null;
  let n = 0, sum = 0, sq = 0, min = Infinity, max = -Infinity;
  for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(buf.H, Math.ceil(cy + ry)); y++) {
    for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(buf.W, Math.ceil(cx + rx)); x++) {
      if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 > 1) continue;
      const v = buf.data[y * buf.W + x] * d.slope + d.intercept;
      n++; sum += v; sq += v * v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!n) return null;
  const mean = sum / n;
  return { n, mean, sd: Math.sqrt(Math.max(0, sq / n - mean * mean)), min, max };
}

function tag(ctx: CanvasRenderingContext2D, lines: string[], x: number, y: number, color: string, vw: number, vh: number) {
  ctx.font = '600 12px ui-sans-serif, system-ui, -apple-system, sans-serif';
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 10;
  const h = lines.length * 15 + 4;
  const bx = Math.max(2, Math.min(vw - w - 2, x));
  const by = Math.max(2, Math.min(vh - h - 2, y));
  ctx.fillStyle = 'rgba(0,0,0,.62)';
  ctx.beginPath();
  ctx.roundRect(bx, by, w, h, 4);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, bx + 5, by + 3 + i * 15));
}

function arrowHead(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - 12 * Math.cos(a - 0.42), y2 - 12 * Math.sin(a - 0.42));
  ctx.lineTo(x2 - 12 * Math.cos(a + 0.42), y2 - 12 * Math.sin(a + 0.42));
  ctx.closePath();
  ctx.fill();
}

/** Texte d'un tracé : le même à l'écran et pour les lecteurs d'écran. */
export function graphicLines(g: Graphic, p: ShownPlane, buf: PixelBuffer | null, domain: Domain): string[] {
  if (g.type === 'text') return [g.text ?? ''];
  if (g.type === 'line' && g.pts.length > 1) return [formatLength(p, g.pts[0], g.pts[1])];
  if (g.type === 'angle' && g.pts.length > 2) return [`${nf(angleDeg(p, g.pts[0], g.pts[1], g.pts[2]), 1)}°`];
  if (g.type !== 'ellipse' || g.pts.length < 2) return [];
  const w = distance(p, g.pts[0], [g.pts[1][0], g.pts[0][1]]);
  const h = distance(p, g.pts[0], [g.pts[0][0], g.pts[1][1]]);
  const none = p.mm.kind === 'none';
  const area = (Math.PI * w * h) / 4;
  const eq = p.mm.kind === 'detector' ? '≈ ' : '';
  const lines = [
    none ? `${Math.round(w)} × ${Math.round(h)} px` : `${eq}${nf(w, 1)} × ${nf(h, 1)} mm`,
    ...(none ? [] : [`${eq}${area >= 100 ? nf(area / 100, 2) + ' cm²' : nf(area, 1) + ' mm²'}`]),
  ];
  const st = buf && ellipseStats(buf, domain, g.pts[0], g.pts[1]);
  if (st) {
    lines.push(
      `Moy ${Math.round(st.mean)}${domain.unit === 'HU' ? ' UH' : ''}  ± ${Math.round(st.sd)}`,
      `${Math.round(st.min)} / ${Math.round(st.max)}`
    );
  }
  return lines;
}

export function drawGraphic(
  ctx: CanvasRenderingContext2D, g: Graphic, t: Transform, selected: boolean, buf: PixelBuffer | null, domain: Domain
) {
  const p = g.pts.map(([x, y]) => t.toScreen(x, y));
  const color = selected ? '#7DE3FF' : '#FFD166';
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = 1.5;
  ctx.shadowColor = 'rgba(0,0,0,.9)';
  ctx.shadowBlur = 2;
  const line = (a: number[], b: number[]) => {
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  };
  const lines = graphicLines(g, t.p, buf, domain);
  let at = p[p.length - 1];
  if (g.type === 'line' && p.length > 1) {
    line(p[0], p[1]);
    at = p[0][0] > p[1][0] ? p[0] : p[1];
  } else if (g.type === 'angle' && p.length > 1) {
    line(p[0], p[1]);
    if (p.length > 2) {
      line(p[1], p[2]);
      at = p[1];
    }
  } else if (g.type === 'arrow' && p.length > 1) {
    line(p[0], p[1]);
    arrowHead(ctx, p[0][0], p[0][1], p[1][0], p[1][1]);
  } else if (g.type === 'ellipse' && p.length > 1) {
    const cx = (p[0][0] + p[1][0]) / 2, cy = (p[0][1] + p[1][1]) / 2;
    const rx = Math.abs(p[1][0] - p[0][0]) / 2, ry = Math.abs(p[1][1] - p[0][1]) / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    at = [cx + rx, cy - 8];
  }
  ctx.shadowBlur = 0;
  if (g.type !== 'text' && (selected || g.type !== 'ellipse')) {
    const skipTip = g.type === 'arrow' && !selected;
    p.forEach((q, i) => {
      if (skipTip && i === 1) return;
      ctx.beginPath();
      ctx.arc(q[0], q[1], selected ? 4 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = selected ? '#04222b' : color;
      ctx.fill();
      ctx.stroke();
    });
  }
  if (lines.length) tag(ctx, lines, at[0] + 10, at[1] - 8, color, t.vw, t.vh);
  ctx.restore();
}

/** Annotations pédagogiques enregistrées dans le .tpack (coordonnées 0-1). */
export function drawAnnotation(ctx: CanvasRenderingContext2D, a: AnnotationItem, t: Transform) {
  if (!a.points.length) return;
  const p = a.points.map(([x, y]) => t.toScreen(x * t.p.W, y * t.p.H));
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = '#6EE7B7';
  ctx.lineWidth = 2;
  let at = p[0];
  if (a.type === 'arrow' && p.length > 1) {
    ctx.beginPath();
    ctx.moveTo(p[0][0], p[0][1]);
    ctx.lineTo(p[1][0], p[1][1]);
    ctx.stroke();
    arrowHead(ctx, p[0][0], p[0][1], p[1][0], p[1][1]);
  } else if (a.type === 'circle' && p.length > 1) {
    const r = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) / 2;
    const c = [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2];
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(c[0], c[1], r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    at = [c[0], c[1] - r];
  }
  if (a.label) tag(ctx, [a.label], at[0] - 20, at[1] - 26, '#A7F3D0', t.vw, t.vh);
  ctx.restore();
}
