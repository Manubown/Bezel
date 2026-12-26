import { vi } from 'vitest';
import { MemoryHub, hostSession, joinSession, type Session } from '@mgc/core';
import { buildLayout } from '@mgc/layout';
import {
  defineGame,
  inProcessLink,
  type CloseReason,
  type Device,
  type DeviceId,
  type Down,
  type Frame,
  type Game,
  type HostContext,
  type Input,
  type JsonValue,
  type LinkFactory,
  type MatchEvent,
  type MatchHandle,
  type MatchInfo,
  type MatchResult,
  type PauseReason,
  type PlayerId,
  type Sender,
  type Tile,
  type Up,
  type ViewContext,
} from '../src';
import { REAL_ENV } from '../src/env';
import { SteppedFrames, headlessScreen, type HeadlessScreen, type HeadlessScreenOptions, type Matrix } from '../src/headless';
import { openMatchRunWith, type HostChannel, type MatchRun } from '../src/match-run';
import { taskLink, type LinkAdapter } from '../src/testing';

export const TILE_MM = { w: 70, h: 150 };

/** A frame in flight on a task-per-frame link of `ADAPTERS`: the delivery, the cancel of its zero-delay timer, and the `setTimeout` (the fake clock) that armed it. */
interface Hop {
  run: () => void;
  cancel: () => void;
  clock: typeof setTimeout;
}

/** Hops not run yet, oldest first: `settle` runs them without moving time, as in-process deliveries land in microtasks. */
const hops = new Set<Hop>();

/** Most hops one `settle` runs: a longer chain is a game and a platform answering each other forever. */
const HOP_LIMIT = 1000;

/**
 * `taskLink`'s deferral in the harness: a zero-delay timer as by default, so frames flow whenever fake time moves, with
 * the hop kept for `settle`. A fake clock arms a zero-delay timer set while it runs timers 1 ms on, so without the
 * drain each hop of a chain would need time to move.
 */
function hop(run: () => void): void {
  const timer = setTimeout(() => {
    hops.delete(h);
    run();
  }, 0);
  const h: Hop = { run, cancel: () => clearTimeout(timer), clock: setTimeout };
  hops.add(h);
}

/**
 * Every link adapter the Match runs on: in-process (microtask batches) and one task per frame, as an iframe delivers;
 * `settle` and `step` land the latter's frames as they land the former's.
 */
export const ADAPTERS: readonly (readonly [name: string, adapter: LinkAdapter])[] = [
  ['in-process', inProcessLink],
  ['task-per-frame', (load) => taskLink(load, hop)],
];

/** A row of Tiles in the given order, then Controllers. */
export function matchOf(o: { tiles: DeviceId[]; controllers?: DeviceId[]; tickHz?: number }): MatchInfo {
  const layout = buildLayout('row', o.tiles.map((id) => ({ id, ...TILE_MM })));
  const tiles: Tile[] = layout.devices.map(({ id, x, y, w, h, rot }) => ({ deviceId: id, x, y, w, h, rot }));
  return matchFromTiles(tiles, layout.bounds, o.controllers ?? [], o.tickHz ?? 50);
}

export function matchFromTiles(tiles: Tile[], bounds: MatchInfo['bounds'], controllers: DeviceId[], tickHz: number): MatchInfo {
  const devices: Device[] = [
    ...tiles.map((tile): Device => ({ deviceId: tile.deviceId, role: 'tile', name: tile.deviceId, tile, screenMm: { x: tile.w, y: tile.h } })),
    ...controllers.map((deviceId): Device => ({ deviceId, role: 'controller', name: deviceId, screenMm: { x: TILE_MM.w, y: TILE_MM.h } })),
  ];
  return {
    matchId: 'match-1',
    seed: 7,
    tickHz,
    players: [
      { playerId: 'p-ann', name: 'Ann' },
      { playerId: 'p-bo', name: 'Bo' },
    ],
    devices,
    tiles,
    bounds,
  };
}

