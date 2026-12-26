import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASLEEP_LOST_MS,
  LOST_MS,
  MemoryHub,
  SYNC_TIMEOUT_MS,
  ScriptedPage,
  WEAK_MS,
  hostSession,
  joinSession,
  type DeviceId,
  type DeviceInfo,
  type RosterEntry,
  type Session,
  type SessionStatus,
} from '../src';

const info = (deviceId: DeviceId): DeviceInfo => ({ deviceId, name: deviceId, width: 390, height: 844, dpr: 3, pxPerMm: 6.1 });

/** One Session check: a threshold crossed is seen within this. */
const CHECK = 500;

/** `[deviceId, link]` per roster entry, checking on the way that `present` is `link !== 'lost'`. */
const presence = (s: Session) =>
  s.roster().map((e) => {
    expect(e.present).toBe(e.link !== 'lost');
    return [e.info.deviceId, e.link];
  });

const ALL_OK = [['d0', 'ok'], ['d1', 'ok'], ['d2', 'ok']];

const linkOf = (s: Session, id: DeviceId) => s.roster().find((e) => e.info.deviceId === id)?.link;

/** `id`'s link in `s`'s roster now, then each change of it. */
function links(s: Session, id: DeviceId): Array<RosterEntry['link'] | undefined> {
  const seen = [linkOf(s, id)];
  s.onChange(() => {
    const link = linkOf(s, id);
    if (seen[seen.length - 1] !== link) seen.push(link);
  });
  return seen;
}

/** `s.status` now, then each change of it. */
function statuses(s: Session): SessionStatus[] {
  const seen = [s.status];
  s.onChange(() => {
    if (seen[seen.length - 1] !== s.status) seen.push(s.status);
  });
  return seen;
}

/** Host `d0` on `h`, Peers `d1` on `p1` and `d2` on `p2`, each on its own awake page, all ready; 5 ms each way. */
function table() {
  const hub = new MemoryHub(() => 5);
  const hostPage = new ScriptedPage();
  const page1 = new ScriptedPage();
  const ht = hub.connect('h');
  const host = hostSession(ht, info('d0'), { page: hostPage });
  const p1t = hub.connect('p1');
  const p1 = joinSession(p1t, info('d1'), { page: page1 });
  const p2t = hub.connect('p2');
  const p2 = joinSession(p2t, info('d2'), { page: new ScriptedPage() });
  vi.advanceTimersByTime(2500);
  expect([host.status, p1.status, p2.status]).toEqual(['ready', 'ready', 'ready']);
  return { hub, hostPage, page1, host, p1t, p1, p2t, p2 };
}

