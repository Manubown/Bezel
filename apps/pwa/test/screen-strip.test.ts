import type { RosterEntry } from '@mgc/core';
import type { Layout } from '@mgc/layout';
import type { MatchInfo, Player } from '@mgc/sdk';
import { describe, expect, it } from 'vitest';
import type { DeviceProfile } from '../src/profile';
import type { Moment } from '../src/screen';
import { describeStrip } from '../src/screen/strip';
import { device, moment, type MomentParts } from './moment';

/** This phone, its clock measured against the Host's. */
const ME: RosterEntry = { ...device('me'), sync: { synced: true, rtt: 12.34, offset: -5 } };
/** `syncStats` of `ME`'s clock. */
const CLOCK = '12.3 ms · Δ-5.0 ms';
const NO_WAKE_LOCK = 'this phone cannot keep its screen on: touch it now and then';
const SLEEPY: Partial<DeviceProfile> = { can: { wakeLock: false, audioSession: false, orientationLock: false } };

/** A Peer `me` at table ABCD, its Host `host`; in its Session unless `parts` say otherwise. */
function peer(parts: MomentParts = {}): Moment {
  return moment({ role: 'peer', self: 'me', code: 'ABCD', status: 'ready', health: { since: 0, wasIn: true }, roster: [device('host'), ME], ...parts });
}

/** A Layout of the Tiles `ids`, in that order. */
function row(...ids: string[]): Layout {
  return { template: 'row', devices: ids.map((id, i) => ({ id, x: i * 70, y: 0, w: 65, h: 140, rot: 0 })), bounds: { x: 0, y: 0, w: ids.length * 70, h: 140 } };
}

/** A frozen Match on the Tiles `ids`. */
function match(...ids: string[]): MatchInfo {
  return {
    matchId: 'm1',
    seed: 1,
    tickHz: 60,
    players: [],
    devices: ids.map((deviceId) => ({ deviceId, role: 'tile', name: deviceId, screenMm: { x: 65, y: 140 } })),
    tiles: [],
    bounds: { x: 0, y: 0, w: 0, h: 0 },
  };
}

/** A Controller in the lobby. */
const CONTROLLER: MomentParts = { lobby: { roleOf: () => 'controller' } };
/** The three lobby states: a Controller, a Tile, in but not placed. */
const LOBBY_STATES: readonly MomentParts[] = [CONTROLLER, { lobby: { layout: row('host', 'me') } }, {}];

describe('A Peer’s strip while it joins (`describeJoin`)', () => {
  it('finding the table: no dot yet, the code, and to keep the first phone’s screen on; Maker mode: the makers’ words and this phone’s clock', () => {
    const joining: MomentParts = { status: 'searching', health: { since: 0, wasIn: false } };
    expect(describeStrip(peer(joining))).toMatchObject({ dot: 'off', line: 'Finding table ABCD…', meta: [{ text: 'keep the first phone’s screen on' }] });
    expect(describeStrip(peer({ ...joining, maker: true }))).toMatchObject({ dot: 'off', line: 'Finding table ABCD…', meta: [{ text: 'looking for the host' }, { text: CLOCK }] });
  });

  it('connecting, while syncing or after a failed attempt: on its way, nothing under the line for players', () => {
    for (const status of ['syncing', 'reconnecting'] as const) {
      expect(describeStrip(peer({ status, health: { since: 0, wasIn: false } }))).toMatchObject({ dot: 'wait', line: 'Connecting…', meta: [] });
    }
    expect(describeStrip(peer({ status: 'syncing', health: { since: 0, wasIn: false }, maker: true })).meta).toEqual([{ text: 'syncing clocks · measuring the offset to the host' }, { text: CLOCK }]);
  });

  it('lost and reconnecting, whatever the attempts in between: a warning', () => {
    for (const status of ['searching', 'syncing', 'reconnecting'] as const) {
      expect(describeStrip(peer({ status, health: { since: 0, wasIn: true } }))).toMatchObject({ dot: 'warn', line: 'Lost the table. Reconnecting…', meta: [] });
    }
    expect(describeStrip(peer({ status: 'reconnecting', health: { since: 0, wasIn: true }, maker: true })).meta).toEqual([{ text: 'reconnecting to the host · the connection dropped' }, { text: CLOCK }]);
  });

  it('ended: a warning, and to scan the first phone’s code again', () => {
    for (const wasIn of [false, true]) {
      expect(describeStrip(peer({ status: 'ended', health: { since: 0, wasIn } }))).toMatchObject({ dot: 'warn', line: 'Lost the table', meta: [{ text: 'scan the first phone’s code again' }] });
    }
    expect(describeStrip(peer({ status: 'ended', roster: [], maker: true })).meta).toEqual([{ text: 'the Session ended · this connection cannot be made again' }, { text: '—' }]);
  });

  it('the help card’s time is not the strip’s: its words stay the same as the wait grows, and it sets no `again`', () => {
    const early = describeStrip(peer({ status: 'searching', health: { since: 0, wasIn: false }, now: 1000 }));
    const late = describeStrip(peer({ status: 'searching', health: { since: 0, wasIn: false }, now: 60000 }));
    expect(late).toEqual(early);
    expect(early.again).toBeUndefined();
  });
});