/** `got`: the phase of the input the host published this state for. */
export type ProbeState = { n: number; to?: DeviceId; got?: Input['phase'] };

export interface Probe {
  game: Game;
  rec: ProbeRecord;
}

/** What one view saw, in order: states, the local echo of its own input, pauses and resumes, Holder changes. */
export type Seen =
  | { state: ProbeState }
  | { input: Input }
  | { pause: PauseReason }
  | { resume: number }
  | { holder: { controller: DeviceId; playerId: PlayerId | null } };

/** A host `onPause`/`onResume`, with how many ticks and inputs had run before it. */
export type HostPause = ({ pause: PauseReason } | { resume: number }) & { afterTicks: number; afterInputs: number };

export interface ProbeRecord {
  /** Host ticks in order. */
  ticks: { dt: number; now: number }[];
  /** Host `onInput` in order, with how many ticks had run before it. */
  inputs: { input: Input; afterTicks: number }[];
  /** Host `onMessage` in order, with how many ticks had run before it. */
  messages: { msg: JsonValue; from: Sender; afterTicks: number }[];
  /** Host `onTimer` in order, with how many ticks had run before it. */
  timers: { tag: string; now: number; afterTicks: number }[];
  /** Host `onPause`/`onResume` in order. */
  pauses: HostPause[];
  /**
   * Host `onInput`/`onMessage`/`onHolder`/`onTimer` and every view's
   * `onHolder`, in the one order they happened: `host input d3:2 down by
   * p-ann`, `host msg {"n":1} from d3 by p-ann`, `host holder d3=p-ann`,
   * `d1 holder d3=p-ann`, `host timer turn`.
   */
  journal: string[];
  host: HostContext<ProbeState, JsonValue> | undefined;
  views: Map<DeviceId, ViewContext<ProbeState, JsonValue>>;
  /** What each view's `mount` was handed. */
  mounts: Map<DeviceId, HTMLElement>;
  /** Every state each view received, in order. */
  states: Map<DeviceId, { state: ProbeState; t: number }[]>;
  /** States, input echoes, pauses, resumes and Holder changes per view, interleaved as they happened. */
  seen: Map<DeviceId, Seen[]>;
  /** Each view's `onEnd`. */
  ends: Map<DeviceId, { reason: CloseReason; result?: MatchResult }[]>;
  /** Every frame each view drew, with the transform it was handed. */
  draws: Map<DeviceId, { frame: Frame<ProbeState>; transform: Matrix }[]>;
}

const by = (s: Sender): string => `${s.deviceId}${s.playerId === undefined ? '' : ` by ${s.playerId}`}`;

/**
 * A recording Game. Its host publishes `{ n }` on tick n unless `onTick` takes
 * over (`tick: false`: it has no `tick` at all), and hands every input to
 * `onInput`; its views record states, input echoes, Holder changes and the
 * end, what `mount` got when `mount` is on, and frames when `draw` is on (a
 * function is also called on each frame, after it was recorded, and may
 * throw). `view` runs first in every view's factory and may throw.
 */
