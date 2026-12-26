import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readProfile, watchProfile, type DeviceProfile } from '../src/profile';
import { UA, androidChrome, androidFirefox, desktop, installedIphone, instagramIphone, iphoneSafari, type FakePhone } from './phones';

/** The facts a profile gives the other modules, without its sizes. */
const facts = ({ family, platform, inApp, installed, name, pxPerMm, can }: DeviceProfile) => ({ family, platform, inApp, installed, name, pxPerMm, can });

describe('the Device profile of each kind of phone', () => {
  it('an iPhone in Safari: iOS, with the wake lock and the audio session, no orientation lock; the window below Safari’s bars', () => {
    const profile = readProfile(iphoneSafari());
    expect(facts(profile)).toEqual({ family: 'iphone', platform: 'ios', inApp: undefined, installed: false, name: 'iPhone', pxPerMm: 6.1, can: { wakeLock: true, audioSession: true, orientationLock: false } });
    expect(profile.inner).toEqual({ width: 390, height: 664 });
  });

  it('the installed app on an iPhone: the same, installed, its window the whole screen', () => {
    const profile = readProfile(installedIphone());
    expect(facts(profile)).toEqual({ family: 'iphone', platform: 'ios', inApp: undefined, installed: true, name: 'iPhone', pxPerMm: 6.1, can: { wakeLock: true, audioSession: true, orientationLock: false } });
    expect(profile.inner).toEqual({ width: 390, height: 844 });
  });

  it('an Android phone in Chrome: Android, with the wake lock and the orientation lock, no audio session', () => {
    expect(facts(readProfile(androidChrome()))).toEqual({ family: 'android', platform: 'android', inApp: undefined, installed: false, name: 'Android', pxPerMm: 6.3, can: { wakeLock: true, audioSession: false, orientationLock: true } });
  });

  it('an Android phone in Firefox: the same as in Chrome, by the name its browser gives', () => {
    expect(facts(readProfile(androidFirefox()))).toEqual({ family: 'android', platform: 'android', inApp: undefined, installed: false, name: 'Linux aarch64', pxPerMm: 6.3, can: { wakeLock: true, audioSession: false, orientationLock: true } });
  });

  it('an iPhone with the page inside Instagram’s browser: the app named, and none of the three', () => {
    expect(facts(readProfile(instagramIphone()))).toEqual({ family: 'iphone', platform: 'ios', inApp: 'Instagram', installed: false, name: 'iPhone', pxPerMm: 6.1, can: { wakeLock: false, audioSession: false, orientationLock: false } });
  });

  it('a computer: other, with the wake lock only, at the desktop’s 96 dpi', () => {
    expect(facts(readProfile(desktop()))).toEqual({ family: 'other', platform: 'other', inApp: undefined, installed: false, name: 'Linux', pxPerMm: 3.78, can: { wakeLock: true, audioSession: false, orientationLock: false } });
  });
});

describe('the kind of phone, by its user agent', () => {
  it('is Android for every Android browser, and every app’s browser on Android', () => {
    for (const ua of [UA.chromeAndroid, UA.samsung, UA.firefoxAndroid, UA.instagramAndroid, UA.facebookAndroid, UA.tiktokAndroid, UA.lineAndroid, UA.androidWebView]) {
      const { family, platform } = readProfile(androidChrome({ userAgent: ua }));
      expect({ ua, family, platform }).toEqual({ ua, family: 'android', platform: 'android' });
    }
  });

  it('is an iPhone on iOS in Safari, and in every app’s browser on an iPhone', () => {
    for (const ua of [UA.safari, UA.instagramIos, UA.facebookIos, UA.tiktokIos, UA.lineIos]) {
      const { family, platform } = readProfile(iphoneSafari({ userAgent: ua }));
      expect({ ua, family, platform }).toEqual({ ua, family: 'iphone', platform: 'ios' });
    }
  });

  it('tells Chrome on an iPhone apart: its Share button is elsewhere', () => {
    const { family, platform } = readProfile(iphoneSafari({ userAgent: UA.chromeIos }));
    expect([family, platform]).toEqual(['iphone', 'ios-chrome']);
  });

  it('is an iPad for an iPad that presents itself as a Mac, by its touch points; the same user agent without them is a computer', () => {
    const ipad = readProfile(iphoneSafari({ userAgent: UA.ipadSafari, platformName: 'MacIntel', maxTouchPoints: 5 }));
    expect([ipad.family, ipad.platform, ipad.pxPerMm]).toEqual(['ipad', 'ios', 5.2]);
    const mac = readProfile(desktop({ userAgent: UA.ipadSafari, platformName: 'MacIntel', maxTouchPoints: 0 }));
    expect([mac.family, mac.platform, mac.pxPerMm]).toEqual(['other', 'other', 3.78]);
  });

  it('is other for a Linux computer, and for a user agent it does not know', () => {
    expect(readProfile(desktop()).family).toBe('other');
    const unknown = readProfile(androidChrome({ userAgent: '' }));
    expect([unknown.family, unknown.platform, unknown.inApp]).toEqual(['other', 'other', undefined]);
  });
});

