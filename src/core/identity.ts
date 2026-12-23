import type { PedagogicalManifest } from '../types/manifest';

/**
 * Anonymisation. Décision du Dr Lefevre (23/12/2026) : elle a lieu à la conversion en .tpack, et n'importe quel DICOM peut être converti.
 * Un .tpack ne reprend que les pixels, la géométrie et quelques descriptions, nettoyées ici.
 * Vers une IA ne partent que des pixels redessinés et le texte tapé par le radiologue : aucune donnée du fichier.
 */

const plain = (t: string) => t.normalize('NFD').replace(/[̀-ͯ\0]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** Libellés d'anonymisation et civilités : ne désignent personne. */
const NEUTRAL = /^(dr|pr|mr|mme|mlle|m|cas|case|anon[a-z]*|patient[e]?|test|sans|nom|name|unknown|inconnu|removed|none|fantome|phantom)$/;
/** Abréviations d'imagerie, à garder même si un nom court leur ressemble. */
const SHORT = /^(ax|os|t1|t2|dp|pd|fs|ct|mr|irm|tdm|sag|cor|tra|gd|gre|tse|fse|ir|3d|2d|mou|dos|rx|l[1-5]|s1|c[1-7])$/;
/** Entourage d'un nom : disparaît avec lui (« M. », « patient: », initiale). */
const AROUND = /^(dr|pr|mr|mme|mlle|patiente?|nom|prenom|[a-z])$/;

/**
 * Mots qui désignent le patient, ses médecins ou son dossier, tirés de l'en-tête DICOM.
 * Ils servent à nettoyer les textes et ne sont jamais enregistrés.
 */
export function personalWords(fields: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const f of fields) {
    if (!f) continue;
    for (const part of f.split(/[\^=\\\s,;/]+/)) for (const w of [part, ...part.split(/[^\p{L}\p{N}]+/u)]) out.add(plain(w));
  }
  return [...out].filter((w) => w.length >= 2 && !NEUTRAL.test(w) && !(/^\d+$/.test(w) && w.length < 4));
}
/** Écritures habituelles d'une date de naissance DICOM (AAAAMMJJ). */
export function birthWords(date: string | undefined): string[] {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec((date ?? '').trim());
  return m ? [m[0], `${m[3]}${m[2]}${m[1]}`, `${m[3]}${m[2]}${m[1].slice(2)}`, m[1]] : [];
}

/** Efface les noms, même collés ou ponctués. `numbers` : efface aussi les dates complètes et les numéros longs. */
export function cleanText(text: string, words: string[], numbers = true): string {
  if (!text) return text;
  let t = text;
  if (numbers) {
    t = t
      .replace(/\S*\^\S*/g, ' ')
      .replace(/(?<!\d)\d{1,2}([/._-])\d{1,2}\1(?:\d{4}|\d{2})(?!\d)/g, ' ')
      .replace(/(?<![\d.,])\d{2,}(?:[ ._-]\d{2,})*(?![\d.,]\d)/g, (n) => (n.replace(/\D/g, '').length >= 7 ? ' ' : n))
      .replace(/\d{6,}/g, ' ');
  }
  const long = words.filter((w) => w.length >= 4);
  const short = new Set(words.filter((w) => w.length < 4 && !SHORT.test(w)));
  // Mots et séparateurs alternés : les mots sont aux rangs pairs.
  const bits = t.split(/([^\p{L}\p{N}\p{M}]+)/u);
  const gone = new Set<number>();
  for (let i = 0; i < bits.length; i += 2) {
    const w = plain(bits[i]);
    if (!w) continue;
    if (short.has(w) || long.some((x) => w.includes(x))) gone.add(i);
    // Nom coupé en deux ou trois morceaux : « NOM FICTIF » pour NOMFICTIF.
    for (const n of [2, 4]) {
      if (i + n >= bits.length) continue;
      const joined = Array.from({ length: n / 2 + 1 }, (_, k) => plain(bits[i + k * 2])).join('');
      if (long.includes(joined)) for (let k = 0; k <= n; k += 2) gone.add(i + k);
    }
  }
  if (gone.size) {
    for (const i of [...gone]) for (const j of [i - 2, i + 2]) if (bits[j] !== undefined && AROUND.test(plain(bits[j]))) gone.add(j);
    t = bits.map((b, i) => (gone.has(i) ? '' : i % 2 && (gone.has(i - 1) || gone.has(i + 1)) ? (/\n/.test(b) ? '\n' : ' ') : b)).join('');
  }
  if (t === text) return text;
  return t.replace(/[ \t]{2,}/g, ' ').replace(/^[\s_.,;:-]+|[\s_,;:-]+$/g, '');
}

/** Dernier passage, juste avant d'écrire un .tpack, quelle que soit la conversion. */
export function cleanManifest(m: PedagogicalManifest, words: string[]): PedagogicalManifest {
  const tag = (t: string) => cleanText(t, words);
  // Texte rédigé par le radiologue : seuls les noms de l'en-tête sont effacés, pas ses dates.
  const prose = (t: string | undefined) => (t ? cleanText(t, words, false) : t);
  return {
    ...m,
    caseId: /^dicom-[0-9a-f]{10}$/.test(m.caseId) ? m.caseId : tag(m.caseId).replace(/\s+/g, '_') || 'CAS',
    title: tag(m.title) || 'Examen',
    ...(m.anatomicalRegion ? { anatomicalRegion: tag(m.anatomicalRegion) || undefined } : {}),
    ...(m.clinicalHistory ? { clinicalHistory: prose(m.clinicalHistory) } : {}),
    ...(m.diagnosis ? { diagnosis: prose(m.diagnosis) } : {}),
    series: m.series.map((s, i) => ({
      ...s,
      description: tag(s.description) || `Série ${i + 1}`,
      slices: s.slices.map((x) => (x.annotations?.some((a) => a.label) ? { ...x, annotations: x.annotations.map((a) => (a.label ? { ...a, label: prose(a.label) } : a)) } : x)),
    })),
  };
}

/** Une date complète, un numéro long ou une forme NOM^PRENOM n'a rien à faire dans un texte destiné à sortir. */
export const looksPersonal = (text: string) =>
  /\^|\d{7,}|\b\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b|\bn[ée]+e? le\b/i.test(text);

/** Contrat avec l'application : les images envoyées sont redessinées et ne portent aucune donnée du fichier. */
export const SEND_RULE = 2;
