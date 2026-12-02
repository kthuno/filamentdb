const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {loadFrontend}=require('./frontend-loader.cjs');

async function fixture() {
  const nodes=new Map(),calls=[];
  const radios=[{value:'x2d',checked:false},{value:'a1',checked:false}];
  const models=[{id:'x2d',name:'X2D',family:'dual'},{id:'a1',name:'A1',family:'open'}];
  let profiles=[{id:'a'.repeat(32),revision:'opening-revision',name:'<My printer>',model:'x2d',host:'192.0.2.1',serial:'SYNTHETIC0001',port:8883,enabled:false,has_access_code:true,has_certificate:true}];
  const document={querySelector(selector){
    if(!nodes.has(selector))nodes.set(selector,{value:'',checked:false,hidden:false,disabled:false,innerHTML:'',textContent:'',files:[],querySelectorAll:()=>radios,scrollIntoView(){},focus(){},reset(){for(const key of ['#printer-profile-code','#printer-profile-certificate']){const field=nodes.get(key);if(field){field.value='';field.files=[];}}}});
    return nodes.get(selector);
  }};
  const context=vm.createContext({document,confirm:()=>true});
  const graph=await loadFrontend(context,[],{entry:'printer-admin.js',init:false});
  context.request=async(url,options)=>{
    calls.push({url,options});
    if(url==='/api/printers'&&!options)return {models,profiles};
    if(url==='/api/printers/status')return {enabled:false,printers:[]};
    if(options) {
      const payload=JSON.parse(options.body);
      if(options.method==='PUT') profiles=profiles.map(row=>({...row,...payload,revision:'next'}));
      return {ok:true};
    }
  };
  graph.namespace.initPrinterAdmin();
  await graph.namespace.loadPrinterAdmin();
  return {nodes,calls,context,api:graph.namespace,profile:profiles[0],click(data){return nodes.get('#printer-profile-list').onclick({target:{closest:()=>({dataset:data})}});}};
}

test('saved profiles escape user data and editing retains a custom name without exposing the code',async()=>{
  const f=await fixture();
  assert.match(f.nodes.get('#printer-profile-list').innerHTML,/&lt;My printer&gt;/);
  assert.doesNotMatch(f.nodes.get('#printer-profile-list').innerHTML,/<My printer>/);
  await f.click({printerEdit:f.profile.id});
  assert.equal(f.nodes.get('#printer-profile-name').value,'<My printer>');
  assert.equal(f.nodes.get('#printer-profile-code').value,'');
  assert.match(f.nodes.get('#printer-profile-code').placeholder,/Gemt/);
  assert.equal(f.nodes.get('#printer-profile-form').hidden,false);
});
test('saving an edited profile preserves secrets with empty fields and clears the editor after success',async()=>{
  const f=await fixture();
  await f.click({printerEdit:f.profile.id});
  f.nodes.get('#printer-profile-name').value='Renamed';
  await f.nodes.get('#printer-profile-form').onsubmit({preventDefault(){}});
  const mutation=f.calls.find(call=>call.options);
  const payload=JSON.parse(mutation.options.body);
  assert.equal(payload.name,'Renamed');
  assert.equal(payload.revision,'opening-revision');
  assert.equal(payload.access_code,'');assert.equal(payload.ca_pem,'');
  assert.equal(f.nodes.get('#printer-profile-form').hidden,true);
});
test('model selection creates an inactive draft and certificate contents travel only in the write request',async()=>{
  const f=await fixture();
  f.nodes.get('#printer-model-picker').onchange({target:{value:'a1'}});
  assert.equal(f.nodes.get('#printer-profile-name').value,'Bambu Lab A1');
  assert.equal(f.nodes.get('#printer-profile-enabled').checked,false);
  f.nodes.get('#printer-profile-code').value='synthetic-code';
  f.context.document.querySelector('#printer-profile-certificate').files=[{size:12,text:async()=> 'synthetic-pem'}];
  await f.nodes.get('#printer-profile-form').onsubmit({preventDefault(){}});
  const mutation=f.calls.find(call=>call.options);
  assert.equal(mutation.options.method,'POST');
  const payload=JSON.parse(mutation.options.body);
  assert.equal(payload.access_code,'synthetic-code');assert.equal(payload.ca_pem,'synthetic-pem');
  assert.equal(payload.model,'a1');assert.equal(payload.enabled,false);
  assert.equal(f.nodes.get('#printer-profile-code').value,'');
});
test('write failures keep editor values and allow correction without automatic retry',async()=>{
  const f=await fixture();
  await f.click({printerEdit:f.profile.id});
  f.nodes.get('#printer-profile-code').value='replacement-code';
  const previous=f.context.request;
  let mutations=0;
  f.context.request=async(url,options)=>{if(options){mutations++;throw new Error('Rejected');}return previous(url,options);};
  await f.nodes.get('#printer-profile-form').onsubmit({preventDefault(){}});
  assert.equal(mutations,1);
  assert.equal(f.nodes.get('#printer-profile-form').hidden,false);
  assert.equal(f.nodes.get('#printer-profile-code').value,'replacement-code');
  assert.equal(f.nodes.get('#printer-admin-error').textContent,'Rejected');
  assert.equal(f.nodes.get('#printer-admin-controls').disabled,false);
});
test('activation sends the opening revision and no returned secret',async()=>{
  const f=await fixture();
  await f.click({printerToggle:f.profile.id});
  const payload=JSON.parse(f.calls.find(call=>call.options).options.body);
  assert.equal(payload.enabled,true);assert.equal(payload.revision,'opening-revision');
  assert.equal(payload.access_code,undefined);assert.equal(payload.ca_pem,undefined);
});
