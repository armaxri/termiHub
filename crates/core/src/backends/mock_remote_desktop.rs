//! Mock graphical remote-desktop backend — a protocol-less test pattern.
//!
//! This backend implements both [`ConnectionType`] (as a terminal-less,
//! graphical connection) and [`GraphicalBackend`] so the shared remote-desktop
//! layer (#1680) **merges and is end-to-end testable with no real VNC/RDP
//! server**. It generates a moving test-pattern frame stream plus a synthetic
//! cursor, echoes the clipboard, and honours resize and view-only — exercising
//! every path of the shared canvas / toolbar / overlay / input pipeline.
//!
//! It is the graphical analogue of a loopback: real protocol backends (VNC
//! #1681, RDP #1682) drop in beside it under the same trait with no change to
//! this layer.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use serde::Deserialize;
use tokio::sync::mpsc;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::connection::{
    AuthKind, Capabilities, ClipboardImage, ClipboardTextReceiver, ConnectionType, CursorReceiver,
    CursorUpdate, DirtyRect, FrameReceiver, FrameUpdate, GraphicalBackend, GraphicalCapabilities,
    InputEvent, MonitorLayout, MonitorRect, OutputReceiver, RemoteClipboardFile, SettingsSchema,
};
use crate::errors::SessionError;
use crate::files::FileBrowser;
use crate::monitoring::MonitoringProvider;

/// Default mock framebuffer width, kept small to bound event payloads in tests.
const DEFAULT_WIDTH: u16 = 320;
/// Default mock framebuffer height.
const DEFAULT_HEIGHT: u16 = 240;
/// Upper bound on either dimension of the mock framebuffer.
///
/// A mock-local clamp that keeps synthetic test payloads small. It is *not* the
/// safety bound: the shared, all-backend cap is
/// [`MAX_FRAMEBUFFER_DIMENSION`](crate::connection::MAX_FRAMEBUFFER_DIMENSION),
/// enforced on every frame by [`FrameUpdate::sanitize`]. The mock
/// must stay within it, which this compile-time check pins.
const MAX_DIMENSION: u16 = 1920;
const _: () = assert!(MAX_DIMENSION as u32 <= crate::connection::MAX_FRAMEBUFFER_DIMENSION);
/// Side length of the moving test-pattern block, in pixels.
const BLOCK: u32 = 48;
/// Frame-generation tick interval.
const TICK: std::time::Duration = std::time::Duration::from_millis(150);
/// Bounded channel depth for frames / cursor updates (backpressure).
const CHANNEL_DEPTH: usize = 16;

/// User-supplied mock settings (a subset of the shared field base plus test knobs).
///
/// Shared fields the mock has no use for (e.g. `host`, sent for editor parity) are
/// accepted and ignored: serde skips keys the struct does not declare.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MockConfig {
    /// When true, input is suppressed and the view-only badge shows.
    #[serde(default)]
    view_only: bool,
    /// Optional initial framebuffer width override.
    #[serde(default)]
    width: Option<u16>,
    /// Optional initial framebuffer height override.
    #[serde(default)]
    height: Option<u16>,
    /// A multi-monitor layout (#3696), as the frontend stamps it at connect.
    /// Honored when its combined size fits the mock's dimension cap.
    #[serde(
        default,
        deserialize_with = "crate::connection::graphical_monitors::deserialize_monitor_rects"
    )]
    monitor_layout: Vec<MonitorRect>,
    /// Text the mock "server" copies to its clipboard right after connect
    /// (#4836), so tests can drive a server-originated clipboard change.
    #[serde(default)]
    remote_copy: Option<String>,
    /// Files the mock "server" copies to its clipboard right after connect
    /// (#5170), surfaced through [`GraphicalBackend::remote_clipboard_files`] and
    /// staged on demand by [`GraphicalBackend::fetch_remote_clipboard_file`], so
    /// the host's delayed-render clipboard owners can be driven end to end
    /// without a live RDP server.
    #[serde(default)]
    remote_copy_files: Vec<MockRemoteFile>,
}

/// One file (or directory) in the mock's [`MockConfig::remote_copy_files`].
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MockRemoteFile {
    /// The file's basename. Only the final path component is ever staged.
    name: String,
    /// The file's bytes, as UTF-8 text.
    #[serde(default)]
    content: String,
    /// Whether this entry is a directory (surfaced, never fetchable).
    #[serde(default)]
    is_dir: bool,
}

