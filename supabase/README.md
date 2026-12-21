# Plants of Place preorder backend

## Version 4 release requirements

This document describes the intended deployment and the checks needed before
enabling it. It is not a record of a live release. The
[storefront guide](../ONLINE-CHECKOUT.md) includes the earlier release history.

`plant-commerce` provides the approved catalogue and creates Stripe-hosted
Checkout Sessions. `plant-checkout-webhook` records paid preorders in the
Counter Supabase project. An online preorder leaves on-hand quantities and
in-person sales unchanged. Counter-only plant enquiries use a separate listing
feed and cannot create new offers through this API.

### Prices and rounding

Use integer AUD cents. All customer prices include GST. Single-unit amounts
below are useful for checking a single charge.

| Charge | Net cents | GST cents | Customer cents |
| --- | ---: | ---: | ---: |
| Tubestock | 400 | 40 | **440** |
| 14 cm pot | 2000 | 200 | **2200** |
| Tubestock postage per posted cart | 1268 | 127 | **1395** |

The 680 offers keep the existing IDs for the 340 approved taxa. Each cart
contains 1–99 distinct variants, each with quantity 1–100. Duplicate IDs are
rejected. The API sorts variants by ID. Tubestock may be collected at Auburn
or posted within Australia. Any 14 cm pot makes the entire cart collection only.
Postage uses a single inclusive line. Do not add a second shipping option,
enable automatic tax or apply discounts.

For each plant line, multiply the **gross** unit price by quantity first.
The database calculates GST using the selected rounding method.

| `STRIPE_GST_ROUNDING` | SQL setting | GST included in the order |
| --- | --- | --- |
| `line` (default) | `p_round_per_order=false` | Sum `round(line gross / 11)` for each extended line and add 127 cents for postage if applicable. |
| `order` | `p_round_per_order=true` | Round the complete gross total including postage divided by 11 once. |

In order mode, allocate the postage tax first. Each plant line receives the
difference between GST on the running gross total and the tax already
allocated. Deterministic item-ID order keeps the allocations reproducible.
Net amounts equal the gross amounts less the allocated tax. The per-unit
`taxCents`, `basePriceCents` and `unit_gst_cents` fields are informational.
Summing those rounded unit figures can produce an incorrect order total.

Keep the current rounding setting. Both methods agree for version 4 prices.
Two tubestock plants collected together cost $8.80 including $0.80 GST.
Three tubes plus postage cost $27.15 including $2.47 GST. Three tubes and two
pots cost $57.20 collected, including $5.20 GST. The site must refuse a
mismatched Checkout Session before redirecting the buyer.

## Configuration and rate verification

Use Supabase Edge Function Secrets. Keep credentials, webhook secrets, session
IDs and keys out of documentation, browser code and logs.

| Setting | Purpose |
| --- | --- |
| `STRIPE_LIVE_MODE` | Explicit `true` or `false` for the normal routes. |
| `STRIPE_TEST_API_KEY` and `STRIPE_LIVE_API_KEY` | Restricted keys for the matching mode, with Checkout Sessions read/write and Tax Rates read. Verify inline price and product permissions in the sandbox. |
| `STRIPE_TEST_WEBHOOK_SECRET` and `STRIPE_LIVE_WEBHOOK_SECRET` | Separate signing secrets for the respective endpoints and modes. |
| `STRIPE_TEST_GST_TAX_RATE_ID` and `STRIPE_LIVE_GST_TAX_RATE_ID` | Prefer the verified inclusive manual rate for each mode. |
| `TAX_MODE` | Prefer `au_gst_inclusive`. The earlier `au_gst_exclusive` value is accepted for migration compatibility. Both require an inclusive rate for new orders. |
| `STRIPE_GST_ROUNDING` | Use `line` or `order` as verified above. Omission selects `line`. This setting is shared by the functions. |
| `SITE_URL` | `https://plantsofplace.com` for the canonical Pages host. |
| `RATE_LIMIT_SALT` | Random server-only salt of at least 32 characters. |
| `COMMERCE_ENABLED` | Enables new checkout on the normal route when configuration is valid. |
| `COMMERCE_TEST_ENABLED` | Independent enablement for isolated test checkout. Leave off outside sandbox checks. |
| `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` | Supplied by the Edge runtime. Keep service access on the server. |

