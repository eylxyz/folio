'use strict';
/* Folio editor. The server owns the document; this page shows rendered pages and
   sends edit operations. All coordinates sent to the server are in "display"
   PDF points: origin top-left of the page as shown (rotation applied). */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const SID = location.pathname.split('/').pop();
const API = `/api/doc/${SID}`;
const DPR = () => Math.min(window.devicePixelRatio || 1, 3);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ------------------------------------------------------------------ API
async function api(path, { method, body, raw } = {}) {
  const o = { method: method || (body !== undefined ? 'POST' : 'GET'), headers: { 'X-Folio': '1' } };
  if (body !== undefined) {
    if (raw) { o.body = body; o.headers['Content-Type'] = 'application/pdf'; }
    else { o.body = JSON.stringify(body); o.headers['Content-Type'] = 'application/json'; }
  }
  const r = await fetch(path, o);
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error((data && data.error) || data || r.statusText);
  return data;
}

// Edits run one at a time, in order.
let opChain = Promise.resolve();
function runOp(payload, { quiet } = {}) {
  const p = opChain.then(async () => {
    setBusy(true);
    try {
      const info = await api(`${API}/op`, { body: payload });
      applyInfo(info);
      return info;
    } catch (e) {
      if (!quiet) toast(e.message, true);
      throw e;
    } finally { setBusy(false); }
  });
  opChain = p.catch(() => {});
  return p;
}

// ------------------------------------------------------------------ state
const COLORS = ['#111111', '#e53935', '#f59e0b', '#ffeb3b', '#22c55e', '#06b6d4', '#2563eb', '#a855f7', '#ffffff'];
const DEFAULTS = {
  markup: { kind: 'highlight', color: '#ffeb3b', opacity: 1 },
  draw: { color: '#e53935', width: 2, opacity: 1 },
  text: { color: '#111111', size: 14, font: 'sans' },
  shape: { kind: 'rect', color: '#e53935', fill: '', width: 2 },
  sign: { color: '#1e3a8a' },
  ocr: { lang: 'eng' },
  edit: { keepFont: true },
};
const props = JSON.parse(localStorage.getItem('folio.props') || 'null') || {};
for (const k in DEFAULTS) props[k] = Object.assign({}, DEFAULTS[k], props[k] || {});
const saveProps = () => localStorage.setItem('folio.props', JSON.stringify(props));

const state = {
  info: null, health: null, zoom: 1, fitWidth: true, tool: 'select', current: 0,
  pages: [], selected: new Set(), anchor: null, annot: null,
  search: { q: '', hits: [], idx: -1 }, image: null, signature: localStorage.getItem('folio.sig'),
};

const TOOLS = [
  ['select', 'Select', 'V', 'Select & copy text · move / delete annotations · fill form fields'],
  ['markup', 'Highlight', 'H', 'Drag across text to highlight it (or drag over an empty area)'],
  ['draw', 'Draw', 'D', 'Freehand pen'],
  ['text', 'Text', 'T', 'Click to add a text box'],
  ['shape', 'Shapes', 'R', 'Rectangles, ellipses, lines and arrows'],
  ['edittext', 'Edit text', 'E', 'Click existing text to change it'],
  ['erase', 'Whiteout', 'W', 'Drag a box to permanently erase content (fills white)'],
  ['redact', 'Redact', 'X', 'Drag a box to permanently remove content (fills black)'],
  ['image', 'Image', 'I', 'Insert a picture'],
  ['sign', 'Sign', 'S', 'Draw your signature and place it'],
  ['ocrarea', 'Copy text', 'O', 'Drag a box to OCR that area and copy the text'],
];

// ------------------------------------------------------------------ UI helpers
let toastTimer;
function toast(msg, error = false, ms = 3500) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (error ? ' error' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), error ? 6000 : ms);
}
let busyCount = 0, busyTimer;
function setBusy(on) {
  busyCount += on ? 1 : -1;
  clearTimeout(busyTimer);
  if (busyCount <= 0) { busyCount = 0; $('#busy').hidden = true; }
  else busyTimer = setTimeout(() => { $('#busy').hidden = busyCount <= 0; }, 250);
}
const el = (tag, cls, parent) => { const e = document.createElement(tag); if (cls) e.className = cls; if (parent) parent.appendChild(e); return e; };
const svgEl = (tag, attrs, parent) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
};
const isTyping = (e) => e.target.closest('input, textarea, select, [contenteditable]');

function swatches(container, current, onPick, { allowNone = false, custom = true } = {}) {
  container.innerHTML = '';
  const list = allowNone ? [''].concat(COLORS) : COLORS;
  for (const c of list) {
    const b = el('button', 'swatch' + (c === '' ? ' none' : '') + (c === current ? ' on' : ''), container);
    b.type = 'button'; b.title = c || 'No fill';
    if (c) b.style.background = c;
    b.onclick = () => { onPick(c); $$('.swatch', container).forEach((x) => x.classList.toggle('on', x === b)); };
  }
  if (custom) {
    const inp = el('input', '', container); inp.type = 'color'; inp.title = 'Custom colour';
    inp.value = current && current.length === 7 ? current : '#000000';
    inp.oninput = () => { onPick(inp.value); $$('.swatch', container).forEach((x) => x.classList.remove('on')); };
  }
}

// ------------------------------------------------------------------ tools & properties
function buildTools() {
  const wrap = $('#tools');
  for (const [id, label, key, tip] of TOOLS) {
    const b = el('button', 'tool', wrap);
    b.dataset.tool = id; b.title = `${tip} (${key})`;
    b.innerHTML = icon(id, 20) + `<span>${label}</span>`;
    b.onclick = () => setTool(id);
  }
}

