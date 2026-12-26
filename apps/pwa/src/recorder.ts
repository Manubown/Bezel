import type { PageLife, Session, Transport } from '@mgc/core';
import type { DeviceProfile } from './profile';

/**
 * The session recorder: one JSON line per event, kept across reloads in
 * IndexedDB (a ring of `maxLines`), exported as a `.txt` of NDJSON. Every
 * line is `{ t, w, k, ...data }`: `t` shared time (ms, the Host's clock; the
 * local clock until synced), `w` wall time (ms since the epoch), `k` the kind.
 * The first line of an export is an `export` summary.
 */
export interface Recorder {
  /** One event. `data` must be JSON. */
  log(kind: string, data?: Record<string, unknown>): void;
  /**
   * Counts every frame and byte that crosses `inner` per channel in each direction, for the `tick` line's `tx` and `rx`;
   * the `tick` line's `peers` is `inner`'s connections. A `'latest'` send counts in `tx` under `<channel>~latest`, apart
   * from the ordered ones; `rx` cannot tell them apart (a receiver never knows which lane carried a message). Every
   * other member of the port, and the send's delivery, passes through unchanged.
   */
  counting(inner: Transport): Transport;
  /**
   * One line per event of `session`, under the event's kind with its fields: `peer-join`/`peer-leave` (`peer`, `peers`,
   * `afterMs`), `link` (`deviceId`, `link`), `clock` (`q`, `rtt`, `offset`), `renew` (`cause`, `failures`), `relay`
   * (`relayOnly`, `failures`), `withhold` (`failures`), `ended` (`why`). A `path` event is an `ice` line: `peer`, `event`
   * (when it was taken: `join`, `change`, `settled`, `weak`, `lost`, `leave`), `host`, what carries the connection
   * (`path`, `local`, `remote`, `rtt`) and the transport's whole snapshot of it (connection/ICE states, which side
   * offered, the selected candidate pair and the others, the data channel). Returns the stop.
   */
  follow(session: Pick<Session, 'onEvent'>): () => void;
  /**
   * One state frame of Match `matchId` reached this Device: `at` is the shared time the Host published it.
   * Summed into the next `tick` line as `state`.
   */
  state(matchId: string, at: number): void;
  /**
   * Starts the per-second `tick` line (frame rate, page hidden, wake lock held, the wrapped transport's connections as
   * `peers`, wire totals, and in a second with state frames their `state`: `n` arrivals, `gap` the longest time between
   * two consecutive arrivals of one Match ending in this second, `ageMin`/`ageAvg`/`ageMax` how old they were on arrival,
   * all in ms of shared time), the `visibility` line on each change of `page`, the `viewport` line from `profile` (its
   * visible `width` and `height`, `inner`, `dpr`) at the start and on each change of them, and the page's errors; returns
   * the stop.
   */
  observe(): () => void;
  /** The whole log as NDJSON text, summary line first. */
  text(): Promise<string>;
  /** Shares the log as a `.txt` where the browser can (phones), else downloads it. */
  export(): Promise<void>;
  /** Drops every line, stored and pending. */
  clear(): Promise<void>;
  /** Lines written so far (stored + pending), for the HUD. */
  count(): Promise<number>;
}

export interface RecorderOptions {
  /** Shared time; the Session's clock once there is one. */
  now(): number;
  /** This Device, for the summary line. */
  deviceId: string;
  role: 'host' | 'peer';
  code: string;
  /** Where lines live; default IndexedDB. */
  store?: LineStore;
  /** Default 20 000 (~3 MB). */
  maxLines?: number;
  /** Wall clock; default `Date.now`. */
  wall?(): number;
  /** The window whose frames and errors `observe` watches; default the global one. */
  win?: Window;
  /** Whether the page holds a screen wake lock now, for the `tick` line; default never. */
  awake?(): boolean;
  /** The page's life (`page.ts`), for the `visibility` line and the `tick` line's `hidden`; default awake for good. */
  page?: PageLife;
  /** The Device profile (`profile.ts`), for the `viewport` line; default none, and no `viewport` line. */
  profile?: { readonly now: Viewport; onChange(fn: (next: Viewport, prev: Viewport) => void): () => void };
  /** How often pending lines are written and the `tick` line goes out, ms; default 1000. */
  flushMs?: number;
}

