// Caches app.getFileIcon() results (as data URLs) by path + mtime + size in userData/icon-cache.json.
// The first getFileIcon call costs ~45 ms of shell work; cached icons are free on later starts.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const log = require('./log');
const { writeFileAtomic, writeFileAtomicSync } = require('./store');

const file = () => path.join(app.getPath('userData'), 'icon-cache.json');
let entries = null; // path -> { k: "mtime:size", d: dataURL, t: lastUsed }
let loading = null;
let saveTimer = null;
let dirty = false;
const inflight = new Map();

function loadOnce() {
  loading ||= fs.promises.readFile(file(), 'utf8')
    .then((t) => JSON.parse(t))
    .catch(() => ({}))
    .then((j) => { entries = j && typeof j === 'object' ? j : {}; });
  return loading;
}

function prune() {
  const cutoff = Date.now() - 90 * 864e5; // forget icons not needed for 90 days
  for (const [p, e] of Object.entries(entries)) if ((e.t || 0) < cutoff) delete entries[p];
}
function scheduleSave() {
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!dirty) return;
    dirty = false;
    prune();
    try { await writeFileAtomic(file(), JSON.stringify(entries)); } catch (e) { log.warn('icon cache save failed', e); }
  }, 1500);
}
function saveSync() {
  if (!dirty || !entries) return;
  dirty = false;
  prune();
  try { writeFileAtomicSync(file(), JSON.stringify(entries), { fsync: false }); } catch {}
}
process.on('exit', saveSync);

// Returns a data URL, or null when the file is missing or has no icon.
async function iconFor(p) {
  if (!p) return null;
  await loadOnce();
  let st;
  try { st = await fs.promises.stat(p); } catch { return null; }
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = entries[p];
  if (hit && hit.k === key) {
    if (Date.now() - (hit.t || 0) > 864e5) { hit.t = Date.now(); scheduleSave(); }
    return hit.d;
  }
  const id = `${p}|${key}`;
  if (!inflight.has(id)) {
    inflight.set(id, (async () => {
      try {
        const d = (await app.getFileIcon(p, { size: 'large' })).toDataURL();
        entries[p] = { k: key, d, t: Date.now() };
        scheduleSave();
        return d;
      } catch {
        return null;
      } finally {
        inflight.delete(id);
      }
    })());
  }
  return inflight.get(id);
}

// Start reading the cache file early (during app startup).
const warm = () => loadOnce();

module.exports = { iconFor, warm };
