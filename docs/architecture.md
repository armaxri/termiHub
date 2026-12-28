# termiHub Architecture

This is the entry point to termiHub's architecture documentation. It gives the overview, the
crate and process map, and the architecture decision records (ADRs). Each subsystem is described
in its own file under [`docs/architecture/`](architecture/).

The documentation describes the code on `develop`. The decision records explain why the design is
what it is.

## Contents

1. [What termiHub is](#what-termihub-is)
2. [Context](#context)
3. [System overview](#system-overview)
4. [Crates and repository layout](#crates-and-repository-layout)
5. [Subsystems](#subsystems)
6. [Solution strategy](#solution-strategy)
7. [Architecture decisions](#architecture-decisions)
8. [Quality requirements](#quality-requirements)
9. [Risks and technical debt](#risks-and-technical-debt)
10. [Glossary](#glossary)

## What termiHub is

termiHub is a cross-platform (Windows, Linux, macOS) desktop terminal hub. One window manages many
connections with a VS Code-like interface: an activity bar, sidebars, split panels and
drag-and-drop tabs.

- **Terminal connections**: local shells (bash, zsh, fish, PowerShell, cmd, Git Bash), SSH,
  Telnet, serial, Docker containers and WSL distributions (Windows).
- **Remote desktop** (experimental): VNC and RDP.
- **Files**: a local, SFTP, FTP/FTPS and Docker file browser, a protocol-agnostic transfer queue,
  and a Monaco editor for local and remote files.
- **Services**: SSH tunnels (local, remote, dynamic SOCKS5) and embedded HTTP, FTP and TFTP file
  servers, hosted on the desktop or on a remote agent.
- **Tools**: network diagnostics (ping, sweep, port scan, traceroute, DNS, Wake-on-LAN), HTTP
  monitors, system monitoring of SSH and agent hosts.
- **Remote agent** (experimental): `termihub-agent` on a remote host keeps sessions alive across
  disconnects and hosts sessions, file browsing, tunnels and servers next to the target.
- **Workspaces, automations and schedules**: saved layouts with their sessions, typed-keys and
  multi-step automations, and scheduled runs.
- **Credentials**: an optional store (master password, OS keychain, or none), named credentials
  and OS-verified unlock.
- **Plugins**: native connection-type plugins in an OS sandbox, and experimental JavaScript
  plugins for themes and widgets.
- **Schema-driven connection settings**: each connection type declares its settings; the UI
  renders the form without knowing the type.

### Quality goals

| Priority | Goal           | Meaning                                                                                |
| -------- | -------------- | -------------------------------------------------------------------------------------- |
| 1        | Reliability    | Disconnects, reconnects and errors never lose state or take the app down               |
| 2        | Cross-platform | Identical behaviour on Windows, Linux and macOS                                        |
| 3        | Security       | Credentials and remote hosts are protected; plugins are sandboxed; nothing phones home |
| 4        | Performance    | Dozens of concurrent terminals without degradation                                     |
| 5        | Extensibility  | A new connection type needs no frontend change                                         |

### Constraints

| Constraint                                   | Rationale                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Tauri 2, React 18 + TypeScript, Rust (tokio) | See [ADR-1](#adr-1-react-for-the-frontend), [ADR-2](#adr-2-tauri-over-electron)                  |
| Windows 10 1809+                             | ConPTY                                                                                           |
| MIT license, GitHub workflow                 | Conventional Commits, merge commits only, change fragments (see [Contributing](contributing.md)) |

## Context

```mermaid
graph TB
    USER[User]
    APP[termiHub desktop]

    USER -->|keyboard / mouse| APP
    APP -->|PTY / ConPTY| LOCAL[Local shells]
    APP -->|wsl.exe| WSL[WSL distributions]
    APP -->|serial port| SERIAL[Serial devices]
    APP -->|SSH / SFTP| SSH[SSH hosts]
    APP -->|Telnet| TELNET[Telnet devices]
    APP -->|Docker Engine API| DOCKER[Docker / Podman]
    APP -->|FTP / FTPS| FTP[FTP servers]
    APP -->|RFB / RDP| RD[VNC / RDP hosts]
    APP -->|SSH exec + JSON-RPC| AGENT[termihub-agent<br/>on a remote host]
    APP -->|X11 forwarding| X11[Local X server]
    APP -->|HTTPS, on request| GH[GitHub releases<br/>and plugin index]
    CLIENTS[LAN clients] -->|HTTP / FTP / TFTP| APP
```

| Partner          | Description                                                                                                                                                                                                                                                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Remote agent** | `termihub-agent`, started by the desktop over SSH; hosts persistent sessions, file browsing, tunnels, servers and tools                                                                                                                                                                                                          |
| **X server**     | XQuartz (macOS), VcXsrv (Windows, installed via winget with consent) or the native server (Linux), see [ADR-10](#adr-10-per-platform-x-server-provisioning)                                                                                                                                                                      |
| **GitHub**       | App and agent update checks and downloads, the signed in-app updater manifest `latest.json` (see [Contributing → In-App Updater](contributing.md#in-app-updater)), and the curated plugin index (see [ADR-16](#adr-16-local-only-diagnosability-no-telemetry) and [ADR-17](#adr-17-plugin-discovery-via-a-curated-signed-index)) |
| **LAN clients**  | Devices pulling files from the embedded HTTP/FTP/TFTP servers                                                                                                                                                                                                                                                                    |

## System overview

termiHub runs as a handful of cooperating processes. The desktop app is the hub; helper
processes isolate code that must not run in it (IronRDP's crypto, untrusted plugins), and the
agent runs on the remote host.

```mermaid
graph TB
    subgraph DESKTOP["Desktop machine"]
        subgraph APP["termihub (Tauri app)"]
            UI["WebView<br/>React UI (app/src/)"]
            BE["Rust backend (app/src-tauri/)<br/>projection regions · SessionManager<br/>agent manager · tunnels · servers"]
            CORE1["termihub-core<br/>connection backends · files<br/>tunnels · servers · plugin host"]
            UI <-->|"commands · events<br/>projection diffs · intents"| BE
            BE --> CORE1
        end
        RUNNER["termihub-plugin-runner<br/>one sandboxed process per<br/>native plugin"]
        RDP["termihub-rdp-helper<br/>IronRDP, one per RDP session"]
        CORE1 <-->|"framed IPC<br/>(socket pair / named pipe)"| RUNNER
        CORE1 <-->|"framed IPC over stdio"| RDP
    end

    subgraph REMOTE["Remote host"]
        WORKER["termihub-agent --stdio<br/>one worker per desktop"]
        DAEMON["termihub-agent --daemon<br/>one per session (PTY + ring buffer)"]
        REG["termihub-agent --registry-daemon<br/>host-wide client registry"]
        CORE2["termihub-core"]
        WORKER --> CORE2
        WORKER <-->|"binary frames<br/>(Unix socket / named pipe)"| DAEMON
        WORKER <-->|"binary frames"| REG
    end

    BE <-->|"SSH exec channel<br/>NDJSON JSON-RPC"| WORKER
```

- The **frontend** renders backend-owned state and sends intents; it holds UI-local state only
  ([Projection model](architecture/projection.md), [ADR-14](#adr-14-backend-projection-regions-are-the-single-source-of-ui-state)).
- **`termihub-core`** is the shared engine: both the desktop and the agent register the same
  connection backends from it, so a session behaves the same locally and on an agent
  ([ADR-7](#adr-7-connectiontype-trait-and-registry)).
- The **agent** is a thin JSON-RPC adapter over core. Sessions live in detached daemons that
  survive the worker and the desktop disconnecting
  ([ADR-11](#adr-11-per-process-agent-workers-and-a-host-wide-registry-daemon)).

## Crates and repository layout

| Path                    | Crate / package          | What it is                                                                                                                         |
| ----------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `app/src/`              | frontend (pnpm)          | React 18 + TypeScript UI, Zustand store, projection client                                                                         |
| `app/src-tauri/`        | `termihub`               | The desktop app: Tauri commands, projection regions, session/agent/tunnel/server managers                                          |
| `crates/core/`          | `termihub-core`          | Shared library: `ConnectionType` backends, files and transfers, tunnels, embedded servers, network tools, plugin host, persistence |
| `crates/agent/`         | `termihub-agent`         | Remote agent binary (worker, session daemon and registry daemon roles)                                                             |
| `crates/plugin-api/`    | `termihub-plugin-api`    | The frozen `#[repr(C)]` native plugin ABI (internal, `publish = false`)                                                            |
| `crates/plugin-runner/` | `termihub-plugin-runner` | Sandboxed native-plugin host process, plus the loader/IPC library core shares with it                                              |
| `crates/rdp-sidecar/`   | `termihub-rdp-helper`    | IronRDP sidecar; outside the workspace with its own `Cargo.lock` (IronRDP and russh pin incompatible crypto pre-releases)          |
| `crates/win-security/`  | `win-security`           | Windows current-user SID and protected-DACL helper shared by core and the runner                                                   |
| `crates/vendor/`        | `vnc-rs`                 | In-tree forks of third-party crates, registered in `crates/vendor/vendored-forks.json` (see [Supply chain](supply-chain.md))       |
| `examples/plugins/`     | example plugins          | Native echo backend and JavaScript theme/widget examples; built in CI against the ABI                                              |
| `tests/`                | system tests             | Python bridge harness (`tests/system/`), Docker fixtures (`tests/docker/`), visual tests                                           |
| `scripts/`              | dev scripts              | Setup, dev, build, test and check scripts (`.sh` + `.cmd`); `scripts/internal/` holds CI checks                                    |

## Subsystems

| Document                                                      | Covers                                                                                                            |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [Frontend](architecture/frontend.md)                          | `app/src/` structure, design system, layout and tabs, terminal rendering, themes, settings, experimental features |
| [Desktop backend](architecture/desktop-backend.md)            | `app/src-tauri/` modules, boot sequence, IPC channels, flow control, "Open in termiHub"                           |
| [Projection model](architecture/projection.md)                | Backend-owned UI state: regions, intents, the projection client, window identity, incremental publish             |
| [Core and connection types](architecture/core.md)             | `termihub-core` modules, the `ConnectionType` trait and registry, schema-driven settings                          |
| [Sessions](architecture/sessions.md)                          | Session creation, output and input, reconnection, timeouts, keepalive, scrollback, shutdown                       |
| [Remote agent](architecture/agent.md)                         | Agent processes and modules, session daemons, deployment and update, diagnostics                                  |
| [Files and transfers](architecture/files.md)                  | File browsing, SFTP and FTP clients, the transfer queue                                                           |
| [Services and tools](architecture/services.md)                | SSH tunnels, embedded servers, the services model, network tools, HTTP and system monitoring                      |
| [Remote desktop and X11](architecture/remote-desktop.md)      | VNC and RDP sessions, X server provisioning                                                                       |
| [Credentials](architecture/credentials.md)                    | Credential store modes, named credentials, vault export, OS verification and biometric unlock                     |
| [Automations](architecture/automations.md)                    | Automation model, store, runs and schedules                                                                       |
| [Workspaces, settings and backup](architecture/workspaces.md) | Per-workspace settings and unified backup and restore                                                             |
| [Plugins](architecture/plugins.md)                            | Native plugins in the sandboxed runner, JavaScript plugins, discovery and trust                                   |
| [Security](architecture/security.md)                          | Content-Security-Policy and Tauri capability scoping                                                              |
| [Build, packaging and CI](architecture/build-and-ci.md)       | Artifacts per platform, bundled sidecars, CI lanes                                                                |

Related references: [Remote protocol](remote-protocol.md) (desktop–agent JSON-RPC),
[Session lifecycle state machine](architecture/session-lifecycle.md),
[Testing](testing.md), [Test bridge](testing/test-bridge.md), [Plugin authoring](plugin-authoring.md),
[Supply chain](supply-chain.md), [Contributing](contributing.md).

## Solution strategy

| Concern               | Choice                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application framework | Tauri 2: small binary, native WebView, Rust backend ([ADR-2](#adr-2-tauri-over-electron))                                                                                                                                 |
| UI state              | Backend projection regions own shared state; Zustand caches them and holds UI-local state ([ADR-4](#adr-4-zustand-as-the-frontend-store), [ADR-14](#adr-14-backend-projection-regions-are-the-single-source-of-ui-state)) |
| Connection backends   | One `ConnectionType` trait and registry in core, shared by desktop and agent ([ADR-7](#adr-7-connectiontype-trait-and-registry))                                                                                          |
| Connection settings   | Declared as schemas, stored as `{type, config}` ([ADR-8](#adr-8-schema-driven-connection-settings), [ADR-9](#adr-9-generic-connectionconfig))                                                                             |
| Terminal rendering    | xterm.js with the WebGL renderer                                                                                                                                                                                          |
| Editor                | Monaco                                                                                                                                                                                                                    |
| Remote execution      | An agent started over SSH exec, JSON-RPC over stdio, sessions in detached daemons ([ADR-11](#adr-11-per-process-agent-workers-and-a-host-wide-registry-daemon))                                                           |
| Credentials           | Optional store: master password (Argon2id + AES-256-GCM), OS keychain (`keyring-core`), or prompt-only ([ADR-6](#adr-6-credential-storage-modes))                                                                         |
| Extensibility         | Native plugins over a frozen C ABI in a sandboxed process ([ADR-15](#adr-15-native-plugin-abi-frozen-at-1x), [ADR-19](#adr-19-native-plugins-run-out-of-process-in-an-os-sandbox))                                        |
| Diagnostics           | Local only, redacted, user-initiated export ([ADR-16](#adr-16-local-only-diagnosability-no-telemetry))                                                                                                                    |

## Architecture decisions

ADR numbers are stable and never reused. There is no ADR-3.

### ADR-1: React for the frontend

**Decision:** React 18 with TypeScript.

**Why:** a mature ecosystem for the hard parts of this UI (dnd-kit, react-resizable-panels,
`@tanstack/react-virtual`, Radix, react-hook-form) and a large knowledge base for contributors and
AI-assisted development.

**Trade-off:** a larger bundle and more boilerplate than Svelte.

### ADR-2: Tauri over Electron

**Decision:** Tauri 2 with a Rust backend.

**Why:** a binary of a few MB instead of ~100 MB, one system WebView instead of a bundled
Chromium, and a Rust backend with memory safety and native access to PTYs, serial ports and the
file system.

**Trade-off:** a smaller ecosystem, and rendering differences between WebView2, WebKitGTK and
WKWebView.

### ADR-4: Zustand as the frontend store

**Decision:** one Zustand store, composed from domain slices (`app/src/store/slices/`).

**Why:** minimal boilerplate, no providers, strong TypeScript support. Since
[ADR-14](#adr-14-backend-projection-regions-are-the-single-source-of-ui-state) the store holds
UI-local state and the region caches; it is not the authority for shared state.

### ADR-5: System and E2E tests run through a cross-platform bridge

**Context:** `tauri-driver` (WebDriver) supports only WebKitGTK and WebView2; Apple provides no
WKWebView driver ([tauri-apps/tauri#7068](https://github.com/tauri-apps/tauri/issues/7068)).

**Decision:** system and E2E tests use the host-native Python bridge harness (`tests/system/`,
`./scripts/test-system-py.sh`). It drives the real per-platform build over a WebSocket test bridge
(`app/src/testbridge/`, see [Test bridge](testing/test-bridge.md)) on macOS, Linux and Windows. The nightly
lane ([`system-integration.yml`](../.github/workflows/system-integration.yml)) runs it on all
three.

**Limits:** the Docker fixtures in `tests/docker/` need a Linux Docker daemon, so fixture-backed
suites self-skip on the macOS and Windows CI legs. `scripts/smoke-test.sh` is the only
`tauri-driver` consumer; its UI checks run on Linux and Windows and fall back to process checks on
macOS. WKWebView-specific rendering is verified by guided manual tests (see [Manual testing](testing/manual.md)).

### ADR-6: Credential storage modes

**Decision:** three user-selectable modes: **master password** (Argon2id + AES-256-GCM, portable,
with auto-lock), **OS keychain** (macOS Keychain, Windows Credential Manager, Linux Secret Service
through `keyring-core` and its platform stores), and **none** (prompt at connect).

**Why:** master password is the strong, identical-everywhere option and the recommended one. The
keychain is a convenience mode for users who want secrets in the store their OS manages; it is not
stronger. Key-based SSH needs no stored password in any mode.

**Trade-offs:**

- A lost master password makes stored credentials unrecoverable.
- Keychain mode has no in-app lock (the OS unlocks it with the login session) and differs per OS
  (Secret Service needs a running keyring daemon). Because termiHub reads its entries without an
  OS prompt, every export of keychain secrets (vault export, the credentials section of a backup)
  requires a fresh OS user verification. On Linux that needs the polkit action shipped in the
  `.deb`/`.rpm` and a running polkit agent; AppImage and portable builds fail closed. The gate
  protects export only, not direct reads by another process of the same user.

Details: [Credentials](architecture/credentials.md).

### ADR-7: ConnectionType trait and registry

**Decision:** every connection backend implements the async `ConnectionType` trait in
`termihub-core` (`crates/core/src/connection/`). A `ConnectionTypeRegistry` creates fresh instances via
factory functions; each type declares its settings schema and `Capabilities`. The desktop and the
agent register the same core backends at startup (`register_core_backends`), each adding what only
it hosts (the desktop: VNC, RDP; plugin types at runtime).

**Why:**

- One implementation per backend: a fix in core fixes the desktop and the agent.
- The frontend discovers types and their capabilities (file browser, monitoring, resize,
  graphical, …) from the registry instead of hard-coding type checks.
- Each backend sits behind a cargo feature (`local-shell`, `ssh`, `serial`, `telnet`, `docker`,
  `wsl`, `ftp`, `vnc`, …), so each consumer compiles only what it needs.

**Trade-off:** dynamic dispatch through `Box<dyn ConnectionType>` and `async_trait`; negligible
next to terminal I/O.

### ADR-8: Schema-driven connection settings

**Decision:** each `ConnectionType` declares a `SettingsSchema`: ordered groups of typed fields
(`text`, `password`, `number`, `boolean`, `select`, `port`, `filePath`, `keyValueList`,
`objectList`, …) with defaults, validation, conditional visibility (`visibleWhen`) and
per-field expansion flags. The frontend renders it with `DynamicForm`.

**Why:** a new connection type, including a plugin type or a type an agent reports, needs no
frontend code; the schema is JSON, so it crosses the agent protocol and the plugin ABI.

**Exception:** WSL fields advertise no `~`/`${VAR}` expansion, because host-side expansion would
resolve against Windows and corrupt a Linux path; the guest resolves them (see
[WSL settings are literal](architecture/core.md#wsl-settings-are-literal)).

**Trade-off:** a schema form cannot express a highly specialised UI without new extension points.

### ADR-9: Generic ConnectionConfig

**Decision:** a stored connection is `{type, config}`: `ConnectionConfig { type_id, settings:
serde_json::Value }` in Rust, `Record<string, unknown>` in TypeScript. `type` names a registry
entry; `config` is validated against the schema at connect time, not at save time.

**Why:** a new type needs no change to the storage format, and partially configured connections
can be saved.

**Trade-off:** no compile-time typing of settings; each backend deserializes them into its own
typed config inside `connect()`.

### ADR-10: Per-platform X server provisioning

**Context:** SSH X11 forwarding needs a local X server, and the platforms differ: Linux almost
always has one, macOS needs XQuartz (not shipped by Apple, not embeddable), Windows has none.
Silently downloading software is a trust violation.

**Decision:** provision per platform behind one `XServerProvisioner` seam in core, implemented in
`app/src-tauri/src/terminal/xserver/`:

- **Windows:** install VcXsrv on first use via winget (`marha.VcXsrv`), or adopt a user-installed
  one, and run it as a managed process.
- **macOS:** detect XQuartz; offer an explicit, consented install (`brew install --cask xquartz`,
  else a link); launch it on connect, cancellably.
- **Linux:** adopt the running server; never install. On failure, classify the environment into an
  actionable hint (missing XWayland, sandboxed socket, headless).

An install-backed first provision asks for consent at connect time and remembers the answer.
Adopted servers are never terminated; only servers termiHub started are stopped when idle.

**Why:** each platform's reality, no silent installs, no orphan processes, and no X code in core or
the agent. termiHub never bundles or redistributes an X server.

**Trade-off:** three code paths. A real rendered window cannot be checked in CI; that step is a
guided manual test. Details: [Remote desktop and X11](architecture/remote-desktop.md#x-server-provisioning-ssh-x11-forwarding).

### ADR-11: Per-process agent workers and a host-wide registry daemon

**Context:** the desktop starts the agent through an SSH exec channel (`termihub-agent --stdio`),
so every desktop gets its own agent worker process that serves exactly one client. Sessions live
in per-session daemons (`termihub-agent --daemon <id>`) that outlive the worker and replay their
ring buffer when a worker re-attaches. A daemon has one attached worker at a time; a new attach
takes over. Updating a shared agent safely requires knowing which other desktops are connected,
including those with no sessions.

**Decision:**

- Each worker records its client in a per-process `ConnectionRegistry`
  (`crates/agent/src/client_registry.rs`), filled from `initialize` and cleared on disconnect.
- Cross-worker visibility comes from a third role on the same daemon substrate:
  `termihub-agent --registry-daemon` (`crates/agent/src/registry_daemon/`). It reuses `DaemonListener`,
  the binary frame protocol, the per-user `0o700` socket directory (named pipe on Windows) and
  `termihub_core::ipc`. Every worker registers its client keyed to `initialize`, never to
  sessions, so a session-less desktop is visible.
- `agent.request_update` uses it: the registry broadcasts `agent.update_pending` to every other
  client on the host and waits for them to disconnect before the update is applied.
- Rejected: switching to the `--listen` TCP server (one shared agent). It would need a listening
  port and its own authentication on every remote host; stdio runs inside the authenticated SSH
  channel. `--listen` exists for development and tests only.

**Properties the registry must keep:** no network socket; detached, so it survives an agent binary
swap; all three platforms through `termihub_core::ipc`. It is optional: spawned on demand by the
first worker that finds none (a spawn race loser sees `AddrInUse` and exits), it exits when idle,
holds only in-memory records, and a worker that cannot reach it still serves its own client.

Details: [Remote agent](architecture/agent.md).

### ADR-12: Connection-type-agnostic transfer queue

**Decision:** one transfer queue for every protocol, in `crates/core/src/files/transfer/`: queue states
(queued, active, paused, completed, failed with retry), a concurrency gate, ranged resume and
exponential-backoff retry. Each protocol plugs in as a producer (`sftp.rs`, `ftp.rs`, `docker.rs`,
`local.rs`, `remote_copy.rs`). The generic `transfer_pause` / `transfer_resume` /
`transfer_cancel` / `transfer_retry` commands and one `transfer-progress` event stream drive it;
the backend folds progress into the `transfers` region, which the protocol-agnostic panel
(`app/src/components/TransferQueue/`) renders.

**Why:** progress, pause, resume and retry are written once; the shared `TransferRegistry` and
`tokio_util` `CancellationToken` plumbing is extended, never forked.

Details: [Files and transfers](architecture/files.md).

### ADR-13: Single instance per installation, with a spawn IPC rendezvous

**Context:** a second launch, an "Open in termiHub" file-manager click or a `termihub spawn` CLI
call must reach the running app and open a tab in it. Two copies sharing one config directory
would clobber each other's stores.

**Decision:**

- An installed release build is single-instance per user (`tauri-plugin-single-instance`,
  `app/src-tauri/src/utils/single_instance.rs`): a second launch focuses the running app, forwards a
  requested workspace, and exits. More windows are windows of that one process.
- Portable mode is not single-instance, because copies in different folders use different `data/`
  directories; the same portable folder launched twice is refused by an OS lock on
  `data/.termihub.lock` (`utils/data_dir_lock.rs`). Debug builds are never locked, so parallel dev
  checkouts can run side by side.
- Spawn requests use their own per-user rendezvous: `termihub spawn …` is classified from raw
  argv before Tauri initialises and sent as a `SpawnRequest` over a per-user named pipe or Unix
  socket. The running app re-emits it as `spawn-request`. If nobody answers, the spawning process
  becomes the app and handles the request once the UI is ready. The context menu, the CLI and a
  future `termihub://` deep link share this path.

**Trade-off:** registration writes absolute executable paths into OS locations, which conflicts
with a moved portable install; a launch-time comparison with `current_exe()` shows a reinstall
banner. Real right-click-to-tab behaviour (especially focus under Wayland) is a guided manual test.
Details: [Desktop backend](architecture/desktop-backend.md#open-in-termihub).

### ADR-14: Backend projection regions are the single source of UI state

**Context:** session and agent lifecycle, tunnels, transfers and connections are backend state
(daemons, SSH channels, reconnect timers). If the WebView owned a copy, the two could drift,
several windows could not share one truth, and a WebView reload would lose state.

**Decision:** backend per-region projections are the only authority for shared UI state. The
frontend renders from them and routes every mutation back as an intent
(`app/src-tauri/src/projection/`):

- A domain implements `ProjectedStore` (`projection/region.rs`), a pure `snapshot()` of the
  render-ready view. The backend applies an intent once, bumps the region version once, computes
  one RFC 6902 diff and fans it out to every subscriber. Each region has its own lock.
- Regions are **shared** (`<domain>`) or **client-scoped** (`<domain>@<clientId>`, one per
  window).
- The frontend's `ProjectionClient` (`app/src/services/transport/ProjectionClient.ts`) caches
  `{ version, view }` per region, applies ordered diffs, detects gaps and resyncs. An optimistic
  overlay lets the dispatching client show its own intent at once; it is dropped when the
  authoritative diff for that version arrives.
- A few regions are written by commands instead of intents (`connections`, `services`), or are
  read-only (`plugin-sandbox`).
- The terminal byte stream is not projected: session output keeps its own per-session channel.
- The backend that owns a domain decides where it runs. Services and network tools run on this
  computer or on an agent behind the core `Service` / `Tool` traits, and their region shows them
  the same way in both cases (see
  [Services → Where a service runs](architecture/services.md#where-a-service-runs)).

**Status:** every UI domain renders from and mutates through its region. Shared regions are seeded
at boot (`seed_projection_regions` in `app/src-tauri/src/boot/mod.rs`, plus the plugin-sandbox seed):
`tunnels`, `services`, `session-lifecycle`, `system-monitors`, `agents`, `connections`,
`settings`, `transfers` and the read-only `plugin-sandbox`. Client-scoped regions are created on
first subscribe: `layout@<clientId>`, `restore-cohort@<clientId>`, `file-browser@<clientId>`,
`broadcast@<clientId>` and `workflow-run@<clientId>`. Session and agent reconnection is driven by
the backend redrive in `session_projection`. This list is checked against the code by
`scripts/internal/check-adr14-regions.mjs`.

**Why:** one writer per region removes drift; a shared region projects one change to every window;
a reloaded WebView re-subscribes instead of losing state; the substrate has no Tauri dependency,
so subscribe, intent, diff fan-out and resync are tested in memory.

**Trade-offs:** writes to one region serialize behind its lock; a mutation is a round trip (hidden
by the optimistic overlay on the dispatching client); each domain carries a region module, an
intent vocabulary, a frontend bridge and parity tests.

Details: [Projection model](architecture/projection.md).

### ADR-15: Native plugin ABI frozen at 1.x

**Context:** native connection-type plugins are `cdylib`s built against the hand-rolled
`#[repr(C)]` ABI in `termihub-plugin-api`. An auto-updating host with an exact-match ABI would
orphan every installed plugin on each ABI change.

**Decision:**

- The ABI version is `major.minor`, at **1.1**. A host at `H.h` loads a plugin at `P.p` if and
  only if `P == H` and `p <= h`; otherwise it refuses with a typed error naming both versions.
- Minors are **append-only**: host-owned tables and host-allocated structs grow by appending; new
  plugin behaviour arrives as optional exported symbols resolved only when the plugin's minor
  supports them; new enum variants are downgraded for older plugins (`PluginStatus::for_peer`).
  `crates/plugin-api/tests/abi_layout.rs` pins the layout.
- **One authoritative version**: the packed `u32` (`major << 16 | minor`) the library exports. The
  manifest `apiVersion` must equal it (`ManifestAbiMismatch`), and `PluginInfo` must repeat it
  (`InconsistentAbi`).
- **ABI 1.1 adds** a toolchain record in `PluginInfo` (`rustc` release and commit, panic strategy)
  and a host context in `PluginSessionConfig` (app version; a per-plugin data directory
  `<plugins>/.data/<id>`; a panic-contained, capped, sanitised `log` callback tagged with the
  manifest id; a cancellation flag set on disconnect and unload).
- **Toolchain rule:** a 1.1+ plugin loads only if its rustc and panic strategy equal the host's
  record (CI pins the compiler in `.github/rust-version`). A 1.0 plugin cannot prove its toolchain,
  so it loads only when the user's hash-bound trust acknowledgement records
  `unverifiedToolchainAccepted`, and then behaves as 1.0 (no context, no data directory).
- **Capability ceiling: plugin backends are terminal-only.** `PluginConnectionType::capabilities()`
  (`crates/core/src/plugin/connection.rs`) hard-codes terminal + resize; no file browser, monitoring,
  graphical surface, reconnect, background sessions, tunnels or agent hosting. A later minor can
  add a surface as an optional host-owned vtable without breaking existing plugins.
- The SDK crate is internal (`publish = false`).

**Why:** plugins keep loading across the whole 1.x line; skew surfaces as a graceful
"Incompatible" state; a breaking change costs a major bump and is a deliberate maintainer
decision. Every surface added to the frozen ABI is permanent, so only the terminal contract,
which is exercised end to end, is frozen now.

**Coverage:** the plugin-packaging workflow builds `examples/plugins/echo-backend` on each OS,
installs and loads it through the real host and runner, and asserts the terminal-only
capabilities (`crates/core/tests/plugin_package_load.rs`); `crates/core/tests/plugin_abi_1_1.rs` covers the
toolchain gate, the host context and 1.0 compatibility. Details: [Plugins](architecture/plugins.md).

### ADR-16: Local-only diagnosability, no telemetry

**Context:** termiHub holds SSH credentials, hostnames and terminal sessions for users who expect
nothing to leave their machine, so a crash-upload SDK is not acceptable; crashes must still be
diagnosable.

**Decision:**

- **No network telemetry.** No crash reports, logs, usage data or analytics are uploaded. The
  update check is the only network call made unprompted, and it can be turned off (see
  [Privacy](privacy.md)). Plugin
  discovery fetches its index only when the user asks.
- **Offline crash reports.** The desktop and agent panic hooks (`app/src-tauri/src/utils/panic_hook.rs`,
  `crates/agent/src/panic_hook.rs`) write one small text report per crash into `crash-reports/` next to
  the log (desktop: the platform log dir or `$TERMIHUB_LOG_DIR`; agent:
  `<config-dir>/logs/crash-reports/`), bounded to 10 reports and 30 days. A report holds the
  version, platform, time, thread, location, the message (≤ 4 KiB) and a backtrace (≤ 64 KiB);
  never session content, configs or credentials.
- **One redaction pass for everything that leaves.** Reports, diagnostics bundles, copied and
  saved logs, copied build info and crash details all go through
  `termihub_core::diagnostics::redact::Redactor` (via the `redact_diagnostic_text` command for
  frontend copies), which masks credentials, keys, tokens, hostnames, IP and MAC addresses,
  usernames and home paths, biased towards over-redaction. If redaction fails nothing is copied.
- **The user decides what leaves.** After a crash a non-blocking banner says a report was saved
  and nothing was sent. **Report a problem** shows the build-info block, can run **Export
  diagnostics** (a previewed, redacted zip to a path the user picks), and opens the GitHub issue
  form `bug_report.yml` prefilled with only the redacted build info.
- **Agents are asked only over an existing connection.** The export dialog can include crash
  reports and log files of already-connected agents (`agent.crash_reports.*`, `agent.logs.*`);
  the agent serves only names from its own directories, capped, and the desktop validates names,
  re-caps and redacts again. After an agent connects, the desktop checks once (10 s timeout, off
  the connect path) whether it crashed since last seen and raises one dismissible notice.

**Trade-offs:** there is no fleet-wide crash signal; redaction is pattern-based and can mask
harmless text (pinned by `crates/core/src/diagnostics/redact_tests.rs`).

### ADR-17: Plugin discovery via a curated, signed index

**Decision:**

- **A curated index, not a store.** `docs/plugin-index/index.json` in this repository lists plugins (id,
  version, `minHostAbi`, toolchain record, packages with platform triples, HTTPS URL and
  SHA-256). The default URL is that file on `main`, so a listing changes only through a reviewed
  PR. A different index URL (`pluginIndexUrl`, HTTPS only) is a user setting.
- **Backend-only, bounded fetching.** `app/src-tauri/src/commands/plugin_fetch.rs` is the single
  client for plugin network calls: HTTPS only, ≤ 3 HTTPS redirects, no credentials or cookies,
  timeouts, size caps (index 1 MiB, package 50 MB). Nothing is fetched until the user clicks
  **Browse…**.
- **Checksum before parse.** A package streams into a private temp file while hashed; only a file
  matching the index's SHA-256 is opened, and its id and version must match the entry. URL and
  checksum always come from a fresh backend fetch, never from the WebView.
- **Signed index.** `index.json.sig` is a detached Ed25519 signature over
  `b"termihub-plugin-index-v1\0" || SHA-256(index)` with a dedicated key compiled in from
  `crates/core/keys/index-signing.pub.pem` (`crates/core/src/plugin/index_signature.rs`). It is checked over
  the exact bytes before parsing. The default index in a release build must verify; a custom
  index may be unsigned (shown as "Unsigned index"), but a present signature that does not verify
  is always rejected. The **Plugin Index Signature** workflow verifies the committed signature on
  every change under `docs/plugin-index/` and produces a fresh one with the `PLUGIN_INDEX_SIGNING_KEY` secret
  when it is stale.
- **The install pipeline decides.** A downloaded package goes through the same dialog as
  **Install from file…**: package signature and publisher trust, the native trust
  acknowledgement, ABI/toolchain/platform checks, downgrade and signer-change confirmations.
  Discovery never installs, enables or trusts anything by itself.

**Consequences:** a compromised host serving the index cannot list a package without the signing
key; every change to `index.json` needs a fresh `.sig` in the same PR; an entry's `author` is
display text, the package signature identifies the publisher.

### ADR-18: Compiled-in first-party plugin publisher key

**Context:** the publisher trust store (`trust-store.json`) and install records
(`plugin-state.json`) are app-data files; an attacker who can write them could pin their own key.
Only a key compiled into the binary is a root such an attacker cannot forge.

**Decision:** the first-party publisher key, `crates/core/keys/first-party-publisher.pub.pem`
(Ed25519, PEM, a key separate from the agent-update and index keys), is compiled in as
`BUNDLED_PUBLISHERS` (`crates/core/src/plugin/trust_store.rs`). It is seeded on every load as a bundled
publisher whose `keyId` is the key's `sha256:` fingerprint, cannot be revoked, overrides any
`trust-store.json` entry with its id, and refuses a different key under its id
(`BundledKeyConflict`). Several key blocks are accepted for rotation. The private key exists only
as the `FIRST_PARTY_PLUGIN_SIGNING_KEY` Actions secret used by the plugin-packaging workflow.

**Consequences:** first-party plugins always verify; third-party publishers remain
trust-on-first-use pins; losing the private key needs a new key and new desktop builds.

### ADR-19: Native plugins run out of process in an OS sandbox

**Context:** a native plugin loaded into the app process could read decrypted credentials, use
`SSH_AUTH_SOCK`, read `~/.ssh`, open any socket and tamper with every session. Details:
[Plugins → Native plugins](architecture/plugins.md#native-plugins).

**Decision:**

- **One sandboxed helper per plugin, and no other way to load one.** `termihub-plugin-runner`
  (`crates/plugin-runner/`) loads the unchanged plugin library and serves the 1.x ABI over a framed IPC
  channel (an inherited socket pair on Unix, a private named pipe on Windows). There is no
  "run unsandboxed" switch.
- **Enforced by the build.** Everything that maps a library or confines the process compiles only
  with the runner crate's `runner` feature; `termihub-core` depends on the library without it and
  has no `libloading`, so an in-process load is a compile error.
  `scripts/internal/check-crate-policy.mjs` fails CI if a first-party crate enables it.
- **Deny by default.** The runner confines itself before mapping plugin code. Linux:
  `no_new_privs`, landlock, seccomp, and where available a user, network and mount namespace with
  an empty read-only home. macOS: a Seatbelt profile. Windows: a per-plugin Less-Privileged
  AppContainer with no capabilities in a kill-on-close job object. The plugin reads its install
  folder and system libraries, reads and writes only `<plugins>/.data/<id>` (where `HOME` and
  `TMPDIR` point), and cannot open other files, create sockets, start processes or reach devices.
- **Mediated access.** Declared `network` and `filesystem` permissions are served by the
  capability bridge in the host; an approved connection is passed to the runner as a connected
  socket. The bridge connects only to addresses `core::network::address_guard` allows
  (link-local, unspecified, broadcast and cloud-metadata never; loopback and private ranges only
  with `connectionPolicy.allowLocalNetwork`).
- **TLS roots.** Linux and macOS profiles allow reading the system trust store. The Windows
  AppContainer cannot reach it, so the host exports the system roots (minus `Disallowed`) before
  each runner start to `<plugins>/.tls-roots/<id>/system-roots.pem` and sets `SSL_CERT_FILE`.
- **Fail closed.** The runner reports the layers it enforced before `dlopen`. A missing layer
  (mostly a Linux kernel without landlock) loads the plugin only with the hash-bound
  `reducedIsolationAccepted` acknowledgement, and on Linux only with the namespace layer or Yama
  `ptrace_scope` ≥ 1. A missing or tampered runner (checked against a digest compiled into the app)
  disables native plugins.
- **Crash isolation.** A crash, abort, hang or resource-limit breach ends only that plugin's
  sessions; `RestartTracker` restarts it up to three times, then disables it. Idle runners are
  reaped after five minutes.
- **Trust acknowledgement** binds to the library hash and the approved access (`permissions`,
  normalised `filesystemPaths` and `filesystemReadPaths`, `connectionPolicy`); any change refuses the load until the user
  trusts the plugin again. Native plugins are off by default.

**Consequences:** a malicious plugin cannot read termiHub's memory, the user's files outside its
data folder or the SSH agent, nor open connections the user did not allow. Escape probes run per
OS on every PR, an IPC fuzz and performance gate on the nightly lane. Plugin authors see the
changes described in [Plugin authoring](plugin-authoring.md#the-plugin-sandbox). Each enabled
plugin costs one process, and terminal I/O crosses a socket (budget: +0.5 ms p99 echo latency).
The sandbox raises the cost of an attack; it does not stop kernel or OS escapes.

## Quality requirements

| Scenario           | Quality       | Stimulus                                 | Expected response                                                        |
| ------------------ | ------------- | ---------------------------------------- | ------------------------------------------------------------------------ |
| Many terminals     | Performance   | The user opens 40 terminals              | All stay responsive; UI interaction latency < 100 ms                     |
| Connection loss    | Reliability   | An SSH host or agent becomes unreachable | Dead peer detected, the session shows Reconnecting, no crash, state kept |
| WebView reload     | Reliability   | The WebView reloads or a window reopens  | It re-subscribes to its regions and shows the same sessions and layout   |
| New protocol       | Extensibility | A developer adds a connection type       | Implement `ConnectionType` in core and register it; no frontend change   |
| Hostile plugin     | Security      | A native plugin tries to read `~/.ssh`   | The OS sandbox denies it; other sessions are unaffected                  |
| Cross-platform use | Portability   | The user moves from Windows to Linux     | Same features and behaviour (WSL excepted)                               |

## Risks and technical debt

| Risk                            | Description                                                           | Mitigation                                                                                                                                       |
| ------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Untyped connection settings** | `ConnectionConfig` settings are JSON, not compile-time typed          | Schema validation at connect time; each backend deserializes into a typed config                                                                 |
| **Canvas terminal testing**     | xterm.js renders to a canvas, invisible to DOM queries                | The test bridge reads the terminal buffer; rendering checks are guided manual tests                                                              |
| **WebView differences**         | WebView2, WebKitGTK and WKWebView differ in CSS and behaviour         | CI builds and visual tests on all three OSes                                                                                                     |
| **Main-thread IPC**             | Synchronous Tauri commands run on the main thread                     | Heavy work is `async`; local file commands run on the blocking pool with timeouts (`files/off_main.rs`), enforced by `check-invoke-contract.mjs` |
| **Session limits**              | 50 concurrent sessions on the desktop (`MAX_SESSIONS`), 20 per agent  | Sufficient for the target use; can be raised                                                                                                     |
| **Serial hardware**             | Serial behaviour needs real devices                                   | Virtual serial ports (socat) in `examples/` and the Docker fixtures; serial first-bytes tracing for field diagnosis                              |
| **macOS fixture coverage**      | Docker fixtures need a Linux daemon; WKWebView has no WebDriver       | The bridge suite runs natively on macOS; fixture suites self-skip there (see ADR-5)                                                              |
| **Agent `state.json`**          | Agent session state is plain JSON                                     | Session daemons are discovered independently of it, so a lost file does not lose sessions                                                        |
| **Plain FTP**                   | Plain FTP sends credentials in cleartext                              | An insecure-connection warning before connecting, with FTPS offered (`app/src/utils/ftpSecurity.ts`)                                             |
| **Vendored forks**              | `crates/vendor/` forks are invisible to `cargo update` and advisories | `crates/vendor/vendored-forks.json` plus the weekly Vendored Forks drift job (see [Supply chain](supply-chain.md))                               |

## Glossary

| Term                      | Definition                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Agent worker**          | `termihub-agent --stdio`, the agent process serving one desktop over an SSH exec channel                                          |
| **Binary frame protocol** | `[type: 1 B][length: 4 B BE][payload]` framing between agent workers, session daemons and the registry daemon                     |
| **Capabilities**          | What a connection type supports (monitoring, file browser, resize, persistent, graphical, …); the UI derives its surfaces from it |
| **ConnectionConfig**      | The stored form of a connection: `{type, config}`                                                                                 |
| **ConnectionType**        | The async trait in `termihub-core` every connection backend implements                                                            |
| **ConPTY**                | The Windows pseudo-console API (Windows 10 1809+)                                                                                 |
| **DynamicForm**           | The frontend renderer for a `SettingsSchema`                                                                                      |
| **Intent**                | A named mutation the frontend sends to a projection region (`layout.split`, `session.disconnect`, …)                              |
| **NDJSON**                | Newline-delimited JSON, the JSON-RPC framing between desktop and agent                                                            |
| **Projection region**     | A backend-owned, versioned view of one UI domain, diffed to subscribers                                                           |
| **PTY**                   | Pseudo-terminal                                                                                                                   |
| **Redrive**               | The backend's reconnect of a session or agent after its transport died                                                            |
| **Registry daemon**       | `termihub-agent --registry-daemon`, the host-wide record of connected desktops                                                    |
| **Ring buffer**           | The 1 MiB circular output buffer a session daemon replays on attach                                                               |
| **Session daemon**        | `termihub-agent --daemon <id>`, the detached process owning one agent session's PTY or port                                       |
| **SettingsSchema**        | A connection type's declarative settings: groups of typed fields with defaults, validation and visibility rules                   |
| **Test bridge**           | The WebSocket driver in test builds that the Python system-test harness uses                                                      |
