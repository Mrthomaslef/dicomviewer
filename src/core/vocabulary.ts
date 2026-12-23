/**
 * Mots à ne jamais effacer, même s'ils sont aussi un nom ou en contiennent un (Droit, Long, Petit ; « épaule » contient Paul).
 * Sans accents ; les pluriels et féminins réguliers sont reconnus.
 */
const WORDS = `
droit gauche bilateral unilateral dg gd lateral medial median anterieur posterieur superieur inferieur proximal distal interne externe
profond superficiel central peripherique axial coronal sagittal transverse transversal oblique frontal horizontal vertical dorsal ventral palmaire plantaire
radial ulnaire cubital tibial fibulaire peronier femoral humeral haut bas milieu moyen tiers avant arriere devant derriere dessus dessous
left right both side lateral medial anterior posterior superior inferior proximal distal upper lower mid middle
tete crane cou face epaule bras avant coude poignet main doigt pouce index majeur annulaire auriculaire hanche bassin pelvis cuisse genou jambe cheville
pied orteil hallux talon avantpied arrierepied rachis colonne cervical thoracique dorsal lombaire lombosacre sacrum sacre sacroiliaque coccyx thorax abdomen
paroi membre extremite articulation os corps entier hemicorps peau muscle tendon ligament cartilage menisque labrum bourrelet capsule synoviale bourse nerf
veine artere vaisseau graisse moelle cortical corticale medullaire diaphyse metaphyse epiphyse apophyse physe tubercule tuberosite epicondyle condyle plateau
trochlee patella rotule femur tibia fibula perone humerus radius ulna cubitus clavicule scapula omoplate sternum cote vertebre disque pedicule lame
epineuse facette astragale talus calcaneus calcaneum naviculaire scaphoide lunatum triquetrum pisiforme trapeze trapezoide capitatum hamatum cuboide cuneiforme
metatarsien metacarpien phalange metatarse metacarpe tarse carpe malleole acetabulum cotyle trochanter ilion iliaque ischion pubis symphyse
adducteur abducteur ischiojambier quadriceps biceps triceps deltoide supraepineux infraepineux subscapulaire teres coiffe rotateur psoas fessier gluteal
gastrocnemien soleaire achille plantaris hoffa lca lcp lcm lcl ltfa tfcc ecu
shoulder arm elbow wrist hand finger thumb hip thigh knee leg ankle foot toe heel spine neck head skull chest pelvis cervical thoracic lumbar sacral
body whole bone joint soft tissue upperlowerlimb lspine cspine tspine extremity forearm
irm mri tdm ct scanner radio radiographie echo echographie doppler arthroscanner arthroirm arthro angio angioscanner scintigraphie tep pet
sequence serie coupe plan reconstruction reformat fenetre osseuse osseux mou molle molles parties tissu tissus mous dur filtre injection injecte
gado gadolinium contraste sans avec apres retard tardif precoce phase opposition inphase outphase water fat fatsat stir flair space cube vibe dixon
flash blade propeller diffusion perfusion adc dwi mip minip mpr spin gradient turbo fast fse tse spir spair petra zte cor coro sag ax tra trans transv
trt rep comp compo combo drb caipi iso isotropic isotrope spiral dual energy energie monochromatic topogramme topo localizer localisateur scout reperage survey
face profil incidence charge debout couche position mise place dynamique comparatif controle suivi bilan preop postop preoperatoire postoperatoire
rupture fissure dechirure fracture trait deplacement luxation subluxation entorse contusion oedeme epanchement synovite tenosynovite tendinopathie
tendinite bursite arthrose arthrite arthropathie chondropathie chondrocalcinose calcification ossification osteophyte geode kyste kystique ganglion
tumeur tumoral lesion masse nodule metastase osteome osteoide chondrome enchondrome lipome sarcome myxome hemangiome fibrome schwannome neurinome
osteonecrose necrose infarctus infection osteomyelite spondylodiscite abces collection hematome conflit instabilite laxite raideur arthrofibrose cyclope
ligamentoplastie prothese materiel vis plaque clou ancre agrafe suture tunnel greffe transplant arthrodese osteotomie resection curetage biopsie infiltration
hernie discale protrusion stenose canal foramen recessus radiculaire listhesis scoliose cyphose lordose tassement fracturaire pathologique
hypersignal hyposignal isosignal signal intensite densite hyperdense hypodense lytique condensant sclerose erosion rehaussement homogene heterogene
benin malin suspect agressif aspect anomalie normal anormal absence presence minime modere severe complet incomplet partiel transfixiant total ancien recent
aigu chronique traumatique degeneratif inflammatoire infectieux congenital acquis stable instable evolution recidive residuel sequelle remaniement
long longue court grand petit gros fin fine mince epais large etroit gras maigre plat rond ovale carre droitier gaucher fort faible leger lourd doux
beau belle bon bonne mauvais jeune vieux vieil neuf nouveau rouge rose blanc noir gris brun roux blond vert bleu jaune clair fonce sombre brillant
premier deuxieme second troisieme quatrieme cinquieme sixieme dernier unique simple double triple multiple plusieurs aucun autre meme tout toute tous toutes
an annee mois semaine jour heure matin soir nuit hier depuis pendant apres avant lors date age ans anneau anneaux
homme femme enfant patient sportif sportive adulte sujet medecin chirurgien radiologue docteur professeur service hopital
douleur douloureux gonalgie coxalgie lombalgie cervicalgie sciatique cruralgie traumatisme chute accident sport course marche escalade ski football tennis
examen antecedent histoire indication technique resultat conclusion diagnostic discussion question reponse cas dossier type grade stade
taille diametre longueur largeur epaisseur hauteur niveau distance angle axe centre bord limite zone region secteur segment portion partie extremite
base col fond toit mur bois pont val mont roche pierre fontaine riviere champ pre moulin chateau maison porte jardin fleur feuille arbre branche
boulanger berger meunier marchand mercier fournier tailleur charpentier maitre roi prince comte duc page marin soldat garde voisin ami martinet
tres peu plus moins assez trop environ presque bien mal vers entre sous sur dans par pour chez contre selon dont donc mais avec cela celui
est sont etait ont avait fait faire vue voir montre retrouve note evoque confirme elimine compatible possible probable certain
un une deux trois quatre cinq six sept huit dix cent mille le la les du de des au aux et ou ni ne pas non oui en il elle on se ce cette son sa ses leur
`;
const plain = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const KNOWN = new Set(WORDS.split(/\s+/).filter(Boolean));

export function isCommonWord(word: string): boolean {
  const w = plain(word);
  if (KNOWN.has(w)) return true;
  if (w.length < 4) return false;
  // Pluriels et féminins : droite, droites, anterieure, latéraux, osseuses, sportives.
  const roots = [w.replace(/s$/, ''), w.replace(/es?$/, ''), w.replace(/es$/, 'e'), w.replace(/x$/, ''), w.replace(/aux$/, 'al'), w.replace(/euses?$/, 'eux'), w.replace(/ives?$/, 'if'), w.replace(/(l|n|t)\1es?$/, '$1'), w.replace(/eres?$/, 'er'), w.replace(/iennes?$/, 'ien')];
  return roots.some((r) => r.length >= 3 && KNOWN.has(r));
}
