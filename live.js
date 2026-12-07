// One-tab multi live search: the page runs its own live search for the first bookmark of a folder, and this
// script opens a live socket for each of the others, fetches their hits and adds them to the page's results
// (addSearchResult with the items, so the page renders them as its own).
// Item fetches share the account's and IP's fetch limits with the page, and the page stops live search on a 429.
// So while a multi live search runs, every item fetch of the tab (the page's too) waits for a slot in one budget
// that all tabs share, the page's go first, and a 429 never reaches the page.
// Also writes a bookmark's max price into its query, compares searches by their decoded query, and checks a
// search's price (the cheapest few listings).
(() => {
  'use strict';
  if (window.__pmfLive) return;

  const KEY = 'pmf.multilive', LOG = 'pmf.fetchlog';
  const HAND = 'pmf.multilive.hand'; // localStorage: a launch handed to a new tab { path, t, s: state }
  const TAB = Math.random().toString(36).slice(2) + Date.now().toString(36); // this page, among the tabs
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
  let store = null, root = null, siteApp = null, seq = 0, paintTick = 0, emitTick = 0;
  // the site's trade component (notify, debug): the app's root until the site update of 2026-12-07, now a child of
  // it, and it may be mounted again later
  function findSite(app) {
    let hit = null;
    (function walk(v, d) {
      if (!v || hit || d > 400) return;
      if (v.component) {
        const c = v.component;
        try { if (c.proxy && typeof c.proxy.notify === 'function' && 'debug' in c.proxy) { hit = c.proxy; return; } } catch (e) { /* not it */ }
        walk(c.subTree, d + 1);
        return;
      }
      if (Array.isArray(v.children)) for (const x of v.children) { walk(x, d + 1); if (hit) return; }
      if (v.suspense) walk(v.suspense.activeBranch, d + 1);
    })(app && app._container && app._container._vnode, 0);
    return hit;
  }
  function site() {
    if (root && !(root.$ && root.$.isUnmounted)) return root;
    root = siteApp ? findSite(siteApp) : null;
    return root;
  }

  const emit = () => document.dispatchEvent(new Event('pmf-live'));
  const emitSoon = () => { if (!emitTick) emitTick = setTimeout(() => { emitTick = 0; emit(); }, 50); };
  // waits run on a worker's timer: a hidden tab's chained timeouts can be held back to once a minute, and a live
  // fetch token only lasts about 10 s
  let tw = null, twSeq = 0;
  const twWait = new Map();
  try {
    tw = new Worker(URL.createObjectURL(new Blob(['onmessage=e=>setTimeout(()=>postMessage(e.data.n),e.data.ms)'], { type: 'text/javascript' })));
    tw.onmessage = e => { const f = twWait.get(e.data); if (f) { twWait.delete(e.data); f(); } };
    tw.onerror = () => { tw = null; for (const f of twWait.values()) setTimeout(f, 0); twWait.clear(); };
  } catch (e) { tw = null; }
  const sleep = ms => new Promise(r => {
    if (!tw) { setTimeout(r, ms); return; }
    const n = ++twSeq;
    twWait.set(n, r);
    tw.postMessage({ n, ms });
  });
  const num = x => (typeof x === 'number' && isFinite(x) ? x : Infinity);
  const num0 = x => (typeof x === 'number' && isFinite(x) ? x : 0);
  const obj = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const leagueName = lg => { try { return decodeURIComponent(lg); } catch (e) { return lg; } };
  const isLivePath = p => !!state && p.startsWith('/trade2/search/poe2/' + state.lg + '/') && /\/live$/.test(p);
  // a max price's unit -> the site's price option (Buyout Price currency): in exalts as Exalted Orb Equivalent, in
  // exalts but only listings in exalts or divines, and in chaos, divines or mirrors (listings in that currency only)
  const UNITS = { ex: null, exdiv: 'exalted_divine', chaos: 'chaos', div: 'divine', mirror: 'mirror' };
  const unitOf = b => (b && b.mu !== 'div' && Object.prototype.hasOwnProperty.call(UNITS, b.mu) ? b.mu : 'div');
  const sigOf = b => b.id + '|' + (b.mpOn && Number(b.mp) > 0 ? Number(b.mp) + unitOf(b) : 0);
  function persist() { try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* storage off */ } }
  function valid(s) {
    return obj(s) && typeof s.lg === 'string' && LG_RE.test(s.lg) && typeof s.t === 'number' &&
      Array.isArray(s.list) && s.list.length > 0 && s.list.length <= MAX &&
      s.list.every(e => obj(e) && typeof e.k === 'string' && typeof e.id === 'string' && ID_RE.test(e.id));
  }

  /* ---------- currency values for price checks (poe.ninja, fetched by the background script) ---------- */
  let rq = 0;
  const waiting = new Map();
  const rates = new Map(); // league -> { p, r, t }: divine -> exalted rate, r undefined while asking
  const worths = new Map(); // league -> { p, r, t }: r = { currency id: value in divines }
  document.addEventListener('pmf-rate', ev => {
    let d = null;
    try { d = JSON.parse(ev.detail); } catch (e) { return; }
    const done = obj(d) && waiting.get(d.n);
    if (!done) return;
    waiting.delete(d.n);
    done(d);
  });
  const okRate = d => (typeof d.r === 'number' && isFinite(d.r) && d.r > 0 ? d.r : null);
  function okWorth(d) {
    if (!obj(d.m)) return null;
    const m = {};
    let n = 0;
    for (const [k, v] of Object.entries(d.m)) {
      if (n < 1000 && /^[a-z0-9-]{1,60}$/.test(k) && typeof v === 'number' && isFinite(v) && v > 0) { m[k] = v; n++; }
    }
    m.divine = 1;
    return n ? m : null;
  }
  // ttl: how long an answer is kept here (the background script keeps poe.ninja's for 30 minutes)
  function ask(cache, league, v, parse, ttl) {
    const c = cache.get(league), now = Date.now();
    if (c && (c.r === undefined || now - c.t < (c.r ? ttl : 300000))) return c.p;
    const e = { p: null, r: undefined, t: now };
    e.p = new Promise(resolve => {
      const n = ++rq;
      const done = d => { e.r = d ? parse(d) : null; e.t = Date.now(); resolve(e.r); };
      waiting.set(n, done);
      document.dispatchEvent(new CustomEvent('pmf-rate-req', { detail: JSON.stringify(v ? { n, lg: league, v: 1 } : { n, lg: league }) }));
      setTimeout(() => { if (waiting.delete(n)) done(null); }, 8000);
    });
    cache.set(league, e);
    return e.p;
  }
  const rate = league => ask(rates, league, false, okRate, 1800000);
  // a new tab behind this one, opened by the background script (a page can only open tabs in front);
  // false when the extension can't be reached
  const tabWait = new Map();
  document.addEventListener('pmf-tab', ev => {
    let d = null;
    try { d = JSON.parse(ev.detail); } catch (e) { return; }
    const done = obj(d) && tabWait.get(d.n);
    if (!done) return;
    tabWait.delete(d.n);
    done(d.ok === true);
  });
  const bgTab = path => new Promise(resolve => {
    const n = ++rq;
    tabWait.set(n, resolve);
    document.dispatchEvent(new CustomEvent('pmf-tab-req', { detail: JSON.stringify({ n, path }) }));
    setTimeout(() => { if (tabWait.delete(n)) resolve(false); }, 4000);
  });
  const worth = league => ask(worths, league, true, okWorth, 60000);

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
  // writes a max price into the query's price filter, with the price option of its unit (see UNITS). A min of the
  // same option below it is kept.
  function applyCap(q, mp, u) {
    if (!obj(q.filters)) q.filters = {};
    if (!obj(q.filters.trade_filters)) q.filters.trade_filters = {};
    const tf = q.filters.trade_filters;
    if (!obj(tf.filters)) tf.filters = {};
    tf.disabled = false; // said outright: left out, the site shows the group as the user last left it (often off)
    const old = obj(tf.filters.price) ? tf.filters.price : {};
    const opt = Object.prototype.hasOwnProperty.call(UNITS, u) ? UNITS[u] : 'divine';
    const kind = (old.option == null ? null : old.option) === opt;
    tf.filters.price = { min: kind && num(old.min) < mp ? old.min : null, max: mp, option: opt };
  }
  async function capId(id, mp, u) {
    const q = await decodeId(id);
    if (!obj(q)) return id;
    applyCap(q, mp, u);
    noteCap(id, mp, u, q.filters.trade_filters.filters.price);
    try { return await encodeQuery(q); } catch (e) { return id; }
  }
  const memo = new Map(); // id|mp|unit -> Promise of the capped id
  const lastLive = new Map(); // id|mp|unit -> capped id, once known
  // the bookmark's search id, with its max price when that is on
  async function liveId(b, lg) {
    const mp = Number(b && b.mp);
    if (!b || !b.mpOn || !(mp > 0)) return b && b.id;
    const key = b.id + '|' + mp + '|' + unitOf(b);
    let p = memo.get(key);
    if (!p) {
      p = capId(b.id, mp, unitOf(b));
      memo.set(key, p);
      if (memo.size > 1000) memo.delete(memo.keys().next().value);
    }
    const id = await p;
    lastLive.set(key, id);
    if (lastLive.size > 5000) lastLive.delete(lastLive.keys().next().value);
    return id;
  }
  // liveId without waiting: the id if it is known, else undefined (and a 'pmf-live' event once it is)
  function cachedLiveId(b, lg) {
    const mp = Number(b && b.mp);
    if (!b || !b.mpOn || !(mp > 0)) return b && b.id;
    const id = lastLive.get(b.id + '|' + mp + '|' + unitOf(b));
    if (id === undefined) liveId(b, lg).then(emitSoon, () => {});
    return id;
  }
  // a decoded search: canonical form, the same without its price filter, and the price filter
  function describe(q) {
    const full = canonical(q), c = JSON.parse(JSON.stringify(q));
    const tf = obj(c.filters) && obj(c.filters.trade_filters) ? c.filters.trade_filters : null;
    let price = null, off = false;
    if (tf) {
      if (obj(tf.filters) && obj(tf.filters.price)) { price = tf.filters.price; delete tf.filters.price; }
      off = tf.disabled === true;
      delete tf.disabled;
    }
    return { full, rest: canonical(c), price, off };
  }
  const infos = new Map(); // search id -> describe() (null if not decodable, undefined while decoding)
  function infoOf(id) {
    if (infos.has(id)) return infos.get(id);
    infos.set(id, undefined);
    if (infos.size > 5000) infos.delete(infos.keys().next().value);
    decodeId(id).then(q => { infos.set(id, obj(q) ? describe(q) : null); emitSoon(); });
    return undefined;
  }
  // max prices this extension wrote for a bookmark search (any tab), so it can tell them from the user's
  const CAPS = 'pmf.caps';
  function fnv(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36) + str.length.toString(36);
  }
  const priceSig = p => JSON.stringify([p.min == null ? null : p.min, p.max == null ? null : p.max, p.option == null ? null : p.option]);
  function readCaps() { try { const c = JSON.parse(localStorage.getItem(CAPS)); return obj(c) ? c : {}; } catch (e) { return {}; } }
  function noteCap(id, mp, u, price) {
    const caps = readCaps(), k = fnv(id) + '|' + mp + '|' + u, v = priceSig(price);
    const list = (Array.isArray(caps[k]) ? caps[k] : []).filter(x => x !== v);
    list.unshift(v);
    delete caps[k];
    caps[k] = list.slice(0, 6);
    const keys = Object.keys(caps);
    for (let i = 0; i < keys.length - 300; i++) delete caps[keys[i]];
    try { localStorage.setItem(CAPS, JSON.stringify(caps)); } catch (e) { /* storage off */ }
  }
  // is this price filter one the extension wrote for (id, mp, unit)? oldPrice: the bookmark's own price filter
  function isOurCap(id, mp, u, pr, oldPrice) {
    if (!obj(pr)) return false;
    const v = priceSig(pr), list = readCaps()[fnv(id) + '|' + mp + '|' + u];
    if (Array.isArray(list) && list.includes(v)) return true;
    const c = { filters: { trade_filters: { filters: obj(oldPrice) ? { price: oldPrice } : {} } } };
    applyCap(c, mp, u);
    return v === priceSig(c.filters.trade_filters.filters.price);
  }
  // is the page's search this bookmark (or this bookmark with its max price)? Answers false until decoded.
  function same(b, pageId, lg) {
    if (!b || !pageId) return false;
    if (b.id === pageId) return true;
    const p = infoOf(pageId);
    if (!p) return false;
    const bi = infoOf(b.id);
    if (!bi) return false;
    if (bi.full === p.full) return true;
    const mp = Number(b.mp);
    // our cap switches the group on: a page with it off is another search, unless the bookmark has it off too
    if (!b.mpOn || !(mp > 0) || (p.off && !bi.off) || bi.rest !== p.rest) return false;
    return isOurCap(b.id, mp, unitOf(b), p.price, bi.price);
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
    const otf = obj(base.filters) && obj(base.filters.trade_filters) ? base.filters.trade_filters : {};
    const oldPrice = obj(otf.filters) && obj(otf.filters.price) ? otf.filters.price : null;
    if (!isOurCap(b.id, mp, unitOf(b), pr, oldPrice)) return pageId; // a price the user set
    if (oldPrice) tf.filters.price = oldPrice; else delete tf.filters.price;
    if (otf.disabled === true) tf.disabled = true;
    let out = b.id;
    if (canonical(q) !== canonical(base)) try { out = await encodeQuery(q); } catch (e) { return pageId; }
    noteCap(out, mp, unitOf(b), pr); // so the page still shows as the updated bookmark with its max price
    return out;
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
    l.active = Math.min(num0(l.active), now + 120000); // a tab runs a multi live until then: every tab paces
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
        else if (max > 0 && period > 0 && hits >= max - Math.max(1, Math.ceil(max * 0.1))) {
          // near a limit: short windows are waited out, long ones only slow us down until right at the edge
          const ms = period <= 12 || hits >= max - 2 ? period * 1000 : Math.min(period * 1000, 30000);
          soft = Math.max(soft, now + ms);
        }
      });
    }
    if (hard || soft) pause(hard, soft);
  }
  const hold = h => pause(Date.now() + 1000 * (Number(h.get('retry-after')) || 10), 0);

  // the page's own item fetches, while a multi live search runs
  let pageWaiting = 0;
  const isToken = u => /\/api\/trade2\/fetch\/eyJ[^/?,]*\.[^/?,]*/.test(u);
  const noItems = () => new Response('{"result":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
  // the path this document was loaded with, before the site rewrites it
  let navPath = location.pathname;
  try { const nav = performance.getEntriesByType('navigation')[0]; if (nav && nav.name) navPath = new URL(nav.name).pathname; } catch (e) { /* keep */ }
  // a launch from another tab, for this new tab: take it over (once) as this tab's own
  try {
    const h = JSON.parse(localStorage.getItem(HAND) || 'null'), dec = x => { try { return decodeURIComponent(x); } catch (e) { return x; } };
    if (obj(h) && typeof h.t === 'number' && Date.now() - h.t < 30000 && typeof h.path === 'string' && dec(h.path) === dec(navPath) && valid(h.s)) {
      localStorage.removeItem(HAND);
      sessionStorage.setItem(KEY, JSON.stringify(h.s));
    } else if (obj(h) && !(Date.now() - h.t < 30000)) localStorage.removeItem(HAND);
  } catch (e) { /* storage off */ }
  // a multi live may resume in this tab: pace its fetches from the start, not only once it has begun
  let early = false;
  try { early = valid(JSON.parse(sessionStorage.getItem(KEY))) && /\/live$/.test(location.pathname); } catch (e) { /* none */ }
  function pacing() {
    if (leaving) return false;
    if (state || early) return true;
    try { const l = JSON.parse(localStorage.getItem(LOG)); return obj(l) && num0(l.active) > Date.now(); } catch (e) { return false; }
  }
  let lastBeat = 0;
  function beat() {
    const now = Date.now();
    if (now - lastBeat < 5000) return;
    lastBeat = now;
    lock(() => { const l = readLog(now); l.active = now + 90000; writeLog(l); });
  }
  // the listings live searches find, with their prices, for whoever listens (band.js): the page's own live hits
  // (item fetches by token) and a multi live search's
  const heard = [];
  function tell(entries) {
    if (!heard.length || !Array.isArray(entries)) return;
    const out = [];
    for (const x of entries) {
      const p = obj(x) && obj(x.listing) && x.listing.price;
      if (obj(p) && typeof p.amount === 'number' && isFinite(p.amount) && p.amount > 0 && typeof p.currency === 'string' && /^[a-z0-9-]{1,60}$/.test(p.currency))
        out.push({ id: String(x.id), a: p.amount, c: p.currency });
    }
    if (out.length) for (const f of heard) try { f(out); } catch (e) { /* its problem */ }
  }
  function tap(r) {
    if (heard.length && r && r.ok) r.clone().json().then(j => tell(obj(j) && j.result)).catch(() => { /* not JSON */ });
    return r;
  }
  window.fetch = function (input, init) {
    let url = '';
    try { url = typeof input === 'string' ? input : String((input && input.url) || input || ''); } catch (e) { /* not a URL */ }
    if (url.indexOf('/api/trade2/fetch/') < 0) return nativeFetch(input, init);
    const p = pacing() ? paced(input, init, url) : nativeFetch(input, init);
    return isToken(url) ? p.then(tap) : p;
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
      // as the page does for its own live socket: from now on its Travel to Hideout clicks carry the click's details
      if (d.debug && site()) root.debug = true;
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
    tell(entries);
    try { site().notify(ids.length); } catch (x) { /* no sound */ }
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

  /* ---------- price check: the cheapest listings of a search ---------- */
  // One search sorted by price and one fetch of its first 10 results: the average of the 4 cheapest, in divines.
  // Searches have tighter limits than fetches (account 3 per 5 s; IP 8 per 10 s, 15 per minute, 60 per 5 minutes
  // with a 30 minute penalty, 600 per 3 h) and the page's own searches count too. So checks keep to a small share
  // of them across tabs, stop while the server's counters are near a limit, run one at a time, and are refused
  // rather than queued when a slot is more than a few seconds away.
  const SLOG = 'pmf.searchlog';
  const SBUDGET = [[5000, 1], [10000, 2], [60000, 6], [300000, 20], [10800000, 200]]; // [window ms, most checks]
  const PC_WAIT = 8000; // longest wait for a slot
  const timeout = ms => (AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
  let memSlog = { s: [], hard: 0 };
  function readSlog(now) {
    let raw, l = null;
    try { raw = localStorage.getItem(SLOG); } catch (e) { raw = undefined; }
    if (raw === undefined) l = memSlog;
    else {
      try { l = JSON.parse(raw); } catch (e) { /* replaced below */ }
      if (!obj(l) || !Array.isArray(l.s)) l = { s: [], hard: 0 };
    }
    const top = SBUDGET[SBUDGET.length - 1][0];
    l.s = l.s.filter(t => typeof t === 'number' && t > now - top && t < now + 5000).sort((a, b) => a - b);
    l.hard = Math.min(num0(l.hard), now + top);
    return l;
  }
  function writeSlog(l) { memSlog = l; try { localStorage.setItem(SLOG, JSON.stringify(l)); } catch (e) { /* storage off */ } }
  const slock = fn => (navigator.locks ? navigator.locks.request('pmf-search', () => fn()) : Promise.resolve().then(fn));
  // takes a search slot (0), or says how long to wait for one
  const takeSearch = () => slock(() => {
    const now = Date.now(), l = readSlog(now);
    let wait = Math.max(0, l.hard - now);
    for (const [win, most] of SBUDGET) {
      const inWin = l.s.filter(t => now - t < win);
      if (inWin.length >= most) wait = Math.max(wait, inWin[inWin.length - most] + win - now + 250);
    }
    if (wait <= 0) { l.s.push(now); writeSlog(l); }
    return wait;
  });
  const holdSearch = until => slock(() => { const l = readSlog(Date.now()); l.hard = Math.max(l.hard, until); writeSlog(l); });
  // near a limit, or restricted: no checks until that window has passed
  function searchLimits(h) {
    const now = Date.now();
    let until = 0;
    for (const kind of ['account', 'ip']) {
      const rules = (h.get('x-rate-limit-' + kind) || '').split(','), states = (h.get('x-rate-limit-' + kind + '-state') || '').split(',');
      rules.forEach((r, i) => {
        const [max, period] = r.split(':').map(Number), [hits, , restricted] = (states[i] || '').split(':').map(Number);
        if (restricted > 0) until = Math.max(until, now + restricted * 1000);
        else if (max > 0 && period > 0 && hits >= max - Math.max(1, Math.ceil(max * 0.25))) until = Math.max(until, now + period * 1000);
      });
    }
    return until ? holdSearch(until) : Promise.resolve();
  }
  const retryMs = (h, dflt) => 1000 * (Number(h.get('retry-after')) || dflt);
  async function slot(takeOne) {
    const t0 = Date.now();
    for (;;) {
      const w = await takeOne();
      if (w <= 0) return 0;
      if (Date.now() - t0 + w > PC_WAIT) return w;
      await sleep(w);
    }
  }
  const none = () => ({ d: null, e: null, n: 0, l: [] });
  const CUR_RE = /^[a-z0-9-]{1,60}$/;
  const avg = l => l.reduce((s, v) => s + v, 0) / l.length;
  async function check(id, lg, alts) {
    if (!LG_RE.test(lg)) return { err: 1 };
    const q = await decodeId(id);
    if (!obj(q)) return { err: 1 };
    const league = leagueName(lg), vals = worth(league), ex = rate(league);
    let w = await slot(takeSearch);
    if (w > 0) return { wait: w };
    let r, j;
    try {
      r = await nativeFetch(location.origin + '/api/trade2/search/poe2/' + lg, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: q, sort: { price: 'asc' } }), signal: timeout(15000),
      });
      await searchLimits(r.headers);
      if (r.status === 429) { const ms = retryMs(r.headers, 60); await holdSearch(Date.now() + ms); return { wait: ms }; }
      j = await r.json();
    } catch (e) { return { err: 1 }; }
    if (!r.ok || !obj(j) || typeof j.id !== 'string' || !ID_RE.test(j.id) || !Array.isArray(j.result)) return { err: 1 };
    const ids = j.result.filter(x => typeof x === 'string' && ID_RE.test(x)).slice(0, 10);
    if (!ids.length) return none();
    // how many of the cheapest to average: 1 per 15 matches, 1 to 4
    const found = Number(j.total) >= ids.length && Number(j.total) < 1e9 ? Math.floor(Number(j.total)) : ids.length;
    const want = Math.min(4, Math.max(1, Math.floor(found / 15)));
    w = await slot(() => take(true));
    if (w > 0) return { wait: w };
    let items;
    try {
      const f = await nativeFetch(location.origin + '/api/trade2/fetch/' + ids.join(',') + '?query=' + j.id + '&realm=poe2',
        { credentials: 'same-origin', signal: timeout(15000) });
      limits(f.headers);
      if (f.status === 429) { hold(f.headers); return { wait: retryMs(f.headers, 10) }; }
      const fj = await f.json();
      if (!f.ok || !obj(fj) || !Array.isArray(fj.result)) return { err: 1 };
      items = fj.result;
    } catch (e) { return { err: 1 }; }
    const mv = await vals, xr = await ex;
    const m = Object.assign({}, mv || (xr > 0 ? { divine: 1, exalted: 1 / xr } : { divine: 1 }));
    const priced = []; // every listing with a price, in the site's order (cheapest first)
    for (const x of items) {
      const p = obj(x) && obj(x.listing) && obj(x.listing.price) ? x.listing.price : null;
      const a = p ? Number(p.amount) : 0, c = p && typeof p.currency === 'string' ? p.currency : '';
      if (!(a > 0 && a < 1e9) || !CUR_RE.test(c)) continue;
      priced.push({ a, c });
    }
    const pic = items.find(x => obj(x) && obj(x.item) && typeof x.item.icon === 'string');
    const ic = pic ? pic.item.icon : null; // a picture of the item, for the bookmark
    // a currency among the cheapest that poe.ninja has no value for in this league (mirrors in Runes of Aldur): the
    // same value in divines as in another league on poe.ninja (softcore first, 3 leagues at most)
    const head = priced.slice(0, want), xs = {};
    let miss = [...new Set(head.filter(x => !(m[x.c] > 0)).map(x => x.c))];
    if (mv && miss.length) {
      const hc = l => (/hardcore|\bhc\b|ssf/i.test(l) ? 1 : 0);
      const others = [...new Set(Array.isArray(alts) ? alts : [])]
        .filter(l => typeof l === 'string' && l && l.length <= 80 && l !== league).sort((x, y) => hc(x) - hc(y)).slice(0, 3);
      for (const o of others) {
        const ov = await worth(o);
        for (const c of miss) if (ov && ov[c] > 0) { m[c] = ov[c]; xs[c] = [ov[c], o]; }
        miss = miss.filter(c => !(m[c] > 0));
        if (!miss.length) break;
      }
    }
    if (head.some(x => !(m[x.c] > 0))) {
      // still no value: when the cheapest are all in that one currency, their average is given in it (a, c);
      // else the average would be wrong
      if (!head.every(x => x.c === head[0].c)) return { err: 1 };
      return { d: null, e: null, n: head.length, f: found, l: head.map(x => [x.a, x.c]), a: avg(head.map(x => x.a)), c: head[0].c, ic };
    }
    const got = priced.filter(x => m[x.c] > 0).map(x => ({ a: x.a, c: x.c, d: x.a * m[x.c] }));
    if (!got.length) return Object.assign(none(), { f: found, ic });
    got.sort((x, y) => x.d - y.d);
    const top = got.slice(0, want);
    const d = avg(top.map(x => x.d));
    const e = m.exalted > 0 ? d / m.exalted : null;
    // shown in the most valuable currency whose average is at least 1: one of the listings' currencies, divines or exalts
    const cands = [...new Set(top.map(x => x.c).concat('divine', 'exalted'))].filter(c => m[c] > 0).sort((x, y) => m[y] - m[x]);
    const c = cands.find(k => d / m[k] >= 0.9999) || cands[cands.length - 1];
    const x = [...new Set(top.map(y => y.c))].filter(k => xs[k]).map(k => [k, xs[k][0], xs[k][1]]);
    return Object.assign({ d, e, n: top.length, f: found, l: top.map(y => [y.a, y.c]), a: d / m[c], c, ic }, x.length ? { x } : {});
  }
  // { d: average in divines, e: in exalts, a: in currency c, n: listings averaged, f: matches, l: [[amount, currency]], x: values
  // taken from other leagues [[currency, divines, league]], ic: item picture; when they can't be valued but share a
  // currency, d and e are null }, or { wait: ms }, or { err }
  let pcChain = Promise.resolve();
  function price(id, lg, alts) {
    const p = pcChain.then(() => check(String(id || ''), String(lg || ''), alts));
    pcChain = p.catch(() => {});
    return p.catch(() => ({ err: 1 }));
  }

  /* ---------- lifecycle ---------- */
  function begin(cur) {
    begun = true;
    early = false;
    beat();
    cur.list.slice(1).forEach((e, i) => setTimeout(() => {
      if (state === cur && cur.list.includes(e) && !socks.has(e.k) && !leaving) connect(e);
    }, i * 250));
    emit();
    document.dispatchEvent(new Event('pmf-live-sync')); // edits made while starting apply now
  }
  function end() {
    if (state && bc) bc.postMessage({ a: 'end', id: TAB });
    stopSockets();
    queue.length = 0;
    state = null;
    begun = false;
    early = false;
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
  // newTab: run it in a new tab behind this one (this page stays as it is and keeps the focus); without the
  // extension, a tab the page opens itself (in front); when the browser blocks that too, in this tab
  async function launch(entries, lg, key, newTab) {
    if (pending || leaving || !LG_RE.test(String(lg))) return;
    const all = (entries || []).filter(b => obj(b) && typeof b.k === 'string' && ID_RE.test(String(b.id)));
    if (!all.length) return;
    pending = String(key);
    emit();
    const use = all.slice(0, MAX);
    const ids = await Promise.all(use.map(b => liveId(b, lg).catch(() => b.id)));
    const list = [];
    use.forEach((b, i) => { if (ID_RE.test(String(ids[i]))) list.push({ k: b.k, id: ids[i], c: list.length % COLORS, g: sigOf(b) }); });
    if (!list.length) { pending = null; emit(); return; }
    const path = '/trade2/search/poe2/' + lg + '/' + list[0].id + '/live';
    if (newTab) {
      const s = { key: String(key), lg, t: Date.now(), path: null, list, skip: all.slice(MAX).map(b => b.k) };
      let ok = false;
      try {
        localStorage.setItem(HAND, JSON.stringify({ path, t: Date.now(), s }));
        ok = await bgTab(path);
        if (!ok) { const w = window.open('about:blank', '_blank'); if (w) { w.location.replace(location.origin + path); ok = true; } }
      } catch (e) { ok = false; }
      pending = null;
      if (ok) { emit(); return; }
      try { localStorage.removeItem(HAND); } catch (e) { /* storage off */ }
    }
    pending = null;
    stopSockets();
    queue.length = 0;
    begun = false;
    state = { key: String(key), lg, t: Date.now(), path: null, list, skip: all.slice(MAX).map(b => b.k) };
    persist();
    emit();
    away(path, () => { stopSockets(); state = null; begun = false; colorOf.clear(); paint(); emit(); });
  }
  // one bookmark live, with its max price when that is on
  async function open(b, lg) {
    if (pending || leaving || !LG_RE.test(String(lg))) return;
    const id = await liveId(b, lg).catch(() => b.id);
    if (state) end(); else try { sessionStorage.removeItem(KEY); } catch (e) { /* storage off */ }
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
    for (const e of cur.list) if (e.g === null) { const b = all.find(x => x.k === e.k); if (b) e.g = sigOf(b); }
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
  // other tabs also hear which folder or bookmark this tab runs live, so their panels show it, and can stop it here
  let bc = null;
  const remote = new Map(); // other tab -> { key, t }
  const announce = () => { if (bc && state && begun && !leaving) bc.postMessage({ a: 'run', id: TAB, key: state.key }); };
  try {
    bc = new BroadcastChannel('pmf-live');
    bc.addEventListener('message', ev => {
      const d = ev.data;
      if (!obj(d)) return;
      if (d.q === 'who' && state && begun && !leaving && state.t === d.t) bc.postMessage({ a: 'me', t: d.t });
      else if (d.q === 'runs') announce();
      else if (d.q === 'stop' && state && begun && !leaving && state.key === d.key) stop();
      else if (d.a === 'run' && typeof d.id === 'string' && typeof d.key === 'string') {
        const had = remote.get(d.id);
        remote.set(d.id, { key: d.key, t: Date.now() });
        if (!had || had.key !== d.key) emit();
      } else if (d.a === 'end' && remote.delete(d.id)) emit();
    });
    bc.postMessage({ q: 'runs' });
    addEventListener('pagehide', () => { if (state) bc.postMessage({ a: 'end', id: TAB }); });
  } catch (e) { bc = null; }
  // folders and bookmarks running live in other tabs
  function elsewhere() {
    const now = Date.now(), keys = [];
    for (const [id, r] of remote) if (now - r.t > 8000) remote.delete(id); else keys.push(r.key);
    return keys;
  }
  const stopElsewhere = key => { if (bc) bc.postMessage({ q: 'stop', key: String(key) }); };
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
    if (!valid(s)) { if (s) end(); early = false; return; }
    s.list.forEach((e, i) => {
      if (!(Number.isInteger(e.c) && e.c >= 0 && e.c < COLORS)) e.c = i % COLORS;
      if (typeof e.g !== 'string') e.g = null; // unknown (saved by an older version)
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
      // only on the page this launch went to (the site may have re-encoded its id)
      const head = cur.list[0].id, idOf = x => String(x || '').split('/')[5];
      if (idOf(navPath) !== head && idOf(start) !== head && idOf(p) !== head) {
        const want = infoOf(head), have = infoOf(idOf(p));
        if (!(want && have && want.full === have.full)) {
          if ((want === undefined || have === undefined) && ++n < 60) return setTimeout(check, 250);
          return end();
        }
      }
      cur.path = p;
      persist();
      begin(cur);
    };
    emit();
    runElsewhere(cur.t).then(taken => {
      if (state !== cur) return;
      if (!taken) return check();
      state = null; // this tab keeps only the page's own live search
      early = false;
      try { sessionStorage.removeItem(KEY); } catch (e) { /* storage off */ }
      emit();
    });
  }
  // the page changes its URL when live search stops; it may also rewrite the search id
  let lastAnnounce = 0;
  setInterval(() => {
    if (state && begun && !leaving) beat();
    if (Date.now() - lastAnnounce > 3000) {
      lastAnnounce = Date.now();
      announce();
      // a running tab in the background may be held to one timer a minute; asked, it answers at once
      if (bc) bc.postMessage({ q: 'runs' });
      const n = remote.size;
      elsewhere();
      if (remote.size !== n) emit();
    }
    if (!state || !state.path || leaving) return;
    const p = location.pathname;
    if (p === state.path) return;
    if (isLivePath(p)) { state.path = p; persist(); } else end();
  }, 1000);
  new MutationObserver(() => { if (colorOf.size) paintSoon(); }).observe(document.documentElement, { childList: true, subtree: true });

  const onListings = f => { if (typeof f === 'function') heard.push(f); };
  window.__pmfLive = { launch, open, stop, sync, status, elsewhere, stopElsewhere, liveId, cachedLiveId, same, uncap, price, worth, onListings };

  (function wait(n) {
    const el = document.querySelector('#trade');
    const app = el && el.__vue_app__;
    const inst = el && el._vnode && el._vnode.component;
    if (app && inst && inst.proxy) {
      store = app.config.globalProperties.$store;
      siteApp = app;
      const top = inst.proxy.$root || inst.proxy;
      root = findSite(app) || (typeof top.notify === 'function' ? top : null);
      if (typeof store.subscribe === 'function') store.subscribe(onMutation);
      resume();
      return;
    }
    if (n < 200) setTimeout(() => wait(n + 1), 150);
  })(0);
})();
