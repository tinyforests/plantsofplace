import { createWebhookHandler } from '../_shared/commerce.js';
import { createRuntime } from '../_shared/runtime.ts';
const { db, stripe, config } = createRuntime({ testOnly: true });
Deno.serve(createWebhookHandler({ db, stripe, config }));
