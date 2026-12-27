//! Runtime wire-contract golden fixtures (#3837).
//!
//! The ts-rs bindings in `app/src/types/generated/` pin the *static* shape of every
//! IPC DTO, so a renamed Rust field breaks `tsc`. They cannot see a change that
//! only moves the *serialized* JSON: a `skip_serializing_if` that turns `null`
//! into an absent key, a serde `rename` of an enum variant, a flattened map that
//! starts or stops spilling keys, or a mirror type whose `Deserialize`-side shape
//! drifts from the type that actually serializes.
//!
//! This test serializes representative, edge-case-rich instances of the key IPC
//! DTOs — through the exact types the Tauri commands return — into committed
//! JSON fixtures under `app/src/test/fixtures/wire/`. The frontend wire-contract
//! suite (`app/src/services/wireContract.test.ts`) feeds those fixtures to the real
//! `app/src/services` wrappers as the `invoke` responses and asserts what the
//! wrappers (and the helpers that consume their output) produce. So a serde-only
//! backend change regenerates a fixture, and the frontend assertions fail.
//!
//! It also writes the visual harness's built-in connection types
//! (`tests/visual/harness/builtinConnectionTypes.json`, see
//! [`connection_types`]) from the desktop registry, so a backend schema change
//! cannot leave the harness's editor captures rendering stale forms (#6663).
//!
//! Like the ts-rs `export_bindings_*` tests, this test *writes* the fixtures;
//! the `code-quality` CI job re-runs it and fails when the tree changed, i.e.
//! when a serde change landed without the refreshed fixture. Regenerate with:
//!
//! ```text
//! cargo test -p termihub --lib ipc_wire_fixtures
//! ```

mod connection_types;
mod event_names;

use std::path::PathBuf;

use serde::Serialize;
use serde_json::{json, Value};

use crate::commands::connection::{ConnectionData, ExternalFileError};
use crate::commands::update_install::{AppUpdateError, AppUpdateErrorKind};
use crate::connection::config::{ConnectionFolder, SavedConnection, SavedRemoteAgent};
use crate::connection::settings::AppSettings;
use crate::projection::{compute_ops, DiffFrame, DiffKind, ProjectionFrame, SnapshotFrame};
use crate::terminal::agent_manager::{
    AgentCapabilities, AgentConnectResult, AgentConnectionsData, AgentDefinitionInfo,
};
use crate::workspace::config::WorkspaceDefinition;
use termihub_core::network::{
    OpenPort, OpenPortsListing, OpenPortsPartial, OpenPortsPartialReason, Protocol,
};

/// Directory (relative to the repo root) the fixtures are written to.
const FIXTURE_DIR: &str = "app/src/test/fixtures/wire";

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(FIXTURE_DIR)
}

/// Serialize `value` exactly as a Tauri command return value is serialized
/// (`serde_json`), panicking with the case name on failure.
fn wire<T: Serialize>(name: &str, value: &T) -> Value {
    serde_json::to_value(value).unwrap_or_else(|e| panic!("{name}: serialize failed: {e}"))
}

/// Decode a JSON literal into a backend DTO — the way the backend receives it
/// from disk or the agent — so the fixture input stays readable and robust to
/// fields gaining serde defaults. Only the *serialized* output is under test.
fn from_json<T: serde::de::DeserializeOwned>(name: &str, value: Value) -> T {
    serde_json::from_value(value).unwrap_or_else(|e| panic!("{name}: decode failed: {e}"))
}

/// Write one fixture file (pretty JSON + trailing newline), only when changed.
fn write_fixture(file: &str, cases: Value) {
    write_json(fixture_dir().join(file), cases);
}

/// Write `value` to `path` (pretty JSON + trailing newline), only when changed.
fn write_json(path: PathBuf, value: Value) {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).expect("create fixture dir");
    }
    let mut body = serde_json::to_string_pretty(&value).expect("pretty-print fixture");
    body.push('\n');
    let current = std::fs::read_to_string(&path).unwrap_or_default();
    if current != body {
        std::fs::write(&path, body).unwrap_or_else(|e| panic!("write {}: {e}", path.display()));
    }
}

// ── connections / folders (`load_connections_and_folders`) ───────────────────

