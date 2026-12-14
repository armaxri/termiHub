# Remote Desktop and X11

termiHub shows remote graphical desktops in a tab (VNC and RDP, experimental) and forwards single
remote X11 applications to a local X server.

## VNC and RDP sessions

A graphical connection type reports `Capabilities::graphical = true` and `terminal = false`, and
flows through the same registry, editor, sidebar and credential store as every other type. Its
surface is the `GraphicalBackend` trait (`core/src/connection/graphical.rs`), the framebuffer
sibling of the byte-stream `ConnectionType`: a stream of protocol-agnostic frame and cursor
updates, an input channel, pixel resize and clipboard. Decoding happens in Rust, so the frontend
(`src/components/RemoteDesktop/`) is protocol-blind.

```mermaid
graph LR
    subgraph Desktop["termihub"]
        UI["RemoteDesktop canvas<br/>(src/components/RemoteDesktop/)"]
        GM["graphical_manager +<br/>graphical_supervisor<br/>(src-tauri/src/session/)"]
        VNC["vnc/ backend<br/>(vnc-rs fork)"]
        RDPA["rdp_sidecar/ adapter"]
        GM -->|"binary frame channel<br/>(ArrayBuffer, RGBA or JPEG rects)"| UI
        UI -->|input, resize, clipboard| GM
        GM --> VNC
        GM --> RDPA
    end
    RDPA <-->|"framed IPC on stdio"| SIDE["termihub-rdp-helper<br/>(IronRDP)"]
    VNC -->|"RFB (direct, proxied<br/>or over an SSH tunnel)"| VS[VNC server]
    SIDE -->|RDP| RS[RDP server]
```

- **VNC** (`core/src/backends/vnc/`) is built on the in-tree `vendor/vnc-rs` fork (VeNCrypt over
  rustls, bounded cut-text, hostile-server hardening; see [Supply chain](../supply-chain.md)). It
  can connect directly, through a proxy, or through an SSH tunnel.
- **RDP** runs in a separate process, `termihub-rdp-helper` (`rdp-sidecar/`), spawned per session.
  IronRDP's CredSSP crypto and russh pin incompatible RustCrypto pre-releases, so IronRDP lives in
  a crate outside the workspace with its own `Cargo.lock`; core keeps only the adapter
  (`core/src/backends/rdp_sidecar/`), which links no RDP crate. The sidecar handles NLA, server
  redirection (at most 3 hops, with a certificate trust gate on each new host before credentials
  are sent), clipboard (CLIPRDR), drive redirection, monitors and audio (`rdpsnd`).
- **Frames** cross to the WebView over a per-session `tauri::ipc::Channel` as raw binary messages
  (`src-tauri/src/session/remote_desktop_frames.rs`), not JSON.
