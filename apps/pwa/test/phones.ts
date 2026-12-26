import type { Phone, Size, WakeSentinel } from '../src/profile';
import type { AudioSessionLike } from '../src/sound';

/** User agents as the browsers and apps send them (versions vary; the markers do not). */
export const UA = {
  safari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1',
  ipadSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  firefoxAndroid: 'Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0',
  desktopLinux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  instagramIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101 (iPhone15,3; iOS 18_1; en_US; en; scale=3.00; 1290x2796; 661588612)',
  instagramAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.86 Mobile Safari/537.36 Instagram 355.1.0.44.103 Android (34/14; 480dpi; 1080x2340; samsung; SM-S918B; dm3q; qcom; en_US; 659206720)',
  facebookIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/489.0.0.53.105;FBBV/670420548;FBDV/iPhone15,3;FBMD/iPhone;FBSN/iOS;FBSV/18.1;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]',
  facebookAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240905.003; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.58 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/487.0.0.55.109;]',
  tiktokIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_37.2.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US WKWebView/1 BytedanceWebview/d8a21c6',
  tiktokAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-A546B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.86 Mobile Safari/537.36 trill_370203 JsSdk/1.0 NetType/WIFI Channel/googleplay AppName/trill app_version/37.2.3 ByteLocale/en Region/DE BytedanceWebview/d8a21c6',
  lineIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.18.0',
  lineAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/128.0.6613.127 Mobile Safari/537.36 Line/14.15.1/IAB',
  androidWebView: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240905.003; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.58 Mobile Safari/537.36',
};

/** What a fixture phone is: the facts its browser reports, its sizes, and which of the optional acts it has. Each fixture below is one of these; a test overrides any part of it. */
export interface PhoneSetup {
  readonly userAgent: string;
  readonly platformName: string;
  readonly maxTouchPoints: number;
  readonly cores: number;
  readonly standalone: boolean | undefined;
  /** The display mode the page is shown in: the one `(display-mode: …)` query `matches` answers true. Every other media query is false. */
  readonly displayMode: 'browser' | 'fullscreen' | 'standalone' | 'minimal-ui';
  /** The window's size (`innerWidth`, `innerHeight`). */
  readonly inner: Size;
  /** The visual viewport's size; undefined where the browser has none. */
  readonly visual: Size | undefined;
  readonly screen: Size;
  readonly dpr: number;
  /** Which of the optional acts the browser has: `Phone.wakeLock`, `Phone.audioSession`, `Phone.lockOrientation`. */
  readonly wakeLock: boolean;
  readonly audioSession: boolean;
  readonly lockOrientation: boolean;
  /** Whether the browser ever offers its own install (`beforeinstallprompt`). */
  readonly installable: boolean;
}

/** A fixture phone: the `Phone` port a module under test is handed, and the drivers the test acts on it with. */
export interface FakePhone extends Phone {
  /** The window changes size, its visual viewport with it (to `visual`, else to `inner` where the browser has one): fires `resize`. */
  resize(inner: Size, visual?: Size): void;
  /** The app is installed from this page: fires `installed`. The open tab stays a tab: its display mode does not change. */
  markInstalled(): void;
  /** A tap or key press anywhere on the page: fires `gesture`. */
  gesture(): void;
  /** The browser offers its own install to each `onInstallable` listener, and to one that comes later until it was shown, as the adapter keeps it. Throws on a browser that never offers one. */
  offerInstall(): void;
  /** How often an offered install was shown. */
  readonly installsShown: number;
  /** How many screen wake locks were requested. */
  readonly wakeRequests: number;
  /** How many screen wake locks are granted and not released. */
  readonly locksHeld: number;
  /** The next wake lock request is refused, as a browser refuses one without a gesture or on a hidden page. */
  refuseNext(): void;
  /** The system releases every held wake lock, as it does when the page is hidden. */
  systemRelease(): void;
}

