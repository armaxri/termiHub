//! Public container images for the live container tests, and pulls that
//! survive registry rate limits (#7210).
//!
//! The Docker-backed integration tests used to pull `alpine:3` from Docker Hub
//! anonymously. Shared CI runners hit Docker Hub's per-IP pull limit
//! (`429 Too Many Requests` / `toomanyrequests`), and the tests then failed with
//! an opaque `expect` panic that redded unrelated PRs. This module is the one
//! place that fixes both halves:
//!
//! - **Where test images come from.** Every Docker Official Image a test starts
//!   is pulled from the Amazon ECR Public mirror of the Docker library
//!   ([`TEST_IMAGE_MIRROR`]), which has no Docker Hub anonymous pull limit. Use
//!   the constants ([`ALPINE_3`], [`ALPINE_LATEST`]) or [`mirrored`] for a short
//!   Docker Hub name. Product defaults users see (e.g. the `ubuntu:22.04`
//!   placeholder) are deliberately untouched — this is test-only.
//! - **What a failed pull does.** [`pull_with_retry`] (async) and
//!   [`pull_with_retry_blocking`] retry a rate-limited (429) or transient (5xx,
//!   timeout, reset) pull with exponential backoff, give up at once on a
//!   permanent error (unknown manifest, no Linux variant), and return a message
//!   that names the registry and the rate limit. The pull and the sleep are
//!   injected, so the policy is unit-tested without a daemon or a real wait.
//!   With the `docker` feature, `ensure_image` wires that to a `bollard`
//!   client.
//! - **Where a failed pull goes next (#8809).** ECR Public has no anonymous
//!   pull limit but has a data limit (`500: Data limit exceeded`), so one
//!   registry is not enough. [`pull_from_mirrors`] (and its blocking twin)
//!   walk [`LIBRARY_MIRRORS`] in order — ECR Public, `mirror.gcr.io`, Docker
//!   Hub — and return the source that worked, which `ensure_image` re-tags as
//!   the reference the test asked for. A quota error moves on at once; when
//!   every source fails, one message lists each registry and its error, and
//!   `ensure_image` gives up within [`MIRROR_WALK_BUDGET`] instead of running
//!   into the test timeout. CI caches [`TEST_IMAGES`] between runs
//!   (`.github/test-images.txt`), so most runs pull nothing.
//!
//! Test-only: compiled for this crate's own tests and, behind the
//! `fixture-test-support` feature, for other crates' tests. `crates/core/tests/support`
//! and `crates/core/tests/common` include this file directly, like
//! [`test_fixtures`](crate::test_fixtures). The Python system harness mirrors it
//! in `tests/system/termihub_harness/container_images.py`; CI pre-pulls the same
//! references through `.github/actions/docker-hub-mirror`.

use std::future::Future;
use std::time::Duration;

/// Registry path that serves the Docker library images without Docker Hub's
/// anonymous pull limit: `public.ecr.aws/docker/library/<image>:<tag>`.
pub const TEST_IMAGE_MIRROR: &str = "public.ecr.aws/docker/library";

/// `alpine:3` (busybox userland) from [`TEST_IMAGE_MIRROR`].
pub const ALPINE_3: &str = "public.ecr.aws/docker/library/alpine:3";

/// `alpine:latest` from [`TEST_IMAGE_MIRROR`].
pub const ALPINE_LATEST: &str = "public.ecr.aws/docker/library/alpine:latest";

/// Every public image the Rust tests start, in the order CI pre-pulls and
/// caches them. `.github/test-images.txt` must list exactly these references
/// (a unit test checks it); the CI image cache is keyed on that file (#8809).
pub const TEST_IMAGES: [&str; 2] = [ALPINE_3, ALPINE_LATEST];

