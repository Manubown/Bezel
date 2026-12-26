import type { MatchInfo, Player } from '@mgc/sdk';
import { describe, expect, it } from 'vitest';
import { installOffer, type Situation } from '../src/install';
import { HELP_AFTER_MS, HOTSPOT } from '../src/join';
import type { LastMatch, RunNotice } from '../src/play';
import type { Act } from '../src/screen';
import { CARDS_UI, describeCards, rememberCards, type CardsUi } from '../src/screen/cards';
import { SHEET_UI } from '../src/screen/sheet';
import { device, moment, type MomentParts } from './moment';

const PLAYERS: readonly Player[] = [
  { playerId: 'p1', name: 'Ana', deviceId: 'host' },
  { playerId: 'p2', name: 'Ben', deviceId: 'me' },
];

/** The `run`th Match this phone ran, won by Ana 7–5. */
function won(run: number): LastMatch {
  return { reason: 'ended', detail: '', run, players: PLAYERS, result: { scores: { p1: 7, p2: 5 } } };
}

/** The lobby after the Match `run`, which closed. */
const after = (run: number): MomentParts => ({ play: { running: false, last: won(run) } });
/** The Match after `run` runs. */
const during = (run: number): MomentParts => ({ play: { running: true, last: won(run) } });

/** The Host `host` and the Peer `me` at table ABCD. */
const ROSTER = [device('host'), device('me')];
const HOST: MomentParts = { role: 'host', self: 'host', roster: ROSTER };
/** A Peer in its Session. */
const PEER: MomentParts = { role: 'peer', self: 'me', roster: ROSTER, status: 'ready', health: { since: 0, wasIn: true } };

/** An iPhone that finished a Match: the offer on the result card and as the sheet's row; once spent (`dismissed`), the row alone. */
const SITUATION: Situation = { platform: 'ios', installed: false, inApp: false, finished: 1, dismissed: false };
const DUE = installOffer(SITUATION);
const SPENT = installOffer({ ...SITUATION, dismissed: true });
const INSTALLED = installOffer({ ...SITUATION, installed: true });
const PITCH = DUE.row!;

const CLOSE: Act = { do: 'close-result' };
const INSTALL: Act = { do: 'install', from: 'card' };

/**
 * One phone's HUD at moments in a row: each remembers what the person did (`rememberCards`, the sheet open or folded
 * as `open` says), counts the offers it spent, and describes the cards with the Ui that leaves.
 */
function phone(base: MomentParts) {
  let cards: CardsUi = CARDS_UI;
  let spent = 0;
  return {
    get spent() {
      return spent;
    },
    see(parts: MomentParts = {}, did?: Act, open = false) {
      const at = (ui: CardsUi) => moment({ ...base, ...parts, ui: { sheet: { ...SHEET_UI, open }, cards: ui } });
      const r = rememberCards(cards, at(cards), did);
      cards = r.ui;
      if (r.spendOffer) spent += 1;
      return describeCards(at(cards));
    },
  };
}

