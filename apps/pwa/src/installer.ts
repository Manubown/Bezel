import { installOffer, type InstallOffer } from './install';
import type { ProfileWatch } from './profile';
import { keptSwitch, switchValue } from './switches';

/** localStorage: how many Matches this Device has finished (closed by their Game, with a result). */
const FINISHED_KEY = 'mgc.matchesFinished';
/** localStorage: a switch (`switches.ts`), on once a result card that carried the install offer closed; the offer does not return there. */
const DISMISSED_KEY = 'mgc.installDismissed';

/** This Device's side of the install offer: what `install.ts` decides from it, and the browser's own install. */
export interface Installer {
  /** What to offer now (`installOffer`). */
  offer(): InstallOffer;
  /** A Match this Device ran was finished by its Game: one more on the Device's count (`Situation.finished`). */
  matchFinished(): void;
  /** The result card that carried the offer closed: it does not return to a card. */
  dismiss(): void;
  /** Shows the browser's own install, if the browser has offered one and it was not used yet; resolves whether it did. */
  prompt(): Promise<boolean>;
  /** The app was installed from this page: the offer is gone. */
  onChange(fn: () => void): void;
}

/**
 * Holds what the offer needs of this Device (the HUD asks on every render): the platform, another app's browser and
 * whether the app runs installed, from the Device profile (`profile.ts`), and the install Chrome offers as an event early
 * in the page's life, which the phone's adapter keeps from its creation (`Phone.onInstallable`) and this holds until the
 * offer's button asks for it. The count of finished Matches and the dismissal are kept on the Device (`kept`).
 */
export function watchInstall(profile: ProfileWatch, kept: Pick<Storage, 'getItem' | 'setItem'> = localStorage): Installer {
  let finished = Number(kept.getItem(FINISHED_KEY)) || 0;
  let dismissed = keptSwitch(kept.getItem(DISMISSED_KEY)) ?? false;
  let offered: (() => Promise<void>) | undefined;
  const listeners: (() => void)[] = [];
  // Kept for the offer's button: left alone, Chrome would show its own install bar before the first finished Match.
  profile.phone.onInstallable((show) => (offered = show));
  // Installed from this page: the tab offers it no more.
  profile.onChange((next, prev) => {
    if (!next.installed || prev.installed) return;
    offered = undefined;
    listeners.forEach((fn) => fn());
  });
  return {
    offer: () => {
      const { platform, installed, inApp } = profile.now;
      return installOffer({ platform, installed, inApp: inApp !== undefined, finished, dismissed });
    },
    matchFinished: () => kept.setItem(FINISHED_KEY, String(++finished)),
    dismiss: () => {
      dismissed = true;
      kept.setItem(DISMISSED_KEY, switchValue(true));
    },
    async prompt() {
      const show = offered;
      if (!show) return false;
      // An offered install can be shown once; Chrome offers another later if it was turned down.
      offered = undefined;
      await show();
      return true;
    },
    onChange: (fn) => listeners.push(fn),
  };
}
