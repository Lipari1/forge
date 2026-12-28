const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('host', {
  copy: () => ipcRenderer.send('copy'),
  tables: () => ipcRenderer.send('tables'),
  onStatus: show => ipcRenderer.on('status', (event, status) => show(status)),
});