export function probeGame(
  o: {
    tick?: false;
    onTick?: (ctx: HostContext<ProbeState, JsonValue>, n: number) => void;
    onInput?: (ctx: HostContext<ProbeState, JsonValue>, i: Input) => void;
    view?: (ctx: ViewContext<ProbeState, JsonValue>) => void;
    mount?: true;
    draw?: true | ((deviceId: DeviceId, n: number) => void);
    input?: 'off';
  } = {},
): Probe {
  const rec: ProbeRecord = {
    ticks: [],
    inputs: [],
    messages: [],
    timers: [],
    pauses: [],
    journal: [],
    host: undefined,
    views: new Map(),
    mounts: new Map(),
    states: new Map(),
    seen: new Map(),
    ends: new Map(),
    draws: new Map(),
  };
  const game = defineGame<ProbeState, JsonValue>({
    manifest: {
      id: 'mgc.probe',
      name: 'Probe',
      version: '0.0.0',
      tiles: { min: 1, max: 4 },
      controllers: { min: 0, max: 1 },
      players: { min: 0, max: 2 },
      host: './probe.js',
      view: './probe.js',
    },
    host(ctx) {
      rec.host = ctx;
      return {
        ...(o.tick !== false && {
          tick(dt: number, now: number) {
            rec.ticks.push({ dt, now });
            const n = rec.ticks.length;
            if (o.onTick) o.onTick(ctx, n);
            else ctx.publish({ n });
          },
        }),
        onInput(input) {
          rec.inputs.push({ input, afterTicks: rec.ticks.length });
          rec.journal.push(`host input ${input.deviceId}:${input.pointerId} ${input.phase}${input.playerId === undefined ? '' : ` by ${input.playerId}`}`);
          o.onInput?.(ctx, input);
        },
        onMessage(msg, from) {
          rec.messages.push({ msg, from, afterTicks: rec.ticks.length });
          rec.journal.push(`host msg ${JSON.stringify(msg)} from ${by(from)}`);
        },
        onHolder(controller, playerId) {
          rec.journal.push(`host holder ${controller}=${playerId}`);
        },
        onTimer(tag, now) {
          rec.timers.push({ tag, now, afterTicks: rec.ticks.length });
          rec.journal.push(`host timer ${tag}`);
        },
        onPause(reason) {
          rec.pauses.push({ pause: reason, afterTicks: rec.ticks.length, afterInputs: rec.inputs.length });
        },
        onResume(now) {
          rec.pauses.push({ resume: now, afterTicks: rec.ticks.length, afterInputs: rec.inputs.length });
        },
      };
    },
    view(ctx) {
      o.view?.(ctx);
      rec.views.set(ctx.deviceId, ctx);
      const states: { state: ProbeState; t: number }[] = [];
      const seen: Seen[] = [];
      const ends: { reason: CloseReason; result?: MatchResult }[] = [];
      const draws: { frame: Frame<ProbeState>; transform: Matrix }[] = [];
      rec.states.set(ctx.deviceId, states);
      rec.seen.set(ctx.deviceId, seen);
      rec.ends.set(ctx.deviceId, ends);
      rec.draws.set(ctx.deviceId, draws);
      return {
        onState(state, t) {
          states.push({ state, t });
          seen.push({ state });
        },
        onInput(input) {
          seen.push({ input });
        },
        onHolder(controller, playerId) {
          seen.push({ holder: { controller, playerId } });
          rec.journal.push(`${ctx.deviceId} holder ${controller}=${playerId}`);
        },
        onPause(reason) {
          seen.push({ pause: reason });
        },
        onResume(now) {
          seen.push({ resume: now });
        },
        onEnd(r) {
          ends.push(r);
        },
        ...(o.mount && {
          mount(root: HTMLElement) {
            rec.mounts.set(ctx.deviceId, root);
          },
        }),
        ...(o.draw && {
          draw(frame: Frame<ProbeState>) {
            const m = frame.ctx.getTransform();
            draws.push({ frame, transform: { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f } });
            if (typeof o.draw === 'function') o.draw(ctx.deviceId, draws.length);
          },
        }),
        ...(o.input && { input: o.input }),
      };
    },
  });
  return { game, rec };
}

/** One Device's page: its Session, the Match run on it, and what its Match did and drew. */
export interface RigDevice {
  /** The page's Match run over its Session, named the rig's Match. */
  run: MatchRun;
  /** The runtime of the Match running here, for a test that drives it directly; throws while none runs. */
  readonly handle: MatchHandle;
  /** Every runtime event of this page's Matches, in order. */
  events: MatchEvent[];
  screen: HeadlessScreen;
  session: Session;
}

