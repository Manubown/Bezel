import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryHub, hostSession, joinSession, type DeviceId, type DeviceInfo } from '@mgc/core';
import { TEMPLATE_IDS } from '@mgc/layout';
import type { Manifest } from '@mgc/sdk';
import { openLobby, sessionLobbyStore, type Lobby, type LobbyStore } from '../src/lobby';

const PX_PER_MM = 6;
/** 390 × 840 CSS px at 6 px/mm: a 65 × 140 mm screen. */
const info = (deviceId: DeviceId): DeviceInfo => ({ deviceId, name: `phone ${deviceId}`, width: 390, height: 840, dpr: 3, pxPerMm: PX_PER_MM });
/** Each Device's persisted Player id. */
const seat = (deviceId: DeviceId) => `player-at-${deviceId}`;

const DUEL: Manifest = {
  id: 'test.duel',
  name: 'Duel',
  version: '1.0.0',
  tiles: { min: 2, max: 4 },
  controllers: { min: 0, max: 0 },
  players: { min: 2, max: 2 },
  host: './duel.js',
  view: './duel.js',
};

/** The Quiz the Host page picks before its reload (`decide`): a Player per Controller phone, bots allowed. */
const QUIZ_BOTS: Manifest = { ...DUEL, id: 'test.quiz', name: 'Quiz', tiles: { min: 1, max: 4 }, controllers: { min: 1, max: 4 }, players: { min: 1, max: 4 }, bots: true, seats: 'controllers' };

/** `openLobby`'s options. */
type Options = NonNullable<Parameters<typeof openLobby>[3]>;

/** Host `d0` and the given Peers, each with its lobby, over one hub; everyone synced. `options`: the Host's; by default it offers Duel alone. */
function table(peers: DeviceId[], options: Options = { games: [DUEL] }) {
  const hub = new MemoryHub(() => 5);
  const lobbies = new Map<DeviceId, Lobby>();
  /** `connection`: a Device back after a drop comes under a new one. */
  const join = (deviceId: DeviceId, open = joinSession, connection = `peer-of-${deviceId}`, opened?: Options): Lobby => {
    const lobby = openLobby(open(hub.connect(connection), info(deviceId)), PX_PER_MM, seat(deviceId), opened);
    lobbies.set(deviceId, lobby);
    return lobby;
  };
  const host = join('d0', hostSession, 'peer-of-d0', options);
  for (const id of peers) join(id);
  vi.advanceTimersByTime(3000);
  return { hub, host, lobby: (id: DeviceId) => lobbies.get(id)!, join };
}

/** This tab's `sessionStorage`, in memory: what a page saved there is still there once that page is gone. */
function tabStorage(): Map<string, string> {
  const items = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) });
  return items;
}

/**
 * The Host page before its reload, saving to `store`: Devices d1–d3, the Grid, Tile order d3, Host, d1,
 * d2 a Controller, Quiz (a Player per Controller phone), a bot in slot 0. Then the page is gone.
 */
function decide(store: LobbyStore): void {
  const { hub, host } = table(['d1', 'd2', 'd3'], { store });
  host.setGame(QUIZ_BOTS);
  host.setTemplate('grid');
  host.setRole('d2', 'controller');
  host.setOrder(['d3', 'd0', 'd1']);
  host.setBot(0, true);
  vi.advanceTimersByTime(100);
  hub.disconnect('peer-of-d0');
}

/** The Tile order a lobby shows. */
const order = (lobby: Lobby) => lobby.layout?.devices.map((d) => d.id);

/** What a refused Start leaves as it was: the picked Game, the template, the roles of `devices`, the Players and the Match. */
const decisions = (lobby: Lobby, devices: DeviceId[]) => ({
  picked: lobby.picked,
  template: lobby.layout?.template,
  roles: devices.map((id) => lobby.roleOf(id)),
  players: lobby.players,
  match: lobby.match,
});

