import type { ClockSample, LocalNow } from './clock';
import { OwnAddressWithholding } from './own-addresses';
import { RELAY_STABLE_MS, RelayEscalation } from './relay-escalation';
import type { DeviceId, RosterEntry, SessionOptions, SessionStatus } from './session';
import type { LinkFacts, NetworkKind, PathPlan, PeerId, Transport } from './transport';

/** Silence (ms, local clock) after which a link is `weak`: two missed 1 Hz clock heartbeats. */
export const WEAK_MS = 2500;
/**
 * Silence (ms) after which a link is `lost`: the Host drops that Peer; a Peer drops its Host and renews its transport.
 * Sleep is not silence: an asleep Device is judged by `ASLEEP_LOST_MS` instead, and a Session whose own page sleeps
 * judges nobody.
 */
export const LOST_MS = 5000;
/** A Peer greeted by a Host and not `ready` this long after (ms) drops it and renews its transport. */
export const SYNC_TIMEOUT_MS = 4000;
/** An asleep Device that has not returned after this long (ms) is `lost`. */
export const ASLEEP_LOST_MS = 120000;
/** How often a Session checks those, and with them the Relay probe and the end of the Host's advice. */
export const CHECK_MS = 500;
/**
 * A Peer whose connection to the Host died this many times in a row without ever lasting goes through the build's
 * TURN relay only from then on (connectivity-2 D2): about 13 s of "Connecting…" (or "Lost the table. Reconnecting…") at one attempt per
 * `SYNC_TIMEOUT_MS`, long enough for a direct path that works one time in five to get its chances.
 */
const RELAY_AFTER = 3;
/**
 * A Host that saw one connection end without lasting stops signaling its own addresses to the connections that follow
 * (`PathPlan.withholdOwn`). An iPhone that is the Personal Hotspot signals its cellular address, and a
 * Peer's checks toward that address are what the dying attempts of live runs 5 and 6 have in common
 * (`.scratch/live-test-1/findings.md` §1g). One failure, so the Peer's second and third attempts run without that
 * address before `RELAY_AFTER` takes it to the relay.
 */
const WITHHOLD_AFTER = 1;
/** Connections of one phone in a row that ended without lasting, after which the Host shows its advice (spec D7). */
export const DROPS_FOR_ADVICE = 3;
/**
 * How long (ms) a Device may stay away after its last connection ended and still count as trying: longer than a Peer
 * that keeps trying is away, a few seconds between attempts or up to the 20 s Relay probe (`RELAY_PROBE_MS`). Away
 * longer, it gave up: its count is forgotten and the Host's advice goes.
 */
export const STAYED_AWAY_MS = 30000;
/** A connection still there this long after its join gets a `settled` description: a dying one is given up within 4–5 s, so only living ones have it. */
const SETTLED_MS = 6000;

/** The Device the Host's advice names. */
export interface Dropping {
  readonly deviceId: DeviceId;
  /** Its connections in a row that ended without lasting. */
  readonly drops: number;
  /**
   * When the advice goes unless the roster changes first: while the Device is in the Session again, when that
   * connection will have lasted; while it is away, when it will have stayed away `STAYED_AWAY_MS`.
   */
  readonly until: number;
}

/** How this Session's connections are doing, for the words a phone shows. The same frozen value until it changes; every change fires `onChange`. */
export interface Health {
  /** `localNow` ms since when this Session has not been `ready`: when it was made, then each time it stopped being `ready`. */
  readonly since: number;
  /** It was `ready` at least once. */
  readonly wasIn: boolean;
  /** Host only: the Device whose connections keep ending without lasting, else undefined. It ends on the Session's own check when its time (`until`) comes, with an `onChange`. */
  readonly dropping: Dropping | undefined;
}

