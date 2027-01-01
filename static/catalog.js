import { load } from './actions.js';
import { $, esc, productLink, request } from './core.js';
import { getLocale, t, th } from './i18n.js';
import { createCatalogSpool } from './inventory.js';

let catalog;
let selectedMaterial = "";
let linkId;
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
  const product = variant.product || '';
  if (product === variant.material) return '';
  const prefix = `${variant.material} `;
  return product.startsWith(prefix) ? product.slice(prefix.length) : product;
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

function renderCards() {
  const query = $('#catalog-search').value.trim().toLocaleLowerCase(getLocale());
  const selectedSubtype = $('#catalog-subtype').value;
  const matches = catalog.variants.filter(variant =>
    (!selectedMaterial || variant.material === selectedMaterial) &&
    (!selectedSubtype || subtype(variant) === selectedSubtype) &&
    [title(variant), variant.material, ...variant.aliases, variant.sku].join(' ').toLocaleLowerCase(getLocale()).includes(query));
  const compareNames = new Intl.Collator(getLocale(), {sensitivity:'base', numeric:false}).compare;
  const direction = $('#catalog-sort').value === 'name-desc' ? -1 : 1;
  matches.sort((a, b) => direction * compareNames(cardName(a), cardName(b)));
  $('#catalog-cards').innerHTML = matches.map(variant => {
    const url = productLink(variant.product_url);
    const colors = variant.color_hexes.filter(color => /^[0-9a-f]{8}$/i.test(color));
    const swatch = colors.length > 1
      ? `linear-gradient(135deg, ${colors.map((color, index) =>
        `#${color} ${100 * index / colors.length}% ${100 * (index + 1) / colors.length}%`).join(', ')})`
      : colors.length ? `#${colors[0]}` : 'transparent';
    const stock = variant.spools.filter(spool => !spool.archived);
    return `<article class="card">
      <div class="catalog-card-swatch" aria-hidden="true"><div style="background:${swatch}"></div></div>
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
        <button type="button" data-link="${esc(variant.id)}">${th('catalog.edit_link')}</button>
        ${url ? `<a class="repurchase" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${th('catalog.buy')}</a>` : ''}
      </div>
    </div></article>`;
  }).join('') || `<p>${th(catalog.fetched_at ? 'catalog.empty_search' : 'catalog.empty')}</p>`;
}

function renderMatches() {
  const active = catalog.variants.filter(variant => variant.active);
  $('#catalog-matches').hidden = !active.length || !catalog.unmatched.length;
  $('#catalog-match-count').textContent = catalog.unmatched.length;
  const byId = new Map(active.flatMap(variant => variant.active_aliases.map(id => [id, variant])));
  const options = [...byId].map(([id, variant]) =>
    `<option value="${esc(id)}">${esc([title(variant), variant.sku].filter(Boolean).join(' · '))}</option>`).join('');
  $('#catalog-match-list').innerHTML = `<datalist id="catalog-variants">${options}</datalist>` + catalog.unmatched.map(spool => {
    const suggestions = spool.candidates.map(id => `${id} · ${title(byId.get(id))}`).join(', ');
    const url = productLink(spool.product_url);
    const description = `catalog-suggestions-${spool.id}`;
    return `<div class="catalog-match">
      <div class="catalog-match-spool">
        <strong>${esc(spool.name)}</strong>
        <small>${esc([`#${spool.id}`, spool.product_id].filter(Boolean).join(' · '))}</small>
        <div class="catalog-match-links">
          <a href="#edit-spool/${esc(spool.label_token)}">${th('catalog.open_spool')}</a>
          ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${th('catalog.buy')}</a>` : ''}
        </div>
      </div>
      <label class="catalog-match-choice">
        <span>${th('catalog.variant')}</span>
        <input name="${spool.id}" list="catalog-variants" value="${spool.candidates.length === 1 ? esc(spool.candidates[0]) : ''}"
          placeholder="${th('catalog.unlinked')}" autocomplete="off" ${suggestions ? `aria-describedby="${description}"` : ''}>
        ${suggestions ? `<small id="${description}">${th('catalog.suggestions')}${esc(suggestions)}</small>` : ''}
      </label>
    </div>`;
  }).join('');
}

async function loadCatalog() {
  try {
    catalog = await request('/api/catalog');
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
  $('#catalog-match-form').onsubmit = event => {
    event.preventDefault();
    const links = [...new FormData(event.currentTarget)].filter(([, variant]) => variant.trim())
      .map(([id, variant]) => ({spool_id:Number(id), catalog_id:variant.trim()}));
    const matchError = $('#catalog-match-error');
    if (!links.length) {
      matchError.textContent = t('catalog.choose_first');
      return;
    }
    void write('attach', links, event.submitter, matchError);
  };
  $('#catalog-cards').onclick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    const variant = catalog.variants.find(row => row.id === (button.dataset.create || button.dataset.link));
    if (!variant) return;
    if (button.dataset.create) {
      createCatalogSpool(variant);
    } else {
      linkId = variant.id;
      $('#catalog-link-variant').textContent = title(variant);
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
