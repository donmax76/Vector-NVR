const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vektorDesktop', {
  isElectron: true,
  platform: process.platform,
  getVersion: () => ipcRenderer.invoke('nvr:get-version'),
  getDisplays: () => ipcRenderer.invoke('nvr:get-displays'),
  openMonitorWindow: (screenId, monitorIndex, title) =>
    ipcRenderer.invoke('nvr:open-monitor-window', { screenId, monitorIndex, title }),
  setFullscreen: (enabled) => ipcRenderer.invoke('nvr:set-fullscreen', Boolean(enabled)),
  getFullscreen: () => ipcRenderer.invoke('nvr:get-fullscreen'),
  openLogFolder: () => ipcRenderer.invoke('nvr:open-log-folder'),
  openArchiveFolder: () => ipcRenderer.invoke('nvr:open-archive-folder'),
  onFullscreenChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, isFs) => callback(Boolean(isFs));
    ipcRenderer.on('nvr:fullscreen-changed', handler);
    return () => ipcRenderer.removeListener('nvr:fullscreen-changed', handler);
  },
});
