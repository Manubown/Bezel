import type { DeviceId, RosterEntry } from '@mgc/core';
import type { MatchInfo, PauseReason } from '@mgc/sdk';
import type { Notice } from './result';
import { phoneName } from './words';

/**
 * The overlay for `reason` in `match` on the Device `self`. A lost Device is named by the Player
 * who sits at it, if any, else by its phone number in Layout order. `link` is the roster's for that
 * Device: an Asleep one (its page in the background or its screen locked) reads asleep, any other
 * that it lost its connection. The lost Device itself, back before the Host resumes, reads that it
 * is back.
 */
export function describePause(match: MatchInfo, reason: PauseReason, self: DeviceId, link?: RosterEntry['link']): Notice {
  if (reason.kind === 'platform') return { headline: 'Paused', detail: reason.note ?? '' };
  if (reason.deviceId === self) return { headline: 'You’re back', detail: 'the game goes on in a moment' };
  const tile = match.tiles.findIndex((t) => t.deviceId === reason.deviceId);
  const player = match.players.findIndex((p) => !p.bot && p.deviceId === reason.deviceId);
  // By its Tile (`phoneName`), in lower case mid-sentence; a Device on no Tile is the controller.
  const Phone = tile >= 0 ? phoneName(tile, undefined) : 'The controller';
  const phone = Phone.toLowerCase();
  const detail = link === 'asleep' ? `${Phone} is asleep · the game goes on when it is awake again` : `${player < 0 ? 'It' : Phone} lost its connection · the game goes on when it is back`;
  if (player < 0) return { headline: `Waiting for ${phone}`, detail };
  return { headline: `Waiting for ${match.players[player]!.name}`, detail, player };
}
