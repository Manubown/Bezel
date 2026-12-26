import { ClockSync, SharedClock, serveClock, performanceNow, type LocalNow } from './clock';
import type { PageLife } from './page';
import { ASLEEP_LOST_MS, CHECK_MS, LOST_MS, Recovery, SYNC_TIMEOUT_MS, WEAK_MS, type Health, type SessionEvent } from './recovery';
import type { Delivery, PeerId, Transport } from './transport';

/** Stable identity of one Device across reconnects; the caller supplies (and persists) it. */
export type DeviceId = string;

export interface DeviceInfo {
  deviceId: DeviceId;
  name: string;
  /** CSS pixels */
  width: number;
  height: number;
  dpr: number;
  /** CSS pixels per millimetre of physical screen; heuristic until calibrated. */
  pxPerMm: number;
}

export interface RosterEntry {
  readonly info: DeviceInfo;
  /** `link !== 'lost'`; the identity is kept for the Session's lifetime. */
  readonly present: boolean;
  /**
   * `weak` after `WEAK_MS` without a word on its connection, `lost` after `LOST_MS` or when the
   * connection leaves. `asleep` from the Device's own word that its page sleeps until it says it is
   * awake or comes back on a new connection: neither its silence nor its connection leaving is held
   * against it, and it is `lost` only after `ASLEEP_LOST_MS`. The Host is `ok`, or `asleep`, in the
   * Host's roster; a Peer flips the Host's entry to `weak` from its own silence timer, unless the Host
   * said it is asleep. Every other entry is the Host's word.
   */
  readonly link: 'ok' | 'weak' | 'asleep' | 'lost';
  /** Clock sync against the Host (the Host itself is the reference). `rtt`/`offset` in ms once measured. */
  readonly sync: { readonly synced: boolean; readonly rtt?: number; readonly offset?: number };
}

/**
 * A Host is always `ready`. A Peer is `searching` until a Host greets it, `syncing` until its clock
 * is synced; `reconnecting` once it lost that Host (a leave, `LOST_MS` of silence, or no `ready`
 * within `SYNC_TIMEOUT_MS`) until a Host greets it again. A Peer whose page sleeps keeps its status
 * and answers no greeting; when it wakes on the connection it kept it syncs again (`syncing` → `ready`).
 * `ended` once it would look for a Host again on a transport that cannot renew: terminal, its roster empty, nothing
 * follows but `close()`.
 */
export type SessionStatus = 'searching' | 'syncing' | 'ready' | 'reconnecting' | 'ended';

/** How a Session reads the Device it runs on. */
export interface SessionOptions {
  /** The local monotonic clock; `performance.now()` when absent. */
  localNow?: LocalNow;
  /** Absent: this page never sleeps. */
  page?: PageLife;
  /** The Device profile's family, for rungs that depend on the kind of phone (none does yet). */
  device?: { readonly family: 'iphone' | 'ipad' | 'android' | 'other' };
}

/**
 * One phone's view of a Session, the same for Host and Peer. Devices are
 * addressed by `DeviceId` only; transport peer ids leave this module only as
 * the opaque labels of `onEvent`, for the session log.
 */
export interface Session {
  readonly self: DeviceInfo;
  readonly role: 'host' | 'peer';
  readonly status: SessionStatus;
  /** Shared Session time in ms (the Host's clock). */
  readonly clock: { now(): number };
  /** Host first, then every Device seen this Session in join order. A fresh array of immutable entries. */
  roster(): readonly RosterEntry[];
  /**
   * `data` must be JSON (it crosses WebRTC). `to` omitted = every other present Device.
   * Dropped when `to` is this Device or not present, and on a Peer before `status === 'ready'`.
   * `delivery` (see `Delivery`; `'ordered'` when omitted) is how it travels from its sender: a Peer's message the
   * Host passes on to another Peer goes `'ordered'` from there.
   */
  send(channel: string, data: unknown, to?: DeviceId, delivery?: Delivery): void;
  onMessage(channel: string, handler: (data: unknown, from: DeviceId) => void): () => void;
  /** Status, roster (a `link` included), sync, or `health()` changed. */
  onChange(handler: () => void): () => void;
  /** Followed either by `onDeviceBack` for the same Device or by nothing. */
  onDeviceLost(handler: (deviceId: DeviceId) => void): () => void;
  onDeviceBack(handler: (deviceId: DeviceId) => void): () => void;
  /** How this Session's connections are doing: the same frozen value until it changes. */
  health(): Health;
  /**
   * Everything its recovery does and sees, for the session log. Called synchronously, except `path`, which follows
   * the transport's description of the connection; nothing before the Session is made, nothing buffered.
   */
  onEvent(handler: (e: SessionEvent) => void): () => void;
  close(): void;
}

