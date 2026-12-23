import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud, Download, FileUp, Folder, FolderInput, FolderPlus, HardDrive, Images, Inbox, MoreVertical, Pencil, RefreshCw,
  Search, Trash2, Upload,
} from 'lucide-react';
import {
  StoredPedagogicalCase, changeFolder, createFolder, deleteCases, ensureThumb, fetchPublicCatalogCases, importTPack,
  listCasesFromIndexedDB, listFolders, readCaseFile, updateCases,
} from '../core/caseLibraryDb';
import { LoadedTPackArchive, loadTPackFromBuffer } from '../core/tpackLoader';
import {
  FoundFile, getSavedDirectoryHandle, readLocalDirectory, loadSavedGoogleDriveConfig, supportsFileSystemAccessApi,
  syncFromGoogleDrive,
} from '../core/storageConnectors';
import { dicomToTPack, droppedFiles, readDicomExams, sortFiles } from '../core/dicomExam';
import { Floating } from '../viewer/panels';
import '../viewer/viewer.css';
import './library.css';

interface CaseLibraryViewProps {
  onOpenArchive: (archive: LoadedTPackArchive) => void;
  refreshTrigger?: number;
}

type Exam = StoredPedagogicalCase;
/** Emplacement affiché : un dossier, ou l'une des deux vues permanentes. */
type Place = { kind: 'all' } | { kind: 'loose' } | { kind: 'folder'; name: string };
type Dialog =
  | { kind: 'folder'; from?: string; ids?: string[] }
  | { kind: 'rename'; exam: Exam }
  | { kind: 'delete'; ids: string[] }
  | { kind: 'drive' };
type Menu = { x: number; y: number } & ({ kind: 'import' } | { kind: 'exam'; exam: Exam } | { kind: 'move'; ids: string[] });

const PLACE_KEY = 'tpack_library_place_v1';
const DRAG = 'text/tpack-exams';
const MODALITY: Record<string, string> = { CT: 'Scanner', MR: 'IRM', RX: 'Radio', CR: 'Radio', DX: 'Radio', XA: 'Radio', US: 'Écho' };
const REGION: Record<string, string> = {
  SHOULDER: 'Épaule', KNEE: 'Genou', HIP: 'Hanche', LEG: 'Jambe', PELVIS: 'Bassin', LSPINE: 'Rachis lombaire', CSPINE: 'Rachis cervical',
  TSPINE: 'Rachis dorsal', SPINE: 'Rachis', WRIST: 'Poignet', HAND: 'Main', ELBOW: 'Coude', ANKLE: 'Cheville', FOOT: 'Pied',
  CHEST: 'Thorax', ABDOMEN: 'Abdomen', HEAD: 'Crâne', THIGH: 'Cuisse', FOREARM: 'Avant-bras', ARM: 'Bras', EXTREMITY: 'Membres', UPPERLOWERLIMB: 'Membres', CHESTWALL: 'Paroi thoracique',
};

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const nameOf = (c: Exam) => c.customTitle || c.title || c.id;
const regionOf = (c: Exam) => {
  const r = (c.anatomicalRegion || '').trim();
  return REGION[r.toUpperCase().replace(/[^A-Z]/g, '')] ?? (r ? r[0].toUpperCase() + r.slice(1) : '');
};
/** Types d'imagerie de l'examen, ex. « Scanner + IRM ». */
const kindsOf = (c: Exam) =>
  [...new Set((c.manifest?.series ?? []).map((s) => MODALITY[s.modality] ?? s.modality).concat(c.manifest ? [] : [MODALITY[c.modality] ?? c.modality]))].join(' + ');
const plural = (n: number, w: string) => `${n} ${w}${n > 1 ? 's' : ''}`;

