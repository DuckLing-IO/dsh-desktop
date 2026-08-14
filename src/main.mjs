import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  shell,
  Tray,
  WebContentsView,
} from 'electron'
import { DshService, PortInUseError } from './services/dsh-service.mjs'
import { locateDsh, MINIMUM_DSH_VERSION, persistDshSelection, validateDshSourcePath } from './services/dsh-locator.mjs'
import { DshNotificationAdapter, shouldSendNotification } from './services/notification-adapter.mjs'
import { SettingsStore } from './services/settings-store.mjs'
import { MENU_COMMANDS, MENU_DEFINITIONS, MENU_IDS } from './shell/menu-model.mjs'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(MODULE_DIR, '..')
const config = JSON.parse(readFileSync(path.join(APP_ROOT, 'desktop.config.json'), 'utf8'))
if (process.env.DSH_DESKTOP_PORT) config.port = Number(process.env.DSH_DESKTOP_PORT)
const TITLEBAR_HEIGHT = 40
const desktopDataRoot = process.env.DSH_DESKTOP_DATA_ROOT
  ? path.resolve(process.env.DSH_DESKTOP_DATA_ROOT)
  : path.join(app.getPath('appData'), 'DSH Desktop')
const defaultWorkspaceRoot = process.env.DSH_DESKTOP_WORKSPACE_ROOT
  ? path.resolve(process.env.DSH_DESKTOP_WORKSPACE_ROOT)
  : app.isPackaged
    ? path.join(desktopDataRoot, 'workspace')
    : path.join(APP_ROOT, 'workspace')
mkdirSync(desktopDataRoot, { recursive: true })
mkdirSync(path.join(desktopDataRoot, 'logs'), { recursive: true })
mkdirSync(defaultWorkspaceRoot, { recursive: true })
app.setPath('userData', desktopDataRoot)
app.setAppUserModelId('com.deepseek.harness.desktop')
if (process.env.DSH_DESKTOP_E2E === '1') app.disableHardwareAcceleration()
const settingsStore = new SettingsStore(path.join(desktopDataRoot, 'desktop-settings.json'))
let settings = settingsStore.snapshot()
let dshRuntime

let mainWindow
let dshView
let dshViewAttached = false
let menuView
let openMenuId
let menuAnchorX = 0
let menuOpenedAt = 0
let tray
let service
let allowAppQuit = false
let quitting = false
let shellLoaded = false
let errorCaptureScheduled = false
let state = {
  phase: 'idle',
  message: '桌面壳正在初始化本地运行环境。',
  theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
  maximized: false,
  fullScreen: false,
  windowVisible: false,
  canGoBack: false,
  canGoForward: false,
  openMenu: null,
  settings,
  dshRuntime: null,
  logs: [],
}

const MENU_WIDTH = 244
const INSTALL_URL = 'https://github.com/deepseek-ai/deepseek-harness#run'

function showMainWindow() {
  if (mainWindow === undefined || mainWindow.isDestroyed()) {
    void createMainWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  publishState({ windowVisible: true })
}

function hideMainWindow() {
  if (mainWindow === undefined || mainWindow.isDestroyed()) return
  closeMenu(false)
  mainWindow.hide()
  publishState({ windowVisible: false })
}

function createTray() {
  if (tray !== undefined && !tray.isDestroyed()) return
  tray = new Tray(path.join(APP_ROOT, 'assets', 'app.ico'))
  tray.setToolTip('DSH Desktop')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 DSH Desktop', click: showMainWindow },
    { type: 'separator' },
    { label: '退出', click: () => void gracefulQuit() },
  ]))
  tray.on('click', showMainWindow)
  tray.on('double-click', showMainWindow)
}

