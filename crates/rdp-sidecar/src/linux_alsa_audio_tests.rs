//! Headless Linux ALSA tests for the rdpsnd playback path (#6293).
//!
//! The RDP sidecar plays redirected audio on Linux through `rodio` → `cpal` →
//! ALSA (#1772). These tests prove that pipeline end to end on a machine with no
//! sound card (the CI `ubuntu-latest` runner of the *RDP Sidecar Quality* job):
//! server RDPSND PDUs go through IronRDP's real [`Rdpsnd`] channel into the real
//! [`RdpAudioBackend`], are decoded, pass the jitter buffer and are handed to a
//! `rodio` sink on an opened ALSA output device.
//!
//! A runner has no audio hardware, so each test points ALSA at a self-contained
//! configuration through `ALSA_CONFIG_PATH`: the built-in `null` PCM plugin (a
//! real ALSA device that discards samples) for the playback case, and a missing
//! `hw` card for the no-device case. ALSA reads that variable process-wide, and
//! setting it in a multi-threaded test binary is unsound, so each scenario runs
//! in a child process of this test binary ([`run_child`]) with the variable set
//! in its environment. The child entry points are no-ops unless that child
//! marker is present, so a plain `cargo test` run passes them trivially.

use std::borrow::Cow;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};

use ironrdp_core::encode_vec;
use ironrdp_rdpsnd::client::{Rdpsnd, RdpsndClientHandler};
use ironrdp_rdpsnd::pdu::{
    self, AudioFormat, PitchPdu, ServerAudioFormatPdu, ServerAudioOutputPdu, TrainingPdu,
    VolumePdu, Wave2Pdu,
};
use ironrdp_svc::SvcProcessor;

use super::{pcm_format, PlaybackReport, RdpAudioBackend};

/// Child-process marker: names the scenario the child should run.
const CHILD_ENV: &str = "TERMIHUB_RDPSND_ALSA_CHILD";

/// An ALSA configuration whose default PCM is the built-in `null` plugin: a
/// real output device that accepts any format and discards the samples.
const NULL_DEVICE_CONFIG: &str = "pcm.!default {\n    type null\n}\n";

/// An ALSA configuration whose default PCM is a sound card that does not exist,
/// like a headless server with no audio hardware.
const NO_DEVICE_CONFIG: &str = "pcm.!default {\n    type hw\n    card 63\n}\n";

/// Wraps the real backend so the test can read the playback thread's report
/// once the channel drops its handler.
#[derive(Debug)]
struct Probe {
    backend: RdpAudioBackend,
    report: Arc<Mutex<Option<PlaybackReport>>>,
}

impl RdpsndClientHandler for Probe {
    fn get_formats(&self) -> &[AudioFormat] {
        self.backend.get_formats()
    }

    fn choose_formats(&self, server_formats: &[AudioFormat]) -> Vec<AudioFormat> {
        self.backend.choose_formats(server_formats)
    }

    fn wave(&mut self, format: &AudioFormat, ts: u32, data: Cow<'_, [u8]>) {
        self.backend.wave(format, ts, data);
    }

    fn set_volume(&mut self, volume: VolumePdu) {
        self.backend.set_volume(volume);
    }

    fn set_pitch(&mut self, pitch: PitchPdu) {
        self.backend.set_pitch(pitch);
    }

    fn close(&mut self) {
        self.record_shutdown();
    }
}

impl Probe {
    /// Stop the backend's playback thread (what [`RdpAudioBackend::close`]
    /// does) and keep its report. The channel may close the handler before
    /// dropping it, so only the first, real report is kept.
    fn record_shutdown(&mut self) {
        if let Some(report) = self.backend.sink.shutdown() {
            *self.report.lock().unwrap() = Some(report);
        }
    }
}

impl Drop for Probe {
    fn drop(&mut self) {
        self.record_shutdown();
    }
}

fn server_pdu(pdu: &ServerAudioOutputPdu<'_>) -> Vec<u8> {
    encode_vec(pdu).unwrap()
}