export interface Rig {
  frames: SteppedFrames;
  devices: Map<DeviceId, RigDevice>;
  /** The hub every Session's connection is on: a test scripts its links here (`latest`, `sever`, …). */
  hub: MemoryHub;
  /** Added to every Device's shared clock as its Match run sees it: a test's stand-in for a clock re-estimate. */
  skewMs: number;
  /** The Host's shared clock, skew included. */
  sharedNow(): number;
  /**
   * Peer `id`'s page goes: its Match run closes (its part of the Match as
   * `link-lost`, and it hears its Session no more), then its connection leaves
   * the hub. Returns what it had; its Session still sends, from the stale
   * connection.
   */
  drop(id: DeviceId): RigDevice;
  /**
   * Peer `id` comes back as a new page: a new Session under a new peer id with
   * the same `deviceId`, and at once a new Match run on it over a fresh screen
   * in `devices`, named the Match. The run begins it once that Session is
   * ready, as in the app.
   */
  rejoin(id: DeviceId): void;
}

/**
 * One Session per Device of `match` over a MemoryHub (`host` hosts, the rest
 * join and sync), then on each a Match run (`openMatchRunWith`) over that
 * Session, named `match`, as the app opens it: the run begins the Match on
 * every Device (`authority` on the Host) and sends a Peer's frames to the
 * Host, and on the Host it pauses the Match on the loss of a Match Device.
 */
export function startMatch(o: {
  game: Game;
  match: MatchInfo;
  host: DeviceId;
  latencyMs?: number;
  /** Per-Device module load; defaults to resolving `game` at once. */
  load?: (id: DeviceId) => Promise<{ default: Game }>;
  /** What every Device's links run on; default the in-process link. */
  adapter?: LinkAdapter;
  /** Per Device, what its Match run opens its links through instead of the adapter's link `base` (e.g. `tapLink(base)`). */
  link?: (id: DeviceId, base: LinkFactory) => LinkFactory;
  pxPerMm?: number;
  screen?: HeadlessScreenOptions;
}): Rig {
  const hub = new MemoryHub(() => o.latencyMs ?? 0);
  const pxPerMm = o.pxPerMm ?? 6;
  const screen = o.screen ?? { widthPx: 390, heightPx: 844, dpr: 3 };
  /** Each Session's transport peer id: a Device that comes back gets a new one. */
  const peerIdOf = new Map<Session, string>();
  const join = (id: DeviceId, open: typeof hostSession): Session => {
    const peerId = `peer-${peerIdOf.size + 1}-of-${id}`;
    const session = open(hub.connect(peerId), { deviceId: id, name: id, width: screen.widthPx, height: screen.heightPx, dpr: screen.dpr, pxPerMm });
    peerIdOf.set(session, peerId);
    return session;
  };
  const sessions = new Map<DeviceId, Session>([[o.host, join(o.host, hostSession)]]);
  for (const d of o.match.devices) if (d.deviceId !== o.host) sessions.set(d.deviceId, join(d.deviceId, joinSession));
  vi.advanceTimersByTime(3000);
  const unsynced = [...sessions.values()].filter((s) => s.status !== 'ready');
  if (unsynced.length > 0) throw new Error(`Sessions not ready: ${unsynced.map((s) => s.self.deviceId).join(', ')}`);

  const frames = new SteppedFrames();
  /** `session` as a Match run sees it: the Session itself, its shared clock `rig.skewMs` on. */
  const channelOf = (session: Session): HostChannel => ({
    self: session.self,
    role: session.role,
    get status() {
      return session.status;
    },
    clock: { now: () => session.clock.now() + rig.skewMs },
    roster: () => session.roster(),
    send: (channel, data, to, delivery) => session.send(channel, data, to, delivery),
    onMessage: (channel, handler) => session.onMessage(channel, handler),
    onChange: (handler) => session.onChange(handler),
    onDeviceLost: (handler) => session.onDeviceLost(handler),
  });
  /** A page of Device `id` on `session`: a fresh screen and a Match run named the Match, which begins it once `session` is ready. */
  const openPage = (id: DeviceId, session: Session): void => {
    const fake = headlessScreen(frames, screen);
    const events: MatchEvent[] = [];
    const load = o.load ?? (() => Promise.resolve({ default: o.game }));
    const base = (o.adapter ?? inProcessLink)(() => load(id));
    const run = openMatchRunWith(channelOf(session), { self: { pxPerMm, mount: fake.mount }, link: () => (o.link ? o.link(id, base) : base), onEvent: (e) => events.push(e) }, REAL_ENV);
    rig.devices.set(id, {
      run,
      get handle() {
        const handle = run.handle();
        if (!handle) throw new Error(`harness: no Match runs on ${id}`);
        return handle;
      },
      events,
      screen: fake,
      session,
    });
    run.name(o.match);
  };
  const rig: Rig = {
    frames,
    devices: new Map(),
    hub,
    skewMs: 0,
    sharedNow: () => sessions.get(o.host)!.clock.now() + rig.skewMs,
    drop(id) {
      const gone = rig.devices.get(id)!;
      gone.run.close();
      hub.disconnect(peerIdOf.get(gone.session)!);
      return gone;
    },
    rejoin(id) {
      openPage(id, join(id, joinSession));
    },
  };
  for (const [id, session] of sessions) openPage(id, session);
  return rig;
}

