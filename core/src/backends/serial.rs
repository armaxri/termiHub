//! Serial port backend implementing [`ConnectionType`].
//!
//! Uses `serial2-tokio` for native async serial I/O. This is the canonical
//! implementation shared by both the desktop and agent crates.

use crate::connection::connect_progress::{self, ConnectStage};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::mpsc;
use tracing::{debug, info, warn};

use crate::config::SerialConfig;
use crate::connection::{
    Capabilities, ConnectionType, EndCauseSlot, FieldType, OutputReceiver, OutputSender,
    SelectOption, SerialLineControl, SerialLinePort, SerialPortAdvisory, SessionEndCause,
    SettingsField, SettingsGroup, SettingsSchema,
};
use crate::errors::SessionError;
use crate::files::FileBrowser;
use crate::monitoring::MonitoringProvider;
use crate::session::serial::{open_serial_port, parse_serial_config};
use crate::session::serial_lock::{check_port_prober_advisory, SerialPortLock};
use crate::session::serial_trace::{
    SerialTrace, TracePoint, TtyQueueDepths, QUEUE_CHECKS_AFTER_WRITE,
};

use crate::output::early::EarlyOutput;
use tokio_util::sync::CancellationToken;

/// Channel capacity for write data sent to the serial writer task.
const WRITE_CHANNEL_CAPACITY: usize = 256;

/// Serial port backend using `serial2-tokio`, implementing [`ConnectionType`].
///
/// # Lifecycle
///
/// 1. Create with [`Serial::new()`] (disconnected state).
/// 2. Call [`connect()`](ConnectionType::connect) with settings JSON.
/// 3. Use [`write()`](ConnectionType::write),
///    [`subscribe_output()`](ConnectionType::subscribe_output) for I/O.
/// 4. Call [`disconnect()`](ConnectionType::disconnect) to clean up.
pub struct Serial {
    /// State is `None` when disconnected, `Some` when connected.
    state: Option<ConnectedState>,
    /// The output sender is stored so `subscribe_output()` can replace
    /// the channel. The reader task picks up the new sender on its next send.
    output_tx: Arc<Mutex<Option<OutputSender>>>,
    /// Holds the output produced between `connect` and the first
    /// `subscribe_output()`, so it reaches that subscriber (#4719).
    early_output: EarlyOutput,
}

/// Internal state of an active serial connection.
struct ConnectedState {
    /// Send bytes to the serial port writer task.
    write_tx: mpsc::Sender<Vec<u8>>,
    /// Background task reading from the serial port.
    reader_task: tokio::task::JoinHandle<()>,
    /// Background task writing to the serial port.
    writer_task: tokio::task::JoinHandle<()>,
    /// `true` while the reader task is running (i.e. port is alive).
    alive: Arc<AtomicBool>,
    /// Why the port ended on its own (#5783): the reader or writer records
    /// [`SessionEndCause::DeviceGone`] when the port is lost.
    end_cause: EndCauseSlot,
    /// BREAK / DTR / RTS control of the open port (#6753).
    line_control: Arc<SerialLineControl>,
    /// Exclusive hold on the port (#7109): released when this state is
    /// dropped, by [`disconnect()`](ConnectionType::disconnect) or otherwise.
    _port_lock: Option<Arc<SerialPortLock>>,
    /// ModemManager may take the first bytes after this open (#7497).
    advisory: Option<SerialPortAdvisory>,
    /// Set to `true` by a graceful [`disconnect()`](ConnectionType::disconnect)
    /// before the state is dropped, so the [`Drop`] guard below becomes a no-op.
    /// The graceful path and the guard must never both abort the tasks.
    disconnected: bool,
}

impl Drop for ConnectedState {
    /// Best-effort synchronous teardown for CORE-020: guarantees the detached
    /// reader/writer tasks are aborted (releasing the serial port they hold via
    /// their `Arc<SerialPort>` clones) even when the connected state is dropped
    /// WITHOUT a graceful [`disconnect()`](ConnectionType::disconnect) — a panic
    /// between spawn and store, an early `?` return, or a manager that forgets.
    ///
    /// Aborting a [`JoinHandle`](tokio::task::JoinHandle) is synchronous and
    /// non-blocking (it just flags the task for cancellation), so it is safe to
    /// do directly in `Drop`: no runtime is awaited and nothing blocks — which is
    /// mandatory because `Drop` can run on a tokio worker thread where a
    /// `block_on` would panic or deadlock. `abort()` cannot panic.
    ///
    /// When [`disconnect()`](ConnectionType::disconnect) already ran it set
    /// `disconnected = true` and this is a no-op, so the graceful path and this
    /// guard never both tear the tasks down.
    fn drop(&mut self) {
        if self.disconnected {
            return;
        }
        self.alive.store(false, Ordering::SeqCst);
        self.reader_task.abort();
        self.writer_task.abort();
    }
}

impl Serial {
    /// Create a new disconnected `Serial` instance.
    pub fn new() -> Self {
        Self {
            state: None,
            output_tx: Arc::new(Mutex::new(None)),
            early_output: EarlyOutput::new(),
        }
    }
}

impl Default for Serial {
    fn default() -> Self {
        Self::new()
    }
}

/// The baud rates the picker offers (#6931): the classic modem rates, the
/// standard termios ladder, and the fast rates of ESP32/ESP8266 boot logs
/// (74880) and flashing, and of Rockchip/Allwinner consoles (1500000). Any
/// other positive rate can still be typed as a custom value.
pub const COMMON_BAUD_RATES: &[u32] = &[
    300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400, 250000, 460800,
    500000, 921600, 1000000, 1500000, 2000000, 3000000,
];

fn baud_rate_options() -> Vec<SelectOption> {
    COMMON_BAUD_RATES
        .iter()
        .map(|&v| SelectOption {
            value: v.to_string(),
            label: v.to_string(),
            description: None,
        })
        .collect()
}

fn data_bits_options() -> Vec<SelectOption> {
    ["5", "6", "7", "8"]
        .iter()
        .map(|&v| SelectOption {
            value: v.to_string(),
            label: v.to_string(),
            description: None,
        })
        .collect()
}

fn stop_bits_options() -> Vec<SelectOption> {
    ["1", "2"]
        .iter()
        .map(|&v| SelectOption {
            value: v.to_string(),
            label: v.to_string(),
            description: None,
        })
        .collect()
}

fn parity_options() -> Vec<SelectOption> {
    vec![
        SelectOption {
            value: "none".to_string(),
            label: "None".to_string(),
            description: None,
        },
        SelectOption {
            value: "odd".to_string(),
            label: "Odd".to_string(),
            description: None,
        },
        SelectOption {
            value: "even".to_string(),
            label: "Even".to_string(),
            description: None,
        },
    ]
}

fn flow_control_options() -> Vec<SelectOption> {
    vec![
        SelectOption {
            value: "none".to_string(),
            label: "None".to_string(),
            description: None,
        },
        SelectOption {
            value: "hardware".to_string(),
            label: "Hardware (RTS/CTS)".to_string(),
            description: None,
        },
        SelectOption {
            value: "software".to_string(),
            label: "Software (XON/XOFF)".to_string(),
            description: None,
        },
    ]
}

/// The real port's line operations (#6753), behind the seam
/// [`SerialLineControl`] is tested through.
impl SerialLinePort for serial2_tokio::SerialPort {
    fn set_break(&self, on: bool) -> std::io::Result<()> {
        serial2_tokio::SerialPort::set_break(self, on)
    }
    fn set_dtr(&self, on: bool) -> std::io::Result<()> {
        serial2_tokio::SerialPort::set_dtr(self, on)
    }
    fn set_rts(&self, on: bool) -> std::io::Result<()> {
        serial2_tokio::SerialPort::set_rts(self, on)
    }
    fn read_dsr(&self) -> std::io::Result<bool> {
        serial2_tokio::SerialPort::read_dsr(self)
    }
    fn read_cts(&self) -> std::io::Result<bool> {
        serial2_tokio::SerialPort::read_cts(self)
    }
    fn read_cd(&self) -> std::io::Result<bool> {
        serial2_tokio::SerialPort::read_cd(self)
    }
    fn read_ri(&self) -> std::io::Result<bool> {
        serial2_tokio::SerialPort::read_ri(self)
    }
    /// Every platform reconfigures the open port in place (#6931, #6944).
    fn can_set_baud_rate(&self) -> bool {
        true
    }
    fn set_baud_rate(&self, baud_rate: u32) -> std::io::Result<()> {
        switch_baud_rate(self, baud_rate)
    }
}

/// An open port whose settings can be read and rewritten through a shared
/// reference: the seam [`switch_baud_rate`] is tested through without a
/// device.
trait PortConfiguration {
    /// The port's full line settings.
    type Settings: Clone;
    fn get_configuration(&self) -> std::io::Result<Self::Settings>;
    fn set_configuration(&self, settings: &Self::Settings) -> std::io::Result<()>;
    fn with_baud_rate(settings: &mut Self::Settings, baud_rate: u32) -> std::io::Result<()>;
}

/// `set_configuration` takes `&self` since `serial2-tokio` 0.1.27 (upstreamed
/// from termiHub's former fork, #6944), so the port is reconfigured while the
/// reader and writer tasks share it. On Windows this is `SetCommState` on the
/// open handle, on Unix `tcsetattr` (and macOS's `IOSSIOSPEED`) on the open
/// descriptor.
impl PortConfiguration for serial2_tokio::SerialPort {
    type Settings = serial2_tokio::Settings;
    fn get_configuration(&self) -> std::io::Result<Self::Settings> {
        serial2_tokio::SerialPort::get_configuration(self)
    }
    fn set_configuration(&self, settings: &Self::Settings) -> std::io::Result<()> {
        serial2_tokio::SerialPort::set_configuration(self, settings)
    }
    fn with_baud_rate(settings: &mut Self::Settings, baud_rate: u32) -> std::io::Result<()> {
        settings.set_baud_rate(baud_rate)
    }
}

/// Switch an open port to `baud_rate`, keeping its other settings (#6931).
///
/// If the device refuses the rate, the previous settings are written back:
/// macOS applies a placeholder speed before the custom-speed ioctl, and a
/// Windows driver may have taken part of the DCB, so a refusal would otherwise
/// leave the port at neither rate.
fn switch_baud_rate<P: PortConfiguration + ?Sized>(
    port: &P,
    baud_rate: u32,
) -> std::io::Result<()> {
    let previous = port.get_configuration()?;
    let mut settings = previous.clone();
    P::with_baud_rate(&mut settings, baud_rate)?;
    if let Err(e) = port.set_configuration(&settings) {
        let _ = port.set_configuration(&previous);
        return Err(e);
    }
    Ok(())
}

