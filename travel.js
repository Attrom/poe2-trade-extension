// Live search: the newest result's "Travel to Hideout" button is drawn big at one spot of the window (style.css),
// so the mouse can rest there. It stays the site's own button, moved by CSS only: a click on it is an ordinary
// mouse click, and nothing here ever clicks. After the button is pressed it stays on that result for 10 s, so a
// second click ("In demand. Teleport anyway?") goes to the same item even if a newer one arrives.
// With live searches in several tabs, a tab with a new find asks to be the tab shown (bridge.js, background.js);
// a trade tab shown tells whether it may be left, from the marks kept here on <html>: data-pmf-hold (until when
// its Travel button was just pressed), data-pmf-down (a mouse button is down); data-pmf-live marks a live search.
// Asking to be shown can be switched off per tab (the panel's Auto focus switch, kept in this tab's sessionStorage).
(() => {
  'use strict';
  if (window.__pmfTravel) return;
  const AF = 'pmf.autofocus'; // '0' = this tab's finds don't switch to it
  let autoFocus = true, wasLive = null;
  try { autoFocus = sessionStorage.getItem(AF) !== '0'; } catch (e) { /* storage off */ }
  window.__pmfTravel = {
    live: () => /\/live$/.test(location.pathname),
    autoFocus: () => autoFocus,
    setAutoFocus(on) {
      autoFocus = !!on;
      try { sessionStorage.setItem(AF, autoFocus ? '1' : '0'); } catch (e) { /* this page only */ }
    },
  };

  const ATTR = 'data-pmf-pin', HOLD = 10000;
  let held = null, heldUntil = 0, queued = false, found = null;
  const de = document.documentElement;
  const mark = (name, on, value) => { if (!on) { if (de.hasAttribute(name)) de.removeAttribute(name); } else if (de.getAttribute(name) !== value) de.setAttribute(name, value); };

  const travelBtn = row => row && row.querySelector('.direct-btn');
  // the newest result, while the page runs a live search: results arrive at the top
  function newest() {
    if (!/\/live$/.test(location.pathname)) return null;
    const set = document.querySelector('.resultset');
    const row = set && set.querySelector(':scope > .row');
    return row && !row.classList.contains('gone') && travelBtn(row) ? row : null;
  }
  function update() {
    queued = false;
    let row = null;
    if (held && held.isConnected && Date.now() < heldUntil && travelBtn(held) && /\/live$/.test(location.pathname)) row = held;
    else { held = null; row = newest(); }
    for (const r of document.querySelectorAll('[' + ATTR + ']')) if (r !== row) r.removeAttribute(ATTR);
    if (row && !row.hasAttribute(ATTR)) row.setAttribute(ATTR, '');
    const live = /\/live$/.test(location.pathname);
    mark('data-pmf-live', live, '');
    if (live !== wasLive) { wasLive = live; document.dispatchEvent(new Event('pmf-travel')); }
    mark('data-pmf-hold', held && Date.now() < heldUntil, String(heldUntil));
    // a new newest result with a Travel button: show this tab
    const n = live ? newest() : null, id = n && (n.getAttribute('data-id') || n);
    if (n && id !== found && autoFocus) document.dispatchEvent(new Event('pmf-found'));
    found = live ? id || found : null;
  }
  const soon = () => { if (!queued) { queued = true; queueMicrotask(update); } };

  // pressed: keep it on this result for the second click
  document.addEventListener('pointerdown', ev => {
    const row = ev.target instanceof Element && ev.target.closest('[' + ATTR + ']');
    if (row && ev.target.closest('.direct-btn')) { held = row; heldUntil = Date.now() + HOLD; update(); }
    mark('data-pmf-down', true, '');
  }, true);
  for (const t of ['pointerup', 'pointercancel', 'dragend']) addEventListener(t, () => mark('data-pmf-down', false), true);
  addEventListener('blur', ev => { if (ev.target === window) mark('data-pmf-down', false); });
  new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(update, 500);
  update();
})();
