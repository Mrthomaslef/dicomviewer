import { unzipSync, inflateSync, strFromU8 } from 'fflate';
import { PedagogicalManifest, SeriesManifest } from '../types/manifest';

/** Coupe décodée : 1 octet par pixel (4 fois moins de mémoire qu'un bitmap). */
export interface Frame {
  width: number;
  height: number;
  gray: Uint8Array;
  /** Présent uniquement si l'image source est réellement en couleur. */
  rgba?: Uint8ClampedArray;
}

export interface LoadedSeriesData {
  manifest: SeriesManifest;
}

export interface LoadedTPackArchive {
  manifest: PedagogicalManifest;
  seriesMap: Record<string, LoadedSeriesData>;
  frames: FrameStore;
  archiveByteSize: number;
  rawBytes?: Uint8Array;
  /** Fichiers DICOM lus directement, sans conversion. */
  dicom?: boolean;
}

const isSmallDevice = () =>
  typeof navigator !== 'undefined' &&
  (/iPhone|iPad|Android/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1);

/** Décode les coupes à la demande et garde les plus récentes dans la limite d'un budget mémoire. */
export class FrameStore {
  private cache = new Map<string, Frame>();
  private pending = new Map<string, Promise<Frame | null>>();
  private hdCache = new Map<string, Int16Array>();
  private bytes = 0;
  private hdBytes = 0;
  private listeners = new Set<() => void>();
  private canvas: HTMLCanvasElement | null = null;
  private disposed = false;
  private broken = new Set<string>();
  readonly budget = (isSmallDevice() ? 110 : 420) * 1024 * 1024;

  constructor(
    private files: Record<string, Uint8Array>,
    protected series: Record<string, SeriesManifest>
  ) {}

  private bytesFor(seriesId: string, win: string, idx: number): Uint8Array | undefined {
    const s = this.series[seriesId];
    if (!s) return undefined;
    const w = s.availableWindows.find((x) => x.key === win) || s.availableWindows[0];
    const name = String(s.slices[idx]?.index ?? idx).padStart(3, '0');
    return (
      this.files[`${w.folderPath.replace(/\/+$/, '')}/${name}.webp`] ||
      this.files[`series/${s.id}/${w.key}/${name}.webp`]
    );
  }

  peek(seriesId: string, win: string, idx: number): Frame | undefined {
    const key = `${seriesId}|${win}|${idx}`;
    const f = this.cache.get(key);
    if (f) {
      this.cache.delete(key);
      this.cache.set(key, f);
    }
    return f;
  }

  load(seriesId: string, win: string, idx: number): Promise<Frame | null> {
    const hit = this.peek(seriesId, win, idx);
    if (hit) return Promise.resolve(hit);
    const key = `${seriesId}|${win}|${idx}`;
    const running = this.pending.get(key);
    if (running) return running;
    const job = this.decode(seriesId, win, idx)
      .then((frame) => {
        this.pending.delete(key);
        if (!frame) this.markBroken(seriesId, idx);
        if (frame && !this.disposed) {
          this.cache.set(key, frame);
          this.bytes += frame.gray.byteLength + (frame.rgba?.byteLength ?? 0);
          for (const [k, old] of this.cache) {
            if (this.bytes <= this.budget || k === key) break;
            this.cache.delete(k);
            this.bytes -= old.gray.byteLength + (old.rgba?.byteLength ?? 0);
          }
          this.listeners.forEach((l) => l());
        }
        return frame;
      })
      .catch(() => {
        this.pending.delete(key);
        this.markBroken(seriesId, idx);
        return null;
      });
    this.pending.set(key, job);
    return job;
  }