/** Host → Peer: the Host's DeviceInfo. */
const HELLO = 'hello';
/** Peer → Host: the Peer's DeviceInfo. */
const INFO = 'info';
/** Peer → Host: its sync summary. */
const CLOCK_REPORT = 'clkrep';
/** Peer → Host: `true` as its page falls asleep (its last word before it), `false` as it wakes on the same connection. */
const ASLEEP = 'asleep';
/** Host → Peers: the roster. */
const ROSTER = 'roster';
/** Application messages; Peers send only to the Host, which stamps the sender and relays. */
const MSG = 'msg';
const CLOCK_REPORT_MS = 1000;

type Link = RosterEntry['link'];
type Sync = RosterEntry['sync'];
type MessageHandler = (data: unknown, from: DeviceId) => void;
/** Peer → Host; `to` omitted = everyone. */
type UpEnvelope = { c: string; d: unknown; to?: DeviceId };
/** Host → Peer; `from` is stamped by the Host from the connection the message arrived on. */
type DownEnvelope = { c: string; d: unknown; from: DeviceId };

/** The Host is the clock reference; a new connection has not reported yet. */
const HOST_SYNC: Sync = Object.freeze({ synced: true });
const UNSYNCED: Sync = Object.freeze({ synced: false });

class Emitter<A extends unknown[] = []> {
  private readonly handlers = new Set<(...args: A) => void>();
  on(h: (...args: A) => void): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }
  emit(...args: A): void {
    this.handlers.forEach((h) => h(...args));
  }
}

function readDeviceInfo(d: unknown): DeviceInfo | undefined {
  if (!d || typeof d !== 'object') return undefined;
  const { deviceId, name, width, height, dpr, pxPerMm } = d as Record<string, unknown>;
  if (typeof deviceId !== 'string' || deviceId === '' || typeof name !== 'string') return undefined;
  if (typeof width !== 'number' || typeof height !== 'number') return undefined;
  if (typeof dpr !== 'number' || typeof pxPerMm !== 'number') return undefined;
  return Object.freeze({ deviceId, name, width, height, dpr, pxPerMm });
}

function readSync(d: unknown): Sync | undefined {
  if (!d || typeof d !== 'object') return undefined;
  const { synced, rtt, offset } = d as Record<string, unknown>;
  if (typeof synced !== 'boolean') return undefined;
  if (typeof rtt !== 'number' || typeof offset !== 'number') return Object.freeze({ synced });
  return Object.freeze({ synced, rtt, offset });
}

function readLink(d: unknown): Link | undefined {
  return d === 'ok' || d === 'weak' || d === 'asleep' || d === 'lost' ? d : undefined;
}

function entry(info: DeviceInfo, link: Link, sync: Sync): RosterEntry {
  return Object.freeze({ info, present: link !== 'lost', link, sync });
}

function readRoster(d: unknown): RosterEntry[] | undefined {
  if (!Array.isArray(d)) return undefined;
  const entries: RosterEntry[] = [];
  for (const e of d as unknown[]) {
    if (!e || typeof e !== 'object') return undefined;
    const r = e as Record<string, unknown>;
    const info = readDeviceInfo(r['info']);
    const sync = readSync(r['sync']);
    const link = readLink(r['link']);
    if (!info || !sync || !link) return undefined;
    entries.push(entry(info, link, sync));
  }
  return entries;
}

function isUpEnvelope(d: unknown): d is UpEnvelope {
  if (!d || typeof d !== 'object') return false;
  const r = d as Record<string, unknown>;
  return typeof r['c'] === 'string' && (r['to'] === undefined || typeof r['to'] === 'string');
}

