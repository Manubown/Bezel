import { Listeners, type Delivery, type LinkFacts, type NetworkKind, type PathPlan, type PeerId, type Transport } from './transport';

export interface LatencyModel {
  /** One-way delay in ms for a message from `from` to `to`. */
  (from: PeerId, to: PeerId): number;
}

/**
 * The fate of one `'latest'` message to one receiver: `'drop'` loses it, a number is extra delay in ms on top of the
 * latency (unequal delays reorder). `nth` counts the `'latest'` messages offered on that from→to pair, from 1.
 */
export type LatestScript = (m: { from: PeerId; to: PeerId; channel: string; data: unknown; nth: number }) => 'drop' | number;

/**
 * How a node connects: what its transport can do (everything, by default), the network it is on (`'private'`, by
 * default), and whether it has a lossy lane (by default it has): `latest: false` makes a node whose sends all go
 * ordered, as an adapter without one; the `latest` script is never asked about them.
 */
export interface MemoryNodeOptions {
  can?: Partial<Transport['can']>;
  network?: NetworkKind;
  latest?: boolean;
}

/** How many ms a connection between the `a` and `b` of a `lifetime` rule carries messages, given the plans they use when it is made; `Infinity` = for good. */
export type LifetimeRule = (planA: PathPlan, planB: PathPlan) => number;

/** A severed pair; `channel` undefined = every channel. */
interface Cut {
  readonly a: PeerId;
  readonly b: PeerId;
  readonly channel: string | undefined;
}

/** A `lifetime` rule for the pair `a`, `b`. */
interface Lifetime {
  readonly a: PeerId;
  readonly b: PeerId;
  readonly rule: LifetimeRule;
}

/** A node's registration: a fresh one per connect and reconnect. */
interface Registration {
  readonly node: MemoryTransport;
  /** The registrations its connection with went dead under a `lifetime` rule. */
  readonly dead: Set<Registration>;
}

/** Whether `pair` is between `x` and `y`, either way round. */
function between(pair: { readonly a: PeerId; readonly b: PeerId }, x: PeerId, y: PeerId): boolean {
  return (pair.a === x && pair.b === y) || (pair.a === y && pair.b === x);
}

/**
 * In-process hub connecting MemoryTransports with simulated one-way latency.
 * Uses setTimeout so tests can drive it with fake timers. A message travels
 * between two registrations: it is dropped if either end leaves or reconnects
 * while it is in flight.
 */
export class MemoryHub {
  private readonly nodes = new Map<PeerId, Registration>();
  private cuts: Cut[] = [];
  private lifetimes: Lifetime[] = [];
  private script: LatestScript | undefined;
  /** The `'latest'` messages offered to `script` on each from→to pair since it was set. */
  private readonly offered = new Map<PeerId, Map<PeerId, number>>();

  constructor(private readonly latency: LatencyModel = () => 0) {}

  connect(id: PeerId, options: MemoryNodeOptions = {}): MemoryTransport {
    const node = new MemoryTransport(id, this, options);
    this.register(node);
    return node;
  }

  disconnect(id: PeerId): void {
    if (!this.nodes.delete(id)) return;
    for (const { node } of this.nodes.values()) node.listeners.leave.forEach((h) => h(id));
  }

  /**
   * `node` drops every connection and is found again as the same instance, so its listeners stay:
   * it sees each of the others leave, they see it leave, then all see the joins. Its severed pairs
   * heal (the new connections pass); a `lifetime` rule applies again to the new connections. It
   * forgets the peers that left before. A no-op for a node that is closed or replaced, then or meanwhile.
   */
  reconnect(node: MemoryTransport): void {
    const id = node.selfId;
    const current = (): boolean => this.nodes.get(id)?.node === node;
    if (!current()) return;
    for (const other of node.seen.keys()) if (!this.nodes.has(other)) node.seen.delete(other);
    for (const other of this.peersOf(id)) node.listeners.leave.forEach((h) => h(other));
    if (!current()) return;
    this.disconnect(id);
    this.cuts = this.cuts.filter((c) => c.a !== id && c.b !== id);
    this.register(node);
  }

  /** A dead link: drops every message between `a` and `b` (on `channel` only, if given) both ways, silently, with no leave. */
  sever(a: PeerId, b: PeerId, channel?: string): void {
    this.cuts.push({ a, b, channel });
  }

  /** Undoes every `sever` between `a` and `b`. A `reconnect` of either does it too. */
  heal(a: PeerId, b: PeerId): void {
    this.cuts = this.cuts.filter((c) => !between(c, a, b));
  }

  /**
   * A link that dies on its own, renew after renew: every connection between `a` and `b` made from now on (at a
   * connect, and at each reconnect of either) carries messages, both ways and on every channel, for
   * `rule(planA, planB)` ms, then drops them silently with no leave. `undefined` removes the rule; a connection
   * already dead stays so until the next one is made.
   */
  lifetime(a: PeerId, b: PeerId, rule: LifetimeRule | undefined): void {
    this.lifetimes = this.lifetimes.filter((l) => !between(l, a, b));
    if (rule) this.lifetimes.push({ a, b, rule });
  }

