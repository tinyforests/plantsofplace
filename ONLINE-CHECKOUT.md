# Online plant purchases

The business selected online payment and preorders for all plants on 9 December
2026. Tubestock is AUD4 with AUD16.95 flat postage per order; 14cm pots are AUD20
and pickup only at Auburn (140 Auburn Road, Hawthorn). Payment collection stays
disabled until the server and signed payment-event handler have been verified.

## Existing data checked

- FMEG: 340 production plant/taxon names across 44 EVCs.
- Stripe Gardener & Son live account: two tees and a forest kit, no individual
  plant products or prices.
- Counter: 388 items; one apparent plant, Bulbine Lily 14cm at AUD20. Its common
  name alone is not authority to map it to a botanical taxon.
- The original homepage's 22 sample plants, prices and simulated reservations
  are prototype data. They must not seed live charges or stock promises.

## Purchase interface

`catalogue.html?plant=<encoded scientificName>` selects the exact taxon. The
page dispatches `plantsofplace:selection` with `{plant, catalogueURL}` and exposes
`#plant-purchase` for the actual offer/checkout UI. Unknown plants have a no-match
state. Separate subspecies and qualifiers do not inherit a species-level offer.

## Accepted payment architecture

The Stripe implementation planner accepted hosted Checkout for one-time web
payments (guide `iguide_61VtspV72tUZDFfXu41HkmfFdSmGl`). Keep the existing Counter
in-person payment methods. Each sellable offer needs an exact botanical name,
pot size, business-approved AUD price, availability/fulfilment rule and a stable
identity shared with Counter. Existing customer/staff tables stay private.

The server must derive prices from trusted offers, never browser-submitted
amounts. It creates a fresh hosted Checkout Session; emails keep the permanent
catalogue link, not an expiring Checkout URL. Store restricted API keys and the
webhook secret in the server's secret store, never in this static repository.

Verify Stripe signatures and process `checkout.session.completed` and
`checkout.session.async_payment_succeeded` idempotently, recording payment only
after checking `payment_status`; handle failed asynchronous payments as well.
The return page is not proof of payment. Do not change tax settings or imply tax
collection without checking the business configuration.

## Required before implementation can be completed

1. Apply the confirmed sizes, prices and fulfilment rules above. All online
   orders are preorders and must be labelled as such; they do not reserve or
   decrement Counter's on-hand stock. Do not promise a lead time not supplied
   by the business.
2. Configure the server credentials, signed payment-event endpoint and sandbox
   tests before activating live charges. No live financial changes have been
   made during catalogue preparation.
3. Deploy and verify the working catalogue/checkout before releasing the FMEG
   email backend. Its Apps Script authentication needs renewal.

Reference: [Stripe hosted Checkout](https://docs.stripe.com/payments/accept-a-payment?payment-ui=checkout&ui=stripe-hosted)
and [fulfilment](https://docs.stripe.com/checkout/fulfillment).
