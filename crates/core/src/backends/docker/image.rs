//! Image availability for a new-container connect (#6994).
//!
//! A new-container connect used to pull its image on every connect, so it
//! failed offline (or with the registry unreachable or rate-limited) although
//! the image was cached, and a long first pull showed only one spinner. Now the
//! connect asks the runtime whether the image is present and pulls only when it
//! is missing. A pull reports itself as the [`ConnectStage::PullImage`] connect
//! stage with a byte / layer progress line, so a slow download is visible and
//! a cancel is an informed choice.
//!
//! The runtime is reached through the [`ImageEngine`] seam so the decision and
//! the progress reporting are testable without a live daemon.

use crate::util::quote_name::quote_name;
use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

use bollard::image::CreateImageOptions;
use bollard::models::CreateImageInfo;
use futures_util::stream::BoxStream;
use futures_util::StreamExt;
use tracing::{debug, info};

use crate::connection::connect_progress::{self, ConnectStage};
use crate::errors::{ConnectFailureKind, SessionError};

/// Minimum gap between two byte-count progress reports, so a fast pull does
/// not flood the frontend with events. A change in the layer counts is always
/// reported at once.
const REPORT_INTERVAL: Duration = Duration::from_millis(250);

/// The image operations a new-container connect needs — a seam so the
/// pull-only-when-missing decision is testable without a live daemon.
#[async_trait::async_trait]
pub(crate) trait ImageEngine: Sync {
    /// Whether `image` is present in the runtime's local image store. Any
    /// error (other than "no such image") counts as not present: the pull
    /// that follows then reports the real problem, as the connect did before.
    async fn image_present(&self, image: &str) -> bool;

    /// Pull `image`, streaming the runtime's progress messages.
    fn pull<'a>(&'a self, image: &'a str) -> BoxStream<'a, Result<CreateImageInfo, String>>;
}

#[async_trait::async_trait]
impl ImageEngine for bollard::Docker {
    async fn image_present(&self, image: &str) -> bool {
        match self.inspect_image(image).await {
            Ok(_) => true,
            Err(e) => {
                debug!(image = %image, "Image not available locally: {e}");
                false
            }
        }
    }

    fn pull<'a>(&'a self, image: &'a str) -> BoxStream<'a, Result<CreateImageInfo, String>> {
        let (from_image, tag) = split_reference(image);
        let options = CreateImageOptions {
            from_image,
            tag,
            ..Default::default()
        };
        self.create_image(Some(options), None, None)
            .map(|r| r.map_err(|e| e.to_string()))
            .boxed()
    }
}

/// Split an image reference into the `fromImage` / `tag` pair of the engine's
/// create-image call. A reference without a tag or digest pulls `latest`, as
/// `docker pull` does — an empty tag would make the engine pull every tag of
/// the repository.
fn split_reference(image: &str) -> (&str, &str) {
    if image.contains('@') {
        // A digest reference is sent whole.
        return (image, "");
    }
    let last_segment_start = image.rfind('/').map_or(0, |i| i + 1);
    match image[last_segment_start..].rfind(':') {
        Some(i) => {
            let colon = last_segment_start + i;
            (&image[..colon], &image[colon + 1..])
        }
        None => (image, "latest"),
    }
}

/// Make sure `image` is available locally, pulling it only when it is
/// missing. Returns whether a pull ran.
///
/// A pull reports [`ConnectStage::PullImage`] with a progress line while it
/// runs and [`ConnectStage::Session`] once the image is ready, through the
/// connect's scoped reporter. A cached image reports nothing, so the connect
/// overlay shows its usual single step.
pub(crate) async fn ensure_image(
    engine: &dyn ImageEngine,
    image: &str,
) -> Result<bool, SessionError> {
    ensure_image_throttled(engine, image, REPORT_INTERVAL).await
}

