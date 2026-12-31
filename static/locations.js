import { amsGraphic } from './ams-graphics.js';
import { t, th, getLocale } from './i18n.js';
import { edit, load } from './actions.js';
import { $, compareLocationNames, esc, notify, number, request, spoolIllustration } from './core.js';
import { inventoryState } from './inventory-data.js';
import { savedMappings } from './printer-sync.js';
// Location views, free capacity and spool placement fields.
const locationKind = kind => ({shelf:t("locations.shelf"),box:t("ui.boks_toerboks_226350"),ams_ht:t("ui.ams_ht_6f1d4d"),ams_2_pro:t("ui.ams_2_pro_b67f43")}[kind]);
// Match SHELF_SLOT_STRIDE in src/locations.py so resizing preserves slot identity.
const SHELF_SLOT_STRIDE = 100;
const shelfNumber = slot => Math.floor((slot - 1) / SHELF_SLOT_STRIDE) + 1;
const shelfLabel = shelf => t('locations.shelf_number', {p0:shelf});
function shelves(place) {
  return Array.from({length:place.shelf_count}, (_, shelf) =>
    Array.from({length:place.spools_per_shelf}, (_, position) => shelf * SHELF_SLOT_STRIDE + position + 1));
}
function locationSlots(place) {
  if (place.kind === 'shelf') return shelves(place).flat();
  return place.kind === 'ams_2_pro' ? [1, 2, 3, 4] : [1];
}
function locationLabel(place, slot) {
  if (place.kind === 'shelf' && slot) {
    return t('locations.shelf_slot', {
      p0:place.name, p1:shelfLabel(shelfNumber(slot)), p2:(slot - 1) % SHELF_SLOT_STRIDE + 1,
    });
  }
  return place.kind === 'ams_2_pro' ? t("ui.slot_1d3432", {p0: place.name, p1: slot}) : place.name;
}
function populateLocations(id) {
  const current = inventoryState.spools.find(s => s.id === id);
  $('#location-picker').innerHTML = `<option value="">${th("ui.manuel_placering_ingen_placering_a9b444")}</option>` + inventoryState.locations.map(place => {
    const slots = locationSlots(place);
    const unassigned = place.kind === 'shelf' && current?.location_id === place.id && current.location_slot == null;
    const options = !slots.length || unassigned
      ? `<option value="${place.id}:">${esc(place.name)}${slots.length ? ' · ' + th('locations.shelf_unassigned') : ''}</option>` : '';
    const occupied = new Set(inventoryState.spools.filter(s => s.id !== id && s.location_id === place.id).map(s => s.location_slot));
    return options + slots.map(slot => `<option value="${place.id}:${slot}" ${occupied.has(slot) ? 'disabled' : ''}>${esc(locationLabel(place,slot))}${occupied.has(slot) ? th("ui.optaget_455641") : ''}</option>`).join('');
  }).join('');
  $('#location-picker').value = current?.location_id ? `${current.location_id}:${current.location_slot ?? ''}` : '';
  if ($('#form').elements.active_slot.dataset) $('#form').elements.active_slot.dataset.managed = 'false';
  syncLocationFields();
}
function syncLocationFields() {
  const form = $('#form');
  const selected = $('#location-picker').value;
  const [id,slot] = selected.split(':').map(Number);
  const place = inventoryState.locations.find(p => p.id === id);
  const active = form.elements.active_slot;
  if (active.dataset?.managed === 'true') active.value = '';
  const managed = ['ams_2_pro','ams_ht'].includes(place?.kind);
  if (managed) active.value = Number(form.elements.remaining.value) > 0 ? locationLabel(place,slot) : '';
  active.disabled = managed;
  // dataset is also used to clear the derived value when moving off the AMS.
  if (active.dataset) active.dataset.managed = String(managed);
  $('#active-slot-field').hidden = managed;
  form.elements.location.disabled = Boolean(selected);
}
function locationIcon(name) {
  return `<svg class="location-icon" aria-hidden="true"><use href="#location-icon-${name}"></use></svg>`;
}
function locationAction(icon, label, attributes) {
  return `<button type="button" aria-label="${label}" title="${label}" ${attributes}>${locationIcon(icon)}</button>`;
}
function locationRecordActions(place) {
  return locationAction('edit', th('ui.rediger_placering_0e2bb7'), `data-edit-location="${place.id}"`) +
    locationAction('delete', th('ui.slet_b9f4c0'), `class="danger" data-delete-location="${place.id}"`);
}
function locationSpoolEdit(spool) {
  return spool ? locationAction('edit', th('ui.rediger_spole_812e98'),
    `class="location-spool-edit" data-open-spool="${spool.id}"`) : '';
}
function renderAmsLocation(place) {
  const count = place.kind === 'ams_2_pro' ? 4 : 1;
  const occupants = Array.from({length:count}, (_,index) => inventoryState.spools.find(spool => spool.location_id === place.id && spool.location_slot === index+1));
  const occupied = occupants.filter(Boolean).length;
  return `<article id="location-${place.id}" data-select-location="${place.id}" class="location-record ams-device ${count === 4 ? 'ams-pro-device' : 'ams-ht-device'}${occupied ? '' : ' location-available'}" tabindex="-1"><div class="ams-device-header"><div class="ams-device-title">${amsGraphic(count === 1)}<div><span class="ams-model">${esc(locationKind(place.kind))}</span><h3>${esc(place.name)}</h3></div></div><span class="ams-capacity">${th("ui.pladser_optaget_aef793", {p6: occupied, p7: count})}</span></div><div class="ams-slots${count === 1 ? ' ams-single' : ''}">${occupants.map((spool,index) => {
    const color = spool && /^#[0-9a-f]{6}$/i.test(spool.color_hex) ? spool.color_hex : '#bd93f9';
    const percent = spool ? Math.max(0,Math.min(100,spool.remaining/spool.weight*100 || 0)) : 0;
    const content = `<span class="ams-slot-top"><span>${th("ui.slot_15ba7f", {p0: index+1})}</span><span class="ams-slot-state">${!spool ? th("ui.ledig_e5fe00") : spool.remaining > 0 ? th("ui.i_brug_460df7") : th("ui.tom_spole_f9d5ba")}</span></span><span class="ams-reel${spool ? '' : ' ams-reel-empty'}${spool?.transparency === 'transparent' ? ' ams-reel-transparent' : ''}" aria-hidden="true"></span><span class="ams-slot-name">${spool ? esc(spool.name) : th("ui.plads_til_en_spole_01a297")}</span><span class="ams-slot-detail">${spool ? `${esc(spool.material)} · ${esc(spool.color || t("ui.ingen_farve_angivet_930385"))}` : th("ui.klar_til_naeste_filament_33bec4")}</span>${spool ? `<span class="ams-slot-weight">${number(spool.remaining)} <small>${th("ui.g_d5ad14", {p1: number(spool.weight)})}</small></span><span class="ams-slot-bar" aria-hidden="true"><span style="width:${percent}%"></span></span><span class="ams-slot-hint">${locationIcon('select')}</span>` : `<span class="ams-slot-hint">${locationIcon('select')}</span>`}`;
    return `<div class="ams-slot-container"><button type="button" class="ams-slot${!spool ? ' ams-slot-vacant' : spool.remaining > 0 ? '' : ' ams-slot-depleted'}" style="--filament:${color}" data-select-location="${place.id}" data-select-slot="${index+1}" aria-label="${th("ui.vaelg_spole_til_8c6260", {p4: esc(locationLabel(place,index+1))})}">${content}</button>${locationSpoolEdit(spool)}</div>`;
  }).join('')}</div><div class="location-actions ams-device-actions">${locationAction('refresh', th('locations.ams_update'), `aria-haspopup="dialog" data-sync-ams="${place.id}"`)}${locationRecordActions(place)}</div></article>`;
}
function renderDryBoxLocation(place) {
  const spool = inventoryState.spools.find(item => item.location_id === place.id && item.location_slot === 1);
  const color = spool && /^#[0-9a-f]{6}$/i.test(spool.color_hex) ? spool.color_hex : '#bd93f9';
  const percent = spool ? Math.max(0,Math.min(100,spool.remaining/spool.weight*100 || 0)) : 0;
  const name = esc(spool ? spool.name : t('ui.klar_til_naeste_spole_6ccb68'));
  const detail = esc(spool
    ? [spool.manufacturer || '', spool.material, spool.color || t('ui.ingen_farve_angivet_930385')].join(' · ')
    : t('ui.vaelg_en_spole_til_boksen_9d4d45'));
  const visual = `<span class="drybox-visual" aria-hidden="true"><span class="drybox-lid"></span><span class="drybox-container"><span class="ams-reel${spool ? '' : ' ams-reel-empty'}${spool?.transparency === 'transparent' ? ' ams-reel-transparent' : ''}"></span><span class="drybox-grip"></span></span><span class="drybox-foot"></span></span>`;
  const content = `${visual}<span class="drybox-content"><span class="ams-slot-top"><span>${th("ui.spoleplads_dc1c8c")}</span><span class="ams-slot-state">${!spool ? th("ui.ledig_e5fe00") : spool.remaining > 0 ? th("ui.paa_lager_633729") : th("ui.tom_spole_f9d5ba")}</span></span><span class="ams-slot-name" title="${name}">${name}</span><span class="ams-slot-detail" title="${detail}">${detail}</span><span class="drybox-stock"${spool ? '' : ' aria-hidden="true"'}><span class="ams-slot-weight">${number(spool?.remaining ?? 0)} <small>${th("ui.g_d5ad14", {p1: number(spool?.weight ?? 0)})}</small></span><span class="ams-slot-bar" aria-hidden="true"><span style="width:${percent}%"></span></span></span><span class="ams-slot-hint">${locationIcon('select')}</span></span>`;
  return `<article id="location-${place.id}" data-select-location="${place.id}" class="location-record ams-device drybox-device${spool ? '' : ' location-available'}" tabindex="-1"><div class="ams-device-header"><div class="ams-device-title"><span class="drybox-icon" aria-hidden="true"></span><div><span class="ams-model">${th("ui.toerboks_1_spole_f545b4")}</span><h3>${esc(place.name)}</h3></div></div><span class="ams-capacity">${spool ? th("ui.1_1_plads_optaget_adbea2") : th("ui.0_1_plads_optaget_728267")}</span></div><button type="button" class="drybox-slot${spool ? (spool.remaining > 0 ? '' : ' ams-slot-depleted') : ' drybox-vacant'}" style="--filament:${color}" data-select-location="${place.id}" data-select-slot="1" aria-label="${th("ui.vaelg_spole_til_4c4226", {p8: esc(place.name)})}">${content}</button><div class="location-actions ams-device-actions"> ${locationSpoolEdit(spool)}${locationRecordActions(place)}</div></article>`;
}
function renderShelfLocation(place) {
  const spools = inventoryState.spools.filter(spool => !spool.archived &&
    (spool.location_id === place.id || (spool.location_id == null &&
      spool.location?.trim().toLowerCase() === place.name.toLowerCase())));
  const occupants = new Map(spools.map(spool => [spool.location_slot, spool]));
  const rows = shelves(place).map((slots, index) => {
    const occupied = slots.filter(slot => occupants.has(slot)).length;
    return `<section id="location-${place.id}-shelf-${index+1}" class="shelf-row" tabindex="-1">
      <div class="section-title"><h4>${esc(shelfLabel(index+1))}</h4>
        <span class="ams-capacity">${th('ui.pladser_optaget_aef793', {p6:occupied, p7:slots.length})}</span></div>
      <div class="shelf-display">${slots.map(slot => {
        const spool = occupants.get(slot);
        const label = esc(locationLabel(place,slot));
        const name = spool ? esc(spool.name) : th('ui.ledig_e5fe00');
        return `<button type="button" class="shelf-spool" data-select-location="${place.id}" data-select-slot="${slot}"
          title="${name}${spool ? ' · ' + esc(spool.material) : ''}" aria-label="${label} · ${name}">
          ${spool ? spoolIllustration(spool) : '<span class="shelf-vacancy" aria-hidden="true">+</span>'}
          <span class="shelf-spool-name">${name}</span>
        </button>`;
      }).join('')}</div>
    </section>`;
  }).join('');
  const rolls = spools.filter(spool => spool.location_slot == null).map(spool => `
    <button type="button" class="shelf-spool" data-open-spool="${spool.id}" title="${esc(spool.name)}">
      ${spoolIllustration(spool)}
      <span class="shelf-spool-name">${esc(spool.name)}</span>
    </button>`).join('');
  return `<article id="location-${place.id}" class="location-record ams-device shelf-device" tabindex="-1">
    <header class="ams-device-header"><div><span class="ams-model">${th('locations.shelf')}</span><h3>${esc(place.name)}</h3></div>
      <span class="ams-capacity">${th('ui.spoler_9cc3c1', {p0:spools.length})}</span></header>
    ${rows}
    ${rows && rolls ? `<h4>${th('locations.shelf_unassigned')}</h4>` : ''}
    ${rolls || !rows ? `<div class="shelf-display">${rolls || `<p class="shelf-empty">${th('locations.shelf_empty')}</p>`}</div>` : ''}
    <div class="location-actions ams-device-actions">${locationRecordActions(place)}</div>
  </article>`;
}
function renderLocations() {
  const available = [];
  let capacity = 0;
  let free = 0;
  const places = [...inventoryState.locations].sort((a,b) => compareLocationNames(a.name,b.name));
  for (const place of places) {
    const occupied = new Set(inventoryState.spools.filter(s => s.location_id === place.id).map(s => s.location_slot));
    if (place.kind === 'shelf') {
      for (const [index, slots] of shelves(place).entries()) {
        const vacant = slots.filter(slot => !occupied.has(slot)).length;
        capacity += slots.length;
        free += vacant;
        if (vacant) available.push({target:`${place.id}-shelf-${index+1}`,label:`${place.name} · ${shelfLabel(index+1)}`, vacant, capacity:slots.length});
      }
    } else {
      for (const slot of locationSlots(place)) {
        capacity++;
        if (occupied.has(slot)) continue;
        free++;
        available.push({target:place.id,label:locationLabel(place,slot)});
      }
    }
  }
  $('#available-locations-count').textContent = !capacity ? (inventoryState.locations.length ? t("locations.no_numbered_slots") : t("ui.ingen_placeringer_oprettet_endnu_96ad3b")) : free ? t("ui.af_pladser_er_ledige_34bf48", {p0: free, p1: capacity}) : t("ui.alle_pladser_er_optaget_544326");
  $('#available-locations-list').innerHTML = available.map(place => `<li>
    <span class="available-location-name">${esc(place.label)}</span>
    ${place.capacity ? `<span class="available-location-capacity" title="${th('ui.af_pladser_er_ledige_34bf48', {p0:place.vacant, p1:place.capacity})}">${place.vacant}/${place.capacity}</span>` : ''}
    ${locationAction('jump', th('locations.jump_to', {place:esc(place.label)}), `data-scroll-location="${place.target}"`)}
  </li>`).join('');
  $('#available-locations-list').hidden = !free;
  const groups = [
    {id:'ams', title:th('locations.group_ams'), kinds:['ams_2_pro', 'ams_ht'], render:renderAmsLocation},
    {id:'boxes', title:th('locations.group_boxes'), kinds:['box'], render:renderDryBoxLocation},
    {id:'shelves', title:th('locations.group_shelves'), kinds:['shelf'], render:renderShelfLocation},
  ];
  $('#location-list').innerHTML = groups.map(({id, title, kinds, render}) => {
    const cards = places.filter(place => kinds.includes(place.kind)).map(render).join('');
    return cards ? `<section class="location-group" aria-labelledby="location-group-${id}">
      <h3 id="location-group-${id}">${title}</h3>
      ${cards}
    </section>` : '';
  }).join('') || `<p>${th("ui.ingen_placeringer_endnu_opret_din_foerste_placer_6f311b")}</p>`;
}
function syncShelfFields() {
  const isShelf = $('#location-kind').value === 'shelf';
  for (const field of ['shelf-count', 'spools-per-shelf']) {
    $(`#location-${field}-field`).hidden = !isShelf;
    $(`#location-${field}`).disabled = !isShelf;
  }
}
function updateLocationFormActions(editing) {
  const key = editing ? 'ui.gem_placering_b451ce' : 'ui.opret_placering_376245';
  const save = $('#location-save');
  for (const attribute of ['title', 'aria-label']) {
    save.setAttribute(attribute, t(key));
    save.setAttribute('data-i18n-' + attribute, key);
  }
  $('#location-save-icon').setAttribute('href', editing ? '#location-icon-save' : '#location-icon-add');
  $('#location-cancel').hidden = !editing;
}
function resetLocationForm() {
  $('#location-edit-id').value = ''; $('#location-name').value = ''; $('#location-kind').value = 'box';
  $('#location-shelf-count').value = 3;
  $('#location-spools-per-shelf').value = 6;
  syncShelfFields();
  $('#location-form-heading').textContent = t("ui.opret_placering_376245");
  updateLocationFormActions(false);
}

