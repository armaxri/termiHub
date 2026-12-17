//! Agents projection: the shared `agents` region and the `agent.*` intents
//! (#2226, part of #2139).
//!
//! Exposes the authoritative [`AgentsStore`] as one versioned, multi-subscriber
//! projection region and turns the agent transitions the frontend currently
//! drives into [`Intent`]s — mirroring the SSH-tunnels pilot
//! ([`crate::tunnel::projection`]) and the system-monitor region
//! ([`crate::system_monitor_projection::projection`]).
//!
//! # The `agents` region
//!
//! **Shared** (Open Design Decision #4: infrastructure domains are shared). An
//! agent's connection/session status is a property of the agent, not of a viewing
//! client; agent definitions and folders are shared, persisted config. The view
//! model:
//!
//! ```json
//! {
//!   "agents": [ AgentEntry, … ],
//!   "sessions": { "<agentId>": [ AgentSession ] },
//!   "definitions": { "<agentId>": [ AgentDefinition ] },
//!   "folders": { "<agentId>": [ AgentFolder ] }
//! }
//! ```
//!
//! # Intents
//!
//! | kind                      | payload                                   | effect                               |
//! | ------------------------- | ----------------------------------------- | ------------------------------------ |
//! | `agent.add`               | `{ id, name, config?, agentSettings? }`   | append a fresh disconnected agent    |
//! | `agent.update`            | `{ id, name, config?, agentSettings? }`   | update persisted fields              |
//! | `agent.applySettings`     | `{ id, agentSettings }`                    | update just the settings             |
//! | `agent.remove`            | `{ id }`                                    | drop the agent + its sub-state       |
//! | `agent.reorder`           | `{ oldIndex, newIndex }`                    | move the agent in the list           |
//! | `agent.toggleExpanded`    | `{ id }`                                    | flip sidebar expansion               |
//! | `agent.status`            | `{ id, state, error? }`                     | set connection state (single writer) |
//! | `agent.setCapabilities`   | `{ id, capabilities }`                      | record negotiated capabilities       |
//! | `agent.disconnect`        | `{ id }`                                     | force disconnected + clear live      |
//! | `agent.refresh`           | `{ id, sessions, definitions, folders }`    | replace live/saved sub-state         |
//! | `agent.clearSessions`     | `{ id }`                                     | empty the live-session list          |
//! | `agent.saveDefinition`    | `{ id, definition }`                        | upsert a saved definition            |
//! | `agent.updateDefinition`  | `{ id, definition }`                        | replace a definition by id           |
//! | `agent.deleteDefinition`  | `{ id, definitionId }`                       | remove a definition                  |
//! | `agent.createFolder`      | `{ id, folder }`                             | append a folder                      |
//! | `agent.updateFolder`      | `{ id, folder }`                             | replace a folder by id               |
//! | `agent.deleteFolder`      | `{ id, folderId }`                           | remove a folder + reparent defs      |
//! | `agent.replace`           | `{ agents, sessions, definitions, folders }` | overwrite the whole slice (mirror)   |
//!
//! # Authoritative
//!
//! Registered, fully served, and driving the live UI: the frontend subscribes to
//! `agents` and dispatches `agent.*` (the former `appStore` agents reducers were
//! removed, #2283). Per the substrate contract the result of an intent is never
//! returned inline — it always arrives as a projection diff on the `agents`
//! region.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::agents_projection::delta::apply_agents_delta;
use crate::agents_projection::store::{
    AgentConnectionState, AgentDefinition, AgentEntry, AgentFolder, AgentSession, AgentsStore,
    SavedAgentSeed,
};
use crate::commands::projection::ProjectionState;
use crate::connection::config::{FavoriteConnectionDetails, SavedRemoteAgent};
use crate::connection::manager::ConnectionManager;
use crate::projection::{
    bad_payload, optional_str, optional_typed, report_perf006_divergence, required_str,
    required_usize, HandlerRegistry, Intent, ProducedRegion, Projector,
};

/// The projection region id for the agents domain (shared, per Open Design
/// Decision #4).
pub const AGENTS_REGION: &str = "agents";

