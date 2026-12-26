import { TrysteroTransport, hostSession, joinSession } from '@mgc/core';
import { gameList } from './gamelist';
import { GAMES } from './games';
import { openHud } from './hud';
import { claimDeviceId, claimPlayerId } from './identity';
import { watchInstall } from './installer';
import { lastGame } from './lastgame';
import { openLobby, sessionLobbyStore } from './lobby';
import { claimMakerMode } from './maker';
import { drawMetronome, startCanvasLoop } from './metronome';
import { browserPage } from './page';
import { openPlay } from './play';
import { browserPhone, watchProfile } from './profile';
import { CODE_LENGTH, sessionCode } from './sessioncode';
import { createRecorder } from './recorder';
import { drawPreview } from './scene';
import { APP_ID } from './signaling';
import { soundSetting } from './sound';
import { parseTurnServers } from './turn';
import { keepAwake } from './wake';

// No 0/O/1/I/L: codes stay readable when typed by hand.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** sessionStorage: the room this tab hosts; a reloaded Host keeps its code, so its Peers find it again. */
const HOST_ROOM_KEY = 'mgc.hostRoom';

const stage = document.getElementById('stage') as HTMLCanvasElement;
/** A running Match's view: a positioned layer over the stage. */
const gameLayer = document.getElementById('game') as HTMLElement;
const hudRoot = document.getElementById('hud') as HTMLElement;

function newRoomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** The code this tab hosts: the one it hosted before a reload, else a new one. */
function hostRoomCode(): string {
  const code = sessionStorage.getItem(HOST_ROOM_KEY) ?? newRoomCode();
  sessionStorage.setItem(HOST_ROOM_KEY, code);
  return code;
}

/**
 * Transport → Session → lobby → Match → lobby. The Host's Start freezes a
 * Match in the lobby; every Device in it runs its part through the SDK
 * (`play.ts`), the Host's own Tile as an ordinary view; when the Match closes,
 * every Device is back in the lobby. A Device that joins meanwhile waits there.
 * This function puts them together and hands them to the HUD.
 */