let contentBusy = false;
let contentLocationId = null;
let expectedContentId = null;
let selectedContentId = null;
let contentOpenVersion = 0;
function contentOccupant() {
  return inventoryState.spools.find(spool => spool.location_id === contentLocationId && spool.location_slot === Number($('#location-content-slot').value));
}
function locationSpoolCopy(spool) {
  const details = [`#${spool.id}`, spool.material, spool.color,
    spool.transparency === 'transparent' ? t('ui.transparent_aac7e8') : '',
    spool.location || t('ui.lager_378168')].filter(Boolean).join(' · ');
  return `<span class="location-spool-copy"><strong>${esc(spool.name)}</strong><small>${esc(details)}</small>
    <small>${number(spool.remaining)} ${th('ui.g_tilbage_3dfac7')}</small></span>`;
}

function updateContentDescription() {
  const current = contentOccupant();
  const selected = inventoryState.spools.find(spool => spool.id === selectedContentId);
  const changes = [];
  if (current && current.id !== selectedContentId) changes.push(t('ui.den_nuvaerende_spole_flyttes_til_lager_ad7479'));
  if (selected && selected.id !== expectedContentId) changes.push(t('ui.den_valgte_spole_flyttes_fra_til_denne_plads_4d7fa2', {p0:selected.location || t('ui.lager_378168')}));
  $('#location-content-change').textContent = changes.join(' ');
  $('#location-content-save').disabled = contentBusy || selectedContentId === expectedContentId;
}

