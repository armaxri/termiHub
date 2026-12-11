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
  installing Git for Windows when no Unix shell is found. A missing starting directory or
  shell is named, with a button that opens the setting to fix.
- **SSH**: key, password, SSH agent and keyboard-interactive (OTP / 2FA) sign-in, agent
  forwarding, jump-host / `ProxyJump` chains (which can reuse other saved connections),
  SOCKS and HTTP proxies, X11 forwarding, keepalive tuning and an initial command. Unknown
  host keys are verified by their SHA-256 fingerprint, and a prompt for a jump host says
  which hop it is. A changed key is shown side by side with the old one, with Reject as
  the default. The status bar shows how the connection is secured.
- **SSH keys**: the connection editor can generate an Ed25519 key, copy a key's public
  half, and install it on the server the way `ssh-copy-id` does (**Install on server…**).
  A connection that still signs in with a password is offered **Switch to SSH key**.
- **Serial**: any device path or a detected port, listed with the device's name and
  rescanned live. Baud rates from 300 to 3000000 or a custom rate, and the rate of an open
  tab can be switched without reconnecting. A serial tab can send a BREAK, set DTR and
  RTS, pulse DTR to reset a board, echo locally and change what Enter sends. The port
  reopens by itself when the same USB adapter is plugged back in. When a port is missing,
  the ports found now are offered as one-click replacements. A port is opened exclusively
  on Linux and macOS, and a busy port names the program that holds it when it can.
- **Telnet**: window-size, terminal-type and echo negotiation, character or line mode,
  optional prompt-driven auto-login and optional auto-reconnect.
- **Docker and Podman**: start a new container from an image, attach to a running
  container, or target a Docker Compose service. A new container uses the cached image
  and pulls only when it is missing, with pull progress. A stopped container can be
  started from the failure screen. Containers termiHub created are stopped when you quit.
- **WSL**: Windows Subsystem for Linux distributions as their own connection type
  (Windows only).
- **FTP / FTPS**: browse, upload, download and edit files over FTP connections.
- **Connection management**: folders, colours, icons, favorites, search (which also
  matches folder names), multi-select with mouse or keyboard, copy and paste between
  folders, duplicate, and one dialog that edits the username, jump host or colour of many
  connections at once. Folders can be nested, moved, reordered and sorted by name.
  The editor has **Test** and **Save and connect**, and a new connection takes its name
  from its target until you type one. There is also a quick-connect bar
  (`user@host[:port]`), recent sessions that can be promoted to saved connections,
  `${VAR}` environment-variable placeholders, external connection files, and bulk
  creation of many connections from one template. Deleting connections, moving folders
  and bulk edits offer Undo.
- **Connecting and reconnecting**: every connection type shows its connect stages and can
  be cancelled. Errors say what went wrong and what to try next: a rejected password
  offers **Update credentials**, an unreachable host offers **Ping host**, a name that
  does not resolve offers **Look up host**, and **Edit connection** opens the field that
  failed. Auto-reconnect (on by default) retries dropped SSH, remote-desktop, tunnel and
  monitoring connections with growing waits. A marker in the terminal separates the old
  output from the new.
- **Remote agent**: an optional `termihub-agent` that termiHub can set up on Linux
  (x86_64, ARM64, ARMv7), macOS and Windows hosts, with step-by-step progress and plain
  reasons when a setup fails. Agent sessions (shell, SSH, serial, telnet, Docker, WSL,
  FTP) keep running when the desktop disconnects or closes. You can re-attach later, and
  the scrollback is replayed. Running sessions can be listed and stopped, and
  **Shut down agent…** says what ends and what keeps running before it acts. When a
  connected agent is older than the desktop, the agent is marked, the status bar counts
  it, and its context menu offers **Update Agent…**. Agent installs and updates are signed
  and checksum-verified. On a shared host, each user gets their own agent.
- **Background sessions**: SSH, serial, Docker and WSL sessions can keep running after
  their tab closes, marked with a ∞ badge.

#### Terminal

