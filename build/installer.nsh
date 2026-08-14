!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!ifndef BUILD_UNINSTALLER
  Var DshMode
  Var DshNpxRadio
  Var DshSourceRadio
  Var DshSourcePath
  Var DshSourceControl
  Var DshBrowseButton
  Var DshStatusControl
  Var ShortcutCheckbox
  Var DesktopShortcutSelected
  Var ExistingVersion
  Var ExistingInstallLocation
  Var MaintenanceInstallRadio
  Var MaintenanceUninstallRadio
!else
  Var UninstallDataCheckbox
  Var UninstallDeleteData
!endif

!ifndef BUILD_UNINSTALLER
!macro customInit
  InitPluginsDir
  File /oname=$PLUGINSDIR\check-dsh.ps1 "${BUILD_RESOURCES_DIR}\check-dsh.ps1"
  ReadRegStr $ExistingVersion HKCU "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
  ReadRegStr $ExistingInstallLocation HKCU "${UNINSTALL_REGISTRY_KEY}" "InstallLocation"

  ${If} $ExistingVersion != ""
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\check-dsh.ps1" -InstalledVersion "$ExistingVersion" -InstallerVersion "${VERSION}"'
    Pop $0
    Pop $1
    ${If} $0 == 5
      MessageBox MB_ICONSTOP|MB_OK "已安装版本 $ExistingVersion 比当前安装包 ${VERSION} 更新。为避免设置损坏，不能降级安装。"
      Quit
    ${EndIf}
  ${EndIf}

  IfFileExists "$LOCALAPPDATA\deepseek_harness_desktop\Update.exe" 0 legacy_done
      MessageBox MB_ICONQUESTION|MB_YESNO "检测到旧版 DSH Desktop（Squirrel 安装）。必须先卸载旧版才能迁移到新的安装向导。现在卸载旧版吗？" IDYES legacy_remove IDNO legacy_cancel
  legacy_remove:
    ExecWait '"$LOCALAPPDATA\deepseek_harness_desktop\Update.exe" --uninstall -s'
    Goto legacy_done
  legacy_cancel:
    Quit
  legacy_done:
!macroend

!macro customWelcomePage
  !insertmacro MUI_PAGE_WELCOME
  Page custom MaintenancePageCreate MaintenancePageLeave
  Page custom DshPageCreate DshPageLeave
  Page custom ShortcutPageCreate ShortcutPageLeave
!macroend

!macro customInstallMode
  StrCpy $isForceCurrentInstall 1
!macroend

Function MaintenancePageCreate
  ${If} $ExistingVersion == ""
    Abort
  ${EndIf}
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 30u "已检测到 DSH Desktop $ExistingVersion。请选择本次维护操作。"
  Pop $0
  ${If} $ExistingVersion == "${VERSION}"
    ${NSD_CreateRadioButton} 0 42u 100% 18u "修复当前版本（保留设置）"
  ${Else}
    ${NSD_CreateRadioButton} 0 42u 100% 18u "升级到 ${VERSION}（保留设置）"
  ${EndIf}
  Pop $MaintenanceInstallRadio
  ${NSD_Check} $MaintenanceInstallRadio
  ${NSD_CreateRadioButton} 0 70u 100% 18u "卸载现有版本"
  Pop $MaintenanceUninstallRadio
  nsDialogs::Show
FunctionEnd

Function MaintenancePageLeave
  ${NSD_GetState} $MaintenanceUninstallRadio $0
  ${If} $0 == ${BST_CHECKED}
    IfFileExists "$ExistingInstallLocation\Uninstall DSH Desktop.exe" 0 no_uninstaller
    ExecWait '"$ExistingInstallLocation\Uninstall DSH Desktop.exe"'
    Quit
  no_uninstaller:
    MessageBox MB_ICONEXCLAMATION|MB_OK "找不到现有版本的卸载程序。请从 Windows“已安装的应用”中卸载后重试。"
    Abort
  ${EndIf}
FunctionEnd

Function DshPageCreate
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 24u "请选择桌面端启动官方 DeepSeek Harness 的方式。两种方式都与桌面端独立更新。"
  Pop $0
  ${NSD_CreateRadioButton} 0 28u 100% 16u "使用官网推荐的 npx 方式（推荐）"
  Pop $DshNpxRadio
  ${NSD_CreateLabel} 4u 46u 96% 22u "检测 Node.js、npx 和官方 npm 缓存；请先按官网命令成功运行一次 DeepSeek Harness。"
  Pop $0
  ${NSD_CreateRadioButton} 0 72u 100% 16u "使用已克隆并构建的本地源码"
  Pop $DshSourceRadio
  ${NSD_CreateLabel} 4u 92u 96% 14u "源码仓库目录（支持输入、粘贴或浏览选择）"
  Pop $0
  ReadRegStr $DshMode HKCU "Software\DSHDesktop" "DshLaunchMode"
  ReadRegStr $DshSourcePath HKCU "Software\DSHDesktop" "DshSourcePath"
  ${NSD_CreateText} 4u 108u 72% 14u "$DshSourcePath"
  Pop $DshSourceControl
  ${NSD_CreateBrowseButton} 78% 107u 22% 16u "浏览..."
  Pop $DshBrowseButton
  ${NSD_OnClick} $DshBrowseButton DshBrowseSource
  ${NSD_OnClick} $DshNpxRadio DshModeChanged
  ${NSD_OnClick} $DshSourceRadio DshModeChanged
  ${NSD_CreateLabel} 4u 132u 96% 30u "源码方式将检查 pnpm、仓库结构、依赖与构建产物。点击“下一步”执行检测。"
  Pop $DshStatusControl
  ${If} $DshMode == "source"
    ${NSD_Check} $DshSourceRadio
  ${Else}
    StrCpy $DshMode "npx"
    ${NSD_Check} $DshNpxRadio
  ${EndIf}
  Call DshModeChanged
  nsDialogs::Show
