# Nundar on Mallok: design

> Status: accepted; the owner's decisions are recorded in §11 (2026-10-01)
> Date: 2026-09-30
> Supersedes the stack and architecture of `2026-09-03-nundar-design.md` (§2, §3). Its commerce decisions (§4 to §7 there) carry over unchanged unless this document says otherwise.

## 1. The decision

Nundar is a **shop plugin and a commerce theme for Mallok**, plus a starter that puts them together. It is not a second application beside Mallok. A shop is a Mallok site with the shop plugin enabled and a commerce theme selected, in the same way Astro sites gain commerce through integrations and themes rather than through a second framework.

This is the owner's stated intent (2026-09-30) and matches Mallok's own product contract: "Nundar is a Mallok starter, theme and plugin set. A commerce site built *on* Mallok, not a second engine beside it" (`mallok: docs/PRODUCT_CONTRACT.md §2`).

The current Nundar repository is a standalone Next.js 16 application on OpenNext with no Mallok code or shared history. This document describes how to get from there to the plugin-and-theme shape, what Mallok has to gain first, and in what order.

Paths prefixed `mallok:` are relative to the Mallok repository at commit `0af520b` (0.1.0-rc.7).

## 2. What carries over and what does not

**Carries over unchanged**: the commerce decisions that are the reason Nundar exists, each already tested in the current code:

- Money is integer minor units, never floats (2026-09-03 §4.3).
- Prices are recomputed server-side at checkout. The cart stores quantities only (§6.1).
- Stock is decremented only after payment confirms, conditionally, and never goes negative. A failed decrement marks the order `oversold` (§6.3).
- The Stripe webhook is the only source of paid status, signature-verified and idempotent (§6.3).
- Order lines are snapshots (§4.3). Status changes only through the state machine (§6.4).
- MOQ is enforced on the product page, at add-to-cart and at checkout (§4.5.1).
- Pricing uses a USD base, derived EUR and GBP at the ECB rate plus a buffer, psychological rounding, a drift threshold, and manual overrides that are never overwritten (§4.4).
- Use cases can be promoted to landing pages with localised slugs (§1.1, §4.2.1).
- hreflang omits a missing language rather than substituting another's slug (§4.2.1).
- Language is decided by the URL only, never by IP (§5.4).

**Replaced by Mallok**:

- Next.js, OpenNext and the ISR Durable Objects
- React storefront themes and the React admin
- Drizzle
- KV carts, sessions and rate-limit counters
- The `send_email` binding
- Nundar's own authentication, media handling, Markdown renderer, sitemap and hreflang

What replaces each is set out in §3 and §8.

## 3. Division of responsibility

| Concern | Mallok core | Shop plugin (`shop`) | Commerce theme | Starter |
|---|---|---|---|---|
| Product text, SEO fields, images, per-language slugs, hreflang, sitemap | ✓ (content kinds, `translation_group`) | | Declares the `product` and `application` kinds | Sample products |
| Variants, SKUs, prices per currency, stock, MOQ, lead time | | ✓ (`p_shop_*` tables) | Renders them | Sample variants |
| Cart, checkout, order status pages | Renders them through the theme (§7 API-3) | ✓ (routes, data) | Layouts for them | |
| Stripe Checkout and webhook | | ✓ | | |
| Orders, stock adjustments, order email | Email delivery (Resend, `job` table) | ✓ | Email templates | |
| Exchange rates and repricing | The single cron | ✓ (`scheduled` hook) | | |
| Admin: content editing, translations, media, auth | ✓ | Panels and forms for its data (§7 API-6) | | |
| Edge cache and purge | ✓ (Cache API, tag purge) | Declares tags for its data (§7 API-2) | | |

## 4. Content model

### 4.1 Content (Mallok's content table)

**`product`**
- One row per language, joined by `translation_group`, which replaces Nundar's `products.id` plus `product_translations`.
- Per-language slugs are allowed: content is unique on `(kind, locale, slug)` (`mallok: src/db/migrations/0001_init.sql:47-49`).
- The commerce theme is a new theme (§11 decision 4) and declares its own `product` kind.
- It borrows the catalogue fields of Atelier's `product` kind where they fit: `grade`, `standard`, `form`, `specs`, `category`, `gallery`, `datasheet` (`mallok: src/themes/atelier/theme.json`).
- MOQ and lead time are not content fields: they live on variants (§4.2) and reach the page through the plugin.
- **Changed with the sample theme (§15).** The fields are now `facets`, `sizes`, `specs`, `collection`, `gallery` and `datasheet`. `facets` are the attributes a buyer filters the catalogue by, and the columns of the specification finder; `sizes` maps each SKU to what distinguishes it, so that a product is one page with its sizes on it and not a page per size. `material` and `standard` became ordinary rows of `specs`.

**`application`**
- A Nundar use case that has been promoted to its own landing page.
- Fields:
  - `product` (`reference` to `product`)
  - `spec_highlights` (`keyvalue`)
- Each language is its own row with its own slug, joined by `translation_group`, which replaces Nundar's `group_key`.
- Publishing an `application` is what gives it a page, which replaces `has_own_page`.
- The sample catalogue writes one per industry and serves the kind at `/industries` (§15). The kind and its fields are as above; only its address in `site.json` and the words the interface uses for it differ.

**Features, and use cases not promoted to a page**
- These are sections of the product's Markdown body (§11 decision 3).
- Features stay on the product page on purpose. They strengthen the product page itself for attribute queries, while per-product feature pages would multiply near-identical pages across products, which Google's spam policies treat as doorway abuse.

**`collection` (attribute collection page)**
- One page per attribute that buyers search for, such as "high-temperature ball valves", listing every product that has it, with its key parameters for comparison.
- A product names its collection in a `collection` field (`reference` to `collection`), and the collection page lists the products that name it through `content.backrefs.product`.
- This is how attribute queries are won: a browseable hierarchy across products rather than a page per product.
- **Corrected during phase 1A.** The first draft had the collection list its products in a `reference[]` field and said this needed no Mallok change. Mallok resolves `reference` only (`mallok: src/worker/render.ts:386,406`), so a `reference[]` reaches a template as bare slugs. With a single reference a product belongs to one collection; a product in several collections needs Mallok to resolve `reference[]` (§7).

### 4.2 Shop plugin tables

All shop tables are language-independent and keyed by the product's `translation_group`. Migrations use raw SQL, because Mallok uses no ORM (`mallok: docs/TECH_STACK.md §7`).

```sql
p_shop_variant(id, product_group, sku UNIQUE, option_values JSON, moq, lead_time_min, lead_time_max,
               stock INTEGER NOT NULL CHECK (stock >= 0),
               stock_policy,  -- track | made_to_order
               weight_grams, status, sort_order, created_at, updated_at)
p_shop_price(variant_id, currency, amount_minor, source,  -- base | auto | manual
             rate_used, updated_at, PRIMARY KEY (variant_id, currency))
p_shop_rate(base_currency, quote_currency, rate, reference_date, fetched_at, source,
            PRIMARY KEY (base_currency, quote_currency))
p_shop_cart(id, currency, locale, created_at, updated_at, expires_at)
p_shop_cart_line(cart_id, variant_id, quantity, PRIMARY KEY (cart_id, variant_id))
p_shop_state(key PRIMARY KEY, value, updated_at)  -- cron state: last rate attempt, repricing cursor
p_shop_order(id, order_no UNIQUE, status, currency, subtotal_minor, shipping_minor, tax_minor, total_minor,
             stripe_session_id, stripe_payment_intent_id UNIQUE, shipping_address JSON, email, locale,
             tracking_no, created_at, updated_at)
p_shop_order_line(id, order_id, variant_id, sku_snapshot, name_snapshot, unit_price_minor, quantity)
p_shop_stripe_event(event_id PRIMARY KEY, type, processed_at)
p_shop_stock_adjustment(id, variant_id, delta, reason, ref_id, created_at)
```

**The `CHECK (stock >= 0)` constraint is new.** It lets a single D1 batch carry the stock decrement:

- D1 batches are SQL transactions. "If a statement in the sequence fails … it aborts or rolls back the entire sequence" (Cloudflare D1 docs, `batch()`, checked 2026-09-30).
- A decrement that would go negative violates the constraint and rolls back the whole payment write.
- This replaces Nundar's manual compensation loop (`src/lib/orders/orders.ts`).
- The docs do not say whether a zero-row `UPDATE` counts as a failure. That is why the design relies on the constraint rather than on `WHERE stock >= qty`.
- **Proven in phase 1A.** `test/shop/schema.test.ts` shows, inside workerd, that a decrement which would go negative rolls back the whole batch, including a decrement made earlier in it, and that a conditional `UPDATE` matching no row does not.

**`stock_policy` was added in phase 1A.** The owner's decision to show availability as a state (§11 decision 6) needs the data to say which state applies: a `track` variant is limited by its stock, and a `made_to_order` variant is always orderable and shows its lead time instead.

**The order tables exist since 2026-10-05** (`migrations/0002_orders.sql`), created with the payment core (§14). They differ from the sketch above in seven places, each for a reason:

- **A fifth table, `p_shop_outbox`.** What still has to happen because an order changed — the buyer's email, the purge of a product's pages, a person told about a payment to refund — is a row written in the same batch as the change. Sending the email after the batch would lose it whenever the Worker stopped in between, with nothing to say it was owed. Rows are handed out by the table's own sequence, the order they were committed in, so that "shipped" is carried out before "delivered"; a timestamp is whatever the change was made with and cannot say that.
- **`p_shop_stripe_event` also holds the order, the payment intent and the outcome** (`paid`, `oversold`, `refused`), and is unique on the event's type with the payment intent. Stripe can send two events about one object; one payment is acted on once.
- **Money columns check their own storage type** (`typeof(x) = 'integer'`). SQLite keeps 99.5 in an `INTEGER` column as a real number rather than refuse it.
- `p_shop_order.total_minor` carries `CHECK (total_minor = subtotal_minor + shipping_minor + tax_minor)`. An order cannot hold a total that is not the sum of its parts.
- `p_shop_order.status` has no `CHECK`. The state machine in `lib/order-state.ts` decides which statuses exist; a `CHECK` could only be changed later by rebuilding the table, and migrations here are additive.
- `p_shop_order_line.id` is `<order id>:<variant id>`, and the pair is also `UNIQUE`. The payment write reads a line's quantity by that pair and relies on finding exactly one.
- `p_shop_stock_adjustment.id` is `<reason>:<order id>:<variant id>` for a movement an order causes. The same movement cannot be written twice: a second attempt fails and takes its batch with it.

Timestamps are ISO text, as everywhere in the plugin.

## 5. Request flows

### 5.1 Product and application pages (cached)

**Rendering**
- Mallok renders the content through the theme as it does today.
- The shop plugin supplies the variants, display-ready prices in every supported currency, and the availability through a render-data hook (§7 API-1).
- The theme renders them, and the plugin's data also produces the `Offer` JSON-LD. Mallok's core Product JSON-LD has no Offer today (`mallok: src/core/view.ts:300-308`).
- Mallok's rule is never to emit a price or stock level the page does not show (`mallok: docs/SEO_PERFORMANCE.md:94-95`), so the Offer uses exactly the rendered values.

**Budget**
- The plugin adds one D1 query per page.
- Mallok allows at most 4 D1 round trips on a cold render and measures 2 today (`mallok: CLAUDE.md`, `AC-INV-05`), so this fits.
- List pages fetch "price from" for their fixed 20 items in one `IN (…)` query.

**Currency** (§11 decision 2)
- The server renders the locale's default currency: USD for `en`, EUR for `de`, `fr` and `es`. Crawlers and the `Offer` JSON-LD see that currency.
- The page also carries the prices in every supported currency, from the render-data hook, as data attributes.
- A currency switch button swaps the displayed prices with a small script the commerce theme declares in `clientScripts` (`mallok: docs/THEME_FORMAT.md §9`). The choice is kept in `localStorage`, not a cookie.
- Why not server-side switching:
  - Mallok's cache key ignores query strings (`mallok: src/worker/cache.ts:17-22`), so a currency parameter would not vary the cache.
  - Any cookie bypasses the shared cache (`mallok: src/runtime/cloudflare/index.ts:82-100`), so a currency cookie would disable caching for that visitor.
- Without JavaScript the button is absent and the default currency shows. The chosen currency travels with add-to-cart as a form field and can be changed again on the cart page.

**Freshness**
- Pages carry a plugin tag per product (§7 API-2).
- They show availability as a state, "in stock" or "made to order, 15–20 business days", rather than an exact count.
- A paid order purges a product's pages only when its state changes, not on every decrement. This keeps purges inside the Free plan's tag-purge limit of 5 requests per minute with a bucket of 25 and 100 tags per request (Cloudflare purge docs, checked 2026-09-30).
- This replaces Nundar's client-side stock patch (`src/components/LiveStock.tsx`).

### 5.2 Add to cart, with no client JavaScript

**The form**
- The product page holds a plain HTML form per variant.
- It POSTs to `/_mallok/p/shop/cart` with `variant` and `quantity`. The quantity is `<input type="number" min="{moq}" step="{moq}">`, so the browser enforces MOQ, and the server enforces it again.
- The server answers 303 to the cart page.
- Mallok's visitor pages carry no client JavaScript by default (`mallok: docs/PRODUCT_CONTRACT.md §5`), and this flow needs no exception to that rule.

**The cart cookie**
- It is scoped to `Path=/_mallok/p/shop`, so it never reaches public pages and never disables their caching.
- The cart, checkout and order pages therefore live under that path, rendered through the theme (§7 API-3).
- `/_mallok/` is already disallowed in `robots.txt` (`mallok: src/core/seo.ts:151`), which is right for these pages.

**The cart table**
- The cart lives in D1, not KV.
- On the Free plan, KV allows 1,000 writes a day and D1 100,000 rows written a day (Cloudflare docs, checked 2026-09-30).
- The current Nundar writes KV on every product view through its inventory rate limiter, so the Free KV allowance runs out at roughly 1,000 product views a day.

### 5.3 Checkout

As built, with the owner's decisions, in §20. The plan was:

1. The checkout page (theme layout, plugin route) collects the address. The POST is validated with the same schema as today.
2. The server reprices the cart. This is `priceCart`, ported. It rechecks availability, MOQ and stock, but reserves nothing (2026-09-03 §6.3).
3. One D1 batch writes the order and its line snapshots, with status `pending`.
4. The server creates a Stripe Checkout session over `fetch` with the secret key held in Mallok's encrypted plugin secrets (`mallok: src/worker/secrets.ts`), and answers 303 to Stripe.

### 5.4 Stripe webhook

The route is `POST /_mallok/p/shop/stripe/webhook`. It needs the raw request body (§7 API-5). The decision it makes is built and tested already (`lib/stripe-webhook.ts`, §14); the route that calls it waits for API-5.

1. **Verify** the signature over the raw body, with a five-minute tolerance on its timestamp (`lib/stripe-signature.ts`). A failure answers 400 and does nothing.
2. **Sort.** Any event type other than `payment_intent.succeeded` answers 200 and does nothing. So does a payment that carries no order id: the same Stripe account may take payments that did not come through this shop. A payment event that carries no payment answers 400: waving it through would swallow a real payment in silence.
3. **Read**, in one batch: is this payment on record — the same event, or another event of the same type about the same payment intent; what status is the order in; is the stock its tracked lines need there.
4. **Act**, in one batch, every statement of which is conditional on the order still being in the status that was read:
   - *The order may be paid and the stock is there.* Record the event; decrement the stock of the order's stock-tracked lines; write their stock adjustments; put `order.paid` in the outbox; move the order `pending → paid`. A made-to-order line has no stock to take and is left out of the decrement.
   - *The order may be paid and the stock is not there.* Record the event; put `order.oversold` in the outbox; mark the order `oversold`, keeping the payment intent on it. Every statement is also conditional on the stock still being short.
   - *The order may not be paid* — it was cancelled, or another payment has settled it. Record the event as `refused` and put `payment.refused`, naming the payment intent, in the outbox. The order and the stock are not touched.
