// Currency values from poe.ninja for price checks: what each currency is worth in divines, and the divine ->
// exalted rate. The trade page can't fetch them itself (poe.ninja sends no CORS headers), so bridge.js asks here.
// Values are kept 30 minutes per league, a failed lookup is not retried for 5 minutes, and requests for the same
// league share one fetch.
const TTL = 30 * 60 * 1000, FAIL_TTL = 5 * 60 * 1000;
const inflight = new Map();

// a live search launched from the trade page opens in a new tab next to it, without taking the focus
const LIVE_PATH = /^\/trade2\/search\/poe2\/[A-Za-z0-9%_.~!*'()-]+\/[A-Za-z0-9_-]+\/live$/;
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || msg.q !== 'pmf-tab') return;
  const from = sender && sender.tab;
  if (!from || typeof msg.path !== 'string' || msg.path.length > 8000 || !LIVE_PATH.test(msg.path)) { reply(false); return; }
  const o = { url: 'https://www.pathofexile.com' + msg.path, active: false, windowId: from.windowId, openerTabId: from.id };
  if (from.index >= 0) o.index = from.index + 1;
  chrome.tabs.create(o, t => reply(!chrome.runtime.lastError && !!t));
  return true;
});

// live searches in several tabs: the one with the newest find becomes the tab shown in its window. The window is
// never brought to the front (the game keeps the focus). A trade tab shown is left when it says it may be
// (bridge.js: not in use); any other page shown is always left
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.q !== 'pmf-found') return;
  const from = sender && sender.tab;
  if (!from || from.active || typeof from.id !== 'number' || from.id < 0) return;
  const show = () => chrome.tabs.update(from.id, { active: true }, () => void chrome.runtime.lastError);
  chrome.tabs.query({ active: true, windowId: from.windowId }, tabs => {
    const cur = !chrome.runtime.lastError && tabs && tabs[0];
    if (!cur || cur.id === from.id) return;
    chrome.tabs.sendMessage(cur.id, { q: 'pmf-leave' }, ok => {
      if (chrome.runtime.lastError || ok === true) show();
    });
  });
});

// the price log: every bookmark price check, kept for good in chrome.storage.local, one key per month (UTC):
// pmf.prices.YYYY-MM = [{ t, n, lg, a, c, d }] (see bookmarks.js logPrice). Appends run one after another here,
// so checks from several tabs can't overwrite each other.
const PRICES = 'pmf.prices.';
let priceQueue = Promise.resolve();
function priceRecord(r) {
  if (!r || typeof r !== 'object') return null;
  const t = Number(r.t), a = Number(r.a), d = r.d == null ? null : Number(r.d);
  if (!(t > 1e12) || t > Date.now() + 86400000 || !(a > 0) || a >= 1e9 || (d !== null && !(d > 0 && d < 1e9))) return null;
  if (typeof r.n !== 'string' || !r.n || r.n.length > 200 || typeof r.lg !== 'string' || !r.lg || r.lg.length > 80) return null;
  if (typeof r.c !== 'string' || !/^[a-z0-9-]{1,60}$/.test(r.c)) return null;
  return { t, n: r.n, lg: r.lg, a, c: r.c, d };
}
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.q !== 'pmf-price-log' || !sender || !sender.tab) return;
  const r = priceRecord(msg.r);
  if (!r) return;
  const day = new Date(r.t), key = PRICES + day.getUTCFullYear() + '-' + String(day.getUTCMonth() + 1).padStart(2, '0');
  priceQueue = priceQueue.then(() => new Promise(done => {
    chrome.storage.local.get(key, got => {
      const list = !chrome.runtime.lastError && got && Array.isArray(got[key]) ? got[key] : [];
      list.push(r);
      chrome.storage.local.set({ [key]: list }, () => { void chrome.runtime.lastError; done(); });
    });
  }));
});
// the panel's Clear: the whole price log goes (after any append still waiting)
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || msg.q !== 'pmf-price-clear' || !sender || !sender.tab) return;
  priceQueue = priceQueue.then(() => new Promise(done => {
    const end = ok => { done(); reply(ok); };
    chrome.storage.local.get(null, all => {
      if (chrome.runtime.lastError || !all) { end(false); return; }
      const keys = Object.keys(all).filter(k => k.indexOf(PRICES) === 0);
      if (!keys.length) { end(true); return; }
      chrome.storage.local.remove(keys, () => end(!chrome.runtime.lastError));
    });
  }));
  return true;
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || (msg.q !== 'pmf-rate' && msg.q !== 'pmf-values') || typeof msg.lg !== 'string' || !msg.lg || msg.lg.length > 80) return;
  let p = inflight.get(msg.lg);
  if (!p) {
    p = load(msg.lg).catch(() => null).finally(() => inflight.delete(msg.lg));
    inflight.set(msg.lg, p);
  }
  p.then(v => reply(msg.q === 'pmf-rate' ? (v && v.r) || null : (v && v.m) || null));
  return true;
});

// { r: exalted per divine, m: { currency id: value in divines } }
async function load(league) {
  const key = 'pmf.rate.' + league;
  const got = (await chrome.storage.local.get(key))[key] || {};
  const lastM = got.m && typeof got.m === 'object' ? got.m : null;
  const last = got.r > 0 ? { r: got.r, m: lastM } : null, now = Date.now();
  if ((last && lastM && now - got.t < TTL) || now - (got.f || 0) < FAIL_TTL) return last;
  let r = NaN, m = null;
  try {
    const res = await fetch('https://poe.ninja/poe2/api/economy/exchange/current/overview?league=' + encodeURIComponent(league) + '&type=Currency',
      { signal: AbortSignal.timeout(8000) });
    if (res.ok) {
      const d = await res.json();
      const core = d && d.core;
      if (core && core.primary === 'divine' && Array.isArray(d.lines)) {
        m = { divine: 1 };
        for (const l of d.lines) {
          if (l && typeof l.id === 'string' && /^[a-z0-9-]{1,60}$/.test(l.id) && l.primaryValue > 0 && isFinite(l.primaryValue)) m[l.id] = l.primaryValue;
        }
        m.divine = 1;
        r = core.rates ? Number(core.rates.exalted) : NaN;
        if (!(r > 0) && m.exalted > 0) r = 1 / m.exalted;
      }
    }
  } catch (e) { /* offline, slow or poe.ninja down */ }
  if (r > 0 && isFinite(r) && m) {
    await chrome.storage.local.set({ [key]: { r, m, t: Date.now() } });
    return { r, m };
  }
  // nothing (or a league poe.ninja doesn't track): keep the last good values, and don't ask again for a while
  await chrome.storage.local.set({ [key]: { r: last && last.r, m: lastM, t: got.t || 0, f: Date.now() } });
  return last;
}