export const CaseLibraryView: React.FC<CaseLibraryViewProps> = ({ onOpenArchive, refreshTrigger = 0 }) => {
  const [exams, setExams] = useState<Exam[] | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  const [place, setPlaceState] = useState<Place>(() => {
    try {
      return JSON.parse(localStorage.getItem(PLACE_KEY) || '') as Place;
    } catch {
      return { kind: 'all' };
    }
  });
  const [query, setQuery] = useState('');
  const [format, setFormat] = useState<'all' | 'dicom' | 'tpack'>('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<Menu | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [source, setSource] = useState<FileSystemDirectoryHandle | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const directory = useRef<HTMLInputElement>(null);
  const thumbsAsked = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    const [mine, shared, dirs, handle] = await Promise.all([
      listCasesFromIndexedDB(), fetchPublicCatalogCases(), listFolders(), getSavedDirectoryHandle(),
    ]);
    setExams([...mine, ...shared.filter((p) => !mine.some((m) => m.id === p.id))]);
    setFolders(dirs);
    setSource(handle);
    setPlaceState((p) => (p.kind === 'folder' && !dirs.includes(p.name) ? { kind: 'all' } : p));
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh, refreshTrigger]);

  const goTo = (p: Place) => {
    setPlaceState(p);
    setSelected(new Set());
    try {
      localStorage.setItem(PLACE_KEY, JSON.stringify(p));
    } catch {
      // Stockage indisponible.
    }
  };
  const inPlace = useCallback(
    (c: Exam, p: Place) => p.kind === 'all' || (p.kind === 'loose' ? !c.folder : c.folder === p.name),
    []
  );
  const words = plain(query.trim()).split(/\s+/).filter(Boolean);
  // La recherche porte sur toute la bibliothèque, diagnostic et annotations compris.
  const shown = useMemo(
    () =>
      (exams ?? []).filter((c) => {
        if (format !== 'all' && (c.format ?? 'tpack') !== format) return false;
        if (!words.length) return inPlace(c, place);
        const labels = (c.manifest?.series ?? []).flatMap((s) => s.slices.flatMap((x) => (x.annotations ?? []).map((a) => a.label ?? '')));
        const text = plain([nameOf(c), c.id, regionOf(c), kindsOf(c), c.folder, c.clinicalHistory, c.diagnosis, ...labels].join(' '));
        return words.every((w) => text.includes(w));
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [exams, place, query, format, inPlace]
  );

  // Vignettes manquantes : une à la fois, sans bloquer l'affichage.
  useEffect(() => {
    let stop = false;
    void (async () => {
      for (const c of shown) {
        if (stop) return;
        if (c.thumb || c.source !== 'indexeddb' || thumbsAsked.current.has(c.id)) continue;
        thumbsAsked.current.add(c.id);
        const thumb = await ensureThumb(c.id).catch(() => undefined);
        if (thumb) setExams((l) => l && l.map((x) => (x.id === c.id ? { ...x, thumb } : x)));
      }
    })();
    return () => {
      stop = true;
    };
  }, [shown]);

  const importAll = async (list: FoundFile[]) => {
    const here = place.kind === 'folder' ? place.name : undefined;
    const notes: string[] = [];
    try {
      setStatus('Lecture des fichiers…');
      const folderOf = new Map(list.map((x) => [x.file, x.folder]));
      const { tpacks, dicoms } = await sortFiles(list.map((x) => x.file));
      let bad = 0;
      for (let i = 0; i < tpacks.length; i++) {
        const f = tpacks[i];
        setStatus(`Import ${i + 1} sur ${tpacks.length}`);
        await importTPack(new Uint8Array(await f.arrayBuffer()), f.name, 'local', folderOf.get(f) ?? here).catch(() => bad++);
      }
      if (bad) notes.push(`${plural(bad, 'fichier')} illisible${bad > 1 ? 's' : ''}`);
      if (dicoms.length) {
        const found = await readDicomExams(dicoms, false, (r) => setStatus(`Lecture ${Math.round(r * 100)} %`));
        const known = new Set((await listCasesFromIndexedDB()).map((c) => c.id));
        const fresh = found.filter((x) => !known.has(x.manifest.caseId));
        for (let i = 0; i < fresh.length; i++) {
          const bytes = await dicomToTPack(fresh[i], (r) =>
            setStatus(`Import${fresh.length > 1 ? ` ${i + 1} sur ${fresh.length}` : ''} · ${Math.round(r * 100)} %`)
          );
          await importTPack(bytes, fresh[i].manifest.caseId, 'local', here, 'dicom');
          fresh[i].frames.dispose();
          await refresh();
        }
        if (!found.length) notes.push('Aucune image DICOM lisible');
        else if (!fresh.length) notes.push('Déjà dans la bibliothèque');
      } else if (!tpacks.length) notes.push('Aucun examen dans ces fichiers');
    } catch (err) {
      notes.push(err instanceof Error ? err.message : 'Import impossible');
    }
    await refresh();
    setStatus(notes.join(' · ') || null);
  };
  const add = (list: File[]) => {
    if (!list.length) return Promise.resolve();
    return importAll(
      list.map((file) => {
        const path = (file.webkitRelativePath || '').split('/');
        return { file, folder: path.length > 2 ? path[1] : undefined };
      })
    );
  };
  const fromComputer = async (known: FileSystemDirectoryHandle | null) => {
    if (!supportsFileSystemAccessApi()) return directory.current?.click();
    let list: FoundFile[];
    try {
      setStatus('Lecture du dossier…');
      list = await readLocalDirectory(known);
    } catch {
      return setStatus(null); // Sélection annulée.
    }
    await importAll(list);
  };

  const open = async (c: Exam) => {
    try {
      const bytes = c.source === 'indexeddb' ? await readCaseFile(c.id) : null;
      if (bytes) return onOpenArchive(await loadTPackFromBuffer(bytes, true));
      if (!c.tpackUrl) throw new Error();
      onOpenArchive(await loadTPackFromBuffer(await (await fetch(c.tpackUrl)).arrayBuffer(), true));
    } catch {
      setStatus(`« ${nameOf(c)} » ne peut pas être ouvert`);
    }
  };
  const save = async (c: Exam) => {
    const bytes = await readCaseFile(c.id);
    if (!bytes) return;
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${c.id}.tpack`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  const move = async (ids: string[], folder: string | undefined) => {
    setMenu(null);
    if (folder) await createFolder(folder);
    await updateCases(ids, { folder });
    setSelected(new Set());
    await refresh();
  };
  const sortByRegion = async () => {
    const byRegion = new Map<string, string[]>();
    for (const c of (exams ?? []).filter((x) => !x.folder && x.source === 'indexeddb' && regionOf(x))) {
      byRegion.set(regionOf(c), [...(byRegion.get(regionOf(c)) ?? []), c.id]);
    }
    for (const [folder, ids] of byRegion) {
      await createFolder(folder);
      await updateCases(ids, { folder });
    }
    goTo({ kind: 'all' });
    await refresh();
  };

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const dropOn = (key: string, folder: string | undefined) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG)) return;
      e.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver((o) => (o === key ? null : o)),
    onDrop: (e: React.DragEvent) => {
      const ids = e.dataTransfer.getData(DRAG);
      setOver(null);
      if (!ids) return;
      e.preventDefault();
      e.stopPropagation();
      void move(JSON.parse(ids) as string[], folder);
    },
  });

  const count = (p: Place) => (exams ?? []).filter((c) => inPlace(c, p)).length;
  const is = (p: Place) => !words.length && JSON.stringify(p) === JSON.stringify(place);
  const loose = count({ kind: 'loose' });
  const title = words.length ? 'Recherche' : place.kind === 'all' ? 'Tous les examens' : place.kind === 'loose' ? 'Non classés' : place.name;
  const canSort = place.kind === 'loose' && !words.length && shown.some((c) => c.source === 'indexeddb' && regionOf(c));
  const side = (key: string, p: Place, icon: React.ReactNode, label: string, drop?: string | null) => (
    <button key={key} type="button" className={`lib-folder ${is(p) ? 'on' : ''} ${over === key ? 'drop' : ''}`} title={label}
      onClick={() => { setQuery(''); goTo(p); }} {...(drop === undefined ? {} : dropOn(key, drop ?? undefined))}>
      {icon}
      <span>{label}</span>
      <i>{count(p)}</i>
    </button>
  );
  const at = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: r.right - 210, y: r.bottom + 4 };
  };

  return (
    <div className="lib">
      <input ref={files} type="file" multiple className="hidden" onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ''; }} />
      <input
        ref={directory}
        type="file"
        multiple
        // @ts-expect-error webkitdirectory : sélection d'un dossier sur Safari et Firefox
        webkitdirectory="true"
        className="hidden"
        onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ''; }}
      />

      <nav className="lib-side" aria-label="Dossiers">
        {side('all', { kind: 'all' }, <Images />, 'Tous les examens')}
        {(loose > 0 || place.kind === 'loose') && side('loose', { kind: 'loose' }, <Inbox />, 'Non classés', null)}
        <hr />
        {folders.map((f) => side(`f:${f}`, { kind: 'folder', name: f }, <Folder />, f, f))}
        <button type="button" className="lib-folder lib-new" onClick={() => setDialog({ kind: 'folder' })}>
          <FolderPlus />
          <span>Nouveau dossier</span>
        </button>
      </nav>

      <section
        className={`lib-main ${over === 'files' ? 'drop' : ''}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setOver('files');
        }}
        onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node) || setOver(null)}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          e.stopPropagation();
          setOver(null);
          void droppedFiles(e.dataTransfer).then(add);
        }}
      >
        <header className="lib-head">
          <h1>{title}</h1>
          {place.kind === 'folder' && !words.length && (
            <>
              <button type="button" className="lib-icon" title="Renommer le dossier" aria-label="Renommer le dossier" onClick={() => setDialog({ kind: 'folder', from: place.name })}><Pencil /></button>
              <button type="button" className="lib-icon" title="Supprimer le dossier. Ses examens sont conservés." aria-label="Supprimer le dossier"
                onClick={async () => { const n = place.name; const kept = count(place); await changeFolder(n); goTo(kept ? { kind: 'loose' } : { kind: 'all' }); await refresh(); }}><Trash2 /></button>
            </>
          )}
          <div className="lib-format" role="group" aria-label="Format">
            {([['all', 'Tous'], ['dicom', 'DICOM'], ['tpack', 'TPack']] as const).map(([f, l]) => (
              <button key={f} type="button" aria-pressed={format === f} onClick={() => setFormat(f)}>{l}</button>
            ))}
          </div>
          <label className="lib-search">
            <Search />
            <input type="search" value={query} placeholder="Rechercher" aria-label="Rechercher" onChange={(e) => setQuery(e.target.value)} />
          </label>
          <button type="button" className="lib-primary" onClick={(e) => setMenu({ kind: 'import', ...at(e) })}><Upload />Importer</button>
        </header>

        {status && <div className="lib-status" role="status">{status}</div>}
        {selected.size > 0 && (
          <div className="lib-select">
            <span>{plural(selected.size, 'examen')}</span>
            <button type="button" onClick={(e) => setMenu({ kind: 'move', ids: [...selected], ...at(e) })}>Ranger</button>
            <button type="button" onClick={() => setDialog({ kind: 'delete', ids: [...selected] })}>Supprimer</button>
            <button type="button" onClick={() => setSelected(new Set())}>Annuler</button>
          </div>
        )}

        <div className="lib-grid">
          {canSort && loose > 2 && selected.size === 0 && (
            <div className="lib-select" style={{ gridColumn: '1 / -1', margin: 0 }}>
              <span>Créer un dossier par région du corps ?</span>
              <button type="button" onClick={() => void sortByRegion()}>Ranger par région</button>
            </div>
          )}
          {shown.map((c) => (
            <article
              key={c.id}
              className={`lib-card ${selected.has(c.id) ? 'sel' : ''}`}
              data-exam={c.id}
              draggable={c.source === 'indexeddb'}
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG, JSON.stringify(selected.has(c.id) ? [...selected] : [c.id]));
                e.dataTransfer.effectAllowed = 'move';
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ kind: 'exam', exam: c, x: e.clientX, y: e.clientY });
              }}
            >
              <button
                type="button"
                className="lib-open"
                title={nameOf(c)}
                onClick={(e) => ((e.metaKey || e.ctrlKey || selected.size > 0) && c.source === 'indexeddb' ? toggle(c.id) : void open(c))}
              >
                <div className="lib-img">
                  {c.thumb && <img src={c.thumb} alt="" draggable={false} />}
                  <em>{kindsOf(c)}</em>
                </div>
                <b>{nameOf(c)}</b>
                <small>{[(place.kind !== 'folder' || words.length > 0) && c.folder, regionOf(c) !== c.folder && regionOf(c), c.manifest && plural(c.manifest.series.length, 'série')].filter(Boolean).join(' · ')}</small>
              </button>
              {c.source === 'indexeddb' && (
                <button type="button" className="lib-more" aria-label={`Actions pour ${nameOf(c)}`} onClick={(e) => setMenu({ kind: 'exam', exam: c, ...at(e) })}><MoreVertical size={17} /></button>
              )}
            </article>
          ))}
          {exams && shown.length === 0 && (
            <div className="lib-empty">
              {words.length ? <Search /> : <Folder />}
              <p>{words.length ? 'Aucun examen ne correspond' : place.kind === 'folder' ? 'Dossier vide. Glissez-y des examens ou des fichiers.' : format !== 'all' ? 'Aucun examen de ce format' : 'Aucun examen. Glissez ici un dossier DICOM ou des fichiers .tpack.'}</p>
            </div>
          )}
        </div>
      </section>

      {menu && (
        <Floating key={menu.kind} x={menu.x} y={menu.y} className="menu" onClose={() => setMenu(null)}>
          {menu.kind === 'import' && (
            <>
              <button type="button" onClick={() => { setMenu(null); files.current?.click(); }}><FileUp /><span>Fichiers</span></button>
              <button type="button" onClick={() => { setMenu(null); void fromComputer(null); }}><HardDrive /><span>Dossier de l’ordinateur</span></button>
              {source && <button type="button" onClick={() => { setMenu(null); void fromComputer(source); }}><RefreshCw /><span>Actualiser « {source.name} »</span></button>}
              <button type="button" onClick={() => { setMenu(null); setDialog({ kind: 'drive' }); }}><Cloud /><span>Google Drive</span></button>
            </>
          )}
          {menu.kind === 'exam' && (
            <>
              <button type="button" onClick={() => setMenu({ kind: 'move', ids: [menu.exam.id], x: menu.x, y: menu.y })}><FolderInput /><span>Ranger dans…</span></button>
              <button type="button" onClick={() => { setMenu(null); setDialog({ kind: 'rename', exam: menu.exam }); }}><Pencil /><span>Renommer</span></button>
              <button type="button" onClick={() => { setMenu(null); void save(menu.exam); }}><Download /><span>Enregistrer le fichier</span></button>
              <hr />
              <button type="button" onClick={() => { setMenu(null); setDialog({ kind: 'delete', ids: [menu.exam.id] }); }}><Trash2 /><span>Supprimer</span></button>
            </>
          )}
          {menu.kind === 'move' && (
            <>
              {folders.map((f) => (
                <button type="button" key={f} onClick={() => void move(menu.ids, f)}><Folder /><span>{f}</span></button>
              ))}
              {(exams ?? []).some((c) => menu.ids.includes(c.id) && c.folder) && <button type="button" onClick={() => void move(menu.ids, undefined)}><Inbox /><span>Non classés</span></button>}
              {folders.length > 0 && <hr />}
              <button type="button" onClick={() => { setMenu(null); setDialog({ kind: 'folder', ids: menu.ids }); }}><FolderPlus /><span>Nouveau dossier</span></button>
            </>
          )}
        </Floating>
      )}

      {dialog && (
        <LibraryDialog
          dialog={dialog}
          folders={folders}
          onClose={() => setDialog(null)}
          onFolder={async (name) => {
            if (dialog.kind !== 'folder') return;
            if (dialog.ids) await move(dialog.ids, name);
            else if (dialog.from) await changeFolder(dialog.from, name);
            else await createFolder(name);
            await refresh();
            if (!dialog.ids) goTo({ kind: 'folder', name });
            setDialog(null);
          }}
          onRename={async (name) => {
            if (dialog.kind === 'rename') await updateCases([dialog.exam.id], { customTitle: name });
            await refresh();
            setDialog(null);
          }}
          onDelete={async () => {
            if (dialog.kind === 'delete') await deleteCases(dialog.ids);
            setSelected(new Set());
            await refresh();
            setDialog(null);
          }}
          onDrive={async (url, key) => {
            await syncFromGoogleDrive(url, key, (n, t) => setStatus(`Import ${n} sur ${t}`)).finally(() => setStatus(null));
            await refresh();
            setDialog(null);
          }}
          onlyHere={dialog.kind === 'delete' && dialog.ids.some((id) => !exams!.find((c) => c.id === id)?.origin)}
          examName={dialog.kind === 'delete' && dialog.ids.length === 1 ? nameOf(exams!.find((c) => c.id === dialog.ids[0])!) : ''}
        />
      )}
    </div>
  );
};