/**
 * Everything recovery does and sees, for the session log. `peer` is an opaque label. `path` is a connection's
 * `LinkFacts`: at its join, `SETTLED_MS` after a join that is still up, at each change the transport reports, when a
 * roster link turns weak or lost (every connection then), and at its leave; `host` says whether it is this Peer's
 * Host's connection, as far as the Peer knows then (a first join comes before the Host's greeting), and is false on
 * the Host.
 */
export type SessionEvent =
  | { readonly kind: 'peer-join' | 'peer-leave'; readonly peer: PeerId; readonly peers: number; readonly afterMs?: number }
  | { readonly kind: 'path'; readonly peer: PeerId; readonly host: boolean; readonly at: 'join' | 'change' | 'settled' | 'weak' | 'lost' | 'leave'; readonly facts: LinkFacts }
  | { readonly kind: 'link'; readonly deviceId: DeviceId; readonly link: RosterEntry['link'] }
  | { readonly kind: 'clock'; readonly q?: number; readonly rtt: number; readonly offset: number }
  | { readonly kind: 'renew'; readonly cause: 'silent' | 'sync-timeout' | 'woke' | 'probe'; readonly failures: number }
  | { readonly kind: 'relay'; readonly relayOnly: boolean; readonly failures: number }
  | { readonly kind: 'withhold'; readonly failures: number }
  | { readonly kind: 'ended'; readonly why: 'cannot-renew' };

type PathAt = Extract<SessionEvent, { kind: 'path' }>['at'];

/**
 * The Host's count, per Device, of connections in a row that ended within `RELAY_STABLE_MS` of coming in: the
 * measure the own-address fail-safe and the Relay escalation take of a connection that did not work. Theirs cannot
 * serve: the fail-safe counts every connection together, by the transport's ids, and stops at the first; the
 * escalation is a Peer's, of its Host link. A Device that stays away `STAYED_AWAY_MS` is forgotten. Fed the Devices
 * in the Session at each change of the Host's roster; pure and timer-free, every call takes the time (ms, any
 * monotonic clock).
 */
export class Dropouts {
  /** When each Device in the Session came in. */
  private readonly since = new Map<DeviceId, number>();
  /** When each Device with a count, away now, last lost its connection. */
  private readonly left = new Map<DeviceId, number>();
  private readonly streak = new Map<DeviceId, number>();

  /** The Devices in the Session at `now`: one missing since the last call lost its connection, one new to it came in. */
  see(present: Iterable<DeviceId>, now: number): void {
    this.forget(now);
    const here = new Set(present);
    for (const [id, at] of this.since) {
      if (here.has(id)) continue;
      this.since.delete(id);
      this.left.set(id, now);
      this.streak.set(id, now - at >= RELAY_STABLE_MS ? 0 : (this.streak.get(id) ?? 0) + 1);
    }
    for (const id of here) {
      if (this.since.has(id)) continue;
      this.since.set(id, now);
      this.left.delete(id);
    }
  }

  /**
   * A Device whose connection ended `DROPS_FOR_ADVICE` times in a row without lasting, unless the one it has now has
   * lasted, or it has stayed away `STAYED_AWAY_MS`.
   */
  dropping(now: number): Dropping | undefined {
    this.forget(now);
    for (const [deviceId, drops] of this.streak) {
      if (drops < DROPS_FOR_ADVICE) continue;
      const at = this.since.get(deviceId);
      if (at !== undefined && now - at >= RELAY_STABLE_MS) continue;
      return { deviceId, drops, until: at === undefined ? this.left.get(deviceId)! + STAYED_AWAY_MS : at + RELAY_STABLE_MS };
    }
    return undefined;
  }

  /** The counts of the Devices that have stayed away `STAYED_AWAY_MS` since their connection last ended. */
  private forget(now: number): void {
    for (const [id, at] of this.left) {
      if (now - at < STAYED_AWAY_MS) continue;
      this.left.delete(id);
      this.streak.delete(id);
    }
  }
}

