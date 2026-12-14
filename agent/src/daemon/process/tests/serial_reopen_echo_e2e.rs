//! The first echo after an in-place serial reopen comes back (#7509).
//!
//! The Pi product run unplugs a TX↔RX loopback adapter, plugs it back, and
//! types a marker as soon as the tab says reconnected; that first echo was
//! lost while a second one showed. This drives the same path without the
//! hardware: a real serial backend behind the real in-place reopen wrapper,
//! served by the real `daemon_loop` to a real `DaemonClient`. The "adapter"
//! is a pseudo-terminal whose master echoes every byte, reached through a
//! stable symlink (the `/dev/ttyUSB0` name): unplugging closes the pty and
//! removes the link, so the backend's reader sees the device go; plugging
//! back opens a new pty behind the same link. The first bytes typed right
//! after the `reconnected` step must come back, with no wait in between.
//!
//! A pty does not lose bytes, so the second test wraps the backend in a fake of
//! the Linux FTDI driver (#7509): after a reopen, the first write is lost
//! unless the reopen flushed the port's output queue, which a backend opened
//! with the reopen mark does (`termihub_core::backends::serial`).

use std::ffi::CStr;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use tokio::sync::mpsc;

use crate::daemon::client::DaemonClient;
use crate::daemon::serial_reopen::{ConnectionFactory, ReopenStatusRx, SerialReopen};
use crate::daemon::transport::{self, DaemonListener};
use termihub_core::backends::serial::{is_reopen_after_drop, Serial};
use termihub_core::connection::{
    Capabilities, ConnectionType, OutputReceiver, SerialLineControl, SerialPortAdvisory,
    SessionEndCause, SettingsSchema,
};
use termihub_core::errors::SessionError;
use termihub_core::files::FileBrowser;
use termihub_core::monitoring::MonitoringProvider;
use termihub_core::protocol::methods::SessionReconnectStatus;
use termihub_core::reconnect_backoff::{BackoffConfig, RECONNECT_POLICY};
use termihub_core::session::serial_reconnect::{SerialDeviceIdentity, SerialPortProbe};

const BOUND: Duration = Duration::from_secs(15);

/// A loopback "adapter": a pty whose master echoes every byte written to the
/// slave, until it is unplugged.
struct LoopbackAdapter {
    unplugged: Arc<AtomicBool>,
    echo: Option<std::thread::JoinHandle<()>>,
    _slave: OwnedFd,
}

impl LoopbackAdapter {
    /// Plug a new adapter in behind `link`.
    fn plug(link: &Path) -> Self {
        let mut master: libc::c_int = -1;
        let mut slave: libc::c_int = -1;
        let mut name = [0 as libc::c_char; 128];
        // SAFETY: out-pointers are valid for the call; `name` is large enough
        // for a pty path; termios/winsize are optional and passed as null.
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
        let (master, slave) =
            unsafe { (OwnedFd::from_raw_fd(master), OwnedFd::from_raw_fd(slave)) };
        // SAFETY: openpty NUL-terminates the name it wrote.
        let path = unsafe { CStr::from_ptr(name.as_ptr()) }
            .to_string_lossy()
            .into_owned();
        let _ = std::fs::remove_file(link);
        std::os::unix::fs::symlink(&path, link).expect("link the adapter");

        let unplugged = Arc::new(AtomicBool::new(false));
        let stop = Arc::clone(&unplugged);
        let echo = std::thread::spawn(move || echo_until_unplugged(master, &stop));
        Self {
            unplugged,
            echo: Some(echo),
            _slave: slave,
        }
    }

    /// Pull the adapter: the link goes and the pty closes, so a reader on it
    /// sees the device end.
    fn unplug(mut self, link: &Path) {
        std::fs::remove_file(link).expect("remove the link");
        self.unplugged.store(true, Ordering::SeqCst);
        if let Some(echo) = self.echo.take() {
            echo.join().expect("echo thread");
        }
    }
}

