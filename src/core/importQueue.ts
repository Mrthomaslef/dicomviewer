import { useSyncExternalStore } from 'react';
import { importTPack, listCasesFromIndexedDB, makeThumb } from './caseLibraryDb';
import { dicomToTPack, readDicomExams, sortFiles } from './dicomExam';
import type { LoadedTPackArchive } from './tpackLoader';
import type { FoundFile } from './storageConnectors';

/** Import en cours. Il vit hors des écrans : on peut en changer sans l'arrêter ni perdre sa progression. */
export interface ImportState {
  busy: boolean;
  text: string;
  /** De 0 à 1. Absent : durée encore inconnue. */
  ratio?: number;
  /** Augmente à chaque examen ajouté. */
  added: number;
  /** Examens lus, déjà ouvrables, en cours d'enregistrement. */
  pending: PendingExam[];
}
export interface PendingExam {
  exam: LoadedTPackArchive;
  folder?: string;
  thumb?: string;
  ratio: number;
}

let state: ImportState = { busy: false, text: '', added: 0, pending: [] };
const listeners = new Set<() => void>();
const set = (change: Partial<ImportState>) => {
  state = { ...state, ...change };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useImport = () => useSyncExternalStore(subscribe, () => state);

const files = (n: number) => `${n} fichier${n > 1 ? 's' : ''} illisible${n > 1 ? 's' : ''}`;
const reason = (err: unknown) => (err instanceof Error ? err.message : 'Import impossible');
const keepOpen = (e: BeforeUnloadEvent) => e.preventDefault();

async function run(list: FoundFile[], here: string | undefined): Promise<string[]> {
  const notes: string[] = [];
  set({ text: 'Lecture des fichiers…', ratio: undefined });
  const folderOf = new Map(list.map((x) => [x.file, x.folder]));
  const { tpacks, dicoms } = await sortFiles(list.map((x) => x.file));
  let bad = 0;
  for (let i = 0; i < tpacks.length; i++) {
    const f = tpacks[i];
    set({ text: `Import ${i + 1} sur ${tpacks.length}`, ratio: i / tpacks.length });
    await importTPack(new Uint8Array(await f.arrayBuffer()), f.name, 'local', folderOf.get(f) ?? here).catch(() => bad++);
    set({ added: state.added + 1 });
  }
  if (bad) notes.push(files(bad));
  if (!dicoms.length) {
    if (!tpacks.length) notes.push('Aucun examen dans ces fichiers');
    return notes;
  }
  const found = await readDicomExams(dicoms, false, (r) => set({ text: `Lecture ${Math.round(r * 100)} %`, ratio: r }));
  const known = new Set((await listCasesFromIndexedDB()).map((c) => c.id));
  const fresh = found.filter((x) => !known.has(x.manifest.caseId));
  const images = (x: (typeof fresh)[number]) => x.manifest.series.reduce((n, s) => n + s.sliceCount, 0);
  const total = fresh.reduce((n, x) => n + images(x), 0);
  let before = 0;
  const patch = (exam: LoadedTPackArchive, c: Partial<PendingExam>) =>
    set({ pending: state.pending.map((p) => (p.exam === exam ? { ...p, ...c } : p)) });
  set({ pending: fresh.map((exam) => ({ exam, folder: here, ratio: 0 })) });
  void (async () => {
    for (const exam of fresh) {
      const thumb = await makeThumb(exam).catch(() => undefined);
      patch(exam, { thumb });
    }
  })();
  for (let i = 0; i < fresh.length; i++) {
    const exam = fresh[i];
    const show = (r: number) => {
      const ratio = (before + r * images(exam)) / total;
      set({ text: `Import${fresh.length > 1 ? ` ${i + 1} sur ${fresh.length}` : ''} · ${Math.round(ratio * 100)} %`, ratio });
      patch(exam, { ratio: r });
    };
    try {
      show(0);
      await importTPack(await dicomToTPack(exam, show), exam.manifest.caseId, 'local', here, 'dicom', exam);
      set({ added: state.added + 1 });
    } catch (err) {
      // Un examen abîmé n'empêche pas d'importer les suivants.
      notes.push(reason(err));
    }
    // Pas de fermeture ici : l'examen est peut-être affiché dans le lecteur.
    set({ pending: state.pending.filter((p) => p.exam !== exam) });
    before += images(exam);
  }
  if (!found.length) notes.push('Aucune image DICOM lisible');
  else if (!fresh.length) notes.push('Déjà dans la bibliothèque');
  return notes;
}

let last: Promise<void> = Promise.resolve();
let waiting = 0;
/** Ajoute des fichiers à la bibliothèque. Un second import attend la fin du premier. */
export function importFiles(list: FoundFile[], here?: string): Promise<void> {
  if (!list.length) return Promise.resolve();
  waiting++;
  last = last.then(async () => {
    set({ busy: true });
    // Sur le site, fermer l'onglet couperait l'import : le navigateur demande confirmation.
    if (!window.tpackDesktop) window.addEventListener('beforeunload', keepOpen);
    const notes = await run(list, here).catch((err) => [reason(err)]);
    window.removeEventListener('beforeunload', keepOpen);
    waiting--;
    set({ busy: waiting > 0, pending: [], text: [...new Set(notes)].join(' · '), ratio: undefined });
  });
  return last;
}
