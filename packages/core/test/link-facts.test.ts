import { describe, expect, it } from 'vitest';
import { linkFacts, networkOf, type Inspectable } from '../src/link-facts';

describe('networkOf', () => {
  it("tells an iPhone hotspot's own subnet, carrier NAT and public addresses from other private ones", () => {
    expect(networkOf('172.20.10.1')).toBe('hotspot');
    expect(networkOf('172.20.10.15')).toBe('hotspot');
    expect(networkOf('172.20.10.16')).toBe('private'); // the hotspot is a /28
    expect(networkOf('192.168.0.185')).toBe('private');
    expect(networkOf('10.134.2.7')).toBe('private');
    expect(networkOf('192.0.0.2')).toBe('private'); // an iPhone joined to an iPhone hotspot since iOS 18
    expect(networkOf('100.64.0.1')).toBe('cgnat');
    expect(networkOf('100.127.255.254')).toBe('cgnat');
    expect(networkOf('100.128.0.1')).toBe('public');
    expect(networkOf('84.17.3.9')).toBe('public');
  });

  it('names what is not an IPv4 address by its kind, and an address the browser withholds as hidden', () => {
    expect(networkOf('')).toBe('hidden');
    expect(networkOf('3f2a8c1e-0b7d-4c55-9d0e-1f2a3b4c5d6e.local')).toBe('mdns');
    expect(networkOf('fe80::1c2d:3e4f:5a6b:7c8d')).toBe('link-local');
    expect(networkOf('2a01:598:b1a2::17')).toBe('v6');
    expect(networkOf('169.254.12.3')).toBe('link-local');
  });
});

/** Every address the fake stats below hold; none may reach the facts. */
const ADDRESSES = ['172.20.10.1', '172.20.10.3', '84.17.3.9', '203.0.113.5', '100.72.9.14'];

/** A candidate as `getStats` reports one, with the address fields a browser gives. */
function candidate(id: string, side: 'local' | 'remote', candidateType: string, address: string, relatedAddress?: string): Record<string, unknown> {
  return { id, type: `${side}-candidate`, candidateType, protocol: 'udp', address, port: 51000, ...(relatedAddress !== undefined && { relatedAddress, relatedPort: 46154 }), ...(candidateType === 'relay' && { relayProtocol: 'udp', url: `turn:${address}:3478` }) };
}

/** A candidate pair between the candidates `local` and `remote`. */
function pair(id: string, local: string, remote: string, state: string, nominated: boolean): Record<string, unknown> {
  return { id, type: 'candidate-pair', localCandidateId: local, remoteCandidateId: remote, state, nominated, currentRoundTripTime: 0.012, bytesSent: 900, bytesReceived: 700, requestsSent: 4, responsesReceived: 4, requestsReceived: 3 };
}

const DATA_CHANNEL = { id: 'D1', type: 'data-channel', state: 'open', messagesSent: 10, messagesReceived: 12, bytesSent: 900, bytesReceived: 700 };

/** Host to host on an iPhone's hotspot, with a failed reflexive pair and one ICE never checked beside it. */
const DIRECT = [
  { id: 'T1', type: 'transport', selectedCandidatePairId: 'CP1' },
  pair('CP1', 'L1', 'R1', 'succeeded', true),
  pair('CP2', 'L2', 'R1', 'failed', false),
  pair('CP3', 'L2', 'R2', 'frozen', false),
  candidate('L1', 'local', 'host', '172.20.10.1'),
  candidate('L2', 'local', 'srflx', '84.17.3.9', '172.20.10.1'),
  candidate('R1', 'remote', 'host', '172.20.10.3'),
  candidate('R2', 'remote', 'srflx', '100.72.9.14'),
  DATA_CHANNEL,
];

/** Through a TURN server this side was lent an address on, to a peer behind carrier NAT. */
const RELAYED = [
  { id: 'T1', type: 'transport', selectedCandidatePairId: 'CP1' },
  pair('CP1', 'L1', 'R1', 'succeeded', true),
  candidate('L1', 'local', 'relay', '203.0.113.5', '84.17.3.9'),
  candidate('R1', 'remote', 'prflx', '100.72.9.14'),
  DATA_CHANNEL,
];

/** A connected connection whose `getStats` answers with `stats`, or fails with it. */
function connection(stats: Record<string, unknown>[] | Error): Inspectable {
  return {
    getStats: async () => {
      if (stats instanceof Error) throw stats;
      return new Map(stats.map((s) => [String(s['id']), s] as const));
    },
    connectionState: 'connected',
    iceConnectionState: 'connected',
    iceGatheringState: 'complete',
    signalingState: 'stable',
    localDescription: { type: 'answer' },
  };
}

describe('linkFacts', () => {
  it('names a selected host-to-host pair direct, with the networks of both ends and its round trip in ms', async () => {
    const facts = await linkFacts(connection(DIRECT));
    expect(facts).toMatchObject({ path: 'direct', local: 'hotspot', remote: 'hotspot', rtt: 12 });
    expect(facts.detail).toMatchObject({
      connection: 'connected',
      ice: 'connected',
      gathering: 'complete',
      signaling: 'stable',
      sdp: 'answer',
      pair: { state: 'succeeded', local: { type: 'host', net: 'hotspot' }, remote: { type: 'host', net: 'hotspot' } },
      // The failed pair is kept; the one ICE never checked is not.
      others: [{ state: 'failed', local: { type: 'srflx', net: 'public' }, remote: { type: 'host', net: 'hotspot' } }],
      dc: { state: 'open', msgSent: 10, msgRecv: 12 },
    });
  });

  it('names a pair relayed when either end is a relay candidate', async () => {
    expect(await linkFacts(connection(RELAYED))).toMatchObject({ path: 'relay', local: 'public', remote: 'cgnat', rtt: 12 });
    const remoteRelay = RELAYED.map((s) => (s.id === 'L1' ? candidate('L1', 'local', 'host', '172.20.10.1') : s.id === 'R1' ? candidate('R1', 'remote', 'relay', '203.0.113.5') : s));
    expect(await linkFacts(connection(remoteRelay))).toMatchObject({ path: 'relay', local: 'hotspot', remote: 'public' });
  });

  it('takes a nominated pair that succeeded when no transport names one, and leaves the path unknown when there is none', async () => {
    const withoutTransport = DIRECT.filter((s) => s.type !== 'transport');
    expect(await linkFacts(connection(withoutTransport))).toMatchObject({ path: 'direct', local: 'hotspot', remote: 'hotspot' });

    const checking = withoutTransport.map((s) => (s.id === 'CP1' ? pair('CP1', 'L1', 'R1', 'in-progress', false) : s));
    const facts = await linkFacts(connection(checking));
    expect(facts).toMatchObject({ path: 'unknown', local: 'hidden', remote: 'hidden' });
    expect(facts.rtt).toBeUndefined();
    expect(facts.detail).not.toHaveProperty('pair');
    expect(facts.detail).toMatchObject({ connection: 'connected', others: [{ state: 'in-progress' }, { state: 'failed' }] });
  });

  it('keeps the states when the stats cannot be read', async () => {
    expect(await linkFacts(connection(new Error('closed')))).toEqual({
      path: 'unknown',
      local: 'hidden',
      remote: 'hidden',
      detail: { connection: 'connected', ice: 'connected', gathering: 'complete', signaling: 'stable', sdp: 'answer' },
    });
  });

  it('carries no address anywhere', async () => {
    for (const stats of [DIRECT, RELAYED]) {
      const json = JSON.stringify(await linkFacts(connection(stats)));
      for (const address of ADDRESSES) expect(json).not.toContain(address);
    }
  });
});
