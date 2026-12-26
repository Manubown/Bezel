import { buildLayout, type Layout, type TemplateId } from '@mgc/layout';
import type { MatchInfo, Player } from '@mgc/sdk';
import { describe, expect, it } from 'vitest';
import type { Pitch } from '../src/install';
import type { Refusal, Role, Seat } from '../src/lobby';
import type { GameLog, LastMatch } from '../src/play';
import { UNTOUCHED, type Act, type Ui } from '../src/screen';
import { describeSheet, rememberSheet, type SheetView } from '../src/screen/sheet';
import { device, manifest, moment, type MomentParts } from './moment';

const PONG = manifest({ id: 'mgc.pong', name: 'Pong' });
const HOCKEY = manifest({ id: 'mgc.air-hockey', name: 'Air Hockey', templates: ['column'] });
/** A Game players never see: Maker mode only. */
const DUEL = manifest();
const GAMES = [DUEL, PONG, HOCKEY];
const ANA: Player = { playerId: 'a', name: 'Ana', deviceId: 'host' };
const BO: Player = { playerId: 'b', name: 'Bo', deviceId: 'p2' };
const BOT: Player = { playerId: 'bot:1', name: 'Bot', bot: true };
const TOO_FEW: Refusal = { why: 'count', game: 'Pong', of: 'tiles', need: { min: 2, max: 2 }, have: 1 };
const PITCH: Pitch = { headline: 'Add Bezel to your home screen', reason: 'full screen', button: undefined, steps: ['Tap Share'] };

/** The Tiles `ids` laid in `template`, in that order. */
function table(template: TemplateId, ...ids: string[]): Layout {
  return buildLayout(
    template,
    ids.map((id) => ({ id, w: 70, h: 150 })),
  );
}

/** A Match frozen on the Tiles `ids`, of `players`. */
function match(ids: readonly string[], players: readonly Player[] = []): MatchInfo {
  return {
    matchId: 'm1',
    seed: 1,
    tickHz: 60,
    players,
    devices: ids.map((deviceId) => ({ deviceId, role: 'tile', name: deviceId, screenMm: { x: 65, y: 140 } })),
    tiles: [],
    bounds: { x: 0, y: 0, w: 0, h: 0 },
  };
}

/** The Host's sheet at a Moment of `parts`. */
function sheet(parts: MomentParts = {}): SheetView {
  return describeSheet(moment(parts));
}

/**
 * The sheet through a story: each step a Moment of its parts with the Ui the step before left, remembered after `did`
 * (its effect already in the parts), then described, as the HUD does at each change.
 */
function story(): (parts?: MomentParts, did?: Act) => SheetView {
  let ui: Ui = UNTOUCHED;
  return (parts = {}, did) => {
    const m = moment({ ...parts, ui });
    ui = { ...ui, sheet: rememberSheet(ui.sheet, m, did) };
    return describeSheet({ ...m, ui });
  };
}

describe('the fold', () => {
  it('opens unfolded; the first other phone to become ready folds it once, and a sheet opened by hand stays open as more join', () => {
    const step = story();
    const first = step();
    expect(first.open).toBe(true);
    expect(first.bar.action).toEqual({ label: 'Hide', act: { do: 'fold', open: false } });
    // Still connecting, or asleep: not ready.
    expect(step({ roster: [device('host'), device('p1', { synced: false })] }).open).toBe(true);
    expect(step({ roster: [device('host'), device('p1', { link: 'asleep' })] }).open).toBe(true);
    const folded = step({ roster: [device('host'), device('p1')] });
    expect(folded.open).toBe(false);
    expect(folded.bar.action).toEqual({ label: 'Setup', act: { do: 'fold', open: true } });
    expect(step({ roster: [device('host'), device('p1')] }, { do: 'fold', open: true }).open).toBe(true);
    expect(step({ roster: [device('host'), device('p1'), device('p2')] }).open).toBe(true);
    // Gone and back: it folded once already.
    step({ roster: [device('host'), device('p1', { link: 'lost' })] });
    expect(step({ roster: [device('host'), device('p1')] }).open).toBe(true);
  });

  it('does not fold for a phone that becomes ready while a Match is frozen', () => {
    const step = story();
    step();
    expect(step({ roster: [device('host'), device('p1')], lobby: { match: match(['host']) } }).open).toBe(true);
  });

  it('folds as a Match starts here, stays folded after it, and unfolds for Change game', () => {
    const step = story();
    step();
    const playing = step({ play: { running: true } });
    expect(playing.open).toBe(false);
    expect(playing.playing).toBe(true);
    const after = step();
    expect(after.open).toBe(false);
    expect(after.playing).toBe(false);
    expect(step({}, { do: 'change-game' }).open).toBe(true);
  });

  it('stays open while the Match runs once opened by hand during it', () => {
    const step = story();
    step();
    step({ play: { running: true } });
    expect(step({ play: { running: true } }, { do: 'fold', open: true }).open).toBe(true);
    expect(step({ play: { running: true } }).open).toBe(true);
  });

  it('remembers nothing new as the same Ui', () => {
    const m = moment();
    expect(rememberSheet(m.ui.sheet, m, undefined)).toBe(m.ui.sheet);
  });
});

