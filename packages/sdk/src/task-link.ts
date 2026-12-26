import { serveGame } from './game-side';
import type { inProcessLink } from './in-process';
import type { Down, LinkFactory, Up } from './wire';

/** The stand-in for an iframe: a structured clone and one deferred task per frame in each direction, no flush, an abrupt close. `load` as `inProcessLink` takes it. */
export function taskLink(load: Parameters<typeof inProcessLink>[0], defer: (run: () => void) => void = (run) => setTimeout(run, 0)): LinkFactory {
  return async ({ side, root }) => {
    const { default: game } = await load();
    const down = new Lane<Down>(defer);
    const up = new Lane<Up>(defer);
    const teardown = serveGame(game, side, { post: (f) => up.post(f), onFrame: (h) => down.listen(h) }, root);
    return {
      post: (f) => down.post(f),
      onFrame: (h) => up.listen(h),
      close: () => {
        down.close();
        up.close();
        teardown();
      },
    };
  };
}

/** One direction of a task link: clone on post, then one task per frame, in post order, once someone listens. */
class Lane<F> {
  private readonly queue: F[] = [];
  private readonly listeners = new Set<(f: F) => void>();
  /** Tasks deferred and not run yet; never more than frames queued. */
  private tasks = 0;
  private closed = false;

  constructor(private readonly defer: (run: () => void) => void) {}

  post(f: F): void {
    if (this.closed) return;
    this.queue.push(structuredClone(f));
    this.schedule();
  }

  listen(h: (f: F) => void): () => void {
    this.listeners.add(h);
    this.schedule();
    return () => this.listeners.delete(h);
  }

  /** Abrupt: what is queued is dropped, and the tasks already deferred deliver nothing. */
  close(): void {
    this.closed = true;
    this.queue.length = 0;
    this.listeners.clear();
  }

  /** A task for each queued frame that has none: each delivers the first frame then, so the order is the queue's whatever order `defer` runs them in. */
  private schedule(): void {
    while (!this.closed && this.listeners.size > 0 && this.tasks < this.queue.length) {
      this.tasks++;
      this.defer(() => {
        this.tasks--;
        if (this.closed || this.listeners.size === 0) return;
        const f = this.queue.shift()!;
        for (const h of this.listeners) h(f);
      });
    }
  }
}
