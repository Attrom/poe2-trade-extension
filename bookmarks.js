// Search bookmarks: folders of saved trade2 searches in a side panel. Stored in chrome.storage.local via bridge.js.
(() => {
  'use strict';
  if (window.__pmfBookmarks) return;
  window.__pmfBookmarks = true;

  const ID_RE = /^[A-Za-z0-9_-]+$/, LG_RE = /^[A-Za-z0-9%_.~!*'()-]+$/;
  const uid = () => Math.random().toString(36).slice(2, 10);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // { v: 1, folders: [{ k, n, open, items: [{ k, t, type, id, lg, mp?, mpOn?, mu?, pc? }] }] }
  // mp: max price for live search, in divines, or in exalts when mu is 'ex'; pc: last price check, see cleanPc
  let data = null;
  const DIV_IMG = 'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lNb2RWYWx1ZXMiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/2986e220b3/CurrencyModValues.png';
  const EX_IMG = 'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lBZGRNb2RUb1JhcmUiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/ad7c366789/CurrencyAddModToRare.png';
  const checks = new Map(); // bookmark key -> { run: true } while its price check runs, { msg } for a moment after it fails
  let panel = null, list = null, saveBtn = null, undoBtn = null, editing = false, drag = null, lastPath = '';
  let pressed = false, dirty = false; // a live update waits while a button is pressed or something is dragged
  let lastUnit = 'div'; // unit of the last max price set, for the next new one
  const undoStack = []; // JSON snapshots taken before each change, newest last
  let base = null, baseSig = null; // snapshot of the data as last saved or loaded
  let store = null, labels = {};

  /* ---------- data ---------- */
  function clean(d) {
    if (!d || !Array.isArray(d.folders)) return null;
    const folders = [];
    for (const f of d.folders) {
      if (!f || !Array.isArray(f.items)) continue;
      const items = [];
      for (const b of f.items) {
        if (!b || !ID_RE.test(String(b.id)) || !LG_RE.test(String(b.lg))) continue;
        const it = { k: String(b.k || uid()), t: String(b.t || 'Search'), type: b.type === 'exchange' ? 'exchange' : 'search', id: String(b.id), lg: String(b.lg) };
        const mp = price(b.mp);
        if (mp) { it.mp = mp; it.mpOn = !!b.mpOn; if (b.mu === 'ex') it.mu = 'ex'; }
        const pc = it.type === 'search' && cleanPc(b.pc);
        if (pc) it.pc = pc;
        items.push(it);
      }
      folders.push({ k: String(f.k || uid()), n: String(f.n || 'Folder'), open: f.open !== false, items });
    }
    return { v: 1, folders };
  }
  const fresh = () => ({ v: 1, folders: [{ k: uid(), n: 'Bookmarks', open: true, items: [] }] });
  function price(v) {
    const n = Math.round(Number(String(v == null ? '' : v).trim().replace(',', '.')) * 100) / 100;
    return n > 0 && n <= 1e6 ? n : 0;
  }
  // price check: average of the cheapest listings in divines (d) and exalts (e), how many (n, 0 = none listed),
  // when (t), and those listings' prices (l: [[amount, currency]])
  function cleanPc(p) {
    if (!p || typeof p !== 'object') return null;
    const t = Number(p.t), n = Number(p.n);
    if (!(t > 0) || !Number.isInteger(n) || n < 0 || n > 10) return null;
    const val = v => (v != null && Number(v) >= 0 && Number(v) < 1e9 ? Number(v) : null);
    const d = val(p.d);
    if (n && d === null) return null;
    const l = (Array.isArray(p.l) ? p.l : [])
      .filter(x => Array.isArray(x) && Number(x[0]) > 0 && Number(x[0]) < 1e9 && /^[a-z0-9-]{1,60}$/.test(String(x[1])))
      .slice(0, 10).map(x => [Number(x[0]), String(x[1])]);
    return { d: n ? d : null, e: n ? val(p.e) : null, n, t, l };
  }

  document.addEventListener('pmf-bm-data', ev => {
    let d = null;
    try { d = clean(JSON.parse(ev.detail)); } catch (e) { /* keep current */ }
    // echo of our own save: storage hands it back with keys reordered, so compare normalized copies
    if (d && data && JSON.stringify(d) === JSON.stringify(clean(data))) return;
    data = d || data || fresh();
    snap();
    if (!editing) render();
    syncLive();
  });
  function save() {
    document.dispatchEvent(new CustomEvent('pmf-bm-save', { detail: JSON.stringify(data) }));
  }
  // folder collapse/expand and price checks are not changes worth undoing
  const sig = d => JSON.stringify(d, (k, v) => (k === 'open' || k === 'pc' ? undefined : v));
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
      const open = new Map(data.folders.map(f => [f.k, f.open])), now = new Map();
      for (const f of data.folders) for (const b of f.items) now.set(b.k, b);
      data = clean(JSON.parse(prev)) || data;
      for (const f of data.folders) {
        if (open.has(f.k)) f.open = open.get(f.k);
        for (const b of f.items) { // keep the latest price check of the same search
          const c = now.get(b.k);
          if (!c || c.id !== b.id) continue;
          if (c.pc) b.pc = c.pc; else delete b.pc;
        }
      }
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
  const href = b => {
    const w = where();
    return '/trade2/' + b.type + '/poe2/' + ((w && w.lg) || b.lg) + '/' + b.id;
  };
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
  function findLabels(o, depth = 0) {
    if (!o || typeof o !== 'object' || depth > 8) return;
    if (o.id === 'category' && o.option && Array.isArray(o.option.options)) { for (const x of o.option.options) if (x.id) labels[x.id] = x.text; return; }
    for (const v of Array.isArray(o) ? o : Object.values(o)) findLabels(v, depth + 1);
  }

  /* ---------- actions ---------- */
  function addCurrent(folder) {
    const w = where();
    if (!w || !w.id || !data) return;
    if (!folder) { if (!data.folders.length) data.folders.push(fresh().folders[0]); folder = data.folders[0]; }
    const b = { k: uid(), t: defaultTitle(), type: w.type, id: w.id, lg: w.lg };
    folder.items.push(b);
    folder.open = true;
    commit();
    rename(list.querySelector('[data-k="' + b.k + '"] .pmf-bm-title'), b.k, 't', true);
  }
  function addFolder() {
    if (!data) return;
    const f = { k: uid(), n: 'New folder', open: true, items: [] };
    data.folders.push(f);
    commit();
    rename(list.querySelector('[data-k="' + f.k + '"] .pmf-bm-fname'), f.k, 'n', true);
  }
  // folder or bookmark by key, looked up in the current data (it can be replaced by a storage update mid-edit)
  function byKey(k) {
    for (const f of (data && data.folders) || []) {
      if (f.k === k) return f;
      for (const b of f.items) if (b.k === k) return b;
    }
    return null;
  }
  function rename(target, k, field, merge) {
    if (!target) return;
    editing = true;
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
  // max price: the number and, on the button next to it, its unit (divines or exalts); Enter sets it and turns it
  // on, an empty box removes it
  function editPrice(row, k) {
    const b = byKey(k);
    if (!row || !b) return;
    editing = true;
    const box = el('span', 'pmf-bm-mpbox');
    const input = el('input', 'pmf-bm-edit pmf-bm-mpedit');
    input.inputMode = 'decimal';
    input.value = b.mp ? String(b.mp) : '';
    let unit = b.mp ? (b.mu === 'ex' ? 'ex' : 'div') : lastUnit;
    const tog = el('button', 'pmf-bm-btn pmf-bm-unit');
    tog.type = 'button';
    const show = () => { tog.textContent = ''; tog.dataset.u = unit; tog.append(icon(unit === 'ex' ? EX_IMG : DIV_IMG, unit)); };
    show();
    tog.addEventListener('mousedown', ev => { ev.preventDefault(); ev.stopPropagation(); }); // the box keeps the focus
    tog.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); unit = unit === 'ex' ? 'div' : 'ex'; show(); input.focus(); });
    box.append(input, tog);
    const chip = row.querySelector('.pmf-bm-mp');
    if (chip) chip.replaceWith(box); else (row.querySelector('.pmf-bm-pc') || row.querySelector('.pmf-bm-title')).after(box);
    input.focus();
    input.select();
    wire(input, (ok, how) => {
      const o = ok && byKey(k);
      if (o) {
        const v = input.value.trim(), mp = price(v), was = o.mu === 'ex' ? 'ex' : 'div';
        if (!v) { delete o.mp; delete o.mpOn; delete o.mu; }
        else if (mp && (mp !== o.mp || unit !== was || how === 'enter')) {
          o.mp = mp;
          o.mpOn = true;
          if (unit === 'ex') o.mu = 'ex'; else delete o.mu;
          lastUnit = unit;
        }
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
    const at = data && locate(k);
    if (!at) return;
    if (at.ii < 0) data.folders.splice(at.fi, 1);
    else data.folders[at.fi].items.splice(at.ii, 1);
    commit();
  }
  function exportData() {
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = 'poe2-trade-bookmarks.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function importData(file) {
    file.text().then(txt => {
      const d = clean(JSON.parse(txt));
      if (!d || !data) return;
      for (const f of d.folders) if (!data.folders.some(x => x.k === f.k)) data.folders.push(f);
      commit();
    }).catch(() => { /* not a bookmarks file */ });
  }

  /* ---------- live search ---------- */
  const liveApi = () => window.__pmfLive;
  const liveItems = f => f.items.filter(b => b.type === 'search');
  const liveLg = b => { const w = where(); return (w && w.lg) || b.lg; };
  const plain = b => ({ k: b.k, id: b.id, mp: b.mp, mpOn: b.mpOn, mu: b.mu });
  // a folder's searches as one multi live search in this tab; again to stop it
  function toggleLive(f) {
    const L = liveApi(), st = L && L.status();
    if (!L || (st && st.pending)) return;
    if (st && st.key === f.k) { L.stop(); return; }
    const items = liveItems(f);
    if (items.length) L.launch(items.map(plain), liveLg(items[0]), f.k);
  }
  // changes to the running folder (max price, added, removed) apply to its live search
  function syncLive() {
    const L = liveApi(), st = L && L.status();
    if (!st || st.pending || !data) return;
    const f = data.folders.find(x => x.k === st.key);
    L.sync(f ? liveItems(f).map(plain) : [], st.key);
  }
  // the page's search to store in a bookmark: as it is, but without the max price written in for live
  function update(k) {
    const c = where(), b0 = byKey(k), L = liveApi();
    if (!c || !c.id || !b0) return;
    const was = plain(b0);
    Promise.resolve(c.type === 'search' && b0.type === 'search' && b0.mp && L ? L.uncap(c.id, was, c.lg) : c.id).then(id => {
      const b = byKey(k);
      if (!b || !ID_RE.test(String(id))) return;
      if (b.id !== String(id)) delete b.pc;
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
  function checkPrice(k) {
    const b = byKey(k), L = liveApi();
    if (!b || b.type !== 'search' || !L || !L.price || (checks.get(k) || {}).run) return;
    const id = b.id, mark = { run: true };
    checks.set(k, mark);
    refresh();
    L.price(id, liveLg(b)).then(res => {
      if (checks.get(k) !== mark) return;
      checks.delete(k);
      const o = byKey(k);
      if (!o || o.id !== id) { refresh(); return; } // removed, or now another search
      if (res && !res.wait && !res.err) {
        const pc = cleanPc({ d: res.d, e: res.e, n: res.n, l: res.l, t: Date.now() });
        if (pc) {
          o.pc = pc;
          snap(); // not an undo step
          save();
          refresh();
          return;
        }
      }
      const fail = { msg: res && res.wait > 0 ? waitText(res.wait) : '!' };
      checks.set(k, fail);
      refresh();
      setTimeout(() => { if (checks.get(k) === fail) { checks.delete(k); refresh(); } }, 3000);
    });
  }
  const waitText = ms => { const s = Math.ceil(ms / 1000); return s < 120 ? s + 's' : Math.ceil(s / 60) + 'm'; };
  const short = v => String(v >= 1000 ? Math.round(v) : Number(v.toPrecision(3)));
  const CUR = { divine: 'div', exalted: 'ex', chaos: 'c' };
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
  // multi live search: a broadcast sign ((•)), its waves pulse while it runs
  function liveIcon() {
    const NS = 'http://www.w3.org/2000/svg';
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
      chip.textContent = st.run ? '\u2026' : st.msg;
      chip.classList.add(st.run ? 'pmf-run' : 'pmf-bad');
    } else if (!pc) {
      chip.classList.add('pmf-none');
      chip.append(icon(DIV_IMG, 'div'));
    } else {
      if (!pc.n) chip.textContent = '\u2013';
      else {
        const ex = pc.d < 1 && pc.e > 0;
        chip.textContent = short(ex ? pc.e : pc.d);
        chip.append(icon(ex ? EX_IMG : DIV_IMG, ex ? 'ex' : 'div'));
      }
      chip.title = pc.l.map(x => short(x[0]) + ' ' + (CUR[x[1]] || x[1])).concat(ago(pc.t)).join(' \u00b7 ');
    }
    return chip;
  }

  /* ---------- drag and drop ---------- */
  function locate(k) {
    for (let fi = 0; fi < data.folders.length; fi++) {
      const f = data.folders[fi];
      if (f.k === k) return { fi, ii: -1 };
      const ii = f.items.findIndex(b => b.k === k);
      if (ii >= 0) return { fi, ii };
    }
    return null;
  }
  function dropOn(targetK) {
    if (!drag || drag === targetK) return;
    const src = locate(drag), dst = targetK ? locate(targetK) : null;
    if (!src) return;
    if (src.ii < 0) { // folder: move before the target's folder, or to the end
      if (dst && dst.fi === src.fi) return;
      const target = dst ? data.folders[dst.fi] : null;
      const [f] = data.folders.splice(src.fi, 1);
      data.folders.splice(target ? data.folders.indexOf(target) : data.folders.length, 0, f);
    } else if (dst) { // bookmark: before a bookmark, or at the end of a folder
      const [b] = data.folders[src.fi].items.splice(src.ii, 1);
      const items = data.folders[dst.fi].items;
      let at = dst.ii < 0 ? items.length : dst.ii - (src.fi === dst.fi && src.ii < dst.ii ? 1 : 0);
      items.splice(at, 0, b);
      data.folders[dst.fi].open = true;
    } else return;
    commit();
  }
  function draggable(node, k) {
    node.draggable = true;
    node.dataset.k = k;
    node.addEventListener('dragstart', ev => { drag = k; ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', k); ev.stopPropagation(); });
    node.addEventListener('dragend', () => { drag = null; list && list.querySelectorAll('.pmf-over').forEach(n => n.classList.remove('pmf-over')); later(); });
    node.addEventListener('dragover', ev => { if (!drag) return; ev.preventDefault(); ev.stopPropagation(); node.classList.add('pmf-over'); });
    node.addEventListener('dragleave', () => node.classList.remove('pmf-over'));
    node.addEventListener('drop', ev => { ev.preventDefault(); ev.stopPropagation(); node.classList.remove('pmf-over'); dropOn(k); });
  }

  /* ---------- view ---------- */
  function button(text, cls, fn) {
    const b = el('button', 'pmf-bm-btn' + (cls ? ' ' + cls : ''), text);
    b.type = 'button';
    b.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); fn(b); });
    return b;
  }
  function buildPanel() {
    panel = el('div', 'pmf-bm');
    const head = el('div', 'pmf-bm-head');
    saveBtn = button('Save search', 'pmf-bm-main', () => addCurrent(null));
    undoBtn = button('Undo', '', undo);
    head.append(saveBtn, button('New folder', '', addFolder), undoBtn);
    list = el('div', 'pmf-bm-list');
    list.addEventListener('dragover', ev => { if (drag) ev.preventDefault(); });
    list.addEventListener('drop', ev => { ev.preventDefault(); const s = drag && locate(drag); if (s && s.ii < 0) dropOn(null); });
    const foot = el('div', 'pmf-bm-foot');
    const file = el('input', 'pmf-bm-file');
    file.type = 'file';
    file.accept = '.json,application/json';
    file.hidden = true;
    file.addEventListener('change', () => { if (file.files[0]) importData(file.files[0]); file.value = ''; });
    foot.append(button('Export', '', exportData), button('Import', '', () => file.click()), file);
    panel.append(head, list, foot);
    document.body.appendChild(panel);
  }
  function render() {
    if (!panel) return;
    const w = where();
    saveBtn.disabled = !(w && w.id && data);
    undoBtn.style.display = undoStack.length ? '' : 'none';
    if (!data) return;
    const scroll = list.scrollTop;
    const live = liveApi() ? liveApi().status() : null;
    list.textContent = '';
    for (const f of data.folders) {
      const box = el('div', 'pmf-bm-folder');
      const fh = el('div', 'pmf-bm-fhead');
      draggable(fh, f.k);
      const running = !!live && live.key === f.k;
      const bolt = button('', 'pmf-bm-bolt' + (running ? ' pmf-on' : ''), () => toggleLive(f));
      bolt.append(liveIcon());
      bolt.disabled = !running && !liveItems(f).length;
      fh.append(el('span', 'pmf-bm-caret', f.open ? '▾' : '▸'), el('span', 'pmf-bm-fname', f.n), el('span', 'pmf-bm-count', String(f.items.length)), bolt);
      const acts = el('span', 'pmf-bm-acts');
      acts.append(
        button('+', '', () => addCurrent(f)),
        button('✕', 'pmf-bm-del', () => remove(f.k)));
      acts.firstChild.disabled = saveBtn.disabled;
      fh.append(acts);
      fh.addEventListener('click', () => { f.open = !f.open; commit(); });
      box.append(fh);
      if (f.open) for (const b of f.items) {
        const cur = isCurrent(b, w);
        const row = el('div', 'pmf-bm-item' + (cur ? ' pmf-bm-cur' : ''));
        draggable(row, b.k);
        const ls = live && live.items[b.k];
        if (ls) {
          if (ls.c != null) row.setAttribute('data-pmf-c', String(ls.c));
          if (ls.s !== 'on') row.classList.add(ls.s === 'off' ? 'pmf-lo' : 'pmf-lw');
        }
        const a = el('a', 'pmf-bm-title', b.t);
        a.href = href(b);
        a.draggable = false;
        row.append(a);
        if (b.type === 'search') row.append(priceChip(b));
        if (b.type === 'search' && b.mp) {
          // the number turns it on or off, the icon switches divines / exalts
          const chip = el('span', 'pmf-bm-mp' + (b.mpOn ? ' pmf-on' : ''));
          const unit = button('', 'pmf-bm-mpu', () => {
            if (b.mu === 'ex') delete b.mu; else b.mu = 'ex';
            lastUnit = b.mu === 'ex' ? 'ex' : 'div';
            commit();
          });
          unit.append(b.mu === 'ex' ? icon(EX_IMG, 'ex') : icon(DIV_IMG, 'div'));
          chip.append(button('\u2264' + b.mp, 'pmf-bm-mpv', () => { b.mpOn = !b.mpOn; commit(); }), unit);
          row.append(chip);
        }
        const ra = el('span', 'pmf-bm-acts');
        const upd = button('⟳', '', () => update(b.k));
        upd.disabled = !(w && w.id) || cur;
        ra.append(upd);
        if (b.type === 'search') ra.append(button('\u2264', '', () => editPrice(row, b.k)));
        ra.append(
          button('✕', 'pmf-bm-del', () => remove(b.k)));
        row.append(ra);
        box.append(row);
      }
      list.append(box);
    }
    list.scrollTop = scroll;
  }
  function later() { if (dirty && !editing && !drag && !pressed) { dirty = false; render(); } }
  // F2 renames the bookmark or folder under the mouse, else the bookmark of the search on the page
  function onKey(ev) {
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
    }, 100);
  }

  function init() {
    const root = document.querySelector('#trade');
    const app = root && root.__vue_app__;
    const inst = root && root._vnode && root._vnode.component;
    const st = inst && inst.proxy && inst.proxy.static_;
    if (!app || !st) return false;
    store = app.config.globalProperties.$store;
    findLabels((st.__v_raw || st).propertyFilters);
    buildPanel();
    lastPath = location.pathname;
    render();
    document.dispatchEvent(new Event('pmf-bm-load'));
    new MutationObserver(muts => {
      if (muts.some(m => !(panel.contains(m.target)))) onChange();
    }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('popstate', onChange);
    panel.addEventListener('mousedown', () => { pressed = true; }, true);
    document.addEventListener('mouseup', () => setTimeout(() => { pressed = false; later(); }, 0), true);
    window.addEventListener('blur', () => { pressed = false; later(); });
    // no mouseup comes after a drag
    document.addEventListener('dragstart', () => { pressed = false; }, true);
    document.addEventListener('dragend', () => setTimeout(() => { pressed = false; later(); }, 0), true);
    document.addEventListener('pmf-live-sync', syncLive);
    document.addEventListener('pmf-live', refresh);
    document.addEventListener('keydown', onKey, true);
    return true;
  }

  (function wait(n) {
    if (init() || n > 200) return;
    setTimeout(() => wait(n + 1), 150);
  })(0);
})();
