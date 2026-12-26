import QRCode from 'qrcode';
import brand from '../../../../brand.json';
import type { HudOptions } from '../hud';
import { look } from '../look';
import { MAKER_FLAG } from '../maker';
import type { Act } from '../screen';
import type { LinkView, PhoneRow, PlayerRow, SheetView } from '../screen/sheet';
import { CODE_LENGTH, sessionCode } from '../sessioncode';
import { fadeCorner } from './corner';
import { offerHtml, wireOffer } from './install';
import { esc, inColour, soundSwitch, statusDot } from './shared';

/** The site's privacy page (spec D18), beside the app at the public address; `scripts/pages.mjs` checks it is published. */
const PRIVACY = new URL('privacy/', brand.address).href;

/**
 * The Host's bottom sheet, top to bottom the steps of getting a Session going (spec D4): the QR with a sentence for the
 * other phones, the phones in the order they lie (roster, ◀ ▶), a card per Game, the template picker when the Game names
 * more than one, Controllers when it takes them, Player slots, Start; then the game log, the install offer's row,
 * Export log (Maker mode), this phone's sound switch, "Join a different table", folded, and the link to the privacy page
 * (in a new tab: this page holds the Session). Builds its markup once and returns its draw: it shows a `SheetView`
 * (`screen/sheet.ts`) and sends what the person does as an `Act`.
 */
