// Isolated-world bridge: keeps bookmarks in chrome.storage.local for the page script (bookmarks.js).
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
})();
