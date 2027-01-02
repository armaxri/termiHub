# Features

Everything termiHub does, by area. For how to use it, see the [user guide](user-guide.md).

## Connection Types

- **Local shells** — zsh, bash, PowerShell, cmd, Git Bash with automatic shell detection
- **SSH** — Remote terminal sessions with key, password, SSH agent and keyboard-interactive (OTP / 2FA) authentication, plus agent forwarding, jump host / `ProxyJump` chains, X11 forwarding, tunneling, and SFTP
- **Serial** — Direct serial port connections for hardware debugging and IoT devices
- **Telnet** — Classic telnet connections with window-size (NAWS), terminal-type and echo / suppress-go-ahead negotiation, a character or line input mode, plus optional prompt-driven auto-login. Telnet is unencrypted by protocol design
- **Docker** — Start a new container from an image, open a shell in an already-running container, or target a Docker Compose service by `project/service`
- **WSL** — Windows Subsystem for Linux distribution sessions (Windows only)
- **FTP / FTPS** — File-transfer connections with a managed transfer queue (browse, upload, download, edit). Plain FTP, explicit FTPS (STARTTLS) and implicit FTPS; passive or active mode; anonymous login. An FTP connection opens straight into the file browser, with no terminal. Before a plain-FTP connect, termiHub warns that the password and files travel in cleartext (**Connect anyway**, or **Don't warn again for this connection**)
- **Remote Desktop (RDP / VNC)** — Graphical remote-desktop sessions with a shared framebuffer layer and clipboard integration. **Experimental** — hidden until you enable **Settings → General → Allow experimental features**. RDP runs via a bundled `termihub-rdp-helper` sidecar and can redirect the remote session's audio. **VNC sessions have no audio** — the RFB protocol has no standard audio channel. Both offer view-only sessions, three scale modes, multi-monitor layouts, clipboard sync and auto-reconnect; RDP can also share a local folder as a drive and move files through the clipboard, VNC syncs clipboard text and images and moves files over its jump host or agent (see [Remote desktop sessions](user-guide.md#remote-desktop-sessions))
- **Remote agent** — Background sessions on headless servers via a `termihub-agent` that termiHub installs over SSH (see [Set up a remote agent](user-guide.md#set-up-a-remote-agent)). **Experimental** — hidden until you enable **Settings → General → Allow experimental features**. Each agent row shows its version and whether an update is available or required; updating waits for open sessions when you ask it to, and tells other termiHubs connected to the same agent (see [Remote agents](user-guide.md#remote-agents))

## Terminal Management

- **Split views** — Arrange terminals in horizontal and vertical splits with drag-and-drop
- **Tab management** — Drag-and-drop tabs between panels, per-tab colors, CWD tracking
- **Inline images** — SIXEL graphics and the iTerm2 inline image protocol render directly in the terminal (`img2sixel`, `chafa -f sixel`, `imgcat`)
- **Connection management** — Organize connections in folder hierarchies, search them, and import/export them from external files
- **One connect screen** — Every connection type connects behind the same overlay: the target, a step list (for SSH: Resolve, Connect, Host key, Authenticate, Shell), the latest status line, and a ring that fills toward the timeout. **Abort** stops the connect and keeps the tab; a failed connect offers **Retry** and **Close tab**
- **Background sessions** — A saved SSH, local shell, Docker, WSL or serial connection can be started without a tab (**Start session**), attached to from one or more tabs (**Attach new tab**) and stopped (**Stop session**, after a confirmation); closing a tab then leaves the session running until termiHub quits. On a remote agent, a connection with **Background session** on lives on the agent and survives closing termiHub and restarting this computer. The status bar counts the running background sessions
- **Copy on select** — **Settings → Terminal → Copy text when it is selected** copies a selection to the clipboard, and **Paste with middle-click** pastes (both on by default on Linux, off on macOS and Windows)
- **Paste safety** — A paste asks first when it would do more than insert text: several lines into a terminal whose program has bracketed paste off (each line would run as it arrives), a very large paste, or a paste holding control characters such as ESC, `^C` or `^D`. The confirmation shows the paste in a numbered, scrolling preview of up to 500 lines, with a count of the lines not shown. Control characters show as `␛`, `^C` and so on; the lines that hold them are named ("on lines 9 and 11"), their numbers are marked, and the preview opens on the first of them. It offers **Paste as one line** and **Paste without control characters**. Bracketed-paste markers inside the pasted text are always removed, so a copied snippet cannot end paste mode early and run hidden commands
- **Clear and Reset** — **Clear terminal** removes the scrollback and keeps the prompt line at the top; **Reset terminal** fixes a terminal a program left garbled (line-drawing characters, a stuck mouse mode, a hidden cursor) and keeps the scrollback
- **Find in terminal** — Search the terminal output (`Cmd+F` on macOS, `Ctrl+Shift+F` on Windows/Linux)
- **Shell integration and command navigation** — The file browser follows the shell's current directory without anything being typed into your shell. Command marks (OSC 133) need a small shell hook, which is off by default: turn on the per-connection **Command marks (shell hook)** toggle (local shell, WSL, SSH and Docker), or **Settings → Terminal → Command marks → Add shell hook to new sessions automatically** for all new connections. On a Windows SSH host, and with a PowerShell login shell, the file browser also needs the hook to follow `cd`. With the marks, go to the previous or next command (also from a mark's menu), select or copy the last command's output from the command palette, and see a green or red exit-status mark next to each finished command — see [Keyboard Shortcuts & Conflict Avoidance](keyboard-shortcuts.md#command-navigation-and-command-output-osc-133)
- **Open connections panel** — One place to inspect and close everything termiHub has open: local sessions, agent connections and their sessions, services (SSH tunnels and file servers, with their next step and Activity), SFTP sessions, monitoring and X servers (gear menu → **Open connections**)

## SSH Features

- **File browser** — Browse, upload, download, and edit remote files via SFTP, or copy between this computer and the server in the dual-pane transfer view (see [Files](user-guide.md#files)). The same browser follows the active tab to this computer, Docker containers, WSL distributions, FTP servers and agent hosts. Drag rows onto a folder or breadcrumb to move them (hold Alt / Option to copy), or use **Move to…** / **Copy to…**. Transfers run in a queue, two at a time per session, and a failed one is retried up to three times before it is marked failed
- **SSH tunnels** — Local, remote, and dynamic (SOCKS5, SOCKS4 and SOCKS4a) tunnels with session pooling. The **Services** sidebar view lists every tunnel in one place, beside the file servers; each has an editor with **Settings** and **Activity** (what happened, traffic, and why it failed with the next step). An SSH connection's editor lists the tunnels through it on the same rows (**SSH tunnels** section), with **New tunnel** and **Show in Services**; a new connection offers **Save and add tunnel**, which saves it, keeps its editor open and opens the tunnel editor with it chosen. The three types, which the tunnel editor also explains on each type's card and when you hover or focus it (a tunnel hosted on a remote agent opens its port on the agent instead of your computer):
  - **Local** (`ssh -L`) — use something on the SSH server's side as if it ran here, e.g. a database only the server can reach at `localhost:5432`
  - **Remote** (`ssh -R`) — let the SSH server use something here, e.g. show a web app running on your computer to someone logged in on the server
  - **Dynamic** (`ssh -D`) — use the SSH server as a SOCKS proxy for many destinations, e.g. to browse an internal network
  - A local or dynamic tunnel on a remote agent that listens on loopback is reachable only on the agent. The tunnel editor says so and offers two fixes: **Let others reach it** (listen on all of the agent's addresses) or **Bring it to this computer**, which, after a preview, adds a linked second tunnel on this computer through the agent's SSH connection, so `localhost:PORT` works here and nothing new is exposed on the agent's network. The pair starts and stops together and shows nested in Services and Open connections; deleting the agent's tunnel removes its part on this computer
- **Jump hosts** — Connect SSH, RDP and VNC through one or more bastion hosts (`ProxyJump`-style chains), typed in or picked from saved SSH connections
- **X11 forwarding** — Forward remote GUI applications to your local X server
- **Choose the remote shell** — **Advanced ▸ Shell** starts a different shell than your account's login shell (like `ssh -t host zsh`; `zsh -l` for a login shell). Empty starts the login shell
- **System monitoring** — Real-time CPU, memory, swap, disk, and network throughput stats for remote hosts

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="images/readme/file-transfer-light.png">
    <img src="images/readme/file-transfer-dark.png" alt="The dual-pane transfer view: a local project folder on the left, the server's folder over SFTP on the right, and the Transfers panel below, naming the server, with an upload at 63 % and a finished download.">
  </picture>
</p>

## Power Tools

- **Plugin system** — Extend termiHub with installable plugins, managed from the Plugins sidebar. Install a plugin from a local `.termihub-plugin` file or from an HTTPS URL with its SHA-256 checksum (Settings → Plugins → Add a plugin → From file… / From URL…); every install still needs your review. A signed plugin index can be browsed there too (**Browse…**), but it has no entries yet. Includes **native (cdylib) backends** with an Ed25519 signature / trust model. Native plugins are off by default; each one runs out of process in an OS sandbox (`termihub-plugin-runner`) — see the plugin trust warning under [Security](#security)
- **Network diagnostics** — Built-in ping, traceroute, ping sweep, port check, DNS lookup, HTTP monitor, Wake-on-LAN, and this computer's open ports. Open them from the **Network tools** view, the command palette, or a connection's right-click **Network tools** menu; each run can export its results and is kept in a history (see [Network Tools](user-guide.md#network-tools)). Ping draws a live latency chart (and falls back to TCP ping without ICMP privileges), a port check tells open, closed and filtered ports apart, HTTP monitors keep checking in the background and flag a monitor that goes down on the Activity Bar, and Wake-on-LAN keeps a list of saved devices. A tool can run on this computer or on a connected remote agent
- **Embedded servers** — Run local HTTP, FTP, and TFTP servers with lifecycle management for quick file serving and device provisioning. Manage them from the **Services** view in the Activity Bar, or share a folder from the file browser (**Share via …**). A server can run on this computer or on a remote agent (**Run on**); the choice is saved, and a server whose agent is offline, removed or too old is not started anywhere and its row says why
- **Automations** — Record what you type in a terminal or create an automation step by step, then run it with one click, on many terminals, on a trigger or on a schedule (see [Automations](#automations))

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="images/readme/services-light.png">
    <img src="images/readme/services-dark.png" alt="The Services sidebar: SSH tunnels (a running database forward, a running remote forward and a stopped SOCKS proxy) and file servers (a running HTTP server and a stopped TFTP server), each with its state and the address to use.">
  </picture>
</p>

## Workspace and Windows

- **Multi-window** — Tear tabs out into separate native windows
- **Workspaces** — Save and restore named layouts of tabs, splits and connections
- **Tab groups** — Several sets of tabs and splits in one window, each with its own chip above the tab bar
- **Session auto-save and restore** — Reopen your previous sessions on launch, with a Recent Sessions list
- **Broadcast input** — Type once and mirror input across a group of terminals; save a selection as a named broadcast group (kept by saved connection, so it works again after a restart). Multi-line pastes to several terminals always ask first, naming the target count

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="images/readme/split-tear-out-demo-light.gif">
    <img src="images/readme/split-tear-out-demo-dark.gif" alt="A tab is dragged onto the right edge of its panel, where a highlight shows the split, and dropped: two terminals sit side by side. The tab is then dragged out past the window's edge and opens in a window of its own, still showing its log output.">
  </picture>
</p>

## UI and Customization

- **VS Code-inspired layout** — Activity bar, sidebar, status bar with customizable positions
- **Themes** — Dark, Light, Solarized Dark, Solarized Light, High contrast dark, High contrast light, and System (auto-detects OS preference) themes, plus your own custom themes built in the Theme Editor, theme import/export, and themes installed by plugins
- **Command palette** — Search and run any command (`Cmd+P` or `Cmd+Shift+P` on macOS, `Ctrl+Shift+P` on Windows/Linux)
- **Layout presets** — Default, Focus (no sidebar), and Zen (minimal UI) modes
- **Built-in editor** — Edit local and remote files with Monaco Editor (syntax highlighting, search, minimap)
- **Schema-driven settings** — Connection types declare their own settings; the UI renders them automatically
- **Log viewer** — A live, filterable and searchable log tab, plus a size-capped log file that survives restarts (see [Logs and troubleshooting](logs-and-troubleshooting.md))

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="images/readme/command-palette-light.png">
    <img src="images/readme/command-palette-dark.png" alt="The command palette over the workspace, listing saved connections with their types and saved workspaces.">
  </picture>
</p>

## Security

- **Saved passwords** — Optionally save passwords and passphrases in the OS Keychain or encrypted with a master password; or don't save them
- **Auto-lock** — Configurable timeout for locking saved passwords
- **Backup & restore** — Back up all app data (connections, settings, themes, keyboard shortcuts, workspaces, automations, schedules, tunnels, embedded servers, network tools, trusted SSH host keys and RDP certificates, installed plugins, and optionally the saved passwords) to one passphrase-protected file and restore it — per part, merged or replaced (Settings → Backup & restore)
- **Password backup** — Saved passwords are backed up with everything else in **Settings → Backup & restore** (Settings → Passwords → Back up saved passwords points there; in OS Keychain mode each backup that includes them is confirmed with Touch ID / Windows Hello). A termiHub password export file (`.json`, protected by the passphrase it was exported with) restores there too (**Restore passwords from an older export…**)
- **Unlock with Touch ID / Windows Hello** — Optionally unlock saved passwords with biometrics; the master password keeps working and is required to turn it on
- **No telemetry** — No analytics or crash reporting. termiHub's only network call of its own is the update check, which can be turned off, plus a daily plugin update check only if you turn it on (see the [privacy notice](privacy.md))

> ⚠️ **Plugin trust warning.** termiHub can load **native plugins** (cdylib backends). They are **off by default** (Settings → Plugins → **Enable native plugins**), and each one loads only after you trust that exact build and the access it asks for. A native plugin never runs inside termiHub: it runs in its own `termihub-plugin-runner` process, confined by an OS sandbox (landlock, seccomp and namespaces on Linux; Seatbelt on macOS; a Less-Privileged AppContainer in a job object on Windows). In that sandbox it can read and write only its own data folder, cannot open sockets, start programs or reach devices, and gets network and file access only through termiHub's permission-checked bridge. If full isolation is unavailable (mostly an older Linux kernel without landlock), the plugin loads only after you accept reduced isolation for that build; there is no setting to turn the sandbox off. Plugins also carry an Ed25519 signature / trust status (`Untrusted` / `Tampered` / `Signed` / `Verified`). The sandbox raises the cost of an attack but does not protect against kernel or operating-system vulnerabilities, or against a plugin misleading you inside its own terminal (for example, asking for a password). **Only install plugins from publishers you trust.** Details: [SECURITY.md](../SECURITY.md#native-plugin-sandbox) and [The plugin sandbox](plugin-authoring.md#the-plugin-sandbox).

## Automations

- **One place** — The Automations view lists, searches and runs every automation
- **Record what you type** — **Record automation** turns what you type in a terminal into an automation
- **Step by step** — Type keys, run commands and scripts, wait, wait for you or for output, branch, loop, and run other automations, with parameters and per-step retries
- **Triggers** — A hotkey, connecting, disconnecting or matching terminal output can start an automation
- **Run on many terminals** — **Run on…** runs one automation on a chosen set of terminals after a confirmation
- **Schedules** — Run an automation at set times on chosen saved connections while termiHub is open
- **Import, export and history** — Share automations as JSON; every run is kept in a history

How to record, edit, trigger and schedule automations: [Automations](user-guide.md#automations) in the user guide.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="images/readme/automations-demo-light.gif">
    <img src="images/readme/automations-demo-dark.gif" alt="A command typed in one of two terminals is recorded while a Stop recording chip shows; stopping opens a dialog that saves it as the automation Deploy to staging, which appears in the Automations view. Run on… picks all terminals, a confirmation names both machines and what is typed, and the command then runs in both terminals.">
  </picture>
</p>

> ⚠️ **_Run local process_ runs on your LOCAL machine.** Every other step type works through the terminal session: it sends text into it (i.e. runs on the remote host when you are connected), reads its output, or only controls the run. _Run local process_ instead launches a program on the computer running termiHub. It is **off by default** and stays inert until you explicitly opt in under **Settings → Automation → Local programs**, and each program must be authorized via a per-program allowlist / per-run confirmation. Arguments are passed as a discrete list (no shell interpretation). This is a power-user orchestration capability — safe to ignore entirely if you don't use it. Imported automations are **never** auto-authorized.
>
> This step is the one part of Automations that is **experimental**: it is offered, and an automation that can reach it runs, only while **Settings → General → Allow experimental features** is on.

## Platform Support

- **Cross-platform** — Windows, Linux, and macOS
- **Shared core** — `termihub-core` Rust library shared between desktop and remote agent
- **Updates** — termiHub checks for a new release and tells you; it never installs one on its own (see [Updates](user-guide.md#updates))
- **Open in termiHub** — Right-click a folder in Explorer, Finder or a Linux file manager (Nautilus, KDE, Thunar) to open a session there: a local shell, a WSL distribution, or a new Docker or Podman container with the folder mounted. Set it up under **Settings → Open in termiHub**, with several named entries and a session picker. From a terminal, `termihub spawn --location <path>` does the same in the running instance (see [Open in termiHub](user-guide.md#open-in-termihub))
