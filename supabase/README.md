# Plants of Place preorder backend

Two public Edge Functions power the catalogue. `plant-commerce` serves trusted offers and creates Stripe-hosted Checkout Sessions. `plant-checkout-webhook` verifies Stripe signatures and records paid preorders privately in the existing Counter Supabase project. Neither function decrements stock or inserts in-person sales.

## Confirmed pricing

All amounts are AUD cents. Base prices are **exclusive of 10% GST**.

| Charge | Base | GST | Customer price |
| --- | ---: | ---: | ---: |
| Tubestock, each | 400 | 40 | 440 |
| 14 cm pot, each | 2000 | 200 | 2200 |
| Tubestock postage, once per checkout | 1695 | 170 | 1865 |

Tubestock supports postage within Australia or Auburn collection. The 14 cm format supports Auburn collection only. All 340 catalogue taxa support preorder; no stock availability is implied. One checkout contains one species/format and quantity 1–100. Three posted tubes total $31.85, including $2.90 GST. Two collected 14 cm pots total $44.00, including $4.00 GST.

The server sends the base amounts to Stripe with a fixed exclusive 10% GST TaxRate on **every** line. Postage is a second taxed line item rather than an untaxed shipping option. Checkout and its receipt therefore identify GST separately. Rounding the $1.695 postage GST once to $1.70 produces $18.65 postage. Automatic Tax and discounts are not enabled.

## Configuration before enabling

Keep `COMMERCE_ENABLED=false` until the migration, secrets, registered webhook and sandbox checkout have been verified. Actual values belong in Supabase Edge Function Secrets, not source control. See `.env.example`.

- `STRIPE_TEST_API_KEY` and `STRIPE_LIVE_API_KEY`: prefer a restricted key with Checkout Sessions read/write and Tax Rates read. Verify any inline Product/Price permission requirements in a separate sandbox before launch.
- `STRIPE_LIVE_MODE`: `false` for sandbox, explicitly `true` for production. Key and TaxRate modes must match. Counter's paid queue filters live orders only.
- `STRIPE_TEST_WEBHOOK_SECRET` and `STRIPE_LIVE_WEBHOOK_SECRET`: signing secrets for this exact endpoint and Stripe environment.
- `STRIPE_TEST_GST_TAX_RATE_ID` and `STRIPE_LIVE_GST_TAX_RATE_ID`: an existing manual TaxRate configured with `display_name=GST`, `country=AU`, `tax_type=gst` (or `null` for a manual Dashboard rate), `percentage=10`, `inclusive=false`, and `active=true`. Provision a separate rate in sandbox and live mode. The backend retrieves and verifies it before creating an order.
- `TAX_MODE=au_gst_exclusive`.
- `RATE_LIMIT_SALT`: a random secret of at least 32 characters.
- `SITE_URL=https://plantsofplace.com` (the `www` hostname is also permitted).
- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: provided by Supabase Edge runtime. Never expose the service key to the website.

`STRIPE_LIVE_MODE` selects the complete test or live configuration without replacing stored credentials. The selected mode’s API key must match that mode. The legacy `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_GST_TAX_RATE_ID` are fallback-only when the respective mode-specific setting is absent. A wrong-mode explicit key fails closed instead of falling back. Keep both environments’ webhook secrets and tax rates separate.

Provisioning a manual TaxRate does not register the business with the ATO or configure Stripe Tax registrations. This implementation applies the user's confirmed fixed GST treatment to Australian delivery/collection. It does not alter account Tax Settings or activate automatic tax.

The migration requires the existing Counter `public.is_steward()` function. `plant_online_orders`, event deduplication and rate-limit tables all have RLS. Anonymous users receive no table/RPC permissions. Authorised stewards can read orders; only the service role can write or run payment RPCs. `unit_price_cents` and `shipping_cents` are the base amounts; generated GST, subtotal and `total_cents` retain the exact charged breakdown.

Register a **snapshot** webhook for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` and `checkout.session.expired` at:

`https://<project-ref>.supabase.co/functions/v1/plant-checkout-webhook`

Use API version `2026-11-18.endive`. A signature-verified event must also match the stored order, currency, Stripe mode, subtotal, GST and total. Only `payment_status=paid` marks the order paid. Events are applied transactionally once; a later unpaid/expired event cannot undo payment. The success URL alone never confirms payment.

## Public API

`GET /plant-commerce?plant=<exact scientific name>` returns `{enabled, offers, postageCents:1865, postageBaseCents:1695, postageTaxCents:170}`. Each offer contains a stable `pop-<24 hex characters>` ID, exact scientific name, size, gross `priceCents`, `basePriceCents`, `taxCents`, permitted fulfilment modes, and `preorder:true`. Disabled configuration returns no offers.

`POST /plant-commerce` accepts only `{itemId,quantity,fulfilment,requestId}`. `requestId` is a UUID v4 reused for retries of the same purchase. It returns only `{url}` for the current hosted Stripe session. Prices and URLs supplied by a browser are rejected. An expired/finished request needs a new request ID.

Order creation has durable per-client and global limits; client network addresses are salted and hashed. Configure gateway limits as well. Order IDs and Stripe idempotency keys prevent duplicate sessions, including retry after a lost response. Requests older than 23 hours cannot create a replacement session using a potentially expired Stripe idempotency key.

## Local verification

```sh
node supabase/scripts/build-offers.mjs
npm ci --prefix supabase/tests
node --test supabase/tests/*.test.mjs
deno check --config supabase/functions/deno.json supabase/functions/plant-commerce/index.ts supabase/functions/plant-checkout-webhook/index.ts
deno test --config supabase/functions/deno.json supabase/tests/stripe-signature.test.ts
```

Tests use an isolated PGlite PostgreSQL instance and mocked Checkout sessions. The cryptographic test uses the real pinned Stripe SDK without calling its API. Hosted sandbox checkout and signed webhook verification passed on 9 December 2026 for posted tubestock and collected pots, including exact GST totals. Live credentials successfully created an unpaid checkout. Refunds and fulfilment updates are outside this initial read-only preorder queue.

References: [Stripe manual TaxRates](https://docs.stripe.com/tax/tax-rates), [TaxRate creation](https://docs.stripe.com/api/tax_rates/create), [Checkout Session creation](https://docs.stripe.com/api/checkout/sessions/create), [Stripe webhook verification](https://docs.stripe.com/webhooks), [Supabase Stripe webhooks](https://supabase.com/docs/guides/functions/examples/stripe-webhooks).
