// A fake game + library + data store + mods instance wired like main.js, for mod tests.
const fs = require('fs');
const path = require('path');
const stub = require('./electron-stub');
const { tmpDir, writeTree, fakeFetch } = require('./fixtures');
const storeLib = require('../../lib/store');
const modsLib = require('../../lib/mods');
const modsManager = require('../../lib/mods-manager');
const { createModsCache } = require('../../lib/mods-cache');

const DEFAULTS = { custom: [], favorites: [], hidden: [], played: {}, mods: {}, settings: {} };
const RAW = 'https://raw.githubusercontent.com/o/r/HEAD/';

// files: { 'rel/path': 'content' } -> a mod entry as fetchMods would produce it
function makeMod(id, files, extra = {}) {
  return {
    id, name: extra.name || id, version: '1', game: 'Test Game', steamAppId: '100', installPath: '',
    loader: '', requires: '', error: '', tags: [],
    files: Object.keys(files),
    fileUrls: Object.fromEntries(Object.keys(files).map((f) => [f, `${RAW}${id}/${f}`])),
    ...extra,
  };
}

function createEnv({ gameFiles = {}, routes = {}, writeFile } = {}) {
  const gameDir = tmpDir('game');
  writeTree(gameDir, gameFiles);
  const dataDir = tmpDir('data');
  const tempDir = tmpDir('tmp');
  const library = new Map([['steam:100', { id: 'steam:100', source: 'steam', appid: '100', name: 'Test Game', installDir: gameDir }]]);
  const store = storeLib.create(() => path.join(dataDir, 'launcher-data.json'), (d) => ({ ...structuredClone(DEFAULTS), ...d }), () => structuredClone(DEFAULTS));
  const fileRoutes = {};
  const fetch = fakeFetch((url) => (url in fileRoutes ? fileRoutes[url] : routes[url]));
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const opened = [];
  const shell = { openPath: async (p) => { opened.push(p); return ''; } };
  const ghJson = async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`GitHub error ${r.status}`);
    return r.json();
  };
  const offline = createModsCache(stub.electron.app);
  const mods = modsLib.create({
    loadData: store.load, saveData: store.save, ghJson, fetch, offline,
    getLibrary: () => library, getRepo: () => 'o/r', ext: modsManager, tempDir: () => tempDir, writeFile,
  });
  modsManager.register({
    ipcMain, shell, loadData: store.load, saveData: store.save, isInside: modsLib.isInside, hasBepInEx: modsLib.hasBepInEx,
    decorateMods: mods.decorateMods, cache: offline, serialize: mods.serialize,
    getLibrary: () => library, getMod: mods.getMod, getRepo: () => 'o/r',
  });
  const invoke = (ch, ...a) => handlers.get(ch)({}, ...a);
  // Puts mods in the list and serves their files.
  const setMods = (list) => {
    for (const m of list) for (const f of m.files) if (m.content && f in m.content) fileRoutes[m.fileUrls[f]] = m.content[f];
    mods.setModsList(list);
  };
  const mod = (id, files, extra) => ({ ...makeMod(id, files, extra), content: files });
  const read = (rel) => { try { return fs.readFileSync(path.join(gameDir, rel), 'utf8'); } catch { return null; } };
  const has = (rel) => { try { fs.lstatSync(path.join(gameDir, rel)); return true; } catch { return false; } };
  const listAll = () => {
    const out = [];
    const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else out.push(r); } };
    walk(gameDir, '');
    return out.sort();
  };
  return { gameDir, dataDir, tempDir, library, store, mods, fetch, fileRoutes, invoke, setMods, mod, read, has, listAll, opened };
}

module.exports = { createEnv, makeMod, RAW };