/// Registry paths that serve the Docker library images, in the order a pull
/// tries them (#8809): the ECR Public mirror ([`TEST_IMAGE_MIRROR`]) first,
/// then Google's Docker Hub mirror, then Docker Hub itself. ECR Public has no
/// anonymous pull limit but does have a data limit ("Data limit exceeded"),
/// so a single registry is not enough. `scripts/internal/registry-mirror.sh`
/// (`test-images`) walks the same list in CI.
pub const LIBRARY_MIRRORS: [&str; 3] = [
    TEST_IMAGE_MIRROR,
    "mirror.gcr.io/library",
    "docker.io/library",
];

/// Route a Docker Hub library short name (`alpine:3`, `ubuntu`) through
/// [`TEST_IMAGE_MIRROR`]. A reference that already names a registry or a
/// namespace (`gcr.io/...`, `library/alpine`, `user/image`) is returned
/// unchanged, so the function is safe to apply to any test image.
pub fn mirrored(image: &str) -> String {
    if image.contains('/') {
        image.to_string()
    } else {
        format!("{TEST_IMAGE_MIRROR}/{image}")
    }
}

/// The references to pull, in order, for `image` (#8809). A Docker library
/// image — a short name (`alpine:3`) or one under [`TEST_IMAGE_MIRROR`] — is
/// tried on every registry in [`LIBRARY_MIRRORS`]; any other reference has
/// only itself to try.
pub fn pull_sources(image: &str) -> Vec<String> {
    let library_name = if image.contains('/') {
        image
            .strip_prefix(TEST_IMAGE_MIRROR)
            .and_then(|rest| rest.strip_prefix('/'))
            .filter(|name| !name.is_empty() && !name.contains('/'))
    } else {
        Some(image)
    };
    match library_name {
        Some(name) => LIBRARY_MIRRORS
            .iter()
            .map(|mirror| format!("{mirror}/{name}"))
            .collect(),
        None => vec![image.to_string()],
    }
}

/// Split a reference into repository and tag (`latest` when it has none), for
/// re-tagging a mirror's copy under the reference the tests use. A digest
/// reference (`repo@sha256:...`) is returned whole with an empty tag.
pub fn split_reference(image: &str) -> (&str, &str) {
    if image.contains('@') {
        return (image, "");
    }
    match image.rsplit_once(':') {
        Some((repo, tag)) if !tag.contains('/') => (repo, tag),
        _ => (image, "latest"),
    }
}

/// The registry host a reference pulls from (`docker.io` for a Docker Hub
/// short or namespaced name), for error messages.
pub fn registry_of(image: &str) -> &str {
    match image.split_once('/') {
        Some((first, _)) if first.contains('.') || first.contains(':') || first == "localhost" => {
            first
        }
        _ => "docker.io",
    }
}

/// Upper bound on one pull attempt, so a registry that hangs counts as a
/// (transient) failure instead of eating the test's timeout (#8809).
pub const PULL_ATTEMPT_TIMEOUT: Duration = Duration::from_secs(30);

/// Upper bound on [`ensure_image`]'s whole mirror walk: past it the pull
/// fails with an explicit message, well before the 180 s test timeout (#8809).
pub const MIRROR_WALK_BUDGET: Duration = Duration::from_secs(120);

/// Why a pull failed, which decides whether it is worth retrying.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PullErrorKind {
    /// The registry throttled us (`429 Too Many Requests`, `toomanyrequests`).
    RateLimited,
    /// The registry refuses to serve any more data for now (ECR Public's
    /// `Data limit exceeded`, a quota). Retrying the same registry within a
    /// test's budget cannot help; the next mirror can (#8809).
    QuotaExhausted,
    /// A registry or network hiccup (5xx, timeout, reset connection).
    Transient,
    /// Retrying cannot help (unknown image or tag, no matching platform).
    Permanent,
}

