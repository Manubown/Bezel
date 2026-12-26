import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryHub, ScriptedPage, hostSession, joinSession, type DeviceInfo, type Session } from '@mgc/core';
import {
  defineGame,
  inProcessLink,
  type Device,
  type DeviceId,
  type HostContext,
  type JsonValue,
  type MatchEvent,
  type MatchHandle,
  type MatchInfo,
  type NetFrame,
  type Tile,
  type ViewContext,
} from '../src';
import { REAL_ENV } from '../src/env';
import { SteppedFrames, headlessScreen } from '../src/headless';
import { BYE_TIMEOUT_MS } from '../src/match';
import { MATCH_CHANNEL, REJOIN_GRACE_MS, openMatchRunWith, type MatchRun, type RunPause } from '../src/match-run';

const LATENCY_MS = 5;
/** Long enough for a joining Session to find the Host and sync its clock, and for the Host to hear it synced. */
const SYNC_MS = 3000;
const SCREEN = { widthPx: 390, heightPx: 844, dpr: 3 };
const RECONNECTING: RunPause = { kind: 'reconnecting' };
const lost = (deviceId: DeviceId): RunPause => ({ kind: 'device-lost', deviceId });

const info = (deviceId: DeviceId): DeviceInfo => ({ deviceId, name: deviceId, width: 390, height: 844, dpr: 3, pxPerMm: 6 });

/** Tiles in a row, in the given order; event-driven (no ticks). */
function matchOf(matchId: string, ids: DeviceId[]): MatchInfo {
  const tiles = ids.map((deviceId, i): Tile => ({ deviceId, x: i * 75, y: 0, w: 70, h: 150, rot: 0 }));
  return {
    matchId,
    seed: 1,
    tickHz: 0,
    players: [{ playerId: 'p-ann', name: 'Ann' }],
    devices: tiles.map((tile): Device => ({ deviceId: tile.deviceId, role: 'tile', name: tile.deviceId, tile, screenMm: { x: tile.w, y: tile.h } })),
    tiles,
    bounds: { x: 0, y: 0, w: ids.length * 75 - 5, h: 150 },
  };
}

/** A Game that keeps the context of every host (by Match) and view (by `<matchId>/<deviceId>`); the view on `viewFails` throws in its factory. */
function probeGame(viewFails?: DeviceId) {
  const hosts = new Map<string, HostContext<JsonValue, JsonValue>>();
  const views = new Map<string, ViewContext<JsonValue, JsonValue>>();
  const game = defineGame<JsonValue, JsonValue>({
    manifest: {
      id: 'mgc.probe',
      name: 'Probe',
      version: '0.0.0',
      tiles: { min: 1, max: 4 },
      controllers: { min: 0, max: 0 },
      players: { min: 0, max: 2 },
      host: './probe.js',
      view: './probe.js',
    },
    host(ctx) {
      hosts.set(ctx.match.matchId, ctx);
      return {};
    },
    view(ctx) {
      if (ctx.deviceId === viewFails) throw new Error('no view on this phone');
      views.set(`${ctx.match.matchId}/${ctx.deviceId}`, ctx);
      return { input: 'off' };
    },
  });
  return { game, hosts, views };
}

/** A pause as the tests write it. */
function label(p: RunPause | undefined): string {
  if (p === undefined) return 'none';
  if (p.kind === 'device-lost') return `device-lost ${p.deviceId}`;
  if (p.kind === 'platform') return `platform ${p.note ?? ''}`;
  return p.kind;
}

/** One phone's page: its Session and the run on it, with what the run reported. */
interface Dev {
  session: Session;
  page: ScriptedPage;
  run: MatchRun & { handle(): MatchHandle | undefined };
  /** `onEvent`, as `<matchId> <t>`, with its reason for a close. */
  events: string[];
  /** Every Match `link` was asked for, in order. */
  asked: string[];
  states: { matchId: string; at: number }[];
  /** `running.paused` from each begin on, at each change of it (`label`). */
  pauses: string[];
  /** Called from `onEvent` once the event is recorded. */
  tap?: (e: MatchEvent) => void;
}

