(function (root) {
  'use strict';

  // This public feed carries only scientific names. A ranking can move
  // existing plants, but it can never add a species or change an offer.
  async function recentSpecies(fetch) {
    const response = await fetch('https://etusezzqkjvbyackadag.supabase.co/rest/v1/rpc/plant_recent_species', {
      method: 'POST', body: '{}', cache: 'no-store',
      headers: { apikey: 'sb_publishable_l39cEER1HlCOOZ_rBXS9HQ_EElvijk5', 'Content-Type': 'application/json' },
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
    });
    const rows = response.ok ? await response.json() : [];
    const order = new Map();
    if (Array.isArray(rows)) {
      for (const name of rows) {
        if (typeof name === 'string' && name && !order.has(name)) order.set(name, order.size);
      }
    }
    return order;
  }

  // Sort only inside a single grid. Keep unmatched plants in their original
  // order and retain the actual links, loaded photographs and event handlers.
  function sortGrid(grid, order) {
    if (!order.size) return;
    const cards = Array.from(grid.children, card => {
      const name = card.dataset.plant || card.querySelector('.bot')?.textContent;
      return { card, rank: order.get(name) ?? order.size };
    });
    cards.sort((a, b) => a.rank - b.rank);
    cards.forEach(({ card }, index) => {
      const before = grid.children[index];
      if (card === before) return;
      if (grid.moveBefore) grid.moveBefore(card, before);
      else grid.insertBefore(card, before);
    });
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { recentSpecies, sortGrid };
  if (!root.document || !root.fetch) return;

  // The local catalogue, filters, cart and community finder remain usable
  // immediately, including when the optional order request is slow or offline.
  let order = new Map();
  root.PlantOrder = {
    apply: grid => sortGrid(grid, order),
    ready: recentSpecies(root.fetch.bind(root)).then(result => {
      order = result;
      return order.size > 0;
    }).catch(() => false)
  };
})(typeof window === 'undefined' ? globalThis : window);
