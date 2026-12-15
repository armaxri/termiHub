//! The `tcpip-forward` X11 fallback for a server that does not accept
//! `x11-req` (#7752): off unless the connection opts in, and when it does,
//! only a client with the session's fake cookie reaches the local X server,
//! and the real cookie is never typed into the remote shell.

// Test code: a failed setup step is a bug in the test.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

use russh::server::{Auth, Msg as ServerMsg, Session};
use russh::Channel;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;

use super::*;
use crate::backends::ssh::handler::{
    ForwardedChannelRegistry, HandshakeContext, SshSession, TermiHubHandler,
};
use crate::backends::ssh::host_key::{HostKeyInfo, HostKeyVerifier};
use crate::backends::ssh::ki_test_server::server_config;
use crate::backends::ssh::remote_shell::{x11_setup_lines, RemoteShell};
use crate::backends::ssh::x11::{LocalXConnection, LocalXServerInfo, ResolvedXServer};
use crate::backends::ssh::x11_req::{X11ReqRefusal, MIT_MAGIC_COOKIE_1};
use crate::connection::{X11ForwardingMode, X11ForwardingReason};

const REAL: [u8; 16] = [
    0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
];
const REAL_HEX: &str = "00112233445566778899aabbccddeeff";
const STEP: Duration = Duration::from_secs(10);
/// How long to wait to be sure the local X server was *not* contacted.
const QUIET: Duration = Duration::from_millis(300);

const USER: &str = "alice";
const PASSWORD: &str = "hunter2";

/// An LSB-first X11 connection setup carrying `MIT-MAGIC-COOKIE-1` and `data`.
fn mit(data: &[u8]) -> Vec<u8> {
    let name = MIT_MAGIC_COOKIE_1.as_bytes();
    let pad = |n: usize| (n + 3) & !3;
    let mut buf = vec![b'l', 0, 11, 0, 0, 0];
    buf.extend_from_slice(&(name.len() as u16).to_le_bytes());
    buf.extend_from_slice(&(data.len() as u16).to_le_bytes());
    buf.extend_from_slice(&[0, 0]);
    buf.extend_from_slice(name);
    buf.resize(12 + pad(name.len()), 0);
    buf.extend_from_slice(data);
    buf.resize(12 + pad(name.len()) + pad(data.len()), 0);
    buf
}

/// An LSB-first X11 connection setup with no authorization at all, as a
/// client sends when it finds no cookie for the display.
fn no_auth() -> Vec<u8> {
    vec![b'l', 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]
}

/// A fake local X server: reports the first bytes of every connection.
async fn fake_x_server() -> (
    LocalXServerInfo,
    tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>,
) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            let tx = tx.clone();
            tokio::spawn(async move {
                let mut got = vec![0u8; 256];
                let n = sock.read(&mut got).await.unwrap_or(0);
                got.truncate(n);
                let _ = sock.write_all(b"ok").await;
                let _ = tx.send(got);
            });
        }
    });
    let info = LocalXServerInfo {
        display_number: 0,
        connection: LocalXConnection::Tcp("127.0.0.1".into(), port),
    };
    (info, rx)
}

struct TrustAll;

#[async_trait::async_trait]
impl HostKeyVerifier for TrustAll {
    async fn verify(&self, _info: &HostKeyInfo) -> bool {
        true
    }
}

/// A server that grants every `tcpip-forward` request and counts them, so a
/// test can tell whether the fallback asked for a listener at all.
struct ForwardingServer {
    forwards: Arc<AtomicU32>,
    channels: Vec<Channel<ServerMsg>>,
}

