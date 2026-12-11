const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execSync, spawn } = require('child_process');
const { pathToFileURL } = require('url');
const shellFeatures = require('./lib/shell');
const extras = require('./lib/library-extras');

let win;
let library = new Map();

// ---------- persistent data ----------
const dataFile = () => path.join(app.getPath('userData'), 'launcher-data.json');
const DEFAULTS = { custom: [], favorites: [], hidden: [], played: {}, mods: {}, settings: { minimizeOnLaunch: true } };
const DEFAULT_MOD_REPO = 'jasoncodings-bit/LauncherAppMods';

function loadData() {
  try {
    const d = JSON.parse(fs.readFileSync(dataFile(), 'utf8'));
    return { ...DEFAULTS, ...d, settings: { ...DEFAULTS.settings, ...(d.settings || {}) } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}
function saveData(d) {
  fs.mkdirSync(path.dirname(dataFile()), { recursive: true });
  fs.writeFileSync(dataFile(), JSON.stringify(d, null, 2));
}

const fileUrl = (p) => pathToFileURL(p).href;
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };

async function iconFor(p) {
  try { return (await app.getFileIcon(p, { size: 'large' })).toDataURL(); } catch { return null; }
}

// ---------- Steam ----------
function parseVdf(text) {
  const re = /"((?:[^"\\]|\\.)*)"|([{}])/g;
  const root = {};
  const stack = [root];
  let key = null, m;
  while ((m = re.exec(text))) {
    if (m[2] === '{') {
      const o = {};
      stack[stack.length - 1][key] = o;
      stack.push(o);
      key = null;
    } else if (m[2] === '}') {
      stack.pop();
    } else {
      const s = m[1].replace(/\\(.)/g, '$1');
      if (key === null) key = s;
      else { stack[stack.length - 1][key] = s; key = null; }
    }
  }
  return root;
}

function getSteamPath() {
  const override = loadData().settings.steamPath;
  if (override && exists(path.join(override, 'steamapps'))) return path.normalize(override);
  try {
    const out = execSync('reg query "HKCU\\Software\\Valve\\Steam" /v SteamPath', { encoding: 'utf8', windowsHide: true });
    const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/);
    if (m && exists(m[1].trim())) return path.normalize(m[1].trim());
  } catch {}
  for (const p of ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam']) if (exists(p)) return p;
  return null;
}

const STEAM_ART = {
  'library_600x900.jpg': 'cover',
  'library_hero.jpg': 'hero',
  'logo.png': 'logo',
  'header.jpg': 'header',
};

function findSteamArt(cacheDir, appid) {
  const found = {};
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2) walk(full, depth + 1);
      else if (e.isFile() && STEAM_ART[e.name] && !found[STEAM_ART[e.name]]) found[STEAM_ART[e.name]] = full;
    }
  };
  walk(path.join(cacheDir, String(appid)), 0);
  // older Steam clients store art flat: <appid>_library_600x900.jpg
  for (const [file, k] of Object.entries(STEAM_ART)) {
    const flat = path.join(cacheDir, `${appid}_${file}`);
    if (!found[k] && exists(flat)) found[k] = flat;
  }
  for (const k of Object.keys(found)) found[k] = fileUrl(found[k]);
  return found;
}

const STEAM_SKIP = /redistributable|steamworks common|proton|steam linux runtime|steamvr performance test/i;

