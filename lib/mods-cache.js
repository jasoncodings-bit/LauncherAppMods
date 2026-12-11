// Offline cache for the Mods tab: keeps the last mod list (and any READMEs that were
// opened) in userData so the tab still works when GitHub is unreachable or rate-limiting.
const fs = require('fs');
const path = require('path');

function createModsCache(app) {
  const file = () => path.join(app.getPath('userData'), 'mods-cache.json');
  let mem = null;

  function read() {
    if (mem) return mem;
    try {
      mem = JSON.parse(fs.readFileSync(file(), 'utf8'));
      if (!mem || typeof mem !== 'object' || !Array.isArray(mem.mods)) mem = null;
    } catch {
      mem = null;
    }
    return mem || { repo: '', savedAt: 0, mods: [], readmes: {} };
  }

  function write(c) {
    mem = c;
    try {
      fs.mkdirSync(path.dirname(file()), { recursive: true });
      fs.writeFileSync(file(), JSON.stringify(c));
    } catch {}
  }

  return {
    // mods: the raw entries from fetchMods (fileUrls included, so the list is complete).
    saveList(repo, mods) {
      const old = read();
      const ids = new Set(mods.map((m) => m.id));
      const readmes = old.repo === repo
        ? Object.fromEntries(Object.entries(old.readmes || {}).filter(([id]) => ids.has(id)))
        : {};
      write({ repo, savedAt: Date.now(), mods, readmes });
    },
    loadList(repo) {
      const c = read();
      return c.repo === repo && c.mods.length ? { savedAt: c.savedAt, mods: c.mods } : null;
    },
    saveReadme(repo, id, text) {
      const c = read();
      if (c.repo !== repo) return;
      write({ ...c, readmes: { ...(c.readmes || {}), [id]: text } });
    },
    loadReadme(repo, id) {
      const c = read();
      return c.repo === repo && c.readmes && typeof c.readmes[id] === 'string' ? c.readmes[id] : null;
    },
  };
}

module.exports = { createModsCache };
