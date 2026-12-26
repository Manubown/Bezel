import { REAL_ENV, type Env } from './env';
import { runMatchWith, type MatchEvent, type MatchHandle } from './match';
import type { CloseReason, DeviceId, MatchInfo, MatchResult, PauseReason } from './types';
import type { LinkFactory, NetFrame } from './wire';

/** The Session channel Match frames travel on. */
export const MATCH_CHANNEL = 'match';
/** How long (ms) a Peer keeps its Match while its channel reconnects: from the first moment it rides a reconnect out until it is `ready` again. */
export const REJOIN_GRACE_MS = 30000;

/** What a Match needs of a Session: a channel to the Host with a roster and the shared clock. `@mgc/core`'s `Session` satisfies it structurally; the SDK never imports it, and no Transport or PeerId is in it. */
export interface HostChannel {
  readonly self: { readonly deviceId: DeviceId };
  readonly role: 'host' | 'peer';
  readonly status: 'searching' | 'syncing' | 'ready' | 'reconnecting' | 'ended';
  /** Shared Session time in ms (the Host's clock). */
  readonly clock: { now(): number };
  /** Host first. */
  roster(): readonly { readonly info: { readonly deviceId: DeviceId }; readonly present: boolean; readonly link: 'ok' | 'weak' | 'asleep' | 'lost'; readonly sync: { readonly synced: boolean } }[];
  /** `delivery` omitted or `'ordered'`: once, in send order; `'latest'`: at most once, and it may be lost or overtaken (the Session's word for it). */
  send(channel: string, data: unknown, to?: DeviceId, delivery?: 'ordered' | 'latest'): void;
  onMessage(channel: string, handler: (data: unknown, from: DeviceId) => void): () => void;
  onChange(handler: () => void): () => void;
  onDeviceLost(handler: (deviceId: DeviceId) => void): () => void;
}

export interface MatchRunOptions {
  /** `mount`: a positioned element the running view fills. */
  self: { pxPerMm: number; mount: HTMLElement };
  /** Asked once per begin: the Game's link for `match`; undefined = this Device sits that Match out and is not asked again for it. */
  link(match: MatchInfo): LinkFactory | undefined;
  /** The Device's sound setting when a Match begins (default on); `setSound` changes it. */
  sound?: boolean;
  /** Every runtime event of a Match this Device runs, a stale Match's included, before the run acts on it. */
  onEvent?(e: MatchEvent, match: MatchInfo): void;
  /** Peer: a `state` frame from the Host arrived, stamped `at` (delivery statistics). Called before the frame is delivered. */
  onState?(matchId: string, at: number): void;
}

/** Why the running Match stands still on this Device: the Host's pause, or this Peer riding out a reconnect. */
export type RunPause = PauseReason | { readonly kind: 'reconnecting' };

export interface Running {
  readonly match: MatchInfo;
  readonly paused: RunPause | undefined;
  /** Host: its own view closed on its own while the Match goes on. */
  readonly viewClosed: { readonly reason: CloseReason; readonly detail: string } | undefined;
}
export interface Closed {
  readonly match: MatchInfo;
  /** Counts the Matches closed on this Device by this run, from 1: two closes are never the same value. */
  readonly run: number;
  readonly reason: CloseReason;
  readonly detail: string;
  /** `link-lost` because the Host the Match began under is back without naming it: its page reloaded. */
  readonly hostRestarted: boolean;
  readonly result: MatchResult | undefined;
}
export interface MatchRun {
  /** The Match the Host names now (the lobby's word), or none. Idempotent; called on every change of it. */
  name(match: MatchInfo | undefined): void;
  /** Replaced, never mutated. */
  readonly running: Running | undefined;
  readonly last: Closed | undefined;
  /** After `running` or `last` changed. */
  onChange(handler: () => void): () => void;
  /** Host: ends the running Match on every Device (`aborted`). A no-op on a Peer, or with none running. */
  end(): void;
  /** The running view hears it now; the next Match begins with it. */
  setSound(on: boolean): void;
  /**
   * The page goes: closes this Device's part as `link-lost` and unsubscribes from the channel. Nothing follows. On
   * the Host its part is the Match: every Device hears it end as `link-lost`.
   */
  close(): void;
}

/** A Peer riding out a reconnect: one value, so `running.paused` changes only when it does. */
const RECONNECTING: RunPause = Object.freeze({ kind: 'reconnecting' });

/** The Match running on this Device. */
interface Current {
  readonly match: MatchInfo;
  readonly handle: MatchHandle;
  /** The channel's Host when it began. */
  readonly host: DeviceId | undefined;
  /** Host: its pause policy for this Match. */
  readonly away: AwayPolicy | undefined;
  /** The pause as the runtime last reported it. */
  pause: PauseReason | undefined;
  /** What the Game ended it with, once it did. */
  result: MatchResult | undefined;
  /** This run stopped it as `link-lost` because the Host it began under came back naming no Match. */
  hostRestarted: boolean;
}

