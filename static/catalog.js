import { load } from './actions.js';
import { $, esc, notify, productLink, request, swatchBackground } from './core.js';
import { getLocale, t, th } from './i18n.js';
import { createCatalogSpool } from './inventory.js';

let catalog;
let selectedMaterial = "";
let linkId;
let readyMatches = new Map();
const title = variant => [variant.product, variant.color_name].filter(Boolean).join(' · ') || variant.id;
const cardName = variant => variant.color_name || variant.id;

function renderMaterialFilters() {
  const materials = [...new Set(catalog.variants.map(variant => variant.material).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, getLocale(), {numeric:true}));
  if (!materials.includes(selectedMaterial)) selectedMaterial = '';
  $('#catalog-material-filter').hidden = !materials.length;
  $('#catalog-material-options').innerHTML = ['', ...materials].map(material =>
    `<label class="catalog-material-option">
      <input type="radio" name="catalog-material" value="${esc(material)}"${material === selectedMaterial ? ' checked' : ''}>
      <span>${material ? esc(material) : th('catalog.material_all')}</span>
    </label>`).join('');
}

function subtype(variant) {
  return variant.spool_fields?.material_subtype || '';
}

function renderSubtypeFilter() {
  const select = $('#catalog-subtype');
  const previous = select.value;
  const subtypes = [...new Set(catalog.variants
    .filter(variant => !selectedMaterial || variant.material === selectedMaterial)
    .map(subtype).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, getLocale(), {numeric:true}));
  $('#catalog-subtype-field').hidden = !subtypes.length;
  select.innerHTML = `<option value="">${th('catalog.subtype_all')}</option>` + subtypes.map(name =>
    `<option value="${esc(name)}">${esc(name)}</option>`).join('');
  select.value = subtypes.includes(previous) ? previous : '';
}

function palettePosition(variant) {
  const color = variant.color_hexes?.[0];
  if (!/^[0-9a-f]{8}$/i.test(color)) return 6;

  const rgb = Number.parseInt(color.slice(0, 6), 16);
  const red = rgb >> 16;
  const green = (rgb >> 8) & 255;
  const blue = rgb & 255;
  const light = Math.max(red, green, blue);
  const dark = Math.min(red, green, blue);
  const chroma = light - dark;
  if (chroma <= 12) return (light + dark) / 2 - 256;

  if (light === red) {
    const hue = (green - blue) / chroma;
    // Start 15° before pure red to keep warm and cool reds together.
    return hue < -0.25 ? hue + 6 : hue;
  }
  if (light === green) return (blue - red) / chroma + 2;
  return (red - green) / chroma + 4;
}

