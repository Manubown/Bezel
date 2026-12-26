import type { DeviceId, RosterEntry } from '@mgc/core';
import type { TemplateId } from '@mgc/layout';
import type { PlayerId } from '@mgc/sdk';
import { TEMPLATE_WORDS, cardLine, gameList } from '../gamelist';
import type { LogLine } from '../gamelog';
import { describeLast } from '../hud/shared';
import type { Pitch } from '../install';
import type { Lobby, Refusal } from '../lobby';
import { placementHint } from '../placement';
import type { GameLog } from '../play';
import type { Act, Button, Dot, Moment } from '../screen';
import { otherSession } from '../sessioncode';
import { linkWords, refusalWords, seatWords } from '../words';
import type { MetaPart } from './strip';

/** What the sheet remembers between changes: the fold, and what it needs to follow the Match, the other phones and the person's taps. */
export interface SheetUi {
  /** Unfolded. */
  readonly open: boolean;
  /** A Match ran here at the last change: the fold follows the Match. */
  readonly running: boolean;
  /** Another phone was ready at the last change. */
  readonly peerReady: boolean;
  /** One becoming ready has folded the sheet; it does so only once. */
  readonly foldedForPeer: boolean;
  /** Start was tapped and refused with the Game `game` picked (undefined: none was); undefined: not asked, or its refusal is gone. */
  readonly asked: { readonly game: string | undefined } | undefined;
  /** Why the code typed into "Join a different table" was refused, in words; undefined: nothing to say. */
  readonly otherRefusal: string | undefined;
}

/** The sheet as the page opens: unfolded, nothing asked. */
export const SHEET_UI: SheetUi = { open: true, running: false, peerReady: false, foldedForPeer: false, asked: undefined, otherRefusal: undefined };

/** The bar the sheet folds to; while a Match runs, folded, the corner pill (`index.html` `.sheet[data-playing]`). */
export interface BarView {
  /** '2 phones · in a row' in the lobby; 'Pong · playing' (or 'paused', and in Maker mode its faults) while a Match runs here. */
  readonly meta: string;
  /** 'Hide' unfolded, 'Setup' folded: the whole bar is this button. */
  readonly action: Button;
  /** Maker mode, while a Match runs: the game log's newest line, 'fault · …'; undefined otherwise. */
  readonly log: { readonly kind: LogLine['kind']; readonly text: string } | undefined;
}

/** A phone's connection in a dot and words (`linkWords`): nothing of either for this phone itself. */
export interface LinkView {
  readonly dot: Dot | undefined;
  readonly text: string;
}

/** A phone in the roster, as it lies (`.roster`). */
export interface PhoneRow {
  /** Everything the row says but its connection: the list is rebuilt only when a key changes, so a tap on ◀ ▶ is never lost to a clock report. */
  readonly key: string;
  readonly deviceId: DeviceId;
  /** '1' on the first Tile, 'C' a Controller, '·' a phone that is gone. */
  readonly n: string;
  /** 'This phone', else the name the roster gives it. */
  readonly who: string;
  /** Joined with ' · ': where it lies, the Player at it in their colour, 'joins the next game'; 'Controller'; 'disconnected'. */
  readonly meta: readonly MetaPart[];
  /** ◀ ▶ along the Tile order; undefined for a phone that is gone. */
  readonly moves: readonly [earlier: Button, later: Button] | undefined;
  /** Its connection (`linkWords`); undefined for a phone that is gone. */
  readonly link: LinkView | undefined;
  /** Gone from the Session (`.pending`). */
  readonly lost: boolean;
}

/** A Game card: its name, `cardLine`, checked (`pressed`) when it is the Game Start starts or the Match runs. */
export interface GameCard extends Button {
  readonly id: string;
  readonly line: string;
}

/** How the phones lie, for a Game that names more than one template: checked (`pressed`) as they lie now. */
export interface TemplateChoice extends Button {
  readonly id: TemplateId;
}

/** A present phone's chip in the Controllers block: pressed, it is held in hand. */
export interface Chip extends Button {
  readonly deviceId: DeviceId;
}

/** The Controllers block, for a Game that takes phones in hand. */
export interface ControllersView {
  readonly label: string;
  /** After the label, smaller. */
  readonly note: string;
  readonly chips: readonly Chip[];
}