/// The mock's remote-clipboard file state (#5170): what the "server" copied,
/// where fetches are staged, and how many fetches have run.
struct MockRemoteFiles {
    files: Vec<MockRemoteFile>,
    /// Private staging root, removed when the session ends ([`Self::close`]).
    staging: StdMutex<Option<tempfile::TempDir>>,
    /// Fetches served so far. Each fetch stages into its own `fetch-<n>`
    /// directory, so a reader can tell from the returned path how many fetches
    /// ran and that every paste was a fresh delayed render.
    fetches: AtomicU64,
}

impl MockRemoteFiles {
    fn new(files: Vec<MockRemoteFile>) -> Result<Self, SessionError> {
        let staging = if files.is_empty() {
            None
        } else {
            Some(
                tempfile::Builder::new()
                    .prefix("termihub-mock-clipboard-")
                    .tempdir()
                    .map_err(|e| {
                        SessionError::SpawnFailed(format!("mock clipboard staging dir: {e}"))
                    })?,
            )
        };
        Ok(Self {
            files,
            staging: StdMutex::new(staging),
            fetches: AtomicU64::new(0),
        })
    }

    /// The surfaced entries, indexed by their position in the copied list.
    fn surfaced(&self) -> Vec<RemoteClipboardFile> {
        self.files
            .iter()
            .enumerate()
            .map(|(index, f)| RemoteClipboardFile {
                name: f.name.clone(),
                relative_path: None,
                size: (!f.is_dir).then_some(f.content.len() as u64),
                is_dir: f.is_dir,
                index: index as u32,
            })
            .collect()
    }

    /// Stage file `index` into a fresh `fetch-<n>` directory and return its path.
    fn fetch(&self, index: u32) -> Result<std::path::PathBuf, SessionError> {
        let file = self
            .files
            .get(index as usize)
            .filter(|f| !f.is_dir)
            .ok_or_else(|| {
                SessionError::InvalidConfig(format!("no fetchable remote clipboard file {index}"))
            })?;
        let name = std::path::Path::new(&file.name)
            .file_name()
            .filter(|n| !n.is_empty())
            .ok_or_else(|| {
                SessionError::InvalidConfig(format!("unusable remote file name {:?}", file.name))
            })?;
        let staging = self
            .staging
            .lock()
            .map_err(|_| SessionError::NotRunning("mock clipboard lock poisoned".to_string()))?;
        let root = staging.as_ref().ok_or_else(|| {
            SessionError::NotRunning("mock clipboard staging dir is closed".to_string())
        })?;
        let n = self.fetches.fetch_add(1, Ordering::SeqCst) + 1;
        let dir = root.path().join(format!("fetch-{n}"));
        std::fs::create_dir_all(&dir)?;
        let path = dir.join(name);
        std::fs::write(&path, file.content.as_bytes())?;
        Ok(path)
    }

    /// Remove the staging root now (the session ended), rather than whenever the
    /// last runtime reference happens to drop.
    fn close(&self) {
        if let Ok(mut staging) = self.staging.lock() {
            staging.take();
        }
    }
}

/// Shared, interior-mutable state of a connected mock session.
struct MockRuntime {
    frame_tx: mpsc::Sender<FrameUpdate>,
    cursor_tx: mpsc::Sender<CursorUpdate>,
    clipboard: Mutex<String>,
    /// Notified on every remote clipboard change (#4836). Like a VNC server
    /// that echoes `ServerCutText`, the mock notifies for local sets too, so
    /// the desktop's echo suppression is exercised.
    clipboard_changes: tokio::sync::watch::Sender<String>,
    /// Echoed clipboard image, so the desktop's image path can be
    /// exercised without a live RDP server.
    clipboard_image: Mutex<Option<ClipboardImage>>,
    view_only: bool,
    dims: Mutex<(u16, u16)>,
    /// The monitors in framebuffer coordinates (#3696); empty = single monitor.
    monitors: StdMutex<Vec<MonitorRect>>,
    /// Count of accepted input events — lets tests assert view-only suppression.
    input_count: AtomicU64,
    /// Files the mock "server" copied (#5170).
    remote_files: MockRemoteFiles,
    cancel: CancellationToken,
}