function renderCards() {
  const query = $('#catalog-search').value.trim().toLocaleLowerCase(getLocale());
  const exactVariant = catalog.variants.find(variant =>
    variant.aliases.some(alias => alias.toLowerCase() === query));
  const selectedSubtype = $('#catalog-subtype').value;
  const matches = catalog.variants.filter(variant =>
    (!selectedMaterial || variant.material === selectedMaterial) &&
    (!selectedSubtype || subtype(variant) === selectedSubtype) &&
    (exactVariant ? variant === exactVariant :
      [title(variant), variant.material, ...variant.aliases, variant.sku].join(' ').toLocaleLowerCase(getLocale()).includes(query)));
  const compareNames = new Intl.Collator(getLocale(), {sensitivity:'base', numeric:false}).compare;
  const sort = $('#catalog-sort').value;
  const direction = sort === 'name-desc' ? -1 : 1;
  matches.sort((a, b) =>
    (sort === 'palette' ? palettePosition(a) - palettePosition(b) : 0) ||
    direction * compareNames(cardName(a), cardName(b)));
  $('#catalog-cards').innerHTML = matches.map(variant => {
    const url = productLink(variant.product_url);
    const stock = variant.spools.filter(spool => !spool.archived && spool.remaining > 0);
    return `<article class="card">
      ${stock.length ? `<span class="catalog-stock-ribbon">${th('ui.paa_lager_633729')}</span>` : ''}
      <div class="catalog-card-swatch" aria-hidden="true"><div style="background:${swatchBackground(variant.color_hexes)}"></div></div>
      <div class="card-body">
      <div class="spool-card-labels"><span class="badge">${esc(variant.product || variant.material || variant.id)}</span></div>
      <h3>${esc(cardName(variant))}</h3>
      <dl class="catalog-card-identifiers">
        ${variant.sku ? `<div><dt>SKU</dt><dd>${esc(variant.sku)}</dd></div>` : ''}
        <div><dt>RFID</dt><dd>${esc(variant.aliases.join(', '))}</dd></div>
      </dl>
      ${variant.active ? '' : `<p>${th('catalog.retired')}</p>`}
      <p>${th('catalog.stock', {count:stock.length})}
        ${stock.map(spool => `<a href="#edit-spool/${esc(spool.label_token)}">#${esc(spool.id)}</a>`).join(' ')}
      </p>
      ${variant.link_conflict ? `<p>${th('catalog.link_conflict')}</p>` : ''}
      <div class="spool-card-buttons">
        ${variant.active ? `<button type="button" data-create="${esc(variant.id)}">${th('catalog.add')}</button>` : ''}
        <button type="button" data-add-to-list="${esc(variant.id)}">${th('lists.add')}</button>
        <button type="button" class="catalog-edit-link" data-link="${esc(variant.id)}">${th('catalog.edit_link')}</button>
        ${url ? `<a class="repurchase" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${th('catalog.buy')}</a>` : ''}
      </div>
    </div></article>`;
  }).join('') || `<p>${th(catalog.fetched_at ? 'catalog.empty_search' : 'catalog.empty')}</p>`;
}

function partitionMatches(spools, byId) {
  const groups = new Map();
  const manual = [];
  for (const spool of spools) {
    const variant = byId.get(spool.candidates[0]);
    if (spool.candidates.length !== 1 || !variant) {
      manual.push(spool);
      continue;
    }
    if (!groups.has(variant.id)) groups.set(variant.id, []);
    groups.get(variant.id).push(spool);
  }
  for (const [id, rows] of groups) {
    const variant = byId.get(id);
    const urls = new Set([variant.product_url, ...rows.map(spool => spool.product_url)].filter(Boolean));
    if (variant.link_conflict || urls.size > 1) {
      manual.push(...rows.map(spool => ({...spool, linkConflict:true})));
      groups.delete(id);
    }
  }
  return {groups, manual};
}

function filterManualMatches() {
  const query = $('#catalog-manual-search').value.trim().toLocaleLowerCase(getLocale());
  let matches = 0;
  for (const row of $('#catalog-match-list').querySelectorAll('[data-match-search]')) {
    row.hidden = !row.dataset.matchSearch.toLocaleLowerCase(getLocale()).includes(query);
    if (!row.hidden) matches++;
  }
  $('#catalog-manual-empty').hidden = matches > 0;
}

function renderVariantOptions(picker) {
  const input = picker.querySelector('[data-variant-search]');
  const selected = picker.querySelector('input[type="hidden"]').value;
  const query = selected ? '' : input.value.trim().toLocaleLowerCase(getLocale());
  const terms = query.split(/\s+/).filter(Boolean);
  const preferred = new Set(picker.dataset.candidates.split(' ').filter(Boolean));
  const options = [];
  for (const variant of catalog.variants) {
    if (!variant.active) continue;
    const matches = variant.active_aliases.filter(id => preferred.has(id));
    const text = [title(variant), variant.sku, ...variant.active_aliases].join(' ').toLocaleLowerCase(getLocale());
    if (terms.length ? terms.every(term => text.includes(term)) : matches.length) {
      const exactId = variant.active_aliases.find(id => id.toLocaleLowerCase(getLocale()) === query);
      options.push({variant, id:exactId || matches[0] || variant.id, exact:Boolean(exactId || variant.sku === query)});
    }
  }
  options.sort((a, b) => Number(b.exact) - Number(a.exact) || Number(preferred.has(b.id)) - Number(preferred.has(a.id)));
  const results = picker.querySelector('.catalog-variant-results');
  results.innerHTML = options.slice(0, 8).map(({variant, id}) => `
    <button type="button" data-variant-option="${esc(id)}" data-variant-name="${esc(title(variant))}">
      <strong>${esc(title(variant))}</strong>
      <small>${esc([id, variant.sku ? `SKU ${variant.sku}` : ''].filter(Boolean).join(' · '))}</small>
    </button>`).join('') || `<p>${th(terms.length ? 'catalog.variant_empty' : 'catalog.variant_prompt')}</p>`;
  results.hidden = false;
}

function renderMatches() {
  const active = catalog.variants.filter(variant => variant.active);
  $('#catalog-matches').hidden = !active.length || !catalog.unmatched.length;
  $('#catalog-match-count').textContent = catalog.unmatched.length;
  const byId = new Map(active.flatMap(variant => variant.active_aliases.map(id => [id, variant])));
  const {groups, manual} = partitionMatches(catalog.unmatched, byId);
  readyMatches = groups;
  const readyCount = catalog.unmatched.length - manual.length;
  $('#catalog-ready-form').hidden = !readyCount;
  $('#catalog-ready-count').textContent = t('catalog.ready_heading', {count:readyCount});
  $('#catalog-ready-list').innerHTML = [...groups].map(([id, spools]) => {
    const variant = byId.get(id);
    return `<label class="catalog-ready-row">
      <input type="checkbox" name="product" value="${esc(id)}" checked>
      <span><strong>${esc(title(variant))}</strong>
      <small>${esc([variant.sku ? `SKU ${variant.sku}` : '', ...new Set(spools.map(spool => spool.candidates[0]))].filter(Boolean).join(' · '))}</small></span>
      <span class="quantity-badge">${th('catalog.spool_count', {count:spools.length})}</span>
    </label>`;
  }).join('');
  $('#catalog-match-form').hidden = !manual.length;
  $('#catalog-manual-count').textContent = t('catalog.manual_heading', {count:manual.length});
  $('#catalog-manual-search').value = '';
  $('#catalog-manual-empty').hidden = true;
  $('#catalog-match-list').innerHTML = manual.map(spool => {
    const suggestions = spool.candidates.map(id => `${id} · ${title(byId.get(id))}`).join(', ');
    const url = productLink(spool.product_url);
    const description = `catalog-suggestions-${spool.id}`;
    return `<div class="catalog-match" data-match-search="${esc([spool.name, spool.product_id, spool.id, suggestions].filter(Boolean).join(' '))}">
      <div class="catalog-match-spool">
        <strong>${esc(spool.name)}</strong>
        <small>${esc([`#${spool.id}`, spool.product_id].filter(Boolean).join(' · '))}</small>
        <div class="catalog-match-links">
          <a href="#edit-spool/${esc(spool.label_token)}">${th('catalog.open_spool')}</a>
          ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${th('catalog.buy')}</a>` : ''}
        </div>
      </div>
      <div class="catalog-match-choice" data-variant-picker data-candidates="${esc(spool.candidates.join(' '))}">
        <label for="catalog-variant-${spool.id}">${th('catalog.variant')}</label>
        <input type="hidden" name="${spool.id}" value="">
        <input id="catalog-variant-${spool.id}" type="search" data-variant-search
          placeholder="${th('catalog.variant_search')}" autocomplete="off" ${suggestions ? `aria-describedby="${description}"` : ''}>
        <div class="catalog-variant-results" hidden></div>
        ${spool.linkConflict ? `<small>${th('catalog.match_link_conflict')}</small>` : ''}
        ${suggestions ? `<small id="${description}">${th('catalog.suggestions')}${esc(suggestions)}</small>` : ''}
      </div>
    </div>`;
  }).join('');
}

