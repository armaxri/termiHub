# Sessions

A session is one live connection: a terminal, a file-only (FTP) session or a remote desktop. The
desktop `SessionManager` (`app/src-tauri/src/session/manager.rs`) owns local sessions; agent-hosted
sessions are proxied through `session/remote_proxy.rs` (see [Remote agent](agent.md)). Lifecycle
state lives in the `session-lifecycle` region (see [Projection model](projection.md)); the full
state machine is in [Session lifecycle state machine](session-lifecycle.md).

## Creating a session

```mermaid
sequenceDiagram
    participant UI as React UI
    participant Cmd as create_connection
    participant SM as SessionManager
    participant REG as ConnectionTypeRegistry
    participant CT as ConnectionType
    participant IO as PTY / serial / socket

    UI->>Cmd: create_connection({type, config})
    Cmd->>SM: create session
    SM->>REG: create(type)
    REG-->>SM: Box<dyn ConnectionType> (unconnected)
    SM->>CT: connect(settings)
    CT->>IO: open
    SM-->>UI: session id
    SM-->>UI: session-lifecycle diff (Connecting → Connected)
```

- Connect progress is reported step by step (see [Connect progress](#connect-progress)) and a
  connect can be cancelled (`cancel_connecting`).
- One connect timeout key, `connectTimeoutSecs`, serves SSH, telnet and FTP
  (`crates/core/src/connection/connect_timeout.rs`). `normalize_connection_settings` accepts the FTP
  backend's older `timeoutSecs` key on read, for the `ftp` type only (a plugin may use
  `timeoutSecs` for its own setting).
- The desktop allows 50 concurrent sessions (`MAX_SESSIONS`), an agent 20.
- Routing is by capability: a type reporting `graphical: true` opens a remote-desktop tab, one
  reporting `terminal: false` a file-browser tab, every other type a terminal tab.

### Connect progress

A backend's `connect()` reports the stage it has reached (`ConnectStage` in
`crates/core/src/connection/connect_progress.rs`) through a task-scoped reporter. Outside a scope
(agent-side connects, tests, the connection probe) a report does nothing, so the `ConnectionType`
trait is unchanged. `app/src-tauri/src/session/connect_progress.rs` scopes the reporter around a
direct connect and emits `connect-progress {connectId, stage, status}`, where `connectId` is
`<tabId>:<retryCount>`.

| Type                      | Stages                                              | Source                                 |
| ------------------------- | --------------------------------------------------- | -------------------------------------- |
| SSH                       | Resolve · Connect · Host key · Authenticate · Shell | `connect-progress`                     |
| Telnet                    | Resolve · Connect · Session                         | `connect-progress`                     |
| Serial                    | Open port · Session                                 | `connect-progress`                     |
| Docker (image not cached) | Pull image · Session                                | `connect-progress`                     |
| Agent-hosted session      | Agent · Start session                               | frontend (the agent reports no stages) |
| RDP / VNC                 | (SSH tunnel ·) Connect · Authenticate · First frame | the graphical session state            |
| Other local types         | Start session                                       | frontend                               |

The frontend keeps the latest stage per tab (`app/src/store/connectProgressBridge.ts`) and derives the
step list and labels (`app/src/utils/connectStages.ts`). One component, `ConnectProgress`
(`app/src/components/ui/`), draws the connect overlay for terminal, file-browser and remote-desktop
tabs: a ring, the stepper, a status line (for example "Trying public key ~/.ssh/id_ed25519") and
the elapsed time. It appears only after 250 ms, so instant local spawns never flash it, and after
20 s it adds "Taking longer than usual — the host may be slow to respond or unreachable".
**Abort** is the one action while busy; a failed, timed-out or aborted connect rests with
**Retry** and **Close tab**.

### Git Bash on Windows

`resolve_git_bash` (`crates/core/src/session/shell.rs`) looks for `bash.exe` in this order, first hit
wins: the Git for Windows registry `InstallPath` (HKCU, then HKLM and its 32-bit view), the
user-scope install under `%LOCALAPPDATA%\Programs\Git`, the sibling of `git.exe` on `PATH`
(winget, Chocolatey, custom installs), a scoop install, then the two `Program Files` locations.
When no Unix shell is detected (`hasUnixShell`, `app/src/utils/gitBashSetup.ts`; a WSL distribution
counts), the shell picker in Settings and the connection editor offers `GitBashSetupDialog`. It
installs nothing itself: **Install in terminal** opens a local tab with
`winget install --id Git.Git -e` typed in (`guideTerminalInstall`), and the second button opens
the official download page. The shell list is detected again afterwards, without a restart.
termiHub never bundles or hosts Git for Windows.

## Output

