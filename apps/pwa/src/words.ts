import type { RosterEntry } from '@mgc/core';
import type { Range } from '@mgc/sdk';
import type { Refusal, Seat } from './lobby';
import type { Dot } from './screen';

type Counted = Extract<Refusal, { why: 'count' }>['of'];

/** What a refusal counts, one and many, in the words players read: a Tile is a phone on the table, a Controller one in hand. */
const NOUNS: Readonly<Record<Counted, readonly [one: string, many: string]>> = {
  tiles: ['phone on the table', 'phones on the table'],
  controllers: ['phone in hand', 'phones in hand'],
  players: ['player', 'players'],
};

/** Where a row of the Players list plays, for every kind but a phone. */
const SEAT_WORDS: Readonly<Record<Exclude<Seat['at']['kind'], 'phone'>, string>> = {
  bot: 'Bot',
  controller: 'Controller',
  'no-phone': 'no phone',
  joining: 'joining…',
  'add-bot': 'add a bot',
  none: '',
};

/** A refusal (`Lobby.refusal`, `againRefusal`) in the words players read (spec D5); the guide quotes them. */
export function refusalWords(r: Refusal): string {
  switch (r.why) {
    case 'peer':
      return 'Only the first phone starts a game';
    case 'running':
      return 'A game is already running';
    case 'no-game':
      return 'Pick a game first';
    case 'nothing-to-repeat':
      return 'No game to play again';
    case 'same-player':
      return 'Two phones have the same Player id: clear this site’s data on one of them';
    case 'table-changed':
      return 'The table changed since the last game';
    case 'bot':
      return `${r.game} cannot be played with a bot`;
    case 'count':
      return `${r.game} needs ${count(r.need, r.have, r.of)}`;
    case 'small':
      return `Phone ${r.phone}’s screen is ${mm(r.mm.w)} × ${mm(r.mm.h)} mm; ${r.game} needs screens of at least ${mm(r.min.w)} × ${mm(r.min.h)} mm`;
    case 'joining':
      return `${who(r)} is still joining`;
    case 'left':
      return `${who(r)} is no longer at the table`;
    case 'arrived':
      return `${who(r)} joined the table after the last game`;
  }
}

/** Where a row of the Players list plays, in the words the sheet shows beside it: 'phone 2', 'Bot', 'Controller', 'no phone', 'joining…', 'add a bot', or ''. */
export function seatWords(at: Seat['at']): string {
  return at.kind === 'phone' ? `phone ${at.phone}` : SEAT_WORDS[at.kind];
}

/** 'Phone 3' for the Device on the third Tile (`tileIndex` 2), else the name the roster gives it, else 'A phone'. The one place this rule is written. */
export function phoneName(tileIndex: number, name: string | undefined): string {
  return tileIndex >= 0 ? `Phone ${tileIndex + 1}` : name || 'A phone';
}

/** This phone itself: its own connection goes without saying. */
const SELF_LINK = { dot: undefined, text: '' } as const;

/**
 * A roster entry's connection in words and a dot, as the Host's sheet shows it beside a phone: 'weak connection',
 * 'asleep', 'connecting' (players) or 'syncing' and the clock figures (Maker mode, `syncStats`); nothing for this phone
 * itself (`self`).
 */
export function linkWords(e: RosterEntry | undefined, self: boolean, maker: boolean): { readonly dot: Dot | undefined; readonly text: string } {
  if (self) return SELF_LINK;
  // Two missed heartbeats (`WEAK_MS`): still there and still in the Match, not paused for.
  if (e?.link === 'weak') return { dot: 'warn', text: 'weak connection' };
  // Its page in the background or its screen locked: still in the Session, not answering until it is woken.
  if (e?.link === 'asleep') return { dot: 'warn', text: 'asleep' };
  const synced = e?.sync.synced === true;
  // Players see the dot, and "connecting" until the phone's clock is in; a maker sees the clock figures.
  if (!maker) return { dot: synced ? 'ok' : 'wait', text: synced ? '' : 'connecting' };
  return { dot: synced ? 'ok' : 'wait', text: synced ? syncStats(e?.sync) : 'syncing' };
}

/** `rtt · Δoffset`; the offset is raw host−local time, so watch its stability, not its value. */
export function syncStats(c: { rtt?: number; offset?: number } | undefined): string {
  return c ? `${ms(c.rtt)} · Δ${ms(c.offset)}` : '—';
}

function ms(n: number | undefined): string {
  return n === undefined || !Number.isFinite(n) ? '—' : `${n.toFixed(1)} ms`;
}

/** What the Game needs and what there is: "2 phones on the table; there is 1". */
function count({ min, max }: Range, n: number, of: Counted): string {
  const [one, many] = NOUNS[of];
  const need = min === max ? (min === 0 ? `no ${many}` : `${min} ${min === 1 ? one : many}`) : `${min}–${max} ${many}`;
  return `${need}; ${n === 0 ? 'there are none' : n === 1 ? 'there is 1' : `there are ${n}`}`;
}

/** A Device a refusal names: its Tile's number when it has one, else its name. */
function who(r: { readonly phone: number | undefined; readonly name: string }): string {
  return r.phone === undefined ? r.name : `Phone ${r.phone}`;
}

/** Millimetres to a tenth. */
function mm(n: number): string {
  return String(Math.round(n * 10) / 10);
}
