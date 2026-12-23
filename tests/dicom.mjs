// Fabrique des DICOM entièrement fictifs pour les tests.
const pad = (b, vr) => (b.length % 2 ? Buffer.concat([b, Buffer.from(vr === 'UI' ? '\0' : ' ')]) : b);
export function el(tag, vr, value) {
  const b = pad(Buffer.isBuffer(value) ? value : Buffer.from(value, 'latin1'), vr);
  const long = ['OW', 'OB', 'UN', 'SQ', 'UT'].includes(vr);
  const h = Buffer.alloc(long ? 12 : 8);
  h.writeUInt16LE(parseInt(tag.slice(0, 4), 16), 0);
  h.writeUInt16LE(parseInt(tag.slice(4), 16), 2);
  h.write(vr, 4);
  if (long) h.writeUInt32LE(b.length, 8);
  else h.writeUInt16LE(b.length, 6);
  return Buffer.concat([h, b]);
}
const us = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
export const seq = (tag, ...items) => el(tag, 'SQ', Buffer.concat(items.map((x) => { const h = Buffer.alloc(8); h.writeUInt16LE(0xfffe, 0); h.writeUInt16LE(0xe000, 2); h.writeUInt32LE(x.length, 4); return Buffer.concat([h, x]); })));
/** `fields` : { tag: [vr, valeur] } remplace ou ajoute des champs. `after` : octets placés après l'image. */
export function dicom(fields = {}, { k = 0, size = 64, paint, after } = {}) {
  const px = Buffer.alloc(size * size * 2);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x - size / 2 - k * 0.7, y - size / 2) < size / 3;
      px.writeInt16LE(Math.round((r ? 1064 : 24) + 30 * Math.sin(x * 12.9898 + y * 78.233 + k * 37.719)), (y * size + x) * 2);
    }
  paint?.(px, size);
  const all = {
    '00080008': ['CS', 'ORIGINAL\\PRIMARY\\AXIAL'], '00080016': ['UI', '1.2.840.10008.5.1.4.1.1.2'], '00080018': ['UI', `1.2.3.4.${k + 1}`],
    '00080060': ['CS', 'CT'], '0008103e': ['LO', 'AX OS'], '00100010': ['PN', ''], '00100020': ['LO', ''], '00100030': ['DA', ''],
    '00180050': ['DS', '2'], '0020000d': ['UI', '1.2.3.1'], '0020000e': ['UI', '1.2.3.2'], '00200011': ['IS', '1'], '00200013': ['IS', String(k + 1)],
    '00200032': ['DS', `0\\0\\${k * 2}`], '00200037': ['DS', '1\\0\\0\\0\\1\\0'], '00200052': ['UI', '1.2.3.9'],
    '00280002': ['US', us(1)], '00280004': ['CS', 'MONOCHROME2'], '00280010': ['US', us(size)], '00280011': ['US', us(size)], '00280030': ['DS', '1\\1'],
    '00280100': ['US', us(16)], '00280101': ['US', us(16)], '00280102': ['US', us(15)], '00280103': ['US', us(1)],
    '00281050': ['DS', '50'], '00281051': ['DS', '350'], '00281052': ['DS', '-1024'], '00281053': ['DS', '1'], ...fields,
  };
  const body = Object.keys(all).sort().map((t) => (Buffer.isBuffer(all[t]) ? all[t] : el(t, ...all[t])));
  return Buffer.concat([Buffer.alloc(128), Buffer.from('DICM'), el('00020010', 'UI', '1.2.840.10008.1.2.1'), ...body, el('7fe00010', 'OW', px), ...(after ? [after] : [])]);
}