function setTool(t) {
  if (t === 'image' && !state.image) { $('#imageInput').click(); }
  if (t === 'sign' && !state.signature) { openSignature(); }
  state.tool = t;
  document.body.className = document.body.className.replace(/\btool-\S+/g, '').trim() + ' tool-' + t;
  $$('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  selectAnnot(null);
  closeInlineEditors();
  renderProps();
  state.pages.forEach((p) => p.visible && ensurePage(p));
}

function renderProps() {
  const box = $('#props'); box.innerHTML = '';
  const t = state.tool;
  const seg = (opts, cur, onPick) => {
    const s = el('div', 'seg', box);
    for (const [v, label] of opts) {
      const b = el('button', cur === v ? 'on' : '', s); b.textContent = label; b.type = 'button';
      b.onclick = () => { onPick(v); $$('button', s).forEach((x) => x.classList.toggle('on', x === b)); };
    }
  };
  const colorRow = (obj, key = 'color', opts) => {
    const s = el('span', 'swatches', box);
    swatches(s, obj[key], (c) => { obj[key] = c; saveProps(); }, opts);
  };
  const num = (label, obj, key, min, max, step = 1) => {
    const l = el('label', '', box); l.textContent = label;
    const i = el('input', '', l); i.type = 'number'; i.min = min; i.max = max; i.step = step; i.value = obj[key];
    i.onchange = () => { obj[key] = clamp(parseFloat(i.value) || min, min, max); i.value = obj[key]; saveProps(); };
  };
  const hint = (text) => { const h = el('span', 'hint', box); h.textContent = text; };
  const tip = TOOLS.find((x) => x[0] === t)[3];

  if (t === 'markup') {
    seg([['highlight', 'Highlight'], ['underline', 'Underline'], ['strikeout', 'Strike out'], ['squiggly', 'Squiggly']],
      props.markup.kind, (v) => { props.markup.kind = v; saveProps(); });
    colorRow(props.markup);
  } else if (t === 'draw') {
    colorRow(props.draw);
    num('Width', props.draw, 'width', 0.5, 20, 0.5);
    const l = el('label', '', box); l.textContent = 'Opacity';
    const r = el('input', '', l); r.type = 'range'; r.min = 0.1; r.max = 1; r.step = 0.05; r.value = props.draw.opacity;
    r.oninput = () => { props.draw.opacity = parseFloat(r.value); saveProps(); };
  } else if (t === 'text') {
    colorRow(props.text);
    num('Size', props.text, 'size', 4, 144);
    seg([['sans', 'Sans'], ['serif', 'Serif'], ['mono', 'Mono']], props.text.font, (v) => { props.text.font = v; saveProps(); });
  } else if (t === 'shape') {
    seg([['rect', 'Rectangle'], ['ellipse', 'Ellipse'], ['line', 'Line'], ['arrow', 'Arrow']],
      props.shape.kind, (v) => { props.shape.kind = v; saveProps(); });
    const l1 = el('label', '', box); l1.textContent = 'Stroke'; colorRow(props.shape);
    const l2 = el('label', '', box); l2.textContent = 'Fill'; colorRow(props.shape, 'fill', { allowNone: true });
    num('Width', props.shape, 'width', 0.5, 20, 0.5);
  } else if (t === 'image') {
    const b = el('button', 'btn small', box); b.textContent = state.image ? 'Change image…' : 'Choose image…';
    b.onclick = () => $('#imageInput').click();
    hint(state.image ? 'Click or drag a box on the page to place the image' : 'Choose an image first');
  } else if (t === 'sign') {
    const b = el('button', 'btn small', box); b.textContent = state.signature ? 'Redraw signature…' : 'Draw signature…';
    b.onclick = openSignature;
    hint('Click or drag a box on the page to place your signature');
  } else if (t === 'ocrarea') {
    const langs = (state.health && state.health.ocr.languages) || [];
    if (!langs.length) { hint('OCR is unavailable: Tesseract is not installed'); return; }
    const l = el('label', '', box); l.textContent = 'Language';
    const s = el('select', '', l);
    for (const lg of langs) { const o = el('option', '', s); o.value = lg; o.textContent = lg; }
    s.value = langs.includes(props.ocr.lang) ? props.ocr.lang : langs[0];
    s.onchange = () => { props.ocr.lang = s.value; saveProps(); };
    hint(tip);
  } else if (t === 'edittext') {
    const l = el('label', '', box);
    const c = el('input', '', l); c.type = 'checkbox'; c.checked = props.edit.keepFont;
    c.onchange = () => { props.edit.keepFont = c.checked; saveProps(); };
    l.append(' Reuse the document\'s font when possible');
    hint('Click any text to change it. Enter = apply, Esc = cancel');
  } else {
    hint(tip);
  }
}

// ------------------------------------------------------------------ document / pages
function applyInfo(info) {
  const old = state.info;
  state.info = info;
  document.title = `${info.dirty ? '• ' : ''}${info.name} — Folio`;
  $('#docName').textContent = info.name;
  $('#docName').title = info.path || info.source || info.name;
  $('#dirty').hidden = !info.dirty;
  $('#undoBtn').disabled = !info.can_undo;
  $('#redoBtn').disabled = !info.can_redo;
  $('#saveLabel').textContent = info.path ? 'Save' : 'Save as…';
  $('#saveBtn').title = info.path ? `Save to ${info.path} (Ctrl+S)` : 'Download the edited PDF (Ctrl+S)';
  $('#pageCount').textContent = info.pages.length;
  if (info.locked) { openPassword(); return; }
  const structural = !old || old.struct_rev !== info.struct_rev || old.pages.length !== info.pages.length || old.locked;
  if (structural) {
    for (const i of [...state.selected]) if (i >= info.pages.length) state.selected.delete(i);
    buildPages();
    buildThumbs();
  } else {
    info.pages.forEach((pg, i) => {
      const p = state.pages[i];
      if (p && p.rev !== pg.rev) { p.rev = pg.rev; if (p.visible) ensurePage(p); updateThumb(i); }
    });
  }
  if (!old && !info.has_text && info.pages.length && !sessionStorage.getItem('folio.banner.' + SID)) {
    $('#banner').hidden = false;
  }
}

const UNIT = 96 / 72; // CSS px per PDF point at "100%" (actual size)
function fitZoom(auto = false) {
  const v = $('#viewer');
  const maxW = Math.max(...state.info.pages.map((p) => p.w), 100);
  const fit = clamp((v.clientWidth - 64) / maxW, 0.25, 4);
  return auto ? Math.min(fit, 1.25 * UNIT) : fit;
}

function buildPages() {
  const wrap = $('#pages');
  const viewer = $('#viewer');
  const keep = viewer.scrollHeight ? viewer.scrollTop / viewer.scrollHeight : 0;
  if (state.observer) state.observer.disconnect();
  wrap.innerHTML = '';
  state.pages = [];
  if (state.fitWidth) state.zoom = fitZoom(true);
  state.observer = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const p = state.pages[+en.target.dataset.n];
      if (!p) continue;
      p.visible = en.isIntersecting;
      if (p.visible) ensurePage(p);
    }
  }, { root: viewer, rootMargin: '800px 0px' });

  state.info.pages.forEach((pg, n) => {
    const page = el('div', 'page', wrap);
    page.dataset.n = n;
    const img = el('img', 'page-img', page); img.alt = ''; img.draggable = false;
    const layers = el('div', 'layers', page);
    const textLayer = el('div', 'text-layer', layers);
    const markLayer = el('div', 'mark-layer', layers);
    const svg = svgEl('svg', { class: 'draw-layer' }, layers);
    const editLayer = el('div', 'edit-layer', layers);
    const num = el('div', 'page-num', page); num.textContent = n + 1;
    const p = { n, el: page, img, layers, textLayer, markLayer, svg, editLayer, w: pg.w, h: pg.h, rev: pg.rev,
      shown: null, textRev: null, text: null, annotRev: null, annots: [], fieldRev: null, fields: [], visible: false };
    state.pages.push(p);
    sizePage(p);
    wirePage(p);
    state.observer.observe(page);
  });
  viewer.scrollTop = keep * viewer.scrollHeight;
  updateZoomLabel();
}

