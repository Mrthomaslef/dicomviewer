import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { AnnotationItem } from '../types/manifest';
import { Vec3, add, cross, directionLabel, dot, mul, PLANE_AXES, PLANE_LABEL, sub } from './geometry';
import {
  Graphic, PackModel, ShownPlane, Tool, Transform, View, crossLine, graphicKey, isDrawTool, shownPlane,
} from './model';
import { PixelBuffer, drawAnnotation, drawGraphic, graphicLines, paintPixels } from './draw';
import { Volume, reslice, shrinkFor } from './volume';
import { domainOf, toPhysical } from './window';

export interface Controller {
  activate(i: number): void;
  patch(i: number, p: Partial<View>): void;
  scroll(i: number, delta: number, solo?: boolean): void;
  goTo(i: number, slice: number): void;
  panBy(i: number, dx: number, dy: number): void;
  zoomBy(i: number, ratio: number, cx: number, cy: number): void;
  rotatePlane(i: number, axis: Vec3, angle: number): void;
  rotateOthers(i: number, angle: number): void;
  moveCenter(i: number, d: Vec3): void;
  commitGraphics(next: Graphic[], history: boolean): void;
  select(id: string | null): void;
  openMenu(i: number, x: number, y: number): void;
  maximize(i: number): void;
  /** MPR 3 plans : met ce plan en grand. */
  promote(i: number): void;
  slab(i: number, dir: number): void;
  ask(req: { kind: 'text' | 'calibrate'; x: number; y: number; graphic: Graphic }): void;
}

interface Props {
  index: number;
  view: View;
  /** Autres fenêtres du même groupe MPR ou servant de repère. */
  refs: { index: number; view: View; volume: Volume | null; color: string; group: boolean }[];
  model: PackModel;
  volume: Volume | null;
  volumeProgress: number | null;
  active: boolean;
  single: boolean;
  tool: Tool;
  overlay: boolean;
  showGraphics: boolean;
  showAnnotations: boolean;
  graphics: Graphic[];
  selectedId: string | null;
  linkBadge: string | null;
  color: string | null;
  cineFps: number | null;
  onCineFps(d: number): void;
  onDropSeries(i: number, id: string): void;
  ctl: Controller;
}

