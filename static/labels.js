import { t, th } from './i18n.js';
import { $, compareLocations, esc, request } from './core.js';
import { inventoryState } from './inventory-data.js';
import qrcodegen from './vendor/qrcodegen.js';
import { openNativeLabelPrinter } from './label-print-dialog.js';
import { initLabelTemplateSettings, refreshLabelTemplateSpools } from './label-template-settings.js';
import { isBambuBrand } from './label-style.js';
// QR label rendering, selection and print lifecycle.
function spoolLink(spool) {
  const url = new URL(window.location.href);
  url.hash = `spool/${spool.label_token}`;
  return url.href;
}
function qrSvg(text) {
  const qr = qrcodegen.QrCode.encodeText(text, qrcodegen.QrCode.Ecc.MEDIUM);
  const paths = [];
  for(let y=0;y<qr.size;y++) for(let x=0;x<qr.size;x++) if(qr.getModule(x,y)) paths.push(`M${x+4},${y+4}h1v1h-1z`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${qr.size+8} ${qr.size+8}" role="img" aria-label="${th("ui.qr_kode_til_spolen_5648fb")}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="${paths.join(' ')}" fill="black"/></svg>`;
}
function labelDetails(spool) {
  return {
    title: spool.name,
    info: `${spool.manufacturer} · ${spool.color || t("ui.ingen_farve_609297")}`,
    productId: spool.product_id ? t("ui.produkt_id_ed128a", {p0: spool.product_id}) : t("ui.produkt_id_ikke_angivet_ded38a"),
  };
}
function labelMaterial(spool) {
  const color = /^#[0-9a-f]{6}$/i.test(spool.color_hex) ? spool.color_hex : '#282a36';
  return `<strong class="label-material" style="--label-color:${color}">${esc(spool.material)}</strong>`;
}
let labelRecords = [];
let selectedLabelIds = new Set();

function profileRange(values,unit) { return `${values[0]}${values[0]===values[1]?'':`–${values[1]}`}${unit}`; }
function labelProfileDefaults(spool,profile) {
  const plate=profile?.bed_temperatures.find(item=>item.plate==='Textured PEI Plate') || profile?.bed_temperatures[0];
  const drying=profile?.drying_conditions[0];
  return {
    nozzle:profile ? profileRange(profile.nozzle_temperature_c,'°C') : Number(spool.nozzle_temp)>0 ? `${spool.nozzle_temp}°C` : '',
    bed:plate ? profileRange(plate.temperature_c,'°C') : Number(spool.bed_temp)>0 ? `${spool.bed_temp}°C` : '',
    flow:profile?.flow_ratio!=null ? String(profile.flow_ratio) : '',
    drying:drying ? `${profileRange(drying.temperature_c,'°C')}/${profileRange(drying.hours,'h')}` : '',
  };
}
let nativeOpenVersion=0;
let labelEntries=new Map();
const labelProfileCache=new Map();
let labelProfileActive=0;
const labelProfileWaiters=[];
function syncLabelEntries() {
  const spools=[...inventoryState.spools].sort(compareLocations);
  if(spools.length===labelEntries.size && spools.every(spool=>labelEntries.get(spool.id)?.spool===spool))return false;
  const previous=labelEntries;
  labelEntries=new Map(spools.map(spool=>{
    const old=previous.get(spool.id);
    if(old?.spool===spool)return [spool.id,old];
    return [spool.id,{spool,options:labelProfileDefaults(spool,null),profile:null,profileState:'loading',profilePromise:null}];
  }));
  return true;
}
async function fetchLabelProfile(spool) {
  if(!isBambuBrand(spool.manufacturer))return null;
  const params=new URLSearchParams({manufacturer:spool.manufacturer,material:spool.material}),key=params.toString();
  if(!labelProfileCache.has(key))labelProfileCache.set(key,(async()=>{
    if(labelProfileActive>=4)await new Promise(resolve=>labelProfileWaiters.push(resolve));else labelProfileActive++;
    try {return await request('/api/material-profiles?'+params);}
    catch(error){labelProfileCache.delete(key);throw error;}
    finally {const next=labelProfileWaiters.shift();if(next)next();else labelProfileActive--;}
  })());
  return labelProfileCache.get(key);
}
function ensureLabelProfile(entry) {
  if(entry.profilePromise)return entry.profilePromise;
  entry.profilePromise=(async()=>{
    try {
      entry.profile=await fetchLabelProfile(entry.spool);entry.profileState=entry.profile?'found':'missing';
      const defaults=labelProfileDefaults(entry.spool,entry.profile);
      Object.assign(entry.options,defaults);
    } catch {entry.profileState='failed';}
  })();
  return entry.profilePromise;
}
async function openInventoryLabel(id) {
  syncLabelEntries();
  const entry=labelEntries.get(id);if(!entry)return;
  const attempt=++nativeOpenVersion;
  await ensureLabelProfile(entry);
  if(attempt!==nativeOpenVersion || inventoryState.spools.find(spool=>spool.id===id)!==entry.spool)return;
  const {nozzle,bed,flow,drying}=entry.options;
  return openNativeLabelPrinter(entry.spool,spoolLink(entry.spool),{nozzle,bed,flow,drying});
}
async function refreshLabels() {
  if($('#qr-labels-view').hidden!==false)return;
  const changed=syncLabelEntries();
  await refreshLabelTemplateSpools();
  if(!changed)return;
  if($('#all-labels-panel').hidden===false) {
    const selected=new Set(selectedLabelIds);labelRecords=[...labelEntries.values()].map(entry=>entry.spool);
    selectedLabelIds=new Set(labelRecords.filter(spool=>selected.has(spool.id)).map(spool=>spool.id));renderLabelChoices();
  }
}
function labelPages(records, selectable=false) {
  const pages = [];
  for (let offset = 0; offset < records.length; offset += 9) {
    const labels = records.slice(offset,offset+9).map(spool => {
      const details = labelDetails(spool);
      return `<article class="sheet-label">${selectable ? `<label class="label-choice"><input type="checkbox" data-label-spool="${spool.id}" ${selectedLabelIds.has(spool.id) ? 'checked' : ''} aria-label="${th("ui.udskriv_label_til_spole_fe6772", {p2: esc(details.title), p3: spool.id})}"><span>${th("ui.spole_c5f792", {p4: spool.id, p5: esc(spool.location || t("ui.ingen_placering_96a4dd"))})}</span></label>` : ''}${labelMaterial(spool)}<h3>${esc(details.title)}</h3><p>${esc(details.info)}</p><div class="sheet-qr">${qrSvg(spoolLink(spool))}</div><p>${esc(details.productId)}</p></article>`;
    }).join('');
    pages.push(`<section class="label-sheet" aria-label="${th("ui.side_37bbff", {p0: pages.length+1})}">${labels}</section>`);
  }
  return pages.join('');
}
function updateLabelSelection() {
  const selected = labelRecords.filter(spool => selectedLabelIds.has(spool.id));
  $('#all-labels-error').textContent = '';
  $('#selected-labels-pages').innerHTML = '';
  $('#all-labels-print').disabled = true;
  $('#all-labels-summary').textContent = !labelRecords.length ? t("ui.ingen_spoler_i_arkivet_endnu_d9f267") : !selected.length ? t("ui.ingen_labels_valgt_0_af_valgt_7f1b3e", {p0: labelRecords.length}) : t("ui.labels_9_labels_pr_side_af_valgt_140637", {p0: selected.length, p1: Math.ceil(selected.length/9), p2: selected.length > 9 ? t("ui.sider_ff2400") : t("ui.side_ea7bf4"), p3: selected.length, p4: labelRecords.length});
  try {
    $('#selected-labels-pages').innerHTML = labelPages(selected);
    $('#all-labels-print').disabled = selected.length === 0;
  } catch { $('#all-labels-error').textContent = t("ui.qr_labels_kunne_ikke_genereres_proev_at_genindla_574038"); }
}
function renderLabelChoices() {
  $('#all-labels-pages').innerHTML = '';
  $('#selected-labels-pages').innerHTML = '';
  $('#all-labels-print').disabled = true;
  try {
    $('#all-labels-pages').innerHTML = labelPages(labelRecords,true);
    updateLabelSelection();
  } catch { $('#all-labels-error').textContent = t("ui.qr_labels_kunne_ikke_genereres_proev_at_genindla_574038"); }
}
function showAllLabels() {
  labelRecords = [...inventoryState.spools].sort(compareLocations);
  selectedLabelIds = new Set(labelRecords.map(spool => spool.id));
  $('#all-labels-error').textContent = '';
  $('#all-labels-select-all').disabled = $('#all-labels-deselect-all').disabled = labelRecords.length === 0;
  renderLabelChoices();
  $('#all-labels-panel').hidden = false;
  $('#all-labels-open').setAttribute('aria-expanded','true');
  $('#all-labels-panel').scrollIntoView?.({block:'nearest'});
}
function setLabelToggle(button,expanded,showKey,hideKey) {
  const key=expanded ? hideKey : showKey;
  button.setAttribute('aria-expanded',String(expanded));
  button.setAttribute('data-i18n-text','0:'+key);
  button.textContent=t(key);
}
function toggleAllLabels() {
  const panel=$('#all-labels-panel');
  const expanded=panel.hidden;
  if(expanded) {
    const spools=[...inventoryState.spools].sort(compareLocations);
    if(!labelRecords.length || spools.length!==labelRecords.length || spools.some((spool,index)=>spool!==labelRecords[index]))showAllLabels();
    else { panel.hidden=false; panel.scrollIntoView?.({block:'nearest'}); }
  } else {
    panel.hidden=true;
    $('#selected-labels-pages').dataset.printActive='false';
  }
  setLabelToggle($('#all-labels-open'),expanded,'labels.a4_generate','labels.a4_hide');
}
function prepareLabelPrinting() {
  $('#selected-labels-pages').dataset.printActive=String(!$('#qr-labels-view').hidden && !$('#all-labels-panel').hidden && !$('#native-label-dialog').open);
}
function initLabels() {
  initLabelTemplateSettings({getProfileForSpool:async spool=>{
    syncLabelEntries();const entry=labelEntries.get(spool.id);await ensureLabelProfile(entry);
    const {nozzle,bed,flow,drying}=entry.options;return {nozzle,bed,flow,drying};
  }});
  $('#all-labels-pages').onchange=event=>{
    const checkbox=event.target.closest('[data-label-spool]');if(!checkbox)return;
    const id=Number(checkbox.dataset.labelSpool);if(!labelRecords.some(spool=>spool.id===id))return;
    if(checkbox.checked)selectedLabelIds.add(id);else selectedLabelIds.delete(id);updateLabelSelection();
  };
  $('#all-labels-select-all').onclick=()=>{selectedLabelIds=new Set(labelRecords.map(spool=>spool.id));renderLabelChoices();};
  $('#all-labels-deselect-all').onclick=()=>{selectedLabelIds.clear();renderLabelChoices();};
  $('#all-labels-open').onclick=toggleAllLabels;
  window.addEventListener('beforeprint',prepareLabelPrinting);
  window.addEventListener('afterprint',()=>{$('#selected-labels-pages').dataset.printActive='false';});
  $('#all-labels-print').onclick=()=>{if($('#all-labels-print').disabled)return;prepareLabelPrinting();window.print();};
}
export { initLabels, refreshLabels, openInventoryLabel };
