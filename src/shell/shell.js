const loadingPanel = document.querySelector('#loading-panel')
const errorPanel = document.querySelector('#error-panel')
const loadingStatus = document.querySelector('#loading-status')
const errorTitle = document.querySelector('#error-title')
const errorMessage = document.querySelector('#error-message')
const diagnosticOutput = document.querySelector('#diagnostic-output')
const portOwner = document.querySelector('#port-owner')
const selectDshButton = document.querySelector('#select-dsh')
const installDshButton = document.querySelector('#install-dsh')
const maximizeButton = document.querySelector('#maximize')
const backButton = document.querySelector('#navigate-back')
const forwardButton = document.querySelector('#navigate-forward')
const menuTriggers = [...document.querySelectorAll('.menu-trigger')]

function renderError(state) {
  const isPortConflict = state.code === 'PORT_IN_USE'
  const isDshProblem = [
    'NODE_NOT_FOUND', 'NPX_NOT_FOUND', 'NPX_CLI_NOT_FOUND', 'PNPM_NOT_FOUND', 'PNPM_CLI_NOT_FOUND', 'DSH_VERSION_TOO_OLD',
    'DSH_SOURCE_NOT_FOUND', 'DSH_SOURCE_INVALID', 'DSH_SOURCE_DEPENDENCIES_MISSING',
    'DSH_SOURCE_NOT_BUILT', 'DSH_EXECUTABLE_MISSING', 'DSH_MANIFEST_INVALID',
  ].includes(state.code)
  errorTitle.textContent = state.title || (isPortConflict ? '本地端口已被占用' : 'DeepSeek Harness 未能启动')
  errorMessage.textContent = isPortConflict
    ? '桌面应用不会结束或接管未知进程。请关闭占用本地服务端口的程序，然后重新检测。'
    : (state.message || '后台服务未能完成启动。请查看诊断信息后重试。')

  if (state.owner?.pid) {
    const name = state.owner.processName || '未知进程'
    portOwner.textContent = `${name} · PID ${state.owner.pid}`
    portOwner.hidden = false
  } else {
    portOwner.hidden = true
  }
  selectDshButton.hidden = !isDshProblem
  installDshButton.hidden = !isDshProblem
  const diagnosticCode = String(state.code || 'UNKNOWN').replace(/^DSH_/, 'DEEPSEEK_HARNESS_')
  diagnosticOutput.textContent = (state.logs || []).slice(-24).join('\n')
    || `${diagnosticCode}\n${state.detail || state.message || '没有更多诊断信息。'}`
}

function render(state) {
  const phase = state.phase || 'idle'
  document.body.dataset.phase = phase === 'error' ? 'error' : phase === 'ready' ? 'ready' : 'booting'
  document.body.dataset.theme = state.theme === 'dark' ? 'dark' : 'light'
  document.body.dataset.maximized = String(Boolean(state.maximized))
  document.body.dataset.menuOpen = state.openMenu || ''
  maximizeButton.setAttribute('aria-label', state.maximized ? '还原' : '最大化')
  maximizeButton.title = state.maximized ? '还原' : '最大化'
  backButton.disabled = !state.canGoBack
  forwardButton.disabled = !state.canGoForward
  for (const trigger of menuTriggers) {
    const expanded = trigger.dataset.menu === state.openMenu
    trigger.setAttribute('aria-expanded', String(expanded))
    trigger.dataset.open = String(expanded)
  }

  if (phase === 'error') {
    loadingPanel.hidden = true
    errorPanel.hidden = false
    renderError(state)
    return
  }

  errorPanel.hidden = true
  loadingPanel.hidden = false
  loadingStatus.textContent = state.message || '正在启动 DeepSeek Harness'
}

document.querySelector('#minimize').addEventListener('click', () => window.desktop.minimize())
backButton.addEventListener('click', () => window.desktop.navigateBack())
forwardButton.addEventListener('click', () => window.desktop.navigateForward())
maximizeButton.addEventListener('click', () => window.desktop.toggleMaximize())
document.querySelector('#close').addEventListener('click', () => window.desktop.close())
document.querySelector('#retry').addEventListener('click', () => window.desktop.retry())
selectDshButton.addEventListener('click', () => window.desktop.selectDsh())
installDshButton.addEventListener('click', () => window.desktop.openDshInstall())
document.querySelector('#quit').addEventListener('click', () => window.desktop.quit())

for (const trigger of menuTriggers) {
  const open = () => {
    const bounds = trigger.getBoundingClientRect()
    window.desktop.openMenu(trigger.dataset.menu, bounds.left - 6)
  }
  trigger.addEventListener('click', open)
  trigger.addEventListener('keydown', event => {
    if (!['ArrowDown', 'Enter', ' '].includes(event.key)) return
    event.preventDefault()
    open()
  })
}

document.addEventListener('pointerdown', event => {
  if (event.target.closest('.menu-trigger')) return
  window.desktop.closeMenu()
})

window.desktop.onState(render)
window.desktop.getState().then(render)
