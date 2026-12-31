import { th } from './i18n.js';

const printStatuses = new Map([
  ['pending', ['pending', 'ui.afventer_ecd979']],
  ['in_progress', ['in-progress', 'ui.igangvaerende_11ccd3']],
  ['completed', ['completed', 'ui.gennemfoert_183bb5']],
  ['failed', ['failed', 'ui.fejlet_2c98b9']],
]);

export function printStatusBadge(status, fallback) {
  const match = printStatuses.get(status) ?? printStatuses.get(fallback);
  return match
    ? `<span class="print-status ${match[0]}">${th(match[1])}</span>`
    : `<span class="print-status">${th('ui.ikke_angivet_898bb9')}</span>`;
}
