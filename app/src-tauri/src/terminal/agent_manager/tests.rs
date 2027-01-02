use super::*;
use serde_json::json;
use termihub_core::protocol::methods::{ConnectionDefinition, FolderDefinition};

/// The agent reconnect-lifecycle log vocabulary must carry `agent_id`
/// (and the failure `error`) as **structured `tracing` fields**, not
/// interpolated into the message. This is what lets a supporter filter
/// `termihub.log` by agent across a reconnect instead of grepping message text.
#[test]
fn agent_reconnect_logs_carry_structured_fields() {
    let (capture, guard) = super::tracing_capture::install();
    log_agent_connection_lost("agent-xyz");
    log_agent_reconnected("agent-xyz");
    log_agent_reconnect_failed("agent-xyz", "handshake timeout");
    drop(guard);

    let events = capture.events();

    let lost = events
        .iter()
        .find(|e| e.message() == "connection lost, attempting reconnect")
        .expect("connection-lost event captured");
    assert_eq!(lost.field("agent_id"), Some("agent-xyz"));
    // The id is a field, never interpolated into the message.
    assert!(!lost.message().contains("agent-xyz"));

    let reconnected = events
        .iter()
        .find(|e| e.message() == "reconnected successfully")
        .expect("reconnected event captured");
    assert_eq!(reconnected.field("agent_id"), Some("agent-xyz"));

    let failed = events
        .iter()
        .find(|e| e.message() == "reconnection failed")
        .expect("reconnect-failed event captured");
    assert_eq!(failed.field("agent_id"), Some("agent-xyz"));
    assert_eq!(failed.field("error"), Some("handshake timeout"));
}

/// #3369: a `connection.list_host_sessions` reply decodes into camelCase DTOs
/// carrying each session's holder.
#[test]
fn parse_host_sessions_reply_decodes_holders() {
    let reply = json!({"sessions": [
        {"session_id": "a", "title": "Build", "type": "shell", "status": "running",
         "created_at": "2026-09-26T10:00:00Z", "last_activity": "2026-09-26T10:05:00Z",
         "holder": "other", "definition_id": "def-1"},
        {"session_id": "b", "title": "Logs", "type": "shell", "status": "running",
         "created_at": "2026-09-26T09:00:00Z", "last_activity": "2026-09-26T09:00:00Z",
         "holder": "none"},
        {"garbage": true}
    ]});
    let parsed = parse_host_sessions_reply(Ok(reply)).expect("decodes");
    assert!(parsed.supported);
    assert_eq!(parsed.sessions.len(), 2, "malformed entries are dropped");
    assert_eq!(parsed.sessions[0].holder, "other");
    assert_eq!(parsed.sessions[0].definition_id.as_deref(), Some("def-1"));
    assert_eq!(parsed.sessions[1].holder, "none");
    let wire = serde_json::to_value(&parsed).unwrap();
    assert_eq!(wire["sessions"][0]["sessionId"], "a");
    assert_eq!(wire["sessions"][0]["lastActivity"], "2026-09-26T10:05:00Z");
    assert_eq!(wire["sessions"][0]["type"], "shell");
}

/// #3369 / #3408: an older agent without the method is "unsupported", not an
/// error — classified by the JSON-RPC `METHOD_NOT_FOUND` code, never by text.
/// Any other failure still surfaces.
#[test]
fn parse_host_sessions_reply_maps_method_not_found_to_unsupported() {
    use termihub_core::protocol::errors;

    let old_agent = AgentRpcFailure {
        code: Some(errors::METHOD_NOT_FOUND),
        message: "Method not found".to_string(),
        connect_failure: None,
        file_failure: None,
        free_port: None,
        bind_cause: None,
        transport_closed: false,
    };
    let old = parse_host_sessions_reply(Err(old_agent.into_terminal_error()))
        .expect("an older agent is not an error");
    assert!(!old.supported);
    assert!(old.sessions.is_empty());

    // A reworded / localized message with the standard code is still unsupported.
    let reworded = AgentRpcFailure {
        code: Some(-32601),
        message: "Methode nicht gefunden".to_string(),
        connect_failure: None,
        file_failure: None,
        free_port: None,
        bind_cause: None,
        transport_closed: false,
    };
    let parsed =
        parse_host_sessions_reply(Err(reworded.into_terminal_error())).expect("classified by code");
    assert!(!parsed.supported);

    // The same text with a different code is a real error, not "unsupported".
    let same_text = AgentRpcFailure {
        code: Some(errors::INTERNAL_ERROR),
        message: "Method not found".to_string(),
        connect_failure: None,
        file_failure: None,
        free_port: None,
        bind_cause: None,
        transport_closed: false,
    };
    assert!(parse_host_sessions_reply(Err(same_text.into_terminal_error())).is_err());

    // A local failure without a code is a real error, even with that text.
    let local = AgentRpcFailure::from("Method not found".to_string());
    assert!(parse_host_sessions_reply(Err(local.into_terminal_error())).is_err());

    let other = parse_host_sessions_reply(Err(TerminalError::RemoteError(
        "Agent connection lost".to_string(),
    )));
    assert!(other.is_err());
}

/// #3408: `METHOD_NOT_FOUND` and `PROCESS_NOT_SUPPORTED` map to the typed
/// `AgentUnsupported` error, which renders and serializes like `RemoteError`.
#[test]
fn agent_rpc_failure_maps_unsupported_codes_to_a_typed_error() {
    use crate::utils::errors::IpcErrorCode;
    use termihub_core::protocol::errors;

    for code in [errors::METHOD_NOT_FOUND, errors::PROCESS_NOT_SUPPORTED] {
        let err = AgentRpcFailure {
            code: Some(code),
            message: "nope".to_string(),
            connect_failure: None,
            file_failure: None,
            free_port: None,
            bind_cause: None,
            transport_closed: false,
        }
        .into_terminal_error();
        assert!(
            matches!(&err, TerminalError::AgentUnsupported(m) if m == "nope"),
            "code {code} → {err:?}"
        );
        assert_eq!(err.to_string(), "Remote agent error: nope");
        assert_eq!(err.code(), IpcErrorCode::RemoteError);
    }

    let generic = AgentRpcFailure {
        code: Some(errors::FILE_BROWSING_NOT_SUPPORTED),
        message: "Method not found".to_string(),
        connect_failure: None,
        file_failure: None,
        free_port: None,
        bind_cause: None,
        transport_closed: false,
    };
    assert!(matches!(
        generic.into_terminal_error(),
        TerminalError::RemoteError(_)
    ));
}

/// #3404: the agent's typed `SESSION_HELD_BY_OTHER` refusal maps to the typed
/// desktop error by its JSON-RPC code (never by message text); every other code —
/// and a local failure without one — stays a generic remote error.
#[test]
fn agent_rpc_failure_maps_the_held_code_to_a_typed_error() {
    let held = AgentRpcFailure {
        code: Some(termihub_core::protocol::errors::SESSION_HELD_BY_OTHER),
        message: "anything".to_string(),
        connect_failure: None,
        file_failure: None,
        free_port: None,
        bind_cause: None,
        transport_closed: false,
    };
    assert!(matches!(
        held.into_terminal_error(),
        TerminalError::SessionHeldByPeer(m) if m == "anything"
    ));

    // Same message, generic code: not classified by text.
    let not_found = AgentRpcFailure {
        code: Some(termihub_core::protocol::errors::SESSION_NOT_FOUND),
        message: "Session is held by another desktop".to_string(),
        connect_failure: None,
        file_failure: None,
        free_port: None,
        bind_cause: None,
        transport_closed: false,
    };
    assert!(matches!(
        not_found.into_terminal_error(),
        TerminalError::RemoteError(_)
    ));

    let local = AgentRpcFailure::from("Agent connection lost".to_string());
    assert_eq!(local.code, None);
    assert!(matches!(
        local.into_terminal_error(),
        TerminalError::RemoteError(_)
    ));
}

/// Verify the desktop deserializes the agent's `connection.list` entry
/// (snake_case, with optional `definition_id`). Without correct serde
/// settings the entry would parse as empty and the Active Sessions list
/// would be silently dropped.
#[test]
fn parse_agent_session_info_from_snake_case_with_definition_id() {
    let entry = json!({
        "session_id": "abc-123",
        "title": "Build",
        "type": "shell",
        "status": "running",
        "created_at": "2026-02-14T10:30:00Z",
        "last_activity": "2026-02-14T10:30:00Z",
        "attached": false,
        "definition_id": "def-42",
    });
    let info: AgentSessionInfo = serde_json::from_value(entry).unwrap();
    assert_eq!(info.session_id, "abc-123");
    assert_eq!(info.session_type, "shell");
    assert_eq!(info.definition_id.as_deref(), Some("def-42"));
}

#[test]
fn agent_session_info_serializes_to_camel_case_for_frontend() {
    let info = AgentSessionInfo {
        session_id: "abc".to_string(),
        title: "T".to_string(),
        session_type: "shell".to_string(),
        status: "running".to_string(),
        attached: false,
        definition_id: Some("def-1".to_string()),
        directory_fallback: None,
        serial_advisory: None,
    };
    let v = serde_json::to_value(&info).unwrap();
    assert_eq!(v["sessionId"], "abc");
    assert_eq!(v["type"], "shell");
    assert_eq!(v["definitionId"], "def-1");
    assert!(v.get("session_id").is_none());
    assert!(v.get("definition_id").is_none());
}

#[test]
fn parse_agent_session_info_without_definition_id() {
    let entry = json!({
        "session_id": "abc-123",
        "title": "Ad hoc",
        "type": "shell",
        "status": "running",
        "created_at": "2026-02-14T10:30:00Z",
        "last_activity": "2026-02-14T10:30:00Z",
        "attached": false,
    });
    let info: AgentSessionInfo = serde_json::from_value(entry).unwrap();
    assert!(info.definition_id.is_none());
}

/// Regression test for #412: the agent sends `connection_types` as an array
/// of full `ConnectionTypeInfo` objects, not plain strings. The desktop must
/// accept this format without errors.
#[test]
fn parse_capabilities_with_connection_type_info_objects() {
    let caps_json = json!({
        "connectionTypes": [
            {
                "typeId": "local",
                "displayName": "Local shell",
                "icon": "terminal",
                "schema": { "groups": [] },
                "capabilities": {
                    "monitoring": false,
                    "fileBrowser": false,
                    "resize": true,
                    "persistent": false
                }
            },
            {
                "typeId": "ssh",
                "displayName": "SSH",
                "icon": "ssh",
                "schema": { "groups": [] },
                "capabilities": {
                    "monitoring": true,
                    "fileBrowser": true,
                    "resize": true,
                    "persistent": true
                }
            }
        ],
        "maxSessions": 20,
        "availableShells": ["/bin/bash", "/bin/zsh"],
        "availableSerialPorts": ["/dev/ttyUSB0"],
        "dockerAvailable": true,
        "availableDockerImages": ["ubuntu:22.04"]
    });

    let caps: AgentCapabilities = serde_json::from_value(caps_json).unwrap();
    assert_eq!(caps.connection_types.len(), 2);
    assert_eq!(caps.connection_types[0]["typeId"], "local");
    assert_eq!(caps.connection_types[1]["typeId"], "ssh");
    assert_eq!(caps.max_sessions, 20);
    assert_eq!(caps.available_shells, vec!["/bin/bash", "/bin/zsh"]);
    assert_eq!(caps.available_serial_ports, vec!["/dev/ttyUSB0"]);
    assert!(caps.docker_available);
    assert_eq!(caps.available_docker_images, vec!["ubuntu:22.04"]);
}

/// Verify that optional fields default gracefully when absent,
/// ensuring backward compatibility with older agents.
#[test]
fn parse_capabilities_with_minimal_fields() {
    let caps_json = json!({
        "connectionTypes": [],
        "maxSessions": 10
    });

    let caps: AgentCapabilities = serde_json::from_value(caps_json).unwrap();
    assert!(caps.connection_types.is_empty());
    assert_eq!(caps.max_sessions, 10);
    assert!(caps.available_shells.is_empty());
    assert!(caps.available_serial_ports.is_empty());
    assert!(!caps.docker_available);
    assert!(caps.available_docker_images.is_empty());
}

/// Verify that capabilities round-trip through serialization,
/// ensuring the desktop can forward them to the frontend unchanged.
#[test]
fn capabilities_round_trip_serialization() {
    let caps = AgentCapabilities {
        connection_types: vec![json!({
            "typeId": "serial",
            "displayName": "Serial",
            "icon": "serial",
            "schema": { "groups": [] },
            "capabilities": {
                "monitoring": false,
                "fileBrowser": false,
                "resize": false,
                "persistent": false
            }
        })],
        max_sessions: 5,
        monitoring_supported: false,
        tool_streaming: false,
        embedded_server_activity: false,
        session_processes: false,
        session_monitoring: false,
        session_files: false,
        unattended_connect: false,
        file_ranges: false,
        output_flow: false,
        host_file_attribute_ops: None,
        file_create_new: false,
        definition_icon_style: false,
        connection_description: false,
        serial_port_rescan: false,
        file_truncate: false,
        file_replace: false,
        request_cancel: false,
        ssh_raw_paths: false,
        telnet_commands: false,
        host_addresses: false,
        agent_version: String::new(),
        available_shells: vec!["/bin/sh".to_string()],
        available_serial_ports: vec!["/dev/ttyS0".to_string()],
        docker_available: false,
        available_docker_images: vec![],
    };

    let json_val = serde_json::to_value(&caps).unwrap();
    let roundtripped: AgentCapabilities = serde_json::from_value(json_val).unwrap();
    assert_eq!(roundtripped.connection_types.len(), 1);
    assert_eq!(roundtripped.connection_types[0]["typeId"], "serial");
    assert_eq!(roundtripped.max_sessions, 5);
    assert_eq!(roundtripped.available_shells, vec!["/bin/sh"]);
}

/// Helper mirroring the production path: deserialize the snake_case agent reply
/// into the shared `ConnectionDefinition` wire DTO, then convert to the frontend
/// `AgentDefinitionInfo` — exactly what `list_connections_and_folders` /
/// `save_definition` do after the migration.
fn definition_from_wire(v: serde_json::Value) -> Option<AgentDefinitionInfo> {
    serde_json::from_value::<ConnectionDefinition>(v)
        .ok()
        .map(AgentDefinitionInfo::from)
}

fn folder_from_wire(v: serde_json::Value) -> Option<AgentFolderInfo> {
    serde_json::from_value::<FolderDefinition>(v)
        .ok()
        .map(AgentFolderInfo::from)
}

/// Regression: the desktop deserializes snake_case connection fields from the
/// agent wire format into the shared DTO.
#[test]
fn parse_definition_from_snake_case_wire_format() {
    let wire = json!({
        "id": "conn-abc",
        "name": "Build Shell",
        "session_type": "shell",
        "config": {"shell": "/bin/bash"},
        "persistent": true,
        "folder_id": "folder-1"
    });
    let def = definition_from_wire(wire).unwrap();
    assert_eq!(def.id, "conn-abc");
    assert_eq!(def.name, "Build Shell");
    assert_eq!(def.session_type, "shell");
    assert!(def.persistent);
    assert_eq!(def.folder_id, Some("folder-1".to_string()));
}

/// A minimal reply defaults the optional fields, as the old hand-parser did.
#[test]
fn parse_definition_minimal() {
    let wire = json!({
        "id": "conn-1",
        "name": "Test",
        "session_type": "serial"
    });
    let def = definition_from_wire(wire).unwrap();
    assert_eq!(def.id, "conn-1");
    assert!(!def.persistent);
    assert_eq!(def.folder_id, None);
    assert_eq!(def.config, Value::Null);
}

/// #5021: a definition's snake_case icon colour / emoji reach the frontend as
/// camelCase `iconColor` / `iconEmoji`; an older agent's reply without them
/// leaves both keys off.
#[test]
fn parse_definition_icon_style_to_camel_case() {
    let def = definition_from_wire(json!({
        "id": "conn-1",
        "name": "Prod",
        "session_type": "shell",
        "icon_color": "red",
        "icon_emoji": "\u{1F680}"
    }))
    .unwrap();
    assert_eq!(def.icon_color.as_deref(), Some("red"));
    let v = serde_json::to_value(&def).unwrap();
    assert_eq!(v["iconColor"], "red");
    assert_eq!(v["iconEmoji"], "\u{1F680}");
    assert!(v.get("icon_color").is_none());

    let older =
        definition_from_wire(json!({"id": "c", "name": "O", "session_type": "shell"})).unwrap();
    let v = serde_json::to_value(&older).unwrap();
    assert!(v.get("iconColor").is_none() && v.get("iconEmoji").is_none());
}

