import type { PageLife } from '@mgc/core';

type Doc = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
type Win = Pick<Window, 'addEventListener' | 'removeEventListener'>;

/**
 * This page's life as the Session needs it: one boolean, asleep or awake. A phone whose screen locks or whose user
 * switches apps stops the page without warning, and to the other Devices that silence looks exactly like a failed
 * network; the Session only needs to know the page sleeps, to say so while it still can and to not blame the network
 * when it wakes. The browser tells it in several events, each covering what another may miss: `visibilitychange` (the
 * document hidden or visible: a screen lock, an app switch), `pagehide`/`pageshow` (the page entering or leaving the
 * back/forward cache, which may come without a `visibilitychange`), `freeze`/`resume` (Chromium stopping a page's
 * tasks and starting them again; document events). A page that comes back (`pageshow`, `resume`) still hidden stays
 * asleep until it is visible. Each change is reported once, synchronously inside the browser's event and in
 * subscription order: the call that reports sleep is the page's last moment to speak. The listeners live as long as
 * the page.
 */
export function browserPage(doc: Doc = document, win: Win = window): PageLife {
  const handlers = new Set<(asleep: boolean) => void>();
  let asleep = doc.visibilityState !== 'visible';
  const turn = (now: boolean): void => {
    if (now === asleep) return;
    asleep = now;
    for (const handler of handlers) handler(now);
  };
  const sleep = (): void => turn(true);
  // Visibility decides on waking: a page resumed or restored while still hidden is asleep yet.
  const look = (): void => turn(doc.visibilityState !== 'visible');
  doc.addEventListener('visibilitychange', look);
  doc.addEventListener('freeze', sleep);
  doc.addEventListener('resume', look);
  win.addEventListener('pagehide', sleep);
  win.addEventListener('pageshow', look);
  return {
    get asleep() {
      return asleep;
    },
    onChange(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  };
}
