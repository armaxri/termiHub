# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

<!--
  Do NOT add entries here on a develop-targeted branch. Record user-facing changes in a
  per-branch fragment under docs/changes/<branch-name>.md instead — see docs/changes/README.md.
  Fragments are consolidated into this section at release time. Only hotfix branches cut
  directly from a main tag edit this file directly.
-->

## [0.1.0] - Unreleased

First public beta of termiHub: a cross-platform terminal hub for Windows, Linux and macOS.
It brings local shells, SSH, serial, telnet, Docker, WSL and FTP connections into one
workspace inspired by VS Code. Around them it adds file browsing and transfer, SSH tunnels,
embedded file servers, network tools, host monitoring, automations, plugins and an optional
remote agent for background sessions. Remote desktop (RDP and VNC) is included as an
experimental feature.

This is the first release, so everything below is new. The list describes what termiHub
does today rather than the development history.

### Added

#### Connections

- **Local shells**: zsh, bash, sh, fish, Nushell, PowerShell (including PowerShell 7),
  cmd and Git Bash are detected automatically. You can also set a custom shell path, a
  starting directory and environment variables. On Windows, termiHub guides you through
  installing Git for Windows when no Unix shell is found.
- **SSH**: key, password, SSH agent and keyboard-interactive (OTP / 2FA) sign-in, agent
  forwarding, jump-host / `ProxyJump` chains (which can reuse other saved connections),
  SOCKS and HTTP proxies, X11 forwarding, keepalive tuning and an initial command. Unknown
  host keys are verified by their SHA-256 fingerprint. A changed key is shown side by side
  with the old one, with Reject as the default. The status bar shows how the connection
  is secured.
- **Serial**: any device path or a detected port, with live rescanning. The port reopens
  by itself when the same USB adapter is plugged back in.
- **Telnet**: window-size, terminal-type and echo negotiation, character or line mode,
  optional prompt-driven auto-login and optional auto-reconnect.
- **Docker and Podman**: start a new container from an image, attach to a running
  container, or target a Docker Compose service.
- **WSL**: Windows Subsystem for Linux distributions as their own connection type
  (Windows only).
- **FTP / FTPS**: browse, upload, download and edit files over FTP connections.
- **Connection management**: folders, colours, icons, search, multi-select, duplicate,
  **Test** and **Save and connect** in the editor, a quick-connect bar
  (`user@host[:port]`), recent sessions that can be promoted to saved connections,
  `${VAR}` environment-variable placeholders, external connection files, and bulk
  creation of many connections from one template.
- **Connecting and reconnecting**: every connection type shows its connect stages and can
  be cancelled. Errors say what went wrong and what to try next, and a rejected password
  offers **Update credentials**. Auto-reconnect (on by default) retries dropped SSH,
  remote-desktop, tunnel and monitoring connections with growing waits. A marker in the
  terminal separates the old output from the new.
- **Remote agent**: an optional `termihub-agent` that termiHub can set up on Linux
  (x86_64, ARM64, ARMv7), macOS and Windows hosts. Agent sessions (shell, SSH, serial,
  telnet, Docker, WSL, FTP) keep running when the desktop disconnects or closes. You can
  re-attach later, and the scrollback is replayed. When a connected agent is older than
  the desktop, the agent is marked, the status bar counts it, and its context menu offers
  **Update Agent…**. Agent installs and updates are signed and checksum-verified.
- **Background sessions**: SSH, serial, Docker and WSL sessions can keep running after
  their tab closes, marked with a ∞ badge.

#### Terminal

- GPU-accelerated rendering with an automatic fallback, clickable URLs, inline images
  (SIXEL and the iTerm2 protocol), and syntax highlighting of output with your own rules.
- Font, size, scrollback and cursor can be set globally or per connection. You can also
  choose what Enter and paste send (CR, LF or CRLF) and what right-click does.
- Find in terminal with a match count and a whole-word option.
- Shell integration for bash, zsh, fish and PowerShell (OSC 7 / OSC 133): the file
  browser follows the shell's directory, you can jump between prompts, copy the last
  command's output, and see a green or red mark next to each finished command. Command
  marks are shown by default, but the shell hook that reports commands is off by default.
  Turn it on per connection, or for all new local, SSH and WSL connections under
  **Settings → Terminal → Command marks**.
- Large or multi-line pastes ask for confirmation first, and bracketed paste is supported.
  Dropping files onto a terminal inserts their quoted paths.
- Session output logging to a file. You can also save the scrollback or open it in the
  editor.
- Disconnecting a tab keeps its scrollback, and you can reconnect in place. The disconnect
  overlay says why the session ended.
