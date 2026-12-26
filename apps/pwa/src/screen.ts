import type { DeviceId, Session } from '@mgc/core';
import type { TemplateId } from '@mgc/layout';
import type { Manifest, PlayerId } from '@mgc/sdk';
import type { Banner, InstallOffer } from './install';
import type { Lobby } from './lobby';
import type { Play } from './play';
import type { DeviceProfile } from './profile';
import { describeAdvice, describeBanner, describeCanvas, type CanvasView } from './screen/canvas';
import { CARDS_UI, describeCards, rememberCards, type CardsUi, type HelpView, type PauseView, type ResultView } from './screen/cards';
import { SHEET_UI, describeSheet, rememberSheet, type SheetUi, type SheetView } from './screen/sheet';
import { describeStrip, type StripView } from './screen/strip';

/** Everything the screen is described from, at one moment. */
export interface Moment {
  /** ms on the clock of `performance.now()` (the Session's `health().since` is on it too). */
  readonly now: number;
  /** The room code Peers join with. */
  readonly code: string;
  /** Maker mode (`maker.ts`): what players never see is shown. */
  readonly maker: boolean;
  readonly session: Pick<Session, 'self' | 'role' | 'status' | 'roster' | 'health' | 'clock'>;
  readonly lobby: Lobby;
  readonly play: Pick<Play, 'running' | 'notice' | 'last' | 'log'>;
  /** Every discovered Game's Manifest; what this phone offers is `gameList(games, maker)` (`gamelist.ts`). */
  readonly games: readonly Manifest[];
  readonly profile: DeviceProfile;
  /** What to offer for the home screen now (`installer.offer()`). */
  readonly offer: InstallOffer;
  /** This Device plays sound (`sound.ts`). */
  readonly sound: boolean;
  readonly ui: Ui;
}

/** What the person did. A renderer never builds an Act's meaning: it sends the one the description handed it, or one of these with what was typed or tapped. */
export type Act =
  | { readonly do: 'fold'; readonly open: boolean }
  | { readonly do: 'pick-game'; readonly id: string }
  | { readonly do: 'pick-template'; readonly id: TemplateId }
  | { readonly do: 'role'; readonly deviceId: DeviceId; readonly role: 'tile' | 'controller' }
  | { readonly do: 'bot'; readonly slot: number; readonly on: boolean }
  | { readonly do: 'name'; readonly playerId: PlayerId; readonly name: string }
  | { readonly do: 'move'; readonly deviceId: DeviceId; readonly delta: -1 | 1 }
  | { readonly do: 'start' | 'play-again' | 'end' | 'change-game' | 'close-result' | 'retry' | 'export-log' | 'type-code' }
  | { readonly do: 'install'; readonly from: 'card' | 'row' }
  | { readonly do: 'join-code'; readonly code: string }
  | { readonly do: 'sound'; readonly on: boolean };

/** A control, decided: its words, what it does, whether it can be used, whether it is pressed or checked. */
export interface Button {
  readonly label: string;
  readonly act: Act;
  readonly disabled?: true;
  readonly pressed?: boolean;
}

/** A status dot: `ok` in, `wait` on its way (neutral), `warn` a weak or lost connection (the warning colour), `off` not there. */
export type Dot = 'ok' | 'wait' | 'warn' | 'off';

/** UI-local state: what the person caused, and the little memory the rules need. Opaque outside its slice, except `sheet.open`. */
export interface Ui {
  readonly sheet: SheetUi;
  readonly cards: CardsUi;
}

/** Nothing done yet: the page as it opens. */
export const UNTOUCHED: Ui = { sheet: SHEET_UI, cards: CARDS_UI };

/** What this phone shows. A renderer shows what is set and hides what is undefined; it never compares two fields. */
export interface Screen {
  /** What the stage under the HUD draws. */
  readonly canvas: CanvasView;
  /** The Host's sheet or a Peer's strip, told apart by `kind`. */
  readonly panel: SheetView | StripView;
  readonly result: ResultView | undefined;
  readonly help: HelpView | undefined;
  readonly pause: PauseView | undefined;
  /** The Host's advice line. */
  readonly advice: string | undefined;
  /** Inside another app's browser: open the page in a browser of its own. */
  readonly banner: Banner | undefined;
  /** When to describe again if nothing else changes first, on `now`'s clock; undefined: only a change of an input alters the screen. */
  readonly again: number | undefined;
}

/**
 * Everything this phone shows at `m`, every surface from its own slice: the canvas, the Host's sheet or a Peer's strip,
 * the cards over the lobby or the Game, the Host's advice line, the in-app-browser banner, and the earliest time a
 * slice says its screen changes by itself.
 */
export function describeScreen(m: Moment): Screen {
  const strip = m.session.role === 'host' ? undefined : describeStrip(m);
  const cards = describeCards(m);
  // The earliest time a slice says its screen changes by itself.
  const again = Math.min(strip?.again ?? Infinity, cards.again ?? Infinity);
  return {
    canvas: describeCanvas(m),
    panel: strip ?? describeSheet(m),
    result: cards.result,
    help: cards.help,
    pause: cards.pause,
    advice: describeAdvice(m),
    banner: describeBanner(m),
    again: again === Infinity ? undefined : again,
  };
}

/**
 * The Ui after the inputs changed or the person did `did` (called AFTER `did`'s effect, so `m` already shows it), and
 * whether the install offer is spent by it (`installer.dismiss()`). The sheet remembers first: the cards read whether it
 * is open. A Ui nothing changed is returned as it was.
 */
export function remember(m: Moment, did?: Act): { readonly ui: Ui; readonly spendOffer: boolean } {
  const sheet = rememberSheet(m.ui.sheet, m, did);
  const cards = rememberCards(m.ui.cards, sheet === m.ui.sheet ? m : { ...m, ui: { sheet, cards: m.ui.cards } }, did);
  const ui = sheet === m.ui.sheet && cards.ui === m.ui.cards ? m.ui : { sheet, cards: cards.ui };
  return { ui, spendOffer: cards.spendOffer };
}
