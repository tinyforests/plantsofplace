import offers from '../_shared/offers.json' with { type: 'json' };
import { createCommerceHandler } from '../_shared/commerce.js';
import { createRuntime } from '../_shared/runtime.ts';
const { db, stripe, config, hashClient } = createRuntime({ testOnly: true });
Deno.serve(createCommerceHandler({ offers, db, stripe, config, hashClient }));