/// Publish the `agents` region from the store, fanning a diff out to every
/// subscriber and returning the advanced region for the intent ack (empty when
/// the view did not change).
///
/// # Incremental publish (#2888)
///
/// The store hands over only what a fold touched ([`AgentsStore::drain_delta`]):
/// the whole ordered `agents` list if it changed, plus the touched agent ids'
/// entries in the keyed `sessions` / `definitions` / `folders` maps. A per-agent
/// definition/folder/session fold therefore costs O(that agent's sub-state)
/// instead of re-serializing and diffing every agent's sub-state. The emitted
/// diff is **byte-identical** to the whole-region diff — see
/// [`crate::agents_projection::delta`] for the proof and the debug cross-check.
///
/// The delta is drained **inside** the region lock (the #3788 / #3780 pattern),
/// so concurrent fold-and-publish threads (the intent dispatcher and the
/// server-side [`fold_agent_transition`] callers) apply their drains in order; a
/// fold landing after our drain stays dirty and is carried by the next publish.
pub fn publish_agents(projector: &Projector, store: &AgentsStore) -> Vec<ProducedRegion> {
    let mut divergence = None;
    let published = projector.publish_delta(AGENTS_REGION, |view| {
        // Debug builds also take the whole-region snapshot atomically with the
        // drain, as the ground truth for the cross-check.
        let (delta, truth) = if cfg!(debug_assertions) {
            let (delta, truth) = store.drain_delta_with_snapshot();
            (delta, Some(truth))
        } else {
            (store.drain_delta(), None)
        };
        #[cfg(test)]
        crate::projection::publish_hook::fire_after_drain();
        let (ops, diverged) = apply_agents_delta(view, &delta, truth.as_ref(), || store.snapshot());
        divergence = diverged;
        ops
    });
    // Reported only after `publish_delta` returned: the (resynced) frame has
    // already been fanned out and the region lock released.
    if let Some(reason) = divergence {
        report_perf006_divergence(AGENTS_REGION, &reason);
    }
    match published {
        Some(version) => vec![ProducedRegion {
            region: AGENTS_REGION.to_string(),
            version,
        }],
        None => Vec::new(),
    }
}

/// Fold an agent transition into the managed [`AgentsStore`] **server-side** and
/// fan the resulting `agents` region diff out to every subscriber (#2388,
/// prerequisite for #2226).
///
/// This is the server-authority counterpart to [`register_agent_intents`]: the
/// same store transitions the frontend currently mirrors via `agent.*` intents
/// are applied here **at the source** — the instant the backend produces the
/// outcome (a connection-state change emitted by the agent manager, or a
/// definition/folder/session CRUD result returned by an agent RPC command) — so
/// the store is fed server-side, with no client round-trip required for it to be
/// correct. It is **additive**: the existing Tauri event emission / RPC return
/// and the client `agent.*` mirror stay in place, and the render-cut seed
/// (`agent.replace` on the frontend) keeps the region a faithful mirror of
/// `appStore`, so this changed no user-facing behavior when added. The
/// now-redundant client re-dispatch was later removed by the #2226 render/mutation
/// inversion (#2283); the store is authoritative and the live UI renders from the
/// region.
///
/// Best-effort and non-fatal: if the store or the projection state is not managed
/// (e.g. a headless unit-test app that never ran `setup()`), the fold is skipped
/// rather than erroring — the client mirror still drives the region. The `apply`
/// closure runs to completion synchronously before the publish, so the store lock
/// is never held across an await. The per-agent transitions are themselves no-ops
/// for an unknown agent id (entry creation stays client-side, carrying the UI
/// fields the backend command does not receive — the analog of the
/// system-monitor bridge's client-owned `monitor.open`).
pub fn fold_agent_transition<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    apply: impl FnOnce(&AgentsStore),
) {
    let Some(store) = app_handle.try_state::<Arc<AgentsStore>>() else {
        return;
    };
    apply(store.inner().as_ref());
    if let Some(projection) = app_handle.try_state::<ProjectionState>() {
        publish_agents(&projection.projector, store.inner().as_ref());
    }
}

