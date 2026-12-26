export type PeerId = string;

export type MessageHandler = (data: unknown, from: PeerId) => void;

/**
 * How a message may travel. `'ordered'` (the default): once, in send order per channel, or a leave.
 * `'latest'`: at most once, never partial, never twice; it may be lost, and it is unordered against every other
 * message of either class. An adapter may always deliver it as `'ordered'`: a caller must be correct when every
 * message arrives in order. A receiver's `onMessage` handler cannot tell which lane carried a message.
 */
export type Delivery = 'ordered' | 'latest';

/** A `'latest'` message larger than this, as the adapter encodes it, rides the ordered lane: nothing ever fragments on a lossy lane. */
export const LATEST_MAX_BYTES = 1024;

/**
 * What kind of network an address is on, never the address: `hotspot` (an iPhone Personal Hotspot's
 * 172.20.10.0/28), `private`, `cgnat` (carrier NAT), `public`, `mdns` (a `.local` name), `link-local`, `v6`, or
 * `hidden` when the browser gives none.
 */
export type NetworkKind = 'hotspot' | 'private' | 'cgnat' | 'public' | 'mdns' | 'link-local' | 'v6' | 'hidden';

/** What connections made from now on may use. */
export interface PathPlan {
  /** The Relay only: for a network where no direct path lasts. */
  readonly relayOnly: boolean;
  /**
   * Do not signal this Device's own addresses (ICE `typ host` candidates); the other side learns the working one
   * from this Device's connectivity checks. For a Host whose signaled address is not the one that works (an iPhone
   * that is the Personal Hotspot). Only one end of a connection may do this.
   */
  readonly withholdOwn: boolean;
}

/** What carries one connection; never an address. */
export interface LinkFacts {
  readonly path: 'direct' | 'relay' | 'unknown';
  readonly local: NetworkKind;
  readonly remote: NetworkKind;
  /** The path's own round trip, ms. */
  readonly rtt?: number;
  /** JSON for the session log; nothing branches on it. */
  readonly detail?: Record<string, unknown>;
}

/**
 * Minimal peer-to-peer message transport. Channels are multiplexed string labels; data must be
 * structured-cloneable (JSON-ish). A message travels in its `Delivery` class: `'ordered'` (reliable, in send order
 * per channel) unless its sender says `'latest'`, for a message a newer one makes worthless. Implementations:
 * TrysteroTransport (WebRTC), MemoryTransport (tests).
 *
 * Mechanism only: what it can do (`can`), what new connections may use (`use`), starting over (`renew`), and what
 * carries a connection (`facts`, `onLinkChange`). When to renew, to use the Relay or to withhold own addresses is
 * the Session's recovery policy (recovery.ts), never the transport's.
 */
export interface Transport {
  readonly selfId: PeerId;
  /** `to` omitted = every peer; `delivery` omitted = `'ordered'`. Never throws and gives no backpressure signal. */
  send(channel: string, data: unknown, to?: PeerId, delivery?: Delivery): void;
  onMessage(channel: string, handler: MessageHandler): () => void;
  onPeerJoin(handler: (id: PeerId) => void): () => void;
  onPeerLeave(handler: (id: PeerId) => void): () => void;
  peers(): PeerId[];
  /** What this adapter can do. A plan field it cannot honour is ignored. */
  readonly can: { readonly renew: boolean; readonly relay: boolean; readonly withholdOwn: boolean };
  /** For connections made from now on; live ones are kept. Starts as `{ relayOnly: false, withholdOwn: false }`. */
  use(plan: PathPlan): void;
  /**
   * Forget every connection and rediscover under the plan in use: this side sees a leave for each of them before it
   * returns, then a join as each is found again; the others see a leave, then a join, for this id. A no-op when
   * `!can.renew` or after `close()`.
   */
  renew(): void;
  /** What carries the connection to `id`: one that is up, or the last known for one that left since the last `renew`. Never rejects; undefined when nothing is known. */
  facts(id: PeerId): Promise<LinkFacts | undefined>;
  /** Something about the connection to `id` changed (its connection or ICE state): a moment to ask `facts` again. An adapter with nothing to report never calls it. */
  onLinkChange(handler: (id: PeerId) => void): () => void;
  close(): void;
}

/** Shared listener bookkeeping for transport implementations. */
export class Listeners {
  private readonly byChannel = new Map<string, Set<MessageHandler>>();
  readonly join = new Set<(id: PeerId) => void>();
  readonly leave = new Set<(id: PeerId) => void>();

  onMessage(channel: string, handler: MessageHandler): () => void {
    let set = this.byChannel.get(channel);
    if (!set) {
      set = new Set();
      this.byChannel.set(channel, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  dispatch(channel: string, data: unknown, from: PeerId): void {
    this.byChannel.get(channel)?.forEach((h) => h(data, from));
  }

  add<T>(set: Set<T>, handler: T): () => void {
    set.add(handler);
    return () => set.delete(handler);
  }
}