function isDownEnvelope(d: unknown): d is DownEnvelope {
  if (!d || typeof d !== 'object') return false;
  const r = d as Record<string, unknown>;
  return typeof r['c'] === 'string' && typeof r['from'] === 'string';
}

abstract class SessionBase {
  readonly self: DeviceInfo;
  readonly clock: SharedClock;
  abstract readonly status: SessionStatus;
  /** Replaced, never mutated: safe to hand out and to send. */
  protected entries: readonly RosterEntry[] = [];
  protected readonly changed = new Emitter();
  protected readonly lost = new Emitter<[DeviceId]>();
  protected readonly back = new Emitter<[DeviceId]>();
  protected readonly subs: Array<() => void> = [];
  /** This page is asleep: the Session judges nobody until it wakes. */
  protected asleep: boolean;
  /** When to renew, the Relay, own addresses, `health()` and the event feed. */
  protected readonly recovery: Recovery;
  private readonly handlers = new Map<string, Set<MessageHandler>>();

  constructor(
    protected readonly transport: Transport,
    self: DeviceInfo,
    role: 'host' | 'peer',
    { localNow = performanceNow, page, device }: SessionOptions,
  ) {
    this.self = Object.freeze({ ...self });
    this.clock = new SharedClock(localNow);
    this.asleep = page?.asleep ?? false;
    this.recovery = new Recovery(transport, role, localNow, device);
    const timer = setInterval(() => {
      if (this.asleep) return;
      this.check();
      if (this.recovery.tick()) this.changed.emit();
    }, CHECK_MS);
    this.subs.push(() => clearInterval(timer));
    if (page) {
      this.subs.push(
        page.onChange((asleep) => {
          this.asleep = asleep;
          if (asleep) this.fallAsleep();
          else this.wake();
        }),
      );
    }
  }

  roster(): readonly RosterEntry[] {
    return [...this.entries];
  }

  onMessage(channel: string, handler: MessageHandler): () => void {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  onChange(handler: () => void): () => void {
    return this.changed.on(handler);
  }

  onDeviceLost(handler: (deviceId: DeviceId) => void): () => void {
    return this.lost.on(handler);
  }

  onDeviceBack(handler: (deviceId: DeviceId) => void): () => void {
    return this.back.on(handler);
  }

  health(): Health {
    return this.recovery.health();
  }

  onEvent(handler: (e: SessionEvent) => void): () => void {
    return this.recovery.onEvent(handler);
  }

  protected deliver(channel: string, data: unknown, from: DeviceId): void {
    this.handlers.get(channel)?.forEach((h) => h(data, from));
  }

  /** Status or roster changed: recovery reads them first, so `health()` is current when the `onChange` handlers ask. */
  protected notify(): void {
    this.recovery.observe(this.status, this.entries);
    this.changed.emit();
  }

  /** Every `CHECK_MS` while this page is awake: how long the other side has been silent, against `WEAK_MS`/`LOST_MS`. */
  protected abstract check(): void;
  /** This page falls asleep: its last moment to speak. */
  protected abstract fallAsleep(): void;
  /** This page woke: sleep is not silence. */
  protected abstract wake(): void;
}

/** Owns the reference clock, the roster, and the PeerId ↔ DeviceId map; routes every message. */
class HostedSession extends SessionBase implements Session {
  readonly role = 'host';
  readonly status = 'ready';
  /**
   * Live connections only: a leave, a rebind, `LOST_MS` of silence or `ASLEEP_LOST_MS` asleep forgets
   * the PeerId, so its messages are dropped.
   */
  private readonly deviceOf = new Map<PeerId, DeviceId>();
  private readonly peerOf = new Map<DeviceId, PeerId>();
  /** Local time each bound Device was last heard on its connection; all of them now when this page wakes. */
  private readonly heard = new Map<DeviceId, number>();
  /** Local time each asleep Device, bound or not, fell asleep (or this page woke, if later): out of the `WEAK_MS`/`LOST_MS` ladder. */
  private readonly asleepSince = new Map<DeviceId, number>();

