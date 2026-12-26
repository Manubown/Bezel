import { Surface, type Vec2 } from '@mgc/layout';
import type { Env } from './env';
import type { Game, ViewContext } from './game';
import { headlessScreen, SteppedFrames, type CanvasOp, type HeadlessScreen } from './headless';
import { linkInProcess } from './in-process';
import type { MatchEvent, MatchHandle } from './match';
import { openMatchRunWith, type HostChannel, type MatchRun } from './match-run';
import type { Device, DeviceId, Input, JsonValue, MatchInfo, MatchResult, PauseReason } from './types';

export interface TestMatchOptions {
  game: Game;
  /** Its `states` is ignored: the Match runs with the Game's `Manifest.states`, as the lobby freezes it. */
  match: MatchInfo;
  /** The Device that hosts; default the first in `match.devices`, as the lobby orders them. */
  host?: DeviceId;
  /** CSS px per mm on every Device; default 6. */
  pxPerMm?: number;
  /** Every Device's sound setting as the Match starts (`ViewContext.sound`); default on. `setSound` changes one. */
  sound?: boolean;
}

export interface TestMatch<S extends JsonValue = JsonValue> {
  /** Shared time, ms; starts at 0. */
  now(): number;
  /**
   * Advances the fake clock by `ms`, one animation frame per fixed step (60 per
   * second without one), and lets every frame's frames land before the next.
   * Views draw in the same frame batch as the host step, possibly before that
   * step's publish lands: read `drawn` after one more frame. Four Devices run at
   * roughly 6–12× real time; give a long Match a test timeout.
   */
  tick(ms: number): Promise<void>;
  /**
   * A pointer event on `deviceId`'s view at `at` (a Tile: world mm; a
   * Controller: its screen mm), on the last element the view appended to its
   * root (else the SDK's capture), whatever the position, then one animation
   * frame at the current time: it reaches the host game before the next tick
   * (at once when event-driven). `at` is not checked against the Device's screen.
   */
  input(deviceId: DeviceId, phase: Input['phase'], at: Vec2, pointerId?: number): Promise<void>;
  /** `deviceId`'s view `send`s `msg` to the host game, then everything it set off lands. */
  send(deviceId: DeviceId, msg: JsonValue): Promise<void>;
  /**
   * What `deviceId`'s view drew in its last frame: every canvas call as
   * `[name, ...args]` (a property write as `['fillStyle=', value]`), after the
   * SDK's own clear and world transform. Empty before the first frame.
   */
  drawn(deviceId: DeviceId): readonly CanvasOp[];
  /**
   * The Host platform's `setPaused`, as on a Device's loss (a reason) and
   * return (`null`), then everything it set off. Time does not move.
   */
  setPaused(reason: PauseReason | null): Promise<void>;
  /**
   * Peer `deviceId`'s page reloads mid-Match: its Match run closes (as
   * `link-lost`) and a new one on the same Session channel begins the Match
   * again on a fresh screen with nothing retained, as on a reloaded phone; its
   * view gets the current picture from the Host's answer to its `hello`, then
   * everything that set off lands. The Host does not pause (the reload is
   * quicker than its loss detection). `drawn`, `state`, `latest` and `events`
   * then read the new page. Throws for the Host.
   */
  reload(deviceId: DeviceId): Promise<void>;
  /**
   * The platform's `setSound` on `deviceId`, as when its person switches sound
   * on or off: its running view reads it from `ctx.sound`, and so does the view
   * a reload starts there. Time does not move.
   */
  setSound(deviceId: DeviceId, on: boolean): Promise<void>;
  /** Nothing crosses `deviceId`'s link for `ms` of test time: ordered frames to and from it land after that, in order, at once; `'latest'` states sent to it meanwhile are lost. */
  stall(deviceId: DeviceId, ms: number): void;
  /** The `from`-th to `to`-th (`from` alone: just that one) `'latest'` states sent to `deviceId` from now on are lost. Throws for a Game that did not say `states: 'latest'`. */
  drop(deviceId: DeviceId, from: number, to?: number): void;
  /** The latest state `deviceId`'s view has applied. */
  state(deviceId: DeviceId): S | undefined;
  /** The same with its host time: the view's `latest()`. */
  latest(deviceId: DeviceId): { state: S; t: number } | undefined;
  /** The result, once the host game ended the Match. */
  result(): MatchResult | undefined;
  /** What the Match runtime reported on `deviceId`'s page, in order. */
  events(deviceId: DeviceId): readonly MatchEvent[];
  /** Aborts the Match if it still runs. */
  stop(): Promise<void>;
}

