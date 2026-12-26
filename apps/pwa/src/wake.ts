import type { PageLife } from '@mgc/core';
import type { Phone, WakeSentinel } from './profile';

/** This page's hold on the screen (`keepAwake`). */
export interface Wake {
  /** Whether this page holds a screen wake lock now (the recorder's `tick` line). */
  held(): boolean;
  /** Lets the screen sleep again: the lock held goes, and no more are asked for. */
  release(): void;
}

/**
 * Keeps the screen on while the page is open, lobby and Match alike (connectivity-1 D11). The lock is requested
 * on a gesture anywhere on the page (`Phone.on('gesture')`) while none is held (the first request must come from a
 * gesture on a page that is awake), and again when the page is awake again (`page`): the system releases it whenever
 * the page is hidden. A refused request is retried on the next gesture. A phone without the Screen Wake Lock API
 * (`Phone.wakeLock`) never holds one.
 */
export function keepAwake(phone: Pick<Phone, 'wakeLock' | 'on'>, page: PageLife): Wake {
  const request = phone.wakeLock;
  if (!request) return { held: () => false, release: () => {} };
  let lock: WakeSentinel | undefined;
  let asking = false;
  let released = false;
  const ask = (): void => {
    if (lock || asking || released || page.asleep) return;
    asking = true;
    request().then(
      (sentinel) => {
        asking = false;
        if (released) return void sentinel.release();
        lock = sentinel;
        // The system's release (the page was hidden): the next wake or gesture asks again.
        sentinel.onRelease(() => {
          if (lock === sentinel) lock = undefined;
        });
      },
      // Refused (no gesture yet, not allowed, or the page went away meanwhile): the next gesture asks again.
      () => (asking = false),
    );
  };
  // The phone hears gestures in the capture phase: a Game's own listeners cannot keep them from the page.
  const offGesture = phone.on('gesture', ask);
  const offPage = page.onChange((asleep) => {
    if (!asleep) ask();
  });
  return {
    held: () => lock !== undefined,
    release() {
      released = true;
      offGesture();
      offPage();
      const sentinel = lock;
      lock = undefined;
      if (sentinel) void sentinel.release();
    },
  };
}