function publishState(patch = {}) {
  state = { ...state, ...patch }
  if (shellLoaded && mainWindow !== undefined && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:state', state)
  }
  if (process.env.DSH_DESKTOP_E2E === '1') {
    console.log(`DSH_DESKTOP_EVENT ${JSON.stringify({ phase: state.phase, pid: state.pid, code: state.code })}`)
  }
  const errorCapturePath = process.env.DSH_DESKTOP_ERROR_CAPTURE_PATH
  if (state.phase === 'error' && errorCapturePath && shellLoaded && !errorCaptureScheduled) {
    errorCaptureScheduled = true
    setTimeout(async () => {
      try {
        const image = await mainWindow.webContents.capturePage()
        await import('node:fs/promises').then(fs => fs.writeFile(errorCapturePath, image.toPNG()))
      } catch (error) {
        console.error('Could not capture the desktop error state:', error)
      } finally {
        void gracefulQuit()
      }
    }, 750)
  }
}

function isShellSender(event) {
  return mainWindow !== undefined && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
}

function layoutDshView() {
  if (!dshViewAttached || mainWindow === undefined || mainWindow.isDestroyed() || dshView === undefined) return
  const [width, height] = mainWindow.getContentSize()
  dshView.setBounds({
    x: 0,
    y: TITLEBAR_HEIGHT,
    width,
    height: Math.max(0, height - TITLEBAR_HEIGHT),
  })
}

function layoutMenuView() {
  if (menuView === undefined || openMenuId === undefined || mainWindow === undefined || mainWindow.isDestroyed()) return
  const [width] = mainWindow.getContentSize()
  const menuHeight = MENU_DEFINITIONS[openMenuId].height
  const menuWidth = MENU_DEFINITIONS[openMenuId].width ?? MENU_WIDTH
  const x = Math.max(4, Math.min(Math.round(menuAnchorX), width - menuWidth - 4))
  menuView.setBounds({ x, y: TITLEBAR_HEIGHT - 1, width: menuWidth, height: menuHeight })
}

function closeMenu(restoreDshFocus = false) {
  const view = menuView
  menuView = undefined
  openMenuId = undefined
  menuOpenedAt = 0
  if (view !== undefined) {
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
      try {
        mainWindow.contentView.removeChildView(view)
      } catch {
        // The view may already have been detached during window teardown.
      }
    }
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }
  if (state.openMenu !== null) publishState({ openMenu: null })
  if (restoreDshFocus && dshView !== undefined && !dshView.webContents.isDestroyed()) {
    dshView.webContents.focus()
  }
}

