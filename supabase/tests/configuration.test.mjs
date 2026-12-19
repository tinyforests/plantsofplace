import assert from 'node:assert/strict';
import test from 'node:test';
import { readRuntimeConfiguration } from '../functions/_shared/configuration.js';

const fixture = {
  COMMERCE_ENABLED: 'true', STRIPE_LIVE_MODE: 'false', TAX_MODE: 'au_gst_exclusive',
  SUPABASE_SERVICE_ROLE_KEY: 'local-service-fixture', SUPABASE_URL: 'https://example.supabase.co', RATE_LIMIT_SALT: 'x'.repeat(32),
  STRIPE_TEST_API_KEY: 'rk_test_localfixture', STRIPE_LIVE_API_KEY: 'rk_live_localfixture',
  STRIPE_TEST_WEBHOOK_SECRET: 'whsec_testfixture', STRIPE_LIVE_WEBHOOK_SECRET: 'whsec_livefixture',
  STRIPE_TEST_GST_TAX_RATE_ID: 'txr_testfixture', STRIPE_LIVE_GST_TAX_RATE_ID: 'txr_livefixture'
};
const read = overrides => { const values = { ...fixture, ...overrides }; return readRuntimeConfiguration(key => values[key] || ''); };

test('mode selects its own key, webhook and GST rate without exposing keys in public config', () => {
  for (const live of [false, true]) {
    const mode = live ? 'live' : 'test';
    const settings = read({ STRIPE_LIVE_MODE: String(live), STRIPE_API_KEY: 'rk_test_stale', STRIPE_WEBHOOK_SECRET: 'whsec_stale', STRIPE_GST_TAX_RATE_ID: 'txr_stale' });
    assert.equal(settings.stripeKey, `rk_${mode}_localfixture`);
    assert.equal(settings.webhookSecret, `whsec_${mode}fixture`);
    assert.equal(settings.config.gstTaxRateId, `txr_${mode}fixture`);
    assert.equal(settings.config.enabled, true);
    assert.equal(settings.config.liveMode, live);
    assert.ok(!JSON.stringify(settings.config).includes(settings.stripeKey));
    assert.ok(!JSON.stringify(settings.config).includes(settings.webhookSecret));
  }
});
test('missing or wrong-mode credentials fail closed; an invalid specific key cannot fall back to a valid generic key', () => {
  for (const overrides of [
    { STRIPE_TEST_API_KEY: '' }, { STRIPE_TEST_API_KEY: 'rk_live_wrongmode', STRIPE_API_KEY: 'rk_test_legacy' },
    { STRIPE_LIVE_MODE: 'true', STRIPE_LIVE_API_KEY: 'rk_test_wrongmode' }, { STRIPE_TEST_WEBHOOK_SECRET: '' },
    { STRIPE_TEST_WEBHOOK_SECRET: 'not-a-signing-secret' }, { STRIPE_LIVE_MODE: '' }, { STRIPE_LIVE_MODE: 'typo' }
  ]) {
    const { config } = read(overrides);
    assert.equal(config.enabled, false);
    assert.equal(config.webhookReady, false);
  }
  assert.equal(read({ STRIPE_TEST_GST_TAX_RATE_ID: '' }).config.enabled, false);
});
test('legacy settings remain compatible, while disabling checkout preserves signed webhook processing', () => {
  const legacy = read({ STRIPE_TEST_API_KEY: '', STRIPE_TEST_WEBHOOK_SECRET: '', STRIPE_TEST_GST_TAX_RATE_ID: '',
    STRIPE_API_KEY: 'rk_test_legacy', STRIPE_WEBHOOK_SECRET: 'whsec_legacy', STRIPE_GST_TAX_RATE_ID: 'txr_legacy' });
  assert.equal(legacy.config.enabled, true);
  assert.equal(legacy.stripeKey, 'rk_test_legacy');
  const disabled = read({ COMMERCE_ENABLED: 'false' });
  assert.equal(disabled.config.enabled, false);
  assert.equal(disabled.config.webhookReady, true);
});
test('separate test entrypoints cannot select live credentials or inherit production enablement',()=>{
  const values={...fixture,STRIPE_LIVE_MODE:'true',COMMERCE_ENABLED:'true',COMMERCE_TEST_ENABLED:'false'};
  let settings=readRuntimeConfiguration(key=>values[key]||'',{testOnly:true});
  assert.equal(settings.config.liveMode,false);assert.equal(settings.config.enabled,false);assert.equal(settings.stripeKey,fixture.STRIPE_TEST_API_KEY);
  values.COMMERCE_TEST_ENABLED='true';settings=readRuntimeConfiguration(key=>values[key]||'',{testOnly:true});assert.equal(settings.config.enabled,true);
  values.STRIPE_TEST_API_KEY='';values.STRIPE_API_KEY='rk_live_legacy';
  settings=readRuntimeConfiguration(key=>values[key]||'',{testOnly:true});assert.equal(settings.stripeKey,'');assert.equal(settings.config.enabled,false);assert.equal(settings.config.webhookReady,false);
  assert.equal(readRuntimeConfiguration(key=>values[key]||'').config.liveMode,true);
});

test('inclusive checkout allows validated rollout settings and refuses unknown rounding or tax modes', () => {
  const settings = read({TAX_MODE:'au_gst_inclusive',STRIPE_GST_ROUNDING:'order'});
  assert.equal(settings.config.enabled,true);
  assert.equal(settings.config.roundPerOrder,true);
  assert.equal(read({}).config.roundPerOrder,false);
  assert.equal(read({STRIPE_GST_ROUNDING:'unit'}).config.enabled,false);
  assert.equal(read({TAX_MODE:'disabled'}).config.enabled,false);
});
