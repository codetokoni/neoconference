// src/lib/effects/finderClient.ts
//
// The page's side of one finder: starts its worker (or loads it on the page
// where a worker cannot), asks one question at a time, and says when it has
// failed. A failure is told, never guessed around: what to show then is the
// engine's business (a protected background stays protected).

import type { Finder, FinderKind, FinderResult, FromWorker, ToWorker } from './finder';

export type FinderState = 'loading' | 'ready' | 'failed';

const LOAD_MS = 45_000;
/** One answer taking this long means it is stuck, not slow. The first one also sets the library up. */
const ANSWER_MS = 6_000;
const FIRST_ANSWER_MS = 20_000;
/** Stuck again this soon after being started afresh, and it has failed. */
const STUCK_AGAIN_MS = 60_000;
/** This many wrong answers in a row, and it has failed. */
const MISSES = 5;

export class FinderClient {
  state: FinderState = 'loading';
  private worker: Worker | null = null;
  private local: Finder | null = null;
  private waiting: ((r: FinderResult | null) => void) | null = null;
  private misses = 0;
  private closed = false;
  private lastAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private answered = false;
  private stuckAt = -Infinity;

  constructor(
    readonly kind: FinderKind,
    private readonly onState: () => void,
  ) {
    this.load();
  }

  private load() {
    const kind = this.kind;
    this.answered = false;
    this.misses = 0;
    this.lastAt = 0;
    this.timer = setTimeout(() => this.fail('took too long to load'), LOAD_MS);
    try {
      const worker = (this.worker = new Worker(new URL('./effects.worker.ts', import.meta.url)));
      worker.onmessage = (e: MessageEvent<FromWorker>) => worker === this.worker && this.onMessage(e.data);
      worker.onerror = (e) => {
        e.preventDefault?.();
        if (worker !== this.worker) return;
        if (this.state === 'loading') void this.loadHere();
        else this.fail('the worker stopped');
      };
      this.send({ type: 'load', kind, origin: location.origin });
    } catch {
      void this.loadHere();
    }
  }

  private send(m: ToWorker, transfer: Transferable[] = []) {
    this.worker?.postMessage(m, transfer);
  }

  /** No (working) worker here, e.g. an older Safari: the same finder on the page. */
  private async loadHere() {
    this.worker?.terminate();
    this.worker = null;
    try {
      const { loadFinder } = await import('./inference');
      const finder = await loadFinder(this.kind, location.origin);
      if (this.closed) return finder.close();
      this.local = finder;
      this.ready();
    } catch (e) {
      this.fail(String((e as Error)?.message || e));
    }
  }

  private ready() {
    if (this.closed || this.state === 'failed') return;
    if (this.timer) clearTimeout(this.timer);
    this.state = 'ready';
    this.onState();
  }

  private fail(why: string) {
    if (this.closed || this.state === 'failed') return;
    console.warn(`[effects] finding the ${this.kind} failed: ${why}`);
    this.state = 'failed';
    this.stop();
    this.onState();
  }

  /**
   * It stopped answering: usually a computer busy with something else, so it
   * is started afresh once before giving up. The engine sees "loading"
   * meanwhile, and keeps a protected background covered.
   */
  private stuck() {
    const now = performance.now();
    if (now - this.stuckAt < STUCK_AGAIN_MS) return this.fail('stopped answering');
    this.stuckAt = now;
    console.warn(`[effects] finding the ${this.kind} stopped answering: starting it again`);
    this.stop();
    this.state = 'loading';
    this.onState();
    this.load();
  }

  private onMessage(m: FromWorker) {
    if (m.type === 'ready') this.ready();
    // A worker without what the library needs: try on the page before giving up.
    else if (m.type === 'failed') void this.loadHere();
    else if (m.type === 'found') this.answer(m.result);
    else this.answer(null, m.message);
  }

  private answer(r: FinderResult | null, why = '') {
    const done = this.waiting;
    this.waiting = null;
    this.misses = r ? 0 : this.misses + 1;
    this.answered = true;
    done?.(r);
    if (this.misses >= MISSES) this.fail(why || 'no answers');
  }

  /** Still looking at the last picture it was given. */
  get busy(): boolean {
    return !!this.waiting;
  }

  /** Looks at one picture (and closes it). Null when it could not. */
  find(image: ImageBitmap, now: number): Promise<FinderResult | null> {
    if (this.state !== 'ready' || this.waiting) {
      image.close();
      return Promise.resolve(null);
    }
    // The library refuses a time that is not later than the last.
    const at = (this.lastAt = Math.max(this.lastAt + 1, Math.round(now)));
    if (this.local) {
      try {
        const r = this.local.find(image, at);
        this.misses = 0;
        return Promise.resolve(r);
      } catch (e) {
        if (++this.misses >= MISSES) this.fail(String((e as Error)?.message || e));
        return Promise.resolve(null);
      } finally {
        image.close();
      }
    }
    return new Promise((resolve) => {
      const stuck = setTimeout(() => {
        this.waiting = null;
        resolve(null);
        if (!this.closed) this.stuck();
      }, this.answered ? ANSWER_MS : FIRST_ANSWER_MS);
      this.waiting = (r) => {
        clearTimeout(stuck);
        resolve(r);
      };
      this.send({ type: 'find', image, at }, [image]);
    });
  }

  private stop() {
    if (this.timer) clearTimeout(this.timer);
    const done = this.waiting;
    this.waiting = null;
    done?.(null);
    this.worker?.terminate();
    this.worker = null;
    this.local?.close();
    this.local = null;
  }

  close() {
    this.closed = true;
    this.stop();
  }
}
