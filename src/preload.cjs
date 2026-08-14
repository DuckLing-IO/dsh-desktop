const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  getState: () => ipcRenderer.invoke('desktop:get-state'),
  onState: (listener) => {
    const handler = (_event, state) => listener(state)
    ipcRenderer.on('desktop:state', handler)
    return () => ipcRenderer.removeListener('desktop:state', handler)
  },
  minimize: () => ipcRenderer.send('desktop:window-minimize'),
  toggleMaximize: () => ipcRenderer.send('desktop:window-toggle-maximize'),
  close: () => ipcRenderer.send('desktop:window-close'),
  navigateBack: () => ipcRenderer.send('desktop:navigate-back'),
  navigateForward: () => ipcRenderer.send('desktop:navigate-forward'),
  openMenu: (menu, anchorX) => ipcRenderer.send('desktop:menu-open', { menu, anchorX }),
  closeMenu: () => ipcRenderer.send('desktop:menu-dismiss'),
  retry: () => ipcRenderer.send('desktop:retry'),
  selectDsh: () => ipcRenderer.send('desktop:select-dsh'),
  openDshInstall: () => ipcRenderer.send('desktop:open-dsh-install'),
  quit: () => ipcRenderer.send('desktop:quit'),
})