fn connections_fixture() -> Value {
    // A fully-populated connection: terminal options with an unmodelled key that
    // rides the `#[serde(flatten)] extra` catch-all, an icon, an external source
    // file, and the legacy `resilientReconnect` settings key that the
    // `settings_bag` codec rewrites to `autoReconnect` on the way in.
    let full: SavedConnection = from_json(
        "full connection",
        json!({
            "id": "Work/Build Box",
            "name": "Build Box",
            "config": {
                "type": "ssh",
                "config": {
                    "host": "build.example.com",
                    "port": 2222,
                    "username": "ci",
                    "authMethod": "key",
                    "keyPath": "~/.ssh/id_ed25519",
                    "resilientReconnect": true
                }
            },
            "folderId": "Work",
            "terminalOptions": {
                "fontFamily": "Hack",
                "fontSize": 14,
                "lineHeight": 1.25,
                "cursorStyle": "bar",
                "lineEnding": "crlf",
                "futureTerminalOption": { "nested": [1, 2] }
            },
            "icon": "server",
            "sourceFile": "/home/me/shared/team.json"
        }),
    );
    // A bare root-level connection: every optional key absent, `folderId` null.
    let bare: SavedConnection = from_json(
        "bare connection",
        json!({
            "id": "Scratch",
            "name": "Scratch",
            "config": { "type": "local", "config": {} },
            "folderId": null
        }),
    );
    let agent: SavedRemoteAgent = from_json(
        "agent",
        json!({
            "id": "agent-pi",
            "name": "Pi",
            "config": { "host": "pi.local", "port": 22, "username": "pi" }
        }),
    );
    let data = ConnectionData {
        connections: vec![full, bare],
        folders: vec![
            ConnectionFolder {
                icon_color: None,
                icon_emoji: None,
                extra: Default::default(),
                id: "Work".into(),
                name: "Work".into(),
                parent_id: None,
                is_expanded: true,
            },
            ConnectionFolder {
                icon_color: None,
                icon_emoji: None,
                extra: Default::default(),
                id: "Work/Dev".into(),
                name: "Dev".into(),
                parent_id: Some("Work".into()),
                is_expanded: false,
            },
        ],
        agents: vec![agent],
        external_errors: vec![ExternalFileError {
            file_path: "/home/me/broken.json".into(),
            error: "expected value at line 1 column 1".into(),
        }],
    };
    json!({ "loadConnectionsAndFolders": wire("ConnectionData", &data) })
}

// ── session create (`create_connection`) ──────────────────────────────────────

fn session_fixture() -> Value {
    // `create_connection` returns the new session id as a bare JSON string.
    let session_id: String = "3f2b8c1e-5a4d-4e7b-9c0a-1d2e3f4a5b6c".into();
    // A failed connect rejects with the `TerminalError` envelope: one per typed
    // TCP connect category, through the direct-connect chokepoint (#5183).
    use crate::utils::errors::TerminalError;
    use termihub_core::errors::{ConnectFailureKind as K, SessionError};
    let failure = |name: &str, kind: K, message: &str| {
        wire(
            name,
            &TerminalError::from_session_spawn(SessionError::classified(kind, message)),
        )
    };
    // `get_ssh_algorithms` (#5896): a plain cipher with its MAC, an AEAD one
    // whose MAC is an explicit `null`, and a session that reports none.
    use termihub_core::connection::SshNegotiatedAlgorithms as Algorithms;
    let ssh_algorithms = |name: &str, cipher: &str| {
        wire(
            name,
            &Some(Algorithms::new(
                "curve25519-sha256",
                "rsa-sha2-512",
                cipher,
                "hmac-sha2-256-etm@openssh.com",
            )),
        )
    };
    // `get_directory_fallback` (#6757): home known, home unknown (the key
    // is omitted, not `null`), and a shell that started where asked.
    use termihub_core::connection::DirectoryFallback;
    let fallback = |started_in: Option<&str>| DirectoryFallback {
        missing: "/srv/gone".into(),
        started_in: started_in.map(str::to_string),
    };
    json!({
        "directoryFallback": {
            "home": wire("directory fallback", &Some(fallback(Some("/home/u")))),
            "unknownHome": wire("directory fallback without home", &Some(fallback(None))),
            "none": wire("no directory fallback", &None::<DirectoryFallback>),
        },
        "sshAlgorithms": {
            "withMac": ssh_algorithms("ssh algorithms", "aes256-ctr"),
            "aead": ssh_algorithms("aead ssh algorithms", "chacha20-poly1305@openssh.com"),
            "none": wire("no ssh algorithms", &None::<Algorithms>),
        },
        "createConnection": wire("session id", &session_id),
        "connectFailures": {
            "refused": failure(
                "refused",
                K::Refused,
                "db.internal:2222: Connection refused (os error 61)",
            ),
            "unreachable": failure(
                "unreachable",
                K::Unreachable,
                "db.internal:22: No route to host (os error 65)",
            ),
            "dns": failure(
                "dns",
                K::Dns,
                "Could not resolve host “db.internal”: failed to lookup address information",
            ),
            "containerStopped": failure(
                "containerStopped",
                K::NotRunning,
                "Container “web” is not running",
            ),
            "runtimeUnavailable": failure(
                "runtimeUnavailable",
                K::RuntimeUnavailable,
                "Selected runtime is Docker but the daemon at unix:///var/run/docker.sock is unreachable",
            ),
            "keyUnusable": failure(
                "keyUnusable",
                K::KeyUnusable,
                "Failed to load key ~/.ssh/id_work: unsupported key format",
            ),
            "keyMissing": failure(
                "keyMissing",
                K::KeyMissing,
                "SSH key file not found: ~/.ssh/id_work",
            ),
            "noCommonAlgorithm": failure(
                "noCommonAlgorithm",
                K::NoCommonAlgorithm,
                "SSH handshake with switch.lan:22 failed: No common Kex algorithm",
            ),
            "proxyFailed": failure(
                "proxyFailed",
                K::ProxyFailed,
                "SOCKS5 proxy p.corp:1080: authentication failed",
            ),
            "shellRefused": failure(
                "shellRefused",
                K::ShellRefused,
                "Shell request failed: channel closed",
            ),
            "untyped": wire(
                "untyped",
                &TerminalError::from_session_spawn(SessionError::SpawnFailed("pty closed".into())),
            ),
        },
    })
}

