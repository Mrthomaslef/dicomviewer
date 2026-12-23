import { unzipSync } from 'fflate';
import { PedagogicalManifest, SeriesManifest } from '../types/manifest';
import { ParsedDicomSeries, ParsedDicomSlice, UnsupportedCompression, parseDicomFile, parseDicomFiles } from './dicomReader';
import { Frame, FrameStore, LoadedTPackArchive } from './tpackLoader';
import { cleanText } from './identity';
import { jobOf, readInt16, toGray } from './sliceEncoder';
import { NamedJob, writeTPack } from './tpackWriter';

type Progress = (ratio: number) => void;

/** Images lues directement dans les fichiers DICOM, coupe par coupe. */
class DicomFrameStore extends FrameStore {
  private running = new Map<string, Promise<Int16Array | undefined>>();

  constructor(series: Record<string, SeriesManifest>, private slices: Record<string, ParsedDicomSlice[]>) {
    super({}, series);
  }
  protected get hdBudget() {
    return this.budget;
  }
  hd(seriesId: string, idx: number): Int16Array | undefined {
    const hit = this.cachedHd(`${seriesId}|${idx}`);
    if (!hit && !this.isBroken(seriesId, idx)) void this.loadHd(seriesId, idx);
    return hit;
  }
  loadHd(seriesId: string, idx: number): Promise<Int16Array | undefined> {
    const key = `${seriesId}|${idx}`;
    const hit = this.cachedHd(key);
    if (hit) return Promise.resolve(hit);
    let job = this.running.get(key);
    if (!job) {
      job = this.read(seriesId, idx)
        .then((px) => {
          if (px) this.keepHd(key, px);
          return px;
        })
        .catch(() => undefined)
        .then((px) => {
          this.running.delete(key);
          if (px) this.notify();
          else this.markBroken(seriesId, idx);
          return px;
        });
      this.running.set(key, job);
    }
    return job;
  }
  private async read(seriesId: string, idx: number): Promise<Int16Array | undefined> {
    const s = this.slices[seriesId]?.[idx];
    const { slope, intercept } = this.series[seriesId].hd!;
    return s && readInt16(s.file, s.frame, slope, intercept);
  }
  /** Où lire chaque image, pour la conversion. */
  jobs(): NamedJob[] {
    return Object.values(this.series).flatMap((m) =>
      this.slices[m.id].map((s, k) => {
        const name = String(k).padStart(3, '0');
        return {
          job: jobOf(s.file, s.frame, m),
          webp: `${m.availableWindows[0].folderPath}/${name}.webp`,
          bin: `${m.hd!.folderPath}/${name}.bin`,
          label: `Image ${k + 1} de « ${m.description} »`,
        };
      })
    );
  }
  warm(seriesId: string, _win: string, idx: number) {
    return this.loadHd(seriesId, idx);
  }
  /** Version 8 bits (vignettes, export). */
  protected async decode(seriesId: string, win: string, idx: number): Promise<Frame | null> {
    const m = this.series[seriesId];
    const px = await this.loadHd(seriesId, idx);
    if (!px) return null;
    const w = m.availableWindows.find((x) => x.key === win) ?? m.availableWindows[0];
    const gray = toGray(px, { ...m.hd!, windowCenter: w.windowCenter!, windowWidth: w.windowWidth! });
    return { width: m.width, height: m.height, gray };
  }
}