  constructor(transport: Transport, self: DeviceInfo, options: SessionOptions) {
    super(transport, self, 'host', options);
    this.entries = [entry(this.self, this.asleep ? 'asleep' : 'ok', HOST_SYNC)];
    this.subs.push(
      // Each clock request is a heartbeat. An unbound connection gets no answer: a Peer this Host dropped hears nothing and renews.
      serveClock(transport, this.clock.localNow, (peer) => this.hear(peer) !== undefined),
      transport.onPeerJoin((peer) => transport.send(HELLO, this.self, peer)),
      transport.onPeerLeave((peer) => {
        const id = this.deviceOf.get(peer);
        if (id !== undefined) this.unbind(peer, id);
      }),
      transport.onMessage(INFO, (data, peer) => {
        const info = readDeviceInfo(data);
        if (info) this.bind(peer, info);
      }),
      transport.onMessage(CLOCK_REPORT, (data, peer) => {
        const id = this.hear(peer);
        const sync = readSync(data);
        if (id === undefined || !sync) return;
        const was = this.entries.find((e) => e.info.deviceId === id);
        if (!was || (was.sync.synced === sync.synced && was.sync.rtt === sync.rtt && was.sync.offset === sync.offset)) return;
        this.update(id, was.link, sync);
      }),
      transport.onMessage(ASLEEP, (data, peer) => {
        const id = this.deviceOf.get(peer);
        if (id === undefined || typeof data !== 'boolean') return;
        if (data) this.peerAsleep(id);
        else this.peerAwake(id);
      }),
      transport.onMessage(MSG, (data, peer) => this.route(peer, data)),
    );
    for (const peer of transport.peers()) transport.send(HELLO, this.self, peer);
  }

  send(channel: string, data: unknown, to?: DeviceId, delivery?: Delivery): void {
    this.forward({ c: channel, d: data, from: this.self.deviceId }, to, undefined, delivery);
  }

  close(): void {
    this.recovery.stop();
    this.subs.forEach((u) => u());
    this.transport.close();
  }

  /**
   * A silent Peer is `weak`, then `lost`; an asleep one is `lost` only after `ASLEEP_LOST_MS`. The Host never
   * renews its transport: reconnecting is the Peer's job.
   */
  protected check(): void {
    const now = this.clock.localNow();
    for (const [id, since] of [...this.asleepSince]) {
      if (now - since <= ASLEEP_LOST_MS) continue;
      this.asleepSince.delete(id);
      const peer = this.peerOf.get(id);
      if (peer === undefined) this.lose(id);
      else this.unbind(peer, id);
    }
    for (const [id, peer] of [...this.peerOf]) {
      if (this.asleepSince.has(id)) continue;
      const silence = now - (this.heard.get(id) ?? now);
      if (silence > LOST_MS) this.unbind(peer, id);
      else if (silence > WEAK_MS) this.relink(id, 'weak');
    }
  }

  /** The Host's own entry says so while it still can; nobody is judged until it wakes. */
  protected fallAsleep(): void {
    this.update(this.self.deviceId, 'asleep');
  }

  /** No Peer is dropped for the Host's own sleep: every one counts as heard (or asleep) as of now. */
  protected wake(): void {
    const now = this.clock.localNow();
    for (const id of this.heard.keys()) this.heard.set(id, now);
    for (const id of this.asleepSince.keys()) this.asleepSince.set(id, now);
    this.update(this.self.deviceId, 'ok');
  }

  /**
   * A connection identified itself. A known `deviceId` rebinds: the entry keeps
   * its place, the previous connection (if still live) is forgotten and reported
   * lost unless the Device is asleep, and `onDeviceBack` fires.
   */
  private bind(peer: PeerId, info: DeviceInfo): void {
    // A connection identifies once; nobody may claim the Host's identity.
    if (this.deviceOf.has(peer) || info.deviceId === this.self.deviceId) return;
    const id = info.deviceId;
    const previous = this.peerOf.get(id);
    if (previous !== undefined) this.unbind(previous, id);
    this.asleepSince.delete(id);
    this.deviceOf.set(peer, id);
    this.peerOf.set(id, peer);
    this.heard.set(id, this.clock.localNow());
    const next = entry(info, 'ok', UNSYNCED);
    const known = this.entries.some((e) => e.info.deviceId === id);
    this.entries = known ? this.entries.map((e) => (e.info.deviceId === id ? next : e)) : [...this.entries, next];
    this.publishRoster();
    if (known) this.back.emit(id);
    this.notify();
  }

