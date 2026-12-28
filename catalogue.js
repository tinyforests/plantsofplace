(function (root) {
  'use strict';

  const CATALOGUE_URL = 'https://plantsofplace.com/catalogue.html';
  // Case and whitespace are presentation differences. Taxonomic qualifiers,
  // subspecies, varieties and punctuation remain part of the exact match.
  function nameKey(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }
  function catalogueURL(scientificName) {
    return CATALOGUE_URL + '?plant=' + encodeURIComponent(scientificName);
  }
  function plantParameter(search) {
    const params = new URLSearchParams(search);
    const values = params.getAll('plant');
    if (values.length !== 1) return { name: '', invalid: values.length > 1 };
    return { name: values[0], invalid: !nameKey(values[0]) };
  }
  function findPlant(taxa, scientificName) {
    const key = nameKey(scientificName);
    return key ? taxa.find(taxon => nameKey(taxon.scientificName) === key) || null : null;
  }
  function filterPlants(taxa, query) {
    const words = nameKey(query).split(' ').filter(Boolean);
    if (!words.length) return taxa;
    return taxa.filter(taxon => {
      const fields = [
        taxon.scientificName, ...taxon.commonNames,
        ...taxon.evcs.map(evc => 'EVC ' + evc.code + ' ' + evc.name)
      ].map(nameKey);
      return fields.some(field => words.every(word => field.includes(word)));
    });
  }
  // The studio can describe plants outside the ecological palettes. This
  // optional, public feed is never used to construct checkout offers.
  async function publicRows(fetch, rpc) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch('https://etusezzqkjvbyackadag.supabase.co/rest/v1/rpc/' + rpc, {
        method: 'POST', body: '{}', cache: 'no-store', signal: controller.signal,
        headers: { apikey: 'sb_publishable_l39cEER1HlCOOZ_rBXS9HQ_EElvijk5', 'Content-Type': 'application/json' },
        credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
      });
      const result = response.ok ? await response.json() : [];
      return Array.isArray(result) ? result : [];
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
  const studioListings = fetch => publicRows(fetch, 'plant_studio_listings');
  const validSize = value => value === '14cm' || value === 'tubestock';
  async function auburnStock(fetch) {
    const rows = await publicRows(fetch, 'plant_in_stock');
    const result = new Map();
    for (const row of rows) {
      const name = row?.scientific_name;
      if (typeof name !== 'string' || !name || !validSize(row.plant_size)) continue;
      if (!result.has(name)) result.set(name, new Set());
      result.get(name).add(row.plant_size);
    }
    return result;
  }
  function mergeListings(original, rows) {
    const known = new Set(original.map(item => nameKey(item.scientificName)));
    const additions = new Map();
    for (const row of rows) {
      const name = row?.scientific_name;
      if (typeof name !== 'string' || !name.trim() || name.length > 250 ||
          /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(name) || !Array.isArray(row.sizes)) continue;
      const key = nameKey(name);
      if (known.has(key)) continue;
      for (const size of row.sizes) {
        if (!validSize(size?.plant_size) ||
            !Number.isSafeInteger(size.price_cents) || size.price_cents < 1) continue;
        if (!additions.has(key)) additions.set(key, {
          scientificName: name, commonNames: [], layers: [], evcs: [], studioSizes: []
        });
        const sizes = additions.get(key).studioSizes;
        if (!sizes.some(item => item.size === size.plant_size)) {
          sizes.push({ size: size.plant_size, cents: size.price_cents,
            inStock: typeof size.in_stock === 'boolean' ? size.in_stock : null });
        }
      }
    }
    if (!additions.size) return original;
    return [...original, ...additions.values()].sort((a, b) => a.scientificName.localeCompare(b.scientificName, 'en-AU'));
  }
  const sizeName = size => size === '14cm' ? '14 cm pot' : 'Tubestock';
  const sizePrice = cents => '$' + (cents / 100).toFixed(2);
  const studioPrices = plant => plant.studioSizes.map(item => sizeName(item.size) + ' ' + sizePrice(item.cents)).join(' · ');
  const stockText = value => value === true ? 'In stock at Auburn'
    : value === false ? 'Out of stock at Auburn' : 'Enquire about availability';
  function enquiryURL(name, size) {
    return 'mailto:hello@gardenerandson.com?subject=' + encodeURIComponent('Plant enquiry — ' + name + ' — ' + sizeName(size));
  }
  // iNaturalist supplies dedicated renditions; never stretch a tiny list thumbnail
  // across a retail product card. Other licensed sources retain their original URL.
  function referencePhotoURL(url, size) {
    return String(url || '').replace(/^(https:\/\/inaturalist-open-data\.s3\.amazonaws\.com\/photos\/\d+\/)(?:small|medium|large)\.(jpe?g|png)$/i, '$1' + size + '.$2');
  }
  const api = { nameKey, catalogueURL, plantParameter, findPlant, filterPlants, studioListings, mergeListings, studioPrices, enquiryURL, auburnStock, stockText, referencePhotoURL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;

  const doc = root.document;
  const loadingStudio = false;
  let taxa = [];
  let photos = {};
  let selected = null;
  const byId = id => doc.getElementById(id);
  function element(tag, className, value) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  let stock = new Map();
  function showCardStock(card) {
    if (card.dataset.studio || card.querySelector('.auburn-stock')) return;
    const sizes = stock.get(card.dataset.plant);
    if (sizes) card.append(element('p', 'auburn-stock', 'In stock at Auburn · ' + Array.from(sizes, sizeName).join(', ')));
  }
  function showPreorderStock() {
    const sizes = stock.get(selected?.scientificName);
    byId('plant-purchase').querySelectorAll('input[name="plant-size"]').forEach(input => {
      const label = input.closest('label').querySelector('.auburn-stock');
      label.hidden = !sizes?.has(input.value);
    });
  }
  auburnStock(root.fetch.bind(root)).then(result => {
    stock = result;
    showPreorderStock();
    byId('plant-list').querySelectorAll('.plant-card').forEach(showCardStock);
  });

  function displayReference(img, photo, detail) {
    const medium = referencePhotoURL(photo.url, 'medium');
    const large = referencePhotoURL(photo.url, 'large');
    img.decoding = 'async';
    img.src = detail ? large : medium;
    if (!detail && medium !== large) img.srcset = medium + ' 1x, ' + large + ' 2x';
    if (medium !== large) img.addEventListener('error', () => {
      img.removeAttribute('srcset');
      if (img.src !== medium) img.src = medium;
    }, { once: true });
  }
  function cardReference(card) {
    if (!Object.hasOwn(photos, card.dataset.plant)) return;
    const photo = photos[card.dataset.plant];
    if (!photo || card.querySelector('.plant-photo')) return;
    const frame = element('span', 'plant-photo');
    const img = doc.createElement('img');
    img.loading = 'lazy'; img.alt = ''; displayReference(img, photo, false);
    frame.append(img); card.prepend(frame);
  }

  function selectedReference() {
    if (!selected || !Object.hasOwn(photos, selected.scientificName)) return;
    const figure = byId('selected-photo').querySelector('figure');
    const photo = selected && photos[selected.scientificName];
    if (!photo || !figure || !figure.hidden) return;
    const img = doc.createElement('img');
    img.alt = selected.scientificName; displayReference(img, photo, true);
    const caption = doc.createElement('figcaption');
    const atlas = photo.ala_id;
    const commons = typeof photo.commons_url === 'string' && /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(photo.commons_url);
    const provider = commons ? 'Wikimedia Commons' : atlas ? 'Atlas of Living Australia' : 'iNaturalist';
    const source = element('a', '', photo.attribution || provider);
    source.href = commons ? photo.commons_url : atlas ? 'https://images.ala.org.au/image/' + atlas : 'https://www.inaturalist.org/photos/' + photo.photo_id;
    const licence = element('a', '', commons && photo.licenseLabel ? photo.licenseLabel : photo.license.toUpperCase().replaceAll('-', ' '));
    licence.href = commons && /^https:\/\/creativecommons\.org\/(?:licenses|publicdomain)\//.test(photo.licenseUrl || '') ? photo.licenseUrl : photo.license === 'cc-by-3.0-au' ? 'https://creativecommons.org/licenses/by/3.0/au/'
      : photo.license === 'cc0' ? 'https://creativecommons.org/publicdomain/zero/1.0/'
      : 'https://creativecommons.org/licenses/' + photo.license.slice(3) + '/4.0/';
    licence.rel = 'license';
    caption.append('Botanical reference · ', source, ' · ', licence, ' · via ' + provider);
    if (photo.note) caption.append(' · ' + photo.note);
    figure.append(img, caption);
    figure.hidden = false;
  }

  function showStudioSizes(plant) {
    const fieldset = byId('studio-sizes');
    fieldset.replaceChildren(element('legend', '', 'Choose your size'));
    const first = plant.studioSizes.find(item => item.inStock) || plant.studioSizes[0];
    plant.studioSizes.forEach(({ size, cents, inStock }) => {
      const label = element('label', 'size-option');
      const input = element('input');
      input.type = 'radio';
      input.name = 'studio-size';
      input.value = size;
      input.checked = size === first.size;
      input.addEventListener('change', showSelectedSize);
      const copy = element('span');
      copy.append(element('strong', '', sizeName(size)), element('small', inStock ? 'auburn-stock' : '', stockText(inStock)));
      label.append(input, copy, element('b', '', sizePrice(cents)));
      fieldset.append(label);
    });
  }

  function showSelectedSize() {
    if (!selected) return;
    // Detach the old figure immediately. Any in-flight image from the previous
    // size or species can no longer replace this reference when it finishes.
    const figure = element('figure', 'selection-photo');
    figure.dataset.plantGallery = selected.scientificName;
    if (selected.studioSizes) {
      const size = byId('studio-sizes').querySelector('input:checked').value;
      figure.dataset.plantSize = size;
      byId('studio-enquiry').href = enquiryURL(selected.scientificName, size);
    } else {
      figure.dataset.plantSize = doc.querySelector('input[name="plant-size"]:checked')?.value || 'tubestock';
    }
    figure.hidden = true;
    byId('selected-photo').replaceChildren(figure);
    selectedReference();
    root.PlantGallery?.detail?.(figure);
  }

  function applyOrder() {
    if (byId('plant-order').value === 'recent') root.PlantOrder?.apply(byId('plant-list'));
  }

  function renderList() {
    const visible = filterPlants(taxa, byId('plant-search').value);
    const fragment = doc.createDocumentFragment();
    visible.forEach(taxon => {
      const card = element('a', 'plant-card');
      card.href = 'catalogue.html?plant=' + encodeURIComponent(taxon.scientificName);
      card.dataset.plant = taxon.scientificName;
      if (selected && nameKey(selected.scientificName) === nameKey(taxon.scientificName)) card.setAttribute('aria-current', 'true');
      cardReference(card);
      card.append(element('h3', '', taxon.scientificName));
      if (taxon.commonNames.length) card.append(element('p', 'plant-common', taxon.commonNames.join(' · ')));
      if (taxon.studioSizes) {
        card.dataset.studio = 'true';
        const prices = element('div', 'plant-meta studio-prices');
        for (const { size, cents, inStock } of taxon.studioSizes) {
          const line = element('p', '', sizeName(size) + ' · ' + sizePrice(cents));
          line.append(element('span', inStock ? 'auburn-stock' : '', stockText(inStock)));
          prices.append(line);
        }
        card.append(prices);
      } else {
        card.append(element('p', 'plant-meta', taxon.retailOffers.map(o => sizeName(o.size) + ' ' + sizePrice(o.priceCents)).join(' · ') + (taxon.evcs.length ? '\n' + taxon.evcs.length + (taxon.evcs.length === 1 ? ' mapped plant community' : ' mapped plant communities') : '')));
        showCardStock(card);
      }
      fragment.append(card);
    });
    byId('plant-list').replaceChildren(fragment);
    applyOrder();
    byId('plant-list').hidden = visible.length === 0;
    byId('no-results').hidden = visible.length !== 0;
    byId('catalogue-count').textContent = visible.length === taxa.length ? taxa.length + ' plants' : visible.length + ' of ' + taxa.length + ' plants';
    byId('clear-search').hidden = !byId('plant-search').value;
    root.PlantGallery?.refresh();
  }

  function selectFromURL(focus) {
    const route = plantParameter(root.location.search);
    selected = route.invalid ? null : findPlant(taxa, route.name);
    byId('selected-photo').replaceChildren();
    byId('selected-plant').hidden = !selected;
    byId('plant-not-found').hidden = !!selected || (!route.invalid && (!route.name || loadingStudio));
    if (selected) {
      const studio = !!selected.studioSizes;
      byId('plant-purchase').hidden = studio;
      byId('plant-studio').hidden = !studio;
      if (studio) showStudioSizes(selected);
      else showPreorderStock();
      byId('selected-evcs').closest('details').hidden = !selected.evcs.length;
      byId('selected-layer').hidden = !selected.layers.length;
      byId('selected-name').textContent = selected.scientificName;
      byId('selected-common').textContent = selected.commonNames.join(' · ');
      byId('selected-common').hidden = selected.commonNames.length === 0;
      byId('selected-layer').textContent = selected.layers.join(' · ');
      let photoReference = null;
      try {
        const url = new URL(selected.supplierPhotoUrl);
        if (url.origin === 'https://www.kuranga.com.au' && (url.pathname.startsWith('/plant/') || url.pathname === '/plant-finder/all-plants/')) photoReference = url.href;
      } catch {}
      const supplierPhoto = byId('supplier-photo-reference');
      supplierPhoto.hidden = !photoReference;
      if (photoReference) byId('supplier-photo-link').href = photoReference;
      else byId('supplier-photo-link').removeAttribute('href');

      const list = doc.createDocumentFragment();
      selected.evcs.forEach(evc => {
        const item = element('li');
        item.append(element('span', 'evc-code', 'EVC ' + evc.code), element('span', '', evc.name));
        list.append(item);
      });
      byId('selected-evcs').replaceChildren(list);
      doc.title = selected.scientificName + ' — Plants of Place';
      if (focus) {
        byId('selected-plant').scrollIntoView({ behavior: root.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        byId('selected-name').focus({ preventScroll: true });
      }
    } else {
      byId('missing-name').textContent = route.invalid ? 'This plant link is incomplete. Please choose a plant below.' : route.name;
      doc.title = 'Plant catalogue — Plants of Place';
    }
    byId('plant-list').querySelectorAll('.plant-card').forEach(card => {
      if (selected && card.dataset.plant === selected.scientificName) card.setAttribute('aria-current', 'true');
      else card.removeAttribute('aria-current');
    });
    // Selecting a plant leaves the independent saved cart intact.
    const preorder = selected?.studioSizes ? null : selected;
    root.dispatchEvent(new CustomEvent('plantsofplace:selection', {
      detail: { plant: preorder, catalogueURL: preorder ? catalogueURL(preorder.scientificName) : null }
    }));
    // The purchase controller sets the checked radio synchronously on selection.
    showSelectedSize();
  }

  doc.querySelectorAll('input[name="plant-size"]').forEach(input => input.addEventListener('change', showSelectedSize));
  byId('search-form').addEventListener('submit', event => event.preventDefault());
  byId('plant-search').addEventListener('input', renderList);
  byId('plant-order').addEventListener('change', renderList);
  root.PlantOrder?.ready.then(available => {
    if (!available) return;
    byId('plant-order-control').hidden = false;
    applyOrder();
  });
  byId('clear-search').addEventListener('click', () => {
    byId('plant-search').value = '';
    renderList();
    byId('plant-search').focus();
  });
  doc.addEventListener('click', event => {
    const card = event.target.closest('a[data-plant]');
    if (!card || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    // Only the botanical name travels in the link. No address or recipient data.
    root.history.pushState(null, '', 'catalogue.html?plant=' + encodeURIComponent(card.dataset.plant));
    selectFromURL(true);
  });
  root.addEventListener('popstate', () => selectFromURL(false));
  root.fetch('data/plant-images.json?v=c82cf392191e', { credentials: 'omit' }).then(r => r.ok ? r.json() : {}).then(d => {
    photos = (d && d.photos) || {};
    selectedReference();
    byId('plant-list').querySelectorAll('.plant-card').forEach(cardReference);
  }).catch(() => {}).finally(() => {
    byId('plant-list').setAttribute('data-references-ready', '');
    root.PlantGallery?.refresh();
  });
  root.fetch('data/email-species.json', { credentials: 'omit' }).then(response => {
    if (!response.ok) throw new Error('Catalogue unavailable');
    return response.json();
  }).then(data => {
    if (!Array.isArray(data.taxa) || !data.taxa.length) throw new Error('Empty catalogue');
    taxa = data.taxa;
    root.dispatchEvent(new CustomEvent('plantsofplace:catalogue', { detail: { taxa } }));
    byId('plant-search').disabled = false;
    // Community pages link here with ?q=EVC <code> to pre-filter the list.
    const query = new URLSearchParams(root.location.search).get('q');
    if (query) byId('plant-search').value = query.slice(0, 80);
    renderList();
    selectFromURL(false);
  }).catch(() => {
    byId('catalogue-error').hidden = false;
    byId('catalogue-count').textContent = 'Catalogue unavailable';
  });
})(typeof window === 'undefined' ? globalThis : window);
