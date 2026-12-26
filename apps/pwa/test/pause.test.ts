import { describe, expect, it } from 'vitest';
import type { DeviceId } from '@mgc/core';
import type { MatchInfo, PauseReason, Tile } from '@mgc/sdk';
import { describePause } from '../src/pause';

const tiles: Tile[] = ['d0', 'd1', 'd2'].map((deviceId, i) => ({ deviceId, x: i * 69, y: 0, w: 65, h: 140, rot: 0 }));
/** d0 hosts; d0–d2 are the Match's Tiles. */
const MATCH: MatchInfo = {
  matchId: 'match-1',
  seed: 1,
  tickHz: 60,
  players: [
    { playerId: 'p-ann', name: 'Ann' },
    { playerId: 'p-bo', name: 'Bo', deviceId: 'd2' },
  ],
  devices: tiles.map((tile) => ({ deviceId: tile.deviceId, role: 'tile', name: `phone ${tile.deviceId}`, tile, screenMm: { x: 65, y: 140 } })),
  tiles,
  bounds: { x: 0, y: 0, w: 203, h: 140 },
};
const lost = (deviceId: DeviceId): PauseReason => ({ kind: 'device-lost', deviceId });

describe('describePause: the pause notice in the words players read', () => {
  it('names a lost Device by the Player who sits at it, with their place in the Player list for their colour, else by its phone number', () => {
    expect(describePause(MATCH, lost('d2'), 'd0')).toEqual({ headline: 'Waiting for Bo', detail: 'Phone 3 lost its connection · the game goes on when it is back', player: 1 });
    expect(describePause(MATCH, lost('d1'), 'd0')).toEqual({ headline: 'Waiting for phone 2', detail: 'It lost its connection · the game goes on when it is back' });
    expect(describePause(MATCH, { kind: 'platform', note: 'Host paused' }, 'd0')).toEqual({ headline: 'Paused', detail: 'Host paused' });
  });

  it('names a Device that is asleep as asleep, not as lost: its Player’s, one with a Tile and no Player, a controller', () => {
    expect(describePause(MATCH, lost('d2'), 'd0', 'asleep')).toEqual({ headline: 'Waiting for Bo', detail: 'Phone 3 is asleep · the game goes on when it is awake again', player: 1 });
    expect(describePause(MATCH, lost('d1'), 'd0', 'asleep')).toEqual({ headline: 'Waiting for phone 2', detail: 'Phone 2 is asleep · the game goes on when it is awake again' });
    const held: MatchInfo = { ...MATCH, players: [...MATCH.players, { playerId: 'p-cy', name: 'Cy', deviceId: 'd3' }] };
    expect(describePause(held, lost('d3'), 'd0', 'asleep')).toEqual({ headline: 'Waiting for Cy', detail: 'The controller is asleep · the game goes on when it is awake again', player: 2 });
    expect(describePause(MATCH, lost('d3'), 'd0', 'asleep')).toEqual({ headline: 'Waiting for the controller', detail: 'The controller is asleep · the game goes on when it is awake again' });
    // Gone for good: as without a link.
    expect(describePause(MATCH, lost('d2'), 'd0', 'lost')).toEqual({ headline: 'Waiting for Bo', detail: 'Phone 3 lost its connection · the game goes on when it is back', player: 1 });
  });

  it('the lost Device itself, back and waiting for the resume, reads that it is back (spec D9)', () => {
    expect(describePause(MATCH, lost('d2'), 'd2')).toEqual({ headline: 'You’re back', detail: 'the game goes on in a moment' });
    // Another phone it waits for is still named on this one.
    expect(describePause(MATCH, lost('d1'), 'd2')).toEqual({ headline: 'Waiting for phone 2', detail: 'It lost its connection · the game goes on when it is back' });
  });
});
