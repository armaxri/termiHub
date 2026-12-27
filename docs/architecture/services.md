# Services and Tools

A **service** is something long-lived that listens for or forwards traffic: an SSH tunnel or an
embedded HTTP, FTP or TFTP file server. Services can run on this computer or on a remote agent and
share one model and one sidebar (`app/src/components/ServicesSidebar/`). **Tools** are network
diagnostics and HTTP monitors. System monitoring of SSH and agent hosts is described at the end.

```mermaid
graph TB
    subgraph Desktop
        SS[Services sidebar / editors]
        TUN[TunnelManager<br/>app/src-tauri/src/tunnel/]
        ESM[EmbeddedServerManager<br/>app/src-tauri/src/embedded_servers/]
        HS[HostedServices<br/>app/src-tauri/src/agent_service/]
        RT["tunnels region"]
        RS["services region"]
    end
    subgraph Core["termihub-core"]
        CT[tunnel/]
        CE[embedded_servers/]
    end
    subgraph Agent["termihub-agent"]
        AT[tunnel/]
        AS[service/]
    end
    SS --> TUN & ESM
    TUN --> CT
    ESM --> CE
    TUN --> RT
    ESM --> RS
    TUN & ESM -->|host = agent| HS -->|JSON-RPC| AT & AS
    AT --> CT
    AS --> CE
```

## SSH tunnels

Three kinds: **local** forwarding (a remote service on a local port), **remote** forwarding (a
local service on the remote host) and **dynamic** forwarding (a SOCKS proxy through the remote
host). Tunnels live in `tunnels.json`, are independent of terminal sessions, and can start with the
app (`autoStart`) or with their SSH connection (`startWithConnection`).

```mermaid
sequenceDiagram
    participant UI as Tunnel editor
    participant Store as Zustand store
    participant TM as TunnelManager
    participant Pool as SSH session pool
    participant SSH as SSH connection

    UI->>Store: save tunnel
    Store->>TM: tunnel.create intent → tunnels.json
    UI->>Store: start tunnel
    Store->>TM: tunnel.start intent
    TM->>Pool: get_or_create_session(sshConnectionId)
    Pool-->>TM: pooled SSH session
    alt local
        TM->>TM: bind local port, forward each connection via direct-tcpip
    else remote
        TM->>SSH: tcpip-forward request, forward incoming connections locally
    else dynamic
        TM->>TM: bind local SOCKS listener, one direct-tcpip channel per request
    end
    TM-->>UI: status + stats diffs on the tunnels region
```

- **Session pool.** Tunnels to the same host share one pooled SSH session (and jump-host gateways
  are shared process-wide), separate from terminal sessions. A tunnel keeps running when the
  terminal that started it closes.
- **SOCKS.** The dynamic forwarder serves SOCKS5 (RFC 1928, `CONNECT`, no auth; IPv4, IPv6 and
  domain targets) and SOCKS4/4a on the same listener, picked by the first byte, like `ssh -D`.
  Domain names are resolved by the SSH server. A refused SSH channel maps to the closest SOCKS
  reply (0x02 not allowed, 0x04 unreachable, 0x07 unsupported command; SOCKS4 0x5B). Both share a
  handshake timeout and a concurrent-connection cap.
- **Per-connection forwards.** The SSH connection editor's Port Forwarding section lists the
  tunnels bound to that connection (the same `tunnels` region). When a session for the connection
  connects, `tunnel.startForConnection` starts each bound tunnel with `startWithConnection`;
  starting is idempotent.
- **Chained tunnels.** A companion tunnel follows its parent and is never started directly.
- **Missing connection.** Deleting an SSH connection stops its tunnels and leaves them in the
  derived `missingConnection` status until they point at an existing connection again
  (`app/src-tauri/src/tunnel/connection_refs.rs`).
