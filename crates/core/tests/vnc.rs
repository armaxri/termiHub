#![cfg(feature = "vnc")]
//! VNC (RFB) Integration Tests (VNC-01 through VNC-17).
//!
//! Exercises termiHub's `vnc` graphical backend against a real VNC server — the
//! live negotiate -> authenticate -> decode path (#1681/#1715) that only exists
//! against an actual RFB server. Per-PR CI runs `-m "not integration"` and never
//! brings up Docker, so this path is otherwise uncovered; these tests are the
//! `require_docker!`-gated coverage that a *local* container run verifies.
//!
//! Three fixtures, all under the `vnc` compose profile:
//!
//! * `vnc-server` on port 2501 (x11vnc + Xvfb) — classic RFB VncAuth, password
//!   `testpass`. Covers VNC-01..05, VNC-08 (16-bit color depth and Tight
//!   quality levels, #3464), VNC-10 (a server that does not let clients
//!   resize the desktop, #3463) and VNC-17 (a full frame on request, #4017).
//! * `vnc-vencrypt-server` on port 2502 (TigerVNC Xvnc) — VeNCrypt (RFB security
//!   type 19, X509Vnc sub-type): a TLS handshake then the VNC-password stage.
//!   Covers VNC-06 (`tlsVerify=insecure`) and VNC-07 (`tlsVerify=ca`), the
//!   VeNCrypt/TLS path added in #1714, and VNC-09 (fixed and dynamic remote
//!   resolution through RFB ExtendedDesktopSize / SetDesktopSize, #3463), and
//!   VNC-13 (lossless UTF-8 through the RFB Extended Clipboard, #3472), and
//!   VNC-14 (the default `tlsVerify=system` refuses its self-signed leaf,
//!   #4004).
//! * `vnc-vencrypt-plain-server` on port 2503 — the same TigerVNC image serving
//!   VeNCrypt with the X509Plain sub-type only: TLS, then a username/password
//!   stage (`testuser`/`testpass`, checked by Xvnc through PAM). Covers VNC-15
//!   (connect + decode) and VNC-16 (wrong password rejected), #1714/#4004.
//!
//! All serve the same static four-quadrant test pattern (TL red, TR green,
//! BL blue, BR white) at 1024x768, so a decoded framebuffer asserts exactly.
//!
//! Requires: `cd tests/docker && docker compose --profile vnc up -d`
//! (brings up all three fixtures). Skips gracefully otherwise. Ports via
//! `TERMIHUB_TEST_VNC_PORT` / `TERMIHUB_TEST_VNC_VENCRYPT_PORT` /
//! `TERMIHUB_TEST_VNC_VENCRYPT_PLAIN_PORT` (per-checkout offset applied).

mod common;

use std::time::Duration;

use common::{port_vnc, port_vnc_vencrypt, port_vnc_vencrypt_plain, require_docker};
use termihub_core::backends::vnc::Vnc;
use termihub_core::connection::{ConnectionType, FrameReceiver, FrameUpdate, InputEvent};

/// The fixture's password (see `tests/docker/vnc-server`).
const VNC_PASSWORD: &str = "testpass";
/// The fixture's framebuffer geometry.
const FB_WIDTH: u32 = 1024;
const FB_HEIGHT: u32 = 768;
/// The known X selection the fixture owns, which x11vnc forwards to the client
/// as an RFB `ServerCutText`. MUST match `CLIPBOARD_TEXT` in
/// `tests/docker/vnc-server/entrypoint.sh`.
const VNC_SERVER_CLIPBOARD: &str = "termiHub vnc server clipboard 4711";

/// The non-Latin-1 X selection the VeNCrypt (TigerVNC) fixture owns, which Xvnc
/// offers through the RFB Extended Clipboard (#3472). MUST match
/// `CLIPBOARD_TEXT` in `tests/docker/vnc-vencrypt-server/entrypoint.sh`.
const VNC_UTF8_CLIPBOARD: &str = "termiHub 日本語 🎉 4711";

/// The X509Plain fixture's account (see `tests/docker/vnc-vencrypt-server`).
const PLAIN_USERNAME: &str = "testuser";

/// Serializes the tests that depend on the VeNCrypt fixture's desktop size:
/// VNC-09 resizes the (shared, long-lived) Xvnc desktop and restores it, while
/// VNC-06/07 assert the 1024x768 pattern (#3463).
static VENCRYPT_DESKTOP: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Settings JSON for the fixture with the correct password.
fn vnc_settings(port: u16) -> serde_json::Value {
    serde_json::json!({
        "host": "127.0.0.1",
        "port": port,
        "password": VNC_PASSWORD,
    })
}