function sizePage(p) {
  const z = state.zoom;
  p.el.style.width = `${p.w * z}px`;
  p.el.style.height = `${p.h * z}px`;
  p.layers.style.width = `${p.w}px`;
  p.layers.style.height = `${p.h}px`;
  p.layers.style.transform = `scale(${z})`;
  p.svg.setAttribute('viewBox', `0 0 ${p.w} ${p.h}`);
  p.svg.setAttribute('width', p.w); p.svg.setAttribute('height', p.h);
}

async function ensurePage(p) {
  // 1. page image at the right resolution
  const scale = Math.round(state.zoom * DPR() * 100) / 100;
  const key = `${p.rev}@${scale}`;
  if (p.shown !== key) {
    p.shown = key;
    const url = `${API}/page/${p.n}.png?s=${scale}&r=${p.rev}`;
    const pre = new Image();
    pre.onload = () => { if (p.shown === key) p.img.src = url; };
    pre.src = url;
  }
  // 2. overlays (text layer, annotations, fields)
  try {
    if (p.textRev !== p.rev) {
      p.textRev = p.rev;
      p.text = await api(`${API}/page/${p.n}/text`);
      buildTextLayer(p);
    }
    if (p.annotRev !== p.rev) {
      p.annotRev = p.rev;
      p.annots = (await api(`${API}/page/${p.n}/annots`)).annots;
      p.fields = state.info.has_fields ? (await api(`${API}/page/${p.n}/fields`)).fields : [];
      buildMarkLayer(p);
    }
    buildEditLayer(p);
  } catch (e) { p.textRev = p.annotRev = null; }
}

const measureCtx = document.createElement('canvas').getContext('2d');
function buildTextLayer(p) {
  const tl = p.textLayer; tl.textContent = '';
  const frag = document.createDocumentFragment();
  const words = p.text.words;
  for (let i = 0; i < words.length; i++) {
    const [x0, y0, x1, y1, text, b, l] = words[i];
    const h = y1 - y0, w = x1 - x0;
    if (h <= 0 || w <= 0) continue;
    const next = words[i + 1];
    const endOfLine = !next || next[5] !== b || next[6] !== l;
    const s = document.createElement('span');
    s.textContent = endOfLine ? text : text + ' ';
    s.style.left = `${x0}px`; s.style.top = `${y0}px`; s.style.fontSize = `${h}px`;
    measureCtx.font = `${h}px sans-serif`;
    const natural = measureCtx.measureText(text).width || 1;
    s.style.transform = `scaleX(${w / natural})`;
    frag.appendChild(s);
    if (endOfLine) frag.appendChild(document.createElement('br'));
  }
  tl.appendChild(frag);
}

function buildMarkLayer(p) {
  const ml = p.markLayer; ml.textContent = '';
  for (const a of p.annots) {
    const [x0, y0, x1, y1] = a.rect;
    const d = el('div', 'annot-box', ml);
    Object.assign(d.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    d.dataset.xref = a.xref;
    d.title = a.type + (a.content ? `: ${a.content}` : '');
    if (a.resizable) el('div', 'handle', d);
    d.addEventListener('pointerdown', (e) => annotPointerDown(e, p, a, d));
    d.addEventListener('dblclick', () => { if (a.type === 'FreeText') editFreeText(p, a); });
    if (state.annot && state.annot.xref === a.xref && state.annot.page === p.n) { d.classList.add('selected'); state.annot.box = d; }
  }
  for (const f of p.fields) {
    const [x0, y0, x1, y1] = f.rect;
    const d = el('div', 'field-box' + (f.readonly ? ' readonly' : ''), ml);
    Object.assign(d.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    d.title = `${f.name} (${f.type})`;
    d.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); if (!f.readonly) editField(p, f); });
  }
  drawSearchHits(p);
}

function buildEditLayer(p) {
  const want = state.tool === 'edittext' ? p.rev : null;
  if (p.editBuilt === want) return;
  p.editBuilt = want;
  $$('.span-box', p.editLayer).forEach((x) => x.remove());
  if (want === null || !p.text) return;
  for (const s of p.text.spans) {
    const [x0, y0, x1, y1] = s.bbox;
    const d = el('div', 'span-box', p.editLayer);
    Object.assign(d.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    d.title = 'Click to edit';
    d.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); editSpan(p, s); });
  }
}

// ------------------------------------------------------------------ zoom & scrolling
function updateZoomLabel() { $('#zoomLabel').textContent = `${Math.round((state.zoom / UNIT) * 100)}%`; }
let rerenderTimer;
function setZoom(z, fit = false) {
  const viewer = $('#viewer');
  const ratio = viewer.scrollTop / (viewer.scrollHeight || 1);
  state.fitWidth = fit;
  state.zoom = clamp(z, 0.2, 5);
  state.pages.forEach(sizePage);
  viewer.scrollTop = ratio * viewer.scrollHeight;
  updateZoomLabel();
  positionAnnotMenu();
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(() => state.pages.forEach((p) => p.visible && ensurePage(p)), 200);
}
const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5].map((z) => z * UNIT);
const zoomStep = (dir) => {
  const z = state.zoom;
  const next = dir > 0 ? ZOOMS.find((x) => x > z + 0.01) : [...ZOOMS].reverse().find((x) => x < z - 0.01);
  setZoom(next || z);
};

function scrollToPage(n, smooth = true) {
  const p = state.pages[n];
  if (p) p.el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
}

function trackCurrent() {
  const v = $('#viewer'); const mid = v.getBoundingClientRect().top + v.clientHeight / 3;
  let best = 0, bd = Infinity;
  for (const p of state.pages) {
    const r = p.el.getBoundingClientRect();
    const d = r.top <= mid && r.bottom >= mid ? 0 : Math.min(Math.abs(r.top - mid), Math.abs(r.bottom - mid));
    if (d < bd) { bd = d; best = p.n; }
  }
  if (best !== state.current) {
    state.current = best;
    $$('.thumb').forEach((t) => t.classList.toggle('current', +t.dataset.n === best));
    const th = $(`.thumb[data-n="${best}"]`);
    if (th) th.scrollIntoView({ block: 'nearest' });
  }
  if (document.activeElement !== $('#pageInput')) $('#pageInput').value = state.current + 1;
}

// ------------------------------------------------------------------ thumbnails & page operations
function buildThumbs() {
  const wrap = $('#thumbs'); wrap.innerHTML = '';
  if (state.thumbObserver) state.thumbObserver.disconnect();
  state.thumbObserver = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) updateThumb(+en.target.dataset.n, true);
  }, { root: wrap, rootMargin: '400px 0px' });
  state.info.pages.forEach((pg, n) => {
    const t = el('div', 'thumb', wrap);
    t.dataset.n = n; t.draggable = true;
    const f = el('div', 'tframe', t);
    el('img', '', f).alt = `Page ${n + 1}`;
    el('span', '', t).textContent = n + 1;
    t.classList.toggle('selected', state.selected.has(n));
    t.classList.toggle('current', n === state.current);
    t.addEventListener('click', (e) => thumbClick(e, n));
    t.addEventListener('dragstart', (e) => {
      if (!state.selected.has(n)) { state.selected = new Set([n]); refreshThumbSel(); }
      e.dataTransfer.setData('application/x-folio-pages', JSON.stringify([...state.selected]));
      e.dataTransfer.effectAllowed = 'move';
    });
    state.thumbObserver.observe(t);
  });
}