/// [`ensure_image`] with byte-count reports at most every `interval`.
async fn ensure_image_throttled(
    engine: &dyn ImageEngine,
    image: &str,
    interval: Duration,
) -> Result<bool, SessionError> {
    if engine.image_present(image).await {
        info!(image = %image, "Image available locally; skipping pull");
        return Ok(false);
    }

    info!(image = %image, "Pulling image");
    connect_progress::report(ConnectStage::PullImage, Some(format!("Pulling {image}")));

    let mut progress = PullProgress::default();
    let mut last_report: Option<(Instant, (usize, usize, usize), String)> = None;
    let mut stream = engine.pull(image);
    while let Some(item) = stream.next().await {
        let info = item.map_err(|e| pull_failed(image, &e))?;
        if let Some(error) = info.error.as_deref() {
            return Err(pull_failed(image, error));
        }
        debug!(?info, "Image pull progress");
        progress.apply(&info);

        let Some(line) = progress.line() else {
            continue;
        };
        let counts = progress.counts();
        let due = match &last_report {
            None => true,
            Some((_, _, last_line)) if *last_line == line => false,
            Some((at, last_counts, _)) => *last_counts != counts || at.elapsed() >= interval,
        };
        if due {
            connect_progress::report(ConnectStage::PullImage, Some(line.clone()));
            last_report = Some((Instant::now(), counts, line));
        }
    }

    info!(image = %image, "Image ready");
    connect_progress::report(ConnectStage::Session, Some("Starting the container".into()));
    Ok(true)
}

/// A failed pull, worded as before so existing hints and logs still match,
/// and classified (#8754): a registry the engine could not reach is
/// [`ConnectFailureKind::Unreachable`]; anything else — no such image or tag,
/// access refused by a private registry — is
/// [`ConnectFailureKind::ImageUnavailable`], whose remedy is the image name or
/// a `docker login`.
fn pull_failed(image: &str, error: &str) -> SessionError {
    let kind = if is_network_error(error) {
        ConnectFailureKind::Unreachable
    } else {
        ConnectFailureKind::ImageUnavailable
    };
    SessionError::classified(
        kind,
        format!(
            "Failed to pull image {image}: {error}",
            image = quote_name(&image)
        ),
    )
}

/// Fragments of the engine's (Go `net` / `net/http`) wording for a registry it
/// could not reach. The engine reports a pull failure only as text, so this is
/// the one place that reads it; everything not listed counts as an image
/// problem.
const NETWORK_ERROR_MARKERS: [&str; 11] = [
    "dial tcp",
    "no such host",
    "i/o timeout",
    "tls handshake timeout",
    "network is unreachable",
    "no route to host",
    "connection refused",
    "connection reset",
    "client.timeout exceeded",
    "request canceled while waiting for connection",
    "temporary failure in name resolution",
];

/// Whether a pull's error text says the registry could not be reached.
fn is_network_error(error: &str) -> bool {
    let error = error.to_ascii_lowercase();
    NETWORK_ERROR_MARKERS
        .iter()
        .any(|marker| error.contains(marker))
}

/// Running totals of a pull, folded from the engine's per-layer messages.
#[derive(Default)]
struct PullProgress {
    /// Bytes downloaded / total per layer id, for layers that report sizes.
    bytes: BTreeMap<String, (u64, u64)>,
    /// Every layer id the pull mentioned.
    layers: BTreeSet<String>,
    /// Layers whose download finished (or that were already present).
    downloaded: BTreeSet<String>,
    /// Layers fully pulled and extracted (or already present).
    complete: BTreeSet<String>,
}

impl PullProgress {
    /// Fold one progress message in. Messages without a layer id (the
    /// "Pulling from …", "Digest: …" and "Status: …" lines) carry no counts.
    fn apply(&mut self, info: &CreateImageInfo) {
        let (Some(id), Some(status)) = (info.id.as_deref(), info.status.as_deref()) else {
            return;
        };
        if status.starts_with("Pulling from") {
            return;
        }
        self.layers.insert(id.to_string());
        match status {
            "Downloading" => {
                if let Some(detail) = &info.progress_detail {
                    let current = detail.current.unwrap_or(0).max(0) as u64;
                    let total = detail.total.unwrap_or(0).max(0) as u64;
                    if total > 0 {
                        self.bytes
                            .insert(id.to_string(), (current.min(total), total));
                    }
                }
            }
            "Verifying Checksum" | "Download complete" | "Extracting" => {
                self.mark_downloaded(id);
            }
            "Pull complete" | "Already exists" => {
                self.mark_downloaded(id);
                self.complete.insert(id.to_string());
            }
            _ => {}
        }
    }

