/**
 * Anonymisation. Décision du Dr Lefevre (23/12/2026) : elle a lieu à la conversion en .tpack, et n'importe quel DICOM peut être converti.
 * Un .tpack ne reprend que les pixels, la géométrie et quelques descriptions, nettoyées ici.
 * Vers une IA ne partent que des pixels redessinés et le texte tapé par le radiologue : aucune donnée du fichier.
 */

/** Mots qui désignent le patient ou un intervenant, à effacer des descriptions. Ils ne sont jamais enregistrés. */
export function personalWords(fields: (string | undefined)[]): string[] {
  const words = fields.flatMap((f) => (f ?? '').split(/[\^=\\\s,;/_-]+/)).map((w) => plain(w)).filter((w) => w.length >= 2);
  return [...new Set(words)].filter((w) => !/^(dr|pr|mr|mme|cas|case|anon\w*|patient|test|sans|nom)$/.test(w));
}
const plain = (t: string) => t.normalize('NFD').replace(/[̀-ͯ\0]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Description sans nom, date complète ni numéro long. */
export function cleanText(text: string, words: string[]): string {
  if (!text) return text;
  const known = new Set(words);
  return text
    .replace(/[^\s^]*\^[^\s]*/g, ' ')
    .replace(/\b\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b|\d{7,}/g, ' ')
    .split(/([\s,;/_()-]+)/)
    .map((w) => (known.has(plain(w)) ? '' : w))
    .join('')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Une date complète, un numéro long ou une forme NOM^PRENOM n'a rien à faire dans un texte destiné à sortir. */
export const looksPersonal = (text: string) =>
  /\^|\d{7,}|\b\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b|\bn[ée]+e? le\b/i.test(text);

/** Contrat avec l'application : les images envoyées sont redessinées et ne portent aucune donnée du fichier. */
export const SEND_RULE = 2;
