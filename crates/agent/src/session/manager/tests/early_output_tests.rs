//! An in-process session's first output waits for the desktop's attach
//! (#10027).
//!
//! The desktop routes a session's `connection.output` only after
//! `connection.create` answered and it registered the new session id; output
//! for an id it does not know yet is dropped. It then sends
//! `connection.attach`. An in-process backend (telnet on the agent) starts
//! reading in `connect`, so a server that writes its greeting the moment it
//! accepts had that greeting forwarded before the create's answer: the tab
//! showed nothing until a retry. The pump must hold the output until the
//! attach, and then deliver all of it.

use super::*;

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};

use base64::Engine;
use termihub_core::connection::{Capabilities, ConnectionType, OutputReceiver, SettingsSchema};
use termihub_core::errors::SessionError;

use crate::protocol::methods::CONNECTION_OUTPUT;

type Rx = tokio::sync::mpsc::UnboundedReceiver<crate::protocol::messages::JsonRpcNotification>;
type ProducerSlot = Arc<std::sync::Mutex<Option<tokio::sync::mpsc::Sender<Vec<u8>>>>>;

/// Upper bound for a wait on output that must arrive. Normally milliseconds.
const CEILING: Duration = Duration::from_secs(10);

/// What the fake backend already holds when the manager subscribes.
const GREETING: &[u8] = b"router login: ";

/// A non-persistent (in-process) backend whose output channel already holds
/// [`GREETING`] when the manager subscribes, as the telnet backend's does
/// when the server greeted during `connect` (#4719).
struct GreetingConnection {
    producer: ProducerSlot,
}

#[async_trait::async_trait]
impl ConnectionType for GreetingConnection {
    fn type_id(&self) -> &str {
        "greeting"
    }
    fn display_name(&self) -> &str {
        "Greeting"
    }
    fn settings_schema(&self) -> SettingsSchema {
        SettingsSchema { groups: vec![] }
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: false,
            graphical: false,
            resize: true,
            persistent: false,
            terminal: true,
            tunneling: false,
        }
    }
    async fn connect(&mut self, _settings: serde_json::Value) -> Result<(), SessionError> {
        Ok(())
    }
    async fn disconnect(&mut self) -> Result<(), SessionError> {
        Ok(())
    }
    fn is_connected(&self) -> bool {
        true
    }
    fn write(&self, _data: &[u8]) -> Result<(), SessionError> {
        Ok(())
    }
    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
        Ok(())
    }
    fn subscribe_output(&self) -> OutputReceiver {
        let (tx, rx) = tokio::sync::mpsc::channel(4);
        tx.try_send(GREETING.to_vec())
            .expect("room for the greeting");
        // Held by the test so the channel stays open (a closed channel would
        // settle the session as exited).
        *self.producer.lock().unwrap() = Some(tx);
        rx
    }
    fn monitoring(&self) -> Option<&dyn termihub_core::monitoring::MonitoringProvider> {
        None
    }
    fn file_browser(&self) -> Option<&dyn termihub_core::files::FileBrowser> {
        None
    }
}

fn greeting_manager() -> (SessionManager, Rx, ProducerSlot) {
    let producer: ProducerSlot = Arc::default();
    let factory_slot = producer.clone();
    let mut registry = ConnectionTypeRegistry::new();
    registry.register(
        "greeting",
        "Greeting",
        "terminal",
        Box::new(move || {
            Box::new(GreetingConnection {
                producer: factory_slot.clone(),
            })
        }),
    );
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    (SessionManager::new(tx, Arc::new(registry)), rx, producer)
}

/// The `connection.output` bytes already queued for `sid`, without waiting:
/// what a desktop that has not registered the session yet would drop.
fn drain_output(rx: &mut Rx, sid: &str) -> Vec<u8> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut got = Vec::new();
    while let Ok(n) = rx.try_recv() {
        if n.method == CONNECTION_OUTPUT && n.params["session_id"] == sid {
            let data = n.params["data"].as_str().unwrap_or_default();
            got.extend(b64.decode(data).unwrap_or_default());
        }
    }
    got
}

/// Receive `connection.output` for `sid` until `needle` was seen; panics after
/// [`CEILING`].
async fn receive_until(rx: &mut Rx, sid: &str, needle: &[u8]) -> Vec<u8> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut got = Vec::new();
    let found = tokio::time::timeout(CEILING, async {
        while !got.windows(needle.len()).any(|w| w == needle) {
            let Some(n) = rx.recv().await else {
                return false;
            };
            if n.method == CONNECTION_OUTPUT && n.params["session_id"] == sid {
                let data = n.params["data"].as_str().unwrap_or_default();
                got.extend(b64.decode(data).unwrap_or_default());
            }
        }
        true
    })
    .await
    .unwrap_or(false);
    assert!(
        found,
        "{:?} never arrived after the attach; got {:?}",
        String::from_utf8_lossy(needle),
        String::from_utf8_lossy(&got)
    );
    got
}

