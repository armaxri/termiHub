use super::*;
use std::io;
use std::sync::Mutex as StdMutex;

/// A fake port that records every line change and can be told to fail.
#[derive(Default)]
struct FakePort {
    calls: StdMutex<Vec<String>>,
    fail: StdMutex<bool>,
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
        self.record(format!("dtr={on}"))
    }
    fn set_rts(&self, on: bool) -> io::Result<()> {
        self.record(format!("rts={on}"))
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
            rts_flow_controlled: false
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
