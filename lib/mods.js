// Mods from a GitHub repo: fetching the list, installing into a game folder (with
// .launchpad-backup backups of any game file a mod replaces), uninstalling, and BepInEx
// auto-setup. Moved out of main.js so it can be tested without Electron; main.js builds
// one instance with create() and keeps its old function names pointing at it.
//
// Safety rules for anything written into a game folder:
//  - every path from a mod.json goes through safeRel() and must resolve inside the game folder
//    (isInside), and the real path of the folder it lands in must too (no junction escapes);
//  - a file is never written through a symlink: whatever sits at the destination is moved
//    aside to a backup first;
//  - one mod operation at a time (serialize), so two installs can't interleave their backups;
//  - downloads finish before anything on disk changes, and a failed write rolls back.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const BACKUP = '.launchpad-backup';
const BEPINEX_FALLBACK = '5.4.23.6';
const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const UA = 'Launchpad-Launcher';

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
// Like exists(), but also true for a dangling symlink (existsSync follows links).
const lexists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const lower = (p) => path.resolve(p).toLowerCase();
const own = (obj, key) => (obj && typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined);

// A mod-relative path ("BepInEx/plugins/x.dll"), normalized to forward slashes.
// Throws for anything that could leave the folder it is relative to: "..", drive letters
// ("C:/x", "C:x"), UNC paths, alternate data streams, and names Windows would silently
// rewrite (trailing dots/spaces). A single leading "/" is treated as relative (as before).
function safeRel(p) {
  const s = String(p ?? '').replace(/\\/g, '/');
  if (/[\0:<>|"?*]/.test(s) || s.startsWith('//')) throw new Error(`Unsafe path in mod: ${p}`);
  const n = path.posix.normalize(s).replace(/^\/+/, '');
  if (n === '.' || n === '') return '';
  if (n === '..' || n.startsWith('../')) throw new Error(`Unsafe path in mod: ${p}`);
  if (n.split('/').some((seg) => /[. ]$/.test(seg) && seg !== '.')) throw new Error(`Unsafe path in mod: ${p}`);
  return n.replace(/\/+$/, '');
}

// True if p is root or inside it. Case-insensitive on Windows (path.relative is), and works
// for a root that ends in a separator (a drive root).
function isInside(root, p) {
  if (typeof root !== 'string' || typeof p !== 'string' || !root || !p) return false;
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

// The real (link-resolved) location of dir must be inside the real location of root.
function assertRealInside(root, dir) {
  let r, d;
  try { r = fs.realpathSync.native(root); d = fs.realpathSync.native(dir); } catch (e) { throw new Error(`Couldn’t check ${dir}: ${e.message}`); }
  if (!isInside(r, d)) throw new Error('Mod tried to write outside the game folder (through a link).');
}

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
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve(out) : reject(new Error(err.trim() || `${path.basename(cmd)} exited with ${c}`))));
  });
}

// Entry names from `tar -tf`: all must be plain relative paths (zip-slip guard).
function checkArchiveEntries(names) {
  for (const raw of names) {
    const name = String(raw).replace(/\r$/, '');
    if (!name) continue;
    const s = name.replace(/\\/g, '/');
    if (/^[a-z]:/i.test(s) || s.startsWith('/') || s.includes(':') || s.split('/').includes('..'))
      throw new Error(`BepInEx archive has an unsafe entry: ${name}`);
  }
}

// Every entry under dir must be a plain file or folder (no symlinks/junctions).
function listTree(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      const st = fs.lstatSync(path.join(dir, r));
      if (st.isSymbolicLink()) throw new Error(`BepInEx archive contains a link: ${r}`);
      if (st.isDirectory()) { out.push({ rel: r, dir: true }); walk(r); }
      else if (st.isFile()) out.push({ rel: r, dir: false });
      else throw new Error(`BepInEx archive contains an unexpected entry: ${r}`);
    }
  };
  walk('');
  return out;
}

