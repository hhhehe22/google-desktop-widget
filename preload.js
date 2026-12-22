const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('widgetAPI', {
  // 창 및 시스템 제어
  hide: () => ipcRenderer.send('widget:hide'),
  quit: () => ipcRenderer.send('widget:quit'),
  reloadUI: () => ipcRenderer.send('widget:reload-ui'),
  getAutoStart: () => ipcRenderer.invoke('widget:get-autostart'),
  toggleAutoStart: () => ipcRenderer.invoke('widget:toggle-autostart'),
  openExternal: (url) => ipcRenderer.send('widget:open-external', url),

  // Google OAuth (Calendar & Tasks 공식 API)
  getAuthStatus: () => ipcRenderer.invoke('auth:status'),
  loginGoogle: () => ipcRenderer.invoke('auth:login'),
  logoutGoogle: () => ipcRenderer.invoke('auth:logout'),
  onAuthChanged: (cb) => {
    const handler = (_, payload) => cb(payload);
    ipcRenderer.on('auth:changed', handler);
    return () => ipcRenderer.removeListener('auth:changed', handler);
  },

  // Google Calendar API
  listCalendars: () => ipcRenderer.invoke('cal:list'),
  getEvents: (params) => ipcRenderer.invoke('cal:events', params),
  createEvent: (params) => ipcRenderer.invoke('cal:create', params),
  deleteEvent: (params) => ipcRenderer.invoke('cal:delete', params),

  // Google Tasks API
  listTaskLists: () => ipcRenderer.invoke('tasks:lists'),
  getTasks: (taskListId) => ipcRenderer.invoke('tasks:get', taskListId),
  createTask: (params) => ipcRenderer.invoke('tasks:create', params),
  updateTask: (params) => ipcRenderer.invoke('tasks:update', params),
  deleteTask: (params) => ipcRenderer.invoke('tasks:delete', params),

  // Google Keep 백그라운드 동기화 & 팝업
  getCachedKeep: () => ipcRenderer.invoke('keep:cached'),
  syncKeep: () => ipcRenderer.invoke('keep:sync'),
  createKeepNote: (params) => ipcRenderer.invoke('keep:create', params),
  openKeepWindow: (opts) => ipcRenderer.invoke('keep:open', opts || {}),
  logoutKeep: () => ipcRenderer.invoke('keep:logout'),
  onKeepUpdated: (cb) => {
    const handler = (_, payload) => cb(payload);
    ipcRenderer.on('keep:updated', handler);
    return () => ipcRenderer.removeListener('keep:updated', handler);
  }
});
