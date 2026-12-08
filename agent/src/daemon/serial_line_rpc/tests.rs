//! Serial line control over the session-daemon frame protocol (#6761).

use super::*;
use std::sync::Mutex as StdMutex;

use termihub_core::connection::{SerialLineControl, SerialLinePort};

/// A port that records every line change and can be told to fail.
#[derive(Default)]
struct FakePort {
    calls: StdMutex<Vec<String>>,
    fail: StdMutex<bool>,
}

impl FakePort {
    fn record(&self, call: String) -> std::io::Result<()> {
        if *self.fail.lock().unwrap() {
            return Err(std::io::Error::other("device gone"));
        }
        self.calls.lock().unwrap().push(call);
        Ok(())
    }
}

impl SerialLinePort for FakePort {
    fn set_break(&self, on: bool) -> std::io::Result<()> {
        self.record(format!("break={on}"))
    }
    fn set_dtr(&self, on: bool) -> std::io::Result<()> {
        self.record(format!("dtr={on}"))
    }
    fn set_rts(&self, on: bool) -> std::io::Result<()> {
        self.record(format!("rts={on}"))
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

fn line(rts_flow_controlled: bool) -> (Arc<FakePort>, Arc<dyn SerialLine>) {
    let port = Arc::new(FakePort::default());
    let control = SerialLineControl::new(port.clone(), rts_flow_controlled);
    (port, Arc::new(control))
}

fn raised() -> SerialLineState {
    SerialLineState {
        dtr: true,
        rts: true,
        rts_flow_controlled: false,
        baud_rate: None,
    }
}

// ── Wire shapes ─────────────────────────────────────────────────────

#[test]
fn request_wire_shapes() {
    let state = SerialLineRequest {
        id: 1,
        op: SerialLineOp::State,
    };
    assert_eq!(
        serde_json::to_value(&state).unwrap(),
        serde_json::json!({ "id": 1, "op": "state" })
    );
    let apply = SerialLineRequest {
        id: 2,
        op: SerialLineOp::Apply {
            action: SerialLineAction::PulseDtr { duration_ms: 100 },
        },
    };
    let v = serde_json::to_value(&apply).unwrap();
    assert_eq!(
        v,
        serde_json::json!({
            "id": 2,
            "op": "apply",
            "action": { "kind": "pulseDtr", "durationMs": 100 }
        })
    );
    assert_eq!(
        serde_json::from_value::<SerialLineRequest>(v).unwrap(),
        apply
    );
}

#[test]
fn every_serial_line_error_survives_the_wire() {
    let cases = [
        (SerialLineError::RtsFlowControlled, "RTS is driven"),
        (SerialLineError::InvalidDuration(0), "got 0"),
        (
            SerialLineError::InvalidBaudRate(0),
            "positive number, got 0",
        ),
        (
            SerialLineError::BaudRateUnsupported,
            "cannot change its baud rate",
        ),
        (
            SerialLineError::Io(std::io::Error::other("device gone")),
            "serial line control failed: device gone",
        ),
        (
            SerialLineError::Remote("reconnecting".into()),
            "reconnecting",
        ),
    ];
    for (error, text) in cases {
        let wire = WireSerialLineError::from(error);
        let bytes = serde_json::to_vec(&wire).unwrap();
        let back: WireSerialLineError = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(back, wire);
        let message = SerialLineError::from(back).to_string();
        assert!(message.contains(text), "{message:?} lacks {text:?}");
    }
}

// ── Daemon side ─────────────────────────────────────────────────────

#[tokio::test]
async fn serve_reads_and_drives_the_backends_port() {
    let (port, line) = line(false);
    assert_eq!(
        serve(Some(line.clone()), SerialLineOp::State).await,
        SerialLineOutcome::State { state: raised() }
    );
    let outcome = serve(
        Some(line),
        SerialLineOp::Apply {
            action: SerialLineAction::SetRts { on: false },
        },
    )
    .await;
    assert_eq!(
        outcome,
        SerialLineOutcome::State {
            state: SerialLineState {
                rts: false,
                ..raised()
            }
        }
    );
    assert_eq!(*port.calls.lock().unwrap(), vec!["rts=false"]);
}

#[tokio::test]
async fn serve_reports_a_refused_or_failed_action() {
    let (_, locked) = line(true);
    assert_eq!(
        serve(
            Some(locked),
            SerialLineOp::Apply {
                action: SerialLineAction::SetRts { on: false },
            },
        )
        .await,
        SerialLineOutcome::Failed {
            error: WireSerialLineError::RtsFlowControlled
        }
    );
    let (port, line) = line(false);
    *port.fail.lock().unwrap() = true;
    assert_eq!(
        serve(
            Some(line),
            SerialLineOp::Apply {
                action: SerialLineAction::SetDtr { on: false },
            },
        )
        .await,
        SerialLineOutcome::Failed {
            error: WireSerialLineError::Io {
                message: "device gone".into()
            }
        }
    );
}

/// A port that can switch its rate in place (#6931).
struct BaudPort(FakePort);

impl SerialLinePort for BaudPort {
    fn set_break(&self, on: bool) -> std::io::Result<()> {
        self.0.set_break(on)
    }
    fn set_dtr(&self, on: bool) -> std::io::Result<()> {
        self.0.set_dtr(on)
    }
    fn set_rts(&self, on: bool) -> std::io::Result<()> {
        self.0.set_rts(on)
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
    fn can_set_baud_rate(&self) -> bool {
        true
    }
    fn set_baud_rate(&self, baud_rate: u32) -> std::io::Result<()> {
        self.0.record(format!("baud={baud_rate}"))
    }
}

/// #6931: the daemon switches its port's rate and reports the new one; a port
/// that cannot switch refuses with a typed error that survives the socket.
#[tokio::test]
async fn serve_switches_the_baud_rate_of_a_capable_port() {
    let port = Arc::new(BaudPort(FakePort::default()));
    let capable: Arc<dyn SerialLine> =
        Arc::new(SerialLineControl::new(port.clone(), false).with_baud_rate(115_200));
    let outcome = serve(
        Some(capable),
        SerialLineOp::Apply {
            action: SerialLineAction::SetBaudRate {
                baud_rate: 1_500_000,
            },
        },
    )
    .await;
    assert_eq!(
        outcome,
        SerialLineOutcome::State {
            state: SerialLineState {
                baud_rate: Some(1_500_000),
                ..raised()
            }
        }
    );
    assert_eq!(*port.0.calls.lock().unwrap(), vec!["baud=1500000"]);

    let (_, fixed) = line(false);
    let refused = serve(
        Some(fixed),
        SerialLineOp::Apply {
            action: SerialLineAction::SetBaudRate { baud_rate: 9600 },
        },
    )
    .await;
    assert_eq!(
        refused,
        SerialLineOutcome::Failed {
            error: WireSerialLineError::BaudRateUnsupported
        }
    );
}

#[tokio::test]
async fn serve_without_a_port_says_it_is_reconnecting() {
    assert!(matches!(
        serve(None, SerialLineOp::State).await,
        SerialLineOutcome::Failed {
            error: WireSerialLineError::Unavailable { .. }
        }
    ));
}

// ── Worker side: reply routing ──────────────────────────────────────

#[tokio::test]
async fn channel_routes_a_reply_to_its_request_only() {
    let channel = SerialLineChannel::default();
    let (first, rx_first) = channel.register();
    let (second, rx_second) = channel.register();
    assert_ne!(first, second);
    let reply = SerialLineResponse {
        id: second,
        outcome: SerialLineOutcome::State { state: raised() },
    };
    channel.deliver(&serde_json::to_vec(&reply).unwrap());
    assert_eq!(rx_second.await.unwrap(), reply.outcome);
    assert_eq!(channel.pending_len(), 1);
    channel.deliver(b"not json");
    channel.fail_all();
    assert!(rx_first.await.is_err(), "a failed connection drops waiters");
}

#[tokio::test]
async fn an_unattached_session_fails_without_waiting() {
    let writer: DaemonWriterHandle = Arc::new(tokio::sync::Mutex::new(None));
    let channel = Arc::new(SerialLineChannel::default());
    let line = DaemonSerialLine::new(writer, channel.clone());
    let err = line.line_state().await.unwrap_err();
    assert!(matches!(err, SerialLineError::Remote(m) if m.contains("not attached")));
    assert_eq!(channel.pending_len(), 0);
}
