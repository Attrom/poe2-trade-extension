// Search bookmarks: folders of saved trade2 searches in a side panel. Stored in chrome.storage.local via bridge.js.
(() => {
  'use strict';
  if (window.__pmfBookmarks) return;
  window.__pmfBookmarks = true;

  const ID_RE = /^[A-Za-z0-9_-]+$/, LG_RE = /^[A-Za-z0-9%_.~!*'()-]+$/;
  const uid = () => Math.random().toString(36).slice(2, 10);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  let data = null; // { v: 1, folders: [{ k, n, open, items: [{ k, t, type, id, lg, done }] }] }
  let panel = null, list = null, saveBtn = null, undoBtn = null, editing = false, drag = null, lastPath = '';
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
        items.push({ k: String(b.k || uid()), t: String(b.t || 'Search'), type: b.type === 'exchange' ? 'exchange' : 'search', id: String(b.id), lg: String(b.lg), done: !!b.done });
      }
      folders.push({ k: String(f.k || uid()), n: String(f.n || 'Folder'), open: f.open !== false, items });
    }
    return { v: 1, folders };
  }
  const fresh = () => ({ v: 1, folders: [{ k: uid(), n: 'Bookmarks', open: true, items: [] }] });

  document.addEventListener('pmf-bm-data', ev => {
    let d = null;
    try { d = clean(JSON.parse(ev.detail)); } catch (e) { /* keep current */ }
    // echo of our own save: storage hands it back with keys reordered, so compare normalized copies
    if (d && data && JSON.stringify(d) === JSON.stringify(clean(data))) return;
    data = d || data || fresh();
    snap();
    if (!editing) render();
  });
  function save() {
    document.dispatchEvent(new CustomEvent('pmf-bm-save', { detail: JSON.stringify(data) }));
  }
  // folder collapse/expand is not a change worth undoing
  const sig = d => JSON.stringify(d, (k, v) => (k === 'open' ? undefined : v));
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
  }
  function undo() {
    const prev = undoStack.pop();
    if (prev && data) {
      const open = new Map(data.folders.map(f => [f.k, f.open]));
      data = clean(JSON.parse(prev)) || data;
      for (const f of data.folders) if (open.has(f.k)) f.open = open.get(f.k);
      snap();
      save();
    }
    render();
  }

  /* ---------- page state ---------- */
  function where() {
    const m = location.pathname.match(/^\/trade2\/(search|exchange)\/poe2\/([^/]+)(?:\/([^/]+))?/);
    if (!m) return null;
    const id = m[3] && m[3] !== 'live' && ID_RE.test(m[3]) ? m[3] : null;
    return { type: m[1], lg: m[2], id };
  }
  const href = (b, live) => {
    const w = where();
    return '/trade2/' + b.type + '/poe2/' + ((w && w.lg) || b.lg) + '/' + b.id + (live ? '/live' : '');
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
    const b = { k: uid(), t: defaultTitle(), type: w.type, id: w.id, lg: w.lg, done: false };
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
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      editing = false;
      const v = input.value.trim();
      const o = ok && v && byKey(k);
      if (o) o[field] = v;
      commit(merge);
    };
    input.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') finish(true);
      else if (ev.key === 'Escape') finish(false);
      ev.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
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
    node.addEventListener('dragend', () => { drag = null; list && list.querySelectorAll('.pmf-over').forEach(n => n.classList.remove('pmf-over')); });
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
    list.textContent = '';
    for (const f of data.folders) {
      const box = el('div', 'pmf-bm-folder');
      const fh = el('div', 'pmf-bm-fhead');
      draggable(fh, f.k);
      fh.append(el('span', 'pmf-bm-caret', f.open ? '▾' : '▸'), el('span', 'pmf-bm-fname', f.n), el('span', 'pmf-bm-count', String(f.items.length)));
      const acts = el('span', 'pmf-bm-acts');
      acts.append(
        button('+', '', () => addCurrent(f)),
        button('✎', '', () => rename(fh.querySelector('.pmf-bm-fname'), f.k, 'n')),
        button('✕', 'pmf-bm-del', () => remove(f.k)));
      acts.firstChild.disabled = saveBtn.disabled;
      fh.append(acts);
      fh.addEventListener('click', () => { f.open = !f.open; commit(); });
      box.append(fh);
      if (f.open) for (const b of f.items) {
        const row = el('div', 'pmf-bm-item' + (b.done ? ' pmf-bm-done' : '') + (w && w.id === b.id && w.type === b.type ? ' pmf-bm-cur' : ''));
        draggable(row, b.k);
        const a = el('a', 'pmf-bm-title', b.t);
        a.href = href(b, false);
        a.draggable = false;
        row.append(a);
        if (b.type === 'search') { const l = el('a', 'pmf-bm-live', 'live'); l.href = href(b, true); l.draggable = false; row.append(l); }
        const ra = el('span', 'pmf-bm-acts');
        const upd = button('⟳', '', () => { const c = where(); if (c && c.id) { b.id = c.id; b.type = c.type; b.lg = c.lg; commit(); } });
        upd.disabled = !(w && w.id) || (w.id === b.id && w.type === b.type);
        ra.append(upd,
          button('✎', '', () => rename(row.querySelector('.pmf-bm-title'), b.k, 't')),
          button('✓', b.done ? 'pmf-on' : '', () => { b.done = !b.done; commit(); }),
          button('✕', 'pmf-bm-del', () => remove(b.k)));
        row.append(ra);
        box.append(row);
      }
      list.append(box);
    }
    list.scrollTop = scroll;
  }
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
    return true;
  }

  (function wait(n) {
    if (init() || n > 200) return;
    setTimeout(() => wait(n + 1), 150);
  })(0);
})();
