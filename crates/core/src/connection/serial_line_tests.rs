use super::*;
use std::io;
use std::sync::Mutex as StdMutex;

/// A fake port that records every line change and can be told to fail.
///
/// It is wired as a loopback adapter (#6770): DSR reads the level DTR was
/// last driven to and CTS the level of RTS. CD and RI stay low.
struct FakePort {
    calls: StdMutex<Vec<String>>,
    fail: StdMutex<bool>,
    dtr: StdMutex<bool>,
    rts: StdMutex<bool>,
    /// Whether the port can switch its baud rate while open (#6931).
    baud_capable: bool,
}

impl Default for FakePort {
    fn default() -> Self {
        Self {
            calls: StdMutex::default(),
            fail: StdMutex::default(),
            // The OS raises both output lines when it opens a port.
            dtr: StdMutex::new(true),
            rts: StdMutex::new(true),
            baud_capable: false,
        }
    }
}

impl FakePort {
    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }

    fn record(&self, call: String) -> io::Result<()> {
        if *self.fail.lock().unwrap() {
            return Err(io::Error::other("device gone"));
        }
        self.calls.lock().unwrap().push(call);
        Ok(())
    }
}

impl SerialLinePort for FakePort {
    fn set_break(&self, on: bool) -> io::Result<()> {
        self.record(format!("break={on}"))
    }
    fn set_dtr(&self, on: bool) -> io::Result<()> {
        self.record(format!("dtr={on}"))?;
        *self.dtr.lock().unwrap() = on;
        Ok(())
    }
    fn set_rts(&self, on: bool) -> io::Result<()> {
        self.record(format!("rts={on}"))?;
        *self.rts.lock().unwrap() = on;
        Ok(())
    }
    fn read_dsr(&self) -> io::Result<bool> {
        self.read(&self.dtr)
    }
    fn read_cts(&self) -> io::Result<bool> {
        self.read(&self.rts)
    }
    fn read_cd(&self) -> io::Result<bool> {
        self.read(&StdMutex::new(false))
    }
    fn read_ri(&self) -> io::Result<bool> {
        self.read(&StdMutex::new(false))
    }
    fn can_set_baud_rate(&self) -> bool {
        self.baud_capable
    }
    fn set_baud_rate(&self, baud_rate: u32) -> io::Result<()> {
        self.record(format!("baud={baud_rate}"))
    }
}

impl FakePort {
    fn read(&self, line: &StdMutex<bool>) -> io::Result<bool> {
        if *self.fail.lock().unwrap() {
            return Err(io::Error::other("device gone"));
        }
        Ok(*line.lock().unwrap())
    }
}

fn control(rts_flow_controlled: bool) -> (Arc<FakePort>, SerialLineControl) {
    let port = Arc::new(FakePort::default());
    let control = SerialLineControl::new(port.clone(), rts_flow_controlled);
    (port, control)
}

#[test]
fn a_fresh_port_has_dtr_and_rts_raised() {
    let (_, control) = control(false);
    assert_eq!(
        control.state(),
        SerialLineState {
            dtr: true,
            rts: true,
            rts_flow_controlled: false,
            baud_rate: None,
        }
    );
}

#[tokio::test]
async fn set_dtr_and_rts_drive_the_port_and_the_state() {
    let (port, control) = control(false);
    let state = control
        .apply(SerialLineAction::SetDtr { on: false })
        .await
        .unwrap();
    assert!(!state.dtr);
    let state = control
        .apply(SerialLineAction::SetRts { on: false })
        .await
        .unwrap();
    assert!(!state.rts);
    assert_eq!(port.calls(), vec!["dtr=false", "rts=false"]);
    assert_eq!(control.state(), state);
}

#[tokio::test]
async fn rts_is_refused_under_hardware_flow_control() {
    let (port, control) = control(true);
    let err = control
        .apply(SerialLineAction::SetRts { on: false })
        .await
        .unwrap_err();
    assert!(matches!(err, SerialLineError::RtsFlowControlled));
    assert!(port.calls().is_empty());
    assert!(control.state().rts);
}

#[tokio::test(start_paused = true)]
async fn send_break_holds_then_releases_the_break() {
    let (port, control) = control(false);
    let started = tokio::time::Instant::now();
    control
        .apply(SerialLineAction::SendBreak { duration_ms: 250 })
        .await
        .unwrap();
    assert!(started.elapsed() >= Duration::from_millis(250));
    assert_eq!(port.calls(), vec!["break=true", "break=false"]);
}

