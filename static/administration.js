import { initPrinterAdmin } from './printer-admin.js';
import { t, th, tn, getLocale } from './i18n.js';
import { $, esc, request, swatchBackground } from './core.js';

let materialsChanged=async()=>{};
function setupMaterialCatalog(prefix, endpoint, createLabel) {
  const subtype = prefix === "material-subtype";
  const element = field => $(`#${prefix}-${field}`);
  let materialTypeRecords=[];
  let materialTypeEditing=null;
  let materialTypeVersion=0;
  function resetMaterialTypeForm() {
    materialTypeEditing=null;
    element('name').value='';
    element('save').textContent=t(createLabel);
    element('cancel').hidden=true;
  }
  async function loadMaterialTypeAdmin() {
    const version=++materialTypeVersion;
    const records=await request(endpoint+'?details=1');
    if(version!==materialTypeVersion)return;
    materialTypeRecords=records;
    element('list').innerHTML=records.map((item,index)=>`<article class="knowledge-category-item"><div class="knowledge-category-tile" title="${th('admin.material_usage',{spools:item.spool_count,projects:item.project_count})}"><span>${esc(item.name)}</span><small${item.spool_count > 0 ? ' class="has-count"' : ''}>${tn('admin.one_spool','admin.many_spools',item.spool_count,true)}</small></div><div class="knowledge-category-actions"><button type="button" data-material-edit="${index}" ${item.in_use && !subtype ? `disabled title="${th(subtype ? 'api.subtype_in_use' : 'admin.material_in_use')}"` : ''}>${th('ui.omdoeb_f917d1')}</button><button type="button" class="danger" data-material-delete="${index}" ${item.in_use ? `disabled title="${th(subtype ? 'api.subtype_in_use' : 'admin.material_in_use')}"` : ''}>${th('ui.slet_b9f4c0')}</button></div></article>`).join('') || `<p>${th(subtype ? 'admin.subtype_empty' : 'admin.material_empty')}</p>`;
  }
  element('cancel').onclick=resetMaterialTypeForm;
  element('form').onsubmit=async event=>{
    event.preventDefault();
    const button=element('save');
    if(button.disabled)return;
    button.disabled=true;element('error').textContent='';
    const name=element('name').value;
    try {
      await request(endpoint,{method:materialTypeEditing===null?'POST':'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(materialTypeEditing===null?{name}:{name:materialTypeEditing,new_name:name})});
      resetMaterialTypeForm();
      await loadMaterialTypeAdmin();
      await materialsChanged();
    } catch(error) { element('error').textContent=error.message; }
    finally { button.disabled=false; }
  };
  element('list').onclick=async event=>{
    const edit=event.target.closest('[data-material-edit]');
    const remove=event.target.closest('[data-material-delete]');
    const button=edit || remove;
    if(!button || button.disabled)return;
    const item=materialTypeRecords[Number(edit ? edit.dataset.materialEdit : remove.dataset.materialDelete)];
    if(!item || (item.in_use && (!edit || !subtype)))return;
    if(edit) {
      materialTypeEditing=item.name;
      element('name').value=item.name;
      element('save').textContent=t('ui.gem_navn_897c73');
      element('cancel').hidden=false;
      element('name').focus();
      return;
    }
    if(!confirm(t(subtype ? 'admin.subtype_delete_confirm' : 'admin.material_delete_confirm',{name:item.name})))return;
    button.disabled=true;element('error').textContent='';
    try {
      await request(endpoint,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:item.name})});
      if(materialTypeEditing===item.name)resetMaterialTypeForm();
      await loadMaterialTypeAdmin();
      await materialsChanged();
    } catch(error) { element('error').textContent=error.message;button.disabled=false; }
  };
  return loadMaterialTypeAdmin;
}
let loadTypes, loadSubtypes;
async function loadMaterialTypeAdmin() {
  await Promise.all([loadTypes(), loadSubtypes().catch(error=>{ $("#material-subtype-error").textContent=error.message; })]);
}
let databaseBackend=null;
async function loadVersionInfo() {
  try {
    const data=await request('/api/version');
    databaseBackend=data.database;
    const database={sqlite:'SQLite',mysql:'MySQL'}[data.database] || t('ui.database_fa7fe6');
    $('#app-version').textContent=`v${data.version}`;
    $('#admin-app-version').textContent=data.version;
    $('#admin-database').textContent=database;
    $('#admin-info-error').textContent='';
  } catch {
    $('#app-version').textContent=t('ui.version_utilgaengelig_38bcad');
    $('#admin-app-version').textContent=t('ui.version_utilgaengelig_38bcad');
    $('#admin-database').textContent=t('ui.database_utilgaengelig_12cf8e');
    $('#admin-info-error').textContent=t('admin.info_error');
  }
}
let databaseStatusRequest=null;
async function loadDatabaseStatus() {
  if(databaseStatusRequest)return databaseStatusRequest;
  const state=$('#admin-db-state');
  state.setAttribute?.('data-state','checking');
  $('#admin-db-state-text').textContent=t('admin.db_checking');
  $('#admin-db-latency').textContent='—';
  databaseStatusRequest=(async()=>{
    try {
      const data=await request('/api/system-status');
      if(data.database_online!==true || !Number.isFinite(data.response_ms) || data.response_ms<0)throw new Error('Invalid database status');
      databaseBackend=data.database || databaseBackend;
      state.setAttribute?.('data-state','online');
      $('#admin-db-state-text').textContent=t(databaseBackend==='sqlite' ? 'admin.db_sqlite_readable' : 'admin.db_online');
      $('#admin-db-latency').textContent=t('admin.db_latency',{ms:new Intl.NumberFormat(getLocale(),{maximumFractionDigits:2}).format(data.response_ms)});
    } catch {
      state.setAttribute?.('data-state','offline');
      $('#admin-db-state-text').textContent=t(databaseBackend==='sqlite' ? 'admin.db_sqlite_unreadable' : 'admin.db_offline');
    } finally {
      const time=new Intl.DateTimeFormat(getLocale(),{hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date());
      $('#admin-db-checked').textContent=t('admin.db_checked',{time});
    }
  })();
  try { await databaseStatusRequest; } finally { databaseStatusRequest=null; }
}
async function loadApplicationInfo() {
  const button=$('#admin-info-refresh');
  button.disabled=true;
  try { await Promise.all([loadVersionInfo(),loadDatabaseStatus()]); }
  finally { button.disabled=false; }
}
async function loadCatalogLists() {
  const panel = $('#catalog-lists');
  try {
    const lists = await request('/api/catalog-lists');
    panel.innerHTML = lists.map(list => `<details class="catalog-list-card">
      <summary>
        <span class="catalog-list-title">${esc(list.name)}</span>
        <span class="quantity-badge">${list.items.length}</span>
      </summary>
      ${list.items.length ? `<ul role="list">
        ${list.items.map(item => `<li>
          <a class="catalog-list-item" href="#catalog/${esc(item.id)}">
            <span class="catalog-card-swatch" aria-hidden="true"><span style="background:${swatchBackground(item.color_hexes)}"></span></span>
            <span>
              <strong>${esc(item.color_name || item.product || item.id)}</strong>
              ${item.color_name && item.product ? `<small>${esc(item.product)}</small>` : ''}
            </span>
          </a>
          <button type="button" data-remove-item="${esc(item.catalog_id)}" data-list-id="${list.id}">${th('ui.fjern_b52dde')}</button>
        </li>`).join('')}
      </ul>` : `<p>${th('lists.empty_items')}</p>`}
      <div class="catalog-list-footer">
        <div class="catalog-list-actions">
          <a href="/api/catalog-lists/${list.id}/export.csv" download>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>
            ${th('lists.csv')}
          </a>
          <button type="button" class="danger" data-delete-list="${list.id}">${th('lists.delete')}</button>
        </div>
      </div>
    </details>`).join('') || `<p>${th('lists.empty')}</p>`;
  } catch (error) {
    $('#catalog-lists-error').textContent = error.message;
  }
}
function initCatalogLists() {
  const error = $('#catalog-lists-error');
  async function save(button, path, options, form) {
    button.disabled = true;
    error.textContent = '';
    try {
      await request('/api/catalog-lists' + path, options);
      form?.reset();
      await loadCatalogLists();
      if (button.dataset.listId) {
        $('#catalog-lists').querySelector(`[data-delete-list="${button.dataset.listId}"]`)?.closest('details').setAttribute('open', '');
      }
    } catch (failure) {
      error.textContent = failure.message;
    } finally {
      button.disabled = false;
    }
  }
  $('#catalog-lists-form').onsubmit = event => {
    event.preventDefault();
    void save(event.submitter, '', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({name:$('#catalog-list-name').value}),
    }, event.currentTarget);
  };
  $('#catalog-lists').onclick = event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (button.dataset.removeItem) {
      void save(button, `/${button.dataset.listId}/items/${encodeURIComponent(button.dataset.removeItem)}`, {method:'DELETE'});
    } else if (button.dataset.deleteList && confirm(t('lists.delete_confirm'))) {
      void save(button, `/${button.dataset.deleteList}`, {method:'DELETE'});
    }
  };
}
function initAdministration({onMaterialsChanged}) {
  materialsChanged=onMaterialsChanged;
  initPrinterAdmin();
  initCatalogLists();
  $('#admin-info-refresh').onclick=loadApplicationInfo;
  loadTypes=setupMaterialCatalog('material-type','/api/material-types','admin.material_create');
  loadSubtypes=setupMaterialCatalog('material-subtype','/api/material-subtypes','admin.subtype_create');
}
export { initAdministration, loadCatalogLists, loadMaterialTypeAdmin, loadApplicationInfo, loadVersionInfo, loadDatabaseStatus, openAdministrationSection };

function openAdministrationSection(hash) {
  const targets={printers:'admin-printers',language:'admin-language','build-plates':'build-plates-view',materials:'admin-materials',categories:'admin-categories',lists:'admin-lists',info:'admin-info'};
  const key=hash.replace(/^#admin\//,'');
  if(!Object.hasOwn(targets,key))return;
  const target=targets[key];
  const panel=$('#'+target);
  panel.scrollIntoView?.({block:'start'});
}