async function openMenu(menuId, anchorX) {
  if (!MENU_IDS.has(menuId) || quitting || mainWindow === undefined || mainWindow.isDestroyed()) return
  if (openMenuId === menuId) {
    closeMenu(true)
    return
  }

  closeMenu(false)
  openMenuId = menuId
  menuAnchorX = Number.isFinite(anchorX) ? anchorX : 0
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(MODULE_DIR, 'menu-preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })
  menuView = view
  menuOpenedAt = Date.now()
  view.setBackgroundColor('#00000000')
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  view.webContents.on('will-navigate', event => event.preventDefault())
  view.webContents.once('did-finish-load', () => {
    if (menuView === view && !view.webContents.isDestroyed()) {
      menuOpenedAt = Date.now()
      view.webContents.focus()
    }
  })
  view.webContents.on('blur', () => {
    const delay = Math.max(0, 250 - (Date.now() - menuOpenedAt))
    setTimeout(() => {
      if (menuView === view && !view.webContents.isDestroyed() && !view.webContents.isFocused()) closeMenu(false)
    }, delay)
  })
  mainWindow.contentView.addChildView(view)
  layoutMenuView()
  publishState({ openMenu: menuId })

  try {
    await view.webContents.loadFile(path.join(MODULE_DIR, 'shell', 'menu.html'), {
      query: {
        menu: menuId,
        theme: state.theme,
        hasView: dshView !== undefined && !dshView.webContents.isDestroyed() ? '1' : '0',
        closeBehavior: settings.closeBehavior,
        notificationsEnabled: settings.notificationsEnabled ? '1' : '0',
      },
    })
  } catch (error) {
    console.error('Could not open the application menu:', error)
    if (menuView === view) closeMenu(true)
  }
}

function getNavigationHistory() {
  if (dshView === undefined || dshView.webContents.isDestroyed()) return undefined
  return dshView.webContents.navigationHistory
}

function updateNavigationState() {
  const history = getNavigationHistory()
  publishState({
    canGoBack: Boolean(history?.canGoBack()),
    canGoForward: Boolean(history?.canGoForward()),
  })
}

function navigateDsh(direction) {
  const history = getNavigationHistory()
  if (direction === 'back' && history?.canGoBack()) history.goBack()
  if (direction === 'forward' && history?.canGoForward()) history.goForward()
}

function setDshZoom(nextZoom) {
  if (dshView === undefined || dshView.webContents.isDestroyed()) return
  const zoom = nextZoom === 1
    ? 1
    : Math.max(0.5, Math.min(2, Math.round(nextZoom * 10) / 10))
  dshView.webContents.setZoomFactor(zoom)
}

async function updateSettings(patch) {
  settings = await settingsStore.update(patch)
  publishState({ settings })
}

function runMenuCommand(command) {
  if (!MENU_COMMANDS.has(command)) return
  const view = dshView?.webContents
  closeMenu(false)

  switch (command) {
    case 'file-open-workspace':
      if (settings.workspaceRoot) void shell.openPath(settings.workspaceRoot)
      break
    case 'file-open-logs':
    case 'help-open-logs':
      void shell.openPath(path.join(desktopDataRoot, 'logs'))
      break
    case 'file-reload':
    case 'view-reload':
      if (view !== undefined && !view.isDestroyed()) view.reload()
      break
    case 'view-force-reload':
      if (view !== undefined && !view.isDestroyed()) view.reloadIgnoringCache()
      break
    case 'file-close':
      mainWindow?.close()
      return
    case 'file-quit':
      void gracefulQuit()
      return
    case 'edit-undo':
      view?.undo()
      break
    case 'edit-redo':
      view?.redo()
      break
    case 'edit-cut':
      view?.cut()
      break
    case 'edit-copy':
      view?.copy()
      break
    case 'edit-paste':
      view?.paste()
      break
    case 'edit-select-all':
      view?.selectAll()
      break
    case 'view-zoom-in':
      if (view !== undefined && !view.isDestroyed()) setDshZoom(view.getZoomFactor() + 0.1)
      break
    case 'view-zoom-out':
      if (view !== undefined && !view.isDestroyed()) setDshZoom(view.getZoomFactor() - 0.1)
      break
    case 'view-zoom-reset':
      setDshZoom(1)
      break
    case 'view-fullscreen':
      if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.setFullScreen(!mainWindow.isFullScreen())
      break
    case 'settings-close-background':
      void updateSettings({ closeBehavior: 'background' })
      break
    case 'settings-close-quit':
      void updateSettings({ closeBehavior: 'quit' })
      break
    case 'settings-notifications':
      void updateSettings({ notificationsEnabled: !settings.notificationsEnabled })
      break
    case 'settings-open-logs':
      void shell.openPath(path.join(desktopDataRoot, 'logs'))
      break
    case 'settings-about':
      if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
        void dialog.showMessageBox(mainWindow, {
          type: 'info',
          title: '关于 DSH Desktop',
          message: 'DSH Desktop',
          detail: `桌面端 ${app.getVersion()}\nDeepSeek Harness 启动方式 ${dshRuntime?.launchMode === 'source' ? '本地源码' : dshRuntime?.launchMode === 'npx' ? '官方 npx' : '开发依赖'}\nDeepSeek Harness 版本 ${dshRuntime?.version ?? '由 npx 管理'}\n官方 DeepSeek Harness WebUI 的独立 Windows 桌面外壳。`,
          buttons: ['确定'],
          noLink: true,
        })
      }
      break
  }

  if (view !== undefined && !view.isDestroyed()) view.focus()
}

