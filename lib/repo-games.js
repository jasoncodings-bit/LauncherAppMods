// Games from the mods repo: any folder with a game.json is a game (the user's own games).
//
// game.json:
//   { "name", "description", "version", "author", "genre", "tags": [], "exe": "MyGame.exe",
//     "args"?: "", "image"?: "thumbnail.png", "download"?: "https://github.com/.../releases/download/.../MyGame.zip" }
//
// Two ways to ship a game:
//   - its files in the repo folder (each file under GitHub's 100 MB limit), or
//   - "download": a zip in a GitHub Release (for big builds). The zip may hold the game at its root or in one folder.
//
// Games install to %LOCALAPPDATA%\Launchpad\Games\<folder> (no admin) and appear in the library as source "repo".
// Installs are staged in a temp folder and only swapped in once complete, so a failed update keeps the old version.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { safeRel, isInside, checkArchiveEntries, createLock, run, listTree } = require('./mods');

const UA = 'Launchpad-Launcher';
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const IMAGE_RE = /^(thumbnail|cover|preview|icon|banner)\.(png|jpe?g|webp|gif)$/i;
// Where a "download" zip may come from: GitHub release assets and raw files only.
const DOWNLOAD_RE = /^https:\/\/(github\.com\/[^/]+\/[^/]+\/releases\/download\/|raw\.githubusercontent\.com\/)/i;

const own = (o, k) => (o && typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const slug = (id) => id.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'game';

function dirSize(dir) {
  let n = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) n += dirSize(p); else if (e.isFile()) n += fs.statSync(p).size;
    }
  } catch {}
  return n;
}

/**
 * deps: { getTree(maxAgeMs), getRepoName(), loadData, saveData, cacheFile: () => path, gamesRoot: () => path,
 *         tempDir: () => path, progress(id, info), tarPath?, fetch?, log? }
 */
