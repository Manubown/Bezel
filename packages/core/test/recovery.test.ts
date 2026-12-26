import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DROPS_FOR_ADVICE,
  LOST_MS,
  MIN_SYNC_SAMPLES,
  MemoryHub,
  RELAY_STABLE_MS,
  STAYED_AWAY_MS,
  ScriptedPage,
  hostSession,
  joinSession,
  type DeviceId,
  type DeviceInfo,
  type Health,
  type Session,
  type SessionEvent,
  type SessionStatus,
} from '../src';
import { Dropouts } from '../src/recovery';
import { RELAY_PROBE_MS } from '../src/relay-escalation';

const info = (deviceId: DeviceId): DeviceInfo => ({ deviceId, name: deviceId, width: 390, height: 844, dpr: 3, pxPerMm: 6.1 });

/** One Session check: a threshold crossed is seen within this. */
const CHECK = 500;

/** Every event `s` emits from now on. */
function events(s: Session): SessionEvent[] {
  const seen: SessionEvent[] = [];
  s.onEvent((e) => seen.push(e));
  return seen;
}

/** The ladder's steps among `seen`: renews, switches of path, withholding, the end. */
const ladder = (seen: readonly SessionEvent[]) => seen.filter((e) => e.kind === 'renew' || e.kind === 'relay' || e.kind === 'withhold' || e.kind === 'ended');

/** `s.status` now, then each change of it. */
function statuses(s: Session): SessionStatus[] {
  const seen = [s.status];
  s.onChange(() => {
    if (seen[seen.length - 1] !== s.status) seen.push(s.status);
  });
  return seen;
}

/** Advances fake time one check at a time until `done()`; fails after `limit` ms. */
function advanceUntil(done: () => boolean, limit = 120000): void {
  for (let waited = 0; !done(); waited += CHECK) {
    if (waited >= limit) throw new Error(`not done after ${limit} ms`);
    vi.advanceTimersByTime(CHECK);
  }
}

const renewed = (failures: number) => ({ kind: 'renew', cause: 'silent', failures });