function updateThumb(n, force) {
  const t = $(`.thumb[data-n="${n}"]`); if (!t) return;
  const pg = state.info.pages[n]; const img = $('img', t);
  if (!force && !img.dataset.loaded) return;
  const s = Math.round((144 / Math.max(pg.w, pg.h * 0.77)) * DPR() * 100) / 100;
  const url = `${API}/page/${n}.png?s=${s}&r=${pg.rev}`;
  if (img.dataset.url !== url) { img.dataset.url = url; img.dataset.loaded = '1'; img.src = url; }
}

function refreshThumbSel() { $$('.thumb').forEach((t) => t.classList.toggle('selected', state.selected.has(+t.dataset.n))); }

function thumbClick(e, n) {
  if (e.shiftKey && state.anchor !== null) {
    const [a, b] = [Math.min(state.anchor, n), Math.max(state.anchor, n)];
    if (!(e.ctrlKey || e.metaKey)) state.selected.clear();
    for (let i = a; i <= b; i++) state.selected.add(i);
  } else if (e.ctrlKey || e.metaKey) {
    state.selected.has(n) ? state.selected.delete(n) : state.selected.add(n);
    state.anchor = n;
  } else {
    state.selected = new Set([n]); state.anchor = n;
  }
  refreshThumbSel();
  scrollToPage(n);
}

const targetPages = () => (state.selected.size ? [...state.selected].sort((a, b) => a - b) : [state.current]);

function wireThumbDrop() {
  const wrap = $('#thumbs');
  const clearMarks = () => $$('.thumb').forEach((t) => t.classList.remove('drop-before', 'drop-after'));
  const dropIndex = (e) => {
    const thumbs = $$('.thumb');
    for (const t of thumbs) {
      const r = t.getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) return { idx: +t.dataset.n, el: t, before: true };
    }
    const last = thumbs[thumbs.length - 1];
    return { idx: thumbs.length, el: last, before: false };
  };
  wrap.addEventListener('dragover', (e) => {
    e.preventDefault();
    clearMarks();
    const d = dropIndex(e);
    if (d.el) d.el.classList.add(d.before ? 'drop-before' : 'drop-after');
    wrap.classList.toggle('drop-target', e.dataTransfer.types.includes('Files'));
  });
  wrap.addEventListener('dragleave', (e) => { if (!wrap.contains(e.relatedTarget)) { clearMarks(); wrap.classList.remove('drop-target'); } });
  wrap.addEventListener('drop', async (e) => {
    e.preventDefault(); clearMarks(); wrap.classList.remove('drop-target');
    const { idx } = dropIndex(e);
    const moved = e.dataTransfer.getData('application/x-folio-pages');
    if (moved) {
      const pages = JSON.parse(moved);
      const to = idx - pages.filter((p) => p < idx).length;
      if (pages.length === 1 && (to === pages[0])) return;
      await runOp({ op: 'move_pages', pages, to });
      state.selected = new Set(pages.map((_, i) => to + i)); refreshThumbSel();
      return;
    }
    const files = [...e.dataTransfer.files].filter((f) => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name));
    if (files.length) mergeFiles(files, idx);
  });
}

async function mergeFiles(files, at) {
  for (const f of files) {
    try {
      setBusy(true);
      const info = await api(`${API}/merge?at=${at}`, { body: f, raw: true });
      const added = info.pages.length - state.info.pages.length;
      applyInfo(info);
      at += added;
      toast(`Inserted ${added} page(s) from ${f.name}`);
    } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  }
}

async function pageAction(act) {
  const pages = targetPages();
  if (act === 'rotl' || act === 'rotr') return runOp({ op: 'rotate', pages, delta: act === 'rotl' ? -90 : 90 });
  if (act === 'dup') return runOp({ op: 'duplicate', pages });
  if (act === 'blank') return runOp({ op: 'insert_blank', at: pages[pages.length - 1] + 1 });
  if (act === 'merge') { state.mergeAt = pages[pages.length - 1] + 1; return $('#mergeInput').click(); }
  if (act === 'del') {
    if (pages.length >= state.info.pages.length) return toast('A PDF needs at least one page', true);
    await runOp({ op: 'delete_pages', pages });
    state.selected.clear(); refreshThumbSel();
  }
}

// ------------------------------------------------------------------ pointer tools on pages
function ptOf(e, p) {
  const r = p.layers.getBoundingClientRect();
  return [clamp((e.clientX - r.left) / state.zoom, 0, p.w), clamp((e.clientY - r.top) / state.zoom, 0, p.h)];
}
const rectOf = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
const round2 = (v) => Math.round(v * 100) / 100;

function wirePage(p) {
  p.svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const t = state.tool;
    const handlers = { markup: dragMarkup, draw: dragInk, shape: dragShape, erase: dragRedact, redact: dragRedact,
      image: dragPlace, sign: dragPlace, ocrarea: dragOcr, text: clickText };
    const h = handlers[t];
    if (!h) return;
    e.preventDefault();
    closeInlineEditors();
    h(e, p);
  });
  p.layers.addEventListener('pointerdown', (e) => {
    if (state.tool === 'select' && !e.target.closest('.annot-box, .field-box, .inline-edit')) selectAnnot(null);
  });
}

// generic drag loop: onMove(pt), onUp(pt) ; returns nothing
function dragLoop(e, p, onMove, onUp) {
  const target = p.svg;
  target.setPointerCapture(e.pointerId);
  const move = (ev) => onMove(ptOf(ev, p), ev);
  const up = (ev) => {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', up);
    target.removeEventListener('pointercancel', up);
    onUp(ptOf(ev, p), ev);
  };
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', up);
  target.addEventListener('pointercancel', up);
}
const clearPreview = (p) => $$('.preview', p.svg).forEach((x) => x.remove());

function selectWords(p, a, b) {
  const words = (p.text && p.text.words) || [];
  if (!words.length) return null;
  const dist = (w, pt) => {
    const dx = Math.max(w[0] - pt[0], 0, pt[0] - w[2]);
    const dy = Math.max(w[1] - pt[1], 0, pt[1] - w[3]);
    return Math.hypot(dx, dy);
  };
  const nearest = (pt) => { let bi = -1, bd = Infinity; words.forEach((w, i) => { const d = dist(w, pt); if (d < bd) { bd = d; bi = i; } }); return [bi, bd]; };
  const [i0, d0] = nearest(a);
  if (d0 > 14) return null;
  const [i1] = nearest(b);
  const lo = Math.min(i0, i1), hi = Math.max(i0, i1);
  const lines = new Map();
  for (let i = lo; i <= hi; i++) {
    const w = words[i]; const k = `${w[5]}:${w[6]}`;
    const r = lines.get(k);
    lines.set(k, r ? [Math.min(r[0], w[0]), Math.min(r[1], w[1]), Math.max(r[2], w[2]), Math.max(r[3], w[3])] : w.slice(0, 4));
  }
  return [...lines.values()];
}