/** What the `viewport` line reads of the Device profile. */
type Viewport = Pick<DeviceProfile, 'viewport' | 'inner' | 'dpr'>;

/** Append-only line storage; `trim` keeps the newest `max`. */
export interface LineStore {
  append(lines: readonly string[]): Promise<void>;
  all(): Promise<string[]>;
  clear(): Promise<void>;
  trim(max: number): Promise<void>;
}

const DEFAULT_MAX_LINES = 20_000;

export function createRecorder(o: RecorderOptions): Recorder {
  const wall = o.wall ?? Date.now;
  // One database per Device: several tabs of one origin (a desktop smoke) each keep their own log.
  const store = o.store ?? indexedDbStore(`mgc-log-${o.deviceId}`);
  const maxLines = o.maxLines ?? DEFAULT_MAX_LINES;
  const flushMs = o.flushMs ?? 1000;
  let pending: string[] = [];
  let flushing: Promise<void> = Promise.resolve();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  const flush = (): Promise<void> => {
    if (pending.length === 0) return flushing;
    const lines = pending;
    pending = [];
    flushing = flushing.then(() => store.append(lines)).then(() => store.trim(maxLines)).catch(() => {});
    return flushing;
  };
  const line = (kind: string, data: Record<string, unknown> = {}): void => {
    // `t`, `w`, `k` are the line's own; a data key of that name is kept under `data.<key>`.
    const { t, w, k, ...rest } = data;
    const clash = t !== undefined || w !== undefined || k !== undefined;
    pending.push(JSON.stringify({ t: Math.round(o.now() * 10) / 10, w: wall(), k: kind, ...rest, ...(clash && { data: { t, w, k } }) }));
    if (pending.length > maxLines) pending = pending.slice(-maxLines);
    flushTimer ??= setTimeout(() => {
      flushTimer = undefined;
      void flush();
    }, flushMs);
  };

  // Wire totals since the last tick: per direction, per channel, frames and bytes.
  type Totals = Record<string, { n: number; b: number }>;
  let tx: Totals = {};
  let rx: Totals = {};
  const count = (totals: Totals, channel: string, data: unknown): void => {
    const bytes = JSON.stringify(data)?.length ?? 0;
    const t = (totals[channel] ??= { n: 0, b: 0 });
    t.n++;
    t.b += bytes;
  };
  /**
   * State frames since the last tick: how many, the longest gap before one, and their ages on arrival (`o.now()` minus
   * the Host's publish time); none in a second without one.
   */
  let states: { n: number; gap: number; ageMin: number; ageSum: number; ageMax: number } | undefined;
  /** The latest state frame's Match and arrival (`o.now()`), kept across ticks: a silence of several seconds shows as one gap. */
  let lastMatch: string | undefined;
  let lastArrival = 0;
  const tenth = (ms: number): number => Math.round(ms * 10) / 10;
  /** The transport `counting` wraps: how many connections it holds goes on each `tick` line. */
  let wrapped: Transport | undefined;

  const recorder: Recorder = {
    log: line,

    counting(inner) {
      wrapped = inner;
      return {
        get selfId() {
          return inner.selfId;
        },
        get can() {
          return inner.can;
        },
        send(channel, data, to, delivery) {
          count(tx, delivery === 'latest' ? `${channel}~latest` : channel, data);
          inner.send(channel, data, to, delivery);
        },
        onMessage(channel, handler) {
          return inner.onMessage(channel, (data, from) => {
            count(rx, channel, data);
            handler(data, from);
          });
        },
        onPeerJoin: (h) => inner.onPeerJoin(h),
        onPeerLeave: (h) => inner.onPeerLeave(h),
        peers: () => inner.peers(),
        use: (plan) => inner.use(plan),
        renew: () => inner.renew(),
        facts: (id) => inner.facts(id),
        onLinkChange: (h) => inner.onLinkChange(h),
        close: () => inner.close(),
      };
    },

    follow(session) {
      return session.onEvent((e) => {
        switch (e.kind) {
          case 'path': {
            // Under the kind it always had: the log's readers look for `ice` lines.
            const { path, local, remote, rtt, detail } = e.facts;
            line('ice', { peer: e.peer, event: e.at, host: e.host, path, local, remote, rtt, ...detail });
            return;
          }
          case 'clock':
            line('clock', { q: e.q, rtt: Math.round(e.rtt * 100) / 100, offset: Math.round(e.offset * 100) / 100 });
            return;
          default: {
            const { kind, ...data } = e;
            line(kind, data);
          }
        }
      });
    },

    state(matchId, at) {
      const now = o.now();
      const age = now - at;
      // The first state of a Match has no predecessor: a Match other than the previous arrival's starts without a gap.
      const gap = matchId === lastMatch ? now - lastArrival : 0;
      lastMatch = matchId;
      lastArrival = now;
      const s = (states ??= { n: 0, gap: 0, ageMin: age, ageSum: 0, ageMax: age });
      s.n++;
      s.gap = Math.max(s.gap, gap);
      s.ageMin = Math.min(s.ageMin, age);
      s.ageSum += age;
      s.ageMax = Math.max(s.ageMax, age);
    },

    observe() {
      const win = o.win ?? window;
      const { page, profile } = o;
      let frames = 0;
      let raf = 0;
      const paint = (): void => {
        frames++;
        raf = win.requestAnimationFrame(paint);
      };
      raf = win.requestAnimationFrame(paint);
      let last = wall();
      const tick = setInterval(() => {
        const now = wall();
        const fps = Math.round((frames * 1000) / Math.max(1, now - last));
        frames = 0;
        last = now;
        // `peers`: WebRTC connections this page holds, Host and Peer alike; above 1 on a Peer, the transport's mesh (connectivity-1 D6).
        // `state`: only in a second in which state frames arrived.
        line('tick', {
          fps,
          hidden: page?.asleep ?? false,
          wake: o.awake?.() ?? false,
          ...(wrapped && { peers: wrapped.peers().length }),
          ...(Object.keys(tx).length > 0 && { tx }),
          ...(Object.keys(rx).length > 0 && { rx }),
          ...(states && { state: { n: states.n, gap: tenth(states.gap), ageMin: tenth(states.ageMin), ageAvg: tenth(states.ageSum / states.n), ageMax: tenth(states.ageMax) } }),
        });
        tx = {};
        rx = {};
        states = undefined;
      }, flushMs);
      const onViewport = ({ viewport: { width, height }, inner, dpr }: Viewport): void => line('viewport', { width, height, inner, dpr });
      const onError = (e: ErrorEvent): void => line('error', { message: e.message, source: e.filename, line: e.lineno, stack: e.error instanceof Error ? e.error.stack : undefined });
      const onRejection = (e: PromiseRejectionEvent): void => line('error', { message: String(e.reason instanceof Error ? e.reason.message : e.reason), stack: e.reason instanceof Error ? e.reason.stack : undefined });
      // Trystero reports what it drops or kicks only here ("no peer with id … found", "peer error: …").
      const con = console;
      const { warn, error } = con;
      const relay = (level: 'warn' | 'error', orig: (...args: unknown[]) => void) => (...args: unknown[]): void => {
        orig.apply(con, args);
        const message = args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' ');
        line('console', { level, message: message.slice(0, 600) });
      };
      con.warn = relay('warn', warn);
      con.error = relay('error', error);
      // A page falling asleep may never wake (closed, or dropped from the back/forward cache): what is pending is stored
      // now, once everyone who hears of the sleep has written its lines (the Session's own come after this one).
      const offPage = page?.onChange((asleep) => {
        line('visibility', { hidden: asleep });
        if (asleep) queueMicrotask(() => void flush());
      });
      const offProfile = profile?.onChange((next, prev) => {
        const { viewport, inner } = prev;
        if (next.viewport.width !== viewport.width || next.viewport.height !== viewport.height || next.inner.width !== inner.width || next.inner.height !== inner.height || next.dpr !== prev.dpr) onViewport(next);
      });
      win.addEventListener('error', onError);
      win.addEventListener('unhandledrejection', onRejection);
      if (profile) onViewport(profile.now);
      return () => {
        win.cancelAnimationFrame(raf);
        clearInterval(tick);
        offPage?.();
        offProfile?.();
        win.removeEventListener('error', onError);
        win.removeEventListener('unhandledrejection', onRejection);
        con.warn = warn;
        con.error = error;
      };
    },

    async text() {
      await flush();
      const lines = await store.all();
      const first = lines[0] ? (JSON.parse(lines[0]) as { w?: number }).w : undefined;
      const summary = JSON.stringify({ t: Math.round(o.now() * 10) / 10, w: wall(), k: 'export', deviceId: o.deviceId, role: o.role, code: o.code, lines: lines.length, since: first ?? null });
      return [summary, ...lines].join('\n') + '\n';
    },

    async export() {
      const text = await recorder.text();
      const stamp = new Date(wall()).toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const name = `mgc-${o.code}-${o.role}-${stamp}.txt`;
      const file = new File([text], name, { type: 'text/plain' });
      const nav = navigator as Navigator & { canShare?(data: ShareData): boolean };
      if (nav.canShare?.({ files: [file] })) {
        try {
          // No `title`: iOS hands it to some share targets as a text item of its own, which they save as "Text.txt".
          await nav.share({ files: [file] });
          return;
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') return; // the user closed the share sheet
        }
      }
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },

    async clear() {
      pending = [];
      await flushing.catch(() => {});
      await store.clear();
    },

    async count() {
      return (await store.all()).length + pending.length;
    },
  };
  return recorder;
}