// ── agent connect / definitions ───────────────────────────────────────────────

fn agent_fixture() -> Value {
    // An older agent: it omits every `#[serde(default)]` capability, which the
    // backend nonetheless re-serializes explicitly (empty list / false / ""),
    // except the optional `hostFileAttributeOps` (#4601), which stays absent.
    let legacy_caps: AgentCapabilities = from_json(
        "legacy capabilities",
        json!({ "connectionTypes": [], "maxSessions": 4 }),
    );
    let caps: AgentCapabilities = from_json(
        "capabilities",
        json!({
            "connectionTypes": [{
                "typeId": "local",
                "displayName": "Local shell",
                "icon": "terminal",
                "schema": { "groups": [] },
                "capabilities": {
                    "monitoring": true,
                    "fileBrowser": true,
                    "resize": true,
                    "persistent": true
                }
            }],
            "maxSessions": 16,
            "availableShells": ["/bin/bash", "/bin/zsh"],
            "availableSerialPorts": ["/dev/ttyUSB0"],
            "dockerAvailable": true,
            "availableDockerImages": ["alpine:3.20"],
            "monitoringSupported": true,
            "toolStreaming": true,
            "embeddedServerActivity": false,
            // A Windows agent host: no chmod / chown / symlink (#4601).
            "hostFileAttributeOps": { "permissions": false, "owner": false, "symlink": false },
            // The host-level exclusive create for upload claims (#4433).
            "fileCreateNew": true,
            // Icon colour / emoji on saved definitions (#5021).
            "definitionIconStyle": true,
            // A description on saved definitions (#5769).
            "connectionDescription": true,
            // Live serial port rescans via `serial.list_ports` (#5069).
            "serialPortRescan": true,
            // Crashed uploads trim their remote partial (#5736).
            "fileTruncate": true,
            // Uploads are staged and swapped into place (#7361).
            "fileReplace": true,
            // A connect in flight can be cancelled on the agent (#7397).
            "requestCancel": true,
            // SSH sessions take raw addresses (#7946).
            "sshRawPaths": true,
            // The host's addresses for a file server on it (#6086).
            "hostAddresses": true,
            // Send break and Are you there on agent-hosted telnet tabs (#9568, #9570).
            "telnetCommands": true,
            "agentVersion": "1.4.2"
        }),
    );
    let connect = AgentConnectResult {
        capabilities: caps,
        agent_version: "1.4.2".into(),
        protocol_version: "0.9.0".into(),
    };
    let legacy_connect = AgentConnectResult {
        capabilities: legacy_caps,
        agent_version: "0.3.0".into(),
        protocol_version: "0.1.0".into(),
    };
    let definitions = vec![
        AgentDefinitionInfo {
            id: "def-1".into(),
            name: "Serial console".into(),
            session_type: "serial".into(),
            config: json!({ "port": "/dev/ttyUSB0", "baudRate": 115200, "dataBits": 8 }),
            persistent: true,
            folder_id: Some("folder-lab".into()),
            terminal_options: Some(json!({ "fontSize": 12, "cursorBlink": false })),
            icon: Some("cpu".into()),
            // Icon colour + emoji on an agent definition (#5021).
            icon_color: Some("teal".into()),
            icon_emoji: Some("\u{1F680}".into()),
            // A description on an agent definition (#5769).
            description: Some("Lab bench console".into()),
            // When a session was last created from it (#5940), Unix ms.
            last_used_at: Some(1_767_225_600_000),
            source_file: Some("/etc/termihub/shared.json".into()),
        },
        AgentDefinitionInfo {
            id: "def-2".into(),
            name: "Shell".into(),
            session_type: "local".into(),
            config: json!({}),
            persistent: false,
            folder_id: None,
            terminal_options: None,
            icon: None,
            icon_color: None,
            icon_emoji: None,
            description: None,
            last_used_at: None,
            source_file: None,
        },
    ];
    json!({
        "connectAgent": wire("AgentConnectResult", &connect),
        "connectAgentLegacy": wire("AgentConnectResult (legacy)", &legacy_connect),
        // Saved definitions reach the frontend through `list_agent_connections`
        // (the standalone `list_agent_definitions` command was removed, #4344).
        "listAgentConnections": wire(
            "AgentConnectionsData",
            &AgentConnectionsData {
                connections: definitions,
                folders: Vec::new(),
            },
        ),
    })
}

