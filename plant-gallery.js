(function (root) {
  'use strict';

  // Only the published species gallery is read. No Counter session, stock or customer data.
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
      const photos = [];
      let folder;
      for (const url of row.image_urls) {
        if (typeof url !== 'string' || !url.startsWith(bucket) || !path.test(url.slice(bucket.length))) continue;
        // All slots of one species must come from the same species directory.
        folder ||= url.slice(0, url.lastIndexOf('/') + 1);
        if (!url.startsWith(folder)) continue;
        if (!photos.includes(url)) photos.push(url);
        if (photos.length === 3) break;
      }
      if (photos.length) byName.set(name, photos);
    }
    return byName;
  }

  async function publishedPhotos(fetch) {
    const response = await fetch(origin + '/rest/v1/rpc/plant_species_gallery', {
      method: 'POST', headers: { apikey: publicKey, 'Content-Type': 'application/json' },
      body: '{}', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
    });
    return galleries(response.ok ? await response.json() : []);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { galleries, publishedPhotos };
  const doc = root.document;
  if (!doc || !root.fetch) return;

  let photos = new Map();
  const started = new WeakSet();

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

  function detail(figure, name, urls) {
    const stage = doc.createElement('div');
    stage.className = 'studio-stage';
    const caption = doc.createElement('figcaption');
    caption.textContent = 'Gardener & Son · Auburn studio';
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
      img.alt = name + ' at the Auburn studio';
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

  function thumbnail(card, urls) {
    load(card, urls, img => {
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
      thumbnail(target, photos.get(target.dataset.studioSpecies).slice());
    }
  }, { rootMargin: '300px' });

  function refresh() {
    if (!photos.size) return;
    for (const figure of doc.querySelectorAll('figure[data-plant-gallery]')) {
      const name = figure.dataset.plantGallery;
      if (!started.has(figure) && photos.has(name)) {
        started.add(figure);
        detail(figure, name, photos.get(name).slice());
      }
    }
    observer?.disconnect();
    for (const card of doc.querySelectorAll('.plant-card[data-plant], #strata .card, ul.links a[href^="/plants/"]')) {
      if (started.has(card)) continue;
      const name = card.dataset.plant || card.querySelector('.bot, .s')?.textContent;
      if (!photos.has(name)) continue;
      if (observer) {
        card.dataset.studioSpecies = name;
        observer.observe(card);
      } else {
        started.add(card);
        thumbnail(card, photos.get(name).slice());
      }
    }
  }

  root.PlantGallery = { refresh };
  publishedPhotos(root.fetch.bind(root)).then(data => {
    photos = data;
    refresh();
  }).catch(() => { /* Offline or unpublished gallery: leave botanical references intact. */ });
})(typeof window === 'undefined' ? globalThis : window);