/// A reply missing a required field is dropped (the typed equivalent of the old
/// parser returning `None`).
#[test]
fn parse_definition_returns_none_for_missing_required() {
    let wire = json!({"id": "conn-1", "name": "Test"});
    assert!(definition_from_wire(wire).is_none());
}

/// The desktop reads the `source_file` field for external connections.
#[test]
fn parse_definition_with_source_file() {
    let wire = json!({
        "id": "ext-1",
        "name": "Team Shell",
        "session_type": "local",
        "source_file": "/home/pi/team-connections.json"
    });
    let def = definition_from_wire(wire).unwrap();
    assert_eq!(
        def.source_file,
        Some("/home/pi/team-connections.json".to_string())
    );
}

/// Primary connections have no source_file.
#[test]
fn parse_definition_without_source_file() {
    let wire = json!({"id": "conn-1", "name": "Shell", "session_type": "local"});
    let def = definition_from_wire(wire).unwrap();
    assert_eq!(def.source_file, None);
}

/// source_file is omitted from JSON when None.
#[test]
fn definition_info_source_file_omitted_when_none() {
    let def = AgentDefinitionInfo {
        id: "conn-1".to_string(),
        name: "Test".to_string(),
        session_type: "shell".to_string(),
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
    };
    let v = serde_json::to_value(&def).unwrap();
    assert!(v.get("sourceFile").is_none());
}

/// source_file is camelCase in JSON when present.
#[test]
fn definition_info_source_file_camel_case() {
    let def = AgentDefinitionInfo {
        id: "ext-1".to_string(),
        name: "External".to_string(),
        session_type: "local".to_string(),
        config: json!({}),
        persistent: false,
        folder_id: None,
        terminal_options: None,
        icon: None,
        icon_color: None,
        icon_emoji: None,
        description: None,
        last_used_at: None,
        source_file: Some("/home/pi/team.json".to_string()),
    };
    let v = serde_json::to_value(&def).unwrap();
    assert_eq!(v["sourceFile"], "/home/pi/team.json");
    assert!(v.get("source_file").is_none());
}

/// Regression: the desktop deserializes snake_case folder fields from the agent
/// wire format into the shared DTO.
#[test]
fn parse_folder_from_snake_case_wire_format() {
    let wire = json!({
        "id": "folder-abc",
        "name": "Production",
        "parent_id": "folder-root",
        "is_expanded": true
    });
    let folder = folder_from_wire(wire).unwrap();
    assert_eq!(folder.id, "folder-abc");
    assert_eq!(folder.name, "Production");
    assert_eq!(folder.parent_id, Some("folder-root".to_string()));
    assert!(folder.is_expanded);
}

/// A root-level folder reply (no parent) parses with defaulted fields.
#[test]
fn parse_folder_root_level() {
    let wire = json!({"id": "folder-1", "name": "Root"});
    let folder = folder_from_wire(wire).unwrap();
    assert_eq!(folder.parent_id, None);
    assert!(!folder.is_expanded);
}

/// AgentDefinitionInfo serializes to camelCase for Tauri→frontend boundary.
#[test]
fn definition_info_serializes_camel_case() {
    let def = AgentDefinitionInfo {
        id: "conn-1".to_string(),
        name: "Test".to_string(),
        session_type: "shell".to_string(),
        config: json!({}),
        persistent: true,
        folder_id: Some("folder-1".to_string()),
        terminal_options: None,
        icon: None,
        icon_color: None,
        icon_emoji: None,
        description: None,
        last_used_at: None,
        source_file: None,
    };
    let v = serde_json::to_value(&def).unwrap();
    assert_eq!(v["sessionType"], "shell");
    assert_eq!(v["folderId"], "folder-1");
    // Verify no snake_case keys
    assert!(v.get("session_type").is_none());
    assert!(v.get("folder_id").is_none());
}

/// AgentFolderInfo serializes to camelCase for Tauri→frontend boundary.
#[test]
fn folder_info_serializes_camel_case() {
    let folder = AgentFolderInfo {
        id: "folder-1".to_string(),
        name: "Test".to_string(),
        parent_id: Some("folder-0".to_string()),
        is_expanded: true,
    };
    let v = serde_json::to_value(&folder).unwrap();
    assert_eq!(v["parentId"], "folder-0");
    assert_eq!(v["isExpanded"], true);
    // Verify no snake_case keys
    assert!(v.get("parent_id").is_none());
    assert!(v.get("is_expanded").is_none());
}

/// AgentConnectionsData contains both connections and folders.
#[test]
fn connections_data_serialization() {
    let data = AgentConnectionsData {
        connections: vec![AgentDefinitionInfo {
            id: "conn-1".to_string(),
            name: "Shell".to_string(),
            session_type: "shell".to_string(),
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
        }],
        folders: vec![AgentFolderInfo {
            id: "folder-1".to_string(),
            name: "Folder".to_string(),
            parent_id: None,
            is_expanded: false,
        }],
    };
    let v = serde_json::to_value(&data).unwrap();
    assert_eq!(v["connections"].as_array().unwrap().len(), 1);
    assert_eq!(v["folders"].as_array().unwrap().len(), 1);
    assert_eq!(v["connections"][0]["sessionType"], "shell");
    assert_eq!(v["folders"][0]["parentId"], Value::Null);
}

/// handle_notification routes `connection.monitoring.data` to the
/// correct monitoring channel based on the `host` field.
#[test]
fn handle_notification_routes_monitoring_data() {
    let b64 = base64::engine::general_purpose::STANDARD;
    let session_outputs: HashMap<String, OutputSender> = HashMap::new();
    let mut monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();

    let (tx, mut rx) = tokio::sync::mpsc::channel(4);
    monitoring_outputs.insert("session-42".to_string(), tx.into());

    let params = json!({
        "host": "session-42",
        "hostname": "myhost",
        "uptimeSeconds": 1234.5,
        "loadAverage": [0.1, 0.2, 0.3],
        "cpuUsagePercent": 50.0,
        "memoryTotalKb": 8000000,
        "memoryAvailableKb": 4000000,
        "memoryUsedPercent": 50.0,
        "diskTotalKb": 100000000,
        "diskUsedKb": 50000000,
        "diskUsedPercent": 50.0,
        "osInfo": "Linux 6.1"
    });

    handle_notification(
        "connection.monitoring.data",
        &params,
        &session_outputs,
        &monitoring_outputs,
        &b64,
    );

    let stats = rx.try_recv().expect("should have received monitoring data");
    assert_eq!(stats.hostname, "myhost");
    assert!((stats.cpu_usage_percent - 50.0).abs() < f64::EPSILON);
    assert_eq!(stats.os_info, "Linux 6.1");
}

/// handle_notification routes `connection.monitoring.status` to the host's
/// status channel once one is registered (#3321).
#[test]
fn handle_notification_routes_monitoring_status() {
    use termihub_core::monitoring::{MonitorStatus, MonitorStatusReason};
    let b64 = base64::engine::general_purpose::STANDARD;
    let session_outputs: HashMap<String, OutputSender> = HashMap::new();
    let mut monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();
    let (stats_tx, mut stats_rx) = tokio::sync::mpsc::channel(4);
    let (status_tx, mut status_rx) = tokio::sync::mpsc::channel(4);
    monitoring_outputs.insert(
        "self".to_string(),
        MonitoringRoute {
            stats: stats_tx,
            status: Some(status_tx),
        },
    );

    handle_notification(
        "connection.monitoring.status",
        &json!({"host": "self", "status": "offline", "reason": "parse"}),
        &session_outputs,
        &monitoring_outputs,
        &b64,
    );

    let report = status_rx.try_recv().expect("status report routed");
    assert_eq!(report.status, MonitorStatus::Offline);
    assert_eq!(report.reason, Some(MonitorStatusReason::Parse));
    assert!(stats_rx.try_recv().is_err(), "a status is not a sample");
}

/// A status report for a monitor that registered no status channel (an older
/// consumer), for an unknown host, or with a status this build does not know
/// is dropped without disturbing the sample route (#3321).
#[test]
fn handle_notification_drops_unroutable_monitoring_status() {
    let b64 = base64::engine::general_purpose::STANDARD;
    let session_outputs: HashMap<String, OutputSender> = HashMap::new();
    let mut monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();
    let (stats_tx, mut stats_rx) = tokio::sync::mpsc::channel(4);
    monitoring_outputs.insert("self".to_string(), stats_tx.into());

    for params in [
        json!({"host": "self", "status": "stale"}),
        json!({"host": "other", "status": "stale"}),
        json!({"host": "self", "status": "warpSpeed"}),
    ] {
        handle_notification(
            "connection.monitoring.status",
            &params,
            &session_outputs,
            &monitoring_outputs,
            &b64,
        );
    }
    assert!(stats_rx.try_recv().is_err());
}

/// An unknown notification method (e.g. one a newer agent adds) is ignored —
/// the property that lets an older desktop ignore `connection.monitoring.status`
/// (#3321).
#[test]
fn handle_notification_ignores_unknown_method() {
    let b64 = base64::engine::general_purpose::STANDARD;
    let session_outputs: HashMap<String, OutputSender> = HashMap::new();
    let mut monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();
    let (stats_tx, mut stats_rx) = tokio::sync::mpsc::channel(4);
    monitoring_outputs.insert("self".to_string(), stats_tx.into());

    handle_notification(
        "connection.monitoring.somethingNew",
        &json!({"host": "self"}),
        &session_outputs,
        &monitoring_outputs,
        &b64,
    );
    assert!(stats_rx.try_recv().is_err());
}

/// Regression test for #1660: a notification the agent emits *before* it
/// answers `initialize` must be buffered during the handshake and replayed
/// afterwards, not silently dropped. This reproduces the handshake read
/// loop's classification over a message stream (notification, then the init
/// response) and confirms the buffered notification still reaches the
/// desktop handlers. Before the fix, `classify_handshake_message` returned
/// `Skip` for the notification and the pre-init notice was discarded.
#[test]
fn preinit_notification_is_buffered_and_replayed() {
    let request_id: u64 = 1;

    // The agent emits a session output notification, then answers initialize.
    let payload = base64::engine::general_purpose::STANDARD.encode(b"hello");
    let lines = [
        format!(
            r#"{{"jsonrpc":"2.0","method":"connection.output","params":{{"session_id":"sess-1","data":"{payload}"}}}}"#
        ),
        r#"{"jsonrpc":"2.0","id":1,"result":{"capabilities":{}}}"#.to_string(),
    ];

    // Drive the same classification the handshake loop uses, collecting
    // pre-init notifications until the initialize response arrives.
    let mut buffered: Vec<(String, Value)> = Vec::new();
    let mut saw_response = false;
    for line in &lines {
        let msg = jsonrpc::parse_message(line).expect("valid message");
        match jsonrpc::classify_handshake_message(msg, request_id) {
            jsonrpc::HandshakeOutcome::Response(_) => {
                saw_response = true;
                break;
            }
            jsonrpc::HandshakeOutcome::Buffer { method, params } => {
                buffered.push((method, params));
            }
            jsonrpc::HandshakeOutcome::Rejected(m) => panic!("unexpected rejection: {m}"),
            jsonrpc::HandshakeOutcome::Skip => panic!("notification should be buffered"),
        }
    }

    assert!(saw_response, "should have seen the initialize response");
    assert_eq!(buffered.len(), 1, "pre-init notification must be retained");
    assert_eq!(buffered[0].0, "connection.output");

    // Replaying the buffered notification after init reaches the registered
    // session output channel — the same dispatch the live loop performs.
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut session_outputs: HashMap<String, OutputSender> = HashMap::new();
    let monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    session_outputs.insert("sess-1".to_string(), tx.into());

    for (method, params) in &buffered {
        handle_notification(method, params, &session_outputs, &monitoring_outputs, &b64);
    }

    let data = rx.try_recv().expect("buffered output should be delivered");
    assert_eq!(data, b"hello".to_vec());
}

/// handle_notification silently ignores monitoring data for unknown hosts.
#[test]
fn handle_notification_ignores_unknown_monitoring_host() {
    let b64 = base64::engine::general_purpose::STANDARD;
    let session_outputs: HashMap<String, OutputSender> = HashMap::new();
    let monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();

    let params = json!({
        "host": "unknown-host",
        "hostname": "myhost",
        "uptimeSeconds": 0.0,
        "loadAverage": [0.0, 0.0, 0.0],
        "cpuUsagePercent": 0.0,
        "memoryTotalKb": 0,
        "memoryAvailableKb": 0,
        "memoryUsedPercent": 0.0,
        "diskTotalKb": 0,
        "diskUsedKb": 0,
        "diskUsedPercent": 0.0,
        "osInfo": ""
    });

    // Should not panic — just silently drops the data.
    handle_notification(
        "connection.monitoring.data",
        &params,
        &session_outputs,
        &monitoring_outputs,
        &b64,
    );
}

/// Regression test for #627: reconnect_agent must stop when `alive` is set
/// to false by the caller (e.g. disconnect_agent). Without the alive check
/// the reconnect loop sleeps up to 3 minutes before giving up.
#[tokio::test]
async fn reconnect_agent_stops_when_alive_is_false() {
    let config = RemoteAgentConfig {
        host: "unreachable.example.com".to_string(),
        port: 22,
        username: "user".to_string(),
        auth_method: "password".to_string(),
        password: None,
        key_path: None,
        save_password: None,
        agent_path: None,
        external_connection_files: vec![],
        ..Default::default()
    };
    let settings = AgentSettings::default();
    let mut request_id = 0u64;
    let alive = AgentAlive::stopped();

    let result = reconnect_agent(
        &config,
        &settings,
        &mut request_id,
        &alive,
        &ReconnectTuning::PRODUCTION,
    )
    .await;

    assert!(result.is_err());
    let err = result.err().unwrap();
    assert!(
        err.contains("stopped") || err.contains("cancelled"),
        "expected stop-related error, got: {err}"
    );
}

/// `initialize` must report the desktop crate's real version in
/// `clientVersion`, not a hardcoded literal. The agent records this and echoes
/// it via `agent.list_connections` (the connected-client update guard, #1349),
/// so a constant makes every client look identical. Deriving it from
/// `CARGO_PKG_VERSION` also guards against the field silently going stale on the
/// next version bump (the old literal would have kept reporting `0.1.0`).
#[test]
fn initialize_params_report_real_client_version() {
    let settings = AgentSettings::default();
    let params = build_initialize_params(&settings, &[]);
    assert_eq!(
        params["clientVersion"],
        env!("CARGO_PKG_VERSION"),
        "clientVersion must track the desktop crate version, not a literal"
    );
    // The protocol/client identity fields stay as declared.
    assert_eq!(params["protocolVersion"], "0.24.0");
    assert_eq!(params["client"], "termihub-desktop");
}

/// #3051: the desktop requests a protocol version whose `initialize` result
/// is camelCase, so a current agent answers in the new shape.
#[test]
fn initialize_params_request_the_camel_case_result() {
    assert_eq!(DESKTOP_PROTOCOL_VERSION, "0.24.0");
    assert!(
        termihub_core::protocol::methods::initialize_result_is_camel_case(DESKTOP_PROTOCOL_VERSION)
    );
    let params = build_initialize_params(&AgentSettings::default(), &[]);
    assert_eq!(params["protocolVersion"], DESKTOP_PROTOCOL_VERSION);
}

/// serialize_request produces valid newline-terminated JSON-RPC.
#[test]
fn serialize_request_format() {
    let line = serialize_request(42, "connection.create", json!({"type": "shell"})).unwrap();
    assert!(line.ends_with('\n'));
    let parsed: Value = serde_json::from_str(line.trim()).unwrap();
    assert_eq!(parsed["id"], 42);
    assert_eq!(parsed["method"], "connection.create");
    assert_eq!(parsed["jsonrpc"], "2.0");
}

// ── Resource-hygiene helpers (#1239: reap / prune reconcile) ──

/// Build a placeholder [`AgentConnection`] over the given command sender.
///
/// Used by tests that need to keep the command *receiver* alive (e.g. the
/// timeout test, which sends a request the receiver never answers).
/// A valid but inert [`AbortHandle`] for map-manipulation tests that never
/// drive the task. Spawned on a process-wide throwaway runtime that is never
/// polled, so the task never runs and aborting the handle is a harmless no-op.
fn dummy_abort_handle() -> AbortHandle {
    use std::sync::OnceLock;
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    let rt = RT.get_or_init(|| {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("build throwaway test runtime")
    });
    rt.spawn(std::future::pending::<()>()).abort_handle()
}

