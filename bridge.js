// Isolated-world bridge: keeps bookmarks in chrome.storage.local for the page script (bookmarks.js) and relays currency value requests (live.js).
(() => {
  const KEY = 'pmf.bookmarks';
  const send = data => document.dispatchEvent(new CustomEvent('pmf-bm-data', { detail: JSON.stringify(data == null ? null : data) }));
  document.addEventListener('pmf-bm-load', () => chrome.storage.local.get(KEY, r => send(r[KEY])));
  document.addEventListener('pmf-bm-save', ev => {
    try { chrome.storage.local.set({ [KEY]: JSON.parse(ev.detail) }); } catch (e) { /* ignore bad payload */ }
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEY]) send(changes[KEY].newValue);
  });
  // currency values for live.js, fetched from poe.ninja by the background script: the divine -> exalted rate
  // (live search max prices), or with v each currency's value in divines (price checks)
  document.addEventListener('pmf-rate-req', ev => {
    let d = null;
    try { d = JSON.parse(ev.detail); } catch (e) { return; }
    if (!d || typeof d.lg !== 'string' || d.lg.length > 80) return;
    const reply = r => document.dispatchEvent(new CustomEvent('pmf-rate', {
      detail: JSON.stringify(d.v ? { n: d.n, m: r && typeof r === 'object' ? r : null } : { n: d.n, r: typeof r === 'number' ? r : null }),
    }));
    try {
      chrome.runtime.sendMessage({ q: d.v ? 'pmf-values' : 'pmf-rate', lg: d.lg }, r => { void chrome.runtime.lastError; reply(r); });
    } catch (e) { reply(null); } // extension reloaded: this page is stale
  });
})();
