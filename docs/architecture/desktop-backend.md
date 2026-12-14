# desktop-backend

## Level 2: Backend Modules

The table lists the top-level modules of `src-tauri/src/` (regenerated from the directory for #4369). Modules named `*_projection` are the backend projection regions that ADR-14 makes the single source of UI state.

| Module                   | Location                                          | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Boot**                 | `src-tauri/src/boot/`                             | Ordered Tauri `setup()` phases (ARCH-002): managed-state construction, projection-region seeding (`seed_projection_regions`), intent-route registration, background tasks                                                                                                                                                                                                                                                                               |
| **App tasks**            | `src-tauri/src/app_tasks.rs`                      | Owned background-task tracking for deterministic shutdown (ARCH-007)                                                                                                                                                                                                                                                                                                                                                                                    |
| **CLI**                  | `src-tauri/src/cli/`                              | Pre-init print-and-exit flags (`--version`, `--help`, `--list-workspaces`)                                                                                                                                                                                                                                                                                                                                                                              |
| **Commands**             | `src-tauri/src/commands/`                         | Tauri IPC command handlers, one file per area (session, connection, agent, files, transfer, tunnel, credential, plugin, projection, remote desktop, workspace, logs, …)                                                                                                                                                                                                                                                                                 |
| **Projection substrate** | `src-tauri/src/projection/`                       | Transport-neutral, server-authoritative, versioned per-region diff channels with multi-subscriber fan-out and intent routing (ADR-14, #2149)                                                                                                                                                                                                                                                                                                            |
| **Projection regions**   | `src-tauri/src/*_projection/`, `layout/`          | One authority per UI domain: `session_projection` (lifecycle + backend reconnect redrive), `connections_projection`, `agents_projection`, `settings_projection`, `system_monitor_projection`, `transfers_projection`, `file_browser_projection`, `broadcast_projection`, `restore_cohort_projection`, `workflow_projection`, `plugin_sandbox_projection` (read-only) and `layout` (`LayoutStore`); the `tunnels` region lives in `tunnel/projection.rs` |
| **Session**              | `src-tauri/src/session/`                          | Desktop `SessionManager` — wraps core `ConnectionType` instances via the registry; remote (agent) proxy, background sessions, graphical (VNC/RDP) sessions, host-key trust stores                                                                                                                                                                                                                                                                       |
| **Terminal**             | `src-tauri/src/terminal/`                         | Agent manager (deploy, version check, setup, update, reconnect), JSON-RPC client, X11 forwarding, cross-platform X server provisioning orchestrator (`xserver/`)                                                                                                                                                                                                                                                                                        |
| **Connection**           | `src-tauri/src/connection/`                       | Connection config persistence, CRUD, jump-host resolution, credential scoping and migration                                                                                                                                                                                                                                                                                                                                                             |
| **Credential**           | `src-tauri/src/credential/`                       | Credential store abstraction — OS keychain, master password (Argon2id + AES-256-GCM), named credentials, vault, biometric/OS-auth unlock, auto-lock                                                                                                                                                                                                                                                                                                     |
| **Files**                | `src-tauri/src/files/`                            | Local and SFTP file browsing, bookmarks, drag-out, folder watching, and the persisted transfer queue with relaunch (`transfer/`)                                                                                                                                                                                                                                                                                                                        |
| **Tunnel**               | `src-tauri/src/tunnel/`                           | SSH tunnel manager — local, remote, and dynamic (SOCKS5) forwarding, auto-start, `tunnels.json` persistence, the `tunnels` region                                                                                                                                                                                                                                                                                                                       |
| **Embedded servers**     | `src-tauri/src/embedded_servers/`                 | Desktop hosting of the core HTTP/FTP/TFTP servers                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Network**              | `src-tauri/src/network/`                          | Desktop network-diagnostics manager over the core network tools                                                                                                                                                                                                                                                                                                                                                                                         |
| **Agent service**        | `src-tauri/src/agent_service.rs`                  | Shared "desktop controls a service hosted on a remote agent" layer (tunnels, embedded servers, tools)                                                                                                                                                                                                                                                                                                                                                   |
| **Run location**         | `src-tauri/src/run_location.rs`                   | Routes a service/tool invocation to the local registry or a remote agent proxy                                                                                                                                                                                                                                                                                                                                                                          |
| **Workspace**            | `src-tauri/src/workspace/`                        | Workspace save/restore, per-workspace settings, last session, import trust                                                                                                                                                                                                                                                                                                                                                                              |
| **Macros / Workflows**   | `src-tauri/src/macros/`, `workflows/`             | Read-only readers of the stored files of older builds (migration, reconcile, old backups), and the step vocabulary automations share                                                                                                                                                                                                                                                                                                                    |
| **Automations**          | `src-tauri/src/automations/`                      | The one automation model (`type-keys` / `run-automation` steps next to the shared ones), its store and run history, the migration from macros and workflows and its reconcile pass ([concept](concepts/implemented/automations.html), #5818)                                                                                                                                                                                                            |
| **Schedules**            | `src-tauri/src/schedules/`                        | Scheduled automation runs (PROD-043; schema v3 since #5818)                                                                                                                                                                                                                                                                                                                                                                                             |
| **Session history**      | `src-tauri/src/session_history/`                  | Persisted history of opened sessions                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Backup**               | `src-tauri/src/backup/`                           | Unified backup and restore of all app data (PROD-068)                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Window**               | `src-tauri/src/window/`                           | Multi-window foundation — backend authority for multi-window state (#1900)                                                                                                                                                                                                                                                                                                                                                                              |
| **Spawn**                | `src-tauri/src/spawn/`                            | "Open in termiHub" spawn rendezvous — `SpawnRequest` wire types, per-user IPC transport, CLI classifier, per-OS file-manager registration (`registry.rs`)                                                                                                                                                                                                                                                                                               |
| **Plugin protocol**      | `src-tauri/src/plugin_protocol.rs`                | Custom URI scheme serving installed plugins' files from an app-controlled origin (#2251)                                                                                                                                                                                                                                                                                                                                                                |
| **Platform glue**        | `src-tauri/src/*_clipboard*`, `macos_services.rs` | Native clipboard bindings for RDP file paste (macOS / Windows / Linux) and the macOS Services-menu provider                                                                                                                                                                                                                                                                                                                                             |
| **Utils**                | `src-tauri/src/utils/`                            | Shell/Docker/VS Code/X11 detection, env expansion, errors, portable mode, single instance, file logging, panic hook, diagnostics bundle, test bridge                                                                                                                                                                                                                                                                                                    |
| **IPC wire fixtures**    | `src-tauri/src/ipc_wire_fixtures.rs`              | Runtime wire-contract golden fixtures (MOCK-005)                                                                                                                                                                                                                                                                                                                                                                                                        |

System monitoring has no desktop module of its own: the collectors are in `core/src/monitoring/` and the desktop owns them through `session/monitoring_controller.rs` and the `system_monitor_projection` region.

## Error Handling

**Rust backend:**

- `anyhow::Result<T>` for application code
- `thiserror` for custom error types in library-facing APIs
- Error propagation with `?` operator, context added with `.context("description")`
- No `.unwrap()` in production code — all mutex locks use proper error propagation

**TypeScript frontend:**

- Try-catch around all Tauri IPC calls
- Error display in terminal pane when connections fail (inline, not modal)
- Graceful degradation: a failed terminal doesn't crash the app

## Async Patterns

- **Tokio** runtime for all async operations in Rust
- **Bounded channels** (`sync_channel(64)`) for terminal output with backpressure
- **Output coalescing**: backend reads coalesce pending chunks (up to 32 KB) into a single IPC event
- **Output flow control** (PERF2-002): the terminal counts bytes handed to `xterm.write` until
  their write callback fires, calls `set_terminal_output_paused` above a 2 MiB high watermark and
  resumes below 512 KiB. While paused the output pump stops reading, so the bounded channel and
  the OS PTY buffer backpressure the program; input is unaffected. For an agent-proxied session
  (#4416) the pause is forwarded to the agent as `connection.output_flow`, whose own session pump
  (or session daemon) then stops reading, so the remote PTY backpressures the program. The agent
  I/O task hands agent output to each session over an unbounded route, so it never blocks or
  drops a chunk; the agent's pause bounds that backlog. The agent itself caps each session's
  output queued for its transport at 512 KiB (#4439): over that the session pauses itself the
  same way, so the backlog read before a pause lands is bounded in bytes, not by latency. An
  agent older than protocol 0.27.0 is
  never paused, and its sessions fall back to the terminal's 32 MiB staged-output cap
- **Task cancellation**: each terminal session owns its async tasks, cleaned up on close

## IPC Communication

```text
Frontend → Backend:  Tauri Commands (request-response, JSON-serialized)
Backend → Frontend:  Tauri Events (push-based, JSON-serialized)
```

- **Commands** for actions: `create_terminal`, `send_input`, `resize_terminal`, `close_terminal`
- **Events** for streaming: `terminal-output` events routed by session ID
- **Singleton dispatcher**: frontend uses O(1) Map-based routing instead of per-terminal global listeners

## Spawn IPC & Shell-Integration Registration

The **"Open in termiHub" shell integration** (`src-tauri/src/spawn/`, concept
[`shell-context-menu-integration.html`](concepts/implemented/shell-context-menu-integration.html),
epic #1363) lets an OS file-manager context-menu entry or a `termiHub spawn --location <path>`
CLI call open a new session tab **in the already-running window** (brought to focus), or launch the
app first if none is running. Both sources — plus a deliberately-deferred `termihub://spawn` deep
link — funnel through one `SpawnRequest`.

**Rendezvous over a per-user IPC channel.** A `termiHub spawn …` invocation is detected from the raw
process arguments **before** Tauri initialises (`spawn::classify_command`), turned into a
`SpawnRequest`, and forwarded to a running instance over a per-user transport: a Windows named pipe
`\\.\pipe\termihub-spawn-{username}` or a macOS/Linux Unix domain socket
`{runtime_dir}/termihub-spawn-{uid}.sock`, carrying newline-delimited JSON. The server is started in
`tauri::Builder::setup()` for the app lifetime; on receipt it re-emits the request as the
`spawn-request` Tauri event, which the frontend consumes to focus the window, resolve the connection
type, and open a session tab `cd`'d to the target (dir → `cd <path>`; file → `cd <parent>`; missing →
home + warning toast). If **no** running instance answers, the invocation becomes the running
instance and self-handles its own request (threaded into `setup()` as a pending spawn), so a cold
start still opens the target once the UI is ready.

```mermaid
sequenceDiagram
    participant OS as File manager / CLI
    participant New as termiHub spawn (new process)
    participant IPC as Per-user pipe/socket
    participant Run as Running instance
    participant UI as Frontend
    OS->>New: termiHub spawn --location <path>
    New->>New: classify_command → SpawnRequest
    New->>IPC: connect + send JSON
    alt a running instance is listening
        IPC->>Run: SpawnRequest
        Run->>UI: emit "spawn-request"
        UI->>UI: focus window · resolve type · open tab cd'd to path
        New-->>OS: exit (forwarded)
    else nothing listening
        New->>New: become the running instance,<br/>self-handle as pending spawn
    end
```

**Connection-type resolution priority** (frontend): `--connection` flag → clicked entry's
`--entry-id` → first "Always" entry → fallback setting ("Show session picker" / "Use system default
shell"). The session-picker branch of that fallback is the one still-open sub-issue (#1366).

**Per-OS registration** (`spawn/registry.rs`) is entirely **user-level — no admin/elevation** — and
fully installable/uninstallable from the Settings ▸ Open in termiHub page or the
`(un)install-shell-integration` CLI, with every registration losslessly removing only what it wrote:

- **Windows** — `HKCU\Software\Classes\{Directory|Directory\Background|*}\shell\termihub_<slug>`;
  `Icon` points at the executable's own icon resource (`<exe>,0`); `Extended` hides an entry behind
  Shift+right-click; ≥3 entries collapse into a cascading submenu.
- **macOS** — per-entry Automator Quick Action `.workflow` bundles under `~/Library/Services`, plus
  the app-level `NSServices` entry declared in `src-tauri/Info.plist` and served by a native provider
  (`macos_services.rs`) for file managers that surface app Services rather than Quick Actions.
- **Linux** — XDG `.desktop` launchers + Nautilus scripts + KDE service menus (KDE5/6) + Thunar
  `uca.xml`, written only for the file managers detected on the box; launchers reference the themed
  `termihub` icon.

**CLI and a running app (#5245, #7336).** The `(un)install-shell-integration` subcommands
read-modify-write `settings.json`, which a running app never re-reads (its next save would drop
the change). So they refuse while any termiHub uses the same settings folder: every running app
holds a **shared** OS advisory lock (`flock` / `LockFileEx`) on `.termihub-running.lock` in its
config dir for its whole lifetime (several installed instances coexist), and the CLI takes it
**exclusively**. In portable mode the CLI first takes the portable `data/.termihub.lock` too. If
either is held, the command changes nothing, prints "use Settings in the running termiHub" and exits
with code 1. OS locks die with their process, so a crashed app never blocks the command, and a
leftover lock file is harmless. Read-only commands (`--list-workspaces`, `--help`, `--version`) and
`spawn` take no lock and work while the app runs.

**Bundle assets.** The integration needs almost no static bundle configuration: the only
build-time asset is `src-tauri/Info.plist` (auto-merged into the macOS `.app` by tauri-bundler),
the Windows registry `Icon` reuses the bundled `.exe`'s embedded icon, and the Linux launchers use
the themed icon the `deb`/`rpm` bundler already installs. Every other surface (workflow bundles,
desktop files, `uca.xml`) is **generated at runtime** by the registration code — no `externalBin`
helper is bundled. Because registration writes **absolute exe paths** into system-global locations,
the launch-time comparison of the registered path to `current_exe()` drives a **reinstall banner**
when they diverge (e.g. a moved portable install) — see [ADR-13](#adr-13-multi-instance-with-a-spawn-ipc-rendezvous).
Per-OS manual verification steps live in [testing.md](testing.md#manual-testing).
