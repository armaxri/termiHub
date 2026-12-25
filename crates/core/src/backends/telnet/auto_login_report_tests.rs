//! #8752: a failed telnet auto-login is reported through
//! `ConnectionType::auto_login_watch`, never with the password.

use std::io::Write;
use std::time::Duration;

use super::auto_login::{AwaitedPrompt, Outcome};
use super::negotiation::{DO, IAC, WILL};
use super::reader::failure_of;
use super::tests::{connect_fake, read_until};
use crate::connection::{AutoLoginFailure, AutoLoginFailureReason, ConnectionType};

const SECRET: &str = "hunter2-8752";

#[test]
fn outcomes_map_to_the_reported_failure() {
    assert_eq!(failure_of(Outcome::Completed, 10, None), None);
    assert_eq!(failure_of(Outcome::Abandoned, 10, Some("login:")), None);
    assert_eq!(
        failure_of(Outcome::Rejected, 10, Some("login:")),
        Some(AutoLoginFailure {
            reason: AutoLoginFailureReason::Rejected,
            timeout_secs: 10,
            last_output: None,
        })
    );
    assert_eq!(
        failure_of(Outcome::TimedOut(AwaitedPrompt::Login), 7, None),
        Some(AutoLoginFailure {
            reason: AutoLoginFailureReason::NoLoginPrompt,
            timeout_secs: 7,
            last_output: None,
        })
    );
    assert_eq!(
        failure_of(
            Outcome::TimedOut(AwaitedPrompt::Password),
            10,
            Some("Passcode:")
        ),
        Some(AutoLoginFailure {
            reason: AutoLoginFailureReason::NoPasswordPrompt,
            timeout_secs: 10,
            last_output: Some("Passcode:".into()),
        })
    );
}

/// Wait up to 5 s for the backend to report a failure.
async fn reported(
    rx: &mut tokio::sync::watch::Receiver<Option<AutoLoginFailure>>,
) -> AutoLoginFailure {
    tokio::time::timeout(Duration::from_secs(5), rx.wait_for(Option::is_some))
        .await
        .expect("a report in time")
        .expect("channel open")
        .clone()
        .expect("a failure")
}

#[tokio::test(flavor = "multi_thread")]
async fn no_watch_without_auto_login() {
    let (telnet, _peer) = connect_fake(serde_json::json!({})).await;
    assert!(telnet.auto_login_watch().is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_returning_login_prompt_reports_rejected() {
    let (telnet, mut peer) = connect_fake(serde_json::json!({
        "authMethod": "password",
        "username": "admin",
        "password": SECRET,
    }))
    .await;
    let mut rx = telnet.auto_login_watch().expect("auto-login on");
    assert_eq!(*rx.borrow(), None);
    read_until(&mut peer, &[IAC, WILL, 31, IAC, DO, 3]);
    peer.write_all(b"router login: ").expect("write");
    read_until(&mut peer, b"admin\r\n");
    peer.write_all(b"Password: ").expect("write");
    read_until(&mut peer, format!("{SECRET}\r\n").as_bytes());
    peer.write_all(b"\r\nLogin incorrect\r\nrouter login: ")
        .expect("write");

    let failure = reported(&mut rx).await;
    assert_eq!(failure.reason, AutoLoginFailureReason::Rejected);
    assert_eq!(failure.timeout_secs, 10);
    let json = serde_json::to_string(&failure).expect("serialize");
    assert!(!json.contains(SECRET), "password leaked: {json}");

    // Nothing is re-sent: the next bytes the server sees are the user's.
    std::thread::sleep(Duration::from_millis(300));
    telnet.write(b"!").expect("write marker");
    assert_eq!(read_until(&mut peer, b"!"), b"!".to_vec());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_password_prompt_reports_the_timeout_and_last_line() {
    let (telnet, mut peer) = connect_fake(serde_json::json!({
        "authMethod": "password",
        "username": "admin",
        "password": SECRET,
        "autoLoginTimeoutSecs": 1,
    }))
    .await;
    let mut rx = telnet.auto_login_watch().expect("auto-login on");
    read_until(&mut peer, &[IAC, WILL, 31, IAC, DO, 3]);
    peer.write_all(b"login: ").expect("write");
    read_until(&mut peer, b"admin\r\n");
    peer.write_all(b"admin\r\nPasscode: ").expect("write");

    let failure = reported(&mut rx).await;
    assert_eq!(
        failure,
        AutoLoginFailure {
            reason: AutoLoginFailureReason::NoPasswordPrompt,
            timeout_secs: 1,
            last_output: Some("Passcode:".into()),
        }
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_successful_login_reports_nothing() {
    let (telnet, mut peer) = connect_fake(serde_json::json!({
        "authMethod": "password",
        "username": "admin",
        "password": SECRET,
        "autoLoginTimeoutSecs": 1,
    }))
    .await;
    let rx = telnet.auto_login_watch().expect("auto-login on");
    read_until(&mut peer, &[IAC, WILL, 31, IAC, DO, 3]);
    peer.write_all(b"login: ").expect("write");
    read_until(&mut peer, b"admin\r\n");
    peer.write_all(b"Password: ").expect("write");
    read_until(&mut peer, format!("{SECRET}\r\n").as_bytes());
    peer.write_all(b"\r\nrouter# ").expect("write");
    // Past the 1 s verdict window.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(*rx.borrow(), None);
}

#[tokio::test(flavor = "multi_thread")]
async fn disconnect_drops_the_watch() {
    let (mut telnet, _peer) = connect_fake(serde_json::json!({
        "authMethod": "password",
        "username": "admin",
        "password": SECRET,
    }))
    .await;
    assert!(telnet.auto_login_watch().is_some());
    telnet.disconnect().await.expect("disconnect");
    assert!(telnet.auto_login_watch().is_none());
}
