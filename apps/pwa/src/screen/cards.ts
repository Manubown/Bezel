import { describeLast } from '../hud/shared';
import { spendsOffer, type CardEnd, type Pitch } from '../install';
import { HELP_AFTER_MS, describeJoin, type Joining } from '../join';
import type { LastMatch } from '../play';
import type { Act, Button, Moment } from '../screen';
import { refusalWords } from '../words';

/** What the cards remember of what the person did with them. */
export interface CardsUi {
  /** The `run` of the last Match whose result its person (a Peer's tap) or, on the Host, the unfolded sheet put away. */
  readonly away: number | undefined;
  /** The `run` of the last Match whose result card carried the install offer. */
  readonly offered: number | undefined;
  /** That card has not spent the offer yet (`spendsOffer`): it is still on show, or the next Match replaced it. */
  readonly unspent: boolean;
  /** The `run` of the result whose Play again was tapped and refused: its reason (`lobby.againRefusal`) shows for as long as it holds, on that card only. */
  readonly asked: number | undefined;
}

/** No card put away, none carried the offer, Play again not asked. */
export const CARDS_UI: CardsUi = { away: undefined, offered: undefined, unspent: false, asked: undefined };

/**
 * How the last Match ended, over the lobby on every Device that ran it: the winner, or why it closed. The Host's offers
 * Play again and Change game (the sheet unfolded); a Peer's says the first phone starts the next game, until tapped.
 * Below that, the install offer, on the card that carries it.
 */
export interface ResultView {
  readonly headline: string;
  /** Under the headline; undefined when there is nothing to add. */
  readonly detail: string | undefined;
  /** The place in the Match's Player list of the Player the headline names, whose colour it is shown in; undefined: nobody. */
  readonly player: number | undefined;
  /** A Peer's: who starts the next game. */
  readonly next: string | undefined;
  /** The Host's: Play again, Change game. */
  readonly actions: readonly Button[] | undefined;
  /** Under the actions: why the tapped Play again was refused, in the words players read; undefined while it was not, or no longer is. */
  readonly refusal: string | undefined;
  /** The install offer this card carries, spent or not; undefined when it carries none, or the app was installed. */
  readonly offer: Pitch | undefined;
  /** A Peer's: a tap on the card (but on its offer) closes it; the hint says so. */
  readonly close: Button | undefined;
}

/**
 * Over the lobby until a Peer gets in, after `HELP_AFTER_MS` of trying: what to check, Try again (the page joins the
 * same code afresh) and the code, to correct it (the code field sends what is typed, `{ do: 'join-code' }`).
 */
export interface HelpView {
  readonly headline: string;
  readonly advice: readonly string[];
  readonly retry: Button;
  /** The code field's button. */
  readonly join: string;
}

/** Over a running Match on every Device, the Play's notice: that this phone reconnects, who a pause waits for, or (Host) that its own view stopped. */
export interface PauseView {
  readonly headline: string;
  readonly detail: string;
  /** The place in the Match's Player list of the Player the headline names, whose colour it is shown in; undefined: nobody. */
  readonly player: number | undefined;
}

const NEXT = 'The first phone starts the next game';
const ACTIONS: readonly Button[] = [
  { label: 'Play again', act: { do: 'play-again' } },
  { label: 'Change game', act: { do: 'change-game' } },
];
const CLOSE: Button = { label: 'Tap to close', act: { do: 'close-result' } };
const RETRY: Button = { label: 'Try again', act: { do: 'retry' } };
const JOIN = 'Join';

/**
 * What the cards remember after the inputs changed or the person did `did`, and whether the install offer is spent by it.
 * - The result is put away by its person's tap on a Peer, and on the Host by the unfolded sheet, which carries the last
 *   Match in its line, and Start: the card has done its part. Change game unfolds the sheet (`rememberSheet`), which
 *   puts it away.
 * - A card that shows while the offer is due for a card (`m.offer.card`) carries it. Once its person closes that card or
 *   taps Install on it, the offer is spent, once, and does not return to a card; the Host's card goes only by its
 *   person's hand (Play again, Change game, the sheet); a Peer's the next Match replaced leaves it for the next one
 *   (`spendsOffer`).
 * - A tapped Play again that was refused is remembered on its card until `againRefusal` is gone or the next result
 *   arrives. A Play again that started froze its Match (`lobby.match`): the `againRefusal` that then reads 'running' is
 *   no refusal of the tap.
 */
