<p align="center">
  <img src="app/public/termihub.svg" width="128" height="128" alt="termiHub">
</p>

<h1 align="center">termiHub</h1>

<p align="center">
  <strong>One workspace for every connection: local shells, SSH, serial, Telnet, Docker and WSL,<br>
  with files, tunnels and automation built in.</strong>
</p>

<p align="center">
  <a href="https://github.com/armaxri/termiHub/releases/latest"><strong>Download</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/features.md">Features</a> ·
  <a href="docs/user-guide.md">User guide</a>
</p>

<p align="center">
  <a href="https://github.com/armaxri/termiHub/actions/workflows/code-quality.yml"><img src="https://github.com/armaxri/termiHub/actions/workflows/code-quality.yml/badge.svg" alt="Code Quality"></a>
  <a href="https://github.com/armaxri/termiHub/actions/workflows/build.yml"><img src="https://github.com/armaxri/termiHub/actions/workflows/build.yml/badge.svg" alt="Build"></a>
  <a href="https://github.com/armaxri/termiHub/actions/workflows/release.yml"><img src="https://github.com/armaxri/termiHub/actions/workflows/release.yml/badge.svg" alt="Release"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/readme/main-window-light.png">
    <img src="docs/images/readme/main-window-dark.png" alt="The termiHub main window: the Connections sidebar with folders of SSH, serial and Docker connections and a remote agent, and two SSH terminals side by side, one running a deploy script and one following an application log.">
  </picture>
</p>

termiHub is a desktop app for Windows, macOS and Linux. It takes the place of the terminal emulator, SSH client, SFTP tool, serial monitor and network utilities you switch between today. Save each connection once, open it as a tab or a split, and work with the files and ports behind it in the same window.

> **Public Beta.** v0.1.0 is the first release. The binaries are not signed by Apple or by a Windows certificate authority, so macOS and Windows warn once on first launch. The [installation guide](docs/installation.md) shows how to proceed.

## What you can do

### Keep every connection in one place

Local shells, SSH, serial ports, Telnet, Docker containers, WSL distributions and FTP are saved in one tree, in folders, and open with a double-click. Arrange them as tabs and splits, tear a tab out into its own window, and save the whole layout as a workspace. SSH covers key, password, agent and keyboard-interactive (OTP / 2FA) sign-in, jump hosts, and agent and X11 forwarding.

### Open anything from the keyboard

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/readme/command-palette-demo-light.gif">
    <img src="docs/images/readme/command-palette-demo-dark.gif" alt="The command palette opens over the workspace, the word router is typed, the list narrows to the Router console serial connection, and Enter opens it in a new tab.">
  </picture>
</p>

The command palette finds connections, workspaces, settings and every command. Type a few letters and press Enter.

### Move files where the shell is

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/readme/file-transfer-light.png">
    <img src="docs/images/readme/file-transfer-dark.png" alt="The dual-pane transfer view: a local project folder on the left, the server's folder over SFTP on the right, and the Transfers panel below, naming the server, with an upload at 63 % and a finished download.">
  </picture>
</p>

The file browser follows your SSH session over SFTP. Browse, upload, download and edit remote files in the built-in editor, or copy between this computer and the server in the dual-pane transfer view.

### Run tunnels and file servers

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/readme/services-light.png">
    <img src="docs/images/readme/services-dark.png" alt="The Services sidebar: SSH tunnels (a running database forward, a running remote forward and a stopped SOCKS proxy) and file servers (a running HTTP server and a stopped TFTP server), each with its state and the address to use.">
  </picture>
</p>

The Services view lists local, remote and dynamic (SOCKS) SSH tunnels beside local HTTP, FTP and TFTP servers. Each one shows its state and the address to use.

### And more

