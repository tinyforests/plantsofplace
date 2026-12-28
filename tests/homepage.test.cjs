'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');
const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];
function page() {
  const nodes = new Map();
  const node = id => { if (!nodes.has(id)) nodes.set(id, { innerHTML: '', textContent: '', style: {}, classList: { add() {}, remove() {} } }); return nodes.get(id); };
  const context = vm.createContext({ document: { getElementById: node, querySelector: () => ({ offsetHeight: 900 }), body: { style: {} } }, window: { addEventListener() {} }, setTimeout() {}, encodeURIComponent });
  vm.runInContext(source, context);
  return { context, node, run: expression => vm.runInContext(expression, context) };
}

test('homepage palette cards link exact botanical names into the catalogue without prototype prices', () => {
  const p = page();
  const rows = p.run("Object.entries(EVCS).flatMap(([code,evc])=>evc.plants.map(plant=>{currentEVC=code;return {bot:plant.bot,html:cardHTML(plant),priceFields:('t' in plant)||('a' in plant)}}))");
  assert.equal(rows.length, 22);
  rows.forEach(row => {
    const url = row.html.match(/href="(catalogue\.html\?plant=[^"]+)"/)[1];
    assert.equal(new URL(url, 'https://plantsofplace.com/').searchParams.get('plant'), row.bot);
    assert.equal(row.html.includes('$'), false);
    assert.equal(row.priceFields, false);
    assert.match(row.html, /Add .* to plant list/);
  });
});

test('legacy drawer is a local planning list, with no reservation or customer-data form', () => {
  const p = page();
  p.run('currentEVC=47; addToPatch(cardKey(EVCS[47].plants[0])); openDrawer();');
  assert.match(p.node('drawerBody').innerHTML, /catalogue.html\?plant=Eucalyptus%20radiata/);
  assert.match(p.node('drawerFoot').innerHTML, /planning list, saved in this browser only/);
  assert.match(p.node('drawerFoot').innerHTML, /Open preorder catalogue/);
  assert.equal(p.node('drawerFoot').innerHTML.includes('$'), false);
  assert.equal(p.run('typeof confirmReserve'), 'undefined');
  assert.doesNotMatch(html, /Your patch is reserved|Confirm reservation|id="rEmail"|id="rName"|goReserve\(/);
  p.run('setQty(cardKey(EVCS[47].plants[0]),-1);');
  assert.match(p.node('drawerBody').innerHTML, /Your plant list is empty/);
});
