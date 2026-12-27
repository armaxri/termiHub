//! The desktop's log settings drive the agent's log level and the verbose
//! protocol trace, and the trace never carries a secret (#9473).

use std::io;
use std::sync::{Arc, Mutex};

use termihub_core::protocol::methods::AgentSettings;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::{EnvFilter, Layer};

use super::*;
use crate::io::transport::{
    log_notification_traced as log_notification, log_received_traced as log_received,
    log_sent_traced as log_sent,
};

/// The trace switch on, as `apply` sets it for `verbose_tracing: true`.
const TRACE: bool = true;

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl io::Write for Captured {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Run `f` under a subscriber filtered by `directive`; return what it logged.
fn capture(directive: &str, f: impl FnOnce()) -> String {
    let out = Captured::default();
    let writer = out.clone();
    let subscriber = tracing_subscriber::registry().with(
        tracing_subscriber::fmt::layer()
            .with_ansi(false)
            .with_writer(move || writer.clone())
            .with_filter(EnvFilter::new(directive)),
    );
    tracing::subscriber::with_default(subscriber, f);
    let bytes = out.0.lock().unwrap().clone();
    String::from_utf8(bytes).unwrap()
}

fn settings(level: &str, verbose: bool) -> AgentSettings {
    AgentSettings {
        log_level: level.to_owned(),
        verbose_tracing: verbose,
        ..AgentSettings::default()
    }
}

const CREATE_WITH_SECRETS: &str = r#"{"jsonrpc":"2.0","id":3,"method":"connection.create","params":{"type":"ssh","config":{"host":"h","username":"u","authMethod":"password","password":"hunter2-pw","keyPassphrase":"hunter2-pp","savePassword":true,"keyPath":"/home/u/.ssh/id"}}}"#;

#[test]
fn settings_levels_are_normalised_and_garbage_is_ignored() {
    assert_eq!(normalize_level("debug"), Some("debug"));
    assert_eq!(normalize_level(" WARNING "), Some("warn"));
    assert_eq!(normalize_level("Error"), Some("error"));
    assert_eq!(normalize_level("trace"), Some("trace"));
    assert_eq!(normalize_level("info"), Some("info"));
    assert_eq!(normalize_level(""), None);
    assert_eq!(normalize_level("info,foo=trace"), None);
    let s = LogSettings::from_agent_settings(&settings("debug", true));
    assert_eq!(s.level, Some("debug"));
    assert!(s.verbose);
}

#[test]
fn verbose_tracing_logs_requests_responses_and_notifications() {
    let response = r#"{"jsonrpc":"2.0","id":3,"result":{"sessionId":"s1"}}"#;
    let notification =
        r#"{"jsonrpc":"2.0","method":"connection.exit","params":{"sessionId":"s1","code":0}}"#;
    let out = capture(&with_rpc_trace("error".into(), true), || {
        log_received(CREATE_WITH_SECRETS, TRACE);
        log_sent(response, TRACE);
        log_notification(notification, TRACE);
    });
    assert!(out.contains(RPC_TRACE_TARGET), "{out}");
    assert!(out.contains("request"), "{out}");
    assert!(out.contains("connection.create"), "{out}");
    assert!(out.contains("response"), "{out}");
    assert!(out.contains("\"s1\""), "{out}");
    assert!(out.contains("notification"), "{out}");
    assert!(out.contains("connection.exit"), "{out}");
}

#[test]
fn the_protocol_trace_redacts_passwords_and_passphrases() {
    let out = capture(&with_rpc_trace("info".into(), true), || {
        log_received(CREATE_WITH_SECRETS, TRACE);
        log_sent(
            r#"{"jsonrpc":"2.0","id":4,"result":{"config":{"password":"hunter2-reply"}}}"#,
            TRACE,
        );
        log_notification(
            r#"{"jsonrpc":"2.0","method":"x.y","params":{"authToken":"hunter2-token"}}"#,
            TRACE,
        );
    });
    assert!(out.contains("connection.create"), "{out}");
    assert!(!out.contains("hunter2"), "secret logged: {out}");
    assert!(out.contains("<redacted>"), "{out}");
    // What is not a secret stays readable.
    assert!(out.contains("/home/u/.ssh/id"), "{out}");
    assert!(out.contains("savePassword"), "{out}");
}

#[test]
fn verbose_tracing_off_logs_no_protocol_trace() {
    // Even with every target at TRACE, nothing reaches the trace target.
    let out = capture("trace", || {
        log_received(CREATE_WITH_SECRETS, false);
        log_sent(r#"{"jsonrpc":"2.0","id":3,"result":null}"#, false);
    });
    assert!(!out.contains(RPC_TRACE_TARGET), "{out}");
    // And the plain debug log redacts secrets too.
    assert!(!out.contains("hunter2"), "secret logged: {out}");
}

#[test]
fn apply_runs_every_installed_reloader_with_the_settings() {
    // `install` is process-wide and only takes effect once; this is the one
    // test in the binary that installs.
    let seen: Arc<Mutex<Vec<LogSettings>>> = Arc::default();
    let sink = seen.clone();
    install(vec![Box::new(move |s| sink.lock().unwrap().push(s))]);
    apply(&settings("warn", true));
    apply(&settings("bogus", false));
    // Other tests' `initialize` calls apply their settings concurrently, so
    // look for ours rather than for an exact sequence.
    let seen = seen.lock().unwrap().clone();
    let warn = LogSettings {
        level: Some("warn"),
        verbose: true,
    };
    let bogus = LogSettings {
        level: None,
        verbose: false,
    };
    let at = |s| seen.iter().position(|x| *x == s);
    assert!(at(warn) < at(bogus) && at(warn).is_some(), "{seen:?}");
}
