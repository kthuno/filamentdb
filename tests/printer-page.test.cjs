const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const {loadFrontend} = require('./frontend-loader.cjs');

async function fixture(fetcher) {
  const nodes = new Map(), events = {}, timers = new Map();
  let next = 0, calls = 0;
  const document = {hidden:false,querySelector(selector) {
    if (!nodes.has(selector)) nodes.set(selector,{innerHTML:'',hidden:false});
    return nodes.get(selector);
  },addEventListener:(name, fn)=>{events[name]=fn;}};
  const context = vm.createContext({document,window:{location:{hash:'#printer'},addEventListener:(name,fn)=>{events[name]=fn;}},AbortController,
    setTimeout:(fn,delay)=>{timers.set(++next,{fn,delay});return next;},clearTimeout:id=>timers.delete(id),
    fetch:async (...args)=>{calls++;return fetcher ? fetcher(...args) : {ok:true,json:async()=>({enabled:false,printers:[]})};},
  });
  const module=await loadFrontend(context,[],{entry:'printer-page.js',init:false});
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  return {context,module,nodes,events,timers,document,flush,calls:()=>calls};
}
function snapshot(state='printing',status='connected',stale=false) {
  return {enabled:true,printers:[{connection:{status,stale,last_updated_at:'2026-01-01T12:00:00Z'},printer:{state},job:{name:'<script>unsafe</script>',progress_percent:64,remaining_minutes:71,current_layer:163,total_layers:358},temperatures:{nozzle:{current:250,target:250},bed:{current:70,target:70},chamber:{current:45}},ams_units:[{id:'0',temperature:36.5,humidity_level:5,slots:[{id:'0',occupied:true,material:'PETG',color:'#000000',remaining_percent:94},{id:'1',occupied:false}]},{id:'128',slots:[{id:'0',occupied:true,material:'PLA'}]}]}]};
}

