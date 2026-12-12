const { app, BrowserWindow, ipcMain, shell, dialog, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execSync, execFile, spawn } = require('child_process');
const { pathToFileURL } = require('url');
const shellFeatures = require('./lib/shell');
const extras = require('./lib/library-extras');
const log = require('./lib/log');
log.installCrashHandlers();
const imageCache = require('./lib/image-cache'); // registers the lpimg scheme (must be before ready)
const iconCache = require('./lib/icon-cache');
const libraryCache = require('./lib/library-cache');
const collections = require('./lib/collections');
const activity = require('./lib/activity');
const prices = require('./lib/prices');
const theme = require('./lib/theme');

let win;
let library = new Map();

const sendToWindow = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };

// ---------- persistent data ----------
const dataFile = () => path.join(app.getPath('userData'), 'launcher-data.json');
const DEFAULTS = { custom: [], favorites: [], hidden: [], collections: [], played: {}, mods: {}, settings: { minimizeOnLaunch: true } };
const DEFAULT_MOD_REPO = 'jasoncodings-bit/LauncherAppMods';

// Atomic writes, .bak recovery and merging of overlapping saves: lib/store.js.
const store = require('./lib/store').create(
  dataFile,
  (d) => ({ ...DEFAULTS, ...d, settings: { ...DEFAULTS.settings, ...(d.settings || {}) } }),
  () => structuredClone(DEFAULTS)
);
function loadData() {
  return store.load();
}
function saveData(d) {
  store.save(d);
}

const fileUrl = (p) => pathToFileURL(p).href;
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const fsp = fs.promises;
const existsAsync = (p) => fsp.access(p).then(() => true, () => false);
const { iconFor } = iconCache; // cached by path + mtime

// ---------- Steam ----------
const steamScan = require('./lib/steam-scan');
const parseVdf = steamScan.parseVdf;

// getSteamPath() is synchronous for its callers. Scans use getSteamPathAsync(), which reads the
// registry without blocking; once either one has found Steam, the path is cached.
let steamPathCache; // undefined = not resolved yet
// Settings → Library → Steam folder override (lib/shell.js); checked before the cached auto-detected path.
function steamOverride() {
  const o = loadData().settings.steamPath;
  return o && exists(path.join(o, 'steamapps')) ? path.normalize(o) : null;
}
function getSteamPath() {
  const override = steamOverride();
  if (override) return override;
  if (steamPathCache !== undefined) return steamPathCache;
  try {
    const out = execSync('reg query "HKCU\\Software\\Valve\\Steam" /v SteamPath', { encoding: 'utf8', windowsHide: true });
    const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/);
    if (m && exists(m[1].trim())) return (steamPathCache = path.normalize(m[1].trim()));
  } catch {}
  for (const p of ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam']) if (exists(p)) return (steamPathCache = p);
  return null;
}
let steamPathPromise = null;
function getSteamPathAsync() {
  const override = steamOverride();
  if (override) return Promise.resolve(override);
  if (steamPathCache) return Promise.resolve(steamPathCache);
  steamPathPromise ||= new Promise((resolve) => {
    execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { windowsHide: true }, (_err, out) => resolve(String(out || '')));
  }).then(async (out) => {
    const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/);
    if (m && (await existsAsync(m[1].trim()))) return path.normalize(m[1].trim());
    for (const p of ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam']) if (await existsAsync(p)) return p;
    return null;
  }).then((p) => {
    steamPathPromise = null; // not found: look again next scan
    if (p) steamPathCache = p;
    return p;
  });
  return steamPathPromise;
}

async function scanSteam() {
  return steamScan.scanSteamLibraries(await getSteamPathAsync(), { fileUrl, log });
}

