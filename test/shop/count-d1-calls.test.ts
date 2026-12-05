import { SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  countD1Calls,
  ensureSite,
  ORIGIN,
  setShopSettings,
} from './helpers.js';

/**
 * `countD1Calls` counts the round trips of the work it is given, and of
 * nothing else that happens to be running meanwhile.
 */
describe('counting round trips to D1', () => {
  beforeAll(async () => {
    await ensureSite();
  });

  it('leaves out the record Mallok writes when it flushes a purge', async () => {
    // Saving a setting queues a purge; Mallok flushes it two seconds later
    // and writes how it went. Counting the cart page over and over for
    // longer than that has one count running when the write lands.
    await setShopSettings({});
    const counts: number[] = [];
    const until = Date.now() + 2600;
    while (Date.now() < until) {
      counts.push(
        await countD1Calls(async () => {
          await (await SELF.fetch(`${ORIGIN}/_mallok/p/shop/cart`)).text();
        }),
      );
    }

    // An empty cart: Mallok's reading, and the shop's of the cart.
    expect(new Set(counts)).toEqual(new Set([2]));
  });
});
