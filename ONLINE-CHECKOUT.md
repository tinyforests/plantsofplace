# Online plant purchases

The catalogue contains all 340 production plant/taxon names from FMEG, with two
preorder formats per name. Exact botanical qualifiers are preserved. An email
link opens `https://plantsofplace.com/catalogue.html?plant=<encoded scientificName>`; unknown names show a
no-match state and cannot silently purchase a different species.

The existing GitHub Pages domain is `plantsofplace.com`, published from `main`
at the repository root. Keep the `CNAME` unchanged. The `.com.au` homepage
currently forwards to `.com`, but its forwarding does not preserve catalogue
paths or query parameters. Email links, `SITE_URL`, Stripe return URLs and
browser origins therefore use the canonical `.com` site. This release does not
change DNS or depend on the `.com.au` forwarder.

## Confirmed prices and fulfilment

The business confirmed the plant prices **plus 10% GST**, and updated flat
postage to **AUD13.95 including GST**, on 9 December 2026:

| Item | Before GST | GST | Customer pays |
| --- | ---: | ---: | ---: |
| Tubestock | AUD4.00 | AUD0.40 | AUD4.40 |
| 14cm pot | AUD20.00 | AUD2.00 | AUD22.00 |
| Flat tubestock postage per cart | AUD12.68 | AUD1.27 | AUD13.95 |

All 340 taxa can be preordered. Tubestock supports Australian postage or pickup
at 140 Auburn Road, Hawthorn. 14cm pots are pickup only there (Counter studio
`hawthorn`). A cart contains 1–99 distinct plant/size variants, quantity 1–100
per variant. Adding the same variant combines its quantity. Any 14cm pot makes
the whole cart pickup only; tubestock-only carts can be posted or collected.
Postage is charged once per posted checkout. Lead times are confirmed after ordering.
Once tubestock is ready, we dispatch posted orders within 2–5 business days. Delivery timing is confirmed separately.
No change-of-mind live plant returns; quality and order issues are assessed individually without limiting Australian Consumer Law rights. Public policy: https://plantsofplace.com/ordering/.
Online preorders do not reserve or decrement Counter's on-hand stock.

The catalogue and Counter display GST-inclusive prices. Stripe separately
itemises 10% GST using an exclusive manual AU GST TaxRate on every plant line and,
for posted orders, the postage line. Do not also add a shipping option or enable
automatic tax: either would change this explicitly verified calculation.
Examples: three posted tubes cost AUD27.15; five tubes across two species cost
AUD35.95 posted; three tubes plus two pots cost AUD57.20 collected. Two collected
pots still cost AUD44.00. Historical orders retain their original amounts,
including the previous AUD18.65 postage; this release does not reprice them.

## Implementation

- `catalogue.html` and `purchase.js`: exact-name lookup, persistent multi-plant
  cart, editable quantities, fulfilment, totals and redirect to hosted Stripe
  Checkout. The cart survives browsing, reload and cancellation. Saved data is
  validated and every line's trusted offer is fetched again before checkout.
  No payment credentials in
  the browser. `commerce-config.js` points to the verified public checkout endpoint.
- `supabase/functions/plant-commerce`: trusted server offers, immutable requests,
  rate limits, Stripe idempotency and validated Checkout redirects. Browser
  payloads contain only an array of item IDs/quantities, fulfilment and a request
  UUID v4. Identical retries reuse the UUID, including across reload. Expired
  checkouts require an explicit retry; finished checkouts prompt receipt review.
- `supabase/functions/plant-checkout-webhook`: raw-body signature verification,
  retrieval of current session state, amount/currency/GST checks and idempotent
  order updates. A return-page URL never marks an order paid.
- `supabase/migrations/20261208205753_plant_online_preorders.sql`: private orders,
  event deduplication and rate-limit tables. Only the service role writes;
  authenticated Counter stewards can read orders. Anonymous access is denied.