  /** Its connection is gone or given up: forgotten, so its messages are dropped. An asleep Device stays `asleep`. */
  private unbind(peer: PeerId, id: DeviceId): void {
    this.deviceOf.delete(peer);
    this.peerOf.delete(id);
    this.heard.delete(id);
    if (!this.asleepSince.has(id)) this.lose(id);
  }

  /** The one way a Device becomes `lost`, reported once. */
  private lose(id: DeviceId): void {
    this.entries = this.entries.map((e) => (e.info.deviceId === id ? entry(e.info, 'lost', e.sync) : e));
    this.publishRoster();
    this.lost.emit(id);
    this.notify();
  }

  /** Its own word: its page fell asleep. */
  private peerAsleep(id: DeviceId): void {
    if (this.asleepSince.has(id)) return;
    this.asleepSince.set(id, this.clock.localNow());
    this.update(id, 'asleep');
  }

  /** Its own word: it woke on this connection. Heard now, and unsynced until its next report, since its clock sync starts over. */
  private peerAwake(id: DeviceId): void {
    this.asleepSince.delete(id);
    this.heard.set(id, this.clock.localNow());
    this.update(id, 'ok', UNSYNCED);
  }

  /** A bound connection spoke: stamped, and `ok` again if it was `weak`. Its Device, if bound. */
  private hear(peer: PeerId): DeviceId | undefined {
    const id = this.deviceOf.get(peer);
    if (id === undefined) return undefined;
    this.heard.set(id, this.clock.localNow());
    this.relink(id, 'ok');
    return id;
  }

  /** `ok` ↔ `weak` for a bound Device; `asleep` ends only by its own word or a rebind, `lost` is `lose`'s. */
  private relink(id: DeviceId, link: 'ok' | 'weak'): void {
    if (!this.entries.some((e) => e.info.deviceId === id && e.link !== link && e.link !== 'asleep')) return;
    this.update(id, link);
  }

  /** `id`'s entry with `link`, and `sync` if given; published. */
  private update(id: DeviceId, link: Link, sync?: Sync): void {
    this.entries = this.entries.map((e) => (e.info.deviceId === id ? entry(e.info, link, sync ?? e.sync) : e));
    this.publishRoster();
    this.notify();
  }

  private route(peer: PeerId, data: unknown): void {
    const from = this.hear(peer);
    if (from === undefined || !isUpEnvelope(data)) return; // unknown or stale connection
    const { c, d, to } = data;
    if (to === undefined || to === this.self.deviceId) this.deliver(c, d, from);
    // Passed on ordered, whatever its sender's class: the Host does not know what a Peer's message is worth.
    if (to !== this.self.deviceId) this.forward({ c, d, from }, to, peer);
  }

  private forward(env: DownEnvelope, to: DeviceId | undefined, except?: PeerId, delivery?: Delivery): void {
    if (to === undefined) {
      for (const peer of this.peerOf.values()) if (peer !== except) this.transport.send(MSG, env, peer, delivery);
      return;
    }
    const peer = this.peerOf.get(to);
    if (peer !== undefined && peer !== except) this.transport.send(MSG, env, peer, delivery);
  }

  private publishRoster(): void {
    for (const peer of this.peerOf.values()) this.transport.send(ROSTER, this.entries, peer);
  }
}

/** Finds the Host, syncs its clock against it, mirrors the Host's roster; drops a silent Host and looks again. */
class JoinedSession extends SessionBase implements Session {
  readonly role = 'peer';
  status: SessionStatus = 'searching';
  private host: PeerId | undefined;
  private sync: ClockSync | undefined;
  private reportTimer: ReturnType<typeof setInterval> | undefined;
  /** Local times the Host greeted this Session (or this page woke on its connection) and was last heard. */
  private attachedAt = 0;
  private heardHost = 0;
  /** Local time the Host's roster first said it is asleep; `undefined` while it says otherwise. */
  private hostAsleepSince: number | undefined;
  /** A Host greeted this page while it slept and was not answered. */
  private greetedAsleep = false;

