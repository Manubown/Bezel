import { joinRoom, selfId, type JsonValue, type MessageAction, type NostrRoomConfig, type Room } from 'trystero';
import { LatestLanes } from './latest-lane';
import { linkFacts } from './link-facts';
import { withholdingOwn } from './own-addresses';
import { Listeners, type Delivery, type LinkFacts, type PathPlan, type PeerId, type Transport } from './transport';

/** Wire envelope: `{ c: channel, d: payload }`. Payloads must be JSON. */
type Envelope = { c: string; d: JsonValue };

function isEnvelope(v: unknown): v is Envelope {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && 'c' in v && typeof v.c === 'string' && 'd' in v;
}

/**
 * The word on the reliable lane that the sender's lane on the connection exists. Not an envelope (it has no `c`): no
 * channel's messages can be taken for it, it never reaches a handler, and a side without lanes ignores it.
 */
const LANE_NOTICE = { lane: 'latest' } as const;

export interface TrysteroOptions {
  appId: string;
  roomId: string;
  /** Optional shared secret; peers without it cannot join. */
  password?: string;
  /** Extra `RTCPeerConnection` configuration (transport policy, ...). `iceServers` here replaces Trystero's default STUN servers and `turnConfig`. */
  rtcConfig?: RTCConfiguration;
  /** TURN servers appended to the ICE servers, for networks where a direct path fails. With any, `can.relay`: a plan may ask for the Relay only. */
  turnConfig?: RTCIceServer[];
  /**
   * `can.withholdOwn`: a plan may ask this side to keep its own addresses out of signaling (own-addresses.ts). Its
   * connections then hold their own addresses back until they get their peer, whatever the plan. For the Host only:
   * a connection whose two ends both withhold has no local path left.
   */
  withholdOwn?: boolean;
  /**
   * Carry `'latest'` messages on a second data channel per connection that neither orders nor retransmits, where
   * both ends have it (latest-lane.ts). Off by default, and then they ride the reliable channel like every other
   * message: nobody has verified yet that iOS Safari honours such a channel.
   */
  latestLane?: boolean;
}

/** A constructor for Trystero's `rtcPolyfill` that records every connection it makes in `made`, dropping closed ones as it goes. */
function recording(Base: typeof RTCPeerConnection, made: Set<RTCPeerConnection>): typeof RTCPeerConnection {
  return class extends Base {
    constructor(config?: RTCConfiguration) {
      super(config);
      for (const pc of made) if (pc.connectionState === 'closed') made.delete(pc);
      made.add(this);
    }
  };
}

/**
 * A `Transport` over Trystero: WebRTC connections, found through its signaling relays. All channels are
 * multiplexed over one Trystero action so every peer has the action registered before any message can arrive.
 *
 * Mechanism only. A plan takes effect where WebRTC decides: `relayOnly` at the next join of the room
 * (`iceTransportPolicy: 'relay'`, given `turnConfig`), `withholdOwn` when a connection gets its peer. `renew`
 * leaves the room and joins it again; `facts` reads a connection's `getStats`. With `latestLane`, a `'latest'`
 * message to a peer takes that connection's lane when it can.
 */
export class TrysteroTransport implements Transport {
  readonly selfId: PeerId = selfId;
  readonly can: Transport['can'];
  private readonly listeners = new Listeners();
  private readonly linkChange = new Set<(id: PeerId) => void>();
  private readonly config: NostrRoomConfig;
  private readonly roomId: string;
  /** The connections Trystero made for this transport that may still be open, including ones `getPeers()` does not list yet. */
  private readonly made = new Set<RTCPeerConnection>();
  /** Each peer's connection since the last `renew`, up or left: what `facts` describes. */
  private readonly links = new Map<PeerId, RTCPeerConnection>();
  /** The last facts read for each connection in `links`, for one that left and can no longer say what carried it. */
  private readonly last = new Map<PeerId, LinkFacts>();
  /** The connections whose state changes are listened to: Trystero hands a live one to the next room, and it is listened to once. */
  private readonly watched = new WeakSet<RTCPeerConnection>();
  private plan: PathPlan = { relayOnly: false, withholdOwn: false };
  /** Whether the room in use was joined with the Relay only. */
  private relayOnly = false;
  /** Each connection's lane for `'latest'` messages, with `latestLane`. */
  private readonly lanes: LatestLanes | undefined;
  private room!: Room;
  private action!: MessageAction<JsonValue>;
  private closed = false;

  constructor(opts: TrysteroOptions) {
    this.config = { appId: opts.appId };
    if (opts.password !== undefined) this.config.password = opts.password;
    if (opts.rtcConfig !== undefined) this.config.rtcConfig = opts.rtcConfig;
    if (opts.turnConfig !== undefined) this.config.turnConfig = opts.turnConfig;
    this.can = { renew: true, relay: (opts.turnConfig?.length ?? 0) > 0, withholdOwn: opts.withholdOwn === true };
    // Without WebRTC (Node) no connection is ever made: Trystero's own default stays.
    if (typeof RTCPeerConnection !== 'undefined') {
      const Connection = recording(RTCPeerConnection, this.made);
      this.config.rtcPolyfill = this.can.withholdOwn ? withholdingOwn(Connection, () => this.plan.withholdOwn) : Connection;
    }
    this.roomId = opts.roomId;
    this.lanes = opts.latestLane
      ? new LatestLanes(
          (id) => void this.action.send(LANE_NOTICE, { target: id }).catch(() => {}),
          (msg, from) => {
            if (isEnvelope(msg)) this.listeners.dispatch(msg.c, msg.d, from);
          },
        )
      : undefined;
    this.join();
  }

