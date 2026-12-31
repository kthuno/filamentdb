import { esc } from './core.js';

// Shared decorative AMS illustrations. Importing this module has no side effects.
function amsGraphic(single) {
  if (single) return `<svg class="ams-graphic is-single" viewBox="0 0 64 90" fill="none" aria-hidden="true" focusable="false"><path class="ams-shell" d="M8 29 16 12h32l8 17v43a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6z"/><path class="ams-lid" d="M12 29h40l-7-12H19z"/><rect x="14" y="35" width="36" height="33" rx="5"/><circle class="ams-symbol-reel" cx="32" cy="51" r="13"/><circle cx="32" cy="51" r="3"/><path d="M18 78v5m28-5v5M24 72h16"/></svg>`;
  const reels = [30, 52, 74, 96];
  return `<svg class="ams-graphic" viewBox="0 0 128 90" fill="none" aria-hidden="true" focusable="false"><path class="ams-shell" d="M12 29 22 12h84l10 17v43a6 6 0 0 1-6 6H18a6 6 0 0 1-6-6z"/><path class="ams-lid" d="M17 29h94l-9-12H26z"/><rect x="19" y="35" width="90" height="33" rx="5"/>${reels.map(x=>`<circle class="ams-symbol-reel" cx="${x}" cy="51" r="9"/><circle cx="${x}" cy="51" r="3"/>`).join('')}<path d="M26 78v5m76-5v5M48 72h32"/></svg>`;
}

export function amsSlotContent({
  labelHtml, stateHtml, name, detail, vacant, transparent, muted, weightHtml, percent, actionHtml,
}) {
  return `<span class="ams-slot-top"><span>${labelHtml}</span><span class="ams-slot-state${muted ? ' printer-slot-muted' : ''}">${stateHtml}</span></span>
    <span class="ams-reel${vacant ? ' ams-reel-empty' : ''}${transparent ? ' ams-reel-transparent' : ''}" aria-hidden="true"></span>
    <span class="ams-slot-name">${esc(name)}</span>
    ${detail ? `<span class="ams-slot-detail">${esc(detail)}</span>` : ''}
    ${weightHtml == null ? '' : `<span class="ams-slot-weight">${weightHtml}</span><span class="ams-slot-bar" aria-hidden="true"><span style="width:${percent}%"></span></span>`}
    ${actionHtml ? `<span class="ams-slot-hint">${actionHtml}</span>` : ''}`;
}

export { amsGraphic };
