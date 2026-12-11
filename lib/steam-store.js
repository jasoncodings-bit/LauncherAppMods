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

// getGame: (id) => game object from main.js' library map.
function register(getGame) {
  ipcMain.handle('getGameDetails', (_e, id, force) => getGameDetails(getGame(id), force));
}

module.exports = { register, getGameDetails };
