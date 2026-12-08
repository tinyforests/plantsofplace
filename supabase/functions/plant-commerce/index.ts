import offers from '../_shared/offers.json' with { type: 'json' };
import { createCommerceHandler } from '../_shared/commerce.js';
import { db, stripe, config, hashClient } from '../_shared/runtime.ts';
Deno.serve(createCommerceHandler({ offers, db, stripe, config, hashClient }));
