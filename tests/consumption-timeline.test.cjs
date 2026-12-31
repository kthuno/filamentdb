const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {loadFrontend}=require('./frontend-loader.cjs');
async function setup(){
  const nodes=new Map();
  class TestDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [2026, 11, 15, 12]));
    }
  }
  const context=vm.createContext({Intl,Date:TestDate,document:{querySelector(selector){
    if(!nodes.has(selector))nodes.set(selector,{value:'',textContent:'',innerHTML:'',addEventListener(){},focus(){},showModal(){this.open=true;}});
    return nodes.get(selector);
  }}});
  const graph=await loadFrontend(context,[],{entry:'consumption.js',init:false});
  return {context,nodes,consumption:graph.namespace};
}
test('daily chart groups print lines into one point and includes waste in daily totals', async()=>{
  const ui=await setup();
  ui.context.records=[
    {id:1,print_id:4,project_name:'<Holder>',print_date:'2026-11-30',material:'PETG',grams:60},
    {id:2,print_id:4,project_name:'<Holder>',print_date:'2026-11-30',material:'PLA',grams:30},
    {id:3,waste_id:1,print_id:4,waste_date:'2026-11-30',grams:15},
  ];
  vm.runInContext('usageState.entries=records',ui.context);
  ui.consumption.renderUsageHistory();
  const html=ui.nodes.get('#usage-timeline').innerHTML;
  assert.equal((html.match(/data-open-timeline-print=/g)||[]).length,1);
  assert.equal((html.match(/<circle class="timeline-marker"/g)||[]).length,1);
  assert.match(html,/&lt;Holder&gt;[^"]+90 g · PETG, PLA/);
  assert.match(html,/class="timeline-waste"[^>]*><title>[^<]*105 g · Heraf 15 g spild<\/title>/);
  assert.match(html,/class="timeline-average"/);
});

test('consumption timeline follows filters and opens a read-only print summary with an image', async()=>{
  const ui=await setup();
  ui.context.records=[
    {id:1,print_id:4,project_name:'Holder',print_date:'2026-11-30',print_status:'completed',duration_minutes:45,project_note:'<Note>',has_image:1,name:'Ocean',material:'PETG',color:'Blue',color_hex:'#2196f3',transparency:'transparent',grams:60},
    {id:2,print_id:5,project_name:'Tray',print_date:'2026-11-29',material:'PLA',grams:30},
    {id:3,print_id:4,project_name:'Holder',print_date:'2026-11-30',name:'Stone',material:'PLA',color_hex:'red;display:none',grams:0.2},
  ];
  vm.runInContext('usageState.entries=records',ui.context);
  ui.consumption.initConsumption();
  ui.nodes.get('#usage-material').value='petg';
  ui.consumption.renderUsageHistory();
  const chart=ui.nodes.get('#usage-timeline');
  assert.match(chart.innerHTML,/data-open-timeline-print="4"/);
  assert.doesNotMatch(chart.innerHTML,/Tray/);
  const point={dataset:{openTimelinePrint:'4'}};
  chart.onclick({target:{closest:selector=>selector==='[data-open-timeline-print]' ? point : null}});
  assert.equal(ui.nodes.get('#usage-print-dialog').open,true);
  assert.equal(ui.nodes.get('#usage-print-title').textContent,'Holder');
  const details=ui.nodes.get('#usage-print-details').innerHTML;
  assert.match(details,/src="\/api\/prints\/4\/image"/);
  assert.match(details,/Gennemført/);
  assert.match(details,/45 min/);
  assert.match(details,/60,2 g/);
  assert.match(details,/PETG · Blue · Transparent/i);
  assert.match(details,/usage-spool-icon is-transparent[^>]*--spool-color:#2196f3/);
  assert.match(details,/--spool-color:#a9aabd/);
  assert.match(details,/class="spool-option-copy"><strong>Stone<\/strong><small>PLA<\/small><small>0,2 g<\/small>/);
  assert.doesNotMatch(details,/display:none/);
  assert.match(ui.nodes.get('#usage-list').innerHTML,/<details>[^]*--spool-color:#2196f3/);
  assert.match(details,/&lt;Note&gt;/);
  assert.doesNotMatch(details,/<input|<textarea|<select/);
  ui.nodes.get('#usage-material').value='asa';
  ui.consumption.renderUsageHistory();
  assert.match(chart.innerHTML,/<p class="timeline-range"><\/p>/);
  assert.match(chart.innerHTML,/<div class="timeline-scroll"[^>]*><p class="timeline-empty">/);
  assert.match(chart.innerHTML,/<ul class="timeline-legend">/);
});

test('daily chart defaults to 30 days through today and accepts a historical end date', async()=>{
  const ui=await setup();
  ui.context.records=[
    {id:1,print_id:4,project_name:'Older print',print_date:'2026-11-15',grams:60},
    {id:2,print_id:5,project_name:'Boundary print',print_date:'2026-11-16',grams:30},
  ];
  vm.runInContext('usageState.entries=records',ui.context);
  ui.consumption.renderUsageHistory();
  const chart=ui.nodes.get('#usage-timeline');
  const scroller={
    scrollLeft:0,
    getBoundingClientRect:()=>({right:300}),
    querySelector:()=>({getBoundingClientRect:()=>({right:400})}),
  };
  chart.querySelector=()=>scroller;
  ui.consumption.renderUsageHistory();
  assert.ok(scroller.scrollLeft>100);
  assert.match(chart.innerHTML,/16\. nov\. – 15\. dec\./);
  assert.match(chart.innerHTML,/Boundary print/);
  assert.doesNotMatch(chart.innerHTML,/Older print/);
  assert.match(ui.nodes.get('#usage-list').innerHTML,/Older print/);

  ui.nodes.get('#usage-to').value='2026-11-15';
  ui.consumption.renderUsageHistory();
  assert.match(chart.innerHTML,/17\. okt\. – 15\. nov\./);
  assert.match(chart.innerHTML,/Older print/);
  assert.doesNotMatch(chart.innerHTML,/Boundary print/);
});

test('chart explains missing points and can jump to an older matching print',async()=>{
  const ui=await setup();
  ui.context.records=[
    {id:1,print_id:4,project_name:'Older print',print_date:'2026-10-10',grams:60},
  ];
  vm.runInContext('usageState.entries=records',ui.context);
  ui.consumption.initConsumption();
  ui.consumption.renderUsageHistory();
  const chart=ui.nodes.get('#usage-timeline');
  assert.match(chart.innerHTML,/Ingen print i den viste periode/);
  assert.match(chart.innerHTML,/data-timeline-latest-print="2026-10-10"/);
  const jump={dataset:{timelineLatestPrint:'2026-10-10'}};
  chart.onclick({target:{closest:selector=>selector==='[data-timeline-latest-print]' ? jump : null}});
  assert.equal(ui.nodes.get('#usage-to').value,'2026-10-10');
  assert.match(chart.innerHTML,/data-open-timeline-print="4"/);
});