- **Reconnect** follows the shared policy (see [Sessions](sessions.md#policy)).

### Tunnel lifecycle

A supervisor task per running tunnel watches the pooled SSH session's liveness and the forwarder's
accept loop; either ending means the tunnel is down.

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Connecting: Start
    Connecting --> Connected: forwarder bound
    Connecting --> Error: bind or sign-in failed
    Connecting --> Disconnected: Stop
    Connected --> Reconnecting: session died, reconnect on
    Connected --> Error: session died, reconnect off
    Reconnecting --> Connecting: backoff elapsed
    Reconnecting --> Error: attempts used up
    Reconnecting --> Disconnected: Stop
    Connected --> Disconnected: Stop
    Error --> Connecting: Start / Retry
    Error --> Disconnected: Stop
```

- The manager keeps the last error per tunnel until a successful start, a stop or a retry, so the
  `Error` state and its reason survive a window reload.
- Stop always wins: it cancels a pending reconnect before the next attempt. App shutdown cancels
  every reconnect loop.
- When a pooled session dies, every tunnel on it goes down; each supervisor drops its pool guard,
  so the session is closed once.
- Agent-hosted tunnels add `Waiting`, `Stopping` and `NotReachable` (see
  [Services on agents](#services-on-agents)); `missingConnection` is described above.

### Tunnel endpoints

"Local" and "remote" keep their SSH meaning: they are relative to the **tunnel host**, the machine
that runs the SSH client. That is this computer or, for a tunnel stored on an agent, the agent.
The listen socket of a local or dynamic forward is on the tunnel host; that of a remote forward is
on the SSH server, and its target is resolved from the tunnel host. The agent reports where its
socket ended up as `reachableFrom` (`agentOnly`, `agentLan`, `sshServer`); the full rules are in
[Remote protocol → Agent-hosted tunnels](../remote-protocol.md#agent-hosted-tunnels-tunnel).

An agent-hosted local or dynamic forward bound to loopback is reachable only from the agent. It is
allowed, and the bind is never widened by itself. The tunnel editor shows a non-blocking note with
two fixes: widen the bind, or chain a hop to this computer.

**Chained hop.** Chaining (`app/src/utils/tunnelChain.ts`) creates a **companion**: a tunnel on this
computer, always a local forward, whose SSH connection is the one that reaches the agent and whose
target is the parent's loopback port on the agent. It listens on this computer's `127.0.0.1` at
the parent's port, so `localhost:<port>` works here and nothing is exposed on the agent's network.

- The link is stored only on the companion (`companionOf`, id `<parent>-hop`); chaining twice
  never creates a second companion.
- The companion runs only while its parent is `Connected` (`companion_action` in
  `tunnel_manager.rs`): it starts when the parent connects and is stopped when the parent leaves
  `Connected`, except for `NotReachable`, where the parent may still forward.
- Stopping the parent stops the companion first; deleting the parent deletes the companion.
  Deleting the companion removes only the link.
- A deleted tunnel, with its companion, is kept in memory for two minutes with its place, folder
  and unknown fields; the `tunnel.restore` intent puts it back there.

## Embedded servers

`crates/core/src/embedded_servers/` provides HTTP (axum + tower-http), FTP (libunftp behind a front
relay) and TFTP file servers on the core `Service` trait. The desktop hosts them through
`EmbeddedServerManager`; an agent through `crates/agent/src/service/`. Saved servers are published
(without passwords) in the `services` region, which commands write; while a server runs, its
traffic is published once a second.

- Each server serves only paths inside its shared folder after every symlink is followed
  (`confine.rs`); TFTP uploads use the same partial-then-rename as transfers.
- Per-client limits, an auth guard and an access log are shared (`client_limits.rs`,
  `auth_guard.rs`, `activity.rs`).
- Saved servers live in `embedded_servers.json`; their passwords are in the credential store.
  Servers with `autoStart` start with the app, and every running server stops when the app exits.
- A server shared from the file browser is `temporary` and forgotten (with its passwords) at the
  next start. A deleted server is kept in memory for two minutes so Undo restores it; the
  credential store forgets its password at once.

### FTP server front relay

libunftp buffers a control line without bound and accepts only a concrete `TcpStream`, so it never
faces the network. The front relay (`crates/core/src/embedded_servers/ftp_relay.rs`) owns the public
sockets and runs one libunftp server per session on loopback in PROXY-protocol mode.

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

- **Control-line cap.** Only complete lines are forwarded; a line over 8 KiB
  (`MAX_CONTROL_LINE`) gets `500` and the connection closes.
- **Pre-login timeout.** No completed login within 30 s (`PRELOGIN_TIMEOUT`) gets `421`.
- **Session caps.** At most `maxConcurrentSessions` (default 32), and a quarter of that (at least 2) per client IP; excess connections get `421`.
- **Real client address.** The relay sends a PROXY v1 header with the client address, so the
  access log and authenticator see the real client.
- **Passive ports.** libunftp reserves a port and announces it in `227`; the relay binds a
  listener on demand (the reserved port or the next free one in range) and rewrites the reply.
  `EPSV` is translated to `PASV` and the reply to `229`. A passive listener forwards only a
  connection from the control connection's IP, within 15 s.
- **Relay-only loopback hop.** The relay binds each session's loopback listener itself and hands
  it to libunftp (`Server::listen_with_listener`), and libunftp accepts only connections whose peer
  address the relay recorded (`proxy_protocol_peer_filter`). A local process cannot spoof a client
  address or skip the cap. On Windows a same-user process using `SO_REUSEADDR` could in principle
  race the relay's bind; each recorded address is accepted once.
- **Shutdown.** Every per-session server shares one shutdown signal (2 s grace); the relay waits
  up to 3 s, then aborts the rest.
- **No FTPS.** The relay inspects plaintext (line boundaries, `227` replies). FTPS would need TLS
  termination in the relay.

## Where a service runs

A tunnel, embedded server or HTTP monitor stores its machine in its own entry (`host`,
`crates/core/src/util/service_host.rs`): absent or `thisComputer` is the desktop, `agent` names an agent
by id. The rule is **the right machine or not at all**:

- Only a host that reads as this computer gets a local listener. Servers check it at the start of
  `EmbeddedServerManager::start_server` and again before binding; tunnels need a `RunsHere` proof
  (`tunnel/host.rs`).
- An agent that is removed, offline, too old or refuses, and a host value this build cannot read,
  start nothing; the reason stays on the row until a stop, save or successful start. Unreadable
  values are kept verbatim through save, backup and restore.
- Moving a running service stops it where it ran; it does not start on the new machine by itself.
- Services and network tools share one resolver (`app/src-tauri/src/run_location.rs`): this computer
  uses the local service or tool registry, an agent the `service.*` / `tool.*` RPCs. A capability
  marked desktop-only (credentials and the keychain, for example) is never offered an
  agent.

### Services on agents

`HostedServices` (`app/src-tauri/src/agent_service/hosted.rs`) is the desktop's one record of its
services on agents, for tunnels, file servers and HTTP monitors
(`app/src-tauri/src/network/agent_monitors.rs`). Only the agent can say a service runs, so the record
keeps the states apart:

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

- **Waiting** is only for automatic starts (with the app, with a connection, a returning
  tunnel); a start the user presses is refused with the reason instead.
- **A stop wins.** It is owed until the agent confirms it, across a move or delete, and persisted
  in `*_owed_stops.json` beside the configs so it is sent when the agent is back. A stop during a
  start is sent at once; the agent cancels the start or stops what it started.
- **One start at a time** per service, under one lock; answers about an earlier run are dropped by
  sequence number. A start without an answer may have worked; `running: false` ends that doubt only
  after 30 s.
- **After an app restart**, each service stored on an agent is asked about once that agent
  connects: one still running is taken over; one the user stopped, moved or deleted meanwhile is
  stopped there.
- A reconnecting agent is connected but not reachable (`AgentRpcClient::is_reachable`); requests
  are not queued for it.

### One model per service row

`app/src/utils/serviceModel.ts` turns a config, its state and the surrounding machines into one pure
`ServiceModel`; components only render it:

- **States**: both kinds map onto the same nine states, words, dots and run buttons
  (`serviceState.ts`). Rows are grouped and ordered by `serviceRows.ts`; rows that need the user
  come first.
- **Address** (`serviceAddress.ts`): shown only while running and only as something a person can
  type; a wildcard bind becomes the listening machine's address.
- **Next steps** follow the typed cause the backend sends (`ServiceCause` in
  `crates/core/src/util/service_cause.rs`: port in use, agent offline, store locked, connection), never
  its wording: "Check again" (`poll_now`), "Use another port", "Connect agent". A tunnel keeps its
  typed connect failure (sign-in refused, host key not trusted, timeout, remote port refused), and
  forwarders count refused targets.
- **Editing** is a tab (`app/src/components/ServiceEditor/`); **Activity** is its second sub-tab
  (`app/src/components/ServiceActivity/`): counters, a ring of 200 state-change events per service
  (`app/src-tauri/src/agent_service/events.rs`, in memory) and a file server's access log.

## Network tools

`crates/core/src/network/` implements ping, ping sweep, port scan, open ports, traceroute, DNS lookup and
Wake-on-LAN on the core `Tool` trait. The desktop runs them through `app/src-tauri/src/network/`
(`tool_runner.rs`, per-tool history, Wake-on-LAN targets); an agent runs them via streaming
`tool.start` (`crates/agent/src/network/`) so a scan originates from the agent's network. The UI is
`app/src/components/NetworkTools/`. `core::network::address_guard` is the shared blocked-address check
(also used by HTTP monitors against SSRF and by the plugin capability bridge).

## HTTP monitors

An HTTP monitor (`crates/core/src/monitoring/http_monitor.rs`) polls a URL and records up/down history
(`app/src-tauri/src/network/monitor_history*.rs`); app-wide toasts report changes.

- **Observer gate.** A tick checks only when not paused and at least one subscriber holds the
  monitor's event channel. The desktop bridge stays subscribed for the monitor's lifetime, so a
  started monitor **keeps checking in the background** (toasts and history consume it) until
  paused or stopped. Saved monitors load stopped; starting is the opt-in.
- **On an agent**, the agent drains results into a latest-result slot read by `service.status`.
  When the last desktop detaches, the agent drops the drain and the gate idles the monitor; on
  `initialize` it resumes within one interval. Embedded servers keep running regardless.
- A `--listen` agent shares one service registry across its connections and idles a monitor only
  when the last client leaves; a `service.start` for an instance already running with the same
  config returns its status.

## System monitoring

Status-bar monitoring of SSH, Docker and agent hosts uses the core collectors
(`crates/core/src/monitoring/`), driven by `app/src-tauri/src/session/monitoring_controller.rs` and published
in the shared `system-monitors` region.

- The region keeps a bounded ring of recent samples per live monitor (`history`), so a new window
  or a remounted status bar draws the existing history from its first snapshot.
  `monitor.open` starts an empty ring; `monitor.close` drops it (the last stats of the 32 most
  recently closed monitors are kept).
- Each sample is published as one `add /history/<key>/<index>` plus one `remove` per eviction;
  the ring is sent whole only on open (see [incremental publish](projection.md#incremental-publish)).
- `MONITOR_HISTORY_CAPACITY` is 90 samples (three minutes at the default 2 s cadence, the points
  a sparkline draws), about 225–430 KB of backend memory per live monitor.
- Each monitor is keyed by its terminal session id and has its own collector loop and state, so
  several hosts are monitored at once. The status bar shows the active tab's monitor; Open
  Connections lists all of them, each with its own close, pause and retry.
- The collector (`crates/core/src/monitoring/status.rs`) runs one collect at a time, each bounded by a
  10 s timeout. Its states: `connecting`, `live`, `stale` (two failed collects in a row; the last
  stats stay but are dimmed), `reconnecting`, `offline` (attempts used up, or the host answers
  with output that cannot be parsed; waits for a manual retry) and `paused` (collection stops,
  the transport stays open). The reason travels with the status, so a lost connection and an
  unreadable answer are told apart.
- Monitoring reconnects with the shared policy; the status bar shows one badge by precedence:
  Offline, Reconnecting, Stale, Paused.