- Broadcast input: type once into a group of terminals, and save the selection as a named
  broadcast group.

#### Files, editor and transfers

- File browsers for local, SFTP, FTP, Docker, WSL and agent sessions. They support
  bookmarks, a breadcrumb path bar (Cmd/Ctrl+L to type a path), hidden files, symlinks,
  permissions and owner, copy and multi-item download, and refresh when files change.
- Drag and drop files and folders in from, and out to, Finder, Explorer and Linux file
  managers. A dual-pane transfer view puts your local disk next to a remote connection.
  You can copy directly between two remote sessions.
- A built-in Monaco editor for local and remote files, with about 235 installable
  language grammars, your own TextMate grammars and file-type mappings, **Edit with sudo**
  over SSH, and a warning when an open file changes on disk. Files can also be opened in
  VS Code.
- A transfer queue with progress, speed, time remaining, pause, resume, retry and cancel.
  SFTP, FTP, Docker and agent transfers can be paused and resumed. A resumed transfer
  checks the bytes already copied and continues from there, or starts again from zero when
  it cannot. Unfinished transfers resume after a restart.

#### Tunnels, services and file servers

- SSH tunnels: local (`-L`), remote (`-R`) and dynamic SOCKS (`-D`). Tunnels can start with
  their SSH connection or when termiHub starts, reconnect on their own, and show live
  traffic.
- Embedded HTTP, FTP and TFTP servers, including **Share this folder…** from the file
  browser. Servers can require a password, keep an access log, and run on this computer or
  on a remote agent.
- One **Services** view lists every tunnel and file server, says who can reach each one,
  and explains failures with a next step. The **Open connections** panel shows everything
  termiHub has open.

#### Network tools and monitoring

- Ping (live loss, RTT and jitter), ping sweep, traceroute, port scanner (with CIDR
  targets), open-ports listing, DNS lookup, HTTP monitor with check history and
  notifications, and Wake-on-LAN. Results can be exported to CSV, and tools can run from a
  remote agent.
- Host monitoring of CPU (per core), memory, swap, disk and network with sparklines. It
  covers SSH hosts, this computer, Docker containers, WSL and agent sessions, and includes
  a process table that can end processes after you confirm.

#### Remote desktop (experimental)

- RDP and VNC sessions in tabs, with a toolbar for Ctrl+Alt+Del, clipboard, scaling and
  fullscreen. Both can run through an SSH tunnel or a remote agent.
- RDP: certificate trust prompt, clipboard text, images and files in both directions, a
  shared drive, dynamic or fixed resolution, multiple monitors, audio redirection on
  macOS, Windows and Linux, and guarded server redirection.
- VNC: VeNCrypt TLS, Tight/JPEG encoding, quality and colour-depth options, Unicode
  clipboard and file transfer over the SSH tunnel or agent.

#### Workspace, windows and tabs

- Nested split views, drag-and-drop tabs between panels and windows, tab groups, panel
  zoom (Cmd/Ctrl+Shift+Enter), reopen the last closed tab, and rename a tab by
  double-clicking it.
- Tear tabs out into separate windows. Closing a window can move its tabs to another one.
- Saved workspaces with per-workspace overrides, import and export, and a command-line
  option to open one by name. Sessions can be restored on launch (Never, Ask or Always).
- An empty panel lists your recent connections. **Open in termiHub** is available in the
  Finder, Explorer and Linux file-manager context menus, and a `termiHub spawn` command
  opens targets from the command line.
- A second launch focuses the running window.

#### Automations

- One **Automations** library: record what you type in a terminal, or build an
  automation step by step. Steps can type keys, run commands or scripts, wait (for time,
  output or you), branch, loop, and call other automations. Automations take typed
  parameters, and each step can retry or continue on error.
- Run an automation by hand, by hotkey, on connect, on disconnect, when output matches, or
  on a schedule. You can run it on many terminals at once and review a full run history.
- The **Run local process** step, which runs a program on your own computer, is off by
  default. It needs an explicit opt-in and a per-program allowlist.

#### Credentials, security and privacy

- Credential storage in the OS keychain, an encrypted master-password vault, or
  prompt-only mode, with auto-lock and optional Touch ID / Windows Hello unlock. Shared
  credentials let one password or key passphrase serve several connections.
- Review and revoke remembered SSH host keys and RDP certificates.
- Passwords and keys are never written to the config file or the log. Copied logs, debug
  info and diagnostics mask secrets.
- Restored backups and imported connections, workspaces and automations start nothing on
  their own.
