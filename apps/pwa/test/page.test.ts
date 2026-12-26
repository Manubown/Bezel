import type { PageLife } from '@mgc/core';
import { describe, expect, it } from 'vitest';
import { browserPage } from '../src/page';

/**
 * The document and window `browserPage` listens on: listeners kept by event name, events fired by hand. `during`
 * names the event being dispatched now, to tell a handler called inside it from one called later.
 */
function fakePage(visibilityState: DocumentVisibilityState = 'visible') {
  type Listener = (e: Event) => void;
  let during: string | undefined;
  const target = () => {
    const listeners = new Map<string, Set<Listener>>();
    return {
      addEventListener: (type: string, listener: Listener): void => void listeners.set(type, (listeners.get(type) ?? new Set<Listener>()).add(listener)),
      removeEventListener: (type: string, listener: Listener): void => void listeners.get(type)?.delete(listener),
      fire: (type: string): void => {
        during = type;
        for (const listener of listeners.get(type) ?? []) listener(new Event(type));
        during = undefined;
      },
    };
  };
  const doc = { visibilityState, ...target() };
  const win = target();
  return {
    // Stand-ins for the few members `browserPage` reads; nothing else of Document or Window exists here.
    doc: doc as unknown as Document,
    win: win as unknown as Window,
    /** The document turns `state` and says so, as the browser does. */
    show(state: DocumentVisibilityState): void {
      doc.visibilityState = state;
      doc.fire('visibilitychange');
    },
    fireDoc: doc.fire,
    fireWin: win.fire,
    during: () => during,
  };
}

/** Every change `page` reports, in order. */
function changes(page: PageLife): boolean[] {
  const seen: boolean[] = [];
  page.onChange((asleep) => seen.push(asleep));
  return seen;
}

describe('browserPage', () => {
  it('starts awake on a visible page and asleep on a hidden one', () => {
    const visible = fakePage('visible');
    const hidden = fakePage('hidden');
    expect(browserPage(visible.doc, visible.win).asleep).toBe(false);
    expect(browserPage(hidden.doc, hidden.win).asleep).toBe(true);
  });

  it('falls asleep when the page is hidden and wakes when it is visible again', () => {
    const fake = fakePage();
    const page = browserPage(fake.doc, fake.win);
    const seen = changes(page);
    fake.show('hidden');
    expect(page.asleep).toBe(true);
    fake.show('visible');
    expect(page.asleep).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it('falls asleep on `pagehide` alone and wakes on `pageshow`', () => {
    const fake = fakePage();
    const page = browserPage(fake.doc, fake.win);
    const seen = changes(page);
    fake.fireWin('pagehide');
    expect(page.asleep).toBe(true);
    fake.fireWin('pageshow');
    expect(page.asleep).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it('falls asleep on `freeze` alone and wakes on `resume`', () => {
    const fake = fakePage();
    const page = browserPage(fake.doc, fake.win);
    const seen = changes(page);
    fake.fireDoc('freeze');
    expect(page.asleep).toBe(true);
    fake.fireDoc('resume');
    expect(page.asleep).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it('reports each change once, however many events carry it', () => {
    const fake = fakePage();
    const page = browserPage(fake.doc, fake.win);
    const seen = changes(page);
    fake.show('hidden');
    fake.fireWin('pagehide');
    fake.fireDoc('freeze');
    expect(seen).toEqual([true]);
    fake.show('visible');
    fake.fireDoc('resume');
    fake.fireWin('pageshow');
    expect(seen).toEqual([true, false]);
  });

  it('stays asleep when it resumes still hidden, until the page is visible', () => {
    const fake = fakePage();
    const page = browserPage(fake.doc, fake.win);
    const seen = changes(page);
    fake.show('hidden');
    fake.fireDoc('freeze');
    fake.fireDoc('resume');
    fake.fireWin('pageshow');
    expect(page.asleep).toBe(true);
    fake.show('visible');
    expect(page.asleep).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it('does not call a handler after its unsubscribe', () => {
    const fake = fakePage();
    const page = browserPage(fake.doc, fake.win);
    const kept = changes(page);
    const dropped: boolean[] = [];
    const off = page.onChange((asleep) => dropped.push(asleep));
    off();
    fake.show('hidden');
    expect(dropped).toEqual([]);
    expect(kept).toEqual([true]);
  });

  it('calls its handlers inside the browser’s event, in subscription order', () => {
    const fake = fakePage();
    const page = browserPage(fake.doc, fake.win);
    const calls: string[] = [];
    page.onChange((asleep) => calls.push(`first ${asleep} in ${fake.during()}`));
    page.onChange((asleep) => calls.push(`second ${asleep} in ${fake.during()}`));
    fake.fireWin('pagehide');
    fake.fireWin('pageshow');
    expect(calls).toEqual(['first true in pagehide', 'second true in pagehide', 'first false in pageshow', 'second false in pageshow']);
  });
});
