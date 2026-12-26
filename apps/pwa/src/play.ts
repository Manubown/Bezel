import type { Session } from '@mgc/core';
import { inProcessLink, type Game, type Manifest, type MatchEvent, type MatchInfo, type MatchResult, type Player } from '@mgc/sdk';
import { openMatchRun, type Closed, type MatchRun, type Running } from '@mgc/sdk/platform';
import { LOG_LINES, logLineOf, type LogLine } from './gamelog';
import type { Lobby } from './lobby';
import { describePause } from './pause';
import { HOST_RESTARTED, describeClose, type Close, type Notice } from './result';
import type { SoundSetting } from './sound';

/** What stands over the running Match on this Device, in the words players read. */
export interface RunNotice extends Notice {
  readonly kind: 'reconnecting' | 'paused' | 'view-stopped';
}

/** The last Match that ran on this Device: how it closed, its Players. `run` counts this Device's closed Matches from 1, so two are never the same value. */
export interface LastMatch extends Close {
  readonly run: number;
  readonly players: readonly Player[];
  /** Set when the Game ended it. */
  readonly result?: MatchResult;
}

/** The running (else the last) Match's faults, logs and close, oldest first, the newest `LOG_LINES`. `version` moves exactly when `lines` change. */
export interface GameLog {
  readonly lines: readonly LogLine[];
  readonly faults: number;
  readonly version: number;
}

/** This Device's part in Matches, as the HUD reads it. */
export interface Play {
  /** A Match runs on this Device now: the screen is the Game's. */
  readonly running: boolean;
  /** undefined unless `running`. One at a time, by precedence: reconnecting, paused, view-stopped. */
  readonly notice: RunNotice | undefined;
  readonly last: LastMatch | undefined;
  readonly log: GameLog;
  /** After any of the above changed; a change of the log alone is passed through `defer` and coalesced (a Game may log on every frame). */
  onChange(handler: () => void): () => void;
  /** Host: ends the running Match on every Device. A no-op on a Peer or with none running. */
  end(): void;
}

export interface PlayOptions {
  session: Session;
  lobby: Pick<Lobby, 'match' | 'game' | 'onChange' | 'close'>;
  games: readonly Game[];
  /** `mount`: the layer a running view fills; Play shows it while a Match runs and hides it otherwise. */
  self: { pxPerMm: number; mount: HTMLElement };
  sound: Pick<SoundSetting, 'on' | 'onChange'>;
  /** Runs `fn` later, for coalescing log-only notifications; default: at once. */
  defer?(fn: () => void): void;
  /** Every runtime event of a Match this Device runs, before Play acts on it, with the Manifest of its Game. */
  onEvent?(e: MatchEvent, match: MatchInfo, game: Manifest): void;
  /** Peer: a `state` frame from the Host arrived (the session log's delivery statistics). */
  onState?(matchId: string, at: number): void;
}

/** Over a Peer's running Match while it rides out a reconnect; the Host's own pause notice cannot reach it meanwhile. */
const RECONNECTING: RunNotice = { kind: 'reconnecting', headline: 'Lost the table. Reconnecting…', detail: 'the game goes on when the connection is back' };

/**
 * This Device's part in lobby → Match → lobby. The Host's Start freezes a
 * Match in the lobby; every Device in it runs its part through the SDK's Match
 * run (begin, rejoin, the Host's pause), the Host's own Tile as an ordinary
 * view, with the Game the lobby names; when the Match closes, every Device is
 * back in the lobby. A Device that joins meanwhile waits there. What the run
 * reports reaches the HUD in the words players read.
 */