5. **If the batch failed, or found the order moved**, read again and act on what is true, rather than on the text of an error. That is how a decrement that trips the stock constraint becomes `oversold`, and how losing a race becomes "already on record". A write that threw is tried once more if the next reading still calls for it — stock can go and come back in between — and the same write throwing twice running is a real failure. Four passes at most.
6. **Answer by one question: could delivering this again change the result?** A database failure answers 5xx, and Stripe redelivers (2026-09-03 §8). Nothing else does. A payment naming an order this database does not have answers 200: another shop on the same Stripe account sees every payment of the account, and three days of retries would not make the order appear.
7. **What follows a payment is owed from the outbox**, not from this request's result: the confirmation email in `orders.locale` through `ctx.sendEmail`, and the purge of the product tags whose availability state changed. A route drains the order's outbox after any outcome that names an order.

### 5.5 Exchange rates

- Mallok runs one cron every minute, and plugins share one invocation's 10 ms CPU budget (`mallok: docs/PLUGIN_API.md §5.5`).
- The plugin's `scheduled` hook gates itself to once a day using `p_shop_rate.fetched_at`.
- It fetches the ECB feed, then reprices `auto` rows past the threshold in chunks, with a cursor across ticks rather than all at once.
- It purges the affected product tags in batches of up to 100 tags per request.
- `manual` rows are never touched.

### 5.6 Admin

- Product text, SEO, images and translations are edited in Mallok's editor.
- Variants, prices and stock are edited in shop-plugin forms. Order handling uses plugin panels whose actions take parameters, such as a tracking number.

Both need §7 API-6: today a plugin panel is a read-only table whose actions receive row ids only (`mallok: src/worker/admin-plugins.ts:297-402`).

## 6. Free-plan budget (verified against Cloudflare docs, 2026-09-30)

