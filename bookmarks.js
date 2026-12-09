// Search bookmarks: folders of saved trade2 searches in a side panel. Stored in chrome.storage.local via bridge.js.
(() => {
  'use strict';
  if (window.__pmfBookmarks) return;
  window.__pmfBookmarks = true;

  const ID_RE = /^[A-Za-z0-9_-]+$/, LG_RE = /^[A-Za-z0-9%_.~!*'()-]+$/;
  const uid = () => Math.random().toString(36).slice(2, 10);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // { v: 2, folders: [folder] }, folder = { k, n, open, items: [bookmark or folder] },
  // bookmark = { k, t, type, id, lg, mp?, mpOn?, mu?, pc?, ic? }
  // mp: max price for live searches only (none = 0), in the currency mu (see UNITS; none = divines); mpOn: always true with
  // mp, for older versions (they could switch a max price off: such a one loads as 0); pc: last price check, see cleanPc;
  // ic: a picture of the item (from the page's results or a price check)
  let data = null;
  const MAX_DEPTH = 8; // folder levels, the top one included
  const DIV_IMG = 'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lNb2RWYWx1ZXMiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/2986e220b3/CurrencyModValues.png';
  const EX_IMG = 'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lBZGRNb2RUb1JhcmUiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/ad7c366789/CurrencyAddModToRare.png';
  const CHAOS_IMG = 'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lSZXJvbGxSYXJlIiwic2NhbGUiOjEsInJlYWxtIjoicG9lMiJ9XQ/c0ca392a78/CurrencyRerollRare.png';
  // max price currencies, in the order a click steps through them (right click goes back); live.js maps each to
  // the site's Buyout Price option. 'div' is stored as no mu.
  const MIRROR_IMG = 'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lEdXBsaWNhdGUiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/26bc31680e/CurrencyDuplicate.png';
  const UNITS = ['ex', 'exdiv', 'chaos', 'div', 'mirror'];
  const UNIT_NAME = { ex: 'Exalted Orb Equivalent', exdiv: 'Exalted or Divine Orbs (price in exalts)', chaos: 'Chaos Orb', div: 'Divine Orb', mirror: 'Mirror of Kalandra' };
  const unitOf = b => (b && UNITS.includes(b.mu) ? b.mu : 'div');
  const stepUnit = (u, back) => UNITS[(UNITS.indexOf(u) + (back ? UNITS.length - 1 : 1)) % UNITS.length];
  const setUnit = (o, u) => { if (u === 'div') delete o.mu; else o.mu = u; };
  const checks = new Map(); // bookmark key -> { run: true } while its price check runs, { msg } for a moment after it fails
  let panel = null, list = null, saveBtn = null, undoBtn = null, leagueSel = null, editing = false, drag = null, lastPath = '';
  let pressed = false, dirty = false; // a live update waits while a button is pressed or something is dragged
  let press = null, swallow = false; // mouse down on a row, to move it (drag up/down) or delete it (swipe left or right)
  const undoStack = []; // JSON snapshots taken before each change, newest last
  let base = null, baseSig = null; // snapshot of the data as last saved or loaded
  let store = null, labels = {}, exFlat = null;

  /* ---------- data ---------- */
  const isFolder = x => !!x && typeof x === 'object' && Array.isArray(x.items);
  function clean(d) {
    if (!d || !Array.isArray(d.folders)) return null;
    const seen = new Set();
    const key = k => { let s = String(k || ''); if (!s || seen.has(s)) s = uid(); seen.add(s); return s; };
    const bookmark = b => {
      if (!b || typeof b !== 'object' || !ID_RE.test(String(b.id)) || !LG_RE.test(String(b.lg))) return null;
      const it = { k: key(b.k), t: String(b.t || 'Search'), type: b.type === 'exchange' ? 'exchange' : 'search', id: String(b.id), lg: String(b.lg) };
      const mp = price(b.mp);
      if (it.type === 'search') {
        if (mp && b.mpOn !== false) { it.mp = mp; it.mpOn = true; }
        if (UNITS.includes(b.mu) && b.mu !== 'div') it.mu = b.mu;
      }
      const pc = it.type === 'search' && cleanPc(b.pc);
      if (pc) it.pc = pc;
      const ic = okIcon(b.ic);
      if (ic) it.ic = ic;
      return it;
    };
    // past the deepest level a folder's bookmarks move up into its parent
    const flat = (f, out) => { for (const x of f.items) { if (isFolder(x)) flat(x, out); else { const b = bookmark(x); if (b) out.push(b); } } };
    const folder = (f, depth) => {
      const out = { k: key(f.k), n: String(f.n || 'Folder'), open: f.open !== false, items: [] };
      for (const x of f.items) {
        if (!isFolder(x)) { const b = bookmark(x); if (b) out.items.push(b); }
        else if (depth < MAX_DEPTH) out.items.push(folder(x, depth + 1));
        else flat(x, out.items);
      }
      return out;
    };
    return { v: 2, folders: d.folders.filter(isFolder).map(f => folder(f, 1)) };
  }
  const okIcon = u => (typeof u === 'string' && u.length < 800 && /^https:\/\/(web\.poecdn\.com|www\.pathofexile\.com)\/gen\/image\/[A-Za-z0-9_\-\/.=%]+$/.test(u) ? u : null);
  const fresh = () => ({ v: 2, folders: [{ k: uid(), n: 'Bookmarks', open: true, items: [] }] });
  function price(v) {
    const n = Math.round(Number(String(v == null ? '' : v).trim().replace(',', '.')) * 100) / 100;
    return n > 0 && n <= 1e6 ? n : 0;
  }
  // price check: average of the cheapest listings in divines (d) and exalts (e), how many (n, 0 = none listed),
  // when (t), and those listings' prices (l: [[amount, currency]]); listings all in a currency with no known value
  // (mirrors): d null, the average a in that currency c
  function cleanPc(p) {
    if (!p || typeof p !== 'object') return null;
    const t = Number(p.t), n = Number(p.n);
    if (!(t > 0) || !Number.isInteger(n) || n < 0 || n > 10) return null;
    const val = v => (v != null && Number(v) >= 0 && Number(v) < 1e9 ? Number(v) : null);
    const d = val(p.d);
    const l = (Array.isArray(p.l) ? p.l : [])
      .filter(x => Array.isArray(x) && Number(x[0]) > 0 && Number(x[0]) < 1e9 && /^[a-z0-9-]{1,60}$/.test(String(x[1])))
      .slice(0, 10).map(x => [Number(x[0]), String(x[1])]);
    const a = val(p.a), c = /^[a-z0-9-]{1,60}$/.test(String(p.c)) ? String(p.c) : null;
    const f = Number.isInteger(Number(p.f)) && Number(p.f) >= n && Number(p.f) < 1e9 ? Number(p.f) : null;
    const x = (Array.isArray(p.x) ? p.x : [])
      .filter(y => Array.isArray(y) && /^[a-z0-9-]{1,60}$/.test(String(y[0])) && Number(y[1]) > 0 && Number(y[1]) < 1e9 && typeof y[2] === 'string' && y[2].length <= 80)
      .slice(0, 4).map(y => [String(y[0]), Number(y[1]), y[2]]);
    let o;
    if (n && d === null) { // listings that couldn't be valued, all in currency c
      if (!(a > 0) || !c) return null;
      o = { d: null, e: null, n, t, l, a, c };
    } else {
      o = { d: n ? d : null, e: n ? val(p.e) : null, n, t, l };
      if (n && a > 0 && c) { o.a = a; o.c = c; } // shown in c
      if (n && x.length) o.x = x; // values taken from other leagues
    }
    if (f !== null) o.f = f;
    return o;
  }

  // where a folder or bookmark is: the list holding it, its index there, and the folder of that list (null: top level)
  function find(k, items = data ? data.folders : [], parent = null) {
    for (let i = 0; i < items.length; i++) {
      const x = items[i];
      if (x.k === k) return { list: items, i, node: x, parent };
      if (isFolder(x)) { const r = find(k, x.items, x); if (r) return r; }
    }
    return null;
  }
  const byKey = k => { const r = find(k); return r ? r.node : null; };
  const bookmarksIn = (f, out = []) => { for (const x of f.items) { if (isFolder(x)) bookmarksIn(x, out); else out.push(x); } return out; };
  const contains = (f, k) => f.items.some(x => x.k === k || (isFolder(x) && contains(x, k)));
  function eachNode(fn, items = data ? data.folders : []) { for (const x of items) { fn(x); if (isFolder(x)) eachNode(fn, x.items); } }
  function depthOf(k) { let d = 0; for (let r = find(k); r; r = r.parent ? find(r.parent.k) : null) d++; return d; }
  const height = f => 1 + f.items.filter(isFolder).reduce((m, x) => Math.max(m, height(x)), 0);

  document.addEventListener('pmf-bm-data', ev => {
    let d = null;
    try { d = clean(JSON.parse(ev.detail)); } catch (e) { /* keep current */ }
    // echo of our own save: storage hands it back with keys reordered, so compare normalized copies
    if (d && data && JSON.stringify(d) === JSON.stringify(clean(data))) return;
    data = d || data || fresh();
    snap();
    refresh();
    syncLive();
  });
  function save() {
    document.dispatchEvent(new CustomEvent('pmf-bm-save', { detail: JSON.stringify(data) }));
  }
  // folder collapse/expand, price checks and item pictures are not changes worth undoing
  const sig = d => JSON.stringify(d, (k, v) => (k === 'open' || k === 'pc' || k === 'ic' ? undefined : v));
  function snap() { base = JSON.stringify(data); baseSig = sig(data); }
  // merge: fold this change into the previous undo step (naming something just added)
  function commit(merge) {
    if (data) {
      if (!merge && base && sig(data) !== baseSig) {
        undoStack.push(base);
        if (undoStack.length > 100) undoStack.shift();
      }
      snap();
    }
    save();
    render();
    syncLive();
  }
  function undo() {
    const prev = undoStack.pop();
    if (prev && data) {
      const now = new Map();
      eachNode(x => now.set(x.k, x));
      data = clean(JSON.parse(prev)) || data;
      eachNode(x => {
        const c = now.get(x.k);
        if (!c || isFolder(c) !== isFolder(x)) return;
        if (isFolder(x)) { x.open = c.open; return; }
        if (c.ic && !x.ic) x.ic = c.ic;
        if (c.id !== x.id) return; // keep the latest price check of the same search
        if (c.pc) x.pc = c.pc; else delete x.pc;
      });
      snap();
      save();
    }
    render();
    syncLive();
  }

  /* ---------- page state ---------- */
  function where() {
    const m = location.pathname.match(/^\/trade2\/(search|exchange)\/poe2\/([^/]+)(?:\/([^/]+))?/);
    if (!m) return null;
    const id = m[3] && m[3] !== 'live' && ID_RE.test(m[3]) ? m[3] : null;
    return { type: m[1], lg: m[2], id };
  }
  // the league every bookmark opens, runs live and checks prices in: the one picked in the panel, else the page's
  const LEAGUE = 'pmf.league'; // localStorage: the picked league (the site's id, e.g. "Runes of Aldur")
  let leagues = []; // the site's own list for this realm: [{ id, text }]
  function pickedLeague() {
    let v = null;
    try { v = localStorage.getItem(LEAGUE); } catch (e) { /* none */ }
    return v && leagues.some(l => l.id === v) ? v : null;
  }
  const leagueOf = b => { const v = pickedLeague(); if (v) return encodeURIComponent(v); const w = where(); return (w && w.lg) || b.lg; };
  const href = b => '/trade2/' + b.type + '/poe2/' + leagueOf(b) + '/' + b.id;
  function defaultTitle() {
    try {
      const p = store.state.persistent;
      if (typeof p.name === 'string' && p.name) return p.name;
      if (typeof p.type === 'string' && p.type) return p.type;
      const f = p.filters, c = f && f.type_filters && f.type_filters.filters && f.type_filters.filters.category && f.type_filters.filters.category.option;
      if (c) return labels[c] || c;
    } catch (e) { /* fall through */ }
    return 'Search';
  }
  // a picture of what the page shows: the first result of its search, or the first currency wanted on the exchange
  function pageIcon(w) {
    try {
      if (w.type === 'exchange') {
        const want = store.state.persistent.exchange.want, id = Array.isArray(want) ? want[0] : null;
        const e = id && exFlat && exFlat[id];
        return e && typeof e.image === 'string' ? okIcon(new URL(e.image, location.href).href) : null;
      }
      const act = store.state.transient.search.active;
      if (!act || act.id !== w.id) return null; // results of another search
      const r = Array.isArray(act.results) ? act.results[0] : null;
      const x = r && Array.isArray(r.result) && r.items ? r.items[r.result[0]] : null;
      return x && x.item ? okIcon(x.item.icon) : null;
    } catch (e) { return null; }
  }
  // bookmarks of the page's search with no picture yet get one from its results (not an undo step)
  function fillIcons() {
    const w = where();
    if (!w || !w.id || !data || editing || drag) return;
    let ic, changed = false;
    eachNode(b => {
      if (isFolder(b) || b.ic || !isCurrent(b, w)) return;
      if (ic === undefined) ic = pageIcon(w);
      if (ic) { b.ic = ic; changed = true; }
    });
    if (changed) { snap(); save(); refresh(); }
  }
  function findLabels(o, depth = 0) {
    if (!o || typeof o !== 'object' || depth > 8) return;
    if (o.id === 'category' && o.option && Array.isArray(o.option.options)) { for (const x of o.option.options) if (x.id) labels[x.id] = x.text; return; }
    for (const v of Array.isArray(o) ? o : Object.values(o)) findLabels(v, depth + 1);
  }

  /* ---------- actions ---------- */
  // the page's search into a folder (by key), or into the first folder
  function addCurrent(fk) {
    const w = where();
    if (!w || !w.id || !data) return;
    let folder = fk ? byKey(fk) : null;
    if (fk && !isFolder(folder)) return;
    if (!folder) { if (!data.folders.length) data.folders.push(fresh().folders[0]); folder = data.folders[0]; }
    const b = { k: uid(), t: defaultTitle(), type: w.type, id: w.id, lg: w.lg };
    const ic = pageIcon(w);
    if (ic) b.ic = ic;
    folder.items.push(b);
    folder.open = true;
    commit();
    rename(list.querySelector('[data-k="' + b.k + '"] .pmf-bm-title'), b.k, 't', true);
  }
  // a new folder at the top level, or inside a folder (by key)
  function addFolder(pk) {
    if (!data) return;
    const parent = pk ? byKey(pk) : null;
    if (pk && (!isFolder(parent) || depthOf(pk) >= MAX_DEPTH)) return;
    const f = { k: uid(), n: 'New folder', open: true, items: [] };
    if (parent) { parent.items.push(f); parent.open = true; } else data.folders.push(f);
    commit();
    rename(list.querySelector('[data-k="' + f.k + '"] .pmf-bm-fname'), f.k, 'n', true);
  }
  function rename(target, k, field, merge) {
    if (!target) return;
    editing = true;
    hideTip();
    const input = el('input', 'pmf-bm-edit');
    input.value = target.textContent;
    target.replaceWith(input);
    input.focus();
    input.select();
    wire(input, ok => {
      const v = input.value.trim();
      const o = ok && v && byKey(k);
      if (o) o[field] = v;
      commit(merge);
    });
  }
  // max price: the number and, on the button next to it, its unit (divines or exalts); 0 or an empty box = none
  function editPrice(row, k) {
    const b = byKey(k);
    if (!row || !b) return;
    editing = true;
    hideTip();
    const box = el('span', 'pmf-bm-mpbox');
    const input = el('input', 'pmf-bm-edit pmf-bm-mpedit');
    input.inputMode = 'decimal';
    input.value = b.mp ? String(b.mp) : '0';
    let unit = unitOf(b);
    const tog = el('button', 'pmf-bm-btn pmf-bm-unit');
    tog.type = 'button';
    const show = () => { tog.textContent = ''; tog.dataset.u = unit; tog.append(unitIcon(unit)); tip(tog, unitTip(unit)); };
    show();
    const step = back => ev => { ev.preventDefault(); ev.stopPropagation(); unit = stepUnit(unit, back); show(); input.focus(); };
    tog.addEventListener('mousedown', ev => { ev.preventDefault(); ev.stopPropagation(); }); // the box keeps the focus
    tog.addEventListener('click', step(false));
    tog.addEventListener('contextmenu', step(true));
    box.append(input, tog);
    const chip = row.querySelector('.pmf-bm-mp');
    if (chip) chip.replaceWith(box); else (row.querySelector('.pmf-bm-pc') || row.querySelector('.pmf-bm-title')).after(box);
    input.focus();
    input.select();
    wire(input, ok => {
      const o = ok && byKey(k);
      if (o) {
        const v = input.value.trim(), mp = price(v);
        if (!v || Number(v.replace(',', '.')) === 0) { delete o.mp; delete o.mpOn; }
        else if (mp) { o.mp = mp; o.mpOn = true; } // not a number: unchanged
        setUnit(o, unit);
      }
      commit();
    });
  }
  function wire(input, finish) {
    let done = false;
    const end = (ok, how) => {
      if (done) return;
      done = true;
      editing = false;
      finish(ok, how);
    };
    input.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') end(true, 'enter');
      else if (ev.key === 'Escape') end(false, 'esc');
      ev.stopPropagation();
    });
    input.addEventListener('blur', () => end(true, 'blur'));
    ['mousedown', 'click', 'dragstart'].forEach(t => input.addEventListener(t, ev => ev.stopPropagation()));
  }
  function remove(k) {
    const at = data && find(k);
    if (!at) return;
    at.list.splice(at.i, 1);
    commit();
  }
  function exportData(d) {
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }));
    a.download = 'poe2-trade-bookmarks.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  // Export first shows the folders to tick; a ticked folder takes its bookmarks and ticked subfolders along, a
  // ticked subfolder of an unticked folder goes into the file as a folder of its own
  let pick = null; // the folder picker while it is open
  function openExport() {
    if (!data || pick || editing) return;
    hideTip();
    const sel = new Set(), cbs = new Map();
    const rows = el('div', 'pmf-pick-list');
    const row = (text, depth, count) => {
      const l = el('label', 'pmf-pick-row');
      l.style.setProperty('--d', String(depth));
      const cb = el('input');
      cb.type = 'checkbox';
      l.append(cb, el('span', 'pmf-pick-name', text));
      if (count != null) l.append(el('span', 'pmf-bm-count', String(count)));
      rows.append(l);
      return cb;
    };
    const setTree = (f, on) => { if (on) sel.add(f.k); else sel.delete(f.k); for (const x of f.items) if (isFolder(x)) setTree(x, on); };
    const allCb = row('All', 0, null);
    allCb.parentNode.classList.add('pmf-pick-all');
    const add = (f, depth) => {
      const cb = row(f.n, depth, bookmarksIn(f).length);
      cb.dataset.k = f.k;
      cbs.set(f.k, cb);
      cb.addEventListener('change', () => { setTree(f, cb.checked); sync(); });
      for (const x of f.items) if (isFolder(x)) add(x, depth + 1);
    };
    for (const f of data.folders) add(f, 0);
    const go = tip(button('Export', 'pmf-bm-main', () => { exportData(picked(sel)); closeExport(); }), 'Save the ticked folders to a file');
    const sync = () => {
      for (const [k, cb] of cbs) cb.checked = sel.has(k);
      allCb.checked = cbs.size > 0 && sel.size === cbs.size;
      go.disabled = !sel.size;
    };
    allCb.addEventListener('change', () => { for (const f of data.folders) setTree(f, allCb.checked); sync(); });
    const foot = el('div', 'pmf-bm-foot');
    foot.append(go, tip(button('Cancel', '', closeExport), 'Back to the bookmarks'),
      tip(button('Export price points data', 'pmf-bm-prices', () => { exportPrices(); closeExport(); }), 'Save every price check (name, price, league, date and time) to a file'),
      clearBtn());
    const box = el('div', 'pmf-bm-pick');
    box.append(rows, foot);
    panel.append(box);
    panel.classList.add('pmf-picking');
    pick = { box };
    sync();
  }
  // deletes the whole price log; it can't be undone, so it takes a second click within 4 s ("Sure?")
  function clearBtn() {
    let armed = 0;
    const b = tip(button('Clear', 'pmf-bm-pclear', () => {
      if (!armed) {
        b.textContent = 'Sure?';
        b.classList.add('pmf-sure');
        armed = setTimeout(() => { armed = 0; b.textContent = 'Clear'; b.classList.remove('pmf-sure'); }, 4000);
        return;
      }
      clearTimeout(armed);
      armed = 0;
      b.classList.remove('pmf-sure');
      b.disabled = true;
      clearPrices(ok => {
        b.disabled = false;
        b.textContent = ok ? 'Cleared' : 'Failed';
        setTimeout(() => { if (!armed) b.textContent = 'Clear'; }, 1500);
      });
    }), 'Delete every saved price check (click twice)');
    return b;
  }
  function closeExport() {
    if (!pick) return;
    pick.box.remove();
    pick = null;
    panel.classList.remove('pmf-picking');
    hideTip();
  }
  function picked(sel) {
    const build = f => ({ k: f.k, n: f.n, open: f.open, items: f.items.filter(x => !isFolder(x) || sel.has(x.k)).map(x => (isFolder(x) ? build(x) : x)) });
    const folders = [];
    const walk = (items, inPicked) => {
      for (const x of items) {
        if (!isFolder(x)) continue;
        if (sel.has(x.k) && !inPicked) folders.push(build(x));
        walk(x.items, sel.has(x.k));
      }
    };
    walk(data.folders, false);
    return { v: 2, folders };
  }
  function importData(file) {
    file.text().then(txt => {
      const d = clean(JSON.parse(txt));
      if (!d || !data) return;
      for (const f of d.folders) if (!find(f.k)) data.folders.push(f);
      data = clean(data) || data; // new keys for any that clash inside
      commit();
    }).catch(() => { /* not a bookmarks file */ });
  }

  /* ---------- live search ---------- */
  const liveApi = () => window.__pmfLive;
  const liveItems = f => bookmarksIn(f).filter(b => b.type === 'search');
  const liveLg = leagueOf;
  // live searches use the max price whenever it is above 0
  const plain = b => ({ k: b.k, id: b.id, mp: b.mp, mpOn: b.mp > 0, mu: b.mu });
  // what a live search runs: a folder's searches (its subfolders' too), or one search bookmark
  const liveOf = x => (isFolder(x) ? liveItems(x) : x && x.type === 'search' ? [x] : []);
  // a folder or one bookmark as a live search in a new tab; again (from any tab) to stop it
  const liveElsewhere = k => { const L = liveApi(); return !!L && !!L.elsewhere && L.elsewhere().includes(k); };
  function toggleLive(k) {
    const L = liveApi(), st = L && L.status();
    if (!L || (st && st.pending)) return;
    if (st && st.key === k) { L.stop(); return; }
    if (liveElsewhere(k)) { L.stopElsewhere(k); return; }
    const x = byKey(k), items = liveOf(x);
    if (items.length) L.launch(items.map(plain), liveLg(items[0]), x.k, true);
  }
  // changes to the running folder or bookmark (max price, added, removed) apply to its live search
  function syncLive() {
    const L = liveApi(), st = L && L.status();
    if (!st || st.pending || !data) return;
    L.sync(liveOf(byKey(st.key)).map(plain), st.key);
  }
  // the page's search to store in a bookmark: as it is, but without the max price written in for live
  function update(k) {
    const c = where(), b0 = byKey(k), L = liveApi();
    if (!c || !c.id || !b0 || isFolder(b0)) return;
    const was = plain(b0);
    Promise.resolve(c.type === 'search' && b0.type === 'search' && b0.mp && L ? L.uncap(c.id, was, c.lg) : c.id).then(id => {
      const b = byKey(k);
      if (!b || isFolder(b) || !ID_RE.test(String(id))) return;
      if (b.id !== String(id)) delete b.pc;
      const ic = pageIcon(c);
      if (ic) b.ic = ic;
      b.id = String(id);
      b.type = c.type;
      b.lg = c.lg;
      if (c.type !== 'search') { delete b.mp; delete b.mpOn; delete b.mu; }
      commit();
    });
  }
  // the page shows this bookmark's search (also with its max price, or encoded differently)
  function isCurrent(b, w) {
    if (!w || !w.id || w.type !== b.type) return false;
    if (w.id === b.id) return true;
    const L = liveApi();
    return b.type === 'search' && !!L && L.same(plain(b), w.id, w.lg);
  }

  /* ---------- price check ---------- */
  // a bookmark's price check; the promise tells how it went: 'ok', { wait: ms } (refused, try again later), 'err',
  // or null (nothing checked)
  function checkPrice(k) {
    const b = byKey(k), L = liveApi(), busy = checks.get(k);
    if (busy && busy.run) return busy.done;
    if (!b || b.type !== 'search' || !L || !L.price) return Promise.resolve(null);
    const id = b.id, lg = liveLg(b), mark = { run: true };
    checks.set(k, mark);
    refresh();
    const done = res => {
      if (checks.get(k) !== mark) return null;
      checks.delete(k);
      const o = byKey(k);
      if (!o || o.id !== id) { refresh(); return null; } // removed, or now another search
      if (res && !res.wait && !res.err) {
        const pc = cleanPc({ d: res.d, e: res.e, n: res.n, f: res.f, l: res.l, a: res.a, c: res.c, x: res.x, t: Date.now() });
        if (pc) {
          o.pc = pc;
          logPrice(o.t, lg, pc);
          if (!o.ic && okIcon(res.ic)) o.ic = res.ic;
          snap(); // not an undo step
          save();
          refresh();
          return 'ok';
        }
      }
      const fail = { msg: res && res.wait > 0 ? waitText(res.wait) : '!' };
      checks.set(k, fail);
      refresh();
      setTimeout(() => { if (checks.get(k) === fail) { checks.delete(k); refresh(); } }, 3000);
      return res && res.wait > 0 ? { wait: res.wait } : 'err';
    };
    mark.done = Promise.resolve().then(() => L.price(id, lg, leagues.map(l => l.id))).then(done, () => done(null));
    return mark.done;
  }
  // a folder's refresh button: the prices of its searches (its subfolders' too), one at a time, with 20 s between
  // checks; a check refused for the search limits is tried again after its wait. Pressed again, it stops.
  const SWEEP_GAP = 20000;
  const sweeps = new Map(); // folder key -> { stop, wake } while it runs (this tab only)
  function toggleSweep(fk) {
    const run = sweeps.get(fk);
    if (run) { run.stop = true; if (run.wake) run.wake(); sweeps.delete(fk); refresh(); return; }
    const f = byKey(fk);
    const keys = isFolder(f) ? liveItems(f).map(b => b.k) : [];
    if (!keys.length) return;
    const me = { stop: false, wake: null };
    sweeps.set(fk, me);
    refresh();
    const pause = ms => new Promise(r => { const t = setTimeout(r, ms); me.wake = () => { clearTimeout(t); r(); }; });
    (async () => {
      let checked = false;
      for (const k of keys) {
        if (checked) await pause(SWEEP_GAP);
        if (me.stop) break;
        for (let tries = 0; ; tries++) {
          const res = await checkPrice(k);
          checked = res !== null;
          if (me.stop || !(res && res.wait > 0) || tries >= 2) break;
          await pause(Math.max(res.wait, SWEEP_GAP));
          if (me.stop) break;
        }
        if (me.stop) break;
      }
      if (sweeps.get(fk) === me) { sweeps.delete(fk); refresh(); }
    })();
  }
  // how old a folder's prices are: since its oldest check (none while a search in it has never been checked)
  function folderAge(f) {
    const s = liveItems(f);
    return s.length && s.every(b => b.pc && b.pc.t > 0) ? Math.min(...s.map(b => b.pc.t)) : 0;
  }
  const agoText = t => (Date.now() - t < 60000 ? 'now' : ago(t) + ' ago');
  // the price log: every price check with a price, kept for good by the background script (bridge.js); the
  // Export view's "Export price points data" button saves it all to a file. A record: { t: when (ms), n: bookmark name, lg: league, a: price in
  // currency c (as shown), c, d: the same in divines (null when it couldn't be valued) }
  const r4 = v => (v > 0 ? Math.round(v * 1e4) / 1e4 : null);
  function logPrice(name, lg, pc) {
    if (!pc.n) return; // no listings, no price
    let a = pc.a, c = pc.c;
    if (!(a > 0 && c)) { const ex = pc.d < 1 && pc.e > 0; a = ex ? pc.e : pc.d; c = ex ? 'exalted' : 'divine'; }
    if (!(a > 0)) return;
    let league = String(lg);
    try { league = decodeURIComponent(league); } catch (e) { /* as it is */ }
    const r = { t: pc.t, n: String(name).slice(0, 200), lg: league.slice(0, 80), a: r4(a), c, d: r4(pc.d) };
    document.dispatchEvent(new CustomEvent('pmf-price-log', { detail: JSON.stringify(r) }));
  }
  function exportPrices() {
    const got = ev => {
      document.removeEventListener('pmf-prices', got);
      let recs = [];
      try { recs = JSON.parse(ev.detail); } catch (e) { return; }
      if (!Array.isArray(recs)) return;
      const pad = v => String(v).padStart(2, '0');
      const when = t => { const d = new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
      const cell = v => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
      const rows = [['date', 'name', 'league', 'price', 'currency', 'divines']]
        .concat(recs.filter(r => r && r.t > 0).sort((x, y) => x.t - y.t).map(r => [when(r.t), r.n, r.lg, r.a, r.c, r.d]));
      const a = el('a');
      a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }));
      a.download = 'poe2-price-checks.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    };
    document.addEventListener('pmf-prices', got);
    setTimeout(() => document.removeEventListener('pmf-prices', got), 10000);
    document.dispatchEvent(new Event('pmf-prices-req'));
  }
  function clearPrices(cb) {
    let timer = 0;
    const got = ev => {
      document.removeEventListener('pmf-prices-cleared', got);
      clearTimeout(timer);
      let ok = false;
      try { ok = JSON.parse(ev.detail) === true; } catch (e) { /* not cleared */ }
      cb(ok);
    };
    document.addEventListener('pmf-prices-cleared', got);
    timer = setTimeout(() => { document.removeEventListener('pmf-prices-cleared', got); cb(false); }, 5000);
    document.dispatchEvent(new Event('pmf-prices-clear'));
  }
  const waitText = ms => { const s = Math.ceil(ms / 1000); return s < 120 ? s + 's' : Math.ceil(s / 60) + 'm'; };
  const short = v => String(v >= 1000 ? Math.round(v) : Math.round(v * 100) / 100 || 0.01); // 2 decimals at most
  // a number with its decimal point in a span of its own, drawn bigger so it can't be missed
  function num(text) {
    const f = document.createDocumentFragment(), i = text.indexOf('.');
    if (i < 0) { f.append(text); return f; }
    f.append(text.slice(0, i), el('span', 'pmf-dot', '.'), text.slice(i + 1));
    return f;
  }
  const CUR = { divine: 'div', exalted: 'ex', chaos: 'c' };
  // any currency's icon and name: the site's exchange list has them all
  function curIcon(c) {
    const known = { divine: DIV_IMG, exalted: EX_IMG, chaos: CHAOS_IMG, mirror: MIRROR_IMG }[c];
    const e = exFlat && exFlat[c];
    let src = known || null;
    if (!src && e && typeof e.image === 'string') { try { src = okIcon(new URL(e.image, location.href).href); } catch (err) { /* none */ } }
    return src ? icon(src, { divine: 'div', exalted: 'ex' }[c] || c) : document.createTextNode(' ' + (CUR[c] || c));
  }
  const curName = c => (exFlat && exFlat[c] && typeof exFlat[c].text === 'string' ? exFlat[c].text : c);
  function ago(t) {
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    return m < 60 ? m + 'm' : m < 2880 ? Math.round(m / 60) + 'h' : Math.round(m / 1440) + 'd';
  }
  function icon(src, alt) {
    const img = el('img', 'pmf-bm-div');
    img.src = src;
    img.alt = alt;
    img.draggable = false;
    img.addEventListener('error', () => img.replaceWith(document.createTextNode(' ' + alt)));
    return img;
  }
  // a currency's icon: Exalted Orb Equivalent = exalt with ≈, Exalted or Divine = exalt and divine together
  function unitIcon(u) {
    const box = el('span', 'pmf-cur pmf-cur-' + u);
    if (u === 'ex') box.append(icon(EX_IMG, 'ex'), el('span', 'pmf-cur-eq', '\u2248'));
    else if (u === 'exdiv') box.append(icon(EX_IMG, 'ex'), icon(DIV_IMG, 'div'));
    else if (u === 'chaos') box.append(icon(CHAOS_IMG, 'chaos'));
    else if (u === 'mirror') box.append(icon(MIRROR_IMG, 'mirror'));
    else box.append(icon(DIV_IMG, 'div'));
    return box;
  }
  const unitTip = u => UNIT_NAME[u] + '\nClick for the next currency, right click for the previous';
  /* ---------- icons ---------- */
  const NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    chev: ['M9 5.5l6.5 6.5-6.5 6.5'], // folder open / closed (turned down when open)
    upd: ['M6.5 3.5h11v17l-5.5-4-5.5 4z', 'M9.2 8h5.6', 'M12.8 6l2 2-2 2', 'M14.8 12.3H9.2', 'M11.2 10.3l-2 2 2 2'], // bookmark with swap arrows: replace it
    add: ['M6.5 3.5h11v17l-5.5-4-5.5 4z', 'M12 7.5v6M9 10.5h6'], // bookmark with a plus
    sub: ['M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z', 'M12 10.5v6M9 13.5h6'], // folder with a plus
    refresh: ['M19 12a7 7 0 1 1-2.05-4.95', 'M19.2 4.6v3.9h-3.9'], // round arrow: check the folder's prices again
  };
  function svgIcon(name) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'pmf-ico');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[name]) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }
  // multi live search: a broadcast sign ((•)), its waves pulse while it runs
  function liveIcon() {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'pmf-bm-live-ico');
    const dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('cx', '12');
    dot.setAttribute('cy', '12');
    dot.setAttribute('r', '2.2');
    svg.append(dot);
    for (const [d, c] of [['M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7', 'pmf-w1'], ['M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8', 'pmf-w2']]) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', c);
      svg.append(path);
    }
    return svg;
  }
  function priceChip(b) {
    const st = checks.get(b.k), pc = b.pc;
    const chip = button('', 'pmf-bm-pc', () => checkPrice(b.k));
    if (st) {
      chip.textContent = st.run ? '…' : st.msg;
      chip.classList.add(st.run ? 'pmf-run' : 'pmf-bad');
      tip(chip, st.run ? 'Checking the price…' : st.msg === '!' ? 'Price check failed' : 'Too many searches, try again in ' + st.msg);
    } else if (!pc) {
      chip.classList.add('pmf-none');
      chip.append(icon(DIV_IMG, 'div'));
      tip(chip, 'Price check: average of the cheapest listings, 1 per 15 found (1 to 4)');
    } else {
      if (!pc.n) chip.textContent = '–';
      else if (pc.c && pc.a > 0) { // in the most valuable currency with an average of at least 1
        chip.append(num(short(pc.a)), curIcon(pc.c));
      } else { // checked by an older version
        const ex = pc.d < 1 && pc.e > 0;
        chip.append(num(short(ex ? pc.e : pc.d)), icon(ex ? EX_IMG : DIV_IMG, ex ? 'ex' : 'div'));
      }
      const of = pc.f != null ? ' of ' + pc.f : '';
      const what = (!pc.n ? 'No listings' : pc.n === 1 ? 'The cheapest' + of + ' listings' : 'Average of the ' + pc.n + ' cheapest' + of + ' listings') + (pc.n && pc.d == null ? ', in ' + curName(pc.c) : '');
      const prices = pc.l.map(x => short(x[0]) + ' ' + (CUR[x[1]] || x[1])).join(' · ');
      const rates = (pc.x || []).map(([c, v, lg]) => '1 ' + (CUR[c] || c) + ' = ' + short(v) + ' div (' + lg + ')').join(' · ');
      tip(chip, what + (prices ? '\n' + prices : '') + (rates ? '\n' + rates : '') + '\nChecked ' + ago(pc.t) + ' ago, click to check again');
    }
    return chip;
  }

  /* ---------- tooltips: what a button does, after resting on it for 0.4 s ---------- */
  let tipBox = null, tipFor = null, tipTimer = 0, tipsOff = false;
  const TIPS_OFF = 'pmf.tipsoff'; // localStorage: '1' when switched off
  try { tipsOff = localStorage.getItem(TIPS_OFF) === '1'; } catch (e) { /* keep them on */ }
  const tip = (node, text) => { node.dataset.tip = text; return node; };
  function hideTip() {
    clearTimeout(tipTimer);
    tipTimer = 0;
    tipFor = null;
    if (tipBox) tipBox.style.display = 'none';
  }
  function showTip() {
    tipTimer = 0;
    if (!tipFor || !tipFor.isConnected || drag || editing || tipsOff) return;
    if (!tipBox) { tipBox = el('div', 'pmf-tip'); panel.appendChild(tipBox); }
    tipBox.textContent = tipFor.dataset.tip;
    tipBox.style.display = 'block';
    const r = tipFor.getBoundingClientRect(), w = tipBox.offsetWidth, h = tipBox.offsetHeight;
    let top = r.bottom + 6;
    if (top + h > innerHeight - 4) top = r.top - h - 6;
    tipBox.style.left = Math.max(4, Math.min(innerWidth - w - 4, r.left + r.width / 2 - w / 2)) + 'px';
    tipBox.style.top = Math.max(4, top) + 'px';
  }
  function onOver(ev) {
    const t = ev.target.closest ? ev.target.closest('[data-tip]') : null;
    if (t === tipFor) return;
    hideTip();
    if (!t || drag || editing || tipsOff) return;
    tipFor = t;
    tipTimer = setTimeout(showTip, 400);
  }
  function onOut(ev) {
    if (tipFor && !(ev.relatedTarget && tipFor.contains(ev.relatedTarget))) hideTip();
  }

  /* ---------- moving rows (drag up or down) and deleting them (swipe left or right) ---------- */
  // where the moved folder or bookmark lands if dropped on this row: 'before' it, 'into' a folder, or nowhere (null)
  function dropMode(src, k, y, node) {
    if (src === k || !data) return null;
    const s = find(src), t = find(k);
    if (!s || !t) return null;
    const moving = s.node;
    if (isFolder(moving) && contains(moving, k)) return null; // not into itself
    let mode = 'before';
    if (isFolder(t.node)) {
      // the top of a folder's row puts it before that folder; bookmarks only go inside folders
      const r = node.getBoundingClientRect();
      mode = (isFolder(moving) || t.parent) && y < r.top + r.height * 0.4 ? 'before' : 'into';
    }
    if (isFolder(moving)) {
      const into = mode === 'into' ? t.node : t.parent;
      if (into && depthOf(into.k) + height(moving) > MAX_DEPTH) return null;
    }
    return mode;
  }
  // mode 'end': a folder to the end of the top level
  function dropOn(src, k, mode) {
    const s = data && mode && find(src);
    if (!s || (mode === 'end' && !isFolder(s.node))) return;
    const moving = s.node;
    s.list.splice(s.i, 1);
    const t = k ? find(k) : null;
    if (mode === 'end') data.folders.push(moving);
    else if (!t) { s.list.splice(s.i, 0, moving); return; }
    else if (mode === 'into') { t.node.items.push(moving); t.node.open = true; }
    else t.list.splice(t.i, 0, moving);
    commit();
  }
  function rowEvents(node, k) {
    node.dataset.k = k;
    node.addEventListener('mousedown', ev => {
      if (ev.button !== 0 || editing || (ev.target.closest && ev.target.closest('input'))) return;
      press = { x: ev.clientX, y: ev.clientY, node, k, mode: null };
    });
  }
  function clearMarks() {
    if (!list) return;
    list.querySelectorAll('.pmf-over, .pmf-into').forEach(n => n.classList.remove('pmf-over', 'pmf-into'));
    list.classList.remove('pmf-into-end');
  }
  function dragOver(p, ev) {
    const r = list.getBoundingClientRect();
    if (ev.clientY < r.top + 24) list.scrollTop -= 12;
    else if (ev.clientY > r.bottom - 24) list.scrollTop += 12;
    clearMarks();
    p.target = null;
    const hit = document.elementFromPoint(ev.clientX, ev.clientY);
    if (!hit || !list.contains(hit)) return;
    const node = hit.closest('.pmf-bm-item, .pmf-bm-fhead');
    if (node && node.dataset.k) {
      const mode = dropMode(p.k, node.dataset.k, ev.clientY, node);
      if (mode) { p.target = { k: node.dataset.k, mode }; node.classList.add(mode === 'into' ? 'pmf-into' : 'pmf-over'); }
    } else if (!node && isFolder(byKey(p.k))) {
      p.target = { k: null, mode: 'end' };
      list.classList.add('pmf-into-end');
    }
  }
  function onMove(ev) {
    const p = press;
    if (!p) return;
    if (!(ev.buttons & 1)) { if (!p.cancelled) endPress(p); press = null; later(); return; } // let go outside the window
    if (p.cancelled) return;
    const dx = ev.clientX - p.x, dy = ev.clientY - p.y;
    if (!p.mode) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      p.mode = Math.abs(dx) > Math.abs(dy) ? 'swipe' : 'drag';
      drag = p.k;
      hideTip();
      if (p.mode === 'swipe') { p.w = p.node.getBoundingClientRect().width; p.node.classList.add('pmf-swiping'); }
      else { p.node.classList.add('pmf-dragging'); panel.classList.add('pmf-drag-on'); }
    }
    ev.preventDefault();
    if (p.mode === 'swipe') {
      p.go = Math.abs(dx) >= Math.min(140, p.w * 0.35);
      p.node.style.setProperty('--sx', dx + 'px');
      p.node.classList.toggle('pmf-swipe-l', dx < 0); // the bin shows on the side the row leaves
      p.node.classList.toggle('pmf-swipe-go', p.go);
    } else dragOver(p, ev);
  }
  function endPress(p) {
    p.node.classList.remove('pmf-dragging', 'pmf-swiping', 'pmf-swipe-go', 'pmf-swipe-back', 'pmf-swipe-l');
    p.node.style.removeProperty('--sx');
    if (panel) panel.classList.remove('pmf-drag-on');
    clearMarks();
    drag = null;
  }
  function onUp() {
    const p = press;
    press = null;
    if (!p || !p.mode) return;
    swallow = true; // the click that follows is not a click on the row
    if (p.cancelled) { setTimeout(() => { swallow = false; }, 0); return; }
    setTimeout(() => { swallow = false; }, 0);
    if (p.mode === 'drag') {
      const t = p.target;
      endPress(p);
      if (t) dropOn(p.k, t.k, t.mode);
    } else if (p.go) {
      endPress(p);
      remove(p.k);
    } else { // not far enough: slide back
      drag = null;
      p.node.classList.add('pmf-swipe-back');
      p.node.style.setProperty('--sx', '0px');
      setTimeout(() => endPress(p), 160);
    }
  }
  // keep: Esc with the button still down; the release that follows is not a click either
  function cancelPress(keep) {
    const p = press;
    press = keep && p && p.mode ? p : null;
    if (p && p.mode && !p.cancelled) { p.cancelled = true; endPress(p); later(); }
  }

  /* ---------- view ---------- */
  function button(text, cls, fn) {
    const b = el('button', 'pmf-bm-btn' + (cls ? ' ' + cls : ''), text);
    b.type = 'button';
    b.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); fn(b); });
    return b;
  }
  // a row button with an icon and a tooltip
  function act(name, text, fn) {
    const b = button('', 'pmf-a-' + name, fn);
    b.append(svgIcon(name));
    return tip(b, text);
  }
  function buildPanel() {
    panel = el('div', 'pmf-bm');
    const head = el('div', 'pmf-bm-head');
    saveBtn = tip(button('Save search', 'pmf-bm-main', () => addCurrent(null)), 'Save the search on the page to the first folder');
    undoBtn = tip(button('Undo', '', undo), 'Undo the last change');
    head.append(saveBtn, tip(button('New folder', '', () => addFolder(null)), 'New folder at the top level'), undoBtn);
    if (leagues.length) {
      leagueSel = el('select', 'pmf-bm-league');
      for (const l of leagues) { const o = el('option', '', l.text); o.value = l.id; leagueSel.append(o); }
      tip(leagueSel, 'League for every bookmark: opening, live search and price check');
      leagueSel.addEventListener('change', () => {
        try { localStorage.setItem(LEAGUE, leagueSel.value); } catch (e) { /* this page only */ }
        hideTip();
        render();
      });
      leagueSel.addEventListener('mousedown', hideTip);
      window.addEventListener('storage', ev => { if (ev.key === LEAGUE) render(); });
      head.append(leagueSel);
    }
    list = el('div', 'pmf-bm-list');
    list.addEventListener('scroll', hideTip);
    const foot = el('div', 'pmf-bm-foot');
    const file = el('input', 'pmf-bm-file');
    file.type = 'file';
    file.accept = '.json,application/json';
    file.hidden = true;
    file.addEventListener('change', () => { if (file.files[0]) importData(file.files[0]); file.value = ''; });
    // tooltips on / off
    const sw = el('button', 'pmf-bm-switch');
    sw.type = 'button';
    sw.setAttribute('role', 'switch');
    sw.append(el('span', 'pmf-sw-label', 'Tooltips'), el('span', 'pmf-sw'));
    const showSw = () => { sw.classList.toggle('pmf-on', !tipsOff); sw.setAttribute('aria-checked', String(!tipsOff)); };
    showSw();
    tip(sw, 'Show what a button does when the mouse rests on it');
    sw.addEventListener('click', () => {
      tipsOff = !tipsOff;
      try { localStorage.setItem(TIPS_OFF, tipsOff ? '1' : '0'); } catch (e) { /* this page only */ }
      showSw();
      hideTip();
    });
    window.addEventListener('storage', ev => { if (ev.key === TIPS_OFF) { tipsOff = ev.newValue === '1'; showSw(); hideTip(); } });
    foot.append(tip(button('Export', '', openExport), 'Choose folders and save them to a file'), tip(button('Import', '', () => file.click()), 'Add bookmarks from a file'), file, sw);
    panel.append(head, list, foot);
    document.body.appendChild(panel);
  }
  function render() {
    if (!panel) return;
    hideTip();
    const w = where();
    saveBtn.disabled = !(w && w.id && data);
    if (leagueSel) { // shows the picked league, else the page's
      let page = null;
      try { page = w ? decodeURIComponent(w.lg) : null; } catch (e) { /* odd path */ }
      const v = pickedLeague() || (leagues.some(l => l.id === page) ? page : leagues[0].id);
      if (leagueSel.value !== v) leagueSel.value = v;
    }
    undoBtn.style.display = undoStack.length ? '' : 'none';
    if (!data) return;
    const scroll = list.scrollTop;
    const ctx = { w, live: liveApi() ? liveApi().status() : null };
    list.textContent = '';
    for (const f of data.folders) list.append(folderView(f, 0, ctx));
    list.scrollTop = scroll;
  }
  function folderView(f, depth, ctx) {
    const box = el('div', 'pmf-bm-folder');
    const fh = el('div', 'pmf-bm-fhead');
    fh.style.setProperty('--d', String(depth));
    rowEvents(fh, f.k);
    const caret = tip(el('span', 'pmf-bm-caret' + (f.open ? ' pmf-open' : '')), f.open ? 'Collapse' : 'Expand');
    caret.append(svgIcon('chev'));
    const running = (!!ctx.live && ctx.live.key === f.k) || liveElsewhere(f.k);
    const bolt = tip(button('', 'pmf-bm-bolt' + (running ? ' pmf-on' : ''), () => toggleLive(f.k)),
      running ? 'Stop the multi live search' : 'Live search everything in this folder, in a new tab');
    bolt.append(liveIcon());
    bolt.disabled = !running && !liveItems(f).length;
    const sweeping = sweeps.has(f.k), age = folderAge(f);
    const ageEl = el('span', 'pmf-bm-ago', age ? agoText(age) : '');
    if (age) ageEl.dataset.t = String(age);
    const sweep = tip(button('', 'pmf-bm-sweep' + (sweeping ? ' pmf-on' : ''), () => toggleSweep(f.k)),
      sweeping ? 'Stop checking prices' : 'Check the prices of everything in this folder, one every 20 s');
    sweep.append(svgIcon('refresh'));
    sweep.disabled = !sweeping && !liveItems(f).length;
    fh.append(caret, el('span', 'pmf-bm-fname', f.n), ageEl, sweep, bolt);
    const acts = el('span', 'pmf-bm-acts');
    const add = act('add', 'Save the search on the page here', () => addCurrent(f.k));
    add.disabled = saveBtn.disabled;
    const sub = act('sub', 'New folder inside', () => addFolder(f.k));
    sub.disabled = depth + 2 > MAX_DEPTH;
    acts.append(add, sub);
    fh.append(acts);
    fh.addEventListener('click', () => { const o = byKey(f.k); if (isFolder(o)) { o.open = !o.open; commit(); } });
    box.append(fh);
    if (f.open) for (const x of f.items) box.append(isFolder(x) ? folderView(x, depth + 1, ctx) : itemView(x, depth, ctx));
    return box;
  }
  function itemView(b, depth, ctx) {
    const { w, live } = ctx;
    const cur = isCurrent(b, w);
    const row = el('div', 'pmf-bm-item' + (cur ? ' pmf-bm-cur' : ''));
    row.style.setProperty('--d', String(depth));
    rowEvents(row, b.k);
    const ls = live && live.items[b.k];
    if (ls) {
      if (ls.c != null) row.setAttribute('data-pmf-c', String(ls.c));
      if (ls.s !== 'on') row.classList.add(ls.s === 'off' ? 'pmf-lo' : 'pmf-lw');
    }
    const pic = el('span', 'pmf-bm-ico');
    if (b.ic) {
      const img = el('img');
      img.src = b.ic;
      img.alt = '';
      img.draggable = false;
      img.addEventListener('error', () => img.remove());
      pic.append(img);
    }
    const a = el('a', 'pmf-bm-title', b.t);
    a.href = href(b);
    a.draggable = false;
    row.append(pic, a);
    if (b.type === 'search') row.append(priceChip(b));
    if (b.type === 'search') {
      // max price for live search: click the number to edit it, the icon to switch divines / exalts
      const on = b.mp > 0, u = unitOf(b);
      const chip = el('span', 'pmf-bm-mp' + (on ? ' pmf-on' : ''));
      const val = tip(button('', 'pmf-bm-mpv', () => editPrice(row, b.k)),
        on ? 'Max price for live search, click to change' : 'No max price for live search, click to set one');
      val.append(num('\u2264' + (on ? b.mp : 0)));
      const turn = back => { const o = byKey(b.k); if (o) { setUnit(o, stepUnit(unitOf(o), back)); commit(); } };
      const unit = tip(button('', 'pmf-bm-mpu', () => turn(false)), unitTip(u));
      unit.dataset.u = u;
      unit.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); turn(true); });
      unit.append(unitIcon(u));
      chip.append(val, unit);
      row.append(chip);
    }
    const ra = el('span', 'pmf-bm-acts');
    if (b.type === 'search') {
      const running = (!!ctx.live && ctx.live.key === b.k) || liveElsewhere(b.k);
      const lv = tip(button('', 'pmf-bm-rlive' + (running ? ' pmf-on' : ''), () => toggleLive(b.k)),
        running ? 'Stop the live search' : 'Live search this, in a new tab');
      lv.append(liveIcon());
      ra.append(lv);
    }
    const upd = act('upd', 'Replace with the search on the page', () => update(b.k));
    upd.disabled = !(w && w.id) || cur;
    ra.append(upd);
    row.append(ra);
    return row;
  }
  function later() { if (dirty && !editing && !drag && !pressed) { dirty = false; render(); } }
  // F2 renames the bookmark or folder under the mouse, else the bookmark of the search on the page
  function onKey(ev) {
    if (ev.key === 'Escape' && press && press.mode) { ev.preventDefault(); ev.stopPropagation(); cancelPress(true); return; }
    if (pick) { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeExport(); } return; }
    if (ev.key !== 'F2' || ev.repeat || editing || !panel || ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return;
    const a = document.activeElement, typing = !!a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
    const n = panel.querySelector('.pmf-bm-item:hover, .pmf-bm-fhead:hover') || (typing ? null : panel.querySelector('.pmf-bm-cur'));
    if (!n || !n.dataset.k) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (n.classList.contains('pmf-bm-fhead')) rename(n.querySelector('.pmf-bm-fname'), n.dataset.k, 'n');
    else rename(n.querySelector('.pmf-bm-title'), n.dataset.k, 't');
  }
  function refresh() { if (editing || drag || pressed) dirty = true; else render(); }
  let tick = 0;
  function onChange() {
    if (tick) return;
    tick = setTimeout(() => {
      tick = 0;
      if (location.pathname !== lastPath) { lastPath = location.pathname; if (!editing) render(); }
      fillIcons();
    }, 100);
  }

  function init() {
    const root = document.querySelector('#trade');
    const app = root && root.__vue_app__;
    const inst = root && root._vnode && root._vnode.component;
    // the site's static data: on the root component until the site update of 2026-12-07, now provided by the app
    const st = (inst && inst.proxy && inst.proxy.static_) || (app && app._context && app._context.provides && app._context.provides.static_);
    if (!app || !st) return false;
    store = app.config.globalProperties.$store;
    findLabels((st.__v_raw || st).propertyFilters);
    exFlat = (st.__v_raw || st).exchangeDataFlat || null;
    const ls = (st.__v_raw || st).leagues, realm = (st.__v_raw || st).realm || 'poe2';
    leagues = (Array.isArray(ls) ? ls : [])
      .filter(l => l && typeof l.id === 'string' && l.id && (!l.realm || l.realm === realm))
      .map(l => ({ id: l.id, text: String(l.text || l.id).replace(/^PoE ?2 - /i, '') }));
    buildPanel();
    lastPath = location.pathname;
    render();
    document.dispatchEvent(new Event('pmf-bm-load'));
    new MutationObserver(muts => {
      if (muts.some(m => !(panel.contains(m.target)))) onChange();
    }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('popstate', onChange);
    panel.addEventListener('mousedown', () => { pressed = true; hideTip(); }, true);
    panel.addEventListener('click', ev => { if (swallow) { swallow = false; ev.preventDefault(); ev.stopPropagation(); } }, true);
    panel.addEventListener('mouseover', onOver);
    panel.addEventListener('mouseout', onOut);
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
    document.addEventListener('mouseup', () => setTimeout(() => { pressed = false; later(); }, 0), true);
    window.addEventListener('blur', () => { pressed = false; hideTip(); cancelPress(); later(); });
    // no mouseup comes after a drag
    document.addEventListener('dragstart', () => { pressed = false; }, true);
    document.addEventListener('dragend', () => setTimeout(() => { pressed = false; later(); }, 0), true);
    document.addEventListener('pmf-live-sync', syncLive);
    document.addEventListener('pmf-live', refresh);
    document.addEventListener('keydown', onKey, true);
    setInterval(() => {
      for (const e of document.querySelectorAll('.pmf-bm-ago[data-t]')) { const s = agoText(Number(e.dataset.t)); if (e.textContent !== s) e.textContent = s; }
    }, 20000);
    window.__pmfBookmarks = { curIcon, num }; // for the live band (band.js)
    return true;
  }

  (function wait(n) {
    if (init() || n > 200) return;
    setTimeout(() => wait(n + 1), 150);
  })(0);
})();
