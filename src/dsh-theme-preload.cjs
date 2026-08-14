const { ipcRenderer } = require('electron')

let lastTheme

function publishTheme() {
  const theme = document.body?.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
  if (theme === lastTheme) return
  lastTheme = theme
  ipcRenderer.send('desktop:dsh-theme', theme)
}

window.addEventListener('DOMContentLoaded', () => {
  publishTheme()
  if (document.body === null) return
  new MutationObserver(publishTheme).observe(document.body, {
    attributes: true,
    attributeFilter: ['data-ds-dark-theme'],
  })
})
