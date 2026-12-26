import type { Layout, Surface } from '@mgc/layout';
import type { Banner } from '../install';
import { describeDropping } from '../join';
import type { Moment } from '../screen';
import { phoneName } from '../words';

/**
 * What the stage canvas under the HUD draws: nothing of the page's while a Match runs (`game`: the Game owns the
 * screen), the lobby preview (this Device's Surface of the Layout), a maker's metronome (the shared-clock beat, `ready`
 * once the Session is), or the bare ground (`blank`).
 */
export type CanvasView = { readonly kind: 'game' | 'blank' } | { readonly kind: 'preview'; readonly layout: Layout; readonly surface: Surface } | { readonly kind: 'metronome'; readonly ready: boolean };

const GAME: CanvasView = { kind: 'game' };
const BLANK: CanvasView = { kind: 'blank' };

/** NEW: a Host whose browser cannot keep its screen on (no Screen Wake Lock) sleeps on its own, and a Match pauses with it. */
const NO_WAKE_LOCK = 'This phone cannot keep its own screen on. Touch it now and then, or the game pauses.';

/** What the stage canvas draws at `m`. */
export function describeCanvas(m: Moment): CanvasView {
  if (m.play.running) return GAME;
  const { layout, surface } = m.lobby;
  if (m.session.status === 'ready' && layout && surface) return { kind: 'preview', layout, surface };
  // Before the preview: the shared-clock beat, a maker's sync probe; players see the bare ground.
  return m.maker ? { kind: 'metronome', ready: m.session.status === 'ready' } : BLANK;
}

/**
 * The Host's advice line, while the Session names a Device whose connections keep ending without lasting
 * (`health().dropping`); in Maker mode with the count. Else, on a Host whose browser cannot keep its screen on, that it
 * should be touched now and then. Not while a Match runs, nor on a Peer. The Session's `onChange` reports the dropping
 * ending, so the line needs no time of its own.
 */
export function describeAdvice(m: Moment): string | undefined {
  if (m.session.role !== 'host' || m.play.running) return undefined;
  const dropping = m.session.health().dropping;
  if (dropping) {
    // Named as the roster names it, not by its Tile (its row reads "disconnected" while it is away).
    const name = phoneName(-1, m.session.roster().find((e) => e.info.deviceId === dropping.deviceId)?.info.name);
    const words = describeDropping(name, dropping.drops);
    return m.maker ? `${words.line} · ${words.makers}` : words.line;
  }
  return m.profile.can.wakeLock ? undefined : NO_WAKE_LOCK;
}

/** Inside another app's browser, at once on every phone: open the page in Safari or Chrome (`installOffer`'s banner). Not while a Match runs. */
export function describeBanner(m: Moment): Banner | undefined {
  return m.play.running ? undefined : m.offer.banner;
}
