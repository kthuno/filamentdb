// Original schematic illustrations; no remote assets or manufacturer artwork.
function printerGraphic(family = 'enclosed') {
  const open = family === 'open' || family === 'mini';
  const wide = family === 'wide' || family === 'dual';
  const body = open
    ? `<path d="M48 124V32h${family === 'mini' ? 65 : 90}v92" stroke="#c9cad3" stroke-width="9"/><path d="M41 62h87" stroke="#6272a4" stroke-width="5"/><rect x="77" y="53" width="23" height="25" rx="4" fill="#44475a"/><path d="M85 78h8l-4 8z" fill="#50fa7b"/><path d="m40 113 69-10 33 21-70 11z" fill="#6272a4"/><path d="M86 113v33" stroke="#44475a" stroke-width="12"/><rect x="28" y="141" width="127" height="12" rx="5" fill="#44475a"/><rect x="128" y="126" width="26" height="17" rx="3" fill="#bd93f9"/>`
    : `<path d="M${wide ? 26 : 40} 33 61 19h94v121l-24 15H${wide ? 26 : 40}z" fill="#44475a"/><path d="M131 42 155 28v112l-24 15z" fill="#20222e"/><path d="M${wide ? 26 : 40} 33 61 19h94l-24 23z" fill="#6272a4"/><rect x="${wide ? 35 : 49}" y="47" width="${wide ? 87 : 73}" height="94" rx="3" fill="#${family === 'frame' ? '282a36' : '343746'}" stroke="#6272a4" stroke-width="2"/><path d="M54 68h62M62 64v65m45-65v65" stroke="#6272a4" stroke-width="3"/><rect x="78" y="64" width="19" height="19" rx="3" fill="#bd93f9"/>${family === 'dual' ? '<rect x="99" y="64" width="17" height="19" rx="3" fill="#ff79c6"/>' : ''}<path d="m54 115 45-7 18 12-45 8z" fill="#6272a4"/><path d="m86 83 3 6 3-6" fill="#50fa7b"/><rect x="104" y="29" width="21" height="13" rx="2" fill="#50fa7b"/><path d="M112 92v13" stroke="#c9cad3" stroke-width="3"/>`;
  return `<svg viewBox="0 0 180 170" fill="none" aria-hidden="true" focusable="false"><ellipse cx="90" cy="158" rx="68" ry="6" fill="#20222e"/>${body}</svg>`;
}
export { printerGraphic };
