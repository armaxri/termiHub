//! The authoritative, shared transfer-queue state behind the `transfers`
//! projection region (#2229, #2139 / #2153).
//!
//! Models the Transfer Queue panel slice the frontend currently drives in
//! `appStore` (`transferQueue: Record<transferId, TransferEntry>` plus the
//! `transferQueueMinimized` flag): the per-transfer queue-row lifecycle
//! (`queued → active → completed | failed | cancelled`, plus `paused`), byte
//! progress, derived percent + throughput, error message and retry
//! attempt/max-attempt counters. The [`TransferEntry`] record and the
//! `entry_from_*` folds mirror the frontend `TransferEntry` and the
//! `transferEntryFrom{Seed,Progress,Snapshot}` helpers one-to-one
//! (`app/src/types/transfer.ts`), so the render cut was a pure parity swap.
//!
//! # Scope — the queue *view*, not the transfer engine
//!
//! This store owns only the **queue-panel view**: which transfers the panel shows
//! and each row's derived render state. It deliberately does **not** model the
//! backend transfer engine — the `sftp_download` / `sftp_upload` byte-pump
//! (`app/src-tauri/src/files/transfer`) that produces the `transfer-progress` events —
//! nor the per-window ownership scoping of a transfer (#1951 / #1964), which is
//! frontend presentation. The store learns of a transfer only through the
//! `seed` / `progress` folds (the engine folds progress server-side, #2387).
//!
//! # Shared — Open Design Decision #4 / #6
//!
//! A transfer runs backend-side; its progress/state is a property of the
//! transfer, not of a viewing client, so two clients watching the same queue see
//! the same row (like SSH tunnels, session-lifecycle and system-monitors). The
//! store therefore keeps a single map and projects one shared `transfers` region.
//!
//! # Authoritative — drives the live UI (#2229)
//!
//! The stateless-UI inversion is complete (#2283): this store is authoritative.
//! The live UI subscribes to and renders the region and dispatches `transfer.*`
//! intents; the former `appStore` transfer reducers were removed.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// Direction of a transfer, mirroring the frontend `TransferDirection`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum TransferDirection {
    Download,
    Upload,
}

/// The connection-type-agnostic state space of a queued transfer, mirroring the
/// frontend `TransferQueueState` (#1336).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum TransferQueueState {
    Queued,
    Active,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

/// Which end of a failed transfer refused (#9130): this computer, or the far
/// end (server, container, agent host). Mirrors the engine's `TransferSide`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum TransferSide {
    Local,
    Remote,
}

/// The legacy `transfer-progress` lifecycle phase (#1245), mapped to a
/// [`TransferQueueState`] for events that predate the #1336 `state` field.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum TransferPhase {
    Transferring,
    Done,
    Cancelled,
    Error,
}

impl TransferPhase {
    /// Mirror of the frontend `stateFromPhase`.
    fn to_state(self) -> TransferQueueState {
        match self {
            TransferPhase::Transferring => TransferQueueState::Active,
            TransferPhase::Done => TransferQueueState::Completed,
            TransferPhase::Cancelled => TransferQueueState::Cancelled,
            TransferPhase::Error => TransferQueueState::Failed,
        }
    }
}

/// The folder copy a transfer belongs to (#9133). A folder upload, download or
/// paste copies its tree file by file, one transfer per file; every one of
/// them carries the same group, so the Transfers panel shows the copy as one
/// folder row with the files beneath it, and summaries count it once.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct TransferGroup {
    /// Stable id of the folder copy, shared by every file transfer it starts.
    pub id: String,
    /// The folder's own name, as the folder row shows it.
    pub name: String,
    /// Where the folder lands: its path at the destination.
    pub destination: String,
    /// How many files the copy plans to copy (#9215), counted by walking the
    /// source before (or while) the first file copies. Absent while the plan
    /// is not known (it failed, or has not finished yet); the folder row then
    /// counts the files started so far.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub total_files: Option<u64>,
    /// The summed size of the planned files in bytes (#9215). Absent like
    /// [`total_files`](Self::total_files).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub total_bytes: Option<u64>,
}

