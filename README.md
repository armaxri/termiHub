<p align="center">
  <img src="public/termihub.svg" width="128" height="128" alt="termiHub">
</p>

<h1 align="center">termiHub</h1>

<p align="center">
A modern, cross-platform terminal hub for managing multiple connections.
</p>

<p align="center">
  <a href="https://github.com/armaxri/termiHub/actions/workflows/code-quality.yml"><img src="https://github.com/armaxri/termiHub/actions/workflows/code-quality.yml/badge.svg" alt="Code Quality"></a>
  <a href="https://github.com/armaxri/termiHub/actions/workflows/build.yml"><img src="https://github.com/armaxri/termiHub/actions/workflows/build.yml/badge.svg" alt="Build"></a>
  <a href="https://github.com/armaxri/termiHub/actions/workflows/release.yml"><img src="https://github.com/armaxri/termiHub/actions/workflows/release.yml/badge.svg" alt="Release"></a>
</p>

---

termiHub provides a VS Code-like interface for managing multiple terminal connections — local shells, SSH, serial, telnet, Docker containers, and WSL distributions — with split views, drag-and-drop tabs, SSH tunneling, and organized connection management. A shared Rust core (`termihub-core`) powers both the desktop app and a remote agent for background sessions on headless servers. Built with [Tauri](https://tauri.app/), [React](https://react.dev/), and [Rust](https://www.rust-lang.org/).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/readme/main-window-light.png">
    <img src="docs/images/readme/main-window-dark.png" alt="The termiHub main window: the Connections sidebar with folders of SSH, serial and Docker connections and a remote agent, and two SSH terminals side by side, one running a deploy script and one following an application log.">
  </picture>
</p>

## Installation

Download the latest stable release for your platform from the [latest release page](https://github.com/armaxri/termiHub/releases/latest). Release assets follow the naming pattern `termiHub-<version>-<platform>.<ext>` (for example, `termiHub-0.1.0-macos-arm64.dmg`).

The full [Releases list](https://github.com/armaxri/termiHub/releases) also carries a rolling **Dev Build — not for production use**, built from the development branch after every change. It is meant for testers: it is not a release, and it can be newer than the latest stable release without being better. Install it only to try unreleased changes.

> **Public Beta:** v0.1.0 is termiHub's first public release, published as a Public Beta. Each release is a normal GitHub release, so termiHub's update check tells you about the next one. termiHub has no Apple Developer ID and no Windows Authenticode certificate, so the binaries are not signed by Apple or a Windows certificate authority. macOS Gatekeeper, and on Windows the browser's download check and SmartScreen, will warn once — the per-platform steps below explain how to proceed.

### System requirements

<!-- system-requirements:begin -->

- **Windows:** Windows 10 version 1809 or later, or Windows 11, on x64. termiHub needs the Microsoft Edge WebView2 Runtime, which Windows 11 and current Windows 10 already have; if it is missing, the installer downloads it (this needs an internet connection).
- **macOS:** macOS 11 (Big Sur) or later on Apple Silicon. The Intel build declares macOS 10.13 as its minimum, but only current macOS releases are tested.
- **Linux:** 64-bit (x64 or ARM64) with glibc 2.34 or newer and WebKitGTK 4.1 (the `.deb` and `.rpm` pull it in), for example Ubuntu 22.04, Debian 12, Fedora 36, Raspberry Pi OS (64-bit) Bookworm or newer. RHEL, Rocky Linux and AlmaLinux 9 have glibc 2.34 but no WebKitGTK 4.1, so the `.rpm` does not install there. On older systems such as Ubuntu 20.04, Debian 11 and Raspberry Pi OS Bullseye termiHub does not start: the loader reports that `GLIBC_2.34` is not found. 32-bit Raspberry Pi OS is not supported. The AppImage also needs FUSE 2 (see the Linux install steps).
<!-- system-requirements:end -->

### macOS (Apple Silicon & Intel)

1. Download the `.dmg` for your architecture — `termiHub-0.1.0-macos-arm64.dmg` (Apple Silicon) or `termiHub-0.1.0-macos-x64.dmg` (Intel).
2. Open the DMG and drag **termiHub** into your **Applications** folder.
3. Because the app is not signed with an Apple Developer ID, Gatekeeper blocks the first launch with an "unverified developer" warning. Approve it once, either way:

   <!-- macos-first-launch:begin -->
   - **macOS 15 (Sequoia) and later:** open the app once and dismiss the warning, then open **System Settings → Privacy & Security**, scroll to **Security** and click **Open Anyway**. Confirm with **Open** (and your password if asked).
   - **Any macOS version, from a terminal:** `xattr -dr com.apple.quarantine /Applications/termiHub.app`
   - **macOS 14 (Sonoma) and earlier only:** right-click (or Control-click) the app → **Open** → **Open**.
   <!-- macos-first-launch:end -->

   macOS remembers the approval, so later launches work normally.

4. **Saved passwords and the macOS keychain:** once release builds carry termiHub's own signing identity, passwords termiHub saved in the macOS keychain stay readable after an update; until then, macOS may ask again after an update (see [macOS Signing Identity](docs/contributing.md#macos-signing-identity)). If macOS asks whether termiHub may use a keychain item, choose **Always Allow**. To avoid OS keychain prompts altogether, use the master-password credential store instead (Settings → Passwords).

### Windows x64

1. Download `termiHub-0.1.0-windows-x64.msi`.
2. Because the installer is not signed with a Windows code-signing certificate, the browser and Windows warn about it once:

   <!-- windows-first-launch:begin -->
   - **Browser download warning:** Edge or Chrome may hold the new, unsigned installer back as "not commonly downloaded". In Edge, open **Downloads**, point at the file, click **…** → **Keep** → **Show more** → **Keep anyway**. In Chrome, open the download list and choose **Keep** (or **Download unverified file**).
   - **SmartScreen:** if Windows shows "Windows protected your PC" when you start the installer, click **More info** → **Run anyway**.
   <!-- windows-first-launch:end -->

3. Run the installer and follow the prompts. No Visual C++ Redistributable is
   needed: the runtime is linked into the app.

### Linux x64

Pick the AppImage (portable, no install), the Debian package or the RPM package.

**AppImage** — download `termiHub-0.1.0-linux-x64.AppImage`, then:

```bash
chmod +x termiHub-0.1.0-linux-x64.AppImage
./termiHub-0.1.0-linux-x64.AppImage
```

The AppImage needs FUSE 2, which Ubuntu 22.04 and newer do not install by default. If it stops with "AppImages require FUSE to run", install it with `sudo apt install libfuse2t64` (Ubuntu 24.04 and newer) or `sudo apt install libfuse2` (older releases). Without FUSE, start it with `./termiHub-0.1.0-linux-x64.AppImage --appimage-extract-and-run`.

**Debian package (`.deb`)** — download `termiHub-0.1.0-linux-x64.deb`, then install it with `apt` (not `dpkg -i`, which does not install the dependencies such as WebKitGTK 4.1):

```bash
sudo apt install ./termiHub-0.1.0-linux-x64.deb
```

**RPM package (`.rpm`)** — for Fedora and other dnf-based systems, download `termiHub-0.1.0-linux-x64.rpm`, then install it with `dnf`, which also installs its dependencies:

```bash
sudo dnf install ./termiHub-0.1.0-linux-x64.rpm
```

### Linux ARM64 (Raspberry Pi)

AppImage is not built for ARM64, so use the Debian package or the RPM package.

Use a 64-bit Raspberry Pi OS (Bookworm or newer, see [System requirements](#system-requirements)).

**Debian package (`.deb`)** — download `termiHub-0.1.0-linux-arm64.deb`, then install it with `apt`, which also installs its dependencies:

```bash
sudo apt install ./termiHub-0.1.0-linux-arm64.deb
```

**RPM package (`.rpm`)** — download `termiHub-0.1.0-linux-arm64.rpm`, then:

```bash
sudo dnf install ./termiHub-0.1.0-linux-arm64.rpm
```

### Uninstalling

- **Windows:** open **Settings → Apps → Installed apps**, find **termiHub**, then **⋯ → Uninstall**.
- **macOS:** quit termiHub and move **termiHub** from **Applications** to the Trash.
- **Linux `.deb`:** `sudo apt remove termihub`.
- **Linux `.rpm`:** `sudo dnf remove termihub`.
- **Linux AppImage:** delete the `.AppImage` file.

Uninstalling removes the program but keeps your connections, settings and logs, so a reinstall picks up where you left off. To remove those too, delete the folders listed in the privacy notice under [Deleting it all](docs/privacy.md#deleting-it-all) (in portable mode, the `data/` folder next to the program).

### Verifying a download

Every release artifact (installers, agent binaries and SBOMs) carries a GitHub
[build provenance attestation](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations)
proving it was built by this repository's release workflow from the tagged commit. With the
[GitHub CLI](https://cli.github.com/) installed, verify any downloaded file with:

```bash
gh attestation verify termiHub-0.1.0-macos-arm64.dmg --repo armaxri/termiHub
```

Each release also ships CycloneDX software bills of materials (`termiHub-<version>-sbom-*.cdx.json`
for the desktop app, the agent, the RDP sidecar and the frontend) listing every bundled dependency.
The third-party license notices for everything termiHub ships are bundled with the app (**About →
Third-party licenses**) and attached to each release as `termiHub-<version>-THIRD_PARTY_NOTICES.txt`.
See [Verifying release artifacts](docs/contributing.md#verifying-release-artifacts) for details.

### Known limitations (beta)

- **No Developer ID / Authenticode signature** — macOS shows a Gatekeeper prompt (System Settings → Privacy & Security → Open Anyway) and Windows shows a browser download warning (Keep) and a SmartScreen warning (More info → Run anyway); see the per-platform steps above.
- **No silent auto-update** — termiHub never installs an update on its own. Where a release carries the signed in-app updater (Windows MSI, macOS app, Linux AppImage), **Settings → Updates → Download and install** downloads the new version and verifies its signature, and **Restart to update** installs it; other installs (`.deb`/`.rpm`, portable copies) take new versions from the [latest release page](https://github.com/armaxri/termiHub/releases/latest). It does **check for updates** on startup (see the privacy note below).
- **Linux needs a recent glibc** — older distributions such as Ubuntu 20.04 or Debian 11 cannot run the Linux builds; see [System requirements](#system-requirements) for the exact floor.
- **Serial port support** requires platform-specific drivers — see [Serial Port Setup](#serial-port-setup).
- **Telnet connections are unencrypted** by protocol design; avoid them over untrusted networks.

> **What phones home:** On startup (and every 24 hours while running) termiHub queries the GitHub Releases API for the latest termiHub release (`api.github.com/repos/armaxri/termiHub/releases/latest`) to notify you of new or security-relevant releases; test builds published as GitHub pre-releases are never offered (develop-branch dev builds instead query the rolling `dev-develop-latest` pre-release on the same API, to tell you when a newer develop build exists). That is the only network call termiHub makes on its own (the plugin index is fetched, by default from `raw.githubusercontent.com/armaxri/termiHub`, only when you click **Settings → Plugins → Add a plugin → Browse…**; if you turn on Settings → Plugins → **Check for plugin updates automatically**, which is off by default, termiHub also checks, once a day, the update URL of each installed plugin that publishes one and the plugin index) — there is no telemetry, analytics or crash reporting. If termiHub crashes, a redacted crash report is kept **only on your computer**; you can view it or export a diagnostics bundle yourself (Settings menu → **Export diagnostics…**), and nothing leaves the machine unless you share that file. It never installs anything automatically: it notifies you, downloads an update from the termiHub GitHub releases only when you click **Download and install**, and can open the Releases page in your browser. Disable the check by turning off **Settings → Updates → Check for updates automatically**. Every connection termiHub makes and everything it stores is listed in the [privacy notice](docs/privacy.md).

Prefer to build it yourself? See [Development](#development) below.

## Features

### Connection Types

- **Local shells** — zsh, bash, PowerShell, cmd, Git Bash with automatic shell detection
- **SSH** — Remote terminal sessions with key, password, SSH agent and keyboard-interactive (OTP / 2FA) authentication, plus agent forwarding, jump host / `ProxyJump` chains, X11 forwarding, tunneling, and SFTP
- **Serial** — Direct serial port connections for hardware debugging and IoT devices
- **Telnet** — Classic telnet connections with window-size (NAWS), terminal-type and echo / suppress-go-ahead negotiation, a character or line input mode, plus optional prompt-driven auto-login
- **Docker** — Start a new container from an image, open a shell in an already-running container, or target a Docker Compose service by `project/service`
- **WSL** — Windows Subsystem for Linux distribution sessions (Windows only)
- **FTP / FTPS** — File-transfer connections with a managed transfer queue (browse, upload, download, edit)
- **Remote Desktop (RDP / VNC)** — Graphical remote-desktop sessions with a shared framebuffer layer and clipboard integration. **Experimental** — hidden until you enable **Settings → General → Allow experimental features**. RDP runs via a bundled `termihub-rdp-helper` sidecar and can redirect the remote session's audio. **VNC sessions have no audio** — the RFB protocol has no standard audio channel.
- **Remote agent** — Background sessions on headless servers via auto-deployed `termihub-agent`

### Terminal Management

- **Split views** — Arrange terminals in horizontal and vertical splits with drag-and-drop
- **Tab management** — Drag-and-drop tabs between panels, per-tab colors, CWD tracking
- **Inline images** — SIXEL graphics and the iTerm2 inline image protocol render directly in the terminal (`img2sixel`, `chafa -f sixel`, `imgcat`)
- **Connection management** — Organize connections in folder hierarchies with import/export from external files
- **Find in terminal** — Search the terminal output (`Cmd+F` on macOS, `Ctrl+Shift+F` on Windows/Linux)
- **Shell integration and prompt navigation** — The file browser follows the shell's current directory without anything being typed into your shell. Command marks (OSC 133) need a small shell hook, which is off by default: turn on the per-connection **Command marks (shell hook)** toggle (local shell, WSL and SSH), or **Settings → Terminal → Command marks → Add shell hook to new sessions automatically** for all new connections. On a Windows SSH host, and with a PowerShell login shell, the file browser also needs the hook to follow `cd`. With the marks, jump between prompts, select or copy the last command's output from the command palette, and see a green or red exit-status mark next to each finished command — see [Keyboard Shortcuts & Conflict Avoidance](docs/keyboard-shortcuts.md#prompt-navigation-and-command-output-osc-133)
- **Open connections panel** — One place to inspect and close everything termiHub has open: local sessions, agent connections and their sessions, services (SSH tunnels and file servers, with their next step and Activity), SFTP sessions, monitoring and X servers (gear menu → **Open connections**)

### SSH Features

- **File browser** — Browse, upload, download, and edit remote files via SFTP, or copy between this computer and the server in the dual-pane transfer view (see [Files](#files))
- **SSH tunnels** — Local, remote, and dynamic (SOCKS5, SOCKS4 and SOCKS4a) tunnels with session pooling. The **Services** sidebar view lists every tunnel in one place, beside the file servers; each has an editor with **Settings** and **Activity** (what happened, traffic, and why it failed with the next step). An SSH connection's editor lists the tunnels through it on the same rows (**SSH tunnels** section), with **New tunnel** and **Show in Services**. The three types, which the tunnel editor also explains on each type's card and when you hover or focus it (a tunnel hosted on a remote agent opens its port on the agent instead of your computer):
  - **Local** (`ssh -L`) — use something on the SSH server's side as if it ran here, e.g. a database only the server can reach at `localhost:5432`
  - **Remote** (`ssh -R`) — let the SSH server use something here, e.g. show a web app running on your computer to someone logged in on the server
  - **Dynamic** (`ssh -D`) — use the SSH server as a SOCKS proxy for many destinations, e.g. to browse an internal network
- **Jump hosts** — Connect through one or more bastion hosts (`ProxyJump`-style chains)
- **X11 forwarding** — Forward remote GUI applications to your local X server
- **Choose the remote shell** — **Advanced ▸ Shell** starts a different shell than your account's login shell (like `ssh -t host zsh`; `zsh -l` for a login shell). Empty starts the login shell
- **System monitoring** — Real-time CPU, memory, swap, disk, and network throughput stats for remote hosts

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/readme/file-transfer-light.png">
    <img src="docs/images/readme/file-transfer-dark.png" alt="The dual-pane transfer view: a local project folder on the left, the server's folder over SFTP on the right, and the Transfers panel below with an upload at 63 % and a finished download.">
  </picture>
</p>

### Power Tools

- **Plugin system** — Extend termiHub with installable plugins, managed from the Plugins sidebar. Install a plugin from a local `.termihub-plugin` file or from an HTTPS URL with its SHA-256 checksum (Settings → Plugins → Add a plugin → From file… / From URL…); every install still needs your review. A signed plugin index can be browsed there too (**Browse…**), but it has no entries yet. Includes **native (cdylib) backends** with an Ed25519 signature / trust model. Native plugins are off by default; each one runs out of process in an OS sandbox (`termihub-plugin-runner`) — see the plugin trust warning under [Security](#security)
- **Network diagnostics** — Built-in ping, traceroute, ping sweep, port check, DNS lookup, HTTP monitor, and Wake-on-LAN. Open them from the **Network tools** view, the command palette, or a connection's right-click **Network tools** menu; each run can export its results and is kept in a history (see [Network Tools](#network-tools))
- **Embedded servers** — Run local HTTP, FTP, and TFTP servers with lifecycle management for quick file serving and device provisioning. Manage them from the **Services** view in the Activity Bar, or share a folder from the file browser (**Share via …**). A server can run on this computer or on a remote agent (**Run on**); the choice is saved, and a server whose agent is offline, removed or too old is not started anywhere and its row says why
- **Automations** — Record what you type in a terminal or create an automation step by step, then run it with one click, on many terminals, on a trigger or on a schedule (see [Automations](#automations))

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/readme/services-light.png">
    <img src="docs/images/readme/services-dark.png" alt="The Services sidebar: SSH tunnels (a running database forward, a running remote forward and a stopped SOCKS proxy) and file servers (a running HTTP server and a stopped TFTP server), each with its state and the address to use.">
  </picture>
</p>

### Workspace and Windows

- **Multi-window** — Tear tabs out into separate native windows
- **Workspaces** — Save and restore named layouts of tabs, splits and connections
- **Tab groups** — Several sets of tabs and splits in one window, each with its own chip above the tab bar
- **Session auto-save and restore** — Reopen your previous sessions on launch, with a Recent Sessions list
- **Broadcast input** — Type once and mirror input across a group of terminals; save a selection as a named broadcast group (kept by saved connection, so it works again after a restart). Multi-line pastes to several terminals always ask first, naming the target count

### UI and Customization

- **VS Code-inspired layout** — Activity bar, sidebar, status bar with customizable positions
- **Themes** — Dark, Light, Solarized Dark, Solarized Light, and System (auto-detects OS preference) themes, plus your own custom themes built in the Theme Editor, theme import/export, and themes installed by plugins
- **Command palette** — Search and run any command (`Cmd+P` or `Cmd+Shift+P` on macOS, `Ctrl+Shift+P` on Windows/Linux)
- **Layout presets** — Default, Focus (no sidebar), and Zen (minimal UI) modes
- **Built-in editor** — Edit local and remote files with Monaco Editor (syntax highlighting, search, minimap)
- **Schema-driven settings** — Connection types declare their own settings; the UI renders them automatically

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/readme/command-palette-light.png">
    <img src="docs/images/readme/command-palette-dark.png" alt="The command palette over the workspace, listing saved connections with their types and saved workspaces.">
  </picture>
</p>

### Security

- **Credential storage** — Optional credential encryption via platform keychain (OS keychain), master password, or prompt-only mode
- **Auto-lock** — Configurable timeout for credential store locking
- **Backup & restore** — Back up all app data (connections, settings, themes, keyboard shortcuts, workspaces, automations, schedules, tunnels, embedded servers, network tools, trusted SSH host keys and RDP certificates, installed plugins, and optionally the encrypted credential vault) to one passphrase-protected file and restore it — per part, merged or replaced (Settings → Backup & restore)
- **Password backup** — Saved passwords are backed up with everything else in **Settings → Backup & restore** (Settings → Passwords → Back up saved passwords points there; in OS Keychain mode each backup that includes them is confirmed with Touch ID / Windows Hello). A password file an older termiHub exported with Export vault restores there too (**Restore passwords from an older export…**)
- **Unlock with Touch ID / Windows Hello** — Optionally unlock the master-password credential store with biometrics; the master password keeps working and is required to turn it on

> ⚠️ **Plugin trust warning.** termiHub can load **native plugins** (cdylib backends). They are **off by default** (Settings → Plugins → **Enable native plugins**), and each one loads only after you trust that exact build and the access it asks for. A native plugin never runs inside termiHub: it runs in its own `termihub-plugin-runner` process, confined by an OS sandbox (landlock, seccomp and namespaces on Linux; Seatbelt on macOS; a Less-Privileged AppContainer in a job object on Windows). In that sandbox it can read and write only its own data folder, cannot open sockets, start programs or reach devices, and gets network and file access only through termiHub's permission-checked bridge. If full isolation is unavailable (mostly an older Linux kernel without landlock), the plugin loads only after you accept reduced isolation for that build; there is no setting to turn the sandbox off. Plugins also carry an Ed25519 signature / trust status (`Untrusted` / `Tampered` / `Signed` / `Verified`). The sandbox raises the cost of an attack but does not protect against kernel or operating-system vulnerabilities, or against a plugin misleading you inside its own terminal (for example, asking for a password). **Only install plugins from publishers you trust.** Details: [SECURITY.md](SECURITY.md#native-plugin-sandbox) and [The plugin sandbox](docs/plugin-authoring.md#the-plugin-sandbox).

### Automations

- **One place** — The Automations view lists every automation, searchable by name, description and tag. Each row shows its name and description and says what starts it by itself (its hotkeys, triggers and next scheduled run), or what does not start it, and why (its triggers are off, or it waits for you and nobody would be there), in which terminal it runs and at which step, that it waits for you, that its last run failed, or why it cannot run. Run, always visible, types into the active terminal (Ctrl/Cmd+Enter on the selected row); a double-click or Enter opens the editor. Edit, Run on…, Schedule…, Recent runs, Duplicate, Export and Delete are in the row's menu (the … button or a right-click)
- **Record what you type** — **Record automation** (the Automations view, the terminal's … menu, the command palette or a shortcut) records the keys, pastes and dropped paths of one terminal with their timing, until you click its Stop recording chip. Stopping offers a new automation or adding to one you have; closing that dialog keeps the recording. What you type at a password prompt is left out unless you choose to store it unencrypted; the automation then waits there until you have typed it yourself and press **Continue**, which is only offered while that terminal shows, and ends if you do not within 5 minutes
- **Typed keystrokes** — Or write the keys by hand (Enter adds `⏎`; other keys via `\t` Tab, `\e` Esc, `\xHH`) and choose the typing speed: as recorded, the same delay everywhere, or no delay
- **Step by step** — Named, ordered steps in one editor; **Record steps** there types the next step in a terminal you choose
- **Step types** — _Type keys_, _Run command_, _Run script_ (stream a multi-line script), _Run automation_ (run another one in the same terminal), _Wait_, _Wait for you_ (stop until you press Continue, e.g. to type a password), _Run local process_ (run a program on this computer — see the security callout below), plus three control-flow steps:
  - _Condition_ — compare two values (`eq`, `ne`, `gt`, `lt`, `gte`, `lte`, `contains`; numeric when both sides are numbers) and run the _then_ steps or the optional _else_ steps. Operands can use `${parameter}` references
  - _Loop_ — repeat a body of steps a fixed number of times or while a condition holds; the body sees the 0-based `${iteration}`. A loop runs at most 1000 iterations: a longer count is clamped, and a while-loop that reaches the cap fails the run instead of spinning forever
  - _Wait for output_ — pause until the terminal prints matching text (a plain substring by default, or a regular expression), matched against the ANSI-stripped output that arrives after the step starts. It times out after 30 s by default (at most 10 minutes) and a timeout fails the step
  - Conditionals and loops nest up to 10 levels deep
- **Triggers** — Every automation can be run by hand: from the Automations view, the command palette (which also finds it as "run macro" or "run workflow") or the terminal's … menu. It can also carry any number of triggers, and one switch (Triggers on / Triggers off) turns all of them off, hotkeys included; it can still be run by hand and by a schedule:
  - _Hotkey_ — a single key combination (no chords) that runs it on the active terminal. An app shortcut bound to the same keys takes precedence
  - _On-connect_ — run it automatically, once per session, when a session for one of the chosen saved connections opens
  - _On-disconnect_ — run it once when a terminal session for one of the chosen saved connections ends. Choose which endings count: unexpected drops only (the default: a lost connection or a non-zero exit), user closes only (closing the tab, killing the session, or a clean logout), or any disconnect. The session is already gone, so the run has no terminal: steps that send to the session fail. Use _Run local process_ and _Wait_ steps
  - _On-output-match_ — run it in the terminal whose output matches a pattern: plain text by default, or a regular expression. Only sessions of the chosen saved connections are watched, and the pattern is matched against the visible text (colors and other escape codes removed). A pattern is at most 256 characters, and regexes with nested quantifiers such as `(a+)+` or with backreferences are rejected, because they can make matching very slow. Each trigger waits a cooldown between runs (10 s by default, 1 s to 24 h) and runs at most a set number of times per session (5 by default, up to 100)
  - Automatic triggers (on-disconnect and on-output-match) never prompt and never interrupt a run in progress: parameters use their defaults, a local program must already be on the allowlist, and a trigger that fires while another automation is running is skipped. Time-based runs are not a trigger: they are set up separately under **Schedules** (below)
- **Error handling** — Per step, retry a failing step (up to 10 retries, fixed or exponential back-off) and/or mark it _continue on error_ so the run carries on past an expected failure; tolerated failures are shown in the run toast and history
- **Run on many terminals** — "Run on…" runs an automation on a chosen set of connected terminals (this split, if there is one, all terminals of the tab group, the current broadcast set or a saved broadcast group) after a confirmation that names every terminal with its machine, and what is typed, in parallel (up to 8 at a time, or one after another), with per-terminal progress, per-terminal or all-at-once Stop, and a per-terminal summary
- **Import and export** — One automation, with the ones it runs (its row's menu), or the whole library (**Settings → Import & migration**) as portable JSON; files exported by the earlier Macros and Workflows views import too. Imported automations arrive with their triggers off, and the result says per automation what was imported, left out, refused or switched off; one that was imported in part says so on its row until you have saved it once
- **History** — One list of every run, and of every scheduled time at which nothing ran: how it ended, when and where; an opened one names the step that failed, why, what to do, and who or what started it
- **Schedules** — Run an automation every N minutes, daily, or on chosen weekdays at a local time (DST-aware) on chosen saved connections or a broadcast group, while termiHub is open. Schedules are saved off, or with **Save and switch on…**; the first time one is switched on you confirm the target hosts and what is typed there, the status bar shows how many are active, and one button pauses them all. The **Schedules** section of the Automations view, which the status-bar indicator and **Settings → Automation → Schedules** open, lists every schedule and lets you create, edit and delete one, turn one off, or pause them all. A scheduled run only types into terminals that are already connected, never prompts, never overlaps its previous run, and is recorded in the run history as `scheduled`; runs missed while termiHub was closed or the computer slept are skipped (or made up once, per schedule), and the History says what to do

> ⚠️ **_Run local process_ runs on your LOCAL machine.** Every other step type works through the terminal session: it sends text into it (i.e. runs on the remote host when you are connected), reads its output, or only controls the run. _Run local process_ instead launches a program on the computer running termiHub. It is **off by default** and stays inert until you explicitly opt in under **Settings → Automation → Local programs**, and each program must be authorized via a per-program allowlist / per-run confirmation. Arguments are passed as a discrete list (no shell interpretation). This is a power-user orchestration capability — safe to ignore entirely if you don't use it. Imported automations are **never** auto-authorized.
>
> This step is the one part of Automations that is **experimental**: it is offered, and an automation that can reach it runs, only while **Settings → General → Allow experimental features** is on. Design reference: [`docs/concepts/implemented/automations.html`](docs/concepts/implemented/automations.html).

### Platform Support

- **Cross-platform** — Windows, Linux, and macOS
- **Shared core** — `termihub-core` Rust library shared between desktop and remote agent

## Usage Guide

### Interface Overview

termiHub uses a VS Code-inspired three-column layout:

```text
┌──────────┬────────────────┬──────────────────────────────────────────┐
│ Activity │    Sidebar     │           Terminal View                  │
│   Bar    │                │  ┌──────┬──────┬──────┐                 │
│  [Con]   │  the view      │  │ Tab1 │ Tab2 │ Tab3 │                 │
│  [File]  │  selected in   │  ├──────┴──────┴──────┤                 │
│  [Rcnt]  │  the Activity  │  │                    │                 │
│  [Wksp]  │  Bar           │  │  Terminal Content  │                 │
│  [Auto]  │                │  │                    │                 │
│  [Plug]  │                │  │                    │                 │
│  [Logs]  │                │  └────────────────────┘                 │
│  [Gear]  │                │  Status Bar                             │
└──────────┴────────────────┴──────────────────────────────────────────┘
```

- **Activity Bar** — The narrow left column with icon buttons for the sidebar views: Connections, File browser, Recent sessions, Workspaces, Automations, Services (SSH tunnels and file servers), Network tools and Plugins. At the bottom, the **Log Viewer** button opens the live log, and the gear menu holds Settings, Keyboard shortcuts, Customize layout, Open connections, connection import/export, Updates, **Export diagnostics…** and About. Click an active icon to toggle the sidebar; right-click the bar to hide or show views.
- **Sidebar** — Shows the view selected in the Activity Bar.
- **Terminal View** — The main area with a tab bar, terminal content, toolbar (New terminal, Split, Close panel), and status bar.

### Managing Connections

1. Click **Connections** in the Activity Bar, then **New** → **New connection**
2. Fill in Name, Folder, Type (Local shell / SSH / Serial / Telnet / Docker / WSL / FTP / remote agent, plus RDP / VNC when experimental features are enabled), and type-specific settings
3. Click **Save**

**Right-click** a connection for: Connect, **Browse files** and **Open transfer view** (for a type that has a file system; see [Files](#files)), **Network tools** (Ping, Traceroute, DNS lookup, Port check on the connection's host; for a connection with a host), **New tunnel…** (SSH; opens the tunnel editor with this connection chosen), Edit, Duplicate, Copy, Move, Delete. **Double-click** to connect immediately.

**Folders** — Create folders via the toolbar icon. Drag and drop connections between folders. Deleting a folder moves children to the parent.

**Import & Export** — Imports are one-time steps, so they all live on **Settings → Import & migration**: import hosts from your `~/.ssh/config`, onboard hosts from a CSV / host inventory, import or export connections as a JSON file, and migrate from **MobaXterm** or **PuTTY** (described in [Importing from MobaXterm](#importing-from-mobaxterm) and [Importing from PuTTY](#importing-from-putty) below). The **Import connections…** icon in the Connections header opens that page. To move all app data to a new machine, use **Settings → Backup & restore**. In the connection editor, **Fill from ~/.ssh/config…** fills in the SSH connection you are editing from one host of your OpenSSH config.

**External connection files** — Load shared connection configs from external JSON files (e.g., from a git repo). Add them in Settings > External connection files. External connections appear read-only with a git-folder icon.

**Environment Variable Placeholders** — Use `${VAR}` syntax in any connection field to substitute environment variables at connect time (e.g., `${HOME}/.ssh/id_rsa`). Unknown variables expand to an empty string. A leading `~` is also expanded to the user's home directory.

#### Importing from MobaXterm

The import lives under **Settings → Import & migration**. It always shows a preview first and creates nothing until you click **Import**.

- **Finding the file** — The settings page tells you whether it found your MobaXterm configuration (on Windows: `%APPDATA%\MobaXterm\MobaXterm.ini` for the installed edition, or a `MobaXterm` folder in your Documents). **Import from MobaXterm…** opens a preview of it right away. On any OS — and for the portable edition, whose `MobaXterm.ini` sits next to its `.exe` — click **Choose file…** and pick a `MobaXterm.ini` or an exported `.mxtsessions` file (MobaXterm: right-click **User sessions** → **Export all sessions to file**). Files in UTF-8 or MobaXterm's Windows-1252 encoding are both read.
- **Sessions** — SSH (host, port, user, private key), Telnet, Serial, RDP, VNC, FTP, SFTP (imported as SSH), local shell and WSL sessions are importable; anything else (Browser, Mosh, XDMCP, Rsh, File, S3) is listed as **Not imported** with the reason. MobaXterm's folder tree is recreated under the target folder you pick, existing folders with the same name are reused, and names that already exist get a "(2)" suffix. Path placeholders in key paths (`_ProfileDir_`, `_MyDocuments_`, `_CurrentDrive_`, …) are resolved for this computer.
- **Gateways** — SSH gateways become the SSH connection's jump-host chain; a single VNC or RDP SSH gateway becomes that connection's SSH tunnel.
- **Login command** — An SSH session's "Execute command" becomes the connection's **Initial command**, run once after connecting.
- **Proxy** — An SSH session's SOCKS4, SOCKS5 or HTTP proxy becomes the connection's **Proxy** settings (type, host, port and user); a VNC session's becomes its SSH tunnel's proxy when the session has a single SSH gateway, and the VNC connection's own **Proxy** settings when it has none. Enter the proxy password after import.
- **Host keys (opt-in)** — The SSH host keys MobaXterm has accepted are listed with their fingerprints. They are trusted only if you tick **Also import N trusted host keys**; a key is never imported when termiHub (or your `~/.ssh/known_hosts`) already trusts a different key for that host.
- **Appearance** — A session whose font, font size or cursor style differs from MobaXterm's defaults keeps it as a per-connection terminal option (point sizes are converted to termiHub's pixel sizes); sessions at the defaults keep following termiHub's global appearance settings. Telnet sessions also keep their terminal type.
- **Logging and scrollback** — A session with MobaXterm's **Log terminal output** turned on gets termiHub's **Log session output** option, so it is logged on connect. termiHub always writes these logs to its own log folder; a MobaXterm log folder is shown as a note, never used. A custom scrollback size (MobaXterm's expert terminal settings) becomes the connection's scrollback buffer, limited to termiHub's 100–1 000 000 lines; MobaXterm's 360 000-line default keeps termiHub's global setting.
- **Global appearance (opt-in)** — MobaXterm's global colours, terminal font and cursor are offered in two separate checkboxes, both off by default. **Create the theme "MobaXterm" from MobaXterm's colours and use it** adds a new custom theme (terminal background, text, cursor and the 16 ANSI colours; everything else comes from termiHub's dark or light theme) — an existing theme is never replaced, a taken name gets a "(2)" suffix. **Use MobaXterm's terminal font and cursor** lists each change as before → after (font, font size in pixels, cursor style, blink) and applies only those. MobaXterm does not document these settings; termiHub follows the layout used by public MobaXterm colour-scheme collections, and values it cannot read are listed as notes.
- **Preview notes** — Settings termiHub has no counterpart for stay a note under the session, never applied silently: a VNC proxy behind a chain of several SSH gateways or another kind of proxy (Telnet, local or SSH proxy command), an RD Gateway, a multi-hop VNC or RDP gateway, a non-UTF-8 character set, custom session colours, a fixed terminal size, or a terminal type other than xterm on SSH and local sessions. Check serial line settings after import.
- **Passwords are never imported.** MobaXterm keeps them in its own encrypted vault (in the Windows registry), which termiHub does not read — you are asked for the password on first connect.

#### Importing from PuTTY

**Settings → Import & migration → Import from PuTTY…** brings in PuTTY's saved sessions. Like the MobaXterm import, it shows a preview first and creates nothing until you click **Import**.

- **Finding the sessions** — On Windows, termiHub reads PuTTY's saved sessions from the registry (`HKEY_CURRENT_USER\Software\SimonTatham\PuTTY`). When it finds some, the settings page says "Found 14 PuTTY sessions on this computer." and lists PuTTY first. To move from another computer or OS, export that key on the old Windows machine (Registry Editor → right-click **PuTTY** → **Export**, or `regedit /e putty.reg HKEY_CURRENT_USER\Software\SimonTatham\PuTTY`) and pick the `.reg` file with **Choose file…**. The file is read on every OS.
- **Sessions** — SSH (host, port, user, private key file — `.ppk` keys work as they are), Telnet and Serial (line, speed, data bits, stop bits, parity, flow control) sessions are importable; Raw, Rlogin and SUPDUP sessions are listed as **Not imported** with the reason. PuTTY has no folders, so every session goes into the target folder you pick; names that already exist get a "(2)" suffix. A host name written as `user@host` is split into user and host.
- **Proxy and jump host** — A SOCKS4, SOCKS5 or HTTP proxy becomes the SSH connection's **Proxy** settings (enter the proxy password after import). PuTTY's **SSH** proxy becomes a one-hop jump host; when it names another saved session, that session's host, port, user and key are used, as in PuTTY. Telnet and local-command proxies, a remote command and port forwardings stay a note under the session.
- **Host keys (opt-in)** — The SSH host keys PuTTY has accepted are listed with their fingerprints and trusted only if you tick **Also import N trusted host keys**, with the same checks as the MobaXterm import.
- **Passwords are never imported.** PuTTY does not save session passwords, and termiHub never reads the proxy password PuTTY can store.

### Connection Types

- **Local shell** — Opens a local terminal using an auto-detected shell (zsh, bash, sh on macOS/Linux; PowerShell, cmd, Git Bash on Windows). Select the shell in the connection editor. A connection's **Initial command** is typed once the shell waits at its prompt, never into a question an rc file asks during startup. bash and zsh from 5.1 announce their prompt by turning bracketed paste on; if you turned it off (`unset zle_bracketed_paste`, `set enable-bracketed-paste off`), the tab shows "Waiting for the shell prompt — initial command not sent yet" after about 10 seconds. Choose **Send now** to type the command at once, or **Hide** the notice to leave it unsent. termiHub never sends it on its own; the notice goes away by itself if the prompt appears and the command goes out. With **Command marks** on, the shell-integration setup waits for the same prompt, and the initial command waits for the marks it brings: the notice then reads "command marks and initial command not sent yet" (or "command marks not set up yet" without an initial command), and **Send now** types the setup, then the command. Older bash / zsh (before 5.1, such as macOS's `/bin/bash` 3.2) never type the setup blind either: if the startup files take longer than about 10 seconds, the same notice appears, and the setup still goes in by itself once the prompt shows.
- **SSH** — Remote terminal via SSH. See [SSH Configuration](#ssh-configuration) below for authentication, jump hosts, X11 forwarding, and SFTP details.
- **Telnet** — Remote terminal via Telnet protocol. Configure host and port (default: 23). See [Telnet](#telnet) below for window size, terminal type, and auto-login.
- **Serial** — Connect to serial devices (USB-to-serial adapters, IoT, networking equipment). Configure port, baud rate, data/stop bits, parity, and flow control. Resizing the tab does not tell the device the new size (serial has no channel for it). See [Serial Port Setup](#serial-port-setup) below for platform-specific instructions and [Terminal Size](#terminal-size).
- **Docker** — Choose how the connection gets its container:
  - **New container** (default) — pull the image, start a fresh container, and remove it on disconnect (unless turned off).
  - **Existing (running) container** — open a shell in a container you already started. Pick it from the list of the runtime's containers (grouped by Compose project) or type its name or ID. It is never stopped or removed.
  - **Compose service** — name a Docker Compose service as `project/service` (pick it from the list or type it). At connect time termiHub finds the service's running container by its Compose labels, so `docker compose up --force-recreate` or a scale change that renames the container does not break the connection. If the service runs several replicas, the running one with the lowest replica number (`com.docker.compose.container-number`) is used. If none is running, the connection fails with a "not found" error. This works for local and agent-hosted connections.
- **WSL** — Open a session in a Windows Subsystem for Linux distribution (Windows only).
- **FTP / FTPS** — File-transfer connection with a managed transfer queue.
- **Remote Desktop (RDP / VNC)** — Graphical remote-desktop session. Experimental; enable **Settings → General → Allow experimental features** to use it. VNC carries no audio (RFB has no standard audio channel); use RDP if you need the remote session's sound. Both can reach a server behind a bastion through their **SSH Tunnel** group (SSH host, port, username, and password, key file or ssh-agent authentication): termiHub opens an SSH local forward for the session, checks the SSH host key like any SSH connection's, keeps the SSH password in the credential store, and closes the tunnel with the session. The SSH connection can itself go through a SOCKS4, SOCKS5 or HTTP proxy (the group's Proxy rows); the proxy password is kept in the credential store too. Without the tunnel, a VNC or RDP connection can reach its server directly through a SOCKS4, SOCKS5 or HTTP proxy (its collapsed **Proxy** group, shown only with the tunnel off); the proxy password is kept in the credential store and asked for at connect time when a Proxy User is set. A proxy cannot be combined with connecting through an agent. For RDP, termiHub dials the tunnel or proxy itself and hands the RDP sidecar a local port: NLA and TLS still name the real server, and neither the SSH nor the proxy credentials ever reach the sidecar. An RDP server behind a connection broker or load balancer (a Windows RDS farm) works too: when the server redirects the connection, termiHub follows it to the server it names, up to three hops. The new server's certificate is checked before anything is sent to it, and you are asked about an unknown or changed one just as on a first connect. A redirect loop, a fourth redirect, or a redirect on a connection that runs through an SSH tunnel, proxy or agent ends the session with a message naming the server.
- **Remote agent** — Attach to a `termihub-agent` for background sessions on a headless server. The agent hosts a subset of the connection types; see [Connection Types on a Remote Agent](#connection-types-on-a-remote-agent).

### Connection Types on a Remote Agent

A connection you create **on a remote agent** runs on the agent's host, not on your computer: a local shell is a shell on the server, a serial connection uses a port plugged into the server, and so on. The agent hosts fewer connection types than the desktop. The connection editor offers the types the connected agent reports, plus Remote Desktop (RDP / VNC), which the agent carries through a tunnel.

| Connection type            | Desktop            | Remote agent              | On the agent, survives an agent restart |
| -------------------------- | ------------------ | ------------------------- | --------------------------------------- |
| Local shell                | Yes                | Yes (shell on the server) | Yes                                     |
| SSH                        | Yes                | Yes (from the server)     | Yes                                     |
| Serial                     | Yes                | Yes (server's ports)      | Yes                                     |
| Telnet                     | Yes                | Yes (from the server)     | No                                      |
| Docker                     | Yes                | Yes (server's Docker)     | Yes                                     |
| WSL                        | Windows only       | Windows agents only       | Yes                                     |
| FTP / FTPS                 | Yes                | Yes                       | No                                      |
| Remote Desktop (RDP / VNC) | Yes (experimental) | Yes, via a tunnel         | —                                       |
| Plugin connection types    | Yes                | **No**                    | —                                       |

- **RDP / VNC via a tunnel:** the remote-desktop session still runs on your computer. Only its network connection goes through the agent, so the RDP / VNC server must be reachable **from the agent host** (enter its host and port as the agent sees them). The session ends with its tab and cannot outlive a restart. With Auto-Reconnect on, a session that loses the agent reconnects through the tunnel once the agent is back. The RDP / VNC SSH Tunnel option is not available under an agent. The RDP / VNC password is never stored on the agent host: it is kept in this computer's credential store (with "Save password" on) or asked for when you connect.
- **Why no plugin types on the agent:** the agent does not load plugins.
- **Survives an agent restart:** most agent sessions run in a separate session process on the server, so they keep running if the agent itself restarts. Telnet and FTP sessions run inside the agent and end when it restarts.

### VNC File Transfer

VNC itself has no portable file transfer (the RFB clipboard's file format was never defined, and
the vendor extensions only work between one vendor's own viewer and server). termiHub instead
moves files over the side channel the VNC connection already has:

- **SSH tunnel** — when the connection uses its **SSH tunnel** group, files travel over SFTP on
  the tunnel's own SSH session. There is no second login, and the host key was already checked
  when the tunnel connected. Files land on the **SSH host**.
- **Agent** — when the connection is hosted under a remote agent, files go through the agent's
  file service and land on the **agent host**.
- **Linked SSH connection** — a direct VNC connection (no SSH tunnel, no agent) can name a saved
  SSH connection under **File transfer → File transfer via**. termiHub then opens that
  connection's own SSH session — its saved password or key, its jump hosts, and the usual
  host-key check — and moves files over SFTP on it. Files land on **that connection's host**.
  The picker preselects an SSH connection on the VNC host, and warns when the hosts differ. If
  no password or key passphrase is saved for it, termiHub asks for it the first time you open
  **Files**, drop files or click **Retry** (with **Save password**, as when connecting) and keeps
  it for that VNC session. If the SSH connection is deleted, file transfer is unavailable until
  you pick another one.
- **Direct connection** — a VNC connection with none of these has no file transfer.

Precedence when more than one applies: agent, then SSH tunnel, then the linked SSH connection.

Turn it on per connection with **File transfer → Allow file transfer over the side channel**
(off by default) and optionally set a **Default folder** (empty means `~/Desktop` when it
exists, else your home folder). View-only sessions never transfer files.

In a session, drag files or folders from your desktop onto the VNC screen: the overlay names the
exact folder and host the files go to before you drop. Or use the toolbar's **Files** button
(**Upload files…**, or **Upload to folder…** to pick another folder for this session). Uploads
appear in the Transfers queue with progress and can be cancelled; closing the session cancels
them. Folders upload recursively, symbolic links are skipped, and a name clash keeps both files
(`notes (1).md`) — nothing is overwritten. If the SSH host is not the desktop host (for example a
bastion, or a linked SSH connection on another machine), every label names the SSH host, because
that is where the files go. When the SSH server
refuses SFTP, the Files button shows a warning dot and VNC keeps running.

To fetch files back, use **Files → Browse remote files**: the regular File Browser opens on the
same SSH or agent host, at the upload folder, with a line at the top naming the account, host and
carrier. Download works as in any File Browser: you pick the local folder, the file runs in the
Transfers queue, and remote names are sanitised before they touch your disk. **Upload to folder…**
lets you browse that host's folders instead of typing a path, and the upload summary's **Reveal**
opens the browser at the destination. The browser closes with the session; view-only sessions
have no entry point.

### Terminal Tabs

Open terminals appear as tabs with type-specific icons and optional colored borders. Actions:

- **Click** to switch, **drag** to reorder or move between panels
- **Right-click** a tab for: Save to file, Copy all, Clear terminal, Horizontal scrolling, Set color
- **Right-click** inside a terminal for: Copy selection, Paste, Select all, Find…, Copy all, Save
  to file…, Clear terminal, Split right, Split down, Rename…, Set color…, Horizontal scrolling. Each
  item shows its keyboard shortcut, including any you rebound.

Each connection also has terminal options: **horizontal scrolling** and **tab color**, configurable in the editor or via the tab context menu.

### Inline Images

The terminal renders images that programs send inline, using
[`@xterm/addon-image`](https://github.com/xtermjs/xterm.js/tree/master/addons/addon-image):

- **SIXEL** (DCS sixel) — e.g. `img2sixel`, `chafa -f sixel`, `lsix`, matplotlib's sixel backend
- **iTerm2 inline image protocol** (`OSC 1337 ; File=…`) — e.g. `imgcat`

Toggle it under **Settings > Terminal > Inline images** (on by default; applies live). Because
the shell (or a remote host) controls what is sent, each terminal enforces memory caps:

| Limit                        | Value                  |
| ---------------------------- | ---------------------- |
| Pixels per image             | 2048 × 2048 (≈4.2 MP)  |
| Image memory per terminal    | 32 MB (oldest evicted) |
| Raw SIXEL sequence size      | 8 MB                   |
| Raw iTerm2 IIP sequence size | 8 MB                   |

An image over a cap is dropped without affecting the text; an evicted image leaves a
placeholder. Images are not part of the preserved scrollback — after a reconnect the text is
replayed but earlier images are gone. The Kitty graphics protocol is not supported.

### Split Views

Split the terminal area into multiple panels:

- Click the **Split** button in the toolbar, or **drag a tab** to the edge of a panel
- **Drag the divider** to resize panels
- **Close panel** (X) removes a panel and moves its tabs to an adjacent one
- Splits can be nested (horizontal within vertical and vice versa)
- Drag tabs between panels or to panel edges to create new splits

### Files

termiHub works with files on this computer and on your servers (SSH/SFTP, FTP/FTPS, Docker containers, WSL and connections on a remote agent):

- **The File browser** (Activity Bar) **follows the active tab**: it lists the files of the session in front, and opens in the folder the shell is in when the shell reports it. With nothing open it offers **New terminal**, **Browse this computer** (no shell needed) and your most recent connections that have a file system.
- **From a saved connection:** right-click it and choose **Browse files**, which connects if it is not open yet and shows the File browser on it. In the command palette, **Browse files on…** lets you pick the connection.
- **The transfer view** puts this computer and a server side by side to copy files both ways. Open it from a connection's **Open transfer view**, the File browser's ⋯ menu, or **Open transfer view…** in the command palette.
- **Transfers** — uploads and downloads run in the background and are listed in the docked **Transfers** panel, where you can pause, resume, cancel or retry them. Open it with **Show transfers** in the palette or the count in the status bar.
- **Bookmarks** keep the folders you visit often, per server (⋯ ▸ **Bookmarks**).
- **Editing:** double-click a file to edit it in the [built-in editor](#built-in-editor), remote files included; saving writes it back to the server. Right-click a remote file or folder to rename, delete, change its permissions or owner, or open it in VS Code.

The sidebar file browser operates in different modes based on the active tab:

| Active Tab           | Mode      | Description                                                      |
| -------------------- | --------- | ---------------------------------------------------------------- |
| Local shell          | Local     | Browses the local filesystem                                     |
| WSL                  | Local     | Browses the distribution's files through `\\wsl$\<distribution>` |
| SSH                  | SFTP      | Browses the remote server                                        |
| Docker               | Container | Browses the container's filesystem                               |
| FTP / FTPS           | FTP       | Browses the FTP server                                           |
| Remote agent session | Agent     | Browses the agent host, for connection types that support it     |
| Serial / Telnet      | None      | File browser unavailable                                         |
| Editor               | —         | Follows the file's origin (local or remote)                      |
| Settings             | None      | File browser unavailable                                         |

**Toolbar:** Up (parent dir), Refresh, Upload (SFTP), New File, New Folder, Disconnect (SFTP).

**Context menu:** Files — Edit, Open in VS Code, Download (SFTP), Rename, Delete. Directories — Open, Rename, Delete.

**Drag-and-drop upload:** In SFTP mode, drag files from your OS file manager onto the browser to upload.

### Built-in Editor

Double-click a file in the file browser (or right-click > Edit) to open it in a Monaco-powered editor tab:

- Syntax highlighting with automatic language detection
- Search and replace (Ctrl+F / Ctrl+H)
- Save with Ctrl+S / Cmd+S, unsaved changes shown as a red dot
- Status bar shows cursor position, language, EOL type, tab size, and encoding

### Network Tools

termiHub has built-in **Ping**, **Traceroute**, **Ping sweep**, **Port check**, **DNS lookup**, **HTTP monitor**, **Wake-on-LAN** and **Open ports**. Each tool opens in a tab of its own; once it runs, the tab is named after its target (`Ping: db1`, `Port check: 10.0.0.0/24`). Open a tool from:

- **The Network tools view** in the Activity Bar — its quick actions open each tool empty, and it lists your HTTP monitors and this computer's open ports
- **The command palette** — type the tool's name, or another name for it (`nslookup`, `dig`, `tracert`, `mtr`, `scan ports`)
- **A connection's right-click menu** — **Network tools** ▸ Ping, Traceroute, DNS lookup or Port check opens the tool filled in with the connection's host (Port check also with its port)
- **A connection saved on a remote agent** — the same **Network tools** menu, and the tool then runs on that agent, where the connection connects from
- **A failed connect** — when a host is unreachable or its name does not resolve, the error offers **Ping host** or **Look up host** as the next step
- **A result row** — right-click a found host or an open port to ping it, check its ports, or start a new SSH or Telnet connection to it

Below each tool's heading, **Run on** picks where it runs: this computer or a connected remote agent, so you can test the network from the agent's side. Each result list can be copied or exported (**Export**), and finished runs are kept in the tool's **History** (stored only on this computer), where you can view, re-run or export them. Turn it off with the **Record network tool history** setting.

### Keyboard Shortcuts

The most-used default shortcuts:

| Action                         | macOS                         | Windows / Linux                     |
| ------------------------------ | ----------------------------- | ----------------------------------- |
| New local terminal             | `` Cmd+Shift+` ``             | `` Ctrl+Shift+` ``                  |
| Close active tab               | `Cmd+W`                       | `Ctrl+Shift+W`                      |
| Next / previous tab            | `Ctrl+Tab` / `Ctrl+Shift+Tab` | `Ctrl+Tab` / `Ctrl+Shift+Tab`       |
| Reopen closed tab              | `Ctrl+Cmd+T`                  | `Alt+Shift+T`                       |
| Command palette                | `Cmd+P` / `Cmd+Shift+P`       | `Ctrl+Shift+P`                      |
| Find in terminal               | `Cmd+F`                       | `Ctrl+Shift+F`                      |
| Jump to previous / next prompt | `Cmd+Up` / `Cmd+Down`         | `Ctrl+Shift+Up` / `Ctrl+Shift+Down` |
| Split right / split down       | `Cmd+\` / `Cmd+Shift+\`       | `Alt+Shift+\` / `Alt+Shift+-`       |
| Toggle sidebar                 | `Cmd+B`                       | `Ctrl+Shift+B`                      |
| Open settings                  | `Cmd+,`                       | `Ctrl+,`                            |
| Show all keyboard shortcuts    | `Cmd+K` `Cmd+S`               | `Ctrl+F1`                           |
| … outside a terminal           | `F1`                          | `F1`                                |
| Save file (in editor)          | `Cmd+S`                       | `Ctrl+S`                            |

Windows/Linux defaults use `Ctrl+Shift` or `Alt+Shift` so that common shell keys such as `Ctrl+W` and `Ctrl+B` still reach the terminal. Bare function keys such as `F1` and `F6` go to the program running in a focused terminal (htop, mc, nano, …); their `Ctrl` / `Cmd` variants work there too. Every shortcut can be rebound under **Settings → Keyboard → Keyboard shortcuts**. See [Keyboard Shortcuts & Conflict Avoidance](docs/keyboard-shortcuts.md) for the reasoning and the prompt-navigation and focus keys.

### Settings

Click the **gear icon** > **Settings** to open the settings tab. termiHub stores configuration in a platform-specific directory. Override with the `TERMIHUB_CONFIG_DIR` environment variable:

```bash
TERMIHUB_CONFIG_DIR=./my-project/termihub-config pnpm tauri dev
```

The **Schedules** section of the Automations view shows every scheduled automation run with its rule, target hosts, next run and last result. Turn a schedule off or on, pause all schedules with one button, edit or delete a schedule. **Settings → Automation → Schedules** says how many there are and opens that list, also when the Automations view is hidden from the activity bar.

### Tips and Tricks

- **Quick connect** — Double-click any connection to open it immediately
- **Organize by project** — Use folders to group connections by project or environment
- **Color-code tabs** — Assign colors to distinguish production, staging, and dev
- **Share configs** — Use external connection files in a git repo for team-wide connection lists
- **Env var placeholders** — Use `${VAR}` so shared configs work across machines
- **Split for comparison** — Split the view to compare output from two sessions side by side
- **Auto-SFTP** — The file browser auto-connects to SFTP when you click an SSH tab

---

## Logs and Troubleshooting

When something misbehaves, termiHub keeps two kinds of logs to help you diagnose it or file a useful bug report.

### Reporting a problem: Export Diagnostics

To attach logs to a bug report, use the gear menu at the bottom of the Activity Bar → **Export diagnostics…**. It shows exactly which files it will include, then saves a zip wherever you choose: the recent application log files, local crash reports, and your app version, build and platform. Every file in it is **redacted** first: passwords, tokens, keys, host names, IP addresses, usernames and home directory paths are masked. Session transcripts, terminal content, connection settings and the credential store are never included. Nothing is uploaded; you decide whether to share the file.

### The in-app Log Viewer

Click the **Log viewer** icon (the text-file icon at the bottom of the Activity Bar) to open a live log tab. From there you can:

- **Filter** by level (Error / Warning / Info / Debug) and **search** the messages.
- **Copy** a single entry or all visible entries to the clipboard.
- **Save to file** to export the visible entries. Copied and saved entries have passwords, tokens and keys masked, but unlike the diagnostics bundle they keep host names, usernames and paths.

The Log Viewer shows the most recent entries of the current session only; it is cleared when the app closes.

### The persistent log file

termiHub also writes a durable, size-capped log file that survives restarts and crashes. **Export diagnostics** includes a redacted copy of it. The raw file itself is **not redacted**: it can contain host names, usernames and file paths, so review it before sharing it and prefer the diagnostics bundle for bug reports. It lives in your platform's conventional location:

| Platform | Log file                                            |
| -------- | --------------------------------------------------- |
| macOS    | `~/Library/Logs/com.termihub.app/termihub.log`      |
| Windows  | `%LOCALAPPDATA%\com.termihub.app\logs\termihub.log` |
| Linux    | `~/.local/share/com.termihub.app/logs/termihub.log` |

In portable mode (a `portable.marker` file or `data/` folder next to the executable; for the Linux AppImage next to the `.AppImage` file, on macOS next to `termiHub.app`) the log lives in the portable folder instead, at `data/logs/termihub.log`. Session transcripts and crash reports beside it follow the same rule. Setting the `TERMIHUB_LOG_DIR` environment variable before launch overrides both locations.

The rest of what termiHub writes on its own follows portable mode too: caches (downloaded agent binaries, plugin downloads, drag-out staging) go to `data/cache/`, the web view's data to `data/webview/` (Windows and Linux), and temporary files (files opened in VS Code, X server cookies, RDP clipboard files) to `data/tmp/`, which is emptied at start and exit. On macOS the web view's data folder cannot be moved, so a portable copy keeps web view data in memory only. termiHub stores nothing there, so nothing is lost. macOS itself may still keep its own per-app state (such as saved window state) under `~/Library`, and actions you start that change the system on purpose (registering a shell integration or file-manager menu entry, storing a secret in the OS keychain) write where the OS expects them.

The file is rotated automatically and capped at roughly 15 MB total (the current file plus two archives named `termihub.1.log` / `termihub.2.log`), so it can never grow without bound. Passwords, key material, and terminal contents are never written to it.

The remote agent keeps its own logs on the host it runs on, in the `logs/` folder of its config directory (on Linux `~/.config/termihub-agent/logs/`, or under `$XDG_CONFIG_HOME` when set). Each agent process writes its own file, named `termihub-agent-<role>-<pid>.log`, and all agent log files together are capped at roughly 20 MB. `TERMIHUB_AGENT_FILE_LOG` raises the agent's file log level the same way `TERMIHUB_FILE_LOG` does for the app.

### Controlling how much is logged

By default the file records **Info** level and above — enough to be readable without drowning in per-keystroke noise. When you are chasing a bug, raise the detail:

- **In the app:** open **Settings → General → Diagnostics → Log file verbosity** and choose a level (Off, Error, Warning, Info, Debug, Trace). The change applies immediately and is remembered across restarts. Debug is usually the right level for a bug report; set it back to Info when you are done.
- **With an environment variable:** set `TERMIHUB_FILE_LOG` before launching to override the level at startup — e.g. `TERMIHUB_FILE_LOG=debug`. This wins over the in-app setting for that run. A support case that truly needs SSH internals can pass an explicit directive such as `TERMIHUB_FILE_LOG="debug,russh=debug"`; otherwise low-level SSH packet logging is kept out of the file even at Debug/Trace.

---

## Telnet

- **Window size** — termiHub offers NAWS (RFC 1073) on connect and reports the terminal size again after every resize, so full-screen programs (vim, htop, device menus) reflow with the window. Servers that refuse NAWS simply keep their own size.
- **Terminal type** — reported when the server asks (TERMINAL-TYPE, RFC 1091); it usually becomes `TERM` on the remote side. Defaults to `xterm-256color`; set it to e.g. `vt100` for older devices.
- **Echo and input mode** — termiHub accepts the server's ECHO (RFC 857) and SUPPRESS-GO-AHEAD (RFC 858) options, so the server echoes what you type without double echo. **Input mode** _Character_ (default) sends every keystroke immediately; _Line_ echoes and edits the line locally (Backspace, Ctrl+U) and sends it on Enter — for line-oriented devices that never echo. In line mode, while the server takes over echo (for example at a password prompt), keystrokes pass straight through.
- **Auto-login (optional, off by default)** — set **Login** to _Auto-login_ and enter a username and password. termiHub types the username when the output ends with a login prompt (default `login:`, `username:`, or `user name:`) and the password at the password prompt (default `password:`). Matching is case-insensitive; alternatives are separated with `|`. A device that asks only for a password gets the password at the first prompt. If a prompt does not appear within the prompt timeout (default 10 s), or the login prompt reappears after the username was sent (the login was rejected), auto-login stops and the session stays interactive — it never retries.
  - The password is kept in the credential store (keychain or master-password vault) when **Save password** is on and is never written to the connection file or logged. Leave it empty to be asked on connect.
  - **Telnet is unencrypted**: the username and password travel in cleartext and can be read by anyone on the network path. Only use auto-login on trusted networks and prefer SSH where the device supports it.
- **Auto-Reconnect (optional, off by default)** — switch on **Auto-reconnect** to have a dropped telnet connection retried in the same tab with a growing pause (up to 10 attempts, pauses of at most 30 s), with the same reconnect strip, countdown and **Stop reconnecting** as SSH. Each retry opens a fresh telnet session (and runs auto-login again when it is set up); the remote session is not preserved.

## SSH Configuration

### Authentication Methods

Pick the **Method** in the connection editor's Authentication group:

- **SSH key** (default) — Provide a path to your private key file. Recommended for frequent connections. termiHub asks for the key's passphrase when the key is encrypted.
- **Password** — termiHub asks for the password when you connect. With **Save credentials** on, the password is kept in the credential store (OS keychain or master-password vault) and used for later connects. Passwords are never stored in the configuration file.
- **SSH agent** — Use the keys loaded in your local SSH agent (`ssh-agent` via `SSH_AUTH_SOCK`, or the OpenSSH Authentication Agent on Windows).
- **Keyboard-interactive (OTP / 2FA)** — Answer the server's prompts (one-time codes, 2FA, PAM) in a dialog. termiHub also shows these prompts when a server asks for a second factor after key, agent or password authentication, or offers keyboard-interactive after refusing a password.

**SSH Agent Forwarding** — Turn on **Forward SSH agent** to make your local agent's keys available on the target (and through the jump-host chain), so onward SSH from that host works without copying private keys. It is off by default.

### Setting Up SSH Keys

Generate a key pair if you don't have one:

```bash
ssh-keygen -t ed25519 -C "your_email@example.com"
```

This creates `~/.ssh/id_ed25519` (private) and `~/.ssh/id_ed25519.pub` (public). You can also use RSA: `ssh-keygen -t rsa -b 4096`.

Install the public key on the server:

```bash
ssh-copy-id -i ~/.ssh/id_ed25519.pub user@hostname
```

In termiHub, set **Method** to **SSH key** and **Key path** to `~/.ssh/id_ed25519`.

### Platform-Specific Key Setup

**macOS** — Add your key to the SSH agent and Keychain:

```bash
ssh-add --apple-use-keychain ~/.ssh/id_ed25519
```

**Linux** — Start the SSH agent and add your key:

```bash
eval "$(ssh-agent -s)"
ssh-add ~/.ssh/id_ed25519
```

Ensure correct permissions: `chmod 700 ~/.ssh && chmod 600 ~/.ssh/id_ed25519`

**Windows** — Enable the OpenSSH Authentication Agent service in Services (`services.msc`), set it to Automatic, then:

```powershell
ssh-add $env:USERPROFILE\.ssh\id_ed25519
```

### X11 Forwarding

X11 forwarding lets you run graphical applications on a remote server and display them locally. Turn it on in the SSH connection editor's Advanced group (**X11 forwarding** toggle, on by default for new connections).

**Platform requirements:**

- **macOS** — Install [XQuartz](https://www.xquartz.org/) (`brew install --cask xquartz`), then log out and back in
- **Linux** — Install `xauth` (`sudo apt install xauth` on Ubuntu/Debian)
- **Windows** — Install [VcXsrv](https://sourceforge.net/projects/vcxsrv/); on first use termiHub can install it for you via winget (`marha.VcXsrv`) after a consent prompt, then manages the local X server automatically (forwarding over `127.0.0.1:6000`)

The SSH server must also have `X11Forwarding yes` in `/etc/ssh/sshd_config` and `xauth` installed.

### SFTP File Browser

When you click on an SSH terminal tab, the sidebar file browser auto-connects via SFTP. You can browse, upload, download, create, rename, and delete remote files. Edit remote files in the built-in Monaco editor — changes are saved back via SFTP.

### SSH Connection Settings

| Field                      | Description                                                                                 | Default |
| -------------------------- | ------------------------------------------------------------------------------------------- | ------- |
| Host                       | Server hostname or IP address                                                               | —       |
| Port                       | SSH port                                                                                    | 22      |
| Username                   | Remote username                                                                             | —       |
| Method                     | SSH key, Password, SSH agent, or Keyboard-interactive (OTP / 2FA)                           | SSH key |
| Key path                   | Path to private key (when using key auth)                                                   | —       |
| Save credentials           | Keep the password or key passphrase in the credential store                                 | Off     |
| X11 forwarding             | Forward remote GUI apps to local display                                                    | On      |
| Command marks (shell hook) | Type a small hook into the remote shell for command marks (OSC 133)                         | Off     |
| Forward SSH agent          | Make your local SSH agent's keys available on the target                                    | Off     |
| Initial command            | Command run once after the first connect (e.g. `tmux attach`); not re-run on auto-reconnect | —       |
| On-reconnect command       | Command run once after an automatic reconnect                                               | —       |
| Proxy type                 | Connect through a `socks5`, `socks4` (SOCKS4a for host names) or `http` (`CONNECT`) proxy   | None    |
| Proxy host / port          | Proxy address; an empty port means 1080 for SOCKS, 8080 for HTTP                            | —       |
| Proxy user / password      | Proxy credentials (SOCKS5 and HTTP; SOCKS4 sends only the user); password kept in the vault | —       |

With a proxy set, the host key is still checked against the SSH host, not the proxy. With jump hosts, only the connection to the first jump host goes through the proxy.

### SSH Troubleshooting

- **"Connection refused"** — Verify the SSH server is running (`systemctl status sshd`), check the port, test with `ssh -p 22 user@host`
- **"Authentication failed"** — Verify credentials; for key auth, ensure the public key is in `~/.ssh/authorized_keys` and the private key has `600` permissions
- **"Host key verification failed"** — Connect once with `ssh user@hostname` and accept the key
- **X11 not working** — Ensure the local X server is installed (XQuartz on macOS, `xauth` on Linux, VcXsrv on Windows) and the SSH server has `X11Forwarding yes`
- **SFTP fails** — Ensure `Subsystem sftp` is configured in `/etc/ssh/sshd_config`

---

## Serial Port Setup

### Platform Setup

**macOS** — Devices appear under `/dev/tty.*`:

| Device                | Path                       |
| --------------------- | -------------------------- |
| USB-to-serial adapter | `/dev/tty.usbserial-*`     |
| FTDI adapter          | `/dev/tty.usbserial-FTDI*` |
| CH340 adapter         | `/dev/tty.wchusbserial*`   |
| Arduino               | `/dev/tty.usbmodem*`       |

Most USB-to-serial adapters work out of the box. If not, download drivers from the chipset manufacturer (FTDI, CH340, CP210x). Run `ls /dev/tty.*` to list devices.

**Linux** — Devices appear under `/dev/ttyUSB*` or `/dev/ttyACM*`:

| Device                | Path           |
| --------------------- | -------------- |
| USB-to-serial adapter | `/dev/ttyUSB0` |
| Arduino / ACM device  | `/dev/ttyACM0` |
| Built-in serial port  | `/dev/ttyS0`   |

Add your user to the `dialout` group for serial port access:

```bash
sudo usermod -a -G dialout $USER
# Log out and back in for the change to take effect
```

**Windows** — Devices appear as COM ports (e.g., `COM3`). Find them in Device Manager > Ports (COM & LPT). Drivers are usually installed automatically via Windows Update.

### Configuration Parameters

| Parameter      | Options                                                   | Default | Description                                             |
| -------------- | --------------------------------------------------------- | ------- | ------------------------------------------------------- |
| Port           | Auto-detected or manual                                   | —       | Serial port path                                        |
| Baud rate      | 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600 | 9600    | Data transfer speed (bits/second)                       |
| Data bits      | 5, 6, 7, 8                                                | 8       | Number of data bits per frame                           |
| Stop bits      | 1, 2                                                      | 1       | Number of stop bits per frame                           |
| Parity         | None, Odd, Even                                           | None    | Error-checking method                                   |
| Flow control   | None, Hardware (RTS/CTS), Software (XON/XOFF)             | None    | Data flow regulation                                    |
| Auto-reconnect | On, Off                                                   | On      | Reopen the port after the device comes back (see below) |

**Common configurations:** Most embedded devices (Arduino, ESP32, STM32) use 115200/8/1/None/None. Legacy devices typically use 9600/8/1/None/None.

### Auto-Reconnect

When a serial port disappears — a USB adapter is unplugged or re-enumerates — the tab stays open and termiHub reopens the port when it comes back, like Tera Term's COM-port auto-reconnect. Auto-reconnect is **on by default** for serial connections; switch it off per connection.

- While the port is gone, the reconnect strip at the top of the tab shows the countdown and attempt number. termiHub checks for the port with a growing pause (up to 10 attempts, pauses of at most 30 s, about 3 minutes in all) and then shows **Connection failed** with **Retry**.
- Click **Stop reconnecting** on the strip to stop retrying. The tab then shows the manual reconnect prompt.
- The port is reopened with the saved line settings (baud rate, data bits, stop bits, parity, flow control).
- Only the port you configured is reopened. For a USB adapter, termiHub also remembers the USB identity of the adapter (vendor, product and serial number). A different adapter that shows up under the same name is not opened: termiHub keeps waiting for the original, and if it gives up, the **Connection failed** notice names the other device. If the same adapter comes back under a new name (for example `/dev/ttyUSB1` instead of `/dev/ttyUSB0`, or `COM7` instead of `COM3`) and it reports a serial number, termiHub follows it to the new name. This works on Linux, macOS and Windows. Two adapters of the same model without a serial number cannot be told apart. A port that is not a USB adapter is matched by its name only.
- A serial connection hosted on a remote agent reconnects too. The agent reopens the port on its own host, in the same session, with the same rules: the same countdown and attempts, only the configured adapter, and a rename followed only on a matching serial number. **Stop reconnecting** stops the agent from retrying and closes the session. This needs an up-to-date agent (protocol 0.37.0 or later); with an older agent the session ends when the port drops, as before.

### Line Control: Break, DTR and RTS

A connected serial tab has a serial section in the terminal **…** menu and in the terminal's right-click menu. The same actions are in the command palette (they show only while a serial tab is active) and can be given a key in **Settings ▸ Keyboard**; none has a key by default, so every key you type still reaches the device.

| Action                      | What it does                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Send break**              | Holds the line in the BREAK condition for 300 ms. Use it for Linux Magic SysRq, Cisco/Juniper ROMMON and some bootloader interrupts. |
| **DTR**                     | Raises or drops DTR. The tick shows the level termiHub set; a newly opened port starts with DTR and RTS raised.                      |
| **RTS**                     | Raises or drops RTS. Disabled while the connection uses hardware (RTS/CTS) flow control, because the flow control drives RTS then.   |
| **Pulse DTR (reset board)** | Flips DTR for 100 ms and puts it back, which resets boards whose reset is wired to DTR (Arduino, many ESP32 boards).                 |

Each action writes a dimmed marker into the scrollback, such as `— break sent 12:04:31 —`, in the same style as the disconnect markers. Line control works on direct serial connections and on serial connections hosted on a remote agent, where the action reaches the port on the agent's host. An agent too old to support it shows the menus without the serial section; update the agent to get it.

### Terminal Size

A serial line has no way to tell the device the terminal size. SSH, local shells and telnet (via NAWS, see [Telnet](#telnet)) report every resize to the other side; a serial connection cannot. When you resize a serial tab, termiHub reflows the text in its own view, but the device keeps whatever size it assumes (often 80×24). Full-screen programs on the device (vi, top, menu UIs) may then draw at the wrong size.

To fix this, set the size on the device side. On a Linux or BSD console, for example, run `stty rows 40 cols 120` with your tab's actual size.

### Testing with Virtual Serial Ports

For testing without physical hardware, use the virtual serial port setup in `examples/serial/`:

```bash
# Install socat (macOS: brew install socat, Linux: sudo apt install socat)
cd examples/serial
../scripts/setup-virtual-serial.sh   # Creates /tmp/termihub-serial-a and /tmp/termihub-serial-b
python3 serial-echo-server.py        # Echo server on port B
```

Connect termiHub to `/tmp/termihub-serial-a` to test.

### Serial Troubleshooting

- **Port not appearing** — Unplug/replug the device, click Refresh. On Linux, check `dialout` group membership.
- **Garbled output** — Baud rate mismatch (most common cause). Verify it matches your device.
- **"Permission denied" (Linux)** — `sudo usermod -a -G dialout $USER`, then log out and back in.
- **"Port is busy"** — Another application has the port open. Serial ports can only be used by one application at a time. termiHub opens a port exclusively, so while a tab holds it, other programs cannot open it (programs running as root still can).
- **First bytes lost after plugging in a USB adapter (Linux)** — ModemManager opens every new serial port to look for modems, and brltty does the same for braille displays. While they probe, the device's output can go to them instead of termiHub, or the port shows as busy. ModemManager runs as root, so termiHub's exclusive open cannot keep it out. When ModemManager is running and may open the port, termiHub shows a note above the serial terminal ("ModemManager may swallow input right after connecting") after the port opens or reopens, for a port on this computer or on an agent, and logs a warning. Dismiss the note to hide it for that port until termiHub restarts. Tell ModemManager to ignore your adapter with a udev rule, for example `/etc/udev/rules.d/99-termihub-serial.rules`:

  ```text
  ACTION=="add|change", SUBSYSTEM=="tty", ATTRS{idVendor}=="0403", ATTRS{idProduct}=="6001", ENV{ID_MM_DEVICE_IGNORE}="1"
  ```

  Use your adapter's vendor and product IDs from `lsusb`. Then run `sudo udevadm control --reload` and replug the adapter. If you don't use a mobile modem, you can also stop ModemManager with `sudo systemctl disable --now ModemManager`.

---

## Development

### Prerequisites

- **Node.js** v20.19+ (v22 recommended) — [nodejs.org](https://nodejs.org/)
- **pnpm** — `npm install -g pnpm`
- **Rust** — [rustup.rs](https://www.rust-lang.org/tools/install)
- **Tauri prerequisites** — Follow the [Tauri v2 prerequisites guide](https://v2.tauri.app/start/prerequisites/) for your platform

**Platform-specific dependencies:**

- **macOS** — Xcode Command Line Tools: `xcode-select --install`
- **Linux (Ubuntu/Debian)** — `sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libssh2-1-dev libudev-dev pkg-config`
- **Linux (Fedora)** — `sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file libxdo-devel libappindicator-gtk3-devel librsvg2-devel libssh2-devel systemd-devel pkg-config`
- **Linux (Arch)** — `sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file openssl xdotool libappindicator-gtk3 librsvg libssh2 pkg-config`
- **Windows** — Visual Studio Build Tools ("Desktop development with C++" workload), WebView2 (pre-installed on Win 10 1803+)

### Quick Start

```bash
git clone https://github.com/armaxri/termiHub.git
cd termiHub
./scripts/setup.sh     # Install deps + initial build
./scripts/dev.sh       # Start dev mode with hot-reload
```

Or manually: `pnpm install && pnpm tauri dev`

### Scripts

All scripts live in `scripts/` with `.sh` (Unix/macOS) and `.cmd` (Windows) variants:

| Script                        | Purpose                                                             |
| ----------------------------- | ------------------------------------------------------------------- |
| `./scripts/setup.sh`          | Install all dependencies and do an initial build                    |
| `./scripts/dev.sh`            | Start the app in dev mode with hot-reload                           |
| `./scripts/build.sh`          | Build for production (creates platform installer)                   |
| `./scripts/test.sh`           | Run all unit tests (frontend + backend + agent)                     |
| `./scripts/check.sh`          | Read-only quality checks mirroring CI (formatting, linting, clippy) |
| `./scripts/format.sh`         | Auto-fix all formatting issues (Prettier + cargo fmt)               |
| `./scripts/clean.sh`          | Remove all build artifacts for a fresh start                        |
| `./scripts/test-system-py.sh` | Run the Python bridge system-test harness (build, fixtures, pytest) |

**Typical workflow:**

```bash
./scripts/dev.sh           # Daily development
./scripts/format.sh        # Before pushing
./scripts/test.sh          # Run all tests
./scripts/check.sh         # Quality checks (mirrors CI)
```

### Individual Commands

```bash
# Frontend
pnpm run lint            # ESLint
pnpm run format:check    # Prettier check
pnpm test                # Vitest single run
pnpm test:watch          # Vitest watch mode
pnpm test:coverage       # Vitest with coverage
pnpm build               # TypeScript check + Vite build

# Rust workspace
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace --all-features
```

### Building for Production

```bash
pnpm tauri build
```

**Output by platform:**

- **macOS** — `src-tauri/target/release/bundle/dmg/termiHub_<version>_aarch64.dmg` (or `_x64.dmg`)
- **Linux** — `src-tauri/target/release/bundle/deb/termihub_<version>_amd64.deb` and `.AppImage`
- **Windows** — `src-tauri\target\release\bundle\msi\termiHub_<version>_x64_en-US.msi` and `_x64-setup.exe`

### Test Environment

**Quick start** — The `examples/` directory provides simple Docker-based test servers:

```bash
cd examples
./scripts/start-test-environment.sh   # Start SSH (port 2230) + Telnet (port 2323) servers
./scripts/stop-test-environment.sh    # Stop servers
```

**Comprehensive testing** — The `tests/docker/` directory provides Docker containers for system testing (SSH variants, telnet, FTP, VNC, RDP, SFTP stress, network fault injection). See [tests/docker/README.md](tests/docker/README.md).

---

## Documentation

- **[Architecture](docs/architecture.md)** — Full arc42 architecture documentation (building blocks, runtime views, ADRs)
- **[Contributing](docs/contributing.md)** — Development workflow, coding standards, agent development, releasing, and performance profiling
- **[Testing](docs/testing.md)** — Automated testing strategy and manual test procedures
- **[Remote Protocol](docs/remote-protocol.md)** — Desktop-to-agent JSON-RPC specification
- **[Keyboard Shortcuts](docs/keyboard-shortcuts.md)** — Default keybindings, conflict avoidance with shell keys, prompt navigation
- **[Plugin Authoring](docs/plugin-authoring.md)** — Package format, manifest, extension points, native backends and their sandbox, packaging, signing, and updates
- **[Privacy](docs/privacy.md)** — Every connection termiHub makes, the data it keeps on your computer and how to delete it (summary: [PRIVACY.md](PRIVACY.md))

## Built With

- [Tauri 2](https://tauri.app/) — Desktop application framework
- [React 18](https://react.dev/) — UI framework
- [Rust](https://www.rust-lang.org/) — Backend language
- [xterm.js](https://xtermjs.org/) — Terminal emulator component
- [Monaco Editor](https://microsoft.github.io/monaco-editor/) — Code editor component
- [Zustand](https://github.com/pmndrs/zustand) — State management
- [dnd kit](https://dndkit.com/) — Drag and drop
- [react-resizable-panels](https://github.com/bvaughn/react-resizable-panels) — Split view layout

## License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.

The MIT License is a short, permissive license that allows free use, modification, and distribution. For a plain-language explanation, see [Choose a License: MIT](https://choosealicense.com/licenses/mit/) by GitHub.
