//! Backend-agnostic, pure file-transfer machinery (issue #1336).
//!
//! This module holds the *brains* of the transfer queue — the pieces that carry
//! no I/O, no async, and no dependency on the desktop app (Tauri, `AppHandle`,
//! event emission, or on-disk persistence). Keeping them here lets both the
//! desktop backend and the remote agent (agent-hosted transfers, #3242) reuse
//! one authoritative implementation instead of forking it:
//!
//! - [`state`] — the pure `Queued/Active/Paused/Completed/Failed/Cancelled`
//!   state machine (every transition, valid and invalid, unit-tested).
//! - [`scheduler`] — pure per-session FIFO slot accounting (`max_concurrent`).
//! - [`retry`] — pure exponential backoff schedule, `REST` resume-offset math,
//!   and a deterministic throughput/ETA meter.
//! - [`progress`] — the backend-agnostic progress model: `TransferDirection`,
//!   `TransferPhase`, the `transfer-progress` payload (`TransferProgress`), the
//!   injected [`progress::ProgressSink`] callback, and the shared copy-loop
//!   tuning constants.
//! - [`registry`] — the in-memory registry of in-flight transfers
//!   (`TransferHandle`/`TransferRegistry`/`TransferSnapshot`): the queue /
//!   concurrency / pause / resume / retry control state.
//!
//! The desktop side (`src-tauri`) keeps its command handlers, Tauri event
//! emission, projection wiring, and durable persistence, injecting those
//! side-effects around this pure core. The chunked-copy byte primitive lives in
//! the sibling [`crate::files::copy`] module.

pub mod failure;
pub mod progress;
pub mod registry;
pub mod retry;
pub mod scheduler;
pub mod state;

// The transport-specific transfer executors. Each drives the
// pure queue machinery above around one backend's streaming primitive, so both
// the desktop backend and the remote agent reuse one implementation. Gated on
// the backend feature they depend on: `ftp` (`crate::backends::ftp`) and `ssh`
// (`crate::backends::ssh`); the local-disk executor on `local-transfer`. The
// public executors return `()` — no error escapes.
// Shared attempt orchestration for the offset-resuming executors.
#[cfg(any(
    feature = "ssh",
    feature = "docker",
    feature = "local-transfer",
    feature = "ftp"
))]
mod attempt;
#[cfg(feature = "docker")]
pub mod docker;
#[cfg(feature = "ftp")]
pub mod ftp;
#[cfg(feature = "local-transfer")]
pub mod local;
#[cfg(feature = "local-transfer")]
pub mod local_folder;
// The permission bits a created file carries from its source (#7727).
#[cfg(any(
    feature = "ssh",
    feature = "docker",
    feature = "local-transfer",
    feature = "ftp"
))]
pub(crate) mod mode;
// Chunked transfers over offset-addressed slices — agent-hosted sessions (#3587).
#[cfg(feature = "local-transfer")]
pub mod ranged;
// Remote→remote copies between SFTP and/or Docker sessions (#3586).
#[cfg(any(feature = "ssh", feature = "docker"))]
pub mod remote_copy;
#[cfg(feature = "ssh")]
pub mod sftp;

pub use failure::{AttemptFailure, TransferFailure, TransferSide};
pub use progress::{
    ProgressSink, TransferDirection, TransferPhase, TransferProgress, CHUNK_SIZE, PROGRESS_THROTTLE,
};
pub use registry::{TransferHandle, TransferRegistry, TransferSnapshot};
pub use retry::{
    backoff_delay, decide_resume, resume_offset, ResumeDecision, SourceFingerprint,
    ThroughputMeter, BASE_BACKOFF,
};
pub use scheduler::{Admission, SessionScheduler, DEFAULT_MAX_CONCURRENT};
pub use state::{InvalidTransition, TransferEvent, TransferState, TransferStateTag, MAX_RETRIES};

// A new file carries its source's permission bits (#7727).
#[cfg(all(
    test,
    unix,
    feature = "ssh",
    feature = "docker",
    feature = "local-transfer"
))]
mod mode_tests;
