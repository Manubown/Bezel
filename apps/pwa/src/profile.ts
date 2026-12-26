import type { DeviceId, DeviceInfo } from '@mgc/core';
import { INSTALLED_QUERY, inAppBrowser, type Platform } from './install';
import type { AudioSessionLike } from './sound';

/** What kind of phone a Device is, by its user agent: the one OS derivation every platform fact starts from. */
export type Family = 'iphone' | 'ipad' | 'android' | 'other';

/** A width and height in CSS px. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A screen wake lock this page holds. */
export interface WakeSentinel {
  release(): Promise<void>;
  /** `fn` hears the lock end, released by the page or by the system (the page was hidden). */
  onRelease(fn: () => void): void;
}

/**
 * The port: one phone's browser. An absent optional member means "this phone has none". `browserPhone` is the only
 * reader of navigator / matchMedia / screen / visualViewport for platform facts; a test hands a module a fake instead.
 * What the facts mean for the Device is `DeviceProfile` (`readProfile`).
 */
export interface Phone {
  readonly userAgent: string;
  /** `navigator.userAgentData?.platform ?? navigator.platform`: the name the Session shows for this Device. */
  readonly platformName: string;
  readonly maxTouchPoints: number;
  readonly cores: number;
  /** `navigator.standalone` (iOS). */
  readonly standalone: boolean | undefined;
  /** `matchMedia(query).matches`. */
  matches(query: string): boolean;
  size(): { readonly inner: Size; readonly visual: Size | undefined; readonly screen: Size; readonly dpr: number };
  /**
   * `resize`: the window or its visual viewport changed size. `installed`: the app was installed from this page
   * (`appinstalled`). `gesture`: a pointerdown or keydown anywhere on the page, heard in the capture phase. Returns the
   * unsubscribe.
   */
  on(event: 'resize' | 'installed' | 'gesture', fn: () => void): () => void;
  /**
   * The browser offered its own install (`beforeinstallprompt`, already `preventDefault`ed by the adapter, which listens
   * from its creation so the event is never missed); `show` shows it. Returns the unsubscribe.
   */
  onInstallable(fn: (show: () => Promise<void>) => void): () => void;
  /** Screen Wake Lock (`navigator.wakeLock.request('screen')`); absent where the browser has none. */
  readonly wakeLock?: () => Promise<WakeSentinel>;
  /** `navigator.audioSession` (Safari); absent elsewhere. */
  readonly audioSession?: AudioSessionLike;
  /** `screen.orientation.lock`; absent where the browser has none. Rejects in a browser tab. */
  readonly lockOrientation?: (orientation: 'portrait') => Promise<void>;
}

/** Chrome's `beforeinstallprompt` event (Android, and Chromium browsers built on it); the DOM typings lack it. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
}

/** The browser's facts the DOM typings lack. */
type BrowserNavigator = Navigator & { userAgentData?: { platform?: string }; standalone?: boolean; audioSession?: AudioSessionLike };

/** `screen.orientation`, missing in older Safari; `lock` is missing from the DOM typings and from desktop browsers. */
type BrowserOrientation = (ScreenOrientation & { lock?(orientation: string): Promise<void> }) | undefined;

/** Capture: a Game's own listeners cannot keep the gesture from the page. */
const GESTURE = { capture: true } as const;

/**
 * The production adapter: this page's browser (`win`). Must be created before the page's first `await`: Chrome offers
 * its install as an event early in the page's life, and the adapter listens from its creation.
 */
export function browserPhone(win: Window & typeof globalThis = window): Phone {
  const nav = win.navigator as BrowserNavigator;
  const orientation = win.screen.orientation as BrowserOrientation;
  const orientationLock = orientation?.lock;
  const installable = new Set<(show: () => Promise<void>) => void>();
  let offered: (() => Promise<void>) | undefined;
  win.addEventListener('beforeinstallprompt', (e) => {
    // Kept for the offer's button: left alone, Chrome would show its own install bar before the first finished Match.
    e.preventDefault();
    const event = e as InstallPromptEvent;
    const show = (): Promise<void> => event.prompt();
    offered = show;
    for (const fn of [...installable]) fn(show);
  });
  // Installed from this page: the install the browser offered is spent.
  win.addEventListener('appinstalled', () => (offered = undefined));
  return {
    userAgent: nav.userAgent,
    platformName: nav.userAgentData?.platform ?? nav.platform,
    maxTouchPoints: nav.maxTouchPoints,
    cores: nav.hardwareConcurrency,
    standalone: nav.standalone,
    matches: (query) => win.matchMedia(query).matches,
    size: () => {
      const vv = win.visualViewport;
      return {
        inner: { width: win.innerWidth, height: win.innerHeight },
        visual: vv ? { width: vv.width, height: vv.height } : undefined,
        screen: { width: win.screen.width, height: win.screen.height },
        dpr: win.devicePixelRatio,
      };
    },
    on(event, fn) {
      // A listener per subscription: the same `fn` twice is two subscriptions.
      const heard = (): void => fn();
      if (event === 'resize') {
        const vv = win.visualViewport;
        win.addEventListener('resize', heard);
        vv?.addEventListener('resize', heard);
        return () => {
          win.removeEventListener('resize', heard);
          vv?.removeEventListener('resize', heard);
        };
      }
      if (event === 'installed') {
        win.addEventListener('appinstalled', heard);
        return () => win.removeEventListener('appinstalled', heard);
      }
      const doc = win.document;
      doc.addEventListener('pointerdown', heard, GESTURE);
      doc.addEventListener('keydown', heard, GESTURE);
      return () => {
        doc.removeEventListener('pointerdown', heard, GESTURE);
        doc.removeEventListener('keydown', heard, GESTURE);
      };
    },
    onInstallable(fn) {
      installable.add(fn);
      if (offered) fn(offered);
      return () => void installable.delete(fn);
    },
    ...('wakeLock' in nav && {
      wakeLock: async (): Promise<WakeSentinel> => {
        const lock = await nav.wakeLock.request('screen');
        return { release: () => lock.release(), onRelease: (fn) => lock.addEventListener('release', () => fn()) };
      },
    }),
    ...(nav.audioSession !== undefined && { audioSession: nav.audioSession }),
    ...(typeof orientationLock === 'function' && { lockOrientation: (o: 'portrait') => orientationLock.call(orientation, o) }),
  };
}