| Limit | Free plan | What the design does about it |
|---|---|---|
| Workers CPU | 10 ms per request; sustained overruns end in error 1102 | Product render adds one query. Checkout, webhook and repricing are measured on a real account before each phase ships (§9) |
| D1 | 5 M rows read and 100 k rows written per day, and queries fail until 00:00 UTC once exceeded; 50 queries per invocation | Carts and orders in D1 are well inside this. No per-view writes |
| KV | 1,000 writes per day | Not used |
| Tag purge | 5 requests/min, bucket 25, 100 tags per request | Purge on availability-state change only, batched |
| Cron | One per Worker (Mallok's rule) | Self-gated daily job inside the minute tick |

## 7. What Mallok has to gain first

Mallok's roadmap says a storefront needs "exactly the six plugin capabilities 0.1 built for the inquiry plugin. The core needs no new concept" (`mallok: docs/PRODUCT_VISION.md §9`). **The code does not bear that out.** The flows above need the following. Each is additive to the plugin contract, and each must keep Mallok's constraints:

- 10 ms CPU;
- at most 4 D1 round trips on a cold render;
- deterministic rendering for a given database state;
- no KV, Queues or Durable Objects;
- no vendor SDKs;
- one cron.

| Id | Change | Why today's contract is not enough | Needed by |
|---|---|---|---|
| API-1 | A render-data hook with read-only DB access, whose result reaches the theme as `plugins.<id>` in `PageView` and counts toward the round-trip budget | `afterRender` has no DB (`mallok: src/plugins/types.ts`, `PluginRenderContext`). `PageView` has no plugin slot (`mallok: src/core/page.ts:160-170`) | 5.1 |
| API-2 | Plugin-declared cache tags on pages (`p:shop:<group>`) | The page tag set is fixed (`mallok: src/worker/cache.ts:61-76`) | 5.1, 5.4, 5.5 |
| API-3 | Plugin pages rendered through the theme, with layouts the theme provides (`shop/cart`, `shop/checkout`, `shop/order`), locale-aware | Plugin routes return raw responses. `ctx.locale` is always the site default (`mallok: src/worker/plugin-runtime.ts:514`) | 5.2, 5.3 |
| API-4 | Multi-segment plugin route paths, non-string JSON values kept | Paths are one segment. Non-string JSON is dropped (`mallok: src/core/plugin.ts:25-35`, `src/worker/plugin-runtime.ts:452-457`) | 5.2–5.4 |
| API-5 | An opt-in raw-body route (no pre-parsing) | The body is parsed before the handler runs (`mallok: src/worker/plugin-runtime.ts:368-394`). Stripe's signature cannot be checked | 5.4 |
| API-6 | Editable plugin records: create and edit forms, repeatable rows, actions with parameters, detail views, and a scope check on panel reads | Panels are read-only. Actions get ids only. "A plugin ships no frontend code" (`mallok: docs/PLUGIN_API.md:366`) | 5.6 |
| API-7 | Call `onContentSave`, and add a content-delete hook | `runOnContentSave` exists but has no call site (`mallok: src/worker/plugin-runtime.ts:123`) | Keeping variants in step with products |
| API-8 | Per-plugin error isolation in `scheduled`, and a plugin job/enqueue API over the `job` table. An enqueue the plugin can put in its own `batch` would let the job commit with the change that causes it; without that, the shop keeps the outbox of §4.2 (found 2026-10-05) | One `try/catch` wraps all plugins (`mallok: src/worker/scheduled.ts:56-71`). There is no enqueue (`mallok: docs/PLUGIN_API.md §7.4`) | 5.5, email retries |
| API-9 | **Shipped in 0.1.0-rc.9.** Export the helpers official plugins already use (`escapeHtml`, the restricted Liquid text/email renderer) from `mallok/worker` | The inquiry plugin imports them from internals | Order email |
| API-10 | Third-party starter registration in `createMallok` | Starters are a compiled-in list (`mallok: src/starters/index.ts`) | Starter |
| API-11 | ~~An "always prefix" locale mode~~ — **not needed**: the unprefixed default language is accepted (§11 decision 1) | | |
| API-12 | ~~A translation-completeness view and admin roles~~ — **deferred**: one administrator is accepted for now (§11 decision 7) | | |
| — | A way for `renderData` to add to the page's structured data: the plugin's `offers` merged into the core's own Product node in `page.head` | The core builds the Product JSON-LD itself and emits it inside `page.head` (`mallok: src/core/view.ts`, `contentJsonLd`, `buildHeadTags`). A theme cannot emit a JSON-LD block of its own: the script check rejects any `<script` in a theme's templates, data blocks included (`mallok: src/core/theme-package.ts`, `SCRIPT_TAG`). So API-1 alone puts the price on the page but leaves it out of the structured data. Found 2026-10-05 | 5.1 |
| — | Close the theme script-validation gap: once a theme declares any `clientScripts`, `assertNoUndeclaredScripts` stops scanning its templates, so undeclared `<script>` and `on*=` pass (`mallok: src/core/theme-package.ts:262-264`) | The commerce theme declares the currency-switch script and would otherwise bypass every script check | 5.1 |
| — | Resolve `reference[]` fields in `content.refs` and `content.backrefs` | Only `reference` is resolved (`mallok: src/worker/render.ts:386,406`); a `reference[]` reaches a template as bare slugs | A product in more than one collection (§4.1) |
| — | **Shipped in 0.1.0-rc.9.** Supply `recent.<kind>` on the home page for every kind, as `THEME_FORMAT.md §7.4` documents | The Worker's home page loads articles only (`mallok: src/worker/pages/home.page.ts`); the static build supplies every kind, so the two paths disagree | Products and application notes on the home page |
| — | **Shipped in 0.1.0-rc.9.** Publish every language of one bundle into one translation group | The CLI posts each language without a group when the bundle has no `mallok.json`, and the server assigns a new group each time (`mallok: src/cli/publish.ts`) — against `CONTENT_FORMAT.md §2` rule 1 | Hand-written multilingual content. The `mallok.json` files added as a workaround were removed again after the upgrade |
| — | **Shipped in 0.1.0-rc.9.** Site template gaps: no type declarations for text-module imports; no `MALLOK_SETUP_KEY` in `.dev.vars.example`; `mallok publish . --with-settings` scans `node_modules` and resolves kinds before applying the settings | Found while building this site from the template | Developer experience |

Client JavaScript: add-to-cart, cart and checkout need none (§5.2). The only script is the currency switch (§5.1), which the theme declares through the existing `clientScripts` mechanism. A third-party theme may declare scripts as long as the admin shows them (`mallok: docs/THEME_FORMAT.md §9`), so Mallok's contract needs no new exception, only the validation fix in the last row.

The owner carries out this Mallok work in the Mallok project from a separate task list (M0 to M11), which maps one-to-one onto the rows above.

These changes raise the plugin contract version (`pluginApi`), and Mallok's own docs need two corrections:
- The "no new concept" line in `PRODUCT_VISION.md §9`.
- The "not a Mallok starter" wording about Nundar in `RELEASE_GATE.md §15.1` and `ARCHITECTURE.md §15`, which contradicts the product contract.

## 8. What happens to the current code

| Current module | Fate |
|---|---|
| `src/lib/money.ts`, `src/lib/orders/state.ts`, `src/lib/stripe/webhook.ts`, `src/lib/stripe/client.ts` | Port unchanged; they are pure and already use `fetch`, not an SDK. **Done** (phase 1A and §14); what review changed on the way is listed in §14 |
| `src/lib/pricing*`, `src/lib/cart/pricing.ts`, `src/lib/orders/orders.ts`, `src/lib/orders/admin.ts` | Port the logic; rewrite data access from Drizzle to raw SQL; move payment writes to one batch (§5.4). **Done** (phase 1A and §14) |
| `src/lib/cart/cart.ts`, `cookie.ts` | Rewrite for D1 and the path-scoped cookie. **Done** (phase 1A) |
| `src/lib/email/templates.ts` | Rewrite as plugin email content. **Done** (§14), as code with Mallok's `escapeHtml`, which is how Mallok's own inquiry plugin builds its emails. Operator-editable Liquid overrides come with the settings that would hold them |
| `src/lib/seo/jsonld.ts` | The Offer part moves into the render-data hook; Product and BreadcrumbList come from Mallok |
| `src/lib/storefront/i18n.ts` | Becomes the commerce theme's `locales/*.json` |
| `src/lib/seo*`, sitemap, robots, locales config, `src/lib/markdown.ts`, `src/lib/media/*`, `src/lib/auth/*`, `src/lib/admin/*`, `src/lib/settings/*` | Dropped: Mallok core provides them. The security contact becomes a Mallok core proposal |
| `src/themes/*` (React) | Rewritten as a new Liquid commerce theme (§11 decision 4) |
| `src/app/*`, `src/components/*`, `src/worker.ts`, `open-next.config.ts`, the Durable Objects, KV | Dropped |
| Tests for the ported logic | Ported first. They are the safety net for the invariants in §2 |

The Next.js application stays in maintenance mode, with security and correctness fixes only, until phase 2 reaches parity.

## 9. Phases

The phases follow Mallok's own roadmap (`mallok: docs/PRODUCT_VISION.md §9`: 0.2 inquiry cart, 0.3 payment, 1.0 storefront). Nundar was started on the published `mallok@0.1.0-rc.7`, moved to `0.1.0-rc.9` (§12), moved to `0.1.0-rc.11` — the release that carries the extension points of §7 (§16) — and is on `0.1.0-rc.12` now (§23).

**Phase 0: decisions, no code**
- §11 is answered (2026-10-01).
- Reconcile the organisation's planning documents that still describe a separate page-runtime package and a standalone Nundar stack.
- The Mallok wording corrections in §7 are part of the Mallok task list.

**Phase 1: catalogue with variants, and an RFQ cart (Mallok 0.2)**
- Mallok: API-1, 2, 3, 4, 6 (forms and repeatable rows), 7 and 9.
- Shop plugin:
  - variants, USD base plus derived prices, MOQ and lead time;
  - the cart;
  - submitting the cart as one inquiry, which is Mallok 0.2's "inquiry cart".
- The commerce theme.
- *Exit criteria*:
  - add-to-cart works with JavaScript disabled;
  - MOQ is enforced server-side, with a test that bypasses the form;
  - Offer JSON-LD equals the rendered price;
  - a price change purges exactly the affected pages;
  - cold product render p50/p95 CPU and D1 round trips are measured on a real Free account.

**Phase 2: payment (Mallok 0.3)**
- *Built ahead, 2026-10-05 (§14):* everything below that needs no Mallok extension point — the order tables, placing an order, the payment batch, refunds, the webhook's decision, the Stripe calls and the order emails. Not built: every route, page and admin screen.
- *Built 2026-10-31 (§20), locally:* shipping zones, the checkout and order pages, the webhook route, the follow-ups, the order panels and their actions, on the owner's nineteen decisions. Of the exit criteria below, the first two hold; the test-mode purchase was run on 2026-11-03 against a local site (§22), and the quotas wait for a deployment (the owner waived measuring CPU now).
- Mallok: API-5, 6 (actions with parameters) and 8.
- Shop plugin:
  - Stripe Checkout and the webhook;
  - orders and stock;
  - order email;
  - ECB repricing across EUR and GBP.
- *Exit criteria*:
  - the webhook tests for signature, replay, race and oversold are ported and pass red/green;
  - the `CHECK`-in-batch rollback is proven in workerd;
  - a Stripe test-mode purchase runs end to end on a real account;
  - Free-plan quotas are checked against a day of synthetic traffic.

**Phase 3: full storefront (Mallok 1.0)**
- *Built 2026-10-31 (§21), locally:* the customer and sales panels, a buyer's way back to their orders, the starter, and the second theme. The Next.js code was already retired to its tag; no migration was built, because no real data or deployment of it is known. Parity with the old README holds for every commerce item; what is left is Mallok's (§21).
- Mallok: API-10.
- Nundar:
  - customer view and sales dashboard as panels;
  - a second theme;
  - the starter;
  - a migration from the Next.js schema if any real shop data exists, with 301 redirects from the old `/en/*` URLs to the unprefixed ones (§11 decision 1);
  - retiring the Next.js code.
- *Exit criteria*: parity with the feature list in the current README, item by item.

## 10. Risks

- **Mallok's maturity.**
  - 0.1.0-rc.6 is on npm and rc.7 is packed locally.
  - Real-platform gates are `NOT_RUN` or `STALE` (`mallok: docs/RELEASE_STATUS.md`).
  - It has one maintainer.
  - Commerce inherits all of this.
- **Contract growth.** API-1 to API-10 widen a public plugin contract before it has third-party users. Each needs its own tests and a version bump.
- **CPU.**
  - Mallok already measures 60–726 ms for rendering on save and p95 35 ms on cache misses, against a 10 ms Free budget (`mallok: docs/ARCHITECTURE.md §18`, `docs/RELEASE_STATUS.md`).
  - Commerce adds a query to every product page.
  - Measure before claiming Free-plan fitness.
- **Purge limits.** Frequent availability changes on many products at once can hit the 5 requests per minute cap. The mitigation is state-only purging and batching; the fallback is purging the kind tag.
- **Rebuild cost.** Everything outside the ported logic is rewritten, and features can regress in the transition. The phase exit criteria exist to catch that.

## 11. The owner's decisions (2026-10-01)

1. **URLs.**
   - Decision: accept Mallok's unprefixed default language, and make English the default.
   - English lives at `/products/x`; other languages carry a prefix (`/de/products/x`); `x-default` points at the English page.
   - Any existing deployment of the Next.js version serves `/en/…`, so moving it needs 301 redirects from `/en/*` to `/*` (phase 3).
2. **Currency.**
   - Decision: English pages default to USD; German, French and Spanish pages default to EUR.
   - Every page has a currency switch button (§5.1).
3. **Features and non-promoted use cases.**
   - Decision: features and non-promoted use cases are sections in the product body, and only use cases are promoted to their own pages (`application`).
   - Attribute queries are served by `collection` pages when needed (§4.1).
4. **Theme.**
   - Decision: a new commerce theme, not an extension of Atelier.
5. **Distribution.**
   - Decision: source copied into a site's `src/plugins/shop/` and `src/theme/`, which is Mallok's layout today.
   - This is the Astro pattern of starting from a template repository with local integrations. Astro's standard for integrations is an npm package, but local integrations are supported.
   - The trade-off: upgrading the plugin or theme means copying new source, not bumping a version.
   - The Nundar repository therefore becomes a Mallok site that carries the shop plugin, the commerce theme and sample content.
6. **Stock display.**
   - Decision: availability states only (§5.1).
7. **Roles.**
   - Decision: one administrator for now; roles and sub-administrators are deferred.
8. **Timing.**
   - Decision: Mallok is published (`0.1.0-rc.7` on npm, `latest`).
   - The owner implements the Mallok extension points in the Mallok project from a separate task list; Nundar work starts now against that plan.

Decided later:

9. **The most a cart line may hold (2026-10-09).**
   - Decision: 500 of one variant. It was 10,000, carried over from the previous implementation as a guard against scripted abuse (§17, left open, item 7).
   - It is a rule of the shop now, so it is judged where the minimum order is — `quantityIssue`, which add-to-cart and cart pricing share — and a quantity field carries it as `max`. A line above it that is already in a cart cannot be ordered and says so.
   - A minimum order above 500 is refused in the admin, and a variant that has one from a seed or by hand is offered no form.
   - The sample's largest minimum order is 200.
10. **The inquiry cart (2026-10-09).**
   - Decision: the shop plugin builds it — a table of its own, a form on the cart page, an email to the seller (§17, left open, item 1; built in §18).
   - Mallok's inquiry plugin stays what it is: the form on a content page. The two are separate stores, read in separate panels of the admin.
11. **The rounding of a derived price (2026-10-09).**
   - Decision: the rule stays as it is — a converted price is rounded up to the next `.99`, or to the next whole unit where a shop sets that (2026-09-03 §4.4.4; §17, left open, item 3).
   - A catalogue of parts priced at a dollar or two is served by prices entered by hand, which are never recomputed, as the sample's are.
12. **What a quantity must be (2026-10-09).**
   - Decision: at least the minimum order, and no more than a line may hold. Not a multiple of the minimum: with a minimum of ten, seventeen can be ordered (§17, left open, item 8).
   - This replaces the stepping of 2026-09-03 §4.5.1, where the quantity field moved in steps of the minimum. The server never required a multiple; the field's `step` did, so a browser refused what the server would have taken — and, with a ceiling of 500, let a part with a minimum of 200 be ordered as 200 or 400 and nothing else. The field steps by one now.

## 12. What phase 1A changed or found

Recorded here rather than edited away, so a later reader can see what the design said, what the build found, and why they differ.

**Phase 1 is split in two.** Phase 1A is everything that can be built on `mallok@0.1.0-rc.7`: the site skeleton, the plugin's data layer and logic, the add-to-cart route, the theme, the sample content, the tests and the documentation. Phase 1B is what needs Mallok's extension points: prices on pages, the cart page, editing variants in the admin, the inquiry cart. Nothing in 1A works around a missing extension point.

**npm, not pnpm.** Mallok's CLI installs and upgrades with npm only and refuses a project carrying another lockfile (`mallok: docs/CLI.md §3.1`).

**The currency switch moved to phase 1B.** Its script swaps prices that are already in the page, and no prices are in the page until the render-data hook exists. Written now, it would have nothing to act on and could not be tested.

**System fonts.** The theme fetches nothing to draw text. The previous storefront's typeface would mean bundling font files, which is a separate decision. *That decision was taken on 2026-10-05: the fonts are bundled (§15).*

**Repricing was restructured, not just ported.** The previous loop read and wrote every price in its own query. On a real catalogue that passes D1's limit of 50 queries per invocation on the Free plan, and it does not fit a cron tick whose CPU budget every plugin shares. It now reads one batch and writes one statement per chunk, and resumes from a cursor across ticks. A test counts the round trips.

**Three Mallok behaviours differ from its documentation**, each listed in §7: `reference[]` is not resolved, the home page receives articles only, and the CLI splits a bundle's languages across translation groups.

**After the upgrade to `mallok@0.1.0-rc.9`** (2026-10-05). Mallok fixed the home page, the translation groups and the site template, and exported the plugin helpers. Each workaround here was removed and the fix proven in this repository rather than assumed:

- The local text-module declarations are gone, and the type check passes on the package's own.
- `scripts/apply-settings.mjs` is gone. The end-to-end smoke run applies `site.json` and publishes with `mallok publish . --with-settings`, from the repository root.
- The identity files added to the application, collection and contact bundles are gone. The smoke run still asserts that the application note's four languages share one translation group.
- The home page tests assert that products, application notes and collections appear, in each language's own home page.

Still open in Mallok, and so still shaping this code: the render-data hook, plugin pages through the theme, editable admin panels, the content save and delete hooks, raw-body routes, and `reference[]`.

## 13. How this design was checked

- **Mallok claims** were read from source and docs at `0af520b`. Four limits were confirmed in code:
  - body pre-parsing;
  - no DB in `afterRender`;
  - the uncalled `onContentSave`;
  - the no-frontend-code rule.
- **Cloudflare quotas and D1 batch semantics** were read from Cloudflare's documentation on 2026-09-30:
  - Workers limits;
  - D1 `batch()`, limits and pricing;
  - KV limits;
  - cache purge availability.
- **Claims about the previous implementation** were read from the Next.js code, now at the tag `nextjs-final`.
- **D1 batch behaviour** was tested in workerd during phase 1A: a `CHECK` failure rolls the batch back, and a conditional `UPDATE` matching no row does not fail it.
- **Not verified:**
  - Mallok's CPU figures, which are its own single measurements;
  - the behaviour of any Mallok change proposed in §7, none of which exists yet.


## 14. What the payment core changed or found (2026-10-05)

Phase 1B waits for Mallok. In the meantime the part of phase 2 that needs nothing from Mallok was built: `migrations/0002_orders.sql` and, in `lib/`, `orders.ts`, `order-fulfilment.ts`, `outbox.ts`, `order-guard.ts`, `availability.ts`, `stripe-signature.ts`, `stripe-client.ts`, `stripe-webhook.ts` and `order-email.ts`. **Nothing in the deployed Worker calls any of it yet**: there is no checkout route, no webhook route and no admin screen. It is logic and tests, waiting for its routes.

**What review changed while porting.** The previous code was the starting point, not the result.

- *The payment is one batch.* The previous `markOrderPaid` decremented line by line, put stock back by hand when a later line failed, and wrote the order and the event in separate statements. A crash between two of them left stock taken for an order that was not paid. Now the writes commit together or not at all, and the cost is two round trips whatever the number of lines.
- *Oversold is decided from the data, not from the error.* When the batch fails, the code does not read a reason out of the error message; it reads the payment, the order and the stock again and acts on what is true. The message's wording is not a contract.
- *Every write is conditional on the order's status.* Two deliveries racing each other both read "pending"; the second one's batch then finds the order already paid and writes nothing. The previous code had no such guard, and two near-simultaneous deliveries could both decrement. Tests deliver in parallel and prove one decrement.
- *One payment is one payment, whatever the event id.* Stripe documents that two events can be sent for one object, to be told apart by the object's id and the event's type. A second event for a payment already on record is answered and not acted on; the previous code refused it as an illegal transition and answered 5xx, for three days.
- *Made-to-order lines take no stock.* `stock_policy` did not exist before. Without the distinction, a made-to-order variant's zero stock would fail the constraint and every such order would be marked oversold.
- *Order numbers are longer.* Six hexadecimal characters are 24 bits: at a thousand orders a day, two would collide about once a month, and a collision is a failed checkout. Eight characters of Crockford's base 32 are 40 bits, and the alphabet has no I, L, O or U.
- *The signature header is parsed strictly.* The timestamp is digits and nothing else; `123=x`, `1e9` and `0x10` were all read as numbers. Reading only `v1` signatures, as Stripe's documentation asks, is unchanged, and a test now holds it.
- *A lead time is stated only when every line has one*, and is the slowest of them. The previous template could print one, but nothing supplied it.
- *A Stripe answer that is not JSON* — an outage page from a proxy — is reported as a failure with its status, instead of surfacing as a parse error.
- *`createPaymentIntent` was not ported.* The shop uses Stripe's hosted Checkout (2026-09-03 §13), and nothing called it.

**What an independent review then found.** The code was given to a second reviewer with the properties it must hold and no account of how it holds them. The transaction logic stood. Five defects did not, and each was fixed with a test that fails without the fix:

1. *The webhook answered 5xx for things no retry could fix.* A payment naming an order this database does not have — the ordinary case for a second shop, a staging copy or a local listener on the same Stripe account — and a payment for a cancelled order both failed for three days, and the second left no trace in the database of money that had been taken. Now the first answers 200, and the second is recorded as `refused` with an outbox row naming the payment to refund.
2. *What follows a payment could be lost for good.* The confirmation email was to be sent after the payment's batch, on the strength of its return value. A Worker stopped between the two, or a batch whose answer never came back, left an order paid and its email never sent — and every later delivery of the event saw "already processed". The outbox (§4.2) closes this: the duty is written with the payment.
3. *An order with a total of zero could never be paid.* Stripe creates no payment intent for a free Checkout session, so the event the shop waits for never arrives. `createCheckoutSession` now refuses a total that is not a positive whole amount; an order that costs nothing has to be confirmed without Stripe, which is left to the checkout route (below).
4. *Oversold was written on a stale reading.* Stock returned by another order's refund between the reading and the write still left the order marked oversold. The write is now conditional on the stock still being short, and the next reading pays the order.
5. *A fractional unit price could be stored.* 99.5 × 10 is a whole number, and only the product was checked. Each line is now checked on its own, and the money columns check their storage type. The same check went into the first migration — price, stock, minimum order and cart quantity — by editing it in place: nothing had been deployed from it, and a `CHECK` cannot be added to an existing table afterwards.

A second pass over the reworked code found nothing against those properties, and three smaller things. *A payment whose write lost the stock for a moment was given up on*: stock taken just before the batch and returned just after left the next reading calling for the same write, which the code refused to repeat; it is now tried once more. *The outbox handed rows out by timestamp*, and a timestamp is supplied by whoever makes the change: three changes carrying the same one came back as delivered, paid, shipped. Rows now carry a sequence. *A payment on record under one order and reported again naming another* is answered as a duplicate, and the answer names the order in the event rather than the one the payment was recorded under; the checkout cannot produce this, since one order has one payment intent, and it is left as it is.

The first review also pointed out that Stripe's failure message is free text, that nothing rules out its repeating a value that was sent, and that one value sent is the buyer's email address. Whether it does could not be confirmed from Stripe's documentation, so errors are now built from Stripe's identifiers (type, code, parameter name) and the status, never from its free text.

**What was checked against current documentation** (2026-10-05): Stripe's manual signature verification, its retry schedule, its guidance on duplicate events, the Checkout Session and Refund parameters used here, how idempotency keys behave, no-cost orders, and the shape of its error object; Cloudflare D1's limits. D1's documentation gives 50 queries per invocation on the Free plan and does not say how the statements inside a `batch()` are counted, so nothing here assumes a batch is free: confirming a payment is ten statements in two round trips however many lines the order has, and placing an order is two statements in one.

**How it was verified.** 150 new tests inside workerd, against the site's own Worker and Mallok's migrator. Then 100 guards were broken one at a time — the signature check, the tolerance, each status condition, the made-to-order filter, each outbox row, each escape in the emails, each constraint in the migration — and every one turned a test red, including those that can only be seen when two calls run at the same moment. Two further type checks, on an order's subtotal and its shipping, cannot be told apart by any test — the total has to equal their sum, so either one catches what the other would — and are tested as a pair.

**Left open, for when the routes are built.** None of these is decided here.

1. *Nothing reads the outbox yet.* The rows are written; carrying them out — sending the email, purging, telling a person about a refund that is due — belongs with the routes and the cron step that will drain it, and with the choice of who is told. A row does not say which products' availability changed, so a consumer working from the row alone purges every product on the order.
2. *A payment for a cancelled order* is recorded for a refund. Better that it could not happen: cancelling an order should expire its Checkout session.
3. *Orders that are never paid stay `pending`.* Stripe sends `checkout.session.expired`; acting on it would cancel them.
4. *Orders that cost nothing.* The checkout route must confirm them without Stripe. There is no function for that yet.
5. *Stripe's Adaptive Pricing* shows a buyer their local currency at Stripe's own rate. The shop prices each currency itself (§5.5), so the two overlap; whether to switch it off per session is a decision.
6. *The amount is not cross-checked.* The event's amount and currency are not compared with the order's. With Adaptive Pricing they can legitimately differ, which is why this waits for item 5.
7. *The cart is not emptied after payment.* An order does not record which cart it came from.
8. *Refunds.* The action must refund at Stripe first and record it second. Stripe keeps an idempotency key, with the answer it gave — a 5xx included — for at least 24 hours; after that a retry is refused as already refunded, which the action has to treat as done. The same holds for opening a Checkout session, whose key is the order: an order whose first attempt Stripe failed cannot open a session for a day, and the buyer has to place a new one. And a refund returns the stock the payment took even when the order has shipped: right if the goods come back, wrong if they do not.
9. *`oversold → cancelled`* is a legal move, and it leaves a payment that was taken with no order to refund it from.
10. *The Stripe API version is not pinned.* The two calls run on whatever version the account defaults to.
11. *Email settings.* In `mallok@0.1.0-rc.9`, `ctx.sendEmail` uses the calling plugin's own Resend key and sender address. Mallok is adding site-level email settings, which are not in a release yet; with them the shop plugin declares neither, and until then it would need its own.
12. *The order-number prefix* is `ND-`. A shop may want its own.
13. *A payment naming an order this database does not have leaves no record*, only the outcome a route will log. That is right for a second shop on the same Stripe account, and wrong for a database restored from an old backup: real payments would be answered 200 and forgotten. Recording them all would fill the table with another shop's payments; whether to is undecided.
14. *A variant deleted outright* is skipped by the payment write: the order is paid, and nothing is decremented or written to the ledger for that line. Nothing deletes variants today — they are archived — and whatever first does has to deal with this.

## 15. What the sample theme changed or found (2026-10-06)

Phase 1A's theme proved the contracts with one product, one application note and one collection. The owner then supplied a complete design for a titanium fastener supplier, as a React single-page application, to become the theme and the sample catalogue. This section records what that changed in this design. The work itself, and how it was verified, is in `docs/superpowers/plans/2026-10-06-sample-theme-titanium-fasteners.md`. The shop plugin is untouched.

**What was decided, by the owner, before the work (2026-10-05).** The new design replaces the theme and the sample rather than sitting beside them as a second theme. The template's images are copied into the repository rather than linked. The fonts are files in the theme rather than a request to a font service. Interactive pieces are HTML first, with any script a small, declared addition to a page that works without it, built last and separately so that it can be left out.

**A product is one page with its sizes on it.** The template listed nine SKUs as nine products; four of them were one screw in four lengths. Nine pages differing by a number are the near-identical pages §4.1 exists to avoid, so there are six products, and a product's `sizes` field lists its SKUs. The shop plugin already keys variants by the product's translation group, so one variant per SKU attaches to the right page with no change to it; `test/content.test.ts` holds the seed to the SKUs the pages list.

**The model grew by three kinds and two fields.**
- `case` — a case study: a sector, a `reference` to the product used, and the measured results as `keyvalue`. The product page lists the case studies that name it, exactly as it lists application pages.
- `faq` — questions and answers. Mallok normalises the pairs and publishes them as `FAQPage` data; the layout prints every pair, and the list page gathers every topic's pairs.
- `tool` — an engineering reference page. A kind of its own so that such pages have their own address and list, and so that an interactive version of one has a layout to attach to.
- `facets` and `sizes` on `product`, described in §4.1.

Nothing here is commerce logic, and none of it needs a Mallok change: all of it is `theme.json`, which is where §11 decision 4 put the theme's kinds.

**The site's words left the theme.** Every reader-facing sentence that belongs to this supplier rather than to any shop — the headline, the selling points, the panels, the footer — is a theme option, with a value per language under `themeOptions.$locales` in `site.json` (`mallok: docs/THEME_FORMAT.md §7.7.1`). The theme's language packs hold only its own vocabulary. `test/project.test.ts` fails when a language is left without a value.

**The fonts are bundled, which supersedes §12's "system fonts".** Inter, Space Grotesk and JetBrains Mono, each as two `woff2` subsets (Latin, Latin Extended), 218 kB in all, of which the two files preloaded on every page are 71 kB. They are the files the template asked a font service for, fetched once and served by the site, under the SIL Open Font License 1.1; `src/theme/assets/fonts/` carries the licence texts and each file's source and SHA-256. The theme still asks no other host for anything.

**Every page is whole without a script.** The template's finder filters and its three calculators are interactive. As built here, the finder is the complete table and the calculators are a reference page of formulas, constants and tables, so nothing depends on JavaScript, as §5.2 requires of the cart. The template's quote list is the cart, and waits with the cart page for §7.

**One script, added on top (2026-10-06).** `assets/finder.js` puts a list for each attribute, one for the sizes and a search box above the table on the home page and in the catalogue, and hides the rows that do not match. It is the first exception to the rule that visitor pages carry no client JavaScript (`mallok: docs/PRODUCT_CONTRACT.md §5`), made on these terms: the script is declared in `theme.json` with its size, so the admin can show the site's owner what runs; it is loaded only by the two layouts that have the table; the form it fills is rendered by the server, hidden, in the page's language, so the script holds no words and the page never offers a control that does nothing; and it changes only what is shown — no request, no storage, no price. The same terms hold for any later script. It is its own commit, so that it can be left out.

**A second script, on the same terms (2026-10-06).** `assets/calculators.js` runs the template's three calculators — mass saved against steel, tightening torque for a preload, thread engagement in a housing — on a `tool` page whose front matter asks for them with `calculators: fasteners`. The page under them is the reference it always was, and it is what makes the script checkable: every constant the script holds and every figure it computes is compared, by a test, with the constants and the tables the page prints. A reader who works a result out by hand from the page gets the calculator's number. It too is its own commit.

**What it found in Mallok.** Five behaviours, none blocking, each in the task list handed to Mallok and each handled meanwhile inside the documented contracts:

| Found | Meanwhile |
|---|---|
| The inquiry form has labels in English and Chinese only | German, French and Spanish contact pages show English labels |
| The site tagline, and so the home page's description, is one string for all languages | Two theme options, `tagline` and `home_description`, with values per language |
| A kind with an address and no list layout answers that address with 500 | Every kind with an address has a list layout |
| A template cannot link to its kind's list page | Breadcrumbs go from the home page to the page; the link from the home page's finder to the full catalogue is a theme option |
| Locally, toggling a plugin or changing settings leaves cached pages as they were | The plugins are switched on before the first publish; the README says so |

**What review found.** An independent review of the finished theme confirmed twenty-three defects, none of them in what a crawler indexes, most of them in what happens off the path the sample walks: a language whose words are longer, a width between a phone and a laptop, an option left empty, a field left out. The plan lists them. Two rules came out of it that now have tests behind them: a template prints a wrapper only when it has something to put in it, and a layout is not finished until it has been measured in the longest language at every width.

**Left open.** The sample's own contradictions, inherited from the template and listed in the plan; whether the images may be published under this repository's licences; a browser test for what only a browser shows; a pass with a screen reader; measurements on a deployed site.

## 16. What the move to `mallok@0.1.0-rc.11` changed or found (2026-10-08)

Mallok published plugin API 2 in two releases: `0.1.0-rc.10` with what phase 1 needs, and `0.1.0-rc.11` with what phases 2 and 3 need. Nundar pins `0.1.0-rc.11` exactly. It is published under npm's `next` tag only; `latest` is still rc.10, so a range or a tag would not select it.

**The upgrade itself changed no code.** `npx mallok upgrade --to 0.1.0-rc.11` rewrote the version in `package.json` and the lockfile, and the lint, the type check, both test suites, the build, both smoke runs and `npm run preview -- --check` passed as they were. The shop plugin declares `"pluginApi": 1` and is routed exactly as before.

**One thing the upgrade notes ask of every site.** `wrangler.jsonc` gains a second rate-limit binding, `RATE_LIMITER_RELAXED`, for routes a visitor repeats in normal use. `mallok upgrade` does not edit that file. Its namespace is the strict tier's number plus one, which is what a new site gets; the two must differ, and `test/project.test.ts` holds them apart. Until a route asks for the relaxed tier, nothing uses it.

**§7, row by row.** Every row of that table is in the release. What each became, where it differs from what this document asked for:

| §7 | In `mallok@0.1.0-rc.11` | Differs from the request |
|---|---|---|
| API-1 | The `renderData` hook; templates read `plugins.shop` | One database call per hook, a single `SELECT` checked by keyword, at most two plugins per page. A failing hook costs the page its place in the cache, not the page |
| API-2 | `cacheTags` from `renderData`; `ctx.purgeTags` | A plugin purges only its own tags and `site` |
| API-3 | Routes with `"render": "page"`, drawn by a layout the theme lists in `pluginLayouts` | Layout files are flat (`layouts/shop-cart.liquid`); the layout's *name* keeps the `shop/cart` form. The locale is a segment after the plugin id: `/_mallok/p/shop/de/cart` |
| API-4 | Several segments, `:parameters`, `input.json` | The first segment may not look like a locale code |
| API-5 | `"body": "raw"` | Capped at 256 KiB, or up to 1 MiB with `maxBytes` — Mallok's judgement: Stripe documents no maximum |
| API-6 | `records` panels with `money` and `rows` fields, attached to a content kind; action `params`; `related` child tables | An action handler is `(ids, ctx, params)`. A list of references has no picker in the admin |
| API-7 | `onContentSave` is called; `onContentDelete` exists | The delete hook runs after the row is gone and cannot refuse |
| API-8 | Each plugin's `scheduled` is isolated; `jobs`, `ctx.enqueue`, and `ctx.enqueueStatement` for the plugin's own batch | Five plugin jobs a tick, five attempts. A job runs a minute or more later, so order, payment and stock state never depend on one |
| API-10 | `createMallok({ starters })`, and a starter may carry `records` for a plugin's panel | |
| Structured data | `renderData` returns `structuredData: { offers }`, merged into the core's `Product` node | `offers` only, on `Product` only |
| Script check | Every template is scanned whether or not the theme declares scripts | |
| `reference[]` | Resolved in `content.refs` and `content.backrefs` | At most 24 |
| Rate limits (§5.2) | Two tiers, `strict` and `relaxed`, counted per route | Cloudflare's binding takes a period of 10 or 60 seconds only, so "ten per ten minutes" for checkout is not expressible; a longer window is the plugin's own count |
| Email (§14, item 11) | The Resend key and the sender are site settings; `ctx.sendEmail` uses them for every plugin | The shop declares neither |

**The five behaviours of §15.** Four are answered in this release. Each stand-in here was removed in its own commit, and each answer was seen in this repository rather than taken from the changelog:

| §15 found | In `mallok@0.1.0-rc.11` | Here |
|---|---|---|
| The inquiry form's labels are English on a German page | The plugin reads six `inquiry_*` keys from the theme's language pack, one at a time, and keeps its own English and Chinese as the fallback | The keys are in the German, French and Spanish packs, and deliberately not in the English one: a pack falls back to the default pack, so English keys would replace the plugin's own text in every language this theme has no pack for. `test/theme/inquiry.test.ts` holds each label in its place in the form, and holds the default pack empty of them |
| The tagline is one string for all languages | `tagline` is a string or a map of language to text, and Mallok describes each language's home page with it | The `tagline` theme option is gone and `site.json` carries four taglines. `home_description` stays, as an option and no longer as a stand-in: Mallok's description of the home page *is* the tagline, and a site may want a sentence there rather than five words |
| A kind with an address and no list layout answers 500 | 404, with the theme's not-found page in the address's language | Nothing to remove: every kind with an address has a list layout because each list is a page worth having. Checked by taking one kind's list layout away for a single run: `/tools`, `/de/tools` and `/tools/page/2` answered 404, in English and in German |
| A template cannot link to its kind's list page | `site.kinds.<kind>`, with `path` and `label`, present exactly when the list page exists | The `catalogue_href` option is gone. One breadcrumb partial serves every layout — home, the list of the kind, a product's collection, the page — and `test/theme/unlisted.test.ts` holds it, and the home page's link to the catalogue, on a site that serves products without a list |
| Toggling a plugin or changing settings leaves cached pages as they were | The first-run half is fixed: nothing a site serves before its administrator exists is stored | **The rest stands**, by Mallok's own check on a deployed site: a plugin switch did not evict a cached page, and neither did the admin's "Clear cached pages", which reported success all the same. So the plugins are still switched on before the first publish, the README still says so, and `test/shop/helpers.ts` still deletes the cached home page by hand |

The theme is `0.5.0`: two options were removed. The longer breadcrumb was measured the way §15's review asked — all 156 pages of the sample at nine widths from 320 to 1440 px, none scrolling sideways and no breadcrumb running past its box.

**Two things noticed on the way, both written up for the Mallok side and neither worked around.** A content page's structured data is its own node and nothing else: there is no `BreadcrumbList`, and a theme cannot add one, since no template may carry a JSON-LD block. And the admin has no field for a home page description apart from the tagline, which is why `home_description` remains a theme option.

**Not measured by anyone yet.** Mallok has no CPU figure for a cold render with `renderData` active, and no plugin has used API 2 on a deployed site. The measurements §9 asks for before each phase ships are still owed, on a real account.

## 17. What phase 1B changed or found (2026-10-08)

Phase 1B is the part of phase 1 that waited for Mallok (§12): prices on pages, the cart page, editing variants in the admin, and the inquiry cart. With `mallok@0.1.0-rc.11` in place (§16) the first three are built, on the plugin contract as it shipped and with nothing worked around. The fourth is not, and waits for a decision (below).

**Prices on pages (§5.1).** Built as designed. The shop declares `"pluginApi": 2` and a `renderData` hook: one batch of two statements reads the variants and prices of the products a page shows, and the theme prints them — on a product page a row for each size with its price, minimum order, state and lead time; in the finder and the catalogue, what each product starts at. A cold product page is three D1 round trips, counted in workerd.

Where the build is more specific than §5.1:

- *A page is in one currency.* A currency is offered only when every priced variant on the page has a price in it; the language's own comes first when it is among them, the base currency otherwise. It is the rule `priceCart` already settled an order by, and for the same reason: amounts in two currencies cannot be compared or added.
- *The structured data.* One priced variant is an `Offer`; several are an `AggregateOffer` holding them, the form Google documents a price range for. A made-to-order variant is `BackOrder`: schema.org has `MadeToOrder`, but Google's documented values for `Offer.availability` do not include it (product structured data, read 2026-10-08), and `BackOrder` says the same to a buyer — it can be ordered now and ships later. `eligibleQuantity` carries a minimum order above one and `deliveryLeadTime` a lead time the page states (2026-09-03 §4.5.2). A test compares every offered price with the price its row prints, digit for digit.
- *Sizes.* A product page lists the sizes its front matter names, in its own order and words, and gives each the variant that carries its SKU; a variant the page does not name follows them, named by its option values. So nothing that can be bought is left off a page, and a page is whole without the plugin.
- *Collection pages have no prices.* The hook is told the items a list or the home page shows, and nothing of what a content page lists through a reference. The products on a collection's page, and a product's neighbours, therefore have names and no prices. This is a gap in Mallok, written up for it; a test here holds the state and fails the day it changes.

**The currency switch (§5.1).** Built as designed: every price carries its amount in each other currency the page offers, a third declared script swaps them, and the choice is kept in `localStorage`. The switch and the attributes are in a page only when there is more than one currency to show.

**The cart (§5.2).** Built, with three differences from the design:

- *The forms post to `/_mallok/p/shop/cart/update`, not to `/cart`.* Mallok keys a route's handler by its path, so the page (`GET cart`) and the form cannot share one.
- *The language is a segment after the plugin's id* (`/_mallok/p/shop/de/cart`), which is how Mallok built API-3. The cookie's scope, `/_mallok/p/shop`, covers every language.
- *A refused change is sent to the cart page*, which says what was refused above the cart as it still is. The answer is a 303 with the reason and the variant in the address; the page reads the figures from the database and the theme has the words. The first build rendered the cart page from the POST itself, at 422; the review below showed why not.

The quantity field starts at the minimum order and steps by it, as 2026-09-03 §4.5.1 asks; the server enforces the minimum and does not enforce the step. The cart page and an order are built from one reading of the cart (`readCartFacts`), so the two cannot disagree. The page costs two D1 round trips beyond Mallok's own, whatever the number of lines.

**Variants in the admin (§5.6).** A `records` panel attached to the `product` kind, with the fields declared in `plugin.json` and three handlers. A base price derives the other currencies at the stored rate; a price entered by hand is `manual`, needs a base price, and is never recomputed; a derived price is recomputed on a save only when the base price changed, so that saving for another reason does not move a price inside the drift threshold. Stock is set to a figure and the ledger records the difference, measured in the same batch as the write; the field comes to the form empty, and a save that names no figure writes none. A variant that has been ordered is archived, never deleted — which also settles §14's open item 14 for the admin: nothing here deletes a variant an order names.

**Purging (§5.1, §5.5).** A page carries `p:shop:<product group>` for every product it prices. A save or a delete in the admin purges that product's tag; a repricing chunk purges, in one call, the products whose prices it moved and no others. A purge that fails leaves pages to expire.

**The sample.** The seeded variants gained a euro and a sterling price, entered by hand, so that a German page is in euros and the switch has something to switch.

**Phase 1's exit criteria (§9), one by one.**

| Criterion | State |
|---|---|
| Add-to-cart works with JavaScript disabled | Met. The forms are plain POSTs; the cart page carries no script at all. Tests and the smoke run submit the forms a page offers and never run one |
| MOQ enforced server-side, with a test that bypasses the form | Met, in workerd and in the smoke run on a real local Worker |
| `Offer` JSON-LD equals the rendered price | Met: compared digit for digit, in both currencies a page can be in |
| A price change purges exactly the affected pages | Met as far as a test without a zone can see: the tags asked for are exactly the products whose prices moved, and the pages carry those tags. **Whether Cloudflare then evicts them is not verified** — it needs a deployed site, and Mallok's own check on one found purges failing for a reason not yet known (§16) |
| Cold product render p50/p95 CPU and D1 round trips on a real Free account | **Not met.** Round trips are counted locally: three. CPU has not been measured by anyone |
| The cart submitted as one inquiry | Met since 2026-10-09 (§18): the smoke run fills a cart, sends it through the page's own form, and finds it in the admin with its lines |

**How it was verified.** 52 file tests and 633 tests inside workerd, 184 of the latter new. 209 deliberate breakages of the new code — the hook, the views, the routes, the handlers, every template and all three scripts — of which 202 turned a test red, five change nothing a caller can observe, and two showed checks that could never fire, which were removed. The smoke run walks the whole path on a real local Worker: the sample published, a product page's form posted as it stands, a refused quantity followed to the page that explains it, the cart page read in English and in German, a variant added and removed the way the admin's form does. In a browser: a buyer's path clicked through by hand, the admin's form opened and saved, and every page of the sample measured at thirteen widths from 320 to 1920 px, the cart pages with three lines in them.

The measuring found one regression before it was committed: with the cart's link in it, the header's one line ran past the page's edge at 1280 px in three of four languages. The gap between its links is now tightest where that line begins and opens out from there; Spanish, the longest, has about a dozen pixels to spare. It also showed that Spanish had been twelve pixels over since the theme was ported — inside the bar's own padding, so the page never scrolled and the earlier measurement, which looked for scrolling, did not see it.

**What an independent review then found.** As with the payment core (§14), the finished work was given to a second reviewer with the properties it must hold and no account of how it holds them. Eleven defects and seven smaller things, most of them reproduced in workerd before they were reported. Each was checked here before it was acted on, and each fix has a test that fails without it.

1. *An open redirect.* The path a form may send the buyer back to was judged by the text that was sent. `/.//host` begins with one slash and is `//host`, another site, once its dot segment is resolved. It is judged by the resolved path now.
2. *Structured data for prices the page did not print.* With no currency every priced variant shares, the page prints no price, and the offers were still built in the language's own currency. They are built only in a currency the page shows.
3. *Two saves crossing left a derived price from the wrong base price.* Whether to derive again was decided from the reading at the start of a save; another save that changed the base price in between left euros derived from a dollar price that had been overwritten. The question is now asked of the table inside the write.
4. *A form that could never succeed.* A minimum order above what a cart line may hold was offered a form, and every submission was refused. Such a variant has no form, and the admin refuses the minimum.
5. *The refusal page's language switcher led nowhere.* Mallok lists a page under the route that rendered it; rendered by the POST, the page's four language links and its canonical pointed at an address that answers a link with "method not allowed". A refusal is a redirect to the cart page now, which also means a reload does not post the form again.
6. *"From" was not the lowest price after switching currency.* The starting price in each currency was the price of whichever variant is cheapest in the page's own. It is the lowest in each.
7. *The cart and the page fell back differently*, and a part priced only in euros could be stuck without a price in a dollar cart with no control to change it. One function settles both.
8. *A part vanished from the cart when its buyer changed language*, if its product was out in another language only. The name is taken from the buyer's language, then the default one, then any the product is out in.
9. *An expired cart came back with the next thing added*, old lines and all; and a cart id a visitor made up was taken up as theirs. A cookie that names no live cart is not taken up at all.
10. *A purge that did not happen was counted.* Mallok's purge resolves, rather than rejects, when it was not attempted or was turned down. Its answer is read now.
11. *A product published for later could be put in a cart* by anyone who knew its variant's id. A product can be bought when a visitor can see it, by Mallok's own test.

The smaller things: archiving a variant now takes it out of carts, as its help text said; the lead time in the structured data is in business days, as on the page, not days; every Update button on the cart page is named for its line; a saved form no longer writes back the stock it was opened with; a variant kept for an order after its product is deleted gives its SKU back; and two stale sentences in the README and the theme's description were corrected. One suggestion was looked at and not taken: a sweep for variants whose product is gone. A variant with no product may as well be one that was loaded before its product was published, and a sweep that cannot tell the two apart would delete a catalogue.

Along the way the review's reading of the cart turned up a column: Mallok's `content` table holds each item's public address, so a cart line links to its product after all.

**Left open.**

1. *The inquiry cart.* Decided on 2026-10-09: the shop plugin's (§11, decision 10), and built (§18).
2. *Measurements on a real account*, and whether purges evict (the table above).
3. *The rounding rule and unit prices.* Decided on 2026-10-09: the rule stays (§11, decision 11).
4. *Stock set in the admin is a figure, not a difference.* When the seller types one, a payment that lands between opening the form and saving it is overwritten by it. The ledger stays true — it records the difference from the stock as it was when the write landed — but the seller is not told. A save that names no figure touches no stock.
5. *The not-found page has no cart link*: it waits for Mallok (written up for it).
6. *The cart page's forms are not rate-limited beyond Mallok's relaxed tier* (120 a minute per visitor per route), which is best-effort by Cloudflare's own description.
7. *Ten thousand to a line.* Decided on 2026-10-09: five hundred (§11, decision 9).
8. *The step is the browser's.* Decided on 2026-10-09: a quantity is any whole number from the minimum order up, and the field steps by one (§11, decision 12).
9. *A price of nothing.* The admin refuses one; a row with one, from a seed or by hand, is shown and can go in a cart, where it totals zero — which meets §14's open item 4 when checkout is built.
10. *Deletions the plugin missed.* If the delete hook fails, or the plugin is off when a product is deleted, its variants stay: on no page and in no order, with their SKUs taken. Nothing tells a plugin afterwards.

## 18. What the inquiry cart changed or found (2026-10-09)

Phase 1's last piece (§9): the cart, submitted as one inquiry. The owner decided it is the shop plugin's to build (§11, decision 10). It is built on `mallok@0.1.0-rc.11` as it shipped, with nothing worked around; what Mallok lacks for it is written up and listed at the end.

**What a buyer does.** Fills a cart, and on the cart page says who to answer — a name and an email address, and if they like a company, a phone number and a message — and sends it. They land on the cart page again, now empty, with the inquiry's number (`RFQ-261009-7K3M9QXA`) to quote. Nothing is charged and no stock is taken.

**What a seller gets.** An email naming the inquiry and who sent it, with every line, answerable straight to the buyer; and a panel in the admin that lists every inquiry with its lines, to mark as answered or as spam, export as CSV, or delete for good.

**How it is built.**

- *Tables* `p_shop_inquiry` and `p_shop_inquiry_line` (`migrations/0003_inquiries.sql`). A line is a snapshot, as an order's is: SKU, name, quantity and the unit price as they were, so that nothing later done to a product changes what was asked. An amount is stored twice — as minor units, and as the text the buyer saw — because the admin lists a column as it is stored and has no way to format one.
- *What can be sent* is decided by the reading the cart page shows (`readCartFacts`): a cart that is not empty and whose every line is in order, or has no price. **A part with no price can be asked about though it cannot be ordered** — that is what an inquiry is for — so a product page now offers a form for a size without a price (`addable` in the page's view, which was `orderable` and required one). Any other problem on a line has to be put right first: the page says which, and the form is not offered until then.
- *The route* `POST cart/inquiry`, at Mallok's strict rate-limit tier. Like the cart's other form it never renders: it answers 303 to the cart page with the inquiry's number, or the kind of reason none was made. Three round trips of its own: the cart, what its lines depend on, the write.
- *The write is one batch*: the inquiry, its lines, the job that owes the emails, the cart emptied. The inquiry is written only while the cart is still exactly what is being sent — the same lines and quantities, and no other — and the visitor is under their limit, both asked inside the statement; everything after is conditional on the inquiry being there. So the same form arriving twice at the same moment stores one inquiry, a cart that changed between being read and being written is not sent as it no longer is, and a refused one leaves the cart as it was. A request that wrote nothing reads why from the tables — the visitor is at their limit, the cart changed, or this cart was sent a moment ago — and a form sent twice is answered both times with the one number.
- *The emails are a job* (`ctx.enqueueStatement`, queued in that batch), not a call made on the strength of the write's answer: a Worker stopped after the batch still owes them. The job marks each email on the inquiry once it has handed it to Mallok, and a second run sends only what is not marked. A test runs Mallok's own scheduled handler and finds the plugin's job done and the seller's email in Mallok's queue.
- *The admin* is a `table` panel with a related table for the lines and five actions. Nothing here draws it.
- *The theme* draws the form, the confirmation and the refusal in `layouts/shop-cart.liquid`, in the four languages, with no script. Each field carries the server's own rule — `required`, the length the plugin allows, the pattern an address is held to — and a test holds the page's attributes to the plugin's constants.

**Choices made here, which the owner may reverse.**

1. *A size without a price can go in the cart.* It was offered no form before. Without this an inquiry could only ask about what already has a price.
2. *A line with any other problem stops the cart being sent*, stock included: a buyer who wants more than there is writes that in the message. The cart refuses that quantity already, so a cart that holds one got it by the stock falling afterwards.
3. *The email confirming to the buyer is built and off by default* (`inquiry_acknowledge`). The form has no challenge in front of it (below), and an email sent to whatever address is typed into a public form is how a shop comes to send mail to people who asked for nothing. It repeats nothing the buyer typed about themselves.
4. *Five inquiries an hour from one visitor*, counted exactly in the plugin's own table. Mallok's rate limit is, in Cloudflare's words, permissive and eventually consistent; this one is for the seller's inbox.
5. *An inquiry's number begins `RFQ-`* and is otherwise an order's: the date and eight characters. `lib/reference.ts` now makes both.
6. *Deleting is offered, behind a box to tick.* It is how what a person typed about themselves is erased when they ask, and how spam is cleared. Mallok's own inquiry panel has no delete.
7. *A refused form comes back empty.* Nothing a person typed may travel in an address, and a page cannot be rendered from the `POST` (§17). So the fields carry the server's rules, and the server takes what a browser lets through: white space in a name becomes one space instead of being refused, and a line break in the message is counted once, as the field counted it.
9. *An address is made only of letters and digits of any script and `. _ + - '`.* The admin makes a `mailto:` link of an address as it is stored, where `?`, `%` and `,` would add a recipient or a subject of the buyer's choosing. A real address with `&` or `!` in it is refused with them.
10. *Requests with no mark of their visitor are counted together*, as one visitor, the way Mallok's own rate limit counts them. The other choice was no limit for them.
8. *The cart page's link to the quote page is gone*: the form is on the page.

**How it was verified.** 53 file tests and 775 tests inside workerd, 137 of the latter new since the ceiling of §11's decision 9: the route and its races, the emails and the job, the panel through Mallok's own API, and the page — the form's attributes, the confirmation shown only to the browser whose cart it was, nothing from an address reaching the page. 84 deliberate breakages of the new code in two rounds, before and after the review below; three showed a test that was not sharp enough, which was made so, and the rest turned a test red at once. The four guards inside the write were each broken three times over and went red every time. The smoke run sends a cart through the page's own form on a real local Worker, in German, reads the inquiry back the way the admin does, and was seen to fail with the confirmation's check on the cart taken out. In a browser: the form at ten widths from 320 to 1920 px in the four languages, with no sideways scroll and nothing outside its box; the keyboard's order, which passes over the field no person fills in; the address and name fields refusing and accepting exactly what the server does; one cart sent by hand; and in the admin, the panel's list, an inquiry opened with its lines, and the delete action refusing an unticked box.

**What an independent review then found.** As with the payment core (§14) and phase 1B (§17), the finished work was given to a second reviewer with the properties it must hold and no account of how it holds them. It found the code's guards sound and eleven things wrong around them. Each was checked here before it was acted on.

1. *The tests of the two races could not be relied on.* `Promise.all` over two requests interleaves them about half the time in this harness; the other half, the second request's reading already sees what the first did and the guard inside the write is never reached. Breaking each of the four guards left the tests green six times in ten. That the first round of breakages caught them was luck. The tests now hold both requests at the write until both have arrived (`holdWrites` in the test helpers), and each guard, broken, is red every time.
2. *What a buyer typed outlives the inquiry.* To send an email a plugin hands Mallok the whole message, and Mallok keeps it in its `job` table: seven days after delivery, and for good when it is never delivered. Deleting an inquiry does not reach it, and this document, the security notes and the guidance file all said that it did. They say what is true now, and it is written up for Mallok.
3. *A semicolon let a formula through the export.* Where the list separator is a semicolon — the default for German, French and Spanish, this shop's other three languages — a spreadsheet splits a row on `;` whatever the quotes say. Every piece that could begin a cell is made text now.
4. *An address could carry a `mailto:` link's own syntax.* `x?bcc=…%40…&subject=…@buyer.example` has one `@` and no white space; the admin links an address as it is stored. An address is held to a list of what it may be made of.
5. *A browser let through what the server refused*: a name of spaces, a tab pasted into a name, a long message whose line breaks the field counted once and the server twice. The form came back empty for each. The name has a pattern, white space in a one-line field becomes one space, and a line break is counted once.
6. *A cart that changed between the reading and the write lost the change*: a part added in those few milliseconds was in neither the inquiry nor the cart. The write is conditional on the cart being exactly what is sent.
7. *The export grouped lines by scanning them all for every inquiry.* One pass now.
8. *A cart refused for the limit inside the write could be told "sent"* when it had been sent once a moment before. The reading afterwards looks at the cart first.
9. *A request with no mark of its visitor was not limited.* Such requests are counted together.
10. *"Each email once" was "at least once"*, and the mark on the inquiry means handed to Mallok, not delivered. The documents say so.
11. *Tests that could not fail*: no address with a line break in it was tried, no company or phone number with a control character, only two of the four signs in the export, and nothing held the stylesheet rule that hides the trap field. All added.

Not changed: the export still takes up to a thousand inquiries, as Mallok's own does. What that costs in CPU on a real account has not been measured.

**Not verified.** Nothing was deployed, so no email was ever delivered: the tests end where Mallok's queue takes the message, and whether the email provider accepts every reply address the form lets through is not known. The form was not tried with a screen reader, and whether a browser's autofill ever fills the field no person sees was not tried. The German, French and Spanish strings, and the three translated emails, were not read by a native speaker. The export's behaviour was checked in its text, not in a spreadsheet.

**Left open.**

1. *No challenge in front of the form.* Mallok verifies a Turnstile token for a route and has nowhere to draw the widget on a plugin's page. Written up for Mallok. Until then the limits above are what there is, and `SECURITY.md` says what they do not stop.
2. *No retention period, and a copy the shop cannot delete.* An inquiry stays until an administrator deletes it, and its emails stay in Mallok's queue after that (the review's second finding). Written up.
3. *The shop's data is not in Mallok's export.* Closed the same day: §19.
4. *A job is queued beside a conditional write that stored nothing* in a true race, and finds nothing to send. Mallok's statement takes no condition. Written up.
5. *An amount is stored twice* because a table panel has no money column. Written up.
6. *Whether a quantity must be a multiple of the minimum order*, and *the rounding of a derived price*, were put to the owner with this work and settled afterwards: §11, decisions 11 and 12.
7. *The older tests of a race* — a payment reported twice at once, two refunds, a payment against a cancellation, nine in all — were looked at the same day, after the review. They call functions side by side rather than send requests, and such calls do overlap every time: twenty-five rounds of two payments went to the database in one and the same order, both readings before either write. So none had to be rewritten for that. They now run through `atTheSameMoment`, which fails unless the calls overlapped, so that it is seen on every run rather than taken on trust; and each of the nine, with everything that stops its second write taken away, was red eight times in eight. One thing that showed: a payment's write is stopped by several keys at once — the status condition, the event's two keys, the ledger row's id, the outbox row's id — so that removing the shared status condition turns no race between two payments red. The races between two different changes of an order — shipping against refunding, paying against cancelling — have no key in common, and the status condition is all that stops them: those go red without it. `atTheSameMoment` watches the order of each call's trips to the database it was handed, and is told how many of them are readings; it refuses calls that never write, which would not be a race.
8. *A request with no connecting address.* Whether a zone that uses Cloudflare's "Remove visitor IP headers" transform still hands a Worker that header is not stated in the documentation that was read. If it does not, every visitor of such a site shares one limit of five an hour.

## 19. What the export changed or found (2026-10-09)

A site export is how an operator leaves with what is theirs: `mallok export` writes the content, the settings and whatever each plugin hands over, and refuses to call the result a backup when a plugin fails. The shop handed over nothing — a gap as old as the plugin, found while the inquiry cart was built (§18). It hands over everything now.

**What is exported**, a JSON file each under `shop/`, with a manifest that names each file and counts its rows: variants, prices, the stock ledger, orders and their lines, payment events, the outbox, inquiries and their lines.

**Choices made here, which the owner may reverse.**

1. *JSON, as stored.* A row is an object, a column a key; an amount stays the integer of minor units it is, an absent value `null`, and what a buyer typed is not touched. The export of inquiries in the admin is CSV and makes a formula text, because it is for reading in a spreadsheet; this one is for carrying, and a file that had been rewritten for a spreadsheet's sake could not be put back.
2. *A variant carries the slug of its product* as well as the translation group. The group is an id this database gave the product; the slug — in the default language, or in whichever the product is out in — is what the export of the content calls it.
3. *The outbox and the payment events go too.* A row of the outbox that nobody has acted on is a duty — a refund that is owed — and losing it in a move is the worst thing an export could lose.
4. *Left behind*: carts, which are a visitor's and gone in a month; exchange rates, which are fetched again; the scheduler's state; and of an inquiry the cart it came from and the mark of who sent it.
5. *Every column, by `*`.* A column a later migration adds is exported without anyone remembering to list it. A test fails when a new `p_shop_` table is neither exported nor named among those left behind.
6. *A table past five thousand rows, or files past sixteen megabytes of text together, fail the export.* An export is built whole, in one request, in memory. Leaving the oldest rows out would produce a file that passes for a backup; failing makes Mallok say that there is none. The figures are guards against a Worker's memory and not measurements; the first figure here was twenty thousand, which the review below showed to be more than a Worker can hold.
7. *The shop's own settings go too*, as `shop/settings.json`: Mallok's `site.json` carries the site's settings and no plugin's.

**How it was verified.** Twenty-eight tests inside workerd: the files through Mallok's own export endpoint with no plugin reported as failed; every table's rows compared with the table, column for column and in a stated order, from rows put in the other way round; the price of a variant that is gone; an inquiry whole but for the two columns that stay; the slug in the default language and outside it; what is left behind, searched for in the whole text; every column of every exported table accounted for; an empty shop; a row to a line for every reader of lines; one round trip; each of the nine tables at the edge of the limit; the limit of text; the refusal as Mallok reports it, with nothing of the shop's exported. Thirty-nine deliberate breakages in two rounds, before and after the review below. The smoke run reads the shop's nine variants, twenty-seven prices and one inquiry out of the export of a real local Worker, beside the inquiry plugin's own file, and was seen to fail with the export unwired.

**What an independent review then found.** Twelve things, each checked here before it was acted on.

1. *A price whose variant was gone was left out*, and the manifest's count with it: the prices were read through a join. Nothing in the shop leaves such a row; a seed or a statement typed by hand can. Every price is read now.
2. *The limit did not guard what it said it did.* Twenty thousand rows of each table came to between seventy-four and a hundred and seventy-five megabytes of answer, which is more than a Worker's memory; the request would have died of that long before the limit named a table. Five thousand rows, and sixteen megabytes of text, now.
3. *The reason for a refusal does not reach the operator.* Mallok's endpoint carries it; its command line and admin print the plugin's id alone and suggest disabling the plugin. The reason is logged by the shop now, the security notes say not to follow that suggestion, and it is written up.
4. *The helper for races checked less than it said*: the first trip of every call before the second of any, which is "every reading before any write" only for a function that reads once. It is told the number of readings now, and refuses calls that never write.
5. *Four wrong exports passed every test*: one that dropped columns of an inquiry, one that dropped columns of a price, one with no order to its rows, one that held only two tables to the limit. Each is caught now.
6. *This document said that removing the status condition turns no payment race red.* Paying against cancelling does go red. Corrected in §18.
7. *The settings were in no export*, though the README said everything was. They are exported.
8. *Smaller things*: a line separator inside a value broke "a row to a line" for a reader that splits lines as Unicode does; a call that threw at once left the others unwaited for; a column added to a row could be hidden by a later column of the same name; the security notes left the phone number, the company and the country out of what an export holds. All put right. An integer past two to the fifty-third is changed by D1 on its way out; no amount here comes near.

**Not verified.** `mallok export` itself was not run against this site: the test and the smoke run read the endpoint it reads. Nothing was deployed, and what an export costs a Worker in CPU and memory is not known: the review's own figures were taken locally, where neither is limited, and put the smallest plan's CPU allowance at a few hundred rows a table. Whether the statements of one batch count once or each towards D1's fifty queries a request was not found stated; the export's nine are few either way.

**Left open.**

1. *Nothing imports these files.* Mallok's import knows content; a plugin has no hook to be handed its own files back. An export without an import is half of taking one's data with one. Written up.
2. *A shop can outgrow its export* (choice 6), and takes the whole site's backup with it when it does. Mallok has no way for a plugin to hand over a table a page at a time. Written up.
4. *An operator is not told why the shop's export failed*, and is advised to switch the plugin off. Written up.
3. *Mallok's own inquiry plugin exports its newest thousand rows and no more*, without saying so — found by reading it, while deciding what this export should do past its limit. Written up.


## 20. What phase 2 changed or found (2026-10-31)

Phase 2 (§9): checkout and payment, on `mallok@0.1.0-rc.11` as it shipped. The owner was given a sheet of nineteen decisions on 2026-10-31, asked that the whole of it be built locally before anything is deployed, and changed none of them; each was taken as proposed, and each is listed below with what was built for it. **Nothing was deployed and nothing was measured on a Cloudflare account**: the owner said the CPU use of the pages had been looked at before and was not to be measured again now (2026-10-31), so the exit criteria that need a real account are open (below).

**What a buyer does.** From a cart whose every line can be ordered, goes to checkout; chooses the country the order goes to and sees shipping and the total for it; gives a company, an address and an email; and is sent to Stripe's hosted page to pay. Coming back, they land on their order's own page, which opens with a signed link and with nothing else, and are written to when it is confirmed, shipped, refunded or cancelled by the seller.

**What a seller does.** Sets shipping zones in the admin; sets the two Stripe secrets; and works orders from a panel that lists them with their lines: ship (tracking number and carrier), mark delivered, cancel one that was not paid, refund in full, or fulfil an oversold one once restocked. Payments the shop could not keep are listed in a panel of their own, to refund. The notification address that was the inquiries' is the shop's now: new orders, oversold ones and refunds owed are sent there.

**The decisions, as taken.**

| | Decision | Built as |
|---|---|---|
| D1 | Sell to businesses | A company is required at checkout |
| D2 | No buyer accounts | An order opens with a signed link (`lib/order-access.ts`): an HMAC of its id under a key the shop makes once and keeps in its state |
| D3 | Only methods that settle at once | `allowed_payment_method_types` card and Link. Apple Pay and Google Pay are card wallets with no type of their own; whether a buyer sees them is Stripe's and the account's |
| D4 | A fixed rate per zone, free past an amount | `p_shop_shipping_zone`, `_country`, `_rate`; a records panel; one rate per currency per zone |
| D5 | Ship only to a zone's countries | A country in no zone is not offered and not taken |
| D6 | No tax by default, Stripe Tax as a setting | `tax_mode`. With `stripe`, a Stripe customer is made per order holding the address the order ships to, which is what Checkout works tax out from when it collects no address itself; prices and shipping are `exclusive`; the order's tax is what the payment came to beyond goods and shipping |
| D7 | A tax number, optional, recorded | On the order, its page and the seller's email. Not sent to Stripe |
| D8 | Stripe's own currency conversion off | `adaptive_pricing[enabled]=false` on every session |
| D9 | An hour to pay, then the order is cancelled | `expires_at`; `checkout.session.expired` cancels the order; the cron cancels one Stripe never spoke for, an hour after its page lapsed |
| D10 | The cart emptied when the payment is in | In the payment's own batch, of the order's variants only, for a paid and an oversold order alike |
| D11 | Full refunds only; stock back as chosen | The refund action asks: back to stock unless it has shipped (the default), back to stock, or left as it is |
| D12 | An oversold order is refunded, or restocked and fulfilled | `oversold → paid` by `fulfilOversold`, which takes the stock then; `oversold → cancelled` is gone from the state machine |
| D13 | The order number's prefix a setting | `order_no_prefix`, up to six capitals or digits, `ND` by default |
| D14 | No checkout for a total too small to charge | `too_small` below Stripe's least (0.50 USD or EUR, 0.30 GBP), a total of nothing included; the buyer is pointed to the inquiry |
| D15 | No invoices of the shop's own | Whatever receipt the seller's Stripe account sends, and the shop's confirmation |
| D16 | One notification address for the shop | The setting that was the inquiries' recipient, relabelled |
| D17 | Four buyer emails, in four languages | Confirmed, shipped, refunded, cancelled by the seller — not for a payment page the buyer let lapse: the address was never proven to be theirs |
| D18 | A tracking number required, a carrier from a list | DHL, FedEx, UPS, or Other with its name |
| D19 | Terms to accept when the shop names a page | `terms_path`; a box the form requires, linking to it |

And the ones the sheet did not ask about: the Stripe API version is pinned (`2026-10-28.endive`), and the webhook endpoint a seller creates is to be set to the same; every payment is held to its order's currency and total, and one that does not fit is refused and owed a refund (`amountFits`); a Checkout session is expired at Stripe before its order is cancelled, never after; what a change owes is carried out by a Mallok job, with the cron behind it; the order records the cart it came from; a payment for an order this database does not have is still answered 200 and left; no coupons, no stock held for a pending order, no payment on account — a quote is what an inquiry is for; email goes through Mallok's site settings.

**What building it found.**

1. *Stripe's current API names the payment methods differently.* `payment_method_types` is not among the create parameters of a Checkout session at `2026-10-28.endive`; `allowed_payment_method_types` filters the methods Stripe would offer. Read on 2026-10-31.
2. *Stripe Tax needs an address the session can see.* Checkout works tax out from an address it collects, or from its customer's saved one. Collecting it again on Stripe's page would make the buyer type it twice and let the two differ — the tax would be for one place and the goods go to another. So the shop gives Stripe a customer holding the address the buyer gave here: one per order, because there are no accounts to keep one on. Stripe's documentation also says Google Pay is offered with Stripe Tax only when a shipping address is collected or the customer has one saved; this satisfies that.
3. *A job has no request to take the site's address from.* The emails' links are written by the follow-up job, later. So an order records the address its buyer checked out on (`site_origin`), and the link's secret is an HMAC, which a job can compute again, rather than a random token, which it could not without keeping it readable. The key is in the shop's state, which an export leaves behind: an export opens no order, and a site restored from one gives its old links up.
4. *A job and the cron can meet over one outbox row.* Each row is claimed before its follow-up runs (`claimed_at`); a claim older than ten minutes is taken to belong to a runner that stopped. A row that fails is let go and holds its order's later rows back, so "shipped" never reaches a buyer before "confirmed".
5. *A table panel lists what is stored.* So the orders and the refused payments are listed from read-only views (`p_shop_order_admin`, `p_shop_order_line_admin`, `p_shop_refused_payment`) that spell amounts out from minor units without a float. A view has no `rowid`, which is what Mallok orders related rows by when told nothing, so the lines name their order.
6. *A refund already made in Stripe's dashboard* is refused by Stripe as `charge_already_refunded`. The admin takes that as done and records the refund, rather than leaving an order that can never be marked refunded.
7. *One open payment per cart.* A buyer who comes back from Stripe's page, changes the cart and checks out again would otherwise leave the first page payable. Placing an order first expires the session of every order still waiting from the same cart.
8. *The most one payment can carry* is eight digits of minor units for a payment that is not by card — the strictest of the methods offered — so a larger total is refused (`too_large`) and pointed to the inquiry. The least is Stripe's for the charge's currency; Stripe holds a converted charge to the least of the account's settlement currency, which the shop cannot know, and a session Stripe refuses for it closes the order and tells the buyer that payment is not available.
9. *Until the signing secret is set, Stripe's deliveries are answered 503*, so that Stripe keeps them and delivers again, for up to three days, rather than having them answered 200 and lost.

**§14's open items, now.** 1, the outbox: drained (finding 4). 2, a payment for a cancelled order: the session is expired first. 3, orders never paid: cancelled (D9). 4, orders that cost nothing: refused (D14). 5 and 6, Adaptive Pricing and the amount: off, and checked. 7, the cart: emptied (D10). 8, refunds: Stripe first, `charge_already_refunded` taken as done, stock as chosen; an order whose first session Stripe failed is closed, and the buyer places a new one. 9: gone (D12). 10: pinned. 11: site email. 12: a setting. 13, a payment for an unknown order: unchanged, still logged and left. 14, a variant deleted outright: still open; nothing deletes a variant that is on an order.

**What two independent reviews then found.** The code was given to two reviewers, one for commerce correctness and one for security, with the rules it must keep and no account of how it keeps them. Fourteen things, each checked here before it was acted on, and each fixed with a test that fails without the fix:

1. *A second payment for an oversold order was taken.* `oversold → paid` (D12) made `canTransition` say yes to it: with the stock still short the webhook failed with an illegal transition for three days and left the money untraced; with the stock back it paid the order and wrote the second payment over the first. Only a `pending` order takes a payment now; another for an oversold one is refused and owed back.
2. *"Not open" was taken for "closed".* A session Stripe would not expire may be one that was paid a moment ago, its word not yet arrived — the order here still `pending`. A new checkout from the same cart, the admin's cancel and the cron's sweep all cancelled it, and the payment then arrived for a cancelled order. Stripe is asked now (`closeCheckoutSession`), and an order it has complete is left to its payment: the new checkout is refused with `paid_meanwhile`.
3. *Two placements of one cart could both stay payable.* Closing earlier orders and writing the new one are separate steps. The order is written now only if no other from its cart is waiting, asked inside the write; and a placement whose order was closed by another while it opened its session closes that session again, rather than send the buyer to pay for a cancelled order.
4. *Checkout had no limit of its own.* Each placement writes an order, asks Stripe for a session and, with Stripe Tax, makes a Stripe customer; Mallok's rate limit is best-effort. Ten orders an hour a visitor now, counted in the order's write (`MAX_CHECKOUTS_PER_HOUR`).
5. *An oversold order lost Stripe's tax*: the oversold write did not record it, as the paid write does. It does.
6. *A refund decided its stock on a status read before Stripe was asked.* An order that shipped in between had its goods put back. The refund is now written only if the order is still in the status the choice was made on.
7. *A row another runner held did not hold its order back*: the runner did not read claimed rows, so "shipped" could go out while "confirmed" was in another's hands. Claimed rows are read and hold their order.
8. *A row that owed two emails and failed at the second sent the first again.* Each email is marked on the row as it is handed over (`progress`).
9. *The cron cancelled a lapsed order without asking Stripe.* A payment made in the last moment whose word was delayed past the hour was then refused. The cron asks Stripe first, and without the secret key leaves such an order as it is.
10. *A refund or an expiry that failed could not be asked again for a day*: Stripe keeps the answer to an idempotency key, failures included. Neither carries a key now — a refund of the whole payment cannot be made twice, and expiring is safe to repeat — so the admin's "try again" is true.
11. *The links were built from the request's host.* The site's own domain is used when it has one.
12. *The order page's address carries its secret.* It now says `Referrer-Policy: no-referrer`.
13. *Stripe's answer "not open" was read from every 4xx*, a bad permission included. Only 400 and 404 now.
14. *The webhook logs the message of a database failure*, where checkout logs only an error's kind. Kept: the messages are D1's, which name a constraint and never a value, and a 5xx a seller cannot diagnose is worse. Recorded in `SECURITY.md`.

**How it was verified.** All of it in workerd, against the site's own Worker: 1,017 tests in `test/shop` and `test/theme`, 206 more than before phase 2 — the checkout page and its form through `SELF.fetch` with a stand-in for Stripe's API in place of the global `fetch`; a payment delivered signed to the real webhook route and carried through Mallok's own scheduled handler to the buyer's and the seller's emails in Mallok's queue; the order page's link, wrong, missing and for another order; every admin action, through its function and once through Mallok's panel API; the follow-up runner with a recording email context, two runners at the same moment, a failing email holding later rows back; the cron's sweep and fallback; the four languages of both pages, every field's attributes held to the server's constants, and both pages whole in every state. Forty-one guards were broken one at a time, before and after the reviews, and each turned a test red — the races on every one of three runs. `npm run smoke:shop` goes from the cart to the German checkout page of a real local Worker with the sample's shipping zones, sees shipping to Germany quoted, and sees that with no Stripe keys no payment is offered, no order placed and a delivery from Stripe answered 503.

**Not verified.** No payment was made at Stripe, in test mode or otherwise: that needs the owner's test keys, and is the next step. Everything about Stripe here was read in its documentation on 2026-10-31 and run against a stand-in; how Stripe's page looks with these parameters, whether it shows Apple Pay or Google Pay, and what Stripe Tax computes with real registrations were not seen. Emails were seen handed to Mallok's queue, not delivered. Nothing was deployed, and no figure was taken on a Cloudflare account (above).

**Left open.**

1. *A Stripe test-mode purchase, end to end*, on the owner's keys: phase 2's last exit criterion. Run on 2026-11-03 against a local site (§22).
2. *Partial refunds, invoices, buyer accounts* — not in phase 2 by decision (D11, D15, D2).
3. *A payment for an order this database does not have* is still left with a log line (§14, item 13).
4. *A form the server refuses comes back empty* (M33), which at checkout is an address typed again. The fields carry the server's rules, and the only refusals a browser cannot foresee are a cart that changed and Stripe being unavailable.
5. *With Stripe Tax, each order makes a Stripe customer, and nothing deletes it* — one per order, since there are no accounts; the limit per visitor bounds how many a stranger can make.
6. *An order's link does not expire*, and cannot be withdrawn for one order: only by deleting the key, which withdraws them all.
7. *That the terms were accepted is not recorded* with the order — when, and which version of the page.
8. *The admin cannot say "done" with a message* (M43): an action that changed some orders and not others answers as a refusal that says which.

## 21. What phase 3 changed or found (2026-10-31)

Phase 3 (§9): the full storefront, built straight after phase 2 on `mallok@0.1.0-rc.11`, under the same instruction from the owner — the whole of it locally, nothing deployed, the CPU use of pages not measured again (§20).

**What was built.**

1. *Customers and sales, as panels* (`migrations/0005_storefront.sql`). There are no buyer accounts (D2), so a customer is an address that placed an order or sent an inquiry, compared without regard to case: the panel gathers what the shop already holds and keeps nothing of its own. Each row has the address's latest company, the country its newest order ships to (or, for an address that never ordered, the one its inquiry came from), its orders and inquiries counted, what it has spent in each currency on orders paid, shipped or delivered — a refunded one is not counted — and its first and last contact; its orders and inquiries open beneath it. *Sales by month* reads the outbox — a payment is counted in the month it arrived, once, whether the order was paid or oversold, and a refund in the month it was made — per currency, with the orders paid, their total, the refunds, net and the average order. *Sales by product* is per SKU and currency, from the lines of orders paid, shipped or delivered. All three are read-only views, spelled out from minor units without a float, as the order panels are (§20, finding 5).
2. *A buyer's way back to their orders* (`lib/order-lookup.ts`, `routes/orders.ts`, the theme's `shop/orders`). The buyer types the address they ordered with and is emailed a link, good for a day, that lists the orders paid for from it, each opening its own page by its signed link (D2). The page says the same whether or not there were any, so the form tells nobody who has bought here; the link's secret is 32 random bytes of which only the digest is kept; a visitor may ask five times an hour and an address be sent three links an hour, whoever asks, counted inside the write; a request is counted whether or not the address has orders, so the limits say nothing either; expired requests are deleted by the cron's housekeeping, and the table is left out of the export. The cart page and every order's page link to it.
3. *The sample as a starter* (`src/starter/`; API-10). A site deployed from this repository can be filled from Mallok's first-run wizard with no command: the 31 bundles in four languages, the nine variants with their prices in three currencies, the four shipping zones, and `site.json`'s settings. The documents are generated from `content/` (`npm run starter:documents`), and a project test fails when the generated file is not what `content/` would give. A starter carries no files, so the sample comes without its pictures, and the theme draws every page whole without them; `npm run preview` still publishes it with them.
4. *A second theme* (`src/theme-editorial/`, `src/worker/editorial.ts`). The old Nundar kept two opposite themes "to keep the contract honest: a contract with one implementation is only a guess"; this does the same for the contract Mallok and the shop give a theme. It reads the same kinds, options, language packs and plugin views — a test holds its manifest to the commerce theme's — and draws them the other way: an engineering bulletin on titanium grey, set in DIN and a book face, with a product's attributes and a case's results in a drawing's title block, the industries and the case studies before the catalogue, a ruled table where the other has a finder, and no script and no file of its own. Its first look — serif on warm paper, one narrow column, no pictures — was turned down by the owner on 2026-11-01 as ugly, and redrawn the same day. What the commerce theme adds with its three scripts is left out, and each page is whole without it as there: the catalogue is a table with no filters, a page states its currency and the cart's form changes it, and the engineering page prints its formulas and tables with no calculator above them. Its stylesheet is in the page, because `mallok prepare` stages the files of the theme at `src/theme` only (M46). A site uses it by pointing `main` in `wrangler.jsonc` at `src/worker/editorial.ts`; `npm run preview -- --theme editorial` shows it, and CI brings it up.

