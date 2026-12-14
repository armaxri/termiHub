# core

## Level 2: Shared Core Modules

The `termihub-core` crate is the shared backend engine that both the desktop and agent depend on. It defines the `ConnectionType` trait and registry, settings schema system, concrete backend implementations, and all shared types and utilities. The goal is that both consumers are thin transport adapters over core — a bug fixed in core fixes it everywhere.

```mermaid
graph TD
    subgraph "termihub-core"
        direction TB

        subgraph "Connection Layer"
            CT["ConnectionType trait<br/>type_id · display_name · settings_schema<br/>capabilities · connect · disconnect<br/>write · resize · subscribe_output<br/>monitoring · file_browser"]
            REG["ConnectionTypeRegistry<br/>register · create · available_types"]
            SCH["SettingsSchema<br/>SettingsGroup · SettingsField · FieldType<br/>Condition · SelectOption"]
            VAL["Validation<br/>validate_settings · ValidationError"]
        end

        subgraph "Backend Implementations"
            LS["local_shell<br/>(feature: local-shell)"]
            SSH_B["ssh<br/>(feature: ssh)"]
            SER_B["serial<br/>(feature: serial)"]
            TEL_B["telnet<br/>(feature: telnet)"]
            DOC_B["docker<br/>(feature: docker)"]
            WSL_B["wsl<br/>(feature: wsl, windows)"]
        end

        subgraph "Shared Infrastructure"
            BUF["buffer/ — RingBuffer"]
            CFG["config/ — ShellConfig, SshConfig,<br/>DockerConfig, SerialConfig, WslConfig"]
            ERR["errors.rs — CoreError,<br/>SessionError, FileError"]
            OUT["output/ — OutputCoalescer,<br/>OSC 133 prompt-mark detection"]
            PROTO["protocol/ — JSON-RPC types,<br/>error codes"]
        end

        subgraph "Capability Modules"
            FILES["files/ — FileBrowser trait,<br/>LocalFileBrowser, FileEntry"]
            MON["monitoring/ — MonitoringProvider,<br/>SystemStats, parsers"]
            SESS["session/ — Transport traits,<br/>shell/SSH/Docker/serial helpers"]
        end
    end

    LS --> CT
    SSH_B --> CT
    SER_B --> CT
    TEL_B --> CT
    DOC_B --> CT
    WSL_B --> CT
    CT --> REG
```

