// Small hand-made stroke icon set (20x20 grid).
window.ICONS = {
  select: '<path d="M5 3l11 6.5-4.8 1.3L9 15.6z"/>',
  markup: '<path d="M5 13l7.5-7.5 2.5 2.5L7.5 15.5H5z"/><path d="M3 18h14" stroke-width="3" stroke="#facc15"/>',
  draw: '<path d="M3 15c2.5-1 3.5-7 6.5-7s1.5 5 4.5 5 3-4 3-4"/>',
  text: '<path d="M4.5 5h11M10 5v11M7.5 16h5"/>',
  shape: '<rect x="2.5" y="4.5" width="9" height="9" rx="1"/><circle cx="13" cy="12" r="4.5"/>',
  edittext: '<path d="M3 5h8M7 5v10"/><path d="M11 17l.6-2.6L16.5 9.5l2 2-4.9 4.9z"/>',
  erase: '<path d="M7.5 16.5L3 12l8-8 6.5 6.5-6 6z"/><path d="M7.5 16.5H17"/><path d="M7 8l6 6"/>',
  redact: '<rect x="2.5" y="6" width="15" height="8" rx="1" fill="currentColor"/>',
  image: '<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><circle cx="7.5" cy="8" r="1.5"/><path d="M3 14.5l4-4 3 3 2-2 5 5"/>',
  sign: '<path d="M2.5 14c2-4 3.5-9.5 5.5-9.5s-1 9 1 9 2-3.5 3.5-3.5 1 2.5 3 2.5"/><path d="M2.5 17.5h15"/>',
  ocrarea: '<path d="M3 7V3.5h3.5M13.5 3.5H17V7M17 13v3.5h-3.5M6.5 16.5H3V13"/><path d="M6.5 8h7M6.5 11h5"/>',
  undo: '<path d="M7.5 4.5L3.5 8.5l4 4"/><path d="M3.5 8.5h8.5a4 4 0 010 8H9"/>',
  redo: '<path d="M12.5 4.5l4 4-4 4"/><path d="M16.5 8.5H8a4 4 0 000 8h3"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  minus: '<path d="M4 10h12"/>',
  search: '<circle cx="8.5" cy="8.5" r="5"/><path d="M12.5 12.5L17 17"/>',
  up: '<path d="M5 12.5l5-5 5 5"/>',
  down: '<path d="M5 7.5l5 5 5-5"/>',
  scan: '<path d="M3 7V3.5h3.5M13.5 3.5H17V7M17 13v3.5h-3.5M6.5 16.5H3V13"/><path d="M3 10h14"/>',
  download: '<path d="M10 3v10M5.5 8.5L10 13l4.5-4.5"/><path d="M3.5 16.5h13"/>',
  save: '<path d="M4 3.5h9.5l3 3V16a.5.5 0 01-.5.5H4a.5.5 0 01-.5-.5V4a.5.5 0 01.5-.5z"/><path d="M6.5 3.5v4h6v-4M6.5 16.5v-5h7v5"/>',
  rotl: '<path d="M4 4v4.5h4.5"/><path d="M4.5 8.5A6.5 6.5 0 1110 16.5"/>',
  rotr: '<path d="M16 4v4.5h-4.5"/><path d="M15.5 8.5A6.5 6.5 0 1010 16.5"/>',
  copy: '<rect x="6.5" y="6.5" width="10" height="10" rx="1.5"/><path d="M13.5 6.5V4.5a1 1 0 00-1-1h-8a1 1 0 00-1 1v8a1 1 0 001 1h2"/>',
  filePlus: '<path d="M11.5 2.5H5a1 1 0 00-1 1v13a1 1 0 001 1h10a1 1 0 001-1V7z"/><path d="M11.5 2.5V7H16M10 9.5v5M7.5 12h5"/>',
  merge: '<path d="M4 3.5h7l3 3v4"/><path d="M4 3.5v13h6"/><path d="M15 12.5v5M12.5 15h5"/>',
  trash: '<path d="M3.5 5.5h13M8 5.5V3.5h4v2M5.5 5.5l.8 11h7.4l.8-11"/>',
  x: '<path d="M5 5l10 10M15 5L5 15"/>',
  check: '<path d="M4 10.5l4 4 8-9"/>',
};
window.icon = (name, size = 18) =>
  `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${window.ICONS[name] || ''}</svg>`;
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-icon]').forEach((el) => {
    el.insertAdjacentHTML('afterbegin', window.icon(el.dataset.icon));
  });
});