**What building it found.**

1. *The order lookup counted orders that were never paid for* — cancelled because their payment page lapsed — and emailed their address a link. The address on such an order is whatever was typed into checkout, which is why the buyer's own emails are not sent for it (D17); counted here, it let a stranger have the shop write to someone who never bought anything. Only the statuses a payment leads to count now (`PAID_FOR_STATUSES`). Found while writing this section, before the review.
2. *A related table is ordered by `rowid` when its panel names no order* (M41), and a view has none: every related table and every panel built on a view here names its order, and those whose rows can tie name a unique column last, or the list changes order between two loads.
3. *Related rows come back with the columns the manifest declares, and only those*: a column the view has and the related table does not name is not sent to the admin, so a test reads what a seller sees, not the view.
4. *The wizard checks a starter's records against the same fields as the admin's form*, so the sample's variants and zones go through `saveVariant` and the zone handler exactly as a seller's would — a SKU taken twice, a price with no base, would be refused there as here. `test/shop/starter.test.ts` imports the starter through Mallok's wizard endpoint and compares what it wrote with what `seed/shop-sample.sql` loads.
5. *A theme cannot have files unless it is the one at `src/theme`* (M46). The editorial theme has none; a second theme with fonts, pictures or a script could not be served.
6. *Below 40rem a table of several columns does not fit a phone*, and German puts a whole name in one word. The editorial theme draws a sizes table, the catalogue and the cart a row at a time there, each value under its column's name (`data-label`), with table roles in the markup so that a screen reader still reads a table; a table in a text scrolls inside itself, as the commerce theme's does; titles hyphenate in the page's language. Measured in a browser on all 131 pages of the sample and the shop, at 320, 375, 768 and 1280 pixels: none scrolls sideways.

