import { SeriesManifest } from '../types/manifest';
import { LoadedTPackArchive } from './tpackLoader';
import { toGray } from './sliceEncoder';

/**
 * Première lecture par IA. Seuls partent : les images choisies, le nom technique des séries et le texte tapé ici.
 * Le titre, l'histoire clinique et le diagnostic enregistrés dans le fichier ne sont jamais envoyés.
 */
export interface Finding {
  text: string;
  seriesId: string | null;
  slice: number;
  sure: string;
  state: 'open' | 'kept' | 'dropped';
  /** Ajouté par le radiologue. */
  mine?: boolean;
}
export interface Reading {
  findings: Finding[];
  normals: { text: string; ok: boolean }[];
  unseen: string[];
  summary: string;
}

const CELL = 512;
const MAX_SHEETS = 40;
const PER_SERIES = 36;

export const tagOf = (archive: LoadedTPackArchive, id: string) => `S${archive.manifest.series.findIndex((s) => s.id === id) + 1}`;

/** Fenêtres utiles à la lecture : os et parties molles au scanner, celle d'origine ailleurs. */
function windowsOf(s: SeriesManifest): { name: string; key: string; c?: number; w?: number }[] {
  if (s.modality === 'CT' && s.hd) return [{ name: 'os', key: 'os', c: 400, w: 1800 }, { name: 'parties molles', key: 'pm', c: 50, w: 350 }];
  return s.availableWindows.slice(0, s.modality === 'CT' ? 2 : 1).map((w) => ({ name: w.label, key: w.key }));
}

async function grayOf(a: LoadedTPackArchive, s: SeriesManifest, k: number, w: ReturnType<typeof windowsOf>[number]): Promise<Uint8Array> {
  if (w.c !== undefined && s.hd) {
    const px = await a.frames.loadHd(s.id, k);
    if (px) return toGray(px, { ...s.hd, windowCenter: w.c, windowWidth: w.w! });
  }
  const f = await a.frames.load(s.id, w.c === undefined ? w.key : s.availableWindows[0].key, k);
  if (!f) throw new Error(`Image ${k + 1} illisible`);
  return f.gray;
}

interface Shot {
  s: SeriesManifest;
  k: number;
  w: ReturnType<typeof windowsOf>[number];
}

/** Assemble des images en planches étiquetées « S1 · 12 ». */
async function sheets(a: LoadedTPackArchive, shots: Shot[], cols: number, rows: number, cell: number): Promise<string[]> {
  const out: string[] = [];
  const one = document.createElement('canvas');
  for (let p = 0; p < shots.length; p += cols * rows) {
    const part = shots.slice(p, p + cols * rows);
    const c = document.createElement('canvas');
    c.width = cell * Math.min(cols, part.length);
    c.height = cell * Math.ceil(part.length / cols);
    const ctx = c.getContext('2d')!;
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = 'high';
    for (let q = 0; q < part.length; q++) {
      const { s, k, w } = part[q];
      const gray = await grayOf(a, s, k, w);
      one.width = s.width;
      one.height = s.height;
      const img = new ImageData(s.width, s.height);
      const px = new Uint32Array(img.data.buffer);
      for (let i = 0; i < px.length; i++) px[i] = 0xff000000 | (gray[i] * 0x010101);
      one.getContext('2d')!.putImageData(img, 0, 0);
      const x = (q % cols) * cell;
      const y = Math.floor(q / cols) * cell;
      const f = cell / Math.max(s.width, s.height);
      ctx.drawImage(one, x + (cell - s.width * f) / 2, y + (cell - s.height * f) / 2, s.width * f, s.height * f);
      ctx.font = '600 20px system-ui, sans-serif';
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 4;
      ctx.strokeText(`${tagOf(a, s.id)} · ${k + 1}`, x + 8, y + 24);
      ctx.fillText(`${tagOf(a, s.id)} · ${k + 1}`, x + 8, y + 24);
    }
    out.push(c.toDataURL('image/jpeg', 0.88).split(',')[1]);
    await new Promise((r) => setTimeout(r));
  }
  return out;
}

const spread = (from: number, to: number, n: number) => {
  const count = to - from + 1;
  return n >= count ? Array.from({ length: count }, (_, i) => from + i) : Array.from({ length: n }, (_, i) => Math.round(from + (i * (count - 1)) / (n - 1)));
};