- GPU-accelerated rendering with an automatic fallback, clickable URLs, inline images
  (SIXEL and the iTerm2 protocol), and syntax highlighting of output with your own rules.
- Font, size, scrollback and cursor can be set globally or per connection. You can also
  choose what Enter and paste send (CR, LF or CRLF) and what right-click does. A Nerd Font
  (DejaVuSansM Nerd Font Mono) is bundled as the default terminal font.
  Cmd/Ctrl + = / - / 0 change the text size of the focused terminal.
- Find in terminal with a match count and a whole-word option. While you are scrolled up,
  a **Latest output** pill counts the new lines and jumps back to the bottom.
- Copy text when it is selected, and paste with a middle-click. Both are on by default on
  Linux and off on macOS and Windows.
- Shell integration for bash, zsh, fish and PowerShell (OSC 7 / OSC 133): the file
  browser follows the shell's directory, you can jump between prompts, copy the last
  command's output, and see a green or red mark next to each finished command. Command
  marks are shown by default, but the shell hook that reports commands is off by default.
  Turn it on per connection, or for all new local, SSH and WSL connections under
  **Settings → Terminal → Command marks**.
- Large or multi-line pastes ask for confirmation first, with a line count and a preview,
  and bracketed paste is supported. Dropping files onto a terminal inserts their quoted
  paths.
- Session output logging to a file. You can also save the scrollback or open it in the
  editor.
- Disconnecting a tab keeps its scrollback, and you can reconnect in place. The disconnect
  overlay says why the session ended. Ending a local, WSL or Docker shell with `exit`
  closes its tab and offers **Reopen**; a setting keeps such tabs open instead.
- Closing a tab asks only when a program is still running in it (the default), and the
  question names the program.
- Broadcast input: type once into a group of terminals, and save the selection as a named
  broadcast group.

#### Files, editor and transfers

- File browsers for local, SFTP, FTP, Docker, WSL and agent sessions. They support
  bookmarks, Back and Forward, a breadcrumb path bar (Cmd/Ctrl+L to type a path), hidden
  files (listed dimmed by default), symlinks, permissions and owner, copy and multi-item
  download, and refresh when files change. On Windows the path bar starts with a drive
  menu. A saved connection's menu offers **Browse files** and **Open transfer view**, and
  **Browse this computer** lists the local disk without opening a shell.
- Drag and drop files and folders in from, and out to, Finder, Explorer and Linux file
  managers. A dual-pane transfer view puts your local disk next to a remote connection,
  with a filter, sortable columns and keyboard navigation in each pane. You can copy
  directly between two remote sessions.
- A built-in Monaco editor for local and remote files, with about 235 installable
  language grammars, your own TextMate grammars and file-type mappings, **Edit with sudo**
  over SSH, and a warning when an open file changes on disk. Saving a remote file checks
  first that nobody else changed it on the server. Files can also be opened in VS Code.
- A transfer queue with progress, speed, time remaining, pause, resume, retry and cancel.
  SFTP, FTP, Docker and agent transfers can be paused and resumed. A resumed transfer
  checks the bytes already copied and continues from there, or starts again from zero when
  it cannot. Unfinished transfers resume after a restart. When an upload meets an existing
  file, the prompt compares size and date of both copies.

#### Tunnels, services and file servers

- SSH tunnels: local (`-L`), remote (`-R`) and dynamic SOCKS (`-D`). Tunnels can start with
  their SSH connection or when termiHub starts, reconnect on their own, and show live
  traffic.
- Embedded HTTP, FTP and TFTP servers, including **Share this folder…** from the file
  browser. Servers can require a password, keep an access log, and run on this computer or
  on a remote agent.
- One **Services** view lists every tunnel and file server, says who can reach each one
  and how it starts, and explains failures with a next step. The activity bar and the
  status bar show when a service fails. The **Open connections** panel shows everything
  termiHub has open.

#### Network tools and monitoring

- Ping (live loss, RTT and jitter), ping sweep, traceroute (with router names), port check
  (with CIDR targets and service names), open-ports listing, DNS lookup, HTTP monitor with
  check history and down alerts, and Wake-on-LAN. Results can be copied as a table or
  exported to CSV, and tools can run from a remote agent.
