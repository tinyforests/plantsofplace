// Injected environment reader keeps secret selection testable without loading
// real process secrets. The public config never contains secret values.
export function readRuntimeConfiguration(env, { testOnly = false } = {}) {
  const mode = testOnly ? 'false' : env('STRIPE_LIVE_MODE');
  const liveMode = mode === 'true';
  const prefix = liveMode ? 'STRIPE_LIVE_' : 'STRIPE_TEST_';
  const stripeKey = env(prefix + 'API_KEY') || (testOnly ? '' : env('STRIPE_API_KEY'));
  const webhookSecret = env(prefix + 'WEBHOOK_SECRET') || (testOnly ? '' : env('STRIPE_WEBHOOK_SECRET'));
  const gstTaxRateId = env(prefix + 'GST_TAX_RATE_ID') || (testOnly ? '' : env('STRIPE_GST_TAX_RATE_ID'));
  const siteUrl = (env('SITE_URL') || 'https://plantsofplace.com').replace(/\/$/, '');
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
  const databaseUrl = env('SUPABASE_URL');
  const rateSalt = env('RATE_LIMIT_SALT');
  const validMode = mode === 'true' || mode === 'false';
  const keyMatchesMode = validMode && new RegExp('^[rs]k_' + (liveMode ? 'live' : 'test') + '_').test(stripeKey);
  const webhookReady = Boolean(keyMatchesMode && /^whsec_.+/.test(webhookSecret) && serviceKey && databaseUrl);
  const rounding = env('STRIPE_GST_ROUNDING') || 'line';
  // Both settings allow the transition. Checkout always requires a verified
  // inclusive rate, regardless of which historic setting is present.
  const validTaxSettings = ['line','order'].includes(rounding) &&
    ['au_gst_inclusive','au_gst_exclusive'].includes(env('TAX_MODE'));
  const configured = webhookReady && rateSalt.length >= 32 && /^https:\/\/(?:www\.)?plantsofplace\.com$/.test(siteUrl);
  return {
    stripeKey, webhookSecret, serviceKey, databaseUrl, rateSalt,
    config: {
      enabled: env(testOnly ? 'COMMERCE_TEST_ENABLED' : 'COMMERCE_ENABLED') === 'true' && configured && validTaxSettings && /^txr_[A-Za-z0-9]+$/.test(gstTaxRateId),
      // Already-paid checkouts must still be recorded while new checkout is off.
      webhookReady,
      liveMode, siteUrl, gstTaxRateId, roundPerOrder: rounding === 'order',
      origins: [siteUrl, 'https://www.plantsofplace.com', 'https://plantsofplace.com'],
      integrationIdentifier: 'plants-of-place-jygixrma'
    }
  };
}