    fn mark_downloaded(&mut self, id: &str) {
        self.downloaded.insert(id.to_string());
        if let Some((current, total)) = self.bytes.get_mut(id) {
            *current = *total;
        }
    }

    /// (layers, downloaded, complete) — a change is always worth a report.
    fn counts(&self) -> (usize, usize, usize) {
        (
            self.layers.len(),
            self.downloaded.len(),
            self.complete.len(),
        )
    }

    /// The one-line status for the connect overlay, or `None` before any
    /// layer is known.
    fn line(&self) -> Option<String> {
        let (layers, downloaded, complete) = self.counts();
        if layers == 0 {
            return None;
        }
        let noun = if layers == 1 { "layer" } else { "layers" };
        if downloaded < layers {
            let (current, total) = self
                .bytes
                .values()
                .fold((0u64, 0u64), |(c, t), (lc, lt)| (c + lc, t + lt));
            if total > 0 {
                return Some(format!(
                    "Downloading {} of {} · {downloaded} of {layers} {noun}",
                    format_bytes(current),
                    format_bytes(total)
                ));
            }
            return Some(format!("Downloading · {downloaded} of {layers} {noun}"));
        }
        Some(format!("Extracting · {complete} of {layers} {noun}"))
    }
}

/// Decimal byte size with one decimal, as `docker pull` prints it.
fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 4] = ["kB", "MB", "GB", "TB"];
    if bytes < 1000 {
        return format!("{bytes} B");
    }
    let mut value = bytes as f64 / 1000.0;
    let mut unit = 0;
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    format!("{value:.1} {}", UNITS[unit])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection::connect_progress::{
        with_reporter, ConnectProgressReporter, ConnectProgressUpdate,
    };
    use bollard::models::ProgressDetail;
    use std::sync::{Arc, Mutex};

    /// A runtime with a fixed local image store and a scripted pull.
    struct FakeEngine {
        present: bool,
        pull_messages: Vec<Result<CreateImageInfo, String>>,
        pulls: Mutex<Vec<String>>,
    }

    impl FakeEngine {
        fn new(present: bool, pull_messages: Vec<Result<CreateImageInfo, String>>) -> Self {
            Self {
                present,
                pull_messages,
                pulls: Mutex::new(Vec::new()),
            }
        }
    }

    #[async_trait::async_trait]
    impl ImageEngine for FakeEngine {
        async fn image_present(&self, _image: &str) -> bool {
            self.present
        }

        fn pull<'a>(&'a self, image: &'a str) -> BoxStream<'a, Result<CreateImageInfo, String>> {
            self.pulls.lock().unwrap().push(image.to_string());
            futures_util::stream::iter(self.pull_messages.clone()).boxed()
        }
    }

    fn msg(id: Option<&str>, status: &str, bytes: Option<(i64, i64)>) -> CreateImageInfo {
        CreateImageInfo {
            id: id.map(str::to_string),
            status: Some(status.to_string()),
            progress_detail: bytes.map(|(current, total)| ProgressDetail {
                current: Some(current),
                total: Some(total),
            }),
            ..Default::default()
        }
    }

    async fn run(engine: &FakeEngine) -> (Result<bool, SessionError>, Vec<ConnectProgressUpdate>) {
        run_throttled(engine, Duration::ZERO).await
    }

    async fn run_throttled(
        engine: &FakeEngine,
        interval: Duration,
    ) -> (Result<bool, SessionError>, Vec<ConnectProgressUpdate>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let reporter = ConnectProgressReporter::new(move |u| sink.lock().unwrap().push(u));
        let pull = ensure_image_throttled(engine, "ubuntu:22.04", interval);
        let result = with_reporter(reporter, pull).await;
        let seen = seen.lock().unwrap().clone();
        (result, seen)
    }

    #[tokio::test]
    async fn a_cached_image_is_not_pulled_and_reports_no_stage() {
        // Offline with a cached image: the pull would fail, but it never runs.
        let engine = FakeEngine::new(true, vec![Err("registry unreachable".into())]);
        let (result, seen) = run(&engine).await;
        assert!(!result.unwrap(), "no pull ran");
        assert!(engine.pulls.lock().unwrap().is_empty());
        assert!(seen.is_empty(), "a cached image adds no stage: {seen:?}");
    }

    fn two_layer_pull() -> Vec<Result<CreateImageInfo, String>> {
        vec![
            Ok(msg(Some("22.04"), "Pulling from library/ubuntu", None)),
            Ok(msg(Some("a1"), "Pulling fs layer", None)),
            Ok(msg(Some("b2"), "Pulling fs layer", None)),
            Ok(msg(Some("a1"), "Downloading", Some((1_000_000, 4_000_000)))),
            Ok(msg(Some("b2"), "Downloading", Some((500_000, 1_000_000)))),
            Ok(msg(Some("b2"), "Download complete", None)),
            Ok(msg(Some("a1"), "Download complete", None)),
            Ok(msg(Some("a1"), "Pull complete", None)),
            Ok(msg(Some("b2"), "Pull complete", None)),
            Ok(msg(
                None,
                "Status: Downloaded newer image for ubuntu:22.04",
                None,
            )),
        ]
    }

    fn pull_lines(seen: &[ConnectProgressUpdate]) -> Vec<String> {
        seen.iter()
            .filter(|u| u.stage == ConnectStage::PullImage)
            .filter_map(|u| u.status.clone())
            .collect()
    }

    #[tokio::test]
    async fn a_missing_image_is_pulled_with_progress_on_the_pull_stage() {
        let engine = FakeEngine::new(false, two_layer_pull());
        let (result, seen) = run(&engine).await;
        assert!(result.unwrap(), "the pull ran");
        assert_eq!(*engine.pulls.lock().unwrap(), vec!["ubuntu:22.04"]);

        // The pull is its own stage, then the session stage once it is done.
        assert_eq!(seen.first().unwrap().stage, ConnectStage::PullImage);
        assert_eq!(
            seen.first().unwrap().status.as_deref(),
            Some("Pulling ubuntu:22.04")
        );
        assert_eq!(seen.last().unwrap().stage, ConnectStage::Session);
        assert_eq!(
            pull_lines(&seen),
            vec![
                "Pulling ubuntu:22.04",
                "Downloading · 0 of 1 layer",
                "Downloading · 0 of 2 layers",
                "Downloading 1.0 MB of 4.0 MB · 0 of 2 layers",
                "Downloading 1.5 MB of 5.0 MB · 0 of 2 layers",
                "Downloading 2.0 MB of 5.0 MB · 1 of 2 layers",
                "Extracting · 0 of 2 layers",
                "Extracting · 1 of 2 layers",
                "Extracting · 2 of 2 layers",
            ]
        );
    }

    #[tokio::test]
    async fn byte_updates_are_throttled_but_layer_changes_are_not() {
        let engine = FakeEngine::new(false, two_layer_pull());
        let (result, seen) = run_throttled(&engine, Duration::from_secs(3600)).await;
        assert!(result.unwrap());
        // The two byte-only updates fall inside the interval and are dropped;
        // every change in the layer counts still shows.
        assert_eq!(
            pull_lines(&seen),
            vec![
                "Pulling ubuntu:22.04",
                "Downloading · 0 of 1 layer",
                "Downloading · 0 of 2 layers",
                "Downloading 2.0 MB of 5.0 MB · 1 of 2 layers",
                "Extracting · 0 of 2 layers",
                "Extracting · 1 of 2 layers",
                "Extracting · 2 of 2 layers",
            ]
        );
    }

    #[tokio::test]
    async fn a_failed_pull_keeps_its_message() {
        let engine = FakeEngine::new(false, vec![Err("connection refused".into())]);
        let (result, _) = run(&engine).await;
        let msg = result.unwrap_err().to_string();
        assert!(
            msg.contains("Failed to pull image “ubuntu:22.04”: connection refused"),
            "{msg}"
        );
    }

    #[tokio::test]
    async fn an_error_message_in_the_stream_fails_the_pull() {
        let engine = FakeEngine::new(
            false,
            vec![Ok(CreateImageInfo {
                error: Some("manifest unknown".into()),
                ..Default::default()
            })],
        );
        let (result, _) = run(&engine).await;
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Failed to pull image “ubuntu:22.04”: manifest unknown"));
    }

    /// A pull the registry refused, or of an image or tag it does not have,
    /// is the typed `image_unavailable` (#8754), with the engine's words kept.
    #[tokio::test]
    async fn a_missing_or_refused_image_is_image_unavailable() {
        for error in [
            "manifest unknown",
            "pull access denied for ubuntuu, repository does not exist or may require \
             'docker login': denied: requested access to the resource is denied",
            "manifest for ubuntu:99.99 not found: manifest unknown: manifest unknown",
            "unauthorized: authentication required",
        ] {
            let in_stream = FakeEngine::new(
                false,
                vec![Ok(CreateImageInfo {
                    error: Some(error.into()),
                    ..Default::default()
                })],
            );
            let as_error = FakeEngine::new(false, vec![Err(error.into())]);
            for engine in [in_stream, as_error] {
                let err = run(&engine).await.0.unwrap_err();
                assert_eq!(
                    err.connect_failure_kind(),
                    Some(ConnectFailureKind::ImageUnavailable),
                    "{error}"
                );
                assert_eq!(
                    err.user_message(),
                    format!("Failed to pull image “ubuntu:22.04”: {error}")
                );
            }
        }
    }

    /// A registry the engine could not reach is `unreachable` (#8754): the
    /// image name is not the problem.
    #[tokio::test]
    async fn a_registry_that_cannot_be_reached_is_unreachable() {
        for error in [
            "Get \"https://registry-1.docker.io/v2/\": dial tcp: lookup registry-1.docker.io: \
             no such host",
            "Get \"https://registry-1.docker.io/v2/\": net/http: request canceled while waiting \
             for connection (Client.Timeout exceeded while awaiting headers)",
            "Get \"https://ghcr.io/v2/\": net/http: TLS handshake timeout",
            "connection refused",
        ] {
            let engine = FakeEngine::new(false, vec![Err(error.into())]);
            let err = run(&engine).await.0.unwrap_err();
            assert_eq!(
                err.connect_failure_kind(),
                Some(ConnectFailureKind::Unreachable),
                "{error}"
            );
        }
    }

    #[test]
    fn untagged_references_pull_latest_only() {
        assert_eq!(split_reference("ubuntu"), ("ubuntu", "latest"));
        assert_eq!(split_reference("ubuntu:22.04"), ("ubuntu", "22.04"));
        assert_eq!(
            split_reference("registry.local:5000/team/app"),
            ("registry.local:5000/team/app", "latest")
        );
        assert_eq!(
            split_reference("registry.local:5000/team/app:1.2"),
            ("registry.local:5000/team/app", "1.2")
        );
        assert_eq!(
            split_reference("alpine@sha256:abc"),
            ("alpine@sha256:abc", "")
        );
    }

    #[test]
    fn byte_sizes_read_like_docker_pull() {
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(1_500), "1.5 kB");
        assert_eq!(format_bytes(123_400_000), "123.4 MB");
        assert_eq!(format_bytes(2_000_000_000), "2.0 GB");
    }
}
