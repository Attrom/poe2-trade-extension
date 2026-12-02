// One-tab multi live search: the page runs its own live search for the first bookmark of a folder, and this
// script opens a live socket for each of the others, fetches their hits and adds them to the page's results
// (addSearchResult with the items, so the page renders them as its own).
// Item fetches share the account's and IP's fetch limits with the page, and the page stops live search on a 429.
// So while a multi live search runs, every item fetch of the tab (the page's too) waits for a slot in one budget
// that all tabs share, the page's go first, and a 429 never reaches the page.
// Also writes a bookmark's max price into its query, and compares searches by their decoded query.
(() => {
  'use strict';
  if (window.__pmfLive) return;

  const KEY = 'pmf.multilive', LOG = 'pmf.fetchlog';
  const MAX = 20; // searches per tab, the page's own one included
  const COLORS = 20; // palette size, see [data-pmf-c] in style.css
  const ID_RE = /^[A-Za-z0-9_-]+$/, LG_RE = /^[A-Za-z0-9%_.~!*'()-]+$/;
  const MAX_ID = 20000; // longer ids are not decoded (real ones are a few KB)

  // { key, lg, t, path, list: [{ k, id, c, g }], skip: [k] }; list[0] is the page's own live search,
  // c = colour, g = what the id was made from (bookmark id + max price), skip = folder entries past MAX
  let state = null;
  let begun = false; // extra sockets started (the page has settled on its live URL)
  let leaving = false; // this page is navigating away
  let pending = null; // folder key while a launch computes its ids
  const socks = new Map(); // bookmark key -> { ws, tries, timer, s: 'wait' | 'on' | 'off' }
  const colorOf = new Map(); // item id -> palette index
  let store = null, root = null, seq = 0, paintTick = 0, emitTick = 0;

  const emit = () => document.dispatchEvent(new Event('pmf-live'));
  const emitSoon = () => { if (!emitTick) emitTick = setTimeout(() => { emitTick = 0; emit(); }, 50); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const num = x => (typeof x === 'number' && isFinite(x) ? x : Infinity);
  const num0 = x => (typeof x === 'number' && isFinite(x) ? x : 0);
  const obj = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const leagueName = lg => { try { return decodeURIComponent(lg); } catch (e) { return lg; } };
  const isLivePath = p => !!state && p.startsWith('/trade2/search/poe2/' + state.lg + '/') && /\/live$/.test(p);
  const sigOf = b => b.id + '|' + (b.mpOn && Number(b.mp) > 0 ? Number(b.mp) : 0);
  function persist() { try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* storage off */ } }
  function valid(s) {
    return obj(s) && typeof s.lg === 'string' && LG_RE.test(s.lg) && typeof s.t === 'number' &&
      Array.isArray(s.list) && s.list.length > 0 && s.list.length <= MAX &&
      s.list.every(e => obj(e) && typeof e.k === 'string' && typeof e.id === 'string' && ID_RE.test(e.id));
  }

  /* ---------- divine -> exalted rate (poe.ninja, fetched by the background script) ---------- */
  let rq = 0;
  const waiting = new Map();
  const rates = new Map(); // league -> { p, r, t }; r undefined while asking
  document.addEventListener('pmf-rate', ev => {
    let d = null;
    try { d = JSON.parse(ev.detail); } catch (e) { return; }
    const done = d && waiting.get(d.n);
    if (!done) return;
    waiting.delete(d.n);
    done(typeof d.r === 'number' && isFinite(d.r) && d.r > 0 ? d.r : null);
  });
  function rate(league) {
    const c = rates.get(league), now = Date.now();
    if (c && (c.r === undefined || now - c.t < (c.r ? 1800000 : 300000))) return c.p;
    const e = { p: null, r: undefined, t: now };
    e.p = new Promise(resolve => {
      const n = ++rq;
      const done = r => { e.r = r; e.t = Date.now(); resolve(r); };
      waiting.set(n, done);
      document.dispatchEvent(new CustomEvent('pmf-rate-req', { detail: JSON.stringify({ n, lg: league }) }));
      setTimeout(() => { if (waiting.delete(n)) done(null); }, 8000);
    });
    rates.set(league, e);
    return e.p;
  }

  /* ---------- search ids are base64url(gzip(query JSON)) ---------- */
  function b64u(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function unb64u(s) {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  async function inflate(bytes, limit) {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > limit) { reader.cancel().catch(() => {}); throw new Error('too big'); }
      parts.push(value);
    }
    const out = new Uint8Array(n);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }
  async function decodeId(id) {
    if (typeof id !== 'string' || id.length > MAX_ID || !/^H4sI/.test(id)) return null;
    try { return JSON.parse(new TextDecoder().decode(await inflate(unb64u(id), 1 << 20))); } catch (e) { return null; }
  }
  async function encodeQuery(q) {
    const stream = new Blob([new TextEncoder().encode(JSON.stringify(q))]).stream().pipeThrough(new CompressionStream('gzip'));
    return b64u(new Uint8Array(await new Response(stream).arrayBuffer()));
  }
  // the same search whatever its encoding: sorted keys, no empty values
  function canonical(v) {
    if (v == null) return '';
    if (Array.isArray(v)) return v.length ? '[' + v.map(x => canonical(x) || 'null').join(',') + ']' : '';
    if (obj(v)) {
      const parts = [];
      for (const k of Object.keys(v).sort()) {
        if (k === 'disabled' && v[k] === false) continue;
        const c = canonical(v[k]);
        if (c) parts.push(JSON.stringify(k) + ':' + c);
      }
      return parts.length ? '{' + parts.join(',') + '}' : '';
    }
    return JSON.stringify(v);
  }

  /* ---------- max price ---------- */
  // writes a max price (in divines) into the query's price filter: as Exalted Orb Equivalent when there is a rate,
  // else (or when the search already asks for divines) divine listings only
  function applyCap(q, mp, r) {
    if (!obj(q.filters)) q.filters = {};
    if (!obj(q.filters.trade_filters)) q.filters.trade_filters = {};
    const tf = q.filters.trade_filters;
    if (!obj(tf.filters)) tf.filters = {};
    if (tf.disabled) tf.disabled = false;
    const old = obj(tf.filters.price) ? tf.filters.price : {};
    if (r && old.option !== 'divine') {
      const max = Math.max(1, Math.round(mp * r));
      tf.filters.price = { min: old.option == null && num(old.min) < max ? old.min : null, max, option: null };
    } else {
      tf.filters.price = { min: old.option === 'divine' && num(old.min) < mp ? old.min : null, max: mp, option: 'divine' };
    }
  }
  async function capId(id, mp, r) {
    const q = await decodeId(id);
    if (!obj(q)) return id;
    applyCap(q, mp, r);
    try { return await encodeQuery(q); } catch (e) { return id; }
  }
  const memo = new Map(); // id|mp|rate -> Promise of the capped id
  const lastLive = new Map(); // id|mp|league -> capped id, once known
  // the bookmark's search id, with its max price when that is on
  async function liveId(b, lg) {
    const mp = Number(b && b.mp);
    if (!b || !b.mpOn || !(mp > 0)) return b && b.id;
    const r = await rate(leagueName(lg));
    const key = b.id + '|' + mp + '|' + r;
    let p = memo.get(key);
    if (!p) {
      p = capId(b.id, mp, r);
      memo.set(key, p);
      if (memo.size > 300) memo.delete(memo.keys().next().value);
    }
    const id = await p;
    lastLive.set(b.id + '|' + mp + '|' + lg, id);
    if (lastLive.size > 300) lastLive.delete(lastLive.keys().next().value);
    return id;
  }
  // liveId without waiting: the id if it is known, else undefined (and a 'pmf-live' event once it is)
  function cachedLiveId(b, lg) {
    const mp = Number(b && b.mp);
    if (!b || !b.mpOn || !(mp > 0)) return b && b.id;
    const id = lastLive.get(b.id + '|' + mp + '|' + lg);
    if (id === undefined) liveId(b, lg).then(emitSoon, () => {});
    return id;
  }
  const canons = new Map(); // search id -> canonical query ('' if not decodable, undefined while decoding)
  function canonOf(id) {
    if (canons.has(id)) return canons.get(id);
    canons.set(id, undefined);
    if (canons.size > 500) canons.delete(canons.keys().next().value);
    decodeId(id).then(q => { canons.set(id, obj(q) ? canonical(q) : ''); emitSoon(); });
    return undefined;
  }
  // is the page's search this bookmark (or this bookmark with its max price)? Answers false until decoded.
  function same(b, pageId, lg) {
    if (!b || !pageId) return false;
    if (b.id === pageId) return true;
    const p = canonOf(pageId);
    if (!p) return false;
    if (canonOf(b.id) === p) return true;
    const cid = cachedLiveId(b, lg);
    return !!cid && cid !== b.id && (cid === pageId || canonOf(cid) === p);
  }
  // the page's search to store in a bookmark: without the max price this extension wrote into it
  async function uncap(pageId, b, lg) {
    const mp = Number(b && b.mp);
    if (!b || !(mp > 0) || pageId === b.id) return pageId;
    const [q, orig] = await Promise.all([decodeId(pageId), decodeId(b.id)]);
    const tf = obj(q) && obj(q.filters) && obj(q.filters.trade_filters) ? q.filters.trade_filters : null;
    const pr = tf && obj(tf.filters) && obj(tf.filters.price) ? tf.filters.price : null;
    if (!pr) return pageId;
    const base = obj(orig) ? orig : {};
    const capped = JSON.parse(JSON.stringify(base));
    applyCap(capped, mp, await rate(leagueName(lg)));
    const cp = capped.filters.trade_filters.filters.price;
    if (pr.max !== cp.max || (pr.option == null ? null : pr.option) !== cp.option) return pageId; // a price the user set
    const otf = obj(base.filters) && obj(base.filters.trade_filters) ? base.filters.trade_filters : {};
    if (obj(otf.filters) && obj(otf.filters.price)) tf.filters.price = otf.filters.price; else delete tf.filters.price;
    if (otf.disabled === true) tf.disabled = true;
    if (canonical(q) === canonical(base)) return b.id;
    try { return await encodeQuery(q); } catch (e) { return pageId; }
  }

  /* ---------- fetch budget, shared by the page, our sockets and all tabs ---------- */
  // limits: account 6 per 4 s; IP 12 per 4 s, 16 per 12 s, 100 per 5 min, 1000 per 3 h.
  // [window ms, most fetches by anyone, most by our extra searches]: the gap is kept for the page
  const BUDGET = [[4000, 5, 4], [12000, 14, 11], [300000, 90, 75], [10800000, 900, 750]];
  const TOKEN_AGE = 9000; // live fetch tokens expire about 10-15 s after they are sent
  const nativeFetch = window.fetch.bind(window);
  let memLog = { s: [], hard: 0, soft: 0 }; // when localStorage is off
  function readLog(now) {
    let raw, l = null;
    try { raw = localStorage.getItem(LOG); } catch (e) { raw = undefined; }
    if (raw === undefined) l = memLog;
    else {
      try { l = JSON.parse(raw); } catch (e) { /* replaced below */ }
      if (!obj(l) || !Array.isArray(l.s)) l = { s: [], hard: 0, soft: 0 };
    }
    const top = BUDGET[BUDGET.length - 1][0];
    l.s = l.s.filter(t => typeof t === 'number' && t > now - top && t < now + 5000).sort((a, b) => a - b);
    l.hard = Math.min(num0(l.hard), now + top); // hard: nothing may fetch (the server restricts us)
    l.soft = Math.min(num0(l.soft), now + top); // soft: only the page may fetch (close to a limit)
    return l;
  }
  function writeLog(l) { memLog = l; try { localStorage.setItem(LOG, JSON.stringify(l)); } catch (e) { /* storage off */ } }
  const lock = fn => (navigator.locks ? navigator.locks.request('pmf-fetch', () => fn()) : Promise.resolve().then(fn));
  function waitTime(l, now, page) {
    let wait = Math.max(0, l.hard - now);
    if (!page) wait = Math.max(wait, l.soft - now);
    for (const [win, all, ours] of BUDGET) {
      const most = page ? all : ours;
      const inWin = l.s.filter(t => now - t < win);
      if (inWin.length >= most) wait = Math.max(wait, inWin[inWin.length - most] + win - now + 250);
    }
    return wait;
  }
  // takes a fetch slot (0), or says how long to wait for one
  const take = page => lock(() => {
    const now = Date.now(), l = readLog(now);
    const wait = waitTime(l, now, page);
    if (wait <= 0) { l.s.push(now); writeLog(l); }
    return wait;
  });
  function pause(hard, soft) {
    lock(() => {
      const l = readLog(Date.now());
      l.hard = Math.max(l.hard, hard);
      l.soft = Math.max(l.soft, soft);
      writeLog(l);
    });
    const long = Math.max(hard, soft) - Date.now();
    if (long > 15000) { emitSoon(); setTimeout(emitSoon, long - 14000); }
  }
  function held() { const now = Date.now(), l = readLog(now); return Math.max(l.hard, l.soft) - now > 15000; }
  // "max:period:penalty" rules with "hits:period:restricted" states
  function limits(h) {
    const now = Date.now();
    let hard = 0, soft = 0;
    for (const kind of ['account', 'ip']) {
      const rules = (h.get('x-rate-limit-' + kind) || '').split(','), states = (h.get('x-rate-limit-' + kind + '-state') || '').split(',');
      rules.forEach((r, i) => {
        const [max, period] = r.split(':').map(Number), [hits, , restricted] = (states[i] || '').split(':').map(Number);
        if (restricted > 0) hard = Math.max(hard, now + restricted * 1000);
        else if (max > 0 && period > 0 && hits >= max - Math.max(1, Math.ceil(max * 0.1))) soft = Math.max(soft, now + period * 1000);
      });
    }
    if (hard || soft) pause(hard, soft);
  }
  const hold = h => pause(Date.now() + 1000 * (Number(h.get('retry-after')) || 10), 0);

  // the page's own item fetches, while a multi live search runs
  let pageWaiting = 0;
  const isToken = u => /\/api\/trade2\/fetch\/eyJ[^/?,]*\.[^/?,]*/.test(u);
  const noItems = () => new Response('{"result":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
  window.fetch = function (input, init) {
    let url = '';
    try { url = typeof input === 'string' ? input : String((input && input.url) || input || ''); } catch (e) { /* not a URL */ }
    if (!state || !begun || leaving || url.indexOf('/api/trade2/fetch/') < 0) return nativeFetch(input, init);
    return paced(input, init, url);
  };
  async function paced(input, init, url) {
    const signal = (init && init.signal) || (input && input.signal) || null;
    const token = isToken(url), t0 = Date.now();
    pageWaiting++;
    try {
      for (;;) {
        if (signal && signal.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
        if (token && Date.now() - t0 > TOKEN_AGE) return noItems(); // its token has expired by now
        const wait = await take(true);
        if (wait <= 0) break;
        await sleep(Math.min(wait, 500));
      }
    } finally { pageWaiting--; }
    const r = await nativeFetch(input, init);
    limits(r.headers);
    if (r.status !== 429) return r;
    hold(r.headers);
    // the site would stop live search: a lost live hit comes back as no items, anything else as a network error it ignores
    if (token) return noItems();
    throw new DOMException('Too many requests', 'AbortError');
  }

  /* ---------- extra live sockets ---------- */
  function connect(e) {
    let s = socks.get(e.k);
    if (!s) socks.set(e.k, s = { ws: null, tries: 0, timer: 0, s: 'wait' });
    s.s = 'wait';
    const ws = new WebSocket('wss://' + location.host + '/api/trade2/live/poe2/' + state.lg + '/' + e.id);
    s.ws = ws;
    ws.onmessage = ev => {
      if (s.ws !== ws) return;
      let d = null;
      try { d = JSON.parse(ev.data); } catch (x) { return; }
      if (!obj(d)) return;
      if (d.auth) { s.tries = 0; s.s = 'on'; emitSoon(); }
      if (d.count > 0 && typeof d.result === 'string') hit(e, d);
    };
    ws.onclose = ev => {
      if (s.ws !== ws) return;
      s.ws = null;
      if (!state || socks.get(e.k) !== s) return;
      // same rules as the site: 1013 = account rate-limited, 1012 = server restarting, give up after 5 retries
      if (ev.code === 1013 || s.tries >= 5) { s.s = 'off'; emitSoon(); return; }
      const wait = ev.code === 1012 ? 30 : Math.min(10 + s.tries * 5, 60);
      s.tries++;
      s.s = 'wait';
      emitSoon();
      s.timer = setTimeout(() => {
        s.timer = 0;
        if (state && socks.get(e.k) === s && state.list.includes(e) && !leaving) connect(e);
      }, wait * 1000);
    };
    emitSoon();
  }
  function closeSock(k) {
    const s = socks.get(k);
    if (!s) return;
    socks.delete(k);
    if (s.timer) clearTimeout(s.timer);
    const ws = s.ws;
    s.ws = null;
    if (ws) try { ws.close(); } catch (e) { /* already closed */ }
  }
  function stopSockets() { for (const k of [...socks.keys()]) closeSock(k); }
  function active() {
    const t = store && store.state && store.state.transient;
    return (t && t.search && t.search.active) || null;
  }

  /* ---------- our item fetches ---------- */
  const queue = []; // { e, tok, t }
  let busy = false;
  function hit(e, d) {
    const act = active();
    if (!act || !act.live || leaving) return;
    if (queue.length >= 100) queue.shift();
    queue.push({ e, tok: d.result, t: Date.now() });
    pump();
  }
  async function pump() {
    if (busy) return;
    busy = true;
    try {
      while (state && begun && !leaving) {
        while (queue.length && Date.now() - queue[0].t > TOKEN_AGE) queue.shift(); // too late to fetch
        if (!queue.length) break;
        if (pageWaiting) { await sleep(100); continue; } // the page goes first
        const wait = await take(false);
        if (wait > 0) { await sleep(Math.min(wait, 500)); continue; }
        const job = queue.shift();
        if (job) await fetchOne(job);
      }
    } finally { busy = false; }
  }
  async function fetchOne(job) {
    const url = location.origin + '/api/trade2/fetch/' + job.tok + '?query=' + job.e.id;
    try {
      const r = await nativeFetch(url, { credentials: 'same-origin', signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined });
      limits(r.headers);
      if (r.status === 429) { hold(r.headers); return; }
      if (!r.ok) return;
      const j = await r.json();
      const items = Array.isArray(j && j.result) ? j.result.filter(x => obj(x) && typeof x.id === 'string' && ID_RE.test(x.id)) : [];
      if (items.length) show(job.e, items);
    } catch (x) { /* network or timeout: drop this one */ }
  }
  function show(e, entries) {
    const act = active();
    if (!act || !act.live || !state || !state.list.includes(e) || leaving) return;
    const ids = entries.map(x => x.id), items = {};
    for (const x of entries) { items[x.id] = x; colorOf.set(x.id, e.c); }
    while (colorOf.size > 2000) colorOf.delete(colorOf.keys().next().value);
    const resultId = 'result_pmf' + (++seq) + Math.random().toString(36).slice(2, 7);
    store.commit('addSearchResult', { localId: act.localId, resultId, id: act.id, result: ids, items, total: ids.length });
    try { root.notify(ids.length); } catch (x) { /* no sound */ }
    store.commit('incrementActiveUnreadHits');
    paintSoon();
  }

  /* ---------- colours: each search's rows in the results ---------- */
  function onMutation(m) {
    if (!state || !m) return;
    if (m.type === 'setLiveSearchStatus') return emitSoon();
    // the page's own hits: it fetches their token, then swaps in the item ids (ours already come as ids)
    if (m.type !== 'updateSearchResult' || !m.payload || !Array.isArray(m.payload.result)) return;
    for (const id of m.payload.result) if (typeof id === 'string' && !colorOf.has(id)) colorOf.set(id, state.list[0].c);
    while (colorOf.size > 2000) colorOf.delete(colorOf.keys().next().value);
    paintSoon();
  }
  function paint() {
    paintTick = 0;
    for (const row of document.querySelectorAll('.resultset > .row[data-id]')) {
      const c = colorOf.get(row.getAttribute('data-id'));
      if (c == null) { if (row.hasAttribute('data-pmf-c')) row.removeAttribute('data-pmf-c'); }
      else if (row.getAttribute('data-pmf-c') !== String(c)) row.setAttribute('data-pmf-c', String(c));
    }
  }
  function paintSoon() { if (!paintTick) paintTick = setTimeout(paint, 50); }

  /* ---------- lifecycle ---------- */
  function begin(cur) {
    begun = true;
    cur.list.slice(1).forEach((e, i) => setTimeout(() => {
      if (state === cur && cur.list.includes(e) && !socks.has(e.k) && !leaving) connect(e);
    }, i * 250));
    emit();
  }
  function end() {
    stopSockets();
    queue.length = 0;
    state = null;
    begun = false;
    try { sessionStorage.removeItem(KEY); } catch (e) { /* storage off */ }
    colorOf.clear();
    paint();
    emit();
  }
  // a navigation that doesn't happen (cancelled) must not leave this page stuck
  function away(path, fallback) {
    leaving = true;
    setTimeout(() => { if (leaving) { leaving = false; fallback(); } }, 20000);
    location.assign(path);
  }
  // stop everything, the page's own live search too
  function stop() {
    if (leaving || pending) return;
    const live = !!state && /\/live$/.test(location.pathname);
    end();
    if (live) away(location.pathname.replace(/\/live$/, ''), emit);
  }
  async function launch(entries, lg, key) {
    if (pending || leaving || !LG_RE.test(String(lg))) return;
    const all = (entries || []).filter(b => obj(b) && typeof b.k === 'string' && ID_RE.test(String(b.id)));
    if (!all.length) return;
    pending = String(key);
    emit();
    const use = all.slice(0, MAX);
    const ids = await Promise.all(use.map(b => liveId(b, lg).catch(() => b.id)));
    pending = null;
    const list = [];
    use.forEach((b, i) => { if (ID_RE.test(String(ids[i]))) list.push({ k: b.k, id: ids[i], c: list.length % COLORS, g: sigOf(b) }); });
    if (!list.length) { emit(); return; }
    stopSockets();
    queue.length = 0;
    begun = false;
    state = { key: String(key), lg, t: Date.now(), path: null, list, skip: all.slice(MAX).map(b => b.k) };
    persist();
    emit();
    away('/trade2/search/poe2/' + lg + '/' + list[0].id + '/live', end);
  }
  // one bookmark live, with its max price when that is on
  async function open(b, lg) {
    if (pending || leaving || !LG_RE.test(String(lg))) return;
    const id = await liveId(b, lg).catch(() => b.id);
    if (state) end();
    away('/trade2/search/poe2/' + lg + '/' + (ID_RE.test(String(id)) ? id : b.id) + '/live', emit);
  }

  // the running folder's bookmarks changed: keep what is unchanged, reconnect what changed, drop what went
  let syncReq = null, syncing = false;
  function sync(entries, key) {
    syncReq = { entries, key: String(key) };
    if (syncing) return;
    syncing = true;
    (async () => {
      try { while (syncReq) { const r = syncReq; syncReq = null; await resync(r.entries, r.key); } } catch (e) { /* keep running */ } finally { syncing = false; }
    })();
  }
  async function resync(entries, key) {
    if (!state || state.key !== key || !begun || leaving || pending) return;
    const cur = state;
    const all = (entries || []).filter(b => obj(b) && typeof b.k === 'string' && ID_RE.test(String(b.id)));
    const head = cur.list[0], hb = all.find(b => b.k === head.k);
    if (!hb || sigOf(hb) !== head.g) { // the page's own search changed: start over
      if (all.length) return launch(all, cur.lg, key);
      return stop();
    }
    const old = new Map(cur.list.slice(1).map(e => [e.k, e]));
    const rest = all.filter(b => b.k !== head.k);
    const fresh = await Promise.all(rest.slice(0, MAX - 1).map(b => {
      const o = old.get(b.k);
      if (o && o.g === sigOf(b)) return o;
      return liveId(b, cur.lg).then(id => ({ k: b.k, id, c: null, g: sigOf(b) }), () => null);
    }));
    if (state !== cur || leaving) return;
    const next = [head].concat(fresh.filter(e => e && ID_RE.test(String(e.id))));
    const kept = new Set(next.filter(e => old.get(e.k) === e));
    const used = new Set([head.c, ...[...kept].map(e => e.c)]);
    for (const e of next) {
      if (e.c != null) continue;
      const was = old.get(e.k);
      let c = was && !used.has(was.c) ? was.c : 0;
      while (used.has(c) && c < COLORS - 1) c++;
      e.c = c;
      used.add(c);
    }
    for (const [k, e] of old) if (!kept.has(e)) closeSock(k);
    cur.list = next;
    cur.skip = rest.slice(MAX - 1).map(b => b.k);
    persist();
    next.slice(1).filter(e => !socks.has(e.k)).forEach((e, i) => setTimeout(() => {
      if (state === cur && cur.list.includes(e) && !socks.has(e.k) && !leaving) connect(e);
    }, i * 250));
    emit();
  }

  function status() {
    if (pending) return { key: pending, pending: true, items: {} };
    if (!state) return null;
    const act = active();
    const own = act && act.live && (act.status === 'searching' || act.status === 'connected') ? 'on' : 'wait';
    const hold = held();
    const items = {};
    state.list.forEach((e, i) => {
      const s = socks.get(e.k);
      let st = i === 0 ? own : s ? s.s : 'wait';
      if (i > 0 && st === 'on' && hold) st = 'wait'; // fetches paused for a while
      items[e.k] = { c: e.c, s: st };
    });
    for (const k of state.skip || []) if (!items[k]) items[k] = { c: null, s: 'off' };
    return { key: state.key, pending: leaving, items };
  }

  // a duplicated tab carries a copy of the session: the multi live stays with the tab that runs it
  let bc = null;
  try {
    bc = new BroadcastChannel('pmf-live');
    bc.addEventListener('message', ev => {
      const d = ev.data;
      if (obj(d) && d.q === 'who' && state && begun && !leaving && state.t === d.t) bc.postMessage({ a: 'me', t: d.t });
    });
  } catch (e) { bc = null; }
  function runElsewhere(t) {
    if (!bc) return Promise.resolve(false);
    return new Promise(resolve => {
      let tm = 0;
      const on = ev => { if (obj(ev.data) && ev.data.a === 'me' && ev.data.t === t) done(true); };
      const done = v => { bc.removeEventListener('message', on); clearTimeout(tm); resolve(v); };
      bc.addEventListener('message', on);
      tm = setTimeout(() => done(false), 400);
      bc.postMessage({ q: 'who', t });
    });
  }

  // after a launch, adopt the live URL the page settles on; after a reload, only carry on if it is the same page
  function resume() {
    let s = null;
    try { s = JSON.parse(sessionStorage.getItem(KEY)); } catch (e) { /* none */ }
    if (!valid(s)) { if (s) end(); return; }
    s.list.forEach((e, i) => {
      if (!(Number.isInteger(e.c) && e.c >= 0 && e.c < COLORS)) e.c = i % COLORS;
      if (typeof e.g !== 'string') e.g = '';
    });
    if (!Array.isArray(s.skip)) s.skip = [];
    state = s;
    const cur = s, start = location.pathname;
    let last = start, still = 0, n = 0;
    const check = () => {
      if (state !== cur || leaving) return;
      const p = location.pathname;
      if (!isLivePath(p)) return end();
      if (cur.path && (p === cur.path || start === cur.path)) { cur.path = p; persist(); return begin(cur); }
      if (p === last) still++; else { last = p; still = 0; }
      if (still < 6 && ++n < 40) return setTimeout(check, 250);
      if (cur.path || Date.now() - cur.t > 60000) return end();
      cur.path = p;
      persist();
      begin(cur);
    };
    emit();
    runElsewhere(cur.t).then(taken => {
      if (state !== cur) return;
      if (!taken) return check();
      state = null; // this tab keeps only the page's own live search
      try { sessionStorage.removeItem(KEY); } catch (e) { /* storage off */ }
      emit();
    });
  }
  // the page changes its URL when live search stops; it may also rewrite the search id
  setInterval(() => {
    if (!state || !state.path || leaving) return;
    const p = location.pathname;
    if (p === state.path) return;
    if (isLivePath(p)) { state.path = p; persist(); } else end();
  }, 1000);
  new MutationObserver(() => { if (colorOf.size) paintSoon(); }).observe(document.documentElement, { childList: true, subtree: true });

  window.__pmfLive = { launch, open, stop, sync, status, liveId, cachedLiveId, same, uncap };

  (function wait(n) {
    const el = document.querySelector('#trade');
    const app = el && el.__vue_app__;
    const inst = el && el._vnode && el._vnode.component;
    if (app && inst && inst.proxy) {
      store = app.config.globalProperties.$store;
      root = inst.proxy.$root || inst.proxy;
      if (typeof store.subscribe === 'function') store.subscribe(onMutation);
      resume();
      return;
    }
    if (n < 200) setTimeout(() => wait(n + 1), 150);
  })(0);
})();