function dragMarkup(e, p) {
  const a = ptOf(e, p);
  let rects = [];
  const c = props.markup.color;
  dragLoop(e, p, (b) => {
    clearPreview(p);
    rects = selectWords(p, a, b) || [rectOf(a, b)];
    for (const r of rects) {
      if (props.markup.kind === 'highlight' || rects.length === 1 && !selectWords(p, a, b)) {
        svgEl('rect', { class: 'preview', x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1], fill: c, 'fill-opacity': 0.4 }, p.svg);
      } else {
        const y = props.markup.kind === 'strikeout' ? (r[1] + r[3]) / 2 : r[3] - 0.5;
        svgEl('line', { class: 'preview', x1: r[0], x2: r[2], y1: y, y2: y, stroke: c, 'stroke-width': 1.5 }, p.svg);
      }
    }
  }, (b) => {
    clearPreview(p);
    const r0 = rectOf(a, b);
    if (!selectWords(p, a, b) && (r0[2] - r0[0] < 3 || r0[3] - r0[1] < 3)) return;
    runOp({ op: 'markup', page: p.n, kind: props.markup.kind, color: c, rects: rects.map((r) => r.map(round2)) });
  });
}

function dragInk(e, p) {
  const pts = [ptOf(e, p)];
  const { color, width, opacity } = props.draw;
  const line = svgEl('polyline', { class: 'preview', fill: 'none', stroke: color, 'stroke-width': width, 'stroke-opacity': opacity,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', points: '' }, p.svg);
  dragLoop(e, p, (b, ev) => {
    const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev];
    for (const ce of evs) {
      const q = ptOf(ce, p); const last = pts[pts.length - 1];
      if (Math.hypot(q[0] - last[0], q[1] - last[1]) > 0.8 / state.zoom) pts.push(q);
    }
    line.setAttribute('points', pts.map((q) => q.join(',')).join(' '));
  }, () => {
    if (pts.length < 2) pts.push([pts[0][0] + 0.5, pts[0][1] + 0.5]);
    runOp({ op: 'ink', page: p.n, paths: [pts.map((q) => q.map(round2))], color, width, opacity })
      .finally(() => line.remove());
  });
}

function dragShape(e, p) {
  const a = ptOf(e, p);
  const { kind, color, fill, width } = props.shape;
  let shape;
  dragLoop(e, p, (b, ev) => {
    clearPreview(p);
    if (ev.shiftKey && kind !== 'line' && kind !== 'arrow') {
      const s = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      b = [a[0] + Math.sign(b[0] - a[0]) * s, a[1] + Math.sign(b[1] - a[1]) * s];
    }
    const r = rectOf(a, b);
    const st = { class: 'preview', stroke: color, 'stroke-width': width, fill: fill || 'none' };
    if (kind === 'rect') shape = svgEl('rect', { ...st, x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1] }, p.svg);
    else if (kind === 'ellipse') shape = svgEl('ellipse', { ...st, cx: (r[0] + r[2]) / 2, cy: (r[1] + r[3]) / 2, rx: (r[2] - r[0]) / 2, ry: (r[3] - r[1]) / 2 }, p.svg);
    else shape = svgEl('line', { ...st, x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, p.svg);
    shape.dataset.b = JSON.stringify(b);
  }, () => {
    if (!shape) return;
    const b = JSON.parse(shape.dataset.b); clearPreview(p);
    const r = rectOf(a, b);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 3) return;
    const payload = { op: 'shape', page: p.n, kind, color, fill, width };
    if (kind === 'line' || kind === 'arrow') Object.assign(payload, { p1: a.map(round2), p2: b.map(round2) });
    else payload.rect = r.map(round2);
    runOp(payload);
  });
}

function dragRect(e, p, style, done) {
  const a = ptOf(e, p);
  let r = null;
  const box = svgEl('rect', { class: 'preview', ...style, x: a[0], y: a[1], width: 0, height: 0 }, p.svg);
  dragLoop(e, p, (b) => {
    r = rectOf(a, b);
    Object.entries({ x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1] }).forEach(([k, v]) => box.setAttribute(k, v));
  }, () => { box.remove(); done(r && r[2] - r[0] > 2 && r[3] - r[1] > 2 ? r.map(round2) : null, a); });
}

function dragRedact(e, p) {
  const black = state.tool === 'redact';
  dragRect(e, p, { fill: black ? '#000' : '#fff', 'fill-opacity': black ? 0.6 : 0.9, stroke: black ? '#000' : '#999', 'stroke-dasharray': '3 2', 'stroke-width': 0.8 },
    (r) => r && runOp({ op: 'redact', page: p.n, rect: r, style: black ? 'black' : 'white' }));
}

function dragOcr(e, p) {
  dragRect(e, p, { fill: 'rgba(79,70,229,.12)', stroke: '#4f46e5', 'stroke-dasharray': '4 3', 'stroke-width': 1 }, async (r) => {
    if (!r) return;
    setBusy(true);
    try {
      const res = await api(`${API}/ocr-region`, { body: { page: p.n, rect: r, lang: props.ocr.lang } });
      showText('Recognised text', res.text || '(no text found)');
    } catch (err) { toast(err.message, true); } finally { setBusy(false); }
  });
}

function dragPlace(e, p) {
  const src = state.tool === 'sign' ? state.signature : state.image && state.image.data;
  if (!src) return state.tool === 'sign' ? openSignature() : $('#imageInput').click();
  dragRect(e, p, { fill: 'rgba(79,70,229,.08)', stroke: '#4f46e5', 'stroke-dasharray': '4 3', 'stroke-width': 1 }, (r, a) => {
    const img = new Image();
    img.onload = () => {
      if (!r) { // click: natural-ish size
        const w = state.tool === 'sign' ? 150 : Math.min(240, p.w * 0.5);
        const h = (w * img.naturalHeight) / img.naturalWidth;
        r = [a[0], a[1], a[0] + w, a[1] + h].map(round2);
      }
      runOp({ op: 'image', page: p.n, rect: r, data: src });
    };
    img.src = src;
  });
}