/** The Host's pause policy for one Match: the loss of a Match Device, and the return. */
interface AwayPolicy {
  /** The channel lost `deviceId`. */
  lost(deviceId: DeviceId): void;
  /** The roster changed: a Device fell asleep, came back, or synced. */
  check(): void;
}

/**
 * Wires the Matches the Host names onto this Device's Session: which Match
 * begins here and when, where its frames go, how a Peer rides out a
 * reconnect, and when the Host pauses for a Match Device that went away. The
 * app and the SDK's tests run on it alike; Games never see it.
 */
export function openMatchRun(channel: HostChannel, options: MatchRunOptions): MatchRun {
  return openMatchRunWith(channel, options, REAL_ENV);
}

/** `openMatchRun` on `env`'s clocks and timers (the test harness's fake ones), plus the running Match's runtime handle for the SDK's own tests of `runMatch`. */
export function openMatchRunWith(channel: HostChannel, options: MatchRunOptions, env: Env): MatchRun & { handle(): MatchHandle | undefined } {
  const self = channel.self.deviceId;
  const authority = channel.role === 'host';
  const hostNow = (): DeviceId | undefined => channel.roster()[0]?.info.deviceId;
  const handlers = new Set<() => void>();
  const notify = (): void => handlers.forEach((h) => h());

  /** The Match the Host names now. */
  let named: MatchInfo | undefined;
  let current: Current | undefined;
  let running: Running | undefined;
  let last: Closed | undefined;
  let runs = 0;
  /**
   * The Matches this Device ran or sat out: a Device runs a Match once. One
   * this run stopped as `link-lost` leaves it, so the Device rejoins it once
   * the channel finds the Host again.
   */
  const joined = new Set<string>();
  let sound = options.sound ?? true;
  /** The page went (`close`): nothing more happens. */
  let gone = false;

  /**
   * `current` rides out a reconnect: from the first moment it is kept until
   * the `hello` or the close. One grace timer runs as long, however often the
   * channel goes `syncing` and back meanwhile.
   */
  let rejoining = false;
  let stopGrace: (() => void) | undefined;
  let graceExpired = false;
  const endRejoin = (): void => {
    rejoining = false;
    stopGrace?.();
    stopGrace = undefined;
    graceExpired = false;
  };

  /** `running.paused` as it is now: riding out a reconnect outranks the runtime's pause, which cannot reach this Peer meanwhile. */
  const showPause = (): void => {
    if (!current || !running) return;
    const paused = rejoining ? RECONNECTING : current.pause;
    if (running.paused === paused) return;
    running = { ...running, paused };
    notify();
  };

  /** Keeps the running Match through a reconnect: shows it as reconnecting and starts this reconnect's grace. */
  const keep = (): void => {
    rejoining = true;
    stopGrace ??= env.after(REJOIN_GRACE_MS, () => {
      graceExpired = true;
      follow();
    });
    showPause();
  };

  /** Lost with the channel, not closed: when the channel finds the Host again, this Device rejoins it. */
  const stopLinkLost = (run: Current): void => {
    const host = hostNow();
    run.hostRestarted = named === undefined && host !== undefined && host === run.host;
    joined.delete(run.match.matchId);
    run.handle.stop('link-lost');
  };

  /**
   * The running Match against the channel and the Host's word, then a begin
   * if one is due. A running Match goes on while the channel is `ready` and
   * the Host names it; through `reconnecting` and `syncing` it is kept until
   * the grace runs out, and when `ready` comes back it says `hello` if the
   * Host still names it, else it was lost with the connection. `searching`
   * and `ended` have no Host to come back to. Once `ready` the whole time, a Match the
   * Host no longer names is one it closed.
   */
  const follow = (): void => {
    if (gone) return;
    const run = current;
    if (run) {
      const { status } = channel;
      if (status === 'searching' || status === 'ended') stopLinkLost(run);
      else if (status !== 'ready') {
        if (graceExpired) stopLinkLost(run);
        else keep();
      } else if (named?.matchId === run.match.matchId) {
        if (rejoining) {
          endRejoin();
          run.handle.hello();
          // The Host answers with its pause, if any; meanwhile the runtime's last word on it.
          showPause();
        }
      } else if (rejoining) stopLinkLost(run);
      else run.handle.stop('aborted');
    }
    // Only once the channel is ready, so the Match runs on the Host's clock (a reloaded Peer hears the Match named while syncing).
    const match = named;
    if (!current && match && channel.status === 'ready' && !joined.has(match.matchId) && match.devices.some((d) => d.deviceId === self)) begin(match);
  };

  /** What a runtime reported: the caller's first, then this run's state, then `onChange`. A stale Match's event changes nothing. */
  const hear = (e: MatchEvent, match: MatchInfo, run: Current | undefined): void => {
    if (gone) return;
    options.onEvent?.(e, match);
    if (!run || run !== current || !running) return;
    switch (e.t) {
      case 'ended':
        run.result = e.result;
        return;
      case 'paused':
      case 'resumed':
        run.pause = e.t === 'paused' ? e.reason : undefined;
        return showPause();
      case 'view-closed':
        running = { ...running, viewClosed: { reason: e.reason, detail: e.detail } };
        return notify();
      case 'closed':
        endRejoin();
        current = undefined;
        running = undefined;
        last = { match, run: ++runs, reason: e.reason, detail: e.detail, hostRestarted: e.reason === 'link-lost' && run.hostRestarted, result: run.result };
        return notify();
    }
  };

  const begin = (match: MatchInfo): void => {
    joined.add(match.matchId);
    const link = options.link(match);
    if (!link) return;
    let run: Current | undefined;
    const handle = runMatchWith(
      {
        link,
        match,
        self: { deviceId: self, pxPerMm: options.self.pxPerMm, mount: options.self.mount },
        now: () => channel.clock.now(),
        // A Peer's frames are for the Host alone; the Host's go where and how its runtime says.
        send: (frame, to, delivery) => {
          if (authority) return channel.send(MATCH_CHANNEL, frame, to, delivery);
          const host = hostNow();
          if (host !== undefined) channel.send(MATCH_CHANNEL, frame, host);
        },
        onEvent: (e) => hear(e, match, run),
        authority,
        sound,
      },
      env,
    );
    run = { match, handle, host: hostNow(), away: authority ? awayPolicy(channel, match, handle) : undefined, pause: undefined, result: undefined, hostRestarted: false };
    current = run;
    running = { match, paused: undefined, viewClosed: undefined };
    notify();
    // A Match Device asleep as it begins is away from the start.
    if (current === run) run.away?.check();
  };

  /** Down frames originate on the Host only; the runtime checks what it takes. */
  const take = (data: unknown, from: DeviceId): void => {
    const run = current;
    if (gone || !run || (!authority && from !== hostNow())) return;
    if (!authority && isStateFrame(data)) options.onState?.(run.match.matchId, data.at);
    run.handle.deliver(data as NetFrame, from);
  };

  const offs = [
    channel.onChange(() => {
      current?.away?.check();
      follow();
    }),
    channel.onDeviceLost((id) => current?.away?.lost(id)),
    channel.onMessage(MATCH_CHANNEL, take),
  ];

  return {
    name(match) {
      named = match;
      follow();
    },
    get running() {
      return running;
    },
    get last() {
      return last;
    },
    onChange(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    end() {
      if (authority) current?.handle.stop('aborted');
    },
    setSound(on) {
      sound = on;
      current?.handle.setSound(on);
    },
    close() {
      if (gone) return;
      offs.forEach((off) => off());
      current?.handle.stop('link-lost');
      endRejoin();
      gone = true;
    },
    handle: () => current?.handle,
  };
}

/**
 * The Host's pause policy for a running Match: a Match Device that is lost,
 * or whose page is asleep (the Host's own included), pauses it, naming that
 * Device. It resumes only once every such Device is present, awake *and* has
 * synced its clock. A phone that comes back as a new page starts its part of
 * the Match once its channel is ready, and that is before it reports synced,
 * so it gets the retained state and plays from the first tick after the
 * resume.
 */
function awayPolicy(channel: HostChannel, match: MatchInfo, handle: MatchHandle): AwayPolicy {
  const inMatch = new Set(match.devices.map((d) => d.deviceId));
  /** Match Devices away, in the order they went. */
  const away = new Set<DeviceId>();
  /** The Device the Match waits for, as last passed to `setPaused`. */
  let waitingFor: DeviceId | undefined;
  const check = (): void => {
    for (const e of channel.roster()) {
      const id = e.info.deviceId;
      if (!inMatch.has(id)) continue;
      if (e.link === 'asleep') away.add(id);
      else if (e.present && e.sync.synced) away.delete(id);
    }
    const [next] = away;
    if (next === waitingFor) return;
    waitingFor = next;
    handle.setPaused(next === undefined ? null : { kind: 'device-lost', deviceId: next });
  };
  return {
    lost(id) {
      if (!inMatch.has(id)) return;
      away.add(id);
      check();
    },
    check,
  };
}

/** A `state` frame as it comes off the channel, before the runtime checks the rest of it. */
function isStateFrame(data: unknown): data is { t: 'state'; at: number } {
  if (!data || typeof data !== 'object') return false;
  const r = data as Record<string, unknown>;
  return r['t'] === 'state' && typeof r['at'] === 'number';
}