describe('The result card', () => {
  it('shows how the last Match ended once it closed: on a Peer, who starts the next game, and that a tap closes it', () => {
    expect(phone(PEER).see(after(1)).result).toEqual({
      headline: 'Ana wins 7–5',
      detail: undefined,
      player: 0,
      next: 'The first phone starts the next game',
      actions: undefined,
      refusal: undefined,
      offer: undefined,
      close: { label: 'Tap to close', act: { do: 'close-result' } },
    });
  });

  it('on the Host offers Play again and Change game, and no tap closes it', () => {
    expect(phone(HOST).see(after(1)).result).toEqual({
      headline: 'Ana wins 7–5',
      detail: undefined,
      player: 0,
      next: undefined,
      actions: [
        { label: 'Play again', act: { do: 'play-again' } },
        { label: 'Change game', act: { do: 'change-game' } },
      ],
      refusal: undefined,
      offer: undefined,
      close: undefined,
    });
  });

  it('says why a Match closed without a result; Maker mode adds the runtime’s words', () => {
    const lost: MomentParts = { play: { last: { reason: 'link-lost', detail: 'relay closed', run: 1, players: PLAYERS } } };
    expect(phone(PEER).see(lost).result).toMatchObject({ headline: 'Connection lost', detail: undefined, player: undefined });
    expect(phone({ ...PEER, maker: true }).see(lost).result).toMatchObject({ headline: 'Connection lost', detail: 'relay closed' });
  });

  it('is not there before any Match closed, nor while one runs', () => {
    const p = phone(PEER);
    expect(p.see().result).toBeUndefined();
    expect(p.see({ play: { running: true } }).result).toBeUndefined();
    expect(p.see(during(1)).result).toBeUndefined();
    expect(phone(HOST).see(during(1)).result).toBeUndefined();
  });

  it('a Peer’s tap closes it for that Match; the next Match’s result shows again', () => {
    const p = phone(PEER);
    expect(p.see(after(1)).result).toBeDefined();
    expect(p.see(after(1), CLOSE).result).toBeUndefined();
    expect(p.see(after(1)).result).toBeUndefined();
    expect(p.see(during(1)).result).toBeUndefined();
    expect(p.see(after(2)).result).toMatchObject({ headline: 'Ana wins 7–5' });
  });

  it('on the Host, the open sheet puts it away, Change game by the sheet it unfolds, and it stays away once the sheet folds', () => {
    // The page as it opens: the sheet unfolded.
    expect(describeCards(moment({ ...HOST, ...after(1) })).result).toBeUndefined();
    const host = phone(HOST);
    expect(host.see(after(1)).result).toBeDefined();
    expect(host.see(after(1), { do: 'change-game' }, true).result).toBeUndefined();
    expect(host.see(after(1)).result).toBeUndefined();
    expect(host.see(after(2)).result).toBeDefined();
    expect(host.see(after(2), undefined, true).result).toBeUndefined();
    expect(host.see(after(2)).result).toBeUndefined();
  });
});

describe('Play again, refused', () => {
  const REFUSED: MomentParts = { ...HOST, lobby: { againRefusal: { why: 'table-changed' } } };

  it('says why under the buttons once tapped, until the refusal is gone', () => {
    const host = phone(REFUSED);
    expect(host.see(after(1)).result).toMatchObject({ refusal: undefined });
    expect(host.see(after(1), { do: 'play-again' }).result?.refusal).toBe('The table changed since the last game');
    expect(host.see(after(1)).result?.refusal).toBe('The table changed since the last game');
    expect(host.see({ ...after(1), lobby: {} }).result).toMatchObject({ refusal: undefined });
    // Gone once: a refusal that comes back waits for the next tap.
    expect(host.see(after(1)).result).toMatchObject({ refusal: undefined });
  });

  it('is not said on the next result card', () => {
    const host = phone(REFUSED);
    host.see(after(1), { do: 'play-again' });
    expect(host.see(during(1)).result).toBeUndefined();
    expect(host.see(after(2)).result).toMatchObject({ headline: 'Ana wins 7–5', refusal: undefined });
  });

  it('a Play again that started its Match is no refusal, though the lobby then refuses another as running', () => {
    const match: MatchInfo = { matchId: 'm2', seed: 1, tickHz: 60, players: PLAYERS, devices: [], tiles: [], bounds: { x: 0, y: 0, w: 0, h: 0 } };
    const host = phone(HOST);
    const started = host.see({ ...after(1), lobby: { againRefusal: { why: 'running' }, match } }, { do: 'play-again' });
    expect(started.result).toMatchObject({ refusal: undefined });
  });
});

