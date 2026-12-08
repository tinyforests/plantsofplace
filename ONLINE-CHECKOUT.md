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

The business confirmed these prices **plus 10% GST** on 9 December 2026:

| Item | Before GST | GST | Customer pays |
| --- | ---: | ---: | ---: |
| Tubestock | AUD4.00 | AUD0.40 | AUD4.40 |
| 14cm pot | AUD20.00 | AUD2.00 | AUD22.00 |
| Flat tubestock postage per order | AUD16.95 | AUD1.70 | AUD18.65 |

All 340 taxa can be preordered. Tubestock supports Australian postage or pickup
at 140 Auburn Road, Hawthorn. 14cm pots are pickup only there (Counter studio
`hawthorn`). One checkout contains one taxon and size, quantity 1–100. Postage is
charged once per posted checkout. Lead times are confirmed after ordering.
Online preorders do not reserve or decrement Counter's on-hand stock.

The catalogue and Counter display GST-inclusive prices. Stripe separately
itemises 10% GST using an exclusive manual AU GST TaxRate on the plant line and,
for posted orders, the postage line. Do not also add a shipping option or enable
automatic tax: either would change this explicitly verified calculation.
Examples: three posted tubes cost AUD31.85; two collected pots cost AUD44.00.

## Implementation

- `catalogue.html` and `purchase.js`: exact-name lookup, size/quantity/fulfilment,
  total price and redirect to hosted Stripe Checkout. No payment credentials in
  the browser. `commerce-config.js` points to the verified public checkout endpoint.
- `supabase/functions/plant-commerce`: trusted server offers, immutable requests,
  rate limits, Stripe idempotency and validated Checkout redirects. Browser
  payloads contain only item ID, quantity, fulfilment and a request UUID.
- `supabase/functions/plant-checkout-webhook`: raw-body signature verification,
  retrieval of current session state, amount/currency/GST checks and idempotent
  order updates. A return-page URL never marks an order paid.
- `supabase/migrations/20261208205753_plant_online_preorders.sql`: private orders,
  event deduplication and rate-limit tables. Only the service role writes;
  authenticated Counter stewards can read orders. Anonymous access is denied.
- Companion Counter PR: exact species/size picker and a read-only list of paid
  live preorders. Existing staff pricing and in-person payment methods remain.

The Stripe implementation planner accepted one-time hosted web Checkout under
guide `iguide_61VtspV72tUZDFfXu41HkmfFdSmGl`. SDK/API versions are pinned in the
Edge Functions. Generated offers are reproducible with
`node supabase/scripts/build-offers.mjs`.

## Coordinated release

Deployment checkpoint, 9 December 2026: both migrations are applied to
`etusezzqkjvbyackadag`; Counter and the 340-taxon catalogue are published.
Hosted sandbox payments succeeded for three posted tubes (AUD31.85, including
AUD2.90 GST) and two collected pots (AUD44.00, including AUD4.00 GST). Each
signed webhook produced exactly one paid test order with the expected contact
and fulfilment fields. Identical checkout retries returned the same session;
invalid prices, excessive quantities and posted 14cm pots were rejected.

The server now uses separate restricted live credentials, the live GST rate
and live signed webhook. The published catalogue's payment button was verified
through live Stripe Checkout: a 14cm pot showed AUD20 plus AUD2 GST, with
collection only. Returning without paying displayed the cancelled notice.
The two unpaid live smoke-test sessions expire naturally; neither charged a
card or appears in Counter's paid queue. Signed payment processing was tested
in the sandbox; no live payment was submitted. The sandbox webhook is disabled
after verification; future
sandbox work should use a separate backend rather than switching production
back to test mode. No real customer payment or test email was sent.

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

For future deployments, keep commerce disabled until these checks pass.
Configure and verify a separate Stripe sandbox before enabling live payments.

1. Verify the applied Counter identity and online preorder migrations match the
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
4. Deploy `plant-commerce` and `plant-checkout-webhook` with JWT verification
   disabled as specified in `supabase/config.toml`. Checkout validates public
   requests; the webhook authenticates Stripe signatures. Leave commerce off
   until Stripe credentials, webhook signing secret and rate-limit salt exist.
5. Register the webhook for `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed` and `checkout.session.expired`.
   Verify sandbox posted/pickup totals, retries, webhook delivery and private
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
