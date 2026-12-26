/**
 * The page a Session runs in. A phone whose screen locks or whose user switches apps stops the page
 * without warning; the Session needs to know, so that a sleeping Device is taken for asleep, not lost.
 */
export interface PageLife {
  /** Hidden, frozen, or in the back/forward cache. */
  readonly asleep: boolean;
  /** Called synchronously on each change only, with the new value: the call that reports sleep is the page's last moment to speak. Returns the unsubscribe. */
  onChange(handler: (asleep: boolean) => void): () => void;
}

/** The scripted adapter, for tests. Starts awake. `sleep()` and `wake()` are no-ops when already there. */
export class ScriptedPage implements PageLife {
  asleep = false;
  private readonly handlers = new Set<(asleep: boolean) => void>();

  sleep(): void {
    this.turn(true);
  }

  wake(): void {
    this.turn(false);
  }

  onChange(handler: (asleep: boolean) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  private turn(asleep: boolean): void {
    if (asleep === this.asleep) return;
    this.asleep = asleep;
    this.handlers.forEach((h) => h(asleep));
  }
}