async function start(): Promise<void> {
  // Before the first await: Chrome offers its install as an event early in the page's life, which the phone's adapter
  // hears from its creation and the install watch keeps (`profile.ts`, `installer.ts`).
  const phone = browserPhone();
  const profile = watchProfile(phone);
  const page = browserPage();
  const install = watchInstall(profile);
  // The size is taken once the viewport rests: Safari applies a site's Page Zoom just after the scripts start (`ProfileWatch.settled`).
  const [deviceId] = await Promise.all([claimDeviceId(), profile.settled]);
  const self = profile.info(deviceId);
  const params = new URLSearchParams(location.search);
  // Maker mode (`?maker`, remembered on this Device; `?maker=no` switches it off) shows what players never see; the session log records either way.
  const maker = claimMakerMode(params);
  // Whether this phone plays the Games' sounds: its person's setting, kept on the Device (spec outside-view D12); while
  // it is on, the page plays as media through an iPhone's silent switch.
  const sound = soundSetting(phone.audioSession);
  // A Peer's code as every code field reads it; an address whose code is empty opens a Session of its own.
  const room = sessionCode(params.get('room') ?? '') || undefined;
  const code = room ?? hostRoomCode();
  // The build's TURN relay (`VITE_MGC_TURN_SERVERS`, `turn.ts`): ICE prefers a direct pair, the relay is the fallback for
  // networks where the direct path dies. `?noturn` leaves it out, for comparison runs; the QR carries the flag to every Peer.
  const turnSetting = parseTurnServers(import.meta.env['VITE_MGC_TURN_SERVERS'] as string | undefined);
  const turnServers = params.has('noturn') ? [] : turnSetting.servers;
  // The screen stays on from the first tap on the page, lobby and Match alike, for the page's lifetime (D11).
  const wake = keepAwake(phone, page);
  // The session log: every event this page sees, kept across reloads, exported from the HUD.
  let sharedNow = (): number => performance.now();
  const rec = createRecorder({ now: () => sharedNow(), deviceId, role: room ? 'peer' : 'host', code, awake: wake.held, page, profile });
  // This Device's profile once the viewport rested, the one `self` was built from.
  const device = profile.now;
  const { viewport, screen: display } = device;
  rec.log('device', {
    ua: device.raw.ua,
    platform: device.name,
    family: device.family,
    ...(device.inApp !== undefined && { inApp: device.inApp }),
    pxPerMm: device.pxPerMm,
    zoom: device.zoom,
    viewport: { w: viewport.width, h: viewport.height },
    screen: { w: display.width, h: display.height },
    dpr: device.dpr,
    touchPoints: device.raw.touchPoints,
    cores: device.raw.cores,
    installed: device.installed,
    can: device.can,
    url: location.href,
    turn: turnServers.length > 0,
    sound: sound.on,
    ...(turnSetting.problem !== undefined && { turnProblem: turnSetting.problem }),
  });
  rec.observe();
  // Phones are measured upright. The lock only works installed/fullscreen; in a browser tab index.html's `#rotate` overlay asks instead.
  void phone.lockOrientation?.('portrait').catch(() => {});
  // The lane that does not retransmit, for Games whose states are the whole picture, is off unless the address says
  // `?lane`, until a phone run shows a gain; the QR carries the flag to every Peer.
  // Only the Host may withhold its own addresses: a connection whose two ends both withhold has no local path left.
  const transport = rec.counting(new TrysteroTransport({ appId: APP_ID, roomId: code, ...(turnServers.length > 0 && { turnConfig: turnServers }), withholdOwn: !room, latestLane: params.has('lane') }));
  // The Session runs its own recovery (renews, the Relay, the Host's withheld addresses); the kind of phone is there for its rungs.
  const options = { page, device: { family: profile.now.family } };
  const session = room ? joinSession(transport, self, options) : hostSession(transport, self, options);
  sharedNow = () => session.clock.now();
  // Dev only: the console (and a browser smoke) can cut this page's connections with `__mgc.transport.renew()`.
  if (import.meta.env.DEV) Object.assign(window, { __mgc: { transport, session } });
  const lobby = openLobby(session, self.pxPerMm, claimPlayerId(deviceId), { games: gameList(GAMES.map((g) => g.manifest), maker), remembered: lastGame(), ...(!room && { store: sessionLobbyStore(code) }) });
  // Connectivity and clock: the roster as it changes (status, who is present, each Device's rtt/offset).
  let rosterKey = '';
  session.onChange(() => {
    const roster = session.roster().map((e) => ({ deviceId: e.info.deviceId, name: e.info.name, present: e.present, link: e.link, ...e.sync }));
    const key = JSON.stringify([session.status, roster]);
    if (key === rosterKey) return;
    rosterKey = key;
    rec.log('roster', { status: session.status, roster });
  });
  session.onDeviceLost((id) => rec.log('device-lost', { deviceId: id }));
  session.onDeviceBack((id) => rec.log('device-back', { deviceId: id }));
  // What the Session's connections and its recovery do: peers, paths, links, clock samples, renews, the Relay.
  rec.follow(session);
  // The lobby: the Match it froze (the whole MatchInfo once), and the Game it names.
  let loggedMatch: string | undefined;
  lobby.onChange(() => {
    const { match } = lobby;
    if (match?.matchId === loggedMatch) return;
    loggedMatch = match?.matchId;
    if (match) rec.log('match', { game: lobby.game, template: lobby.layout?.template, match });
    else rec.log('lobby', {});
  });

  const play = openPlay({
    session,
    lobby,
    games: GAMES,
    self: { pxPerMm: self.pxPerMm, mount: gameLayer },
    sound,
    // At most one HUD render per animation frame for the game log: a Game may log on every frame.
    defer: (fn) => requestAnimationFrame(fn),
    onEvent(e, match, game) {
      const { name } = game;
      if (e.t === 'fault') console.warn(`${name}: fault in ${e.where}: ${e.message}`, ...(e.stack ? [`\n${e.stack}`] : []));
      if (e.t === 'log') console.log(`${name} ${e.side}:`, ...e.args);
      if (e.t === 'view-closed' || e.t === 'closed') console.info(`${name}: ${e.t === 'closed' ? 'match' : 'this phone’s view'} closed (${e.reason}): ${e.detail}`);
      const { t: kind, ...detail } = e;
      rec.log(`match:${kind}`, { matchId: match.matchId, ...detail });
      // Finished: its Game ended it. The Device's first one brings the install offer (`installOffer`).
      if (e.t === 'closed' && e.reason === 'ended') install.matchFinished();
    },
    // How late and how unevenly the Host's states reach this Peer: the `tick` line's `state` (the Host's own view gets them in-process).
    onState: (matchId, at) => rec.state(matchId, at),
  });
  const hud = await openHud(hudRoot, { session, lobby, code, games: GAMES.map((g) => g.manifest), play, log: rec, maker, install, sound, profile });
  // The Play hands the setting to the running Match's view (`ctx.sound`); the session log records each switch.
  sound.onChange((on) => rec.log('sound', { on }));

  // What the stage draws is the description's (`describeCanvas`).
  startCanvasLoop(stage, (f) => {
    const c = hud.screen.canvas;
    if (c.kind === 'game') return; // the Game owns the screen
    if (c.kind === 'preview') drawPreview(f, c.surface, c.layout);
    // Before the preview: the shared-clock beat, a maker's sync probe; players see the bare ground.
    else if (c.kind === 'metronome') drawMetronome(f, session.clock.now(), c.ready);
    else f.ctx.clearRect(0, 0, f.w, f.h);
  }, profile, page);
}

void start();
