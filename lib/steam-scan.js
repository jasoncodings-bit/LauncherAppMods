// Steam library scanning: the text VDF parser and appmanifest reading (moved from main.js).
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const fsp = fs.promises;
const existsAsync = (p) => fsp.access(p).then(() => true, () => false);

// Text KeyValues ("key" "value" / "key" { ... }). Tolerates junk: unbalanced braces never
// pop past the root, and "__proto__" keys are dropped.
function parseVdf(text) {
  const re = /"((?:[^"\\]|\\.)*)"|([{}])/g;
  const root = {};
  const stack = [root];
  let key = null, m;
  const put = (obj, k, v) => { if (k !== '__proto__') obj[k] = v; };
  while ((m = re.exec(String(text)))) {
    if (m[2] === '{') {
      const o = {};
      if (key !== null) put(stack[stack.length - 1], key, o);
      stack.push(o);
      key = null;
    } else if (m[2] === '}') {
      if (stack.length > 1) stack.pop();
      key = null;
    } else {
      const s = m[1].replace(/\\(.)/g, '$1');
      if (key === null) key = s;
      else { put(stack[stack.length - 1], key, s); key = null; }
    }
  }
  return root;
}

const STEAM_ART = {
  'library_600x900.jpg': 'cover',
  'library_hero.jpg': 'hero',
  'logo.png': 'logo',
  'header.jpg': 'header',
};

const defaultFileUrl = (p) => pathToFileURL(p).href;

// [perf] async: reads one directory listing per game instead of sync recursive walks
async function findSteamArt(cacheDir, appid, flatNames, fileUrl = defaultFileUrl) {
  const found = {};
  const walk = async (dir, depth) => {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    const subdirs = [];
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2) subdirs.push(full);
      else if (e.isFile() && STEAM_ART[e.name] && !found[STEAM_ART[e.name]]) found[STEAM_ART[e.name]] = full;
    }
    for (const d of subdirs) await walk(d, depth + 1); // files at this level win, as before
  };
  await walk(path.join(cacheDir, String(appid)), 0);
  // older Steam clients store art flat: <appid>_library_600x900.jpg (flatNames = one readdir of cacheDir)
  for (const [file, k] of Object.entries(STEAM_ART)) {
    const name = `${appid}_${file}`;
    if (!found[k] && flatNames && flatNames.has(name)) found[k] = path.join(cacheDir, name);
  }
  for (const k of Object.keys(found)) found[k] = fileUrl(found[k]);
  return found;
}

const STEAM_SKIP = /redistributable|steamworks common|proton|steam linux runtime|steamvr performance test/i;

// All fully installed games in the Steam folder `steam` and its other library folders.
async function scanSteamLibraries(steam, { fileUrl = defaultFileUrl, log = null } = {}) {
  if (!steam) return [];
  const libs = new Set([steam]);
  try {
    const vdf = parseVdf(await fsp.readFile(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8'));
    const folders = vdf.libraryfolders || vdf.LibraryFolders || {};
    for (const v of Object.values(folders)) {
      const p = typeof v === 'string' ? v : v && v.path;
      if (typeof p === 'string' && path.isAbsolute(p) && (await existsAsync(p))) libs.add(path.normalize(p));
    }
  } catch {}

  const cacheDir = path.join(steam, 'appcache', 'librarycache');
  const flatNames = new Set(await fsp.readdir(cacheDir).catch(() => []));
  const perLib = await Promise.all([...libs].map(async (lib) => {
    const appsDir = path.join(lib, 'steamapps');
    let files = [];
    try { files = (await fsp.readdir(appsDir)).filter((f) => /^appmanifest_\d+\.acf$/.test(f)); } catch {}
    return Promise.all(files.map(async (f) => {
      try {
        const st = parseVdf(await fsp.readFile(path.join(appsDir, f), 'utf8')).AppState;
        if (!st || !st.appid || !st.name || typeof st.name !== 'string') return null;
        if (!/^\d+$/.test(String(st.appid))) return null;
        if (STEAM_SKIP.test(st.name)) return null;
        if ((Number(st.StateFlags) & 4) === 0) return null; // not fully installed
        const common = path.join(appsDir, 'common');
        let installDir = path.join(common, typeof st.installdir === 'string' ? st.installdir : '');
        // an installdir like "..\.." would point the game (and its mods) outside the library
        if (installDir === common || !installDir.startsWith(common + path.sep)) installDir = '';
        return {
          id: `steam:${st.appid}`,
          source: 'steam',
          appid: st.appid,
          name: st.name,
          installDir,
          size: Number(st.SizeOnDisk) || 0,
          lastPlayed: (Number(st.LastPlayed) || 0) * 1000,
          art: await findSteamArt(cacheDir, st.appid, flatNames, fileUrl),
        };
      } catch (e) {
        if (log) log.warn(`skipping Steam manifest ${f}:`, e.message);
        return null;
      }
    }));
  }));
  const games = new Map();
  for (const list of perLib) for (const g of list) if (g) games.set(g.appid, g); // later libraries win, as before
  return [...games.values()];
}

module.exports = { parseVdf, findSteamArt, scanSteamLibraries, STEAM_SKIP };