/// A single row in the Transfer Queue panel — the render-ready projection of the
/// frontend `TransferEntry` (#1337). The optional (`?`) frontend fields
/// (`path`/`error`/`attempt`/`maxAttempts`) skip serialization when absent and
/// the always-present `number | null` fields (`totalBytes`/`percent`/
/// `speedBytesPerSec`) serialize as `null`, so the view model matches the
/// frontend JSON exactly and the render cut stays a parity swap.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct TransferEntry {
    /// Stable per-transfer id (the backend `transferId`).
    pub id: String,
    /// Owning SFTP/FTP session id (grouping / cancel-all).
    pub session_id: String,
    /// Upload or download.
    pub direction: TransferDirection,
    /// Display name (file name).
    pub name: String,
    /// Remote path, when the backend supplies one (#1531).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub path: Option<String>,
    /// Where a download lands on this computer, when the app chose it (#5834):
    /// a finished download offers to show this file in the OS file manager.
    /// Absent for uploads and for downloads with no user-visible destination
    /// (a drag-out staging copy). `#[serde(default)]` keeps older rows readable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub local_path: Option<String>,
    /// Derived lifecycle state.
    pub state: TransferQueueState,
    /// Bytes transferred so far.
    #[cfg_attr(test, ts(type = "number"))]
    pub transferred: u64,
    /// Total bytes, or `null` when the size is unknown (indeterminate).
    #[cfg_attr(test, ts(type = "number | null"))]
    pub total_bytes: Option<u64>,
    /// Completion percentage (0–100), or `null` when indeterminate.
    pub percent: Option<u32>,
    /// Smoothed throughput in bytes/sec, or `null` when not moving/unknown.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub speed_bytes_per_sec: Option<u64>,
    /// Estimated whole seconds remaining, or `null` when it
    /// cannot be known: not `active`, unknown total, zero/unknown throughput, or
    /// nothing left. `#[serde(default)]` keeps older persisted rows readable.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub eta_seconds: Option<u64>,
    /// Human-readable error for the `failed` state — or, for a `paused` row, the
    /// reason it cannot continue on its own (a relaunch that needs credentials,
    /// #3876; a session that waits to reconnect, #9131), or, for an `active`
    /// row, the error of the attempt it is retrying (#9131). Absent otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub error: Option<String>,
    /// The typed cause of [`error`](Self::error) (#9130): the `IpcErrorCode`
    /// slug the row words it by (`permission_denied`, `disk_full`, …). Absent
    /// when the cause is unknown or there is no error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, as = "Option<crate::utils::errors::IpcErrorCode>"))]
    pub error_code: Option<String>,
    /// The end that failed, when [`error_code`](Self::error_code) is set and
    /// the engine knows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub error_side: Option<TransferSide>,
    /// Current retry attempt (#1336), when reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub attempt: Option<u32>,
    /// Maximum retry attempts (#1336), when reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub max_attempts: Option<u32>,
    /// The remote destination is written in place (#7299): the server cannot
    /// replace it in one step, so a cancel or a failure may leave it partly
    /// written. Absent when `false`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub in_place: bool,
    /// The folder copy this transfer is one file of (#9133). Absent for a
    /// transfer the user started on its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub group: Option<TransferGroup>,
    /// Wall-clock ms of the last update (throughput-delta seed).
    #[cfg_attr(test, ts(type = "number"))]
    pub updated_at: u64,
}

/// The minimal description of a transfer known at registration time, before any
/// `transfer-progress` event — mirrors the frontend `TransferSeed` (#1632).
#[derive(Deserialize, Clone, Debug)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct TransferSeed {
    pub id: String,
    pub session_id: String,
    pub direction: TransferDirection,
    pub name: String,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub path: Option<String>,
    /// A download's local destination (#5834), see [`TransferEntry::local_path`].
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub local_path: Option<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional, type = "number | null"))]
    pub total_bytes: Option<u64>,
    /// The folder copy the transfer is one file of (#9133), see
    /// [`TransferEntry::group`].
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub group: Option<TransferGroup>,
}