/// Mock graphical remote-desktop connection.
pub struct MockRemoteDesktop {
    runtime: Option<Arc<MockRuntime>>,
    frame_rx: StdMutex<Option<FrameReceiver>>,
    cursor_rx: StdMutex<Option<CursorReceiver>>,
    task: Option<JoinHandle<()>>,
}

impl MockRemoteDesktop {
    /// Create a new, disconnected mock backend.
    pub fn new() -> Self {
        Self {
            runtime: None,
            frame_rx: StdMutex::new(None),
            cursor_rx: StdMutex::new(None),
            task: None,
        }
    }

    /// Test-only accessor: how many input events the session has accepted
    /// (0 while view-only). Returns `None` when disconnected.
    #[doc(hidden)]
    pub fn accepted_input_count(&self) -> Option<u64> {
        self.runtime
            .as_ref()
            .map(|rt| rt.input_count.load(Ordering::SeqCst))
    }
}

impl Default for MockRemoteDesktop {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for MockRemoteDesktop {
    fn drop(&mut self) {
        if let Some(rt) = &self.runtime {
            rt.cancel.cancel();
            rt.remote_files.close();
        }
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

/// Clamp a requested dimension into `1..=MAX_DIMENSION`, defaulting when zero.
/// The layout's combined size, when it fits the mock's dimension cap.
fn mock_layout_size(layout: &MonitorLayout) -> Option<(u16, u16)> {
    let (w, h) = layout.desktop_size();
    (w <= MAX_DIMENSION && h <= MAX_DIMENSION).then_some((w, h))
}

fn clamp_dim(value: u16, default: u16) -> u16 {
    match value {
        0 => default,
        v => v.min(MAX_DIMENSION),
    }
}

/// Build a full-framebuffer background frame: a dark checkerboard so the surface
/// visibly reads as a live remote desktop rather than a blank canvas.
fn background_frame(width: u16, height: u16) -> FrameUpdate {
    let (w, h) = (width as u32, height as u32);
    let mut data = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let checker = ((x / 24) + (y / 24)) % 2 == 0;
            let base = if checker { 18 } else { 30 };
            data[idx] = base; // R
            data[idx + 1] = base + 4; // G
            data[idx + 2] = base + 10; // B
            data[idx + 3] = 255; // A
        }
    }
    FrameUpdate {
        width: w,
        height: h,
        rects: vec![DirtyRect {
            x: 0,
            y: 0,
            width: w,
            height: h,
            data,
            jpeg: None,
        }],
    }
}

/// Build the moving-block dirty rect for tick `i`, bouncing within the frame.
fn moving_block(width: u16, height: u16, i: u32) -> DirtyRect {
    let (w, h) = (width as u32, height as u32);
    let span_x = w.saturating_sub(BLOCK).max(1);
    let span_y = h.saturating_sub(BLOCK).max(1);
    // Triangle-wave bounce so the block stays inside the framebuffer.
    let bx = triangle(i * 7, span_x);
    let by = triangle(i * 5, span_y);
    let bw = BLOCK.min(w);
    let bh = BLOCK.min(h);
    let mut data = vec![0u8; (bw * bh * 4) as usize];
    // A bright accent block whose hue cycles with the tick.
    let r = (80 + (i * 9) % 160) as u8;
    let g = (120 + (i * 5) % 120) as u8;
    let b = 220u8;
    for px in data.as_chunks_mut::<4>().0 {
        px[0] = r;
        px[1] = g;
        px[2] = b;
        px[3] = 255;
    }
    DirtyRect {
        x: bx,
        y: by,
        width: bw,
        height: bh,
        data,
        jpeg: None,
    }
}

/// Triangle wave in `0..=span` from a monotonically-increasing input.
fn triangle(t: u32, span: u32) -> u32 {
    if span == 0 {
        return 0;
    }
    let period = span * 2;
    let phase = t % period;
    if phase <= span {
        phase
    } else {
        period - phase
    }
}

/// Background frame-generation loop: emits the moving block and synthetic cursor
/// each tick until the session is cancelled.
async fn generate(rt: Arc<MockRuntime>) {
    // Paint the initial full background so the canvas is never blank.
    let (w0, h0) = *rt.dims.lock().await;
    let _ = rt.frame_tx.send(background_frame(w0, h0)).await;

    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut i: u32 = 0;
    loop {
        tokio::select! {
            _ = rt.cancel.cancelled() => break,
            _ = ticker.tick() => {
                let (w, h) = *rt.dims.lock().await;
                let block = moving_block(w, h, i);
                let (cx, cy) = (block.x + block.width / 2, block.y + block.height / 2);
                let frame = FrameUpdate {
                    width: w as u32,
                    height: h as u32,
                    rects: vec![block],
                };
                // Drop rather than block if the consumer is slow — a mock never
                // stalls the runtime.
                let _ = rt.frame_tx.try_send(frame);
                let _ = rt.cursor_tx.try_send(CursorUpdate {
                    x: cx,
                    y: cy,
                    visible: true,
                    shape: None,
                });
                i = i.wrapping_add(1);
            }
        }
    }
}

#[async_trait::async_trait]
impl ConnectionType for MockRemoteDesktop {
    fn type_id(&self) -> &str {
        "mock-remote-desktop"
    }

