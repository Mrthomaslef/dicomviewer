// L'anonymisation a lieu à la conversion : aucun nom de l'en-tête ne doit rester dans le .tpack écrit,
// ni dans son texte, ni dans ses noms de dossiers, avec les deux conversions. Tous les noms sont inventés.
import { build } from 'esbuild';
import { unzipSync, strFromU8 } from 'fflate';
import { File } from 'node:buffer';
import { dicom, el, seq } from './dicom.mjs';
globalThis.File ??= File;
globalThis.navigator ??= { userAgent: '', maxTouchPoints: 0 };
// Le contenu des images n'est pas en cause ici : un dessin minimal suffit.
globalThis.ImageData ??= class { constructor(w, h) { this.data = new Uint8ClampedArray(w * h * 4); } };
const ctx = { createImageData: (w, h) => new ImageData(w, h), putImageData() {}, drawImage() {}, fillRect() {} };
globalThis.document ??= { createElement: () => ({ getContext: () => ctx, toBlob: (f) => f(new Blob(['image'])) }) };
const src = new URL('../src/core', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
const bundle = await build({
  stdin: { contents: "export { readDicomExams, dicomToTPack } from './dicomExam'; export { parseDicomFiles } from './dicomReader'; export { buildTPackArchive } from './tpackBuilder'; export { overviewText } from './aiReport'; export { cleanText, cleanProse, personalWords } from './identity';", resolveDir: src, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'error', define: { 'import.meta.url': '"http://localhost/"' },
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
let bad = 0;
const ok = (name, good, info = '') => { if (!good) bad++; console.log(good ? ' ok ' : 'FAIL', name, info); };
const LEAK = /nom.?fictif|casenom|lucas|manon|paul|hopital|1234567|80.?1234.?5678|19800101|01.?01.?(19)?80|1\.2\.3|\blu\b/i;
const everything = (bytes) => { const z = unzipSync(bytes); return `${Object.keys(z).join('\n')}\n${strFromU8(z['manifest.json'])}`; };

/** Conversion de l'import, puis celle du Studio telle que l'écran la prépare. */
async function convert(fields, typed = {}) {
  const files = Array.from({ length: 6 }, (_, k) => new File([dicom(fields, { k, size: 16 })], `NOMFICTIF_${k}.dcm`));
  const [exam] = await m.readDicomExams(files, false);
  const list = await m.parseDicomFiles(files);
  const raw = fields['0008103e']?.[1] ?? 'AX OS';
  const studio = (description, slug) => m.buildTPackArchive({
    caseId: 'CT-GENOU-ID-01', title: 'CT-GENOU-ID-01', modality: 'CT', anatomicalRegion: list[0].bodyPartExamined, ...typed,
    seriesOptions: list.map((s, i) => ({ series: s, seriesId: `s${i + 1}_ct_${slug.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 18)}`, description, startIndex: 0, endIndex: s.slices.length - 1, step: 1, capMatrix512: true, doublePackCt: false, fullDepth: true, customWindowCenter: 50, customWindowWidth: 350, masks: [], annotationsByOriginalSlice: typed.label ? { 0: [{ id: 'a', type: 'text', points: [[0, 0]], label: typed.label }] } : {} })),
  });
  return {
    import: everything(await m.dicomToTPack(exam)),
    studio: everything(await studio(list[0].description, list[0].description)),
    // Dernier passage seul : même si l'écran transmettait le texte brut, l'écriture doit le nettoyer.
    'studio, texte brut': everything(await studio(raw, raw)),
    'texte pour l’IA': m.overviewText(exam, exam.manifest.series.map((s) => s.id)),
    ecran: JSON.stringify(exam.manifest) + list.map((s) => s.description),
  };
}
async function check(name, fields, keep = 'AX OS', typed) {
  const out = await convert(fields, typed);
  for (const [where, text] of Object.entries(out)) {
    const leak = LEAK.exec(text);
    const lost = !['texte pour l’IA', 'studio, texte brut'].includes(where) && !text.includes(keep);
    if (leak || lost) ok(`${name} (${where})`, false, leak ? `reste : ${leak[0]}` : `perdu : ${keep}`);
  }
  ok(name, !Object.values(out).some((t) => LEAK.test(t)), JSON.parse(out.import.slice(out.import.indexOf('{'))).series[0].description);
}
const pn = (v) => ({ '00100010': ['PN', v] });
const desc = (v, name = 'NOMFICTIF^LUCAS') => ({ ...pn(name), '0008103e': ['LO', v] });
await check('en-tête complet', { ...pn('NOMFICTIF^LUCAS'), '00100030': ['DA', '19800101'], '00100020': ['LO', '8012345678'], '00080080': ['LO', 'HOPITAL FICTIF'], '00091001': ['LO', 'NOMFICTIF'], '00081140': seq('00081140', el('00100010', 'PN', 'NOMFICTIF^MANON')) });
await check('CASENOM^PAUL', { ...pn('CASENOM^PAUL'), '00100020': ['LO', '1234567'], '0008103e': ['LO', 'AX OS CASENOM 1234567'] });
for (const t of ['NOMFICTIF Lucas', 'NOMFICTIF.LUCAS', 'LUCASNOMFICTIF', 'M.NOMFICTIF', 'patient:NOMFICTIF', 'NOMFICTIF2', 'NOMFICTIF^LUCAS', 'nomfictif_lucas', '(Nom Fictif)', 'NOMFICTIF-LUCAS', '80 1234 5678', '010180', '01/01/1980', '01.01.80', '19800101']) await check(`« ${t} »`, desc(`AX OS ${t}`));
await check('D’NOMFICTIF dans l’en-tête', desc('AX OS D NOMFICTIF', "D'NOMFICTIF^LUCAS"));
await check('nom seulement dans une séquence', { '00081140': seq('00081140', el('00100010', 'PN', 'NOMFICTIF^MANON')), '0008103e': ['LO', 'AX OS NOMFICTIF'] });
await check('titre d’examen', { ...pn('NOMFICTIF^LUCAS'), '00081030': ['LO', 'GENOU NOMFICTIF.LUCAS'] });
await check('région', { ...pn('NOMFICTIF^LUCAS'), '00180015': ['CS', 'KNEE NOMFICTIF'] }, 'KNEE');
await check('textes tapés dans le Studio', pn('NOMFICTIF^LUCAS'), 'AX OS', { caseId: 'CT-GENOU-NOMFICTIF-01', title: 'Genou de M. NOMFICTIF', clinicalHistory: 'Lucas, douleur', diagnosis: 'Fracture (NOMFICTIF)', label: 'fracture NOMFICTIF' });
// Rien d'utile ne doit être abîmé
const words = m.personalWords(['NOMFICTIF^LUCAS', '8012345678', 'LI^AX', 'ROY^OS']);
for (const t of ['GENOU', 'AX T1', 'IRM GENOU DROIT', 'T2 fs tse Coro DRB', 'Bassin Mou 1,00', 'i-Spiral  2.0  B30f', 'TISSU MOU TF-H', 'InPhase: Ax T1 Flex DL', 'S9 — SAG T1 DRB', 'IRM 2021-03 SAG DP FS 3D', 'Rachis L4-L5', 'TAP 512x512 1.25 mm', 'AX OS 0.6/0.3']) ok(`intact : ${t}`, m.cleanText(t, words) === t, m.cleanText(t, words) === t ? '' : m.cleanText(t, words));
/** Un patient dont le nom est aussi un mot, ou se cache dans un mot : sur les deux conversions, texte exact attendu. */
async function exact(header, series, wanted, prose = []) {
  const files = Array.from({ length: 5 }, (_, k) => new File([dicom({ ...pn(header), '0008103e': ['LO', series] }, { k, size: 16 })], `f${k}.dcm`));
  const read = (bytes) => JSON.parse(strFromU8(unzipSync(bytes)['manifest.json']));
  const [exam] = await m.readDicomExams(files, false);
  const list = await m.parseDicomFiles(files);
  const got = [read(await m.dicomToTPack(exam)).series[0].description];
  const write = (t) => m.buildTPackArchive({ caseId: 'CT-X-1', title: 'CT-X-1', modality: 'CT', anatomicalRegion: series, clinicalHistory: t, diagnosis: t, seriesOptions: list.map((s) => ({ series: s, seriesId: 's1_ct', description: series, startIndex: 0, endIndex: 4, step: 1, capMatrix512: true, doublePackCt: false, fullDepth: false, customWindowCenter: 50, customWindowWidth: 350, masks: [], annotationsByOriginalSlice: { 0: [{ id: 'a', type: 'text', points: [[0, 0]], label: t }] } })) });
  const a = read(await write(prose[0]?.[0] ?? ''));
  got.push(a.series[0].description, a.anatomicalRegion);
  ok(`${header} : ${series} -> ${wanted}`, got.every((x) => x === wanted), got.every((x) => x === wanted) ? '' : JSON.stringify(got));
  for (const [t, w = t] of prose) {
    const r = read(await write(t));
    const three = [r.clinicalHistory, r.diagnosis, r.series[0].slices[0].annotations[0].label];
    ok(`${header} : « ${t} » -> « ${w} »`, three.every((x) => x === w), three.every((x) => x === w) ? '' : JSON.stringify(three));
  }
}
await exact('NOMFICTIF^PAUL', 'AX EPAULE DROITE', 'AX EPAULE DROITE', [['Conflit de l’épaule droite'], ['Conflit de l\'épaule droite'], ['Épaulement osseux'], ['Paul, conflit de l’épaule', 'conflit de l’épaule']]);
await exact('NOMFICTIF^PAUL', 'EPAULE PAUL', 'EPAULE');
await exact('NOMFICTIF^PAUL', 'ÉPAULE', 'ÉPAULE');
await exact('NOMFICTIF^PAUL', 'EPAULENOMFICTIF', 'EPAULE');
await exact('DROIT^LUCAS', 'SAG GENOU DROIT', 'SAG GENOU DROIT', [['Rupture du LCA droit'], ['Rupture du LCA Droit'], ['GENOU DROIT : RUPTURE DU LCA'], ['Fracture de la cheville droite']]);
await exact('LONG^MARC', 'AX BICEPS LONG', 'AX BICEPS LONG', [['Tendon du long biceps'], ['Longue portion du biceps'], ['Marc a mal', 'a mal']]);
await exact('NOMFICTIF^REMI', 'AX PREMIER RAYON', 'AX PREMIER RAYON', [['Fracture du premier métatarsien'], ['Premier métatarsien']]);
await exact('NOMFICTIF^ANNE', 'AX ANNEAU PELVIEN', 'AX ANNEAU PELVIEN', [['Douleur depuis une année'], ['Fracture de l’anneau pelvien'], ['Année 2020, puis annexe']]);
await exact('PETIT^ROSE', 'AX PETIT BASSIN', 'AX PETIT BASSIN', [['Fracture du petit trochanter'], ['Petit épanchement']]);
await exact('GAUCHE^CLAIRE', 'COR HANCHE GAUCHE', 'COR HANCHE GAUCHE', [['Hanche gauche, lésion claire']]);
await exact('SAGE^REMI', 'AX PASSAGE VISSAGE REMISE', 'AX PASSAGE VISSAGE REMISE');
await exact('NOMFICTIF^PAUL', 'AX GENOUPAUL', 'AX GENOU');
await exact('MARCHE^TOM', 'AX TOMODENSITOMETRIE', 'AX TOMODENSITOMETRIE', [['Boiterie à la marche. Marche difficile']]);
await exact('COSTA^LEA', 'AX COSTAL', 'AX COSTAL', [['Fracture costale, pléural']]);
await exact('NOMFICTIF^LUCAS', 'AX OS', 'AX OS', [['Genou de M. NOMFICTIF, opéré le 12/03/2020', 'Genou de, opéré le 12/03/2020'], ['Vu par lucas nomfictif ce jour', 'Vu par ce jour'], ['Ligne 1\nLigne 2']]);
console.log(bad ? `${bad} échec(s)` : 'Conversions : rien de nominatif ne reste, aucun mot utile perdu');
process.exit(bad ? 1 : 0);
