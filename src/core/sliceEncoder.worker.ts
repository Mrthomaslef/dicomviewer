/// <reference lib="webworker" />
import { SliceJob, encodeSlice } from './sliceEncoder';

self.onmessage = async (e: MessageEvent<SliceJob>) => {
  try {
    const r = await encodeSlice(e.data);
    self.postMessage({ r }, r ? [r.webp.buffer, r.bin.buffer] : []);
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : 'Image illisible' });
  }
};
