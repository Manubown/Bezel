import { describe, expect, it } from 'vitest';
import brand from '../../../brand.json';
import { inAppBrowser, installOffer, spendsOffer, type Situation } from '../src/install';
import { UA } from './phones';

describe('inAppBrowser', () => {
  it('recognises Instagram', () => {
    expect(inAppBrowser(UA.instagramIos)).toBe('Instagram');
    expect(inAppBrowser(UA.instagramAndroid)).toBe('Instagram');
  });

  it('recognises Facebook and its Messenger', () => {
    expect(inAppBrowser(UA.facebookIos)).toBe('Facebook');
    expect(inAppBrowser(UA.facebookAndroid)).toBe('Facebook');
  });

  it('recognises TikTok', () => {
    expect(inAppBrowser(UA.tiktokIos)).toBe('TikTok');
    expect(inAppBrowser(UA.tiktokAndroid)).toBe('TikTok');
  });

  it('recognises Line', () => {
    expect(inAppBrowser(UA.lineIos)).toBe('Line');
    expect(inAppBrowser(UA.lineAndroid)).toBe('Line');
  });

  it('recognises any other app’s Android WebView by its marker', () => {
    expect(inAppBrowser(UA.androidWebView)).toBe('Android WebView');
  });

  it('leaves the browsers alone', () => {
    for (const ua of [UA.safari, UA.chromeIos, UA.ipadSafari, UA.chromeAndroid, UA.samsung, UA.firefoxAndroid, UA.desktopLinux]) expect(inAppBrowser(ua)).toBeUndefined();
  });
});

describe('installOffer', () => {
  /** An Android phone in Chrome that has finished one Match and seen no offer yet. */
  const after = (s: Partial<Situation> = {}): Situation => ({ platform: 'android', installed: false, inApp: false, finished: 1, dismissed: false, ...s });
  const nothing = { banner: undefined, card: undefined, row: undefined };

  it('offers nothing to the installed app: no card, no row, no banner', () => {
    expect(installOffer(after({ installed: true }))).toEqual(nothing);
    expect(installOffer(after({ installed: true, platform: 'ios', finished: 5 }))).toEqual(nothing);
    expect(installOffer(after({ installed: true, inApp: true, finished: 0 }))).toEqual(nothing);
  });

  it('inside another app’s browser shows the banner at once, before any Match, and offers no install it could not do', () => {
    for (const finished of [0, 1, 4]) {
      const offer = installOffer(after({ inApp: true, finished }));
      expect(offer.banner?.headline).toBe('Open this page in Safari or Chrome');
      expect(offer.card).toBeUndefined();
      expect(offer.row).toBeUndefined();
    }
    expect(installOffer(after({ inApp: true, platform: 'ios', finished: 0 })).banner?.headline).toBe('Open this page in Safari or Chrome');
  });

  it('offers nothing before the first finished Match', () => {
    for (const platform of ['android', 'ios', 'ios-chrome'] as const) expect(installOffer(after({ platform, finished: 0 }))).toEqual(nothing);
  });

  it('after the first finished Match offers Android the browser’s own install, with the reason, on the card and as the sheet’s row', () => {
    const { banner, card, row } = installOffer(after());
    expect(banner).toBeUndefined();
    expect(card).toEqual(row);
    expect(card?.headline).toBe(`Add ${brand.name} to your home screen`);
    expect(card?.reason).toBe('It opens full screen, with no browser bars.');
    expect(card?.button).toBe('Install');
    // What the button falls back to when the browser has offered no install: its menu.
    expect(card?.steps).toEqual(['Open the browser’s menu ⋮', 'Tap Install app (or Add to Home screen)']);
    expect(installOffer(after({ finished: 7 })).card).toEqual(card);
  });

  it('after the first finished Match gives an iPhone or iPad the steps, Share then Add to Home Screen, and no button', () => {
    const { card, row } = installOffer(after({ platform: 'ios' }));
    expect(card).toEqual(row);
    expect(card?.reason).toBe('It opens full screen, with no browser bars.');
    expect(card?.button).toBeUndefined();
    // Safari since iOS 26 keeps Share in its ⋯ menu; before, Share is in the bar.
    expect(card?.steps).toEqual(['Tap Share (in Safari’s ⋯ menu on a newer iPhone)', 'Tap Add to Home Screen, then Add']);
  });

  it('gives Chrome on iOS its own wording: Share sits beside the address bar', () => {
    const { card } = installOffer(after({ platform: 'ios-chrome' }));
    expect(card?.button).toBeUndefined();
    expect(card?.steps).toEqual(['Tap Share, right of the address bar', 'Tap Add to Home Screen, then Add']);
  });

  it('offers a computer nothing: the app is for phones', () => {
    expect(installOffer(after({ platform: 'other', finished: 3 }))).toEqual(nothing);
  });

  it('once dismissed, leaves the result card and keeps the sheet’s row', () => {
    for (const platform of ['android', 'ios', 'ios-chrome'] as const) {
      const { banner, card, row } = installOffer(after({ platform, finished: 2, dismissed: true }));
      expect(banner).toBeUndefined();
      expect(card).toBeUndefined();
      expect(row).toEqual(installOffer(after({ platform })).row);
    }
  });

  it('is spent when its person closes the card that carried it, or uses the offer on it (story 29)', () => {
    expect(installOffer(after({ finished: 2, dismissed: spendsOffer('closed') })).card).toBeUndefined();
    expect(installOffer(after({ finished: 2, dismissed: spendsOffer('used') })).card).toBeUndefined();
  });

  it('comes back on the next result card when the next Match took its card’s place before anyone closed it', () => {
    expect(installOffer(after({ finished: 2, dismissed: spendsOffer('replaced') })).card?.headline).toBe(`Add ${brand.name} to your home screen`);
  });
});