/**
 * A whole Match in one process for a game's tests: every Device of `match`
 * runs it as the app does, through `openMatchRun` (so where frames go and whose
 * frames a Device takes are the platform's own rules), on an in-memory Session
 * where every Device is present and synced, over the in-process link (so every
 * frame is cloned as it will be in an iframe), with a headless screen per
 * Device, a fake shared clock, and pointer input scripted through each view's
 * own capture. A Game that says `states: 'latest'` runs so: its states travel
 * as `'latest'`, which `stall` and `drop` may lose. Never touches global timers.
 */
export async function createTestMatch<S extends JsonValue = JsonValue>(o: TestMatchOptions): Promise<TestMatch<S>> {
  const hostId = o.host ?? o.match.devices[0]?.deviceId;
  if (hostId === undefined || !o.match.devices.some((d) => d.deviceId === hostId)) {
    throw new Error(`createTestMatch: host ${String(hostId)} is not a Device of the Match`);
  }
  const pxPerMm = o.pxPerMm ?? 6;
  // The Match as the lobby freezes it: its `states` is the Game's.
  const { states } = o.game.manifest;
  const match: MatchInfo = { ...o.match };
  if (states === undefined) delete match.states;
  else match.states = states;

  let clock = 0;
  /** `every` 0: fires once. */
  const timers: { every: number; due: number; fn: () => void; live: boolean }[] = [];
  const schedule = (every: number, ms: number, fn: () => void): (() => void) => {
    const timer = { every, due: clock + ms, fn, live: true };
    timers.push(timer);
    return () => void (timer.live = false);
  };
  const env: Env = {
    wall: () => clock,
    mono: () => clock,
    every: (ms, fn) => schedule(ms, ms, fn),
    after: (ms, fn) => schedule(0, ms, fn),
  };
  const frames = new SteppedFrames();

  // The views' contexts, to read what each view holds.
  const views = new Map<DeviceId, ViewContext<JsonValue, JsonValue>>();
  const game: Game = {
    ...o.game,
    view(ctx) {
      views.set(ctx.deviceId, ctx);
      return o.game.view(ctx);
    },
  };
  const link = linkInProcess(() => Promise.resolve({ default: game }), env);
  /** Each Device's channel; a reloaded page opens its new run on the same one. */
  const net = memorySession(o.match.devices.map((d) => d.deviceId), hostId, () => clock, env);

  const devices = new Map<DeviceId, { run: MatchRun & { handle(): MatchHandle | undefined }; events: MatchEvent[]; screen: HeadlessScreen; surface: Surface | undefined }>();
  /** Each Device's sound setting: what its page would read from its storage at a reload. */
  const sound = new Map(o.match.devices.map((d) => [d.deviceId, o.sound ?? true]));
  /** `d`'s page: a Match run on a fresh screen, replacing whatever ran there, which begins the Match the Host names. */
  const start = (d: Device): void => {
    const { deviceId, tile } = d;
    const screen = headlessScreen(frames, { widthPx: d.screenMm.x * pxPerMm, heightPx: d.screenMm.y * pxPerMm, dpr: 1 });
    const events: MatchEvent[] = [];
    const run = openMatchRunWith(
      net.channels.get(deviceId)!,
      {
        self: { pxPerMm, mount: screen.mount },
        link: () => link,
        sound: sound.get(deviceId) ?? true,
        onEvent: (e) => events.push(e),
      },
      env,
    );
    const surface = tile && new Surface({ id: deviceId, x: tile.x, y: tile.y, w: tile.w, h: tile.h, rot: tile.rot }, pxPerMm);
    devices.set(deviceId, { run, events, screen, surface });
    run.name(match);
  };
  for (const d of o.match.devices) start(d);

  const device = (id: DeviceId) => {
    const d = devices.get(id);
    if (!d) throw new Error(`createTestMatch: no Device ${id} in the Match`);
    return d;
  };
  /** Advances the clock to `to`, firing due timers on the way, then one animation frame. */
  const frame = async (to: number): Promise<void> => {
    for (;;) {
      const next = timers.filter((t) => t.live && t.due <= to).sort((a, b) => a.due - b.due)[0];
      if (!next) break;
      clock = next.due;
      if (next.every > 0) next.due += next.every;
      else next.live = false;
      next.fn();
    }
    clock = to;
    frames.fire(clock);
    await settle();
  };
  const frameMs = o.match.tickHz > 0 ? 1000 / o.match.tickHz : 1000 / 60;
  const latest = (deviceId: DeviceId): { state: S; t: number } | undefined => {
    device(deviceId);
    // The view's own record of the state it applied; `S` is the caller's claim about the game.
    return views.get(deviceId)?.latest() as { state: S; t: number } | undefined;
  };

  await settle();
  const notStarted = [...devices].filter(([, d]) => !d.events.some((e) => e.t === 'started')).map(([id]) => id);
  if (notStarted.length > 0) throw new Error(`createTestMatch: not started on ${notStarted.join(', ')}: ${JSON.stringify(device(notStarted[0]!).events)}`);

  return {
    now: () => clock,
    async tick(ms) {
      const end = clock + ms;
      // Steps land exactly on frames: the runtime adds the same step to the same start.
      while (clock + frameMs <= end + 1e-9) await frame(clock + frameMs);
      if (clock < end) await frame(end);
    },
    async input(deviceId, phase, at, pointerId = 1) {
      const { screen, surface } = device(deviceId);
      const px = surface ? surface.worldToPx(at) : { x: at.x * pxPerMm, y: at.y * pxPerMm };
      screen.pointer(`pointer${phase}`, { pointerId, x: px.x, y: px.y });
      frames.fire(clock);
      await settle();
    },
    async send(deviceId, msg) {
      const view = views.get(deviceId);
      if (!view) throw new Error(`createTestMatch: no view on ${deviceId}`);
      view.send(msg);
      await settle();
    },
    drawn: (deviceId) => device(deviceId).screen.canvases[0]?.context.ops ?? [],
    async setPaused(reason) {
      // The platform's pause policy pauses only for a lost or asleep Device; a test pauses for any reason, on the runtime.
      device(hostId).run.handle()?.setPaused(reason);
      await settle();
    },
    async reload(deviceId) {
      if (deviceId === hostId) throw new Error(`createTestMatch: the Host ${hostId} cannot reload: its Match would end`);
      device(deviceId).run.close();
      views.delete(deviceId);
      start(o.match.devices.find((d) => d.deviceId === deviceId)!);
      await settle();
    },
    async setSound(deviceId, on) {
      const { run } = device(deviceId);
      sound.set(deviceId, on);
      run.setSound(on);
      await settle();
    },
    stall(deviceId, ms) {
      device(deviceId);
      net.stall(deviceId, ms);
    },
    drop(deviceId, from, to = from) {
      device(deviceId);
      if (match.states !== 'latest') throw new Error(`createTestMatch: ${o.game.manifest.id} did not say states: 'latest', so none of its states is lost`);
      net.drop(deviceId, from, to);
    },
    latest,
    state: (deviceId) => latest(deviceId)?.state,
    result() {
      const ended = device(hostId).events.find((e) => e.t === 'ended');
      return ended?.t === 'ended' ? ended.result : undefined;
    },
    events: (deviceId) => device(deviceId).events,
    async stop() {
      device(hostId).run.end();
      await settle();
    },
  };
}