/// Path to the VeNCrypt fixture's committed CA certificate
/// (`tests/docker/vnc-vencrypt-server/certs/ca.crt`), used by the `tlsVerify=ca`
/// test to trust the fixture's self-signed leaf.
fn vencrypt_ca_path() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .expect("core crate should be in crates/ in the workspace root")
        .join("tests")
        .join("docker")
        .join("vnc-vencrypt-server")
        .join("certs")
        .join("ca.crt")
}

/// Settings JSON for the VeNCrypt X509 fixture. The backend auto-negotiates
/// VeNCrypt (security type 19) when the server offers it, then runs the VNC
/// password (X509Vnc) second stage. `tls_verify` picks the certificate policy:
/// `"insecure"` accepts the self-signed leaf, `"ca"` trusts `ca_path`.
fn vencrypt_settings(port: u16, tls_verify: &str, ca_path: Option<&str>) -> serde_json::Value {
    let mut settings = serde_json::json!({
        "host": "127.0.0.1",
        "port": port,
        "password": VNC_PASSWORD,
        "tlsVerify": tls_verify,
    });
    if let Some(path) = ca_path {
        settings["tlsCaPath"] = serde_json::Value::String(path.to_string());
    }
    settings
}

/// A reconstructed RGBA framebuffer, assembled from decoded dirty rects.
struct Framebuffer {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

impl Framebuffer {
    fn new() -> Self {
        Self {
            width: 0,
            height: 0,
            pixels: Vec::new(),
        }
    }

    /// Resize to `width` x `height`, preserving already-painted pixels where the
    /// dimensions overlap (the first frame usually establishes the final size).
    fn resize(&mut self, width: u32, height: u32) {
        if width == self.width && height == self.height {
            return;
        }
        let mut next = vec![0u8; (width as usize) * (height as usize) * 4];
        let copy_w = self.width.min(width) as usize;
        let copy_h = self.height.min(height) as usize;
        for row in 0..copy_h {
            let src = row * self.width as usize * 4;
            let dst = row * width as usize * 4;
            next[dst..dst + copy_w * 4].copy_from_slice(&self.pixels[src..src + copy_w * 4]);
        }
        self.width = width;
        self.height = height;
        self.pixels = next;
    }

    /// Fold every dirty rect of a decoded `FrameUpdate` into the framebuffer.
    fn apply(&mut self, frame: &FrameUpdate) {
        if frame.width > 0 && frame.height > 0 {
            self.resize(frame.width, frame.height);
        }
        for rect in &frame.rects {
            let expected = (rect.width as usize) * (rect.height as usize) * 4;
            if rect.data.len() != expected {
                continue;
            }
            for row in 0..rect.height {
                let dy = rect.y + row;
                if dy >= self.height {
                    break;
                }
                let dst = (dy as usize * self.width as usize + rect.x as usize) * 4;
                let src = (row as usize * rect.width as usize) * 4;
                let copy_w = (rect.width.min(self.width.saturating_sub(rect.x)) as usize) * 4;
                if copy_w == 0 {
                    continue;
                }
                self.pixels[dst..dst + copy_w].copy_from_slice(&rect.data[src..src + copy_w]);
            }
        }
    }

    /// RGBA of the pixel at (`x`, `y`), or `None` if unpainted / out of range.
    fn pixel(&self, x: u32, y: u32) -> Option<[u8; 4]> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let i = (y as usize * self.width as usize + x as usize) * 4;
        let p = [
            self.pixels[i],
            self.pixels[i + 1],
            self.pixels[i + 2],
            self.pixels[i + 3],
        ];
        Some(p)
    }
}

/// Subscribe to an already-connected session's frames, accumulate decoded dirty
/// rects until the whole four-quadrant pattern is painted, and assert every
/// quadrant decoded to its known solid colour. Shared by the plain VncAuth
/// decode test and the VeNCrypt (TLS) decode tests — the decode path is identical
/// once the session is connected, only the auth/transport differs.
async fn assert_pattern_decodes(vnc: &Vnc, label: &str) {
    let graphical = vnc
        .graphical()
        .unwrap_or_else(|| panic!("{label}: graphical backend present"));
    let mut frames = graphical.subscribe_frames();
    assert_pattern_arrives(&mut frames, label).await;
}