describe('The recovery ladder over MemoryHub', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('three renews in a row that did not help: the fourth goes through the Relay, and holds', async () => {
    const hub = new MemoryHub(() => 5);
    // Every direct connection between the Host and this Peer dies 1.1 s in, silently; one through the Relay lives.
    hub.lifetime('h', 'p1', (_h, p) => (p.relayOnly ? Infinity : 1100));
    hostSession(hub.connect('h'), info('d0'));
    const p1 = joinSession(hub.connect('p1'), info('d1'));
    const seen = events(p1);

    advanceUntil(() => seen.some((e) => e.kind === 'relay'));
    await vi.advanceTimersByTimeAsync(RELAY_STABLE_MS * 2);

    expect(ladder(seen)).toEqual([renewed(1), renewed(2), renewed(3), { kind: 'relay', relayOnly: true, failures: 3 }]);
    expect(p1.status).toBe('ready');
    expect(seen).toContainEqual({ kind: 'path', peer: 'h', host: true, at: 'join', facts: { path: 'relay', local: 'private', remote: 'private' } });
  });

  it('a Relay that does not answer: RELAY_PROBE_MS in Relay mode without a Host, then back to every path and a renew', () => {
    const hub = new MemoryHub(() => 5);
    // Direct connections die 1.1 s in; through the Relay nothing ever passes.
    hub.lifetime('h', 'p1', (_h, p) => (p.relayOnly ? 0 : 1100));
    hostSession(hub.connect('h'), info('d0'));
    const p1t = hub.connect('p1');
    const use = vi.spyOn(p1t, 'use');
    const p1 = joinSession(p1t, info('d1'));
    const seen = events(p1);

    advanceUntil(() => seen.some((e) => e.kind === 'relay'));
    expect(use).toHaveBeenLastCalledWith({ relayOnly: true, withholdOwn: false });
    vi.advanceTimersByTime(RELAY_PROBE_MS - CHECK);
    expect(ladder(seen)).toHaveLength(4);
    expect(p1.status).toBe('reconnecting');
    vi.advanceTimersByTime(CHECK);

    expect(use).toHaveBeenLastCalledWith({ relayOnly: false, withholdOwn: false });
    expect(ladder(seen)).toEqual([
      renewed(1),
      renewed(2),
      renewed(3),
      { kind: 'relay', relayOnly: true, failures: 3 },
      { kind: 'relay', relayOnly: false, failures: 0 },
      { kind: 'renew', cause: 'probe', failures: 0 },
    ]);
  });

  it('only the Host link counts: a Peer-to-Peer connection that lives does not keep a Peer off the Relay', () => {
    const hub = new MemoryHub(() => 5);
    hub.lifetime('h', 'p1', (_h, p) => (p.relayOnly ? Infinity : 1100));
    // The two Peers found each other before the Host was there, and their connection holds.
    const p1 = joinSession(hub.connect('p1'), info('d1'));
    const seen = events(p1);
    const p2 = joinSession(hub.connect('p2'), info('d2'));
    vi.advanceTimersByTime(RELAY_STABLE_MS + 5000);
    hostSession(hub.connect('h'), info('d0'));

    advanceUntil(() => seen.some((e) => e.kind === 'relay'));

    expect(ladder(seen)).toEqual([renewed(1), renewed(2), renewed(3), { kind: 'relay', relayOnly: true, failures: 3 }]);
    // At the first renew the Peer-to-Peer connection had lived longer than RELAY_STABLE_MS.
    const p2Lived = seen.flatMap((e) => (e.kind === 'peer-leave' && e.peer === 'p2' ? [e.afterMs] : []));
    expect(p2Lived[0]).toBeGreaterThan(RELAY_STABLE_MS);
    advanceUntil(() => p1.status === 'ready');
    expect(p2.status).toBe('ready');
  });

  it('a renew soon after the page woke is not judged: its connection died in the sleep, and the failures stay', () => {
    const hub = new MemoryHub(() => 5);
    hub.lifetime('h', 'p1', () => 1100);
    hostSession(hub.connect('h'), info('d0'));
    const page = new ScriptedPage();
    const p1 = joinSession(hub.connect('p1'), info('d1'), { page });
    const seen = events(p1);

    advanceUntil(() => ladder(seen).length === 2);
    advanceUntil(() => p1.status === 'ready');
    page.sleep(); // within the third connection's 1.1 s
    vi.advanceTimersByTime(10000);
    page.wake();
    advanceUntil(() => ladder(seen).length === 3);

    expect(ladder(seen)).toEqual([renewed(1), renewed(2), { kind: 'renew', cause: 'woke', failures: 2 }]);
  });

  it('a transport that cannot renew: losing the Host ends the Session, its roster empty, and nothing follows', () => {
    const hub = new MemoryHub(() => 5);
    const host = hostSession(hub.connect('h'), info('d0'));
    const p1t = hub.connect('p1', { can: { renew: false } });
    const p1 = joinSession(p1t, info('d1'));
    vi.advanceTimersByTime(2500);
    expect(p1.status).toBe('ready');
    const seen = events(p1);
    const seenStatus = statuses(p1);
    const renew = vi.spyOn(p1t, 'renew');

    hub.sever('h', 'p1');
    vi.advanceTimersByTime(LOST_MS + CHECK);

    expect(seenStatus).toEqual(['ready', 'ended']);
    expect(p1.roster()).toEqual([]);
    expect(ladder(seen)).toEqual([{ kind: 'ended', why: 'cannot-renew' }]);
    expect(renew).not.toHaveBeenCalled();

    // Not the link healing, a new Device, its own send, nor the Host leaving: nothing reaches it, nothing comes from it.
    const after = seen.length;
    const changed = vi.fn();
    p1.onChange(changed);
    const atHost = vi.fn();
    host.onMessage('app', atHost);
    hub.heal('h', 'p1');
    joinSession(hub.connect('p2'), info('d2'));
    p1.send('app', 'hello');
    vi.advanceTimersByTime(LOST_MS * 3);
    host.close();
    vi.advanceTimersByTime(LOST_MS);

    expect(p1.status).toBe('ended');
    expect(seen).toHaveLength(after);
    expect(changed).not.toHaveBeenCalled();
    expect(atHost).not.toHaveBeenCalled();
    expect(renew).not.toHaveBeenCalled();
  });

  it('a Host whose first Peer connection ends within RELAY_STABLE_MS withholds its own addresses from then on; a Peer never does', () => {
    const hub = new MemoryHub(() => 5);
    const ht = hub.connect('h');
    const hostUse = vi.spyOn(ht, 'use');
    const host = hostSession(ht, info('d0'));
    const atHost = events(host);
    const p1 = joinSession(hub.connect('p1'), info('d1'));
    const p2t = hub.connect('p2');
    const p2Use = vi.spyOn(p2t, 'use');
    const p2 = joinSession(p2t, info('d2'));
    const atP2 = events(p2);
    vi.advanceTimersByTime(3000);
    expect(hostUse).not.toHaveBeenCalled();

    p1.close(); // 3 s after it came in: the Host saw its connection end without lasting, and so did p2
    expect(ladder(atHost)).toEqual([{ kind: 'withhold', failures: 1 }]);
    expect(hostUse.mock.calls).toEqual([[{ relayOnly: false, withholdOwn: true }]]);

    // More connections come and go, p2 renews its own: the Host's plan stays, and p2 withholds nothing.
    const p3 = joinSession(hub.connect('p3'), info('d3'));
    vi.advanceTimersByTime(1000);
    p3.close();
    hub.sever('h', 'p2');
    vi.advanceTimersByTime(LOST_MS + CHECK + 1000);

    expect(ladder(atHost)).toEqual([{ kind: 'withhold', failures: 1 }]);
    expect(hostUse).toHaveBeenCalledTimes(1);
    expect(ladder(atP2)).toEqual([renewed(1)]);
    expect(p2Use.mock.calls).toEqual([[{ relayOnly: false, withholdOwn: false }]]);
    expect(p2.status).toBe('ready');
  });

  it('a Peer’s health: since when it is not in, and whether it ever was; the same value until it changes, each change with an onChange', () => {
    const hub = new MemoryHub(() => 5);
    hostSession(hub.connect('h'), info('d0'));
    const made = performance.now();
    const p1 = joinSession(hub.connect('p1'), info('d1'));
    const values: Health[] = [p1.health()];
    p1.onChange(() => {
      if (p1.health() !== values[values.length - 1]) values.push(p1.health());
    });
    expect(p1.health()).toEqual({ since: made, wasIn: false, dropping: undefined });
    expect(Object.isFrozen(p1.health())).toBe(true);

    vi.advanceTimersByTime(1000);
    expect(p1.status).toBe('ready');
    const ready = p1.health();
    expect(ready).toEqual({ since: made, wasIn: true, dropping: undefined });
    vi.advanceTimersByTime(3000); // heartbeats, sync reports, rosters
    expect(p1.health()).toBe(ready);

    let lostAt: number | undefined;
    p1.onChange(() => {
      if (p1.status === 'reconnecting') lostAt ??= performance.now();
    });
    hub.sever('h', 'p1');
    advanceUntil(() => lostAt !== undefined);
    advanceUntil(() => p1.status === 'ready');

    expect(p1.health()).toEqual({ since: lostAt, wasIn: true, dropping: undefined });
    expect(values).toEqual([
      { since: made, wasIn: false, dropping: undefined },
      { since: made, wasIn: true, dropping: undefined },
      { since: lostAt, wasIn: true, dropping: undefined },
    ]);
  });

  it('the Host names a Device whose connections keep ending without lasting, until it has stayed away STAYED_AWAY_MS', () => {
    const hub = new MemoryHub(() => 5);
    const made = performance.now();
    const host = hostSession(hub.connect('h'), info('d0'));
    joinSession(hub.connect('p1'), info('d1'));
    expect(host.health()).toEqual({ since: made, wasIn: true, dropping: undefined });

    // d2 comes in on a fresh connection and loses it 3 s later, three times.
    let leftAt = 0;
    for (let i = 0; i < DROPS_FOR_ADVICE; i++) {
      expect(host.health().dropping).toBeUndefined();
      const p2 = joinSession(hub.connect(`p2-${i}`), info('d2'));
      vi.advanceTimersByTime(3000);
      p2.close();
      leftAt = performance.now();
      vi.advanceTimersByTime(2000);
    }
    const named = host.health();
    expect(named.dropping).toEqual({ deviceId: 'd2', drops: DROPS_FOR_ADVICE, until: leftAt + STAYED_AWAY_MS });
    vi.advanceTimersByTime(5000);
    expect(host.health()).toBe(named);

    vi.advanceTimersByTime(leftAt + STAYED_AWAY_MS - 1 - performance.now());
    expect(host.health()).toBe(named);
    const change = vi.fn(() => host.health().dropping);
    host.onChange(change);
    vi.advanceTimersByTime(CHECK);

    expect(host.health().dropping).toBeUndefined();
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveReturnedWith(undefined);
  });

  it('feeds the session log: joins and leaves with how long they lived, each roster link, a Peer’s clock samples, each connection’s path', async () => {
    const hub = new MemoryHub(() => 5);
    const host = hostSession(hub.connect('h', { network: 'hotspot' }), info('d0'));
    const atHost = events(host);
    const p1 = joinSession(hub.connect('p1', { network: 'cgnat' }), info('d1'));
    const atP1 = events(p1);
    await vi.advanceTimersByTimeAsync(3000);
    p1.close();
    await vi.advanceTimersByTimeAsync(CHECK);

    expect(atHost.filter((e) => e.kind === 'peer-join' || e.kind === 'peer-leave')).toEqual([
      { kind: 'peer-join', peer: 'p1', peers: 1 },
      { kind: 'peer-leave', peer: 'p1', peers: 0, afterMs: 3000 },
    ]);
    expect(atHost.filter((e) => e.kind === 'link')).toEqual([
      { kind: 'link', deviceId: 'd0', link: 'ok' },
      { kind: 'link', deviceId: 'd1', link: 'ok' },
      { kind: 'link', deviceId: 'd1', link: 'lost' },
    ]);
    const facts = { path: 'direct', local: 'hotspot', remote: 'cgnat' };
    expect(atHost.filter((e) => e.kind === 'path')).toEqual([
      { kind: 'path', peer: 'p1', host: false, at: 'join', facts },
      { kind: 'path', peer: 'p1', host: false, at: 'leave', facts },
    ]);
    const samples = atP1.flatMap((e) => (e.kind === 'clock' ? [e] : []));
    expect(samples.length).toBeGreaterThanOrEqual(MIN_SYNC_SAMPLES);
    // 5 ms each way on one clock: a 10 ms round trip, no offset.
    expect(samples[0]).toEqual({ kind: 'clock', q: 1, rtt: 10, offset: 0 });
    expect(samples.map((e) => e.q)).toEqual(samples.map((_, i) => i + 1));
  });
});

