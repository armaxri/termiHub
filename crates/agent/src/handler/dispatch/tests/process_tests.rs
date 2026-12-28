//! `connection.processes.list` / `.kill` for agent-hosted sessions (#3210):
//! SSH, Docker and WSL sessions reach their own backend's process manager,
//! a session this client does not hold is refused, and every failure keeps
//! its JSON-RPC code.

use super::*;
use std::collections::HashMap;
use std::sync::Mutex as StdMutex;

use termihub_core::monitoring::{
    KillSignal, ProcessError, ProcessInfo, ProcessListQuery, ProcessListing, ProcessManager,
    ProcessSortKey,
};

use crate::session::manager::SessionProcessError;
use termihub_core::connection::{
    SerialLine, SerialLineControl, SerialLinePort, SshNegotiatedAlgorithms, TelnetCommand,
};

/// A per-session process manager standing in for a session backend's own
/// (an SSH exec, a `docker exec`, a `wsl.exe -d`).
struct FakeProcesses {
    host: String,
    kill_result: Result<(), ProcessError>,
    kills: StdMutex<Vec<(u32, KillSignal)>>,
}

impl FakeProcesses {
    fn new(host: &str) -> Arc<Self> {
        Arc::new(Self {
            host: host.to_string(),
            kill_result: Ok(()),
            kills: StdMutex::new(Vec::new()),
        })
    }
}

#[async_trait::async_trait]
impl ProcessManager for FakeProcesses {
    async fn list_processes(
        &self,
        query: &ProcessListQuery,
    ) -> Result<ProcessListing, ProcessError> {
        let all = vec![
            ProcessInfo {
                pid: 100,
                name: format!("{}-init", self.host),
                user: "root".into(),
                cpu_percent: 0.5,
                memory_percent: 0.1,
                memory_kb: None,
            },
            ProcessInfo {
                pid: 200,
                name: format!("{}-hog", self.host),
                user: "svc".into(),
                cpu_percent: 0.0,
                memory_percent: 40.0,
                memory_kb: None,
            },
        ];
        Ok(ProcessListing::new(
            termihub_core::monitoring::apply_query(all, query),
            query.sort_by,
        ))
    }

    async fn kill_process(&self, pid: u32, signal: KillSignal) -> Result<(), ProcessError> {
        self.kills.lock().unwrap().push((pid, signal));
        self.kill_result.clone()
    }
}

type Resolution = Result<Arc<dyn ProcessManager + Send + Sync>, SessionProcessError>;

/// Session manager double whose process resolution is scripted per session.
struct ProcessSessionManager {
    registry: termihub_core::connection::ConnectionTypeRegistry,
    resolutions: StdMutex<HashMap<String, Resolution>>,
    /// Scripted `session_ssh_algorithms` answers (#5896).
    algorithms: StdMutex<HashMap<String, AlgorithmsResolution>>,
    /// Scripted `session_serial_line` answers (#6761).
    serial_lines: StdMutex<HashMap<String, SerialLineResolution>>,
    /// Scripted `session_telnet_command` answers (#9568).
    telnet_commands: StdMutex<HashMap<String, TelnetCommandResolution>>,
    /// The telnet commands asked for, in order (#9570).
    telnet_commands_asked: StdMutex<Vec<(String, TelnetCommand)>>,
}

type TelnetCommandResolution =
    Result<Result<(), termihub_core::errors::SessionError>, SessionProcessError>;

type SerialLineResolution = Result<Arc<dyn SerialLine>, SessionProcessError>;

type AlgorithmsResolution = Result<Option<SshNegotiatedAlgorithms>, SessionProcessError>;

impl ProcessSessionManager {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            registry: crate::registry::build_registry(),
            resolutions: StdMutex::new(HashMap::new()),
            algorithms: StdMutex::new(HashMap::new()),
            serial_lines: StdMutex::new(HashMap::new()),
            telnet_commands: StdMutex::new(HashMap::new()),
            telnet_commands_asked: StdMutex::new(Vec::new()),
        })
    }

    fn script(&self, session_id: &str, resolution: Resolution) {
        self.resolutions
            .lock()
            .unwrap()
            .insert(session_id.to_string(), resolution);
    }
}

