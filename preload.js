const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getLibrary: () => ipcRenderer.invoke('getLibrary'),
  launch: (id) => ipcRenderer.invoke('launch', id),
  toggleList: (list, id) => ipcRenderer.invoke('toggleList', list, id),
  pickFile: (kind) => ipcRenderer.invoke('pickFile', kind),
  saveCustom: (game) => ipcRenderer.invoke('saveCustom', game),
  removeCustom: (id) => ipcRenderer.invoke('removeCustom', id),
  openFolder: (id) => ipcRenderer.invoke('openFolder', id),
  openSteam: (id, where) => ipcRenderer.invoke('openSteam', id, where),
  setSetting: (key, value) => ipcRenderer.invoke('setSetting', key, value),
  getMods: () => ipcRenderer.invoke('getMods'),
  installMod: (id) => ipcRenderer.invoke('installMod', id),
  uninstallMod: (id) => ipcRenderer.invoke('uninstallMod', id),
  openUrl: (url) => ipcRenderer.invoke('openUrl', url),
  // app shell / Settings page (lib/shell.js)
  shell: {
    getInfo: () => ipcRenderer.invoke('shell:getInfo'),
    setLoginItem: (on) => ipcRenderer.invoke('shell:setLoginItem', on),
    setCloseAction: (v) => ipcRenderer.invoke('shell:setCloseAction', v),
    setHotkey: (acc) => ipcRenderer.invoke('shell:setHotkey', acc),
    pickSteamFolder: () => ipcRenderer.invoke('shell:pickSteamFolder'),
    clearSteamFolder: () => ipcRenderer.invoke('shell:clearSteamFolder'),
    setModRepo: (repo) => ipcRenderer.invoke('shell:setModRepo', repo),
    clearFavorites: () => ipcRenderer.invoke('shell:clearFavorites'),
    openDataFolder: () => ipcRenderer.invoke('shell:openDataFolder'),
    resetData: () => ipcRenderer.invoke('shell:resetData'),
    onLaunched: (fn) => ipcRenderer.on('shell:launched', (_e, id, t) => fn(id, t)),
  },
  // running games and play history (lib/running.js, lib/activity.js)
  onRunning: (cb) => ipcRenderer.on('running', (_e, ids, details) => cb(ids, details || [])),
  getRunning: () => ipcRenderer.invoke('running:get'),
  getActivity: (sinceMs) => ipcRenderer.invoke('activity:get', sinceMs),
  onGameUpdate: (cb) => ipcRenderer.on('gameUpdate', (_e, u) => cb(u)),
  // collections (lib/collections.js)
  collections: {
    list: () => ipcRenderer.invoke('collections:list'),
    create: (name) => ipcRenderer.invoke('collections:create', name),
    rename: (id, name) => ipcRenderer.invoke('collections:rename', id, name),
    remove: (id) => ipcRenderer.invoke('collections:remove', id),
    toggleGame: (collectionId, gameId) => ipcRenderer.invoke('collections:toggleGame', collectionId, gameId),
    setMembership: (gameId, collectionIds) => ipcRenderer.invoke('collections:setMembership', gameId, collectionIds),
  },
  // what each game cost (lib/prices.js)
  prices: {
    get: () => ipcRenderer.invoke('prices:get'),
    set: (gameId, amount, currency, source) => ipcRenderer.invoke('prices:set', gameId, amount, currency, source),
    region: () => ipcRenderer.invoke('prices:region'),
    rates: (base) => ipcRenderer.invoke('prices:rates', base),
    fetchStore: (gameIds, opts) => ipcRenderer.invoke('prices:fetchStore', gameIds, opts),
  },
  // system accent color (lib/theme.js)
  theme: {
    get: () => ipcRenderer.invoke('theme:get'),
    onAccentChanged: (fn) => {
      const listener = (_e, hex) => fn(hex);
      ipcRenderer.on('theme:accentChanged', listener);
      return () => ipcRenderer.removeListener('theme:accentChanged', listener);
    },
  },
  // optional GitHub token (lib/github-auth.js); the token itself never comes back to the renderer
  github: {
    status: () => ipcRenderer.invoke('github:status'),
    setToken: (token) => ipcRenderer.invoke('github:setToken', token),
    clearToken: () => ipcRenderer.invoke('github:clearToken'),
  },
  // auto-update (lib/updater.js)
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    state: () => ipcRenderer.invoke('update:state'),
    onAvailable: (fn) => ipcRenderer.on('update:available', (_e, u) => fn(u)),
    onProgress: (fn) => ipcRenderer.on('update:progress', (_e, p) => fn(p)),
  },
  // the user's own games from the repo (lib/repo-games.js)
  getRepoGames: (force) => ipcRenderer.invoke('getRepoGames', force),
  installRepoGame: (id) => ipcRenderer.invoke('installRepoGame', id),
  uninstallRepoGame: (id) => ipcRenderer.invoke('uninstallRepoGame', id),
  onRepoGameProgress: (fn) => ipcRenderer.on('repoGames:progress', (_e, id, info) => fn(id, info)),
  // mod manager
  setModEnabled: (id, enabled) => ipcRenderer.invoke('setModEnabled', id, enabled),
  getInstalledMods: (gameId) => ipcRenderer.invoke('getInstalledMods', gameId),
  setPluginEnabled: (gameId, rel, enabled) => ipcRenderer.invoke('setPluginEnabled', gameId, rel, enabled),
  openBepInEx: (gameId, what) => ipcRenderer.invoke('openBepInEx', gameId, what),
  removeBepInEx: (gameId) => ipcRenderer.invoke('removeBepInEx', gameId),
  getModReadme: (id) => ipcRenderer.invoke('getModReadme', id),
  listModConfigs: (gameId) => ipcRenderer.invoke('listModConfigs', gameId),
  readModConfig: (gameId, rel) => ipcRenderer.invoke('readModConfig', gameId, rel),
  saveModConfig: (gameId, rel, opts, stamp) => ipcRenderer.invoke('saveModConfig', gameId, rel, opts, stamp),
  getGameDetails: (id, force) => ipcRenderer.invoke('getGameDetails', id, force),
  setFullscreen: (on) => ipcRenderer.invoke('setFullscreen', on),
  onCouchToggle: (fn) => ipcRenderer.on('couch:toggle', () => fn()),
  // last scan from disk at startup, then fresh scans as they finish (lib/library-cache.js)
  getCachedLibrary: () => ipcRenderer.invoke('getCachedLibrary'),
  onLibraryUpdated: (cb) => {
    const fn = (_e, lib) => cb(lib);
    ipcRenderer.on('libraryUpdated', fn);
    return () => ipcRenderer.removeListener('libraryUpdated', fn);
  },
  // renderer errors into the main log (lib/log.js)
  logError: (info) => ipcRenderer.send('logError', info),
});
