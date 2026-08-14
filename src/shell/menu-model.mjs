export const MENU_ORDER = ['file', 'edit', 'view', 'settings']

export const MENU_DEFINITIONS = {
  file: {
    height: 234,
    items: [
      { command: 'file-open-workspace', label: '打开工作区', shortcut: 'Ctrl+O' },
      { command: 'file-open-logs', label: '打开日志目录' },
      { type: 'separator' },
      { command: 'file-reload', label: '重新加载界面', shortcut: 'Ctrl+R', requiresView: true },
      { type: 'separator' },
      { command: 'file-close', label: '关闭窗口', shortcut: 'Ctrl+W' },
      { command: 'file-quit', label: '退出', shortcut: 'Alt+F4' },
    ],
  },
  edit: {
    height: 274,
    items: [
      { command: 'edit-undo', label: '撤销', shortcut: 'Ctrl+Z', requiresView: true },
      { command: 'edit-redo', label: '重做', shortcut: 'Ctrl+Y', requiresView: true },
      { type: 'separator' },
      { command: 'edit-cut', label: '剪切', shortcut: 'Ctrl+X', requiresView: true },
      { command: 'edit-copy', label: '复制', shortcut: 'Ctrl+C', requiresView: true },
      { command: 'edit-paste', label: '粘贴', shortcut: 'Ctrl+V', requiresView: true },
      { type: 'separator' },
      { command: 'edit-select-all', label: '全选', shortcut: 'Ctrl+A', requiresView: true },
    ],
  },
  view: {
    height: 274,
    items: [
      { command: 'view-reload', label: '重新加载', shortcut: 'Ctrl+R', requiresView: true },
      { command: 'view-force-reload', label: '强制重新加载', shortcut: 'Ctrl+Shift+R', requiresView: true },
      { type: 'separator' },
      { command: 'view-zoom-in', label: '放大', shortcut: 'Ctrl++', requiresView: true },
      { command: 'view-zoom-out', label: '缩小', shortcut: 'Ctrl+-', requiresView: true },
      { command: 'view-zoom-reset', label: '实际大小', shortcut: 'Ctrl+0', requiresView: true },
      { type: 'separator' },
      { command: 'view-fullscreen', label: '切换全屏', shortcut: 'F11' },
    ],
  },
  settings: {
    width: 420,
    height: 242,
    items: [
      { type: 'label', label: '关闭主窗口时' },
      { type: 'radio', command: 'settings-close-background', label: '继续在后台运行（保留任务与通知）', checkedValue: 'background' },
      { type: 'radio', command: 'settings-close-quit', label: '完全退出应用（停止 DeepSeek Harness 服务）', checkedValue: 'quit' },
      { type: 'separator' },
      { type: 'checkbox', command: 'settings-notifications', label: '任务完成后发送 Windows 通知', checkedSetting: 'notificationsEnabled' },
      { type: 'separator' },
      { command: 'settings-open-logs', label: '打开日志目录' },
      { command: 'settings-about', label: '关于 DSH Desktop' },
    ],
  },
}

export const MENU_IDS = new Set(MENU_ORDER)
export const MENU_COMMANDS = new Set(
  Object.values(MENU_DEFINITIONS)
    .flatMap(menu => menu.items)
    .filter(item => item.command)
    .map(item => item.command),
)