/// Classify a pull error from its text (a `bollard` error's `Display`, or a
/// `docker pull` / `podman pull` stderr).
pub fn classify_pull_error(message: &str) -> PullErrorKind {
    let lower = message.to_ascii_lowercase();
    let has_code = |code: &str| {
        lower
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|token| token == code)
    };
    // Checked before the codes: ECR wraps its quota error in a 500.
    if lower.contains("data limit exceeded") || lower.contains("quota exceeded") {
        return PullErrorKind::QuotaExhausted;
    }
    if has_code("429")
        || lower.contains("toomanyrequests")
        || lower.contains("too many requests")
        || lower.contains("rate limit")
    {
        return PullErrorKind::RateLimited;
    }
    const TRANSIENT_TEXT: [&str; 9] = [
        "internal server error",
        "bad gateway",
        "service unavailable",
        "gateway timeout",
        "timeout",
        "timed out",
        "connection reset",
        "connection refused",
        "unexpected eof",
    ];
    if ["500", "502", "503", "504"]
        .iter()
        .any(|code| has_code(code))
        || TRANSIENT_TEXT.iter().any(|text| lower.contains(text))
    {
        return PullErrorKind::Transient;
    }
    PullErrorKind::Permanent
}

/// How often and how patiently to retry a pull.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PullPolicy {
    /// Total pull attempts, including the first (at least 1 is made).
    pub attempts: u32,
    /// Delay before the second attempt; doubled for each later one.
    pub initial_backoff: Duration,
    /// Upper bound on any single delay.
    pub max_backoff: Duration,
}

impl Default for PullPolicy {
    /// Five attempts waiting 5 s, 10 s, 20 s and 40 s in between (75 s in all):
    /// long enough to ride out a short throttle window, short enough to stay
    /// inside a CI test timeout.
    fn default() -> Self {
        Self {
            attempts: 5,
            initial_backoff: Duration::from_secs(5),
            max_backoff: Duration::from_secs(60),
        }
    }
}

impl PullPolicy {
    /// The policy for one source of a mirror walk ([`pull_from_mirrors`]):
    /// three attempts waiting 2 s and 4 s, so all three
    /// [`LIBRARY_MIRRORS`] together wait at most 18 s and a dead registry set
    /// fails well inside the 180 s test timeout (#8809).
    pub fn per_source() -> Self {
        Self {
            attempts: 3,
            initial_backoff: Duration::from_secs(2),
            max_backoff: Duration::from_secs(8),
        }
    }

    /// Delay after failed attempt number `attempt` (1-based): the initial
    /// backoff doubled per earlier retry, capped at [`Self::max_backoff`].
    pub fn backoff(&self, attempt: u32) -> Duration {
        let doublings = attempt.saturating_sub(1).min(16);
        self.initial_backoff
            .saturating_mul(1u32 << doublings)
            .min(self.max_backoff)
    }
}

/// What to do after a failed attempt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PullStep {
    /// Wait this long, then try again.
    Retry(Duration),
    /// Stop; the string is the message to report.
    GiveUp(String),
}

/// Decide the next step after failed attempt number `attempt` (1-based) of
/// pulling `image` failed with `error`. Pure, so the retry policy is testable.
pub fn next_step(policy: &PullPolicy, image: &str, attempt: u32, error: &str) -> PullStep {
    let kind = classify_pull_error(error);
    if matches!(
        kind,
        PullErrorKind::Permanent | PullErrorKind::QuotaExhausted
    ) || attempt >= policy.attempts.max(1)
    {
        PullStep::GiveUp(describe_pull_failure(image, kind, attempt, error))
    } else {
        PullStep::Retry(policy.backoff(attempt))
    }
}

