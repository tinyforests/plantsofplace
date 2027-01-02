(function (root) {
  'use strict';
  const PRICING_VERSION = 4;
  const PRICES = Object.freeze({ tubestock: 440, '14cm': 2200 });
  const validPrice = (size, cents) => size === 'tubestock' ? cents === 440 : size === '14cm' && [2200, 3300].includes(cents);
  const PRICES_CHANGED = 'Plant prices have changed. Refresh the catalogue and check your cart before paying.';
  const POSTAGE_CENTS = 1395;
  const MAX_LINES = 99;
  const STORAGE_KEY = 'plants-of-place-cart-v1';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const OFFER_ID = /^pop-[0-9a-f]{24}$/;
  const key = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const money = cents => new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100);
  const formatLabel = size => size === '14cm' ? '14 cm pot' : 'Tubestock';
  const validQuantity = value => Number.isInteger(value) && value >= 1 && value <= 100;

  function checkoutReturnMessage(search) {
    const values = new URLSearchParams(search).getAll('checkout');
    if (values.length !== 1) return '';
    if (values[0] === 'returned') return 'You’re back from secure checkout. If your payment completed, keep your Stripe receipt; we’ll contact you about your preorder. Your cart is still here. Check your receipt before paying again.';
    if (values[0] === 'cancelled') return 'Checkout was closed. Your cart is saved, so you can adjust your selection and try again.';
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
  function validateOffers(data, scientificName, expected = []) {
    if (!data || data.pricingVersion !== PRICING_VERSION || data.enabled !== true || !Array.isArray(data.offers)) return [];
    const valid = data.offers.filter(offer => offer && OFFER_ID.test(offer.itemId) && key(offer.scientificName) === key(scientificName) &&
      validPrice(offer.size, offer.priceCents) && expected.some(o => o.itemId === offer.itemId && o.size === offer.size && o.priceCents === offer.priceCents) && offer.preorder === true &&
      Array.isArray(offer.fulfilment) && offer.fulfilment.length > 0 &&
      offer.fulfilment.every(mode => mode === 'pickup' || (mode === 'post' && offer.size === 'tubestock')));
    return valid.filter(offer => valid.filter(other => other.itemId === offer.itemId || other.size === offer.size).length === 1)
      .map(offer => ({ itemId: offer.itemId, scientificName, size: offer.size, priceCents: offer.priceCents, fulfilment: [...new Set(offer.fulfilment)] }));
  }
  function fingerprint(cart, fulfilment) {
    return JSON.stringify({ items: cart.map(line => ({ itemId: line.itemId, quantity: line.quantity })).sort((a, b) => a.itemId.localeCompare(b.itemId)), fulfilment });
  }
  function savedCart(raw) {
    if (!raw) return { items: [], fulfilment: 'post', checkout: null };
    if (typeof raw !== 'string' || raw.length > 100000) throw new Error('Invalid saved cart');
    const data = JSON.parse(raw);
    if (!data || data.version !== 1 || !Array.isArray(data.items) || data.items.length > MAX_LINES || !['post', 'pickup'].includes(data.fulfilment)) throw new Error('Invalid saved cart');
    const ids = new Set(), variants = new Set();
    const items = data.items.map(line => {
      if (!line || !OFFER_ID.test(line.itemId) || typeof line.scientificName !== 'string' || !line.scientificName.trim() || line.scientificName.length > 200 ||
          !Object.hasOwn(PRICES, line.size) || !validQuantity(line.quantity)) throw new Error('Invalid saved plant');
      const variant = key(line.scientificName) + ':' + line.size;
      if (ids.has(line.itemId) || variants.has(variant)) throw new Error('Duplicate saved plant');
      ids.add(line.itemId); variants.add(variant);
      // Stored prices, URLs and arbitrary fields are never trusted or retained.
      return { itemId: line.itemId, scientificName: line.scientificName.trim(), size: line.size, quantity: line.quantity };
    });
    const fulfilment = items.some(line => line.size === '14cm') ? 'pickup' : data.fulfilment;
    // Reprice a saved selection, but never reuse a request from another price
    // schedule or automatically replace a checkout that may have been paid.
    const checkout = data.checkout && UUID.test(data.checkout.requestId) && data.checkout.fingerprint === fingerprint(items, fulfilment)
      ? { requestId: data.checkout.requestId, fingerprint: data.checkout.fingerprint, finished: data.checkout.finished === true,
          previousPricing: data.checkout.pricingVersion !== PRICING_VERSION } : null;
    return { items, fulfilment, checkout, repriced: items.length > 0 && !checkout && data.pricingVersion !== PRICING_VERSION };
  }
  function cartOrder(state) {
    if (!state.catalogueReady || !state.cart.length || state.cart.length > MAX_LINES || Object.keys(state.quantityErrors).length ||
        !['post', 'pickup'].includes(state.fulfilment) || state.cart.some(line => !validQuantity(line.quantity) || !validPrice(line.size, line.priceCents))) return null;
    if (state.fulfilment === 'post' && state.cart.some(line => line.size === '14cm')) return null;
    return { pricingVersion: PRICING_VERSION, items: state.cart.map(line => ({ itemId: line.itemId, quantity: line.quantity })).sort((a, b) => a.itemId.localeCompare(b.itemId)), fulfilment: state.fulfilment };
  }
  function orderFor(state) { return state.busy || state.checkoutFinished ? null : cartOrder(state); }
  function orderTotalCents(state) {
    if (!cartOrder(state)) return null;
    return state.cart.reduce((total, line) => total + line.priceCents * line.quantity, 0) + (state.fulfilment === 'post' ? POSTAGE_CENTS : 0);
  }

  class PurchaseController {
    constructor({ endpoint = '', fetcher, makeId, storage = null, onChange = () => {}, onRedirect = () => {} }) {
      this.endpoint = validEndpoint(endpoint); this.fetcher = fetcher; this.makeId = makeId; this.storage = storage;
      this.onChange = onChange; this.onRedirect = onRedirect; this.generation = 0; this.attempt = 0;
      this.checkoutRequests = new Set(); this.names = new Map(); this.requestId = null; this.requestFingerprint = null;
      this.state = { plant: null, status: 'disabled', offers: [], size: 'tubestock', quantity: '1', selectionError: '',
        cart: [], catalogueReady: false, fulfilment: 'post', quantityErrors: {}, busy: false, phase: '', error: '', notice: '', storageNotice: '', checkoutFinished: false };
      try { this.restore = savedCart(storage && storage.getItem(STORAGE_KEY)); }
      catch (_) { this.restore = savedCart(null); this.state.storageNotice = 'Your saved cart couldn’t be restored. Please choose your plants again.'; }
    }
    emit() { this.onChange({ ...this.state }); }
    setCatalogue(taxa) {
      this.names = new Map(taxa.map(plant => [key(plant.scientificName), plant]));
      this.state.catalogueReady = true;
      if (this.restore) { this.applyRestore(this.restore); this.restore = null; }
      this.emit();
    }
    applyRestore(saved) {
      const expected = line => this.names.get(key(line.scientificName))?.retailOffers?.find(o => o.itemId === line.itemId && o.size === line.size && validPrice(o.size, o.priceCents));
      if (saved.items.some(line => !expected(line))) {
        this.state.cart = []; this.requestId = null; this.requestFingerprint = null; this.state.checkoutFinished = false;
        this.state.storageNotice = 'Your saved cart contains a plant or size no longer in our preorder range. Please choose your plants again. If you already paid, check your Stripe receipt before reordering.';
      } else {
        this.state.cart = saved.items.map(line => ({ ...line, scientificName: this.names.get(key(line.scientificName)).scientificName, priceCents: expected(line).priceCents }));
        this.state.fulfilment = saved.fulfilment;
        this.requestId = saved.checkout ? saved.checkout.requestId : null;
        this.requestFingerprint = saved.checkout ? saved.checkout.fingerprint : null;
        this.state.checkoutFinished = !!(saved.checkout && (saved.checkout.finished || saved.checkout.previousPricing));
        if (saved.repriced) this.state.notice = 'Plant prices have changed. Please review the updated total before paying.';
        this.state.error = '';
        if (saved.checkout?.previousPricing) this.state.error = 'Your earlier checkout used different prices. Check your Stripe receipt before ordering again. To start a new order, clear your cart and add your plants again.';
        else if (this.state.checkoutFinished) this.state.error = 'This checkout has already finished. Check your Stripe receipt before ordering again. To start a new order, clear your cart and add your plants again.';
      }
      this.state.quantityErrors = {};
    }
    restoreFromStorage(raw) {
      this.cancelAttempt();
      try {
        const saved = savedCart(raw);
        if (this.state.catalogueReady) this.applyRestore(saved); else this.restore = saved;
        if (!saved.repriced) this.state.notice = 'Your cart was updated in another tab.';
      } catch (_) { this.state.error = 'A saved cart update couldn’t be read. Your current cart is still here.'; }
      this.emit();
    }
    persist() {
      if (!this.storage) { this.state.storageNotice = 'Your cart can’t be saved on this device. Keep this page open while choosing plants.'; return; }
      try {
        this.storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, pricingVersion: PRICING_VERSION, items: this.state.cart, fulfilment: this.state.fulfilment,
          checkout: this.requestId ? { requestId: this.requestId, fingerprint: this.requestFingerprint, pricingVersion: PRICING_VERSION, finished: this.state.checkoutFinished } : null }));
      } catch (_) { this.state.storageNotice = 'Your cart can’t be saved on this device. Keep this page open while choosing plants.'; }
    }
    cancelAttempt() {
      ++this.attempt;
      this.checkoutRequests.forEach(abort => abort.abort()); this.checkoutRequests.clear();
      this.state.busy = false; this.state.phase = '';
    }
    changedCart() {
      this.cancelAttempt(); this.requestId = null; this.requestFingerprint = null; this.state.error = ''; this.state.checkoutFinished = false;
      this.persist(); this.emit();
    }
    async request(url, options, checkout = false) {
      const abort = new AbortController(), timer = setTimeout(() => abort.abort(), 20000);
      if (checkout) this.checkoutRequests.add(abort);
      try {
        const response = await this.fetcher(url, { ...options, credentials: 'omit', cache: 'no-store', signal: abort.signal });
        if (!response.ok) {
          const error = new Error('Request failed');
          const body = await response.json().catch(() => null);
          if (response.status === 409 && body && ['checkout_already_finished', 'checkout_expired', 'prices_changed'].includes(body.error)) error.code = body.error;
          throw error;
        }
        return await response.json();
      } finally { clearTimeout(timer); this.checkoutRequests.delete(abort); }
    }
    async selectPlant(plant, size = 'tubestock') {
      const generation = ++this.generation;
      this.cancelAttempt();
      if (plant?.retailOffers?.length && !plant.retailOffers.some(o => o.size === size)) size = plant.retailOffers[0].size;
      Object.assign(this.state, { plant, status: this.endpoint && plant ? 'loading' : 'disabled', offers: [], size, quantity: '1', selectionError: '' });
      this.emit();
      if (!this.endpoint || !plant) return;
      try {
        const data = await this.request(this.endpoint + '?plant=' + encodeURIComponent(plant.scientificName), { method: 'GET' });
        if (generation !== this.generation) return;
        this.state.offers = validateOffers(data, plant.scientificName, plant.retailOffers);
        this.state.status = data.enabled === false ? 'disabled' : data.pricingVersion !== PRICING_VERSION ? 'stale' : this.state.offers.length ? 'ready' : 'unavailable';
      } catch (_) {
        if (generation !== this.generation) return;
        this.state.status = 'error'; this.state.selectionError = 'We couldn’t check this plant. Please try again.';
      }
      this.emit();
    }
    choose(field, value) {
      if (!['size', 'quantity'].includes(field)) return;
      this.state[field] = value; this.state.selectionError = ''; this.emit();
    }
    selectedOffer() {
      return this.state.status === 'ready' && this.state.offers.find(offer => offer.size === this.state.size);
    }
    addToCart() {
      const offer = this.selectedOffer(), quantity = Number(this.state.quantity);
      if (!this.state.catalogueReady || !offer || !validQuantity(quantity)) {
        this.state.selectionError = 'Choose a size and a quantity from 1 to 100.'; this.emit(); return false;
      }
      const existing = this.state.cart.find(line => line.itemId === offer.itemId);
      if ((existing && existing.quantity + quantity > 100) || (!existing && this.state.cart.length >= MAX_LINES)) {
        this.state.selectionError = existing ? 'You can add up to 100 of each plant and size.' : 'Your cart can hold up to 99 different plants and sizes.';
        this.emit(); return false;
      }
      if (existing) existing.quantity += quantity;
      else this.state.cart.push({ itemId: offer.itemId, scientificName: this.state.plant.scientificName, size: offer.size, priceCents: offer.priceCents, quantity });
      delete this.state.quantityErrors[offer.itemId];
      const switched = offer.size === '14cm' && this.state.fulfilment === 'post';
      if (offer.size === '14cm') this.state.fulfilment = 'pickup';
      this.state.notice = quantity + ' × ' + offer.scientificName + ' added to your cart.' + (switched ? ' Your whole order will be collected from Auburn because it includes a 14 cm pot.' : '');
      this.changedCart(); return true;
    }
    // Adds every plant in a pack as tubestock, or nothing at all: a pack is never
    // sold with a plant missing. Checkout still rechecks each plant and price.
    addPack(pack) {
      const fail = message => { this.state.error = message; this.emit(); return false; };
      const unavailable = 'This pack can’t be ordered online right now. Please contact the studio.';
      if (!this.state.catalogueReady || !pack || !Array.isArray(pack.plants) || !pack.plants.length) return fail(unavailable);
      const cart = this.state.cart.map(line => ({ ...line }));
      let count = 0;
      for (const [quantity, , scientificName] of pack.plants) {
        const plant = this.names.get(key(scientificName));
        const offer = plant?.retailOffers?.find(o => o.size === 'tubestock' && OFFER_ID.test(o.itemId) && validPrice(o.size, o.priceCents));
        if (!offer || !validQuantity(quantity)) return fail(unavailable);
        const existing = cart.find(line => line.itemId === offer.itemId);
        if (existing) existing.quantity += quantity;
        else cart.push({ itemId: offer.itemId, scientificName: plant.scientificName, size: offer.size, priceCents: offer.priceCents, quantity });
        count += quantity;
      }
      if (cart.length > MAX_LINES || cart.some(line => !validQuantity(line.quantity))) return fail('Your cart is too full to add this pack.');
      this.state.cart = cart; this.state.quantityErrors = {};
      this.state.notice = pack.title + ' is in your cart: ' + count + ' plants.';
      this.changedCart(); return true;
    }
    updateQuantity(itemId, value) {
      const line = this.state.cart.find(item => item.itemId === itemId);
      if (!line) return false;
      const quantity = Number(value);
      if (!validQuantity(quantity)) {
        this.cancelAttempt(); this.state.quantityErrors[itemId] = String(value); this.state.error = 'Use a whole number from 1 to 100 for each plant.';
        this.emit(); return false;
      }
      delete this.state.quantityErrors[itemId];
      if (line.quantity === quantity) { this.state.error = ''; this.emit(); return true; }
      line.quantity = quantity; this.state.notice = 'Cart quantity updated.'; this.changedCart(); return true;
    }
    remove(itemId) {
      const line = this.state.cart.find(item => item.itemId === itemId);
      if (!line) return;
      this.state.cart = this.state.cart.filter(item => item.itemId !== itemId);
      delete this.state.quantityErrors[itemId]; this.state.notice = line.scientificName + ' removed from your cart.'; this.changedCart();
    }
    chooseFulfilment(value) {
      if (!['post', 'pickup'].includes(value) || (value === 'post' && this.state.cart.some(line => line.size === '14cm'))) return false;
      if (this.state.fulfilment === value) return true;
      this.state.fulfilment = value; this.state.notice = value === 'post' ? 'Tubestock postage selected.' : 'Auburn collection selected.';
      this.changedCart(); return true;
    }
    clear() {
      this.state.cart = []; this.state.quantityErrors = {}; this.state.notice = 'Your cart is empty.';
      this.changedCart();
    }
    async checkout() {
      const order = orderFor(this.state);
      if (!this.endpoint || !order) return false;
      const attempt = ++this.attempt, signature = fingerprint(this.state.cart, this.state.fulfilment);
      const cart = this.state.cart.map(line => ({ ...line }));
      const current = () => attempt === this.attempt && signature === fingerprint(this.state.cart, this.state.fulfilment);
      this.state.busy = true; this.state.phase = 'checking'; this.state.error = ''; this.emit();
      try {
        const names = [...new Set(cart.map(line => line.scientificName))], checked = new Map();
        let cursor = 0;
        // Recheck every distinct plant, including restored cart lines, with a
        // small concurrency limit. No stored identity or price authorises a sale.
        await Promise.all(Array.from({ length: Math.min(4, names.length) }, async () => {
          while (cursor < names.length && current()) {
            const name = names[cursor++];
            const data = await this.request(this.endpoint + '?plant=' + encodeURIComponent(name), { method: 'GET' }, true);
            if (!current()) return;
            if (data.pricingVersion !== PRICING_VERSION || (order.fulfilment === 'post' && data.postageCents !== POSTAGE_CENTS)) {
              throw Object.assign(new Error('Prices changed'), { code: 'prices_changed' });
            }
            checked.set(name, validateOffers(data, name, this.names.get(key(name))?.retailOffers));
          }
        }));
        if (!current()) return false;
        for (const line of cart) {
          const offer = (checked.get(line.scientificName) || []).find(item => item.itemId === line.itemId && item.size === line.size && item.priceCents === line.priceCents);
          if (!offer || !offer.fulfilment.includes(order.fulfilment)) {
            const error = new Error('Unavailable plant'); error.publicMessage = 'We couldn’t confirm ' + line.scientificName + ' in this size. Remove it from your cart or try again.'; throw error;
          }
        }
        if (!this.requestId || this.requestFingerprint !== signature) {
          const requestId = this.makeId();
          if (!UUID.test(requestId)) throw new Error('Invalid request ID');
          this.requestId = requestId; this.requestFingerprint = signature;
          this.persist();
        }
        this.state.phase = 'opening'; this.emit();
        const result = await this.request(this.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...order, requestId: this.requestId }) }, true);
        if (!current()) return false;
        const url = checkoutURL(result.url);
        if (!url) throw new Error('Invalid checkout URL');
        this.onRedirect(url); return true;
      } catch (error) {
        if (!current()) return false;
        this.checkoutRequests.forEach(abort => abort.abort()); this.checkoutRequests.clear();
        this.state.busy = false; this.state.phase = '';
        if (error.code === 'prices_changed') {
          this.state.error = PRICES_CHANGED;
        } else if (error.code === 'checkout_already_finished') {
          this.state.checkoutFinished = true;
          this.state.error = 'This checkout has already finished. Check your Stripe receipt before ordering again. To start a new order, clear your cart and add your plants again.';
          this.persist();
        } else if (error.code === 'checkout_expired') {
          this.requestId = null; this.requestFingerprint = null;
          this.state.error = 'Your previous checkout expired. Your cart is still here. Select Continue to payment to start a new checkout.';
          this.persist();
        } else this.state.error = error.publicMessage || 'We couldn’t open payment. Your cart is still saved. Please try again.';
        this.emit(); return false;
      }
    }
  }

  function bindCartNavigation(controller, browser) {
    const id = value => browser.document.getElementById(value);
    function showCart() {
      const reducedMotion = browser.matchMedia && browser.matchMedia('(prefers-reduced-motion: reduce)').matches;
      id('cart').scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
      id('cart-title').focus({ preventScroll: true });
    }
    id('purchase-form').addEventListener('submit', event => {
      event.preventDefault();
      // addToCart renders the updated cart synchronously before returning true.
      if (controller.addToCart()) showCart();
    });
    id('cart-link').addEventListener('click', event => { event.preventDefault(); showCart(); });
  }

  const api = { PRICES, POSTAGE_CENTS, MAX_LINES, STORAGE_KEY, savedCart, fingerprint, checkoutReturnMessage, validEndpoint, checkoutURL, validateOffers, orderFor, orderTotalCents, PurchaseController, bindCartNavigation };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;
  const doc = root.document, id = value => doc.getElementById(value);
  let storage = null;
  try { storage = root.localStorage; } catch (_) { /* Cart still works in memory. */ }
  function node(tag, className, text) {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
  function renderReturnNotice() {
    const notice = id('checkout-return');
    if (!notice) return;
    const message = checkoutReturnMessage(root.location.search);
    notice.textContent = message; notice.hidden = !message;
  }
  function render(state) {
    // If a cached older HTML page is briefly paired with this script, leave its
    // disabled payment button in place instead of attaching a different flow.
    if (!id('cart-lines') || !id('add-to-cart')) return;
    const active = doc.activeElement;
    const focusedItem = active && active.dataset && active.dataset.cartQuantity;
    doc.querySelectorAll('input[name="plant-size"]').forEach(input => {
      const expected = state.plant?.retailOffers?.find(o => o.size === input.value);
      const label = input.closest('label');
      label.hidden = !expected;
      label.querySelector('b').textContent = expected ? money(expected.priceCents) : '—';
      input.checked = input.value === state.size;
      input.disabled = !expected;
    });
    id('plant-quantity').value = state.quantity;
    const selected = state.offers.find(offer => offer.size === state.size);
    let status = 'Online preorders are being prepared.';
    if (state.status === 'loading') status = 'Checking this plant…';
    if (state.status === 'stale') status = PRICES_CHANGED;
    if (state.status === 'ready' && selected) status = 'Available to preorder, subject to sourcing confirmation.';
    if (state.status === 'unavailable' || (state.status === 'ready' && !selected)) status = 'This size is temporarily unavailable to preorder.';
    if (state.status === 'error') status = 'This plant’s preorder options couldn’t be confirmed.';
    id('purchase-status').textContent = status;
    id('purchase-error').textContent = state.selectionError; id('purchase-error').hidden = !state.selectionError;
    id('add-to-cart').disabled = !state.catalogueReady || state.status !== 'ready' || !selected || !validQuantity(Number(state.quantity));
    id('availability-retry').hidden = !controller.endpoint || !['error', 'unavailable'].includes(state.status);
    const fragment = doc.createDocumentFragment();
    state.cart.forEach(line => {
      const row = node('li', 'cart-line'); row.dataset.cartItem = line.itemId;
      const details = node('div', 'cart-line-details');
      const title = node('a', 'cart-plant-name', line.scientificName);
      title.href = 'catalogue.html?plant=' + encodeURIComponent(line.scientificName); title.dataset.plant = line.scientificName;
      details.append(title, node('p', 'cart-format', formatLabel(line.size) + ' · ' + money(line.priceCents) + ' each'));
      const controls = node('div', 'cart-line-controls'), label = node('label', 'cart-quantity');
      label.append(node('span', '', 'Quantity'));
      const input = node('input'); input.type = 'number'; input.inputMode = 'numeric'; input.min = '1'; input.max = '100'; input.step = '1';
      input.value = Object.hasOwn(state.quantityErrors, line.itemId) ? state.quantityErrors[line.itemId] : line.quantity;
      input.dataset.cartQuantity = line.itemId; input.setAttribute('aria-label', 'Quantity for ' + line.scientificName + ', ' + formatLabel(line.size));
      if (Object.hasOwn(state.quantityErrors, line.itemId)) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', 'cart-error'); }
      label.append(input);
      const remove = node('button', 'cart-remove', 'Remove'); remove.type = 'button'; remove.dataset.cartRemove = line.itemId;
      remove.setAttribute('aria-label', 'Remove ' + line.scientificName + ', ' + formatLabel(line.size));
      controls.append(label, node('p', 'cart-line-total', money(line.priceCents * line.quantity)), remove);
      row.append(details, controls); fragment.append(row);
    });
    id('cart-lines').replaceChildren(fragment);
    if (focusedItem) {
      const replacement = doc.querySelector('[data-cart-quantity="' + focusedItem + '"]');
      if (replacement) replacement.focus({ preventScroll: true });
    }
    const count = state.cart.reduce((sum, line) => sum + line.quantity, 0), hasPots = state.cart.some(line => line.size === '14cm');
    id('cart-count').textContent = count;
    id('cart-link').setAttribute('aria-label', 'View cart, ' + count + ' plants');
    id('cart-empty').hidden = !!count; id('cart-filled').hidden = !count; id('clear-cart').hidden = !count;
    id('cart-status').textContent = state.notice;
    id('cart-storage-note').textContent = state.storageNotice; id('cart-storage-note').hidden = !state.storageNotice;
    id('cart-error').textContent = state.error; id('cart-error').hidden = !state.error;
    id('cart-fulfilment').value = state.fulfilment;
    id('cart-fulfilment').querySelector('[value="post"]').disabled = hasPots;
    id('cart-fulfilment-note').textContent = hasPots ? 'Your cart includes a 14 cm pot, so the whole order is for collection from 140 Auburn Road, Hawthorn.' :
      state.fulfilment === 'pickup' ? 'Collect your whole order from 140 Auburn Road, Hawthorn.' : 'Flat postage for your whole tubestock order. Delivery details are collected securely at checkout.';
    const subtotal = state.cart.reduce((sum, line) => sum + line.priceCents * line.quantity, 0);
    id('cart-subtotal').textContent = money(subtotal);
    id('cart-delivery-label').textContent = state.fulfilment === 'post' ? 'Postage' : 'Auburn collection';
    id('cart-delivery').textContent = state.fulfilment === 'post' ? money(POSTAGE_CENTS) : 'No charge';
    const total = orderTotalCents(state);
    id('cart-total').textContent = total === null ? 'Check quantities' : money(total);
    id('cart-checkout').disabled = !controller.endpoint || !orderFor(state);
    id('cart-checkout').textContent = state.busy ? (state.phase === 'checking' ? 'Checking your cart…' : 'Opening payment…') : 'Continue to payment';
  }
  const controller = new PurchaseController({ endpoint: (root.PLANTS_OF_PLACE_COMMERCE || {}).endpoint,
    fetcher: root.fetch.bind(root), makeId: () => root.crypto.randomUUID(), storage, onChange: render, onRedirect: url => root.location.assign(url) });
  if (!id('cart-lines') || !id('add-to-cart')) return;
  renderReturnNotice(); render(controller.state);
  // A pack's "Buy this pack" button opens catalogue.html?pack=<EVC code>.
  function addPackFromURL() {
    const url = new URL(root.location.href), code = url.searchParams.get('pack');
    if (!code) return;
    // Taken out of the address first, so a refresh or Back can't add it twice.
    url.searchParams.delete('pack'); root.history.replaceState(null, '', url.pathname + url.search + url.hash);
    root.fetch('data/plant-packs.json', { credentials: 'omit' }).then(response => response.ok ? response.json() : {}).catch(() => ({})).then(packs => {
      controller.addPack(Object.hasOwn(packs, code) ? packs[code] : null);
      id('cart').scrollIntoView({ block: 'start' }); id('cart-title').focus({ preventScroll: true });
    });
  }
  root.addEventListener('plantsofplace:catalogue', event => { controller.setCatalogue(event.detail.taxa); addPackFromURL(); });
  root.addEventListener('plantsofplace:selection', event => { renderReturnNotice(); return controller.selectPlant(event.detail.plant); });
  root.addEventListener('storage', event => { if (event.key === STORAGE_KEY) controller.restoreFromStorage(event.newValue); });
  root.addEventListener('pageshow', event => { if (event.persisted) { controller.cancelAttempt(); renderReturnNotice(); controller.emit(); } });
  doc.querySelectorAll('input[name="plant-size"]').forEach(input => input.addEventListener('change', () => controller.choose('size', input.value)));
  id('plant-quantity').addEventListener('input', event => controller.choose('quantity', event.target.value));
  // A stock retry must keep the chosen size and its photos in sync.
  id('availability-retry').addEventListener('click', () => controller.selectPlant(controller.state.plant, controller.state.size));
  bindCartNavigation(controller, root);
  id('cart-form').addEventListener('submit', event => { event.preventDefault(); controller.checkout(); });
  id('cart-fulfilment').addEventListener('change', event => controller.chooseFulfilment(event.target.value));
  id('cart-lines').addEventListener('input', event => { if (event.target.dataset.cartQuantity) controller.updateQuantity(event.target.dataset.cartQuantity, event.target.value); });
  id('cart-lines').addEventListener('click', event => {
    const remove = event.target.closest('[data-cart-remove]');
    if (!remove) return;
    const rows = controller.state.cart, index = rows.findIndex(line => line.itemId === remove.dataset.cartRemove);
    const next = (rows[index + 1] || rows[index - 1] || {}).itemId;
    controller.remove(remove.dataset.cartRemove);
    const target = next && doc.querySelector('[data-cart-quantity="' + next + '"]');
    (target || id('cart-title')).focus({ preventScroll: true });
  });
  id('clear-cart').addEventListener('click', () => { controller.clear(); id('cart-title').focus({ preventScroll: true }); });
})(typeof window === 'undefined' ? globalThis : window);
