//! Tests for the in-place serial reopen (#5396). A fake port probe and a fake
//! serial backend stand in for the agent host, so no real device is touched.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tokio::sync::mpsc;

use super::*;
use termihub_core::connection::SerialLinePort;
use termihub_core::reconnect_backoff::RECONNECT_POLICY;

const PORT: &str = "/dev/ttyUSB0";

fn identity(serial: &str) -> SerialDeviceIdentity {
    SerialDeviceIdentity {
        vendor_id: "0403".into(),
        product_id: "6001".into(),
        serial_number: Some(serial.into()),
    }
}

/// The agent host's ports as the test sets them: name → identity.
#[derive(Default)]
struct FakeProbe {
    ports: Mutex<HashMap<String, Option<SerialDeviceIdentity>>>,
}

impl FakeProbe {
    fn set(&self, port: &str, id: Option<SerialDeviceIdentity>) {
        self.ports.lock().unwrap().insert(port.into(), id);
    }
    fn unplug(&self, port: &str) {
        self.ports.lock().unwrap().remove(port);
    }
}

impl SerialPortProbe for FakeProbe {
    fn port_present(&self, port: &str) -> bool {
        self.ports.lock().unwrap().contains_key(port)
    }
    fn list_ports(&self) -> Vec<String> {
        self.ports.lock().unwrap().keys().cloned().collect()
    }
    fn identity(&self, port: &str) -> Option<SerialDeviceIdentity> {
        self.ports.lock().unwrap().get(port).cloned().flatten()
    }
}

/// What the fake backends did: each open's port and output sender (dropping
/// a sender is the adapter being unplugged), and every write.
#[derive(Default)]
struct Opens {
    opened: Vec<(String, mpsc::Sender<Vec<u8>>)>,
    writes: Vec<(usize, Vec<u8>)>,
    /// Every open fails with this many errors before succeeding again (a
    /// present port the OS refuses, e.g. busy or no permission).
    failing: usize,
    /// Opens that failed.
    failed: usize,
    /// The ModemManager advisory every open reports (#7497).
    advisory: Option<termihub_core::connection::SerialPortAdvisory>,
}

type SharedOpens = Arc<Mutex<Opens>>;

/// A serial backend that "opens" any port and records it.
struct FakeSerial {
    opens: SharedOpens,
    index: Option<usize>,
    rx: Mutex<Option<OutputReceiver>>,
    /// The opened port's line control (#6761), one per open.
    line: Option<Arc<SerialLineControl>>,
}

/// A line port that accepts every change.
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
    // The input lines (#6770) are not read by these tests.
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

#[async_trait::async_trait]
impl ConnectionType for FakeSerial {
    fn type_id(&self) -> &str {
        "serial"
    }
    fn display_name(&self) -> &str {
        "Serial"
    }
    fn settings_schema(&self) -> SettingsSchema {
        SettingsSchema { groups: vec![] }
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: false,
            graphical: false,
            resize: false,
            persistent: true,
            terminal: true,
            tunneling: false,
        }
    }
    async fn connect(&mut self, settings: Value) -> Result<(), SessionError> {
        let port = settings["port"].as_str().unwrap_or_default().to_string();
        let (tx, rx) = mpsc::channel(16);
        let mut opens = self.opens.lock().unwrap();
        if opens.failing > 0 {
            opens.failing -= 1;
            opens.failed += 1;
            return Err(SessionError::ConnectionFailed(format!("{port} is busy")));
        }
        opens.opened.push((port, tx));
        self.index = Some(opens.opened.len() - 1);
        *self.rx.lock().unwrap() = Some(rx);
        self.line = Some(Arc::new(SerialLineControl::new(
            Arc::new(NullLinePort),
            false,
        )));
        Ok(())
    }
    async fn disconnect(&mut self) -> Result<(), SessionError> {
        Ok(())
    }
    fn is_connected(&self) -> bool {
        self.index.is_some()
    }
    fn write(&self, data: &[u8]) -> Result<(), SessionError> {
        let index = self.index.expect("written only while open");
        self.opens
            .lock()
            .unwrap()
            .writes
            .push((index, data.to_vec()));
        Ok(())
    }
    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
        Ok(())
    }
    fn subscribe_output(&self) -> OutputReceiver {
        self.rx.lock().unwrap().take().expect("one subscriber")
    }
    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        None
    }
    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        None
    }
    fn serial_line_control(&self) -> Option<Arc<SerialLineControl>> {
        self.line.clone()
    }
    fn serial_advisory(&self) -> Option<termihub_core::connection::SerialPortAdvisory> {
        self.index?;
        self.opens.lock().unwrap().advisory.clone()
    }
}

