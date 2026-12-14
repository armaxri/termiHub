# termiHub Architecture Documentation

> Based on the [arc42](https://arc42.org) template for software architecture documentation.

---

## Table of Contents

1. [Introduction and Goals](#1-introduction-and-goals)
2. [Architecture Constraints](#2-architecture-constraints)
3. [Context and Scope](#3-context-and-scope)
4. [Solution Strategy](#4-solution-strategy)
5. [Building Block View](#5-building-block-view)
6. [Runtime View](#6-runtime-view)
7. [Deployment View](#7-deployment-view)
8. [Cross-cutting Concepts](#8-cross-cutting-concepts)
9. [Architecture Decisions](#9-architecture-decisions)
10. [Quality Requirements](#10-quality-requirements)
11. [Risks and Technical Debts](#11-risks-and-technical-debts)
12. [Glossary](#12-glossary)

---

## 1. Introduction and Goals

### Requirements Overview

**termiHub** is a modern, cross-platform terminal hub for managing multiple terminal connections. It provides a VS Code-like interface with support for split views, drag-and-drop tabs, and organized connection management.

**Core capabilities:**

- **Multiple terminal types** — Local shells (zsh, bash, cmd, PowerShell, Git Bash), SSH, Telnet, Serial, Docker, and WSL (Windows Subsystem for Linux)
- **VS Code-inspired UI** — Activity bar, sidebar, split view support with customizable layout (presets: default, focus, zen)
- **Drag-and-drop tab management** — Up to 40 concurrent terminals with per-tab color coding
- **Connection organization** — Folder hierarchies with import/export and external connection file support
- **SSH file browser** — Browse, upload, download, and edit remote files via SFTP
- **SSH tunneling** — Local, remote, and dynamic (SOCKS5) port forwarding with visual tunnel editor
- **Built-in editor** — Edit local and remote files with syntax highlighting (Monaco Editor)
- **Theme system** — Dark, Light, and System (auto-detect OS preference) themes
- **X11 forwarding** — Forward remote GUI applications to local X server
- **Session persistence** — Remote agent sessions survive disconnects and agent restarts via daemon architecture
- **Schema-driven connection settings** — Connection types declare their configuration as schemas; the UI renders forms dynamically without hardcoded knowledge of any backend
- **Cross-platform** — Windows, Linux, macOS

**Example use case:** A developer uses local shells for builds, serial connections to interface with hardware, remote agents on headless servers for background sessions, SSH tunnels to expose remote services, and SFTP for seamless file transfer — all from a single window.

### Quality Goals

| Priority | Quality Goal   | Description                                                 |
| -------- | -------------- | ----------------------------------------------------------- |
| 1        | Cross-platform | Run identically on Windows, Linux, and macOS                |
| 2        | Performance    | Support 40 concurrent terminals without degradation         |
| 3        | Extensibility  | Add new terminal types with minimal code changes            |
| 4        | Reliability    | Handle disconnections, reconnections, and errors gracefully |
| 5        | Usability      | VS Code-familiar interface with minimal learning curve      |

### Stakeholders

| Role                            | Contact                 | Expectations                                                                  |
| ------------------------------- | ----------------------- | ----------------------------------------------------------------------------- |
| Creator / Lead Developer        | Arne Maximilian Richter | Full-featured terminal hub for multi-protocol workflows                       |
| Developers / DevOps / Sysadmins | (Target users)          | Reliable multi-protocol terminal with organized connections and file transfer |
| Contributors                    | (Open source)           | Clear architecture, coding standards, and contribution workflow               |

---

## 2. Architecture Constraints

### Technical Constraints

| Constraint                             | Rationale                                                                                                   |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Tauri 2.x** as application framework | Small binary (~5 MB vs Electron's ~100 MB), lower memory footprint, Rust backend for performance and safety |
| **React 18 + TypeScript** for frontend | Mature ecosystem, best-in-class drag-and-drop (dnd-kit) and split view (react-resizable-panels) libraries   |
| **Rust** for backend                   | Memory safety, cross-platform PTY/serial/SSH support, async I/O via tokio                                   |
| **Windows 10 1809+** minimum           | Required for ConPTY (Windows pseudo-terminal) support                                                       |
| **Credential storage optional**        | Master-password encryption available but optional; SSH passwords can be prompted at connection time         |

### Organizational Constraints

| Constraint                   | Rationale                                                     |
| ---------------------------- | ------------------------------------------------------------- |
| Single developer (initially) | Architecture must be simple enough for one person to maintain |
| MIT License                  | Permissive open-source for broad adoption                     |
| GitHub-based workflow        | Issues, PRs, Actions for CI/CD                                |

### Convention Constraints

| Constraint           | Detail                                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Conventional Commits | All commit messages follow the `type(scope): subject` format                                                         |
| Keep a Changelog     | User-facing changes recorded as per-branch fragments in `docs/changes/`, consolidated into `CHANGELOG.md` at release |
| Merge commits only   | No squash or rebase merges — preserve full commit history                                                            |

---

## 3. Context and Scope

### Business Context

The following diagram shows termiHub in its operational environment — a developer interacting with multiple systems simultaneously.

```mermaid
graph TB
    DEV[Developer]

    subgraph "termiHub"
        APP[Desktop Application]
    end

    LOCAL[Local OS<br/>Build tools, shells]
    WSL_ENV[WSL Distros<br/>Linux on Windows]
    SERIAL[Serial Devices<br/>Hardware, IoT, MCUs]
    SSH_HOST[SSH Servers<br/>Build servers, remote hosts]
    TELNET_HOST[Telnet Servers<br/>Network equipment]
    DOCKER[Docker Containers<br/>Isolated environments]
    FS[File Systems<br/>Local and remote via SFTP]
    AGENT[Remote Agents<br/>Background sessions on<br/>remote hosts]
    X11[X11 Server<br/>Remote GUI apps]

    DEV -->|Keyboard / Mouse| APP
    APP -->|PTY| LOCAL
    APP -->|wsl.exe| WSL_ENV
    APP -->|COM / ttyUSB| SERIAL
    APP -->|SSH protocol| SSH_HOST
    APP -->|Telnet protocol| TELNET_HOST
    APP -->|Docker API / CLI| DOCKER
    APP -->|SFTP / Local FS| FS
    APP -->|SSH + JSON-RPC| AGENT
    APP -->|X11 forwarding| X11
```

| Partner               | Description                                                                                                                                   |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Developer**         | Primary user interacting via keyboard and mouse                                                                                               |
| **Local OS**          | Host operating system providing shells (bash, zsh, PowerShell, cmd, Git Bash) via PTY                                                         |
| **WSL Distros**       | Windows Subsystem for Linux distributions accessible on Windows hosts                                                                         |
| **Serial Devices**    | Hardware connected via USB-to-serial adapters (IoT devices, networking equipment, microcontrollers)                                           |
| **SSH Servers**       | Remote machines (build servers, cloud instances, ARM devices) accessed over SSH; also used for tunneling and X11 forwarding                   |
| **Telnet Servers**    | Legacy network equipment accessed via Telnet                                                                                                  |
| **Docker Containers** | Isolated container environments for development, testing, and CI workflows                                                                    |
| **File Systems**      | Local and remote file systems for browsing and transfer                                                                                       |
| **Remote Agents**     | Remote machines running `termihub-agent` for background shell sessions, serial proxy, Docker containers, file browsing, and system monitoring |
| **X11 Server**        | Local X display server (XQuartz on macOS, VcXsrv via winget on Windows, native on Linux) for remote GUI application forwarding                |

### Technical Context

```mermaid
graph LR
    subgraph "termiHub Process"
        WV[WebView<br/>React UI]
        IPC[Tauri IPC<br/>Commands + Events]
        RUST[Rust Backend]
    end

    WV <-->|JSON over IPC| IPC
    IPC <-->|Function calls| RUST

    RUST -->|ConPTY / forkpty| PTY[PTY API]
    RUST -->|serialport crate| SERIAL_API[Serial Port API]
    RUST -->|russh crate| SSH_API[SSH/SFTP Protocol]
    RUST -->|tokio TcpStream| TELNET_API[TCP Socket]
    RUST -->|bollard / CLI| DOCKER_API[Docker Engine]
    RUST -->|wsl.exe| WSL_API[WSL API]
    RUST -->|std::fs / russh-sftp| FS_API[File System API]

    PTY --> OS[Operating System]
    SERIAL_API --> HW[Serial Hardware]
    SSH_API --> NET1[Network]
    TELNET_API --> NET2[Network]
    DOCKER_API --> CONTAINERS[Containers]
```

| Channel            | Technology                                                | Format                                        |
| ------------------ | --------------------------------------------------------- | --------------------------------------------- |
| Frontend ↔ Backend | Tauri IPC (commands + events)                             | JSON-serialized Rust structs                  |
| Backend → PTY      | `portable-pty` crate (ConPTY on Windows, forkpty on Unix) | Raw bytes                                     |
| Backend → Serial   | `serialport` crate                                        | Raw bytes                                     |
| Backend → SSH      | `russh` crate (pure-Rust)                                 | SSH protocol (encrypted)                      |
| Backend → Telnet   | `tokio::net::TcpStream`                                   | Telnet protocol (IAC, NAWS, TTYPE, ECHO, SGA) |
| Backend → Docker   | `bollard` crate (Docker Engine API) or Docker CLI         | Raw bytes via PTY/exec                        |
| Backend → WSL      | `wsl.exe` invocation (Windows only)                       | Raw bytes via PTY                             |
| Backend → FTP      | `suppaftp` crate (async, `async-rustls` TLS)              | FTP/FTPS control + data channels              |
| Backend → Files    | `std::fs` (local) / `russh-sftp` (remote)                 | File I/O                                      |

---

## 4. Solution Strategy

| Decision              | Choice                                | Rationale                                                                                                                                                                                                            |
| --------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application framework | **Tauri 2** over Electron             | ~5 MB binary (vs ~100 MB), lower memory, Rust backend, native system integration                                                                                                                                     |
| Frontend framework    | **React 18** over Svelte              | Larger ecosystem, mature dnd-kit and react-resizable-panels libraries, better AI-assisted development support                                                                                                        |
| State management      | **Zustand**                           | Minimal boilerplate, single store, no provider wrappers, good TypeScript support                                                                                                                                     |
| Backend language      | **Rust**                              | Memory safety, cross-platform PTY/serial/SSH, async I/O with tokio                                                                                                                                                   |
| Terminal rendering    | **xterm.js**                          | Industry-standard terminal emulator, canvas-based rendering, add-on ecosystem                                                                                                                                        |
| Code editor           | **Monaco Editor**                     | VS Code's editor component — syntax highlighting, language detection, find/replace for local and remote file editing                                                                                                 |
| Backend extensibility | **`ConnectionType` trait + registry** | Schema-driven connection types in `termihub-core` — each backend declares its settings schema, capabilities, and lifecycle; the UI renders forms dynamically (see [ADR-7](#adr-7-connectiontype-trait-and-registry)) |
| IPC pattern           | **Commands + Events**                 | Commands for request-response (create terminal, send input), events for streaming (terminal output)                                                                                                                  |
| Connection storage    | **JSON files with generic config**    | Connections stored as `{type, config}` pairs where config is a type-specific JSON object; schemas define validation                                                                                                  |
| Credential handling   | **Optional credential store**         | Master password encryption (Argon2id key derivation + AES-256-GCM), native OS keychain (macOS Keychain / Windows Credential Manager / Linux Secret Service via the `keyring` crate), or no-storage (prompt-only)     |

---

## 5. Building Block View

### Level 1: System Overview

```mermaid
graph TB
    subgraph "Tauri Desktop App"
        UI[React UI Layer]
        IPC[Tauri IPC Bridge]

        subgraph "Rust Backend"
            SM_D[Session Manager]
            TUNNEL[Tunnel Manager]
            CRED[Credential Store]
            REG_D["ConnectionType Registry<br/>(Local, SSH, Serial, Telnet,<br/>Docker, WSL)"]
            RB[RemoteBackend<br/>Agent Proxy]
        end
    end

    CORE["termihub-core<br/>(Shared Library)<br/>ConnectionType trait · Schema · Registry<br/>Backends · Config · Protocol · Files · Monitoring"]

    subgraph "Remote Agent (termihub-agent)"
        SM_A[Session Manager]
        REG_A["ConnectionType Registry<br/>(Shell, Docker, SSH, Serial)"]
        SM_A --> DAEMONS["Session Daemons<br/>(Shell · Docker · SSH)"]
        SM_A --> SERIAL_B[Serial Backend]
        SM_A --> FILES[File Browsing]
        SM_A --> MON[System monitoring]
    end

    UI <--> IPC
    IPC <--> SM_D
    SM_D --> REG_D
    SM_D --> RB
    SM_D --> TUNNEL
    SM_D --> CRED

    RB -->|SSH + JSON-RPC| SM_A

    REG_D -.->|implementations from| CORE
    REG_A -.->|implementations from| CORE
```

**Contained building blocks:**

| Building Block                  | Description                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **React UI Layer**              | Frontend application rendered in Tauri's WebView with schema-driven connection forms, theme engine, tunnel editor, and customizable layout                                                                                                                                                                                                                               |
| **Tauri IPC Bridge**            | Bidirectional communication layer between frontend and backend                                                                                                                                                                                                                                                                                                           |
| **Session Manager**             | Orchestrates terminal session lifecycle using the `ConnectionType` registry — creates, routes I/O, and cleans up sessions for all connection types                                                                                                                                                                                                                       |
| **ConnectionType Registry**     | Runtime registry of available connection types. Each type is a `ConnectionType` trait implementation registered at startup with its settings schema, capabilities, and factory function. Both desktop and agent maintain their own registries populated from `termihub-core` backends.                                                                                   |
| **Tunnel Manager**              | Manages SSH port forwarding tunnels (local, remote, dynamic SOCKS5) with auto-start, status tracking, and persistence                                                                                                                                                                                                                                                    |
| **Credential Store**            | Optional encrypted credential storage via master password (Argon2id + AES-256-GCM), with auto-lock timeout                                                                                                                                                                                                                                                               |
| **RemoteBackend**               | Proxy to remote agent instances — forwards I/O as JSON-RPC over SSH                                                                                                                                                                                                                                                                                                      |
| **Shared Core (termihub-core)** | Shared Rust library containing the `ConnectionType` trait, `ConnectionTypeRegistry`, settings schema system, concrete backend implementations (local shell, SSH, serial, telnet, Docker, WSL), config types, error types, protocol types, session helpers, file operations, monitoring parsers, transport traits, and output processing — used by both desktop and agent |
| **Remote Agent**                | Standalone binary (`termihub-agent`) for background sessions, file browsing, and system monitoring. Dispatches JSON-RPC requests via [`jsonrpsee`](https://crates.io/crates/jsonrpsee) `RpcModule`, delegating to the core `ConnectionType` registry. See [Remote Protocol](remote-protocol.md) for the protocol specification.                                          |

### Level 2: Frontend Components

```mermaid
graph LR
    subgraph "Frontend Components"
        APP[App Root]
        AB[Activity Bar]
        SB[Sidebar]
        TV[Terminal View]

        APP --> AB
        APP --> SB
        APP --> TV
        APP --> THEME[Theme Engine]

        SB --> CL[Connection List]
        SB --> CE[Connection Editor]
        SB --> FB[File Browser]
        SB --> TS[Tunnel Sidebar]

        TV --> TL[Tab Layout]
        TV --> SP[Split Panels]

        TL --> TERM[Terminal Component]
        TL --> FE[File Editor<br/>Monaco]
        TL --> TE[Tunnel Editor]
        SP --> TERM
    end

    subgraph "Schema-Driven Forms"
        DF[DynamicField]
        CSF[ConnectionSettingsForm]
        DF --> CSF
    end

    subgraph "Backend Services"
        SM[Session Manager]
        CM[Connection Manager]
        FM[File Manager]
        TUN[Tunnel Manager]

        SM --> REG[ConnectionType Registry]
        CM --> CONFIG[Config Storage]
        FM --> SFTP[SFTP Client]
    end

    TERM <-.->|Tauri Events| SM
    CL <-.->|Tauri Commands| CM
    FB <-.->|Tauri Commands| FM
    CE --> CSF
    TS <-.->|Tauri Commands| TUN
```

| Component             | Location                           | Responsibility                                                                                                                                                                                                                                                                                                                     |
| --------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Activity Bar**      | `src/components/ActivityBar/`      | Icon navigation (Connections, File Browser, Tunnels, Settings) and the **Open Connections** panel trigger                                                                                                                                                                                                                          |
| **Open Connections**  | `src/components/OpenConnections/`  | **Primary connection monitoring panel.** Modal listing all open connections across every subsystem (local sessions, agent connections, sessions on agents, SSH tunnels, SFTP, monitoring) with per-row Kill or Stop and per-section "Stop all…" buttons; Close has the initial focus (#6117). Opened from the settings wheel menu. |
| **Sidebar**           | `src/components/Sidebar/`          | Connection list, agent nodes, file browser panels                                                                                                                                                                                                                                                                                  |
| **Connection Editor** | `src/components/ConnectionEditor/` | Schema-driven connection editing using `ConnectionSettingsForm`                                                                                                                                                                                                                                                                    |
| **Terminal View**     | `src/components/Terminal/`         | Tab bar, split panels, xterm.js terminal instances                                                                                                                                                                                                                                                                                 |
| **File Editor**       | `src/components/FileEditor/`       | Monaco Editor for local and remote file editing                                                                                                                                                                                                                                                                                    |
| **Tunnel Editor**     | `src/components/TunnelEditor/`     | Visual SSH tunnel configuration with diagram                                                                                                                                                                                                                                                                                       |
| **Services Sidebar**  | `src/components/ServicesSidebar/`  | SSH tunnels and file servers in one list: groups, search, New by intent, rows (`ServiceListItem`)                                                                                                                                                                                                                                  |
| **DynamicForm**       | `src/components/DynamicForm/`      | Generic schema-driven form renderer — renders `SettingsField` definitions as UI widgets (text, password, select, file picker, key-value list, etc.)                                                                                                                                                                                |
| **Settings Panel**    | `src/components/Settings/`         | Two-panel settings with categories: General, Appearance, Terminal, External Files, Security, plus Customize Layout dialog                                                                                                                                                                                                          |
| **Log Viewer**        | `src/components/LogViewer/`        | Backend + frontend log entries, ordered by their `timestampMs` epoch-ms key (backlog merged chronologically on mount) and shown as locale `HH:MM:SS.mmm`; saved/copied logs use ISO-8601 UTC, redacted like the export (#4536, #7017)                                                                                              |
| **Theme Engine**      | `src/themes/`                      | Dark/Light/System theme management, CSS variable application, xterm.js live re-theming                                                                                                                                                                                                                                             |
| **Design System**     | `src/components/ui/`               | Shared UI primitives (Button, Input, Field, Select, Modal, Toggle) + Toast feedback hub — token-driven skins over Radix / react-hook-form / sonner. All dialogs and forms compose from these.                                                                                                                                      |
| **App Store**         | `src/store/appStore.ts`            | Zustand store for UI-local state plus the per-region mirror caches. Backend projection regions own shared state (ADR-14); the store renders from them and routes mutations back as intents                                                                                                                                         |
| **API Service**       | `src/services/api.ts`              | Tauri command wrappers                                                                                                                                                                                                                                                                                                             |
| **Event Service**     | `src/services/events.ts`           | Tauri event listeners and dispatcher                                                                                                                                                                                                                                                                                               |

### Design System

The frontend is built on a shared **design system** (`src/components/ui/`) that keeps every screen visually and behaviorally consistent:

- **Primitives** — `Button`, `Input`, `Field`, `Select`, `Modal`, `Toggle`: thin, token-driven skins over installed libraries (Radix for `Modal`/`Select`, `@radix-ui/react-switch` for `Toggle`, `react-hook-form` + `zod` for forms). Dialogs and forms compose from these instead of hand-rolling CSS. Editors build their form with `useZodEditorForm` (`src/hooks/useZodEditorForm.ts`). It returns the form, a stable value snapshot, and per-path zod errors that update on the same render as the edit. Each error is wired into its field's `<Field error>`, so a disabled Save always shows its reason. A `Modal` holding unsaved input sets `dirty`, so Escape, a scrim click, the X and `ModalClose` buttons ask through the shared `UnsavedChangesDialog` before discarding.
- **Feedback** — a `Toast` hub (`src/components/ui/Toast/`, over `sonner`) plus an async `Button` lifecycle (idle → pending → success/error). Every mutating/async action gives immediate feedback; nothing resolves silently.
- **Tokens** — all visual values come from `src/styles/variables.css` (colors, spacing, radii, shadows, control heights, z-index, transitions). No raw hex, per-component overlays, or ad-hoc scrollbars.
  - **Spacing scale** — `--spacing-xxs` 2 · `xs` 4 · `xs-sm` 6 · `sm` 8 · `sm-md` 10 · `md` 12 · `lg` 16 · `xl` 24 · `2xl` 32 px. Component `padding`/`margin`/`gap` must use these tokens (enforced by `src/styles/tokenDiscipline.test.ts`); true geometry such as icon clearance or indent alignment goes in a named, commented component custom property (e.g. `--password-toggle-space`).

The system is authoritative: its concept lives at [`docs/concepts/implemented/ui-modernization.html`](concepts/implemented/ui-modernization.html), the rules are in `.claude/CLAUDE.md` (UI / Design System), and the `ui-design` subagent (`.claude/agents/ui-design.md`) enforces them. New UI must compose from the primitives and use tokens only.

### Level 2: Backend Modules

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

### Level 2: Shared Core Modules

The `termihub-core` crate is the shared backend engine that both the desktop and agent depend on. It defines the `ConnectionType` trait and registry, settings schema system, concrete backend implementations, and all shared types and utilities. The goal is that both consumers are thin transport adapters over core — a bug fixed in core fixes it everywhere.

```mermaid
graph TD
    subgraph "termihub-core"
        direction TB

        subgraph "Connection Layer"
            CT["ConnectionType trait<br/>type_id · display_name · settings_schema<br/>capabilities · connect · disconnect<br/>write · resize · subscribe_output<br/>monitoring · file_browser"]
            REG["ConnectionTypeRegistry<br/>register · create · available_types"]
            SCH["SettingsSchema<br/>SettingsGroup · SettingsField · FieldType<br/>Condition · SelectOption"]
            VAL["Validation<br/>validate_settings · ValidationError"]
        end

        subgraph "Backend Implementations"
            LS["local_shell<br/>(feature: local-shell)"]
            SSH_B["ssh<br/>(feature: ssh)"]
            SER_B["serial<br/>(feature: serial)"]
            TEL_B["telnet<br/>(feature: telnet)"]
            DOC_B["docker<br/>(feature: docker)"]
            WSL_B["wsl<br/>(feature: wsl, windows)"]
        end

        subgraph "Shared Infrastructure"
            BUF["buffer/ — RingBuffer"]
            CFG["config/ — ShellConfig, SshConfig,<br/>DockerConfig, SerialConfig, WslConfig"]
            ERR["errors.rs — CoreError,<br/>SessionError, FileError"]
            OUT["output/ — OutputCoalescer,<br/>OSC 133 prompt-mark detection"]
            PROTO["protocol/ — JSON-RPC types,<br/>error codes"]
        end

        subgraph "Capability Modules"
            FILES["files/ — FileBrowser trait,<br/>LocalFileBrowser, FileEntry"]
            MON["monitoring/ — MonitoringProvider,<br/>SystemStats, parsers"]
            SESS["session/ — Transport traits,<br/>shell/SSH/Docker/serial helpers"]
        end
    end

    LS --> CT
    SSH_B --> CT
    SER_B --> CT
    TEL_B --> CT
    DOC_B --> CT
    WSL_B --> CT
    CT --> REG
```

| Module                      | Location                                                                         | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Connection**              | `core/src/connection/`                                                           | The central abstraction layer: `ConnectionType` async trait (the unified interface all backends implement), `ConnectionTypeRegistry` (runtime registry with factory functions), `SettingsSchema` types for dynamic UI form generation (groups, fields, field types including text, password, number, boolean, select, port, file path, key-value list, object list), `Condition` for conditional field visibility, `Capabilities` (monitoring, file browser, resize, persistent), and settings validation                                                                                                                            |
| **Backends**                | `core/src/backends/`                                                             | Concrete `ConnectionType` implementations, each gated behind a cargo feature flag: `local_shell` (portable-pty), `ssh` (russh + russh-sftp with auth, file browser, monitoring, X11), `serial` (serialport crate), `telnet` (raw TCP + IAC, NAWS window size, TERMINAL-TYPE, ECHO/SGA, character or line input mode, optional prompt-driven auto-login), `docker` (bollard + file browser + streaming `docker exec` transfers for the queue, #3567), `wsl` (Windows only), `ftp` (suppaftp — FTP/FTPS client with file browser + transfers, desktop-only; see [§8 FTP client sessions](#ftp-client-sessions-and-the-transfer-queue)) |
| **Buffer**                  | `core/src/buffer/`                                                               | `RingBuffer` — 1 MiB circular byte buffer for output replay and serial capture                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Config**                  | `core/src/config/`                                                               | Unified configuration types (`ShellConfig`, `SshConfig`, `DockerConfig`, `SerialConfig`, `WslConfig`, `PtySize`, `EnvVar`, `VolumeMount`) with config value expansion utilities (`${VAR}` and tilde expansion via `shellexpand`)                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Errors**                  | `core/src/errors.rs`                                                             | Shared error types (`CoreError`, `SessionError`, `FileError`) with `From` conversions for `std::io::Error`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Files**                   | `core/src/files/`                                                                | `FileBrowser` async trait (the single file-capability interface across core, desktop and agent), `LocalFileBrowser` implementation, `FileEntry` struct, and utilities (`chrono_from_epoch`, `format_permissions`, `normalize_path_separators`, `list_dir_sync`)                                                                                                                                                                                                                                                                                                                                                                      |
| **Monitoring**              | `core/src/monitoring/`                                                           | `MonitoringProvider` trait, `SystemStats`, `CpuCounters`, `StatsCollector` trait, and parsers (`parse_stats`, `parse_cpu_line`, `cpu_percent_from_delta`, `parse_meminfo_value`, `parse_df_output`, `MONITORING_COMMAND`)                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Output**                  | `core/src/output/`                                                               | `OutputCoalescer` for batching terminal output and `PromptMarkDetector` for the OSC 133 prompt-start mark                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Protocol**                | `core/src/protocol/`                                                             | `JsonRpcNotification` (agent → desktop push) and standard/application error code constants; request/response handling is delegated to [`jsonrpsee`](https://crates.io/crates/jsonrpsee)                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Session**                 | `core/src/session/`                                                              | Transport traits (`OutputSink`, `ProcessSpawner`, `ProcessHandle`) and session helpers — shell command building, SSH argument building, Docker CLI argument building, serial config parsing and port management                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Embedded servers**        | `core/src/embedded_servers/`                                                     | HTTP/FTP/TFTP file servers (incl. `ftp_server.rs`) on the core `Service` trait, hostable on the desktop or an agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Service / Tool**          | `core/src/service/`, `core/src/tool/`                                            | Uniform traits for long-lived services and one-shot / streaming tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Network**                 | `core/src/network/`                                                              | Built-in network diagnostic tools (ping, ping sweep, port scan, open ports, traceroute, DNS, Wake-on-LAN) shared by desktop and agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Tunnel**                  | `core/src/tunnel/`                                                               | Shared SSH tunnel forwarding substrate (local/remote/dynamic)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **IPC**                     | `core/src/ipc/`                                                                  | Shared local-socket / named-pipe transport and NDJSON framing (#1386)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Layout**                  | `core/src/layout/`                                                               | Panel-tree layout algebra shared with the desktop `LayoutStore`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Reconnect / restore**     | `core/src/reconnect_backoff.rs`, `core/src/restore_mode.rs`                      | Auto-reconnect backoff state machine and startup session-restore decision logic                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Plugin**                  | `core/src/plugin/`                                                               | Plugin package format, manifest contract, plugin host and native-plugin OS sandbox                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Diagnostics**             | `core/src/diagnostics/`                                                          | Local-only crash diagnostics and the shared rotating file-log writer (OBS-010)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Agent release / signing** | `core/src/agent_release_asset.rs`, `agent_update_signature.rs`, `ed25519_pem.rs` | Agent release-asset naming and Ed25519 verification of agent update binaries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Util**                    | `core/src/util/`                                                                 | Shared helpers: the persistence-safety layer for every JSON store (`persist.rs`, #4334), semantic-version parsing and agent compatibility (`version.rs`), RFC 3339 timestamps (`time.rs`), backoff math, Windows no-console spawning                                                                                                                                                                                                                                                                                                                                                                                                 |

### Level 2: Agent Modules

The remote agent (`termihub-agent`) is a thin transport adapter over the core `ConnectionType` registry: the backends live in `core/src/backends/` and the ring buffer in `core/src/buffer/`, not in the agent. It uses a **session daemon architecture** for shell persistence. Each shell session runs as an independent daemon process (`termihub-agent --daemon <session-id>`) that manages a PTY, a 1 MiB ring buffer for output replay, and a local IPC channel. The IPC transport is abstracted (`agent/src/daemon/transport.rs`): a **Unix domain socket** (`0o700`) on unix and a **Windows named pipe** (per-user DACL) on windows, both restricted to the current user. The agent connects to daemons as a client, forwarding I/O between the desktop (JSON-RPC) and the daemon (binary frame protocol).

```mermaid
graph LR
    subgraph "Agent Process"
        JSONRPC[JSON-RPC Transport<br/>stdio or TCP]
        DISPATCH[Handler / Dispatch]
        SESSIONS[Session Manager]
        STATE[State Persistence<br/>state.json]
    end

    subgraph "Session Daemon (per session)"
        SOCKET[Unix Domain Socket]
        PTY_MASTER[PTY Master]
        RING[Ring Buffer · 1 MiB]
        CHILD["Child Process<br/>(shell / docker exec / ssh)"]
    end

    JSONRPC <--> DISPATCH
    DISPATCH <--> SESSIONS
    SESSIONS <--> STATE
    SESSIONS <-->|Binary Frame Protocol| SOCKET
    SOCKET <--> PTY_MASTER
    PTY_MASTER <--> RING
    PTY_MASTER <--> CHILD
```

| Module              | Location                       | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Daemon**          | `agent/src/daemon/`            | Binary frame protocol (`[type: 1B][length: 4B BE][payload]`), cross-platform IPC transport (`transport.rs`: Unix socket / Windows named pipe), and session daemon process (PTY allocation, poll-based event loop, transport listener)                                                                                                                                                                                                                                                                                                                                        |
| **Session**         | `agent/src/session/`           | SessionManager (create, attach, detach, close, recover), session types and snapshots, prepared connection definitions                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Files**           | `agent/src/files/`             | Connection-scoped file browsing (local filesystem, SFTP relay for SSH targets, Docker exec)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Monitoring**      | `agent/src/monitoring/`        | System stats collection and parsing — CPU, memory, disk, network for agent host and jump targets                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Handler**         | `agent/src/handler/`           | JSON-RPC method dispatcher — routes requests to session, files, monitoring, and agent lifecycle handlers                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Protocol**        | `agent/src/protocol/`          | Protocol types (configs, capabilities, results, error codes) for all JSON-RPC methods                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **State**           | `agent/src/state/`             | Session state persistence (`~/.config/termihub-agent/state.json`) for daemon recovery after agent restart                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **IO**              | `agent/src/io/`                | Transport layer — stdio (production SSH mode) and TCP (development/test mode)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Registry**        | `agent/src/registry.rs`        | Agent-side `ConnectionTypeRegistry` setup — registers the core backends (`core/src/backends/`: local shell, SSH, serial, Docker, …); the ring buffer is `core/src/buffer/`                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Transport**       | `agent/src/transport.rs`       | Adapters bridging core traits (`OutputSink`, `ProcessSpawner`, …) to the agent daemon infrastructure                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Registry daemon** | `agent/src/registry_daemon/`   | Host-wide registry daemon role — cross-worker "who's attached" visibility (ADR-11)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Client registry** | `agent/src/client_registry.rs` | Per-process registry of desktop clients connected to this agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Tunnel**          | `agent/src/tunnel/`            | Agent-hosted SSH tunnel forwarding (local/remote/dynamic) over the core tunnel substrate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Service**         | `agent/src/service/`           | Agent-hosted embedded HTTP/FTP/TFTP servers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Network**         | `agent/src/network/`           | Streaming network-tool runs (`tool.start`) over the core tool registry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **KI prompt**       | `agent/src/ki_prompt/`         | Agent → desktop relay for SSH keyboard-interactive (OTP / 2FA / PAM) prompts (#3375)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Update**          | `agent/src/update/`            | Optional agent-side GitHub self-update (off by default)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Store version**   | `agent/src/store_version.rs`   | Schema versioning and downgrade safety for the agent's JSON stores — re-exports the shared `core::util::persist` layer                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **File log**        | `agent/src/file_log.rs`        | Durable, size-bounded, rotating on-disk log written for **all** roles — one file per process (`<config-dir>/logs/termihub-agent-<role>-<pid>.log`, e.g. `~/.config/termihub-agent/logs/`), with the whole directory under one budget (#4319). The only retrievable trace for the `--daemon`/`--listen`/`--registry-daemon` roles, whose stderr goes to the remote host with no capture path (audit OBS-003). Detached daemons' stderr goes to a capped `termihub-agent-stderr-*.log` beside it. The writer itself is shared with the desktop (`core::diagnostics::file_log`) |
| **Log framing**     | `agent/src/log_frame.rs`       | Writes each `--stdio` log record to stderr as one framed JSON line (level, target, fields, correlation id); the desktop re-emits it at its real level. Wire format in `core/src/protocol/log_frame.rs` (#2854, see [Stderr Log Side-Band](remote-protocol.md#stderr-log-side-band))                                                                                                                                                                                                                                                                                          |
| **Panic hook**      | `agent/src/panic_hook.rs`      | Logs a panic and writes a redacted, bounded crash report to `<config-dir>/logs/crash-reports/` on the agent's host (OBS-010, see ADR-16). Never sent anywhere on its own; a connected desktop can pull them into its diagnostics export via `agent.crash_reports.*` (#3574)                                                                                                                                                                                                                                                                                                  |

The agent was recently refactored into a **thin proxy** over the core `ConnectionType` registry. All session lifecycle methods now use the `connection.*` JSON-RPC namespace (`connection.create`, `connection.attach`, `connection.detach`, `connection.input`, `connection.resize`, `connection.close`, `connection.list`). The agent's dispatcher routes these generically through the registry — no connection-type-specific dispatch code. See [Remote Protocol](remote-protocol.md) for the full specification and [Agent Concept](concepts/implemented/agent.html) for the design vision.

#### Serial first-bytes trace

To find where the first bytes of an agent-hosted serial session get lost (#7440), each hop can log
what it saw at the start of the session: `core::session::serial_trace`. It is off unless asked for.

- **What is logged.** Per serial session and trace point: the first 128 bytes, in at most 16
  records, during the first 3 s after the hop opened the session. Each record is one `debug` event
  on the target `serial_trace` with `point`, `dir` (`in` towards the port, `out` from it),
  `session`, `t_ms` (since the hop opened the session), `offset`, `len`, `shown` and `bytes`.
  Printable ASCII is logged as is; everything else is escaped (`\r`, `\n`, `\xNN`).
- **Points.** `core.port_write` / `core.port_read` (the port's file descriptor; `session` is the
  port path). `daemon.input`, `daemon.output` (pushed to the ring buffer), `daemon.live`
  (forwarded to the attached worker), `daemon.replay`. `worker.input`, `worker.output`,
  `worker.replay`. `desktop.input`, `desktop.input_dropped` (the agent transport was
  reconnecting), `desktop.output`, `desktop.output_unrouted` (no route for the session yet),
  `desktop.pump`. Output in `daemon.output` but not in `daemon.live` came while no worker was
  attached. The agent and desktop records use the agent's session id.
- **Port steps (#7509).** The core backend also logs `serial port step` events on the same target:
  `core.port_open` (with the tty's queue depths right after the open), `core.reader_start` (the
  reader is up on the new descriptor) and, after each traced `core.port_write`,
  `core.queues_after_write` at 20 ms, 250 ms and 1 s with `unread` (`FIONREAD`: received, not read
  yet) and `unsent` (`TIOCOUTQ`: written, not sent yet), on Linux and macOS. For a lost echo with
  no `core.port_read`: `unsent` staying up means the bytes never left the host; `unread` staying
  up means they reached the tty and the reader did not read them; both at 0 mean they left the
  host and nothing came back to the tty, so the loss is below termiHub (adapter, USB).
- **Output flush after a reopen (#7509).** Linux's FTDI driver loses the first write after the
  adapter disconnected while the tty was held open: the bytes leave the host and no echo comes
  back. A plain open after a full close does not show it; closing and opening again, waiting,
  `tcdrain` or a zero-length write do not help, and one `tcflush(TCOFLUSH)` right after the reopen
  does (replay script and results on #7509). So the reconnect paths (the agent's in-place reopen
  and the desktop's direct-serial redrive) mark their connect with `reopenAfterDrop`, and the
  serial backend flushes the reopened port's output queue (Unix only) before its reader and writer
  start. The queue is empty then, so nothing typed is lost. A first open is unchanged.
- **In-place reopen (#7509).** A serial port reopened in place after a replug (#5396) starts its
  first bytes over at every hop: the core backend traces each open afresh, and the daemon, the
  worker and the desktop restart their trace on the `reconnected` step.
- **Passwords.** Serial input can carry passwords (a console login typed right after the port
  opens). So the trace runs only when a filter names the target at `debug` on top of a quieter
  default, e.g. `info,serial_trace=debug`. A blanket `debug` (the Settings log level,
  `TERMIHUB_FILE_LOG=debug`) does not turn it on. Turn it on only for a diagnostic run, and treat
  those logs as holding up to 128 bytes of what was typed per session.
- **Switching it on.** Desktop: start the app with `TERMIHUB_FILE_LOG=info,serial_trace=debug`;
  records land in `termihub.log` in the app's log dir (`$TERMIHUB_LOG_DIR` when set). Agent: the
  desktop starts it over SSH exec without an environment, so the agent's file sink also reads its
  filter from `<config-dir>/log-filter` (first line that is not blank or a `#` comment) when
  `TERMIHUB_AGENT_FILE_LOG` is unset. Write `info,serial_trace=debug` to
  `~/.config/termihub-agent/log-filter` before the agent connects; the worker and each session
  daemon started after that log to their own `~/.config/termihub-agent/logs/` files
  (`termihub-agent-stdio-<pid>.log`, `termihub-agent-daemon-<pid>.log`). Remove the file afterwards.
- **Cost when off.** No trace is allocated; the per-session registry the worker and the desktop
  use stays empty and answers from one atomic load.
- **Checking it is on.** Each process logs the filter its file keeps at startup: the desktop's
  `application log file filter filter=…` line, the agent's `agent log file at … filter=…` line.
  The desktop's global filter caps every sink, so a by-name request in `TERMIHUB_FILE_LOG` also
  lets `serial_trace` through it (and so into the in-app Log Viewer). The agent installs only the
  layers a role uses: an empty `Option` layer makes `tracing::enabled!` answer yes for every
  target, which reads as a blanket `debug` and keeps the trace off. Tests over the real init of
  each process guard both (`boot::logging` tests, `termihub-agent`'s `real_init_…` tests).

### Level 3: ConnectionType Architecture

The core abstraction is the `ConnectionType` trait in `termihub-core`. Every connection backend — local shell, SSH, serial, telnet, Docker, WSL — implements this trait. The desktop and agent both populate a `ConnectionTypeRegistry` at startup with factory functions for each available type. The frontend never hardcodes knowledge of specific backends; it discovers available types via the registry's schemas and renders forms dynamically.

```mermaid
classDiagram
    class ConnectionType {
        <<trait>>
        +type_id() str
        +display_name() str
        +settings_schema() SettingsSchema
        +capabilities() Capabilities
        +connect(settings: JSON) Result
        +disconnect() Result
        +is_connected() bool
        +write(data: Bytes) Result
        +resize(cols, rows) Result
        +subscribe_output() OutputReceiver
        +monitoring() Option~MonitoringProvider~
        +file_browser() Option~FileBrowser~
    }

    class Capabilities {
        +monitoring: bool
        +file_browser: bool
        +resize: bool
        +persistent: bool
    }

    class SettingsSchema {
        +groups: Vec~SettingsGroup~
    }

    class ConnectionTypeRegistry {
        +register(type_id, name, icon, factory)
        +available_types() Vec~ConnectionTypeInfo~
        +create(type_id) Box~dyn ConnectionType~
        +has_type(type_id) bool
    }

    class LocalShellConnection {
        portable-pty · shell detection
        +settings: shell, startingDir, env, initialCommand
    }

    class SshConnection {
        russh · auth · SFTP · monitoring · X11
        +settings: host, port, user, authMethod, keyPath
    }

    class SerialConnection {
        serialport · baud, parity, flow control
        +settings: port, baudRate, dataBits, stopBits
    }

    class TelnetConnection {
        raw TCP · IAC filtering
        +settings: host, port
    }

    class DockerConnection {
        bollard · container lifecycle · file browser
        +settings: image, shell, env, volumes, workDir
    }

    class WslConnection {
        wsl.exe · Windows only
        +settings: distribution, startingDir, user
    }

    class RemoteBackend {
        Agent proxy · JSON-RPC over SSH
        +settings: agentId, connectionType, remoteConfig
    }

    ConnectionType <|.. LocalShellConnection
    ConnectionType <|.. SshConnection
    ConnectionType <|.. SerialConnection
    ConnectionType <|.. TelnetConnection
    ConnectionType <|.. DockerConnection
    ConnectionType <|.. WslConnection
    ConnectionType <|.. RemoteBackend

    ConnectionType --> Capabilities
    ConnectionType --> SettingsSchema
    ConnectionTypeRegistry --> ConnectionType
```

The `ConnectionConfig` stored on disk is a generic `{type, config}` pair — `type` identifies the connection type (e.g., `"ssh"`, `"serial"`), and `config` holds the type-specific settings as a JSON object validated against the schema at connect time. This replaced an earlier enum-based `ConnectionConfig` that required adding a variant for each new type.

```mermaid
flowchart LR
    subgraph "Adding a New Connection Type"
        A["1. Implement ConnectionType<br/>trait in core/src/backends/"] --> B["2. Add cargo feature flag<br/>in core/Cargo.toml"]
        B --> C["3. Register factory in<br/>desktop + agent startup"]
        C --> D["4. Frontend auto-discovers<br/>via registry schemas"]
    end
    style D fill:#50c878,color:#fff
```

No frontend changes are needed to add a new connection type — the schema-driven form renderer and generic `ConnectionConfig` handle it automatically.

---

## 6. Runtime View

### Terminal Creation

```mermaid
sequenceDiagram
    participant UI as React UI
    participant Tauri as Tauri IPC
    participant SM as Session Manager
    participant REG as ConnectionType Registry
    participant CT as ConnectionType Instance
    participant IO as PTY/Serial/SSH/Docker

    UI->>Tauri: create_terminal({type: "ssh", config: {...}})
    Tauri->>SM: create_session(type, config)
    SM->>REG: create("ssh")
    REG-->>SM: Box dyn ConnectionType (unconnected)
    SM->>CT: connect(settings_json)
    CT->>IO: Open connection
    IO-->>CT: Success
    CT-->>SM: Ok
    SM-->>Tauri: SessionId
    Tauri-->>UI: SessionId
```

### Output Streaming

```mermaid
sequenceDiagram
    participant PTY as PTY/Serial/SSH
    participant Backend as Terminal Backend
    participant Tauri as Tauri IPC
    participant UI as React UI

    Note over Backend,PTY: Background async loop
    loop Output streaming
        PTY->>Backend: Data available
        Backend->>Backend: Coalesce chunks (up to 32 KB)
        Backend->>Tauri: emit("terminal-output", data)
        Tauri->>UI: Event received
        UI->>UI: Singleton dispatcher routes to terminal
        UI->>UI: Batch write via requestAnimationFrame
    end
```

### Input Handling

```mermaid
sequenceDiagram
    participant UI as React UI
    participant Tauri as Tauri IPC
    participant TM as Terminal Manager
    participant Backend as Terminal Backend
    participant PTY as PTY/Serial/SSH

    UI->>Tauri: send_input(sessionId, data)
    Tauri->>TM: send_input(sessionId, data)
    TM->>Backend: send_input(data)
    Backend->>PTY: Write data
```

### SSH File Transfer

```mermaid
sequenceDiagram
    participant UI as React UI
    participant Tauri as Tauri IPC
    participant FM as File Manager
    participant SFTP as SFTP Client
    participant Remote as SSH Server

    UI->>Tauri: sftp_download(session_id, remote_path)
    Tauri->>FM: download(session_id, remote_path)
    FM->>SFTP: open(remote_path)
    SFTP->>Remote: SSH_FXP_OPEN
    Remote-->>SFTP: File handle
    loop Read chunks
        SFTP->>Remote: SSH_FXP_READ
        Remote-->>SFTP: Data chunk
    end
    SFTP-->>FM: File contents
    FM-->>Tauri: Save to local path
    Tauri-->>UI: Download complete
```

### Tab Drag-and-Drop Between Panels

```mermaid
sequenceDiagram
    participant User
    participant DnD as DnD Kit
    participant Store as Zustand Store
    participant Tree as Panel Tree

    User->>DnD: Drag tab from Panel A
    DnD->>DnD: Show ghost overlay + drop zones
    User->>DnD: Drop on Panel B edge
    DnD->>Store: moveTabToPanel(tabId, targetPanelId, edge)
    Store->>Tree: Remove tab from source panel
    Store->>Tree: Split target panel at edge
    Store->>Tree: Insert tab in new panel
    Tree-->>Store: Updated panel tree
    Store-->>DnD: Re-render layout
```

### SSH Tunnel Lifecycle

termiHub supports three types of SSH tunnels: local forwarding (expose a remote service on a local port), remote forwarding (expose a local service on the remote host), and dynamic forwarding (SOCKS5/SOCKS4/SOCKS4a proxy through the remote host). Tunnels are managed independently from terminal sessions and can auto-start on application launch.

```mermaid
sequenceDiagram
    participant UI as Tunnel Editor
    participant Store as Zustand Store
    participant Disp as Projection dispatcher
    participant TM as Tunnel Manager
    participant Pool as SSH Session Pool
    participant SSH as SSH Connection

    UI->>Store: saveTunnel({type: "local", sshConnectionId, localPort, remoteHost, remotePort})
    Store->>Disp: tunnel.create { config }
    Disp->>TM: save_tunnel(config) → tunnels.json

    UI->>Store: startTunnel(tunnelId)
    Store->>Disp: tunnel.start { tunnelId }
    Disp->>TM: start_tunnel(tunnelId) (spawn_blocking)
    TM->>Pool: get_or_create_session(sshConnectionId)
    Pool-->>TM: SSH session (pooled)
    TM->>SSH: Open forwarding channel

    alt Local Forward
        TM->>TM: Bind local port, accept connections
        TM->>SSH: Forward each connection to remote:port
    else Remote Forward
        TM->>SSH: Request remote port forwarding
        SSH->>TM: Forward incoming connections to local:port
    else Dynamic (SOCKS5)
        TM->>TM: Bind local port as SOCKS5 proxy
        TM->>SSH: Forward each SOCKS request through SSH
    end

    TM-->>UI: status + stats diffs on the `tunnels` region

    Note over TM: On app close: graceful shutdown of all tunnels
```

The dynamic forwarder is a SOCKS5 server (RFC 1928, `CONNECT` with no authentication) that accepts IPv4, IPv6 and domain-name targets and opens one SSH `direct-tcpip` channel per request. When the SSH server refuses the channel, the client gets the matching SOCKS5 reply instead of a generic failure: "administratively prohibited" becomes "connection not allowed by ruleset" (0x02), "connect failed" becomes "host unreachable" (0x04), and an unknown channel type becomes "command not supported" (0x07). SSH only reports these coarse reasons, so a refused port and an unreachable host both read as 0x04. An address type other than 0x01/0x03/0x04 gets 0x08 ("address type not supported").

The same listener also serves SOCKS4 and SOCKS4a, as OpenSSH's `ssh -D` does: the first byte of each connection (0x04 or 0x05) picks the protocol. A SOCKS4 `CONNECT` names an IPv4 target; a SOCKS4a request (`DSTIP` = `0.0.0.x`, `x` non-zero) adds a hostname that is passed to the SSH server unresolved, so it is looked up from the server's network like a SOCKS5 domain target. The USERID field is read and ignored, since there is no authentication, and it is capped at 255 bytes. The 4a hostname has the same 255-byte cap. SOCKS4 has only one failure code, so BIND, unknown commands, malformed requests and refused channels all get 0x5B; success is 0x5A. Both protocols share the handshake timeout, the reject-and-drain close and the concurrent-connection cap. Any other first byte closes the connection without a reply.

Tunnels are persisted in `tunnels.json` alongside connections. The SSH Session Pool reuses SSH connections across multiple tunnels targeting the same host, avoiding redundant authentication.

#### Per-connection port forwards (PROD-023)

A tunnel can be bound to its SSH connection's sessions: the **Port Forwarding** section of the SSH connection editor lists the tunnels whose `sshConnectionId` is that connection (the same `tunnels` projection the Tunnels sidebar renders — there is no second store), with add / edit (both open the regular Tunnel editor, a new one pre-bound to the connection) and remove. Each tunnel carries a `startWithConnection` flag (serde-defaulted, so older `tunnels.json` files load unchanged), independent of `autoStart` (app launch).

```mermaid
sequenceDiagram
    participant Term as Terminal tab (connectionId)
    participant Store as Zustand Store
    participant Disp as Projection dispatcher
    participant TM as Tunnel Manager

    Term->>Store: setTabSessionId(tab, session) — session connected
    Store->>Store: any tunnel bound to connectionId with startWithConnection?
    Store->>Disp: tunnel.startForConnection { connectionId }
    Disp->>TM: start_connection_tunnels(connectionId) (spawn_blocking)
    loop each bound, flagged, non-companion tunnel
        TM->>TM: skip if active / connecting / reconnecting
        TM->>TM: start_tunnel(id)
    end
    TM-->>Store: status diffs on the `tunnels` region
```

The forwards do **not** share the terminal's SSH transport: the terminal session is owned by the session manager, while a tunnel runs on the Tunnel Manager's own pooled endpoint session (jump-host gateways are shared process-wide). Starting is idempotent — a second tab or a reconnect does not restart a running forward — and forwards keep running after the terminal closes until stopped, like any tunnel. Chained companions (#2597) are never started directly; they follow their parent. Deleting the SSH connection cascades to every tunnel that uses it, bound or not (#2850, `src-tauri/src/tunnel/connection_refs.rs`): a running tunnel is stopped, its config is kept, and it rests in the `missingConnection` status instead of `disconnected`. It cannot be started while unresolved, and resolves on its own once it points at an existing connection again — repointed in the tunnel editor, or the connection comes back. The status is derived server-side from the connection fold, never persisted, so every client sees it through the shared `tunnels` projection.

### Remote Session Creation (via Agent)

```mermaid
sequenceDiagram
    participant UI as React UI
    participant Desktop as Desktop Backend
    participant SSH as SSH Channel
    participant Agent as termihub-agent
    participant SD as Session Daemon

    UI->>Desktop: create_terminal(RemoteConfig)
    Desktop->>SSH: Connect to host
    Desktop->>SSH: Start termihub-agent --stdio

    Desktop->>Agent: initialize {version, capabilities}
    Agent-->>Desktop: {agentVersion, session_types, shells}

    Desktop->>Agent: session.create {type: shell, config}
    Agent->>SD: Spawn daemon process (termihub-agent --daemon)
    SD->>SD: Allocate PTY, start shell
    SD-->>Agent: Socket ready
    Agent-->>Desktop: {session_id}

    Desktop->>Agent: session.attach {session_id}
    Agent->>SD: Connect to Unix socket
    SD-->>Agent: BufferReplay + Ready
    Agent-->>Desktop: session.output (buffered data)

    loop Output streaming
        SD->>Agent: Output frame (binary)
        Agent-->>Desktop: session.output (base64 JSON-RPC)
        Desktop-->>UI: Terminal data
    end
```

### Session Reconnection

When the desktop reconnects after a disconnect, sessions are recovered from living daemon processes:

```mermaid
sequenceDiagram
    participant Desktop as Desktop Backend
    participant Agent as termihub-agent (new)
    participant State as state.json
    participant SD as Session Daemons

    Desktop->>Agent: SSH connect + start agent
    Agent->>State: Load persisted sessions
    Agent->>SD: Scan for living daemon sockets
    SD-->>Agent: 3 daemons alive, 1 dead
    Agent->>Agent: Reconnect to living daemons, mark dead sessions

    Desktop->>Agent: initialize
    Agent-->>Desktop: {capabilities}

    Desktop->>Agent: session.list
    Agent-->>Desktop: [{session1}, {session2}, {session3}]

    loop For each session
        Desktop->>Agent: session.attach {session_id}
        Agent->>SD: Connect to daemon socket
        SD-->>Agent: Ring buffer replay
        Agent-->>Desktop: session.output (history)
    end

    Note over Desktop: Tabs restored with buffered output
```

### Auto-Reconnect Setting (PARITY-008)

Every connection type that supports automatically recovering a dropped connection
exposes it under **one** settings key, `autoReconnect` (label "Auto-Reconnect"). An
absent key means the **per-type default** (`auto_reconnect_default_for`, #5390): on for
SSH, serial and the graphical backends (VNC/RDP), off for telnet. An explicit value always
wins. SSH, serial and telnet terminal tabs use the backend-driven backoff redrive into the
same tab; the graphical backends run their own loop. The key, defaults and legacy handling
live in `core/src/connection/auto_reconnect.rs` (mirrored for the frontend in
`src/utils/autoReconnect.ts`).

SSH previously used `resilientReconnect` (default off). The legacy key is migrated and
still accepted on read so mixed versions interoperate:

```mermaid
flowchart LR
    V3["connections.json v3<br/>resilientReconnect: false"] -->|v3 → v4 migrate| V4["v4<br/>autoReconnect: false"]
    OLD["older agent / external file / import<br/>resilientReconnect"] -->|"serde with = settings_bag"| NEW["autoReconnect"]
    V4 -.->|older build| REFUSE["refuses to overwrite<br/>(guard_not_newer)"]
```

- The v3 → v4 step of `connections.json` renames the key in every saved connection,
  preserving the user's explicit value. An older build refuses to overwrite a v4 file.
- The desktop `ConnectionConfig`, the agent's persisted connection definitions and the
  agent wire DTOs (`ConnectionDefinition`, `connections.create`/`update` params) rewrite
  the legacy key on read and write only `autoReconnect`.
- Agent-hosted terminal tabs are always reconnect-eligible (agent-level session
  re-attach), independent of this setting.

### Unified Connect Timeout (PARITY-006)

Every connection type with a configurable connect timeout stores it under **one** settings
key, `connectTimeoutSecs` (SSH, telnet, FTP). FTP used `timeoutSecs` until #2901. Because a
plugin type may use `timeoutSecs` for its own setting, this rename applies **only to the
`ftp` type**. The helper `normalize_connection_settings(type_id, settings)` in
`core/src/connection/connect_timeout.rs` does the rename, so every read path calls it with
the connection's type id:

- `connections.json` was at schema **v5** for this. (v6, #5009, then switched the old
  `shellIntegration: true` default off once for local and SSH connections, and v7, #5013,
  for WSL connections; the agent's definitions store did the same as its v2 and v3.) The v4 → v5 step renames the key in every saved
  FTP connection and keeps the user's value; if both keys are present, `connectTimeoutSecs`
  wins. A v4 build refuses to overwrite a v5 file (`guard_not_newer`). Without that, its
  `timeoutSecs`-keyed FTP form would re-save the timeout at the default of 30.
- The desktop `ConnectionConfig` renames the key when it reads external files, imports,
  backups and inline tab configs.
- The agent's persisted definitions, external definition files, and `create`/`update`
  requests are renamed on the agent, which knows `session_type`. The desktop does **not**
  rename `ConnectionDefinition`s reported by an agent. An agent's definitions are edited
  with that agent's own schema, so an older agent's `timeoutSecs` still matches the
  `timeoutSecs` field of its own form.
- `FtpConfig` writes `connectTimeoutSecs` and still accepts `timeoutSecs` as a serde alias.
  The FTP backend renames the key before parsing, so a settings object that has both keys
  still parses. Otherwise serde would reject it as a duplicate field.

### Dead-Peer Detection (TCP keepalive, #7302)

A peer that vanishes without a FIN or RST (cable pull, NAT timeout, VPN drop, sleep/wake)
leaves a socket that never reads an error. One shared policy, `TcpKeepalivePolicy` in
`core/src/net.rs`, decides when the OS gives up on such a peer: **15 s idle, then a probe
every 5 s, dead after 6 unanswered probes**. An idle connection to a silent peer therefore
fails within **45 s** (`dead_peer_bound`).

- **Why these values.** The policy used to be 2 s / 2 s / 1 probe, so one lost probe about
  4 s into a quiet period reset an idle SSH or telnet session (a Wi-Fi roam or a VPN rekey
  was enough), and the job running in the shell was gone. Now up to 30 s of consecutive
  probe loss is tolerated, and a truly dead peer is still detected in a bounded time.
- **Who uses it.** Telnet, SSH, the direct (or proxied) VNC socket and the RDP sidecar's
  dial. VNC and RDP have no heartbeat of their own, so before #7302 a dropped network left a
  frozen desktop that stayed "Active". Now the failed socket ends the session as an ordinary
  transport drop, which the graphical supervisor turns into `Reconnecting` (see
  [Reconnect Policy](#reconnect-policy-sm-020)). A VNC session through an SSH tunnel relies
  on the tunnel's SSH keepalive instead.
- **SSH.** The per-connection SSH keepalive (`keepaliveIntervalSecs`, default 30 s, and
  `keepaliveMaxCount`, default 3) stays the user's setting and the authority. TCP probes run
  only while nothing is unacknowledged. Once an SSH keepalive goes unanswered the kernel is
  retransmitting, and the SSH count decides (about 90–120 s with the defaults). The TCP
  layer only gives an earlier verdict when the SSH interval is longer than 45 s.
- **Platforms.** Linux and macOS set idle time, interval and probe count through `socket2`
  (`TCP_KEEPIDLE` / `TCP_KEEPALIVE`, `TCP_KEEPINTVL`, `TCP_KEEPCNT`). Windows sets idle time
  and interval with `SIO_KEEPALIVE_VALS` and the probe count with an explicit `TCP_KEEPCNT`
  (Windows 10 1703 and later). On an older Windows the OS default of 10 probes applies, so
  the bound becomes 65 s.

### Reconnect Policy (SM-020)

Every automatic reconnect loop follows **one** retry policy, `RECONNECT_POLICY` in
`core/src/reconnect_backoff.rs` (mirrored for the frontend in
`src/utils/reconnectBackoff.ts`, #3730). All loops drive the same pure engine
(`reconnect_reducer`), and each one reads its policy from `policy_for(ReconnectKind)`,
so a loop cannot quietly carry its own numbers.

| Setting        | Value                    | Meaning                                                        |
| -------------- | ------------------------ | -------------------------------------------------------------- |
| First delay    | 1 s                      | A brief blip recovers almost at once.                          |
| Growth         | ×2 per attempt           | 1, 2, 4, 8, 16 s …                                             |
| Delay cap      | 30 s                     | No single wait is longer than 30 s.                            |
| Attempt budget | 10                       | Then the loop gives up and shows the manual reconnect state.   |
| Jitter         | up to 50 % shorter       | Each wait is drawn from `[d/2, d]` of its nominal delay `d`.   |
| Give-up window | 181 s of waiting at most | `1+2+4+8+16+30+30+30+30+30 s`, the nominal (worst-case) total. |

**Jitter** is bounded "equal jitter": it only ever _shortens_ a wait, never below half of
it. So a nominal delay is always the worst case (the give-up window is exact), a wait
never exceeds the 30 s cap, and a wait never collapses to zero — no reconnect storm.
Clients dropped by the same outage (many tabs, tunnels or monitors to one host) spread
over half of every window instead of re-dialling in lockstep. The ratio is clamped to
`0.5`, and a broken random source (NaN, out of range) cannot push a wait out of those
bounds.

**Determinism under test.** The random source is injectable everywhere (`FnMut() -> f64`
in Rust, `() => number` in TypeScript). Production draws from the thread RNG
(`system_jitter`); tests pass a constant (`0` gives the nominal schedule) or a seeded,
portable `SeededJitter` (SplitMix64), and a seeded schedule is pinned as a golden. The
golden vectors under `core/tests/fixtures/golden/reconnect_backoff/` are replayed by
both the Rust and the TypeScript engine, which also pins the policy constants on both
sides. Property tests cover the bounds, the monotone cap and the absence of zero-length
windows.

| Loop (`ReconnectKind`)     | Where                                                 | Policy                                  |
| -------------------------- | ----------------------------------------------------- | --------------------------------------- |
| Terminal tabs              | `src-tauri/src/session_projection/` (store + redrive) | shared                                  |
| Agent transport            | `src-tauri/src/terminal/agent_manager.rs` (in-task)   | shared                                  |
| SSH tunnels                | `src-tauri/src/tunnel/tunnel_manager.rs`              | shared                                  |
| Graphical (VNC/RDP)        | `src-tauri/src/session/graphical_supervisor.rs`       | shared                                  |
| Monitoring (desktop/agent) | `core/src/monitoring/status.rs` (`BackoffSchedule`)   | shared                                  |
| Agent tab first connect    | `src/components/Terminal/Terminal.tsx` (create loop)  | shared                                  |
| FTP file operation         | `core/src/backends/ftp/reconnect.rs`                  | **override**: 3 retries, 100 ms → 1.6 s |

**The one override.** The FTP file browser does not run a session reconnect loop; it
retries the single file operation the user is waiting on (a listing, a download) after
re-opening the control connection. That must resolve in about a second, not minutes, so
it keeps 3 retries doubling from 100 ms to a 1.6 s cap (700 ms of worst-case backoff) —
on the same engine and jitter. A test pins that every policy is bounded, jittered and
inside the give-up window.

**Graphical sessions: one budget, and server ends are not drops (#4321).** The
graphical supervisor's engine is the only reconnect authority: the core
`SessionStateMachine` has no attempt cap of its own and only records the attempt the
engine entered (`enter_reconnecting`), so the emitted "Attempt n of 10" cannot drift
from the budget actually enforced. A session the server ended on purpose — an RDP
`ERRINFO` remote logoff, administrator disconnect, session time limit or takeover by
another client — reaches the backend's `fatal_error` as `SessionError::ServerClosed`
and rests in `ServerClosed` ("Session ended" over the server's reason, manual Reconnect) without a
single re-dial, because a re-dial would log the user straight back in. A bare RDP
disconnect (a restarting server sends one) and any VNC close stay ordinary drops: VNC has
no protocol-level "session ended" signal. A user's Stop moves the machine to `Closed`,
which is sticky, so no later backend or reconnect event can reopen the tab.

**Serial and telnet** (#5390) reconnect through the same backend redrive as direct SSH:
the frontend marks the tab resilient when its Auto-Reconnect is on (serial by default,
telnet opt-in), the backend retains the request and re-creates the session on each timer
attempt. Living in the backend redrive, this survived the client reconnect engine's
removal (#2205). Before each **serial** attempt the redrive asks
`core::session::serial_reconnect::resolve_reconnect_port` whether the configured device
is back: it matches the configured port name and, where the platform reports one (Linux
sysfs, the macOS IOKit registry, the Windows device tree, #5394), the USB identity (VID/PID/serial) remembered from the first open. A missing port,
an unidentifiable device or a different device on the name is a failed attempt with a
reason, so the shared policy backs off and gives up; nothing is opened. A device with a
serial number is followed to a new name only when exactly one port carries its identity.

**Why the last attempt failed (#5395).** While the tab loop waits, the
`session-lifecycle` entry carries the last failed attempt's reason as
`lastAttemptError` (for example "A different device (USB 1a86:7523) is on
/dev/ttyUSB0. It was not opened."). The reconnect strip shows it under the countdown
and announces it only when it changes. On give-up it moves to `error`; success, Cancel
and every other resolution clear it.

```mermaid
flowchart TD
    D[serial port drops] --> W[Waiting: countdown strip]
    W -->|timer| R{resolve_reconnect_port}
    R -->|configured device back| O[reopen with saved line settings] --> C[Connected]
    R -->|absent / unverified / different device| F[failed attempt]
    F -->|attempts left| W
    F -->|limit reached| G[Connection failed]
    W -->|Cancel| X[Disconnected]
```

An **agent-hosted serial** tab (#5396) cannot use that redrive: the port is on the agent
host. The agent's session daemon wraps the serial backend in `SerialReopen`
(`agent/src/daemon/serial_reopen.rs`) when the connection's Auto-Reconnect is on. When
the port drops, the session stays the same session: the wrapper runs the shared policy
itself, asks the same resolver with the agent host's port probe before every attempt,
and reports each step (`waiting`, `connecting`, `reconnected`, `gaveUp`) to the worker
(`MSG_RECONNECT`) and on to the desktop as a `connection.reconnect` notification. The
desktop folds the steps onto the tab's region entry, so the reconnect strip shows them;
the timer arms no desktop redrive for such a tab, and Stop closes the agent session. A
give-up ends the session, as a drop did before. An older agent never sends the steps.

```mermaid
sequenceDiagram
    participant P as Serial port (agent host)
    participant D as Session daemon (SerialReopen)
    participant W as Agent worker
    participant T as Desktop store / strip
    P-->>D: output ends (adapter unplugged)
    D->>W: MSG_RECONNECT waiting(n, delay, reason)
    W->>T: connection.reconnect → Reconnecting, attempt n
    D->>D: resolve_reconnect_port (agent probe)
    alt original device back
        D->>P: reopen with saved settings
        D->>W: MSG_RECONNECT reconnected
        W->>T: Connected, output continues
    else limit reached
        D->>W: MSG_RECONNECT gaveUp(reason), then exit
        W->>T: Failed with reason
    end
    T->>D: Stop → connection.close (cancels the loop)
```

**Agent tabs: no compounding.** An agent-hosted tab has two loops that could look
nested. A transient break of the agent's SSH transport is owned by the agent's
**in-task** loop (10 attempts); while it runs, the hosted tabs show "reconnecting"
without arming the tab loop, and if it gives up the tabs fold straight to failed —
the tab loop is never armed on top of it. The **tab** loop (the backend redrive) only
runs for a tab whose session dropped while the transport was up or gone; each of its
attempts makes at most one cold transport connect, and is a no-op when the in-task loop
is already reconnecting. So no single drop runs more than one policy's worth of
network re-dials.

**Agent tabs: the first connect (#5397).** Before an agent tab has a session there
is nothing for the backend redrive to re-attach, so the tab's own create loop in
`Terminal.tsx` retries a failed session start while the agent is up. It follows the
shared policy (10 retries, the same jittered windows) and the connecting overlay shows
"Attempt n of 10 · next try in Ns" with the last failure. Before #5397 it made 5
retries after a fixed 5.5 s each. This loop is the client's create path, not the
reconnect engine that #2205 removed: a dropped agent tab is still re-established by the
backend.

The give-up window bounds the _waiting_. The attempts themselves are bounded by each
transport's own timeout (for example the agent's 45 s SSH connect timeout, or the
graphical 30 s re-dial timeout), so every loop resolves in bounded time.

**One wording for every surface.** Terminal and graphical tabs both show "Connection
lost — reconnecting…" with "Attempt n of 10" (`src/utils/reconnectStatus.ts`). A
terminal tab names what dropped (`src/components/Terminal/dropCopy.ts`, #5619): a serial
tab says "Device disconnected", a telnet tab "Connection closed", and the scrollback gets
a timed "— connection lost —" / "— device disconnected —" line and, after the reconnect,
"— reconnected hh:mm:ss —" instead of "[Process exited]". The
monitoring status bar shows exactly one badge, by precedence: **Offline** (with Retry)
over **Reconnecting…** over **Stale** over **Paused** — a link problem always outranks a
user pause. Reconnecting, Stale and Paused dim the frozen numbers.

### System-Monitor History Retention (#3204)

The shared `system-monitors` region retains a bounded ring of recent `SystemStats`
samples per live monitor (`history: { <key>: MonitorHistorySample[] }`, each sample
being `{ sampleCount, stats }`). A newly-opened window or a remounted status bar
therefore draws the existing metric history from its first snapshot instead of
starting an empty client-side window. The ring covers every sample the collector
folds — local, SSH, Docker-stats (`source` / `unavailableMetrics`, #3202) and
agent-hosted sessions (#3874) all reach `SystemMonitorStore::stats` through the same
collector task.

- **Lifecycle.** `monitor.open` (a connect or reconnect) starts an empty ring — the
  sample count restarts, so a reconnect is not graphed as continuous. `monitor.close`
  drops the ring (the last-known `statsCache` entry is kept, as before, for the 32 most recently closed monitors, #7329). A sample for
  a key with no live entry is not retained, so rings exist only for live monitors.
- **Append-only wire traffic.** A sample is published as one
  `add /history/<key>/<index>`, plus one `remove /history/<key>/0` per eviction once
  the ring is full. The ring is resent whole only on open/replace. The store drains
  an append as just the new tail (`HistoryDelta::Append`); drains still happen under
  the region lock (`publish_delta`, the #3788/#3792 pattern), so appends land in
  order. A debug cross-check keeps `monitors` / `statsCache` byte-identical to the
  whole-region diff and checks the `history` ops by replaying them onto the old view.
  An append that does not fit the held ring (a dirty-tracking bug) resyncs the whole
  region instead of tearing the ring.
- **Client.** `useMonitorHistory` derives the sparkline series from the region ring
  when present and falls back to its client-side rolling window otherwise.

**Bound and memory cost.** `MONITOR_HISTORY_CAPACITY = 90` samples per monitor. This
equals the client window it replaces (`MONITOR_HISTORY_CAP`): three minutes at the
default 2 s cadence, and exactly the points the sparklines draw. The cost is
`samples x bytes/sample x live monitors`. Per sample (JSON and struct sizes measured;
the `Value` size estimated from `serde_json`'s map layout, ~65 B per field):

| Held as                                   | 8 cores | 64 cores |
| ----------------------------------------- | ------- | -------- |
| Serialized JSON (wire, one append)        | ~0.6 KB | ~1.2 KB  |
| Typed `MonitorHistorySample` in the store | ~0.4 KB | ~0.9 KB  |
| `serde_json::Value` in the region view    | ~2.1 KB | ~3.9 KB  |
| Backend total                             | ~2.5 KB | ~4.8 KB  |
| **Backend per monitor (x 90)**            | ~225 KB | ~430 KB  |
| **Backend, 20 live monitors**             | ~4.5 MB | ~8.6 MB  |

Each subscribed window also holds a JS copy of the ring, roughly 1–2 KB per sample,
or ~0.1–0.2 MB per monitor. The bound is fixed rather than a user setting: the cost is
small and scales only with live monitors, and the UI draws exactly this many points.
Steady-state wire cost per sample is one sample (~0.6 KB) plus a ~20-byte eviction
op. Resending the ring would cost ~54 KB.

### HTTP Monitor Background Polling (#2811)

An HTTP monitor's poll loop (`core/src/monitoring/http_monitor.rs`) has an
**observer gate** (PERF-008): each tick it checks only when it is not paused and at
least one subscriber holds its event channel. With no subscriber it does no HTTP work,
keeps its cached `last_result` (so `list_http_monitors` still shows the last status),
and re-evaluates every base interval, so checks resume within one interval of an
observer returning.

"Observed" means _something consumes the results_, not _the Network Tools UI is open_.
Two consumers work with the UI closed:

- the app-wide up/down toasts (`useHttpMonitorNotifications`, mounted at the app root);
- the backend check history (#3462), recorded by the desktop bridge.

So the desktop bridge (`spawn_event_bridge`) stays subscribed for a monitor's whole
lifetime, and a monitor the user **started keeps checking in the background** until it
is paused or stopped. That is deliberate — scoping the subscription to the open panel
would silently drop both down-alerts and history. There is no per-monitor
"run in background" flag: starting a monitor is the opt-in, and Pause / Stop are the
opt-out.

The resource saving PERF-008 targets comes from launch instead: saved monitors load
**stopped** (listed, no network work) and only poll once the user starts them.

Agent-hosted monitors behave the same way. The agent's drain task keeps a latest-result
slot for `service.status`, and the desktop's status poller records each fresh result
into history and re-emits it to the toasts, so they are observed while the agent is
connected.

Once the desktop disconnects, nothing reads those results, so the agent idles the monitor
(#3896). On `deregister_client`, `AgentServiceRegistry::detach_client` drops the drain
task of every service that idles when unobserved (only the HTTP monitor). With no
subscriber left, the observer gate stops the checks. The last drained result stays in
the latest-result slot, so `service.status` still reports it. On `initialize`,
`attach_client` subscribes again, and the monitor checks within one interval. Embedded
servers keep their drain, because they serve their own clients whether or not a desktop
is attached.

A `--listen` agent shares one `AgentServiceRegistry` across its connections, the way it
shares its `SessionManager` (#3910). A service one connection started is still hosted
when the next connects, which can query, stop or start it again. The registry counts
attached clients, so a monitor idles only when the last one leaves. A handler counts
itself once, in `initialize`, and uncounts itself once, on `deregister_client`. A
`service.start` for an instance that is already running with the same config returns its
status instead of failing, because a restarted desktop re-sends its starts. A `--stdio`
agent builds its own registry, which ends with the process.

### Graphical Backend Parity: VNC Has No Audio (PROD-020)

The two graphical backends share the framebuffer, input, clipboard and auto-reconnect
layers, but they are **not** at parity for audio:

| Capability          | RDP                                   | VNC                   |
| ------------------- | ------------------------------------- | --------------------- |
| Framebuffer + input | Yes                                   | Yes                   |
| Clipboard (text)    | Yes (CLIPRDR)                         | Yes (RFB cut-text)    |
| Audio output        | Yes (`rdpsnd`, played by the sidecar) | **No**                |
| Auto-reconnect      | Yes (`autoReconnect`)                 | Yes (`autoReconnect`) |

This is a protocol limitation, not a missing feature: RFB (RFC 6143) defines no
standard audio channel. The only audio extensions (e.g. QEMU's audio pseudo-encoding)
are server-specific and absent from common servers (TigerVNC, TightVNC, RealVNC,
macOS Screen Sharing), so termiHub does not implement them. Users who need remote
sound should use RDP, or run a separate audio transport (e.g. PulseAudio over SSH).

### Agent Update Flow

```mermaid
sequenceDiagram
    participant Desktop as termiHub Desktop
    participant Agent as Agent (old version)
    participant SD as Session Daemons
    participant NewAgent as Agent (new version)

    Desktop->>Agent: initialize
    Agent-->>Desktop: {version: "0.2.0"}
    Note over Desktop: Expected 0.3.0 — mismatch

    Desktop->>Agent: agent.shutdown {reason: "update"}
    Note over Agent: Detach from all daemons, save state
    Agent-->>Desktop: {detached_sessions: 3}
    Note over Agent: Process exits
    Note over SD: Daemons keep running (orphaned)

    Desktop->>Desktop: SFTP upload new binary + chmod +x

    Desktop->>NewAgent: Start termihub-agent --stdio
    Desktop->>NewAgent: initialize {version: "0.3.0"}
    NewAgent->>SD: Recover orphaned daemons from state.json
    NewAgent-->>Desktop: {version: "0.3.0"}

    Note over Desktop: Sessions survived the update seamlessly
```

---

## 7. Deployment View

### Desktop Application

```mermaid
graph TB
    subgraph "Developer Machine"
        subgraph "termiHub Application"
            WV[WebView / React UI]
            RS[Rust Backend]
        end

        OS[Operating System]
        WV --> RS
        RS --> OS
    end

    subgraph "Build Artifacts"
        WIN[Windows: .msi / .exe<br/>x64]
        LINUX[Linux x64: .AppImage / .deb / .rpm]
        LINUXARM[Linux ARM64: .deb / .rpm]
        MAC[macOS: .dmg<br/>x64, ARM64]
    end
```

| Platform | Architectures                      | Installer Formats           | Min OS Version            |
| -------- | ---------------------------------- | --------------------------- | ------------------------- |
| Windows  | x64                                | `.msi`, `.exe`              | Windows 10 1809+ (ConPTY) |
| Linux    | x64                                | `.AppImage`, `.deb`, `.rpm` | WebKitGTK 4.1+            |
| Linux    | ARM64                              | `.deb`, `.rpm`              | WebKitGTK 4.1+            |
| macOS    | x64 (Intel), ARM64 (Apple Silicon) | `.dmg`                      | macOS 10.15+              |

No AppImage is built for Linux ARM64: `linuxdeploy`, the AppImage tool, is
x86_64-only, so the native ARM64 release runner produces `.deb` and `.rpm` only.

**Package metadata (#7184).** The installers carry the project's metadata, not
Tauri's template values. `bundle` in `src-tauri/tauri.conf.json` sets the
publisher (`termiHub`: the MSI Manufacturer and the Apps & features Publisher),
copyright, homepage, license, category and the short and long descriptions (the
`.deb` Description, the rpm Summary and Description, the launcher Comment). The
`.deb` Maintainer comes from `authors` in `src-tauri/Cargo.toml`: the project
and its URL, never a person or an e-mail address. Tauri names the Linux package
after the kebab-cased productName, so `src-tauri/tauri.linux.conf.json` sets
productName to `termihub` on Linux only (`apt remove termihub`); the `.deb`
conflicts with and replaces, and the rpm obsoletes, the old `termi-hub`. The
launcher entry comes from `src-tauri/packaging/linux/termihub.desktop.hbs`,
which keeps the menu name `termiHub` and sets
`Categories=System;TerminalEmulator;Network;`. `dev-build.yml` and `release.yml`
run `scripts/internal/verify-package-metadata.sh` on every built `.deb`, `.rpm`
and AppImage, and `release-windows-smoke.yml` checks the installed MSI's
Publisher.

**Windows ConPTY host (#4121).** The Windows installers ship Microsoft's
`conpty.dll` + `OpenConsole.exe` (from the `Microsoft.Windows.Console.ConPTY`
NuGet package, MIT) next to `termihub.exe`. `portable-pty` loads a `conpty.dll`
from the executable's directory in preference to the inbox `kernel32` ConPTY,
and that DLL starts the `OpenConsole.exe` beside it as the console host. The
inbox host re-renders the child's output and drops DCS strings such as SIXEL;
the packaged host forwards the child's VT verbatim, so inline images work in
local terminals. The files are never committed: `scripts/internal/fetch-conpty.sh`
(`.cmd`/`.ps1` twin) downloads the version pinned in
`src-tauri/packaging/windows/conpty.env`, refuses it unless the package and both
files match their SHA-256 pins, and stages them for the bundle-only config
fragment `src-tauri/tauri.conpty.conf.json`, which maps them to the install root.
`release.yml` / `dev-build.yml` then fail unless the built MSI (and dev NSIS)
carries both files next to `termihub.exe`, pinned and Microsoft-signed
(`scripts/internal/verify-conpty-bundle.ps1`). Builds without the fragment — `cargo`
test binaries, `scripts/dev.cmd` before a fetch, a portable copy that leaves the
files behind — fall back to the inbox host, so the PTY code
(`core/src/backends/local_shell.rs`, `conpty_cursor.rs`) supports both.

**Windows Visual C++ runtime (#4172).** Release builds link the Visual C++ runtime
statically, so the installers need no VC++ Redistributable; only the Universal CRT
(`ucrtbase.dll`, part of Windows 10+) stays dynamic. `termihub.exe` gets it from
tauri-build's static mode, enabled in `src-tauri/build.rs` for the release profile
only: that mode writes a stub `msvcrt.lib` into the crate's `OUT_DIR` and adds it
to the link search path, which cargo also hands to rustdoc for the doc tests of the
other workspace crates, where the stub breaks linking (#4170). Debug and test builds
therefore keep the dynamic runtime. The RDP helper and the plugin runner build with
`-C target-feature=+crt-static` (`scripts/build-rdp-sidecar.*` /
`scripts/build-plugin-runner.*` with a `*-windows-msvc` `--target`). `release.yml` /
`dev-build.yml` fail when any `.exe`/`.dll` in the MSI (and dev NSIS) imports
`VCRUNTIME*.dll` or `MSVCP*.dll`, or when `termihub.exe` or
`termihub-plugin-runner.exe` is missing from it
(`scripts/internal/verify-no-vcruntime.ps1`).

**Plugin runner sidecar (#4202).** The out-of-process plugin host
`termihub-plugin-runner` (#4182) ships like the RDP helper: the second Tauri
`externalBin` in `tauri.sidecar.conf.json`, staged as
`src-tauri/binaries/termihub-plugin-runner-<triple>[.exe]` by
`scripts/build-plugin-runner.* --tauri-externalbin` and installed next to the app
binary. `core/build.rs` embeds the staged file's SHA-256 (release profile only) as
`TERMIHUB_PLUGIN_RUNNER_SHA256`; before spawning the **bundled** runner the host
hashes it through a retained handle, spawns through that handle and re-hashes it
after the spawn (`core/src/plugin/sandbox/locate.rs`, reusing the runner loader's
`PinnedLibrary`), and refuses a missing or tampered one with "Plugin runner is
missing — reinstall termiHub". A runner picked explicitly (the debug-build and test override
`TERMIHUB_PLUGIN_RUNNER`) and debug builds, which resolve the cargo-built
runner, skip the check. On macOS the build script ad-hoc signs the staged runner
under its installed name, so the release's inside-out re-sign of the `.app` is
byte-identical and the digest still matches. `scripts/internal/verify-plugin-runner-bundle.sh`
checks that a bundle's runner starts and matches the digest the app embeds:
`build.yml` (PR), `dev-build.yml` / `release.yml` (target dir, AppImage, `.deb`,
re-signed `.app`), the release install smokes and `release-check`. Every build runs
native plugins only through the runner (ADR-19, #4189); there is no in-process load
path left to fall back to, and since #4373 the desktop's build does not even contain one
(the loader's `dlopen` half is behind the runner-only `runner` feature).

The Windows **agent** binaries (#4175: `termihub-agent-windows-x64.exe` /
`-arm64.exe`) link it statically too, because the desktop deploys them to remote hosts
that may lack the redistributable (Windows Server Core, a fresh VM). Their release
builds add `-C target-feature=+crt-static` to `RUSTFLAGS` with an explicit
`--target` (`release.yml`'s `agent-binaries-windows` job, `scripts/build-agents.*`
for `*-pc-windows-msvc` targets), so the flag reaches only the agent's own crates,
never build scripts or proc macros; the agent's `cargo test` builds stay dynamic.
`release.yml` and `agent.yml`'s `build-windows` job check the built `.exe` with
`verify-no-vcruntime.ps1 -Exe`, and the Windows SSH-host lane
(`scripts/internal/run-windows-ssh-host-suite.sh`) deploys a static build as well.

### CI/CD Pipeline

About 28 GitHub Actions workflows live in `.github/workflows/`. They form three lanes; the
authoritative, per-job description is [Contributing → CI lanes](contributing.md#ci-lanes-what-a-green-pr-proves-and-what-it-does-not).

| Lane                    | Trigger                                                                 | Main workflows                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Per-PR (lean)**       | PR to `develop` or `main`                                               | `code-quality.yml` and `build.yml` (plus the small path-filtered `security-audit.yml`, plugin and vendored-fork checks) — jobs gated on the changed areas (#5461), Linux only: the Rust tests in 2 shards and vitest in 2 (#5465)                                                                                          |
| **Post-merge (full)**   | Push to `develop` or `main`                                             | `code-quality.yml` (incl. its Windows tests, clippy and serial live-agent jobs, #5465), `agent.yml`, `dev-build.yml` and the other push-triggered checks run the full matrix; path-filtered `develop` pushes also run `integration-fixtures.yml`, `wsl-live.yml` and `windows-ssh-host.yml`; `coverage.yml` runs on `main` |
| **Nightly / scheduled** | Schedule (crons in `scripts/internal/scheduled-lanes.mjs`) and dispatch | `scheduled-dispatch.yml` fans out `code-quality.yml` (the full Windows/macOS grade, #5469), `system-integration.yml`, `integration-fixtures.yml`, `windows-ssh-host.yml`, `wsl-live.yml`, `plugin-sandbox-nightly.yml` and more                                                                                            |
| **Release**             | Tag `v*.*.*` (`release.yml`) and manual RC dispatch                     | `release.yml`, `release-candidate.yml` and the per-platform `release-*-smoke.yml` workflows                                                                                                                                                                                                                                |

See [Releasing](contributing.md#release-process) for the full release process.

### Development Scripts

The `scripts/` directory provides cross-platform helper scripts (`.sh` + `.cmd` variants) for common tasks: setup, dev server, build, test, format, quality checks, and clean. These mirror the CI checks locally. See [scripts/README.md](../scripts/README.md) for the full list.

### Remote Agent

```mermaid
graph TB
    subgraph "Developer Machine"
        APP[termiHub Desktop]
    end

    subgraph "Remote Host (Linux / macOS / Windows)"
        AGENT["termihub-agent binary<br/>(auto-deployed via SSH)"]
        SD1[Session Daemon 1<br/>PTY + Ring Buffer]
        SD2[Session Daemon 2<br/>PTY + Ring Buffer]
        STATE["state.json<br/>(~/.config or %APPDATA%)"]
        IPC["Unix socket (unix)<br/>or named pipe (windows)"]
    end

    APP -->|SSH Tunnel + JSON-RPC| AGENT
    AGENT <-->|Binary Frame Protocol| SD1
    AGENT <-->|Binary Frame Protocol| SD2
    AGENT --> STATE
    SD1 --- IPC
    SD2 --- IPC
```

The remote agent is a standalone Rust binary (`termihub-agent`) that runs on remote hosts — build servers, NAS devices, ARM boards, or any Linux, macOS, or Windows machine. It maintains background terminal sessions that survive desktop disconnects and agent restarts. Communication uses JSON-RPC 2.0 over NDJSON through an SSH stdio channel.

**Auto-deployment:** When the desktop connects to a host via SSH, it checks for `termihub-agent --version`. If the agent is missing or version-incompatible, the desktop detects the remote OS and architecture (`uname -s`/`uname -m`, falling back to `%PROCESSOR_ARCHITECTURE%` on a cmd.exe/PowerShell-only Windows host), downloads the matching binary from GitHub Releases (or uses a bundled binary in development), uploads it via SFTP, and starts it. On Linux/macOS the binary is installed to `~/.local/bin/termihub-agent` (`mkdir`/`mv`/`chmod`), or — when the agent's saved agent path is a custom one — at that path, so the next connect runs the binary just installed and verified; a file there that is not a termiHub agent (its `--version` does not print `termihub-agent <version>`), or a path with spaces or shell characters, is refused with nothing changed on the host (#5532). A custom path chosen in the setup wizard is saved as the agent path; on Windows the desktop detects the default OpenSSH shell (cmd.exe vs PowerShell) and issues shell-appropriate commands to install to `%LOCALAPPDATA%\termiHub\agent\termihub-agent.exe` — no POSIX-only commands are sent to a Windows remote.

**Agent binary targets:**

| Detected host   | Target           | Use Case                          |
| --------------- | ---------------- | --------------------------------- |
| `x86_64` Linux  | `linux-x86_64`   | Linux build servers               |
| `aarch64` Linux | `linux-aarch64`  | ARM64 servers, Raspberry Pi 4/5   |
| `armv7l` Linux  | `linux-armv7`    | ARMv7 devices, older Raspberry Pi |
| `arm64` macOS   | `darwin-aarch64` | macOS ARM hosts                   |
| `x86_64` macOS  | `darwin-x86_64`  | Intel Mac hosts                   |
| `AMD64` Windows | `windows-x64`    | Windows x64 hosts                 |
| `ARM64` Windows | `windows-arm64`  | Windows ARM64 hosts (best effort) |

Linux targets are cross-compiled to static musl binaries via `cross-rs` from any host; macOS and Windows targets are built natively (`scripts/build-agents.sh --native`) because `cross-rs` cannot produce the MSVC ABI. See [`scripts/build-agents.sh`](../scripts/build-agents.sh) and [Testing → Windows Agent CI Coverage](testing.md#windows-agent-ci-coverage).

**Cross-platform daemon:** The session daemon is cross-platform end-to-end. Its frame protocol and IPC transport run over a Unix domain socket on unix and a Windows named pipe (per-user DACL) on windows (`agent/src/daemon/transport.rs`); shell spawning uses `portable-pty` (ConPTY on Windows); and the `SystemDaemonLauncher` spawns a detached daemon process on both platforms (orphaned child on unix, `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW` on windows). Persistent (reconnectable) agent sessions therefore work on Windows as well as unix; no `nix` fork/setsid/signal is used on the daemon path.

See [Remote Protocol](remote-protocol.md) for the full protocol specification and [Agent Concept](concepts/implemented/agent.html) for the complete design vision.

---

## 8. Cross-cutting Concepts

### Error Handling

**Rust backend:**

- `anyhow::Result<T>` for application code
- `thiserror` for custom error types in library-facing APIs
- Error propagation with `?` operator, context added with `.context("description")`
- No `.unwrap()` in production code — all mutex locks use proper error propagation

**TypeScript frontend:**

- Try-catch around all Tauri IPC calls
- Error display in terminal pane when connections fail (inline, not modal)
- Graceful degradation: a failed terminal doesn't crash the app

### Async Patterns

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

### IPC Communication

```text
Frontend → Backend:  Tauri Commands (request-response, JSON-serialized)
Backend → Frontend:  Tauri Events (push-based, JSON-serialized)
```

- **Commands** for actions: `create_terminal`, `send_input`, `resize_terminal`, `close_terminal`
- **Events** for streaming: `terminal-output` events routed by session ID
- **Singleton dispatcher**: frontend uses O(1) Map-based routing instead of per-terminal global listeners

### Spawn IPC & Shell-Integration Registration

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

### State Management

> **Authority note.** Frontend state authority has been **inverted onto backend projection regions**
> (see [ADR-14](#adr-14-backend-projection-regions-as-the-single-source-of-ui-state-strangler-migration)).
> The Zustand store below is now largely a **render cache** fed from server-authoritative projections
> with mutations routed back as intents; it is no longer the source of truth for the migrated domains.

The frontend uses a single **Zustand** store (`src/store/appStore.ts`) managing:

- **Panel layout** — Recursive tree of horizontal/vertical splits with customizable layout (activity bar position, sidebar position, visibility, status bar)
- **Tab state** — Active tab, dirty flags, per-tab colors, CWD tracking
- **Connection/folder persistence** — Saved connections, folder hierarchy, and external connection file references
- **Remote agents** — Agent definitions, connection state (disconnected/connecting/connected/reconnecting), capabilities
- **Sidebar** — Active view, collapsed state
- **SFTP sessions** — File browser state per SSH connection
- **SSH tunnels** — Tunnel definitions, status, and statistics
- **Connection types** — Registry of available `ConnectionTypeInfo` from the backend (schemas, capabilities)
- **Theme** — Active theme (dark/light/system), resolved theme for OS auto-detection
- **Credential store** — Storage mode (master password/none), lock state

`appStore.ts` is only the composition root (ARCH-001/FES-011, #2881). It spreads the domain slices
from `src/store/slices/` into one store, keeps `reclaimSession` inline (the takeover audit pins that
call site), and re-exports the shared helpers. The helpers live in their own modules:
`layoutHelpers.ts`, `tabQueries.ts`, `windowHelpers.ts`, `restoreHelpers.ts` and
`reconnectHelpers.ts`. The startup subscriptions live in `storeSubscriptions.ts`.

No slice imports `appStore.ts` at runtime, which `sliceImportCycle.test.ts` enforces. A helper
that needs the live store reads it through `appStoreHandle.ts`, which `appStore.ts` binds right
after `create`.

### Scrollback replay and live output

A tab that shows a session it did not create itself (a re-opened background session, a resumed
agent session, a tab moved to another window, a window that regains a session) repaints the
session's scrollback and then goes on with live output. The two are joined by **position**, never
by comparing text, because output may repeat (#5990):

```mermaid
sequenceDiagram
    participant A as Agent / backend
    participant C as OutputCapture (per session)
    participant D as terminalDispatcher
    participant T as Terminal tab
    T->>D: holdOutput (collect everything from here)
    A->>C: output
    C->>D: terminal-output {data, epoch, offset}
    T->>C: scrollback (after it caught up with the agent's buffer)
    C-->>T: {data, epoch, endOffset}
    T->>T: repaint
    T->>D: drain the hold, then subscribe
    D->>T: chunks, skipping what lies before endOffset
```

- `OutputCapture` (`src-tauri/src/session/output_capture.rs`) numbers every byte a session emits and
  keeps the last 1 MiB. A chunk's `offset` and a snapshot's `endOffset` are taken under its lock.
- `epoch` grows with every new stream, so positions of a session created again under the same id are
  never compared with those of the one before.
- `terminal-exit` names the stream that ended by its `epoch` too (#6032). An exit of an older
  stream that arrives after the tab attached to a newer one ends nothing, and the dispatcher drops a
  buffered one once a newer stream showed output.
- A background session is re-created once at a time (#6033): a second attach waits for the first,
  then finds the session alive, so its entry and its output route belong to the same stream.
- Every attach of a daemon-backed session makes the agent send the whole buffer again. Its first
  chunk names the replay (`replay_id`, see [`connection.output`](remote-protocol.md#connectionoutput));
  the I/O task records where it lands (`src-tauri/src/terminal/output_route.rs`) and the capture
  starts the session's history over there, whichever action attached the session.
- `session.getBuffer` says where the agent's buffer ends in what it sent since that replay. The
  repaint waits (at most 2 s) until the capture is that far, so it does not end in the middle of a
  buffer that is still arriving, and takes what came before the capture from a buffer configured
  larger than it. An agent that does not say (before 0.45.0) gets the capture alone.
- A resumed tab keeps its own scrollback until something replaces it, and sends what was typed while
  it read the buffer once it is wired to the session.

### Terminal Rendering

- **xterm.js** renders to `<canvas>`, not DOM elements
- **`@xterm/addon-fit`** handles terminal resize to fill container
- **`requestAnimationFrame` batching** reduces rendering overhead for high-throughput output
- Canvas rendering makes DOM-based testing impossible; see [Testing Strategy](testing.md)

### Theme System

termiHub supports three theme modes: **Dark** (VS Code Dark-inspired), **Light** (VS Code Light-inspired), and **System** (auto-detects OS `prefers-color-scheme`).

**Default theme (#7229).** A brand-new profile starts on **System**; an existing profile keeps its look. The rule lives in `SettingsStorage` (`src-tauri/src/connection/settings.rs`):

- A profile is **brand new** when its config dir has no `settings.json` and none of the files a used profile leaves behind (`connections.json`, `workspaces.json`, `last-session.json`, `session-history.json`, `tunnels.json`, `named_credentials.json`). It loads `AppSettings::first_run()` (`theme: "system"`), and the first boot saves it, so the explicit `"system"` is the first-run marker from then on.
- An existing profile whose `theme` is unset keeps resolving that to **Dark** (frontend `resolveTheme`, backend `startup_appearance`); nothing rewrites it. An explicit choice is always kept.

**No flash at startup (#7229).** A boot script (`boot_theme_script` in `src-tauri/src/window/chrome.rs`, injected into every webview before `index.html` renders) paints the page in the theme it last applied, kept in `localStorage` by `src/themes/bootTheme.ts`, or before that in the saved theme (System resolved through `prefers-color-scheme`). It sets `--boot-bg` (the `index.html` background) and `--bg-primary`; `main.tsx` then applies a System or built-in theme before React renders. On Windows and Linux the native window background and title bar follow the same saved theme (#7187).

```mermaid
flowchart LR
    A[User selects theme] --> B[ThemeEngine resolves theme]
    B --> C[Apply CSS variables to :root]
    B --> D[Update xterm.js theme on all terminals]
    C --> E[UI re-renders with new colors]
    D --> E
```

The theme engine writes CSS custom properties directly to `:root` via JavaScript — no separate CSS files per theme. When "System" is selected, a `matchMedia` listener auto-switches between Dark and Light when the OS preference changes. The activity bar stays dark in Dark, Light and Solarized Dark (VS Code convention); Solarized Light paints it base2 with dark icons so it matches the cream sidebar and editor (#5853). The High contrast dark and High contrast light themes (#6569) also set `data-contrast="high"` on `:root`, which turns on the stronger chrome in `src/styles/high-contrast.css` (thicker focus ring, outlined hovered rows, a border on every button). They also raise the terminal's per-cell `minimumContrastRatio` floor from 3:1 to 7:1, the same floor Settings ▸ Accessibility ▸ Stronger terminal contrast sets for other themes (`terminalMinContrastRatio` in `src/components/Terminal/terminalContrast.ts`, #6636).

### Settings navigation (#5561, #5860)

The Settings tab lists its categories in groups by the object a setting is about
(`CATEGORY_GROUPS` in `src/components/Settings/settingsRegistry.ts`):

| Group             | Categories                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------- |
| General           | General, Appearance, Accessibility, Keyboard, Open in termiHub, Plugins, Updates              |
| Terminal          | Terminal, Sessions, Editor                                                                    |
| Connections       | Connection defaults (SSH user and key, X11, file browser), Serial, Monitoring, External files |
| Automation        | Schedules (opens the one list, in the Automations sidebar)                                    |
| Security and data | Security, Safety prompts, Backup & restore, Import & migration                                |
| Advanced (folded) | X server, Portable mode                                                                       |

A category id never changes when it moves between groups, so a deep link
(`openSettingsTab({ category })`) keeps landing. Search reads `SETTINGS_REGISTRY` only; a setting
that moved keeps its old home's word as a keyword (`general`, `advanced`, its old name), so it is
found by its old and its new words. No setting key changed with the regrouping.

### Per-Workspace Settings (PROD-052)

A saved workspace may override a curated subset of the global settings while it is
active: the **theme**, the terminal **font family / size**, a **default working
directory** and extra **environment variables** for new local shells. Precedence is
`global < workspace < connection` — a connection's own starting directory, an env var of
the same name, or a per-connection terminal font always wins.

- **Storage.** The overrides live in the workspace record (`settings` on
  `WorkspaceDefinition`, `src-tauri/src/workspace/settings.rs`) inside `workspaces.json`,
  so export/import, duplicate and the unified backup carry them. The store moved to schema
  **v2**; the v1 → v2 step is additive, and the bump makes it downgrade-safe (an older
  build refuses to overwrite a v2 file instead of dropping the overrides, PER-004).
  Unknown override keys round-trip verbatim.
- **Active workspace.** Launching a workspace (or saving the current layout as one)
  marks it active on the backend (`set_active_workspace`). The backend broadcasts
  `active-workspace-changed` to every window, including when the active workspace is
  edited or deleted; a newly opened window reads `get_active_workspace`.
- **Active workspace across restarts (#3517).** The active workspace id is persisted in
  `last-session.json` (`activeWorkspaceId`, additive — schema version unchanged). The
  backend stamps it on every `save_last_session` and patches the stored session when the
  active workspace is set or deleted. With restore mode `always` the backend re-activates
  it at boot, before the first window reads it, and the frontend reads it before its
  first theme apply (no flash of the global theme); with `ask` the frontend re-activates
  it when the user accepts the restore. A recorded workspace that no longer exists is
  logged and cleared. The frontend's `activeWorkspaceName` follows the broadcast.
- **Session defaults.** `create_connection` merges the active workspace's directory and
  env vars into the settings of a **new direct `local`** session only
  (`apply_session_defaults`). Running sessions, agent sessions and other connection
  types are never changed.
- **Display settings.** The frontend never writes overrides into the global settings
  document. `src/services/workspaceSettings.ts` layers them over it
  (`useEffectiveSettings`), re-applies the theme live on a switch, and Settings shows an
  "Overridden in workspace X" notice with a per-key **Reset to global**.

```mermaid
sequenceDiagram
    participant UI as Window (frontend)
    participant WM as WorkspaceManager
    participant SM as create_connection
    UI->>WM: set_active_workspace(id)
    WM-->>UI: active-workspace-changed {id, name, settings} (all windows)
    UI->>UI: apply theme / font overrides live
    UI->>SM: create_connection("local", settings)
    SM->>WM: active_settings()
    SM->>SM: fill startingDirectory / prepend envVars (connection wins)
```

### Schema-Driven Connection Settings

Connection types declare their configuration fields as a `SettingsSchema` — groups of typed fields with labels, defaults, validation rules, and conditional visibility. The frontend renders these schemas generically using the `DynamicField` component, requiring zero knowledge of any specific connection type.

```mermaid
flowchart LR
    subgraph Backend
        CT["ConnectionType impl"] --> SCH["settings_schema()"]
        SCH --> REG["ConnectionTypeRegistry"]
    end
    subgraph Frontend
        REG -->|"Tauri command:<br/>list_connection_types"| STORE["Zustand Store"]
        STORE --> CSF["ConnectionSettingsForm"]
        CSF --> DF["DynamicField<br/>(renders per FieldType)"]
    end
```

Supported field types: `text`, `password`, `number`, `boolean`, `select` (dropdown), `port`, `filePath` (with file picker), `savedConnection` (a picker of saved connections of one type, storing the id; #4194), `keyValueList` (for env vars), `objectList` (for volume mounts). Fields can declare conditional visibility (`visibleWhen`) — for example, "show Key Path only when Auth Method is 'key'". A condition compares one field to a value (`field` + `equals`), can instead compare two fields as host names (`sameHostAs`, the same-host rule of `core::connection::graphical_files::is_same_host`; or `sameNameAs`, both hosts seen from this computer, `is_same_named_host`), can invert that primary test with `negate` (the SSH proxy rows show only when Proxy Type is not `none`, #4888), and can combine further conditions with `allOf` / `anyOf`. A display-only `notice` field may name live values as `{{fieldKey}}` placeholders. The VNC File Transfer warning ("Files would go to {{sshHost}}, not to the desktop host {{host}}") uses both (#4198). The form also derives `<key>.host` from a `savedConnection` field's picked connection, so the VNC linked-SSH warning compares `host` with `fileTransferVia.host` (#4194). Core (`schema_defaults::is_field_visible`) and the frontend (`isFieldVisible`) replay the same golden vectors (`core/tests/fixtures/golden/schema_defaults/`).

### Credential Storage

termiHub provides optional credential storage with three modes (`StorageMode` in
`src-tauri/src/credential/types.rs`):

- **Master password** — Encrypts all credentials into a single `credentials.enc` file using Argon2id key derivation and AES-256-GCM authenticated encryption. Supports auto-lock after a configurable inactivity timeout, and optional biometric unlock (see below).
- **OS keychain** — Stores each credential as an entry in the native OS credential store (macOS Keychain, Windows Credential Manager, Linux Secret Service) through the `keyring` crate (`src-tauri/src/credential/os_keychain.rs`). There is no in-app lock: the OS protects the entries with the login session. Because termiHub can read its own entries without an OS prompt, exporting them requires a fresh [OS user verification](#os-user-verification-and-biometric-unlock). See [ADR-6](#adr-6-credential-storage-evolved) for the trade-offs.
  - **Key index** (#3434, #3844). The native stores cannot be enumerated through `keyring`, so
    termiHub keeps `keychain-index.json` in the config directory: the **names** of the keys it has
    written (`<owner-id>:<type>`), never their values (`src-tauri/src/credential/keychain_index.rs`).
    A key is added once its keychain write succeeded and removed only once its keychain delete
    succeeded. Listing the store's keys reads only the index, never the keychain; an indexed key
    whose item has gone (deleted outside termiHub) is pruned by the read that finds it missing.
    Keys only an agent's listing reveals (`agent-graphical:*`) are recorded by name as
    _candidates_ when the definitions are listed, again without reading the keychain. **Seeding is
    lazy:** right before a vault export or a store switch, termiHub probes every derivable key —
    saved connections (file-scoped and legacy bare ids) and agents, embedded servers and shared
    named credentials, each with every credential type — plus the recorded candidates, and indexes
    the items it finds. Probing reads the keychain, and on a build with another code signature
    macOS may ask for access, so **keychain access prompts can appear only when the user exports credentials or
    switches the credential store**, never at startup. The export and the switch then carry, or
    (for a switch to `none`) remove, per-connection, graphical and host-label secrets alike.
    **Limitation:** a keychain item that was never indexed and whose key cannot be derived (e.g. a
    file-editor sudo password saved under a host label by a build that predates the index) cannot
    be discovered; re-saving it records it.
  - **Items another build wrote** (#5514, #5527). On macOS a keychain item trusts the app that
    wrote it by its designated requirement (DR). An ad-hoc signed build's DR is its build hash, so
    every ad-hoc build (each dev rebuild, and every release before #5545) is a stranger to the
    items of the one before. Once it is set up, release builds are signed with the project's self-signed identity
    (#5545; [Contributing → macOS Signing Identity](contributing.md#macos-signing-identity)),
    whose DR names the certificate and stays the same across updates, so an updated release reads
    its predecessor's items silently. A stranger's read is `errSecAuthFailed`, or an access
    prompt; "Always Allow" trusts only the build that asked. termiHub reads an unindexed one as absent and fails closed on an indexed one with
    a message that names the recovery (allow the prompt, or save the secret again). Saving
    replaces an item this build may not read: it is looked up by its attributes and deleted
    without reading its value (no prompt), then written again
    (`src-tauri/src/credential/keychain_unread.rs`). Dev and test-instance builds go further
    (`ItemPolicy::Isolated`): their namespace is shared by every build and profile of a
    checkout, so an item their index does not list is never read or deleted, and a write
    always replaces the item without reading it. A rebuilt dev build with a fresh profile
    therefore never prompts for an earlier build's item.
- **None** — Passwords are prompted at connection time and never persisted (the default for new installations).

Credential storage is managed through the Security section in Settings.

#### First-use storage chooser

A new installation starts in **None** mode without a storage choice. The first attempt to save
a secret — ticking "Save password" in the connect-time prompt or in credential re-entry, turning
on the editor's "Save credentials" toggle, or "Save password to credential store" when saving a
recent session as a connection — opens a one-time chooser, "Where should termiHub keep
passwords?", with the system store (named per platform, e.g. **macOS Keychain**) pre-selected,
**Master password** and **Don't save passwords**
(`src/components/CredentialStorage/CredentialStorageChooser.tsx`). In portable mode
**Master password** is pre-selected and badged instead, and the system store's card says its
passwords stay on this computer; Settings → Passwords warns while a portable copy uses the system
store and offers "Use Master password instead" (#7200).

- Choosing a store switches to it (`switch_credential_store`); Master password first asks for the
  new master password with the same setup fields as Settings → Passwords. Only then does the
  waiting save write the secret, through its normal path — nothing is written before the choice
  is confirmed.
- "Don't save passwords" keeps None mode and records the choice
  (`mark_credential_storage_chosen`).
- Cancel records nothing and saves nothing; the next save asks again.

The choice is persisted as the backend-owned `credentialStorageChosen` setting and reported as
`storageChosen` on the credential-store status. Any store switch records it, and an install with
a persisted storage mode or an active store counts as chosen (`storage_choice_made`), so existing
users are never asked. The frontend's whole-document settings save never changes the storage
mode or the choice. Both stay changeable under Settings → Passwords → Credential storage.

A later switch there that moves or deletes saved passwords asks first (#5837): the confirmation
names how many and from where, using `count_saved_credentials`, which lists the current store's
keys without reading a secret. A switch with nothing saved runs at once. An OS Keychain count
comes from termiHub's key index, which can miss items saved before the index existed, so an
empty keychain count still asks before a switch to Don't save passwords.
Settings → Backup & restore → Stored data deletes every saved password while the store is unlocked
with `delete_all_saved_credentials` (#6814), removing each key through the store, so the mode and any
master password stay. On the OS Keychain it first probes every key derivable from saved state and
adopts the items it finds into the key index, the same seed a store switch runs, so items saved
before the index existed are deleted too (#6820). The confirmation's count comes from
`count_all_saved_credentials`, which seeds the same way; both read the keychain, so they run only
after the user asks to delete, and the row itself shows no keychain count. Only termiHub's own
service and account names are looked up.

#### Credential vault export / import

Settings → Passwords → **Credential vault backup** exported every saved credential to an encrypted
file and imported such a file into the **current** store (PROD-063, `src-tauri/src/credential/vault/`).
Since #5860 there is one backup flow: passwords are backed up with everything else in Backup &
restore, Security ▸ **Back up saved passwords** points there, and the export action is gone from the
UI and the IPC surface (`export_credential_vault` is removed). A file an older termiHub
exported still restores: Backup & restore ▸ **Restore passwords from an older export…**
(`OlderPasswordImport.tsx`), whose dialog speaks of the chosen store, not of a vault.
`tests/fixtures/credentials/older-export.json` is such a file; the vault tests open it.

- **Export** requires re-authentication (in master-password mode the store must be unlocked and the
  master password re-entered) and an **export passphrase** entered twice (minimum 12 characters,
  different from the master password, with a strength hint). In **OS-keychain mode** termiHub can
  read its own keychain items without a prompt, so every export instead requires a fresh **OS user
  verification** (Touch ID / login password on macOS, Windows Hello on Windows, the account password
  through polkit on Linux — see
  [OS user verification and biometric unlock](#os-user-verification-and-biometric-unlock));
  where the OS cannot verify the user (e.g. a Linux AppImage without the polkit action) the export
  stays refused (backend and UI). Import into
  the keychain is allowed. The file is written only after encryption; plaintext never reaches the disk, the logs
  or the clipboard, and in-memory copies are zeroized.
- **File format** — a versioned JSON header around the standard envelope:

  ```json
  {
    "format": "termihub-credential-vault",
    "formatVersion": 1,
    "createdAt": "2026-09-26T12:00:00+00:00",
    "envelope": {
      "version": 1,
      "kdf": {
        "algorithm": "argon2id",
        "memoryCost": 65536,
        "timeCost": 3,
        "parallelism": 1,
        "salt": "…"
      },
      "nonce": "…",
      "data": "…"
    }
  }
  ```

  The envelope is the same Argon2id + AES-256-GCM format as `credentials.enc`, sealed at the
  production KDF cost. The header is repeated inside the ciphertext and must match on import, so an
  edited header is detected; no connection ids or counts are stored in the clear. A file written
  by a newer format version is rejected with an "update termiHub" message.

- **Import** decrypts with the passphrase, shows a preview (new / unchanged / conflicting
  credentials, and credentials for connections not saved on this machine), lets the user keep or
  replace conflicting credentials, then writes everything as one all-or-nothing batch. A wrong
  passphrase or a tampered file fails before anything is written.

```mermaid
sequenceDiagram
    participant UI as Settings → Passwords
    participant BE as credential::vault
    participant Store as Current store
    UI->>BE: export(master password, passphrase)
    BE->>Store: verify master password, read all credentials
    BE-->>UI: sealed file text (ciphertext only)
    UI->>UI: save dialog → write file
    UI->>BE: preview(file, passphrase)
    BE-->>UI: counts + conflicts (no secrets)
    UI->>BE: import(file, passphrase, skip | overwrite)
    BE->>Store: set_many (atomic, rolled back on failure)
```

The exported file object is self-contained, and the unified backup below embeds it verbatim as its
credentials section.

#### Shared named credentials

A **shared (named) credential** is one password or SSH key passphrase that several saved
connections and remote agents use, so a shared bastion secret is stored and rotated in one place
([#3557](https://github.com/armaxri/termiHub/issues/3557), PROD-065,
`src-tauri/src/credential/named/`). Settings → Passwords → **Shared credentials** creates, renames,
rotates and deletes them; a connection picks one in its Authentication settings (the picker offers
only credentials of the kind its auth method needs and hides the connection's own password fields
while one is chosen).

**Data model.** A named credential is split in two, so no new place ever holds a secret:

- **Metadata** — `{ id: "nc-<uuid>", name, kind: password | key_passphrase, createdAt, rotatedAt? }`
  in `named_credentials.json` (a `VersionedStore`, schema **v1**, with the standard recovery rules:
  a newer file is left untouched and never overwritten, a corrupt entry is dropped, unknown
  top-level fields survive a save).
- **Secret** — in the active credential store under the owner id `named-credential:<id>` and the
  credential type of its kind. Because it is an ordinary `CredentialKey`, the master-password file,
  OS-keychain entries, vault export / import, the unified backup's credentials section and the
  OS re-authentication gate all carry it without a format change.
- **Reference** — `credentialRef: "<id>"` in a connection's settings, or `credentialRef` on a remote
  agent's `RemoteAgentConfig`. Ids never change, so renames and connection moves keep references.

**Resolution precedence.** A connection with a reference resolves **only** the named credential —
never its own per-connection secret, even if one is still stored — so a rotated shared secret can
never be shadowed by a stale per-connection copy. Without a reference, per-connection resolution is
unchanged (old configs load and connect exactly as before; there is no forced migration). A
reference to a missing credential, or to one of the other kind, resolves to nothing and the connect
flow prompts as for a missing per-connection secret (the editor warns about the dangling
reference). The same precedence applies in the backend jump-host resolver, so a referenced hop
connection uses its shared credential. On an authentication failure the shared credential is
**never deleted** (other connections use it) and a prompted secret is **never saved per-connection**
in its place (the prompt offers no Save box); the user rotates the shared credential instead.

**Secret exposure.** Secrets travel into the backend only on create / rotate and are zeroized once
stored; there is no "reveal" command. The single read path, `resolve_named_credential`, serves the
connect flow exactly like the existing per-connection `resolve_credential` — the secret reaches the
webview only where a per-connection secret already did.

**Storage modes.** With storage off (`none`) a named credential cannot be created or rotated —
there is nowhere to keep the secret. A master-password ↔ OS-keychain switch migrates named secrets
like any other; the keychain lists them from its key index and the switch also probes the keys
known from the metadata, so they migrate in both directions.

**Deleting an in-use credential is refused**, and the refusal lists every referencing connection
and agent (main and external connection files). Silently deleting it — or deleting it with a
warning — would turn every referencing connection into one that fails or prompts at connect time,
possibly on an unattended reconnect, far from the action that caused it; refusing keeps the failure
at the point of the decision. The user re-points or detaches those connections first. Deleting also
requires a writable store, so the secret is removed together with the metadata.

**Backup.** The unified backup carries the metadata as its **Shared credentials** section
(`namedCredentials`, no secrets, no encryption required) and the secrets in the sealed credentials
section, whose preview labels them "`<name>` (shared credential)". Restoring both brings every
reference back. Older builds skip the unknown section and ignore `credentialRef` (they prompt), so
a downgrade loses no secret.

**Connection export / import** (#3564). The "Export connections" file adds a `namedCredentials`
list (id, name, kind — no secret) of only the credentials the exported connections and agents
reference, and — with an export password — their secrets in a separate `$namedCredentialSecrets`
envelope sealed like the per-connection `$encrypted` one. Without a password only the references
travel. An export with credentials re-authenticates through the same
`credential::vault::authorize_export` rule as the vault export and the backup's credentials
section: the master password is re-entered (and verified server-side) in master-password mode
(#3598), and OS user verification is required in OS-keychain mode (fail closed, #3433). Before the connections are imported, each referenced
credential is mapped: the **same id** already present is kept untouched (only a missing local
secret is filled in); a local credential with the **same name, kind and identical secret** is
reused and the references re-pointed; otherwise it is **created** under its id with an
`(imported)` name suffix on a clash — an existing credential is never silently overwritten.
Without the secret it is created secret-less and connections prompt until it is rotated. With
storage off the references are dropped with a warning (connections prompt); a locked store refuses
the import. Older builds ignore both new fields.

```mermaid
flowchart LR
    C1[Connection A<br/>credentialRef: nc-1] --> R{resolve}
    C2[Remote agent B<br/>credentialRef: nc-1] --> R
    C3[Connection C<br/>no reference] --> P[own secret<br/>C:password]
    R --> M[named_credentials.json<br/>nc-1: Bastion, password]
    R --> S[credential store<br/>named-credential:nc-1:password]
```

#### Per-connection credential keys and connection files

A saved connection's secrets live under a credential **owner id** plus the credential type
(`src-tauri/src/connection/credential_scope.rs`, #3591). Connection ids are tree paths
(`Folder/Name`) and only unique within one connection file, so the owner id is scoped by file:

| Where the connection lives | Owner id                                    |
| -------------------------- | ------------------------------------------- |
| Main store (and agents)    | `<connection-id>` (unchanged)               |
| External connection file   | `connection-file:<file-id>:<connection-id>` |

The **file id** is a random UUID stored in the external file itself (`"fileId"`), so renaming or
moving the file — or adding it again from another path — keeps its secrets, and a vault export
carries them to the same file on another machine. Because a file's content is not trusted, the
machine also remembers which file (canonical path) it bound each id to
(`connection-file-scopes.json` in the config directory), and that local binding wins: a file
edited to claim another file's id keeps its own, a copy of a configured file gets a fresh id (and
starts without secrets), and a file that lost its id (rewritten by another tool) gets it back. A
read-only file keeps a locally remembered id.

Every place that reads, writes or deletes a per-connection secret uses the scoped owner id: the
`store_credential` / `resolve_credential` commands (which take the connection's `sourceFile`),
saving, renaming, moving (including between files, which changes the scope even when the id
stays) and deleting connections, the jump-host resolver, and the vault / backup owner list. There
is deliberately no command to delete a single connection secret: a secret the server rejects is
kept until the user replaces it with one that connects (#5156).

**Migration.** Secrets saved before #3591 sit under the bare connection id. The first time an
external file is seen with the store unlocked (at startup for the OS keychain, on unlock for the
master-password store, or lazily on the next credential access), its connections' secrets are
**copied** to the scoped keys in one batch; a scoped key that already holds a secret is kept. A bare
key is deleted only after every copy is written, and only when neither the main store (or an
agent) nor another not-yet-migrated file uses the id. Where a bare key was shared, every holder
keeps the value although it may belong to only one of them; a one-time notice (shown in the
recovery dialog) lists those connections so the user can re-enter any that fail. Migration is
recorded per file id, so it runs once, never re-copies a secret removed later, and works from the
known connection ids alone (the OS keychain cannot list its entries).

```mermaid
flowchart TD
    L[External file loaded / store unlocked] --> B{File bound on this machine?}
    B -- no --> R[Bind: id from the file, or a fresh id if it has none, is invalid or is taken]
    B -- yes --> M
    R --> M{Migrated?}
    M -- yes --> D[Use scoped keys]
    M -- no --> U{Store unlocked?}
    U -- no --> D
    U -- yes --> C[Copy bare-id secrets to scoped keys, one batch]
    C --> K{Bare id still used by main store, agent or unmigrated file?}
    K -- yes --> N[Keep bare key; notice if shared]
    K -- no --> X[Delete bare key]
    N --> F[Record file id as migrated]
    X --> F
    F --> D
```

#### OS user verification and biometric unlock

`src-tauri/src/credential/os_auth/` asks the operating system to confirm that the person at the
keyboard is the logged-in user ([#3433](https://github.com/armaxri/termiHub/issues/3433),
PROD-064). Every platform implements the `OsUserVerifier` trait; the contract is **fail closed** —
only an explicit OS confirmation is success, and cancel, failure, timeout and "not available" all
refuse the operation.

| Platform | Mechanism                                                                                                                                                                                                                                                                        | Enrollment binding                                                               |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| macOS    | LocalAuthentication `LAContext` (`objc2-local-authentication`): `deviceOwnerAuthentication` (Touch ID **or** login password) for export; `deviceOwnerAuthenticationWithBiometrics` (Touch ID only) for unlock                                                                    | SHA-256 of `evaluatedPolicyDomainState` (changes when a finger is added/removed) |
| Windows  | Windows Hello `UserConsentVerifier` (face / fingerprint / PIN) via `IUserConsentVerifierInterop`, parented to the termiHub window (`windows` crate)                                                                                                                              | None — Windows exposes no enrollment state                                       |
| Linux    | polkit ([#3535](https://github.com/armaxri/termiHub/issues/3535)): `CheckAuthorization` with `AllowUserInteraction` on the `com.termihub.app.reauthenticate` action (`zbus`); the session's polkit agent asks for the user's **own** password. Export only — no biometric unlock | None — password only                                                             |
| Other    | **Unavailable** — verification always fails closed                                                                                                                                                                                                                               | —                                                                                |

**Linux (polkit).** Linux has no per-user "confirm it is you" API, so termiHub ships a polkit
action, `src-tauri/packaging/linux/com.termihub.app.policy`, installed to
`/usr/share/polkit-1/actions/` by the `.deb` and `.rpm` packages (`bundle.linux.*.files` in
`tauri.conf.json`). Its only default is `allow_active = auth_self` — the user's own password, not an
administrator's, and **not** `auth_self_keep`, so polkit retains nothing and every export prompts
again; inactive and remote sessions get `no`. The subject is termiHub's own system-bus connection
(`system-bus-name`), which polkit resolves to this process, user and session without the PID-reuse
race of a `unix-process` subject. The mapping is fail closed:

| polkit outcome                                                           | Result                                                     |
| ------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `is_authorized = true`                                                   | success (the only one)                                     |
| `polkit.dismissed` detail (dialog closed)                                | cancelled                                                  |
| `is_challenge = true` despite `AllowUserInteraction` (no agent running)  | unavailable — "no polkit authentication agent"             |
| not authorized otherwise                                                 | failed                                                     |
| action not registered (AppImage / portable build, package not installed) | unavailable — install the .deb/.rpm or use Master password |
| polkit / system bus unreachable, D-Bus error                             | unavailable / error                                        |
| prompt open longer than 5 minutes                                        | `CancelCheckAuthorization`, failed                         |

Known limitations: the AppImage and portable builds cannot install a system polkit action, so
keychain export stays blocked there (switch to Master password storage to export); a headless or
SSH session without a polkit agent is likewise refused; and a local administrator can override the
action with a polkit rule (e.g. `return polkit.Result.YES`) — that is their machine's policy, the
same way an administrator can reconfigure PAM. The prompt text comes from the installed policy
file, not from termiHub at runtime.

It is used for two things:

- **OS-keychain export re-authentication** — `credential::vault::authorize_export` requires a
  successful verification **immediately before every** vault export and every backup that includes
  the credentials section. Nothing is cached: two exports prompt twice. The export passphrase is
  validated first so a weak passphrase never costs a prompt. Master-password mode is unchanged
  (the master password is re-entered; OS verification cannot stand in for it).
- **Biometric unlock of the master-password store** (opt-in, Settings → Passwords → Master password
  Options → _Unlock with Touch ID / Windows Hello_; the option is only shown where supported). The
  master password is **not** weakened or replaced — the vault stays sealed with its Argon2id key,
  and the master password remains required to set up, change, or opt in.

```mermaid
sequenceDiagram
    participant UI as Unlock dialog
    participant M as CredentialManager
    participant OS as OsUserVerifier
    participant KC as OS credential store
    participant F as biometric-unlock.json
    participant V as credentials.enc
    UI->>M: unlock_credential_store_biometric
    M->>F: read bindings + protection, compare salt fingerprint with V (no prompt yet)
    alt OS-enforced (#3534)
        M->>KC: release key (Secure Enclave Touch ID sheet / Hello sign)
        KC-->>M: wrapping key (only after the OS verified the user)
    else App-enforced (fallback / legacy)
        M->>OS: verify(BiometricUnlock)
        OS-->>M: ok + enrollment fingerprint
        M->>M: fingerprint == enrolled? (else delete enrollment)
        M->>KC: read wrapping key
    end
    M->>M: AES-GCM unwrap vault key (AAD = protection + salt fp + enrollment fp)
    M->>V: unlock_with_key (AEAD-authenticated)
    opt was app-enforced and OS-enforced is available
        M->>KC: create OS-enforced key, re-wrap, delete app-enforced key
    end
```

**Key protection.** On opt-in (master password re-verified **and** a successful OS verification)
termiHub seals a copy of the already-derived vault key with AES-256-GCM under a 256-bit _wrapping
key_ into `biometric-unlock.json` next to `credentials.enc`. The AEAD associated data binds the
ciphertext to the vault's salt fingerprint, the enrollment fingerprint and the protection kind, so
editing the file cannot re-bind it. Neither half alone reveals the key; the file never contains the
vault key or the wrapping key. The wrapping key is held in one of two ways
([#3534](https://github.com/armaxri/termiHub/issues/3534)), chosen at runtime by
`credential/hw_key/` (`HardwareKeyProtector::probe`, which never prompts):

| Protection                          | macOS                                                                                                                                                                                                                                                                                                                                      | Windows                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **OS-enforced** (preferred)         | Random key in the **data-protection keychain** with `SecAccessControl(.biometryCurrentSet)`, `WhenPasscodeSetThisDeviceOnly`. Reading it makes the Secure Enclave require Touch ID of a currently enrolled finger; an enrollment change makes the item unreadable. Needs a code-signed build with the `keychain-access-groups` entitlement | Windows Hello `KeyCredentialManager` key (`termiHub-biometric-unlock-v2`). Wrapping key = HKDF-SHA256 over the Hello signature of a fixed challenge, so it only exists after Hello verified the user. The key credential is created and signed **twice** on enable; differing signatures (a non-deterministic padding) fall back to app-enforced |
| **App-enforced** (fallback, legacy) | Random key in the login Keychain (`termiHub-biometric-unlock`), read after termiHub's `LAContext` verification                                                                                                                                                                                                                             | Random key in Credential Manager (DPAPI), read after termiHub's `UserConsentVerifier` verification                                                                                                                                                                                                                                               |

Runtime selection: on macOS the probe writes and removes a throwaway data-protection item without
access control; `errSecMissingEntitlement` (every build without a Developer ID provisioning
profile: ad hoc, and the self-signed releases of #5545, including the v0.1.0 beta) selects
app-enforced. The entitlement is deliberately **not** added to unsigned builds —
`keychain-access-groups` is restricted and needs a provisioning profile, without which macOS refuses
to launch the app. On Windows, `KeyCredentialManager::IsSupportedAsync` decides. While the unlock is
on, Settings shows a note under the toggle (`BiometricUnlockStatus.protection` /
`osEnforcedAvailable`, #5752): app-enforced reads "Less secure: other apps running as you could read
the unlock key." with a warning icon; OS-enforced reads a short "Protected by the operating system"
note. Nothing shows while the unlock is off.

Prompts: an OS-enforced unlock shows **only** the OS's own prompt (the keychain's Touch ID sheet /
the Hello dialog) — termiHub's separate verification is skipped. On enable, macOS verifies with
`LAContext` first (creating the item does not prompt); on Windows the Hello prompts of creating and
signing replace `UserConsentVerifier`. `KeyCredentialManager` has no HWND interop (unlike
`UserConsentVerifier`), so while a Hello request is pending a helper thread finds the system
`Credential Dialog Xaml Host` window and raises it with `SetForegroundWindow` (allowed because
termiHub is the foreground process when the user clicked).

**Migration.** Enrollments made before #3534 (metadata version 1, no `protection` field) and every
app-enforced enrollment keep working. After the next **successful** biometric unlock, if
OS-enforced protection is available, the vault key is transparently re-wrapped under a fresh
OS-enforced key (metadata version 2) and the app-enforced key is deleted. On Windows this shows the
Hello create/sign dialogs once. A cancelled or failed upgrade never fails the unlock: the old
enrollment stays, and the upgrade is retried at most once per app run.

**Invalidation.** Any mismatch **deletes both halves** and the user falls back to the master
password (`invalidated`): the vault salt changed (master password changed, even behind termiHub's
back), the biometric enrollment changed (macOS: fingerprint mismatch, or the OS-enforced item is
gone), the wrapping key is missing or wrong, the OS-enforced key can no longer be used by this
build / device, the file is unreadable, or the unwrapped key no longer opens the vault. The
enrollment is also deleted on a master-password change, a store reset, a switch away from
master-password mode, and on opt-out. A cancelled or failed prompt does **not** delete it.
Auto-lock applies unchanged — biometric unlock passes the same auto-lock fail-safe gate (WA-RS-004)
as a password unlock.

**Threat model.**

| Threat                                                                   | Mitigation                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone at an unattended, unlocked session exports every keychain secret | OS verification is required for each export; cancel/failure refuses it; no verification window is cached                                                                                                                                                                                                                                                              |
| Someone at an unattended session unlocks a locked master-password store  | Biometric unlock needs the enrolled finger/face (or Hello PIN on Windows); the master password still works                                                                                                                                                                                                                                                            |
| A finger is enrolled later by someone who knows the login password       | macOS OS-enforced: the Secure Enclave invalidates the `.biometryCurrentSet` item → enrollment deleted. macOS app-enforced: enrollment fingerprint changes → enrollment deleted. Windows: not detectable (any Hello credential of the user, including the PIN, is accepted) — documented limitation                                                                    |
| Master password changed or vault replaced                                | Salt fingerprint mismatch → enrollment deleted before any prompt                                                                                                                                                                                                                                                                                                      |
| Metadata file tampered to re-bind the enrollment or downgrade protection | Bindings and the protection kind are AEAD associated data, and version-1 files are only accepted as app-enforced; any edit fails authentication → enrollment deleted                                                                                                                                                                                                  |
| Offline theft of the config directory                                    | Without biometric unlock: Argon2id(master password) as before. With it, OS-enforced: the wrapping key never leaves the Secure Enclave-guarded keychain item / the Hello private key (TPM-backed where present). App-enforced: bounded by the user's login (Keychain / DPAPI), not by the master password — the accepted trade-off of opting in, stated in the setting |
| Malware running as the logged-in user                                    | **OS-enforced:** cannot obtain the wrapping key without the OS showing its own Touch ID / Hello prompt; it can still read termiHub's memory while the store is unlocked, or keylog the master password. **App-enforced (unsigned builds, fallback):** not in scope — it can read the keychain item without a prompt; Settings says "Less secure: …"                   |
| Unit tests popping real prompts or silently succeeding                   | Under `cfg(test)` the platform verifier and the OS-enforced protector are always the unavailable ones and the wrapping-key slot is in-memory; tests inject a scripted `MockVerifier` / `MockHwKey`                                                                                                                                                                    |

**Known limitations.** The v0.1.0 beta has **no Developer ID** (self-signed, #5545), so on macOS every build uses the
app-enforced path (Settings: "Less secure: …") until Developer ID signing with the `keychain-access-groups`
entitlement lands (pre-v1.0); signed builds then upgrade existing enrollments on their next unlock.
Windows uses the OS-enforced Hello key wherever Hello key credentials are set up. Windows cannot
detect a newly enrolled finger. Linux has no biometric unlock (polkit export only,
[#3535](https://github.com/armaxri/termiHub/issues/3535)).

#### Automation runs

Automations (#5818) run on the workflow engine, `src/services/workflowRunner.ts`; there is no
second scheduler. The runner executes the two automation-only step kinds next to every workflow
step:

- **`type-keys`** types its recorded chunks byte for byte through the `send` seam, which is the
  same `send_input` injector macro playback uses. It adds no newline and does no `${param}`
  substitution. The chunks are scheduled by `runMacroPlayback` with the step's saved timing
  (`recorded`, `fixed` or `instant`). Delays sleep through the runner's `wait` seam, so tests
  drive them with a fake clock. Agent-hosted and remote sessions need no protocol change.
- **`wait-for-user`** (#6025) stops the run until the user presses Continue. The seam is
  `AppState.waitForUser` (`store/slices/automationWaitSlice.ts`), which keeps the open waits of this
  window; `WaitingRunBar` shows them and ends those whose terminal is gone. A wait that nobody
  answers within `WAIT_FOR_USER_LIMIT_MS` (five minutes: longer than `sudo` asks, the next keys
  would land in the shell) is a **fatal** outcome: `executeStepWithPolicy` neither retries nor
  tolerates it, at any level. Runs nobody watches are refused before they type anything
  (`reachesWaitForUser`): scheduled ones as skipped, triggered ones as a failed run in the History.
  Whether it asks for a secret is `isSecretPrompt` (#6014): the prompt's words, or the session's
  own answer to `session_input_hidden`. A local shell on Unix reads its PTY master
  (`hidden_input_reading`, `core/src/backends/pty_unix_io.rs`): canonical mode without `ECHO` is a
  program reading a hidden line (`read -s`, `getpass`, `stty -echo`); a line editor at the prompt
  reads raw and never counts. It is asked only when the recorder or a Continue reads the prompt,
  never polled. Remote sessions (SSH, telnet, serial, agent) and Windows ConPTY answer `null`: the
  echo is decided on the far host, and ConPTY has no echo flag, so there the words are all there is.
  The close confirm's "Only when a program is running" choice (#6751) asks the same PTY master
  what runs in the foreground when a local shell sends no OSC 133 marks (#6804):
  `session_foreground_program` answers whether the foreground process group is the shell's own
  (idle) or another program's, by name (`classify_foreground`,
  `core/src/connection/foreground_program.rs`). The close flows decide synchronously, so
  `withProbedActivity` (`utils/foregroundProbe.ts`) runs the decision at once when no tab needs the
  probe, and otherwise after it answers (bounded by `FOREGROUND_PROBE_TIMEOUT_MS`); a probe that
  cannot tell, fails or times out leaves the tab `unknown`, which still asks. Windows ConPTY has no
  foreground process group and answers `null`.
  What the terminal asks is read through `promptOfTerminal` (`services/passwordPrompt.ts`, #6070):
  its `read` answers once all output that had arrived at the call is in xterm's buffer
  (`TerminalOutputFlow.whenShown`, behind a plugin's parser and a repaint in progress), and never when
  that cannot be told. Continue reads again while output arrives (`arrived`), so it decides on all that
  is in the app at that moment; when that does not settle within `PROMPT_CHECK_LIMIT_MS` of the press,
  as in a terminal that never stops printing, it asks instead of going on, and while another window or computer controls the terminal it does not go
  on at all. "Continue anyway" counts for the prompt it was said of. The recorder judges each key by
  the answer of its own moment and keeps apart only the keys it cannot tell. A prompt that reaches the
  app after the decision, the backend's included, cannot be seen; nor can the recorder tell a password
  typed ahead before its prompt reached the app (a slow link), as it judges by the screen at the key.
  A recording gets such a step wherever it leaves a password out (`recordingSteps`).
- **`run-automation`** runs another automation's steps inline on the same target. The chain of
  automation ids is passed down the call stack: a call back into the chain fails with the path
  (`"A" → "B" → "A"`), and nesting is capped at `MAX_AUTOMATION_DEPTH` (10).

What a run types is marked in the terminal (#6021, R-068). Both engines wrap the injector seam
with `markAutomationInput` (`services/automationTypingMarks.ts`), which tells the terminal of the
tab each time the run starts a line there: its first input, and the first after an Enter or a
newline. The terminal hangs a tint under that row (xterm's bottom decoration layer, below the text)
and a badge at its right end on one xterm marker (`automationMarkDecorations.ts`). The badge's title
names the automation, what started it and when, and a click opens its runs in History. Nothing is
written into the output, so copy, paste, search, the recorder and the session log see only what was
typed; the user's own typing never goes through the seam and is never marked. The marks move with
the line through scrolling and reflow, and go with it when the scrollback drops it; a terminal that
repaints its scrollback in a new xterm (moved to another window, re-attached) does not rebuild them.

`src/services/automationRunner.ts` adds two things. `runAutomation` checks for cycles before any
step runs, so a cyclic automation types nothing. `runAutomationOnTargets` runs one automation on
several terminals as independent runs, at most 8 at once or one after another. This replaces the
lock-step macro fan-out. Since slice 4 every run goes through them (see below).

#### Automation store

Since slice 4 of #5818 the frontend keeps one library and one run history
(`src/store/slices/automationsSlice.ts`), backed by the `*_automation*` commands
(`src/services/automationApi.ts`, `src-tauri/src/commands/automations.rs`). It is the only writer
of `automations.json` and `automation-runs.json`. Everything that shows, edits, imports or starts an
automation reads `automations` and starts it through the store's `runAutomation`. Behind it are two
run paths, which take the two views `src/store/slices/automationViews.ts` derives:

- An automation with only `type-keys` steps, no triggers and no parameters is typed by `playMacro`
  (`macrosSlice.ts`, `macroKeysPlayback.ts`), with each step's saved typing speed. Every other one is
  run by `runWorkflow` (`workflowsSlice.ts`, `workflowRunOnTarget.ts`). An empty automation follows
  its `legacy` provenance.
- Both execute the stored automation, never the view. The workflow view spells `run-automation` as
  `run-macro` and always carries the `manual` trigger; the same conversion reads the entries of old
  files. Both paths record `AutomationRun`s, one per terminal, and a called automation its own.
- Several terminals are independent runs, at most 8 at once, all through `runAutomationOnTargets`
  (#5984). A step-by-step run, alone or one of several, is split into `workflowTarget`'s start
  (show it running, make its seams, or say why it does not run), hooks and settle (record it, say
  it); a queued target can be stopped too. What is in flight is `workflowRunRegistry.ts`.

The **Automations sidebar** (`src/components/AutomationSidebar/`, slice 6) reads the store directly:
one list of every automation, run through `runAutomation`, which sends an automation that only
types keystrokes to `playMacro` and every other one to `runWorkflow`. Its running markers come from
the `workflow-run` region and `macroPlayback`, "Waiting for you" from `automationWaits`, its Failed
marker from the run history (`automationRowInfo.summarizeRuns`: a run failed and nothing completed
since), and "Cannot run" from `utils/runBlocked.ts`, which the palette and the run picker use too. A
failed run's toast asks for the editor or the history through window events that
`AutomationEditorHost` handles, as the stores must not import the views. `runAutomation` asks
(`RunReplaceDialog`) before a run stops the one in progress, and an On connect trigger never does.
Two runs never type into one terminal (`runsReplacedBy`, #6042): runs that type keys replace each
other, and a step-by-step run stops only the runs in its own terminals (`stopWorkflowRunsOn`), so
step-by-step runs on different terminals go on side by side. A run another one stopped says so in its
History ("“Deploy” was started in this terminal"); one the user stopped names nothing.
How far a run is has one wording, `utils/runProgress.ts`. What an import left out is
`Automation.importedInPart`, which the row shows and the editor's Save drops. Closing the last window or
quitting asks first while an automation runs (`WindowCloseRequest.runs`). The sidebar replaced the
`macros` and `workflows` sidebar views: settings v4 (`migrate_automations_view` in
`src-tauri/src/connection/settings.rs`) maps the hidden activity-bar views (hidden only when both
were) and the last open view to `automations`.

The legacy `macros.json`, `workflows.json`, `macro-runs.json` and `runs.json` are frozen: nothing
writes them and no command reads them. Only the boot migration, its reconcile pass and the restore of
an old backup do (`legacy.rs`, `macros/`, `workflows/`). What cannot be read of a library file is
left as it is and reported in the recovery warnings (`migrate::legacy_warnings`): a corrupt entry
when the file is new, an unreadable file on every start. Connection-id changes re-point the automations' trigger ids instead (`AutomationManager::
follow_connection_id_changes`). The first boot of such a build sets `legacyFrozenAt` in
`automations.json` and follows, once, the deletions the old UI made in the legacy files during the
transition (slices 2 and 3), so they do not reappear. It does this only for a source file that
reads cleanly and only for a store that has provenance. After that, a legacy-side change comes
from an older build. The reconcile pass merges it and reports it in the recovery warnings
(`migrate::merge_warning`), but never follows a deletion (#5971).

**What this build does not know (#6009).** A file a newer build wrote without a schema bump survives
every write:

- Unknown keys are kept verbatim on the file, an automation, a step (also nested), a chunk, a retry, a
  condition, a loop mode, a trigger, a parameter and the provenance (`extra`, not in the TypeScript
  types). They travel to the frontend and back. A save that does not send those of the automation
  keeps the stored ones. Unknown keys of a legacy entry are carried over by the conversion.
- A step or trigger of an unknown **kind** is kept as its raw object (`AutomationStep::Unknown`,
  `AutomationTrigger::Unknown`). The editor lists such a step with its kind and can move or remove
  it. An unknown trigger never fires. An automation that can reach an unknown step (nested, or
  through `run-automation`) is refused as a whole before it types anything (`findUnknownStep`).
  A known kind with a missing field is never treated as unknown.
- An automation with a **value** this build cannot read (a new typing speed, say) stays in the file at
  its place (`AutomationStore::unreadable`), is neither shown nor run, keeps its id reserved, and is
  reported in the recovery warnings at every start. Only an entry that is no automation at all (no
  object with an id) is removed by the salvage.
- A connection rename also follows the `connectionIds` of unknown triggers and unreadable automations.
- Duplicate copies unknown keys. An **import** strips them on purpose: the file is untrusted.
- An **import** asks before it saves when names of the file are already in the library (#6224,
  `AutomationImportChoiceDialog`): Add as copy (chosen, "… (imported)" under a fresh id), Skip, or
  Replace, per name or for all. Replace sends `import_automation` with `replace`
  (`SaveOrigin::ImportReplace`): the file's automation takes the stored one's place under its id, so
  what runs it keeps working. It keeps only `createdAt`, arrives with its triggers off, is never the
  user's own and drops the commands confirmed for the one it replaced.

#### Scheduled automations

Scheduled runs (PROD-043, `src-tauri/src/schedules/`) are **backend-timed, frontend-executed**.
The backend owns the clock and every safety rule; each window owns its tabs and runs the workflow
runner, so it decides where a fired run can go. Schedules stay separate entries (they carry the
targets, the confirmation and the attempt history), each naming one automation (#5818).

```mermaid
sequenceDiagram
    participant L as Scheduler loop (15 s tick)
    participant M as ScheduleManager
    participant W as Each app window
    W->>M: register_schedule_window (on boot / reload)
    L->>M: tick(now, Local, open windows)
    M-->>L: fires (due, enabled, not paused, not overlapping)
    L->>W: schedule-fire {token, action, targets}
    W->>M: ack_schedule_run(token, targets it runs on itself)
    W->>W: open + connected tabs of the target connections only
    W->>M: report_schedule_run(token, outcome)
    M->>M: all windows reported -> record lastResult + history
    M-->>W: schedules-changed
```

- **Model** — `schedules.json` (versioned, per-entry salvage, unknown keys preserved, part of the
  backup): one automation (`action: {kind: "automation", automationId}`, schema v3), explicit targets (saved connection ids or a broadcast group, never
  the active tab), a rule (every N minutes / daily / weekly at a local `HH:MM`), a missed-run
  policy, and backend-owned state (`enabled`, `confirmedAt`, `enabledAt`, `lastRunAt`,
  `lastResult`, `history`) plus a global `paused` switch.
- **Attempt history** (`history.rs`, schema v2, #3528) — every settled attempt (a fired run or a
  skipped slot with its reason) becomes `lastResult` and the newest entry of the schedule's
  `history`, capped at the last 20. A fired run records its start time, duration and the ids of
  automation run-history records it produced (`runIds`, one per terminal); a paused slot records nothing. The log stays in
  `schedules.json` (a few KiB per schedule); the v1 → v2 migration seeds it from `lastResult`,
  and the version bump keeps an older build from overwriting it.
- **Schema v3** (`migrate.rs`, #5818 slice 10) — the boot migration rewrites a v1/v2 file right
  after `automations.json` is written: `{macro, macroId}` and `{workflow, workflowId}` become
  `{automation, automationId}` and each attempt's `macroRunIds`/`workflowRunIds` merge into
  `runIds`. Ids are kept, except a macro the automation migration re-ided (its id was taken by a
  workflow or an earlier macro), which follows the provenance records / `idRemaps` of
  `automations.json`. An id no legacy entry had keeps failing: when it now belongs to an
  automation of the other kind it becomes `missing-macro-<id>` / `missing-workflow-<id>`, so a
  deleted macro's schedule never runs a workflow. The v2 file is copied once to
  `schedules.json.pre-automations.bak`, and a v2 build refuses to overwrite the v3 file (PER-004).
  A restored backup (or a boot
  whose automation migration failed) is migrated without the id map, after the same one-time copy: its actions keep the legacy
  kind in `legacySource` until the next boot migration resolves them, and a run is skipped while
  the automation's provenance does not match.
- **Timing** — `timing.rs` is pure and generic over `chrono::TimeZone` (production uses
  `chrono::Local`). Intervals count absolute minutes from when the schedule was enabled; a local
  time that does not exist (spring-forward) fires at the first valid minute after the gap, and a
  time that occurs twice (fall-back) fires once, at the earlier occurrence.
- **Safety rules** (`manager.rs`) — new schedules are disabled; the first enable must carry the
  user's confirmation of the target hosts, and changing the action or targets disables the
  schedule and drops that confirmation; a due run is skipped while the previous one is in flight;
  a run more than 2 minutes late (app closed, machine asleep) is skipped with a logged reason or
  run once (per schedule); a paused period is never replayed. Runs go only to windows whose
  frontend registered as listening (a due run is held while none has, e.g. during boot); a window
  that does not acknowledge a run within 60 s is dropped from it, and a run no window settles
  within 6 hours is closed as failed.
- **Execution** (`src/store/scheduledRuns.ts`) — unattended: only connected tabs opened from a
  target connection, no prompts (a required parameter without a default or an un-allowlisted
  local program makes it skip/fail), and never while another run or macro playback is active in
  that window. The window resolves the automation (`fetchAutomationForRun`); a typing-only one
  plays like a macro, any other runs per target like a workflow, and either is recorded in the
  automation run history with the `scheduled` origin; one that the local-process gate refuses (below)
  is skipped with the reason, before anything is connected or typed; a missing one is skipped with
  "The
  automation no longer exists"; the status bar shows "N schedules on".
- **Run local process is experimental** (#5988) — with "Allow experimental features" off, no run
  starts that can reach the step (its own, in a conditional or loop, or through `run-automation`),
  whatever started it: sidebar, palette, hotkey, "Run on…", the on-connect / on-disconnect /
  on-output-match triggers or a schedule. The entry points refuse up front with the reason
  (`src/utils/localProcessGate.ts`, `src/store/localProcessRefusal.ts`), `runWorkflowOnTarget` (the
  only supplier of the spawn seam) refuses the whole run again, the spawn authorization catches a
  change during a run, and `run_local_process` checks the persisted settings whatever the frontend
  says (`authorize_spawn`). The `workflowLocalProcessEnabled` opt-in and the per-program allowlist
  (or prompt) are separate controls; a spawn needs all three.
- **What a Run local process step may start is decided in the backend** (#5994,
  `commands/local_process_policy.rs`), when it starts, for every run. The program is trimmed, refused
  when its name is ambiguous (hidden characters; on Windows also drive-relative, device, stream and
  trailing-dot forms), and resolved to one absolute file: a bare name only in the absolute directories
  of `PATH` (never the working directory; on Windows only as `.exe`). An allowlist entry must **equal**
  the program as written or the resolved path, with no normalization, and arguments are not part of
  it. Exactly that file is spawned. An unlisted program starts only as the file the user approved for
  this run. "Always allow" stores the resolved path, so it is pinned; older entries (a bare name, a
  relative path) keep working and are not. Settings that cannot be read refuse. The frontend holds no
  rule: it asks `check_local_process` first, to prompt. **Not protected:** the window itself, which
  writes the settings, reports the approval and can open a local shell; the arguments of an allowed
  program (an interpreter runs anything); a file, link or `PATH` directory that someone else can write,
  also between the check and the start; the inherited environment and working directory.
- **An imported automation confirms each command** (#6019, `automations/trust.rs`). The list is for
  automations made on this machine. `automation-trust.json` lists those by id with a fingerprint of
  what decides their local programs (their steps, the automations they run, their parameters), and
  the exact commands (resolved file and arguments) confirmed for any other. The mark is not part of
  an automation and the file is not a backup section, so no file can set or clear it; an edit, a
  rename or a copy (`save_automation` `copyOf`) does not either, and what a restore or an older build
  changed no longer matches its fingerprint. The runner passes the ids of the automations behind a
  command, outermost first; the backend checks that the stored ones really run each other that way
  and that the last has a step that can be this command, then every one that is not the user's own
  must have the command confirmed, because a caller also chooses the parameter values. Unconfirmed,
  it is asked about (exact command, what would not show is written out) or, unattended, refused. The
  first start with this check lists the whole library as the user's own. "Always allow" of a program
  that runs whatever it is told to (`local_process_interpreters.rs`) is asked about twice. Settings ▸
  Security lists the confirmed commands per automation, with revoke one, all of an automation and all,
  and warns at an allowed program of that kind (#6057); the file keeps the command itself, an older
  entry only its hash.
- **Schedules in the UI** (`src/components/Schedules/`, #6024) — a row says its state with the next
  run, the rule, the automation, the connections, why it will not run and how the last run ended
  with the whole reason (`scheduleStatus.ts`). The editor asks the scheduler for the next run before
  saving (`preview_schedule_next_run`), so its clock and daylight-saving rules decide, and says
  whether saving switches the schedule off (`scheduleSummary.ts` mirrors `ScheduleManager::save`).
  A missed run records `missedDueAt` apart from its reason. The one History also lists the scheduled
  times at which nothing ran, read from the schedules' attempts (`historyEntries.ts`); clearing the
  History clears them (`clear_schedule_history`) and keeps each `lastResult`. What an automation
  cannot do when nobody is there is `src/utils/unattended.ts`.
- **If a connection is closed: connect it or skip it** (#3527, per schedule, `connectIfNeeded`; a new
  schedule must choose, absent means skip) — the
  fire names one `connectWindow` (the main window, else the first listening one). That window
  connects each target with no connected terminal there through the shared saved-connection flow
  (`src/utils/connectSavedConnection.ts`) in its **unattended** mode, runs on those tabs too, and
  closes exactly the tabs it opened when the run ends (`src/store/scheduledConnect.ts`). The
  unattended connect never prompts: a missing password or key passphrase, a locked credential
  store or a rejected stored credential is refused in the frontend; the backend connect runs in
  core's `run_unattended` scope (`create_connection` with `unattended: true`), where an untrusted
  host key fails fast as `ConnectFailureKind::HostKeyUntrusted` and a keyboard-interactive round
  the saved password cannot answer as `InteractionRequired`. An **agent-hosted** target (#3877)
  carries the mode to its agent as `connection.create` `unattended: true` (protocol 0.23.0): the
  agent runs the connect in the same scope — in-process, or in the session daemon via
  `TERMIHUB_UNATTENDED` — relays no prompt, and also refuses a missing password or key passphrase
  as `InteractionRequired`; the typed kinds come back in `error.data.connect_failure`. An agent
  without `capabilities.unattendedConnect` is never asked: the target is skipped as "agent too old
  for unattended connect" (frontend) or refused with `agent_outdated` (`RemoteProxy`). Each
  refused target is recorded in the attempt with its reason. Turning the option on needs a fresh
  confirmation. A target connected in **another** window is not connected again (#3878): every
  window acknowledges the fire with the target connections it runs on itself, and the connect
  window asks `schedule_run_coverage` (waiting briefly until every other window acknowledged)
  and skips those, so each target runs once per fire, in the window that holds it.
- **Files** (`src/services/automationFileIo.ts`, #5818) — an export is `{ version, automations }`;
  an import also reads the `macros` / `workflows` lists of older builds. A file is not trusted:
  every entry is validated (`workflowSchema.ts`) and its unknown keys are left out, which the import
  dialog says by name; an entry with a step or trigger kind this build does not know is refused by
  name. An import gets fresh ids, arrives with its triggers and hotkeys switched off, and loses any
  script file reference (#4310). `run-automation` steps are pointed at
  the imported copies by id, never by name; what the file does not hold is reported.
- **Recording** (`src/store/slices/recordingSlice.ts`, `src/services/inputRecorder.ts`, #1674,
  #5818) — one terminal of a window at a time. It taps what that tab sends on behalf of the user:
  xterm's user input (`xtermUserInput.ts` drops the focus reports and query replies that share
  `onData`), pastes (a slot is reserved when the paste is asked for, so it keeps its place while
  the clipboard is read) and dropped paths. The recording lives in frontend memory only, and only a
  save or a discard ends it; `prepareWindowClose` and `prepareAppQuit` ask while one exists. Input
  typed while the text before the cursor is a password prompt, and not echoed, is kept apart and
  stored only on request.
- **Run history** (`src-tauri/src/automations/history*.rs`, #3543, #5818) — every run on a terminal is
  recorded fire-and-forget in `automation-runs.json`: automation id + name, start/end, outcome,
  steps, terminal, origin. Metadata only, never what was typed or printed. Capped at the newest 200
  records and 90 days; shown in the Automations sidebar's History section.

#### Unified backup and restore

Settings → **Backup & restore** backs up all app data to one file and restores it (PROD-068,
`src-tauri/src/backup/`). Each persisted store is one **section** carrying the store's own schema
version; the registry in `backup/sections.rs` lists them — connections (with agents; passwords are
stripped as defence in depth), settings (including custom themes and keyboard shortcuts),
workspaces, automations, schedules, tunnels, embedded servers, Wake-on-LAN devices, HTTP
monitors and network-tool history (and the frozen macro and workflow files, for an older build).
Session history, automation run history, the last session and transfer state
are deliberately not backed up. The optional **credentials** section is the credential-vault file
object above, sealed with the backup passphrase and gated exactly like a vault export
(master-password re-authentication, or a fresh OS user verification in OS-keychain mode —
refused where that is unavailable, while the rest of the backup still works).

A restore never grants what may run on this machine (#6018): the settings section keeps this
machine's experimental, JavaScript-plugin and local-program switches, allowed programs and script files and confirmed
workspace commands (`LOCAL_PERMISSION_KEYS`), and the preview says so and what the backup would have
allowed. On a machine without them they stay off. A restored automation asks before its first local
program unless it is the one made here.

Nor does it start anything by itself (#6056, `backup/self_starting.rs`): an enabled schedule, an armed
trigger (also of the frozen workflow file), a tunnel's `autoStart` and `startWithConnection` and a file
server's `autoStart` are restored off, and a workspace that is not the one here holds its commands back
like an imported one. What is on here stays on when it still does the same: the entry, the automations
it runs, the connections, agents and broadcast groups it uses are compared over the whole restore, so an
entry of a section that was not chosen is switched off too when the restore changes what it starts. A
schedule that stays on keeps when it ran here; a changed one has to be confirmed again, also when it is
off. The preview lists what arrives off and what would start it. The list travels with the staged
restore and becomes `restored-off.json` when it is applied; the next start asks once which entries to
turn on (`components/RestoredOff/`), once the lists it names and turns on have loaded (the stores'
`*Loaded` flags, #6350), and Settings ▸ Backup & restore offers it until it is dealt with.
HTTP monitors load stopped and macros have no triggers.

A saved connection runs nothing by itself either once it changed elsewhere (#6065,
`services/savedConnectionTrust.ts`): a restore, an import or a connection file another machine syncs can
change where it connects, the program it starts here, its initial or reconnect command, its forwarded
agent or display. What it runs is keyed (`saved:<sha256>` in `workspaceImportAllowlist`, a local
permission key no file can write); the connections this machine had are confirmed once
(`saved-baseline:1`), and a save in the editor or the user's Confirm adds one. Until then the last
session and a workspace hold its tab with what would run, a schedule skips it, and opening it by hand
shows what would run, or, when nothing runs by itself, is the confirmation.

```json
{
  "format": "termihub-backup",
  "formatVersion": 1,
  "createdAt": "2026-09-26T12:00:00+00:00",
  "appVersion": "0.1.0",
  "encrypted": true,
  "envelope": {
    "version": 1,
    "kdf": { "algorithm": "argon2id", "…": "…" },
    "nonce": "…",
    "data": "…"
  }
}
```

- **Encryption** (default on): the whole contents — sections plus the credentials section — are
  sealed in the standard Argon2id + AES-256-GCM envelope with the backup passphrase (same rules as
  the vault export passphrase). The header is repeated inside the ciphertext and must match. An
  unencrypted backup keeps the contents in a `contents` field; sections that hold secrets in their
  own store (embedded-server passwords) are refused there, and credentials stay sealed in their own
  vault envelope, so a secret never appears in plaintext.
- **The Back up dialog** asks for one secret per step (#5847): what to back up, then the backup
  passphrase that locks the whole file, then — only when credentials from the master-password
  vault are included — the master password. "Save without a passphrase" is offered on the
  passphrase step only while nothing locked-only (credentials, host keys, embedded servers,
  plugins) is chosen.
- **Restore preview** decrypts, runs each section through its store's typed model and
  `VersionedStore` gate (older schemas are migrated forward, newer ones and unknown sections are
  refused) and compares items by id with the current store (new / differ / unchanged).
- **Restore** is per section: **merge** (add new items; keep or overwrite items with the same id —
  connections merge by their path-based id) or **replace** (settings are replace-only and always
  keep this machine's credential-storage mode). It is all-or-nothing across the chosen sections:

```mermaid
sequenceDiagram
    participant UI as Settings → Backup & restore
    participant BE as backup::restore
    participant Cred as Credential store
    participant Boot as Next start (backup::pending)
    UI->>BE: apply(file, passphrase, choices)
    BE->>BE: compute every chosen store's new file (validate, migrate, merge/replace)
    BE->>BE: write them to .backup-restore-staging + manifest
    BE->>Cred: set_many (atomic)
    BE->>BE: rename staging → .backup-restore-pending (commit)
    Note over BE,Cred: any failure: discard staging, put the credentials back
    UI->>BE: restart_after_backup_restore
    Boot->>Boot: snapshot originals → .backup-restore-rollback
    Boot->>Boot: swap every staged file in before any store loads
    Note over Boot: a failed file rolls every file back and shows a startup warning
```

Store files are swapped at the next start rather than live, so no running store ever has its file
changed underneath it (and cannot overwrite the restored data with stale in-memory state). The
startup swap snapshots the originals before touching anything, so a crash mid-swap resumes from the
original snapshot, and the manifest may only name known store files.

Credentials are made restart-atomic too. A master-password store imports right away and the restore
keeps a copy of the vault from before the import, which a failed swap puts back (#4295). The OS
keychain keeps no single file to put back, so a restart-applied restore **defers** its import
instead (#4414): the credentials are sealed with AES-256-GCM under a random key that lives only in
the OS keychain, staged with the stores, and imported once the credential store is available after a
successful swap. A failed swap deletes them, so the keychain is exactly as before the restore. Each
sealed entry records a hash of the value it replaces, so a crash mid-import is finished without
writing anything twice and a credential changed after the restore is never overwritten; the sealed
file and its key are deleted on both paths.

##### Embedded-server passwords (#3514, #3520)

`embedded_servers.json` v2 keeps no password (they live in the credential store), so the
embedded-servers section is not encryption-only: it never carries a password, and the passwords
travel in the sealed credentials section like connection passwords. Plaintext a v1 file or an older
backup's v1 section still holds is never written to a file: export migrates the section (stripping
it, with a warning), and restore moves the passwords of the items it keeps into the credential store
in the same all-or-nothing batch as the credentials — refusing while the store is locked, and
dropping them (the preview says so) when credential storage is off.

##### Trusted host keys and plugins (#3515)

- **Trust stores** — `ssh_known_hosts.json` and `rdp_known_hosts.json` are sections of shape
  `TrustMap` (`host:port` → trusted fingerprints). They are **integrity-sensitive**: only exported
  in an encrypted backup and only restored from one (AES-GCM authenticates the whole contents, so a
  hand-edited file cannot inject a key). A **merge** is a union by host, but a host already trusted
  here always keeps exactly its current keys — whatever conflict strategy is picked — and the
  preview lists those hosts; only **replace** adopts the backup's keys.
- **SSH key details** (#6976) — the display-only `ssh_known_hosts.meta.json` (each key's type and
  trusted-on date, #6968) rides **best-effort** in the SSH section's optional `details` field
  (`src-tauri/src/backup/key_details.rs`). A missing or unreadable file is backed up as no details;
  unusable details in a backup are ignored; an older backup (no `details`) restores as before. On
  restore the details file is staged with the trust store and keeps only details of keys the
  restored store trusts (replace prefers the backup's details, merge this machine's), so it can
  never add or change a trusted key.
- **Trust-store versioning** — the files keep their flat on-disk format: adding a `version` key
  inside that object would make every older termiHub read the file as corrupt and start with an
  empty store (the downgrade loss the migration layer exists to prevent). The on-disk format version
  lives in a **sidecar** instead, `<file>.version` (#2745,
  `src-tauri/src/session/trust_store_file.rs`); no sidecar means v1. On load, a newer or unreadable
  version is never interpreted (its entries are not trusted) and the file is never written — the
  guard re-reads the sidecar on every write. A corrupt file is copied to a non-clobbering backup
  (`<file>.bak`, `<file>.bak.1`, …) before anything may overwrite it, then salvaged per host and per
  fingerprint; if the backup fails, writes are refused. Each case becomes a startup recovery
  warning. The backup section records the on-disk format version (`TRUST_STORE_SCHEMA_VERSION` is
  the current one); a section with a newer version is refused, and a restore never overwrites a
  store whose sidecar records a newer format.
- **Plugins** (`backup/plugins/`) — one section with every installed plugin's files
  (base64), its `plugin-state.json` record (including the signer record, as-is), its settings and
  the pinned publisher keys (each must still hash to its `keyId`). Encrypted-only as well. Each
  restored plugin's manifest must validate and name its directory, and file paths must stay inside
  it. Plugins over 16 MB, or past 24 MB in total, are skipped with a warning at export time.
- **Plugin trust is never restored** — `native-plugin-trust.json` (the global "native plugins on"
  switch and the per-plugin, library-hash-bound acknowledgments) is neither backed up nor written by
  a restore, and every restored **native** plugin comes back turned off. It loads only after the
  user turns it on and acknowledges trust on this machine.
- **Swap** — plugin directories are staged whole and swapped at startup by renames (the original
  moves into the rollback directory; a replace removes plugins not in the backup the same way), so
  a failure or crash restores the original directories exactly. The manifest format that can name
  plugin paths is version 2, which older builds refuse instead of half-applying.

### Content-Security-Policy & capability scoping

termiHub ships a deliberately tight webview Content-Security-Policy and a scoped Tauri capability
set. This section documents the current posture, the deliberate relaxations that remain, and
the reasoning behind each — so future maintainers and auditors can see they are considered
trade-offs, not oversights. (Audit finding SEC-013: maintainer-accepted. Audit finding WA-CI-035:
every CSP source re-reviewed against the built bundle and signed off in #3627 — see
[Relaxation review](#csp-relaxation-review-wa-ci-035) below.)

#### The policy

The CSP lives in `src-tauri/tauri.conf.json` (`app.security.csp`), declared as a **directive map**
so a platform overlay can patch a single directive without restating the rest. Tauri layers the
config as RFC 7396 JSON merge patches: base → `tauri.<platform>.conf.json` → any `--config`
overlay. The effective policy on macOS and Linux is:

```text
default-src 'self';
script-src 'self' plugin://localhost 'wasm-unsafe-eval';
style-src 'self';
style-src-attr 'unsafe-inline';
img-src 'self' data: blob:;
font-src 'self';
connect-src 'self' ipc:;
worker-src 'self';
child-src 'self';
object-src 'none';
frame-src 'none';
base-uri 'self';
form-action 'none'
```

On Windows, `src-tauri/tauri.windows.conf.json` replaces `script-src` and `connect-src`, swapping
the WebKit custom-scheme origins for their WebView2 forms: `plugin://localhost` becomes
`http://plugin.localhost` and `ipc:` becomes `http://ipc.localhost`. Tauri's injected IPC script
(`convertFileSrc` in `tauri/scripts/core.js`) builds `http://<scheme>.localhost/…` on Windows and
Android and `<scheme>://localhost/…` everywhere else, so each platform lists only the origin its
webview actually uses.

The system-test build has **no** config overlay. Its CSP is the production policy of the platform
it runs on, widened at startup by the test bridge (`relax_csp_if_test_bridge` in
`src-tauri/src/utils/test_bridge.rs`), which appends only the loopback `ws://127.0.0.1:*` and
`ws://localhost:*` bridge sources to `connect-src`. The widening is compiled in only with
`--features test-bridge` and runs only when `TERMIHUB_TEST_BRIDGE_PORT` is set, so no release
bundle can carry it. (A `--config` overlay cannot do this per platform: JSON merge patch replaces
the whole `connect-src` array, and the Tauri CLI has no platform-plus-flavor file stacking.)

At runtime Tauri appends a per-load `'nonce-<random>'` to `style-src` (see
[the style relaxation](#the-deliberate-relaxations) below), so the header the webview receives
carries `style-src 'self' 'nonce-…'`.

The baseline is strict: `default-src 'self'`, **no** `unsafe-eval`, **no** inline or remote
`script-src` hosts (only this platform's local plugin origin), **no** `'unsafe-inline'` for
`<style>` elements, `object-src 'none'`,
`frame-src 'none'`, `base-uri 'self'`, and `form-action 'none'`. There is no path by which remote
content can be loaded or arbitrary JavaScript evaluated.

**Guard.** `src/security/cspConfig.test.ts` computes the effective policy for each platform (and
for the test build, applying the runtime bridge widening) exactly as Tauri builds it, and fails
on any directive or source that is not on its reviewed allow-list, each entry carrying the reason
below. Adding a source means adding it there with a reason **and** documenting it here. Because
the guard is a vitest suite, the PR change classifier runs the frontend suite for any
`src-tauri/tauri*.conf.json` change.

#### The deliberate relaxations

1. **`script-src 'wasm-unsafe-eval'` — required by two WebAssembly consumers.**
   - [Shiki](https://shiki.style/) highlights the External-Files editor
     (`src/utils/monacoCustomLanguages.ts`, via `@shikijs/monaco`). `createHighlighter` from `shiki`
     uses the Oniguruma regex engine compiled to WebAssembly: the build emits the base64-inlined
     `onig.wasm` as a lazy `wasm-*.js` chunk that `monacoCustomLanguages` imports.
   - `@xterm/addon-image` (`src/components/Terminal/inlineImages.ts`) decodes SIXEL graphics with a
     WebAssembly decoder (`WebAssembly.instantiate` / `WebAssembly.compile` in its chunk).

   This is a **WASM-compilation-only** relaxation — it permits `WebAssembly.compile`/`instantiate`
   and does **not** enable JavaScript `eval` or `new Function`. Removing it would mean switching
   Shiki to its JavaScript regex engine (less grammar-compatible) **and** dropping SIXEL support.

2. **`style-src-attr 'unsafe-inline'` — inline style _attributes_ only; `<style>` elements are
   nonce-gated (#3115).**
   Several bundled libraries create `<style>` elements at runtime (verified in the production
   bundle): xterm.js (the renderer's dimension and theme stylesheets), Monaco (per-editor and
   decoration rules, plus a shadow-root sheet), sonner (its toast stylesheet, at module
   evaluation), and `react-remove-scroll` / `react-colorful`. Their contents are dynamic, so they
   have no ahead-of-time hash, and sonner and xterm offer no nonce hook. They are allowed by a
   **nonce** instead of `'unsafe-inline'`:
   - Tauri's build step stamps every `<style>` in `index.html` with a placeholder nonce; on each
     page load its asset protocol replaces it with a fresh random value and appends
     `'nonce-<value>'` to `style-src` in the CSP header (`tauri::manager::set_csp`).
   - `src/security/styleNonce.ts` reads that nonce off the boot `<style id="termihub-boot-style">`
     (through the `nonce` IDL property, which survives the browser's nonce hiding) and patches
     `Document.prototype.createElement` / `createElementNS` so every **script-created** `<style>`
     carries it. `main.tsx` imports it before the app, and Vite emits it as its own `csp-boot`
     chunk so it evaluates before the vendor chunks that create stylesheets. `<style>` markup that
     arrives through `innerHTML` or the HTML parser gets no nonce, so an HTML-injection stylesheet
     (CSS attribute-selector exfiltration, UI redress) is blocked.
   - **No `style-src-elem` directive**: Tauri appends the nonce to `style-src` only, and a
     `style-src-elem` would override it for elements.

   What still needs `'unsafe-inline'` is **attributes**: Monaco's view lines and xterm's DOM
   markup carry `style="…"` attributes (via `innerHTML` and `setAttribute("style", …)`), and CSP
   nonces and hashes cannot cover attributes (`'unsafe-hashes'` would need a hash per dynamic
   value). That relaxation is confined to `style-src-attr`. An attribute style cannot use
   selectors, load a stylesheet or run script; its residual risk is limited UI redress after an
   HTML injection, which `script-src` already limits. Scripted CSSOM writes — `element.style.x`,
   `setProperty` (termiHub's theme engine, `src/themes/engine.ts`), React `style` props,
   `insertRule`, and the constructable stylesheet `react-resizable-panels` adopts — are exempt
   from `style-src` and need nothing.

   History: until #3115 the policy kept `style-src 'unsafe-inline'` and set
   `dangerousDisableAssetCspModification: ["style-src"]`, because the nonce Tauri appends for
   `index.html`'s inline `<style>` cancels `'unsafe-inline'` under CSP Level 3 and had blocked
   the xterm/sonner stylesheets (commit `9f4594ab`). Using that nonce for the runtime stylesheets
   turns the same mechanism into the fix. `style-src-attr` needs Safari/WebKit 15.4+ (WebKitGTK
   2.36+) or Chromium 75+; every webview termiHub supports has it.

#### Capability scoping: `fs` and `opener` (#3115)

The fs and opener plugins were the capability set's one broad grant (`fs:default`, unscoped
text read/write, `opener:allow-open-path`). They are now cut down to what the frontend actually
uses, and everything else goes through typed backend commands:

| Permission                 | What it allows                                               |
| -------------------------- | ------------------------------------------------------------ |
| `fs:allow-read-text-file`  | `readTextFile` — command only, **no static scope**           |
| `fs:allow-write-text-file` | `writeTextFile` — command only, **no static scope**          |
| `fs:deny-default`          | Denies the webview-data folders even if a pick lands in them |

The webview holds **no opener permission** at all (#7347); see "External links" below.

- **Dialog-picked paths (imports / exports).** Every native open/save dialog goes through
  `src/services/nativeDialog.ts`. A real pick makes the dialog plugin add that one path to the fs
  plugin's **runtime** scope, so the follow-up `readTextFile` / `writeTextFile` is allowed — and
  nothing else is. This covers all the flows that read or write a user-chosen file from the
  webview: connection, backup, credential-vault, theme, grammar, automation, workspace,
  network-tool result, terminal-output, log and cheat-sheet export / import. In the test-bridge
  build the dialog is stubbed and the test-bridge-only `test_allow_dialog_path` command makes the
  same grant (`src-tauri/src/commands/test_dialog.rs`); a release build has no command that widens
  the fs scope.
- **App-owned paths (config, logs, data, the portable `data/` directory).** The webview gets
  **no** fs-plugin access to them at all — no `$APPCONFIG` / `$APPDATA` / `$APPLOG` scope and no
  portable-directory grant. The backend owns those files and the frontend reaches them only through
  typed commands, so a static scope would be pure excess (the removed `fs:default` let the webview
  read the app's config and data folders recursively). Portable mode therefore needs no special
  case.
- **Local files in the file browser.** These were never the fs plugin's job: listing, reading,
  writing, copying and renaming go through the `local_*` commands. The byte-based (remote agent)
  copy legs of the local ↔ session engine now copy in the backend too
  (`session_upload_local_file` / `session_download_to_local_file`) instead of reading and writing
  the local file in the webview.
- **"Open in File Manager".** The webview no longer has `opener:allow-open-path` (which opens
  _any_ path with its default handler — an executable, a script, an app bundle) or the unscoped
  `reveal_item_in_dir`. The file browser calls `local_open_folder`
  (`src-tauri/src/files/open_folder.rs`), which accepts only an existing, absolute local
  **directory** (symlinks judged by their target) and reveals a launching bundle such as
  `Foo.app` or a Windows `name.{CLSID}` shell folder in its parent instead of opening it.

- **External links.** The webview no longer calls the opener plugin's `openUrl`
  (`opener:allow-open-url` is gone, #7347). The plugin starts the desktop's launcher
  (`xdg-open`) with the app's own environment, and from an AppImage that is the image's private
  `LD_LIBRARY_PATH`, `GTK_*`, `GIO_MODULE_DIR` and `XDG_DATA_DIRS`, which the browser inherited.
  Every link goes through `openExternalUrl` (`src/services/openExternalUrl.ts`; untrusted links
  through `safeOpenExternal`, which checks the scheme first) to the `open_external_url` command
  (`src-tauri/src/utils/open_external.rs`). The command accepts only `http:`, `https:` and
  `mailto:`, starts the launcher with the host's environment from an AppImage
  (`termihub_core::util::host_env`, #7305) and opens the link through the plugin, from Rust, on
  every other install. ESLint and `src/services/openExternalUrl.guard.test.ts` fail on any file
  under `src/` that names the plugin again.

**Guard.** `src/security/capabilityConfig.test.ts` fails on any permission that is not on its
reviewed allow-list, on any static fs scope and on any opener permission; it also rejects a dynamic
import of either plugin. ESLint (`no-restricted-imports` in `eslint.config.js`) allows only
`readTextFile` / `writeTextFile` from the fs plugin and nothing from the opener. The nightly
`tests/system/tests/test_native_dialogs.py` exercises the export / import flows end to end under
this capability.

#### CSP relaxation review (WA-CI-035)

Signed off in #3627 (and #3628 for the IPC origin) against the production bundle (`pnpm build`,
`dist/assets`):

| Directive / source                   | Decision                              | Evidence                                                                                                                                                                                                             |
| ------------------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `script-src 'wasm-unsafe-eval'`      | Keep                                  | Shiki's `onig.wasm` chunk and `@xterm/addon-image`'s SIXEL decoder instantiate WebAssembly                                                                                                                           |
| `script-src plugin://localhost`      | Keep, **macOS/Linux only**            | WebKit form of the `plugin` URI scheme (`src-tauri/src/plugin_protocol.rs`); the frontend-plugin sandbox worker `importScripts` from it                                                                              |
| `script-src http://plugin.localhost` | Keep, **Windows only** (was every OS) | WebView2 form of the same scheme. On WebKit it is an ordinary loopback URL, so listing it there trusted any local server on port 80                                                                                  |
| `style-src 'unsafe-inline'`          | **Removed** (#3115)                   | Runtime `<style>` from xterm, Monaco, sonner and `react-remove-scroll` now carry Tauri's per-load nonce (`src/security/styleNonce.ts`)                                                                               |
| `style-src-attr 'unsafe-inline'`     | Keep (#3115)                          | `style="…"` attributes in Monaco's and xterm's generated markup; nonces and hashes cannot cover attributes                                                                                                           |
| `img-src data:`                      | Keep                                  | Monaco's stylesheet embeds `data:` SVG/PNG backgrounds                                                                                                                                                               |
| `img-src blob:`                      | Keep                                  | `@xterm/addon-image` shows inline images through blob URLs                                                                                                                                                           |
| `font-src data:`                     | **Removed**                           | No shipped font is a `data:` URL; Geist, Meslo and codicon load as bundled files                                                                                                                                     |
| `connect-src ipc:`                   | Keep, **macOS/Linux only**            | WebKit form of Tauri's IPC protocol: the IPC script fetches `ipc://localhost/<cmd>`                                                                                                                                  |
| `connect-src http://ipc.localhost`   | Keep, **Windows only** (was every OS) | WebView2 form of the IPC protocol (`http://ipc.localhost/<cmd>`). On WebKit it is an ordinary loopback URL                                                                                                           |
| `worker-src` / `child-src blob:`     | **Removed** (#3639)                   | Every worker loads from a bundled `'self'` file: Monaco's via `MonacoEnvironment.getWorker` (#3632), the plugin sandbox via `new URL(…, import.meta.url)`. `child-src 'self'` stays for engines without `worker-src` |

#### Native file drag-out (no drag capability granted)

Dragging file-browser rows out to Finder / Explorer / a GTK file manager (#3457) uses CrabNebula's
[`drag`](https://crates.io/crates/drag) crate (Apache-2.0 OR MIT) — the engine behind
`tauri-plugin-drag` — **directly**, not the plugin. The plugin would add a
`drag:allow-start-drag` capability that lets the webview start an OS drag of any path _or arbitrary
pasteboard data_. Instead the webview only reaches four typed app commands
(`src-tauri/src/files/drag_out.rs`, `commands/files.rs`):

- `drag_out_start` accepts **file paths only** (never pasteboard data), each absolute, `..`-free
  and existing, capped at 1000 entries. It grants nothing the webview could not already reach via
  the local file-browser commands, and the drop itself still needs the user's physical gesture.
- `drag_out_create_staging` makes a **private** staging directory (`0700` on Unix; the per-user
  app cache dir on Windows) for remote entries and returns one target path per entry. An entry is
  a list of name segments, so a remote folder tree (#3491) is laid out in one call — at most 10 000
  entries, 32 levels deep, folders created private up front. Every segment is sanitized to a single
  path component, so a hostile server name such as `../../.bashrc` can never escape it. SFTP / FTP /
  Docker files are then downloaded into those paths through the transfer queue.
- `drag_out_stage_session` stages rows of a **byte-based** session (remote agent), which
  has no transfer queue (#3491). The webview sends only remote paths and names; the backend reads
  each file (recursing into folders, never following symlinked ones) through the session and
  writes it into a staging directory it creates and owns — the destination is never
  webview-supplied. It is capped at 10 000 entries, 32 levels and 1 GiB (those backends return
  whole files in memory), and a failed staging discards its directory.
- `drag_out_discard_staging` deletes only a directory **this process created** — any other path
  is refused. All of the process's staging directories are removed at app teardown, and ones left
  by a crash are swept (older than 24 h) the next time staging is used.

#### Threat-model note

termiHub is a local desktop terminal application; it does not load remote web content into its
webview and has no server-side surface. Against that model, the residual risk from the three
relaxations above is low: `'wasm-unsafe-eval'` does not enable JS `eval`, `'unsafe-inline'` applies
only to inline style attributes (`style-src-attr` — styling, not script execution, and no
selectors), and the unscoped filesystem/opener permissions
are exercised only through explicit user actions (OS dialogs and app-level allowlists). Each is a
deliberate, documented trade-off rather than an oversight, and each has a tracked path to future
tightening.

### Projection client identity (window binding)

Every projection intent and subscription carries a `clientId` — the fan-out / audit identity and
the key of client-scoped regions such as `layout@<clientId>` (see ADR-14). That field is asserted by
the webview, so on its own it proves nothing. Since multi-window (#1900), each window is a separate
JavaScript context, and nothing in the payload would stop window B from dispatching an intent as
window A's client or subscribing to A's private regions (audit finding TAURI-012, #3444).

The backend therefore **binds each `clientId` to the calling principal** in
`ClientIdentities` (`src-tauri/src/projection/identity.rs`). On desktop the principal is the invoking
`WebviewWindow` label (`main`, `win-N`), supplied server-side by Tauri and not forgeable by page
script; a future remote-client transport must supply the authenticated connection id instead.

```mermaid
flowchart LR
    W["window win-1<br/>(invokes command)"] -->|"label from Tauri,<br/>clientId from payload"| C{"ClientIdentities"}
    C -->|"unbound → bind to win-1"| OK["dispatch / subscribe"]
    C -->|"bound to win-1"| OK
    C -->|"bound to another window"| R["reject: client_identity_mismatch<br/>(logged)"]
```

- **Trust-on-first-use binding.** The frontend mints unguessable `client-<ulid>` ids per bridge; the
  first window to use an id owns it. A window may mint any number of ids, but can only ever act as
  its own.
- **Enforcement points** (`src-tauri/src/commands/projection.rs`): `intent_dispatch` rejects an
  intent whose `clientId` belongs to another window before any handler runs;
  `projection_subscribe` requires the asserted `clientId` and, for a client-scoped region
  (`<domain>@<clientId>`), the region's client to be the caller's; `projection_resync` and
  `projection_unsubscribe` apply the same region rule, and unsubscribe detaches only the caller's
  own subscriptions. A resubscribe with a reused subscription id replaces only the same client's
  subscription, so one window cannot evict another's diff stream.
- **Shared regions stay shared.** Regions without an `@` suffix (`connections`, `settings`,
  `tunnels`, …) are app-wide authority that every window legitimately reads and mutates; windows are
  the same trusted application code, so no per-window policy applies to them.
- **Lifecycle.** When a window is destroyed its bindings are released and its subscriptions
  detached.
- **Wire compatibility.** The frontend still sends `clientId`; it is validated, not trusted.
  Rejections surface as a rejected `IntentAck` or a `{ code, message }` command error.

**Threat model.** The webview is trusted application code — this is not a defence against a
compromised renderer, which could invoke any command. It guarantees that multiple windows cannot
impersonate each other through the projection substrate. Frontend plugins run sandboxed in a Web
Worker (#2136, default-off) with no Tauri IPC access; even code that reached IPC from inside a window
would act only under that window's label and could not assume another window's identity. Before a
remote-client transport ships, it must derive the principal from its authenticated session and add
an authorization policy for shared regions — the substrate does not authenticate transports itself.

### Incremental projection publish (PERF-006)

The default publish re-serializes a whole region and diffs it against the last emitted view
(`Projector::publish_with`) — O(region) per fold, so a per-entry stream over N entries is O(N²).
Regions with a hot per-entry fold instead publish through `Projector::publish_delta`: the store
tracks which entries each fold touched, the publish drains just those (inside the region lock,
the pattern from #3788) and diffs a **reduced** view. This is correct only because the reduced diff is
**byte-identical** to the whole-region diff: `json_patch` visits object keys in sorted order and each
key's ops depend only on that key's own subtrees, so dropping untouched keys from both sides drops
no ops and reorders none. Arrays are diffed index by index (an insert, remove or reorder shifts
every later index), so an ordered array is never reduced.

Every incremental region carries the same three-layer proof: a debug-build cross-check against the
whole-region diff (a mismatch is logged, resynced to the whole diff, and panics under `cfg(test)`),
equivalence tests over each fold shape, and the pre-existing projection tests.

| Region              | Publish                     | Why                                                            |
| ------------------- | --------------------------- | -------------------------------------------------------------- |
| `system-monitors`   | incremental                 | keyed maps; the history ring is append-only (#3204)            |
| `session-lifecycle` | incremental                 | one keyed map                                                  |
| `transfers`         | incremental                 | one keyed map + a scalar                                       |
| `agents`            | hybrid (#2888)              | keyed maps reduced per agent id; ordered `agents` list whole   |
| `connections`       | whole-snapshot, by decision | single whole-view writer from disk; ordered arrays (see below) |
| `plugin-sandbox`    | whole-snapshot, polled      | read-only; re-snapshots the plugin host every second (#4188)   |
| `tunnels`           | hybrid (#4574)              | 1 Hz stats tick patches `states.<id>.stats`; rest whole        |
| `services`          | whole-snapshot, by decision | a short list; 1 Hz only while a server runs (#6028)            |

- **`agents` (hybrid).** The view holds the ordered `agents` list plus the `sessions`,
  `definitions` and `folders` maps. The three maps are keyed by agent id, so a definition, folder
  or session fold re-serializes and diffs only that agent's entries. The ordered `agents` list is carried and diffed
  whole whenever a fold touches it (add, remove, reorder, status, settings), exactly as before.
  Cross-entry folds stay inside one agent id (`delete_folder` reparents that agent's definitions),
  and whole-list folds (`reflect_saved_agents`, `replace`) mark every old and new key.
- **`connections` (whole-snapshot).** The region's only writer refolds the manager's whole unified
  view from disk after every persist (#2831, #3960) and replaces the store. That fold never learns
  which rows changed, so finding the change means comparing every row — which is the whole-region
  diff. Both collections are ordered arrays, the `savedAs` echo map (#3961) is small and bounded,
  the disk re-read dominates the in-memory diff, and the fold runs once per user-driven persist
  rather than on a per-entry stream. Incrementalizing it would add risk for no measurable win.
- **`tunnels` (hybrid).** Status and config changes rebuild and diff the whole view
  (`publish_tunnels`). The 1 Hz live-stats tick (desktop stats emitter and agent `tunnel.status`
  poller) changes only per-tunnel counters, so `publish_tunnel_stats` reads the samples under the
  region lock and patches just `states.<id>.stats` for tunnels the view already shows as
  `connected` — the only status that carries live stats — leaving everything else to the next
  full publish.
- **`plugin-sandbox` (polled whole-snapshot).** Each native plugin's sandbox status (isolation,
  runner process state, recent bridge denials) lives in the plugin host and changes on runner
  threads (a crash, a respawn, an idle reap, a denial). A background publisher re-snapshots the host
  once a second and on every plugin command; the projector emits a diff only when the small view
  changed, so an idle app sends nothing. The region has no intents.

### Experimental Features

termiHub provides an opt-in mechanism for features that are under active development and not yet ready for general availability.

#### Purpose

Experimental features allow work-in-progress functionality to ship in releases without stability guarantees. They may be:

- Completely redesigned before reaching stable status
- Removed without replacement if the direction is abandoned
- Broken across releases without migration paths

Users opt in explicitly and accept these trade-offs.

#### How It Works

A single boolean setting, **Allow experimental features** (`experimentalFeaturesEnabled` in `AppSettings`), gates all experimental UI. It is `false` by default and surfaced in **Settings → General**.

The `useExperimentalFeatures()` hook (`src/hooks/useExperimentalFeatures.ts`) is the single read point for this flag across the frontend:

```typescript
const experimental = useExperimentalFeatures();
if (!experimental) return null;
```

#### Marking a Feature as Experimental

**Activity Bar items** — set `experimental: true` on the item definition in `ActivityBar.tsx`. The item is automatically hidden when the flag is off and shown with a " — Experimental" suffix in the right-click context menu when enabled.

**Connection type options** — a type that reports `capabilities.graphical` is experimental. `buildGatedTypeOptions()` in `src/utils/experimentalTypes.ts` omits it while the flag is off; with the flag on the type picker shows its plain name with a neutral "Preview" badge, and selecting it shows a one-line note on its known limits (`previewTypeNote()`, #5873).

**Sidebar sections** — guard the render block with `experimental &&` in `ConnectionList.tsx`.

**Other UI** — guard rendering with `useExperimentalFeatures()`.

#### Currently Experimental Features

| Feature      | Entry points gated                                               |
| ------------ | ---------------------------------------------------------------- |
| Remote Agent | Connection type dropdown, agent nodes in the Connections sidebar |

#### Stability Contract

| Status       | Guarantee                                                   |
| ------------ | ----------------------------------------------------------- |
| Stable       | Backward-compatible; breaking changes require deprecation   |
| Experimental | No guarantees; may change, break, or be removed at any time |

Experimental features may ship in public releases. The flag is not a hidden developer tool — it is a user-visible opt-in that makes the lack of guarantees explicit.

### X Server Provisioning (SSH X11 Forwarding)

SSH **X11 forwarding** renders a remote GUI app (`xeyes`, a graphical IDE) as a native window on the machine running termiHub. That requires a **local X server** — something Linux users usually already have, macOS users install (XQuartz), and Windows users historically had to source and configure by hand. The X-server provisioning subsystem (epic #1047, concept `docs/concepts/implemented/x-server-provisioning.html`) makes a usable local X server available, forwards to it, and tears it down cleanly — with the acquisition **strategy chosen per platform** (see [ADR-10](#adr-10-per-platform-x-server-provisioning)).

#### Where it lives

The subsystem straddles the core/desktop boundary because core cannot provision servers itself — process lifecycle, VcXsrv acquisition, and the native install flows are desktop concerns:

| Layer                                                  | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/src/backends/ssh/x11.rs`                         | The fallback forwarding mechanism (russh reverse `tcpip_forward` → local X socket/TCP, plus typed `DISPLAY`/`xauth` setup) for a server that refuses `x11-req`, the `XServerProvisioner` **seam** (trait + `set_x_server_provisioner`), `ResolvedXServer`/`XServerLease`, and the no-provisioner fallback `detect_local_x_server` for a user-run server                                                                                                                                 |
| `core/src/backends/ssh/x11_req.rs`                     | The primary mechanism (#5570): `x11-req` on the shell channel with a random fake MIT-MAGIC-COOKIE-1, so sshd sets `DISPLAY` and runs `xauth`; each server-opened `x11` channel (accepted by the handler only while the session holds its X11 grant) has its setup checked for the fake cookie and rewritten with the real one before reaching the local X server                                                                                                                        |
| `core/src/backends/ssh/x11_untrusted.rs`               | Untrusted forwarding (#5585, per-connection `x11Untrusted`, default `DEFAULT_X11_UNTRUSTED`): `xauth generate … untrusted timeout N` into a private temp authority file yields the cookie used as the real one on either path; new X11 connections are refused after the per-connection `x11UntrustedTimeoutMins` (#5600; default `UNTRUSTED_X11_TIMEOUT`, `0` = no limit; OpenSSH `ForwardX11Timeout`); no SECURITY extension or no `xauth` means no X11 for the session (fail closed) |
| `src-tauri/src/terminal/xserver/`                      | The desktop provisioner: `orchestrator` (cross-platform decision), `manager` (managed-server lifecycle + session refcount), `windows` (VcXsrv resolve + winget install), `macos` (XQuartz), `linux_gap` (Linux hint classifier), `consent` (connect-time gate), `auth` (MIT cookie)                                                                                                                                                                                                     |
| `src-tauri/src/commands/xserver.rs`                    | Tauri command surface: `x_server_status`, `x_server_ensure`, `x_server_stop`, `x_server_install_dependency`, `x_server_connect_consent_reply`                                                                                                                                                                                                                                                                                                                                           |
| `src/components/OpenConnections/XServer*`, `Settings/` | Frontend: settings toggles (`provideXServerAutomatically`, `stopXServerWhenIdle`), the Open Connections **X servers** section, the manual **Set up** dialog, and the connect-time consent dialog                                                                                                                                                                                                                                                                                        |

Core stays transport-only: at startup the desktop registers `XServerProvisionerImpl` via `set_x_server_provisioner`, and `SshConnector` consults it whenever `enable_x11_forwarding` is set. With no provisioner registered (core standalone / tests), behavior is unchanged — the forwarder falls back to detecting a user-run server.

#### Per-platform strategy

- **Windows — install VcXsrv via winget (#1318).** No native X server exists, so termiHub provisions one. `windows.rs` resolves the winget-installed `vcxsrv.exe` and, when it is absent, runs `winget install -e --id marha.VcXsrv …` (`WINGET_INSTALL_VCXSRV_COMMAND` in `xserver/types.rs`) after a connect-time consent prompt — or the user installs it manually. termiHub does **not** bundle, host, or redistribute a VcXsrv binary (the earlier download/SHA-256 pinned-artifact approach, #1076, was dropped). The installed server runs as a separate process; a user-run/already-running VcXsrv is adopted via the TCP probe.
- **macOS — detect + guide XQuartz.** macOS cannot embed an X server. `macos.rs` detects XQuartz (`/opt/X11`, `/Applications/Utilities/XQuartz.app`); on connect it best-effort launches it (`open -a XQuartz`) and polls for readiness (≤ ~4 s, cancellable, #1260). An install **never runs silently** — only the explicit `x_server_install_dependency` action runs `brew install --cask xquartz` (or returns xquartz.org guidance when Homebrew is absent).
- **Linux — native X, guide-only.** termiHub never bundles or installs anything. It adopts the running server; when forwarding fails, `linux_gap.rs` snapshots the environment (`DISPLAY`, `WAYLAND_DISPLAY`, sockets, `Xwayland`/`Xorg` on PATH, Flatpak/Snap sandbox) and classifies the gap into a **targeted, actionable hint** (install XWayland; grant the `--socket=x11` sandbox permission; start a graphical session / Xvfb) rather than a generic error.

#### Managed-server lifecycle

At most one managed X server exists per termiHub instance, shared across sessions and reference-counted (#1107). The manager either **adopts** an already-reachable server (TCP `127.0.0.1:6000`, never terminated by termiHub) or, on a provider platform, **spawns** one on the first free display with a fresh MIT-MAGIC-COOKIE-1 (falling back to loopback-only `-ac`). Each X11-forwarding session holds a RAII `SessionGuard`; when the last one drops **and** "shut down when idle" is set, a termiHub-spawned server is stopped — so a clean disconnect leaves **no orphan process**.

```mermaid
stateDiagram-v2
    [*] --> Absent
    Absent --> Adopted: external server<br/>reachable on :6000
    Absent --> Running: spawn managed<br/>(Windows / provider)
    Absent --> Failed: no server + typed<br/>per-platform error
    Adopted --> Adopted: sessions acquire / release<br/>(never terminated)
    Running --> Running: reuse across sessions<br/>(refcount > 0)
    Running --> Absent: refcount → 0 &&<br/>stop-when-idle
    Failed --> Absent: retry / dependency installed
    Running --> [*]: app exit (child reaped)
```

#### Connect-time consent handshake

Downloading an X dependency on someone's behalf requires consent. On a first-time, download-backed Windows connect with automatic provisioning **undecided** and no server already present, the provisioner pauses the connect: it emits `x-server-consent-needed`, streams `x-server-progress`, and awaits the frontend's `x_server_connect_consent_reply`. **Enable** provisions and persists the decision (later connects never re-prompt); **Not now** continues the SSH connection without X forwarding; **Stop** while the prompt is up aborts the connect promptly (#1260). macOS/Linux never download, so they never prompt — they only gain progress feedback.

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant Conn as SSH connect (core)
    participant Prov as XServerProvisionerImpl
    participant Mgr as XServerManager

    Conn->>Prov: ensure(cancel)
    Prov->>Prov: consent required?<br/>(Windows · undecided · no server)
    alt prompt needed
        Prov-->>UI: x-server-consent-needed {id}
        UI-->>Prov: x_server_connect_consent_reply(id, Enable | NotNow)
    end
    alt Enable / not needed
        Prov->>Mgr: ensure_running() + acquire lease
        Mgr-->>Prov: ResolvedXServer + SessionGuard
        Prov-->>Conn: XServerLease (forward here)
    else Not now
        Prov-->>Conn: empty lease (connect without X)
    else Stop during prompt
        Prov-->>Conn: Err (connect aborted)
    end
```

#### Connect-time failure surface

A provisioning failure never fails the SSH connect: the session opens without forwarding. So the user still learns why, the provisioner also emits `x-server-connect-failed` carrying the typed `XServerError` (kind, message, dependency, install hint/mode) once per affected connect — never for a connect the user aborted (#5079). The app-root `XServerConnectConsent` turns it into one persistent toast ("X11 forwarding unavailable", the message plus any install hint, e.g. installing XWayland on a Wayland-only Linux session) whose action opens the shared X server error screen with its Install / Retry recovery. When the consent dialog is already driving that connect's provisioning, the typed error goes into its error screen instead of a toast.

### FTP Client Sessions and the Transfer Queue

termiHub ships a first-class **FTP/FTPS client** connection type (epic #1331, concept
`docs/concepts/implemented/ftp-client.html`, implements #518). It lets users connect to FTP servers for
remote file browsing and transfer and is **distinct** from the two pre-existing FTP-adjacent
features it must not be confused with: the **SFTP file browser** (an SSH subsystem,
`src-tauri/src/files/sftp.rs`) and the **embedded FTP _server_**
(`core/src/embedded_servers/ftp_server.rs`, `libunftp`, #728).

- **Backend** — `core/src/backends/ftp/` implements `ConnectionType` on top of the
  [`suppaftp`](https://crates.io/crates/suppaftp) crate. It handles plain FTP and FTPS
  (explicit `AUTH TLS` on 21, implicit TLS on 990), passive/active data connections, binary/ASCII
  transfer types, `MLSD`→`LIST` listing with multi-format parsers (`listing_parser.rs`), and
  robustness (`reconnect.rs`): `NOOP` keep-alive, auto-reconnect on control drop, and `EPSV`→`PASV`
  fallback. Because FTP has no interactive terminal, `write`/`resize` are no-ops and
  `file_browser()` returns the session's `FtpFileBrowser`. suppaftp runs on termiHub's native
  tokio runtime, and TLS uses **`tokio-rustls`** to match termiHub's rustls/russh stack (the
  concept originally proposed `async-native-tls`, and the first implementation used
  `async-rustls` on `async-std`; see the sync ledger in the concept).
- **Credentials** — FTP passwords resolve through the same credential-store path as SSH and are
  never written to `connections.json` or logs. Plain-FTP connections raise an **insecure-connection
  warning** (`src/utils/ftpSecurity.ts`, modal in `ConnectionList.tsx`) before the control channel
  opens, with a per-connection suppress option.
- **Transfer Queue** — a **connection-type-agnostic** subsystem (`src-tauri/src/files/transfer/`,
  frontend `src/components/TransferQueue/`) extends the pre-existing cancellable-transfer registry
  (#1245) with a queue, bounded per-session concurrency (2 by default), pause/resume, `REST`-based
  resume, and auto-retry (≤3, exponential backoff). It surfaces as a panel docked above the status
  bar with a minimized status-bar indicator, driven by `transfer-progress` events and generic
  `transfer_*` IPC commands. The panel is the one place transfers are listed: the file browser
  shows only a one-line summary that opens it, and the panel collapses into the indicator once
  every transfer has completed (#5625). That summary is the one report of a finished transfer
  (#5834): while it covers every queued transfer the indicator hides and the success toast stays
  away. A download's row records its local destination (`localPath` on the seed and row), so a
  finished download offers "Reveal in Finder" (per-platform wording), which opens the folder
  through `local_open_folder`. See
  [ADR-12](#adr-12-connection-type-agnostic-transfer-queue). SFTP, Docker and
  **local-disk copies** now use it too (PARITY-004, #3567): a local file copy
  above 8 MiB (`local_copy_start`, including local ↔ WSL copies over the
  `\\wsl$` UNC share) runs under the reserved `local` session through
  `core/src/files/transfer/local.rs`, writing a hidden temp file that is
  renamed over the destination only on completion. A local **folder** copy
  (#3605, `core/src/files/transfer/local_folder.rs`) is planned by one bounded
  walk (entries, depth, total size; refused up front beyond them), laid out
  directly — dirs, symlinks recreated not followed, small files; merging into an
  existing destination folder — and each large file queued as its own row in a
  cancel group (cancelling one cancels the folder's rest). Special files are
  skipped and reported. The group id is persisted with each row, so after an
  app restart the rehydrated rows keep it (#3613): a resumed row relaunches
  inside its rebuilt group, and cancelling any row — resumed or still waiting
  as a rehydrated paused row — cancels the folder's rest. The rows stay
  individual queue rows; the folder-level result the paste awaited does not
  survive the restart, so each row reports its own outcome afterwards.
  An **agent-hosted session** (local, SSH, Docker or WSL on a remote agent)
  uses the queue too (#3587), through `core/src/files/transfer/ranged.rs`. Its
  backend lives on the agent host, so the desktop moves the file in
  offset-addressed slices over `connection.files.read_range` /
  `write_range` (protocol 0.26.0), one 256 KiB request per chunk. A slice write
  names the offset it expects and the far side refuses it unless the file holds
  exactly that many bytes, so a retried or resumed upload can never splice at
  the wrong place. This was chosen over running the core executors on the agent:
  the local end of the copy is on the desktop, so the bytes cross the RPC
  either way, and stateless slices need no long-lived stream to pause, resume
  or abandon. `session_supports_transfer_queue` reports an agent session as
  queue-capable only when the agent advertises `fileRanges` and a zero-length
  probe read succeeds; a backend without ranged access, or a session
  started by an older session daemon, stays on the byte-based path.
  FTP serves slices too (#4113, `core/src/backends/ftp/file_browser.rs`):
  a read is `REST <offset>` + `RETR` with the data connection closed once the
  slice is in (not `ABOR`, whose extra reply varies by server and would
  desynchronise the control connection), a write is `STOR` at offset 0 and a
  `SIZE` that must equal the offset followed by `APPE` beyond it. It is offered
  only for binary transfers on a server that advertises `REST STREAM` (learned
  from `FEAT` on every connect); before the first connect the server is unknown,
  so the probe succeeds and a slice call on a server without it is refused.
  A **session folder paste** (local → session, session → session, session →
  local (#3912), or a byte-based backend) is still copied file by file from
  the frontend (`src/hooks/sessionFolderPaste.ts`), so it records a
  **folder-paste manifest** in `transfers.json` (`folderPastes`) before its
  first file and removes it once the whole folder landed (#3630). The session
  file browser's folder **Download** and dropped-folder **Upload** are recorded
  the same way, as a session → local and a local → session copy (#3983). A paste into
  the local disk records its destination with no session, and its Retry only
  needs the source's reconnected session. A manifest left at the next
  launch — a quit, crash or failure part-way — is shown as a notice whose
  Retry resolves both sides to their reconnected sessions (by saved connection
  id; session ids do not survive a restart) and continues the paste, skipping
  every file the destination already holds with the same size. Each tracked
  file transfer of such a paste is linked to its manifest (`folderPasteId` on
  the transfer record, #3643); at startup a record still linked to a recorded
  manifest is dropped instead of rehydrating as its own paused row, because
  its session id is gone and the notice's Retry re-copies the partly written
  file anyway — so the folder is reported as one unit. Drag-out
  staging downloads are never persisted: their directories are deleted at
  quit, and records under the staging root are pruned at startup (#3629).
  A rehydrated **FTP** transfer relaunches like an SFTP one (#3206): its
  session reference resolves to the live FTP session's connection settings,
  so the password comes from that session, never from `transfers.json`. Before
  every attempt the executor probes the server: `FEAT` says whether `REST
STREAM` and `MDTM` are supported, and `SIZE` + `MDTM` fingerprint the remote
  file. Without `REST STREAM` the transfer restarts from zero; without `MDTM`
  a resume is checked against the size only.
  A relaunch after a **crash** finds the destination partial past the last
  persisted checkpoint (the copy kept writing after it), and the resume gate
  restarts a partial longer than the checkpoint from zero. So every executor
  first trims the partial back to the checkpoint (#5609, #5611): a download's
  local file with `set_len`, an SFTP upload's remote file with a size-only
  `setstat` (re-checked with `stat`), a Docker upload's with `truncate` or
  `dd` in the container, and a ranged upload's through
  `RangedTransferTarget::truncate` — for an agent-hosted session the agent's
  `connection.files.truncate` (protocol 0.41.0, #5736), which shortens a
  regular file without following a symlink, never extends it and answers the
  size afterwards. FTP has no command to shorten a remote file, and an agent
  without `fileTruncate` (or a session started by an older agent) cannot
  either, so such an upload restarts from zero and the row says why ("remote
  partial is past the last checkpoint and cannot be trimmed"); a failed trim
  restarts the same way with the error.
  A **download** never writes the file it replaces (#7299): every executor
  (SFTP, FTP, Docker, ranged, and the local copy) writes a hidden sibling,
  `.<name>.<transfer id>.termihub-part` (`core/src/files/partial.rs`), and
  renames it over the destination only after the last byte and a sync. Until
  then the destination holds what the user had: a cancel removes only the
  partial, and a pause or a failure keeps it for the resume or retry (the
  relaunch finds it again through the transfer id). The rename keeps the
  replaced file's permission bits, and a symlink at the destination keeps
  pointing at the file that is replaced. An **upload**, and a remote-to-remote
  copy, does the same on the server where it can replace a file in one step
  (#7299): SFTP writes the hidden sibling and moves it over the destination
  with `posix-rename@openssh.com` (sent as a raw extended request,
  `core/src/backends/ssh/sftp_replace.rs`) after copying the replaced file's
  mode onto it; FTP uses `RNFR`/`RNTO` when the server lets `RNTO` replace an
  existing file (probed once per server, `core/src/backends/ftp/replace.rs`).
  An agent-hosted end does it through the agent (#7361): the ranged executor
  asks `RangedTransferTarget::plan_replace` before the first byte and
  `replace` after the last, which the desktop sends as
  `connection.files.rename` with `replace` (protocol 0.57.0, capability
  `fileReplace`); on its own host the agent answers from
  `core/src/files/replace.rs`, a `rename(2)` within the destination's folder
  that keeps the replaced file's mode. For an SSH session the agent itself
  opens to another machine (#7370) the agent forwards both calls to the
  session daemon (`replace_plan` / `replace` in
  `agent/src/daemon/files_rpc.rs`, advertised by the daemon's
  `CAP2_FILE_REPLACE` bit), where the session's SFTP browser answers them
  with the same posix-rename plan as a direct SFTP upload.
  A Docker container does it with two `docker exec` scripts (#7360,
  `core/src/backends/docker/transfer.rs`): one plans the upload before any
  byte is written (it creates the partial to prove the folder allows it), the
  other copies the replaced file's mode (and, where allowed, its owner) onto
  the partial and `mv -f`s it over the destination (`core/src/files/replace_sh.rs`).
  A Docker session an agent opens answers the session daemon with the same
  two scripts, and a WSL session runs them inside its distribution with
  `wsl.exe --exec sh` (#7375): the `\\wsl$` share the partial is written
  through reports no hard-link count, so only the distribution can tell a
  file with a second name apart.
  Where that is not possible — no posix-rename, a symlinked or hard-linked
  destination, a file that is not writable on an agent host, a folder that
  refuses the partial, an FTP server that will not rename over a file, an
  agent without `fileReplace`, an FTP session the agent itself opens to
  another machine, a WSL distribution that cannot be asked, or a session daemon started by an agent from
  before #7370 — the transfer writes in place as before, its row is
  flagged `inPlace`, and its Cancel control says the remote file may be left
  partly written. Either way a cancel removes only what the transfer created
  (the partial, or a destination that was not there), never the user's file.
  The embedded TFTP server receives an upload the same way (#7315), and the
  HTTP and TFTP servers serve a path only when it lies inside the shared folder
  after every symbolic link is followed (`core/src/embedded_servers/confine.rs`),
  as the FTP server's storage backend already does.
  A remote-to-remote copy does the same for its destination end (#5737): the
  per-attempt probe trims the destination partial through that end's truncate
  (SFTP `setstat`, the container's `truncate`/`dd`,
  `RangedTransferTarget::truncate`), then resumes reading the source from the
  checkpoint only while its size + mtime fingerprint is unchanged.
  A **remote-to-remote** copy
  streams between two sessions with no local staging file
  (`core/src/files/transfer/remote_copy.rs`); either end may be SFTP (a
  dedicated channel per attempt), Docker (a streaming `docker exec` per
  attempt, #3586) or an agent-hosted session that passes the ranged probe
  (one 256 KiB `read_range` / `write_range` request per chunk, each write
  stating the offset the destination must already hold, #4115), while an FTP
  end or an agent without `fileRanges` keeps the frontend's byte-based
  read/write fallback. It persists its source endpoint (`remoteSource`:
  session reference + path, plus `containerId` for a Docker source or `agent`
  for an agent-hosted one; a Docker destination keeps `docker`, an
  agent-hosted one `agent`) and relaunches by re-attaching both ends — a
  Docker end by its exact container id, an agent end by its session identity
  (see below); the source is checked against the persisted size and mtime
  like any other relaunch.
  After a restart the original session id is gone, so each SFTP/FTP record
  (and each end of a remote-to-remote copy) also keeps `savedConnectionId`: the
  id of the saved connection its session was opened for, which the frontend
  names in `create_connection` and the session manager binds to the session
  (#3876). A relaunch then prefers a live session — the original, or one the
  user reopened for the same saved connection — and otherwise resolves the
  connection's password or key passphrase from the **unlocked** credential
  store under its existing store key (the jump-host resolver's rule, so named
  credentials and per-file scopes apply) and connects unattended. It never
  prompts: a locked store or a secret that is not stored keeps the row
  **paused** with "Needs credentials — open the connection to resume". Such a
  row resumes by itself (#3883) when a session opens for its saved connection
  or the credential store is unlocked: it goes through the normal resume path
  inside the unattended scope, so it never prompts, and a secret that is still
  missing pauses it again. Only rows paused for this reason resume on their
  own; one the user pauses, resumes or cancels leaves the in-memory wait list
  (`files/transfer/relaunch_auto.rs`).
  The secret lives only in the relaunch's in-memory settings, never in
  `transfers.json`.
  An **agent-hosted** (ranged) transfer keeps `agent` instead (#4114): the
  agent id, the agent-side session id and the saved agent definition the
  session was opened from — ids only; the session's credentials stay with the
  agent. A relaunch looks for a live agent session by that identity: the same
  agent-side session, or one opened from the same definition on the same
  agent (never another agent's, never another definition's, so a partial is
  never resumed into a different file system), checks it with the zero-length
  ranged probe, and runs `run_ranged_transfer` from the persisted offset
  behind the usual resume gate. Before the agent is reconnected the row stays
  **paused** with "Agent session unavailable — reconnect the agent and open
  the connection to resume", and resumes by itself once a matching agent
  session opens (the same in-memory wait list, triggered from
  `create_connection`; `files/transfer/relaunch_agent.rs`).
- **Desktop and agent** — the `ftp` cargo feature (on by default) registers the backend in both
  `src-tauri/src/session/registry.rs::build_desktop_registry()` and the agent's
  `agent/src/registry.rs::build_registry()` (PARITY-003), so an agent-hosted FTP connection uses
  the same core backend.
- **Sidebar browsing** — FTP sessions browse in the sidebar file tree like every other remote
  type (#1335): an FTP tab puts the file browser in `session` mode, and listing, file operations
  and editing go through the connection-type-agnostic `session_*` commands, which resolve the
  session's `file_browser()` (`src-tauri/src/session/file_ops.rs`). SSH converged on the same
  path (#2421). Uploads and downloads run through the Transfer Queue.

### Where a Service Runs (#6028)

An embedded server and an SSH tunnel store the machine they run on in their own entry
(`host`, `core/src/util/service_host.rs`): absent or `thisComputer` is the desktop, `agent` names a
remote agent by id. The rule is **the right machine or not at all**:

- Only a host that reads as this computer reaches a listener here. For servers the check is the
  first step of `EmbeddedServerManager::start_server` and is repeated under the config lock before
  the bind; for tunnels the forwarder builder takes a `RunsHere` proof (`tunnel/host.rs`), so a
  reconnect of a tunnel that was moved meanwhile is refused too.
- An agent that is removed, not connected, too old, or refuses, and a host this build cannot read
  (another kind, an unknown key beside a known one, `null`), start nothing. The reason is shown on
  the row and kept until a stop, a save or a good start.
- The raw value is kept verbatim through load, save, backup and restore, like the unknown fields of
  the entry. A save without a host keeps the stored one (a list in another window may be out of
  date), and so does restoring a backup that has none.
- Moving a running service stops it where it ran; it is not started on the new machine by itself.
- **After an app restart** (#6051) the desktop knows nothing of what runs on agents
  (`agent_service/hosted.rs`). At launch each service stored to run on an agent is asked about
  once that agent is connected (`HostedServices::expect`): one that still runs there is taken over
  and reads Running; one the user stopped, moved or deleted before the answer is stopped there
  instead. A start that meets a tunnel the agent still runs takes it over. Stops an agent has not
  confirmed are kept in `embedded_servers_owed_stops.json` and `tunnels_owed_stops.json` beside the
  configs and sent when the agent is back, also for a service that has no row any more.

A server without a `host` runs on this computer, as it did before the field existed. Older builds
kept an agent choice in memory only, so it cannot be recovered: the user has to choose it once more.
An older build that opens the file keeps the field but does not read it, and starts the server on
this computer.

**HTTP monitors** follow the same rule (#6039, #6052). A monitor stores its `host` in
`http-monitors.json` (the same `ServiceHost`, kept verbatim when unreadable, kept by a restore whose
backup has none) and is checked from there or not at all. One on an agent is a record of
`HostedServices` (`src-tauri/src/network/agent_monitors.rs`): not reachable while its agent is gone,
a start without an answer may still check there, a stop its agent did not get is owed and kept in
`http_monitors_owed_stops.json`, and after a restart its agent is asked whether it still checks.
Pause and resume stay the monitor's own. `HttpMonitorState.status` and `reason` carry the states of
a service, which the rows word with `monitorServiceState`; the monitor commands run off the window's
thread, and `network-http-monitor-changed` tells the windows when a row changed more than its
numbers.

### What a Service's Row Says (#6028)

`HostedServices` (`src-tauri/src/agent_service/hosted.rs`) is the one record of what the desktop
knows about its services on agents, for tunnels and file servers alike. Only the agent can say that
one runs, so the record keeps apart what a row must not mix up:

```mermaid
stateDiagram-v2
  [*] --> Waiting: starts by itself, agent or credential store not there
  Waiting --> Starting: it is there
  Waiting --> [*]: Don't start, or 30 minutes
  [*] --> Starting: Start
  Starting --> Running: the agent answered
  Starting --> NotReachable: no answer
  Running --> NotReachable: agent offline, or three status requests unanswered
  NotReachable --> Running: the agent says it runs
  NotReachable --> [*]: the agent says it does not
  Running --> Stopping: Stop
  NotReachable --> Stopping: Stop
  Stopping --> NotReachable: Keep running, before the agent got the stop
  Stopping --> [*]: the agent confirmed
```

- **Waiting** is for starts nobody pressed a button for: with the app, with a connection, or a
  tunnel that comes back. It starts only the machine the service is stored for. A start the user
  presses is refused with the reason instead.
- **A stop wins.** It is owed until the agent confirms it, across a move or a delete of the service,
  and nothing that starts by itself undoes it. A stop during a start of a server or HTTP monitor
  whose request is out to the agent is sent at once (#7432): the agent cancels the start, or stops
  what it started, and the desktop stops it there once more when the start ran. Otherwise (a tunnel,
  or a stop before the request goes out) it is honoured when the start ends.
- **One start at a time.** A start, a wait and what may run there exclude each other, under one
  lock. An answer about an earlier run of the same service is dropped by its sequence number.
- **A start without an answer** may have worked. `running: false` ends that doubt only after 30 s.
- A tunnel whose agent is back without it starts again only when it reconnects on disconnect. The
  hop to this computer is left alone while its parent is not reachable.

An agent that is reconnecting is connected but not reachable (`AgentRpcClient::is_reachable`): a
request to it would only queue, and be sent when nobody expects it any more. The records are in
memory: a stop that is still owed when the app quits is lost.

In the frontend, `src/components/ServicesSidebar` shows both kinds in one list. Which rows it shows,
in which groups and order, is `src/utils/serviceRows.ts` (pure): the services of each offline agent
under one line of it, then two groups in a fixed order. In each the rows that need the user come first,
else they are by name, and a chained pair stays together. While the pointer or the focus is in the list, the order on screen is held. The
settings' hidden views were merged in settings v5 (`migrate_services_view`).

`src/utils/serviceState.ts` maps both kinds onto the same nine states and holds
their words, dots and run buttons.

### One Model of a Service (#6028)

Both kinds reach the frontend as shared projection regions, so every window shows the same and
nothing polls: `tunnels` (`src-tauri/src/tunnel/projection.rs`) and `services`
(`src-tauri/src/embedded_servers/projection.rs`: the saved file servers without passwords, and what
each row says). Commands change a file server and answer with their own error; what they changed
arrives as a diff. While a server runs, its traffic is published once a second, and an unchanged
view sends nothing. A start that fails stays on the row with its reason until a stop, a save or the
next start.

A file server shared from the file browser is `temporary`: the manager forgets it, with its passwords,
when it loads the list at the next start.

A deleted file server is kept in memory for two minutes, with its password, so that its Undo brings back
everything; the credential store forgets the password at once.

`src/utils/serviceModel.ts` turns a config, its state and the machines around it into one
`ServiceModel`: what it is for in plain words (`tunnelTypeHelp.ts`, `shareTypeHelp.ts`), where it
runs, its state with the reason and the next step, its counters, its address and its actions. The
model is pure, and the rules live there, not in components:

- **Address** (`serviceAddress.ts`): only while it runs, only what someone can type, and who reaches
  it. A wide bind is never shown; it becomes the address of the machine that listens, and when nobody
  knows that one there is nothing to copy.
- **Next steps** follow the cause that the backend sends with a reason (`ServiceCause` in
  `core/src/util/service_cause.rs`: port in use, agent offline, store locked, connection), never its
  words. "Check again" runs the status poll at once (`poll_now`). A service whose agent was removed is
  never shown as running, whatever was last reported. A cause of a newer build reads `other` and offers nothing. "Use another port" takes the next
  one that no service of this computer is set to. "Connect agent" is `connectAgent.ts`, the same
  steps as on the agent's row. A cause is known for what runs on this computer; an agent's own start
  failures come as text only.
- **Editing** is a tab: `src/components/ServiceEditor` has the shell (title, fields, Save), the tab's
  dealings (`useEditorTab`: unsaved changes, closing) and the file server's form. What the form may save
  and what it warns of is `fileServerForm.ts` (pure). A password leaves neither the form nor, with
  "Move tabs", its window.
- **What failed** (slice 10): a tunnel's start keeps the typed connect failure
  (`TerminalError::from_session_ssh`), so `start_reason` names it by its code, not its words: sign-in
  refused, host key not trusted, no answer in time, refused, or a remote port the server did not
  allow. The forwarders count refused targets (`TunnelStats.refused`, `lastRefusedMs`); a running
  tunnel with refusals says so. A file server checks its folder before it binds (core, so on agents
  too). An agent's refusal carries no cause, so `agent_start_cause` reads its code, or this family's
  own sentences. The model names the failing part of the path (`ServiceModel.failing`) for Show path
  and Activity; Open connections offers the same steps (`ServiceRemedies`).
- **Activity** is the editor's second sub-tab (`src/components/ServiceActivity`): the same model, the
  four counters, what happened and, for a file server, its access log. What happened is a ring of 200
  events per service (`src-tauri/src/agent_service/events.rs`), noted when the `tunnels` or `services`
  region is published and only when the state or its reason changed; it is kept in memory only, and a
  service on an agent shows what this computer saw. `get_service_events` reads it. The row and
  Activity take next steps through one hook (`useServiceNextStep`).
- **Actions** come in one order with one set of words and keys. An action that cannot act is absent.
  "Open in browser" is absent for a server on another machine's localhost.

### Embedded FTP Server Front Relay

The embedded FTP server (`core/src/embedded_servers/ftp_server.rs`) is built on
[`libunftp`](https://crates.io/crates/libunftp), but libunftp does not face the network.
libunftp (0.24) buffers a control-channel line without any bound, and it has no hook to cap it:
`Server::service` takes a concrete `TcpStream`, and its `FtpCodec` has no length limit. A
pre-auth client could grow that buffer until memory ran out (#3996). So termiHub's **front relay**
(`core/src/embedded_servers/ftp_relay.rs`) owns the public sockets, and libunftp runs on loopback
in its **PROXY protocol mode**, the HAProxy deployment it is designed for.

```mermaid
flowchart LR
    C[FTP client]
    subgraph termiHub [FTP server thread]
        R[Relay: public control port]
        D[Relay: passive listener<br/>bound on demand]
        U[libunftp per session<br/>127.0.0.1, PROXY mode]
    end
    C -- control --> R
    R -- PROXY v1 header + complete lines --> U
    C -- data --> D
    D -- PROXY v1 header + bytes --> U
```

- **Control-line cap.** The relay forwards only complete lines. A line with more than 8 KiB
  (`MAX_CONTROL_LINE`) before its `\n` gets `500 Command line too long.` and the connection is
  closed. libunftp never sees the line, and the relay holds at most the cap plus one 4 KiB read.
  After the `500`, the relay discards (never buffers) up to 64 KiB of client bytes for up to
  500 ms. This keeps the client's in-flight data from turning the close into a reset that would
  drop the reply. The rejection is recorded in the access log (`CONTROL` / `rejected`).
- **Pre-login timeout.** A control connection that has not completed login (no final `230` or
  `232` from libunftp) within 30 s (`PRELOGIN_TIMEOUT`) gets `421` and is closed, so an idle
  unauthenticated connection does not hold a session slot. The close is recorded in the access
  log (`CONTROL` / `timeout`).
- **Session caps.** The accept loop admits at most `maxConcurrentSessions` sessions (default 32),
  and at most a quarter of that (at least 2) from one client IP, so one client cannot take every
  slot. A connection over either cap gets `421` and is recorded as `CONNECT` / `busy`.
- **One libunftp server per session.** For each accepted control connection, the relay starts a
  libunftp server in proxy mode on a loopback listener it binds. It connects to that server and sends a
  PROXY v1 header carrying the real client address before any client byte. The per-session
  server keeps the session's real client IP in its authenticator and user-detail provider, so
  the access log names the client (PROD-034). Behind the relay, libunftp's own view of the peer,
  and so `Credentials::source_ip`, is the relay's loopback address, so the log does not rely on
  it. A per-session server also needs no shared state between sessions.
- **Passive ports.** In proxy mode, libunftp binds no passive ports. It reserves a port number,
  announces it in `227`, and expects the proxy to accept on that port and forward the
  connection with a PROXY header whose destination port is the reserved one. Its switchboard
  hands the connection to the session keyed by (PROXY source IP, reserved port). There were two
  options: pre-bind the whole 49152–65534 range, as HAProxy would, or parse the plaintext `227`
  replies and open listeners on demand. The relay does the latter. It binds one listener per
  pending `PASV`, trying the reserved port first and then the following ports in the range. It
  rewrites the reply to announce the port it actually holds, so a collision with a port another
  process holds never surfaces. Pre-binding 16k ports per server was not viable on a desktop.
  The libunftp-side range leaves out the public control port, because libunftp tells control
  from data connections by the PROXY destination port.
- **EPSV.** The relay reads the reserved port from libunftp's `227` reply (and libunftp before
  0.27.1 answered `EPSV` with `502` in proxy mode). So the relay sends libunftp `PASV`
  for a bare `EPSV` (or `EPSV 1`/`EPSV 2`) and turns the resulting `227` into a `229`. IPv6 clients
  need EPSV, as RFC 2428 requires. `EPSV ALL` is passed through unchanged. PROXY v1 headers
  carry only `TCP4` in libunftp, so an IPv6 client's header carries `0.0.0.0`.
- **Data source check.** A passive listener forwards only a connection whose source IP matches
  the control connection's. Any other connection is closed, and the listener keeps waiting for
  the right client until its 15 s timeout. libunftp's switchboard checks the PROXY source IP
  again (for IPv4 clients), which gives the same guarantee as libunftp's own data-channel IP
  check outside proxy mode.
- **Relay-only loopback hop.** libunftp trusts the PROXY header of every connection it accepts,
  and its loopback port is reachable by every local process. Two APIs close this (#4100). The
  relay binds each session's loopback listener itself and hands it to libunftp
  (`Server::listen_with_listener`, upstream since libunftp 0.26.0), so no other process can take
  the port between picking and binding it. And libunftp only serves connections whose peer
  address the relay recorded (`ServerBuilder::proxy_protocol_peer_filter`, upstream since libunftp
  0.27.1, which retired the vendored fork, #7442). The relay's `BackendDialer`
  binds each outbound socket (control and data) to an ephemeral loopback port, records that
  address, and only then connects. The filter allows each recorded address once. Any other
  connection is closed before libunftp reads a byte, and is logged (`CONTROL` / `rejected`,
  "loopback backend connection not opened by the relay"). So a local process cannot spoof a
  client IP or a passive-data switchboard key, or skip the control-line cap.
- **Startup and shutdown.** The relay binds the configured host/port once and confirms that
  socket's real address, so port reporting is unchanged (#3549). Each session's loopback
  listener is bound by the relay too (see above), and the relay's first connection waits in its
  backlog until libunftp accepts it, so the start needs no retry. On shutdown, the relay stops accepting,
  and every per-session libunftp server sees the same `ShutdownSignal` through its
  `shutdown_indicator` (2 s grace). The relay waits up to 3 s for the sessions to close, then
  aborts the rest. A session that ends on its own cancels its libunftp server the same way.

**FTPS.** FTPS is not enabled. The relay inspects plaintext: it needs the line boundaries for the
cap and the `227` replies for the passive ports. After `AUTH TLS`, both would be encrypted. So
enabling FTPS later means terminating TLS in the relay. The relay would decrypt the control and
data channels, apply the cap and the passive rewrite to the plaintext, and talk plaintext (or
fresh TLS) to libunftp on loopback. Passing TLS through to libunftp would lose the cap.

**Residual risks.**

- The loopback peer filter (#4100) trusts that no other process can bind the relay's outbound
  address while the relay's socket holds it. That holds on Linux and macOS, because the relay
  binds without `SO_REUSEADDR`/`SO_REUSEPORT`. On Windows, a socket that sets `SO_REUSEADDR`
  could in principle bind the same address in the microseconds between the relay's bind and its
  connect. It would also have to connect first, and it needs code execution on the host (as the
  same user, under Windows' default socket security). Each recorded address is allowed once.
- libunftp 0.23.1's PROXY header reader spun on a connection that closes before a newline. A
  since-retired vendored fork ended it at EOF (#4099), and upstream released the same fix in
  0.24.0 (#5119). Since #4100, only relay-opened connections reach the header
  reader at all.

---

### App Shutdown and the Last Session (#7303, #7304)

**Who saves the last session.** Every native window has its own JS context, so
exactly one window writes `last-session.json` and the others only report their
layout slice. The backend elects that window from the live ones
(`window::elect_session_saver`): `main` while it exists, otherwise the oldest
surviving window. A window asks through `is_session_saver` on boot and on every
`windows-changed` event, so the role moves on when its holder closes, and a
window the macOS Dock reopen created saves too. When no `main` window is open
the saving window is recorded as the main one, so the next start restores its
tabs into the primary window.

**What a quit does.** A confirmed quit (and, on Windows and Linux, closing the
last window) runs `run_app_teardown` once:

| Step                                                           | Where            |
| -------------------------------------------------------------- | ---------------- |
| Freeze `last-session.json` (`LastSessionManager::finalize`)    | synchronous      |
| Kill running `run-local-process` children (process group)      | synchronous      |
| Stop tunnels, embedded servers, the managed X server, monitors | async runtime    |
| Cancel transfers                                               | async runtime    |
| Close the sessions this process hosts (bounded, 3 s)           | async runtime    |
| Shut down owned background tasks (bounded, 5 s)                | async runtime    |
| Wait for the steps above to finish (bounded, 9 s)              | `RunEvent::Exit` |

The asynchronous steps cannot run on the event-loop thread (re-entering Tauri
from a `RunEvent` handler panics), so `RunEvent::Exit` waits for them on a
condition variable instead of letting the process end underneath them. Every
wait is bounded: a step that hangs delays the exit by its bound and no longer.
Agent-hosted sessions are not closed — they outlive the desktop by design. The
last session is frozen first because the windows are still alive for a moment
and would otherwise save a session without the tabs the teardown just closed.

**Containers.** A Docker "new container" session stops its container in
`disconnect()`, which the teardown now reaches. For the cases it cannot reach (a
crash, a kill), every container the app creates carries ownership labels
(`com.termihub.managed`, `owner-pid`, `owner-instance`, `owner-host`,
`remove-on-exit`), and a background task at startup
(`session::container_reaper`) tears down the labelled containers whose owner
process is gone. A container without the labels, one owned by a live process or
by another machine, and one an unfinished transfer can still resume on are left
alone.

## 9. Architecture Decisions

### ADR-1: React over Svelte

**Context:** Choosing a frontend framework for a complex desktop UI with drag-and-drop, split views, and terminal rendering.

**Decision:** React 18 with TypeScript.

**Rationale:**

- Mature ecosystem with production-ready libraries (dnd-kit, react-resizable-panels, @tanstack/react-virtual)
- Better tooling for complex drag-and-drop interactions
- Larger community and more examples for AI-assisted development
- Better knowledge base for Claude Code contributions

**Trade-off:** Larger bundle size and more boilerplate compared to Svelte.

### ADR-2: Tauri over Electron

**Context:** Choosing a desktop application framework for a cross-platform terminal hub.

**Decision:** Tauri 2.x with Rust backend.

**Rationale:**

- ~5 MB binary vs Electron's ~100 MB
- Lower memory footprint (single WebView vs bundled Chromium)
- Rust backend provides memory safety and native performance
- Native system integration (serial ports, PTY, file system)

**Trade-off:** Smaller ecosystem than Electron, platform-specific WebView rendering differences.

### ADR-3: Trait-Based Backend (Original)

**Context:** Supporting multiple terminal types (PTY, serial, SSH, telnet, remote agent) with a unified management interface.

**Decision:** Rust `TerminalBackend` trait with one implementation per terminal type.

**Rationale:**

- Adding new terminal types requires only implementing the trait
- `TerminalManager` manages all types through a single `Box<dyn TerminalBackend>`
- Future remote backend can be added without modifying existing code
- Enables mock implementations for testing

**Status:** Superseded by [ADR-7](#adr-7-connectiontype-trait-and-registry) which moves the trait into `termihub-core` as `ConnectionType` with schema-driven settings and a runtime registry. The desktop-side `TerminalBackend` trait still exists as a thin wrapper but all new backends implement `ConnectionType` directly in core.

### ADR-4: Zustand for State Management

**Context:** Managing complex frontend state (panel trees, tabs, connections, file browser) in a React application.

**Decision:** Zustand with a single store.

**Rationale:**

- Minimal boilerplate (no providers, reducers, or action creators)
- Excellent TypeScript support
- Single store simplifies state access and debugging
- No context provider wrappers needed

### ADR-5: System and E2E Tests Run Through the Cross-Platform Bridge

**Context:** Tauri's `tauri-driver` (the WebDriver proxy for E2E tests) only supports Linux (WebKitGTK) and Windows (Edge WebView2). On macOS it prints "not supported on this platform" and exits, because Apple provides no WKWebView driver — `safaridriver` only controls Safari the browser, not WKWebView instances embedded in apps ([tauri-apps/tauri#7068](https://github.com/tauri-apps/tauri/issues/7068), no upstream fix expected). The original suite was therefore a WebdriverIO/`tauri-driver` runner boxed into a Docker+Xvfb Linux container so that even macOS developers could run it — at the cost of testing the Linux build, never the native macOS app.

**Decision (current):** The system/E2E suite is the host-native **Python bridge harness** (`tests/system/`, run via `./scripts/test-system-py.sh`). It drives the app over a WebSocket **bridge** rather than a native WebView driver, so it launches and drives the **real per-platform build on macOS, Linux, and Windows** — no `tauri-driver`, no WKWebView driver, no Docker-in-the-loop for the app itself. Under epic #799 every WebdriverIO spec was ported to it; the WebdriverIO scaffold (`wdio.conf.js`, `tests/e2e/`, the `@wdio/*` devDependencies) was fully retired in #1027, and the unified suite now runs on **all three platforms in CI** — the nightly integration lane ([`system-integration.yml`](../.github/workflows/system-integration.yml)) carries Linux, macOS, and Windows legs (#804/#1649). macOS is no longer manual-only for integration testing: the built `.app` is launched and driven natively.

**What stays Linux-bound (and why):**

- **Docker fixtures.** The SSH/telnet/serial/agent fixtures in `tests/docker/` are Linux containers driven by a Linux Docker daemon. GitHub-hosted macOS/Windows runners have no usable Linux daemon (macOS ships no Docker; the Windows runner runs Windows, not Linux, containers), so the fixture-backed suites **self-skip** on those legs while the app-launch/UI suites run. Locally, Docker Desktop on macOS runs the containers in a Linux VM with no host networking, which is why the live SSH-tunnel cases skip on macOS (moving them onto the native sshd fixture is tracked in #4005; see [testing.md](testing.md#per-feature-walkthrough-triage-3695)).
- **The smoke test.** The one remaining `tauri-driver` consumer is `scripts/smoke-test.sh`; its W3C-WebDriver UI checks run on Linux/Windows and fall back to process/`osascript` checks on macOS. macOS-specific _rendering_ behaviour (WKWebView quirks) is still verified via [manual testing](testing.md#manual-testing).

**Trade-off:** The cross-platform app-behaviour suite is real on every OS, but Docker-fixture coverage and low-level rendering checks remain Linux-centric / manual on macOS. This is a documented, narrow gap rather than the former "all macOS integration testing is manual".

### ADR-6: Credential Storage (Evolved)

**Context:** SSH connections require authentication credentials. The original decision (Phase 1) was to prompt for passwords at connection time and never persist them. As the project matured, a credential storage system was implemented.

**Decision:** Provide three credential storage modes — master password encryption, the native OS keychain, and no storage (prompt-only). The user chooses their mode in Security settings.

**Rationale:**

- Master password mode provides strong, portable encryption (Argon2id + AES-256-GCM) that works identically on all platforms
- No-storage mode preserves the original Phase 1 behavior for users who prefer it
- Key-based authentication (recommended) doesn't require password storage regardless of mode
- Auto-lock timeout adds an additional security layer

**Amendment — OS keychain mode returned ([#956](https://github.com/armaxri/termiHub/issues/956), [#3433](https://github.com/armaxri/termiHub/issues/3433), [#3535](https://github.com/armaxri/termiHub/issues/3535)):**
An earlier OS keychain backend had been removed because it added no security over the master
password on macOS (the login keychain is silently unlocked for the session) while adding
platform-specific complexity. It was re-introduced as a third, opt-in mode over the maintained
`keyring` crate (macOS Keychain / Windows Credential Manager / Linux Secret Service):

- **Why it came back:** users expect saved passwords to live in the store their OS already manages
  (backed up, synced and administered with the rest of their secrets, no extra password to
  remember), and the `keyring` crate removed most of the per-platform code that made the first
  attempt costly. The security argument is unchanged — it is a convenience mode, not a stronger one;
  Master password remains the recommended mode where portability or an extra secret matters.
- **Trade-offs:** there is no in-app lock or auto-lock (the OS unlocks the store with the login
  session), and anyone with the unlocked session can read the entries through termiHub. Behaviour
  differs per OS (e.g. Secret Service needs a running keyring daemon), and the store is not
  enumerable, so migration relies on termiHub's own connection list.
- **OS-verification gate:** because termiHub reads its keychain entries without an OS prompt,
  exporting them (vault export, the credentials section of a backup) requires a fresh
  `OsUserVerifier` confirmation every time — Touch ID / login password on macOS, Windows Hello on
  Windows, the account password through a shipped polkit action on Linux. See
  [OS user verification and biometric unlock](#os-user-verification-and-biometric-unlock).
- **Known limitation:** the gate only works where the OS can verify the user. On Linux that
  requires the polkit action installed by the `.deb` / `.rpm` packages and a running polkit agent;
  AppImage and portable builds, and sessions without an agent, fail closed and cannot export from
  the keychain (switch to Master password storage to export). The gate protects **export only** —
  it does not stop another process running as the same user from reading the OS store directly.

**Trade-off:** Master password mode requires the user to remember a master password. If lost, stored credentials are unrecoverable. OS keychain mode trades an extra secret for the OS login session's protection and the export gate above.

### ADR-7: ConnectionType Trait and Registry

**Context:** The original `TerminalBackend` trait (ADR-3) lived in the desktop crate, and each connection type was implemented independently in both the desktop and agent, leading to deep duplication. The [Shared Rust Core concept](concepts/implemented/shared-rust-core.html) identified that both crates implement the same session lifecycle with the only difference being the transport layer. Additionally, adding a new connection type required frontend changes — adding a variant to the `ConnectionConfig` enum, writing a type-specific settings component, and updating connection type checks throughout the UI.

**Decision:** Define a `ConnectionType` async trait in `termihub-core` that all backends implement, paired with a `ConnectionTypeRegistry` for runtime discovery and a `SettingsSchema` system for dynamic UI form generation. Connection types declare their settings, capabilities, and lifecycle in core; both the desktop and agent register the same implementations from core at startup.

```mermaid
flowchart LR
    subgraph "Before: Duplicated + Hardcoded"
        D1["Desktop: TerminalBackend trait<br/>+ 5 implementations"]
        A1["Agent: independent<br/>5 implementations"]
        F1["Frontend: ConnectionConfig enum<br/>+ type-specific components"]
    end

    subgraph "After: Shared + Schema-Driven"
        CORE["Core: ConnectionType trait<br/>+ 6 implementations<br/>+ SettingsSchema"]
        D2["Desktop: thin registry wrapper"]
        A2["Agent: thin registry wrapper"]
        F2["Frontend: generic DynamicField<br/>+ ConnectionSettingsForm"]
    end

    D1 -.->|"~5000 LOC duplicated"| A1
    CORE --> D2
    CORE --> A2
    CORE --> F2
```

**Rationale:**

- **Single source of truth** — backend logic lives in one place; a bug fix in core fixes it for both desktop and agent
- **Zero-touch frontend** — new connection types are discovered via the registry and rendered via schemas; no frontend code changes needed
- **Capabilities-driven UI** — the frontend shows monitoring panels, file browser tabs, and resize handles based on the `Capabilities` struct, not hardcoded type checks
- **Feature-gated compilation** — each backend is behind a cargo feature flag (`local-shell`, `ssh`, `serial`, `telnet`, `docker`, `wsl`), so consumers only compile what they need
- **Factory pattern** — the registry creates fresh, unconnected instances via factory functions; connection state is isolated per session

**Trade-off:** The `ConnectionType` trait is async (`#[async_trait]`), which adds a small runtime cost. The trait is object-safe (`Box<dyn ConnectionType>`), requiring dynamic dispatch for method calls — acceptable given that terminal I/O throughput is not bottlenecked by dispatch overhead.

### ADR-8: Schema-Driven Connection Settings

**Context:** The original connection editor had hardcoded form components for each connection type (`SshSettingsForm`, `SerialSettingsForm`, etc.). Adding a new connection type required writing a new React component and wiring it into the editor with type checks. The generic `ConnectionConfig` (ADR-7) made the backend type-agnostic, but the frontend still needed to know how to render each type's settings.

**Decision:** Each `ConnectionType` declares a `SettingsSchema` — an ordered list of field groups, where each field specifies its type (`text`, `password`, `number`, `boolean`, `select`, `port`, `filePath`, `keyValueList`, `objectList`), label, default value, placeholder, validation rules, and conditional visibility. The frontend renders this schema with a generic `DynamicField` component.

**Rationale:**

- New connection types render automatically without any frontend changes
- Conditional visibility (`visibleWhen`) handles dependent fields (e.g., show "Key path" only when "Auth method" is "key")
- Supports environment variable expansion (`${VAR}`) and tilde expansion markers per field
  - **WSL is the deliberate exception:** its `startingDirectory`, `env`, and `initialCommand` fields advertise **no** expansion (`supports_*_expansion: false`) and are passed to the guest literally. `expand_config_value` resolves `~` / `${VAR}` against the **Windows host**, so host-side expansion would corrupt a Linux path (`~` → `C:\Users\…`). The WSL connect path never expands; the guest / `wsl --cd` / login shell resolve these values in the Linux namespace that actually contains them. See `docs/concepts/backlog/wsl-path-expansion-semantics.html` (#2360).
- The schema is serializable as JSON — enables remote agents to report their available types and schemas to the desktop
- Plugin-provided connection types (future) can declare schemas without shipping frontend code

**Trade-off:** Schema-driven forms are less flexible than custom components for highly specialized UIs. If a connection type needs truly custom UI (e.g., an interactive terminal preview), the schema system would need extension points.

### ADR-9: Generic ConnectionConfig

**Context:** The stored `ConnectionConfig` was originally a Rust enum with one variant per connection type and a TypeScript discriminated union mirroring it. Every new connection type required adding a variant to both the Rust enum and TypeScript union, updating serialization, and modifying all match/switch statements.

**Decision:** Replace the enum with a generic struct: `{type: string, config: Record<string, unknown>}` in TypeScript and `ConnectionConfig { type_id: String, settings: serde_json::Value }` in Rust. The `type` field identifies the connection type (matching a registry entry), and `config` holds the type-specific settings as an opaque JSON object.

**Rationale:**

- Adding a new connection type requires zero changes to the config format
- Existing connection files remain backward-compatible (migration reads old enum variants and converts to generic format)
- The settings JSON is validated against the `SettingsSchema` at connect time, not at storage time — this allows storing partially-configured connections
- External connection files and plugin-provided types work without schema changes

**Trade-off:** Loss of compile-time type safety for connection settings. The settings are `serde_json::Value` / `Record<string, unknown>` rather than strongly-typed structs. Validation happens at runtime via the schema, not at compile time.

### ADR-10: Per-Platform X Server Provisioning

**Context:** SSH X11 forwarding needs a local X server to render remote GUI apps (see [X Server Provisioning](#x-server-provisioning-ssh-x11-forwarding)). The three desktop platforms differ fundamentally: Linux almost always has a running X (or Wayland+XWayland) server; macOS needs XQuartz, which Apple does not ship and which cannot be embedded; Windows has no native X server at all and no first-class package manager we can assume. A single strategy ("bundle an X server", or "tell the user to install one") is wrong on at least two of the three, and silently downloading or installing software is a trust violation.

**Decision:** Provision **per platform**, behind one `XServerProvisioner` seam in `termihub-core` that the desktop implements:

- **Windows — install via winget (#1318).** Install VcXsrv on first use via winget (`marha.VcXsrv`) — or adopt a user-installed one — and run it as a managed process. termiHub owns the lifecycle but does not bundle or redistribute the binary; winget (or the user) fetches it from upstream.
- **macOS — detect / guide.** Detect XQuartz and offer an **explicit, consent-gated** install (`brew install --cask xquartz`, else a link). Never install silently; launch and wait for XQuartz on connect, cancellably.
- **Linux — native, guide-only.** Adopt the running server; never bundle or install. On failure, classify the environment into a specific, actionable hint (missing XWayland, sandbox socket, headless).

A first-time, install-backed Windows provision is gated on a connect-time consent prompt; the decision is persisted so later connects are silent. Adopted (user-run) servers are never terminated; only termiHub-spawned servers are stopped when idle.

**Rationale:**

- Matches each platform's reality and user expectations instead of forcing one model everywhere.
- Keeps core transport-agnostic — the provisioning policy and OS-specific flows live in `src-tauri`, registered via a trait, so core (and the agent) carry no X-server code.
- Consent + package-manager install + "adopt but never kill external servers" keeps the trust and resource-cleanup contracts explicit (no silent installs, no orphan processes).
- The per-platform decision, lifecycle, and consent gate are pure/injectable, so they are covered by host-agnostic unit tests; only the irreducible "a real window renders" step stays manual (per [ADR-5](#adr-5-system-and-e2e-tests-run-through-the-cross-platform-bridge); see the X11 matrix in [testing.md](testing.md#x11--gui-forwarding)).

**Trade-off:** Three code paths instead of one. The Windows path installs VcXsrv via **winget** and the macOS path installs XQuartz via **Homebrew** (#1318) — termiHub runs each as a separate process but does not host/redistribute them, so neither carries a redistribution obligation (the earlier GPL-3.0 pinned-artifact concern, #1076, was dropped with that approach). Full E2E rendering cannot be automated in CI, so the cross-platform release matrix is a documented human step.

### ADR-11: Per-Process Agent Connection Tracking (Multi-Host Model)

**Context:** The remote-agent update strategy epic (#1345, concept `docs/concepts/implemented/remote-agent-update-strategy.html`) needs an agent to answer "who else is connected?" so a desktop can update a shared agent without silently killing another desktop's sessions. The concept assumed **one shared agent process that knows all connected clients**. The code does not work that way: `AgentConnectionManager::connect_agent` (`src-tauri/src/terminal/agent_manager.rs`) opens a **russh exec channel per desktop** and runs `termihub-agent --stdio` (`RemoteAgentConfig::agent_exec_command`), so there is **one agent OS process per desktop→agent channel**, and that process's `AgentHandler`/`HandlerState` serves exactly one client. The `--listen` TCP mode (`agent/src/io/tcp.rs`) shares a `SessionManager` across connections but still accepts **one client at a time**. The layer of detached session **daemons** (`termihub-agent --daemon <id>`, unix socket / Windows named pipe) outlives the worker and replays a ring buffer on re-attach. This gap (SI-1, #1346) is the foundational risk for every cross-client feature in the epic.

> **Correction (#1574).** As originally written, this ADR claimed the session daemons were host-side state _shared across workers_, and built its rationale on it. That is **factually wrong**, verified at `1c554c6e`. The session daemons are shared across **time**, not across **workers**:
>
> | Original claim                     | Reality                                                                                                                                                    |
> | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
> | Daemons are shared across workers  | **No — they are per-session.** `daemon/transport.rs::session_endpoint` → `session-{session_id}.sock` (Windows: `\\.\pipe\termihub-session-{id}`)           |
> | A daemon can serve as a rendezvous | **No — single-attach with takeover.** `daemon/process.rs` clears `agent_writer` and aborts the previous reader on every `accept()`, evicting the incumbent |
> | A host-wide endpoint exists        | **No.** No host-wide endpoint existed before #1574                                                                                                         |
> | Every desktop has a daemon         | **No** — daemons exist only where sessions exist; a session-less desktop has none                                                                          |
>
> A restarted worker re-attaching to a surviving daemon is time-sharing. At any instant a daemon has exactly one attached worker, and a second connection hijacks the live session's I/O. The decision below still stands — per-process tracking remains the honest primitive — but the sentences supporting it have been corrected, and the deferred coordination work was **not implementable as described**, which is why it was never filed. See the amendment under ADR-11a.

Three options were prototyped against the real code:

- **(a) A new host-side coordinator/supervisor process** that all `--stdio` workers and daemons register with.
- **(b) Switch the desktop→agent transport to the existing `--listen` TCP shared server** (one agent, many clients).
- **(c) Build cross-client awareness on the already-shared persistent-daemon layer**, and keep a per-process registry of the one client each worker serves.

**Decision:** Adopt **(c)**. Each agent process owns a `ConnectionRegistry` (`agent/src/client_registry.rs`) that records its single connected client — `ConnectedClient { client_id, client, client_version, connected_since }` — populated from `initialize` (`handler/dispatch.rs::register_initialize`) and cleared on disconnect by the transport loops (`io/stdio.rs`, `io/tcp.rs`). Cross-client/cross-worker coordination for later epic phases (`list_connections`, coordinated update broadcast) will be built by **extending the existing daemon layer** to carry client identity, **not** by introducing a new coordinator process (a) or changing the transport (b). The registry is the within-process building block that ships now; it is shaped for many clients (add/remove/list/get) so the same API serves the `--listen` path and any future coordination layer. Reject (a) and (b).

**Rationale:**

- **Topology reality.** One `--stdio` process per desktop is fixed by the SSH-exec transport; a process genuinely knows one client, so per-process tracking is the honest primitive. The daemon **layer** is the only host-side substrate that already survives an agent binary swap on all three platforms, and the epic's deferred-update approach "leans entirely on" that property — so it is the natural coordination substrate. (As corrected above, the individual session daemons are _not_ themselves shared across workers; what #1574 reuses is the substrate — `DaemonListener`, the frame protocol, the per-user socket dir — not the session daemons.)
- **Security.** `--stdio` runs inside the existing authenticated SSH channel and opens no new socket. Option (b) would require a listening TCP port on every remote host plus its own authentication and port management — a real attack-surface regression over SSH-tunneled stdio.
- **Retry / streaming.** Daemons already persist across agent-worker restarts and replay their ring buffer on re-attach; extending them keeps cross-client visibility that survives an agent binary swap. A new coordinator (a) would have to re-implement that restart/streaming story from scratch.
- **Platform coverage.** The daemon layer already works on all three platforms (unix domain socket / Windows named pipe; Windows agent parity landed in #771), so (c) inherits the 3-platform matrix. A new long-lived coordinator (a) would need fresh cross-platform daemonization, and (b)'s single-client-at-a-time accept loop does not even deliver concurrent multi-client visibility without further rework.

**Trade-off:** The shipped registry does not yet give cross-agent visibility on its own — in `--stdio` it holds exactly one client — so the epic's `list_connections`/broadcast features still need the follow-up daemon-layer work chosen here. That is deliberate: SI-1 fixes the model and lands the queryable primitive; the coordination surface is built on top in later sub-issues. RPC methods, UI, and update logic are explicitly out of scope for #1346.

### ADR-11a: "Extending the daemon layer" admits a new daemon _role_ (host-wide registry)

**Context:** ADR-11 deferred cross-worker coordination to "extending the existing daemon layer" and rejected option (a), "a new host-side coordinator/supervisor process". When #1574 came to implement that deferred half, the two readings forked and **neither** satisfied the brief:

- Extending the **per-session** daemons cannot work. Visibility would become a function of _session topology_, not host topology: a desktop holding **zero sessions** has no daemon, so it is invisible and unreachable — and under SI-5 that is exactly the client an agent binary swap kills without warning. It would also silently redefine `agent.list_connections` from "connected clients" to "clients holding ≥1 live session", and would require reworking the attach contract that persistent-session re-attach depends on.
- A host-wide registry process reaches the goal but is, literally, ADR-11's rejected (a).

The deferred work was never filed precisely because ADR-11 assumed a shared substrate the per-session daemon layer does not provide (see the correction under ADR-11).

**Decision:** "Extending the daemon layer" is hereby read as admitting a **new daemon role on the existing substrate**. `termihub-agent --registry-daemon` is a host-wide registry that reuses `DaemonListener`, the existing `[type][length][payload]` frame protocol, the per-user `0o700` socket dir and `termihub_core::ipc`. Every worker registers its client with it, keyed to `initialize` and **never to sessions**, so a session-less desktop is visible and reachable.

This **is** ADR-11's option (a), adopted deliberately. ADR-11 rejected (a) for two reasons — _fresh cross-platform daemonization_ and _re-implementing the restart/streaming story from scratch_ — and **both are mitigated by reuse**: the registry inherits daemonization, the 3-platform matrix and the detached-spawn path from the substrate the session daemons already use. The rejection was written against such a process _existing_; reusing the substrate was not the option on the table. Option **(b) (`--listen` TCP) stays rejected** — its security objection is unchanged and binding.

**The three properties that constrain any implementation of this role:**

- **No new network socket.** UDS / Windows named pipe, current-user-only. A TCP port would be option (b).
- **Survives an agent binary swap.** Detached, exactly like the session daemons.
- **All three platforms**, inherited via `termihub_core::ipc`.

**Rationale:**

- **It is the only route that reaches the goal.** The session-less desktop is not an edge case; it is the motivating case for SI-5.
- **Reuse, not a new mechanism.** The registry is a _role_ — a different frame vocabulary on the same listener, dir and spawn path — so it adds no second daemonization story to maintain.
- **Optional by construction.** A missing or restarting registry is never fatal to a worker: registration is best-effort, the worker re-registers on reconnect, and a worker whose registry is unreachable still serves its own client and reports itself.

**Trade-off:** A second long-lived process shape now exists on a host. It is bounded deliberately: it is spawned on demand by whichever worker finds no registry running (the loser of a spawn race sees `AddrInUse` and exits), it exits on an idle timeout when no worker is attached, it holds only in-memory records, and it garbage-collects a worker by dropping its record when the connection drops. It stores nothing on disk and is safe to kill.

> **Consumed by #1351.** The registry's `broadcast` shipped with #1574 as substrate with no production caller. SI-5 (`agent.request_update`, protocol 0.4.0) is now that caller: it broadcasts `agent.update_pending` to every other client on the host and waits for them to disconnect before applying an update. It relies on exactly the property that ruled out the per-session reading above — registration keyed to `initialize`, so a **session-less** desktop is reachable — and on the registry being optional, since a host with no registry proceeds with the pre-#1351 un-notified update rather than blocking the update. The ack is the client's disconnect, which the registry already observes when a worker deregisters or its socket closes, so coordination needed **no new frame vocabulary**.

### ADR-12: Connection-Type-Agnostic Transfer Queue

**Context:** The FTP client epic (#1331, concept `docs/concepts/implemented/ftp-client.html`) needs a transfer queue with per-transfer progress, pause/resume/retry, and bounded concurrency. termiHub already had a transfer subsystem for SFTP — `src-tauri/src/files/transfer.rs` (#1245) — but it only offered one-shot cancellable up/downloads with no queue, concurrency limit, pause/resume, or panel UI. Two shapes were possible: (a) build an **FTP-specific** queue inside `core/src/backends/ftp/` (as the concept's skeleton sketched), or (b) **generalize the existing transfer subsystem** into a protocol-agnostic queue that FTP is the first consumer of.

**Decision:** Adopt **(b)**. The queue model, states (queued/active/paused/completed/failed-with-retry), concurrency gate, `REST`-based resume, and exponential-backoff retry live in the shared transfer module (now `core/src/files/transfer/`) and are driven by generic `transfer_pause`/`transfer_resume`/`transfer_cancel`/`transfer_retry` IPC commands and a single `transfer-progress` event stream, which the backend folds into the authoritative `transfers` projection region. (A `transfer_list` snapshot command once let the frontend reconcile rows against the registry; it was retired in #4785, and the registry no longer keeps a history of finished transfers, #4798.) FTP is wired in via `core/src/backends/ftp/transfer.rs`; the frontend panel (`src/components/TransferQueue/`) is likewise protocol-agnostic. The existing `TransferRegistry`/`CancellationToken` plumbing is **extended, never forked**.

**Rationale:**

- **No duplication.** SFTP transfers and any future protocol can adopt the same queue, panel, and commands rather than each re-implementing progress/pause/retry.
- **Backwards compatible.** The `transfer-progress` event only **added** fields (queue `state`, `speed`, `totalBytes`, ETA, retry attempt); existing SFTP progress and toasts are unaffected.
- **Prefer-libraries alignment.** Reuses `tokio_util::sync::CancellationToken` and the existing registry rather than introducing new channels.

**Trade-off:** The queue currently only has FTP wired as a producer; SFTP still uses its original one-shot path and is expected to migrate onto the shared model in a follow-up. The concept's original placement of the queue inside the FTP backend was rejected as a divergence and recorded in the concept sync ledger.

### ADR-13: Multi-Instance with a Spawn IPC Rendezvous

**Context:** The "Open in termiHub" shell integration (epic #1363, concept
[`shell-context-menu-integration.html`](concepts/implemented/shell-context-menu-integration.html)) must
route an OS context-menu click or a `termiHub spawn` CLI call into a session tab **in the
already-running window**, focusing it — or launch the app if none is running. termiHub is
**deliberately multi-instance**: `lib.rs` polls `connections.json` mtime and emits
`connections-changed` so several independently-launched windows stay in sync over the config file.
The obvious Tauri answer, `tauri-plugin-single-instance` (forward argv from a second launch to the
first, then exit), would collapse that model — it makes the second process a courier that dies, so
only one window can ever exist, changing the established sync behaviour.

**Decision:** Keep the app multi-instance and add a dedicated **spawn IPC rendezvous** as the
cross-process channel, rather than adopting single-instance. A `termiHub spawn …` invocation is
classified from raw argv **before** Tauri initialises, serialised to a `SpawnRequest`, and sent over
a **per-user** named pipe (`\\.\pipe\termihub-spawn-{username}`) or Unix domain socket
(`{runtime_dir}/termihub-spawn-{uid}.sock`) as newline-delimited JSON. A server started in
`tauri::Builder::setup()` receives it and re-emits a `spawn-request` event to the frontend. If no
instance answers, the spawning process **becomes** the running instance and self-handles the request
as a pending spawn. All three spawn sources (context menu, CLI, and a future `termihub://` deep link)
converge on this one path.

**Rationale:**

- **Preserves the existing sync model.** The `connections.json` file-watch that keeps multiple
  windows consistent is untouched; the spawn socket is an _additive_ rendezvous, not a replacement
  for how instances coordinate.
- **One code path, three sources.** Classifying argv pre-init and funnelling everything through
  `SpawnRequest` means the context menu, the CLI, and a later deep link share the same transport,
  resolution priority, and frontend consumer — the IPC layer was shaped to admit the deep link
  without reopening the design.
- **Cold start is free.** "Nobody listening → become the instance and self-handle" means a spawn
  that launches the app needs no special-casing; the queued request is drained once the UI is ready.
- **Per-user isolation.** Keying the pipe/socket on username/uid keeps concurrent users (and the
  parallel dev checkouts) from colliding on one endpoint.

**Trade-off:** A hand-rolled IPC endpoint and its lifecycle are more code than dropping in the
single-instance plugin, and registration writes **absolute exe paths** into system-global locations
— inherently at odds with portable mode. The mitigation is a launch-time `registeredExePath` vs
`current_exe()` comparison that raises a **reinstall banner** when a portable install moves, rather
than trying to keep the registrations location-independent. Full end-to-end verification (real
right-click → focus → tab, especially window focus under Wayland) cannot run in CI and stays a
documented manual step (see [testing.md](testing.md#manual-testing)).

### ADR-14: Backend Projection Regions as the Single Source of UI State (Strangler Migration)

**Context:** The frontend's `appStore.ts` Zustand store (ADR-4) was originally the **authoritative**
holder of UI state — panel layout, tabs, connections, agents, tunnels, transfers, sessions, and
more — with reducers mutating that state in the WebView and the Rust backend treated as a set of
side-effecting commands. This is a **dual-authority** design: the same logical state (e.g. "is this
session connected?", "which tunnels exist?") lived in two places that had to be kept in step by hand.
Three problems followed from it:

- **Reconnect / lifecycle correctness.** Session and agent lifecycle is fundamentally backend state
  (daemons, russh channels, auto-reconnect timers — see [ADR-11](#adr-11-per-process-agent-connection-tracking-multi-host-model)
  and [Session Reconnection](#session-reconnection)). Mirroring it in a frontend reducer meant the UI
  ran its own reconnect state machine that could drift from what the backend actually held, especially
  across a WebView reload or a prolonged connection drop.
- **Multi-window consistency.** termiHub is deliberately multi-instance/multi-window
  ([ADR-13](#adr-13-multi-instance-with-a-spawn-ipc-rendezvous)). With each window owning its own
  authoritative store, shared state (tunnels, sessions, connections) could not be kept consistent
  across windows without an ad-hoc broadcast for every field.
- **Stateless-UI goal.** The target end state is a **stateless UI**: the WebView renders from
  backend-held state and can be torn down and rebuilt (reload, crash, second window) with no loss of
  truth, because it never _was_ the truth. That is incompatible with reducers owning state.

**Decision:** Invert authority. **Backend per-region projections are the single source of truth**; the
frontend **renders from projections and routes every mutation back as an intent**. The mechanism
(#2149, `src-tauri/src/projection/`) is a transport-neutral substrate of server-authoritative,
per-region **versioned diff channels** with multi-subscriber fan-out:

- A domain implements `ProjectedStore` (`projection/region.rs`) — a pure `snapshot()` returning the
  render-ready view model for its region. The backend is the **single authoritative writer**: it
  applies an intent once, bumps the region version once, computes one RFC 6902 diff, and fans that one
  diff out to every current subscriber. Each region carries its **own** `Mutex<RegionState>`
  (`projection/mod.rs`), so writes to a region serialize through that region's lock.
- Regions are either **shared** (`"<domain>"`, e.g. `session-lifecycle`, `tunnels`, `connections`) or
  **client-scoped** (`"<domain>@<clientId>"`, e.g. `layout@client-7`); the `@client` suffix is the
  only structural difference. Infrastructure domains are shared so two windows see the same state.
- The frontend caches `{ version, view }` per region in that domain's bridge (`src/store/*Bridge.ts`),
  driven by a `ProjectionClient` (`src/services/transport/ProjectionClient.ts`) that applies ordered diffs, detects
  gaps (`baseVersion !== version`) and re-baselines via `resync`. An **optimistic overlay** (#2533)
  lets a dispatching client apply its own intent to its local view synchronously; the fold is
  version-gated and dropped once the authoritative diff for that version arrives, so there is no
  double-apply and no drift.
- The `connections` region has **no intents** (#2831): the persist commands are its single writer.
  Each command writes `connections.json` and folds the disk view into the region inside the `commit`
  choke point (`commands/connection.rs`), under one lock and whatever the outcome, so a failed or
  partially-applied write still leaves the region equal to disk. For instant feedback the connections
  bridge layers a client-local overlay (`persistWithOverlay`) whose lifecycle follows the persist
  result: once it settles, `ProjectionClient.catchUp()` brings the cache up to the backend's version
  and the overlay is dropped. No compensating write is ever needed. An add previews its row under a
  client-generated id that `save_connection` replaces with the folder + name id; the command echoes
  the pair in the region's `savedAs` map (`optimistic id → persisted id`) in the same fold as the
  saved row, so the overlay yields to that row whichever of the diff and the reply lands first (#3961).

Each domain was migrated behind flags via a **per-domain strangler-fig sequence**, landing beside the
~206 existing typed commands and ~36 events rather than replacing them wholesale:

1. **Shadow** — stand up the backend store + region and register it. Not authoritative; the UI still
   renders from `appStore`; zero `src/` behaviour change.
2. **Render cut** — mirror the appStore slice into the region and render from the projection behind a
   **deep-equal faithful-mirror gate** with appStore fallback; the render flag ships on by default once
   parity holds.
3. **Mutation cut** — route the UI's actions to `<domain>.*` intents, flag on by default, keeping the
   local reducers as an **instant-revert fallback**. Cuts flip on the strength of cut-vs-local parity
   tests plus that instant revert — no per-domain manual GUI gate.
4. **Reducer removal** — delete the now-dead local reducers, after the parity/soak window.

**Status: complete.** Every UI domain has been inverted onto its own region + `<domain>.*` intents
and drives the live UI. The shared regions are seeded at boot by `boot::seed_projection_regions`
(`src-tauri/src/boot/mod.rs`) plus `plugin_sandbox_projection::seed`: `tunnels` (the Phase-2
pilot, #2150), `services` (file servers, #6028, changed by commands instead of intents),
`session-lifecycle` (#2152), `system-monitors` (#2224), `agents` and `connections` (#2283),
`settings` (#2227), `transfers` (#2229), and the **read-only** `plugin-sandbox` region (#4188, no
intents — it reports each native plugin's OS-sandbox state). The client-scoped regions —
`layout@<clientId>` (#2151), `restore-cohort@<clientId>` (#2206), `file-browser@<clientId>`,
`broadcast@<clientId>` and `workflow-run@<clientId>` (#2206/#2152) — are created on first subscribe.
(The test-bridge build also seeds a `diag.counter` diagnostic region.) This region list is
checked against the code by `scripts/internal/check-adr14-regions.mjs` (#4586). With the sessions/agents
inversion complete, the **frontend client-side reconnect engine was deleted** (#2558) — session and
agent reconnection is driven entirely by the backend redrive
(`session_projection::redrive`, #2283; automation-proven, #2553). Layout is fully inverted too: the layout region is the only writer
of the panel tree and the appStore `rootPanel`/`tabGroups` mirror fields were removed (#2562). The
projections are no longer optional shadows: they are the authority the UI reads and writes through;
`appStore` keeps only UI-local state and the per-region mirror caches.

**Rationale:**

- **Single authority.** The dual-authority drift class is eliminated: there is exactly one writer per
  region, and the UI cannot hold a state the backend disagrees with.
- **Reconnect / multi-window correctness.** Lifecycle truth lives where the daemons and transports
  already are; a shared region projects one change to every subscribing window, and a WebView reload
  re-subscribes and re-baselines instead of losing state.
- **Testable projections.** The substrate is transport-neutral (no Tauri dependency in
  `projection/`), so the whole loop — subscribe → snapshot, intent → diff fan-out, gap → resync — is
  exercised in-memory; each domain also carries `*_projection/projection_tests.rs` and frontend
  `*.projection.test.*` parity tests.
- **Strangler safety.** Landing beside the existing commands/events, behind faithful-mirror gates with
  instant-revert fallbacks, kept every cut individually revertible and low-blast-radius rather than a
  single big-bang rewrite.

**Trade-off:**

- **Per-region write serialization.** Every mutation to a region takes that region's `Mutex` to bump
  the version and compute the diff; a hot region serializes its writers behind that lock.
- **Projection latency.** A mutation is a round-trip (intent → apply → diff → fan-out) rather than a
  synchronous local reducer write. The optimistic overlay (#2533) hides this on the dispatching
  client's own view, but the authoritative update is still asynchronous.
- **Region plumbing.** Each domain now carries a backend region module, an intent vocabulary, a
  frontend cache binding, and parity tests — more moving parts than a single in-WebView reducer, and
  every new shared projection domain registers in `boot::seed_projection_regions`.

---

### ADR-15: Native Plugin ABI Frozen at 1.0 with Major/Minor Compatibility

> **Amended by ADR-19 (2026-10-08, #4189).** This ADR was written while native plugins were
> `dlopen`ed into the termiHub process. Since ADR-19 they load only inside a sandboxed
> `termihub-plugin-runner` helper process; the ABI, its version gate and the toolchain rule below
> are unchanged and are now enforced by the runner's loader. Where the text below says
> "in-process", read it as the historical reason for a decision, not as the current loading model.

**Context:** Native terminal-backend plugins are `cdylib`s loaded (at the time, in-process) through
the hand-rolled `#[repr(C)]` ABI in `termihub-plugin-api`. Before the 0.1 release that ABI was a single
`u32` counter checked by **exact equality** and bumped on every layout change (it reached `4` via
issues #2018, #2024 and #2030), while the manifest carried a second, independent `apiVersion` (`"1.0"`) that
never moved (audit findings PLG-001/002/003). An auto-updating host on an exact-match ABI orphans
every installed native plugin on any ABI-touching update, and the manifest gate — the one that feeds
the graceful "incompatible, auto-disabled" path — could not see that skew at all.

**Decision** (maintainer, 2026-09-26, #3367):

- The ABI is `major.minor`, **frozen at 1.0**. A host at `H.h` loads a plugin at `P.p` iff `P == H`
  and `p <= h`; anything else is refused with a typed error naming both versions.
- Minors are **append-only**. Host-owned tables and host-allocated structs may grow by appending
  (the capability bridge moved behind a host-owned `PluginHostBridgeVTable` for exactly this); new
  plugin-provided behavior arrives as optional exported symbols resolved only when the plugin's
  minor supports it; new enum variants are downgraded for older-minor plugins
  (`PluginStatus::for_peer`). By-value and plugin-owned structs are frozen for the whole major.
  `plugin-api/tests/abi_layout.rs` pins the 1.0 layout so a break fails CI.
- **One authoritative version**: the ABI the library exports (packed `u32`, `major << 16 | minor`).
  The manifest `apiVersion` is a checked mirror — canonical `major.minor`, gated with the same rule,
  and required to equal the library's ABI at load (`ManifestAbiMismatch`); `PluginInfo` must repeat
  the exported value (`InconsistentAbi`).
- The SDK crate stays **internal for 0.1** (`publish = false`); publishing it is a later decision.

**Consequences:**

- Plugins keep loading across the whole 1.x line; honest ABI skew surfaces through the manifest
  gate as the graceful _Incompatible_ state, and a package whose manifest lies is refused at load.
- The planned additions — a toolchain record in `PluginInfo` (PLG-013) and host context for backends
  (PLG-014) — landed as the first **minor**, ABI 1.1 (below), not as a breaking bump.
- A breaking change now costs a major bump that orphans every plugin, so it is a deliberate
  maintainer decision rather than a routine counter increment.

**Amendment — ABI 1.1: toolchain record and host context** (#3576, PLG-013/PLG-014):

- **Strictly append-only.** `PluginInfo` gains `rustc` + `panic_strategy` after `api_version`;
  `PluginSessionConfig` gains a `host_context` pointer after `settings_json`. Both are host-allocated
  and reached by pointer, so a 1.0 plugin writes/reads only its unchanged prefix. The host reads the
  toolchain fields and builds a context only when the plugin's ABI `supports(1.1)`.
  `abi_layout.rs` pins the new offsets; `abi_minor_compat.rs` drives the 1.1 host types with a
  1.0-shaped plugin, and `core/tests/plugin_abi_1_1.rs` does the same across a real `dlopen` (the
  runner's loader for the toolchain gate, the host and its sandboxed runner for the context).
- **Toolchain rule: exact match, fail closed.** A plugin at 1.1+ loads only if its rustc (release
  **and** commit hash) and panic strategy equal the host's own record. Layouts are `#[repr(C)]` and
  toolchain-independent, but the host's panic containment (a `panic = "abort"` plugin turns any panic
  into a host abort) and the SDK's FFI assumptions are validated only against the one compiler CI
  pins (`.github/rust-version`) — so "same minor" would be a claim the test suite does not back,
  while an exact match is cheap to satisfy (`package-plugin --toolchain release`). An unknown or
  malformed record on either side refuses. Both halves are captured by the SDK itself (a build script
  runs the compiler's `rustc -vV`; `cfg!(panic)`), so authors cannot forget them.
- **ABI 1.0 plugins: refused unless explicitly accepted.** A 1.0 plugin cannot prove its toolchain.
  Warn-and-allow was rejected: native plugins then ran in-process (since ADR-19 they run in a
  sandboxed helper, where a toolchain fault still ends every session of the plugin), and under the
  ventilator-grade bar an
  unverifiable reliability risk must be an informed, recorded decision, not a log line. Refusing
  outright was rejected too, since it would break the append-only promise. So a 1.0 plugin loads —
  and then behaves exactly as under 1.0 (no context, no data directory) — only when its **hash-bound
  trust acknowledgment** (SEC-002/PLG-006) records `unverifiedToolchainAccepted`, which the native
  plugin settings row asks for explicitly with a warning. A plain acknowledgment, including every one
  recorded before 1.1, does not carry it (fail closed); since 1.0 never shipped in a release, no
  installed base is affected.
- **Host context.** App version; a per-plugin data directory `<plugins>/.data/<id>` the host creates
  (user-only permissions, symlink- and traversal-refusing, kept across updates, removed on
  uninstall); a host-refcounted services handle whose `log` callback is panic-contained, reads at
  most 8 KiB, strips control characters and tags the line with the **manifest** id under the
  `plugin` target (so it lands in the Log Viewer and cannot be spoofed); and a sticky cancellation
  flag set on session disconnect/drop (before `close`) and on plugin unload/disable. Settings are
  not duplicated — they remain `settings_json` (PLG-008).

**Amendment — the 0.1 capability ceiling: plugin backends are terminal-only** (maintainer,
2026-09-27, #3719, PLG-004/PLG-005):

- **Decision.** A plugin connection type offers an interactive terminal (input, output, resize) and
  nothing else in 0.1: no file browser, no monitoring, no graphical/remote-desktop surface, no
  auto-reconnect, no background sessions, no tunneling, and no hosting on a remote agent (agents do
  not run a `PluginHost`).
- **Enforced by the host, not trusted from the plugin.** `PluginConnectionType::capabilities()`
  (`core/src/plugin/connection.rs`) hard-codes `terminal` + `resize` and every other flag off, and
  `monitoring()` / `file_browser()` / `graphical()` return `None`. The desktop derives every
  surface from the registry capabilities — the sidebar file browser from `fileBrowser`, the
  status-bar monitoring from `monitoring`, tunnels from `tunneling` — and resilient reconnect only
  from direct SSH (`autoReconnect`) or agent-hosted tabs (`isResilientReconnectTab`), so a plugin tab
  is never offered them, even with an `autoReconnect: true` field of its own. Pinned by
  `core/tests/plugin_package_load.rs` (capabilities of the _packaged_ artifact) and
  `src/store/appStore.autoReconnect.test.ts` (plugin tabs are never resilient).
- **Rationale.** The ABI is now frozen for the whole 1.x line (above), so every surface added to it
  is permanent. File browsing, monitoring and graphical sessions each carry a large, stateful
  contract (paths and transfers, polling and units, framebuffers and input) that would have to be
  designed, frozen and security-reviewed before 0.1 with no plugin yet asking for it. Reconnect for
  a native backend (in-process at the time, a sandboxed runner since ADR-19) additionally needs a
  defined re-create/resume protocol and
  cancellation semantics under the ventilator-grade bar. Shipping terminal-only keeps the frozen
  surface to the one contract that is exercised end to end today.
- **How it grows.** Append-only, opt-in, per surface: a later minor adds a host-owned capability
  table — e.g. `PluginFileBrowserVTable`, `PluginMonitoringVTable` — resolved through an optional
  exported symbol only when the plugin's ABI `supports(1.x)` and the symbol is present. The host
  then sets the matching `Capabilities` flag for that plugin's type only. Plugins that do not export
  a table, including every plugin built before it existed, keep loading unchanged with the
  terminal-only ceiling, so no existing plugin breaks.
- **Dogfooding (PLG-005).** The coverage that stands in for a first-party plugin is the per-OS
  package-then-load lane (`.github/workflows/plugin-packaging.yml`, #3508): on ubuntu, windows and
  macOS it builds `examples/plugins/echo-backend` with the real packer, installs the
  `.termihub-plugin` through `PluginManager`, satisfies the hash-bound trust gate, loads it
  through the real `PluginHost` (in the sandboxed runner since ADR-19), asserts the terminal-only capabilities, connects, echoes I/O,
  disconnects and unloads (`core/tests/plugin_package_load.rs`); a merge job repeats this on
  Linux with the combined multi-platform package. `core/tests/plugin_abi_1_1.rs` covers toolchain enforcement,
  the host context and 1.0 compatibility across a real `dlopen`, and
  `core/tests/plugin_host_roundtrip.rs` the loader's ABI gates on an unpackaged library. **Moving a first-party built-in
  backend onto the ABI is deferred together with the ceiling:** the built-ins worth porting (SSH, local
  shell) rely on the file browser, monitoring and reconnect the ceiling excludes, so porting one now
  would regress it; that becomes worthwhile once the capability tables above exist.

### ADR-16: Local-Only Diagnosability — No Telemetry, No Phone-Home Crash Reporting

**Context:** A bundled desktop app has nowhere for a crash to go: before OBS-002 a panic left
nothing in `termihub.log`, and even afterwards crash data was not surfaced to the user or easy to
attach to a bug report (audit OBS-010). The usual answer — a crash-reporting SDK that uploads
minidumps or events — is incompatible with a tool that holds SSH credentials, hostnames and
terminal sessions for people who expect nothing to leave their machine.

**Decision** (maintainer, 2026-09-26, #3571):

- **No network telemetry of any kind.** termiHub never uploads crash reports, logs, usage data or
  analytics. The only network call it makes on its own is the update check (see the README
  privacy note), which can be turned off. Plugin discovery (ADR-17) fetches its index only when
  the user asks.
- **Crashes are diagnosable fully offline.** The desktop panic hook (`src-tauri/src/utils/panic_hook.rs`)
  and the agent panic hook (`agent/src/panic_hook.rs`) log the panic and write one small text report
  per crash into a `crash-reports/` folder next to the app's log (desktop: the platform log dir,
  e.g. `~/Library/Logs/com.termihub.app/crash-reports/`, or `$TERMIHUB_LOG_DIR` when set, as the
  system-test harness does; agent: `<config-dir>/logs/crash-reports/` on the agent's own host). The folder is bounded by count (10) and age (30 days).
- **What a report captures:** app name, version, OS / family / architecture, UTC time, thread,
  source location, the panic message (capped at 4 KiB) and a backtrace (capped at 64 KiB).
- **What it never captures:** terminal session content or transcripts, scrollback, connection or
  workspace configs, the credential store. Every report — and every file in an export — goes
  through the shared `termihub_core::diagnostics::redact::Redactor`, which masks credentials,
  keys and tokens, hostnames, IP addresses, MAC addresses, usernames and home-directory paths,
  biased toward over-redaction.
- **Every other way out uses the same pass** (#7017). Log Viewer Copy entry / Copy all / Save
  logs, the build-info block's **Copy build info**, the crash report viewer's **Copy**, the crash
  screens' Copy error details and the prefilled issue form call the `redact_diagnostic_text`
  command (`redactForExport` in `src/utils/exportRedaction.ts`) after the frontend secret layer.
  When it fails nothing is copied, saved or opened. All of them, and the export and Report a
  problem dialogs, say what is masked with the one shared `MASKED_IDENTIFIERS_NOTE` sentence.
- **Report a problem is the hub** (#7020). It shows the one build-info block (version, build,
  build date, branch, OS: `buildInfoRows` in `src/services/helpLinks.ts`, also on About and
  Settings → Updates) that the issue form is prefilled with, runs Export diagnostics from inside
  the report and returns to it with the saved zip named and **Show in folder**, then opens the
  issue form. The export dialog previews any bundle entry's redacted text
  (`preview_diagnostics_entry`, the same `redacted_entry_text` the zip writer uses), and
  Settings → General → Diagnostics lists past local crash reports (`list_crash_reports`).
- **The issue form is a GitHub issue form** (#7214). `.github/ISSUE_TEMPLATE/` holds
  `bug_report.yml` (what happened, expected, steps, environment) and `feature_request.yml`.
  `config.yml` disables blank issues and routes security reports to the private advisory flow
  (`/security/advisories/new`, as `SECURITY.md` asks). Because blank issues are off, a `?body=`
  prefill would be dropped, so Report a problem opens
  `issues/new?template=bug_report.yml&environment=…` (`bugReportUrl` in
  `src/services/helpLinks.ts`): only the redacted build-info block is prefilled, by field id.
  Renaming the form or its `environment` id breaks the prefill; `helpLinks.test.ts` reads the
  template to pin both.
- **The user decides what leaves the machine.** On the next start after a crash, a non-blocking
  bottom banner (the shared `BottomBanner`, which outranks every other bottom banner) says a crash
  report was saved locally and nothing was sent. Its actions are **Don't show again** (persists
  `showCrashReportNotice: false`, re-enabled in Settings → General), **Close** and **View report**
  (#5558, #5638). Any action marks the report as seen, so the notice appears once per crash.
  Exporting is not offered on the banner: it lives in the report viewer, where the user has seen
  what they would export. **Export diagnostics** (settings menu, or Settings → General →
  Diagnostics) shows the exact file list first, then writes a redacted zip (logs, crash reports,
  version/platform info) only to a path the user picks in the save dialog.
- **Remote agent reports are pulled only on request, only from connected agents** (#3574). When
  the Export Diagnostics dialog opens, the desktop asks each **already-connected** agent for its
  crash reports over the existing connection (`agent.crash_reports.list` / `.read`, see
  `docs/remote-protocol.md`); it never opens a connection for this and contacts no other host. The
  preview lists each agent's reports with an include checkbox. The agent serves only names from
  its own crash-report directory (no path parameter), capped at 10 reports and 160 KiB each; the
  desktop validates the names again before using them as zip paths
  (`agents/<agent id>/crash-reports/<name>`), re-applies the per-report cap plus a 1 MiB total
  cap, and **redacts every report again** with its own redactor before writing it. An agent that
  predates the RPC answers "method not found" and is skipped with a note in the preview; reports
  that were selected but could not be fetched are listed in `agents/skipped.txt`.
- **Remote agent log files, the same way** (#4519). The dialog also lists each connected agent's
  own log files (`agent.logs.list` / `.read`, protocol 0.32.0) with one include checkbox per agent.
  The agent serves only plain names of its own log family from its fixed log directory, at most
  40 files, **redacts** each read (logs, unlike crash reports, are not redacted when written) and
  returns at most the newest 256 KiB of a file; the desktop validates the names again, writes them
  to `agents/<agent id>/logs/<name>`, re-applies the per-file cap plus a 4 MiB total cap, and
  redacts again. Unfetchable selections are listed in `agents/skipped-logs.txt`.
- **"Agent crashed since it was last connected" notice** (#3593). After an agent connects or
  reconnects, the desktop calls `agent.crash_reports.list` **once** over that same connection,
  spawned off the connect path (never delays or fails it), bounded by a 10 s timeout, and skipped
  when the user opted out (`showCrashReportNotice`) or the agent predates the RPC. The newest seen
  report name per agent id lives in `agent-crash-reports-seen.json` in the config dir (versioned,
  deliberately **not** a backup section: it is a per-machine "already shown" cursor, and losing it
  only re-baselines). The **first** check of an agent records its existing reports as seen without
  a notice, so old reports never spam; later ones raise one dismissible notice per agent until the
  user acts on it. **View Report** reads it via `agent.crash_reports.read`, capped and redacted
  again locally (`src-tauri/src/utils/agent_crash_notice.rs`).

**Consequences:**

- Crash analysis depends on users choosing to attach a bundle — there is no fleet-wide crash
  signal. That trade-off is intentional.
- Redaction is pattern-based, so it can mask harmless text (e.g. a dotted identifier that looks
  like a host name); the tests in `core/src/diagnostics/redact_tests.rs` pin what must be masked
  and what must stay readable.

### ADR-17: Plugin Discovery via a Curated, Checksum-Carrying Index over HTTPS

**Context:** Plugins could only be installed from a local file (audit PROD-048). Users need an
in-app way to find plugins, but termiHub loads native code (in-process at the time; in a sandboxed
helper since ADR-19), so discovery must not
become a new way to install or trust something the user did not review. The webview's CSP
forbids it from fetching remote content, so any network access has to happen in the backend.

**Decision** (#3715):

- **A curated index, not a store.** `plugins/index.json` in this repository lists plugins (id,
  name, description, author, version, `minHostAbi`, native flag, toolchain record, and one or
  more packages, each with its platform triples, HTTPS URL and SHA-256). The default index URL is
  that file on the stable `main` branch
  (`https://raw.githubusercontent.com/armaxri/termiHub/main/plugins/index.json`), so a listing
  only changes through a reviewed PR. It ships **empty**: nothing third-party is suggested by
  default. The URL is a setting (`pluginIndexUrl`, https only) for users who run their own index, folded
  under "Use a different plugin index".
- **Backend-only, bounded fetching.** `src-tauri/src/commands/plugin_fetch.rs` is the one client
  for every plugin network call (this and the PROD-051 update check): HTTPS only (validated before
  the request, `https_only` client), at most 3 redirects and only to HTTPS, no credentials in
  URLs, no cookies or auth headers, connect and overall timeouts, and hard size caps (index 1 MiB,
  package 50 MB) enforced by `Content-Length` and again while streaming. Nothing is fetched until
  the user clicks **Browse…** under Settings ▸ Plugins ▸ Add a plugin.
- **Checksum before parse.** A package is streamed into a private temp file (`0600` in a `0700`
  cache directory on Unix) while it is hashed; only a file whose SHA-256 equals the index entry's
  is kept. Only then is it opened: package validation, then the id and version must equal the
  entry's. The URL and checksum always come from a fresh **backend** fetch of the index, never
  from the webview. A user-pasted URL must come with the expected SHA-256.
- **The unchanged install pipeline decides.** The verified file goes through the same install
  dialog as **Install from file…**: package signature and publisher trust, the per-plugin native
  trust acknowledgement (#3296), ABI / toolchain / platform checks (#3508, #3582) and the
  downgrade / signer-change confirmations (#3383, #3490). Discovery never installs, enables or
  trusts anything by itself.
- **The index is signed (#3716).** A detached Ed25519 signature, `index.json.sig` next to the
  index, covers `b"termihub-plugin-index-v1\0" || SHA-256(index bytes)` — the agent-update
  scheme (#3213) and PEM key format with a **separate key**, compiled into the desktop from
  `plugins/keys/index-signing.pub.pem` (`core/src/plugin/index_signature.rs`). The backend
  fetches `<url>.sig` (1 KiB cap, same HTTPS client) and checks it over the exact bytes
  **before** parsing the index, for Browse and again for every download:

  | Index                                      | Missing `.sig`        | Present, verifies | Present, does not verify |
  | ------------------------------------------ | --------------------- | ----------------- | ------------------------ |
  | Default, release build                     | rejected              | **Verified**      | rejected                 |
  | Default, dev/branch build                  | accepted as Unsigned  | **Verified**      | rejected                 |
  | Custom `pluginIndexUrl`                    | accepted as Unsigned  | **Verified**      | rejected                 |
  | Any, while the key file is the placeholder | Signature not checked | not checked       | not checked              |

  Browse shows the outcome: "Signature verified", an "Unsigned index" warning, or "Signature not
  checked". A custom index is the user's choice of trust, so it may be unsigned — but a
  signature that is present must come from the termiHub key (a bad signature is never
  downgraded to "unsigned"). Dev builds mirror the agent-update rule (#3213): they tolerate a
  missing signature, because the default index on `main` may not yet carry a signature for a
  key that only just landed on `develop`.

- **Placeholder behaviour deliberately differs from the agent key.** The agent-update key fails
  closed while it is a placeholder; the index key degrades to "Signature not checked" instead,
  so Browse keeps working before the maintainer runs
  `scripts/internal/setup-plugin-index-signing-key.sh`. That trade-off is acceptable because the
  index is a discovery aid, not a trust anchor: what a package may do is still decided by its
  own signature and the user's explicit acknowledgement, which no index can bypass.
- **Signing.** The setup script generates the keypair, signs the current index, writes the public
  key and stores the private key only as the `PLUGIN_INDEX_SIGNING_KEY` secret. The **Plugin
  Index Signature** workflow then verifies the committed signature on every change under
  `plugins/`, and on a stale signature produces a fresh one with the secret (job summary and
  artifact) and fails until it is committed in the same PR. It is a no-op while the key is the
  placeholder. CI does not commit the signature itself: `main` and `develop` require PRs.

**Consequences:**

- Once the signing key is configured, someone who can change the served default index (a
  compromised hosting or CDN) cannot list a package without also holding the signing key; the
  desktop rejects the index. Changing the index still goes through a reviewed PR that carries
  the CI-produced signature. Before the key is
  configured the v0.1 gap remains (a changed index could list a malicious package with a
  matching checksum, which would still reach the user as an unsigned or unknown-publisher
  package behind the trust banner and the native-trust acknowledgement).
- Every change to `plugins/index.json` needs a fresh `plugins/index.json.sig` in the same PR;
  the workflow produces it, but someone has to commit it.
- An index entry's `author` is display text; the package signature, not the index, identifies
  the publisher.
- A custom index URL is the user's choice of trust. Because the client runs on the user's own
  machine, server-side SSRF concerns do not apply, and the size, timeout and redirect limits
  bound what a hostile index can make the app do.

### ADR-18: Compiled-In First-Party Plugin Publisher Trust Anchor

**Status:** Accepted (#3980) — mechanism live; activates when the maintainer runs the key setup

**Context:** Since #2796 the plugin host re-checks at load that a signed plugin's key is in the
publisher trust store and that its backend still matches the digest recorded at install. Both
files (`trust-store.json`, `plugin-state.json`) are ordinary app-data files. With no bundled key,
every trusted publisher is a trust-on-first-use (TOFU) user pin, so an attacker who can write the
app-data directory can pin their own key and rewrite the install record. Only a key compiled
into the binary gives a root a local filesystem attacker cannot forge.

**Decision:** Embed the first-party publisher key the same way as the agent-update (#3213) and
plugin-index (#3716) keys — a **separate** Ed25519 key in PEM SubjectPublicKeyInfo form,
`plugins/keys/first-party-publisher.pub.pem`, compiled in via `include_str!` and parsed once into
`BUNDLED_PUBLISHERS` (`core/src/plugin/trust_store.rs`):

- Each key block becomes a `bundled` publisher whose `keyId` is the `sha256:` fingerprint of the
  raw key — exactly what package signatures carry. It is seeded on every load, so a first-party
  plugin verifies as **Verified** with no user pin.
- It cannot be revoked, a `trust-store.json` entry claiming its id is ignored (the compiled-in
  key wins), and pinning a different key under its id is refused (`BundledKeyConflict`).
- The private half exists only as the `FIRST_PARTY_PLUGIN_SIGNING_KEY` GitHub Actions secret
  (a `termihub-plugin-keygen` key file). The **Plugin Packaging** workflow signs the
  multi-platform first-party package with it, after checking the secret's key id is one of the
  compiled-in keys.
- More than one block is accepted, for a rotation overlap.

**Placeholder:** until `scripts/internal/setup-plugin-publisher-key.sh` runs, the committed file
is a marked placeholder with no key block. `BUNDLED_PUBLISHERS` is then empty and behaviour is
exactly the pre-#3980 TOFU posture. The host logs that no first-party key is compiled in, and
the packaging workflow leaves the package unsigned with a notice. Unlike the agent-update key,
the placeholder does not fail closed: the bundled anchor only _adds_ trust, and every package
still passes its own signature and acknowledgement gates.

**Consequences:**

- Once configured, rewriting app data can no longer remove or replace first-party trust, and
  official plugins never regress to an unknown-publisher prompt.
- Third-party publishers are unchanged: they remain TOFU pins, with the #2796 limitation that a
  filesystem attacker can forge a pin for _their_ key.
- Losing or leaking the private key needs a new key and new desktop builds (`--force`); plugins
  signed with the old key then verify as first-party only in desktops that still carry it.

### ADR-19: Native plugins run out of process in an OS sandbox

**Status:** Accepted (2026-10-08, #4189) — closes audit finding SEC-002; tracker #3769

**Context:** Until this decision a native plugin backend (a `cdylib` speaking the frozen 1.x C ABI
of ADR-15) was `dlopen`ed into the main termiHub process. Once loaded it could read the decrypted
credential vault from memory, use `SSH_AUTH_SOCK`, read `~/.ssh`, open any socket and tamper with
every live session; the permission model and the capability bridge only mediated what a
_cooperating_ plugin routed through them (audit SEC-002, "inverted trust model"). For 0.1 the risk
was contained by policy only: native plugins default-off, a hash-bound trust acknowledgement
(#3296) and a terminal-only ceiling (PLG-004). The maintainer decided on 2026-09-25 that a real OS
sandbox is a pre-v1.0 requirement and approved the concept
([`plugin-os-sandbox.html`](concepts/implemented/plugin-os-sandbox.html)) as designed on 2026-10-06.

**Decision:**

- **One sandboxed helper process per plugin, and no other way to load one.** A small dedicated
  sidecar, `termihub-plugin-runner` (`plugin-runner/`), loads the unchanged plugin library inside
  itself and serves the 1.x ABI over a framed IPC channel (an inherited socket pair on Unix, a
  private named pipe on Windows). The host no longer `dlopen`s any native plugin: the in-process
  load path and the debug-build developer flag that kept it reachable were removed (#4189). There is
  no user-facing "run unsandboxed" switch. Per-session and per-publisher helpers were rejected
  (process count and changed ABI semantics; a shared, union-of-permissions profile).
- **Structural, not conventional (#4373, audit 2026-10 ARCH2-004).** The runner crate's library is
  shared by the host and the runner, so "the host never loads a plugin" is enforced by the build:
  everything that maps a library and calls into it (`loader::load_plugin_library`,
  `PreparedLibrary::load`, `PluginLibrary`) and the process self-confinement (`sandbox::apply` and
  the landlock / seccomp layer) compile only with the crate's `runner` feature. It is on by default
  for the runner binary (`required-features`); `termihub-core` depends on the library with
  `default-features = false` and no longer depends on `libloading` at all, so an in-process load
  from core or the desktop is a compile error. Only test code turns the feature on, through core's
  `[dev-dependencies]` (the in-process ABI baseline and the loader round-trip tests).
  `scripts/internal/check-crate-policy.mjs` fails CI if any first-party crate enables `runner`
  through a normal dependency.
- **Deny by default, mediate through the host.** The runner confines itself before any plugin code
  is mapped — Linux: `no_new_privs`, landlock, seccomp, and an optional user + network namespace;
  macOS: a Seatbelt profile (`sandbox_init_with_parameters`); Windows: the host starts it in a
  per-plugin Less-Privileged AppContainer with no capabilities inside a kill-on-close job object.
  The plugin may read its install folder and the system libraries and read/write only its data
  folder (`<plugins>/.data/<id>`, where `HOME` and `TMPDIR` point); it cannot open other files,
  create sockets, start processes or reach devices. Declared `network` / `filesystem` permissions
  are served only by the capability bridge, which now runs in the host across the IPC boundary;
  an approved connection is passed to the runner as a connected socket handle. The bridge resolves
  the host once and connects only to addresses the blocked-address guard shared with the HTTP
  monitor's SSRF check (`core::network::address_guard`, #4367) allows: link-local, unspecified,
  broadcast and cloud-metadata targets never, loopback and private ranges only with the manifest's
  `connectionPolicy.allowLocalNetwork` opt-in.
- **Profile tuning (#4342, audit 2026-10).** The TLS trust store is readable, because a plugin does
  TLS itself over the passed socket: on Linux the distribution CA bundles and hashed folders
  (read-only landlock rules, never the `private` key folders); on macOS the per-user trust daemon
  (`mach-lookup` of `com.apple.trustd.agent`, so `SecTrustEvaluateWithError` works) and
  `/private/etc/ssl`. Linux answers inotify with `ENOSYS` and, where the user namespace is
  available, also enters a mount namespace whose home folder is an empty read-only `tmpfs` with only
  the install and data folders bound back, so `stat` probing of the user's files fails (landlock
  does not mediate metadata; without the namespace that leak remains and is documented). macOS
  narrows `sysctl-read` to named values found by tracing and denies `process-info*` explicitly
  before allowing it for the runner: `(deny default)` alone let a plugin list processes and read
  other processes' arguments and environment. On Windows the LPAC cannot reach the trust store
  (#4606, probed on the hosted runner): both `ROOT` system stores and `CertGetCertificateChain`
  are denied, `lpacCryptoServices` does not open them, and `registryRead` would re-open
  `HKCU\Software` (the runner then refuses to start). No capability is added.
- **Windows TLS root snapshot (#4811).** Because the LPAC cannot reach the trust store, the
  unconfined host exports the roots before every runner start (load, idle respawn, crash
  recovery): current-user and local-machine `ROOT` and `AuthRoot` certificates valid for server
  authentication and within their validity period, minus the `Disallowed` stores (by certificate
  or public key), sorted and de-duplicated, as `CERTIFICATE` PEM blocks into
  `<plugins>/.tls-roots/<id>/system-roots.pem` (`SandboxPolicy::tls_roots_file`). The folder lies
  outside the data folder and grants the AppContainer `FILE_GENERIC_READ` only; the file is
  rewritten through a renamed temporary file only when its content changed, removed when an
  export fails, and deleted on uninstall. The host sets `SSL_CERT_FILE` to it in the runner's
  environment; the scrubbed environment never passes the host's own value. Intermediates are
  excluded (every certificate in the file is a trust anchor). Policy: Windows plugins load roots
  through `SSL_CERT_FILE` (`rustls-native-certs`, OpenSSL); the platform verifier stays
  unavailable. The escape probe asserts that `rustls-native-certs` loads the snapshot and every
  root parses as a webpki anchor, that the plugin cannot write the snapshot or its folder, that
  the CryptoAPI chain engine stays denied, and that the user's CNG keys and certificate-store keys
  stay unreachable.
- **Fail closed.** The runner reports the layers it actually enforced before `dlopen`. If a layer is
  missing (mostly a Linux kernel without landlock) the plugin loads only with the hash-bound
  `reducedIsolationAccepted` acknowledgement; if setup fails, it does not load. Linux reduced
  isolation additionally requires the namespace layer or Yama `ptrace_scope` ≥ 1 (#4342): with
  neither, a same-user plugin could open `/proc/<pid>/mem` of the host for writing, so the setup
  fails. Making the host non-dumpable was rejected: it protects only termiHub's own memory and
  changes the whole application's behaviour. A missing or
  tampered bundled runner (checked against a digest compiled into the app) disables native plugins.
- **Crash isolation.** A crash, `panic = "abort"`, hang (ping deadline) or resource-limit breach
  ends only that plugin's sessions; `RestartTracker` restarts it up to three times, then
  auto-disables it. Idle runners are reaped after five minutes.
- **Unchanged:** the ABI (no version bump; the SDK stays `publish = false`), the ABI and toolchain
  gates of ADR-15 (now run by the runner's loader), the global native-plugins default-off toggle
  for 1.0, and the per-plugin trust acknowledgement — the sandbox limits what a plugin can reach,
  not what it draws in its own terminal. Since #4294 the acknowledgement binds to the library hash
  **and** the approved access (`permissions`, normalised `filesystemPaths` with `${home}`/`${config}`
  placeholders resolved (#4533), `connectionPolicy`);
  any change to that access, widening or narrowing, refuses the load until the user trusts the
  plugin again, and an acknowledgement recorded without approved access fails closed.

**Consequences:**

- A compromised or malicious native plugin can no longer read termiHub's memory, the user's files
  outside its data folder or the SSH agent, nor open network connections the user did not allow.
  Escape probes for each OS run on every PR, an IPC fuzz and performance gate on the nightly lane
  (#4190, #4233).
- Plugin authors see three behaviour changes, documented in
  [`plugin-authoring.md`](plugin-authoring.md#the-plugin-sandbox): direct `std::net` / `std::fs`
  outside the data folder fails with a permission error (use the bridge), no process spawning, and
  `HOME` / `TMPDIR` point into the data folder. Since #4342 also: inotify is unavailable on Linux,
  and TLS roots load through the platform verifier on macOS (anchor enumeration needs the keychain,
  which stays closed) or the CA bundles on Linux; on Windows from the host's root snapshot through
  `SSL_CERT_FILE` (#4811). No third-party plugin had shipped, so there was no
  dual-mode period.
- Each enabled plugin costs one process; terminal I/O crosses a socket (budget: at most +0.5 ms p99
  echo latency, an absolute throughput floor instead of a ratio, #4190).
- The sandbox raises the cost of an attack; it does not protect against kernel or OS escapes.
  Follow-up: a Windows per-machine install check (#4252).

---

## 10. Quality Requirements

### Quality Requirements Overview

```mermaid
graph TD
    Q[Quality Goals]
    Q --> P[Performance]
    Q --> R[Reliability]
    Q --> X[Cross-Platform]
    Q --> E[Extensibility]
    Q --> U[Usability]

    P --> P1[40 concurrent terminals]
    P --> P2[Low memory per session]
    P --> P3[Responsive UI under load]

    R --> R1[Graceful disconnection handling]
    R --> R2[Session cleanup on close]
    R --> R3[No crash on backend errors]

    X --> X1[Windows + Linux + macOS]
    X --> X2[Platform-specific shell detection]
    X --> X3[Native serial/PTY support]

    E --> E1[New backends via ConnectionType trait + registry]
    E --> E2[Schema-driven settings — zero frontend changes]
    E --> E3[Plugin-friendly architecture]

    U --> U1[VS Code-familiar layout]
    U --> U2[Keyboard shortcuts]
    U --> U3[Drag-and-drop everywhere]
```

### Quality Scenarios

| Scenario            | Quality       | Stimulus                                  | Response                                                                                    | Measure                                                     |
| ------------------- | ------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| High terminal count | Performance   | User opens 40 terminals                   | All terminals remain responsive                                                             | UI interaction latency < 100ms                              |
| Connection failure  | Reliability   | SSH server becomes unreachable            | Error shown in terminal, app stays stable                                                   | No crash, clear error message                               |
| New protocol        | Extensibility | Developer adds WebSocket backend          | Implement `ConnectionType` trait in core, register in registry — no frontend changes needed | 1 new file + 1 registration line; 0 existing files modified |
| Cross-platform use  | Portability   | User runs on Linux after using on Windows | Same features and behavior                                                                  | All connection types available                              |
| First-time user     | Usability     | User familiar with VS Code opens termiHub | Can create and manage terminals                                                             | No documentation needed for basic use                       |

---

## 11. Risks and Technical Debts

| Risk / Debt                                      | Description                                                                                                                                                                                             | Mitigation                                                                                                                                                                                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Runtime type safety for connection settings**  | `ConnectionConfig` stores settings as `serde_json::Value` / `Record<string, unknown>` — no compile-time type checking for connection-specific fields                                                    | Schema-based validation at connect time; strongly-typed config structs inside each `ConnectionType::connect()` implementation deserialize and validate                                                                                                                           |
| **ConPTY dependency**                            | Windows PTY requires Windows 10 1809+                                                                                                                                                                   | Document minimum version; fail gracefully on older Windows                                                                                                                                                                                                                       |
| **xterm.js canvas testing**                      | Terminal renders to `<canvas>`, invisible to DOM-based test tools                                                                                                                                       | Manual testing plan ([testing.md](testing.md#manual-testing)); E2E tests cover surrounding UI                                                                                                                                                                                    |
| **WebView rendering differences**                | Tauri uses platform WebView (Edge/WebKitGTK/WebKit) with subtle CSS differences                                                                                                                         | CI builds on all 3 OSes; test matrix for visual regression                                                                                                                                                                                                                       |
| **Single-threaded IPC**                          | Tauri commands run on the main thread by default                                                                                                                                                        | Heavy operations use `tauri::async_runtime::spawn`. Local file commands are `async` and run on the blocking pool (`files/off_main.rs`, #7306); reads time out (30 s, 120 s content); `check-invoke-contract.mjs` rejects a synchronous command in `commands/files.rs`            |
| **Session limit**                                | Hard cap at 50 concurrent terminals (desktop), 20 concurrent sessions (agent)                                                                                                                           | Sufficient for target use case; can be raised if needed                                                                                                                                                                                                                          |
| **No automated cross-platform tests for serial** | Serial tests require physical hardware                                                                                                                                                                  | Docker-based virtual serial via socat in `examples/`                                                                                                                                                                                                                             |
| **macOS: Docker fixtures + WKWebView rendering** | The cross-platform bridge suite runs natively on macOS (no `tauri-driver`), but the Docker SSH/telnet/serial fixtures need a Linux daemon and the smoke test's WKWebView UI checks have no macOS driver | Bridge app-launch/UI integration runs on the macOS CI leg; Docker-fixture suites self-skip and low-level macOS rendering stays manual (see ADR-5)                                                                                                                                |
| **Agent daemon IPC transport abstraction**       | The session daemon's IPC channel is abstracted behind `DaemonTransport` — a Unix domain socket (`0o700`) on unix, a Windows named pipe (per-user DACL) on windows                                       | Named pipes are the direct security analog of `0o700` Unix sockets (no exposed TCP port). The launcher spawns a detached daemon on both platforms (orphaned child on unix; `DETACHED_PROCESS`/`CREATE_NEW_PROCESS_GROUP` on windows), so background sessions work cross-platform |
| **Agent state.json not crash-safe**              | Agent state is persisted as plain JSON; a crash mid-write could corrupt the file                                                                                                                        | Acceptable trade-off — daemon sockets provide independent recovery path even if state.json is lost                                                                                                                                                                               |
| **Schema-driven forms less flexible**            | Schema-driven `DynamicField` cannot handle truly custom UI layouts (e.g., interactive previews, connection test buttons embedded in the form)                                                           | Sufficient for all current connection types; extension points can be added if a future type requires custom UI                                                                                                                                                                   |
| **Plain FTP is unencrypted**                     | A plain-FTP (non-FTPS) control channel sends credentials and data in cleartext                                                                                                                          | Insecure-connection warning modal before the control channel opens (`src/utils/ftpSecurity.ts`), with FTPS explicit/implicit offered; credentials still resolve through the credential store, never persisted to `connections.json`/logs                                         |

---

## 12. Glossary

| Term                       | Definition                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **PTY**                    | Pseudo-terminal — a virtual terminal device that provides a bidirectional communication channel, used to run shell processes                                                                     |
| **ConPTY**                 | Windows Console Pseudo Terminal — Windows 10's pseudo-terminal API (available since build 1809)                                                                                                  |
| **forkpty**                | Unix system call that creates a new process with a pseudo-terminal attached                                                                                                                      |
| **SFTP**                   | SSH File Transfer Protocol — secure file transfer over an SSH connection                                                                                                                         |
| **FTP**                    | File Transfer Protocol — a plaintext client/server protocol for remote file listing and transfer over separate control and data channels                                                         |
| **FTPS**                   | FTP over TLS — FTP secured with TLS, either _explicit_ (`AUTH TLS` on port 21) or _implicit_ (TLS from connect on port 990)                                                                      |
| **IPC**                    | Inter-Process Communication — the mechanism Tauri uses for frontend-backend communication                                                                                                        |
| **JSON-RPC**               | JSON-based Remote Procedure Call protocol — used for desktop-to-agent communication                                                                                                              |
| **NDJSON**                 | Newline-Delimited JSON — the framing format used for JSON-RPC messages between desktop and agent over SSH stdio                                                                                  |
| **IAC**                    | Interpret As Command — Telnet protocol escape sequence for control commands                                                                                                                      |
| **xterm.js**               | Open-source terminal emulator component that renders to HTML5 canvas                                                                                                                             |
| **Tauri Command**          | A Rust function exposed to the frontend via Tauri's IPC bridge (request-response pattern)                                                                                                        |
| **Tauri Event**            | A push-based message from backend to frontend via Tauri's event system                                                                                                                           |
| **Zustand**                | Lightweight React state management library using hooks                                                                                                                                           |
| **dnd-kit**                | React drag-and-drop toolkit used for tab reordering and panel splitting                                                                                                                          |
| **WebView**                | Platform-native web rendering component (Edge WebView2 on Windows, WebKitGTK on Linux, WebKit on macOS)                                                                                          |
| **Session Daemon**         | Independent process (`termihub-agent --daemon <id>`) that manages a single PTY session, surviving agent restarts via Unix domain socket reconnection                                             |
| **Binary Frame Protocol**  | Length-prefixed IPC protocol (`[type: 1B][length: 4B BE][payload]`) used between the agent and session daemons over Unix domain sockets                                                          |
| **Ring Buffer**            | Fixed-size circular buffer (1 MiB default) used by session daemons and the serial backend to store terminal output for replay on client attach                                                   |
| **Backpressure**           | Flow control mechanism where bounded channels prevent fast producers from overwhelming slow consumers                                                                                            |
| **ConnectionType**         | Unified async trait in `termihub-core` that all connection backends implement — defines lifecycle (connect/disconnect), terminal I/O (write/resize/output), settings schema, and capabilities    |
| **ConnectionTypeRegistry** | Runtime registry where connection backends register factory functions at startup; provides discovery (`available_types()`) and creation (`create()`) for both desktop and agent                  |
| **SettingsSchema**         | Declarative description of a connection type's configuration fields — groups of typed fields with labels, defaults, validation, and conditional visibility; rendered generically by the frontend |
| **ConnectionConfig**       | Generic connection configuration format: `{type: string, config: Record<string, unknown>}` — type-agnostic storage that works with any registered connection type                                |
| **DynamicField**           | React component that renders a single `SettingsField` based on its `FieldType` (text input, checkbox, dropdown, file picker, etc.) without knowledge of the connection type                      |
| **SSH Tunnel**             | Encrypted port-forwarding channel over an SSH connection — supports local (listen locally, forward to remote), remote (listen on remote, forward to local), and dynamic (SOCKS5 proxy) modes     |
| **SOCKS5**                 | Network proxy protocol used by SSH dynamic tunnels — applications route traffic through the SOCKS5 proxy, which forwards it over the SSH connection                                              |
| **WSL**                    | Windows Subsystem for Linux — allows running Linux distributions natively on Windows; termiHub connects via `wsl.exe` to WSL distributions as a connection type                                  |
| **Docker**                 | Container runtime; termiHub can connect to running Docker containers or start new ones as a connection type, executing shells inside the container environment                                   |
| **Theme Engine**           | Frontend subsystem that resolves the active theme (dark/light/system), applies CSS custom properties to `:root`, and live-updates xterm.js terminal colors                                       |
| **Monaco Editor**          | VS Code's code editor component, embedded in termiHub for editing local and remote files with syntax highlighting                                                                                |
| **Credential Store**       | Optional subsystem for persisting connection passwords — master password encryption (Argon2id + AES-256-GCM) or no-storage (prompt-only)                                                         |
| **Layout Presets**         | Pre-defined UI configurations (default, focus, zen) that control activity bar position, sidebar visibility, and status bar visibility                                                            |

---

_This document follows the [arc42](https://arc42.org) template. For contribution guidelines, see [Contributing](contributing.md). For testing details, see [Testing Strategy](testing.md)._