/// Deterministic: the pump runs on the test's single-threaded runtime, so
/// the `yield_now` lets it forward whatever it is allowed to.
#[tokio::test]
async fn output_queued_at_create_is_held_until_the_attach() {
    let (mgr, mut rx, producer) = greeting_manager();
    let sid = mgr
        .create("greeting", "router".into(), serde_json::json!({}), None)
        .await
        .expect("in-process session created")
        .id;

    // Let every spawned task run: an unheld pump forwards the greeting here.
    tokio::task::yield_now().await;
    assert_eq!(
        String::from_utf8_lossy(&drain_output(&mut rx, &sid)),
        "",
        "output forwarded before the attach reaches a desktop that drops it"
    );

    SessionManagerApi::attach(&mgr, &sid).await.expect("attach");
    assert_eq!(receive_until(&mut rx, &sid, GREETING).await, GREETING);

    // Later output flows as before.
    let out = producer.lock().unwrap().clone().expect("producer");
    out.send(b"more".to_vec()).await.unwrap();
    assert_eq!(receive_until(&mut rx, &sid, b"more").await, b"more");
}

/// Telnet option codes the agent does not support: it answers `DO` with
/// `WONT`, which the server below uses as a sync point.
const OPT_PROBE_A: u8 = 99;
const OPT_PROBE_B: u8 = 98;
const IAC: u8 = 255;
const DO: u8 = 253;
const WONT: u8 = 252;

/// Read from `peer` until `needle` arrived.
fn read_until(peer: &mut TcpStream, needle: &[u8]) -> std::io::Result<()> {
    peer.set_read_timeout(Some(CEILING))?;
    let mut seen = Vec::new();
    let mut buf = [0u8; 256];
    while !seen.windows(needle.len()).any(|w| w == needle) {
        let n = peer.read(&mut buf)?;
        if n == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        seen.extend_from_slice(&buf[..n]);
    }
    Ok(())
}

/// A telnet server that greets with a login prompt the moment it accepts,
/// like the nightly's telnet targets. It returns once the agent's telnet
/// reader has provably handed the greeting on: the reader forwards a chunk
/// before it reads the next one, and the second `DO` is sent only after the
/// first chunk's reply, so the reply to the second proves the greeting left
/// the reader.
fn greet_on_accept(listener: TcpListener) -> std::io::Result<TcpStream> {
    let (mut peer, _) = listener.accept()?;
    let mut first = b"\r\nrouter login: ".to_vec();
    first.extend_from_slice(&[IAC, DO, OPT_PROBE_A]);
    peer.write_all(&first)?;
    read_until(&mut peer, &[IAC, WONT, OPT_PROBE_A])?;
    peer.write_all(&[IAC, DO, OPT_PROBE_B])?;
    read_until(&mut peer, &[IAC, WONT, OPT_PROBE_B])?;
    Ok(peer)
}

/// The agent-hosted telnet path the nightly's `TestAgentTelnet*` tests drive,
/// against an in-process server: the desktop registers the session only once
/// `create` returned, then attaches. The login prompt must reach it.
#[tokio::test]
async fn telnet_greeting_sent_on_accept_reaches_a_desktop_that_attaches() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("local_addr");
    let server = std::thread::spawn(move || greet_on_accept(listener));

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mgr = SessionManager::new(tx, Arc::new(crate::registry::build_registry()));
    let sid = mgr
        .create(
            "telnet",
            "router".into(),
            serde_json::json!({ "host": addr.ip().to_string(), "port": addr.port() }),
            None,
        )
        .await
        .expect("telnet session created")
        .id;

    // The greeting has left the agent's telnet reader.
    let _peer = tokio::task::spawn_blocking(move || server.join())
        .await
        .expect("join task")
        .expect("server thread")
        .expect("server handshake");
    tokio::task::yield_now().await;

    // What was forwarded so far reached a desktop that did not know the
    // session yet, and was dropped.
    let dropped = drain_output(&mut rx, &sid);
    assert!(
        dropped.is_empty(),
        "the agent forwarded {:?} before the attach; the desktop drops it",
        String::from_utf8_lossy(&dropped)
    );

    // The desktop registered the session and attaches.
    SessionManagerApi::attach(&mgr, &sid).await.expect("attach");
    let got = receive_until(&mut rx, &sid, b"login: ").await;
    assert!(
        String::from_utf8_lossy(&got).ends_with("router login: "),
        "the tab must end on the login prompt; got {:?}",
        String::from_utf8_lossy(&got)
    );

    let _ = mgr.close(&sid).await;
}
