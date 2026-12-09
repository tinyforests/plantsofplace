# Plants of Place preorder backend

`plant-commerce` serves trusted offers and creates Stripe-hosted cart Checkout Sessions. `plant-checkout-webhook` verifies Stripe signatures and records paid preorders privately in Counter's Supabase project. Neither function decrements stock or inserts in-person sales. The cart migration and matching functions were deployed together on 9 December 2026; future schema and runtime changes still require a coordinated deployment.

## Pricing and carts

All amounts are AUD cents. Plant base prices are exclusive of 10% GST. The confirmed postage price is **$13.95 including GST**, charged once per new checkout.

| Charge | Base | GST | Customer price |
| --- | ---: | ---: | ---: |
| Tubestock, each | 400 | 40 | 440 |
| 14 cm pot, each | 2000 | 200 | 2200 |
| Tubestock postage, once per cart | 1268 | 127 | 1395 |

All 340 exact catalogue taxa support preorder in both formats. A cart accepts 1–99 distinct variants, each quantity 1–100. Duplicate IDs are rejected; valid lines are sorted by ID for idempotency. A cart containing any 14 cm pot must collect from Auburn. A tubestock-only cart can collect or post within Australia. Ninety-nine plant lines leave one line for postage within Stripe's 100-line payment limit.

Five tubestock plants across two species cost $35.95 posted (base $32.68, GST $3.27). Three tubes and two pots cost $57.20 collected (GST $5.20). The server attaches the configured exclusive 10% GST TaxRate to every plant and the single postage line. Postage GST rounds from $1.268 to $1.27. Automatic Tax, discounts and separate shipping options are not enabled.

## Configuration

Actual values belong in Supabase Edge Function Secrets, never source control. `.env.example` lists names only.

- `STRIPE_TEST_API_KEY` / `STRIPE_LIVE_API_KEY`: restricted keys with Checkout Sessions read/write and Tax Rates read. Inline Product/Price permissions must be verified in sandbox.
- `STRIPE_TEST_WEBHOOK_SECRET` / `STRIPE_LIVE_WEBHOOK_SECRET`: signing secrets for the respective endpoint and environment.
- `STRIPE_TEST_GST_TAX_RATE_ID` / `STRIPE_LIVE_GST_TAX_RATE_ID`: active manual rates with `country=AU`, `display_name=GST`, `percentage=10`, `inclusive=false`, and `tax_type=gst` or documented `null` for Dashboard-created rates. Other explicit tax types are rejected. Mode must match the key.
- `STRIPE_LIVE_MODE`: explicitly `true` or `false` for the normal production routes.
- `COMMERCE_ENABLED`: normal route enablement; leave off until deployment verification passes.
- `COMMERCE_TEST_ENABLED`: independent enablement for the separate test routes, default false.
- `TAX_MODE=au_gst_exclusive`, `SITE_URL=https://plantsofplace.com`, and a random `RATE_LIMIT_SALT` of at least 32 characters.
- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: supplied by the Edge runtime; never expose the service key in the website.

The selected mode's key must match its mode. Normal routes permit legacy `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`, and `STRIPE_GST_TAX_RATE_ID` only as fallback when the corresponding mode-specific setting is absent. An invalid explicit key never falls back.

### Separate sandbox endpoints

`plant-commerce-test` and `plant-checkout-webhook-test` explicitly force test mode, select only `STRIPE_TEST_*` settings and ignore production enablement. Test routes never fall back to generic or live keys. They use the same private database but mark every order `stripe_livemode=false`; Counter's paid queue filters for live orders. Test rate-limit buckets are separate from live buckets.

Register the test signing secret for `https://<project-ref>.supabase.co/functions/v1/plant-checkout-webhook-test`. Do not reuse a secret belonging to a different endpoint. Set `COMMERCE_TEST_ENABLED=true` only for sandbox testing, without changing `STRIPE_LIVE_MODE` or `COMMERCE_ENABLED`. The normal live webhook remains at `/functions/v1/plant-checkout-webhook`.

Both webhook endpoints use API version `2026-11-18.endive` and **snapshot** events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. Only an actual `payment_status=paid` can mark an order paid. Disabling new checkout does not disable processing correctly signed existing payments.