struct Harness {
    probe: Arc<FakeProbe>,
    opens: SharedOpens,
    reopen: SerialReopen,
    status: ReopenStatusRx,
    output: OutputReceiver,
}

impl Harness {
    /// A wrapper opened on [`PORT`], whose device has identity `S1`.
    async fn open() -> Self {
        let probe = Arc::new(FakeProbe::default());
        probe.set(PORT, Some(identity("S1")));
        let opens: SharedOpens = Arc::default();
        let factory_opens = Arc::clone(&opens);
        let factory: ConnectionFactory = Arc::new(move || {
            Box::new(FakeSerial {
                opens: Arc::clone(&factory_opens),
                index: None,
                rx: Mutex::new(None),
                line: None,
            }) as Box<dyn ConnectionType>
        });
        // No jitter, so the backoff windows are the policy's nominal ones.
        let policy = BackoffConfig {
            jitter_ratio: 0.0,
            ..RECONNECT_POLICY
        };
        let probe_dyn: Arc<dyn SerialPortProbe> = probe.clone();
        let mut reopen = SerialReopen::with_policy(factory, probe_dyn, policy, Box::new(|| 0.0));
        let status = reopen.status_watch();
        reopen
            .connect(json!({ "port": PORT, "baudRate": 115200 }))
            .await
            .expect("first open");
        let output = reopen.subscribe_output();
        Self {
            probe,
            opens,
            reopen,
            status,
            output,
        }
    }

    fn open_count(&self) -> usize {
        self.opens.lock().unwrap().opened.len()
    }

    fn opened_port(&self, index: usize) -> String {
        self.opens.lock().unwrap().opened[index].0.clone()
    }

    /// The backend `index` produces `data`.
    async fn emit(&self, index: usize, data: &[u8]) {
        let tx = self.opens.lock().unwrap().opened[index].1.clone();
        tx.send(data.to_vec()).await.expect("backend output");
    }

    /// The adapter behind backend `index` drops: its output ends.
    fn drop_port(&self, index: usize) {
        let (closed, _) = mpsc::channel(1);
        self.opens.lock().unwrap().opened[index].1 = closed;
    }

    /// Wait (in paused time) for the next published step matching `pred`.
    async fn wait_for(&mut self, pred: impl Fn(&SessionReconnectStatus) -> bool) -> ReopenStatus {
        tokio::time::timeout(Duration::from_secs(600), async {
            loop {
                if let Some(status) = self.status.borrow_and_update().clone() {
                    if pred(&status.status) {
                        return status;
                    }
                }
                self.status.changed().await.expect("status sender alive");
            }
        })
        .await
        .expect("the expected reconnect step")
    }
}

fn waiting_reason(status: &SessionReconnectStatus) -> Option<&str> {
    match status {
        SessionReconnectStatus::Waiting { reason, .. } => reason.as_deref(),
        _ => None,
    }
}

/// Whether the step is the wait for the absent device on [`PORT`] (#7111).
fn waits_for_device(status: &SessionReconnectStatus) -> bool {
    matches!(
        status,
        SessionReconnectStatus::Waiting { waiting_for_device: Some(p), delay_ms: 0, .. } if p == PORT
    )
}

