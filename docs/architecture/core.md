# Core and Connection Types

`termihub-core` (`crates/core/`) is the shared backend engine. The desktop (`app/src-tauri/`) and the agent
(`crates/agent/`) are thin transport adapters over it: both register the same connection backends, so a
fix in core fixes both. Decision records:
[ADR-7](../architecture.md#adr-7-connectiontype-trait-and-registry),
[ADR-8](../architecture.md#adr-8-schema-driven-connection-settings),
[ADR-9](../architecture.md#adr-9-generic-connectionconfig).

## Modules

| Module                      | Location                                                                                | Responsibility                                                                                                                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Connection**              | `crates/core/src/connection/`                                                           | The `ConnectionType` trait, `ConnectionTypeRegistry`, `SettingsSchema` and validation, `Capabilities`, connect timeout and auto-reconnect policy, graphical backend trait, secrets, SSH options |
| **Backends**                | `crates/core/src/backends/`                                                             | Concrete backends behind cargo features (see [Backends](#backends))                                                                                                                             |
| **Session helpers**         | `crates/core/src/session/`                                                              | Transport traits (`OutputSink`, `ProcessSpawner`, `ProcessHandle`), shell, SSH and Docker command building, serial port management and reconnect, output pump, serial first-bytes trace         |
| **Output**                  | `crates/core/src/output/`                                                               | `OutputCoalescer`, OSC 133 prompt-mark detection, early-output buffering, session logs and their retention sweep                                                                                |
| **Buffer**                  | `crates/core/src/buffer/`                                                               | `RingBuffer`, the 1 MiB circular buffer for output replay                                                                                                                                       |
| **Config**                  | `crates/core/src/config/`                                                               | Typed backend configs (`ShellConfig`, `SshConfig`, `DockerConfig`, `SerialConfig`, `WslConfig`, …) and `${VAR}` / `~` expansion                                                                 |
| **Files**                   | `crates/core/src/files/`                                                                | The `FileBrowser` trait, local browsing, copy/replace helpers and the transfer queue (`transfer/`, see [Files and transfers](files.md))                                                         |
| **Monitoring**              | `crates/core/src/monitoring/`                                                           | `MonitoringProvider`, `SystemStats`, the collectors and parsers used for SSH and agent hosts                                                                                                    |
| **Tunnel**                  | `crates/core/src/tunnel/`                                                               | SSH port-forwarding substrate (local, remote, dynamic SOCKS5) shared by desktop and agent                                                                                                       |
| **Embedded servers**        | `crates/core/src/embedded_servers/`                                                     | HTTP, FTP and TFTP file servers on the `Service` trait, hostable on the desktop or an agent                                                                                                     |
| **Service / Tool**          | `crates/core/src/service/`, `crates/core/src/tool/`                                     | Uniform traits for long-lived services and one-shot or streaming tools                                                                                                                          |
| **Network**                 | `crates/core/src/network/`                                                              | Network tools (ping, sweep, port scan, open ports, traceroute, DNS, Wake-on-LAN) and the blocked-address guard                                                                                  |
| **Protocol**                | `crates/core/src/protocol/`                                                             | Agent JSON-RPC notification types, error codes, the stderr log frame; request handling uses `jsonrpsee`                                                                                         |
| **IPC**                     | `crates/core/src/ipc/`                                                                  | Local socket / named pipe transport and NDJSON framing                                                                                                                                          |
| **Layout**                  | `crates/core/src/layout/`                                                               | Panel-tree algebra used by the desktop `LayoutStore`                                                                                                                                            |
| **Reconnect / restore**     | `crates/core/src/reconnect_backoff.rs`, `crates/core/src/restore_mode.rs`               | Reconnect backoff schedule and the startup session-restore decision                                                                                                                             |
| **Plugin**                  | `crates/core/src/plugin/`                                                               | Plugin packages, manifests, the plugin host, trust store, index and signature checks, sandbox policy (see [Plugins](plugins.md))                                                                |
| **Diagnostics**             | `crates/core/src/diagnostics/`                                                          | Crash reports, the shared rotating file-log writer, the `Redactor`                                                                                                                              |
| **Agent release / signing** | `crates/core/src/agent_release_asset.rs`, `agent_update_signature.rs`, `ed25519_pem.rs` | Agent release-asset naming and Ed25519 verification of agent binaries                                                                                                                           |
| **Util**                    | `crates/core/src/util/`                                                                 | The persistence-safety layer for every JSON store (`persist.rs`), version parsing and agent compatibility, timestamps, backoff, Windows no-console spawning                                     |

## The ConnectionType trait

`ConnectionType` (`crates/core/src/connection/mod.rs`) is the async trait every backend implements. The
core of it:

```mermaid
classDiagram
    class ConnectionType {
        <<trait>>
        +type_id() str
        +display_name() str
        +settings_schema() SettingsSchema
        +capabilities() Capabilities
        +connect(settings) Result
        +disconnect() Result
        +is_connected() bool
        +write(bytes) Result
        +resize(cols, rows) Result
        +subscribe_output() OutputReceiver
        +monitoring() Option~MonitoringProvider~
        +file_browser() Option~FileBrowser~
        +graphical() Option~GraphicalBackend~
    }

    class Capabilities {
        +terminal: bool
        +resize: bool
        +monitoring: bool
        +file_browser: bool
        +graphical: bool
        +persistent: bool
        +tunneling: bool
    }

    class ConnectionTypeRegistry {
        +register(type_id, name, icon, factory)
        +available_types() Vec~ConnectionTypeInfo~
        +create(type_id) Box~dyn ConnectionType~
        +has_type(type_id) bool
    }

    ConnectionType --> Capabilities
    ConnectionTypeRegistry --> ConnectionType
```

Optional methods with defaults expose what only some backends have: cancellable connect, serial
line control, X11 and agent-forwarding state, negotiated SSH algorithms, the end cause and exit
code, prompt probes, the foreground program, output replay and plugin-runner state. The UI
derives its surfaces from `Capabilities`, never from the type id.

### Backends

| Type id      | Backend                                                                                        | Feature       | Registered by                                      |
| ------------ | ---------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------- |
| `local`      | `local_shell.rs` (portable-pty; ConPTY on Windows)                                             | `local-shell` | core (`register_core_backends`), desktop and agent |
| `ssh`        | `ssh/` (russh, russh-sftp; auth, SFTP, monitoring, X11, agent forwarding, jump hosts, proxies) | `ssh`         | core, desktop and agent                            |
| `serial`     | `serial.rs` (serial2, serial2-tokio)                                                           | `serial`      | core, desktop and agent                            |
| `telnet`     | `telnet/` (tokio TCP; IAC, NAWS, TTYPE, ECHO/SGA, line mode, auto-login)                       | `telnet`      | core, desktop and agent                            |
| `docker`     | `docker/` (bollard; container lifecycle, file browser, exec transfers)                         | `docker`      | core, desktop and agent                            |
| `wsl`        | `wsl.rs` (`wsl.exe`), Windows only                                                             | `wsl`         | core, desktop and agent                            |
| `ftp`        | `ftp/` (suppaftp, FTPS via rustls; file browser and transfers, no terminal)                    | `ftp`         | desktop and agent registries                       |
| `vnc`        | `vnc/` (vnc-rs, in-tree fork in `crates/vendor/vnc-rs`)                                        | `vnc`         | desktop only                                       |
| `rdp`        | `rdp_sidecar/` (adapter to `termihub-rdp-helper`)                                              | `rdp-sidecar` | desktop only                                       |
| plugin types | `crates/core/src/plugin/connection.rs`                                                         | `plugin`      | desktop, at runtime from installed native plugins  |

Agent-hosted sessions are not a separate connection type: the desktop proxies them through
`session/remote_proxy.rs` (see [Remote agent](agent.md)).

### Adding a connection type

```mermaid
flowchart LR
    A["1. Implement ConnectionType<br/>in crates/core/src/backends/"] --> B["2. Gate it behind a<br/>feature in crates/core/Cargo.toml"]
    B --> C["3. Register the factory<br/>(register_core_backends, or the<br/>desktop / agent registry)"]
    C --> D["4. The frontend discovers it<br/>from the registry schema"]
```

See [Contributing → Adding a New Connection Type](../contributing.md#adding-a-new-connection-type).

## Stored connections

A stored connection is a generic `{type, config}` pair: `type` names a registry entry and
`config` holds the type's settings as JSON. Settings are validated against the schema at connect
time, so a partially configured connection can be saved, and a new type needs no storage change.
Secrets are not stored in `config`; they resolve through the credential store (see
[Credentials](credentials.md)).

## Schema-driven connection settings

Each type declares its fields as a `SettingsSchema` (`crates/core/src/connection/schema.rs`). The
frontend renders it generically.

```mermaid
flowchart LR
    subgraph Backend
        CT["ConnectionType impl"] --> SCH["settings_schema()"]
        SCH --> REG["ConnectionTypeRegistry"]
    end
    subgraph Frontend
        REG -->|"get_connection_types"| STORE["Zustand store"]
        STORE --> CSF["ConnectionSettingsForm"]
        CSF --> DF["DynamicField<br/>(per FieldType)"]
    end
```

- **Field types**: `text`, `password`, `number`, `boolean`, `select`, `port`, `filePath` (file
  picker), `savedConnection` (picks a saved connection of one type and stores its id),
  `keyValueList` (env vars), `objectList` (volume mounts), and display-only `notice` fields that may
  name live values as `{{fieldKey}}`.
- **Conditional visibility** (`visibleWhen`): compare one field to a value (`field` + `equals`),
  compare two fields as host names (`sameHostAs`, `sameNameAs`), invert with `negate`, and combine
  with `allOf` / `anyOf`. Core (`schema_defaults::is_field_visible`) and the frontend
  (`isFieldVisible`) replay the same golden vectors (`crates/core/tests/fixtures/golden/schema_defaults/`).
- **Validation**: the frontend turns the schema into a zod schema (`settingsSchemaToZod.ts`) for
  inline errors; core validates again at connect.
- **Expansion**: fields declare whether `${VAR}` and `~` are expanded (`expand_config_value` in
  `crates/core/src/config/`, run at connect against the host's home and environment). WSL fields never
  are; see [WSL settings are literal](#wsl-settings-are-literal).
- Agent-reported types arrive with their schemas over the protocol, so the same renderer serves
  them.

### WSL settings are literal

The WSL backend (`crates/core/src/backends/wsl.rs`) passes its values to the distribution unchanged:
**Starting directory** goes to `wsl.exe --cd`, the initial command as typed, and environment
variables verbatim, shared into Linux by listing their names in `WSLENV`. termiHub expands no
`~` or `${VAR}` in them, and the WSL schema advertises no expansion. Host-side expansion would
resolve against Windows (`USERPROFILE`, the Windows environment) and turn a Linux path into a
Windows one; `wsl --cd` and the login shell resolve `~` and variables inside the distribution.
A starting directory that does not exist in the distribution starts the shell in the home
directory instead of failing the launch.
