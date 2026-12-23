import { strToU8, zipSync } from 'fflate';
import { PedagogicalManifest } from '../types/manifest';
import { EncodedSlice, SliceJob, encodeSlice } from './sliceEncoder';

export interface NamedJob {
  job: SliceJob;
  webp: string;
  bin: string;
  label: string;
}

/** Un cœur reste libre pour l'affichage : on peut lire un autre examen pendant l'import. */
function crew(jobs: number): number {
  const phone = navigator.maxTouchPoints > 1;
  return Math.min(jobs, phone ? 2 : Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 2)));
}

type Reply = { r?: EncodedSlice | null; error?: string };
/** Fil d'exécution séparé. `run` rejette avec `lost` si le fil lui-même est inutilisable. */
class Hand {
  private worker = new Worker(new URL('./sliceEncoder.worker.ts', import.meta.url), { type: 'module' });
  run(job: SliceJob): Promise<Reply | 'lost'> {
    return new Promise((ok) => {
      this.worker.onmessage = (e: MessageEvent<Reply>) => ok(e.data);
      this.worker.onerror = this.worker.onmessageerror = () => ok('lost');
      try {
        this.worker.postMessage(job);
      } catch {
        ok('lost');
      }
    });
  }
  stop() {
    this.worker.terminate();
  }
}

/** Convertit les images sur plusieurs cœurs à la fois, puis assemble le .tpack. */
export async function writeTPack(manifest: PedagogicalManifest, list: NamedJob[], onProgress?: (ratio: number) => void): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  let next = 0;
  let done = 0;
  let failed: Error | null = null;
  const work = async () => {
    let hand: Hand | null = null;
    try {
      hand = new Hand();
    } catch {
      // Navigateur ancien : conversion sur place, plus lente.
    }
    try {
      while (next < list.length && !failed) {
        const x = list[next++];
        let reply: Reply | 'lost' = hand ? await hand.run(x.job) : 'lost';
        if (reply === 'lost') {
          hand?.stop();
          hand = null;
          reply = { r: await encodeSlice(x.job) };
        }
        if (!reply.r) throw new Error(reply.error || `${x.label} illisible`);
        files[x.webp] = reply.r.webp;
        files[x.bin] = reply.r.bin;
        onProgress?.(++done / list.length);
      }
    } catch (err) {
      failed ??= err instanceof Error ? err : new Error('Conversion impossible');
    } finally {
      hand?.stop();
    }
  };
  await Promise.all(Array.from({ length: crew(list.length) }, work));
  if (failed) throw failed;
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  return zipSync(files, { level: 0 });
}