/// Payload of a `transfer-progress` event, mirroring the frontend
/// `TransferProgress`. The #1336 rich fields (`state`/`speed`/`totalBytes`/
/// `attempt`/`maxAttempts`) are preferred when present; otherwise the legacy
/// #1245 fields (`phase`/`total`) drive the fold.
#[derive(Deserialize, Clone, Debug)]
#[cfg_attr(test, derive(PartialEq, ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    pub transfer_id: String,
    pub session_id: String,
    pub direction: TransferDirection,
    pub file_name: String,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub path: Option<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub transferred: u64,
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number"))]
    pub total: u64,
    pub phase: TransferPhase,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub message: Option<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub state: Option<TransferQueueState>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub speed: Option<u64>,
    /// Backend-measured (already EMA-smoothed) seconds remaining (#1336).
    #[serde(default)]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub eta_secs: Option<u64>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub total_bytes: Option<u64>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub attempt: Option<u32>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub max_attempts: Option<u32>,
    /// The remote destination is written in place (#7299); omitted when not.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub in_place: Option<bool>,
    /// The typed cause of a failed attempt (#9130), as an `IpcErrorCode`
    /// slug; omitted when unknown.
    #[serde(default)]
    #[cfg_attr(test, ts(optional, as = "Option<crate::utils::errors::IpcErrorCode>"))]
    pub code: Option<String>,
    /// The end that failed, when `code` is set and the engine knows it.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub side: Option<TransferSide>,
}

impl From<&crate::files::transfer::TransferProgress> for TransferProgress {
    /// Direct conversion from the engine's wire event (#2973).
    ///
    /// Reproduces **exactly** what `serde_json::from_value(serde_json::to_value(p))`
    /// yields — the path the client `transfer.progress` route runs on the same
    /// camelCase payload — without the JSON round-trip:
    ///
    /// - `path` is `skip_serializing_if = "String::is_empty"` on the wire, so an
    ///   empty path is absent and deserializes to `None`; otherwise `Some`.
    /// - `message` / `etaSecs` are `skip_serializing_if = "Option::is_none"`, so
    ///   they pass through unchanged.
    /// - `state` / `speed` / `totalBytes` / `attempt` / `maxAttempts` are always
    ///   serialized by the engine, so they always arrive as `Some` (a `0` speed or
    ///   attempt included — the fold, not the conversion, treats `0` specially).
    /// - the lowercase enum tags map variant-for-variant.
    ///
    /// Locked by the table parity test in `progress_parity_tests.rs`, which keeps
    /// the old round-trip as its oracle.
    fn from(p: &crate::files::transfer::TransferProgress) -> Self {
        use crate::files::transfer::state::TransferStateTag as Tag;
        use crate::files::transfer::{
            TransferDirection as WireDirection, TransferPhase as WirePhase,
        };
        Self {
            transfer_id: p.transfer_id.clone(),
            session_id: p.session_id.clone(),
            direction: match p.direction {
                WireDirection::Download => TransferDirection::Download,
                WireDirection::Upload => TransferDirection::Upload,
            },
            file_name: p.file_name.clone(),
            path: (!p.path.is_empty()).then(|| p.path.clone()),
            transferred: p.transferred,
            total: p.total,
            phase: match p.phase {
                WirePhase::Transferring => TransferPhase::Transferring,
                WirePhase::Done => TransferPhase::Done,
                WirePhase::Cancelled => TransferPhase::Cancelled,
                WirePhase::Error => TransferPhase::Error,
            },
            message: p.message.clone(),
            state: Some(match p.state {
                Tag::Queued => TransferQueueState::Queued,
                Tag::Active => TransferQueueState::Active,
                Tag::Paused => TransferQueueState::Paused,
                Tag::Completed => TransferQueueState::Completed,
                Tag::Failed => TransferQueueState::Failed,
                Tag::Cancelled => TransferQueueState::Cancelled,
            }),
            speed: Some(p.speed),
            eta_secs: p.eta_secs,
            total_bytes: Some(p.total_bytes),
            attempt: Some(p.attempt),
            max_attempts: Some(p.max_attempts),
            // Skipped on the wire when `false`.
            in_place: p.in_place.then_some(true),
            code: p.code.map(str::to_string),
            side: p.side.map(|side| match side {
                crate::files::transfer::TransferSide::Local => TransferSide::Local,
                crate::files::transfer::TransferSide::Remote => TransferSide::Remote,
            }),
        }
    }
}