    fn display_name(&self) -> &str {
        "Mock Remote Desktop"
    }

    fn settings_schema(&self) -> SettingsSchema {
        // The mock renders the shared field base only — it is the reference for
        // the seam a real protocol backend layers its extra group onto.
        SettingsSchema {
            groups: crate::connection::shared_field_base(5900).into_groups(),
        }
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            monitoring: false,
            file_browser: false,
            // Graphical + terminal-less: the desktop routes this through the
            // GraphicalSessionManager into a remote-desktop canvas tab.
            graphical: true,
            resize: false,
            persistent: false,
            terminal: false,
            tunneling: false,
        }
    }

    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError> {
        if self.runtime.is_some() {
            return Err(SessionError::AlreadyExists("Already connected".to_string()));
        }
        let cfg: MockConfig = serde_json::from_value(settings)
            .map_err(|e| SessionError::InvalidConfig(format!("Invalid mock settings: {e}")))?;

        let mut width = clamp_dim(cfg.width.unwrap_or(DEFAULT_WIDTH), DEFAULT_WIDTH);
        let mut height = clamp_dim(cfg.height.unwrap_or(DEFAULT_HEIGHT), DEFAULT_HEIGHT);
        let layout = MonitorLayout::normalize(&cfg.monitor_layout)
            .and_then(|l| mock_layout_size(&l).map(|size| (l, size)));
        let monitors = match layout {
            Some((layout, (w, h))) => {
                (width, height) = (w, h);
                layout.framebuffer_rects()
            }
            None => Vec::new(),
        };

        let (frame_tx, frame_rx) = mpsc::channel(CHANNEL_DEPTH);
        let (cursor_tx, cursor_rx) = mpsc::channel(CHANNEL_DEPTH);
        let runtime = Arc::new(MockRuntime {
            frame_tx,
            cursor_tx,
            clipboard: Mutex::new(cfg.remote_copy.clone().unwrap_or_default()),
            clipboard_changes: tokio::sync::watch::Sender::new(
                cfg.remote_copy.clone().unwrap_or_default(),
            ),
            clipboard_image: Mutex::new(None),
            view_only: cfg.view_only,
            dims: Mutex::new((width, height)),
            monitors: StdMutex::new(monitors),
            input_count: AtomicU64::new(0),
            remote_files: MockRemoteFiles::new(cfg.remote_copy_files)?,
            cancel: CancellationToken::new(),
        });

        let task = tokio::spawn(generate(runtime.clone()));

        self.frame_rx = StdMutex::new(Some(frame_rx));
        self.cursor_rx = StdMutex::new(Some(cursor_rx));
        self.runtime = Some(runtime);
        self.task = Some(task);
        Ok(())
    }

    /// Connect, honoring the cancellation token. The mock connect
    /// is instant and synchronous; an *already*-cancelled token short-circuits
    /// before the runtime is created, keeping cancellation uniform across every
    /// backend.
    async fn connect_cancellable(
        &mut self,
        settings: serde_json::Value,
        cancel: Option<CancellationToken>,
    ) -> Result<(), SessionError> {
        super::race_connect(cancel, self.connect(settings)).await
    }