describe('Lobby over a Session on MemoryHub', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('refuses, with the reason, to start a Game the present Devices cannot satisfy; a refused Start changes nothing', () => {
    const { host, lobby, join } = table(['d1'], { games: [] });
    expect(host.layout?.devices.map((d) => d.id)).toEqual(['d0', 'd1']);
    // Nothing is picked while the Host offers no Game.
    expect([host.picked, host.refusal, host.start()]).toEqual([undefined, { why: 'no-game' }, undefined]);

    host.setGame({ ...DUEL, tiles: { min: 3, max: 4 } });
    expect(host.refusal).toEqual({ why: 'count', game: 'Duel', of: 'tiles', need: { min: 3, max: 4 }, have: 2 });
    host.setGame({ ...DUEL, minTileMm: { w: 70, h: 100 } });
    expect(host.refusal).toEqual({ why: 'small', game: 'Duel', phone: 1, mm: { w: 65, h: 140 }, min: { w: 70, h: 100 } });
    const small = decisions(host, ['d0', 'd1']);
    expect(host.start()).toBeUndefined();
    expect(decisions(host, ['d0', 'd1'])).toStrictEqual(small);
    // A third phone that has not finished syncing cannot be put in a Match yet.
    join('d2');
    vi.advanceTimersByTime(50);
    host.setGame(DUEL);
    expect(host.refusal).toEqual({ why: 'joining', phone: 3, name: 'phone d2' });
    const joining = decisions(host, ['d0', 'd1', 'd2']);
    expect(host.start()).toBeUndefined();
    expect(decisions(host, ['d0', 'd1', 'd2'])).toStrictEqual(joining);
    expect(host.picked).toBe(DUEL);

    vi.advanceTimersByTime(100);
    expect(host.match).toBeUndefined();
    expect(lobby('d1').match).toBeUndefined();
  });

  it('says why Start would be refused before it is tried, and stops by itself once a second phone is ready', () => {
    const { host, join } = table([]);
    expect(host.refusal).toEqual({ why: 'count', game: 'Duel', of: 'tiles', need: { min: 2, max: 4 }, have: 1 });
    join('d1');
    vi.advanceTimersByTime(50);
    expect(host.refusal).toEqual({ why: 'joining', phone: 2, name: 'phone d1' });
    vi.advanceTimersByTime(3000);
    expect(host.refusal).toBeUndefined();
    expect(host.start()?.players.map((p) => p.deviceId)).toEqual(['d0', 'd1']);
  });

  it('a Host lobby picks its first Game itself: the one this phone picked last if it offers it, else the first featured one; a Peer picks none', () => {
    const PONG: Manifest = { ...DUEL, id: 'mgc.pong', name: 'Pong' };
    const HOCKEY: Manifest = { ...DUEL, id: 'mgc.air-hockey', name: 'Air Hockey', templates: ['column'], controllers: { min: 0, max: 2 } };
    const games = [DUEL, HOCKEY, PONG];
    const { host, lobby } = table(['d1'], { games, remembered: HOCKEY.id });
    const peer = lobby('d1');
    vi.advanceTimersByTime(100);
    // Picked as `setGame` picks: the phones lie in the first template it names.
    expect([host.picked, host.templates, host.takesControllers, host.layout?.template, peer.layout?.template]).toEqual([HOCKEY, ['column'], true, 'column', 'column']);
    expect([peer.picked, peer.templates, peer.takesControllers, peer.refusal]).toEqual([undefined, TEMPLATE_IDS, true, { why: 'peer' }]);

    expect(table([], { games, remembered: 'test.gone' }).host.picked).toBe(PONG);
    const pong = table([], { games }).host;
    expect([pong.picked, pong.templates, pong.takesControllers]).toEqual([PONG, TEMPLATE_IDS, false]);
    // Until a Game is picked, every template and any phone as a Controller.
    const none = table([], {}).host;
    expect([none.picked, none.templates, none.takesControllers]).toEqual([undefined, TEMPLATE_IDS, true]);
  });

  it('freezes one Match for every Device; setters after start and Devices joining after it change nothing', () => {
    const { host, lobby, join } = table(['d1', 'd2']);
    const peer = lobby('d1');
    // Default Players: whoever sits at the two outer Tiles, in Layout order.
    expect(host.players.map((p) => p.playerId)).toEqual([seat('d0'), seat('d2')]);
    expect(host.seatOf(seat('d2'))).toBe('d2');
    host.setPlayers(host.players.map((p, i) => ({ ...p, name: ['Ann', 'Bo'][i]! })));

    const match = host.start()!;
    expect(host.match).toBe(match);
    expect(match.players).toStrictEqual([
      { playerId: seat('d0'), name: 'Ann', deviceId: 'd0' },
      { playerId: seat('d2'), name: 'Bo', deviceId: 'd2' },
    ]);
    expect(match.tiles.map((t) => t.deviceId)).toEqual(['d0', 'd1', 'd2']);
    expect(match.devices.map((d) => [d.deviceId, d.role, d.tile?.x])).toEqual([
      ['d0', 'tile', 0],
      ['d1', 'tile', 69],
      ['d2', 'tile', 138],
    ]);
    expect(match.devices[1]!.screenMm).toEqual({ x: 65, y: 140 });
    expect(match.bounds).toEqual({ x: 0, y: 0, w: 203, h: 140 });
    expect(match.tickHz).toBe(60);
    expect(Object.isFrozen(match) && Object.isFrozen(match.devices[0]!.tile) && Object.isFrozen(match.players)).toBe(true);
    expect([host.refusal, host.start()]).toEqual([{ why: 'running' }, undefined]);
    expect(host.match).toBe(match);

    vi.advanceTimersByTime(100);
    const received = peer.match;
    expect(received).toEqual(match);
    expect(Object.isFrozen(received!.tiles[0])).toBe(true);

    host.setTemplate('column');
    host.setPlayers([{ playerId: seat('d1'), name: 'Cy' }]);
    vi.advanceTimersByTime(100);
    expect(host.layout?.template).toBe('row');
    expect(peer.layout?.template).toBe('row');
    expect(host.match).toBe(match);
    expect(peer.match).toBe(received);

    const late = join('d3');
    vi.advanceTimersByTime(3000);
    expect(host.match!.devices.map((d) => d.deviceId)).toEqual(['d0', 'd1', 'd2']);
    // The late Device learns that a Match runs, and that it is not in it.
    expect(late.match).toEqual(match);
    expect(peer.match).toBe(received);
  });

  it('close ends the Match on every Device and opens the lobby to changes again', () => {
    const { host, lobby } = table(['d1']);
    const peer = lobby('d1');
    host.start();
    vi.advanceTimersByTime(100);
    expect(peer.match).toBeDefined();

    peer.close(); // a Peer cannot
    vi.advanceTimersByTime(100);
    expect(host.match).toBeDefined();
    expect([peer.refusal, peer.start()]).toEqual([{ why: 'peer' }, undefined]);

    host.close();
    host.setTemplate('column');
    vi.advanceTimersByTime(100);
    expect(host.match).toBeUndefined();
    expect(peer.match).toBeUndefined();
    expect(peer.layout?.template).toBe('column');
    expect(host.start()?.matchId).not.toBe(undefined);
  });

  it('picking a Game lays the phones in the first template its Manifest names, on every Device, and offers only those it names', () => {
    const { host, lobby } = table(['d1']);
    const peer = lobby('d1');
    const templates = () => {
      vi.advanceTimersByTime(100);
      return [host.layout?.template, peer.layout?.template];
    };
    const HOCKEY: Manifest = { ...DUEL, id: 'test.hockey', name: 'Hockey', templates: ['column', 'row'] };

    host.setGame(HOCKEY);
    expect(templates()).toEqual(['column', 'column']);
    expect(host.templates).toEqual(['column', 'row']);
    host.setTemplate('grid'); // Hockey does not name it
    expect(templates()).toEqual(['column', 'column']);
    host.setTemplate('row');
    expect(templates()).toEqual(['row', 'row']);
    // Picked again, a Game keeps the template the Host chose for it.
    host.setGame(HOCKEY);
    expect(templates()).toEqual(['row', 'row']);
    // A Game that names none can be played in any, the first by default.
    host.setGame(DUEL);
    expect(templates()).toEqual(['row', 'row']);
    expect(host.templates).toEqual(TEMPLATE_IDS);
    host.setTemplate('grid');
    expect(templates()).toEqual(['grid', 'grid']);
    host.setGame({ ...DUEL, id: 'test.pong', name: 'Pong', templates: ['row'] });
    expect(templates()).toEqual(['row', 'row']);
  });

  it('is never refused for the template: picking a Game lays the phones in the first it names when they lay in another', () => {
    const { host, lobby } = table(['d1']);
    host.setTemplate('grid');
    host.setGame({ ...DUEL, templates: ['column'] });
    expect(host.refusal).toBeUndefined();
    const match = host.start()!;
    expect([host.picked?.id, host.layout?.template]).toEqual(['test.duel', 'column']);
    // End to end: the second phone 4 mm below the first.
    expect(match.tiles.map((t) => [t.deviceId, t.x, t.y])).toEqual([
      ['d0', 0, 0],
      ['d1', 0, 144],
    ]);
    vi.advanceTimersByTime(100);
    expect([lobby('d1').layout?.template, lobby('d1').match]).toEqual(['column', match]);
  });

  it('plays the last Match again: the same Game, Players, Layout and bots through the ordinary start; only its identity differs', () => {
    const { hub, host, lobby, join } = table(['d1', 'd2']);
    const peer = lobby('d1');
    const BOTS: Manifest = { ...DUEL, id: 'test.bots', bots: true };
    expect([host.againRefusal, host.startAgain()]).toEqual([{ why: 'nothing-to-repeat' }, undefined]);
    expect([peer.againRefusal, peer.startAgain()]).toEqual([{ why: 'peer' }, undefined]);
    host.setGame(BOTS);
    host.setTemplate('column');
    host.setBot(1, true);
    host.setPlayers(host.players.map((p, i) => ({ ...p, name: ['Ann', 'Robo'][i]! })));
    const first = host.start()!;
    expect(host.layout?.template).toBe('column');
    expect([host.againRefusal, host.startAgain()]).toEqual([{ why: 'running' }, undefined]);
    expect(host.match).toBe(first);
    // d2 drops during the Match and is back before it ends: the lobby built its Layout and Players afresh meanwhile.
    hub.disconnect('peer-of-d2');
    vi.advanceTimersByTime(100);
    join('d2', joinSession, 'peer-of-d2-again');
    vi.advanceTimersByTime(3000);
    host.close();
    vi.advanceTimersByTime(100);

    expect(host.againRefusal).toBeUndefined();
    const second = host.startAgain()!;
    const { matchId, seed, ...rest } = second;
    const { matchId: firstId, seed: firstSeed, ...firstRest } = first;
    expect(matchId).not.toBe(firstId);
    expect(rest).toStrictEqual(firstRest);
    expect(second.players.map((p) => [p.name, p.deviceId ?? 'bot'])).toEqual([
      ['Ann', 'd0'],
      ['Robo', 'bot'],
    ]);
    expect(host.match).toBe(second);
    expect([host.game, host.picked]).toEqual(['test.bots', BOTS]);
    vi.advanceTimersByTime(100);
    expect(peer.match).toEqual(second);
    expect(peer.game).toBe('test.bots');
  });

  it('refuses Play again, in words, while a phone of the last Match is not at the table or not ready, or once the table changed since', () => {
    const { hub, host, lobby, join } = table(['d1', 'd2']);
    host.start();
    host.close();
    hub.disconnect('peer-of-d1');
    vi.advanceTimersByTime(100);
    expect(host.againRefusal).toEqual({ why: 'left', phone: 2, name: 'phone d1' });
    expect(host.startAgain()).toBeUndefined();
    expect(host.match).toBeUndefined();
    // Back, the same table: what Start says about the last Match's Game, here that the phone is still joining.
    join('d1', joinSession, 'peer-of-d1-again');
    vi.advanceTimersByTime(50);
    expect(host.againRefusal).toEqual({ why: 'joining', phone: 2, name: 'phone d1' });
    vi.advanceTimersByTime(3000);

    // A phone that joined after it would change the Layout: it is placed from the sheet.
    join('d3');
    vi.advanceTimersByTime(3000);
    expect(host.againRefusal).toEqual({ why: 'arrived', phone: 4, name: 'phone d3' });
    expect(host.startAgain()).toBeUndefined();
    hub.disconnect('peer-of-d3');
    vi.advanceTimersByTime(100);
    expect(host.startAgain()?.players).toEqual(host.players);
    host.close();

    // The Host changed the template since: that is Start, not Play again.
    host.setTemplate('column');
    expect(host.againRefusal).toEqual({ why: 'table-changed' });
    expect(host.startAgain()).toBeUndefined();
    expect(host.layout?.template).toBe('column');
    expect(lobby('d2').match).toBeUndefined();
  });

  it('takes a Device marked Controller out of the Layout and the Match’s Tiles, keeps it in the Match’s Devices with that role, and counts it as a Controller', () => {
    const { host, lobby } = table(['d1', 'd2'], { games: [] });
    const peer = lobby('d2');
    host.setRole('d2', 'controller');
    host.setRole('d9', 'controller'); // not in the roster: ignored
    vi.advanceTimersByTime(100);
    expect(host.layout?.devices.map((d) => d.id)).toEqual(['d0', 'd1']);
    expect([host.roleOf('d2'), host.roleOf('d1'), host.roleOf('d9')]).toEqual(['controller', 'tile', 'tile']);
    expect([peer.roleOf('d2'), peer.roleOf('d1')]).toEqual(['controller', 'tile']);
    // The default Players sit at the outer Tiles, which are now d0 and d1.
    expect(host.players.map((p) => p.playerId)).toEqual([seat('d0'), seat('d1')]);

    host.setGame({ ...DUEL, controllers: { min: 2, max: 2 } });
    expect(host.refusal).toEqual({ why: 'count', game: 'Duel', of: 'controllers', need: { min: 2, max: 2 }, have: 1 });
    expect(host.start()).toBeUndefined();
    expect(host.roleOf('d2')).toBe('controller');
    host.setGame({ ...DUEL, id: 'test.pass', controllers: { min: 1, max: 1 } });
    const match = host.start()!;
    expect(match.tiles.map((t) => t.deviceId)).toEqual(['d0', 'd1']);
    expect(match.devices.map((d) => [d.deviceId, d.role])).toEqual([
      ['d0', 'tile'],
      ['d1', 'tile'],
      ['d2', 'controller'],
    ]);
    expect(match.devices[2]).toEqual({ deviceId: 'd2', role: 'controller', name: 'phone d2', screenMm: { x: 65, y: 140 } });
    expect(match.bounds).toEqual({ x: 0, y: 0, w: 134, h: 140 });
    expect(host.game).toBe('test.pass');
    vi.advanceTimersByTime(100);
    expect(peer.match).toEqual(match);
    expect(peer.game).toBe('test.pass');

    // Fixed while the Match runs; after it, the Device can be a Tile again.
    host.setRole('d2', 'tile');
    expect(host.roleOf('d2')).toBe('controller');
    host.close();
    host.setRole('d2', 'tile');
    vi.advanceTimersByTime(100);
    expect(host.layout?.devices.map((d) => d.id)).toEqual(['d0', 'd1', 'd2']);
    expect([peer.roleOf('d2'), peer.game]).toEqual(['tile', undefined]);
  });

  it('picking a Game that takes no Controllers puts every phone on the table, and none can be made a Controller while it is picked', () => {
    const { host, lobby } = table(['d1', 'd2']);
    const peer = lobby('d1');
    const PASS: Manifest = { ...DUEL, id: 'test.pass', name: 'Pass', tiles: { min: 1, max: 4 }, controllers: { min: 1, max: 1 } };
    host.setGame(PASS);
    host.setRole('d2', 'controller');
    vi.advanceTimersByTime(100);
    expect([order(host), peer.roleOf('d2'), host.takesControllers]).toEqual([['d0', 'd1'], 'controller', true]);

    host.setGame(DUEL);
    vi.advanceTimersByTime(100);
    expect([order(host), order(peer), host.roleOf('d2'), peer.roleOf('d2'), host.takesControllers]).toEqual([['d0', 'd1', 'd2'], ['d0', 'd1', 'd2'], 'tile', 'tile', false]);
    host.setRole('d1', 'controller');
    expect(host.roleOf('d1')).toBe('tile');
    expect(host.start()?.tiles.map((t) => t.deviceId)).toEqual(['d0', 'd1', 'd2']);
  });

  it('seats: controllers — a Player per Controller phone, named in the HUD, none from the Tiles; Peers see the same; the Match refuses without Controllers', () => {
    const { host, lobby } = table(['d1', 'd2', 'd3']);
    const peer = lobby('d3');
    const QUIZ: Manifest = { ...DUEL, id: 'test.quiz', name: 'Quiz', tiles: { min: 1, max: 1 }, controllers: { min: 1, max: 4 }, players: { min: 1, max: 4 }, seats: 'controllers' };
    host.setGame(QUIZ);
    vi.advanceTimersByTime(100);
    expect([host.seats, peer.seats]).toEqual(['controllers', 'controllers']);
    // Nobody is a Controller yet: no Players, and Start says so.
    expect([host.players, host.lineup]).toEqual([[], []]);
    expect(host.refusal).toEqual({ why: 'count', game: 'Quiz', of: 'tiles', need: { min: 1, max: 1 }, have: 4 });
    host.setRole('d1', 'controller');
    host.setRole('d2', 'controller');
    host.setRole('d3', 'controller');
    vi.advanceTimersByTime(100);
    // Each Controller phone's own Player, seated at that phone, in roster order; the board phone d0 plays nobody.
    expect(host.players).toEqual([
      { playerId: seat('d1'), name: 'Player 1', deviceId: 'd1' },
      { playerId: seat('d2'), name: 'Player 2', deviceId: 'd2' },
      { playerId: seat('d3'), name: 'Player 3', deviceId: 'd3' },
    ]);
    expect(peer.players).toEqual(host.players);
    host.setPlayers(host.players.map((p) => (p.deviceId === 'd2' ? { ...p, name: 'Bo' } : p)));
    vi.advanceTimersByTime(100);
    expect(host.players.map((p) => p.name)).toEqual(['Player 1', 'Bo', 'Player 3']);
    // The Players list: a row per Player, each at a Controller.
    const rows = [
      { n: 1, player: host.players[0], at: { kind: 'controller' } },
      { n: 2, player: host.players[1], at: { kind: 'controller' } },
      { n: 3, player: host.players[2], at: { kind: 'controller' } },
    ];
    expect([host.lineup, peer.lineup]).toStrictEqual([rows, rows]);
    const match = host.start()!;
    expect(match.players).toEqual(host.players);
    expect(match.devices.map((d) => [d.deviceId, d.role])).toEqual([
      ['d0', 'tile'],
      ['d1', 'controller'],
      ['d2', 'controller'],
      ['d3', 'controller'],
    ]);
    // Frozen, the list is the Match's Players, each still at a Controller.
    expect(host.lineup).toStrictEqual(rows);
    vi.advanceTimersByTime(100);
    expect(peer.match).toEqual(match);
    host.close();
    // Back to a Game seated at the ends, which takes no Controllers: every phone on the table, the outer Tiles' Players again.
    host.setGame(DUEL);
    vi.advanceTimersByTime(100);
    expect(host.players.map((p) => p.playerId)).toEqual([seat('d0'), seat('d3')]);
  });

  it('seats: tiles — a Player at every Tile in Tile order, bots appended on top; Peers see the same', () => {
    const { host, lobby } = table(['d1', 'd2']);
    const peer = lobby('d1');
    const RACE: Manifest = { ...DUEL, id: 'test.race', name: 'Race', tiles: { min: 1, max: 4 }, players: { min: 1, max: 6 }, bots: true, seats: 'tiles' };
    host.setGame(RACE);
    vi.advanceTimersByTime(100);
    expect(host.players).toEqual([
      { playerId: seat('d0'), name: 'Player 1', deviceId: 'd0' },
      { playerId: seat('d1'), name: 'Player 2', deviceId: 'd1' },
      { playerId: seat('d2'), name: 'Player 3', deviceId: 'd2' },
    ]);
    host.move('d2', -2);
    host.setBot(0, true);
    vi.advanceTimersByTime(100);
    // Tile order is Player order; the bot comes after every human.
    expect(host.players.map((p) => p.deviceId ?? p.playerId)).toEqual(['d2', 'd0', 'd1', 'bot:0']);
    expect(peer.players).toEqual(host.players);
    const match = host.start()!;
    expect(match.players.map((p) => p.deviceId ?? p.playerId)).toEqual(['d2', 'd0', 'd1', 'bot:0']);
    expect(match.tiles.map((t) => t.deviceId)).toEqual(['d2', 'd0', 'd1']);
    host.close();
    host.setGame(DUEL);
    vi.advanceTimersByTime(100);
    // Back to the ends: slot 0 is the bot, slot 1 the Player at the last Tile.
    expect(host.players.map((p) => p.deviceId ?? p.playerId)).toEqual(['bot:0', 'd1']);
  });

  it('lists the Players at the ends: a row per slot with a Player; under a Game that takes bots every slot, with its Bot chip; a Peer lists the rows with a Player', () => {
    const { host, lobby } = table(['d1', 'd2']);
    const peer = lobby('d1');
    const first = { playerId: seat('d0'), name: 'Player 1', deviceId: 'd0' };
    expect(host.lineup).toStrictEqual([
      { n: 1, player: first, at: { kind: 'phone', phone: 1 } },
      { n: 2, player: { playerId: seat('d2'), name: 'Player 2', deviceId: 'd2' }, at: { kind: 'phone', phone: 3 } },
    ]);

    host.setGame({ ...DUEL, id: 'test.bots', bots: true });
    host.setBot(1, true);
    vi.advanceTimersByTime(100);
    const bot = { playerId: 'bot:1', name: 'Bot', bot: true };
    expect(host.lineup).toStrictEqual([
      { n: 1, player: first, at: { kind: 'phone', phone: 1 }, bot: { slot: 0, on: false } },
      { n: 2, player: bot, at: { kind: 'none' }, bot: { slot: 1, on: true } },
    ]);
    expect(peer.lineup).toStrictEqual([
      { n: 1, player: first, at: { kind: 'phone', phone: 1 } },
      { n: 2, player: bot, at: { kind: 'none' }, bot: { slot: 1, on: true } },
    ]);

    // One phone: the last slot has none. Only a bot can take it, so it is listed only under a Game that takes bots.
    expect(table([]).host.lineup).toStrictEqual([{ n: 1, player: first, at: { kind: 'phone', phone: 1 } }]);
    expect(table([], { games: [{ ...DUEL, bots: true }] }).host.lineup).toStrictEqual([
      { n: 1, player: first, at: { kind: 'phone', phone: 1 }, bot: { slot: 0, on: false } },
      { n: 2, player: undefined, at: { kind: 'no-phone' }, bot: { slot: 1, on: false } },
    ]);
  });

  it('lists the Players on the Tiles: a row per Player in Tile order, the bots that are on, then a row to add the next bot while the Game takes bots', () => {
    const { host } = table(['d1', 'd2']);
    const RACE: Manifest = { ...DUEL, id: 'test.race', name: 'Race', tiles: { min: 1, max: 4 }, players: { min: 1, max: 6 }, bots: true, seats: 'tiles' };
    host.setGame(RACE);
    host.move('d2', -2);
    expect(host.lineup).toStrictEqual([
      { n: 1, player: { playerId: seat('d2'), name: 'Player 1', deviceId: 'd2' }, at: { kind: 'phone', phone: 1 } },
      { n: 2, player: { playerId: seat('d0'), name: 'Player 2', deviceId: 'd0' }, at: { kind: 'phone', phone: 2 } },
      { n: 3, player: { playerId: seat('d1'), name: 'Player 3', deviceId: 'd1' }, at: { kind: 'phone', phone: 3 } },
      { n: 4, player: undefined, at: { kind: 'add-bot' }, bot: { slot: 0, on: false } },
    ]);

    host.setBot(0, true);
    expect(host.lineup.slice(3)).toStrictEqual([
      { n: 4, player: { playerId: 'bot:0', name: 'Bot', bot: true }, at: { kind: 'none' }, bot: { slot: 0, on: true } },
      { n: 5, player: undefined, at: { kind: 'add-bot' }, bot: { slot: 1, on: false } },
    ]);
    // Both bots on: none left to add.
    host.setBot(1, true);
    expect(host.lineup.map((s) => [s.n, s.at.kind, s.bot])).toEqual([
      [1, 'phone', undefined],
      [2, 'phone', undefined],
      [3, 'phone', undefined],
      [4, 'none', { slot: 0, on: true }],
      [5, 'none', { slot: 1, on: true }],
    ]);
    // A Game on the Tiles that takes no bots offers none to add.
    host.setBot(0, false);
    host.setBot(1, false);
    host.setGame({ ...RACE, id: 'test.relay', bots: false });
    expect(host.lineup.map((s) => s.at)).toEqual([
      { kind: 'phone', phone: 1 },
      { kind: 'phone', phone: 2 },
      { kind: 'phone', phone: 3 },
    ]);
  });

  it('lists the frozen Match’s Players while it runs, a bot as Bot, the same on every Device, whoever joins meanwhile', () => {
    const { host, lobby, join } = table(['d1', 'd2']);
    const peer = lobby('d1');
    host.setGame({ ...DUEL, id: 'test.bots', bots: true });
    host.setBot(0, true);
    const match = host.start()!;
    const frozen = [
      { n: 1, player: match.players[0], at: { kind: 'bot' } },
      { n: 2, player: match.players[1], at: { kind: 'phone', phone: 3 } },
    ];
    expect(host.lineup).toStrictEqual(frozen);
    join('d3');
    vi.advanceTimersByTime(3000);
    expect([host.lineup, peer.lineup]).toStrictEqual([frozen, frozen]);

    // Open again: the last slot is the Player at the new last Tile.
    host.close();
    expect(host.lineup.map((s) => [s.player?.playerId, s.at])).toEqual([
      ['bot:0', { kind: 'none' }],
      [seat('d3'), { kind: 'phone', phone: 4 }],
    ]);
  });

  it('orders the Tiles as the Host says, on the Host and the Peer; a Device that drops and returns keeps its place; Controllers are never in the order', () => {
    const { hub, host, lobby, join } = table(['d1', 'd2', 'd3'], { games: [] });
    const peer = lobby('d2');
    const both = () => {
      vi.advanceTimersByTime(100);
      return [order(host), order(peer)];
    };

    host.move('d0', 2);
    expect(both()).toEqual([
      ['d1', 'd2', 'd0', 'd3'],
      ['d1', 'd2', 'd0', 'd3'],
    ]);
    // The Players sit at the ends of the order.
    expect(host.players.map((p) => p.deviceId)).toEqual(['d1', 'd3']);
    expect(peer.players).toStrictEqual(host.players);
    host.move('d0', 9); // stops at the last Tile
    host.move('d3', -9); // and at the first
    expect(both()).toEqual([
      ['d3', 'd1', 'd2', 'd0'],
      ['d3', 'd1', 'd2', 'd0'],
    ]);
    host.setOrder(['d2', 'd0', 'd9']); // the rest follow in roster order; d9 is not in the roster
    expect(both()).toEqual([
      ['d2', 'd0', 'd1', 'd3'],
      ['d2', 'd0', 'd1', 'd3'],
    ]);

    // d1 drops: the others close up, and can be moved past its place while it is away.
    hub.disconnect('peer-of-d1');
    expect(both()).toEqual([
      ['d2', 'd0', 'd3'],
      ['d2', 'd0', 'd3'],
    ]);
    host.move('d3', -1);
    expect(both()).toEqual([
      ['d2', 'd3', 'd0'],
      ['d2', 'd3', 'd0'],
    ]);
    // Back under a new connection, it is third again.
    const back = join('d1', joinSession, 'peer-of-d1-again');
    vi.advanceTimersByTime(3000);
    expect([order(host), order(peer), order(back)]).toEqual([
      ['d2', 'd3', 'd1', 'd0'],
      ['d2', 'd3', 'd1', 'd0'],
      ['d2', 'd3', 'd1', 'd0'],
    ]);

    // A Controller is no Tile to order or move; a Tile again, it joins at the end.
    host.setRole('d2', 'controller');
    host.setOrder(['d2', 'd0', 'd3', 'd1']);
    host.move('d2', 1);
    expect(both()).toEqual([
      ['d0', 'd3', 'd1'],
      ['d0', 'd3', 'd1'],
    ]);
    host.setRole('d2', 'tile');
    expect(both()).toEqual([
      ['d0', 'd3', 'd1', 'd2'],
      ['d0', 'd3', 'd1', 'd2'],
    ]);
  });

  it('makes a Player slot a bot and back: a bot sits at no Device, Player 1 still at the first Tile; one Tile and a bot are two Players', () => {
    const { host, lobby } = table(['d1', 'd2']);
    const peer = lobby('d1');
    host.setBot(1, true);
    vi.advanceTimersByTime(100);
    expect(host.players).toStrictEqual([
      { playerId: seat('d0'), name: 'Player 1', deviceId: 'd0' },
      { playerId: 'bot:1', name: 'Bot', bot: true },
    ]);
    expect(host.players[1]).not.toHaveProperty('deviceId');
    expect(host.seatOf('bot:1')).toBeUndefined();
    // The bot's row names no phone: its Bot chip is pressed.
    expect(host.lineup).toStrictEqual([
      { n: 1, player: host.players[0], at: { kind: 'phone', phone: 1 } },
      { n: 2, player: host.players[1], at: { kind: 'none' }, bot: { slot: 1, on: true } },
    ]);
    expect(peer.players).toStrictEqual(host.players);
    expect(peer.lineup).toStrictEqual(host.lineup);

    // The bot's name is the Host's to give, and stays with the slot's bot.
    host.setPlayers(host.players.map((p) => (p.bot ? { ...p, name: 'Robo' } : p)));
    host.setBot(1, false);
    vi.advanceTimersByTime(100);
    expect(host.players).toStrictEqual([
      { playerId: seat('d0'), name: 'Player 1', deviceId: 'd0' },
      { playerId: seat('d2'), name: 'Player 2', deviceId: 'd2' },
    ]);
    expect(peer.players).toStrictEqual(host.players);
    host.setBot(1, true);
    expect(host.players[1]).toStrictEqual({ playerId: 'bot:1', name: 'Robo', bot: true });

    // One Tile: slot 1 has none, so it holds a Player only as a bot.
    const solo = table([]).host;
    expect(solo.players).toStrictEqual([{ playerId: seat('d0'), name: 'Player 1', deviceId: 'd0' }]);
    solo.setBot(1, true);
    solo.setBot(2, true); // there is no third slot
    expect(solo.players).toStrictEqual([
      { playerId: seat('d0'), name: 'Player 1', deviceId: 'd0' },
      { playerId: 'bot:1', name: 'Bot', bot: true },
    ]);
    expect(solo.lineup.map((s) => [s.n, s.at, s.bot])).toEqual([
      [1, { kind: 'phone', phone: 1 }, undefined],
      [2, { kind: 'none' }, { slot: 1, on: true }],
    ]);
  });

  it('refuses a bot to a Game without bots; with bots, the Peer’s Match carries the same seats and bot as the Host’s', () => {
    const { host, lobby } = table(['d1', 'd2']);
    const peer = lobby('d1');
    host.setBot(0, true);
    expect(host.refusal).toEqual({ why: 'bot', game: 'Duel' });
    expect(host.start()).toBeUndefined();
    expect(host.match).toBeUndefined();

    host.setGame({ ...DUEL, bots: true });
    const match = host.start()!;
    expect(match.players).toStrictEqual([
      { playerId: 'bot:0', name: 'Bot', bot: true },
      { playerId: seat('d2'), name: 'Player 2', deviceId: 'd2' },
    ]);
    vi.advanceTimersByTime(100);
    expect(peer.match).toStrictEqual(match);
    expect(Object.isFrozen(peer.match!.players[0])).toBe(true);
    // Order and bots are fixed while the Match runs.
    host.setBot(0, false);
    host.move('d0', 1);
    host.setOrder(['d2']);
    vi.advanceTimersByTime(100);
    expect(host.players[0]?.bot).toBe(true);
    expect([order(host), order(peer)]).toEqual([
      ['d0', 'd1', 'd2'],
      ['d0', 'd1', 'd2'],
    ]);

    // A bot counts toward the Player range: one Tile needs one to make two Players.
    const solo = table([]).host;
    solo.setGame({ ...DUEL, tiles: { min: 1, max: 4 }, bots: true });
    expect(solo.refusal).toEqual({ why: 'count', game: 'Duel', of: 'players', need: { min: 2, max: 2 }, have: 1 });
    solo.setBot(1, true);
    expect(solo.start()?.players.map((p) => p.playerId)).toEqual([seat('d0'), 'bot:1']);
  });

  it('a reloaded Host lobby takes back its template, Tile order, roles, Game, seats and bots as the same Devices rebind, whatever their join order', () => {
    const tab = tabStorage();
    decide(sessionLobbyStore('ROOM'));
    const saved = JSON.parse(tab.get('mgc.lobby.ROOM')!);
    expect(saved).toEqual({ template: 'grid', order: ['d3', 'd0', 'd1'], roles: { d2: 'controller' }, game: 'test.quiz', seats: 'controllers', bots: [0] });

    // The new page: a fresh Session, the same tab's store; d1 is back first, then d3, then d2. This Session's pick comes before this phone's last.
    const { host, lobby, join } = table(['d1'], { store: sessionLobbyStore('ROOM'), games: [DUEL, QUIZ_BOTS], remembered: DUEL.id });
    expect([host.layout?.template, host.picked, host.seats]).toEqual(['grid', QUIZ_BOTS, 'controllers']);
    expect(order(host)).toEqual(['d0', 'd1']); // no place held open for d3 while it is away
    join('d3');
    vi.advanceTimersByTime(3000);
    join('d2');
    vi.advanceTimersByTime(3000);
    expect([order(host), order(lobby('d1'))]).toEqual([
      ['d3', 'd0', 'd1'],
      ['d3', 'd0', 'd1'],
    ]);
    expect([host.roleOf('d2'), lobby('d3').roleOf('d2')]).toEqual(['controller', 'controller']);
    expect(host.players).toEqual([{ playerId: seat('d2'), name: 'Player 1', deviceId: 'd2' }]);
    expect(JSON.parse(tab.get('mgc.lobby.ROOM')!)).toEqual(saved);
    // The bot kept its slot: under a Game seated at the ends it is Player 1; that Game takes no Controllers, so d2 lies last.
    host.setGame({ ...DUEL, bots: true });
    expect(host.players.map((p) => p.playerId)).toEqual(['bot:0', seat('d2')]);
  });

  it('a Device the saved Tile order does not name joins at the end; a saved one back later still takes its place before it', () => {
    tabStorage();
    decide(sessionLobbyStore('ROOM'));
    const { host, join } = table(['d1'], { store: sessionLobbyStore('ROOM'), games: [QUIZ_BOTS] });
    join('d4');
    vi.advanceTimersByTime(3000);
    expect(order(host)).toEqual(['d0', 'd1', 'd4']);
    join('d3');
    vi.advanceTimersByTime(3000);
    expect(order(host)).toEqual(['d3', 'd0', 'd1', 'd4']);
  });

  it('an order set by hand replaces the saved one: a saved Device not back yet joins at the end like any other, and the store holds the new order', () => {
    const tab = tabStorage();
    decide(sessionLobbyStore('ROOM'));
    const { host, join } = table(['d1'], { store: sessionLobbyStore('ROOM'), games: [QUIZ_BOTS] });
    host.move('d1', -1);
    vi.advanceTimersByTime(100);
    expect(order(host)).toEqual(['d1', 'd0']);
    // A role is not a place: d2's stays with d2.
    expect(JSON.parse(tab.get('mgc.lobby.ROOM')!)).toMatchObject({ order: ['d1', 'd0'], roles: { d2: 'controller' } });
    join('d3');
    join('d2');
    vi.advanceTimersByTime(3000);
    expect(order(host)).toEqual(['d1', 'd0', 'd3']);
    expect(host.roleOf('d2')).toBe('controller');
  });

  it('a Peer lobby neither takes a saved configuration nor saves one', () => {
    const tab = tabStorage();
    tab.set('mgc.lobby.ROOM', JSON.stringify({ template: 'grid', order: ['d1', 'd0'], roles: {}, game: 'test.quiz', seats: 'controllers', bots: [0] }));
    const before = new Map(tab);
    const { host, join } = table([]);
    const peer = join('d1', joinSession, 'peer-of-d1', { store: sessionLobbyStore('ROOM'), games: [QUIZ_BOTS] });
    vi.advanceTimersByTime(3000);
    host.setTemplate('column');
    host.setBot(1, true);
    vi.advanceTimersByTime(100);
    expect([peer.layout?.template, order(peer), peer.picked, peer.seats]).toEqual(['column', ['d0', 'd1'], undefined, 'ends']);
    expect(tab).toEqual(before);
  });
});