describe('the bar', () => {
  it('counts the phones on the table and how they lie in the lobby', () => {
    expect(sheet().bar.meta).toBe('0 phones');
    expect(sheet({ lobby: { layout: table('row', 'host') } }).bar.meta).toBe('1 phone · in a row');
    expect(sheet({ lobby: { layout: table('grid', 'host', 'p1', 'p2') } }).bar.meta).toBe('3 phones · in a grid');
  });

  it('names the running Game, playing or paused, and its faults in Maker mode', () => {
    const running = (over: MomentParts = {}): string =>
      sheet({ games: GAMES, lobby: { picked: PONG, game: 'mgc.air-hockey', match: match(['host']) }, ...over, play: { running: true, ...over.play } }).bar.meta;
    expect(running()).toBe('Air Hockey · playing');
    expect(running({ play: { notice: { kind: 'paused', headline: 'Paused', detail: '' } } })).toBe('Air Hockey · paused');
    expect(running({ play: { notice: { kind: 'reconnecting', headline: 'Lost the table', detail: '' } } })).toBe('Air Hockey · paused');
    expect(running({ play: { notice: { kind: 'view-stopped', headline: 'Stopped', detail: '' } } })).toBe('Air Hockey · playing');
    expect(running({ maker: true, play: { log: { lines: [], faults: 2, version: 2 } } })).toBe('Air Hockey · playing · 2 faults');
    expect(running({ maker: true, play: { log: { lines: [], faults: 1, version: 1 } } })).toBe('Air Hockey · playing · 1 fault');
    expect(running({ play: { log: { lines: [], faults: 2, version: 2 } } })).toBe('Air Hockey · playing');
  });

  it('carries the game log’s newest line in Maker mode while a Match runs', () => {
    const log: GameLog = { lines: [{ kind: 'log', text: 'host: hi' }, { kind: 'fault', text: 'host.tick: boom' }], faults: 1, version: 2 };
    expect(sheet({ maker: true, play: { running: true, log } }).bar.log).toEqual({ kind: 'fault', text: 'fault · host.tick: boom' });
    expect(sheet({ maker: true, play: { running: false, log } }).bar.log).toBeUndefined();
    expect(sheet({ play: { running: true, log } }).bar.log).toBeUndefined();
  });
});

describe('Start and End game', () => {
  it('starts the picked Game, and hides with nothing picked or a Match frozen', () => {
    expect(sheet({ lobby: { picked: PONG } }).start).toEqual({ label: 'Start Pong', act: { do: 'start' } });
    expect(sheet().start).toBeUndefined();
    expect(sheet({ lobby: { picked: PONG, match: match(['host']) } }).start).toBeUndefined();
  });

  it('ends the Match running here', () => {
    expect(sheet({ play: { running: true } }).end).toEqual({ label: 'End game', act: { do: 'end' } });
    expect(sheet().end).toBeUndefined();
  });
});

