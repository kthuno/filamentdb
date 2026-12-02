import { $, esc, request } from './core.js';
import { t, th } from './i18n.js';
import { load } from './actions.js';

const mappingKey = 'filamentdb.printer-location-mapping';
let profileKey = '';
function storageKey() { return mappingKey + (profileKey ? '.' + profileKey : ''); }
let units = [];
let places = [];
let preview = [];
let initialized = false;
let busy = false;
let mappingSignature = '';
let currentData = null;
let canCompare = false;

function invalidatePreview() {
  preview = [];
  $('#printer-sync-preview').innerHTML = '';
  $('#printer-sync-apply').hidden = true;
}
function readMappings() {
  return [...$('#printer-sync-mappings').querySelectorAll('select')].filter(select => select.value).map(select => ({unit_id:select.dataset.unit,location_id:Number(select.value)}));
}
function savedMappings() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey()) || '[]');
    return Array.isArray(value) ? value.filter(item => item && typeof item.unit_id === 'string' && Number.isInteger(item.location_id)).slice(0,16) : [];
  } catch { return []; }
}
async function openPrinterSync(data) {
  const panel = $('#printer-sync-panel');
  if (!panel) return;
  const nextProfile = data?.printers?.[0]?.profile_id || '';
  if (nextProfile !== profileKey) {
    profileKey = nextProfile;
    mappingSignature = '';
    invalidatePreview();
  }
  currentData = data;
  panel.hidden = !data?.enabled;
  units = data?.printers?.[0]?.ams_units || [];
  const fresh = data?.printers?.[0]?.connection?.status === 'connected' && !data?.printers?.[0]?.connection?.stale;
  canCompare = Boolean(fresh && units.length);
  $('#printer-sync-compare').disabled = busy || !canCompare;
  $('#printer-sync-apply').disabled = busy || !canCompare;
  if (!fresh && preview.length) invalidatePreview();
  // Re-render only when opening/configuring the panel, not on telemetry ticks.
  const signature = JSON.stringify(units.map(unit=>unit.id));
  if (!panel.open || signature === mappingSignature || busy) return;
  mappingSignature = signature;
  try {
    const requestedProfile = profileKey;
    const locations = await request('/api/locations');
    if (requestedProfile !== profileKey) return;
    places = locations.filter(place => ['ams_2_pro','ams_ht'].includes(place.kind));
    const saved = savedMappings();
    $('#printer-sync-mappings').innerHTML = units.map(unit => {
      const selected = saved.find(item => item.unit_id === unit.id)?.location_id;
      return `<label>${th('printer.ams',{id:esc(unit.id)})}<select data-unit="${esc(unit.id)}"><option value="">${th('printer.sync.choose')}</option>${places.map(place=>`<option value="${place.id}"${place.id===selected?' selected':''}>${esc(place.name)}</option>`).join('')}</select></label>`;
    }).join('');
    invalidatePreview();
  } catch { $('#printer-sync-error').textContent = t('printer.sync.load_error'); mappingSignature = ''; }
}
function swatch(color) {
  return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? `<i class="sync-color" style="background:${color}" aria-hidden="true"></i>${esc(color)}` : th('printer.unavailable');
}
function renderComparison(rows) {
  return rows.map((row,index)=>`<label class="printer-sync-row${row.inventory_material && row.reported_material && row.inventory_material !== row.reported_material ? ' has-material-difference' : ''}"><input type="checkbox" data-sync-row="${index}"${row.selectable?'':' disabled'}><span><strong>${esc(row.location_name)} · ${th('printer.slot',{id:row.location_slot})}</strong><span>${esc(row.filament_name || t('printer.sync.no_spool'))}</span><small>${th('printer.sync.inventory')}: ${esc(row.inventory_material || t('printer.unavailable'))} · ${swatch(row.expected_color)}</small><small>${th('printer.sync.reported')}: ${esc(row.reported_material || t('printer.unavailable'))} · ${swatch(row.reported_color)}</small>${row.inventory_material && row.reported_material && row.inventory_material !== row.reported_material ? `<small class="printer-sync-warning">${th('printer.sync.material_warning')}</small>` : ''}${row.occupied === false ? `<small>${th('printer.sync.empty')}</small>` : row.occupied !== true ? `<small>${th('printer.sync.unknown')}</small>` : !row.selectable ? `<small>${th('printer.sync.unchanged')}</small>` : ''}</span></label>`).join('');
}
function setBusy(value) {
  busy = value;
  $('#printer-sync-compare').disabled = value || !canCompare;
  $('#printer-sync-apply').disabled = value || !canCompare;
  for (const select of $('#printer-sync-mappings').querySelectorAll('select')) select.disabled = value;
}
function initPrinterSync() {
  if (initialized) return;
  initialized = true;
  const panel = $('#printer-sync-panel');
  if (!panel) return;
  panel.addEventListener?.('toggle', () => {
    if (panel.open) {mappingSignature=''; void openPrinterSync(currentData);}
  });
  $('#printer-sync-mappings').onchange = () => {invalidatePreview();$('#printer-sync-error').textContent='';};
  $('#printer-sync-compare').onclick = async () => {
    setBusy(true);invalidatePreview();$('#printer-sync-error').textContent='';
    try {
      const requestedProfile = profileKey;
      const mapping = readMappings();
      const result = await request('/api/printers/compare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(mapping)});
      if (requestedProfile !== profileKey) return;
      preview = result.rows;
      try {localStorage.setItem(storageKey(),JSON.stringify(mapping));} catch {$('#printer-sync-error').textContent=t('printer.sync.storage_error');}
      $('#printer-sync-preview').innerHTML=renderComparison(preview);
      $('#printer-sync-apply').hidden=!preview.some(row=>row.selectable);
    } catch(error) {$('#printer-sync-error').textContent=error.message;}
    finally {setBusy(false); if (mappingSignature === '') void openPrinterSync(currentData);}
  };
  $('#printer-sync-apply').onclick = async () => {
    const rows=[...$('#printer-sync-preview').querySelectorAll('input:checked')].map(input=>preview[Number(input.dataset.syncRow)]).filter(Boolean);
    if (!rows.length) {$('#printer-sync-error').textContent=t('printer.sync.select');return;}
    setBusy(true);$('#printer-sync-error').textContent='';
    try {
      await request('/api/printers/colors',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rows})});
      invalidatePreview();
      $('#printer-sync-error').textContent=t('printer.sync.saved');
      await load();
    } catch(error) {invalidatePreview();$('#printer-sync-error').textContent=error.message;}
    finally {setBusy(false);}
  };
}
export { initPrinterSync, openPrinterSync };
