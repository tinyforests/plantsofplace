// Deployment preflight. This route requires a project JWT and is read-only.
// No order creation, account data, identifiers or credentials in the reply.
import StripeClient from 'npm:stripe@23.2.0';
import { resolveRate } from '../_shared/inclusive-rate.ts';
import { readRuntimeConfiguration } from '../_shared/configuration.js';

async function check() {
  const { stripeKey, config } = readRuntimeConfiguration((k: string) => Deno.env.get(k) || '');
  if (!config.enabled) return 'disabled';
  const stripe = new StripeClient(stripeKey, {
    apiVersion: '2026-11-18.endive', httpClient: StripeClient.createFetchHttpClient()
  });
  try {
    await resolveRate(stripe, config.gstTaxRateId, config.liveMode);
    return 'ready';
  } catch (error) {
    return error instanceof Error && error.message === 'No matching inclusive rate' ? 'missing' : 'unavailable';
  }
}
let cached: Promise<string> | undefined, expires = 0;
Deno.serve(async req => {
  if (req.method !== 'GET') return new Response(null, {status:405});
  if (!cached || Date.now() >= expires) {
    expires = Date.now() + 60000;
    cached = check();
  }
  return Response.json({ inclusive: await cached }, {headers:{'Cache-Control':'no-store'}});
});