function handleDshShortcut(event, input) {
  if (input.type !== 'keyDown') return
  const key = input.key.toLowerCase()
  let command
  if (input.alt && key === 'left') {
    event.preventDefault()
    navigateDsh('back')
    return
  }
  if (input.alt && key === 'right') {
    event.preventDefault()
    navigateDsh('forward')
    return
  }
  if (key === 'f11') command = 'view-fullscreen'
  else if (input.control && key === 'w') command = 'file-close'
  else if (input.control && key === 'o') command = 'file-open-workspace'
  else if (input.control && key === 'r') command = input.shift ? 'view-force-reload' : 'view-reload'
  else if (input.control && key === '0') command = 'view-zoom-reset'
  else if (input.control && ['+', '='].includes(key)) command = 'view-zoom-in'
  else if (input.control && key === '-') command = 'view-zoom-out'
  if (command === undefined) return
  event.preventDefault()
  runMenuCommand(command)
}

function removeDshView() {
  closeMenu(false)
  if (dshView === undefined) return
  if (dshViewAttached && mainWindow !== undefined && !mainWindow.isDestroyed()) {
    mainWindow.contentView.removeChildView(dshView)
  }
  dshViewAttached = false
  if (!dshView.webContents.isDestroyed() && dshView.webContents.debugger.isAttached()) {
    try { dshView.webContents.debugger.detach() } catch { /* Already detached. */ }
  }
  if (!dshView.webContents.isDestroyed()) dshView.webContents.close()
  dshView = undefined
  publishState({ canGoBack: false, canGoForward: false })
}

function sendWindowsNotification(payload) {
  if (!shouldSendNotification({
    enabled: settings.notificationsEnabled,
    supported: Notification.isSupported(),
  })) return
  const notification = new Notification({
    title: payload.title,
    body: payload.body,
    icon: path.join(APP_ROOT, 'assets', 'app.png'),
    silent: false,
  })
  notification.on('click', showMainWindow)
  notification.show()
}

async function attachNotificationBridge(view) {
  const adapter = new DshNotificationAdapter(sendWindowsNotification)
  try {
    view.webContents.debugger.attach('1.3')
    view.webContents.debugger.on('message', (_event, method, params) => {
      if (method !== 'Network.webSocketFrameReceived' || params?.response?.opcode !== 1) return
      adapter.acceptPayloadData(params.response.payloadData)
    })
    await view.webContents.debugger.sendCommand('Network.enable')
  } catch (error) {
    console.error('Could not attach the DeepSeek Harness notification bridge:', error)
  }
}

function allowExternalUrl(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

async function captureWebContents(contents, targetPath, label) {
  const fs = await import('node:fs/promises')
  let lastError
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (contents.isDestroyed()) throw new Error(`${label} was destroyed before capture`)
      const image = await contents.capturePage()
      await fs.writeFile(targetPath, image.toPNG())
      return
    } catch (error) {
      lastError = error
      await new Promise(resolve => setTimeout(resolve, 350))
    }
  }
  let attachedByCapture = false
  try {
    if (contents.isDestroyed()) throw new Error(`${label} was destroyed before debugger capture`)
    if (!contents.debugger.isAttached()) {
      contents.debugger.attach('1.3')
      attachedByCapture = true
    }
    const result = await contents.debugger.sendCommand('Page.captureScreenshot', { format: 'png' })
    await fs.writeFile(targetPath, Buffer.from(result.data, 'base64'))
  } catch (error) {
    console.error(`Could not capture ${label}:`, error, 'capturePage error:', lastError)
  } finally {
    if (attachedByCapture && !contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach()
  }
}

