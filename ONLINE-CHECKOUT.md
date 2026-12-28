# Online plant purchases

## Version 4 pricing

This is the release plan for GST-inclusive plant preorders. The figures below
are the acceptance criteria for version 4. The dated deployment records at the
end refer to earlier versions.

All amounts are in Australian dollars. The price shown to the customer already
includes 10% GST. The following breakdowns apply to each charge on its own.

| Charge | Before GST | GST included | Customer pays |
| --- | ---: | ---: | ---: |
| Tubestock | $4.00 | $0.40 | **$4.40** |
| 14 cm pot | $20.00 | $2.00 | **$22.00** |
| Tubestock postage per order | $12.68 | $1.27 | **$13.95** |

All 340 approved taxa have two preorder sizes. The catalogue preserves the
scientific names and qualifiers from FMEG. An email link opens
`https://plantsofplace.com/catalogue.html?plant=<encoded scientificName>`.
An unknown name shows a no-match message. Additional studio listings from
Counter use the prices and availability supplied by Counter and offer enquiries
until approved for preorders. Online preorders leave studio stock unchanged.

A cart supports 1–99 distinct plant and size combinations, each with a quantity
of 1–100. Repeated additions of the same variant combine. Any 14 cm pot makes
the whole order collection only at 140 Auburn Road, Hawthorn (Counter studio
`hawthorn`). Tubestock-only orders can be collected or posted within Australia.
Postage applies once per posted order. We confirm availability and timing
after ordering. Once tubestock is ready, we dispatch within 2–5 business days.
See the [collection, delivery and returns policy](https://plantsofplace.com/ordering/).

### Totals to verify

| Cart | Fulfilment | Total including GST |
| --- | --- | ---: |
| One tubestock plant | Collection | $4.40 |
| One 14 cm pot | Collection | $22.00 |
| Three tubestock plants | Postage | $27.15 |
| Five tubestock plants across two species | Postage | $35.95 |
| Three tubestock plants and two 14 cm pots | Collection | $57.20 |
| Two 14 cm pots | Collection | $44.00 |

Stripe Checkout uses an active Australian manual GST rate with
`inclusive=true` on every line, including postage. Keep automatic tax,
additional shipping charges and discounts off. The browser shows “Includes GST”.
The confirmation page uses the GST recorded for the paid order.

Keep the existing `STRIPE_GST_ROUNDING` setting. With version 4 prices,
rounding by line and rounding by order agree. Two tubestock plants collected
together cost $8.80 including $0.80 GST. Three posted plants cost $27.15
including $2.47 GST. Existing Stripe sessions for version 3 keep their
original $4.00 and $20.00 prices and the GST recorded against that cart.
The [backend notes](supabase/README.md) describe the stored amounts and
validation rules.

## Cart and confirmation behaviour

- The catalogue fetches prices from `plant-commerce`. Version 4 requires
  `pricingVersion: 4` in the offers response and every checkout request.
  The browser rechecks every saved plant and price before continuing. A stale
  request receives `409 prices_changed`. Refresh the catalogue and review the cart.
- Saved selections use current prices. If an older checkout may already have
  taken payment, check the Stripe receipt before starting a new order. The site
  keeps the earlier cart for review and prevents reuse of its payment request.
  An unchanged version 4 cart reuses its request ID on a retry.
- Customers can order without a Counter account. Only the signed Stripe webhook
  can record payment. A session ID or browser return alone cannot mark an order paid.
- Successful Checkout redirects to
  `thank-you.html?session_id={CHECKOUT_SESSION_ID}`. This page checks the
  order through a read-only status lookup. A paid result shows quantities,
  sizes, the recorded total and valid recorded GST. Missing or malformed GST
  is omitted. The page clears a saved cart only when the paid request ID matches.
  Cancellation returns to the catalogue. An unconfirmed return asks customers
  to check their Stripe receipt before paying again.
- The lookup excludes contact details, shipping address and internal order and
  payment IDs. Keep the page `noindex` and `no-referrer`. Treat the Checkout
  Session ID as private.

## Coordinated release

These steps describe deployment and verification. Record the actual outcome
separately, including the tested rounding mode, signed webhook result and
deployed revisions.

1. Confirm all three existing preorder migrations in project
   `etusezzqkjvbyackadag`. Apply only the new migration
   `supabase/migrations/20261221081000_plant_cart_pricing_v4.sql`. Leave
   older order functions in place. Existing orders keep their original prices.
2. Review the [backend configuration](supabase/README.md). Keep keys in
   Supabase Edge Function Secrets. Use separate test and live credentials and
   verify the inclusive 10% Australian GST rate in the correct account.
   `TAX_MODE=au_gst_inclusive` is preferred. The previous configuration can
   remain during transition only if a matching inclusive rate can be resolved.
   A missing or invalid rate must prevent a new checkout.
3. Update the test webhook before the test checkout. Verify totals for
   posted and collected carts, rejected posted pots, stale requests, duplicate
   submissions, a delayed signed event, and a cancelled return. Confirm paid
   sandbox orders stay outside Counter's live queue. Keep the production route
   in its own mode throughout. Disable new test checkouts after verification.
4. Regenerate offers with `node supabase/scripts/build-offers.mjs`. Run
   `node scripts/build-seo-pages.cjs` from a clean checkout and review generated
   plant pages, search metadata and image credits. Refresh catalogue asset
   hashes with `node scripts/version-catalogue-assets.cjs`. Refresh the three
   local asset hashes on `thank-you.html` separately when they change.
   Run `node --test tests/*.test.cjs` and the backend suite. Check 375 px and
   desktop widths, plant links, both size controls and a restored mixed cart.
5. Deploy `plant-checkout-webhook` with support for versions 1–4 before
   `plant-commerce`. Then publish the version 4 catalogue. Until the new
   catalogue loads, older checkout requests receive `409 prices_changed`.
   Keep the updated webhook active even if the storefront is rolled back.
   Check the live endpoint's version, offered prices and postage, then verify
   the catalogue, cart and hosted Stripe totals without submitting a live payment.
6. Preserve the GitHub Pages `main` branch source at the repository root and
   the `plantsofplace.com` CNAME. Keep `SITE_URL=https://plantsofplace.com`,
   email links, browser origins and Stripe return URLs on the canonical host.
   The `.com.au` forwarder may lose paths or queries. Existing FMEG email
   links use the same scientific names and need no pricing changes.

If the amount, GST or rate does not match, pause new checkout with
`COMMERCE_ENABLED=false`. Preserve pending sessions, payment events and order
history. Investigate the configured mode and server checks before reopening.

## Earlier releases and evidence

The following records are historical. They do not establish that version 4 has
been deployed or tested against Stripe.

### Single-item preorders, 9 December 2026

The identity and single-item preorder migrations were applied to
`etusezzqkjvbyackadag`. Hosted sandbox payments covered three tubes posted for
$31.85 including $2.90 GST and two pots collected for $44.00 including $4.00
GST. Each signed webhook produced one paid test order. Identical retries
returned the same session. Invalid prices, excessive quantities and posted pots
were rejected. The historical postage charge was $18.65.

The original live smoke check showed a 14 cm pot at $20 plus $2 GST, collection
only. Cancellation returned to the catalogue. The two live verification
sessions were left unpaid. No live customer payment or test email was submitted.

### Cart preorders, 9 December 2026

- [Plants PR 6](https://github.com/tinyforests/plantsofplace/pull/6) merged at
  `72a6b06df35c5ac963c88c483cca4fdade11f95d`. GitHub Pages built the reviewed
  Themeda route, assets and 340-taxon catalogue. The cart migration was applied.
  The recorded function versions were 14 for checkout, 10 for its webhook and
  1 for each isolated test route.
- Version 2 used exclusive plant prices with 10% GST added at payment and
  $13.95 gross postage. Five tubes across two species posted for $35.95
  including $3.27 GST. Three tubes and two pots collected cost $57.20 including
  $5.20 GST. Both sandbox orders were verified in SQL with one signed webhook
  each and `stripe_livemode=false`. An unpaid live session displayed a $32.68
  subtotal, $3.27 GST and $35.95 total. No live verification payment was made.
- The earlier release restored `COMMERCE_TEST_ENABLED=false` after verification
  while keeping the dedicated test webhook available for existing sessions.
  [Counter PR 6](https://github.com/tinyforests/gs-counter/pull/6) merged at
  `d153fad6dcc8b2a5cd3c64fb9ae91e8a6343e88b` to display paid cart lines and
  historical orders. Earlier totals and postage remain attached to those orders.
- FMEG's Apps Script sender moved to immutable version 9 after browser checks.
  PR 13 merged at `40e79273c574fdb0da12ac9c7e9a9cec2428f339`. Preserve its
  deployment URL, execution identity and access settings. Version 8 predates
  purchase links. GitHub Pages does not deploy that sender.
- The original Stripe implementation guide was `iguide_61VtspV72tUZDFfXu41HkmfFdSmGl`.
  See [Checkout fulfilment](https://docs.stripe.com/checkout/fulfillment)
  and [manual tax rates](https://docs.stripe.com/payments/checkout/use-manual-tax-rates).

## 27 December 2026 — Supplier-backed catalogue

227 current supplier-matched plant names, 270 preorder size options. Greenlink
tubestock $4.40, Plantmark 14 cm $22 and Kuranga 14 cm $33, all including GST.
All are preorders subject to sourcing, including pot-size confirmation. Where
both 14 cm suppliers list the same taxon, Plantmark is the $22 preorder; Kuranga
at $33 is an alternative only with the customer's agreement if Plantmark
cannot supply. Never silently substitute at a higher price. Existing order
rows, checkout fingerprints, payment reconciliation, postage and tax mode
are unchanged. New offers at a different price get new IDs. Only the server
allowlist authorises checkout. The new service-role-only RPC accepts its
trusted unit price and validates the size/price pair independently.

## 28 December 2026 — Wood-sorrel and the Dear Woodland pack

Oxalis perennans added as $4.40 tubestock, supplier `studio` (sourced by Gardener & Son, grower to be recorded). `plant-commerce` version 23 imports `offers-packed.js`: after changing `offers.json`, run `node supabase/scripts/pack-offers.mjs`, then deploy. `catalogue.html?pack=55` fills the cart with the pack.
