import { describe, expect, it, vi } from 'vitest';
import { LATEST_MAX_BYTES, TrysteroTransport, type PeerId } from '../src';
import type { LaneChannel, LaneConnection } from '../src/latest-lane';

type Target = string | string[] | null | undefined;

/** Trystero's one action of a room, as the transport uses it. */
interface FakeAction {
  onMessage: ((data: unknown, context: { peerId: string }) => void) | null;
  send(data: unknown, options?: { target?: Target }): Promise<void>;
}

/** Trystero as far as the transport uses it: rooms a test fills with peers, whose action reaches the rooms of the peers met. */
const trystero = vi.hoisted(() => {
  class Room {
    /** How the others know this side. */
    self = '';
    /** Each peer in the room, with this side's end of the connection to it. */
    readonly connections: Record<string, FakeConnection> = {};
    /** The room of each peer this side met: where its action's sends go. */
    readonly links = new Map<string, Room>();
    /** Every send on the action, with its target. */
    readonly sent: Array<{ data: unknown; target: Target }> = [];
    onPeerJoin: ((id: string) => void) | null = null;
    onPeerLeave: ((id: string) => void) | null = null;
    readonly action: FakeAction = {
      onMessage: null,
      send: (data, options) => {
        const target = options?.target;
        this.sent.push({ data, target });
        const to = target == null ? [...this.links.keys()] : typeof target === 'string' ? [target] : target;
        for (const id of to) this.links.get(id)?.action.onMessage?.(data, { peerId: this.self });
        return Promise.resolve();
      },
    };
    makeAction(): FakeAction {
      return this.action;
    }
    getPeers(): Record<string, FakeConnection> {
      return this.connections;
    }
    leave(): Promise<void> {
      return Promise.resolve();
    }
  }
  return { Room, rooms: [] as Room[] };
});

vi.mock('trystero', () => ({
  selfId: 'self',
  joinRoom: () => {
    const room = new trystero.Room();
    trystero.rooms.push(room);
    return room;
  },
}));

/**
 * An `RTCDataChannel` as far as a lane uses it. Its `twin` is the channel the other end made with the same id: what
 * one sends while both are open, the other receives; closing one closes both, as a stream reset does.
 */
class FakeChannel implements LaneChannel {
  readyState: RTCDataChannelState = 'connecting';
  bufferedAmount = 0;
  binaryType: BinaryType = 'blob';
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  onerror: ((ev: RTCErrorEvent) => unknown) | null = null;
  onclose: ((ev: Event) => unknown) | null = null;
  twin: FakeChannel | undefined;
  /** Every message sent on it, decoded. */
  readonly sent: Array<{ c: string; d: unknown }> = [];

  constructor(
    readonly label: string,
    readonly init: RTCDataChannelInit,
  ) {}

  send(data: Uint8Array<ArrayBuffer>): void {
    this.sent.push(JSON.parse(new TextDecoder().decode(data)) as { c: string; d: unknown });
    if (this.readyState === 'open' && this.twin?.readyState === 'open') this.twin.onmessage?.(new MessageEvent('message', { data: data.slice().buffer }));
  }
  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.onclose?.(new Event('close'));
    this.twin?.close();
  }
  open(): void {
    this.readyState = 'open';
  }
  fail(): void {
    this.onerror?.(new Event('error') as RTCErrorEvent);
  }
}

/** An `RTCPeerConnection` as far as the transport uses it; `other` is the peer's end. */
class FakeConnection implements LaneConnection {
  /** Every channel made on it. */
  readonly made: FakeChannel[] = [];
  other: FakeConnection | undefined;

  createDataChannel(label: string, init: RTCDataChannelInit): FakeChannel {
    const channel = new FakeChannel(label, init);
    const twin = this.other?.made.at(-1);
    if (twin) {
      channel.twin = twin;
      twin.twin = channel;
    }
    this.made.push(channel);
    return channel;
  }
  /** The transport watches its states; they never change here. */
  addEventListener(): void {}
}

interface Side {
  id: PeerId;
  t: TrysteroTransport;
  room: InstanceType<typeof trystero.Room>;
}

