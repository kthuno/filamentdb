import { initPrinterSync, inventorySpoolForPrinterSlot, openPrinterSync } from './printer-sync.js';
import { amsGraphic } from './ams-graphics.js';
import { $, esc, number, formatPrintTime } from './core.js';
import { t, th, getLanguage, getLocale } from './i18n.js';

let active = false;
let initialized = false;
let timer = null;
let pending = null;
let generation = 0;
let lastDetail = '';
let lastSummary = '';

// Explicit display aliases for this setup, not automatic hardware detection.
const amsDisplayLabels = new Map([['0', 'AMS 2 Pro'], ['128', 'AMS HT']]);

const missing = () => th('printer.unavailable');
const value = (v, suffix = '') => typeof v === 'number' && Number.isFinite(v) ? `${number(v, 1)}${suffix}` : missing();
function statusText(printer) {
  const connection = printer.connection || {};
  if (connection.status !== 'connected') {
    const known = ['connecting','reconnecting','configuration_error','certificate_error','authentication_error','dependency_error','subscription_error','protocol_error','subscribing'];
    const status = known.includes(connection.status) ? connection.status : 'disconnected';
    return t(['printer', 'connection', status].join('.'));
  }
  if (connection.stale) return t('printer.stale');
  const known = ['idle','printing','finished','preparing','paused','failed'];
  const state = known.includes(printer.printer?.state) ? printer.printer.state : 'unknown';
  return t(['printer', 'state', state].join('.'));
}
// Small local SVGs follow the application's outlined icon language.
function printerIcon(kind) {
  const paths = {
    printer: '<path d="M6 9V3h12v6M6 18H3V9h18v9h-3M6 14h12v7H6z"/><path d="M17 12h1"/>',
    nozzle: '<path d="M7 3h10v7l-3 5h-4l-3-5zM10 15v3h4v-3M12 21v-1"/>',
    bed: '<path d="m3 15 9-5 9 5-9 5zM7 6V3m5 4V3m5 3V3M5 18v3m14-3v3"/>',
    chamber: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 17V7h8v10zM11 7v4h2V7"/>',
    time: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    layers: '<path d="m3 7 9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4"/>',
    humidity: '<path d="M12 3s-6 7-6 11a6 6 0 0 0 12 0c0-4-6-11-6-11zM9 15a3 3 0 0 0 3 3"/>',
  };
  return `<svg class="printer-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">${paths[kind] || paths.printer}</svg>`;
}
function printerMarkup(data, failed = false) {
  if (!data?.enabled) return {detail:`<div class="quick-panel printer-empty"><h2>${th('printer.disabled')}</h2><p>${th('printer.disabled_help')}</p><a href="#admin/printers">${th('printer_admin.title')} ↗</a></div>`, summary:''};
  const p = data.printers?.[0];
  if (!p) return {detail:`<div class="quick-panel"><p>${th('printer.loading')}</p></div>`, summary:''};
  const connection = p.connection || {};
  const live = !failed && connection.status === 'connected' && !connection.stale;
  const status = failed ? t('printer.fetch_error') : statusText(p);
  const job = p.job || {};
  const temperature = p.temperatures || {};
  const title = p.name || p.printer?.model || p.configured_model || t('printer.title');
  const badge = `<span class="printer-status${live ? ' is-live' : ''}">${live ? th('printer.online') + ' · ' : ''}${esc(status)}</span>`;
  const numericProgress = typeof job.progress_percent === 'number' && Number.isFinite(job.progress_percent);
  const percent = numericProgress ? Math.max(0, Math.min(100, job.progress_percent)) : null;
  const metric = (label, content, icon) => `<div class="printer-metric"><span>${icon ? printerIcon(icon) : ''}${th(label)}</span><strong>${content}</strong></div>`;
  const finish = Date.parse(job.estimated_finish_at);
  const finishLabel = live && Number.isFinite(finish)
    ? new Intl.DateTimeFormat(getLocale(), {dateStyle:'short', timeStyle:'short'}).format(finish)
    : '';
  const phase = p.printer?.state !== 'finished' && job.phase && job.phase !== 'unknown' ? th(`printer.phase.${job.phase}`) : '';
  const speed = p.printer?.speed_mode;
  const nozzle = p.printer?.nozzle || {};
  const nozzleLabel = [
    nozzle.side ? th(`printer.nozzle_side.${nozzle.side}`) : '',
    nozzle.diameter_mm == null ? '' : value(nozzle.diameter_mm, ' mm'),
    nozzle.material ? th(`printer.nozzle_material.${nozzle.material}`) : '',
  ].filter(Boolean).join(' · ');
  const filament = job.active_filament;
  const activeUnit = p.ams_units?.find(unit => unit.id === filament?.unit_id);
  const activeSlot = activeUnit?.slots?.find(slot => slot.id === filament.slot_id);
  const activeSpool = activeSlot
    ? inventorySpoolForPrinterSlot(p.profile_id, activeUnit.id, activeSlot.id)
    : undefined;
  const filamentLabel = filament?.external ? th('printer.external_spool') : activeSlot ? [
    esc(amsDisplayLabels.get(String(activeUnit.id)) || activeUnit.model || t('printer.ams', {id:activeUnit.id})),
    th('printer.slot', {id:Number(activeSlot.id) + 1}),
    esc(activeSpool?.material),
    activeSpool?.name !== activeSpool?.material ? esc(activeSpool?.name) : '',
  ].filter(Boolean).join(' · ') : '';
  const activeColor = activeSlot?.color;
  const filamentMetric = !filamentLabel ? '' : /^#[0-9a-f]{6}$/i.test(activeColor)
    ? `<div class="printer-metric printer-active-filament" style="--filament:${activeColor}">
      <span>${th('printer.active_filament')}</span>
      <strong>${filamentLabel}</strong>
      <span class="ams-reel" aria-hidden="true"></span>
    </div>`
    : metric('printer.active_filament', filamentLabel);
  const jobHtml = `<section class="printer-section">
    <h3>${th('printer.current_job')}</h3>
    <div class="printer-job-line"><h2 class="printer-job-name">${esc(job.name || t('printer.no_job'))}</h2>${phase ? `<span class="printer-phase">${phase}</span>` : ''}</div>
    <div class="printer-progress-heading"><span>${th('printer.progress')}</span><strong>${value(percent, ' %')}</strong></div>
    ${percent === null ? '' : `<progress max="100" value="${percent}" aria-label="${th('printer.progress')}">${percent}%</progress>`}
    <div class="printer-metrics">
      ${finishLabel ? `<div class="printer-metric printer-finish"><span>${printerIcon('time')}${th('printer.finish_at')}</span><strong><time datetime="${esc(job.estimated_finish_at)}">${esc(finishLabel)}</time></strong><small>${esc(formatPrintTime(job.remaining_minutes))} · ${th('printer.time_left')}</small></div>` : metric('printer.remaining', job.remaining_minutes == null ? missing() : esc(formatPrintTime(job.remaining_minutes)), 'time')}
      ${metric('printer.layers', `${value(job.current_layer)} / ${value(job.total_layers)}`, 'layers')}
      ${filamentMetric}
      ${nozzleLabel ? metric('printer.nozzle', nozzleLabel, 'nozzle') : ''}
    </div>
  </section>`;
  const temps = ['nozzle','bed','chamber'].map(key => {
    const item = temperature[key] || {};
    return metric('printer.' + key, `${value(item.current, '°C')}${item.target == null ? '' : `<small>${th('printer.target')} ${value(item.target, '°C')}</small>`}`, key);
  }).join('');
  const fans = ['part','auxiliary','chamber','hotend'].map(key => {
    const percent = p.fans?.[key];
    return Number.isFinite(percent) && percent >= 0 && percent <= 100
      ? `<div class="printer-fan"><span>${th(`printer.fan.${key}`)}</span><strong>${value(percent, ' %')}</strong><meter min="0" max="100" value="${percent}" aria-label="${th(`printer.fan.${key}`)}"></meter></div>`
      : '';
  }).join('');
  const cooling = speed || fans ? `<section class="printer-section printer-operation">
    ${speed ? metric('printer.speed_mode', th(`printer.speed.${speed}`)) : ''}
    ${fans ? `<div class="printer-fan-panel"><h3>${th('printer.fans')}</h3><div class="printer-fans">${fans}</div></div>` : ''}
  </section>` : '';
  const units = (p.ams_units || []).map(unit => `<section class="printer-section printer-ams"><div class="printer-unit-heading"><div class="printer-unit-identity">${amsGraphic(unit.slots?.length === 1)}<div><span class="printer-eyebrow">${th('printer.filament_system')}</span><h3>${esc(amsDisplayLabels.get(String(unit.id)) || unit.model || t('printer.ams', {id:unit.id}))}</h3></div></div><div class="printer-unit-readings"><span>${printerIcon('nozzle')}${value(unit.temperature, '°C')}</span><span>${printerIcon('humidity')}${unit.humidity_percent != null ? value(unit.humidity_percent, ' % RH') : `${th('printer.humidity')} ${value(unit.humidity_level)}`}</span></div></div><div class="printer-slots">${(unit.slots || []).map(slot => {
    const color = /^#[0-9a-f]{6}$/i.test(slot.color) ? slot.color : '#a4a8bd';
    const label = slot.occupied === false ? t('printer.empty') : slot.material || t('printer.unknown_slot');
    const id = /^\d+$/.test(String(slot.id)) ? Number(slot.id) + 1 : slot.id;
    const empty = slot.occupied === false;
    const feeding = live && unit === activeUnit && slot === activeSlot;
    const loaded = slot.occupied === true;
    const remaining = loaded && Number.isFinite(slot.remaining_percent)
      ? Math.max(0, Math.min(100, slot.remaining_percent)) : null;
    const state = empty ? th('printer.empty') : loaded ? th('ui.i_brug_460df7') : th('printer.unknown_slot');
    const description = !empty && slot.description !== slot.material ? slot.description : '';
    return `<article class="ams-slot printer-slot${empty ? ' ams-slot-vacant' : ''}${feeding ? ' is-feeding' : ''}" style="--filament:${color}">
      <div class="ams-slot-top"><span>${th('printer.slot', {id:esc(id)})}</span><span class="ams-slot-state${loaded ? '' : ' printer-slot-muted'}">${feeding ? th('printer.feeding') : state}</span></div>
      <span class="ams-reel${empty || !loaded ? ' ams-reel-empty' : ''}" aria-hidden="true"></span>
      <strong class="ams-slot-name">${esc(label)}</strong>
      ${description ? `<span class="ams-slot-detail">${esc(description)}</span>` : ''}
      <span class="ams-slot-weight">${remaining === null ? missing() : `≈ ${value(remaining, ' %')}`}</span>
      <span class="ams-slot-bar" aria-hidden="true"><span style="width:${remaining ?? 0}%"></span></span>
    </article>`;
  }).join('')}</div></section>`).join('') || `<section class="printer-section"><p>${th('printer.no_ams')}</p></section>`;
  let stamp = t('printer.no_telemetry');
  if (connection.last_updated_at && Number.isFinite(Date.parse(connection.last_updated_at))) stamp = new Date(connection.last_updated_at).toLocaleString(getLocale());
  const detail = `<article class="printer-card${live ? '' : ' is-stale'}"><header class="printer-card-heading"><div class="printer-device-identity"><span class="printer-device-icon">${printerIcon('printer')}</span><div><span class="printer-eyebrow">${th('printer.live_status')}</span><h2>${esc(title)}</h2>${p.printer?.firmware_version ? `<p>${th('printer.firmware')} ${esc(p.printer.firmware_version)}</p>` : ''}</div></div>${badge}</header>${!live ? `<p class="printer-notice" role="status">${th(failed ? 'printer.fetch_help' : 'printer.cached_help')}</p>` : ''}${jobHtml}<section class="printer-section printer-temperatures">${temps}</section>${cooling}${units}<footer class="printer-footer">${th('printer.updated')} ${esc(stamp)}<p>${th('printer.estimate_help')}</p></footer></article>`;
  const summary = `<div class="printer-summary-copy"><strong>${esc(title)}</strong>${badge}${live && p.printer?.state === 'printing' ? `<span>${value(percent, ' %')}</span>` : ''}</div><a href="#printer">${th('printer.open')} <span aria-hidden="true">↗</span></a>`;
  return {detail, summary};
}
function renderPrinter(data, failed = false) {
  const markup = printerMarkup(data, failed);
  void openPrinterSync(data);
  const detailIdentity = getLanguage() + markup.detail;
  const summaryIdentity = getLanguage() + markup.summary;
  const detail = $('#printer-content');
  const summary = $('#dashboard-printer');
  if (detail && detailIdentity !== lastDetail) {
    detail.innerHTML = markup.detail;
    lastDetail = detailIdentity;
  }
  if (summary && summaryIdentity !== lastSummary) {
    summary.innerHTML = markup.summary;
    summary.hidden = !markup.summary;
    lastSummary = summaryIdentity;
  }
}
function wanted() { return active && !document.hidden; }
async function pollPrinter() {
  if (!wanted() || pending) return;
  const token = generation;
  const controller = new AbortController();
  pending = controller;
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('/api/printers/status', {signal:controller.signal, headers:{'Accept-Language':getLanguage()}});
    if (!response.ok) throw new Error('status_unavailable');
    const data = await response.json();
    if (token === generation && wanted()) renderPrinter(data);
  } catch {
    if (token === generation && wanted()) renderPrinter({enabled:true,printers:[{connection:{status:'disconnected',stale:true}}]}, true);
  } finally {
    clearTimeout(timeout);
    pending = null;
    if (wanted()) timer = setTimeout(pollPrinter, token === generation ? 3000 : 0);
  }
}
function updatePrinterVisibility(selected) {
  active = selected === 'dashboard' || selected === 'printer';
  generation += 1;
  clearTimeout(timer);
  timer = null;
  if (pending) pending.abort();
  if (wanted() && !pending) void pollPrinter();
}
function initPrinter() {
  if (initialized) return;
  initialized = true;
  initPrinterSync();
  document.addEventListener?.('visibilitychange', () => {
    generation += 1;
    clearTimeout(timer);
    if (pending) pending.abort();
    if (wanted() && !pending) void pollPrinter();
  });
  window.addEventListener('pagehide', () => updatePrinterVisibility(''));
  window.addEventListener('pageshow', () => updatePrinterVisibility(window.location.hash === '#printer' ? 'printer' : (!window.location.hash || window.location.hash === '#dashboard') ? 'dashboard' : ''));
}
export { initPrinter, updatePrinterVisibility };