/// The message reported when a pull is given up: it names the image, the
/// registry, the attempt count and — for a throttled pull — the rate limit.
pub fn describe_pull_failure(
    image: &str,
    kind: PullErrorKind,
    attempts: u32,
    error: &str,
) -> String {
    let registry = registry_of(image);
    let tries = if attempts == 1 {
        "1 attempt".to_string()
    } else {
        format!("{attempts} attempts")
    };
    match kind {
        PullErrorKind::RateLimited => format!(
            "could not pull {image}: registry {registry} rate-limited the pull \
             (429 Too Many Requests) on all {tries} — an anonymous pull limit, not a \
             code failure; pull test images through {TEST_IMAGE_MIRROR} \
             (crates/core/src/test_images.rs). Last error: {error}"
        ),
        PullErrorKind::QuotaExhausted => format!(
            "could not pull {image}: registry {registry} refused the pull with a data/quota \
             limit ({tries}; not retryable on this registry). Last error: {error}"
        ),
        PullErrorKind::Transient => format!(
            "could not pull {image}: registry {registry} kept failing with a transient \
             error over {tries} (registry outage?). Last error: {error}"
        ),
        PullErrorKind::Permanent => format!(
            "could not pull {image} from registry {registry} ({tries}; not retryable): {error}"
        ),
    }
}

/// Pull `image` with `pull`, retrying per `policy` and waiting with `sleep`.
/// `Err` carries [`describe_pull_failure`]'s message.
pub async fn pull_with_retry<P, PF, S, SF>(
    image: &str,
    policy: &PullPolicy,
    mut pull: P,
    mut sleep: S,
) -> Result<(), String>
where
    P: FnMut() -> PF,
    PF: Future<Output = Result<(), String>>,
    S: FnMut(Duration) -> SF,
    SF: Future<Output = ()>,
{
    let mut attempt = 1;
    loop {
        let error = match pull().await {
            Ok(()) => return Ok(()),
            Err(error) => error,
        };
        match next_step(policy, image, attempt, &error) {
            PullStep::Retry(delay) => {
                eprintln!(
                    "pull {image} failed (attempt {attempt}/{}): {error}; retrying in {delay:?}",
                    policy.attempts
                );
                sleep(delay).await;
                attempt += 1;
            }
            PullStep::GiveUp(message) => return Err(message),
        }
    }
}

/// Blocking twin of [`pull_with_retry`] for tests that drive the `docker` /
/// `podman` CLI from a plain thread.
pub fn pull_with_retry_blocking<P, S>(
    image: &str,
    policy: &PullPolicy,
    mut pull: P,
    mut sleep: S,
) -> Result<(), String>
where
    P: FnMut() -> Result<(), String>,
    S: FnMut(Duration),
{
    let mut attempt = 1;
    loop {
        let error = match pull() {
            Ok(()) => return Ok(()),
            Err(error) => error,
        };
        match next_step(policy, image, attempt, &error) {
            PullStep::Retry(delay) => {
                eprintln!(
                    "pull {image} failed (attempt {attempt}/{}): {error}; retrying in {delay:?}",
                    policy.attempts
                );
                sleep(delay);
                attempt += 1;
            }
            PullStep::GiveUp(message) => return Err(message),
        }
    }
}

/// The message reported when every source in a mirror walk failed: the image,
/// each source tried in order and why it failed (#8809). One clear line per
/// registry, so a CI log names the registry error instead of a test timeout.
pub fn describe_mirror_failure(image: &str, failures: &[(String, String)]) -> String {
    let mut message = format!(
        "could not pull {image} from any of its {} source(s) — a registry-side failure, \
         not a code failure (crates/core/src/test_images.rs, LIBRARY_MIRRORS):",
        failures.len()
    );
    for (source, reason) in failures {
        message.push_str(&format!("\n  - {source}: {reason}"));
    }
    message
}

