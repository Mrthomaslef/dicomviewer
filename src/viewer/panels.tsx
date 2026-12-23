import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Crosshair, Eye, EyeOff, RotateCcw, X } from 'lucide-react';
import { LoadedTPackArchive } from '../core/tpackLoader';
import { SeriesManifest } from '../types/manifest';
import { ACTIONS, ActionId, Bindings, assign, comboOf, prettyCombo } from './shortcuts';
import { paintPixels } from './draw';

export const cleanName = (s: SeriesManifest) =>
  s.description.replace(/^S\d+\s*[—\-:_]\s*/i, '').trim() || s.description;

export const Thumb = React.memo(function Thumb(props: {
  archive: LoadedTPackArchive;
  series: SeriesManifest;
  shown: boolean;
  active: boolean;
  onPick(): void;
}) {
  const { archive, series: s } = props;
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let off = false;
    void archive.frames.load(s.id, s.availableWindows[0].key, Math.floor(s.sliceCount / 2)).then((f) => {
      const c = ref.current;
      if (!f || off || !c) return;
      const full = document.createElement('canvas');
      paintPixels(full, { key: '', data: f.gray, W: f.width, H: f.height }, { c: 127.5, w: 255 }, false, f.rgba);
      const k = Math.max(160 / f.width, 160 / f.height);
      c.width = c.height = 160;
      const ctx = c.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(full, (160 - f.width * k) / 2, (160 - f.height * k) / 2, f.width * k, f.height * k);
    });
    return () => {
      off = true;
    };
  }, [archive, s]);
  return (
    <button
      type="button"
      className={`thumb ${props.active ? 'on' : props.shown ? 'shown' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/tpack-series', s.id);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={props.onPick}
      title={cleanName(s)}
      data-series={s.id}
    >
      <canvas ref={ref} width={160} height={160} />
      <i>{s.sliceCount}</i>
      <span>{cleanName(s)}</span>
    </button>
  );
});

/** Garde un panneau flottant entièrement dans l'écran. */
export function Floating(props: { x: number; y: number; className?: string; onClose(): void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: props.x, y: props.y });
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setPos({
      x: Math.max(8, Math.min(window.innerWidth - r.width - 8, props.x)),
      y: Math.max(8, Math.min(window.innerHeight - r.height - 8, props.y)),
    });
  }, [props.x, props.y]);
  return (
    <div
      className="float-back"
      onPointerDown={(e) => e.target === e.currentTarget && props.onClose()}
      onContextMenu={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div ref={ref} className={`float ${props.className ?? ''}`} style={{ left: pos.x, top: pos.y }}>
        {props.children}
      </div>
    </div>
  );
}

export function AskBox(props: { kind: 'text' | 'calibrate'; x: number; y: number; onDone(value: string | null): void }) {
  const [value, setValue] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  // Le clic qui ouvre la boîte reprend le focus juste après : on le redemande une fois.
  useLayoutEffect(() => {
    ref.current?.focus();
    const id = setTimeout(() => ref.current?.focus(), 30);
    return () => clearTimeout(id);
  }, []);
  return (
    <Floating x={props.x} y={props.y} className="ask" onClose={() => props.onDone(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          props.onDone(value.trim() || null);
        }}
      >
        <input
          ref={ref}
          value={value}
          inputMode={props.kind === 'calibrate' ? 'decimal' : 'text'}
          placeholder={props.kind === 'calibrate' ? 'Longueur réelle' : 'Texte'}
          aria-label={props.kind === 'calibrate' ? 'Longueur réelle en millimètres' : 'Texte'}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') props.onDone(null);
          }}
        />
        {props.kind === 'calibrate' && <span>mm</span>}
        <button type="submit">OK</button>
      </form>
    </Floating>
  );
}

const GROUPS = [...new Set(ACTIONS.map((a) => a.group))];
const label = (id: ActionId) => ACTIONS.find((a) => a.id === id)!.label;

export function HelpPanel(props: { bindings: Bindings; onChange(b: Bindings | null): void; onClose(): void }) {
  const [editing, setEditing] = useState<ActionId | null>(null);
  const [note, setNote] = useState('');
  const { bindings, onChange } = props;
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') return setEditing(null);
      const combo = comboOf(e);
      if (!combo) return;
      const { next, taken } = assign(bindings, editing, combo);
      onChange(next);
      setNote(taken ? `${prettyCombo(combo)} retiré de « ${label(taken)} »` : '');
      setEditing(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editing, bindings, onChange]);
  return (
    <div className="help-back" onPointerDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="help" role="dialog" aria-label="Raccourcis clavier">
        <header>
          <h2>Raccourcis</h2>
          <span className={note ? 'warn' : ''}>{note || 'Cliquer sur une touche pour la changer'}</span>
          <button title="Rétablir les raccourcis d’origine" onClick={() => { onChange(null); setNote(''); }}><RotateCcw /></button>
          <button title="Fermer" onClick={props.onClose}><X /></button>
        </header>
        <div className="help-body">
          <section>
            <h3>Souris</h3>
            {[
              ['Molette', 'Défiler'],
              ['Molette maintenue', 'Fenêtrage'],
              ['Clic droit', 'Menu, MPR 3 plans'],
              ['Clic droit maintenu', 'Défiler'],
              ['Maj + clic droit maintenu', 'Zoom'],
              ['Ctrl + molette', 'Zoom'],
              ['Maj + molette', 'Décaler une série liée'],
              ['Espace maintenu', 'Déplacer'],
              ['Double-clic', 'Agrandir la fenêtre'],
            ].map(([k, v]) => (
              <div className="row" key={k}><span>{v}</span><em>{k}</em></div>
            ))}
          </section>
          {GROUPS.map((g) => (
            <section key={g}>
              <h3>{g}</h3>
              {ACTIONS.filter((a) => a.group === g).map((a) => (
                <div className="row" key={a.id}>
                  <span>{a.label}</span>
                  <div>
                    {bindings[a.id].slice(1).map((c) => (
                      <kbd key={c} className="alt" title={a.vue === c ? 'Raccourci d’origine de Vue PACS' : undefined}>{prettyCombo(c)}</kbd>
                    ))}
                    <button className={editing === a.id ? 'edit' : ''} onClick={() => setEditing(a.id)} data-bind={a.id}>
                      {editing === a.id ? 'Appuyer…' : bindings[a.id][0] ? prettyCombo(bindings[a.id][0]) : '—'}
                    </button>
                  </div>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

export interface AnnotatedSlice {
  seriesId: string;
  slice: number;
  label: string;
}

export function TeachingPanel(props: {
  archive: LoadedTPackArchive;
  revealed: boolean;
  keySlice: number;
  annotated: AnnotatedSlice[];
  onReveal(v: boolean): void;
  onKeySlice(): void;
  onGoTo(a: AnnotatedSlice): void;
  onClose(): void;
}) {
  const m = props.archive.manifest;
  return (
    <aside className="teach">
      <header>
        <span>{m.anatomicalRegion || 'Cas'}</span>
        <button title="Fermer" onClick={props.onClose}><X /></button>
      </header>
      <p>{m.clinicalHistory || 'Aucun renseignement clinique.'}</p>
      <button className="reveal" onClick={() => props.onReveal(!props.revealed)}>
        {props.revealed ? <EyeOff /> : <Eye />}
        {props.revealed ? 'Masquer la réponse' : 'Voir la réponse'}
      </button>
      {props.revealed && (
        <>
          <h4>{m.title}</h4>
          <p className="answer">{m.diagnosis || 'Aucun diagnostic enregistré.'}</p>
          <button className="jump" onClick={props.onKeySlice}>
            <Crosshair />
            Coupe clé <i>{props.keySlice + 1}</i>
          </button>
          {props.annotated.map((a, i) => (
            <button className="jump" key={i} onClick={() => props.onGoTo(a)}>
              <span>{a.label}</span>
              <i>{a.slice + 1}</i>
            </button>
          ))}
        </>
      )}
    </aside>
  );
}
