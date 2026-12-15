# Desktop Backend

The desktop backend is the `termihub` crate in `app/src-tauri/`. It is a Tauri 2 application that
hosts the core connection backends (see [Core](core.md)), owns every piece of shared UI state as a
projection region (see [Projection model](projection.md)), and talks to remote agents over SSH
(see [Remote agent](agent.md)).

## Modules

| Module                   | Location                                                                                               | Responsibility                                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Boot**                 | `app/src-tauri/src/boot/`                                                                              | The ordered `setup()` phases (`sequence.rs`, see [Boot](#boot)), logging init, recovery warnings                                                                                         |
| **App tasks**            | `app/src-tauri/src/app_tasks.rs`                                                                       | Owned background-task tracking for deterministic shutdown                                                                                                                                |
| **CLI**                  | `app/src-tauri/src/cli/`                                                                               | Pre-init print-and-exit flags (`--version`, `--help`, `--list-workspaces`) and the shell-integration subcommands                                                                         |
| **Commands**             | `app/src-tauri/src/commands/`                                                                          | Tauri IPC command handlers, one file per area (session, connection, agent, files, transfer, credential, plugin, projection, remote desktop, workspace, backup, update, …)                |
| **Projection substrate** | `app/src-tauri/src/projection/`                                                                        | Versioned per-region diff channels, multi-subscriber fan-out and intent routing                                                                                                          |
| **Projection regions**   | `app/src-tauri/src/*_projection/`, `layout/`, `tunnel/projection.rs`, `embedded_servers/projection.rs` | One authority per UI domain; the full list is in [Projection model](projection.md#regions)                                                                                               |
| **Session**              | `app/src-tauri/src/session/`                                                                           | `SessionManager` (wraps core `ConnectionType` instances), agent proxy (`remote_proxy`), graphical (VNC/RDP) sessions, monitoring controller, SSH/RDP host-key trust stores, session logs |
| **Terminal**             | `app/src-tauri/src/terminal/`                                                                          | Agent manager (deploy, setup, version check, update, reconnect), JSON-RPC client, X11 forwarding, X server provisioning (`xserver/`)                                                     |
| **Connection**           | `app/src-tauri/src/connection/`                                                                        | Connection and settings persistence, CRUD, jump-host resolution, credential scoping                                                                                                      |
| **Credential**           | `app/src-tauri/src/credential/`                                                                        | Credential store: OS keychain, master-password vault, named credentials, OS-auth unlock, auto-lock (see [Credentials](credentials.md))                                                   |
| **Files**                | `app/src-tauri/src/files/`                                                                             | Local and SFTP browsing, bookmarks, drag-out, folder watching, the persisted transfer queue (see [Files and transfers](files.md))                                                        |
| **Tunnel**               | `app/src-tauri/src/tunnel/`                                                                            | SSH tunnel manager (local, remote, dynamic SOCKS5), auto-start, `tunnels.json`, the `tunnels` region                                                                                     |
| **Embedded servers**     | `app/src-tauri/src/embedded_servers/`                                                                  | Desktop hosting of the core HTTP/FTP/TFTP servers, the `services` region                                                                                                                 |
| **Network**              | `app/src-tauri/src/network/`                                                                           | Network-diagnostics manager over the core tools, Wake-on-LAN storage, HTTP monitors                                                                                                      |
| **Agent service**        | `app/src-tauri/src/agent_service.rs`, `agent_service/`                                                 | "Desktop controls a service hosted on an agent" (tunnels, embedded servers, tools)                                                                                                       |
| **Run location**         | `app/src-tauri/src/run_location.rs`                                                                    | Routes a service or tool to the local registry or an agent                                                                                                                               |
| **Workspace**            | `app/src-tauri/src/workspace/`                                                                         | Workspace save/restore, per-workspace settings, last session, import trust (see [Workspaces, settings and backup](workspaces.md))                                                        |
| **Automations**          | `app/src-tauri/src/automations/`, `schedules/`, `macros/`, `workflows/`                                | The automation model, store, run history and schedules; `macros/` and `workflows/` convert standalone macro and workflow files into automations (see [Automations](automations.md))      |
| **Session history**      | `app/src-tauri/src/session_history/`                                                                   | Persisted history of opened sessions (Recent sessions view)                                                                                                                              |
| **Backup**               | `app/src-tauri/src/backup/`                                                                            | Unified backup and restore of all app data                                                                                                                                               |
| **Window**               | `app/src-tauri/src/window/`                                                                            | Multi-window management, chrome and boot theme script, geometry, quit flow                                                                                                               |
| **Spawn**                | `app/src-tauri/src/spawn/`                                                                             | "Open in termiHub": `SpawnRequest`, per-user IPC rendezvous, per-OS file-manager registration (see [Open in termiHub](#open-in-termihub))                                                |
| **Plugin protocol**      | `app/src-tauri/src/plugin_protocol.rs`                                                                 | Custom URI scheme serving installed plugins' files from an app-controlled origin (see [Plugins](plugins.md))                                                                             |
| **Platform glue**        | `app/src-tauri/src/*_clipboard*`, `macos_services.rs`                                                  | Native clipboard bindings for RDP file paste and the macOS Services-menu provider                                                                                                        |
| **Utils**                | `app/src-tauri/src/utils/`                                                                             | Shell/Docker/VS Code detection, env expansion, portable mode, single instance, data-dir lock, file logging, panic hook, diagnostics bundle, test bridge server                           |
| **IPC wire fixtures**    | `app/src-tauri/src/ipc_wire_fixtures.rs`                                                               | Golden fixtures that pin the wire shape of commands and events                                                                                                                           |

System monitoring has no desktop module of its own: the collectors are in `crates/core/src/monitoring/`;
the desktop drives them through `session/monitoring_controller.rs` and publishes the
`system-monitors` region (see [Services and tools](services.md#system-monitoring)).

## Boot

`run_setup_phases` (`app/src-tauri/src/boot/sequence.rs`) fixes the order of the `setup()` phases and
threads values between them. A test implementation of the `BootPhases` trait records a trace so
the ordering invariants are asserted without a running app.

```mermaid
flowchart LR
    A[platform and<br/>capture] --> B[config dir] --> C[plugin host +<br/>connection-type registry]
    C --> D[network] --> E[credentials and<br/>connections] --> F[session managers]
    F --> G[tunnels] --> H[projection:<br/>seed regions,<br/>register intents] --> I[secondary managers]
    I --> J[spawn IPC] --> K[finalize]
```

## IPC

Three channels connect the WebView and the backend:

| Channel        | Direction          | Used for                                                                                                                                |
| -------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Commands**   | frontend → backend | Request/response actions (`create_connection`, `send_input`, `resize_terminal`, `close_terminal`, file operations, …)                   |
| **Events**     | backend → frontend | Streams and notifications: `terminal-output` routed by session id, transfer progress, agent setup progress, `spawn-request`, …          |
| **Projection** | both               | `projection_subscribe` returns a region snapshot; diffs follow as events; mutations are intents (see [Projection model](projection.md)) |

- Every production `invoke` is typed: `scripts/internal/gen-command-types.mjs` generates
  `app/src/types/commands.generated.ts`, which the test helper `app/src/test/fakeBackend.ts` is keyed by.
  `check-invoke-contract.mjs` cross-checks every `invoke` argument key against the Rust command's
  parameter names, which Tauri matches by name at runtime.
- Rust types crossing the boundary are exported to TypeScript with ts-rs into
  `app/src/types/generated/`.
- The frontend routes terminal output through one Map-based dispatcher, not per-terminal global
  listeners.

## Error handling

- Rust: `anyhow::Result` with `.context(…)` in application code, `thiserror` types at library
  boundaries, no `.unwrap()` in production code.
- Frontend: every IPC call is wrapped; a failed connection shows inline in its pane, not as a
  modal; `ErrorBoundary` (`app/src/components/ui/`) keeps a crashed view from taking the app down.
- Boot problems that do not stop the app (an unreadable store, a failed migration) become
  `RecoveryWarning`s shown to the user after startup.

## Async patterns and output flow control

- Tokio for all async I/O. Each session owns its tasks; they are cancelled on close and the
  app-level tasks are tracked in `app_tasks.rs` for a deterministic shutdown.
- Session output goes through bounded channels (`OUTPUT_CHANNEL_CAPACITY` = 64 in
  `crates/core/src/output/mod.rs`); the emitter coalesces pending chunks up to 32 KiB
  (`MAX_COALESCE_BYTES`) into one `terminal-output` event.
- **Flow control.** The terminal counts bytes handed to `xterm.write` until their callback fires.
  Above a 2 MiB high watermark it calls `set_terminal_output_paused`, below 512 KiB it resumes.
  While paused the output pump stops reading, so the bounded channel and the OS PTY buffer
  backpressure the program; input is unaffected.
- For an agent session the pause is forwarded as `connection.output_flow`; the agent's session
  pump (or session daemon) then stops reading. The agent also caps each session's output queued
  for its transport at 512 KiB and pauses itself above that, so the backlog is bounded in bytes.

## Open in termiHub

The shell integration (`app/src-tauri/src/spawn/`) lets a file-manager context-menu entry or `termihub spawn --location <path>` open a session tab in
the running window, or start the app if none runs. Decision record: [ADR-13](../architecture.md#adr-13-single-instance-per-installation-with-a-spawn-ipc-rendezvous).

```mermaid
sequenceDiagram
    participant OS as File manager / CLI
    participant New as termihub spawn (new process)
    participant IPC as Per-user pipe/socket
    participant Run as Running instance
    participant UI as Frontend
    OS->>New: termihub spawn --location <path>
    New->>New: classify_command → SpawnRequest
    New->>IPC: connect + send JSON
    alt a running instance is listening
        IPC->>Run: SpawnRequest
        Run->>UI: emit "spawn-request"
        UI->>UI: focus window · resolve type · open tab cd'd to path
        New-->>OS: exit (forwarded)
    else nothing listening
        New->>New: become the running instance,<br/>handle the request after setup()
    end
```

- **Rendezvous.** `spawn::classify_command` detects a spawn from the raw arguments before Tauri
  initialises. The request travels as newline-delimited JSON over a per-user transport: the named
  pipe `\\.\pipe\termihub-spawn-{username}` on Windows, the socket
  `{runtime_dir}/termihub-spawn-{uid}.sock` on macOS and Linux.
- **Connection type.** The frontend (`useSpawnRequests.ts`) resolves it by priority: the
  `--connection` flag, the clicked entry's `--entry-id`, the first "Always" entry, then the
  fallback setting (session picker or system default shell). A directory opens `cd <path>`, a
  file `cd <parent>`, a missing path opens home with a warning.
- **Registration** (`spawn/registry.rs`) is user-level only, installed and removed from Settings ▸
  Open in termiHub or the `(un)install-shell-integration` CLI, and removes only what it wrote:
  - Windows: `HKCU\Software\Classes\{Directory|Directory\Background|*}\shell\termihub_<slug>`;
    three or more entries become a cascading submenu.
  - macOS: Automator Quick Action bundles under `~/Library/Services`, plus the app's `NSServices`
    entry (`app/src-tauri/Info.plist`, served by `macos_services.rs`).
  - Linux: XDG `.desktop` launchers, Nautilus scripts, KDE service menus and Thunar `uca.xml`, for
    the file managers detected.
- Registration writes absolute executable paths, so a mismatch with `current_exe()` at launch
  (for example a moved portable install) shows a reinstall banner.
- **CLI and a running app.** The install commands read-modify-write `settings.json`, which a
  running app would overwrite. Every running app holds a shared OS lock on
  `.termihub-running.lock` in its config dir; the CLI takes it exclusively (and the portable
  `data/.termihub.lock` in portable mode) and refuses with exit code 1 while an app runs.
  Read-only commands and `spawn` take no lock.