export function openPlay(o: PlayOptions): Play {
  const self = o.session.self.deviceId;
  const { mount } = o.self;
  const handlers = new Set<() => void>();
  /** The Manifest of each Match's Game, for its events: the lobby names the Game only while its Match is frozen. */
  const manifests = new WeakMap<MatchInfo, Manifest>();

  let running = false;
  let notice: RunNotice | undefined;
  let last: LastMatch | undefined;
  /** The run's close `last` tells of. */
  let closed: Closed | undefined;
  let log: GameLog = { lines: [], faults: 0, version: 0 };
  /** The log changed since the handlers last ran. */
  let logDirty = false;
  /** A log-only notification is on its way through `defer`. */
  let deferred = false;

  const notify = (): void => {
    logDirty = false;
    for (const h of handlers) h();
  };
  /** At most one notification per `defer` for the log alone, and none once another change told the handlers first. */
  const flush = (): void => {
    deferred = false;
    if (logDirty) notify();
  };
  const logChanged = (): void => {
    if (deferred) return;
    deferred = true;
    if (o.defer) o.defer(flush);
    else flush();
  };
  const addLine = (line: LogLine): void => {
    const full = log.lines.length >= LOG_LINES;
    const dropped = full ? log.lines[0] : undefined;
    const lines = log.lines.slice(full ? 1 : 0);
    lines.push(line);
    log = { lines, faults: log.faults + (line.kind === 'fault' ? 1 : 0) - (dropped?.kind === 'fault' ? 1 : 0), version: log.version + 1 };
    logDirty = true;
  };

  /** What stands over `r` now. The Device a pause waits for is worded by its roster link: asleep reads otherwise than lost. */
  const noticeOf = (r: Running | undefined): RunNotice | undefined => {
    if (!r) return undefined;
    const { match, paused, viewClosed } = r;
    if (paused) {
      if (paused.kind === 'reconnecting') return RECONNECTING;
      const waitingFor = paused.kind === 'device-lost' ? paused.deviceId : undefined;
      const link = waitingFor === undefined ? undefined : o.session.roster().find((e) => e.info.deviceId === waitingFor)?.link;
      return { kind: 'paused', ...describePause(match, paused, self, link) };
    }
    if (viewClosed) return { kind: 'view-stopped', headline: 'The game stopped on this phone', detail: `${describeClose(viewClosed, false).headline} · the game goes on for the others` };
    return undefined;
  };

  const run: MatchRun = openMatchRun(o.session, {
    self: o.self,
    link: (match) => {
      const game = o.games.find((g) => g.manifest.id === o.lobby.game);
      if (!game) {
        console.error(`This phone has no Game ${o.lobby.game ?? '(none named)'}: it sits Match ${match.matchId} out`);
        return undefined;
      }
      manifests.set(match, game.manifest);
      // A new Match, a new log; the begin that follows tells the handlers.
      if (log.lines.length > 0) {
        log = { lines: [], faults: 0, version: log.version + 1 };
        logDirty = true;
      }
      return inProcessLink(() => Promise.resolve({ default: game }));
    },
    sound: o.sound.on,
    onEvent: (e, match) => {
      o.onEvent?.(e, match, manifests.get(match)!);
      const line = logLineOf(e);
      if (!line) return;
      addLine(line);
      // The run reports a close of the running Match, or of its view here, at once: the line goes with that change.
      if ((e.t === 'closed' || e.t === 'view-closed') && run.running?.match === match) return;
      logChanged();
    },
    ...(o.onState && { onState: o.onState }),
  });

  mount.hidden = true;
  run.onChange(() => {
    const r = run.running;
    const c = run.last;
    const next = sameNotice(notice, noticeOf(r));
    const changed = (r !== undefined) !== running || next !== notice || c !== closed || logDirty;
    running = r !== undefined;
    notice = next;
    mount.hidden = !running;
    if (c && c !== closed) {
      closed = c;
      // `said`: the platform's sentence for players when the Host the Match began under came back without it.
      last = { reason: c.reason, detail: c.detail, ...(c.hostRestarted && { said: HOST_RESTARTED }), players: c.match.players, ...(c.result && { result: c.result }), run: c.run };
      o.lobby.close(); // the Host's reopens the lobby on every Device; on a Peer, a no-op
    }
    if (changed) notify();
  });
  // A switch on the sheet or the strip reaches the running Match's view at once (`ctx.sound`).
  o.sound.onChange((on) => run.setSound(on));
  o.session.onChange(() => {
    // The Device a pause waits for may turn from lost to asleep or back: its words follow the roster.
    if (notice?.kind !== 'paused') return;
    const next = sameNotice(notice, noticeOf(run.running));
    if (next === notice) return;
    notice = next;
    notify();
  });
  o.lobby.onChange(() => run.name(o.lobby.match));
  run.name(o.lobby.match);

  return {
    get running() {
      return running;
    },
    get notice() {
      return notice;
    },
    get last() {
      return last;
    },
    get log() {
      return log;
    },
    onChange(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    end() {
      run.end();
    },
  };
}

/** `next`, or `prev` when it reads the same: a notice changes only when its words do. */
function sameNotice(prev: RunNotice | undefined, next: RunNotice | undefined): RunNotice | undefined {
  return prev && next && prev.kind === next.kind && prev.headline === next.headline && prev.detail === next.detail && prev.player === next.player ? prev : next;
}
