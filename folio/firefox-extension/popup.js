'use strict';
const $ = (s) => document.querySelector(s);
const err = new URLSearchParams(location.search).get('error');
if (err) { $('#err').textContent = err; $('#err').hidden = false; }

async function refresh() {
  const { up, settings, base } = await browser.runtime.sendMessage({ type: 'status' });
  $('#dot').className = 'dot ' + (up ? 'up' : 'down');
  $('#statusText').textContent = up ? `Folio is running (${base.replace('http://', '')})` : 'Folio is not running — PDFs open in Firefox';
  $('#howto').hidden = up;
  $('#enabled').checked = settings.enabled;
  $('#port').value = settings.port;
  $('#openHome').onclick = () => { browser.tabs.create({ url: base + '/' }); window.close(); };
}
$('#enabled').onchange = (e) => browser.storage.local.set({ enabled: e.target.checked });
$('#port').onchange = (e) => {
  const p = parseInt(e.target.value, 10);
  if (p >= 1024 && p <= 65535) browser.storage.local.set({ port: p }).then(refresh);
};
refresh();