// ---------- Epic ----------
async function scanEpic() {
  const dir = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';
  let files;
  try { files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.item')); } catch { return []; }
  const out = await Promise.all(files.map(async (f) => {
    try {
      const m = JSON.parse((await fsp.readFile(path.join(dir, f), 'utf8')).replace(/^\uFEFF/, ''));
      if (m.bIsIncompleteInstall) return null;
      if (Array.isArray(m.AppCategories) && !m.AppCategories.includes('games')) return null;
      if (m.MainGameAppName && m.MainGameAppName !== m.AppName) return null; // DLC
      if (!m.AppName || !m.DisplayName) return null;
      const exe = m.LaunchExecutable ? path.join(m.InstallLocation, m.LaunchExecutable) : null;
      const ref = encodeURIComponent(`${m.CatalogNamespace}:${m.CatalogItemId}:${m.AppName}`);
      return {
        id: `epic:${m.AppName}`,
        source: 'epic',
        name: m.DisplayName,
        installDir: m.InstallLocation,
        size: Number(m.InstallSize) || 0,
        lastPlayed: 0,
        launchUrl: `com.epicgames.launcher://apps/${ref}?action=launch&silent=true`,
        icon: exe ? await iconFor(exe) : null, // iconFor returns null for missing files
        art: {},
      };
    } catch (e) {
      log.warn(`skipping Epic manifest ${f}:`, e.message);
      return null;
    }
  }));
  return out.filter(Boolean);
}

// ---------- Custom (any exe / shortcut) ----------
async function scanCustom(data) {
  return Promise.all(
    data.custom.map(async (c) => {
      const [present, coverOk] = await Promise.all([existsAsync(c.path), c.cover ? existsAsync(c.cover) : false]);
      return {
        id: c.id,
        source: 'custom',
        name: c.name,
        exePath: c.path,
        args: c.args || '',
        coverPath: c.cover || '',
        installDir: path.dirname(c.path),
        size: 0,
        lastPlayed: 0,
        missing: !present,
        icon: present ? await iconFor(c.path) : null,
        art: coverOk ? { cover: fileUrl(c.cover) } : {},
      };
    })
  );
}

// Library payload fields that change without a rescan. lib/library-cache.js applies them to
// every result it hands out, so a cached library is never behind on them.
function liveState(data) {
  return {
    favorites: data.favorites,
    hidden: data.hidden,
    collections: collections.normalize(data.collections),
    settings: data.settings,
    running: extras.running(),
    runningDetails: extras.runningDetails(),
  };
}

async function scanAll() {
  const data = loadData();
  // Scanners run in parallel; one that throws is logged and its last known games are kept.
  const lastKnown = (src) => [...library.values()].filter((g) => g.source === src);
  const parts = await Promise.all([
    log.safe('Steam scan', scanSteam, lastKnown('steam')),
    log.safe('Epic scan', scanEpic, lastKnown('epic')),
    log.safe('custom scan', () => scanCustom(data), lastKnown('custom')),
  ]);
  const games = parts.flat().filter((g) => g && g.id && g.name);
  // extra sources (Steam shortcuts, GOG, Ubisoft) from lib/library-extras.js
  games.push(...(await log.safe('extra sources scan', () => extras.scan(data, games), [])).filter((g) => g && g.id && g.name));
  // the user's own games installed from the repo (lib/repo-games.js)
  games.push(...(await log.safe('repo games scan', async () => repoGames.scan(data), lastKnown('repo'))));
  for (const g of games) {
    const p = data.played[g.id];
    if (p && p > (g.lastPlayed || 0)) g.lastPlayed = p;
  }
  extras.decorate(games, data);
  library = new Map(games.map((g) => [g.id, g]));
  const steamFound = !!(await getSteamPathAsync());
  return { games, steamFound, ...liveState(loadData()) };
}

// ---------- launching ----------
const { launchGame } = require('./lib/launch');
const guards = require('./lib/ipc-guards');

async function launch(id) {
  const g = typeof id === 'string' ? library.get(id) : null;
  if (!g) return { ok: false, error: 'Game not found' };
  const r = await launchGame(g, { shell, spawn, launched: (gid, pid) => extras.launched(gid, pid) });
  if (!r.ok) return r;

  const data = loadData();
  data.played[id] = Date.now();
  saveData(data);
  g.lastPlayed = data.played[id];
  if (data.settings.minimizeOnLaunch && win) setTimeout(() => { if (win && !win.isDestroyed()) win.minimize(); }, 600);
  return { ok: true, lastPlayed: g.lastPlayed };
}

// ---------- Mods (from a GitHub repo) ----------
// Repo layout: any folder containing a mod.json is a mod. Every other file in that
// folder (except the preview image and README) gets copied into the game's folder.
// Fetching, installing, uninstalling and BepInEx setup live in lib/mods.js.
const modsExt = require('./lib/mods-manager');
const modsOffline = require('./lib/mods-cache').createModsCache(app);
const githubAuth = require('./lib/github-auth');
githubAuth.init({ loadData, saveData });
const modsLib = require('./lib/mods');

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

const getModRepo = () => loadData().settings.modRepo || DEFAULT_MOD_REPO;
const mods = modsLib.create({
  loadData, saveData, ghJson, log,
  getLibrary: () => library,
  getRepo: getModRepo,
  offline: modsOffline,
  ext: modsExt,
  tempDir: () => app.getPath('temp'),
});
// The user's own games from the same repo (folders with a game.json), shown under Extend → Games.
const repoGames = require('./lib/repo-games').create({
  loadData, saveData, log,
  getTree: (maxAge) => mods.getTree(maxAge),
  getRepoName: getModRepo,
  cacheFile: () => path.join(app.getPath('userData'), 'games-cache.json'),
  gamesRoot: () => path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'Launchpad', 'Games'),
  tempDir: () => app.getPath('temp'),
  progress: (id, info) => sendToWindow('repoGames:progress', id, info),
});
const rescanAfter = async (fn) => {
  try {
    await fn();
    await libraryCache.scan({ push: true }); // the game joins (or leaves) the library right away
    return { ok: true, games: repoGames.decorate() };
  } catch (e) { return { ok: false, error: e.message || String(e), games: repoGames.decorate() }; }
};
ipcMain.handle('getRepoGames', (_e, force) => repoGames.getGames(!!force));
ipcMain.handle('installRepoGame', (_e, id) => rescanAfter(() => repoGames.install(String(id))));
ipcMain.handle('uninstallRepoGame', (_e, id) => rescanAfter(() => repoGames.uninstall(String(id))));
const { isInside, hasBepInEx } = modsLib;
const { decorateMods, installMod, uninstallMod } = mods;

