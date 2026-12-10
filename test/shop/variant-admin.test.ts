import type { PluginContext } from 'mallok/worker';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setVariantStock } from '../../src/plugins/shop/lib/variant-admin.js';
import {
  api,
  clearShopTables,
  countD1Calls,
  createProduct,
  createVariant,
  db,
  ensureSite,
  setPrice,
  stockOf,
  type TestProduct,
} from './helpers.js';

/**
 * Every SKU of the shop in one list (`skus` in plugin.json): the variants of
 * every product, read through `p_shop_variant_admin`, with their prices and
 * stock ledger beside each, and an action that sets the stock of the ones
 * ticked.
 */

const PANEL = '/_mallok/api/plugins/shop/panels/skus';

interface Row {
  readonly [field: string]: unknown;
}

async function rows(query = '?sort=sku'): Promise<Row[]> {
  const response = await api('GET', `${PANEL}${query}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { rows: Row[] }).rows;
}

async function related(name: string, parent: string): Promise<Row[]> {
  const response = await api(
    'GET',
    `${PANEL}/related/${name}?parent=${encodeURIComponent(parent)}`,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { rows: Row[] }).rows;
}

function setStock(ids: readonly string[], stock: unknown): Promise<Response> {
  return api('POST', `${PANEL}/actions/variant_set_stock`, {
    ids,
    params: { stock },
  });
}

async function ledger(): Promise<
  { variant_id: string; delta: number; reason: string }[]
> {
  const { results } = await db()
    .prepare(
      `SELECT variant_id, delta, reason FROM p_shop_stock_adjustment
       ORDER BY variant_id`,
    )
    .all<{ variant_id: string; delta: number; reason: string }>();
  return results;
}

/** A context for calling the action directly, with the purges it asks for. */
function context(): { ctx: PluginContext; purged: string[][] } {
  const purged: string[][] = [];
  return {
    purged,
    ctx: {
      db: db(),
      settings: {},
      purgeTags: async (tags: readonly string[]) => {
        purged.push([...tags]);
        return { attempted: false, ok: false };
      },
      waitUntil: () => undefined,
    } as unknown as PluginContext,
  };
}

describe('every SKU in one list', () => {
  let screw: TestProduct;
  let bolt: TestProduct;

  beforeAll(async () => {
    await ensureSite();
    screw = await createProduct({ title: 'Cap screw', slug: 'skus-screw' });
    // The same product in German: the list names it in the default language.
    await createProduct({
      title: 'Zylinderschraube',
      slug: 'skus-zylinderschraube',
      locale: 'de',
      translationGroup: screw.translationGroup,
    });
    // A product that is out in German only.
    bolt = await createProduct({
      title: 'Flanschschraube',
      slug: 'skus-flanschschraube',
      locale: 'de',
    });
  });

  beforeEach(async () => {
    await clearShopTables();
    await createVariant({
      id: 'cs-10',
      productGroup: screw.translationGroup,
      sku: 'CS-10',
      moq: 100,
      stock: 400,
      optionValues: { length: '10 mm', grade: '5' },
      leadTime: [5, 10],
    });
    await createVariant({
      id: 'cs-16',
      productGroup: screw.translationGroup,
      sku: 'CS-16',
      stock: 0,
      stockPolicy: 'made_to_order',
      leadTime: [15, 15],
    });
    await createVariant({
      id: 'fb-8',
      productGroup: bolt.translationGroup,
      sku: 'FB-8',
      stock: 12,
      status: 'archived',
    });
    await setPrice({
      variantId: 'cs-10',
      currency: 'USD',
      amountMinor: 185,
      source: 'base',
    });
    await setPrice({
      variantId: 'cs-10',
      currency: 'EUR',
      amountMinor: 170,
      source: 'manual',
    });
  });

  it('lists the variants of every product, each with its product and figures', async () => {
    const listed = await rows();

    expect(listed.map((row) => row.sku)).toEqual(['CS-10', 'CS-16', 'FB-8']);
    expect(listed[0]).toMatchObject({
      id: 'cs-10',
      sku: 'CS-10',
      // The default language's title, though a German one exists.
      product: 'Cap screw',
      // The base price, spelled out: a table panel shows a column as stored.
      price: 'USD 1.85',
      stock: 400,
      moq: 100,
      stock_policy: 'track',
      status: 'active',
      options: 'length: 10 mm, grade: 5',
      lead_time: '5–10',
      weight_grams: '',
    });
    expect(listed[1]).toMatchObject({
      sku: 'CS-16',
      // No price at all: quoted on request.
      price: '',
      stock_policy: 'made_to_order',
      options: '',
      lead_time: '15',
    });
    // A product out in no default-language version is named in its own.
    expect(listed[2]).toMatchObject({
      sku: 'FB-8',
      product: 'Flanschschraube',
      status: 'archived',
      lead_time: '',
    });
  });

  it('finds a variant by its SKU or its product, and filters by status', async () => {
    const skus = (list: Row[]): unknown[] => list.map((row) => row.sku);

    expect(skus(await rows('?sort=sku&q=CS-16'))).toEqual(['CS-16']);
    expect(skus(await rows('?sort=sku&q=cap'))).toEqual(['CS-10', 'CS-16']);
    expect(skus(await rows('?sort=sku&status=archived'))).toEqual(['FB-8']);
    expect(skus(await rows('?sort=sku&stock_policy=made_to_order'))).toEqual([
      'CS-16',
    ]);
  });

  it('shows a variant’s price in each currency, and where each came from', async () => {
    expect(await related('prices', 'cs-10')).toEqual([
      expect.objectContaining({
        currency: 'EUR',
        amount: 'EUR 1.70',
        source: 'manual',
      }),
      expect.objectContaining({
        currency: 'USD',
        amount: 'USD 1.85',
        source: 'base',
      }),
    ]);
    expect(await related('prices', 'cs-16')).toEqual([]);
  });

  describe('setting the stock of the variants ticked', () => {
    it('sets each to the figure and records the difference in its ledger', async () => {
      const response = await setStock(['cs-10', 'fb-8'], 250);

      expect(response.status).toBe(200);
      expect(await stockOf('cs-10')).toBe(250);
      expect(await stockOf('fb-8')).toBe(250);
      // Not ticked, not touched.
      expect(await stockOf('cs-16')).toBe(0);
      expect(await ledger()).toEqual([
        { variant_id: 'cs-10', delta: -150, reason: 'manual' },
        { variant_id: 'fb-8', delta: 238, reason: 'manual' },
      ]);
      // The ledger beside the variant, signed.
      expect(await related('ledger', 'cs-10')).toEqual([
        expect.objectContaining({
          delta: '-150',
          reason: 'manual',
          order_no: '',
        }),
      ]);
      expect(await related('ledger', 'fb-8')).toEqual([
        expect.objectContaining({ delta: '+238' }),
      ]);
    });

    it('leaves a variant already at the figure as it was, with no ledger row', async () => {
      const before = await db()
        .prepare("SELECT updated_at FROM p_shop_variant WHERE id = 'cs-10'")
        .first<{ updated_at: string }>();

      await setStock(['cs-10', 'cs-16'], 400);

      expect(await ledger()).toEqual([
        { variant_id: 'cs-16', delta: 400, reason: 'manual' },
      ]);
      const after = await db()
        .prepare("SELECT updated_at FROM p_shop_variant WHERE id = 'cs-10'")
        .first<{ updated_at: string }>();
      expect(after?.updated_at).toBe(before?.updated_at);
    });

    it('refuses a figure that is not a whole number of 0 or more, and writes nothing', async () => {
      for (const stock of [-1, 2.5, '7', null]) {
        const response = await setStock(['cs-10'], stock);
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.status).toBeLessThan(500);
      }
      expect(await stockOf('cs-10')).toBe(400);
      expect(await ledger()).toEqual([]);
    });

    it('reads, records and writes in one round trip', async () => {
      const { ctx } = context();

      const calls = await countD1Calls(() =>
        setVariantStock(['cs-10', 'cs-16', 'fb-8'], ctx, { stock: 5 }),
      );

      expect(calls).toBe(1);
    });

    it('purges the pages of each product whose stock moved, once', async () => {
      const { ctx, purged } = context();

      // Two of the screw's variants and the bolt, which is at 12 already.
      await setVariantStock(['cs-10', 'cs-16', 'fb-8'], ctx, { stock: 12 });

      expect(purged).toEqual([[screw.translationGroup]]);
    });
  });
});
