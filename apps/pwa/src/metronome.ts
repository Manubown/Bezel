import type { PageLife } from '@mgc/core';
import { look } from './look';
import type { DeviceProfile, ProfileWatch } from './profile';

export const BEAT_MS = 1000;
const FLASH_MS = 80;

export interface Frame {
  ctx: CanvasRenderingContext2D;
  /** CSS px */
  w: number;
  h: number;
  dpr: number;
}

/**
 * Hi-DPI aware requestAnimationFrame loop; `draw` gets a context reset to CSS px.
 * The canvas is sized to the Device profile's viewport, the visual one where the browser has it (`profile.ts`):
 * iOS Safari lays out `position: fixed` against the large viewport, so `height: 100%` would extend under the
 * bottom toolbar. Like the SDK's paint loop, it requests no frames while the page is asleep (`page`).
 */
export function startCanvasLoop(canvas: HTMLCanvasElement, draw: (f: Frame) => void, profile: Pick<ProfileWatch, 'now' | 'onChange'>, page: PageLife): () => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  let raf = 0;
  const frame: Frame = { ctx, w: 0, h: 0, dpr: 1 };

  const resize = ({ viewport, dpr }: DeviceProfile): void => {
    frame.dpr = dpr;
    frame.w = viewport.width;
    frame.h = viewport.height;
    canvas.style.width = `${frame.w}px`;
    canvas.style.height = `${frame.h}px`;
    canvas.width = Math.round(frame.w * frame.dpr);
    canvas.height = Math.round(frame.h * frame.dpr);
  };
  resize(profile.now);
  // Only a new size resizes it: resizing clears the canvas.
  const offProfile = profile.onChange((next) => {
    if (next.viewport.width !== frame.w || next.viewport.height !== frame.h || next.dpr !== frame.dpr) resize(next);
  });

  const tick = () => {
    raf = 0;
    if (page.asleep) return; // waking restarts it
    ctx.setTransform(frame.dpr, 0, 0, frame.dpr, 0, 0);
    draw(frame);
    raf = requestAnimationFrame(tick);
  };
  const offPage = page.onChange((asleep) => {
    if (asleep) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (raf === 0) raf = requestAnimationFrame(tick);
  });
  if (!page.asleep) raf = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(raf);
    offPage();
    offProfile();
  };
}

/**
 * Sync probe shown before a layout exists: every phone flashes and counts on
 * the same shared-time beat, so misalignment is visible at a glance.
 */
export function drawMetronome({ ctx, w, h }: Frame, t: number, synced: boolean): void {
  const beat = Math.floor(t / BEAT_MS);
  const flash = synced && t - beat * BEAT_MS < FLASH_MS;
  const phase = (t - beat * BEAT_MS) / BEAT_MS;

  const paint = look();
  ctx.fillStyle = flash ? paint.fg : paint.bg;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = synced ? paint.fg : paint.rule;
  ctx.fillRect(0, h - 6, w * phase, 6);

  ctx.fillStyle = flash ? paint.bg : synced ? paint.fg : paint.fg2;
  ctx.font = `600 ${Math.min(w, h) * 0.38}px ${paint.display}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(beat % 100).padStart(2, '0'), w / 2, h / 2);
}