  send(channel: string, data: unknown, to?: PeerId, delivery?: Delivery): void {
    const env: Envelope = { c: channel, d: data as JsonValue };
    // The peers a `'latest'` message cannot take a lane to; undefined: every one it is for.
    const rest = delivery === 'latest' && this.lanes ? this.lanes.send(env, to === undefined ? this.peers() : [to]) : undefined;
    if (rest?.length === 0) return;
    const target = rest ?? to;
    // A channel that dies mid-send rejects; that peer's leave reaches the Session on its own.
    (target === undefined ? this.action.send(env) : this.action.send(env, { target })).catch(() => {});
  }
  onMessage(channel: string, handler: (data: unknown, from: PeerId) => void): () => void {
    return this.listeners.onMessage(channel, handler);
  }
  onPeerJoin(handler: (id: PeerId) => void): () => void {
    return this.listeners.add(this.listeners.join, handler);
  }
  onPeerLeave(handler: (id: PeerId) => void): () => void {
    return this.listeners.add(this.listeners.leave, handler);
  }
  peers(): PeerId[] {
    return Object.keys(this.room.getPeers());
  }
  use(plan: PathPlan): void {
    this.plan = plan;
  }
  /**
   * Trystero keeps a left room's connections for about two minutes and hands every one it does not
   * see as closed or failed to a rejoin of the same app, even one whose data path died; closing them
   * first makes the rejoin negotiate new ones. The old room is muted first, so its late events cannot
   * reach the listeners. The new room finds its peers over the network, so the leaves reported here
   * always come before their joins.
   *
   * Connections that left before this renew are forgotten; the ones it drops can still be described until the next.
   */
  renew(): void {
    if (this.closed) return;
    const peers = Object.keys(this.room.getPeers());
    for (const id of this.links.keys()) {
      if (peers.includes(id)) continue;
      this.links.delete(id);
      this.last.delete(id);
    }
    this.rejoin();
    for (const id of peers) this.listeners.leave.forEach((h) => h(id));
  }
  async facts(id: PeerId): Promise<LinkFacts | undefined> {
    const live = this.room.getPeers()[id];
    const pc = live ?? this.links.get(id);
    const last = this.last.get(id);
    if (!pc) return last;
    const facts = await linkFacts(pc);
    // A connection that left may no longer say what carried it: its last known path, with its states now.
    if (!live && facts.path === 'unknown' && last) return { ...last, detail: { ...last.detail, ...facts.detail } };
    if (this.links.get(id) === pc) this.last.set(id, facts);
    return facts;
  }
  onLinkChange(handler: (id: PeerId) => void): () => void {
    return this.listeners.add(this.linkChange, handler);
  }
  close(): void {
    this.closed = true;
    this.lanes?.close();
    void this.room.leave();
  }

  /**
   * Leaves the room and joins it again under the plan in use. A change of `relayOnly` also closes every
   * other connection this transport made (still in Trystero's handshake, or dropped by the room but kept
   * for the app): Trystero would hand a live one to the new room in place of a new one made with the
   * new configuration.
   */
  private rejoin(): void {
    const old = this.room;
    old.onPeerJoin = null;
    old.onPeerLeave = null;
    this.action.onMessage = null;
    for (const pc of Object.values(old.getPeers())) pc.close();
    this.lanes?.forget();
    if ((this.plan.relayOnly && this.can.relay) !== this.relayOnly) {
      for (const pc of this.made) pc.close();
      this.made.clear();
    }
    void old.leave();
    this.join();
  }
  private join(): void {
    this.relayOnly = this.plan.relayOnly && this.can.relay;
    const config = this.relayOnly ? { ...this.config, rtcConfig: { ...this.config.rtcConfig, iceTransportPolicy: 'relay' as const } } : this.config;
    const room = joinRoom(config, this.roomId);
    this.room = room;
    this.action = room.makeAction<JsonValue>('mgc');
    this.action.onMessage = (msg, { peerId }) => {
      if (isEnvelope(msg)) this.listeners.dispatch(msg.c, msg.d, peerId);
      else if (typeof msg === 'object' && msg !== null && !Array.isArray(msg) && msg['lane'] === LANE_NOTICE.lane) this.lanes?.hear(peerId);
    };
    room.onPeerJoin = (id) => {
      const pc = room.getPeers()[id];
      this.watch(id, pc);
      // After the join, never before: the connection is up, so a lane made on it starts no negotiation.
      if (pc) this.lanes?.join(id, pc);
      this.listeners.join.forEach((h) => h(id));
    };
    room.onPeerLeave = (id) => {
      this.lanes?.leave(id);
      this.listeners.leave.forEach((h) => h(id));
    };
  }
  /**
   * Keeps `pc` as `id`'s connection; while it is, a change of its connection or ICE state is a link change. The
   * connections of peers that left and are closed or failed by now are forgotten here, so a transport that never
   * renews (the Host's) keeps only the ones that can still be described.
   */
  private watch(id: PeerId, pc: RTCPeerConnection | undefined): void {
    if (!pc || this.links.get(id) === pc) return;
    const peers = this.room.getPeers();
    for (const [other, old] of this.links) {
      if (other in peers || (old.connectionState !== 'closed' && old.connectionState !== 'failed')) continue;
      this.links.delete(other);
      this.last.delete(other);
    }
    this.links.set(id, pc);
    this.last.delete(id);
    if (this.watched.has(pc)) return;
    this.watched.add(pc);
    const changed = (): void => {
      if (!this.closed && this.links.get(id) === pc) this.linkChange.forEach((h) => h(id));
    };
    pc.addEventListener('connectionstatechange', changed);
    pc.addEventListener('iceconnectionstatechange', changed);
  }
}