async function createDshView(url) {
  removeDshView()
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(MODULE_DIR, 'dsh-theme-preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: 'persist:dsh-web',
    },
  })
  dshView = view
  const notificationBridgeReady = attachNotificationBridge(view)
  view.setBackgroundColor(state.theme === 'dark' ? '#151517' : '#ffffff')
  const expectedOrigin = new URL(url).origin

  view.webContents.setWindowOpenHandler(({ url: target }) => {
    try {
      if (new URL(target).origin === expectedOrigin) view.webContents.loadURL(target)
      else if (allowExternalUrl(target)) void shell.openExternal(target)
    } catch {
      // Invalid or non-web targets stay blocked.
    }
    return { action: 'deny' }
  })
  view.webContents.on('will-navigate', (event, target) => {
    try {
      if (new URL(target).origin === expectedOrigin) return
    } catch {
      // Fall through and block malformed navigation.
    }
    event.preventDefault()
    if (allowExternalUrl(target)) void shell.openExternal(target)
  })
  view.webContents.on('did-navigate', updateNavigationState)
  view.webContents.on('did-navigate-in-page', updateNavigationState)
  view.webContents.on('before-input-event', handleDshShortcut)
  view.webContents.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
    if (!isMainFrame || code === -3 || quitting || dshView !== view) return
    removeDshView()
    publishState({
      phase: 'error',
      code: 'WEBUI_LOAD_FAILED',
      title: 'WebUI 加载失败',
      message: `${description} (${code})`,
      detail: validatedUrl,
    })
  })
  view.webContents.once('did-finish-load', async () => {
    if (dshView !== view || mainWindow === undefined || mainWindow.isDestroyed()) return
    mainWindow.contentView.addChildView(view)
    dshViewAttached = true
    layoutDshView()
    publishState({ phase: 'ready', message: 'DeepSeek Harness 已就绪', pid: service?.childPid })
    updateNavigationState()

    const autoCloseMs = Number(process.env.DSH_DESKTOP_TEST_AUTO_CLOSE_MS)
    if (Number.isFinite(autoCloseMs) && autoCloseMs > 0) {
      setTimeout(() => void gracefulQuit(), autoCloseMs)
    }
    await new Promise(resolve => setTimeout(resolve, 750))
    const capturePath = process.env.DSH_DESKTOP_CAPTURE_PATH
    if (capturePath) {
      await captureWebContents(view.webContents, capturePath, 'the DeepSeek Harness view')
    }
    const windowCapturePath = process.env.DSH_DESKTOP_WINDOW_CAPTURE_PATH
    if (windowCapturePath) {
      await captureWebContents(mainWindow.webContents, windowCapturePath, 'the desktop shell')
    }
    const menuCapturePath = process.env.DSH_DESKTOP_MENU_CAPTURE_PATH
    if (menuCapturePath) {
      await openMenu('settings', 244)
      await new Promise(resolve => setTimeout(resolve, 220))
      if (menuView !== undefined) {
        await menuView.webContents.executeJavaScript(`(() => {
          document.documentElement.dataset.input = 'keyboard'
          document.querySelectorAll('.menu-item:not(:disabled)')[1]?.focus()
        })()`)
        await new Promise(resolve => setTimeout(resolve, 80))
        const hoverSnapshot = await menuView.webContents.executeJavaScript(`JSON.stringify((() => {
          const items = [...document.querySelectorAll('.menu-item:not(:disabled)')]
          const firstBackground = getComputedStyle(items[0]).backgroundColor
          const secondBackground = getComputedStyle(items[1]).backgroundColor
          return {
            input: document.documentElement.dataset.input,
            focusedIndex: items.indexOf(document.activeElement),
            staleFocusCleared: firstBackground === 'rgba(0, 0, 0, 0)',
            hoveredItemHighlighted: secondBackground !== firstBackground,
            roles: items.map(item => item.getAttribute('role')),
            checked: items.map(item => item.getAttribute('aria-checked')),
          }
        })())`)
        console.log(`DSH_DESKTOP_SETTINGS_MENU ${hoverSnapshot}`)
        await captureWebContents(menuView.webContents, menuCapturePath, 'the settings menu')
      }
      closeMenu(true)
    }
    if (process.env.DSH_DESKTOP_E2E === '1') {
      const snapshot = await mainWindow.webContents.executeJavaScript(`JSON.stringify({
        menuLabels: [...document.querySelectorAll('.menu-trigger')].map(element => element.textContent),
        navigationVisible: getComputedStyle(document.querySelector('.app-navigation')).opacity,
      })`)
      console.log(`DSH_DESKTOP_SHELL ${snapshot}`)
    }
    const hideOnCloseMs = Number(process.env.DSH_DESKTOP_TEST_HIDE_ON_CLOSE_MS)
    if (Number.isFinite(hideOnCloseMs) && hideOnCloseMs > 0) {
      setTimeout(() => {
        if (mainWindow === undefined || mainWindow.isDestroyed()) return
        mainWindow.close()
        setTimeout(() => {
          if (mainWindow === undefined || mainWindow.isDestroyed()) return
          console.log(`DSH_DESKTOP_TRAY ${JSON.stringify({
            visible: mainWindow.isVisible(),
            phase: state.phase,
            serviceRunning: service?.childPid !== undefined,
          })}`)
        }, 180)
      }, hideOnCloseMs)
    }
  })
  await Promise.all([
    notificationBridgeReady,
    view.webContents.loadURL(url),
  ])
}

