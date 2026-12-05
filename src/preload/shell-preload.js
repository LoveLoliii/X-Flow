const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('xFlowAPI', {
  getConfig: () => ipcRenderer.invoke('app:get-config'),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('window:set-always-on-top', flag),
  setPip: (enabled) => ipcRenderer.invoke('window:set-pip', enabled),
  saveSettings: (partial) => ipcRenderer.invoke('settings:save', partial),
  expandKeyword: (keyword, languages) => ipcRenderer.invoke('search:expand-keyword', keyword, languages),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateReady: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('update:ready', handler);
    return () => ipcRenderer.removeListener('update:ready', handler);
  },
  recordWatched: (ids) => ipcRenderer.invoke('watched:record', ids),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  onMaximizedChanged: (callback) => {
    const handler = (_event, isMax) => callback(isMax);
    ipcRenderer.on('window:maximized-changed', handler);
    return () => ipcRenderer.removeListener('window:maximized-changed', handler);
  },
  onMediaBatch: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('x:media-batch', handler);
    return () => ipcRenderer.removeListener('x:media-batch', handler);
  },
  onProfileDetected: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('x:profile', handler);
    return () => ipcRenderer.removeListener('x:profile', handler);
  },
  onMenuCommand: (callback) => {
    const handler = (_event, cmd) => callback(cmd);
    ipcRenderer.on('menu:command', handler);
    return () => ipcRenderer.removeListener('menu:command', handler);
  },
  onUpdateMessage: (callback) => {
    const handler = (_event, msg) => callback(msg);
    ipcRenderer.on('update:message', handler);
    return () => ipcRenderer.removeListener('update:message', handler);
  },
});