/** A row of the Players list (`lobby.lineup`). */
export interface PlayerRow {
  /** Who plays where: the rows are rebuilt only when a key changes, so typing a name is never interrupted. */
  readonly key: string;
  /** 'P1'. */
  readonly n: string;
  /** The row's Player; undefined: an empty row, its `seat` in the Player's place. */
  readonly player:
    | {
        readonly playerId: PlayerId;
        readonly name: string;
        /** Their place in the Players list, whose colour the Games draw them in (`inColour`). */
        readonly colour?: number;
        /** The name can be changed: not while a Match is frozen. */
        readonly editable: boolean;
        /** The name field's spoken label. */
        readonly aria: string;
      }
    | undefined;
  /** Where the Player plays, or why the row is empty (`seatWords`); may be empty. */
  readonly seat: string;
  /** The row's Bot chip, pressed while a bot plays the slot, with its spoken label. */
  readonly bot: (Button & { readonly aria: string }) | undefined;
}

/** The Start line: a refused Start's reason (a warning), else the last Match (news, `last`). */
export interface ReasonView {
  readonly text: string;
  readonly last: boolean;
}

/**
 * The Host's bottom sheet, top to bottom the steps of getting a Session going (spec D4): the roster in the order the
 * phones lie, a card per Game, the template picker, Controllers, Player slots, Start or End game and the reason line; then
 * the game log (Maker mode), the install offer's row, this phone's sound switch, and the refusal of "Join a different table".
 */
export interface SheetView {
  readonly kind: 'sheet';
  /** Unfolded. */
  readonly open: boolean;
  /** A Match runs here: folded, the bar is a corner pill. */
  readonly playing: boolean;
  readonly bar: BarView;
  /** Tiles in Tile order, then Controllers, then the phones that are gone. */
  readonly phones: readonly PhoneRow[];
  /** The Games this phone offers (`gameList`). */
  readonly games: readonly GameCard[];
  /** undefined: the picked Game names fewer than two templates. */
  readonly templates: readonly TemplateChoice[] | undefined;
  /** undefined: the picked Game takes no Controllers. */
  readonly controllers: ControllersView | undefined;
  readonly players: readonly PlayerRow[];
  /** undefined while a Match is frozen or no Game is picked. */
  readonly start: Button | undefined;
  /** While a Match runs here. */
  readonly end: Button | undefined;
  readonly reason: ReasonView | undefined;
  /** Maker mode, when it has lines: the game log, oldest first; the sheet lists it newest first. */
  readonly log: Pick<GameLog, 'lines' | 'version'> | undefined;
  /** The install offer's row (`installOffer`): for good after this Device's first finished Match, unless installed. */
  readonly install: Pitch | undefined;
  /** This phone's sound switch: pressed while it plays sound. */
  readonly sound: Button;
  /** Why the code typed into "Join a different table" was refused. */
  readonly otherRefusal: string | undefined;
}

const DISABLED = { disabled: true } as const;
const START: Act = { do: 'start' };
const END: Button = { label: 'End game', act: { do: 'end' } };
/** A Game whose Players are the phones in hand (`seats: 'controllers'`), and one that takes Controllers beside the Tiles' Players. */
const PLAYERS_PHONES = { label: 'Players’ phones', note: 'each phone pressed here is held by one Player; the board stays on the table' } as const;
const CONTROLLERS = { label: 'Controllers', note: 'held in hand, not on the table' } as const;

/**
 * The sheet's memory after the inputs changed or the person did `did` (its effect already in `m`). The bar folds and
 * unfolds it, the result card's Change game unfolds it, a Match starting here folds it, the first other phone to become
 * ready folds it once; a refused Start is remembered while its refusal holds, a refused table code until the next one is
 * typed. Returns `ui` itself when nothing changed.
 */
export function rememberSheet(ui: SheetUi, m: Moment, did: Act | undefined): SheetUi {
  const { lobby, session } = m;
  let open = did?.do === 'fold' ? did.open : did?.do === 'change-game' ? true : ui.open;
  // The sheet folds away while the Host's Tile shows the Game and stays folded after: the result card offers what comes next.
  const running = m.play.running;
  if (running && !ui.running) open = false;
  // The first other phone to become ready (awake and synced) in the lobby folds the sheet to its bar, so this phone's
  // own number shows too; only once, so a person who opens the sheet again keeps it open.
  const self = session.self.deviceId;
  const peerReady = session.roster().some((e) => e.present && e.link !== 'asleep' && e.sync.synced && e.info.deviceId !== self);
  const foldsForPeer = peerReady && !ui.peerReady && !ui.foldedForPeer && !lobby.match;
  if (foldsForPeer) open = false;
  const foldedForPeer = ui.foldedForPeer || foldsForPeer;
  // A tapped Start was refused: its reason (`lobby.refusal`) shows for as long as it holds.
  const asked = refusedStart(ui.asked, lobby) ? ui.asked : did?.do === 'start' && !lobby.match && lobby.refusal ? { game: lobby.picked?.id } : undefined;
  // This Session's own code is refused in words (`otherSession`) until another code is typed; an accepted one leaves the page.
  const to = did?.do === 'join-code' ? otherSession(did.code, m.code) : undefined;
  const otherRefusal = did?.do === 'type-code' ? undefined : to ? ('refusal' in to ? to.refusal : undefined) : ui.otherRefusal;
  if (open === ui.open && running === ui.running && peerReady === ui.peerReady && foldedForPeer === ui.foldedForPeer && asked === ui.asked && otherRefusal === ui.otherRefusal) return ui;
  return { open, running, peerReady, foldedForPeer, asked, otherRefusal };
}