- Tools open from the Network tools view, the command palette, or a saved connection's
  **Network tools** menu with the host filled in. A result leads on: ping or scan a host a
  sweep found, or start an SSH or Telnet connection to an open port 22 or 23.
- Host monitoring of CPU (per core), memory, swap, disk and network with sparklines. It
  covers SSH hosts, this computer, Docker containers, WSL and agent sessions, and includes
  a process table that can end processes after you confirm.

#### Remote desktop (experimental)

- RDP and VNC sessions in tabs, with a toolbar for Ctrl+Alt+Del, clipboard, scaling and
  fullscreen. Both can run through an SSH tunnel or a remote agent. Sessions are drawn
  sharp on HiDPI screens, keys follow your keyboard layout, and the clipboard is synced in
  both directions. On macOS the ⌘ key reaches the remote as Ctrl, so ⌘C and ⌘V copy and
  paste there.
- RDP: certificate trust prompt, clipboard text, images and files in both directions, a
  shared drive, dynamic or fixed resolution, multiple monitors, audio redirection on
  macOS, Windows and Linux, and guarded server redirection.
- VNC: VeNCrypt TLS, Tight/JPEG encoding, quality and colour-depth options (32-bit or
  16-bit), Unicode clipboard and file transfer over the SSH tunnel or agent.

#### Workspace, windows and tabs

- Nested split views, drag-and-drop tabs between panels and windows, tab groups, pinned
  tabs, panel zoom (Cmd/Ctrl+Shift+Enter), reopen the last closed tab, and rename a tab by
  double-clicking it. Tabs can also be moved to another panel from their menu or by
  shortcut, and two panels can be merged or evened out.
- When more tabs are open than fit, a list at the end of the strip shows them all with
  their connection state.
- Tear tabs out into separate windows, or drop them onto another termiHub window. Closing
  a window can move its tabs to another one.
- Saved workspaces with per-workspace overrides, import and export, and a command-line
  option to open one by name. The active workspace is named in the status bar and can be
  updated in place. Tabs can be reopened on launch (Never, Ask or Always): terminals,
  remote desktops, file browsers, editors, network tools and transfer views come back,
  with their windows' size and position.
- A first launch starts with one step, **New connection**, and offers to import what
  PuTTY, MobaXterm or `~/.ssh/config` left on the computer. An empty panel lists your
  recent connections. **Open in termiHub** is available in the Finder, Explorer and Linux
  file-manager context menus, and a `termiHub spawn` command opens targets from the
  command line.
- A second launch focuses the running window.

#### Automations

- One **Automations** library: record what you type in a terminal, or build an
  automation step by step. Steps can type keys, run commands or scripts, wait (for time,
  output or you), branch, loop, and call other automations. Automations take typed
  parameters, and each step can retry or continue on error.
- Run an automation by hand, from a terminal tab's menu, by hotkey, on connect, on
  disconnect, when output matches, or on a schedule. You can run it on many terminals at
  once and review a full run history. A failed run says why in plain words and offers
  **Run again…** or **Edit**.
- The **Run local process** step, which runs a program on your own computer, is off by
  default. It needs an explicit opt-in and a per-program allowlist.

#### Credentials, security and privacy

- Credential storage in the OS credential store (macOS Keychain, Windows Credential
  Manager or the Secret Service keyring on Linux), an encrypted master-password vault, or
  prompt-only mode, with auto-lock and optional Touch ID / Windows Hello unlock. Shared
  credentials let one password or key passphrase serve several connections.
- **Settings → Passwords** lists every connection with a saved secret, with a Forget
  action for each, and never shows the secret itself. **Settings → Backup & restore →
  Stored data** lists everything termiHub keeps on the computer, with one way to remove
  each kind and the folder it is kept in.
- Review and revoke remembered SSH host keys and RDP certificates under **Settings →
  Trusted hosts**, with each key's type and the date you trusted it.
- Passwords and keys are never written to the config file or the log. Copied logs, debug
  info and diagnostics mask secrets, host names, addresses, usernames and home paths.
