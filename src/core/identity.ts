import type dicomParser from 'dicom-parser';

/**
 * Preuve d'anonymisation d'un DICOM. Règle : refus par défaut.
 * On ne cherche pas à reconnaître un nom. Chaque champ non vide doit être soit un champ technique de la liste,
 * soit un code d'anonymisation connu, comparé en entier. Tout le reste refuse le fichier, champs privés compris.
 */
export const IDENTITY_RULE = 2;
export interface IdentityCheck {
  rule: number;
  ok: boolean;
  /** Champs en cause, jamais leur contenu. */
  why?: string[];
}

const LABEL = /^(?:anon|anonyme|anonymes|anonymous|anonymized|anonymised|anonymise|anonymisee|deidentified|de-identified|removed|deleted|none|unknown|inconnu|x{2,}|cas|case|sujet|subject|patient|test|fantome|phantom|tpack)(?:[\s_-]*\d{1,4})?$/;

/** Vide, ou uniquement des libellés d'anonymisation, éventuellement suivis d'un numéro de 4 chiffres au plus. */
export function isNeutral(value: string): boolean {
  const parts = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f\0]/g, '')
    .toLowerCase()
    .split(/[\^=\\]/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!parts.length) return true;
  return parts.some((x) => LABEL.test(x)) && parts.every((x) => LABEL.test(x) || /^\d{1,4}$/.test(x));
}
const neutralId = (v: string) => isNeutral(v) || /^0+$/.test(v) || /^([0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64})$/i.test(v);
const neutralBirth = (v: string) => /^(|19000101|00010101|00000000)$/.test(v);

const set = (group: string, list: string) => list.split(' ').map((e) => `x${group}${e}`);
/** Champs techniques : aucun ne sert à désigner une personne ou un établissement. */
const TECHNICAL = new Set([
  ...set('0002', '0001 0002 0003 0010 0012 0013'),
  ...set('0008', '0001 0005 0008 0012 0013 0014 0016 0018 001a 0020 0021 0022 0023 002a 0030 0031 0032 0033 0056 0060 0061 0064 0068 0070 0100 0102 0103 0104 0105 0106 0107 010b 010c 010d 010f 0117 0201 1030 103e 1090 1150 1155 1160 1195 2111 2218 9007 9205 9206 9207 9208 9209 9215 3001 3010'),
  ...set('0010', '0040 1010 1020 1030 21c0 2203'),
  ...set('0012', '0062 0063'),
  ...set('0032', '1060'),
  ...set('0040', '0007 0244 0245 0250 0251 0254 9096 9210 9211 9212 9216 9224 9225'),
  ...set('2050', '0020'),
]);
/** Dans les groupes d'acquisition, de position et d'image, ces champs peuvent porter un texte libre ou un lieu. */
const FREE = new Set([
  ...set('0018', '1002 1003 1004 1005 1007 1008 1009 100a 100b 4000 700a 9367 9371 9373 9424 9937 a001 a002 a003'),
  ...set('0020', '1070 3401 3402 3403 3404 3405 3406 4000 9158 9453'),
  ...set('0028', '4000'),
]);
const DESCRIPTION = new Set(['x00081030', 'x0008103e', 'x00082111', 'x00181030', 'x00181400', 'x00321060', 'x00400007', 'x00400254']);
/** Valeurs binaires ou identifiants techniques : ne peuvent pas contenir un nom. */
const BINARY = new Set(['US', 'SS', 'UL', 'SL', 'FL', 'FD', 'AT', 'UI']);

/** Un nombre long, une date complète ou une forme NOM^PRENOM n'a rien à faire dans un texte destiné à sortir. */
export const looksPersonal = (text: string) => /\^|\d{7,}|\b\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b|\bn[ée]+e? le\b/i.test(text);

