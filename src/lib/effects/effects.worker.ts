// src/lib/effects/effects.worker.ts
//
// One finder (inference.ts) off the page's own thread, so buttons, chat and
// sound never wait for it. Pictures come in small, are looked at and dropped.

import type { Finder, FromWorker, ToWorker } from './finder';
import { loadFinder } from './inference';

const post = (m: FromWorker, transfer: Transferable[] = []) => (self as unknown as { postMessage(m: FromWorker, t: Transferable[]): void }).postMessage(m, transfer);
let finder: Finder | null = null;

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === 'load') {
    try {
      finder = await loadFinder(m.kind, m.origin);
      post({ type: 'ready' });
    } catch (err) {
      post({ type: 'failed', message: String((err as Error)?.message || err) });
    }
  } else if (m.type === 'find') {
    try {
      const result = finder!.find(m.image, m.at);
      post({ type: 'found', result }, [result.kind === 'person' ? result.mask.buffer : result.points.buffer]);
    } catch (err) {
      post({ type: 'missed', message: String((err as Error)?.message || err) });
    } finally {
      m.image.close();
    }
  } else {
    finder?.close();
    finder = null;
    self.close();
  }
};