function mapServiceState(snapshot) {
  publishState({
    phase: snapshot.phase,
    message: snapshot.message,
    code: snapshot.code,
    owner: snapshot.owner,
    pid: snapshot.pid,
    logs: snapshot.logs,
  })
}

function createService() {
  const instance = new DshService({
    rootDir: settings.workspaceRoot,
    runtime: dshRuntime,
    logDir: path.join(desktopDataRoot, 'logs'),
    host: config.host,
    port: config.port,
    startupTimeoutMs: config.startupTimeoutMs,
    shutdownTimeoutMs: config.shutdownTimeoutMs,
    httpProbeIntervalMs: config.httpProbeIntervalMs,
  })
  instance.on('state', mapServiceState)
  instance.on('unexpected-exit', () => {
    removeDshView()
    publishState({ phase: 'error', code: 'DSH_EXITED', title: 'DeepSeek Harness 后台服务意外退出' })
  })
  return instance
}

function sourceFailureMessage(detected) {
  if (detected.failure === 'DSH_VERSION_TOO_OLD') return `检测到 DeepSeek Harness ${detected.version}，最低需要 ${MINIMUM_DSH_VERSION}。`
  if (detected.failure === 'PNPM_NOT_FOUND') return '没有找到 pnpm。源码运行方式需要按官方说明安装并使用 pnpm。'
  if (detected.failure === 'PNPM_CLI_NOT_FOUND') return '找到了 pnpm 命令，但没有找到它对应的可执行脚本。请重新安装或修复 pnpm。'
  if (detected.failure === 'DSH_SOURCE_DEPENDENCIES_MISSING') return '源码目录尚未执行 pnpm install，缺少 node_modules。'
  if (detected.failure === 'DSH_SOURCE_NOT_BUILT') return '源码目录尚未完成 pnpm run build，缺少 CLI 构建产物。'
  return '所选文件夹不是完整、可运行的官方 DeepSeek Harness 源码仓库。'
}

async function chooseDshSource() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择 DeepSeek Harness 源码目录',
    message: '请选择已完成 pnpm install 和 pnpm run build 的官方 deepseek-harness 仓库根目录。',
    properties: ['openDirectory'],
    buttonLabel: '选择此文件夹',
  })
  if (result.canceled || !result.filePaths[0]) return false
  const detected = await validateDshSourcePath(result.filePaths[0])
  if (detected.status !== 'ready') {
    await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '此位置不是可用的 DeepSeek Harness 源码目录',
      message: sourceFailureMessage(detected),
      detail: '请确认选择了仓库根目录，并已按官方顺序完成 pnpm install 与 pnpm run build。',
      buttons: ['确定'],
    })
    return false
  }
  await persistDshSelection('source', detected.sourceRoot)
  await updateSettings({ dshLaunchMode: 'source', dshSourcePath: detected.sourceRoot })
  dshRuntime = detected
  publishState({ dshRuntime: detected })
  return true
}