  /**
   * How `'latest'` messages fare from now on: `script` is asked once per `'latest'` message and receiver the link
   * carries (a severed or dead link drops it first), `nth` counting from 1 again on every pair. `undefined`:
   * `'latest'` messages travel exactly as ordered ones. Ordered messages are never offered to it.
   */
  latest(script: LatestScript | undefined): void {
    this.script = script;
    this.offered.clear();
  }

  peersOf(id: PeerId): PeerId[] {
    return [...this.nodes.keys()].filter((p) => p !== id);
  }

  /** Lifetime, sever and latency rules apply to both classes; the `latest` script to `'latest'` messages only. */
  deliver(from: PeerId, to: PeerId | undefined, channel: string, data: unknown, delivery?: Delivery): void {
    const sender = this.nodes.get(from);
    if (!sender) return;
    const script = delivery === 'latest' ? this.script : undefined;
    const targets = to === undefined ? this.peersOf(from) : [to];
    for (const t of targets) {
      const receiver = this.nodes.get(t);
      if (!receiver || sender.dead.has(receiver) || this.severed(from, t, channel)) continue;
      const fate = script ? script({ from, to: t, channel, data, nth: this.offer(from, t) }) : 0;
      if (fate === 'drop') continue;
      setTimeout(() => {
        // Re-check: either end may have left or reconnected, or the link died, while in flight.
        if (this.nodes.get(from) !== sender || this.nodes.get(t) !== receiver || sender.dead.has(receiver) || this.severed(from, t, channel)) return;
        receiver.node.listeners.dispatch(channel, data, from);
      }, this.latency(from, t) + fate);
    }
  }

  /** Counts one more `'latest'` message offered on the pair `from` → `to`: its `nth`. */
  private offer(from: PeerId, to: PeerId): number {
    let byReceiver = this.offered.get(from);
    if (!byReceiver) {
      byReceiver = new Map();
      this.offered.set(from, byReceiver);
    }
    const nth = (byReceiver.get(to) ?? 0) + 1;
    byReceiver.set(to, nth);
    return nth;
  }

  private register(node: MemoryTransport): void {
    const id = node.selfId;
    const existing = [...this.nodes.values()];
    const mine: Registration = { node, dead: new Set() };
    this.nodes.set(id, mine);
    for (const other of existing) {
      this.age(mine, other);
      other.node.seen.set(id, node.network);
      node.seen.set(other.node.selfId, other.node.network);
      other.node.listeners.join.forEach((h) => h(id));
      node.listeners.join.forEach((h) => h(other.node.selfId));
    }
  }

  /** The connection between `x` and `y` was just made: under a `lifetime` rule, it goes dead when its time is up. */
  private age(x: Registration, y: Registration): void {
    const life = this.lifetimes.find((l) => between(l, x.node.selfId, y.node.selfId));
    if (!life) return;
    const [a, b] = life.a === x.node.selfId ? [x, y] : [y, x];
    const ms = life.rule(a.node.plan, b.node.plan);
    if (ms === Infinity) return;
    setTimeout(() => {
      x.dead.add(y);
      y.dead.add(x);
    }, ms);
  }

  private severed(from: PeerId, to: PeerId, channel: string): boolean {
    return this.cuts.some((c) => between(c, from, to) && (c.channel === undefined || c.channel === channel));
  }
}

export class MemoryTransport implements Transport {
  readonly listeners = new Listeners();
  readonly can: Transport['can'];
  /** The network this node is on, as `facts` reports it. */
  readonly network: NetworkKind;
  /** The network of each peer this node met since its last renew, up or left, kept by the hub: what `facts` can describe. */
  readonly seen = new Map<PeerId, NetworkKind>();
  /** Whether this node has a lossy lane; without one, `'latest'` sends go ordered. */
  private readonly lossy: boolean;
  private current: PathPlan = { relayOnly: false, withholdOwn: false };

  constructor(
    readonly selfId: PeerId,
    private readonly hub: MemoryHub,
    options: MemoryNodeOptions = {},
  ) {
    this.can = { renew: true, relay: true, withholdOwn: true, ...options.can };
    this.network = options.network ?? 'private';
    this.lossy = options.latest ?? true;
  }

  /** The plan in use: what `facts` reports and what a `lifetime` rule is given. */
  get plan(): PathPlan {
    return this.current;
  }

  send(channel: string, data: unknown, to?: PeerId, delivery?: Delivery): void {
    this.hub.deliver(this.selfId, to, channel, data, this.lossy ? delivery : 'ordered');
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
    return this.hub.peersOf(this.selfId);
  }
  use(plan: PathPlan): void {
    this.current = plan;
  }
  /** The hub reconnects the node. */
  renew(): void {
    if (this.can.renew) this.hub.reconnect(this);
  }
  /** Memory has no candidates: the path is what the plan in use asks for, the networks are the nodes' own. */
  async facts(id: PeerId): Promise<LinkFacts | undefined> {
    const remote = this.seen.get(id);
    if (remote === undefined) return undefined;
    return { path: this.current.relayOnly ? 'relay' : 'direct', local: this.network, remote };
  }
  /** Memory connections have no states to change. */
  onLinkChange(_handler: (id: PeerId) => void): () => void {
    return () => {};
  }
  close(): void {
    this.hub.disconnect(this.selfId);
  }
}
