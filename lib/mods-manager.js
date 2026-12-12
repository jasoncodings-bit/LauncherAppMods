// Mod manager extras for the main process: enable/disable, what's installed per game
// (Launchpad mods + manually installed BepInEx plugins), the per-game BepInEx panel and
// mod READMEs. main.js passes in the pieces it owns via register().
const fs = require('fs');
const path = require('path');
const bepCfg = require('./bepinex-config');

const DISABLED = '.disabled';
const BEPINEX_LOADER_FILES = ['winhttp.dll', 'doorstop_config.ini', '.doorstop_version'];

let d = null; // deps from main.js

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const lower = (p) => path.resolve(p).toLowerCase();
const relWin = (root, p) => path.relative(root, p);

function friendlyFsError(e, verb) {
  if (e && ['EPERM', 'EACCES', 'EBUSY'].includes(e.code))
    return new Error(`Windows blocked ${verb}. Close the game (and anything using its files) and try again.`);
  return e;
}

// Rename every [from, to] pair, or none of them.
function renameAll(pairs) {
  const done = [];
  try {
    for (const [a, b] of pairs) { fs.renameSync(a, b); done.push([a, b]); }
  } catch (e) {
    for (const [a, b] of done.reverse()) { try { fs.renameSync(b, a); } catch {} }
    throw e;
  }
}

function gameRoot(gameId) {
  const g = d.getLibrary().get(gameId);
  if (!g || !g.installDir || !exists(g.installDir)) throw new Error('Couldn’t find the game’s folder.');
  return { game: g, root: path.resolve(g.installDir) };
}

// ---------- enable / disable Launchpad-installed mods ----------
// Disabled layout: the mod's file sits at <dest>.disabled, and if the mod had replaced one
// of the game's own files, that original is moved back from its backup to <dest>.
function planToggle(rec, enable, root) {
  const pairs = [];
  const check = (p) => {
    if (!d.isInside(root, path.resolve(p))) throw new Error(`Unsafe file path: ${p}`);
    return p;
  };
  for (const { dest, backup } of rec.files || []) {
    check(dest);
    if (backup) check(backup);
    const off = dest + DISABLED;
    const name = path.basename(dest);
    if (enable) {
      if (!exists(off)) continue; // already in place, or deleted by hand
      if (exists(dest)) {
        if (!backup || exists(backup)) throw new Error(`Can’t enable: ${name} is in the way.`);
        pairs.push([dest, backup]); // put the game's original back into its backup slot
      }
      pairs.push([off, dest]);
    } else {
      if (!exists(dest)) continue;
      if (exists(off)) throw new Error(`Can’t disable: ${name}${DISABLED} already exists.`);
      pairs.push([dest, off]);
      if (backup && exists(backup)) pairs.push([backup, dest]);
    }
  }
  return pairs;
}

function setModEnabled(id, enable) {
  const data = d.loadData();
  const rec = typeof id === 'string' && Object.prototype.hasOwnProperty.call(data.mods || {}, id) ? data.mods[id] : null;
  if (!rec) throw new Error('That mod isn’t installed.');
  if (!rec.disabled === !!enable) return;
  const { root } = gameRoot(rec.gameId);
  try {
    renameAll(planToggle(rec, !!enable, root));
  } catch (e) {
    throw friendlyFsError(e, enable ? 'enabling the mod' : 'disabling the mod');
  }
  rec.disabled = !enable;
  d.saveData(data);
}

// What removeModFiles (lib/mods.js) should delete for a record: a disabled mod's files live
// at <dest>.disabled and the game's originals are already back at <dest>.
function removalLayout(rec) {
  if (!rec || !rec.disabled) return rec;
  return { ...rec, files: (rec.files || []).map((f) => ({ dest: f.dest + DISABLED, backup: null })) };
}

// ---------- BepInEx status ----------
// FileVersion from the VS_FIXEDFILEINFO block of a PE file's version resource.
function peFileVersion(file) {
  let buf;
  try {
    if (fs.statSync(file).size > 32 * 1024 * 1024) return null;
    buf = fs.readFileSync(file);
  } catch { return null; }
  const sig = Buffer.from([0xbd, 0x04, 0xef, 0xfe]);
  for (let i = buf.indexOf(sig); i >= 0 && i + 16 <= buf.length; i = buf.indexOf(sig, i + 1)) {
    if (buf.readUInt32LE(i + 4) !== 0x00010000) continue;
    const ms = buf.readUInt32LE(i + 8), ls = buf.readUInt32LE(i + 12);
    const v = [ms >>> 16, ms & 0xffff, ls >>> 16, ls & 0xffff];
    if (v.every((n) => n === 0)) return null;
    return v.join('.');
  }
  return null;
}

