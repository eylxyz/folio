'use strict';
/* Folio for Firefox: every PDF that Firefox is about to show is handed to the
   local Folio server (127.0.0.1) and the tab is sent to the Folio editor.
   - http(s) PDFs: the bytes are captured as they download (no second request,
     so logins, cookies and one-time links keep working).
   - file:// PDFs: the server opens the file straight from disk, so Save writes
     back to the same file.
   If Folio isn't running, Firefox's built-in viewer is used as usual. */

const settings = { enabled: true, port: 7311 };
let serverUp = false;
let lastCheck = 0;
const bypass = new Set(); // URLs the user chose to open in Firefox's own viewer

const base = () => `http://127.0.0.1:${settings.port}`;
const isFolioUrl = (u) => {
  try {
    const url = new URL(u);
    return (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && String(url.port) === String(settings.port);
  } catch { return false; }
};

browser.storage.local.get(settings).then((s) => { Object.assign(settings, s); checkServer(true); });
browser.storage.onChanged.addListener((changes) => {
  for (const k in changes) settings[k] = changes[k].newValue;
  checkServer(true);
});

async function checkServer(force = false) {
  if (!force && Date.now() - lastCheck < 4000) return serverUp;
  lastCheck = Date.now();
  try {
    const r = await fetch(`${base()}/api/health`, { cache: 'no-store', signal: AbortSignal.timeout(1200) });
    serverUp = r.ok && (await r.json()).app === 'folio';
  } catch {
    serverUp = false;
  }
  updateBadge();
  return serverUp;
}
setInterval(() => checkServer(true), 10000);

function updateBadge() {
  const off = !settings.enabled;
  browser.browserAction.setBadgeText({ text: off ? 'off' : serverUp ? '' : '!' });
  browser.browserAction.setBadgeBackgroundColor({ color: off ? '#6b7280' : '#dc2626' });
  browser.browserAction.setTitle({
    title: off ? 'Folio: disabled (PDFs open in Firefox)' : serverUp ? 'Folio: PDFs open in Folio' : 'Folio: app not running (PDFs open in Firefox)',
  });
}

// ------------------------------------------------------------------ helpers
function header(details, name) {
  const h = details.responseHeaders.find((x) => x.name.toLowerCase() === name);
  return h ? h.value || '' : '';
}

function looksLikePdf(details) {
  const type = header(details, 'content-type').split(';')[0].trim().toLowerCase();
  if (type === 'application/pdf' || type === 'application/x-pdf') return true;
  if (['application/octet-stream', 'binary/octet-stream', 'application/force-download', 'application/download', ''].includes(type)) {
    if (/\.pdf\b/i.test(header(details, 'content-disposition'))) return true;
    try { return /\.pdf$/i.test(new URL(details.url).pathname); } catch { return false; }
  }
  return false;
}

function filenameOf(details) {
  const cd = header(details, 'content-disposition');
  let m = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(cd);
  if (m) { try { return decodeURIComponent(m[1].trim().replace(/^"|"$/g, '')); } catch { /* fall through */ } }
  m = /filename\s*=\s*"?([^";]+)"?/i.exec(cd);
  if (m) return m[1].trim();
  try {
    const last = decodeURIComponent(new URL(details.url).pathname.split('/').pop() || '');
    if (last) return /\.pdf$/i.test(last) ? last : `${last}.pdf`;
  } catch { /* ignore */ }
  return 'document.pdf';
}