#[async_trait::async_trait]
impl SessionManagerApi for ProcessSessionManager {
    fn registry(&self) -> &termihub_core::connection::ConnectionTypeRegistry {
        &self.registry
    }
    async fn create(
        &self,
        _type_id: &str,
        _title: String,
        _settings: Value,
        _definition_id: Option<String>,
    ) -> Result<crate::session::types::SessionSnapshot, SessionCreateError> {
        Err(SessionCreateError::InvalidConfig("unused".into()))
    }
    async fn list(&self) -> Vec<crate::session::types::SessionSnapshot> {
        Vec::new()
    }
    async fn get_session_type_id(&self, _session_id: &str) -> Option<String> {
        None
    }
    async fn session_process_manager(&self, session_id: &str) -> Resolution {
        self.resolutions
            .lock()
            .unwrap()
            .get(session_id)
            .cloned()
            .unwrap_or(Err(SessionProcessError::Unknown))
    }
    async fn session_serial_line(&self, session_id: &str) -> SerialLineResolution {
        self.serial_lines
            .lock()
            .unwrap()
            .get(session_id)
            .cloned()
            .unwrap_or(Err(SessionProcessError::Unknown))
    }
    async fn session_telnet_command(
        &self,
        session_id: &str,
        command: TelnetCommand,
    ) -> TelnetCommandResolution {
        self.telnet_commands_asked
            .lock()
            .unwrap()
            .push((session_id.to_string(), command));
        self.telnet_commands
            .lock()
            .unwrap()
            .remove(session_id)
            .unwrap_or(Err(SessionProcessError::Unknown))
    }
    async fn session_ssh_algorithms(&self, session_id: &str) -> AlgorithmsResolution {
        self.algorithms
            .lock()
            .unwrap()
            .get(session_id)
            .cloned()
            .unwrap_or(Err(SessionProcessError::Unknown))
    }
    async fn close(&self, _session_id: &str) -> bool {
        false
    }
    async fn active_count(&self) -> u32 {
        0
    }
    async fn request_deferred_update(
        &self,
        _binary_path: Option<String>,
        _version: Option<String>,
        _expected_sha256: Option<String>,
        _signature: Option<String>,
        _pinned_version: Option<String>,
    ) -> Result<DeferredUpdateOutcome, DeferredUpdateError> {
        Ok(DeferredUpdateOutcome::Applying)
    }
    async fn attach(&self, _session_id: &str) -> Result<(), String> {
        Ok(())
    }
    async fn detach(&self, _session_id: &str) -> Result<(), String> {
        Ok(())
    }
    async fn write_input(&self, _session_id: &str, _data: &[u8]) -> Result<(), String> {
        Ok(())
    }
    async fn resize(&self, _session_id: &str, _cols: u16, _rows: u16) -> Result<(), String> {
        Ok(())
    }
    async fn get_buffer(
        &self,
        _session_id: &str,
    ) -> Result<crate::daemon::client::SessionBuffer, String> {
        Ok(Default::default())
    }
    async fn set_persistent_buffer_size_bytes(&self, _bytes: usize) {}
    async fn agent_forward_write(&self, _stream_id: &str, _data: Vec<u8>) {}
    async fn agent_forward_close(&self, _stream_id: &str) {}
    async fn agent_forward_connect(
        &self,
        _stream_id: &str,
        _host: &str,
        _port: u16,
    ) -> Result<(), String> {
        Ok(())
    }
}

async fn handler_with(sessions: Arc<ProcessSessionManager>) -> AgentHandler {
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let tmp = std::env::temp_dir().join(format!("termihub-proc-{}.json", uuid::Uuid::new_v4()));
    let conn_store = Arc::new(ConnectionStore::new_temp(tmp));
    let monitoring = Arc::new(crate::monitoring::MonitoringManager::new(
        tx,
        conn_store.clone(),
    ));
    let handler = AgentHandler::new(
        sessions as Arc<dyn SessionManagerApi>,
        conn_store as Arc<dyn ConnectionStoreApi>,
        monitoring as Arc<dyn MonitoringManagerApi>,
    )
    .unwrap();
    init_handler(&handler).await;
    handler
}

fn list_params(session_id: &str) -> Value {
    json!({ "connection_id": session_id })
}

fn kill_params(session_id: &str, pid: u32, signal: &str) -> Value {
    json!({ "connection_id": session_id, "pid": pid, "signal": signal })
}