function locationSpoolOptions(spools, search, selected, name) {
  const query = search.trim().toLocaleLowerCase(getLocale());
  const terms = query ? query.split(/\s+/) : [];
  const matches = spools.filter(spool => {
    if (spool.archived) return false;
    const searchable = [spool.id, spool.name, spool.manufacturer, spool.material,
      spool.color, spool.location || t('ui.lager_378168')].join(' ').toLocaleLowerCase(getLocale());
    return terms.every(term => searchable.includes(term));
  });
  const retained = spools.find(spool => !spool.archived && spool.id === selected);
  const records = [...matches];
  if (retained && !records.includes(retained)) records.push(retained);
  records.sort((a,b) => a.name.localeCompare(b.name, getLocale(), {numeric:false}) || a.id-b.id);
  return {
    status: query ? (matches.length ? t('ui.spoler_9cc3c1', {p0:matches.length}) : t('locations.no_search_matches')) : '',
    markup: records.map(spool => `
      <label class="location-spool-choice">
        <input type="radio" name="${name}" value="${spool.id}" ${spool.id === selected ? 'checked' : ''}>
        ${spoolIllustration(spool)}${locationSpoolCopy(spool)}
      </label>`).join(''),
  };
}

function renderContentOptions() {
  const options = locationSpoolOptions(inventoryState.spools,
    $('#location-content-search').value, selectedContentId, 'location-content-choice');
  $('#location-content-results').textContent = options.status;
  $('#location-content-spool').innerHTML = options.markup;
  $('#location-content-clear').checked = selectedContentId === null;
  updateContentDescription();
}

