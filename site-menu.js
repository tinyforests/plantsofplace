'use strict';
// Show how many plants are on the visitor's own list, which the landing page keeps in this browser.
(function () {
  const count = document.getElementById('list-count');
  if (!count) return;
  const show = () => {
    let total = 0;
    try {
      const saved = JSON.parse(localStorage.getItem('pop-plant-list')) || {};
      for (const item of Object.values(saved)) if (Number.isInteger(item.qty) && item.qty > 0) total += item.qty;
    } catch { total = 0; }
    count.textContent = total;
  };
  show();
  window.addEventListener('pageshow', show);
})();