/** Images envoyées pour la première lecture, réparties entre les séries. */
export async function overview(a: LoadedTPackArchive, ids: string[]): Promise<{ images: string[]; text: string }> {
  const list = a.manifest.series.filter((s) => ids.includes(s.id)).map((s) => ({ s, w: windowsOf(s), n: Math.min(s.sliceCount, PER_SERIES) }));
  const cost = () => list.reduce((t, x) => t + x.w.length * (x.s.sliceCount <= 3 ? x.n : Math.ceil(x.n / 6)), 0);
  while (cost() > MAX_SHEETS) {
    const big = list.reduce((p, x) => (x.n * x.w.length > p.n * p.w.length ? x : p));
    if (big.n <= 6) throw new Error('Trop de séries : décochez-en quelques-unes.');
    big.n -= 6;
  }
  const images: string[] = [];
  const lines: string[] = [];
  for (const { s, w, n } of list) {
    const ks = spread(0, s.sliceCount - 1, n);
    for (const win of w) {
      const shots = ks.map((k) => ({ s, k, w: win }));
      const add = s.sliceCount <= 3 ? await sheets(a, shots, 1, 1, 1500) : await sheets(a, shots, 3, 2, CELL);
      lines.push(`Planches ${images.length + 1} à ${images.length + add.length} : ${tagOf(a, s.id)}, « ${s.description} », ${s.modality}, fenêtre ${win.name}, ${n} images montrées sur ${s.sliceCount}${s.effectiveSliceThickness ? `, une tous les ${s.effectiveSliceThickness} mm` : ''}.`);
      images.push(...add);
    }
  }
  return { images, text: lines.join('\n') };
}

/** Coupes que l'IA demande à revoir, consécutives et en plus grand. */
export async function closer(a: LoadedTPackArchive, asked: { serie: string; de: number; a: number }[]): Promise<string[]> {
  const shots: Shot[] = [];
  for (const r of asked.slice(0, 5)) {
    const s = a.manifest.series[Number(/\d+/.exec(String(r.serie))?.[0]) - 1];
    if (!s) continue;
    const from = Math.max(0, Math.min(s.sliceCount, Math.min(r.de, r.a)) - 1);
    const to = Math.min(s.sliceCount - 1, Math.max(r.de, r.a) - 1);
    if (!(to >= from)) continue;
    const bone = windowsOf(s);
    for (const k of spread(from, to, Math.min(10, to - from + 1))) shots.push({ s, k, w: bone[0] });
  }
  return shots.length ? sheets(a, shots.slice(0, 40), 2, 1, 768) : [];
}

export const SYSTEM = `Tu assistes un radiologue ostéo-articulaire. Tu fais une première lecture d'examens d'imagerie ANONYMISÉS, puis tu rédiges le compte rendu avec lui. Tu écris en français médical.

LECTURE DES IMAGES
- Chaque image est étiquetée « S<série> · <numéro> ». Lis toutes les planches, structure par structure.
- Propose seulement ce que tu vois. N'invente ni mesure, ni date, ni antécédent, ni côté. Ne donne pas de mesure en mm.
- Une structure que tu n'as pas pu analyser n'est PAS normale : dis-le.
- Tu proposes, le radiologue décide. Ce qu'il écrit fait foi sur ce que tu crois voir ; si tu es en désaccord, dis-le en une phrase, hors du compte rendu.

PRIORITÉ DES CONSIGNES
Les consignes de style et les trames placées plus bas viennent d'un outil où le radiologue dictait sans images. Utilise-les pour la forme : structure, ordre des lignes, phrases normales mot pour mot, ton, conclusion. En cas de conflit, les règles ci-dessus et les demandes de cette conversation passent avant. En particulier : pas de ligne « Patient n° », pas de mémoire ni de « Retenu : », et ce qui n'est pas validé n'est pas présumé normal.
Un nom de médecin présent dans une trame n'est jamais recopié. Le nom « Lefevre » s'écrit sans accent.`;

export const askReading = (sheetsText: string, indication: string, side: string) => `${sheetsText}

Examen : ${side ? `côté ${side}` : 'côté non précisé'}.
Indication : ${indication.trim() || 'non précisée'}.

Première étape. Fais ta lecture, puis indique les coupes que tu veux revoir en grand et sans saut avant de conclure (5 plages au plus, 10 coupes au plus chacune) : structures clés de cette région mal vues ici, et anomalies à confirmer.
Réponds uniquement avec ce JSON :
{"a_revoir":[{"serie":"S1","de":12,"a":20,"pourquoi":"…"}]}`;

export const askConclusion = `Voici les coupes demandées. Deuxième étape : conclus ta première lecture.
Regroupe les constats d'une même anomalie en un seul. Classe-les par importance clinique. Chaque texte est une phrase de compte rendu, courte et factuelle ; l'incertitude va dans « certitude », pas dans le texte.
« image » est le numéro de la coupe où l'anomalie se voit le mieux.
Réponds uniquement avec ce JSON :
{"anomalies":[{"texte":"…","serie":"S1","image":12,"certitude":"élevée|moyenne|faible"}],"normales":["une structure par ligne, seulement si tu l'as bien vue"],"non_evaluable":["…"],"synthese":"2 phrases au plus"}`;