describe('the reason line', () => {
  const refused: MomentParts = { lobby: { picked: PONG, refusal: TOO_FEW } };
  const words = { text: 'Pong needs 2 phones on the table; there is 1', last: false };

  it('says nothing of a refusal until Start is tapped, then its words for as long as it holds', () => {
    const step = story();
    expect(step(refused).reason).toBeUndefined();
    expect(step(refused, { do: 'start' }).reason).toEqual(words);
    expect(step(refused).reason).toEqual(words);
    expect(step({ lobby: { picked: PONG } }).reason).toBeUndefined();
    // The refusal back: not until Start is tapped again.
    expect(step(refused).reason).toBeUndefined();
  });

  it('ends a refused Start’s words when another Game is picked or a Match is frozen', () => {
    const step = story();
    step(refused, { do: 'start' });
    expect(step({ lobby: { picked: HOCKEY, refusal: TOO_FEW } }, { do: 'pick-game', id: 'mgc.air-hockey' }).reason).toBeUndefined();
    expect(step({ lobby: { picked: PONG, refusal: TOO_FEW } }, { do: 'pick-game', id: 'mgc.pong' }).reason).toBeUndefined();
    step(refused, { do: 'start' });
    expect(step({ lobby: { picked: PONG, refusal: { why: 'running' }, match: match(['host']) } }).reason).toBeUndefined();
    expect(step(refused).reason).toBeUndefined();
  });

  it('otherwise gives the last Match, as news, unless a Match is frozen', () => {
    const won: LastMatch = { run: 1, reason: 'ended', detail: '', players: [ANA, BO], result: { ranking: ['a', 'b'], scores: { a: 7, b: 5 } } };
    const aborted: LastMatch = { run: 2, reason: 'aborted', detail: 'host.tick: boom', players: [ANA, BO] };
    expect(sheet({ play: { last: won } }).reason).toEqual({ text: 'Last game: Ana wins 7–5', last: true });
    expect(sheet({ play: { last: aborted } }).reason).toEqual({ text: 'Last game: Game ended on the first phone', last: true });
    expect(sheet({ maker: true, play: { last: aborted } }).reason).toEqual({ text: 'Last game: Game ended on the first phone · host.tick: boom', last: true });
    expect(sheet({ play: { last: won }, lobby: { match: match(['host']) } }).reason).toBeUndefined();
    const step = story();
    expect(step({ ...refused, play: { last: won } }, { do: 'start' }).reason).toEqual(words);
  });
});

describe('the roster', () => {
  const roster = [device('host'), device('p1', { name: 'Ann’s phone' }), device('p2'), device('c', { name: 'Cy' }), device('gone', { name: 'Gil', link: 'lost' })];
  const lobby: MomentParts['lobby'] = { layout: table('row', 'host', 'p1', 'p2'), players: [ANA, BO], roleOf: (id) => (id === 'c' ? 'controller' : 'tile') };

  it('lists the Tiles in Tile order, then the Controllers, then the phones that are gone', () => {
    const { phones } = sheet({ roster, lobby });
    expect(phones.map((r) => [r.n, r.who, r.meta, r.lost])).toEqual([
      ['1', 'This phone', [{ text: 'on the left' }, { text: 'Ana', player: 0 }], false],
      ['2', 'Ann’s phone', [{ text: 'right of phone 1' }], false],
      ['3', 'phone p2', [{ text: 'right of phone 2' }, { text: 'Bo', player: 1 }], false],
      ['C', 'Cy', [{ text: 'Controller' }], false],
      ['·', 'Gil', [{ text: 'disconnected' }], true],
    ]);
    expect(phones[4]).toMatchObject({ moves: undefined, link: undefined });
  });

  it('moves a Tile along the Tile order, never past the ends, never a Controller', () => {
    const [first, middle, last, controller] = sheet({ roster, lobby }).phones;
    expect(first!.moves).toEqual([
      { label: 'Move phone 1 earlier', act: { do: 'move', deviceId: 'host', delta: -1 }, disabled: true },
      { label: 'Move phone 1 later', act: { do: 'move', deviceId: 'host', delta: 1 } },
    ]);
    expect(middle!.moves!.map((b) => b.disabled)).toEqual([undefined, undefined]);
    expect(last!.moves!.map((b) => [b.label, b.disabled])).toEqual([
      ['Move phone 3 earlier', undefined],
      ['Move phone 3 later', true],
    ]);
    expect(controller!.moves!.map((b) => [b.label, b.disabled])).toEqual([
      ['Move Cy earlier', true],
      ['Move Cy later', true],
    ]);
  });

  it('moves nothing while a Match is frozen, and says who joins the next game', () => {
    const { phones } = sheet({ roster, lobby: { ...lobby, match: match(['host', 'p1']) } });
    expect(phones.flatMap((r) => r.moves ?? []).every((b) => b.disabled === true)).toBe(true);
    expect(phones.map((r) => r.meta.map((p) => p.text).join(' · '))).toEqual([
      'on the left · Ana',
      'right of phone 1',
      'right of phone 2 · Bo · joins the next game',
      'Controller · joins the next game',
      'disconnected',
    ]);
  });

  it('gives each phone’s connection in words players read, and the clock in Maker mode; none for this phone', () => {
    const ids = ['host', 'weak', 'asleep', 'joining', 'in'];
    const parts: MomentParts = {
      roster: [device('host'), device('weak', { link: 'weak' }), device('asleep', { link: 'asleep' }), device('joining', { synced: false }), { ...device('in'), sync: { synced: true, rtt: 12.34, offset: -5 } }],
      lobby: { layout: table('row', ...ids) },
    };
    expect(sheet(parts).phones.map((r) => r.link)).toEqual([
      { dot: undefined, text: '' },
      { dot: 'warn', text: 'weak connection' },
      { dot: 'warn', text: 'asleep' },
      { dot: 'wait', text: 'connecting' },
      { dot: 'ok', text: '' },
    ]);
    expect(sheet({ ...parts, maker: true }).phones.map((r) => r.link?.text)).toEqual(['', 'weak connection', 'asleep', 'syncing', '12.3 ms · Δ-5.0 ms']);
  });

  it('keys a row by what it says, not by its connection', () => {
    const key = (link: 'ok' | 'weak', order: readonly string[]) => sheet({ roster: [device('host'), device('p1', { link })], lobby: { layout: table('row', ...order) } }).phones[1]!.key;
    expect(key('weak', ['host', 'p1'])).toBe(key('ok', ['host', 'p1']));
    expect(key('ok', ['p1', 'host'])).not.toBe(key('ok', ['host', 'p1']));
  });
});