  constructor(transport: Transport, self: DeviceInfo, options: SessionOptions) {
    super(transport, self, 'peer', options);
    this.subs.push(
      transport.onMessage(HELLO, (data, peer) => {
        const info = readDeviceInfo(data);
        if (peer === this.host) this.hear();
        else if (info && this.asleep) this.greetedAsleep = true; // answered on waking, by a renew
        else if (info) this.attach(peer, info);
      }),
      transport.onPeerLeave((peer) => {
        if (peer === this.host) this.detach('reconnecting');
      }),
      transport.onMessage(ROSTER, (data, peer) => {
        if (peer !== this.host) return;
        this.hear();
        const next = readRoster(data);
        if (next) this.applyRoster(next);
      }),
      transport.onMessage(MSG, (data, peer) => {
        if (peer !== this.host) return;
        this.hear();
        if (isDownEnvelope(data)) this.deliver(data.c, data.d, data.from);
      }),
    );
  }

  send(channel: string, data: unknown, to?: DeviceId, delivery?: Delivery): void {
    if (this.status !== 'ready' || this.host === undefined || to === this.self.deviceId) return;
    const env: UpEnvelope = to === undefined ? { c: channel, d: data } : { c: channel, d: data, to };
    this.transport.send(MSG, env, this.host, delivery);
  }

  close(): void {
    this.detach('searching');
    this.recovery.stop();
    this.subs.splice(0).forEach((u) => u());
    this.transport.close();
  }

  /**
   * A Host silent for `LOST_MS`, or not `ready` within `SYNC_TIMEOUT_MS`: let it go and look again. A Host that said
   * it is asleep is judged by neither until `ASLEEP_LOST_MS`: its page answers no clock ping either.
   */
  protected check(): void {
    if (this.host === undefined) return;
    const now = this.clock.localNow();
    const silence = this.hostAsleep(now) ? 0 : now - this.heardHost;
    if (silence > LOST_MS) this.giveUp('silent');
    else if (this.status === 'syncing' && !this.hostAsleep(now) && now - this.attachedAt > SYNC_TIMEOUT_MS) this.giveUp('sync-timeout');
    else if (silence > WEAK_MS) this.relinkHost('weak');
  }

  /** Tells the Host while it still can, then goes quiet: no clock pings, no sync reports. */
  protected fallAsleep(): void {
    if (this.host === undefined) return;
    this.transport.send(ASLEEP, true, this.host);
    this.stopSync();
  }

  /**
   * The Host counts as heard now. On the connection it kept, it says it is awake and syncs its clock again
   * (`syncing` → `ready`), and `SYNC_TIMEOUT_MS` catches a connection that died in its sleep. Without a Host,
   * having lost it or left a greeting unanswered, it looks again at once.
   */
  protected wake(): void {
    const now = this.clock.localNow();
    const greeted = this.greetedAsleep;
    this.recovery.woke();
    this.greetedAsleep = false;
    if (this.host === undefined) {
      if (this.status === 'reconnecting' || greeted) this.giveUp('woke');
      return;
    }
    this.transport.send(ASLEEP, false, this.host);
    this.attachedAt = this.heardHost = now;
    this.status = 'syncing';
    this.startSync(this.host);
    this.notify();
  }

  private attach(host: PeerId, hostInfo: DeviceInfo): void {
    if (this.host !== undefined) return; // one Host per Session
    this.host = host;
    this.recovery.attached(host);
    this.status = 'syncing';
    this.attachedAt = this.heardHost = this.clock.localNow();
    this.entries = [entry(hostInfo, 'ok', HOST_SYNC)];
    this.transport.send(INFO, this.self, host);
    this.startSync(host);
    this.notify();
  }