/// A reattach config fixture for a placeholder [`AgentConnection`] (#3661).
fn test_reattach_config(password: Option<&str>) -> RetainedAgentConfig {
    RetainedAgentConfig {
        config: RemoteAgentConfig {
            host: "agent.example".to_string(),
            port: 22,
            username: "user".to_string(),
            auth_method: "password".to_string(),
            password: password.map(str::to_string),
            ..RemoteAgentConfig::default()
        },
        settings: AgentSettings::default(),
    }
}

fn make_agent_connection_with_tx(command_tx: UnboundedSender<AgentIoCommand>) -> AgentConnection {
    AgentConnection {
        command_tx,
        alive: AgentAlive::new(),
        reconnecting: Arc::new(AtomicBool::new(false)),
        io_task: dummy_abort_handle(),
        capabilities: AgentCapabilities {
            connection_types: vec![],
            max_sessions: 0,
            available_shells: vec![],
            available_serial_ports: vec![],
            docker_available: false,
            available_docker_images: vec![],
            monitoring_supported: false,
            tool_streaming: false,
            embedded_server_activity: false,
            session_processes: false,
            session_monitoring: false,
            session_files: false,
            unattended_connect: false,
            file_ranges: false,
            output_flow: false,
            host_file_attribute_ops: None,
            file_create_new: false,
            definition_icon_style: false,
            connection_description: false,
            serial_port_rescan: false,
            file_truncate: false,
            file_replace: false,
            request_cancel: false,
            ssh_raw_paths: false,
            telnet_commands: false,
            host_addresses: false,
            agent_version: String::new(),
        }
        .into(),
        ki_activity: crate::terminal::agent_ki_prompt::AgentPromptActivity::new(),
        client_id: String::new(),
        reattach_config: test_reattach_config(Some("secret")),
    }
}

/// Build a placeholder [`AgentConnection`] for map-manipulation tests.
///
/// The command channel receiver is dropped immediately — none of the
/// hygiene helpers send over it — so only `alive` is meaningful here.
pub(super) fn make_agent_connection(alive: bool) -> AgentConnection {
    let (command_tx, _command_rx) = mpsc::unbounded_channel::<AgentIoCommand>();
    let mut conn = make_agent_connection_with_tx(command_tx);
    conn.alive = if alive {
        AgentAlive::new()
    } else {
        AgentAlive::stopped()
    };
    conn
}

/// An exhausted reconnect self-reaps its own entry from the manager map
/// (via a weak reference) instead of leaving a zombie behind for lazy
/// eviction on the next `connect_agent`.
#[test]
fn reap_agent_removes_its_own_map_entry() {
    let agents: AgentMap = Arc::new(Mutex::new(HashMap::new()));
    let budgets: IoBudgetMap = Arc::new(Mutex::new(HashMap::new()));
    let own = make_agent_connection(false);
    let own_alive = own.alive.clone();
    let own_budget = IoBudget::new(AGENT_IO_DATA_BUDGET);
    {
        let mut guard = agents.lock().unwrap();
        guard.insert("agent-1".to_string(), own);
        guard.insert("agent-2".to_string(), make_agent_connection(true));
        let mut b = budgets.lock().unwrap();
        b.insert("agent-1".to_string(), own_budget.clone());
        b.insert("agent-2".to_string(), IoBudget::new(AGENT_IO_DATA_BUDGET));
    }

    reap_agent(&reaper_for(&agents, &budgets), "agent-1", &own_alive);

    let guard = agents.lock().unwrap();
    assert!(
        !guard.contains_key("agent-1"),
        "reaped agent must be removed from the map"
    );
    assert!(
        guard.contains_key("agent-2"),
        "unrelated agents must be left untouched"
    );
    let b = budgets.lock().unwrap();
    assert!(
        !b.contains_key("agent-1"),
        "the reaped agent's I/O budget goes with its entry (#4304)"
    );
    assert!(b.contains_key("agent-2"));
}

/// The [`AgentReaper`] a task spawned against these maps would hold.
fn reaper_for(agents: &AgentMap, budgets: &IoBudgetMap) -> AgentReaper {
    AgentReaper {
        agents: Arc::downgrade(agents),
        io_budgets: Arc::downgrade(budgets),
    }
}

/// #4304: a late reap from an old connection's I/O task must not
/// evict a newer connection that a concurrent `connect_agent` has published
/// under the same id — nor its I/O budget.
#[test]
fn reap_agent_spares_a_newer_entry_with_the_same_id() {
    let agents: AgentMap = Arc::new(Mutex::new(HashMap::new()));
    let budgets: IoBudgetMap = Arc::new(Mutex::new(HashMap::new()));
    // The old task's own `alive` flag: its entry has since been replaced.
    let stale_alive = AgentAlive::stopped();
    let newer_budget = IoBudget::new(AGENT_IO_DATA_BUDGET);
    agents
        .lock()
        .unwrap()
        .insert("agent-1".to_string(), make_agent_connection(true));
    budgets
        .lock()
        .unwrap()
        .insert("agent-1".to_string(), newer_budget.clone());

    reap_agent(&reaper_for(&agents, &budgets), "agent-1", &stale_alive);

    assert!(
        agents.lock().unwrap().contains_key("agent-1"),
        "a stale reap must leave the newer connection in place"
    );
    let b = budgets.lock().unwrap();
    assert!(
        b.get("agent-1")
            .is_some_and(|kept| Arc::ptr_eq(kept, &newer_budget)),
        "a stale reap must leave the newer connection's budget in place"
    );
}

/// A dead weak reference (manager already dropped) must not panic.
#[test]
fn reap_agent_tolerates_dropped_manager() {
    let reaper = {
        let agents: AgentMap = Arc::new(Mutex::new(HashMap::new()));
        let budgets: IoBudgetMap = Arc::new(Mutex::new(HashMap::new()));
        reaper_for(&agents, &budgets)
    };
    // Should be a no-op, not a panic.
    reap_agent(&reaper, "agent-1", &AgentAlive::stopped());
}

/// Prune sweeps every `alive == false` entry and returns the removed ids,
/// while surviving (alive) entries remain.
#[test]
fn prune_dead_agents_removes_only_dead_entries() {
    let agents: AgentMap = Arc::new(Mutex::new(HashMap::new()));
    {
        let mut guard = agents.lock().unwrap();
        guard.insert("dead-1".to_string(), make_agent_connection(false));
        guard.insert("alive-1".to_string(), make_agent_connection(true));
        guard.insert("dead-2".to_string(), make_agent_connection(false));
    }

    let mut removed = prune_dead_agents_from_map(&agents);
    removed.sort();
    assert_eq!(removed, vec!["dead-1".to_string(), "dead-2".to_string()]);

    let guard = agents.lock().unwrap();
    assert_eq!(guard.len(), 1);
    assert!(guard.contains_key("alive-1"));
}

/// After a successful reconnect, output/monitoring senders keyed by
/// session ids that did *not* recover are dropped, while senders for
/// surviving session ids remain.
#[test]
fn reconcile_output_senders_drops_non_recovered_sessions() {
    let mut session_outputs: HashMap<String, OutputSender> = HashMap::new();
    let mut monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();

    let (out_survivor, _r1) = std::sync::mpsc::channel();
    let (out_gone, _r2) = std::sync::mpsc::channel();
    session_outputs.insert("survivor".to_string(), out_survivor.into());
    session_outputs.insert("gone".to_string(), out_gone.into());

    let (mon_survivor, _r3) = tokio::sync::mpsc::channel(1);
    let (mon_gone, _r4) = tokio::sync::mpsc::channel(1);
    monitoring_outputs.insert("survivor".to_string(), mon_survivor.into());
    monitoring_outputs.insert("gone".to_string(), mon_gone.into());

    let mut live_ids = std::collections::HashSet::new();
    live_ids.insert("survivor".to_string());

    reconcile_output_senders(&mut session_outputs, &mut monitoring_outputs, &live_ids);

    assert!(session_outputs.contains_key("survivor"));
    assert!(!session_outputs.contains_key("gone"));
    assert!(monitoring_outputs.contains_key("survivor"));
    assert!(!monitoring_outputs.contains_key("gone"));
}

// ── I/O-task force-stop ──────────────────────────────────────────────

/// Build an [`AgentConnection`] whose I/O task is a real spawned future that
/// ignores its command channel and never returns — a stand-in for a task
/// wedged in a blocking op that can only be stopped by an abort. Returns the
/// connection plus the task's `JoinHandle` so the test can observe the abort.
pub(super) fn make_wedged_agent_connection() -> (AgentConnection, tokio::task::JoinHandle<()>) {
    let (command_tx, command_rx) = mpsc::unbounded_channel::<AgentIoCommand>();
    let command_tx_conn = command_tx.clone();
    // The task holds its own command sender (mirroring the real io_task's
    // `command_tx_task`) and parks forever, so neither a dropped external
    // sender nor a `Disconnect` can ever end it — only an abort can.
    let join = tokio::spawn(async move {
        let _held_rx = command_rx;
        let _held_tx = command_tx;
        std::future::pending::<()>().await;
    });
    let conn = AgentConnection {
        command_tx: command_tx_conn,
        alive: AgentAlive::new(),
        reconnecting: Arc::new(AtomicBool::new(false)),
        io_task: join.abort_handle(),
        capabilities: AgentCapabilities {
            connection_types: vec![],
            max_sessions: 0,
            available_shells: vec![],
            available_serial_ports: vec![],
            docker_available: false,
            available_docker_images: vec![],
            monitoring_supported: false,
            tool_streaming: false,
            embedded_server_activity: false,
            session_processes: false,
            session_monitoring: false,
            session_files: false,
            unattended_connect: false,
            file_ranges: false,
            output_flow: false,
            host_file_attribute_ops: None,
            file_create_new: false,
            definition_icon_style: false,
            connection_description: false,
            serial_port_rescan: false,
            file_truncate: false,
            file_replace: false,
            request_cancel: false,
            ssh_raw_paths: false,
            telnet_commands: false,
            host_addresses: false,
            agent_version: String::new(),
        }
        .into(),
        ki_activity: crate::terminal::agent_ki_prompt::AgentPromptActivity::new(),
        client_id: String::new(),
        reattach_config: test_reattach_config(Some("secret")),
    };
    (conn, join)
}

/// `disconnect_agent` force-stops a wedged I/O task via the retained
/// abort handle. The cooperative `Disconnect` can never reach a task parked in
/// a blocking reconnect (it also holds its own `command_tx` clone, so the
/// channel never closes), so without the abort the task and its SSH session
/// would leak. The abort is the guaranteed fallback.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disconnect_agent_aborts_wedged_io_task() {
    let app = tauri::test::mock_app();
    let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));

    let (conn, join) = make_wedged_agent_connection();
    {
        let mut agents = manager.agents.lock().unwrap();
        agents.insert("agent-1".to_string(), conn);
    }

    manager
        .disconnect_agent("agent-1")
        .expect("disconnect must succeed for a connected agent");

    // The task must actually stop — awaiting its handle resolves with a
    // cancellation, not by hanging for the timeout.
    let joined = tokio::time::timeout(std::time::Duration::from_secs(2), join)
        .await
        .expect("wedged io_task must be aborted, not left running");
    assert!(
        joined.expect_err("task was aborted").is_cancelled(),
        "the io_task must be stopped via abort"
    );
}

/// Pruning a dead-but-wedged entry also force-stops its task. A task
/// that flipped `alive` false without exiting would otherwise linger; the
/// prune sweep aborts it as it removes the map entry.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn prune_dead_agents_aborts_wedged_task() {
    let agents: AgentMap = Arc::new(Mutex::new(HashMap::new()));
    let (conn, join) = make_wedged_agent_connection();
    conn.alive.stop(); // mark dead so prune sweeps it
    {
        let mut guard = agents.lock().unwrap();
        guard.insert("dead-1".to_string(), conn);
    }

    let removed = prune_dead_agents_from_map(&agents);
    assert_eq!(removed, vec!["dead-1".to_string()]);

    let joined = tokio::time::timeout(std::time::Duration::from_secs(2), join)
        .await
        .expect("pruned wedged io_task must be aborted, not left running");
    assert!(
        joined.expect_err("task was aborted").is_cancelled(),
        "the io_task must be stopped via abort on prune"
    );
}

// ── Reconnect input handling ─────────────────────────────────────────

/// The command backlog that accumulates during an outage is filtered
/// on reconnect — terminal `SessionInput` is dropped (never replayed into the
/// recovered session), `SessionResize` is coalesced to the latest per session,
/// and control commands are preserved in order.
#[test]
fn filter_reconnect_backlog_drops_input_and_coalesces_resize() {
    let backlog = vec![
        AgentIoCommand::SessionInput {
            session_id: "s1".to_string(),
            data: b"stale-keystroke".to_vec(),
        },
        AgentIoCommand::SessionResize {
            session_id: "s1".to_string(),
            cols: 80,
            rows: 24,
        },
        AgentIoCommand::UnregisterSession {
            session_id: "s1".to_string(),
        },
        AgentIoCommand::SessionInput {
            session_id: "s1".to_string(),
            data: b"more-stale".to_vec(),
        },
        AgentIoCommand::SessionResize {
            session_id: "s1".to_string(),
            cols: 120,
            rows: 40,
        },
        AgentIoCommand::SessionResize {
            session_id: "s2".to_string(),
            cols: 10,
            rows: 10,
        },
    ];

    let kept = filter_reconnect_backlog(backlog);

    // No stale input survives.
    assert!(
        !kept
            .iter()
            .any(|c| matches!(c, AgentIoCommand::SessionInput { .. })),
        "buffered SessionInput must never be replayed after reconnect"
    );
    // The control command is preserved.
    assert_eq!(
        kept.iter()
            .filter(|c| matches!(c, AgentIoCommand::UnregisterSession { .. }))
            .count(),
        1,
        "control commands must survive the reconnect filter"
    );
    // Resize is coalesced to the latest per session (s1 → 120x40, s2 → 10x10).
    let mut resizes: Vec<(String, u16, u16)> = kept
        .iter()
        .filter_map(|c| match c {
            AgentIoCommand::SessionResize {
                session_id,
                cols,
                rows,
            } => Some((session_id.clone(), *cols, *rows)),
            _ => None,
        })
        .collect();
    resizes.sort();
    assert_eq!(
        resizes,
        vec![("s1".to_string(), 120, 40), ("s2".to_string(), 10, 10),],
        "only the latest resize per session must be kept"
    );
}

/// `send_session_input` drops terminal input at the source while the
/// agent is reconnecting, so it never enters the unbounded queue nor replays
/// into the recovered session. Once reconnected, input flows normally again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_session_input_dropped_while_reconnecting() {
    let app = tauri::test::mock_app();
    let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));

    let (command_tx, mut command_rx) = mpsc::unbounded_channel::<AgentIoCommand>();
    let reconnecting = Arc::new(AtomicBool::new(true));
    {
        let mut conn = make_agent_connection_with_tx(command_tx);
        conn.reconnecting = reconnecting.clone();
        let mut agents = manager.agents.lock().unwrap();
        agents.insert("agent-1".to_string(), conn);
    }

    // While reconnecting: the call succeeds (fire-and-forget) but enqueues
    // nothing — the keystroke is intentionally discarded.
    manager
        .send_session_input("agent-1", "sess", b"typed-during-outage")
        .expect("send must not error while reconnecting");
    assert!(
        command_rx.try_recv().is_err(),
        "input typed during a reconnect must be dropped, not queued for replay"
    );

    // Once reconnected the normal input path is exercised exactly as before.
    reconnecting.store(false, Ordering::SeqCst);
    manager
        .send_session_input("agent-1", "sess", b"live-input")
        .expect("send must succeed once reconnected");
    match command_rx.try_recv() {
        Ok(AgentIoCommand::SessionInput { session_id, data }) => {
            assert_eq!(session_id, "sess");
            assert_eq!(data, b"live-input");
        }
        Ok(_) => panic!("expected a SessionInput command, got a different variant"),
        Err(e) => panic!("expected input to be queued once reconnected, got {e:?}"),
    }
}

// ── Cancellable connect (#1235) ──────────────────────────────────────

/// A per-agent cancellation token registered before a connect can be fired
/// by `cancel_connect` and reports whether an in-flight connect was found.
#[test]
fn cancel_connect_fires_registered_token() {
    let registry: ConnectingRegistry = Arc::new(Mutex::new(HashMap::new()));
    let token = CancellationToken::new();
    register_connecting_token(&registry, "agent-1", token.clone());

    assert!(!token.is_cancelled());
    // A matching agent id fires its token and reports success.
    assert!(cancel_connect_token(&registry, "agent-1"));
    assert!(token.is_cancelled());

    // A non-matching id is a no-op.
    assert!(!cancel_connect_token(&registry, "agent-2"));
}