/// Pull `image` from the first of its [`pull_sources`] that works, retrying
/// each source per `policy` (see [`PullPolicy::per_source`]) and waiting with
/// `sleep`. Any failure of one source moves on to the next. `Ok` carries the
/// reference that was pulled — re-tag it as `image` when it differs; `Err`
/// carries [`describe_mirror_failure`]'s message.
pub async fn pull_from_mirrors<P, PF, S, SF>(
    image: &str,
    policy: &PullPolicy,
    mut pull: P,
    mut sleep: S,
) -> Result<String, String>
where
    P: FnMut(String) -> PF,
    PF: Future<Output = Result<(), String>>,
    S: FnMut(Duration) -> SF,
    SF: Future<Output = ()>,
{
    let mut failures = Vec::new();
    for source in pull_sources(image) {
        let attempt = pull_with_retry(&source, policy, || pull(source.clone()), &mut sleep).await;
        match attempt {
            Ok(()) => return Ok(source),
            Err(reason) => {
                eprintln!("pull {image}: source {source} failed, trying the next one: {reason}");
                failures.push((source, reason));
            }
        }
    }
    Err(describe_mirror_failure(image, &failures))
}

/// Blocking twin of [`pull_from_mirrors`] for tests that drive the `docker` /
/// `podman` CLI from a plain thread.
pub fn pull_from_mirrors_blocking<P, S>(
    image: &str,
    policy: &PullPolicy,
    mut pull: P,
    mut sleep: S,
) -> Result<String, String>
where
    P: FnMut(&str) -> Result<(), String>,
    S: FnMut(Duration),
{
    let mut failures = Vec::new();
    for source in pull_sources(image) {
        match pull_with_retry_blocking(&source, policy, || pull(&source), &mut sleep) {
            Ok(()) => return Ok(source),
            Err(reason) => {
                eprintln!("pull {image}: source {source} failed, trying the next one: {reason}");
                failures.push((source, reason));
            }
        }
    }
    Err(describe_mirror_failure(image, &failures))
}

/// Make sure `image` is present on the daemon behind `client`. When it is not,
/// pull it from the first working source of [`pull_sources`] (each retried per
/// [`PullPolicy::per_source`], each attempt capped at [`PULL_ATTEMPT_TIMEOUT`],
/// the whole walk at [`MIRROR_WALK_BUDGET`]) and tag a mirror's copy as `image`, so callers keep using `image`. `Err` is
/// the message to report (skip, or fail under `TERMIHUB_REQUIRE_DOCKER`).
#[cfg(feature = "docker")]
pub async fn ensure_image(client: &bollard::Docker, image: &str) -> Result<(), String> {
    use futures_util::StreamExt;

    if client.inspect_image(image).await.is_ok() {
        return Ok(());
    }
    let policy = PullPolicy::per_source();
    let walk = pull_from_mirrors(
        image,
        &policy,
        |source| async move {
            let pull = async {
                let mut stream = client.create_image(
                    Some(bollard::image::CreateImageOptions {
                        from_image: source.as_str(),
                        ..Default::default()
                    }),
                    None,
                    None,
                );
                while let Some(step) = stream.next().await {
                    step.map_err(|e| e.to_string())?;
                }
                Ok(())
            };
            tokio::time::timeout(PULL_ATTEMPT_TIMEOUT, pull)
                .await
                .map_err(|_| format!("pull timed out after {PULL_ATTEMPT_TIMEOUT:?}"))?
        },
        tokio::time::sleep,
    );
    let pulled = tokio::time::timeout(MIRROR_WALK_BUDGET, walk)
        .await
        .map_err(|_| {
            format!(
                "could not pull {image}: no source in {:?} delivered it within \
                 {MIRROR_WALK_BUDGET:?} — a registry-side failure, not a code failure \
                 (each source's error is logged above)",
                pull_sources(image)
            )
        })??;
    if pulled != image {
        let (repo, tag) = split_reference(image);
        client
            .tag_image(&pulled, Some(bollard::image::TagImageOptions { repo, tag }))
            .await
            .map_err(|e| format!("pulled {pulled} but could not tag it as {image}: {e}"))?;
    }
    client
        .inspect_image(image)
        .await
        .map(|_| ())
        .map_err(|e| format!("pulled {pulled} but the daemon cannot inspect {image}: {e}"))
}
