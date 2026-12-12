// Steam store details + news for the game details page.
// Responses are cached on disk (userData/cache/store/<appid>.json) so the page opens
// instantly and still works offline (stale cache is served when Steam can't be reached).
const { app, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const STORE_TTL = 7 * 24 * 3600 * 1000;
const NEWS_TTL = 6 * 3600 * 1000;
const TIMEOUT = 12000;
// Generic headers only: no cookies, no account info, nothing identifying.
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  Accept: 'application/json',
  'Accept-Language': 'en',
};

const cacheDir = () => path.join(app.getPath('userData'), 'cache', 'store');
const cacheFile = (appid) => path.join(cacheDir(), `${appid}.json`);

function readCache(appid) {
  try { return JSON.parse(fs.readFileSync(cacheFile(appid), 'utf8')) || {}; } catch { return {}; }
}
function writeCache(appid, data) {
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
    const tmp = cacheFile(appid) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, cacheFile(appid));
  } catch {}
}

async function getJson(url) {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT) });
  if (r.status === 429 || r.status === 403) throw new Error('Steam is limiting requests right now. Try again in a minute.');
  if (!r.ok) throw new Error(`Steam returned an error (HTTP ${r.status}).`);
  return r.json();
}

function friendlyError(e) {
  if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return 'Steam took too long to respond.';
  if (e && e.message === 'fetch failed') return 'Couldn’t reach Steam. Check your internet connection.';
  return (e && e.message) || String(e);
}

const strs = (a) => (Array.isArray(a) ? a.map(String).filter(Boolean) : []);
const descs = (a) => (Array.isArray(a) ? a.map((x) => x && String(x.description || '')).filter(Boolean) : []);

// List price (before any discount), in major units.
function pickPrice(d) {
  if (d.is_free) return { amount: 0, currency: '', free: true };
  const p = d.price_overview;
  if (!p || !Number.isFinite(Number(p.initial))) return null;
  return { amount: Number(p.initial) / 100, final: (Number(p.final) || 0) / 100, currency: String(p.currency || '') };
}

// Keep only what the page shows, so cache files stay small.
function pickStore(d) {
  return {
    name: String(d.name || ''),
    type: String(d.type || ''),
    short: String(d.short_description || ''),
    about: String(d.about_the_game || d.detailed_description || ''),
    developers: strs(d.developers),
    publishers: strs(d.publishers),
    release: d.release_date ? { date: String(d.release_date.date || ''), soon: !!d.release_date.coming_soon } : null,
    genres: descs(d.genres),
    categories: descs(d.categories),
    metacritic: d.metacritic && d.metacritic.score ? { score: Number(d.metacritic.score), url: String(d.metacritic.url || '') } : null,
    screenshots: (Array.isArray(d.screenshots) ? d.screenshots : [])
      .map((s) => ({ thumb: String(s.path_thumbnail || ''), full: String(s.path_full || '') }))
      .filter((s) => s.thumb && s.full),
    controller: String(d.controller_support || ''),
    website: String(d.website || ''),
    header: String(d.header_image || ''),
    price: pickPrice(d),
  };
}

async function fetchStore(appid) {
  const j = await getJson(`https://store.steampowered.com/api/appdetails?appids=${appid}&l=english`);
  const entry = j && j[appid];
  // success:false means there's no public store page (delisted, tools, betas...). Cache that too.
  return entry && entry.success && entry.data ? pickStore(entry.data) : null;
}

async function fetchNews(appid) {
  const j = await getJson(`https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${appid}&count=5&maxlength=400&format=json`);
  const items = (j && j.appnews && Array.isArray(j.appnews.newsitems)) ? j.appnews.newsitems : [];
  return items.map((n) => ({
    id: String(n.gid || ''),
    title: String(n.title || ''),
    url: String(n.url || ''),
    date: (Number(n.date) || 0) * 1000,
    feed: String(n.feedlabel || ''),
    contents: String(n.contents || ''),
  }));
}

// Fresh cache -> use it. Otherwise fetch; on failure fall back to stale cache if there is one.
async function section(cache, key, ttl, fetcher, force) {
  const c = cache[key];
  if (c && !force && Date.now() - c.at < ttl) return { value: c.value, at: c.at };
  try {
    const value = await fetcher();
    cache[key] = { at: Date.now(), value };
    cache.changed = true;
    return { value, at: cache[key].at };
  } catch (e) {
    if (c) return { value: c.value, at: c.at, stale: true, error: friendlyError(e) };
    throw e;
  }
}

const inflight = new Map();

