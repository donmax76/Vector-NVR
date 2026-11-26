const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vektorDesktop', {
  isElectron: true,
  platform: process.platform,
  getDisplays: () => ipcRenderer.invoke('nvr:get-displays'),
  openMonitorWindow: (screenId, monitorIndex, title) =>
    ipcRenderer.invoke('nvr:open-monitor-window', { screenId, monitorIndex, title }),
});