/// Accumulate frames from `frames` into a fresh framebuffer until the whole
/// four-quadrant pattern is painted, and assert every quadrant's colour.
async fn assert_pattern_arrives(frames: &mut FrameReceiver, label: &str) {
    // Quadrant sample points and their expected colours (see the fixture).
    let quarter_w = FB_WIDTH / 4;
    let quarter_h = FB_HEIGHT / 4;
    let samples: [(u32, u32, &str); 4] = [
        (quarter_w, quarter_h, "red"),           // top-left
        (3 * quarter_w, quarter_h, "green"),     // top-right
        (quarter_w, 3 * quarter_h, "blue"),      // bottom-left
        (3 * quarter_w, 3 * quarter_h, "white"), // bottom-right
    ];

    let mut fb = Framebuffer::new();
    let mut frame_count = 0usize;

    // Accumulate decoded frames until the whole pattern is painted.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    let all_painted = loop {
        match tokio::time::timeout_at(deadline, frames.recv()).await {
            Ok(Some(frame)) => {
                frame_count += 1;
                fb.apply(&frame);
                if samples
                    .iter()
                    .all(|(x, y, _)| fb.pixel(*x, *y).is_some_and(|p| p != [0, 0, 0, 0]))
                {
                    break true;
                }
            }
            Ok(None) => break false,
            Err(_) => break false,
        }
    };

    assert!(
        frame_count > 0,
        "{label}: at least one FrameUpdate must arrive"
    );
    assert_eq!(
        (fb.width, fb.height),
        (FB_WIDTH, FB_HEIGHT),
        "{label}: decoded framebuffer geometry should match the fixture"
    );
    assert!(
        all_painted,
        "{label}: timed out before the full test pattern decoded ({frame_count} frames)"
    );

    // Every quadrant must decode to its known solid colour. Solid regions carry
    // no lossy compression, so a wide tolerance still proves an exact decode.
    for (x, y, expected) in samples {
        let [r, g, b, a] = fb.pixel(x, y).expect("sampled pixel painted");
        let ok = match expected {
            "red" => r > 200 && g < 60 && b < 60,
            "green" => g > 200 && r < 60 && b < 60,
            "blue" => b > 200 && r < 60 && g < 60,
            "white" => r > 200 && g > 200 && b > 200,
            _ => unreachable!(),
        };
        assert!(
            ok,
            "{label}: quadrant at ({x},{y}) expected {expected}, decoded rgba=({r},{g},{b},{a})"
        );
    }
}

// ── VNC-01: Connect and authenticate ────────────────────────────────

#[tokio::test]
async fn vnc_01_connect_and_authenticate() {
    require_docker!(port_vnc());

    let mut vnc = Vnc::new();
    vnc.connect(vnc_settings(port_vnc()))
        .await
        .expect("VNC-01: connect + VncAuth should succeed against the fixture");

    assert!(vnc.is_connected(), "VNC-01: session should be connected");
    assert!(
        vnc.graphical().is_some(),
        "VNC-01: a connected VNC session exposes the graphical backend"
    );

    vnc.disconnect().await.expect("disconnect should succeed");
    assert!(!vnc.is_connected(), "VNC-01: disconnect clears the session");
}

// ── VNC-02: Decode a real framebuffer end to end ────────────────────

#[tokio::test]
async fn vnc_02_decode_frame() {
    require_docker!(port_vnc());

    let mut vnc = Vnc::new();
    vnc.connect(vnc_settings(port_vnc()))
        .await
        .expect("VNC-02: connect should succeed");

    assert_pattern_decodes(&vnc, "VNC-02").await;

    vnc.disconnect().await.expect("disconnect should succeed");
}

// ── VNC-03: Input and clipboard round-trip over the live wire ───────

#[tokio::test]
async fn vnc_03_input_and_clipboard() {
    require_docker!(port_vnc());

    let mut vnc = Vnc::new();
    vnc.connect(vnc_settings(port_vnc()))
        .await
        .expect("VNC-03: connect should succeed");

    let graphical = vnc.graphical().expect("VNC-03: graphical backend present");

    // Pointer + key events serialise to RFB PointerEvent / KeyEvent and are
    // written to the live socket; success proves the input path reaches the
    // server without erroring.
    graphical
        .send_input(InputEvent::Pointer {
            x: 100,
            y: 100,
            buttons: 0,
        })
        .await
        .expect("VNC-03: pointer event should reach the server");
    graphical
        .send_input(InputEvent::Key {
            code: "KeyA".to_string(),
            pressed: true,
            keysym: None,
        })
        .await
        .expect("VNC-03: key-down should reach the server");
    graphical
        .send_input(InputEvent::Key {
            code: "KeyA".to_string(),
            pressed: false,
            keysym: None,
        })
        .await
        .expect("VNC-03: key-up should reach the server");

    // Clipboard client->server: set_clipboard sends an RFB ClientCutText.
    graphical
        .set_clipboard("termiHub vnc clipboard".to_string())
        .await
        .expect("VNC-03: set_clipboard should reach the server");

    // get_clipboard reads the last server-pushed cut text. It must never error;
    // its value is timing-dependent (the fixture pushes asynchronously), so the
    // deterministic server->client assertion lives in VNC-05, not here.
    let _ = graphical.get_clipboard().await;

    vnc.disconnect().await.expect("disconnect should succeed");
}

