// lpimg:// — serves remote art from a disk cache in userData/image-cache.
//   lpimg://steam/<appid>/<file>     -> https://cdn.cloudflare.steamstatic.com/steam/apps/<appid>/<file>
//   lpimg://img/?u=<encoded https url>  (allow-listed hosts only, e.g. raw.githubusercontent.com)
// Downloads once, then works offline. Concurrent requests share one download. 404s are remembered for
// a few days so missing art isn't re-requested every start. Total size is capped with LRU trimming.
// Stale entries are served immediately and refreshed in the background.
const { app, protocol, net } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const log = require('./log');
const { writeFileAtomic } = require('./store');

const SCHEME = 'lpimg';
let MAX_BYTES = 300 * 1024 * 1024; // change with configure({ maxBytes })
const MAX_FILE = 25 * 1024 * 1024;
const MISS_TTL = 3 * 864e5; // remember a 404 for 3 days
const FAIL_TTL = 60 * 1000; // network errors: retry after a minute
const REFRESH = { steam: 30 * 864e5, other: 864e5 }; // serve, then revalidate after this age
const ALLOWED_HOSTS = /^(cdn\.cloudflare\.steamstatic\.com|shared\.(cloudflare|akamai|fastly)\.steamstatic\.com|steamcdn-a\.akamaihd\.net|cdn\.akamai\.steamstatic\.com|raw\.githubusercontent\.com|user-images\.githubusercontent\.com)$/i;

// must run before app 'ready'
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

let dir = null;
let index = null; // key -> { url, type, size, at (fetched), used (last served), miss (until), status }
let total = 0;
let indexDirty = false;
let indexTimer = null;
const inflight = new Map();
const stats = { hits: 0, downloads: 0, misses: 0, errors: 0 };

const keyOf = (url) => crypto.createHash('sha1').update(url).digest('hex');
const fileOf = (key) => path.join(dir, key.slice(0, 2), key);

