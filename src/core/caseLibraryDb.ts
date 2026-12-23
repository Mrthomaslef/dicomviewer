import { PedagogicalManifest } from '../types/manifest';
import { LoadedTPackArchive, loadTPackFromBuffer } from './tpackLoader';

export interface StoredPedagogicalCase {
  id: string;
  title: string;
  modality: "MR" | "CT" | "RX" | "CR" | "DX" | "XA" | "US";
  anatomicalRegion: string;
  clinicalHistory: string;
  diagnosis?: string;
  question?: string;
  choices?: string[];
  correctChoiceIndex?: number;
  explanation?: string;
  keySliceIndex?: number;
  keyWindowKey?: string;
  createdAt: string;
  byteSize: number;
  source: 'indexeddb' | 'public_catalog' | 'demo';
  origin?: 'local' | 'drive' | 'public';
  tpackUrl?: string;
  tpackBytes?: Uint8Array;
  manifest?: PedagogicalManifest;
  /** Dossier choisi par l'utilisateur. Absent : non classé. */
  folder?: string;
  /** Nom donné par l'utilisateur, conservé quand le fichier est réimporté. */
  customTitle?: string;
  /** Vignette JPEG (data URL). */
  thumb?: string;
  /** Format d'origine. Absent : .tpack. */
  format?: 'dicom' | 'tpack';
}

const DB_NAME = 'tpack_pedagogical_library_v1';
/** Fiches des examens, sans les images : la liste reste rapide quel que soit leur nombre. */
const CASES = 'cases';
/** Fichiers .tpack complets, lus seulement à l'ouverture. */
const FILES = 'files';
const FOLDERS = 'folders';

function openLibraryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      const tx = req.transaction!;
      if (!db.objectStoreNames.contains(CASES)) db.createObjectStore(CASES, { keyPath: 'id' });
      const files = db.createObjectStore(FILES);
      db.createObjectStore(FOLDERS, { keyPath: 'name' });
      if (e.oldVersion !== 1) return;
      // Version 1 : le fichier était dans la fiche. On le déplace, examen par examen.
      tx.objectStore(CASES).openCursor().onsuccess = (ev) => {
        const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (!cursor) return;
        const { tpackBytes, ...card } = cursor.value as StoredPedagogicalCase;
        if (tpackBytes) files.put(tpackBytes, card.id);
        cursor.update(card);
        cursor.continue();
      };
    };
    req.onblocked = () => reject(new Error('Fermez les autres onglets TPack puis réessayez.'));
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  const db = await openLibraryDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      const req = work(tx);
      tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Enregistrement impossible'));
    });
  } finally {
    db.close();
  }
}

/** Vignette : coupe du milieu de la première série qui en a plusieurs. */
export async function makeThumb(archive: LoadedTPackArchive): Promise<string | undefined> {
  const list = archive.manifest.series;
  const s = list.find((x) => x.sliceCount > 3) ?? list[0];
  const f = await archive.frames.load(s.id, s.availableWindows[0].key, Math.floor(s.sliceCount / 2));
  if (!f) return undefined;
  const full = document.createElement('canvas');
  full.width = f.width;
  full.height = f.height;
  const img = new ImageData(f.width, f.height);
  for (let i = 0, j = 0; i < f.gray.length; i++, j += 4) {
    img.data[j] = img.data[j + 1] = img.data[j + 2] = f.gray[i];
    img.data[j + 3] = 255;
  }
  full.getContext('2d')!.putImageData(img, 0, 0);
  const out = document.createElement('canvas');
  out.width = 320;
  out.height = 240;
  const k = Math.max(320 / f.width, 240 / f.height);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(full, (320 - f.width * k) / 2, (240 - f.height * k) / 2, f.width * k, f.height * k);
  return out.toDataURL('image/jpeg', 0.8);
}

export async function saveCaseToIndexedDB(item: StoredPedagogicalCase, opened?: LoadedTPackArchive): Promise<void> {
  const { tpackBytes, ...card } = item;
  const before = await run<StoredPedagogicalCase | undefined>([CASES], 'readonly', (tx) => tx.objectStore(CASES).get(item.id));
  if (tpackBytes) {
    const archive = opened ?? (await loadTPackFromBuffer(tpackBytes));
    card.thumb = await makeThumb(archive).catch(() => undefined);
    if (!opened) archive.frames.dispose();
  }
  // Un examen réimporté garde son dossier et son nom.
  const folder = before?.folder ?? card.folder;
  await run([CASES, FILES, FOLDERS], 'readwrite', (tx) => {
    tx.objectStore(CASES).put({ ...card, folder, customTitle: before?.customTitle ?? card.customTitle, thumb: card.thumb ?? before?.thumb });
    if (tpackBytes) tx.objectStore(FILES).put(tpackBytes, item.id);
    if (folder) tx.objectStore(FOLDERS).put({ name: folder });
  });
}