describe('the Game cards and the templates', () => {
  it('offers the featured Games, the picked one checked; every Game in Maker mode', () => {
    expect(sheet({ games: GAMES, lobby: { picked: PONG } }).games).toEqual([
      { id: 'mgc.pong', label: 'Pong', line: '2 players · phones in a row', act: { do: 'pick-game', id: 'mgc.pong' }, pressed: true },
      { id: 'mgc.air-hockey', label: 'Air Hockey', line: '2 players · phones end to end', act: { do: 'pick-game', id: 'mgc.air-hockey' }, pressed: false },
    ]);
    expect(sheet({ games: GAMES, maker: true, lobby: { picked: PONG } }).games.map((g) => g.id)).toEqual(['test.duel', 'mgc.pong', 'mgc.air-hockey']);
  });

  it('checks the running Game while a Match is frozen, and takes no pick then', () => {
    const { games } = sheet({ games: GAMES, lobby: { picked: PONG, game: 'mgc.air-hockey', match: match(['host']) } });
    expect(games.map((g) => [g.id, g.pressed, g.disabled])).toEqual([
      ['mgc.pong', false, true],
      ['mgc.air-hockey', true, true],
    ]);
  });

  it('offers the templates only when the picked Game names more than one, checked as the phones lie', () => {
    expect(sheet({ lobby: { templates: ['row'] } }).templates).toBeUndefined();
    const layout = table('column', 'host', 'p1');
    expect(sheet({ lobby: { templates: ['row', 'column'], layout } }).templates).toEqual([
      { id: 'row', label: 'In a row', act: { do: 'pick-template', id: 'row' }, pressed: false },
      { id: 'column', label: 'End to end', act: { do: 'pick-template', id: 'column' }, pressed: true },
    ]);
    expect(sheet({ lobby: { templates: ['row', 'column'], layout, match: match(['host']) } }).templates!.map((t) => t.disabled)).toEqual([true, true]);
  });
});

describe('the Controllers', () => {
  const roster = [device('host'), device('p1'), device('gone', { link: 'lost' })];
  const roleOf = (id: string): Role => (id === 'p1' ? 'controller' : 'tile');

  it('hide for a Game that takes none', () => {
    expect(sheet({ lobby: { takesControllers: false } }).controllers).toBeUndefined();
  });

  it('are labelled by where the Players come from', () => {
    expect(sheet({ lobby: { seats: 'controllers' } }).controllers).toMatchObject({ label: 'Players’ phones', note: 'each phone pressed here is held by one Player; the board stays on the table' });
    expect(sheet({ lobby: { seats: 'ends' } }).controllers).toMatchObject({ label: 'Controllers', note: 'held in hand, not on the table' });
  });

  it('give each present phone a chip, pressed when it is held in hand, fixed while a Match is frozen', () => {
    expect(sheet({ roster, lobby: { roleOf } }).controllers!.chips).toEqual([
      { deviceId: 'host', label: 'This phone', act: { do: 'role', deviceId: 'host', role: 'controller' }, pressed: false },
      { deviceId: 'p1', label: 'phone p1', act: { do: 'role', deviceId: 'p1', role: 'tile' }, pressed: true },
    ]);
    expect(sheet({ roster, lobby: { roleOf, match: match(['host']) } }).controllers!.chips.map((c) => c.disabled)).toEqual([true, true]);
  });
});