#[tokio::test]
async fn initialize_advertises_session_processes() {
    let handler = make_handler();
    let r = dispatch(&handler, "initialize", init_params(), 1).await;
    assert_eq!(r["result"]["capabilities"]["sessionProcesses"], true, "{r}");
}

/// Each agent-hosted session type lists through its own backend — the table
/// shows that session's host, never the agent host's.
#[tokio::test]
async fn ssh_docker_and_wsl_sessions_list_their_own_processes() {
    let sessions = ProcessSessionManager::new();
    for host in ["ssh", "docker", "wsl"] {
        sessions.script(&format!("{host}-session"), Ok(FakeProcesses::new(host)));
    }
    let handler = handler_with(sessions).await;

    for host in ["ssh", "docker", "wsl"] {
        let r = dispatch(
            &handler,
            pm::CONNECTION_PROCESSES_LIST,
            list_params(&format!("{host}-session")),
            2,
        )
        .await;
        let listed: ProcessesListResult =
            serde_json::from_value(r["result"].clone()).unwrap_or_else(|e| panic!("{e}: {r}"));
        assert_eq!(listed.processes[0].name, format!("{host}-init"));
    }
}

/// The sort key and filter reach the session's manager, and the reply says
/// what it ranked by (#9208).
#[tokio::test]
async fn list_passes_sort_and_filter_and_reports_the_ranking() {
    let sessions = ProcessSessionManager::new();
    sessions.script("ssh-session", Ok(FakeProcesses::new("ssh")));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_PROCESSES_LIST,
        json!({ "connection_id": "ssh-session", "sort_by": "memory" }),
        2,
    )
    .await;
    let listed: ProcessesListResult =
        serde_json::from_value(r["result"].clone()).unwrap_or_else(|e| panic!("{e}: {r}"));
    assert_eq!(listed.ranked_by, Some(ProcessSortKey::Memory));
    assert_eq!(listed.processes[0].name, "ssh-hog");

    let r = dispatch(
        &handler,
        pm::CONNECTION_PROCESSES_LIST,
        json!({ "connection_id": "ssh-session", "filter": "INIT" }),
        3,
    )
    .await;
    let listed: ProcessesListResult =
        serde_json::from_value(r["result"].clone()).unwrap_or_else(|e| panic!("{e}: {r}"));
    assert_eq!(listed.ranked_by, Some(ProcessSortKey::Cpu));
    assert_eq!(listed.processes.len(), 1);
    assert_eq!(listed.processes[0].name, "ssh-init");
}

#[tokio::test]
async fn kill_reaches_the_sessions_backend_with_the_exact_pid_and_signal() {
    let sessions = ProcessSessionManager::new();
    let docker = FakeProcesses::new("docker");
    let ssh = FakeProcesses::new("ssh");
    sessions.script("docker-session", Ok(docker.clone()));
    sessions.script("ssh-session", Ok(ssh.clone()));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_PROCESSES_KILL,
        kill_params("docker-session", 321, "usr1"),
        2,
    )
    .await;
    assert!(r["result"].is_null(), "{r}");
    assert!(r.get("error").is_none(), "{r}");
    assert_eq!(*docker.kills.lock().unwrap(), vec![(321, KillSignal::Usr1)]);
    assert!(
        ssh.kills.lock().unwrap().is_empty(),
        "a kill never leaks into another session"
    );
}

#[tokio::test]
async fn an_unsupported_signal_is_reported_with_its_reason() {
    let sessions = ProcessSessionManager::new();
    let mut fake = FakeProcesses::new("wsl");
    Arc::get_mut(&mut fake).unwrap().kill_result = Err(ProcessError::UnsupportedSignal {
        signal: KillSignal::Stop,
        reason: "kill: invalid signal".into(),
    });
    sessions.script("wsl-session", Ok(fake));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_PROCESSES_KILL,
        kill_params("wsl-session", 7, "stop"),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::PROCESS_OPERATION_FAILED, "{r}");
    let message = r["error"]["message"].as_str().unwrap();
    assert!(message.contains("SIGSTOP"), "{message}");
}