/// Time constant (ms) of the time-weighted EMA applied to the delta-derived
/// throughput fallback — mirror of `RATE_TAU_MS` in
/// `app/src/utils/byteRate.ts`. A burst of events milliseconds apart barely moves
/// the estimate; a long stall pulls it down proportionally.
const RATE_TAU_MS: f64 = 3000.0;

/// EMA weight blending a fresh ETA sample with the previous row's ETA — mirror
/// of `ETA_SMOOTHING_ALPHA` in `app/src/types/transfer.ts`.
const ETA_SMOOTHING_ALPHA: f64 = 0.4;

/// Blend one interval's instantaneous throughput into `prev_rate` with a
/// time-weighted EMA (`alpha = 1 - exp(-Δt/τ)`), mirroring `blendRate` in
/// `app/src/utils/byteRate.ts`. Seeds with the instantaneous rate when there is no
/// previous rate; returns `prev_rate` for a non-positive interval.
fn blend_rate(prev_rate: Option<u64>, delta_bytes: u64, delta_ms: u64) -> Option<u64> {
    if delta_ms == 0 {
        return prev_rate;
    }
    let instant = delta_bytes as f64 / delta_ms as f64 * 1000.0;
    let blended = match prev_rate {
        None => instant,
        Some(prev) => {
            let alpha = 1.0 - (-(delta_ms as f64) / RATE_TAU_MS).exp();
            alpha * instant + (1.0 - alpha) * prev as f64
        }
    };
    Some(blended.round() as u64)
}

/// Estimate whole seconds remaining (mirror of `computeEtaSeconds` in
/// `app/src/types/transfer.ts`): `None` unless `active`; a backend ETA `> 0` wins;
/// otherwise `remaining / speed`, EMA-smoothed against `prev_eta`, clamped to at
/// least one second while bytes remain.
fn derive_eta(
    state: TransferQueueState,
    transferred: u64,
    total_bytes: Option<u64>,
    speed: Option<u64>,
    backend_eta: Option<u64>,
    prev_eta: Option<u64>,
) -> Option<u64> {
    if state != TransferQueueState::Active {
        return None;
    }
    if let Some(eta) = backend_eta.filter(|&e| e > 0) {
        return Some(eta.max(1));
    }
    let total = total_bytes.filter(|&t| t > 0)?;
    let speed = speed.filter(|&s| s > 0)?;
    let remaining = total.checked_sub(transferred).filter(|&r| r > 0)?;
    let raw = remaining as f64 / speed as f64;
    let smoothed = match prev_eta.filter(|&e| e > 0) {
        Some(prev) => ETA_SMOOTHING_ALPHA * raw + (1.0 - ETA_SMOOTHING_ALPHA) * prev as f64,
        None => raw,
    };
    Some((smoothed.round() as u64).max(1))
}

/// Normalize a raw total (`0` = indeterminate) to `Some(total)` / `None`.
fn total_or_none(total: u64) -> Option<u64> {
    if total > 0 {
        Some(total)
    } else {
        None
    }
}

/// Derive the render percent (mirror of the frontend `percent` derivation):
/// `100` when completed, else the clamped ratio when the total is known, else
/// `None`.
fn derive_percent(
    state: TransferQueueState,
    transferred: u64,
    total_bytes: Option<u64>,
) -> Option<u32> {
    if state == TransferQueueState::Completed {
        return Some(100);
    }
    match total_bytes {
        Some(total) if total > 0 => {
            let ratio = (transferred as f64 / total as f64) * 100.0;
            Some(ratio.round().clamp(0.0, 100.0) as u32)
        }
        _ => None,
    }
}

impl TransferEntry {
    /// Build a `queued` entry from a [`TransferSeed`] — the pre-event
    /// registration seed (mirror of `transferEntryFromSeed`). Progress/throughput
    /// are unknown until the first event folds over the row.
    fn from_seed(seed: &TransferSeed, now: u64) -> Self {
        Self {
            id: seed.id.clone(),
            session_id: seed.session_id.clone(),
            direction: seed.direction,
            name: seed.name.clone(),
            path: seed.path.clone(),
            local_path: seed.local_path.clone(),
            state: TransferQueueState::Queued,
            transferred: 0,
            total_bytes: seed.total_bytes.filter(|&t| t > 0),
            percent: None,
            speed_bytes_per_sec: None,
            eta_seconds: None,
            error: None,
            error_code: None,
            error_side: None,
            attempt: None,
            max_attempts: None,
            in_place: false,
            group: seed.group.clone(),
            updated_at: now,
        }
    }

