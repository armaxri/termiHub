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

<!-- SUBSYSTEMS -->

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