#[tokio::test]
async fn an_unknown_signal_name_is_invalid_params() {
    let sessions = ProcessSessionManager::new();
    sessions.script("ssh-session", Ok(FakeProcesses::new("ssh")));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_PROCESSES_KILL,
        kill_params("ssh-session", 7, "sigsegv"),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::INVALID_PARAMS, "{r}");
}

/// Ownership: a session this client does not hold (another desktop's, or one
/// it detached from) is refused for both list and kill, and no kill runs.
#[tokio::test]
async fn a_session_held_by_another_client_is_refused() {
    let sessions = ProcessSessionManager::new();
    sessions.script("theirs", Err(SessionProcessError::HeldElsewhere));
    let handler = handler_with(sessions).await;

    let list = dispatch(
        &handler,
        pm::CONNECTION_PROCESSES_LIST,
        list_params("theirs"),
        2,
    )
    .await;
    assert_eq!(
        list["error"]["code"],
        errors::SESSION_HELD_BY_OTHER,
        "{list}"
    );

    let kill = dispatch(
        &handler,
        pm::CONNECTION_PROCESSES_KILL,
        kill_params("theirs", 1, "kill"),
        3,
    )
    .await;
    assert_eq!(
        kill["error"]["code"],
        errors::SESSION_HELD_BY_OTHER,
        "{kill}"
    );
}

#[tokio::test]
async fn an_exited_session_is_not_running() {
    let sessions = ProcessSessionManager::new();
    sessions.script("gone", Err(SessionProcessError::Exited));
    let handler = handler_with(sessions).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_PROCESSES_LIST,
        list_params("gone"),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::SESSION_NOT_RUNNING, "{r}");
}

#[tokio::test]
async fn a_backend_without_processes_is_not_supported() {
    let sessions = ProcessSessionManager::new();
    sessions.script(
        "serial",
        Err(SessionProcessError::Unsupported("no processes".into())),
    );
    let handler = handler_with(sessions).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_PROCESSES_LIST,
        list_params("serial"),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::PROCESS_NOT_SUPPORTED, "{r}");
}

/// An id that is neither a session of this client nor a saved connection is
/// not found — it never falls back to the agent host's own process table.
#[tokio::test]
async fn an_unknown_id_is_not_found() {
    let handler = handler_with(ProcessSessionManager::new()).await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_PROCESSES_KILL,
        kill_params("someone-elses-session", 1, "kill"),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::CONNECTION_NOT_FOUND, "{r}");
}

// ── connection.sshAlgorithms (#5896) ──────────────────────────────────

fn algorithms_params(session_id: &str) -> Value {
    json!({ "session_id": session_id })
}

#[tokio::test]
async fn ssh_algorithms_of_a_held_session_are_reported() {
    let sessions = ProcessSessionManager::new();
    let sample = SshNegotiatedAlgorithms::new(
        "curve25519-sha256",
        "ssh-ed25519",
        "chacha20-poly1305@openssh.com",
        "hmac-sha2-256-etm@openssh.com",
    );
    sessions
        .algorithms
        .lock()
        .unwrap()
        .insert("ssh-session".into(), Ok(Some(sample)));
    sessions
        .algorithms
        .lock()
        .unwrap()
        .insert("serial-session".into(), Ok(None));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_SSH_ALGORITHMS,
        algorithms_params("ssh-session"),
        2,
    )
    .await;
    assert_eq!(
        r["result"]["algorithms"],
        json!({
            "kex": "curve25519-sha256",
            "hostKey": "ssh-ed25519",
            "cipher": "chacha20-poly1305@openssh.com",
            "mac": null
        }),
        "{r}"
    );

    let r = dispatch(
        &handler,
        pm::CONNECTION_SSH_ALGORITHMS,
        algorithms_params("serial-session"),
        3,
    )
    .await;
    assert!(r["result"]["algorithms"].is_null(), "{r}");
    assert!(r.get("error").is_none(), "{r}");
}

#[tokio::test]
async fn ssh_algorithms_refuse_sessions_this_client_does_not_hold() {
    let sessions = ProcessSessionManager::new();
    sessions
        .algorithms
        .lock()
        .unwrap()
        .insert("theirs".into(), Err(SessionProcessError::HeldElsewhere));
    let handler = handler_with(sessions).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_SSH_ALGORITHMS,
        algorithms_params("theirs"),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::SESSION_HELD_BY_OTHER, "{r}");

    let r = dispatch(
        &handler,
        pm::CONNECTION_SSH_ALGORITHMS,
        algorithms_params("nobody"),
        3,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::SESSION_NOT_FOUND, "{r}");
}