export async function hostSheet(root: HTMLElement, act: (a: Act) => void, o: Pick<HudOptions, 'code' | 'maker' | 'log' | 'install'>): Promise<(view: SheetView) => void> {
  const { code, maker } = o;
  const joinUrl = new URL(location.href);
  const params = new URLSearchParams(location.search);
  // Peers join the same room with the same connectivity flags (`noturn`, `lane`), so a Match never mixes paths or lanes, and in Maker mode with its flag, so one scan sets every Peer of the Session.
  joinUrl.search = `?room=${code}${params.has('noturn') ? '&noturn' : ''}${params.has('lane') ? '&lane' : ''}${maker ? `&${MAKER_FLAG}` : ''}`;
  /** The address to type: host plus the app's path, without the trailing slash (`manubown.github.io/Bezel`); in Maker mode with its flag (`manubown.github.io/Bezel/?maker`). */
  const address = (joinUrl.host + joinUrl.pathname).replace(/\/$/, '') + (maker ? `/?${MAKER_FLAG}` : '');
  const qr = document.createElement('canvas');
  await QRCode.toCanvas(qr, joinUrl.toString(), { width: 168, margin: 0, color: { dark: look().bg, light: look().fg } });

  root.className = 'sheet';
  root.innerHTML = `
    <button class="bar" type="button">
      <span class="brand">${esc(brand.name)}</span>
      <span class="code">${esc(code)}</span>
      <span class="bar-meta"></span>
      <span class="bar-action"></span>
      <span class="bar-log" hidden></span>
    </button>
    <div class="body">
      <div class="join">
        <div class="qr"></div>
        <p class="hint">Other phones: open the camera and scan this, or open <b>${esc(address)}</b> and join table <b>${esc(code)}</b>.</p>
      </div>
      <div class="lay">
        <p class="lay-label">Lay the phones like this</p>
        <ol class="roster" aria-label="Phones in the order they lie"></ol>
      </div>
      <div class="cards games" role="radiogroup" aria-label="Game"></div>
      <div class="seg templates" role="radiogroup" aria-label="How the phones lie" hidden></div>
      <div class="roles">
        <p class="roles-label"></p>
        <div class="chips" role="group" aria-label="Controllers"></div>
      </div>
      <ol class="players" aria-label="Players"></ol>
      <div class="go">
        <button class="start" type="button"></button>
        <button class="end" type="button">End game</button>
        <p class="reason" role="status"></p>
      </div>
      <ol class="log" aria-label="Game log, newest first" hidden></ol>
      <div class="install-row" hidden></div>
      <div class="diag"${maker ? '' : ' hidden'}>
        <button type="button" class="export">Export log</button>
        <button type="button" class="clear-log">Clear</button>
        <span class="diag-meta"></span>
      </div>
      <details class="other-session">
        <summary>Join a different table</summary>
        <form class="enter" aria-label="Join a different table">
          <input name="room" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="${CODE_LENGTH}" placeholder="Code" aria-label="Table code" />
          <button type="submit">Join</button>
        </form>
        <p class="other-refusal" role="status"></p>
      </details>
      <a class="privacy" href="${esc(PRIVACY)}" target="_blank" rel="noopener">Privacy</a>
    </div>`;
  root.querySelector('.qr')!.append(qr);
  fadeCorner(root);
  const bar = root.querySelector<HTMLButtonElement>('.bar')!;
  const barMeta = root.querySelector('.bar-meta')!;
  const barAction = root.querySelector('.bar-action')!;
  const barLog = root.querySelector<HTMLElement>('.bar-log')!;
  const gameSeg = root.querySelector<HTMLElement>('.games')!;
  const seg = root.querySelector<HTMLElement>('.templates')!;
  const roles = root.querySelector<HTMLElement>('.roles')!;
  const rolesLabel = root.querySelector('.roles-label')!;
  const chips = root.querySelector<HTMLElement>('.chips')!;
  const players = root.querySelector<HTMLOListElement>('.players')!;
  const start = root.querySelector<HTMLButtonElement>('.start')!;
  const end = root.querySelector<HTMLButtonElement>('.end')!;
  const reason = root.querySelector('.reason')!;
  const log = root.querySelector<HTMLOListElement>('.log')!;
  const roster = root.querySelector<HTMLOListElement>('.roster')!;
  const installRow = root.querySelector<HTMLElement>('.install-row')!;
  const otherRefusal = root.querySelector<HTMLElement>('.other-refusal')!;

  /** The description on show: each control sends the Act it handed that control. */
  let view: SheetView | undefined;

  bar.addEventListener('click', () => {
    if (view) act(view.bar.action.act);
  });
  // The session log records in both modes; its export and clear are a maker's.
  if (maker) wireDiagnostics(root, o.log);
  // The offer's Install asks the browser itself, and shows the steps when it has no install of its own (`wireOffer`); the tap is reported too.
  wireOffer(installRow, o.install);
  installRow.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.offer-install')) act({ do: 'install', from: 'row' });
  });
  // This phone's sound: the bar unfolds the sheet over a running Game, so it is at hand during a Match too.
  const sound = soundSwitch(() => {
    if (view) act(view.sound.act);
  });
  root.querySelector('.other-session')!.before(sound.button);
  // Joining a different Session means leaving this one: the page reopens as a Peer of that Session. This Session's own
  // code is refused in words (`otherSession`): the page stays, and so does every Peer of it.
  const other = root.querySelector<HTMLDetailsElement>('.other-session')!;
  const enter = root.querySelector<HTMLFormElement>('.enter')!;
  const roomInput = enter.elements.namedItem('room') as HTMLInputElement;
  other.addEventListener('toggle', () => {
    if (other.open) roomInput.focus();
  });
  roomInput.addEventListener('input', () => {
    roomInput.value = sessionCode(roomInput.value);
    act({ do: 'type-code' });
  });
  enter.addEventListener('submit', (e) => {
    e.preventDefault();
    act({ do: 'join-code', code: roomInput.value });
  });
  gameSeg.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-g]');
    const card = btn && view?.games.find((g) => g.id === btn.dataset['g']);
    if (card) act(card.act);
  });
  seg.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-t]');
    const choice = btn && view?.templates?.find((t) => t.id === btn.dataset['t']);
    if (choice) act(choice.act);
  });
  chips.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-device]');
    const chip = btn && view?.controllers?.chips.find((c) => c.deviceId === btn.dataset['device']);
    if (chip) act(chip.act);
  });
  players.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    const playerId = input.dataset['player'];
    if (playerId !== undefined) act({ do: 'name', playerId, name: input.value });
  });
  // The rows on show are the view's, in its order: they are rebuilt whenever their keys change.
  players.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button.bot');
    const bot = btn && view?.players[[...players.children].indexOf(btn.closest('li')!)]?.bot;
    if (bot) act(bot.act);
  });
  roster.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-delta]');
    const move = btn && view?.phones[[...roster.children].indexOf(btn.closest('li')!)]?.moves?.[btn.dataset['delta'] === '-1' ? 0 : 1];
    if (move) act(move.act);
  });
  start.addEventListener('click', () => {
    if (view?.start) act(view.start.act);
  });
  end.addEventListener('click', () => {
    if (view?.end) act(view.end.act);
  });

  let gamesKey = '';
  let templatesKey = '';
  let rolesKey = '';
  let chipsKey = '';
  let playersKey = '';
  let rosterKey = '';
  let rosterLinks: string[] = [];
  /** The game log's `version` the sheet shows. */
  let shownLog: number | undefined;

  return (next) => {
    view = next;
    const { bar: barView } = next;
    // The flags change only when they do: the corner control comes back into view at each change (`fadeCorner`).
    // Folded during a Match the bar is a corner pill (index.html `.sheet[data-playing]`).
    if (('open' in root.dataset) !== next.open) {
      if (next.open) root.dataset['open'] = '';
      else delete root.dataset['open'];
    }
    if (('playing' in root.dataset) !== next.playing) {
      if (next.playing) root.dataset['playing'] = '';
      else delete root.dataset['playing'];
    }
    bar.setAttribute('aria-expanded', String(next.open));
    barAction.textContent = barView.action.label;
    barMeta.textContent = barView.meta;
    barLog.hidden = !barView.log;
    if (barView.log) {
      barLog.className = `bar-log log-${barView.log.kind}`;
      barLog.textContent = barView.log.text;
    }

    const games = next.games.map((g) => g.id).join(',');
    if (games !== gamesKey) {
      gamesKey = games;
      gameSeg.innerHTML = next.games
        .map((g) => `<button type="button" role="radio" class="card" data-g="${esc(g.id)}"><span class="card-name">${esc(g.label)}</span><span class="card-line">${esc(g.line)}</span></button>`)
        .join('');
    }
    next.games.forEach((g, i) => {
      const b = gameSeg.children[i] as HTMLButtonElement;
      b.setAttribute('aria-checked', String(g.pressed === true));
      b.disabled = g.disabled === true;
    });

    seg.hidden = !next.templates;
    if (next.templates) {
      const templates = next.templates.map((t) => t.id).join(',');
      if (templates !== templatesKey) {
        templatesKey = templates;
        seg.innerHTML = next.templates.map((t) => `<button type="button" role="radio" data-t="${t.id}">${esc(t.label)}</button>`).join('');
      }
      next.templates.forEach((t, i) => {
        const b = seg.children[i] as HTMLButtonElement;
        b.setAttribute('aria-checked', String(t.pressed === true));
        b.disabled = t.disabled === true;
      });
    }

    roles.hidden = !next.controllers;
    if (next.controllers) {
      const { label, note, chips: list } = next.controllers;
      const said = `${esc(label)} <span>${esc(note)}</span>`;
      if (said !== rolesKey) {
        rolesKey = said;
        rolesLabel.innerHTML = said;
      }
      // One chip per present phone, rebuilt only when phones or roles change, so a tap is never lost to a re-render.
      const key = list.map((c) => `${c.deviceId}:${c.pressed === true}:${c.label}:${c.disabled === true}`).join(',');
      if (key !== chipsKey) {
        chipsKey = key;
        chips.innerHTML = list
          .map((c) => `<button type="button" class="chip" data-device="${esc(c.deviceId)}" aria-pressed="${c.pressed === true}"${c.disabled ? ' disabled' : ''}>${esc(c.label)}</button>`)
          .join('');
      }
    }

    start.hidden = !next.start;
    if (next.start) start.textContent = next.start.label;
    end.hidden = !next.end;
    if (next.end) end.textContent = next.end.label;
    reason.textContent = next.reason?.text ?? '';
    // A refusal is a warning; the last Match is news.
    reason.classList.toggle('last', next.reason?.last === true);
    installRow.hidden = !next.install;
    if (next.install && !installRow.hasChildNodes()) installRow.innerHTML = offerHtml(next.install);
    sound.show(next.sound.pressed === true);
    otherRefusal.textContent = next.otherRefusal ?? '';

    log.hidden = !next.log;
    if (next.log && next.log.version !== shownLog) {
      shownLog = next.log.version;
      log.innerHTML = next.log.lines
        .map((l) => `<li class="log-${l.kind}"><span class="log-kind">${l.kind}</span><span class="log-text">${esc(l.text)}</span></li>`)
        .reverse()
        .join('');
    }

    // Player slots: rebuilt only when who plays where changes, so typing is never interrupted.
    const key = next.players.map((r) => r.key).join(',');
    if (key !== playersKey) {
      playersKey = key;
      players.innerHTML = next.players.map(playerHtml).join('');
    } else {
      players.querySelectorAll<HTMLInputElement>('input').forEach((input) => {
        const p = next.players.find((r) => r.player?.playerId === input.dataset['player'])?.player;
        if (p && input !== document.activeElement && input.value !== p.name) input.value = p.name;
      });
    }

    // The rows are rebuilt only when phones, order or names change, so a tap on ◀ ▶ is never lost to a clock report.
    const rows = next.phones.map((r) => r.key).join('\n');
    if (rows !== rosterKey) {
      const was = roster.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : undefined;
      rosterKey = rows;
      rosterLinks = [];
      roster.innerHTML = next.phones.map(phoneHtml).join('');
      // Keyboard focus follows the moved phone, to its other button once it reached an end.
      if (was?.['device'] !== undefined) {
        const buttons = [...roster.querySelectorAll<HTMLButtonElement>('button[data-delta]')].filter((b) => b.dataset['device'] === was['device'] && !b.disabled);
        (buttons.find((b) => b.dataset['delta'] === was['delta']) ?? buttons[0])?.focus();
      }
    }
    const syncs = roster.querySelectorAll('.sync');
    next.phones.forEach((r, i) => {
      const html = linkHtml(r.link);
      if (rosterLinks[i] === html) return;
      rosterLinks[i] = html;
      syncs[i]!.innerHTML = html;
    });
  };
}

