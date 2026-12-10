-- Shop plugin: every SKU of the shop in one list, for the admin.
--
-- Mallok's migrator drops whole-line comments and then splits on semicolons,
-- so a comment must have a line to itself, and none here contains a
-- semicolon. Every statement is idempotent.
--
-- A variant is edited under its product, in the records panel attached to
-- the product's editor. That panel shows one product's variants, and a
-- seller with many products had no way to see every SKU's stock and price
-- at once. These views are that list. A table panel shows a column as it is
-- stored, so the amounts are spelled out here, as in 0004's views.

-- One row a variant. Its product's name is the title in the site's default
-- language, else in whichever language comes first: a list for the seller
-- reads one language, and a variant names a translation group, not a page
CREATE VIEW IF NOT EXISTS p_shop_variant_admin AS
SELECT
  v.id,
  v.product_group,
  v.sku,
  COALESCE((
    SELECT c.title FROM content AS c
    WHERE c.translation_group = v.product_group
    ORDER BY c.locale = (SELECT s.default_locale FROM site AS s WHERE s.id = 1) DESC,
             c.locale
    LIMIT 1
  ), '') AS product,
  COALESCE((
    SELECT group_concat(o.key || ': ' || o.value, ', ')
    FROM json_each(v.option_values) AS o
  ), '') AS options,
  COALESCE((
    SELECT p.currency || ' ' || (p.amount_minor / 100) || '.' ||
           substr('0' || (p.amount_minor % 100), -2)
    FROM p_shop_price AS p
    WHERE p.variant_id = v.id AND p.source = 'base'
  ), '') AS price,
  v.stock,
  v.moq,
  v.stock_policy,
  CASE
    WHEN v.lead_time_min IS NULL AND v.lead_time_max IS NULL THEN ''
    WHEN v.lead_time_max IS NULL OR v.lead_time_max = v.lead_time_min
      THEN CAST(COALESCE(v.lead_time_min, v.lead_time_max) AS TEXT)
    WHEN v.lead_time_min IS NULL THEN CAST(v.lead_time_max AS TEXT)
    ELSE v.lead_time_min || '–' || v.lead_time_max
  END AS lead_time,
  COALESCE(CAST(v.weight_grams AS TEXT), '') AS weight_grams,
  v.status,
  v.sort_order,
  v.created_at,
  v.updated_at
FROM p_shop_variant AS v;

-- A variant's price in each currency, and where it came from: entered as
-- the base price, derived from it at a rate, or entered by hand
CREATE VIEW IF NOT EXISTS p_shop_variant_price_admin AS
SELECT
  p.variant_id || ':' || p.currency AS id,
  p.variant_id,
  p.currency,
  p.currency || ' ' || (p.amount_minor / 100) || '.' ||
    substr('0' || (p.amount_minor % 100), -2) AS amount,
  p.source,
  p.updated_at
FROM p_shop_price AS p;

-- A variant's stock ledger: each movement, signed, with the order it
-- belongs to by its number rather than its id
CREATE VIEW IF NOT EXISTS p_shop_variant_ledger_admin AS
SELECT
  a.id,
  a.variant_id,
  CASE WHEN a.delta > 0 THEN '+' || a.delta ELSE CAST(a.delta AS TEXT) END
    AS delta,
  a.reason,
  COALESCE(o.order_no, '') AS order_no,
  a.created_at
FROM p_shop_stock_adjustment AS a
LEFT JOIN p_shop_order AS o ON o.id = a.ref_id;
