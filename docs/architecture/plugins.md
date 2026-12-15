# Plugins

A plugin is one `.termihub-plugin` file (a ZIP) with a `manifest.json` and any of: a native
backend library that adds a connection type, JavaScript for protocol parsers and status-bar
widgets, and theme JSON files. How to write one is in [Plugin authoring](../plugin-authoring.md);
the examples are in `examples/plugins/` (`echo-backend`, `log-highlighter`, `clock-widget`,
`solarized-night-theme`).

Decision records: [ADR-15](../architecture.md#adr-15-native-plugin-abi-frozen-at-1x) (ABI),
[ADR-17](../architecture.md#adr-17-plugin-discovery-via-a-curated-signed-index) (index),
[ADR-18](../architecture.md#adr-18-compiled-in-first-party-plugin-publisher-key) (publisher key),
[ADR-19](../architecture.md#adr-19-native-plugins-run-out-of-process-in-an-os-sandbox) (sandbox).

```mermaid
graph TB
    subgraph Desktop["termihub process"]
        PM["PluginManager<br/>crates/core/src/plugin/manager.rs"]
        PH["PluginHost<br/>crates/core/src/plugin/host.rs"]
        REG[ConnectionTypeRegistry]
        BR["Capability bridge<br/>crates/core/src/plugin/sandbox/bridge.rs"]
        PROTO["plugin:// URI scheme<br/>app/src-tauri/src/plugin_protocol.rs"]
        PROJ["plugin-sandbox region"]
    end
    subgraph Runner["termihub-plugin-runner (one per native plugin)"]
        LD["loader + OS confinement"]
        LIB["plugin cdylib<br/>(termihub-plugin-api ABI 1.x)"]
    end
    subgraph WebView
        UI["Plugins view<br/>app/src/components/Plugins/"]
        W["Web Worker sandbox<br/>app/src/plugins/sandbox/"]
    end
    PM -->|enable / disable| PH
    PH -->|PluginConnectionType| REG
    PH <-->|framed IPC| LD
    LD --> LIB
    LD -->|network / file requests| BR
    PH --> PROJ
    PROTO -->|importScripts| W
    UI -->|plugin commands| PM
```

## Package management

`crates/core/src/plugin/` owns the package format and its management:

- **Manifest** (`manifest.rs`): id, version, `apiVersion`, declared extensions, `permissions`,
  `filesystemPaths`, read-only `filesystemReadPaths` and `connectionPolicy`. An invalid manifest
  refuses the install with a typed error.
- **Install, update, remove** (`manager.rs`, `package.rs`, `fat_pack.rs`): a package may hold
  libraries for several platforms; only the current platform's is installed. Install records live
  in `plugin-state.json` (`plugin_state.rs`). Downgrades and signer changes need an explicit
  confirmation (`version_change.rs`, `signer_change.rs`), and the install dialog shows what access
  changes against the installed version (`access_diff.rs`).
- **Signatures and trust**: see [Signing and the trust store](#signing-and-the-trust-store).
- **Discovery and updates** (`plugin_index.rs`, `index_signature.rs`, `update_check.rs`): the
  **Browse…** list and update checks read the curated, signed `docs/plugin-index/index.json` (ADR-17),
  fetched only by the backend (`app/src-tauri/src/commands/plugin_fetch.rs`) and only when the user
  asks. A downloaded package goes through the same install dialog as **Install from file…**.

### Signing and the trust store

- **Signature** (`signature.rs`): a signed package carries a root `signature.json` with a
  per-entry SHA-256 map of every other entry and one Ed25519 signature over a canonical payload
  (domain tag `termihub-plugin-signature/v1`, algorithm, `keyId`, then the sorted name/digest
  pairs). Verification needs an exact set match: a changed, missing or unlisted entry fails.
  Extraction re-checks every written entry against the verified map, so the bytes on disk are
  the bytes that were signed.
- **Verdicts** (`TrustLevel` in `security.rs`): `Verified` (trusted key), `Signed` (valid,
  unknown key), `Untrusted` (unsigned) and `Tampered` (any invalid or malformed signature, never
  downgraded to unsigned). Only `Tampered` blocks without an override.
- **Trust store** (`trust_store.rs`): `<app-data>/plugins/trust-store.json`, so portable mode
  applies. Trust is trust-on-first-use plus explicit pinning: installing a package from an
  unknown key shows its fingerprint (`sha256:` of the public key), and accepting pins the key.
  Users list and revoke pinned keys under **Settings → Plugins → Trusted publishers**
  (`TrustedPublishersSettings.tsx`). An unreadable store falls back to the bundled keys only.
- **Bundled first-party key** (ADR-18): `crates/core/keys/first-party-publisher.pub.pem` is compiled
  in and seeded as `Bundled` on every load. It cannot be revoked, and no other key can be pinned
  under its id. The file may hold several keys for a rotation overlap.
- **Load-time check** (`host.rs`): a native plugin whose signing key is no longer trusted
  (revoked, or not the key it was installed with) or whose library no longer matches the
  install record in `plugin-state.json` is refused.
- **Tools**: `termihub-plugin-keygen` and `termihub-plugin-sign` (`crates/core/src/bin/`) create a
  publisher key and sign a package; `scripts/package-plugin.sh --sign` wraps the latter.

The Plugins view (`app/src/components/Plugins/`) is an activity-bar view; plugin backups are a section
of the unified backup (see [Workspaces, settings and backup](workspaces.md#trusted-host-keys-and-plugins)).

## Native plugins

A native plugin adds a terminal connection type. `PluginHost` loads it into a dedicated
`termihub-plugin-runner` process and registers a `PluginConnectionType`
(`crates/core/src/plugin/connection.rs`) in the connection-type registry, so its settings form is
rendered from the schema it reports, like every built-in type. Plugin backends are terminal-only:
no file browser, monitoring, graphical surface or agent hosting.

```mermaid
sequenceDiagram
    participant UI as Plugins view
    participant PH as PluginHost
    participant RN as termihub-plugin-runner
    participant LIB as Plugin library
    UI->>PH: enable (after trust acknowledgement)
    PH->>PH: verify runner digest, derive SandboxPolicy
    PH->>RN: spawn with private IPC channel
    RN->>RN: confine itself (Seatbelt / landlock + seccomp / AppContainer)
    RN-->>PH: SandboxReport (enforced layers)
    RN->>LIB: load, check ABI + toolchain
    RN-->>PH: PluginInfo + settings schema
    PH->>PH: register PluginConnectionType
    Note over PH,RN: sessions multiplexed by host-assigned id
```

- **ABI** (`crates/plugin-api/`): the frozen `#[repr(C)]` contract at 1.1. The loader checks the ABI
  version and, for 1.1+, that the plugin's rustc and panic strategy match the host's record
  (`plugin-runner` loader, `crates/core/src/plugin/abi_check.rs`).
- **Runner** (`crates/plugin-runner/`): the library half (`ipc/` framing, loader) is shared with core;
  everything that maps a library or confines the process compiles only with its `runner` feature.
  The runner ships as a Tauri `externalBin`, and a release build checks it against a digest
  compiled into the app (`crates/core/src/plugin/sandbox/locate.rs`; see
  [Build](build-and-ci.md#artifacts)).
- **Sandbox host** (`crates/core/src/plugin/sandbox/`): `SandboxedPluginHandle` spawns, respawns after an
  idle reap or crash and stops the runner; `SandboxedPlugin` validates every frame from the runner
  as an untrusted peer and caps its output rate; a watchdog and `CrashBudget` restart a crashed or
  hung runner up to three times, then disable the plugin.
- **Capability bridge** (`bridge.rs`, `proxy.rs`): declared network and filesystem access is
  served by the host. Approved sockets are handed to the runner; target addresses pass
  `core::network::address_guard`; every refusal is recorded as a `BridgeDenial` and shown as a
  toast (`PluginDenialToasts.tsx`).
- **Trust** (`native_trust.rs`): native plugins are off by default. Enabling one needs an
  acknowledgement bound to the library hash and the approved access; reduced isolation needs a
  separate acknowledgement. The runner always receives that approved hash and re-checks the
  library through a pinned handle across its `dlopen`, for signed and unsigned plugins alike, so
  bytes replaced after the trust check are refused (#7686).
- **Status**: the shared `plugin-sandbox` region publishes each plugin's isolation badge, process
  state and recent denials (`app/src-tauri/src/plugin_sandbox_projection/`).

### Runner lifecycle and IPC

- **One runner per enabled plugin**, not per session: the library is loaded once and
  `termihub_plugin_init` runs once, so a plugin keeps its global state across sessions. Sessions
  are multiplexed over the runner's single channel by a host-assigned session id.
- **Idle reap**: five minutes after the last session closes the host sends `Shutdown` and the
  runner exits. The next session respawns it and re-verifies the runner and library digests.
- **Stop** (disable, revoke, uninstall, quit): every session is closed, then `Shutdown`, each
  with a 2 s deadline, then the runner is killed. The host never waits on a plugin without a
  deadline.
- **The runner never outlives the host**, even while a plugin call blocks its main loop. It exits
  on EOF of its channel; EOF also arms a 2 s grace timer on the reader thread that ends the
  process hard (`_exit`, `TerminateProcess` on Windows) if the main loop has not finished by
  then. Linux adds `PR_SET_PDEATHSIG`, Windows a kill-on-close job object, and macOS a thread
  that waits on a `kqueue` `NOTE_EXIT` for the host (polling `getppid()` as a fallback).
- **Hang and crash**: the host pings every 5 s; no answer within 10 s counts as a crash. A crash
  ends only that plugin's sessions with the crash overlay; sessions are not recreated
  automatically. The fourth crash within 10 minutes disables the plugin until it is re-enabled.
- **Limits** (set by the host, never by the manifest): 512 MiB address space on Linux, 512 MiB
  committed memory on Windows, a polled 1 GiB resident-size cap on macOS, 256 descriptors (not
  on Windows), no child processes.
- **Transport** (`spawn.rs`): on Unix one end of a socketpair, inherited as descriptor 3; on
  Windows a private named pipe whose DACL admits only the user and the plugin's AppContainer.
  There is no filesystem rendezvous path. The environment is scrubbed (no `SSH_AUTH_SOCK`, no
  `TERMIHUB_*`); stderr goes to the plugin's rate-limited log.
- **Framing** (`crates/plugin-runner/src/ipc/`): `[u32 BE length][u8 kind][payload]`, at most 1 MiB.
  `Input` and `Output` carry a session id and raw bytes; control kinds carry MessagePack.
  Bridge sockets pass as `SCM_RIGHTS` on Unix and `DuplicateHandle` on Windows, with a byte
  proxy as the fallback for a socket that cannot be passed.
  The host keeps its own handle on every passed socket and shuts it down when the plugin
  releases it, its session closes or the runner exits. The shutdown ends the runner's copy too, so
  a session's connections end with the session on every OS, and a plugin cannot hold more live
  connections than its `maxConnections`.
- **Asynchronous on the host side**: `write_input` and `resize` are queued with backpressure,
  and a plugin error arrives later as a session error. The plugin itself still sees the
  synchronous ABI.

The performance budget the out-of-process host is graded against is in
[Performance tests](../testing/performance.md#plugin-sandbox-performance-budget).

## JavaScript plugins

JavaScript plugins (protocol parsers over terminal output, status-bar widgets) are
**experimental** and run only when the user opts in under Settings.

- `app/src/plugins/frontendPlugins.ts` hands each active plugin's entry points, as URLs on the
  app-controlled `plugin://` origin, to the sandbox host. The protocol handler
  (`app/src-tauri/src/plugin_protocol.rs`) serves them wrapped in a per-plugin loader, so every
  registration is attributed to its plugin and removed on unload.
- The scripts run in one **Web Worker** (`app/src/plugins/sandbox/pluginSandboxWorker.ts`) with no DOM,
  no `window` and no Tauri IPC. Widgets are sent to the main thread as descriptors
  (`widgetNode.ts`, `statusBarWidgetStore.ts`), never as markup.
- Parsers run through an **ordered asynchronous pipeline** in `pluginSandboxHost.ts`: each output
  chunk takes a slot, and slots drain strictly in order. A per-session backlog cap and a
  head-of-line watchdog pass chunks through unchanged when a parser falls behind or hangs. With no
  parser registered, terminal output never enters the pipeline.
- Turning the opt-in off unloads every frontend plugin live.

Theme files in a package are registered as ordinary themes and run no code.
