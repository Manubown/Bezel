import brand from '../../../../brand.json';
import type { HudOptions } from '../hud';
import type { Act } from '../screen';
import type { StripView } from '../screen/strip';
import { esc, inColour, soundSwitch, statusDot } from './shared';

/**
 * A Peer's top strip, drawn from its `StripView`: the code, the status line after its dot, the meta parts (a part that
 * names a Player in that Player's colour), this phone's sound switch, and in Maker mode the session log's export.
 * Builds the markup once; returns `draw`.
 */
export function peerStrip(root: HTMLElement, act: (a: Act) => void, o: Pick<HudOptions, 'code' | 'maker'>): (view: StripView) => void {
  root.className = 'strip';
  root.innerHTML =
    `<span class="brand">${esc(brand.name)}</span><span class="code">${esc(o.code)}</span><span class="state"></span><span class="meta"></span>` +
    (o.maker ? `<button type="button" class="export" aria-label="Export the session log">Log</button>` : '');
  const state = root.querySelector('.state')!;
  const meta = root.querySelector('.meta')!;
  const log = root.querySelector<HTMLButtonElement>('.export');
  /** The view on show: a tap sends its Acts. */
  let shown: StripView | undefined;
  log?.addEventListener('click', () => {
    if (shown?.log) act(shown.log.act);
  });
  const sound = soundSwitch(() => {
    if (shown) act(shown.sound.act);
  });
  root.append(sound.button);
  return (view) => {
    shown = view;
    root.hidden = view.hidden;
    state.innerHTML = `${statusDot(view.dot)} ${esc(view.line)}`;
    meta.innerHTML = view.meta.map((p) => (p.player === undefined ? esc(p.text) : `<span${inColour(p.player)}>${esc(p.text)}</span>`)).join(' · ');
    if (log) log.hidden = !view.log;
    sound.show(view.sound.pressed === true);
  };
}
