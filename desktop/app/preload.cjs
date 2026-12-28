const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('host', {
  copy: what => ipcRenderer.send('copy', what),
  tables: () => ipcRenderer.send('tables'),
  onStatus: show => ipcRenderer.on('status', (event, status) => show(status)),
});
