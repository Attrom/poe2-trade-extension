// Isolated-world bridge: keeps bookmarks in chrome.storage.local for the page script (bookmarks.js) and relays currency value and new tab requests (live.js).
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
  // live searches in several tabs (travel.js): a tab with a new find asks to be the tab shown; the tab shown
  // agrees to be left while it is not in use (Travel just pressed, a mouse button down, or typing in it while the
  // browser has the focus)
  document.addEventListener('pmf-found', () => {
    if (!alive()) return;
    try { chrome.runtime.sendMessage({ q: 'pmf-found' }, () => void chrome.runtime.lastError); } catch (e) { /* cut off */ }
  });
  try {
    chrome.runtime.onMessage.addListener((msg, sender, reply) => {
      if (!msg || msg.q !== 'pmf-leave') return;
      const de = document.documentElement, a = document.activeElement;
      const typing = document.hasFocus() && !!a && (a.isContentEditable || a.tagName === 'TEXTAREA' ||
        (a.tagName === 'INPUT' && /^(text|search|number|email|url|tel|password)$/.test(a.type)));
      reply(!de.hasAttribute('data-pmf-down') && !typing &&
        !(Number(de.getAttribute('data-pmf-hold')) > Date.now()));
    });
  } catch (e) { /* cut off */ }
  // the price log (bookmarks.js): each price check goes to the background script, which appends it; Prices reads it
  document.addEventListener('pmf-price-log', ev => {
    if (!alive()) return;
    let r = null;
    try { r = JSON.parse(ev.detail); } catch (e) { return; }
    try { chrome.runtime.sendMessage({ q: 'pmf-price-log', r }, () => void chrome.runtime.lastError); } catch (e) { /* cut off */ }
  });
  document.addEventListener('pmf-prices-req', () => {
    if (!alive()) return;
    try {
      chrome.storage.local.get(null, all => {
        if (chrome.runtime.lastError || !all) return;
        const out = [];
        for (const k of Object.keys(all).filter(x => x.indexOf('pmf.prices.') === 0).sort()) if (Array.isArray(all[k])) out.push(...all[k]);
        document.dispatchEvent(new CustomEvent('pmf-prices', { detail: JSON.stringify(out) }));
      });
    } catch (e) { /* cut off */ }
  });
  document.addEventListener('pmf-prices-clear', () => {
    const answer = ok => document.dispatchEvent(new CustomEvent('pmf-prices-cleared', { detail: JSON.stringify(ok === true) }));
    if (!alive()) { answer(false); return; }
    try { chrome.runtime.sendMessage({ q: 'pmf-price-clear' }, ok => { void chrome.runtime.lastError; answer(ok); }); } catch (e) { answer(false); }
  });
  // a live search in a new tab behind this one (live.js)
  document.addEventListener('pmf-tab-req', ev => {
    let d = null;
    try { d = JSON.parse(ev.detail); } catch (e) { return; }
    if (!d || typeof d.path !== 'string' || d.path.length > 8000) return;
    const reply = ok => document.dispatchEvent(new CustomEvent('pmf-tab', { detail: JSON.stringify({ n: d.n, ok: ok === true }) }));
    if (!alive()) { reply(false); return; }
    try {
      chrome.runtime.sendMessage({ q: 'pmf-tab', path: d.path }, r => { void chrome.runtime.lastError; reply(r); });
    } catch (e) { reply(false); }
  });
})();
