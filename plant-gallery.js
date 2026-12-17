(function (root) {
  'use strict';

  // Only published size galleries are read. No Counter session, stock or customer data.
  const origin = 'https://etusezzqkjvbyackadag.supabase.co';
  const publicKey = 'sb_publishable_l39cEER1HlCOOZ_rBXS9HQ_EElvijk5';
  const bucket = origin + '/storage/v1/object/public/plant-species-photos/';
  const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
  const path = new RegExp('^' + uuid + '/' + uuid + '\\.jpg$');

  function galleries(rows) {
    const byName = new Map();
    if (!Array.isArray(rows)) return byName;
    for (const row of rows) {
      const name = row && row.scientific_name;
      if (typeof name !== 'string' || !name || !Array.isArray(row.image_urls)) continue;
      const size = row.plant_size;
      if (size !== '14cm' && size !== 'tubestock') continue;
      const photos = [];
      let folder;
      for (const url of row.image_urls) {
        if (typeof url !== 'string' || !url.startsWith(bucket) || !path.test(url.slice(bucket.length))) continue;
        // Each pot size has a separate gallery directory.
        folder ||= url.slice(0, url.lastIndexOf('/') + 1);
        if (!url.startsWith(folder)) continue;
        if (!photos.includes(url)) photos.push(url);
        if (photos.length === 3) break;
      }
      if (!photos.length) continue;
      if (!byName.has(name)) byName.set(name, new Map());
      byName.get(name).set(size, { size, urls: photos });
    }
    return byName;
  }

  // Only cards and general species pages may choose a representative size.
  // A specific selection with no photos keeps its botanical reference.
  function galleryFor(index, name, size) {
    const sizes = index.get(name);
    if (!sizes) return;
    if (size === undefined) return sizes.get('14cm') || sizes.get('tubestock');
    return sizes.get(size);
  }

  async function publishedPhotos(fetch) {
    const response = await fetch(origin + '/rest/v1/rpc/plant_size_gallery', {
      method: 'POST', headers: { apikey: publicKey, 'Content-Type': 'application/json' },
      body: '{}', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
    });
    return galleries(response.ok ? await response.json() : []);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { galleries, galleryFor, publishedPhotos };
  const doc = root.document;
  if (!doc || !root.fetch) return;

  let photos = new Map();
  const started = new WeakSet();
  // On the home page and catalogue the reference map loads asynchronously.
  // Static pages already contain the credited photographs at first paint.
  const dynamic = doc.querySelector('#strata, #plant-list');
  const waitingForReferences = () => dynamic && !dynamic.hasAttribute('data-references-ready');

  // Keep the existing photograph and credit together until a replacement has loaded.
  function load(target, urls, display) {
    let index = 0;
    let current;
    function show(direction) {
      if (current && current.src === urls[index]) return display(current, urls, index);
      const img = doc.createElement('img');
      img.referrerPolicy = 'no-referrer';
      img.onload = () => {
        img.onload = img.onerror = null;
        current = img;
        if (target.isConnected) display(img, urls, index);
      };
      img.onerror = () => {
        if (!target.isConnected) return;
        urls.splice(index, 1);
        if (urls.length) {
          index = (index + urls.length + (direction < 0 ? -1 : 0)) % urls.length;
          show(direction);
        }
      };
      img.src = urls[index];
    }
    show(1);
    return direction => {
      index = (index + direction + urls.length) % urls.length;
      show(direction);
    };
  }

  function detail(figure) {
    if (waitingForReferences() || started.has(figure) || figure.querySelector('img')) return;
    const name = figure.dataset.plantGallery;
    const gallery = galleryFor(photos, name, figure.dataset.plantSize);
    if (!gallery) return;
    started.add(figure);
    const urls = gallery.urls.slice();
    const label = gallery.size === '14cm' ? '14 cm pot' : 'Tubestock';
    const stage = doc.createElement('div');
    stage.className = 'studio-stage';
    const caption = doc.createElement('figcaption');
    caption.textContent = label + ' · Gardener & Son · Auburn studio';
    const position = doc.createElement('span');
    position.className = 'studio-position';
    position.setAttribute('aria-live', 'polite');
    position.setAttribute('aria-atomic', 'true');
    let pending = true;
    function move(direction) {
      if (pending || urls.length < 2) return;
      pending = true;
      navigate(direction);
    }
    for (const direction of [-1, 1]) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', direction < 0 ? 'Previous photo' : 'Next photo');
      button.addEventListener('click', () => move(direction));
      stage.append(button);
    }
    stage.append(position);
    stage.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      move(event.key === 'ArrowLeft' ? -1 : 1);
    });
    const navigate = load(figure, urls, (img, available, index) => {
      pending = false;
      img.alt = name + ' · ' + label + ' at the Auburn studio';
      stage.style.setProperty('--photo-ratio', String(img.naturalWidth / img.naturalHeight));
      if (!stage.isConnected) {
        figure.replaceChildren(stage, caption);
        figure.hidden = false;
        if (figure.classList.contains('photo')) figure.parentElement.classList.add('hero-grid');
      }
      if (available.length === 1) {
        stage.replaceChildren(img);
      } else {
        stage.querySelector('img')?.remove();
        stage.prepend(img);
        position.textContent = 'Photo ' + (index + 1) + ' of ' + available.length;
      }
    });
  }

  function thumbnail(card, name) {
    load(card, galleryFor(photos, name).urls.slice(), img => {
      img.alt = '';
      const home = card.classList.contains('card');
      const list = card.classList.contains('plant-card');
      const frame = doc.createElement(home ? 'div' : 'span');
      frame.className = home ? 'card-photo' : list ? 'plant-photo' : 'th';
      frame.append(img);
      card.querySelector('.card-photo, .glyph, .plant-photo, .th')?.remove();
      if (!home && !list) card.classList.add('has-th');
      card.prepend(frame);
    });
  }

  // Defer full-size studio downloads until cards approach the viewport. Rebuilding
  // the catalogue for a search or switching palettes drops old observation targets.
  const observer = root.IntersectionObserver && new root.IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !target.isConnected || started.has(target)) continue;
      observer.unobserve(target);
      started.add(target);
      thumbnail(target, target.dataset.studioSpecies);
    }
  }, { rootMargin: '300px' });

  function refresh() {
    if (!photos.size || waitingForReferences()) return;
    doc.querySelectorAll('figure[data-plant-gallery]').forEach(detail);
    observer?.disconnect();
    for (const card of doc.querySelectorAll('.plant-card[data-plant], #strata .card, ul.links a[href^="/plants/"]')) {
      if (started.has(card) || card.querySelector('.card-photo img, .plant-photo img, .th img')) continue;
      const name = card.dataset.plant || card.querySelector('.bot, .s')?.textContent;
      if (!photos.has(name)) continue;
      if (observer) {
        card.dataset.studioSpecies = name;
        observer.observe(card);
      } else {
        started.add(card);
        thumbnail(card, name);
      }
    }
  }

  root.PlantGallery = { refresh, detail };
  publishedPhotos(root.fetch.bind(root)).then(data => {
    photos = data;
    refresh();
  }).catch(() => { /* Offline or unpublished gallery: leave botanical references intact. */ });
})(typeof window === 'undefined' ? globalThis : window);