    async fn disconnect(&mut self) -> Result<(), SessionError> {
        if let Some(rt) = self.runtime.take() {
            rt.cancel.cancel();
            rt.remote_files.close();
        }
        if let Some(task) = self.task.take() {
            task.abort();
        }
        self.frame_rx = StdMutex::new(None);
        self.cursor_rx = StdMutex::new(None);
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.runtime.is_some()
    }

    fn write(&self, _data: &[u8]) -> Result<(), SessionError> {
        // Graphical session: no terminal byte stream.
        Ok(())
    }

    fn resize(&self, _cols: u16, _rows: u16) -> Result<(), SessionError> {
        // Terminal (cols/rows) resize is meaningless; pixel resize is on the
        // GraphicalBackend trait.
        Ok(())
    }

    fn subscribe_output(&self) -> OutputReceiver {
        let (_tx, rx) = mpsc::channel(1);
        rx
    }

    fn monitoring(&self) -> Option<&dyn MonitoringProvider> {
        None
    }

    fn file_browser(&self) -> Option<&dyn FileBrowser> {
        None
    }

    fn graphical(&self) -> Option<&dyn GraphicalBackend> {
        if self.runtime.is_some() {
            Some(self as &dyn GraphicalBackend)
        } else {
            None
        }
    }
}

#[async_trait::async_trait]
impl GraphicalBackend for MockRemoteDesktop {
    fn graphical_capabilities(&self) -> GraphicalCapabilities {
        GraphicalCapabilities {
            auth_kinds: vec![AuthKind::None, AuthKind::Password],
            supports_dynamic_resize: true,
            supports_clipboard: true,
            supports_clipboard_image: true,
            view_only_capable: true,
            multi_monitor: crate::connection::MultiMonitorCapability::supported(),
        }
    }

    fn subscribe_frames(&self) -> FrameReceiver {
        if let Ok(mut guard) = self.frame_rx.lock() {
            if let Some(rx) = guard.take() {
                return rx;
            }
        }
        let (_tx, rx) = mpsc::channel(1);
        rx
    }

    fn subscribe_cursor(&self) -> CursorReceiver {
        if let Ok(mut guard) = self.cursor_rx.lock() {
            if let Some(rx) = guard.take() {
                return rx;
            }
        }
        let (_tx, rx) = mpsc::channel(1);
        rx
    }