Normal routes support the older `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET` and
`STRIPE_GST_TAX_RATE_ID` as fallbacks when the corresponding mode-specific
setting is absent. A malformed explicit key prevents enablement.
`plant-commerce-test` and `plant-checkout-webhook-test` force test mode,
use only `STRIPE_TEST_*` credentials and have separate rate-limit buckets.
They share the private database. Test orders have `stripe_livemode=false` and
stay out of Counter's live queue.

The rate resolver retrieves the configured ID from the selected merchant.
A valid inclusive rate must be active, in the correct mode, belong to
`country=AU`, have `display_name=GST`, `percentage=10`, `inclusive=true` and
`tax_type=gst` or the manual Dashboard value `null`. It must be the requested
TaxRate object. If the configured rate is an earlier exclusive Australian
10% GST rate, the resolver checks its mode and identity, then searches the
same account for an active, matching inclusive rate. It selects the first
eligible rate from the returned list of up to 100 candidates. Keep the older
rate intact for historical sessions. The checkout path retrieves and validates
the selected rate again before creating an order. With no valid inclusive
rate, checkout stops. Never fall back to exclusive tax or automatic tax.

`GET /functions/v1/plant-gst-readiness` uses JWT verification and performs a
read-only check of the normal route's configuration and rate. Its
`inclusive` result can be `disabled`, `missing`, `unavailable` or `ready`.
A running worker can retain a result for up to 60 seconds. A ready result
does not verify rounding, session creation, signing or settlement. An enabled
catalogue response alone does not establish rate availability.

## Migration and order history

Apply the Counter identity schema before these migrations in timestamp order.

| Migration | Scope |
| --- | --- |
| `20261208205753_plant_online_preorders.sql` | Version 1 single-item `plant_online_orders`, event deduplication and quotas. |
| `20261209012802_plant_cart_orders.sql` | Version 2 `plant_cart_orders`, immutable cart lines and cart event handling. |
| `20261219081500_plant_inclusive_cart.sql` | Extends the permitted cart tax modes and adds the service-only `plant_begin_inclusive_cart_order` RPC for version 3. |
| `20261221081000_plant_cart_pricing_v4.sql` | Adds the nullable `pricing_version` marker and service-only `plant_begin_inclusive_cart_order_v4` RPC. |

The new migration preserves existing tables, legacy RPCs, defaults, payment
events and generated fields. New carts set `pricing_version=4` and
`tax_mode=au_gst_inclusive`. Earlier carts keep a null version marker.
Their tax mode identifies version 2 (exclusive) or version 3 (inclusive).
Version 3 sessions keep the previous $4 and $20 plant prices. All versions
share a request-ID lock and the existing cart quotas. A version 4 request
cannot claim an ID used by an earlier order. A retry must match the original
lines, fulfilment, mode, verified rate and rounding method.

For versions 3 and 4, `line_items` stores the item ID, exact name, size, quantity,
**gross** `unit_price_cents`, informational `unit_gst_cents`, net
`subtotal_cents`, allocated `tax_cents`, gross `total_cents` and
`round_per_order`. Version 2 stored the unit price **before** GST.
Use stored totals for reports and confirmations. Header amounts include
postage once. The existing `shipping_cents` column keeps the net 1268 cents
for posted orders and the generated `shipping_gst_cents` remains 127.
The Stripe postage line uses 1395 cents gross.

Order and event tables use row-level security. Anonymous callers have no
direct table or payment-RPC access. Authorised stewards can read orders.
Only the service role may call the payment RPCs. Refunds and fulfilment
changes are outside the read-only preorder queue.

## Public API and retry behaviour

`GET /plant-commerce?plant=<exact scientific name>` returns `pricingVersion: 4`,
`enabled`, `offers` and, when enabled, `postageCents: 1395`,
`postageBaseCents: 1268` and `postageTaxCents: 127`. Disabled responses have
no offers and null postage. The server resolves item IDs and prices from the
approved offers. Customers do not need a staff login.

`POST /plant-commerce` requires a JSON body like the following. Use a real
offer ID and a unique UUID v4 per new request.