/** What the Host's sheet shows at `m`. */
export function describeSheet(m: Moment): SheetView {
  const { lobby, play, maker } = m;
  const { layout, match, picked } = lobby;
  const { open } = m.ui.sheet;
  const frozen = match !== undefined;
  /** The Game the running Match runs, else the picked one. */
  const running = m.games.find((g) => g.id === lobby.game) ?? picked;
  // The game log, in Maker mode: its newest line on the folded bar while a Match runs, every line in the sheet.
  const newest = maker && play.running ? play.log.lines.at(-1) : undefined;
  // The Game Start starts is the lobby's pick; while a Match is frozen, the card of the Game it runs is checked.
  const checked = (frozen ? running : picked)?.id;
  // The templates the picked Game names (the lobby lays the phones in the first), offered only when there is a choice.
  const offered = lobby.templates;
  const described = play.last && describeLast(play.last, maker);
  const lastLine = described && [described.headline, described.detail].filter(Boolean).join(' · ');
  // A refused Start's reason stays for as long as it holds; a Match starting, or another Game picked, ends it too.
  const refused = refusedStart(m.ui.sheet.asked, lobby);
  return {
    kind: 'sheet',
    open,
    playing: play.running,
    bar: {
      meta: barMeta(m, running?.name),
      action: { label: open ? 'Hide' : 'Setup', act: { do: 'fold', open: !open } },
      log: newest && { kind: newest.kind, text: `${newest.kind} · ${newest.text}` },
    },
    phones: phoneRows(m),
    games: gameList(m.games, maker).map((g): GameCard => ({ id: g.id, label: g.name, line: cardLine(g), act: { do: 'pick-game', id: g.id }, pressed: g.id === checked, ...(frozen && DISABLED) })),
    templates:
      offered.length < 2
        ? undefined
        : offered.map((t): TemplateChoice => ({ id: t, label: `${TEMPLATE_WORDS[t][0]!.toUpperCase()}${TEMPLATE_WORDS[t].slice(1)}`, act: { do: 'pick-template', id: t }, pressed: t === layout?.template, ...(frozen && DISABLED) })),
    // Phones in hand only for a Game that takes them; a pressed chip is a Controller: out of the Layout, held in hand.
    controllers: lobby.takesControllers ? { ...(lobby.seats === 'controllers' ? PLAYERS_PHONES : CONTROLLERS), chips: chips(m) } : undefined,
    players: playerRows(m),
    start: picked && !frozen ? { label: `Start ${picked.name}`, act: START } : undefined,
    end: play.running ? END : undefined,
    reason: refused ? { text: refusalWords(refused), last: false } : lastLine && !frozen ? { text: `Last game: ${lastLine}`, last: true } : undefined,
    log: maker && play.log.lines.length > 0 ? play.log : undefined,
    install: m.offer.row,
    sound: { label: 'Sound', act: { do: 'sound', on: !m.sound }, pressed: m.sound },
    otherRefusal: m.ui.sheet.otherRefusal,
  };
}

/** The refusal a tapped Start met, for as long as it holds: no Match frozen since, and the same Game picked. */
function refusedStart(asked: SheetUi['asked'], lobby: Lobby): Refusal | undefined {
  return asked && !lobby.match && asked.game === lobby.picked?.id ? lobby.refusal : undefined;
}

/** The bar's line: the running Game and whether it plays (with its faults in Maker mode), else the phones on the table and how they lie. */
function barMeta({ lobby: { layout }, play, maker }: Moment, game: string | undefined): string {
  if (play.running && game !== undefined) {
    const faults = maker ? play.log.faults : 0;
    return `${game} · ${play.notice && play.notice.kind !== 'view-stopped' ? 'paused' : 'playing'}${faults ? ` · ${faults} fault${faults === 1 ? '' : 's'}` : ''}`;
  }
  const placed = layout?.devices.length ?? 0;
  return `${placed} phone${placed === 1 ? '' : 's'}${layout ? ` · ${TEMPLATE_WORDS[layout.template]}` : ''}`;
}