**Phase 3's exit criterion: parity with the old README, item by item.** The list is the "What is in the box" and "Theming" sections of the README at the tag `nextjs-final`.

| The old Nundar | Now | |
|---|---|---|
| Product and application pages in four languages, `hreflang`, self-referencing canonicals | Mallok renders and caches them, with `hreflang` and `x-default` and a canonical; an application is its own kind (§11, decision 3) | Met |
| `Product`, `Offer`, `Article`, `BreadcrumbList` structured data | `Product` with the shop's offers, `Article`, `FAQPage`, `Organization`: Mallok's and the shop's. No `BreadcrumbList`: Mallok emits none, and a theme cannot write JSON-LD (M47) | Not met — Mallok's |
| A sitemap from the database | Mallok's, with `hreflang` | Met |
| Stock and prices patched in on the client | Replaced on purpose: a page prints a state, not a count, and is purged by tag when a price moves; nothing is fetched after the page loads (§5.1) | By design |
| Cart, checkout and order tracking for guests | Phases 1 and 2, and now every order found again by email | Met |
| The admin in English, with Chinese | Mallok's admin is in English only (M47) | Not met — Mallok's |
| Products, multilingual content, SEO fields with length guidance | Mallok's editor, every language of an item, a description used as the meta description; no length guidance (M47) | Partly — Mallok's |
| Images to R2, the type checked from the file, alt text required | Mallok checks the sniffed type and makes WebP variants; alt text has a default per image and is not required (M47) | Partly — Mallok's |
| Orders by an explicit state machine | `lib/order-state.ts` (phase 2) | Met |
| Customer records, a sales dashboard | Panels (above) | Met |
| Administrator management | One administrator in Mallok 0.1; roles deferred by the owner | Deferred by the owner |
| A translation workbench | Deferred by the owner | Deferred by the owner |
| Integer money; prices recomputed from the database; stock taken after payment, never below zero; signed, idempotent webhooks; MOQ and lead time first-class; a USD base with EUR and GBP from ECB rates, a buffer, price points and a drift threshold | All hold, and are tested (README, "Commerce rules") | Met |
| Two opposite themes; SEO never in a theme; interface words shared | Two themes; `page.head` is Mallok's; the editorial theme reads the commerce theme's packs | Met |
| A security contact at `/.well-known/security.txt` (the old deployment steps) | Not in Mallok (M47) | Not met — Mallok's |