function logVersion(logFile) {
  try {
    const fd = fs.openSync(logFile, 'r');
    const b = Buffer.alloc(512);
    const n = fs.readSync(fd, b, 0, 512, 0);
    fs.closeSync(fd);
    const first = b.toString('utf8', 0, n).split(/\r?\n/)[0];
    const m = first.match(/BepInEx\s+v?(\d+(?:\.\d+)+)/i);
    return m ? m[1] : null;
  } catch { return null; }
}

function bepinexInfo(dir) {
  const root = path.join(dir, 'BepInEx');
  const folder = exists(root);
  const core = ['BepInEx.dll', 'BepInEx.Core.dll'].map((f) => path.join(root, 'core', f)).find(exists);
  const log = path.join(root, 'LogOutput.log');
  let version = core ? peFileVersion(core) : null;
  let versionFrom = version ? 'dll' : null;
  if (!version && exists(log)) { version = logVersion(log); versionFrom = version ? 'log' : null; }
  return {
    installed: !!(folder && d.hasBepInEx(dir)),
    folder,
    version,
    versionFrom,
    loader: exists(path.join(dir, 'winhttp.dll')),
    hasPlugins: exists(path.join(root, 'plugins')),
    hasLog: exists(log),
    hasConfig: exists(path.join(root, 'config')),
  };
}

// ---------- what's installed ----------
function trackedPaths(data) {
  const set = new Set();
  for (const rec of Object.values(data.mods || {}))
    for (const f of rec.files || []) { set.add(lower(f.dest)); set.add(lower(f.dest + DISABLED)); }
  return set;
}

function scanPlugins(dir, tracked) {
  const base = path.join(dir, 'BepInEx', 'plugins');
  const out = [];
  const walk = (p, depth) => {
    let entries;
    try { entries = fs.readdirSync(p, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= 500) return;
      const full = path.join(p, e.name);
      if (e.isDirectory() && depth < 4) walk(full, depth + 1);
      else if (e.isFile() && /\.dll(\.disabled)?$/i.test(e.name) && !tracked.has(lower(full))) {
        let size = 0;
        try { size = fs.statSync(full).size; } catch {}
        const enabled = !/\.disabled$/i.test(e.name);
        out.push({
          rel: path.relative(base, full),
          name: enabled ? e.name : e.name.slice(0, -DISABLED.length),
          enabled,
          size,
        });
      }
    }
  };
  walk(base, 0);
  return out.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { sensitivity: 'base' }));
}

function getInstalled(gameId) {
  const data = d.loadData();
  const lib = d.getLibrary();
  const tracked = trackedPaths(data);
  const games = gameId ? [lib.get(gameId)].filter(Boolean) : [...lib.values()];
  const out = [];
  for (const g of games) {
    const dir = g.installDir && exists(g.installDir) ? path.resolve(g.installDir) : null;
    const bepinex = dir ? bepinexInfo(dir) : null;
    const mods = Object.entries(data.mods || {})
      .filter(([, r]) => r.gameId === g.id)
      .map(([id, r]) => {
        const m = d.getMod(id);
        return {
          id,
          name: (m && !m.broken && m.name) || r.name || id,
          version: r.version || '',
          latest: m && !m.broken ? m.version || '' : null,
          inRepo: !!(m && !m.broken),
          enabled: !r.disabled,
          installedAt: r.installedAt || 0,
          files: (r.files || []).map((f) => (dir ? relWin(dir, f.dest) : f.dest)),
        };
      });
    const plugins = bepinex && bepinex.hasPlugins ? scanPlugins(dir, tracked) : [];
    if (gameId || mods.length || plugins.length || (bepinex && bepinex.folder))
      out.push({ gameId: g.id, gameName: g.name, folderFound: !!dir, bepinex, mods, plugins });
  }
  return out.sort((a, b) => a.gameName.localeCompare(b.gameName));
}

// ---------- manual BepInEx plugins ----------
function setPluginEnabled(gameId, rel, enable) {
  const { root } = gameRoot(gameId);
  const plugins = path.join(root, 'BepInEx', 'plugins');
  const src = path.resolve(plugins, String(rel || ''));
  if (!d.isInside(plugins, src) || src === plugins) throw new Error('That file isn’t in the plugins folder.');
  const isOff = /\.dll\.disabled$/i.test(src);
  if (enable ? !isOff : !/\.dll$/i.test(src)) throw new Error(enable ? 'That plugin isn’t disabled.' : 'That plugin is already disabled.');
  const dst = enable ? src.slice(0, -DISABLED.length) : src + DISABLED;
  if (trackedPaths(d.loadData()).has(lower(src))) throw new Error('That file belongs to a Launchpad mod. Use the mod’s own switch.');
  let st;
  try { st = fs.lstatSync(src); } catch { throw new Error('That plugin file no longer exists.'); }
  if (!st.isFile()) throw new Error('That isn’t a plugin file.');
  if (exists(dst)) throw new Error(`${path.basename(dst)} already exists.`);
  try { fs.renameSync(src, dst); }
  catch (e) { throw friendlyFsError(e, enable ? 'enabling the plugin' : 'disabling the plugin'); }
}

