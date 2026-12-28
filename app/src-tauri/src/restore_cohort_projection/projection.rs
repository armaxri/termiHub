//! Restore-cohort projection: the client-scoped `restore-cohort@<clientId>`
//! region and the `restore.*` intents (#2206, part of #2152 / #2139).
//!
//! Exposes the authoritative [`RestoreCohortStore`] to each attached client as
//! its own versioned, multi-subscriber projection region and turns the cohort
//! transitions the frontend currently drives into [`Intent`]s — mirroring the
//! client-scoped `layout` pilot ([`crate::layout::projection`]) and the SSH-tunnels
//! reference registration pattern for the substrate ([`crate::projection`]).
//!
//! # The `restore-cohort@<clientId>` region
//!
//! **Client-scoped** (Open Design Decision #4 / #6: a restore cohort is an
//! orchestration overlay + aggregate feedback owned by the launching client, not
//! shared infrastructure — like `layout`). Each client gets its own region,
//! seeded lazily and mutated via `intent.client_id`. The view model:
//!
//! ```json
//! {
//!   "cohort": { "pending": [tabId], "total": N, "failed": N,
//!               "failedTabIds": [tabId], "toastId": "…"?, "kind": "…", "name": "…"? } | null,
//!   "failedTabIds": [tabId],
//!   "settlement": { "seq": N, "total": N, "restored": N, "failed": N,
//!                   "retryTabIds": [tabId], "toastId": "…"?, "kind": "…", "name": "…"? } | null
//! }
//! ```
//!
//! `kind` is `"restore"` (the default), `"launch"` or `"reconnect"`, and `name`
//! is the workspace a launch opened: the summary is worded from them (#9799).
//!
//! # Intents
//!
//! | kind                  | payload                                                           | effect                                            |
//! | --------------------- | ----------------------------------------------------------------- | ------------------------------------------------- |
//! | `restore.beginCohort` | `{ pendingTabIds: [id], preFailedCount, toastId?, kind?, name? }` | register a restore/launch cohort                  |
//! | `restore.settleTab`   | `{ tabId, outcome: "connected" \| "failed" }`                     | settle one tab; raise the summary when last lands |
//!
//! The bulk "Reconnect failed tabs" retry (#1227) needs no dedicated intent: it
//! is frontend orchestration that reads the projected `failedTabIds`, intersects
//! them with its live terminal tabs, and dispatches a fresh `restore.beginCohort`
//! (which supersedes the prior retry set) before re-driving each reconnect.
//!
//! # Authoritative
//!
//! Registered, fully served, and driving the live UI: the frontend subscribes to
//! `restore-cohort@<clientId>` and dispatches `restore.*` (the former `appStore`
//! cohort reducers were removed, #2283). Per the substrate contract the result of
//! an intent is never returned inline — it always arrives as a projection diff on
//! the client's region.

use std::sync::Arc;

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::projection::{
    optional_str, required_str, HandlerRegistry, Intent, ProducedRegion, Projector,
};
use crate::restore_cohort_projection::store::{
    CohortKind, CohortTags, RestoreCohortStore, TabOutcome,
};

/// The projection region id for a client's restore cohort
/// (`restore-cohort@<clientId>`).
pub fn restore_cohort_region(client_id: &str) -> String {
    format!("restore-cohort@{client_id}")
}

/// Publish a client's `restore-cohort` region from the store, fanning a diff out
/// to every subscriber and returning the advanced region for the intent ack
/// (empty when the view did not change).
pub fn publish_restore_cohort(
    projector: &Projector,
    store: &RestoreCohortStore,
    client_id: &str,
) -> Vec<ProducedRegion> {
    let region = restore_cohort_region(client_id);
    match projector.publish_with(&region, || store.snapshot(client_id)) {
        Some(version) => vec![ProducedRegion { region, version }],
        None => Vec::new(),
    }
}