impl russh::server::Handler for ForwardingServer {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        Ok(if user == USER && password == PASSWORD {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<ServerMsg>,
        reply: russh::server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.channels.push(channel);
        reply.accept().await;
        Ok(())
    }

    async fn tcpip_forward(
        &mut self,
        _address: &str,
        _port: &mut u32,
        _session: &mut Session,
    ) -> Result<bool, Self::Error> {
        self.forwards.fetch_add(1, Ordering::SeqCst);
        Ok(true)
    }
}

struct Connected {
    client: SshSession,
    server: russh::server::Handle,
    registry: ForwardedChannelRegistry,
    forwards: Arc<AtomicU32>,
}

async fn connect() -> Connected {
    let (client_io, server_io) = tokio::io::duplex(64 * 1024);
    let forwards = Arc::new(AtomicU32::new(0));
    let handler = ForwardingServer {
        forwards: forwards.clone(),
        channels: Vec::new(),
    };
    let (handle_tx, handle_rx) = oneshot::channel();
    tokio::spawn(async move {
        let running = russh::server::run_stream(server_config(), server_io, handler)
            .await
            .expect("server handshake");
        let _ = handle_tx.send(running.handle());
        let _ = running.await;
    });
    let (handler, registry, _watch) =
        TermiHubHandler::new_with_forwarding("x11-7752.invalid".into(), 22, false);
    let handler = handler.with_handshake(HandshakeContext {
        verifier: Some(Arc::new(TrustAll)),
        ..HandshakeContext::default()
    });
    let mut client = russh::client::connect_stream(
        Arc::new(russh::client::Config::default()),
        client_io,
        handler,
    )
    .await
    .expect("client handshake");
    assert!(client
        .authenticate_password(USER, PASSWORD)
        .await
        .expect("authenticate")
        .success());
    let server = tokio::time::timeout(STEP, handle_rx)
        .await
        .unwrap()
        .unwrap();
    Connected {
        client,
        server,
        registry,
        forwards,
    }
}

fn resolved(local: &LocalXServerInfo, cookie: Option<&str>) -> ResolvedXServer {
    ResolvedXServer {
        info: local.clone(),
        cookie: cookie.map(str::to_string),
    }
}

/// Run the refusal handling for `refusal` with the fallback `opted_in` or not.
async fn refused(
    c: &mut Connected,
    opted_in: bool,
    refusal: X11ReqRefusal,
    server: ResolvedXServer,
) -> FallbackOutcome {
    after_x11_req_refusal(
        opted_in,
        refusal,
        &mut c.client,
        c.registry.clone(),
        Arc::new(AtomicBool::new(true)),
        server,
        None,
    )
    .await
}

/// Open a forwarded-tcpip channel to the fallback's listener, as a client on
/// the server connecting to `localhost:6000+display` would, and send `setup`.
async fn connect_from_server(
    server: &russh::server::Handle,
    display: u32,
    setup: &[u8],
) -> Channel<ServerMsg> {
    let channel = server
        .channel_open_forwarded_tcpip("localhost", 6000 + display, "127.0.0.1", 40000)
        .await
        .expect("the fallback listener accepts the channel");
    channel.data(setup).await.expect("send setup");
    channel
}

#[tokio::test]
async fn a_refused_x11_req_starts_no_fallback_and_reports_it() {
    let (local, mut seen_local) = fake_x_server().await;
    for (refusal, says) in [
        (X11ReqRefusal::Refused, "refused X11 forwarding"),
        (X11ReqRefusal::NoReply, "did not answer"),
        (X11ReqRefusal::ChannelGone, "did not answer"),
    ] {
        let mut c = connect().await;
        let outcome = refused(&mut c, false, refusal, resolved(&local, Some(REAL_HEX))).await;

        assert!(outcome.started.is_none(), "{refusal:?}: no fallback");
        assert_eq!(c.forwards.load(Ordering::SeqCst), 0, "no tcpip-forward");
        assert!(c.registry.lock().unwrap().is_empty(), "no listener");
        assert_eq!(outcome.mode, X11ForwardingMode::Failed, "{refusal:?}");
        assert_eq!(
            outcome.reason,
            Some(X11ForwardingReason::FallbackOff),
            "{refusal:?}"
        );
        let notice = String::from_utf8(outcome.notice.expect("a notice")).unwrap();
        assert!(notice.contains(says), "{refusal:?}: {notice:?}");
        assert!(notice.contains("without X11"), "{notice:?}");
        assert!(notice.ends_with("\r\n"), "{notice:?}");
        assert!(!notice.contains(REAL_HEX), "{notice:?}");
    }
    assert!(
        tokio::time::timeout(QUIET, seen_local.recv())
            .await
            .is_err(),
        "the local X server must not be contacted"
    );
}

#[tokio::test]
async fn an_opted_in_fallback_rejects_a_client_without_the_right_cookie() {
    let (local, mut seen_local) = fake_x_server().await;
    let mut c = connect().await;
    let outcome = refused(
        &mut c,
        true,
        X11ReqRefusal::Refused,
        resolved(&local, Some(REAL_HEX)),
    )
    .await;
    assert_eq!(outcome.mode, X11ForwardingMode::FallbackRefused);
    assert_eq!(outcome.reason, Some(X11ForwardingReason::ServerRefused));
    let notice = String::from_utf8(outcome.notice.expect("a notice")).unwrap();
    assert!(notice.contains("fallback"), "{notice:?}");
    assert_eq!(c.forwards.load(Ordering::SeqCst), 1, "one listener asked");
    let started = outcome.started.expect("the opted-in fallback starts");
    assert_ne!(started.cookie, REAL_HEX, "the shell gets a fake cookie");
    assert_eq!(started.cookie.len(), REAL_HEX.len());
    let fake = hex::decode(&started.cookie).unwrap();

    // Another account on the server: the real cookie, no cookie at all, or no
    // authorization in the setup. None of them reaches the local X server.
    for setup in [mit(&REAL), mit(&[0u8; 16]), no_auth()] {
        let _other = connect_from_server(&c.server, started.display, &setup).await;
        assert!(
            tokio::time::timeout(QUIET, seen_local.recv())
                .await
                .is_err(),
            "a client without the session's cookie reached the local X server"
        );
    }

    // The session's own client: let through, with the real cookie swapped in
    // locally.
    let _own = connect_from_server(&c.server, started.display, &mit(&fake)).await;
    let got = tokio::time::timeout(STEP, seen_local.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(got, mit(&REAL), "the local server gets the real cookie");
    drop(started);
}

#[tokio::test]
async fn an_opted_in_fallback_to_a_cookieless_server_still_checks_the_fake_cookie() {
    let (local, mut seen_local) = fake_x_server().await;
    let mut c = connect().await;
    let outcome = refused(&mut c, true, X11ReqRefusal::Refused, resolved(&local, None)).await;
    let started = outcome.started.expect("the opted-in fallback starts");
    let fake = hex::decode(&started.cookie).unwrap();
    assert_eq!(fake.len(), 16);

    let _other = connect_from_server(&c.server, started.display, &no_auth()).await;
    assert!(
        tokio::time::timeout(QUIET, seen_local.recv())
            .await
            .is_err(),
        "an unauthenticated client reached the local X server"
    );
    let _own = connect_from_server(&c.server, started.display, &mit(&fake)).await;
    let got = tokio::time::timeout(STEP, seen_local.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(got, no_auth(), "a cookieless local server gets no cookie");
}

#[tokio::test]
async fn the_real_cookie_is_never_written_to_the_shell() {
    let (local, _seen_local) = fake_x_server().await;
    let mut c = connect().await;
    let outcome = refused(
        &mut c,
        true,
        X11ReqRefusal::Refused,
        resolved(&local, Some(REAL_HEX)),
    )
    .await;
    let started = outcome.started.expect("the opted-in fallback starts");
    let shells = [
        RemoteShell::Posix,
        RemoteShell::WindowsPosix,
        RemoteShell::Fish {
            native_integration: false,
            windows: false,
        },
        RemoteShell::UnixPowerShell,
        RemoteShell::PowerShell,
        RemoteShell::Cmd,
    ];
    for shell in shells {
        let typed = x11_setup_lines(shell, started.display, Some(&started.cookie)).concat();
        assert!(!typed.contains(REAL_HEX), "{shell:?}: {typed:?}");
        assert!(
            !typed.to_ascii_lowercase().contains(REAL_HEX),
            "{shell:?}: {typed:?}"
        );
    }
    let posix = x11_setup_lines(RemoteShell::Posix, started.display, Some(&started.cookie));
    assert!(
        posix.concat().contains(&started.cookie),
        "the fake cookie is what the shell's xauth gets"
    );
}