describe('Asleep over MemoryHub', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('a Peer asleep for 8 s is asleep on the Host, not lost; it wakes on the same connection, ready again soon, with no reset', () => {
    const { host, page1, p1t, p1, p2 } = table();
    const lost = vi.fn();
    host.onDeviceLost(lost);
    const renew = vi.spyOn(p1t, 'renew');
    const atHost = links(host, 'd1');
    const seen = statuses(p1);

    page1.sleep();
    vi.advanceTimersByTime(100);
    expect(presence(host)).toEqual([['d0', 'ok'], ['d1', 'asleep'], ['d2', 'ok']]);
    expect(linkOf(p2, 'd1')).toBe('asleep'); // the Host's word
    vi.advanceTimersByTime(8000);
    expect(linkOf(host, 'd1')).toBe('asleep');

    page1.wake();
    vi.advanceTimersByTime(100);
    expect(linkOf(host, 'd1')).toBe('ok');
    expect(host.roster()[1]!.sync).toEqual({ synced: false }); // its clock sync starts over
    vi.advanceTimersByTime(1000);

    expect(seen).toEqual(['ready', 'syncing', 'ready']);
    expect(host.roster()[1]!.sync.synced).toBe(true); // its next sync report
    expect(atHost).toEqual(['ok', 'asleep', 'ok']);
    expect(lost).not.toHaveBeenCalled();
    expect(renew).not.toHaveBeenCalled();

    vi.advanceTimersByTime(LOST_MS * 2);
    for (const s of [host, p1, p2]) expect(presence(s)).toEqual(ALL_OK);
    expect(lost).not.toHaveBeenCalled();
    expect(renew).not.toHaveBeenCalled();
  });

  it('a Peer whose link dies while it sleeps stays asleep on the Host; healed, it wakes ready on the same connection', () => {
    const { hub, host, page1, p1t, p1 } = table();
    const lost = vi.fn();
    host.onDeviceLost(lost);
    const renew = vi.spyOn(p1t, 'renew');
    const atHost = links(host, 'd1');

    page1.sleep();
    vi.advanceTimersByTime(100);
    hub.sever('h', 'p1');
    vi.advanceTimersByTime(8000);
    expect(linkOf(host, 'd1')).toBe('asleep');

    hub.heal('h', 'p1');
    page1.wake();
    vi.advanceTimersByTime(1000);

    expect(p1.status).toBe('ready');
    expect(atHost).toEqual(['ok', 'asleep', 'ok']);
    expect(lost).not.toHaveBeenCalled();
    expect(renew).not.toHaveBeenCalled();
  });

  it('a Peer whose connection leaves while it sleeps stays asleep on the Host; waking without a Host it resets as woke, and comes back', () => {
    const { hub, host, page1, p1t, p1, p2 } = table();
    const events: string[] = [];
    host.onDeviceLost((d) => events.push(`lost ${d}`));
    host.onDeviceBack((d) => events.push(`back ${d}`));
    const renew = vi.spyOn(p1t, 'renew');
    const causes: string[] = [];
    p1.onEvent((e) => {
      if (e.kind === 'renew') causes.push(e.cause);
    });
    const atHost = links(host, 'd1');
    const seen = statuses(p1);

    page1.sleep();
    vi.advanceTimersByTime(100);
    hub.reconnect(p1t); // its connections end while it sleeps; the greeting that follows goes unanswered
    vi.advanceTimersByTime(8000);
    expect(presence(host)).toEqual([['d0', 'ok'], ['d1', 'asleep'], ['d2', 'ok']]);
    expect(linkOf(p2, 'd1')).toBe('asleep');
    expect(events).toEqual([]);
    expect(renew).not.toHaveBeenCalled();

    page1.wake();
    expect(renew).toHaveBeenCalledTimes(1);
    expect(causes).toEqual(['woke']);
    vi.advanceTimersByTime(1000);

    expect(seen).toEqual(['ready', 'reconnecting', 'syncing', 'ready']);
    expect(events).toEqual(['back d1']);
    expect(atHost).toEqual(['ok', 'asleep', 'ok']);
    for (const s of [host, p1, p2]) expect(presence(s)).toEqual(ALL_OK);
  });

  it('a Peer whose asleep word never arrives is weak, then lost; waking on that dead link, its sync timeout resets as woke', () => {
    const { hub, host, page1, p1t, p1 } = table();
    const events: string[] = [];
    host.onDeviceLost((d) => events.push(`lost ${d}`));
    host.onDeviceBack((d) => events.push(`back ${d}`));
    const renew = vi.spyOn(p1t, 'renew');
    const causes: string[] = [];
    p1.onEvent((e) => {
      if (e.kind === 'renew') causes.push(e.cause);
    });
    const atHost = links(host, 'd1');
    const seen = statuses(p1);

    hub.sever('h', 'p1');
    page1.sleep();
    vi.advanceTimersByTime(WEAK_MS + CHECK);
    expect(linkOf(host, 'd1')).toBe('weak');
    vi.advanceTimersByTime(LOST_MS - WEAK_MS);
    expect(atHost).toEqual(['ok', 'weak', 'lost']);
    expect(events).toEqual(['lost d1']);
    expect(renew).not.toHaveBeenCalled(); // asleep, it judges nobody

    page1.wake();
    vi.advanceTimersByTime(SYNC_TIMEOUT_MS + CHECK);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(causes).toEqual(['woke']);
    vi.advanceTimersByTime(1000);

    expect(seen).toEqual(['ready', 'syncing', 'reconnecting', 'syncing', 'ready']);
    expect(events).toEqual(['lost d1', 'back d1']);
    expect(atHost).toEqual(['ok', 'weak', 'lost', 'ok']);
  });

  it('an asleep Peer that never returns is lost after ASLEEP_LOST_MS, reported once', () => {
    const { host, page1, p2 } = table();
    const lost: DeviceId[] = [];
    host.onDeviceLost((d) => lost.push(d));

    page1.sleep();
    vi.advanceTimersByTime(ASLEEP_LOST_MS - 1000);
    expect(linkOf(host, 'd1')).toBe('asleep');
    expect(lost).toEqual([]);
    // The check that gives it up, and the 5 ms its roster takes to the other Peer.
    vi.advanceTimersByTime(1000 + CHECK + 5);

    expect(lost).toEqual(['d1']);
    expect(presence(host)).toEqual([['d0', 'ok'], ['d1', 'lost'], ['d2', 'ok']]);
    expect(linkOf(p2, 'd1')).toBe('lost');
    vi.advanceTimersByTime(ASLEEP_LOST_MS);
    expect(lost).toEqual(['d1']);
  });

  it('a Host asleep for 8 s keeps its Peers: they see it asleep, stay ready and reset nothing; on waking nobody is dropped', () => {
    const { hub, hostPage, host, p1t, p1, p2t, p2 } = table();
    const lost = vi.fn();
    for (const s of [host, p1, p2]) s.onDeviceLost(lost);
    const renews = [vi.spyOn(p1t, 'renew'), vi.spyOn(p2t, 'renew')];
    const hostLinks = [links(p1, 'd0'), links(p2, 'd0')];
    const seen = [statuses(p1), statuses(p2)];

    hostPage.sleep();
    expect(linkOf(host, 'd0')).toBe('asleep');
    vi.advanceTimersByTime(100);
    // A frozen page: nothing passes either way.
    hub.sever('h', 'p1');
    hub.sever('h', 'p2');
    vi.advanceTimersByTime(8000);
    for (const p of [p1, p2]) expect(linkOf(p, 'd0')).toBe('asleep');
    expect(presence(host)).toEqual([['d0', 'asleep'], ['d1', 'ok'], ['d2', 'ok']]); // it judged nobody

    hub.heal('h', 'p1');
    hub.heal('h', 'p2');
    hostPage.wake();
    vi.advanceTimersByTime(100);
    for (const s of [host, p1, p2]) expect(presence(s)).toEqual(ALL_OK);
    vi.advanceTimersByTime(LOST_MS * 2);

    for (const s of [host, p1, p2]) expect(presence(s)).toEqual(ALL_OK);
    expect(hostLinks).toEqual([['ok', 'asleep', 'ok'], ['ok', 'asleep', 'ok']]);
    expect(seen).toEqual([['ready'], ['ready']]);
    expect(lost).not.toHaveBeenCalled();
    for (const renew of renews) expect(renew).not.toHaveBeenCalled();
  });

  it('a Peer that wakes while the Host still sleeps waits for it: no sync timeout, no reset, and ready once the Host wakes', () => {
    const { hub, hostPage, page1, host, p1t, p1, p2 } = table();
    const renew = vi.spyOn(p1t, 'renew');
    const seen = statuses(p1);

    hostPage.sleep();
    vi.advanceTimersByTime(100);
    hub.sever('h', 'p1');
    hub.sever('h', 'p2');
    page1.sleep();
    vi.advanceTimersByTime(1000);
    page1.wake();
    // The frozen Host answers no clock ping: far past `SYNC_TIMEOUT_MS`, the Peer still holds on to it.
    vi.advanceTimersByTime(SYNC_TIMEOUT_MS * 3);
    expect(p1.status).toBe('syncing');
    expect(linkOf(p1, 'd0')).toBe('asleep');

    hub.heal('h', 'p1');
    hub.heal('h', 'p2');
    hostPage.wake();
    vi.advanceTimersByTime(2500);

    for (const s of [host, p1, p2]) expect(presence(s)).toEqual(ALL_OK);
    expect(seen).toEqual(['ready', 'syncing', 'ready']);
    expect(renew).not.toHaveBeenCalled();
  });

  it('without a page nothing sleeps: a silent Peer is weak, then lost, and resets with no cause', () => {
    const hub = new MemoryHub(() => 5);
    const host = hostSession(hub.connect('h'), info('d0'));
    const p1t = hub.connect('p1');
    joinSession(p1t, info('d1'));
    vi.advanceTimersByTime(2500);
    const renew = vi.spyOn(p1t, 'renew');
    const atHost = links(host, 'd1');

    hub.sever('h', 'p1');
    vi.advanceTimersByTime(LOST_MS + CHECK + 1000);

    expect(atHost).toEqual(['ok', 'weak', 'lost', 'ok']);
    expect(renew.mock.calls).toEqual([[]]);
  });
});