/** The Session a test Match runs in, and the script of its links. */
interface MemoryNet {
  channels: ReadonlyMap<DeviceId, HostChannel>;
  /** `TestMatch.stall`, on `env`'s clock. */
  stall(deviceId: DeviceId, ms: number): void;
  /** The `from`-th to `to`-th `'latest'` messages sent to `deviceId` from now on are lost. */
  drop(deviceId: DeviceId, from: number, to: number): void;
}

/**
 * The Session a test Match runs in, in memory: each Device's channel to the
 * Host, always `ready` on the shared clock `now`, with the Host first in the
 * roster and every Device present, linked and synced. Nobody is lost, falls
 * asleep or reconnects here, so `onChange` and `onDeviceLost` never fire.
 * Between Devices data crosses as JSON, in order, asynchronously, like the
 * Transport: cloned as it is sent, then one microtask per Device it is for
 * (`to` omitted: every other Device; this Device itself: dropped) hands it to
 * the handlers that Device has on that channel when it lands. A `'latest'`
 * message travels the same way unless the script loses it: a stall of either
 * end, or a `drop` of its number among the `'latest'` messages to its Device.
 * A stall holds the ordered messages across the stalled Device's link and
 * lands them in send order once it ends (on `env`'s clock).
 */
function memorySession(ids: readonly DeviceId[], host: DeviceId, now: () => number, env: Env): MemoryNet {
  type Handler = (data: unknown, from: DeviceId) => void;
  const order = [host, ...ids.filter((id) => id !== host)];
  const roster = order.map((deviceId) => ({ info: { deviceId }, present: true, link: 'ok', sync: { synced: true } }) as const);
  /** Each Device's handlers, by channel. */
  const handlers = new Map(order.map((id) => [id, new Map<string, Set<Handler>>()]));
  /** Each stalled Device: until when, and the landings across its link held meanwhile, in send order. */
  const stalls = new Map<DeviceId, { until: number; held: (() => void)[] }>();
  /** How many `'latest'` messages were sent to each Device so far. */
  const latestTo = new Map<DeviceId, number>();
  /** The numbers among the `'latest'` messages to `deviceId` that are lost. */
  const drops: { deviceId: DeviceId; from: number; to: number }[] = [];
  /** One microtask on, `to`'s handlers on `channel` get `wire`; while either end is stalled it waits for the stall to end. */
  const land = (to: DeviceId, channel: string, wire: unknown, from: DeviceId): void => {
    const stall = stalls.get(from) ?? stalls.get(to);
    if (stall) {
      stall.held.push(() => land(to, channel, wire, from));
      return;
    }
    queueMicrotask(() => {
      for (const h of handlers.get(to)?.get(channel) ?? []) h(wire, from);
    });
  };
  const deliver = (to: DeviceId, channel: string, data: unknown, from: DeviceId, delivery: 'ordered' | 'latest' | undefined): void => {
    if (delivery === 'latest') {
      const nth = (latestTo.get(to) ?? 0) + 1;
      latestTo.set(to, nth);
      if (stalls.has(from) || stalls.has(to) || drops.some((d) => d.deviceId === to && d.from <= nth && nth <= d.to)) return;
    }
    land(to, channel, JSON.parse(JSON.stringify(data)) as unknown, from);
  };
  const never = (): (() => void) => () => {};
  const channelOf = (deviceId: DeviceId): HostChannel => ({
    self: { deviceId },
    role: deviceId === host ? 'host' : 'peer',
    status: 'ready',
    clock: { now },
    roster: () => roster,
    send(channel, data, to, delivery) {
      if (to !== undefined) {
        if (to !== deviceId) deliver(to, channel, data, deviceId, delivery);
        return;
      }
      for (const other of order) if (other !== deviceId) deliver(other, channel, data, deviceId, delivery);
    },
    onMessage(channel, handler) {
      const byChannel = handlers.get(deviceId)!;
      const set = byChannel.get(channel) ?? new Set<Handler>();
      byChannel.set(channel, set.add(handler));
      return () => void set.delete(handler);
    },
    onChange: never,
    onDeviceLost: never,
  });
  return {
    channels: new Map(order.map((id) => [id, channelOf(id)])),
    stall(deviceId, ms) {
      const until = now() + ms;
      const stall = stalls.get(deviceId);
      if (stall) stall.until = Math.max(stall.until, until);
      else stalls.set(deviceId, { until, held: [] });
      env.after(ms, () => {
        const ended = stalls.get(deviceId);
        // A later, longer stall of the same Device ends with its own timer.
        if (!ended || now() < ended.until) return;
        stalls.delete(deviceId);
        for (const f of ended.held) f();
      });
    },
    drop(deviceId, from, to) {
      const sent = latestTo.get(deviceId) ?? 0;
      drops.push({ deviceId, from: sent + from, to: sent + to });
    },
  };
}

/**
 * Lets every queued microtask (link and Session deliveries, and whatever they
 * set off) run: one macrotask, from a channel no fake-timer library replaces.
 */
function settle(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

export type { CanvasOp } from './headless';
export { taskLink } from './task-link';
export { checkLink, type LinkAdapter } from './link-contract';