interface DevOptions {
  /** `link` says undefined: this phone has no such Game. */
  sitOut?: true;
  sound?: boolean;
}

/**
 * Host `d0` and the Peers `peers` over one MemoryHub, each on its own awake
 * page (`p-<id>` on the hub) with a run open on it and nothing named; every
 * Session ready unless `ready` is false.
 */
async function table(peers: DeviceId[], o: { devices?: Partial<Record<DeviceId, DevOptions>>; ready?: false; viewFails?: DeviceId } = {}) {
  const hub = new MemoryHub(() => LATENCY_MS);
  const probe = probeGame(o.viewFails);
  const frames = new SteppedFrames();
  /** A page of Device `id` on connection `peerId`. */
  const open = (id: DeviceId, start: typeof hostSession, peerId = `p-${id}`): Dev => {
    const page = new ScriptedPage();
    const session = start(hub.connect(peerId), info(id), { page });
    const opts = o.devices?.[id] ?? {};
    const events: string[] = [];
    const asked: string[] = [];
    const states: Dev['states'] = [];
    const run = openMatchRunWith(
      session,
      {
        self: { pxPerMm: 6, mount: headlessScreen(frames, SCREEN).mount },
        link: (match) => {
          asked.push(match.matchId);
          return opts.sitOut ? undefined : inProcessLink(() => Promise.resolve({ default: probe.game }));
        },
        ...(opts.sound !== undefined && { sound: opts.sound }),
        onEvent: (e, match) => {
          events.push(`${match.matchId} ${e.t}${e.t === 'closed' || e.t === 'view-closed' ? ` ${e.reason}` : ''}`);
          dev.tap?.(e);
        },
        onState: (matchId, at) => states.push({ matchId, at }),
      },
      REAL_ENV,
    );
    const dev: Dev = { session, page, run, events, asked, states, pauses: [] };
    let shown: string | undefined;
    run.onChange(() => {
      const now = run.running && label(run.running.paused);
      if (now !== undefined && now !== shown) dev.pauses.push(now);
      shown = now;
    });
    return dev;
  };
  const devs = new Map<DeviceId, Dev>([['d0', open('d0', hostSession)]]);
  for (const id of peers) devs.set(id, open(id, joinSession));
  if (o.ready !== false) {
    await settle(SYNC_MS);
    expect([...devs.values()].map((d) => d.session.status)).toEqual([...devs.values()].map(() => 'ready'));
  }
  return {
    hub,
    probe,
    open,
    dev: (id: DeviceId): Dev => devs.get(id)!,
    /** Every Device hears the Host name `match`. */
    name(match: MatchInfo | undefined): void {
      for (const d of devs.values()) d.run.name(match);
    },
  };
}

/** Lets due timers and network messages land, `ms` on, and every link delivery they set off. */
async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/** Moves time on 50 ms at a time until `done`, for at most `ms`. */
async function until(done: () => boolean, ms = 20000): Promise<void> {
  for (let waited = 0; !done(); waited += 50) {
    if (waited >= ms) throw new Error(`not within ${ms} ms`);
    await settle(50);
  }
}

