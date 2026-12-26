import { describeJoin } from '../join';
import type { Button, Dot, Moment } from '../screen';
import { syncStats } from '../words';

/** A part of the strip's meta line: its words, in the colour of the Player at `player` (their place in `lobby.players`) when set. */
export interface MetaPart {
  readonly text: string;
  readonly player?: number;
}

/**
 * A Peer's top strip: where this phone is in joining (`describeJoin`) and in the lobby (its place, and the name of the
 * Player at it in their colour: where it lies is the lobby preview's, large, on the canvas), this phone's sound switch,
 * and in Maker mode the makers' words, its clock and the session log's export.
 */
export interface StripView {
  readonly kind: 'strip';
  /** A Match runs here: the screen is the Game's. */
  readonly hidden: boolean;
  /** Before the line: `ok` in, `wait` on its way, `warn` lost, `off` the table not found yet. */
  readonly dot: Dot;
  /** Where this phone is, in the words players read. */
  readonly line: string;
  /** Beside the line, in this order, joined with ' · '; may be empty. */
  readonly meta: readonly MetaPart[];
  /** This phone's sound switch: pressed while it plays sound. */
  readonly sound: Button;
  /** Maker mode: the session log's export; undefined otherwise. */
  readonly log: Button | undefined;
}

/** NEW: in the lobby, on a phone whose browser cannot keep its screen on (no Screen Wake Lock), so it may sleep and pause the game. */
const NO_WAKE_LOCK = 'this phone cannot keep its screen on: touch it now and then';
const LOG: Button = { label: 'Log', act: { do: 'export-log' } };

/**
 * What a Peer's strip shows now. Its words change only with the Moment's inputs, never with time alone, so it sets no
 * `again`: the help card's time is the cards slice's.
 */
export function describeStrip(m: Moment): StripView & { readonly again?: number } {
  const { session, lobby, maker } = m;
  const me = session.self.deviceId;
  const sound: Button = { label: 'Sound', act: { do: 'sound', on: !m.sound }, pressed: m.sound };
  const show = (dot: Dot, line: string, meta: readonly MetaPart[]): StripView => ({ kind: 'strip', hidden: m.play.running, dot, line, meta, sound, log: maker ? LOG : undefined });
  // Since when this phone has been trying to get in, and whether it was ever in: the Session's. Its `since` is on
  // `now`'s clock.
  const health = session.health();
  const joining = describeJoin({ code: m.code, status: session.status, waited: m.now - health.since, wasIn: health.wasIn });
  // This phone's clock figures, a maker's only.
  const clock: MetaPart[] = maker ? [{ text: syncStats(session.roster().find((e) => e.info.deviceId === me)?.sync) }] : [];
  if (joining) {
    // A lost or ended Session is a warning (amber); finding it and connecting are on their way.
    const dot = health.wasIn || session.status === 'ended' ? 'warn' : session.status === 'searching' ? 'off' : 'wait';
    return show(dot, joining.line, maker ? [...words(joining.makers), ...clock] : words(joining.detail));
  }
  const { layout, match } = lobby;
  if (match && !match.devices.some((d) => d.deviceId === me)) return show('wait', 'A game is on', [...words('you join the next one'), ...clock]);
  // In the lobby, where this phone waits for a game: a phone that cannot keep its screen on is told to touch it.
  const waiting = (parts: readonly MetaPart[]): MetaPart[] => [...parts, ...(m.profile.can.wakeLock ? [] : words(NO_WAKE_LOCK)), ...clock];
  if (lobby.roleOf(me) === 'controller') return show('ok', 'Controller', waiting(words('hold this phone in hand')));
  const index = layout?.devices.findIndex((d) => d.id === me) ?? -1;
  if (layout && index >= 0) {
    const seat = lobby.players.findIndex((p) => p.deviceId === me);
    return show('ok', `Phone ${index + 1} of ${layout.devices.length}`, waiting(seat >= 0 ? [{ text: lobby.players[seat]!.name, player: seat }] : []));
  }
  return show('ok', 'You’re in', waiting(words(maker ? 'synced · waiting for arrangement' : 'waiting for the first phone')));
}

/** Meta parts of plain words; none for empty words. */
function words(text: string): MetaPart[] {
  return text === '' ? [] : [{ text }];
}