// ── settings (`get_settings`) ─────────────────────────────────────────────────

fn settings_fixture() -> Value {
    // Every unset `Option` field is skipped, the `default_true` flags are always
    // emitted, lenient enums serialize as their string form, and an unknown
    // top-level key round-trips through the `#[serde(flatten)] extra` catch-all.
    let settings: AppSettings = from_json(
        "AppSettings",
        json!({
            "version": "2",
            "externalConnectionFiles": [{ "path": "/home/me/team.json", "enabled": false }],
            "theme": "custom:midnight",
            "fontSize": 13,
            "lineHeight": 1.5,
            "cursorStyle": "underline",
            "restoreLastSessionMode": "always",
            "defaultLineEnding": "crlf",
            "credentialAutoLockMinutes": 0,
            "powerMonitoringEnabled": false,
            "fileLanguageMappings": { "*.conf": "ini" },
            "futureSettingFromNewerBuild": { "enabled": true }
        }),
    );
    json!({ "getSettings": wire("AppSettings", &settings) })
}

// ── workspace load (`load_workspace`) ─────────────────────────────────────────

fn workspace_fixture() -> Value {
    // A nested split (internally-tagged union) holding a leaf with a
    // saved-connection ref, an inline config and an agent ref; a second group
    // is a bare leaf with no optional keys.
    let definition: WorkspaceDefinition = from_json(
        "WorkspaceDefinition",
        json!({
            "id": "ws-1",
            "name": "Release day",
            "description": "Build + deploy",
            "tabGroups": [
                {
                    "name": "Main",
                    "color": "#ff8800",
                    "layout": {
                        "type": "split",
                        "direction": "horizontal",
                        "sizes": [60.0, 40.0],
                        "children": [
                            { "type": "leaf", "tabs": [
                                { "connectionRef": "Work/Build Box", "title": "build",
                                  "initialCommand": "make release" },
                                { "inlineConfig": { "type": "local", "config": { "shell": "zsh" } } }
                            ] },
                            { "type": "split", "direction": "vertical", "children": [
                                { "type": "leaf", "tabs": [
                                    { "agentRef": { "agentId": "agent-pi", "definitionId": "def-1" } }
                                ] },
                                { "type": "leaf", "tabs": [] }
                            ] }
                        ]
                    }
                },
                { "name": "Scratch", "layout": { "type": "leaf", "tabs": [
                    { "connectionRef": "Scratch" }
                ] } }
            ]
        }),
    );
    json!({ "loadWorkspace": wire("WorkspaceDefinition", &definition) })
}

