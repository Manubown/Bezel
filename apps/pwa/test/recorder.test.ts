import { MemoryHub, ScriptedPage, type SessionEvent } from '@mgc/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceProfile } from '../src/profile';
import { createRecorder, memoryStore } from '../src/recorder';

type Line = { t: number; w: number; k: string } & Record<string, unknown>;

/** The window `observe` needs: frames fired by hand. */
function fakeWindow() {
  const frames: FrameRequestCallback[] = [];
  const nothing = () => {};
  const win = {
    requestAnimationFrame: (cb: FrameRequestCallback) => frames.push(cb),
    cancelAnimationFrame: nothing,
    addEventListener: nothing,
    removeEventListener: nothing,
  };
  // A stand-in for the few members `observe` reads; nothing else of Window exists here.
  return { win: win as unknown as Window, paint: (n: number) => void frames.splice(0).forEach((cb) => Array.from({ length: n }, () => cb(0))) };
}

function parse(text: string): Line[] {
  return text.trimEnd().split('\n').map((l) => JSON.parse(l) as Line);
}

/** A Peer's recorder whose `tick` lines run on fake timers: `arrive` records one state frame reaching it at shared time `at`, `age` ms after the Host published it. */
function stateRecorder() {
  let now = 0;
  const { win } = fakeWindow();
  const rec = createRecorder({ now: () => now, deviceId: 'd1', role: 'peer', code: 'ABCD', store: memoryStore(), flushMs: 1000, win });
  const stop = rec.observe();
  return {
    arrive(matchId: string, at: number, age: number): void {
      now = at;
      rec.state(matchId, at - age);
    },
    /** Runs to the next `tick` line. */
    second: () => vi.advanceTimersByTimeAsync(1000),
    async ticks(): Promise<Line[]> {
      stop();
      return parse(await rec.text()).filter((l) => l.k === 'tick');
    },
  };
}