async function loadDetails(appid, force) {
  const cache = readCache(appid);
  const [store, news] = await Promise.allSettled([
    section(cache, 'store', STORE_TTL, () => fetchStore(appid), force),
    section(cache, 'news', NEWS_TTL, () => fetchNews(appid), force),
  ]);
  if (cache.changed) { delete cache.changed; writeCache(appid, cache); }
  if (store.status === 'rejected') return { ok: false, steam: true, appid, error: friendlyError(store.reason) };
  const n = news.status === 'fulfilled' ? news.value : null;
  return {
    ok: true,
    steam: true,
    appid,
    store: store.value.value,
    news: n ? n.value : null,
    stale: !!(store.value.stale || (n && n.stale)),
    savedAt: store.value.at,
    staleReason: store.value.error || (n && n.error) || '',
  };
}

function getGameDetails(game, force) {
  if (!game) return { ok: false, error: 'Game not found.' };
  const appid = String(game.appid || '');
  if (game.source !== 'steam' || !/^\d+$/.test(appid)) return { ok: true, steam: false };
  const key = appid + (force ? ':force' : '');
  if (!inflight.has(key)) {
    inflight.set(key, loadDetails(appid, !!force).finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}

// ---------- store prices for the Value stats section ----------
// appdetails takes several appids at once when the only filter is price_overview, and the
// country code (cc) picks the regional store, so every answer comes back in that store's currency.
// Free games return `data: []` there (no is_free under that filter), so an app without a price is
// looked up once more in full to tell "free" apart from "not sold". Results are cached per cc+appid.
const PRICE_TTL = 3 * 24 * 3600 * 1000;
const NONE_TTL = 24 * 3600 * 1000;
const PRICE_BATCH = 20;
const REQUEST_GAP = 1100; // Steam allows roughly 200 appdetails calls per 5 minutes
const BACKOFF = 60 * 1000;
const PRICE_CACHE_MAX_AGE = 30 * 24 * 3600 * 1000;
const CURRENCY_RE = /^[A-Z]{3}$/;
const CC_RE = /^[A-Z]{2}$/;
const APPID_RE = /^\d{1,10}$/;

const priceCacheFile = () => path.join(app.getPath('userData'), 'cache', 'store-prices.json');
const priceKey = (cc, appid) => `${cc}:${appid}`;

// Only entries that are complete for the cc they are filed under count; anything else is refetched.
function validPriceEntry(e) {
  if (!e || typeof e !== 'object' || !Number.isFinite(e.at)) return false;
  if (e.none === true || e.free === true) return true;
  return Number.isFinite(e.amount) && e.amount >= 0 && typeof e.currency === 'string' && CURRENCY_RE.test(e.currency);
}

function readPriceCache(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && typeof j === 'object' && j.entries && typeof j.entries === 'object' ? j.entries : {};
  } catch { return {}; }
}
function writePriceCache(file, entries) {
  const now = Date.now();
  const keep = {};
  for (const [k, e] of Object.entries(entries)) if (validPriceEntry(e) && now - e.at < PRICE_CACHE_MAX_AGE) keep[k] = e;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ entries: keep }));
    fs.renameSync(tmp, file);
  } catch {}
}

// A cached entry for this cc that is still fresh, or null.
function cachedPrice(entries, cc, appid, now = Date.now()) {
  const e = entries[priceKey(cc, appid)];
  if (!validPriceEntry(e)) return null;
  const ttl = e.none ? NONE_TTL : PRICE_TTL;
  return now - e.at < ttl ? e : null;
}

// One appdetails?filters=price_overview answer -> per appid:
//   { status: 'price', amount, final, currency }  list price before any discount, major units
//   { status: 'none' }     the store page exists but shows no price (free, or not sold here)
//   { status: 'missing' }  no store page / not in the answer
function parsePriceBatch(json, appids) {
  const out = {};
  for (const id of appids) {
    const entry = json && typeof json === 'object' ? json[id] : null;
    if (!entry || entry.success !== true) { out[id] = { status: 'missing' }; continue; }
    const p = entry.data && !Array.isArray(entry.data) ? entry.data.price_overview : null;
    const currency = p && typeof p.currency === 'string' ? p.currency.toUpperCase() : '';
    const initial = p ? Number(p.initial ?? p.final) : NaN;
    if (!p || !CURRENCY_RE.test(currency) || !Number.isFinite(initial) || initial < 0) { out[id] = { status: 'none' }; continue; }
    const final = Number(p.final);
    out[id] = { status: 'price', amount: initial / 100, final: Number.isFinite(final) ? final / 100 : initial / 100, currency };
  }
  return out;
}

// is_free from a full appdetails answer: true, false, or null when unknown.
function parseIsFree(json, appid) {
  const entry = json && typeof json === 'object' ? json[appid] : null;
  if (!entry || entry.success !== true || !entry.data || Array.isArray(entry.data)) return null;
  return entry.data.is_free === true;
}

