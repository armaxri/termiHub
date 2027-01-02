# User guide

How to work with termiHub day to day: the window, connections, tabs, splits, tab groups and
windows, workspaces and session history, files, the built-in editor, network tools, automations,
plugins, themes, password storage, backups and the default shortcuts. For what termiHub can do at
a glance, see [Features](features.md); to install it, see [Installation](installation.md). When
something goes wrong, see [Logs and troubleshooting](logs-and-troubleshooting.md); for every
connection termiHub makes and everything it stores, see [Privacy](privacy.md).

## Interface Overview

termiHub uses a VS Code-inspired three-column layout:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="images/readme/main-window-light.png">
    <img src="images/readme/main-window-dark.png" alt="The termiHub main window: the Activity Bar on the far left, the Connections sidebar beside it, and two terminals side by side in the Terminal View, with the status bar below.">
  </picture>
</p>

- **Activity Bar** — The narrow left column with icon buttons for the sidebar views: Connections, File browser, Recent sessions, Workspaces, Automations, Services (SSH tunnels and file servers), Network tools and Plugins. At the bottom, the **Log Viewer** button opens the live log, and the gear menu holds **Open settings**, **Customize layout…**, **Open connections** and **Updates**; under **Help**, **Open command palette…**, **Show keyboard shortcuts**, **Documentation**, **Release notes**, **Log viewer**, **Crash reports…**, **Export diagnostics…**, **Report a problem…** and **About termiHub**; and **New window**, plus **Quit termiHub** on Windows and Linux. Click an active icon to toggle the sidebar; right-click the bar to hide or show views. When the window is too short for every icon (a small window, the Transfers panel open, a large interface size), the ones that do not fit move into **More views** (**…**) above the gear; the gear, Connections and the open view always stay in the bar.
- **Sidebar** — Shows the view selected in the Activity Bar. Drag its edge to resize it. In a narrow window it is drawn narrower so the terminal keeps about 40 columns; your width comes back when the window grows again. When even its narrowest width would leave the terminal less (a small window at a large interface size), the sidebar steps out of the row: click an Activity Bar icon to open that view as a panel over the terminal, and close it with Escape, a click outside it or the same icon. The sidebar toggle in the terminal toolbar says when this is the case. Your sidebar layout comes back as you left it when the window grows.
- **Terminal View** — The main area with a tab bar, terminal content, toolbar (New terminal, Split, Close panel), and status bar. **+** opens the default shell; the **▾** beside it lists every installed shell, and on Windows each WSL distribution, and opens the one you pick.
- **Status bar** — The strip along the bottom of the window. Besides the active tab's details, it shows a chip while there is something to count. The services chip counts what runs and what needs a look ("2 services running", "1 service error"); a click shows the first service that needs a look, or opens the Services view. The agents chip counts your remote agents ("1 agent connected · 1 failed", "2 agents · 1 update"); a click shows the agent that failed, needs an update or reconnects. The plugins chip counts the installed plugins and names a failed, crashed or blocked one ("5 plugins · 1 failed"); a click shows that plugin, or opens the Plugins view. A red dot marks an error, an amber one something that waits. Saved passwords, schedules, automations, monitoring and background sessions have their own items, described in their sections.

## Managing Connections

1. Click **Connections** in the Activity Bar, then **New** → **New connection**
2. Fill in Name, Folder, Type (Local shell / SSH / Serial / Telnet / Docker / WSL / FTP, plus RDP / VNC when experimental features are enabled), and type-specific settings
3. Click **Save**