describe('session recorder', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('writes one JSON line per event with shared and wall time, exports them under a summary, and keeps the newest `maxLines`', async () => {
    let now = 1000;
    const store = memoryStore();
    const rec = createRecorder({ now: () => now, wall: () => 1_700_000_000_000 + now, deviceId: 'd0', role: 'host', code: 'ABCD', store, maxLines: 3, flushMs: 100 });
    rec.log('device', { ua: 'test' });
    now = 1500;
    rec.log('roster', { status: 'ready', roster: [{ deviceId: 'd1', rtt: 4.2 }] });
    expect(await rec.count()).toBe(2);

    const lines = parse(await rec.text());
    expect(lines[0]).toMatchObject({ k: 'export', deviceId: 'd0', role: 'host', code: 'ABCD', lines: 2, since: 1_700_000_001_000 });
    expect(lines[1]).toEqual({ t: 1000, w: 1_700_000_001_000, k: 'device', ua: 'test' });
    expect(lines[2]).toEqual({ t: 1500, w: 1_700_000_001_500, k: 'roster', status: 'ready', roster: [{ deviceId: 'd1', rtt: 4.2 }] });
    // A data key named like the line's own goes under `data`, never over the timestamp.
    rec.log('odd', { w: 420, size: 1 });
    expect(parse(await rec.text()).at(-1)).toEqual({ t: 1500, w: 1_700_000_001_500, k: 'odd', size: 1, data: { w: 420 } });
    await rec.clear();

    for (let i = 0; i < 4; i++) rec.log('tick', { i });
    const ring = parse(await rec.text()).slice(1);
    expect(ring.map((l) => l['i'])).toEqual([1, 2, 3]);
    expect(await store.all()).toHaveLength(3);

    await rec.clear();
    expect(await rec.count()).toBe(0);
    expect(parse(await rec.text())).toHaveLength(1);
  });

  it('counts frames and bytes per channel in both directions, and the wrapped transport’s connections, on the `tick` line', async () => {
    const hub = new MemoryHub();
    const hostT = hub.connect('h');
    const store = memoryStore();
    const { win, paint } = fakeWindow();
    // The Device profile as the recorder reads it: one viewport, never changing.
    const profile = { now: { viewport: { width: 420, height: 800 }, inner: { width: 420, height: 860 }, dpr: 2 }, onChange: () => () => {} };
    const rec = createRecorder({ now: () => 0, deviceId: 'd1', role: 'peer', code: 'ABCD', store, flushMs: 1000, win, page: new ScriptedPage(), profile });
    const peerT = rec.counting(hub.connect('p'));
    const got: unknown[] = [];
    peerT.onMessage('msg', (d) => got.push(d));
    const stop = rec.observe();

    hostT.send('msg', { hello: 'world' }, 'p'); // 17 bytes as JSON
    peerT.send('info', { w: 420 }, 'h'); // 9 bytes
    peerT.send('info', { w: 421 }, 'h');
    hostT.send('other', { unheard: true }, 'p'); // a channel nobody subscribed to through the wrapper
    await vi.advanceTimersByTimeAsync(1); // the hub delivers
    expect(got).toEqual([{ hello: 'world' }]);
    paint(30);
    await vi.advanceTimersByTimeAsync(1000); // the tick and the flush
    stop();

    const lines = parse(await rec.text()).slice(1);
    expect(lines.map((l) => l.k)).toEqual(['viewport', 'tick']);
    expect(lines[0]).toMatchObject({ k: 'viewport', width: 420, height: 800, inner: { width: 420, height: 860 }, dpr: 2 });
    // `other` is not in `rx`: only channels subscribed through the wrapper count.
    // `peers`: the wrapped transport's connections (the Host's); `wake`: no `awake` given.
    expect(lines[1]).toMatchObject({ k: 'tick', fps: 30, hidden: false, wake: false, peers: 1, tx: { info: { n: 2, b: 18 } } });
    expect(lines[1]!['rx']).toEqual({ msg: { n: 1, b: 17 } });
  });

  it('passes each send’s delivery on, and counts a `latest` send in `tx` under `<channel>~latest`; `rx` cannot tell the two apart', async () => {
    const hub = new MemoryHub();
    // The lossy lane loses what the Host sends on it and carries what the Peer sends on it.
    const asked: unknown[] = [];
    hub.latest((m) => {
      asked.push(m.data);
      return m.from === 'h' ? 'drop' : 0;
    });
    const peerT = hub.connect('p');
    const atPeer: unknown[] = [];
    peerT.onMessage('state', (d) => atPeer.push(d));
    const rec = createRecorder({ now: () => 0, deviceId: 'd0', role: 'host', code: 'ABCD', store: memoryStore(), flushMs: 1000, win: fakeWindow().win });
    const hostT = rec.counting(hub.connect('h'));
    const atHost: unknown[] = [];
    hostT.onMessage('state', (d) => atHost.push(d));
    const stop = rec.observe();

    hostT.send('state', { n: 1 }, 'p', 'latest'); // 7 bytes as JSON
    hostT.send('state', { n: 2 }, 'p', 'latest');
    hostT.send('state', { n: 3 }, 'p');
    hostT.send('state', { n: 4 }, 'p', 'ordered');
    peerT.send('state', { n: 5 }, 'h', 'latest');
    await vi.advanceTimersByTimeAsync(1); // the hub delivers
    // Only the `latest` sends met the lossy lane: the Host's were lost there, the Peer's arrived.
    expect(asked).toEqual([{ n: 1 }, { n: 2 }, { n: 5 }]);
    expect(atPeer).toEqual([{ n: 3 }, { n: 4 }]);
    expect(atHost).toEqual([{ n: 5 }]);
    await vi.advanceTimersByTimeAsync(1000); // the tick and the flush
    stop();

    const tick = parse(await rec.text()).find((l) => l.k === 'tick')!;
    expect(tick['tx']).toEqual({ 'state~latest': { n: 2, b: 14 }, state: { n: 2, b: 14 } });
    expect(tick['rx']).toEqual({ state: { n: 1, b: 7 } });
  });

  it('logs the `viewport` line at the start and again when the visible size, the window’s size or the dpr changed, not for another change of the profile', async () => {
    type Sizes = Pick<DeviceProfile, 'viewport' | 'inner' | 'dpr'>;
    let now: Sizes = { viewport: { width: 390, height: 664 }, inner: { width: 390, height: 664 }, dpr: 3 };
    const listeners = new Set<(next: Sizes, prev: Sizes) => void>();
    const profile = {
      get now() {
        return now;
      },
      onChange: (fn: (next: Sizes, prev: Sizes) => void) => {
        listeners.add(fn);
        return () => void listeners.delete(fn);
      },
    };
    const change = (next: Partial<Sizes>): void => {
      const prev = now;
      now = { ...prev, ...next };
      listeners.forEach((fn) => fn(now, prev));
    };
    const rec = createRecorder({ now: () => 0, deviceId: 'd1', role: 'peer', code: 'ABCD', store: memoryStore(), win: fakeWindow().win, profile });
    const stop = rec.observe();
    change({}); // an install from this page: the sizes as they were
    change({ viewport: { width: 390, height: 370 } }); // the keyboard opens over the window
    change({ inner: { width: 390, height: 745 } }); // the window alone
    change({ dpr: 2 });
    stop();

    const viewports = parse(await rec.text()).filter((l) => l.k === 'viewport');
    expect(viewports.map(({ width, height, inner, dpr }) => ({ width, height, inner, dpr }))).toEqual([
      { width: 390, height: 664, inner: { width: 390, height: 664 }, dpr: 3 },
      { width: 390, height: 370, inner: { width: 390, height: 664 }, dpr: 3 },
      { width: 390, height: 370, inner: { width: 390, height: 745 }, dpr: 3 },
      { width: 390, height: 370, inner: { width: 390, height: 745 }, dpr: 2 },
    ]);
  });

  it('writes one line per Session event under its kind, a path as an `ice` line with the snapshot spread in, until stopped', async () => {
    const rec = createRecorder({ now: () => 0, wall: () => 0, deviceId: 'd1', role: 'peer', code: 'ABCD', store: memoryStore() });
    const handlers = new Set<(e: SessionEvent) => void>();
    const stop = rec.follow({
      onEvent: (h) => {
        handlers.add(h);
        return () => void handlers.delete(h);
      },
    });
    const emit = (e: SessionEvent): void => handlers.forEach((h) => h(e));
    // What the transport's snapshot holds, as the session log has always carried it.
    const detail = { connection: 'connected', ice: 'connected', gathering: 'complete', signaling: 'stable', sdp: 'answer', pair: { state: 'succeeded', rtt: 0.012, local: { type: 'host', net: 'hotspot' } }, dc: { state: 'open', msgSent: 40 } };
    emit({ kind: 'peer-join', peer: 'h', peers: 1 });
    emit({ kind: 'path', peer: 'h', host: true, at: 'settled', facts: { path: 'direct', local: 'hotspot', remote: 'private', rtt: 12, detail } });
    emit({ kind: 'link', deviceId: 'd0', link: 'ok' });
    emit({ kind: 'clock', q: 7, rtt: 4.0049, offset: 100.126 });
    emit({ kind: 'link', deviceId: 'd0', link: 'lost' });
    emit({ kind: 'path', peer: 'h', host: true, at: 'lost', facts: { path: 'relay', local: 'cgnat', remote: 'public' } });
    emit({ kind: 'peer-leave', peer: 'h', peers: 0, afterMs: 5400 });
    emit({ kind: 'relay', relayOnly: true, failures: 3 });
    emit({ kind: 'renew', cause: 'silent', failures: 3 });
    emit({ kind: 'withhold', failures: 1 });
    emit({ kind: 'ended', why: 'cannot-renew' });
    stop();
    emit({ kind: 'renew', cause: 'probe', failures: 0 });

    const at = { t: 0, w: 0 };
    expect(parse(await rec.text()).slice(1)).toEqual([
      { ...at, k: 'peer-join', peer: 'h', peers: 1 },
      { ...at, k: 'ice', peer: 'h', event: 'settled', host: true, path: 'direct', local: 'hotspot', remote: 'private', rtt: 12, ...detail },
      { ...at, k: 'link', deviceId: 'd0', link: 'ok' },
      { ...at, k: 'clock', q: 7, rtt: 4, offset: 100.13 },
      { ...at, k: 'link', deviceId: 'd0', link: 'lost' },
      // Nothing known of the round trip and no snapshot: only what carries it.
      { ...at, k: 'ice', peer: 'h', event: 'lost', host: true, path: 'relay', local: 'cgnat', remote: 'public' },
      { ...at, k: 'peer-leave', peer: 'h', peers: 0, afterMs: 5400 },
      { ...at, k: 'relay', relayOnly: true, failures: 3 },
      { ...at, k: 'renew', cause: 'silent', failures: 3 },
      { ...at, k: 'withhold', failures: 1 },
      { ...at, k: 'ended', why: 'cannot-renew' },
    ]);
  });

  it('sums the state frames of a second into its `tick` line: count, ages, longest gap; nothing for a quiet second; afresh each second', async () => {
    const { arrive, second, ticks } = stateRecorder();
    arrive('m1', 100, 10); // the Match's first state: no gap
    arrive('m1', 116.2, 15.2); // 16.2 ms later
    arrive('m1', 150.04, 5.04); // 33.84 ms later
    await second();
    await second();
    arrive('m1', 2100, 30);
    arrive('m1', 2110, 20);
    await second();

    const [busy, quiet, next] = await ticks();
    expect(busy!['state']).toEqual({ n: 3, gap: 33.8, ageMin: 5, ageAvg: 10.1, ageMax: 15.2 });
    expect(quiet).not.toHaveProperty('state');
    // Only this second's two arrivals; the gap before the first of them spans the quiet second.
    expect(next!['state']).toEqual({ n: 2, gap: 1950, ageMin: 20, ageAvg: 25, ageMax: 30 });
  });

  it('reports a silence as `gap` on the line of the second that ends it, and starts each Match without one', async () => {
    const { arrive, second, ticks } = stateRecorder();
    arrive('m1', 500, 8);
    await second();
    await second();
    arrive('m1', 2800, 12); // 2.3 s after the last one, two tick lines later
    await second();
    arrive('m2', 3100, 9); // a new Match: its first state has no predecessor
    await second();
    arrive('m2', 4300, 9);
    arrive('m1', 4310, 4); // back to `m1`: a new sequence again, not 1.51 s after its last state
    await second();

    expect((await ticks()).map((l) => l['state'])).toEqual([
      { n: 1, gap: 0, ageMin: 8, ageAvg: 8, ageMax: 8 },
      undefined,
      { n: 1, gap: 2300, ageMin: 12, ageAvg: 12, ageMax: 12 },
      { n: 1, gap: 0, ageMin: 9, ageAvg: 9, ageMax: 9 },
      { n: 2, gap: 1200, ageMin: 4, ageAvg: 6.5, ageMax: 9 },
    ]);
  });
});
