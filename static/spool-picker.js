import { esc, number } from './core.js';
import { getLocale, t } from './i18n.js';
import { spoolOptionContent } from './spool-option.js';

export function locationSpoolContent(spool) {
  const details = [`#${spool.id}`, spool.material, spool.color,
    spool.transparency === 'transparent' ? t('ui.transparent_aac7e8') : '',
    spool.location || t('ui.lager_378168')].filter(Boolean).join(' · ');
  return spoolOptionContent(spool, details, `${number(spool.remaining)} ${t('ui.g_tilbage_3dfac7')}`);
}

export function renderLocationSpoolPicker({spools, search, selected, name, results, options}) {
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
  results.textContent = query ? (matches.length ? t('ui.spoler_9cc3c1', {p0:matches.length}) : t('locations.no_search_matches')) : '';
  options.innerHTML = records.map(spool => `
      <label class="location-spool-choice">
        <input type="radio" name="${esc(name)}" value="${spool.id}" ${spool.id === selected ? 'checked' : ''}>
        ${locationSpoolContent(spool)}
      </label>`).join('');
}

export function spoolChoiceButton(value, contentHtml, {stock, pressed} = {}) {
  const pressedAttribute = pressed === undefined ? '' : ` aria-pressed="${pressed}"`;
  return `<button class="print-spool-option" type="button" data-spool-choice="${esc(value)}"${pressedAttribute}>
    ${contentHtml}
    ${stock ? `<span class="print-spool-stock">${esc(stock)}</span>` : ''}
  </button>`;
}

export function openSpoolPickerPanel(panel, search, render, trigger) {
  panel.hidden = false;
  trigger?.setAttribute('aria-expanded', 'true');
  search.value = '';
  render();
  search.focus();
}

export function closeSpoolPickerPanel(panel, trigger, restoreFocus = true) {
  panel.hidden = true;
  trigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger?.focus();
}

export function handleSpoolPickerKeydown(event, search, cancel) {
  if (event.isComposing) return;
  if (event.key === 'Enter' && event.target === search) event.preventDefault();
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  cancel();
}