- **Reconnect** is owned by the graphical supervisor (see
  [Sessions](sessions.md#graphical-sessions)). Server-ended sessions are not re-dialled.
- **File transfer** to the remote desktop uses a linked SSH connection or the RDP drive channel
  (`graphical_file_channel.rs`, `graphical_linked_ssh.rs`). Host-key trust for RDP certificates is
  kept in `rdp_trust_store.rs`.

| Capability          | RDP                                   | VNC                   |
| ------------------- | ------------------------------------- | --------------------- |
| Framebuffer + input | Yes                                   | Yes                   |
| Clipboard (text)    | Yes (CLIPRDR)                         | Yes (RFB cut-text)    |
| Audio output        | Yes (`rdpsnd`, played by the sidecar) | No                    |
| Auto-reconnect      | Yes (`autoReconnect`)                 | Yes (`autoReconnect`) |

VNC has no audio because RFB (RFC 6143) defines no standard audio channel; the server-specific
extensions are absent from common servers. Users who need sound use RDP.

## X server provisioning (SSH X11 forwarding)

SSH **X11 forwarding** renders a remote GUI app as a native window on the machine running
termiHub, which needs a **local X server**. The provisioning subsystem (concept
[`x-server-provisioning.html`](../concepts/implemented/x-server-provisioning.html)) makes one
available, forwards to it and tears it down cleanly, with the strategy chosen per platform (see
[ADR-10](../architecture.md#adr-10-per-platform-x-server-provisioning)).

### Where it lives

The subsystem straddles the core/desktop boundary because core cannot provision servers itself — process lifecycle, VcXsrv acquisition, and the native install flows are desktop concerns:

| Layer                                                  | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/src/backends/ssh/x11.rs`                         | The fallback forwarding mechanism (russh reverse `tcpip_forward` → local X socket/TCP, plus typed `DISPLAY`/`xauth` setup) for a server that refuses `x11-req`, the `XServerProvisioner` **seam** (trait + `set_x_server_provisioner`), `ResolvedXServer`/`XServerLease`, and the no-provisioner fallback `detect_local_x_server` for a user-run server                                                                                                                   |
| `core/src/backends/ssh/x11_req.rs`                     | The primary mechanism: `x11-req` on the shell channel with a random fake MIT-MAGIC-COOKIE-1, so sshd sets `DISPLAY` and runs `xauth`; each server-opened `x11` channel (accepted by the handler only while the session holds its X11 grant) has its setup checked for the fake cookie and rewritten with the real one before reaching the local X server                                                                                                                  |
| `core/src/backends/ssh/x11_untrusted.rs`               | Untrusted forwarding (per-connection `x11Untrusted`, default `DEFAULT_X11_UNTRUSTED`): `xauth generate … untrusted timeout N` into a private temp authority file yields the cookie used as the real one on either path; new X11 connections are refused after the per-connection `x11UntrustedTimeoutMins` (default `UNTRUSTED_X11_TIMEOUT`, `0` = no limit; OpenSSH `ForwardX11Timeout`); no SECURITY extension or no `xauth` means no X11 for the session (fail closed) |
| `src-tauri/src/terminal/xserver/`                      | The desktop provisioner: `orchestrator` (cross-platform decision), `manager` (managed-server lifecycle + session refcount), `windows` (VcXsrv resolve + winget install), `macos` (XQuartz), `linux_gap` (Linux hint classifier), `consent` (connect-time gate), `auth` (MIT cookie)                                                                                                                                                                                       |
| `src-tauri/src/commands/xserver.rs`                    | Tauri command surface: `x_server_status`, `x_server_ensure`, `x_server_stop`, `x_server_install_dependency`, `x_server_connect_consent_reply`                                                                                                                                                                                                                                                                                                                             |
| `src/components/OpenConnections/XServer*`, `Settings/` | Frontend: settings toggles (`provideXServerAutomatically`, `stopXServerWhenIdle`), the Open Connections **X servers** section, the manual **Set up** dialog, and the connect-time consent dialog                                                                                                                                                                                                                                                                          |

Core stays transport-only: at startup the desktop registers `XServerProvisionerImpl` via `set_x_server_provisioner`, and `SshConnector` consults it whenever `enable_x11_forwarding` is set. With no provisioner registered (core standalone / tests), behavior is unchanged — the forwarder falls back to detecting a user-run server.

### Per-platform strategy

- **Windows — install VcXsrv via winget.** No native X server exists, so termiHub provisions one. `windows.rs` resolves the winget-installed `vcxsrv.exe` and, when it is absent, runs `winget install -e --id marha.VcXsrv …` (`WINGET_INSTALL_VCXSRV_COMMAND` in `xserver/types.rs`) after a connect-time consent prompt — or the user installs it manually. termiHub does **not** bundle, host, or redistribute a VcXsrv binary. The installed server runs as a separate process; a user-run/already-running VcXsrv is adopted via the TCP probe.
- **macOS — detect + guide XQuartz.** macOS cannot embed an X server. `macos.rs` detects XQuartz (`/opt/X11`, `/Applications/Utilities/XQuartz.app`); on connect it best-effort launches it (`open -a XQuartz`) and polls for readiness (≤ ~4 s, cancellable). An install **never runs silently** — only the explicit `x_server_install_dependency` action runs `brew install --cask xquartz` (or returns xquartz.org guidance when Homebrew is absent).
- **Linux — native X, guide-only.** termiHub never bundles or installs anything. It adopts the running server; when forwarding fails, `linux_gap.rs` snapshots the environment (`DISPLAY`, `WAYLAND_DISPLAY`, sockets, `Xwayland`/`Xorg` on PATH, Flatpak/Snap sandbox) and classifies the gap into a **targeted, actionable hint** (install XWayland; grant the `--socket=x11` sandbox permission; start a graphical session / Xvfb) rather than a generic error.

### Managed-server lifecycle

At most one managed X server exists per termiHub instance, shared across sessions and reference-counted. The manager either **adopts** an already-reachable server (TCP `127.0.0.1:6000`, never terminated by termiHub) or, on a provider platform, **spawns** one on the first free display with a fresh MIT-MAGIC-COOKIE-1 (falling back to loopback-only `-ac`). Each X11-forwarding session holds a RAII `SessionGuard`; when the last one drops **and** "shut down when idle" is set, a termiHub-spawned server is stopped — so a clean disconnect leaves **no orphan process**.

```mermaid
stateDiagram-v2
    [*] --> Absent
    Absent --> Adopted: external server<br/>reachable on port 6000
    Absent --> Running: spawn managed<br/>(Windows / provider)
    Absent --> Failed: no server + typed<br/>per-platform error
    Adopted --> Adopted: sessions acquire / release<br/>(never terminated)
    Running --> Running: reuse across sessions<br/>(refcount > 0)
    Running --> Absent: refcount → 0 &&<br/>stop-when-idle
    Failed --> Absent: retry / dependency installed
    Running --> [*]: app exit (child reaped)
```

### Connect-time consent handshake

Downloading an X dependency on someone's behalf requires consent. On a first-time, download-backed Windows connect with automatic provisioning **undecided** and no server already present, the provisioner pauses the connect: it emits `x-server-consent-needed`, streams `x-server-progress`, and awaits the frontend's `x_server_connect_consent_reply`. **Enable** provisions and persists the decision (later connects never re-prompt); **Not now** continues the SSH connection without X forwarding; **Stop** while the prompt is up aborts the connect promptly. macOS/Linux never download, so they never prompt — they only gain progress feedback.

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

### Connect-time failure surface

A provisioning failure never fails the SSH connect: the session opens without forwarding. So the user still learns why, the provisioner also emits `x-server-connect-failed` carrying the typed `XServerError` (kind, message, dependency, install hint/mode) once per affected connect — never for a connect the user aborted. The app-root `XServerConnectConsent` turns it into one persistent toast ("X11 forwarding unavailable", the message plus any install hint, e.g. installing XWayland on a Wayland-only Linux session) whose action opens the shared X server error screen with its Install / Retry recovery. When the consent dialog is already driving that connect's provisioning, the typed error goes into its error screen instead of a toast.