**Right-click** a connection for: Connect, **Connect in new panel** (splits the active panel and opens the session there, as in Recent), **Browse files** and **Open transfer view** (for a type that has a file system; see [Files](#files)), **Network tools** (Ping, Traceroute, DNS lookup, Port check on the connection's host; for a connection with a host), **New tunnel…** (SSH; opens the tunnel editor with this connection chosen), Edit, Duplicate, Copy, Move, Delete. **Double-click** to connect immediately. With several connections selected, the menu names the count: **Connect 3** opens each of them in its own tab, **Connect 3 in new panel** opens all of them in one new panel, and **Enter** on a selected row does the same as Connect 3.

**Search for a host you have not saved** — Type a host such as `ops@newhost.example` or `db01:2222` into the Connections search. When nothing matches, the message offers **Connect to …** (an SSH quick connect, as in Recent) and **Save as new connection…** (opens the editor with the host, user and port filled in). The command palette offers the
same two buttons for a host it finds nothing for, and <kbd>Enter</kbd> there connects.

**Folders** — Create folders via the toolbar icon. Drag and drop connections between folders. Deleting a folder moves children to the parent.

**Import & Export** — Imports are one-time steps, so they all live on **Settings → Import & migration**: import hosts from your `~/.ssh/config`, onboard hosts from a CSV / host inventory, import or export connections as a JSON file, and migrate from **MobaXterm** or **PuTTY** (described in [Importing from MobaXterm](#importing-from-mobaxterm) and [Importing from PuTTY](#importing-from-putty) below). **Import or export…**, last in the toolbar's **⋯** menu of Connections, Workspaces and Automations, opens that page at the list's own section. **Export connections…**, **Export automations…** and **Export workspaces…** each open a list of what goes into the file, in its folders, with everything ticked: untick what should stay out (a folder's box ticks or unticks all that is in it, the box at the top all of them). An export of part of the connections takes only the folders those connections are in; the connection export still asks whether credentials go into the file, encrypted. **Import connections…** first says how many connections in the file are new and names the ones already here, which are skipped; the result toast offers **Show** and **Undo**. A file that is not a connections export says so and offers **Choose another file…**, or **Restore backup…** for a backup. To move all app data to a new machine, use **Settings → Backup & restore**. Your preferences have rows on the same page: **Export settings…** and **Import settings…** open Back up and Restore with only **Settings** ticked (appearance, terminal, keyboard and the rest, without connections or passwords), and **Import / export keyboard shortcuts** and **Import / export themes** work exactly like the buttons on **Settings → Keyboard** and **Settings → Appearance**; **Export theme…** lists your custom themes, the one in use ticked. In the connection editor, **Fill from ~/.ssh/config…** fills in the SSH connection you are editing from one host of your OpenSSH config. The jump-host section's **Fill chain from ~/.ssh/config…** opens the same list. Once your config has more than eight hosts, a search box above the list finds one by alias, host name or user. The list includes the hosts of files your config pulls in with `Include`. If the config cannot be read, the dialog says why, for example a file without read permission, and **Try again** reads it again. Two common `ProxyCommand` forms are taken over: `ssh -W %h:%p bastion` (also with `-q`, `-p`, `-l`, `-i`, `-J` or `user@bastion`) becomes a jump host, resolved through the same config like a `ProxyJump`, and `nc -X 5|4|connect -x proxy:port %h %p` (or `ncat --proxy proxy:port --proxy-type socks5|socks4|http %h %p`) fills in the connection's **Proxy** settings; the host's row shows the route (`via bastion`, `via SOCKS5 proxy proxy:1080`). Both list, under each host, the settings termiHub cannot take over: any other `ProxyCommand` (the connection then goes directly to the host: such hosts start unselected and **Select all** leaves them out, and **Fill from ~/.ssh/config…** asks before taking one), a `HostKeyAlias` or a separate known-hosts file (you may be asked to trust the host key again), and any `IdentityFile` after the first.

**External connection files** — Load shared connection configs from external JSON files (e.g., from a git repo). Add them under **Settings → External files → External connection files**. External connections appear read-only with a git-folder icon.

**Environment Variable Placeholders** — Use `${VAR}` syntax in any connection field to substitute environment variables at connect time (e.g., `${HOME}/.ssh/id_rsa`). Unknown variables expand to an empty string. A leading `~` is also expanded to the user's home directory.

### Importing from MobaXterm

The import lives under **Settings → Import & migration**. It always shows a preview first and creates nothing until you click **Import**.

- **Finding the file** — The settings page tells you whether it found your MobaXterm configuration (on Windows: `%APPDATA%\MobaXterm\MobaXterm.ini` for the installed edition, or a `MobaXterm` folder in your Documents). **Import from MobaXterm…** opens a preview of it right away. On any OS — and for the portable edition, whose `MobaXterm.ini` sits next to its `.exe` — click **Choose file…** and pick a `MobaXterm.ini` or an exported `.mxtsessions` file (MobaXterm: right-click **User sessions** → **Export all sessions to file**). Files in UTF-8 or MobaXterm's Windows-1252 encoding are both read.
- **Sessions** — SSH (host, port, user, private key), Telnet, Serial, RDP, VNC, FTP, SFTP (imported as SSH), local shell and WSL sessions are importable; anything else (Browser, Mosh, XDMCP, Rsh, File, S3) is listed as **Not imported** with the reason. MobaXterm's folder tree is recreated under the target folder you pick, existing folders with the same name are reused, and names that already exist get a "(2)" suffix. Path placeholders in key paths (`_ProfileDir_`, `_MyDocuments_`, `_CurrentDrive_`, …) are resolved for this computer.
- **Gateways** — SSH gateways become the SSH connection's jump-host chain; a single VNC or RDP SSH gateway becomes that connection's jump host.
- **Login command** — An SSH session's "Execute command" becomes the connection's **Initial command**, run once after connecting.
- **Proxy** — An SSH session's SOCKS4, SOCKS5 or HTTP proxy becomes the connection's **Proxy** settings (type, host, port and user); a VNC session's becomes the VNC connection's own **Proxy** settings (with a single SSH gateway, they dial that jump host). Enter the proxy password after import.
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

Every type's connection editor uses the same groups, in the same order, so a setting sits in the
same place whatever the type: **Connection** (what to connect to: host and port, the serial port,
the container, the shell or the WSL distribution), **Authentication**, the **Jump host** section
where the type has one, the type's own options (such as **Telnet options**, **RDP options**,
**Line settings** or **Environment**), then the collapsed **Advanced** group with the connect
timeout, keepalive, auto-reconnect and terminal type, and the collapsed **Proxy** group where the
type can use one. The `${VAR}` hint sits once, at the first field that expands it.

- **Local shell** — Opens a local terminal using an auto-detected shell (zsh, bash, sh on macOS/Linux; PowerShell, cmd, Git Bash on Windows). Pick the shell in the connection editor's **Shell** field, which lists the detected shells with the default marked; **Refresh** beside it looks again. For a shell termiHub does not detect (tcsh, ksh, a shell under a custom prefix, a wrapper script), type its path into the same field; termiHub checks it as you type and says when the file is missing, a folder or not executable. A saved shell that is no longer installed says so under the field. **Settings → General → New terminal starts in** picks where it starts: **Folder of the current terminal** (the default) opens it in the folder of the local or WSL terminal you are in, when termiHub knows that folder; otherwise, and with **Home folder**, it starts in your home folder or in the active workspace's default directory, which always comes first for a local shell. A WSL terminal's folder only carries over to the same distribution. **Settings → General → Default shell** picks the shell **New terminal** opens: a detected shell or, on Windows, a WSL distribution (which opens as a WSL tab); a distribution that is no longer installed shows as "(not found)". To open another shell once, without changing the default, use the **▾** beside the toolbar's **+**, the **▾** beside an empty window's or empty panel's **New terminal**, **New ▾ → New terminal** in the Connections sidebar, or the command palette's **New terminal: …** entries (such as **New terminal: Fish**; type `fish`, `pwsh` or `ubuntu`). All of them list the same shells in the same order. The menus end with **Choose default shell…**, which opens **Settings → General → Default shell** with the setting focused. The Default shell's **Other shell…** option takes such a path the same way and warns when the file is missing, a folder or not executable. A connection's **Initial command** is typed once the shell waits at its prompt, never into a question an rc file asks during startup. bash and zsh from 5.1 announce their prompt by turning bracketed paste on; if you turned it off (`unset zle_bracketed_paste`, `set enable-bracketed-paste off`), the tab shows "Waiting for the shell prompt — initial command not sent yet" after about 10 seconds. Choose **Send now** to type the command at once, or **Hide** the notice to leave it unsent. termiHub never sends it on its own; the notice goes away by itself if the prompt appears and the command goes out. With **Command marks** on, the shell-integration setup waits for the same prompt, and the initial command waits for the marks it brings: the notice then reads "command marks and initial command not sent yet" (or "command marks not set up yet" without an initial command), and **Send now** types the setup, then the command. Older bash / zsh (before 5.1, such as macOS's `/bin/bash` 3.2) never type the setup blind either: if the startup files take longer than about 10 seconds, the same notice appears, and the setup still goes in by itself once the prompt shows.
- **SSH** — Remote terminal via SSH. See [SSH configuration](ssh.md) for authentication, jump hosts, X11 forwarding, and SFTP details.
- **Telnet** — Remote terminal via Telnet protocol. Configure host and port (default: 23). A console server behind a bastion is reached through the same **Jump host** section as SSH: one or more hops, each typed in or a saved SSH connection. See [Telnet](telnet.md) for jump hosts, window size, terminal type, and auto-login.
- **Serial** — Connect to serial devices (USB-to-serial adapters, IoT, networking equipment). Configure port, baud rate, data/stop bits, parity, and flow control. Resizing the tab does not tell the device the new size (serial has no channel for it). See [Serial port setup](serial.md) for platform-specific instructions and [Terminal Size](serial.md#terminal-size).
- **Docker** — **Start from** sets how the connection gets its container; **Runtime** (Auto, Docker or Podman) comes before the container lists, because they come from that runtime:
  - **New container** (default) — pull the image, start a fresh container, and remove it on disconnect (unless turned off).
  - **Existing container** — open a shell in a container you already started. Pick it from the list of the runtime's containers (grouped by Compose project, running ones first) or type its name or ID. Stopped containers are marked **Stopped**; when you pick one, the editor notes that termiHub offers to start it when you connect (**Start container and connect**). It is never stopped or removed.
  - **Compose service** — name a Docker Compose service as `project/service` (pick it from the list or type it). At connect time termiHub finds the service's running container by its Compose labels, so `docker compose up --force-recreate` or a scale change that renames the container does not break the connection. If the service runs several replicas, the running one with the lowest replica number (`com.docker.compose.container-number`) is used. A service with no running replica is marked **Stopped** in the list, and the editor notes that termiHub offers to start it when you connect. Connecting to it then shows **Compose service not running** with **Start service and connect**, which starts the replica a connect would pick (the lowest replica number) and opens the shell in it. A service with no containers at all fails with "Container not found". This works for local and agent-hosted connections.
  - **Shell** suggests Auto (bash when the container has it, else sh), bash, sh, zsh and ash; you can also type any other shell or path.
  - **User** sets who the shell runs as, like `docker exec --user`: a name or UID, optionally with a group (`node`, `1000`, `1000:1000`). In a new container the container runs as that user too. Leave it blank for the image's default user. A user the container does not have fails with "Couldn't start the shell" and a hint naming the user.
  - **Initial command** runs once the shell waits at its prompt, as for local, WSL and SSH sessions (for example `source venv/bin/activate`). **Command marks (shell hook)** types the hook into bash or zsh once the prompt is up and keeps it off the screen; other shells get nothing.
  - In a Docker tab, the status bar names the runtime and what the shell runs in, as the connect screen does: `Docker: shop-web-1` (a container), `Docker: shop/web` (a Compose service), the image for a new container, or `Podman: …`. Hover it for the shell, the user, the start directory and, on a remote agent, the agent. While the session is down it greys and says so ("Process exited", "Reconnecting").
- **WSL** — Open a session in a Windows Subsystem for Linux distribution (Windows only). Distribution lists the installed distributions. With none installed, the form shows the `wsl --install` command and a Refresh button. If termiHub cannot read the list (the WSL service fails to start, a policy blocks `wsl.exe --list`, or it does not answer within 5 seconds), the form names the reason and you can type the distribution's name instead. **User** sets who the shell runs as, like `wsl -u` (for example `root` for `apt`); leave it blank for the distribution's default user. termiHub checks the user exists before it starts the shell; a user the distribution does not have fails with "Couldn't start the shell" and a hint naming the user.
- **FTP / FTPS** — File-transfer connection with a managed transfer queue.
- **Remote Desktop (RDP / VNC)** — Graphical remote-desktop session. Experimental; enable **Settings → General → Allow experimental features** to use it. VNC carries no audio (RFB has no standard audio channel); use RDP if you need the remote session's sound. Both can reach a server behind a bastion through the same **Jump host** section as SSH: one or more hops, each typed in or a saved SSH connection, with the same password, key file or ssh-agent sign-in. termiHub opens an SSH local forward on the last jump host for the session, checks every host key like any SSH connection's, keeps hop passwords with the saved passwords, and closes the forward with the session. With jump hosts, **Host** and **Port** name the server as the last jump host sees it (`127.0.0.1` is that jump host itself). A VNC or RDP connection can also go through a SOCKS4, SOCKS5 or HTTP proxy (its collapsed **Proxy** group): without jump hosts it dials the server, with jump hosts only the first jump host, as for SSH. The proxy password is saved and asked for at connect time when a Proxy User is set. A proxy cannot be combined with connecting through an agent. For RDP, termiHub dials the jump hosts or proxy itself and hands the RDP sidecar a local port: NLA and TLS still name the real server, and neither the SSH nor the proxy credentials ever reach the sidecar. An RDP server behind a connection broker or load balancer (a Windows RDS farm) works too: when the server redirects the connection, termiHub follows it to the server it names, up to three hops. The new server's certificate is checked before anything is sent to it, and you are asked about an unknown or changed one just as on a first connect. A redirect loop, a fourth redirect, or a redirect on a connection that runs through jump hosts, a proxy or an agent ends the session with a message naming the server.
- **Remote agent** — Attach to a `termihub-agent` for background sessions on a headless server. Experimental; enable **Settings → General → Allow experimental features** to use it. An agent is not a connection type: you add it in its own **Remote agents** section (see [Set up a remote agent](#set-up-a-remote-agent)), then create connections on it. The agent hosts a subset of the connection types; see [Connection Types on a Remote Agent](#connection-types-on-a-remote-agent).

**FTP / FTPS details.** Choose the **TLS mode**: **None (plain FTP)**, **Explicit (STARTTLS)** or
**Implicit** (the port switches to 990), right under the host and port; a warning under it says
that plain FTP is cleartext, and it goes away once you choose FTPS. **Use anonymous login**
hides the username, password and **Save credentials**. With **Save credentials** on, the password
is kept in your saved passwords and the next connect does not ask, as for SSH. Under **FTP options**, pick passive or active mode, binary or
ASCII transfers and an initial folder; the collapsed **Advanced** group holds the connect timeout
and a keep-alive interval (0 turns it off). An FTP connection opens straight into the file
browser; it has no terminal. Before a plain-FTP connect, an **Insecure connection** dialog says
that the username, password and files travel in cleartext: choose **Connect anyway**, or tick
**Don't warn again for this connection**.

An FTP tab's menu and the maximized view's title menu offer **Disconnect** while it is connected,
and **Reconnect** once you disconnected or the connect failed, as a terminal tab's menus do.
Closing a connected FTP tab asks first, under **Ask before closing a live session**; closing
disconnects the file browser from the server. Closing several tabs, closing the window and
quitting list a connected FTP tab too. While an upload or download runs on the tab, these dialogs
name it, because closing stops it.

## Connecting

Every connection type connects behind the same screen over its tab. It shows the target, a list
of steps with the current one highlighted, the latest status line, and a ring that fills toward
the timeout with the time elapsed and left. The steps depend on the type:

| Type                         | Steps                                           |
| ---------------------------- | ----------------------------------------------- |
| SSH                          | Resolve, Connect, Host key, Authenticate, Shell |
| Telnet                       | Resolve, Connect, Session                       |
| Serial                       | Open port, Session                              |
| Docker (new, uncached image) | Pull image, Session                             |
| On a remote agent            | Agent, Start session                            |
| Local shell, WSL, plugins    | Start session                                   |

After 20 seconds a
line says the host may be slow to respond or unreachable. **Abort** stops the connect and keeps
the tab open; **Retry now** skips a wait for the agent or the next automatic try. A failed
connect shows the reason with a hint, **Retry** and **Close tab**. Restoring a background
session shows "Restoring session…" on the same screen. Host-key, password and one-time-code
prompts still open as dialogs.

## Background Sessions

A saved SSH, local shell, Docker, WSL or serial connection can run without a tab. Its row in the
Connections sidebar shows one action on hover: **Start session** while it is stopped, **Attach new
tab** while it runs. Its "…" and right-click menu offer:

- **Start session** — start it in the background, with no tab.
- **Attach new tab** — open a tab on the running session; several tabs can attach to it.
- **Stop session** — end it, after a confirmation. Attached tabs stay open, disconnected.

Closing an attached tab leaves the session running. The tab closes at once, and a notice says
where the session keeps running, with **Reattach** (a tab on the same session again) and **Show in
sidebar**. To be asked first, turn on **Settings → Safety prompts → Ask before closing a background
session tab**. A background session on this computer ends
when termiHub quits. On a remote agent, turn on **Background session** in the connection's
editor: the session then lives on the agent, keeps running when termiHub closes or this computer
restarts, and shows ∞ after its name: full colour while it runs, dimmed while it is stopped. The status bar counts the running background sessions; click it
to open the Connections sidebar.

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

- **RDP / VNC via a tunnel:** the remote-desktop session still runs on your computer. Only its network connection goes through the agent, so the RDP / VNC server must be reachable **from the agent host** (enter its host and port as the agent sees them). The session ends with its tab and cannot outlive a restart. With Auto-Reconnect on, a session that loses the agent reconnects through the tunnel once the agent is back. RDP / VNC jump hosts are not available under an agent. The RDP / VNC password is never stored on the agent host: it is saved on this computer (with **Save credentials** on in the connection editor) or asked for when you connect.
- **Why no plugin types on the agent:** the agent does not load plugins.
- **Survives an agent restart:** most agent sessions run in a separate session process on the server, so they keep running if the agent itself restarts. Telnet and FTP sessions run inside the agent and end when it restarts.

## Remote Agents

Remote agents are experimental. The **Remote agents** section of the Connections sidebar shows
only while **Settings → General → Allow experimental features** is on.

### Set up a remote agent

termiHub installs the agent on the server for you over SSH. You need an SSH login on the server;
the agent runs as that user.

1. Turn on **Settings → General → Allow experimental features**.
2. In the **Connections** sidebar, click **New remote agent** (the **+** in the **Remote agents**
   section header). For a server you already have as an SSH connection, choose **Use as remote
   agent…** in that connection's right-click or … menu instead: the editor opens with its host,
   port, user, sign-in method, key path and shared credential copied (never a password). A
   connection that goes through a jump host says so: the agent connects to the server directly.
3. On the **Connection** tab, enter the server's SSH host, port, user and authentication, or use
   **Fill from ~/.ssh/config…** beside **Host** to copy them from one OpenSSH config entry.
   **Test** checks that this SSH sign-in works, without saving or touching the agent. Then
   click **Save and connect** (or **Save** to connect later).
4. On a server without the agent yet, the new agent's row says the agent is not installed.
   Click **Set up agent** (also in the agent's … menu as **Set up agent…**).
5. The setup dialog detects the server's system and says it in one line (for example "For
   Linux on ARM (aarch64)"). Pick **Where the agent comes from** (**Download from GitHub**
   fetches the build that matches this termiHub; **Use local file** sends an agent file you
   already have), then click **Start setup**. The build and the install path sit under
   **Details**, which opens by itself when no agent is built for the server's processor or
   you pick a local file. A local file with a `.sig` signature file next to it
   (`termihub-agent.sig`) is checked: a valid termiHub signature shows it as verified, and a
   signature that does not verify stops the setup. Without a signature, termiHub cannot verify
   the file, so the dialog says so and asks you to confirm that you trust it before it installs
   it. The agent's row then shows an **Unverified** badge. To fix it, choose **Replace with
   verified agent…** in the row's menu, connected or not: setup opens on **Download from
   GitHub**, which installs a signed agent.
6. If the setup fails, the dialog says what went wrong, with the fix as a button: **Edit agent…**
   for a rejected sign-in, **Change install path** when the host refuses the write. **Retry**
   tries again. While **Start setup** cannot run yet, the dialog says why beside it.

termiHub uploads the agent over SFTP and runs a setup script in a terminal tab, so you can follow
each step. When it finishes, termiHub says "Agent installed on …" and the agent's row offers
**Connect**. Once it is connected, add connections on it with the **+** on its row.

- **Supported servers:** linux-x64, linux-arm64, linux-armv7, macos-x64, macos-arm64, windows-x64
  and windows-arm64.
- **Where it goes:** `~/.local/bin/termihub-agent` by default; on Windows always
  `%LOCALAPPDATA%\termiHub\agent\termihub-agent.exe`.
- **No service:** termiHub starts the agent over SSH when it connects, so it installs no
  service. Agent setup removes a root `termihub-agent` systemd service if one is present, and
  may ask for your `sudo` password for that.

What the agent stores on the server, and how to remove it, is in
[Privacy](privacy.md#on-servers-running-the-agent).

### Agent settings and updates

**Agent settings.** The editor of a remote agent has two tabs. **Connection** holds how termiHub
reaches the agent: host, port, user, authentication and the agent binary. **Agent** holds what
the agent does once it runs:

- **Features** — each switch turns one feature off for this agent's sessions only:
  - **System monitoring** — off: the status bar shows no CPU, memory or disk numbers for them.
  - **File browser (SFTP)** — off: the File browser stays closed for them and says "Turned off in
    this agent's settings." with **Edit agent**. **Browse files** and **Open transfer view** leave
    their menus, and the transfer view does not offer them.
  - **Docker sessions** — off: **Docker** leaves the Type list of the agent's new connections,
    and the Type field says why, with **Edit agent**. The agent itself refuses to start a Docker
    session while the switch is off.
- **Session defaults** — **Default shell** (picked from the shells the agent reports while it is
  connected; empty means auto-detect) and **Starting directory**. **New shell session** (agent
  menu and command palette) opens in both. A default shell the agent does not list falls back to
  the first shell it lists; an empty starting directory leaves the shell's own default. While the
  agent is offline the field says so and offers **Connect agent**.
- **Background sessions** — the scrollback buffer the agent keeps per background session
  (1–64 MiB, for sessions started after the change).
- **Diagnostics** — the agent's **Log level** and **Verbose protocol tracing**. Both apply at once
  while the agent is connected, and on every connect. Verbose protocol tracing logs every message
  between termiHub and the agent, with passwords, passphrases, keys and tokens removed. A
  `RUST_LOG` set on the agent host overrides the log level.

These settings are saved with the connection on this computer, never on the agent host, and sent
to the agent when it connects.

**Updating an agent.** Each agent row shows the agent's version and one badge: **Up to date**,
**Update available**, **Update required** (this termiHub cannot work with that version) or
**Updating…**. **Update agent…** in the agent's … menu opens **Update agent on …** with the
installed and available versions. An agent too old to connect is updated over SSH: its dialog
opens with the same versions and keeps where the agent comes from, the build and the install
path folded under **Details**. An agent that needs an update before it works offers
**Update agent…** as its row's action and first in its menu, with a red line under the row
naming the fix; its new sessions and connections wait until it is updated. When other termiHubs are connected to the same agent, the
dialog lists them and the button reads **Tell other termiHubs and update**: they are told, and
their sessions reconnect on their own when the agent is back. A termiHub whose agent is updated
by someone else says "… is being updated by another termiHub…".

When the host runs a root `termihub-agent` systemd service, an update removes it if the host
allows `sudo` without a password. Otherwise a warning strip under the agent's row says
the service is still running as root. **Set up agent…** opens agent setup, which removes the
service and asks for your `sudo` password. **Copy command** copies the command that removes it,
to run as root; **Or remove it as root** shows that command. The strip stays, also after a
restart of termiHub, until a setup or a later update finds the service gone.

When an update is ready while sessions run on the agent, a strip under the agent's row offers
**Update when sessions close** (the update then waits for the last session to close; **Cancel**
withdraws it) or, with no sessions open, **Restart agent and update**. **Later** hides the strip.
While the update waits, the strip says what it waits for, such as "Waits for 2 sessions (1
unattached, 1 in another termiHub).", and the count opens **Running sessions…**. Sessions can
run for a long time, so both strips also offer **Stop sessions and update now…**: it lists every
session that ends and who holds it, asks first, then ends them and updates the agent.

## Remote Desktop Sessions

RDP and VNC sessions open in a tab of their own, in the same tab bar as terminals. A toolbar at
the top of the session offers **Send Ctrl+Alt+Del**, **Send Windows key** (⌘ is sent as Ctrl),
**Clipboard**, **Files**, the **Scaling** menu, the monitor view, **Full screen** (**Exit full
screen** while the session fills the screen), **More actions** and **Disconnect**, which is always
last. A view-only session shows **View only** next to the host name. When the Files route has a
problem, the Files button carries a warning triangle.

The tab's menu and the maximized view's title menu offer **Disconnect** while the session is
connected, and **Reconnect** once it has ended or failed, as a terminal tab's menus do. Closing a
connected remote desktop asks first, under **Ask before closing a live session**. Closing only
disconnects it: programs on the remote computer keep running. Closing several tabs, closing the
window and quitting list a connected remote desktop too. While an upload runs through the
tab's **Files**, these dialogs name it, because closing stops it.

- **Scaling** — the toolbar names the current mode; its menu lists **Fit to tab** (scale, keep
  the aspect ratio), **1:1 pixel** (native size, scroll when larger) and **Match window** (ask
  the server for the tab's size, and again when the tab resizes, where the server supports it),
  with the current one ticked.
- **Monitors** — **Single**, **All local displays** (one remote monitor per display of this
  computer) or **Custom count**. A multi-monitor session shows the whole desktop in one tab; the
  toolbar switches between all monitors and one monitor at a time.
- **Keyboard** — while the session has focus, every key goes to the remote machine. Press the
  release chord (by default Ctrl+Alt+Shift) to give the keyboard back to termiHub; see
  [Keyboard Shortcuts & Conflict Avoidance](keyboard-shortcuts.md#remote-desktop-vnc--rdp-keyboard-capture).
- **View only** — watch the session without sending keyboard or mouse input.
- **Clipboard sync** (on by default) — text copied here or on the remote desktop is shared; VNC
  also shares images.
- **Clipboard panel** — the toolbar's **Clipboard** button opens one section each for **Text**,
  **Image** and **Files**. **Send … to remote** moves data from this computer to the remote;
  **Copy … to this computer** moves it the other way. When the remote copies new text while you
  edit the box, **Use it** puts that text in the box.
- **Auto-reconnect** (in the editor's collapsed **Advanced** group, with the connect timeout) —
  after an unexpected drop, termiHub retries up to 10 times with a growing delay, then offers
  **Reconnect**.
- **RDP options** — **Domain**, **Security** (**Auto**, **NLA (CredSSP)** or **TLS**), colour
  depth, **Redirect audio output**, **Redirect a local drive** (a shared folder, with a drive
  name), **Receive clipboard files** (into that shared folder) and **Paste local files into
  remote**.
- **VNC options** — **Display number**, **Encoding** (ZRLE or Raw), **Quality** (lossless or
  JPEG levels), **Show remote cursor**, and how a TLS certificate is checked (**System trust
  store**, **Accept self-signed (insecure)** or **Custom CA bundle**).

## VNC File Transfer

VNC itself has no portable file transfer (the RFB clipboard's file format was never defined, and
the vendor extensions only work between one vendor's own viewer and server). termiHub instead
moves files over the side channel the VNC connection already has:

- **Jump host** — when the connection goes through jump hosts, files travel over SFTP on the
  SSH session to the last jump host. There is no second login, and the host key was already
  checked when the connection was made. Files land on **that jump host**.
- **Agent** — when the connection is hosted under a remote agent, files go through the agent's
  file service and land on the **agent host**.
- **Linked SSH connection** — a direct VNC connection (no jump host, no agent) can name a saved
  SSH connection under **File transfer → File transfer via**. termiHub then opens that
  connection's own SSH session — its saved password or key, its jump hosts, and the usual
  host-key check — and moves files over SFTP on it. Files land on **that connection's host**.
  The picker preselects an SSH connection on the VNC host, and warns when the hosts differ. If
  no password or key passphrase is saved for it, termiHub asks for it the first time you open
  **Files**, drop files or click **Retry** (with **Save password**, as when connecting) and keeps
  it for that VNC session. If the SSH connection is deleted, file transfer is unavailable until
  you pick another one.
- **Direct connection** — a VNC connection with none of these has no file transfer.

Precedence when more than one applies: agent, then jump host, then the linked SSH connection.

Turn it on per connection with **File transfer → Allow file transfer over the side channel**
(off by default) and optionally set a **Default folder** (empty means `~/Desktop` when it
exists, else your home folder). View-only sessions never transfer files.

In a session, drag files or folders from your desktop onto the VNC screen: the overlay names the
exact folder and host the files go to before you drop. Or use the toolbar's **Files** button
(**Upload files…**, or **Upload to folder…** to pick another folder for this session). Uploads
appear in the Transfers queue with progress and can be cancelled; closing the session cancels
them. Folders upload recursively, symbolic links are skipped, and a name clash keeps both files
(`notes (1).md`) — nothing is overwritten. Unlike the File Browser, a remote desktop upload does not
ask about clashes: a drop never puts a question over the desktop, and the **Files** popover says
"Name clashes keep both files". If the SSH host is not the desktop host (for example a
bastion, or a linked SSH connection on another machine), every label names the SSH host, because
that is where the files go. When the SSH server
refuses SFTP, the Files button shows a warning dot and VNC keeps running.

To fetch files back, use **Files → Browse remote files…**: the regular File Browser opens on the
same SSH or agent host, at the upload folder, with a line at the top naming the account, host and
carrier. Download works as in any File Browser: you pick the local folder, the file runs in the
Transfers queue, and remote names are sanitised before they touch your disk. **Upload to folder…**
lets you browse that host's folders instead of typing a path (a typed folder is checked before you
pick files, and a folder that cannot be listed says why and offers **Retry**), and the upload summary's **Reveal**
opens the browser at the destination. The browser closes with the session; view-only sessions
have no entry point.

## Terminal Tabs

Open terminals appear as tabs with type-specific icons and optional colored borders. Actions:

- **Click** to switch, **drag** to reorder or move between panels
- **Rename** a tab in place: press <kbd>F2</kbd> on the focused tab, double-click it or choose
  **Rename** in its menu. <kbd>Enter</kbd> or clicking elsewhere saves, <kbd>Escape</kbd> cancels,
  and an empty name brings back the tab's own name (the connection's). A zoomed tab, which has no
  tab strip, renames in a small dialog.
- **Right-click** a tab for its menu: Rename, Pin tab (Unpin tab on a pinned one), **Session ▸**
  (Start broadcasting input…, Log session output, Start recording in “tab”), Run automation…, End
  session (or Disconnect), Maximize panel, **Text size ▸**, Horizontal scrolling,
  the Move items, **Output ▸** (Copy all, Save to file…, Open in editor), Clear terminal, Reset
  terminal, Set color… and the Close items. The terminal's right-click menu shows the same items.
  Broadcast, logging and recording read and show their key as in the toolbar's **More terminal
  actions** menu and the command palette; started from a tab's menu, logging and recording act on
  that tab.
- **Save to file…** in **Output ▸** saves what the terminal shows to a text file, proposing the
  tab's name and the time as its name (`web-20261205-090407.txt`). A notice names the saved file
  with **Open** (in termiHub's editor) and **Show in folder**, as a stopped session log does. If
  the file cannot be written, a notice says why and offers **Retry**; an empty terminal says
  there is nothing to save yet.
- **Reopen closed tab** brings back the tab you closed last: `Ctrl+Cmd+T` (macOS) or
  `Alt+Shift+T` (Windows, Linux), the command palette, the first of the Close items in every tab
  menu, or **Reopen “name”** in an empty window or panel. Press it again for the tab closed before
  that; termiHub remembers the last 20. The tab returns to its panel and place, with its colour and
  pin. If that panel is gone, it opens in the panel you are in. Terminals start a new session (without
  their start command), file editors open the file again from disk (unsaved changes are not kept),
  and file browsers, remote desktops, network tools, file transfer views and Settings open as they
  were. A tab that cannot come back, such as an unsaved scratch editor or a connection editor, is
  named instead of an older tab being reopened: the notification says why (for example, it had no
  file to open again) and that pressing the key again reopens the tab closed before it.
- **Paste safety** — A paste asks first when it would do more than insert text: several lines into
  a terminal whose program has bracketed paste off (each line would run as it arrives), a very
  large paste, or a paste holding control characters such as ESC, `^C` or `^D`. The confirmation
  shows the paste in a numbered, scrolling preview of up to 500 lines, with a count of the lines
  not shown. Control characters show as `␛`, `^C` and so on; the lines that hold them are named
  ("on lines 9 and 11"), their numbers are marked, and the preview opens on the first of them. It
  offers **Paste as one line** and **Paste without control characters**.
- **Clear terminal** removes the scrollback and the output above the prompt, and moves the prompt
  line (with anything typed on it) to the top. While a full-screen program such as vim, htop or
  less is running, Clear leaves its screen alone and says so.
- **Reset terminal** fixes a terminal a program left garbled: line-drawing characters instead of
  text, a stuck mouse mode, a hidden cursor or a full-screen program's screen left behind. It keeps
  the scrollback and the session, and asks the program to redraw. It is also in the command
  palette, and can be given a shortcut under **Settings → Keyboard**.
- **Text size**: **Increase terminal text size** and **Decrease terminal text size** under **Text
  size ▸** in the tab menu and the terminal's right-click menu change that tab's text size by 1 px
  for this session, as `Cmd+=` / `Cmd+-` (macOS) or `Ctrl+=` / `Ctrl+-` (Windows, Linux) do.
  `Cmd`+wheel (macOS), `Ctrl`+wheel (Windows, Linux) and a trackpad pinch over the terminal do the
  same, unless the program in it uses the mouse (tmux, vim with mouse on), which then gets the
  wheel. While a tab's size differs from the setting, the tab and the **Text size** row show it ("13 px"); hover the
  tab's mark for the reset key. Clicking the mark selects the tab and opens a small menu with
  **Reset to 13 px** (your setting's size), which offers **Undo** for a few seconds; **Reset
  terminal text size** under **Text size ▸** does the same (it is greyed out while the tab follows
  the setting).
- **Tab marks** (text size, recording, logging, a running automation) are selected like the rest
  of the tab: clicking one never stops or resets anything by itself. It opens a small menu that
  says what the mark means and offers its action, such as **Stop recording**, **Stop logging
  output** or **Stop automation**.
- **Pinned tabs** stay at the start of the strip with a pin instead of the close X. When the strip
  is crowded, they shrink to their icon and a short part of their name (`api`, `db…pr`) that tells
  them apart. Hover a pinned tab for its full name, its state and how to unpin it: **Unpin tab** in
  its menu or the pin shortcut.
- A tab that is not shown shows when its terminal printed new output (a small dot beside its name)
  or rang the bell (a ringing bell, the stronger mark). The mark is also in the tab's name for
  screen readers, in the tab list behind **N more** and in the command palette's open tabs, and it
  goes once you show the tab. A bell in a tab that is not shown is announced to screen readers,
  at most once every 30 seconds per tab. **Settings ▸ Terminal ▸ Mark background tabs with new
  output** switches the output dot off; the bell mark always shows.
- A bell in the tab you are looking at tints the terminal briefly. It is a tint, not a frame, so
  in a split it never looks like the active pane. When motion is reduced the tint holds still
  for a second and a **Bell** chip shows in the terminal's corner; in high-contrast (forced
  colours) mode the chip shows instead of the tint. With screen-reader mode on, the bell is
  announced ("Bell"), at most once every 30 seconds per tab. If termiHub's window is in the
  background, the dock or taskbar marks it too. Repeated bells flash at most once a second and mark the window at most once every
  30 seconds. **Settings ▸ Terminal ▸ Bell** chooses **Visual** (the default) or **Off**; Off
  stops the flash and the window mark, and a tab that is not shown still gets its bell mark.
- **Right-click** inside a terminal for Copy selection (off until you select text; on a link, path
  or marked command, whose own copy rows lead the menu, it shows only while text is selected),
  Paste, Select all, Find in terminal, Split right and Split down, then the same items as the tab
  menu, in the same order and words. Only the move
  items and the bulk closes are left out.
- The tab menu has **Move left** and **Move right**, with their keys, and one **Move to ▸** row.
  **Move to ▸** lists every place the tab can go: **New panel** and the other panels, **New tab
  group** and the other groups, **New window** and the other windows, and **Whole panel to window
  ▸** for every tab of the panel. Each row shows its shortcut when it has one.
- When a session has ended, dropped or failed, both menus offer **Reconnect** (or **Restart** for a
  local shell) at the top of the tab's items, the same action as the button in the terminal.
- Each item shows its keyboard shortcut, including any you rebound.
- **Selecting while a program uses the mouse.** When the program in a terminal turns on mouse
  reporting (tmux with `mouse on`, vim with `mouse=a`, htop, mc), a plain click, drag or
  right-click goes to that program. To select text anyway, hold `Alt` (the Option key, labelled
  "alt" on a German keyboard) on macOS, or `Shift` on Windows and Linux, while you drag.
  **Shift+right-click** opens the terminal menu. The first time a program in a tab turns mouse
  reporting on, a small note in the terminal's corner says so; it does not come back in that tab.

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

## Links in Terminal Output

URLs in terminal output are links, and so are hyperlinks a program prints with OSC 8 (for
example `ls --hyperlink`, `gcc` diagnostics or `systemctl`). To open one, hold `Cmd` (macOS) or
`Ctrl` (Windows, Linux) and click it; a plain click only focuses the terminal or starts a
selection. Hovering a link underlines it and shows where it goes, which key opens it and where it
opens, for example `https://example.com · Cmd+click to open in browser`. Right-click a link for
**Open link** and **Copy link address**, which copies the whole address even when the link wraps
over several lines.

A web link opens in your default browser or mail program. Only `http`, `https` and `mailto`
links open there (OSC 8 hyperlinks: `http` and `https` only); anything else (`javascript:`,
custom schemes) is ignored. When an OSC 8 hyperlink's visible text is not its target (text such
as "docs", or a URL that names another site), termiHub asks first and shows both the text and the
real target. Web links never open inside termiHub.

### File paths

In local, WSL, SSH and agent tabs, file paths in the output are links too: compiler and test
output (`src/main.rs:42:7`, `app/src/foo.ts(12,5)`), `grep -n` hits, `git status` paths and stack
traces. `Cmd`+click (macOS) or `Ctrl`+click (Windows, Linux) opens the file in termiHub's editor
with the cursor on that line and column. A folder path opens the file browser at that folder. A
relative path is read from the tab's current folder, which the shell reports through its shell
integration (OSC 7 or OSC 9;9); without it only absolute paths open. Hovering a path underlines it
only when the file or folder exists, and shows the full path, the key that opens it and where:
`/work/app/src/main.rs:42:7 · Cmd+click to open in editor` for a file and
`/work/app/src · Cmd+click to show in file browser` for a folder.
Right-click a file path for **Open file** and **Path ▸**, which holds **Reveal in file browser**
(the folder holding the file) and **Copy path**, which copies the full path. A folder path offers
**Reveal in file browser** (the folder itself) and **Copy path** directly. Inside a marked command's
output, the path's rows lead the menu and the command's own rows move into **Output ▸**.

In an SSH or agent tab the path is on the remote host. termiHub checks and opens it through that
session's own file access, the same one its file browser uses, so the editor saves back to the
remote file. A `~/` path is not a link there.

OSC 8 `file://` hyperlinks (`ls --hyperlink`, `rg --hyperlink-format`, `delta`) open the same
way when they name a file or folder on the tab's machine: no host, `localhost`, or the host the
shell reports. A `file://` link from another host stays plain text. A file path never goes to
another program: termiHub opens it in its own editor or file browser, or not at all. A path with
spaces opens only through an OSC 8 link.

## Syntax Highlighting

termiHub can color recognizable patterns in plain terminal output: error, warning and success
keywords, URLs, file paths, IP addresses, numbers, quoted strings, email and MAC addresses,
dates and times, UUIDs and hex values. Colors the program or server already set are never
changed.

- Turn it on under **Settings → Terminal → Syntax highlighting** (**Enable syntax
  highlighting**, off by default). Each built-in rule can be switched on or off; the keyword,
  URL, path, IP and number rules are on by default.
- **Custom rules** add your own pattern: a name, a regular expression, a color and a style, with
  a live preview. Patterns that could freeze the terminal (runaway backtracking) are rejected
  when you save.
- **Per connection**, the connection editor's terminal settings set syntax highlighting to the
  global default, **Always on** or **Always off**, and can add rules that apply only to that
  connection.
- For the active terminal, the status bar shows **Highlighting: On/Off**; click it for a menu
  with **On** and **Off for this session** (the current one ticked) and **Highlighting
  settings…**. The choice holds for this session only.

## Split Views

Split the terminal area into panels, each with its own tab strip. Every action below is in the
command palette, and every shortcut is a default you can rebind under **Settings → Keyboard**
(macOS first, then Windows/Linux).

### Split a panel

- **Split right** (`Cmd+\` / `Alt+Shift+\`) and **Split down** (`Cmd+Shift+\` / `Alt+Shift+-`)
  split the active panel. They are also the split buttons in the toolbar and in a terminal's
  right-click menu, which also offers **Merge panel** while the window is split. The new panel
  opens empty and gets the focus (see
  [An empty panel](#an-empty-panel)). Each split needs room for two panels side by side (Split
  right) or stacked (Split down). When the panel is too narrow or too short, that split's button
  and menu row are off and say why, for example "This panel is too narrow to split right".
- **Drag a tab** to the edge of a panel to split there with that tab. While you drag, the
  highlighted area says what the drop does: **Split right**, **Split down** (and left/up), or
  **Move here**. A panel shows no edge for a split it has no room for.
- Right-click a tab for **Move to ▸ New panel**, or a connection for **Connect in new panel**.
- Splits can be nested (horizontal within vertical and vice versa).

### Move between panels

With two or more panels, the active panel (the one the toolbar and the panel shortcuts act on)
has a frame around it and a tinted tab strip. Click a panel to make it active, or use
**Focus panel left / right / above / below** (`Option+Cmd+<Arrow>` / `Alt+Shift+<Arrow>`).

### Move tabs to another panel

Moving a tab keeps its session running.

- Drag a tab into another panel's tab strip, or onto the panel (**Move here**).
- Right-click a tab and choose **Move to ▸**. It lists the other panels by where they sit
  and the tab each one shows.
- **Move tab to panel left / right / above / below** move the active tab: `Option+Shift+Cmd+<Arrow>`
  on macOS, unbound on Windows/Linux.

### Resize panels

- **Drag the divider.** A focused divider also takes the arrow keys. A panel never gets narrower
  than 160 px or lower than 96 px.
- **Grow panel width**, **Shrink panel width**, **Grow panel height** and **Shrink panel height**
  resize the active panel by 24 px, also while a terminal has focus. They act on the nearest split
  around the panel in that direction. On macOS they are `Ctrl+Cmd+<Arrow>` (Right and Left for
  the width, Down and Up for the height); on Windows/Linux they are unbound.
- **Even out panels** (the toolbar's **…** menu; unbound) gives every panel of each split the same
  size. **Double-click a divider** to even out the two panels beside it.

### Maximize a panel

**Maximize panel** shows one tab over the whole window. Choose it in the toolbar's **…** menu,
right-click a tab or a terminal, double-click the empty space of a tab strip, or press
`Cmd+Shift+Enter` / `Ctrl+Shift+Enter`. To go back to the panels, click **Restore panel** at the
top right of the maximized view, or press `Shift+Esc` or the same shortcut again. Restoring keeps
the tab and its session. Right-click the tab's title in the maximized view for the tab's own
menu, with **Restore panel** in place of **Maximize panel**.

### Close or merge a panel

- **Merge panels** (the toolbar's **…** menu; unbound) moves every tab of the active panel into
  its neighbour and removes the split. No session ends. This is how to undo a split and keep
  everything running.
- **Close panel** (the **X** in the toolbar, `Option+Cmd+W` / `Alt+Shift+W`) closes the panel's tabs
  and **ends their sessions**. When that would end a live session or discard an unsaved editor,
  termiHub asks first. The dialog leads with **Merge into … panel** (for example **Merge into
  left panel**), which keeps every session; **Close and end N sessions** is the second choice.
  Only **Never** in **Ask before closing a live session** closes the panel without asking.
  The dialog lists what closing loses; see [What a close loses](#what-a-close-loses).
- Closing a panel's last tab, or moving it to another panel, removes the panel too.
- When a panel goes away, the neighbouring panel takes all of its space: the panel before it (to
  its left or above), or the one after it if it was first. That is the panel **Merge panels** and
  the dialog name. The other panels keep their size. If the closed panel had focus, focus moves to
  that neighbour.

### What a close loses

Every close that takes several tabs at once asks with the same list: closing a panel, a group or
the other groups, **Close others**, **Close tabs to the right** and **Close all** in the tab menu,
launching a workspace, closing a window and quitting termiHub (also restarting it for an update
or a restore). The list has one row per session that ends or keeps running in the background, and
one row per editor with unsaved changes, each with what happens to it.

- **Save** on an editor's row saves it, as its own **Save** does, and the row leaves the list.
  When the save cannot write (the disk refused it, a required field is empty, a new file's
  **Save As** was cancelled), the row stays and says why.
- **Save all and close** (**Save all and quit**, **Save all and launch**) saves every listed
  editor first and closes only when all of them saved. If one does not save, nothing closes and
  the dialog stays open.
- When the dialog offers to keep everything instead (**Merge into …**, **Move tabs to …**), that
  button stays the main one and **Save all** sits above the list.

### An empty panel

An empty panel says **This panel is empty** and offers **New terminal** and up to three recent
connections, which open in that panel. The **▾** beside **New terminal** opens another shell in
that panel, the same choices as the toolbar's **+ ▾**. You can also drag a tab into it, or click **Close panel**
to remove it. When it is the only panel of its tab group, it says **This tab group is empty** and
offers **Close group** instead, if the window has other groups. After you close a tab, it also
offers **Reopen “name”**, which brings that tab back (see **Reopen closed tab** under
[Terminal Tabs](#terminal-tabs)).

### After a restart

When termiHub reopens your tabs (**Reopen last tabs on startup**, see
[Recent Sessions and Session Restore](#recent-sessions-and-session-restore)), the splits, their
sizes and the focused panel come back. A maximized panel comes back as a normal panel.

## Tab Groups

A tab group is a named set of tabs and splits. Each group keeps its own split layout, and the
sessions in a hidden group keep running, so switching groups never disconnects anything.

- **New tab group** (the stack icon in the toolbar, `Cmd+Shift+T` / `Ctrl+Shift+T`) creates an
  empty group and switches to it. Dropping a dragged tab on that control moves the tab into a new
  group.
- With two or more groups, each shows as a chip on the left of the toolbar. Click a chip to switch
  to it; `Cmd+Shift+]` / `Cmd+Shift+[` (`Ctrl+Shift+]` / `Ctrl+Shift+[`) go to the next or
  previous group, and so do `Cmd+Shift+PageDown` / `Cmd+Shift+PageUp`
  (`Ctrl+Shift+PageDown` / `Ctrl+Shift+PageUp`) on keyboards without plain bracket keys.
- **Double-click** a chip or press <kbd>F2</kbd> on it to rename it in place, as a tab renames; an
  empty name brings back "Group N". **Right-click** it for Rename, Set color…, Move left,
  Move right, Close tab group and Close other groups. Drag chips to reorder them; chips that do not
  fit move into an "N more" menu.
- **Drag a tab onto a chip** to move it into that group. Hold it over the chip for half a second
  and termiHub switches to the group, so you can drop the tab on a panel edge there.
- **Right-click a tab → Move to ▸** moves it without dragging: the submenu lists **New tab
  group**, then the other groups with their color dot. **Move tab to tab group…** in the command palette does the same for the
  active tab; it has no key by default, and you can bind one under **Settings → Keyboard**. The
  group the tab moved to is shown with the tab active.
- Closing a group (its ×, Delete on the focused chip, `Cmd+Shift+W` / `Ctrl+Shift+F4`) asks
  first when it would end live sessions or discard unsaved editors, as closing a panel does. The
  dialog leads with **Move tabs to "…"**, which moves them into the neighbouring group and keeps
  every session; **Close and end N sessions** is the second choice. **Close other groups** asks
  once for all the groups it closes, and its **Move tabs to "…"** gathers their tabs into the
  group you kept. Only **Never** in **Ask before closing a live session** closes without asking.
  Unsaved editors can be saved from the dialog ([What a close loses](#what-a-close-loses)).

## Multiple Windows

termiHub can show tabs in several windows. Moving a tab between windows keeps its session
running: nothing reconnects, and the scrollback comes along.

- **New window** (gear menu, `Cmd+Shift+N` / `Ctrl+Shift+N`, or **File ▸ New Window** on macOS)
  opens an empty window. An empty window offers a new terminal and your most recently opened connections, including
  those saved on remote agents (each named with its agent), and the sidebar works as usual, so a connection you open there lands in that window.
- **Window names.** The first window is the "Main window"; the others are "Window 2",
  "Window 3", and so on. A new window takes the lowest free number, so closing Window 2 and
  opening another window gives you Window 2 again. With more than one window open, each window's
  title shows its name after the active tab ("build-server — Window 2 — termiHub"), so the macOS
  Window menu, Mission Control, Alt+Tab and the taskbar tell the windows apart. The status bar
  shows the name too.
- **Right-click a tab → Move to ▸ New window** moves it into a new window. With more than one window
  open, **Move to ▸** also lists the other windows as destinations, each with its active tab and
  tab count. From the keyboard, **Move tab to window…** in the command palette lists **New window**
  and the other windows the same way, and moves the current tab to the one you pick.
- **Merge a window into another**: **Move all tabs to window** in the gear menu, or
  **Move all tabs to window…** in the command palette, moves every tab of this window into a new
  window or one of the other windows, listed the same way.
- **Drag a tab out of the window**: released over another termiHub window, it moves into that
  window; released over the desktop, it opens in a new window at the pointer.
- **Move several tabs at once**: right-click a tab group's chip and choose **Move group to
  window**, or right-click a tab in a split and choose **Move to ▸ Whole panel to window** to move every tab
  of its panel. Both offer **New window** and the other open windows. A group that moves out
  closes in the window it left and opens in the other window as a group with the same name, color
  and split panels, even when that window already has a group with that name. If some tabs cannot
  move, the ones that did stay moved and one message says how many did not, with Retry for those.
- After a move, the window the tab went to comes to the front with the tab shown. Moving the
  last tab out of an extra window, by menu or by dragging, closes that window; the main window
  stays open. If a move fails, for example because the other window just closed, the tab stays
  where it was and a message offers Retry. When only some tabs of a merge arrive, the others stay
  and one message offers Retry.
- In **Open Connections**, a session's window chip ("Window 2") brings that window to the front
  and shows the session's tab.
- **Closing a window** that holds sessions which would end, or an editor with unsaved changes,
  asks first. It lists each session and what happens to it: sessions that run in the background
  (such as sessions on a remote agent) keep running, the others end. **Move tabs** moves
  everything to another window and closes the empty one, closing ends the listed sessions, and
  **Cancel** keeps the window. Unsaved editors move with their changes; typed passwords and
  passphrases never move to another window. Each unsaved editor can also be saved from its row,
  and with no other window to move to, **Save all and close** saves them all before closing (see
  [What a close loses](#what-a-close-loses)). A window with nothing to lose closes at once.
- **Quitting** termiHub asks once, in the window you quit from, which comes to the front. The
  dialog lists what every window would lose, under each window's name ("Main window (this
  window)", "Window 2"). **Save** on an editor of another window saves it there; **Quit** ends
  the listed sessions and discards what is still unsaved in every window; **Cancel** keeps
  everything open in all windows. Restarting for an update asks the same way.
- **Taken over**: only one window, or one termiHub, controls a session at a time. When another
  one takes it over, the tab says so in a strip above the session ("Input and resize are paused
  here until you reclaim it."), and a window mark on the tab names the window that has it.
  **Reclaim** takes control back; **Close tab** closes the tab.
- On macOS, `Cmd+W` closes the tab, not the window. Close a window with its red title-bar button
  or **Close Window** in the menu.

## Broadcast Input

Broadcast input sends what you type in one terminal to several terminals at once. Each terminal
keeps its own output.

1. Focus a terminal and choose **Start broadcasting input…** from the toolbar's **More terminal
   actions** menu, or from **Session ▸** in the terminal's tab menu or its right-click menu.
2. Under **Broadcast to**, pick **All terminals in this tab group**, **All in this panel**,
   **Custom selection…** (tick the terminals) or a saved group. Each choice counts the connected
   terminals it reaches, yours included, and adds "+1 not connected" when a member would miss the
   input. Below the choice every terminal it covers is listed with its type and state: yours first
   ("Typing here"), then "Connected", or muted "Not connected: input is not sent".
3. Click **Start broadcast**. The button shows the same count.

Input is broadcast only from the **source**, the terminal you started from. While broadcast is on,
the source's tab shows a radio and a keyboard and every target's tab a radio; a target that is not
connected has a muted, struck-through radio and a dashed frame, and does not get your input. The
toolbar shows a **Broadcasting** chip on the source. On any other tab it reads **Broadcasting from
“source”**, and a target shows a notice that what you type there goes to that terminal only, with
**Type from here** (makes it the source) and **Stop broadcast**. The status bar shows **Broadcast
(N terminals)**, or **Broadcast (2/4 connected)** when some targets are not connected; click it
for a menu that names the scope, lists the source first ("Typing here") and every target,
connected or not, and offers **Stop broadcast**. `Cmd+Shift+B` /
`Alt+Shift+B` starts broadcast with the last scope (after a custom selection it opens the scope
dialog) and stops it again. In the command palette the entry says which: **Start broadcasting to
all terminals**, **Start broadcasting input…** or **Stop broadcasting input**. Closing the terminal
you type in also stops it.

- Only connected terminals in the current tab group receive input; tabs that are not terminals
  are never targets. Under All terminals in this tab group, new terminals join automatically
  (under All in this panel, only new terminals in that panel).
- While broadcast is on, **Session ▸** in a terminal's tab menu and right-click menu offers **Add to broadcast**
  (a terminal of the source's tab group that is not a member), **Remove from broadcast** (a
  target) and **Stop broadcasting input**, so one terminal can join or leave without starting over.
  Under All terminals in this tab group or All in this panel, adding or removing a terminal
  this way switches the broadcast to a custom selection of its current members: the status-bar
  menu reads **Scope: Custom selection**, and new terminals no longer join automatically.
- Pasted text is broadcast like typed text. A multi-line paste to several terminals always asks
  first and names how many terminals receive it.
- **Save selection as group** in the custom selection keeps it as a named broadcast group. A
  group remembers saved connections, so it works again after a restart; it reaches the open
  terminals of those connections. Automations and schedules can target a saved group too.

## Session Logging

Session logging saves everything a terminal prints to a file, so the output stays available after
the tab closes. The file holds whatever the session showed, including passwords, tokens or keys
that a command printed, so treat it like the session itself.

- **Log one session** — choose **Log session output** from the toolbar's **More terminal actions**
  menu, which logs the active terminal, or from **Session ▸** in a terminal's tab menu or
  right-click menu, which logs that terminal (or bind a shortcut to **Log session output**). A notice names the transcript and offers
  **Show in folder** (worded **Reveal in Finder** or **Show in File Explorer** on those systems).
  While it runs, the toolbar shows a **Stop logging** chip, whose tooltip names the file; click it
  to stop. Each line gets a timestamp when the connection's **Timestamp each line** is on. If
  logging cannot start, a notice says why and offers **Retry**.
- **See which terminals log** — every logging terminal carries a scroll mark on its tab, also
  while another tab is shown. Click the mark and choose **Stop logging output** in its menu, or
  clear **Log session output** under **Session ▸** in the tab's menu, to stop.
- **Stop and find the file** — when logging stops, a notice names the saved transcript with
  **Open** (in termiHub's editor) and **Show in folder**. If writing failed during the session,
  the notice is a warning that names the time from which output is missing. Each notice replaces
  the last one about the same log. **Settings → Terminal → Session transcripts** shows the
  `sessions` folder's path, and **Open transcripts folder** opens it at any time.
- **When writing fails** — if the transcript can no longer be written (the disk is full, the file
  was deleted), termiHub says so within a couple of seconds, on whichever tab you are. The chip
  reads **Stop logging (writes failing)** and the tab's mark turns red until writes succeed again;
  output printed meanwhile is missing from the file. The notice offers **Stop logging** and
  **Show in folder**.
- **Log a connection every time** — turn on **Log session output** in the connection's terminal
  settings. Each connect then starts a new transcript, and the tab is marked as for a manual log.
  If the automatic start fails, a notice says why and offers **Retry**. **Timestamp each line**
  adds the time to each line, in manual and automatic logs alike.
- **Where it goes** — new transcripts are named `<tab>-<YYYYMMDD-HHMMSS>.log` after the tab's
  title (or, without one, the saved connection's name) and saved in the `sessions` folder of the
  log folder (see
  [Logs and troubleshooting](logs-and-troubleshooting.md#the-persistent-log-file)). Every session
  gets a file of its own: when a name is taken, `-2`, `-3`, … is added. A transcript that grows
  past 50 MB is moved to `<name>.1.log` and a new file is started, so one session uses
  at most about 100 MB.
- **Who can read it** — on macOS and Linux only your user account can read the transcripts and
  the `sessions` folder. On Windows they have the access rules of your user profile folder.
- **Clean-up** — under **Settings → Terminal → Session transcripts**, **Delete transcripts after**
  (30 days by default) and **Folder size limit** (1024 MB by default) keep the `sessions` folder
  small. termiHub checks the folder when it starts and whenever a transcript is started there:
  it deletes transcripts older than the limit, then the oldest ones while the folder is above the
  size limit. A transcript that is still being written is never deleted, but it counts toward the
  size limit. Only `.log` files directly in the `sessions` folder are deleted; a file at a path
  you chose yourself is never touched.

## Workspaces

A workspace is a saved layout of tab groups, splits and connections that you reopen in one step.
Open the **Workspaces** view in the Activity Bar.

- **Save current layout** saves the open tabs and splits as a new workspace. With several tab
  groups you choose **All tab groups** or **Active group only**. While a workspace is active,
  **Update "name"** replaces its saved layout with the open tabs; its notification offers
  **Undo**, which puts the previous layout back. **Save as new workspace** keeps the open tabs
  as a new workspace with its own name and description; it never updates the active one, and
  Enter saves only once a name is typed. Until then the dialog's footer reads "Still needed:
  a name". A name that another workspace already has is flagged under **Name** as you type;
  Save then asks whether to replace that workspace. Once you open, close or move tabs, the workspace item in the status bar
  reads "name · changed" and the workspace's row is marked **Active · changed**; **Update
  "name"** is also in the status-bar item's menu. While the open tabs match the saved
  workspace, Update is disabled ("Matches the saved workspace"). Settings tabs are never saved
  in a workspace, so they do not count as a change. With no tab open, or only Settings tabs,
  **Save current layout** is disabled ("Open a tab first: an empty layout has nothing to
  launch"), and the empty Workspaces view offers only **New workspace**.
- **New workspace** opens the workspace editor: name and description, its tab groups (add,
  rename, remove), and a layout designer where you split panels right or down,
  set their sizes and add saved or inline connections to each panel. Drag a tab by its handle
  to reorder it or move it to another panel, or use <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd>
  / <kbd>↓</kbd> on the handle. A tab whose connection was deleted says so under it and offers
  **Pick another connection…**, which keeps its title and settings; an empty panel offers
  **Add connection**. **Workspace settings**
  override the theme, the terminal and editor font family and size, the default working directory and
  environment variables for new local shells while the workspace is active. A connection's own
  setting still wins, and Settings marks an overridden setting with a **Reset to global**
  option.
- **Double-click** a workspace (or right-click → **Launch**) to open it. Launching replaces the
  open tabs; if that would end live sessions or discard unsaved changes, termiHub asks first,
  lists what would be lost ([What a close loses](#what-a-close-loses)), offers **Save all and
  launch** when editors hold unsaved changes, and **Save layout first…** to keep the current
  layout as a workspace before launching. Right-click also offers Edit, Duplicate and Delete.
- While a workspace launches, its row is marked **Launching** with a spinner, and the workspace
  item in the status bar reads "Launching "name"…", also for a launch from the command palette
  or `--workspace`. termiHub launches one workspace at a time: the other rows' Launch is
  disabled ("Wait for "name" to finish launching"), and a launch you start meanwhile is ignored
  with a notice that says so.
- A workspace that would open nothing (it has no tabs, or all its connections were deleted)
  carries the warning mark, and its tooltip says why. Launching it says why nothing opened and
  offers **Edit workspace**.
- **Open in new window** (right-click, or **Alt+Enter** on a workspace in the command palette)
  opens the workspace in a new window and keeps the open tabs and their sessions running. The
  launch confirm offers it too; while live sessions would end it is the main choice, and
  **Launch** beside it replaces the open tabs.
- Both ways open the workspace the same way: if your saved passwords are locked, termiHub asks
  to unlock them once, before any tab opens, and connects remote agents that have saved
  credentials first, so their tabs open live. Canceling the unlock cancels the launch, and a
  notice says so.
- On the **active** workspace's row, double-click, Enter and the first menu item are **Show
  tabs**: they bring its window to the front instead of launching it again. Once its tabs differ
  from the saved workspace, **Revert to saved…** reopens it as saved, after a confirm that says
  how many sessions end.
- **Import and export** workspaces as JSON files under **Settings → Import & migration →
  Import / export workspaces**; **Import or export…** in the toolbar's **⋯** menu opens it.
  **Export workspaces…** lists every workspace, all ticked; untick the ones to leave out.
  Commands and inline connections in an imported workspace are never run until you confirm them
  on this computer (in the workspace editor, under **Imported commands and connections**). After
  an import, a notice says how many tabs wait; its **Review…** opens that list. Until everything
  is confirmed, the workspace's row carries the **Blocked** mark.
- **Leave workspace** stops using the active workspace: its theme, font, default directory and
  environment variables stop applying, the global settings return and no row is marked
  **Active**. The open tabs stay open. It is in the active workspace's right-click menu, in the
  menu of the workspace item in the status bar, and in the command palette. A toast offers
  **Undo**, which makes the workspace active again without relaunching it, so its **changed**
  mark and **Update** come back and no session ends. If the open tabs had changed, the toast
  says those changes were not saved into the workspace. Closing the workspace's tabs does not
  leave it.
- **Folders** group workspaces, for example per customer or environment. They work as
  connection and automation folders do: **New folder** in the toolbar's **⋯** creates one, F2
  renames it, and you drag workspaces into it or use **Move to folder** in the row's menu.
  Folders nest, open and close with the arrow keys and remember it, and the **⋯** has **Collapse
  all**, **Expand all** and **Sort by name**. Deleting a folder asks first, can be undone, and
  moves what it held a level up. Search finds workspaces inside closed folders. A closed folder
  that holds the active workspace is marked with a dot. Exported workspaces carry their folder,
  and importing them creates the folders that are missing.
- With **Reopen last tabs on startup** on, the active workspace stays active after a restart.
- From the [command line](#command-line): `termihub --workspace <name>` (or `-w`) opens a saved
  workspace, `termihub --workspace-file <file.json>` opens one from a file, and
  `termihub --list-workspaces` lists the saved ones.

## Recent Sessions and Session Restore

termiHub records each session you open, so you can reconnect without saving a connection first.
Open the **Recent sessions** view in the Activity Bar.

- **Quick connect…** is the first button of the view's toolbar. It opens a ⚡ field in the
  toolbar that takes `user@host`, `user@host:port` or `host` and opens an SSH session on Enter,
  suggesting matches from your history as you type. Escape on the empty field closes it. The
  search field under the toolbar filters the list; Enter there reconnects the top hit, as Enter
  on its row does.
  **Quick connect…** is also a command palette command, which you can give a key under
  **Settings → Keyboard**; it opens this view with the field focused.
- **Double-click** an entry (or press Enter, or click its Connect button) to reconnect; a single
  click only selects it. **Right-click** for Connect, Connect in new panel, Pin to top / Unpin,
  **Save as new connection…**, Copy connection string and Remove from history. Use the search field
  to filter the list.
- **Save as new connection…** opens the connection editor, filled in from the entry (type, host,
  port, user, sign-in method and key path). Saving it creates the connection; the history entry
  stays, and its tooltip says **Saved as a connection**.
- With no history yet, the view offers **Quick connect…** and **New connection** while you have
  no saved connections, and **Show connections** once you have.
- A failed connect of a session that was never saved (a quick connect or a history entry) offers
  **Edit as connection…** beside **Retry**. It opens the same filled-in editor on the field that
  most likely needs fixing.
- Identical connections share one entry. Passwords are never stored in the history.
- **Clear history…** in the view's **…** menu removes every entry, after asking first.
- **Settings → Sessions** turns recording off (**Auto-save sessions to history**), sets the
  **Session history limit** (10–500; pinned entries are never removed to make room), hides the
  view, and clears the history.

**Reopen last tabs on startup** (Settings → Sessions) decides what happens to the tabs and splits
from last time: **Never**, **Ask each time** (choose which tabs to reopen, or **Start fresh**) or
**Always**. The layout is saved continuously, so a crash loses at most the last moment. Reopened
shells and other connections start fresh; programs that were running are not restarted, and
scrollback is not kept. Background sessions on a remote agent kept running and their tabs
reattach. Tabs that can no longer connect show as disconnected. With several windows open, every
window comes back where it was; **Ask each time** lists the tabs under one heading per window,
whose box ticks or clears that window's tabs. A window whose tabs you all untick does not open,
and the window you last worked in gets the focus again.

After a crash, the next start says **termiHub quit unexpectedly last time** and what happened to
the tabs: waiting in **Reopen your tabs from before the crash?** (Ask, and Always too: one of the
tabs may have caused the crash, so termiHub asks before reopening them this once), or not
reopened (Never). The prompt waits until an unlock or recovery dialog is closed, then lists the tabs against the
connections that loaded; a tab whose connection is gone says **connection deleted**. **View report** opens the crash report, titled with its date and the version
that crashed. **Crash reports…** (the gear menu's **Help** group, or the command palette) lists
every crash report termiHub keeps on this computer the same way. **Settings → General → Crash
reports** lists the newest five, with **Show all** when there are more. A remote agent's crash
reports are listed the same way from its **Crash reports…** (the connected agent's menu, or the
command palette).

## Files

termiHub works with files on this computer and on your servers (SSH/SFTP, FTP/FTPS, Docker containers, WSL and connections on a remote agent):

- **The File browser** (Activity Bar) **follows the active tab**: it lists the files of the session in front, and opens in the folder the shell is in when the shell reports it. With nothing open it offers **New terminal**, **Browse this computer** (no shell needed) and your most recent connections that have a file system. When the tab in front has no files to list (a serial console, a transfer view, a connection still opening), it says why and still offers **Browse this computer**; when file browsing is turned off in Settings it also offers **Turn on in settings**.
- **From a saved connection:** right-click it and choose **Browse files**, which connects if it is not open yet and shows the File browser on it. In the command palette, **Browse files on…** lets you pick the connection.
- **The transfer view** puts this computer and a server side by side to copy files both ways. Open it from a connection's **Open transfer view**, the File browser's ⋯ menu, or **Open transfer view…** in the command palette. The server side's **Remote connection** picker lists the open sessions it can browse with their type icon and the name their tab shows, so two sessions of one connection read `web-01` and `web-01 (2)`, each with the account and host it browses below. A remote desktop whose file transfer is ready is listed by its route (for example `desk.example · SFTP`), so you can copy to and from it without opening a second connection. Below the open sessions, a **Saved** group lists every saved connection that can browse files and is not open yet; type in the picker to search both groups by name, description or host. Picking a saved connection connects it, with the same warnings as the sidebar, and the server side switches to it once it is up, even when another connection is already open. Cancelling the connect keeps the current side as it was. Each side looks and works like the File browser: the same rows, the same Back, Forward, Up and Refresh buttons, and the same ⋯ menu with **Bookmarks** and **Show hidden files**, and a row's menu that is the File browser's own file menu (**Edit**, **Open in VS Code**, **Open a terminal here**, **Copy as text**, **Rename**, **Change permissions**, **Change owner**, **Create symlink…**, **Delete** and, on this computer, the item that shows the file in your system's file manager), offered on each side where the File browser offers them there and run on that side, led by **Copy to** the other side (for example **Copy to Local**, <kbd>F5</kbd>), which names the count when the row is in a selection and says why when the other side can't take it. The File browser's clipboard, **Move to…**, **Copy to…** and **Download…** are left out, as copying to the other side does their job here. **Enter** or a double-click on a file opens it in the editor, as in the File browser; a file whose name says it is binary is shown in its folder on this computer, or copied to this computer from the server side. In a small window (800×600) the sidebar steps aside while the transfer view is the active tab, so both sides stay side by side; the activity bar still opens it over the view. Where the sides must stack, each keeps its path and its Back, Forward, Up and Refresh buttons on one line, so more files show.
- **Names that already exist:** copying, moving, pasting or uploading onto a name the folder already holds asks first, the same way everywhere: **Skip**, **Keep both** (the copy gets a free name like `report (1).txt`) or replace it. For several files one question covers them all, or **Choose for each item**. A folder copied onto a folder of the same name is merged into it: the question says how many files inside have the same name and will be replaced, and with none it is a plain **Merge**. A folder can't be moved or renamed onto a folder of the same name: the question says so, and the move needs a new name first, or a copy to merge.
- **Naming files and folders:** **New file**, **New folder** and **Rename** open a name field in the list, in the File browser and in the transfer view alike. <kbd>Enter</kbd> or clicking elsewhere saves, <kbd>Escape</kbd> cancels. A name with `/` or `\`, `.` or `..`, or a name the folder already holds is refused under the field. On Windows, a folder on this computer also refuses the names Windows can't hold: `< > : " | ? *`, a name ending with a dot or a space, and the device names CON, PRN, AUX, NUL, COM1–COM9 and LPT1–LPT9 (with or without an extension). When the folder can't take the new file or folder (for example, you don't have permission), the field stays open on what you typed and says why.
- **Transfers** — uploads and downloads run in the background and are listed in the docked **Transfers** panel, where you can pause, resume, cancel or retry them. Each row shows the folder its file goes to: an upload names the server and its folder (for example `deploy@build (SFTP) · /srv/data`), the way the File browser names it, and a download the folder on this computer, after the computer mark, so a failure to save there shows where to look. Hover the folder to see both ends (_From deploy@build (SFTP) · /srv/data/report.pdf → To /Users/me/Downloads/report.pdf_). When every row is on one server, the panel header names it once instead. Copies made in the transfer view are listed here too. A folder upload, download or paste is one folder row: it shows the whole copy's progress and how many of its files landed out of the whole folder (for example _38 of 212 files_), counted as the copy starts, and its pause, cancel and retry act on that copy's files only, never on other transfers. A cancel deletes what was copied, so any Cancel (a row's, a folder row's or **Cancel all**) asks first when it would throw away 100 MB or more, or leave an in-place upload partly written on the server; **Pause instead** keeps every byte. Several files downloaded, uploaded or dropped at once are one row the same way (for example _12 files_ into `/srv/app`): every file is queued at once, so the row's Cancel, or **Cancel all**, also stops the files that have not started, pausing one file does not hold back the others, and the files still waiting are there again after a relaunch. When a file fails, the folder row names it. Such a copy reports once, when it is done, in one notification (for example _Downloaded 40 files to ~/Downloads_, or _Couldn't upload 12 files to /srv/app_ with **Retry failed** and **Show transfers**), never once per file; while it runs, its row is the progress. Click the arrow before the folder's name to show or hide its files; the panel header and the status bar count the folder copy as one transfer. **Retry failed** retries every failed transfer at once, and **Clear finished** removes every transfer that is no longer running (done, failed or cancelled). Open the panel with **Show transfers** in the palette or the count in the status bar. Failed transfers are counted with the failure mark in the panel header, the status bar and the file browser's transfer line.
- **Bookmarks** keep the folders you visit often, per server (⋯ ▸ **Bookmarks**). **Manage bookmarks…** lists them: rename one in place with <kbd>F2</kbd> or **Rename** in its row menu (clicking elsewhere keeps the new name), and remove one with <kbd>Delete</kbd>.
- **A folder that won't open** stays closed and the folder you were in stays on screen. The message names the folder that failed and says why ("Couldn't open “secret”: you don't have permission."). When Retry can't help (no permission, the folder is gone), the first button is **Stay in** the folder you were in; **Retry** is still offered next to it.
- **Editing:** double-click a file to edit it in the [built-in editor](#built-in-editor), remote files included; saving writes it back to the server. Right-click a remote file or folder to rename, delete, change its permissions or owner, or open it in VS Code.
- **Undoing a change:** after a rename, or a move within one disk or one server (dragging onto a folder, **Cut** and **Paste**, **Move to…**), the notification offers **Undo**, and <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Z</kbd> in the file list does the same for the last one. Undo moves the items back, or gives the old name back. It never replaces anything: when an item is no longer where it went, or its old place now holds something else, Undo does nothing and says why. A move between this computer and a server, or a confirmed replace, has no Undo. **Change permissions** and **Change owner** offer the same **Undo**, which sets the old mode, or the old user and group, back; it refuses and says why when the file is gone or was changed again since. An owner change whose old owner isn't known has no Undo. The File browser and both sides of the transfer view work the same way.
- **Deleting:** on this computer, **Move to Trash** (**Move to Recycle Bin** on Windows), the **Delete** key or Ctrl/Cmd+Backspace moves the selected files to the Trash without asking. A notification then offers **Undo**, which puts them back where they were; it never replaces a file that took the same name in the meantime, and says so. Where the system can't put files back, it offers **Show in Trash** instead. **Delete permanently…**, **Shift+Delete** or Ctrl+Alt+Backspace (Option+Cmd+Backspace on macOS) skips the Trash and asks first. When the Trash can't take a file (a network drive, a disk without a Trash), termiHub says why and offers to delete it permanently instead. A remote host has no Trash: deleting there always asks first and says the files are gone for good. Deleting several files deletes every one it can and then names the ones that failed. The File browser and both sides of the transfer view work the same way.
- **Open in VS Code** (a remote file): termiHub downloads a private copy, opens it in VS Code and uploads it when you close its tab. Nothing is uploaded when you made no changes. When the file changed on the server since you opened it, termiHub writes nothing and asks: **Overwrite** the server's version or keep your copy. When the upload fails, your copy is kept; the message names where it is, with **Retry** and a button that opens its folder. A copy left open when termiHub quit is cleaned up at the next start, unless it holds changes the server does not have.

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

**Header:** Back and Forward, **Go up one folder**, **Refresh file list**, **New** (**File** or
**Folder**), **Upload files…**, **Upload folder…** (each picks several at once) and **Paste**.
As the sidebar narrows, these move into the ⋯ menu,
which also holds **Copy path**, **Bookmarks**, the **Terminal** entries (**Go to the terminal's
folder** shows the shell's folder here, **cd the terminal here** moves the shell to this folder,
**Open a terminal here** opens a new terminal in this folder), **Show hidden files**, **Open dual-pane transfer view**, **Sort by**, showing the folder in your
system's file manager and **Open folder in VS Code**.

**Open a terminal here** is also in each folder's menu. On this computer it opens **New
terminal** (your default shell) in that folder, with or without a terminal open. On an SSH
connection it opens another session of that saved connection and changes to the folder once
it is up. Other connections (SFTP only, FTP, a container) have no shell to start there, so the
entry is not offered.

**An empty folder** says "This folder is empty" and offers **New file**, **New folder**,
**Upload files…** (on a connection) and **Paste** (while something is copied). A folder whose
items are all hidden says "Only hidden items here" with how many, and **Show hidden files** lists
them. A transfer-view side shows the same, with **New folder**.

**Right-click** a file or folder for its actions (see **Editing** above). The menu starts with the
item's own action: **Edit** for a file, **Open** for a folder.

**Copy to…** and **Move to…** ask for the destination folder; on this computer, **Browse…** picks
it with your system's folder picker.

**Download…** (on a connection) asks for a folder on this computer and copies the item into it: one file, a folder
with all its contents, or several selected items (**Download… (N items)**) at once. The picker
opens in the folder the last download went to. A name the folder already holds is asked about
before anything is replaced: skip, keep both, or replace, with both files' size and date; several
such names are asked about in one question, with a choice for each. Each item then runs in the
Transfers queue where the connection supports it.

A name that is not valid text (UTF-8) on its system is shown dimmed, in italics and with a warning
sign. termiHub can only show such a name approximately. On this computer and through an agent it
still opens, edits, downloads, copies, moves, renames and deletes the item by its exact name, also
inside such a folder, and copies it between this computer (on Linux) and an agent under its exact
name; a large one shows its progress in the Transfer Queue. Only copying its path, opening it in
another app and sharing it need a name that is valid text; inside such a folder, the menu names the
folder to rename. Renaming such an item starts on a suggested valid name, with each `�` replaced by
`_`. Over SFTP and on Windows, rename it in a terminal first. A copy onto macOS, Windows or an SFTP
server skips it and says so; to get it onto a Mac or Windows PC, use **Download**, which saves it
under a name you choose, or rename it first.

**Drag and drop:** drop files or folders from your system's file manager onto the browser to upload
them. Over a folder row or a path segment they go into that folder, which is outlined; elsewhere
they go into the folder shown. The overlay names the folder and, for a remote connection, the host.
Drag rows onto a folder to move them (hold Alt, Option on macOS, to copy); the chip under the
pointer says what releasing does. Drop rows on a terminal to type their quoted paths there: this
computer's files into a local or WSL shell, a connection's files into that connection's terminal.
Drag rows out of the window onto your file manager to copy them there.
Both sides of the transfer view take file-manager drops the same way: on the server side they
upload into the folder under the pointer or the folder shown, listed in the Transfers panel; on
this computer's side they are copied there. While the connection is down, the server side's
overlay says why and nothing is uploaded.

## Built-in Editor

Opening a file that is already open goes to its editor tab, so each file has one editor: in another
tab group, termiHub switches to that group; in another window, that window comes to the front with
the tab shown. Terminal path links and the session log's Open button work the same way, and a path
link moves the cursor to its line in that editor. A remote file is the same file only on the same
host or session: the same path on another host opens its own editor, and a remote file of a session
that is not a saved connection opens in the current window.

Double-click a file in the file browser (or right-click > Edit) to open it in a Monaco-powered editor tab:

- Syntax highlighting with automatic language detection
- The text uses the terminal's font: **Settings → Appearance → Font family**, **Font size** and
  **Line height** (and a workspace's font overrides) apply to the editor and its compare view too,
  and an open editor follows a change at once
- Find (Cmd+F on macOS, Ctrl+F on Windows and Linux), replace (Option+Cmd+F on
  macOS; Ctrl+H on Windows and Linux) and go to line (Ctrl+G)
- Save with Cmd+S on macOS, Ctrl+S on Windows and Linux; unsaved changes shown as a red dot
- These commands are in the command palette while an editor tab is active and in the editor's
  right-click menu, and **Settings → Keyboard → File editor** rebinds them (see
  [File editor keys](keyboard-shortcuts.md#file-editor-keys))
- Status bar shows cursor position, indentation, encoding, line endings and language. Clicking
  the position (**Ln 12, Col 5**) opens **Go to line**; each of the others opens a menu with the
  current value ticked:
  - **Indentation** offers **Spaces: 1/2/4/8** and **Tab size: 1/2/4/8**, in the words the bar
    shows.
  - **Encoding** shows how the file was read. The encoding comes from the file's bytes, so the
    menu offers no reopening in another one; a file that is not UTF-8 stays read-only.
  - **Line endings** offers **LF (Unix/macOS)** and **CRLF (Windows)** and says which one a save
    writes. A file that mixes both shows **Mixed** and offers to convert every line to one of them.
    Choosing changes the file, so the tab shows unsaved changes.
  - **Language** changes the highlighting of this tab. **Always open \*.ext as …** at the bottom
    keeps the choice for every file with that extension (or that name, for a file without one) in
    Settings ▸ Editor ▸ File type mappings.
- **Save a copy…** in the toolbar writes your current text, unsaved changes included, to another
  file: on the remote host or on this computer. The opened file stays as it is, and an existing
  file is only replaced after you confirm.
- **Revert to saved** in the editor's right-click menu and the command palette throws away your
  unsaved edits and loads the saved file again, in the same tab. Ctrl+Z / Cmd+Z brings the edits
  back. It is off while there is nothing to revert, while a remote file's connection is down, and
  for a new file that was never saved.

When the open file changes outside the editor, a clean buffer shows the new text. With unsaved
edits, a banner says the file changed **on disk** (or **on** the host, for a remote file) and keeps
your edits. **Compare** shows the other version next to your text, **Reload** loads it (Ctrl+Z /
Cmd+Z brings your edits back) and **Keep my changes** dismisses the banner. A Save while the banner
is up asks first: **Overwrite**, **Reload** or **Compare**. When the file is deleted or moved, a
banner says so and offers **Save to recreate it**, **Save a copy…** and **Close tab**; a Save asks
before it re-creates the file. A reload that cannot read the file says why, with **Retry**. When
the reason says Retry won't help (no permission, no free space, a missing path), **Retry** is not
offered.

While a file loads, **Cancel** stops the read (the tab then offers **Retry**) and **Close tab**
closes it. A file over 10 MiB is not read until you choose: **Download** (remote) or
**Show in folder** (local), **Open anyway**, or **Close tab**. When an open file grows past 10 MiB
outside the editor, it is not reloaded automatically: a clean buffer offers **Reload anyway**, and
with unsaved edits the usual changed-file banner appears with the new size, so nothing replaces or
overwrites your edits without asking. A restored remote tab waits for its connection
with **Connect** and **Close tab**; if that connection was deleted, it says the file can't reopen
and offers **Close tab**. Notices above the text show one advisory at a time: dismiss it to see the
next.

A file you cannot write opens with a **Read-only** badge and a banner that names the way to save
your changes. For a file on this computer Save is disabled and the banner points to
**Save a copy…**.

The editor never changes bytes you did not edit:

- A **binary file** (an image, an archive, a program) does not open as text. The tab says it is a
  binary file and offers **Download** for a remote file or **Show in folder** for a local one, so
  you can open it with an app that reads it. **Download** works as the File browser's: it asks for
  a folder and asks before replacing a file of the same name there. Double-clicking a file whose name marks it as binary
  (`.png`, `.zip`, `.tar.gz`, `.exe`, `.pdf` and similar) in the file browser does the same
  instead of opening the editor.
- A text file that is **not UTF-8** (Latin-1 / Windows-1252, or UTF-16) opens read-only with a
  notice, and Save stays off, so its bytes stay intact.
- A UTF-8 file with a **byte order mark** keeps it when you save; the status bar shows
  `UTF-8 with BOM`.
- A file with **mixed line endings** (LF and CRLF) loads unchanged, and a notice says which line
  ending a save writes once you edit the file.

Over FTP / FTPS the editor shows an **FTP** badge: saves re-upload the whole file and are not
atomic, so an interrupted save can leave a truncated file on the server, there is no sudo save, and
**Save a copy…** writes only to this computer. A file the server lists as read-only for your login opens with a **Read-only**
badge and Save disabled. Read-only remote files and saving with sudo are described in
[SSH configuration](ssh.md#read-only-files-and-saving-with-sudo).

## Network Tools

termiHub has built-in **Ping**, **Traceroute**, **Ping sweep**, **Port check**, **DNS lookup**, **HTTP monitor**, **Wake-on-LAN** and **Open ports**. Each tool opens in a tab of its own; once it runs, the tab is named after its target (`Ping: db1`, `Port check: 10.0.0.0/24`). Open a tool from:

- **The Network tools view** in the Activity Bar — its quick actions open each tool empty (**View open ports** among them), and it lists your HTTP monitors; its search finds both tools and monitors
- **The command palette** — type the tool's name, or another name for it (`nslookup`, `dig`, `tracert`, `mtr`, `scan ports`)
- **A connection's right-click menu** — **Network tools** ▸ Ping, Traceroute, DNS lookup or Port check opens the tool filled in with the connection's host (Port check also with its port)
- **A connection saved on a remote agent** — the same **Network tools** menu, and the tool then runs on that agent, where the connection connects from
- **A failed connect** — when a host is unreachable or its name does not resolve, the error offers **Ping host** or **Look up host** as the next step
- **A result row** — right-click a found host, an open port or a resolved DNS record to ping it, check its ports, look up a name it points at, or start a new SSH or Telnet connection to it

Below each tool's heading, **Run on** picks where it runs: this computer or a connected remote agent, so you can test the network from the agent's side. When the chosen agent is offline, the tool says so and offers **Connect agent**; Start stays unavailable until the agent is connected or you pick another place. **Stop** ends a run with a line saying so, such as "Ping stopped after 12 replies"; if a run cannot be stopped, a notice says so and the run stays shown as running. Each result list can be copied or exported (**Export**), and finished runs are kept in the tool's **History** (stored only on this computer), where you can view, re-run or export them. Turn it off with the **Record network tool history** setting.

What each tool adds:

- **Ping** draws a live latency chart; a dashed line marks a reply that was lost, and the legend
  names it. Without the privileges ICMP needs, it times a TCP connection to port 80 instead and
  says so (TTL is then not available).
- **Ping sweep** does the same and says so when it fell back to TCP. On the TCP fallback a host
  counts as up when it accepts or refuses the connection; a host that blocks port 80 looks down.
  To ping it properly, run the tool from a remote agent that may send ICMP.
- **Port check** sorts ports into open, closed and filtered (no answer, usually a firewall).
  **Ping sweep** and **Port check** ask first when a run would take a while.
- **DNS lookup** queries A, AAAA, MX, CNAME, NS, TXT, SRV, SOA, PTR or ANY records. For PTR,
  enter an IP address: the lookup asks its reverse name (`in-addr.arpa` or `ip6.arpa`) and shows
  which name it asked.
- **HTTP monitor** keeps checking a URL in the background. A monitor that goes down shows a toast
  and a badge on the Network tools icon until it answers again or you open it. Monitors are listed
  in the Network tools view; open one to see it: its page and tab carry its name and state, and
  its checks have **Edit**, **Pause**, **Start** and **Stop** above them, with **Delete…** in the
  **…** menu, its response-time chart (a dashed line marks a check that got no response) and how
  many checks failed. The monitor form is laid out like a service editor: **Save and start** stays
  at the bottom of the page, on screen in a small window too. A monitor whose last check failed says why on its
  row, with **Edit…** and **Start**.
  Monitors go in folders, as services do: the view's **…** ▸ **New folder** makes one, a folder's
  row menu has **New monitor**, **New subfolder**, **Sort by name** and **Delete…**, and a
  monitor's row menu has **Move to folder ▸**. Shift- or Ctrl/Cmd-click selects several monitors;
  the selection's row menu starts, pauses, stops, moves or deletes them all at once.
- **Wake-on-LAN** sends a magic packet and keeps a list of **Saved devices**. Wake-on-LAN gets
  no reply, so a send only says the packet was sent: the device may take a minute to start. A
  saved device can hold an optional **Host** (name or address). After a send to that device,
  a **Ping** button named after the host (**Ping nas.local**) opens Ping on it, so you can check
  that it woke.
  Each saved device has the same row menu as a monitor (right-click, **…** or Shift+F10):
  **Wake** (also Space), **Edit…** (also Enter; opens the save dialog with the device in it),
  **Rename** (also F2), **Duplicate**, **Move up** / **Move down** and **Delete…**, which asks
  first and then offers Undo.

A result list exports as CSV; a tool's **History** exports as JSON.

## Services

The **Services** view lists SSH tunnels and file servers in two groups, each with how many run.
**New service** asks what you want to do:

| Entry                             | Creates                                |
| --------------------------------- | -------------------------------------- |
| Reach something through a server  | SSH tunnel, local (`ssh -L`)           |
| Let a server reach something here | SSH tunnel, remote (`ssh -R`)          |
| Browse through a server           | SOCKS5 proxy, dynamic (`ssh -D`)       |
| Open it in a browser              | Web server (HTTP)                      |
| Upload and download files         | FTP server                             |
| Give files to a device            | TFTP server, firmware and network boot |

Each entry opens an editor tab with **Settings** and **Activity**. Activity shows the state, the
address to use, and what happened (started, signed in, connection lost, each retry, stopped),
with the reason and the next step when something failed.

A row shows the service's name and state, and while it runs the address to paste (with
**Copy address**). The states are **Stopped**, **Waiting** (it starts by itself once its agent or
saved passwords are unlocked), **Starting**, **Running**, **Reconnecting** (up to 10 tries),
**Stopping**, **Error**, **Unlinked** (its SSH connection was deleted) and **Offline** (its
agent is not connected). At rest a row shows one icon or one word for its state ("Waiting",
"Unlinked", "Offline"), and the counts above the list use the same words ("2 unlinked"); hover the
word for the whole sentence. The row's actions are, in this order: Start / Stop /
Retry, **Copy address**, **Open in browser**, **Activity**, **Edit**, **Restart**,
**Duplicate**, **Delete**. **Stop all services** ends everything the view lists; when two or more
run it first asks, saying how many stop and listing the ones someone is connected to.

Each group keeps the order you give it: drag a row onto another of its group, press
Ctrl/Cmd+Shift+Up/Down, or choose **Move up** / **Move down** in the row's menu. Each group also
has folders, which work as connection and automation folders do: **New ▾ ▸ Folder for SSH
tunnels** or **Folder for file servers** creates one, F2 renames it, and you drag services into
it or use **Move to folder** in the row's menu. Folders nest, open and close with the arrow keys
and remember it, and the toolbar's **⋯** has **Collapse all**, **Expand all** and **Sort by
name**. Deleting a folder asks first, can be undone, and moves what it held a level up. A service
stays in its own group, and the services of an offline agent stay under its line at the group's
end. Deleting a tunnel or file server offers **Undo**, which puts it back at its place and starts
it again if it was running. To see only the services that need a look, press a count above the list.

## Automations

An automation types into a terminal for you: a recording of what you typed, or steps you put
together. Open the **Automations** view in the Activity Bar.

1. **Record one:** click **Record automation** (in the Automations view, the terminal's … menu or
   the command palette), or **Start recording in “tab”** under **Session ▸** in a terminal's tab
   menu or right-click menu, which records that terminal, type in the terminal, then click the **Stop recording** chip and
   save the recording as a new automation.
2. **Run it:** **Run** on its row types it into the active terminal. **Run on…** in the row's menu
   runs it on several connected terminals at once, after a confirmation that names each one.
3. **Start it by itself:** add a trigger (a hotkey, connecting, disconnecting or matching output)
   in the editor, or a schedule with **Schedule…** in the row's menu.

The details:

- **One place** — The Automations view lists every automation, searchable by name, description and tag. Each row shows its name and description and says what starts it by itself (its hotkeys, triggers and next scheduled run), or what does not start it, and why (its triggers are off, or it waits for you and nobody would be there), in which terminal it runs and at which step, that it waits for you, that its last run failed, or why it cannot run. Run, always visible, types into the active terminal (Space on the selected row, or Ctrl/Cmd+Enter; Space stops it while it runs, and switches a schedule on or off); a double-click or Enter opens the editor. Edit, Run on…, Schedule…, Recent runs, Duplicate and Delete are in the row's menu (the … button or a right-click)
- **Record what you type** — **Record automation** (the Automations view, the terminal's … menu, the command palette or a shortcut) records the keys, pastes and dropped paths of one terminal with their timing, until you click its Stop recording chip. Stopping offers a new automation or adding to one you have; closing that dialog keeps the recording. What you type at a password prompt is left out unless you choose to store it unencrypted; the automation then waits there until you have typed it yourself and press **Continue**, which is only offered while that terminal shows, and ends if you do not within 5 minutes
- **Stop a run** — Every running automation, step by step or typing keys, stops the same way: the Stop chip in the terminal toolbar ("Stop “Health check” (step 2 of 3)"), **Run automation…** in the … menu or the command palette, the **Stop** of its "Running automation…" toast, its row in the Automations view, or its tab's menu. **Hide** takes the toast off screen while the run goes on; how it ended still shows
- **When a run ends** — Every run, on one terminal or several, started by hand or by a schedule, follows one rule. A run that finishes while you watch its terminal (shown, and termiHub's window in front) says nothing: the terminal shows it. One that finishes in a terminal you are not looking at, or while the window is in the background, says so in a short toast ("Ran “Deploy” in Bash 2", with **Show Bash 2**). A run that fails while the window is in the background also asks for attention the way the terminal bell does (the dock icon bounces once, the taskbar button flashes)
- **Make one in the editor** — **New ▾ ▸ Automation…** (or **New automation** in the empty view) opens the editor with no steps yet; add named, ordered steps there, or use **Record steps** to type the next step in a terminal you choose
- **Typed keystrokes** — Or write the keys by hand in a _Type keys_ step (Enter adds `⏎`; other keys via `\t` Tab, `\e` Esc, `\xHH`) and choose the typing speed: as recorded, the same delay everywhere, or no delay
- **Step types** — _Type keys_, _Run command_, _Run script_ (stream a multi-line script), _Run automation_ (run another one in the same terminal), _Wait_, _Wait for you_ (stop until you press Continue, e.g. to type a password), _Run local process_ (run a program on this computer — read the warning under [Automations in Features](features.md#automations) first), plus three control-flow steps:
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
- **Import and export** — Automations as portable JSON, under **Settings → Import & migration → Export automations…** (**Import or export…** in the toolbar's **⋯** menu opens it), like connections and workspaces; a row has no export of its own. The export lists every automation in its folders, all ticked: untick the ones to leave out. Ticking an automation also ticks the automations it runs, directly or through another one, and a line names any it runs that you unticked (**Add them** ticks them again), since without them that step does not work on the other computer. Folders come along: an import puts each automation into the folder it was in, using a folder of the same name in the same place and creating the missing ones (an export of everything also brings the empty folders). Imported automations arrive with their triggers off, and the result says per automation what was imported, left out, refused or switched off; one that was imported in part says so on its row until you have saved it once
- **Running in the status bar** — While any automation runs (by hand, by a trigger or on a schedule), the status bar says so: "1 automation running · step 2 of 3", or "2 automations running", in the waiting colour while a run waits for you. Its menu lists each run with **Show** (its terminal, and **Show output** while its step runs a program on this computer) and **Stop**, and opens the Automations view. While the status bar is hidden it shows at the top right, with missed notifications and active schedules.
- **Program output** — What a _Run local process_ step's program prints shows at the foot of the Automations view, headed by the automation and its step ("Build the release · step 1") and how it ended (Running, Completed, Stopped or Failed with its exit code). From any other view, **Show output** on the run's toast brings it back, and so does the run's History entry while the output is still shown; **Dismiss** takes it away
- **History** — One list of every run, and of every scheduled time at which nothing ran: how it ended, when and where; an opened one names the step that failed, why, what to do, and who or what started it; its **Edit step N** opens the editor on the step that failed, opened and focused, with why at its top until you change it (the failure toast offers it too); a failed run's buttons come in the order its failure toast offers them, so **Run again…** leads when running it again can help and **Edit step N** leads when the automation itself is wrong; **Run again…** opens on the terminal the run went to while that is still open; a run whose terminal's connection dropped offers that terminal's **Reconnect**; a run whose step started a program also keeps the last 20 lines it printed
- **Schedules** — Run an automation every N minutes, daily, or on chosen weekdays at a local time (DST-aware) on chosen saved connections or a broadcast group, while termiHub is open. Schedules are saved off, or with **Save and switch on…**; the first time one is switched on you confirm the target hosts and what is typed there, the status bar shows how many are active, and one button pauses them all. The **Schedules** section of the Automations view, which the status-bar indicator and **Settings → Automation → Schedules** open, lists every schedule and lets you create, edit and delete one, turn one off, or pause them all. A scheduled run only types into terminals that are already connected, never prompts, never overlaps its previous run, and is recorded in the run history as `scheduled`; runs missed while termiHub was closed or the computer slept are skipped (or made up once, per schedule), and the History says what to do

The **Schedules** section of the Automations view shows every scheduled automation run with its
rule, target hosts, next run and last result. Turn a schedule off or on, pause all schedules with
one button, edit, duplicate or delete a schedule. **Run now…**, first in a schedule's menu, asks
once and then runs its automation on its targets right away, by the same unattended rules, so you
can check a new schedule without waiting for its next run; the History records it as your run.
While a schedule runs, the menu's first item is **Stop**. A copy made with **Duplicate** starts
switched off and asks for the hosts again when you switch it on. A schedule that cannot run, whose
last run failed or that did not run says why under its row, with the step that fixes it. **Settings → Automation → Schedules** says how many there
are and opens that list, also when the Automations view is hidden from the activity bar.

## Command Palette

`Cmd+P` / `Ctrl+Shift+P` (or **Open command palette…** in the gear menu) opens one search over
everything you can open or run. With nothing typed, it lists what you picked lately (**Recent**),
then **Open tabs**, **Connections**, **Workspaces**, **Automations**, **Commands** and
**Services**. While no connection is saved, **Get started** comes first: **New connection…**,
**Quick connect…**, **New terminal**, **New service…**, **Import from another tool…**, **Restore from backup…** and,
with experimental features on, **New remote agent…**. The list without a search shows only what can
run here; a search also finds the rest and says why it cannot run.

A search ranks all of these and the settings together by how well each matches: a name that equals
the query, starts with it or has a word starting with it comes first, then one that contains it,
and one that only has its letters scattered in order comes last. So "theme" puts the **Theme**
setting on top, "help" or "docs" finds **Documentation**, and "ssh" finds **New connection…**.

**Open tabs** lists every tab of the window, in any panel or tab group, with where it is (for
example "Lab · Right panel") and its status, then the tabs of your other windows, each named with
its window ("Window 2 · Lab"). Choosing one shows its group, panel and tab and focuses it, bringing
its window to the front; it is found by its title or its connection's name. A saved connection that
is already open, in this window or another, here or on a remote agent, is listed once, as its
connection's row: Enter goes to its tab instead of opening a second session, the row says where,
and `Alt+Enter` (or `Alt`+click) opens another session. **Open tabs** then lists only the tabs
that have no saved connection. A workspace's `Alt+Enter` opens it in a new window, and a service's
lists its other actions; on any other row `Alt+Enter` does nothing. **Go to tab…** opens the palette on every open tab; it is
unbound by default, so bind it under **Settings → Keyboard** if you use it often.

**Services** finds each SSH tunnel and file server by its name, with its kind's icon: start, retry
or stop it, copy its address while it runs, show its Activity or edit it. Each row leads with the
service's name and ends with what it does ("Shop · Start · Service"). A service has one row, with
or without a search, like a connection: Enter runs its lead step (start, stop, retry or the step
that fixes it), and `Alt+Enter` (or `Alt`+click) lists its other actions, such as **Show activity**
and **Edit**. Typing the verb ("edit shop") makes that action the row. **Remote agents** work the same way: one row per agent, whose
Enter does what its row in the sidebar offers, and a search for its name lists **New shell
session**, **Disconnect** and **Edit**. The ways to make a new service follow **New service…**,
then **Stop all services**.

Some commands ask a second question in the palette:

- **Browse files on…** picks a saved connection and opens the File browser on it, connecting
  first if needed.
- **New service…** picks what the new SSH tunnel or file server does and opens its editor.
- **Open transfer view…** opens the dual-pane transfer view for the active tab's session.

## System Monitoring

While an SSH or Docker session (or a session on a remote agent) is in front, the status bar shows
the host's CPU, memory and more. Click the figures for **View history** (charts of the recent
readings), **View processes**, **Pause monitoring** and the refresh interval.

**View history** holds the last 90 readings, so the span follows the refresh interval: 3 minutes
at 2 s, 15 minutes at 10 s. The dialog says the span ("Last 3 min · every 2 s"). Each metric
shows its latest value, peak and average, and its chart names the top of its scale: 100 % for
usage, the highest rate for network. Hover a chart, or focus it and use the arrow keys, to read
a point's value and how long ago it was taken.

Usage charts shade your warning and critical thresholds (Settings ▸ Monitoring) as faint amber
and red zones, labelled beside the plot, and draw the part of the line inside a zone amber or
red. Their axis shows 0 % and 100 %. The latest value takes the same amber or red as the status
bar, with the "Amber from … · Red from …" legend under the span. When monitoring is paused, stale, reconnecting or offline, the
dialog leads with the same state line as the menu, the charts turn grey, and the span and the
axis end at the last reading ("1 min 30 s ending 2 min ago") instead of "now".

**View processes** lists the host's top 50 processes by the sorted column: click **MEM%** to see
the top 50 by memory, not just the busiest 50 re-sorted. The line above the table says what it
holds. The **Search processes** box finds processes by name, user or PID across the whole host. While the
pointer is over the rows or a row has focus, the order holds and only the values update; the list
re-sorts when you move away. A session on an older remote agent lists its top 50 by CPU only, and
the panel says to update the agent.

Each process row has a menu: its **…** button, a right-click, or <kbd>Shift</kbd>+<kbd>F10</kbd>
or the Menu key on a focused row. It holds **Send signal…** (SIGTERM preselected), **Copy PID**
and **Copy row**. <kbd>Delete</kbd> on a focused row opens the same signal confirmation.

**CPU%** is current use, measured over about half a second on every host: local, agents, SSH,
Docker and WSL. It is a percentage of one core, so a process busy on four cores reads 400 %; a
line under the caption says so when a process passes 100 %. A remote host without `/proc` (a
macOS server, for example) can only report the average over each process's run time: the header
then reads **CPU% (avg)** and a line explains it.

- **Settings → Monitoring → Host monitoring** (on by default) turns monitoring of remote sessions
  on or off; a connection's own monitoring setting overrides it.
- **Monitor local shells** (off by default) shows the same for this computer in local shell tabs.
- **Status bar metrics** picks which figures the status bar shows: CPU, memory, disk, swap and
  network.
- **Warn at** (90 % by default) and **Critical at** (95 %) set where a reading turns amber and
  red. The status bar, the host menu's bars and the legend under them all use these values.
- **Refresh every** (2 s by default) is the refresh interval new monitors start at. The host
  menu still changes it for one session.
- **Alert when a host needs a look** (on by default): a host in a background tab whose memory,
  disk or swap stays critical, or whose monitor goes offline, shows a notification (kept under
  the notification bell) and a status-bar chip such as **1 host needs a look**. Down HTTP
  monitors are listed in the same chip. Pick an entry to bring its tab or monitor to the front.
  CPU never alerts: a busy CPU is not running out. Critical usage shows red; a monitor that went
  offline shows amber, on the notification and in the chip alike. An alert names the machine,
  or `user@host` when another monitored tab is on the same machine.

Disk figures cover one filesystem, named beside the reading: **Disk (/)** for a remote host,
**Disk (Data)** for a Mac, **Disk (C:)** for Windows. A separately mounted `/var` or `/home` is
not included.

## Plugins

Plugins add connection types and tools. Manage installed plugins in the **Plugins** view of the
Activity Bar.

1. Open **Settings → Plugins**. Under **Add a plugin**, choose **From file…** for a
   `.termihub-plugin` file, or **From URL…** for an HTTPS address with its SHA-256 checksum.
2. termiHub shows what you are installing before anything is installed: the publisher, the
   platforms it supports, the access it asks for and whether it is signed. For a signed plugin,
   **Trust this publisher** pins its key so later updates are verified automatically. The button
   says what happens, for example **Install**, **Trust publisher and install** or **Install
   anyway** for an unsigned plugin.
3. A **native** plugin (one that ships compiled code) also needs **Enable native plugins** under
   **Settings → Plugins**, which is off by default, and runs in its own sandboxed process. Only
   install native plugins from publishers you trust; see the plugin trust warning in
   [Features](features.md#security).

**Check for plugin updates automatically** (off by default) checks the installed plugins once a
day.

## Keyboard Shortcuts

The most-used default shortcuts:

| Action                        | macOS                                             | Windows / Linux                                               |
| ----------------------------- | ------------------------------------------------- | ------------------------------------------------------------- |
| New local terminal            | `` Cmd+Shift+` `` / `Cmd+T`                       | `` Ctrl+Shift+` `` / `Alt+Shift+N`                            |
| Close active tab              | `Cmd+W`                                           | `Ctrl+Shift+W`                                                |
| Next / previous tab           | `Ctrl+Tab` / `Ctrl+Shift+Tab`                     | `Ctrl+Tab` / `Ctrl+Shift+Tab`                                 |
| Reopen closed tab             | `Ctrl+Cmd+T`                                      | `Alt+Shift+T`                                                 |
| Command palette               | `Cmd+P` / `Cmd+Shift+P`                           | `Ctrl+Shift+P`                                                |
| Find in terminal              | `Cmd+F`                                           | `Ctrl+Shift+F`                                                |
| Go to previous / next command | `Cmd+Up` / `Cmd+Down`                             | `Ctrl+Shift+Up` / `Ctrl+Shift+Down`                           |
| Split right / split down      | `Cmd+\` / `Cmd+D` / `Cmd+Shift+\` / `Cmd+Shift+D` | `Alt+Shift+\` / `Alt+Shift+D` / `Alt+Shift+-` / `Alt+Shift+O` |
| Toggle sidebar                | `Cmd+B`                                           | `Ctrl+Shift+B`                                                |
| Open settings                 | `Cmd+,`                                           | `Ctrl+,`                                                      |
| Show all keyboard shortcuts   | `Cmd+K` `Cmd+S`                                   | `Ctrl+F1`                                                     |
| … outside a terminal          | `F1`                                              | `F1`                                                          |
| Save (in an editor)           | `Cmd+S`                                           | `Ctrl+S`                                                      |

Windows/Linux defaults use `Ctrl+Shift` or `Alt+Shift` so that common shell keys such as `Ctrl+W` and `Ctrl+B` still reach the terminal. Bare function keys such as `F1` and `F6` go to the program running in a focused terminal (htop, mc, nano, …); their `Ctrl` / `Cmd` variants work there too. Every shortcut can be rebound under **Settings → Keyboard**. See [Keyboard Shortcuts & Conflict Avoidance](keyboard-shortcuts.md) for the reasoning and the command-navigation and focus keys.

## Themes and Layout

**Settings → Appearance → Theme** picks the color theme: **Dark**, **Light**, **Solarized Dark**,
**Solarized Light**, **High contrast dark**, **High contrast light**, **System** (follows the operating system's dark or light mode, also when it
changes while termiHub runs), your own themes and themes installed by plugins. Hovering a theme
in the list previews its colors. The theme changes every open terminal at once and never
interrupts a session.

- **Custom themes ▸ New theme…** opens the theme editor: a name, the theme it is **Based on**, and a color for
  each part of the interface (backgrounds, activity bar, sidebar and tabs, text, borders and
  accent, status, indicators, terminal, the 16 ANSI colors, scrollbar). Changes preview live;
  **Cancel** goes back to the previous theme.
- With a custom theme selected, **Edit…** and **Delete** appear beside it. Deleting the theme in use
  switches to Dark.
- **Import / export themes**, the same row as on **Settings → Import & migration**:
  **Import theme…** adds the themes of a `.json` file and uses the first. A name that already
  exists gets a "(2)" suffix; invalid colors fall back to the base theme's, with a warning.
  **Export theme…** opens the list of your custom themes, the one in use ticked: tick the ones
  to save, without switching to them. One theme is saved as a single-theme file, several as one
  file. With no custom theme it is off and says why.

**Customize layout** (gear menu) arranges the window. Changes apply immediately:

- **Activity bar** — visible or hidden; on the left, right or top.
- **Sidebar** — visible or hidden; on the left or right.
- **Status bar** — visible or hidden. While it is hidden, a pill at the top right of the
  terminal toolbar still shows missed notifications and active schedules, with the same words as
  in the status bar.
- Presets: **Default** (everything shown), **Focus** (no sidebar) and **Zen** (no activity bar,
  sidebar or status bar). **Reset to default** restores the default layout.

When the activity bar is hidden, toggle the sidebar with `Cmd+B` / `Ctrl+Shift+B`. Right-click
the activity bar to hide or show single views.

## Saved Passwords

**Settings → Passwords → Saved passwords** decides where termiHub keeps saved passwords and key
passphrases. The first time you tick a save box, termiHub asks.

- **System store** — macOS Keychain, Windows Credential Manager or the Secret Service keyring on
  Linux (recommended on an installed copy). The status bar shows the store's name; when it cannot
  be reached, the indicator turns amber and opens Settings.
- **Master password** — termiHub encrypts the saved passwords and locks them with a password you
  set (at least 8 characters; recommended for a portable copy). It cannot be recovered if you
  forget it: **Forgot master password?** in the **Unlock saved passwords** dialog removes the saved
  passwords from termiHub. A connect that was waiting goes on and asks for its password, and the
  message offers **Set master password**, which opens the new master-password setup in
  **Settings → Passwords**. The old encrypted file is kept next to it as
  `credentials.enc.reset-<date and time>`. If you remember the old password later, use
  **Restore passwords from before the reset…** in **Settings → Passwords**: enter the old master
  password, check the preview, and the old passwords are added to the ones saved now. A password
  you saved again since the reset is kept unless you choose **Use the versions in the file**, and
  the old file stays where it is. One message, **Incorrect master password.**, means the master
  password was wrong wherever you type it. If the file cannot be read (another program holds it open, or permissions are
  wrong), the dialog says so and offers **Try again**; nothing is reset. termiHub asks for the
  master password when you start it and again after the **Auto-lock timeout** without use. The
  status bar shows a key with **Passwords locked** / **Passwords unlocked**; click it for a menu
  with **Lock now** (or **Unlock…**), the auto-lock timeout and **Password settings…**. After an
  auto-lock the menu and the **Unlock saved passwords** dialog say so, for example "Saved
  passwords locked after 15 minutes without use."
  The **Unlock saved passwords** dialog says what asked for it: a connect ("Unlock to connect to
  prod-db (SSH) with its saved password."), a file server or SSH tunnel that could not start
  ("Unlock to start the file server “share” with its saved password."), or an agent reading a
  saved password. After the unlock the file server or tunnel starts again by itself. A background
  read that belongs to nothing termiHub can name says "A background task needs a saved
  password." and starts nothing afterwards.
  **Auto-lock timeout** locks saved passwords after inactivity (Never, 5, 15 or 30 minutes, or 1 hour;
  15 minutes by default). **Change master password** is under **Master password options**. You
  can also unlock with Touch ID or Windows Hello.
- **Don't save passwords** — you are asked for passwords each time you connect.

Choosing a card only selects it; the arrow keys move between the cards without changing
anything. The **Switch to …** button under the cards starts the switch. Switching between the
system store and a master password moves the saved passwords; switching to **Don't save
passwords** deletes them, after asking. To move saved passwords to another
computer, include them in **Settings → Backup & restore** (the backup is passphrase-protected).

## Backup and Restore

**Settings → Backup & restore** saves your connections, settings, plugins, host keys and saved
passwords to one passphrase-locked file and restores it on any computer.

- **Back up…** chooses what goes in (connections, settings, themes, keyboard shortcuts,
  workspaces, automations and schedules, tunnels and servers, network tools, trusted host keys and
  certificates, installed plugins and, if you want, the saved passwords) and the backup
  passphrase. Under the button, the page says when this computer last saved a backup and to
  which file (**Last backup: Dec 20, 2026, 9:30 AM · termihub-backup-….json**), or **Never backed
  up**. A restore does not change that line.
- **Restore…** opens a backup and lets you pick, part by part, whether to restore it and whether
  to merge it with what you have or replace it. Replace removes what is not in the backup.
  When a merged part holds items saved differently here, **Which ones differ** names them and
  you choose **Keep the versions saved here** or **Use the versions in the file**; the second
  says what it replaces. Restoring passwords from an older export offers the same choice. Picking
  such an older password export in **Restore…** offers to restore its passwords with the file
  already chosen, so only its passphrase is left to enter. Unless you turn it off, a restore first saves a safety copy of what it changes. After the
  restart a notice says what was restored and until when you can undo it, with **Keep** and
  **Undo restore**. Once that notice is closed, the same page shows a **Safety copy** row with its
  date until it is deleted (at the next restore or after 30 days): **Undo that restore…** puts
  your previous setup back and restarts termiHub, **Show** opens its folder, and **Delete…**
  removes it after asking. Both undo buttons first ask the same "Undo restore?" question, with
  **Cancel** and **Undo and restart**. **Restore and restart** and **Undo and restart** ask, as
  quitting does, before they end a session that cannot keep running or discard an unsaved editor;
  **Cancel** there changes nothing.

A backup records the system it was made on. Keyboard shortcuts restored from a Mac backup on
Windows or Linux use **Ctrl** where the Mac used **Cmd** (and the reverse on a Mac), and they get
the same checks as **Import shortcuts**: unknown actions, keys termiHub refuses and keys another
action has are skipped. After the restart a notice lists what was converted or skipped.

Imports from other tools, and import or export of single parts such as connections, are on
**Settings → Import & migration**.

## Settings

Click the gear icon > **Open settings** (`Cmd+,` / `Ctrl+,`) to open the settings tab. The list on the left groups the categories under **General**, **Terminal**, **Connections**, **Automation**, **Security and data** and **Advanced** (folded until you open it). **Search settings…** at the top (focused when Settings opens, and on `Cmd+F` / `Ctrl+F`) filters every category by label and description and marks the categories with matches. Changes save automatically; each field briefly shows that it was saved. A setting that follows its built-in default says **Default** beside its label; once changed it shows **Reset to default**, which returns only that setting to the default, keeps the keyboard focus on that setting and offers **Undo**. A page with changed settings shows **Reset this page (N changed)** at its top: it returns that page's changed settings to their defaults in one step, with one **Undo**. **Backup & restore ▸ Reset all settings** asks first, then offers **Undo** too: it puts back the settings, keyboard shortcuts and layout in every window. A setting whose reset also changes something outside the settings file (log verbosity, the auto-lock timeout, native plugins, file-manager integration, the update check) keeps its own **Reset to default**. The **Changed · N** chip beside the search says how many settings and keyboard shortcuts differ from their default; click it to list only those (click again to show everything). Typing **changed** (or **modified**) in the search does the same; add words to narrow it, e.g. **changed cursor**. A search that finds nothing offers **Search the command palette for “…”** when the palette finds something; for a host name, **Connect to …** and **Save as new connection…**; then **Show what you changed**, and last **Clear search**. Saved connections can keep their own font family, font size, scrollback buffer, cursor style, cursor blink, line ending and horizontal scrolling; while any do, a line above that setting says how many, and **Show** lists them — click one to open its connection editor.

termiHub stores its configuration in a per-system folder (listed in
[Privacy](privacy.md#deleting-it-all)). To use another folder, start termiHub from the
[command line](#command-line) with the `TERMIHUB_CONFIG_DIR` environment variable set:

```bash
TERMIHUB_CONFIG_DIR=~/my-project/termihub-config termihub
```

## Open in termiHub

termiHub can add **Open in termiHub** to the right-click menu of your file manager: Explorer on
Windows, Finder on macOS, and Nautilus, KDE (Dolphin) or Thunar on Linux. It is offered once
after the first start, and set up under **Settings → Open in termiHub** (**Add to …**,
**Update**, **Remove from …**). No administrator rights are needed.

- **Quick-access entries** — one or more named entries, each opening a local shell, a WSL
  distribution, a new Docker or Podman container with the folder mounted, or the session picker.
  On Windows an entry can show always or only in the extended menu (Shift+right-click). Drag the
  entries to reorder them.
- **When opening a folder** — what happens when no entry matches: **Ask which session** (the
  picker) or **Open a new terminal**.
- **Always open a new window** — open sessions in a new window instead of a tab in the running
  termiHub.

The session picker opens inside termiHub, starting it first if it is not running. It lists local
shells, WSL distributions, and **New container…** under Docker and Podman (pick an image and the
mount path). **Remember choice** makes the pick the default.

From a terminal, `termihub spawn` does the same (see [Command line](#command-line)):

```bash
termihub spawn --location ~/projects/app          # the default entry, in the running termiHub
termihub spawn --location . --pick                # show the session picker
termihub spawn --location . --kind container --container-image ubuntu:24.04
termihub spawn --location . --new-window
```

`--kind` takes `local`, `wsl`, `container`, `ssh` or `auto`. `termihub install-shell-integration`
and `termihub uninstall-shell-integration` add or remove the file-manager entries from a script.

## Command Line

The examples in this guide call the program `termihub`. Where it is depends on the system:

| System                 | Program                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------- |
| Linux (`.deb`, `.rpm`) | `termihub`, installed as `/usr/bin/termihub`                                        |
| Linux AppImage         | the `.AppImage` file itself, for example `./termiHub-0.1.0-linux-x64.AppImage`      |
| macOS                  | `/Applications/termiHub.app/Contents/MacOS/termihub`                                |
| Windows                | `"C:\Program Files\termiHub\termihub.exe"`; the installer does not add it to `PATH` |

On macOS and Windows, use the full path, or add the folder to your `PATH`.

## Updates

termiHub checks for a new release on startup and every 24 hours (**Settings → Updates → Check
for updates automatically**; **Check for updates** always works, here and in **About**). Every
way to Updates opens **Settings → Updates**: the status-bar chip, the gear menu's **Updates**,
**About**'s check, the command palette and the recovery dialog's **Get the latest version**. A new
version shows in the status bar and in a popup. **What's new** shows its release notes in place,
the same way in the popup and in **Settings → Updates**; links in them open in your browser.
termiHub never installs an update on its own: where the release carries the signed in-app updater
(Windows MSI, macOS app, Linux AppImage), click **Download and install**, then **Restart to
update**; other installs open the downloads page. Once the download is verified, the popup says
the version is ready to install and offers **Restart to update** or **Later**. **Skip this
version** hides a regular update that isn't downloading; a security update is always shown. The
popup stays out of the way while **Settings → Updates** is open. When the restart would end a local shell, a
serial session or another session that cannot keep running, or discard an unsaved editor,
termiHub first lists them, as quitting does; **Cancel** keeps everything open.

## Tips and Tricks

- **Open with a double-click** — Double-click any connection to open it immediately
- **Organize by project** — Use folders to group connections by project or environment
- **Color-code tabs** — Assign colors to distinguish production, staging, and dev
- **Share configs** — Use external connection files in a git repo for team-wide connection lists
- **Env var placeholders** — Use `${VAR}` so shared configs work across machines
- **Split for comparison** — Split the view to compare output from two sessions side by side
- **Auto-SFTP** — The file browser auto-connects to SFTP when you click an SSH tab