- Restored backups and imported connections, workspaces and automations start nothing on
  their own.
- No telemetry, analytics or crash reporting. The only network call termiHub makes on its
  own is the update check, which you can turn off. Crash reports stay on your computer.
- Release downloads ship with CycloneDX SBOMs and signed build provenance.

#### Plugins

- Install plugins from the Plugins sidebar or **Settings → Plugins → Add a plugin**: from
  a `.termihub-plugin` file or an HTTPS URL with a checksum. A signed plugin index can be
  browsed there too, but it has no entries yet. Themes and connection types can come from
  plugins.
- Native (cdylib) plugins carry an Ed25519 signature and trust status. They are off by
  default, and each one runs out of process in an OS sandbox with access only through a
  permission-checked bridge. An update signed by another key, or one that asks for new
  access, needs your approval again. Updating a plugin never turns a disabled plugin back
  on.

#### Settings, themes and accessibility

- Settings open in a tab and can be searched, also from the command palette. Themes: Dark,
  Light, Solarized Dark and Light, High contrast dark and light, System (the default for a
  new installation), your own themes from the Theme Editor, and theme import and export.
  The font picker lists the installed monospace fonts and previews terminal text.
- Layout presets (Default, Focus, Zen), a movable activity bar and sidebar, an interface
  size from 50 to 300 % (Cmd/Ctrl+Shift + = / - / 0), and a command palette for every
  command, setting, network tool, connection, workspace and automation.
- A keyboard-shortcut editor that records the keys you press, supports chords, explains
  conflicts, and exports a printable cheat sheet. Default shortcuts leave common shell,
  tmux and vim keys to the terminal. The shortcuts overlay (F1) can be searched by action
  or by key, and menus show the keys of their actions.
- A **Help** group in the gear menu with Keyboard shortcuts, Documentation, Release notes,
  **Report a problem…** and About. A bell in the status bar keeps the last 50
  notifications of the session, with their Retry or Undo.
- Accessibility: one **Settings → Accessibility** page with Reduce motion, interface size
  and stronger terminal contrast. Screen Reader Mode and announcements (also for tabs and
  agents that change off screen), keyboard-navigable trees, F6 to move between regions,
  visible focus rings, Windows High Contrast support, and respect for reduced motion.
- Search ignores case and accents, and lists sort naturally.

#### Import, backup and portable mode

- **Settings → Import & Migration** imports from `~/.ssh/config`, PuTTY, MobaXterm, CSV or
  inventory files, and termiHub JSON, including encrypted exports with credentials
  (Argon2id + AES-256-GCM). Importing again skips what is already there, and every import
  names where the connections went and offers Undo.
- Back up all app data, optionally with the encrypted credential vault, to one
  passphrase-protected file, and restore it part by part. A restore first saves an
  encrypted safety copy of what it changes and offers **Undo restore** after the restart.
- Portable mode is detected automatically when termiHub runs from a USB stick or a
  self-contained folder, also next to a Linux AppImage. A portable copy recommends the
  master-password store, so saved passwords travel with it.

#### Updates and diagnostics

- Update notifications on startup and once a day. Where a release includes the signed
  in-app updater (Windows MSI, macOS app, Linux AppImage), termiHub downloads and verifies
  an update when you ask it to. Where it cannot update in place, Settings → Updates says
  why and what to do instead.
- An in-app log viewer and a rotated, size-capped log file with an adjustable level.
  **Export diagnostics** shows what the zip will hold before you save it, and collects
  logs and crash reports, optionally including connected agents' logs.
- **Report a problem…** shows the build information it would send, then opens the GitHub
  issue form in your browser only when you ask. termiHub sends nothing itself.
- Corrupt config files are backed up and reset instead of blocking startup. A crash in one
  panel, sidebar or dialog stays there and names what crashed. A licences viewer lists
  third-party software.

#### Platform support

- Windows x64, macOS (Apple Silicon and Intel), Linux x64 and Linux ARM64. The Windows app
  and agent do not need the Visual C++ Redistributable.