/** A phone as `setup` describes it. A request for a wake lock is answered a moment later, as a browser answers it. */
function fakePhone(setup: PhoneSetup): FakePhone {
  let inner = setup.inner;
  let visual = setup.visual;
  const listeners = { resize: new Set<() => void>(), installed: new Set<() => void>(), gesture: new Set<() => void>() };
  const fire = (event: keyof typeof listeners): void => [...listeners[event]].forEach((fn) => fn());
  const installables = new Set<(show: () => Promise<void>) => void>();
  /** The browser's install, offered and not shown yet. */
  let offered: (() => Promise<void>) | undefined;
  let installsShown = 0;
  let wakeRequests = 0;
  let refuse = false;
  const held = new Set<WakeSentinel>();
  const grant = (): WakeSentinel => {
    const releaseListeners: (() => void)[] = [];
    let released = false;
    const sentinel: WakeSentinel = {
      async release() {
        if (released) return;
        released = true;
        held.delete(sentinel);
        releaseListeners.forEach((fn) => fn());
      },
      onRelease: (fn) => void releaseListeners.push(fn),
    };
    held.add(sentinel);
    return sentinel;
  };
  const wakeLock = (): Promise<WakeSentinel> => {
    wakeRequests++;
    if (!refuse) return Promise.resolve().then(grant);
    refuse = false;
    return Promise.reject(new DOMException('The wake lock was refused.', 'NotAllowedError'));
  };
  const audioSession: AudioSessionLike = { type: 'auto' };
  // A browser tab cannot lock the orientation; the installed app, full screen, can.
  const lockOrientation = (): Promise<void> => (setup.displayMode === 'browser' ? Promise.reject(new DOMException('Not full screen.', 'NotSupportedError')) : Promise.resolve());
  return {
    userAgent: setup.userAgent,
    platformName: setup.platformName,
    maxTouchPoints: setup.maxTouchPoints,
    cores: setup.cores,
    standalone: setup.standalone,
    matches: (query) => query.split(',').some((q) => q.trim() === `(display-mode: ${setup.displayMode})`),
    size: () => ({ inner, visual, screen: setup.screen, dpr: setup.dpr }),
    on(event, fn) {
      listeners[event].add(fn);
      return () => void listeners[event].delete(fn);
    },
    onInstallable(fn) {
      installables.add(fn);
      if (offered) fn(offered);
      return () => void installables.delete(fn);
    },
    ...(setup.wakeLock ? { wakeLock } : {}),
    ...(setup.audioSession ? { audioSession } : {}),
    ...(setup.lockOrientation ? { lockOrientation } : {}),
    resize(nextInner, nextVisual) {
      inner = nextInner;
      visual = nextVisual ?? (visual && nextInner);
      fire('resize');
    },
    markInstalled() {
      offered = undefined;
      fire('installed');
    },
    gesture: () => fire('gesture'),
    offerInstall() {
      if (!setup.installable) throw new Error('This browser never offers its own install.');
      const show = async (): Promise<void> => {
        installsShown++;
        if (offered === show) offered = undefined;
      };
      offered = show;
      [...installables].forEach((fn) => fn(show));
    },
    get installsShown() {
      return installsShown;
    },
    get wakeRequests() {
      return wakeRequests;
    },
    get locksHeld() {
      return held.size;
    },
    refuseNext: () => void (refuse = true),
    systemRelease: () => [...held].forEach((sentinel) => void sentinel.release()),
  };
}

const IPHONE_SCREEN: Size = { width: 390, height: 844 };
const ANDROID_SCREEN: Size = { width: 412, height: 915 };

