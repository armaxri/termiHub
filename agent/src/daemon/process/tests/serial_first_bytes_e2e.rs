//! The first bytes typed into an agent-hosted serial session come back
//! (#7440).
//!
//! A real serial backend (`termihub_core`'s `Serial`, behind the in-place
//! reopen wrapper exactly as `run_daemon_session` builds it) opens the slave
//! end of a pseudo-terminal whose master echoes every byte at once, like a
//! TX↔RX loopback adapter. The real `daemon_loop` serves it over a real
//! endpoint, and the real `DaemonClient` attaches and re-attaches the way the
//! agent and the desktop do when a tab opens the session. Whatever the worker
//! types right after that must come back.

use std::ffi::CStr;
use std::io::{Read, Write};
use std::os::fd::{FromRawFd, OwnedFd};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use tokio::sync::mpsc;

use crate::daemon::client::DaemonClient;
use crate::daemon::serial_reopen::SerialReopen;
use crate::daemon::transport::{self, DaemonListener};
use termihub_core::connection::ConnectionType;
use termihub_core::session::serial_reconnect::SystemSerialPortProbe;

const BOUND: Duration = Duration::from_secs(10);

/// An `openpty()` pair whose master echoes everything written to the slave.
/// The slave fd is held so the pty stays up while the backend reopens it.
struct LoopbackPty {
    _slave: OwnedFd,
    path: String,
}

fn open_loopback_pty() -> LoopbackPty {
    let mut master: libc::c_int = -1;
    let mut slave: libc::c_int = -1;
    let mut name = [0 as libc::c_char; 128];
    // SAFETY: out-pointers are valid for the call; `name` is large enough for
    // a pty path; termios/winsize are optional and passed as null.
    let rc = unsafe {
        libc::openpty(
            &mut master,
            &mut slave,
            name.as_mut_ptr(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    assert_eq!(rc, 0, "openpty: {}", std::io::Error::last_os_error());
    // SAFETY: openpty succeeded, so both fds are open and owned here.
    let (master, slave) = unsafe { (OwnedFd::from_raw_fd(master), OwnedFd::from_raw_fd(slave)) };
    // SAFETY: openpty NUL-terminates the name it wrote.
    let path = unsafe { CStr::from_ptr(name.as_ptr()) }
        .to_string_lossy()
        .into_owned();
    let mut reader = std::fs::File::from(master);
    let mut writer = reader.try_clone().expect("clone master");
    std::thread::spawn(move || {
        let mut buf = [0u8; 256];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || writer.write_all(&buf[..n]).is_err() {
                break;
            }
        }
    });
    LoopbackPty {
        _slave: slave,
        path,
    }
}

/// The output the worker forwards until `needle` is in it.
async fn output_until(
    notes: &mut mpsc::UnboundedReceiver<crate::protocol::messages::JsonRpcNotification>,
    needle: &[u8],
) -> Vec<u8> {
    let mut seen = Vec::new();
    let found = tokio::time::timeout(BOUND, async {
        while !seen.windows(needle.len()).any(|w| w == needle) {
            let Some(note) = notes.recv().await else {
                break;
            };
            if let Some(data) = note.params.get("data").and_then(|d| d.as_str()) {
                seen.extend(
                    base64::engine::general_purpose::STANDARD
                        .decode(data)
                        .expect("base64"),
                );
            }
        }
    })
    .await;
    assert!(found.is_ok(), "{needle:?} never came back: {seen:?}");
    seen
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bytes_typed_right_after_the_tab_attached_come_back() {
    let pty = open_loopback_pty();
    let mut connection = SerialReopen::new(
        Arc::new(|| {
            Box::new(termihub_core::backends::serial::Serial::new()) as Box<dyn ConnectionType>
        }),
        Arc::new(SystemSerialPortProbe),
    );
    let status = connection.status_watch();
    connection
        .connect(serde_json::json!({ "port": pty.path, "baudRate": 115200 }))
        .await
        .expect("open the pty");
    let endpoint = transport::session_endpoint(&format!("itest-7440-{}", std::process::id()));
    let mut listener = DaemonListener::bind(&endpoint).await.expect("bind");
    let output_rx = connection.subscribe_output();
    let daemon = tokio::spawn(async move {
        let _ = super::super::daemon_loop_with_reopen(
            "test-7440",
            Box::new(connection),
            output_rx,
            &mut listener,
            4096,
            None,
            Some(status),
        )
        .await;
        listener.cleanup();
    });

    // The agent attaches when it creates the session, the desktop attaches
    // again to start its output; then the user types at once.
    let (tx, _notes) = mpsc::unbounded_channel();
    let mut client = DaemonClient::connect("test-7440".into(), endpoint.clone(), tx)
        .await
        .expect("attach");
    client.detach().await;
    let (tx, mut notes) = mpsc::unbounded_channel();
    let client = DaemonClient::connect("test-7440".into(), endpoint, tx)
        .await
        .expect("re-attach");
    DaemonClient::write_via_handle(&client.writer_handle(), b"hello1\r")
        .await
        .expect("write");
    output_until(&mut notes, b"hello1\r").await;
    daemon.abort();
}
