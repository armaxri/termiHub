# agent

## Level 2: Agent Modules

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

### Serial first-bytes trace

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

## Remote Session Creation (via Agent)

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

## Agent Update Flow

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

## Remote Agent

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
