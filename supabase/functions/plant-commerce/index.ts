import offers from '../_shared/offers-packed.js';
import { createCommerceHandler } from '../_shared/commerce.js';
import { createRuntime } from '../_shared/runtime.ts';
const { db, stripe, config, hashClient } = createRuntime();
Deno.serve(createCommerceHandler({ offers, db, stripe, config, hashClient }));
