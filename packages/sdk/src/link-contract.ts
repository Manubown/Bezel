import { defineGame, type Game } from './game';
import type { inProcessLink } from './in-process';
import type { JsonValue, MatchInfo, Sender, Tile } from './types';
import type { Down, LinkFactory, Up } from './wire';

/** A link adapter as `checkLink` takes it: from a game module's load to the factory `runMatch` opens links through. */
export type LinkAdapter = (load: Parameters<typeof inProcessLink>[0]) => LinkFactory;

/** Frames posted in one turn, per direction, for the order laws. */
const N = 8;
/** How often `checkLink` settles for a frame before it calls the frame lost. */
const SETTLES = 50;

/**
 * Checks an adapter against the Link contract with a probe Game; resolves when every law holds, rejects with an Error naming
 * the first broken law. Uses no test framework, so a later adapter can be checked in a real browser. `settle` lets the caller
 * drive time (fake timers) between steps; it defaults to waiting on real timers.
 *
 * The laws, in the order they are checked: asynchronous (no frame handler runs before `post` returns, in either direction),
 * cloned (a frame arrives as a structured clone of what was posted), ordered (frames posted in one turn arrive in post order,
 * each once, in each direction), abrupt close (no Up frame arrives after `close()` returned, even with some in flight), and
 * idempotent close (a second `close()` and a `post` after it do not throw). Where the probe runs in this realm it also reports
 * what only the game side sees; behind an iframe those checks see nothing and the rest still hold.
 */
