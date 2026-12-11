//! The sidecar bounds its TCP connect and RDP negotiation by the connect
//! timeout (#4320, #4401), and classifies the outcome so the desktop's Test
//! connection reports a typed verdict. Driven against local sockets — no RDP
//! server needed.

use std::time::{Duration, Instant};

use termihub_core::backends::rdp_sidecar::config::RdpConfig;
use termihub_core::backends::rdp_sidecar::protocol::SidecarFailureKind;
use tokio::net::TcpListener;

use super::{connect_session, Hop};
use crate::failure;
use termihub_core::backends::rdp_sidecar::protocol::MessageReader;

fn config_for(port: u16, timeout_secs: u64) -> RdpConfig {
    RdpConfig {
        host: "127.0.0.1".to_string(),
        port,
        username: "user".to_string(),
        password: "secret".to_string(),
        connect_timeout_secs: Some(timeout_secs),
        ..RdpConfig::default()
    }
}

async fn connect_error(cfg: &RdpConfig) -> anyhow::Error {
    let mut ipc_in = tokio::io::empty();
    let mut ipc_out = tokio::io::sink();
    let mut host_in = MessageReader::new(&mut ipc_in);
    match connect_session(cfg, &Hop::origin(cfg), &mut host_in, &mut ipc_out).await {
        Ok(_) => panic!("connecting to a non-RDP peer must fail"),
        Err(e) => e,
    }
}

/// A peer that accepts TCP but never speaks RDP used to hang the X.224
/// negotiation forever; it now times out with the typed timeout kind.
#[tokio::test]
async fn a_listener_that_never_speaks_rdp_times_out() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    // Accept and hold the socket open without ever answering.
    let holder = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_secs(30)).await;
        drop(socket);
    });

    let started = Instant::now();
    let error = tokio::time::timeout(Duration::from_secs(15), connect_error(&config_for(port, 1)))
        .await
        .expect("the connect must be bounded by its 1 s timeout");
    holder.abort();

    assert!(
        started.elapsed() < Duration::from_secs(10),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(failure::classify(&error), SidecarFailureKind::Timeout);
    let message = format!("{error:#}");
    assert!(message.contains("timed out after 1s"), "{message}");
    assert!(message.contains(&format!("127.0.0.1:{port}")), "{message}");
}

/// A closed port fails fast as a typed refused connect (#5380), not a timeout.
#[tokio::test]
async fn a_closed_port_is_a_refused_connect_failure() {
    let port = {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        listener.local_addr().unwrap().port()
    };

    let error = tokio::time::timeout(
        Duration::from_secs(15),
        connect_error(&config_for(port, 10)),
    )
    .await
    .expect("a refused connect must fail promptly");

    assert_eq!(failure::classify(&error), SidecarFailureKind::Refused);
    let message = format!("{error:#}");
    assert!(message.contains("TCP connect"), "{message}");
    assert!(message.contains(&format!("127.0.0.1:{port}")), "{message}");
}

/// A host name that cannot resolve is a typed DNS failure (#5380). `.invalid`
/// is reserved (RFC 2606) and never resolves.
#[tokio::test]
async fn an_unresolvable_host_is_a_dns_failure() {
    let mut cfg = config_for(3389, 10);
    cfg.host = "termihub-no-such-host.invalid".to_string();

    let error = tokio::time::timeout(Duration::from_secs(15), connect_error(&cfg))
        .await
        .expect("a failed lookup must fail promptly");

    assert_eq!(failure::classify(&error), SidecarFailureKind::Dns);
    let message = format!("{error:#}");
    assert!(
        message.contains("termihub-no-such-host.invalid"),
        "{message}"
    );
}

/// A clipboard failure that ends the session is reported to the host as a
/// typed `Failure` before the loop breaks (OBS2-003), so the desktop records
/// the reason instead of an unexplained disconnect.
#[tokio::test]
async fn a_clipboard_failure_is_reported_as_a_typed_failure() {
    use termihub_core::backends::rdp_sidecar::protocol::{read_message, SidecarMessage};

    let mut out = Vec::new();
    super::report_clipboard_failure(&mut out, &anyhow::anyhow!("format list rejected")).await;
    match read_message::<_, SidecarMessage>(&mut out.as_slice())
        .await
        .unwrap()
    {
        SidecarMessage::Failure { kind, message } => {
            assert_eq!(kind, SidecarFailureKind::Connect);
            assert!(message.contains("format list rejected"), "{message}");
        }
        other => panic!("expected a typed Failure, got {other:?}"),
    }
}

/// A host that never answers is not "signing in" (#6062): the sidecar says
/// `Authenticating` only once the host is reached and trusted.
#[tokio::test]
async fn it_does_not_say_authenticating_while_it_dials() {
    use termihub_core::backends::rdp_sidecar::protocol::{read_message, SidecarMessage};
    use termihub_core::connection::GraphicalState;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let holder = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_secs(30)).await;
        drop(socket);
    });
    let cfg = config_for(port, 1);
    let mut ipc_in = tokio::io::empty();
    let (mut ipc_out, mut said) = tokio::io::duplex(64 * 1024);
    let result = super::run_session(cfg, &mut ipc_in, &mut ipc_out).await;
    holder.abort();
    assert!(result.is_err());
    drop(ipc_out);
    let mut states = Vec::new();
    while let Ok(message) = read_message::<_, SidecarMessage>(&mut said).await {
        if let SidecarMessage::State(state) = message {
            states.push(state);
        }
    }
    assert!(
        !states.contains(&GraphicalState::Authenticating),
        "it said Authenticating before the host answered: {states:?}"
    );
}

/// The dialed RDP socket carries core's shared TCP keepalive (#7302), so a
/// server that vanishes mid-session fails the read within the policy's bound
/// instead of leaving a frozen desktop that stays "Active".
#[tokio::test]
async fn the_dialed_socket_has_tcp_keepalive() {
    use termihub_core::net::TcpKeepalivePolicy;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let accept = tokio::spawn(async move { listener.accept().await.unwrap() });

    let tcp = super::dial_tcp("127.0.0.1", port).await.expect("dial");
    let sock = socket2::SockRef::from(&tcp);
    assert!(sock.keepalive().unwrap(), "SO_KEEPALIVE must be on");
    #[cfg(unix)]
    {
        assert_eq!(sock.keepalive_time().unwrap(), TcpKeepalivePolicy::IDLE);
        assert_eq!(
            sock.keepalive_interval().unwrap(),
            TcpKeepalivePolicy::INTERVAL
        );
        assert_eq!(
            sock.keepalive_retries().unwrap(),
            TcpKeepalivePolicy::RETRIES
        );
    }
    #[cfg(not(unix))]
    let _ = TcpKeepalivePolicy::RETRIES;
    let _server = accept.await.unwrap();
}