function create(deps) {
  const doFetch = (...a) => (deps.fetch || globalThis.fetch)(...a);
  const tarPath = () => deps.tarPath || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const serialize = createLock();
  let list = new Map(); // id -> game from the repo (with private fileUrls)

  const records = (data) => (data.repoGames && typeof data.repoGames === 'object' ? data.repoGames : {});

  function decorate() {
    const recs = records(deps.loadData());
    return [...list.values()].map(({ fileUrls, ...g }) => {
      const rec = own(recs, g.id);
      const installed = !!(rec && exists(path.join(rec.dir, rec.exe)));
      return { ...g, installed, installedVersion: installed ? rec.version || '?' : null, libraryId: `repo:${g.id}` };
    });
  }

  function saveCache(repo) {
    try { fs.writeFileSync(deps.cacheFile(), JSON.stringify({ repo, savedAt: Date.now(), games: [...list.values()] })); } catch {}
  }
  function loadCache(repo) {
    try {
      const c = JSON.parse(fs.readFileSync(deps.cacheFile(), 'utf8'));
      if (c.repo !== repo || !Array.isArray(c.games)) return null;
      return c;
    } catch { return null; }
  }

  async function fetchGames(force) {
    const { repo, blobs, raw } = await deps.getTree(force ? 0 : 60_000);
    const manifests = blobs.filter((p) => path.posix.basename(p).toLowerCase() === 'game.json');
    const games = await Promise.all(manifests.map(async (mp) => {
      const dir = path.posix.dirname(mp);
      const prefix = dir === '.' ? '' : dir + '/';
      const id = dir === '.' ? '(root)' : dir;
      try {
        if (RESERVED.has(id) || id === '(root)') throw new Error('put each game in its own folder');
        const r = await doFetch(raw(mp), { headers: { 'User-Agent': UA } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = JSON.parse((await r.text()).replace(/^\uFEFF/, ''));
        if (!j || typeof j !== 'object') throw new Error('not an object');
        const inDir = blobs.filter((p) => p.startsWith(prefix) && p !== mp).map((p) => p.slice(prefix.length));
        const image = j.image ? safeRel(j.image) : inDir.find((f) => IMAGE_RE.test(f));
        const readme = inDir.find((f) => /^readme(\.md|\.markdown|\.txt)?$/i.test(f));
        const download = typeof j.download === 'string' && j.download ? j.download : '';
        let error = '';
        if (download && !DOWNLOAD_RE.test(download)) error = 'The download link must be a GitHub release file.';
        const files = download ? [] : inDir.filter((f) => f !== image && f !== readme && !f.startsWith('screenshots/'));
        for (const f of files) safeRel(f);
        const exe = j.exe ? safeRel(j.exe) : '';
        if (!exe) error ||= 'game.json needs an "exe" (the file to start).';
        else if (!download && !files.includes(exe)) error ||= `${exe} isn’t in the game’s folder.`;
        if (!download && !files.length) error ||= 'No game files found. Add them to the folder, or a "download" link.';
        return {
          id,
          name: String(j.name || path.posix.basename(dir)),
          description: String(j.description || ''),
          version: j.version != null ? String(j.version) : '',
          author: String(j.author || ''),
          genre: String(j.genre || ''),
          tags: Array.isArray(j.tags) ? j.tags.map(String).slice(0, 8) : [],
          exe,
          args: typeof j.args === 'string' ? j.args : '',
          imageUrl: image ? raw(prefix + image) : null,
          readmeUrl: readme ? raw(prefix + readme) : null,
          pageUrl: `https://github.com/${repo}/tree/HEAD/${dir}`,
          download,
          fileCount: files.length,
          error,
          fileUrls: Object.fromEntries(files.map((f) => [f, raw(prefix + f)])),
        };
      } catch (e) {
        return { id, broken: true, name: id, error: `Couldn’t read game.json (${e.message})`, tags: [] };
      }
    }));
    list = new Map(games.map((g) => [g.id, g]));
    saveCache(repo);
    return { ok: true, repo, games: decorate() };
  }

  async function getGames(force) {
    try {
      return await fetchGames(force);
    } catch (e) {
      const cached = loadCache(deps.getRepoName());
      if (cached) {
        list = new Map(cached.games.map((g) => [g.id, g]));
        return { ok: true, offline: true, cachedAt: cached.savedAt, error: e.message, games: decorate() };
      }
      return { ok: false, error: e.message || String(e), games: decorate() };
    }
  }

  // Streams a URL to a file, reporting progress.
  async function download(url, file, id, label) {
    const r = await doFetch(url, { headers: { 'User-Agent': UA } });
    if (!r.ok) throw new Error(`Download failed (HTTP ${r.status})`);
    const total = Number(r.headers.get('content-length')) || 0;
    const out = fs.createWriteStream(file);
    let received = 0;
    try {
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (!out.write(Buffer.from(value))) await new Promise((res) => out.once('drain', res));
        deps.progress(id, { phase: label, received, total });
      }
    } finally {
      await new Promise((res) => out.end(res));
    }
  }

  async function installNow(id) {
    const g = typeof id === 'string' ? list.get(id) : undefined;
    if (!g || g.broken) throw new Error('Game not found. Try refreshing.');
    if (g.error) throw new Error(g.error);
    const root = path.resolve(deps.gamesRoot());
    const dest = path.resolve(root, slug(path.posix.basename(g.id)));
    if (!isInside(root, dest) || dest === root) throw new Error('Invalid game folder.');
    fs.mkdirSync(root, { recursive: true });

    const tmp = deps.tempDir();
    const stage = fs.mkdtempSync(path.join(root, `.${slug(path.posix.basename(g.id))}-installing-`));
    let zip = null;
    try {
      let gameDir = stage;
      if (g.download) {
        zip = path.join(tmp, `launchpad-game-${Date.now()}-${process.pid}.zip`);
        await download(g.download, zip, g.id, 'Downloading');
        deps.progress(g.id, { phase: 'Unpacking' });
        try { checkArchiveEntries((await run(tarPath(), ['-tf', zip])).split('\n')); }
        catch (e) { throw new Error(String(e.message).replace('BepInEx archive', 'The game’s zip')); }
        await run(tarPath(), ['-xf', zip, '-C', stage]);
        listTree(stage); // throws on links or odd entries
        // A zip holding one top-level folder: use that folder as the game folder.
        const top = fs.readdirSync(stage, { withFileTypes: true });
        if (top.length === 1 && top[0].isDirectory() && !exists(path.join(stage, g.exe))) gameDir = path.join(stage, top[0].name);
      } else {
        const files = Object.keys(g.fileUrls);
        let done = 0;
        for (const rel of files) {
          const out = path.resolve(stage, safeRel(rel));
          if (!isInside(stage, out)) throw new Error(`Unsafe file path: ${rel}`);
          fs.mkdirSync(path.dirname(out), { recursive: true });
          await download(g.fileUrls[rel], out, g.id, 'Downloading');
          deps.progress(g.id, { phase: 'Downloading', received: ++done, total: files.length, files: true });
        }
      }
      const exe = path.resolve(gameDir, g.exe);
      if (!isInside(gameDir, exe) || !exists(exe)) throw new Error(`${g.exe} wasn’t found in the download.`);

      // Cover art, kept next to the game so the library works offline.
      let cover = '';
      if (g.imageUrl) {
        try {
          const ext = (path.extname(new URL(g.imageUrl).pathname) || '.png').toLowerCase();
          fs.mkdirSync(path.join(gameDir, '.launchpad'), { recursive: true });
          cover = path.join('.launchpad', `cover${ext}`);
          await download(g.imageUrl, path.join(gameDir, cover), g.id, 'Downloading');
        } catch { cover = ''; }
      }

      // Swap in the new version only now that it's complete.
      deps.progress(g.id, { phase: 'Installing' });
      const old = `${dest}.old-${Date.now()}`;
      if (exists(dest)) fs.renameSync(dest, old);
      try { fs.renameSync(gameDir, dest); }
      catch (e) { if (exists(old)) fs.renameSync(old, dest); throw e; }
      if (exists(old)) fs.rmSync(old, { recursive: true, force: true });

      const data = deps.loadData();
      data.repoGames = { ...records(data) };
      data.repoGames[g.id] = {
        name: g.name, version: g.version, dir: dest, exe: g.exe, args: g.args, cover,
        genre: g.genre, size: dirSize(dest), installedAt: Date.now(),
      };
      deps.saveData(data);
    } catch (e) {
      if (['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw new Error('Windows blocked the install. If the game is running, close it and try again.');
      throw e;
    } finally {
      if (zip) fs.rmSync(zip, { force: true });
      fs.rmSync(stage, { recursive: true, force: true });
      deps.progress(g.id, null);
    }
  }

  function uninstallNow(id) {
    const data = deps.loadData();
    const rec = own(records(data), id);
    if (!rec) return;
    const root = path.resolve(deps.gamesRoot());
    const dir = path.resolve(rec.dir || '');
    if (isInside(root, dir) && dir !== root) {
      try { fs.rmSync(dir, { recursive: true, force: true }); }
      catch (e) { throw new Error(['EPERM', 'EBUSY', 'EACCES'].includes(e.code) ? 'Some files are in use. Close the game and try again.' : e.message); }
    }
    data.repoGames = { ...records(data) };
    delete data.repoGames[id];
    deps.saveData(data);
  }

  // Installed games for the library scan.
  function scan(data) {
    const out = [];
    for (const [id, rec] of Object.entries(records(data))) {
      if (RESERVED.has(id) || !rec || !rec.dir || !rec.exe) continue;
      const exePath = path.join(rec.dir, rec.exe);
      if (!exists(exePath)) continue;
      const cover = rec.cover ? path.join(rec.dir, rec.cover) : '';
      out.push({
        id: `repo:${id}`, source: 'repo', repoId: id, name: rec.name || id, exePath, args: rec.args || '',
        installDir: rec.dir, size: rec.size || 0, lastPlayed: 0, version: rec.version || '',
        art: cover && exists(cover) ? { cover: pathToFileURL(cover).href } : {},
      });
    }
    return out;
  }

  return {
    getGames,
    install: (id) => serialize(() => installNow(id)),
    uninstall: (id) => serialize(() => uninstallNow(id)),
    scan,
    decorate,
  };
}

module.exports = { create, slug, DOWNLOAD_RE };