// ---- text boxes
function clickText(e, p) {
  const [x, y] = ptOf(e, p);
  const { size, color, font } = props.text;
  const ta = el('textarea', 'inline-edit', p.editLayer);
  Object.assign(ta.style, { left: `${x}px`, top: `${y}px`, fontSize: `${size}px`, color,
    fontFamily: font === 'serif' ? 'Times New Roman, serif' : font === 'mono' ? 'Courier New, monospace' : 'Helvetica, Arial, sans-serif',
    minWidth: `${size * 4}px`, height: `${size * 1.3 + 4}px` });
  ta.rows = 1; ta.placeholder = 'Type…';
  const grow = () => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight}px`; ta.style.width = 'auto'; ta.style.width = `${ta.scrollWidth + 4}px`; };
  ta.addEventListener('input', grow);
  let done = false;
  const commit = (save) => {
    if (done) return; done = true;
    const text = ta.value; ta.remove();
    if (save && text.trim()) runOp({ op: 'text', page: p.n, at: [round2(x), round2(y)], text, size, color, font });
  };
  ta.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') commit(false);
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) commit(true);
  });
  ta.addEventListener('blur', () => commit(true));
  ta.focus(); setTimeout(() => ta.focus(), 0);
}

function closeInlineEditors() { $$('.inline-edit').forEach((x) => x.blur()); }

// ---- edit existing text
function editSpan(p, s) {
  closeInlineEditors();
  const [x0, y0, x1, y1] = s.bbox;
  const inp = el('input', 'inline-edit', p.editLayer);
  inp.value = s.text;
  const fam = /cour|mono/i.test(s.font) ? 'Courier New, monospace' : /times|serif/i.test(s.font) && !/sans/i.test(s.font) ? 'Times New Roman, serif' : 'Helvetica, Arial, sans-serif';
  Object.assign(inp.style, { left: `${x0 - 3}px`, top: `${y0 - 2}px`, fontSize: `${s.size}px`, fontFamily: fam, color: s.color,
    fontWeight: s.flags & 16 || /bold/i.test(s.font) ? 'bold' : 'normal', fontStyle: s.flags & 2 ? 'italic' : 'normal',
    height: `${y1 - y0 + 4}px`, width: `${Math.max(x1 - x0 + 16, 40)}px` });
  const grow = () => { measureCtx.font = `${inp.style.fontWeight} ${s.size}px ${fam}`; inp.style.width = `${Math.max(measureCtx.measureText(inp.value).width + 16, x1 - x0 + 16)}px`; };
  inp.addEventListener('input', grow); grow();
  let done = false;
  const commit = (save) => {
    if (done) return; done = true;
    inp.remove();
    if (save && inp.value !== s.text) {
      runOp({ op: 'edit_text', page: p.n, bbox: s.bbox, origin: s.origin, text: inp.value, size: s.size, font: s.font,
        flags: s.flags, color: s.color, dir: s.dir, keep_font: props.edit.keepFont });
    }
  };
  inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') commit(true); if (ev.key === 'Escape') commit(false); });
  inp.addEventListener('blur', () => commit(true));
  inp.focus(); inp.select(); setTimeout(() => { if (document.activeElement !== inp) { inp.focus(); inp.select(); } }, 0);
}

// ---- annotations: select / move / resize / delete
const MARKUP_TYPES = new Set(['Highlight', 'Underline', 'StrikeOut', 'Squiggly']);
function selectAnnot(sel) {
  $$('.annot-box.selected').forEach((x) => x.classList.remove('selected'));
  state.annot = sel;
  if (sel && sel.box) sel.box.classList.add('selected');
  const menu = $('#annotMenu');
  menu.hidden = !sel;
  if (sel) {
    $('[data-annot-act="edit"]', menu).hidden = sel.a.type !== 'FreeText';
    swatches($('#annotColors'), sel.a.color, (c) => runOp({ op: 'annot_update', page: sel.page, xref: sel.xref, color: c }), { custom: false });
    positionAnnotMenu();
  }
}
function positionAnnotMenu() {
  const s = state.annot; if (!s || !s.box || !s.box.isConnected) return;
  const r = s.box.getBoundingClientRect(); const m = $('#annotMenu');
  m.style.left = `${clamp(r.left, 8, innerWidth - m.offsetWidth - 8)}px`;
  m.style.top = `${r.top - 44 < 60 ? r.bottom + 8 : r.top - 44}px`;
}

function annotPointerDown(e, p, a, box) {
  if (state.tool !== 'select' || e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  selectAnnot({ page: p.n, xref: a.xref, a, box });
  if (MARKUP_TYPES.has(a.type)) return; // highlights stay attached to their text
  const resizing = e.target.classList.contains('handle');
  const start = ptOf(e, p);
  const [x0, y0, x1, y1] = a.rect;
  box.setPointerCapture(e.pointerId);
  let moved = false, dx = 0, dy = 0;
  const move = (ev) => {
    const q = ptOf(ev, p); dx = q[0] - start[0]; dy = q[1] - start[1];
    if (Math.abs(dx) + Math.abs(dy) > 1) moved = true;
    if (resizing) { box.style.width = `${Math.max(8, x1 - x0 + dx)}px`; box.style.height = `${Math.max(8, y1 - y0 + dy)}px`; }
    else box.style.transform = `translate(${dx}px, ${dy}px)`;
    positionAnnotMenu();
  };
  const up = () => {
    box.removeEventListener('pointermove', move); box.removeEventListener('pointerup', up);
    if (!moved) { box.style.transform = ''; return; }
    const payload = { op: 'annot_update', page: p.n, xref: a.xref };
    if (resizing) payload.rect = [x0, y0, x0 + Math.max(8, x1 - x0 + dx), y0 + Math.max(8, y1 - y0 + dy)].map(round2);
    else Object.assign(payload, { dx: round2(dx), dy: round2(dy) });
    runOp(payload).then(() => selectAnnot(null)).catch(() => { box.style.transform = ''; });
  };
  box.addEventListener('pointermove', move); box.addEventListener('pointerup', up);
}

function deleteSelectedAnnot() {
  const s = state.annot; if (!s) return;
  selectAnnot(null);
  runOp({ op: 'annot_delete', page: s.page, xref: s.xref });
}

function editFreeText(p, a) {
  selectAnnot(null);
  const [x0, y0, x1, y1] = a.rect;
  const ta = el('textarea', 'inline-edit', p.editLayer);
  ta.value = a.content;
  Object.assign(ta.style, { left: `${x0}px`, top: `${y0}px`, width: `${Math.max(x1 - x0, 60)}px`, height: `${Math.max(y1 - y0, 20)}px`, fontSize: '12px' });
  let done = false;
  const commit = (save) => {
    if (done) return; done = true; ta.remove();
    if (save && ta.value !== a.content) runOp({ op: 'annot_update', page: p.n, xref: a.xref, text: ta.value });
  };
  ta.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') commit(false); if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) commit(true); });
  ta.addEventListener('blur', () => commit(true));
  ta.focus(); setTimeout(() => ta.focus(), 0);
}

// ---- form fields
function editField(p, f) {
  closeInlineEditors();
  const isCheck = f.type === 'CheckBox' || f.type === 'RadioButton';
  if (isCheck) {
    const on = f.value && f.value !== 'Off';
    if (f.type === 'RadioButton' && on) return;
    return runOp({ op: 'field', page: p.n, xref: f.xref, value: !on });
  }
  const [x0, y0, x1, y1] = f.rect;
  let inp;
  if (f.options) {
    inp = el('select', 'inline-edit', p.editLayer);
    for (const o of ['', ...f.options]) { const op = el('option', '', inp); op.value = o; op.textContent = o; }
    inp.value = f.value || '';
  } else {
    inp = el(f.multiline ? 'textarea' : 'input', 'inline-edit', p.editLayer);
    inp.value = f.value || '';
  }
  Object.assign(inp.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px`,
    fontSize: `${clamp((y1 - y0) * 0.6, 7, 14)}px`, whiteSpace: f.multiline ? 'pre-wrap' : 'pre' });
  let done = false;
  const commit = (save) => {
    if (done) return; done = true; inp.remove();
    if (save && inp.value !== (f.value || '')) runOp({ op: 'field', page: p.n, xref: f.xref, value: inp.value });
  };
  inp.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') commit(false);
    if (ev.key === 'Enter' && !f.multiline) commit(true);
    if (ev.key === 'Tab') { ev.preventDefault(); commit(true); }
  });
  if (f.options) inp.addEventListener('change', () => commit(true));
  inp.addEventListener('blur', () => commit(true));
  inp.focus(); setTimeout(() => inp.focus(), 0);
}

