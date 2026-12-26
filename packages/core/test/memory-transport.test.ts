import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryHub, type MemoryTransport } from '../src';

/** Every join and leave each transport reports, as `<self>: <event> <id>`. */
function events(...ts: MemoryTransport[]): string[] {
  const seen: string[] = [];
  for (const t of ts) {
    t.onPeerJoin((id) => seen.push(`${t.selfId}: join ${id}`));
    t.onPeerLeave((id) => seen.push(`${t.selfId}: leave ${id}`));
  }
  return seen;
}

/** Everything `t` receives on channel `ch`, as `<from>: <data>`. */
function inbox(t: MemoryTransport, ch = 'ch'): string[] {
  const got: string[] = [];
  t.onMessage(ch, (data, from) => got.push(`${from}: ${String(data)}`));
  return got;
}

describe('MemoryHub', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('renew(): every other node sees a leave, then a join, and the node’s own listeners still fire', () => {
    const hub = new MemoryHub(() => 5);
    const a = hub.connect('a');
    const b = hub.connect('b');
    const c = hub.connect('c');
    const seen = events(a, b, c);
    const atA = inbox(a);
    const atB = inbox(b);
    b.send('ch', 'in flight'); // sent to the old connection: lost with it
    hub.sever('a', 'c');

    a.renew();

    expect(seen).toEqual(['a: leave b', 'a: leave c', 'b: leave a', 'c: leave a', 'b: join a', 'a: join b', 'c: join a', 'a: join c']);
    expect(a.peers()).toEqual(['b', 'c']);
    b.send('ch', 'after', 'a');
    c.send('ch', 'past the old sever', 'a');
    a.send('ch', 'from a', 'b');
    vi.advanceTimersByTime(10);
    expect(atA).toEqual(['b: after', 'c: past the old sever']);
    expect(atB).toEqual(['a: from a']);

    // Closed, a node stays closed.
    c.close();
    c.renew();
    expect(a.peers()).toEqual(['b']);
  });

  it('renew() does nothing on a node that cannot renew', () => {
    const hub = new MemoryHub(() => 5);
    const a = hub.connect('a', { can: { renew: false } });
    const b = hub.connect('b');
    const seen = events(a, b);
    const atB = inbox(b);
    a.send('ch', 'in flight');

    a.renew();

    vi.advanceTimersByTime(10);
    expect(seen).toEqual([]);
    expect(atB).toEqual(['a: in flight']);
  });

  it('facts: the path the plan in use asks for and both nodes’ networks, for a peer up or left since the last renew', async () => {
    const hub = new MemoryHub();
    const a = hub.connect('a', { network: 'hotspot' });
    const b = hub.connect('b', { network: 'cgnat' });
    expect(await a.facts('b')).toEqual({ path: 'direct', local: 'hotspot', remote: 'cgnat' });

    a.use({ relayOnly: true, withholdOwn: false });
    a.renew();
    expect(await a.facts('b')).toEqual({ path: 'relay', local: 'hotspot', remote: 'cgnat' });
    expect(await a.facts('c')).toBeUndefined();

    b.close();
    expect(await a.facts('b')).toEqual({ path: 'relay', local: 'hotspot', remote: 'cgnat' });
    a.renew();
    expect(await a.facts('b')).toBeUndefined();
  });

  it('lifetime: each connection carries messages for as long as the rule says, then drops them with no leave', () => {
    const hub = new MemoryHub(() => 5);
    hub.lifetime('a', 'b', () => 1000);
    const a = hub.connect('a');
    const b = hub.connect('b');
    const seen = events(a, b);
    const atA = [inbox(a), inbox(a, 'clk')];
    const atB = inbox(b);

    vi.advanceTimersByTime(990);
    a.send('ch', 'just in time');
    vi.advanceTimersByTime(10);
    a.send('ch', 'too late');
    b.send('clk', 'too late');
    vi.advanceTimersByTime(10);
    expect([atA, atB]).toEqual([[[], []], ['a: just in time']]);
    expect(seen).toEqual([]);

    // A renew of either makes a new connection, with its own 1000 ms.
    b.renew();
    expect(seen).toEqual(['b: leave a', 'a: leave b', 'a: join b', 'b: join a']);
    vi.advanceTimersByTime(990);
    b.send('clk', 'on the new connection');
    vi.advanceTimersByTime(7);
    a.send('ch', 'in flight when it dies');
    vi.advanceTimersByTime(10);
    expect([atA, atB]).toEqual([[[], ['b: on the new connection']], ['a: just in time']]);
    expect(seen).toHaveLength(4);
  });

  it('lifetime: a rule that spares the Relay lets a node through once it uses the Relay and renews', () => {
    const hub = new MemoryHub(() => 5);
    hub.lifetime('host', 'peer', (_host, peer) => (peer.relayOnly ? Infinity : 1000));
    const host = hub.connect('host');
    const peer = hub.connect('peer');
    const atHost = inbox(host);

    vi.advanceTimersByTime(1000);
    // The plan is for connections made from now on: the dead one stays dead.
    peer.use({ relayOnly: true, withholdOwn: false });
    peer.send('ch', 'on the dead connection');
    vi.advanceTimersByTime(10);
    peer.renew();
    vi.advanceTimersByTime(60_000);
    peer.send('ch', 'through the Relay');
    vi.advanceTimersByTime(10);
    expect(atHost).toEqual(['peer: through the Relay']);
  });

  it('lifetime: removing the rule leaves a dead connection dead until the next one is made', () => {
    const hub = new MemoryHub(() => 5);
    hub.lifetime('a', 'b', () => 1000);
    const a = hub.connect('a');
    const b = hub.connect('b');
    const atB = inbox(b);

    vi.advanceTimersByTime(1000);
    hub.lifetime('b', 'a', undefined);
    a.send('ch', 'still dead');
    vi.advanceTimersByTime(10);
    expect(atB).toEqual([]);

    a.renew();
    vi.advanceTimersByTime(60_000);
    a.send('ch', 'on a new connection, for good');
    vi.advanceTimersByTime(10);
    expect(atB).toEqual(['a: on a new connection, for good']);
  });

  it('sever drops both ways without a leave, on one channel if named; heal undoes it', () => {
    const hub = new MemoryHub(() => 5);
    const a = hub.connect('a');
    const b = hub.connect('b');
    const seen = events(a, b);
    const atA = [inbox(a), inbox(a, 'clk')];
    const atB = [inbox(b), inbox(b, 'clk')];

    hub.sever('a', 'b');
    a.send('ch', 'cut');
    b.send('clk', 'cut');
    vi.advanceTimersByTime(10);
    expect([atA, atB]).toEqual([[[], []], [[], []]]);

    hub.heal('a', 'b');
    hub.sever('b', 'a', 'clk');
    a.send('ch', 'passes');
    a.send('clk', 'cut');
    b.send('clk', 'cut');
    vi.advanceTimersByTime(10);
    expect([atA, atB]).toEqual([[[], []], [['a: passes'], []]]);

    // A message in flight when the link dies is lost with it.
    hub.heal('a', 'b');
    b.send('ch', 'in flight');
    hub.sever('a', 'b');
    vi.advanceTimersByTime(10);
    expect(atA[0]).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('latest: the script loses and delays exactly the latest messages it says, counted per pair; ordered ones arrive in order', () => {
    const hub = new MemoryHub(() => 5);
    const a = hub.connect('a');
    const b = hub.connect('b');
    const c = hub.connect('c');
    const atB = inbox(b);
    const atC = inbox(c);
    const asked: string[] = [];
    hub.latest(({ from, to, channel, data, nth }) => {
      asked.push(`${from}>${to} ${channel} ${String(data)} #${nth}`);
      return nth === 2 ? 'drop' : nth === 3 ? 20 : 0;
    });

    a.send('ch', 'L1', 'b', 'latest');
    a.send('ch', 'O1', 'b');
    a.send('ch', 'L2', 'b', 'latest');
    a.send('ch', 'L3', 'b', 'latest');
    a.send('ch', 'O2', 'b', 'ordered');
    a.send('ch', 'L4', undefined, 'latest');
    vi.advanceTimersByTime(10);
    expect(atB).toEqual(['a: L1', 'a: O1', 'a: O2', 'a: L4']);
    expect(atC).toEqual(['a: L4']);

    // The third, 20 ms late, lands after every newer one.
    vi.advanceTimersByTime(20);
    expect(atB).toEqual(['a: L1', 'a: O1', 'a: O2', 'a: L4', 'a: L3']);
    expect(asked).toEqual(['a>b ch L1 #1', 'a>b ch L2 #2', 'a>b ch L3 #3', 'a>b ch L4 #4', 'a>c ch L4 #1']);
  });

  it('latest: with no script a latest message travels as an ordered one, under the same sever', () => {
    const hub = new MemoryHub(() => 5);
    const a = hub.connect('a');
    const b = hub.connect('b');
    const atB = inbox(b);

    a.send('ch', 'L1', 'b', 'latest');
    a.send('ch', 'O1', 'b');
    a.send('ch', 'L2', undefined, 'latest');
    vi.advanceTimersByTime(5);
    expect(atB).toEqual(['a: L1', 'a: O1', 'a: L2']);

    // A severed link drops it before any script is asked.
    const asked: number[] = [];
    hub.latest(({ nth }) => {
      asked.push(nth);
      return 0;
    });
    hub.sever('a', 'b');
    a.send('ch', 'cut', 'b', 'latest');
    hub.heal('a', 'b');
    a.send('ch', 'L3', 'b', 'latest');
    vi.advanceTimersByTime(5);
    expect(atB).toEqual(['a: L1', 'a: O1', 'a: L2', 'a: L3']);
    expect(asked).toEqual([1]);
  });

  it('latest: a node connected with latest: false sends everything ordered; its sends are never offered to the script', () => {
    const hub = new MemoryHub(() => 5);
    const a = hub.connect('a', { latest: false });
    const b = hub.connect('b');
    const atA = inbox(a);
    const atB = inbox(b);
    const asked: string[] = [];
    hub.latest(({ from, to }) => {
      asked.push(`${from}>${to}`);
      return 'drop';
    });

    a.send('ch', 'from a', 'b', 'latest');
    a.send('ch', 'from a to all', undefined, 'latest');
    b.send('ch', 'from b', 'a', 'latest');
    vi.advanceTimersByTime(10);

    expect(atB).toEqual(['a: from a', 'a: from a to all']);
    expect(atA).toEqual([]);
    expect(asked).toEqual(['b>a']);
  });
});