describe('whether the page runs as the installed app', () => {
  it('is installed in each display mode an installed app opens in: fullscreen (what the manifest asks for), standalone, minimal-ui', () => {
    for (const displayMode of ['fullscreen', 'standalone', 'minimal-ui'] as const) expect(readProfile(androidChrome({ displayMode })).installed).toBe(true);
  });

  it('is installed on an iPhone that says so the old way, `navigator.standalone`, in a tab’s display mode', () => {
    expect(readProfile(iphoneSafari({ standalone: true, displayMode: 'browser' })).installed).toBe(true);
  });

  it('is not in a browser tab', () => {
    expect(readProfile(iphoneSafari({ standalone: false })).installed).toBe(false);
    expect(readProfile(androidChrome({ standalone: undefined })).installed).toBe(false);
  });

  it('is installed once the app was installed from this page, though the tab is still a tab', () => {
    expect(readProfile(androidChrome(), true).installed).toBe(true);
  });
});

describe('the visible area and the page zoom', () => {
  /** An iPhone in Safari whose page lays out `width` × `height` CSS px, window and visual viewport alike, on its 390 × 844 screen. */
  const iphoneShowing = (width: number, height: number) => readProfile(iphoneSafari({ inner: { width, height }, visual: { width, height } }));

  it('measures the visible area by the visual viewport, which leaves out the keyboard, else by the window; the window’s size apart', () => {
    const keyboard = readProfile(iphoneSafari({ inner: { width: 390, height: 664 }, visual: { width: 390, height: 370 } }));
    expect(keyboard.viewport).toEqual({ width: 390, height: 370 });
    expect(keyboard.inner).toEqual({ width: 390, height: 664 });
    expect(readProfile(iphoneSafari({ inner: { width: 390, height: 664 }, visual: undefined })).viewport).toEqual({ width: 390, height: 664 });
  });

  it('is 1 at 100 %, and a zoom step when the viewport is the screen scaled by one; the px per mm grow with it', () => {
    const at100 = iphoneShowing(390, 699);
    expect(at100.zoom).toBe(1);
    expect(at100.pxPerMm).toBeCloseTo(6.1);
    // Safari Page Zoom 75 % on an iPhone 12 (live test 1): 520 CSS px across a 390 px screen.
    const at75 = iphoneShowing(520, 932);
    expect(at75.zoom).toBe(1.333);
    expect(at75.pxPerMm).toBeCloseTo(6.1 * 1.333);
    // Landscape: the screen is reported portrait on iOS; the shorter sides are compared.
    const landscape = iphoneShowing(932, 520);
    expect(landscape.zoom).toBe(1.333);
    expect(landscape.pxPerMm).toBeCloseTo(6.1 * 1.333);
    const zoomedIn = iphoneShowing(293, 633);
    expect(zoomedIn.zoom).toBe(0.75);
    expect(zoomedIn.pxPerMm).toBeCloseTo(6.1 * 0.75);
  });

  it('is 1 when the viewport is not the screen at a zoom step (a desktop window, an emulated phone) or unknown', () => {
    const emulated = readProfile(desktop({ inner: { width: 420, height: 860 }, visual: { width: 420, height: 860 }, screen: { width: 800, height: 948 } }));
    expect(emulated.zoom).toBe(1); // 0.525: no step within 1.5 %
    expect(emulated.pxPerMm).toBeCloseTo(3.78);
    const desktopWindow = readProfile(desktop({ inner: { width: 1200, height: 900 }, visual: { width: 1200, height: 900 }, screen: { width: 1920, height: 1080 } }));
    expect(desktopWindow.zoom).toBe(1); // 0.833
    expect(desktopWindow.pxPerMm).toBeCloseTo(3.78);
    const unknown = iphoneShowing(0, 0);
    expect(unknown.zoom).toBe(1);
    expect(unknown.pxPerMm).toBeCloseTo(6.1);
  });
});