// Simple promise queue: fn runs after everything queued before it has settled.
function createLock() {
  let tail = Promise.resolve();
  return (fn) => {
    const result = tail.then(() => fn());
    tail = result.catch(() => {});
    return result;
  };
}

function friendlyWriteError(e) {
  if (e && ['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) return new Error('Windows blocked writing to the game folder.');
  return e;
}

/**
 * deps: {
 *   loadData, saveData, getLibrary: () => Map, ghJson(url), getRepo(),
 *   offline (lib/mods-cache), ext (lib/mods-manager: removalLayout, setModEnabled),
 *   fetch?, tempDir: () => string, tarPath?, writeFile? (test seam), log?
 * }
 */
function create(deps) {
  const doFetch = (...a) => (deps.fetch || globalThis.fetch)(...a);
  const writeFile = deps.writeFile || fs.writeFileSync;
  const tarPath = () => deps.tarPath || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const serialize = createLock();
  let modsCache = new Map();
  let lastTree = null;

  // The repo's file list, reused for up to maxAgeMs so Mods and Games share one GitHub API call.
  async function getTree(maxAgeMs = 60_000) {
    const repo = deps.getRepo();
    if (lastTree && lastTree.repo === repo && Date.now() - lastTree.at < maxAgeMs) return lastTree;
    const tree = await deps.ghJson(`https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`);
    const blobs = (tree && Array.isArray(tree.tree) ? tree.tree : []).filter((t) => t.type === 'blob').map((t) => t.path);
    const raw = (p) => `https://raw.githubusercontent.com/${repo}/HEAD/${p.split('/').map(encodeURIComponent).join('/')}`;
    lastTree = { repo, blobs, raw, at: Date.now() };
    return lastTree;
  }

  function matchGame(mod) {
    const games = [...deps.getLibrary().values()];
    if (mod.steamAppId) {
      const g = games.find((x) => x.source === 'steam' && String(x.appid) === String(mod.steamAppId));
      if (g) return g;
    }
    const n = String(mod.game || '').trim().toLowerCase();
    return n ? games.find((x) => String(x.name || '').toLowerCase() === n) || null : null;
  }

  function decorateMods() {
    const data = deps.loadData();
    return [...modsCache.values()].map((m) => {
      const g = m.broken ? null : matchGame(m);
      const { fileUrls, ...rest } = m;
      const rec = own(data.mods, m.id);
      return {
        ...rest,
        gameId: g ? g.id : null,
        gameName: g ? g.name : m.game || (m.steamAppId ? `Steam app ${m.steamAppId}` : 'Unknown game'),
        installedVersion: rec ? rec.version || '?' : null,
        disabled: !!(rec && rec.disabled),
        needsBepInEx: !m.broken && needsBepInEx(m),
        bepinexReady: !!(g && g.installDir && hasBepInEx(g.installDir)),
      };
    });
  }

  async function fetchMods() {
    const repo = deps.getRepo();
    // "HEAD" is the repo's default branch, so one API call is enough (unauthenticated GitHub allows 60/hour).
    // File contents come from raw.githubusercontent.com, which isn't API rate-limited.
    const branch = 'HEAD';
    const tree = await deps.ghJson(`https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`);
    const blobs = (tree && Array.isArray(tree.tree) ? tree.tree : []).filter((t) => t.type === 'blob').map((t) => t.path);
    const raw = (p) => `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${p.split('/').map(encodeURIComponent).join('/')}`;
    lastTree = { repo, blobs, raw, at: Date.now() }; // shared with lib/repo-games.js (same repo, one API call)
    const manifests = blobs.filter((p) => path.posix.basename(p).toLowerCase() === 'mod.json');

    const mods = await Promise.all(
      manifests.map(async (mp) => {
        const dir = path.posix.dirname(mp);
        const prefix = dir === '.' ? '' : dir + '/';
        const id = dir === '.' ? '(root)' : dir;
        try {
          if (RESERVED_IDS.has(id)) throw new Error('reserved folder name');
          const r = await doFetch(raw(mp));
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const j = JSON.parse((await r.text()).replace(/^\uFEFF/, ''));
          if (!j || typeof j !== 'object') throw new Error('not an object');
          const inDir = blobs.filter((p) => p.startsWith(prefix) && p !== mp).map((p) => p.slice(prefix.length));
          const image = j.image
            ? safeRel(j.image)
            : inDir.find((f) => /^(thumbnail|cover|preview|icon|banner)\.(png|jpe?g|webp|gif)$/i.test(f));
          const files = Array.isArray(j.files)
            ? j.files.map(safeRel).filter(Boolean)
            : inDir.filter((f) => f !== image && !/^readme(\.\w+)?$/i.test(f));
          for (const f of files) safeRel(f); // repo file names are checked too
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
    if (deps.offline) deps.offline.saveList(repo, mods);
    return { repo, mods: decorateMods() };
  }

  // The getMods IPC: the live list, or the last list we saw when GitHub can't be reached.
  async function getModsList() {
    try { return { ok: true, ...(await fetchMods()) }; }
    catch (e) {
      const repo = deps.getRepo();
      const cached = deps.offline && deps.offline.loadList(repo);
      if (cached) {
        modsCache = new Map(cached.mods.map((m) => [m.id, m]));
        return { ok: true, offline: true, cachedAt: cached.savedAt, error: e.message || String(e), repo, mods: decorateMods() };
      }
      return { ok: false, error: e.message || String(e), repo };
    }
  }

  // ---------- BepInEx auto-setup ----------
  async function installBepInEx(dir) {
    if (exists(path.join(dir, 'GameAssembly.dll')))
      throw new Error('This game uses IL2CPP, which needs BepInEx 6. Set that up manually first.');
    const exe = findUnityExe(dir);
    if (!exe) throw new Error('This doesn’t look like a Unity game, so BepInEx can’t be set up automatically.');
    const arch = exeArch(exe);

    let url;
    try {
      const rels = await deps.ghJson('https://api.github.com/repos/BepInEx/BepInEx/releases?per_page=20');
      const rel = rels.find((r) => /^v5\./.test(r.tag_name) && !r.prerelease && !r.draft);
      const asset = rel && rel.assets.find((a) => new RegExp(`^BepInEx_(win_)?${arch}_[\\d.]+\\.zip$`, 'i').test(a.name));
      if (asset && /^https:\/\/github\.com\//i.test(asset.browser_download_url)) url = asset.browser_download_url;
    } catch {}
    url ||= `https://github.com/BepInEx/BepInEx/releases/download/v${BEPINEX_FALLBACK}/BepInEx_win_${arch}_${BEPINEX_FALLBACK}.zip`;

    const r = await doFetch(url, { headers: { 'User-Agent': UA } });
    if (!r.ok) throw new Error(`Couldn’t download BepInEx (HTTP ${r.status})`);
    const tmp = deps.tempDir();
    const zip = path.join(tmp, `launchpad-bepinex-${Date.now()}-${process.pid}.zip`);
    fs.writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
    let stage = null;
    try {
      // Windows' own tar (bsdtar) unpacks .zip files; Git's tar on PATH can't.
      // Check the entry names first, unpack into an empty staging folder, check what came out,
      // and only then copy plain files into the game folder.
      checkArchiveEntries((await run(tarPath(), ['-tf', zip])).split('\n'));
      stage = fs.mkdtempSync(path.join(tmp, 'launchpad-bepinex-'));
      await run(tarPath(), ['-xf', zip, '-C', stage]);
      const entries = listTree(stage);
      if (!entries.some((e) => /^bepinex[\\/]core[\\/]bepinex(\.core)?\.dll$/i.test(e.rel))) throw new Error('BepInEx didn’t unpack properly.');
      const root = path.resolve(dir);
      for (const e of entries) {
        const dest = path.resolve(root, e.rel);
        if (!isInside(root, dest)) throw new Error(`BepInEx archive has an unsafe entry: ${e.rel}`);
        if (e.dir) { fs.mkdirSync(dest, { recursive: true }); assertRealInside(root, dest); continue; }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        assertRealInside(root, path.dirname(dest));
        if (lexists(dest) && fs.lstatSync(dest).isSymbolicLink()) fs.unlinkSync(dest); // never write through a link
        fs.copyFileSync(path.join(stage, e.rel), dest);
      }
    } catch (e) {
      if (/denied|permission/i.test(e.message) || ['EPERM', 'EACCES'].includes(e.code)) throw new Error('Windows blocked writing to the game folder.');
      if (/unsafe entry|contains a link|unexpected entry|unpack properly|outside the game folder/.test(e.message)) throw e;
      throw new Error(`Couldn’t unpack BepInEx: ${e.message}`);
    } finally {
      fs.rmSync(zip, { force: true });
      if (stage) fs.rmSync(stage, { recursive: true, force: true });
    }
    if (!hasBepInEx(dir)) throw new Error('BepInEx didn’t unpack properly.');
    fs.mkdirSync(path.join(dir, 'BepInEx', 'plugins'), { recursive: true });
  }

  // ---------- install / uninstall ----------
  const rootFor = (gameId) => {
    const g = deps.getLibrary().get(gameId);
    return g && g.installDir ? path.resolve(g.installDir) : null;
  };

  // Deletes a record's files and puts back the game files they replaced. Returns the indexes
  // (into rec.files) of entries that couldn't be removed/restored, so they stay on record.
  // With a known game root, entries pointing outside it are never touched.
  function removeModFiles(rec, root = null) {
    const files = (rec && rec.files) || [];
    const layout = deps.ext && deps.ext.removalLayout ? deps.ext.removalLayout(rec) : rec; // a disabled mod's files are at <dest>.disabled
    const failed = [];
    for (let i = files.length - 1; i >= 0; i--) {
      const { dest, backup } = (layout.files || [])[i] || {};
      if (typeof dest !== 'string' || (backup != null && typeof backup !== 'string')) continue;
      if (root && (!isInside(root, dest) || (backup && !isInside(root, backup)))) {
        if (deps.log) deps.log.warn('not removing mod file outside the game folder', dest);
        continue;
      }
      try {
        fs.rmSync(dest, { force: true });
        if (backup && lexists(backup)) fs.renameSync(backup, dest);
      } catch {
        failed.push(i);
      }
    }
    return failed.sort((a, b) => a - b);
  }

  function freeBackup(dest) {
    for (let n = 1; n < 100; n++) {
      const b = dest + BACKUP + (n > 1 ? `.${n}` : '');
      if (!lexists(b)) return b;
    }
    throw new Error(`Too many backups of ${path.basename(dest)}.`);
  }

  async function installModNow(id) {
    const mod = typeof id === 'string' ? modsCache.get(id) : null;
    if (!mod || mod.broken) throw new Error('Mod not found. Try refreshing.');
    if (mod.error) throw new Error(mod.error);
    const game = matchGame(mod);
    if (!game) throw new Error(`You need ${mod.game || 'the game this mod is for'} installed first.`);
    if (!game.installDir || !exists(game.installDir)) throw new Error('Couldn’t find the game’s folder.');
    if (!mod.files || !mod.files.length) throw new Error('This mod has no files to install.');

    const root = path.resolve(game.installDir);
    const target = path.resolve(root, safeRel(mod.installPath || ''));
    if (!isInside(root, target)) throw new Error('Mod tried to install outside the game folder.');
    const plan = [];
    const seen = new Set();
    for (const f of mod.files) {
      const rel = safeRel(f);
      const dest = path.resolve(target, rel);
      if (!rel || !isInside(root, dest) || dest === root) throw new Error(`Unsafe file path: ${f}`);
      if (seen.has(lower(dest))) continue;
      seen.add(lower(dest));
      const url = mod.fileUrls && own(mod.fileUrls, f);
      if (typeof url !== 'string' || !/^https:\/\//i.test(url)) throw new Error(`No download for ${f}.`);
      plan.push({ f, dest, url });
    }

    // Another installed mod already owns one of these files: installing on top would make
    // uninstalling either of them delete the other's file or restore the wrong backup.
    const before = deps.loadData();
    for (const [otherId, rec] of Object.entries(before.mods || {})) {
      if (otherId === id || !rec || rec.gameId !== game.id) continue;
      const theirs = new Set();
      for (const x of rec.files || []) if (x && typeof x.dest === 'string') { theirs.add(lower(x.dest)); theirs.add(lower(x.dest + '.disabled')); }
      const clash = plan.find((p) => theirs.has(lower(p.dest)));
      if (clash) throw new Error(`${path.basename(clash.dest)} is already installed by ${rec.name || otherId}. Uninstall that mod first.`);
    }

    let bepinex = false;
    if (needsBepInEx(mod) && !hasBepInEx(game.installDir)) {
      await installBepInEx(game.installDir);
      bepinex = true;
    }

    // Download everything before touching the game folder (an update that fails to download
    // leaves the installed version alone).
    for (const p of plan) {
      const r = await doFetch(p.url);
      if (!r.ok) throw new Error(`Download failed for ${p.f} (HTTP ${r.status})`);
      p.buf = Buffer.from(await r.arrayBuffer());
    }

    const data = deps.loadData();
    const old = own(data.mods, id);
    const wasDisabled = !!(old && old.disabled);
    if (old) { // updating: take the old version out first
      const failed = removeModFiles(old, root);
      if (failed.length) {
        old.files = old.files.filter((_, i) => failed.includes(i));
        deps.saveData(data);
        throw new Error('Windows blocked removing the old version. Close the game and try again.');
      }
      delete data.mods[id];
      deps.saveData(data);
    }

    const written = [];
    try {
      for (const p of plan) {
        fs.mkdirSync(path.dirname(p.dest), { recursive: true });
        assertRealInside(root, path.dirname(p.dest));
        let backup = null;
        if (lexists(p.dest)) {
          backup = freeBackup(p.dest);
          fs.renameSync(p.dest, backup);
        }
        // on record before writing, so a failed write still gets its backup put back
        written.push({ dest: p.dest, backup });
        writeFile(p.dest, p.buf);
      }
    } catch (e) {
      removeModFiles({ files: written });
      throw friendlyWriteError(e);
    }
    data.mods[id] = { version: mod.version, gameId: game.id, files: written, installedAt: Date.now(), name: mod.name };
    deps.saveData(data);
    if (wasDisabled && deps.ext) try { deps.ext.setModEnabled(id, false); } catch {} // an update keeps the mod switched off
    return { bepinex };
  }

  function uninstallModNow(id) {
    if (typeof id !== 'string') throw new Error('That mod isn’t installed.');
    const data = deps.loadData();
    const rec = own(data.mods, id);
    if (rec) {
      const failed = removeModFiles(rec, rootFor(rec.gameId));
      if (failed.length) {
        rec.files = (rec.files || []).filter((_, i) => failed.includes(i));
        deps.saveData(data);
        throw new Error('Windows blocked removing some of the mod’s files. Close the game and try again.');
      }
      delete data.mods[id];
    }
    deps.saveData(data);
  }

  return {
    fetchMods,
    getModsList,
    decorateMods,
    matchGame,
    installBepInEx: (dir) => serialize(() => installBepInEx(dir)),
    installMod: (id) => serialize(() => installModNow(id)),
    uninstallMod: (id) => serialize(() => uninstallModNow(id)),
    removeModFiles,
    serialize,
    getMod: (id) => (typeof id === 'string' ? modsCache.get(id) : undefined),
    getTree,
    setModsList: (mods) => { modsCache = new Map(mods.map((m) => [m.id, m])); },
  };
}

module.exports = {
  create, safeRel, isInside, needsBepInEx, hasBepInEx, findUnityExe, exeArch, checkArchiveEntries, createLock, BACKUP,
  run, listTree, assertRealInside,
};
