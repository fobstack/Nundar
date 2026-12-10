/**
 * What the admin does from the list of every SKU (`skus` in plugin.json).
 *
 * A variant is edited in full under its product; this list is for the
 * seller who wants to see and correct the stock of many at once. Its one
 * action sets the stock of the variants ticked to one figure.
 */

import type { PluginContext } from 'mallok/worker';
import { z } from 'zod';
import { purgeProduct } from './variant-records.js';

/** The most variants one action changes. */
export const STOCK_ACTION_LIMIT = 100;

const StockParams = z.object({
  stock: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

/**
 * Sets the stock of the variants ticked, as a save in the product's editor
 * does: a figure, with the difference written to the ledger in the same
 * batch, from the stock as it is when the batch runs — not as it was when
 * the list was loaded. A variant already at the figure is not touched, and
 * gets no ledger row and no `updated_at`.
 *
 * Whether a size can be had is printed on its product's pages, so the
 * products of the variants that changed are purged. The products are read
 * in the same batch, before the stock moves: one round trip in all.
 */
export async function setVariantStock(
  ids: readonly string[],
  ctx: PluginContext,
  params: Readonly<Record<string, unknown>>,
  now: Date = new Date(),
): Promise<Response | undefined> {
  const parsed = StockParams.safeParse(params);
  if (!parsed.success) {
    return Response.json(
      {
        error: 'Stock is a whole number, 0 or more.',
        errors: { stock: 'Stock is a whole number, 0 or more.' },
      },
      { status: 422 },
    );
  }
  const bounded = ids.slice(0, STOCK_ACTION_LIMIT);
  if (bounded.length === 0) {
    return undefined;
  }
  const { stock } = parsed.data;
  const nowIso = now.toISOString();
  const list = JSON.stringify(bounded);
  const db = ctx.db;
  const [changed] = await db.batch<{ product_group: string }>([
    db
      .prepare(
        `SELECT DISTINCT product_group FROM p_shop_variant
         WHERE id IN (SELECT value FROM json_each(?)) AND stock <> ?`,
      )
      .bind(list, stock),
    // The ledger rows first, while the old figures are still in the table.
    db
      .prepare(
        `INSERT INTO p_shop_stock_adjustment
           (id, variant_id, delta, reason, ref_id, created_at)
         SELECT 'manual:' || lower(hex(randomblob(16))), id, ? - stock,
                'manual', NULL, ?
         FROM p_shop_variant
         WHERE id IN (SELECT value FROM json_each(?)) AND stock <> ?`,
      )
      .bind(stock, nowIso, list, stock),
    db
      .prepare(
        `UPDATE p_shop_variant SET stock = ?, updated_at = ?
         WHERE id IN (SELECT value FROM json_each(?)) AND stock <> ?`,
      )
      .bind(stock, nowIso, list, stock),
  ]);
  for (const row of changed?.results ?? []) {
    purgeProduct(ctx, row.product_group);
  }
  return undefined;
}