/// #4366: a Disconnect during the reconnect backoff ends
/// `reconnect_agent` at the stop instant — the backoff awaits the stop signal
/// instead of sleeping in 100 ms slices that re-check a flag. Paused time makes
/// this exact and deterministic: the first backoff is ~1 s, the stop lands at
/// 300 ms, and no connect is ever attempted.
#[tokio::test(start_paused = true)]
async fn reconnect_agent_stops_at_the_disconnect_instant_mid_backoff() {
    let config = RemoteAgentConfig {
        host: "unreachable.example.com".to_string(),
        port: 22,
        username: "user".to_string(),
        auth_method: "password".to_string(),
        ..Default::default()
    };
    let settings = AgentSettings::default();
    let mut request_id = 0u64;
    let alive = AgentAlive::new();
    let stopper = alive.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        stopper.stop();
    });

    let start = tokio::time::Instant::now();
    let result = reconnect_agent(
        &config,
        &settings,
        &mut request_id,
        &alive,
        &ReconnectTuning::PRODUCTION,
    )
    .await;

    assert_eq!(
        result.err().as_deref(),
        Some("Reconnect stopped by user"),
        "a stop mid-backoff must end the reconnect as stopped"
    );
    assert_eq!(
        start.elapsed(),
        std::time::Duration::from_millis(300),
        "the reconnect must end exactly at the stop, not on a later poll slice"
    );
}

/// `send_request` must return a real timeout error within the
/// bounded window when the agent never answers (e.g. the I/O task is wedged
/// in a multi-minute reconnect), rather than blocking for the whole reconnect
/// window and then reporting a "timed out" that never actually fired.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_request_times_out_when_no_response_arrives() {
    let app = tauri::test::mock_app();
    let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));

    // Hold the command receiver but never answer — modelling an io_task
    // parked in reconnect. Keeping `_command_rx` alive is what makes the
    // command send succeed (a dropped rx fails early with a different error),
    // so the test truly exercises the wait-timeout path.
    let (command_tx, _command_rx) = mpsc::unbounded_channel::<AgentIoCommand>();
    {
        let mut agents = manager.agents.lock().unwrap();
        agents.insert(
            "agent-1".to_string(),
            make_agent_connection_with_tx(command_tx),
        );
    }

    let started = std::time::Instant::now();
    let result = {
        let m = manager.clone();
        tokio::task::spawn_blocking(move || {
            m.send_request_with_timeout(
                "agent-1",
                termihub_core::protocol::methods::CONNECTIONS_LIST,
                serde_json::json!({}),
                std::time::Duration::from_millis(200),
            )
        })
        .await
        .expect("spawn_blocking join")
    };
    let elapsed = started.elapsed();

    let err = result.expect_err("a request with no response must return a timeout error");
    assert!(
        err.to_string().to_lowercase().contains("timed out"),
        "expected a real timeout error, got: {err}"
    );
    // #3959: typed at the source — a timeout, not an agent-reported error.
    assert!(matches!(err, TerminalError::AgentTimeout(_)), "{err:?}");
    assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::AgentTimeout);
    assert!(
        elapsed < std::time::Duration::from_secs(2),
        "send_request must fail fast on timeout, took {elapsed:?}"
    );

    // Prove the receiver was still alive across the wait — i.e. we exercised
    // the timeout path, not the send-failure path.
    drop(_command_rx);
}

/// #6028: an agent in the middle of a reconnect is connected, but a request to it
/// only queues: it is not reachable.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reconnecting_agent_is_connected_but_not_reachable() {
    let app = tauri::test::mock_app();
    let manager = AgentConnectionManager::new(app.handle().clone());
    let (command_tx, _command_rx) = mpsc::unbounded_channel::<AgentIoCommand>();
    let conn = make_agent_connection_with_tx(command_tx);
    let (alive, reconnecting) = (conn.alive.clone(), conn.reconnecting.clone());
    manager
        .agents
        .lock()
        .unwrap()
        .insert("agent-1".to_string(), conn);
    let client: &dyn AgentRpcClient = &manager;
    assert!(client.is_reachable("agent-1"));
    assert!(!client.is_reachable("other"));
    reconnecting.store(true, Ordering::SeqCst);
    assert!(client.is_connected("agent-1"));
    assert!(!client.is_reachable("agent-1"));
    reconnecting.store(false, Ordering::SeqCst);
    alive.stop();
    assert!(!client.is_reachable("agent-1"));
}

/// #6028: a request works on every thread that sends one: the main thread of a
/// synchronous command and a plain startup thread have no runtime, the quit
/// teardown is an async task. Each gets its answer instead of a panic.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_request_works_on_every_kind_of_thread() {
    let app = tauri::test::mock_app();
    let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));
    let (command_tx, mut command_rx) = mpsc::unbounded_channel::<AgentIoCommand>();
    manager.agents.lock().unwrap().insert(
        "agent-1".to_string(),
        make_agent_connection_with_tx(command_tx),
    );
    tokio::spawn(async move {
        while let Some(AgentIoCommand::Request { response_tx, .. }) = command_rx.recv().await {
            let _ = response_tx.send(Ok(serde_json::json!({"stopped": true})));
        }
    });
    let ask = |m: &AgentConnectionManager<tauri::test::MockRuntime>| {
        m.send_request(
            "agent-1",
            termihub_core::protocol::methods::SERVICE_STOP,
            serde_json::json!({"instanceId": "web"}),
        )
        .expect("answered")
    };
    let m = manager.clone();
    let plain = std::thread::spawn(move || ask(&m));
    let plain = tokio::task::spawn_blocking(move || plain.join())
        .await
        .expect("join");
    assert!(plain.is_ok(), "a plain thread gets its answer");
    let m = manager.clone();
    let task = tokio::spawn(async move { ask(&m) }).await;
    assert!(task.is_ok(), "an async task gets its answer");
    let m = manager.clone();
    assert!(tokio::task::spawn_blocking(move || ask(&m)).await.is_ok());
}

/// #3959: the prompt-excluding request wait (used by `connection.create`) types
/// its elapsed deadline as an agent timeout too, not an agent-reported error.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_request_excluding_prompts_times_out_as_agent_timeout() {
    let app = tauri::test::mock_app();
    let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));
    let (command_tx, command_rx) = mpsc::unbounded_channel::<AgentIoCommand>();
    {
        let mut agents = manager.agents.lock().unwrap();
        agents.insert(
            "agent-1".to_string(),
            make_agent_connection_with_tx(command_tx),
        );
    }

    let err = {
        let m = manager.clone();
        tokio::task::spawn_blocking(move || {
            m.send_request_excluding_prompts(
                "agent-1",
                termihub_core::protocol::methods::CONNECTIONS_LIST,
                serde_json::json!({}),
                std::time::Duration::from_millis(200),
                None,
            )
        })
        .await
        .expect("spawn_blocking join")
        .expect_err("a request with no response must time out")
    };
    assert!(matches!(err, TerminalError::AgentTimeout(_)), "{err:?}");
    assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::AgentTimeout);
    // The receiver stayed alive across the wait: the timeout path, not a close.
    drop(command_rx);
}

/// #2840: drive one `send_request` against a fake I/O task that answers the
/// request via `answer`, returning the typed error the caller sees.
async fn send_request_error_with(
    answer: impl FnOnce(oneshot::Sender<Result<Value, AgentRpcFailure>>) + Send + 'static,
) -> TerminalError {
    let app = tauri::test::mock_app();
    let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));
    let (command_tx, mut command_rx) = mpsc::unbounded_channel::<AgentIoCommand>();
    manager.agents.lock().unwrap().insert(
        "agent-1".to_string(),
        make_agent_connection_with_tx(command_tx),
    );
    tokio::spawn(async move {
        if let Some(AgentIoCommand::Request { response_tx, .. }) = command_rx.recv().await {
            answer(response_tx);
        }
    });
    let m = manager.clone();
    tokio::task::spawn_blocking(move || {
        m.send_request_with_timeout(
            "agent-1",
            termihub_core::protocol::methods::AGENT_REQUEST_DEFERRED_UPDATE,
            serde_json::json!({}),
            std::time::Duration::from_secs(5),
        )
    })
    .await
    .expect("spawn_blocking join")
    .expect_err("the request must fail")
}

/// #2840: an in-flight request failed by the link-drop drain (the agent's
/// binary swap tearing down the transport) surfaces the typed
/// `agent_transport_closed` code, not a generic `remote_error`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_request_drained_by_a_transport_drop_is_typed_transport_closed() {
    let err = send_request_error_with(|tx| {
        let _ = tx.send(Err(AgentRpcFailure::transport_closed(
            "Agent connection lost",
        )));
    })
    .await;
    assert!(
        matches!(err, TerminalError::AgentTransportClosed(_)),
        "{err:?}"
    );
    let envelope = serde_json::to_value(&err).unwrap();
    assert_eq!(envelope["code"], "agent_transport_closed");
    // The human text is unchanged by the retype.
    assert_eq!(
        envelope["message"],
        "Remote agent error: Agent connection lost"
    );
}

/// #2840: a reply channel dropped without an answer (the I/O task died with
/// the transport) is the same typed transport close.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_request_whose_reply_channel_drops_is_typed_transport_closed() {
    let err = send_request_error_with(drop).await;
    assert_eq!(
        err.code(),
        crate::utils::errors::IpcErrorCode::AgentTransportClosed,
        "{err:?}"
    );
}

/// #2840: an application-level JSON-RPC error the agent itself reported (it
/// refused the update) stays `remote_error` — even when its text talks about a
/// closed connection. Classified by source, never by message text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_request_agent_reported_error_is_not_transport_closed() {
    let err = send_request_error_with(|tx| {
        let _ = tx.send(Err(AgentRpcFailure::from_error_response(
            Some(termihub_core::protocol::errors::INTERNAL_ERROR),
            "update refused: connection closed by policy".to_string(),
            None,
        )));
    })
    .await;
    assert!(matches!(err, TerminalError::RemoteError(_)), "{err:?}");
    assert_eq!(err.code(), crate::utils::errors::IpcErrorCode::RemoteError);
}

/// #2840: when the I/O task is already gone (its command receiver dropped),
/// the request fails with the typed transport close too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_request_to_a_gone_io_task_is_typed_transport_closed() {
    let app = tauri::test::mock_app();
    let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));
    let (command_tx, command_rx) = mpsc::unbounded_channel::<AgentIoCommand>();
    drop(command_rx);
    manager.agents.lock().unwrap().insert(
        "agent-1".to_string(),
        make_agent_connection_with_tx(command_tx),
    );
    let m = manager.clone();
    let err = tokio::task::spawn_blocking(move || {
        m.send_request(
            "agent-1",
            termihub_core::protocol::methods::AGENT_REQUEST_UPDATE,
            serde_json::json!({}),
        )
    })
    .await
    .expect("spawn_blocking join")
    .expect_err("a gone I/O task must fail the request");
    assert_eq!(
        err.code(),
        crate::utils::errors::IpcErrorCode::AgentTransportClosed,
        "{err:?}"
    );
}

/// The RAII guard clears the registry entry when the connect finishes, so a
/// later cancel targets only live connects (no stale token left behind).
#[test]
fn connecting_guard_clears_registry_entry() {
    let registry: ConnectingRegistry = Arc::new(Mutex::new(HashMap::new()));
    {
        let token = CancellationToken::new();
        register_connecting_token(&registry, "agent-1", token);
        let _guard = ConnectingGuard {
            map: registry.clone(),
            id: "agent-1".to_string(),
            end_claimed: Arc::new(AtomicBool::new(false)),
        };
        assert!(registry.lock().unwrap().contains_key("agent-1"));
    }
    // Guard dropped → entry gone → cancel finds nothing.
    assert!(!cancel_connect_token(&registry, "agent-1"));
}

/// A token fired before the connect body begins aborts the blocking connect+handshake promptly
/// instead of waiting it out (#1235). Mirrors the `connect_and_authenticate` + initialize handshake
/// being wrapped in `tokio::select!` against the token.
#[tokio::test]
async fn run_cancellable_aborts_when_token_already_fired() {
    let token = CancellationToken::new();
    token.cancel();

    // The connect body would sleep for 30s; a working cancel returns at once.
    let result: Result<(), TerminalError> = run_connect_cancellable(&token, async {
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        Ok(())
    })
    .await;

    assert!(result.is_err(), "a cancelled connect must return an error");
    let err = result.err().unwrap().to_string();
    assert!(
        err.to_lowercase().contains("cancel"),
        "expected a cancellation error, got: {err}"
    );
}

/// Firing the token while the connect body is in flight aborts it promptly.
#[tokio::test]
async fn run_cancellable_aborts_in_flight_connect() {
    let token = CancellationToken::new();
    let token_clone = token.clone();

    let join = tokio::spawn(async move {
        run_connect_cancellable(&token_clone, async {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            Ok::<(), TerminalError>(())
        })
        .await
    });

    // Give the body a moment to start, then cancel.
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    token.cancel();

    let result = join.await.expect("join");
    assert!(result.is_err(), "an in-flight cancel must return an error");
}

/// Without a cancel the body runs to completion and its value is returned.
#[tokio::test]
async fn run_cancellable_returns_body_result_when_not_cancelled() {
    let token = CancellationToken::new();
    let result: Result<u32, TerminalError> =
        run_connect_cancellable(&token, async { Ok(42) }).await;
    assert_eq!(result.unwrap(), 42);
}

// ── Golden vector: the agent transport on the shared policy (#3730) ──
//
// Pins the reconnect schedule + give-up the agent's in-task loop produces. This
// is the highest-blast-radius reconnect path (every remote agent session), so
// the bar is exact: the loop must follow the shared policy — nominal (worst-case)
// schedule 1,2,4,8,16,30,30,30,30,30 s, give up after exactly 10 attempts — and
// its jitter must only ever shorten a window.

/// The agent's nominal (worst-case) reconnect delays, in whole ms. Attempts
/// 6..=10 sit at the 30 s cap.
const AGENT_GOLDEN_DELAYS_MS: [i64; 10] = [
    1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000, 30_000, 30_000,
];

/// Walk the agent's `Drop → (Attempt → Failure)*` sequence — exactly what
/// `reconnect_agent` drives — returning the armed delays and the final state.
fn walk_agent_schedule(
    rand: &mut dyn FnMut() -> f64,
) -> (Vec<i64>, termihub_core::reconnect_backoff::ReconnectState) {
    use termihub_core::reconnect_backoff::{
        reconnect_reducer, ReconnectEvent, ReconnectPhase, INITIAL_RECONNECT_STATE,
    };
    let config = super::AGENT_RECONNECT_POLICY;
    let mut state = reconnect_reducer(
        &INITIAL_RECONNECT_STATE,
        ReconnectEvent::Drop,
        &config,
        rand,
    );
    let mut delays = Vec::new();
    while state.phase == ReconnectPhase::Waiting {
        delays.push(state.delay_ms);
        state = reconnect_reducer(&state, ReconnectEvent::Attempt, &config, rand);
        state = reconnect_reducer(&state, ReconnectEvent::Failure, &config, rand);
    }
    (delays, state)
}

#[test]
fn agent_transport_follows_the_shared_reconnect_policy() {
    use termihub_core::reconnect_backoff::RECONNECT_POLICY;
    assert_eq!(super::AGENT_RECONNECT_POLICY, RECONNECT_POLICY);
}

/// #4404: the reconnect test seam leaves production untouched — a new manager's
/// I/O tasks reconnect on the shared policy with the 45 s handshake bound.
#[test]
fn a_new_manager_reconnects_with_the_production_tuning() {
    assert_eq!(
        ReconnectTuning::PRODUCTION,
        ReconnectTuning {
            handshake_timeout: AGENT_HANDSHAKE_TIMEOUT,
            policy: super::AGENT_RECONNECT_POLICY,
            // #5339: production backoff waits on the real tokio timer.
            clock: &super::backoff_clock::TOKIO_BACKOFF_CLOCK,
        }
    );
    let app = tauri::test::mock_app();
    let manager = AgentConnectionManager::new(app.handle().clone());
    assert_eq!(manager.reconnect_tuning, ReconnectTuning::PRODUCTION);
}

