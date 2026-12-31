import { t, th, getLocale } from './i18n.js';
import { edit, load, loadUsage } from './actions.js';
import { $, esc, formatPrintTime, notify, number, request } from './core.js';
import { inventoryState, usageState } from './inventory-data.js';
import { PrintEditor } from './prints.js';
import { printStatusBadge } from './print-status.js';
import { spoolOptionContent } from './spool-option.js';
import { closeSpoolPickerPanel, handleSpoolPickerKeydown, openSpoolPickerPanel, spoolChoiceButton } from './spool-picker.js';
import { dailyUsageTimeline, filterUsageGroups, groupUsage, normalizeUsageText, recentMonthlyUsage, sortUsageGroups, stockInputMax, usageDate, usageWasteReason, wasteReasons } from './usage-model.js';
// Single-spool consumption and grouped usage history.
let consumptionSpoolId = null;
function preferredSpool(records, lastId) {
  const available = records.filter(s => !s.archived && s.remaining > 0);
  return available.find(s => s.id === lastId) || available.find(s => s.active_slot) || available[0];
}
function rememberedSpool() { try { return Number(localStorage.getItem('last-consumption-spool')); } catch { return null; } }
async function openConsumption(id) {
  if ($('#consumption-save').disabled) return;
  const chosen = id ? inventoryState.spools.find(s => s.id === id) : preferredSpool(inventoryState.spools, rememberedSpool());
  if (!chosen) { notify(t("ui.tilfoej_en_spole_med_filament_foer_du_registrere_f747e4")); return; }
  if (chosen.archived) { edit(chosen.id); notify(t("ui.spolen_er_arkiveret_gendan_den_foer_ny_brug_3c3540")); return; }
  consumptionSpoolId = chosen.id;
  $('#consumption-form').reset();
  $('#consumption-error').textContent = '';
  closeSpoolPickerPanel($('#consumption-spool-picker'), $('#consumption-choose-spool'), false);
  if (!$('#consumption-dialog').open) $('#consumption-dialog').showModal();
  await refreshConsumptionSpool();
}
function consumptionSpoolDetails(spool) {
  return [`#${spool.id}`, spool.material, spool.color, spool.active_slot].filter(Boolean).join(' · ');
}
function renderConsumptionSpoolChoices() {
  const locale = getLocale();
  const terms = $('#consumption-spool-search').value.trim().toLocaleLowerCase(locale).split(/\s+/);
  const spools = inventoryState.spools.filter(spool => {
    const searchable = `${spool.name} ${consumptionSpoolDetails(spool)} ${spool.location || ''}`.toLocaleLowerCase(locale);
    return !spool.archived && terms.every(term => searchable.includes(term));
  }).sort((a,b) => Number(Boolean(b.active_slot)) - Number(Boolean(a.active_slot)) || b.id-a.id);
  $('#consumption-spool-options').innerHTML = spools.map(spool => spoolChoiceButton(
    spool.id, spoolOptionContent(spool, consumptionSpoolDetails(spool)),
    {stock:`${number(spool.remaining)} ${t('ui.g_tilbage_3dfac7')}`, pressed:spool.id === consumptionSpoolId},
  )).join('') || `<p role="status">${th('ui.ingen_spoler_matcher_8d4dc9')}</p>`;
}
async function refreshConsumptionSpool() {
  const id = consumptionSpoolId;
  const spool = inventoryState.spools.find(s => s.id === id);
  if (!spool) return;
  $('#consumption-description').innerHTML = spoolOptionContent(
    spool, consumptionSpoolDetails(spool), `${number(spool.remaining)} ${t('ui.g_tilbage_3dfac7')}`,
  );
  $('#consumption-grams').max = stockInputMax(spool.remaining);
  $('#consumption-error').textContent = '';
  $('#consumption-history').textContent = t("ui.henter_historik_715369");
  $('#usage-six-months-chart').textContent = t("ui.henter_forbrug_db4b60"); $('#usage-six-months-total').textContent = '';
  $('#consumption-grams').focus();
  try {
    const entries = await request(`/api/filaments/${id}/consumption`);
    if (consumptionSpoolId !== id) return;
    renderRecentUsage(entries);
    $('#consumption-history').innerHTML = entries.length ? entries.map(entry => `<div class="usage-entry"><strong>${number(entry.grams)} g</strong><time>${esc(new Date(entry.created_at.replace(' ', 'T') + 'Z').toLocaleString(getLocale()))}</time><p>${esc(entry.note)}</p></div>`).join('') : `<p>${th("ui.intet_forbrug_registreret_endnu_f33820")}</p>`;
  } catch (error) { if (consumptionSpoolId === id) { $('#consumption-history').textContent = error.message; $('#usage-six-months-chart').textContent = t("ui.forbrugsgrafen_kunne_ikke_hentes_a793f0"); } }
}
function renderRecentUsage(entries) {
  const months = recentMonthlyUsage(entries);
  const max = Math.max(...months.map(month => month.grams),1);
  $('#usage-six-months-total').textContent = t("ui.kg_i_alt_af7254", {p0: number(months.reduce((sum,month) => sum+month.grams,0)/1000,3)});
  $('#usage-six-months-chart').innerHTML = `<ol class="usage-columns">${months.map(month => `<li aria-label="${th("ui.gram_0f3532", {p0: esc(month.label), p1: number(month.grams)})}"><span class="usage-column-value">${number(month.grams)} g</span><span class="usage-column-track" aria-hidden="true"><span style="height:${month.grams/max*100}%"></span></span><span class="usage-column-month">${esc(month.label)}</span></li>`).join('')}</ol>`;
}
function updateUsageFilterOptions() {
  const materials = new Map(), spools = new Map();
  for (const entry of usageState.entries) {
    materials.set(normalizeUsageText(entry.material), entry.material || t("ui.ikke_angivet_898bb9"));
    spools.set(String(entry.filament_id), `#${entry.filament_id} · ${entry.name} · ${entry.material} · ${entry.color || ''}`);
  }
  function options(selector, values, placeholder) {
    const node = $(selector), selected = node.value;
    node.innerHTML = `<option value="">${placeholder}</option>` + [...values].sort((a,b) => a[1].localeCompare(b[1],getLocale(),{numeric:true})).map(([value,label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join('');
    node.value = values.has(selected) ? selected : '';
  }
  options('#usage-material',materials,t("ui.alle_materialer_4b987d"));
  options('#usage-spool',spools,t("ui.alle_spoler_509c8f"));
}
function renderUsageTimeline(days, latestPrintDate) {
  const chart = $('#usage-timeline');
  const formatDate = new Intl.DateTimeFormat(getLocale(), {day:'numeric', month:'short', timeZone:'UTC'});
  const dateLabel = day => formatDate.format(new Date(`${day.date}T00:00:00Z`));
  const baseline = 204;
  const step = 26;
  const width = Math.max(360, 70 + step * days.length);
  const max = Math.max(1, ...days.map(day => Math.max(day.grams, day.average)));
  const tick = Math.ceil(max / 4);
  const x = index => 58 + step * index;
  const y = grams => baseline - grams / (tick * 4) * 184;
  const grid = Array.from({length:5}, (_, index) => {
    const grams = index * tick;
    return `<line class="timeline-grid" x1="42" x2="${width - 10}" y1="${y(grams)}" y2="${y(grams)}"/><text x="36" y="${y(grams) + 4}" text-anchor="end">${number(grams)}</text>`;
  }).join('');
  const bars = days.map((day, index) => {
    const regular = day.grams - day.wasteGrams;
    const label = `${esc(dateLabel(day))} · ${number(day.grams, 2)} g${day.wasteGrams ? ' · ' + th('usage.of_which_waste', {grams:number(day.wasteGrams, 2)}) : ''}`;
    const bar = (className, top, bottom) => top > bottom
      ? `<rect class="${className}" x="${x(index) - 9}" y="${y(top)}" width="18" height="${y(bottom) - y(top)}"><title>${label}</title></rect>`
      : '';
    return bar('timeline-bar', regular, 0) + bar('timeline-waste', day.grams, regular);
  }).join('');
  const dates = days.map((day, index) => {
    if (index % 5 !== 0 && !(index === days.length - 1 && index % 5 >= 3)) return '';
    return `<text x="${x(index)}" y="225" text-anchor="middle">${esc(dateLabel(day))}</text>`;
  }).join('');
  const positions = days.map((day, index) => `${x(index)},${y(day.average)}`).join(' ');
  const points = days.map((day, index) => day.prints.map(({entry, grams, items}, pointIndex) => {
    const materials = [...new Set(items.map(item => item.material).filter(Boolean))].join(', ');
    const label = [entry.project_name, dateLabel(day), entry.print_status === 'failed' ? t('usage.waste_amount', {grams:number(grams, 2)}) : `${number(grams, 2)} g`, materials].filter(Boolean).join(' · ');
    const offset = day.prints.length === 1 ? 0 : (pointIndex / (day.prints.length - 1) - 0.5) * 18;
    const cx = x(index) + offset;
    const cy = y(grams);
    return `<g class="timeline-print" role="button" tabindex="0" data-open-timeline-print="${Number(entry.print_id)}" aria-label="${esc(label)}"><title>${esc(label)}</title><circle class="timeline-hit" cx="${cx}" cy="${cy}" r="11"/><circle class="timeline-marker" cx="${cx}" cy="${cy}" r="6"/></g>`;
  }).join('')).join('');
  const range = days.length ? `${esc(dateLabel(days[0]))} – ${esc(dateLabel(days.at(-1)))} · g` : '';
  const plot = days.length
    ? `<svg style="min-width:${width}px" viewBox="0 0 ${width} 236" preserveAspectRatio="xMinYMid meet" aria-label="${th('usage.timeline_title')}">${grid}${bars}${dates}<polyline class="timeline-average" points="${positions}"/>${points}</svg>`
    : `<p class="timeline-empty">${th('ui.intet_registreret_forbrug_i_perioden_3f681d')}</p>`;
  const noPoints = days.length && !points;
  const notice = noPoints ? `<div class="timeline-notice"><span>${th('usage.timeline_no_prints')}</span>${latestPrintDate ? ` <button type="button" data-timeline-latest-print="${esc(latestPrintDate)}">${th('usage.timeline_latest_print')}</button>` : ''}</div>` : '';
  chart.innerHTML = `<p class="timeline-range">${range}</p>
    <div class="timeline-frame">${notice}<div class="timeline-scroll" tabindex="0" role="region" aria-label="${th('usage.timeline_title')}">${plot}</div></div>
    <ul class="timeline-legend"><li class="timeline-legend-bar">${th('usage.timeline_daily')}</li><li class="timeline-legend-waste">${th('usage.timeline_waste')}</li><li class="timeline-legend-point">${th('usage.timeline_print')}</li><li class="timeline-legend-line">${th('usage.timeline_average')}</li></ul>`;
  const scroller = chart.querySelector?.('.timeline-scroll');
  const latest = scroller?.querySelector('.timeline-marker:last-of-type');
  if (latest) {
    const overflow = latest.getBoundingClientRect().right - scroller.getBoundingClientRect().right;
    if (overflow > 0) scroller.scrollLeft += overflow + 16;
  }
}
function renderPrintSpools(items) {
  return `<ul class="usage-print-spools">${items.map(item => {
    const transparent = item.transparency === 'transparent';
    const description = [item.material, item.color, transparent ? t('ui.transparent_aac7e8') : ''].filter(Boolean).join(' · ');
    return `<li>${spoolOptionContent(item, description, `${number(item.grams, 2)} g`)}</li>`;
  }).join('')}</ul>`;
}

let spoolHistoryRequest = 0;
export async function openSpoolPrintHistory(spool) {
  const requestId = ++spoolHistoryRequest;
  const dialog = $('#spool-print-history');
  const content = $('#spool-print-history-content');
  $('#spool-print-history-spool').textContent = [spool.name, spool.material, `#${spool.id}`].filter(Boolean).join(' · ');
  content.textContent = t('ui.henter_historik_715369');
  if (!dialog.open) dialog.showModal();
  try {
    const rows = await request(`/api/filaments/${spool.id}/consumption`);
    if (requestId !== spoolHistoryRequest || !dialog.open) return;
    const history = sortUsageGroups(groupUsage(rows.filter(row => row.print_id != null && row.waste_id == null)), 'date', 'desc');
    if (!history.length) {
      content.textContent = t('spool_editor.no_prints');
      return;
    }
    const formatDate = new Intl.DateTimeFormat(getLocale(), {dateStyle:'medium', timeZone:'UTC'});
    content.innerHTML = `<ul class="spool-history-list">${history.map(({entry, grams}) => {
      const date = formatDate.format(new Date(`${entry.print_date}T00:00:00Z`));
      return `<li>
        ${entry.has_image ? `<img src="/api/prints/${Number(entry.print_id)}/image" alt="" loading="lazy">` : ''}
        <div><strong>${esc(entry.project_name)}</strong><div class="spool-history-meta">
          <time datetime="${esc(entry.print_date)}">${esc(date)}</time>${printStatusBadge(entry.print_status)}
        </div></div>
        <b class="${entry.print_status === 'failed' ? 'spool-history-waste' : ''}">${entry.print_status === 'failed' ? th('usage.waste_amount', {grams:number(grams)}) : `${number(grams)} g`}</b>
      </li>`;
    }).join('')}</ul>`;
  } catch (error) {
    if (requestId === spoolHistoryRequest && dialog.open) content.textContent = error.message;
  }
}

function openTimelinePrint(printId) {
  const {entry, grams, items} = groupUsage(usageState.entries)
    .find(group => !group.waste && group.entry.print_id === printId) || {};
  if (!entry) return;
  const date = new Intl.DateTimeFormat(getLocale(), {dateStyle:'long', timeZone:'UTC'})
    .format(new Date(`${entry.print_date}T00:00:00Z`));
  $('#usage-print-title').textContent = entry.project_name;
  $('#usage-print-details').innerHTML = `
    <div class="usage-print-meta">
      <time datetime="${esc(entry.print_date)}">${esc(date)}</time>
      ${printStatusBadge(entry.print_status)}
    </div>
    ${entry.has_image ? `<img class="usage-print-image" src="/api/prints/${printId}/image" alt="${th('ui.billede_af_e72c4a',{p2:esc(entry.project_name)})}">` : ''}
    <dl class="usage-print-facts">
      <div class="usage-print-grams"><dt>${th('ui.forbrug_d25113')}</dt><dd>${number(grams)} g</dd></div>
      <div class="usage-print-duration"><dt>${th('usage.print_duration')}</dt><dd>${esc(formatPrintTime(entry.duration_minutes))}</dd></div>
    </dl>
    <section class="usage-print-section">
      <h3>${th('usage.print_spools')}</h3>
      ${renderPrintSpools(items)}
    </section>
    ${entry.project_note?.trim() ? `<section class="usage-print-section usage-print-notes"><h3>${th('ui.note_d8da2c')}</h3><p class="usage-print-note">${esc(entry.project_note)}</p></section>` : ''}`;
  $('#usage-print-dialog').showModal();
}
const usageFilterSelectors = ['#usage-search','#usage-from','#usage-to','#usage-material','#usage-spool'];
function renderUsageHistory() {
  const filters = {query:$('#usage-search').value, from:$('#usage-from').value, to:$('#usage-to').value, material:$('#usage-material').value, spool:$('#usage-spool').value};
  const groups = sortUsageGroups(filterUsageGroups(usageState.entries, filters), $('#usage-sort').value || 'date', $('#usage-direction').value || 'desc');
  const latestPrintDate = groups.reduce((latest, group) => {
    const date = group.project && !group.waste ? usageDate(group.entry) : '';
    return date > latest ? date : latest;
  }, '');
  renderUsageTimeline(dailyUsageTimeline(groups, filters), latestPrintDate);
  const total = groups.reduce((sum,group) => sum+group.grams,0);
  $('#usage-total').textContent = t("ui.kg_registreret_registreringer_031506", {p0: number(total / 1000, 3), p1: groups.length});
  const wasteTotal = groups.reduce((sum, group) => sum + (usageWasteReason(group.entry) ? group.grams : 0), 0);
  $('#usage-filter-total').textContent = filters.from && filters.to && filters.from > filters.to ? t("ui.fra_dato_skal_vaere_foer_eller_lig_med_til_dato_1fdd75") : t("ui.af_registreringer_g_i_resultatet_e67fc2", {p0: groups.length, p1: groupUsage(usageState.entries).length, p2: number(total)});
  if (wasteTotal) $('#usage-filter-total').textContent += ' · ' + t('usage.of_which_waste', {grams:number(wasteTotal, 2)});
  $('#usage-list').innerHTML = groups.length ? groups.map(group => {
    const entry = group.entry;
    if (group.waste) return `<article class="usage-record"><div><strong>${th("ui.spild_60336a", {p0: esc(wasteReasons[entry.waste_reason] || t("ui.andet_spild_26668b"))})}</strong><time>${th("ui.spoler_1b49fc", {p1: esc(entry.waste_date), p2: group.items.length})}</time>${entry.linked_project_name ? `<p>${th("ui.print_380d8b", {p0: esc(entry.linked_project_name)})}</p>` : ''}<p>${esc(entry.waste_note)}</p><details><summary>${th("ui.vis_forbrug_pr_spole_4b0f55")}</summary>${group.items.map(item => `<p>${esc(item.name)} · ${esc(item.material)}: <b>${number(item.grams)} g</b></p>`).join('')}</details></div><div class="usage-record-action"><b>${number(group.grams)} g</b><button data-edit-waste="${entry.waste_id}">${th("ui.rediger_spild_89ed48")}</button><button class="danger" data-delete-waste="${entry.waste_id}">${th("ui.slet_spild_106f4b")}</button></div></article>`;
    if (!group.project) return `<article class="usage-record"><div><strong>${esc(entry.name)} · ${esc(entry.material)}</strong><small>${esc(entry.manufacturer)} · ${esc(entry.color || '')}</small><time>${esc(new Date(entry.created_at.replace(' ', 'T') + 'Z').toLocaleString(getLocale()))}</time><p>${esc(entry.note)}</p></div><div class="usage-record-action"><b>${number(entry.grams)} g</b><button data-delete-usage="${entry.id}" class="danger">${th("ui.slet_forbrug_bebf35")}</button></div></article>`;
    return `<article class="usage-record" data-edit-print="${entry.print_id}" tabindex="0" aria-label="${th("ui.rediger_print_584172", {p1: esc(entry.project_name)})}"><div class="usage-print-content">${entry.has_image ? `<a href="/api/prints/${entry.print_id}/image" target="_blank" rel="noopener"><img class="print-thumbnail" src="/api/prints/${entry.print_id}/image" alt="${th("ui.billede_af_e72c4a", {p2: esc(entry.project_name)})}" loading="lazy"></a>` : ''}<div class="usage-print-text"><strong>${esc(entry.project_name)}</strong>${printStatusBadge(entry.print_status, 'completed')}<time>${th("ui.spoler_printtid_9f27e0", {p6: esc(entry.print_date), p7: group.items.length, p8: esc(formatPrintTime(entry.duration_minutes))})}</time><p>${esc(entry.project_note)}</p><details><summary>${th("ui.vis_forbrug_pr_spole_4b0f55")}</summary>${renderPrintSpools(group.items)}</details></div></div><div class="usage-record-action"><b class="${entry.print_status === 'failed' ? 'usage-waste-amount' : ''}">${entry.print_status === 'failed' ? th('usage.waste_amount', {grams:number(group.grams, 2)}) : `${number(group.grams)} g`}</b><button data-delete-print="${entry.print_id}" class="danger">${th("ui.slet_print_f7524c")}</button></div></article>`;
  }).join('') : `<p>${usageState.entries.length ? th("ui.ingen_registreringer_matcher_filtrene_c0779f") : th("ui.intet_materialeforbrug_registreret_endnu_ba09d7")}</p>`;
}

function initConsumption() {
  $('#usage-list').addEventListener('error', event => {
    if (event.target.matches('.print-thumbnail')) {
      const link = event.target.closest('a');
      if (link) link.hidden = true;
    }
  }, true);
  const picker = $('#consumption-spool-picker');
  const chooseSpool = $('#consumption-choose-spool');
  const search = $('#consumption-spool-search');
  chooseSpool.onclick = () => {
    if (picker.hidden) openSpoolPickerPanel(picker, search, renderConsumptionSpoolChoices, chooseSpool);
    else closeSpoolPickerPanel(picker, chooseSpool);
  };
  search.oninput = renderConsumptionSpoolChoices;
  picker.onkeydown = event =>
    handleSpoolPickerKeydown(event, search, () => closeSpoolPickerPanel(picker, chooseSpool));
  $('#consumption-spool-options').onclick = event => {
    const option = event.target.closest('[data-spool-choice]');
    if (!option || chooseSpool.disabled) return;
    const id = Number(option.dataset.spoolChoice);
    if (!inventoryState.spools.some(spool => spool.id === id && !spool.archived)) return;
    consumptionSpoolId = id;
    closeSpoolPickerPanel(picker, chooseSpool, false);
    return refreshConsumptionSpool();
  };
  $('#quick-consume').onclick = () => openConsumption();
  $('#active-spools').onclick = event => {
    const button = event.target.closest('[data-consume]');
    if (button) return openConsumption(Number(button.dataset.consume));
  };
  $('#consumption-close').onclick = $('#consumption-cancel').onclick = () => { consumptionSpoolId = null; $('#consumption-dialog').close(); };
  $('#consumption-form').onsubmit = async event => {
    event.preventDefault();
    if (consumptionSpoolId === null || $('#consumption-save').disabled) return;
    const id = consumptionSpoolId;
    $('#consumption-save').disabled = true;
    chooseSpool.disabled = true;
    closeSpoolPickerPanel(picker, chooseSpool, false);
    $('#consumption-error').textContent = '';
    try {
      await request(`/api/filaments/${id}/consumption`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({grams: Number($('#consumption-grams').value), note: $('#consumption-note').value})});
      try { localStorage.setItem('last-consumption-spool', String(id)); } catch {}
      $('#consumption-dialog').close();
      consumptionSpoolId = null;
      await Promise.all([load(), loadUsage()]);
      notify(t("ui.forbrug_registreret_restvaegten_er_opdateret_b0cc94"));
    } catch (error) { $('#consumption-error').textContent = error.message; }
    finally { $('#consumption-save').disabled = false; chooseSpool.disabled = false; }
  };
  for (const selector of usageFilterSelectors) $(selector).addEventListener('input', renderUsageHistory);
  $('#usage-reset').onclick = () => { for (const selector of usageFilterSelectors) $(selector).value = ''; $('#usage-sort').value = 'date'; $('#usage-direction').value = 'desc'; renderUsageHistory(); };
  for (const selector of ['#usage-sort','#usage-direction']) $(selector).addEventListener('input',renderUsageHistory);
  $('#usage-list').onkeydown = event => {
    if (!['Enter', ' '].includes(event.key) || !event.target.matches('[data-edit-print]')) return;
    event.preventDefault(); event.target.click();
  };
  $('#usage-print-details').addEventListener('error', event => {
    if (event.target.matches('.usage-print-image')) event.target.hidden = true;
  }, true);
  $('#usage-timeline').onclick = event => {
    const point = event.target.closest('[data-open-timeline-print]');
    if (point) openTimelinePrint(Number(point.dataset.openTimelinePrint));
    const jump = event.target.closest('[data-timeline-latest-print]');
    if (jump) {
      $('#usage-to').value = jump.dataset.timelineLatestPrint;
      $('#usage-to').focus();
      renderUsageHistory();
    }
  };
  $('#usage-timeline').onkeydown = event => {
    if (!['Enter', ' '].includes(event.key) || !event.target.matches('[data-open-timeline-print]')) return;
    event.preventDefault();
    openTimelinePrint(Number(event.target.dataset.openTimelinePrint));
  };
  $('#usage-list').onclick = async event => {
    const wasteButton = event.target.closest('[data-edit-waste], [data-delete-waste]');
    if (wasteButton) {
      const deleting = wasteButton.dataset.deleteWaste;
      if (deleting && !confirm(t("ui.slet_hele_spildregistreringen_vaegten_laegges_ti_3b6e63"))) return;
      wasteButton.disabled = true;
      try {
        if (deleting) { await request(`/api/waste/${deleting}`,{method:'DELETE'}); await Promise.all([load(),loadUsage()]); notify(t("ui.spild_slettet_og_vaegten_er_gendannet_83950d")); }
        else await PrintEditor.openWaste(Number(wasteButton.dataset.editWaste));
      } catch(error) { $('#usage-error').textContent = error.message; }
      finally { wasteButton.disabled = false; }
      return;
    }
    const editButton = event.target.closest('button, a, details, input, select, textarea') ? null : event.target.closest('[data-edit-print]');
    if (editButton) {
      if (editButton.dataset.opening) return;
      editButton.dataset.opening = 'true';
      try { await PrintEditor.open(Number(editButton.dataset.editPrint)); }
      catch(error) { $('#usage-error').textContent = error.message; }
      finally { delete editButton.dataset.opening; }
      return;
    }
    const printButton = event.target.closest('[data-delete-print]');
    if (printButton) {
      if (!confirm(t("ui.slet_hele_printet_forbruget_laegges_tilbage_paa__ba1cef"))) return;
      printButton.disabled = true;
      try { await request(`/api/prints/${printButton.dataset.deletePrint}`, {method:'DELETE'}); await Promise.all([load(),loadUsage()]); notify(t("ui.printet_er_slettet_og_vaegten_er_gendannet_afa4c5")); }
      catch(error) { $('#usage-error').textContent = error.message; }
      finally { printButton.disabled = false; }
      return;
    }
    const button = event.target.closest('[data-delete-usage]');
    if (!button) return;
    const entry = usageState.entries.find(item => item.id === Number(button.dataset.deleteUsage));
    if (!entry || !confirm(t("ui.slet_registreringen_paa_g_vaegten_laegges_tilbag_defa4f", {p0: number(entry.grams), p1: entry.name}))) return;
    button.disabled = true;
    try {
      await request(`/api/consumption/${entry.id}`, {method: 'DELETE'});
      await Promise.all([load(), loadUsage()]);
      notify(t("ui.forbruget_er_slettet_og_restvaegten_er_gendannet_88c877"));
    } catch (error) { $('#usage-error').textContent = error.message; }
    finally { button.disabled = false; }
  };
}

export { initConsumption, openConsumption, renderUsageHistory, updateUsageFilterOptions };