// ── automations (`list_automations`, `list_automation_runs`, #5818) ──────────

fn automations_fixture() -> Value {
    use crate::automations::convert::{from_macro, from_workflow};
    use crate::automations::history::{from_macro_run, from_workflow_run};
    // A converted macro (one recorded `type-keys` step, no triggers) and a
    // converted workflow (a nested `run-macro` read as `run-automation`, the
    // `manual` trigger dropped, disarmed), as the boot migration writes them.
    let recorded = from_macro(&from_json(
        "Macro",
        json!({
            "id": "macro-1", "name": "Sudo password", "tags": ["auth"],
            "steps": [{ "data": "s3cret", "delayMs": 120 }, { "data": "\r", "delayMs": 0 }],
            "createdAt": "2026-11-01T00:00:00Z", "updatedAt": "2026-11-02T00:00:00Z"
        }),
    ));
    let typed = from_workflow(&from_json(
        "Workflow",
        json!({
            "id": "workflow-1", "name": "Rotate logs", "tags": [],
            "steps": [
                { "kind": "send-command", "command": "logrotate -f /etc/logrotate.conf" },
                { "kind": "loop", "loop": { "kind": "count", "count": 2 },
                  "body": [{ "kind": "run-macro", "macroId": "macro-1", "continueOnError": true }] }
            ],
            "triggers": [{ "kind": "manual" }, { "kind": "on-connect", "connectionIds": ["db-1"] }],
            "triggersEnabled": false,
            "createdAt": "2026-11-01T00:00:00Z", "updatedAt": "2026-11-03T00:00:00Z"
        }),
    ));
    let macro_run = from_macro_run(
        &from_json(
            "MacroRun",
            json!({
                "id": "run-1", "macroId": "macro-1", "macroName": "Sudo password",
                "startedAt": "2026-11-20T09:00:00Z", "endedAt": "2026-11-20T09:00:01Z",
                "status": "error", "stepsPlayed": 1, "totalSteps": 2, "targetCount": 2,
                "targetLabels": ["prod-web", "prod-db"], "origin": "workflow-step",
                "error": "Terminal closed"
            }),
        ),
        &Default::default(),
    );
    let workflow_run = from_workflow_run(&from_json(
        "WorkflowRun",
        json!({
            "id": "run-2", "workflowId": "workflow-1", "workflowName": "Rotate logs",
            "startedAt": "2026-11-20T09:10:00Z", "endedAt": "2026-11-20T09:10:30Z",
            "status": "completed", "stepsCompleted": 2, "total": 2,
            "tabId": "tab-1", "targetLabel": "db-1", "triggeredBy": "scheduled"
        }),
    ));
    json!({
        "listAutomations": [wire("Automation", &recorded), wire("Automation", &typed)],
        "listAutomationRuns": [wire("AutomationRun", &workflow_run), wire("AutomationRun", &macro_run)],
    })
}

// ── open ports (`network_open_ports`) ─────────────────────────────────────────

fn open_ports_fixture() -> Value {
    // The owning pid / process are unknown for some sockets: `None` is `null`
    // (not absent) on the wire.
    let ports = vec![
        OpenPort {
            protocol: Protocol::Tcp,
            local_addr: "127.0.0.1:5432".into(),
            pid: Some(4242),
            process: Some("postgres".into()),
        },
        OpenPort {
            protocol: Protocol::Udp,
            local_addr: "[::]:5353".into(),
            pid: None,
            process: None,
        },
    ];
    // A complete listing has `partial: null`; one without the rights to see
    // everything names why and as whom (#9211).
    let complete = OpenPortsListing {
        ports,
        partial: None,
    };
    let partial = OpenPortsListing {
        ports: Vec::new(),
        partial: Some(OpenPortsPartial {
            reason: OpenPortsPartialReason::OtherUsersProcessesHidden,
            user: Some("deploy".into()),
            hidden_owners: 3,
        }),
    };
    json!({
        "networkOpenPorts": wire("OpenPortsListing", &complete),
        "networkOpenPortsPartial": wire("OpenPortsListing", &partial),
    })
}

// ── in-app update errors (`download_app_update`, `install_app_update_and_restart`) ──