- **Sessions that outlive the connection:** a remote agent, installed on a server from termiHub, keeps shells running there while your computer is offline. Experimental; turn on **Settings → General → Allow experimental features**.
- **Automations:** record what you type or build steps by hand, then run them with one click, on many terminals, on a trigger or on a schedule.
- **Network tools:** ping, traceroute, ping sweep, port check, DNS lookup, HTTP monitor and Wake-on-LAN.
- **Host monitoring:** CPU, memory, disk and network figures of an SSH host in the status bar.
- **Broadcast input:** type once into a group of terminals.
- **Saved passwords:** kept in the OS keychain or behind a master password, with Touch ID or Windows Hello unlock.
- **Your setup:** themes and a theme editor, configurable shortcuts, and imports from `~/.ssh/config`, MobaXterm and PuTTY.
- **Plugins:** add connection types, tools and themes. Native plugins are off by default.
- **Remote desktop (RDP and VNC):** experimental; turn on **Settings → General → Allow experimental features**.

The full list is in [Features](docs/features.md).

## Install

Download the file for your platform from the [latest release](https://github.com/armaxri/termiHub/releases/latest).

| Platform                   | File                                                   | First launch                                                                      |
| -------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| macOS                      | `…-macos-arm64.dmg` (Apple Silicon), `…-macos-x64.dmg` | Approve once under **System Settings → Privacy & Security → Open Anyway**         |
| Windows 10 and 11          | `…-windows-x64.msi`                                    | **Keep** the download, then **More info → Run anyway**                            |
| Linux x64                  | `…-linux-x64.AppImage`, `.deb` or `.rpm`               | Install a package with `sudo apt install ./<file>` or `sudo dnf install ./<file>` |
| Linux ARM64 (Raspberry Pi) | `…-linux-arm64.deb` or `.rpm`                          | The same                                                                          |

System requirements, step-by-step instructions, uninstalling, verifying a download and the known limits of the beta are in the [installation guide](docs/installation.md).

## Quick start

1. **Open a local shell.** Press `` Cmd+Shift+` `` (macOS) or `` Ctrl+Shift+` `` (Windows and Linux).
2. **Save an SSH connection.** Click **Connections** in the Activity Bar, then **New → New connection**. Choose **SSH**, enter the host and user name, and click **Save and connect**.
3. **Browse its files.** With the SSH tab active, open **File browser** in the Activity Bar. It lists the server's folder over SFTP; double-click a file to edit it.
4. **Find everything else.** Open the command palette with `Cmd+Shift+P` or `Ctrl+Shift+P`.

## Usage guide

- **[User guide](docs/user-guide.md):** the window, connections, tabs and splits, files, the editor, network tools and settings
- **[SSH](docs/ssh.md)**, **[serial ports](docs/serial.md)** and **[Telnet](docs/telnet.md):** setup, options and troubleshooting for each connection type
- **[Keyboard shortcuts](docs/keyboard-shortcuts.md):** every default and how to change it
- **[Logs and troubleshooting](docs/logs-and-troubleshooting.md):** the log viewer, the log file and exporting diagnostics
- **[Privacy](docs/privacy.md):** every connection termiHub makes and everything it stores

termiHub has no telemetry, analytics or crash reporting. The only call it makes on its own is a check for a new release, which you can turn off.

## Build and contribute

termiHub is built with [Tauri 2](https://tauri.app/), [Rust](https://www.rust-lang.org/) and [React](https://react.dev/), with [xterm.js](https://xtermjs.org/) for the terminal and [Monaco](https://microsoft.github.io/monaco-editor/) for the editor.

```bash
git clone https://github.com/armaxri/termiHub.git
cd termiHub
./scripts/setup.sh     # install dependencies and build once
./scripts/dev.sh       # start the app with hot reload
```

- **[Contributing](docs/contributing.md):** prerequisites, workflow, coding standards and releasing
- **[Documentation index](docs/README.md):** every guide, for users and contributors
- **[Architecture](docs/architecture.md):** building blocks, runtime views and decisions
- **[Testing](docs/testing.md):** the automated test strategy
- **[Plugin authoring](docs/plugin-authoring.md):** package format, extension points, signing and the sandbox
- **[Remote protocol](docs/remote-protocol.md):** the desktop-to-agent JSON-RPC specification
- **[Security policy](SECURITY.md):** how to report a vulnerability

## License

MIT. See [LICENSE](LICENSE).
