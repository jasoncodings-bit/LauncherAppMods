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
  onRunning: (cb) => ipcRenderer.on('running', (_e, ids) => cb(ids)),
  onGameUpdate: (cb) => ipcRenderer.on('gameUpdate', (_e, u) => cb(u)),
});
