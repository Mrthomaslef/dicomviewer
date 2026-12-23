import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowUpRight, ChevronDown, Circle, Columns2, Columns3, Contrast, Crosshair, Eye, FlipHorizontal2, FlipVertical2,
  FileText, Focus, GraduationCap, Grid2x2, Keyboard, Layers, Link2, Maximize, Maximize2, MoreHorizontal, MousePointer2, Move,
  Pause, PanelLeft, Play, Rotate3d, RotateCcw, RotateCw, Ruler, Save, Scaling, Spline, Square, Trash2, Type,
  Undo2, Axis3d, X,
} from 'lucide-react';
import { LoadedTPackArchive } from '../core/tpackLoader';
import { IDENTITY_RULE } from '../core/identity';
import { readable } from '../core/aiReport';
import { SeriesManifest } from '../types/manifest';
import { Plane, PLANE_AXES, PLANE_LABEL, Vec3, add, cross, dot, len, mul, rotate, sub, unit } from '../viewer/geometry';
import { Graphic, MprState, PackModel, Tool, Transform, View, distance, graphicKey, isDrawTool, newView, shownPlane } from '../viewer/model';
import { Volume, buildVolume, extentOf, inside } from '../viewer/volume';
import { Shift, back, carry, register } from '../viewer/register';
import { Controller, Viewport, space } from '../viewer/Viewport';
import { ActionId, Bindings, comboOf, defaultBindings, loadBindings, prettyCombo, saveBindings } from '../viewer/shortcuts';
import { presetsOf, savePreset, domainOf } from '../viewer/window';
import { AnnotatedSlice, AskBox, Floating, HelpPanel, TeachingPanel, Thumb, cleanName } from '../viewer/panels';
import { ReportPanel } from '../viewer/ReportPanel';
import '../viewer/viewer.css';

interface TPackViewerProps {
  archive: LoadedTPackArchive;
  /** Intégré dans un site qui affiche déjà le volet clinique : on ne le duplique pas. */
  embedded?: boolean;
}

type GridId = '11' | '12' | '13' | '22' | '23';
/** mpr : un grand plan principal (fenêtre 0) et deux petits. */
type LayoutId = GridId | 'mpr';
const LAYOUTS: Record<GridId, [number, number]> = { '11': [1, 1], '12': [1, 2], '13': [1, 3], '22': [2, 2], '23': [2, 3] };
const MPR_COLORS: Record<Plane, string> = { ax: '#5BC0FF', cor: '#8CE99A', sag: '#FFB454' };
const SLAB_MM = [1, 2, 3, 5, 8, 10, 15, 20, 30, 40, 60, 80, 120];

/** Chaque reconstruction vit dans son onglet ; « Visualisation » garde les images d'origine. */
type ReconKind = 'mpr3' | 'oblique' | 'mip';
interface Tab {
  id: number;
  kind: 'base' | ReconKind;
  seriesId: string;
}
interface Desk {
  views: View[];
  layout: LayoutId;
  active: number;
  maxed: number | null;
  tool: Tool;
}
const BASE = 0;
const TAB_NAME: Record<Tab['kind'], string> = { base: 'Visualisation', mpr3: 'MPR', oblique: 'MPR oblique', mip: 'MIP' };

/**
 * Premier affichage. Une IRM s'ouvre sur ses acquisitions côte à côte, au milieu de chaque pile ;
 * les autres examens, et tous sur téléphone, sur une seule image.
 */
function opening(series: SeriesManifest[]): { layout: GridId; views: View[] } {
  const mri = series.filter((s) => s.modality === 'MR');
  const shown = mri.filter((s) => s.sliceCount > 3).slice(0, 4);
  const phone = Math.min(window.innerWidth, window.innerHeight) < 600;
  if (phone || mri.length * 2 <= series.length || shown.length < 2) return { layout: '11', views: [newView(series[0])] };
  return {
    layout: shown.length === 2 ? '12' : shown.length === 3 ? '13' : '22',
    views: shown.map((s) => ({ ...newView(s), slice: Math.floor(s.sliceCount / 2) })),
  };
}

let nextId = 1;
const ids = new WeakMap<LoadedTPackArchive, number>();
const idOf = (a: LoadedTPackArchive) => {
  if (!ids.has(a)) ids.set(a, nextId++);
  return ids.get(a)!;
};

/** Un lecteur neuf par fichier : aucun réglage ni mesure ne passe d'un cas à l'autre. */
export const TPackViewer: React.FC<TPackViewerProps> = (p) => <Workstation key={idOf(p.archive)} {...p} />;