function scanSteam() {
  const steam = getSteamPath();
  if (!steam) return [];
  const libs = new Set([steam]);
  try {
    const vdf = parseVdf(fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8'));
    const folders = vdf.libraryfolders || vdf.LibraryFolders || {};
    for (const v of Object.values(folders)) {
      const p = typeof v === 'string' ? v : v && v.path;
      if (p && exists(p)) libs.add(path.normalize(p));
    }
  } catch {}

  const cacheDir = path.join(steam, 'appcache', 'librarycache');
  const games = new Map();
  for (const lib of libs) {
    const appsDir = path.join(lib, 'steamapps');
    let files = [];
    try { files = fs.readdirSync(appsDir).filter((f) => /^appmanifest_\d+\.acf$/.test(f)); } catch {}
    for (const f of files) {
      try {
        const st = parseVdf(fs.readFileSync(path.join(appsDir, f), 'utf8')).AppState;
        if (!st || !st.appid || !st.name) continue;
        if (STEAM_SKIP.test(st.name)) continue;
        if ((Number(st.StateFlags) & 4) === 0) continue; // not fully installed
        games.set(st.appid, {
          id: `steam:${st.appid}`,
          source: 'steam',
          appid: st.appid,
          name: st.name,
          installDir: path.join(appsDir, 'common', st.installdir || ''),
          size: Number(st.SizeOnDisk) || 0,
          lastPlayed: (Number(st.LastPlayed) || 0) * 1000,
          art: findSteamArt(cacheDir, st.appid),
        });
      } catch {}
    }
  }
  return [...games.values()];
}

// ---------- Epic ----------
async function scanEpic() {
  const dir = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';
  let files;
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.item')); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (m.bIsIncompleteInstall) continue;
      if (Array.isArray(m.AppCategories) && !m.AppCategories.includes('games')) continue;
      if (m.MainGameAppName && m.MainGameAppName !== m.AppName) continue; // DLC
      const exe = m.LaunchExecutable ? path.join(m.InstallLocation, m.LaunchExecutable) : null;
      const ref = encodeURIComponent(`${m.CatalogNamespace}:${m.CatalogItemId}:${m.AppName}`);
      out.push({
        id: `epic:${m.AppName}`,
        source: 'epic',
        name: m.DisplayName,
        installDir: m.InstallLocation,
        size: Number(m.InstallSize) || 0,
        lastPlayed: 0,
        launchUrl: `com.epicgames.launcher://apps/${ref}?action=launch&silent=true`,
        icon: exe && exists(exe) ? await iconFor(exe) : null,
        art: {},
      });
    } catch {}
  }
  return out;
}

// ---------- Custom (any exe / shortcut) ----------
async function scanCustom(data) {
  return Promise.all(
    data.custom.map(async (c) => ({
      id: c.id,
      source: 'custom',
      name: c.name,
      exePath: c.path,
      args: c.args || '',
      coverPath: c.cover || '',
      installDir: path.dirname(c.path),
      size: 0,
      lastPlayed: 0,
      missing: !exists(c.path),
      icon: exists(c.path) ? await iconFor(c.path) : null,
      art: c.cover && exists(c.cover) ? { cover: fileUrl(c.cover) } : {},
    }))
  );
}

async function scanAll() {
  const data = loadData();
  const games = [...scanSteam(), ...(await scanEpic()), ...(await scanCustom(data))];
  games.push(...(await extras.scan(data, games)));
  for (const g of games) {
    const p = data.played[g.id];
    if (p && p > (g.lastPlayed || 0)) g.lastPlayed = p;
  }
  extras.decorate(games, data);
  library = new Map(games.map((g) => [g.id, g]));
  return {
    games,
    favorites: data.favorites,
    hidden: data.hidden,
    settings: data.settings,
    steamFound: !!getSteamPath(),
    running: extras.running(),
  };
}

