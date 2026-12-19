import type StripeClient from 'npm:stripe@23.2.0';
import { validateGstTaxRate } from './commerce.js';

// Keep the existing merchant and environment. The original, exclusive rate is
// never used to calculate new orders or modified for historical checkouts.
export async function resolveRate(client: StripeClient, configured: string, live: boolean) {
  const old = await client.taxRates.retrieve(configured);
  if (old.inclusive) {
    validateGstTaxRate(old, configured, live);
    return old.id;
  }
  if (old.livemode !== live || old.country !== 'AU' || old.percentage !== 10 || old.display_name !== 'GST')
    throw new Error('Unexpected merchant settings');
  const rates = await client.taxRates.list({ active: true, inclusive: true, limit: 100 });
  for (const candidate of rates.data) {
    try {
      validateGstTaxRate(candidate, candidate.id, live);
      return candidate.id;
    } catch { /* Other currencies or jurisdictions are not eligible. */ }
  }
  throw new Error('No matching inclusive rate');
}
