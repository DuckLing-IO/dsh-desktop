const path = require('node:path')

module.exports = {
  appId: 'com.deepseek.harness.desktop',
  productName: 'DSH Desktop',
  copyright: 'Copyright © DSH Desktop Contributors',
  asar: true,
  directories: {
    output: 'release',
    buildResources: 'build',
  },
  files: [
    'src/**/*',
    'assets/app.ico',
    'assets/app.png',
    'package.json',
    'desktop.config.json',
  ],
  npmRebuild: false,
  win: {
    icon: path.join(__dirname, 'assets', 'app.ico'),
    executableName: 'DSH Desktop',
    target: [{ target: 'nsis', arch: ['x64'] }],
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowElevation: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: false,
    createStartMenuShortcut: true,
    shortcutName: 'DSH Desktop',
    installerIcon: path.join(__dirname, 'assets', 'app.ico'),
    uninstallerIcon: path.join(__dirname, 'assets', 'uninstall.ico'),
    include: path.join(__dirname, 'build', 'installer.nsh'),
    runAfterFinish: true,
    deleteAppDataOnUninstall: false,
    artifactName: 'DSH-Desktop-Setup-${version}-${arch}.${ext}',
    installerLanguages: ['zh_CN'],
    language: '2052',
  },
}
