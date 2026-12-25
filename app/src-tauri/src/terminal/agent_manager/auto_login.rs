//! Agent-hosted sessions whose auto-login gave up (#8761).
//!
//! A telnet session hosted on an agent runs the same core backend there, so
//! its auto-login can be rejected or time out just like a direct one (#8752).
//! The agent says so with a `connection.autoLoginFailure` notification. The
//! I/O task routes it to the session's [`RemoteProxy`] through a watch channel
//! the proxy registered, which drives its `auto_login_watch` — the same hook a
//! direct telnet session reports through, so the session manager emits the
//! same `auto-login-failure` event and the tab shows the same strip.
//!
//! Like the files-only verdict ([`super::files_only`]), the report can beat
//! the registration, so a report for a session with no route yet is
//! remembered and delivered when the route arrives. The routes live inside
//! [`FilesOnlyRoutes`](super::files_only::FilesOnlyRoutes) and share its
//! per-session lifecycle: dropped with the session, pruned on reconnect.
//!
//! [`RemoteProxy`]: crate::session::remote_proxy::RemoteProxy

use std::collections::{HashMap, HashSet};

use serde_json::Value;
use tokio::sync::watch;
use tracing::{info, warn};

use termihub_core::connection::AutoLoginFailure;
use termihub_core::protocol::methods::{
    ConnectionAutoLoginFailureNotification, CONNECTION_AUTO_LOGIN_FAILURE,
};

/// Bound on remembered reports for sessions with no route (yet), so a
/// misbehaving agent can never grow the map without limit. Far above the
/// agent's own session cap.
const MAX_EARLY_REPORTS: usize = 256;

/// The sender a proxy registers for its session's auto-login report.
pub(crate) type AutoLoginSender = watch::Sender<Option<AutoLoginFailure>>;

/// Per-agent routes from a remote session id to its proxy's auto-login watch.
#[derive(Default)]
pub(crate) struct AutoLoginRoutes {
    routes: HashMap<String, AutoLoginSender>,
    /// Sessions that reported a failed auto-login before their proxy
    /// registered a route.
    early: HashMap<String, AutoLoginFailure>,
}

impl AutoLoginRoutes {
    /// Register the proxy's watch sender for `session_id`, delivering a report
    /// that arrived first.
    pub(crate) fn register(&mut self, session_id: String, tx: AutoLoginSender) {
        if let Some(failure) = self.early.remove(&session_id) {
            tx.send_replace(Some(failure));
        }
        self.routes.insert(session_id, tx);
    }

    /// Drop the route (and any remembered report) of a session that is gone.
    pub(crate) fn remove(&mut self, session_id: &str) {
        self.routes.remove(session_id);
        self.early.remove(session_id);
    }

    /// Keep only the sessions in `live_ids` (reconnect reconciliation).
    pub(crate) fn retain(&mut self, live_ids: &HashSet<String>) {
        self.routes.retain(|id, _| live_ids.contains(id));
        self.early.retain(|id, _| live_ids.contains(id));
    }

    /// Record that `session_id`'s auto-login gave up.
    fn report(&mut self, session_id: String, failure: AutoLoginFailure) {
        if let Some(tx) = self.routes.get(&session_id) {
            tx.send_replace(Some(failure));
        } else if self.early.len() < MAX_EARLY_REPORTS || self.early.contains_key(&session_id) {
            self.early.insert(session_id, failure);
        } else {
            warn!(
                session_id,
                "dropping an auto-login report: too many unrouted"
            );
        }
    }
}

/// Route a `connection.autoLoginFailure` notification, returning `true` if it
/// was one. A malformed payload is dropped (and still counts as handled).
pub(crate) fn route_auto_login_failure_notification(
    routes: &mut AutoLoginRoutes,
    agent_id: &str,
    method: &str,
    params: &Value,
) -> bool {
    if method != CONNECTION_AUTO_LOGIN_FAILURE {
        return false;
    }
    match serde_json::from_value::<ConnectionAutoLoginFailureNotification>(params.clone()) {
        Ok(n) => {
            info!(
                agent_id,
                remote_session_id = %n.session_id,
                reason = ?n.failure.reason,
                "agent session's auto-login gave up"
            );
            routes.report(n.session_id, n.failure);
        }
        Err(e) => warn!(
            agent_id,
            "malformed connection.autoLoginFailure dropped: {e}"
        ),
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use termihub_core::connection::AutoLoginFailureReason;

    fn notify(routes: &mut AutoLoginRoutes, session_id: &str) -> bool {
        route_auto_login_failure_notification(
            routes,
            "agent-1",
            CONNECTION_AUTO_LOGIN_FAILURE,
            &json!({
                "session_id": session_id,
                "failure": { "reason": "rejected", "timeoutSecs": 10 },
            }),
        )
    }

    fn rejected() -> Option<AutoLoginFailure> {
        Some(AutoLoginFailure {
            reason: AutoLoginFailureReason::Rejected,
            timeout_secs: 10,
            last_output: None,
        })
    }

    #[test]
    fn a_report_reaches_the_registered_route() {
        let mut routes = AutoLoginRoutes::default();
        let (tx, rx) = watch::channel(None);
        routes.register("s-1".into(), tx);
        assert!(notify(&mut routes, "s-1"));
        assert_eq!(*rx.borrow(), rejected());
    }

    #[test]
    fn a_report_before_registration_is_delivered_on_register() {
        let mut routes = AutoLoginRoutes::default();
        assert!(notify(&mut routes, "s-1"));
        let (tx, rx) = watch::channel(None);
        routes.register("s-1".into(), tx);
        assert_eq!(*rx.borrow(), rejected(), "an early report is not lost");
    }

    #[test]
    fn a_report_for_one_session_leaves_others_alone() {
        let mut routes = AutoLoginRoutes::default();
        let (tx, rx) = watch::channel(None);
        routes.register("s-2".into(), tx);
        notify(&mut routes, "s-1");
        assert!(rx.borrow().is_none());
    }

    #[test]
    fn removing_or_pruning_a_session_forgets_its_report() {
        let mut routes = AutoLoginRoutes::default();
        notify(&mut routes, "s-1");
        routes.remove("s-1");
        notify(&mut routes, "gone");
        routes.retain(&HashSet::from(["live".to_string()]));
        for id in ["s-1", "gone"] {
            let (tx, rx) = watch::channel(None);
            routes.register(id.into(), tx);
            assert!(rx.borrow().is_none(), "{id}'s report must not leak");
        }
    }

    #[test]
    fn other_methods_and_malformed_payloads() {
        let mut routes = AutoLoginRoutes::default();
        assert!(!route_auto_login_failure_notification(
            &mut routes,
            "agent-1",
            "connection.filesOnly",
            &json!({ "session_id": "s-1" }),
        ));
        assert!(route_auto_login_failure_notification(
            &mut routes,
            "agent-1",
            CONNECTION_AUTO_LOGIN_FAILURE,
            &json!({ "session_id": "s-1", "failure": { "reason": "dunno" } }),
        ));
        assert!(routes.early.is_empty());
    }

    #[test]
    fn unrouted_reports_are_bounded() {
        let mut routes = AutoLoginRoutes::default();
        for i in 0..MAX_EARLY_REPORTS + 10 {
            notify(&mut routes, &format!("s-{i}"));
        }
        assert_eq!(routes.early.len(), MAX_EARLY_REPORTS);
    }
}