// ---------- launching ----------
function splitArgs(s) {
  return (s.match(/"[^"]*"|\S+/g) || []).map((a) => a.replace(/^"|"$/g, ''));
}

async function launch(id) {
  const g = library.get(id);
  if (!g) return { ok: false, error: 'Game not found' };
  try {
    if (g.source === 'steam') {
      await shell.openExternal(`steam://rungameid/${g.appid}`);
    } else if (g.launchUrl) { // Epic, Ubisoft
      await shell.openExternal(g.launchUrl);
      extras.launched(id);
    } else {
      if (!exists(g.exePath)) return { ok: false, error: 'File no longer exists' };
      if (path.extname(g.exePath).toLowerCase() === '.exe') {
        const child = spawn(g.exePath, splitArgs(g.args), {
          cwd: g.workDir || path.dirname(g.exePath),
          detached: true,
          stdio: 'ignore',
        });
        // e.g. games that need admin rights: let Windows handle it (shows UAC)
        child.on('error', () => shell.openPath(g.exePath));
        child.unref();
        extras.launched(id, child.pid);
      } else {
        const err = await shell.openPath(g.exePath);
        if (err) return { ok: false, error: err };
        extras.launched(id);
      }
    }
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }

  const data = loadData();
  data.played[id] = Date.now();
  saveData(data);
  g.lastPlayed = data.played[id];
  if (data.settings.minimizeOnLaunch && win) setTimeout(() => win.minimize(), 600);
  return { ok: true, lastPlayed: g.lastPlayed };
}

// ---------- Mods (from a GitHub repo) ----------
// Repo layout: any folder containing a mod.json is a mod. Every other file in that
// folder (except the preview image and README) gets copied into the game's folder.
let modsCache = new Map();
const modsExt = require('./lib/mods-manager');
const modsOffline = require('./lib/mods-cache').createModsCache(app);
const GH_HEADERS = { 'User-Agent': 'Launchpad-Launcher', Accept: 'application/vnd.github+json' };
const githubAuth = require('./lib/github-auth');
githubAuth.init({ loadData, saveData });

async function ghJson(url) {
  const r = await fetch(url, { headers: await githubAuth.headers() });
  if (r.ok) return r.json();
  if (r.status === 401) throw new Error('GitHub rejected your token. Update or remove it in Settings → Mods.');
  if (r.status === 403 || r.status === 429)
    throw new Error((await githubAuth.hasToken())
      ? 'GitHub is rate-limiting requests. Try again in a few minutes.'
      : 'GitHub is rate-limiting requests. Try again in a few minutes, or add a GitHub token in Settings → Mods.');
  if (r.status === 404) throw new Error('Mod repo not found.');
  throw new Error(`GitHub error ${r.status}`);
}

function safeRel(p) {
  const n = path.posix.normalize(String(p || '').replace(/\\/g, '/')).replace(/^\/+/, '');
  if (n === '.' || n === '') return '';
  if (n === '..' || n.startsWith('../')) throw new Error(`Unsafe path in mod: ${p}`);
  return n;
}
const isInside = (root, p) => p === root || p.startsWith(root + path.sep);

function matchGame(mod) {
  const games = [...library.values()];
  if (mod.steamAppId) {
    const g = games.find((x) => x.source === 'steam' && String(x.appid) === String(mod.steamAppId));
    if (g) return g;
  }
  const n = String(mod.game || '').trim().toLowerCase();
  return n ? games.find((x) => x.name.toLowerCase() === n) || null : null;
}

function decorateMods() {
  const data = loadData();
  return [...modsCache.values()].map((m) => {
    const g = m.broken ? null : matchGame(m);
    const { fileUrls, ...rest } = m;
    return {
      ...rest,
      gameId: g ? g.id : null,
      gameName: g ? g.name : m.game || (m.steamAppId ? `Steam app ${m.steamAppId}` : 'Unknown game'),
      installedVersion: data.mods[m.id] ? data.mods[m.id].version || '?' : null,
      disabled: !!(data.mods[m.id] && data.mods[m.id].disabled),
      needsBepInEx: !m.broken && needsBepInEx(m),
      bepinexReady: !!(g && g.installDir && hasBepInEx(g.installDir)),
    };
  });
}

async function fetchMods() {
  const repo = loadData().settings.modRepo || DEFAULT_MOD_REPO;
  // "HEAD" is the repo's default branch, so one API call is enough (unauthenticated GitHub allows 60/hour).
  // File contents come from raw.githubusercontent.com, which isn't API rate-limited.
  const branch = 'HEAD';
  const tree = await ghJson(`https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`);
  const blobs = tree.tree.filter((t) => t.type === 'blob').map((t) => t.path);
  const raw = (p) => `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${p.split('/').map(encodeURIComponent).join('/')}`;
  const manifests = blobs.filter((p) => path.posix.basename(p).toLowerCase() === 'mod.json');

  const mods = await Promise.all(
    manifests.map(async (mp) => {
      const dir = path.posix.dirname(mp);
      const prefix = dir === '.' ? '' : dir + '/';
      const id = dir === '.' ? '(root)' : dir;
      try {
        const r = await fetch(raw(mp));
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = JSON.parse((await r.text()).replace(/^﻿/, ''));
        const inDir = blobs.filter((p) => p.startsWith(prefix) && p !== mp).map((p) => p.slice(prefix.length));
        const image = j.image
          ? safeRel(j.image)
          : inDir.find((f) => /^(thumbnail|cover|preview|icon|banner)\.(png|jpe?g|webp|gif)$/i.test(f));
        const files = Array.isArray(j.files)
          ? j.files.map(safeRel).filter(Boolean)
          : inDir.filter((f) => f !== image && !/^readme(\.\w+)?$/i.test(f));
        const missing = files.filter((f) => !inDir.includes(f));
        const readme = inDir.find((f) => /^readme(\.md|\.markdown|\.txt)?$/i.test(f));
        return {
          id,
          name: j.name || path.posix.basename(dir),
          description: j.description || '',
          version: j.version != null ? String(j.version) : '',
          author: j.author || '',
          game: j.game || '',
          steamAppId: j.steamAppId || null,
          category: j.category || '',
          tags: Array.isArray(j.tags) ? j.tags.map(String) : [],
          requires: j.requires || '',
          loader: j.loader || '',
          installPath: safeRel(j.installPath || ''),
          files,
          imageUrl: image ? raw(prefix + image) : null,
          readmeUrl: readme ? raw(prefix + readme) : null,
          baseUrl: raw(prefix),
          pageUrl: `https://github.com/${repo}/tree/${branch}/${dir === '.' ? '' : dir}`,
          link: /^https:\/\//i.test(j.link || '') ? j.link : '',
          error: missing.length ? `Missing files in repo: ${missing.join(', ')}` : '',
          fileUrls: Object.fromEntries(files.map((f) => [f, raw(prefix + f)])),
        };
      } catch (e) {
        return { id, broken: true, name: id, error: `Couldn’t read mod.json (${e.message})`, tags: [], files: [] };
      }
    })
  );
  modsCache = new Map(mods.map((m) => [m.id, m]));
  modsOffline.saveList(repo, mods);
  return { repo, mods: decorateMods() };
}

// ---------- BepInEx auto-setup ----------
const BEPINEX_FALLBACK = '5.4.23.6';
const needsBepInEx = (mod) => /bepinex/i.test(`${mod.loader || ''} ${mod.requires || ''}`);
const hasBepInEx = (dir) =>
  exists(path.join(dir, 'BepInEx', 'core', 'BepInEx.dll')) || exists(path.join(dir, 'BepInEx', 'core', 'BepInEx.Core.dll'));

function findUnityExe(dir) {
  let files;
  try { files = fs.readdirSync(dir); } catch { return null; }
  const exe = files.find((f) => f.toLowerCase().endsWith('.exe') && files.includes(f.slice(0, -4) + '_Data'));
  return exe ? path.join(dir, exe) : null;
}

function exeArch(p) {
  try {
    const fd = fs.openSync(p, 'r');
    const b = Buffer.alloc(4096);
    fs.readSync(fd, b, 0, 4096, 0);
    fs.closeSync(fd);
    return b.readUInt16LE(b.readUInt32LE(0x3c) + 4) === 0x14c ? 'x86' : 'x64';
  } catch {
    return 'x64';
  }
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(err.trim() || `${path.basename(cmd)} exited with ${c}`))));
  });
}