describe('the Players', () => {
  const lineup: Seat[] = [
    { n: 1, player: ANA, at: { kind: 'phone', phone: 1 }, bot: { slot: 0, on: false } },
    { n: 2, player: undefined, at: { kind: 'add-bot' }, bot: { slot: 1, on: false } },
  ];

  it('lists the lineup with where each plays, the names editable and the Bot chips', () => {
    expect(sheet({ lobby: { lineup, players: [ANA] } }).players).toEqual([
      {
        key: expect.any(String),
        n: 'P1',
        player: { playerId: 'a', name: 'Ana', colour: 0, editable: true, aria: 'Player 1 name' },
        seat: 'phone 1',
        bot: { label: 'Bot', aria: 'Player 1 is a bot', act: { do: 'bot', slot: 0, on: true }, pressed: false },
      },
      { key: expect.any(String), n: 'P2', player: undefined, seat: 'add a bot', bot: { label: 'Bot', aria: 'Player 2 is a bot', act: { do: 'bot', slot: 1, on: true }, pressed: false } },
    ]);
  });

  it('turns a bot off with its pressed chip', () => {
    const [, row] = sheet({ lobby: { lineup: [lineup[0]!, { n: 2, player: BOT, at: { kind: 'none' }, bot: { slot: 1, on: true } }], players: [ANA, BOT] } }).players;
    expect(row).toMatchObject({ player: { name: 'Bot', colour: 1 }, seat: '', bot: { act: { do: 'bot', slot: 1, on: false }, pressed: true } });
  });

  it('fixes the names of a frozen Match, in the colours of its Players', () => {
    const frozen: Seat[] = [
      { n: 1, player: BO, at: { kind: 'controller' } },
      { n: 2, player: ANA, at: { kind: 'controller' } },
    ];
    const rows = sheet({ lobby: { lineup: frozen, players: [ANA], match: match(['host'], [BO, ANA]) } }).players;
    expect(rows.map((r) => [r.player?.colour, r.player?.editable, r.seat, r.bot])).toEqual([
      [0, false, 'Controller', undefined],
      [1, false, 'Controller', undefined],
    ]);
  });

  it('keys a row by who plays where, not by the name typed', () => {
    const key = (seats: Seat[]) => sheet({ lobby: { lineup: seats, players: seats.flatMap((s) => (s.player ? [s.player] : [])) } }).players[0]!.key;
    const at: Seat['at'] = { kind: 'phone', phone: 1 };
    expect(key([{ n: 1, player: { ...ANA, name: 'Anna' }, at }])).toBe(key([{ n: 1, player: ANA, at }]));
    expect(key([{ n: 1, player: ANA, at: { kind: 'phone', phone: 2 } }])).not.toBe(key([{ n: 1, player: ANA, at }]));
  });
});

describe('the rest of the sheet', () => {
  it('lists the game log in Maker mode when it has lines', () => {
    const log: GameLog = { lines: [{ kind: 'log', text: 'host: hi' }], faults: 0, version: 1 };
    expect(sheet({ maker: true, play: { log } }).log).toBe(log);
    expect(sheet({ play: { log } }).log).toBeUndefined();
    expect(sheet({ maker: true }).log).toBeUndefined();
  });

  it('carries the install offer’s row and this phone’s sound switch', () => {
    expect(sheet({ offer: { row: PITCH } }).install).toBe(PITCH);
    expect(sheet().install).toBeUndefined();
    expect(sheet({ sound: false }).sound).toEqual({ label: 'Sound', act: { do: 'sound', on: true }, pressed: false });
    expect(sheet().sound).toEqual({ label: 'Sound', act: { do: 'sound', on: false }, pressed: true });
  });

  it('refuses this table’s own code under "Join a different table" until another code is typed', () => {
    const own = 'ABCD is this table’s code: scan the QR above with the other phones.';
    const step = story();
    expect(step().otherRefusal).toBeUndefined();
    expect(step({}, { do: 'join-code', code: 'abcd' }).otherRefusal).toBe(own);
    expect(step().otherRefusal).toBe(own);
    expect(step({}, { do: 'join-code', code: '' }).otherRefusal).toBe(own);
    expect(step({}, { do: 'type-code' }).otherRefusal).toBeUndefined();
    step({}, { do: 'join-code', code: 'ABCD' });
    expect(step({}, { do: 'join-code', code: 'WXYZ' }).otherRefusal).toBeUndefined();
  });
});