describe('The help card', () => {
  /** A Peer looking for its table since `since`. */
  const JOINING: MomentParts = { ...PEER, status: 'searching', health: { since: 1000, wasIn: false } };
  const due = 1000 + HELP_AFTER_MS;

  it('waits `HELP_AFTER_MS` without getting in, and names that moment to describe again', () => {
    const cards = phone(JOINING).see({ now: due - 1 });
    expect(cards.help).toBeUndefined();
    expect(cards.again).toBe(due);
  });

  it('then says what to check, with Try again and the code field', () => {
    const cards = phone(JOINING).see({ now: due });
    expect(cards.help).toEqual({
      headline: 'Table ABCD not found yet',
      advice: ['Check that the first phone shows ABCD, and keep its screen on.', HOTSPOT],
      retry: { label: 'Try again', act: { do: 'retry' } },
      join: 'Join',
    });
    expect(cards.again).toBeUndefined();
  });

  it('waits while a result card is on show, and shows once that is closed', () => {
    const lost: MomentParts = { ...after(1), status: 'reconnecting', health: { since: 1000, wasIn: true } };
    const p = phone(PEER);
    const held = p.see({ ...lost, now: due - 1 });
    expect(held).toMatchObject({ help: undefined, again: undefined });
    expect(held.result).toBeDefined();
    expect(p.see({ ...lost, now: due - 1 }, CLOSE)).toMatchObject({ result: undefined, help: undefined, again: due });
    expect(p.see({ ...lost, now: due }).help?.headline).toBe('Still reconnecting to table ABCD');
  });

  it('is never on the Host, nor while a Match runs, nor once in', () => {
    const late: MomentParts = { status: 'reconnecting', health: { since: 0, wasIn: true }, now: HELP_AFTER_MS * 3 };
    expect(phone(HOST).see(late)).toMatchObject({ help: undefined, again: undefined });
    expect(phone(PEER).see({ ...late, play: { running: true, last: won(1) } })).toMatchObject({ help: undefined, again: undefined });
    expect(phone(PEER).see({ now: HELP_AFTER_MS * 3 })).toMatchObject({ help: undefined, again: undefined });
  });
});

describe('The install offer on the result card', () => {
  it('a card that shows while the offer is due carries it', () => {
    expect(phone(PEER).see({ ...after(1), offer: DUE }).result?.offer).toEqual(PITCH);
  });

  it('a Peer’s card the next Match replaced does not spend it: the next card brings it back', () => {
    const p = phone(PEER);
    p.see({ ...after(1), offer: DUE });
    p.see({ ...during(1), offer: DUE });
    expect(p.spent).toBe(0);
    expect(p.see({ ...after(2), offer: DUE }).result?.offer).toEqual(PITCH);
    expect(p.spent).toBe(0);
  });

  it('a tap that closes the card spends it, once; the next card carries none', () => {
    const p = phone(PEER);
    p.see({ ...after(1), offer: DUE });
    p.see({ ...after(1), offer: DUE }, CLOSE);
    expect(p.spent).toBe(1);
    p.see({ ...during(1), offer: SPENT });
    expect(p.see({ ...after(2), offer: SPENT }).result).toMatchObject({ offer: undefined });
    p.see({ ...after(2), offer: SPENT }, CLOSE);
    expect(p.spent).toBe(1);
  });

  it('Install on the card spends it and leaves the card open with the offer; closing it then spends nothing more', () => {
    const p = phone(PEER);
    p.see({ ...after(1), offer: DUE });
    const used = p.see({ ...after(1), offer: DUE }, INSTALL);
    expect(p.spent).toBe(1);
    expect(used.result?.offer).toEqual(PITCH);
    expect(p.see({ ...after(1), offer: SPENT }).result?.offer).toEqual(PITCH);
    p.see({ ...after(1), offer: SPENT }, CLOSE);
    expect(p.spent).toBe(1);
  });

  it('leaves the card once the app is installed', () => {
    const p = phone(PEER);
    p.see({ ...after(1), offer: DUE });
    expect(p.see({ ...after(1), offer: INSTALLED }).result).toMatchObject({ offer: undefined });
  });

  it('the Host’s card goes only by its person’s hand: the Match its Play again started spends it', () => {
    const host = phone(HOST);
    host.see({ ...after(1), offer: DUE });
    host.see({ ...during(1), offer: DUE });
    expect(host.spent).toBe(1);
  });
});

describe('The pause card', () => {
  it('is the Play’s notice', () => {
    const notice: RunNotice = { kind: 'paused', headline: 'Waiting for Ben', detail: 'the game goes on when Ben is back', player: 1 };
    expect(phone(PEER).see({ play: { running: true, notice } }).pause).toEqual({ headline: 'Waiting for Ben', detail: 'the game goes on when Ben is back', player: 1 });
    expect(phone(HOST).see({ play: { running: true } }).pause).toBeUndefined();
  });
});
