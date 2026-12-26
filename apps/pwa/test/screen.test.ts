import { RELAY_STABLE_MS } from '@mgc/core';
import { Surface, buildLayout } from '@mgc/layout';
import type { MatchInfo, Player } from '@mgc/sdk';
import { describe, expect, it } from 'vitest';
import type { Banner, InstallOffer } from '../src/install';
import { HELP_AFTER_MS, HOTSPOT } from '../src/join';
import type { LastMatch, RunNotice } from '../src/play';
import { UNTOUCHED, describeScreen, remember, type Act, type Moment, type Screen, type Ui } from '../src/screen';
import { describeAdvice, describeBanner, describeCanvas } from '../src/screen/canvas';
import { device, moment, type MomentParts } from './moment';

/** Two phones in a row: the Host's first, `d1` second. */
const LAYOUT = buildLayout('row', [
  { id: 'host', w: 64, h: 130 },
  { id: 'd1', w: 64, h: 130 },
]);
const HOST_SURFACE = new Surface(LAYOUT.devices[0]!, 6.1);
const PEER_SURFACE = new Surface(LAYOUT.devices[1]!, 6.1);
const PLAYERS: Player[] = [
  { playerId: 'a', name: 'Ana', deviceId: 'host' },
  { playerId: 'b', name: 'Bo', deviceId: 'd1' },
];
const TILES = LAYOUT.devices.map((d) => ({ deviceId: d.id, x: d.x, y: d.y, w: d.w, h: d.h, rot: d.rot }));
const MATCH: MatchInfo = {
  matchId: 'm1',
  seed: 1,
  tickHz: 60,
  players: PLAYERS,
  devices: TILES.map((tile) => ({ deviceId: tile.deviceId, role: 'tile' as const, name: `phone ${tile.deviceId}`, tile, screenMm: { x: tile.w, y: tile.h } })),
  tiles: TILES,
  bounds: LAYOUT.bounds,
};
const PAUSED: RunNotice = { kind: 'paused', headline: 'Waiting for Bo', detail: 'Phone 2 lost its connection · the game goes on when it is back', player: 1 };
const RECONNECTING: RunNotice = { kind: 'reconnecting', headline: 'Lost the table. Reconnecting…', detail: 'the game goes on when the connection is back' };
const WON: LastMatch = { run: 1, reason: 'ended', detail: '', players: PLAYERS, result: { scores: { a: 7, b: 5 } } };
const LOST: LastMatch = { run: 2, reason: 'link-lost', detail: 'host gone', players: PLAYERS };
const IN_APP: Banner = { headline: 'Open this page in Safari or Chrome', detail: 'This app’s browser cannot add it to your home screen.' };
const PITCH = { headline: 'Add Bezel to your home screen', reason: 'It opens full screen, with no browser bars.', button: undefined, steps: ['Tap Add to Home Screen, then Add'] };
/** No offer, the banner of another app's browser, and the offer after a first finished Match. */
const OFFERS: readonly Partial<InstallOffer>[] = [{}, { banner: IN_APP }, { card: PITCH, row: PITCH }];

/** Both phones in the roster, ready. */
const TABLE = [device('host'), device('d1')];
const LOBBY = { layout: LAYOUT, players: PLAYERS };
const RUNNING = { lobby: { ...LOBBY, match: MATCH, game: 'test.duel' }, play: { running: true } };

/** A step of a story: what the inputs are, and what the person did, if anything, once they were. */
type Step = MomentParts & { did?: Act };

/**
 * Plays `steps` as the HUD does: each Moment carries the Ui the one before left (`remember`), and is described with
 * what it remembers of itself. Returns each Moment as described, and its Screen.
 */
function walk(base: MomentParts, steps: readonly Step[]): { m: Moment; screen: Screen }[] {
  let ui: Ui = UNTOUCHED;
  return steps.map(({ did, ...parts }) => {
    const m = moment({ ...base, ...parts, ui });
    ui = remember(m, did).ui;
    const now = { ...m, ui };
    return { m: now, screen: describeScreen(now) };
  });
}