/** Where a Device stands when its recovery decides: everything a rung may read. */
interface Standing {
  readonly role: 'host' | 'peer';
  /** The Device profile's family; undefined when the Session was not told. */
  readonly device: SessionOptions['device'];
  /** This Device's side of its last connection described on a direct path (on a Peer, its Host's); undefined until one is. */
  readonly network: NetworkKind | undefined;
  /** This page woke less than `SYNC_TIMEOUT_MS + CHECK_MS` ago: a connection that dies now died in its sleep. */
  readonly woke: boolean;
}

/** What a Device does about connections that do not last, from where it stands. */
interface Rungs {
  /** Renews in a row whose Host link did not last, after which connections go through the Relay only; `Infinity`: never. */
  readonly relayAfter: number;
  /** Connections in a row that ended without lasting, after which connections do not signal this Device's own addresses; `Infinity`: never. */
  readonly withholdAfter: number;
  /** A renew now says something about the path: it counts toward `relayAfter`, or restarts the count. */
  readonly judged: boolean;
}

/**
 * The ladder's rungs, in one place. Below them, every Device judges its links by their silence (`WEAK_MS`, `LOST_MS`;
 * an asleep one by `ASLEEP_LOST_MS`), and a Peer renews its transport when its Host is lost or it is not `ready`
 * `SYNC_TIMEOUT_MS` after a greeting; when its transport cannot renew, its Session ends. A rung that depends on the
 * kind of phone (`device.family`) or on the network it is on goes here and nowhere else; today's read only `role` and
 * `woke`. `relayAfter` and `withholdAfter` are read as the Session starts (a transport that cannot use the Relay, or
 * cannot withhold, never does), `judged` at each renew.
 */
function ladder({ role, woke }: Standing): Rungs {
  return {
    // Reconnecting is the Peer's job: the Host never renews, so only a Peer's renews can take it to the Relay.
    relayAfter: role === 'peer' ? RELAY_AFTER : Infinity,
    // Host only: a connection whose two ends both withhold has no local path left.
    withholdAfter: role === 'host' ? WITHHOLD_AFTER : Infinity,
    // Connections lost to this page's sleep say nothing about the path: neither working nor failed.
    judged: !woke,
  };
}

/**
 * A Session's recovery: the ladder's policies and their state, `health()`, and the feed of everything it does and
 * sees. It watches the transport's joins, leaves and link changes itself; the Session tells it what only the Session
 * knows (a Peer's Host, the roster and status, the page waking, clock samples) and asks it to renew.
 *
 * On a Peer the Relay escalation judges one connection, the Host's, from the Peer's attach to its detach: a
 * Peer-to-Peer connection that lives says nothing about the path to the Host. Each renew applies the escalation's
 * mode to the transport's plan first; in Relay mode with no Host for `RELAY_PROBE_MS` the check goes back to every
 * path and renews. On every Device the own-address fail-safe counts every connection of the transport; only the
 * Host's ever turns on.
 */
export class Recovery {
  private readonly handlers = new Set<(e: SessionEvent) => void>();
  private readonly relay: RelayEscalation;
  private readonly withhold: OwnAddressWithholding;
  /** Host only: who keeps dropping. */
  private readonly dropouts: Dropouts | undefined;
  private readonly subs: Array<() => void>;
  /** Local time each connection the transport holds joined. */
  private readonly joinedAt = new Map<PeerId, number>();
  /** The `settled` description due for each connection that joined less than `SETTLED_MS` ago. */
  private readonly settling = new Map<PeerId, ReturnType<typeof setTimeout>>();
  /** Each Device's roster link as the feed last said it. */
  private readonly links = new Map<DeviceId, RosterEntry['link']>();
  /** The connection a Peer last attached to its Host on: still the Host's after it is lost, so its leave and its join again are known as the Host's. */
  private hostPeer: PeerId | undefined;
  private network: NetworkKind | undefined;
  /** Local time this page last woke. */
  private wokeAt = -Infinity;
  /** The Session's status was `ready` when last seen. */
  private ready: boolean;
  private current: Health;
  private stopped = false;