/** Échelle Int16 déduite de l'en-tête : exacte pour des valeurs entières, sinon la plus fine possible. */
function scaleOf(slices: ParsedDicomSlice[]): { slope: number; intercept: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of slices) {
    const max = 2 ** (s.pixelRepresentation === 1 ? s.bitsStored - 1 : s.bitsStored);
    for (const raw of [s.pixelRepresentation === 1 ? -max : 0, max - 1]) {
      const v = raw * s.rescaleSlope + s.rescaleIntercept;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  const whole = slices.every((s) => Number.isInteger(s.rescaleSlope) && Number.isInteger(s.rescaleIntercept));
  // Scanner 16 bits : les densités utiles tiennent toujours dans un Int16.
  if (whole && lo >= -32768 && (hi <= 32767 || slices[0].modality === 'CT')) return { slope: 1, intercept: 0 };
  // Même étalonnage partout : on garde les valeurs brutes, donc sans aucun arrondi.
  const f = slices[0];
  if (f.bitsStored <= 16 && f.photometricInterpretation !== 'RGB' && slices.every((s) => s.rescaleSlope === f.rescaleSlope && s.rescaleIntercept === f.rescaleIntercept)) {
    return { slope: f.rescaleSlope, intercept: f.rescaleIntercept + (f.pixelRepresentation === 1 || f.bitsStored < 16 ? 0 : 32768 * f.rescaleSlope) };
  }
  const slope = Math.max(1e-9, (hi - lo) / 65000);
  return { slope, intercept: lo + 32500 * slope };
}

const round = (v: number, d: number) => Number(v.toFixed(d));

function manifestOf(s: ParsedDicomSeries, id: string, spaces: string[], prefix: string): SeriesManifest {
  const first = s.slices[0];
  const o = first.imageOrientationPatient;
  const oriented =
    o &&
    s.slices.every((x) => x.imagePositionPatient && x.imageOrientationPatient?.every((v, i) => Math.abs(v - o[i]) < 0.002));
  const space = first.frameOfReferenceUID || `seul:${id}`;
  if (oriented && !spaces.includes(space)) spaces.push(space);
  return {
    id,
    description: prefix + s.description,
    modality: s.modality,
    width: s.width,
    height: s.height,
    sliceCount: s.slices.length,
    ...(first.spacingSource === 'none' ? {} : { pixelSpacing: s.pixelSpacing }),
    spacingSource: first.spacingSource,
    ...(oriented ? { orientation: o, frameOfReference: spaces.indexOf(space) } : {}),
    ...(s.slices.length > 1 ? { effectiveSliceThickness: round(s.sliceThickness, 2) } : {}),
    hd: {
      folderPath: `series/${id}/hd`,
      encoding: 'i16-delta-deflate',
      ...scaleOf(s.slices),
      unit: s.modality === 'CT' && (!first.rescaleType || first.rescaleType === 'HU') ? 'HU' : 'signal',
    },
    availableWindows: [
      {
        key: 'default',
        label: `WL ${Math.round(s.defaultWindowCenter)} / WW ${Math.round(s.defaultWindowWidth)}`,
        folderPath: `series/${id}/default`,
        windowCenter: s.defaultWindowCenter,
        windowWidth: Math.max(1, s.defaultWindowWidth),
      },
    ],
    slices: s.slices.map((x, index) => ({
      index,
      zPosition: round(x.zProjection, 2),
      ...(oriented ? { position: x.imagePositionPatient!.map((v) => round(v, 3)) as [number, number, number] } : {}),
    })),
  };
}

async function shortHash(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...d.slice(0, 5)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Identifiant d'un examen dans la bibliothèque : une empreinte, pas l'identifiant DICOM. */
export const examId = async (studyUid: string) => `dicom-${await shortHash(studyUid)}`;

async function toArchive(series: ParsedDicomSeries[], studies: string[]): Promise<LoadedTPackArchive> {
  const spaces: string[] = [];
  const manifests: SeriesManifest[] = [];
  const byId: Record<string, SeriesManifest> = {};
  const slices: Record<string, ParsedDicomSlice[]> = {};
  const seriesMap: LoadedTPackArchive['seriesMap'] = {};
  // Anonymisation : aucun nom de l'en-tête ne survit dans les textes conservés.
  const personal = [...new Set(series.flatMap((s) => s.slices.flatMap((x) => x.personal)))];
  const clean = (t: string) => cleanText(t, personal);
  series.forEach((s, i) => {
    const id = `s${i + 1}`;
    const date = s.slices[0].studyDate;
    // Plusieurs examens du même patient : l'année et le mois suffisent à les distinguer.
    const m = manifestOf({ ...s, description: clean(s.description) || `Série ${i + 1}` }, id, spaces, studies.length > 1 && /^\d{8}$/.test(date) ? `${date.slice(4, 6)}/${date.slice(0, 4)} ` : '');
    manifests.push(m);
    byId[id] = m;
    slices[id] = s.slices;
    seriesMap[id] = { manifest: m };
  });
  const main = series.reduce((a, b) => (b.slices.length > a.slices.length ? b : a)).slices[0];
  const manifest: PedagogicalManifest = {
    formatVersion: '1.1',
    caseId: await examId(studies.join('|')),
    title: clean(main.studyDescription) || clean(series[0].description) || 'Examen',
    modality: main.modality,
    anatomicalRegion: clean(series.find((s) => s.bodyPartExamined)?.bodyPartExamined ?? '') || undefined,
    series: manifests,
  };
  return {
    manifest,
    seriesMap,
    frames: new DicomFrameStore(byId, slices),
    archiveByteSize: series.reduce((n, s) => n + s.totalRawBytes, 0),
    dicom: true,
  };
}

/** Regroupe des fichiers DICOM en examens. `together` : tous les examens du premier patient dans une seule vue. */
export async function readDicomExams(files: File[], together: boolean, onProgress?: Progress): Promise<LoadedTPackArchive[]> {
  const all = await parseDicomFiles(files, (n, t) => onProgress?.(n / t), true);
  if (all.length === 0) return [];
  const probe = all[0].slices[0];
  // Une compression non prise en charge se découvre à la première image : autant le dire tout de suite.
  if (!(await parseDicomFile(probe.file, { frame: probe.frame }))) throw new Error('Images DICOM illisibles');
  const study = (s: ParsedDicomSeries) => s.slices[0].studyInstanceUID;
  if (together) {
    const mine = all.filter((s) => s.slices[0].patientKey === probe.patientKey);
    const recent = [...mine].sort((a, b) => b.slices[0].studyDate.localeCompare(a.slices[0].studyDate));
    return [await toArchive(recent, [...new Set(recent.map(study))])];
  }
  const groups = new Map<string, ParsedDicomSeries[]>();
  for (const s of all) groups.set(study(s), [...(groups.get(study(s)) ?? []), s]);
  return Promise.all([...groups].map(([uid, list]) => toArchive(list, [uid])));
}

/** Fichier .tpack complet, avec les valeurs d'origine. */
export const dicomToTPack = (exam: LoadedTPackArchive, onProgress?: Progress) =>
  writeTPack(exam.manifest, (exam.frames as DicomFrameStore).jobs(), onProgress);

const IGNORED = /^(DICOMDIR|LOCKFILE|VERSION|README.*|AUTORUN.*|Thumbs\.db|\..*)$/i;
const NOT_IMAGES = /\.(txt|html?|xml|json|pdf|exe|dll|inf|ini|jar|css|js|png|jpe?g|gif|ico|docx?|bat|cfg|log)$/i;

/** Trie des fichiers quelconques. Un .zip est ouvert s'il ne s'agit pas d'un .tpack. */
export async function sortFiles(files: File[]): Promise<{ tpacks: File[]; dicoms: File[] }> {
  const tpacks: File[] = [];
  const dicoms: File[] = [];
  const list = files.filter((f) => !IGNORED.test(f.name) && !NOT_IMAGES.test(f.name) && f.size >= 200);
  const unnamed = list.filter((f) => !/\.(tpack|zip|dcm|dicom|ima)$/i.test(f.name));
  const yes = new Set<File>();
  for (let i = 0; i < unnamed.length; i += 32) {
    await Promise.all(unnamed.slice(i, i + 32).map(async (f) => (await isDicom(f)) && yes.add(f)));
  }
  for (const f of list) {
    if (/\.tpack$/i.test(f.name)) tpacks.push(f);
    else if (/\.zip$/i.test(f.name)) {
      const inside = unzipSync(new Uint8Array(await f.arrayBuffer()));
      if (inside['manifest.json']) tpacks.push(f);
      else {
        for (const [path, bytes] of Object.entries(inside)) {
          const name = path.split('/').pop()!;
          if (name && !IGNORED.test(name) && !NOT_IMAGES.test(name) && bytes.length > 200) dicoms.push(new File([bytes as BlobPart], name));
        }
      }
    } else if (/\.(dcm|dicom|ima)$/i.test(f.name) || yes.has(f)) dicoms.push(f);
  }
  return { tpacks, dicoms };
}

async function isDicom(f: File): Promise<boolean> {
  const b = new Uint8Array(await f.slice(0, 132).arrayBuffer());
  if (String.fromCharCode(...b.slice(128, 132)) === 'DICM') return true;
  // Anciens fichiers sans préambule : ils commencent par un groupe 0002 ou 0008.
  return (b[0] === 2 || b[0] === 8) && b[1] === 0 && b[3] === 0;
}

/** Fichiers déposés, dossiers compris. À appeler pendant l'événement de dépôt. */
export function droppedFiles(data: DataTransfer): Promise<File[]> {
  const entries = [...data.items].map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => Boolean(e));
  if (!entries.some((e) => e.isDirectory)) return Promise.resolve([...data.files]);
  const walk = async (e: FileSystemEntry): Promise<File[]> => {
    if (e.isFile) return [await new Promise<File>((ok, no) => (e as FileSystemFileEntry).file(ok, no))];
    const reader = (e as FileSystemDirectoryEntry).createReader();
    const list: FileSystemEntry[] = [];
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (some.length === 0) break;
      list.push(...some);
    }
    return (await Promise.all(list.map(walk))).flat();
  };
  return Promise.all(entries.map(walk)).then((x) => x.flat());
}

export { UnsupportedCompression };
