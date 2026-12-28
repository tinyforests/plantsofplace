'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const page = read('thank-you.html');
const script = read('thank-you.js');
const session = 'cs_test_12345678901234567890';
const requestId = '12345678-1234-4567-89ab-123456789012';
const paid = {
  status: 'paid', requestId, totalCents: 2000, taxCents: 182, fulfilment: 'pickup',
  items: [{ name: 'Themeda triandra', size: '14cm', quantity: 1 }]
};

async function render(reply, { search = '?session_id=' + session, oldPage = false } = {}) {
  const calls = [], cleared = [], elements = {};
  const node = () => ({ textContent: '', append() {}, replaceChildren() {} });
  for (const [tag, name] of page.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    elements[name] = { ...node(), hidden: /\bhidden\b/.test(tag) };
  }
  if (oldPage) delete elements.gst;
  const context = vm.createContext({
    URL, URLSearchParams, AbortSignal, location: { search }, window: {},
    document: { getElementById: name => elements[name], createElement: node, createTextNode: node },
    localStorage: {
      getItem: () => JSON.stringify({ checkout: { requestId } }),
      removeItem: key => cleared.push(key)
    },
    setTimeout() {}, // leave pending responses pending
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => reply };
    }
  });
  vm.runInContext(read('commerce-config.js'), context);
  vm.runInContext(script, context);
  await new Promise(resolve => setImmediate(resolve));
  return { elements, calls, cleared };
}

test('the confirmation page requests the reviewed asset versions', () => {
  for (const file of ['thank-you.css', 'commerce-config.js', 'thank-you.js', 'site-menu.css', 'site-menu.js']) {
    const hash = crypto.createHash('sha256').update(read(file)).digest('hex').slice(0, 12);
    assert.ok(page.includes('"' + file + '?v=' + hash + '"'), file);
  }
});

test('only the verified paid response supplies the included GST and total', async () => {
  const { elements, calls, cleared } = await render(paid, {
    search: '?session_id=' + session + '&totalCents=1&taxCents=99'
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.search, '?return=1');
  assert.deepEqual(JSON.parse(calls[0].options.body), { sessionId: session });
  assert.equal(elements.summary.hidden, false);
  assert.equal(elements.total.textContent, '$20.00');
  assert.equal(elements.gst.hidden, false);
  assert.equal(elements.gst.textContent, 'Includes $1.82 GST');
  assert.deepEqual(cleared, ['plants-of-place-cart-v1']);
  // Separate tax-inclusive lines can round differently from the order total.
  const mixed = await render({ ...paid, totalCents: 800, taxCents: 72, items: [
    { name: 'Themeda triandra', size: 'tubestock', quantity: 1 },
    { name: 'Bulbine bulbosa', size: 'tubestock', quantity: 1 }
  ] });
  assert.equal(mixed.elements.gst.textContent, 'Includes $0.72 GST');
});

test('the current price change preserves historic payments and only displays recorded GST', async () => {
  for (const [totalCents, taxCents, total, tax] of [
    [2200, 200, '$22.00', '$2.00'],
    [440, 40, '$4.40', '$0.40'],
    [2000, 182, '$20.00', '$1.82'],
    [400, 36, '$4.00', '$0.36']
  ]) {
    const size = totalCents < 1000 ? 'tubestock' : '14cm';
    const { elements } = await render({ ...paid, totalCents, taxCents, items: [{ ...paid.items[0], size }] });
    assert.equal(elements.total.textContent, total);
    assert.equal(elements.gst.textContent, 'Includes ' + tax + ' GST');
  }
});

test('older pages and missing or malformed tax details still allow a paid confirmation', async () => {
  const older = await render(paid, { oldPage: true });
  assert.equal(older.elements.summary.hidden, false);
  for (const taxCents of [undefined, null, '182', false, -1, 0, 182.1, NaN, Infinity, 2000, 2100]) {
    const { elements } = await render({ ...paid, taxCents });
    assert.equal(elements.summary.hidden, false);
    assert.equal(elements.total.textContent, '$20.00');
    assert.equal(elements.gst.hidden, true);
    assert.equal(elements.gst.textContent, '');
  }
});

test('an unverified payment never shows GST or clears a saved cart', async () => {
  for (const response of [{ status: 'pending' }, { status: 'failed' }, { totalCents: '2000' }, { totalCents: -1 }]) {
    const { elements, cleared } = await render({ ...paid, ...response });
    assert.equal(elements.summary.hidden, true);
    assert.equal(elements.gst.hidden, true);
    assert.equal(elements.gst.textContent, '');
    assert.deepEqual(cleared, []);
  }
  const invalid = await render(paid, { search: '?status=paid&taxCents=182' });
  assert.equal(invalid.calls.length, 0);
  assert.equal(invalid.elements.summary.hidden, true);
});
