import type { Health, RosterEntry, SessionStatus } from '@mgc/core';
import { TEMPLATE_IDS } from '@mgc/layout';
import type { Manifest } from '@mgc/sdk';
import type { InstallOffer } from '../src/install';
import type { Lobby } from '../src/lobby';
import type { Play } from '../src/play';
import { readProfile, type DeviceProfile } from '../src/profile';
import { UNTOUCHED, type Moment, type Ui } from '../src/screen';
import { iphoneSafari } from './phones';

export interface MomentParts {
  now?: number;
  code?: string;
  maker?: boolean;
  role?: 'host' | 'peer';
  /** This Device's id; 'host' on a Host, 'me' on a Peer. */
  self?: string;
  status?: SessionStatus;
  roster?: readonly RosterEntry[];
  health?: Partial<Health>;
  lobby?: Partial<Lobby>;
  play?: Partial<Pick<Play, 'running' | 'notice' | 'last' | 'log'>>;
  games?: readonly Manifest[];
  profile?: Partial<DeviceProfile>;
  offer?: Partial<InstallOffer>;
  sound?: boolean;
  ui?: Ui;
}

/** An iPhone in a Safari tab: it keeps its screen on, plays sound through the silent switch, and is no other app's browser. */
const IPHONE = readProfile(iphoneSafari());

/**
 * A Moment from plain parts; with nothing given: a ready Host alone in its lobby (code 'ABCD', not Maker mode, an
 * iPhone in Safari that can keep its screen on, no offer, sound on, `UNTOUCHED`). A Peer's roster is the Host's entry
 * and its own; its Session was in (`health().wasIn`) when it is `ready`.
 */
export function moment(parts: MomentParts = {}): Moment {
  const role = parts.role ?? 'host';
  const self = parts.self ?? (role === 'host' ? 'host' : 'me');
  const status = parts.status ?? 'ready';
  const roster = parts.roster ?? (role === 'host' ? [device(self)] : [device('host'), device(self)]);
  const health: Health = { since: 0, wasIn: status === 'ready', dropping: undefined, ...parts.health };
  const now = parts.now ?? 0;
  return {
    now,
    code: parts.code ?? 'ABCD',
    maker: parts.maker ?? false,
    session: {
      self: roster.find((e) => e.info.deviceId === self)?.info ?? device(self).info,
      role,
      status,
      clock: { now: () => now },
      roster: () => roster,
      health: () => health,
    },
    lobby: lobby(parts.lobby),
    play: { running: false, notice: undefined, last: undefined, log: { lines: [], faults: 0, version: 0 }, ...parts.play },
    games: parts.games ?? [],
    profile: { ...IPHONE, ...parts.profile },
    offer: { banner: undefined, card: undefined, row: undefined, ...parts.offer },
    sound: parts.sound ?? true,
    ui: parts.ui ?? UNTOUCHED,
  };
}

/** A roster entry: present, link 'ok', synced, unless said otherwise. Named 'phone <id>' unless `name` is given. */
export function device(deviceId: string, over: { name?: string; link?: RosterEntry['link']; synced?: boolean } = {}): RosterEntry {
  const link = over.link ?? 'ok';
  return {
    info: { deviceId, name: over.name ?? `phone ${deviceId}`, width: 390, height: 664, dpr: 3, pxPerMm: IPHONE.pxPerMm },
    present: link !== 'lost',
    link,
    sync: { synced: over.synced ?? true },
  };
}

/**
 * A hand-built Lobby with quiet defaults (no layout, no Players, nothing picked, every template, takes Controllers,
 * empty lineup, no refusal, no Match; setters that do nothing), `over` on top.
 */
export function lobby(over: Partial<Lobby> = {}): Lobby {
  return {
    layout: undefined,
    surface: undefined,
    players: [],
    lineup: [],
    seatOf: () => undefined,
    match: undefined,
    game: undefined,
    picked: undefined,
    templates: TEMPLATE_IDS,
    takesControllers: true,
    seats: 'ends',
    roleOf: () => 'tile',
    refusal: undefined,
    againRefusal: undefined,
    onChange: () => () => {},
    setGame: () => {},
    setTemplate: () => {},
    setRole: () => {},
    setOrder: () => {},
    move: () => {},
    setBot: () => {},
    setPlayers: () => {},
    start: () => undefined,
    startAgain: () => undefined,
    close: () => {},
    ...over,
  };
}

/** A Manifest for a two-player Game on a row of phones, `over` on top. */
export function manifest(over: Partial<Manifest> = {}): Manifest {
  return {
    id: 'test.duel',
    name: 'Duel',
    version: '1.0.0',
    tiles: { min: 2, max: 2 },
    controllers: { min: 0, max: 0 },
    players: { min: 2, max: 2 },
    templates: ['row'],
    host: './duel.js',
    view: './duel.js',
    ...over,
  };
}
