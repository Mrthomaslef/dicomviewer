import type { PedagogicalManifest } from '../types/manifest';
import { isCommonWord } from './vocabulary';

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

const tidy = (t: string) => t.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.;)])/g, '$1').replace(/\(\s*\)/g, '').replace(/^[\s_.,;:-]+|[\s_,;:-]+$/g, '');
/** Mots et séparateurs alternés : les mots sont aux rangs pairs. */
const cut = (t: string) => t.split(/([^\p{L}\p{N}\p{M}]+)/u);
/** Retire les mots marqués, en gardant un séparateur simple. */
const without = (bits: string[], gone: Set<number>) =>
  bits.map((b, i) => (gone.has(i) || (i % 2 && gone.has(i - 1) && gone.has(i + 1)) ? (i % 2 ? ' ' : '') : i % 2 && (gone.has(i - 1) || gone.has(i + 1)) ? (/\n/.test(b) ? '\n' : b.replace(/[^\s,.;)]+/g, ' ') || ' ') : b)).join('');

/**
 * Description technique (série, examen, région) : efface les noms, même collés ou ponctués, les dates complètes et les numéros longs.
 * Le vocabulaire d'imagerie est protégé d'abord : « EPAULE » reste, même si le patient s'appelle Paul.
 */
export function cleanText(text: string, words: string[]): string {
  if (!text) return text;
  const t = text
    .replace(/\S*\^\S*/g, ' ')
    .replace(/(?<!\d)\d{1,2}([/._-])\d{1,2}\1(?:\d{4}|\d{2})(?!\d)/g, ' ')
    .replace(/(?<![\d.,])\d{2,}(?:[ ._-]\d{2,})*(?![\d.,]\d)/g, (n) => (n.replace(/\D/g, '').length >= 7 ? ' ' : n))
    .replace(/\d{6,}/g, ' ');
  const long = words.filter((w) => w.length >= 4).sort((a, b) => b.length - a.length);
  const all = new Set(words.filter((w) => !SHORT.test(w)));
  const bits = cut(t);
  const gone = new Set<number>();
  for (let i = 0; i < bits.length; i += 2) {
    const w = plain(bits[i]);
    if (!w || isCommonWord(w)) continue;
    if (all.has(w)) gone.add(i);
    else {
      // Nom collé : ce qui reste autour doit être vide, un chiffre ou un mot connu, sauf si le nom a au moins 6 lettres.
      // Un nom court perdu dans un mot inconnu ne prouve rien : on garde le mot.
      let rest = w;
      const parts = () => rest.split('|').filter((x) => x && !/^\d+$/.test(x));
      // Le plus long d'abord, et on s'arrête dès qu'il ne reste que des mots connus : EPAULE n'est pas redécoupé pour Paul.
      for (const x of long) {
        if (rest !== w && parts().every(isCommonWord)) break;
        rest = rest.split(x).join('|');
      }
      if (rest !== w) {
        const left = parts();
        const sure = long.some((x) => x.length >= 6 && w.includes(x));
        // « passage » n'est pas « pas » + Sage : un reste court ne compte que pour un nom long.
        if (left.length === 1 && isCommonWord(left[0]) && (sure || left[0].length >= 4)) bits[i] = left[0].toUpperCase();
        else if (!left.length || sure) gone.add(i);
      }
    }
    // Nom coupé en morceaux : « NOM FICTIF » pour NOMFICTIF.
    for (const n of [2, 4]) {
      if (i + n >= bits.length) continue;
      const parts = Array.from({ length: n / 2 + 1 }, (_, k) => plain(bits[i + k * 2]));
      if (!parts.every(isCommonWord) && parts.join('').length >= 6 && long.includes(parts.join(''))) for (let k = 0; k <= n; k += 2) gone.add(i + k);
    }
  }
  for (const i of [...gone]) for (const j of [i - 2, i + 2]) if (bits[j] !== undefined && AROUND.test(plain(bits[j]))) gone.add(j);
  const out = without(bits, gone);
  return out === text ? text : tidy(out);
}

/**
 * Texte rédigé par le radiologue : efface seulement un nom de l'en-tête écrit en mot entier avec une majuscule,
 * ou un numéro de dossier. Un mot médical ou courant n'est jamais touché ; dans le doute, le mot reste.
 */
export function cleanProse(text: string, words: string[]): string {
  if (!text) return text;
  const names = new Set(words.filter((w) => w.length >= 3 && !/^\d{1,5}$/.test(w)));
  const bits = cut(text);
  const gone = new Set<number>();
  const hit = (i: number) => bits[i] !== undefined && names.has(plain(bits[i])) && !isCommonWord(bits[i]);
  for (let i = 0; i < bits.length; i += 2) {
    if (!hit(i)) continue;
    // En minuscules, c'est probablement un mot courant, sauf si nom et prénom se suivent.
    if (/^\p{Lu}|^\d+$/u.test(bits[i]) || hit(i - 2) || hit(i + 2)) gone.add(i);
  }
  if (!gone.size) return text;
  for (const i of [...gone]) if (/^(m|mr|mme|mlle|monsieur|madame)$/.test(plain(bits[i - 2] ?? ''))) gone.add(i - 2);
  return tidy(without(bits, gone));
}

/** Dernier passage, juste avant d'écrire un .tpack, quelle que soit la conversion. */
export function cleanManifest(m: PedagogicalManifest, words: string[]): PedagogicalManifest {
  const tag = (t: string) => cleanText(t, words);
  const prose = (t: string | undefined) => (t ? cleanProse(t, words) : t);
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