const isMac = /Mac/.test(navigator.platform);
const uid = () => `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

type Gesture =
  | { kind: 'scroll'; acc: number }
  | { kind: 'window' | 'pan' | 'swivel' }
  /** Point fixe du zoom, depuis le centre de la fenêtre. */
  | { kind: 'zoom'; cx: number; cy: number }
  | { kind: 'draw'; id: string; point: number }
  | { kind: 'handle'; id: string; point: number }
  | { kind: 'move'; id: string; from: [number, number]; pts: [number, number][] }
  | { kind: 'refMove'; n: Vec3 | null }
  | { kind: 'refTurn'; last: number }
  | { kind: 'none' };

export const Viewport = React.memo(function Viewport(props: Props) {
  const { index, view, model, volume, active, ctl } = props;
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLCanvasElement>(document.createElement('canvas'));
  const buffer = useRef<PixelBuffer | null>(null);
  const painted = useRef('');
  const shownPlace = useRef('');
  const live = useRef(props);
  live.current = props;
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [, refresh] = useState(0);
  const [dropping, setDropping] = useState(false);
  const busyUntil = useRef(0);
  const settle = useRef(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture>({ kind: 'none' });
  const start = useRef({ x: 0, y: 0, button: 0, moved: false, touch: false });
  const pinch = useRef<{ d: number; x: number; y: number } | null>(null);
  const longPress = useRef(0);
  const pendingAngle = useRef<string | null>(null);
  const loupe = useRef<{ x: number; y: number } | null>(null);
  const wheel = useRef(0);

  const s = model.manifest(view.seriesId);
  const { archive } = model;
  const inMpr = Boolean(view.mpr && volume);
  const plane = shownPlane(model, view, volume);
  const domain = domainOf(archive, s, view.windowKey);
  const wl = view.wl ?? domain.base;
  const extent = volume
    ? Math.max(...[0, 1, 2].map((a) => Math.max(...volume.corners.map((c) => c[a])) - Math.min(...volume.corners.map((c) => c[a]))))
    : 0;
  const makeT = (p: ShownPlane, v: View, w: number, h: number) => new Transform(p, v, w, h, inMpr ? extent : undefined);
  const t = makeT(plane, view, Math.max(1, size.w), Math.max(1, size.h));
  const tRef = useRef(t);
  tRef.current = t;

  useLayoutEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  useEffect(() => archive.frames.subscribe(() => refresh((n) => n + 1)), [archive]);

  // Charge la coupe affichée puis ses voisines, dans les deux sens.
  useEffect(() => {
    if (inMpr) return;
    let stop = false;
    (async () => {
      const f = archive.frames;
      const room = (f.budget * 0.3) / (s.width * s.height * (f.hasHd(view.seriesId) ? 2 : 1));
      const next = Array.from({ length: s.sliceCount }, (_, i) => i)
        .sort((a, b) => Math.abs(a - view.slice) - Math.abs(b - view.slice))
        .slice(0, Math.max(3, room));
      // Plusieurs lectures à la fois : un défilement rapide ne rattrape pas le chargement.
      const reader = async () => {
        while (next.length && !stop) await f.warm(view.seriesId, view.windowKey, next.shift()!);
      };
      await Promise.all(Array.from({ length: 6 }, reader));
    })();
    return () => {
      stop = true;
    };
  }, [archive, view.seriesId, view.windowKey, view.slice, inMpr, s]);

  /** Pixels à afficher : coupe, MIP de coupes voisines, ou plan recalculé dans le volume. */
  const pixels = (): { buf: PixelBuffer; rgba?: Uint8ClampedArray } | null => {
    const f = archive.frames;
    if (inMpr && plane.image && volume) {
      const p = plane.image;
      const moving = performance.now() < busyUntil.current;
      const shrink = moving ? shrinkFor(volume, p, view.slab, view.slabMm) : 1;
      const key = `mpr|${view.seriesId}|${view.windowKey}|${[...p.O, ...p.u, ...p.v].map((x) => x.toFixed(3))}|${view.slab}|${view.slabMm}`;
      const final = shrink === 1 && !(moving && view.slab !== 'none');
      // Une image déjà nette n'est pas recalculée quand le geste s'arrête.
      if (buffer.current?.key === `${key}|net` || (moving && buffer.current?.key === key)) return { buf: buffer.current };
      const r = reslice(volume, p, view.slab, view.slabMm, shrink, !final);
      return { buf: { key: final ? `${key}|net` : key, data: r.data, W: r.W, H: r.H } };
    }
    if (view.slab === 'none') {
      const key = `s|${view.seriesId}|${domain.hd ? 'hd' : view.windowKey}|${view.slice}`;
      if (domain.hd) {
        const data = f.hd(view.seriesId, view.slice);
        return data ? { buf: { key, data, W: s.width, H: s.height } } : null;
      }
      const fr = f.peek(view.seriesId, view.windowKey, view.slice);
      return fr ? { buf: { key, data: fr.gray, W: fr.width, H: fr.height }, rgba: fr.rgba } : null;
    }
    const a = Math.max(0, view.slice - Math.floor((view.slabN - 1) / 2));
    const b = Math.min(s.sliceCount - 1, a + view.slabN - 1);
    const key = `slab|${view.seriesId}|${view.windowKey}|${a}-${b}|${view.slab}`;
    if (buffer.current?.key === key) return { buf: buffer.current };
    const src: (Uint8Array | Int16Array)[] = [];
    for (let i = a; i <= b; i++) {
      const d = domain.hd ? f.hd(view.seriesId, i) : f.peek(view.seriesId, view.windowKey, i)?.gray;
      if (!d) {
        void f.load(view.seriesId, view.windowKey, i);
        return null;
      }
      src.push(d);
    }
    const out = src[0].slice();
    if (view.slab === 'avg') {
      for (let i = 0; i < out.length; i++) {
        let sum = 0;
        for (const d of src) sum += d[i];
        out[i] = Math.round(sum / src.length);
      }
    } else {
      const max = view.slab === 'mip';
      for (let k = 1; k < src.length; k++) {
        const d = src[k];
        for (let i = 0; i < out.length; i++) if (max ? d[i] > out[i] : d[i] < out[i]) out[i] = d[i];
      }
    }
    return { buf: { key, data: out, W: s.width, H: s.height } };
  };

  const refPlanes = props.refs.map((r) => ({ ...r, plane: shownPlane(model, r.view, r.volume) }));
  const refRef = useRef(refPlanes);
  refRef.current = refPlanes;

  useLayoutEffect(() => {
    const el = canvas.current!;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round(size.w * dpr));
    const H = Math.max(1, Math.round(size.h * dpr));
    if (el.width !== W || el.height !== H) {
      el.width = W;
      el.height = H;
    }
    const ctx = el.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const got = pixels();
    const place = `${view.seriesId}|${Boolean(view.mpr)}`;
    // Coupe pas encore lue : la précédente reste affichée quelques millisecondes, plutôt qu'un clignotement.
    const waiting = !got && buffer.current && shownPlace.current === place && !archive.frames.isBroken(view.seriesId, view.slice);
    if (got || waiting) {
      if (got) {
        buffer.current = got.buf;
        shownPlace.current = place;
        const key = `${got.buf.key}|${wl.c}|${wl.w}|${view.invert}`;
        if (painted.current !== key) {
          paintPixels(image.current, got.buf, wl, view.invert, got.rgba);
          painted.current = key;
        }
      }
      const [x0, y0] = t.toScreen(0, 0);
      const [x1, y1] = t.toScreen(plane.W, 0);
      const [x2, y2] = t.toScreen(0, plane.H);
      const { W: bw, H: bh } = buffer.current!;
      ctx.save();
      ctx.transform((x1 - x0) / bw, (y1 - y0) / bw, (x2 - x0) / bh, (y2 - y0) / bh, x0, y0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image.current, 0, 0);
      ctx.restore();
    } else {
      buffer.current = null;
    }
    el.dataset.ready = got ? '1' : '0';

    // Lignes de repère
    for (const r of refPlanes) {
      if (r.group && view.mpr && plane.O) {
        const c = t.toScreen(...t.patientToImage(view.mpr.center));
        const d = cross(plane.n, r.plane.n);
        if (Math.hypot(...d) < 0.05) continue;
        const [dx, dy] = t.turn(dot(d, plane.u), dot(d, plane.v));
        const l = Math.hypot(dx, dy);
        const ux = dx / l, uy = dy / l;
        const far = size.w + size.h;
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 1.25;
        for (const sign of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(c[0] + ux * 14 * sign, c[1] + uy * 14 * sign);
          ctx.lineTo(c[0] + ux * far * sign, c[1] + uy * far * sign);
          ctx.stroke();
          const h = turnRadius(size);
          ctx.beginPath();
          ctx.arc(c[0] + ux * h * sign, c[1] + uy * h * sign, 5, 0, Math.PI * 2);
          ctx.fillStyle = '#000';
          ctx.fill();
          ctx.stroke();
        }
      } else {
        const seg = crossLine(plane, r.plane);
        if (!seg) continue;
        const a = t.toScreen(...t.patientToImage(seg[0]));
        const b = t.toScreen(...t.patientToImage(seg[1]));
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([7, 4]);
        ctx.beginPath();
        ctx.moveTo(...a);
        ctx.lineTo(...b);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    if (props.showAnnotations && !inMpr) {
      for (const a of (s.slices[view.slice]?.annotations ?? []) as AnnotationItem[]) drawAnnotation(ctx, a, t);
    }
    if (props.showGraphics) {
      const key = graphicKey(view);
      for (const g of props.graphics) {
        if (g.key === key) drawGraphic(ctx, g, t, g.id === props.selectedId, got?.buf ?? null, domain);
      }
    }
    if (loupe.current) {
      const { x, y } = loupe.current;
      const cx = Math.max(62, Math.min(size.w - 62, x));
      const cy = y > 170 ? y - 105 : y + 105;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, 56, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(el, (x - 22) * dpr, (y - 22) * dpr, 44 * dpr, 44 * dpr, cx - 56, cy - 56, 112, 112);
      ctx.restore();
      ctx.strokeStyle = '#7DE3FF';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 56, 0, Math.PI * 2);
      ctx.moveTo(cx - 8, cy);
      ctx.lineTo(cx + 8, cy);
      ctx.moveTo(cx, cy - 8);
      ctx.lineTo(cx, cy + 8);
      ctx.stroke();
    }
  });

  /** Définition réduite pendant un geste MPR, puis image nette. */
  const markBusy = useCallback(() => {
    if (!live.current.volume || !live.current.view.mpr) return;
    busyUntil.current = performance.now() + 160;
    clearTimeout(settle.current);
    settle.current = window.setTimeout(() => refresh((n) => n + 1), 190);
  }, []);
  // Une rotation ou un défilement lancé depuis une autre fenêtre du groupe doit rester fluide ici aussi.
  const mprKey = view.mpr ? [...view.mpr.center, ...view.mpr.u, ...view.mpr.v].join() : '';
  const lastMpr = useRef(mprKey);
  if (lastMpr.current !== mprKey) {
    if (lastMpr.current && mprKey) markBusy();
    lastMpr.current = mprKey;
  }

  const local = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = box.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const hitGraphic = (x: number, y: number, touch: boolean): Gesture | null => {
    const p = live.current;
    if (!p.showGraphics) return null;
    const key = graphicKey(p.view);
    const R = touch ? 24 : 9;
    const mine = p.graphics.filter((g) => g.key === key).reverse();
    for (const g of mine) {
      for (let i = 0; i < g.pts.length; i++) {
        const [a, b] = tRef.current.toScreen(...g.pts[i]);
        if (Math.hypot(a - x, b - y) < R) return { kind: 'handle', id: g.id, point: i };
      }
    }
    for (const g of mine) {
      const q = g.pts.map((pt) => tRef.current.toScreen(...pt));
      let near = false;
      if (g.type === 'text') near = x > q[0][0] - 4 && x < q[0][0] + 24 + (g.text?.length ?? 0) * 7 && Math.abs(y - q[0][1]) < 14;
      else if (g.type === 'ellipse' && q.length > 1) {
        const rx = Math.abs(q[1][0] - q[0][0]) / 2 || 1, ry = Math.abs(q[1][1] - q[0][1]) / 2 || 1;
        const k = Math.hypot((x - (q[0][0] + q[1][0]) / 2) / rx, (y - (q[0][1] + q[1][1]) / 2) / ry);
        near = Math.abs(k - 1) * Math.min(rx, ry) < R;
      } else {
        for (let i = 1; i < q.length; i++) near ||= segDist(x, y, q[i - 1], q[i]) < R * 0.8;
      }
      if (near) return { kind: 'move', id: g.id, from: tRef.current.toImage(x, y), pts: g.pts };
    }
    return null;
  };

  /** Lignes MPR : ronds = tourner, reste de la ligne = déplacer, croisement = déplacer les deux. */
  const hitRef = (x: number, y: number, touch: boolean): Gesture | null => {
    const p = live.current;
    const tr = tRef.current;
    if (!p.view.mpr || !tr.p.O) return null;
    const R = touch ? 22 : 8;
    const c = tr.toScreen(...tr.patientToImage(p.view.mpr.center));
    const group = refRef.current.filter((r) => r.group);
    if (!group.length) return null;
    if (Math.hypot(x - c[0], y - c[1]) < R + 5) return { kind: 'refMove', n: null };
    for (const r of group) {
      const d = cross(tr.p.n, r.plane.n);
      const [dx, dy] = tr.turn(dot(d, tr.p.u), dot(d, tr.p.v));
      const l = Math.hypot(dx, dy);
      if (l < 0.05) continue;
      const along = ((x - c[0]) * dx + (y - c[1]) * dy) / l;
      const off = Math.abs((x - c[0]) * dy - (y - c[1]) * dx) / l;
      if (off > R) continue;
      const h = turnRadius({ w: tr.vw, h: tr.vh });
      if (Math.abs(Math.abs(along) - h) < R + 6) return { kind: 'refTurn', last: Math.atan2(y - c[1], x - c[0]) };
      return { kind: 'refMove', n: r.plane.n };
    }
    return null;
  };

  const setPoint = (id: string, i: number, pt: [number, number]) => {
    const g = live.current.graphics;
    ctl.commitGraphics(
      g.map((x) => (x.id === id ? { ...x, pts: Object.assign([...x.pts], { [i]: pt }) } : x)),
      false
    );
  };
  const clampPt = ([x, y]: [number, number]): [number, number] => [
    Math.max(0, Math.min(tRef.current.p.W, x)),
    Math.max(0, Math.min(tRef.current.p.H, y)),
  ];

  const onDown = (e: React.PointerEvent) => {
    const p = live.current;
    ctl.activate(index);
    window.focus();
    const [x, y] = local(e);
    const touch = e.pointerType === 'touch';
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x, y });
    clearTimeout(longPress.current);
    if (pointers.current.size === 2) {
      const g = gesture.current;
      if (g.kind === 'draw') {
        ctl.commitGraphics(p.graphics.filter((q) => q.id !== g.id), false);
        pendingAngle.current = null;
      }
      loupe.current = null;
      gesture.current = { kind: 'none' };
      start.current.moved = true;
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      return;
    }
    if (pointers.current.size > 2) return;
    const button = isMac && e.button === 0 && e.ctrlKey ? 2 : e.button;
    start.current = { x, y, button, moved: false, touch };

    if (button === 1) {
      gesture.current = { kind: 'window' };
      return;
    }
    if (button === 2) {
      // Clic droit maintenu : défiler. Sans mouvement : menu.
      gesture.current = { kind: 'scroll', acc: 0 };
      return;
    }
    if (touch) {
      longPress.current = window.setTimeout(() => {
        if (start.current.moved || pointers.current.size !== 1) return;
        const g = gesture.current;
        if (g.kind === 'draw') ctl.commitGraphics(live.current.graphics.filter((q) => q.id !== g.id), false);
        loupe.current = null;
        gesture.current = { kind: 'none' };
        start.current.moved = true;
        ctl.openMenu(index, e.clientX, e.clientY);
      }, 520);
    }
    if (space.current || (e.shiftKey && !touch)) {
      gesture.current = { kind: 'pan' };
      return;
    }

    // Troisième point d'un angle
    if (pendingAngle.current) {
      const g = p.graphics.find((q) => q.id === pendingAngle.current);
      if (g) {
        gesture.current = { kind: 'draw', id: g.id, point: 2 };
        setPoint(g.id, 2, clampPt(tRef.current.toImage(x, y)));
        if (touch) loupe.current = { x, y };
        return;
      }
      pendingAngle.current = null;
    }

    const hit = hitGraphic(x, y, touch);
    if (hit && 'id' in hit) {
      ctl.select(hit.id);
      ctl.commitGraphics(p.graphics, true);
      gesture.current = hit;
      return;
    }
    ctl.select(null);

    if (isDrawTool(p.tool)) {
      const pt = clampPt(tRef.current.toImage(x, y));
      const g: Graphic = {
        id: uid(),
        type: p.tool === 'calibrate' ? 'line' : (p.tool as Graphic['type']),
        key: graphicKey(p.view),
        pts: [pt, pt],
      };
      if (p.tool === 'text') {
        ctl.ask({ kind: 'text', x: e.clientX, y: e.clientY, graphic: { ...g, pts: [pt] } });
        gesture.current = { kind: 'none' };
        return;
      }
      ctl.commitGraphics([...p.graphics, g], true);
      ctl.select(g.id);
      gesture.current = { kind: 'draw', id: g.id, point: 1 };
      if (touch) loupe.current = { x, y };
      return;
    }
    const ref = hitRef(x, y, touch);
    if (ref) {
      gesture.current = ref;
      return;
    }
    const tool = p.tool;
    gesture.current =
      tool === 'window' || tool === 'pan'
        ? { kind: tool }
        : tool === 'zoom'
        ? { kind: 'zoom', cx: 0, cy: 0 }
        : tool === 'swivel' && p.view.mpr && p.volume
        ? { kind: 'swivel' }
        : touch
        ? { kind: 'scroll', acc: 0 }
        : // Clic gauche maintenu à la souris : zoom vers l'endroit pointé.
          { kind: 'zoom', cx: x - tRef.current.vw / 2, cy: y - tRef.current.vh / 2 };
  };

  const onMove = (e: React.PointerEvent) => {
    const p = live.current;
    const [x, y] = local(e);
    const prev = pointers.current.get(e.pointerId);
    if (!prev) {
      if (pendingAngle.current) setPoint(pendingAngle.current, 2, clampPt(tRef.current.toImage(x, y)));
      else if (e.pointerType === 'mouse') hover(x, y);
      return;
    }
    pointers.current.set(e.pointerId, { x, y });
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      ctl.panBy(index, mx - pinch.current.x, my - pinch.current.y);
      if (pinch.current.d > 8) ctl.zoomBy(index, d / pinch.current.d, mx - tRef.current.vw / 2, my - tRef.current.vh / 2);
      pinch.current = { d, x: mx, y: my };
      return;
    }
    const dx = x - prev.x;
    const dy = y - prev.y;
    if (!start.current.moved) {
      if (Math.hypot(x - start.current.x, y - start.current.y) < (start.current.touch ? 7 : 3)) return;
      start.current.moved = true;
      clearTimeout(longPress.current);
      const k = gesture.current.kind;
      if (k === 'zoom' || k === 'pan') setCursor(k === 'zoom' ? 'zoom-in' : 'grabbing');
    }
    const g = gesture.current;
    const tr = tRef.current;
    switch (g.kind) {
      case 'scroll': {
        g.acc += dy;
        const count = model.manifest(p.view.seriesId).sliceCount;
        const step = Math.max(3, Math.min(start.current.touch ? 11 : 9, tr.vh / Math.max(1, count)));
        const n = Math.trunc(g.acc / step);
        if (n) {
          g.acc -= n * step;
          ctl.scroll(index, n);
        }
        break;
      }
      case 'window': {
        // Guide Vue PACS : haut = centre plus élevé, droite = largeur plus grande.
        const d = domainOf(archive, model.manifest(p.view.seriesId), p.view.windowKey);
        const cur = p.view.wl ?? d.base;
        const k = Math.max(d.base.w / 6, cur.w) / 320;
        ctl.patch(index, {
          wl: { c: cur.c - dy * k, w: Math.max(d.base.w / 120, Math.min(d.base.w * 12, cur.w + dx * k)) },
        });
        break;
      }
      case 'pan':
        ctl.panBy(index, dx, dy);
        break;
      case 'zoom':
        ctl.zoomBy(index, Math.exp(-dy * 0.008), g.cx, g.cy);
        break;
      case 'swivel': {
        if (e.altKey) {
          const a0 = Math.atan2(prev.y - tr.vh / 2, prev.x - tr.vw / 2);
          const a1 = Math.atan2(y - tr.vh / 2, x - tr.vw / 2);
          ctl.rotatePlane(index, tr.p.n, -norm(a1 - a0));
        } else {
          const [ix, iy] = unturn(tr, dx, dy);
          const l = Math.hypot(ix, iy);
          if (l > 0) {
            const axis = add(mul(tr.p.u, iy / l), tr.p.v, -ix / l);
            ctl.rotatePlane(index, axis, l * 0.0075);
          }
        }
        break;
      }
      case 'draw':
      case 'handle':
        if (start.current.touch) loupe.current = { x, y };
        setPoint(g.id, g.point, clampPt(tr.toImage(x, y)));
        break;
      case 'move': {
        const now = tr.toImage(x, y);
        ctl.commitGraphics(
          p.graphics.map((q) =>
            q.id === g.id ? { ...q, pts: g.pts.map(([a, b]) => [a + now[0] - g.from[0], b + now[1] - g.from[1]] as [number, number]) } : q
          ),
          false
        );
        break;
      }
      case 'refMove': {
        const a = tr.imageToPatient(...tr.toImage(prev.x, prev.y));
        const b = tr.imageToPatient(...tr.toImage(x, y));
        const d = sub(b, a);
        ctl.moveCenter(index, g.n ? mul(g.n, dot(d, g.n)) : d);
        break;
      }
      case 'refTurn': {
        const c = tr.toScreen(...tr.patientToImage(p.view.mpr!.center));
        const a = Math.atan2(y - c[1], x - c[0]);
        const mirror = p.view.flipH !== p.view.flipV ? -1 : 1;
        ctl.rotateOthers(index, norm(a - g.last) * mirror);
        g.last = a;
        break;
      }
    }
  };

  const onUp = (e: React.PointerEvent) => {
    clearTimeout(longPress.current);
    const had = pointers.current.delete(e.pointerId);
    if (!had) return;
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size > 0) {
      gesture.current = { kind: 'none' };
      return;
    }
    const g = gesture.current;
    const p = live.current;
    gesture.current = { kind: 'none' };
    if (g.kind === 'zoom' || g.kind === 'pan') setCursor('');
    if (loupe.current) {
      loupe.current = null;
      refresh((n) => n + 1);
    }
    if (start.current.button === 2 && !start.current.moved && e.type === 'pointerup') {
      ctl.openMenu(index, e.clientX, e.clientY);
      return;
    }
    if (g.kind !== 'draw') return;
    const item = p.graphics.find((q) => q.id === g.id);
    if (!item) return;
    const [a, b] = [item.pts[0], item.pts[1]].map((q) => tRef.current.toScreen(...q));
    if (g.point === 1 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 4) {
      ctl.commitGraphics(p.graphics.filter((q) => q.id !== g.id), false);
      ctl.select(null);
      return;
    }
    if (item.type === 'angle' && g.point === 1) {
      pendingAngle.current = item.id;
      return;
    }
    pendingAngle.current = null;
    if (p.tool === 'calibrate') ctl.ask({ kind: 'calibrate', x: e.clientX, y: e.clientY, graphic: item });
  };

  const [cursor, setCursor] = useState('');
  const hover = (x: number, y: number) => {
    const g = hitGraphic(x, y, false) ?? (isDrawTool(live.current.tool) ? null : hitRef(x, y, false));
    const next = !g ? '' : g.kind === 'refTurn' ? 'grab' : g.kind === 'handle' ? 'pointer' : 'move';
    setCursor((c) => (c === next ? c : next));
  };

  // Changer d'outil abandonne un angle inachevé.
  useEffect(() => {
    if (pendingAngle.current) {
      const id = pendingAngle.current;
      pendingAngle.current = null;
      ctl.commitGraphics(live.current.graphics.filter((g) => g.id !== id), false);
    }
  }, [props.tool, view.seriesId, view.slice, ctl]);

  useEffect(() => {
    const el = box.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey) {
        const [x, y] = local(e);
        ctl.zoomBy(index, Math.exp(-e.deltaY * 0.01), x - tRef.current.vw / 2, y - tRef.current.vh / 2);
        return;
      }
      // Maj + molette arrive en défilement horizontal selon les systèmes.
      const raw = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      const d = e.deltaMode === 1 ? raw * 30 : raw;
      if (Math.abs(d) >= 60) {
        wheel.current = 0;
        ctl.scroll(index, Math.sign(d) * Math.min(4, Math.max(1, Math.round(Math.abs(d) / 120))), e.shiftKey);
        return;
      }
      wheel.current += d;
      const n = Math.trunc(wheel.current / 16);
      if (n) {
        wheel.current -= n * 16;
        ctl.scroll(index, n, e.shiftKey);
      }
    };
    const stop = (e: Event) => e.preventDefault();
    let last = 1;
    const gestureStart = (e: Event) => {
      e.preventDefault();
      last = 1;
    };
    const gestureChange = (e: Event) => {
      e.preventDefault();
      if (pointers.current.size) return;
      const ge = e as unknown as { scale: number; clientX: number; clientY: number };
      const [x, y] = local(ge);
      ctl.zoomBy(index, ge.scale / last, x - tRef.current.vw / 2, y - tRef.current.vh / 2);
      last = ge.scale;
    };
    // Empêche le défilement automatique de Chrome et Edge au clic molette, et garde le focus
    // dans la boîte de texte que ce même clic vient d'ouvrir.
    const middle = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('button')) e.preventDefault();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchmove', stop, { passive: false });
    el.addEventListener('gesturestart', gestureStart, { passive: false });
    el.addEventListener('gesturechange', gestureChange, { passive: false });
    el.addEventListener('mousedown', middle);
    el.addEventListener('auxclick', middle);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchmove', stop);
      el.removeEventListener('gesturestart', gestureStart);
      el.removeEventListener('gesturechange', gestureChange);
      el.removeEventListener('mousedown', middle);
      el.removeEventListener('auxclick', middle);
    };
  }, [ctl, index]);

  const phys = domain.known ? toPhysical(domain, wl) : null;
  const wlText = phys
    ? `C ${Math.round(phys.c)}  L ${Math.round(phys.w)}`
    : view.wl
    ? `Contraste ${Math.round((255 / wl.w) * 100)} %`
    : '';
  const edges =
    plane.O && plane.oriented
      ? [
          [mul(plane.u, -1), mul(plane.v, -1), plane.u, plane.v],
        ].flatMap(([l, tp, r, b]) => {
          // Lettre placée selon la position réelle du bord après rotation et miroir.
          return [l, tp, r, b].map((d) => {
            const [sx, sy] = t.turn(dot(d, plane.u), dot(d, plane.v));
            return { text: directionLabel(d), side: Math.abs(sx) > Math.abs(sy) ? (sx > 0 ? 'r' : 'l') : sy > 0 ? 'b' : 't' };
          });
        })
      : [];
  const bar = scaleBar(plane, t);
  const slabText = view.slab === 'none' ? null : { mip: 'MIP', minip: 'MinIP', avg: 'Moyenne' }[view.slab];
  const total = s.sliceCount;
  const ratio = total > 1 ? view.slice / (total - 1) : 0;
  const title = s.description.replace(/^S\d+\s*[—\-:_]\s*/i, '').trim() || s.description;
  const compact = size.w < 330;

  const scrub = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.type === 'pointerdown') {
      e.currentTarget.setPointerCapture(e.pointerId);
      ctl.activate(index);
    }
    if (!e.buttons) return;
    const r = e.currentTarget.getBoundingClientRect();
    ctl.goTo(index, Math.round(Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) * (total - 1)));
  };

  return (
    <div
      ref={box}
      data-viewport={index}
      data-active={active || undefined}
      className="vp"
      style={{ cursor: cursor || CURSORS[props.tool] }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onContextMenu={(e) => e.preventDefault()}
      onDoubleClick={(e) => {
        if (!isDrawTool(props.tool) && !(e.target as HTMLElement).closest('button')) ctl.maximize(index);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('text/tpack-series')) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(e) => {
        setDropping(false);
        const id = e.dataTransfer.getData('text/tpack-series');
        if (!id) return;
        e.preventDefault();
        e.stopPropagation();
        props.onDropSeries(index, id);
      }}
    >
      <canvas ref={canvas} />
      {!props.single && <div className={`vp-frame ${active ? 'on' : ''}`} style={props.color ? { borderColor: props.color } : undefined} />}
      {dropping && <div className="vp-drop" />}
      {!inMpr && archive.frames.isBroken(view.seriesId, view.slice) && <div className="vp-broken">Image illisible</div>}
      <ul className="sr" aria-label="Mesures">
        {props.graphics.filter((g) => g.key === graphicKey(view)).map((g) => (
          <li key={g.id}>{graphicLines(g, plane, buffer.current, domain).join(' ; ')}</li>
        ))}
      </ul>

      {props.overlay && (
        <>
          <div className="vp-tl">
            <b>{title}</b>
            {view.mpr && (
              <span style={props.color ? { color: props.color } : undefined}>
                {`MPR ${mprName(view.mpr)}`}
              </span>
            )}
            {view.mpr && !plane.oriented && <span className="vp-warn">{compact ? 'L/R non vérifiés' : 'Côtés L et R non vérifiés'}</span>}
          </div>
          <div className="vp-tr">
            {!view.mpr && (
              <b>
                {view.slice + 1}
                <i>/{total}</i>
              </b>
            )}
            {!compact && !view.mpr && s.pixelSpacing && s.effectiveSliceThickness && total > 1 ? (
              <span>{String(s.effectiveSliceThickness).replace('.', ',')} mm</span>
            ) : null}
            {props.linkBadge && <span className="vp-link">{props.linkBadge}</span>}
          </div>
          <div className="vp-bl">
            <span title={domain.hd ? undefined : 'Image 8 bits : réglage limité à la fenêtre enregistrée'}>
              {wlText}
              {!domain.hd && view.wl && wlText ? <em> 8 bits</em> : null}
            </span>
          </div>
          <div className="vp-br">
            {bar && (
              <div className="vp-bar" style={{ width: bar.px }}>
                {bar.label}
              </div>
            )}
            {plane.mm.kind === 'detector' && !compact && <span>Échelle au détecteur</span>}
            {plane.mm.kind === 'manual' && !compact && <span>Étalonnage manuel</span>}
          </div>
          {edges.map((e) => (
            <div key={e.side} className={`vp-side ${e.side}`}>
              {e.text}
            </div>
          ))}
        </>
      )}

      {(slabText || props.cineFps !== null) && (
        <div className="vp-chips" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          {slabText && (
            <div className="vp-chip">
              <button aria-label="Moins épais" onClick={() => ctl.slab(index, -1)}><Minus /></button>
              <span>
                {slabText} {view.mpr ? `${view.slabMm} mm` : slabStack(model, view)}
              </span>
              <button aria-label="Plus épais" onClick={() => ctl.slab(index, 1)}><Plus /></button>
            </div>
          )}
          {props.cineFps !== null && (
            <div className="vp-chip">
              <button aria-label="Ciné moins vite" onClick={() => props.onCineFps(-1)}><Minus /></button>
              <span>{props.cineFps} im/s</span>
              <button aria-label="Ciné plus vite" onClick={() => props.onCineFps(1)}><Plus /></button>
            </div>
          )}
        </div>
      )}

      {props.volumeProgress !== null && (
        <div className="vp-loading">
          <div style={{ width: `${Math.round(props.volumeProgress * 100)}%` }} />
        </div>
      )}

      {!view.mpr && total > 1 && (
        <div className="vp-scrub" onPointerDown={scrub} onPointerMove={scrub} onPointerUp={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          <div style={{ top: `${ratio * 100}%` }} />
        </div>
      )}
    </div>
  );
});

/** Barre d'espace maintenue : déplacement temporaire. Partagé par toutes les fenêtres. */
export const space = { current: false };

const CURSORS: Record<Tool, string> = {
  pointer: 'default', window: 'ns-resize', zoom: 'zoom-in', pan: 'grab', swivel: 'all-scroll',
  line: 'crosshair', angle: 'crosshair', ellipse: 'crosshair', arrow: 'crosshair', text: 'text', calibrate: 'crosshair',
};
const turnRadius = (s: { w: number; h: number }) => Math.min(s.w, s.h) * 0.36;
/** Nom du plan affiché : « oblique » dès qu'il s'écarte des trois plans standard. */
function mprName(m: NonNullable<View['mpr']>): string {
  if (m.role !== 'free') return PLANE_LABEL[m.role].toLowerCase();
  const p = (['ax', 'cor', 'sag'] as const).find((k) => dot(m.u, PLANE_AXES[k].u) > 0.9999 && dot(m.v, PLANE_AXES[k].v) > 0.9999);
  return p ? PLANE_LABEL[p].toLowerCase() : 'oblique';
}
const norm = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Vecteur écran -> axes image, sans échelle. */
function unturn(t: Transform, x: number, y: number): [number, number] {
  for (let i = 0; i < t.view.rot; i++) [x, y] = [y, -x];
  return [t.view.flipH ? -x : x, t.view.flipV ? -y : y];
}

function segDist(x: number, y: number, a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const k = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a[0] - k * dx, y - a[1] - k * dy);
}

function slabStack(model: PackModel, v: View): string {
  const geo = model.geometry(v.seriesId);
  const g = geo?.step ? Math.hypot(...geo.step) : 0;
  return g ? `${Math.round(v.slabN * g)} mm` : `${v.slabN} coupes`;
}

function scaleBar(p: ShownPlane, t: Transform): { px: number; label: string } | null {
  if (p.mm.kind === 'none' || p.mm.kind === 'detector') return null;
  const pxPerMm = t.s / p.px;
  for (const mm of [100, 50, 20, 10, 5, 2, 1]) {
    if (mm * pxPerMm <= Math.min(140, t.vw * 0.3)) return { px: mm * pxPerMm, label: mm >= 10 ? `${mm / 10} cm` : `${mm} mm` };
  }
  return null;
}