function selectContentSlot() {
  $('#location-content-search').value = '';
  const current = contentOccupant();
  expectedContentId = current?.id ?? null;
  selectedContentId = expectedContentId;
  $('#location-content-current').innerHTML = current
    ? `${spoolIllustration(current)}${locationSpoolCopy(current)}`
    : `<p>${th('ui.pladsen_er_ledig_37e725')}</p>`;
  renderContentOptions();
}

async function openLocationContents(identity, slot=null) {
  const version=++contentOpenVersion;
  await load();
  if(version!==contentOpenVersion) return;
  const place=inventoryState.locations.find(item=>item.id===identity);
  if(!place) throw new Error(t("ui.placeringen_findes_ikke_laengere_de1a67"));
  const slots = locationSlots(place);
  if (!slots.length || (slot !== null && !slots.includes(slot))) throw new Error(t('api.vaelg_et_gyldigt_slot_1cd523'));
  contentLocationId=identity;
  setContentBusy(false);
  const initial=slots.includes(slot) ? slot : slots.find(value=>!inventoryState.spools.some(spool=>spool.location_id===identity && spool.location_slot===value)) || 1;
  $('#location-content-title').textContent=t("ui.vaelg_indhold_925a06")+place.name;
  $('#location-content-slot').innerHTML=slots.map(value=>`<option value="${value}">${esc(locationLabel(place,value))}</option>`).join('');
  $('#location-content-slot').value=String(initial);
  $('#location-content-slot-field').hidden=slots.length===1;
  $('#location-content-error').textContent='';
  selectContentSlot();
  if(!$('#location-content-dialog').open) $('#location-content-dialog').showModal();
  $('#location-content-search').focus();
}

