use std::sync::Arc;

use serde_json::Value;
use tauri::State;
use tracing::{debug, info, warn};

use crate::agents_projection::projection::fold_agent_transition;
use crate::agents_projection::store::{
    AgentDefinition as StoreAgentDefinition, AgentFolder as StoreAgentFolder,
    AgentSession as StoreAgentSession,
};
use crate::connection::config::AgentSettings;
use crate::connection::manager::ConnectionManager;
use crate::credential::CredentialManager;
use crate::session::manager::SessionManager;
use crate::terminal::agent_cancel::AgentDeployCancellation;
use crate::terminal::agent_deploy::{AgentDeployConfig, AgentDeployResult, ConnectedHost};
use crate::terminal::agent_graphical_secrets;
use crate::terminal::agent_manager::{
    await_update_reconnect_takeover, AgentConnectResult, AgentConnectionsData, AgentDefinitionInfo,
    AgentFolderInfo, AgentHostSessionsResult, AgentRpcClient, AgentSessionInfo,
};
use crate::terminal::agent_setup::{AgentSetupConfig, AgentSetupResult, RemoteArchInfo};
use crate::terminal::backend::{AgentEndReason, RemoteAgentConfig, UpdateStrategy};
use crate::utils::errors::TerminalError;
use termihub_core::protocol::methods::{
    AgentCancelDeferredUpdateParams, AgentCancelDeferredUpdateResult,
    AgentRequestDeferredUpdateParams, AgentRequestDeferredUpdateResult, AgentRequestUpdateParams,
    AgentRequestUpdateResult, ConnectionCreateParams, ConnectionUpdateParams, FolderUpdateParams,
    UpdateAuthToken, CONNECTIONS_CREATE, CONNECTIONS_FOLDERS_UPDATE, CONNECTIONS_UPDATE,
};

// ── Structured IPC error envelope ────
//
// Every agent command below returns [`TerminalError`] so it delivers the
// structured `{ code, message, details }` envelope (#3168) rather than an opaque
// string. This slice is largely a *downgrade removal*: the `AgentRpcClient` trait
// and the deploy/setup helpers already return `TerminalError`, and the commands
// used to flatten it back to `String` with `.map_err(|e| e.to_string())` — which
// also discarded the coded connect/agent markers (`auth_failed`, `unreachable`,
// `agent_missing`, …). Propagating the typed error directly both restores those
// codes and matches the connection.rs / files.rs / session.rs retypes. The two
// funnel helpers below cover the only failures that were *not* already typed: the
// outer `spawn_blocking` `JoinError` and the "agent not connected" lookup miss.

/// Map a `spawn_blocking` `JoinError` (the blocking task panicked or was
/// cancelled) into a typed [`TerminalError`]. Before the retype this surfaced as
/// a raw `e.to_string()`; the text is preserved verbatim, gaining only the typed
/// `Internal error:` prefix and the machine-classifiable `internal_error` code.
fn blocking_join_error(e: impl std::fmt::Display) -> TerminalError {
    TerminalError::InternalError(e.to_string())
}

// ── Typed connections.* params ───────────────────────────────────────────────
//
// The connection-management commands used to forward the frontend's payload to
// the agent as an opaque `serde_json::Value`, so a frontend↔agent key drift
// (e.g. `session_type` vs the wire's `type`) was invisible to both type systems and
// the agent's serde silently dropped the unknown key. The payload is now decoded
// into the shared core DTO here, at the command boundary, and re-serialized onto
// the wire from that typed value.

/// Decode an IPC payload into the typed `connections.*` params `T`.
///
/// Rejects (with [`TerminalError::InvalidParams`], `invalid_params` on the IPC
/// envelope) a payload that does not match the DTO **or** that carries a non-null
/// top-level key the DTO does not know — the agent's own decode ignores unknown
/// keys, so without this check a misspelt field would be silently discarded.
/// `null`-valued extra keys are tolerated: `null` means "unset" on every field.
fn decode_agent_params<T>(method: &str, payload: Value) -> Result<T, TerminalError>
where
    T: serde::de::DeserializeOwned + serde::Serialize,
{
    let decoded: T = serde_json::from_value(payload.clone())
        .map_err(|e| TerminalError::InvalidParams(format!("{method}: {e}")))?;
    let known = serde_json::to_value(&decoded)
        .map_err(|e| TerminalError::InvalidParams(format!("{method}: {e}")))?;
    if let (Value::Object(input), Value::Object(known)) = (&payload, &known) {
        let mut unknown: Vec<&str> = input
            .iter()
            .filter(|(key, value)| !value.is_null() && !known.contains_key(key.as_str()))
            .map(|(key, _)| key.as_str())
            .collect();
        if !unknown.is_empty() {
            unknown.sort_unstable();
            return Err(TerminalError::InvalidParams(format!(
                "{method}: unknown field(s): {}",
                unknown.join(", ")
            )));
        }
    }
    Ok(decoded)
}

// ── Server-authority projection folds (#2388) ────────────────────────────────
//
// The definition/folder/session CRUD commands below fold their RPC outcome into
// the shared `AgentsStore` **at the source** (see `fold_agent_transition`), so the
// `agents` projection region is fed server-side rather than only by the client
// `agent.*` mirror. Additive: every command still returns its value to the
// frontend unchanged, and the transitions are idempotent so running alongside the
// (still-present) client mirror converges without drift. The `Info` wire types
// and the store types share the same camelCase shape one-to-one; these helpers
// convert without a serde round-trip.

/// Convert an agent definition RPC value into the store's definition shape.
fn to_store_definition(info: &AgentDefinitionInfo) -> StoreAgentDefinition {
    StoreAgentDefinition {
        id: info.id.clone(),
        name: info.name.clone(),
        session_type: info.session_type.clone(),
        config: info.config.clone(),
        persistent: info.persistent,
        folder_id: info.folder_id.clone(),
        terminal_options: info.terminal_options.clone(),
        icon: info.icon.clone(),
        icon_color: info.icon_color.clone(),
        icon_emoji: info.icon_emoji.clone(),
        description: info.description.clone(),
        last_used_at: info.last_used_at,
        source_file: info.source_file.clone(),
    }
}

/// Convert an agent folder RPC value into the store's folder shape.
fn to_store_folder(info: &AgentFolderInfo) -> StoreAgentFolder {
    StoreAgentFolder {
        id: info.id.clone(),
        name: info.name.clone(),
        parent_id: info.parent_id.clone(),
        is_expanded: info.is_expanded,
    }
}

/// Convert an agent session RPC value into the store's session shape.
fn to_store_session(info: &AgentSessionInfo) -> StoreAgentSession {
    StoreAgentSession {
        session_id: info.session_id.clone(),
        title: info.title.clone(),
        session_type: info.session_type.clone(),
        status: info.status.clone(),
        attached: info.attached,
        definition_id: info.definition_id.clone(),
    }
}

