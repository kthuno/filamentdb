const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {loadFrontend}=require('./frontend-loader.cjs');

async function fixture(){
  const nodes=new Map(),requests=[];
  let loads=0;
  const node=selector=>{
    if(!nodes.has(selector))nodes.set(selector,{value:'',dataset:{},hidden:false,innerHTML:'',textContent:'',addEventListener(){},classList:{toggle(){}},setAttribute(){},focus(){},showModal(){this.open=true;},close(){this.open=false;}});
    return nodes.get(selector);
  };
  const context=vm.createContext({Intl,URL,window:{location:{hash:'#locations'},addEventListener(){}},document:{querySelector:node},
    notify:()=>{},load:async()=>{loads++;},request:async(url,options)=>{requests.push({url,...options,body:JSON.parse(options.body)});return {ok:true};},
  });
  await loadFrontend(context);
  vm.runInContext(`inventoryState.locations=[{id:5,name:'AMS <1>',kind:'ams_2_pro'},{id:6,name:'Box',kind:'box'}];
    inventoryState.spools=[
      {id:1,name:'Current',material:'PLA',color_hex:'#ca9f45',remaining:500,weight:1000,location_id:5,location_slot:1,location:'AMS <1> · slot 1'},
      {id:2,name:'Replacement',material:'PETG',color_hex:'#345ee1',transparency:'transparent',remaining:750,weight:1000,location_id:6,location_slot:1,location:'Box'},
      {id:3,name:'Archived',material:'PLA',remaining:0,weight:1000,archived:1},
    ];`,context);
  return {context,node,requests,loads:()=>loads};
}
test('occupied and free AMS slots and box cards offer selection with separate edit buttons',async()=>{
  const {context}=await fixture();
  const ams=vm.runInContext('renderAmsLocation(inventoryState.locations[0])',context);
  assert.equal((ams.match(/data-select-slot=/g)||[]).length,4);
  assert.match(ams,/class="location-record ams-device ams-pro-device"/);
  assert.match(ams,/data-select-location="5"/);
  assert.match(ams,/data-open-spool="1">Redigér spole/);
  let depth=0;
  for(const tag of ams.match(/<button\b[^>]*>|<\/button>/g)||[]) {
    depth+=tag.startsWith('</')?-1:1;
    assert.ok(depth===0 || depth===1,'buttons must not be nested');
  }
  assert.equal(depth,0);
  const ht=vm.runInContext("renderAmsLocation({id:9,name:'AMS HT',kind:'ams_ht'})",context);
  assert.match(ht,/class="location-record ams-device ams-ht-device/);
  assert.match(ht,/class="ams-slots ams-single"/);
  assert.equal((ht.match(/data-select-slot=/g)||[]).length,1);
  const box=vm.runInContext('renderDryBoxLocation(inventoryState.locations[1])',context);
  assert.match(box,/data-select-slot="1"/);
  assert.match(box,/data-open-spool="2">Redigér spole/);
});
test('shelves render colored spool illustrations for current and legacy placements',async()=>{
  const {context}=await fixture();
  const html=vm.runInContext(`
    inventoryState.spools=[
      {id:7,name:'<Clear>',location_id:9,color_hex:'#3d9bd0',transparency:'transparent'},
      {id:8,name:'White',location:' Reol A ',color_hex:'#ffffff'},
      {id:9,name:'Archived',location_id:9,archived:1},
    ];
    renderShelfLocation({id:9,name:'Reol A'})
  `,context);
  assert.match(html,/data-open-spool="7" title="&lt;Clear&gt;"/);
  assert.match(html,/is-transparent[^>]*--spool-color:#3d9bd0/);
  assert.match(html,/data-open-spool="8"[^]*--spool-color:#ffffff/);
  assert.doesNotMatch(html,/Archived/);
  assert.match(vm.runInContext("renderShelfLocation({id:10,name:'Empty'})",context),/class="shelf-empty"/);
});
test('card background chooses a free slot and selection writes only on save',async()=>{
  const {context,node,requests,loads}=await fixture();
  await node('#location-list').onclick({target:{closest:selector=>selector==='[data-select-location]'?{dataset:{selectLocation:'5'}}:null}});
  assert.equal(node('#location-content-dialog').open,true);
  assert.equal(node('#location-content-slot').value,'2');
  assert.equal(node('#location-content-clear').checked,true);
  assert.match(node('#location-content-current').innerHTML,/ledig/);
  assert.equal(requests.length,0);
  assert.doesNotMatch(node('#location-content-spool').innerHTML,/Archived/);
  assert.match(node('#location-content-spool').innerHTML,/usage-spool-icon is-transparent[^>]*--spool-color:#345ee1/);
  node('#location-content-choices').onchange({target:{name:'location-content-choice',value:'2'}});
  assert.match(node('#location-content-change').textContent,/Box/);
  await node('#location-content-form').onsubmit({preventDefault(){}});
  assert.deepEqual(requests[0].body,{slot:2,filament_id:2,expected_filament_id:null});
  assert.equal(requests[0].url,'/api/locations/5/contents');
  assert.equal(requests[0].method,'PUT');
  assert.equal(node('#location-content-dialog').open,false);
  assert.equal(loads(),2);
});
test('search preserves current selection and stale-content errors keep the dialog editable',async()=>{
  const {context,node,requests}=await fixture();
  await vm.runInContext('openLocationContents(5,1)',context);
  assert.match(node('#location-content-spool').innerHTML,/value="1" checked/);
  assert.match(node('#location-content-current').innerHTML,/--spool-color:#ca9f45/);
  node('#location-content-search').value='box PETG';
  node('#location-content-search').oninput();
  assert.match(node('#location-content-spool').innerHTML, /Replacement/);
  assert.match(node('#location-content-spool').innerHTML, /Current/);
  node('#location-content-search').value='does not match';
  node('#location-content-search').oninput();
  assert.match(node('#location-content-spool').innerHTML,/value="1" checked/);
  assert.match(node('#location-content-current').innerHTML,/--spool-color:#ca9f45/);
  assert.doesNotMatch(node('#location-content-spool').innerHTML, /Replacement/);
  assert.match(node('#location-content-results').textContent, /Ingen spoler matcher/);
  assert.equal(node('#location-content-save').disabled,true);
  node('#location-content-choices').onchange({target:{name:'location-content-choice',value:''}});
  assert.match(node('#location-content-change').textContent,/flyttes til lager/);
  context.request=async()=>{throw new Error('Pladsens indhold er ændret.');};
  await node('#location-content-form').onsubmit({preventDefault(){}});
  assert.equal(node('#location-content-dialog').open,true);
  assert.match(node('#location-content-error').textContent,/ændret/);
  assert.equal(node('#location-content-choices').disabled,false);
  assert.equal(node('#location-content-save').disabled,false);
  node('#location-content-cancel').onclick();
  assert.equal(node('#location-content-dialog').open,false);
  assert.equal(requests.length,0);
});

test('configured racks show separate shelves, free capacity and a selectable second shelf', async () => {
  const {context, node, requests} = await fixture();
  const html = vm.runInContext(`
    inventoryState.locations.push({id:9, name:'Rack', kind:'shelf', shelf_count:2, spools_per_shelf:2});
    Object.assign(inventoryState.spools[0], {location_id:9, location_slot:1});
    Object.assign(inventoryState.spools[1], {location_id:9, location_slot:101});
    renderLocations();
    renderShelfLocation(inventoryState.locations[2]);
  `, context);
  assert.match(html, /Hylde 1[^]*data-select-slot="1"[^]*Current[^]*Hylde 2[^]*data-select-slot="101"[^]*Replacement/);
  assert.match(node('#available-locations-list').innerHTML, /Rack · Hylde 2/);
  await vm.runInContext('openLocationContents(9,102)', context);
  assert.equal(node('#location-content-slot').value, '102');
  assert.match(node('#location-content-slot').innerHTML, /Hylde 2 · plads 2/);
  node('#location-content-choices').onchange({target:{name:'location-content-choice',value:'1'}});
  await node('#location-content-form').onsubmit({preventDefault(){}});
  assert.deepEqual(requests[0].body, {slot:102, filament_id:1, expected_filament_id:null});
  await node('#location-list').onclick({target:{closest:selector => selector === '[data-edit-location]' ? {dataset:{editLocation:'9'}} : null}});
  assert.equal(node('#location-shelf-count').value, 2);
  assert.equal(node('#location-spools-per-shelf').disabled, false);
  node('#location-spools-per-shelf').value = '4';
  await node('#location-form').onsubmit({preventDefault(){}});
  assert.equal(requests[1].url, '/api/locations/9');
  assert.deepEqual(requests[1].body, {name:'Rack', kind:'shelf', shelf_count:2, spools_per_shelf:4});
});
