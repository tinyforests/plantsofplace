(function (root) {
  'use strict';
  // Consumer totals include 10% GST; Checkout separately itemises that tax.
  const PRICES = Object.freeze({ tubestock: 440, '14cm': 2200 });
  const POSTAGE_CENTS = 1865;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const OFFER_ID = /^pop-[0-9a-f]{24}$/;
  const key = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const money = cents => new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100);
  function checkoutReturnMessage(search) {
    const values = new URLSearchParams(search).getAll('checkout');
    if (values.length !== 1) return '';
    if (values[0] === 'returned') return 'You’re back from secure checkout. If your payment completed, keep your Stripe receipt; we’ll contact you about your preorder.';
    if (values[0] === 'cancelled') return 'Checkout was closed. You can adjust your selection and try again.';
    return '';
  }
  function validEndpoint(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && /^[a-z0-9-]+\.supabase\.co$/.test(url.hostname) &&
        url.pathname === '/functions/v1/plant-commerce' && !url.username && !url.password && !url.port && !url.search && !url.hash ? url.href : '';
    } catch (_) { return ''; }
  }
  function checkoutURL(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname === 'checkout.stripe.com' && !url.port && !url.username && !url.password &&
        /^\/[cg]\/pay\/cs_(?:test_|live_)?[A-Za-z0-9]+$/.test(url.pathname) ? url.href : null;
    } catch (_) { return null; }
  }
  function validateOffers(data, scientificName) {
    if (!data || data.enabled === false || !Array.isArray(data.offers)) return [];
    const valid = data.offers.filter(offer => offer && OFFER_ID.test(offer.itemId) && key(offer.scientificName) === key(scientificName) &&
      Object.hasOwn(PRICES, offer.size) && offer.priceCents === PRICES[offer.size] &&
      offer.preorder === true &&
      Array.isArray(offer.fulfilment) && offer.fulfilment.length > 0 &&
      offer.fulfilment.every(mode => mode === 'pickup' || (mode === 'post' && offer.size === 'tubestock')));
    return valid.filter(offer => valid.filter(other => other.itemId === offer.itemId || other.size === offer.size).length === 1)
      .map(offer => ({ ...offer, fulfilment: [...new Set(offer.fulfilment)] }));
  }
  function orderFor(state) {
    if (state.status !== 'ready' || state.busy) return null;
    const offer = state.offers.find(item => item.size === state.size);
    const quantity = Number(state.quantity);
    if (!offer || !Number.isInteger(quantity) || quantity < 1 || quantity > 100 || !offer.fulfilment.includes(state.fulfilment)) return null;
    if (state.fulfilment === 'post' && state.postageCents !== POSTAGE_CENTS) return null;
    return { itemId: offer.itemId, quantity, fulfilment: state.fulfilment };
  }
  function orderTotalCents(state) {
    const order = orderFor(state);
    if (!order) return null;
    const offer = state.offers.find(item => item.itemId === order.itemId);
    return offer.priceCents * order.quantity + (order.fulfilment === 'post' ? state.postageCents : 0);
  }

  class PurchaseController {
    constructor({ endpoint = '', fetcher, makeId, onChange = () => {}, onRedirect = () => {} }) {
      this.endpoint = validEndpoint(endpoint); this.fetcher = fetcher; this.makeId = makeId;
      this.onChange = onChange; this.onRedirect = onRedirect; this.generation = 0; this.attempt = 0;
      this.requestId = null; this.pending = null;
      this.state = { plant: null, status: 'disabled', offers: [], postageCents: POSTAGE_CENTS, size: 'tubestock', fulfilment: 'post', quantity: '1', busy: false, error: '' };
    }
    emit() { this.onChange({ ...this.state }); }
    async request(url, options) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 20000);
      try {
        const response = await this.fetcher(url, { ...options, credentials: 'omit', cache: 'no-store', signal: abort.signal });
        if (!response.ok) throw new Error('Request failed');
        return await response.json();
      } finally { clearTimeout(timer); }
    }
    async selectPlant(plant) {
      const generation = ++this.generation; ++this.attempt; this.requestId = null;
      this.state = { plant, status: this.endpoint && plant ? 'loading' : 'disabled', offers: [], postageCents: POSTAGE_CENTS, size: 'tubestock', fulfilment: 'post', quantity: '1', busy: false, error: '' };
      this.emit();
      if (!this.endpoint || !plant) return;
      try {
        const data = await this.request(this.endpoint + '?plant=' + encodeURIComponent(plant.scientificName), { method: 'GET' });
        if (generation !== this.generation) return;
        this.state.offers = validateOffers(data, plant.scientificName);
        this.state.postageCents = data.postageCents === POSTAGE_CENTS ? POSTAGE_CENTS : null;
        this.state.status = data.enabled === false ? 'disabled' : this.state.offers.length ? 'ready' : 'unavailable';
      } catch (_) {
        if (generation !== this.generation) return;
        this.state.status = 'error'; this.state.error = 'We couldn’t check availability. Please try again.';
      }
      this.emit();
    }
    choose(field, value) {
      if (!['size', 'fulfilment', 'quantity'].includes(field)) return;
      ++this.attempt; this.requestId = null;
      this.state[field] = value; this.state.busy = false; this.state.error = '';
      if (field === 'size' && value === '14cm') this.state.fulfilment = 'pickup';
      this.emit();
    }
    async checkout() {
      const order = orderFor(this.state);
      if (!this.endpoint || !order) return false;
      const generation = this.generation, attempt = ++this.attempt;
      try {
        if (!this.requestId) this.requestId = this.makeId();
        if (!UUID.test(this.requestId)) throw new Error('Invalid request ID');
        this.state.busy = true; this.state.error = ''; this.emit();
        const result = await this.request(this.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...order, requestId: this.requestId }) });
        if (generation !== this.generation || attempt !== this.attempt) return false;
        const url = checkoutURL(result.url);
        if (!url) throw new Error('Invalid checkout URL');
        this.onRedirect(url);
        return true;
      } catch (_) {
        if (generation !== this.generation || attempt !== this.attempt) return false;
        this.state.busy = false;
        this.state.error = 'We couldn’t open payment. Please try again, or check availability again if your selection has changed.';
        this.emit(); return false;
      }
    }
  }

  const api = { PRICES, POSTAGE_CENTS, checkoutReturnMessage, validEndpoint, checkoutURL, validateOffers, orderFor, orderTotalCents, PurchaseController };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;
  const doc = root.document, id = value => doc.getElementById(value);
  function renderReturnNotice() {
    // A return URL is only a navigation hint; it never verifies payment.
    // Older cached HTML may not yet have this optional acknowledgement.
    const notice = id('checkout-return');
    if (!notice) return;
    const message = checkoutReturnMessage(root.location.search);
    notice.textContent = message;
    notice.hidden = !message;
  }
  function render(state) {
    const offer = state.offers.find(item => item.size === state.size);
    doc.querySelectorAll('input[name="plant-size"]').forEach(input => { input.checked = input.value === state.size; input.disabled = state.busy; });
    id('plant-quantity').value = state.quantity;
    id('plant-quantity').max = '100';
    id('plant-quantity').disabled = state.busy;
    id('plant-fulfilment').value = state.fulfilment;
    id('plant-fulfilment').disabled = state.busy;
    id('plant-fulfilment').querySelector('[value="post"]').disabled = state.size === '14cm';
    id('fulfilment-note').textContent = state.fulfilment === 'pickup' ? 'Collect from 140 Auburn Road, Hawthorn.' :
      'Postage: ' + money(POSTAGE_CENTS) + ' per order, including GST. Delivery details are collected securely at checkout.';
    let status = 'Online preorders are being prepared.';
    if (state.status === 'loading') status = 'Checking preorder options…';
    if (state.status === 'unavailable' || (state.status === 'ready' && !offer)) status = 'Preordering this size is temporarily unavailable.';
    if (state.status === 'ready' && offer) status = 'Available to preorder. Availability and timing will be confirmed after you order.';
    if (state.status === 'error') status = 'Preorder options could not be confirmed.';
    if (state.status === 'ready' && offer && (!offer.fulfilment.includes(state.fulfilment) || (state.fulfilment === 'post' && state.postageCents === null))) status = 'Preorders are temporarily unavailable for that collection or postage option.';
    if (state.busy) status = 'Opening secure payment…';
    id('purchase-status').textContent = status;
    id('purchase-error').textContent = state.error; id('purchase-error').hidden = !state.error;
    const order = orderFor(state);
    id('purchase-button').disabled = !order;
    id('purchase-button').textContent = state.busy ? 'Opening payment…' : 'Continue to payment';
    id('purchase-total').hidden = !order;
    if (order) id('purchase-total').textContent = 'Total ' + money(orderTotalCents(state)) + ' incl. GST';
    id('availability-retry').hidden = !controller.endpoint || !['error', 'unavailable', 'ready'].includes(state.status) || state.busy;
  }
  const controller = new PurchaseController({
    endpoint: (root.PLANTS_OF_PLACE_COMMERCE || {}).endpoint,
    fetcher: root.fetch.bind(root), makeId: () => root.crypto.randomUUID(),
    onChange: render, onRedirect: url => root.location.assign(url)
  });
  renderReturnNotice();
  root.addEventListener('plantsofplace:selection', event => {
    renderReturnNotice();
    return controller.selectPlant(event.detail.plant);
  });
  doc.querySelectorAll('input[name="plant-size"]').forEach(input => input.addEventListener('change', () => controller.choose('size', input.value)));
  id('plant-quantity').addEventListener('input', event => controller.choose('quantity', event.target.value));
  id('plant-fulfilment').addEventListener('change', event => controller.choose('fulfilment', event.target.value));
  id('availability-retry').addEventListener('click', () => controller.selectPlant(controller.state.plant));
  id('purchase-form').addEventListener('submit', event => { event.preventDefault(); controller.checkout(); });
})(typeof window === 'undefined' ? globalThis : window);