const NAMES: Record<string, string> = {
  x00100010: 'nom du patient', x00100020: 'identifiant du patient', x00100030: 'date de naissance', x00080050: 'numéro d’examen',
  x00080080: 'établissement', x00080081: 'adresse de l’établissement', x00080090: 'médecin demandeur', x00081010: 'nom du poste',
  x00081040: 'service', x00081050: 'médecin', x00081060: 'médecin', x00081070: 'opérateur', x00101001: 'autres noms',
  x00101000: 'autres identifiants', x00101040: 'adresse', x00102154: 'téléphone', x00200010: 'numéro d’examen', x00104000: 'commentaires',
};
const label = (tag: string) => {
  const code = `${tag.slice(1, 5)},${tag.slice(5)}`.toUpperCase();
  return NAMES[tag] ? `${NAMES[tag]} (${code})` : parseInt(tag.slice(4, 5), 16) % 2 ? `champ privé (${code})` : `champ inattendu (${code})`;
};

function text(d: dicomParser.DataSet, e: dicomParser.Element): string {
  const b = d.byteArray.subarray(e.dataOffset, e.dataOffset + e.length);
  let out = '';
  for (let i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
  return out.replace(/[\0\s]+$/, '').replace(/^\s+/, '');
}

const blank = (d: dicomParser.DataSet, e: dicomParser.Element) =>
  d.byteArray.subarray(e.dataOffset, e.dataOffset + e.length).every((b: number) => b === 0 || b === 32);

function walk(d: dicomParser.DataSet, bad: Set<string>, depth: number) {
  for (const e of Object.values(d.elements)) {
    const tag = e.tag;
    if (tag === 'x7fe00010' || /^xfffe/.test(tag) || tag.endsWith('0000')) continue;
    const odd = parseInt(tag.slice(4, 5), 16) % 2 === 1;
    if (odd || tag === 'xfffcfffc') {
      if (e.items?.length || e.hadUndefinedLength || !blank(d, e)) bad.add(label(tag));
      continue;
    }
    if (e.items) {
      for (const item of e.items) {
        if (item.dataSet && depth < 12) walk(item.dataSet, bad, depth + 1);
        else if (item.length) bad.add(label(tag));
      }
      continue;
    }
    if (e.length === 0) continue;
    if (e.vr === 'SQ' || e.fragments) {
      bad.add(label(tag));
      continue;
    }
    if (blank(d, e)) continue;
    const v = e.length > 20000 ? '?' : text(d, e);
    if (tag === 'x00100030') {
      if (!neutralBirth(v)) bad.add(label(tag));
    } else if (tag === 'x00100020') {
      if (!neutralId(v)) bad.add(label(tag));
    } else if (tag === 'x00200010') {
      if (!isNeutral(v) && !/^\d{1,2}$/.test(v)) bad.add(label(tag));
    } else if (tag === 'x00280301') {
      if (v.toUpperCase() !== 'NO') bad.add('texte incrusté déclaré (0028,0301)');
    } else if (tag === 'x00080016' && /^1\.2\.840\.10008\.5\.1\.4\.1\.1\.7(\.|$)/.test(v)) bad.add('capture d’écran (0008,0016)');
    else if (e.vr === 'PN') {
      if (!isNeutral(v)) bad.add(label(tag));
    } else if (DESCRIPTION.has(tag)) {
      if (looksPersonal(v)) bad.add(`texte suspect dans une description (${tag.slice(1, 5)},${tag.slice(5)})`.toLowerCase());
    } else if (TECHNICAL.has(tag) || (e.vr && BINARY.has(e.vr))) continue;
    else if (/^x(0018|0020|0028|0054)/.test(tag) && !FREE.has(tag)) continue;
    else if (!isNeutral(v)) bad.add(label(tag));
  }
}

/** Contrôle un en-tête complet. `whole` : rien n'existe dans le fichier au-delà de ce qui a été lu. */
export function checkIdentity(d: dicomParser.DataSet, whole: boolean): string[] {
  const bad = new Set<string>();
  // Un nom ou un identifiant absent du fichier est accepté, comme un champ vide.
  walk(d, bad, 0);
  if (!whole) bad.add('données après l’image');
  return [...bad];
}

export const proven = (c: IdentityCheck | undefined) => c?.ok === true && c.rule === IDENTITY_RULE;