/** A link factory's links with every frame seen in both directions, and a way into the stream the platform hears. */
export interface Tapped {
  link: LinkFactory;
  /** What the platform posted on each side's link, in order. */
  down: Record<'host' | 'view', Down[]>;
  /** Delivers `f` to the platform as if that side's game had sent it (cloned, at once). */
  inject(side: 'host' | 'view', f: unknown): void;
}

/**
 * Wraps `base`: `up` sees every frame a game sends before the platform does
 * and returns what the platform gets instead (`undefined`: nothing), as a
 * buggy or foreign game side would speak.
 */
export function tapLink(base: LinkFactory, up: (f: Up, side: 'host' | 'view') => Up | undefined = (f) => f): Tapped {
  const down: Tapped['down'] = { host: [], view: [] };
  const hear = new Map<'host' | 'view', (f: Up) => void>();
  return {
    down,
    inject(side, f) {
      const h = hear.get(side);
      if (!h) throw new Error(`tapLink: the ${side} link is not open`);
      h(structuredClone(f) as Up);
    },
    link: async (opts) => {
      const link = await base(opts);
      return {
        post(f) {
          down[opts.side].push(structuredClone(f));
          link.post(f);
        },
        onFrame(h) {
          hear.set(opts.side, h);
          return link.onFrame((f) => {
            const g = up(f, opts.side);
            if (g) h(g);
          });
        },
        close: () => link.close(),
      };
    },
  };
}

/** The events of a kind, in order. */
export function eventsOf<T extends MatchEvent['t']>(events: readonly MatchEvent[], t: T): Extract<MatchEvent, { t: T }>[] {
  return events.filter((e): e is Extract<MatchEvent, { t: T }> => e.t === t);
}

/**
 * Lets queued link deliveries and due network messages land, advancing fake time by `ms`, then every frame still in
 * flight on a task-per-frame link, and whatever each sets off, without moving time further.
 */
export async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await drain();
}

/**
 * Runs the hops left, oldest first, each followed by its microtasks and the timers due now, until none is left. A hop
 * armed under an earlier test's fake clock went with that clock and is dropped.
 */
async function drain(): Promise<void> {
  for (let n = 0; ; n++) {
    const [h] = hops;
    if (!h) return;
    if (n === HOP_LIMIT) throw new Error(`settle: frames still in flight after ${HOP_LIMIT} hops`);
    hops.delete(h);
    if (h.clock !== setTimeout) continue;
    h.cancel();
    h.run();
    await vi.advanceTimersByTimeAsync(0);
  }
}

/** One animation frame `ms` after the previous one, once what the step set off on the links landed, then everything the frame set off locally. */
export async function step(rig: Rig, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await drain();
  rig.frames.fire(performance.now());
  await settle();
}
