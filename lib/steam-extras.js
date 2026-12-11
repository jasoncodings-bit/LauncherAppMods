// Steam extras: active user, per-game playtime, and non-Steam shortcuts.
// Everything here is read-only and returns empty results when files are missing.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parseBinaryVdf } = require('./vdf-binary');

const STEAMID64_BASE = 76561197960265728n;

// Case-insensitive child lookup in a parsed VDF object.
function ci(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  if (key in obj) return obj[key];
  const k = key.toLowerCase();
  for (const name of Object.keys(obj)) if (name.toLowerCase() === k) return obj[name];
  return undefined;
}
const ciPath = (obj, ...keys) => keys.reduce((o, k) => ci(o, k), obj);

const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };

function toAccountId(steamId64) {
  try {
    const id = BigInt(String(steamId64).trim());
    return id > STEAMID64_BASE ? String(id - STEAMID64_BASE) : String(id);
  } catch { return null; }
}

// Which userdata/<accountid> folder belongs to the signed-in Steam user.
// Order: loginusers.vdf MostRecent=1, then newest Timestamp, then the userdata
// folder whose localconfig.vdf changed most recently.
function getActiveSteamUser(steamPath, parseVdf) {
  if (!steamPath) return null;
  const userdata = path.join(steamPath, 'userdata');
  const valid = (acc) => acc && isDir(path.join(userdata, acc));

  const text = readText(path.join(steamPath, 'config', 'loginusers.vdf'));
  if (text) {
    const users = ci(parseVdf(text), 'users') || {};
    const list = Object.entries(users)
      .filter(([, u]) => u && typeof u === 'object')
      .map(([id64, u]) => ({ id64, acc: toAccountId(id64), recent: String(ci(u, 'MostRecent')) === '1', ts: Number(ci(u, 'Timestamp')) || 0 }));
    const recent = list.find((u) => u.recent && valid(u.acc));
    if (recent) return { accountId: recent.acc, steamId64: recent.id64 };
    const newest = list.filter((u) => valid(u.acc)).sort((a, b) => b.ts - a.ts)[0];
    if (newest) return { accountId: newest.acc, steamId64: newest.id64 };
  }

  let best = null;
  try {
    for (const d of fs.readdirSync(userdata)) {
      if (!/^\d+$/.test(d) || d === '0') continue;
      const t = mtime(path.join(userdata, d, 'config', 'localconfig.vdf'));
      if (t && (!best || t > best.t)) best = { acc: d, t };
    }
  } catch {}
  return best ? { accountId: best.acc, steamId64: String(BigInt(best.acc) + STEAMID64_BASE) } : null;
}

// Map appid -> { playtime (minutes), lastPlayed (ms) } from localconfig.vdf.
function readSteamPlaytime(steamPath, accountId, parseVdf) {
  const out = new Map();
  if (!steamPath || !accountId) return out;
  const text = readText(path.join(steamPath, 'userdata', accountId, 'config', 'localconfig.vdf'));
  if (!text) return out;
  let apps;
  try { apps = ciPath(parseVdf(text), 'UserLocalConfigStore', 'Software', 'Valve', 'Steam', 'apps'); } catch { return out; }
  if (!apps || typeof apps !== 'object') return out;
  for (const [appid, a] of Object.entries(apps)) {
    if (!a || typeof a !== 'object') continue;
    const playtime = Number(ci(a, 'Playtime')) || 0;
    const lastPlayed = (Number(ci(a, 'LastPlayed')) || 0) * 1000;
    if (playtime || lastPlayed) out.set(String(appid), { playtime, lastPlayed });
  }
  return out;
}

const unquote = (s) => String(s || '').trim().replace(/^"(.*)"$/, '$1').trim();
const normExe = (p) => { try { return path.resolve(unquote(p)).toLowerCase(); } catch { return String(p).toLowerCase(); } };

function findGridArt(gridDir, appid) {
  const art = {};
  if (!appid || !isDir(gridDir)) return art;
  const kinds = { cover: `${appid}p`, hero: `${appid}_hero`, logo: `${appid}_logo`, header: `${appid}` };
  for (const [k, base] of Object.entries(kinds)) {
    for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
      const f = path.join(gridDir, base + ext);
      if (fs.existsSync(f)) { art[k] = f; break; }
    }
  }
  return art;
}

// Parse shortcuts.vdf (binary) into plain shortcut records.
function parseShortcuts(buf) {
  const root = parseBinaryVdf(buf);
  const list = ci(root, 'shortcuts') || {};
  return Object.values(list)
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({
      appid: ci(s, 'appid') != null ? Number(ci(s, 'appid')) >>> 0 : null,
      name: String(ci(s, 'AppName') ?? ci(s, 'appname') ?? '').trim(),
      exe: unquote(ci(s, 'Exe') ?? ci(s, 'exe')),
      startDir: unquote(ci(s, 'StartDir')),
      launchOptions: String(ci(s, 'LaunchOptions') || '').trim(),
      icon: unquote(ci(s, 'icon')),
      hidden: Number(ci(s, 'IsHidden')) === 1,
    }))
    .filter((s) => s.name && s.exe);
}

// Non-Steam games the user added to Steam. `skipExes` is a Set of normalized exe paths
// (e.g. Launchpad's own custom games) that should not be listed twice.
// deps: { iconFor, fileUrl }
async function scanSteamShortcuts(steamPath, accountId, skipExes, deps) {
  if (!steamPath || !accountId) return [];
  const cfg = path.join(steamPath, 'userdata', accountId, 'config');
  let shortcuts;
  try { shortcuts = parseShortcuts(fs.readFileSync(path.join(cfg, 'shortcuts.vdf'))); } catch { return []; }
  const seen = new Set(skipExes || []);
  const out = [];
  for (const s of shortcuts) {
    if (s.hidden) continue; // hidden in Steam's own library too
    const key = normExe(s.exe);
    if (seen.has(key + '|' + s.launchOptions.toLowerCase()) || seen.has(key)) continue;
    seen.add(key + '|' + s.launchOptions.toLowerCase());
    if (/^[a-z][a-z0-9+.-]+:\/\//i.test(s.exe)) continue; // URL shortcuts (steam://, etc.) aren't launchable directly
    const exeExists = path.isAbsolute(s.exe) && fs.existsSync(s.exe);
    const art = findGridArt(path.join(cfg, 'grid'), s.appid);
    for (const k of Object.keys(art)) art[k] = deps.fileUrl(art[k]);
    let icon = null;
    if (s.icon && /\.(png|jpe?g|ico|webp)$/i.test(s.icon) && fs.existsSync(s.icon)) icon = deps.fileUrl(s.icon);
    else if (exeExists) icon = await deps.iconFor(s.exe);
    const id = s.appid ? `shortcut:${s.appid}` : `shortcut:${crypto.createHash('sha1').update(key + '|' + s.name).digest('hex').slice(0, 12)}`;
    out.push({
      id,
      source: 'shortcut',
      shortcutAppId: s.appid,
      name: s.name,
      exePath: s.exe,
      args: s.launchOptions,
      workDir: s.startDir && isDir(s.startDir) ? s.startDir : '',
      installDir: s.startDir && isDir(s.startDir) ? s.startDir : path.dirname(s.exe),
      size: 0,
      lastPlayed: 0,
      missing: !exeExists,
      icon,
      art,
    });
  }
  return out;
}

module.exports = { ci, ciPath, toAccountId, getActiveSteamUser, readSteamPlaytime, parseShortcuts, scanSteamShortcuts, normExe, unquote };
