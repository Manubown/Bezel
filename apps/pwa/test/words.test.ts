import { describe, expect, it } from 'vitest';
import type { Refusal, Seat } from '../src/lobby';
import { linkWords, phoneName, refusalWords, seatWords, syncStats } from '../src/words';
import { device } from './moment';

describe('refusalWords: why Start or Play again is refused, in the words players read', () => {
  it('says the refusals that name nothing as fixed sentences', () => {
    const said: [Refusal, string][] = [
      [{ why: 'peer' }, 'Only the first phone starts a game'],
      [{ why: 'running' }, 'A game is already running'],
      [{ why: 'no-game' }, 'Pick a game first'],
      [{ why: 'nothing-to-repeat' }, 'No game to play again'],
      [{ why: 'same-player' }, 'Two phones have the same Player id: clear this site’s data on one of them'],
      [{ why: 'table-changed' }, 'The table changed since the last game'],
    ];
    for (const [r, words] of said) expect(refusalWords(r)).toBe(words);
  });

  it('names the Game a bot cannot play', () => {
    expect(refusalWords({ why: 'bot', game: 'Duel' })).toBe('Duel cannot be played with a bot');
  });

  it('counts phones on the table, phones in hand and players: what the Game needs, then what there is', () => {
    const said: [Refusal, string][] = [
      [{ why: 'count', game: 'Duel', of: 'tiles', need: { min: 3, max: 4 }, have: 2 }, 'Duel needs 3–4 phones on the table; there are 2'],
      [{ why: 'count', game: 'Quiz', of: 'tiles', need: { min: 1, max: 1 }, have: 4 }, 'Quiz needs 1 phone on the table; there are 4'],
      [{ why: 'count', game: 'Pong', of: 'tiles', need: { min: 2, max: 2 }, have: 3 }, 'Pong needs 2 phones on the table; there are 3'],
      [{ why: 'count', game: 'Duel', of: 'controllers', need: { min: 2, max: 2 }, have: 1 }, 'Duel needs 2 phones in hand; there is 1'],
      [{ why: 'count', game: 'Duel', of: 'controllers', need: { min: 0, max: 0 }, have: 1 }, 'Duel needs no phones in hand; there is 1'],
      [{ why: 'count', game: 'Quiz', of: 'controllers', need: { min: 1, max: 4 }, have: 0 }, 'Quiz needs 1–4 phones in hand; there are none'],
      [{ why: 'count', game: 'Duel', of: 'players', need: { min: 2, max: 2 }, have: 1 }, 'Duel needs 2 players; there is 1'],
      [{ why: 'count', game: 'Solo', of: 'players', need: { min: 1, max: 1 }, have: 2 }, 'Solo needs 1 player; there are 2'],
    ];
    for (const [r, words] of said) expect(refusalWords(r)).toBe(words);
  });

  it('gives a screen too small for the Game in millimetres to a tenth, beside what the Game needs', () => {
    expect(refusalWords({ why: 'small', game: 'Duel', phone: 1, mm: { w: 65, h: 140 }, min: { w: 70, h: 100 } })).toBe(
      'Phone 1’s screen is 65 × 140 mm; Duel needs screens of at least 70 × 100 mm',
    );
    expect(refusalWords({ why: 'small', game: 'Air Hockey', phone: 2, mm: { w: 61.66, h: 133.34 }, min: { w: 62.5, h: 120 } })).toBe(
      'Phone 2’s screen is 61.7 × 133.3 mm; Air Hockey needs screens of at least 62.5 × 120 mm',
    );
  });

  it('names a phone by its Tile number when it has one, else by its name: still joining, gone, or new since the last game', () => {
    const said: [Refusal, string][] = [
      [{ why: 'joining', phone: 3, name: 'phone d2' }, 'Phone 3 is still joining'],
      [{ why: 'joining', phone: undefined, name: 'Ann’s phone' }, 'Ann’s phone is still joining'],
      [{ why: 'left', phone: 2, name: 'phone d1' }, 'Phone 2 is no longer at the table'],
      [{ why: 'left', phone: undefined, name: 'Bo' }, 'Bo is no longer at the table'],
      [{ why: 'arrived', phone: 4, name: 'phone d3' }, 'Phone 4 joined the table after the last game'],
      [{ why: 'arrived', phone: undefined, name: 'Cy' }, 'Cy joined the table after the last game'],
    ];
    for (const [r, words] of said) expect(refusalWords(r)).toBe(words);
  });
});

