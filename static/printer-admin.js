import { $, esc, request } from './core.js';
import { t, th } from './i18n.js';
import { printerGraphic } from './printer-graphics.js';

let models = [];
let records = [];
let editing = null;
let selected = null;
let busy = false;
let generation = 0;
function resetEditor() {
  editing = null;
  selected = null;
  $('#printer-profile-form').reset();
  $('#printer-profile-form').hidden = true;
  $('#printer-model-picker').querySelectorAll('input').forEach(input => { input.checked = false; });
}
function showEditor(record, model) {
  editing = record || null;
  selected = model;
  const form = $('#printer-profile-form');
  form.reset();
  form.hidden = false;
  $('#printer-profile-name').value = record?.name || (model.name === 'Bambu Lab' ? model.name : `Bambu Lab ${model.name}`);
  $('#printer-profile-host').value = record?.host || '';
  $('#printer-profile-serial').value = record?.serial || '';
  $('#printer-profile-port').value = record?.port || 8883;
  $('#printer-profile-enabled').checked = record?.enabled || false;
  $('#printer-profile-code').placeholder = t(record?.has_access_code ? 'printer_admin.keep_code' : 'printer_admin.enter_code');
  $('#printer-profile-certificate-state').textContent = t(record?.has_certificate ? 'printer_admin.certificate_saved' : 'printer_admin.certificate_needed');
  $('#printer-profile-heading').textContent = t(record ? 'printer_admin.edit' : 'printer_admin.create');
  $('#printer-profile-preview').innerHTML = printerGraphic(model.family);
  $('#printer-model-picker').querySelectorAll('input').forEach(input => { input.checked = input.value === model.id; });
}
function renderList(status) {
  const live = status?.printers?.[0];
  $('#printer-profile-list').innerHTML = records.map(record => {
    const model = models.find(m => m.id === record.model);
    const connection = record.enabled && live?.profile_id === record.id ? live.connection?.status : null;
    const known = ['connected','connecting','reconnecting','configuration_error','certificate_error','authentication_error','dependency_error','subscription_error','protocol_error','subscribing'];
    const statusKey = known.includes(connection) ? connection : 'disconnected';
    return `<article class="printer-profile-card"><div class="printer-profile-illustration">${printerGraphic(model?.family)}</div><div class="printer-profile-copy"><span class="printer-eyebrow">${esc(model?.name === 'Bambu Lab' ? model.name : 'Bambu Lab ' + (model?.name || record.model))}</span><h4>${esc(record.name)}</h4><p>${esc(record.host || t('printer_admin.not_configured'))}</p><span class="printer-status${record.enabled ? ' is-live' : ''}">${th(record.enabled ? 'printer_admin.active' : 'printer_admin.inactive')}</span>${record.enabled ? `<p>${th(['printer','connection',statusKey].join('.'))}</p>` : ''}</div><div class="printer-profile-actions"><button type="button" data-printer-edit="${record.id}">${th('printer_admin.edit')}</button><button type="button" data-printer-toggle="${record.id}">${th(record.enabled ? 'printer_admin.deactivate' : 'printer_admin.activate')}</button><button type="button" class="danger" data-printer-delete="${record.id}">${th('printer_admin.delete')}</button></div></article>`;
  }).join('') || `<p>${th('printer_admin.empty')}</p>`;
}
async function loadPrinterAdmin() {
  const token = ++generation;
  try {
    const [data, status] = await Promise.all([request('/api/printers'), request('/api/printers/status').catch(() => null)]);
    if (token !== generation) return;
    models = data.models;
    records = data.profiles;
    $('#printer-model-picker').innerHTML = models.filter(model => model.id !== 'bambu').map(model => `<label class="printer-model-option"><input type="radio" name="printer-model" value="${esc(model.id)}"${selected?.id === model.id ? ' checked' : ''}><span class="printer-model-art">${printerGraphic(model.family)}</span><span>Bambu Lab</span><strong>${esc(model.name)}</strong></label>`).join('');
    renderList(status);
  } catch (error) { if (token === generation) $('#printer-admin-error').textContent = error.message; }
}
async function mutateProfile(url, method, payload) {
  if (busy) return false;
  busy = true;
  $('#printer-admin-controls').disabled = true;
  $('#printer-admin-error').textContent = '';
  $('#printer-admin-status').textContent = '';
  try {
    const data = typeof payload === 'function' ? await payload() : payload;
    await request(url, {method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)});
    resetEditor();
    await loadPrinterAdmin();
    $('#printer-admin-status').textContent = t('printer_admin.saved');
    return true;
  } catch (error) {
    $('#printer-admin-error').textContent = error.message;
    return false;
  } finally {
    busy = false;
    $('#printer-admin-controls').disabled = false;
  }
}
async function readCertificate(file) {
  try { return file ? await file.text() : ''; }
  catch { throw new Error(t('printer_admin.certificate_read_error')); }
}
function initPrinterAdmin() {
  $('#printer-profile-cancel').onclick = resetEditor;
  $('#printer-admin-refresh').onclick = loadPrinterAdmin;
  $('#printer-model-picker').onchange = event => {
    const model = models.find(item => item.id === event.target.value);
    if (!model || busy) return;
    if (!selected) showEditor(null, model);
    else {
      if ($('#printer-profile-name').value === `Bambu Lab ${selected.name}`) $('#printer-profile-name').value = model.name === 'Bambu Lab' ? model.name : `Bambu Lab ${model.name}`;
      selected = model;
      $('#printer-profile-preview').innerHTML = printerGraphic(model.family);
    }
  };
  $('#printer-profile-list').onclick = async event => {
    const button = event.target.closest('button');
    if (!button || busy) return;
    const record = records.find(item => item.id === (button.dataset.printerEdit || button.dataset.printerToggle || button.dataset.printerDelete));
    if (!record) return;
    if (button.dataset.printerEdit) {
      showEditor(record, models.find(model => model.id === record.model));
      $('#printer-profile-form').scrollIntoView?.({block:'nearest'});
      $('#printer-profile-name').focus();
    } else if (button.dataset.printerDelete) {
      if (confirm(t('printer_admin.delete_confirm', {name:record.name}))) await mutateProfile('/api/printers/' + record.id, 'DELETE', {revision:record.revision});
    } else {
      await mutateProfile('/api/printers/' + record.id, 'PUT', {...record, enabled:!record.enabled});
    }
  };
  $('#printer-profile-form').onsubmit = async event => {
    event.preventDefault();
    if (busy || !selected) return;
    const file = $('#printer-profile-certificate').files[0];
    if (file && file.size > 32768) { $('#printer-admin-error').textContent = t('printer_admin.certificate_size'); return; }
    await mutateProfile('/api/printers' + (editing ? '/' + editing.id : ''), editing ? 'PUT' : 'POST', async () => ({
      revision:editing?.revision, model:selected.id, name:$('#printer-profile-name').value,
      host:$('#printer-profile-host').value, serial:$('#printer-profile-serial').value,
      access_code:$('#printer-profile-code').value,
      port:Number($('#printer-profile-port').value), enabled:$('#printer-profile-enabled').checked,
      ca_pem:await readCertificate(file),
    }));
  };
}
export { initPrinterAdmin, loadPrinterAdmin };