async function startDsh() {
  if (quitting) return
  removeDshView()
  publishState({ phase: 'checking', message: '正在检查 DeepSeek Harness 启动环境' })
  dshRuntime = await locateDsh({
    launchMode: settings.dshLaunchMode,
    sourcePath: settings.dshSourcePath,
    developmentRoot: app.isPackaged || process.env.DSH_DESKTOP_E2E_USE_NPX === '1' ? undefined : APP_ROOT,
  })
  publishState({ dshRuntime })
  if (dshRuntime.status !== 'ready') {
    const outdated = dshRuntime.failure === 'DSH_VERSION_TOO_OLD'
    publishState({
      phase: 'error',
      code: dshRuntime.failure,
      title: outdated ? '官方 DeepSeek Harness 版本过旧' : 'DeepSeek Harness 启动环境不可用',
      message: outdated
        ? `检测到 ${dshRuntime.version}，桌面端最低需要 ${MINIMUM_DSH_VERSION}。请先更新官方 DeepSeek Harness。`
        : dshRuntime.launchMode === 'source'
          ? sourceFailureMessage(dshRuntime)
          : dshRuntime.failure === 'NPX_CLI_NOT_FOUND'
            ? '找到了 npx 命令，但没有找到 npm 自带的 npx-cli.js。请重新安装或修复 Node.js。'
            : '请先安装 Node.js，确认 npx 可用，并按官网命令运行一次 npx @deepseek-ai/dsh web；也可以选择已构建的源码目录。',
      logs: [],
    })
    return
  }
  if (dshRuntime.launchMode === 'source' && settings.dshSourcePath !== dshRuntime.sourceRoot) {
    await updateSettings({ dshLaunchMode: 'source', dshSourcePath: dshRuntime.sourceRoot })
  } else if (dshRuntime.launchMode === 'npx' && (settings.dshLaunchMode !== 'npx' || settings.dshSourcePath !== null)) {
    await updateSettings({ dshLaunchMode: 'npx', dshSourcePath: null })
  }
  service = createService()
  try {
    const result = await service.start()
    if (quitting) return
    publishState({ phase: 'connecting', message: 'Web 服务已就绪，正在连接界面', pid: result.pid })
    await createDshView(result.url)
  } catch (error) {
    if (quitting) return
    const isPortConflict = error instanceof PortInUseError
    publishState({
      phase: 'error',
      code: error.code ?? 'DSH_START_FAILED',
      owner: error.owner,
      title: isPortConflict ? `${config.port} 端口已被占用` : 'DeepSeek Harness 未能启动',
      message: isPortConflict ? error.message : (error.cause?.message ?? error.message),
      logs: service.snapshot().logs,
    })
  }
}

async function retryDsh() {
  if (quitting || ['checking', 'starting', 'waiting', 'connecting', 'stopping'].includes(state.phase)) return
  await service?.stop()
  service = undefined
  await startDsh()
}

async function gracefulQuit() {
  if (quitting) return
  quitting = true
  removeDshView()
  publishState({ phase: 'stopping', message: `正在关闭连接并释放后台进程与 ${config.port} 端口。` })
  try {
    await service?.stop()
  } finally {
    allowAppQuit = true
    tray?.destroy()
    tray = undefined
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.destroy()
    app.quit()
  }
}

