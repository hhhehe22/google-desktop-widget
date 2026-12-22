const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('widgetAPI', {
  hide: () => ipcRenderer.send('widget:hide'),
  quit: () => ipcRenderer.send('widget:quit'),
  reloadUI: () => ipcRenderer.send('widget:reload-ui'),
  getAutoStart: () => ipcRenderer.invoke('widget:get-autostart'),
  toggleAutoStart: () => ipcRenderer.invoke('widget:toggle-autostart')
});