export async function checkLink(adapter: LinkAdapter, settle: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 10))): Promise<void> {
  const shared: Shared = { posting: false, gamePosting: false };
  const link = await adapter(() => Promise.resolve({ default: probe(shared) }))({ side: 'host' });
  const heard: Up[] = [];
  /** Up frames that arrived after `close()` returned. */
  const late: Up[] = [];
  let closed = false;
  /** Runs on each frame as it arrives, after it was recorded. */
  let onHeard: (f: Up) => void = () => {};
  link.onFrame((f) => {
    if (shared.posting) shared.early ??= 'a frame arrived on the platform end before its post returned';
    if (shared.gamePosting) shared.early ??= 'a frame arrived on the platform end before the game side’s post returned';
    (closed ? late : heard).push(f);
    onHeard(f);
  });
  const post = (f: Down): void => {
    shared.posting = true;
    try {
      link.post(f);
    } finally {
      shared.posting = false;
    }
  };
  const fail = (law: string): never => {
    throw new Error(`Link contract: ${law}`);
  };
  /** A law some handler saw broken on the way. */
  const verify = (): void => {
    if (shared.early) fail(`asynchronous: ${shared.early}`);
  };
  /** Settles until `done`, a bounded number of times; true if it got there. */
  const until = async (done: () => boolean): Promise<boolean> => {
    for (let i = 0; i < SETTLES && !done(); i++) await settle();
    verify();
    return done();
  };
  /** The second argument of every `log` the probe sent under `tag`, in arrival order, as JSON. */
  const logs = (tag: string): string[] => heard.flatMap((f) => (f.t === 'log' && f.args[0] === tag ? [JSON.stringify(f.args[1] ?? null)] : []));

  try {
    // Opened as the platform opens a link: `ready`, then `init`, answered by `handlers`.
    if (!(await until(() => heard.some((f) => f.t === 'ready')))) fail('ordered: the game side’s ready frame never arrived');
    post({ v: 1, t: 'init', side: 'host', match: MATCH, holders: [], clock: { epochOffset: 0, sentAt: 0 } });
    if (!(await until(() => heard.some((f) => f.t === 'handlers')))) fail('ordered: the init frame was never answered');

    // Asynchronous: the probe hears `late` after `post` returned, and posts its answer outside a handler, straight to its port.
    post(msg({ op: 'late' }));
    if (!(await until(() => logs('late').length > 0))) fail('ordered: a frame the game side posted outside a handler never arrived');

    // Cloned: what changes after a post returned does not travel, and NaN survives both ways, as a structured clone keeps it.
    const body = { k: 'sent' };
    const sent: Command = { op: 'echo', body };
    post(msg(sent));
    body.k = 'changed';
    post({ v: 1, t: 'timer', tag: 'nan', now: Number.NaN });
    if (!(await until(() => logs('echo').length > 0 && heard.some((f) => f.t === 'timer')))) fail('ordered: an echoed frame never arrived');
    const back = heard.find((f): f is Extract<Up, { t: 'timer' }> => f.t === 'timer');
    if (shared.got === sent) fail('cloned: the game side got the very object the platform posted');
    if (logs('echo')[0] !== '{"k":"sent"}') fail('cloned: a Down frame changed after post returned');
    if (logs('late')[0] !== '{"k":"sent"}') fail('cloned: an Up frame changed after the game side’s post returned');
    if (!Number.isNaN(back?.delayMs)) fail(`cloned: NaN came back as ${String(back?.delayMs)}, where a structured clone keeps it`);

    // Ordered: N frames down in one turn, each echoed as it is heard, and N frames up in one turn.
    for (let i = 0; i < N; i++) post(msg({ op: 'seq', i }));
    post(msg({ op: 'burst', tag: 'burst', n: N }));
    await until(() => logs('seq').length >= N && logs('burst').length >= N);
    // A frame delivered twice would be here by now.
    await settle();
    verify();
    const order = Array.from({ length: N }, (_, i) => String(i));
    if (logs('seq').join() !== order.join()) fail(`ordered: ${N} frames posted to the game side in one turn arrived as [${logs('seq').join()}]`);
    if (logs('burst').join() !== order.join()) fail(`ordered: ${N} frames the game side posted in one turn arrived as [${logs('burst').join()}]`);

    // Abrupt close: closed as the first of N frames the game side posted in one turn arrives; the rest are in flight.
    onHeard = (f) => {
      if (closed || f.t !== 'log' || f.args[0] !== 'last') return;
      link.close();
      closed = true;
    };
    post(msg({ op: 'burst', tag: 'last', n: N }));
    if (!(await until(() => closed))) fail('ordered: a frame the game side posted never arrived');
    for (let i = 0; i < 3; i++) await settle();
    verify();
    if (late.length > 0) fail(`abrupt close: ${late.length} Up frame(s) arrived after close() returned`);

    // Idempotent close: neither throws, and still nothing arrives.
    const survives = (what: string, run: () => void): void => {
      try {
        run();
      } catch (e) {
        fail(`idempotent close: ${what} threw: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    survives('a second close()', () => link.close());
    survives('a post after close()', () => post(msg({ op: 'echo', body: 'after close' })));
    for (let i = 0; i < 3; i++) await settle();
    verify();
    if (late.length > 0) fail(`abrupt close: ${late.length} Up frame(s) arrived after close() returned`);
  } finally {
    if (!closed) link.close();
  }
}

/** What the platform end and the probe Game share when the probe runs in this realm (behind an iframe it runs elsewhere and leaves this as it was). */
interface Shared {
  /** The platform end is inside `post`. */
  posting: boolean;
  /** The probe is inside a post that goes straight to its port. */
  gamePosting: boolean;
  /** How the asynchronous law broke, first seen. */
  early?: string;
  /** The last `msg` the probe's host heard, as it got it. */
  got?: JsonValue;
}

/** What the platform asks of the probe, as a `msg`. Every answer is a `log` with the tag first. */
type Command =
  /** `['echo', body]`. */
  | { op: 'echo'; body: JsonValue }
  /** `['seq', i]`. */
  | { op: 'seq'; i: number }
  /** `[tag, 0]` … `[tag, n − 1]`, posted in one turn. */
  | { op: 'burst'; tag: string; n: number }
  /** After this handler returned: `['late', { k: 'sent' }]` straight to the port, then `k` changes. */
  | { op: 'late' };

const TILE: Tile = { deviceId: 'probe', x: 0, y: 0, w: 70, h: 150, rot: 0 };

const MATCH: MatchInfo = {
  matchId: 'link-contract',
  seed: 1,
  tickHz: 0,
  players: [],
  devices: [{ deviceId: 'probe', role: 'tile', name: 'Probe', tile: TILE, screenMm: { x: TILE.w, y: TILE.h } }],
  tiles: [TILE],
  bounds: { x: 0, y: 0, w: TILE.w, h: TILE.h },
};

const FROM: Sender = { deviceId: 'probe', role: 'tile' };

const msg = (c: Command): Down => ({ v: 1, t: 'msg', msg: c, from: FROM });

/** An event-driven host that answers every `Command`, and an `onTimer(tag, now)` that arms `tag` with `now` as its delay: a round trip for a number JSON cannot carry. */
function probe(shared: Shared): Game {
  const heard = (): void => {
    if (shared.posting) shared.early ??= 'the game side heard a frame before the platform’s post returned';
  };
  return defineGame<JsonValue, JsonValue>({
    manifest: {
      id: 'mgc.link-probe',
      name: 'Link probe',
      version: '0.0.0',
      tiles: { min: 1, max: 1 },
      controllers: { min: 0, max: 0 },
      players: { min: 0, max: 0 },
      host: './probe.js',
      view: './probe.js',
    },
    host(ctx) {
      heard();
      return {
        onMessage(m) {
          heard();
          shared.got = m;
          const c = m as Command;
          if (c.op === 'echo') ctx.log('echo', c.body);
          else if (c.op === 'seq') ctx.log('seq', c.i);
          else if (c.op === 'burst') for (let i = 0; i < c.n; i++) ctx.log(c.tag, i);
          else {
            // Outside a handler nothing holds a post back: it reaches the port while this runs.
            queueMicrotask(() => {
              const late = { k: 'sent' };
              shared.gamePosting = true;
              ctx.log('late', late);
              shared.gamePosting = false;
              late.k = 'changed';
            });
          }
        },
        onTimer(tag, now) {
          heard();
          ctx.timer(tag, now);
        },
      };
    },
    view: () => ({}),
  });
}
