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
  // [perf] instant startup + error forwarding
  getCachedLibrary: () => ipcRenderer.invoke('getCachedLibrary'),
  onLibraryUpdated: (cb) => {
    const fn = (_e, lib) => cb(lib);
    ipcRenderer.on('libraryUpdated', fn);
    return () => ipcRenderer.removeListener('libraryUpdated', fn);
  },
  logError: (info) => ipcRenderer.send('logError', info),
  // [/perf]
});
