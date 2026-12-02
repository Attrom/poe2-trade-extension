// Isolated-world bridge: keeps bookmarks in chrome.storage.local for the page script (bookmarks.js) and relays rate requests (live.js).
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
  // divine -> exalted rate for live search max prices (live.js); the background script fetches it from poe.ninja
  document.addEventListener('pmf-rate-req', ev => {
    let d = null;
    try { d = JSON.parse(ev.detail); } catch (e) { return; }
    if (!d || typeof d.lg !== 'string' || d.lg.length > 80) return;
    const reply = r => document.dispatchEvent(new CustomEvent('pmf-rate', { detail: JSON.stringify({ n: d.n, r: typeof r === 'number' ? r : null }) }));
    try {
      chrome.runtime.sendMessage({ q: 'pmf-rate', lg: d.lg }, r => { void chrome.runtime.lastError; reply(r); });
    } catch (e) { reply(null); } // extension reloaded: this page is stale
  });
})();