const wrap = (fn) => async (...a) => {
  try { const res = await fn(...a); return { ok: true, ...(res || {}), mods: decorateMods() }; }
  catch (e) { return { ok: false, error: e.message || String(e) }; }
};

ipcMain.handle('getMods', () => mods.getModsList());
ipcMain.handle('installMod', (_e, id) => wrap(installMod)(id));
ipcMain.handle('uninstallMod', (_e, id) => wrap(uninstallMod)(id));
// Only https links open in the browser; the result says whether it was opened.
ipcMain.handle('openUrl', (_e, url) => {
  const href = guards.safeExternalUrl(url);
  if (!href) return false;
  shell.openExternal(href).catch((e) => log.warn('openUrl failed', e.message));
  return true;
});
modsExt.register({
  ipcMain, shell, loadData, saveData, isInside, hasBepInEx, decorateMods, cache: modsOffline,
  serialize: mods.serialize,
  getLibrary: () => library,
  getMod: (id) => mods.getMod(id),
  getRepo: getModRepo,
});

// ---------- IPC ----------
extras.init({ getSteamPath, parseVdf, iconFor, fileUrl, loadData, saveData, getLibrary: () => library, getWin: () => win });
// Startup shows the last scan from disk (getCachedLibrary) while a fresh scan runs in the background
// and is pushed as 'libraryUpdated' (lib/library-cache.js). getLibrary joins a scan already in flight.
ipcMain.handle('getLibrary', () => libraryCache.scan());
libraryCache.init({
  scanAll,
  loadData,
  live: liveState,
  dataVersion: () => store.version,
  onCached: (games) => { if (!library.size) library = new Map(games.map((g) => [g.id, g])); }, // launch works before the scan ends
});
app.whenReady().then(() => imageCache.register()); // lpimg:// handler (lib/image-cache.js)
iconCache.warm();
ipcMain.handle('launch', (_e, id) => launch(id));

ipcMain.handle('toggleList', (_e, list, id) => {
  if (!['favorites', 'hidden'].includes(list)) return [];
  const data = loadData();
  if (!guards.isId(id)) return data[list];
  const set = new Set(data[list]);
  set.has(id) ? set.delete(id) : set.add(id);
  data[list] = [...set];
  saveData(data);
  return data[list];
});

collections.register({ ipcMain, loadData, saveData });
prices.register({ ipcMain, loadData, saveData, app, getGame: (id) => library.get(id) });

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
  const clean = guards.sanitizeCustom(g); // throws on a bad path (the renderer shows the error)
  // an id from the renderer only edits an existing custom game; it can't take over another game's id
  const known = clean.id && data.custom.some((c) => c.id === clean.id);
  const entry = { id: known ? clean.id : `custom:${crypto.randomUUID()}`, name: clean.name, path: clean.path, args: clean.args, cover: clean.cover };
  const i = data.custom.findIndex((c) => c.id === entry.id);
  if (i >= 0) data.custom[i] = entry; else data.custom.push(entry);
  saveData(data);
  return entry.id;
});