    /// Fold a `transfer-progress` event into an entry, deriving state, percent and
    /// throughput (mirror of `transferEntryFromProgress`). `prev` seeds the
    /// throughput delta and preserves fields the event omits.
    fn from_progress(progress: &TransferProgress, prev: Option<&TransferEntry>, now: u64) -> Self {
        let state = progress.state.unwrap_or_else(|| progress.phase.to_state());
        let total_bytes = total_or_none(progress.total_bytes.unwrap_or(progress.total));
        let percent = derive_percent(state, progress.transferred, total_bytes);
        let speed_bytes_per_sec = Self::derive_speed(progress, prev, now, state);
        // The previous ETA only seeds smoothing while the row stayed `active`, so a
        // resumed or retried transfer starts a fresh estimate.
        let prev_eta = prev
            .filter(|p| p.state == TransferQueueState::Active)
            .and_then(|p| p.eta_seconds);
        let eta_seconds = derive_eta(
            state,
            progress.transferred,
            total_bytes,
            speed_bytes_per_sec,
            progress.eta_secs,
            prev_eta,
        );

        Self {
            id: progress.transfer_id.clone(),
            session_id: progress.session_id.clone(),
            direction: progress.direction,
            name: progress.file_name.clone(),
            path: progress
                .path
                .clone()
                .or_else(|| prev.and_then(|p| p.path.clone())),
            // No event carries it: the seed's destination rides along.
            local_path: prev.and_then(|p| p.local_path.clone()),
            state,
            transferred: progress.transferred,
            total_bytes,
            percent,
            speed_bytes_per_sec,
            eta_seconds,
            error: match state {
                TransferQueueState::Failed => Some(
                    progress
                        .message
                        .clone()
                        .unwrap_or_else(|| "Transfer failed".to_string()),
                ),
                // A paused row's reason, or the error of an attempt that is
                // retried (#9131): the next attempt's progress clears it.
                TransferQueueState::Paused | TransferQueueState::Active => progress.message.clone(),
                _ => None,
            },
            // The cause rides with the error it types (#9130).
            error_code: match state {
                TransferQueueState::Failed
                | TransferQueueState::Paused
                | TransferQueueState::Active => progress.code.clone(),
                _ => None,
            },
            error_side: match state {
                TransferQueueState::Failed
                | TransferQueueState::Paused
                | TransferQueueState::Active => progress.side,
                _ => None,
            },
            attempt: progress.attempt.or_else(|| prev.and_then(|p| p.attempt)),
            max_attempts: progress
                .max_attempts
                .or_else(|| prev.and_then(|p| p.max_attempts)),
            // Every engine event says it; absent means `false`.
            in_place: progress.in_place.unwrap_or(false),
            // No event carries it: the seed's folder copy rides along (#9133).
            group: prev.and_then(|p| p.group.clone()),
            updated_at: now,
        }
    }

    /// Throughput derivation for a progress fold: backend-measured (already
    /// smoothed) speed when supplied, else the byte/time delta against an
    /// `active` `prev` blended into its rate with a time-weighted EMA
    /// ([`blend_rate`]), else `None` — so a pause, resume or retry
    /// (prev not `active`) restarts the estimate (mirror of the frontend
    /// `speedBytesPerSec` branch).
    fn derive_speed(
        progress: &TransferProgress,
        prev: Option<&TransferEntry>,
        now: u64,
        state: TransferQueueState,
    ) -> Option<u64> {
        if state != TransferQueueState::Active {
            return None;
        }
        if let Some(speed) = progress.speed {
            if speed > 0 {
                return Some(speed);
            }
        }
        let prev = prev?;
        if prev.state != TransferQueueState::Active {
            return None;
        }
        match (
            progress.transferred.checked_sub(prev.transferred),
            now.checked_sub(prev.updated_at),
        ) {
            (Some(delta_bytes), Some(delta_ms)) if delta_ms > 0 => {
                blend_rate(prev.speed_bytes_per_sec, delta_bytes, delta_ms)
            }
            _ => prev.speed_bytes_per_sec,
        }
    }
}