#[test]
fn golden_vector_agent_backoff_sequence_then_give_up() {
    use termihub_core::reconnect_backoff::ReconnectPhase;
    // A draw of 0 never shortens a window: the nominal, worst-case schedule.
    let (delays, state) = walk_agent_schedule(&mut || 0.0);
    assert_eq!(
        delays,
        AGENT_GOLDEN_DELAYS_MS.to_vec(),
        "agent reconnect backoff must be at most 1,2,4,8,16,30,30,30,30,30 s"
    );
    assert_eq!(
        state.phase,
        ReconnectPhase::Gaveup,
        "after 10 failed attempts the engine gives up (the loop's exhausted Err)"
    );
    assert_eq!(
        state.attempt,
        super::AGENT_RECONNECT_POLICY.max_attempts,
        "exactly `max_attempts` (10) attempts are made before giving up"
    );
}

#[test]
fn agent_jittered_schedule_stays_within_the_shared_bounds() {
    use termihub_core::reconnect_backoff::{SeededJitter, RECONNECT_GIVE_UP_WINDOW_MS};
    for seed in 0..64u64 {
        let mut jitter = SeededJitter::new(seed);
        let (delays, state) = walk_agent_schedule(&mut || jitter.next_f64());
        assert_eq!(delays.len(), AGENT_GOLDEN_DELAYS_MS.len());
        assert_eq!(state.attempt, super::AGENT_RECONNECT_POLICY.max_attempts);
        for (d, nominal) in delays.iter().zip(AGENT_GOLDEN_DELAYS_MS) {
            assert!(*d <= nominal, "seed {seed}: {d} above nominal {nominal}");
            assert!(
                *d >= nominal / 2,
                "seed {seed}: {d} below half of {nominal}"
            );
        }
        assert!(delays.iter().sum::<i64>() <= RECONNECT_GIVE_UP_WINDOW_MS);
    }
}

// ── Streaming tool-run routing (#3353) ─────────────────────────────

#[test]
fn tool_run_notifications_route_to_their_run_and_done_drops_the_route() {
    use termihub_core::protocol::methods::{TOOL_DONE, TOOL_EVENT};
    let (tx, mut rx) = mpsc::unbounded_channel();
    let mut routes: HashMap<String, ToolRunSender> = HashMap::new();
    routes.insert("r1".to_string(), tx);

    let ev = json!({ "runId": "r1", "events": [{ "kind": "result", "payload": { "i": 1 } }] });
    assert!(route_tool_run_notification(&mut routes, TOOL_EVENT, &ev));
    match rx.try_recv().expect("event routed") {
        ToolRunMessage::Events(events) => {
            assert_eq!(events.len(), 1);
            assert_eq!(events[0].payload["i"], 1);
        }
        other => panic!("expected events, got {other:?}"),
    }

    // An unknown run's notification is consumed and dropped.
    let stray = json!({ "runId": "other", "events": [] });
    assert!(route_tool_run_notification(&mut routes, TOOL_EVENT, &stray));
    assert!(rx.try_recv().is_err());

    let done = json!({ "runId": "r1", "result": { "total": 1 }, "cancelled": true });
    assert!(route_tool_run_notification(&mut routes, TOOL_DONE, &done));
    match rx.try_recv().expect("done routed") {
        ToolRunMessage::Done(d) => {
            assert!(d.cancelled);
            assert_eq!(d.result, Some(json!({ "total": 1 })));
            assert_eq!(d.dropped_events, 0);
        }
        other => panic!("expected done, got {other:?}"),
    }
    assert!(routes.is_empty(), "tool.done drops the route");

    // Anything else is not a tool-run notification.
    assert!(!route_tool_run_notification(
        &mut routes,
        "connection.output",
        &json!({})
    ));
}

#[test]
fn capabilities_without_tool_streaming_default_to_false() {
    // An older agent's `initialize` has no `toolStreaming` → one-shot fallback.
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
    }))
    .unwrap();
    assert!(!caps.tool_streaming);
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
        "toolStreaming": true,
    }))
    .unwrap();
    assert!(caps.tool_streaming);
}

/// #5021: an older agent's `initialize` has no `definitionIconStyle`, so the
/// editor hides the icon colour / emoji controls for its definitions.
#[test]
fn capabilities_without_definition_icon_style_default_to_false() {
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
    }))
    .unwrap();
    assert!(!caps.definition_icon_style);
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
        "definitionIconStyle": true,
    }))
    .unwrap();
    assert!(caps.definition_icon_style);
    assert_eq!(
        serde_json::to_value(&caps).unwrap()["definitionIconStyle"],
        true
    );
}

/// #5069: an older agent's `initialize` has no `serialPortRescan`, so the
/// connection editor keeps its `availableSerialPorts` snapshot and never calls
/// `serial.list_ports`.
#[test]
fn capabilities_without_serial_port_rescan_default_to_false() {
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
        "availableSerialPorts": ["/dev/ttyUSB0"],
    }))
    .unwrap();
    assert!(!caps.serial_port_rescan);
    assert_eq!(caps.available_serial_ports, vec!["/dev/ttyUSB0"]);
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
        "serialPortRescan": true,
    }))
    .unwrap();
    assert!(caps.serial_port_rescan);
    assert_eq!(
        serde_json::to_value(&caps).unwrap()["serialPortRescan"],
        true
    );
}

#[test]
fn capabilities_without_session_processes_default_to_false() {
    // A pre-0.20.0 agent's `initialize` lacks `sessionProcesses` (#3210) → the
    // desktop tells the user to update the agent instead of listing processes
    // of an agent-hosted SSH/Docker/WSL session.
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
    }))
    .unwrap();
    assert!(!caps.session_processes);
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
        "sessionProcesses": true,
    }))
    .unwrap();
    assert!(caps.session_processes);
    assert_eq!(
        serde_json::to_value(&caps).unwrap()["sessionProcesses"],
        json!(true)
    );
}

#[test]
fn capabilities_without_session_monitoring_default_to_false() {
    // A pre-0.21.0 agent's `initialize` lacks `sessionMonitoring` (#3871) → the
    // desktop tells the user to update the agent instead of subscribing to an
    // agent-hosted SSH/Docker/WSL session it cannot monitor.
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
    }))
    .unwrap();
    assert!(!caps.session_monitoring);
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
        "sessionMonitoring": true,
    }))
    .unwrap();
    assert!(caps.session_monitoring);
    assert_eq!(
        serde_json::to_value(&caps).unwrap()["sessionMonitoring"],
        json!(true)
    );
}

#[test]
fn capabilities_without_session_files_default_to_false() {
    // A pre-0.22.0 agent's `initialize` lacks `sessionFiles` (#3242) → the
    // desktop tells the user to update the agent instead of browsing an
    // agent-hosted SSH/Docker/FTP/WSL session it cannot serve.
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
    }))
    .unwrap();
    assert!(!caps.session_files);
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
        "sessionFiles": true,
    }))
    .unwrap();
    assert!(caps.session_files);
    assert_eq!(
        serde_json::to_value(&caps).unwrap()["sessionFiles"],
        json!(true)
    );
}

#[test]
fn capabilities_without_embedded_server_activity_default_to_false() {
    // An older agent's `initialize` lacks `embeddedServerActivity` (#3453) →
    // the desktop never calls `embedded_server.activity` on it.
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
    }))
    .unwrap();
    assert!(!caps.embedded_server_activity);
    let caps: AgentCapabilities = serde_json::from_value(json!({
        "connectionTypes": [],
        "maxSessions": 5,
        "embeddedServerActivity": true,
    }))
    .unwrap();
    assert!(caps.embedded_server_activity);
    // Re-serialized camelCase for the frontend.
    assert_eq!(
        serde_json::to_value(&caps).unwrap()["embeddedServerActivity"],
        true
    );
}

/// The production (non-test) part of a Rust source file.
fn production_source(src: &str) -> &str {
    src.split("#[cfg(test)]\nmod tests").next().unwrap_or(src)
}

/// Name of the function enclosing byte offset `at` in `src`.
fn enclosing_fn(src: &str, at: usize) -> String {
    let head = &src[..at];
    let start = head.rfind("fn ").expect("occurrence inside a function") + 3;
    head[start..]
        .chars()
        .take_while(|c| c.is_alphanumeric() || *c == '_')
        .collect()
}

/// Enclosing function names of every occurrence of `needle` in `src`.
fn call_sites(src: &str, needle: &str) -> Vec<String> {
    src.match_indices(needle)
        .map(|(at, _)| enclosing_fn(src, at))
        .collect()
}

/// #3395 audit (single-attach, maintainer decision 2026-09-26): taking
/// over another desktop's session must always be explicit. The desktop sends
/// `connection.attach { takeover: true }` only from the explicit actions — the
/// evicted tab's **Reclaim** (`reclaim_session` command) and the confirmed
/// **Take over** in Running Sessions (`take_over_agent_session` command). Every
/// implicit path (re-open, redrive, persistent re-attach) goes through the plain
/// `attach_session`.
#[test]
fn takeover_attach_originates_only_from_explicit_actions() {
    let agent_manager = production_source(include_str!("../agent_manager.rs"));
    assert_eq!(
        call_sites(agent_manager, "SessionAttachParams {"),
        vec!["send_attach"],
        "connection.attach params are built in one place"
    );
    assert_eq!(
        call_sites(
            agent_manager,
            "self.send_attach(agent_id, remote_session_id, true)"
        ),
        vec!["reclaim_session"]
    );
    assert_eq!(
        call_sites(
            agent_manager,
            "self.send_attach(agent_id, remote_session_id, false)"
        ),
        vec!["attach_session"]
    );

    // Who calls the takeover (`reclaim_session`) in production code.
    let session_cmds = production_source(include_str!("../../commands/session.rs"));
    assert_eq!(
        call_sites(session_cmds, ".reclaim_session("),
        vec!["reclaim_session"],
        "the Reclaim command"
    );
    let agent_cmds = production_source(include_str!("../../commands/agent.rs"));
    assert_eq!(
        call_sites(agent_cmds, ".reclaim_session("),
        vec!["take_over_agent_session"],
        "the confirmed Take over command"
    );
    let session_manager = production_source(include_str!("../../session/manager.rs"));
    assert_eq!(
        call_sites(session_manager, ".reclaim_session("),
        vec!["reclaim_session"],
        "SessionManager::reclaim_session, reached only from the Reclaim command"
    );
    for (name, src) in [
        (
            "session/persistent_controller.rs",
            include_str!("../../session/persistent_controller.rs"),
        ),
        (
            "session/remote_proxy.rs",
            include_str!("../../session/remote_proxy.rs"),
        ),
        (
            "session_projection/redrive.rs",
            include_str!("../../session_projection/redrive.rs"),
        ),
    ] {
        assert!(
            !production_source(src).contains("reclaim_session("),
            "{name}: an implicit re-attach path must never take over"
        );
    }
}

// ── Agent keyboard-interactive prompt relay (#3375) ─────────────────

#[test]
fn initialize_advertises_keyboard_interactive_prompt_support() {
    let params = build_initialize_params(&AgentSettings::default(), &[]);
    assert_eq!(
        params["clientCapabilities"]["keyboardInteractivePrompts"],
        true
    );
}

/// #4542: the desktop reads fractional `latencyMs`, so it tells the agent to
/// stop rounding streamed latencies to whole milliseconds.
#[test]
fn initialize_advertises_fractional_latency_support() {
    let params = build_initialize_params(&AgentSettings::default(), &[]);
    assert_eq!(params["clientCapabilities"]["fractionalLatency"], true);
}

#[test]
fn ki_respond_line_carries_answers_or_null() {
    let answers = vec![Zeroizing::new("123456".to_string())];
    let line = serialize_ki_respond(9, "r-1", Some(&answers)).expect("serializes");
    assert!(line.ends_with('\n'));
    let v: Value = serde_json::from_str(line.trim()).unwrap();
    assert_eq!(
        v["method"],
        termihub_core::protocol::methods::SSH_KEYBOARD_INTERACTIVE_RESPOND
    );
    assert_eq!(v["id"], 9);
    assert_eq!(v["params"]["requestId"], "r-1");
    assert_eq!(v["params"]["responses"], json!(["123456"]));

    let cancel = serialize_ki_respond(10, "r-2", None).expect("serializes");
    let v: Value = serde_json::from_str(cancel.trim()).unwrap();
    assert!(v["params"]["responses"].is_null());
}

/// #7126: an agent's update refusal reaches the IPC envelope as its own code,
/// with the agent's text kept only as the message (the marker stripped).
#[test]
fn agent_update_refusals_reach_the_ipc_code() {
    use crate::utils::errors::IpcErrorCode;
    use termihub_core::protocol::errors::{
        UPDATE_DOWNGRADE_REFUSED, UPDATE_SIGNATURE_REJECTED, UPDATE_UNAUTHORIZED,
    };
    let cases = [
        (
            UPDATE_SIGNATURE_REJECTED,
            IpcErrorCode::UpdateSignatureRejected,
        ),
        (
            UPDATE_DOWNGRADE_REFUSED,
            IpcErrorCode::UpdateDowngradeRefused,
        ),
        (UPDATE_UNAUTHORIZED, IpcErrorCode::UpdateUnauthorized),
    ];
    for (rpc_code, ipc_code) in cases {
        let line = json!({
            "jsonrpc": "2.0",
            "id": 4,
            "error": { "code": rpc_code, "message": "Update signature rejected: bad" },
        })
        .to_string();
        let crate::terminal::jsonrpc::JsonRpcMessage::Error {
            code,
            message,
            data,
            ..
        } = crate::terminal::jsonrpc::parse_message(&line).unwrap()
        else {
            panic!("expected an error response");
        };
        let err = AgentRpcFailure::from_error_response(code, message, data.as_ref())
            .into_terminal_error();
        assert_eq!(err.code(), ipc_code, "{rpc_code}");
        let envelope = serde_json::to_value(&err).unwrap();
        assert_eq!(
            envelope["message"],
            "Remote agent error: Update signature rejected: bad"
        );
    }
}

/// #7397: a create cancelled in flight is shown as cancelled, not failed.
#[test]
fn a_cancelled_request_maps_to_cancelled() {
    let cancelled = AgentRpcFailure {
        code: Some(termihub_core::protocol::errors::REQUEST_CANCELLED),
        message: "Connect cancelled".into(),
        connect_failure: None,
        file_failure: None,
        free_port: None,
        bind_cause: None,
        transport_closed: false,
    };
    assert!(matches!(
        cancelled.into_terminal_error(),
        TerminalError::Cancelled
    ));
}

#[test]
fn relayed_prompt_outcomes_map_to_typed_errors() {
    use termihub_core::protocol::errors::{AUTH_CANCELLED, SECOND_FACTOR_FAILED};
    let cancelled = AgentRpcFailure {
        code: Some(AUTH_CANCELLED),
        message: "Authentication was cancelled".into(),
        connect_failure: None,
        file_failure: None,
        free_port: None,
        bind_cause: None,
        transport_closed: false,
    };
    assert!(matches!(
        cancelled.into_terminal_error(),
        TerminalError::Cancelled
    ));
    let otp = AgentRpcFailure {
        code: Some(SECOND_FACTOR_FAILED),
        message: "rejected".into(),
        connect_failure: None,
        file_failure: None,
        free_port: None,
        bind_cause: None,
        transport_closed: false,
    };
    assert!(matches!(
        otp.into_terminal_error(),
        TerminalError::SecondFactorFailed
    ));
}

/// The agent→desktop path for an agent-hosted connect failure (#3751): the
/// exact error line a 0.18.0 agent writes for `connection.create` is parsed,
/// and the typed kind reaches the IPC envelope `code` the overlay picks its
/// hint from, with the human message unchanged.
#[test]
fn agent_hosted_connect_failure_kind_reaches_the_ipc_code() {
    use crate::utils::errors::IpcErrorCode;
    use termihub_core::errors::ConnectFailureKind as K;
    let cases = [
        (K::Timeout, IpcErrorCode::Timeout),
        (K::AgentAuthFailed, IpcErrorCode::AgentAuthFailed),
        (K::NotFound, IpcErrorCode::NotFound),
        (K::PermissionDenied, IpcErrorCode::PermissionDenied),
        (K::Busy, IpcErrorCode::Busy),
        (K::Refused, IpcErrorCode::Refused),
        (K::Unreachable, IpcErrorCode::Unreachable),
        (K::Dns, IpcErrorCode::Dns),
    ];
    for (kind, code) in cases {
        let line = json!({
            "jsonrpc": "2.0",
            "id": 7,
            "error": {
                "code": termihub_core::protocol::errors::SESSION_CREATION_FAILED,
                "message": "Spawn failed: Serial port “/dev/ttyUSB0” is busy",
                "data": { "connect_failure": kind.code() },
            },
        })
        .to_string();
        let crate::terminal::jsonrpc::JsonRpcMessage::Error {
            code: rpc_code,
            message,
            data,
            ..
        } = crate::terminal::jsonrpc::parse_message(&line).unwrap()
        else {
            panic!("expected an error response");
        };
        let err = AgentRpcFailure::from_error_response(rpc_code, message, data.as_ref())
            .into_terminal_error();
        assert_eq!(err.code(), code);
        let envelope = serde_json::to_value(&err).unwrap();
        assert_eq!(envelope["code"], kind.code());
        // The `Remote agent error:` prefix is dropped for a typed connect
        // failure (#5183); the agent's own text is kept.
        assert_eq!(
            envelope["message"],
            "Spawn failed: Serial port “/dev/ttyUSB0” is busy"
        );
    }
}