// ── connection.serialLineState / connection.serialLine (#6761) ───────

/// A serial port on the agent host that records every line change.
#[derive(Default)]
struct RecordingLinePort {
    calls: StdMutex<Vec<String>>,
}

impl SerialLinePort for RecordingLinePort {
    fn set_break(&self, on: bool) -> std::io::Result<()> {
        self.calls.lock().unwrap().push(format!("break={on}"));
        Ok(())
    }
    fn set_dtr(&self, on: bool) -> std::io::Result<()> {
        self.calls.lock().unwrap().push(format!("dtr={on}"));
        Ok(())
    }
    fn set_rts(&self, on: bool) -> std::io::Result<()> {
        self.calls.lock().unwrap().push(format!("rts={on}"));
        Ok(())
    }
    // The input lines (#6770) are not read by these tests.
    fn read_dsr(&self) -> std::io::Result<bool> {
        Ok(false)
    }
    fn read_cts(&self) -> std::io::Result<bool> {
        Ok(false)
    }
    fn read_cd(&self) -> std::io::Result<bool> {
        Ok(false)
    }
    fn read_ri(&self) -> std::io::Result<bool> {
        Ok(false)
    }
}

/// A handler whose `serial` session drives a recording port (RTS under
/// hardware flow control), whose `ssh` session has no serial line and whose
/// `theirs` session is held by another client.
async fn serial_handler() -> (Arc<RecordingLinePort>, AgentHandler) {
    let sessions = ProcessSessionManager::new();
    let port = Arc::new(RecordingLinePort::default());
    let control: Arc<dyn SerialLine> = Arc::new(SerialLineControl::new(port.clone(), true));
    {
        let mut lines = sessions.serial_lines.lock().unwrap();
        lines.insert("serial".into(), Ok(control));
        lines.insert(
            "ssh".into(),
            Err(SessionProcessError::Unsupported("not serial".into())),
        );
        lines.insert("theirs".into(), Err(SessionProcessError::HeldElsewhere));
    }
    (port, handler_with(sessions).await)
}

#[tokio::test]
async fn serial_line_state_reports_the_levels_or_null() {
    let (_, handler) = serial_handler().await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_SERIAL_LINE_STATE,
        json!({ "session_id": "serial" }),
        2,
    )
    .await;
    assert_eq!(
        r["result"]["state"],
        json!({ "dtr": true, "rts": true, "rtsFlowControlled": true }),
        "{r}"
    );
    // No serial line is not an error: the desktop hides the rows.
    let r = dispatch(
        &handler,
        pm::CONNECTION_SERIAL_LINE_STATE,
        json!({ "session_id": "ssh" }),
        3,
    )
    .await;
    assert!(r["result"]["state"].is_null(), "{r}");
    assert!(r.get("error").is_none(), "{r}");
    let r = dispatch(
        &handler,
        pm::CONNECTION_SERIAL_LINE_STATE,
        json!({ "session_id": "theirs" }),
        4,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::SESSION_HELD_BY_OTHER, "{r}");
}

#[tokio::test]
async fn serial_line_actions_reach_the_port_on_the_agent_host() {
    let (port, handler) = serial_handler().await;
    let r = dispatch(
        &handler,
        pm::CONNECTION_SERIAL_LINE,
        json!({ "session_id": "serial", "action": { "kind": "setDtr", "on": false } }),
        2,
    )
    .await;
    assert_eq!(
        r["result"]["state"],
        json!({ "dtr": false, "rts": true, "rtsFlowControlled": true }),
        "{r}"
    );
    let r = dispatch(
        &handler,
        pm::CONNECTION_SERIAL_LINE,
        json!({ "session_id": "serial", "action": { "kind": "pulseDtr", "durationMs": 5 } }),
        3,
    )
    .await;
    assert_eq!(r["result"]["state"]["dtr"], json!(false), "{r}");
    assert_eq!(
        *port.calls.lock().unwrap(),
        vec!["dtr=false", "dtr=true", "dtr=false"]
    );
}

