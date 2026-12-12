// Instant startup: the last scan result is kept in userData/library-cache.json.
//  - getCachedLibrary (IPC) returns it right away (or the fresh result if a scan already finished).
//  - scan() runs scanAll(), shares one in-flight scan between callers while the data hasn't changed,
//    saves the result to disk, and pushes it to the window as 'libraryUpdated' when main started it.
// Whatever reaches the renderer gets the current user state (opts.live) on top of the scanned games.
const { app, ipcMain, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const log = require('./log');
const { writeFileAtomic } = require('./store');

const FORMAT = 1;
const file = () => path.join(app.getPath('userData'), 'library-cache.json');

let opts = null; // { scanAll, loadData, dataVersion, onCached, live(data) -> payload fields that change without a rescan }
let diskCache = null; // Promise<result|null>
let latest = null; // newest fresh scan result this session
let inflight = null; // { version, promise }
let scanSeq = 0;
const startedAt = Date.now();
let rendererAsked = false;

function readDisk() {
  diskCache ||= fs.promises.readFile(file(), 'utf8')
    .then((t) => {
      const j = JSON.parse(t);
      return j && j.format === FORMAT && j.result && Array.isArray(j.result.games) ? j.result : null;
    })
    .catch((e) => { if (e.code !== 'ENOENT') log.warn('library cache unreadable', e.message); return null; });
  return diskCache;
}

let writeChain = Promise.resolve();
function writeDisk(result) {
  const { scanId, ...rest } = result;
  const text = JSON.stringify({ format: FORMAT, savedAt: Date.now(), result: rest });
  // one write at a time, in scan order, so an older result can never land last
  writeChain = writeChain.then(() => writeFileAtomic(file(), text)).catch((e) => log.warn('library cache save failed', e));
  return writeChain;
}

// Favorites, collections, settings, play dates, running games and the like come from the data
// file and the running monitor as they are now, not from the (older) scan result.
function withLiveData(result) {
  const data = opts.loadData();
  const games = result.games.map((g) => {
    const p = data.played && data.played[g.id];
    return p && p > (g.lastPlayed || 0) ? { ...g, lastPlayed: p } : g;
  });
  return { ...result, games, ...opts.live(data) };
}

function broadcast(result) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('libraryUpdated', result);
  }
}

// Runs a scan (or joins the one in flight if nothing was saved since it started).
function scan({ push = false } = {}) {
  const version = opts.dataVersion();
  if (inflight && inflight.version === version) {
    if (push) inflight.push = true;
    return inflight.promise;
  }
  const done = log.time('scan');
  const entry = { version, push };
  entry.promise = (async () => {
    const result = await opts.scanAll();
    result.scanId = `${process.pid}.${startedAt}.${++scanSeq}`; // unique per process; never persisted
    result.scannedAt = Date.now();
    done(`(${result.games.length} games)`);
    latest = result;
    writeDisk(result);
    if (entry.push && rendererAsked) broadcast(withLiveData(result));
    return result;
  })().finally(() => { if (inflight === entry) inflight = null; });
  inflight = entry;
  return entry.promise;
}

function init(o) {
  opts = o;
  readDisk(); // start reading now, while the window is being created

  ipcMain.handle('getCachedLibrary', async () => {
    rendererAsked = true;
    if (latest) return { ...withLiveData(latest), cached: false };
    const c = await readDisk();
    if (!c) {
      // first run: nothing to show yet, so wait for the scan that is already running
      const r = inflight ? await inflight.promise.catch(() => null) : null;
      return r ? { ...withLiveData(r), cached: false } : null;
    }
    const r = withLiveData(c);
    opts.onCached && opts.onCached(r.games);
    return { ...r, scanId: null, cached: true }; // a cached result is never "already applied"
  });

  // Background scan at startup. setImmediate lets createWindow (also waiting on ready) go first,
  // so the scan's process spawn and file reads overlap with page load instead of delaying the window.
  // The cached games are handed to main first, so launching works at once and a failing scanner can fall back to them.
  app.whenReady().then(() => setImmediate(async () => {
    const c = await readDisk();
    if (c && opts.onCached) opts.onCached(c.games);
    scan({ push: true }).catch((e) => log.error('startup scan failed', e));
  }));
}

module.exports = { init, scan };