describe('seatWords: where a row of the Players list plays, in the words beside it', () => {
  it('says every kind of row', () => {
    const said: [Seat['at'], string][] = [
      [{ kind: 'phone', phone: 2 }, 'phone 2'],
      [{ kind: 'bot' }, 'Bot'],
      [{ kind: 'controller' }, 'Controller'],
      [{ kind: 'no-phone' }, 'no phone'],
      [{ kind: 'joining' }, 'joining…'],
      [{ kind: 'add-bot' }, 'add a bot'],
      [{ kind: 'none' }, ''],
    ];
    for (const [at, words] of said) expect(seatWords(at)).toBe(words);
  });
});

describe('phoneName: a Device in the words players read', () => {
  it('names a Device on a Tile by its place, else by the name the roster gives it, else as a phone', () => {
    expect(phoneName(2, 'Pixel 8')).toBe('Phone 3');
    expect(phoneName(0, undefined)).toBe('Phone 1');
    expect(phoneName(-1, 'Pixel 8')).toBe('Pixel 8');
    expect(phoneName(-1, undefined)).toBe('A phone');
    expect(phoneName(-1, '')).toBe('A phone');
  });
});

describe('linkWords: a phone’s connection beside it on the Host’s sheet', () => {
  it('says nothing about this phone itself, whatever its link', () => {
    for (const maker of [false, true]) expect(linkWords(device('host', { link: 'weak' }), true, maker)).toEqual({ dot: undefined, text: '' });
  });

  it('warns of a weak connection and of a phone asleep, to players and makers alike', () => {
    for (const maker of [false, true]) {
      expect(linkWords(device('d1', { link: 'weak' }), false, maker)).toEqual({ dot: 'warn', text: 'weak connection' });
      expect(linkWords(device('d1', { link: 'asleep', synced: false }), false, maker)).toEqual({ dot: 'warn', text: 'asleep' });
    }
  });

  it('shows players the dot alone once the phone’s clock is in, and connecting until then', () => {
    expect(linkWords(device('d1'), false, false)).toEqual({ dot: 'ok', text: '' });
    expect(linkWords(device('d1', { synced: false }), false, false)).toEqual({ dot: 'wait', text: 'connecting' });
    expect(linkWords(undefined, false, false)).toEqual({ dot: 'wait', text: 'connecting' });
  });

  it('shows a maker the clock figures once synced, and syncing until then', () => {
    expect(linkWords({ ...device('d1'), sync: { synced: true, rtt: 12.34, offset: -3 } }, false, true)).toEqual({ dot: 'ok', text: '12.3 ms · Δ-3.0 ms' });
    expect(linkWords(device('d1'), false, true)).toEqual({ dot: 'ok', text: '— · Δ—' });
    expect(linkWords(device('d1', { synced: false }), false, true)).toEqual({ dot: 'wait', text: 'syncing' });
    expect(linkWords(undefined, false, true)).toEqual({ dot: 'wait', text: 'syncing' });
  });
});

describe('syncStats: a clock’s figures for makers', () => {
  it('gives rtt and offset to a tenth of a ms, a dash for what is not measured', () => {
    expect(syncStats({ rtt: 8, offset: 1234.56 })).toBe('8.0 ms · Δ1234.6 ms');
    expect(syncStats({ rtt: Number.NaN })).toBe('— · Δ—');
    expect(syncStats(undefined)).toBe('—');
  });
});