function loadIndex() {
  dir = path.join(app.getPath('userData'), 'image-cache');
  try { index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')) || {}; } catch { index = {}; }
  if (!index || typeof index !== 'object' || Array.isArray(index)) index = {};
  total = 0;
  // keys become file names (fileOf), so only sha1 hex keys are trusted
  for (const [k, e] of Object.entries(index)) {
    if (!/^[0-9a-f]{40}$/.test(k) || !e || typeof e !== 'object') { delete index[k]; continue; }
    total += Number(e.size) || 0;
  }
}

function saveIndexSoon() {
  indexDirty = true;
  if (indexTimer) return;
  indexTimer = setTimeout(async () => {
    indexTimer = null;
    if (!indexDirty) return;
    indexDirty = false;
    try { await writeFileAtomic(path.join(dir, 'index.json'), JSON.stringify(index)); } catch (e) { log.warn('image index save failed', e); }
  }, 2000);
}
function saveIndexSync() {
  if (!indexDirty || !dir) return;
  indexDirty = false;
  try { require('./store').writeFileAtomicSync(path.join(dir, 'index.json'), JSON.stringify(index), { fsync: false }); } catch {}
}

async function trim() {
  if (total <= MAX_BYTES) return;
  const files = Object.entries(index).filter(([, e]) => e.size).sort((a, b) => (a[1].used || 0) - (b[1].used || 0));
  for (const [k, e] of files) {
    if (total <= MAX_BYTES * 0.9) break;
    await fs.promises.rm(fileOf(k), { force: true }).catch(() => {});
    total -= e.size;
    delete index[k];
  }
  saveIndexSoon();
}

// Maps an lpimg:// URL to the real https URL, or null if not allowed.
function upstream(reqUrl) {
  const u = new URL(reqUrl);
  if (u.host === 'steam') {
    const m = u.pathname.match(/^\/(\d+)\/([\w.\-/]+)$/);
    return m && !m[2].includes('..') ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${m[1]}/${m[2]}` : null;
  }
  if (u.host === 'img') {
    const t = u.searchParams.get('u');
    try {
      const r = new URL(t);
      return r.protocol === 'https:' && ALLOWED_HOSTS.test(r.hostname) && !r.port && !r.username && !r.password ? r.href : null;
    } catch { return null; }
  }
  return null;
}

async function download(url, key) {
  let res;
  try {
    res = await net.fetch(url, { headers: { 'User-Agent': 'Launchpad-Launcher' } });
  } catch (e) {
    stats.errors++;
    return { error: e.message || String(e), status: 0 };
  }
  if (res.status === 404 || res.status === 410) {
    stats.misses++;
    return { status: res.status, miss: true };
  }
  const type = res.headers.get('content-type') || '';
  if (!res.ok || !/^image\//i.test(type)) {
    stats.errors++;
    return { status: res.status || 502, error: `HTTP ${res.status} ${type}` };
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_FILE) return { status: 502, error: 'too large' };
  const f = fileOf(key);
  await fs.promises.mkdir(path.dirname(f), { recursive: true });
  await writeFileAtomic(f, buf);
  stats.downloads++;
  return { status: 200, type, size: buf.length, buf };
}

// Fetches into the cache (deduped). Resolves to the index entry (or a failure record).
function fetchIntoCache(url, key) {
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const r = await download(url, key);
    const now = Date.now();
    const prev = index[key];
    if (r.status === 200) {
      if (prev && prev.size) total -= prev.size;
      index[key] = { url, type: r.type, size: r.size, at: now, used: now };
      total += r.size;
      saveIndexSoon();
      trim().catch(() => {});
    } else if (r.miss) {
      if (prev && prev.size) { total -= prev.size; fs.promises.rm(fileOf(key), { force: true }).catch(() => {}); }
      index[key] = { url, miss: now + MISS_TTL, status: r.status, at: now };
      saveIndexSoon();
    } else if (!(prev && prev.size)) {
      // network trouble and nothing cached: don't hammer the server
      index[key] = { url, miss: now + FAIL_TTL, status: r.status || 504, at: now, transient: true };
    }
    if (r.error) log.warn('image fetch failed', url, r.error);
    return { ...index[key], buf: r.buf };
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// The index is saved lazily; after a crash a downloaded file may exist without an entry. Re-index it
// (type sniffed from its first bytes) instead of downloading it again.
function sniff(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  return null;
}
async function adopt(url, key) {
  let fh;
  try {
    fh = await fs.promises.open(fileOf(key), 'r');
    const { size, mtimeMs } = await fh.stat();
    const b = Buffer.alloc(12);
    await fh.read(b, 0, 12, 0);
    const type = sniff(b);
    if (!type || !size) return null;
    index[key] = { url, type, size, at: mtimeMs, used: Date.now() };
    total += size;
    saveIndexSoon();
    return index[key];
  } catch {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

const notFound = (status = 404) => new Response(null, { status });
const headers = (type) => ({ 'content-type': type || 'application/octet-stream', 'cache-control': 'public, max-age=86400', 'access-control-allow-origin': '*' });

async function handle(req) {
  let url;
  try { url = upstream(req.url); } catch { url = null; }
  if (!url) return notFound(400);
  const key = keyOf(url);
  const now = Date.now();
  let e = index[key];

  if (!e) e = await adopt(url, key);
  if (e && e.miss) {
    if (e.miss > now) return notFound(e.status || 404);
    e = null; // miss expired: try again
  }
  if (e && e.size) {
    const f = fileOf(key);
    try {
      const res = await net.fetch(pathToFileURL(f).href);
      if (res.ok) {
        stats.hits++;
        if (now - (e.used || 0) > 60000) { e.used = now; saveIndexSoon(); }
        const maxAge = url.includes('steamstatic.com') ? REFRESH.steam : REFRESH.other;
        if (now - (e.at || 0) > maxAge) fetchIntoCache(url, key).catch(() => {}); // stale-while-revalidate
        return new Response(res.body, { status: 200, headers: headers(e.type) });
      }
    } catch {}
    // file vanished: drop the entry and re-download below
    total -= e.size;
    delete index[key];
  }

  const r = await fetchIntoCache(url, key);
  if (r.buf) return new Response(r.buf, { status: 200, headers: headers(r.type) });
  if (r.size) { // another request finished the download
    try { return new Response(await fs.promises.readFile(fileOf(key)), { status: 200, headers: headers(r.type) }); } catch {}
  }
  return notFound(r.status || 404);
}

function register() {
  loadIndex();
  protocol.handle(SCHEME, (req) => handle(req).catch((e) => { log.error('lpimg handler', e); return notFound(500); }));
  app.on('will-quit', saveIndexSync);
  process.on('exit', saveIndexSync);
  // prune expired misses once at startup
  const now = Date.now();
  for (const [k, e] of Object.entries(index)) if (e.miss && e.miss < now) { delete index[k]; indexDirty = true; }
  if (indexDirty) saveIndexSoon();
  trim().catch(() => {});
}

// For https URLs we know how to cache, returns the lpimg:// form (used by main-process code if needed).
function toCached(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && ALLOWED_HOSTS.test(u.hostname) && !u.port && !u.username && !u.password) return `${SCHEME}://img/?u=${encodeURIComponent(u.href)}`;
  } catch {}
  return url;
}

function configure({ maxBytes } = {}) {
  if (maxBytes > 0) { MAX_BYTES = maxBytes; if (index) trim().catch(() => {}); }
}

module.exports = {
  register, configure, toCached, stats, SCHEME, get totalBytes() { return total; },
  _test: { upstream, handle, loadIndex, get index() { return index; } },
};