function registerIpc() {
  ipcMain.handle('desktop:get-state', event => isShellSender(event) ? state : undefined)
  ipcMain.on('desktop:window-minimize', event => { if (isShellSender(event)) mainWindow.minimize() })
  ipcMain.on('desktop:window-toggle-maximize', event => {
    if (!isShellSender(event)) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on('desktop:window-close', event => { if (isShellSender(event)) mainWindow.close() })
  ipcMain.on('desktop:navigate-back', event => { if (isShellSender(event)) navigateDsh('back') })
  ipcMain.on('desktop:navigate-forward', event => { if (isShellSender(event)) navigateDsh('forward') })
  ipcMain.on('desktop:menu-open', (event, payload) => {
    if (!isShellSender(event) || payload === null || typeof payload !== 'object') return
    void openMenu(payload.menu, Number(payload.anchorX))
  })
  ipcMain.on('desktop:menu-dismiss', event => {
    if (isShellSender(event) || (menuView !== undefined && event.sender === menuView.webContents)) closeMenu(true)
  })
  ipcMain.on('desktop:menu-command', (event, command) => {
    if (menuView === undefined || event.sender !== menuView.webContents) return
    runMenuCommand(command)
  })
  ipcMain.on('desktop:retry', event => { if (isShellSender(event)) void retryDsh() })
  ipcMain.on('desktop:select-dsh', event => {
    if (!isShellSender(event)) return
    void chooseDshSource().then(selected => { if (selected) void retryDsh() })
  })
  ipcMain.on('desktop:open-dsh-install', event => {
    if (isShellSender(event)) void shell.openExternal(INSTALL_URL)
  })
  ipcMain.on('desktop:quit', event => { if (isShellSender(event)) void gracefulQuit() })
  ipcMain.on('desktop:dsh-theme', (event, theme) => {
    if (dshView === undefined || event.sender !== dshView.webContents || !['light', 'dark'].includes(theme)) return
    closeMenu(false)
    publishState({ theme })
  })
}

async function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    frame: false,
    thickFrame: true,
    roundedCorners: true,
    resizable: true,
    movable: true,
    minimizable: true,
    maximizable: true,
    closable: true,
    backgroundColor: state.theme === 'dark' ? '#212121' : '#f7f7f8',
    icon: path.join(APP_ROOT, 'assets', 'app.ico'),
    webPreferences: {
      preload: path.join(MODULE_DIR, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })
  mainWindow.setMenuBarVisibility(false)
  mainWindow.on('resize', () => {
    layoutDshView()
    layoutMenuView()
  })
  mainWindow.on('maximize', () => publishState({ maximized: true }))
  mainWindow.on('unmaximize', () => publishState({ maximized: false }))
  mainWindow.on('enter-full-screen', () => publishState({ fullScreen: true }))
  mainWindow.on('leave-full-screen', () => publishState({ fullScreen: false }))
  mainWindow.on('blur', () => closeMenu(false))
  mainWindow.on('close', event => {
    if (allowAppQuit) return
    event.preventDefault()
    if (settings.closeBehavior === 'quit') void gracefulQuit()
    else hideMainWindow()
  })
  mainWindow.webContents.once('did-finish-load', () => {
    shellLoaded = true
    publishState({ maximized: mainWindow.isMaximized() })
    void startDsh()
  })
  mainWindow.once('ready-to-show', () => showMainWindow())
  createTray()
  await mainWindow.loadFile(path.join(MODULE_DIR, 'shell', 'index.html'))
}

const hasSingleInstanceLock = process.env.DSH_DESKTOP_E2E === '1' || app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  allowAppQuit = true
  app.quit()
} else {
  app.on('second-instance', showMainWindow)
  app.on('before-quit', event => {
    if (allowAppQuit || quitting) return
    event.preventDefault()
    void gracefulQuit()
  })
  app.on('activate', showMainWindow)
  app.whenReady().then(async () => {
    settings = await settingsStore.load()
    settings = await settingsStore.update({ workspaceRoot: defaultWorkspaceRoot })
    state.settings = settings
    registerIpc()
    await createMainWindow()
  }).catch(error => {
    console.error(error)
    allowAppQuit = true
    app.exit(1)
  })
}
