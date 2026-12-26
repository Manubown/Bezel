import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LATEST_MAX_BYTES } from '@mgc/core';
import { defineGame, type DeviceId, type HostContext, type JsonValue, type MatchInfo } from '../src';
import { KEY_MS } from '../src/match';
import { createTestMatch } from '../src/testing';
import { ADAPTERS, matchOf, settle, startMatch, step } from './harness';

const HOST = 'd0';
const PEERS: DeviceId[] = ['d1', 'd2', 'd3'];
const DEVICES: DeviceId[] = [HOST, ...PEERS];
/** Host + 3 Peers: three Tiles in a row and one Controller. */
const MATCH = matchOf({ tiles: ['d0', 'd1', 'd2'], controllers: ['d3'], tickHz: 50 });
/** The same Match as the lobby freezes it for a Game that said `states: 'latest'`. */
const LATEST: MatchInfo = { ...MATCH, states: 'latest' };
/** One fixed step at 50 Hz. */
const STEP_MS = 20;
const LATENCY_MS = 4;

/** The host's count, and padding to make a state as large as a test needs. */
type Count = { n: number; pad?: string };
/** A state a view showed, with its host time. */
type Showed = { state: Count; t: number };

interface CounterRecord {
  host: HostContext<Count, JsonValue> | undefined;
  /** What each view showed, in order: its states, and `pause` for each pause. */
  shown: Map<DeviceId, (Showed | 'pause')[]>;
}

/**
 * A counter Game: its host publishes `{ n }` on its n-th tick while `n ≤ until` (on every tick without it), and each
 * view records what it showed. `states` goes into its manifest as it is.
 */
function counterGame(o: { states?: 'latest'; until?: number; to?: (n: number) => DeviceId | undefined } = {}) {
  const rec: CounterRecord = { host: undefined, shown: new Map() };
  const until = o.until ?? Infinity;
  const game = defineGame<Count, JsonValue>({
    manifest: {
      id: 'mgc.counter',
      name: 'Counter',
      version: '0.0.0',
      tiles: { min: 1, max: 4 },
      controllers: { min: 0, max: 1 },
      players: { min: 0, max: 2 },
      ...(o.states && { states: o.states }),
      host: './counter.js',
      view: './counter.js',
    },
    host(ctx) {
      rec.host = ctx;
      let n = 0;
      return {
        tick() {
          if (++n <= until) ctx.publish({ n }, o.to?.(n));
        },
      };
    },
    view(ctx) {
      const shown: (Showed | 'pause')[] = [];
      rec.shown.set(ctx.deviceId, shown);
      return {
        onState(state, t) {
          shown.push({ state, t });
        },
        onPause() {
          shown.push('pause');
        },
      };
    },
  });
  return { game, rec };
}

/** The states `id`'s view showed, in order. */
const statesOf = (rec: CounterRecord, id: DeviceId): Showed[] => rec.shown.get(id)!.filter((s): s is Showed => s !== 'pause');
const counts = (rec: CounterRecord, id: DeviceId): number[] => statesOf(rec, id).map((s) => s.state.n);
/** `from`, `from + 1`, …, `to`. */
const span = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Each state newer than the one before it, in its count and its host time. */
function expectNeverBack(shown: readonly Showed[], id: DeviceId): void {
  shown.slice(1).forEach((s, i) => {
    expect(s.state.n, id).toBeGreaterThan(shown[i]!.state.n);
    expect(s.t, id).toBeGreaterThan(shown[i]!.t);
  });
}

