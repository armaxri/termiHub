# User guide

How to work with termiHub day to day: the window, connections, tabs and splits, files, the
built-in editor, network tools and the default shortcuts. For what termiHub can do at a glance,
see [Features](features.md); to install it, see [Installation](installation.md).

## Interface Overview

termiHub uses a VS Code-inspired three-column layout:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="images/readme/main-window-light.png">
    <img src="images/readme/main-window-dark.png" alt="The termiHub main window: the Activity Bar on the far left, the Connections sidebar beside it, and two terminals side by side in the Terminal View, with the status bar below.">
  </picture>
</p>

- **Activity Bar** — The narrow left column with icon buttons for the sidebar views: Connections, File browser, Recent sessions, Workspaces, Automations, Services (SSH tunnels and file servers), Network tools and Plugins. At the bottom, the **Log Viewer** button opens the live log, and the gear menu holds Settings, Keyboard shortcuts, Customize layout, Open connections, connection import/export, Updates, **Export diagnostics…** and About. Click an active icon to toggle the sidebar; right-click the bar to hide or show views.
- **Sidebar** — Shows the view selected in the Activity Bar.
- **Terminal View** — The main area with a tab bar, terminal content, toolbar (New terminal, Split, Close panel), and status bar.

## Managing Connections

1. Click **Connections** in the Activity Bar, then **New** → **New connection**
2. Fill in Name, Folder, Type (Local shell / SSH / Serial / Telnet / Docker / WSL / FTP / remote agent, plus RDP / VNC when experimental features are enabled), and type-specific settings
3. Click **Save**

