import { $, esc, request } from './core.js';
import { t, th } from './i18n.js';
import { load } from './actions.js';
import { inventoryState } from './inventory-data.js';

const mappingKey = 'filamentdb.printer-location-mapping';
let profileKey = '';
function storageKey(profileId = profileKey) { return mappingKey + (profileId ? '.' + profileId : ''); }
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
function savedMappings(profileId) {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(profileId)) || '[]');
    return Array.isArray(value) ? value.filter(item => item && typeof item.unit_id === 'string' && Number.isInteger(item.location_id)).slice(0,16) : [];
  } catch { return []; }
}
function inventorySpoolForPrinterSlot(profileId, unitId, slotId) {
  const mapping = savedMappings(profileId ?? '').find(item => item.unit_id === unitId);
  if (!mapping) return undefined;
  const locationSlot = Number(slotId) + 1;
  return inventoryState.spools.find(spool =>
    !spool.archived && spool.location_id === mapping.location_id && spool.location_slot === locationSlot);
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
function comparisonStatus(row) {
  if (row.occupied === false) return row.filament_id == null ? 'both_empty' : 'different';
  if (row.occupied !== true) return 'unverified';
  if (row.filament_id == null) return 'different';
  if (row.selectable || (row.inventory_material && row.reported_material &&
      row.inventory_material !== row.reported_material)) return 'different';
  if (row.inventory_material && row.reported_material &&
      /^#[0-9a-f]{6}$/i.test(row.expected_color) &&
      row.expected_color.toUpperCase() === row.reported_color?.toUpperCase()) return 'match';
  return 'unverified';
}
function renderComparison(rows) {
  const labels = {
    match: 'printer.sync.match',
    both_empty: 'printer.sync.both_empty',
    different: 'printer.sync.different',
    unverified: 'printer.sync.unverified',
  };
  const counts = {match:0, both_empty:0, different:0, unverified:0};
  const cards = rows.map((row,index) => {
    const status = comparisonStatus(row);
    counts[status]++;
    const verified = status === 'match' || status === 'both_empty';
    const materialDiffers = row.inventory_material && row.reported_material &&
      row.inventory_material !== row.reported_material;
    return `<label class="printer-sync-row${verified ? ' is-match' : status === 'different' ? ' has-difference' : ''}">
      <input type="checkbox" data-sync-row="${index}"${row.selectable ? '' : ' disabled'}>
      <span>
        <strong>${esc(row.location_name)} · ${th('printer.slot',{id:row.location_slot})}</strong>
        <strong class="printer-sync-result">${verified ? '✓ ' : ''}${th(labels[status])}</strong>
        <span>${esc(row.filament_name || t('printer.sync.no_spool'))}</span>
        <small>${th('printer.sync.inventory')}: ${esc(row.inventory_material || t('printer.unavailable'))} · ${swatch(row.expected_color)}</small>
        <small>${th('printer.sync.reported')}: ${esc(row.reported_material || t('printer.unavailable'))} · ${swatch(row.reported_color)}</small>
        ${materialDiffers ? `<small class="printer-sync-warning">${th('printer.sync.material_warning')}</small>` : ''}
        ${row.catalog_linked && !verified ? `<small>${th('printer.sync.catalog_color')}</small>` : ''}
        ${row.occupied === false && !verified ? `<small>${th('printer.sync.empty')}</small>` : ''}
      </span>
    </label>`;
  }).join('');
  const matches = counts.match + counts.both_empty;
  const allMatch = matches > 0 && matches === rows.length;
  const summary = allMatch
    ? th('printer.sync.all_match',{count:matches})
    : th('printer.sync.summary',{matches,different:counts.different,unverified:counts.unverified});
  return `<p class="printer-sync-summary${allMatch ? ' is-match' : ''}" role="status">${allMatch ? '✓ ' : ''}${summary}</p>${cards}`;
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
export { initPrinterSync, inventorySpoolForPrinterSlot, openPrinterSync, savedMappings };