```mermaid
sequenceDiagram
    participant IO as PTY / serial / SSH
    participant Pump as Output pump
    participant Cap as OutputCapture
    participant UI as terminalDispatcher

    loop while connected
        IO->>Pump: bytes
        Pump->>Pump: coalesce (≤ 32 KiB)
        Pump->>Cap: number bytes, keep last 1 MiB
        Cap->>UI: terminal-output {data, epoch, offset}
        UI->>UI: route by session id, write in rAF batches
    end
```

Output flows through bounded channels; the terminal pauses and resumes the pump with
`set_terminal_output_paused` (see [Desktop backend](desktop-backend.md#async-patterns-and-output-flow-control)).

## Input

`send_input(sessionId, data)` writes to the session's `ConnectionType::write`. For agent sessions
it becomes `connection.input`. Line-ending translation (`set_session_line_ending`), serial local
echo and held initial commands sit on this path. Input typed while a tab is still attaching is
queued and sent once the tab is wired to its session.

## Scrollback replay and live output

A tab that shows a session it did not create (a re-opened background session, a resumed agent
session, a tab moved to another window) repaints the scrollback and then continues with live
output. The two are joined by **position**, never by comparing text, because output repeats:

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

- `OutputCapture` (`app/src-tauri/src/session/output_capture.rs`) numbers every byte a session emits
  and keeps the last 1 MiB; offsets are taken under its lock.
- `epoch` grows with every new stream, so a session re-created under the same id never mixes
  positions with its predecessor. `terminal-exit` names its epoch too, so a late exit of an older
  stream ends nothing.
- A background session is re-created one attach at a time, so its entry and output route belong to
  the same stream.
- Every attach of a daemon-backed agent session replays the agent's buffer; its first chunk
  carries a `replay_id` (see [`connection.output`](../remote-protocol.md#connectionoutput)), and the
  capture starts the session's history there (`app/src-tauri/src/terminal/output_route.rs`).
- `session.getBuffer` says where the agent's buffer ends; the repaint waits (at most 2 s) until the
  capture is that far, so it never stops in the middle of a replay.

## Background sessions

A connection type with `capabilities.persistent` can run a session that no tab shows. A
desktop-hosted background session ends when termiHub quits. Agent-hosted sessions run in session daemons on the
agent host and survive closing termiHub and restarting this computer (see
[Remote agent](agent.md)).

- **Lifecycle.** `start_persistent_session`, `attach_persistent_tab`, `detach_persistent_tab`,
  `stop_persistent_session` and `adopt_persistent_session` (`app/src-tauri/src/commands/session.rs`)
  drive the states stopped, starting, running, attached, stopping and error. Agent sessions are
  keyed `<agentId>:<definitionId>`. Every change is broadcast as `persistent-session-state-changed`.
- **Attach** opens a tab on the running session and replays its scrollback (see
  [Scrollback replay](#scrollback-replay-and-live-output)); several tabs may attach. Closing an
  attached tab detaches it; the last detach leaves the session running.
- **Stop** ends the session; attached tabs stay open, marked disconnected, so their scrollback is
  kept. A session that ends without a Stop moves to error.
- **Markers.** Only agent persistent shells show the ∞, on the agent row and their tab (`Tab.tsx`).
  On the row (`AgentConnectionItem.tsx`) it is the row's one `TreeRowMark` after the name
  (`BackgroundSessionMark.tsx`, #8148), its tone the run state: a spinner while it starts or
  stops, a warning when it failed. The row's one inline action is Start or Attach; Stop is in its
  menu. The status bar's
  `PersistentSessionsIndicator` counts running sessions that no tab in any window shows.

## Reconnection

### Policy

Every automatic reconnect loop uses one retry policy, `RECONNECT_POLICY` in
`crates/core/src/reconnect_backoff.rs` (mirrored in `app/src/utils/reconnectBackoff.ts`). All loops drive the
same pure engine (`reconnect_reducer`) and read their policy from `policy_for(ReconnectKind)`.

| Setting        | Value                    | Meaning                                                     |
| -------------- | ------------------------ | ----------------------------------------------------------- |
| First delay    | 1 s                      | A brief blip recovers almost at once                        |
| Growth         | ×2 per attempt           | 1, 2, 4, 8, 16 s …                                          |
| Delay cap      | 30 s                     | No single wait is longer                                    |
| Attempt budget | 10                       | Then the loop gives up and shows the manual reconnect state |
| Jitter         | up to 50 % shorter       | Each wait is drawn from `[d/2, d]`                          |
| Give-up window | 181 s of waiting at most | The nominal (worst-case) total                              |

Jitter only ever shortens a wait, so the nominal schedule is the worst case and clients dropped by
one outage do not re-dial in lockstep. The random source is injectable; golden vectors under
`crates/core/tests/fixtures/golden/reconnect_backoff/` are replayed by both the Rust and TypeScript
engines. Each attempt is itself bounded by its transport's timeout, so every loop ends in bounded
time.

| Loop (`ReconnectKind`)     | Where                                                     | Policy                              |
| -------------------------- | --------------------------------------------------------- | ----------------------------------- |
| Terminal tabs              | `app/src-tauri/src/session_projection/` (store + redrive) | shared                              |
| Agent transport            | `app/src-tauri/src/terminal/agent_manager.rs` (in-task)   | shared                              |
| SSH tunnels                | `app/src-tauri/src/tunnel/tunnel_manager.rs`              | shared                              |
| Graphical (VNC/RDP)        | `app/src-tauri/src/session/graphical_supervisor.rs`       | shared                              |
| Monitoring (desktop/agent) | `crates/core/src/monitoring/status.rs`                    | shared                              |
| Agent tab first connect    | `app/src/components/Terminal/Terminal.tsx` (create loop)  | shared                              |
| Agent-hosted serial port   | `crates/agent/src/daemon/serial_reopen.rs`                | shared                              |
| FTP file operation         | `crates/core/src/backends/ftp/reconnect.rs`               | override: 3 retries, 100 ms → 1.6 s |

The FTP override retries the one file operation the user waits on after re-opening the control
connection; it must resolve in about a second, not minutes.

### Auto-Reconnect setting

Every type that can recover a dropped connection exposes it as one settings key, `autoReconnect`
(`crates/core/src/connection/auto_reconnect.rs`, mirrored in `app/src/utils/autoReconnect.ts`). An absent
key means the per-type default (`auto_reconnect_default_for`): on for SSH, serial and the graphical
types, off for telnet. The older `resilientReconnect` key is accepted on read and rewritten as
`autoReconnect`. Agent-hosted terminal tabs are always reconnect-eligible through agent session
re-attach. Plugin tabs never are (see [ADR-15](../architecture.md#adr-15-native-plugin-abi-frozen-at-1x)).

### Terminal tabs: the backend redrive

SSH, serial and telnet tabs with Auto-Reconnect on are resilient: when the session drops, the
backend retains the original request and re-creates the session into the same tab on each timer
attempt (`session_projection::redrive`). While it waits, the `session-lifecycle` entry carries the
last attempt's failure as `lastAttemptError`, shown under the countdown.

Before each **serial** attempt the redrive asks
`core::session::serial_reconnect::resolve_reconnect_port` whether the configured device is back:
the configured port name and, where the platform reports one (Linux sysfs, macOS IOKit, the Windows
device tree), the USB identity (VID/PID/serial) remembered from the first open. A missing port, an
unidentifiable device or a different device on the name is a failed attempt; nothing is opened. A
device with a serial number is followed to a new name only when exactly one port carries its
identity.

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

### Agent tabs

- **Transport drops.** A break of the agent's SSH transport is owned by the agent manager's
  in-task loop. While it runs, hosted tabs show "reconnecting" without arming the tab loop; if it
  gives up, the tabs fail. The tab loop only runs for a tab whose session dropped by itself, and
  each attempt makes at most one cold transport connect. So one drop never runs more than one
  policy's worth of re-dials.
- **Re-attach.** A new worker finds the surviving session daemons; the desktop lists and attaches
  them and receives the ring-buffer replay:

```mermaid
sequenceDiagram
    participant Desktop as Desktop backend
    participant Worker as termihub-agent --stdio (new)
    participant SD as Session daemons

    Desktop->>Worker: SSH exec + start agent
    Desktop->>Worker: initialize
    Worker-->>Desktop: capabilities, protocol version
    Desktop->>Worker: connection.list
    Worker->>SD: probe daemon sockets
    Worker-->>Desktop: live sessions
    loop each session
        Desktop->>Worker: connection.attach {session_id}
        Worker->>SD: attach (takes over the daemon)
        SD-->>Worker: ring-buffer replay
        Worker-->>Desktop: connection.output (replay_id), then live output
    end
```

- **Agent-hosted serial.** The port is on the agent host, so the session daemon wraps the serial
  backend in `SerialReopen` when Auto-Reconnect is on. It runs the shared policy itself, asks the
  same resolver with the agent host's port probe, and reports each step (`waiting`, `connecting`,
  `reconnected`, `gaveUp`) to the worker (`MSG_RECONNECT`), which forwards it as a
  `connection.reconnect` notification onto the tab's region entry. Stop closes the agent session
  and cancels the loop.
- **First connect.** Before an agent tab has a session there is nothing to re-attach, so its
  create loop in `Terminal.tsx` retries a failed start under the shared policy and shows
  "Attempt n of 10 · next try in Ns".

### Graphical sessions

The graphical supervisor's engine is the only reconnect authority for VNC and RDP; the core
`SessionStateMachine` only records the attempt it entered, so "Attempt n of 10" cannot drift from
the enforced budget. A session the server ended on purpose (an RDP remote logoff, administrator
disconnect, time limit, or takeover) arrives as `SessionError::ServerClosed` and rests in
`ServerClosed` ("Session ended", manual Reconnect) without a re-dial. A bare RDP disconnect and any
VNC close are ordinary drops. A user's Stop moves the session to `Closed`, which is sticky.

Each `reconnecting` state the supervisor emits while it waits out a backoff carries
`next_attempt_in_ms` and, after a failed attempt, that attempt's reason as `message` and `code`.
The tab shows the same countdown, "Last attempt: …" line and Retry now / Stop reconnecting /
Edit connection actions as a terminal's reconnect strip. Retry now calls
`remote_desktop_retry_reconnect_now`, which ends the current wait at once; outside a wait it does
nothing.

### Dead-peer detection

A peer that vanishes without FIN or RST (cable pull, NAT timeout, VPN drop, sleep) leaves a socket
that never errors. One policy, `TcpKeepalivePolicy` in `crates/core/src/net.rs`, bounds it: **15 s idle,
then a probe every 5 s, dead after 6 unanswered probes**, so a silent peer fails within 45 s
(`dead_peer_bound`) while up to 30 s of probe loss (a Wi-Fi roam, a VPN rekey) is tolerated.

- Used by telnet, SSH, the direct or proxied VNC socket and the RDP sidecar's dial. VNC and RDP
  have no heartbeat of their own; the failed socket becomes an ordinary drop that the graphical
  supervisor turns into Reconnecting. A VNC session through an SSH tunnel relies on SSH keepalive.
- For SSH the per-connection SSH keepalive (`keepaliveIntervalSecs`, default 30 s;
  `keepaliveMaxCount`, default 3) stays the authority; TCP probes only give an earlier verdict when
  the SSH interval exceeds 45 s.
- Linux and macOS set all three values through `socket2`; Windows sets idle and interval via
  `SIO_KEEPALIVE_VALS` and the count via `TCP_KEEPCNT` (Windows 10 1703+; older Windows probes 10
  times, a 65 s bound).

### One wording on every surface

Terminal and graphical tabs show "Connection lost — reconnecting…" with "Attempt n of 10"
(`app/src/utils/reconnectStatus.ts`). A terminal tab names what dropped
(`app/src/components/Terminal/dropCopy.ts`: "Device disconnected" for serial, "Connection closed" for
telnet) and writes timed "— connection lost —" and "— reconnected hh:mm:ss —" lines into the
scrollback. The monitoring status bar shows one badge by precedence: Offline over Reconnecting
over Stale over Paused.

## Shutdown and the last session

**Who saves the last session.** Each native window has its own JS context, so exactly one window
writes `last-session.json` and the others report their layout slice. The backend elects it
(`window::elect_session_saver`): `main` while it exists, otherwise the oldest surviving window. A
window asks through `is_session_saver` on boot and on every `windows-changed` event.

**What a quit does.** A confirmed quit (and on Windows and Linux, closing the last window) runs
`run_app_teardown` (`app/src-tauri/src/lib.rs`) once:

| Step                                                           | Where            |
| -------------------------------------------------------------- | ---------------- |
| Freeze `last-session.json` (`LastSessionManager::finalize`)    | synchronous      |
| Kill running `run-local-process` children (process group)      | synchronous      |
| Stop tunnels, embedded servers, the managed X server, monitors | async runtime    |
| Cancel transfers                                               | async runtime    |
| Close the sessions this process hosts (bounded, 3 s)           | async runtime    |
| Shut down owned background tasks (bounded, 5 s)                | async runtime    |
| Wait for the steps above to finish (bounded, 9 s)              | `RunEvent::Exit` |

The async steps cannot run on the event-loop thread, so `RunEvent::Exit` waits for them on a
condition variable; every wait is bounded. The last session is frozen first, before the teardown
closes tabs. Agent-hosted sessions are not closed: they outlive the desktop by design.

**Containers.** A Docker "new container" session stops its container in `disconnect()`. For a
crash or kill, every container the app creates carries ownership labels (`com.termihub.managed`,
`owner-pid`, `owner-instance`, `owner-host`, `remove-on-exit`), and `session::container_reaper`
removes, at startup, labelled containers whose owner process is gone. Unlabelled containers, ones
owned by a live process or another machine, and ones an unfinished transfer can still resume on are
left alone.