/// Register the `restore.*` intents on a handler registry.
///
/// Each route resolves the managed [`RestoreCohortStore`] lazily (so it rejects
/// gracefully rather than panicking if the store is somehow absent), mutates the
/// dispatching client's cohort via [`intent.client_id`](Intent::client_id), and
/// publishes that client's region. All transitions are pure/fast map edits, so
/// they run inline on the dispatcher's single writer.
pub fn register_restore_intents(registry: &mut HandlerRegistry, app_handle: AppHandle) {
    let handle = app_handle.clone();
    registry.route("restore.beginCohort", move |intent, projector| {
        let store = store_of(&handle)?;
        let pending = required_str_array(intent, "pendingTabIds")?;
        let pre_failed = optional_usize(intent, "preFailedCount");
        let tags = begin_cohort_tags(intent)?;
        store.begin_cohort(&intent.client_id, &pending, pre_failed, tags);
        Ok(publish_restore_cohort(projector, &store, &intent.client_id))
    });

    let handle = app_handle;
    registry.route("restore.settleTab", move |intent, projector| {
        let store = store_of(&handle)?;
        let tab_id = required_str(intent, "tabId")?;
        let outcome = required_outcome(intent)?;
        store.settle_tab(&intent.client_id, &tab_id, outcome);
        Ok(publish_restore_cohort(projector, &store, &intent.client_id))
    });
}

/// Resolve the managed restore-cohort store, or a rejectable error if absent.
fn store_of(app_handle: &AppHandle) -> Result<Arc<RestoreCohortStore>, (String, String)> {
    app_handle
        .try_state::<Arc<RestoreCohortStore>>()
        .map(|state| (*state).clone())
        .ok_or_else(|| {
            (
                "unavailable".to_string(),
                "restore-cohort store is not initialized".to_string(),
            )
        })
}

/// Parse the presentation tags of a `restore.beginCohort` payload: `toastId`,
/// `kind` (default `"restore"`) and `name`. An unknown `kind` is rejected.
pub(crate) fn begin_cohort_tags(intent: &Intent) -> Result<CohortTags, (String, String)> {
    let kind = match intent.payload.get("kind") {
        None | Some(Value::Null) => CohortKind::default(),
        Some(value) => value.as_str().and_then(CohortKind::parse).ok_or_else(|| {
            (
                "bad_payload".to_string(),
                "invalid 'kind' (expected \"restore\" | \"launch\" | \"reconnect\")".to_string(),
            )
        })?,
    };
    Ok(CohortTags {
        toast_id: optional_str(intent, "toastId"),
        kind,
        name: optional_str(intent, "name"),
    })
}

/// Parse the `outcome` field into a [`TabOutcome`].
fn required_outcome(intent: &Intent) -> Result<TabOutcome, (String, String)> {
    match intent.payload.get("outcome").and_then(Value::as_str) {
        Some("connected") => Ok(TabOutcome::Connected),
        Some("failed") => Ok(TabOutcome::Failed),
        _ => Err((
            "bad_payload".to_string(),
            "missing or invalid 'outcome' (expected \"connected\" | \"failed\")".to_string(),
        )),
    }
}

/// Extract a required array-of-strings field (e.g. `pendingTabIds`).
fn required_str_array(intent: &Intent, key: &str) -> Result<Vec<String>, (String, String)> {
    let arr = intent
        .payload
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| ("bad_payload".to_string(), format!("missing '{key}'")))?;
    arr.iter()
        .map(|v| {
            v.as_str()
                .map(str::to_string)
                .ok_or_else(|| ("bad_payload".to_string(), format!("invalid '{key}' entry")))
        })
        .collect()
}

/// Extract an optional non-negative integer field, defaulting to `0` when absent.
fn optional_usize(intent: &Intent, key: &str) -> usize {
    intent
        .payload
        .get(key)
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(0)
}

#[cfg(test)]
#[path = "projection_tests.rs"]
mod tests;