Every commerce item is met. What is open is Mallok's, listed for the owner as M47, two items of which the owner had already deferred.

**What two independent reviews then found.** As in phase 2, the code was given to two reviewers, one for correctness and one for security and privacy, with the rules it must keep and not how it keeps them. Each finding was checked here before it was acted on, and each fixed with a test seen failing first:

1. *An oversold order's refund made a month's net negative.* The sales view counted `order.paid` rows as money received, and an oversold order is paid as `order.oversold`: its refund was counted and its payment was not, and once restocked and fulfilled it was counted in the month of the fulfilment, for money taken earlier. A payment now counts when it is confirmed, either way, and the fulfilment's `order.paid` does not count again. 0005 may have run on a local database, so `0006_review.sql` drops and makes the view again.
2. *An address's case was folded two ways.* The lookup lowered the typed address in JavaScript, which folds all of Unicode, and compared it with SQLite's `lower()`, which folds ASCII only: an address with a capital beyond ASCII found none of its orders, and one holding U+212A KELVIN SIGN — which JavaScript turns into an ASCII k — was sent a link to the orders of the address it folded to, which it had never paid from. Found by both reviewers. SQLite folds both sides now, as the customers view does.
3. *The answer told the time it took.* For an address with paid orders the route waited on two more writes — the key that signs the orders' links, the email queued — before answering, so a stranger could tell a buyer's address by timing it, which the page's words are careful not to tell. Both run after the answer now (`ctx.waitUntil`).
4. *Every request read every paid order.* `lower(email)` had no index, so the count read the paid orders through the status index, refused requests included; D1 bills rows read, and on the Free plan stops every query for the day when they are spent — a public form whose cost grew with the shop. An index on `(lower(email), status)` bounds a request to its address's orders, and a refused request reads none. SQLite tested an `EXISTS` in a `WHERE` against each row rather than once, so the guard is a `CASE`.
5. *Expired requests were cleared fifty an hour*, with the carts' limit: past fifty requests an hour the table grew without end, and typed addresses were kept past the day. Found by both reviewers. One statement deletes them all now.
6. *The editorial theme left empty elements on a site that filled in little*: a sizes cell for a product with none, a SKU for a cart line whose size was deleted, a paragraph of links for a cart with no catalogue and no checkout, and — found by the bare-site test written for it — a footer column for a site that gave no contact. Its tests rendered only the full sample.
7. *A customer's country mixed two meanings*: an order's is where it ships, an inquiry's where the request came from. The shipping country comes first now.
8. *Tests asserted less than their names said*: the starter was not held to which product each variant belongs to, nor to the shipping rates' free-over amounts, nor to French and Spanish pages; the lookup was not shown to list shipped, delivered, refunded or oversold orders; its limits, counted inside the write, had no test of two requests at once; an order's page was drawn only while pending — in both themes, though the guide said both checkout pages were held in every state. Each has its test now. Two requests are held at the write with `holdWrites`, and a read-then-write version of the limits turns those tests red on every run.

