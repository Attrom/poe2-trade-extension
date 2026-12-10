(() => {
  'use strict';
  if (window.__pmfMain) return; // another copy of the extension is already running on this page
  window.__pmfMain = true;
  const DATA = window.__PMF || { L: [], F: [], P: [], C: {}, B: {} };
  const KINDS = 'EDCR';
  const GROUP_PREFIX = 'pmf-';
  const GROUP_NAMES = ['Base Prefix', 'Base Suffix', 'Other Prefix', 'Other Suffix', 'Other'];

  const PARENTS = {
    'weapon': k => k.startsWith('weapon.'),
    'weapon.onemelee': k => ['weapon.claw', 'weapon.dagger', 'weapon.onesword', 'weapon.oneaxe', 'weapon.onemace', 'weapon.spear', 'weapon.flail'].includes(k),
    'weapon.twomelee': k => ['weapon.twosword', 'weapon.twoaxe', 'weapon.twomace', 'weapon.warstaff', 'weapon.talisman'].includes(k),
    'weapon.ranged': k => ['weapon.bow', 'weapon.crossbow'].includes(k),
    'weapon.caster': k => ['weapon.wand', 'weapon.sceptre', 'weapon.staff'].includes(k),
    'armour': k => k.startsWith('armour.'),
    'accessory': k => k.startsWith('accessory.'),
    'flask': k => k.startsWith('flask.'),
    'map': k => k.startsWith('map.'),
  };

  const TYPES = {
    E: ['explicit', 'sanctum'],
    D: ['desecrated', 'explicit'],
    C: ['enchant', 'implicit', 'explicit'],
    R: ['augment', 'explicit'],
  };
  const isOurs = g => typeof g.id === 'string' && g.id.startsWith(GROUP_PREFIX);

  const norm = t => t.toLowerCase()
    .replace(/\s*\(local\)\s*$/, '')
    .replace(/\d+(\.\d+)?/g, '#')
    .replace(/\b(an?|one)\b/g, '#')
    .replace(/[+-]?#/g, '#')
    .replace(/\breduced\b/g, 'increased')
    .replace(/\bless\b/g, 'more')
    .replace(/\bfewer\b/g, 'more')
    .replace(/(\w{3,})s\b/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  let app, store, stats, index, labels = {}, lastKey;

  function findCategoryLabels(o, depth = 0) {
    if (!o || typeof o !== 'object' || depth > 8) return;
    if (o.id === 'category' && o.option && Array.isArray(o.option.options)) {
      for (const x of o.option.options) if (x.id) labels[x.id] = x.text;
      return;
    }
    for (const v of Array.isArray(o) ? o : Object.values(o)) findCategoryLabels(v, depth + 1);
  }

  function buildIndex() {
    index = new Map();
    for (const g of stats) {
      if (isOurs(g) || g.id === 'pseudo') continue;
      for (const e of g.entries) {
        const k = norm(e.text);
        let a = index.get(k);
        if (!a) index.set(k, a = []);
        a.push({ e, type: e.type || g.id, local: /\(local\)\s*$/i.test(e.text) });
      }
    }
  }

  // what the dropdown is built for: the selected base (or a unique's base) wins over the category
  function selection() {
    const cat = currentCategory();
    const p = store.state.persistent;
    const base = typeof p.type === 'string' ? p.type : null;
    if (base && DATA.B[base]) {
      const [pool, bcat] = DATA.B[base];
      return { key: 'b:' + base, cat: bcat, label: base, pools: [pool] };
    }
    if (!cat) return null;
    if (DATA.C[cat] != null) return { key: 'c:' + cat, cat, label: labels[cat] || cat, pools: [DATA.C[cat]] };
    const f = PARENTS[cat];
    if (!f) return null;
    const pools = [...new Set(Object.keys(DATA.C).filter(f).map(k => DATA.C[k]))];
    return pools.length ? { key: 'c:' + cat, cat, label: labels[cat] || cat, pools } : null;
  }

  function rowsFor(sel) {
    const seen = new Set(), out = [];
    for (const pi of sel.pools) {
      const f = DATA.P[pi][0];
      for (let i = 0; i < f.length; i += 3) {
        const key = f[i] + '|' + f[i + 1] + '|' + f[i + 2];
        if (seen.has(key)) continue;
        seen.add(key);
        out.push([DATA.L[f[i]], f[i + 1], KINDS[f[i + 2] & 3], f[i + 2] >> 2]);
      }
    }
    if (sel.pools.length > 1) out.sort((a, b) => a[1] - b[1]);
    return out;
  }

  // lf: 1 local stat, 0 global stat, 2 unknown (essence/rune lines without a game mod id)
  function wantsLocal(line, lf, cat) {
    if (lf === 1) return true;
    if (lf === 0) return false;
    if (/^weapon(\.|$)/.test(cat)) return true;
    return /^armour(\.|$)/.test(cat) && cat !== 'armour.quiver' && /armour|evasion|energy shield|block|ward/i.test(line);
  }

  function pick(line, kind, preferLocal) {
    const cands = index.get(norm(line));
    if (!cands) return [];
    for (const t of TYPES[kind]) {
      const m = cands.filter(c => c.type === t);
      if (!m.length) continue;
      const loc = m.filter(c => c.local), glob = m.filter(c => !c.local);
      return (preferLocal ? (loc.length ? loc : glob) : (glob.length ? glob : loc)).map(c => c.e);
    }
    return [];
  }

  function groupsFor(sel) {
    const rows = rowsFor(sel);
    if (!rows.length) return [];
    const groups = GROUP_NAMES.map(() => ({ entries: [], ids: new Set() }));
    for (const [line, gi, kind, lf] of rows) {
      const g = groups[gi];
      for (const e of pick(line, kind, wantsLocal(line, lf, sel.cat))) if (!g.ids.has(e.id)) { g.ids.add(e.id); g.entries.push(e); }
    }
    const name = sel.label;
    return groups
      .map((g, i) => ({ id: GROUP_PREFIX + i, label: name + ' \u00b7 ' + GROUP_NAMES[i], entries: g.entries }))
      .filter(g => g.entries.length);
  }

  function currentCategory() {
    const f = store.state.persistent.filters;
    return (f && f.type_filters && f.type_filters.filters && f.type_filters.filters.category &&
      f.type_filters.filters.category.option) || null;
  }

  function update() {
    const sel = selection();
    const key = sel ? sel.key : null;
    if (key === lastKey) return;
    lastKey = key;
    buildTierMap(sel);
    scheduleScan();
    for (let i = stats.length - 1; i >= 0; i--) if (isOurs(stats[i])) stats.splice(i, 1);
    if (!sel) return;
    stats.unshift(...groupsFor(sel));
  }

  function findComponent(el) {
    let hit = null;
    (function walk(v) {
      if (!v || hit) return;
      if (v.el === el && v.component) { hit = v.component; return; }
      if (v.component) return walk(v.component.subTree);
      if (Array.isArray(v.children)) v.children.forEach(walk);
      if (v.suspense) walk(v.suspense.activeBranch);
    })(app._container._vnode);
    return hit;
  }

  function refresh(el) {
    const c = findComponent(el);
    if (!c || !c.proxy || !('search' in c.proxy.$data)) return;
    const s = c.proxy.$data.search;
    c.proxy.$data.search = s + ' ';
    c.proxy.$data.search = s;
  }

  function onPointer(ev) {
    const t = ev.target;
    if (!t.closest) return;
    const el = t.closest('.filter-select-mutate');
    if (el) { update(); refresh(el); }
    if (t.closest('.search-select')) { updateItems(); syncItemOptions(); }
  }

  /* ---------- item search: normal bases of the selected category, highest required level first (gems: by name) ---------- */
  const ITEMS_ID = GROUP_PREFIX + 'items';
  let items = null, itemsGroup = null, lastItemsKey;
  const GEM_KINDS = { gem: 'asm', 'gem.activegem': 'a', 'gem.supportgem': 's', 'gem.metagem': 'm' };
  const GEM_LABELS = { gem: 'All Gems', 'gem.activegem': 'Skill Gems', 'gem.supportgem': 'Support Gems', 'gem.metagem': 'Meta Gems' };

  function updateItems() {
    if (!items) return;
    const cat = currentCategory();
    if (cat === lastItemsKey) return;
    lastItemsKey = cat;
    for (let i = items.length - 1; i >= 0; i--) if (items[i].id === ITEMS_ID) items.splice(i, 1);
    itemsGroup = null;
    const gk = GEM_KINDS[cat];
    if (gk) {
      // gem categories: the site's gems of that kind (skill / support / meta), by name; uncut gems have no kind
      const seen = new Set(), entries = [];
      for (const g of items) if (g.id === 'gem') for (const e of g.entries) {
        const k = DATA.G && DATA.G[e.type];
        if (!k || seen.has(e.type) || ![...k].some(c => gk.includes(c))) continue;
        seen.add(e.type); entries.push(e);
      }
      entries.sort((a, b) => (a.text || a.type).localeCompare(b.text || b.type));
      if (entries.length) {
        itemsGroup = { id: ITEMS_ID, label: GEM_LABELS[cat], entries };
        items.unshift(itemsGroup);
      }
    } else if (cat) {
      const inCat = PARENTS[cat] || (k => k === cat);
      const seen = new Set(), entries = [];
      for (const g of items) for (const e of g.entries) {
        if (e.name || (e.flags && e.flags.unique) || seen.has(e.type)) continue;
        const b = DATA.B[e.type];
        if (b && inCat(b[1])) { seen.add(e.type); entries.push(e); }
      }
      const lvl = t => (DATA.R && DATA.R[t]) || 0;
      entries.sort((a, b) => lvl(b.type) - lvl(a.type)); // stable: site order within a level
      if (entries.length) {
        itemsGroup = { id: ITEMS_ID, label: (labels[cat] || cat) + ' \u00b7 Bases', entries };
        items.unshift(itemsGroup);
      }
    }
    syncItemOptions();
  }

  // the rows of the bases group in the open item search dropdown get their own background: its header and the rows
  // up to the next group header (the dropdown has no group ids, only header rows with the group's label)
  let basesList = null;
  function markBases() {
    const ul = document.querySelector('.search-select .multiselect__content');
    if (!ul) return;
    if (ul !== basesList) { basesList = ul; new MutationObserver(markBases).observe(ul, { childList: true, subtree: true, characterData: true }); }
    const label = itemsGroup ? itemsGroup.label : null;
    let inGroup = false;
    for (const li of ul.children) {
      const head = li.querySelector('.multiselect__option--disabled');
      if (head) inGroup = !!label && head.textContent.trim() === label;
      li.classList.toggle('pmf-base-head', !!head && inGroup);
      li.classList.toggle('pmf-base', !head && inGroup);
    }
  }

  // the item search keeps a cached copy of the group list; put the group there too
  function syncItemOptions() {
    const el = document.querySelector('.search-select');
    const c = el && findComponent(el);
    const opts = c && c.props && c.props.options;
    if (!Array.isArray(opts)) return;
    let changed = false;
    for (let i = opts.length - 1; i >= 0; i--) if (opts[i] && opts[i].id === ITEMS_ID && opts[i] !== itemsGroup) { opts.splice(i, 1); changed = true; }
    if (itemsGroup && !opts.includes(itemsGroup)) {
      let at = opts.indexOf(items.find(g => g !== itemsGroup));
      if (at < 0) at = 0;
      opts.splice(at, 0, itemsGroup);
      changed = true;
    }
    if (changed) refresh(el);
  }


  /* ---------- tiers ---------- */
  const MODE_KEY = 'pmf.tierMode';
  let mode = localStorage.getItem(MODE_KEY) === 'strict' ? 'strict' : 'inclusive';
  let fams = [], tierMap = new Map();
  const picked = new Map(); // statId -> { gi (index into DATA.F), li, t, v }
  let popup = null;

  const NEG = /\b(reduced|less|fewer)\b/i;

  function buildTierMap(sel) {
    // tiers only for one pool (a base, or a single item category); parent categories mix tier lists
    fams = sel && sel.pools.length === 1
      ? DATA.P[sel.pools[0]][1].map(gi => {
        const [kind, , ls, tiers, lf, src] = DATA.F[gi];
        return { gi, kind, lines: ls.map(x => DATA.L[x]), tiers, lf, src };
      })
      : [];
    tierMap = new Map();
    const cat = (sel && sel.cat) || '';
    fams.forEach(({ kind, lines, lf, tiers }, fi) => lines.forEach((line, li) => {
      // lower-is-stronger lines (negative values) don't map onto a MIN filter
      if (tiers.some(([, vals]) => (vals[li] || []).some(r => r[0] < 0))) return;
      for (const e of pick(line, kind, wantsLocal(line, lf, cat))) {
        if (NEG.test(line) !== NEG.test(e.text)) continue;
        let a = tierMap.get(e.id);
        if (!a) tierMap.set(e.id, a = []);
        a.push({ fi, li });
      }
    }));
    // keep a pick only if the same family and line is still offered for that stat
    for (const [id, p] of [...picked]) {
      const ok = (tierMap.get(id) || []).some(o => fams[o.fi].gi === p.gi && o.li === p.li && p.t < fams[o.fi].tiers.length);
      if (!ok) picked.delete(id);
    }
  }
  const famOf = gi => fams.findIndex(f => f.gi === gi);

  const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
  function decimals(fi, li) {
    let d = 0;
    for (const [, vals] of fams[fi].tiers) for (const [lo, hi] of vals[li] || []) for (const x of [lo, hi]) {
      const s = String(x), i = s.indexOf('.');
      if (i >= 0) d = Math.max(d, s.length - i - 1);
    }
    return d;
  }
  // Inclusive: average of the tier's lowest rolls. Strict: just above every worse tier's best roll,
  // unless worse tiers reach this tier's best roll (then Strict cannot separate them; fall back to Inclusive).
  const EPS = 1e-9;
  function tierMin(fi, li, t) {
    const tiers = fams[fi].tiers, v = tiers[t][1][li];
    if (!v || !v.length) return null;
    const d = decimals(fi, li);
    const lo = avg(v.map(r => r[0])), hi = avg(v.map(r => r[1]));
    if (mode === 'strict') {
      let worst = -Infinity;
      for (let k = t + 1; k < tiers.length; k++) {
        const pv = tiers[k][1][li];
        if (pv && pv.length) worst = Math.max(worst, avg(pv.map(r => r[1])));
      }
      if (worst > -Infinity && worst < hi - EPS && worst >= lo - EPS) {
        const step = Math.pow(10, -d) / v.length;
        const x = worst + step, sd = d + (v.length > 1 ? 1 : 0), f = Math.pow(10, sd);
        return Math.ceil(x * f - EPS) / f;
      }
    }
    const f = Math.pow(10, d + (v.length > 1 ? 1 : 0));
    return Math.floor(lo * f + EPS) / f;
  }

  function collectRows() {
    const out = [];
    (function walk(v) {
      if (!v) return;
      if (v.component) {
        const c = v.component, f = c.props && c.props.filter;
        if (f && typeof f.id === 'string' && c.type.methods && c.type.methods.updateFloat && c.subTree && c.subTree.el instanceof Element)
          out.push({ el: c.subTree.el, id: f.id });
        return walk(c.subTree);
      }
      if (Array.isArray(v.children)) v.children.forEach(walk);
      if (v.suspense) walk(v.suspense.activeBranch);
    })(app._container._vnode);
    return out;
  }

  let scanTimer = 0;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => { scanTimer = 0; scan(); }, 50);
  }

  function minInput(row) { return row.querySelector('input.minmax[placeholder="min"]') || row.querySelector('input.minmax'); }

  function scan() {
    if (!app) return;
    for (const { el, id } of collectRows()) {
      let ctl = el.querySelector('.pmf-tier');
      const opts = tierMap.get(id);
      const input = minInput(el);
      const title = el.querySelector('.filter-title');
      if (!opts || !input || !title) {
        if (ctl) ctl.remove();
        if (title) title.classList.remove('pmf-has-tier');
        continue;
      }
      if (!ctl) {
        ctl = document.createElement('button');
        ctl.type = 'button';
        ctl.className = 'pmf-tier';
        for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) ctl.addEventListener(t, ev => ev.stopPropagation());
        ctl.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); openPopup(ctl); });
      }
      if (ctl.parentElement !== title) title.appendChild(ctl);
      title.classList.add('pmf-has-tier');
      ctl.dataset.id = id;
      const p = picked.get(id);
      const cur = parseFloat(input.value);
      ctl.textContent = p && cur === p.v ? 'T' + (p.t + 1) : 'Tier';
      ctl.classList.toggle('pmf-on', !!(p && cur === p.v));
    }
  }

  function setMin(row, v) {
    const input = minInput(row);
    if (!input) return;
    input.value = v;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // the stored pick, only while MIN still holds the value it filled in
  function activePick(id, row) {
    const p = picked.get(id), input = row && minInput(row);
    return p && input && parseFloat(input.value) === p.v ? p : null;
  }

  function closePopup() { if (popup) { popup.remove(); popup = null; } }

  function openPopup(ctl) {
    const same = popup && popup.dataset.id === ctl.dataset.id;
    closePopup();
    if (same) return;
    const id = ctl.dataset.id, opts = tierMap.get(id) || [];
    const row = ctl.closest('.filter');
    popup = document.createElement('div');
    popup.className = 'pmf-pop';
    popup.dataset.id = id;
    popup.addEventListener('mousedown', ev => ev.stopPropagation());

    const modes = document.createElement('div');
    modes.className = 'pmf-modes';
    for (const m of ['inclusive', 'strict']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = m === 'inclusive' ? 'Inclusive' : 'Strict';
      if (m === mode) b.className = 'pmf-sel';
      b.addEventListener('click', () => {
        mode = m; localStorage.setItem(MODE_KEY, m);
        const p = activePick(id, row);
        closePopup(); openPopup(ctl);
        const fi = p ? famOf(p.gi) : -1;
        if (fi >= 0) { const v = tierMin(fi, p.li, p.t); picked.set(id, { ...p, v }); setMin(row, v); scheduleScan(); }
      });
      modes.appendChild(b);
    }
    popup.appendChild(modes);

    const p = activePick(id, row);
    for (const { fi, li } of opts) {
      const { gi, lines, tiers, src } = fams[fi];
      if (opts.length > 1) {
        const h = document.createElement('div');
        h.className = 'pmf-fam';
        h.textContent = lines.join(' / ') + (src ? ' \u00b7 ' + src : '');
        popup.appendChild(h);
      }
      tiers.forEach((tier, t) => {
        const v = tierMin(fi, li, t);
        if (v == null) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'pmf-row' + (p && p.gi === gi && p.li === li && p.t === t ? ' pmf-sel' : '');
        b.innerHTML = '<span>T' + (t + 1) + '</span><span class="pmf-lv">' + tier[0] + '</span><span class="pmf-v">' + v + '</span>';
        b.addEventListener('click', () => {
          picked.set(id, { gi, li, t, v });
          setMin(row, v);
          closePopup();
          scheduleScan();
        });
        popup.appendChild(b);
      });
    }
    document.body.appendChild(popup);
    const r = ctl.getBoundingClientRect();
    popup.style.left = (window.scrollX + r.left) + 'px';
    popup.style.top = (window.scrollY + r.bottom + 2) + 'px';
  }

  /* ---------- "~" (word-order-free match) pre-typed in search boxes ---------- */
  // a box opens with only "~" in it: the item search's current name (which the site puts there) is cleared
  function onFocusTilde(ev) {
    const input = ev.target;
    if (!(input instanceof HTMLInputElement) || !input.classList.contains('multiselect__input') || !input.closest('#trade')) return;
    // after the multiselect has set up its search text on open
    setTimeout(() => {
      if (document.activeElement !== input || input.value === '~') return;
      input.value = '~';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.setSelectionRange(1, 1);
    }, 0);
  }

  // keep the "~" when the site selects the whole box text (the item search does on open)
  function onSelectTilde(ev) {
    const input = ev.target;
    if (!(input instanceof HTMLInputElement) || !input.classList.contains('multiselect__input') || !input.value.startsWith('~')) return;
    if (input.selectionStart === 0 && input.selectionEnd > 0) input.setSelectionRange(1, Math.max(1, input.selectionEnd));
  }

  function init() {
    const root = document.querySelector('#trade');
    app = root && root.__vue_app__;
    const inst = root && root._vnode && root._vnode.component;
    // the site's static data: on the root component until the site update of 2026-12-07, now provided by the app
    const st = (inst && inst.proxy && inst.proxy.static_) || (app && app._context && app._context.provides && app._context.provides.static_);
    if (!st || !Array.isArray(st.knownStats) || !st.knownStats.length) return false;
    store = app.config.globalProperties.$store;
    const raw = st.__v_raw || st;
    stats = raw.knownStats;
    items = Array.isArray(raw.knownItems) ? raw.knownItems : null;
    findCategoryLabels(raw.propertyFilters);
    buildIndex();
    update();
    updateItems();
    store.watch(() => [currentCategory(), store.state.persistent.type], () => { update(); updateItems(); });
    document.addEventListener('mousedown', onPointer, true);
    document.addEventListener('focusin', onPointer, true);
    document.addEventListener('focusin', onFocusTilde, true);
    document.addEventListener('select', onSelectTilde, true);
    document.addEventListener('mousedown', closePopup);
    document.addEventListener('input', scheduleScan, true);
    new MutationObserver(muts => {
      markBases();
      if (muts.some(m => [...m.addedNodes, ...m.removedNodes].some(n => n.nodeType === 1 && !(n.classList && (n.classList.contains('pmf-tier') || n.classList.contains('pmf-pop')))))) scheduleScan();
    }).observe(document.body, { childList: true, subtree: true });
    scheduleScan();
    return true;
  }

  (function wait(n) {
    if (init() || n > 200) return;
    setTimeout(() => wait(n + 1), 150);
  })(0);
})();