/// Minimal async byte-source abstraction for the serial reader loop.
///
/// Extracted so [`run_serial_reader`] can be unit-tested with an injected mock
/// instead of a real serial port, which would require hardware.
#[async_trait::async_trait]
trait SerialByteReader: Send + Sync {
    /// Read available bytes into `buf`, returning the number read (`0` = EOF).
    async fn read_bytes(&self, buf: &mut [u8]) -> std::io::Result<usize>;
}

#[async_trait::async_trait]
impl SerialByteReader for serial2_tokio::SerialPort {
    async fn read_bytes(&self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.read(buf).await
    }
}

/// Read from the serial port until EOF or a fatal error, forwarding bytes to
/// the current output subscriber.
///
/// On exit — whether the port reported EOF (`Ok(0)`) or a fatal I/O error
/// (device removed, cable unplugged, broken pipe) — the stored output sender is
/// cleared. Dropping the sender closes the output channel, which is how the
/// desktop session manager detects the session ended and emits `terminal-exit`,
/// flipping the tab out of the connected (green) state and showing the
/// disconnect overlay. Without this drop a vanished COM/serial port left the tab
/// green forever with no notification ([#1824]).
///
/// This mirrors the local-shell backend, whose reader thread clears its sender
/// on exit for exactly the same reason. Transient `TimedOut` / `WouldBlock`
/// errors are ignored so a merely quiet port is not mistaken for a lost one.
///
/// [#1824]: https://github.com/armaxri/termiHub/issues/1824
///
/// `trace` logs the first bytes read from the port (#7440, [`SerialTrace`]).
async fn run_serial_reader<R: SerialByteReader>(
    port_reader: Arc<R>,
    output_tx: Arc<Mutex<Option<OutputSender>>>,
    alive: Arc<AtomicBool>,
    end_cause: EndCauseSlot,
    trace: Option<Arc<SerialTrace>>,
) {
    if let Some(trace) = &trace {
        // The reader is up on this descriptor (#7509): after an in-place
        // reopen, a read that never comes shows against this point.
        trace.note("core.reader_start", None);
    }
    let mut buf = [0u8; 1024];
    loop {
        match port_reader.read_bytes(&mut buf).await {
            Ok(0) => {
                end_cause.record(SessionEndCause::DeviceGone);
                break;
            }
            Ok(n) => {
                if let Some(trace) = &trace {
                    trace.record(TracePoint::PortRead, &buf[..n]);
                }
                let data = buf[..n].to_vec();
                // Clone the sender out before any await — MutexGuard is not Send.
                let sender = {
                    let Ok(guard) = output_tx.lock() else {
                        break;
                    };
                    guard.clone()
                };
                match sender {
                    Some(s) => {
                        if s.send(data).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            Err(e)
                if e.kind() == std::io::ErrorKind::TimedOut
                    || e.kind() == std::io::ErrorKind::WouldBlock =>
            {
                continue
            }
            Err(_) => {
                // The port is gone (#5783): say so before the output ends.
                end_cause.record(SessionEndCause::DeviceGone);
                break;
            }
        }
    }

    // Port is gone or closed: mark it dead and drop the stored output sender so
    // the session manager observes the channel close and surfaces the disconnect
    // (tab dot leaves green + disconnect overlay). See the doc comment above.
    alive.store(false, Ordering::SeqCst);
    if let Ok(mut guard) = output_tx.lock() {
        *guard = None;
    }
}

/// Minimal async byte-sink abstraction for the serial writer loop.
///
/// Extracted alongside [`SerialByteReader`] so [`run_serial_writer`] can be
/// unit-tested with an injected mock instead of a real serial port, which would
/// require hardware.
#[async_trait::async_trait]
trait SerialByteWriter: Send + Sync {
    /// Write all of `buf` to the serial port.
    async fn write_all_bytes(&self, buf: &[u8]) -> std::io::Result<()>;
}

#[async_trait::async_trait]
impl SerialByteWriter for serial2_tokio::SerialPort {
    async fn write_all_bytes(&self, buf: &[u8]) -> std::io::Result<()> {
        self.write_all(buf).await
    }
}

/// Drain the write channel and forward each chunk to the serial port until the
/// channel closes or a write fails.
///
/// A write failure means the port is gone or errored (device removed, adapter
/// faulted, cable pulled). The writer task previously *swallowed* that error
/// (`if port_writer.write_all(&data).await.is_err() { break; }`) and exited
/// silently, leaving `alive` set and the stored output sender in place — so
/// [`is_connected`](ConnectionType::is_connected) kept reporting the session live
/// while every byte written vanished into a dead port ([CORE-018], the same
/// silent-input-loss mode as the SSH shell-write finding).
///
/// Now a failed write tears the session down the same way a lost read does: mark
/// the port dead and drop the stored output sender so the session manager
/// observes the output channel close and surfaces the disconnect (tab dot leaves
/// green + disconnect overlay). This mirrors [`run_serial_reader`] and the SSH
/// backend's `alive`-flag convention. The same teardown runs when the write
/// channel closes (the session is being dropped), which is harmless.
///
/// `trace` logs the first bytes written to the port (#7440, [`SerialTrace`])
/// and the tty's queues after each of them (#7509, [`WriteTrace`]).
///
/// [CORE-018]: silent serial write-error swallowing.
async fn run_serial_writer<W: SerialByteWriter>(
    port_writer: Arc<W>,
    mut write_rx: mpsc::Receiver<Vec<u8>>,
    output_tx: Arc<Mutex<Option<OutputSender>>>,
    alive: Arc<AtomicBool>,
    end_cause: EndCauseSlot,
    trace: Option<WriteTrace>,
) {
    while let Some(data) = write_rx.recv().await {
        if let Err(e) = port_writer.write_all_bytes(&data).await {
            warn!(error = %e, "serial write failed; marking session disconnected");
            end_cause.record(SessionEndCause::DeviceGone);
            break;
        }
        if let Some(trace) = &trace {
            trace.written(&data);
        }
    }

    // Either a write failed (port lost) or the write channel closed (session
    // teardown): mark the port dead and drop the stored output sender so the
    // disconnect is surfaced. See the doc comment above.
    alive.store(false, Ordering::SeqCst);
    if let Ok(mut guard) = output_tx.lock() {
        *guard = None;
    }
}

/// Reads the open port's tty queue depths (#7509); `None` once the port is
/// closed or where the platform does not tell.
type QueueProbe = Arc<dyn Fn() -> Option<TtyQueueDepths> + Send + Sync>;

/// The writer's part of the first-bytes trace: each traced write, then the
/// tty's queues at [`QUEUE_CHECKS_AFTER_WRITE`] after it (#7509). Together
/// with `core.port_read` they tell whether a lost echo never left the host
/// (unsent stays up), reached the tty but was not read (unread stays up), or
/// never came back to the tty at all (both empty).
#[derive(Clone)]
struct WriteTrace {
    trace: Arc<SerialTrace>,
    queues: Option<QueueProbe>,
}

impl WriteTrace {
    /// Trace `data` as written; when it was logged, check the queues after it
    /// on a task of its own, so the next write is not held up.
    fn written(&self, data: &[u8]) {
        if !self.trace.record(TracePoint::PortWrite, data) {
            return;
        }
        let Some(queues) = self.queues.clone() else {
            return;
        };
        let trace = Arc::clone(&self.trace);
        tokio::spawn(async move {
            let mut waited = std::time::Duration::ZERO;
            for after in QUEUE_CHECKS_AFTER_WRITE {
                tokio::time::sleep(after.saturating_sub(waited)).await;
                waited = after;
                trace.note_after_write(after, queues());
            }
        });
    }
}

/// Settings key that marks a connect as the **reopen** of a port that dropped
/// (#7509). The reconnect paths set it ([`mark_reopen_after_drop`]): the agent's
/// in-place reopen and the desktop's direct-serial redrive. It is never shown or
/// saved; [`Serial::connect`](ConnectionType::connect) reads it to flush the
/// output queue of the reopened port (see [`flush_output_after_reopen`]).
pub const REOPEN_AFTER_DROP_KEY: &str = "reopenAfterDrop";

/// Mark `settings` as the reopen of a port that dropped (#7509).
pub fn mark_reopen_after_drop(settings: &mut serde_json::Value) {
    if let Some(map) = settings.as_object_mut() {
        map.insert(REOPEN_AFTER_DROP_KEY.to_string(), true.into());
    }
}

/// Whether `settings` mark a reopen after a drop (#7509).
pub fn is_reopen_after_drop(settings: &serde_json::Value) -> bool {
    settings
        .get(REOPEN_AFTER_DROP_KEY)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

/// Flush the output queue of a port that was just reopened after a drop
/// (#7509), before anything is written to it.
///
/// Linux's FTDI driver (`ftdi_sio`) loses the first write after the adapter
/// disconnected while the tty was held open: on a Raspberry Pi with an FT232R
/// TX↔RX loopback, the first bytes written after the in-place reopen left the
/// host (`TIOCOUTQ` 0) and never came back, while every later write echoed. A
/// plain open after a full close does not show it. Closing and opening again,
/// waiting longer before the open, `tcdrain` or a zero-length write do not
/// help; one `tcflush(TCOFLUSH)` right after the reopen does (the replay
/// script and its results are on #7509). The queue is empty at that point, so
/// the flush discards nothing a user typed.
///
/// Unix only: there is no evidence of this on Windows. Best effort: a refused
/// flush is logged and the session goes on.
#[cfg(unix)]
fn flush_output_after_reopen(port: &serial2_tokio::SerialPort, path: &str) {
    match port.discard_output_buffer() {
        Ok(()) => debug!(port = path, "flushed the reopened port's output queue"),
        Err(e) => {
            warn!(port = path, error = %e, "could not flush the reopened port's output queue")
        }
    }
}

/// Settings key of the serial "Local echo" switch (#7110).
pub const LOCAL_ECHO_KEY: &str = "localEcho";

/// The serial "Local echo" switch (#7110): **off by default**.
///
/// The backend never reads it: the terminal applies it client-side, writing
/// what the user types or pastes to the screen as it is sent. It is in the
/// schema so the connection editor (desktop and agent-hosted serial) offers
/// it and the saved connection carries it.
fn local_echo_field() -> SettingsField {
    SettingsField {
        key: LOCAL_ECHO_KEY.to_string(),
        label: "Local echo".to_string(),
        description: Some("Show what you type for devices that do not echo it".to_string()),
        help_text: Some(
            concat!(
                "Off by default. Turn it on for a device that does not send back what it ",
                "receives (AT-command modems, many bootloaders and microcontroller command ",
                "parsers): termiHub then writes typed and pasted text to the terminal as it ",
                "is sent, and Enter starts a new line.\n\n",
                "Leave it off for a device that echoes, such as a Linux login console or a ",
                "shell: with both on, every character shows twice. Switch it for the open ",
                "tab with Local echo in the tab's serial menu, next to Line ending (CR, LF ",
                "or CR+LF), which changes what Enter sends.",
            )
            .to_string(),
        ),
        field_type: FieldType::Boolean,
        required: false,
        default: Some(serde_json::json!(false)),
        placeholder: None,
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

/// The serial "Auto-reconnect" switch (#5390): **on by default**, like Tera
/// Term's COM-port auto-reconnect.
fn auto_reconnect_field() -> SettingsField {
    SettingsField {
        key: crate::connection::AUTO_RECONNECT_KEY.to_string(),
        label: "Auto-reconnect".to_string(),
        description: Some("Reopen the port when the device comes back".to_string()),
        help_text: Some(
            concat!(
                "On by default. When the port disappears (a USB adapter is unplugged or ",
                "re-enumerates), termiHub keeps the tab and checks for the port with a ",
                "growing pause (up to 10 attempts, pauses of at most 30 s). When the same ",
                "port is back it is reopened with the saved line settings. Stop the retry ",
                "with Cancel on the reconnect strip.\n\n",
                "Only the configured port is reopened. Where termiHub can read the USB ",
                "identity (Linux), a different adapter that appears under the same name ",
                "is not opened.",
            )
            .to_string(),
        ),
        field_type: FieldType::Boolean,
        required: false,
        default: Some(serde_json::json!(
            crate::connection::auto_reconnect_default_for("serial")
        )),
        placeholder: None,
        supports_env_expansion: false,
        supports_tilde_expansion: false,
        visible_when: None,
    }
}

#[async_trait::async_trait]
impl ConnectionType for Serial {
    fn type_id(&self) -> &str {
        "serial"
    }

    fn display_name(&self) -> &str {
        "Serial port"
    }

    fn settings_schema(&self) -> SettingsSchema {
        SettingsSchema {
            groups: vec![SettingsGroup {
                collapsed: false,
                key: "serial".to_string(),
                label: "Serial port".to_string(),
                fields: vec![
                    SettingsField {
                        key: "port".to_string(),
                        label: "Port".to_string(),
                        description: Some(
                            "Select a detected serial port, or type a device path directly."
                                .to_string(),
                        ),
                        help_text: None,
                        field_type: FieldType::SerialPort,
                        required: true,
                        default: None,
                        placeholder: if cfg!(windows) {
                            Some("COM3".to_string())
                        } else {
                            Some("/dev/ttyUSB0".to_string())
                        },
                        supports_env_expansion: true,
                        supports_tilde_expansion: false,
                        visible_when: None,
                    },
                    SettingsField {
                        key: "baudRate".to_string(),
                        label: "Baud rate".to_string(),
                        description: None,
                        help_text: None,
                        field_type: FieldType::BaudRate {
                            options: baud_rate_options(),
                        },
                        required: true,
                        default: Some(serde_json::json!("115200")),
                        placeholder: None,
                        supports_env_expansion: false,
                        supports_tilde_expansion: false,
                        visible_when: None,
                    },
                    SettingsField {
                        key: "dataBits".to_string(),
                        label: "Data bits".to_string(),
                        description: None,
                        help_text: None,
                        field_type: FieldType::Select {
                            options: data_bits_options(),
                        },
                        required: true,
                        default: Some(serde_json::json!("8")),
                        placeholder: None,
                        supports_env_expansion: false,
                        supports_tilde_expansion: false,
                        visible_when: None,
                    },
                    SettingsField {
                        key: "stopBits".to_string(),
                        label: "Stop bits".to_string(),
                        description: None,
                        help_text: None,
                        field_type: FieldType::Select {
                            options: stop_bits_options(),
                        },
                        required: true,
                        default: Some(serde_json::json!("1")),
                        placeholder: None,
                        supports_env_expansion: false,
                        supports_tilde_expansion: false,
                        visible_when: None,
                    },
                    SettingsField {
                        key: "parity".to_string(),
                        label: "Parity".to_string(),
                        description: None,
                        help_text: None,
                        field_type: FieldType::Select {
                            options: parity_options(),
                        },
                        required: true,
                        default: Some(serde_json::json!("none")),
                        placeholder: None,
                        supports_env_expansion: false,
                        supports_tilde_expansion: false,
                        visible_when: None,
                    },
                    SettingsField {
                        key: "flowControl".to_string(),
                        label: "Flow control".to_string(),
                        description: None,
                        help_text: None,
                        field_type: FieldType::Select {
                            options: flow_control_options(),
                        },
                        required: true,
                        default: Some(serde_json::json!("none")),
                        placeholder: None,
                        supports_env_expansion: false,
                        supports_tilde_expansion: false,
                        visible_when: None,
                    },
                    local_echo_field(),
                    auto_reconnect_field(),
                ],
            }],
        }
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: false,
            graphical: false,
            resize: false,
            persistent: true,
            terminal: true,
            // Serial has no port-forwarding mechanism.
            tunneling: false,
        }
    }

    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        if self.state.is_some() {
            return Err(SessionError::AlreadyExists("Already connected".to_string()));
        }

        // Deserialize into the shared typed [`SerialConfig`] rather than pulling
        // fields out by hand. The numeric framing fields (`baudRate`/`dataBits`/
        // `stopBits`) accept either a JSON number — stored/agent-forwarded configs
        // and `docs/remote-protocol.md` carry them that way — or a numeric string,
        // which the schema form's `Select` widgets emit. A present but non-numeric
        // value is **rejected here** instead of silently defaulting: the previous
        // `.as_str().parse().ok().unwrap_or(default)` path dropped a JSON-number
        // baud/data-bits back to the default before the hardened
        // [`parse_serial_config`] gate ever saw it, mis-framing the port with no
        // error (#2351). `parse_serial_config` remains the final validation gate.
        let reopen_after_drop = is_reopen_after_drop(&settings);
        let config: SerialConfig = serde_json::from_value(settings).map_err(|e| {
            SessionError::InvalidConfig(format!("invalid serial configuration: {e}"))
        })?;
        let config = config.expand();
        let parsed = parse_serial_config(&config)?;

        info!(port = %parsed.port, baud_rate = parsed.baud_rate, "Opening serial port");

        connect_progress::report(
            ConnectStage::OpenPort,
            Some(format!(
                "Opening {} at {} baud",
                parsed.port, parsed.baud_rate
            )),
        );
        let (port_handle, port_lock) = open_serial_port(&parsed)?;
        // Before the reader and writer exist, so nothing typed can be flushed.
        #[cfg(unix)]
        if reopen_after_drop {
            flush_output_after_reopen(&port_handle, &parsed.port);
        }
        #[cfg(not(unix))]
        let _ = reopen_after_drop;
        // A root prober such as ModemManager can still open the port (#7497).
        let advisory = check_port_prober_advisory(&parsed.port);
        // The first bytes each way, timed from here (#7440); `None` unless the
        // `serial_trace` target is asked for by name.
        let trace = SerialTrace::begin(parsed.port.clone());
        let port_lock = Arc::new(port_lock);
        let write_trace = trace.clone().map(|trace| {
            trace.note("core.port_open", port_lock.queue_depths());
            // Weak, so a check still pending after a disconnect does not hold
            // the port's exclusive lock.
            let lock = Arc::downgrade(&port_lock);
            let queues: QueueProbe =
                Arc::new(move || lock.upgrade().and_then(|lock| lock.queue_depths()));
            WriteTrace {
                trace,
                queues: Some(queues),
            }
        });
        connect_progress::report(ConnectStage::Session, None);
        let port = Arc::new(port_handle);
        let line_control = Arc::new(
            SerialLineControl::new(
                port.clone(),
                parsed.flow_control == serial2::FlowControl::RtsCts,
            )
            .with_baud_rate(parsed.baud_rate),
        );

        let alive = Arc::new(AtomicBool::new(true));
        let end_cause = EndCauseSlot::new();

        // Set up the output channel. Its receiver is kept for the first subscriber, so output produced
        // before anyone subscribes waits there instead of being dropped (#4719).
        self.early_output.open(&self.output_tx);

        // Reader task: async reads forwarded to the output channel. On exit it
        // drops the stored output sender so a lost port surfaces as a disconnect
        // (see `run_serial_reader`).
        let reader_task = tokio::spawn(run_serial_reader(
            port.clone(),
            self.output_tx.clone(),
            alive.clone(),
            end_cause.clone(),
            trace.clone(),
        ));

        // Writer task: drains the write channel and sends to the serial port. On
        // a write failure it marks the session dead and drops the output sender
        // so a lost/errored port surfaces as a disconnect instead of silently
        // swallowing input (see `run_serial_writer`, CORE-018).
        let port_writer = port.clone();
        let (write_tx, write_rx) = mpsc::channel::<Vec<u8>>(WRITE_CHANNEL_CAPACITY);
        let writer_task = tokio::spawn(run_serial_writer(
            port_writer,
            write_rx,
            self.output_tx.clone(),
            alive.clone(),
            end_cause.clone(),
            write_trace,
        ));

        self.state = Some(ConnectedState {
            write_tx,
            reader_task,
            writer_task,
            alive,
            end_cause,
            line_control,
            _port_lock: Some(port_lock),
            advisory,
            disconnected: false,
        });

        Ok(())
    }

    /// Connect, honoring the cancellation token (PARITY-007). Opening a serial
    /// port is fast and synchronous, so there is no long await to interrupt
    /// mid-connect; an *already*-cancelled token still short-circuits before
    /// the port is opened, so cancellation is uniform across every backend.
    async fn connect_cancellable(
        &mut self,
        settings: serde_json::Value,
        cancel: Option<CancellationToken>,
    ) -> Result<(), SessionError> {
        super::race_connect(cancel, self.connect(settings)).await
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        if let Some(mut state) = self.state.take() {
            // Mark the graceful path so the `Drop` guard on `state` (which runs
            // when it goes out of scope at the end of this block) does not abort
            // the tasks a second time (CORE-020 double-teardown guard).
            state.disconnected = true;
            state.alive.store(false, Ordering::SeqCst);
            state.reader_task.abort();
            state.writer_task.abort();
            if let Ok(mut guard) = self.output_tx.lock() {
                *guard = None;
            }
            self.early_output.clear();
            debug!("Serial port disconnected");
        }
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.state
            .as_ref()
            .is_some_and(|s| s.alive.load(Ordering::SeqCst))
    }

    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| SessionError::NotRunning("Not connected".to_string()))?;
        // A full queue (the device holds the line off, e.g. CTS low) is
        // retryable, not a dead session (#7317): the caller is held back until
        // there is room instead of its input being dropped.
        crate::connection::input_queue::queue_input(&state.write_tx, data)
    }

    /// A tab close while a caller waits for room in the input queue (#7317):
    /// the session reads as gone at once, so the wait ends and the close goes on.
    fn interrupt_io(&self) {
        if let Some(state) = self.state.as_ref() {
            state.alive.store(false, Ordering::SeqCst);
        }
    }

    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
        Ok(())
    }

    fn subscribe_output(&self) -> OutputReceiver {
        self.early_output.subscribe(&self.output_tx)
    }

    /// [`SessionEndCause::DeviceGone`] once the port was lost (#5783); `None`
    /// while it is open and after a deliberate disconnect.
    fn end_cause(&self) -> Option<SessionEndCause> {
        self.state.as_ref().and_then(|s| s.end_cause.get())
    }

    /// The ModemManager advisory of the open port (#7497); `None` while
    /// disconnected.
    fn serial_advisory(&self) -> Option<SerialPortAdvisory> {
        self.state.as_ref().and_then(|s| s.advisory.clone())
    }

    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        None
    }

    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        None
    }

    /// The open port's BREAK / DTR / RTS control (#6753); `None` while
    /// disconnected.
    fn serial_line_control(&self) -> Option<Arc<SerialLineControl>> {
        self.state.as_ref().map(|s| s.line_control.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection::validate_settings;

    #[test]
    fn type_id() {
        let serial = Serial::new();
        assert_eq!(serial.type_id(), "serial");
    }

    #[test]
    fn display_name() {
        let serial = Serial::new();
        assert_eq!(serial.display_name(), "Serial port");
    }

    #[test]
    fn capabilities() {
        let serial = Serial::new();
        let caps = serial.capabilities();
        assert!(!caps.resize);
        assert!(!caps.monitoring);
        assert!(!caps.file_browser);
        assert!(caps.persistent);
    }

    #[test]
    fn not_connected_initially() {
        let serial = Serial::new();
        assert!(!serial.is_connected());
    }

    #[test]
    fn schema_has_all_fields() {
        let serial = Serial::new();
        let schema = serial.settings_schema();
        assert_eq!(schema.groups.len(), 1);
        let fields = &schema.groups[0].fields;
        let keys: Vec<&str> = fields.iter().map(|f| f.key.as_str()).collect();
        assert!(keys.contains(&"port"));
        assert!(keys.contains(&"baudRate"));
        assert!(keys.contains(&"dataBits"));
        assert!(keys.contains(&"stopBits"));
        assert!(keys.contains(&"parity"));
        assert!(keys.contains(&"flowControl"));
        assert!(keys.contains(&"autoReconnect"));
        assert!(keys.contains(&"localEcho"));
        assert_eq!(keys.len(), 8);
    }

    #[test]
    fn schema_local_echo_is_off_by_default() {
        // #7110: a device that echoes must not show every character twice, so
        // local echo is opt-in, and its help says when to leave it off.
        let schema = Serial::new().settings_schema();
        let field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == LOCAL_ECHO_KEY)
            .expect("localEcho field");
        assert!(matches!(field.field_type, FieldType::Boolean));
        assert_eq!(field.default, Some(serde_json::json!(false)));
        assert!(!field.required);
        let help = field.help_text.as_deref().expect("localEcho help");
        assert!(
            help.contains("twice"),
            "help warns about double echo: {help}"
        );
        assert!(
            help.contains("Line ending"),
            "help names the line ending switch: {help}"
        );
    }

    #[test]
    fn connect_config_accepts_local_echo() {
        // The backend ignores the client-side flag; a saved connection that
        // carries it still parses into the serial configuration.
        let config: SerialConfig = serde_json::from_value(serde_json::json!({
            "port": "/dev/ttyUSB0",
            "baudRate": "115200",
            "localEcho": true,
        }))
        .expect("a localEcho flag must not break the serial config");
        assert_eq!(config.port, "/dev/ttyUSB0");
        assert_eq!(config.baud_rate, 115200);
    }

    #[test]
    fn schema_auto_reconnect_is_on_by_default() {
        // #5390: serial reopens its port after a drop unless switched off.
        let schema = Serial::new().settings_schema();
        let field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "autoReconnect")
            .expect("autoReconnect field");
        assert!(matches!(field.field_type, FieldType::Boolean));
        assert_eq!(field.default, Some(serde_json::json!(true)));
    }

    #[test]
    fn schema_port_field_properties() {
        let serial = Serial::new();
        let schema = serial.settings_schema();
        let port_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "port")
            .unwrap();
        assert!(port_field.required);
        assert!(port_field.supports_env_expansion);
        assert!(!port_field.supports_tilde_expansion);
        assert!(matches!(port_field.field_type, FieldType::SerialPort));
    }

    #[test]
    fn schema_baud_rate_has_options() {
        let serial = Serial::new();
        let schema = serial.settings_schema();
        let baud_field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "baudRate")
            .unwrap();
        if let FieldType::BaudRate { options } = &baud_field.field_type {
            let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
            // The full common list (#6931), ascending, including the ESP32
            // boot-log rate and the Rockchip console rate.
            for rate in [
                "300", "9600", "74880", "115200", "921600", "1500000", "3000000",
            ] {
                assert!(values.contains(&rate), "missing {rate}");
            }
            assert_eq!(values.len(), COMMON_BAUD_RATES.len());
            assert!(COMMON_BAUD_RATES.windows(2).all(|w| w[0] < w[1]));
        } else {
            panic!("expected BaudRate field type for baudRate");
        }
        assert_eq!(baud_field.default, Some(serde_json::json!("115200")));
    }

    #[test]
    fn schema_data_bits_has_correct_options() {
        let serial = Serial::new();
        let schema = serial.settings_schema();
        let field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "dataBits")
            .unwrap();
        if let FieldType::Select { options } = &field.field_type {
            let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
            assert_eq!(values, vec!["5", "6", "7", "8"]);
        } else {
            panic!("expected Select field type for dataBits");
        }
        assert_eq!(field.default, Some(serde_json::json!("8")));
    }

    #[test]
    fn schema_parity_has_correct_options() {
        let serial = Serial::new();
        let schema = serial.settings_schema();
        let field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "parity")
            .unwrap();
        if let FieldType::Select { options } = &field.field_type {
            let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
            assert_eq!(values, vec!["none", "odd", "even"]);
        } else {
            panic!("expected Select field type for parity");
        }
        assert_eq!(field.default, Some(serde_json::json!("none")));
    }

    #[test]
    fn schema_flow_control_has_correct_options() {
        let serial = Serial::new();
        let schema = serial.settings_schema();
        let field = schema.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "flowControl")
            .unwrap();
        if let FieldType::Select { options } = &field.field_type {
            let values: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
            assert_eq!(values, vec!["none", "hardware", "software"]);
        } else {
            panic!("expected Select field type for flowControl");
        }
        assert_eq!(field.default, Some(serde_json::json!("none")));
    }

    #[test]
    fn write_when_disconnected_errors() {
        let serial = Serial::new();
        let result = serial.write(b"hello");
        assert!(result.is_err());
    }

    #[test]
    fn resize_when_disconnected_is_ok() {
        let serial = Serial::new();
        let result = serial.resize(80, 24);
        assert!(result.is_ok());
    }

    #[test]
    fn validation_missing_port_fails() {
        let serial = Serial::new();
        let schema = serial.settings_schema();
        let settings = serde_json::json!({
            "baudRate": "115200",
            "dataBits": "8",
            "stopBits": "1",
            "parity": "none",
            "flowControl": "none",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(!errors.is_empty());
        assert!(errors.iter().any(|e| e.field == "port"));
    }

    #[test]
    fn validation_valid_settings_passes() {
        let serial = Serial::new();
        let schema = serial.settings_schema();
        let settings = serde_json::json!({
            "port": "/dev/ttyUSB0",
            "baudRate": "115200",
            "dataBits": "8",
            "stopBits": "1",
            "parity": "none",
            "flowControl": "none",
        });
        let errors = validate_settings(&schema, &settings);
        assert!(errors.is_empty(), "errors: {errors:?}");
    }

    #[test]
    fn default_creates_disconnected() {
        let serial = Serial::default();
        assert!(!serial.is_connected());
    }

    #[tokio::test]
    async fn connect_invalid_port_fails() {
        let mut serial = Serial::new();
        let settings = serde_json::json!({
            "port": "/dev/__nonexistent_serial_port__",
            "baudRate": "115200",
            "dataBits": "8",
            "stopBits": "1",
            "parity": "none",
            "flowControl": "none",
        });
        let result = serial.connect(settings).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn connect_empty_port_fails() {
        let mut serial = Serial::new();
        let settings = serde_json::json!({
            "port": "",
            "baudRate": "115200",
            "dataBits": "8",
            "stopBits": "1",
            "parity": "none",
            "flowControl": "none",
        });
        let result = serial.connect(settings).await;
        assert!(result.is_err());
    }

    /// The settings an agent receives for an ad-hoc serial tab (#6970). The
    /// serial backend reads the port as `port` only: the `serialPort` key the
    /// desktop used to send opened no port at all ("must not be empty"), so the
    /// desktop sends `port`. A real port path gets past that check and fails
    /// only at open, as it does here with no such device.
    #[tokio::test]
    async fn connect_reads_the_port_only_from_port() {
        let empty = "serial port name must not be empty";

        let mut serial = Serial::new();
        let legacy = serde_json::json!({ "serialPort": "/dev/ttyUSB0", "persistent": false });
        let err = serial.connect(legacy).await.unwrap_err().to_string();
        assert!(err.contains(empty), "got: {err}");

        let mut serial = Serial::new();
        let sent = serde_json::json!({
            "port": "/dev/__nonexistent_serial_port__",
            "persistent": false,
        });
        let err = serial.connect(sent).await.unwrap_err().to_string();
        assert!(!err.contains(empty), "got: {err}");
    }

    /// A pre-cancelled token short-circuits before the port is opened (so no
    /// serial hardware is touched) and surfaces the shared cancellation error,
    /// leaving the backend disconnected (PARITY-007).
    #[tokio::test]
    async fn connect_cancellable_precancelled_aborts_before_open() {
        let mut serial = Serial::new();
        let token = CancellationToken::new();
        token.cancel();
        let settings = serde_json::json!({
            "port": "/dev/ttyUSB0",
            "baudRate": "115200",
            "dataBits": "8",
            "stopBits": "1",
            "parity": "none",
            "flowControl": "none",
        });
        let result = serial.connect_cancellable(settings, Some(token)).await;
        assert!(
            matches!(&result, Err(SessionError::SpawnFailed(m)) if m.contains("cancelled")),
            "expected cancellation error, got {result:?}"
        );
        assert!(!serial.is_connected());
    }

    /// With no token the cancellable path behaves exactly as `connect`: an empty
    /// port fails the same way.
    #[tokio::test]
    async fn connect_cancellable_none_matches_connect() {
        let settings = serde_json::json!({
            "port": "",
            "baudRate": "115200",
            "dataBits": "8",
            "stopBits": "1",
            "parity": "none",
            "flowControl": "none",
        });
        let plain = Serial::new().connect(settings.clone()).await;
        let cancellable = Serial::new().connect_cancellable(settings, None).await;
        assert!(plain.is_err());
        assert!(cancellable.is_err());
    }

    #[tokio::test]
    async fn connect_rejects_malformed_baud_rate() {
        // Regression for #2351: a malformed `baudRate` must surface a config
        // error, not silently open the port at the 115200 default.
        let mut serial = Serial::new();
        let settings = serde_json::json!({
            "port": "/dev/ttyUSB0",
            "baudRate": "fast",
            "dataBits": "8",
        });
        let err = serial
            .connect(settings)
            .await
            .expect_err("malformed baud rate must be rejected");
        assert!(
            err.to_string().contains("invalid serial configuration"),
            "expected a config-parse error, got: {err}"
        );
    }

    #[tokio::test]
    async fn connect_accepts_numeric_baud_rate() {
        // Regression for #2351: a JSON-number `baudRate`/`dataBits` (the canonical
        // wire form) must parse through rather than being dropped by `.as_str()`.
        // An empty port then makes `parse_serial_config` the point of failure,
        // proving deserialization accepted the numbers instead of erroring earlier.
        let mut serial = Serial::new();
        let settings = serde_json::json!({
            "port": "",
            "baudRate": 9600,
            "dataBits": 8,
        });
        let err = serial
            .connect(settings)
            .await
            .expect_err("empty port must still fail");
        assert!(
            err.to_string().contains("must not be empty"),
            "numeric framing should parse and fail only on the empty port, got: {err}"
        );
    }

    #[tokio::test]
    async fn disconnect_when_not_connected_is_noop() {
        let mut serial = Serial::new();
        serial
            .disconnect()
            .await
            .expect("disconnect should not fail");
    }

    // --- Drop guard (CORE-020) --------------------------------------------

    /// Sets a shared flag when dropped. A task holding one of these as a local
    /// runs the `Drop` when the task's future is dropped — which is exactly what
    /// `JoinHandle::abort()` triggers — giving the test an observable signal that
    /// the background task was actually cancelled (not merely detached).
    struct AbortObserver(Arc<AtomicBool>);

    impl Drop for AbortObserver {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    /// Spawn a task that lives forever until aborted; when aborted (its future
    /// dropped) it flips `flag` via the [`AbortObserver`].
    fn spawn_pending_task(flag: Arc<AtomicBool>) -> tokio::task::JoinHandle<()> {
        tokio::spawn(async move {
            let _obs = AbortObserver(flag);
            std::future::pending::<()>().await;
        })
    }

    /// Poll `flag` up to one second, yielding to the runtime so an aborted
    /// task's future gets a chance to be dropped. Returns whether it flipped.
    async fn flag_became_true(flag: &Arc<AtomicBool>) -> bool {
        tokio::time::timeout(Duration::from_secs(1), async {
            while !flag.load(Ordering::SeqCst) {
                tokio::task::yield_now().await;
            }
        })
        .await
        .is_ok()
    }

    /// A port whose line operations always succeed and do nothing (#6753).
    struct NullLinePort;

    impl SerialLinePort for NullLinePort {
        fn set_break(&self, _on: bool) -> std::io::Result<()> {
            Ok(())
        }
        fn set_dtr(&self, _on: bool) -> std::io::Result<()> {
            Ok(())
        }
        fn set_rts(&self, _on: bool) -> std::io::Result<()> {
            Ok(())
        }
        fn read_dsr(&self) -> std::io::Result<bool> {
            Ok(false)
        }
        fn read_cts(&self) -> std::io::Result<bool> {
            Ok(false)
        }
        fn read_cd(&self) -> std::io::Result<bool> {
            Ok(false)
        }
        fn read_ri(&self) -> std::io::Result<bool> {
            Ok(false)
        }
    }

    fn null_line_control() -> Arc<SerialLineControl> {
        Arc::new(SerialLineControl::new(Arc::new(NullLinePort), false))
    }

    #[test]
    fn serial_line_control_is_none_while_disconnected() {
        assert!(Serial::new().serial_line_control().is_none());
    }

    /// The open's ModemManager advisory is reported while connected and
    /// cleared on disconnect (#7497).
    #[tokio::test]
    async fn serial_advisory_is_reported_until_disconnect() {
        let (write_tx, _write_rx) = mpsc::channel::<Vec<u8>>(8);
        let mut serial = Serial::new();
        assert_eq!(serial.serial_advisory(), None, "not connected");
        let advisory = SerialPortAdvisory {
            port: "/dev/ttyUSB0".into(),
            prober: "ModemManager".into(),
        };
        serial.state = Some(ConnectedState {
            write_tx,
            reader_task: tokio::spawn(async {}),
            writer_task: tokio::spawn(async {}),
            alive: Arc::new(AtomicBool::new(true)),
            end_cause: EndCauseSlot::new(),
            line_control: null_line_control(),
            _port_lock: None,
            advisory: Some(advisory.clone()),
            disconnected: false,
        });
        assert_eq!(serial.serial_advisory(), Some(advisory));
        serial.disconnect().await.unwrap();
        assert_eq!(serial.serial_advisory(), None, "cleared on disconnect");
    }

    /// A connected serial session hands out its port's line control (#6753),
    /// the same instance every time, so every caller sees one line state.
    #[tokio::test]
    async fn serial_line_control_is_the_connected_ports() {
        let (write_tx, _write_rx) = mpsc::channel::<Vec<u8>>(8);
        let line_control = null_line_control();
        let mut serial = Serial::new();
        serial.state = Some(ConnectedState {
            write_tx,
            reader_task: tokio::spawn(async {}),
            writer_task: tokio::spawn(async {}),
            alive: Arc::new(AtomicBool::new(true)),
            end_cause: EndCauseSlot::new(),
            line_control: line_control.clone(),
            _port_lock: None,
            advisory: None,
            disconnected: false,
        });
        let handed_out = serial.serial_line_control().expect("connected");
        assert!(Arc::ptr_eq(&handed_out, &line_control));
        // The location-independent seam (#6761) defaults to the same port.
        assert!(serial.serial_line().is_some());
        serial.disconnect().await.unwrap();
        assert!(serial.serial_line_control().is_none());
        assert!(serial.serial_line().is_none());
    }

    /// #7317: with the device holding the line off the writer stalls and the
    /// queue fills. That is retryable — the caller is held back — never a
    /// "write failed", which the desktop files under "session already ended"
    /// and drops the input without a word.
    #[tokio::test]
    async fn a_full_input_queue_is_retryable_not_a_dead_session() {
        // Nobody drains the queue: the writer is stalled.
        let (write_tx, mut write_rx) = mpsc::channel::<Vec<u8>>(2);
        let mut serial = Serial::new();
        serial.state = Some(ConnectedState {
            write_tx,
            reader_task: tokio::spawn(async {}),
            writer_task: tokio::spawn(async {}),
            alive: Arc::new(AtomicBool::new(true)),
            end_cause: EndCauseSlot::new(),
            line_control: null_line_control(),
            _port_lock: None,
            advisory: None,
            disconnected: false,
        });
        serial.write(b"AT").unwrap();
        serial.write(b"+CSQ").unwrap();
        let full = serial.write(b"\r").unwrap_err();
        assert!(full.is_input_queue_full(), "got: {full}");
        assert!(
            serial.is_connected(),
            "a full queue does not end the session"
        );

        // The device takes input again: the retry is queued behind the rest.
        assert_eq!(write_rx.recv().await.as_deref(), Some(&b"AT"[..]));
        serial.write(b"\r").unwrap();
        assert_eq!(write_rx.recv().await.as_deref(), Some(&b"+CSQ"[..]));
        assert_eq!(write_rx.recv().await.as_deref(), Some(&b"\r"[..]));

        // A tab close interrupts a caller waiting for room: the session reads
        // as gone, so the wait ends instead of holding the close back.
        serial.interrupt_io();
        assert!(!serial.is_connected());
        serial.disconnect().await.unwrap();
    }

    /// Regression for CORE-020. Dropping a connected serial state WITHOUT a
    /// graceful `disconnect()` must still abort the detached reader/writer tasks
    /// (releasing the serial port they hold) via the `Drop` guard, so the tasks
    /// and the port never leak.
    #[tokio::test]
    async fn drop_without_disconnect_aborts_tasks() {
        let reader_flag = Arc::new(AtomicBool::new(false));
        let writer_flag = Arc::new(AtomicBool::new(false));
        let reader_task = spawn_pending_task(reader_flag.clone());
        let writer_task = spawn_pending_task(writer_flag.clone());
        // Let both tasks start running (and construct their AbortObservers).
        tokio::task::yield_now().await;

        let alive = Arc::new(AtomicBool::new(true));
        let (write_tx, _write_rx) = mpsc::channel::<Vec<u8>>(8);
        let state = ConnectedState {
            write_tx,
            reader_task,
            writer_task,
            alive: alive.clone(),
            end_cause: EndCauseSlot::new(),
            line_control: null_line_control(),
            _port_lock: None,
            advisory: None,
            disconnected: false,
        };

        // Drop the state without ever calling disconnect().
        drop(state);

        assert!(
            flag_became_true(&reader_flag).await,
            "reader task must be aborted by the Drop guard (CORE-020)"
        );
        assert!(
            flag_became_true(&writer_flag).await,
            "writer task must be aborted by the Drop guard (CORE-020)"
        );
        assert!(
            !alive.load(Ordering::SeqCst),
            "Drop must mark the port dead"
        );
    }

    /// Double-teardown guard for CORE-020. A graceful `disconnect()` already
    /// aborts the tasks and sets `disconnected = true`; the subsequent drop of
    /// the taken state must be a pure no-op — it must NOT abort tasks again nor
    /// touch `alive`. Here the state carries `disconnected = true`, so its Drop
    /// must leave the (detached) tasks running and `alive` untouched.
    #[tokio::test]
    async fn drop_after_disconnect_flag_is_noop() {
        let reader_flag = Arc::new(AtomicBool::new(false));
        let writer_flag = Arc::new(AtomicBool::new(false));
        let reader_task = spawn_pending_task(reader_flag.clone());
        let writer_task = spawn_pending_task(writer_flag.clone());
        tokio::task::yield_now().await;

        let alive = Arc::new(AtomicBool::new(true));
        let (write_tx, _write_rx) = mpsc::channel::<Vec<u8>>(8);
        let state = ConnectedState {
            write_tx,
            reader_task,
            writer_task,
            alive: alive.clone(),
            end_cause: EndCauseSlot::new(),
            line_control: null_line_control(),
            _port_lock: None,
            advisory: None,
            disconnected: true,
        };

        drop(state);

        // Give any erroneous abort a chance to fire before asserting it did not.
        for _ in 0..16 {
            tokio::task::yield_now().await;
        }
        assert!(
            !reader_flag.load(Ordering::SeqCst),
            "Drop after a graceful disconnect must not abort the reader again"
        );
        assert!(
            !writer_flag.load(Ordering::SeqCst),
            "Drop after a graceful disconnect must not abort the writer again"
        );
        assert!(
            alive.load(Ordering::SeqCst),
            "Drop with the disconnected flag set must not touch alive"
        );
    }

    // --- switch_baud_rate (#6931, #6944) ----------------------------------

    /// A port whose settings are just a baud rate, refusing the rates in
    /// `refused`. It records every rate written, so a test sees the rollback.
    struct FakeConfigPort {
        current: std::sync::Mutex<u32>,
        refused: Vec<u32>,
        written: std::sync::Mutex<Vec<u32>>,
    }

    impl FakeConfigPort {
        fn new(rate: u32, refused: &[u32]) -> Self {
            Self {
                current: std::sync::Mutex::new(rate),
                refused: refused.to_vec(),
                written: std::sync::Mutex::new(Vec::new()),
            }
        }
        fn rate(&self) -> u32 {
            *self.current.lock().expect("lock")
        }
        fn written(&self) -> Vec<u32> {
            self.written.lock().expect("lock").clone()
        }
    }

    impl PortConfiguration for FakeConfigPort {
        type Settings = u32;
        fn get_configuration(&self) -> std::io::Result<u32> {
            Ok(self.rate())
        }
        fn set_configuration(&self, settings: &u32) -> std::io::Result<()> {
            self.written.lock().expect("lock").push(*settings);
            // Like macOS's placeholder speed: a refused write still moves the
            // port off its previous rate.
            *self.current.lock().expect("lock") = *settings;
            if self.refused.contains(settings) {
                *self.current.lock().expect("lock") = 9600;
                return Err(std::io::Error::other("rate refused"));
            }
            Ok(())
        }
        fn with_baud_rate(settings: &mut u32, baud_rate: u32) -> std::io::Result<()> {
            *settings = baud_rate;
            Ok(())
        }
    }

    #[test]
    fn switch_baud_rate_reconfigures_through_a_shared_reference() {
        let port = FakeConfigPort::new(9600, &[]);
        switch_baud_rate(&port, 115_200).expect("switch");
        assert_eq!(port.rate(), 115_200);
        assert_eq!(port.written(), vec![115_200]);
    }

    #[test]
    fn switch_baud_rate_restores_the_previous_settings_on_refusal() {
        let port = FakeConfigPort::new(57_600, &[250_000]);
        let err = switch_baud_rate(&port, 250_000).expect_err("refused rate");
        assert_eq!(err.to_string(), "rate refused");
        assert_eq!(port.rate(), 57_600, "the previous rate is written back");
        assert_eq!(port.written(), vec![250_000, 57_600]);
    }

    // --- run_serial_reader / lost-port disconnect (#1824) -----------------

    use std::collections::VecDeque;
    use std::io;
    use std::time::Duration;

    /// Scripted async reader returning a queue of results, then EOF.
    struct MockSerialReader {
        results: Mutex<VecDeque<io::Result<Vec<u8>>>>,
    }

    impl MockSerialReader {
        fn new(results: Vec<io::Result<Vec<u8>>>) -> Self {
            Self {
                results: Mutex::new(results.into_iter().collect()),
            }
        }
    }

    #[async_trait::async_trait]
    impl SerialByteReader for MockSerialReader {
        async fn read_bytes(&self, buf: &mut [u8]) -> io::Result<usize> {
            let next = self.results.lock().expect("mock lock").pop_front();
            match next {
                Some(Ok(bytes)) => {
                    let n = bytes.len().min(buf.len());
                    buf[..n].copy_from_slice(&bytes[..n]);
                    Ok(n)
                }
                Some(Err(e)) => Err(e),
                None => Ok(0), // exhausted → EOF
            }
        }
    }

    fn make_output_channel() -> (
        Arc<Mutex<Option<OutputSender>>>,
        tokio::sync::mpsc::Receiver<Vec<u8>>,
    ) {
        let (tx, rx) = tokio::sync::mpsc::channel::<Vec<u8>>(16);
        let output_tx = Arc::new(Mutex::new(Some(tx)));
        (output_tx, rx)
    }

    /// Regression test for #1824: when the port raises a fatal I/O error (device
    /// removed / cable unplugged), the reader must drop the stored sender so the
    /// output channel closes — that is what makes the desktop emit `terminal-exit`
    /// and flip the tab out of the green "connected" state.
    #[tokio::test]
    async fn reader_drops_sender_and_closes_channel_on_fatal_error() {
        let (output_tx, mut rx) = make_output_channel();
        let alive = Arc::new(AtomicBool::new(true));
        let reader = Arc::new(MockSerialReader::new(vec![
            Ok(b"hello".to_vec()),
            Err(io::Error::from(io::ErrorKind::BrokenPipe)),
        ]));

        run_serial_reader(
            reader,
            output_tx.clone(),
            alive.clone(),
            EndCauseSlot::new(),
            None,
        )
        .await;

        assert_eq!(rx.recv().await, Some(b"hello".to_vec()));
        // The channel must close so the session manager surfaces the disconnect.
        // Bounded so a regression (sender not dropped) fails cleanly, not hangs.
        let closed = tokio::time::timeout(Duration::from_secs(1), rx.recv()).await;
        assert_eq!(
            closed,
            Ok(None),
            "channel must close on port loss so terminal-exit fires (#1824)"
        );
        assert!(
            !alive.load(Ordering::SeqCst),
            "alive must be false after the port is lost"
        );
        assert!(
            output_tx.lock().expect("lock").is_none(),
            "stored output sender must be dropped so the channel closes"
        );
    }

    /// Transient `TimedOut` / `WouldBlock` reads must not be mistaken for a lost
    /// port; the reader keeps going and only ends on a real EOF.
    #[tokio::test]
    async fn reader_ignores_transient_errors_then_ends_on_eof() {
        let (output_tx, mut rx) = make_output_channel();
        let alive = Arc::new(AtomicBool::new(true));
        let reader = Arc::new(MockSerialReader::new(vec![
            Err(io::Error::from(io::ErrorKind::TimedOut)),
            Ok(b"data".to_vec()),
            Err(io::Error::from(io::ErrorKind::WouldBlock)),
            Ok(Vec::new()), // Ok(0) → clean EOF
        ]));

        run_serial_reader(
            reader,
            output_tx.clone(),
            alive.clone(),
            EndCauseSlot::new(),
            None,
        )
        .await;

        assert_eq!(rx.recv().await, Some(b"data".to_vec()));
        let closed = tokio::time::timeout(Duration::from_secs(1), rx.recv()).await;
        assert_eq!(closed, Ok(None), "channel must close on EOF");
        assert!(!alive.load(Ordering::SeqCst));
        assert!(output_tx.lock().expect("lock").is_none());
    }

    /// #5783: a lost port says why it ended, so an agent-hosted serial tab
    /// ends with "device disconnected" instead of staying open.
    #[tokio::test]
    async fn reader_records_device_gone_on_fatal_error_and_eof() {
        for last in [
            Err(io::Error::from(io::ErrorKind::BrokenPipe)),
            Ok(Vec::new()),
        ] {
            let (output_tx, _rx) = make_output_channel();
            let alive = Arc::new(AtomicBool::new(true));
            let cause = EndCauseSlot::new();
            let reader = Arc::new(MockSerialReader::new(vec![last]));
            run_serial_reader(reader, output_tx, alive, cause.clone(), None).await;
            assert_eq!(cause.get(), Some(SessionEndCause::DeviceGone));
        }
    }

    /// A reader that stops because its session was closed (the stored sender
    /// was cleared) records no cause: nothing went away.
    #[tokio::test]
    async fn reader_records_no_cause_when_its_session_was_closed() {
        let output_tx: Arc<Mutex<Option<OutputSender>>> = Arc::new(Mutex::new(None));
        let alive = Arc::new(AtomicBool::new(true));
        let cause = EndCauseSlot::new();
        let reader = Arc::new(MockSerialReader::new(vec![Ok(b"x".to_vec())]));
        run_serial_reader(reader, output_tx, alive, cause.clone(), None).await;
        assert_eq!(cause.get(), None);
    }

    #[test]
    fn end_cause_is_none_while_disconnected() {
        assert_eq!(Serial::new().end_cause(), None);
    }

    // --- run_serial_writer / swallowed-write-error disconnect (CORE-018) ----

    /// Scripted async writer: records each successful write and, once `fail_at`
    /// successful writes have happened, fails every subsequent write.
    struct MockSerialWriter {
        writes: Mutex<Vec<Vec<u8>>>,
        fail_at: Option<usize>,
    }

    impl MockSerialWriter {
        /// A writer that always succeeds.
        fn ok() -> Self {
            Self {
                writes: Mutex::new(Vec::new()),
                fail_at: None,
            }
        }

        /// A writer that succeeds `n` times then fails on every write after.
        fn failing_after(n: usize) -> Self {
            Self {
                writes: Mutex::new(Vec::new()),
                fail_at: Some(n),
            }
        }

        fn recorded(&self) -> Vec<Vec<u8>> {
            self.writes.lock().expect("mock lock").clone()
        }
    }

    #[async_trait::async_trait]
    impl SerialByteWriter for MockSerialWriter {
        async fn write_all_bytes(&self, buf: &[u8]) -> io::Result<()> {
            let mut writes = self.writes.lock().expect("mock lock");
            if let Some(fail_at) = self.fail_at {
                if writes.len() >= fail_at {
                    return Err(io::Error::from(io::ErrorKind::BrokenPipe));
                }
            }
            writes.push(buf.to_vec());
            Ok(())
        }
    }

    /// Regression test for CORE-018: when a write to the port fails (device
    /// removed / cable unplugged), the writer must mark the session dead and drop
    /// the stored output sender — that is what makes the desktop surface the
    /// disconnect instead of silently swallowing input while the tab stays green.
    #[tokio::test]
    async fn writer_marks_dead_and_drops_sender_on_write_error() {
        let (output_tx, _rx) = make_output_channel();
        let alive = Arc::new(AtomicBool::new(true));
        let writer = Arc::new(MockSerialWriter::failing_after(1));
        let (write_tx, write_rx) = mpsc::channel::<Vec<u8>>(8);

        write_tx.send(b"ok".to_vec()).await.expect("send first");
        write_tx.send(b"boom".to_vec()).await.expect("send second");
        drop(write_tx);

        run_serial_writer(
            writer.clone(),
            write_rx,
            output_tx.clone(),
            alive.clone(),
            EndCauseSlot::new(),
            None,
        )
        .await;

        // The first chunk wrote through; the second failed and stopped the loop.
        assert_eq!(writer.recorded(), vec![b"ok".to_vec()]);
        assert!(
            !alive.load(Ordering::SeqCst),
            "a failed write must mark the port dead (CORE-018)"
        );
        assert!(
            output_tx.lock().expect("lock").is_none(),
            "a failed write must drop the output sender so the disconnect surfaces"
        );
    }

    /// #5783: a failed write means the port is gone; a closed write channel
    /// (session teardown) is not.
    #[tokio::test]
    async fn writer_records_device_gone_only_on_a_failed_write() {
        for (writer, expected) in [
            (
                MockSerialWriter::failing_after(0),
                Some(SessionEndCause::DeviceGone),
            ),
            (MockSerialWriter::ok(), None),
        ] {
            let (output_tx, _rx) = make_output_channel();
            let (write_tx, write_rx) = mpsc::channel::<Vec<u8>>(8);
            write_tx.send(b"x".to_vec()).await.expect("send");
            drop(write_tx);
            let cause = EndCauseSlot::new();
            let alive = Arc::new(AtomicBool::new(true));
            run_serial_writer(
                Arc::new(writer),
                write_rx,
                output_tx,
                alive,
                cause.clone(),
                None,
            )
            .await;
            assert_eq!(cause.get(), expected);
        }
    }

    /// The happy path: every chunk is written in order, and when the write
    /// channel closes (session teardown) the writer still cleans up.
    #[tokio::test]
    async fn writer_forwards_writes_then_ends_on_channel_close() {
        let (output_tx, _rx) = make_output_channel();
        let alive = Arc::new(AtomicBool::new(true));
        let writer = Arc::new(MockSerialWriter::ok());
        let (write_tx, write_rx) = mpsc::channel::<Vec<u8>>(8);

        write_tx.send(b"a".to_vec()).await.expect("send a");
        write_tx.send(b"b".to_vec()).await.expect("send b");
        drop(write_tx); // channel closes → writer loop ends normally

        run_serial_writer(
            writer.clone(),
            write_rx,
            output_tx.clone(),
            alive.clone(),
            EndCauseSlot::new(),
            None,
        )
        .await;

        assert_eq!(writer.recorded(), vec![b"a".to_vec(), b"b".to_vec()]);
        assert!(!alive.load(Ordering::SeqCst));
        assert!(output_tx.lock().expect("lock").is_none());
    }

    /// Live PTY round-trips through the backend on macOS (#3701).
    ///
    /// macOS sets serial speeds with the `IOSSIOSPEED` ioctl, which a
    /// pseudo-terminal rejects with `ENOTTY`, so a `socat` pair or serial
    /// emulator could not be opened at all. The vendored `serial2` fork falls
    /// back to termios for standard rates; these tests open the slave end of an
    /// `openpty()` pair exactly like a `socat pty,raw,echo=0` endpoint.
    #[cfg(target_os = "macos")]
    mod macos_pty {
        use super::*;
        use std::ffi::CStr;
        use std::io::{Read, Write};
        use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
        use std::time::Duration;

        const IO_TIMEOUT: Duration = Duration::from_secs(5);

        /// An `openpty()` pair whose slave is in raw mode (like socat's
        /// `raw,echo=0`), plus the slave's device path.
        struct RawPty {
            master: std::fs::File,
            slave: OwnedFd,
            path: String,
        }

        fn open_raw_pty() -> RawPty {
            let mut master: libc::c_int = -1;
            let mut slave: libc::c_int = -1;
            let mut name = [0 as libc::c_char; 128];
            // SAFETY: out-pointers are valid for the call; `name` is large
            // enough for a pty path (macOS writes at most 128 bytes);
            // termios/winsize are optional and passed as null.
            let rc = unsafe {
                libc::openpty(
                    &mut master,
                    &mut slave,
                    name.as_mut_ptr(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                )
            };
            assert_eq!(rc, 0, "openpty failed: {}", std::io::Error::last_os_error());
            // SAFETY: openpty succeeded, so both fds are open and owned here.
            let (master, slave) =
                unsafe { (OwnedFd::from_raw_fd(master), OwnedFd::from_raw_fd(slave)) };
            // SAFETY: `termios` is plain data; the fd is a valid tty.
            unsafe {
                let mut termios: libc::termios = std::mem::zeroed();
                assert_eq!(libc::tcgetattr(slave.as_raw_fd(), &mut termios), 0);
                libc::cfmakeraw(&mut termios);
                assert_eq!(
                    libc::tcsetattr(slave.as_raw_fd(), libc::TCSANOW, &termios),
                    0
                );
            }
            // SAFETY: openpty NUL-terminates the name it wrote.
            let path = unsafe { CStr::from_ptr(name.as_ptr()) }
                .to_string_lossy()
                .into_owned();
            RawPty {
                master: std::fs::File::from(master),
                slave,
                path,
            }
        }

        /// The output speed currently configured on the pty (termios state is
        /// shared by every fd of the tty, so the test's own slave fd sees what
        /// the backend applied).
        fn configured_speed(slave: &OwnedFd) -> libc::speed_t {
            // SAFETY: `termios` is plain data; the fd is a valid tty.
            unsafe {
                let mut termios: libc::termios = std::mem::zeroed();
                assert_eq!(libc::tcgetattr(slave.as_raw_fd(), &mut termios), 0);
                libc::cfgetospeed(&termios)
            }
        }

        /// Read from the pty master until `expected` has arrived.
        async fn read_master_until(master: &std::fs::File, expected: &'static [u8]) -> Vec<u8> {
            let mut master = master.try_clone().expect("clone master fd");
            let read = tokio::task::spawn_blocking(move || {
                let mut got = Vec::new();
                let mut buf = [0u8; 256];
                while !got.windows(expected.len()).any(|w| w == expected) {
                    let n = master.read(&mut buf).expect("read pty master");
                    assert!(n > 0, "pty master closed early");
                    got.extend_from_slice(&buf[..n]);
                }
                got
            });
            tokio::time::timeout(IO_TIMEOUT, read)
                .await
                .expect("timed out waiting for bytes on the pty master")
                .expect("master reader panicked")
        }

        /// Collect backend output until `expected` has arrived.
        async fn recv_output_until(rx: &mut OutputReceiver, expected: &[u8]) -> Vec<u8> {
            let mut got = Vec::new();
            tokio::time::timeout(IO_TIMEOUT, async {
                while !got.windows(expected.len()).any(|w| w == expected) {
                    let chunk = rx.recv().await.expect("output channel closed");
                    got.extend_from_slice(&chunk);
                }
            })
            .await
            .expect("timed out waiting for backend output");
            got
        }

        async fn round_trip_at(baud: u32) {
            let mut pty = open_raw_pty();
            let mut serial = Serial::new();
            serial
                .connect(serde_json::json!({ "port": pty.path, "baudRate": baud }))
                .await
                .unwrap_or_else(|e| panic!("opening pty {} at {baud} failed: {e}", pty.path));
            assert!(serial.is_connected());
            assert_eq!(
                configured_speed(&pty.slave),
                libc::speed_t::from(baud),
                "the termios fallback must apply the requested rate"
            );

            // Device -> backend.
            let mut rx = serial.subscribe_output();
            pty.master
                .write_all(b"from-device\n")
                .expect("write master");
            recv_output_until(&mut rx, b"from-device\n").await;

            // Backend -> device.
            serial.write(b"from-termihub\n").expect("backend write");
            read_master_until(&pty.master, b"from-termihub\n").await;

            serial.disconnect().await.expect("disconnect");
        }

        #[tokio::test]
        async fn pty_opens_and_echoes_at_9600() {
            round_trip_at(9600).await;
        }

        #[tokio::test]
        async fn pty_opens_and_echoes_at_115200() {
            round_trip_at(115_200).await;
        }

        /// #6931: switching the rate of an open port reconfigures it in place:
        /// the termios speed changes, the session stays open and data still
        /// flows both ways, with no reconnect.
        #[tokio::test]
        async fn pty_switches_baud_rate_while_open() {
            let mut pty = open_raw_pty();
            let mut serial = Serial::new();
            serial
                .connect(serde_json::json!({ "port": pty.path, "baudRate": 9600 }))
                .await
                .expect("open pty at 9600");
            let line = serial.serial_line_control().expect("line control");
            assert_eq!(line.state().baud_rate, Some(9600));

            let state = line
                .apply(crate::connection::SerialLineAction::SetBaudRate { baud_rate: 115_200 })
                .await
                .expect("switch to 115200");
            assert_eq!(state.baud_rate, Some(115_200));
            assert_eq!(configured_speed(&pty.slave), 115_200);
            assert!(serial.is_connected());

            let mut rx = serial.subscribe_output();
            pty.master
                .write_all(b"after-switch\n")
                .expect("write master");
            recv_output_until(&mut rx, b"after-switch\n").await;
            serial.write(b"still-open\n").expect("backend write");
            read_master_until(&pty.master, b"still-open\n").await;

            serial.disconnect().await.expect("disconnect");
        }

        /// #6931: a rate the device refuses (a pty takes no IOSSIOSPEED rate)
        /// fails, and the port is left at its previous rate rather than at
        /// the placeholder speed applied before the ioctl.
        #[tokio::test]
        async fn pty_refused_baud_switch_keeps_the_previous_rate() {
            let pty = open_raw_pty();
            let mut serial = Serial::new();
            serial
                .connect(serde_json::json!({ "port": pty.path, "baudRate": 57_600 }))
                .await
                .expect("open pty at 57600");
            let line = serial.serial_line_control().expect("line control");
            let err = line
                .apply(crate::connection::SerialLineAction::SetBaudRate { baud_rate: 250_000 })
                .await
                .expect_err("a pty cannot take a custom rate");
            assert!(matches!(err, crate::connection::SerialLineError::Io(_)));
            assert_eq!(configured_speed(&pty.slave), 57_600);
            assert_eq!(line.state().baud_rate, Some(57_600));
            assert!(serial.is_connected());
            serial.disconnect().await.expect("disconnect");
        }

        #[tokio::test]
        async fn pty_rejects_non_standard_rate_with_clear_error() {
            let pty = open_raw_pty();
            let mut serial = Serial::new();
            let err = serial
                .connect(serde_json::json!({ "port": pty.path, "baudRate": 250_000 }))
                .await
                .expect_err("a pty cannot take a custom IOSSIOSPEED rate");
            let msg = err.to_string();
            assert!(
                msg.contains("non-standard baud rate 250000"),
                "expected a clear custom-baud error, got: {msg}"
            );
            assert!(!serial.is_connected());
        }
    }

    /// The backend must switch the port to raw mode on open (#3704).
    ///
    /// A fresh `openpty()` slave starts in the default *cooked* mode (canonical
    /// input, echo, CR->NL input and NL->CRNL output translation), like a device
    /// whose driver or a previous program left it that way. Opening it through
    /// the backend has to undo all of that; the macOS tests above pre-set raw
    /// mode themselves, so they cannot catch a missing `set_raw`.
    #[cfg(unix)]
    mod unix_raw_mode {
        use super::*;
        use std::ffi::CStr;
        use std::io::{Read, Write};
        use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
        use std::time::Duration;

        const IO_TIMEOUT: Duration = Duration::from_secs(5);

        /// An `openpty()` pair left in the default cooked mode.
        struct CookedPty {
            master: std::fs::File,
            slave: OwnedFd,
            path: String,
        }

        fn open_cooked_pty() -> CookedPty {
            let mut master: libc::c_int = -1;
            let mut slave: libc::c_int = -1;
            let mut name = [0 as libc::c_char; 128];
            // SAFETY: out-pointers are valid for the call; `name` is large
            // enough for a pty path; termios/winsize are optional and passed as
            // null, which keeps the system's default (cooked) line discipline.
            let rc = unsafe {
                libc::openpty(
                    &mut master,
                    &mut slave,
                    name.as_mut_ptr(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                )
            };
            assert_eq!(rc, 0, "openpty failed: {}", std::io::Error::last_os_error());
            // SAFETY: openpty succeeded, so both fds are open and owned here.
            let (master, slave) =
                unsafe { (OwnedFd::from_raw_fd(master), OwnedFd::from_raw_fd(slave)) };
            // SAFETY: openpty NUL-terminates the name it wrote.
            let path = unsafe { CStr::from_ptr(name.as_ptr()) }
                .to_string_lossy()
                .into_owned();
            CookedPty {
                master: std::fs::File::from(master),
                slave,
                path,
            }
        }

        /// The pty's current termios (shared by every fd of the tty, so the
        /// test's own slave fd sees what the backend applied).
        fn termios_of(slave: &OwnedFd) -> libc::termios {
            // SAFETY: `termios` is plain data; the fd is a valid tty.
            unsafe {
                let mut termios: libc::termios = std::mem::zeroed();
                assert_eq!(libc::tcgetattr(slave.as_raw_fd(), &mut termios), 0);
                termios
            }
        }

        /// Read from the pty master until it has produced `len` bytes.
        async fn read_master_exact(master: &std::fs::File, len: usize) -> Vec<u8> {
            let mut master = master.try_clone().expect("clone master fd");
            let read = tokio::task::spawn_blocking(move || {
                let mut got = Vec::new();
                let mut buf = [0u8; 256];
                while got.len() < len {
                    let n = master.read(&mut buf).expect("read pty master");
                    assert!(n > 0, "pty master closed early");
                    got.extend_from_slice(&buf[..n]);
                }
                got
            });
            tokio::time::timeout(IO_TIMEOUT, read)
                .await
                .expect("timed out waiting for bytes on the pty master")
                .expect("master reader panicked")
        }

        /// Collect backend output until at least `len` bytes have arrived.
        async fn recv_output_exact(rx: &mut OutputReceiver, len: usize) -> Vec<u8> {
            let mut got = Vec::new();
            tokio::time::timeout(IO_TIMEOUT, async {
                while got.len() < len {
                    let chunk = rx.recv().await.expect("output channel closed");
                    got.extend_from_slice(&chunk);
                }
            })
            .await
            .expect(
                "timed out waiting for backend output — the port is still in canonical \
                 (line-buffered) mode",
            );
            got
        }

        #[tokio::test]
        async fn open_switches_cooked_port_to_raw_mode() {
            let pty = open_cooked_pty();
            let before = termios_of(&pty.slave);
            assert_ne!(
                before.c_lflag & libc::ICANON,
                0,
                "precondition: a fresh pty starts in canonical mode"
            );
            assert_ne!(
                before.c_lflag & libc::ECHO,
                0,
                "precondition: a fresh pty starts with echo on"
            );

            let mut serial = Serial::new();
            serial
                .connect(serde_json::json!({ "port": pty.path, "baudRate": 9600 }))
                .await
                .unwrap_or_else(|e| panic!("opening pty {} failed: {e}", pty.path));

            // The line discipline is raw: no line buffering, echo, signals or
            // CR/LF translation, and reads return as soon as one byte arrives.
            let after = termios_of(&pty.slave);
            for (flag, name) in [
                (libc::ICANON, "ICANON"),
                (libc::ECHO, "ECHO"),
                (libc::ISIG, "ISIG"),
                (libc::IEXTEN, "IEXTEN"),
            ] {
                assert_eq!(after.c_lflag & flag, 0, "{name} must be cleared");
            }
            for (flag, name) in [
                (libc::ICRNL, "ICRNL"),
                (libc::INLCR, "INLCR"),
                (libc::IGNCR, "IGNCR"),
                (libc::IXON, "IXON"),
            ] {
                assert_eq!(after.c_iflag & flag, 0, "{name} must be cleared");
            }
            assert_eq!(after.c_oflag & libc::OPOST, 0, "OPOST must be cleared");
            assert_eq!(after.c_cc[libc::VMIN], 1, "VMIN must be 1");
            assert_eq!(after.c_cc[libc::VTIME], 0, "VTIME must be 0");

            // Device -> backend: bytes without a trailing newline arrive at
            // once, and a CR is delivered as CR (no ICRNL translation).
            let mut rx = serial.subscribe_output();
            let mut master = pty.master.try_clone().expect("clone master fd");
            master.write_all(b"ab\rc").expect("write master");
            let got = recv_output_exact(&mut rx, 4).await;
            assert_eq!(got, b"ab\rc", "device bytes must arrive untranslated");

            // Backend -> device: LF is not expanded to CRLF (no OPOST/ONLCR),
            // and nothing the device sent was echoed back before it: echo
            // would be queued on the master when the device wrote, i.e. ahead
            // of these bytes.
            serial.write(b"x\ny").expect("backend write");
            let got = read_master_exact(&pty.master, 3).await;
            assert_eq!(got, b"x\ny", "no echo and no output translation expected");

            serial.disconnect().await.expect("disconnect");
        }

        /// #7440: bytes written the moment the port is open come back from a
        /// loopback device, also to a subscriber that arrives later. The
        /// device echoes at once, like a TX/RX loopback adapter, so its answer
        /// is produced before anyone subscribed to the output.
        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn bytes_written_right_after_open_come_back_from_a_loopback() {
            let pty = open_cooked_pty();
            let mut reader = pty.master.try_clone().expect("clone master fd");
            let mut writer = pty.master.try_clone().expect("clone master fd");
            std::thread::spawn(move || {
                let mut buf = [0u8; 256];
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 || writer.write_all(&buf[..n]).is_err() {
                        break;
                    }
                }
            });
            let mut serial = Serial::new();
            serial
                .connect(serde_json::json!({ "port": pty.path, "baudRate": 115200 }))
                .await
                .unwrap_or_else(|e| panic!("opening pty {} failed: {e}", pty.path));
            serial.write(b"hello1\r").expect("backend write");
            // The echo is back long before the first subscriber comes.
            tokio::time::sleep(Duration::from_millis(300)).await;
            let mut rx = serial.subscribe_output();
            assert_eq!(recv_output_exact(&mut rx, 7).await, b"hello1\r");
            serial.disconnect().await.expect("disconnect");
        }

        /// Bytes already in the port's output queue (written to the tty, not
        /// read by the device yet) when the backend opens the port.
        fn queue_stale_output(pty: &CookedPty) {
            let mut slave = std::fs::File::from(pty.slave.try_clone().expect("clone slave fd"));
            slave.write_all(b"stale").expect("queue stale output");
        }

        /// #7509: a reopen after a drop flushes the port's output queue before
        /// anything is written (Linux's FTDI driver otherwise loses the first
        /// write after the reopen). On a pty the flush shows as the queued
        /// bytes never reaching the device.
        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn a_reopen_after_a_drop_flushes_the_output_queue() {
            let pty = open_cooked_pty();
            queue_stale_output(&pty);
            let mut settings = serde_json::json!({ "port": pty.path, "baudRate": 115200 });
            mark_reopen_after_drop(&mut settings);
            let mut serial = Serial::new();
            serial.connect(settings).await.expect("reopen the pty");
            serial.write(b"fresh").expect("backend write");
            assert_eq!(
                read_master_exact(&pty.master, 5).await,
                b"fresh",
                "the reopen must flush what was queued before it"
            );
            serial.disconnect().await.expect("disconnect");
        }

        /// A first open does not flush (#7509): only a reopen after a drop
        /// needs it.
        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn a_first_open_keeps_the_output_queue() {
            let pty = open_cooked_pty();
            queue_stale_output(&pty);
            let mut serial = Serial::new();
            serial
                .connect(serde_json::json!({ "port": pty.path, "baudRate": 115200 }))
                .await
                .expect("open the pty");
            serial.write(b"fresh").expect("backend write");
            assert_eq!(read_master_exact(&pty.master, 10).await, b"stalefresh");
            serial.disconnect().await.expect("disconnect");
        }

        #[test]
        fn the_reopen_mark_is_read_back() {
            let mut settings = serde_json::json!({ "port": "/dev/ttyUSB0" });
            assert!(!is_reopen_after_drop(&settings));
            mark_reopen_after_drop(&mut settings);
            assert!(is_reopen_after_drop(&settings));
        }
    }
}