- Linux downloads are a `.deb` and an `.rpm` package for x64 and ARM64 (package name
  `termihub`), and an AppImage for x64.
- For X11 forwarding, termiHub can set up a local X server: VcXsrv on Windows and XQuartz
  on macOS, after asking you.

### Security

This is the first release, so there is no earlier version to fix. The points below harden
termiHub against misbehaving servers, shared hosts and imported files:

- **File names from a server are checked before they are used locally.** Copying or moving
  a folder from a server, container or agent host cannot write outside the folder you
  chose. An entry whose name is not a safe file name here (such as `../../.zshrc`, a name
  with a control character, or a reserved name like `CON` on Windows) is skipped and
  listed in one error message.
- **A stalled remote end cannot freeze other sessions.** A tunnelled connection whose
  local program stops reading is closed once it falls more than 8 MiB behind, instead of
  blocking the SSH connection, its other tunnels and terminals, or every session behind
  the same jump host. A large paste into a program that echoes it no longer hangs an SSH
  or agent session, and input a host does not accept within 30 seconds fails with an
  error instead of being queued without limit or dropped silently.
- **Remote agent on shared hosts**: each user's agent keeps its session sockets in a
  private directory of that user (mode `0700`, never a symlink) instead of a shared
  directory under `/tmp`.
- **Embedded FTP server**: a connection that never completes its PROXY header is closed
  after 5 seconds, and an over-long control line is refused.
- **RDP**: the **NLA** security choice now requires Network Level Authentication and no
  longer falls back to TLS, where the password is typed on the remote login screen.
- **SSH keys**: the ECDSA P-521 library is updated to a version without the
  RUSTSEC-2026-0662 advisory, under which signing could leak a private key.
- **Imported automations** always arrive with their triggers off, and registering
  **Open in termiHub** on XFCE can no longer overwrite your own Thunar custom actions.

### Known limitations

- **Unsigned binaries**: termiHub has no Apple Developer ID and no Windows Authenticode
  certificate. macOS Gatekeeper, and on Windows the browser's download check and
  SmartScreen, warn on first launch. The README describes the workaround for each
  platform. On macOS the keychain may ask for saved passwords again after an update.
- **Linux needs glibc 2.34 or newer and WebKitGTK 4.1**: Ubuntu 22.04, Debian 12, Fedora 36,
  64-bit Raspberry Pi OS Bookworm or newer. The Linux builds do not start on Ubuntu 20.04,
  Debian 11 or Raspberry Pi OS Bullseye, and RHEL, Rocky Linux and AlmaLinux 9 lack WebKitGTK 4.1.
  The AppImage also needs FUSE 2.
- **No silent auto-update**: termiHub never installs an update on its own. `.deb`, `.rpm`
  and portable installs take new versions from the Releases page.
- **Experimental features** are hidden until you turn on **Settings → General → Allow
  experimental features**: remote desktop (RDP and VNC) and the automations **Run local
  process** step. JavaScript (frontend) plugins are also experimental and off by default.
- **Plugins**: the plugin index has no entries yet, so **Browse…** shows an empty list.
  Plugins are installed from a file or a URL.
- **Remote desktop**: VNC has no audio, and some servers do not resize with the tab.
- **Unencrypted protocols**: telnet, plain FTP and TFTP are unencrypted by design. TFTP
  has no authentication.
- **Serial** ports need platform-specific drivers. Resizing a serial tab does not tell the
  device about the new size.
- **Remote agents**: agents do not update themselves. termiHub offers the update and
  installs it only when you confirm. Some agent features need an up-to-date agent. Older
  agents lose network tools, file browsing, pausable transfers, process management or the
  serial line controls until they are updated.
- **Limits**: at most 50 terminal sessions can be open at once.
- **Platform specifics**: on Windows, local sessions offer only SIGTERM and SIGKILL. On
  Linux under Wayland, X11 forwarding needs XWayland or another X server. On Linux,
  exporting credentials from the OS keychain relies on polkit, which ships with the
  `.deb` and `.rpm` packages only.
- Automation schedules run only while termiHub is open.