// ── VNC-05: Server->client clipboard echo (ServerCutText) ───────────

#[tokio::test]
async fn vnc_05_server_clipboard_echo() {
    require_docker!(port_vnc());

    let mut vnc = Vnc::new();
    vnc.connect(vnc_settings(port_vnc()))
        .await
        .expect("VNC-05: connect should succeed");

    let graphical = vnc.graphical().expect("VNC-05: graphical backend present");

    // The fixture owns a known X selection that x11vnc forwards as an RFB
    // ServerCutText; the backend routes it (VncEvent::Text) into get_clipboard.
    // Delivery is asynchronous and the fixture alternates the selection with a
    // priming value to force genuine changes, so get_clipboard may transiently
    // report the priming value — poll until the known value surfaces. The
    // timeout is generous because x11vnc's selection forwarding takes a little
    // while to warm up after the fixture starts (see tests/docker/vnc-server).
    let deadline = tokio::time::Instant::now() + Duration::from_secs(45);
    let mut received = None;
    while tokio::time::Instant::now() < deadline {
        received = graphical.get_clipboard().await;
        if received.as_deref() == Some(VNC_SERVER_CLIPBOARD) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    assert_eq!(
        received.as_deref(),
        Some(VNC_SERVER_CLIPBOARD),
        "VNC-05: expected the server->client clipboard echo to surface the \
         fixture's known selection, got {received:?}"
    );

    vnc.disconnect().await.expect("disconnect should succeed");
}

// ── VNC-13: Lossless UTF-8 through the Extended Clipboard (TigerVNC) ─

/// TigerVNC's Xvnc implements the RFB Extended Clipboard: the client advertises
/// it, answers the server's caps, requests the notified text and decodes the
/// zlib `provide`. Non-Latin-1 text must arrive intact — the legacy
/// `ServerCutText` could only carry Latin-1, so TigerVNC would replace these
/// characters (#3472). TigerVNC announces text only, so no image clipboard.
#[tokio::test]
async fn vnc_13_extended_clipboard_utf8_from_tigervnc() {
    require_docker!(port_vnc_vencrypt());

    let mut vnc = Vnc::new();
    vnc.connect(vencrypt_settings(port_vnc_vencrypt(), "insecure", None))
        .await
        .expect("VNC-13: connect should succeed");
    let graphical = vnc.graphical().expect("VNC-13: graphical backend present");
    // Keep the frame stream drained: the driver handles clipboard events in
    // order with frames, so an undrained (full) frame queue would stall it.
    let mut frames = graphical.subscribe_frames();
    let drain = tokio::spawn(async move { while frames.recv().await.is_some() {} });

    let deadline = tokio::time::Instant::now() + Duration::from_secs(45);
    let mut received = None;
    while tokio::time::Instant::now() < deadline {
        received = graphical.get_clipboard().await;
        if received.as_deref() == Some(VNC_UTF8_CLIPBOARD) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    assert_eq!(
        received.as_deref(),
        Some(VNC_UTF8_CLIPBOARD),
        "VNC-13: expected the fixture's UTF-8 selection intact, got {received:?}"
    );
    assert!(
        !graphical.graphical_capabilities().supports_clipboard_image,
        "VNC-13: TigerVNC announces no dib, so no image clipboard"
    );
    graphical
        .set_clipboard("zurück 日本 🎉".to_string())
        .await
        .expect("VNC-13: UTF-8 client->server clipboard should be sent");

    vnc.disconnect().await.expect("disconnect should succeed");
    drain.abort();
}

// ── VNC-04: Wrong password is rejected ──────────────────────────────

#[tokio::test]
async fn vnc_04_wrong_password_rejected() {
    require_docker!(port_vnc());

    let mut vnc = Vnc::new();
    let settings = serde_json::json!({
        "host": "127.0.0.1",
        "port": port_vnc(),
        "password": "wrongpw",
    });

    let result = vnc.connect(settings).await;
    assert!(
        result.is_err(),
        "VNC-04: VncAuth with a wrong password must fail, got {result:?}"
    );
    assert!(
        !vnc.is_connected(),
        "VNC-04: a rejected auth leaves the session disconnected"
    );
}

// ── VNC-06: VeNCrypt X509 (insecure), connect + decode ──────────────

/// Connect to the VeNCrypt fixture accepting its self-signed leaf
/// (`tlsVerify=insecure`) and decode the pattern end to end. Proves the vendored
/// `vnc-rs` fork's VeNCrypt X509 negotiation + TLS handshake + VNC-password
/// second stage works against a real server — not just the loopback unit tests.
#[tokio::test]
async fn vnc_06_vencrypt_insecure_connect_and_decode() {
    require_docker!(port_vnc_vencrypt());
    let _desktop = VENCRYPT_DESKTOP.lock().await;

    let mut vnc = Vnc::new();
    vnc.connect(vencrypt_settings(port_vnc_vencrypt(), "insecure", None))
        .await
        .expect("VNC-06: VeNCrypt X509 connect (insecure) should succeed against the fixture");

    assert!(vnc.is_connected(), "VNC-06: session should be connected");
    assert_pattern_decodes(&vnc, "VNC-06").await;

    vnc.disconnect().await.expect("disconnect should succeed");
}

// ── VNC-07: VeNCrypt X509 (custom CA), connect + decode ─────────────

/// Connect to the VeNCrypt fixture verifying its leaf against the committed CA
/// (`tlsVerify=ca`, `tlsCaPath` -> the fixture's `ca.crt`) and decode the
/// pattern. Proves the `TlsVerify::CaPem` path: the client builds a trust anchor
/// from the fixture CA and the leaf validates (IP SAN `127.0.0.1`) end to end.
#[tokio::test]
async fn vnc_07_vencrypt_custom_ca_connect_and_decode() {
    require_docker!(port_vnc_vencrypt());
    let _desktop = VENCRYPT_DESKTOP.lock().await;

    let ca_path = vencrypt_ca_path();
    let ca_path = ca_path.to_str().expect("CA path is valid UTF-8");

    let mut vnc = Vnc::new();
    vnc.connect(vencrypt_settings(port_vnc_vencrypt(), "ca", Some(ca_path)))
        .await
        .expect("VNC-07: VeNCrypt X509 connect (custom CA) should succeed against the fixture");

    assert!(vnc.is_connected(), "VNC-07: session should be connected");
    assert_pattern_decodes(&vnc, "VNC-07").await;

    vnc.disconnect().await.expect("disconnect should succeed");
}

// ── VNC-08: 16-bit color depth and Tight quality levels (#3464) ─────

#[tokio::test]
async fn vnc_08_color_depth_and_quality_decode() {
    require_docker!(port_vnc());

    // (label, colorDepth, preferredEncoding, quality): 16-bit through every
    // encoding path the server may pick (Tight/ZRLE, Raw) plus a lossy Tight
    // quality at both depths.
    let cases = [
        ("16-bit zrle/tight lossless", "16", "zrle", "lossless"),
        ("16-bit raw", "16", "raw", "lossless"),
        ("16-bit tight low quality", "16", "zrle", "low"),
        ("32-bit tight high quality", "32", "zrle", "high"),
    ];
    for (label, depth, encoding, quality) in cases {
        let mut settings = vnc_settings(port_vnc());
        settings["colorDepth"] = serde_json::json!(depth);
        settings["preferredEncoding"] = serde_json::json!(encoding);
        settings["quality"] = serde_json::json!(quality);

        let mut vnc = Vnc::new();
        vnc.connect(settings)
            .await
            .unwrap_or_else(|e| panic!("VNC-08 {label}: connect should succeed: {e}"));
        assert_pattern_decodes(&vnc, &format!("VNC-08 {label}")).await;
        vnc.disconnect().await.expect("disconnect should succeed");
    }
}

// ── VNC-09 / VNC-10: remote resolution (#3463) ──────────────────────

/// Wait until a decoded frame reports a `width` x `height` framebuffer.
async fn wait_for_size(frames: &mut FrameReceiver, width: u32, height: u32, label: &str) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    let mut last = (0, 0);
    loop {
        match tokio::time::timeout_at(deadline, frames.recv()).await {
            Ok(Some(frame)) => {
                last = (frame.width, frame.height);
                if last == (width, height) {
                    return;
                }
            }
            Ok(None) => panic!("{label}: frame stream closed at {last:?}"),
            Err(_) => panic!("{label}: framebuffer never became {width}x{height} (last {last:?})"),
        }
    }
}

/// Ask a dynamic session to resize until the backend accepts the request (it
/// holds it back until the server's first layout report arrives).
async fn resize_dynamic(vnc: &Vnc, width: u16, height: u16, label: &str) {
    let graphical = vnc.graphical().expect("graphical backend");
    graphical
        .resize(width, height)
        .await
        .unwrap_or_else(|e| panic!("{label}: resize to {width}x{height} failed: {e}"));
}

/// TigerVNC's Xvnc accepts `SetDesktopSize`: a fixed-resolution session is
/// resized right after the handshake, and a dynamic one follows `resize`.
/// The fixture's desktop is restored to 1024x768 at the end.
#[tokio::test]
async fn vnc_09_fixed_and_dynamic_resolution() {
    require_docker!(port_vnc_vencrypt());
    let _desktop = VENCRYPT_DESKTOP.lock().await;

    // Fixed: pinned to 800x600 on connect.
    let mut settings = vencrypt_settings(port_vnc_vencrypt(), "insecure", None);
    settings["resolutionMode"] = serde_json::json!("fixed");
    settings["width"] = serde_json::json!(800);
    settings["height"] = serde_json::json!(600);
    let mut vnc = Vnc::new();
    vnc.connect(settings)
        .await
        .expect("VNC-09: fixed-resolution connect");
    let graphical = vnc.graphical().expect("graphical backend");
    assert!(
        !graphical.graphical_capabilities().supports_dynamic_resize,
        "VNC-09: a fixed session does not follow the tab"
    );
    let mut frames = graphical.subscribe_frames();
    wait_for_size(&mut frames, 800, 600, "VNC-09 fixed").await;
    vnc.disconnect().await.expect("disconnect should succeed");

    // Dynamic: follows resize requests.
    let mut settings = vencrypt_settings(port_vnc_vencrypt(), "insecure", None);
    settings["resolutionMode"] = serde_json::json!("dynamic");
    let mut vnc = Vnc::new();
    vnc.connect(settings)
        .await
        .expect("VNC-09: dynamic-resolution connect");
    let graphical = vnc.graphical().expect("graphical backend");
    assert!(graphical.graphical_capabilities().supports_dynamic_resize);
    let mut frames = graphical.subscribe_frames();
    // The first frame carries the server's current size (800x600 from above).
    wait_for_size(&mut frames, 800, 600, "VNC-09 dynamic initial").await;
    resize_dynamic(&vnc, 900, 700, "VNC-09").await;
    wait_for_size(&mut frames, 900, 700, "VNC-09 dynamic").await;

    // Restore the shared fixture for VNC-06/07.
    resize_dynamic(&vnc, FB_WIDTH as u16, FB_HEIGHT as u16, "VNC-09 restore").await;
    wait_for_size(&mut frames, FB_WIDTH, FB_HEIGHT, "VNC-09 restore").await;
    vnc.disconnect().await.expect("disconnect should succeed");
}

/// x11vnc does not let clients resize its desktop: a dynamic session keeps
/// the server's size and `resize` reports why, without ending the session.
#[tokio::test]
async fn vnc_10_refused_dynamic_resolution_is_reported() {
    require_docker!(port_vnc());

    let mut settings = vnc_settings(port_vnc());
    settings["resolutionMode"] = serde_json::json!("dynamic");
    let mut vnc = Vnc::new();
    vnc.connect(settings)
        .await
        .expect("VNC-10: dynamic-resolution connect");
    let graphical = vnc.graphical().expect("graphical backend");
    let mut frames = graphical.subscribe_frames();
    wait_for_size(&mut frames, FB_WIDTH, FB_HEIGHT, "VNC-10 initial").await;

    // Early requests may be held back until the server's first update tells
    // whether it supports the extension; within a few tries it must refuse.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let notice = loop {
        match graphical.resize(900, 700).await {
            Err(e) => break e.to_string(),
            Ok(()) if tokio::time::Instant::now() < deadline => {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            Ok(()) => panic!("VNC-10: resize was never refused"),
        }
    };
    assert!(
        notice.contains("1024x768") && notice.contains("scaling it locally"),
        "VNC-10: unexpected notice {notice:?}"
    );
    assert!(
        !graphical.graphical_capabilities().supports_dynamic_resize,
        "VNC-10: capability drops once the server refused"
    );
    // The session survives the refusal: the frame stream is still open.
    assert!(
        matches!(
            tokio::time::timeout(Duration::from_millis(500), frames.recv()).await,
            Err(_) | Ok(Some(_))
        ),
        "VNC-10: the refusal must not end the session"
    );
    vnc.disconnect().await.expect("disconnect should succeed");
}

// ── VNC-11 / VNC-12: multi-monitor layout (#3696) ───────────────────

/// Two 640x480 screens side by side, the left one primary.
fn two_screen_layout() -> serde_json::Value {
    serde_json::json!([
        { "x": 0, "y": 0, "width": 640, "height": 480, "primary": true },
        { "x": 640, "y": 0, "width": 640, "height": 480 }
    ])
}

/// TigerVNC's Xvnc accepts a multi-screen `SetDesktopSize`: the session
/// becomes the combined 1280x480 desktop and the backend reports both screens
/// for the per-monitor viewports. The fixture is restored to one 1024x768
/// screen at the end.
#[tokio::test]
async fn vnc_11_multi_monitor_layout() {
    require_docker!(port_vnc_vencrypt());
    let _desktop = VENCRYPT_DESKTOP.lock().await;

    let mut settings = vencrypt_settings(port_vnc_vencrypt(), "insecure", None);
    settings["monitors"] = serde_json::json!("all");
    settings["monitorLayout"] = two_screen_layout();
    let mut vnc = Vnc::new();
    vnc.connect(settings)
        .await
        .expect("VNC-11: multi-monitor connect");
    let graphical = vnc.graphical().expect("graphical backend");
    assert!(
        !graphical.graphical_capabilities().supports_dynamic_resize,
        "VNC-11: a multi-monitor session does not follow the tab"
    );
    let mut frames = graphical.subscribe_frames();
    wait_for_size(&mut frames, 1280, 480, "VNC-11 layout").await;
    // The server's layout report (with both screens) may trail the resize.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let screens = loop {
        let screens = graphical.monitor_layout();
        if screens.len() == 2 || tokio::time::Instant::now() >= deadline {
            break screens;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert_eq!(screens.len(), 2, "VNC-11: both screens are reported");
    assert_eq!((screens[1].x, screens[1].width), (640, 640));
    vnc.disconnect().await.expect("disconnect should succeed");

    // Restore the shared fixture for VNC-06/07: one 1024x768 screen.
    let mut settings = vencrypt_settings(port_vnc_vencrypt(), "insecure", None);
    settings["resolutionMode"] = serde_json::json!("fixed");
    settings["width"] = serde_json::json!(FB_WIDTH);
    settings["height"] = serde_json::json!(FB_HEIGHT);
    let mut vnc = Vnc::new();
    vnc.connect(settings)
        .await
        .expect("VNC-11: restore connect");
    let graphical = vnc.graphical().expect("graphical backend");
    let mut frames = graphical.subscribe_frames();
    wait_for_size(&mut frames, FB_WIDTH, FB_HEIGHT, "VNC-11 restore").await;
    vnc.disconnect().await.expect("disconnect should succeed");
}

/// x11vnc does not let clients change its layout: a multi-monitor session
/// degrades to the server's single 1024x768 screen and reports no monitors.
#[tokio::test]
async fn vnc_12_multi_monitor_degrades_to_the_server_layout() {
    require_docker!(port_vnc());

    let mut settings = vnc_settings(port_vnc());
    settings["monitors"] = serde_json::json!("all");
    settings["monitorLayout"] = two_screen_layout();
    let mut vnc = Vnc::new();
    vnc.connect(settings)
        .await
        .expect("VNC-12: multi-monitor connect");
    let graphical = vnc.graphical().expect("graphical backend");
    let mut frames = graphical.subscribe_frames();
    wait_for_size(&mut frames, FB_WIDTH, FB_HEIGHT, "VNC-12").await;
    // Give a refused request time to come back; the size must not change.
    tokio::time::sleep(Duration::from_secs(2)).await;
    while let Ok(frame) = frames.try_recv() {
        assert_eq!(
            (frame.width, frame.height),
            (FB_WIDTH, FB_HEIGHT),
            "VNC-12: the server's size is kept"
        );
    }
    assert!(graphical.monitor_layout().is_empty());
    vnc.disconnect().await.expect("disconnect should succeed");
}

// ── VNC-14: VeNCrypt with tlsVerify=system rejects a self-signed leaf ─

/// The default verification mode trusts only the public web PKI roots, so the
/// fixture's leaf (signed by the committed test CA) must be refused during the
/// TLS handshake — before any password is sent (#1714, #4004).
#[tokio::test]
async fn vnc_14_vencrypt_system_trust_rejects_self_signed_cert() {
    require_docker!(port_vnc_vencrypt());

    let mut vnc = Vnc::new();
    let result = vnc
        .connect(vencrypt_settings(port_vnc_vencrypt(), "system", None))
        .await;
    let err = match result {
        Ok(()) => panic!("VNC-14: tlsVerify=system must refuse the self-signed fixture"),
        Err(e) => e.to_string(),
    };
    assert!(
        err.contains("TLS handshake failed"),
        "VNC-14: expected a TLS handshake failure, got {err:?}"
    );
    assert!(
        err.to_ascii_lowercase().contains("certificate"),
        "VNC-14: the failure should name the untrusted certificate, got {err:?}"
    );
    assert!(
        !vnc.is_connected(),
        "VNC-14: a refused certificate leaves the session disconnected"
    );
}

// ── VNC-15 / VNC-16: VeNCrypt X509Plain (username + password) ───────

/// Settings JSON for the X509Plain fixture: the CA-verified TLS handshake,
/// then the username/password second stage.
fn vencrypt_plain_settings(password: &str) -> serde_json::Value {
    let ca_path = vencrypt_ca_path();
    let mut settings = vencrypt_settings(
        port_vnc_vencrypt_plain(),
        "ca",
        Some(ca_path.to_str().expect("CA path is valid UTF-8")),
    );
    settings["username"] = serde_json::json!(PLAIN_USERNAME);
    settings["password"] = serde_json::json!(password);
    settings
}

/// The server offers only X509Plain, so a successful session proves the
/// fork's Plain sub-auth (username + password after TLS) works against a real
/// server, not just the loopback unit tests.
#[tokio::test]
async fn vnc_15_vencrypt_x509plain_connect_and_decode() {
    require_docker!(port_vnc_vencrypt_plain());

    let mut vnc = Vnc::new();
    vnc.connect(vencrypt_plain_settings(VNC_PASSWORD))
        .await
        .expect("VNC-15: VeNCrypt X509Plain connect should succeed against the fixture");

    assert!(vnc.is_connected(), "VNC-15: session should be connected");
    assert_pattern_decodes(&vnc, "VNC-15").await;

    vnc.disconnect().await.expect("disconnect should succeed");
}

#[tokio::test]
async fn vnc_16_vencrypt_x509plain_wrong_password_rejected() {
    require_docker!(port_vnc_vencrypt_plain());

    let mut vnc = Vnc::new();
    let result = vnc.connect(vencrypt_plain_settings("wrongpw")).await;
    assert!(
        result.is_err(),
        "VNC-16: X509Plain with a wrong password must fail, got {result:?}"
    );
    assert!(
        !vnc.is_connected(),
        "VNC-16: a rejected login leaves the session disconnected"
    );
}

// ── VNC-17: a full frame on request for a late subscriber (#4017) ───

/// The fixture's desktop is static: after the first full frame the server sends
/// nothing more, so a canvas that started listening after that frame went out
/// stayed partly blank forever. `request_full_frame` must make the server
/// repaint the whole pattern again.
#[tokio::test]
async fn vnc_17_request_full_frame_repaints_a_static_desktop() {
    require_docker!(port_vnc());

    let mut vnc = Vnc::new();
    vnc.connect(vnc_settings(port_vnc()))
        .await
        .expect("VNC-17: connect should succeed");
    let graphical = vnc.graphical().expect("graphical backend");
    let mut frames = graphical.subscribe_frames();
    assert_pattern_arrives(&mut frames, "VNC-17 first frame").await;

    // Drain until the static desktop goes quiet: nothing more would ever paint
    // a canvas that missed the first frame.
    loop {
        match tokio::time::timeout(Duration::from_secs(2), frames.recv()).await {
            Ok(Some(_)) => continue,
            Ok(None) => panic!("VNC-17: frame stream closed"),
            Err(_) => break,
        }
    }

    graphical
        .request_full_frame()
        .await
        .expect("VNC-17: request_full_frame should be sent");
    // A fresh framebuffer: only the requested repaint can fill it.
    assert_pattern_arrives(&mut frames, "VNC-17 requested frame").await;

    vnc.disconnect().await.expect("disconnect should succeed");
}