async function uploadToFolio(blob, name, source) {
  const r = await fetch(`${base()}/api/upload?name=${encodeURIComponent(name)}&source=${encodeURIComponent(source || '')}`, {
    method: 'POST', headers: { 'X-Folio': '1', 'Content-Type': 'application/pdf' }, body: blob,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return base() + j.url;
}

const LOADING_PAGE = `<!doctype html><meta charset="utf-8"><title>Opening in Folio…</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;font:16px system-ui,sans-serif;background:#f6f7f9;color:#1f2430">
<div style="text-align:center"><div style="font-size:40px">📄</div><p>Opening in <b>Folio</b>…</p></div></body>`;

// ------------------------------------------------------------------ http(s) PDFs
// Refresh the "is Folio running?" status as soon as any page navigation starts, so the
// (synchronous) header check below has an up-to-date answer by the time a response arrives.
browser.webNavigation.onBeforeNavigate.addListener((d) => { if (d.frameId === 0) checkServer(); },
  { url: [{ schemes: ['http', 'https'] }] });

browser.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (!settings.enabled || details.method !== 'GET' || details.tabId < 0) return {};
    if (details.statusCode < 200 || details.statusCode >= 300) return {};
    if (isFolioUrl(details.url)) return {};
    if (bypass.has(details.url)) { bypass.delete(details.url); return {}; }
    if (!looksLikePdf(details)) return {};
    if (!serverUp) { checkServer(true); return {}; } // Folio not running: let Firefox show it

    const filter = browser.webRequest.filterResponseData(details.requestId);
    const chunks = [];
    filter.ondata = (e) => chunks.push(e.data);
    filter.onerror = () => {};
    filter.onstop = async () => {
      filter.write(new TextEncoder().encode(LOADING_PAGE));
      filter.close();
      try {
        const url = await uploadToFolio(new Blob(chunks, { type: 'application/pdf' }), filenameOf(details), details.url);
        await browser.tabs.update(details.tabId, { url, loadReplace: true });
      } catch (err) {
        console.warn('Folio: falling back to Firefox viewer:', err);
        bypass.add(details.url);
        browser.tabs.update(details.tabId, { url: details.url, loadReplace: true });
      }
    };
    const responseHeaders = details.responseHeaders.filter(
      (h) => !['content-type', 'content-disposition', 'content-length', 'content-security-policy'].includes(h.name.toLowerCase()),
    );
    responseHeaders.push({ name: 'Content-Type', value: 'text/html; charset=utf-8' });
    return { responseHeaders };
  },
  { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] },
  ['blocking', 'responseHeaders'],
);

// ------------------------------------------------------------------ local file:// PDFs
function fileUrlToPath(u) {
  const url = new URL(u);
  let path = decodeURIComponent(url.pathname);
  if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1); // Windows: /C:/Users -> C:/Users
  if (url.host) path = `//${url.host}${path}`; // UNC share
  return path;
}

browser.webNavigation.onBeforeNavigate.addListener(async (d) => {
  if (d.frameId !== 0 || !settings.enabled) return;
  const clean = d.url.split(/[?#]/)[0];
  if (!/\.pdf$/i.test(clean)) return;
  if (bypass.has(d.url)) { bypass.delete(d.url); return; }
  if (!(await checkServer())) return;
  browser.tabs.update(d.tabId, { url: `${base()}/open?path=${encodeURIComponent(fileUrlToPath(clean))}`, loadReplace: true });
}, { url: [{ schemes: ['file'] }] });

// ------------------------------------------------------------------ context menu & popup messages
browser.contextMenus.create({ id: 'folio-open-link', title: 'Open link in Folio', contexts: ['link'] });
browser.contextMenus.create({ id: 'folio-firefox-view', title: 'Open link in Firefox’s PDF viewer', contexts: ['link'] });

browser.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'folio-firefox-view') {
    bypass.add(info.linkUrl);
    browser.tabs.create({ url: info.linkUrl, openerTabId: tab && tab.id });
    return;
  }
  if (info.menuItemId === 'folio-open-link') {
    try {
      if (!(await checkServer(true))) throw new Error('Folio is not running');
      if (info.linkUrl.startsWith('file:')) {
        browser.tabs.create({ url: `${base()}/open?path=${encodeURIComponent(fileUrlToPath(info.linkUrl))}` });
        return;
      }
      const r = await fetch(info.linkUrl, { credentials: 'include' });
      if (!r.ok) throw new Error(`Download failed (${r.status})`);
      const name = decodeURIComponent(new URL(info.linkUrl).pathname.split('/').pop() || 'document.pdf');
      const url = await uploadToFolio(await r.blob(), name, info.linkUrl);
      browser.tabs.create({ url, openerTabId: tab && tab.id });
    } catch (err) {
      browser.tabs.create({ url: browser.runtime.getURL('popup.html') + '?error=' + encodeURIComponent(err.message) });
    }
  }
});

browser.runtime.onMessage.addListener(async (msg) => {
  if (msg.type === 'status') return { up: await checkServer(true), settings, base: base() };
  if (msg.type === 'bypass') { bypass.add(msg.url); return true; }
  return undefined;
});