/** A row of the Players list: the name field (or why the row is empty) and the Bot chip. */
function playerHtml({ n, player: p, seat, bot }: PlayerRow): string {
  return (
    `<li><span class="n">${esc(n)}</span>` +
    (p
      ? `<input type="text" data-player="${esc(p.playerId)}" value="${esc(p.name)}"${inColour(p.colour)} maxlength="24" autocomplete="off" spellcheck="false" aria-label="${esc(p.aria)}"${p.editable ? '' : ' disabled'}><span class="meta">${esc(seat)}</span>`
      : `<span class="empty">${esc(seat)}</span><span class="meta"></span>`) +
    (bot ? `<button type="button" class="chip bot" aria-pressed="${bot.pressed === true}" aria-label="${esc(bot.aria)}">${esc(bot.label)}</button>` : '') +
    `</li>`
  );
}

/** A roster row; its connection goes in `.sync`, drawn apart (`linkHtml`). */
function phoneHtml({ deviceId, n, who, meta, moves, lost }: PhoneRow): string {
  const said = meta.map((p) => (p.player === undefined ? esc(p.text) : `<span${inColour(p.player)}>${esc(p.text)}</span>`)).join(' · ');
  const order = moves
    ? `<span class="order">${moves.map((b, i) => `<button type="button" class="move" data-device="${esc(deviceId)}" data-delta="${i === 0 ? -1 : 1}" aria-label="${esc(b.label)}"${b.disabled ? ' disabled' : ''}>${arrow(i === 0 ? -1 : 1)}</button>`).join('')}</span>`
    : '';
  return `<li${lost ? ' class="pending"' : ''}><span class="n">${esc(n)}</span><span class="who">${esc(who)}</span><span class="meta">${said}</span>${order}<span class="sync"></span></li>`;
}

