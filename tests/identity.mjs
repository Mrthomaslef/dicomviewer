// Aucun DICOM ne doit pouvoir partir vers une IA sans preuve d'anonymisation. Tous les noms sont inventés.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { File } from 'node:buffer';
import { dicom, el, seq } from './dicom.mjs';
globalThis.File ??= File;
const out = await build({ entryPoints: [new URL('../src/core/dicomReader.ts', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'error' });
const { parseDicomFile } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString('base64')}`);
let bad = 0;
const check = async (name, blocked, bytes) => {
  const s = await parseDicomFile(new File([bytes], 'x.dcm'), { headerOnly: true });
  const refused = !s || s.identity.length > 0;
  if (refused !== blocked) bad++;
  console.log(refused === blocked ? ' ok ' : 'FAIL', blocked ? 'refusé ' : 'accepté', name, s ? s.identity.join(' ; ') : 'illisible');
};
const pn = (v) => ({ '00100010': ['PN', v] });
const id = (v) => ({ '00100020': ['LO', v] });
const da = (v) => ({ '00100030': ['DA', v] });
// Les quatre fuites constatées sur la 2.3.0
await check('NOMFICTIF^LUCAS sans date', true, dicom(pn('NOMFICTIF^LUCAS')));
await check('NOMFICTIF^MANON sans date', true, dicom(pn('NOMFICTIF^MANON')));
await check('CASENOM^PAUL, identifiant 1234567', true, dicom({ ...pn('CASENOM^PAUL'), ...id('1234567') }));
await check('NOMFICTIF^LUCAS né le 19800101', true, dicom({ ...pn('NOMFICTIF^LUCAS'), ...da('19800101') }));
// Un seul élément identifiant suffit
await check('prénom seul', true, dicom(pn('^LUCAS')));
await check('nom seul', true, dicom(pn('NOMFICTIF')));
await check('nom court', true, dicom(pn('LI')));
await check('nom accentué', true, dicom(pn('NOMFICTIF^ZO\xcb')));
await check('libellé suivi d’un nom', true, dicom(pn('ANONYME^NOMFICTIF')));
await check('libellé et prénom', true, dicom(pn('PATIENT LUCAS')));
await check('identifiant seul, 7 chiffres', true, dicom(id('1234567')));
await check('identifiant seul, forme IPP', true, dicom(id('8012345678')));
await check('identifiant court', true, dicom(id('4821')));
await check('date de naissance seule', true, dicom(da('19800101')));
await check('numéro d’examen', true, dicom({ '00080050': ['SH', 'A12345'] }));
await check('médecin demandeur', true, dicom({ '00080090': ['PN', 'MEDECINFICTIF^ANNE'] }));
await check('établissement', true, dicom({ '00080080': ['LO', 'HOPITAL FICTIF'] }));
await check('autres noms', true, dicom({ '00101001': ['PN', 'NOMFICTIF^AUTRE'] }));
await check('commentaires', true, dicom({ '00104000': ['LT', 'vu avec NOMFICTIF'] }));
await check('commentaire d’image', true, dicom({ '00204000': ['LT', 'NOMFICTIF'] }));
await check('nom dans un champ privé', true, dicom({ '00091001': ['LO', 'NOMFICTIF^LUCAS'] }));
await check('champ privé binaire', true, dicom({ '00291010': ['UN', Buffer.from([1, 2, 3, 4])] }));
await check('nom dans une séquence', true, dicom({ '00081140': seq('00081140', el('00100010', 'PN', 'NOMFICTIF^LUCAS')) }));
await check('champ inconnu', true, dicom({ '00130010': ['LO', 'X'], '40001234': ['LO', 'NOMFICTIF'] }));
await check('nom dans la description', true, dicom({ '0008103e': ['LO', 'NOMFICTIF^LUCAS'] }));
await check('texte incrusté déclaré', true, dicom({ '00280301': ['CS', 'YES'] }));
await check('capture d’écran', true, dicom({ '00080016': ['UI', '1.2.840.10008.5.1.4.1.1.7'] }));
await check('nom placé après l’image', true, dicom({}, { after: el('88880010', 'LO', 'NOMFICTIF^LUCAS') }));
await check('nom dans le bourrage final', true, dicom({}, { after: el('fffcfffc', 'OB', 'NOMFICTIF^LUCAS') }));
await check('octets quelconques après l’image', true, dicom({}, { after: Buffer.from('NOMFICTIF') }));
// Fichiers réellement anonymisés
await check('tout vide', false, dicom());
await check('bourrage final vide', false, dicom({}, { after: el('fffcfffc', 'OB', Buffer.alloc(32)) }));
for (const n of ['ANONYME', 'ANONYME^01', 'Anonymous', 'ANON^ANON', 'CAS-14', 'Cas 14', 'Patient 3', 'TEST', 'FANTOME', 'REMOVED', 'XXXX']) await check(n, false, dicom({ ...pn(n), ...id(n), ...da('19000101') }));
await check('médecin et établissement codés, champ privé vide', false, dicom({ '00080080': ['LO', 'ANONYME'], '00080090': ['PN', 'ANONYME'], '00091001': ['LO', ''], '00101010': ['AS', '030Y'], '00100040': ['CS', 'F'] }));
console.log(bad ? `${bad} échec(s)` : 'Tous les contrôles sont bons');
process.exit(bad ? 1 : 0);