FunctionEnd

Function DshModeChanged
  ${NSD_GetState} $DshSourceRadio $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $DshMode "source"
    EnableWindow $DshSourceControl 1
    EnableWindow $DshBrowseButton 1
  ${Else}
    StrCpy $DshMode "npx"
    EnableWindow $DshSourceControl 0
    EnableWindow $DshBrowseButton 0
  ${EndIf}
FunctionEnd

Function DshBrowseSource
  ${NSD_GetText} $DshSourceControl $DshSourcePath
  nsDialogs::SelectFolderDialog "选择 DeepSeek Harness 源码仓库目录" "$DshSourcePath"
  Pop $0
  ${If} $0 != error
    StrCpy $DshSourcePath $0
    ${NSD_SetText} $DshSourceControl "$DshSourcePath"
  ${EndIf}
FunctionEnd

Function DshPageLeave
  ${NSD_GetState} $DshSourceRadio $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $DshMode "source"
    ${NSD_GetText} $DshSourceControl $DshSourcePath
    ${If} $DshSourcePath == ""
      MessageBox MB_ICONEXCLAMATION|MB_OK "请选择或输入 DeepSeek Harness 源码仓库目录。"
      Abort
    ${EndIf}
  ${Else}
    StrCpy $DshMode "npx"
    StrCpy $DshSourcePath ""
  ${EndIf}
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\check-dsh.ps1" -Mode "$DshMode" -SourcePath "$DshSourcePath"'
  Pop $0
  Pop $1
  ${If} $0 == 0
    Return
  ${ElseIf} $0 == 3
    MessageBox MB_ICONEXCLAMATION|MB_OK "通过 npx 检测到的官方 DeepSeek Harness 版本过旧。请先更新到 0.1.0-rc.6 或更高版本，再继续安装。"
  ${Else}
    ${If} $DshMode == "source"
      MessageBox MB_ICONEXCLAMATION|MB_OK "所选源码目录不可用。请确认它是官方 deepseek-harness 仓库根目录，且已完成 pnpm install 和 pnpm run build，并确认 pnpm 可用。$\r$\n$\r$\n检测结果：$1"
    ${Else}
      MessageBox MB_ICONEXCLAMATION|MB_OK "npx 检测未通过。请确认已安装 Node.js，并先按官网方式运行 npx @deepseek-ai/dsh web。$\r$\n$\r$\n检测结果：$1"
    ${EndIf}
  ${EndIf}
  Abort
FunctionEnd

Function ShortcutPageCreate
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 28u "选择安装完成后创建的快捷方式。开始菜单快捷方式将始终创建，以支持 Windows 通知。"
  Pop $0
  ${NSD_CreateCheckbox} 0 42u 100% 18u "创建桌面快捷方式"
  Pop $ShortcutCheckbox
  ReadRegDWORD $DesktopShortcutSelected HKCU "Software\DSHDesktop" "DesktopShortcut"
  ${If} $ExistingVersion == ""
  ${OrIf} $DesktopShortcutSelected == ""
    StrCpy $DesktopShortcutSelected 1
  ${EndIf}
  ${If} $DesktopShortcutSelected == 1
    ${NSD_Check} $ShortcutCheckbox
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function ShortcutPageLeave
  ${NSD_GetState} $ShortcutCheckbox $DesktopShortcutSelected
FunctionEnd

!macro customInstall
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\check-dsh.ps1" -Mode "$DshMode" -SourcePath "$DshSourcePath" -Persist'
  Pop $0
  Pop $1
  WriteRegDWORD HKCU "Software\DSHDesktop" "DesktopShortcut" $DesktopShortcutSelected
  ${If} $DesktopShortcutSelected == ${BST_CHECKED}
    CreateShortCut "$DESKTOP\DSH Desktop.lnk" "$INSTDIR\DSH Desktop.exe" "" "$INSTDIR\DSH Desktop.exe" 0 "" "" "DSH Desktop"
    WinShell::SetLnkAUMI "$DESKTOP\DSH Desktop.lnk" "${APP_ID}"
  ${Else}
    Delete "$DESKTOP\DSH Desktop.lnk"
  ${EndIf}
!macroend

!else
!macro customUnWelcomePage
  !insertmacro MUI_UNPAGE_WELCOME
  UninstPage custom un.DataPageCreate un.DataPageLeave
!macroend

Function un.DataPageCreate
  StrCpy $UninstallDeleteData 0
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 34u "卸载只移除桌面端。外部 DeepSeek Harness、Node.js、~/.dsh 和工作区文件始终保留。"
  Pop $0
  ${NSD_CreateCheckbox} 0 48u 100% 18u "同时删除桌面端设置和日志"
  Pop $UninstallDataCheckbox
  nsDialogs::Show
FunctionEnd

Function un.DataPageLeave
  ${NSD_GetState} $UninstallDataCheckbox $UninstallDeleteData
FunctionEnd

!macro customUnInstall
  WinShell::UninstShortcut "$DESKTOP\DSH Desktop.lnk"
  Delete "$DESKTOP\DSH Desktop.lnk"
  ${If} $UninstallDeleteData == ${BST_CHECKED}
    RMDir /r "$APPDATA\DSH Desktop"
    DeleteRegKey HKCU "Software\DSHDesktop"
  ${EndIf}
!macroend
!endif