describe('watchProfile', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** Whether `p` has resolved by now. */
  async function resolved(p: Promise<unknown>): Promise<boolean> {
    let done = false;
    void p.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    return done;
  }

  /** Watches `phone`, recording each change it reports with what `now` was as it was reported. */
  function watching(phone: FakePhone) {
    const watch = watchProfile(phone);
    const changes: { next: DeviceProfile; prev: DeviceProfile; now: DeviceProfile }[] = [];
    watch.onChange((next, prev) => void changes.push({ next, prev, now: watch.now }));
    return { watch, changes };
  }
  /** Past the viewport's rest, however long the watch waits for it. */
  const rested = () => vi.advanceTimersByTimeAsync(600);

  describe('settled: the profile to measure the Device by', () => {
    it('comes after 120 ms when the viewport does not change', async () => {
      const { settled } = watchProfile(iphoneSafari());
      await vi.advanceTimersByTimeAsync(119);
      expect(await resolved(settled)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await resolved(settled)).toBe(true);
    });

    it('waits 120 ms after the last resize: the zoom that lands 33 ms after load is in', async () => {
      // iOS Safari applies a site's Page Zoom some tens of ms after the page's scripts start (live run 5).
      const phone = iphoneSafari();
      const { settled } = watchProfile(phone);
      await vi.advanceTimersByTimeAsync(33);
      phone.resize({ width: 520, height: 885 });
      await vi.advanceTimersByTimeAsync(119);
      expect(await resolved(settled)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await resolved(settled)).toBe(true);
      const profile = await settled;
      expect(profile.viewport).toEqual({ width: 520, height: 885 });
      expect(profile.zoom).toBe(1.333);
      expect(profile.pxPerMm).toBeCloseTo(6.1 * 1.333);
    });

    it('comes at 600 ms when the viewport never rests, with the size after the last resize', async () => {
      const phone = iphoneSafari();
      const { settled } = watchProfile(phone);
      // A resize every 50 ms, the last at 550 ms: never 120 ms of quiet before the limit.
      for (let t = 50; t <= 550; t += 50) {
        await vi.advanceTimersByTimeAsync(50);
        phone.resize({ width: 390, height: 664 - t / 10 });
      }
      expect(await resolved(settled)).toBe(false);
      await vi.advanceTimersByTimeAsync(50);
      expect(await resolved(settled)).toBe(true);
      expect((await settled).viewport).toEqual({ width: 390, height: 609 });
    });
  });

  describe('onChange', () => {
    it('reports an install from this page once, and the profile stays installed', async () => {
      const phone = androidChrome();
      const { watch, changes } = watching(phone);
      phone.markInstalled();
      await rested();
      expect(changes.map(({ prev, next }) => [prev.installed, next.installed])).toEqual([[false, true]]);
      phone.markInstalled();
      phone.resize({ width: 412, height: 700 });
      await rested();
      expect(changes.map(({ next }) => next.installed)).toEqual([true, true]);
      expect(watch.now.installed).toBe(true);
    });

    it('reports a viewport that changed size, once, and leaves the profile before it as it was', async () => {
      const phone = iphoneSafari();
      const { watch, changes } = watching(phone);
      const before = watch.now;
      // Safari's bars collapse as the page scrolls.
      phone.resize({ width: 390, height: 745 });
      await rested();
      expect(changes).toHaveLength(1);
      expect(changes[0]?.prev).toBe(before);
      expect(changes[0]?.next.viewport).toEqual({ width: 390, height: 745 });
      expect(before.viewport).toEqual({ width: 390, height: 664 });
    });

    it('reports a window that changed size under a visual viewport that did not', async () => {
      const phone = iphoneSafari();
      const { changes } = watching(phone);
      phone.resize({ width: 390, height: 745 }, { width: 390, height: 664 });
      await rested();
      expect(changes.map(({ next }) => [next.viewport, next.inner])).toEqual([[{ width: 390, height: 664 }, { width: 390, height: 745 }]]);
    });

    it('reports nothing when a resize leaves the size as it was', async () => {
      const phone = androidChrome();
      const { changes } = watching(phone);
      phone.resize({ width: 412, height: 839 });
      await rested();
      expect(changes).toEqual([]);
    });

    it('has `now` at the new profile as each change is reported, and at the last one after', async () => {
      const phone = androidChrome();
      const { watch, changes } = watching(phone);
      phone.resize({ width: 412, height: 700 });
      await rested();
      phone.resize({ width: 915, height: 340 });
      await rested();
      expect(changes).toHaveLength(2);
      for (const { next, now } of changes) expect(now).toBe(next);
      expect(watch.now).toBe(changes[1]?.next);
    });

    it('stops reporting to a listener that unsubscribed', async () => {
      const phone = androidChrome();
      const watch = watchProfile(phone);
      let heard = 0;
      const unsubscribe = watch.onChange(() => heard++);
      unsubscribe();
      phone.resize({ width: 412, height: 700 });
      phone.markInstalled();
      await rested();
      expect(heard).toBe(0);
    });
  });

  describe('info: the Device on the wire', () => {
    it('is exactly the Device id, its name, its visible size, dpr and px per mm', () => {
      expect(watchProfile(androidChrome()).info('device-1')).toStrictEqual({ deviceId: 'device-1', name: 'Android', width: 412, height: 839, dpr: 2.625, pxPerMm: 6.3 });
    });

    it('follows the profile: after a resize it carries the new size', async () => {
      const phone = iphoneSafari();
      const watch = watchProfile(phone);
      phone.resize({ width: 520, height: 885 });
      await rested();
      const info = watch.info('device-1');
      expect([info.width, info.height, info.dpr]).toEqual([520, 885, 3]);
      expect(info.pxPerMm).toBeCloseTo(6.1 * 1.333);
    });
  });
});