And one the security reviewer raised that is kept, and written in `SECURITY.md`: a lookup link opens the list for a day, and the list carries each order's own link, which does not expire.

**What was not built, and why.**

- *A migration from the Next.js schema, and redirects from `/en/*`.* §9 asks for them "if any real shop data exists". None is known to this work: the Next.js version's configuration names no route or domain, and the owner has mentioned no shop that ran on it. If one did, the owner says so; the redirects would then need Mallok — its `redirect` table takes one path at a time and a plugin may not write it, and intercepting requests is the `onRequest` hook this repository does not use for pages.
- *Retiring the Next.js code* needed nothing: it was removed when the rebuild began and is kept at the tag `nextjs-final`.
- *Invoices, partial refunds and buyer accounts* stay out, by D15, D11 and D2.

**How it was verified.** 1,100 tests in workerd — 83 more than phase 2 left — and 54 project tests: the panels through Mallok's panel API with orders and inquiries made through the shop's own functions; the lookup through `SELF.fetch` from the form to the email in Mallok's queue and back through the link; the starter through Mallok's wizard endpoint, compared with the seed; and the editorial theme on its own Worker, the sample imported through its starter and every one of its pages, the home page and every list in four languages, and the cart, checkout, order and lookup pages drawn and held whole. Before the reviews, twenty-five guards were broken one at a time, and each turned a test red: four in the views, nine in the lookup, three in the starter, eight in the editorial theme, and the generated documents left stale. After them, every fix was preceded by its test failing, and twelve more were broken and turned red: the deferred email (an email sent whatever, three runs of three), the index and the refused-request guard, the four template guards, the starter's product and free-over amount, the limits made read-then-write (three runs of three), and a paid-for status left out. What a request reads is held by the `rows_read` D1 reports, locally. `npm run smoke:shop` and `npm run preview -- --check` pass for the commerce theme, and `npm run preview -- --theme editorial --check` for the editorial one: the real sample published with the Mallok CLI to a real local Worker. The editorial theme was looked at in a browser at phone and desktop widths, and its pages measured for sideways scrolling (finding 6).

