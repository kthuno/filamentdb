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
  assert.match(ams,/aria-label="Redigér spole"[^>]*data-open-spool="1"><svg[^>]*aria-hidden="true"><use href="#location-icon-edit"/);
  assert.match(ams,/aria-label="Opdatér fra AMS"[^>]*data-sync-ams="5"><svg[^>]*><use href="#location-icon-refresh"/);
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
  assert.match(box,/aria-label="Redigér spole"[^>]*data-open-spool="2"><svg/);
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
  assert.match(node('#location-content-spool').innerHTML,
    /class="spool-option-copy"><strong>Replacement<\/strong><small>#2 · PETG · Transparent · Box<\/small><small>750 g tilbage<\/small>/i);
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
test('AMS update proposes the lowest remaining matching rolls once and preserves unknown slots',async()=>{
  const {context}=await fixture();
  const result=vm.runInContext(`
    const white = {material:'PLA',color_hex:'#ffffff',location_id:null};
    const rollOptions = [
      {id:11,...white,remaining:300},
      {id:12,...white,remaining:125},
      {id:13,...white,remaining:0},
      {id:14,...white,remaining:25,archived:1},
      {id:15,...white,remaining:25,location_id:5,location_slot:3},
      {id:16,...white,remaining:75,color_hex:'#000000'},
    ];
    const report = {reported_material:'pla',reported_color:'#FFFFFF',occupied:true,location_id:5,filament_id:null};
    JSON.stringify(suggestAmsPlacements([
      report, report, {...report,occupied:null,filament_id:15},
      {...report,occupied:false,filament_id:16},
    ],rollOptions))
  `,context);
  assert.deepEqual(JSON.parse(result),[12,11,null,0]);
});
test('locations group both AMS models together and show only configured location types',async()=>{
  const {context,node}=await fixture();
  vm.runInContext(`
    inventoryState.locations.push({id:9,name:'HT',kind:'ams_ht'});
    renderLocations();
  `,context);
  const html=node('#location-list').innerHTML;
  assert.match(html,/id="location-group-ams">AMS<\/h3>[^]*id="location-5"[^]*id="location-9"[^]*<\/section>[^]*id="location-group-boxes">Tørbokse<\/h3>[^]*id="location-6"/);
  assert.doesNotMatch(html,/location-group-shelves/);
  assert.match(node('#available-locations-list').innerHTML,/data-scroll-location="9"/);
});
test('AMS review uses searchable illustrated choices and applies only approved changes',async()=>{
  const {context,node,requests}=await fixture();
  const row = {profile_context:['printer-a',1], location_id:5, location_slot:1, occupied:true,
    filament_id:1, filament_name:'Current', reported_material:'PETG', reported_color:'#345EE1'};
  const unknown = {...row, location_slot:2, occupied:null, filament_id:null, filament_name:null};
  context.localStorage = {getItem:()=>JSON.stringify([{unit_id:'0',location_id:5}])};
  context.request = async (url,options)=>{
    if (url === '/api/printers/status') return {enabled:true,printers:[{profile_id:'printer-a',connection:{status:'connected'}}]};
    if (url === '/api/printers/compare') return {rows:[row,unknown]};
    requests.push({url,body:JSON.parse(options.body)});
  };
  await vm.runInContext('openAmsPlacements(5)',context);
  const fields = node('#ams-placement-slots');
  assert.match(fields.innerHTML,/usage-spool-icon[^]*Current[^]*Anbefaling[^]*usage-spool-icon[^]*Replacement/);
  assert.doesNotMatch(fields.innerHTML,/<select|data-ams-picker-slot="1"/);
  assert.equal(node('#ams-placement-picker').hidden,true);
  fields.onclick({target:{closest:()=>({dataset:{amsPickerSlot:'0'}})}});
  assert.equal(node('#ams-placement-picker').hidden,false);
  assert.match(node('#ams-placement-options').innerHTML,/value="2" checked[^]*usage-spool-icon is-transparent[^]*Replacement/);
  assert.doesNotMatch(node('#ams-placement-options').innerHTML,/Archived|Current/);
  node('#ams-placement-search').value = 'unknown term';
  node('#ams-placement-search').oninput();
  assert.match(node('#ams-placement-options').innerHTML,/value="2" checked/);
  assert.match(node('#ams-placement-results').textContent,/Ingen spoler matcher/);
  const choose = value => node('#ams-placement-picker').onchange({target:{name:'ams-spool-choice',value}});
  choose('');
  assert.equal(node('#ams-placement-save').disabled,true);
  assert.match(fields.innerHTML,/Anbefaling[^]*Replacement[^]*Valgt ændring[^]*Behold: Current/);
  choose('2');
  assert.equal(requests.length,0);
  await node('#ams-placement-form').onsubmit({preventDefault(){}});
  assert.deepEqual(requests,[{url:'/api/printers/placements',body:{changes:[{row,filament_id:2,source:[6,1]}]}}]);
});

test('AMS review recommends keeping a matching roll and explains missing color matches',async()=>{
  const {context,node}=await fixture();
  const base = {profile_context:['printer-a',1],location_id:5,occupied:true,reported_material:'PLA'};
  const rows = [
    {...base,location_slot:1,filament_id:1,filament_name:'Current',reported_color:'#CA9F45'},
    {...base,location_slot:2,filament_id:null,reported_color:'#FFFFFF'},
  ];
  context.localStorage = {getItem:()=>JSON.stringify([{unit_id:'0',location_id:5}])};
  context.request = async url => url === '/api/printers/status'
    ? {enabled:true,printers:[{profile_id:'printer-a',connection:{status:'connected'}}]} : {rows};
  await vm.runInContext('openAmsPlacements(5)',context);
  assert.match(node('#ams-placement-slots').innerHTML,/Anbefaling[^]*Behold: Current[^]*Ingen matchende lagerspole/);
  assert.equal(node('#ams-placement-save').disabled,true);
});

test('the standalone spool picker counts matches and keeps a nonmatching selection', async () => {
  const {namespace} = await loadFrontend(vm.createContext({Intl}), [], {
    entry:'spool-picker.js', init:false,
  });
  const results = {textContent:''}, options = {innerHTML:''};
  namespace.renderLocationSpoolPicker({
    results, options, search:'blue pla', selected:2, name:'placement',
    spools:[
      {id:1, name:'Blue', material:'PLA', remaining:200},
      {id:2, name:'Red', material:'PETG', remaining:300},
      {id:3, name:'Blue archived', material:'PLA', archived:true},
    ],
  });
  assert.equal(results.textContent, "× 1 spoler");
  assert.match(options.innerHTML, /name="placement" value="2" checked/);
  assert.doesNotMatch(options.innerHTML, /Blue archived/);
});
