// A band at the top of the page while it runs a live search: how long the live search has run, how many listings it
// found (the extra searches of a multi live search included), the cheapest of them, and the tab's Auto focus switch
// (travel.js). Counted in this tab from the moment the live search started; a reload of the same live search keeps
// the count (sessionStorage pmf.liveband). Prices are compared in divines (poe.ninja values of the league, live.js).
(() => {
  'use strict';
  if (window.__pmfBand) return;
  window.__pmfBand = true;

  const KEY = 'pmf.liveband';
  const obj = x => !!x && typeof x === 'object';
  const isLive = () => /\/live$/.test(location.pathname);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  // { path, since, n: listings found, best: { a: amount, c: currency, d: in divines or null } or null }
  let st = null, band = null, ui = null, store = null, shown = '';

  function restore() {
    try {
      const s = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      if (obj(s) && s.path === location.pathname && typeof s.since === 'number' && typeof s.n === 'number') return s;
    } catch (e) { /* none */ }
    return null;
  }
  function save() {
    try { if (st) sessionStorage.setItem(KEY, JSON.stringify(st)); else sessionStorage.removeItem(KEY); } catch (e) { /* this page only */ }
  }
  let first = true;
  function check() {
    const live = isLive();
    if (live && !st) {
      st = (first && restore()) || { path: location.pathname, since: Date.now(), n: 0, best: null };
      save();
    } else if (!live && st) { st = null; save(); }
    first = false;
    if (st && st.path !== location.pathname) { st.path = location.pathname; save(); } // the site rewrote its search id
    paint();
  }

  // listings the live search found: the page's own live hits come as a token, a multi live search's as result_pmf…
  function onMutation(m) {
    if (!st || !m || m.type !== 'addSearchResult' || !isLive()) return;
    const p = m.payload;
    if (!obj(p) || !(typeof p.result === 'string' || (typeof p.resultId === 'string' && p.resultId.indexOf('result_pmf') === 0))) return;
    const n = Number(p.total);
    if (n > 0 && n < 1e6) { st.n += n; save(); paint(); }
  }
  const league = () => { const s = location.pathname.split('/')[4] || ''; try { return decodeURIComponent(s); } catch (e) { return s; } };
  async function onListings(list) {
    if (!st || !isLive()) return;
    const L = window.__pmfLive;
    let m = null;
    try { m = L && L.worth ? await L.worth(league()) : null; } catch (e) { m = null; }
    if (!st) return;
    let changed = false;
    for (const x of list) {
      const d = m && m[x.c] > 0 ? x.a * m[x.c] : null, b = st.best;
      const better = !b || (d != null && b.d != null ? d < b.d : x.c === b.c && x.a < b.a);
      if (better) { st.best = { a: x.a, c: x.c, d }; changed = true; }
    }
    if (changed) { save(); paint(); }
  }

  function dur(ms) {
    const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
    const two = v => (v < 10 ? '0' : '') + v;
    return h ? h + ':' + two(m) + ':' + two(x) : m + ':' + two(x);
  }
  const short = v => String(v >= 1000 ? Math.round(v) : Math.round(v * 100) / 100 || 0.01);
  function build() {
    band = el('div', 'pmf-band');
    band.hidden = true;
    const live = el('span', 'pmf-band-live', 'Live');
    const time = el('span', 'pmf-band-time');
    const found = el('span', 'pmf-band-found');
    const best = el('span', 'pmf-band-best');
    const af = el('button', 'pmf-bm-switch pmf-band-af');
    af.type = 'button';
    af.setAttribute('role', 'switch');
    af.title = 'Switch to this tab when its live search finds something';
    af.append(el('span', 'pmf-sw-label', 'Auto focus'), el('span', 'pmf-sw'));
    af.addEventListener('click', () => {
      const t = window.__pmfTravel;
      if (!t || typeof t !== 'object') return;
      t.setAutoFocus(!t.autoFocus());
      paint();
    });
    live.append(time);
    band.append(live, found, best, af);
    document.body.appendChild(band);
    ui = { time, found, best, af };
  }
  function paint() {
    if (!band) return;
    const on = !!st;
    if (band.hidden === on) band.hidden = !on;
    document.documentElement.classList.toggle('pmf-band-on', on);
    if (!on) return;
    ui.time.textContent = dur(Date.now() - st.since);
    const t = window.__pmfTravel, afOn = !!t && typeof t === 'object' && t.autoFocus();
    ui.af.classList.toggle('pmf-on', afOn);
    ui.af.setAttribute('aria-checked', String(afOn));
    const b = st.best, key = st.n + '|' + (b ? b.a + b.c : '');
    if (key === shown) return;
    shown = key;
    ui.found.replaceChildren(el('b', '', String(st.n)), el('span', 'pmf-band-k', 'found'));
    ui.best.replaceChildren(el('span', 'pmf-band-k', 'cheapest'));
    if (!b) { ui.best.append(el('b', '', '–')); return; }
    const B = window.__pmfBookmarks, amount = el('b', '');
    if (B && typeof B === 'object' && B.num) amount.append(B.num(short(b.a))); else amount.textContent = short(b.a);
    ui.best.append(amount, B && typeof B === 'object' && B.curIcon ? B.curIcon(b.c) : document.createTextNode(' ' + b.c));
  }

  function init() {
    const root = document.querySelector('#trade');
    const app = root && root.__vue_app__;
    if (!app || !document.body) return false;
    store = app.config.globalProperties.$store;
    if (store && typeof store.subscribe === 'function') store.subscribe(onMutation);
    const L = window.__pmfLive;
    if (L && L.onListings) L.onListings(onListings);
    build();
    check();
    setInterval(check, 1000);
    document.addEventListener('pmf-travel', check);
    return true;
  }
  (function wait(n) {
    if (init() || n > 200) return;
    setTimeout(() => wait(n + 1), 150);
  })(0);
})();