describe.each(ADAPTERS)('%s', (_name, adapter) => {
  describe('delivery over the in-memory hub: Host + 3 Peers', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('ends every view on the newest state within KEY_MS plus latency after the Host stops publishing, every lossy frame lost', async () => {
      const N = 23;
      const { game, rec } = counterGame({ states: 'latest', until: N });
      const rig = startMatch({ game, match: LATEST, host: HOST, latencyMs: LATENCY_MS, adapter });
      let asked = 0;
      rig.hub.latest(() => {
        asked++;
        return 'drop';
      });
      await settle();
      for (let i = 0; i < N; i++) await step(rig, STEP_MS);

      // The N-th state is the last: it went only the lossy way, and was lost.
      expect(counts(rec, HOST)).toEqual(span(1, N));
      for (const id of PEERS) expect(counts(rec, id).at(-1), id).toBeLessThan(N);

      await settle(KEY_MS + LATENCY_MS);
      expect(asked).toBe(PEERS.length * N);
      for (const id of PEERS) {
        expect(counts(rec, id).at(-1), id).toBe(N);
        expectNeverBack(statesOf(rec, id), id);
      }
    });

    it('never shows an older state after a newer one when lossy frames are delayed unequally', async () => {
      const N = 30;
      const { game, rec } = counterGame({ states: 'latest', until: N });
      const rig = startMatch({ game, match: LATEST, host: HOST, latencyMs: LATENCY_MS, adapter });
      // Every second state takes 50 ms more: it lands after the next two.
      rig.hub.latest(({ nth }) => (nth % 2 === 0 ? 50 : 0));
      await settle();
      for (let i = 0; i < N; i++) await step(rig, STEP_MS);
      await settle(KEY_MS + LATENCY_MS + 50);

      for (const id of PEERS) {
        const shown = statesOf(rec, id);
        expectNeverBack(shown, id);
        expect(shown.at(-1)!.state.n, id).toBe(N);
        // Late states landed after newer ones and were skipped.
        expect(shown.length, id).toBeLessThan(N);
      }
    });

    it('never shows a view an older state for everyone after a newer one for it alone', async () => {
      const N = 6;
      // Even counts go to d1 alone, odd ones to everyone: d1's newest is the 6th, everyone else's the 5th.
      const { game, rec } = counterGame({ states: 'latest', until: N, to: (n) => (n % 2 === 0 ? 'd1' : undefined) });
      const rig = startMatch({ game, match: LATEST, host: HOST, latencyMs: LATENCY_MS, adapter });
      // Every lossy frame is lost but the 6th to d1: it shows its newest state, and the ordered copy of the 5th comes after.
      rig.hub.latest(({ nth }) => (nth === N ? 0 : 'drop'));
      await settle();
      for (let i = 0; i < N; i++) await step(rig, STEP_MS);
      await settle(KEY_MS + LATENCY_MS);

      expect(counts(rec, 'd1')).toEqual([N]);
      for (const id of ['d2', 'd3']) expect(counts(rec, id), id).toEqual([N - 1]);
    });

    it('gives every view the state published right before a pause, its lossy frame lost, ahead of the pause', async () => {
      const { game, rec } = counterGame({ states: 'latest', until: 0 });
      const rig = startMatch({ game, match: LATEST, host: HOST, latencyMs: LATENCY_MS, adapter });
      rig.hub.latest(() => 'drop');
      await settle();
      rec.host!.publish({ n: 1 });
      await settle(KEY_MS + LATENCY_MS);
      rec.host!.publish({ n: 2 });
      await settle();
      for (const id of PEERS) expect(counts(rec, id), id).toEqual([1]);

      rig.devices.get(HOST)!.handle.setPaused({ kind: 'platform' });
      await settle(LATENCY_MS);
      for (const id of DEVICES) expect(rec.shown.get(id)!.map((s) => (s === 'pause' ? s : s.state.n)), id).toEqual([1, 2, 'pause']);
    });

    it('gives every view every state, in order, for a Game that did not say states: latest; the script is never asked', async () => {
      const N = 12;
      const { game, rec } = counterGame();
      const rig = startMatch({ game, match: MATCH, host: HOST, latencyMs: LATENCY_MS, adapter });
      let asked = 0;
      rig.hub.latest(() => {
        asked++;
        return 'drop';
      });
      await settle();
      for (let i = 0; i < N; i++) await step(rig, STEP_MS);
      await settle(LATENCY_MS);

      for (const id of DEVICES) expect(counts(rec, id), id).toEqual(span(1, N));
      expect(asked).toBe(0);
    });

    it(`gets a state above LATEST_MAX_BYTES (${LATEST_MAX_BYTES}) to every view`, async () => {
      const { game, rec } = counterGame({ states: 'latest', until: 0 });
      const rig = startMatch({ game, match: LATEST, host: HOST, latencyMs: LATENCY_MS, adapter });
      rig.hub.latest(() => 'drop');
      await settle();
      rec.host!.publish({ n: 1, pad: 'x'.repeat(LATEST_MAX_BYTES) });
      await settle(KEY_MS + LATENCY_MS);

      for (const id of DEVICES) expect(statesOf(rec, id).map((s) => [s.state.n, s.state.pad?.length]), id).toEqual([[1, LATEST_MAX_BYTES]]);
    });
  });
});

describe('createTestMatch: a ‘latest’ Game’s states, scripted', () => {
  /** Host + 2 Peers: three Tiles in a row. */
  const ROW = matchOf({ tiles: ['d0', 'd1', 'd2'], tickHz: 50 });

  it('drop(deviceId, 2, 4) loses exactly those states for that Device, which still ends on the newest', async () => {
    const { game, rec } = counterGame({ states: 'latest', until: 30 });
    const t = await createTestMatch<Count>({ game, match: ROW });
    await t.tick(10 * STEP_MS);
    t.drop('d1', 2, 4);
    await t.tick(10 * STEP_MS);
    expect(counts(rec, 'd1')).toEqual([...span(1, 11), ...span(15, 20)]);
    for (const id of ['d0', 'd2']) expect(counts(rec, id), id).toEqual(span(1, 20));

    // Every state from now on is lost to d1, the last two included: the ordered copies every KEY_MS bring it the newest.
    t.drop('d1', 1, 10);
    await t.tick(2 * KEY_MS);
    expect(t.state('d1')).toEqual({ n: 30 });
    expect(counts(rec, 'd1').slice(17)).toEqual([29, 30]);
    expectNeverBack(statesOf(rec, 'd1'), 'd1');
  });

  it('stall(deviceId, 400) holds that Device’s view on its last state, then shows the newest', async () => {
    const { game, rec } = counterGame({ states: 'latest' });
    const t = await createTestMatch<Count>({ game, match: ROW });
    await t.tick(5 * STEP_MS);
    t.stall('d2', 400);
    await t.tick(10 * STEP_MS);
    expect(t.state('d2')).toEqual({ n: 5 });
    expect(t.state('d1')).toEqual({ n: 15 });

    await t.tick(10 * STEP_MS);
    expect(t.state('d2')).toEqual({ n: 25 });
    expect(t.state('d1')).toEqual({ n: 25 });
    expectNeverBack(statesOf(rec, 'd2'), 'd2');
  });

  it('drop throws for a Game that did not say states: latest', async () => {
    const { game } = counterGame();
    const t = await createTestMatch<Count>({ game, match: ROW });
    expect(() => t.drop('d1', 1)).toThrow(/states: 'latest'/);
  });
});