/** A phone's connection: its dot, then its words. */
function linkHtml(link: LinkView | undefined): string {
  if (!link) return '';
  return `${link.dot ? statusDot(link.dot) : ''}${link.text ? ` ${esc(link.text)}` : ''}`;
}

/** The ◀ (towards the first Tile) or ▶ (towards the last) of a move button. */
function arrow(delta: -1 | 1): string {
  return `<svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true"><path d="${delta < 0 ? 'M8.5 1v10L1.5 6z' : 'M1.5 1v10l7-5z'}"/></svg>`;
}

/**
 * The Host sheet's log row: export (share or download) and clear, with the line count. The row is its own: nothing
 * else on the screen depends on it, so it asks the log itself; Export waits for the one it started, and the count
 * is read once a clear has landed.
 */
function wireDiagnostics(root: HTMLElement, log: HudOptions['log']): void {
  const exportBtn = root.querySelector<HTMLButtonElement>('.diag .export')!;
  const meta = root.querySelector<HTMLElement>('.diag-meta')!;
  const show = (): void => {
    void log.count().then((n) => {
      meta.textContent = `${n} lines · ndjson .txt`;
    });
  };
  exportBtn.addEventListener('click', () => {
    exportBtn.disabled = true;
    void log.export().finally(() => {
      exportBtn.disabled = false;
    });
  });
  root.querySelector('.diag .clear-log')!.addEventListener('click', () => void log.clear().then(show));
  show();
  // The count is cheap to show whenever the sheet opens.
  root.querySelector('.bar')?.addEventListener('click', show);
}
