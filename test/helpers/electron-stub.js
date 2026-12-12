// A small fake of the parts of Electron that lib/ and main.js use, so tests run under plain
// `node --test`. Requiring this file installs it: any later require('electron') gets the stub.
// app.getPath() points at a per-process temp folder (never the real %APPDATA%\launchpad).
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.setMaxListeners(0); // every lib/store instance adds an exit hook
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launchpad-test-'));
const paths = {
  userData: path.join(root, 'userData'),
  temp: path.join(root, 'temp'),
  appData: path.join(root, 'appData'),
  home: path.join(root, 'home'),
};
for (const p of Object.values(paths)) fs.mkdirSync(p, { recursive: true });
process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const listeners = (target) => {
  const map = new Map();
  target.on = (ev, fn) => { (map.get(ev) || map.set(ev, []).get(ev)).push(fn); return target; };
  target.once = target.on;
  target.emit = (ev, ...a) => { for (const fn of map.get(ev) || []) fn(...a); };
  target.removeListener = () => target;
  return target;
};

const handlers = new Map(); // ipcMain.handle channel -> fn
const ipcMain = listeners({
  handle(ch, fn) { handlers.set(ch, fn); },
  removeHandler(ch) { handlers.delete(ch); },
});
// Calls an IPC handler the way ipcRenderer.invoke would (fake event first).
async function invoke(ch, ...args) {
  const fn = handlers.get(ch);
  if (!fn) throw new Error(`no IPC handler for ${ch}`);
  return fn({ sender: { id: 1 } }, ...args);
}

const calls = { openExternal: [], openPath: [], netFetch: [] };
const shell = {
  openExternal: async (url) => { calls.openExternal.push(url); },
  openPath: async (p) => { calls.openPath.push(p); return ''; },
};

const app = listeners({
  getPath: (name) => paths[name] || path.join(root, name),
  setPath: (name, p) => { paths[name] = p; },
  getVersion: () => '0.0.0-test',
  whenReady: () => new Promise(() => {}), // never "ready": no windows, no tray
  setAppUserModelId: () => {},
  isPackaged: false,
  isReady: () => false,
  requestSingleInstanceLock: () => true,
  quit: () => {},
  getLoginItemSettings: () => ({ openAtLogin: false }),
  setLoginItemSettings: () => {},
  getFileIcon: async () => ({ toDataURL: () => 'data:image/png;base64,' }),
});

// safeStorage: reversible but not plaintext (so tests can check the token never appears as-is)
const enc = (s) => Buffer.from('enc:' + Buffer.from(String(s), 'utf8').toString('hex').split('').reverse().join(''));
const dec = (b) => Buffer.from(String(b).slice(4).split('').reverse().join(''), 'hex').toString('utf8');
const safeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  isEncryptionAvailable: () => true,
  encryptStringAsync: async (s) => enc(s),
  decryptStringAsync: async (b) => ({ result: dec(b), shouldReEncrypt: false }),
};

const net = {
  // tests replace net.impl; by default nothing reaches the network
  impl: async (url) => { throw new Error(`unexpected net.fetch ${url}`); },
  fetch: (url, opts) => { calls.netFetch.push(String(url)); return net.impl(url, opts); },
};

const protocol = { registerSchemesAsPrivileged: () => {}, handle: (scheme, fn) => { protocol.handlers[scheme] = fn; }, handlers: {} };

// Tests set `accent` to what Windows would report (RRGGBBAA), or null for none.
const systemPreferences = listeners({ accent: '0078d4ff', getAccentColor: () => systemPreferences.accent });

class BrowserWindow { static getAllWindows() { return []; } }

const electron = {
  app, ipcMain, shell, safeStorage, net, protocol, systemPreferences, BrowserWindow,
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  globalShortcut: { register: () => true, unregister: () => {}, unregisterAll: () => {} },
  Tray: class {}, Menu: { buildFromTemplate: () => ({}) }, nativeImage: { createFromPath: () => ({}) },
  contextBridge: { exposeInMainWorld: () => {} }, ipcRenderer: listeners({ invoke: async () => {} }),
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electron;
  return origLoad.call(this, request, parent, isMain);
};

module.exports = { electron, root, paths, handlers, invoke, calls };
