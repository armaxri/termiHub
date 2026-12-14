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
        PM["PluginManager<br/>core/src/plugin/manager.rs"]
        PH["PluginHost<br/>core/src/plugin/host.rs"]
        REG[ConnectionTypeRegistry]
        BR["Capability bridge<br/>core/src/plugin/sandbox/bridge.rs"]
        PROTO["plugin:// URI scheme<br/>src-tauri/src/plugin_protocol.rs"]
        PROJ["plugin-sandbox region"]
    end
    subgraph Runner["termihub-plugin-runner (one per native plugin)"]
        LD["loader + OS confinement"]
        LIB["plugin cdylib<br/>(termihub-plugin-api ABI 1.x)"]
    end
    subgraph WebView
        UI["Plugins view<br/>src/components/Plugins/"]
        W["Web Worker sandbox<br/>src/plugins/sandbox/"]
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

`core/src/plugin/` owns the package format and its management:

- **Manifest** (`manifest.rs`): id, version, `apiVersion`, declared extensions, `permissions`,
  `filesystemPaths` and `connectionPolicy`. An invalid manifest refuses the install with a typed
  error.
- **Install, update, remove** (`manager.rs`, `package.rs`, `fat_pack.rs`): a package may hold
  libraries for several platforms; only the current platform's is installed. Install records live
  in `plugin-state.json` (`plugin_state.rs`). Downgrades and signer changes need an explicit
  confirmation (`version_change.rs`, `signer_change.rs`), and the install dialog shows what access
  changes against the installed version (`access_diff.rs`).
- **Signatures** (`signature.rs`): a signed package carries `signature.json`, a per-entry SHA-256
  map signed with Ed25519. Publisher keys are pinned in `trust-store.json` on first use; the
  first-party key is compiled in (ADR-18).
- **Discovery and updates** (`plugin_index.rs`, `index_signature.rs`, `update_check.rs`): the
  **Browse…** list and update checks read the curated, signed `plugins/index.json` (ADR-17),
  fetched only by the backend (`src-tauri/src/commands/plugin_fetch.rs`) and only when the user
  asks. A downloaded package goes through the same install dialog as **Install from file…**.

The Plugins view (`src/components/Plugins/`) is an activity-bar view; plugin backups are a section
of the unified backup (see [Workspaces, settings and backup](workspaces.md#trusted-host-keys-and-plugins)).

## Native plugins

A native plugin adds a terminal connection type. `PluginHost` loads it into a dedicated
`termihub-plugin-runner` process and registers a `PluginConnectionType`
(`core/src/plugin/connection.rs`) in the connection-type registry, so its settings form is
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

- **ABI** (`plugin-api/`): the frozen `#[repr(C)]` contract at 1.1. The loader checks the ABI
  version and, for 1.1+, that the plugin's rustc and panic strategy match the host's record
  (`plugin-runner` loader, `core/src/plugin/abi_check.rs`).
- **Runner** (`plugin-runner/`): the library half (`ipc/` framing, loader) is shared with core;
  everything that maps a library or confines the process compiles only with its `runner` feature.
  The runner ships as a Tauri `externalBin`, and a release build checks it against a digest
  compiled into the app (`core/src/plugin/sandbox/locate.rs`; see
  [Build](build-and-ci.md#artifacts)).
- **Sandbox host** (`core/src/plugin/sandbox/`): `SandboxedPluginHandle` spawns, respawns after an
  idle reap or crash and stops the runner; `SandboxedPlugin` validates every frame from the runner
  as an untrusted peer and caps its output rate; a watchdog and `CrashBudget` restart a crashed or
  hung runner up to three times, then disable the plugin.
- **Capability bridge** (`bridge.rs`, `proxy.rs`): declared network and filesystem access is
  served by the host. Approved sockets are handed to the runner; target addresses pass
  `core::network::address_guard`; every refusal is recorded as a `BridgeDenial` and shown as a
  toast (`PluginDenialToasts.tsx`).
- **Trust** (`native_trust.rs`): native plugins are off by default. Enabling one needs an
  acknowledgement bound to the library hash and the approved access; reduced isolation needs a
  separate acknowledgement.
- **Status**: the shared `plugin-sandbox` region publishes each plugin's isolation badge, process
  state and recent denials (`src-tauri/src/plugin_sandbox_projection/`).

## JavaScript plugins

JavaScript plugins (protocol parsers over terminal output, status-bar widgets) are
**experimental** and run only when the user opts in under Settings.

- `src/plugins/frontendPlugins.ts` hands each active plugin's entry points, as URLs on the
  app-controlled `plugin://` origin, to the sandbox host. The protocol handler
  (`src-tauri/src/plugin_protocol.rs`) serves them wrapped in a per-plugin loader, so every
  registration is attributed to its plugin and removed on unload.
- The scripts run in one **Web Worker** (`src/plugins/sandbox/pluginSandboxWorker.ts`) with no DOM,
  no `window` and no Tauri IPC. Widgets are sent to the main thread as descriptors
  (`widgetNode.ts`, `statusBarWidgetStore.ts`), never as markup.
- Parsers run through an **ordered asynchronous pipeline** in `pluginSandboxHost.ts`: each output
  chunk takes a slot, and slots drain strictly in order. A per-session backlog cap and a
  head-of-line watchdog pass chunks through unchanged when a parser falls behind or hangs. With no
  parser registered, terminal output never enters the pipeline.
- Turning the opt-in off unloads every frontend plugin live.

Theme files in a package are registered as ordinary themes and run no code.