/** What kind of phone this Device is and what its browser can do: frozen plain data, replaced on change, never mutated (`watchProfile`). */
export interface DeviceProfile {
  readonly family: Family;
  /** For the install offer (`install.ts`): family plus Chrome on iOS. */
  readonly platform: Platform;
  /** The other app whose browser shows this page (`inAppBrowser`), else undefined. */
  readonly inApp: string | undefined;
  /** Display mode (`INSTALLED_QUERY`), or `standalone === true`, or installed from this page; once true it stays true. */
  readonly installed: boolean;
  /** `Phone.platformName`; becomes `DeviceInfo.name` unchanged. */
  readonly name: string;
  /** Visible CSS px: the visual viewport, else the inner size. `visualViewport` excludes browser toolbars where `innerHeight` may not. */
  readonly viewport: Size;
  /** The window's CSS px (`Phone.size().inner`), which may take in the toolbars `viewport` leaves out; the session log's `viewport` line has both. */
  readonly inner: Size;
  readonly screen: Size;
  readonly dpr: number;
  /** Page zoom (`pageZoom`). */
  readonly zoom: number;
  /** Family heuristic (`PX_PER_MM`) times `zoom`. */
  readonly pxPerMm: number;
  readonly can: { readonly wakeLock: boolean; readonly audioSession: boolean; readonly orientationLock: boolean };
  /** For the session log's `device` line only; no module decides anything from it. */
  readonly raw: { readonly ua: string; readonly touchPoints: number; readonly cores: number };
}

/** The kind of phone by the user agent; `maxTouchPoints` tells an iPad, whose Safari presents itself as a Mac, from a Mac. */
function familyOf(ua: string, maxTouchPoints: number): Family {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPod/i.test(ua)) return 'iphone';
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1)) return 'ipad';
  return 'other';
}

/** Where the page runs as far as installing it goes (`Platform`): iPhone and iPad alike, Chrome on iOS apart. */
function platformOf(family: Family, ua: string): Platform {
  if (family === 'android') return 'android';
  if (family === 'other') return 'other';
  return /\bCriOS\//.test(ua) ? 'ios-chrome' : 'ios';
}

/**
 * CSS px per mm. Browsers expose no physical DPI, so this is a platform
 * heuristic: Android dp = 1/160 in; iPhone points ≈ 150–165 ppi; iPad ≈ 132 ppi;
 * desktop CSS reference pixel = 96 dpi. Replaced by calibration in a later milestone.
 */
const PX_PER_MM: Readonly<Record<Family, number>> = { android: 6.3, iphone: 6.1, ipad: 5.2, other: 3.78 };

/** The zoom levels browsers offer (Safari's Aa menu, Chrome's page zoom), as CSS px per CSS px at 100 %. */
const ZOOM_STEPS = [2, 1.75, 1.5, 1.333, 1.25, 1.176, 1.111, 1, 0.909, 0.87, 0.8, 0.75, 0.667, 0.571, 0.5];

/**
 * How many CSS px the page lays out per CSS px at 100 %: Safari's Page Zoom
 * (Aa menu) changes the viewport's CSS width while `screen.width` stays at
 * 100 %, so 75 % page zoom gives 1.333 (520 px across a 390 px screen) and the
 * same millimetre holds 1.333× the px. Portrait sides on both (iOS reports the
 * screen in portrait whatever the orientation). Only a ratio within 1.5 % of a
 * zoom step counts: a window that is not the screen (a desktop, an emulated
 * phone) gives some other ratio and is taken as 1.
 */