// ---------- BepInEx panel actions ----------
function openBepInEx(gameId, what) {
  const { root } = gameRoot(gameId);
  const b = path.join(root, 'BepInEx');
  const target = { plugins: path.join(b, 'plugins'), log: path.join(b, 'LogOutput.log'), config: path.join(b, 'config'), folder: b }[what];
  if (!target) throw new Error('Unknown location.');
  if (!exists(target)) throw new Error(what === 'log' ? 'No log yet. Start the game once with BepInEx installed.' : 'That folder doesn’t exist yet.');
  return d.shell.openPath(target).then((err) => { if (err) throw new Error(err); });
}

function removeBepInEx(gameId) {
  const { root } = gameRoot(gameId);
  const b = path.join(root, 'BepInEx');
  if (!exists(b)) throw new Error('BepInEx isn’t installed for this game.');
  try {
    const st = fs.lstatSync(b);
    if (st.isSymbolicLink()) fs.unlinkSync(b);
    else fs.rmSync(b, { recursive: true, force: true, maxRetries: 2 });
    for (const f of BEPINEX_LOADER_FILES) {
      const p = path.join(root, f);
      if (d.isInside(root, p)) fs.rmSync(p, { force: true });
    }
  } catch (e) {
    throw friendlyFsError(e, 'removing BepInEx');
  }
  // Launchpad mods whose files lived inside BepInEx went with it.
  const data = d.loadData();
  let removed = 0;
  for (const [id, rec] of Object.entries(data.mods || {})) {
    if (rec.gameId !== gameId) continue;
    rec.files = (rec.files || []).filter((f) => !d.isInside(b, path.resolve(f.dest)));
    if (!rec.files.length) { delete data.mods[id]; removed++; }
  }
  d.saveData(data);
  return { removedMods: removed };
}

// ---------- BepInEx config files ----------
function listConfigs(gameId) {
  const { root } = gameRoot(gameId);
  return { files: bepCfg.listFiles(root) };
}
function readConfig(gameId, rel) {
  const { root } = gameRoot(gameId);
  return { file: bepCfg.readFile(root, rel) };
}
function saveConfig(gameId, rel, opts, expect) {
  const { root } = gameRoot(gameId);
  try { return { file: bepCfg.saveFile(root, rel, opts || {}, typeof expect === 'string' ? expect : null) }; }
  catch (e) { throw friendlyFsError(e, 'saving the config'); }
}

// ---------- README ----------
const readmeMemo = new Map();
async function getReadme(id) {
  const m = d.getMod(id);
  if (!m || m.broken) throw new Error('Mod not found. Try refreshing.');
  if (!m.readmeUrl) return { text: null };
  const repo = d.getRepo();
  const key = `${repo}|${id}|${m.readmeUrl}`;
  if (readmeMemo.has(key)) return { text: readmeMemo.get(key), base: m.baseUrl || null };
  try {
    const r = await fetch(m.readmeUrl, { headers: { 'User-Agent': 'Launchpad-Launcher' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const text = (await r.text()).replace(/^﻿/, '').slice(0, 200000);
    readmeMemo.set(key, text);
    d.cache.saveReadme(repo, id, text);
    return { text, base: m.baseUrl || null };
  } catch (e) {
    const cached = d.cache.loadReadme(repo, id);
    if (cached != null) return { text: cached, base: m.baseUrl || null, offline: true };
    throw new Error(`Couldn’t load the README (${e.message})`);
  }
}

// ---------- IPC ----------
function register(deps) {
  d = deps;
  const { ipcMain } = deps;
  // Changes to game folders queue behind any mod install/uninstall in progress (deps.serialize).
  const safe = (fn, withMods, serial) => async (_e, ...a) => {
    try {
      const res = await (serial && d.serialize ? d.serialize(() => fn(...a)) : fn(...a));
      return { ok: true, ...(res || {}), ...(withMods ? { mods: d.decorateMods() } : {}) };
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
  };
  ipcMain.handle('setModEnabled', safe(setModEnabled, true, true));
  ipcMain.handle('getInstalledMods', safe((gameId) => ({ games: getInstalled(typeof gameId === 'string' ? gameId : null) })));
  ipcMain.handle('setPluginEnabled', safe(setPluginEnabled, false, true));
  ipcMain.handle('openBepInEx', safe(openBepInEx));
  ipcMain.handle('removeBepInEx', safe(removeBepInEx, true, true));
  ipcMain.handle('getModReadme', safe(getReadme));
  ipcMain.handle('listModConfigs', safe(listConfigs));
  ipcMain.handle('readModConfig', safe(readConfig));
  ipcMain.handle('saveModConfig', safe(saveConfig, false, true));
}

module.exports = { register, listConfigs, readConfig, saveConfig, removalLayout, setModEnabled, setPluginEnabled, removeBepInEx, getInstalled, bepinexInfo, peFileVersion };