- No telemetry, analytics or crash reporting. The only network call termiHub makes on its
  own is the update check, which you can turn off. Crash reports stay on your computer.
- Release downloads ship with CycloneDX SBOMs and signed build provenance.

#### Plugins

- Install plugins from the Plugins sidebar, a signed curated plugin index, or an HTTPS URL
  with a checksum. Themes and connection types can come from plugins.
- Native (cdylib) plugins carry an Ed25519 signature and trust status. They are off by
  default, and each one runs out of process in an OS sandbox with access only through a
  permission-checked bridge. An update signed by another key, or one that asks for new
  access, needs your approval again.

#### Settings, themes and accessibility

- Settings open in a tab and can be searched. Themes: Dark, Light, Solarized Dark and
  Light, System, your own themes from the Theme Editor, and theme import and export.
- Layout presets (Default, Focus, Zen), a movable activity bar and sidebar, UI zoom, and
  a command palette for every command.
- A keyboard-shortcut editor that records the keys you press, supports chords, explains
  conflicts, and exports a printable cheat sheet. Default shortcuts leave common shell,
  tmux and vim keys to the terminal.
- Accessibility: Screen Reader Mode and announcements, keyboard-navigable trees, F6 to
  move between regions, visible focus rings, Windows High Contrast support, and respect
  for reduced motion.
- Search ignores case and accents, and lists sort naturally.

#### Import, backup and portable mode

- **Settings → Import & Migration** imports from `~/.ssh/config`, MobaXterm, CSV or
  inventory files, and termiHub JSON, including encrypted exports with credentials
  (Argon2id + AES-256-GCM).
- Back up all app data, optionally with the encrypted credential vault, to one
  passphrase-protected file, and restore it part by part.
- Portable mode is detected automatically when termiHub runs from a USB stick or a
  self-contained folder.

#### Updates and diagnostics

- Update notifications on startup and once a day. Where a release includes the signed
  in-app updater (Windows MSI, macOS app, Linux AppImage), termiHub downloads and verifies
  an update when you ask it to.
- An in-app log viewer and a rotated, size-capped log file with an adjustable level.
  **Export diagnostics** collects logs and crash reports, optionally including connected
  agents' logs.
- Corrupt config files are backed up and reset instead of blocking startup. A licences
  viewer lists third-party software.

#### Platform support

- Windows x64, macOS (Apple Silicon and Intel), Linux x64 and Linux ARM64. The Windows app
  and agent do not need the Visual C++ Redistributable.
- For X11 forwarding, termiHub can set up a local X server: VcXsrv on Windows and XQuartz
  on macOS, after asking you.

### Known limitations

- **Unsigned binaries**: macOS Gatekeeper, and on Windows the browser's download check and
  SmartScreen, warn on first launch. The README describes the workaround for each platform. On macOS the keychain may ask for
  saved passwords again after an update.
- **Linux needs glibc 2.34 or newer and WebKitGTK 4.1**: Ubuntu 22.04, Debian 12, Fedora 36,
  64-bit Raspberry Pi OS Bookworm or newer. The Linux builds do not start on Ubuntu 20.04,
  Debian 11 or Raspberry Pi OS Bullseye, and RHEL, Rocky Linux and AlmaLinux 9 lack WebKitGTK 4.1.
- **No silent auto-update**: termiHub never installs an update on its own. `.deb`, `.rpm`
  and portable installs take new versions from the Releases page.
- **Experimental features** are hidden until you turn on **Settings → General → Allow
  experimental features**: remote desktop (RDP and VNC) and the automations **Run local
  process** step. JavaScript (frontend) plugins are also experimental and off by default.
- **Remote desktop**: VNC has no audio and always uses 32-bit colour, and some servers do
  not resize with the tab.
- **Unencrypted protocols**: telnet, plain FTP and TFTP are unencrypted by design. TFTP
  has no authentication.
- **Serial** ports need platform-specific drivers. Resizing a serial tab does not tell the
  device about the new size.
- **Remote agents**: agents do not update themselves. termiHub offers the update and
  installs it only when you confirm. Some agent features need an up-to-date agent. Older
  agents lose network tools, file browsing, pausable transfers or process management
  until they are updated.
- **Limits**: at most 50 terminal sessions can be open at once. A restored multi-window
  session opens every tab in the main window.
- **Platform specifics**: on Windows, local sessions offer only SIGTERM and SIGKILL. On
  Linux under Wayland, X11 forwarding needs XWayland or another X server. On Linux,
  exporting credentials from the OS keychain relies on polkit, which ships with the
  `.deb` and `.rpm` packages only.
- Automation schedules run only while termiHub is open.
