const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {loadFrontend}=require('./frontend-loader.cjs');

async function fixture(){
  const nodes=new Map(),storage=new Map(),calls=[];
  const selects=[{value:'7',dataset:{unit:'0'}}];
  const checked=[];
  const document={querySelector(selector){
    if(!nodes.has(selector))nodes.set(selector,{innerHTML:'',textContent:'',hidden:false,open:true,addEventListener(){},querySelectorAll(query){return query==='select'?selects:checked;}});
    return nodes.get(selector);
  }};
  const row={unit_id:'0',slot_id:'0',location_id:7,location_slot:1,location_name:'<Location>',filament_id:1,filament_name:'<Spool>',expected_color:'#000000',reported_color:'#FFFFFF',inventory_material:'PLA Basic',reported_material:'PLA',occupied:true,selectable:true,token:'synthetic-token'};
  const context=vm.createContext({document,localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)},fetch:async(url,options)=>{
    calls.push({url,options});
    return {ok:true,json:async()=>url==='/api/locations'?[{id:7,name:'Synthetic AMS',kind:'ams_2_pro'}]:url==='/api/printers/compare'?{rows:[row]}:{ok:true}};
  }});
  const graph=await loadFrontend(context,[],{entry:'printer-sync.js',init:false});
  graph.get('actions.js').configureAppActions({load:async()=>calls.push({url:'refresh-inventory'})});
  graph.namespace.initPrinterSync();
  const data={enabled:true,printers:[{connection:{status:'connected',stale:false},ams_units:[{id:'0'}]}]};
  await graph.namespace.openPrinterSync(data);
  return {nodes,storage,calls,selects,checked,row,context,api:graph.namespace,data};
}

test('comparison shows before/after and material warning, escapes data and selects nothing automatically',async()=>{
  const f=await fixture();
  await f.nodes.get('#printer-sync-compare').onclick();
  const html=f.nodes.get('#printer-sync-preview').innerHTML;
  assert.match(html,/&lt;Spool&gt;/);
  assert.match(html,/#000000/);assert.match(html,/#FFFFFF/);
  assert.match(html,/Materialebetegnelser er forskellige/);
  assert.doesNotMatch(html,/<Spool>| checked/);
  assert.ok(f.storage.has('filamentdb.printer-location-mapping'));
  assert.equal(f.calls.filter(call=>call.url==='/api/printers/colors').length,0);
});
test('only explicitly selected signed rows are submitted and inventory is refreshed',async()=>{
  const f=await fixture();
  await f.nodes.get('#printer-sync-compare').onclick();
  await f.nodes.get('#printer-sync-apply').onclick();
  assert.equal(f.calls.filter(call=>call.url==='/api/printers/colors').length,0);
  f.checked.push({dataset:{syncRow:'0'}});
  await f.nodes.get('#printer-sync-apply').onclick();
  const call=f.calls.find(call=>call.url==='/api/printers/colors');
  assert.deepEqual(JSON.parse(call.options.body),{rows:[f.row]});
  assert.equal(f.calls.at(-1).url,'refresh-inventory');
  assert.equal(f.nodes.get('#printer-sync-apply').hidden,true);
});
test('stale telemetry clears approval and disables synchronization',async()=>{
  const f=await fixture();
  await f.nodes.get('#printer-sync-compare').onclick();
  f.data.printers[0].connection.stale=true;
  await f.api.openPrinterSync(f.data);
  assert.equal(f.nodes.get('#printer-sync-compare').disabled,true);
  assert.equal(f.nodes.get('#printer-sync-apply').hidden,true);
  assert.equal(f.nodes.get('#printer-sync-preview').innerHTML,'');
});
test('mapping changes invalidate existing comparison without changing inventory',async()=>{
  const f=await fixture();
  await f.nodes.get('#printer-sync-compare').onclick();
  f.nodes.get('#printer-sync-mappings').onchange();
  assert.equal(f.nodes.get('#printer-sync-preview').innerHTML,'');
  assert.equal(f.calls.filter(call=>call.url==='/api/printers/colors').length,0);
});

test('printer switches clear approvals and keep saved mappings separate for each profile',async()=>{
  const f=await fixture();
  f.data.printers[0].profile_id='profile-a';
  await f.api.openPrinterSync(f.data);
  await f.nodes.get('#printer-sync-compare').onclick();
  assert.ok(f.storage.has('filamentdb.printer-location-mapping.profile-a'));
  f.data.printers[0].profile_id='profile-b';
  await f.api.openPrinterSync(f.data);
  assert.equal(f.nodes.get('#printer-sync-preview').innerHTML,'');
  assert.equal(f.nodes.get('#printer-sync-apply').hidden,true);
  await f.nodes.get('#printer-sync-compare').onclick();
  assert.ok(f.storage.has('filamentdb.printer-location-mapping.profile-b'));
});

test('matching slots show explicit confirmation and incomplete slots stay unverified',async()=>{
  const f=await fixture();
  Object.assign(f.row,{inventory_material:'PLA',expected_color:'#a1b2c3',reported_color:'#A1B2C3',selectable:false});
  await f.nodes.get('#printer-sync-compare').onclick();
  const preview=f.nodes.get('#printer-sync-preview');
  assert.match(preview.innerHTML,/1 af 1 slots matcher/);
  assert.match(preview.innerHTML,/Materialetype og farvekode stemmer/);
  assert.equal(f.nodes.get('#printer-sync-apply').hidden,true);
  f.row.reported_color=null;
  await f.nodes.get('#printer-sync-compare').onclick();
  assert.match(preview.innerHTML,/Kan ikke verificeres/);
  assert.doesNotMatch(preview.innerHTML,/slots matcher/);
});
