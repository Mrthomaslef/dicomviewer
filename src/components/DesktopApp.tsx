import React, { useEffect, useRef, useState } from 'react';
import { Download, FileUp, FolderOpen, RefreshCw } from 'lucide-react';
import { LoadedTPackArchive } from '../core/tpackLoader';
import { useImport } from '../core/importQueue';

const LATEST = 'https://github.com/Mrthomaslef/dicomviewer/releases/latest/download/';
const FILES = {
  mac: { label: 'Mac', detail: 'Fichier DMG', file: 'TPack-PACS-Mac.dmg' },
  win: { label: 'Windows', detail: 'Avec installation', file: 'TPack-PACS-Windows.exe' },
  portable: { label: 'Windows portable', detail: 'Sans installation, sur clé USB', file: 'TPack-PACS-Windows-portable.exe' },
};

/** Ordinateur reconnu. Un iPad se présente comme un Mac, mais il est tactile. */
function computer(): 'mac' | 'win' | null {
  if (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform)) return null;
  if (/iPhone|iPad|Android/i.test(navigator.userAgent)) return null;
  return /Mac/.test(navigator.platform) ? 'mac' : /Win/.test(navigator.platform) ? 'win' : null;
}

const pill =
  'px-2.5 py-1 rounded-lg border text-xs flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap';

/** Sur le site : proposer l'application. Absent sur téléphone, tablette et dans l'application elle-même. */
export const InstallButton: React.FC = () => {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const os = computer();
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', close);
    };
  }, [open]);
  if (!os || window.tpackDesktop) return null;
  const list = os === 'mac' ? [FILES.mac, FILES.win, FILES.portable] : [FILES.win, FILES.portable, FILES.mac];
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-label="Installer"
        onClick={() => setOpen((x) => !x)}
        className={`${pill} bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-200 hover:text-cyan-300`}
      >
        <Download className="w-3.5 h-3.5 text-cyan-400" />
        <span className="hidden lg:inline">Installer</span>
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 w-72 p-2 rounded-xl bg-[#191d23] border border-[#323945] shadow-2xl z-50 text-left">
          {list.map((f, i) => (
            <a
              key={f.file}
              href={LATEST + f.file}
              onClick={() => setOpen(false)}
              className={`flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-white/5 ${i === 0 ? 'bg-cyan-500/10' : ''}`}
            >
              <Download className={`w-4 h-4 shrink-0 ${i === 0 ? 'text-cyan-400' : 'text-slate-500'}`} />
              <span>
                <span className="block text-sm font-medium text-slate-100">{f.label}</span>
                <span className="block text-xs text-slate-400">{f.detail}</span>
              </span>
            </a>
          ))}
          <p className="px-3 pt-2 pb-1 mt-1 border-t border-slate-700/60 text-xs leading-relaxed text-slate-400">
            {os === 'mac'
              ? 'Au premier lancement : Réglages, Confidentialité et sécurité, puis « Ouvrir quand même ».'
              : 'Au premier lancement : « Informations complémentaires », puis « Exécuter quand même ».'}
          </p>
        </div>
      )}
    </div>
  );
};

/** Ouvrir des fichiers ou un dossier entier (les examens DICOM en contiennent des centaines). */
export const OpenButton: React.FC<{ onFiles(): void; onFolder(): void }> = ({ onFiles, onFolder }) => {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  const pick = (f: () => void) => () => {
    setOpen(false);
    f();
  };
  const row = 'flex w-full items-center gap-3 px-3 py-2 rounded-lg hover:bg-white/5 text-sm text-slate-100 cursor-pointer';
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label="Ouvrir"
        aria-expanded={open}
        onClick={() => (matchMedia('(pointer: coarse)').matches ? onFiles() : setOpen((x) => !x))}
        className={`${pill} bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-200 hover:text-cyan-300`}
      >
        <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
        <span className="hidden sm:inline">Ouvrir</span>
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 w-44 p-1.5 rounded-xl bg-[#191d23] border border-[#323945] shadow-2xl z-50">
          <button type="button" className={row} onClick={pick(onFiles)}><FileUp className="w-4 h-4 text-slate-400" />Fichiers</button>
          <button type="button" className={row} onClick={pick(onFolder)}><FolderOpen className="w-4 h-4 text-slate-400" />Dossier</button>
        </div>
      )}
    </div>
  );
};