/// 20 ms of a 440 Hz tone as 16-bit LE stereo PCM at 48 kHz.
fn tone_block(block: u32) -> Vec<u8> {
    const RATE: u32 = 48_000;
    const FRAMES: u32 = RATE / 50;
    let mut bytes = Vec::with_capacity(FRAMES as usize * 4);
    for i in 0..FRAMES {
        let t = f64::from(block * FRAMES + i) / f64::from(RATE);
        let sample = ((t * 440.0 * std::f64::consts::TAU).sin() * 8_000.0) as i16;
        for _ in 0..2 {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
    }
    bytes
}

/// Drive a full RDPSND session — format negotiation, training, volume, 300 ms
/// of PCM `Wave2` PDUs — through the real channel and backend, then drop the
/// channel and return the playback thread's report.
fn play_session() -> PlaybackReport {
    let report = Arc::new(Mutex::new(None));
    let mut client = Rdpsnd::new(Box::new(Probe {
        backend: RdpAudioBackend::new(),
        report: Arc::clone(&report),
    }));

    let format = pcm_format(2, 48_000);
    let formats = ServerAudioOutputPdu::AudioFormat(ServerAudioFormatPdu {
        version: pdu::Version::V8,
        formats: vec![format],
    });
    client.process(&server_pdu(&formats)).unwrap();
    let training = ServerAudioOutputPdu::Training(TrainingPdu {
        timestamp: 1,
        data: vec![],
    });
    client.process(&server_pdu(&training)).unwrap();
    let volume = ServerAudioOutputPdu::Volume(VolumePdu {
        volume_left: 0x8000,
        volume_right: 0x8000,
    });
    client.process(&server_pdu(&volume)).unwrap();

    for block in 0..15u8 {
        let data = tone_block(u32::from(block));
        let wave = ServerAudioOutputPdu::Wave2(Wave2Pdu {
            timestamp: u16::from(block) * 20,
            format_no: 0,
            block_no: block,
            audio_timestamp: u32::from(block) * 20,
            data: Cow::Borrowed(&data),
        });
        client.process(&server_pdu(&wave)).unwrap();
    }

    drop(client);
    let report = report.lock().unwrap().take();
    report.expect("the playback thread reports when it stops")
}

/// Run `scenario` in a child process of this test binary with `ALSA_CONFIG_PATH`
/// pointing at `alsa_config`, and assert that it ran and passed.
fn run_child(scenario: &str, test_name: &str, alsa_config: &str) {
    let dir = tempfile::tempdir().unwrap();
    let config_path = dir.path().join("asound.conf");
    std::fs::write(&config_path, alsa_config).unwrap();
    run_child_with(scenario, test_name, &config_path);
}

fn run_child_with(scenario: &str, test_name: &str, config_path: &Path) {
    let exe = std::env::current_exe().unwrap();
    let output = Command::new(exe)
        .args([test_name, "--exact", "--nocapture", "--test-threads=1"])
        .env("ALSA_CONFIG_PATH", config_path)
        .env(CHILD_ENV, scenario)
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success(),
        "child scenario {scenario} failed\nstdout:\n{stdout}\nstderr:\n{stderr}"
    );
    assert!(
        stdout.contains("1 passed"),
        "child scenario {scenario} did not run its test\nstdout:\n{stdout}"
    );
    assert!(
        stdout.contains(&format!("rdpsnd-alsa-child-ran:{scenario}")),
        "child scenario {scenario} skipped its body\nstdout:\n{stdout}"
    );
}

/// Whether this process is the child running `expected` (never in a normal
/// test run). Prints a marker so the parent can tell the body really ran.
fn child_scenario(expected: &str) -> bool {
    let active = std::env::var(CHILD_ENV).is_ok_and(|s| s == expected);
    if active {
        println!("rdpsnd-alsa-child-ran:{expected}");
    }
    active
}

/// Server PCM reaches an opened ALSA output device: the sink opens on the
/// `null` PCM and the decoded buffers are played into it.
#[test]
fn rdpsnd_pcm_plays_through_an_alsa_device() {
    run_child(
        "null-device",
        "audio::linux_alsa_tests::child_null_device",
        NULL_DEVICE_CONFIG,
    );
}

/// With no usable ALSA device (a headless host), the session still accepts
/// and drops audio without failing.
#[test]
fn rdpsnd_without_an_alsa_device_degrades_to_silence() {
    run_child(
        "no-device",
        "audio::linux_alsa_tests::child_no_device",
        NO_DEVICE_CONFIG,
    );
}

#[test]
fn child_null_device() {
    if !child_scenario("null-device") {
        return;
    }
    let report = play_session();
    assert!(
        report.device_opened,
        "the ALSA null device must open: {report:?}"
    );
    // 300 ms of audio: the 80 ms cushion is released, then steady-state buffers
    // up to the 250 ms latency cap.
    assert!(
        report.buffers_played >= 4,
        "decoded PCM must reach the sink: {report:?}"
    );
}

#[test]
fn child_no_device() {
    if !child_scenario("no-device") {
        return;
    }
    let report = play_session();
    assert_eq!(
        report,
        PlaybackReport {
            device_opened: false,
            buffers_played: 0,
        }
    );
}
