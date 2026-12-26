import { RELAY_STABLE_MS, type SessionStatus } from '@mgc/core';

/** How long (ms) a phone tries to get in before it shows the help card (spec D7). */
export const HELP_AFTER_MS = 15000;

/**
 * What usually helps when the connections of a Session do not hold: the help card's advice, the first phone's, and the
 * site's known limits.
 */
export const HOTSPOT = 'An iPhone hotspot often fails: use the same Wi-Fi on every phone, or mobile data on every phone.';

/** A Peer's page at one moment of joining its Session. */
export interface Joining {
  /** The Session's code, from the page's address. */
  code: string;
  status: SessionStatus;
  /** How long (ms) this phone has been trying to get in: since the page began to join, or, once it was in, since it lost its Session. */
  waited: number;
  /** It was in its Session (`ready`) at least once since the page loaded. */
  wasIn: boolean;
  /** A result card is on show over the lobby (a Match closed, "Connection lost" after the grace ran out, say); absent: none. */
  resultCard?: boolean;
}

/** After `HELP_AFTER_MS` without getting in: what to check, in the order to check it. */
export interface HelpCard {
  headline: string;
  advice: readonly string[];
}

/** The strip's words while a phone is not in its Session. */
export interface JoinView {
  /** The status line, in the words players read. */
  line: string;
  /** Under the line; may be empty. */
  detail: string;
  /** The same state in the makers' words, shown beside the line in Maker mode. */
  makers: string;
  help: HelpCard | undefined;
}

/** The makers' words for a status (Maker mode shows them beside the players' line); the session log keeps the status itself. */
const MAKERS: Record<Exclude<SessionStatus, 'ready'>, string> = {
  searching: 'looking for the host',
  syncing: 'syncing clocks · measuring the offset to the host',
  reconnecting: 'reconnecting to the host · the connection dropped',
  ended: 'the Session ended · this connection cannot be made again',
};

/**
 * What a joining phone says; undefined once it is in (`ready`): then the lobby speaks.
 * - Never in: "Finding table CODE…" until a first phone answers (`searching`), then "Connecting…", through every
 *   failed attempt (`syncing` and `reconnecting` alternate on a network whose direct path dies).
 * - Was in: "Lost the table. Reconnecting…" until it is in again, whatever the attempts in between.
 * - After `HELP_AFTER_MS` of either: the help card, its headline after the case, its advice the same; while a result
 *   card is on show, not yet: the help card waits until that card is closed, so the two never stand one over the other.
 * - Ended (this connection cannot be made again): "Lost the table", and to scan the first phone's code again; no help
 *   card, as no attempt is left to wait on.
 */
export function describeJoin(j: Joining): JoinView | undefined {
  const { code, status } = j;
  if (status === 'ready') return undefined;
  const makers = MAKERS[status];
  if (status === 'ended') return { line: 'Lost the table', detail: 'scan the first phone’s code again', makers, help: undefined };
  const found = status !== 'searching';
  const headline = j.wasIn ? `Still reconnecting to table ${code}` : found ? `Still connecting to table ${code}` : `Table ${code} not found yet`;
  const help: HelpCard | undefined =
    j.waited < HELP_AFTER_MS || j.resultCard === true
      ? undefined
      : {
          headline,
          advice: [
            `Check that the first phone shows ${code}, and keep its screen on.`,
            HOTSPOT,
          ],
        };
  if (j.wasIn) return { line: 'Lost the table. Reconnecting…', detail: '', makers, help };
  if (found) return { line: 'Connecting…', detail: '', makers, help };
  return { line: `Finding table ${code}…`, detail: 'keep the first phone’s screen on', makers, help };
}

/**
 * The Host's advice line about the Device `name` (as its roster names it), the one the Session's `health().dropping`
 * names, and the count beside it in Maker mode.
 */
export function describeDropping(name: string, drops: number): { line: string; makers: string } {
  return { line: `${name} keeps losing its connection. ${HOTSPOT}`, makers: `${drops} connections in a row ended within ${RELAY_STABLE_MS / 1000} s` };
}
