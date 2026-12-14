# termiHub — quickstart (draft)

> **Draft for review (MKT-3).** Install → first local shell → first SSH connection, using
> the real UI flow and the real scripts (`scripts/setup.sh`, `scripts/dev.sh`). Steps are
> verified against the current repo. `TODO(maintainer)` marks where screenshots help.
>
> Last verified against `develop` at `652dff95f` (2026-10-24).

## 1. Get termiHub

### Option A — download a release (recommended for users)

Download the build for your platform from the
[GitHub Releases page](https://github.com/armaxri/termiHub/releases). Assets follow the
pattern `termiHub-<version>-<platform>.<ext>` (for example,
`termiHub-0.1.0-macos-arm64.dmg`).

> **Beta note:** v0.1.0 binaries are **unsigned**. On macOS 15 and later, approve the first
> launch in **System Settings → Privacy & Security → Open Anyway** (macOS 14 and earlier:
> right-click the app → **Open** → **Open**). On Windows, choose **Keep** if the browser holds
> the download back, and click **More info → Run anyway** if SmartScreen warns. See the [installation guide](../installation.md) for the full per-platform steps.

### Option B — run from source (for contributors)

```bash
git clone https://github.com/armaxri/termiHub.git
cd termiHub
./scripts/setup.sh     # install deps + initial build
./scripts/dev.sh       # start dev mode with hot-reload
```

`./scripts/setup.sh` installs all frontend and Rust dependencies and does an initial build;
`./scripts/dev.sh` launches the app in development mode. See [Development setup](../contributing.md#development-setup)
for prerequisites (Node.js 20.19+, pnpm, Rust, and the Tauri v2 platform packages).

> TODO(maintainer): screenshot of the freshly-launched empty window (activity bar +
> sidebar + empty terminal view).

## 2. Open your first local shell

The fastest way to confirm everything works is a local terminal:

1. Open termiHub. You land in the VS Code-inspired three-column layout: **Activity Bar**
   (far left) → **Sidebar** → **Terminal View**.
2. Press the new-terminal shortcut — **Ctrl+Shift+`** (Win/Linux) or **Cmd+Shift+`**
   (macOS) — or click **New terminal** in the toolbar.
3. A local shell opens as a tab, using your auto-detected shell (zsh/bash on macOS/Linux;
   PowerShell/cmd/Git Bash on Windows). Type a command such as `echo hello` to confirm.

You now have a working terminal. To save it as a reusable connection, use the flow below.

## 3. Create your first SSH connection

1. Click **Connections** in the Activity Bar, then the **+** button to add a connection.
2. Fill in the form:
   - **Name** — a label, e.g. `my-server`
   - **Type** — **SSH**
   - **Host** and **Port** (default `22`)
   - **Username**
   - **Method** — **SSH key** (the default; set **Key path**, e.g. `~/.ssh/id_ed25519`),
     **Password** (asked at connect unless saved), **SSH agent**, or
     **Keyboard-interactive (OTP / 2FA)**
3. Click **Save**.
4. **Double-click** the connection (or right-click → **Connect**) to open a session. With
   password auth, termiHub prompts for the password; it is not written to the config file.

> **Tip:** if you don't have an SSH key yet:
>
> ```bash
> ssh-keygen -t ed25519 -C "your_email@example.com"
> ssh-copy-id -i ~/.ssh/id_ed25519.pub user@hostname
> ```
>
> Then set **Method → SSH Key** and **Key Path → `~/.ssh/id_ed25519`**. See the
> [SSH guide](../ssh.md) for platform-specific agent/keychain setup.

## 4. Browse remote files

Click on your open SSH tab — the sidebar file browser **auto-connects via SFTP** to that
host. From there you can browse, upload, download, create, rename, and delete files, and
double-click a file to edit it in the built-in Monaco editor (changes save back over SFTP).

> TODO(maintainer): screenshot of the SFTP browser + an open editor tab.

### Editing files over FTP

FTP / FTPS connections browse and edit through the same file browser and editor, with a
few protocol limits the editor calls out (an **FTP** badge in the editor toolbar):

- **Writability comes from the server's listing.** termiHub reads the MLSD `perm` fact —
  the rights of _your_ login — and falls back to the `LIST` permission bits. A file the
  server reports as read-only opens with a **Read-only** badge and Save disabled. When the
  server reports nothing (e.g. Windows/DOS-style listings), the editor shows a note that a
  save may be rejected.
- **Saves re-upload the whole file** (`STOR`) and are **not atomic** — an interrupted save
  can leave a truncated file on the server. Keep a copy of important edits.
- **No elevated (sudo) save** and no "Save a copy" fallback: those need an SSH/SFTP
  connection.

## 5. Go further

- **Split the view** — click **Split** in the toolbar, or drag a tab to a panel edge, to
  run sessions side by side.
- **Organize connections** — create folders and drag connections into them; color-code
  tabs to distinguish prod / staging / dev.
- **Open the command palette** — **Cmd+P** or **Cmd+Shift+P** (macOS) / **Ctrl+Shift+P** (Win/Linux) to search
  and run any command.
- **Try a tunnel or a network tool** — set up local/remote/dynamic SSH forwarding in the SSH
  connection editor's **Port Forwarding** section, or run ping / traceroute / port check /
  DNS / HTTP monitor / Wake-on-LAN from the Network tools view, the command palette or a
  connection's right-click **Network tools** menu.

For more, see the [user guide](../user-guide.md), the [SSH](../ssh.md) and
[serial](../serial.md) guides, and [Logs and troubleshooting](../logs-and-troubleshooting.md).
