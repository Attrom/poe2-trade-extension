// Live search: the newest result's "Travel to Hideout" button is drawn big at one spot of the window (style.css),
// so the mouse can rest there. It stays the site's own button, moved by CSS only: a click on it is an ordinary
// mouse click, and nothing here ever clicks. After the button is pressed it stays on that result for 10 s, so a
// second click ("In demand. Teleport anyway?") goes to the same item even if a newer one arrives.
(() => {
  'use strict';
  if (window.__pmfTravel) return;
  window.__pmfTravel = true;

  const ATTR = 'data-pmf-pin', HOLD = 10000;
  let held = null, heldUntil = 0, queued = false;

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
  }
  const soon = () => { if (!queued) { queued = true; queueMicrotask(update); } };

  // pressed: keep it on this result for the second click
  document.addEventListener('pointerdown', ev => {
    const row = ev.target instanceof Element && ev.target.closest('[' + ATTR + ']');
    if (row && ev.target.closest('.direct-btn')) { held = row; heldUntil = Date.now() + HOLD; }
  }, true);
  new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(update, 500);
  update();
})();
