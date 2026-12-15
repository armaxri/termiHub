//! Announce recovery warnings produced after startup (#7336).
//!
//! Startup's own warnings are fetched by the frontend when it loads
//! (`get_recovery_warnings`). A store can also be found corrupt and recovered
//! *later*: the connection manager reloads `connections.json` from disk before
//! every read and mutation, and another instance or a sync tool may have
//! damaged it meanwhile. The manager keeps that warning (#7319), but the
//! frontend had no reason to ask for it — it fetched warnings only at startup
//! and after a credential-store unlock — so connections could be gone from the
//! list with no message on screen.
//!
//! This registers the manager's recovery listener and turns it into
//! [`RECOVERY_WARNINGS_AVAILABLE_EVENT`]. The event carries no payload: a
//! window that hears it calls `get_recovery_warnings`, which drains the
//! warnings, so they are shown once whichever window asks first.

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::connection::manager::ConnectionManager;

/// Event telling every window that recovery warnings wait to be fetched with
/// `get_recovery_warnings`. No payload.
pub const RECOVERY_WARNINGS_AVAILABLE_EVENT: &str = "recovery-warnings-available";

/// Register the [`ConnectionManager`] recovery listener. Call once, after the
/// connection manager is managed; without one this is a no-op.
pub(crate) fn announce_late_recovery_warnings<R: Runtime>(app: &AppHandle<R>) {
    let Some(connections) = app.try_state::<ConnectionManager>() else {
        return;
    };
    let handle = app.clone();
    connections.set_recovery_listener(Arc::new(move || {
        if let Err(e) = handle.emit(RECOVERY_WARNINGS_AVAILABLE_EVENT, ()) {
            tracing::warn!("Failed to announce late recovery warnings: {e}");
        }
    }));
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use tauri::Listener;

    use super::*;
    use crate::credential::null::NullStore;

    /// A store recovered by a reload after startup is announced to the
    /// windows at once, and the warning is there for the fetch that follows.
    #[test]
    fn a_store_recovered_after_startup_is_announced() {
        let dir = tempfile::tempdir().unwrap();
        let app = tauri::test::mock_app();
        app.manage(ConnectionManager::new_for_test(dir.path(), Arc::new(NullStore)).unwrap());
        let announced = Arc::new(AtomicUsize::new(0));
        let counter = announced.clone();
        app.listen_any(RECOVERY_WARNINGS_AVAILABLE_EVENT, move |_| {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        announce_late_recovery_warnings(app.handle());
        let manager = app.state::<ConnectionManager>();

        // A clean reload announces nothing.
        manager.get_all().unwrap();
        assert_eq!(announced.load(Ordering::SeqCst), 0);

        std::fs::write(dir.path().join("connections.json"), "not json {{{").unwrap();
        manager.get_all().unwrap();

        assert_eq!(announced.load(Ordering::SeqCst), 1, "announced once");
        let warnings = manager.take_recovery_warnings();
        assert_eq!(warnings.len(), 1, "got: {warnings:?}");
        assert_eq!(warnings[0].file_name, "connections.json");
    }

    /// Without a connection manager (a headless app) registering is a no-op.
    #[test]
    fn registering_without_a_connection_manager_does_nothing() {
        let app = tauri::test::mock_app();
        announce_late_recovery_warnings(app.handle());
    }
}