```json
{
  "pricingVersion": 4,
  "items": [{ "itemId": "pop-74d8b171e9cab7736889f349", "quantity": 2 }],
  "fulfilment": "pickup",
  "requestId": "12345678-1234-4567-89ab-123456789012"
}
```

The single-item shape also requires `pricingVersion: 4`. Missing or earlier
versions receive `409 prices_changed`. Unavailable variants and conflicting
requests return 409. Invalid input returns 400 and disabled checkout returns
503. A successful response contains only the validated Stripe Checkout URL.
The redirect must be HTTPS on `checkout.stripe.com` under `/c/pay/` or `/g/pay/`.

Keep the same request ID on an unchanged retry. SQL hashes the canonical cart,
and Stripe creation uses the order-specific idempotency key. An unattached
request older than 23 hours cannot create a new session on retry. Expired
sessions require a new explicit checkout. If an earlier checkout might have
been paid, check the Stripe receipt first.

## Payment and signature verification

Register separate Stripe snapshot webhook endpoints using the pinned API
version `2026-11-18.endive`. The normal path is
`/functions/v1/plant-checkout-webhook` and the isolated path is
`/functions/v1/plant-checkout-webhook-test`. Register these four events.

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `checkout.session.expired`

Public checkout and Stripe webhook routes use `verify_jwt=false` as specified
in `config.toml`. The webhook verifies the original request body and
`Stripe-Signature` with the matching endpoint secret and rejects wrong-mode
events. It retrieves the current Checkout Session and checks application,
order ID, session ID, mode, AUD currency, discount, shipping, subtotal, GST
and total against the stored order. Unversioned single-item events use the
historical item identity. Version 2, 3 and 4 carts require matching
`order_version` and `cart_hash`. Unknown versions are rejected.

Versions 3 and 4 use inclusive Stripe prices. The session `amount_subtotal` and
`amount_total` must both match stored gross cents. Earlier exclusive sessions
use the stored net subtotal for `amount_subtotal`. For all versions the event
handler passes net cents as `amount_total - total_details.amount_tax`.
Posted paid orders also need an Australian shipping address. Only verified
`payment_status=paid` can record a payment. Duplicate events are idempotent,
and an expiry or failure cannot downgrade a paid order. Keep webhook handling
available for all earlier versions when new checkout is paused.

The confirmation page uses `POST /plant-commerce?return=1` with only
`sessionId`. It checks the session ID and mode against stored orders.
A paid response contains `requestId`, `fulfilment`, `totalCents`, `taxCents`
and item names, sizes and quantities. Other outcomes disclose only status.
This lookup cannot mark a payment or initiate fulfilment. Never estimate GST
from the current catalogue for an earlier payment.

## Verification before release

Run from the repository root.

```sh
node supabase/scripts/build-offers.mjs
node --test tests/*.test.cjs
npm ci --prefix supabase/tests
node --test supabase/tests/*.test.mjs
deno check --config supabase/functions/deno.json supabase/functions/plant-commerce/index.ts supabase/functions/plant-checkout-webhook/index.ts supabase/functions/plant-commerce-test/index.ts supabase/functions/plant-checkout-webhook-test/index.ts supabase/functions/plant-gst-readiness/index.ts
deno test --config supabase/functions/deno.json supabase/tests/stripe-signature.test.ts
```

Deploy the isolated webhook before checkout and confirm one posted
cart and one mixed collection cart in the sandbox. Check that a stale client
cannot open a payment, an unchanged retry reuses its session, a signed
payment creates a single paid order and a duplicate event leaves it unchanged.
Verify the return page while pending, after payment and on cancellation. Check
that mismatched totals block redirect and a bad signature cannot change an
order. Confirm Counter's live queue excludes sandbox orders. Disable new
sandbox sessions afterwards. Record the result before coordinating the new
release. Deploy the compatible live webhook before the live checkout and
publish the version 4 website last. Keep webhook support for all versions
through any rollback so pending payments can still settle.

See [manual tax rates](https://docs.stripe.com/tax/tax-rates),
[TaxRate fields](https://docs.stripe.com/api/tax_rates/object),
[Checkout Sessions](https://docs.stripe.com/api/checkout/sessions/create)
and [webhook verification](https://docs.stripe.com/webhooks).