| Module                      | Location                                                                         | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Connection**              | `core/src/connection/`                                                           | The central abstraction layer: `ConnectionType` async trait (the unified interface all backends implement), `ConnectionTypeRegistry` (runtime registry with factory functions), `SettingsSchema` types for dynamic UI form generation (groups, fields, field types including text, password, number, boolean, select, port, file path, key-value list, object list), `Condition` for conditional field visibility, `Capabilities` (monitoring, file browser, resize, persistent), and settings validation                                                                                                                            |
| **Backends**                | `core/src/backends/`                                                             | Concrete `ConnectionType` implementations, each gated behind a cargo feature flag: `local_shell` (portable-pty), `ssh` (russh + russh-sftp with auth, file browser, monitoring, X11), `serial` (serialport crate), `telnet` (raw TCP + IAC, NAWS window size, TERMINAL-TYPE, ECHO/SGA, character or line input mode, optional prompt-driven auto-login), `docker` (bollard + file browser + streaming `docker exec` transfers for the queue, #3567), `wsl` (Windows only), `ftp` (suppaftp — FTP/FTPS client with file browser + transfers, desktop-only; see [§8 FTP client sessions](#ftp-client-sessions-and-the-transfer-queue)) |
| **Buffer**                  | `core/src/buffer/`                                                               | `RingBuffer` — 1 MiB circular byte buffer for output replay and serial capture                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Config**                  | `core/src/config/`                                                               | Unified configuration types (`ShellConfig`, `SshConfig`, `DockerConfig`, `SerialConfig`, `WslConfig`, `PtySize`, `EnvVar`, `VolumeMount`) with config value expansion utilities (`${VAR}` and tilde expansion via `shellexpand`)                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Errors**                  | `core/src/errors.rs`                                                             | Shared error types (`CoreError`, `SessionError`, `FileError`) with `From` conversions for `std::io::Error`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Files**                   | `core/src/files/`                                                                | `FileBrowser` async trait (the single file-capability interface across core, desktop and agent), `LocalFileBrowser` implementation, `FileEntry` struct, and utilities (`chrono_from_epoch`, `format_permissions`, `normalize_path_separators`, `list_dir_sync`)                                                                                                                                                                                                                                                                                                                                                                      |
| **Monitoring**              | `core/src/monitoring/`                                                           | `MonitoringProvider` trait, `SystemStats`, `CpuCounters`, `StatsCollector` trait, and parsers (`parse_stats`, `parse_cpu_line`, `cpu_percent_from_delta`, `parse_meminfo_value`, `parse_df_output`, `MONITORING_COMMAND`)                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Output**                  | `core/src/output/`                                                               | `OutputCoalescer` for batching terminal output and `PromptMarkDetector` for the OSC 133 prompt-start mark                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Protocol**                | `core/src/protocol/`                                                             | `JsonRpcNotification` (agent → desktop push) and standard/application error code constants; request/response handling is delegated to [`jsonrpsee`](https://crates.io/crates/jsonrpsee)                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Session**                 | `core/src/session/`                                                              | Transport traits (`OutputSink`, `ProcessSpawner`, `ProcessHandle`) and session helpers — shell command building, SSH argument building, Docker CLI argument building, serial config parsing and port management                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Embedded servers**        | `core/src/embedded_servers/`                                                     | HTTP/FTP/TFTP file servers (incl. `ftp_server.rs`) on the core `Service` trait, hostable on the desktop or an agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Service / Tool**          | `core/src/service/`, `core/src/tool/`                                            | Uniform traits for long-lived services and one-shot / streaming tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Network**                 | `core/src/network/`                                                              | Built-in network diagnostic tools (ping, ping sweep, port scan, open ports, traceroute, DNS, Wake-on-LAN) shared by desktop and agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Tunnel**                  | `core/src/tunnel/`                                                               | Shared SSH tunnel forwarding substrate (local/remote/dynamic)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **IPC**                     | `core/src/ipc/`                                                                  | Shared local-socket / named-pipe transport and NDJSON framing (#1386)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Layout**                  | `core/src/layout/`                                                               | Panel-tree layout algebra shared with the desktop `LayoutStore`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Reconnect / restore**     | `core/src/reconnect_backoff.rs`, `core/src/restore_mode.rs`                      | Auto-reconnect backoff state machine and startup session-restore decision logic                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Plugin**                  | `core/src/plugin/`                                                               | Plugin package format, manifest contract, plugin host and native-plugin OS sandbox                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Diagnostics**             | `core/src/diagnostics/`                                                          | Local-only crash diagnostics and the shared rotating file-log writer (OBS-010)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Agent release / signing** | `core/src/agent_release_asset.rs`, `agent_update_signature.rs`, `ed25519_pem.rs` | Agent release-asset naming and Ed25519 verification of agent update binaries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Util**                    | `core/src/util/`                                                                 | Shared helpers: the persistence-safety layer for every JSON store (`persist.rs`, #4334), semantic-version parsing and agent compatibility (`version.rs`), RFC 3339 timestamps (`time.rs`), backoff math, Windows no-console spawning                                                                                                                                                                                                                                                                                                                                                                                                 |

## Level 3: ConnectionType Architecture

The core abstraction is the `ConnectionType` trait in `termihub-core`. Every connection backend — local shell, SSH, serial, telnet, Docker, WSL — implements this trait. The desktop and agent both populate a `ConnectionTypeRegistry` at startup with factory functions for each available type. The frontend never hardcodes knowledge of specific backends; it discovers available types via the registry's schemas and renders forms dynamically.

```mermaid
classDiagram
    class ConnectionType {
        <<trait>>
        +type_id() str
        +display_name() str
        +settings_schema() SettingsSchema
        +capabilities() Capabilities
        +connect(settings: JSON) Result
        +disconnect() Result
        +is_connected() bool
        +write(data: Bytes) Result
        +resize(cols, rows) Result
        +subscribe_output() OutputReceiver
        +monitoring() Option~MonitoringProvider~
        +file_browser() Option~FileBrowser~
    }

    class Capabilities {
        +monitoring: bool
        +file_browser: bool
        +resize: bool
        +persistent: bool
    }

    class SettingsSchema {
        +groups: Vec~SettingsGroup~
    }

    class ConnectionTypeRegistry {
        +register(type_id, name, icon, factory)
        +available_types() Vec~ConnectionTypeInfo~
        +create(type_id) Box~dyn ConnectionType~
        +has_type(type_id) bool
    }

    class LocalShellConnection {
        portable-pty · shell detection
        +settings: shell, startingDir, env, initialCommand
    }

    class SshConnection {
        russh · auth · SFTP · monitoring · X11
        +settings: host, port, user, authMethod, keyPath
    }

    class SerialConnection {
        serialport · baud, parity, flow control
        +settings: port, baudRate, dataBits, stopBits
    }

    class TelnetConnection {
        raw TCP · IAC filtering
        +settings: host, port
    }

    class DockerConnection {
        bollard · container lifecycle · file browser
        +settings: image, shell, env, volumes, workDir
    }

    class WslConnection {
        wsl.exe · Windows only
        +settings: distribution, startingDir, user
    }

    class RemoteBackend {
        Agent proxy · JSON-RPC over SSH
        +settings: agentId, connectionType, remoteConfig
    }

    ConnectionType <|.. LocalShellConnection
    ConnectionType <|.. SshConnection
    ConnectionType <|.. SerialConnection
    ConnectionType <|.. TelnetConnection
    ConnectionType <|.. DockerConnection
    ConnectionType <|.. WslConnection
    ConnectionType <|.. RemoteBackend

    ConnectionType --> Capabilities
    ConnectionType --> SettingsSchema
    ConnectionTypeRegistry --> ConnectionType
```

The `ConnectionConfig` stored on disk is a generic `{type, config}` pair — `type` identifies the connection type (e.g., `"ssh"`, `"serial"`), and `config` holds the type-specific settings as a JSON object validated against the schema at connect time. This replaced an earlier enum-based `ConnectionConfig` that required adding a variant for each new type.

```mermaid
flowchart LR
    subgraph "Adding a New Connection Type"
        A["1. Implement ConnectionType<br/>trait in core/src/backends/"] --> B["2. Add cargo feature flag<br/>in core/Cargo.toml"]
        B --> C["3. Register factory in<br/>desktop + agent startup"]
        C --> D["4. Frontend auto-discovers<br/>via registry schemas"]
    end
    style D fill:#50c878,color:#fff
```

No frontend changes are needed to add a new connection type — the schema-driven form renderer and generic `ConnectionConfig` handle it automatically.

## Schema-Driven Connection Settings

Connection types declare their configuration fields as a `SettingsSchema` — groups of typed fields with labels, defaults, validation rules, and conditional visibility. The frontend renders these schemas generically using the `DynamicField` component, requiring zero knowledge of any specific connection type.

```mermaid
flowchart LR
    subgraph Backend
        CT["ConnectionType impl"] --> SCH["settings_schema()"]
        SCH --> REG["ConnectionTypeRegistry"]
    end
    subgraph Frontend
        REG -->|"Tauri command:<br/>list_connection_types"| STORE["Zustand Store"]
        STORE --> CSF["ConnectionSettingsForm"]
        CSF --> DF["DynamicField<br/>(renders per FieldType)"]
    end
```

Supported field types: `text`, `password`, `number`, `boolean`, `select` (dropdown), `port`, `filePath` (with file picker), `savedConnection` (a picker of saved connections of one type, storing the id; #4194), `keyValueList` (for env vars), `objectList` (for volume mounts). Fields can declare conditional visibility (`visibleWhen`) — for example, "show Key Path only when Auth Method is 'key'". A condition compares one field to a value (`field` + `equals`), can instead compare two fields as host names (`sameHostAs`, the same-host rule of `core::connection::graphical_files::is_same_host`; or `sameNameAs`, both hosts seen from this computer, `is_same_named_host`), can invert that primary test with `negate` (the SSH proxy rows show only when Proxy Type is not `none`, #4888), and can combine further conditions with `allOf` / `anyOf`. A display-only `notice` field may name live values as `{{fieldKey}}` placeholders. The VNC File Transfer warning ("Files would go to {{sshHost}}, not to the desktop host {{host}}") uses both (#4198). The form also derives `<key>.host` from a `savedConnection` field's picked connection, so the VNC linked-SSH warning compares `host` with `fileTransferVia.host` (#4194). Core (`schema_defaults::is_field_visible`) and the frontend (`isFieldVisible`) replay the same golden vectors (`core/tests/fixtures/golden/schema_defaults/`).