/// The private mutable core: the per-transfer queue map plus the panel-minimized
/// flag. One mutex guards it so intents never interleave — the substrate's
/// single-writer contract also holds within the store.
#[derive(Default)]
struct Inner {
    queue: HashMap<String, TransferEntry>,
    minimized: bool,
    /// Keys of `queue` touched since the last [`TransferStore::drain_delta`]
    /// (rollout of #2878). A superset of the actually-changed keys is
    /// always safe: an unchanged key contributes an empty sub-diff and never
    /// reorders the rest. The scalar `minimized` needs no dirty flag — it is a
    /// single O(1) field always carried in the delta, so an unchanged value simply
    /// yields no op.
    dirty_queue: HashSet<String>,
    /// Failed transfers the user removed while their executor still waited
    /// for a Retry (#9135). Removing one cancels it, so its partial is
    /// discarded; the `cancelled` event that cancel ends with must not bring
    /// the row back. Its id leaves the set with that terminal event.
    dismissed: HashSet<String>,
}

/// A serialized description of the region entries touched since the previous
/// [`TransferStore::drain_delta`] — the input to the region's incremental publish
/// (rollout of #2878). Built in O(touched entries), not O(whole
/// region). A `None` value marks a queue row that is now **absent** (removed), so
/// the projection emits a `remove` for it. The `minimized` scalar is always
/// carried (an O(1) field), so a change to it alone still projects.
#[derive(Debug, Default)]
pub struct RegionDelta {
    /// `(transferId, Some(serialized TransferEntry) | None-if-removed)`.
    pub queue: Vec<(String, Option<Value>)>,
    /// The current panel-minimized flag.
    pub minimized: bool,
}

/// The transfer-queue authority. Owns one [`TransferEntry`] per transfer,
/// keyed by `transferId`, plus the panel-minimized flag. The single shared
/// `transfers` region projects this state.
#[derive(Default)]
pub struct TransferStore {
    inner: Mutex<Inner>,
}

impl TransferStore {
    /// A store with an empty queue.
    pub fn new() -> Self {
        Self::default()
    }

    /// The render-ready view model for the whole region:
    /// `{ "queue": { "<id>": TransferEntry, ... }, "minimized": bool }`.
    ///
    /// Pure with respect to queue state (never mutates), so the projector can
    /// safely diff two consecutive snapshots.
    pub fn snapshot(&self) -> Value {
        snapshot_of(&self.lock())
    }

    /// `transfer.seed` — enqueue a `queued` row from a registration snapshot
    /// (#1632). Idempotent: never overwrites a row an event already advanced
    /// (mirrors `seedTransferQueue`). The window-ownership `releasedTransferSessions`
    /// bookkeeping is frontend presentation and out of scope here.
    ///
    /// A late seed still fills in what only it knows. A small download can
    /// finish before the frontend's seed arrives: its events create the row,
    /// and none of them carries the local destination, so without the late
    /// seed the finished row never offers "Open in File Manager" (#7310).
    pub fn seed(&self, seed: &TransferSeed, now: u64) {
        let mut inner = self.lock();
        if Self::enrich_row(&mut inner, seed) {
            return;
        }
        inner.dirty_queue.insert(seed.id.clone());
        inner
            .queue
            .insert(seed.id.clone(), TransferEntry::from_seed(seed, now));
    }

    /// The part of `transfer.seed` that is safe for a transfer the engine no
    /// longer runs: fill in what only the seed knows (a download's local
    /// destination, the remote path) on a row the events already made, and
    /// never insert a row. A small download can finish before its seed lands,
    /// and the late seed must still give the finished row its "Open in File
    /// Manager" target (#7310) without resurrecting a removed row (#4387).
    pub fn enrich(&self, seed: &TransferSeed) {
        let mut inner = self.lock();
        Self::enrich_row(&mut inner, seed);
    }

    /// Fill the empty seed-only fields of the existing row `seed.id` (the
    /// local destination, the remote path, the folder copy). Returns
    /// whether the row exists.
    fn enrich_row(inner: &mut Inner, seed: &TransferSeed) -> bool {
        let Some(existing) = inner.queue.get_mut(&seed.id) else {
            return false;
        };
        let mut changed = false;
        if existing.local_path.is_none() && seed.local_path.is_some() {
            existing.local_path = seed.local_path.clone();
            changed = true;
        }
        if existing.path.is_none() && seed.path.is_some() {
            existing.path = seed.path.clone();
            changed = true;
        }
        if existing.group.is_none() && seed.group.is_some() {
            existing.group = seed.group.clone();
            changed = true;
        }
        if changed {
            inner.dirty_queue.insert(seed.id.clone());
        }
        true
    }