async function installBepInEx(dir) {
  if (exists(path.join(dir, 'GameAssembly.dll')))
    throw new Error('This game uses IL2CPP, which needs BepInEx 6. Set that up manually first.');
  const exe = findUnityExe(dir);
  if (!exe) throw new Error('This doesn’t look like a Unity game, so BepInEx can’t be set up automatically.');
  const arch = exeArch(exe);

  let url;
  try {
    const rels = await ghJson('https://api.github.com/repos/BepInEx/BepInEx/releases?per_page=20');
    const rel = rels.find((r) => /^v5\./.test(r.tag_name) && !r.prerelease && !r.draft);
    const asset = rel && rel.assets.find((a) => new RegExp(`^BepInEx_(win_)?${arch}_[\\d.]+\\.zip$`, 'i').test(a.name));
    if (asset) url = asset.browser_download_url;
  } catch {}
  url ||= `https://github.com/BepInEx/BepInEx/releases/download/v${BEPINEX_FALLBACK}/BepInEx_win_${arch}_${BEPINEX_FALLBACK}.zip`;

  const r = await fetch(url, { headers: { 'User-Agent': GH_HEADERS['User-Agent'] } });
  if (!r.ok) throw new Error(`Couldn’t download BepInEx (HTTP ${r.status})`);
  const zip = path.join(app.getPath('temp'), `launchpad-bepinex-${Date.now()}.zip`);
  fs.writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
  try {
    // Windows' own tar (bsdtar) unpacks .zip files; Git's tar on PATH can't.
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    await run(tar, ['-xf', zip, '-C', dir]);
  } catch (e) {
    if (/denied|permission/i.test(e.message)) throw new Error('Windows blocked writing to the game folder.');
    throw new Error(`Couldn’t unpack BepInEx: ${e.message}`);
  } finally {
    fs.rmSync(zip, { force: true });
  }
  if (!hasBepInEx(dir)) throw new Error('BepInEx didn’t unpack properly.');
  fs.mkdirSync(path.join(dir, 'BepInEx', 'plugins'), { recursive: true });
}