fn app_update_fixture() -> Value {
    // The command rejects with this object; the frontend reads `kind` to pick
    // its copy and the retry offer (#6898), and `message` for "Details".
    let error = |kind, message: &str| wire("AppUpdateError", &AppUpdateError::new(kind, message));
    json!({
        "downloadSignature": error(
            AppUpdateErrorKind::Signature,
            "The update download failed: Invalid signature"
        ),
        "downloadNetwork": error(
            AppUpdateErrorKind::Network,
            "The update download failed: `Download request failed with status: 503 Service Unavailable`"
        ),
        "manifest": error(
            AppUpdateErrorKind::Manifest,
            "Could not read the update manifest: Could not fetch a valid release JSON from the remote"
        ),
        "versionMismatch": error(
            AppUpdateErrorKind::VersionMismatch,
            "Update refused: the update manifest offers v0.3.0, not the v0.2.0 you chose to install"
        ),
        "unavailable": error(
            AppUpdateErrorKind::Unavailable,
            "In-app update unavailable: this build has no update signing key"
        ),
        "install": error(
            AppUpdateErrorKind::Install,
            "The update could not be installed: invalid updater binary format"
        ),
        "restart": error(
            AppUpdateErrorKind::Restart,
            "The update was installed, but termiHub could not restart itself (denied). Quit and start termiHub again."
        ),
    })
}

// ── projection snapshot / diff frames (`projection_subscribe` + channel) ──────

fn projection_fixture() -> Value {
    // Keys with `/` and `~` exercise RFC 6901 pointer escaping; the diff is
    // computed by the real backend differ, so the frontend applier is checked
    // against exactly what the backend emits.
    let before = json!({
        "items": [{ "id": "a", "label": "Alpha" }, { "id": "b", "label": "Beta" }],
        "byPath": { "Work/Dev": { "open": false }, "tilde~key": 1 },
        "selected": null,
        "count": 2
    });
    let after = json!({
        "items": [{ "id": "a", "label": "Alpha!" }],
        "byPath": { "Work/Dev": { "open": true }, "new/key": [] },
        "selected": "a",
        "count": 1
    });
    let snapshot = SnapshotFrame {
        kind: Default::default(),
        region: "wire-contract".into(),
        version: 7,
        view: before,
    };
    let diff = DiffFrame {
        kind: DiffKind::Diff,
        region: "wire-contract".into(),
        base_version: 7,
        version: 8,
        ops: compute_ops(&snapshot.view, &after),
    };
    let mut applied = snapshot.view.clone();
    crate::projection::apply_ops(&mut applied, &diff.ops).expect("backend applies its own diff");
    assert_eq!(applied, after, "backend differ round-trips");
    let resync_current: Option<SnapshotFrame> = None;
    json!({
        "subscribeSnapshot": wire("SnapshotFrame", &snapshot),
        "channelDiff": wire("ProjectionFrame::Diff", &ProjectionFrame::Diff(diff)),
        "resyncCurrent": wire("Option<SnapshotFrame>", &resync_current),
        "expectedView": after,
    })
}

// ── Tauri event names (#4344) ─────────────────────────────────────────────────

/// Every event name the production backend emits, for the frontend event
/// contract suite (`app/src/services/eventContract.test.ts`): each `listen()` name
/// must be in this list, and each listed name must have a listener (or an
/// allowlisted reason not to).
fn events_fixture() -> Value {
    let inventory = event_names::scan_backend_events();
    json!({ "emitted": inventory.names })
}

#[test]
fn write_ipc_wire_fixtures() {
    write_fixture("connections.json", connections_fixture());
    write_fixture("session.json", session_fixture());
    write_fixture("agent.json", agent_fixture());
    write_fixture("settings.json", settings_fixture());
    write_fixture("workspace.json", workspace_fixture());
    write_fixture("automations.json", automations_fixture());
    write_fixture("open_ports.json", open_ports_fixture());
    write_fixture("app_update.json", app_update_fixture());
    write_fixture("projection.json", projection_fixture());
    write_fixture("events.json", events_fixture());
    // The visual harness's built-in connection types (#6663), outside the wire
    // fixture directory because the harness reads it.
    write_json(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join(connection_types::FILE),
        wire(
            "ConnectionTypeInfo[]",
            &connection_types::builtin_connection_types(),
        ),
    );
}
