import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASLEEP_LOST_MS, MemoryHub, ScriptedPage, hostSession, joinSession, type DeviceId, type DeviceInfo, type Session } from '@mgc/core';
import { defineGame, type Game, type HostContext, type JsonValue, type Manifest, type MatchEvent, type PauseReason, type ViewContext } from '@mgc/sdk';
import { SteppedFrames, headlessScreen } from '../../../packages/sdk/src/headless';
import { LOG_LINES } from '../src/gamelog';
import { openLobby, type Lobby } from '../src/lobby';
import { describePause } from '../src/pause';
import { openPlay, type Play } from '../src/play';
import { HOST_RESTARTED } from '../src/result';

const LATENCY_MS = 5;
/** Long enough for a joining Session to find the Host and sync its clock, and for the Host to hear it synced. */
const SYNC_MS = 3000;
/** Long enough for the Host's word (a Start, a close) to reach every lobby and run, and for the Game's links to open. */
const SPREAD_MS = 50;
const PX_PER_MM = 6;
const SCREEN = { widthPx: 390, heightPx: 840, dpr: 3 };

const info = (deviceId: DeviceId): DeviceInfo => ({ deviceId, name: `phone ${deviceId}`, width: 390, height: 840, dpr: 3, pxPerMm: PX_PER_MM });
const lost = (deviceId: DeviceId): PauseReason => ({ kind: 'device-lost', deviceId });

/** An event-driven Game on any number of Tiles up to four, its Players at the ends. */
const PROBE: Manifest = {
  id: 'mgc.probe',
  name: 'Probe',
  version: '0.0.0',
  tiles: { min: 1, max: 4 },
  controllers: { min: 0, max: 0 },
  players: { min: 1, max: 2 },
  tickHz: 0,
  host: './probe.js',
  view: './probe.js',
};

/**
 * A Game that keeps the context of every host (by Match) and view (by `<matchId>/<deviceId>`). Its host faults on
 * every timer, with the timer's tag as the message; the view on `viewFails` throws in its factory.
 */
function probeGame(viewFails?: DeviceId) {
  const hosts = new Map<string, HostContext<JsonValue, JsonValue>>();
  const views = new Map<string, ViewContext<JsonValue, JsonValue>>();
  const game = defineGame<JsonValue, JsonValue>({
    manifest: PROBE,
    host(ctx) {
      hosts.set(ctx.match.matchId, ctx);
      return {
        onTimer(tag) {
          throw new Error(tag);
        },
      };
    },
    view(ctx) {
      if (ctx.deviceId === viewFails) throw new Error('no view on this phone');
      views.set(`${ctx.match.matchId}/${ctx.deviceId}`, ctx);
      return { input: 'off' };
    },
  });
  return { game, hosts, views };
}

/** A phone's sound setting as its person switches it. */
interface SoundSwitch {
  on: boolean;
  onChange(fn: (on: boolean) => void): void;
  set(on: boolean): void;
}

function soundSwitch(start: boolean): SoundSwitch {
  const listeners: ((on: boolean) => void)[] = [];
  const setting: SoundSwitch = {
    on: start,
    onChange(fn: (on: boolean) => void): void {
      listeners.push(fn);
    },
    set(on: boolean): void {
      setting.on = on;
      for (const fn of listeners) fn(on);
    },
  };
  return setting;
}

/** One phone's page: its Session, lobby and Play, with what Play reported. */
interface Dev {
  session: Session;
  page: ScriptedPage;
  lobby: Lobby;
  play: Play;
  /** The layer its running view fills. */
  mount: HTMLElement;
  sound: SoundSwitch;
  /** How often `onChange` ran. */
  changes: number;
  /** Every `onEvent`, with the Manifest it came with. */
  heard: { e: MatchEvent; game: Manifest }[];
  states: { matchId: string; at: number }[];
  /** With `DevOptions.defer`: the log-only notifications `defer` holds until the test runs them. */
  deferred: (() => void)[];
  /** Called from `onEvent` once the event is recorded. */
  tap?: (e: MatchEvent) => void;
}