Release checkpoint, 9 December 2026: the cart migration is applied. Production checkout is active at function version 14 and its webhook at version 10; dedicated test functions are version 1. Sandbox posted and mixed-pickup carts were paid at $35.95 and $57.20 respectively, each independently verified in SQL with test mode and one signed webhook. A live $35.95 session was verified open/unpaid; no live verification payment was submitted. `COMMERCE_TEST_ENABLED=false` now disables new sandbox checkout, while the dedicated test webhook remains active for signed events from existing sessions. Production GET remains enabled with `postageCents:1395`. The published frontend assets match reviewed Plants PR 6. Full release evidence is recorded in [ONLINE-CHECKOUT.md](../ONLINE-CHECKOUT.md).

## Private order schema and compatibility

New requests, including the legacy single-item HTTP payload, create version 2 rows in `plant_cart_orders`. Each immutable `line_items` JSONB snapshot contains `item_id`, exact `scientific_name`, `plant_size`, `quantity`, `unit_price_cents`, `unit_gst_cents`, `subtotal_cents`, `tax_cents`, and gross `total_cents`. Header subtotal/tax/total include postage once. `shipping_cents` is the base amount; `shipping_gst_cents` is generated. Payment status, contact/shipping data and timestamps use the same names as the historical table.

SQL derives all prices from plant size, canonicalises lines and calculates `cart_hash`. Stripe metadata contains `application`, `order_version=2`, `order_id` and `cart_hash`. A verified event retrieves current Stripe session state and must match order version, identity, hash, mode, AUD currency, subtotal, GST and total. `plant_cart_checkout_events` deduplicates the transaction; paid status and its snapshots cannot be downgraded by later failure/expiry events.

Historical `plant_online_orders`, their original $18.65 postage and original unversioned webhooks remain supported. No historical amount is rewritten. Repeating a request ID from the historical table returns that original order only for exactly matching contents; mismatches conflict. An insert guard prevents an old Edge instance from creating a second historical order after version 2 has claimed the request ID. New and old versions share a request advisory lock.

All order/event tables use RLS. Anonymous callers have no table or payment-RPC permissions. Authorised stewards can SELECT orders only. Payment RPCs are SECURITY INVOKER and service-role-only. Counter stock and in-person sales are unchanged. Refund and fulfilment mutations remain outside this read-only queue.

## Public API

`GET /plant-commerce?plant=<exact scientific name>` returns `{enabled,offers,postageCents:1395,postageBaseCents:1268,postageTaxCents:127}`. Offers retain stable `pop-<24 hex>` IDs, exact names, size, gross/base/GST prices, fulfilment modes, and `preorder:true`. Disabled responses have no offers and null postage.

`POST /plant-commerce` accepts only `{items:[{itemId,quantity}],fulfilment,requestId}`. It also accepts the old `{itemId,quantity,fulfilment,requestId}` shape for compatibility. IDs, scientific labels and prices are resolved from the server catalogue. `requestId` is a UUID v4 reused for retries of the same canonical cart and fulfilment. The response is only `{url}` for the current Stripe-hosted session. Invalid input returns 400; unavailable fulfilment or conflicting requests return 409; disabled service returns 503.

Persistent per-client and global quotas bound new session creation. Network addresses are salted/hashed. Order IDs and Stripe idempotency keys cover concurrent and lost-response retries. An unbound request older than 23 hours cannot recreate a session under a potentially expired Stripe idempotency key. Checkout URLs must use HTTPS on `checkout.stripe.com` with an observed `/c/pay/` or `/g/pay/` session route; success-return URLs never prove payment.

## Local verification

```sh
node supabase/scripts/build-offers.mjs
npm ci --prefix supabase/tests
node --test supabase/tests/*.test.mjs
deno check --config supabase/functions/deno.json supabase/functions/plant-commerce/index.ts supabase/functions/plant-checkout-webhook/index.ts supabase/functions/plant-commerce-test/index.ts supabase/functions/plant-checkout-webhook-test/index.ts
deno test --config supabase/functions/deno.json supabase/tests/stripe-signature.test.ts
```

Tests exercise isolated PGlite migrations, permissions, hash/amount validation, historical compatibility and duplicate events. The real frontend controller runs through mocked payment adapters with actual 680 offers. Real Stripe SDK tests verify cryptographic signatures and cart parameter serialization without making API calls. The deployed cart release also passed separate hosted sandbox payment and signed webhook verification. Repeat those checks with isolated test functions for future payment changes before updating production.

References: [manual TaxRates](https://docs.stripe.com/tax/tax-rates), [nullable TaxRate type](https://docs.stripe.com/api/tax_rates/object), [Checkout line limit](https://docs.stripe.com/api/checkout/sessions/create), [Stripe webhook verification](https://docs.stripe.com/webhooks), [Supabase Stripe webhooks](https://supabase.com/docs/guides/functions/examples/stripe-webhooks).
