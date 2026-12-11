//! Shared local-IPC transport and NDJSON framing (#1386).
//!
//! Consolidates the cross-platform local-socket / named-pipe transport plus
//! newline-delimited-JSON framing that was previously duplicated between the
//! desktop spawn IPC (`src-tauri/src/spawn`) and the agent daemon/JSON-RPC
//! transports.
//!
//! - [`local_socket`] — a protocol-agnostic Unix-domain-socket / named-pipe
//!   transport: [`LocalSocketListener`] (bind/accept) plus a fail-fast
//!   [`connect`]. It moves opaque byte streams and imposes no framing. Optional
//!   policies layer on additively: [`connect_with_retry`] for a bounded retry
//!   loop, and [`ListenerOptions`] (a [`ListenerSecurity`] hardening policy plus
//!   a [`StaleReclaim`] policy) for security-hardened, self-reclaiming
//!   listeners such as the agent session daemon.
//! - `runtime_dir` (unix) — the per-user directory the agent binds its
//!   endpoints in, with no shared parent another user can squat (#7298).
//! - [`ndjson`] — newline-delimited-JSON line read/write helpers layered on top
//!   of any async reader/writer.

pub mod local_socket;
pub mod ndjson;
#[cfg(unix)]
pub mod runtime_dir;

/// Current-user SID string (windows) — scopes a machine-global pipe name by the
/// real user identity rather than a spoofable env var (AGT-020).
#[cfg(windows)]
pub use local_socket::current_user_sid_string;
/// Fail-closed private-directory helper (unix) — creates and verifies a
/// user-owned `0o700` IPC directory, refusing a squatted/symlinked one (AGT-020).
#[cfg(unix)]
pub use local_socket::ensure_private_dir;
pub use local_socket::{
    connect, connect_with_retry, BoxedReader, BoxedWriter, ListenerOptions, ListenerSecurity,
    LocalSocketListener, StaleReclaim,
};
pub use ndjson::{
    read_line, read_line_resumable, write_line, LineError, LineOutcome, LineSplitter,
};
