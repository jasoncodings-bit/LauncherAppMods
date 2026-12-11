// Optional GitHub token, used only for requests to api.github.com.
// Without one GitHub allows 60 API requests an hour per network; with one, 5,000.
//
// The token is encrypted with Electron's safeStorage (Windows DPAPI, tied to this Windows account)
// and stored as data.githubToken, outside `settings`, so it is never sent to the renderer.
const { ipcMain, safeStorage } = require('electron');

const API = 'https://api.github.com';
const UA = 'Launchpad-Launcher';
let ctx = null;
let cached = null; // decrypted token kept in memory once read ('' = none)

async function getToken() {
  if (cached !== null) return cached;
  const enc = ctx && ctx.loadData().githubToken;
  cached = '';
  if (enc) {
    try { cached = (await safeStorage.decryptStringAsync(Buffer.from(enc, 'base64'))).result || ''; } catch {}
  }
  return cached;
}

/** Headers for api.github.com requests. Never use these for other hosts. */
async function headers(extra = {}) {
  const h = { 'User-Agent': UA, Accept: 'application/vnd.github+json', ...extra };
  const t = await getToken();
  if (t) h.Authorization = `Bearer ${t}`;
  return h;
}

async function call(pathname, token) {
  const h = { 'User-Agent': UA, Accept: 'application/vnd.github+json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return fetch(API + pathname, { headers: h });
}

// /rate_limit doesn't count against the limit.
async function status(token) {
  if (token === undefined) token = await getToken();
  try {
    const r = await call('/rate_limit', token);
    if (r.status === 401) return { ok: false, hasToken: !!token, invalid: true, error: 'GitHub rejected this token. It may have expired or been revoked.' };
    if (!r.ok) return { ok: false, hasToken: !!token, error: `GitHub error ${r.status}` };
    const core = (await r.json()).resources.core;
    let login = null;
    if (token) {
      const u = await call('/user', token).catch(() => null);
      if (u && u.ok) login = (await u.json()).login || null;
    }
    return { ok: true, hasToken: !!token, login, limit: core.limit, remaining: core.remaining, resetAt: core.reset * 1000 };
  } catch {
    return { ok: false, hasToken: !!token, error: 'Couldn’t reach GitHub. Check your connection.' };
  }
}

function init(c) {
  ctx = c;
  ipcMain.handle('github:status', () => status());
  ipcMain.handle('github:setToken', async (_e, token) => {
    token = String(token || '').trim();
    if (!/^[A-Za-z0-9_]{20,255}$/.test(token)) return { ok: false, error: 'That doesn’t look like a GitHub token.' };
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return { ok: false, error: 'Windows can’t encrypt the token on this PC, so it wasn’t saved.' };
    const s = await status(token);
    if (!s.ok) return s;
    const data = ctx.loadData();
    data.githubToken = (await safeStorage.encryptStringAsync(token)).toString('base64');
    ctx.saveData(data);
    cached = token;
    return s;
  });
  ipcMain.handle('github:clearToken', () => {
    const data = ctx.loadData();
    delete data.githubToken;
    ctx.saveData(data);
    cached = '';
    return status('');
  });
}

module.exports = { init, headers, hasToken: async () => !!(await getToken()), forget: () => { cached = null; } };