/** The Contract's invariants of a Screen. */
function holds(m: Moment, s: Screen): void {
  if (m.play.running) {
    expect(s.canvas.kind).toBe('game');
    expect({ result: s.result, help: s.help, advice: s.advice, banner: s.banner }).toEqual({ result: undefined, help: undefined, advice: undefined, banner: undefined });
    if (s.panel.kind === 'strip') expect(s.panel.hidden).toBe(true);
  }
  expect(s.result !== undefined && s.help !== undefined).toBe(false);
  if (s.panel.kind === 'sheet' && s.panel.open) expect(s.result).toBeUndefined();
  if (s.again !== undefined) expect(s.again).toBeGreaterThan(m.now);
}

describe('describeScreen: what a phone shows', () => {
  it('holds on the Host through a lobby, a Match, a pause and its result, in both modes and inside another app’s browser', () => {
    for (const maker of [false, true]) {
      for (const offer of OFFERS) {
        const story = walk({ maker, offer }, [
          {},
          { roster: TABLE, lobby: { ...LOBBY, surface: HOST_SURFACE } },
          { roster: TABLE, lobby: { ...LOBBY, surface: HOST_SURFACE }, did: { do: 'fold', open: true } },
          { roster: TABLE, ...RUNNING, did: { do: 'start' } },
          { roster: TABLE, ...RUNNING, play: { running: true, notice: PAUSED } },
          { roster: [device('host'), device('d1', { link: 'lost' })], ...RUNNING, health: { dropping: { deviceId: 'd1', drops: 3, until: 9000 } }, profile: { can: { wakeLock: false, audioSession: true, orientationLock: false } } },
          { roster: TABLE, lobby: { ...LOBBY, surface: HOST_SURFACE }, play: { last: WON } },
          { roster: TABLE, lobby: { ...LOBBY, surface: HOST_SURFACE }, play: { last: WON }, did: { do: 'play-again' } },
          { roster: TABLE, lobby: { ...LOBBY, surface: HOST_SURFACE }, play: { last: WON }, did: { do: 'change-game' } },
          { roster: TABLE, lobby: { ...LOBBY, surface: HOST_SURFACE }, play: { last: LOST }, did: { do: 'fold', open: false } },
          { roster: TABLE, lobby: { ...LOBBY, surface: HOST_SURFACE }, play: { last: LOST }, did: { do: 'install', from: 'card' } },
        ]);
        for (const { m, screen } of story) holds(m, screen);
      }
    }
  });

  it('holds on a Peer through joining past the help time, a Match, a reconnect and its result, in both modes and inside another app’s browser', () => {
    for (const maker of [false, true]) {
      for (const offer of OFFERS) {
        const story = walk({ role: 'peer', self: 'd1', maker, offer }, [
          { status: 'searching', now: 1000, health: { since: 0, wasIn: false } },
          { status: 'searching', now: HELP_AFTER_MS + 1, health: { since: 0, wasIn: false } },
          { status: 'syncing', now: HELP_AFTER_MS + 2, health: { since: 0, wasIn: false }, did: { do: 'type-code' } },
          { status: 'ready', now: HELP_AFTER_MS + 3, roster: TABLE, lobby: { ...LOBBY, surface: PEER_SURFACE } },
          { status: 'ready', now: 20000, roster: TABLE, ...RUNNING },
          { status: 'reconnecting', now: 21000, roster: [], health: { since: 21000, wasIn: true }, ...RUNNING, play: { running: true, notice: RECONNECTING } },
          { status: 'reconnecting', now: 40000, roster: [], health: { since: 21000, wasIn: true }, play: { last: LOST } },
          { status: 'reconnecting', now: 40001, roster: [], health: { since: 21000, wasIn: true }, play: { last: LOST }, did: { do: 'close-result' } },
          { status: 'ready', now: 41000, roster: TABLE, lobby: { ...LOBBY, surface: PEER_SURFACE }, play: { last: WON } },
          { status: 'ready', now: 41001, roster: TABLE, lobby: { ...LOBBY, surface: PEER_SURFACE }, play: { last: WON }, did: { do: 'install', from: 'card' } },
        ]);
        for (const { m, screen } of story) holds(m, screen);
      }
    }
  });

  it('gives the Host the sheet and a Peer the strip', () => {
    expect(describeScreen(moment()).panel.kind).toBe('sheet');
    expect(describeScreen(moment({ role: 'peer' })).panel.kind).toBe('strip');
  });
});

