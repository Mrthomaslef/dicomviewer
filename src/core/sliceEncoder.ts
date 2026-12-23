import { deflateSync } from 'fflate';
import { SeriesManifest } from '../types/manifest';
import { parseDicomFile } from './dicomReader';

/** Ce qu'il faut pour convertir une image DICOM, ici ou dans un autre fil d'exécution. */
export interface SliceJob {
  file: File;
  frame: number;
  width: number;
  height: number;
  slope: number;
  intercept: number;
  windowCenter: number;
  windowWidth: number;
}
export interface EncodedSlice {
  webp: Uint8Array;
  bin: Uint8Array;
}

export const jobOf = (file: File, frame: number, m: SeriesManifest): SliceJob => ({
  file,
  frame,
  width: m.width,
  height: m.height,
  slope: m.hd!.slope,
  intercept: m.hd!.intercept,
  windowCenter: m.availableWindows[0].windowCenter!,
  windowWidth: m.availableWindows[0].windowWidth!,
});

/** Valeurs d'origine d'une image, à l'échelle Int16 de sa série. */
export async function readInt16(file: File, frame: number, slope: number, intercept: number): Promise<Int16Array | undefined> {
  const px = (await parseDicomFile(file, { frame }))?.physicalPixels;
  if (!px) return undefined;
  const out = new Int16Array(px.length);
  for (let i = 0; i < px.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round((px[i] - intercept) / slope)));
  return out;
}

/** Version 8 bits dans une fenêtre donnée. */
export function toGray(px: Int16Array, w: { slope: number; intercept: number; windowCenter: number; windowWidth: number }): Uint8Array {
  const k = (255 / w.windowWidth) * w.slope;
  const lo = (w.windowCenter - w.windowWidth / 2 - w.intercept) / w.slope;
  const gray = new Uint8Array(px.length);
  for (let i = 0; i < px.length; i++) gray[i] = Math.max(0, Math.min(255, (px[i] - lo) * k));
  return gray;
}

/** Deltas horizontaux : octets bas de toute l'image, puis octets hauts. */
export function deltaBytes(px: Int16Array, width: number, height: number): Uint8Array {
  const n = width * height;
  const b = new Uint8Array(n * 2);
  for (let y = 0; y < height; y++) {
    let prev = y > 0 ? px[(y - 1) * width] : 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const d = px[i] - prev;
      b[i] = d & 255;
      b[n + i] = (d >> 8) & 255;
      prev = px[i];
    }
  }
  return b;
}

/** Compression du navigateur, bien plus rapide que celle en JavaScript. Même format. */
async function deflate(b: Uint8Array): Promise<Uint8Array> {
  let zip: CompressionStream;
  try {
    zip = new CompressionStream('deflate-raw');
  } catch {
    return deflateSync(b, { level: 6 });
  }
  return new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(zip)).arrayBuffer());
}

async function toWebp(gray: Uint8Array, width: number, height: number): Promise<Uint8Array> {
  const img = new ImageData(width, height);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    img.data[j] = img.data[j + 1] = img.data[j + 2] = gray[i];
    img.data[j + 3] = 255;
  }
  let blob: Blob | null;
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(width, height);
    c.getContext('2d')!.putImageData(img, 0, 0);
    blob = await c.convertToBlob({ type: 'image/webp', quality: 0.8 });
  } else {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    c.getContext('2d')!.putImageData(img, 0, 0);
    blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/webp', 0.8));
  }
  if (!blob) throw new Error('Image impossible à enregistrer');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Lit et convertit une image. `null` si elle est illisible. */
export async function encodeSlice(j: SliceJob): Promise<EncodedSlice | null> {
  const px = await readInt16(j.file, j.frame, j.slope, j.intercept);
  if (!px || px.length !== j.width * j.height) return null;
  const [webp, bin] = await Promise.all([toWebp(toGray(px, j), j.width, j.height), deflate(deltaBytes(px, j.width, j.height))]);
  return { webp, bin };
}