/// Echo what the master reads until `stop` is set; dropping the master then
/// hangs the slave up.
fn echo_until_unplugged(master: OwnedFd, stop: &AtomicBool) {
    let mut file = std::fs::File::from(master);
    let mut buf = [0u8; 256];
    while !stop.load(Ordering::SeqCst) {
        let mut pfd = libc::pollfd {
            fd: file.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: one valid pollfd for the duration of the call.
        let ready = unsafe { libc::poll(&mut pfd, 1, 20) };
        if ready <= 0 || pfd.revents & libc::POLLIN == 0 {
            continue;
        }
        match file.read(&mut buf) {
            Ok(n) if n > 0 => {
                if file.write_all(&buf[..n]).is_err() {
                    return;
                }
            }
            _ => return,
        }
    }
}

/// The agent host as this test plugs it: the link's presence, and one fixed
/// USB identity for the device behind it.
struct LinkProbe(PathBuf);

impl SerialPortProbe for LinkProbe {
    fn port_present(&self, port: &str) -> bool {
        Path::new(port) == self.0 && self.0.exists()
    }
    fn list_ports(&self) -> Vec<String> {
        if self.0.exists() {
            vec![self.0.to_string_lossy().into_owned()]
        } else {
            Vec::new()
        }
    }
    fn identity(&self, port: &str) -> Option<SerialDeviceIdentity> {
        self.port_present(port).then(|| SerialDeviceIdentity {
            vendor_id: "0403".into(),
            product_id: "6001".into(),
            serial_number: Some("LOOPBACK".into()),
        })
    }
}

/// Wait for a step matching `pred`.
async fn step(status: &mut ReopenStatusRx, pred: impl Fn(&SessionReconnectStatus) -> bool) {
    let seen = tokio::time::timeout(BOUND, async {
        loop {
            if status
                .borrow_and_update()
                .as_ref()
                .is_some_and(|s| pred(&s.status))
            {
                return;
            }
            status.changed().await.expect("status sender alive");
        }
    })
    .await;
    assert!(seen.is_ok(), "the expected reconnect step never came");
}

/// The output the worker forwards until `needle` is in it.
async fn output_until(
    notes: &mut mpsc::UnboundedReceiver<crate::protocol::messages::JsonRpcNotification>,
    needle: &[u8],
) {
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
}

/// The real serial backend behind a fake of the Linux FTDI driver (#7509):
/// after the adapter dropped while the port was open, the first write to the
/// reopened port leaves the host and is lost, unless the reopen flushed the
/// output queue. A connect after the first is a reopen; one whose settings
/// carry the reopen mark flushes (the real backend does, on the real port).
struct LosesFirstWriteAfterReopen {
    inner: Serial,
    opens: Arc<AtomicUsize>,
    lose_next_write: AtomicBool,
}

impl LosesFirstWriteAfterReopen {
    fn factory() -> ConnectionFactory {
        let opens = Arc::new(AtomicUsize::new(0));
        Arc::new(move || {
            Box::new(Self {
                inner: Serial::new(),
                opens: Arc::clone(&opens),
                lose_next_write: AtomicBool::new(false),
            }) as Box<dyn ConnectionType>
        })
    }
}

#[async_trait::async_trait]
impl ConnectionType for LosesFirstWriteAfterReopen {
    fn type_id(&self) -> &str {
        self.inner.type_id()
    }
    fn display_name(&self) -> &str {
        self.inner.display_name()
    }
    fn settings_schema(&self) -> SettingsSchema {
        self.inner.settings_schema()
    }
    fn capabilities(&self) -> Capabilities {
        self.inner.capabilities()
    }
    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        let reopen = self.opens.fetch_add(1, Ordering::SeqCst) > 0;
        let flushed = is_reopen_after_drop(&settings);
        self.lose_next_write
            .store(reopen && !flushed, Ordering::SeqCst);
        self.inner.connect(settings).await
    }
    async fn disconnect(&mut self) -> Result<(), SessionError> {
        self.inner.disconnect().await
    }
    fn is_connected(&self) -> bool {
        self.inner.is_connected()
    }
    fn interrupt_io(&self) {
        self.inner.interrupt_io();
    }
    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        if self.lose_next_write.swap(false, Ordering::SeqCst) {
            // Sent as far as the host can tell; the adapter never echoes it.
            return Ok(());
        }
        self.inner.write(data)
    }
    fn resize(&self, cols: u16, rows: u16) -> Result<(), SessionError> {
        self.inner.resize(cols, rows)
    }
    fn subscribe_output(&self) -> OutputReceiver {
        self.inner.subscribe_output()
    }
    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        None
    }
    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        None
    }
    fn serial_line_control(&self) -> Option<Arc<SerialLineControl>> {
        self.inner.serial_line_control()
    }
    fn serial_advisory(&self) -> Option<SerialPortAdvisory> {
        self.inner.serial_advisory()
    }
    fn end_cause(&self) -> Option<SessionEndCause> {
        self.inner.end_cause()
    }
}