#[tokio::test]
async fn serial_line_failures_keep_their_codes() {
    let (port, handler) = serial_handler().await;
    let call = |session: &str, action: Value| json!({ "session_id": session, "action": action });
    // RTS under hardware flow control and an out-of-range pulse are refused.
    let r = dispatch(
        &handler,
        pm::CONNECTION_SERIAL_LINE,
        call("serial", json!({ "kind": "setRts", "on": false })),
        2,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::INVALID_PARAMS, "{r}");
    let r = dispatch(
        &handler,
        pm::CONNECTION_SERIAL_LINE,
        call("serial", json!({ "kind": "sendBreak", "durationMs": 0 })),
        3,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::INVALID_PARAMS, "{r}");
    let r = dispatch(
        &handler,
        pm::CONNECTION_SERIAL_LINE,
        call("ssh", json!({ "kind": "setDtr", "on": true })),
        4,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::SERIAL_LINE_NOT_SUPPORTED, "{r}");
    let r = dispatch(
        &handler,
        pm::CONNECTION_SERIAL_LINE,
        call("nobody", json!({ "kind": "setDtr", "on": true })),
        5,
    )
    .await;
    assert_eq!(r["error"]["code"], errors::SESSION_NOT_FOUND, "{r}");
    assert!(
        port.calls.lock().unwrap().is_empty(),
        "nothing reached the port"
    );
}

/// `connection.telnetCommand` (#9568, #9570): a sent command answers `{}`,
/// reaches the session manager as the command asked for, and every refusal
/// keeps its JSON-RPC code.
#[tokio::test]
async fn telnet_command_answers_and_keeps_its_failure_codes() {
    use termihub_core::errors::SessionError;
    let sessions = ProcessSessionManager::new();
    {
        let mut breaks = sessions.telnet_commands.lock().unwrap();
        breaks.insert("telnet".into(), Ok(Ok(())));
        breaks.insert("console".into(), Ok(Ok(())));
        breaks.insert(
            "dropped".into(),
            Ok(Err(SessionError::NotRunning("Not connected".into()))),
        );
        breaks.insert(
            "ssh".into(),
            Err(SessionProcessError::Unsupported("not telnet".into())),
        );
        breaks.insert("theirs".into(), Err(SessionProcessError::HeldElsewhere));
        breaks.insert("ended".into(), Err(SessionProcessError::Exited));
    }
    let handler = handler_with(sessions.clone()).await;
    let call = |session: &str| json!({ "session_id": session, "command": "break" });

    let r = dispatch(&handler, pm::CONNECTION_TELNET_COMMAND, call("telnet"), 2).await;
    assert_eq!(r["result"], json!({}), "{r}");
    let ayt = json!({ "session_id": "console", "command": "areYouThere" });
    let r = dispatch(&handler, pm::CONNECTION_TELNET_COMMAND, ayt, 9).await;
    assert_eq!(r["result"], json!({}), "{r}");
    for (id, session, code) in [
        (3, "dropped", errors::TELNET_COMMAND_FAILED),
        (4, "ssh", errors::TELNET_COMMAND_NOT_SUPPORTED),
        (5, "theirs", errors::SESSION_HELD_BY_OTHER),
        (6, "ended", errors::SESSION_NOT_RUNNING),
        (7, "nobody", errors::SESSION_NOT_FOUND),
    ] {
        let r = dispatch(&handler, pm::CONNECTION_TELNET_COMMAND, call(session), id).await;
        assert_eq!(r["error"]["code"], code, "{session}: {r}");
    }
    let r = dispatch(&handler, pm::CONNECTION_TELNET_COMMAND, json!({}), 8).await;
    assert_eq!(r["error"]["code"], errors::INVALID_PARAMS, "{r}");
    let unknown = json!({ "session_id": "telnet", "command": "interrupt" });
    let r = dispatch(&handler, pm::CONNECTION_TELNET_COMMAND, unknown, 10).await;
    assert_eq!(r["error"]["code"], errors::INVALID_PARAMS, "{r}");
    let asked = sessions.telnet_commands_asked.lock().unwrap().clone();
    assert_eq!(asked[0], ("telnet".to_string(), TelnetCommand::Break));
    assert_eq!(
        asked[1],
        ("console".to_string(), TelnetCommand::AreYouThere)
    );
}