// ------------------------------------------------------------------ search
let searchTimer;
async function runSearch(q) {
  state.search = { q, hits: [], idx: -1 };
  if (q) {
    try { state.search.hits = (await api(`${API}/search?q=${encodeURIComponent(q)}`)).results; }
    catch (e) { toast(e.message, true); }
  }
  state.pages.forEach(drawSearchHits);
  if (state.search.hits.length) gotoHit(0);
  updateSearchCount();
}
function updateSearchCount() {
  const { q, hits, idx } = state.search;
  $('#searchCount').textContent = q ? (hits.length ? `${idx + 1}/${hits.length}` : '0') : '';
}
function drawSearchHits(p) {
  $$('.search-hit', p.markLayer).forEach((x) => x.remove());
  state.search.hits.forEach((h, i) => {
    if (h.page !== p.n) return;
    const [x0, y0, x1, y1] = h.rect;
    const d = el('div', 'search-hit' + (i === state.search.idx ? ' current' : ''), p.markLayer);
    Object.assign(d.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
  });
}
function gotoHit(i) {
  const hits = state.search.hits; if (!hits.length) return;
  state.search.idx = (i + hits.length) % hits.length;
  const h = hits[state.search.idx];
  state.pages.forEach(drawSearchHits);
  const p = state.pages[h.page];
  const v = $('#viewer');
  const pr = p.el.getBoundingClientRect(), vr = v.getBoundingClientRect();
  v.scrollTop += pr.top - vr.top + h.rect[1] * state.zoom - v.clientHeight / 3;
  v.scrollLeft += pr.left - vr.left + h.rect[0] * state.zoom - v.clientWidth / 3;
  updateSearchCount();
}

// ------------------------------------------------------------------ OCR
async function openOcr() {
  const ocr = state.health && state.health.ocr;
  if (!ocr || !ocr.available) {
    return toast('Tesseract OCR is not installed. Run the Folio installer again (it installs Tesseract) or see the README.', true);
  }
  const box = $('#ocrLangs'); box.innerHTML = '';
  const chosen = new Set(props.ocr.lang.split('+'));
  for (const lg of ocr.languages) {
    const l = el('label', '', box);
    const c = el('input', '', l); c.type = 'checkbox'; c.value = lg; c.checked = chosen.has(lg);
    l.append(lg);
  }
  if (!$$('input:checked', box).length && $('input', box)) $('input', box).checked = true;
  $('#ocrProgress').hidden = true;
  $('#ocrStart').disabled = false;
  $('#ocrDialog').showModal();
}

async function startOcr(ev) {
  ev.preventDefault();
  const langs = $$('#ocrLangs input:checked').map((c) => c.value);
  if (!langs.length) return toast('Pick at least one language', true);
  props.ocr.lang = langs.join('+'); saveProps();
  const scope = $('#ocrPages').value;
  const pages = scope === 'all' ? null : scope === 'current' ? [state.current] : targetPages();
  const bar = $('#ocrProgress'); bar.hidden = false;
  const fill = $('div', bar), label = $('span', bar);
  fill.style.width = '0'; label.textContent = 'Starting…';
  $('#ocrStart').disabled = true;
  try {
    const { job } = await api(`${API}/ocr`, { body: { lang: props.ocr.lang, pages, skip_text: $('#ocrSkip').checked, dpi: +$('#ocrDpi').value, auto_rotate: $('#ocrRotate').checked } });
    for (;;) {
      await new Promise((r) => setTimeout(r, 600));
      const j = await api(`/api/jobs/${job}`);
      fill.style.width = j.total ? `${(100 * j.done) / j.total}%` : '0';
      label.textContent = j.message;
      if (j.state === 'error') throw new Error(j.error);
      if (j.state === 'done') {
        fill.style.width = '100%';
        applyInfo(await api(API));
        state.pages.forEach((p) => { p.textRev = null; if (p.visible) ensurePage(p); });
        toast(j.message);
        $('#banner').hidden = true;
        setTimeout(() => $('#ocrDialog').close(), 700);
        break;
      }
    }
  } catch (e) {
    label.textContent = e.message; toast(e.message, true);
  } finally { $('#ocrStart').disabled = false; }
}

function showText(title, text) {
  $('#textDialogTitle').textContent = title;
  $('#textDialogBody').value = text;
  $('#textDialog').showModal();
}

// ------------------------------------------------------------------ signature pad
function openSignature() {
  const dlg = $('#sigDialog'); const cv = $('#sigPad'); const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
  let strokes = 0;
  swatches($('#sigColors'), props.sign.color, (c) => { props.sign.color = c; saveProps(); }, { custom: false });
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * (cv.width / r.width), (e.clientY - r.top) * (cv.height / r.height)]; };
  cv.onpointerdown = (e) => {
    cv.setPointerCapture(e.pointerId);
    ctx.strokeStyle = props.sign.color; ctx.lineWidth = 5; ctx.lineCap = ctx.lineJoin = 'round';
    let last = pos(e); strokes++;
    cv.onpointermove = (ev) => {
      for (const ce of (ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev])) {
        const q = pos(ce); ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...q); ctx.stroke(); last = q;
      }
    };
  };
  cv.onpointerup = () => { cv.onpointermove = null; };
  $('#sigClear').onclick = () => { ctx.clearRect(0, 0, cv.width, cv.height); strokes = 0; };
  $('#sigUse').onclick = (e) => {
    e.preventDefault();
    if (!strokes) return toast('Draw your signature first', true);
    state.signature = trimCanvas(cv);
    localStorage.setItem('folio.sig', state.signature);
    dlg.close();
    setTool('sign');
    toast('Now click or drag a box on the page to place it');
  };
  dlg.showModal();
}
function trimCanvas(cv) {
  const ctx = cv.getContext('2d');
  const { data, width, height } = ctx.getImageData(0, 0, cv.width, cv.height);
  let x0 = width, y0 = height, x1 = 0, y1 = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  const pad = 6; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(width, x1 + pad); y1 = Math.min(height, y1 + pad);
  const out = document.createElement('canvas'); out.width = x1 - x0; out.height = y1 - y0;
  out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

// ------------------------------------------------------------------ save / export
async function save() {
  if (!state.info.path) return exportAs('download');
  try {
    setBusy(true);
    const res = await opChain.then(() => api(`${API}/save`, { body: {} }));
    applyInfo(res);
    toast(`Saved to ${res.saved}`);
  } catch (e) { toast(e.message, true); } finally { setBusy(false); }
}
function exportAs(kind) {
  $('#exportMenu').hidden = true;
  const go = (url) => { const a = document.createElement('a'); a.href = url; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); };
  if (kind === 'download') go(`${API}/download`);
  else if (kind === 'flatten') go(`${API}/download?flatten=1`);
  else if (kind === 'text') go(`${API}/text.txt`);
  else if (kind === 'extract') go(`${API}/extract?pages=${targetPages().join(',')}`);
  else if (kind === 'firefox') window.open(`${API}/download?inline=1`, '_blank');
}