/** Import en cours, visible depuis les autres écrans. Un clic mène à la bibliothèque. */
export const ImportBadge: React.FC<{ onClick(): void }> = ({ onClick }) => {
  const { busy, text, ratio } = useImport();
  const was = useRef(busy);
  const [end, setEnd] = useState('');
  useEffect(() => {
    if (!busy && was.current) setEnd(text || 'Import terminé');
    was.current = busy;
  }, [busy, text]);
  useEffect(() => {
    if (!end) return;
    const t = setTimeout(() => setEnd(''), 6000);
    return () => clearTimeout(t);
  }, [end]);
  if (!busy && !end) return null;
  return (
    <button type="button" role="status" onClick={onClick} title="Voir dans la bibliothèque"
      className={`${pill} relative overflow-hidden bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-100 tabular-nums max-w-64 max-sm:fixed max-sm:top-14 max-sm:right-3 max-sm:z-40`}>
      <span className="hidden sm:inline truncate">{busy ? text : end}</span>
      <span className="sm:hidden">{busy ? (ratio === undefined ? '…' : `${Math.round(ratio * 100)} %`) : 'Import'}</span>
      {busy && <span className="absolute left-0 bottom-0 h-0.5 bg-cyan-400" style={{ width: `${(ratio ?? 0) * 100}%` }} />}
    </button>
  );
};

/** Dans l'application : recherche les mises à jour, puis les installe. */
export const UpdateButton: React.FC<{ archive: LoadedTPackArchive | null }> = ({ archive }) => {
  const desktop = window.tpackDesktop;
  const [ready, setReady] = useState<{ full: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // Une mise à jour relance l'application : elle attend la fin de l'import.
  const importing = useImport().busy;
  useEffect(() => {
    desktop?.onUpdate?.(setReady);
    desktop?.onUpdateProgress?.((r) => {
      setBusy(r >= 0 && r < 1);
      setNote(r < 0 ? 'Échec, réessayez' : `Téléchargement ${Math.round(r * 100)} %`);
    });
  }, [desktop]);
  if (!desktop) return null;
  // Application installée avant la 2.2 : elle ne sait pas se remplacer elle-même.
  const old = !desktop.checkUpdate;
  const act = async () => {
    if (ready || old) {
      setBusy(!old);
      if (ready || !old) desktop.applyUpdate?.(archive?.rawBytes ? { name: archive.manifest.caseId, bytes: archive.rawBytes } : undefined);
      else window.open(LATEST + (computer() === 'mac' ? FILES.mac.file : FILES.win.file));
      return;
    }
    setBusy(true);
    setNote('Recherche…');
    const r = await desktop.checkUpdate!();
    setBusy(false);
    if (r.state === 'ready') {
      setReady({ full: Boolean(r.full) });
      setNote('');
    } else {
      setNote(r.state === 'current' ? `À jour (${r.version})` : 'Pas de connexion');
      setTimeout(() => setNote(''), 4000);
    }
  };
  const hot = Boolean(ready) || old;
  return (
    <button
      type="button"
      disabled={busy || importing}
      onClick={() => void act()}
      title={importing ? 'Disponible après l’import' : hot ? 'Les mesures en cours ne sont pas conservées' : 'Rechercher une mise à jour'}
      className={`${pill} ${hot ? 'bg-cyan-500 hover:bg-cyan-400 border-cyan-400 text-slate-950 font-semibold' : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-200'}`}
    >
      <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
      {note || (old && !ready ? 'Nouvelle version' : hot ? 'Mettre à jour' : 'Mises à jour')}
    </button>
  );
};