**Not verified.** As in §20: no payment at Stripe, no deployment, no figure from a Cloudflare account, no email delivered — the lookup's link was seen handed to Mallok's queue. The wizard was driven through its endpoint, not clicked through in the admin. The editorial theme was not looked at with a screen reader. The index on an expression and the query plans were seen in workerd's SQLite, not on D1 itself, whose documentation neither names nor rules out an index on an expression; and how long the lookup's answer took before and after finding 3 was not measured anywhere — the fix removes the difference by construction.

## 22. What the first purchase in Stripe's test mode found (2026-11-03)

Phase 2's last exit criterion, run on the owner's Stripe sandbox. The shop was `npm run preview`, a local Worker; Stripe's events reached it through `stripe listen --latest` (Stripe CLI 1.55.3). The code is pinned to `2026-10-28.endive`, which Stripe's changelog listed that day as its latest version, so the events the listener sent were in the shape the webhook reads. Four orders, all for 50 of TI-HEX-M8-30 shipped to the United States: $240.00 and $35.00 shipping.

1. *Paid.*
   - Read back through Stripe's API, the Checkout session matched the order: test mode, $275.00 in USD, the one line at its snapshot price, one shipping option named after the zone, card and Link only, adaptive pricing off, the order's id in its metadata, and the expiry the order recorded.
   - Paid on Stripe's page with a test card. `payment_intent.succeeded` was delivered and answered 200. The order became paid; stock went from 3,000 to 2,950 with one ledger row; the cart was emptied; an `order.paid` row and a follow-up job were written.
   - The same event delivered again (`stripe events resend`) was answered 200 and took nothing.
2. *Refunded* in full from the admin's orders panel, back to stock. Stripe's refund of $275.00 succeeded first; then the order read `refunded`, stock went back to 3,000 with its ledger row, and an `order.refunded` row was written.
3. *Expired*, twice: two orders whose payment pages lapsed unpaid. Stripe's `checkout.session.expired` cancelled each (`expired`). Stock was not touched, and no email was owed to the buyer.
4. *Cancelled from the admin* while unpaid. The session was closed at Stripe first (Stripe then reported it `expired`), and only then was the order cancelled (`seller`). Stripe's expiry event that followed was answered 200 and changed nothing. The cart kept its line.

Two ticks of Mallok's scheduled handler, run by hand on the local Worker (`/cdn-cgi/handler/scheduled`), carried out the follow-ups: the buyer's confirmation, refund and cancellation were handed to Mallok, and nothing was sent for the two expiries. Mallok's email jobs then failed for want of an email provider, which a local site does not have.

**What it found.**

1. *A secret saved with white space around it refused every delivery.*
   - The signing secret had been saved with the space before it on the line `stripe listen` prints, and Mallok keeps a secret exactly as pasted. Every delivery was answered 400, as signed with another secret, and nothing in the admin said why. A shop running like that confirms no payment.
   - Seen by signing a request with the listener's secret, which was refused, and again with a space before it, which was taken.
   - The fix: neither secret can contain white space, so every reading now goes through `lib/stripe-secrets.ts`, which trims it, and a test fails when any other file reads one.
   - Its three tests went red with the trim taken away, and the one-place test went red with one raw reading put back.
   - Mallok's side is M48.
2. *`stripe listen` stops forwarding once its login lapses.*
   - Twice the listener reconnected on its own, forwarded nothing Stripe sent after that, and some time later stopped with "expired OAuth token". Neither expiry was forwarded when it happened.
   - This is Stripe's command-line tool, not the shop. A missed event is delivered again with `stripe events resend <id>`, which is how both expiries reached the shop. The README now says so.

**Not verified.**

- Not tried at Stripe:
  - Stripe Tax, which needs registrations;
  - Apple Pay and Google Pay;
  - a card that fails or asks for authentication;
  - an order in EUR or GBP;
  - an endpoint created in Stripe's dashboard rather than the CLI's forwarding.
- Not looked at here:
  - Stripe's hosted page, which the owner paid on in their own browser;
  - the order page Stripe returned them to.
- No site was deployed and no email was delivered.

## 23. What the move to `mallok@0.1.0-rc.12` changed or found (2026-11-24)

`0.1.0-rc.12` was published on 2026-11-23 under npm's `next` tag; `latest` is still rc.10. Nundar pins it exactly. Its changelog dates it 2026-11-05.

**The upgrade changed two test stubs and nothing in the shop.** `ctx.purgeTags` now resolves to `PurgeOutcome` (`{ attempted, ok, status? }`) instead of `unknown`, and `npx mallok upgrade --to 0.1.0-rc.12` refused twice, restoring rc.11, on the type check of `test/shop/variant-records.test.ts`: one stub resolved with nothing, and one resolved with whatever answer a test hands it. The first now resolves with a purge that was done. The second is cast, because it feeds answers the type does not allow on purpose: `purgeOutcome` (`lib/render-data.ts`) still reads only `attempted` and `ok` and takes anything else at its word, since a type is not a check and a purge that is not understood must not fail a save. After that the upgrade passed its own type check, tests, build and deploy dry run, and the lint, both test suites (54 project checks, 1,104 in workerd), both smoke runs and `npm run preview -- --check` for each theme passed.

**What the release brings that touches the shop:**

- A failed purge is no longer reported as a success. "Clear cached pages" answers 502 with the reason, and the last failure is shown under Settings → Advanced and in `GET /health`. Switching a plugin on or off, or changing a setting, is still not said to purge, so the order of set-up in `scripts/lib/local-shop.mjs` and the cached home page that `test/shop/helpers.ts` deletes by hand both stay.
- A purge token needs **Zone → Cache Purge → Purge**. One with only Cache Rules → Edit purges nothing and now says so. This is the operator's, when a site is deployed.
- The default language can be prefixed (`prefixDefaultLocale`, with `localePrefix(locale, ctx.site)` for a plugin). It is off by default and `site.json` leaves it off, so every address is as before. The shop's own addresses (`shopPath` in `lib/paths.ts`) leave the default language out of the path. Whether Mallok prefixes a plugin's routes on such a site has not been looked at, so a site that turns the option on has not been tried with the shop.
- Each stored page body is rendered again once, with an id on every heading. The theme tests and the smoke run passed with it.
- Two schema migrations of Mallok's run on the first request. Neither touches a `p_shop_` table.

Nothing in the list of what is not built on plugin API 2, or in the known limits of `CLAUDE.md`, was lifted by this release, apart from the honest report of a failed purge.

**The admin, looked at in a browser (2026-11-30).** rc.12 rebuilt the admin, so the shop's panels were gone through by hand on `npm run preview`, with the admin in Simplified Chinese, the language the browser asked for:

- *What works.* A variant opens in a side sheet with its values; a SKU another variant has is refused beside the field, with what was typed kept; a stock figure saves and the list shows it. A shipping zone opens the same way, and a country already in another zone is refused with that zone's name. A cart sent as a request for a quote is listed under Inquiries with its lines beneath, "Mark answered" changes its status, and its address is listed under Customers. The empty panels say so. The checkout with an empty cart, and the order lookup in German, are whole.
- *One thing of the shop's, fixed.* The admin's "add an item" leaves an empty row in a zone's countries, and a save with one was refused as "Not a country code: . Use …". The row is now said to be empty.
- *The admin speaks Chinese, and the shop does not.* The panels and their columns, the variant and zone forms, the content kinds in the sidebar and their fields are all in English, beside Mallok's own words in Chinese ("全部Inquiries"). rc.12 can take a translation of them — a plugin's `adminCatalogs` in `definePlugin` and a theme's `admin/<language>.json`; Mallok's own inquiry plugin and Atelier carry Chinese ones — though `types/worker.d.ts` does not declare `adminCatalogs` and the changelog lists both under a later release. Neither the shop nor this theme had one; both have now (below).
- *Mallok's, for the owner (M49).*
  1. A table panel with many columns widens the whole admin page instead of scrolling inside its box: at a window of 1024px the shop's inquiries made the page 1280px wide and customers 1128px, the content slid under the sidebar when it scrolled, and each row's "open" button was off the right edge.
  2. A row's checkbox and "open" button are named by the row's internal id ("打开 e1ff4754-…"), not by anything a person would recognise, such as the inquiry's number.
  3. "Add an item" in a list field does not move the focus to the new row, so what is typed next goes to the field that had it.
  4. A panel's detail sheet titles its fields from column names ("Line Count", "Created At") and prints a timestamp as stored, in ISO form.
  5. `adminCatalogs` is accepted by `definePlugin` but not in its type.

**The admin in Simplified Chinese (2026-12-01).** The shop and both themes now carry a `zh-CN` admin catalog, and an admin set to 简体中文 shows the sidebar, every shop panel, its columns, filters, badges, actions and their confirmations, the variant and zone forms, the shop's settings and secrets, the content kinds and their fields, and the theme's options in Chinese — looked at on `npm run preview`.

- *Where they are.* The shop's is `src/plugins/shop/admin/zh-CN.json`, passed as `adminCatalogs` to `definePlugin`; the field is declared for the type by a module augmentation in `src/plugins/shop/index.ts` until Mallok's type has it (M49, item 5). The commerce theme's is `src/theme/admin/zh-CN.json`, listed in its `index.ts` as `admin/zh-CN.json`; `theme.json` declares nothing for it. The editorial theme's catalog is built in its `index.ts`: the kinds, field groups and options from the commerce theme's catalog, since the two share that contract, and its own description from `src/theme-editorial/admin/zh-CN.json`. A theme's name is a proper name and is not translated, as in Mallok's own themes.
- *What holds them.* Mallok checks one direction only: `definePlugin` refuses a key that names nothing, `mallok prepare` refuses one in the theme at `src/theme` and no other (M46), and `defineTheme` refuses nothing. Nothing notices a word left out — it stays English. `test/shop/admin-catalog.test.ts` and `test/theme/admin-catalog.test.ts` ask both directions of all three catalogs, with the keys derived from the manifests as Mallok derives them (`test/admin-catalog-keys.ts`), and require every value each badge column can hold to be named, since a filter on such a column offers only the values named. They also read the words back from `GET /_mallok/api/plugins` and `GET /_mallok/api/theme`, and `test/theme-editorial/admin-catalog.test.ts` from the editorial site.
- *Words the shop's inquiries take.* Mallok's own inquiry form is 询盘; the shop's request for a quote is 询价单, so that the two panels in the sidebar are told apart.
- *What stays English, the shop's.* What a handler says is the plugin's own text, and a plugin is not told the admin's language: a record save's refusals (`lib/variant-records.ts`, `lib/shipping-records.ts` — "Another variant already has this SKU.", "Already in another zone: DE. …"), an action's refusals and reports (`lib/order-admin.ts`, `lib/inquiry-admin.ts` — "Tick the box to confirm.", "Set the Stripe secret key first: …"), a secret's check (`lib/stripe-check.ts` — "Stripe accepts this key (test)."), and the CSV export's column names. Translating them needs the admin's language in the plugin's context, or refusals given as keys a catalog can name; neither exists in rc.12.
- *Mallok's, for the owner (M50).*
  1. A `select`'s choices have no translated label (PLUGIN_API.md §7.8, THEME_FORMAT.md §10.1). The shop's are ids — `rounding` (`ending99`, `integer`), `tax_mode` (`none`, `stripe`), a variant's `status` and `stock_policy`, the themes' `calculators` (`none`, `fasteners`) — and the catalog's help says what each means. Two are English sentences shown as they are: the carrier's `Other`, and the refund's three stock choices ("Back to stock unless it has shipped", …), which the help repeats with a translation.
  2. A theme option's `help` is not a catalog key, so `home_description`'s help stays English.
  3. A plugin's card on the plugins page says where a records panel is edited by the kind's id, not its label: "在“内容”里打开任意 product".
  4. A panel's `empty` has no field in plugin.json, so its English can only be given by an `en` catalog, as Mallok's inquiry plugin gives its own. The shop's is `src/plugins/shop/admin/en.json` (below).

**The English admin's empty panels (2026-12-01).** By the owner's decision, the shop carries an `en` catalog, `src/plugins/shop/admin/en.json`, that says in English what the Chinese one says of each panel with no rows — where its rows come from — instead of Mallok's "Nothing here yet." It gives each panel's `empty` and nothing else: plugin.json stays the English, and a key the catalog gave beside one plugin.json declares would be a second English word for the same thing, which the next change to plugin.json would leave behind. `test/shop/admin-catalog.test.ts` holds it to exactly the panels' `empty` keys, and reads one back from `GET /_mallok/api/plugins` in English. Later the same week, by the owner's decision, it also names each value a badge column holds — "Awaiting payment" for `pending`, "To refund" for `to_refund` — which the English admin showed as the id; plugin.json declares the values nowhere, so this too is no second word for one it declares. Naming them also turns each such column's filter into a list of those values, as in the Chinese admin. The test holds the catalog to the empty texts and every badge value `BADGE_VALUES` lists, and no other key.

## 24. The admin as the shop's dashboard (2026-12-10)

The owner asked for the shop's admin to be a dashboard with a menu down the left: content, products, SKU management, payment settings, forms and the rest. Looked at on `npm run preview`, rc.12's admin is that already: a sidebar of the overview, the plugins' panels, the content kinds and the settings, and an overview page with the steps left to set up and a box for each panel. What the request names that it did not have:

- *An SKU list (built, below).* A variant was edited only under its product, so no page showed every SKU's stock and price together.
- *Payment settings in the menu (Mallok's, M51).* The Stripe secrets, the tax mode, the terms page, the pricing and the notification address are the shop's settings, on Settings → Plugins under the shop's card, below the inquiry plugin's.
- *The menu's grouping (Mallok's, M51).* The shop's eight panels sit in one list with the inquiry plugin's under no heading, in the order the manifests declare them.

**Every SKU in one list.** A `table` panel, `skus` (SKU 管理), lists `p_shop_variant_admin` (`migrations/0007_skus.sql`): each variant with its product's name in the default language, else the first language it has, its options, its base price spelled out, stock, minimum order, stock policy, lead time and status, searchable by SKU and product and filtered by status and stock policy. Beside a row are its prices in each currency with where each came from (`p_shop_variant_price_admin`) and its stock ledger with the order of each movement by number (`p_shop_variant_ledger_admin`). Its one action, *Set stock* (`lib/variant-admin.ts`), sets the stock of the rows ticked to one figure as a save in the product's editor does: the difference goes to the ledger, from the stock as the batch finds it, and a variant already at the figure is not touched. It reads the products to purge and writes in one batch, one round trip. The variant is still edited in full under its product: a table panel cannot open a records form, and a row cannot link to the product's editor. `test/shop/variant-admin.test.ts` holds the list, the related tables and the action; breaking the action's check of the figure, its skip of an unchanged variant or its purge each turns a test red.

- *Mallok's, for the owner (M51).*
  1. A panel cannot say where it goes in the sidebar: no heading to group under, no position, no icon. The shop's selling panels (orders, refused payments, customers, sales) and its catalogue (SKUs, shipping zones) cannot be told apart from each other or from the inquiry plugin's, and a seller asked for them grouped.
  2. A plugin's settings and secrets have no page of their own in the sidebar: they are on Settings → Plugins, every plugin's on one page. A settings group a manifest declares (`group`: "Orders", "Pricing", …) could be a page; the shop's Stripe secrets and tax mode are the "payment settings" a seller looks for.
  3. A table panel's row cannot link to the content it belongs to. A variant listed under SKUs names its product, and opening that product's editor, where the variant is edited in full, is a search under Content.
  4. The overview has a box for each panel but none for a panel's own figures: a count of variants out of stock, say, would need a panel that says what to count.