  constructor(
    private readonly transport: Transport,
    private readonly role: 'host' | 'peer',
    private readonly localNow: LocalNow,
    private readonly device: SessionOptions['device'],
  ) {
    const { relayAfter, withholdAfter } = this.rungs(false);
    this.relay = new RelayEscalation(transport.can.relay ? relayAfter : Infinity);
    this.withhold = new OwnAddressWithholding(transport.can.withholdOwn ? withholdAfter : Infinity);
    this.dropouts = role === 'host' ? new Dropouts() : undefined;
    // A Host is `ready` from the start; a Peer once its clock is synced against one.
    this.ready = role === 'host';
    this.current = Object.freeze({ since: localNow(), wasIn: this.ready, dropping: undefined });
    this.subs = [
      transport.onPeerJoin((id) => this.joined(id)),
      transport.onPeerLeave((id) => this.left(id)),
      transport.onLinkChange((id) => this.describe(id, 'change')),
    ];
  }

  health(): Health {
    return this.current;
  }

  onEvent(handler: (e: SessionEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /** Whether a Peer that lost its Host can look again. When it cannot, the last rung: its Session ends. */
  get renewable(): boolean {
    return this.transport.can.renew;
  }

  /** A Peer attached to its Host on the connection `id`: the one link its escalation judges. */
  attached(id: PeerId): void {
    this.hostPeer = id;
    this.relay.joined(id, this.localNow());
  }

  /** A Peer let its Host go: that link ended. */
  detached(): void {
    if (this.hostPeer !== undefined) this.relay.left(this.hostPeer, this.localNow());
  }

  /** This page woke: a renew soon after is its sleep's doing, not the network's. */
  woke(): void {
    this.wokeAt = this.localNow();
  }

  /** One clock sample a Peer took against its Host. */
  clock({ q, rtt, offset }: ClockSample & { readonly q: number }): void {
    this.emit({ kind: 'clock', q, rtt, offset });
  }

  /**
   * A Peer that let its Host go, on a transport that is `renewable`, starts over. The escalation judges the Host link
   * that ended, unless this page woke within `SYNC_TIMEOUT_MS + CHECK_MS` (its connections died in its sleep: the
   * cause is `woke`), and its mode is the plan the new connections are made under.
   */
  renew(cause: 'silent' | 'sync-timeout' | 'woke'): void {
    const now = this.localNow();
    const woke = cause === 'woke' || now - this.wokeAt <= SYNC_TIMEOUT_MS + CHECK_MS;
    const was = this.relay.mode;
    const mode = this.relay.reset(now, this.rungs(woke).judged);
    this.emit({ kind: 'renew', cause: woke ? 'woke' : cause, failures: this.relay.failures });
    if (mode !== was) this.emit({ kind: 'relay', relayOnly: true, failures: this.relay.failures });
    this.restart();
  }

  /**
   * Every `CHECK_MS` while this page is awake. A Peer whose Relay has not answered for `RELAY_PROBE_MS` goes back to
   * every path and renews (only a renew leads to the Relay, so its transport can); the Host's advice ends when its
   * time comes. Returns whether `health()` changed.
   */
  tick(): boolean {
    if (this.stopped) return false;
    const now = this.localNow();
    if (this.relay.expire(now)) {
      this.emit({ kind: 'relay', relayOnly: false, failures: this.relay.failures });
      this.emit({ kind: 'renew', cause: 'probe', failures: this.relay.failures });
      this.restart();
    }
    return this.settle(this.current.since, this.current.wasIn, this.dropouts?.dropping(now));
  }

  /** The Session's status or roster changed: a `link` event for each link that did, the Host's count of who drops, `health()`. */
  observe(status: SessionStatus, entries: readonly RosterEntry[]): void {
    const now = this.localNow();
    for (const { info, link } of entries) {
      const was = this.links.get(info.deviceId);
      if (was === link) continue;
      this.links.set(info.deviceId, link);
      this.emit({ kind: 'link', deviceId: info.deviceId, link });
      // A link going quiet: what every connection's path looks like at that moment.
      if (was !== undefined && (link === 'weak' || link === 'lost')) for (const id of this.transport.peers()) this.describe(id, link);
    }
    this.dropouts?.see(
      entries.flatMap((e) => (e.present ? [e.info.deviceId] : [])),
      now,
    );
    let { since, wasIn } = this.current;
    if (status === 'ready') wasIn = true;
    else if (this.ready) since = now;
    this.ready = status === 'ready';
    this.settle(since, wasIn, this.dropouts?.dropping(now));
  }

  /** A Peer's Session ended, its transport unable to renew: the last event, then nothing. */
  end(): void {
    this.emit({ kind: 'ended', why: 'cannot-renew' });
    this.stop();
  }

  /** Nothing more is emitted. */
  stop(): void {
    this.stopped = true;
    this.subs.forEach((u) => u());
    this.settling.forEach((t) => clearTimeout(t));
    this.settling.clear();
  }

  private rungs(woke: boolean): Rungs {
    return ladder({ role: this.role, device: this.device, network: this.network, woke });
  }

  /** What connections are made under: the Relay only in the escalation's Relay mode, without own addresses once the fail-safe is on. */
  private plan(): PathPlan {
    return { relayOnly: this.relay.mode === 'relay', withholdOwn: this.withhold.active };
  }

  /** Every connection anew under the plan. The leaves it brings are this side's doing: they say nothing about the network. */
  private restart(): void {
    this.withhold.reset();
    this.transport.use(this.plan());
    this.transport.renew();
  }

  private joined(id: PeerId): void {
    const now = this.localNow();
    this.joinedAt.set(id, now);
    this.withhold.joined(id, now);
    this.emit({ kind: 'peer-join', peer: id, peers: this.transport.peers().length });
    this.describe(id, 'join');
    clearTimeout(this.settling.get(id));
    this.settling.set(
      id,
      setTimeout(() => {
        this.settling.delete(id);
        this.describe(id, 'settled');
      }, SETTLED_MS),
    );
  }

  private left(id: PeerId): void {
    const now = this.localNow();
    const since = this.joinedAt.get(id);
    this.joinedAt.delete(id);
    clearTimeout(this.settling.get(id));
    this.settling.delete(id);
    this.emit({ kind: 'peer-leave', peer: id, peers: this.transport.peers().length, ...(since !== undefined && { afterMs: now - since }) });
    this.describe(id, 'leave');
    if (!this.withhold.left(id, now)) return;
    this.transport.use(this.plan());
    this.emit({ kind: 'withhold', failures: this.withhold.failures });
  }

  /** A `path` event for the connection to `id`, once the transport has described it. */
  private describe(id: PeerId, at: PathAt): void {
    const host = id === this.hostPeer;
    void this.transport.facts(id).then((facts) => {
      if (!facts) return;
      if (facts.path === 'direct' && (host || this.role === 'host')) this.network = facts.local;
      this.emit({ kind: 'path', peer: id, host, at, facts });
    });
  }

  /** `health()` is a new value when one of its fields changed; returns whether one did. */
  private settle(since: number, wasIn: boolean, dropping: Dropping | undefined): boolean {
    const was = this.current;
    const same =
      was.dropping === dropping ||
      (was.dropping !== undefined && dropping !== undefined && was.dropping.deviceId === dropping.deviceId && was.dropping.drops === dropping.drops && was.dropping.until === dropping.until);
    if (same && was.since === since && was.wasIn === wasIn) return false;
    this.current = Object.freeze({ since, wasIn, dropping: same ? was.dropping : dropping && Object.freeze(dropping) });
    return true;
  }

  private emit(e: SessionEvent): void {
    if (!this.stopped) this.handlers.forEach((h) => h(e));
  }
}