fn block_on(test: impl std::future::Future<Output = ()>) {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("runtime")
        .block_on(test);
}

#[test]
fn the_first_echo_after_an_in_place_reopen_comes_back() {
    block_on(first_echo_after_reopen(
        "plain",
        Arc::new(|| Box::new(Serial::new()) as Box<dyn ConnectionType>),
    ));
}

/// #7509: on an adapter whose driver loses the first write after a reopen,
/// the reopen flushes the output queue, so the first echo still comes back.
#[test]
fn the_first_echo_after_a_reopen_survives_a_driver_that_loses_it_unflushed() {
    block_on(first_echo_after_reopen(
        "lossy",
        LosesFirstWriteAfterReopen::factory(),
    ));
}

/// `name` keeps the endpoints of tests running side by side apart.
async fn first_echo_after_reopen(name: &str, factory: ConnectionFactory) {
    let dir = tempfile::tempdir().expect("tempdir");
    let link = dir.path().join("ttyUSB0");
    let adapter = LoopbackAdapter::plug(&link);
    let port = link.to_string_lossy().into_owned();

    // Short backoff windows keep the test quick; the path is the real one.
    let policy = BackoffConfig {
        base_delay_ms: 50.0,
        jitter_ratio: 0.0,
        ..RECONNECT_POLICY
    };
    let mut connection = SerialReopen::with_policy(
        factory,
        Arc::new(LinkProbe(link.clone())),
        policy,
        Box::new(|| 0.0),
    );
    let daemon_status = connection.status_watch();
    let mut status = connection.status_watch();
    connection
        .connect(serde_json::json!({ "port": port, "baudRate": 115200 }))
        .await
        .expect("open the adapter");
    let endpoint =
        transport::session_endpoint(&format!("itest-7509-{name}-{}", std::process::id()));
    let mut listener = DaemonListener::bind(&endpoint).await.expect("bind");
    let output_rx = connection.subscribe_output();
    let daemon = tokio::spawn(async move {
        let _ = super::super::daemon_loop_with_reopen(
            "test-7509",
            Box::new(connection),
            output_rx,
            &mut listener,
            4096,
            None,
            Some(daemon_status),
        )
        .await;
        listener.cleanup();
    });

    let (tx, mut notes) = mpsc::unbounded_channel();
    let client = DaemonClient::connect("test-7509".into(), endpoint, tx)
        .await
        .expect("attach");
    let writer = client.writer_handle();

    // Before the unplug, the loopback echoes.
    DaemonClient::write_via_handle(&writer, b"hello1\r")
        .await
        .expect("write before the unplug");
    output_until(&mut notes, b"hello1\r").await;

    // Unplug: the reader sees the device go and the loop waits for it.
    adapter.unplug(&link);
    step(&mut status, |s| {
        matches!(s, SessionReconnectStatus::Waiting { .. })
    })
    .await;

    // Plug back in and type the moment the port is reopened.
    let _adapter = LoopbackAdapter::plug(&link);
    step(&mut status, |s| {
        matches!(s, SessionReconnectStatus::Reconnected { .. })
    })
    .await;
    DaemonClient::write_via_handle(&writer, b"back1\r")
        .await
        .expect("write right after the reopen");
    output_until(&mut notes, b"back1\r").await;

    daemon.abort();
}