/** Lines in memory; for tests. */
export function memoryStore(): LineStore {
  let lines: string[] = [];
  return {
    append: async (more) => void lines.push(...more),
    all: async () => [...lines],
    clear: async () => void (lines = []),
    trim: async (max) => void (lines = lines.slice(-max)),
  };
}

const STORE = 'lines';

/** Lines in IndexedDB database `name`, autoIncrement keys: insertion order is key order. */
export function indexedDbStore(name: string): LineStore {
  let db: Promise<IDBDatabase> | undefined;
  const open = (): Promise<IDBDatabase> =>
    (db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const done = (tx: IDBTransaction): Promise<void> =>
    new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  const request = <T>(r: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  return {
    async append(lines) {
      const tx = (await open()).transaction(STORE, 'readwrite');
      const s = tx.objectStore(STORE);
      for (const l of lines) s.add(l);
      await done(tx);
    },
    async all() {
      const tx = (await open()).transaction(STORE, 'readonly');
      return request(tx.objectStore(STORE).getAll()) as Promise<string[]>;
    },
    async clear() {
      const tx = (await open()).transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      await done(tx);
    },
    async trim(max) {
      const tx = (await open()).transaction(STORE, 'readwrite');
      const s = tx.objectStore(STORE);
      const n = await request(s.count());
      if (n <= max) return;
      // The oldest `n - max` keys come first; one range delete covers them.
      const keys = await request(s.getAllKeys(undefined, n - max));
      const last = keys[keys.length - 1];
      if (last !== undefined) s.delete(IDBKeyRange.upperBound(last));
      await done(tx);
    },
  };
}