export function rememberCards(ui: CardsUi, m: Moment, did: Act | undefined): { readonly ui: CardsUi; readonly spendOffer: boolean } {
  const host = m.session.role === 'host';
  const { last, running } = m.play;
  const run = last?.run;
  const away = (host ? m.ui.sheet.open : did?.do === 'close-result') ? run : ui.away;
  const shows = !running && run !== undefined && run !== away;
  let { offered, unspent } = ui;
  let spendOffer = false;
  if (unspent) {
    const end: CardEnd | undefined =
      did?.do === 'install' && did.from === 'card' ? 'used' : shows && run === offered ? undefined : !host && (running || run !== offered) ? 'replaced' : 'closed';
    if (end) {
      unspent = false;
      spendOffer = spendsOffer(end);
    }
  }
  if (shows && offered !== run && m.offer.card !== undefined) {
    offered = run;
    unspent = true;
  }
  const asked = m.lobby.againRefusal === undefined ? undefined : did?.do === 'play-again' && m.lobby.match === undefined && shows ? run : ui.asked === run ? run : undefined;
  const same = away === ui.away && offered === ui.offered && unspent === ui.unspent && asked === ui.asked;
  return { ui: same ? ui : { away, offered, unspent, asked }, spendOffer };
}

/**
 * The cards over the lobby or the Game: the result card, a Peer's help card and the pause card, and when the help card
 * is due if nothing else changes first. While a Match runs only the pause card shows. One card at a time over the lobby:
 * the help card waits while the result card is on show (`describeJoin`).
 */
export function describeCards(m: Moment): {
  readonly result: ResultView | undefined;
  readonly help: HelpView | undefined;
  readonly pause: PauseView | undefined;
  readonly again: number | undefined;
} {
  const host = m.session.role === 'host';
  const { last, running, notice } = m.play;
  // The unfolded sheet carries the last Match in its line: the Host's card is away while it is open.
  const result = running || !last || last.run === m.ui.cards.away || (host && m.ui.sheet.open) ? undefined : resultView(m, last, host);
  const pause: PauseView | undefined = notice && { headline: notice.headline, detail: notice.detail, player: notice.player };
  if (host || running) return { result, help: undefined, pause, again: undefined };
  // Since when this phone has been trying to get in, and whether it was ever in: the Session's, its `since` on `now`'s clock.
  const health = m.session.health();
  const joining: Joining = { code: m.code, status: m.session.status, waited: m.now - health.since, wasIn: health.wasIn, resultCard: result !== undefined };
  const help = describeJoin(joining)?.help;
  // The card's time has not come yet: describe again when it does. A result card holding it back is closed by a tap,
  // which describes again.
  const due = joining.waited < HELP_AFTER_MS && describeJoin({ ...joining, waited: HELP_AFTER_MS })?.help !== undefined;
  return { result, help: help && { headline: help.headline, advice: help.advice, retry: RETRY, join: JOIN }, pause, again: due ? health.since + HELP_AFTER_MS : undefined };
}

/** The result card for `last`, on the Host's or on a Peer's page. */
function resultView(m: Moment, last: LastMatch, host: boolean): ResultView {
  const { headline, detail, player } = describeLast(last, m.maker);
  const refused = host && m.ui.cards.asked === last.run ? m.lobby.againRefusal : undefined;
  return {
    headline,
    detail: detail === '' ? undefined : detail,
    player,
    next: host ? undefined : NEXT,
    actions: host ? ACTIONS : undefined,
    refusal: refused && refusalWords(refused),
    // The card carries the offer from the moment it shows while one is due for a card (`rememberCards` keeps that), and
    // keeps it once spent; installed from it, the offer is gone, the sheet's row with it.
    offer: m.ui.cards.offered === last.run || m.offer.card !== undefined ? m.offer.row : undefined,
    close: host ? undefined : CLOSE,
  };
}
