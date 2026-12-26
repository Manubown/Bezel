import type { Session } from '@mgc/core';
import type { Manifest } from '@mgc/sdk';
import { gameList } from './gamelist';
import { adviceLine } from './hud/advice';
import { helpCard, pauseCard, resultCard } from './hud/cards';
import { inAppBanner } from './hud/install';
import { hostSheet } from './hud/sheet';
import { peerStrip } from './hud/strip';
import type { Installer } from './installer';
import { keepLastGame } from './lastgame';
import type { Lobby } from './lobby';
import type { Play } from './play';
import type { ProfileWatch } from './profile';
import type { Recorder } from './recorder';
import { UNTOUCHED, describeScreen, remember, type Act, type Moment, type Screen, type Ui } from './screen';
import { joinAddress, otherSession, sessionCode } from './sessioncode';
import type { SoundSetting } from './sound';

export interface HudOptions {
  session: Session;
  lobby: Lobby;
  /** The room code Peers join with. */
  code: string;
  /** Every discovered Game. The Host's sheet offers players the featured ones and a maker all of them (`gamelist.ts`). */
  games: readonly Manifest[];
  /** This Device's part in Matches (`play.ts`): the HUD refreshes on its every change, and the sheet's End game ends the Match. */
  play: Play;
  /** The session log this page keeps; the HUD offers its export in Maker mode. */
  log: Pick<Recorder, 'export' | 'clear' | 'count'>;
  /**
   * Maker mode (`maker.ts`): what players never see is shown (every Game, the clock figures and words, the game log,
   * the session log's export and clear), and the Host's join address carries the flag. Off, the HUD speaks to players.
   */
  maker: boolean;
  /**
   * The install offer (`installer.ts`): the in-app-browser banner on every Device, the offer on the result card, and the
   * Host's sheet row. A Peer's strip carries no row: its two lines are the phone's status.
   */
  install: Installer;
  /** This Device's sound setting (`sound.ts`): a switch on the Host's sheet and on a Peer's strip. */
  sound: SoundSetting;
  /** This Device's profile (`profile.ts`): what its browser can do decides some of the words. */
  profile: ProfileWatch;
}

export interface Hud {
  /** The description on show; replaced at each refresh. */
  readonly screen: Screen;
}

/**
 * The platform overlay: the Host's bottom sheet (join code, Game, template, Controllers, Player slots with names and
 * bots, Start, game log, and the roster in Tile order with its move buttons) or a Peer's top strip with its help card,
 * plus the last Match's close (its result, or why it stopped; on the Host with Play again and Change game; the install
 * offer under it) and a paused Match's notice on every Device, on the Host the advice line, and inside another app's
 * browser the banner. What shows is the description (`describeScreen`, `screen.ts`); one module per surface maps its
 * slice to the page and reports what the person did (`hud/sheet.ts`, `hud/strip.ts`, `hud/cards.ts`, `hud/advice.ts`,
 * `hud/install.ts`; what they share is `hud/shared.ts`). This loop is the only place a description is made and the only
 * place an act reaches the lobby, the Play, the Session or the address. A renderer keeps what belongs to its own
 * element alone: the corner's fade, the offer's question to the browser, the Host's log row.
 */
export async function openHud(root: HTMLElement, o: HudOptions): Promise<Hud> {
  const { session, lobby, play, log, install, sound, profile, code, maker, games } = o;
  const host = session.role === 'host';
  /** The Games this phone offers (`gamelist.ts`): the featured ones, in Maker mode every Game. */
  const offered = gameList(games, maker);
  let ui: Ui = UNTOUCHED;
  let shown: Screen;
  /** The screen's next change by itself (`Screen.again`). */
  let timer: number | undefined;

  // Built once, in the order they stack: the panel fills the root and the lines are prepended above it, the banner first;
  // the cards are added to the page in the order they cover each other.
  const drawSheet = host ? await hostSheet(root, perform, o) : undefined;
  const drawStrip = host ? undefined : peerStrip(root, perform, o);
  const drawAdvice = host ? adviceLine(root) : undefined;
  const drawBanner = inAppBanner(root);
  const drawResult = resultCard(perform, o, host);
  const drawHelp = helpCard(perform, code);
  const drawPause = pauseCard();

  function moment(): Moment {
    return { now: performance.now(), code, maker, session, lobby, play, games, profile: profile.now, offer: install.offer(), sound: sound.on, ui };
  }

  /** Remembers what changed or what the person did (`did`, its effect already taken), describes the screen and draws it. */
  function refresh(did?: Act): void {
    const m = moment();
    const next = remember(m, did);
    ui = next.ui;
    if (next.spendOffer) install.dismiss();
    shown = describeScreen({ ...m, ui, offer: next.spendOffer ? install.offer() : m.offer });
    const { panel } = shown;
    if (panel.kind === 'sheet') drawSheet?.(panel);
    else drawStrip?.(panel);
    drawResult(shown.result);
    drawHelp(shown.help);
    drawPause(shown.pause);
    drawAdvice?.(shown.advice);
    drawBanner(shown.banner);
    clearTimeout(timer);
    timer = shown.again === undefined ? undefined : window.setTimeout(changed, shown.again - m.now);
  }

  /** An input changed: nothing the person did. */
  function changed(): void {
    refresh();
  }

  /** The person did `a`: its effect, then the screen. */
  function perform(a: Act): void {
    switch (a.do) {
      case 'pick-game': {
        // The Game Start starts is the lobby's pick (`lobby.picked`); a card picks another, here and on this Device's next visit.
        const game = offered.find((g) => g.id === a.id);
        if (game) {
          lobby.setGame(game);
          keepLastGame(game.id);
        }
        break;
      }
      case 'pick-template':
        lobby.setTemplate(a.id);
        break;
      case 'role':
        lobby.setRole(a.deviceId, a.role);
        break;
      case 'bot':
        lobby.setBot(a.slot, a.on);
        break;
      case 'name':
        lobby.setPlayers(lobby.players.map((p) => (p.playerId === a.playerId ? { ...p, name: a.name } : p)));
        break;
      case 'move':
        lobby.move(a.deviceId, a.delta);
        break;
      case 'start':
        lobby.start();
        break;
      case 'play-again':
        lobby.startAgain();
        break;
      case 'end':
        play.end();
        break;
      case 'retry':
        // The page joins the same code afresh.
        location.reload();
        break;
      case 'join-code': {
        // Joining a different Session means leaving this one: the page reopens as a Peer of that Session, with this
        // page's flags as written (`maker`, `noturn`, `lane`). On the Host its own code is refused in words
        // (`otherSession`, the sheet says why): the page stays, and so does every Peer of it. A Peer's help card joins
        // the code it is given, its own afresh.
        const to = host ? otherSession(a.code, code) : { code: sessionCode(a.code) };
        if (to && 'code' in to && to.code !== '') location.assign(joinAddress(location.href, to.code));
        break;
      }
      case 'export-log':
        void log.export();
        break;
      case 'sound':
        sound.set(a.on);
        break;
      // 'install': the offer's own button asked the browser (`wireOffer`); 'fold', 'change-game', 'close-result',
      // 'type-code': nothing beyond what the screen remembers.
    }
    refresh(a);
  }

  session.onChange(changed);
  lobby.onChange(changed);
  play.onChange(changed);
  install.onChange(changed);
  profile.onChange(changed);
  sound.onChange(changed);
  refresh();
  return {
    get screen() {
      return shown;
    },
  };
}
