// App shell: single instance, window state, system tray, start with Windows,
// global hotkey and the IPC behind the Settings page.
const { app, ipcMain, dialog, shell, screen, Tray, Menu, nativeImage, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');

const ICON = path.join(__dirname, '..', 'build', 'icon.ico');
const HOTKEYS = ['Control+Alt+L', 'Control+Shift+Alt+L', 'Control+Alt+Home'];
const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

let ctx; // { getWin, loadData, saveData, launch, getGames, getSteamPath, defaultModRepo }
let tray = null;
let quitting = false;
let hintShown = false;
let hotkey = '';

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const settings = () => ctx.loadData().settings;

// ---------- window state ----------
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return {}; }
}

// Returns {x, y, width, height} for the BrowserWindow, kept on a visible display.
function windowBounds(defaults = { width: 1380, height: 860 }) {
  const s = readState();
  const width = Number(s.width) || defaults.width;
  const height = Number(s.height) || defaults.height;
  const out = { width, height };
  if (Number.isFinite(s.x) && Number.isFinite(s.y)) {
    // the top strip (title bar) must be on a display, at least 120x30px of it
    const visible = screen.getAllDisplays().some(({ workArea: a }) => {
      const w = Math.min(s.x + width, a.x + a.width) - Math.max(s.x, a.x);
      const h = Math.min(s.y + 38, a.y + a.height) - Math.max(s.y, a.y);
      return w >= 120 && h >= 30;
    });
    if (visible) Object.assign(out, { x: s.x, y: s.y });
  }
  if (out.x === undefined) {
    // centred on the primary display, shrunk to fit if needed
    const a = screen.getPrimaryDisplay().workArea;
    out.width = Math.min(width, a.width);
    out.height = Math.min(height, a.height);
  }
  return out;
}

function saveState(win) {
  // fullscreen (couch mode) isn't a window size to restore; keep the last normal bounds
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
  try {
    const b = win.getNormalBounds();
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch {}
}

function attachWindow(win) {
  if (readState().maximized) win.once('ready-to-show', () => win.maximize());
  let t;
  const later = () => { clearTimeout(t); t = setTimeout(() => saveState(win), 500); };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, later);
  win.on('close', (e) => {
    clearTimeout(t);
    saveState(win);
    if (quitting || settings().closeAction !== 'tray') return;
    e.preventDefault();
    win.hide();
    if (!hintShown && tray) {
      hintShown = true;
      tray.displayBalloon({ iconType: 'info', title: 'Launchpad is still running', content: 'It’s in the system tray. Right-click the icon to quit.' });
    }
  });
}

function showWindow() {
  const win = ctx.getWin();
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function toggleWindow() {
  const win = ctx.getWin();
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && !win.isMinimized() && win.isFocused()) {
    if (settings().closeAction === 'tray') win.hide(); else win.minimize();
  } else showWindow();
}

// ---------- tray ----------
function recentGames() {
  const data = ctx.loadData();
  const games = new Map(ctx.getGames().map((g) => [g.id, g]));
  const when = new Map();
  for (const g of games.values()) if (g.lastPlayed) when.set(g.id, g.lastPlayed);
  for (const [id, t] of Object.entries(data.played || {})) if (games.has(id) && t > (when.get(id) || 0)) when.set(id, t);
  return [...when].filter(([id]) => !data.hidden.includes(id)).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => games.get(id));
}

async function launchFromTray(g) {
  const win = ctx.getWin();
  const wasHidden = !win || win.isDestroyed() || !win.isVisible();
  const r = await ctx.launch(g.id);
  if (!r.ok) {
    tray.displayBalloon({ iconType: 'error', title: `Couldn’t launch ${g.name}`, content: r.error || 'Unknown error' });
    return;
  }
  // launch() may minimize the window; if it was in the tray, keep it there
  if (wasHidden) setTimeout(() => { const w = ctx.getWin(); if (w && !w.isDestroyed()) w.hide(); }, 700);
  const w = ctx.getWin();
  if (w && !w.isDestroyed()) w.webContents.send('shell:launched', g.id, r.lastPlayed);
}

function trayMenu() {
  const recent = recentGames();
  return Menu.buildFromTemplate([
    { label: 'Open Launchpad', click: showWindow, type: 'normal' },
    { type: 'separator' },
    { label: 'Recent', enabled: false },
    ...(recent.length
      ? recent.map((g) => ({ label: `   ${g.name.replace(/&/g, '&&')}`, click: () => launchFromTray(g) }))
      : [{ label: '   Nothing played yet', enabled: false }]),
    { type: 'separator' },
    { label: 'Quit Launchpad', click: () => { quitting = true; app.quit(); } },
  ]);
}

function createTray() {
  if (tray) return;
  tray = new Tray(nativeImage.createFromPath(ICON));
  tray.setToolTip('Launchpad');
  tray.on('double-click', showWindow);
  // rebuilt on every open so the Recent list is current
  tray.on('right-click', () => tray.popUpContextMenu(trayMenu()));
}

