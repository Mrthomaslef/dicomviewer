import React, { useEffect, useRef, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { LoadedTPackArchive } from '../core/tpackLoader';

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

/** Dans l'application : apparaît seulement quand une mise à jour est prête. */
export const UpdateButton: React.FC<{ archive: LoadedTPackArchive | null }> = ({ archive }) => {
  const [info, setInfo] = useState<{ full: boolean } | null>(null);
  useEffect(() => window.tpackDesktop?.onUpdate?.(setInfo), []);
  if (!info) return null;
  return (
    <button
      type="button"
      onClick={() =>
        window.tpackDesktop?.applyUpdate?.(
          archive?.rawBytes ? { name: archive.manifest.caseId, bytes: archive.rawBytes } : undefined
        )
      }
      title={info.full ? 'Télécharger la nouvelle version' : 'L’examen ouvert est conservé, pas les mesures en cours'}
      className={`${pill} bg-cyan-500 hover:bg-cyan-400 border-cyan-400 text-slate-950 font-semibold`}
    >
      <RefreshCw className="w-3.5 h-3.5" />
      {info.full ? 'Nouvelle version' : 'Mettre à jour'}
    </button>
  );
};