function setContentBusy(busy) {
  contentBusy=busy;
  for(const selector of ['#location-content-slot','#location-content-choices','#location-content-search']) $(selector).disabled=busy;
}
function suggestAmsPlacements(rows, spools) {
  const claimed = new Set();
  const amsIds = new Set(inventoryState.locations
    .filter(place => ['ams_2_pro', 'ams_ht'].includes(place.kind)).map(place => place.id));
  const candidates = spools.filter(spool => !spool.archived && spool.remaining > 0)
    .sort((a,b) => a.remaining - b.remaining || a.id - b.id);
  return rows.map(row => {
    if (row.occupied === false) return 0;
    if (row.occupied !== true || !row.reported_material ||
        !/^#[0-9a-f]{6}$/i.test(row.reported_color)) return null;
    const match = candidates.find(spool => !claimed.has(spool.id) &&
      (spool.id === row.filament_id || !amsIds.has(spool.location_id)) &&
      spool.material?.toLowerCase() === row.reported_material.toLowerCase() &&
      spool.color_hex?.toLowerCase() === row.reported_color.toLowerCase());
    if (!match) return null;
    claimed.add(match.id);
    return match.id;
  });
}

let amsPlacementVersion = 0;
async function openAmsPlacements(identity) {
  const dialog = $('#ams-placement-dialog');
  if (dialog.open) return;
  const version = ++amsPlacementVersion;
  const isCurrent = () => dialog.open && version === amsPlacementVersion;
  const form = $('#ams-placement-form');
  const fields = $('#ams-placement-slots');
  const picker = $('#ams-placement-picker');
  const search = $('#ams-placement-search');
  const error = $('#ams-placement-error');
  const save = $('#ams-placement-save');
  const setup = $('#ams-placement-setup');
  setup.hidden = true;
  picker.hidden = true;
  picker.disabled = false;
  fields.innerHTML = '';
  save.disabled = true;
  form.onsubmit = event => event.preventDefault();
  error.textContent = t('locations.ams_loading');
  $('#ams-placement-name').textContent = inventoryState.locations.find(place => place.id === identity)?.name || '';
  dialog.showModal();
  try {
    const data = await request('/api/printers/status');
    if (!isCurrent()) return;
    if (!data.enabled) throw new Error(t('printer.disabled'));
    const printer = data.printers?.[0];
    if (printer?.connection?.status !== 'connected' || printer.connection.stale) {
      throw new Error(t('api.printer_sync_stale'));
    }
    const mapping = savedMappings(printer.profile_id).find(item => item.location_id === identity);
    if (!mapping) {
      setup.hidden = false;
      throw new Error(t('locations.ams_mapping_required'));
    }
    await load();
    const headers = {'Content-Type':'application/json'};
    const {rows} = await request('/api/printers/compare', {
      method:'POST', headers, body:JSON.stringify([mapping]),
    });
    if (!isCurrent()) return;
    if (rows.some(row => row.profile_context?.[0] !== printer.profile_id)) {
      throw new Error(t('api.printer_sync_conflict'));
    }
    const spools = inventoryState.spools.filter(spool => !spool.archived);
    const byId = new Map(spools.map(spool => [spool.id, spool]));
    const recommendations = suggestAmsPlacements(rows, spools);
    const defaults = recommendations.map((value,index) => (value || null) === rows[index].filament_id ? null : value);
    const selections = [...defaults];
    let activeSlot = null;
    let saving = false;
    const updateSave = () => { save.disabled = saving || selections.every(value => value === null); };

    function renderSlots() {
      fields.innerHTML = rows.map((row,index) => {
        const current = byId.get(row.filament_id);
        const selected = selections[index];
        const recommended = recommendations[index];
        const suggestedSpool = byId.get(recommended);
        const chosenSpool = byId.get(selected);
        const currentName = row.filament_name || t('locations.ams_empty');
        const keep = th('locations.ams_keep', {spool:esc(currentName)});
        const clear = th('ui.ingen_spole_ryd_pladsen_455570');
        const reported = row.occupied === true
          ? [row.reported_material, row.reported_color].filter(Boolean).join(' · ') || t('printer.unavailable')
          : t(row.occupied === false ? 'locations.ams_empty' : 'printer.sync.unverified');
        const editable = row.occupied === true || (row.occupied === false && row.filament_id != null);
        const color = /^#[0-9a-f]{6}$/i.test(row.reported_color) ? row.reported_color : '';
        return `<section class="ams-review-slot editor-section${selected === null ? '' : ' ams-review-changed'}">
          <div class="section-title"><h3>${th('printer.slot',{id:row.location_slot})}</h3>
            ${editable ? locationAction('select', th('locations.ams_choose_slot', {slot:row.location_slot}),
              `data-ams-picker-slot="${index}" aria-controls="ams-placement-picker" aria-expanded="${activeSlot === index}"`) : ''}
          </div>
          <p class="ams-review-report">${th('printer.sync.reported')} ·
            ${color ? `<i class="sync-color" aria-hidden="true" style="background:${color}"></i>` : ''}${esc(reported)}
          </p>
          <div class="ams-review-current">
            <strong>${th('locations.current_content')}</strong>
            <div class="ams-review-spool">${current ? spoolIllustration(current) + locationSpoolCopy(current) : esc(currentName)}</div>
          </div>
          ${recommended !== null ? `<div class="ams-review-recommendation"><strong>${th('locations.ams_recommendation')}</strong>
            <div class="ams-review-spool">${defaults[index] === null ? keep : suggestedSpool ? spoolIllustration(suggestedSpool) + locationSpoolCopy(suggestedSpool) : clear}</div>
          </div>` : row.occupied === true ? `<p class="ams-review-report">${th('locations.ams_no_recommendation')}</p>` : ''}
          ${selected !== defaults[index] ? `<div class="ams-review-proposed"><strong>${th('locations.ams_proposed')}</strong>
            <div class="ams-review-spool">${selected === null ? keep : chosenSpool ? spoolIllustration(chosenSpool) + locationSpoolCopy(chosenSpool) : clear}</div>
          </div>` : ''}
        </section>`;
      }).join('');
    }

    function renderPicker() {
      const row = rows[activeSlot];
      const selected = selections[activeSlot];
      const keep = row.filament_name || t('locations.ams_empty');
      const occupied = row.occupied === true;
      const options = locationSpoolOptions(occupied ? spools.filter(spool => spool.id !== row.filament_id) : [],
        search.value, selected, 'ams-spool-choice');
      $('#ams-placement-picker-title').textContent = t('locations.ams_choose_slot', {slot:row.location_slot});
      $('#ams-placement-search-field').hidden = !occupied;
      $('#ams-placement-results').textContent = options.status;
      $('#ams-placement-options').innerHTML = options.markup;
      $('#ams-placement-keep-label').textContent = t('locations.ams_keep', {spool:keep});
      $('#ams-placement-keep').checked = selected === null;
      $('#ams-placement-clear-label').hidden = occupied;
      $('#ams-placement-clear').checked = selected === 0;
    }

    fields.onclick = event => {
      const button = event.target.closest('[data-ams-picker-slot]');
      if (!button || saving) return;
      activeSlot = Number(button.dataset.amsPickerSlot);
      search.value = '';
      renderSlots();
      renderPicker();
      picker.hidden = false;
      (rows[activeSlot].occupied ? search : $('#ams-placement-keep')).focus();
    };
    search.oninput = renderPicker;
    search.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        ($('#ams-placement-options input:checked') || $('#ams-placement-options input') || $('#ams-placement-keep')).focus();
      }
    };
    picker.onchange = event => {
      if (saving || event.target.name !== 'ams-spool-choice') return;
      selections[activeSlot] = event.target.value === '' ? null : Number(event.target.value);
      error.textContent = '';
      renderSlots();
      updateSave();
    };
    error.textContent = '';
    renderSlots();
    updateSave();
    form.onsubmit = async event => {
      event.preventDefault();
      if (saving || save.disabled) return;
      const changes = selections.flatMap((selected,index) => {
        if (selected === null) return [];
        const spool = byId.get(selected);
        return [{row:rows[index], filament_id:selected || null,
          source:spool ? [spool.location_id, spool.location_slot] : null}];
      });
      const ids = changes.map(change => change.filament_id).filter(id => id !== null);
      if (new Set(ids).size !== ids.length) {
        error.textContent = t('locations.ams_duplicate');
        return;
      }
      const changedSlots = new Set(changes.map(change => change.row.location_slot));
      if (changes.some(change => change.source?.[0] === identity && !changedSlots.has(change.source[1]))) {
        error.textContent = t('locations.ams_source_slot');
        return;
      }
      saving = true;
      picker.disabled = true;
      updateSave();
      error.textContent = '';
      try {
        await request('/api/printers/placements', {method:'POST', headers, body:JSON.stringify({changes})});
        if (isCurrent()) dialog.close();
        try { await load(); notify(t('ui.placeringens_indhold_er_opdateret_152603')); }
        catch (failure) { notify(t('ui.indholdet_er_gemt_men_oversigten_kunne_ikke_opda_f12ed0') + failure.message); }
      } catch (failure) {
        if (isCurrent()) error.textContent = failure.message;
      } finally {
        saving = false;
        if (isCurrent()) { picker.disabled = false; updateSave(); }
      }
    };
  } catch (failure) {
    if (isCurrent()) error.textContent = failure.message;
  }
}