function removeModFiles(rec) {
  rec = modsExt.removalLayout(rec); // a disabled mod's files are at <dest>.disabled
  for (const { dest, backup } of [...rec.files].reverse()) {
    try {
      fs.rmSync(dest, { force: true });
      if (backup && exists(backup)) fs.renameSync(backup, dest);
    } catch {}
  }
}

async function installMod(id) {
  const mod = modsCache.get(id);
  if (!mod || mod.broken) throw new Error('Mod not found. Try refreshing.');
  if (mod.error) throw new Error(mod.error);
  const game = matchGame(mod);
  if (!game) throw new Error(`You need ${mod.game || 'the game this mod is for'} installed first.`);
  if (!game.installDir || !exists(game.installDir)) throw new Error('Couldn’t find the game’s folder.');
  if (!mod.files.length) throw new Error('This mod has no files to install.');

  let bepinex = false;
  if (needsBepInEx(mod) && !hasBepInEx(game.installDir)) {
    await installBepInEx(game.installDir);
    bepinex = true;
  }

  const data = loadData();
  const wasDisabled = !!(data.mods[id] && data.mods[id].disabled);
  if (data.mods[id]) { // updating: take the old version out first
    removeModFiles(data.mods[id]);
    delete data.mods[id];
    saveData(data);
  }

  const root = path.resolve(game.installDir);
  const target = path.resolve(root, mod.installPath);
  if (!isInside(root, target)) throw new Error('Mod tried to install outside the game folder.');

  const written = [];
  try {
    for (const f of mod.files) {
      const dest = path.resolve(target, f);
      if (!isInside(root, dest)) throw new Error(`Unsafe file path: ${f}`);
      const r = await fetch(mod.fileUrls[f]);
      if (!r.ok) throw new Error(`Download failed for ${f} (HTTP ${r.status})`);
      const buf = Buffer.from(await r.arrayBuffer());
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      let backup = null;
      if (exists(dest) && !exists(dest + '.launchpad-backup')) {
        backup = dest + '.launchpad-backup';
        fs.renameSync(dest, backup);
      }
      fs.writeFileSync(dest, buf);
      written.push({ dest, backup });
    }
  } catch (e) {
    removeModFiles({ files: written });
    if (e.code === 'EPERM' || e.code === 'EACCES') throw new Error('Windows blocked writing to the game folder.');
    throw e;
  }
  data.mods[id] = { version: mod.version, gameId: game.id, files: written, installedAt: Date.now(), name: mod.name };
  saveData(data);
  if (wasDisabled) try { modsExt.setModEnabled(id, false); } catch {} // an update keeps the mod switched off
  return { bepinex };
}

function uninstallMod(id) {
  const data = loadData();
  if (data.mods[id]) removeModFiles(data.mods[id]);
  delete data.mods[id];
  saveData(data);
}

const wrap = (fn) => async (...a) => {
  try { const res = await fn(...a); return { ok: true, ...(res || {}), mods: decorateMods() }; }
  catch (e) { return { ok: false, error: e.message || String(e) }; }
};