// ---------- start with Windows ----------
// Dev runs as `electron.exe <app>`; the packaged app is just the exe.
const loginArgs = () => (process.defaultApp && process.argv[1] ? [path.resolve(process.argv[1])] : []);
const loginItem = () => app.getLoginItemSettings({ path: process.execPath, args: loginArgs() }).openAtLogin;
function setLoginItem(on) {
  app.setLoginItemSettings({ openAtLogin: !!on, path: process.execPath, args: loginArgs() });
  return loginItem();
}

// ---------- global hotkey ----------
function applyHotkey(acc) {
  if (hotkey) { globalShortcut.unregister(hotkey); hotkey = ''; }
  if (!acc) return { ok: true };
  if (!HOTKEYS.includes(acc)) return { ok: false, error: 'Unsupported shortcut.' };
  let ok = false;
  try { ok = globalShortcut.register(acc, toggleWindow); } catch {}
  if (!ok) return { ok: false, error: 'That shortcut is already used by another app.' };
  hotkey = acc;
  return { ok: true };
}

// ---------- settings IPC ----------
async function validateRepo(repo) {
  repo = String(repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$|\/+$/g, '');
  if (!REPO_RE.test(repo)) return { ok: false, error: 'Use the form owner/repo, e.g. octocat/my-mods.' };
  let r;
  try {
    r = await fetch(`https://api.github.com/repos/${repo}`, { headers: await require('./github-auth').headers() });
  } catch { return { ok: false, error: 'Couldn’t reach GitHub. Check your connection.' }; }
  if (r.status === 401) return { ok: false, error: 'GitHub rejected your token. Update or remove it below.' };
  if (r.status === 404) return { ok: false, error: 'No public repo with that name.' };
  if (r.status === 403 || r.status === 429) return { ok: false, error: 'GitHub is rate-limiting requests. Try again in a few minutes.' };
  if (!r.ok) return { ok: false, error: `GitHub error ${r.status}` };
  const j = await r.json();
  return { ok: true, repo: j.full_name || repo };
}

function update(fn) {
  const data = ctx.loadData();
  fn(data);
  ctx.saveData(data);
  return data.settings;
}

function info() {
  const s = settings();
  return {
    settings: s,
    loginItem: loginItem(),
    version: app.getVersion(),
    electron: process.versions.electron,
    dataPath: app.getPath('userData'),
    steamPath: ctx.getSteamPath(),
    defaultModRepo: ctx.defaultModRepo,
    hotkeys: HOTKEYS,
    hotkeyActive: !!hotkey,
  };
}

function registerIpc() {
  ipcMain.handle('shell:getInfo', () => info());
  ipcMain.handle('shell:setLoginItem', (_e, on) => setLoginItem(on));
  ipcMain.handle('shell:setCloseAction', (_e, v) => update((d) => { d.settings.closeAction = v === 'tray' ? 'tray' : 'quit'; }));
  ipcMain.handle('shell:setHotkey', (_e, acc) => {
    const r = applyHotkey(acc || '');
    update((d) => { d.settings.globalHotkey = r.ok ? acc || '' : ''; });
    return r;
  });
  ipcMain.handle('shell:pickSteamFolder', async (e) => {
    const r = await dialog.showOpenDialog(ctx.getWin(), { title: 'Choose your Steam folder', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    const p = path.normalize(r.filePaths[0]);
    if (!exists(path.join(p, 'steamapps'))) return { ok: false, error: 'That folder has no steamapps folder inside. Pick the folder Steam is installed in.' };
    update((d) => { d.settings.steamPath = p; });
    return { ok: true, path: p };
  });
  ipcMain.handle('shell:clearSteamFolder', () => update((d) => { delete d.settings.steamPath; }));
  ipcMain.handle('shell:setModRepo', async (_e, repo) => {
    if (!repo) { update((d) => { delete d.settings.modRepo; }); return { ok: true, repo: ctx.defaultModRepo }; }
    const r = await validateRepo(repo);
    if (r.ok) update((d) => { d.settings.modRepo = r.repo; });
    return r;
  });
  ipcMain.handle('shell:clearFavorites', () => { update((d) => { d.favorites = []; }); });
  ipcMain.handle('shell:openDataFolder', () => shell.openPath(app.getPath('userData')));
  ipcMain.handle('shell:resetData', () => {
    // Forget everything except install records for mods, so they can still be uninstalled.
    const { mods } = ctx.loadData();
    ctx.saveData({ mods });
    require('./github-auth').forget();
    try { fs.rmSync(stateFile(), { force: true }); } catch {}
    applyHotkey('');
    if (loginItem()) setLoginItem(false);
    return info();
  });
}

// ---------- entry ----------
// Returns false if another Launchpad is already running (this one then quits).
function init(options) {
  ctx = options;
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return false;
  }
  app.on('second-instance', showWindow);
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  registerIpc();
  app.whenReady().then(() => {
    createTray();
    // if the shortcut is taken right now, Settings shows it as inactive
    if (settings().globalHotkey) applyHotkey(settings().globalHotkey);
  });
  return true;
}

module.exports = { init, windowBounds, attachWindow };
