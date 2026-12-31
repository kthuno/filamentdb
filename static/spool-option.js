import { esc, spoolIllustration } from './core.js';

export function spoolOptionContent(spool, details, secondary = '') {
  return `${spoolIllustration(spool)}<span class="spool-option-copy"><strong>${esc(spool.name)}</strong><small>${esc(details)}</small>${secondary ? `<small>${esc(secondary)}</small>` : ''}</span>`;
}