interface DevOptions {
  /** The Games on this phone; default the probe. */
  games?: Game[];
  /** Its sound setting; default on. */
  sound?: boolean;
  defer?: true;
}

/**
 * Host `d0` and the Peers `peers` over one MemoryHub, each on its own awake
 * page (`p-<id>` on the hub) with its lobby and Play; every Session ready.
 */
async function table(peers: DeviceId[], o: { devices?: Partial<Record<DeviceId, DevOptions>>; viewFails?: DeviceId } = {}) {
  const hub = new MemoryHub(() => LATENCY_MS);
  const probe = probeGame(o.viewFails);
  const frames = new SteppedFrames();
  const devs = new Map<DeviceId, Dev>();
  /** A page of Device `id` on connection `connection`: from now on the Device's page. */
  const open = (id: DeviceId, start: typeof hostSession, connection = `p-${id}`): Dev => {
    const opts = o.devices?.[id] ?? {};
    const page = new ScriptedPage();
    const session = start(hub.connect(connection), info(id), { page });
    const lobby = openLobby(session, PX_PER_MM, `player-at-${id}`, { games: [PROBE] });
    const mount = headlessScreen(frames, SCREEN).mount;
    const sound = soundSwitch(opts.sound ?? true);
    const heard: Dev['heard'] = [];
    const states: Dev['states'] = [];
    const deferred: Dev['deferred'] = [];
    const play = openPlay({
      session,
      lobby,
      games: opts.games ?? [probe.game],
      self: { pxPerMm: PX_PER_MM, mount },
      sound,
      ...(opts.defer && { defer: (fn: () => void) => void deferred.push(fn) }),
      onEvent: (e, _match, game) => {
        heard.push({ e, game });
        dev.tap?.(e);
      },
      onState: (matchId, at) => void states.push({ matchId, at }),
    });
    const dev: Dev = { session, page, lobby, play, mount, sound, changes: 0, heard, states, deferred };
    play.onChange(() => dev.changes++);
    devs.set(id, dev);
    return dev;
  };
  open('d0', hostSession);
  for (const id of peers) open(id, joinSession);
  await settle(SYNC_MS);
  expect([...devs.values()].map((d) => d.session.status)).toEqual([...devs.values()].map(() => 'ready'));
  return { hub, probe, open, dev: (id: DeviceId): Dev => devs.get(id)! };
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

describe('openPlay: Matches from the lobby on Sessions over MemoryHub', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('begin and close', () => {
    it('the Host’s Start runs the Match on every Device it lists and shows its layer there; a Device that joins meanwhile stays in the lobby', async () => {
      const t = await table(['d1']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      for (const d of [host, d1]) expect([d.play.running, d.mount.hidden, d.play.notice, d.play.last]).toEqual([false, true, undefined, undefined]);

      const match = host.lobby.start()!;
      expect([host.play.running, host.mount.hidden]).toEqual([true, false]);
      await settle(SPREAD_MS);
      expect([d1.play.running, d1.mount.hidden, d1.play.notice]).toEqual([true, false, undefined]);
      expect([...t.probe.views.keys()].sort()).toEqual([`${match.matchId}/d0`, `${match.matchId}/d1`]);

      const late = t.open('d3', joinSession);
      await settle(SYNC_MS);
      expect(late.lobby.match).toEqual(match);
      expect([late.play.running, late.mount.hidden]).toEqual([false, true]);
      expect(host.play.running).toBe(true);
    });

    it('a Device without the Game sits the Match out, saying so on the console', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const t = await table(['d1'], { devices: { d1: { games: [] } } });
      const [host, d1] = [t.dev('d0'), t.dev('d1')];

      const match = host.lobby.start()!;
      await settle(SPREAD_MS);
      expect(host.play.running).toBe(true);
      expect([d1.play.running, d1.mount.hidden, d1.play.last]).toEqual([false, true, undefined]);
      expect(error).toHaveBeenCalledWith(`This phone has no Game mgc.probe: it sits Match ${match.matchId} out`);
    });

    it('the Game ending closes the Match everywhere: last has its result, Players and run 1, the layer hides and every lobby is open again; the next Match is run 2', async () => {
      const t = await table(['d1']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      const match = host.lobby.start()!;
      await settle(SPREAD_MS);

      const scores = { [match.players[0]!.playerId]: 3 };
      t.probe.hosts.get(match.matchId)!.end({ scores });
      await settle(SPREAD_MS);
      for (const d of [host, d1]) {
        expect([d.play.running, d.mount.hidden, d.play.notice, d.lobby.match]).toEqual([false, true, undefined, undefined]);
        expect(d.play.last).toEqual({ reason: 'ended', detail: expect.any(String), players: match.players, result: { scores }, run: 1 });
      }

      const next = host.lobby.start()!;
      await settle(SPREAD_MS);
      for (const d of [host, d1]) expect([d.play.running, d.mount.hidden]).toEqual([true, false]);
      t.probe.hosts.get(next.matchId)!.end({});
      await settle(SPREAD_MS);
      for (const d of [host, d1]) expect(d.play.last).toMatchObject({ reason: 'ended', run: 2 });
    });

    it('the Host’s end() closes the Match on every Device as aborted; a Peer’s does nothing', async () => {
      const t = await table(['d1']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      const match = host.lobby.start()!;
      await settle(SPREAD_MS);

      d1.play.end();
      await settle(SPREAD_MS);
      expect([host.play.running, d1.play.running]).toEqual([true, true]);

      host.play.end();
      expect(host.play.running).toBe(false);
      await settle(SPREAD_MS);
      for (const d of [host, d1]) {
        expect(d.play.last).toEqual({ reason: 'aborted', detail: expect.any(String), players: match.players, run: 1 });
        expect([d.play.running, d.mount.hidden, d.lobby.match]).toEqual([false, true, undefined]);
      }
    });

    it('onEvent hears every event with the Game’s Manifest before Play acts on it; the close is in the state, then the lobby opens, then onChange runs', async () => {
      const t = await table(['d1']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      host.lobby.start();
      await settle(SPREAD_MS);

      const order: string[] = [];
      const now = (): string =>
        `running ${host.play.running}, last ${host.play.last?.run}, lobby ${host.lobby.match ? 'frozen' : 'open'}, closed lines ${host.play.log.lines.filter((l) => l.kind === 'closed').length}`;
      host.tap = (e) => {
        if (e.t === 'closed') order.push(`closed: ${now()}`);
      };
      host.play.onChange(() => order.push(`change: ${now()}`));
      host.play.end();
      expect(order).toEqual(['closed: running true, last undefined, lobby frozen, closed lines 0', 'change: running false, last 1, lobby open, closed lines 1']);

      await settle(SPREAD_MS);
      for (const d of [host, d1]) {
        expect(d.heard.map(({ e }) => e.t)).toEqual(expect.arrayContaining(['started', 'closed']));
        for (const { game } of d.heard) expect(game).toBe(PROBE);
      }
    });

    it('onState hears every state frame a Peer gets from the Host', async () => {
      const t = await table(['d1']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      const match = host.lobby.start()!;
      await settle(SPREAD_MS);

      t.probe.hosts.get(match.matchId)!.publish({ n: 1 });
      await settle(LATENCY_MS * 2);
      expect(d1.states).toEqual([{ matchId: match.matchId, at: t.probe.views.get(`${match.matchId}/d1`)!.latest()!.t }]);
      // The Host's own view gets its states in-process.
      expect(host.states).toEqual([]);
    });

    it('a change of the sound setting reaches the running view; a Match begins with the setting', async () => {
      const t = await table(['d1'], { devices: { d1: { sound: false } } });
      const match = t.dev('d0').lobby.start()!;
      await settle(SPREAD_MS);
      const view = (id: DeviceId) => t.probe.views.get(`${match.matchId}/${id}`)!;
      expect([view('d0').sound, view('d1').sound]).toEqual([true, false]);

      t.dev('d1').sound.set(true);
      await settle();
      expect(view('d1').sound).toBe(true);
    });
  });

  describe('the notice', () => {
    it('while a Match Device is lost it is describePause’s words on every Device; back and synced, it is gone', async () => {
      const t = await table(['d1', 'd2']);
      const [host, d2] = [t.dev('d0'), t.dev('d2')];
      const match = host.lobby.start()!;
      await settle(SPREAD_MS);

      // d1's page goes.
      t.dev('d1').session.close();
      expect(host.play.notice).toEqual({ kind: 'paused', ...describePause(match, lost('d1'), 'd0', 'lost') });
      expect(host.play.notice?.detail).toContain('lost its connection');
      await settle(LATENCY_MS);
      expect(d2.play.notice).toEqual({ kind: 'paused', ...describePause(match, lost('d1'), 'd2', 'lost') });

      const back = t.open('d1', joinSession, 'p-d1-again');
      await settle(SYNC_MS);
      for (const d of [host, d2, back]) expect([d.play.running, d.play.notice]).toEqual([true, undefined]);
    });

    it('reads that a Device is asleep while its page sleeps, and that it lost its connection once it is lost, the pause the same', async () => {
      const t = await table(['d1', 'd2']);
      const [host, d1, d2] = [t.dev('d0'), t.dev('d1'), t.dev('d2')];
      const match = host.lobby.start()!;
      await settle(SPREAD_MS);
      const linkOfD2 = (): string | undefined => host.session.roster().find((e) => e.info.deviceId === 'd2')?.link;

      d2.page.sleep();
      await settle(LATENCY_MS * 2);
      expect(linkOfD2()).toBe('asleep');
      expect(host.play.notice).toEqual({ kind: 'paused', ...describePause(match, lost('d2'), 'd0', 'asleep') });
      expect(host.play.notice?.detail).toContain('is asleep');
      expect(d1.play.notice).toEqual({ kind: 'paused', ...describePause(match, lost('d2'), 'd1', 'asleep') });

      // Asleep too long: lost. The Match waits for the same Device, and the words follow its roster link.
      const pauses = host.heard.filter(({ e }) => e.t === 'paused').length;
      await settle(ASLEEP_LOST_MS + 1000);
      expect(linkOfD2()).toBe('lost');
      expect(host.heard.filter(({ e }) => e.t === 'paused')).toHaveLength(pauses);
      expect(host.play.notice).toEqual({ kind: 'paused', ...describePause(match, lost('d2'), 'd0', 'lost') });
      expect(d1.play.notice).toEqual({ kind: 'paused', ...describePause(match, lost('d2'), 'd1', 'lost') });
    });

    it('a Peer whose link to the Host dies reads the reconnecting words, its Match kept; back, the notice is gone', async () => {
      const t = await table(['d1', 'd2']);
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      host.lobby.start();
      await settle(SPREAD_MS);

      t.hub.sever('p-d1', 'p-d0');
      await until(() => d1.session.status !== 'ready');
      expect(d1.play.running).toBe(true);
      expect(d1.play.notice).toEqual({ kind: 'reconnecting', headline: 'Lost the table. Reconnecting…', detail: 'the game goes on when the connection is back' });

      await settle(SYNC_MS);
      expect(d1.session.status).toBe('ready');
      expect([d1.play.running, d1.play.notice, d1.play.last]).toEqual([true, undefined, undefined]);
      expect(host.play.notice).toBeUndefined();
    });

    it('the Host’s own view closing reads view-stopped there while the Match goes on; a pause outranks it', async () => {
      const t = await table(['d1', 'd2'], { viewFails: 'd0' });
      const [host, d1] = [t.dev('d0'), t.dev('d1')];
      host.lobby.start();
      await settle(SPREAD_MS);

      expect([host.play.running, host.mount.hidden]).toEqual([true, false]);
      expect(host.play.notice).toEqual({ kind: 'view-stopped', headline: 'The game stopped on this phone', detail: 'The game crashed · the game goes on for the others' });
      expect(host.play.log.lines.map((l) => l.kind)).toContain('closed');
      expect(host.play.last).toBeUndefined();
      expect([d1.play.running, d1.play.notice]).toEqual([true, undefined]);

      t.dev('d2').session.close();
      expect(host.play.notice?.kind).toBe('paused');
    });

    it('a Host that comes back without the Match closes the Peer’s as link-lost, in the words that the first phone restarted', async () => {
      const t = await table(['d1']);
      const d1 = t.dev('d1');
      const match = t.dev('d0').lobby.start()!;
      await settle(SPREAD_MS);

      // The Host's page reloads: a new page hosts as the same Device, its lobby naming no Match.
      t.hub.disconnect('p-d0');
      expect(d1.play.notice?.kind).toBe('reconnecting');
      t.open('d0', hostSession, 'p-d0-again');
      await settle(SYNC_MS);

      expect(d1.session.status).toBe('ready');
      expect([d1.play.running, d1.mount.hidden, d1.play.notice, d1.lobby.match]).toEqual([false, true, undefined, undefined]);
      expect(d1.play.last).toEqual({ reason: 'link-lost', detail: expect.any(String), said: HOST_RESTARTED, players: match.players, run: 1 });
    });
  });

  describe('the game log', () => {
    it('gains a line per log, fault and close, moving its version; counts the faults among the newest LOG_LINES; is empty again when the next Match begins', async () => {
      const t = await table(['d1']);
      const host = t.dev('d0');
      const match = host.lobby.start()!;
      await settle(SPREAD_MS);
      const game = t.probe.hosts.get(match.matchId)!;
      expect(host.play.log).toEqual({ lines: [], faults: 0, version: 0 });

      game.log('hello', { n: 1 });
      await settle(LATENCY_MS);
      expect(host.play.log).toEqual({ lines: [{ kind: 'log', text: 'host: hello {"n":1}' }], faults: 0, version: 1 });

      game.timer('boom', 0);
      await settle(LATENCY_MS);
      expect(host.play.log.lines.at(-1)).toEqual({ kind: 'fault', text: 'host.onTimer: boom' });
      expect([host.play.log.faults, host.play.log.version]).toEqual([1, 2]);

      // The newest LOG_LINES only: the fault scrolls out, and counts no more.
      for (let i = 0; i < LOG_LINES; i++) game.log(i);
      await settle(LATENCY_MS);
      const { lines, faults } = host.play.log;
      expect([lines.length, lines[0], lines.at(-1), faults]).toEqual([LOG_LINES, { kind: 'log', text: 'host: 0' }, { kind: 'log', text: `host: ${LOG_LINES - 1}` }, 0]);

      host.play.end();
      const closed = host.play.log;
      expect(closed.lines.at(-1)?.kind).toBe('closed');

      host.lobby.start();
      expect(host.play.running).toBe(true);
      expect(host.play.log).toEqual({ lines: [], faults: 0, version: closed.version + 1 });
    });

    it('a change of the log alone reaches onChange through defer, once however many lines arrive before it runs; a pause notifies at once', async () => {
      const t = await table(['d1', 'd2'], { devices: { d0: { defer: true } } });
      const host = t.dev('d0');
      const match = host.lobby.start()!;
      await settle(SPREAD_MS);
      const game = t.probe.hosts.get(match.matchId)!;
      expect(host.deferred).toEqual([]);
      const changes = host.changes;

      game.log('a');
      game.log('b');
      game.log('c');
      await settle(LATENCY_MS);
      expect(host.play.log.lines.map((l) => l.text)).toEqual(['host: a', 'host: b', 'host: c']);
      expect([host.changes, host.deferred.length]).toEqual([changes, 1]);
      host.deferred.shift()!();
      expect(host.changes).toBe(changes + 1);

      game.log('d');
      await settle(LATENCY_MS);
      expect([host.changes, host.deferred.length]).toEqual([changes + 1, 1]);
      const log = host.play.log;
      // d2's page goes: the pause is told at once, the log with it, and the log itself is as it was.
      t.dev('d2').session.close();
      expect(host.play.notice?.kind).toBe('paused');
      expect(host.changes).toBe(changes + 2);
      expect(host.play.log).toBe(log);
      host.deferred.shift()!();
      expect(host.changes).toBe(changes + 2);
    });
  });
});