describe('describeCanvas: what the stage under the HUD draws', () => {
  it('leaves the screen to the Game while a Match runs here', () => {
    expect(describeCanvas(moment({ ...RUNNING, lobby: { ...RUNNING.lobby, surface: HOST_SURFACE } }))).toEqual({ kind: 'game' });
    expect(describeCanvas(moment({ ...RUNNING, maker: true }))).toEqual({ kind: 'game' });
  });

  it('previews this phone’s part of the Layout once the Session is ready', () => {
    for (const maker of [false, true]) {
      expect(describeCanvas(moment({ maker, lobby: { layout: LAYOUT, surface: HOST_SURFACE } }))).toEqual({ kind: 'preview', layout: LAYOUT, surface: HOST_SURFACE });
    }
  });

  it('shows a maker the shared-clock beat before the preview, and players the bare ground', () => {
    // A Peer still syncing with the Layout already known, and a Controller (no Surface of its own) in a ready Session.
    const syncing: MomentParts = { role: 'peer', status: 'syncing', lobby: { layout: LAYOUT, surface: PEER_SURFACE } };
    const controller: MomentParts = { role: 'peer', lobby: { layout: LAYOUT } };
    expect(describeCanvas(moment({ ...syncing, maker: true }))).toEqual({ kind: 'metronome', ready: false });
    expect(describeCanvas(moment({ ...controller, maker: true }))).toEqual({ kind: 'metronome', ready: true });
    expect(describeCanvas(moment(syncing))).toEqual({ kind: 'blank' });
    expect(describeCanvas(moment(controller))).toEqual({ kind: 'blank' });
  });
});

describe('describeAdvice: the Host’s advice line', () => {
  const dropping = { roster: [device('host'), device('d1', { name: 'Pixel 8' })], health: { dropping: { deviceId: 'd1', drops: 3, until: 9000 } } };
  const noWakeLock = { profile: { can: { wakeLock: false, audioSession: true, orientationLock: false } } };

  it('names a phone whose connections keep ending as the roster names it, with the count in Maker mode', () => {
    expect(describeAdvice(moment(dropping))).toBe(`Pixel 8 keeps losing its connection. ${HOTSPOT}`);
    expect(describeAdvice(moment({ ...dropping, maker: true }))).toBe(`Pixel 8 keeps losing its connection. ${HOTSPOT} · 3 connections in a row ended within ${RELAY_STABLE_MS / 1000} s`);
    expect(describeAdvice(moment({ ...dropping, roster: [device('host')] }))).toBe(`A phone keeps losing its connection. ${HOTSPOT}`);
  });

  it('says nothing while a Match runs, nor on a Peer', () => {
    expect(describeAdvice(moment({ ...dropping, ...noWakeLock, ...RUNNING }))).toBeUndefined();
    expect(describeAdvice(moment({ ...dropping, ...noWakeLock, role: 'peer' }))).toBeUndefined();
  });

  it('tells a Host that cannot keep its screen on to touch it, unless a phone keeps dropping', () => {
    expect(describeAdvice(moment(noWakeLock))).toBe('This phone cannot keep its own screen on. Touch it now and then, or the game pauses.');
    expect(describeAdvice(moment({ ...dropping, ...noWakeLock }))).toBe(`Pixel 8 keeps losing its connection. ${HOTSPOT}`);
    expect(describeAdvice(moment())).toBeUndefined();
  });
});

describe('describeBanner: inside another app’s browser', () => {
  it('shows the offer’s banner on every phone, not while a Match runs', () => {
    expect(describeBanner(moment({ offer: { banner: IN_APP } }))).toBe(IN_APP);
    expect(describeBanner(moment({ role: 'peer', status: 'searching', offer: { banner: IN_APP } }))).toBe(IN_APP);
    expect(describeBanner(moment({ ...RUNNING, offer: { banner: IN_APP } }))).toBeUndefined();
    expect(describeBanner(moment({ offer: { card: PITCH, row: PITCH } }))).toBeUndefined();
  });
});