  /** Clock pings to `host` from a fresh estimator, and a sync report every `CLOCK_REPORT_MS`. */
  private startSync(host: PeerId): void {
    const sync = new ClockSync(this.transport, host, this.clock);
    sync.onUpdate((state, sample) => {
      this.recovery.clock(sample);
      this.hear(); // every clock reply is a heartbeat
      if (!state.synced || this.status !== 'syncing') return;
      this.status = 'ready';
      this.notify();
    });
    sync.start();
    this.sync = sync;
    this.reportTimer = setInterval(() => {
      const { synced, rtt, offset, samples } = sync.estimator.state();
      // An empty estimator reports `rtt: Infinity`, which JSON cannot carry.
      const report: Sync = samples > 0 ? { synced, rtt, offset } : { synced };
      this.transport.send(CLOCK_REPORT, report, host);
    }, CLOCK_REPORT_MS);
  }

  private stopSync(): void {
    this.sync?.stop();
    this.sync = undefined;
    clearInterval(this.reportTimer);
    this.reportTimer = undefined;
  }

  /**
   * The Host is gone (ADR-0002): the roster with it. `reconnecting` until a Host greets again; `searching` on close;
   * `ended` when it cannot be looked for again.
   */
  private detach(status: 'searching' | 'reconnecting' | 'ended'): void {
    if (this.host === undefined) return;
    this.stopSync();
    this.host = undefined;
    this.recovery.detached();
    this.hostAsleepSince = undefined;
    this.status = status;
    this.entries = [];
    this.notify();
  }

  /** Lets the Host go and looks again on fresh connections (recovery's renew); on a transport that cannot renew, the Session ends instead. */
  private giveUp(cause: 'silent' | 'sync-timeout' | 'woke'): void {
    if (!this.recovery.renewable) return this.end();
    this.detach('reconnecting');
    this.recovery.renew(cause);
  }

  /** No Host can be looked for again: `ended`, with an empty roster, and the Session hears and says nothing more. */
  private end(): void {
    if (this.host !== undefined) this.detach('ended');
    else {
      this.status = 'ended';
      this.notify();
    }
    this.recovery.end();
    this.subs.splice(0).forEach((u) => u());
  }

  /** The Host spoke: stamped, and its entry `ok` again if it was `weak`. */
  private hear(): void {
    this.heardHost = this.clock.localNow();
    this.relinkHost('ok');
  }

  /** The Host said it is asleep, less than `ASLEEP_LOST_MS` ago: its silence is not a lost link. */
  private hostAsleep(now: number): boolean {
    return this.hostAsleepSince !== undefined && now - this.hostAsleepSince <= ASLEEP_LOST_MS;
  }

  /** The Host's entry (first) is the one this side judges, unless the Host said it is asleep; the rest are the Host's word. */
  private relinkHost(link: 'ok' | 'weak'): void {
    const [host, ...rest] = this.entries;
    if (!host || host.link === link || this.hostAsleep(this.clock.localNow())) return;
    this.entries = [entry(host.info, link, host.sync), ...rest];
    this.notify();
  }

  /** Lost/back on a Peer are the Host's presence flips, observed through the roster. */
  private applyRoster(next: RosterEntry[]): void {
    const now = this.clock.localNow();
    if (next[0]?.link === 'asleep') this.hostAsleepSince ??= now;
    else if (this.hostAsleepSince !== undefined) {
      this.hostAsleepSince = undefined;
      // The Host woke, and its pings can be answered now: a Peer still syncing (it woke first) starts over, with `SYNC_TIMEOUT_MS` from here.
      if (this.status === 'syncing' && this.host !== undefined) {
        this.attachedAt = now;
        this.stopSync();
        this.startSync(this.host);
      }
    }
    const before = new Map(this.entries.map((e) => [e.info.deviceId, e.present]));
    this.entries = next;
    for (const e of next) {
      const was = before.get(e.info.deviceId);
      if (was === true && !e.present) this.lost.emit(e.info.deviceId);
      else if (was === false && e.present) this.back.emit(e.info.deviceId);
    }
    this.notify();
  }
}

export function hostSession(transport: Transport, self: DeviceInfo, options: SessionOptions = {}): Session {
  return new HostedSession(transport, self, options);
}

export function joinSession(transport: Transport, self: DeviceInfo, options: SessionOptions = {}): Session {
  return new JoinedSession(transport, self, options);
}
