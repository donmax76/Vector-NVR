const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vektorDesktop', {
  isElectron: true,
  platform: process.platform,
  getVersion: () => ipcRenderer.invoke('nvr:get-version'),
  getDisplays: () => ipcRenderer.invoke('nvr:get-displays'),
  openMonitorWindow: (screenId, monitorIndex, title) =>
    ipcRenderer.invoke('nvr:open-monitor-window', { screenId, monitorIndex, title }),
});