describe('openMatchRun: Matches on Sessions over MemoryHub', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('begin', () => {
    it('begins a named Match on the Devices it lists, on a Peer only once its channel is ready', async () => {
      const t = await table(['d1', 'd2'], { ready: false });
      const [host, d1, d2] = [t.dev('d0'), t.dev('d1'), t.dev('d2')];
      const m = matchOf('m1', ['d0', 'd1']);
      host.run.name(m);
      expect(host.run.running).toEqual({ match: m, paused: undefined, viewClosed: undefined });

      // d1 found the Host and hears the Match named while its clock still syncs: it waits, so it runs on the Host's clock.
      await settle(LATENCY_MS);
      expect(d1.session.status).toBe('syncing');
      d1.run.name(m);
      d2.run.name(m);
      expect(d1.run.running).toBeUndefined();
      expect(d1.asked).toEqual([]);

      await settle(SYNC_MS);
      expect(d1.session.status).toBe('ready');
      expect(d1.run.running).toEqual({ match: m, paused: undefined, viewClosed: undefined });
      expect(d1.asked).toEqual(['m1']);
      expect(d1.events).toContain('m1 started');
      // d2 is not in it: never asked, never running.
      expect(d2.run.running).toBeUndefined();
      expect(d2.asked).toEqual([]);
    });

    it('a Device with no link for the Game sits the Match out and is not asked again', async () => {
      const t = await table(['d1'], { devices: { d1: { sitOut: true } } });
      const d1 = t.dev('d1');
      const m = matchOf('m1', ['d0', 'd1']);
      t.name(m);
      expect(d1.run.running).toBeUndefined();
      expect(d1.asked).toEqual(['m1']);

      await settle(SYNC_MS); // roster and clock changes meanwhile
      d1.run.name(m);
      expect(d1.asked).toEqual(['m1']);
      expect(d1.run.running).toBeUndefined();
      expect(d1.run.last).toBeUndefined();
      expect(t.dev('d0').run.running?.match).toBe(m);
    });

    it('the Host’s end() closes the Match on every Device as aborted; a closed Match does not run again, the next one does, and last.run counts them', async () => {
      const t = await table(['d1']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      const m1 = matchOf('m1', ['d0', 'd1']);
      t.name(m1);
      await settle(LATENCY_MS * 4);

      d1.run.end(); // a Peer cannot end it
      await settle(LATENCY_MS * 2);
      expect([host.run.running?.match, d1.run.running?.match]).toEqual([m1, m1]);

      host.run.end();
      expect(host.run.running).toBeUndefined();
      await settle(LATENCY_MS);
      for (const d of [host, d1]) expect(d.run.last).toMatchObject({ match: m1, run: 1, reason: 'aborted', hostRestarted: false, result: undefined });

      // Still named, and named again: it ran here.
      await settle(SYNC_MS);
      t.name(m1);
      for (const d of [host, d1]) expect([d.run.running, d.asked]).toEqual([undefined, ['m1']]);

      const m2 = matchOf('m2', ['d0', 'd1']);
      t.name(m2);
      await settle(LATENCY_MS * 4);
      for (const d of [host, d1]) expect(d.run.running?.match).toBe(m2);
      host.run.end();
      await settle(LATENCY_MS);
      for (const d of [host, d1]) expect(d.run.last).toMatchObject({ match: m2, run: 2, reason: 'aborted' });

      t.name(m1);
      for (const d of [host, d1]) expect([d.run.running, d.asked]).toEqual([undefined, ['m1', 'm2']]);
    });

    it('a ready Peer whose Host names no Match, or another, stops the running one as aborted', async () => {
      const t = await table(['d1', 'd2']);
      const [host, d1, d2] = [t.dev('d0'), t.dev('d1'), t.dev('d2')];
      t.name(matchOf('m1', ['d0', 'd1', 'd2']));
      await settle(LATENCY_MS * 4);

      d1.run.name(undefined);
      expect(d1.run.running).toBeUndefined();
      expect(d1.run.last).toMatchObject({ reason: 'aborted', hostRestarted: false });

      // Another that does not list d2: it stops m1 and sits m2 out.
      d2.run.name(matchOf('m2', ['d0', 'd1']));
      expect(d2.run.running).toBeUndefined();
      expect(d2.run.last).toMatchObject({ match: { matchId: 'm1' }, reason: 'aborted' });
      expect(d2.asked).toEqual(['m1']);

      expect(host.run.running?.match.matchId).toBe('m1');
    });
  });

  describe('frames', () => {
    it('a Peer sends its frames to the Host alone and takes them only from the Host', async () => {
      const t = await table(['d1', 'd2']);
      const [host, d1, d2] = [t.dev('d0'), t.dev('d1'), t.dev('d2')];
      const m = matchOf('m1', ['d0', 'd1', 'd2']);
      t.name(m);
      await settle(LATENCY_MS * 4);

      const sent = vi.spyOn(d1.session, 'send');
      t.probe.views.get('m1/d1')!.send({ hi: 1 });
      await settle();
      d1.run.handle()!.hello();
      expect(sent.mock.calls.map(([channel, frame, to]) => [channel, (frame as NetFrame).t, to])).toEqual([
        [MATCH_CHANNEL, 'send', 'd0'],
        [MATCH_CHANNEL, 'hello', 'd0'],
      ]);

      // d2 sends d1 what only the Host may: the Host relays it stamped from d2, and d1 drops it.
      d2.session.send(MATCH_CHANNEL, { v: 1, t: 'close', reason: 'aborted', detail: 'from d2' }, 'd1');
      await settle(LATENCY_MS * 2);
      expect(d1.run.running?.match).toBe(m);
      expect(d1.events.filter((e) => e.startsWith('m1 closed'))).toEqual([]);
      // The same from the Host closes it.
      host.session.send(MATCH_CHANNEL, { v: 1, t: 'close', reason: 'aborted', detail: 'from the Host' }, 'd1');
      await settle(LATENCY_MS);
      expect(d1.run.last).toMatchObject({ reason: 'aborted', detail: 'from the Host' });
    });

    it('onState hears every state frame a Peer gets from the Host', async () => {
      const t = await table(['d1', 'd2']);
      t.name(matchOf('m1', ['d0', 'd1', 'd2']));
      await settle(LATENCY_MS * 4);

      const game = t.probe.hosts.get('m1')!;
      game.publish({ n: 1 });
      await settle(1);
      game.publish({ n: 2 }, 'd1');
      await settle(LATENCY_MS * 2);
      const d1 = t.dev('d1');
      expect(d1.states.map((s) => s.matchId)).toEqual(['m1', 'm1']);
      expect(d1.states[1]!.at).toBe(t.probe.views.get('m1/d1')!.latest()!.t);
      expect(t.dev('d2').states).toEqual([d1.states[0]]);
      // The Host's own view gets its states in-process.
      expect(t.dev('d0').states).toEqual([]);
    });

    it('a ‘latest’ Match’s states reach the channel as latest; its pause and close go ordered, the pause after the newest states again, ordered', async () => {
      const t = await table(['d1']);
      const host = t.dev('d0');
      t.name({ ...matchOf('m1', ['d0', 'd1']), states: 'latest' });
      await settle(LATENCY_MS * 4);

      const sent = vi.spyOn(host.session, 'send');
      const game = t.probe.hosts.get('m1')!;
      game.publish({ n: 1 });
      game.publish({ n: 2 }, 'd1');
      await settle();
      host.run.handle()!.setPaused({ kind: 'platform' });
      host.run.end();
      expect(sent.mock.calls.map(([channel, frame, to, delivery]) => [channel, (frame as NetFrame).t, to, delivery])).toEqual([
        [MATCH_CHANNEL, 'state', undefined, 'latest'],
        [MATCH_CHANNEL, 'state', 'd1', 'latest'],
        [MATCH_CHANNEL, 'state', undefined, undefined],
        [MATCH_CHANNEL, 'state', 'd1', undefined],
        [MATCH_CHANNEL, 'pause', undefined, undefined],
        [MATCH_CHANNEL, 'close', undefined, undefined],
      ]);
    });
  });

  describe('the Host’s pause', () => {
    it('the loss of a Match Device pauses the Match on every Device, naming it, until it is back and synced', async () => {
      const t = await table(['d1', 'd2', 'd3']);
      const [host, d1, d2, d3] = [t.dev('d0'), t.dev('d1'), t.dev('d2'), t.dev('d3')];
      const m = matchOf('m1', ['d0', 'd1', 'd2']);
      t.name(m);
      await settle(LATENCY_MS * 4);

      // A Device outside the Match goes: the Match goes on.
      d3.run.close();
      d3.session.close();
      await settle(LATENCY_MS * 2);
      expect(host.run.running?.paused).toBeUndefined();

      // d2's page goes.
      d2.run.close();
      d2.session.close();
      expect(host.run.running?.paused).toEqual(lost('d2'));
      await settle(LATENCY_MS);
      expect(d1.run.running?.paused).toEqual(lost('d2'));

      // Back as a new page: it begins its part once ready and hears the pause, but the Match waits for its clock report.
      const back = t.open('d2', joinSession, 'p-d2-again');
      back.run.name(m);
      await settle(500);
      expect(back.run.running?.match).toBe(m);
      expect(host.session.roster().find((e) => e.info.deviceId === 'd2')).toMatchObject({ present: true, sync: { synced: false } });
      for (const d of [host, d1, back]) expect(d.run.running?.paused).toEqual(lost('d2'));

      await settle(1500);
      for (const d of [host, d1, back]) expect(d.run.running?.paused).toBeUndefined();
    });

    it('an asleep Match Device pauses it the same way; awake and synced, the Match resumes', async () => {
      const t = await table(['d1', 'd2']);
      const [host, d1, d2] = [t.dev('d0'), t.dev('d1'), t.dev('d2')];
      t.name(matchOf('m1', ['d0', 'd1', 'd2']));
      await settle(LATENCY_MS * 4);

      d1.page.sleep();
      await settle(LATENCY_MS);
      expect(host.session.roster().find((e) => e.info.deviceId === 'd1')).toMatchObject({ link: 'asleep', present: true });
      expect(host.run.running?.paused).toEqual(lost('d1'));
      await settle(LATENCY_MS);
      expect(d2.run.running?.paused).toEqual(lost('d1'));
      await settle(8000);
      expect(host.run.running?.paused).toEqual(lost('d1'));

      d1.page.wake();
      await settle(LATENCY_MS * 2);
      expect(host.session.roster().find((e) => e.info.deviceId === 'd1')).toMatchObject({ link: 'ok', sync: { synced: false } });
      expect(host.run.running?.paused).toEqual(lost('d1'));

      await settle(1500);
      for (const d of [host, d1, d2]) expect(d.run.running?.paused).toBeUndefined();
      // On d1: waking, it rode out its channel's sync, then showed its pause again until the resume.
      expect(d1.pauses).toEqual(['none', 'device-lost d1', 'reconnecting', 'device-lost d1', 'none']);
    });

    it('the Host’s own page falling asleep pauses the Match on every Device in the same turn; awake, it resumes', async () => {
      const t = await table(['d1', 'd2']);
      const [host, d1, d2] = [t.dev('d0'), t.dev('d1'), t.dev('d2')];
      t.name(matchOf('m1', ['d0', 'd1', 'd2']));
      await settle(LATENCY_MS * 4);

      const sent = vi.spyOn(host.session, 'send');
      host.page.sleep();
      // Before its page stops: paused here, and the pause on its way to every Peer.
      expect(host.run.running?.paused).toEqual(lost('d0'));
      expect(sent.mock.calls.map(([channel, frame, to]) => [channel, (frame as NetFrame).t, to])).toEqual([[MATCH_CHANNEL, 'pause', undefined]]);
      await settle(LATENCY_MS);
      for (const d of [d1, d2]) expect(d.run.running?.paused).toEqual(lost('d0'));

      host.page.wake();
      expect(host.run.running?.paused).toBeUndefined();
      await settle(LATENCY_MS);
      for (const d of [d1, d2]) expect(d.run.running?.paused).toBeUndefined();
    });
  });

  describe('a Peer through a reconnect', () => {
    it.each([
      ['the Host’s pause from before', true],
      ['no pause', false],
    ])('a Peer whose link dies shows reconnecting; back, it says hello once, then shows the runtime’s pause: %s', async (_case, hold) => {
      const t = await table(['d1', 'd2']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      const m = matchOf('m1', ['d0', 'd1', 'd2']);
      t.name(m);
      await settle(LATENCY_MS * 4);
      if (hold) {
        host.run.handle()!.setPaused({ kind: 'platform', note: 'hold' });
        await settle(LATENCY_MS);
        expect(d1.run.running?.paused).toEqual({ kind: 'platform', note: 'hold' });
      }
      // What d1 sends and what its run shows, in one order.
      const said: string[] = [];
      const send = d1.session.send.bind(d1.session);
      vi.spyOn(d1.session, 'send').mockImplementation((channel, data, to) => {
        said.push(`send ${(data as NetFrame).t}`);
        send(channel, data, to);
      });
      d1.run.onChange(() => said.push(`paused ${label(d1.run.running?.paused)}`));

      t.hub.sever('p-d1', 'p-d0');
      await until(() => d1.session.status !== 'ready');
      expect(d1.run.running?.paused).toEqual(RECONNECTING);
      await settle(SYNC_MS);

      expect(d1.session.status).toBe('ready');
      expect(said).toEqual(['paused reconnecting', 'send hello', `paused ${hold ? 'platform hold' : 'none'}`, 'paused device-lost d1', 'paused none']);
      expect(d1.run.running?.match).toBe(m);
      expect(d1.run.last).toBeUndefined();
      expect(host.run.running?.paused).toBeUndefined();
    });

    it(`a Peer not back within ${REJOIN_GRACE_MS} ms closes its part as link-lost, and rejoins the Match once its channel is ready again`, async () => {
      const t = await table(['d1']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      const m = matchOf('m1', ['d0', 'd1']);
      t.name(m);
      await settle(LATENCY_MS * 4);

      // d1's network stays down: every connection it makes dies before its clock syncs.
      let down = true;
      d1.session.onChange(() => {
        if (down && d1.session.status === 'syncing') t.hub.sever('p-d1', 'p-d0');
      });
      t.hub.sever('p-d1', 'p-d0');
      await until(() => d1.session.status !== 'ready');
      expect(d1.run.running?.paused).toEqual(RECONNECTING);
      await settle(REJOIN_GRACE_MS - 1000);
      expect(d1.session.status).not.toBe('ready');
      expect(d1.run.running).toMatchObject({ match: m, paused: RECONNECTING });

      await settle(1000);
      expect(d1.run.running).toBeUndefined();
      expect(d1.run.last).toMatchObject({ match: m, run: 1, reason: 'link-lost', hostRestarted: false });

      down = false;
      await until(() => d1.run.running !== undefined);
      expect(d1.session.status).toBe('ready');
      expect(d1.run.running?.match).toBe(m);
      expect(d1.asked).toEqual(['m1', 'm1']);
      // The Host waited for it, and resumes once it synced.
      expect(host.run.running?.paused).toEqual(lost('d1'));
      await settle(SYNC_MS);
      expect([host.run.running?.paused, d1.run.running?.paused]).toEqual([undefined, undefined]);
    });

    it.each([
      ['the Host it began under: its page reloaded', 'd0', true],
      ['another Host', 'd9', false],
    ])('a Peer back with a Host that names no Match closes its part as link-lost; hostRestarted when it is %s', async (_case, hostId, restarted) => {
      const t = await table(['d1']);
      const d1 = t.dev('d1');
      const m = matchOf('m1', ['d0', 'd1']);
      t.name(m);
      await settle(LATENCY_MS * 4);

      // The Host's connection goes with its page; a new page hosts under the same code.
      t.hub.disconnect('p-d0');
      expect(d1.session.status).toBe('reconnecting');
      expect(d1.run.running?.paused).toEqual(RECONNECTING);
      t.open(hostId, hostSession, `p-${hostId}-again`);
      await settle(LATENCY_MS);
      expect(d1.session.status).toBe('syncing');
      // Its lobby names no Match: only `ready` settles it.
      d1.run.name(undefined);
      expect(d1.run.running).toMatchObject({ match: m, paused: RECONNECTING });

      await settle(SYNC_MS);
      expect(d1.session.status).toBe('ready');
      expect(d1.run.running).toBeUndefined();
      expect(d1.run.last).toMatchObject({ match: m, run: 1, reason: 'link-lost', hostRestarted: restarted });
    });

    it('a Peer whose Session closes (searching) closes its part as link-lost', async () => {
      const t = await table(['d1']);
      const d1 = t.dev('d1');
      t.name(matchOf('m1', ['d0', 'd1']));
      await settle(LATENCY_MS * 4);

      d1.session.close();
      expect(d1.session.status).toBe('searching');
      expect(d1.run.running).toBeUndefined();
      expect(d1.run.last).toMatchObject({ reason: 'link-lost', hostRestarted: false });
    });
  });

  describe('events, sound and close', () => {
    it('a close reaches onEvent first, then the state, then onChange once; the result the Game ended with is kept', async () => {
      const t = await table(['d1']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      t.name(matchOf('m1', ['d0', 'd1']));
      await settle(LATENCY_MS * 4);

      const order: string[] = [];
      const now = (d: Dev): string => `running ${d.run.running?.match.matchId}, last ${d.run.last?.run}`;
      for (const [id, d] of [['d0', host], ['d1', d1]] as const) {
        d.tap = (e) => {
          if (e.t === 'closed') order.push(`${id} closed: ${now(d)}`);
        };
        d.run.onChange(() => order.push(`${id} change: ${now(d)}`));
      }
      t.probe.hosts.get('m1')!.end({ scores: { 'p-ann': 3 } });
      await settle(BYE_TIMEOUT_MS + LATENCY_MS);

      expect(order).toEqual([
        'd0 closed: running m1, last undefined',
        'd0 change: running undefined, last 1',
        'd1 closed: running m1, last undefined',
        'd1 change: running undefined, last 1',
      ]);
      for (const d of [host, d1]) expect(d.run.last).toMatchObject({ reason: 'ended', result: { scores: { 'p-ann': 3 } } });
      expect(d1.events.slice(-2)).toEqual(['m1 ended', 'm1 closed ended']);
    });

    it('the Host’s own view closing on its own shows as viewClosed while the Match goes on', async () => {
      const t = await table(['d1'], { viewFails: 'd0' });
      const m = matchOf('m1', ['d0', 'd1']);
      t.name(m);
      await settle(LATENCY_MS * 4);

      const host = t.dev('d0');
      expect(host.run.running).toMatchObject({ match: m, viewClosed: { reason: 'fault' } });
      expect(host.events).toContain('m1 view-closed fault');
      expect(host.run.last).toBeUndefined();
      expect(t.dev('d1').run.running).toMatchObject({ match: m, viewClosed: undefined });
    });

    it('setSound reaches the running view at once, and the next Match begins with it', async () => {
      const t = await table(['d1'], { devices: { d1: { sound: false } } });
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      t.name(matchOf('m1', ['d0', 'd1']));
      await settle(LATENCY_MS * 4);
      expect([t.probe.views.get('m1/d0')!.sound, t.probe.views.get('m1/d1')!.sound]).toEqual([true, false]);

      d1.run.setSound(true);
      await settle();
      expect(t.probe.views.get('m1/d1')!.sound).toBe(true);

      host.run.end();
      await settle(LATENCY_MS);
      host.run.setSound(false);
      t.name(matchOf('m2', ['d0', 'd1']));
      await settle(LATENCY_MS * 4);
      expect([t.probe.views.get('m2/d0')!.sound, t.probe.views.get('m2/d1')!.sound]).toEqual([false, true]);
    });

    it('close() stops the running Match as link-lost; nothing follows, whatever the channel does', async () => {
      const t = await table(['d1']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      t.name(matchOf('m1', ['d0', 'd1']));
      await settle(LATENCY_MS * 4);
      let changes = 0;
      d1.run.onChange(() => changes++);

      d1.run.close();
      expect(d1.run.running).toBeUndefined();
      expect(d1.run.last).toMatchObject({ match: { matchId: 'm1' }, run: 1, reason: 'link-lost', hostRestarted: false });
      expect(d1.run.handle()).toBeUndefined();
      expect(changes).toBe(1);
      const events = [...d1.events];

      // The Host closes m1 and names m2, which lists d1; then its connection goes.
      host.run.end();
      const m2 = matchOf('m2', ['d0', 'd1']);
      host.run.name(m2);
      d1.run.name(m2);
      await settle(SYNC_MS);
      t.hub.disconnect('p-d0');
      await settle(SYNC_MS);

      expect(changes).toBe(1);
      expect(d1.run.running).toBeUndefined();
      expect(d1.run.last?.run).toBe(1);
      expect(d1.asked).toEqual(['m1']);
      expect(d1.events).toEqual(events);
    });
  });
});
