import { describe, expect, it } from 'vitest';
import { watchInstall } from '../src/installer';
import { watchProfile } from '../src/profile';
import { androidChrome, installedIphone, instagramIphone } from './phones';

/** The Device's storage for the app: what one visit keeps, the next finds. */
function deviceStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const kept = new Map<string, string>();
  return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) };
}

const nothing = { banner: undefined, card: undefined, row: undefined };

describe('the install offer on this Device (spec D13)', () => {
  it('offers nothing before the first finished Match, then Android Chrome its install on the result card and as the sheet’s row', () => {
    const installer = watchInstall(watchProfile(androidChrome()), deviceStorage());
    expect(installer.offer()).toEqual(nothing);
    installer.matchFinished();
    const { banner, card, row } = installer.offer();
    expect(banner).toBeUndefined();
    expect(card?.button).toBe('Install');
    expect(row).toEqual(card);
  });

  it('once dismissed, leaves the result card and keeps the row, on this visit and the next', () => {
    const kept = deviceStorage();
    const visit = watchInstall(watchProfile(androidChrome()), kept);
    visit.matchFinished();
    visit.dismiss();
    expect(visit.offer().card).toBeUndefined();
    expect(visit.offer().row?.button).toBe('Install');
    // The next visit finds the dismissal and the finished Match (the row comes only after one) on the Device.
    const next = watchInstall(watchProfile(androidChrome()), kept);
    expect(next.offer().card).toBeUndefined();
    expect(next.offer().row?.button).toBe('Install');
  });

  it('offers the installed app nothing, however many Matches it finished', () => {
    const installer = watchInstall(watchProfile(installedIphone()), deviceStorage());
    installer.matchFinished();
    installer.matchFinished();
    expect(installer.offer()).toEqual(nothing);
  });

  it('inside Instagram’s browser shows the banner at once, and no install it could not do', () => {
    const { banner, card, row } = watchInstall(watchProfile(instagramIphone()), deviceStorage()).offer();
    expect(banner?.headline).toBe('Open this page in Safari or Chrome');
    expect(card).toBeUndefined();
    expect(row).toBeUndefined();
  });

  it('shows the browser’s own install only once the browser offered it, and each offer once', async () => {
    const phone = androidChrome();
    const installer = watchInstall(watchProfile(phone), deviceStorage());
    expect(await installer.prompt()).toBe(false);
    phone.offerInstall();
    expect(await installer.prompt()).toBe(true);
    expect(phone.installsShown).toBe(1);
    expect(await installer.prompt()).toBe(false);
    expect(phone.installsShown).toBe(1);
  });

  it('is gone once the app was installed from this page: its listener hears it, and the browser’s install is not shown', async () => {
    const phone = androidChrome();
    const installer = watchInstall(watchProfile(phone), deviceStorage());
    installer.matchFinished();
    phone.offerInstall();
    let heard = 0;
    installer.onChange(() => heard++);
    phone.markInstalled();
    expect(heard).toBe(1);
    expect(installer.offer()).toEqual(nothing);
    expect(await installer.prompt()).toBe(false);
    expect(phone.installsShown).toBe(0);
  });
});