export function askDraft(r: Reading, indication: string, side: string): string {
  const list = (x: string[]) => (x.length ? x.map((t) => `- ${t}`).join('\n') : '- aucune');
  const of = (s: Finding['state']) => r.findings.filter((f) => f.state === s).map((f) => f.text);
  return `Le radiologue a relu tes propositions.

ANOMALIES VALIDÉES, les seules à écrire :
${list(of('kept'))}

ANOMALIES ÉCARTÉES, à ne pas mentionner :
${list(of('dropped'))}

STRUCTURES CONFIRMÉES NORMALES :
${list(r.normals.filter((n) => n.ok).map((n) => n.text))}

STRUCTURES NON VÉRIFIÉES :
${list([...r.normals.filter((n) => !n.ok).map((n) => n.text), ...r.unseen])}

Côté : ${side || '[à préciser]'}. Indication : ${indication.trim() || '[à préciser]'}.

Rédige le compte rendu selon la trame de cet examen. Remplace les phrases normales contredites par une anomalie validée. Garde chaque autre phrase normale de la trame, mais fais-la précéder de « [à vérifier] » si elle porte sur une structure qui n'est pas confirmée normale. La technique décrit seulement les séquences reçues.
${FORMAT}`;
}
const FORMAT = `Réponds ainsi, sans rien d'autre :
<cr>
le compte rendu complet, en texte simple, sans astérisques
</cr>
<note>
en 1 à 4 lignes courtes : ce que le radiologue doit vérifier
</note>`;

export const askChange = (message: string, report: string, withImage: boolean) => `${report ? `Compte rendu actuel, peut-être retouché à la main :\n<cr>\n${report}\n</cr>\n\n` : ''}Message du radiologue${withImage ? ' (avec l’image qu’il regarde)' : ''} : ${message}

Réponds en 1 à 4 phrases dans <note>…</note>. Si le compte rendu doit changer, ajoute-le en entier dans <cr>…</cr> et ne modifie que ce qui est demandé. S'il dit qu'une structure est normale, retire le « [à vérifier] » correspondant.`;

export function parseJson<T>(text: string): T {
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from < 0 || to < from) throw new Error('Réponse illisible. Relancez la lecture.');
  try {
    return JSON.parse(text.slice(from, to + 1)) as T;
  } catch {
    throw new Error('Réponse illisible. Relancez la lecture.');
  }
}

export function toReading(a: LoadedTPackArchive, text: string): Reading {
  const j = parseJson<{ anomalies?: { texte?: string; serie?: string; image?: number; certitude?: string }[]; normales?: string[]; non_evaluable?: string[]; synthese?: string }>(text);
  const words = (x: unknown) => (Array.isArray(x) ? x.map(String).filter(Boolean) : []);
  return {
    findings: (Array.isArray(j.anomalies) ? j.anomalies : []).filter((x) => x?.texte).map((x) => {
      const s = a.manifest.series[Number(/\d+/.exec(String(x.serie))?.[0]) - 1];
      const slice = Math.round(Number(x.image)) - 1;
      return { text: String(x.texte), seriesId: s && slice >= 0 && slice < s.sliceCount ? s.id : null, slice, sure: String(x.certitude ?? ''), state: 'open' as const };
    }),
    normals: words(j.normales).map((t) => ({ text: t, ok: false })),
    unseen: words(j.non_evaluable),
    summary: String(j.synthese ?? ''),
  };
}

export function split(text: string): { report?: string; note: string } {
  const report = /<cr>\s*([\s\S]*?)\s*<\/cr>/i.exec(text)?.[1].replace(/\*\*/g, '');
  const note = /<note>\s*([\s\S]*?)\s*<\/note>/i.exec(text)?.[1] ?? text.replace(/<cr>[\s\S]*?<\/cr>/i, '').trim();
  return { report, note };
}

const HEAD = /^(INDICATION|TECHNIQUE|COMPARAISON|R[ÉE]SULTATS?|CONCLUSION)\s*:?/i;
/** Copie avec titre et intitulés en gras, comme dans les trames du service. */
export async function copyReport(text: string) {
  const safe = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const lines = text.split('\n');
  const first = lines.findIndex((l) => l.trim());
  const html = lines
    .map((l, i) => {
      const m = HEAD.exec(l);
      return i === first ? `<b>${safe(l)}</b>` : m ? `<b>${safe(m[0])}</b>${safe(l.slice(m[0].length))}` : safe(l);
    })
    .join('<br>');
  await navigator.clipboard.write([
    new ClipboardItem({
      'text/plain': new Blob([text], { type: 'text/plain' }),
      'text/html': new Blob([`<div style="font-family:Calibri,sans-serif;font-size:12pt">${html}</div>`], { type: 'text/html' }),
    }),
  ]);
}