// A shared pace for every price request, so parallel calls can't exceed the rate.
let nextRequestAt = 0;
let blockedUntil = 0;
async function paced(sleep, now) {
  const t = now();
  if (t < blockedUntil) { const e = new Error('Steam is limiting requests right now. Try again in a minute.'); e.limited = true; throw e; }
  const at = Math.max(t, nextRequestAt);
  nextRequestAt = at + REQUEST_GAP;
  if (at > t) await sleep(at - t);
}

async function priceJson(url, deps) {
  await paced(deps.sleep, deps.now);
  const r = await deps.fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT) });
  if (r.status === 429 || r.status === 403) {
    blockedUntil = deps.now() + BACKOFF;
    const e = new Error('Steam is limiting requests right now. Try again in a minute.');
    e.limited = true;
    throw e;
  }
  if (!r.ok) throw new Error(`Steam returned an error (HTTP ${r.status}).`);
  return r.json();
}

// What the full details cache (game page) already knows about is_free, without a request.
function knownFree(appid) {
  const s = readCache(appid).store;
  const price = s && s.value && s.value.price;
  return price && price.free === true ? true : null;
}

// appids: numeric strings. cc: two-letter country code. Returns
//   { results: { [appid]: { amount, currency, free? } }, failed: { [appid]: reason }, at }
// reason: 'unavailable' (no store page), 'no-price' (page without a price), 'error', 'limited'.
async function fetchStorePrices(appids, cc, opts = {}) {
  const deps = {
    fetch: opts.fetch || ((...a) => fetch(...a)),
    sleep: opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))),
    now: opts.now || Date.now,
    knownFree: opts.knownFree || knownFree,
  };
  const file = opts.cacheFile || priceCacheFile();
  const country = String(cc || '').toUpperCase();
  if (!CC_RE.test(country)) throw new Error('Invalid country.');
  const ids = [...new Set((appids || []).map(String).filter((a) => APPID_RE.test(a)))];
  const entries = readPriceCache(file);
  const results = {};
  const failed = {};
  let changed = false;
  const stamp = deps.now();

  const settle = (id, e) => {
    if (e.none) failed[id] = e.reason || 'no-price';
    else if (e.free) results[id] = { amount: 0, currency: '', free: true };
    else results[id] = { amount: e.amount, currency: e.currency };
  };
  const store = (id, e) => { entries[priceKey(country, id)] = { at: stamp, ...e }; changed = true; settle(id, e); };

  const todo = [];
  for (const id of ids) {
    const c = opts.force ? null : cachedPrice(entries, country, id, stamp);
    if (c) settle(id, c); else todo.push(id);
  }

  const noPrice = [];
  let limited = false;
  for (let i = 0; i < todo.length; i += PRICE_BATCH) {
    const batch = todo.slice(i, i + PRICE_BATCH);
    if (limited) { for (const id of batch) failed[id] = 'limited'; continue; }
    let parsed;
    try {
      const url = `https://store.steampowered.com/api/appdetails?appids=${batch.join(',')}&cc=${country.toLowerCase()}&filters=price_overview`;
      parsed = parsePriceBatch(await priceJson(url, deps), batch);
    } catch (e) {
      if (e.limited) limited = true;
      for (const id of batch) failed[id] = e.limited ? 'limited' : 'error';
      continue;
    }
    for (const id of batch) {
      const p = parsed[id];
      if (p.status === 'price') store(id, { amount: Math.round(p.amount * 100) / 100, currency: p.currency });
      else if (p.status === 'missing') store(id, { none: true, reason: 'unavailable' });
      else noPrice.push(id);
    }
  }

  for (const id of noPrice) {
    if (deps.knownFree(id) === true) { store(id, { free: true }); continue; }
    if (limited) { failed[id] = 'limited'; continue; }
    try {
      const url = `https://store.steampowered.com/api/appdetails?appids=${id}&cc=${country.toLowerCase()}&l=english`;
      const json = await priceJson(url, deps);
      const free = parseIsFree(json, id);
      if (free === true) store(id, { free: true });
      else {
        const p = parsePriceBatch(json, [id])[id];
        if (p.status === 'price') store(id, { amount: Math.round(p.amount * 100) / 100, currency: p.currency });
        else store(id, { none: true, reason: free === null ? 'unavailable' : 'no-price' });
      }
    } catch (e) {
      if (e.limited) limited = true;
      failed[id] = e.limited ? 'limited' : 'error';
    }
  }

  if (changed) writePriceCache(file, entries);
  return { results, failed, at: stamp };
}

// getGame: (id) => game object from main.js' library map.
function register(getGame) {
  ipcMain.handle('getGameDetails', (_e, id, force) => getGameDetails(getGame(id), force));
}

module.exports = {
  register, getGameDetails, fetchStorePrices, parsePriceBatch, parseIsFree, cachedPrice, priceKey,
  _resetPacing: () => { nextRequestAt = 0; blockedUntil = 0; },
};
