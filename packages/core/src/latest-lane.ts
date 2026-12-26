import { LATEST_MAX_BYTES, type PeerId } from './transport';

/** What a lane needs of a data channel; an `RTCDataChannel` is one. */
export interface LaneChannel {
  readonly readyState: RTCDataChannelState;
  readonly bufferedAmount: number;
  binaryType: BinaryType;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  onerror: ((ev: RTCErrorEvent) => unknown) | null;
  onclose: ((ev: Event) => unknown) | null;
  send(data: Uint8Array<ArrayBuffer>): void;
  close(): void;
}

/** What a lane needs of a connection; an `RTCPeerConnection` is one. */
export interface LaneConnection {
  createDataChannel(label: string, init: RTCDataChannelInit): LaneChannel;
}

const LABEL = 'mgc-latest';
/**
 * Negotiated: both ends make it with the same id and nothing is announced in-band, where Trystero's answering side
 * would adopt it as its own channel. Trystero's own channel takes one of the first ids. Unordered, and a lost
 * message is never sent again.
 */
const INIT: RTCDataChannelInit = { negotiated: true, id: 64, ordered: false, maxRetransmits: 0 };
/** Above this many bytes waiting on a lane, a `'latest'` message is dropped: the path is not keeping up, and a newer message follows. */
const BUFFER_MAX = 16 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The lane made on `connection`, or undefined while its id is still held there by a lane closing. */
function create(connection: LaneConnection): LaneChannel | undefined {
  try {
    return connection.createDataChannel(LABEL, INIT);
  } catch {
    return undefined;
  }
}

/**
 * A second data channel per connection, for `'latest'` messages: one per connection, made by both ends once the
 * peer joined on it (never before: on a connection that does not carry data yet, a new channel starts a negotiation
 * of its own, which Trystero's answering side would turn into a second offer). Each side tells the
 * peer, on the reliable lane, that its lane exists; the lane to a peer is open once this side's channel is `open`
 * and that peer's notice was heard. A lane that errs or closes closes alone: that peer's `'latest'` messages take
 * the reliable lane from then on, and nobody leaves.
 *
 * A connection outlives a room in Trystero: a peer that joins again on it finds its lane and is told again.
 */
export class LatestLanes {
  /** Each connection's lane, made at the first join on it. */
  private readonly byConnection = new WeakMap<LaneConnection, LaneChannel>();
  /** Every lane made and not closed yet, for `close`. */
  private readonly made = new Set<LaneChannel>();
  /** The lane of each peer in the room. */
  private readonly byPeer = new Map<PeerId, LaneChannel>();
  /** The peers whose notice was heard, until they leave. */
  private readonly heard = new Set<PeerId>();

  /**
   * @param notify tells `id`, on the reliable lane, that this side's lane to it exists.
   * @param receive a message that arrived on a lane, as parsed: for the reliable lane's handlers.
   */
  constructor(
    private readonly notify: (id: PeerId) => void,
    private readonly receive: (msg: unknown, from: PeerId) => void,
  ) {}

  /** `id` joined on `connection`: it gets that connection's lane (a new one unless it has one not closing) and the notice. */
  join(id: PeerId, connection: LaneConnection): void {
    const kept = this.byConnection.get(connection);
    const lane = kept && (kept.readyState === 'connecting' || kept.readyState === 'open') ? kept : this.make(id, connection);
    if (!lane) return;
    this.byPeer.set(id, lane);
    this.notify(id);
  }

  /** `id` said its lane exists. */
  hear(id: PeerId): void {
    this.heard.add(id);
  }

  /** `id` left: its lane stays with its connection, for a join again on it. */
  leave(id: PeerId): void {
    this.byPeer.delete(id);
    this.heard.delete(id);
  }

  /** Every peer left at once (a renew, which closes their connections and their lanes with them). */
  forget(): void {
    this.byPeer.clear();
    this.heard.clear();
  }

  /**
   * Sends `msg`, a `'latest'` message, on the lane to each of `peers` that has one open, and returns the others, for
   * the reliable lane: `undefined` when that is all of them. Encoded (UTF-8 JSON) larger than `LATEST_MAX_BYTES`, it
   * takes no lane; to a lane with more than `BUFFER_MAX` bytes waiting, it is dropped.
   */
  send(msg: unknown, peers: readonly PeerId[]): PeerId[] | undefined {
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    let rest: PeerId[] | undefined;
    for (let i = 0; i < peers.length; i++) {
      const id = peers[i]!;
      const lane = this.byPeer.get(id);
      if (lane?.readyState !== 'open' || !this.heard.has(id)) {
        rest?.push(id);
        continue;
      }
      bytes ??= encoder.encode(JSON.stringify(msg));
      if (bytes.byteLength > LATEST_MAX_BYTES) return undefined;
      if (lane.bufferedAmount <= BUFFER_MAX) lane.send(bytes);
      rest ??= peers.slice(0, i);
    }
    return rest;
  }

  /** Closes every lane made, freeing its id on a connection Trystero keeps after the room is left; forgets every peer. */
  close(): void {
    for (const lane of this.made) lane.close();
    this.made.clear();
    this.forget();
  }

  private make(id: PeerId, connection: LaneConnection): LaneChannel | undefined {
    const lane = create(connection);
    if (!lane) return undefined;
    lane.binaryType = 'arraybuffer';
    lane.onmessage = ({ data }) => {
      // From a peer that left: dropped, as its reliable messages are.
      if (this.byPeer.get(id) !== lane) return;
      let msg: unknown;
      try {
        msg = JSON.parse(decoder.decode(data));
      } catch {
        return;
      }
      this.receive(msg, id);
    };
    lane.onerror = () => lane.close();
    lane.onclose = () => this.made.delete(lane);
    this.byConnection.set(connection, lane);
    this.made.add(lane);
    return lane;
  }
}