#[tokio::test(start_paused = true)]
async fn pulse_dtr_flips_and_restores_the_current_level() {
    let (port, control) = control(false);
    let state = control
        .apply(SerialLineAction::PulseDtr { duration_ms: 100 })
        .await
        .unwrap();
    assert!(state.dtr);
    control
        .apply(SerialLineAction::SetDtr { on: false })
        .await
        .unwrap();
    let state = control
        .apply(SerialLineAction::PulseDtr { duration_ms: 100 })
        .await
        .unwrap();
    assert!(!state.dtr);
    assert_eq!(
        port.calls(),
        vec![
            "dtr=false",
            "dtr=true",
            "dtr=false",
            "dtr=true",
            "dtr=false"
        ]
    );
}

#[tokio::test]
async fn durations_out_of_range_are_rejected_before_touching_the_port() {
    let (port, control) = control(false);
    for duration_ms in [0, MAX_LINE_PULSE_MS + 1] {
        for action in [
            SerialLineAction::SendBreak { duration_ms },
            SerialLineAction::PulseDtr { duration_ms },
        ] {
            let err = control.apply(action).await.unwrap_err();
            assert!(matches!(err, SerialLineError::InvalidDuration(d) if d == duration_ms));
        }
    }
    assert!(port.calls().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_cancelled_break_still_releases_the_line() {
    let (port, control) = control(false);
    let control = Arc::new(control);
    let task = {
        let control = control.clone();
        tokio::spawn(async move {
            control
                .apply(SerialLineAction::SendBreak { duration_ms: 1_000 })
                .await
        })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    task.abort();
    let _ = task.await;
    assert_eq!(port.calls(), vec!["break=true", "break=false"]);
}

#[tokio::test]
async fn a_port_error_leaves_the_state_unchanged() {
    let (port, control) = control(false);
    *port.fail.lock().unwrap() = true;
    let err = control
        .apply(SerialLineAction::SetDtr { on: false })
        .await
        .unwrap_err();
    assert!(matches!(err, SerialLineError::Io(_)));
    assert!(control.state().dtr);
}

#[test]
fn actions_use_the_camel_case_wire_shape() {
    let json = serde_json::to_value(SerialLineAction::SendBreak { duration_ms: 300 }).unwrap();
    assert_eq!(
        json,
        serde_json::json!({ "kind": "sendBreak", "durationMs": 300 })
    );
    let action: SerialLineAction =
        serde_json::from_value(serde_json::json!({ "kind": "setRts", "on": true })).unwrap();
    assert_eq!(action, SerialLineAction::SetRts { on: true });
    let state = serde_json::to_value(SerialLineState {
        dtr: true,
        rts: false,
        rts_flow_controlled: true,
        baud_rate: None,
    })
    .unwrap();
    assert_eq!(
        state,
        serde_json::json!({ "dtr": true, "rts": false, "rtsFlowControlled": true })
    );
}

/// #6761: a direct port serves the location-independent [`SerialLine`] seam
/// the agent and the desktop's proxy share, with the same levels and errors.
#[tokio::test]
async fn the_port_serves_the_serial_line_seam() {
    let (port, control) = control(true);
    let line: Arc<dyn SerialLine> = Arc::new(control);
    assert!(line.line_state().await.unwrap().rts_flow_controlled);
    let state = line
        .apply_action(SerialLineAction::SetDtr { on: false })
        .await
        .unwrap();
    assert!(!state.dtr);
    assert_eq!(line.line_state().await.unwrap(), state);
    assert!(matches!(
        line.apply_action(SerialLineAction::SetRts { on: false })
            .await,
        Err(SerialLineError::RtsFlowControlled)
    ));
    assert_eq!(port.calls(), vec!["dtr=false"]);
}

#[test]
fn a_remote_refusal_reads_as_the_agents_own_words() {
    let err = SerialLineError::Remote("RTS is driven by hardware flow control".into());
    assert_eq!(err.to_string(), "RTS is driven by hardware flow control");
}

/// On a looped adapter the input lines follow the outputs (#6770): DSR
/// tracks DTR and CTS tracks RTS after every change.
#[tokio::test]
async fn read_inputs_reports_dsr_and_cts_following_dtr_and_rts() {
    let (_, control) = control(false);
    let inputs = control.read_inputs().await.unwrap();
    assert_eq!(
        inputs,
        SerialInputLines {
            dsr: true,
            cts: true,
            cd: false,
            ri: false
        }
    );
    control
        .apply(SerialLineAction::SetDtr { on: false })
        .await
        .unwrap();
    let inputs = control.read_inputs().await.unwrap();
    assert!(!inputs.dsr);
    assert!(inputs.cts);
    control
        .apply(SerialLineAction::SetRts { on: false })
        .await
        .unwrap();
    let inputs = control.read_inputs().await.unwrap();
    assert!(!inputs.dsr);
    assert!(!inputs.cts);
    control
        .apply(SerialLineAction::SetDtr { on: true })
        .await
        .unwrap();
    let inputs = control.read_inputs().await.unwrap();
    assert!(inputs.dsr);
    assert!(!inputs.cts);
}

/// A read issued during a DTR pulse waits for the pulse to end, so it sees
/// the restored level rather than the flipped one (#6770).
#[tokio::test(start_paused = true)]
async fn read_inputs_waits_out_a_running_pulse() {
    let (_, control) = control(false);
    let control = Arc::new(control);
    let pulse = {
        let control = control.clone();
        tokio::spawn(async move {
            control
                .apply(SerialLineAction::PulseDtr { duration_ms: 100 })
                .await
        })
    };
    tokio::time::sleep(Duration::from_millis(10)).await;
    let started = tokio::time::Instant::now();
    let inputs = control.read_inputs().await.unwrap();
    assert!(started.elapsed() >= Duration::from_millis(80));
    assert!(inputs.dsr, "DSR must read the restored DTR level");
    pulse.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_failed_input_read_is_an_io_error() {
    let (port, control) = control(false);
    *port.fail.lock().unwrap() = true;
    let err = control.read_inputs().await.unwrap_err();
    assert!(matches!(err, SerialLineError::Io(_)));
}

#[test]
fn input_lines_use_the_camel_case_wire_shape() {
    let json = serde_json::to_value(SerialInputLines {
        dsr: true,
        cts: false,
        cd: false,
        ri: true,
    })
    .unwrap();
    assert_eq!(
        json,
        serde_json::json!({ "dsr": true, "cts": false, "cd": false, "ri": true })
    );
}

/// A port that can switch its rate in place (#6931), opened at 115200.
fn baud_control() -> (Arc<FakePort>, SerialLineControl) {
    let port = Arc::new(FakePort {
        baud_capable: true,
        ..FakePort::default()
    });
    let control = SerialLineControl::new(port.clone(), false).with_baud_rate(115_200);
    (port, control)
}

#[tokio::test]
async fn set_baud_rate_reconfigures_the_open_port_and_reports_the_new_rate() {
    let (port, control) = baud_control();
    assert_eq!(control.state().baud_rate, Some(115_200));
    let state = control
        .apply(SerialLineAction::SetBaudRate {
            baud_rate: 1_500_000,
        })
        .await
        .unwrap();
    assert_eq!(state.baud_rate, Some(1_500_000));
    // The other lines are untouched: the session stays open, nothing reopens.
    assert!(state.dtr && state.rts);
    assert_eq!(port.calls(), vec!["baud=1500000"]);
    assert_eq!(control.state(), state);
}

#[tokio::test]
async fn a_zero_baud_rate_is_refused_before_the_port() {
    let (port, control) = baud_control();
    let err = control
        .apply(SerialLineAction::SetBaudRate { baud_rate: 0 })
        .await
        .unwrap_err();
    assert!(matches!(err, SerialLineError::InvalidBaudRate(0)));
    assert!(port.calls().is_empty());
}

#[tokio::test]
async fn a_port_that_cannot_switch_reports_no_rate_and_refuses_the_action() {
    let port = Arc::new(FakePort::default());
    let control = SerialLineControl::new(port.clone(), false).with_baud_rate(9600);
    assert_eq!(control.state().baud_rate, None);
    let err = control
        .apply(SerialLineAction::SetBaudRate { baud_rate: 57_600 })
        .await
        .unwrap_err();
    assert!(matches!(err, SerialLineError::BaudRateUnsupported));
    assert!(port.calls().is_empty());
}

#[tokio::test]
async fn a_failed_baud_change_keeps_the_old_rate() {
    let (port, control) = baud_control();
    *port.fail.lock().unwrap() = true;
    let err = control
        .apply(SerialLineAction::SetBaudRate { baud_rate: 921_600 })
        .await
        .unwrap_err();
    assert!(matches!(err, SerialLineError::Io(_)));
    assert_eq!(control.state().baud_rate, Some(115_200));
}

#[test]
fn baud_rate_uses_the_camel_case_wire_shape() {
    let json = serde_json::to_value(SerialLineAction::SetBaudRate { baud_rate: 74_880 }).unwrap();
    assert_eq!(
        json,
        serde_json::json!({ "kind": "setBaudRate", "baudRate": 74880 })
    );
    let state = serde_json::to_value(SerialLineState {
        dtr: true,
        rts: true,
        rts_flow_controlled: false,
        baud_rate: Some(74_880),
    })
    .unwrap();
    assert_eq!(state["baudRate"], 74880);
    // An agent from before 0.51.0 sends no `baudRate`: it reads as `None`.
    let old: SerialLineState = serde_json::from_value(
        serde_json::json!({ "dtr": true, "rts": true, "rtsFlowControlled": false }),
    )
    .unwrap();
    assert_eq!(old.baud_rate, None);
}