const Workstation: React.FC<TPackViewerProps> = ({ archive, embedded }) => {
  const model = useMemo(() => new PackModel(archive), [archive]);
  const { series } = model;
  const root = useRef<HTMLDivElement>(null);

  const [first] = useState(() => opening(series));
  const [layout, setLayoutState] = useState<LayoutId>(first.layout);
  const [views, setViewsState] = useState<View[]>(first.views);
  const [active, setActive] = useState(0);
  const [maxed, setMaxed] = useState<number | null>(null);
  const [tool, setTool] = useState<Tool>('pointer');
  const [linked, setLinked] = useState(false);
  const [refLines, setRefLines] = useState(true);
  const [overlay, setOverlay] = useState(true);
  const [showGraphics, setShowGraphics] = useState(true);
  const [showAnnotations, setShowAnnotations] = useState(false);
  const [strip, setStrip] = useState(true);
  const [teaching, setTeaching] = useState(false);
  // Une fois ouvert, le panneau garde son contenu même masqué.
  const [report, setReport] = useState<'none' | 'open' | 'hidden'>('none');
  const [canReport, setCanReport] = useState(false);
  useEffect(() => {
    // Une application plus ancienne ne vérifie pas elle-même la preuve d'anonymisation : pas d'envoi.
    void window.tpackDesktop?.ai?.status().then((s) => setCanReport(s.available && s.rule === IDENTITY_RULE));
  }, []);
  const [revealed, setRevealed] = useState(false);
  const [help, setHelp] = useState(false);
  const [cine, setCine] = useState<number | null>(null);
  const [fps, setFps] = useState(12);
  const [menu, setMenu] = useState<{ i: number; x: number; y: number } | null>(null);
  const [pop, setPop] = useState<{ kind: 'presets' | 'layout' | 'measure'; x: number; y: number } | null>(null);
  const [ask, setAsk] = useState<Parameters<Controller['ask']>[0] | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [graphics, setGraphics] = useState<Graphic[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [bindings, setBindings] = useState<Bindings>(loadBindings);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [, bump] = useState(0);
  const [tabs, setTabs] = useState<Tab[]>([{ id: BASE, kind: 'base', seriesId: series[0].id }]);
  const [tabId, setTabId] = useState(BASE);
  const desks = useRef(new Map<number, Desk>());
  const tabCount = useRef(BASE);
  const volumes = useRef(new Map<string, Volume | Promise<Volume>>());

  // État lisible immédiatement par les gestes et le clavier, sans attendre le rendu.
  const st = useRef({ tabs, tabId, maxed, views, layout, active, linked, graphics, tool, selected, fps });
  Object.assign(st.current, { tabs, tabId, maxed, layout, active, linked, tool, selected, fps });
  const setViews = useCallback((next: View[]) => {
    st.current.views = next;
    setViewsState(next);
  }, []);
  const history = useRef<{ undo: Graphic[][]; redo: Graphic[][] }>({ undo: [], redo: [] });
  const anchors = useRef<View[]>([]);

  const toastTimer = useRef(0);
  const say = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  /* ---------- Volumes ---------- */
  const volKey = useCallback(
    (v: { seriesId: string; windowKey: string }) =>
      archive.frames.hasHd(v.seriesId) ? v.seriesId : `${v.seriesId}|${v.windowKey}`,
    [archive]
  );
  const volumeOf = useCallback(
    (v: View): Volume | null => {
      const x = v.mpr ? volumes.current.get(volKey(v)) : undefined;
      return x && !(x instanceof Promise) ? x : null;
    },
    [volKey]
  );
  /** Volumes attendus par l'utilisateur ; les autres se préparent en silence, sans gêner. */
  const wanted = useRef(new Set<string>());
  const gone = useRef(false);
  const weight = (id: string) => {
    const m = model.manifest(id);
    return m.width * m.height * m.sliceCount * (archive.frames.hasHd(id) ? 2 : 1);
  };
  // Téléphone et tablette : mémoire limitée, seul l'essentiel est préparé.
  const volumeRoom = archive.frames.budget * (archive.frames.budget < 2e8 ? 0.6 : 1.5);
  const ensureVolume = useCallback(
    async (seriesId: string, windowKey: string, quiet = false): Promise<Volume | null> => {
      const key = volKey({ seriesId, windowKey });
      const known = volumes.current.get(key);
      if (known && !(known instanceof Promise)) return known;
      const geo = model.geometry(seriesId);
      if (!geo?.step) return null;
      if (!quiet) {
        wanted.current.add(key);
        setProgress((p) => ({ ...p, [key]: 0 }));
      }
      const work = async (): Promise<Volume | null> => {
        const vol = await buildVolume(
          archive, seriesId, windowKey, geo,
          (r) => wanted.current.has(key) && setProgress((p) => ({ ...p, [key]: r })),
          async () => {
            do {
              if (gone.current) throw new Error('Examen fermé');
              if (wanted.current.has(key)) await new Promise((r) => setTimeout(r));
              else await new Promise<void>((r) => ('requestIdleCallback' in window ? window.requestIdleCallback(() => r(), { timeout: 250 }) : setTimeout(r, 30)));
            } while (wanted.current.size > 0 && !wanted.current.has(key));
          },
          () => (wanted.current.has(key) ? 30 : 8)
        );
        volumes.current.set(key, vol);
        // Libère les plus anciens au-delà de la mémoire prévue, sans jeter ceux qui sont affichés.
        const used = new Set(st.current.views.map(volKey));
        const size = () => [...volumes.current.values()].reduce((n, x) => n + (x instanceof Promise ? 0 : x.data.byteLength), 0);
        for (const [k, x] of [...volumes.current]) {
          if (size() <= volumeRoom) break;
          if (k !== key && !used.has(k) && !(x instanceof Promise)) volumes.current.delete(k);
        }
        return vol;
      };
      const job = (known as Promise<Volume> | undefined) ?? (work() as Promise<Volume>);
      if (!known) volumes.current.set(key, job);
      try {
        return await job;
      } catch {
        if (volumes.current.get(key) === job) volumes.current.delete(key);
        if (!quiet) say('Reconstruction impossible');
        return null;
      } finally {
        if (!quiet) {
          wanted.current.delete(key);
          setProgress(({ [key]: _done, ...rest }) => rest);
        }
        bump((n) => n + 1);
      }
    },
    [archive, model, say, volKey, volumeRoom]
  );
  // Prépare les plans d'avance : fenêtre active, autres fenêtres, puis le reste de l'examen s'il y a la place.
  const shownKeys = views.map((v) => `${v.seriesId}|${v.windowKey}`).join('\n');
  useEffect(() => {
    let stop = false;
    void (async () => {
      const vs = st.current.views;
      const first = vs[st.current.active];
      const list = [first, ...vs, ...series.map((x) => newView(x))].filter((v) => v && !model.whyNoVolume(v.seriesId));
      const seen = new Set<string>();
      let total = 0;
      for (const v of list) {
        const key = volKey(v);
        if (seen.has(key)) continue;
        seen.add(key);
        total += Math.min(weight(v.seriesId), archive.frames.budget * 0.45);
        if (total > volumeRoom) return;
        await ensureVolume(v.seriesId, v.windowKey, true);
        if (stop) return;
      }
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKeys, active, ensureVolume]);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  /* ---------- Synchronisation ---------- */
  const nearest = (z: number[], target: number) => {
    let best = 0;
    for (let i = 1; i < z.length; i++) if (Math.abs(z[i] - target) < Math.abs(z[best] - target)) best = i;
    return best;
  };
  const centerOf = useCallback(
    (v: View): Vec3 => {
      const geo = model.geometry(v.seriesId)!;
      const s = model.manifest(v.seriesId);
      return add(add(geo.positions[v.slice], geo.u, ((s.width - 1) / 2) * geo.sx), geo.v, ((s.height - 1) / 2) * geo.sy);
    },
    [model]
  );
  const sliceAt = useCallback(
    (id: string, p: Vec3): number => {
      const geo = model.geometry(id)!;
      const s = model.manifest(id);
      const mid = add(mul(geo.u, ((s.width - 1) / 2) * geo.sx), geo.v, ((s.height - 1) / 2) * geo.sy);
      const n = unit(cross(geo.u, geo.v));
      return nearest(geo.positions.map((q) => dot(add(q, mid), n)), dot(p, n));
    },
    [model]
  );
  const normalOf = useCallback(
    (v: View): Vec3 => {
      const g = v.mpr ?? model.geometry(v.seriesId)!;
      return unit(cross(g.u, g.v));
    },
    [model]
  );
  const pointOf = useCallback((v: View): Vec3 => v.mpr?.center ?? centerOf(v), [centerOf]);
  /** Recalages entre repères différents : null = essayé sans succès. Les réglages à la main passent avant. */
  const shifts = useRef(new Map<string, Shift | null>());
  const byHand = useRef(new Map<string, Shift>());
  const mirrored = useCallback((a: View, b: View) => a.flipH !== b.flipH && Math.abs(normalOf(a)[0]) < 0.7, [normalOf]);
  /** Passage d'un point de a vers b, s'il est connu. */
  const shiftFor = useCallback(
    (a: View, b: View): (Shift & { exact: boolean }) | null => {
      const ga = model.geometry(a.seriesId);
      const gb = model.geometry(b.seriesId);
      if (!ga || !gb) return null;
      const mirror = mirrored(a, b);
      const hand = byHand.current.get(`${a.seriesId}>${b.seriesId}>${mirror}`);
      if (hand) return { ...hand, exact: false };
      if (ga.space === gb.space) return { d: [0, 0, 0], mirror: false, exact: true };
      const s = shifts.current.get(`${ga.space}>${gb.space}>${mirror}`);
      return s ? { ...s, exact: false } : null;
    },
    [mirrored, model]
  );
  /**
   * Comment la fenêtre j suit la fenêtre i : 3D = même repère, calé = repères superposés,
   * mm = même déplacement, ≈ = même proportion de la pile, faute de position dans le fichier.
   */
  const linkKind = useCallback(
    (a: View, b: View): '3D' | 'calé' | 'mm' | '≈' | null => {
      const ga = model.geometry(a.seriesId);
      const gb = model.geometry(b.seriesId);
      if (a.mpr || b.mpr) {
        // Le MPR 3 plans a sa propre synchronisation.
        if (!ga || !gb || [a, b].some((v) => v.mpr && v.mpr.role !== 'free')) return null;
        if (Math.abs(dot(normalOf(a), normalOf(b))) < 0.9) return null;
      } else if (ga?.oriented && gb?.oriented) {
        if (Math.abs(dot(normalOf(a), normalOf(b))) < 0.9) return null;
      } else {
        const pa = model.plane(a.seriesId);
        const pb = model.plane(b.seriesId);
        if (pa && pb && pa !== pb) return null;
      }
      const s = shiftFor(a, b);
      if (s) return s.exact ? '3D' : 'calé';
      if (a.mpr || b.mpr) return 'mm';
      return model.hasRealZ(a.seriesId) && model.hasRealZ(b.seriesId) ? 'mm' : '≈';
    },
    [model, normalOf, shiftFor]
  );
  const zOf = useCallback((id: string) => model.manifest(id).slices.map((x) => x.zPosition), [model]);
  const follow = useCallback(
    (a: View, ai: number, slice: number, b: View, bi: number): number => {
      const kind = linkKind(a, b);
      const count = model.manifest(b.seriesId).sliceCount;
      if (!kind) return b.slice;
      const shift = shiftFor(a, b);
      if (shift) return sliceAt(b.seriesId, carry(shift, centerOf({ ...a, slice })));
      const a0 = anchors.current[ai]?.slice ?? a.slice;
      const b0 = anchors.current[bi]?.slice ?? b.slice;
      if (kind === 'mm') {
        const za = zOf(a.seriesId);
        const zb = zOf(b.seriesId);
        return nearest(zb, zb[b0] + za[slice] - za[a0]);
      }
      // Sans position dans le fichier : deux séries du même plan couvrent à peu près la même région.
      const ratio = (count - 1) / Math.max(1, model.manifest(a.seriesId).sliceCount - 1);
      return Math.max(0, Math.min(count - 1, Math.round(b0 + (slice - a0) * ratio)));
    },
    [centerOf, linkKind, model, shiftFor, sliceAt, zOf]
  );
  /** Vue b déplacée comme a, quand l'une des deux est un plan recalculé. */
  const followPlane = useCallback(
    (a: View, ai: number, b: View, bi: number): View => {
      const kind = linkKind(a, b);
      if (!kind) return b;
      const n = normalOf(b);
      const from = pointOf(b);
      const shift = shiftFor(a, b);
      const target = shift ? carry(shift, pointOf(a)) : add(pointOf(anchors.current[bi] ?? b), sub(pointOf(a), pointOf(anchors.current[ai] ?? a)));
      if (!b.mpr) return { ...b, slice: sliceAt(b.seriesId, target) };
      const vol = volumeOf(b);
      const c = add(from, n, dot(sub(target, from), n));
      return { ...b, mpr: { ...b.mpr, center: vol ? inside(vol, c) : c } };
    },
    [linkKind, normalOf, pointOf, shiftFor, sliceAt, volumeOf]
  );
  const anchor = useCallback(() => {
    anchors.current = st.current.views;
  }, []);
  /** Point de départ commun quand deux séries voisines couvrent les mêmes positions. */
  const alignTo = useCallback(
    (a: View, b: View): number => {
      const kind = linkKind(a, b);
      const shift = kind && shiftFor(a, b);
      if (shift) return sliceAt(b.seriesId, carry(shift, pointOf(a)));
      if (a.mpr) return b.slice;
      if (kind === '≈') return Math.round((a.slice * (model.manifest(b.seriesId).sliceCount - 1)) / Math.max(1, model.manifest(a.seriesId).sliceCount - 1));
      if (kind === 'mm' && model.manifest(a.seriesId).modality === model.manifest(b.seriesId).modality) {
        const zb = zOf(b.seriesId);
        const z = zOf(a.seriesId)[a.slice];
        if (z >= Math.min(...zb) - 3 && z <= Math.max(...zb) + 3) return nearest(zb, z);
      }
      return b.slice;
    },
    [linkKind, model, pointOf, shiftFor, sliceAt, zOf]
  );
  /** Même échelle en mm et même point anatomique au centre, quel que soit le champ de vue de chaque série. */
  const frameTo = useCallback(
    (a: View, i: number, b: View, j: number): View => {
      const shift = linkKind(a, b) && shiftFor(a, b);
      const sized = (k: number) => {
        const el = root.current?.querySelector<HTMLElement>(`[data-viewport="${k}"]`);
        return el && el.clientWidth > 0 ? ([el.clientWidth, el.clientHeight] as const) : null;
      };
      const [sa, sb] = [sized(i), sized(j)];
      if (!shift || !sa || !sb || (a.mpr && !volumeOf(a)) || (b.mpr && !volumeOf(b))) return b;
      const make = (v: View, [w, h]: readonly [number, number]) => {
        const vol = volumeOf(v);
        return new Transform(shownPlane(model, v, vol), v, w, h, v.mpr && vol ? extentOf(vol) : undefined);
      };
      const ta = make(a, sa);
      if (ta.p.mm.kind !== 'patient' || !ta.p.O) return b;
      const flat = make({ ...b, zoom: 1, panX: 0, panY: 0 }, sb);
      if (flat.p.mm.kind !== 'patient' || !flat.p.O) return b;
      const zoom = Math.max(0.05, Math.min(60, ((ta.s / ta.p.px) * flat.p.px) / flat.s));
      // Droite et gauche d'un même examen : le point symétrique n'est pas connu, seule l'échelle est commune.
      if (mirrored(a, b) && !shift.mirror) return { ...b, zoom };
      const point = carry(shift, ta.imageToPatient(...ta.toImage(sa[0] / 2, sa[1] / 2)));
      const t = make({ ...b, zoom, panX: 0, panY: 0 }, sb);
      const [x, y] = t.toScreen(...t.patientToImage(point));
      return { ...b, zoom, panX: sb[0] / 2 - x, panY: sb[1] / 2 - y };
    },
    [linkKind, mirrored, model, shiftFor, volumeOf]
  );

  /* ---------- Contrôleur commun aux fenêtres ---------- */
  const ctl = useMemo<Controller>(() => {
    const cur = () => st.current.views;
    const inGroup = (v: View) => Boolean(v.mpr && v.mpr.role !== 'free');
    const put = (i: number, f: (v: View) => View) => setViews(cur().map((v, j) => (j === i ? f(v) : v)));
    /** Coupes décalées à la main : ce nouveau calage est gardé pour la suite. */
    const hold = (i: number) => {
      const vs = cur();
      const a = vs[i];
      vs.forEach((b, j) => {
        const s = j !== i && linkKind(a, b) ? shiftFor(a, b) : null;
        if (!s) return;
        const n = normalOf(b);
        const d = add(s.d, n, dot(sub(pointOf(b), carry(s, pointOf(a))), n));
        const next: Shift = { d, mirror: s.mirror };
        const m = a.flipH !== b.flipH && Math.abs(normalOf(a)[0]) < 0.7;
        byHand.current.set(`${a.seriesId}>${b.seriesId}>${m}`, next);
        byHand.current.set(`${b.seriesId}>${a.seriesId}>${m}`, back(next));
      });
      anchor();
    };
    const goTo = (i: number, slice: number, solo = false) => {
      const vs = cur();
      const a = vs[i];
      if (!a || a.mpr) return;
      const target = Math.max(0, Math.min(model.manifest(a.seriesId).sliceCount - 1, slice));
      if (target === a.slice) return;
      const sync = st.current.linked && !solo;
      const moved = { ...a, slice: target };
      setViews(
        vs.map((v, j) => (j === i ? moved : !sync ? v : v.mpr ? followPlane(moved, i, v, j) : { ...v, slice: follow(a, i, target, v, j) }))
      );
      if (st.current.linked && solo) hold(i);
    };
    const moveCenter = (i: number, d: Vec3, solo = false) => {
      const v = cur()[i];
      const vol = v && volumeOf(v);
      if (!v?.mpr || !vol) return;
      const center = inside(vol, add(v.mpr.center, d));
      const moved: View = { ...v, mpr: { ...v.mpr, center } };
      const sync = st.current.linked && !solo;
      setViews(
        cur().map((x, j) =>
          j === i ? moved : x.mpr && inGroup(v) && inGroup(x) ? { ...x, mpr: { ...x.mpr, center } } : sync ? followPlane(moved, i, x, j) : x
        )
      );
      if (st.current.linked && solo) hold(i);
    };
    const promote = (i: number) => {
      if (i > 0) {
        const side = (k: number) => {
          const el = root.current?.querySelector(`[data-viewport="${k}"]`);
          return el ? Math.min(el.clientWidth, el.clientHeight) : 1;
        };
        // Le cadrage suit la taille de la fenêtre.
        const k = side(0) / side(i);
        const vs = [...cur()];
        const [a, b] = [vs[0], vs[i]];
        vs[0] = { ...b, panX: b.panX * k, panY: b.panY * k };
        vs[i] = { ...a, panX: a.panX / k, panY: a.panY / k };
        setViews(vs);
      }
      st.current.active = 0;
      setActive(0);
    };
    const turn = (which: (v: View, j: number) => boolean, axis: Vec3, angle: number) =>
      setViews(
        cur().map((x, j) =>
          x.mpr && which(x, j)
            ? { ...x, mpr: { ...x.mpr, u: unit(rotate(x.mpr.u, axis, angle)), v: unit(rotate(x.mpr.v, axis, angle)) } }
            : x
        )
      );
    return {
      activate: (i) => {
        if (st.current.active !== i) {
          st.current.active = i;
          setActive(i);
        }
      },
      patch: (i, p) => {
        const a = cur()[i];
        const all = 'wl' in p && inGroup(a);
        setViews(cur().map((v, j) => (j === i || (all && inGroup(v)) ? { ...v, ...p } : v)));
      },
      goTo,
      scroll: (i, delta, solo) => {
        const v = cur()[i];
        if (!v) return;
        const vol = volumeOf(v);
        if (v.mpr && vol) {
          const n = unit(cross(v.mpr.u, v.mpr.v));
          moveCenter(i, mul(n, delta * Math.max(vol.fine, Math.min(1, vol.gap))), solo);
        } else goTo(i, v.slice + delta, solo);
      },
      panBy: (i, dx, dy) => {
        const a = cur()[i];
        const moved = { ...a, panX: a.panX + dx, panY: a.panY + dy };
        setViews(
          cur().map((v, j) =>
            j === i ? moved : st.current.linked && linkKind(a, v) ? frameTo(moved, i, { ...v, panX: v.panX + dx, panY: v.panY + dy }, j) : v
          )
        );
      },
      zoomBy: (i, ratio, cx, cy) => {
        const a = cur()[i];
        const f = (v: View): View => {
          const zoom = Math.max(0.2, Math.min(30, v.zoom * ratio));
          const r = zoom / v.zoom;
          return { ...v, zoom, panX: cx - (cx - v.panX) * r, panY: cy - (cy - v.panY) * r };
        };
        const moved = f(a);
        setViews(
          cur().map((v, j) =>
            j === i ? moved : inGroup(a) && inGroup(v) ? f(v) : st.current.linked && linkKind(a, v) ? frameTo(moved, i, f(v), j) : v
          )
        );
      },
      rotatePlane: (i, axis, angle) => {
        const a = cur()[i];
        turn((v, j) => j === i || (inGroup(a) && inGroup(v)), axis, angle);
      },
      rotateOthers: (i, angle) => {
        const m = cur()[i].mpr;
        if (m) turn((v, j) => j !== i && inGroup(v), unit(cross(m.u, m.v)), angle);
      },
      moveCenter,
      commitGraphics: (next, push) => {
        if (push) {
          history.current.undo.push(st.current.graphics);
          if (history.current.undo.length > 100) history.current.undo.shift();
          history.current.redo = [];
        }
        st.current.graphics = next;
        setGraphics(next);
      },
      select: (id) => {
        st.current.selected = id;
        setSelected(id);
      },
      openMenu: (i, x, y) => {
        setPop(null);
        setMenu({ i, x, y });
      },
      // En MPR 3 plans, un petit plan devient d'abord le plan principal.
      maximize: (i) => {
        if (st.current.layout === 'mpr' && i > 0 && st.current.maxed === null) promote(i);
        else setMaxed((m) => (m === null && cur().length > 1 ? i : null));
      },
      promote,
      slab: (i, dir) =>
        put(i, (v) => {
          if (v.mpr) {
            const k = SLAB_MM.findIndex((x) => x >= v.slabMm);
            return { ...v, slabMm: SLAB_MM[Math.max(0, Math.min(SLAB_MM.length - 1, (k < 0 ? SLAB_MM.length - 1 : k) + dir))] };
          }
          return { ...v, slabN: Math.max(2, Math.min(model.manifest(v.seriesId).sliceCount, v.slabN + dir)) };
        }),
      ask: setAsk,
    };
  }, [anchor, follow, followPlane, frameTo, linkKind, model, normalOf, pointOf, setViews, shiftFor, volumeOf]);

  /* ---------- Onglets ---------- */
  const place = useCallback(
    (d: Desk) => {
      Object.assign(st.current, { layout: d.layout, active: d.active, maxed: d.maxed, tool: d.tool });
      setLayoutState(d.layout);
      setActive(d.active);
      setMaxed(d.maxed);
      setTool(d.tool);
      setCine(null);
      setMenu(null);
      setPop(null);
      setSelected(null);
      st.current.selected = null;
      setViews(d.views);
      anchor();
    },
    [anchor, setViews]
  );
  const store = useCallback(() => {
    const { tabId: id, views: v, layout: l, active: a, maxed: m, tool: t } = st.current;
    desks.current.set(id, { views: v, layout: l, active: a, maxed: m, tool: isDrawTool(t) ? 'pointer' : t });
  }, []);
  const updateTabs = useCallback((next: Tab[], id: number) => {
    Object.assign(st.current, { tabs: next, tabId: id });
    setTabs(next);
    setTabId(id);
  }, []);
  const goTab = useCallback(
    (id: number) => {
      if (st.current.tabId === id) return;
      const d = desks.current.get(id);
      if (!d) return;
      store();
      updateTabs(st.current.tabs, id);
      place(d);
      // Un volume libéré entre-temps se recharge.
      for (const v of d.views) if (v.mpr) void ensureVolume(v.seriesId, v.windowKey);
    },
    [ensureVolume, place, store, updateTabs]
  );
  const closeTab = useCallback(
    (id: number) => {
      if (id === BASE) return;
      const list = st.current.tabs;
      const at = list.findIndex((t) => t.id === id);
      const rest = list.filter((t) => t.id !== id);
      if (st.current.tabId === id) goTab((list[at - 1] ?? rest[0]).id);
      desks.current.delete(id);
      updateTabs(rest, st.current.tabId);
    },
    [goTab, updateTabs]
  );
  const kindNow = () => st.current.tabs.find((t) => t.id === st.current.tabId)!.kind;

  /* ---------- Séries et dispositions ---------- */
  const openRecon = useRef<(kind: ReconKind, from: View, replace?: number) => Promise<void>>(async () => {});
  const showSeries = useCallback(
    (i: number, id: string) => {
      const vs = st.current.views;
      if (vs[i]?.seriesId === id && !vs[i].mpr) return;
      const kind = kindNow();
      if (kind !== 'base') {
        // Dans un onglet de reconstruction, la nouvelle série est reconstruite de la même façon.
        void openRecon.current(kind, { ...newView(model.manifest(id)), slice: Math.floor(model.manifest(id).sliceCount / 2) }, st.current.tabId);
        return;
      }
      let v = newView(model.manifest(id));
      const other = vs.find((x, j) => j !== i && linkKind(x, v));
      if (st.current.linked && other) v = { ...v, slice: alignTo(other, v) };
      setViews(vs.map((x, j) => (j === i ? v : x)));
      setTool((x) => (x === 'swivel' ? 'pointer' : x));
      setCine(null);
      anchor();
    },
    [alignTo, anchor, linkKind, model, setViews]
  );

  const setLayout = useCallback(
    (id: GridId) => {
      const [r, c] = LAYOUTS[id];
      const n = r * c;
      goTab(BASE);
      const vs = st.current.views;
      const next = vs.slice(0, n);
      // Complète avec les séries qui ne sont pas encore affichées, en commençant par le même plan.
      const plane = model.plane(vs[0].seriesId);
      const free = series
        .filter((s) => !next.some((v) => v.seriesId === s.id))
        .sort((a, b) => Number(model.plane(b.id) === plane) - Number(model.plane(a.id) === plane));
      while (next.length < n) {
        let v = newView(free.shift() ?? model.manifest(vs[0].seriesId));
        if (linkKind(next[0], v)) v = { ...v, slice: alignTo(next[0], v) };
        next.push(v);
      }
      setLayoutState(id);
      setMaxed(null);
      if (n === 1) setLinked(false);
      setViews(next);
      const a = Math.min(st.current.active, n - 1);
      st.current.active = a;
      setActive(a);
      anchor();
    },
    [alignTo, anchor, goTab, linkKind, model, series, setViews]
  );

  /* ---------- MPR et MIP ---------- */
  const warnVolume = useCallback(
    (vol: Volume, holes?: boolean) => {
      if (holes) say('Coupes manquantes : ces zones restent noires');
      else if (vol.gap > 2.5) say(`Coupes tous les ${vol.gap.toFixed(1).replace('.', ',')} mm : reconstruction grossière`);
    },
    [say]
  );

  /** Prépare une reconstruction de la vue `from`, dans un nouvel onglet ou à la place de `replace`. */
  openRecon.current = async (kind, from, replace) => {
    const s = model.manifest(from.seriesId);
    const refuse = (why: string) => say(`${TAB_NAME[kind]} indisponible · ${why}`);
    const why = model.whyNoVolume(from.seriesId);
    let desk: Desk;
    const clean: View = { ...newView(s), windowKey: from.windowKey, wl: from.wl, invert: from.invert, slice: from.slice };
    if (kind === 'mip') {
      if (!from.mpr && s.sliceCount < 3) return refuse('Trop peu de coupes');
      const step = model.geometry(s.id)?.step;
      const slabN = Math.max(2, Math.min(s.sliceCount, step ? Math.round(10 / len(step)) : 5));
      desk = { views: [{ ...clean, mpr: from.mpr && { ...from.mpr, role: 'free' }, slab: 'mip', slabN }], layout: '11', active: 0, maxed: null, tool: 'pointer' };
    } else {
      if (why) return refuse(why);
      const origin = st.current.tabId;
      const vol = await ensureVolume(s.id, from.windowKey);
      if (!vol || st.current.tabId !== origin) return;
      const geo = model.geometry(s.id)!;
      const center = from.mpr ? from.mpr.center : centerOf(from);
      if (kind === 'oblique') {
        const axes = from.mpr ? { u: from.mpr.u, v: from.mpr.v } : { u: geo.u, v: geo.v };
        desk = { views: [{ ...clean, slab: from.slab, slabMm: from.slabMm, mpr: { role: 'free', center, ...axes } }], layout: '11', active: 0, maxed: null, tool: 'swivel' };
      } else {
        // Le plan regardé au moment d'ouvrir le MPR devient le plan principal.
        const n = unit(from.mpr ? cross(from.mpr.u, from.mpr.v) : cross(geo.u, geo.v));
        const facing = (p: Plane) => Math.abs(dot(n, cross(PLANE_AXES[p].u, PLANE_AXES[p].v)));
        const main = (['ax', 'cor', 'sag'] as Plane[]).reduce((a, b) => (facing(b) > facing(a) + 1e-6 ? b : a));
        const order = [main, ...(['ax', 'sag', 'cor'] as Plane[]).filter((p) => p !== main)];
        desk = { views: order.map((role) => ({ ...clean, mpr: { role, center, ...PLANE_AXES[role] } })), layout: 'mpr', active: 0, maxed: null, tool: 'pointer' };
      }
      warnVolume(vol, geo.holes);
    }
    store();
    const id = replace ?? ++tabCount.current;
    const tab: Tab = { id, kind, seriesId: s.id };
    updateTabs(replace ? st.current.tabs.map((t) => (t.id === id ? tab : t)) : [...st.current.tabs, tab], id);
    place(desk);
  };
  /** Touche ou menu : ouvre l'onglet, y retourne s'il existe déjà, et depuis cet onglet revient à Visualisation. */
  const toggleRecon = useCallback(
    (kind: ReconKind) => {
      if (kindNow() === kind) return goTab(BASE);
      const v = st.current.views[st.current.active];
      const known = st.current.tabs.find((t) => t.kind === kind && t.seriesId === v.seriesId);
      if (known) goTab(known.id);
      else void openRecon.current(kind, v);
    },
    [goTab]
  );
  const toggleSwivel = useCallback(() => {
    if (kindNow() === 'mpr3') setTool((t) => (t === 'swivel' ? 'pointer' : 'swivel'));
    else toggleRecon('oblique');
  }, [toggleRecon]);
  const toggleMip = useCallback(() => {
    const kind = kindNow();
    // Dans un MPR, le MIP épaissit le plan affiché.
    if (kind === 'mpr3' || kind === 'oblique') slabRef.current('mip');
    else toggleRecon('mip');
  }, [toggleRecon]);
  const slabRef = useRef<(m: View['slab']) => void>(() => {});

  /**
   * Axial, sagittal ou coronal dans la fenêtre active, sans changer de niveau.
   * Le plan d'acquisition s'affiche en images natives, les autres sont recalculés dans le volume.
   * Ne change jamais de série : si le plan ne peut pas être calculé, le lecteur dit pourquoi.
   */
  const planeTicket = useRef(0);
  const showPlane = useCallback(
    async (role: Plane) => {
      const ticket = ++planeTicket.current;
      const i = st.current.active;
      const v = st.current.views[i];
      const pane = st.current.views.findIndex((x) => x.mpr?.role === role);
      if (pane >= 0) {
        setMaxed((m) => (m === null ? null : 0));
        ctl.promote(pane);
        return;
      }
      const square: Partial<View> = { zoom: 1, panX: 0, panY: 0, rot: 0, flipH: false, flipV: false };
      const nativeOf = (x: View) => model.plane(x.seriesId) ?? (model.manifest(x.seriesId).modality === 'CT' ? 'ax' : null);
      const refusal = (x: View) =>
        nativeOf(x) === role ? null : nativeOf(x) ? model.whyNoVolume(x.seriesId) : 'Plan d’acquisition inconnu';
      const why = refusal(v);
      if (why) return say(`${PLANE_LABEL[role]} indisponible · ${why}`);
      // Les fenêtres liées à celle-ci changent de plan avec elle.
      const all = st.current.views.map((x, j) => ({ x, j })).filter(({ x, j }) => j === i || (st.current.linked && linkKind(v, x)));
      const group = all.filter(({ x }) => !refusal(x));
      const tab = st.current.tabId;
      const vols = new Map<number, Volume | null>();
      const missing = group.filter(({ x }) => nativeOf(x) !== role);
      const ready = missing.map(({ x }) => volumes.current.get(volKey(x)));
      // Volumes déjà prêts : le plan change dans l'instant, sans passer par une attente.
      if (ready.every((q) => q && !(q instanceof Promise))) missing.forEach(({ j }, q) => vols.set(j, ready[q] as Volume));
      else {
        const got = await Promise.all(missing.map(({ x }) => ensureVolume(x.seriesId, x.windowKey)));
        missing.forEach(({ j }, q) => vols.set(j, got[q]));
        if (ticket !== planeTicket.current || tab !== st.current.tabId) return;
      }
      const lead = st.current.views[i];
      if (!lead || lead.seriesId !== v.seriesId) return;
      const space = model.geometry(lead.seriesId);
      const changed = new Set(group.map(({ j }) => j));
      setViews(
        st.current.views.map((x, j) => {
          if (!changed.has(j) || x.seriesId !== group.find((q) => q.j === j)!.x.seriesId) return x;
          const g = model.geometry(x.seriesId);
          // Même repère : exactement le même point dans les deux examens. Sinon, chacune garde le sien.
          const link = j !== i ? shiftFor(lead, x) : null;
          const same = Boolean(link);
          const point = link ? carry(link, pointOf(lead)) : pointOf(lead);
          if (nativeOf(x) === role) return x.mpr || same ? { ...x, ...square, mpr: null, slice: g ? sliceAt(x.seriesId, same ? point : pointOf(x)) : x.slice } : x;
          const vol = vols.get(j);
          if (!vol) return x;
          return { ...x, ...square, mpr: { role: 'free', center: inside(vol, same ? point : pointOf(x)), ...PLANE_AXES[role] } };
        })
      );
      anchor();
      setCine((c) => (c !== null && changed.has(c) ? null : c));
      setTool((t) => (t === 'swivel' ? 'pointer' : t));
      const stuck = all.find(({ x }) => refusal(x));
      if (stuck) say(`${PLANE_LABEL[role]} indisponible sur ${model.manifest(stuck.x.seriesId).description} · ${refusal(stuck.x)}`);
      else if (!v.mpr && vols.get(i)) warnVolume(vols.get(i)!, space?.holes);
    },
    [anchor, ctl, ensureVolume, linkKind, model, pointOf, say, setViews, shiftFor, sliceAt, volKey, warnVolume]
  );

  const setSlab = useCallback(
    (mode: View['slab']) => {
      const i = st.current.active;
      const v = st.current.views[i];
      if (v.slab === mode) return ctl.patch(i, { slab: 'none' });
      const count = model.manifest(v.seriesId).sliceCount;
      if (!v.mpr && count < 3) return say('MIP indisponible · Trop peu de coupes');
      const step = model.geometry(v.seriesId)?.step;
      const slabN = v.slab === 'none' && step ? Math.max(2, Math.min(count, Math.round(10 / len(step)))) : Math.min(v.slabN, count);
      ctl.patch(i, { slab: mode, slabN });
    },
    [ctl, model, say]
  );

  slabRef.current = setSlab;

  const applyPreset = useCallback(
    async (slot: number) => {
      const i = st.current.active;
      const v = st.current.views[i];
      const p = presetsOf(archive, model.manifest(v.seriesId), v.windowKey)[slot - 1];
      if (!p) return;
      if (p.missing) return say(`Fenêtre ${p.label.toLowerCase()} indisponible · Densités absentes du fichier`);
      if (v.mpr && p.windowKey !== v.windowKey) await ensureVolume(v.seriesId, p.windowKey);
      ctl.patch(i, { windowKey: p.windowKey, wl: p.wl });
    },
    [archive, ctl, ensureVolume, model, say]
  );

  /* ---------- Cas pédagogique ---------- */
  const annotated = useMemo<AnnotatedSlice[]>(
    () =>
      series.flatMap((s) =>
        s.slices.flatMap((sl, k) => (sl.annotations ?? []).map((a) => ({ seriesId: s.id, slice: k, label: a.label || 'Annotation' })))
      ),
    [series]
  );
  const keySlice = archive.manifest.keySliceIndex ?? annotated[0]?.slice ?? Math.floor(series[0].sliceCount / 2);
  const showAt = useCallback(
    (seriesId: string, slice: number, windowKey?: string) => {
      goTab(BASE);
      // Série déjà affichée : on l'utilise là où elle est.
      const there = st.current.views.findIndex((v) => v.seriesId === seriesId && !v.mpr);
      if (there >= 0) ctl.activate(there);
      if (st.current.maxed !== null) setMaxed(st.current.active);
      const i = st.current.active;
      const s = model.manifest(seriesId);
      const cur = st.current.views[i];
      if (cur.seriesId !== seriesId || cur.mpr) showSeries(i, seriesId);
      const k = st.current.active;
      const p: Partial<View> = {};
      if (windowKey && s.availableWindows.some((w) => w.key === windowKey)) Object.assign(p, { windowKey, wl: null });
      ctl.patch(k, p);
      ctl.goTo(k, Math.max(0, Math.min(s.sliceCount - 1, slice)));
    },
    [ctl, goTab, model, showSeries]
  );
  const goKeySlice = useCallback(
    () => showAt((annotated.find((a) => a.slice === keySlice) ?? annotated[0])?.seriesId ?? series[0].id, keySlice, archive.manifest.keyWindowKey),
    [annotated, archive, keySlice, series, showAt]
  );

  const reset = useCallback(() => {
    const i = st.current.active;
    const v = st.current.views[i];
    const clean: Partial<View> = { zoom: 1, panX: 0, panY: 0, rot: 0, flipH: false, flipV: false, invert: false, wl: null, slab: kindNow() === 'mip' ? 'mip' : 'none' };
    if (v.mpr) {
      const geo = model.geometry(v.seriesId)!;
      const vol = volumeOf(v);
      setViews(
        st.current.views.map((x, j) => {
          if (!x.mpr || (j !== i && (v.mpr!.role === 'free' || x.mpr.role === 'free'))) return x;
          const axes = x.mpr.role === 'free' ? { u: geo.u, v: geo.v } : PLANE_AXES[x.mpr.role];
          return { ...x, ...clean, mpr: { ...x.mpr, ...axes, center: vol?.center ?? x.mpr.center } };
        })
      );
    } else ctl.patch(i, clean);
  }, [ctl, model, setViews, volumeOf]);

  const removeGraphics = useCallback(
    (all: boolean) => {
      const { graphics: g, selected } = st.current;
      // Rien de sélectionné : le dernier tracé visible dans la fenêtre active.
      const v = st.current.views[st.current.active];
      const id = selected ?? g.filter((x) => x.key === graphicKey(v)).pop()?.id;
      if (!all && !id) return;
      const next = all ? [] : g.filter((x) => x.id !== id);
      if (next.length !== g.length) ctl.commitGraphics(next, true);
      ctl.select(null);
    },
    [ctl]
  );

  const pickTool = useCallback(
    (t: Tool) => {
      setPop(null);
      setTool((c) => (c === t && t !== 'pointer' ? 'pointer' : t));
      if (isDrawTool(t)) setShowGraphics(true);
    },
    []
  );

  const toggleLink = useCallback(() => {
    if (st.current.linked) {
      setLinked(false);
      byHand.current.clear();
      return;
    }
    goTab(BASE);
    if (st.current.views.length < 2) {
      setLayout('12');
    }
    const vs = st.current.views;
    const a = vs[st.current.active];
    if (vs.length > 1 && !vs.some((v, j) => j !== st.current.active && linkKind(a, v))) {
      say('Plans différents : seules les lignes de repère sont utilisables');
      return;
    }
    anchor();
    setViews(
      vs.map((v, j) => (j === st.current.active ? v : v.mpr ? (shiftFor(a, v) ? followPlane(a, st.current.active, v, j) : v) : { ...v, slice: alignTo(a, v) }))
    );
    anchor();
    setLinked(true);
  }, [alignTo, anchor, followPlane, goTab, linkKind, say, setLayout, setViews, shiftFor]);

  /* Séries liées : recale ce qui n'a pas de repère commun, puis met coupes, échelle et cadrage en accord. */
  const linkKeys = linked ? views.map((v) => `${v.seriesId}|${v.flipH}|${v.mpr?.role ?? ''}`).join('\n') : '';
  const lastKeys = useRef<string[]>([]);
  const [aligning, setAligning] = useState(false);
  useEffect(() => {
    const keys = linkKeys ? linkKeys.split('\n') : [];
    const before = lastKeys.current;
    lastKeys.current = keys;
    if (keys.length < 2) return;
    let stop = false;
    // La fenêtre qui n'a pas changé sert de référence.
    const same = keys.map((k, i) => before[i] === k);
    const lead = same[st.current.active] || !same.includes(true) ? st.current.active : same.indexOf(true);
    const agree = () => {
      const vs = st.current.views;
      const a = vs[lead];
      if (stop || !a) return;
      setViews(
        vs.map((b, j) => {
          if (j === lead || !linkKind(a, b)) return b;
          const moved = shiftFor(a, b) ? (b.mpr ? followPlane(a, lead, b, j) : { ...b, slice: alignTo(a, b) }) : b;
          return frameTo(a, lead, moved, j);
        })
      );
      anchor();
    };
    void (async () => {
      // La disposition vient peut-être de changer : la taille des fenêtres doit être connue.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      agree();
      let fresh = 0;
      let failed = false;
      for (let j = 0; j < keys.length && !stop; j++) {
        const [a, b] = [st.current.views[lead], st.current.views[j]];
        if (j === lead || !a || !b || !linkKind(a, b) || shiftFor(a, b)) continue;
        const ga = model.geometry(a.seriesId);
        const gb = model.geometry(b.seriesId);
        if (!ga || !gb) continue;
        // Anciens fichiers sans orientation : mêmes positions et même modalité = même examen, déjà en accord.
        const [za, zb] = [zOf(a.seriesId), zOf(b.seriesId)];
        const overlap = Math.min(Math.max(...za), Math.max(...zb)) - Math.max(Math.min(...za), Math.min(...zb));
        if (!ga.oriented && !gb.oriented && overlap > 0 && model.manifest(a.seriesId).modality === model.manifest(b.seriesId).modality) continue;
        const m = mirrored(a, b);
        const key = `${ga.space}>${gb.space}>${m}`;
        if (!shifts.current.has(key)) {
          setAligning(true);
          const s = await register(archive, a.seriesId, ga, b.seriesId, gb, m).catch(() => null);
          shifts.current.set(key, s);
          shifts.current.set(`${gb.space}>${ga.space}>${m}`, s && back(s));
          if (stop) break;
          if (s) fresh++;
          else failed = true;
        }
      }
      setAligning(false);
      if (stop) return;
      if (fresh) agree();
      if (failed) say('Recalage automatique impossible · Maj + molette pour caler une série');
      else if (fresh) say('Examens recalés sur l’anatomie');
    })();
    return () => {
      stop = true;
      setAligning(false);
    };
  }, [linkKeys, alignTo, anchor, archive, followPlane, frameTo, linkKind, mirrored, model, say, setViews, shiftFor, zOf]);

  const oneToOne = useCallback(() => {
    const i = st.current.active;
    const v = st.current.views[i];
    const el = root.current!.querySelector(`[data-viewport="${i}"]`)!;
    const p = shownPlane(model, v, volumeOf(v));
    const odd = v.rot % 2 === 1;
    const h = p.H * (p.py / p.px);
    const fit = Math.min(el.clientWidth / (odd ? h : p.W), el.clientHeight / (odd ? p.W : h));
    ctl.patch(i, { zoom: 1 / (window.devicePixelRatio || 1) / fit, panX: 0, panY: 0 });
  }, [ctl, model, volumeOf]);

  const fullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (root.current?.requestFullscreen) root.current.requestFullscreen().catch(() => say('Plein écran indisponible ici'));
    else say('Plein écran indisponible sur cet appareil');
  }, [say]);

  const run = useCallback(
    (id: ActionId) => {
      const i = st.current.active;
      const v = st.current.views[i];
      const count = model.manifest(v.seriesId).sliceCount;
      const order = series.map((s) => s.id);
      const step = (d: number) => {
        // Dans un onglet de reconstruction, saute les séries qui ne s'y prêtent pas.
        const kind = kindNow();
        const fits = (s: string) =>
          kind === 'base' || (kind === 'mip' ? model.manifest(s).sliceCount > 2 : !model.whyNoVolume(s));
        let k = order.indexOf(v.seriesId);
        do k = (k + d + order.length) % order.length;
        while (!fits(order[k]) && order[k] !== v.seriesId);
        if (order[k] !== v.seriesId) showSeries(i, order[k]);
      };
      const moveHistory = (from: 'undo' | 'redo', to: 'undo' | 'redo') => {
        const h = history.current;
        let g = h[from].pop();
        while (g && g === st.current.graphics) g = h[from].pop();
        if (!g) return;
        h[to].push(st.current.graphics);
        ctl.commitGraphics(g, false);
        ctl.select(null);
      };
      switch (id) {
        case 'preset1': return void applyPreset(1);
        case 'preset2': return void applyPreset(2);
        case 'preset3': return void applyPreset(3);
        case 'preset4': return void applyPreset(4);
        case 'planeAx': return void showPlane('ax');
        case 'planeSag': return void showPlane('sag');
        case 'planeCor': return void showPlane('cor');
        case 'mprSwivel': return toggleSwivel();
        case 'mpr3': return toggleRecon('mpr3');
        case 'mip': return toggleMip();
        case 'slabUp': return v.slab !== 'none' ? ctl.slab(i, 1) : undefined;
        case 'slabDown': return v.slab !== 'none' ? ctl.slab(i, -1) : undefined;
        case 'pointer': case 'window': case 'zoom': case 'pan': case 'line': case 'angle': case 'ellipse':
        case 'arrow': case 'text': case 'calibrate': return pickTool(id);
        case 'undo': return moveHistory('undo', 'redo');
        case 'redo': return moveHistory('redo', 'undo');
        case 'delete': return removeGraphics(false);
        case 'graphics': return setShowGraphics((x) => !x);
        case 'next': return ctl.scroll(i, 1);
        case 'prev': return ctl.scroll(i, -1);
        case 'next10': return ctl.scroll(i, 10);
        case 'prev10': return ctl.scroll(i, -10);
        case 'first': return ctl.goTo(i, 0);
        case 'last': return ctl.goTo(i, count - 1);
        case 'cine': return count > 1 && !v.mpr ? setCine((c) => (c === null ? i : null)) : undefined;
        case 'keySlice': return goKeySlice();
        case 'nextSeries': return step(1);
        case 'prevSeries': return step(-1);
        case 'nextView': return ctl.activate((i + 1) % st.current.views.length);
        case 'maximize': return ctl.maximize(i);
        case 'fullscreen': return fullscreen();
        case 'layout11': return setLayout('11');
        case 'layout12': return setLayout('12');
        case 'layout13': return setLayout('13');
        case 'layout22': return setLayout('22');
        case 'layout23': return setLayout('23');
        case 'link': return toggleLink();
        case 'unlink': return setLinked(false);
        case 'refLines': return setRefLines((x) => !x);
        case 'reset': return reset();
        case 'fit': return ctl.patch(i, { zoom: 1, panX: 0, panY: 0 });
        case 'oneToOne': return oneToOne();
        case 'invert': return ctl.patch(i, { invert: !v.invert });
        // Miroirs exprimés à l'écran, même après une rotation.
        case 'flipH': return ctl.patch(i, v.rot % 2 ? { flipV: !v.flipV } : { flipH: !v.flipH });
        case 'flipV': return ctl.patch(i, v.rot % 2 ? { flipH: !v.flipH } : { flipV: !v.flipV });
        case 'rotR': return ctl.patch(i, { rot: (v.rot + 1) % 4 });
        case 'rotL': return ctl.patch(i, { rot: (v.rot + 3) % 4 });
        case 'overlay': return setOverlay((x) => !x);
        case 'strip': return setStrip((x) => !x);
        case 'teaching':
          if (embedded) return;
          setReport((r) => (r === 'open' ? 'hidden' : r));
          return setTeaching((x) => !x);
        case 'report':
          if (!canReport) return say('Pré-compte rendu : dans l’application à jour, avec Claude Code installé');
          setTeaching(false);
          return setReport((r) => (r === 'open' ? 'hidden' : 'open'));
        case 'annotations': return setShowAnnotations((x) => !x);
        case 'help': return setHelp((x) => !x);
      }
    },
    [applyPreset, ctl, embedded, fullscreen, goKeySlice, model, oneToOne, pickTool, removeGraphics, reset, series,
      setLayout, showPlane, showSeries, toggleLink, toggleMip, toggleRecon, toggleSwivel, canReport]
  );

  /* ---------- Clavier ---------- */
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return;
      if (e.key === 'Escape') {
        if (menu || pop || help) {
          setMenu(null);
          setPop(null);
          setHelp(false);
        } else {
          setTool('pointer');
          ctl.select(null);
        }
        return;
      }
      if (ask) return;
      if (e.code === 'Space' && !e.altKey) {
        e.preventDefault();
        space.current = true;
        return;
      }
      const combo = comboOf(e);
      if (!combo) return;
      const hit = (Object.keys(bindings) as ActionId[]).find((id) => bindings[id].includes(combo));
      if (!hit || (help && hit !== 'help')) return;
      e.preventDefault();
      if (e.repeat && !['next', 'prev', 'next10', 'prev10', 'slabUp', 'slabDown', 'undo', 'redo'].includes(hit)) return;
      setMenu(null);
      setPop(null);
      run(hit);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') space.current = false;
    };
    const blur = () => {
      space.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [ask, bindings, ctl, help, menu, pop, run]);

  /* ---------- Ciné ---------- */
  useEffect(() => {
    if (cine === null) return;
    const id = setInterval(() => {
      const v = st.current.views[cine];
      if (!v || v.mpr) return setCine(null);
      const n = model.manifest(v.seriesId).sliceCount;
      const next = (v.slice + 1) % n;
      const ready = archive.frames.hasHd(v.seriesId) ? archive.frames.hd(v.seriesId, next) : archive.frames.peek(v.seriesId, v.windowKey, next);
      if (ready || archive.frames.isBroken(v.seriesId, next)) ctl.goTo(cine, next);
      else void archive.frames.warm(v.seriesId, v.windowKey, next);
    }, 1000 / fps);
    return () => clearInterval(id);
  }, [archive, cine, ctl, fps, model]);

  /* ---------- Pont avec TPack Cases (inchangé) ---------- */
  const activeView = views[Math.min(active, views.length - 1)];
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const d = event.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'TPACK_GOTO') {
        const v = st.current.views[st.current.active];
        const id = typeof d.seriesId === 'string' && archive.seriesMap[d.seriesId] ? d.seriesId : v.seriesId;
        showAt(id, typeof d.sliceIndex === 'number' ? d.sliceIndex : id === v.seriesId ? v.slice : 0, typeof d.windowKey === 'string' ? d.windowKey : undefined);
        if (typeof d.showAnnotations === 'boolean') setShowAnnotations(d.showAnnotations);
      } else if (d.type === 'TPACK_RESET_VIEW') reset();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [archive, reset, showAt]);
  useEffect(() => {
    if (window.parent === window) return;
    window.parent.postMessage(
      {
        type: 'TPACK_VIEWER_STATE',
        caseId: archive.manifest.caseId,
        seriesId: activeView.seriesId,
        windowKey: activeView.windowKey,
        sliceIndex: activeView.slice,
        sliceCount: model.manifest(activeView.seriesId).sliceCount,
      },
      '*'
    );
  }, [archive, activeView, model]);
  useEffect(() => window.focus(), []);

  /* ---------- Rendu ---------- */
  const key = (id: ActionId) => (bindings[id][0] ? prettyCombo(bindings[id][0]) : '');
  const tip = (text: string, id?: ActionId) => (id && key(id) ? `${text} (${key(id)})` : text);
  const changeBindings = useCallback((b: Bindings | null) => {
    saveBindings(b);
    setBindings(b ?? defaultBindings());
  }, []);
  const isMpr = layout === 'mpr' && maxed === null;
  const [rows, cols] = maxed !== null ? [1, 1] : layout === 'mpr' ? [2, 2] : LAYOUTS[layout];
  const groupOn = views.some((v) => v.mpr && v.mpr.role !== 'free');
  const kind = tabs.find((t) => t.id === tabId)!.kind;
  const presets = presetsOf(archive, model.manifest(activeView.seriesId), activeView.windowKey);
  const measuring = isDrawTool(tool);
  const openPop = (kind: 'presets' | 'layout' | 'measure') => (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const below = r.bottom + 6;
    setPop((p) => (p?.kind === kind ? null : { kind, x: r.left - 4, y: below > window.innerHeight - 90 ? r.top - 260 : below }));
  };
  const btn = (on: boolean, id: ActionId, text: string, icon: React.ReactNode, extra = '') => (
    <button type="button" className={`tb ${on ? 'on' : ''} ${extra}`} title={tip(text, id)} aria-label={text} aria-pressed={on} data-act={id} onClick={() => run(id)}>
      {icon}
    </button>
  );
  const item = (id: ActionId, text: string, icon: React.ReactNode, on = false, off = false) => (
    <button type="button" disabled={off} className={on ? 'on' : ''} data-act={id} onClick={() => { setMenu(null); setPop(null); run(id); }}>
      {icon}
      <span>{text}</span>
      <kbd>{key(id)}</kbd>
    </button>
  );
  const why = model.whyNoVolume(activeView.seriesId);

  return (
    <div
      ref={root}
      className={`ws ${strip && series.length > 1 ? 'with-strip' : ''}`}
      data-no-ptr
      onClickCapture={(e) => (e.target as HTMLElement).closest('button')?.blur()}
    >
      <div className={`tabs ${tabs.length > 1 ? 'many' : ''}`} role="tablist" aria-label="Modes">
        {tabs.map((t) => (
          <div key={t.id} className={`tab ${t.id === tabId ? 'on' : ''}`} onAuxClick={(e) => e.button === 1 && closeTab(t.id)}>
            <button type="button" role="tab" aria-selected={t.id === tabId} onClick={() => goTab(t.id)}>
              {TAB_NAME[t.kind]}
              {t.kind !== 'base' && <span>{cleanName(model.manifest(t.seriesId))}</span>}
            </button>
            {t.kind !== 'base' && (
              <button type="button" className="x" aria-label={`Fermer ${TAB_NAME[t.kind]}`} title="Fermer" onClick={() => closeTab(t.id)}><X /></button>
            )}
          </div>
        ))}
      </div>
      <div className="bar" role="toolbar" aria-label="Outils">
        {btn(tool === 'pointer', 'pointer', 'Pointeur', <MousePointer2 />)}
        <div className="split">
          {btn(tool === 'window', 'window', 'Fenêtrage', <Contrast />)}
          <button type="button" className="tb caret" title="Préréglages" aria-label="Préréglages" onClick={openPop('presets')}><ChevronDown /></button>
        </div>
        {btn(tool === 'pan', 'pan', 'Déplacer', <Move />, 'wide')}
        <hr />
        {btn(tool === 'line', 'line', 'Distance', <Ruler />, 'wide')}
        {btn(tool === 'angle', 'angle', 'Angle', <Spline />, 'wide')}
        {btn(tool === 'ellipse', 'ellipse', 'Zone', <Circle />, 'wide')}
        {btn(tool === 'arrow', 'arrow', 'Flèche', <ArrowUpRight />, 'wide')}
        {btn(tool === 'text', 'text', 'Texte', <Type />, 'wide')}
        <button type="button" className={`tb narrow ${measuring ? 'on' : ''}`} aria-label="Mesures" onClick={openPop('measure')}><Ruler /></button>
        <hr />
        {btn(layout === '11', 'layout11', '1 image', <Square />, 'wide')}
        {btn(layout === '12', 'layout12', '2 images', <Columns2 />, 'wide')}
        {btn(layout === '13', 'layout13', '3 images', <Columns3 />, 'wide')}
        {btn(layout === '22', 'layout22', '4 images', <Grid2x2 />, 'wide')}
        <button type="button" className="tb narrow" title="Disposition" aria-label="Disposition" onClick={openPop('layout')}>{layout === '11' ? <Square /> : layout === '22' || layout === '23' || layout === 'mpr' ? <Grid2x2 /> : <Columns2 />}</button>
        {btn(linked, 'link', linked ? 'Délier les séries' : 'Lier les séries', <Link2 />)}
        {btn(activeView.flipH !== activeView.flipV, 'flipH', 'Miroir droite-gauche', <FlipHorizontal2 />)}
        {btn(cine !== null, 'cine', 'Ciné', cine !== null ? <Pause /> : <Play />)}
        <hr />
        {btn(false, 'reset', 'Réinitialiser', <RotateCcw />)}
        <div className="grow" />
        {series.length > 1 && btn(strip, 'strip', 'Séries', <PanelLeft />, 'wide')}
        {btn(false, 'help', 'Raccourcis', <Keyboard />, 'wide')}
        {canReport && btn(report === 'open', 'report', 'Pré-compte rendu', <FileText />, 'teach-btn')}
        {!embedded && btn(teaching, 'teaching', 'Cas et réponse', <GraduationCap />, 'teach-btn')}
        <button type="button" className="tb touch" aria-label="Plus d’outils" onClick={(e) => ctl.openMenu(active, e.clientX, e.clientY)}><MoreHorizontal /></button>
      </div>

      {strip && series.length > 1 && (
        <div className="strip">
          {series.map((s) => (
            <Thumb
              key={s.id}
              archive={archive}
              series={s}
              active={activeView.seriesId === s.id}
              shown={views.some((v) => v.seriesId === s.id)}
              onPick={() => showSeries(st.current.active, s.id)}
            />
          ))}
        </div>
      )}

      <div className={`grid ${isMpr ? 'mpr' : ''}`} style={isMpr ? undefined : { gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0,1fr))` }} data-layout={maxed !== null ? '11' : layout}>
        {views.map((v, i) => {
          if (maxed !== null && maxed !== i) return null;
          const role = v.mpr && v.mpr.role !== 'free' ? v.mpr.role : null;
          const refs = views.flatMap((o, j) => {
            if (j === i || !o) return [];
            const r = o.mpr && o.mpr.role !== 'free' ? o.mpr.role : null;
            if (r) return role ? [{ index: j, view: o, volume: volumeOf(o), color: MPR_COLORS[r], group: true }] : v.mpr || !refLines ? [] : [{ index: j, view: o, volume: volumeOf(o), color: MPR_COLORS[r], group: false }];
            return refLines && !groupOn && j === active ? [{ index: j, view: o, volume: volumeOf(o), color: '#5BC0FF', group: false }] : [];
          });
          const vol = volumeOf(v);
          const kind = linked && i !== active ? linkKind(activeView, v) : null;
          const badge = kind && kind !== '3D' && kind !== 'calé' && aligning ? 'recalage…' : kind;
          return (
            <Viewport
              key={i}
              index={i}
              view={v}
              refs={refs}
              model={model}
              volume={vol}
              volumeProgress={progress[volKey(v)] ?? null}
              active={i === active}
              single={rows * cols === 1}
              tool={tool}
              overlay={overlay}
              showGraphics={showGraphics}
              showAnnotations={showAnnotations}
              graphics={graphics}
              selectedId={selected}
              linkBadge={badge}
              color={role ? MPR_COLORS[role] : null}
              cineFps={cine === i ? fps : null}
              onCineFps={(d) => setFps((f) => Math.max(2, Math.min(40, f + d * (f >= 16 ? 4 : 2))))}
              onDropSeries={(k, id) => { ctl.activate(k); showSeries(k, id); }}
              ctl={ctl}
            />
          );
        })}
      </div>

      {report !== 'none' && (
        <ReportPanel
          archive={archive}
          hidden={report !== 'open'}
          onGoTo={showAt}
          capture={() => {
            const i = st.current.active;
            const v = st.current.views[i];
            const c = root.current?.querySelector<HTMLCanvasElement>(`[data-viewport="${i}"] > canvas`);
            if (!c || c.dataset.ready !== '1') return null;
            const m = model.manifest(v.seriesId);
            if (!readable(m)) return null;
            return { image: c.toDataURL('image/jpeg', 0.9).split(',')[1], label: `S${series.indexOf(m) + 1} · ${v.mpr ? 'plan reconstruit' : v.slice + 1}` };
          }}
          onClose={() => setReport('hidden')}
        />
      )}

      {teaching && !embedded && (
        <TeachingPanel
          archive={archive}
          revealed={revealed}
          keySlice={keySlice}
          annotated={annotated}
          onReveal={(v) => {
            setRevealed(v);
            setShowAnnotations(v);
            if (v) goKeySlice();
          }}
          onKeySlice={goKeySlice}
          onGoTo={(a) => {
            showAt(a.seriesId, a.slice);
            setShowAnnotations(true);
          }}
          onClose={() => setTeaching(false)}
        />
      )}

      {pop && (
        <Floating x={pop.x} y={pop.y} className="menu" onClose={() => setPop(null)}>
          {pop.kind === 'presets' &&
            presets.map((p, k) => (
              <div className="preset" key={k}>
                {item(`preset${k + 1}` as ActionId, p.label, null, !p.missing && activeView.windowKey === p.windowKey && sameWl(activeView.wl, p.wl), p.missing)}
                <button
                  type="button"
                  title={p.custom ? 'Rétablir le préréglage d’origine' : 'Enregistrer le réglage actuel ici'}
                  aria-label={p.custom ? `Rétablir le préréglage ${k + 1}` : `Enregistrer dans le préréglage ${k + 1}`}
                  onClick={() => {
                    const s = model.manifest(activeView.seriesId);
                    savePreset(archive, s, activeView.windowKey, k + 1, p.custom ? null : activeView.wl ?? domainOf(archive, s, activeView.windowKey).base);
                    bump((n) => n + 1);
                  }}
                >
                  {p.custom ? <Undo2 /> : <Save />}
                </button>
              </div>
            ))}
          {pop.kind === 'layout' && (
            <div className="layouts">
              {(Object.keys(LAYOUTS) as GridId[]).map((id) => (
                <button key={id} type="button" className={layout === id ? 'on' : ''} title={tip(`${LAYOUTS[id][0]} × ${LAYOUTS[id][1]}`, `layout${id}` as ActionId)} aria-label={`${LAYOUTS[id][0]} × ${LAYOUTS[id][1]}`} onClick={() => { setPop(null); setLayout(id); }}>
                  <i style={{ gridTemplateColumns: `repeat(${LAYOUTS[id][1]},1fr)`, gridTemplateRows: `repeat(${LAYOUTS[id][0]},1fr)` }}>
                    {Array.from({ length: LAYOUTS[id][0] * LAYOUTS[id][1] }, (_, k) => <b key={k} />)}
                  </i>
                </button>
              ))}
            </div>
          )}
          {pop.kind === 'measure' && (
            <>
              {item('line', 'Distance', <Ruler />, tool === 'line')}
              {item('angle', 'Angle', <Spline />, tool === 'angle')}
              {item('ellipse', 'Zone', <Circle />, tool === 'ellipse')}
              {item('arrow', 'Flèche', <ArrowUpRight />, tool === 'arrow')}
              {item('text', 'Texte', <Type />, tool === 'text')}
              {selected && item('delete', 'Supprimer', <Trash2 />)}
            </>
          )}
        </Floating>
      )}

      {menu && (
        <Floating x={menu.x} y={menu.y} className="menu ctx" onClose={() => setMenu(null)}>
          <div className="icons">
            {([
              ['rotL', 'Rotation à gauche', <RotateCcw key="a" />],
              ['rotR', 'Rotation à droite', <RotateCw key="b" />],
              ['flipH', 'Miroir droite-gauche', <FlipHorizontal2 key="c" />],
              ['flipV', 'Miroir vertical', <FlipVertical2 key="d" />],
              ['invert', 'Inverser', <Contrast key="e" />],
              ['fit', 'Ajuster', <Scaling key="f" />],
              ['oneToOne', 'Pixels 1:1', <span key="g" className="one">1:1</span>],
            ] as [ActionId, string, React.ReactNode][]).map(([id, text, icon]) => (
              <button key={id} type="button" title={tip(text, id)} aria-label={text} data-act={id} onClick={() => { setMenu(null); run(id); }}>{icon}</button>
            ))}
          </div>
          {kind !== 'mpr3' && item('mpr3', 'MPR 3 plans', <Axis3d />, false, Boolean(why))}
          {kind !== 'oblique' && item('mprSwivel', groupOn ? 'Tourner les plans' : 'MPR oblique', <Rotate3d />, groupOn && tool === 'swivel', Boolean(why))}
          <div className="planes">
            {([['planeAx', 'ax'], ['planeSag', 'sag'], ['planeCor', 'cor']] as [ActionId, Plane][]).map(([id, p]) => (
              <button key={p} type="button" title={tip(PLANE_LABEL[p], id)} data-act={id} onClick={() => { setMenu(null); run(id); }}>{PLANE_LABEL[p]}</button>
            ))}
          </div>
          {why && <small>MPR indisponible · {why}</small>}
          {kind !== 'mip' && item('mip', 'MIP', <Layers />, activeView.slab === 'mip')}
          {activeView.slab !== 'none' && (
            <div className="planes">
              {([['mip', 'MIP'], ['minip', 'MinIP'], ['avg', 'Moyenne']] as [View['slab'], string][]).map(([m, l]) => (
                <button key={m} type="button" className={activeView.slab === m ? 'on' : ''} onClick={() => { setMenu(null); if (activeView.slab !== m) setSlab(m); }}>{l}</button>
              ))}
            </div>
          )}
          <hr />
          {views.length > 1 && item('refLines', 'Lignes de repère', <Crosshair />, refLines)}
          {views.length > 1 && item('maximize', maxed === null ? 'Agrandir' : 'Réduire', <Maximize2 />)}
          {item('calibrate', 'Étalonner', <Ruler />, tool === 'calibrate', Boolean(activeView.mpr))}
          {graphics.length > 0 && item('graphics', showGraphics ? 'Masquer les tracés' : 'Afficher les tracés', <Eye />)}
          {graphics.length > 0 && (
            <button type="button" onClick={() => { setMenu(null); removeGraphics(true); }}><Trash2 /><span>Effacer les tracés</span></button>
          )}
          {item('keySlice', 'Coupe clé', <Focus />)}
          {annotated.length > 0 && item('annotations', 'Annotations du cas', <ArrowUpRight />, showAnnotations)}
          {item('overlay', 'Infos sur l’image', <Activity />, overlay)}
          {'requestFullscreen' in document.documentElement && item('fullscreen', 'Plein écran', <Maximize />)}
          <div className="only-touch">{item('undo', 'Annuler le tracé', <Undo2 />)}</div>
          <div className="only-phone">
            {item('reset', 'Réinitialiser', <RotateCcw />)}
            {series.length > 1 && item('strip', 'Bandeau des séries', <PanelLeft />, strip)}
          </div>
        </Floating>
      )}

      {ask && (
        <AskBox
          kind={ask.kind}
          x={ask.x}
          y={ask.y}
          onDone={(value) => {
            const g = ask.graphic;
            setAsk(null);
            setTool('pointer');
            if (ask.kind === 'text') {
              if (value) ctl.commitGraphics([...st.current.graphics, { ...g, text: value }], true);
              return;
            }
            const mm = value ? parseFloat(value.replace(',', '.')) : NaN;
            const v = st.current.views[st.current.active];
            // La ligne d'étalonnage reste affichée comme preuve de la longueur saisie.
            if (mm > 0 && !v.mpr && graphicKey(v) === g.key) {
              const p = shownPlane(model, v, null);
              const px = distance({ ...p, px: 1, py: p.py / p.px }, g.pts[0], g.pts[1]);
              model.setManual(v.seriesId, mm / px);
              setViews([...st.current.views]);
              bump((n) => n + 1);
            } else ctl.commitGraphics(st.current.graphics.filter((x) => x.id !== g.id), false);
          }}
        />
      )}
      {help && <HelpPanel bindings={bindings} onChange={changeBindings} onClose={() => setHelp(false)} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
};

const sameWl = (a: View['wl'], b: View['wl']) =>
  a === b || (a !== null && b !== null && Math.abs(a.c - b.c) < 0.01 && Math.abs(a.w - b.w) < 0.01);
