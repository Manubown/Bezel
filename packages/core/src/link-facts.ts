import type { LinkFacts, NetworkKind } from './transport';

/**
 * What kind of network a candidate's address is on, without logging the address: `hotspot` (an iPhone Personal
 * Hotspot's 172.20.10.0/28), `private`, `cgnat` (carrier NAT, 100.64.0.0/10), `link-local`, `mdns` (a `.local`
 * name), `v6`, `public`, or `hidden` when the browser gives none. It tells a phone's hotspot-side address from its
 * cellular one in an `ice` line.
 */
export function networkOf(address: string): NetworkKind {
  if (address === '') return 'hidden';
  if (address.endsWith('.local')) return 'mdns';
  if (address.includes(':')) return /^fe[89ab]/i.test(address) ? 'link-local' : 'v6';
  const [a = NaN, b = NaN, c = NaN, d = NaN] = address.split('.').map(Number);
  if (a === 172 && b === 20 && c === 10 && d < 16) return 'hotspot';
  if (a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0)) return 'private';
  if (a === 100 && b >= 64 && b < 128) return 'cgnat';
  if (a === 169 && b === 254) return 'link-local';
  return 'public';
}

/** One object of a `getStats` report: its `id`, its `type` and the fields of that type. */
type Stat = Record<string, unknown>;

/** What `getStats` resolves to, as far as `linkFacts` reads it. */
export interface StatsReport {
  forEach(callback: (stat: Stat) => void): void;
}

/** The members of an `RTCPeerConnection` that `linkFacts` reads, so a test can hand it a fake. */
export interface Inspectable {
  getStats(): Promise<StatsReport>;
  readonly connectionState: string;
  readonly iceConnectionState: string;
  readonly iceGatheringState: string;
  readonly signalingState: string;
  readonly localDescription: { readonly type: string } | null;
}

/**
 * What carries `pc`, from its states and its `getStats`: the selected candidate pair (what kind of path carries
 * this connection), every other pair ICE holds (a relay pair still answering STUN while the selected one stalls is
 * the fail-over ICE could make), and the data channel on it. `detail` is all of it, for the session log; no address
 * goes into it, only the kind of network each is on. Never rejects: stats that cannot be read leave the path
 * `unknown` and the states alone in `detail`.
 */
export async function linkFacts(pc: Inspectable): Promise<LinkFacts> {
  const states = { connection: pc.connectionState, ice: pc.iceConnectionState, gathering: pc.iceGatheringState, signaling: pc.signalingState, sdp: pc.localDescription?.type };
  let stats: StatsReport;
  try {
    stats = await pc.getStats();
  } catch {
    return { path: 'unknown', local: 'hidden', remote: 'hidden', detail: states };
  }
  const byId = new Map<string, Stat>();
  stats.forEach((s) => byId.set(String(s['id']), s));
  let selectedId: string | undefined;
  let dc: Stat | undefined;
  const pairs: Stat[] = [];
  for (const s of byId.values()) {
    if (s['type'] === 'transport' && typeof s['selectedCandidatePairId'] === 'string') selectedId = s['selectedCandidatePairId'];
    if (s['type'] === 'data-channel') dc = { state: s['state'], msgSent: s['messagesSent'], msgRecv: s['messagesReceived'], bytesSent: s['bytesSent'], bytesRecv: s['bytesReceived'] };
    if (s['type'] === 'candidate-pair') pairs.push(s);
  }
  const candidate = (id: unknown): Stat | undefined => (typeof id === 'string' ? byId.get(id) : undefined);
  const addressOf = (c: Stat | undefined): string => {
    const address = c?.['address'];
    return typeof address === 'string' ? address : '';
  };
  const side = (id: unknown): Stat | undefined => {
    const c = candidate(id);
    if (!c) return undefined;
    const address = addressOf(c);
    return { type: c['candidateType'], proto: c['protocol'], net: networkOf(address), mdns: address.endsWith('.local'), v6: address.includes(':'), relayProto: c['relayProtocol'] };
  };
  // STUN checks still answered on a pair say that path is alive even when no data crosses it.
  const describe = (p: Stat): Stat => ({
    state: p['state'],
    nominated: p['nominated'],
    rtt: p['currentRoundTripTime'],
    sent: p['bytesSent'],
    recv: p['bytesReceived'],
    reqSent: p['requestsSent'],
    respRecv: p['responsesReceived'],
    reqRecv: p['requestsReceived'],
    local: side(p['localCandidateId']),
    remote: side(p['remoteCandidateId']),
  });
  const pair = (selectedId !== undefined ? byId.get(selectedId) : undefined) ?? pairs.find((p) => p['nominated'] === true && p['state'] === 'succeeded');
  const others = pairs.filter((p) => p !== pair && p['state'] !== 'frozen' && p['state'] !== 'waiting').map(describe);
  const detail = { ...states, ...(pair && { pair: describe(pair) }), ...(others.length > 0 && { others }), ...(dc && { dc }) };
  if (!pair) return { path: 'unknown', local: 'hidden', remote: 'hidden', detail };
  const local = candidate(pair['localCandidateId']);
  const remote = candidate(pair['remoteCandidateId']);
  const relayed = local?.['candidateType'] === 'relay' || remote?.['candidateType'] === 'relay';
  // `currentRoundTripTime` is in seconds.
  const rtt = pair['currentRoundTripTime'];
  return {
    path: relayed ? 'relay' : 'direct',
    local: networkOf(addressOf(local)),
    remote: networkOf(addressOf(remote)),
    ...(typeof rtt === 'number' && { rtt: Math.round(rtt * 10000) / 10 }),
    detail,
  };
}