/** Lit un .tpack et l'ajoute à la bibliothèque. */
export async function importTPack(
  bytes: Uint8Array,
  fileName: string,
  origin: 'local' | 'drive',
  folder?: string,
  format: 'dicom' | 'tpack' = 'tpack',
  /** Même examen déjà ouvert : évite de relire le fichier. */
  opened?: LoadedTPackArchive
): Promise<StoredPedagogicalCase> {
  const exam = opened ?? (await loadTPackFromBuffer(bytes));
  const m = exam.manifest;
  const base = fileName.replace(/\.(tpack|zip)$/i, '');
  const parts = (m.caseId || base).split('-');
  const region = parts.length >= 4 && ['CT', 'MR', 'RX'].includes(parts[0].toUpperCase()) ? parts[1].replace(/_/g, ' ') : '';
  const item: StoredPedagogicalCase = {
    id: m.caseId || base || `CAS-${Date.now()}`,
    title: m.title || base,
    modality: m.modality,
    anatomicalRegion: m.anatomicalRegion || region,
    clinicalHistory: m.clinicalHistory || '',
    diagnosis: m.diagnosis || '',
    keySliceIndex: m.keySliceIndex,
    keyWindowKey: m.keyWindowKey,
    createdAt: new Date().toISOString(),
    byteSize: bytes.byteLength,
    source: 'indexeddb',
    origin,
    folder,
    format,
    tpackBytes: bytes,
    manifest: m,
  };
  await saveCaseToIndexedDB(item, exam).finally(() => opened ?? exam.frames.dispose());
  return item;
}

/** Fiches, du plus récent au plus ancien, sans les fichiers. */
export async function listCasesFromIndexedDB(): Promise<StoredPedagogicalCase[]> {
  try {
    const list = await run<StoredPedagogicalCase[]>([CASES], 'readonly', (tx) => tx.objectStore(CASES).getAll());
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

export async function readCaseFile(id: string): Promise<Uint8Array | null> {
  return (await run<Uint8Array | undefined>([FILES], 'readonly', (tx) => tx.objectStore(FILES).get(id))) ?? null;
}

/** Vignette des examens enregistrés avant l'arrivée des vignettes. */
export async function ensureThumb(id: string): Promise<string | undefined> {
  const bytes = await readCaseFile(id);
  if (!bytes) return undefined;
  const archive = await loadTPackFromBuffer(bytes);
  const thumb = await makeThumb(archive);
  archive.frames.dispose();
  await updateCases([id], { thumb });
  return thumb;
}

export async function updateCases(ids: string[], change: Partial<StoredPedagogicalCase>): Promise<void> {
  await run([CASES], 'readwrite', (tx) => {
    const store = tx.objectStore(CASES);
    for (const id of ids) {
      const req = store.get(id);
      req.onsuccess = () => req.result && store.put({ ...req.result, ...change });
    }
  });
}

export async function deleteCases(ids: string[]): Promise<void> {
  await run([CASES, FILES], 'readwrite', (tx) => {
    for (const id of ids) {
      tx.objectStore(CASES).delete(id);
      tx.objectStore(FILES).delete(id);
    }
  });
}

export async function listFolders(): Promise<string[]> {
  try {
    const all = await run<{ name: string }[]>([FOLDERS], 'readonly', (tx) => tx.objectStore(FOLDERS).getAll());
    return all.map((f) => f.name).sort((a, b) => a.localeCompare(b, 'fr', { numeric: true, sensitivity: 'base' }));
  } catch {
    return [];
  }
}

export async function createFolder(name: string): Promise<void> {
  await run([FOLDERS], 'readwrite', (tx) => {
    tx.objectStore(FOLDERS).put({ name });
  });
}

/** Renomme un dossier, ou le supprime si `to` est absent : ses examens deviennent alors non classés. */
export async function changeFolder(from: string, to?: string): Promise<void> {
  await run([CASES, FOLDERS], 'readwrite', (tx) => {
    tx.objectStore(FOLDERS).delete(from);
    if (to) tx.objectStore(FOLDERS).put({ name: to });
    tx.objectStore(CASES).openCursor().onsuccess = (e) => {
      const cursor = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (!cursor) return;
      if (cursor.value.folder === from) cursor.update({ ...cursor.value, folder: to });
      cursor.continue();
    };
  });
}

export async function fetchPublicCatalogCases(): Promise<StoredPedagogicalCase[]> {
  try {
    const res = await fetch('./cases/catalog.json', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = await res.json();
    if (!Array.isArray(data)) return [];
    return data as StoredPedagogicalCase[];
  } catch {
    return [];
  }
}
