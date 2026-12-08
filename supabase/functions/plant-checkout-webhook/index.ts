import { createWebhookHandler } from '../_shared/commerce.js';
import { db, stripe, config } from '../_shared/runtime.ts';
Deno.serve(createWebhookHandler({ db, stripe, config }));
