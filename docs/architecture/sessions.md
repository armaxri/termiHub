# sessions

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

## Session Reconnection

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

## Auto-Reconnect Setting (PARITY-008)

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

## Unified Connect Timeout (PARITY-006)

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

## Dead-Peer Detection (TCP keepalive, #7302)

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

## Reconnect Policy (SM-020)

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

## Scrollback replay and live output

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

## App Shutdown and the Last Session (#7303, #7304)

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