async function loadCatalog(identity = '') {
  try {
    catalog = await request('/api/catalog');
    if (identity) {
      selectedMaterial = '';
      $('#catalog-subtype').value = '';
      $('#catalog-search').value = identity;
    }
    $('#catalog-status').textContent = catalog.fetched_at
      ? t('catalog.updated', {date:new Date(catalog.fetched_at).toLocaleString(getLocale())})
      : t('catalog.never');
    renderMaterialFilters();
    renderSubtypeFilter();
    renderCards();
    renderMatches();
  } catch (error) {
    $('#catalog-error').textContent = error.message;
  }
}

async function write(action, payload, button, errorTarget, onSaved) {
  button.disabled = true;
  errorTarget.textContent = '';
  try {
    await request(`/api/catalog/${action}`, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
    });
    onSaved?.();
    await loadCatalog();
    await load();
  } catch (error) {
    errorTarget.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function initCatalog() {
  const error = $('#catalog-error');
  const dialog = $('#catalog-link-dialog');
  $('#catalog-material-options').onchange = event => {
    selectedMaterial = event.target.value;
    renderSubtypeFilter();
    renderCards();
  };
  $('#catalog-subtype').onchange = renderCards;
  $('#catalog-sort').onchange = () => { if (catalog) renderCards(); };
  $('#catalog-search').oninput = () => { if (catalog) renderCards(); };
  $('#catalog-refresh').onclick = event => write('refresh', {}, event.currentTarget, error);
  $('#catalog-manual-search').oninput = filterManualMatches;
  const manualList = $('#catalog-match-list');
  manualList.onfocusin = event => {
    const picker = event.target.closest('[data-variant-picker]');
    if (picker && event.target.matches('[data-variant-search]')) renderVariantOptions(picker);
  };
  manualList.onfocusout = event => {
    const picker = event.target.closest('[data-variant-picker]');
    if (picker && !picker.contains(event.relatedTarget)) picker.querySelector('.catalog-variant-results').hidden = true;
  };
  manualList.oninput = event => {
    if (!event.target.matches('[data-variant-search]')) return;
    const picker = event.target.closest('[data-variant-picker]');
    picker.querySelector('input[type="hidden"]').value = '';
    renderVariantOptions(picker);
  };
  manualList.onpointerdown = event => {
    if (event.target.closest('[data-variant-option]')) event.preventDefault();
  };
  manualList.onclick = event => {
    const option = event.target.closest('[data-variant-option]');
    if (!option) return;
    const picker = option.closest('[data-variant-picker]');
    picker.querySelector('input[type="hidden"]').value = option.dataset.variantOption;
    const input = picker.querySelector('[data-variant-search]');
    input.value = option.dataset.variantName;
    input.focus();
    picker.querySelector('.catalog-variant-results').hidden = true;
  };
  manualList.onkeydown = event => {
    const picker = event.target.closest('[data-variant-picker]');
    if (!picker) return;
    const results = picker.querySelector('.catalog-variant-results');
    if (event.key === 'Escape' && !results.hidden) {
      event.preventDefault();
      picker.querySelector('[data-variant-search]').focus();
      results.hidden = true;
    } else if (['Enter', 'ArrowDown'].includes(event.key) &&
               event.target.matches('[data-variant-search]') && !results.hidden) {
      event.preventDefault();
      results.querySelector('button')?.focus();
    }
  };
  $('#catalog-ready-form').onsubmit = event => {
    event.preventDefault();
    const selected = new FormData(event.currentTarget).getAll('product');
    const links = selected.flatMap(id => (readyMatches.get(id) || []).map(spool =>
      ({spool_id:spool.id, catalog_id:spool.candidates[0]})));
    const readyError = $('#catalog-ready-error');
    if (!links.length) {
      readyError.textContent = t('catalog.choose_first');
      return;
    }
    void write('attach', links, event.submitter, readyError);
  };
  $('#catalog-match-form').onsubmit = event => {
    event.preventDefault();
    const links = [...new FormData(event.currentTarget)].filter(([, variant]) => variant.trim())
      .map(([id, variant]) => ({spool_id:Number(id), catalog_id:variant.trim()}));
    const matchError = $('#catalog-match-error');
    const incomplete = [...manualList.querySelectorAll('[data-variant-search]')].some(input =>
      input.value.trim() && !input.closest('[data-variant-picker]').querySelector('input[type="hidden"]').value);
    if (incomplete) {
      matchError.textContent = t('catalog.variant_choose');
      return;
    }
    if (!links.length) {
      matchError.textContent = t('catalog.choose_first');
      return;
    }
    void write('attach', links, event.submitter, matchError);
  };
  const listDialog = $('#catalog-list-dialog');
  const listSelect = $('#catalog-list-select');
  const listSave = $('#catalog-list-add');
  const listError = $('#catalog-list-error');
  let listVariant;
  $('#catalog-list-cancel').onclick = () => listDialog.close();
  $('#catalog-list-admin-link').onclick = () => listDialog.close();
  $('#catalog-list-picker').onsubmit = async event => {
    event.preventDefault();
    if (listSave.disabled || !listSelect.value) return;
    listSave.disabled = true;
    listError.textContent = '';
    try {
      await request(`/api/catalog-lists/${listSelect.value}/items`, {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({catalog_id:listVariant}),
      });
      listDialog.close();
      notify(t('lists.saved'));
    } catch (failure) {
      listError.textContent = failure.message;
    } finally {
      listSave.disabled = false;
    }
  };
  $('#catalog-cards').onclick = async event => {
    const button = event.target.closest('button');
    if (!button) return;
    const variant = catalog.variants.find(row => row.id === (button.dataset.create || button.dataset.link || button.dataset.addToList));
    if (!variant) return;
    if (button.dataset.addToList) {
      button.disabled = true;
      error.textContent = '';
      try {
        const lists = await request('/api/catalog-lists');
        if (listDialog.open) return;
        listVariant = variant.id;
        $('#catalog-list-product').textContent = title(variant);
        listSelect.innerHTML = lists.map(list =>
          `<option value="${list.id}">${esc(list.name)}</option>`).join('');
        $('#catalog-list-empty').hidden = lists.length > 0;
        listSelect.disabled = listSave.disabled = !lists.length;
        listError.textContent = '';
        listDialog.showModal();
      } catch (failure) {
        error.textContent = failure.message;
      } finally {
        button.disabled = false;
      }
    } else if (button.dataset.create) {
      createCatalogSpool(variant);
    } else {
      linkId = variant.id;
      $('#catalog-link-variant').textContent = cardName(variant);
      $('#catalog-link-product').textContent = variant.product || variant.material || '';
      $('#catalog-link-identifiers').textContent = [
        variant.sku ? `SKU ${variant.sku}` : '', `RFID ${variant.aliases.join(', ')}`,
      ].filter(Boolean).join(' · ');
      $('#catalog-link-swatch').style.background = swatchBackground(variant.color_hexes);
      $('#catalog-link-url').value = variant.product_url;
      $('#catalog-link-url').required = variant.link_conflict;
      $('#catalog-link-error').textContent = variant.link_conflict ? t('catalog.link_conflict') : '';
      dialog.showModal();
    }
  };
  $('#catalog-link-close').onclick = () => dialog.close();
  $('#catalog-link-form').onsubmit = event => {
    event.preventDefault();
    void write('link', {id:linkId, product_url:$('#catalog-link-url').value}, event.submitter,
      $('#catalog-link-error'), () => dialog.close());
  };
}

export { initCatalog, loadCatalog };