ipcMain.handle('removeCustom', (_e, id) => {
  if (!guards.isId(id)) return;
  const data = loadData();
  data.custom = data.custom.filter((c) => c.id !== id);
  data.favorites = data.favorites.filter((f) => f !== id);
  data.hidden = data.hidden.filter((f) => f !== id);
  collections.removeGame(data, id);
  delete data.played[id];
  saveData(data);
});

// Opens a library game's folder; the path always comes from the scan, never from the renderer.
ipcMain.handle('openFolder', async (_e, id) => {
  const g = guards.isId(id) ? library.get(id) : null;
  if (!g || !g.installDir || !path.isAbsolute(g.installDir)) return;
  try { if (!fs.statSync(g.installDir).isDirectory()) return; } catch { return; }
  const err = await shell.openPath(g.installDir);
  if (err) log.warn('openFolder failed', err);
});

ipcMain.handle('openSteam', (_e, id, where) => {
  const g = guards.isId(id) ? library.get(id) : null;
  if (!g || g.source !== 'steam' || !/^\d+$/.test(String(g.appid))) return;
  const url = where === 'store' ? `steam://store/${g.appid}` : `steam://nav/games/details/${g.appid}`;
  shell.openExternal(url).catch((e) => log.warn('openSteam failed', e.message));
});

require('./lib/steam-store').register((id) => library.get(id)); // game details page

// Running games and play history: lib/running.js records sessions into lib/activity.js's log.
ipcMain.handle('running:get', () => extras.runningDetails());
ipcMain.handle('activity:get', (_e, sinceMs) => ({ ...activity.query(loadData(), sinceMs), running: extras.runningDetails() }));

ipcMain.handle('setSetting', (_e, key, value) => {
  const data = loadData();
  const bad = guards.checkSetting(key, value);
  if (bad) { log.warn('setSetting refused', String(key).slice(0, 80), bad); return data.settings; }
  data.settings[key] = value;
  saveData(data);
  return data.settings;
});

theme.register({ ipcMain, systemPreferences, send: sendToWindow });

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    ...shellFeatures.windowBounds({ width: 1380, height: 860 }),
    minWidth: 920,
    minHeight: 600,
    show: false,
    backgroundColor: '#0c0d0f',
    title: 'Launchpad',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0c0d0f', symbolColor: '#8b8c94', height: 44 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  // The window only ever shows the app's own page: no popups, no navigating elsewhere
  // (external links go through the openUrl IPC, which opens them in the browser).
  const appPage = fileUrl(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (url.split('#')[0] !== appPage) e.preventDefault();
  });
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

// One-click setup (lib/installer.js): a downloaded copy offers to install itself;
// `--uninstall` is what Windows runs from Settings → Apps.
const installer = require('./lib/installer');
const updater = require('./lib/updater');
app.setAppUserModelId(installer.APP_ID);

function startApp() {
  const primary = shellFeatures.init({
    getWin: () => win, loadData, saveData, launch, getSteamPath,
    getGames: () => [...library.values()], defaultModRepo: DEFAULT_MOD_REPO,
  });
  if (primary) app.whenReady().then(createWindow).then(() => extras.start());
  if (primary) updater.init({ getWin: () => win, headers: () => githubAuth.headers(), log });
}

const applyAt = process.argv.indexOf('--apply-update');

if (applyAt > 0 && app.isPackaged) {
  // We're the new version, started from a temp folder by the old one (lib/updater.js).
  const target = process.argv[applyAt + 1];
  const oldPid = parseInt(process.argv[applyAt + 2], 10) || 0;
  app.whenReady()
    .then(() => (target && path.isAbsolute(target) ? updater.apply(target, oldPid, installer) : null))
    .finally(() => app.exit(0));
} else if (process.argv.includes('--uninstall') && app.isPackaged) {
  app.whenReady()
    .then(() => installer.uninstall({ dataDir: app.getPath('userData') }))
    .finally(() => app.exit(0));
} else if (installer.shouldOffer(loadData)) {
  app.whenReady()
    .then(() => installer.offer({ loadData, saveData }))
    .then((installed) => (installed ? app.exit(0) : startApp()))
    .catch(() => startApp());
} else {
  startApp();
}
app.on('before-quit', () => extras.flush());
app.on('window-all-closed', () => app.quit());