/// Connect to a remote agent via SSH.
///
/// Async because SSH authentication + JSON-RPC handshake are blocking
/// network operations that must not run on the main thread (which would
/// freeze the WebView).
///
/// `${env:…}` / `~` placeholders in the host, username and key path are
/// expanded by the manager's connect (#3661). This connect does not itself retain
/// the agent's SSH transport config past a reap: that opt-in happens when a
/// **resilient** agent tab connects
/// ([`crate::session::manager::SessionManager::create_connection`] →
/// [`crate::terminal::agent_manager::AgentConnectionManager::retain_agent_config`]),
/// so an agent with no resilient tab never extends its secret's lifetime.
#[tauri::command]
pub async fn connect_agent(
    agent_id: String,
    config: RemoteAgentConfig,
    agent_settings: Option<AgentSettings>,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
    conn_manager: State<'_, ConnectionManager>,
) -> Result<AgentConnectResult, TerminalError> {
    info!(agent_id, host = %config.host, "Connecting to remote agent");
    let manager = agent_manager.inner().clone();
    // A host-key prompt of this connect names the agent (#5943): it has no tab.
    let agent_name = conn_manager.saved_agent_name(&agent_id);
    // A manual connect supersedes a coordinated-update reconnect the backend
    // is driving for this agent (#4489): this connect owns the agent now. An
    // attempt of it in flight is cancelled and awaited, so its connect
    // reservation is gone before this connect reserves the agent (#4621).
    await_update_reconnect_takeover(manager.as_ref(), &agent_id).await;
    tauri::async_runtime::spawn_blocking(move || {
        crate::session::prompt_connection_name::in_agent_scope_sync(agent_name.as_deref(), || {
            manager.connect_agent(&agent_id, &config, agent_settings.as_ref())
        })
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Disconnect a remote agent.
///
/// `end_hosted_sessions` (default `true`) says whether this is a user Disconnect
/// that ends the agent's hosted tabs in every window, or a suspend that is
/// followed by a reconnect (the agent-update suspend, Force reconnect) and keeps
/// them resumable (#4447). It sets the reason the `agent-state-change`
/// "disconnected" event carries.
#[tauri::command]
pub fn disconnect_agent(
    agent_id: String,
    end_hosted_sessions: Option<bool>,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<(), TerminalError> {
    let reason = disconnect_reason(end_hosted_sessions);
    info!(agent_id, ?reason, "Disconnecting remote agent");
    agent_manager.disconnect_agent_with_reason(&agent_id, reason)
}

/// Stop the backend's coordinated-update reconnect for an agent (#4489).
///
/// `superseded` (default `false`) says whether this is the user's Cancel — the
/// windows then offer a manual Reconnect — or a newer action that owns the agent
/// from here on (deleting it), for which the notice simply goes away. Returns
/// whether a reconnect was running.
#[tauri::command]
pub fn cancel_agent_update_reconnect(
    agent_id: String,
    superseded: Option<bool>,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> bool {
    let superseded = superseded.unwrap_or(false);
    info!(agent_id, superseded, "Stopping the agent-update reconnect");
    agent_manager.cancel_update_reconnect(&agent_id, superseded)
}

/// The end reason of a `disconnect_agent` call (#4447): a user end unless the
/// caller asked to keep the hosted sessions resumable.
fn disconnect_reason(end_hosted_sessions: Option<bool>) -> AgentEndReason {
    if end_hosted_sessions.unwrap_or(true) {
        AgentEndReason::User
    } else {
        AgentEndReason::Suspend
    }
}

/// TEST-ONLY (#2573): abruptly sever a connected agent's transport in-process to
/// drive the reconnect path, for the automated agent-reconnect grade (#2574).
///
/// This is a **test-bridge-only** hook: it refuses unless the app was launched
/// with `TERMIHUB_TEST_BRIDGE_PORT` set
/// ([`is_test_bridge_enabled`](crate::utils::test_bridge::is_test_bridge_enabled)),
/// so a production launch can never invoke the sever — the gate mirrors the
/// projection-diagnostics and CSP-relaxation test hooks. Unlike `disconnect_agent`
/// (user-cancel), the agent's I/O task stays alive and reconnects, re-attaching any
/// surviving daemon sessions.
///
/// Returns `true` when a live agent received the sever, `false` for an unknown or
/// already-dead agent.
///
/// Test-bridge-only: the command and its gate are compiled out of
/// release builds along with the rest of the test bridge, so a shipped binary
/// exposes no agent-transport-sever hook at all.
#[cfg(feature = "test-bridge")]
#[tauri::command]
pub fn test_sever_agent_transport(
    agent_id: String,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<bool, TerminalError> {
    let bridge_enabled = crate::utils::test_bridge::is_test_bridge_enabled();
    sever_transport_gated(bridge_enabled, &agent_id, || {
        agent_manager.test_sever_transport(&agent_id)
    })
}

/// The gate for [`test_sever_agent_transport`], split out so the test-bridge gate
/// is unit-testable without a Tauri `State` or a live agent.
///
/// Refuses — **never invoking `do_sever`** — unless `bridge_enabled`. That
/// short-circuit is the single seam keeping the sever unreachable in a production
/// launch (test bridge off): the manager is not even consulted.
#[cfg(feature = "test-bridge")]
fn sever_transport_gated<F: FnOnce() -> bool>(
    bridge_enabled: bool,
    agent_id: &str,
    do_sever: F,
) -> Result<bool, TerminalError> {
    if !bridge_enabled {
        return Err(TerminalError::InternalError(
            "test_sever_agent_transport is a test-bridge-only hook".to_string(),
        ));
    }
    warn!(agent_id, "TEST-ONLY: severing agent transport in-process");
    Ok(do_sever())
}

/// Sweep every agent whose I/O task has already died (`alive == false`).
///
/// Manual resource-hygiene escape hatch surfaced in the Open Connections panel
/// (#1239). Returns the ids that were pruned.
#[tauri::command]
pub fn prune_dead_agents(
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<Vec<String>, TerminalError> {
    let pruned = agent_manager.prune_dead_agents();
    info!(count = pruned.len(), "Pruned dead remote agents");
    Ok(pruned)
}

/// Cancel an in-flight (still connecting) agent connect.
///
/// Fires the per-agent cancellation token registered by [`connect_agent`] so a
/// Cancel while connecting aborts the blocking SSH + initialize handshake
/// promptly instead of waiting out the connect timeout; the connect path then
/// emits `disconnected` (single writer). Returns whether a connecting agent was
/// found. No-op if the connect already finished (#1235).
#[tauri::command]
pub fn cancel_connect_agent(
    agent_id: String,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<bool, TerminalError> {
    info!(agent_id, "Cancelling in-flight agent connect");
    Ok(agent_manager.cancel_connect(&agent_id))
}

/// Gracefully shut down a remote agent and disconnect.
///
/// Sends `agent.shutdown` over JSON-RPC, waits for the response, then
/// disconnects. Returns the number of sessions left running on the remote.
#[tauri::command]
pub async fn shutdown_agent(
    agent_id: String,
    reason: Option<String>,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<u32, TerminalError> {
    info!(agent_id, "Shutting down remote agent");
    let manager = agent_manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.shutdown_agent(&agent_id, reason.as_deref())
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Push updated AgentSettings to a running agent (live reload) and persist locally.
///
/// Sends `agent.settingsUpdate` over JSON-RPC, then saves the updated settings
/// to connections.json so they take effect on the next connect as well.
#[tauri::command]
pub async fn apply_agent_settings(
    agent_id: String,
    settings: AgentSettings,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
    conn_manager: State<'_, ConnectionManager>,
) -> Result<(), TerminalError> {
    info!(agent_id, "Applying agent settings live");

    // Persist to connections.json first (source of truth)
    conn_manager
        .update_agent_settings(&agent_id, settings.clone())
        .map_err(|e| TerminalError::InternalError(e.to_string()))?;

    // Push to running agent if connected
    let manager = agent_manager.inner().clone();
    let settings_clone = settings.clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.apply_agent_settings(&agent_id, &settings_clone)
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Response to a deferred-update request (`request_agent_deferred_update`).
#[derive(Debug, Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "AgentDeferredUpdateResult"))]
#[serde(rename_all = "camelCase")]
pub struct DeferredUpdateResponse {
    /// `true` if the agent was idle and applied the update immediately.
    pub applied: bool,
    /// Sessions still active on the agent (0 when applied immediately).
    pub active_sessions: u32,
}

/// Request a deferred agent update (#1352).
///
/// Sends `agent.request_deferred_update` over JSON-RPC. When `binary_path` is
/// omitted the agent applies an update it already staged itself ("Apply Now").
/// The agent applies immediately only when idle; otherwise it defers until the
/// last session disconnects, never interrupting active sessions.
///
/// Note: when the agent applies immediately it re-execs the new binary, which
/// tears down the current connection — the caller should treat a subsequent
/// disconnect as expected and reconnect to observe the new version.
#[tauri::command]
pub async fn request_agent_deferred_update(
    agent_id: String,
    binary_path: Option<String>,
    version: Option<String>,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<DeferredUpdateResponse, TerminalError> {
    info!(agent_id, "Requesting deferred agent update");
    let manager = agent_manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let params = serde_json::to_value(AgentRequestDeferredUpdateParams {
            binary_path,
            version,
            // This command is the banner's "Apply Now", which never carries a
            // binary path — the agent applies the update it already staged (with
            // the digest it recorded at download). A path pushed here without a
            // digest would fail closed at the agent's apply-time check.
            expected_sha256: None,
            // Likewise the agent re-verifies the signature it staged.
            signature: None,
            // #3213: the agent instance's update auth token, read out
            // of band over this desktop's SSH session.
            auth_token: manager.update_auth_token(&agent_id),
            // No binary is pushed here, so there is nothing to pin.
            pinned_version: None,
        })
        .map_err(|e| {
            TerminalError::RemoteError(format!(
                "Failed to build agent.request_deferred_update params: {e}"
            ))
        })?;
        let result = manager.send_request(
            &agent_id,
            termihub_core::protocol::methods::AGENT_REQUEST_DEFERRED_UPDATE,
            params,
        )?;
        // Parse into the shared result DTO; a malformed reply degrades to the same
        // defaults the pre-migration `unwrap_or` used ("applied unknown → false").
        let parsed = serde_json::from_value::<AgentRequestDeferredUpdateResult>(result).unwrap_or(
            AgentRequestDeferredUpdateResult {
                applied: false,
                active_sessions: 0,
            },
        );
        Ok(DeferredUpdateResponse {
            applied: parsed.applied,
            active_sessions: parsed.active_sessions,
        })
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Cancel the wait for a deferred agent update (#7126).
///
/// Sends `agent.cancel_deferred_update` (protocol 0.54.0): the agent keeps the
/// staged update but no longer applies it when its last session closes. Resolves
/// to `false` when nothing was staged (it already ran). An agent older than
/// 0.54.0 answers "method not found", which reaches the frontend as an
/// unsupported-agent error.
#[tauri::command]
pub async fn cancel_agent_deferred_update(
    agent_id: String,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<bool, TerminalError> {
    info!(agent_id, "Cancelling the wait for a deferred agent update");
    let manager = agent_manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let params = serde_json::to_value(AgentCancelDeferredUpdateParams {
            // Gated like the other update RPCs.
            auth_token: manager.update_auth_token(&agent_id),
        })
        .map_err(|e| {
            TerminalError::RemoteError(format!(
                "Failed to build agent.cancel_deferred_update params: {e}"
            ))
        })?;
        let result = manager.send_request(
            &agent_id,
            termihub_core::protocol::methods::AGENT_CANCEL_DEFERRED_UPDATE,
            params,
        )?;
        Ok(cancel_deferred_update_response(result))
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Read `agent.cancel_deferred_update`'s result; a malformed reply reads as
/// "nothing was cancelled", which the frontend reports as already applied.
fn cancel_deferred_update_response(result: serde_json::Value) -> bool {
    serde_json::from_value::<AgentCancelDeferredUpdateResult>(result)
        .map(|r| r.cancelled)
        .unwrap_or(false)
}

/// Response to a coordinated-update request (`request_agent_update`, #1602).
///
/// Mirrors the agent's `agent.request_update` result (#1351): the apply outcome
/// (`applied` / `active_sessions`) plus the coordination outcome (`notified_clients`
/// / `all_acked` / `remaining_clients`), so the desktop can report *"3 hosts were
/// notified, 1 was still connected"* rather than only "done".
#[derive(Debug, Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "AgentCoordinatedUpdateResult"))]
#[serde(rename_all = "camelCase")]
pub struct CoordinatedUpdateResponse {
    /// `true` if the agent was idle and applied the update immediately.
    pub applied: bool,
    /// Sessions still active on the agent (0 when applied immediately).
    pub active_sessions: u32,
    /// How many *other* hosts were sent the `agent.update_pending` notice.
    pub notified_clients: u32,
    /// `true` when every notified host disconnected inside the window (or there
    /// was nobody to notify); `false` when the window closed with hosts still
    /// attached, or when no host-wide view was available.
    pub all_acked: bool,
    /// `client_id`s still attached when the window closed. Empty on the happy path.
    pub remaining_clients: Vec<String>,
}

/// Request a coordinated agent update (#1602).
///
/// Sends `agent.request_update` over JSON-RPC (#1351). The agent broadcasts an
/// `agent.update_pending` notice to every *other* connected host, gives them a
/// window to disconnect cleanly, then applies the update through the same
/// deferred-apply path as [`request_agent_deferred_update`] — never interrupting
/// active sessions. When `binary_path` is omitted the agent applies an update it
/// already staged itself (the coordinated self-update "Apply Now" path).
///
/// Note: when the agent applies immediately it re-execs the new binary, which
/// tears down this connection — the caller should treat a subsequent disconnect
/// as expected and reconnect to observe the new version.
#[tauri::command]
pub async fn request_agent_update(
    agent_id: String,
    binary_path: Option<String>,
    version: Option<String>,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<CoordinatedUpdateResponse, TerminalError> {
    info!(agent_id, "Requesting coordinated agent update");
    let manager = agent_manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let params = serde_json::to_value(AgentRequestUpdateParams {
            binary_path,
            version,
            // "Apply Now" for a coordinated self-staged update: no path, so no
            // digest — the agent verifies against the digest it staged with.
            expected_sha256: None,
            signature: None,
            // #3213: the agent instance's update auth token.
            auth_token: manager.update_auth_token(&agent_id),
            // No binary is pushed here, so there is nothing to pin.
            pinned_version: None,
            ack_timeout_secs: None,
        })
        .map_err(|e| {
            TerminalError::RemoteError(format!("Failed to build agent.request_update params: {e}"))
        })?;
        let result = manager.send_request(
            &agent_id,
            termihub_core::protocol::methods::AGENT_REQUEST_UPDATE,
            params,
        )?;
        Ok(coordinated_update_response(&result))
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Close a session on a remote agent.
///
/// Sends `connection.close` over JSON-RPC to the agent, then the agent
/// tears down the backend and frees its resources (serial port, SSH channel, etc.).
#[tauri::command]
pub async fn close_agent_session(
    agent_id: String,
    session_id: String,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<(), TerminalError> {
    info!(agent_id, session_id, "Closing session on remote agent");
    let manager = agent_manager.inner().clone();
    let aid = agent_id.clone();
    let sid = session_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || manager.close_session(&aid, &sid))
        .await
        .unwrap_or_else(|e| Err(blocking_join_error(e)));
    // Server-authority fold (#2388): drop the closed session from the shared store
    // at the source.
    if result.is_ok() {
        fold_agent_transition(&app_handle, |store| {
            store.remove_session(&agent_id, &session_id);
        });
    }
    result
}

/// List sessions on a remote agent.
///
/// Async because it sends a JSON-RPC request over SSH.
#[tauri::command]
pub async fn list_agent_sessions(
    agent_id: String,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<Vec<AgentSessionInfo>, TerminalError> {
    debug!(agent_id, "Listing agent sessions");
    let manager = agent_manager.inner().clone();
    let aid = agent_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || manager.list_sessions(&aid))
        .await
        .unwrap_or_else(|e| Err(blocking_join_error(e)));
    // Server-authority fold (#2388): mirror the live-session snapshot into the
    // shared store at the source.
    if let Ok(sessions) = &result {
        let stored = sessions.iter().map(to_store_session).collect();
        fold_agent_transition(&app_handle, |store| store.set_sessions(&agent_id, stored));
    }
    result
}

/// List every session running on a remote agent's host with who controls it —
/// this desktop, nobody (running unattached) or another desktop (#3369).
///
/// Returns `supported: false` for an agent that predates the listing.
#[tauri::command]
pub async fn list_agent_host_sessions(
    agent_id: String,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<AgentHostSessionsResult, TerminalError> {
    debug!(agent_id, "Listing agent host sessions");
    let manager = agent_manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.list_host_sessions(&agent_id))
        .await
        .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Explicitly **take over** an agent session another desktop holds (#3369
/// single-attach): a takeover `connection.attach` that evicts the other
/// desktop (which is shown "Taken over by another desktop" with Reclaim). Only
/// ever sent from the user's confirmed Take over action; the frontend then opens
/// a tab bound to the session.
#[tauri::command]
pub async fn take_over_agent_session(
    agent_id: String,
    session_id: String,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<(), TerminalError> {
    info!(
        agent_id,
        session_id, "Taking over agent session from another desktop"
    );
    let manager = agent_manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.reclaim_session(&agent_id, &session_id))
        .await
        .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Save a session definition on a remote agent.
///
/// Async because it sends a JSON-RPC request over SSH.
#[tauri::command]
pub async fn save_agent_definition(
    agent_id: String,
    definition: Value,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
    credentials: State<'_, Arc<CredentialManager>>,
) -> Result<AgentDefinitionInfo, TerminalError> {
    debug!(agent_id, "Saving agent definition");
    let definition: ConnectionCreateParams = decode_agent_params(CONNECTIONS_CREATE, definition)?;
    let manager = agent_manager.inner().clone();
    let store = credentials.inner().clone();
    let aid = agent_id.clone();
    // A VNC/RDP password stays on this computer, never on the agent (#3803).
    let result = tauri::async_runtime::spawn_blocking(move || {
        agent_graphical_secrets::save_definition(store.as_ref(), &aid, definition, |params| {
            manager.save_definition(&aid, params)
        })
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)));
    // Server-authority fold (#2388): upsert the saved definition into the shared
    // store at the source.
    if let Ok(info) = &result {
        let stored = to_store_definition(info);
        fold_agent_transition(&app_handle, |store| {
            store.save_definition(&agent_id, stored)
        });
    }
    result
}

/// Delete a session definition on a remote agent.
///
/// Async because it sends a JSON-RPC request over SSH.
#[tauri::command]
pub async fn delete_agent_definition(
    agent_id: String,
    definition_id: String,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
    credentials: State<'_, Arc<CredentialManager>>,
) -> Result<(), TerminalError> {
    info!(agent_id, definition_id, "Deleting agent definition");
    let manager = agent_manager.inner().clone();
    let store = credentials.inner().clone();
    let aid = agent_id.clone();
    let did = definition_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        manager.delete_definition(&aid, &did)?;
        // Drop the desktop copy of a VNC/RDP password with it (#3803).
        agent_graphical_secrets::forget_definition(store.as_ref(), &aid, &did);
        Ok(())
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)));
    // Server-authority fold (#2388): drop the deleted definition from the shared
    // store at the source.
    if result.is_ok() {
        fold_agent_transition(&app_handle, |store| {
            store.delete_definition(&agent_id, &definition_id);
        });
    }
    result
}

/// List saved connections and folders on a remote agent.
///
/// Async because it sends a JSON-RPC request over SSH.
#[tauri::command]
pub async fn list_agent_connections(
    agent_id: String,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
    credentials: State<'_, Arc<CredentialManager>>,
) -> Result<AgentConnectionsData, TerminalError> {
    debug!(agent_id, "Listing agent connections and folders");
    let manager = agent_manager.inner().clone();
    let store = credentials.inner().clone();
    let aid = agent_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut data = manager.list_connections_and_folders(&aid)?;
        // Move legacy VNC/RDP passwords off the agent host (#3803).
        data.connections = agent_graphical_secrets::migrate_definitions(
            store.as_ref(),
            &aid,
            std::mem::take(&mut data.connections),
            |params| manager.update_definition(&aid, params),
        );
        Ok(data)
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)));
    // Server-authority fold (#2388): mirror the saved connections + folders
    // snapshot into the shared store at the source (definitions and folders slices
    // only; the live-session slice is left to `list_agent_sessions`).
    if let Ok(data) = &result {
        let definitions = data.connections.iter().map(to_store_definition).collect();
        let folders = data.folders.iter().map(to_store_folder).collect();
        fold_agent_transition(&app_handle, |store| {
            store.set_definitions(&agent_id, definitions);
            store.set_folders(&agent_id, folders);
        });
    }
    result
}

/// Update a saved connection definition on a remote agent.
///
/// Async because it sends a JSON-RPC request over SSH.
#[tauri::command]
pub async fn update_agent_definition(
    agent_id: String,
    params: Value,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
    credentials: State<'_, Arc<CredentialManager>>,
) -> Result<AgentDefinitionInfo, TerminalError> {
    debug!(agent_id, "Updating agent definition");
    let params: ConnectionUpdateParams = decode_agent_params(CONNECTIONS_UPDATE, params)?;
    let manager = agent_manager.inner().clone();
    let store = credentials.inner().clone();
    let aid = agent_id.clone();
    // A VNC/RDP password stays on this computer, never on the agent (#3803).
    let result = tauri::async_runtime::spawn_blocking(move || {
        agent_graphical_secrets::update_definition(store.as_ref(), &aid, params, |params| {
            manager.update_definition(&aid, params)
        })
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)));
    // Server-authority fold (#2388): replace the updated definition in the shared
    // store at the source.
    if let Ok(info) = &result {
        let stored = to_store_definition(info);
        fold_agent_transition(&app_handle, |store| {
            store.update_definition(&agent_id, stored)
        });
    }
    result
}

/// Create a folder on a remote agent.
///
/// Async because it sends a JSON-RPC request over SSH.
#[tauri::command]
pub async fn create_agent_folder(
    agent_id: String,
    name: String,
    parent_id: Option<String>,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<AgentFolderInfo, TerminalError> {
    debug!(agent_id, %name, "Creating agent folder");
    let manager = agent_manager.inner().clone();
    let aid = agent_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        manager.create_folder(&aid, &name, parent_id.as_deref())
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)));
    // Server-authority fold (#2388): add the new folder to the shared store at the
    // source (upsert by id, so the additive client mirror does not duplicate it).
    if let Ok(info) = &result {
        let stored = to_store_folder(info);
        fold_agent_transition(&app_handle, |store| store.create_folder(&agent_id, stored));
    }
    result
}

/// Update a folder on a remote agent.
///
/// Async because it sends a JSON-RPC request over SSH.
#[tauri::command]
pub async fn update_agent_folder(
    agent_id: String,
    params: Value,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<AgentFolderInfo, TerminalError> {
    debug!(agent_id, "Updating agent folder");
    let params: FolderUpdateParams = decode_agent_params(CONNECTIONS_FOLDERS_UPDATE, params)?;
    let manager = agent_manager.inner().clone();
    let aid = agent_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || manager.update_folder(&aid, params))
        .await
        .unwrap_or_else(|e| Err(blocking_join_error(e)));
    // Server-authority fold (#2388): replace the updated folder in the shared store
    // at the source.
    if let Ok(info) = &result {
        let stored = to_store_folder(info);
        fold_agent_transition(&app_handle, |store| store.update_folder(&agent_id, stored));
    }
    result
}

/// Delete a folder on a remote agent.
///
/// Async because it sends a JSON-RPC request over SSH.
#[tauri::command]
pub async fn delete_agent_folder(
    agent_id: String,
    folder_id: String,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<(), TerminalError> {
    info!(agent_id, folder_id, "Deleting agent folder");
    let manager = agent_manager.inner().clone();
    let aid = agent_id.clone();
    let fid = folder_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || manager.delete_folder(&aid, &fid))
        .await
        .unwrap_or_else(|e| Err(blocking_join_error(e)));
    // Server-authority fold (#2388): drop the deleted folder from the shared store
    // at the source (reparenting its child definitions to the root, as the store's
    // `delete_folder` does).
    if result.is_ok() {
        fold_agent_transition(&app_handle, |store| {
            store.delete_folder(&agent_id, &folder_id);
        });
    }
    result
}

/// Detect the remote host's architecture before the setup dialog opens.
///
/// Establishes a temporary SSH connection, runs `uname -m` and `uname -s`,
/// and returns the architecture information including the pre-computed
/// GitHub download URL for the running termiHub version.
#[tauri::command]
pub async fn detect_agent_arch(config: RemoteAgentConfig) -> Result<RemoteArchInfo, TerminalError> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::terminal::agent_setup::detect_agent_arch_info(&config)
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Check a local agent file for the setup dialog (#7776): verified when a
/// `.sig` sidecar next to it verifies with a key this build trusts,
/// unverified without one, rejected when it is unreadable or its signature
/// does not verify. The setup applies the same rule to the bytes it uploads.
#[tauri::command]
pub async fn check_local_agent_binary(
    path: String,
) -> Result<crate::terminal::agent_setup_binary::LocalAgentBinaryCheck, TerminalError> {
    tauri::async_runtime::spawn_blocking(move || {
        let policy =
            crate::terminal::agent_binary::deploy_signature_policy(env!("CARGO_PKG_VERSION"));
        crate::terminal::agent_setup_binary::check_local_binary(
            std::path::Path::new(&path),
            &policy,
        )
    })
    .await
    .map_err(blocking_join_error)
}

/// Upload and install the agent binary on a remote host.
///
/// Async because it creates an SSH terminal session (blocking network I/O).
/// Registers a cancellation token (keyed by `agent_id`) so [`cancel_agent_setup`]
/// can abort the in-flight SFTP upload / script injection between steps and roll
/// back the partial upload (#1242).
#[tauri::command]
pub async fn setup_remote_agent(
    agent_id: String,
    config: RemoteAgentConfig,
    setup_config: AgentSetupConfig,
    app_handle: tauri::AppHandle,
    manager: State<'_, SessionManager>,
    cancellation: State<'_, AgentDeployCancellation>,
) -> Result<AgentSetupResult, TerminalError> {
    info!(agent_id, host = %config.host, "Starting remote agent setup");
    let sm = manager.inner().clone();
    // Register up front so a Cancel that arrives while the background upload runs
    // finds the token. The token is `Arc`-shared with the registry; the background
    // thread checks it between steps and clears the entry on completion.
    let token = cancellation.register(&agent_id);
    let registry = cancellation.inner().clone();
    let complete_id = agent_id.clone();
    let complete_token = token.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::terminal::agent_setup::setup_remote_agent(
            &agent_id,
            &config,
            &setup_config,
            &app_handle,
            &sm,
            Some((*token).clone()),
            move || registry.complete(&complete_id, &complete_token),
        )
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Cancel an in-flight agent deploy/setup.
///
/// Fires the per-agent cancellation token registered by [`setup_remote_agent`] /
/// [`update_agent`] so the background SFTP upload + script
/// injection aborts between steps and rolls back the partial upload, instead of
/// running to completion. Returns whether a run was in flight (#1242).
#[tauri::command]
pub fn cancel_agent_setup(
    agent_id: String,
    cancellation: State<'_, AgentDeployCancellation>,
) -> Result<bool, TerminalError> {
    info!(agent_id, "Cancelling in-flight agent deploy/setup");
    Ok(cancellation.cancel(&agent_id))
}

/// List the hosts connected to an agent **other than this desktop** (#4038).
///
/// Sends `agent.list_connections` and drops this desktop's own `client_id`, so
/// the Update dialog can show who else is attached before the user confirms an
/// update (#1349). Read-only: nothing on the remote changes.
#[tauri::command]
pub async fn list_agent_hosts(
    agent_id: String,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
) -> Result<Vec<ConnectedHost>, TerminalError> {
    debug!(agent_id, "Listing other hosts connected to agent");
    let manager = agent_manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.list_connections(&agent_id))
        .await
        .unwrap_or_else(|e| Err(blocking_join_error(e)))
}

/// Update the agent: shut down the running instance, then deploy a new binary.
///
/// Runs the connected-host guard first: if other hosts are connected to the
/// agent, returns [`AgentDeployResult::OtherHostsConnected`] without touching
/// the remote so the desktop can warn the user (#1349). Confirming routes to
/// [`update_agent_force`].
#[tauri::command]
pub async fn update_agent(
    agent_id: String,
    config: RemoteAgentConfig,
    deploy_config: AgentDeployConfig,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
    cancellation: State<'_, AgentDeployCancellation>,
) -> Result<AgentDeployResult, TerminalError> {
    run_update_agent(
        false,
        agent_id,
        config,
        deploy_config,
        app_handle,
        agent_manager.inner().clone(),
        cancellation,
    )
    .await
}

/// Force an agent update, bypassing the connected-host guard.
///
/// Called after the user confirms in the Update dialog that other hosts are
/// connected (#1349). Those hosts are not cut off: `agent.shutdown` stops only
/// this desktop's worker, and theirs keep running until they reconnect (#4037).
/// Otherwise identical to [`update_agent`].
#[tauri::command]
pub async fn update_agent_force(
    agent_id: String,
    config: RemoteAgentConfig,
    deploy_config: AgentDeployConfig,
    app_handle: tauri::AppHandle,
    agent_manager: State<'_, Arc<dyn AgentRpcClient>>,
    cancellation: State<'_, AgentDeployCancellation>,
) -> Result<AgentDeployResult, TerminalError> {
    run_update_agent(
        true,
        agent_id,
        config,
        deploy_config,
        app_handle,
        agent_manager.inner().clone(),
        cancellation,
    )
    .await
}

/// Shared body for [`update_agent`] / [`update_agent_force`]. `force` skips the
/// connected-host guard.
///
/// Routes to the update path for the configured strategy:
/// - `Coordinated` → stage the binary, then dispatch `agent.request_update` so
///   the agent notifies other hosts and self-applies (Unix); Windows falls back
///   to the immediate path because the agent's self-swap is Unix-only (#1616).
/// - `Immediate` (and `Deferred`, which has no desktop-push dispatch path yet) →
///   the hard shutdown + redeploy path.
async fn run_update_agent(
    force: bool,
    agent_id: String,
    config: RemoteAgentConfig,
    deploy_config: AgentDeployConfig,
    app_handle: tauri::AppHandle,
    manager: Arc<dyn AgentRpcClient>,
    cancellation: State<'_, AgentDeployCancellation>,
) -> Result<AgentDeployResult, TerminalError> {
    let requested = config.update_strategy;
    let effective = config.effective_update_strategy();
    if requested != effective {
        warn!(
            agent_id,
            ?requested,
            ?effective,
            "Update strategy has no desktop-push dispatch path; falling back to immediate update"
        );
    }
    if effective == UpdateStrategy::Coordinated {
        return run_coordinated_update(
            force,
            agent_id,
            config,
            deploy_config,
            app_handle,
            manager,
            cancellation,
        )
        .await;
    }
    run_immediate_update(
        force,
        agent_id,
        config,
        deploy_config,
        app_handle,
        manager,
        cancellation,
    )
    .await
}

/// The immediate desktop-push update: hard shutdown + redeploy. Also the
/// Windows fallback for a `Coordinated` strategy (#1616).
async fn run_immediate_update(
    force: bool,
    agent_id: String,
    config: RemoteAgentConfig,
    deploy_config: AgentDeployConfig,
    app_handle: tauri::AppHandle,
    manager: Arc<dyn AgentRpcClient>,
    cancellation: State<'_, AgentDeployCancellation>,
) -> Result<AgentDeployResult, TerminalError> {
    info!(
        agent_id,
        host = %config.host,
        force,
        "Updating agent on remote host (immediate)"
    );
    let aid = agent_id.clone();
    let list_manager = manager.clone();
    let list_aid = agent_id.clone();
    let token = cancellation.register(&agent_id);
    let registry = cancellation.inner().clone();
    let complete_id = agent_id.clone();
    let complete_token = token.clone();
    let record_app = app_handle.clone();
    let record_id = agent_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let result = crate::terminal::agent_deploy::update_agent(
            &agent_id,
            &config,
            &deploy_config,
            &app_handle,
            Some(&token),
            force,
            || list_manager.list_connections(&list_aid),
            || manager.shutdown_agent(&aid, Some("update")),
        );
        registry.complete(&complete_id, &complete_token);
        result
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)))?;
    // A Windows install lands outside the POSIX default the next connect would
    // run, so store where it went before reporting the result (#5522).
    if let Some(path) = result.launchable_install_path() {
        crate::commands::connection::record_installed_agent_path(&record_app, &record_id, path);
    }
    clear_unverified_after_update(&record_app, &record_id, &result);
    Ok(result)
}

/// The coordinated desktop-push update (#1616): stage the binary, then hand it
/// to `agent.request_update` so the agent broadcasts `agent.update_pending` to
/// every *other* connected host, gives them a clean disconnect window, and
/// self-applies (swap + re-exec). Sessions survive in their daemons.
///
/// The connected-host guard is intentionally skipped: the notice *is* the
/// courtesy. On a **Windows** host the agent cannot self-swap a running binary
/// (`crates/agent/src/update/apply.rs` is Unix-only), so this falls back to the
/// immediate deploy path — exactly today's behaviour, with the guard intact.
async fn run_coordinated_update(
    force: bool,
    agent_id: String,
    config: RemoteAgentConfig,
    deploy_config: AgentDeployConfig,
    app_handle: tauri::AppHandle,
    manager: Arc<dyn AgentRpcClient>,
    cancellation: State<'_, AgentDeployCancellation>,
) -> Result<AgentDeployResult, TerminalError> {
    info!(
        agent_id,
        host = %config.host,
        force,
        "Updating agent on remote host (coordinated)"
    );

    // 1. Stage the binary (connect, detect OS, upload to temp on Unix).
    let token = cancellation.register(&agent_id);
    let registry = cancellation.inner().clone();
    let stage_id = agent_id.clone();
    let stage_config = config.clone();
    let stage_deploy = deploy_config.clone();
    let stage_app = app_handle.clone();
    let stage_token = token.clone();
    let complete_id = agent_id.clone();
    let complete_token = token.clone();
    let staged = tauri::async_runtime::spawn_blocking(move || {
        let result = crate::terminal::agent_deploy::stage_agent_binary(
            &stage_id,
            &stage_config,
            &stage_deploy,
            &stage_app,
            Some(&stage_token),
        );
        registry.complete(&complete_id, &complete_token);
        result
    })
    .await
    .unwrap_or_else(|e| Err(blocking_join_error(e)))?;

    // 2. Windows: the agent cannot self-swap — fall back to the immediate deploy
    //    (shutdown + redeploy), which keeps the connected-host guard intact.
    let Some(binary_path) = staged.upload_path else {
        warn!(
            agent_id,
            remote_os = %staged.remote_os,
            "Coordinated update on a Windows host; falling back to immediate deploy (agent self-swap is Unix-only)"
        );
        return run_immediate_update(
            force,
            agent_id,
            config,
            deploy_config,
            app_handle,
            manager,
            cancellation,
        )
        .await;
    };

    // 3. Unix: dispatch the coordinated RPC. The agent notifies other hosts,
    //    waits out the window, then self-applies from the staged path. Carry the
    //    SHA-256 the desktop computed for the uploaded bytes so the agent
    //    re-verifies the staged binary before the swap.
    let rpc_agent = agent_id.clone();
    let rpc_manager = manager.clone();
    let version = env!("CARGO_PKG_VERSION").to_string();
    let expected_sha256 = staged.expected_sha256;
    let signature = staged.signature;
    let rpc_result = tauri::async_runtime::spawn_blocking(move || {
        let params = serde_json::to_value(coordinated_push_params(
            binary_path,
            version,
            expected_sha256,
            signature,
            rpc_manager.update_auth_token(&rpc_agent),
        ))
        .map_err(|e| {
            TerminalError::RemoteError(format!("Failed to build agent.request_update params: {e}"))
        })?;
        rpc_manager.send_request(
            &rpc_agent,
            termihub_core::protocol::methods::AGENT_REQUEST_UPDATE,
            params,
        )
    })
    .await
    .map_err(blocking_join_error)?;

    let result = match rpc_result {
        Ok(value) => Ok(coordinated_deploy_result(&value)),
        Err(e) => {
            let msg = e.to_string();
            // A dropped connection right after dispatch is the agent applying an
            // idle update — swap + re-exec tears down the transport. That is
            // expected success, not a failure (mirrors the self-update path).
            if is_expected_apply_disconnect(&msg) {
                info!(
                    agent_id,
                    "Coordinated update dispatched; connection dropped as the agent swaps + re-execs (expected)"
                );
                Ok(AgentDeployResult::Coordinated {
                    applied: true,
                    active_sessions: 0,
                    notified_clients: 0,
                    all_acked: true,
                    remaining_clients: Vec::new(),
                })
            } else {
                // Propagate the manager's typed error so its machine code
                // survives to the IPC envelope (previously flattened to a String).
                Err(e)
            }
        }
    };
    if let Ok(result) = &result {
        clear_unverified_after_update(&app_handle, &agent_id, result);
    }
    result
}

/// Whether a desktop update installed a new agent binary: a deploy whose
/// binary runs, or a coordinated push the agent applied.
fn update_replaced_agent(result: &AgentDeployResult) -> bool {
    matches!(
        result,
        AgentDeployResult::Deployed { success: true, .. }
            | AgentDeployResult::Coordinated { applied: true, .. }
    )
}

/// Clear the "unverified agent" mark (#7776) once a desktop update replaced
/// the agent. Only in a release build: its update path refuses any binary a
/// release key did not sign, so the new agent is verified. A dev build may
/// push an unsigned dev agent, so its mark stays until a verified setup.
fn clear_unverified_after_update<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    agent_id: &str,
    result: &AgentDeployResult,
) {
    let policy = crate::terminal::agent_binary::deploy_signature_policy(env!("CARGO_PKG_VERSION"));
    if update_replaced_agent(result) && !policy.allows_unsigned() {
        crate::commands::connection::record_agent_install_trust(app, agent_id, false);
    }
}

/// The `agent.request_update` params of a coordinated desktop push (#1616).
///
/// The pushed binary is the agent that ships with this desktop, so it is pinned
/// to the desktop's own `version` (#3213): the agent then accepts it even
/// when it is older than the running agent (a matched downgrade) — and refuses it
/// if the binary's embedded version differs. `auth_token` is the agent instance's
/// update auth token, read out of band over this desktop's SSH session.
fn coordinated_push_params(
    binary_path: String,
    version: String,
    expected_sha256: String,
    signature: Option<String>,
    auth_token: Option<UpdateAuthToken>,
) -> AgentRequestUpdateParams {
    AgentRequestUpdateParams {
        binary_path: Some(binary_path),
        pinned_version: Some(version.clone()),
        version: Some(version),
        expected_sha256: Some(expected_sha256),
        signature,
        auth_token,
        ack_timeout_secs: None,
    }
}

/// Build an [`AgentDeployResult::Coordinated`] from the `agent.request_update`
/// JSON-RPC result (#1616). Mirrors the field extraction in
/// [`request_agent_update`]'s [`CoordinatedUpdateResponse`].
fn coordinated_deploy_result(value: &Value) -> AgentDeployResult {
    let AgentRequestUpdateResult {
        applied,
        active_sessions,
        notified_clients,
        all_acked,
        remaining_clients,
    } = parse_request_update_result(value);
    AgentDeployResult::Coordinated {
        applied,
        active_sessions,
        notified_clients,
        all_acked,
        remaining_clients,
    }
}

/// Parse an `agent.request_update` reply into the [`CoordinatedUpdateResponse`]
/// returned to the frontend. Shares the typed [`AgentRequestUpdateResult`]
/// parse with [`coordinated_deploy_result`].
fn coordinated_update_response(value: &Value) -> CoordinatedUpdateResponse {
    let AgentRequestUpdateResult {
        applied,
        active_sessions,
        notified_clients,
        all_acked,
        remaining_clients,
    } = parse_request_update_result(value);
    CoordinatedUpdateResponse {
        applied,
        active_sessions,
        notified_clients,
        all_acked,
        remaining_clients,
    }
}

/// Deserialize an `agent.request_update` reply into the shared
/// [`AgentRequestUpdateResult`] DTO. A malformed reply degrades to the
/// all-default outcome the pre-migration hand-parser's `unwrap_or` produced.
fn parse_request_update_result(value: &Value) -> AgentRequestUpdateResult {
    serde_json::from_value::<AgentRequestUpdateResult>(value.clone()).unwrap_or(
        AgentRequestUpdateResult {
            applied: false,
            active_sessions: 0,
            notified_clients: 0,
            all_acked: false,
            remaining_clients: Vec::new(),
        },
    )
}

/// Whether an error from `agent.request_update` is the expected transport drop
/// caused by the agent swapping its binary and re-execing on an idle apply,
/// rather than a genuine failure. Mirrors the frontend `AgentUpdateBanner`
/// classifier so the happy path (idle agent updates) reports success (#1616).
fn is_expected_apply_disconnect(message: &str) -> bool {
    let raw = message.to_ascii_lowercase();
    [
        "disconnect",
        "connection",
        "closed",
        "timeout",
        "reset",
        "eof",
        "not connected",
        "broken pipe",
    ]
    .iter()
    .any(|needle| raw.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // ── disconnect end reason (#4447) ─────────────────────────────────────

    #[test]
    fn disconnect_is_a_user_end_unless_hosted_sessions_stay_resumable() {
        assert_eq!(disconnect_reason(None), AgentEndReason::User);
        assert_eq!(disconnect_reason(Some(true)), AgentEndReason::User);
        assert_eq!(disconnect_reason(Some(false)), AgentEndReason::Suspend);
    }

    // ── unverified agent mark after an update (#7776) ─────────────────────

    #[test]
    fn only_an_update_that_installed_a_running_agent_replaces_it() {
        let deployed = |success| AgentDeployResult::Deployed {
            success,
            installed_version: None,
            installed_path: None,
            legacy_service_command: None,
        };
        let coordinated = |applied| AgentDeployResult::Coordinated {
            applied,
            active_sessions: 0,
            notified_clients: 0,
            all_acked: true,
            remaining_clients: Vec::new(),
        };
        assert!(update_replaced_agent(&deployed(true)));
        assert!(update_replaced_agent(&coordinated(true)));
        assert!(!update_replaced_agent(&deployed(false)));
        assert!(!update_replaced_agent(&coordinated(false)));
        assert!(!update_replaced_agent(
            &AgentDeployResult::OtherHostsConnected { hosts: Vec::new() }
        ));
    }

    // ── cancel a waiting update (#7126) ─────────────────────────────────

    #[test]
    fn a_cancel_reply_reads_its_flag_and_a_malformed_one_as_nothing_cancelled() {
        assert!(cancel_deferred_update_response(
            json!({ "cancelled": true })
        ));
        assert!(!cancel_deferred_update_response(
            json!({ "cancelled": false })
        ));
        assert!(!cancel_deferred_update_response(json!({})));
    }

    // ── coordinated push params (#3213) ──────────────────────────────────

    #[test]
    fn coordinated_push_pins_the_desktop_version_and_carries_the_token() {
        let params = coordinated_push_params(
            "/tmp/termihub-agent-upload".to_string(),
            "0.4.0".to_string(),
            "a".repeat(64),
            Some("c2ln".to_string()),
            Some(UpdateAuthToken("tok".to_string())),
        );
        let wire = serde_json::to_value(&params).unwrap();
        assert_eq!(
            wire["pinnedVersion"], "0.4.0",
            "pinned to the desktop version"
        );
        assert_eq!(wire["version"], "0.4.0");
        assert_eq!(wire["authToken"], "tok");
        assert_eq!(wire["binaryPath"], "/tmp/termihub-agent-upload");
        assert!(wire.get("ackTimeoutSecs").is_none());
    }

    #[test]
    fn coordinated_push_without_a_token_omits_it() {
        // An older agent advertises no token file: the request goes out without
        // one (and a 0.13.0+ agent would refuse it — fail closed there).
        let params = coordinated_push_params(
            "/tmp/x".to_string(),
            "0.4.0".to_string(),
            "a".repeat(64),
            None,
            None,
        );
        let wire = serde_json::to_value(&params).unwrap();
        assert!(wire.get("authToken").is_none());
    }

    // ── decode_agent_params ─────────────────────────────────────────────────

    #[test]
    fn decode_agent_params_accepts_canonical_create_payload() {
        let payload = json!({
            "name": "Build",
            "type": "ssh",
            "config": {"host": "h"},
            "persistent": true,
            "folder_id": null,
            "terminal_options": null,
            "icon": null,
            "icon_color": null,
            "icon_emoji": null,
            "description": null
        });
        let params: ConnectionCreateParams =
            decode_agent_params(CONNECTIONS_CREATE, payload.clone()).expect("decodes");
        assert_eq!(params.session_type, "ssh");
        // Re-serialized onto the wire byte-for-byte unchanged.
        assert_eq!(serde_json::to_value(&params).expect("encode"), payload);
    }

    /// The pre-AGT-028 frontend sent `session_type` on `connections.update`; the
    /// wire key is `type`, so the agent silently dropped it. It is now rejected at
    /// the desktop boundary with a typed `invalid_params` envelope error.
    #[test]
    fn decode_agent_params_rejects_drifted_key() {
        let payload = json!({"id": "c-1", "name": "N", "session_type": "ssh"});
        let err = decode_agent_params::<ConnectionUpdateParams>(CONNECTIONS_UPDATE, payload)
            .expect_err("drifted key must be rejected");
        assert!(matches!(err, TerminalError::InvalidParams(_)), "{err:?}");
        assert_eq!(
            err.code(),
            crate::utils::errors::IpcErrorCode::InvalidParams
        );
        assert!(err.to_string().contains("session_type"), "{err}");
        assert!(err.to_string().contains("connections.update"), "{err}");
    }

    #[test]
    fn decode_agent_params_rejects_shape_mismatch() {
        // `name` is required on connections.create.
        let err = decode_agent_params::<ConnectionCreateParams>(
            CONNECTIONS_CREATE,
            json!({"type": "local"}),
        )
        .expect_err("missing name must be rejected");
        assert!(matches!(err, TerminalError::InvalidParams(_)), "{err:?}");
        // Wrong JSON type for a typed field.
        let err = decode_agent_params::<FolderUpdateParams>(
            CONNECTIONS_FOLDERS_UPDATE,
            json!({"id": "f", "is_expanded": "yes"}),
        )
        .expect_err("wrong type must be rejected");
        assert!(matches!(err, TerminalError::InvalidParams(_)), "{err:?}");
    }

    #[test]
    fn decode_agent_params_keeps_tristate_and_tolerates_null_extras() {
        let params: FolderUpdateParams = decode_agent_params(
            CONNECTIONS_FOLDERS_UPDATE,
            json!({"id": "f", "parent_id": null, "stale_extra": null}),
        )
        .expect("null extra keys are tolerated");
        assert_eq!(
            serde_json::to_value(&params).expect("encode"),
            json!({"id": "f", "parent_id": null})
        );
    }

    /// The coordinated deploy result carries the RPC's coordination outcome so
    /// the desktop can report "N hosts notified, M still attached" (#1616).
    #[test]
    fn coordinated_deploy_result_maps_rpc_fields() {
        let value = json!({
            "applied": false,
            "activeSessions": 2,
            "notifiedClients": 3,
            "allAcked": false,
            "remainingClients": ["id-7", "id-8"],
        });
        let result = coordinated_deploy_result(&value);
        match result {
            AgentDeployResult::Coordinated {
                applied,
                active_sessions,
                notified_clients,
                all_acked,
                remaining_clients,
            } => {
                assert!(!applied);
                assert_eq!(active_sessions, 2);
                assert_eq!(notified_clients, 3);
                assert!(!all_acked);
                assert_eq!(remaining_clients, vec!["id-7", "id-8"]);
            }
            other => panic!("expected Coordinated, got {other:?}"),
        }
    }

    /// Missing/garbage fields degrade to safe defaults rather than panicking.
    #[test]
    fn coordinated_deploy_result_defaults_on_missing_fields() {
        let result = coordinated_deploy_result(&json!({}));
        assert_eq!(
            result,
            AgentDeployResult::Coordinated {
                applied: false,
                active_sessions: 0,
                notified_clients: 0,
                all_acked: false,
                remaining_clients: vec![],
            }
        );
    }

    /// A transport drop right after dispatch is the agent swapping + re-execing,
    /// not a failure — the coordinated deploy reports it as applied success.
    #[test]
    fn expected_apply_disconnect_recognizes_transport_drops() {
        for msg in [
            "Connection reset by peer",
            "agent disconnected",
            "channel closed",
            "request timeout",
            "unexpected EOF",
            "not connected",
            "broken pipe",
        ] {
            assert!(
                is_expected_apply_disconnect(msg),
                "{msg:?} should be an expected apply disconnect"
            );
        }
    }

    /// A genuine RPC/application error must NOT be masked as success.
    #[test]
    fn expected_apply_disconnect_rejects_real_errors() {
        for msg in [
            "binary not found: /tmp/termihub-agent-upload",
            "invalid params",
            "permission denied",
        ] {
            assert!(
                !is_expected_apply_disconnect(msg),
                "{msg:?} is a real error and must surface"
            );
        }
    }

    /// The in-process transport sever (#2573) is unreachable unless the test
    /// bridge is enabled — the gate that keeps it out of a production launch.
    ///
    /// With the gate closed the sever short-circuits to `Err` and `do_sever` (the
    /// closure that would reach the manager's live I/O task) is **never invoked** —
    /// proven by a closure that panics if called. With it open the closure runs and
    /// its result is passed through verbatim. Together these prove the gate governs
    /// reachability, not merely the return value.
    #[cfg(feature = "test-bridge")]
    #[test]
    fn sever_transport_is_gated_on_the_test_bridge() {
        // Gate closed → refuses without ever running the sever closure. After the
        // Phase-2 retype the refusal is a typed `TerminalError::InternalError`
        // (`internal_error` code) whose message keeps the original wording.
        let closed = sever_transport_gated(false, "agent-x", || {
            panic!("the sever closure must not run when the test bridge is off");
        });
        let err = closed.expect_err("with the test bridge off the sever must be refused");
        assert!(matches!(err, TerminalError::InternalError(_)));
        assert_eq!(
            err.code(),
            crate::utils::errors::IpcErrorCode::InternalError
        );
        assert_eq!(
            err.to_string(),
            "Internal error: test_sever_agent_transport is a test-bridge-only hook"
        );

        // Gate open → the closure runs and its result passes through unchanged.
        assert!(
            sever_transport_gated(true, "agent-x", || true).expect("gate open"),
            "gate open + a live agent severed reports true"
        );
        assert!(
            !sever_transport_gated(true, "agent-x", || false).expect("gate open"),
            "gate open + no such agent reports false"
        );
    }

    // ── Typed error envelope ────────────────────────────────────────
    //
    // The agent commands now return `TerminalError` (the structured
    // `{code,message,details}` envelope, #3168) instead of `String`. Most simply
    // stop flattening the `TerminalError` the `AgentRpcClient` trait / deploy
    // helpers already return; these guard the two failures that were *not* already
    // typed — the `spawn_blocking` `JoinError` and the "agent not connected"
    // lookup miss — locking their message text and machine code.

    /// A blocked `spawn_blocking` join (task panicked/cancelled) funnels into
    /// `TerminalError::InternalError`, preserving the raw join text under the
    /// typed `Internal error:` prefix and the `internal_error` machine code.
    #[test]
    fn blocking_join_error_maps_to_internal_error_preserving_text() {
        let err = blocking_join_error("task panicked: boom");
        assert!(matches!(err, TerminalError::InternalError(_)));
        assert_eq!(
            err.code(),
            crate::utils::errors::IpcErrorCode::InternalError
        );

        let value: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&err).expect("serialize"))
                .expect("valid JSON envelope");
        assert_eq!(value["code"], "internal_error");
        assert_eq!(value["message"], "Internal error: task panicked: boom");
        assert!(value["details"].is_null());
    }
}
