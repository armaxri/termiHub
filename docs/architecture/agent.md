# Remote Agent

`termihub-agent` (`crates/agent/`) runs on a remote Linux, macOS or Windows host. The desktop starts it
over SSH and talks JSON-RPC 2.0 over NDJSON on the exec channel's stdio. It hosts sessions that
survive desktop disconnects and agent restarts, plus file browsing, monitoring, tunnels, embedded
servers and network tools next to the target. The wire protocol is specified in
[Remote protocol](../remote-protocol.md). The agent is an experimental feature in the
UI (see [Frontend](frontend.md#experimental-features)).

## Processes

One binary runs in four roles:

| Role                    | Command                            | Lifetime                              | Job                                                                                                                                      |
| ----------------------- | ---------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Worker**              | `termihub-agent --stdio`           | One per desktop connection            | Serves one desktop: JSON-RPC dispatch, file browsing, monitoring, tunnels, servers, tools                                                |
| **Session daemon**      | `termihub-agent --daemon <id>`     | One per persistent session, detached  | Owns the PTY (or serial port), a 1 MiB ring buffer and a local IPC endpoint                                                              |
| **Registry daemon**     | `termihub-agent --registry-daemon` | On demand, host-wide, exits when idle | Records which desktops are connected (see [ADR-11](../architecture.md#adr-11-per-process-agent-workers-and-a-host-wide-registry-daemon)) |
| **Listener** (dev/test) | `termihub-agent --listen <addr>`   | Long-lived                            | TCP transport for development and tests; not used by the desktop in production                                                           |

```mermaid
graph LR
    subgraph "Worker (--stdio)"
        IO[io/stdio.rs<br/>NDJSON transport]
        DISPATCH[handler/dispatch.rs<br/>jsonrpsee RpcModule]
        SESSIONS[session/<br/>SessionManager]
        STATE[state/<br/>state.json]
        IO <--> DISPATCH <--> SESSIONS <--> STATE
    end

    subgraph "Session daemon (per session)"
        EP[Unix socket / named pipe]
        PTY[PTY or serial port]
        RING[Ring buffer · 1 MiB]
        CHILD["shell / docker exec / ssh"]
        EP <--> PTY
        PTY <--> RING
        PTY <--> CHILD
    end

    SESSIONS <-->|binary frames| EP
    SESSIONS <-->|binary frames| REG[Registry daemon]
```

- **Daemon IPC.** Frames are `[type: 1 B][length: 4 B BE][payload]`
  (`crates/agent/src/daemon/protocol.rs`) over a Unix domain socket (`0o700` directory) or a Windows
  named pipe with a per-user DACL (`crates/agent/src/daemon/transport.rs`). No TCP port is opened.
- **Detached on every platform.** `daemon/spawn.rs` starts a daemon as an orphaned child on Unix
  and with `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW` on Windows; shells use
  portable-pty (ConPTY on Windows). Persistent sessions therefore work on Windows too.
- **Single attach.** A daemon serves one worker at a time; a new attach takes over the I/O. A
  restarted worker re-attaches and receives the ring-buffer replay.
- **State.** `state.json` (`crates/agent/src/state/`) records sessions for recovery after a worker
  restart; daemons are also found by probing their endpoints, so a lost file does not lose
  sessions.

### Listener transport

`--listen` (`crates/agent/src/io/tcp.rs`, `tcp_accept.rs`, `listen_addr.rs`) serves one active
client at a time over plaintext TCP, guarded by the per-instance token handshake (see
[`--listen` TCP transport](../remote-protocol.md#--listen-tcp-transport-per-instance-token-handshake)).

- **Loopback only.** A non-loopback bind address is refused unless `--listen-insecure-remote` is
  given, which logs a loud warning.
- **Handshakes off the accept loop.** Every accepted socket gets TCP keepalive and runs its auth
  handshake in its own task, at most 16 at once (the oldest is evicted). Only a successful auth
  takes the active-client slot.
- **Takeover.** A client that authenticates while another is active replaces it: the old client's
  transport loop is cancelled (and dropped after a 2 s grace if it is stuck writing to a dead
  peer), its sessions detach, then the new client is served. A half-open client therefore cannot
  lock the agent out.

## Modules

| Module              | Location                              | Responsibility                                                                                                                                                                   |
| ------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **IO**              | `crates/agent/src/io/`                | stdio and TCP transports, request lanes, in-flight cancellation, notification queue, update auth                                                                                 |
| **Handler**         | `crates/agent/src/handler/`           | The JSON-RPC dispatcher (`jsonrpsee` `RpcModule`); `connection.*` methods route generically through the registry                                                                 |
| **Session**         | `crates/agent/src/session/`           | `SessionManager` (create, attach, detach, close, recover), connection definitions, agent forwarding, output budget                                                               |
| **Daemon**          | `crates/agent/src/daemon/`            | Frame protocol, IPC transport, daemon process, client, serial reopen, file/monitoring/process RPCs over the daemon                                                               |
| **Registry**        | `crates/agent/src/registry.rs`        | Agent `ConnectionTypeRegistry`: the core backends plus FTP; no graphical types                                                                                                   |
| **Transport**       | `crates/agent/src/transport.rs`       | Adapters from core traits (`OutputSink`, `ProcessSpawner`) to the daemon infrastructure                                                                                          |
| **Client registry** | `crates/agent/src/client_registry.rs` | The worker's record of its connected desktop                                                                                                                                     |
| **Registry daemon** | `crates/agent/src/registry_daemon/`   | The host-wide registry role                                                                                                                                                      |
| **Files**           | `crates/agent/src/files/`             | Connection-scoped file browsing (local, SFTP relay for SSH targets, Docker)                                                                                                      |
| **Monitoring**      | `crates/agent/src/monitoring/`        | Stats of the agent host and of SSH targets, over the core collectors                                                                                                             |
| **Tunnel**          | `crates/agent/src/tunnel/`            | Agent-hosted SSH tunnels over the core tunnel substrate                                                                                                                          |
| **Service**         | `crates/agent/src/service/`           | Agent-hosted embedded HTTP/FTP/TFTP servers                                                                                                                                      |
| **Network**         | `crates/agent/src/network/`           | Streaming tool runs (`tool.start`) over the core tool registry                                                                                                                   |
| **KI prompt**       | `crates/agent/src/ki_prompt/`         | Relays SSH keyboard-interactive (OTP, 2FA, PAM) prompts to the desktop                                                                                                           |
| **Update**          | `crates/agent/src/update/`            | Staging, signature check and apply of agent updates; optional self-update from GitHub (off by default)                                                                           |
| **Store version**   | `crates/agent/src/store_version.rs`   | Schema versioning and downgrade safety for the agent's JSON stores (the shared `core::util::persist` layer)                                                                      |
| **File log**        | `crates/agent/src/file_log.rs`        | Size-bounded rotating log per process, `<config-dir>/logs/termihub-agent-<role>-<pid>.log`, one budget for the folder                                                            |
| **Log framing**     | `crates/agent/src/log_frame.rs`       | Each `--stdio` log record goes to stderr as one framed JSON line that the desktop re-emits at its level (see [Stderr log side-band](../remote-protocol.md#stderr-log-side-band)) |
| **Panic hook**      | `crates/agent/src/panic_hook.rs`      | Redacted crash reports in `<config-dir>/logs/crash-reports/` (see [ADR-16](../architecture.md#adr-16-local-only-diagnosability-no-telemetry))                                    |

## State on the host

Each SSH user runs their own agent processes under their own account, so users on a shared host
never see each other's sessions, saved connections or files.

| Data                          | Where                                                                                                                                                                       | Survives        |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Saved connections and folders | `connections.json` in the config dir (`$XDG_CONFIG_HOME/termihub-agent/`, `~/Library/Application Support/termihub-agent/` on macOS, `%APPDATA%\termihub-agent\` on Windows) | Everything      |
| Running sessions              | `state.json` in the config dir, owner-only (`0o600`); a corrupt file is backed up, never overwritten                                                                        | Worker restarts |
| Daemon sockets                | `$HOME/.cache/termihub/<host>/`, or `/tmp/termihub-<uid>/` when the home is not a safe base; owned by the user, `0o700`, not a symlink                                      | Worker restarts |
| Logs and crash reports        | `<config-dir>/logs/`                                                                                                                                                        | Everything      |

A session survives a desktop disconnect (its daemon keeps the shell and buffers output) and a
worker restart (the new worker finds the daemon again). A host reboot ends every session; the
saved connections remain. Both JSON stores carry a schema version, and a file written by a newer
agent is refused rather than overwritten (`store_version.rs`).

## Agent settings

An agent's saved config has two parts, edited on two tabs of the connection editor:

- **Transport** (**Connection** tab): host, port, credentials and the agent path. These are
  needed to reach the agent; a change takes effect on the next connect.
- **Runtime** (**Agent** tab, `app/src/components/ConnectionEditor/AgentSettingsForm.tsx`):
  `AgentSettings` (`app/src-tauri/src/connection/config.rs`), that is monitoring, file browser and
  Docker on or off, default shell, starting directory, log level, verbose tracing and the
  background-session buffer size. They are stored with the agent in `connections.json`, sent in
  `initialize`, and, while connected, pushed live with `agent.settingsUpdate`
  (`apply_agent_settings`). The shell list is filled from the connected agent's capabilities.

## Connection lifecycle

The desktop backend is the only writer of an agent's connection state; it publishes it in the
`agents` region (see [Projection model](projection.md)), together with the last error.

```mermaid
stateDiagram-v2
    [*] --> disconnected
    disconnected --> connecting: Connect
    connecting --> connected: handshake done
    connecting --> disconnected: error (lastError) or Cancel
    connected --> reconnecting: transport dropped
    reconnecting --> connected: reconnected, sessions re-attached
    reconnecting --> disconnected: attempts used up (lastError), or Disconnect
    connected --> disconnected: Disconnect or Shutdown
    disconnected --> connecting: Reconnect
```

- **Cancel while connecting** (`cancel_connect_agent`) fires the connect's cancellation token,
  which aborts the SSH and `initialize` handshake at once.
- **Disconnect** (`disconnect_agent`) drops the transport; the daemon-backed sessions keep
  running on the host and are listed again on the next connect. **Shutdown** (`shutdown_agent`)
  sends `agent.shutdown`, which also leaves the sessions running in their daemons, then
  disconnects.
- **Reconnect** runs in the agent manager's I/O task under the shared policy (see
  [Sessions → Agent tabs](sessions.md#agent-tabs)). When it gives up, the task removes its own
  entry from the manager; **Prune dead agents** in Open Connections (`prune_dead_agents`) sweeps
  any entry left behind. After a reconnect, output routes of sessions that did not come back are
  dropped.
- Connecting and reconnecting agents are listed in Open Connections, where they can be cancelled.

On the desktop side the agent is driven by `app/src-tauri/src/terminal/agent_manager.rs` (connection,
I/O task, reconnect, recovery) and proxied per session by `app/src-tauri/src/session/remote_proxy.rs`.

## Creating an agent session

```mermaid
sequenceDiagram
    participant UI as React UI
    participant Desktop as Desktop backend
    participant Worker as termihub-agent --stdio
    participant SD as Session daemon

    Desktop->>Worker: SSH exec termihub-agent --stdio
    Desktop->>Worker: initialize {client, version}
    Worker-->>Desktop: {agent version, protocol version, capabilities, types}
    UI->>Desktop: create_connection (agent-hosted)
    Desktop->>Worker: connection.create {type, settings}
    Worker->>SD: spawn termihub-agent --daemon <id>
    SD->>SD: open PTY / port, start shell
    Worker-->>Desktop: {session_id}
    Desktop->>Worker: connection.attach {session_id}
    SD-->>Worker: ring-buffer replay, then live frames
    Worker-->>Desktop: connection.output (base64)
```

Session lifecycle methods share the `connection.*` namespace (`create`, `attach`, `detach`,
`input`, `resize`, `close`, `list`, `output_flow`). Reconnection and re-attach are described in
[Sessions](sessions.md#agent-tabs).

## Deployment

When an agent connects and the binary is missing or incompatible, the desktop installs it
(`app/src-tauri/src/terminal/agent_deploy.rs`, `agent_install.rs`, `agent_setup.rs`):

1. Detect the remote OS and architecture (`uname -s`/`uname -m`, or the Windows probes when the
   OpenSSH shell is cmd.exe or PowerShell).
2. Resolve the binary: a release asset downloaded from GitHub, or a local build. Check that its
   architecture matches the host, and verify its Ed25519 signature
   (`crates/core/src/agent_update_signature.rs`; keys compiled in from `crates/agent/keys/update-signing.pub.pem`,
   plus `update-signing-dev.pub.pem` in dev builds only).
3. Upload it via SFTP and install it: `~/.local/bin/termihub-agent` on Linux and macOS (or the
   saved custom agent path; a path with shell characters or a file there that is not a termiHub
   agent is refused), `%LOCALAPPDATA%\termiHub\agent\termihub-agent.exe` on Windows, with
   shell-appropriate commands and no POSIX commands sent to Windows.
4. Verify the installed binary's `--version`; on failure the previous binary is restored.
5. On Linux and macOS, remove the root `termihub-agent` systemd unit that an "Install as service"
   option of earlier versions wrote to `/etc/systemd/system`
   (`app/src-tauri/src/terminal/agent_legacy_service.sh`). It ran the agent as root from a path
   the login user can write. Only a unit with termiHub's description and no `User=` line is
   removed. The setup tab runs it with `sudo`, which may ask for the password; a deploy or
   update runs it with `sudo -n` and never fails on it. A unit it could not remove is reported in
   the result (`legacyServiceCommand`, the root command that removes it), and the desktop tells the
   user.

The desktop installs no service: it starts the agent over SSH (`--stdio`) on every connect.

| Detected host | Release asset suffix |
| ------------- | -------------------- |
| x86_64 Linux  | `linux-x64`          |
| aarch64 Linux | `linux-arm64`        |
| armv7 Linux   | `linux-armv7`        |
| x86_64 macOS  | `macos-x64`          |
| arm64 macOS   | `macos-arm64`        |
| x64 Windows   | `windows-x64`        |
| ARM64 Windows | `windows-arm64`      |

The mapping is `crates/core/src/agent_release_asset.rs`. Linux agents are static musl binaries
cross-compiled with `cross-rs`; macOS and Windows agents are built natively
(`scripts/build-agents.sh`).

## Updating an agent

```mermaid
sequenceDiagram
    participant Desktop as Desktop
    participant Worker as Agent (old)
    participant Reg as Registry daemon
    participant Other as Other desktops
    participant SD as Session daemons

    Desktop->>Worker: initialize
    Worker-->>Desktop: version (older than the desktop expects)
    Desktop->>Worker: upload signed binary to the staging dir
    Desktop->>Worker: agent.request_update {binaryPath, expectedSha256, signature, authToken}
    Worker->>Reg: broadcast agent.update_pending
    Reg-->>Other: agent.update_pending
    Other-->>Reg: disconnect (the ack), or the 10 s window ends
    Worker->>Worker: re-verify hash + signature, swap binary
    Note over SD: daemons keep running
    Desktop->>Worker: reconnect, initialize (new version)
    Desktop->>Worker: connection.list / attach
```

- `agent.request_update` (coordinated) and `agent.request_deferred_update` (applied only when the
  agent has no active sessions) share one apply path. Active sessions are never interrupted:
  their daemons outlive the swap and are re-attached by the new worker.
- An update needs the auth token from the agent's `updateAuthTokenPath`, a SHA-256 re-checked just
  before the swap, and, for release-built agents, the Ed25519 signature.
- **Compatibility** (`crates/core/src/util/version.rs`): an agent serves a desktop when both have the
  same major version and the agent's minor is at least the desktop's. Patch and pre-release are
  ignored. A newer agent therefore never breaks an older desktop; an older minor is
  `AgentTooOld`, another major `MajorMismatch`.
- **Binary resolution** (`app/src-tauri/src/terminal/agent_binary.rs`): the local cache
  (`~/.cache/termihub/agent-binaries/<version>/`), then the binary bundled with the app, then a
  GitHub release download. Every result is checked against its `.sha256` and `.sig` sidecars
  before any deploy; release builds fail closed when a sidecar is missing.
- **Setup reads the binary once** (`app/src-tauri/src/terminal/agent_setup_binary.rs`): the setup
  wizard reads the resolved binary into memory, checks exactly those bytes against the sidecars
  under the build's signature policy and uploads the same bytes, so a file swapped after
  resolution is refused. A local file is verified when a `.sig` sidecar next to it verifies; a
  sidecar that does not verify refuses the file. An install from unverified bytes stores
  `unverifiedInstall` on the saved agent, which the agent row shows as an "Unverified" badge.
  Every install of a signature-verified agent clears it
  (`app/src-tauri/src/terminal/agent_update_trust.rs`): a verified setup; a desktop update whose
  pushed bytes a trusted key verified, at once when it installed, or when the agent next connects
  running that version when it deferred the update; and a self-update the agent staged, when it
  next connects running the staged version. An unsigned dev-build update keeps the badge. The
  pending versions are kept in memory only, so after a desktop restart the badge stays until the
  next verified install.
- **Deferred update**: the pending update is recorded in `state.json` and applied when the last
  session closes; the swap re-execs the agent (Unix) while the session daemons keep running.
- The optional self-update (`crates/agent/src/update/github.rs`, off unless the agent's
  `allowSelfUpdate` is on) checks GitHub every 24 hours, stages and verifies a newer release while
  no session is active, and emits `agent.update_available`, which drives the desktop's update
  strip. With the `immediate` or `deferred` update strategy a staged update is applied when the
  agent is idle; with `coordinated` it waits for a coordinated apply.

See [Remote protocol → `agent.request_update`](../remote-protocol.md#agentrequest_update).

## Serial first-bytes trace

To find where the first bytes of a serial session get lost (desktop or agent-hosted), each hop can
log what it saw at the start of the session: `core::session::serial_trace`. It is off unless asked
for.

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
- **Port steps.** The core backend also logs `serial port step` events on the same target:
  `core.port_open` (with the tty's queue depths right after the open), `core.reader_start` (the
  reader is up on the new descriptor) and, after each traced `core.port_write`,
  `core.queues_after_write` at 20 ms, 250 ms and 1 s with `unread` (`FIONREAD`: received, not read
  yet) and `unsent` (`TIOCOUTQ`: written, not sent yet), on Linux and macOS. For a lost echo with
  no `core.port_read`: `unsent` staying up means the bytes never left the host; `unread` staying
  up means they reached the tty and the reader did not read them; both at 0 mean they left the
  host and nothing came back to the tty, so the loss is below termiHub (adapter, USB).
- **In-place reopen.** A serial port reopened in place after a replug starts its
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
- **What the debug lines leave out.** At `debug` the transport and the dispatcher log each line
  they receive and send, but never file contents: the `data` of a `connection.files.write` or
  `write_range` request and of a file read's result is logged as its byte count, and any logged
  line is cut at 4 KiB (`io::log_redaction`). The method is read as jsonrpsee reads it, so a name
  spelled with JSON escapes is still caught, and a line that does not parse is logged as its size.
- **Cost when off.** No trace is allocated; the per-session registry the worker and the desktop
  use stays empty and answers from one atomic load.
- **Checking it is on.** Each process logs the filter its file keeps at startup: the desktop's
  `application log file filter filter=…` line, the agent's `agent log file at … filter=…` line.
  The desktop's global filter caps every sink, so a by-name request in `TERMIHUB_FILE_LOG` also
  lets `serial_trace` through it (and so into the in-app Log Viewer). The agent installs only the
  layers a role uses: an empty `Option` layer makes `tracing::enabled!` answer yes for every
  target, which reads as a blanket `debug` and keeps the trace off. Tests over the real init of
  each process guard both (`boot::logging` tests, `termihub-agent`'s `real_init_…` tests).