const LibraryDialog: React.FC<{
  dialog: Dialog;
  folders: string[];
  examName: string;
  /** Créé dans le Studio : la bibliothèque peut en être le seul exemplaire. */
  onlyHere: boolean;
  onClose(): void;
  onFolder(name: string): Promise<void>;
  onRename(name: string): Promise<void>;
  onDelete(): Promise<void>;
  onDrive(url: string, key: string): Promise<void>;
}> = ({ dialog, folders, examName, onlyHere, onClose, onFolder, onRename, onDelete, onDrive }) => {
  const drive = useMemo(loadSavedGoogleDriveConfig, []);
  const [text, setText] = useState(
    dialog.kind === 'folder' ? dialog.from ?? '' : dialog.kind === 'rename' ? nameOf(dialog.exam) : dialog.kind === 'drive' ? drive.folderUrlOrId : ''
  );
  const [key, setKey] = useState(drive.apiKey);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const title = {
    folder: dialog.kind === 'folder' && dialog.from ? 'Renommer le dossier' : 'Nouveau dossier',
    rename: 'Renommer l’examen',
    delete: dialog.kind === 'delete' && dialog.ids.length > 1 ? `Supprimer ${dialog.ids.length} examens ?` : 'Supprimer cet examen ?',
    drive: 'Importer de Google Drive',
  }[dialog.kind];
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = text.trim();
    if (dialog.kind !== 'delete' && !name) return;
    if (dialog.kind === 'folder' && name !== dialog.from && folders.some((f) => plain(f) === plain(name) && f !== dialog.from)) {
      return setError('Ce dossier existe déjà');
    }
    setBusy(true);
    setError('');
    try {
      await (dialog.kind === 'folder' ? onFolder(name) : dialog.kind === 'rename' ? onRename(name) : dialog.kind === 'delete' ? onDelete() : onDrive(name, key));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action impossible');
      setBusy(false);
    }
  };
  return (
    <div className="lib-back" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()} onKeyDown={(e) => e.key === 'Escape' && !busy && onClose()}>
      <form className="lib-dialog" role="dialog" aria-label={title} onSubmit={submit}>
        <h2>{title}</h2>
        {dialog.kind === 'delete' ? (
          <p>{examName ? `« ${examName} » sera retiré` : 'Ils seront retirés'} de la bibliothèque. {onlyHere ? 'Il n’en existe peut-être pas d’autre copie : enregistrez d’abord le fichier pour le garder.' : 'Le fichier d’origine n’est pas touché.'}</p>
        ) : (
          <input autoFocus value={text} placeholder={dialog.kind === 'drive' ? 'Lien du dossier partagé' : 'Nom'} aria-label={dialog.kind === 'drive' ? 'Lien du dossier partagé' : 'Nom'} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} />
        )}
        {dialog.kind === 'drive' && <input type="password" value={key} placeholder="Clé API Google" aria-label="Clé API Google" onChange={(e) => setKey(e.target.value)} />}
        {error && <p className="err">{error}</p>}
        <div>
          <button type="button" disabled={busy} onClick={onClose}>Annuler</button>
          <button type="submit" autoFocus={dialog.kind === 'delete'} disabled={busy} className={dialog.kind === 'delete' ? 'del' : 'go'}>
            {dialog.kind === 'delete' ? 'Supprimer' : dialog.kind === 'drive' ? 'Importer' : dialog.kind === 'folder' && !dialog.from ? 'Créer' : 'Renommer'}
          </button>
        </div>
      </form>
    </div>
  );
};