  protected async decode(seriesId: string, win: string, idx: number): Promise<Frame | null> {
    const bytes = this.bytesFor(seriesId, win, idx);
    if (!bytes) return null;
    const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/webp' }));
    const { width, height } = bmp;
    const canvas = (this.canvas ??= document.createElement('canvas'));
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const d = ctx.getImageData(0, 0, width, height).data;
    const n = width * height;
    const gray = new Uint8Array(n);
    let colored = 0;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      gray[i] = d[j + 1];
      if (Math.abs(d[j] - d[j + 1]) > 24 || Math.abs(d[j + 2] - d[j + 1]) > 24) colored++;
    }
    return { width, height, gray, rgba: colored > 20 ? d : undefined };
  }

  hasHd(seriesId: string): boolean {
    return Boolean(this.series[seriesId]?.hd);
  }

  /** Valeurs d'origine (Int16, avant pente/ordonnée) si le .tpack les contient. */
  hd(seriesId: string, idx: number): Int16Array | undefined {
    const s = this.series[seriesId];
    if (!s?.hd || idx < 0 || idx >= s.sliceCount) return undefined;
    const key = `${seriesId}|${idx}`;
    const hit = this.cachedHd(key);
    if (hit) return hit;
    const raw = this.files[`${s.hd.folderPath}/${String(s.slices[idx].index ?? idx).padStart(3, '0')}.bin`];
    if (!raw) return undefined;
    const out = decodeI16Delta(raw, s.width, s.height);
    this.keepHd(key, out);
    return out;
  }

  /** Comme `hd`, pour les sources qui se lisent en différé. */
  async loadHd(seriesId: string, idx: number): Promise<Int16Array | undefined> {
    return this.hd(seriesId, idx);
  }

  /** Prépare une coupe voisine de celle affichée. */
  async warm(seriesId: string, win: string, idx: number): Promise<unknown> {
    if (!this.hasHd(seriesId)) return this.load(seriesId, win, idx);
    if (this.hdCache.has(`${seriesId}|${idx}`)) return;
    // Décodage sur place : on rend la main entre deux coupes pour que le défilement reste fluide.
    await new Promise((r) => setTimeout(r));
    if (!this.hd(seriesId, idx)) return this.load(seriesId, win, idx);
  }

  /** Image définitivement illisible : à dire, au lieu de laisser la précédente à l'écran. */
  isBroken(seriesId: string, idx: number): boolean {
    return this.broken.has(`${seriesId}|${idx}`);
  }
  protected markBroken(seriesId: string, idx: number) {
    this.broken.add(`${seriesId}|${idx}`);
    this.notify();
  }

  protected notify() {
    if (!this.disposed) this.listeners.forEach((l) => l());
  }

  /** Garde des valeurs d'origine dans la limite du budget. */
  protected keepHd(key: string, out: Int16Array) {
    if (this.disposed || this.hdCache.has(key)) return;
    this.hdCache.set(key, out);
    this.hdBytes += out.byteLength;
    for (const [k, old] of this.hdCache) {
      if (this.hdBytes <= this.hdBudget || k === key) break;
      this.hdCache.delete(k);
      this.hdBytes -= old.byteLength;
    }
  }
  protected cachedHd(key: string): Int16Array | undefined {
    const hit = this.hdCache.get(key);
    if (hit) {
      this.hdCache.delete(key);
      this.hdCache.set(key, hit);
    }
    return hit;
  }
  protected get hdBudget() {
    return this.budget / 2;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  dispose() {
    this.disposed = true;
    this.cache.clear();
    this.hdCache.clear();
    this.listeners.clear();
    this.files = {};
  }
}

/** Décode : deflate( octets bas de tous les deltas, puis octets hauts ). Delta horizontal, ligne par ligne. */
export function decodeI16Delta(raw: Uint8Array, width: number, height: number): Int16Array {
  const n = width * height;
  const b = inflateSync(raw, { out: new Uint8Array(n * 2) });
  const out = new Int16Array(n);
  for (let y = 0; y < height; y++) {
    let prev = y > 0 ? out[(y - 1) * width] : 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      prev = ((prev + (b[i] | (b[n + i] << 8))) << 16) >> 16;
      out[i] = prev;
    }
  }
  return out;
}

export async function loadTPackFromBuffer(
  buffer: ArrayBuffer | Uint8Array,
  keepRawBytes: boolean = false
): Promise<LoadedTPackArchive> {
  const uint8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const files = unzipSync(uint8);

  const manifestEntry = files['manifest.json'];
  if (!manifestEntry) {
    throw new Error('Archive .tpack invalide : fichier manifest.json introuvable.');
  }
  const manifest = JSON.parse(strFromU8(manifestEntry)) as PedagogicalManifest;
  if (!Array.isArray(manifest.series) || manifest.series.length === 0) {
    throw new Error('Archive .tpack invalide : aucune série trouvée dans manifest.json.');
  }

  const seriesMap: Record<string, LoadedSeriesData> = {};
  const byId: Record<string, SeriesManifest> = {};
  for (const s of manifest.series) {
    seriesMap[s.id] = { manifest: s };
    byId[s.id] = s;
  }
  const frames = new FrameStore(files, byId);

  // Un fichier dont la première image est illisible doit échouer tout de suite, pas afficher du noir.
  const first = manifest.series[0];
  if (!(await frames.load(first.id, first.availableWindows[0].key, 0))) {
    throw new Error('Archive .tpack invalide : première image illisible.');
  }

  return {
    manifest,
    seriesMap,
    frames,
    archiveByteSize: uint8.byteLength,
    rawBytes: keepRawBytes ? uint8 : undefined,
  };
}

export async function loadTPackFromFile(file: File): Promise<LoadedTPackArchive> {
  return loadTPackFromBuffer(await file.arrayBuffer(), true);
}

export function disposeLoadedTPack(archive: LoadedTPackArchive | null): void {
  archive?.frames.dispose();
}
