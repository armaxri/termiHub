# services

## SSH Tunnel Lifecycle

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

### Per-connection port forwards (PROD-023)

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

## Where a Service Runs (#6028)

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

## What a Service's Row Says (#6028)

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

## One Model of a Service (#6028)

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

## Embedded FTP Server Front Relay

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

## System-Monitor History Retention (#3204)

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

## HTTP Monitor Background Polling (#2811)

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