#[tokio::test(start_paused = true)]
async fn drop_absent_different_device_then_the_original_is_reopened() {
    let mut h = Harness::open().await;
    h.emit(0, b"before").await;
    assert_eq!(h.output.recv().await.as_deref(), Some(&b"before"[..]));

    // Unplug: the port is gone and its output ends.
    h.probe.unplug(PORT);
    h.drop_port(0);
    let first = h
        .wait_for(|s| matches!(s, SessionReconnectStatus::Waiting { attempt: 0, .. }))
        .await;
    assert_eq!(
        first.status,
        SessionReconnectStatus::Waiting {
            attempt: 0,
            delay_ms: 1_000,
            reason: Some(format!("Serial port {PORT} disconnected.")),
            waiting_for_device: None,
        }
    );
    // While the port is down, typing has nowhere to go.
    assert!(h.reopen.write(b"x").is_err());

    // The first check finds no port: the loop waits for the device and counts
    // no attempt (#7111).
    let absent = h.wait_for(waits_for_device).await;
    assert_eq!(
        absent.status,
        SessionReconnectStatus::Waiting {
            attempt: 0,
            delay_ms: 0,
            reason: Some(format!("Serial port {PORT} is not present.")),
            waiting_for_device: Some(PORT.into()),
        }
    );

    // Another adapter appears on the same name: it is never opened, and the
    // wait says so.
    h.probe.set(PORT, Some(identity("OTHER")));
    let different = h
        .wait_for(|s| waiting_reason(s).is_some_and(|r| r.contains("different device")))
        .await;
    assert!(waits_for_device(&different.status));
    assert!(matches!(
        different.status,
        SessionReconnectStatus::Waiting { attempt: 0, .. }
    ));
    assert_eq!(h.open_count(), 1, "a different device must not be opened");

    // The original adapter is back: the same session reopens it.
    h.probe.set(PORT, Some(identity("S1")));
    let done = h
        .wait_for(|s| matches!(s, SessionReconnectStatus::Reconnected { .. }))
        .await;
    assert!(done.seq > different.seq, "steps carry a growing sequence");
    assert_eq!(h.open_count(), 2);
    assert_eq!(h.opened_port(1), PORT);

    // Output and input flow through the reopened port, on the same session.
    h.emit(1, b"after").await;
    assert_eq!(h.output.recv().await.as_deref(), Some(&b"after"[..]));
    h.reopen.write(b"hi").expect("write after the reopen");
    assert_eq!(h.opens.lock().unwrap().writes, vec![(1, b"hi".to_vec())]);
    assert!(h.reopen.is_connected());
}