function pageZoom(inner: Size, screen: Size): number {
  const viewport = Math.min(inner.width, inner.height);
  const screenPx = Math.min(screen.width, screen.height);
  if (!(viewport > 0) || !(screenPx > 0)) return 1;
  const ratio = viewport / screenPx;
  return ZOOM_STEPS.find((z) => Math.abs(ratio / z - 1) < 0.015) ?? 1;
}

/** One snapshot, derived purely from the port. `installedHere`: the app was installed from this page (`watchProfile` remembers it). */
export function readProfile(phone: Phone, installedHere = false): DeviceProfile {
  const ua = phone.userAgent;
  const family = familyOf(ua, phone.maxTouchPoints);
  const size = phone.size();
  const viewport = size.visual ?? size.inner;
  const zoom = pageZoom(size.inner, size.screen);
  return Object.freeze({
    family,
    platform: platformOf(family, ua),
    inApp: inAppBrowser(ua),
    // The page runs as the installed app: its display mode (`INSTALLED_QUERY`), or on an iPhone the older `navigator.standalone`.
    installed: installedHere || phone.standalone === true || phone.matches(INSTALLED_QUERY),
    name: phone.platformName,
    viewport: Object.freeze({ width: viewport.width, height: viewport.height }),
    inner: Object.freeze({ width: size.inner.width, height: size.inner.height }),
    screen: Object.freeze({ width: size.screen.width, height: size.screen.height }),
    dpr: size.dpr || 1,
    zoom,
    pxPerMm: PX_PER_MM[family] * zoom,
    can: Object.freeze({ wakeLock: phone.wakeLock !== undefined, audioSession: phone.audioSession !== undefined, orientationLock: phone.lockOrientation !== undefined }),
    raw: Object.freeze({ ua, touchPoints: phone.maxTouchPoints, cores: phone.cores }),
  });
}

/** Whether two profiles hold the same data: plain values and frozen plain objects of them, compared field by field. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((k) => same(left[k], right[k]));
}

/**
 * Resolves once the viewport has stopped changing: `quietMs` without a `resize`, or `maxMs` at most.
 * iOS Safari applies a site's Page Zoom some tens of ms after the page's scripts start (live run 5: 390 px
 * across at load, 520 px 33 ms later), so a size taken at load can be the one before the zoom, and the
 * Device's Tile then has the wrong size for its whole Session. Measure after this.
 */
function viewportSettled(phone: Pick<Phone, 'on'>, quietMs = 120, maxMs = 600): Promise<void> {
  return new Promise((resolve) => {
    let quiet = setTimeout(done, quietMs);
    const limit = setTimeout(done, maxMs);
    const stop = phone.on('resize', changed);
    function changed(): void {
      clearTimeout(quiet);
      quiet = setTimeout(done, quietMs);
    }
    function done(): void {
      clearTimeout(quiet);
      clearTimeout(limit);
      stop();
      resolve();
    }
  });
}

/** This Device's profile for the page's lifetime: the current one, the one to measure the Device by, and each change. */
export interface ProfileWatch {
  /** The acts (wake lock, orientation lock, audio session, the browser's install). */
  readonly phone: Phone;
  readonly now: DeviceProfile;
  /**
   * `now` once the viewport has rested: 120 ms without a resize, 600 ms at most (`viewportSettled`). A DeviceInfo is
   * built after this.
   */
  readonly settled: Promise<DeviceProfile>;
  /** After `installed` or the viewport changed; never called with an equal profile; `now` is already `next`. */
  onChange(fn: (next: DeviceProfile, prev: DeviceProfile) => void): () => void;
  /** The wire-shape DeviceInfo from `now`: { deviceId, name, width, height, dpr, pxPerMm }. */
  info(deviceId: DeviceId): DeviceInfo;
}

/**
 * Follows this Device's profile on `phone`: read again on each resize and on an install from this page, which it
 * remembers (the display mode of the open tab does not change with it). The Session's DeviceInfo (`info`) is taken once
 * `settled`; the install offer (`installer.ts`) hears installs through `onChange`.
 */
export function watchProfile(phone: Phone): ProfileWatch {
  let now = readProfile(phone);
  let installedHere = false;
  const listeners = new Set<(next: DeviceProfile, prev: DeviceProfile) => void>();
  const read = (): void => {
    const prev = now;
    const next = readProfile(phone, installedHere || prev.installed);
    if (same(next, prev)) return;
    now = next;
    for (const fn of [...listeners]) fn(next, prev);
  };
  phone.on('resize', read);
  phone.on('installed', () => {
    installedHere = true;
    read();
  });
  // Read once more as it rests, so the size is the one after the zoom even where no resize announced it.
  const settled = viewportSettled(phone).then(() => {
    read();
    return now;
  });
  return {
    phone,
    get now() {
      return now;
    },
    settled,
    onChange(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    info: (deviceId) => ({ deviceId, name: now.name, width: now.viewport.width, height: now.viewport.height, dpr: now.dpr, pxPerMm: now.pxPerMm }),
  };
}