/** A transport the others know as `id`, alone in its room until it meets them. */
function side(id: PeerId, latestLane: boolean): Side {
  const t = new TrysteroTransport({ appId: 'mgc-test', roomId: 'room', latestLane });
  const room = trystero.rooms.at(-1)!;
  room.self = id;
  return { id, t, room };
}

/** `a` and `b` meet on one connection: each room's sends reach the other, and each sees the other join on its end. Returns `a`'s end, then `b`'s. */
function meet(a: Side, b: Side): [FakeConnection, FakeConnection] {
  const ab = new FakeConnection();
  const ba = new FakeConnection();
  ab.other = ba;
  ba.other = ab;
  a.room.links.set(b.id, b.room);
  b.room.links.set(a.id, a.room);
  a.room.connections[b.id] = ab;
  b.room.connections[a.id] = ba;
  a.room.onPeerJoin?.(b.id);
  b.room.onPeerJoin?.(a.id);
  return [ab, ba];
}

/** The lane made on `connection`, the first and only one. */
function laneOf(connection: FakeConnection): FakeChannel {
  expect(connection.made).toHaveLength(1);
  return connection.made[0]!;
}

/** Everything `s` receives on channel `ch`, as `<from>: <data>`. */
function inbox(s: Side): string[] {
  const got: string[] = [];
  s.t.onMessage('ch', (data, from) => got.push(`${from}: ${String(data)}`));
  return got;
}