/// An agent-hosted credential rejection (#3089): the exact error line a 0.19.0
/// agent writes when its session's SSH server rejected the credentials maps to
/// the typed [`TerminalError::AuthFailed`] — not a flattened remote error — so
/// the tab folds the terminal `authFailed` state and the frontend offers
/// credential re-entry, exactly as for a direct connection.
#[test]
fn agent_hosted_auth_rejection_is_the_typed_auth_failure() {
    use crate::utils::errors::IpcErrorCode;
    let line = json!({
        "jsonrpc": "2.0",
        "id": 9,
        "error": {
            "code": termihub_core::protocol::errors::SESSION_CREATION_FAILED,
            "message": "Authentication failed",
            "data": { "connect_failure": "auth_failed" },
        },
    })
    .to_string();
    let crate::terminal::jsonrpc::JsonRpcMessage::Error {
        code: rpc_code,
        message,
        data,
        ..
    } = crate::terminal::jsonrpc::parse_message(&line).unwrap()
    else {
        panic!("expected an error response");
    };
    let err = AgentRpcFailure::from_error_response(rpc_code, message, data.as_ref())
        .into_terminal_error();
    assert!(matches!(err, TerminalError::AuthFailed(_)), "{err:?}");
    assert_eq!(err.code(), IpcErrorCode::AuthFailed);
    let envelope = serde_json::to_value(&err).unwrap();
    assert_eq!(envelope["code"], "auth_failed");
    assert_eq!(envelope["message"], "Authentication failed");
}

/// Old-agent fallback (#3089): a pre-0.19.0 agent sends the same rejection
/// without `data`. Its message still says "Authentication failed", but the
/// desktop never classifies by message text — it stays a generic
/// remote error rather than a (possibly wrong) credential rejection.
#[test]
fn old_agent_auth_rejection_without_data_stays_remote_error() {
    use crate::utils::errors::IpcErrorCode;
    let err = AgentRpcFailure::from_error_response(
        Some(termihub_core::protocol::errors::SESSION_CREATION_FAILED),
        "Backend failed: Connection failed: Authentication failed".into(),
        None,
    )
    .into_terminal_error();
    assert!(matches!(err, TerminalError::RemoteError(_)), "{err:?}");
    assert_eq!(err.code(), IpcErrorCode::RemoteError);
}

/// A failed `tool.run` of a 0.50.0+ agent names its category in
/// `data.tool_failure` (#6846): it reaches the envelope `code`. An older agent
/// sends no data, and a non-network slug has no code: both stay remote errors.
#[test]
fn agent_tool_failure_slug_reaches_the_envelope_code() {
    use crate::utils::errors::IpcErrorCode;
    let internal = Some(termihub_core::protocol::errors::INTERNAL_ERROR);
    let typed = AgentRpcFailure::from_error_response(
        internal,
        "DNS resolution failed for “x”: no such host".into(),
        Some(&json!({ "tool_failure": "dns" })),
    )
    .into_terminal_error();
    assert_eq!(typed.code(), IpcErrorCode::Dns);
    for data in [None, Some(json!({ "tool_failure": "invalid_params" }))] {
        let err = AgentRpcFailure::from_error_response(internal, "boom".into(), data.as_ref())
            .into_terminal_error();
        assert_eq!(err.code(), IpcErrorCode::RemoteError);
    }
}

/// An older agent sends no `data` (and a newer one may send a kind this build
/// does not know): the failure keeps today's generic `remote_error`.
#[test]
fn agent_connect_failure_without_a_known_kind_stays_remote_error() {
    use crate::utils::errors::IpcErrorCode;
    let create_failed = Some(termihub_core::protocol::errors::SESSION_CREATION_FAILED);
    for data in [
        None,
        Some(json!({})),
        Some(json!({ "connect_failure": "from_the_future" })),
    ] {
        let err = AgentRpcFailure::from_error_response(
            create_failed,
            "Daemon exited before its endpoint was ready".into(),
            data.as_ref(),
        )
        .into_terminal_error();
        assert!(matches!(err, TerminalError::RemoteError(_)));
        assert_eq!(err.code(), IpcErrorCode::RemoteError);
        let envelope = serde_json::to_value(&err).unwrap();
        assert_eq!(
            envelope["message"],
            "Remote agent error: Daemon exited before its endpoint was ready"
        );
    }
}

/// Answers for a dropped agent's rounds are secrets for a round that no
/// longer exists: never replayed after a reconnect.
#[test]
fn reconnect_backlog_drops_prompt_answers() {
    let kept = filter_reconnect_backlog(vec![AgentIoCommand::KiRespond {
        request_id: "r".into(),
        responses: Some(vec![Zeroizing::new("123456".into())]),
    }]);
    assert!(kept.is_empty());
}

/// A request whose caller timed out during the outage was already reported
/// to the user as failed: it is not replayed after the reconnect (#7318).
/// A request whose caller still waits is kept, in order.
#[test]
fn reconnect_backlog_drops_requests_whose_caller_gave_up() {
    let request = |method: &str| {
        let (response_tx, response_rx) = oneshot::channel();
        let cmd = AgentIoCommand::Request {
            method: method.to_string(),
            params: json!({}),
            response_tx,
            sent_id: None,
        };
        (cmd, response_rx)
    };
    let (delete, delete_rx) = request("connection.files.delete");
    let (create, create_rx) = request("connection.create");
    let (list, _list_rx) = request("connection.files.list");
    let (rename, _rename_rx) = request("connection.files.rename");
    // The callers of the delete and the create timed out.
    drop(delete_rx);
    drop(create_rx);

    let kept = filter_reconnect_backlog(vec![
        delete,
        list,
        AgentIoCommand::UnregisterSession {
            session_id: "s1".to_string(),
        },
        create,
        rename,
    ]);

    let kept: Vec<String> = kept
        .iter()
        .map(|c| match c {
            AgentIoCommand::Request { method, .. } => method.clone(),
            AgentIoCommand::UnregisterSession { .. } => "unregister".to_string(),
            _ => "other".to_string(),
        })
        .collect();
    assert_eq!(
        kept,
        [
            "connection.files.list",
            "unregister",
            "connection.files.rename"
        ],
        "only requests still awaited survive, in order"
    );
}

// ── Reattach-config retention + scrub points (#3661) ─────────────────

/// Build a manager (on `MockRuntime`) with one placeholder **live** agent
/// connection registered under `agent_id`.
fn manager_with_live_agent(
    agent_id: &str,
) -> (
    tauri::App<tauri::test::MockRuntime>,
    AgentConnectionManager<tauri::test::MockRuntime>,
) {
    let app = tauri::test::mock_app();
    let manager = AgentConnectionManager::new(app.handle().clone());
    manager
        .agents
        .lock()
        .unwrap()
        .insert(agent_id.to_string(), make_agent_connection(true));
    (app, manager)
}

/// Simulate the in-task reconnect loop exhausting its budget and self-reaping
/// the entry (the real `reap_agent` path): the live connection — and the
/// reattach config it carried — is gone; only the retained store can
/// re-establish it.
fn simulate_reap<R: Runtime>(manager: &AgentConnectionManager<R>, agent_id: &str) {
    let own_alive = manager
        .agents
        .lock()
        .unwrap()
        .get(agent_id)
        .map(|conn| conn.alive.clone())
        .expect("the reaping task's own entry is present");
    reap_agent(
        &reaper_for(&manager.agents, &manager.io_budgets),
        agent_id,
        &own_alive,
    );
}

#[test]
fn retain_agent_config_promotes_the_live_config_and_survives_a_reap() {
    let (_app, manager) = manager_with_live_agent("agent-1");
    assert!(!manager.has_retained_agent_config("agent-1"));

    assert!(
        manager.retain_agent_config("agent-1"),
        "a live agent's config is promoted into the reattach store"
    );
    simulate_reap(&manager, "agent-1");
    assert!(!manager.is_connected("agent-1"));

    // The reap drops the live entry but the opted-in config survives it, so the
    // redrive takes the cold re-establish branch instead of `NoRetainedConfig`.
    match decide_reattach(&manager.agent_configs, false, "agent-1") {
        ReattachDecision::Reconnect(retained) => {
            assert_eq!(retained.config.host, "agent.example");
            assert_eq!(retained.config.password.as_deref(), Some("secret"));
        }
        _ => panic!("expected a cold re-establish from the retained config"),
    }
}

#[test]
fn retain_agent_config_is_a_noop_without_a_live_connection() {
    let app = tauri::test::mock_app();
    let manager = AgentConnectionManager::new(app.handle().clone());
    assert!(!manager.retain_agent_config("agent-unknown"));
    assert!(!manager.has_retained_agent_config("agent-unknown"));

    // A dead entry (alive == false) has nothing to promote either.
    manager
        .agents
        .lock()
        .unwrap()
        .insert("agent-dead".to_string(), make_agent_connection(false));
    assert!(!manager.retain_agent_config("agent-dead"));
    assert!(!manager.has_retained_agent_config("agent-dead"));
}

#[test]
fn user_disconnect_scrubs_the_retained_config_even_after_a_reap() {
    let (_app, manager) = manager_with_live_agent("agent-1");
    assert!(manager.retain_agent_config("agent-1"));
    simulate_reap(&manager, "agent-1");

    // Reaped → "not connected", but the disconnect is still a scrub point.
    let _ = manager.disconnect_agent("agent-1");
    assert!(!manager.has_retained_agent_config("agent-1"));
}

#[test]
fn shutdown_of_a_reaped_agent_scrubs_the_retained_config() {
    let (_app, manager) = manager_with_live_agent("agent-1");
    assert!(manager.retain_agent_config("agent-1"));
    simulate_reap(&manager, "agent-1");

    // The shutdown request fails (no live transport) yet must still scrub.
    assert!(manager.shutdown_agent("agent-1", None).is_err());
    assert!(!manager.has_retained_agent_config("agent-1"));
}

#[test]
fn prune_scrubs_the_retained_config_of_a_dead_agent() {
    let (_app, manager) = manager_with_live_agent("agent-1");
    assert!(manager.retain_agent_config("agent-1"));
    manager
        .agents
        .lock()
        .unwrap()
        .get("agent-1")
        .unwrap()
        .alive
        .stop();

    assert_eq!(manager.prune_dead_agents(), vec!["agent-1".to_string()]);
    assert!(!manager.has_retained_agent_config("agent-1"));
}

#[test]
fn clear_all_retained_agent_configs_scrubs_every_agent_on_app_quit() {
    let (_app, manager) = manager_with_live_agent("agent-1");
    manager
        .agents
        .lock()
        .unwrap()
        .insert("agent-2".to_string(), make_agent_connection(true));
    assert!(manager.retain_agent_config("agent-1"));
    assert!(manager.retain_agent_config("agent-2"));

    manager.clear_all_retained_agent_configs();
    assert!(!manager.has_retained_agent_config("agent-1"));
    assert!(!manager.has_retained_agent_config("agent-2"));
}

#[test]
fn reconnect_retained_agent_reports_no_config_once_scrubbed() {
    // After a scrub the redrive must fold a failure, never reconnect with a
    // secret the user already released.
    let (_app, manager) = manager_with_live_agent("agent-1");
    assert!(manager.retain_agent_config("agent-1"));
    simulate_reap(&manager, "agent-1");
    manager.clear_retained_agent_config("agent-1");
    assert!(manager.reconnect_retained_agent("agent-1").is_err());
}

// ── (#3226): agent JSON-RPC via the shared core DTOs ─────────────────

/// The hand-built `initialize` params, kept
/// verbatim so the DTO-built params can be proven wire-identical.
fn legacy_initialize_params(settings: &AgentSettings, external_files: &[&str]) -> Value {
    json!({
        // #3051: the requested version.
        "protocolVersion": "0.24.0",
        "client": "termihub-desktop",
        "clientVersion": env!("CARGO_PKG_VERSION"),
        "agentSettings": settings,
        "externalConnectionFiles": external_files,
        "clientCapabilities": ClientCapabilities {
            keyboard_interactive_prompts: true,
            fractional_latency: true,
        },
    })
}

#[test]
fn initialize_params_are_wire_identical_to_the_hand_built_json() {
    let custom = AgentSettings {
        enable_monitoring: false,
        enable_file_browser: true,
        enable_docker: false,
        default_shell: Some("/bin/zsh".to_string()),
        starting_directory: "/srv".to_string(),
        log_level: "trace".to_string(),
        verbose_tracing: true,
        persistent_scrollback_buffer_size_mb: 16,
    };
    for (settings, files) in [
        (AgentSettings::default(), vec![]),
        (custom, vec!["/home/pi/a.json", "/opt/b.json"]),
    ] {
        let built = build_initialize_params(&settings, &files);
        let legacy = legacy_initialize_params(&settings, &files);
        assert_eq!(built, legacy);
        // Byte-for-byte on the wire, including the JSON-RPC envelope.
        assert_eq!(
            serialize_request(1, "initialize", built).unwrap(),
            serialize_request(1, "initialize", legacy).unwrap()
        );
    }
}

#[test]
fn desktop_agent_settings_convert_to_the_identical_core_wire_object() {
    let settings = AgentSettings {
        default_shell: Some("/bin/fish".to_string()),
        ..AgentSettings::default()
    };
    let core: termihub_core::protocol::methods::AgentSettings = (&settings).into();
    assert_eq!(
        serde_json::to_value(&core).unwrap(),
        serde_json::to_value(&settings).unwrap()
    );
}

#[test]
fn empty_params_are_an_empty_object() {
    assert_eq!(empty_params(), json!({}));
}

#[test]
fn initialize_result_parses_into_the_shared_dto() {
    let r = parse_initialize_result(json!({
        "protocol_version": "0.13.0",
        "agent_version": "1.4.2",
        "client_id": "client-7",
        "update_auth_token_path": "/home/u/.config/termihub-agent/t",
        "capabilities": {
            "connectionTypes": [{ "typeId": "local", "displayName": "Local" }],
            "maxSessions": 20,
            "toolStreaming": true,
        },
    }))
    .unwrap();
    assert_eq!(r.protocol_version, "0.13.0");
    assert_eq!(r.agent_version, "1.4.2");
    assert_eq!(r.client_id, "client-7");
    assert_eq!(
        crate::terminal::agent_update_auth::token_path_from_initialize(&r).as_deref(),
        Some("/home/u/.config/termihub-agent/t")
    );
    // connectionTypes stay pass-through JSON for the frontend.
    assert_eq!(
        r.capabilities.connection_types[0],
        json!({ "typeId": "local", "displayName": "Local" })
    );
    assert_eq!(r.capabilities.max_sessions, 20);
    assert!(r.capabilities.tool_streaming);
}

/// #3051: a 0.24.0+ agent answers with the camelCase envelope.
#[test]
fn initialize_result_parses_the_camel_case_shape() {
    let r = parse_initialize_result(json!({
        "protocolVersion": "0.24.0",
        "agentVersion": "1.5.0",
        "clientId": "client-8",
        "updateAuthTokenPath": "/home/u/.config/termihub-agent/t",
        "capabilities": { "connectionTypes": [], "maxSessions": 20 },
    }))
    .unwrap();
    assert_eq!(r.protocol_version, "0.24.0");
    assert_eq!(r.agent_version, "1.5.0");
    assert_eq!(r.client_id, "client-8");
    assert_eq!(
        crate::terminal::agent_update_auth::token_path_from_initialize(&r).as_deref(),
        Some("/home/u/.config/termihub-agent/t")
    );
}

/// #3051: a pre-0.24.0 agent still answers in snake_case. The desktop must
/// read its real version — not "unknown" — so the outdated-agent / update
/// path can fire instead of a parse failure.
#[test]
fn initialize_result_from_a_pre_camel_case_agent_keeps_its_version() {
    let r = parse_initialize_result(json!({
        "protocol_version": "0.23.0",
        "agent_version": "0.9.0",
        "client_id": "client-9",
        "capabilities": { "connectionTypes": [], "maxSessions": 5 },
    }))
    .unwrap();
    assert_eq!(r.protocol_version, "0.23.0");
    assert_eq!(r.agent_version, "0.9.0");
    assert_eq!(r.client_id, "client-9");
    assert!(!r.capabilities.unattended_connect);
}

