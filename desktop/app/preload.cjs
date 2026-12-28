const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('host', {
  copy: what => ipcRenderer.send('copy', what),
  link: () => ipcRenderer.send('link'),
  allow: () => ipcRenderer.send('allow'),
  tables: () => ipcRenderer.send('tables'),
  join: text => ipcRenderer.send('join', text),
  onStatus: show => ipcRenderer.on('status', (event, status) => show(status)),
});