/** 'This phone' for this Device, else the name the roster gives it. */
function nameOf(m: Moment, e: RosterEntry): string {
  return e.info.deviceId === m.session.self.deviceId ? 'This phone' : e.info.name;
}

/** One chip per present phone, pressed when it is a Controller; none can change while a Match is frozen. */
function chips(m: Moment): Chip[] {
  const { lobby } = m;
  return m.session
    .roster()
    .filter((e) => e.present)
    .map((e): Chip => {
      const deviceId = e.info.deviceId;
      const pressed = lobby.roleOf(deviceId) === 'controller';
      return { deviceId, label: nameOf(m, e), act: { do: 'role', deviceId, role: pressed ? 'tile' : 'controller' }, pressed, ...(lobby.match && DISABLED) };
    });
}

/** The Players list, row by row (`lobby.lineup`): the names editable in the lobby, in the colour of their place in the Players list. */
function playerRows({ lobby }: Moment): PlayerRow[] {
  const { match, lineup } = lobby;
  const listed = match?.players ?? lobby.players;
  return lineup.map(({ n, player: p, at, bot }): PlayerRow => {
    const seat = seatWords(at);
    const colour = p ? listed.findIndex((x) => x.playerId === p.playerId) : -1;
    return {
      key: `${match ? 'frozen' : 'open'}|${n}:${p?.playerId ?? ''}@${seat}:${bot?.on ?? ''}`,
      n: `P${n}`,
      player: p && { playerId: p.playerId, name: p.name, ...(colour >= 0 && { colour }), editable: !match, aria: `Player ${n} name` },
      seat,
      // A pressed Bot chip: the host game plays that slot.
      bot: bot && { label: 'Bot', aria: `Player ${n} is a bot`, act: { do: 'bot', slot: bot.slot, on: !bot.on }, pressed: bot.on },
    };
  });
}

/** The roster: the Tiles in Tile order, then the Controllers, then the phones that are gone. */
function phoneRows(m: Moment): PhoneRow[] {
  const { lobby, maker } = m;
  const { layout, match } = lobby;
  const self = m.session.self.deviceId;
  const entries = m.session.roster();
  const byId = new Map(entries.map((e) => [e.info.deviceId, e]));
  const late = (id: DeviceId): MetaPart[] => (match && !match.devices.some((d) => d.deviceId === id) ? [{ text: 'joins the next game' }] : []);
  // ◀ ▶ move a Tile along the Tile order; never past the ends, never a Controller, never while a Match runs.
  const moves = (deviceId: DeviceId, label: string, earlier: boolean, later: boolean): [Button, Button] => [
    { label: `Move ${label} earlier`, act: { do: 'move', deviceId, delta: -1 }, ...(!(earlier && !match) && DISABLED) },
    { label: `Move ${label} later`, act: { do: 'move', deviceId, delta: 1 }, ...(!(later && !match) && DISABLED) },
  ];
  const tiles = layout?.devices ?? [];
  const rows = tiles.map((d, i) => {
    const e = byId.get(d.id);
    const seat = lobby.players.findIndex((p) => p.deviceId === d.id);
    return row(
      d.id,
      String(i + 1),
      d.id === self ? 'This phone' : (e?.info.name ?? d.id.slice(0, 6)),
      [{ text: placementHint(layout!, i) }, ...(seat >= 0 ? [{ text: lobby.players[seat]!.name, player: seat }] : []), ...late(d.id)],
      moves(d.id, `phone ${i + 1}`, i > 0, i < tiles.length - 1),
      linkWords(e, d.id === self, maker),
    );
  });
  for (const e of entries) {
    if (!e.present || lobby.roleOf(e.info.deviceId) !== 'controller') continue;
    const name = nameOf(m, e);
    rows.push(row(e.info.deviceId, 'C', name, [{ text: 'Controller' }, ...late(e.info.deviceId)], moves(e.info.deviceId, name, false, false), linkWords(e, e.info.deviceId === self, maker)));
  }
  for (const e of entries) {
    if (e.link === 'lost') rows.push(row(e.info.deviceId, '·', e.info.name, [{ text: 'disconnected' }], undefined, undefined));
  }
  return rows;
}

/** A roster row, keyed by what it says but its connection. */
function row(deviceId: DeviceId, n: string, who: string, meta: readonly MetaPart[], moves: PhoneRow['moves'], link: PhoneRow['link']): PhoneRow {
  const said = meta.map((p) => `${p.text}~${p.player ?? ''}`).join('·');
  const can = moves ? moves.map((b) => (b.disabled ? '-' : '+')).join('') : '';
  return { key: `${deviceId}|${n}|${who}|${said}|${can}`, deviceId, n, who, meta, moves, link, lost: moves === undefined };
}