#[test]
fn initialize_result_from_an_older_agent_keeps_the_legacy_defaults() {
    let r = parse_initialize_result(json!({
        "capabilities": { "connectionTypes": [], "maxSessions": 5 },
    }))
    .unwrap();
    assert_eq!(r.agent_version, "unknown");
    assert_eq!(r.protocol_version, "unknown");
    assert_eq!(r.client_id, "");
    assert_eq!(
        crate::terminal::agent_update_auth::token_path_from_initialize(&r),
        None
    );
}

#[test]
fn initialize_result_without_capabilities_is_rejected() {
    let err = parse_initialize_result(json!({ "agent_version": "1.0.0" })).unwrap_err();
    assert!(err.contains("capabilities"), "got: {err}");
}

#[test]
fn update_available_event_keeps_the_legacy_frontend_shape() {
    let params = json!({
        "currentVersion": "1.0.0",
        "availableVersion": "1.1.0",
        "downloadUrl": "https://example.invalid/agent",
        "staged": true,
    });
    let event = agent_update_available_event("agent-1", &params).expect("parses");
    let legacy = json!({
        "agent_id": "agent-1",
        "currentVersion": "1.0.0",
        "availableVersion": "1.1.0",
        "staged": true,
    });
    assert_eq!(event, legacy);
    assert_eq!(event.to_string(), legacy.to_string());
    // A payload that is not the shared DTO is dropped.
    assert!(agent_update_available_event("agent-1", &json!({ "staged": true })).is_none());
}

#[test]
fn update_pending_event_keeps_the_legacy_frontend_shape() {
    let params = json!({ "requestedByVersion": "2.0.0", "estimatedRestartSecs": 12 });
    let event = remote_agent_update_pending_event("agent-1", &params).expect("parses");
    let legacy = json!({
        "agent_id": "agent-1",
        "requestedByVersion": "2.0.0",
        "estimatedRestartSecs": 12,
    });
    assert_eq!(event, legacy);
    assert_eq!(event.to_string(), legacy.to_string());
    assert!(remote_agent_update_pending_event("agent-1", &json!({})).is_none());
}

#[test]
fn evicted_session_ids_parse_the_shared_dto() {
    let notifications = vec![
        (
            termihub_core::protocol::methods::CONNECTION_EVICTED.to_string(),
            json!({ "session_id": "s-1", "reason": "takeover" }),
        ),
        (
            termihub_core::protocol::methods::CONNECTION_EVICTED.to_string(),
            json!({ "reason": "takeover" }),
        ),
        (
            "connection.output".to_string(),
            json!({ "session_id": "s-2", "data": "" }),
        ),
    ];
    let ids = evicted_session_ids(&notifications);
    assert_eq!(ids.len(), 1);
    assert!(ids.contains("s-1"));
}

#[test]
fn handle_notification_routes_connection_output_via_the_dto() {
    let b64 = base64::engine::general_purpose::STANDARD;
    let (tx, rx) = std::sync::mpsc::channel();
    let mut session_outputs: HashMap<String, OutputSender> = HashMap::new();
    session_outputs.insert("sess-1".to_string(), tx.into());
    let monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();

    handle_notification(
        termihub_core::protocol::methods::CONNECTION_OUTPUT,
        &json!({ "session_id": "sess-1", "data": b64.encode(b"hello") }),
        &session_outputs,
        &monitoring_outputs,
        &b64,
    );
    assert_eq!(rx.try_recv().expect("output routed"), b"hello".to_vec());

    // Malformed payloads (missing data, bad base64) are dropped.
    for params in [
        json!({ "session_id": "sess-1" }),
        json!({ "session_id": "sess-1", "data": "!!not-base64!!" }),
    ] {
        handle_notification(
            termihub_core::protocol::methods::CONNECTION_OUTPUT,
            &params,
            &session_outputs,
            &monitoring_outputs,
            &b64,
        );
    }
    assert!(rx.try_recv().is_err());
}

/// #3085: `connection.create` carries the desktop's correlation id
/// when given one, and keeps the pre-0.16.0 wire shape when not.
#[test]
fn session_create_params_carry_the_correlation_id_only_when_set() {
    let with =
        session_create_params("ssh", json!({}), None, None, Some("desk-sid"), false).unwrap();
    assert_eq!(with["correlation_id"], "desk-sid");

    let without = session_create_params(
        "local",
        json!({}),
        Some("Build"),
        Some("def-1"),
        None,
        false,
    )
    .unwrap();
    assert_eq!(
        without,
        json!({"type": "local", "config": {}, "title": "Build", "definition_id": "def-1"})
    );
}

/// #3877: `connection.create` carries `unattended: true` only for an
/// unattended connect; an attended one keeps the legacy wire shape.
#[test]
fn session_create_params_carry_the_unattended_flag_only_when_set() {
    let unattended = session_create_params("ssh", json!({}), None, None, None, true).unwrap();
    assert_eq!(unattended["unattended"], true);
    let attended = session_create_params("ssh", json!({}), None, None, None, false).unwrap();
    assert!(attended.get("unattended").is_none(), "{attended}");
}

/// #3877: an agent older than protocol 0.23.0 omits `unattendedConnect`, which
/// reads as "cannot connect unattended".
#[test]
fn capabilities_without_unattended_connect_default_to_false() {
    let old: AgentCapabilities =
        serde_json::from_value(json!({"connectionTypes": [], "maxSessions": 20})).unwrap();
    assert!(!old.unattended_connect);
    let new: AgentCapabilities = serde_json::from_value(
        json!({"connectionTypes": [], "maxSessions": 20, "unattendedConnect": true}),
    )
    .unwrap();
    assert!(new.unattended_connect);
}

/// (#3772) ordering pin: `connection.output` chunks routed
/// through [`dispatch_agent_notification`] — the entry point the live I/O loop
/// and the pre-init replay share — reach each session's output channel in
/// exactly the order the agent sent them, even when interleaved with another
/// session's output and with agent-level notices (`agent.update_available`,
/// `connection.monitoring.data`) that take a different dispatch branch.
#[test]
fn dispatch_agent_notification_preserves_connection_output_order() {
    use termihub_core::protocol::methods::{
        AGENT_UPDATE_AVAILABLE, CONNECTION_MONITORING_DATA, CONNECTION_OUTPUT,
    };
    let app = tauri::test::mock_app();
    let b64 = base64::engine::general_purpose::STANDARD;
    let (tx1, rx1) = std::sync::mpsc::channel::<Vec<u8>>();
    let (tx2, rx2) = std::sync::mpsc::channel::<Vec<u8>>();
    let mut session_outputs: HashMap<String, OutputSender> = HashMap::new();
    session_outputs.insert("sess-1".to_string(), tx1.into());
    session_outputs.insert("sess-2".to_string(), tx2.into());
    let monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();

    let output = |sid: &str, chunk: &str| {
        (
            CONNECTION_OUTPUT.to_string(),
            json!({ "session_id": sid, "data": b64.encode(chunk.as_bytes()) }),
        )
    };
    let stream = vec![
        output("sess-1", "a1"),
        output("sess-2", "b1"),
        (
            AGENT_UPDATE_AVAILABLE.to_string(),
            json!({ "currentVersion": "1.0.0", "availableVersion": "1.1.0", "staged": false }),
        ),
        output("sess-1", "a2"),
        (
            CONNECTION_MONITORING_DATA.to_string(),
            json!({ "host": "unregistered", "stats": {} }),
        ),
        output("sess-2", "b2"),
        output("sess-1", "a3"),
        output("sess-2", "b3"),
    ];
    for (method, params) in &stream {
        dispatch_agent_notification(
            app.handle(),
            "agent-1",
            method,
            params,
            &mut session_outputs,
            &monitoring_outputs,
            &mut files_only::FilesOnlyRoutes::default(),
            &mut session_exit::SessionExitRoutes::default(),
            &b64,
        );
    }

    let drain = |rx: &std::sync::mpsc::Receiver<Vec<u8>>| {
        std::iter::from_fn(|| rx.try_recv().ok())
            .map(|b| String::from_utf8(b).unwrap())
            .collect::<Vec<_>>()
    };
    assert_eq!(drain(&rx1), ["a1", "a2", "a3"]);
    assert_eq!(drain(&rx2), ["b1", "b2", "b3"]);
}

/// #8761: the live dispatch routes `connection.autoLoginFailure` to the
/// session's registered auto-login watch (and to no output channel), drops it
/// with the session, and ignores a notification it does not know — which is
/// what an older desktop does with this one.
#[test]
fn dispatch_routes_an_auto_login_report_and_ignores_unknown_notifications() {
    use termihub_core::protocol::methods::CONNECTION_AUTO_LOGIN_FAILURE;
    let app = tauri::test::mock_app();
    let b64 = base64::engine::general_purpose::STANDARD;
    let (out_tx, out_rx) = std::sync::mpsc::channel::<Vec<u8>>();
    let mut session_outputs: HashMap<String, OutputSender> = HashMap::new();
    session_outputs.insert("sess-1".to_string(), out_tx.into());
    let monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();
    let mut routes = files_only::FilesOnlyRoutes::default();
    let (report_tx, report_rx) = tokio::sync::watch::channel(None);
    routes.auto_login.register("sess-1".into(), report_tx);
    let (gone_tx, gone_rx) = tokio::sync::watch::channel(None);
    routes.auto_login.register("sess-gone".into(), gone_tx);
    routes.remove("sess-gone");

    let report = |sid: &str| {
        json!({
            "session_id": sid,
            "failure": { "reason": "noLoginPrompt", "timeoutSecs": 5, "lastOutput": "Hello" },
        })
    };
    let stream = vec![
        (
            "connection.someFutureNotice".to_string(),
            json!({ "session_id": "sess-1" }),
        ),
        (
            CONNECTION_AUTO_LOGIN_FAILURE.to_string(),
            report("sess-gone"),
        ),
        (CONNECTION_AUTO_LOGIN_FAILURE.to_string(), report("sess-1")),
    ];
    for (method, params) in &stream {
        dispatch_agent_notification(
            app.handle(),
            "agent-1",
            method,
            params,
            &mut session_outputs,
            &monitoring_outputs,
            &mut routes,
            &mut session_exit::SessionExitRoutes::default(),
            &b64,
        );
    }

    let failure = report_rx
        .borrow()
        .clone()
        .expect("the report reached the route");
    assert_eq!(failure.timeout_secs, 5);
    assert_eq!(failure.last_output.as_deref(), Some("Hello"));
    assert!(
        gone_rx.borrow().is_none(),
        "a removed session's route is gone"
    );
    assert!(out_rx.try_recv().is_err(), "no notice reaches the terminal");
    assert!(
        session_outputs.contains_key("sess-1"),
        "the session stays open"
    );
}

// ── Reconnect state-emit ordering pin (#3794) ──

/// Records every `agents` region diff into a shared, ordered event log.
struct AgentsRegionLog(Arc<Mutex<Vec<String>>>);

impl crate::projection::ProjectionSink for AgentsRegionLog {
    fn deliver(
        &self,
        frame: &crate::projection::ProjectionFrame,
    ) -> Result<(), crate::projection::ProjectionError> {
        if let crate::projection::ProjectionFrame::Diff(_) = frame {
            self.0.lock().unwrap().push("region-diff".to_string());
        }
        Ok(())
    }
}

/// #3794 pin: the `agent-state-change` emit path the I/O task's reconnect cycle
/// runs through. For every transition the server-side `AgentsStore` fold (and
/// its `agents` region diff) lands **before** the Tauri event fires, so a
/// listener reacting to the event always reads the already-folded store; the
/// event carries the state and the optional error verbatim; `lastError` follows
/// the store's record-on-disconnected / clear-on-connecting|connected rules; and
/// an unrecognised state string still emits the event but never folds. Walks the
/// exact emission sequence of `agent_io_task` (connecting → connected →
/// reconnecting(err) → connected, then reconnecting(err) → disconnected(err)).
#[test]
fn agent_state_emits_fold_the_store_before_the_event_in_reconnect_order() {
    use crate::agents_projection::projection::AGENTS_REGION;
    use crate::agents_projection::store::{AgentConnectionState, AgentsStore};
    use crate::commands::projection::ProjectionState;
    use tauri::Listener;

    let app = tauri::test::mock_app();
    let handle = app.handle().clone();
    let store = Arc::new(AgentsStore::new());
    store.add("agent-1", "Agent", json!({}), json!({}));
    handle.manage(store.clone());
    let log: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let projection = ProjectionState::new();
    projection
        .projector
        .register_region(AGENTS_REGION, store.snapshot());
    projection.projector.subscribe(
        AGENTS_REGION,
        "sub",
        "C",
        Arc::new(AgentsRegionLog(log.clone())),
    );
    handle.manage(projection);

    let (log_l, store_l) = (log.clone(), store.clone());
    handle.listen_any("agent-state-change", move |event| {
        let payload: Value = serde_json::from_str(event.payload()).unwrap();
        let entry = store_l.get("agent-1").unwrap();
        log_l.lock().unwrap().push(format!(
            "event:{}:{}:{} store={:?}/{:?}",
            payload["session_id"].as_str().unwrap(),
            payload["state"].as_str().unwrap(),
            payload.get("error").and_then(Value::as_str).unwrap_or("-"),
            entry.connection_state,
            entry.last_error,
        ));
    });

    emit_agent_state(&handle, "agent-1", "connecting");
    emit_agent_state(&handle, "agent-1", "connected");
    emit_agent_state_with_error(&handle, "agent-1", "reconnecting", Some("reset"));
    emit_agent_state(&handle, "agent-1", "connected");
    emit_agent_state_with_error(&handle, "agent-1", "reconnecting", Some("reset"));
    emit_agent_state_with_error(&handle, "agent-1", "disconnected", Some("gave up"));
    emit_agent_state(&handle, "agent-1", "bogus");

    assert_eq!(
        *log.lock().unwrap(),
        vec![
            "region-diff",
            "event:agent-1:connecting:- store=Connecting/None",
            "region-diff",
            "event:agent-1:connected:- store=Connected/None",
            "region-diff",
            "event:agent-1:reconnecting:reset store=Reconnecting/None",
            "region-diff",
            "event:agent-1:connected:- store=Connected/None",
            "region-diff",
            "event:agent-1:reconnecting:reset store=Reconnecting/None",
            "region-diff",
            "event:agent-1:disconnected:gave up store=Disconnected/Some(\"gave up\")",
            "event:agent-1:bogus:- store=Disconnected/Some(\"gave up\")",
        ]
    );
    assert_eq!(
        parse_agent_connection_state("reconnecting"),
        Some(AgentConnectionState::Reconnecting)
    );
    assert_eq!(parse_agent_connection_state("bogus"), None);
}

// ── File requests keep "not found" typed (#4299) ────────────────────

/// Only the agent's own `FILE_NOT_FOUND` answer is a missing file; a
/// permission error, any other agent error, a timeout or a dropped transport
/// stays an operation failure, so a caller picking a free name never takes an
/// existing file for a free one.
#[test]
fn only_an_agent_file_not_found_maps_to_a_missing_file() {
    use termihub_core::errors::FileError;
    use termihub_core::protocol::errors;
    let agent = |code: i64| {
        AgentRequestFailure::Agent(AgentRpcFailure::from_error_response(
            Some(code),
            "/d/a.txt".to_string(),
            None,
        ))
    };

    assert!(matches!(
        agent(errors::FILE_NOT_FOUND).into_file_error(),
        FileError::NotFound(p) if p == "/d/a.txt"
    ));
    // #4433: the typed answer to a refused exclusive create.
    assert!(matches!(
        agent(errors::FILE_ALREADY_EXISTS).into_file_error(),
        FileError::AlreadyExists(p) if p == "/d/a.txt"
    ));
    // An agent that does not know or cannot serve the request (#4433).
    for code in [
        errors::METHOD_NOT_FOUND,
        errors::FILE_BROWSING_NOT_SUPPORTED,
    ] {
        assert!(matches!(
            agent(code).into_file_error(),
            FileError::NotSupported
        ));
    }
    // Every other failure is typed by its cause (#6592) and never reads as
    // not found.
    use termihub_core::errors::FileErrorKind as K;
    for (failure, kind) in [
        (agent(errors::PERMISSION_DENIED), K::PermissionDenied),
        (agent(errors::FILE_OPERATION_FAILED), K::Failed),
        (
            AgentRequestFailure::Agent(AgentRpcFailure::transport_closed("link down")),
            K::ConnectionLost,
        ),
        (
            AgentRequestFailure::Local(TerminalError::agent_transport_closed("gone")),
            K::ConnectionLost,
        ),
        (
            AgentRequestFailure::Local(TerminalError::agent_timeout(
                std::time::Duration::from_secs(60),
            )),
            K::Timeout,
        ),
    ] {
        let mapped = failure.into_file_error();
        assert_eq!(mapped.kind(), kind, "{mapped:?}");
    }
}

