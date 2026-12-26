import type { HudOptions } from '../hud';
import type { Act } from '../screen';
import type { HelpView, PauseView, ResultView } from '../screen/cards';
import { CODE_LENGTH } from '../sessioncode';
import { offerHtml, wireOffer } from './install';
import { esc, inColour } from './shared';

/** The result card's buttons, by what they do. */
const ACTION_CLASS: Partial<Record<Act['do'], string>> = { 'play-again': 'again', 'change-game': 'change' };

/**
 * The result card (`ResultView`), rebuilt only when its words change; the refusal under Play again is set in place.
 * The offer's own taps leave the card where it is: Install asks the browser (`wireOffer`) and is reported as
 * `{ do: 'install', from: 'card' }`. `host`: the Host's card, which a tap does not close. Returns its draw.
 */
export function resultCard(act: (a: Act) => void, o: Pick<HudOptions, 'install'>, host: boolean): (view: ResultView | undefined) => void {
  const card = document.createElement('section');
  card.className = host ? 'result' : 'result closes';
  card.hidden = true;
  document.body.append(card);
  // Before the card's own listener: the browser's install is asked for before the tap is reported.
  wireOffer(card, o.install);
  /** The view on show, and the words its markup was built from. */
  let shown: ResultView | undefined;
  let built = '';

  card.addEventListener('click', (e) => {
    if (!shown) return;
    const target = e.target as HTMLElement;
    if (target.closest('.offer')) {
      if (target.closest('.offer-install')) act({ do: 'install', from: 'card' });
      return;
    }
    const button = target.closest<HTMLButtonElement>('.result-actions button');
    const action = button ? shown.actions?.[[...button.parentElement!.children].indexOf(button)] : undefined;
    if (action) act(action.act);
    else if (shown.close) act(shown.close.act);
  });

  return (view) => {
    shown = view;
    card.hidden = !view;
    if (!view) return;
    const { refusal, ...words } = view;
    const key = JSON.stringify(words);
    if (key !== built) {
      built = key;
      const { headline, detail, player, next, actions, offer, close } = words;
      card.innerHTML =
        `<div role="status"><p class="result-head"${inColour(player)}>${esc(headline)}</p>` +
        (detail === undefined ? '' : `<p class="result-detail">${esc(detail)}</p>`) +
        (next === undefined ? '' : `<p class="result-next">${esc(next)}</p>`) +
        `</div>` +
        (actions
          ? `<div class="result-actions">${actions.map((b) => `<button type="button" class="${ACTION_CLASS[b.act.do] ?? ''}">${esc(b.label)}</button>`).join('')}</div><p class="result-refusal" role="alert"></p>`
          : '') +
        (offer ? offerHtml(offer) : '') +
        (close ? `<p class="result-hint">${esc(close.label)}</p>` : '');
    }
    const said = card.querySelector('.result-refusal');
    if (said) said.textContent = refusal ?? '';
  };
}

/** The pause card (`PauseView`), over a running Match. Rebuilt only when its words or its Player change. Returns its draw. */
export function pauseCard(): (view: PauseView | undefined) => void {
  const card = document.createElement('section');
  card.className = 'pause';
  card.setAttribute('role', 'status');
  card.hidden = true;
  document.body.append(card);
  let shown: PauseView | undefined;
  return (view) => {
    card.hidden = !view;
    if (!view || (view.headline === shown?.headline && view.detail === shown.detail && view.player === shown.player)) return;
    shown = view;
    card.innerHTML = `<p class="pause-head"${inColour(view.player)}>${esc(view.headline)}</p><p class="pause-detail">${esc(view.detail)}</p>`;
  };
}

/**
 * The help card (`HelpView`), over the lobby: what to check, Try again, and the code field, built once with this page's
 * `code` so what is typed there stays; the field sends what is typed as `{ do: 'join-code' }`. Rebuilt only when its
 * words change. Returns its draw.
 */
export function helpCard(act: (a: Act) => void, code: string): (view: HelpView | undefined) => void {
  const card = document.createElement('section');
  card.className = 'help';
  card.setAttribute('role', 'status');
  card.hidden = true;
  card.innerHTML = `
    <p class="help-head"></p>
    <ul class="help-advice"></ul>
    <button type="button" class="help-retry"></button>
    <form class="help-code">
      <input name="room" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="${CODE_LENGTH}" value="${esc(code)}" placeholder="Code" aria-label="Table code" />
      <button type="submit"></button>
    </form>`;
  document.body.append(card);
  const head = card.querySelector('.help-head')!;
  const advice = card.querySelector('.help-advice')!;
  const retry = card.querySelector<HTMLButtonElement>('.help-retry')!;
  const form = card.querySelector<HTMLFormElement>('.help-code')!;
  const join = form.querySelector<HTMLButtonElement>('button')!;
  /** The view on show, and the words the card was filled with. */
  let shown: HelpView | undefined;
  let built = '';
  retry.addEventListener('click', () => {
    if (shown) act(shown.retry.act);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    act({ do: 'join-code', code: (form.elements.namedItem('room') as HTMLInputElement).value });
  });
  return (view) => {
    shown = view;
    card.hidden = !view;
    if (!view) return;
    const key = JSON.stringify(view);
    if (key === built) return;
    built = key;
    head.textContent = view.headline;
    advice.innerHTML = view.advice.map((a) => `<li>${esc(a)}</li>`).join('');
    retry.textContent = view.retry.label;
    join.textContent = view.join;
  };
}
