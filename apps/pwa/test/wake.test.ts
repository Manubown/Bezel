import { ScriptedPage } from '@mgc/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepAwake } from '../src/wake';
import { androidChrome, instagramIphone, type FakePhone } from './phones';

/** Lets the browser answer the wake lock requests made so far. */
const answered = () => vi.advanceTimersByTimeAsync(0);

describe('keeping the screen on (connectivity-1 D11)', () => {
  let phone: FakePhone;
  let page: ScriptedPage;
  beforeEach(() => {
    vi.useFakeTimers();
    phone = androidChrome();
    page = new ScriptedPage();
  });
  afterEach(() => void vi.useRealTimers());

  it('asks for nothing before a gesture, asks on the first, and holds the lock once the browser grants it', async () => {
    const wake = keepAwake(phone, page);
    expect(phone.wakeRequests).toBe(0);
    phone.gesture();
    expect(phone.wakeRequests).toBe(1);
    expect(wake.held()).toBe(false);
    await answered();
    expect(wake.held()).toBe(true);
    expect(phone.locksHeld).toBe(1);
  });

  it('asks no more while a request is pending or a lock is held', async () => {
    keepAwake(phone, page);
    phone.gesture();
    phone.gesture();
    expect(phone.wakeRequests).toBe(1);
    await answered();
    phone.gesture();
    expect(phone.wakeRequests).toBe(1);
    expect(phone.locksHeld).toBe(1);
  });

  it('asks again on the next gesture after a refusal', async () => {
    const wake = keepAwake(phone, page);
    phone.refuseNext();
    phone.gesture();
    await answered();
    expect(wake.held()).toBe(false);
    phone.gesture();
    expect(phone.wakeRequests).toBe(2);
    await answered();
    expect(wake.held()).toBe(true);
  });

  it('notices the system’s release as the page sleeps, and asks again once the page is awake again', async () => {
    const wake = keepAwake(phone, page);
    phone.gesture();
    await answered();
    page.sleep();
    phone.systemRelease();
    expect(wake.held()).toBe(false);
    page.wake();
    expect(phone.wakeRequests).toBe(2);
    await answered();
    expect(wake.held()).toBe(true);
  });

  it('asks nothing while the page is asleep, gesture or not', async () => {
    const wake = keepAwake(phone, page);
    page.sleep();
    phone.gesture();
    expect(phone.wakeRequests).toBe(0);
    page.wake();
    phone.gesture();
    await answered();
    page.sleep();
    phone.systemRelease();
    phone.gesture();
    expect(phone.wakeRequests).toBe(1);
    expect(wake.held()).toBe(false);
  });

  it('lets go of the lock on release, and asks for none after', async () => {
    const wake = keepAwake(phone, page);
    phone.gesture();
    await answered();
    wake.release();
    expect(wake.held()).toBe(false);
    expect(phone.locksHeld).toBe(0);
    phone.gesture();
    page.sleep();
    page.wake();
    expect(phone.wakeRequests).toBe(1);
  });

  it('lets go at once of a lock the browser grants after the release', async () => {
    const wake = keepAwake(phone, page);
    phone.gesture();
    wake.release();
    await answered();
    expect(phone.locksHeld).toBe(0);
    expect(wake.held()).toBe(false);
  });

  it('does without on a phone whose browser has no wake lock (Instagram’s on an iPhone)', () => {
    const bare = instagramIphone();
    const wake = keepAwake(bare, page);
    bare.gesture();
    page.sleep();
    page.wake();
    expect(wake.held()).toBe(false);
    expect(() => wake.release()).not.toThrow();
  });
});
