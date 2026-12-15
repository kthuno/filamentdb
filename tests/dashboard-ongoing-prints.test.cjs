const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {loadFrontend}=require('./frontend-loader.cjs');
async function setup(){
  const nodes=new Map();
  const context=vm.createContext({Intl,document:{querySelector(selector){
    if(!nodes.has(selector))nodes.set(selector,{value:'',textContent:'',innerHTML:''});
    return nodes.get(selector);
  }}});
  const graph=await loadFrontend(context,[],{entry:'dashboard.js',init:false});
  return {context,nodes,dashboard:graph.namespace};
}
test('dashboard lists only ongoing prints, groups spool lines and escapes names',async()=>{
  const ui=await setup();
  ui.context.records=[
    {id:1,print_id:4,project_name:'<Test>',print_status:'in_progress',print_date:'2026-11-30',duration_minutes:null,grams:12},
    {id:2,print_id:4,project_name:'<Test>',print_status:'in_progress',print_date:'2026-11-30',duration_minutes:null,grams:8},
    ...['pending','completed','failed'].map((status,i)=>({id:i+3,print_id:i+5,project_name:'excluded',print_status:status,grams:1})),
    {id:10,grams:2},
    {id:11,print_id:4,waste_id:1,print_status:'in_progress',grams:5},
  ];
  vm.runInContext('usageState.entries=records',ui.context);
  ui.dashboard.renderOngoingPrints();
  const html=ui.nodes.get('#ongoing-prints').innerHTML;
  assert.equal(ui.nodes.get('#ongoing-prints-count').textContent,'1');
  assert.equal((html.match(/data-open-dashboard-print=/g)||[]).length,1);
  assert.match(html,/&lt;Test&gt;/);assert.doesNotMatch(html,/<Test>|excluded/);
  assert.match(html,/2 spoler · 20 g/);
  assert.match(html,/data-open-dashboard-print="4"/);
  vm.runInContext('usageState.entries=[]',ui.context);ui.dashboard.renderOngoingPrints();
  assert.equal(ui.nodes.get('#ongoing-prints-count').textContent,'0');
  assert.match(ui.nodes.get('#ongoing-prints').innerHTML,/Ingen igangværende print/);
});
test('dashboard opens the selected print and reports editor failures',async()=>{
  const ui=await setup();ui.dashboard.initDashboard();
  const ids=[];ui.context.openPrintEditor=async id=>{ids.push(id);};
  const button={dataset:{openDashboardPrint:'42'},disabled:false};
  const event={target:{closest:()=>button}};
  await ui.nodes.get('#ongoing-prints').onclick(event);
  assert.deepEqual(ids,[42]);assert.equal(button.disabled,false);
  ui.context.openPrintEditor=async()=>{throw new Error('Failed to load print');};
  await ui.nodes.get('#ongoing-prints').onclick(event);
  assert.equal(ui.nodes.get('#dashboard-error').textContent,'Failed to load print');
  assert.equal(button.disabled,false);
});
