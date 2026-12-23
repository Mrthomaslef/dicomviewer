import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Crosshair, ImagePlus, Plus, RotateCcw, Send, Square, X } from 'lucide-react';
import { IDENTITY_RULE, proven } from '../core/identity';
import { LoadedTPackArchive } from '../core/tpackLoader';
import {
  Reading, SYSTEM, askChange, askConclusion, askDraft, askReading, burntText, closer, copyReport, overview, parseJson, readable, refusedText,
  sequences, split, tagOf, toReading,
} from '../core/aiReport';

interface Props {
  archive: LoadedTPackArchive;
  hidden: boolean;
  onGoTo(seriesId: string, slice: number): void;
  /** Image de la fenêtre active, tracés compris. */
  capture(): { image: string; label: string } | null;
  onClose(): void;
}

/** Pré-compte rendu : lecture par IA, validation de chaque anomalie par le radiologue, rédaction, puis échange. */
export const ReportPanel: React.FC<Props> = ({ archive, hidden, onGoTo, capture, onClose }) => {
  const ai = window.tpackDesktop!.ai!;
  const { identity } = archive.manifest;
  const allowed = proven(identity);
  const series = archive.manifest.series.filter(readable);
  const [style, setStyle] = useState(true);
  const [indication, setIndication] = useState('');
  const [side, setSide] = useState('');
  const [picked, setPicked] = useState(() => new Set(series.filter((s) => !/local|scout|survey|topo|repérage/i.test(s.description)).map((s) => s.id)));
  const [technique, setTechnique] = useState(() => sequences(archive, series.map((s) => s.id)));
  /** Images exactes sur le point de partir, montrées avant chaque envoi. */
  const [leaving, setLeaving] = useState<{ images: string[]; text: string; answer(ok: boolean): void } | null>(null);
  const [seen, setSeen] = useState(false);
  const [busy, setBusy] = useState('');
  const [since, setSince] = useState(0);
  const [, tick] = useState(0);
  const [error, setError] = useState('');
  const [reading, setReading] = useState<Reading | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [chat, setChat] = useState<{ me: boolean; text: string }[]>([]);
  const [message, setMessage] = useState('');
  const [extra, setExtra] = useState('');
  const [withImage, setWithImage] = useState(false);
  const [copied, setCopied] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLElement>(null);
  const run = useRef(0);

  useEffect(() => {
    void ai.status().then((s) => setStyle(s.style));
    return () => {
      run.current++;
      void ai.stop();
    };
  }, [ai]);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);
  useEffect(() => {
    if (chat.some((m) => m.me)) void end.current?.scrollIntoView({ block: 'nearest' });
  }, [chat]);
  // Nouvelle étape : on la lit depuis le début.
  const step = report !== null ? 2 : reading ? 1 : 0;
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0;
  }, [step]);

  const work = async (label: string, job: (ask: (text: string, images?: string[]) => Promise<string>) => Promise<void>) => {
    const id = ++run.current;
    setBusy(label);
    setSince(Date.now());
    setError('');
    const ask = async (text: string, images: string[] = []) => {
      if (!allowed) throw new Error('Anonymisation non prouvée : rien n’a été envoyé.');
      if (images.length) {
        setSeen(false);
        const ok = await new Promise<boolean>((answer) => setLeaving({ images, text, answer }));
        setLeaving(null);
        if (id !== run.current) throw new Error('');
        if (!ok) throw new Error('Envoi annulé : rien n’est parti.');
      }
      const r = await ai.ask({ text, images, confirmed: images.length > 0 });
      if (id !== run.current) throw new Error('');
      if (r.error !== undefined) throw new Error(r.error);
      return r.text!;
    };
    try {
      await job(ask);
    } catch (err) {
      if (id === run.current) setError(err instanceof Error ? err.message : 'Lecture impossible');
    }
    if (id === run.current) setBusy('');
  };
  const stop = () => {
    run.current++;
    leaving?.answer(false);
    setLeaving(null);
    setBusy('');
    void ai.stop();
  };
  const read = () =>
    work('Préparation des images', async (ask) => {
      const id = run.current;
      if (refusedText(`${indication} ${technique}`)) throw new Error('L’indication ou les séquences contiennent une date complète, un numéro long ou un nom : retirez-les.');
      setBusy('Recherche de texte incrusté');
      for (const s of series.filter((x) => picked.has(x.id))) {
        if (await burntText(archive, s)) throw new Error(`Du texte semble incrusté dans ${tagOf(archive, s.id)} (${s.description}) : rien n’a été envoyé. Décochez cette série ou utilisez une copie sans texte.`);
      }
      setBusy('Préparation des images');
      const first = await overview(archive, [...picked]);
      if (id !== run.current) return;
      await ai.start({ system: SYSTEM, modality: series.find((s) => picked.has(s.id))!.modality, proof: { rule: IDENTITY_RULE, ok: allowed } });
      setBusy('Lecture');
      const wish = parseJson<{ a_revoir?: { serie: string; de: number; a: number }[] }>(await ask(askReading(first.text, technique, indication, side), first.images));
      const images = await closer(archive, Array.isArray(wish.a_revoir) ? wish.a_revoir : []);
      setBusy('Relecture des zones clés');
      setReading(toReading(archive, await ask(askConclusion, images)));
    });
  const draft = () =>
    work('Rédaction', async (ask) => {
      const r = split(await ask(askDraft(reading!, indication, side)));
      if (!r.report) throw new Error('Compte rendu non reçu. Réessayez.');
      setReport(r.report);
      if (r.note) setChat((c) => [...c, { me: false, text: r.note }]);
    });
  const send = () => {
    const text = message.trim();
    if (!text || busy) return;
    if (refusedText(text)) return setError('Message non envoyé : il contient une date complète, un numéro long ou un nom.');
    const shot = withImage ? capture() : null;
    if (withImage && !shot) return setError('Cette image ne peut pas être jointe : seuls les scanners et IRM en coupes sont acceptés.');
    setMessage('');
    setWithImage(false);
    setChat((c) => [...c, { me: true, text: shot ? `${text}\n(${shot.label})` : text }]);
    void work('Réponse', async (ask) => {
      const r = split(await ask(askChange(shot ? `${text} [${shot.label}]` : text, report ?? '', Boolean(shot)), shot ? [shot.image] : []));
      if (r.report) setReport(r.report);
      setChat((c) => [...c, { me: false, text: r.note || 'Compte rendu modifié.' }]);
    });
  };
  const again = () => {
    stop();
    setReading(null);
    setReport(null);
    setChat([]);
    setError('');
  };
  const set = (f: (r: Reading) => Reading) => setReading((r) => r && f(r));
  const patch = (i: number, p: Partial<Reading['findings'][number]>) => set((r) => ({ ...r, findings: r.findings.map((x, j) => (j === i ? { ...x, ...p } : x)) }));
  const left = reading?.findings.filter((f) => f.state === 'open').length ?? 0;
  const grow = (e: React.ChangeEvent<HTMLTextAreaElement> | React.FocusEvent<HTMLTextAreaElement>) => {
    e.target.style.height = 'auto';
    e.target.style.height = `${e.target.scrollHeight}px`;
  };

  return (
    <aside ref={box} className="teach report" hidden={hidden} onKeyDown={(e) => e.stopPropagation()}>
      <header>
        <span>Pré-compte rendu</span>
        <div>
          {reading && <button type="button" title="Recommencer" aria-label="Recommencer" onClick={again}><RotateCcw /></button>}
          <button type="button" title="Fermer" aria-label="Fermer" onClick={onClose}><X /></button>
        </div>
      </header>

      {!allowed ? (
        <>
          <p className="warn">{identity?.rule === IDENTITY_RULE ? 'Envoi refusé : ce fichier n’est pas entièrement anonymisé.' : 'Envoi refusé : identité non contrôlée pour cet examen.'}</p>
          {identity?.rule === IDENTITY_RULE && <><h4>Champs à vider</h4><ul>{(identity.why ?? []).map((w) => <li key={w}>{w}</li>)}</ul></>}
          <p>Ouvrez ou réimportez le DICOM anonymisé.</p>
        </>
      ) : series.length === 0 ? (
        <p className="warn">Envoi refusé : seuls les scanners et IRM d’au moins 4 coupes sont acceptés.</p>
      ) : (
        <>
          {!reading && (
            <>
              <label>Indication<textarea rows={3} value={indication} disabled={Boolean(busy)} placeholder="Sans nom ni date de naissance" onChange={(e) => setIndication(e.target.value)} /></label>
              <div className="seg" role="group" aria-label="Côté">
                {[['droit', 'Droit'], ['gauche', 'Gauche'], ['', 'Sans côté']].map(([k, l]) => <button type="button" key={l} aria-pressed={side === k} onClick={() => setSide(k)}>{l}</button>)}
              </div>
              <label>Séquences<textarea rows={2} value={technique} disabled={Boolean(busy)} onChange={(e) => setTechnique(e.target.value)} /></label>
              <fieldset disabled={Boolean(busy)}>
                <legend>Séries à lire</legend>
                {series.map((s) => (
                  <label className="tick" key={s.id}>
                    <input type="checkbox" checked={picked.has(s.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (!n.delete(s.id)) n.add(s.id); return n; })} />
                    <span>{s.description}</span><i>{s.sliceCount}</i>
                  </label>
                ))}
              </fieldset>
              {!style && (
                <button type="button" className="jump" onClick={async () => setStyle((await ai.setup()).style)}>Choisir le dossier de vos CR types</button>
              )}
              {!busy && <button type="button" className="reveal" disabled={!picked.size} onClick={() => void read()}>Préparer les images</button>}
            </>
          )}

          {reading && report === null && (
            <>
              {reading.summary && <p>{reading.summary}</p>}
              <h4>Anomalies proposées</h4>
              {reading.findings.length === 0 && <p>Aucune anomalie proposée.</p>}
              {reading.findings.map((f, i) => (
                <div className={`find ${f.state}`} key={i}>
                  <textarea rows={1} value={f.text} aria-label={`Anomalie ${i + 1}`} ref={(el) => { if (el && !el.style.height) el.style.height = `${el.scrollHeight}px`; }} onFocus={grow} onChange={(e) => { grow(e); patch(i, { text: e.target.value }); }} />
                  <div>
                    {f.seriesId ? <button type="button" className="see" onClick={() => onGoTo(f.seriesId!, f.slice)}><Crosshair />{tagOf(archive, f.seriesId)} · {f.slice + 1}</button> : <span />}
                    <em>{f.mine ? 'Ajouté par vous' : f.sure && `Certitude ${f.sure}`}</em>
                    <button type="button" aria-label="Écarter" title="Écarter" aria-pressed={f.state === 'dropped'} onClick={() => patch(i, { state: f.state === 'dropped' ? 'open' : 'dropped' })}><X /></button>
                    <button type="button" aria-label="Valider" title="Valider" aria-pressed={f.state === 'kept'} onClick={() => patch(i, { state: f.state === 'kept' ? 'open' : 'kept' })}><Check /></button>
                  </div>
                </div>
              ))}
              <form className="add" onSubmit={(e) => { e.preventDefault(); if (!extra.trim()) return; set((r) => ({ ...r, findings: [...r.findings, { text: extra.trim(), seriesId: null, slice: 0, sure: '', state: 'kept', mine: true }] })); setExtra(''); }}>
                <input value={extra} placeholder="Ajouter une anomalie" aria-label="Ajouter une anomalie" onChange={(e) => setExtra(e.target.value)} />
                <button type="submit" aria-label="Ajouter"><Plus /></button>
              </form>
              {reading.normals.length > 0 && (
                <fieldset>
                  <legend>Normal selon l’IA, à confirmer</legend>
                  {reading.normals.map((n, i) => (
                    <label className="tick" key={i}>
                      <input type="checkbox" checked={n.ok} onChange={() => set((r) => ({ ...r, normals: r.normals.map((x, j) => (j === i ? { ...x, ok: !x.ok } : x)) }))} />
                      <span>{n.text}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              {reading.unseen.length > 0 && <><h4 className="warn">Non évalué par l’IA</h4><ul>{reading.unseen.map((t, i) => <li key={i}>{t}</li>)}</ul></>}
              {!busy && <button type="button" className="reveal" disabled={left > 0} onClick={() => void draft()}>{left > 0 ? `${left} anomalie${left > 1 ? 's' : ''} à trancher` : 'Rédiger'}</button>}
            </>
          )}

          {report !== null && (
            <>
              <textarea className="cr" value={report} aria-label="Compte rendu" onChange={(e) => setReport(e.target.value)} />
              <div className="acts">
                <button type="button" className="jump" onClick={() => setReport(null)}>Revoir les anomalies</button>
                <button type="button" className="reveal" onClick={() => void copyReport(report).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }, () => setError('Copie impossible'))}><Copy />{copied ? 'Copié' : 'Copier'}</button>
              </div>
              {/\[à (vérifier|préciser)\]/i.test(report) && <p className="warn">{report.match(/\[à (vérifier|préciser)\]/gi)!.length} point(s) à vérifier avant signature</p>}
            </>
          )}

          {chat.map((m, i) => <p key={i} className={m.me ? 'msg me' : 'msg'}>{m.text}</p>)}
          {busy && <div className="busy" role="status"><progress /><span>{busy} · {Math.max(0, Math.round((Date.now() - since) / 1000))} s</span><button type="button" title="Arrêter" aria-label="Arrêter" onClick={stop}><Square /></button></div>}
          {error && <p className="warn" role="alert">{error}</p>}
          <div ref={end} />
          {reading && (
            <form className="talk" onSubmit={(e) => { e.preventDefault(); send(); }}>
              <textarea rows={2} value={message} placeholder="Question ou correction" aria-label="Message" onChange={(e) => setMessage(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
              <div>
                <button type="button" aria-pressed={withImage} title="Joindre l’image affichée" aria-label="Joindre l’image affichée" onClick={() => setWithImage((x) => !x)}><ImagePlus /></button>
                <button type="submit" disabled={!message.trim() || Boolean(busy)} title="Envoyer" aria-label="Envoyer"><Send /></button>
              </div>
            </form>
          )}
        </>
      )}
      {leaving && (
        <div className="leave" role="dialog" aria-label="Images à envoyer">
          <header>
            <b>{leaving.images.length} image{leaving.images.length > 1 ? 's' : ''} à envoyer à Claude (Anthropic)</b>
            <button type="button" className="jump" onClick={() => leaving.answer(false)}>Annuler</button>
          </header>
          <div className="sheets">
            {leaving.images.map((x, i) => <img key={i} src={`data:image/jpeg;base64,${x}`} alt={`Image ${i + 1}`} />)}
            <details><summary>Texte envoyé avec les images</summary><pre>{leaving.text}</pre></details>
          </div>
          <footer>
            <label className="tick"><input type="checkbox" checked={seen} onChange={(e) => setSeen(e.target.checked)} /><span>J’ai regardé ces images : aucun nom, date de naissance ni numéro.</span></label>
            <button type="button" className="reveal" disabled={!seen} onClick={() => leaving.answer(true)}>Envoyer</button>
          </footer>
        </div>
      )}
    </aside>
  );
};
