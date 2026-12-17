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
  const api = { nameKey, catalogueURL, plantParameter, findPlant, filterPlants };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;

  const doc = root.document;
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

  function cardReference(card) {
    const photo = photos[card.dataset.plant];
    if (!photo || card.querySelector('.plant-photo')) return;
    const frame = element('span', 'plant-photo');
    const img = doc.createElement('img');
    img.loading = 'lazy'; img.alt = ''; img.src = photo.url.replace('/medium.', '/small.');
    frame.append(img); card.prepend(frame);
  }

  function selectedReference() {
    const figure = byId('selected-photo').querySelector('figure');
    const photo = selected && photos[selected.scientificName];
    if (!photo || !figure || !figure.hidden) return;
    const img = doc.createElement('img');
    img.alt = selected.scientificName; img.src = photo.url;
    const caption = doc.createElement('figcaption');
    const source = element('a', '', photo.attribution || 'iNaturalist contributor');
    source.href = 'https://www.inaturalist.org/photos/' + photo.photo_id;
    const licence = element('a', '', photo.license.toUpperCase().replaceAll('-', ' '));
    licence.href = photo.license === 'cc0' ? 'https://creativecommons.org/publicdomain/zero/1.0/'
      : 'https://creativecommons.org/licenses/' + photo.license.slice(3) + '/4.0/';
    licence.rel = 'license';
    caption.append('Botanical reference · ', source, ' · ', licence, ' · via iNaturalist');
    figure.append(img, caption);
    figure.hidden = false;
  }

  function showSelectedSize() {
    if (!selected) return;
    // Detach the old figure immediately. Any in-flight image from the previous
    // size or species can no longer replace this reference when it finishes.
    const figure = element('figure', 'selection-photo');
    figure.dataset.plantGallery = selected.scientificName;
    figure.dataset.plantSize = doc.querySelector('input[name="plant-size"]:checked')?.value || 'tubestock';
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
      card.append(element('p', 'plant-meta', taxon.layers.join(' · ') + '\n' + taxon.evcs.length + (taxon.evcs.length === 1 ? ' plant community' : ' plant communities')));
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
    byId('plant-not-found').hidden = !!selected || (!route.name && !route.invalid);
    if (selected) {
      byId('selected-name').textContent = selected.scientificName;
      byId('selected-common').textContent = selected.commonNames.join(' · ');
      byId('selected-common').hidden = selected.commonNames.length === 0;
      byId('selected-layer').textContent = selected.layers.join(' · ');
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
    root.dispatchEvent(new CustomEvent('plantsofplace:selection', {
      detail: { plant: selected, catalogueURL: selected ? catalogueURL(selected.scientificName) : null }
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
  root.fetch('data/plant-images.json', { credentials: 'omit' }).then(r => r.ok ? r.json() : {}).then(d => {
    photos = (d && d.photos) || {};
    selectedReference();
    byId('plant-list').querySelectorAll('.plant-card').forEach(cardReference);
  }).catch(() => {});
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
