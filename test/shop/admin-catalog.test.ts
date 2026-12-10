import { beforeAll, describe, expect, it } from 'vitest';
import { shop } from '../../src/plugins/shop/index.js';
import { INQUIRY_STATUSES } from '../../src/plugins/shop/lib/inquiries.js';
import { ORDER_STATUSES } from '../../src/plugins/shop/lib/order-state.js';
import manifest from '../../src/plugins/shop/plugin.json';
import {
  missingKeys,
  pluginCatalogKeys,
  strayKeys,
} from '../admin-catalog-keys.js';
import { api, ensureSite } from './helpers.js';

/**
 * The shop's admin in Simplified Chinese (`src/plugins/shop/admin/zh-CN.json`).
 *
 * Mallok refuses a catalog key that names nothing in plugin.json, but a word
 * the catalog leaves out is simply shown in English, which is what an
 * operator in a Chinese admin saw before the catalog existed. So every word
 * plugin.json declares has to be given, and every value a badge column can
 * hold — a filter on such a column offers the values the catalog names, and
 * only those.
 */

const catalog = shop.adminCatalogs?.['zh-CN'] ?? {};
const englishCatalog = shop.adminCatalogs?.en ?? {};

const choicesOf = (field: string): readonly string[] => {
  const variants = manifest.panels.find((panel) => panel.id === 'variants');
  const declared = (
    variants?.fields as Record<string, { choices?: string[] }> | undefined
  )?.[field]?.choices;
  if (declared === undefined) {
    throw new Error(`The variants panel has no choices for ${field}.`);
  }
  return declared;
};

/** What each badge column of the manifest can hold. */
const BADGE_VALUES: Readonly<Record<string, readonly string[]>> = {
  'panels.variants.values.stock_policy.': choicesOf('stock_policy'),
  'panels.variants.values.status.': choicesOf('status'),
  // `p_shop_variant_admin` lists the same columns of the same table.
  'panels.skus.values.stock_policy.': choicesOf('stock_policy'),
  'panels.skus.values.status.': choicesOf('status'),
  'panels.inquiries.values.status.': INQUIRY_STATUSES,
  'panels.orders.values.status.': ORDER_STATUSES,
  'panels.refused-payments.values.order_status.': ORDER_STATUSES,
  // `p_shop_refused_payment` in migrations/0004_checkout.sql.
  'panels.refused-payments.values.state.': ['to_refund', 'refunded'],
  // The customer's related orders and inquiries share one `status` field.
  'panels.customers.values.status.': [...ORDER_STATUSES, ...INQUIRY_STATUSES],
};

describe('the zh-CN admin catalog of the shop', () => {
  const expected = pluginCatalogKeys(manifest);

  it('gives every word plugin.json declares', () => {
    expect(missingKeys(expected, catalog)).toEqual([]);
  });

  it('names nothing plugin.json does not declare', () => {
    expect(strayKeys(expected, catalog)).toEqual([]);
  });

  it('names every value of every badge column', () => {
    expect(Object.keys(BADGE_VALUES).sort()).toEqual(
      [...expected.badges].sort(),
    );
    const missing = Object.entries(BADGE_VALUES).flatMap(([prefix, values]) =>
      values
        .map((value) => `${prefix}${value}`)
        .filter(
          (key) => typeof catalog[key] !== 'string' || catalog[key] === '',
        ),
    );
    expect(missing).toEqual([]);
  });

  it('names no badge value that cannot occur', () => {
    const known = new Set(
      Object.entries(BADGE_VALUES).flatMap(([prefix, values]) =>
        values.map((value) => `${prefix}${value}`),
      ),
    );
    expect(
      Object.keys(catalog).filter(
        (key) => key.includes('.values.') && !known.has(key),
      ),
    ).toEqual([]);
  });
});

/** Every badge value any column can hold, as a catalog key. */
const BADGE_KEYS = Object.entries(BADGE_VALUES).flatMap(([prefix, values]) =>
  values.map((value) => `${prefix}${value}`),
);

describe('the en admin catalog of the shop', () => {
  // plugin.json is the English. The catalog gives only what plugin.json has
  // no field for — each panel's text when it has no rows, and a name for
  // each value a badge column holds, which is data rather than a word the
  // manifest declares — so that it can never put a second English word
  // beside one plugin.json declares.
  const emptyKeys = [...pluginCatalogKeys(manifest).keys].filter((key) =>
    key.endsWith('.empty'),
  );
  const given = (key: string) =>
    typeof englishCatalog[key] === 'string' && englishCatalog[key] !== '';

  it("gives every panel's text for when it has no rows", () => {
    expect(emptyKeys).not.toEqual([]);
    expect(emptyKeys.filter((key) => !given(key))).toEqual([]);
  });

  it('names every value of every badge column', () => {
    expect(BADGE_KEYS.filter((key) => !given(key))).toEqual([]);
  });

  it('gives nothing else', () => {
    expect(Object.keys(englishCatalog).sort()).toEqual(
      [...emptyKeys, ...BADGE_KEYS].sort(),
    );
  });
});

describe('the shop in the admin', () => {
  beforeAll(ensureSite);

  interface ListedPanel {
    id: string;
    label: string;
    names?: Record<string, string>;
    values?: Record<string, Record<string, string>>;
    empty?: string;
  }
  interface ListedPlugin {
    id: string;
    name: string;
    panels?: ListedPanel[];
  }

  async function listedShop(language: string): Promise<ListedPlugin> {
    const response = await api('GET', '/_mallok/api/plugins', undefined, {
      'accept-language': language,
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as
      | ListedPlugin[]
      | { plugins: ListedPlugin[] };
    const plugins = Array.isArray(body) ? body : body.plugins;
    const found = plugins.find((plugin) => plugin.id === 'shop');
    if (found === undefined) {
      throw new Error('The shop is not listed.');
    }
    return found;
  }

  it('is in Simplified Chinese for an admin set to it', async () => {
    const listed = await listedShop('zh-CN');
    expect(listed.name).toBe('商城');
    const orders = listed.panels?.find((panel) => panel.id === 'orders');
    expect(orders?.label).toBe('订单');
    expect(orders?.values?.status?.pending).toBe('待付款');
    expect(orders?.names?.tracking_no).toBe('运单号');
  });

  it('stays as plugin.json declares it in English', async () => {
    const listed = await listedShop('en');
    expect(listed.name).toBe(manifest.name);
    const orders = listed.panels?.find((panel) => panel.id === 'orders');
    expect(orders?.label).toBe('Orders');
    expect(orders?.empty).toBe(
      'No orders yet. They appear here when a buyer checks out.',
    );
    expect(orders?.values?.status?.pending).toBe('Awaiting payment');
  });
});