describe('A Peer’s strip once it is in', () => {
  it('a game this phone is not in: on its way, it joins the next one; Maker mode adds its clock', () => {
    const on: MomentParts = { lobby: { match: match('host', 'other'), layout: row('host', 'me') } };
    expect(describeStrip(peer(on))).toMatchObject({ dot: 'wait', line: 'A game is on', meta: [{ text: 'you join the next one' }] });
    expect(describeStrip(peer({ ...on, maker: true })).meta).toEqual([{ text: 'you join the next one' }, { text: CLOCK }]);
  });

  it('a Controller: to hold this phone in hand', () => {
    expect(describeStrip(peer(CONTROLLER))).toMatchObject({ dot: 'ok', line: 'Controller', meta: [{ text: 'hold this phone in hand' }] });
    expect(describeStrip(peer({ ...CONTROLLER, maker: true })).meta).toEqual([{ text: 'hold this phone in hand' }, { text: CLOCK }]);
  });

  it('a Tile: its place among the Tiles, and the name of the Player at it in that Player’s colour (their place in the lobby’s Players)', () => {
    const players: Player[] = [
      { playerId: 'p1', name: 'Ann', deviceId: 'host' },
      { playerId: 'p2', name: 'Bo', deviceId: 'me' },
    ];
    expect(describeStrip(peer({ lobby: { layout: row('host', 'me', 'third'), players } }))).toMatchObject({ dot: 'ok', line: 'Phone 2 of 3', meta: [{ text: 'Bo', player: 1 }] });
    expect(describeStrip(peer({ lobby: { layout: row('host', 'me', 'third'), players }, maker: true })).meta).toEqual([{ text: 'Bo', player: 1 }, { text: CLOCK }]);
    expect(describeStrip(peer({ lobby: { layout: row('host', 'third', 'me'), players: [players[0]!] } }))).toMatchObject({ line: 'Phone 3 of 3', meta: [] });
  });

  it('in but not placed: waiting for the first phone; Maker mode: synced, waiting for an arrangement, and its clock', () => {
    expect(describeStrip(peer())).toMatchObject({ dot: 'ok', line: 'You’re in', meta: [{ text: 'waiting for the first phone' }] });
    expect(describeStrip(peer({ lobby: { layout: row('host', 'other') } }))).toMatchObject({ line: 'You’re in' });
    expect(describeStrip(peer({ maker: true })).meta).toEqual([{ text: 'synced · waiting for arrangement' }, { text: CLOCK }]);
  });

  it('Maker mode without this phone in the roster: a dash for the clock', () => {
    expect(describeStrip(peer({ maker: true, roster: [device('host')] })).meta).toEqual([{ text: 'synced · waiting for arrangement' }, { text: '—' }]);
  });

  it('NEW: in the lobby, a phone that cannot keep its screen on is told to touch it now and then, before a maker’s clock', () => {
    for (const parts of LOBBY_STATES) {
      expect(describeStrip(peer(parts)).meta).not.toContainEqual({ text: NO_WAKE_LOCK });
      expect(describeStrip(peer({ ...parts, profile: SLEEPY })).meta.at(-1)).toEqual({ text: NO_WAKE_LOCK });
      expect(describeStrip(peer({ ...parts, profile: SLEEPY, maker: true })).meta.slice(-2)).toEqual([{ text: NO_WAKE_LOCK }, { text: CLOCK }]);
    }
    expect(describeStrip(peer({ lobby: { layout: row('host', 'me'), players: [{ playerId: 'p', name: 'Bo', deviceId: 'me' }] }, profile: SLEEPY })).meta).toEqual([
      { text: 'Bo', player: 0 },
      { text: NO_WAKE_LOCK },
    ]);
  });

  it('NEW: not while it joins, nor while a game it is not in is on', () => {
    for (const status of ['searching', 'syncing', 'reconnecting', 'ended'] as const) {
      expect(describeStrip(peer({ status, profile: SLEEPY })).meta).not.toContainEqual({ text: NO_WAKE_LOCK });
    }
    expect(describeStrip(peer({ lobby: { match: match('host') }, profile: SLEEPY })).meta).not.toContainEqual({ text: NO_WAKE_LOCK });
  });
});

describe('The strip itself', () => {
  it('hidden while a Match runs here: the screen is the Game’s', () => {
    expect(describeStrip(peer({ play: { running: true }, lobby: { match: match('host', 'me'), layout: row('host', 'me') } })).hidden).toBe(true);
    expect(describeStrip(peer()).hidden).toBe(false);
    expect(describeStrip(peer({ status: 'reconnecting' })).hidden).toBe(false);
  });

  it('the sound switch: pressed while this phone plays sound; a tap turns it the other way', () => {
    expect(describeStrip(peer({ sound: true })).sound).toEqual({ label: 'Sound', act: { do: 'sound', on: false }, pressed: true });
    expect(describeStrip(peer({ sound: false })).sound).toEqual({ label: 'Sound', act: { do: 'sound', on: true }, pressed: false });
  });

  it('the session log’s export only in Maker mode', () => {
    expect(describeStrip(peer()).log).toBeUndefined();
    expect(describeStrip(peer({ maker: true })).log).toEqual({ label: 'Log', act: { do: 'export-log' } });
  });
});
