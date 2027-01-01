import { openInventoryLabel } from './labels.js';
import { t, th, getLocale, tn } from './i18n.js';
import { load } from './actions.js';
import { openConsumption, openSpoolPrintHistory } from './consumption.js';
import { $, compareLocations, esc, notify, number, productLink, purchaseLabel, request, spoolIllustration } from './core.js';
import { inventoryState, usageState } from './inventory-data.js';
import { populateLocations } from './locations.js';
let lastHandledLink = null;
function resetSpoolLink() { lastHandledLink = null; }
// Inventory cards, filters and spool editing.
function populateMaterialTypes(names) {
  for (const [selector, options] of [['#material-list', names], ['#material-subtype-options', inventoryState.materialSubtypes]]) {
    const select = $(selector);
    const previous = select.value;
    select.innerHTML = `<option value="">${th(selector === '#material-list' ? 'admin.material_name' : 'ui.ikke_angivet_898bb9')}</option>`
      + options.map(name => `<option>${esc(name)}</option>`).join('');
    select.value = previous || '';
  }
}
const materialKey = value => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('da');
function summarizeMaterials(records) {
  const groups = new Map();
  for (const spool of records) {
    const label = spool.material.trim().replace(/\s+/g, ' ');
    const key = label.toLocaleLowerCase('da');
    if (!groups.has(key)) groups.set(key, {name: label, remaining: 0, total: 0, available: 0});
    const group = groups.get(key);
    group.remaining += spool.remaining;
    group.total += 1;
    if (spool.remaining > 0) group.available += 1;
  }
  return [...groups.values()].sort((a, b) => b.remaining - a.remaining || a.name.localeCompare(b.name, getLocale()));
}
const expandedMaterials = new Set();
const expandedSubtypes = new Set();
function summarizeMaterialColors(records, material) {
  const colors = new Map();
  for (const spool of records.filter(item => materialKey(item.material) === materialKey(material))) {
    const name = (spool.color || '').trim().replace(/\s+/g, ' ') || (spool.transparency === 'transparent' ? t("ui.transparent_aac7e8") : t("ui.ingen_farve_angivet_930385"));
    const key = materialKey(name);
    if (!colors.has(key)) colors.set(key, {name, color: /^#[0-9a-f]{6}$/i.test(spool.color_hex) ? spool.color_hex : '#bd93f9', remaining:0, total:0, available:0});
    const color = colors.get(key);
    color.remaining += spool.remaining;
    color.total++;
    if (spool.remaining > 0) color.available++;
  }
  return [...colors.values()].sort((a,b) => b.remaining-a.remaining || a.name.localeCompare(b.name,getLocale()));
}
function materialBranches(records, material) {
  const subtypes = new Map();
  for (const spool of records) {
    if (materialKey(spool.material) !== materialKey(material)) continue;
    const name = (spool.material_subtype || '').trim().replace(/\s+/g, ' ');
    const key = materialKey(name);
    if (!subtypes.has(key)) subtypes.set(key, {name, spools: []});
    subtypes.get(key).spools.push(spool);
  }
  return [...subtypes.values()].sort((a,b) =>
    Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name, getLocale())
  );
}
function renderMaterialOverview(materials, inventory) {
  if (!materials.length) return `<p class="material-empty">${th("ui.tilfoej_filament_for_at_se_dit_lager_fordelt_paa_18ef36")}</p>`;
  const weight = remaining => `<td class="material-weight">${number(remaining / 1000)} kg <small>${th("ui.g_f7739a", {p1: number(remaining)})}</small></td>`;
  const cells = group => `${weight(group.remaining)}<td>${group.available}</td><td>${group.total-group.available}</td>`;
  const branchRows = (material, materialIndex) => {
    const branches = materialBranches(inventory, material);
    const showSubtypes = branches.some(branch => branch.name);
    return branches.map(({name, spools}, branchIndex) => {
      const colors = summarizeMaterialColors(spools, material);
      const totals = colors.reduce((sum, color) => {
        sum.remaining += color.remaining;
        sum.available += color.available;
        sum.total += color.total;
        return sum;
      }, {remaining:0, available:0, total:0});
      const label = name || t('inventory.no_subtype');
      const key = JSON.stringify([materialKey(material), materialKey(name)]);
      const expanded = expandedSubtypes.has(key);
      const rowIds = colors.map((_, index) => `subtype-colors-${materialIndex}-${branchIndex}-${index}`);
      const heading = showSubtypes ? `<tr class="material-subtype-row"><th scope="row"><span class="material-color-name"><button type="button" class="material-toggle" data-toggle-subtype="${esc(key)}" aria-expanded="${expanded}" aria-controls="${rowIds.join(' ')}" aria-label="${th('inventory.expand_material', {name: esc(label)})}">${expanded ? '▾' : '▸'}</button>${esc(label)}</span></th>${cells(totals)}</tr>` : '';
      return heading + colors.map((color, index) => `<tr${showSubtypes ? ` class="material-subtype-color" id="${rowIds[index]}"${expanded ? '' : ' hidden'}` : ''}><th scope="row"><span class="material-color-name"><span class="material-color-branch" aria-hidden="true">↳</span><span class="material-color-swatch" style="--color:${color.color}" aria-hidden="true"></span>${esc(color.name)} <small>(${color.total} ${tn("ui.spole_8101b6", "ui.spoler_cde0a7", color.total, true)})</small></span></th>${cells(color)}</tr>`).join('');
    }).join('');
  };
  return `<table><thead><tr><th scope="col">${th("ui.materiale_type_c9114d")}</th><th scope="col">${th("ui.tilbage_3b8d1a")}</th><th scope="col">${th("ui.ruller_paa_lager_22a60c")}</th><th scope="col">${th("ui.tomme_ruller_4a43a3")}</th></tr></thead>${materials.map((group,index) => {
    const key = materialKey(group.name);
    const expanded = expandedMaterials.has(key);
    return `<tbody><tr><th scope="row"><span class="material-type-heading"><button type="button" class="material-toggle" data-toggle-material="${esc(group.name)}" aria-expanded="${expanded}" aria-controls="material-colors-${index}" aria-label="${th("inventory.expand_material", {name: esc(group.name)})}">${expanded ? '▾' : '▸'}</button><a href="#cards" data-filter-material="${esc(group.name)}" aria-label="${th("ui.vis_spoler_af_typen_065816", {p6: esc(group.name)})}">${esc(group.name)}</a></span></th>${weight(group.remaining)}<td>${group.available}</td><td>${group.total-group.available}</td></tr></tbody><tbody id="material-colors-${index}"${expanded ? '' : ' hidden'} class="material-color-rows">${branchRows(group.name, index)}</tbody>`;
  }).join('')}</table>`;
}
function groupFilaments(records, byLocation = false) {
  const groups = new Map();
  const fields = ['name', 'manufacturer', 'material', 'material_subtype', 'catalog_id', 'product_id', 'product_url', 'color', 'color_hex', 'transparency', 'diameter', 'weight', 'purchase_format', 'archived'];
  for (const spool of records) {
    const keyParts = fields.map(field => field === 'color_hex' ? (spool.color_hex || '').toUpperCase() : spool[field] ?? '');
    if (byLocation) {
      keyParts.push(spool.location_id ?? spool.location ?? '', spool.location_slot ?? null);
    }
    const key = JSON.stringify(keyParts);
    if (!groups.has(key)) groups.set(key, {...spool, remaining: 0, weight: 0, members: []});
    const group = groups.get(key);
    group.members.push(spool);
    group.remaining += spool.remaining;
    group.weight += spool.weight;
    const locations = [...new Set(group.members.map(item => item.location || ''))];
    group.location = locations.length === 1 ? locations[0] : t("ui.flere_placeringer_66f9b6");
  }
  return [...groups.values()];
}
function spoolActionButtons(spool) {
  const consumeIcon = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3v10m-4-4 4 4 4-4M5 14v6h14v-6"/></svg>`;
  const qrIcon = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h2v2h-2zM19 13h2v4h-2zM13 19h4v2h-4zM19 19h2v2h-2z"/></svg>';
  return `<button type="button" class="spool-action-icon" data-spool-label="${spool.id}" title="${th('labels.native_edit_print')}" aria-label="${th('labels.open_spool_design',{name:esc(spool.name)})}">${qrIcon}</button><button type="button" class="spool-action-icon" data-consume="${spool.id}" title="${th("ui.registrer_forbrug_ca945d")}" aria-label="${th("ui.registrer_forbrug_paa_db38c3", {p1: esc(spool.name)})}">${consumeIcon}</button>`;
}
function remainingPercent(spool) { return Math.round(spool.remaining / spool.weight * 100); }
function renderSpoolCard(s) {
  const percent = remainingPercent(s);
  const color = /^#[a-f0-9]{6}$/i.test(s.color_hex) ? s.color_hex : '#bd93f9';
  return `<article class="card${s.members.length > 1 ? ' grouped-card' : ''}" tabindex="0" ${s.members.length === 1 ? `data-edit="${s.id}" aria-label="${th("ui.rediger_4d69d1", {p1: esc(s.name)})}"` : `data-expand aria-label="${th("ui.vaelg_en_spole_fra_30faee", {p0: esc(s.name)})}"`}><div class="card-body"><div class="spool-card-heading"><div class="spool-card-copy"><div class="spool-card-labels"><span class="badge">${esc([s.material,s.material_subtype].filter(Boolean).join(' '))}</span>${s.members.length > 1 ? `<span class="quantity-badge">${th("ui.spoler_9cc3c1", {p0: s.members.length})}</span>` : ''}</div><div class="manufacturer">${esc(s.manufacturer)}</div><h3>${esc(s.name)}${s.archived ? ` <small class="archived-label">${th("ui.arkiveret_e47d8a")}</small>` : ''}</h3><div class="product-id">${s.product_id ? `${th("ui.produkt_id_ed128a", {p0: esc(s.product_id)})}` : ''}</div><div class="color-name"><span class="swatch" style="background:${color}"></span>${th("ui.mm_cd3f10", {p9: esc(s.color || (s.transparency === 'transparent' ? t("ui.klar_79aac7") : t("ui.ingen_farve_angivet_930385"))), p10: s.transparency === 'transparent' ? th("ui.transparent_c8a1fe") : '', p11: number(s.diameter)})}</div><div class="purchase-format">${esc(purchaseLabel(s.purchase_format))}</div></div><div class="spool-card-graphic" style="--spool:${color}" aria-hidden="true"><div class="spool${s.transparency === 'transparent' ? ' transparent-spool' : ''}"></div></div></div><div class="spool-card-buttons"><button class="add-more" data-more="${s.id}">${th("ui.tilfoej_flere_930012")}</button>${productLink(s.product_url) ? `<a class="repurchase" href="${esc(productLink(s.product_url))}" target="_blank" rel="noopener noreferrer">${th("ui.genkoeb_0bf2e8")}</a>` : ''}</div><div class="weight-label"><span><b>${number(s.remaining)} g</b>${th("ui.g_1b1ff7", {p17: number(s.weight)})}</span><span>${th("ui.tilbage_312c7e", {p19: percent})}</span></div><div class="bar${percent < 20 ? ' stock-low' : ''}"><span style="width:${percent}%"></span></div><div class="card-bottom"><span class="location" title="${esc(s.location)}">⌖ ${esc(s.location || t("ui.ingen_placering_96a4dd"))}</span>${s.members.length === 1 ? `<div class="card-actions">${spoolActionButtons(s)}</div>` : `<span>${th("ui.samlet_vaegt_22607d")}</span>`}</div>${s.members.length > 1 ? `<details class="spool-members"><summary>${th("ui.se_og_rediger_spoler_6b9775", {p0: s.members.length})}</summary>${s.members.map(item => `<div class="spool-member" data-edit="${item.id}" tabindex="0" aria-label="${th("ui.rediger_4d69d1", {p1: esc(item.name)})}"><div><strong>${th("ui.g_bc1299", {p2: esc(item.name), p3: number(item.remaining)})}</strong><small>${esc(item.active_slot || item.location || t("ui.ingen_placering_96a4dd"))}${item.purchase_date ? th("ui.koebt_f68e8d") + esc(item.purchase_date) : ''}</small></div><div class="card-actions">${spoolActionButtons(item)}</div></div>`).join('')}</details>` : ''}</div></article>`;
}

function renderCardsByMaterial(cards) {
  const materials = new Map();
  for (const card of cards) {
    const key = materialKey(card.material);
    if (!materials.has(key)) materials.set(key, {name:card.material.trim(), cards:[]});
    materials.get(key).cards.push(card);
  }
  const byName = (a,b) => a.name.localeCompare(b.name, getLocale());
  return [...materials.values()].sort(byName).map(material =>
    `<h3 class="inventory-type-heading">${esc(material.name)}</h3>` +
    material.cards.sort(byName).map(renderSpoolCard).join('')
  ).join('');
}

function renderInventory() {
  const inventory = inventoryState.spools.filter(spool => !spool.archived);
  $('#material-overview').innerHTML = renderMaterialOverview(summarizeMaterials(inventory), inventory);
  $('#nav-count').textContent = inventory.length;
  const query = $('#search').value.toLocaleLowerCase('da'); const material = $('#material-filter').value; const stock = $('#stock-filter').value;
  const usedSpools = stock === 'in-use'
    ? new Set(usageState.entries.map(entry => entry.filament_id))
    : null;
  const amsLocations = stock === 'active'
    ? new Set(inventoryState.locations
        .filter(place => ['ams_2_pro', 'ams_ht'].includes(place.kind))
        .map(place => place.id))
    : null;
  const stockMatches = {
    'in-use': spool => Boolean(spool.manually_in_use) || usedSpools.has(spool.id),
    active: spool => spool.location_slot != null && amsLocations.has(spool.location_id),
    available: spool => spool.remaining > 0,
    empty: spool => spool.remaining === 0,
    low: spool => spool.remaining > 0 && spool.remaining / spool.weight < 0.2,
  }[stock];
  let filtered = inventoryState.spools.filter(s => ($('#archive-filter').value === 'all' || ($('#archive-filter').value === 'archived' ? Boolean(s.archived) : !s.archived)) && [s.name,s.product_id,s.manufacturer,s.material,s.color,s.location,s.notes,s.transparency === 'transparent' ? 'transparent' : '',purchaseLabel(s.purchase_format)].join(' ').toLocaleLowerCase('da').includes(query) && (!material || materialKey(s.material) === materialKey(material)) && (!stockMatches || stockMatches(s)));
  const sort = $('#sort').value;
  const groups = groupFilaments(filtered, sort === 'location');
  if (sort === 'name') groups.sort((a,b) => a.name.localeCompare(b.name,getLocale()));
  if (sort === 'remaining') groups.sort((a,b) => a.remaining-b.remaining);
  $('#count').textContent = t("ui.kort_6b5c86", {p0: filtered.length, p1: tn("ui.spole_8101b6", "ui.spoler_cde0a7", filtered.length, false), p2: groups.length});
  if (sort === 'location') groups.sort(compareLocations);
  $('#cards').innerHTML = sort === 'material' ? renderCardsByMaterial(groups) : groups.map(renderSpoolCard).join('');
  $('#empty').hidden = filtered.length !== 0;
  $('#empty h2').textContent = inventoryState.spools.length ? t("ui.ingen_spoler_matcher_din_soegning_3382ad") : t("ui.et_godt_print_starter_med_en_spole_0f556f");
  $('#empty p').textContent = inventoryState.spools.length ? t("ui.proev_en_anden_soegning_eller_juster_dine_filtre_50d16c") : t("ui.tilfoej_din_foerste_spole_og_faa_overblik_over_d_0119c2");
  $('#empty-add').hidden = inventoryState.spools.length > 0;
}
const catalogSpoolFields = ['manufacturer','material','material_subtype','color','color_hex','transparency','product_id','product_url'];
function populateSpoolField(form, key, value) {
  const field = form.elements.namedItem(key);
  if (!field) return;
  field.value = value ?? '';
  if (value && !field.value && (key === 'material' || key === 'material_subtype')) {
    const option = document.createElement('option');
    option.value = option.textContent = value;
    field.add(option);
    field.value = value;
  }
}
let editingSpoolEtag;
function edit(id) {
  const spool = inventoryState.spools.find(item => item.id === id);
  editingSpoolEtag = spool?.etag;
  $('#archive-spool').hidden = !id || (!spool?.archived && spool?.remaining !== 0);
  $('#archive-spool').textContent = spool?.archived ? t("ui.gendan_spole_bca63f") : t("ui.arkiver_spole_ee4372");
  $('#archive-info').hidden = !spool?.archived;
  const form = $('#form');
  form.reset();
  $('#spool-manually-in-use').checked = Boolean(spool?.manually_in_use);
  populateMaterialTypes(inventoryState.materialTypes);
  form.elements.id.value = id || '';
  $('#quantity-field').hidden = Boolean(id);
  form.elements.quantity.disabled = Boolean(id);
  $('#form-error').textContent = '';
  $('#delete').hidden = !id;
  $('#modal-title').textContent = id ? t("ui.rediger_filament_0d31aa") : t("ui.tilfoej_filament_5228ff");
  for (const [key, value] of Object.entries(spool ?? {})) populateSpoolField(form, key, value);
  form.elements.catalog_id.value = spool?.catalog_id || '';
  showCatalogProduct(form, spool?.catalog_product);
  $('#spool-editor-summary').hidden = !spool;
  if (spool) {
    const stock = th('spool_editor.remaining', {remaining:number(spool.remaining), weight:number(spool.weight)});
    $('#spool-editor-stock').innerHTML = `${spoolIllustration(spool)}<div>
      <strong>${esc(spool.name)}</strong>
      <small>${esc([spool.material, spool.color, `#${spool.id}`].filter(Boolean).join(' · '))}</small>
      <meter${remainingPercent(spool) < 20 ? ' class="stock-low"' : ''} min="0" max="${Number(spool.weight)}" value="${Number(spool.remaining)}" aria-label="${stock}"></meter>
      <small>${stock}</small>
    </div>`;
  }
  populateLocations(id);
  $('#editor').showModal();
}
function showCatalogProduct(form, product) {
  const identity = form.elements.catalog_id.value;
  for (const key of catalogSpoolFields) {
    const field = form.elements[key];
    if (['material','material_subtype','color_hex','transparency'].includes(key)) field.disabled = Boolean(identity);
    else field.readOnly = Boolean(identity);
  }
  $('#spool-catalog-summary').hidden = !identity;
  if (!identity) return;
  $('#spool-catalog-name').textContent = [product?.product, product?.color_name].filter(Boolean).join(' · ') || identity;
  $('#spool-catalog-variant').textContent = `RFID ${identity}`;
  $('#spool-catalog-link').href = `#catalog/${encodeURIComponent(identity)}`;
}
function createCatalogSpool(variant) {
  edit();
  const form = $('#form');
  const values = {
    ...variant.spool_fields,
    catalog_id: variant.id,
    name: [variant.product, variant.color_name].filter(Boolean).join(' · ') || variant.id,
    product_id: variant.sku,
    product_url: variant.product_url,
  };
  if (variant.weight) {
    values.weight = variant.weight;
    values.remaining = variant.weight;
  }
  for (const [key, value] of Object.entries(values)) populateSpoolField(form, key, value);
  showCatalogProduct(form, variant);
}
function addMore(id) {
  const source = inventoryState.spools.find(s => s.id === id);
  if (!source) return;
  edit();
  const form = $('#form');
  for (const key of ['catalog_id','name','manufacturer','material','material_subtype','color','color_hex','transparency','product_id','product_url','purchase_format','weight','diameter','price','nozzle_temp','bed_temp']) {
    populateSpoolField(form, key, source[key]);
  }
  if (!source.catalog_id) form.elements.material.value = inventoryState.materialTypes.find(
    name => materialKey(name) === materialKey(source.material)
  ) ?? '';
  form.elements.remaining.value = source.weight;
  const today = new Date();
  form.elements.purchase_date.value = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
  $('#modal-title').textContent = t("ui.tilfoej_flere_af_samme_filament_170c70");
  showCatalogProduct(form, source.catalog_product);
  form.elements.quantity.focus();
}
async function handleSpoolLink() {
  if (!inventoryState.loaded) return;
  const hash = window.location.hash;
  const editing = hash.startsWith('#edit-spool/');
  if (!editing && !hash.startsWith('#spool/')) { lastHandledLink = null; return; }
  if (lastHandledLink === hash) return;
  lastHandledLink = hash;
  const spool = inventoryState.spools.find(s => s.label_token === hash.split('/')[1]);
  if (!spool) { notify(t("ui.spolen_i_linket_findes_ikke_laengere_128284")); return; }
  if (editing) edit(spool.id);
  else await openConsumption(spool.id);
}

function initInventory() {
  $('#add').onclick = $('#empty-add').onclick = () => edit();
  $('#open-spool-print-history').onclick = () => {
    const id = Number($('#form').elements.id.value);
    const spool = inventoryState.spools.find(item => item.id === id);
    if (spool) return openSpoolPrintHistory(spool);
  };
  $('#spool-catalog-link').onclick = () => $('#editor').close();
  $('#close').onclick = $('#cancel').onclick = () => $('#editor').close();
  $('#cards').onclick = async e => { const label = e.target.closest('[data-spool-label]'); if(label) { if(label.disabled)return; label.disabled=true; try { await openInventoryLabel(Number(label.dataset.spoolLabel)); } catch(error) { notify(error.message); } finally { label.disabled=false; } return; } const more = e.target.closest('[data-more]'); if(more) { addMore(Number(more.dataset.more)); return; } const consume = e.target.closest('[data-consume]'); if (consume) { openConsumption(Number(consume.dataset.consume)); return; } if (e.target.closest('button, a, summary')) return; const target = e.target.closest('[data-edit]'); if(target) { edit(Number(target.dataset.edit)); return; } const card = e.target.closest('[data-expand]'); if(card && !e.target.closest('details')) card.querySelector('details').open = true; };
  $('#cards').onkeydown = event => { if (!['Enter', ' '].includes(event.key) || !event.target.matches('[data-edit], [data-expand]')) return; event.preventDefault(); event.target.click(); };
  $('#material-overview').onclick = event => {
    const toggle = event.target.closest('[data-toggle-material], [data-toggle-subtype]');
    if (toggle) {
      const subtypeKey = toggle.dataset.toggleSubtype;
      const key = subtypeKey ?? materialKey(toggle.dataset.toggleMaterial);
      const openBranches = subtypeKey ? expandedSubtypes : expandedMaterials;
      const expanded = !openBranches.has(key);
      if (expanded) openBranches.add(key); else openBranches.delete(key);
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? '▾' : '▸';
      for (const id of toggle.getAttribute('aria-controls').split(' ')) {
        document.getElementById(id).hidden = !expanded;
      }
      return;
    }
    const link = event.target.closest('[data-filter-material]');
    if (!link) return;
    event.preventDefault();
    const spool = inventoryState.spools.find(item => materialKey(item.material) === materialKey(link.dataset.filterMaterial));
    if (!spool) return;
    $('#material-filter').value = spool.material;
    renderInventory();
    $('#cards').scrollIntoView?.({behavior:'smooth',block:'start'});
  };
  for(const id of ['search','material-filter','archive-filter','stock-filter','sort']) $('#'+id).addEventListener('input',renderInventory);
  $('#form').onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    const data = Object.fromEntries(new FormData(form));
    const id = data.id;
    data.price = form.elements.price.value;
    data.manually_in_use = $('#spool-manually-in-use').checked;
    delete data.id;
    if (data.catalog_id) for (const key of catalogSpoolFields) delete data[key];
    const selected = $('#location-picker').value;
    [data.location_id, data.location_slot] = selected ? selected.split(':').map(value => value === '' ? null : Number(value)) : [null, null];
    const headers = {'Content-Type': 'application/json'};
    if (id && editingSpoolEtag) headers['If-Match'] = editingSpoolEtag;
    const quantity = id ? 1 : Number(data.quantity);
    if (!id) data.quantity = quantity;
    $('#save').disabled = true;
    try {
      await request(id ? `/api/filaments/${id}` : '/api/filaments', {
        method: id ? 'PUT' : 'POST',
        headers,
        body: JSON.stringify(data),
      });
      $('#editor').close();
      await load();
      notify(!id && quantity > 1 ? t("ui.spoler_er_oprettet_255e1f", {p0: quantity}) : t("ui.filamentet_er_gemt_bf337d"));
    } catch (error) {
      $('#form-error').textContent = error.message;
    } finally {
      $('#save').disabled = false;
    }
  };
  $('#archive-spool').onclick = async () => {
    const id = Number($('#form').elements.id.value);
    const spool = inventoryState.spools.find(item => item.id === id);
    if (!spool) return;
    if (!spool.archived && !confirm(t("ui.arkiver_den_tomme_spole_placeringen_frigives_og__8bd199"))) return;
    $('#archive-spool').disabled = true;
    try {
      const headers = {'Content-Type': 'application/json'};
      if (editingSpoolEtag) headers['If-Match'] = editingSpoolEtag;
      await request(`/api/filaments/${id}/archive`, {
        method: 'POST', headers, body: JSON.stringify({archived: !spool.archived}),
      });
      $('#editor').close(); await load(); notify(spool.archived ? t("ui.spolen_er_gendannet_uden_placering_27b388") : t("ui.spolen_er_arkiveret_og_placeringen_er_frigivet_d25ff4"));
    } catch(error) { $('#form-error').textContent = error.message; }
    finally { $('#archive-spool').disabled = false; }
  };
  $('#delete').onclick = async () => {
    if (!confirm(t("ui.vil_du_slette_denne_spole_permanent_9139bf"))) return;
    try {
      const id = $('#form').elements.id.value;
      const headers = editingSpoolEtag ? {'If-Match': editingSpoolEtag} : {};
      await request(`/api/filaments/${id}`, {method: 'DELETE', headers});
      $('#editor').close();
      await load();
      notify(t("ui.spolen_er_slettet_837e32"));
    } catch (error) {
      $('#form-error').textContent = error.message;
    }
  };
  $('#open-product-link').onclick = () => { const link = productLink($('#product-url').value.trim()); if (!link) { $('#form-error').textContent = t("ui.indtast_et_gyldigt_produktlink_med_http_eller_ht_633e6a"); $('#product-url').focus(); return; } window.open(link, '_blank', 'noopener,noreferrer'); };
}

export { createCatalogSpool, edit, handleSpoolLink, initInventory, populateMaterialTypes, renderInventory, resetSpoolLink, summarizeMaterials };