- `supabase/migrations/20261209012802_plant_cart_orders.sql`: version 2 private
  cart orders and immutable line snapshots, server-derived totals and GST,
  canonical cart identity and idempotent events. Historical single-item orders
  and their signed webhook handling remain supported.
- Counter's exact species/size picker and read-only paid preorder list support
  historical orders and version 2 cart lines. Existing staff pricing and
  in-person payment methods remain.

The Stripe implementation planner accepted one-time hosted web Checkout under
guide `iguide_61VtspV72tUZDFfXu41HkmfFdSmGl`. SDK/API versions are pinned in the
Edge Functions. Generated offers are reproducible with
`node supabase/scripts/build-offers.mjs`.

## Coordinated release

Initial single-item release checkpoint, 9 December 2026: the identity and
single-item preorder migrations were applied to
`etusezzqkjvbyackadag`; Counter and the 340-taxon catalogue are published.
Hosted sandbox payments succeeded for three posted tubes (AUD31.85, including
AUD2.90 GST) and two collected pots (AUD44.00, including AUD4.00 GST). Each
signed webhook produced exactly one paid test order with the expected contact
and fulfilment fields. Identical checkout retries returned the same session;
invalid prices, excessive quantities and posted 14cm pots were rejected.

That release used separate restricted live credentials, the live GST rate
and live signed webhook. Its published catalogue's payment button was verified
through live Stripe Checkout: a 14cm pot showed AUD20 plus AUD2 GST, with
collection only. Returning without paying displayed the cancelled notice.
The two unpaid live smoke-test sessions expire naturally; neither charged a
card or appears in Counter's paid queue. Signed payment processing was tested
in the sandbox; no live payment was submitted. No real customer payment or
test email was sent during that initial release. The totals above describe the
historical postage rate and are not the new cart totals.

Cart release checkpoint, 9 December 2026:

