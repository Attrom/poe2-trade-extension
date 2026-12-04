// Isolated-world bridge: keeps bookmarks in chrome.storage.local for the page script (bookmarks.js) and relays currency value requests (live.js).
(() => {
  const KEY = 'pmf.bookmarks';
  // a tab left open while the extension is reloaded or updated keeps this copy, cut off from the extension
  // (chrome.storage and the runtime are gone): it then does nothing until the page is refreshed
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id && chrome.storage && chrome.storage.local); } catch (e) { return false; } };
  const send = data => document.dispatchEvent(new CustomEvent('pmf-bm-data', { detail: JSON.stringify(data == null ? null : data) }));
  document.addEventListener('pmf-bm-load', () => {
    if (!alive()) return;
    try {
      chrome.storage.local.get(KEY, r => { if (!chrome.runtime.lastError && r) send(r[KEY]); });
    } catch (e) { /* cut off */ }
  });
  document.addEventListener('pmf-bm-save', ev => {
    if (!alive()) return;
    try { chrome.storage.local.set({ [KEY]: JSON.parse(ev.detail) }); } catch (e) { /* bad payload, or cut off */ }
  });
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[KEY]) send(changes[KEY].newValue);
    });
  } catch (e) { /* cut off */ }
  // currency values for price checks (live.js), fetched from poe.ninja by the background script: the divine ->
  // exalted rate, or with v each currency's value in divines
  document.addEventListener('pmf-rate-req', ev => {
    let d = null;
    try { d = JSON.parse(ev.detail); } catch (e) { return; }
    if (!d || typeof d.lg !== 'string' || d.lg.length > 80) return;
    const reply = r => document.dispatchEvent(new CustomEvent('pmf-rate', {
      detail: JSON.stringify(d.v ? { n: d.n, m: r && typeof r === 'object' ? r : null } : { n: d.n, r: typeof r === 'number' ? r : null }),
    }));
    if (!alive()) { reply(null); return; }
    try {
      chrome.runtime.sendMessage({ q: d.v ? 'pmf-values' : 'pmf-rate', lg: d.lg }, r => { void chrome.runtime.lastError; reply(r); });
    } catch (e) { reply(null); }
  });
})();