/*
 * What each fixture's browser can do is an assumption from the browsers' documentation, not a measurement: a live run's
 * `device` log line (`main.ts`) on each kind of phone should confirm it.
 * - iPhone Safari: the wake lock and the audio session, no orientation lock; never offers its own install.
 * - The installed app on an iPhone: the same, and `navigator.standalone` true.
 * - Android Chrome: the wake lock and the orientation lock, no audio session; offers its own install.
 * - Android Firefox: the wake lock and the orientation lock, no audio session; never offers its own install.
 * - Instagram's browser on an iPhone: none of the three; never offers an install.
 * - A computer (Chrome on Linux): the wake lock only; Chrome offers its install there too.
 */
const IPHONE_SAFARI: PhoneSetup = {
  userAgent: UA.safari,
  platformName: 'iPhone',
  maxTouchPoints: 5,
  cores: 4,
  standalone: false,
  displayMode: 'browser',
  inner: { width: 390, height: 664 },
  visual: { width: 390, height: 664 },
  screen: IPHONE_SCREEN,
  dpr: 3,
  wakeLock: true,
  audioSession: true,
  lockOrientation: false,
  installable: false,
};
const INSTALLED_IPHONE: PhoneSetup = { ...IPHONE_SAFARI, standalone: true, displayMode: 'standalone', inner: IPHONE_SCREEN, visual: IPHONE_SCREEN };
const ANDROID_CHROME: PhoneSetup = {
  userAgent: UA.chromeAndroid,
  platformName: 'Android',
  maxTouchPoints: 5,
  cores: 8,
  standalone: undefined,
  displayMode: 'browser',
  inner: { width: 412, height: 839 },
  visual: { width: 412, height: 839 },
  screen: ANDROID_SCREEN,
  dpr: 2.625,
  wakeLock: true,
  audioSession: false,
  lockOrientation: true,
  installable: true,
};
const ANDROID_FIREFOX: PhoneSetup = { ...ANDROID_CHROME, userAgent: UA.firefoxAndroid, platformName: 'Linux aarch64', installable: false };
const INSTAGRAM_IPHONE: PhoneSetup = {
  ...IPHONE_SAFARI,
  userAgent: UA.instagramIos,
  inner: { width: 390, height: 707 },
  visual: { width: 390, height: 707 },
  wakeLock: false,
  audioSession: false,
};
const DESKTOP: PhoneSetup = {
  userAgent: UA.desktopLinux,
  platformName: 'Linux',
  maxTouchPoints: 0,
  cores: 8,
  standalone: undefined,
  displayMode: 'browser',
  inner: { width: 1200, height: 900 },
  visual: { width: 1200, height: 900 },
  screen: { width: 1920, height: 1080 },
  dpr: 1,
  wakeLock: true,
  audioSession: false,
  lockOrientation: false,
  installable: true,
};

/** An iPhone (390 × 844 at dpr 3) in a Safari tab. */
export const iphoneSafari = (overrides: Partial<PhoneSetup> = {}): FakePhone => fakePhone({ ...IPHONE_SAFARI, ...overrides });
/** The installed app on that iPhone: full screen, standalone. */
export const installedIphone = (overrides: Partial<PhoneSetup> = {}): FakePhone => fakePhone({ ...INSTALLED_IPHONE, ...overrides });
/** An Android phone (412 × 915 at dpr 2.625) in a Chrome tab. */
export const androidChrome = (overrides: Partial<PhoneSetup> = {}): FakePhone => fakePhone({ ...ANDROID_CHROME, ...overrides });
/** The same Android phone in a Firefox tab. */
export const androidFirefox = (overrides: Partial<PhoneSetup> = {}): FakePhone => fakePhone({ ...ANDROID_FIREFOX, ...overrides });
/** The iPhone with the page inside Instagram's browser. */
export const instagramIphone = (overrides: Partial<PhoneSetup> = {}): FakePhone => fakePhone({ ...INSTAGRAM_IPHONE, ...overrides });
/** A computer (1920 × 1080 at dpr 1) with a Chrome window of 1200 × 900. */
export const desktop = (overrides: Partial<PhoneSetup> = {}): FakePhone => fakePhone({ ...DESKTOP, ...overrides });
