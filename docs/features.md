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
- **Remote Desktop (RDP / VNC)** — Graphical remote-desktop sessions with a shared framebuffer layer and clipboard integration. **Experimental** — hidden until you enable **Settings → General → Allow experimental features**. RDP runs via a bundled `termihub-rdp-helper` sidecar and can redirect the remote session's audio. **VNC sessions have no audio** — the RFB protocol has no standard audio channel. Both offer view-only sessions, three scale modes, multi-monitor layouts, clipboard sync and auto-reconnect; RDP can also share a local folder as a drive and move files through the clipboard, VNC syncs clipboard text and images and moves files over its SSH tunnel or agent (see [Remote desktop sessions](user-guide.md#remote-desktop-sessions))
- **Remote agent** — Background sessions on headless servers via a `termihub-agent` that termiHub installs over SSH (see [Set up a remote agent](user-guide.md#set-up-a-remote-agent)). **Experimental** — hidden until you enable **Settings → General → Allow experimental features**. Each agent row shows its version and whether an update is available or required; updating waits for open sessions when you ask it to, and tells other termiHubs connected to the same agent (see [Remote agents](user-guide.md#remote-agents))

## Terminal Management

- **Split views** — Arrange terminals in horizontal and vertical splits with drag-and-drop
- **Tab management** — Drag-and-drop tabs between panels, per-tab colors, CWD tracking
- **Inline images** — SIXEL graphics and the iTerm2 inline image protocol render directly in the terminal (`img2sixel`, `chafa -f sixel`, `imgcat`)
- **Connection management** — Organize connections in folder hierarchies, search them, and import/export them from external files
- **One connect screen** — Every connection type connects behind the same overlay: the target, a step list (for SSH: Resolve, Connect, Host key, Authenticate, Shell), the latest status line, and a ring that fills toward the timeout. **Abort** stops the connect and keeps the tab; a failed connect offers **Retry** and **Close tab**
- **Background sessions** — A saved SSH, local shell, Docker, WSL or serial connection can be started without a tab (**Start session**), attached to from one or more tabs (**Attach new tab**) and stopped (**Stop session**, after a confirmation); closing a tab then leaves the session running until termiHub quits. On a remote agent, a connection with **Background session** on lives on the agent and survives closing termiHub and restarting this computer. The status bar counts the running background sessions
- **Copy on select** — **Settings → Terminal → Copy text when it is selected** copies a selection to the clipboard, and **Paste with middle-click** pastes (both on by default on Linux, off on macOS and Windows)
- **Find in terminal** — Search the terminal output (`Cmd+F` on macOS, `Ctrl+Shift+F` on Windows/Linux)
- **Shell integration and prompt navigation** — The file browser follows the shell's current directory without anything being typed into your shell. Command marks (OSC 133) need a small shell hook, which is off by default: turn on the per-connection **Command marks (shell hook)** toggle (local shell, WSL and SSH), or **Settings → Terminal → Command marks → Add shell hook to new sessions automatically** for all new connections. On a Windows SSH host, and with a PowerShell login shell, the file browser also needs the hook to follow `cd`. With the marks, jump between prompts, select or copy the last command's output from the command palette, and see a green or red exit-status mark next to each finished command — see [Keyboard Shortcuts & Conflict Avoidance](keyboard-shortcuts.md#prompt-navigation-and-command-output-osc-133)
- **Open connections panel** — One place to inspect and close everything termiHub has open: local sessions, agent connections and their sessions, services (SSH tunnels and file servers, with their next step and Activity), SFTP sessions, monitoring and X servers (gear menu → **Open connections**)

## SSH Features

- **File browser** — Browse, upload, download, and edit remote files via SFTP, or copy between this computer and the server in the dual-pane transfer view (see [Files](user-guide.md#files)). The same browser follows the active tab to this computer, Docker containers, WSL distributions, FTP servers and agent hosts. Drag rows onto a folder or breadcrumb to move them (hold Alt / Option to copy), or use **Move to…** / **Copy to…**. Transfers run in a queue, two at a time per session, and a failed one is retried up to three times before it is marked failed
- **SSH tunnels** — Local, remote, and dynamic (SOCKS5, SOCKS4 and SOCKS4a) tunnels with session pooling. The **Services** sidebar view lists every tunnel in one place, beside the file servers; each has an editor with **Settings** and **Activity** (what happened, traffic, and why it failed with the next step). An SSH connection's editor lists the tunnels through it on the same rows (**SSH tunnels** section), with **New tunnel** and **Show in Services**. The three types, which the tunnel editor also explains on each type's card and when you hover or focus it (a tunnel hosted on a remote agent opens its port on the agent instead of your computer):
  - **Local** (`ssh -L`) — use something on the SSH server's side as if it ran here, e.g. a database only the server can reach at `localhost:5432`
  - **Remote** (`ssh -R`) — let the SSH server use something here, e.g. show a web app running on your computer to someone logged in on the server
  - **Dynamic** (`ssh -D`) — use the SSH server as a SOCKS proxy for many destinations, e.g. to browse an internal network
  - A local or dynamic tunnel on a remote agent that listens on loopback is reachable only on the agent. The tunnel editor says so and offers two fixes: **Let others reach it** (listen on all of the agent's addresses) or **Bring it to this computer**, which, after a preview, adds a linked second tunnel on this computer through the agent's SSH connection, so `localhost:PORT` works here and nothing new is exposed on the agent's network. The pair starts and stops together and shows nested in Services and Open connections; deleting the agent's tunnel removes its part on this computer
- **Jump hosts** — Connect through one or more bastion hosts (`ProxyJump`-style chains)
- **X11 forwarding** — Forward remote GUI applications to your local X server
- **Choose the remote shell** — **Advanced ▸ Shell** starts a different shell than your account's login shell (like `ssh -t host zsh`; `zsh -l` for a login shell). Empty starts the login shell
- **System monitoring** — Real-time CPU, memory, swap, disk, and network throughput stats for remote hosts

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="images/readme/file-transfer-light.png">
    <img src="images/readme/file-transfer-dark.png" alt="The dual-pane transfer view: a local project folder on the left, the server's folder over SFTP on the right, and the Transfers panel below with an upload at 63 % and a finished download.">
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

- **Credential storage** — Optional credential encryption via platform keychain (OS keychain), master password, or prompt-only mode
- **Auto-lock** — Configurable timeout for credential store locking
- **Backup & restore** — Back up all app data (connections, settings, themes, keyboard shortcuts, workspaces, automations, schedules, tunnels, embedded servers, network tools, trusted SSH host keys and RDP certificates, installed plugins, and optionally the encrypted credential vault) to one passphrase-protected file and restore it — per part, merged or replaced (Settings → Backup & restore)
- **Password backup** — Saved passwords are backed up with everything else in **Settings → Backup & restore** (Settings → Passwords → Back up saved passwords points there; in OS Keychain mode each backup that includes them is confirmed with Touch ID / Windows Hello). A password file an older termiHub exported with Export vault restores there too (**Restore passwords from an older export…**)
- **Unlock with Touch ID / Windows Hello** — Optionally unlock the master-password credential store with biometrics; the master password keeps working and is required to turn it on
- **No telemetry** — No analytics or crash reporting. termiHub's only network call of its own is the update check, which can be turned off, plus a daily plugin update check only if you turn it on (see the [privacy notice](privacy.md))

> ⚠️ **Plugin trust warning.** termiHub can load **native plugins** (cdylib backends). They are **off by default** (Settings → Plugins → **Enable native plugins**), and each one loads only after you trust that exact build and the access it asks for. A native plugin never runs inside termiHub: it runs in its own `termihub-plugin-runner` process, confined by an OS sandbox (landlock, seccomp and namespaces on Linux; Seatbelt on macOS; a Less-Privileged AppContainer in a job object on Windows). In that sandbox it can read and write only its own data folder, cannot open sockets, start programs or reach devices, and gets network and file access only through termiHub's permission-checked bridge. If full isolation is unavailable (mostly an older Linux kernel without landlock), the plugin loads only after you accept reduced isolation for that build; there is no setting to turn the sandbox off. Plugins also carry an Ed25519 signature / trust status (`Untrusted` / `Tampered` / `Signed` / `Verified`). The sandbox raises the cost of an attack but does not protect against kernel or operating-system vulnerabilities, or against a plugin misleading you inside its own terminal (for example, asking for a password). **Only install plugins from publishers you trust.** Details: [SECURITY.md](../SECURITY.md#native-plugin-sandbox) and [The plugin sandbox](plugin-authoring.md#the-plugin-sandbox).

## Automations

- **One place** — The Automations view lists every automation, searchable by name, description and tag. Each row shows its name and description and says what starts it by itself (its hotkeys, triggers and next scheduled run), or what does not start it, and why (its triggers are off, or it waits for you and nobody would be there), in which terminal it runs and at which step, that it waits for you, that its last run failed, or why it cannot run. Run, always visible, types into the active terminal (Ctrl/Cmd+Enter on the selected row); a double-click or Enter opens the editor. Edit, Run on…, Schedule…, Recent runs, Duplicate, Export and Delete are in the row's menu (the … button or a right-click)
- **Record what you type** — **Record automation** (the Automations view, the terminal's … menu, the command palette or a shortcut) records the keys, pastes and dropped paths of one terminal with their timing, until you click its Stop recording chip. Stopping offers a new automation or adding to one you have; closing that dialog keeps the recording. What you type at a password prompt is left out unless you choose to store it unencrypted; the automation then waits there until you have typed it yourself and press **Continue**, which is only offered while that terminal shows, and ends if you do not within 5 minutes
- **Typed keystrokes** — Or write the keys by hand (Enter adds `⏎`; other keys via `\t` Tab, `\e` Esc, `\xHH`) and choose the typing speed: as recorded, the same delay everywhere, or no delay
- **Step by step** — Named, ordered steps in one editor; **Record steps** there types the next step in a terminal you choose
- **Step types** — _Type keys_, _Run command_, _Run script_ (stream a multi-line script), _Run automation_ (run another one in the same terminal), _Wait_, _Wait for you_ (stop until you press Continue, e.g. to type a password), _Run local process_ (run a program on this computer — see the security callout below), plus three control-flow steps:
  - _Condition_ — compare two values (`eq`, `ne`, `gt`, `lt`, `gte`, `lte`, `contains`; numeric when both sides are numbers) and run the _then_ steps or the optional _else_ steps. Operands can use `${parameter}` references
  - _Loop_ — repeat a body of steps a fixed number of times or while a condition holds; the body sees the 0-based `${iteration}`. A loop runs at most 1000 iterations: a longer count is clamped, and a while-loop that reaches the cap fails the run instead of spinning forever
  - _Wait for output_ — pause until the terminal prints matching text (a plain substring by default, or a regular expression), matched against the ANSI-stripped output that arrives after the step starts. It times out after 30 s by default (at most 10 minutes) and a timeout fails the step
  - Conditionals and loops nest up to 10 levels deep
- **Parameters** — **Ask for values when it runs** defines named values (text, number, yes/no or a choice from a list, each with an optional default and a required flag) that steps use as `${name}`; a run by hand asks for them first
- **Triggers** — Every automation can be run by hand: from the Automations view, the command palette (which also finds it as "run macro" or "run workflow") or the terminal's … menu. It can also carry any number of triggers, and one switch (Triggers on / Triggers off) turns all of them off, hotkeys included; it can still be run by hand and by a schedule:
  - _Hotkey_ — a single key combination (no chords) that runs it on the active terminal. An app shortcut bound to the same keys takes precedence
  - _On-connect_ — run it automatically, once per session, when a session for one of the chosen saved connections opens
  - _On-disconnect_ — run it once when a terminal session for one of the chosen saved connections ends. Choose which endings count: unexpected drops only (the default: a lost connection or a non-zero exit), user closes only (closing the tab, killing the session, or a clean logout), or any disconnect. The session is already gone, so the run has no terminal: steps that send to the session fail. Use _Run local process_ and _Wait_ steps
  - _On-output-match_ — run it in the terminal whose output matches a pattern: plain text by default, or a regular expression. Only sessions of the chosen saved connections are watched, and the pattern is matched against the visible text (colors and other escape codes removed). A pattern is at most 256 characters, and regexes with nested quantifiers such as `(a+)+` or with backreferences are rejected, because they can make matching very slow. Each trigger waits a cooldown between runs (10 s by default, 1 s to 24 h) and runs at most a set number of times per session (5 by default, up to 100)
  - Automatic triggers (on-disconnect and on-output-match) never prompt and never interrupt a run in progress: parameters use their defaults, a local program must already be on the allowlist, and a trigger that fires while another automation is running is skipped. Time-based runs are not a trigger: they are set up separately under **Schedules** (below)
- **Error handling** — Per step, retry a failing step (up to 10 retries, fixed or exponential back-off) and/or mark it _continue on error_ so the run carries on past an expected failure; tolerated failures are shown in the run toast and history
- **Run on many terminals** — "Run on…" runs an automation on a chosen set of connected terminals (this split, if there is one, all terminals of the tab group, the current broadcast set or a saved broadcast group) after a confirmation that names every terminal with its machine, and what is typed, in parallel (up to 8 at a time, or one after another), with per-terminal progress, per-terminal or all-at-once Stop, and a per-terminal summary
- **Import and export** — One automation, with the ones it runs (its row's menu), or the whole library (**Settings → Import & migration**) as portable JSON. Imported automations arrive with their triggers off, and the result says per automation what was imported, left out, refused or switched off; one that was imported in part says so on its row until you have saved it once
- **History** — One list of every run, and of every scheduled time at which nothing ran: how it ended, when and where; an opened one names the step that failed, why, what to do, and who or what started it
- **Schedules** — Run an automation every N minutes, daily, or on chosen weekdays at a local time (DST-aware) on chosen saved connections or a broadcast group, while termiHub is open. Schedules are saved off, or with **Save and switch on…**; the first time one is switched on you confirm the target hosts and what is typed there, the status bar shows how many are active, and one button pauses them all. The **Schedules** section of the Automations view, which the status-bar indicator and **Settings → Automation → Schedules** open, lists every schedule and lets you create, edit and delete one, turn one off, or pause them all. A scheduled run only types into terminals that are already connected, never prompts, never overlaps its previous run, and is recorded in the run history as `scheduled`; runs missed while termiHub was closed or the computer slept are skipped (or made up once, per schedule), and the History says what to do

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
- **Updates** — termiHub checks for a new release on startup and every 24 hours (**Settings → Updates**, with **Check now**) and shows it in the status bar with **What's new**. It never installs on its own: where the release carries the signed in-app updater (Windows MSI, macOS app, Linux AppImage), **Download and install** and then **Restart to update** do it; elsewhere it opens the downloads page. **Skip this version** hides a regular update but never a security update
- **Open in termiHub** — Right-click a folder in Explorer, Finder or a Linux file manager (Nautilus, KDE, Thunar) to open a session there: a local shell, a WSL distribution, or a new Docker or Podman container with the folder mounted. Set it up under **Settings → Open in termiHub**, with several named entries and a session picker. From a terminal, `termihub spawn --location <path>` does the same in the running instance (see [Open in termiHub](user-guide.md#open-in-termihub))
