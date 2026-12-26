import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkLink, taskLink } from '../src/testing';
import { ADAPTERS, settle } from './harness';

describe.each(ADAPTERS)('the %s link', (_name, adapter) => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps the Link contract: asynchronous, cloned, ordered, an abrupt and idempotent close', async () => {
    await checkLink(adapter, () => settle());
  });
});

describe('checkLink', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('names the asynchronous law for an adapter that delivers inside post', async () => {
    await expect(checkLink((load) => taskLink(load, (run) => run()), () => settle())).rejects.toThrow('Link contract: asynchronous');
  });
});