    async fn send_input(&self, event: InputEvent) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("mock not connected".to_string()));
        };
        if rt.view_only {
            // View-only: silently drop input (do not count it).
            return Ok(());
        }
        rt.input_count.fetch_add(1, Ordering::SeqCst);
        // Echo pointer movement back as a synthetic cursor update so the
        // frontend's input round-trip is observable end-to-end.
        if let InputEvent::Pointer { x, y, .. } = event {
            let _ = rt.cursor_tx.try_send(CursorUpdate {
                x,
                y,
                visible: true,
                shape: None,
            });
        }
        Ok(())
    }

    async fn resize(&self, width_px: u16, height_px: u16) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("mock not connected".to_string()));
        };
        let w = clamp_dim(width_px, DEFAULT_WIDTH);
        let h = clamp_dim(height_px, DEFAULT_HEIGHT);
        *rt.dims.lock().await = (w, h);
        // Repaint the whole surface at the new resolution.
        let _ = rt.frame_tx.send(background_frame(w, h)).await;
        Ok(())
    }

    fn monitor_layout(&self) -> Vec<MonitorRect> {
        self.runtime
            .as_ref()
            .and_then(|rt| rt.monitors.lock().ok().map(|m| m.clone()))
            .unwrap_or_default()
    }

    async fn set_monitor_layout(&self, layout: MonitorLayout) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("mock not connected".to_string()));
        };
        let (w, h) = mock_layout_size(&layout).ok_or_else(|| {
            SessionError::InvalidConfig("monitor layout exceeds the mock's size cap".to_string())
        })?;
        if let Ok(mut monitors) = rt.monitors.lock() {
            *monitors = layout.framebuffer_rects();
        }
        *rt.dims.lock().await = (w, h);
        let _ = rt.frame_tx.send(background_frame(w, h)).await;
        Ok(())
    }

    async fn request_full_frame(&self) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("mock not connected".to_string()));
        };
        // A cross-window (re)attach (#1904): re-send the whole framebuffer so the
        // destination canvas repaints promptly instead of waiting for the next
        // moving-block tick.
        let (w, h) = *rt.dims.lock().await;
        let _ = rt.frame_tx.send(background_frame(w, h)).await;
        Ok(())
    }

    async fn get_clipboard(&self) -> Option<String> {
        let rt = self.runtime.as_ref()?;
        let text = rt.clipboard.lock().await.clone();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }

    async fn set_clipboard(&self, text: String) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("mock not connected".to_string()));
        };
        *rt.clipboard.lock().await = text.clone();
        rt.clipboard_changes.send_replace(text);
        Ok(())
    }

    fn subscribe_clipboard(&self) -> Option<ClipboardTextReceiver> {
        Some(self.runtime.as_ref()?.clipboard_changes.subscribe())
    }

    async fn get_clipboard_image(&self) -> Option<ClipboardImage> {
        let rt = self.runtime.as_ref()?;
        rt.clipboard_image.lock().await.clone()
    }

    async fn set_clipboard_image(&self, image: ClipboardImage) -> Result<(), SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("mock not connected".to_string()));
        };
        if rt.view_only {
            return Ok(());
        }
        image
            .validate()
            .map_err(|v| SessionError::InvalidConfig(format!("clipboard image rejected: {v}")))?;
        *rt.clipboard_image.lock().await = Some(image);
        Ok(())
    }

    async fn remote_clipboard_files(&self) -> Vec<RemoteClipboardFile> {
        self.runtime
            .as_ref()
            .map(|rt| rt.remote_files.surfaced())
            .unwrap_or_default()
    }

    async fn fetch_remote_clipboard_file(
        &self,
        index: u32,
    ) -> Result<std::path::PathBuf, SessionError> {
        let Some(rt) = &self.runtime else {
            return Err(SessionError::NotRunning("mock not connected".to_string()));
        };
        rt.remote_files.fetch(index)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn connected() -> MockRemoteDesktop {
        MockRemoteDesktop::new()
    }

    #[test]
    fn metadata_and_capabilities() {
        let m = connected();
        assert_eq!(m.type_id(), "mock-remote-desktop");
        let caps = m.capabilities();
        assert!(caps.graphical);
        assert!(!caps.terminal);
        assert!(!caps.file_browser);
    }

    #[test]
    fn graphical_none_until_connected() {
        assert!(connected().graphical().is_none());
    }

    #[test]
    fn schema_is_shared_field_base() {
        let schema = connected().settings_schema();
        let keys: Vec<&str> = schema.groups.iter().map(|g| g.key.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                "connection",
                "authentication",
                "display",
                "features",
                "advanced"
            ]
        );
    }

    #[tokio::test]
    async fn remote_copy_files_surface_and_stage_on_demand() {
        let mut m = connected();
        m.connect(serde_json::json!({
            "remoteCopyFiles": [
                { "name": "a.txt", "content": "alpha" },
                { "name": "folder", "isDir": true },
                { "name": "../evil/b é.txt", "content": "beta" },
            ]
        }))
        .await
        .unwrap();
        let g = m.graphical().unwrap();
        let files = g.remote_clipboard_files().await;
        let summary: Vec<(String, Option<u64>, bool, u32)> = files
            .iter()
            .map(|f| (f.name.clone(), f.size, f.is_dir, f.index))
            .collect();
        assert_eq!(
            summary,
            vec![
                ("a.txt".to_string(), Some(5), false, 0),
                ("folder".to_string(), None, true, 1),
                ("../evil/b é.txt".to_string(), Some(4), false, 2),
            ]
        );

        // Each fetch stages into its own numbered directory.
        let a = g.fetch_remote_clipboard_file(0).await.unwrap();
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "alpha");
        assert!(a.ends_with("fetch-1/a.txt"), "{}", a.display());
        // Only the basename is ever staged: no escape from the staging root.
        let b = g.fetch_remote_clipboard_file(2).await.unwrap();
        assert!(b.ends_with("fetch-2/b é.txt"), "{}", b.display());
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "beta");
        let again = g.fetch_remote_clipboard_file(0).await.unwrap();
        assert!(again.ends_with("fetch-3/a.txt"), "{}", again.display());

        // Directories and unknown indices are not fetchable.
        assert!(g.fetch_remote_clipboard_file(1).await.is_err());
        assert!(g.fetch_remote_clipboard_file(9).await.is_err());

        // The staging root goes away with the session.
        let root = a.parent().unwrap().parent().unwrap().to_path_buf();
        m.disconnect().await.unwrap();
        assert!(!root.exists(), "staging root survived disconnect");
    }

    #[tokio::test]
    async fn no_remote_copy_files_by_default() {
        let mut m = connected();
        m.connect(serde_json::json!({})).await.unwrap();
        let g = m.graphical().unwrap();
        assert!(g.remote_clipboard_files().await.is_empty());
        assert!(g.fetch_remote_clipboard_file(0).await.is_err());
    }

    #[test]
    fn triangle_stays_in_range() {
        for span in [0u32, 1, 48, 300] {
            for t in 0..1000 {
                assert!(triangle(t, span) <= span);
            }
        }
    }

    #[test]
    fn background_frame_is_well_formed() {
        let f = background_frame(64, 48);
        assert_eq!(f.width, 64);
        assert_eq!(f.height, 48);
        assert!(f.rects[0].is_well_formed());
    }

    #[test]
    fn moving_block_stays_in_bounds_and_well_formed() {
        for i in 0..500 {
            let r = moving_block(320, 240, i);
            assert!(r.is_well_formed());
            assert!(r.x + r.width <= 320);
            assert!(r.y + r.height <= 240);
        }
    }

    #[tokio::test]
    async fn connect_then_frames_flow() {
        let mut m = connected();
        m.connect(serde_json::json!({ "host": "x" })).await.unwrap();
        assert!(m.is_connected());
        assert!(m.graphical().is_some());
        let mut frames = m.subscribe_frames();
        // First frame is the full background, arriving promptly.
        let first = tokio::time::timeout(Duration::from_secs(2), frames.recv())
            .await
            .expect("a frame should arrive")
            .expect("channel open");
        assert!(!first.rects.is_empty());
        assert_eq!(first.width, DEFAULT_WIDTH as u32);
        m.disconnect().await.unwrap();
        assert!(!m.is_connected());
    }

    /// A pre-cancelled token aborts the (instant) connect and surfaces the
    /// shared cancellation error, leaving the backend disconnected.
    #[tokio::test]
    async fn connect_cancellable_precancelled_aborts() {
        let mut m = connected();
        let token = CancellationToken::new();
        token.cancel();
        let result = m
            .connect_cancellable(serde_json::json!({ "host": "x" }), Some(token))
            .await;
        assert!(
            matches!(&result, Err(SessionError::SpawnFailed(msg)) if msg.contains("cancelled")),
            "expected cancellation error, got {result:?}"
        );
        assert!(!m.is_connected());
    }

    /// With no token the cancellable path connects exactly as `connect` does.
    #[tokio::test]
    async fn connect_cancellable_none_connects_normally() {
        let mut m = connected();
        m.connect_cancellable(serde_json::json!({ "host": "x" }), None)
            .await
            .unwrap();
        assert!(m.is_connected());
        m.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn resize_changes_frame_dimensions() {
        let mut m = connected();
        m.connect(serde_json::json!({})).await.unwrap();
        let mut frames = m.subscribe_frames();
        // Drain the initial background.
        let _ = tokio::time::timeout(Duration::from_secs(2), frames.recv())
            .await
            .unwrap();
        let backend = m.graphical().unwrap();
        backend.resize(640, 480).await.unwrap();
        // The resize repaint carries the new dimensions.
        loop {
            let f = tokio::time::timeout(Duration::from_secs(2), frames.recv())
                .await
                .expect("frame")
                .expect("open");
            if f.width == 640 {
                assert_eq!(f.height, 480);
                break;
            }
        }
        m.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn a_stamped_monitor_layout_sizes_the_framebuffer_and_is_reported() {
        let mut m = connected();
        m.connect(serde_json::json!({
            "monitorLayout": [
                { "x": 0, "y": 0, "width": 640, "height": 480, "primary": true },
                { "x": 640, "y": 0, "width": 640, "height": 480 }
            ]
        }))
        .await
        .unwrap();
        let mut frames = m.subscribe_frames();
        let first = tokio::time::timeout(Duration::from_secs(2), frames.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!((first.width, first.height), (1280, 480));
        let backend = m.graphical().unwrap();
        assert_eq!(backend.monitor_layout().len(), 2);

        let three = MonitorLayout::side_by_side(3, 400, 300).unwrap();
        backend.set_monitor_layout(three).await.unwrap();
        assert_eq!(backend.monitor_layout().len(), 3);
        // Too large for the mock: refused, layout unchanged.
        let huge = MonitorLayout::side_by_side(2, 1920, 1080).unwrap();
        assert!(backend.set_monitor_layout(huge).await.is_err());
        assert_eq!(backend.monitor_layout().len(), 3);
        m.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn request_full_frame_re_emits_background() {
        let mut m = connected();
        m.connect(serde_json::json!({})).await.unwrap();
        let mut frames = m.subscribe_frames();
        // Drain the initial background.
        let _ = tokio::time::timeout(Duration::from_secs(2), frames.recv())
            .await
            .unwrap();
        let backend = m.graphical().unwrap();
        backend.request_full_frame().await.unwrap();
        // A full-surface frame follows: a single rect covering the whole
        // framebuffer (moving-block ticks only paint a small dirty rect).
        loop {
            let f = tokio::time::timeout(Duration::from_secs(2), frames.recv())
                .await
                .expect("frame")
                .expect("open");
            let full = f
                .rects
                .iter()
                .any(|r| r.x == 0 && r.y == 0 && r.width == f.width && r.height == f.height);
            if full {
                assert_eq!(f.width, DEFAULT_WIDTH as u32);
                break;
            }
        }
        m.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn clipboard_round_trips() {
        let mut m = connected();
        m.connect(serde_json::json!({})).await.unwrap();
        let backend = m.graphical().unwrap();
        assert!(backend.get_clipboard().await.is_none());
        backend.set_clipboard("hello".to_string()).await.unwrap();
        assert_eq!(backend.get_clipboard().await.as_deref(), Some("hello"));
        m.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn remote_copy_seeds_the_clipboard_and_sets_notify_subscribers() {
        let mut m = connected();
        m.connect(serde_json::json!({ "remoteCopy": "from server" }))
            .await
            .unwrap();
        let backend = m.graphical().unwrap();
        let mut changes = backend.subscribe_clipboard().expect("text clipboard");
        assert_eq!(*changes.borrow_and_update(), "from server");
        assert_eq!(
            backend.get_clipboard().await.as_deref(),
            Some("from server")
        );
        backend.set_clipboard("local".to_string()).await.unwrap();
        assert!(changes.has_changed().unwrap());
        assert_eq!(*changes.borrow_and_update(), "local");
        m.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn clipboard_image_round_trips_and_rejects_invalid() {
        let mut m = connected();
        m.connect(serde_json::json!({})).await.unwrap();
        let backend = m.graphical().unwrap();
        assert!(backend.get_clipboard_image().await.is_none());
        let image = ClipboardImage::new(1, 1, vec![1, 2, 3, 4]).unwrap();
        backend.set_clipboard_image(image.clone()).await.unwrap();
        assert_eq!(backend.get_clipboard_image().await, Some(image));
        let bogus = ClipboardImage {
            width: 2,
            height: 2,
            rgba: vec![0; 3],
        };
        assert!(backend.set_clipboard_image(bogus).await.is_err());
        m.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn view_only_suppresses_input() {
        let mut m = connected();
        m.connect(serde_json::json!({ "viewOnly": true }))
            .await
            .unwrap();
        m.graphical()
            .unwrap()
            .send_input(InputEvent::Pointer {
                x: 5,
                y: 6,
                buttons: 1,
            })
            .await
            .unwrap();
        assert_eq!(m.accepted_input_count(), Some(0));
        m.disconnect().await.unwrap();
    }

    #[tokio::test]
    async fn input_accepted_when_not_view_only() {
        let mut m = connected();
        m.connect(serde_json::json!({})).await.unwrap();
        m.graphical()
            .unwrap()
            .send_input(InputEvent::Key {
                code: "KeyA".to_string(),
                pressed: true,
                keysym: None,
            })
            .await
            .unwrap();
        assert_eq!(m.accepted_input_count(), Some(1));
        m.disconnect().await.unwrap();
    }
}