    /// `transfer.progress` — fold a `transfer-progress` event into the queue,
    /// upserting the row and retaining terminal rows (mirrors
    /// `applyTransferProgressToQueue`). The window-ownership scoping (#1951 /
    /// #1964) is frontend presentation and out of scope.
    pub fn progress(&self, progress: &TransferProgress, now: u64) {
        let mut inner = self.lock();
        if inner.dismissed.contains(&progress.transfer_id) {
            // A removed failed row stays removed (#9135); its last event
            // closes the tombstone.
            let state = progress.state.unwrap_or_else(|| progress.phase.to_state());
            if is_finished(state) {
                inner.dismissed.remove(&progress.transfer_id);
            }
            return;
        }
        let prev = inner.queue.get(&progress.transfer_id).cloned();
        let entry = TransferEntry::from_progress(progress, prev.as_ref(), now);
        inner.dirty_queue.insert(entry.id.clone());
        inner.queue.insert(entry.id.clone(), entry);
    }

    /// `transfer.remove` — drop one queue row (mirrors `removeTransfer`).
    /// Idempotent.
    pub fn remove(&self, id: &str) {
        let mut inner = self.lock();
        inner.dirty_queue.insert(id.to_string());
        inner.queue.remove(id);
    }

    /// `transfer.clearCompleted` — drop every `completed` row, retaining
    /// failed/cancelled ones (mirrors `clearCompleted`).
    pub fn clear_completed(&self) {
        let mut inner = self.lock();
        // Mark the rows this removes dirty so the incremental publish emits their
        // `remove` ops (only the completed keys change — O(change), not O(queue)).
        let removed: Vec<String> = inner
            .queue
            .iter()
            .filter(|(_, e)| e.state == TransferQueueState::Completed)
            .map(|(id, _)| id.clone())
            .collect();
        inner.dirty_queue.extend(removed);
        inner
            .queue
            .retain(|_, e| e.state != TransferQueueState::Completed);
    }

    /// `transfer.clearFinished` — drop every finished row: completed, failed
    /// and cancelled (#8312), keeping the queued, active and paused ones.
    /// Returns the ids it dropped, so the caller can prune them from the
    /// durable queue as `transfer.remove` does.
    pub fn clear_finished(&self) -> Vec<String> {
        let mut inner = self.lock();
        let removed: Vec<String> = inner
            .queue
            .iter()
            .filter(|(_, e)| is_finished(e.state))
            .map(|(id, _)| id.clone())
            .collect();
        inner.dirty_queue.extend(removed.iter().cloned());
        inner.queue.retain(|_, e| !is_finished(e.state));
        removed
    }

    /// The ids among `ids` whose row has `failed` (#9135): the rows whose
    /// executor still waits for a Retry and keeps what it wrote for it.
    pub fn failed_among(&self, ids: &[String]) -> Vec<String> {
        let inner = self.lock();
        ids.iter()
            .filter(|id| {
                inner
                    .queue
                    .get(*id)
                    .is_some_and(|e| e.state == TransferQueueState::Failed)
            })
            .cloned()
            .collect()
    }

    /// The ids of every `failed` row (#9135), the ones `clear_finished`
    /// drops along with their kept partials.
    pub fn failed_ids(&self) -> Vec<String> {
        self.lock()
            .queue
            .values()
            .filter(|e| e.state == TransferQueueState::Failed)
            .map(|e| e.id.clone())
            .collect()
    }

    /// Ignore every later event of the transfer `id` until its terminal one
    /// (#9135): its row is removed and its executor cancelled, and the
    /// `cancelled` event that ends it must not bring the row back.
    pub fn dismiss(&self, id: &str) {
        self.lock().dismissed.insert(id.to_string());
    }

    /// `transfer.setMinimized` — collapse/expand the panel to its status-bar
    /// indicator (mirrors `setTransferQueueMinimized`).
    pub fn set_minimized(&self, minimized: bool) {
        self.lock().minimized = minimized;
    }