test('Printer navigation is second, page is separate and module is served',()=>{
  const html=fs.readFileSync('static/index.html','utf8');
  assert.match(html,/id="nav-dashboard"[\s\S]*?id="nav-printer"[\s\S]*?id="nav-archive"/);
  assert.equal((html.match(/id="printer-view"/g)||[]).length,1);
  assert.match(fs.readFileSync('src/http_reads.py','utf8'),/"\/printer-page.js"/);
});
test('disabled, missing and error states have translated guidance',async()=>{
  const f=await fixture();
  const render=f.context.printerMarkup;
  const disabled=render({enabled:false});
  assert.match(disabled.detail,/deaktiveret/);
  assert.equal(disabled.summary,'');
  assert.match(render(snapshot(),true).detail,/Kunne ikke hente/);
  const data=snapshot();data.printers[0].temperatures={};data.printers[0].job={};data.printers[0].ams_units=[];
  const output=render(data).detail;
  assert.match(output,/Ingen aktuelle AMS/);
  assert.doesNotMatch(output,/0°C|undefined|NaN/);
});
test('print, completed, idle, stale, offline and security errors are distinct',async()=>{
  const f=await fixture();const render=f.context.printerMarkup;
  assert.match(render(snapshot()).detail,/Online · Printer/);
  assert.match(render(snapshot('finished')).detail,/Afsluttet/);
  assert.match(render(snapshot('idle')).detail,/Inaktiv/);
  for(const [status,label] of [['disconnected','Offline'],['connecting','Forbinder'],['reconnecting','Genopretter'],['certificate_error','Certifikatfejl'],['authentication_error','Adgangskode afvist']]) {
    const output=render(snapshot('printing',status,true)).detail;
    assert.match(output,new RegExp(label));
    assert.match(output,/senest kendte data/);
    assert.doesNotMatch(output,/is-live/);
  }
  assert.match(render(snapshot('printing','connected',true)).detail,/Afventer friske/);
});
test('job text is escaped, progress accessible, AMS empty and single slot supported',async()=>{
  const f=await fixture();const output=f.context.printerMarkup(snapshot());
  assert.match(output.detail,/&lt;script&gt;/);
  assert.doesNotMatch(output.detail,/<script>/);
  assert.match(output.detail,/<progress max="100" value="64" aria-label=/);
  assert.match(output.detail,/ams-reel ams-reel-empty/);
  assert.equal((output.detail.match(/class="ams-slot printer-slot\b/g)||[]).length,3);
  assert.match(output.summary,/href="#printer"/);
  assert.doesNotMatch(output.summary,/unsafe/);
});
test('live job shows finish, phase, nozzle, active AMS and fan speeds',async()=>{
  const f=await fixture();
  const data=snapshot();
  const printer=data.printers[0];
  Object.assign(printer.job,{
    phase:'changing_filament',
    estimated_finish_at:'2026-01-01T13:11:00+00:00',
    active_filament:{unit_id:'0',slot_id:'0'},
  });
  printer.printer.speed_mode='sport';
  printer.printer.nozzle={side:'left',diameter_mm:0.6,material:'hardened_steel'};
  printer.fans={part:0,auxiliary:60,chamber:null};
  const output=f.context.printerMarkup(data).detail;
  assert.match(output,/<time datetime="2026-01-01T13:11:00\+00:00">/);
  assert.match(output,/Skifter filament/);
  assert.match(output,/Venstre · 0,6 mm · Hærdet stål/);
  assert.match(output,/<strong>AMS 2 Pro · Slot 1<\/strong>/);
  assert.equal((output.match(/is-feeding/g)||[]).length,1);
  assert.match(output,/class="ams-slot printer-slot is-feeding"[^]*?class="ams-slot-name">PETG<[^]*?class="ams-slot-weight">≈ 94 %<[^]*?width:94%/);
  assert.match(output,/Hastighedstilstand<\/span><strong>Sport/);
  assert.match(output,/<meter min="0" max="100" value="0" aria-label="Emnekøling"/);
  assert.match(output,/<meter min="0" max="100" value="60" aria-label="Hjælpeblæser"/);
  assert.doesNotMatch(output,/Kammerudsugning/);

  assert.match(output,/printer-active-filament" style="--filament:#000000"/);
  printer.profile_id=7;
  f.context.localStorage={getItem:key=>key==='filamentdb.printer-location-mapping.7'
    ? JSON.stringify([{unit_id:'0',location_id:10},{unit_id:'128',location_id:20}])
    : null};
  f.context.inventoryState.spools=[
    {location_id:10,location_slot:1,name:'Wrong spool',material:'PETG'},
    {location_id:20,location_slot:1,name:'<Inventory spool>',material:'PETG Basic'},
  ];
  Object.assign(printer.ams_units[1].slots[0],{color:'#ED6F28',name:'Printer product',description:'Printer variant'});
  printer.job.active_filament={unit_id:'128',slot_id:'0'};
  const switched=f.context.printerMarkup(data).detail;
  assert.match(switched,/printer-active-filament" style="--filament:#ED6F28"[\s\S]*?AMS HT · Slot 1 · PETG Basic · &lt;Inventory spool&gt;<\/strong>/);
  assert.doesNotMatch(switched,/printer-active-filament" style="--filament:#000000"/);

  printer.connection.stale=true;
  const stale=f.context.printerMarkup(data).detail;
  assert.doesNotMatch(stale,/printer-finish|is-feeding/);
});

test('polling only runs on Printer or Dashboard while visible, with no overlap',async()=>{
  let resolve;
  const f=await fixture(()=>new Promise(r=>{resolve=r;}));
  f.module.namespace.initPrinter();
  f.module.namespace.updatePrinterVisibility('archive');
  assert.equal(f.calls(),0);
  f.module.namespace.updatePrinterVisibility('printer');
  assert.equal(f.calls(),1);
  f.module.namespace.updatePrinterVisibility('dashboard');
  assert.equal(f.calls(),1);
  resolve({ok:true,json:async()=>snapshot()});
  await f.flush();
  assert.equal(f.nodes.get('#printer-content'),undefined); // obsolete generation ignored
  const immediate=[...f.timers.values()].find(x=>x.delay===0);
  assert.ok(immediate);immediate.fn();
  assert.equal(f.calls(),2);
  resolve({ok:true,json:async()=>snapshot()});await f.flush();
  assert.match(f.nodes.get('#dashboard-printer').innerHTML,/Åbn Printer/);
  assert.ok([...f.timers.values()].some(x=>x.delay===3000));
  f.document.hidden=true;f.events.visibilitychange();
  assert.equal([...f.timers.values()].filter(x=>x.delay===3000).length,0);
  f.module.namespace.updatePrinterVisibility('archive');
});
test('failed polling replaces live status and retries without notifications',async()=>{
  const f=await fixture(async()=>{throw new Error('PRIVATE-ERROR');});
  f.module.namespace.updatePrinterVisibility('printer');await f.flush();
  assert.match(f.nodes.get('#printer-content').innerHTML,/Status utilgængelig/);
  assert.doesNotMatch(f.nodes.get('#printer-content').innerHTML,/PRIVATE-ERROR|is-live/);
  assert.ok([...f.timers.values()].some(x=>x.delay===3000));
});
test('telemetry timestamps do not replace the unchanged Dashboard link',async()=>{
  const f=await fixture();
  const node=f.document.querySelector('#dashboard-printer');
  let writes=0, html='';
  Object.defineProperty(node,'innerHTML',{get:()=>html,set:value=>{writes++;html=value;}});
  const data=snapshot();
  f.context.renderPrinter(data);
  data.printers[0].connection.last_updated_at='2026-01-01T12:00:03Z';
  f.context.renderPrinter(data);
  assert.equal(writes,1);
});

test('AMS prefers RH percentage including zero and falls back to reported level',async()=>{
  const f=await fixture();
  const data=snapshot();
  const unit=data.printers[0].ams_units[0];
  for(const percent of [28,0,100]) {
    unit.humidity_percent=percent;
    const output=f.context.printerMarkup(data).detail;
    assert.ok(output.includes(`${percent} % RH`));
    assert.doesNotMatch(output,/Fugtighedsniveau 5/);
  }
  unit.humidity_percent=null;
  assert.match(f.context.printerMarkup(data).detail,/Fugtighedsniveau 5/);
  unit.humidity_level=null;
  assert.doesNotMatch(f.context.printerMarkup(data).detail,/NaN|undefined|null|0 % RH/);
});
