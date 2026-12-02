// Divine -> exalted rate from poe.ninja, for the max price of live searches. The trade page can't fetch it
// itself (poe.ninja sends no CORS headers), so bridge.js asks here. A rate is kept 30 minutes per league,
// a failed lookup is not retried for 5 minutes, and requests for the same league share one fetch.
const TTL = 30 * 60 * 1000, FAIL_TTL = 5 * 60 * 1000;
const inflight = new Map();

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || msg.q !== 'pmf-rate' || typeof msg.lg !== 'string' || !msg.lg || msg.lg.length > 80) return;
  let p = inflight.get(msg.lg);
  if (!p) {
    p = rate(msg.lg).catch(() => null).finally(() => inflight.delete(msg.lg));
    inflight.set(msg.lg, p);
  }
  p.then(reply);
  return true;
});

async function rate(league) {
  const key = 'pmf.rate.' + league;
  const got = (await chrome.storage.local.get(key))[key] || {};
  const last = got.r > 0 ? got.r : null, now = Date.now();
  if ((last && now - got.t < TTL) || now - (got.f || 0) < FAIL_TTL) return last;
  let r = NaN;
  try {
    const res = await fetch('https://poe.ninja/poe2/api/economy/exchange/current/overview?league=' + encodeURIComponent(league) + '&type=Currency',
      { signal: AbortSignal.timeout(8000) });
    if (res.ok) {
      const d = await res.json();
      const core = d && d.core;
      if (core && core.primary === 'divine') {
        r = core.rates ? Number(core.rates.exalted) : NaN;
        if (!(r > 0) && Array.isArray(d.lines)) {
          const ex = d.lines.find(l => l && l.id === 'exalted');
          r = ex && ex.primaryValue > 0 ? 1 / ex.primaryValue : NaN;
        }
      }
    }
  } catch (e) { /* offline, slow or poe.ninja down */ }
  if (r > 0 && isFinite(r)) {
    await chrome.storage.local.set({ [key]: { r, t: Date.now() } });
    return r;
  }
  // no rate (or a league poe.ninja doesn't track): keep the last good one, and don't ask again for a while
  await chrome.storage.local.set({ [key]: { r: last, t: got.t || 0, f: Date.now() } });
  return last;
}
