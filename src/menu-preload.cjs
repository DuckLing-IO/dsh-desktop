const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('menuHost', {
  command: command => ipcRenderer.send('desktop:menu-command', command),
  dismiss: () => ipcRenderer.send('desktop:menu-dismiss'),
})