function initLocations() {
  $('#ams-placement-close').onclick = () => $('#ams-placement-dialog').close();
  $('#ams-placement-setup').onclick = () => $('#ams-placement-dialog').close();
  $('#location-content-close').onclick = $('#location-content-cancel').onclick = () => $('#location-content-dialog').close();
  $('#location-content-slot').onchange=selectContentSlot;
  $('#location-content-search').oninput=()=>renderContentOptions();
  $('#location-content-search').onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      ($('#location-content-spool input:checked') || $('#location-content-spool input') || $('#location-content-clear')).focus();
    }
  };
  $('#location-content-choices').onchange = event => {
    if (contentBusy || event.target.name !== 'location-content-choice') return;
    selectedContentId = event.target.value ? Number(event.target.value) : null;
    updateContentDescription();
  };
  $('#location-content-form').onsubmit=async event=>{
    event.preventDefault();
    if(contentBusy || selectedContentId === expectedContentId) return;
    const version=contentOpenVersion;
    setContentBusy(true);
    $('#location-content-save').disabled=true;
    $('#location-content-error').textContent='';
    try {
      await request(`/api/locations/${contentLocationId}/contents`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        slot:Number($('#location-content-slot').value),
        filament_id:selectedContentId,
        expected_filament_id:expectedContentId,
      })});
    } catch(error) {
      if(version!==contentOpenVersion) return;
      setContentBusy(false);
      $('#location-content-error').textContent=error.message;
      updateContentDescription();
      return;
    }
    if(version===contentOpenVersion) { setContentBusy(false); $('#location-content-dialog').close(); }
    try { await load(); notify(t("ui.placeringens_indhold_er_opdateret_152603")); }
    catch(error) { notify(t("ui.indholdet_er_gemt_men_oversigten_kunne_ikke_opda_f12ed0")+error.message); }
  };
  $('#location-picker').onchange = syncLocationFields;
  $('#form').elements?.remaining?.addEventListener?.('input', syncLocationFields);
  $('#available-locations-list').onclick = event => {
    const button = event.target.closest('[data-scroll-location]');
    if (!button) return;
    const target = $('#location-'+button.dataset.scrollLocation);
    if (!target) return;
    target.focus({preventScroll:true});
    target.scrollIntoView({behavior:'smooth',block:'start'});
  };
  $('#location-kind').onchange = syncShelfFields;
  syncShelfFields();
  $('#location-cancel').onclick = resetLocationForm;
  $('#location-list').onclick = async event => {
    const sync = event.target.closest('[data-sync-ams]');
    if (sync) return openAmsPlacements(Number(sync.dataset.syncAms));
    const spoolLink = event.target.closest('[data-open-spool]');
    if (spoolLink) {
      edit(Number(spoolLink.dataset.openSpool));
      return;
    }
    const locationEdit = event.target.closest('[data-edit-location]');
    if (locationEdit) {
      const place = inventoryState.locations.find(p => p.id === Number(locationEdit.dataset.editLocation));
      $('#location-edit-id').value = place.id; $('#location-name').value = place.name; $('#location-kind').value = place.kind;
      $('#location-shelf-count').value = place.shelf_count || 3;
      $('#location-spools-per-shelf').value = place.spools_per_shelf || 6;
      syncShelfFields();
      $('#location-form-heading').textContent = t("ui.rediger_placering_0e2bb7");
      updateLocationFormActions(true);
      $('#location-name').focus();
      return;
    }
    const remove = event.target.closest('[data-delete-location]');
    if (remove) {
      if (!confirm(t("ui.vil_du_slette_placeringen_c66260"))) return;
      try { await request('/api/locations/'+remove.dataset.deleteLocation,{method:'DELETE'}); resetLocationForm(); await load(); $('#location-error').textContent = ''; }
      catch(error) { $('#location-error').textContent = error.message; }
      return;
    }
    const target=event.target.closest('[data-select-location]');
    if(target) {
      try { await openLocationContents(Number(target.dataset.selectLocation), Number(target.dataset.selectSlot) || null); }
      catch(error) { $('#location-error').textContent=error.message; }
    }
  };
  $('#location-form').onsubmit = async event => {
    event.preventDefault(); $('#location-error').textContent = ''; $('#location-save').disabled = true;
    const id = $('#location-edit-id').value;
    const data = {name:$('#location-name').value, kind:$('#location-kind').value};
    if (data.kind === 'shelf') {
      data.shelf_count = Number($('#location-shelf-count').value);
      data.spools_per_shelf = Number($('#location-spools-per-shelf').value);
    }
    try {
      await request('/api/locations'+(id ? '/'+id : ''), {method:id ? 'PUT' : 'POST', headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      resetLocationForm(); await load(); notify(t("ui.placeringen_er_gemt_7f5670"));
    } catch(error) { $('#location-error').textContent = error.message; }
    finally { $('#location-save').disabled = false; }
  };
}

export { initLocations, populateLocations, renderLocations };