- [Plants PR 6](https://github.com/tinyforests/plantsofplace/pull/6) merged at
  `72a6b06df35c5ac963c88c483cca4fdade11f95d`. GitHub Pages built that commit
  successfully. The public exact-name Themeda route, all five versioned JS/CSS
  files and the 340-taxon JSON matched the reviewed source byte for byte.
- The cart migration is applied in `etusezzqkjvbyackadag`. Production
  `plant-commerce` is active at version 14, the production webhook at version
  10, and the separate test checkout/webhook functions at version 1.
- Two sandbox carts completed hosted checkout: five tubes across two species,
  posted for AUD35.95 (AUD3.27 GST), and three tubes plus two pots, collected
  for AUD57.20 (AUD5.20 GST). SQL independently confirmed both orders paid,
  both `stripe_livemode=false`, with the exact totals and one verified signed
  webhook each.
- A live cart Checkout Session was verified with AUD32.68 before GST,
  AUD3.27 GST and AUD35.95 total. It remained open and unpaid; no live payment
  was submitted for this verification. A checkout return URL never supplies
  payment confirmation.
- `COMMERCE_TEST_ENABLED=false` was restored after verification. The test
  offers endpoint returns `enabled:false`; production returns `enabled:true`
  and `postageCents:1395`. The dedicated test webhook stays active to process
  signed events for already-open sessions, including expiry. Production was
  never switched into test mode.
- [Counter PR 6](https://github.com/tinyforests/gs-counter/pull/6) merged at
  `d153fad6dcc8b2a5cd3c64fb9ae91e8a6343e88b`, adding paid cart line display
  alongside historical orders. Sandbox orders remain outside the live queue.

Historical order totals, stock quantities and in-person sales are unchanged.
See `supabase/README.md` for the current schema and isolated test-function
configuration. Local checks cover persistent carts, trusted offer revalidation,
single-charge postage, mixed-cart pickup, retry safety and signed events.

The catalogue versions its local JS/CSS URLs by content hash because Pages can
cache files for ten minutes. Update those hashes when their contents change;
the optional return notice tolerates an older cached HTML document.

FMEG's existing email web app was updated to immutable version 9 after the
catalogue passed its browser checkout check. Repository PR 13 is merged at
`40e79273c574fdb0da12ac9c7e9a9cec2428f339`. The sender keeps its existing URL,
execution identity and access settings. Future plant-list emails include the
exact-name purchase links; already-delivered messages are unchanged.

Stripe dashboard-created manual rates have `tax_type=null`, which Stripe's API
explicitly permits. The validator accepts null or `gst` while still requiring
the exact configured rate, AU, 10%, exclusive GST, active status and correct
mode. The current hosted Checkout route is `/g/pay/cs_...`; both frontend and
server accept that and the older `/c/pay/` route on `checkout.stripe.com` only.

For future deployments, verify changes with isolated test functions before
publishing the matching frontend. Keep any new unconfigured endpoint disabled;
do not switch the working production endpoint to test mode.

1. Verify the applied Counter identity, online preorder and cart migrations match the
   reviewed repository schema in project `etusezzqkjvbyackadag`.
2. Configure server secrets using `supabase/.env.example` as a name-only guide.
   Use `SITE_URL=https://plantsofplace.com` for the existing Pages host.
   A restricted Stripe key needs Checkout Sessions read/write and Tax Rates
   read. Verify permissions for inline prices/products in the sandbox. Never
   commit real credentials or paste them into chat.
3. Provision an active TaxRate separately for sandbox and live: `country=AU`,
   `display_name=GST`, `tax_type=gst` (or `null` for a manual Dashboard rate),
   `percentage=10`, `inclusive=false`. Other explicit tax types are rejected.
   Set its ID in `STRIPE_TEST_GST_TAX_RATE_ID` or `STRIPE_LIVE_GST_TAX_RATE_ID`
   for the matching environment; set `TAX_MODE=au_gst_exclusive`.
4. Deploy the isolated test functions first, then the matching `plant-commerce`
   and `plant-checkout-webhook` production functions with JWT verification
   disabled as specified in `supabase/config.toml`. Checkout validates public
   requests; the webhook authenticates Stripe signatures. Leave commerce off
   on new endpoints until credentials, webhook signing secret and rate-limit salt exist.
5. Register the webhook for `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed` and `checkout.session.expired`.
   Verify sandbox multi-species posted/mixed-cart pickup totals, retries, webhook delivery and private
   Counter access. Confirm a paid event cannot be downgraded by a late expiry.
6. Configure live credentials/rate/webhook, set `STRIPE_LIVE_MODE=true` and
   `COMMERCE_ENABLED=true`, then set the public endpoint in `commerce-config.js`
   to `https://etusezzqkjvbyackadag.supabase.co/functions/v1/plant-commerce`.
   Publish the catalogue and Counter; check exact email links on the live site.
7. Release the FMEG Apps Script email template last. Check remote HEAD against
   the currently deployed immutable version before pushing reviewed source.
   Verify the new immutable version's source and manifest, then check the
   existing web-app health endpoint. Preserve its deployment URL, execution
   identity and access settings; version 8 is the pre-purchase-link rollback.
   GitHub Pages alone does not update the sender. Send a real test email only
   to an explicitly authorised recipient.

Useful references: [Stripe Checkout fulfilment](https://docs.stripe.com/checkout/fulfillment)
and [manual tax rates](https://docs.stripe.com/payments/checkout/use-manual-tax-rates).

## Order confirmation

New Checkout Sessions return to `thank-you.html?session_id={CHECKOUT_SESSION_ID}`. The page uses a read-only POST status lookup by the unguessable Stripe session ID; it does not accept a browser payment claim or perform fulfilment. Only the signed webhook can mark an order paid. The lookup returns no contact, shipping address or internal order ID, and only clears a browser cart when the recorded paid order matches its request ID. Cancellation still returns to the catalogue. Keep this page noindex and no-referrer. Deploy the page before switching the live checkout return URL.
