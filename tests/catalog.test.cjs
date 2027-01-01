const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {loadFrontend} = require('./frontend-loader.cjs');

test('catalog sorts filtered cards by the first swatch color or by name', async () => {
  const elements = {
    '#catalog-search': {value:''},
    '#catalog-subtype': {value:'Basic'},
    '#catalog-sort': {value:'palette'},
    '#catalog-cards': {},
  };
  const context = vm.createContext({document:{querySelector:selector => elements[selector]}});
  const {namespace} = await loadFrontend(context, [], {entry:'catalog.js', init:false});
  const catalog = namespace.__testBindings;
  const variant = (name, colors, subtype = 'Basic') => ({
    id:name, color_name:name, color_hexes:colors, aliases:[], spools:[],
    spool_fields:{material_subtype:subtype},
  });
  catalog.set('catalog', {variants:[
    variant('Blue', ['0000FFFF']),
    variant('Green blend', ['00FF00FF', 'FF0000FF']),
    variant('White', ['FFFFFFFF']),
    variant('Scarlet Red', ['D93F3FFF']),
    variant('Dark Red', ['B7383DFF']),
    variant('Plum', ['A00060FF']),
    variant('Black', ['000000FF']),
    variant('No color', []),
    variant('A different subtype', ['000000FF'], 'Silk'),
    variant('Apple red', ['990000FF']),
  ]});
  const visibleNames = () => {
    catalog.get('renderCards')();
    return [...elements['#catalog-cards'].innerHTML.matchAll(/<h3>(.*?)<\/h3>/g)].map(match => match[1]);
  };

  assert.deepEqual(visibleNames(), ['Black', 'White', 'Dark Red', 'Apple red', 'Scarlet Red', 'Green blend', 'Blue', 'Plum', 'No color']);
  elements['#catalog-sort'].value = 'name-desc';
  assert.deepEqual(visibleNames(), ['White', 'Scarlet Red', 'Plum', 'No color', 'Green blend', 'Dark Red', 'Blue', 'Black', 'Apple red']);
});