// ------------------------------------------------------------------ password
function openPassword() {
  const d = $('#pwDialog');
  if (d.open) return;
  $('#pwError').textContent = '';
  d.showModal();
  $('#pwForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const info = await api(`${API}/unlock`, { body: { password: $('#pwInput').value } });
      d.close(); state.info = null; applyInfo(info);
    } catch (err) { $('#pwError').textContent = err.message; }
  };
}

// ------------------------------------------------------------------ wiring
function wire() {
  $('#undoBtn').onclick = () => undoRedo('undo');
  $('#redoBtn').onclick = () => undoRedo('redo');
  $('#zoomIn').onclick = () => zoomStep(1);
  $('#zoomOut').onclick = () => zoomStep(-1);
  $('#zoomLabel').onclick = () => setZoom(fitZoom(), true);
  $('#saveBtn').onclick = save;
  $('#ocrBtn').onclick = openOcr;
  $('#bannerOcr').onclick = () => { $('#banner').hidden = true; openOcr(); };
  $('#bannerClose').onclick = () => { $('#banner').hidden = true; sessionStorage.setItem('folio.banner.' + SID, '1'); };
  $('#ocrStart').onclick = startOcr;
  $('#textCopy').onclick = async () => {
    try { await navigator.clipboard.writeText($('#textDialogBody').value); toast('Copied'); }
    catch { $('#textDialogBody').select(); document.execCommand('copy'); toast('Copied'); }
  };
  $('#exportBtn').onclick = (e) => { e.stopPropagation(); $('#exportMenu').hidden = !$('#exportMenu').hidden; };
  $$('#exportMenu button').forEach((b) => (b.onclick = () => exportAs(b.dataset.act)));
  document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) $('#exportMenu').hidden = true; });
  $$('[data-page-act]').forEach((b) => (b.onclick = () => pageAction(b.dataset.pageAct)));
  $('[data-annot-act="delete"]').onclick = deleteSelectedAnnot;
  $('[data-annot-act="edit"]').onclick = () => { const s = state.annot; if (s) editFreeText(state.pages[s.page], s.a); };
  $('#mergeInput').onchange = (e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length) mergeFiles(files, state.mergeAt ?? state.info.pages.length); };
  $('#imageInput').onchange = (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => { state.image = { name: f.name, data: rd.result }; if (state.tool !== 'image') setTool('image'); else renderProps(); toast('Click or drag a box on the page to place the image'); };
    rd.readAsDataURL(f);
  };
  const si = $('#searchInput');
  si.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch(si.value.trim()), 350); });
  si.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (state.search.q !== si.value.trim()) { clearTimeout(searchTimer); runSearch(si.value.trim()); }
      else gotoHit(state.search.idx + (e.shiftKey ? -1 : 1));
    }
    if (e.key === 'Escape') { si.value = ''; runSearch(''); si.blur(); }
  });
  $('#searchNext').onclick = () => gotoHit(state.search.idx + 1);
  $('#searchPrev').onclick = () => gotoHit(state.search.idx - 1);
  const pi = $('#pageInput');
  pi.addEventListener('change', () => { const n = clamp((parseInt(pi.value, 10) || 1) - 1, 0, state.pages.length - 1); scrollToPage(n, false); });
  pi.addEventListener('keydown', (e) => { if (e.key === 'Enter') pi.blur(); });
  const viewer = $('#viewer');
  viewer.addEventListener('scroll', () => { trackCurrent(); positionAnnotMenu(); }, { passive: true });
  viewer.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    setZoom(state.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
  }, { passive: false });
  // dropping a PDF on the page area opens it as a new document
  viewer.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  viewer.addEventListener('drop', async (e) => {
    const f = [...e.dataTransfer.files].find((x) => /\.pdf$/i.test(x.name)); if (!f) return;
    e.preventDefault();
    try { const r = await api(`/api/upload?name=${encodeURIComponent(f.name)}`, { body: f, raw: true }); location.href = r.url; }
    catch (err) { toast(err.message, true); }
  });
  window.addEventListener('resize', () => { if (state.fitWidth && state.info) setZoom(fitZoom(true), true); });
  window.addEventListener('beforeunload', (e) => { if (state.info && state.info.dirty) { e.preventDefault(); e.returnValue = ''; } });
  wireThumbDrop();

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); si.focus(); si.select(); return; }
    if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomStep(1); return; }
    if (mod && e.key === '-') { e.preventDefault(); zoomStep(-1); return; }
    if (mod && e.key === '0') { e.preventDefault(); setZoom(fitZoom(), true); return; }
    if (isTyping(e) || $('dialog[open]')) return;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); undoRedo(e.shiftKey ? 'redo' : 'undo'); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); undoRedo('redo'); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.annot) { e.preventDefault(); deleteSelectedAnnot(); return; }
    if (e.key === 'Escape') { selectAnnot(null); setTool('select'); return; }
    if (mod || e.altKey) return;
    const t = TOOLS.find((x) => x[2].toLowerCase() === e.key.toLowerCase());
    if (t) { setTool(t[0]); return; }
    if (e.key === 'PageDown' || e.key === 'ArrowRight' && !state.annot) { scrollToPage(Math.min(state.current + 1, state.pages.length - 1)); e.preventDefault(); }
    if (e.key === 'PageUp' || e.key === 'ArrowLeft' && !state.annot) { scrollToPage(Math.max(state.current - 1, 0)); e.preventDefault(); }
  });
}

async function undoRedo(which) {
  selectAnnot(null);
  await opChain;
  try { applyInfo(await api(`${API}/${which}`, { body: {} })); }
  catch (e) { toast(e.message, true); }
}

async function init() {
  buildTools();
  wire();
  setTool('select');
  try {
    const [info, health] = await Promise.all([api(API), api('/api/health')]);
    state.health = health;
    applyInfo(info);
    renderProps();
    if (!health.ocr.available) { $('#ocrBtn').title = 'OCR unavailable: Tesseract is not installed'; }
  } catch (e) {
    $('#pages').innerHTML = `<div class="card"><h2>Could not open document</h2><p>${e.message}</p><p><a href="/">Back to Folio home</a></p></div>`;
  }
}
init();