#[tokio::test(start_paused = true)]
async fn an_unidentifiable_device_on_the_name_is_not_opened() {
    let mut h = Harness::open().await;
    h.probe.unplug(PORT);
    h.drop_port(0);
    h.probe.set(PORT, None);
    let unverified = h
        .wait_for(|s| waiting_reason(s).is_some_and(|r| r.contains("could not be identified")))
        .await;
    assert!(waits_for_device(&unverified.status));
    assert!(matches!(
        unverified.status,
        SessionReconnectStatus::Waiting { attempt: 0, .. }
    ));
    assert_eq!(h.open_count(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_renamed_port_is_followed_on_a_unique_serial_match() {
    let mut h = Harness::open().await;
    h.probe.unplug(PORT);
    h.drop_port(0);
    h.probe.set("/dev/ttyUSB1", Some(identity("S1")));
    h.wait_for(|s| matches!(s, SessionReconnectStatus::Reconnected { .. }))
        .await;
    assert_eq!(h.opened_port(1), "/dev/ttyUSB1");
}

/// #7497: the `reconnected` step carries the reopened port's ModemManager
/// advisory, so the desktop can say why the first input may get no answer.
#[tokio::test(start_paused = true)]
async fn the_reconnected_step_carries_the_reopened_ports_advisory() {
    let mut h = Harness::open().await;
    let advisory = termihub_core::connection::SerialPortAdvisory {
        port: PORT.into(),
        prober: "ModemManager".into(),
    };
    h.opens.lock().unwrap().advisory = Some(advisory.clone());
    h.probe.unplug(PORT);
    h.drop_port(0);
    h.probe.set(PORT, Some(identity("S1")));
    let done = h
        .wait_for(|s| matches!(s, SessionReconnectStatus::Reconnected { .. }))
        .await;
    assert_eq!(
        done.status,
        SessionReconnectStatus::Reconnected {
            serial_advisory: Some(advisory)
        }
    );
}

/// #7111: an absent device never uses up the attempts. The loop waits far
/// past the policy's give-up window (181 s) and reopens the device within a
/// second of it coming back.
#[tokio::test(start_paused = true)]
async fn an_absent_device_is_waited_for_and_reopened_at_once_on_arrival() {
    let mut h = Harness::open().await;
    h.probe.unplug(PORT);
    h.drop_port(0);
    let waiting = h.wait_for(waits_for_device).await;

    // Ten minutes: far past the 181 s the policy would allow for failures.
    tokio::time::sleep(Duration::from_secs(600)).await;
    assert_eq!(
        *h.status.borrow(),
        Some(waiting.clone()),
        "one step for the wait, no countdown churn and no give-up"
    );
    assert_eq!(h.open_count(), 1);
    assert_eq!(h.reopen.end_cause(), None);

    // Plug it back in: the reopen follows within one presence check.
    h.probe.set(PORT, Some(identity("S1")));
    let plugged_at = tokio::time::Instant::now();
    h.wait_for(|s| matches!(s, SessionReconnectStatus::Reconnected { .. }))
        .await;
    assert!(
        plugged_at.elapsed() <= Duration::from_millis(DEVICE_PRESENCE_POLL_MS),
        "reopened {:?} after the replug",
        plugged_at.elapsed()
    );
    assert_eq!(h.open_count(), 2);
}

/// #7111: real open errors on a present port still count, back off and end
/// the session at the policy's limit.
#[tokio::test(start_paused = true)]
async fn open_errors_on_a_present_port_give_up_at_the_policy_limit() {
    let mut h = Harness::open().await;
    h.opens.lock().unwrap().failing = usize::MAX;
    h.drop_port(0);
    let gave_up = h
        .wait_for(|s| matches!(s, SessionReconnectStatus::GaveUp { .. }))
        .await;
    assert!(matches!(
        &gave_up.status,
        SessionReconnectStatus::GaveUp { reason: Some(r) } if r.contains("could not be opened")
    ));
    assert_eq!(
        h.opens.lock().unwrap().failed,
        RECONNECT_POLICY.max_attempts as usize,
        "the policy's ten attempts, no more"
    );
    // The session output closes, so the daemon ends the session — and says
    // the device is gone, so the desktop ends the tab (#5783).
    assert_eq!(h.output.recv().await, None);
    assert_eq!(h.reopen.end_cause(), Some(SessionEndCause::DeviceGone));

    // Nothing is opened after the give-up.
    h.opens.lock().unwrap().failing = 0;
    tokio::time::sleep(Duration::from_secs(600)).await;
    assert_eq!(h.open_count(), 1);
}

/// #7111: absent stretches between open errors do not count; only the errors
/// do. Unplugged for ten minutes between refused opens, the loop still gives
/// up after exactly the policy's ten open errors.
#[tokio::test(start_paused = true)]
async fn absent_stretches_between_open_errors_do_not_count() {
    let mut h = Harness::open().await;
    h.opens.lock().unwrap().failing = usize::MAX;
    h.drop_port(0);
    // Two refused opens: attempts 1 and 2.
    h.wait_for(|s| {
        matches!(s, SessionReconnectStatus::Waiting { attempt: 2, delay_ms, .. } if *delay_ms > 0)
    })
    .await;
    // Unplugged for ten minutes.
    h.probe.unplug(PORT);
    let waiting = h.wait_for(waits_for_device).await;
    assert!(matches!(
        waiting.status,
        SessionReconnectStatus::Waiting { attempt: 2, .. }
    ));
    tokio::time::sleep(Duration::from_secs(600)).await;
    assert_eq!(h.opens.lock().unwrap().failed, 2);

    // Back, but the OS still refuses it: the remaining eight attempts run.
    h.probe.set(PORT, Some(identity("S1")));
    h.wait_for(|s| matches!(s, SessionReconnectStatus::GaveUp { .. }))
        .await;
    assert_eq!(
        h.opens.lock().unwrap().failed,
        RECONNECT_POLICY.max_attempts as usize
    );
}

#[tokio::test(start_paused = true)]
async fn stop_cancels_the_loop() {
    let mut h = Harness::open().await;
    h.probe.unplug(PORT);
    h.drop_port(0);
    h.wait_for(waits_for_device).await;
    assert_eq!(h.reopen.end_cause(), None, "no cause while reopening");

    // The desktop's Stop closes the session, which disconnects the backend.
    h.reopen.disconnect().await.expect("disconnect");
    let last = h.status.borrow().clone();
    assert_eq!(h.output.recv().await, None, "the session output ends");
    assert_eq!(h.reopen.end_cause(), None, "a stop is not a lost device");

    // The device comes back later: nothing is opened and no step follows.
    h.probe.set(PORT, Some(identity("S1")));
    tokio::time::sleep(Duration::from_secs(600)).await;
    assert_eq!(h.open_count(), 1);
    assert_eq!(*h.status.borrow(), last);
}

#[tokio::test(start_paused = true)]
async fn disconnect_while_connected_ends_without_a_reopen() {
    let mut h = Harness::open().await;
    h.reopen.disconnect().await.expect("disconnect");
    assert_eq!(h.output.recv().await, None);
    assert!(h.status.borrow().is_none(), "a plain close is not a drop");
    assert_eq!(h.reopen.end_cause(), None);
    assert_eq!(h.open_count(), 1);
}

#[test]
fn only_serial_with_auto_reconnect_on_reopens() {
    assert!(wants_reopen("serial", &json!({ "port": PORT })));
    assert!(wants_reopen(
        "serial",
        &json!({ "port": PORT, "autoReconnect": true })
    ));
    assert!(!wants_reopen(
        "serial",
        &json!({ "port": PORT, "autoReconnect": false })
    ));
    assert!(!wants_reopen("ssh", &json!({ "host": "h" })));
    assert!(!wants_reopen("telnet", &json!({ "host": "h" })));
}

#[test]
fn a_status_serializes_with_its_sequence_and_state() {
    let status = ReopenStatus {
        seq: 2,
        status: SessionReconnectStatus::Connecting {
            attempt: 1,
            reason: None,
        },
    };
    assert_eq!(
        serde_json::to_value(&status).unwrap(),
        json!({ "seq": 2, "state": "connecting", "attempt": 1 })
    );
    assert!(status.is_running());
    assert!(!status.is_gave_up());
}

/// #6761: line control reaches the port that is open now — none while the
/// port is down, the reopened port's own once it is back.
#[tokio::test(start_paused = true)]
async fn line_control_follows_the_reopened_port() {
    let mut h = Harness::open().await;
    let first = h.reopen.serial_line_control().expect("the open port's");
    assert!(h.reopen.serial_line().is_some());

    h.probe.unplug(PORT);
    h.drop_port(0);
    h.wait_for(|s| matches!(s, SessionReconnectStatus::Waiting { .. }))
        .await;
    assert!(
        h.reopen.serial_line_control().is_none(),
        "no port while down"
    );

    h.probe.set(PORT, Some(identity("S1")));
    h.wait_for(|s| matches!(s, SessionReconnectStatus::Reconnected { .. }))
        .await;
    let reopened = h.reopen.serial_line_control().expect("the reopened port's");
    assert!(!Arc::ptr_eq(&first, &reopened));
}

/// #7602: the moment `reconnected` is visible, a write goes to the reopened
/// port. The desktop types as soon as it hears the step; the port used to be
/// put in place only after it was published, so a write in between found no
/// port and was dropped (the first echo after a replug never came back).
/// This drives one reopen loop to its end and checks the wrapper's port at
/// the very point the step is out, with nothing run in between.
#[tokio::test(start_paused = true)]
async fn the_port_is_in_place_when_reconnected_is_published() {
    let probe = Arc::new(FakeProbe::default());
    probe.set(PORT, Some(identity("S1")));
    let opens: SharedOpens = Arc::default();
    let factory_opens = Arc::clone(&opens);
    let factory: ConnectionFactory = Arc::new(move || {
        Box::new(FakeSerial {
            opens: Arc::clone(&factory_opens),
            index: None,
            rx: Mutex::new(None),
            line: None,
        }) as Box<dyn ConnectionType>
    });
    let (output_tx, _output_rx) = mpsc::channel(OUTPUT_CHANNEL_CAPACITY);
    let (status_tx, mut status) = watch::channel(None);
    let inner: Arc<Mutex<Option<Box<dyn ConnectionType>>>> = Arc::new(Mutex::new(None));
    let mut supervisor = Supervisor {
        factory,
        probe: probe.clone(),
        policy: BackoffConfig {
            jitter_ratio: 0.0,
            ..RECONNECT_POLICY
        },
        jitter: Box::new(|| 0.0),
        inner: Arc::clone(&inner),
        output_tx,
        status_tx: Arc::new(status_tx),
        end_cause: EndCauseSlot::new(),
        cancel: CancellationToken::new(),
        settings: json!({ "port": PORT, "baudRate": 115200 }),
        configured: Some(PORT.to_string()),
        remembered: Some(identity("S1")),
        seq: 0,
    };

    let reopened = supervisor.reopen(PORT).await;
    assert!(reopened.is_some(), "the port reopens");
    let published = status.borrow_and_update().clone().expect("a step");
    assert!(published.is_reconnected(), "{published:?}");

    // What `SerialReopen::write` does with the desktop's first keystrokes.
    let wrote = inner
        .lock()
        .unwrap()
        .as_ref()
        .map(|conn| conn.write(b"back1\r"));
    assert!(
        matches!(wrote, Some(Ok(()))),
        "a write right after `reconnected` must reach the reopened port"
    );
    assert_eq!(opens.lock().unwrap().writes, vec![(0, b"back1\r".to_vec())]);
}