/// Serialise one persisted agent into a [`SavedAgentSeed`] — the persisted-only
/// input to [`AgentsStore::reflect_saved_agents`]. The `config` / `agentSettings`
/// blobs are serialised with the same serde attributes the frontend receives from
/// `load_connections_and_folders`, so a server-created entry and the client
/// `agent.add` mirror carry the identical shape (a parity swap for #2226). A
/// serialisation failure (should not happen for these plain structs) degrades the
/// blob to `null` rather than dropping the agent from the list.
fn saved_agent_seed(agent: SavedRemoteAgent) -> SavedAgentSeed {
    SavedAgentSeed {
        id: agent.id,
        name: agent.name,
        description: agent.description,
        favorite_connections: agent.favorite_connections,
        favorite_connection_details: agent.favorite_connection_details,
        unverified_install: agent.unverified_install,
        legacy_service_command: agent.legacy_service_command,
        config: serde_json::to_value(agent.config).unwrap_or(Value::Null),
        agent_settings: serde_json::to_value(agent.agent_settings).unwrap_or(Value::Null),
    }
}

/// Reflect the whole persisted agent list from the [`ConnectionManager`] authority
/// into the managed [`AgentsStore`] **server-side**, making the `agents` region
/// authoritative for **list-membership** — entry creation + list load, the gap
/// #2388 deferred (#2403, prerequisite for #2226).
///
/// This is the list-membership counterpart to [`fold_agent_transition`]: where the
/// per-field #2388 folds (`set_status` / `set_definitions` / …) update an
/// **existing** entry and are a no-op for an unknown id, this feeds the store the
/// full persisted agent set (via [`ConnectionManager::load_unified_view`] +
/// [`AgentsStore::reflect_saved_agents`]) so a newly-added agent's identity enters
/// the region without a client `agent.add`, and a boot / reload reflects the whole
/// persisted list. It is the agents analog of
/// `connections_projection::fold_connections_from_manager` (#2389/#2394) — the
/// difference being that an agent's live status lives only in the store, so
/// `reflect_saved_agents` preserves it for surviving ids rather than replacing the
/// whole slice.
///
/// It is **additive**: the persisted-list authority and the client `agent.*` mirror
/// stay in place, and this changed no user-facing behavior when added; the live UI
/// now renders from the region (#2283). Best-effort and non-fatal: if the store, the
/// connection manager, or the projection state is not managed (e.g. a headless
/// unit-test app that never ran `setup()`), or the disk reload inside
/// `load_unified_view` fails, the fold is skipped rather than erroring.
pub fn fold_agents_from_manager<R: tauri::Runtime>(app_handle: &AppHandle<R>) {
    let Some(manager) = app_handle.try_state::<ConnectionManager>() else {
        return;
    };
    let Ok(view) = manager.load_unified_view() else {
        return;
    };
    let seeds: Vec<SavedAgentSeed> = view.agents.into_iter().map(saved_agent_seed).collect();
    fold_agent_transition(app_handle, |store| store.reflect_saved_agents(seeds));
}

/// Reflect the persisted agent list from the [`ConnectionManager`] into the store
/// **without** a projector publish — the startup-seed counterpart to
/// [`fold_agents_from_manager`] (#2403). Used by `lib.rs::setup()` to seed the
/// `agents` region from the persisted list before the region is registered (the
/// projector is not built yet at that point), so a subscriber attaching before the
/// first `agent.*` intent sees the real agent list rather than an empty baseline —
/// the agents analog of the `connections` startup seed (#2389). A disk-reload
/// failure leaves the store empty rather than erroring.
pub fn seed_agents_from_manager(store: &AgentsStore, manager: &ConnectionManager) {
    if let Ok(view) = manager.load_unified_view() {
        store.reflect_saved_agents(view.agents.into_iter().map(saved_agent_seed).collect());
    }
}