describe('TrysteroTransport: the latest lane', () => {
  it('with latestLane off makes no channel, and a latest message goes on the reliable action as before', () => {
    const a = side('a', false);
    const b = side('b', false);
    const atB = inbox(b);
    const [ab, ba] = meet(a, b);

    a.t.send('ch', 1, 'b', 'latest');
    a.t.send('ch', 2, undefined, 'latest');

    expect([ab.made, ba.made]).toEqual([[], []]);
    expect(a.room.sent).toEqual([
      { data: { c: 'ch', d: 1 }, target: 'b' },
      { data: { c: 'ch', d: 2 }, target: undefined },
    ]);
    expect(atB).toEqual(['a: 1', 'a: 2']);
  });

  it('makes one negotiated channel per connection at the join, and takes it only once it is open and the peer said it has its own', () => {
    // `b` has no lanes, so never says so: `a`'s open lane stays unused.
    const a = side('a', true);
    const b = side('b', false);
    const atB = inbox(b);
    const [ab, ba] = meet(a, b);
    const aLane = laneOf(ab);
    expect([aLane.label, aLane.init]).toEqual(['mgc-latest', { negotiated: true, id: 64, ordered: false, maxRetransmits: 0 }]);
    expect(ba.made).toEqual([]);
    aLane.open();
    a.t.send('ch', 1, 'b', 'latest');
    expect(atB).toEqual(['a: 1']);
    expect(aLane.sent).toEqual([]);

    // Both have lanes and said so: neither takes its own before it is open, and an ordered message never does.
    const c = side('c', true);
    const d = side('d', true);
    const atD = inbox(d);
    const [cd, dc] = meet(c, d);
    const cLane = laneOf(cd);
    c.t.send('ch', 1, 'd', 'latest');
    cLane.open();
    laneOf(dc).open();
    c.t.send('ch', 2, 'd', 'latest');
    c.t.send('ch', 3, 'd');
    expect(atD).toEqual(['c: 1', 'c: 2', 'c: 3']);
    expect(cLane.sent).toEqual([{ c: 'ch', d: 2 }]);
  });

  it('a lane message reaches the same handlers as a reliable one; a broadcast takes the lanes it can and the reliable action to the rest', () => {
    const a = side('a', true);
    const b = side('b', true);
    const c = side('c', false);
    const [atA, atB, atC] = [inbox(a), inbox(b), inbox(c)];
    const [ab, ba] = meet(a, b);
    meet(a, c);
    laneOf(ab).open();
    laneOf(ba).open();

    a.t.send('ch', 'to all', undefined, 'latest');
    expect(laneOf(ab).sent).toEqual([{ c: 'ch', d: 'to all' }]);
    expect(a.room.sent.at(-1)).toEqual({ data: { c: 'ch', d: 'to all' }, target: ['c'] });
    expect([atB, atC]).toEqual([['a: to all'], ['a: to all']]);

    b.t.send('ch', 'back', 'a', 'latest');
    expect(laneOf(ba).sent).toEqual([{ c: 'ch', d: 'back' }]);
    expect(atA).toEqual(['b: back']);
  });

  it(`a latest message larger than LATEST_MAX_BYTES (${LATEST_MAX_BYTES}) in UTF-8 goes on the reliable action`, () => {
    const a = side('a', true);
    const b = side('b', true);
    const atB: unknown[] = [];
    b.t.onMessage('ch', (data) => atB.push(data));
    const [ab, ba] = meet(a, b);
    laneOf(ab).open();
    laneOf(ba).open();
    // `{"c":"ch","d":"…"}` is 17 bytes around the string; `é` is 2 bytes in UTF-8, 1 character in JSON.
    const fits = 'x'.repeat(LATEST_MAX_BYTES - 17);
    const over = 'é'.repeat((LATEST_MAX_BYTES - 16) / 2);

    a.t.send('ch', fits, 'b', 'latest');
    a.t.send('ch', over, 'b', 'latest');

    expect(laneOf(ab).sent.map((e) => e.d)).toEqual([fits]);
    expect(atB).toEqual([fits, over]);
  });

  it('a latest message to a lane with more than 16 KiB waiting is dropped, not sent the reliable way', () => {
    const a = side('a', true);
    const b = side('b', true);
    const atB = inbox(b);
    const [ab, ba] = meet(a, b);
    const lane = laneOf(ab);
    lane.open();
    laneOf(ba).open();

    lane.bufferedAmount = 16 * 1024;
    a.t.send('ch', 1, 'b', 'latest');
    const reliable = a.room.sent.length;
    lane.bufferedAmount = 16 * 1024 + 1;
    a.t.send('ch', 2, 'b', 'latest');

    expect(lane.sent).toEqual([{ c: 'ch', d: 1 }]);
    expect(a.room.sent).toHaveLength(reliable);
    expect(atB).toEqual(['a: 1']);
  });

  it('a lane that closes or errs carries nothing more: that peer’s latest messages go the reliable way, and nobody leaves', () => {
    const a = side('a', true);
    const b = side('b', true);
    const c = side('c', true);
    const left: PeerId[] = [];
    a.t.onPeerLeave((id) => left.push(id));
    const [atA, atB, atC] = [inbox(a), inbox(b), inbox(c)];
    const [ab, ba] = meet(a, b);
    const [ac, ca] = meet(a, c);
    for (const end of [ab, ba, ac, ca]) laneOf(end).open();

    // `b` closes its end; `a`'s errs, and `a` closes it.
    laneOf(ba).close();
    laneOf(ac).fail();
    expect(laneOf(ac).readyState).toBe('closed');

    a.t.send('ch', 'to all', undefined, 'latest');
    b.t.send('ch', 'from b', 'a', 'latest');
    c.t.send('ch', 'from c', 'a', 'latest');

    for (const end of [ab, ba, ac, ca]) expect(laneOf(end).sent).toEqual([]);
    expect([atA, atB, atC]).toEqual([['b: from b', 'c: from c'], ['a: to all'], ['a: to all']]);
    expect(left).toEqual([]);
    expect(a.t.peers()).toEqual(['b', 'c']);
  });

  it('a peer that joins again on the same connection finds its lane there: no second channel, and it carries once both said so again', () => {
    const a = side('a', true);
    const b = side('b', true);
    const atB = inbox(b);
    const [ab, ba] = meet(a, b);
    laneOf(ab).open();
    laneOf(ba).open();

    // Both leave each other; Trystero keeps the connection and hands it to the next join.
    a.room.onPeerLeave?.('b');
    b.room.onPeerLeave?.('a');
    a.room.onPeerJoin?.('b');
    b.room.onPeerJoin?.('a');

    a.t.send('ch', 1, 'b', 'latest');
    expect(laneOf(ab).sent).toEqual([{ c: 'ch', d: 1 }]);
    expect(laneOf(ba).sent).toEqual([]);
    expect(atB).toEqual(['a: 1']);
  });
});