    /// `transfer.replace` — overwrite the whole queue map and minimized flag with
    /// a caller-supplied snapshot. Used by the frontend to keep the shared region a
    /// faithful copy of the transfer-queue slice — the analog of the system-monitor
    /// bridge's `monitor.replace` seed. This store is authoritative (the former
    /// `appStore` reducers were removed, #2283). Idempotent server-side: replacing
    /// with identical content yields no diff.
    pub fn replace(&self, queue: HashMap<String, TransferEntry>, minimized: bool) {
        let mut inner = self.lock();
        // Mark every key that could differ dirty: the old set (removals / changes)
        // and the incoming set (adds / changes). A whole-map replace is
        // the one intrinsically O(region) fold; the reduced diff then equals the
        // whole-region diff exactly.
        let old_keys: Vec<String> = inner.queue.keys().cloned().collect();
        inner.dirty_queue.extend(old_keys);
        inner.dirty_queue.extend(queue.keys().cloned());
        inner.queue = queue;
        inner.minimized = minimized;
    }

    /// Drain the dirty-key set, serializing each touched queue row's current value
    /// (or `None` if it was removed), and read the current minimized flag — the
    /// input to the region's incremental publish (rollout of #2878).
    /// O(number of touched rows).
    ///
    /// Draining and serializing under the single store lock keeps the returned
    /// [`RegionDelta`] a consistent view of the touched entries at one instant. A
    /// serialization failure is treated as absence (matching [`Self::snapshot`],
    /// which likewise omits an entry it cannot serialize), so the region converges
    /// on the same result either way.
    pub fn drain_delta(&self) -> RegionDelta {
        drain_delta_of(&mut self.lock())
    }

    /// [`Self::drain_delta`] plus a whole-region [`Self::snapshot`], both taken
    /// under **one** store lock so no fold can land between them (#3788, the
    /// #3780 pattern). The snapshot is therefore exactly the state the drained
    /// delta brings the region to — the ground truth for the debug
    /// cross-check in [`crate::transfers_projection::projection`]. A fresh
    /// `snapshot()` taken after the drain would also contain any fold that raced
    /// in afterwards (still dirty, published next), failing the check spuriously.
    pub fn drain_delta_with_snapshot(&self) -> (RegionDelta, Value) {
        let mut inner = self.lock();
        let delta = drain_delta_of(&mut inner);
        (delta, snapshot_of(&inner))
    }

    /// Read one queue row (test / diagnostics helper).
    #[cfg(test)]
    pub fn get(&self, id: &str) -> Option<TransferEntry> {
        self.lock().queue.get(id).cloned()
    }

    /// Read the number of queue rows (test / diagnostics helper).
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.lock().queue.len()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // Short critical sections only; a poisoned lock means another thread
        // panicked mid-mutation (a bug) — recover rather than cascade.
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// The whole-region view model of the locked store (see
/// [`TransferStore::snapshot`]).
fn snapshot_of(inner: &Inner) -> Value {
    let mut queue = Map::with_capacity(inner.queue.len());
    for (id, entry) in &inner.queue {
        if let Ok(value) = serde_json::to_value(entry) {
            queue.insert(id.clone(), value);
        }
    }
    json!({ "queue": Value::Object(queue), "minimized": inner.minimized })
}

/// Drain the locked store's dirty set into a [`RegionDelta`] (see
/// [`TransferStore::drain_delta`]).
fn drain_delta_of(inner: &mut Inner) -> RegionDelta {
    let keys: Vec<String> = inner.dirty_queue.drain().collect();
    let minimized = inner.minimized;
    let queue = keys
        .into_iter()
        .map(|id| {
            let value = inner
                .queue
                .get(&id)
                .and_then(|entry| serde_json::to_value(entry).ok());
            (id, value)
        })
        .collect();
    RegionDelta { queue, minimized }
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "progress_parity_tests.rs"]
mod progress_parity_tests;

/// Whether a row's transfer is over: completed, failed or cancelled.
fn is_finished(state: TransferQueueState) -> bool {
    matches!(
        state,
        TransferQueueState::Completed | TransferQueueState::Failed | TransferQueueState::Cancelled
    )
}