/// An agent from protocol 0.47.0 names a file failure's cause in
/// `data.file_failure` (#6611): a full disk, a folder where a file was
/// expected, a too-large read and a timeout on the agent host keep their
/// kind although the code is the generic `FILE_OPERATION_FAILED`. Without
/// the data (an older agent) or with a slug this build does not know (a
/// newer agent) the code decides, as before.
#[test]
fn an_agent_file_failure_is_typed_by_its_data() {
    use termihub_core::errors::FileErrorKind as K;
    use termihub_core::protocol::errors::{self, FileErrorData};
    let agent = |code: i64, data: Option<serde_json::Value>| {
        AgentRequestFailure::Agent(AgentRpcFailure::from_error_response(
            Some(code),
            "/srv/out.log: No space left on device".to_string(),
            data.as_ref(),
        ))
    };
    for kind in K::ALL {
        let mapped = agent(
            errors::FILE_OPERATION_FAILED,
            Some(FileErrorData::for_kind(kind)),
        )
        .into_file_error();
        assert_eq!(mapped.kind(), kind, "{mapped:?}");
    }
    let disk_full = agent(
        errors::FILE_OPERATION_FAILED,
        Some(FileErrorData::for_kind(K::DiskFull)),
    )
    .into_file_error();
    assert_eq!(disk_full.detail(), "/srv/out.log: No space left on device");
    assert_eq!(
        crate::utils::errors::IpcErrorCode::from_file_error_kind(disk_full.kind()),
        crate::utils::errors::IpcErrorCode::DiskFull
    );

    // An older agent: no data, so the code decides.
    assert_eq!(
        agent(errors::FILE_OPERATION_FAILED, None)
            .into_file_error()
            .kind(),
        K::Failed
    );
    assert_eq!(
        agent(errors::FILE_NOT_FOUND, None).into_file_error().kind(),
        K::NotFound
    );
    // A newer agent's unknown slug falls back to the code too.
    let future = serde_json::json!({ "file_failure": "from_the_future" });
    assert_eq!(
        agent(errors::FILE_OPERATION_FAILED, Some(future.clone()))
            .into_file_error()
            .kind(),
        K::Failed
    );
    assert_eq!(
        agent(errors::PERMISSION_DENIED, Some(future))
            .into_file_error()
            .kind(),
        K::PermissionDenied
    );
}

// ── agent-state-change carries why the agent ended (#4447) ───────────

/// Every `reason` the `agent-state-change` events emitted while `act` runs
/// carried, in order (`None` when the field is absent).
fn emitted_reasons(
    app: &tauri::App<tauri::test::MockRuntime>,
    act: impl FnOnce(),
) -> Vec<(String, Option<String>)> {
    use tauri::Listener;
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let id = app.handle().listen_any("agent-state-change", move |event| {
        let payload: Value = serde_json::from_str(event.payload()).unwrap();
        sink.lock().unwrap().push((
            payload["state"].as_str().unwrap().to_string(),
            payload
                .get("reason")
                .and_then(Value::as_str)
                .map(str::to_string),
        ));
    });
    act();
    app.handle().unlisten(id);
    let out = seen.lock().unwrap().clone();
    out
}

/// A user Disconnect, a user Shutdown and a suspend-style disconnect (agent
/// update, Force reconnect) each tell every window why the agent ended, so a
/// window that did not click anything still knows whether to end its hosted
/// tabs or keep them resumable.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disconnect_event_carries_the_end_reason() {
    use crate::terminal::backend::AgentEndReason;
    for (reason, wire) in [
        (AgentEndReason::User, "user"),
        (AgentEndReason::Shutdown, "shutdown"),
        (AgentEndReason::Suspend, "suspend"),
    ] {
        let app = tauri::test::mock_app();
        let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));
        let (conn, _join) = make_wedged_agent_connection();
        manager
            .agents
            .lock()
            .unwrap()
            .insert("agent-1".to_string(), conn);

        let events = emitted_reasons(&app, || {
            manager
                .disconnect_agent_with_reason("agent-1", reason)
                .expect("connected agent disconnects");
        });
        assert_eq!(
            events,
            vec![("disconnected".to_string(), Some(wire.to_string()))]
        );
    }
}

/// The plain `disconnect_agent` entry point is a user Disconnect.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn plain_disconnect_is_a_user_end() {
    let app = tauri::test::mock_app();
    let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));
    let (conn, _join) = make_wedged_agent_connection();
    manager
        .agents
        .lock()
        .unwrap()
        .insert("agent-1".to_string(), conn);

    let events = emitted_reasons(&app, || {
        manager.disconnect_agent("agent-1").unwrap();
    });
    assert_eq!(
        events,
        vec![("disconnected".to_string(), Some("user".to_string()))]
    );
}

/// `shutdown_agent` asks the agent to stop, then disconnects with the
/// `shutdown` reason.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_event_carries_the_shutdown_reason() {
    let app = tauri::test::mock_app();
    let manager = Arc::new(AgentConnectionManager::new(app.handle().clone()));
    let (mut conn, _wedged) = make_wedged_agent_connection();
    // Replace the wedged task with one that answers `agent.shutdown`.
    let (command_tx, mut command_rx) = mpsc::unbounded_channel::<AgentIoCommand>();
    let responder = tokio::spawn(async move {
        while let Some(cmd) = command_rx.recv().await {
            match cmd {
                AgentIoCommand::Request { response_tx, .. } => {
                    let _ = response_tx.send(Ok(json!({ "detached_sessions": 2 })));
                }
                AgentIoCommand::Disconnect => break,
                _ => {}
            }
        }
    });
    conn.command_tx = command_tx;
    conn.io_task = responder.abort_handle();
    manager
        .agents
        .lock()
        .unwrap()
        .insert("agent-1".to_string(), conn);

    let m = manager.clone();
    let events = emitted_reasons(&app, move || {
        let detached = std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            let _guard = rt.enter();
            m.shutdown_agent("agent-1", None)
        })
        .join()
        .unwrap()
        .expect("shutdown succeeds");
        assert_eq!(detached, 2);
    });
    assert_eq!(
        events,
        vec![("disconnected".to_string(), Some("shutdown".to_string()))]
    );
}

/// Every other `disconnected` emission (the I/O task giving up, a connect
/// failure, a reaped transport) is an unexpected loss; non-terminal states
/// carry no reason.
#[test]
fn other_disconnects_are_an_unexpected_loss() {
    let app = tauri::test::mock_app();
    let handle = app.handle().clone();
    let events = emitted_reasons(&app, || {
        emit_agent_state(&handle, "agent-1", "connected");
        emit_agent_state(&handle, "agent-1", "disconnected");
        emit_agent_state_with_error(&handle, "agent-1", "disconnected", Some("gave up"));
    });
    assert_eq!(
        events,
        vec![
            ("connected".to_string(), None),
            ("disconnected".to_string(), Some("lost".to_string())),
            ("disconnected".to_string(), Some("lost".to_string())),
        ]
    );
}

/// #5990: the first chunk of a buffer the agent sends again on an attach marks
/// where the session's history starts over. Every path that dispatches
/// notifications ends in this handler; the paths themselves are not run here.
#[test]
fn a_replay_start_is_recorded_where_it_lands_in_the_stream() {
    use crate::terminal::backend::OutputPosition;
    use termihub_core::connection::OutputReplay;
    let b64 = base64::engine::general_purpose::STANDARD;
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    let position = OutputPosition::default();
    let mut session_outputs: HashMap<String, OutputSender> = HashMap::new();
    session_outputs.insert("s".to_string(), OutputSender::new(tx, position.clone()));
    let monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();
    let deliver = |data: &[u8], replay_id: Option<u64>| {
        let mut params = json!({ "session_id": "s", "data": b64.encode(data) });
        if let Some(id) = replay_id {
            params["replay_id"] = json!(id);
        }
        handle_notification(
            "connection.output",
            &params,
            &session_outputs,
            &monitoring_outputs,
            &b64,
        );
    };
    // As an older agent sends it: no replay is known.
    deliver(b"live", None);
    assert_eq!(position.replay(), None);
    deliver(b"live+", Some(1));
    deliver(b"more", None);
    assert_eq!(position.replay(), Some(OutputReplay { id: 1, start: 4 }));
    deliver(b"live+more", Some(2));
    assert_eq!(position.replay(), Some(OutputReplay { id: 2, start: 13 }));
    drop(session_outputs);
    assert_eq!(
        rx.iter().collect::<Vec<_>>().concat(),
        b"livelive+morelive+more"
    );
}

/// A `connection.close` for a session the agent no longer has is the session
/// already ended (#7410); any other failure is reported.
#[test]
fn close_reply_treats_only_session_not_found_as_closed() {
    use termihub_core::protocol::errors;

    let answered = |code: i64| {
        Err(AgentRequestFailure::Agent(AgentRpcFailure {
            code: Some(code),
            message: "Session not found".to_string(),
            connect_failure: None,
            file_failure: None,
            free_port: None,
            bind_cause: None,
            transport_closed: false,
        }))
    };
    assert!(close_reply(Ok(Value::Null)).is_ok());
    assert!(close_reply(answered(errors::SESSION_NOT_FOUND)).is_ok());
    assert!(close_reply(answered(errors::INTERNAL_ERROR)).is_err());
    assert!(
        close_reply(Err(AgentRequestFailure::Local(TerminalError::Timeout(
            "no reply".to_string()
        ))))
        .is_err()
    );
}

/// Env var that turns [`trace_routing_child`] from a no-op into the child half
/// of [`handle_notification_traces_serial_first_bytes_routed_or_not`].
const TRACE_ROUTING_CHILD_ENV: &str = "TERMIHUB_TEST_7459_TRACE_ROUTING";

/// A serial session's agent output is traced on arrival, routed or not, and
/// other sessions are not traced at all (#7440).
///
/// Runs in a child process, this test binary re-run for
/// [`trace_routing_child`] alone (#7459). Whether the trace is on is decided
/// through tracing's callsite interest and max-level caches, which every
/// subscriber in the process shares: in-process, another test's subscriber
/// alive at the same time (one at a blanket `debug`, say) could answer for
/// this one, and the trace read as off about one run in ten.
#[test]
fn handle_notification_traces_serial_first_bytes_routed_or_not() {
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--ignored",
            "--exact",
            "terminal::agent_manager::tests::trace_routing_child",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(TRACE_ROUTING_CHILD_ENV, "1")
        .env_remove("RUST_LOG")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success() && stdout.contains("1 passed"),
        "child failed: {}\n{stdout}\n{}",
        output.status,
        String::from_utf8_lossy(&output.stderr)
    );
}

/// Child half of [`handle_notification_traces_serial_first_bytes_routed_or_not`]:
/// the only test in its process, so its subscriber alone decides.
#[test]
#[ignore = "helper: handle_notification_traces_serial_first_bytes_routed_or_not"]
fn trace_routing_child() {
    use termihub_core::session::serial_trace;
    if std::env::var_os(TRACE_ROUTING_CHILD_ENV).is_none() {
        return;
    }
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::Layer as _;

    let capture = super::tracing_capture::CaptureLayer::default();
    let subscriber = tracing_subscriber::registry().with(capture.clone().with_filter(
        tracing_subscriber::EnvFilter::new("info,serial_trace=debug"),
    ));
    let _guard = crate::utils::log_capture::test_support::set_scoped_subscriber(subscriber);

    let serial = "trace-7440-serial";
    let unrouted = "trace-7440-unrouted";
    serial_trace::sessions().begin(serial).expect("trace on");
    serial_trace::sessions().begin(unrouted).expect("trace on");

    let b64 = base64::engine::general_purpose::STANDARD;
    let mut session_outputs: HashMap<String, OutputSender> = HashMap::new();
    let monitoring_outputs: HashMap<String, MonitoringRoute> = HashMap::new();
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    session_outputs.insert(serial.to_string(), tx.into());
    session_outputs.insert(
        "trace-7440-shell".to_string(),
        std::sync::mpsc::channel().0.into(),
    );

    for sid in [serial, unrouted, "trace-7440-shell"] {
        let params = json!({ "session_id": sid, "data": b64.encode(b"hello1\r") });
        handle_notification(
            "connection.output",
            &params,
            &session_outputs,
            &monitoring_outputs,
            &b64,
        );
    }
    assert_eq!(rx.try_recv().expect("delivered"), b"hello1\r".to_vec());

    let traced: Vec<(String, String, String)> = capture
        .events()
        .iter()
        .filter(|e| e.field("point").is_some())
        .map(|e| {
            (
                e.field("session").unwrap_or("").to_string(),
                e.field("point").unwrap_or("").to_string(),
                e.field("bytes").unwrap_or("").to_string(),
            )
        })
        .collect();
    assert_eq!(
        traced,
        vec![
            (serial.into(), "desktop.output".into(), "hello1\\r".into()),
            (
                unrouted.into(),
                "desktop.output_unrouted".into(),
                "hello1\\r".into()
            ),
        ]
    );
}

/// A start refused for a port taken on the agent's machine keeps the port the
/// agent found free there (#9051); its text is the agent's, unchanged. An
/// older agent sends none, and any other error ignores it.
#[test]
fn a_taken_port_keeps_the_free_port_the_agent_found() {
    use termihub_core::protocol::errors::{self, PortInUseErrorData};
    let message = "Port 2121 is already in use. Choose another one, or stop what uses it.";
    let failure = |code: i64, data: Option<serde_json::Value>| {
        AgentRpcFailure::from_error_response(Some(code), message.to_string(), data.as_ref())
            .into_terminal_error()
    };
    for code in [errors::SERVICE_START_FAILED, errors::TUNNEL_START_FAILED] {
        let error = failure(code, Some(PortInUseErrorData::for_free_port(2122)));
        assert!(
            matches!(
                &error,
                TerminalError::AgentBindFailed {
                    message: said,
                    cause: termihub_core::util::service_cause::ServiceCause::PortInUse,
                    free_port: Some(2122),
                } if said == message
            ),
            "{error:?}"
        );
        assert_eq!(
            error.display_message(),
            format!("Remote agent error: {message}")
        );
        assert_eq!(
            error.code(),
            crate::utils::errors::IpcErrorCode::RemoteError
        );
        assert!(
            matches!(failure(code, None), TerminalError::RemoteError(_)),
            "an older agent"
        );
    }
    assert!(matches!(
        failure(
            errors::FILE_OPERATION_FAILED,
            Some(PortInUseErrorData::for_free_port(2122))
        ),
        TerminalError::RemoteError(_)
    ));
}

/// A newer agent (0.69.0+) says why a listener could not open there: a
/// privileged port with an unprivileged one free, or an address gone, with
/// no port (#10161). A cause that is not about a listener is ignored.
#[test]
fn a_start_carries_why_its_listener_could_not_open_on_the_agent() {
    use termihub_core::protocol::errors::{self, PortInUseErrorData};
    use termihub_core::util::service_cause::ServiceCause;
    let failure = |message: &str, data: serde_json::Value| {
        AgentRpcFailure::from_error_response(
            Some(errors::TUNNEL_START_FAILED),
            message.to_string(),
            Some(&data),
        )
        .into_terminal_error()
    };
    let privileged = failure(
        "Port 80 needs administrator rights on this computer.",
        PortInUseErrorData::for_cause(ServiceCause::PortPrivileged, Some(8080)),
    );
    assert!(
        matches!(
            privileged,
            TerminalError::AgentBindFailed {
                cause: ServiceCause::PortPrivileged,
                free_port: Some(8080),
                ..
            }
        ),
        "{privileged:?}"
    );
    let gone = failure(
        "This computer no longer has the address 10.0.0.7.",
        PortInUseErrorData::for_cause(ServiceCause::AddressGone, None),
    );
    assert!(
        matches!(
            gone,
            TerminalError::AgentBindFailed {
                cause: ServiceCause::AddressGone,
                free_port: None,
                ..
            }
        ),
        "{gone:?}"
    );
    assert!(matches!(
        failure(
            "disk full",
            PortInUseErrorData::for_cause(ServiceCause::FolderMissing, None)
        ),
        TerminalError::RemoteError(_)
    ));
}