describe('The first phone’s count of who keeps dropping (spec D7)', () => {
  /** The first phone `h` and phone `p`, whose connection comes in at `at` and ends `lived` ms later: three times, for `lived` each. */
  const drops = (d: Dropouts, lived: readonly number[], from = 0): number => {
    let t = from;
    for (const ms of lived) {
      d.see(['h', 'p'], t);
      t += ms;
      d.see(['h'], t);
      t += 2000;
    }
    return t;
  };

  it('names a phone once its connection ended three times in a row within 15 s of coming in; twice is not enough', () => {
    expect(DROPS_FOR_ADVICE).toBe(3);
    const d = new Dropouts();
    d.see(['h'], 0);
    let t = drops(d, [4000, 4000], 100);
    expect(d.dropping(t)).toBeUndefined();
    t = drops(d, [14999], t);
    // Away since its last connection ended, 2 s ago: named until it has stayed away 30 s.
    expect(d.dropping(t)).toEqual({ deviceId: 'p', drops: 3, until: t - 2000 + 30000 });
  });

  it('forgets a phone that stays away: 30 s after its last connection ended the line goes, and the count starts again', () => {
    expect(STAYED_AWAY_MS).toBe(30000);
    const d = new Dropouts();
    const left = drops(d, [4000, 4000, 4000]) - 2000;
    expect(d.dropping(left + 29999)).toMatchObject({ deviceId: 'p', drops: 3 });
    expect(d.dropping(left + 30000)).toBeUndefined();
    // Back much later, two more short connections are two in a row, not five.
    drops(d, [4000, 4000], left + 60000);
    expect(d.dropping(left + 72000)).toBeUndefined();
  });

  it('a connection that lasted 15 s starts the count again', () => {
    const d = new Dropouts();
    let t = drops(d, [4000, 4000, 15000]);
    t = drops(d, [4000, 4000], t);
    expect(d.dropping(t)).toBeUndefined();
  });

  it('while the named phone is back, it stays named until that connection has lasted 15 s', () => {
    const d = new Dropouts();
    const back = drops(d, [4000, 4000, 4000]);
    d.see(['h', 'p'], back);
    expect(d.dropping(back + 14999)).toEqual({ deviceId: 'p', drops: 3, until: back + 15000 });
    expect(d.dropping(back + 15000)).toBeUndefined();
  });

  it('names one phone among several, the one that keeps dropping', () => {
    const d = new Dropouts();
    d.see(['h', 'q'], 0);
    let t = 100;
    for (let i = 0; i < 3; i++) {
      d.see(['h', 'q', 'p'], t);
      d.see(['h', 'q'], t + 3000);
      t += 5000;
    }
    expect(d.dropping(t)).toMatchObject({ deviceId: 'p' });
  });
});
