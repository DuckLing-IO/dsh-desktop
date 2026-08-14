# DSH Desktop

[中文](README.md) | [English](README_EN.md)

DSH Desktop is a Windows desktop shell for DeepSeek Harness. It starts and loads the official DeepSeek Harness WebUI in a dedicated desktop window, while adding system tray controls, runtime checks, desktop settings, and native Windows notifications. It does not copy, bundle, modify, or replace DeepSeek Harness.

> Current status: Windows x64 desktop build. The release package is not yet Authenticode-signed, so Windows SmartScreen may show an “Unknown publisher” warning on first launch.

![DSH Desktop loading and main window demo](assets/demo_01.gif)

## Features

- Starts an external DeepSeek Harness runtime and displays its WebUI in a native Electron window.
- Supports the recommended `npx` workflow and a previously cloned, installed, and built source checkout.
- Checks Node.js, npx/pnpm, the DeepSeek Harness version, source layout, and port availability before launch.
- Can remain in the system tray after the main window closes, or stop the owned DeepSeek Harness service on exit.
- Converts structured DeepSeek Harness task events into Windows notifications without replay or streaming duplicates.
- Restores and focuses the main window when a notification is clicked.
- Runs the WebUI in an isolated `WebContentsView` with `nodeIntegration: false`, `contextIsolation: true`, and `sandbox: true`.

## Notification demo

When notifications are enabled, DSH Desktop shows Windows notifications when a task completes or needs attention, whether the window is in the foreground or background.

![DSH Desktop notification demo](assets/demo_02.gif)

## Prerequisites

### End users

- Windows 10 or Windows 11 on x64 hardware.
- Node.js installed, with `node`, `npm`, and `npx` available in PowerShell.
- DeepSeek Harness `0.1.0-rc.6` or newer successfully run at least once:

```powershell
npx @deepseek-ai/dsh web
```

The first `npx` run requires an internet connection. DSH Desktop subsequently detects and starts the external package from the npm/npx cache.

For source mode, you also need Git, pnpm, and an installed and built checkout of the official repository:

```powershell
git clone https://github.com/deepseek-ai/deepseek-harness.git
cd deepseek-harness
pnpm install
pnpm run build
pnpm dsh web
```

### Contributors

- Windows 10/11 x64.
- Node.js and npm. This project has been verified with Node.js `24.13.0` and npm `11.6.2`.
- PowerShell and the Windows build capabilities required by electron-builder when creating an installer.

## Installation

1. Download `DSH-Desktop-Setup-<version>-x64.exe` from [GitHub Releases](../../releases/latest).
2. Run the installer.
3. Choose how DSH Desktop should start DeepSeek Harness:
   - **Official npx (recommended):** validates Node.js, npx, and the cached official package.
   - **Local source:** select the root of an official source checkout whose dependencies and build are complete.
4. Choose the installation directory and whether to create a desktop shortcut.
5. Start **DSH Desktop** from the Start menu or desktop shortcut.

The installer is per-user. A Start menu shortcut is always created so Windows can associate notifications with a stable application identity.

## Usage

### First launch

DSH Desktop validates the selected runtime, confirms that local port `3080` is available, starts DeepSeek Harness, and waits for the WebUI to become ready. No additional workspace selection is required in the desktop shell.

### Window and background behavior

- Select the close behavior from the Settings menu.
- “Continue running in background” hides the window but keeps tasks and notifications active; reopen it from the tray.
- “Quit application” stops the DeepSeek Harness process started by DSH Desktop.
- “Quit” in the tray menu always performs a full shutdown.

### Data locations

- Desktop settings and logs: `%APPDATA%\DSH Desktop`
- Installed-build workspace: `%APPDATA%\DSH Desktop\workspace`
- Development workspace: `workspace` in the repository root
- DeepSeek Harness data: managed independently by DeepSeek Harness (for example, `~/.dsh`)

Upgrading or reinstalling DSH Desktop does not intentionally remove settings or workspaces. The uninstaller can optionally remove desktop settings and logs; external Node.js, DeepSeek Harness, `~/.dsh`, and workspaces are always preserved.

## Troubleshooting

### DeepSeek Harness cannot be found

Run `npx @deepseek-ai/dsh web` successfully in PowerShell, then restart DSH Desktop. Alternatively, select a built official source checkout in the installer or startup error screen.

### DeepSeek Harness is too old

Update the official runtime to `0.1.0-rc.6` or newer. DSH Desktop and DeepSeek Harness update independently.

### Port 3080 is already in use

Close the program using that port and retry. DSH Desktop will not terminate or take over an external process it cannot identify as its own.

### Windows notifications do not appear

Enable notifications in DSH Desktop and allow DSH Desktop under Windows Settings → System → Notifications. Launching the installed build from the Start menu at least once is recommended so Windows registers its application identity.

## Run from source

```powershell
git clone <repository-url>
cd dsh-desktop
npm ci
npm start
```

The DeepSeek Harness npm packages in this repository are development and test dependencies only. Release builds do not contain DeepSeek Harness or its `node_modules`; users always supply the official runtime separately.

## Test and build

```powershell
npm test
npm run test:e2e
npm run test:e2e:npx
npm run test:e2e:port
npm run test:e2e:close
npm run package:win
npm run make:win
npm run verify:package
```

- `npm run package:win` creates an unpacked Windows x64 application.
- `npm run make:win` creates the NSIS installer.
- `npm run verify:package` validates required ASAR files and rejects bundled DeepSeek Harness, legacy runners, or development data.
- Default installer output: `release\DSH-Desktop-Setup-1.0.0-x64.exe`.

Tests do not write API keys or send model requests.

## Project layout

```text
assets/                       App icons and README demos
build/                        NSIS and runtime validation scripts
scripts/                      Icon and packaged-runtime validation scripts
src/                          Electron main process, preloads, shell, and services
desktop.config.json           Local host, port, and timeout settings
electron-builder.config.cjs   Windows packaging configuration
```

## Security and scope

- DSH Desktop only binds to and loads the local WebUI on `127.0.0.1`.
- It manages only the DeepSeek Harness child process it started and does not take over unknown port owners.
- API keys, model requests, sessions, and tool behavior are managed by DeepSeek Harness.
- Public releases should be Authenticode-signed and accompanied by verified file hashes.

## License

This project is licensed under the [MIT License](LICENSE). DeepSeek Harness and its dependencies remain subject to their own licenses and terms.