**Right-click** a connection for: Connect, **Browse files** and **Open transfer view** (for a type that has a file system; see [Files](#files)), **Network tools** (Ping, Traceroute, DNS lookup, Port check on the connection's host; for a connection with a host), **New tunnel…** (SSH; opens the tunnel editor with this connection chosen), Edit, Duplicate, Copy, Move, Delete. **Double-click** to connect immediately.

**Folders** — Create folders via the toolbar icon. Drag and drop connections between folders. Deleting a folder moves children to the parent.

**Import & Export** — Imports are one-time steps, so they all live on **Settings → Import & migration**: import hosts from your `~/.ssh/config`, onboard hosts from a CSV / host inventory, import or export connections as a JSON file, and migrate from **MobaXterm** or **PuTTY** (described in [Importing from MobaXterm](#importing-from-mobaxterm) and [Importing from PuTTY](#importing-from-putty) below). The **Import connections…** icon in the Connections header opens that page. To move all app data to a new machine, use **Settings → Backup & restore**. In the connection editor, **Fill from ~/.ssh/config…** fills in the SSH connection you are editing from one host of your OpenSSH config.

**External connection files** — Load shared connection configs from external JSON files (e.g., from a git repo). Add them in Settings > External connection files. External connections appear read-only with a git-folder icon.

**Environment Variable Placeholders** — Use `${VAR}` syntax in any connection field to substitute environment variables at connect time (e.g., `${HOME}/.ssh/id_rsa`). Unknown variables expand to an empty string. A leading `~` is also expanded to the user's home directory.

### Importing from MobaXterm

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

### Importing from PuTTY

**Settings → Import & migration → Import from PuTTY…** brings in PuTTY's saved sessions. Like the MobaXterm import, it shows a preview first and creates nothing until you click **Import**.

- **Finding the sessions** — On Windows, termiHub reads PuTTY's saved sessions from the registry (`HKEY_CURRENT_USER\Software\SimonTatham\PuTTY`). When it finds some, the settings page says "Found 14 PuTTY sessions on this computer." and lists PuTTY first. To move from another computer or OS, export that key on the old Windows machine (Registry Editor → right-click **PuTTY** → **Export**, or `regedit /e putty.reg HKEY_CURRENT_USER\Software\SimonTatham\PuTTY`) and pick the `.reg` file with **Choose file…**. The file is read on every OS.
- **Sessions** — SSH (host, port, user, private key file — `.ppk` keys work as they are), Telnet and Serial (line, speed, data bits, stop bits, parity, flow control) sessions are importable; Raw, Rlogin and SUPDUP sessions are listed as **Not imported** with the reason. PuTTY has no folders, so every session goes into the target folder you pick; names that already exist get a "(2)" suffix. A host name written as `user@host` is split into user and host.
- **Proxy and jump host** — A SOCKS4, SOCKS5 or HTTP proxy becomes the SSH connection's **Proxy** settings (enter the proxy password after import). PuTTY's **SSH** proxy becomes a one-hop jump host; when it names another saved session, that session's host, port, user and key are used, as in PuTTY. Telnet and local-command proxies, a remote command and port forwardings stay a note under the session.
- **Host keys (opt-in)** — The SSH host keys PuTTY has accepted are listed with their fingerprints and trusted only if you tick **Also import N trusted host keys**, with the same checks as the MobaXterm import.
- **Passwords are never imported.** PuTTY does not save session passwords, and termiHub never reads the proxy password PuTTY can store.

## Connection Types

- **Local shell** — Opens a local terminal using an auto-detected shell (zsh, bash, sh on macOS/Linux; PowerShell, cmd, Git Bash on Windows). Select the shell in the connection editor. A connection's **Initial command** is typed once the shell waits at its prompt, never into a question an rc file asks during startup. bash and zsh from 5.1 announce their prompt by turning bracketed paste on; if you turned it off (`unset zle_bracketed_paste`, `set enable-bracketed-paste off`), the tab shows "Waiting for the shell prompt — initial command not sent yet" after about 10 seconds. Choose **Send now** to type the command at once, or **Hide** the notice to leave it unsent. termiHub never sends it on its own; the notice goes away by itself if the prompt appears and the command goes out. With **Command marks** on, the shell-integration setup waits for the same prompt, and the initial command waits for the marks it brings: the notice then reads "command marks and initial command not sent yet" (or "command marks not set up yet" without an initial command), and **Send now** types the setup, then the command. Older bash / zsh (before 5.1, such as macOS's `/bin/bash` 3.2) never type the setup blind either: if the startup files take longer than about 10 seconds, the same notice appears, and the setup still goes in by itself once the prompt shows.
- **SSH** — Remote terminal via SSH. See [SSH configuration](ssh.md) for authentication, jump hosts, X11 forwarding, and SFTP details.
- **Telnet** — Remote terminal via Telnet protocol. Configure host and port (default: 23). See [Telnet](telnet.md) for window size, terminal type, and auto-login.
- **Serial** — Connect to serial devices (USB-to-serial adapters, IoT, networking equipment). Configure port, baud rate, data/stop bits, parity, and flow control. Resizing the tab does not tell the device the new size (serial has no channel for it). See [Serial port setup](serial.md) for platform-specific instructions and [Terminal Size](serial.md#terminal-size).
- **Docker** — Choose how the connection gets its container:
  - **New container** (default) — pull the image, start a fresh container, and remove it on disconnect (unless turned off).
  - **Existing (running) container** — open a shell in a container you already started. Pick it from the list of the runtime's containers (grouped by Compose project) or type its name or ID. It is never stopped or removed.
  - **Compose service** — name a Docker Compose service as `project/service` (pick it from the list or type it). At connect time termiHub finds the service's running container by its Compose labels, so `docker compose up --force-recreate` or a scale change that renames the container does not break the connection. If the service runs several replicas, the running one with the lowest replica number (`com.docker.compose.container-number`) is used. If none is running, the connection fails with a "not found" error. This works for local and agent-hosted connections.
- **WSL** — Open a session in a Windows Subsystem for Linux distribution (Windows only).
- **FTP / FTPS** — File-transfer connection with a managed transfer queue.
- **Remote Desktop (RDP / VNC)** — Graphical remote-desktop session. Experimental; enable **Settings → General → Allow experimental features** to use it. VNC carries no audio (RFB has no standard audio channel); use RDP if you need the remote session's sound. Both can reach a server behind a bastion through their **SSH Tunnel** group (SSH host, port, username, and password, key file or ssh-agent authentication): termiHub opens an SSH local forward for the session, checks the SSH host key like any SSH connection's, keeps the SSH password in the credential store, and closes the tunnel with the session. The SSH connection can itself go through a SOCKS4, SOCKS5 or HTTP proxy (the group's Proxy rows); the proxy password is kept in the credential store too. Without the tunnel, a VNC or RDP connection can reach its server directly through a SOCKS4, SOCKS5 or HTTP proxy (its collapsed **Proxy** group, shown only with the tunnel off); the proxy password is kept in the credential store and asked for at connect time when a Proxy User is set. A proxy cannot be combined with connecting through an agent. For RDP, termiHub dials the tunnel or proxy itself and hands the RDP sidecar a local port: NLA and TLS still name the real server, and neither the SSH nor the proxy credentials ever reach the sidecar. An RDP server behind a connection broker or load balancer (a Windows RDS farm) works too: when the server redirects the connection, termiHub follows it to the server it names, up to three hops. The new server's certificate is checked before anything is sent to it, and you are asked about an unknown or changed one just as on a first connect. A redirect loop, a fourth redirect, or a redirect on a connection that runs through an SSH tunnel, proxy or agent ends the session with a message naming the server.
- **Remote agent** — Attach to a `termihub-agent` for background sessions on a headless server. The agent hosts a subset of the connection types; see [Connection Types on a Remote Agent](#connection-types-on-a-remote-agent).

## Connection Types on a Remote Agent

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

## VNC File Transfer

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

## Terminal Tabs

Open terminals appear as tabs with type-specific icons and optional colored borders. Actions:

- **Click** to switch, **drag** to reorder or move between panels
- **Right-click** a tab for: Save to file, Copy all, Clear terminal, Horizontal scrolling, Set color
- **Right-click** inside a terminal for: Copy selection, Paste, Select all, Find…, Copy all, Save
  to file…, Clear terminal, Split right, Split down, Rename…, Set color…, Horizontal scrolling. Each
  item shows its keyboard shortcut, including any you rebound.

Each connection also has terminal options: **horizontal scrolling** and **tab color**, configurable in the editor or via the tab context menu.

## Inline Images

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

## Split Views

Split the terminal area into multiple panels:

- Click the **Split** button in the toolbar, or **drag a tab** to the edge of a panel
- **Drag the divider** to resize panels
- **Close panel** (X) removes a panel and moves its tabs to an adjacent one
- Splits can be nested (horizontal within vertical and vice versa)
- Drag tabs between panels or to panel edges to create new splits

## Files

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

## Built-in Editor

Double-click a file in the file browser (or right-click > Edit) to open it in a Monaco-powered editor tab:

- Syntax highlighting with automatic language detection
- Search and replace (Ctrl+F / Ctrl+H)
- Save with Ctrl+S / Cmd+S, unsaved changes shown as a red dot
- Status bar shows cursor position, language, EOL type, tab size, and encoding

## Network Tools

termiHub has built-in **Ping**, **Traceroute**, **Ping sweep**, **Port check**, **DNS lookup**, **HTTP monitor**, **Wake-on-LAN** and **Open ports**. Each tool opens in a tab of its own; once it runs, the tab is named after its target (`Ping: db1`, `Port check: 10.0.0.0/24`). Open a tool from:

- **The Network tools view** in the Activity Bar — its quick actions open each tool empty, and it lists your HTTP monitors and this computer's open ports
- **The command palette** — type the tool's name, or another name for it (`nslookup`, `dig`, `tracert`, `mtr`, `scan ports`)
- **A connection's right-click menu** — **Network tools** ▸ Ping, Traceroute, DNS lookup or Port check opens the tool filled in with the connection's host (Port check also with its port)
- **A connection saved on a remote agent** — the same **Network tools** menu, and the tool then runs on that agent, where the connection connects from
- **A failed connect** — when a host is unreachable or its name does not resolve, the error offers **Ping host** or **Look up host** as the next step
- **A result row** — right-click a found host or an open port to ping it, check its ports, or start a new SSH or Telnet connection to it

Below each tool's heading, **Run on** picks where it runs: this computer or a connected remote agent, so you can test the network from the agent's side. Each result list can be copied or exported (**Export**), and finished runs are kept in the tool's **History** (stored only on this computer), where you can view, re-run or export them. Turn it off with the **Record network tool history** setting.

## Keyboard Shortcuts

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

Windows/Linux defaults use `Ctrl+Shift` or `Alt+Shift` so that common shell keys such as `Ctrl+W` and `Ctrl+B` still reach the terminal. Bare function keys such as `F1` and `F6` go to the program running in a focused terminal (htop, mc, nano, …); their `Ctrl` / `Cmd` variants work there too. Every shortcut can be rebound under **Settings → Keyboard → Keyboard shortcuts**. See [Keyboard Shortcuts & Conflict Avoidance](keyboard-shortcuts.md) for the reasoning and the prompt-navigation and focus keys.

## Settings

Click the **gear icon** > **Settings** to open the settings tab. termiHub stores configuration in a platform-specific directory. Override with the `TERMIHUB_CONFIG_DIR` environment variable:

```bash
TERMIHUB_CONFIG_DIR=./my-project/termihub-config pnpm tauri dev
```

The **Schedules** section of the Automations view shows every scheduled automation run with its rule, target hosts, next run and last result. Turn a schedule off or on, pause all schedules with one button, edit or delete a schedule. **Settings → Automation → Schedules** says how many there are and opens that list, also when the Automations view is hidden from the activity bar.

## Tips and Tricks

- **Quick connect** — Double-click any connection to open it immediately
- **Organize by project** — Use folders to group connections by project or environment
- **Color-code tabs** — Assign colors to distinguish production, staging, and dev
- **Share configs** — Use external connection files in a git repo for team-wide connection lists
- **Env var placeholders** — Use `${VAR}` so shared configs work across machines
- **Split for comparison** — Split the view to compare output from two sessions side by side
- **Auto-SFTP** — The file browser auto-connects to SFTP when you click an SSH tab