ipcMain.handle('getMods', async () => {
  try { return { ok: true, ...(await fetchMods()) }; }
  catch (e) {
    const repo = loadData().settings.modRepo || DEFAULT_MOD_REPO;
    const cached = modsOffline.loadList(repo); // offline / rate-limited: show the last list we saw
    if (cached) {
      modsCache = new Map(cached.mods.map((m) => [m.id, m]));
      return { ok: true, offline: true, cachedAt: cached.savedAt, error: e.message || String(e), repo, mods: decorateMods() };
    }
    return { ok: false, error: e.message || String(e), repo };
  }
});
ipcMain.handle('installMod', (_e, id) => wrap(installMod)(id));
ipcMain.handle('uninstallMod', (_e, id) => wrap(uninstallMod)(id));
ipcMain.handle('openUrl', (_e, url) => {
  if (/^https:\/\//i.test(url)) shell.openExternal(url);
});
modsExt.register({
  ipcMain, shell, loadData, saveData, isInside, hasBepInEx, decorateMods, cache: modsOffline,
  getLibrary: () => library,
  getMod: (id) => modsCache.get(id),
  getRepo: () => loadData().settings.modRepo || DEFAULT_MOD_REPO,
});

// ---------- IPC ----------
extras.init({ getSteamPath, parseVdf, iconFor, fileUrl, loadData, saveData, getLibrary: () => library, getWin: () => win });
ipcMain.handle('getLibrary', () => scanAll());
ipcMain.handle('launch', (_e, id) => launch(id));

ipcMain.handle('toggleList', (_e, list, id) => {
  if (!['favorites', 'hidden'].includes(list)) return [];
  const data = loadData();
  const set = new Set(data[list]);
  set.has(id) ? set.delete(id) : set.add(id);
  data[list] = [...set];
  saveData(data);
  return data[list];
});

ipcMain.handle('pickFile', async (_e, kind) => {
  const filters =
    kind === 'image'
      ? [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }]
      : [{ name: 'Games & shortcuts', extensions: ['exe', 'lnk', 'url', 'bat', 'cmd'] }, { name: 'All files', extensions: ['*'] }];
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  return { path: p, name: path.basename(p, path.extname(p)), url: fileUrl(p) };
});

ipcMain.handle('saveCustom', (_e, g) => {
  const data = loadData();
  const entry = { id: g.id || `custom:${crypto.randomUUID()}`, name: g.name, path: g.path, args: g.args || '', cover: g.cover || '' };
  const i = data.custom.findIndex((c) => c.id === entry.id);
  if (i >= 0) data.custom[i] = entry; else data.custom.push(entry);
  saveData(data);
  return entry.id;
});

ipcMain.handle('removeCustom', (_e, id) => {
  const data = loadData();
  data.custom = data.custom.filter((c) => c.id !== id);
  data.favorites = data.favorites.filter((f) => f !== id);
  data.hidden = data.hidden.filter((f) => f !== id);
  delete data.played[id];
  saveData(data);
});

ipcMain.handle('openFolder', (_e, id) => {
  const g = library.get(id);
  if (g && g.installDir) shell.openPath(g.installDir);
});

ipcMain.handle('openSteam', (_e, id, where) => {
  const g = library.get(id);
  if (!g || g.source !== 'steam') return;
  const url = where === 'store' ? `steam://store/${g.appid}` : `steam://nav/games/details/${g.appid}`;
  shell.openExternal(url);
});

require('./lib/steam-store').register((id) => library.get(id)); // game details page

ipcMain.handle('setSetting', (_e, key, value) => {
  const data = loadData();
  data.settings[key] = value;
  saveData(data);
  return data.settings;
});

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    ...shellFeatures.windowBounds({ width: 1380, height: 860 }),
    minWidth: 920,
    minHeight: 600,
    show: false,
    backgroundColor: '#111214',
    title: 'Launchpad',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#111214', symbolColor: '#a8a9b0', height: 36 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  shellFeatures.attachWindow(win);
  // Couch mode: F11 toggles it. Handled here so the default menu's fullscreen accelerator doesn't take it.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11' && !input.isAutoRepeat && !input.alt && !input.control) {
      e.preventDefault();
      win.webContents.send('couch:toggle');
    }
  });
}

// Couch mode: fullscreen on enter, back to the previous window state on exit
ipcMain.handle('setFullscreen', (_e, on) => {
  if (!win || win.isDestroyed()) return false;
  if (!!on !== win.isFullScreen()) win.setFullScreen(!!on);
  return !!on;
});


const primary = shellFeatures.init({
  getWin: () => win, loadData, saveData, launch, getSteamPath,
  getGames: () => [...library.values()], defaultModRepo: DEFAULT_MOD_REPO,
});
if (primary) app.whenReady().then(createWindow).then(() => extras.start());
app.on('before-quit', () => extras.flush());
app.on('window-all-closed', () => app.quit());