/// The optional `description` string of an `agent.add` / `agent.update`
/// payload (#5770); absent or not a string means none.
fn optional_description(intent: &Intent) -> Option<String> {
    intent
        .payload
        .get("description")
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// The `favoriteConnections` id list of an `agent.add` / `agent.update`
/// payload (#7230). `None` when the key is absent, so a payload that does not
/// carry it leaves the agent's favorites alone; non-string items are skipped.
fn optional_favorites(intent: &Intent) -> Option<Vec<String>> {
    intent
        .payload
        .get("favoriteConnections")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
}

/// The `favoriteConnectionDetails` map of an `agent.add` / `agent.update`
/// payload (#7237). `None` when the key is absent, so a payload that does not
/// carry it leaves the agent's cached looks alone; malformed entries are
/// skipped.
fn optional_favorite_details(
    intent: &Intent,
) -> Option<BTreeMap<String, FavoriteConnectionDetails>> {
    intent
        .payload
        .get("favoriteConnectionDetails")
        .and_then(Value::as_object)
        .map(|items| {
            items
                .iter()
                .filter_map(|(id, value)| {
                    serde_json::from_value(value.clone())
                        .ok()
                        .map(|details| (id.clone(), details))
                })
                .collect()
        })
}

/// Register the `agent.*` intents on a handler registry.
///
/// Each route resolves the managed [`AgentsStore`] lazily (so it rejects
/// gracefully rather than panicking if the store is somehow absent), applies the
/// transition, and publishes the shared region. All transitions are pure/fast
/// in-memory edits, so they run inline on the dispatcher's single writer.
pub fn register_agent_intents(registry: &mut HandlerRegistry, app_handle: AppHandle) {
    let handle = app_handle.clone();
    registry.route("agent.add", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "id")?;
        store.add(
            &id,
            &required_str(intent, "name")?,
            optional_value(intent, "config"),
            optional_value(intent, "agentSettings"),
        );
        store.set_description(&id, optional_description(intent));
        if let Some(favorites) = optional_favorites(intent) {
            store.set_favorite_connections(&id, favorites);
        }
        if let Some(details) = optional_favorite_details(intent) {
            store.set_favorite_connection_details(&id, details);
        }
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.update", move |intent, projector| {
        let store = store_of(&handle)?;
        let id = required_str(intent, "id")?;
        store.update(
            &id,
            &required_str(intent, "name")?,
            optional_value(intent, "config"),
            optional_value(intent, "agentSettings"),
        );
        store.set_description(&id, optional_description(intent));
        if let Some(favorites) = optional_favorites(intent) {
            store.set_favorite_connections(&id, favorites);
        }
        if let Some(details) = optional_favorite_details(intent) {
            store.set_favorite_connection_details(&id, details);
        }
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.applySettings", move |intent, projector| {
        let store = store_of(&handle)?;
        let settings = intent
            .payload
            .get("agentSettings")
            .cloned()
            .ok_or_else(|| bad_payload("missing 'agentSettings'"))?;
        store.apply_settings(&required_str(intent, "id")?, settings);
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.remove", move |intent, projector| {
        let store = store_of(&handle)?;
        store.remove(&required_str(intent, "id")?);
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.reorder", move |intent, projector| {
        let store = store_of(&handle)?;
        store.reorder(
            required_usize(intent, "oldIndex")?,
            required_usize(intent, "newIndex")?,
        );
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.toggleExpanded", move |intent, projector| {
        let store = store_of(&handle)?;
        store.toggle_expanded(&required_str(intent, "id")?);
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.status", move |intent, projector| {
        let store = store_of(&handle)?;
        store.set_status(
            &required_str(intent, "id")?,
            required_state(intent)?,
            optional_str(intent, "error"),
        );
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.setCapabilities", move |intent, projector| {
        let store = store_of(&handle)?;
        let capabilities = intent
            .payload
            .get("capabilities")
            .cloned()
            .ok_or_else(|| bad_payload("missing 'capabilities'"))?;
        store.set_capabilities(&required_str(intent, "id")?, capabilities);
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.disconnect", move |intent, projector| {
        let store = store_of(&handle)?;
        store.disconnect(&required_str(intent, "id")?);
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.refresh", move |intent, projector| {
        let store = store_of(&handle)?;
        store.refresh(
            &required_str(intent, "id")?,
            required_list(intent, "sessions")?,
            required_list(intent, "definitions")?,
            required_list(intent, "folders")?,
        );
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.clearSessions", move |intent, projector| {
        let store = store_of(&handle)?;
        store.clear_sessions(&required_str(intent, "id")?);
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.saveDefinition", move |intent, projector| {
        let store = store_of(&handle)?;
        store.save_definition(&required_str(intent, "id")?, required_definition(intent)?);
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.updateDefinition", move |intent, projector| {
        let store = store_of(&handle)?;
        store.update_definition(&required_str(intent, "id")?, required_definition(intent)?);
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.deleteDefinition", move |intent, projector| {
        let store = store_of(&handle)?;
        store.delete_definition(
            &required_str(intent, "id")?,
            &required_str(intent, "definitionId")?,
        );
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.createFolder", move |intent, projector| {
        let store = store_of(&handle)?;
        store.create_folder(&required_str(intent, "id")?, required_folder(intent)?);
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.updateFolder", move |intent, projector| {
        let store = store_of(&handle)?;
        store.update_folder(&required_str(intent, "id")?, required_folder(intent)?);
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle.clone();
    registry.route("agent.deleteFolder", move |intent, projector| {
        let store = store_of(&handle)?;
        store.delete_folder(
            &required_str(intent, "id")?,
            &required_str(intent, "folderId")?,
        );
        Ok(publish_agents(projector, &store))
    });

    let handle = app_handle;
    registry.route("agent.replace", move |intent, projector| {
        let store = store_of(&handle)?;
        let (agents, sessions, definitions, folders) = required_replace(intent)?;
        store.replace(agents, sessions, definitions, folders);
        Ok(publish_agents(projector, &store))
    });
}

/// Resolve the managed agents store, or a rejectable error if absent.
fn store_of(app_handle: &AppHandle) -> Result<Arc<AgentsStore>, (String, String)> {
    app_handle
        .try_state::<Arc<AgentsStore>>()
        .map(|state| (*state).clone())
        .ok_or_else(|| {
            (
                "unavailable".to_string(),
                "agents store is not initialized".to_string(),
            )
        })
}

/// Extract an optional JSON field; absent → `Value::Null` (an agent added without
/// a config carries a null blob, matching an unset frontend field).
fn optional_value(intent: &Intent, key: &str) -> Value {
    intent.payload.get(key).cloned().unwrap_or(Value::Null)
}

/// Parse the required `state` field as an [`AgentConnectionState`].
fn required_state(intent: &Intent) -> Result<AgentConnectionState, (String, String)> {
    let value = intent
        .payload
        .get("state")
        .ok_or_else(|| bad_payload("missing 'state'"))?;
    serde_json::from_value(value.clone()).map_err(|e| bad_payload(&format!("invalid state: {e}")))
}

/// Parse the required `definition` object as an [`AgentDefinition`].
fn required_definition(intent: &Intent) -> Result<AgentDefinition, (String, String)> {
    let value = intent
        .payload
        .get("definition")
        .ok_or_else(|| bad_payload("missing 'definition'"))?;
    serde_json::from_value(value.clone())
        .map_err(|e| bad_payload(&format!("invalid definition: {e}")))
}

/// Parse the required `folder` object as an [`AgentFolder`].
fn required_folder(intent: &Intent) -> Result<AgentFolder, (String, String)> {
    let value = intent
        .payload
        .get("folder")
        .ok_or_else(|| bad_payload("missing 'folder'"))?;
    serde_json::from_value(value.clone()).map_err(|e| bad_payload(&format!("invalid folder: {e}")))
}

/// Parse a required array field as a typed list (used for `agent.refresh`'s
/// `sessions` / `definitions` / `folders`).
fn required_list<T: serde::de::DeserializeOwned>(
    intent: &Intent,
    key: &str,
) -> Result<Vec<T>, (String, String)> {
    let value = intent
        .payload
        .get(key)
        .ok_or_else(|| bad_payload(&format!("missing '{key}'")))?;
    serde_json::from_value(value.clone()).map_err(|e| bad_payload(&format!("invalid {key}: {e}")))
}

/// Parse an `agent.replace` payload into the whole-slice snapshot the render-cut
/// mirror carries: `{ agents: [AgentEntry], sessions: {…}, definitions: {…},
/// folders: {…} }` — the shape of [`AgentsStore::snapshot`]. Any field absent is
/// treated as empty, so a mirror that clears all agents is expressible.
#[allow(clippy::type_complexity)]
fn required_replace(
    intent: &Intent,
) -> Result<
    (
        Vec<AgentEntry>,
        HashMap<String, Vec<AgentSession>>,
        HashMap<String, Vec<AgentDefinition>>,
        HashMap<String, Vec<AgentFolder>>,
    ),
    (String, String),
> {
    Ok((
        optional_typed(intent, "agents")?,
        optional_typed(intent, "sessions")?,
        optional_typed(intent, "definitions")?,
        optional_typed(intent, "folders")?,
    ))
}

#[cfg(test)]
#[path = "projection_tests.rs"]
mod tests;
