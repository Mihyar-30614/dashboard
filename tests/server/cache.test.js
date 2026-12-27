import { describe, it, expect, beforeEach } from 'vitest';
import { Cache } from '@server/cache.js';

describe('Cache', () => {
  let c;
  beforeEach(() => { c = new Cache({ max: 3 }); });

  it('returns undefined on miss', () => {
    expect(c.get('x')).toBeUndefined();
  });

  it('stores and retrieves within TTL', () => {
    c.set('x', 1, 1000);
    expect(c.get('x')).toBe(1);
  });

  it('expires after TTL', async () => {
    c.set('x', 1, 5);
    await new Promise(r => setTimeout(r, 20));
    expect(c.get('x')).toBeUndefined();
  });

  it('evicts least-recently-set when over max', () => {
    c.set('a', 1, 1000);
    c.set('b', 2, 1000);
    c.set('c', 3, 1000);
    c.set('d', 4, 1000);
    expect(c.get('a')).toBeUndefined();
    expect(c.get('d')).toBe(4);
  });
});

it('shares in-flight collection, bypasses cached values on fresh samples and retries failures', async () => {
  const cache = new Cache();
  let calls = 0;
  const read = () => cache.load('x', 5000, () => ++calls);
  expect(await Promise.all([read(), read(), read()])).toEqual([1, 1, 1]);
  expect(await read()).toBe(1);
  expect(await cache.load('x', 5000, () => ++calls, { fresh: true })).toBe(2);
  await expect(cache.load('y', 5000, () => { throw Error('unavailable'); })).rejects.toThrow('unavailable');
  expect(await cache.load('y', 5000, () => 3)).toBe(3);
});

it('does not repopulate after invalidation during collection', async () => {
  const cache = new Cache();
  let finish;
  const wait = new Promise(resolve => { finish = resolve; });
  const pending = cache.load('x', 5000, () => wait);
  cache.clear();
  await cache.load('x', 5000, () => 'current');
  finish('obsolete');
  await pending;
  expect(cache.get('x')).toBe('current');
});
