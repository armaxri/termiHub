use std::time::Duration;

use anyhow::Context;
use chrono::{DateTime, Utc};
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tracing::debug;

use super::update_develop::{
    evaluate_develop_release, parse_build_commit_time, select_channel, GitHubDevRelease,
    UpdateChannel, DEVELOP_RELEASE_API_URL,
};
use super::update_install::{
    install_route, live_context, route_summary, ReleasePageReason, UpdateInstallMethod,
};
use crate::connection::manager::ConnectionManager;
use crate::connection::settings::UpdateSettings;

const GITHUB_API_URL: &str = "https://api.github.com/repos/armaxri/termiHub/releases/latest";

/// Minimum interval between automatic update checks (1 hour).
const MIN_CHECK_INTERVAL_SECS: i64 = 3600;

/// Returns `true` when either Tauri is in dev mode or the CI dev-build flag is set.
///
/// Accepts both flags as parameters so the logic is testable without a Tauri runtime.
fn resolve_is_dev(tauri_is_dev: bool, ci_is_dev: bool) -> bool {
    tauri_is_dev || ci_is_dev
}

/// Returns `true` when this binary was compiled as a CI dev build.
///
/// Set by `TERMIHUB_DEV_BUILD=true` in the CI `dev-build.yml` workflow; `build.rs`
/// translates that into the `TERMIHUB_IS_DEV_BUILD` compile-time env var.
#[inline]
fn is_ci_dev_build() -> bool {
    env!("TERMIHUB_IS_DEV_BUILD") == "1"
}

/// The update channel of the running build.
pub(crate) fn build_channel() -> UpdateChannel {
    select_channel(
        tauri::is_dev(),
        is_ci_dev_build(),
        env!("TERMIHUB_BUILD_BRANCH"),
    )
}

/// Build-time information exposed to the frontend.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    /// Running version string, including `-dev` suffix for dev builds.
    pub version: String,
    /// Short git commit hash embedded at build time.
    pub git_hash: String,
    /// Whether this is a development (non-production) build.
    pub is_dev: bool,
    /// Git branch this binary was built from (e.g. `"main"`, `"develop"`, `"unknown"`).
    pub build_branch: String,
    /// Commit time of the build's git commit as an RFC 3339 UTC timestamp
    /// (e.g. `"2026-11-13T09:42:00Z"`), or `None` when the binary was built
    /// without git or the embedded value does not parse.
    pub build_commit_time: Option<String>,
}

/// Normalise the embedded build commit time to an RFC 3339 UTC string.
///
/// Returns `None` for an empty or unparseable value so the frontend can hide
/// the build date instead of rendering an invalid one.
pub fn normalize_build_commit_time(raw: &str) -> Option<String> {
    parse_build_commit_time(raw).map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

/// Return build-time info (version, git hash, dev flag, build branch) to the frontend.
#[tauri::command]
pub fn get_app_info(app_handle: AppHandle) -> AppInfo {
    let base = app_handle.package_info().version.to_string();
    let is_dev = resolve_is_dev(tauri::is_dev(), is_ci_dev_build());
    let version = if is_dev { format!("{base}-dev") } else { base };
    AppInfo {
        version,
        git_hash: env!("GIT_HASH").to_string(),
        is_dev,
        build_branch: env!("TERMIHUB_BUILD_BRANCH").to_string(),
        build_commit_time: normalize_build_commit_time(env!("TERMIHUB_BUILD_COMMIT_TIME")),
    }
}

/// What an update check did, stated explicitly so the frontend never has to
/// infer it from which fields are filled in (#5651).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum UpdateCheckOutcome {
    /// The release feed was read and the running build is current.
    UpToDate,
    /// The release feed was read and offers a newer build.
    UpdateAvailable,
    /// This build does not check for updates (`channel: none`); no feed was read.
    NotChecking,
    /// An automatic check was skipped because automatic checks are turned off.
    SkippedAutoOff,
    /// An automatic check was skipped because the last one was under an hour ago.
    SkippedRateLimited,
    /// The stable feed answered 404: no stable release is published yet (only
    /// prereleases, if any — #7233). An expected state, not a failure.
    NoStableRelease,
    /// The feed fetch or its evaluation failed; `failure_reason` says why.
    Failed,
}

/// Result returned to the frontend after an update check.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    /// Whether a newer version than the running one is available.
    pub available: bool,
    /// Latest version string from GitHub (e.g. `"0.2.0"`).
    pub latest_version: String,
    /// URL of the GitHub releases page for the latest release.
    pub release_url: String,
    /// Release notes (Markdown from the GitHub release body).
    pub release_notes: String,
    /// Whether the release is marked as a security update via `<!-- security -->`.
    pub is_security: bool,
    /// Release feed this check consulted (`stable`, `develop`, or `none` when
    /// this build does not check). Develop results put the newer build's short
    /// commit in `latest_version`.
    #[serde(default)]
    pub channel: UpdateChannel,
    /// Develop channel only: short commit of the newer develop build.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub build_commit: Option<String>,
    /// Develop channel only: RFC 3339 time the newer develop build was published.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub build_published_at: Option<String>,
    /// What this check did: read the feed, skipped it (and why), or failed.
    pub outcome: UpdateCheckOutcome,
    /// `Failed` only: a short, human-readable reason the check failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub failure_reason: Option<String>,
    /// How this machine installs the update (#5758): in place through the
    /// signed updater, or from the release page. Always sent; optional in the
    /// generated type so a missing value reads as the release page.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<UpdateInstallMethod>", optional))]
    pub install_method: UpdateInstallMethod,
    /// `releasePage` only: why the in-place update does not apply here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub release_page_reason: Option<ReleasePageReason>,
}

impl UpdateInfo {
    /// A "no update" result that did not consult any feed; `outcome` says why
    /// (a skip, a failure, or a build that does not check).
    fn feedless(
        running_version: String,
        channel: UpdateChannel,
        outcome: UpdateCheckOutcome,
    ) -> Self {
        Self {
            available: false,
            latest_version: running_version,
            release_url: String::new(),
            release_notes: String::new(),
            is_security: false,
            channel,
            build_commit: None,
            build_published_at: None,
            outcome,
            failure_reason: None,
            install_method: UpdateInstallMethod::ReleasePage,
            release_page_reason: None,
        }
    }

    /// A feed-less result for a check that failed with `reason`.
    fn failed(running_version: String, channel: UpdateChannel, reason: String) -> Self {
        Self {
            failure_reason: Some(reason),
            ..Self::feedless(running_version, channel, UpdateCheckOutcome::Failed)
        }
    }
}

/// The outcome for a check that read the feed.
pub(crate) fn checked_outcome(available: bool) -> UpdateCheckOutcome {
    if available {
        UpdateCheckOutcome::UpdateAvailable
    } else {
        UpdateCheckOutcome::UpToDate
    }
}

/// The release feed answered HTTP 404.
///
/// For the stable feed (`releases/latest`) this means no stable release is
/// published yet (#7233); [`stable_info_from_feed`] turns it into the
/// [`UpdateCheckOutcome::NoStableRelease`] outcome. Other feeds keep treating
/// it as a failure, with the same wording as any other HTTP error.
#[derive(Debug)]
struct ReleaseNotFound;

impl std::fmt::Display for ReleaseNotFound {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "GitHub API returned HTTP {}",
            reqwest::StatusCode::NOT_FOUND
        )
    }
}

impl std::error::Error for ReleaseNotFound {}

/// Subset of the GitHub Releases API response that we consume.
#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    prerelease: bool,
    body: Option<String>,
    html_url: String,
}

/// Parse a GitHub `tag_name` like `"v0.2.0"` or `"0.2.0"` into a `semver::Version`.
fn parse_tag(tag: &str) -> anyhow::Result<Version> {
    let stripped = tag.trim_start_matches('v');
    Version::parse(stripped).with_context(|| format!("Invalid version tag: {tag}"))
}

/// Network bounds of the update check (#7670).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CheckTimeouts {
    /// Bound on opening the connection.
    connect: Duration,
    /// Bound on the whole request, body included. The feed is a small JSON.
    total: Duration,
}

impl CheckTimeouts {
    /// The bounds the app uses.
    const DEFAULT: Self = Self {
        connect: Duration::from_secs(15),
        total: Duration::from_secs(30),
    };
}

/// The reason a timed-out update check reports (#7670).
const CHECK_TIMEOUT_REASON: &str = "The update server did not respond in time";

/// The HTTP client of the update check, bounded by `timeouts`: a silent server
/// fails the check instead of leaving it pending until the app quits (#7670).
fn check_client(running_version: &str, timeouts: CheckTimeouts) -> anyhow::Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(format!("termiHub/{running_version}"))
        .connect_timeout(timeouts.connect)
        .timeout(timeouts.total)
        .build()
        .context("Failed to build HTTP client")
}

/// GET a GitHub API URL and decode the JSON body.
///
/// Returns `Err` on network / HTTP / parse failures so callers can handle them
/// gracefully without panicking.
async fn fetch_github_json<T: serde::de::DeserializeOwned>(
    url: &str,
    running_version: &str,
) -> anyhow::Result<T> {
    // Test-bridge builds may rebase the URL onto the harness's loopback
    // fixture server (#5388); release builds always fetch `url` as given.
    #[cfg(feature = "test-bridge")]
    let rebased = crate::utils::test_bridge::rebase_url(url);
    #[cfg(feature = "test-bridge")]
    let url = rebased.as_deref().unwrap_or(url);

    let client = check_client(running_version, CheckTimeouts::DEFAULT)?;
    get_json(&client, url).await
}

/// `err` with `context`, or with [`CHECK_TIMEOUT_REASON`] when it timed out.
fn check_error(err: reqwest::Error, context: &'static str) -> anyhow::Error {
    let context = if err.is_timeout() {
        CHECK_TIMEOUT_REASON
    } else {
        context
    };
    anyhow::Error::new(err).context(context)
}

/// GET `url` with `client` and decode the JSON body.
async fn get_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
) -> anyhow::Result<T> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| check_error(e, "Failed to reach GitHub API"))?;

    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(anyhow::Error::new(ReleaseNotFound));
    }
    if !response.status().is_success() {
        let status = response.status();
        return Err(anyhow::anyhow!("GitHub API returned HTTP {status}"));
    }

    response
        .json()
        .await
        .map_err(|e| check_error(e, "Failed to parse GitHub API response"))
}

/// Compare a stable-channel release against `running_version` by semver.
fn evaluate_stable_release(
    release: GitHubRelease,
    running_version: &str,
) -> anyhow::Result<UpdateInfo> {
    // Skip pre-releases on the stable channel.
    if release.prerelease {
        let running = parse_tag(running_version)?;
        return Ok(UpdateInfo {
            release_url: release.html_url,
            ..UpdateInfo::feedless(
                running.to_string(),
                UpdateChannel::Stable,
                UpdateCheckOutcome::UpToDate,
            )
        });
    }

    let latest = parse_tag(&release.tag_name)?;
    let running = parse_tag(running_version)?;
    let available = latest > running;

    let body = release.body.unwrap_or_default();
    let is_security = is_security_release(&body);

    Ok(UpdateInfo {
        available,
        latest_version: latest.to_string(),
        release_url: release.html_url,
        release_notes: body,
        is_security,
        channel: UpdateChannel::Stable,
        build_commit: None,
        build_published_at: None,
        outcome: checked_outcome(available),
        failure_reason: None,
        install_method: UpdateInstallMethod::ReleasePage,
        release_page_reason: None,
    })
}

/// Fetch the latest stable release from GitHub and compare against `running_version`.
pub async fn fetch_update_info(running_version: &str) -> anyhow::Result<UpdateInfo> {
    let release = fetch_github_json::<GitHubRelease>(GITHUB_API_URL, running_version).await;
    stable_info_from_feed(release, running_version)
}

/// Evaluate the stable feed's answer.
///
/// A 404 from `releases/latest` means no stable release is published yet
/// (#7233): reported as [`UpdateCheckOutcome::NoStableRelease`], not as a
/// failure. Every other fetch error stays an error.
fn stable_info_from_feed(
    release: anyhow::Result<GitHubRelease>,
    running_version: &str,
) -> anyhow::Result<UpdateInfo> {
    match release {
        Ok(release) => evaluate_stable_release(release, running_version),
        Err(err) if err.is::<ReleaseNotFound>() => {
            debug!("Update check: no stable release is published yet");
            Ok(UpdateInfo::feedless(
                running_version.to_string(),
                UpdateChannel::Stable,
                UpdateCheckOutcome::NoStableRelease,
            ))
        }
        Err(err) => Err(err),
    }
}

/// Fetch the rolling develop pre-release and compare it against this build's
/// embedded commit hash and commit time (#5023).
async fn fetch_develop_update_info(running_version: &str) -> anyhow::Result<UpdateInfo> {
    let release: GitHubDevRelease =
        fetch_github_json(DEVELOP_RELEASE_API_URL, running_version).await?;
    let build_commit_time = parse_build_commit_time(env!("TERMIHUB_BUILD_COMMIT_TIME"));
    Ok(evaluate_develop_release(
        release,
        env!("GIT_HASH"),
        build_commit_time,
    ))
}

/// The self-update security marker the release pipeline emits
/// (`scripts/internal/emit-release-notes.mjs` exports the same string as
/// `SECURITY_MARKER`). Keep in sync.
const SECURITY_MARKER: &str = "<!-- security -->";

/// Whether a release body carries the pipeline-emitted security marker.
///
/// The marker only counts when it is anchored: either at the very start of the
/// body (after an optional BOM and leading whitespace) or alone on its own line,
/// which is how `emit-release-notes.mjs` emits it. A marker quoted inline in
/// release-note prose (e.g. a changelog entry describing the feature) does NOT
/// make a release a security release (#4389). CRLF line endings are tolerated.
///
/// Mirrors `isSecurityMarked` in `scripts/internal/emit-release-notes.mjs`; both
/// are pinned by the shared cases in
/// `scripts/internal/security-marker-cases.json`.
fn is_security_release(body: &str) -> bool {
    // JS `trim()` also strips U+FEFF; match it so both sides agree on a BOM.
    let is_space = |c: char| c.is_whitespace() || c == '\u{feff}';
    if body
        .trim_start_matches(is_space)
        .starts_with(SECURITY_MARKER)
    {
        return true;
    }
    body.lines()
        .any(|line| line.trim_matches(is_space) == SECURITY_MARKER)
}

/// Return the current UTC time as an ISO 8601 string.
fn now_iso8601() -> String {
    Utc::now().to_rfc3339()
}

/// Parse an ISO 8601 timestamp; returns `None` on failure.
fn parse_timestamp(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
}

/// Check whether a check is needed given the last check timestamp and rate-limit interval.
///
/// Returns `true` if a check should proceed, `false` if it was too recent.
fn should_check(last_check_time: &Option<String>, force: bool) -> bool {
    if force {
        return true;
    }
    let Some(ts) = last_check_time.as_deref().and_then(parse_timestamp) else {
        return true;
    };
    let elapsed = Utc::now().signed_duration_since(ts).num_seconds();
    elapsed >= MIN_CHECK_INTERVAL_SECS
}

/// Whether a check may run: a forced ("Check Now") check always may, an
/// automatic one only while `updates.autoCheck` is on.
fn automatic_check_allowed(auto_check: bool, force: bool) -> bool {
    force || auto_check
}

/// Decide whether a check runs at all.
///
/// Returns the feed-less result to hand back when the check is skipped (a
/// build that does not check, automatic checks off, or the 1-hour rate limit),
/// or `None` when the feed should be read.
fn skip_check(
    channel: UpdateChannel,
    running_version: &str,
    update_settings: &UpdateSettings,
    force: bool,
) -> Option<UpdateInfo> {
    let outcome = if channel == UpdateChannel::None {
        debug!("Update check skipped — this build does not check for updates");
        UpdateCheckOutcome::NotChecking
    } else if !automatic_check_allowed(update_settings.auto_check, force) {
        // The frontend schedules its startup check before settings load, so the
        // backend is what honours "check automatically: off" (#5388).
        debug!("Update check skipped — automatic checks are turned off");
        UpdateCheckOutcome::SkippedAutoOff
    } else if !should_check(&update_settings.last_check_time, force) {
        debug!("Update check skipped — last check was less than 1 hour ago");
        UpdateCheckOutcome::SkippedRateLimited
    } else {
        return None;
    };
    Some(UpdateInfo::feedless(
        running_version.to_string(),
        channel,
        outcome,
    ))
}

/// Turn the result of reading the feed into the frontend's `UpdateInfo`.
///
/// A fetch or evaluation error becomes an explicit `Failed` outcome carrying
/// the reason, so a failed automatic check is never mistaken for a skip (#5651).
fn finish_check(
    result: anyhow::Result<UpdateInfo>,
    running_version: &str,
    channel: UpdateChannel,
) -> UpdateInfo {
    match result {
        Ok(info) => {
            debug!(
                "Update check complete: available={}, latest={}",
                info.available, info.latest_version
            );
            info
        }
        Err(err) => {
            tracing::warn!("Update check failed: {err:#}");
            UpdateInfo::failed(running_version.to_string(), channel, format!("{err:#}"))
        }
    }
}

/// Run one update check: skip it, or read the feed through `fetch`.
///
/// `fetch` is the feed-read seam (the real GitHub fetch in the command, a stub in
/// tests). `record_check` runs after every feed read, success or failure, so the
/// caller can persist `last_check_time` and avoid hammering the API.
async fn run_update_check<F, Fut>(
    channel: UpdateChannel,
    running_version: &str,
    update_settings: &UpdateSettings,
    force: bool,
    fetch: F,
    record_check: impl FnOnce(),
) -> UpdateInfo
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<UpdateInfo>>,
{
    if let Some(skipped) = skip_check(channel, running_version, update_settings, force) {
        return skipped;
    }
    let result = fetch().await;
    record_check();
    finish_check(result, running_version, channel)
}

/// Check for a termiHub update.
///
/// * `force` — skip the auto-check setting and the 1-hour rate limit (used by
///   the "Check Now" button).
///
/// The result's `outcome` states what happened: the feed was read (up to date
/// or update available), the check was skipped (and why), or it failed — a
/// network or API error is reported as `Failed` with a reason rather than as a
/// hard error, so a background check never surfaces an error dialog.
#[tauri::command]
pub async fn check_for_updates(
    force: bool,
    app_handle: AppHandle,
    manager: State<'_, ConnectionManager>,
) -> Result<UpdateInfo, String> {
    let base_version = app_handle.package_info().version.to_string();
    let is_dev = resolve_is_dev(tauri::is_dev(), is_ci_dev_build());
    let running_version = if is_dev {
        format!("{base_version}-dev")
    } else {
        base_version
    };
    let channel = build_channel();
    debug!("Checking for updates (running={running_version}, channel={channel:?}, force={force})");

    let update_settings = manager.get_settings().updates;
    let info = run_update_check(
        channel,
        &running_version,
        &update_settings,
        force,
        || async {
            match channel {
                UpdateChannel::Develop => fetch_develop_update_info(&running_version).await,
                _ => fetch_update_info(&running_version).await,
            }
        },
        || {
            // Persist last_check_time, even on failure to avoid hammering the API.
            if let Err(save_err) = update_update_settings(&app_handle, |updates| {
                updates.last_check_time = Some(now_iso8601());
            }) {
                tracing::warn!("Failed to persist update check timestamp: {save_err}");
            }
        },
    )
    .await;
    let (install_method, release_page_reason) =
        route_summary(&install_route(&live_context(&app_handle, channel)));
    Ok(UpdateInfo {
        install_method,
        release_page_reason,
        ..info
    })
}

/// Change the update settings in one atomic step and reflect the result into
/// the settings region (#7320).
///
/// These commands used to read the settings, edit them and save them back with
/// no lock in between and no fold: a concurrent writer's field was overwritten
/// with an older copy, and the frontend — whose view never received the change —
/// saved it away again unless it re-read the settings itself.
fn update_update_settings<R: tauri::Runtime>(
    app: &AppHandle<R>,
    update: impl FnOnce(&mut UpdateSettings),
) -> Result<(), String> {
    let saved = crate::commands::connection::update_settings_and_fold(app, |settings| {
        update(&mut settings.updates);
        Ok::<(), std::convert::Infallible>(())
    });
    match saved {
        Some(Ok(())) => Ok(()),
        Some(Err(e)) => Err(e.to_string()),
        None => Err("settings are not available".to_string()),
    }
}

/// Persist the user's choice to skip a specific version.
#[tauri::command]
pub fn skip_update_version(version: String, app_handle: AppHandle) -> Result<(), String> {
    update_update_settings(&app_handle, |updates| {
        updates.skipped_version = Some(version);
    })
}

/// Clear any previously skipped version (user wants to be reminded again).
#[tauri::command]
pub fn clear_skipped_version(app_handle: AppHandle) -> Result<(), String> {
    update_update_settings(&app_handle, |updates| updates.skipped_version = None)
}

/// Persist the auto-check preference.
#[tauri::command]
pub fn set_update_auto_check(enabled: bool, app_handle: AppHandle) -> Result<(), String> {
    update_update_settings(&app_handle, |updates| updates.auto_check = enabled)
}

// ─── Tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    // ── resolve_is_dev ────────────────────────────────────────────────────────

    #[test]
    fn resolve_is_dev_tauri_dev_mode() {
        assert!(resolve_is_dev(true, false));
    }

    #[test]
    fn resolve_is_dev_ci_build_flag() {
        // CI dev builds set TERMIHUB_DEV_BUILD=true at compile time; simulate that here.
        assert!(resolve_is_dev(false, true));
    }

    #[test]
    fn resolve_is_dev_both_flags_set() {
        assert!(resolve_is_dev(true, true));
    }

    #[test]
    fn resolve_is_dev_release_build() {
        // Neither tauri dev mode nor CI dev flag → this is a release build.
        assert!(!resolve_is_dev(false, false));
    }

    // ── parse_tag ─────────────────────────────────────────────────────────────

    #[test]
    fn parse_tag_with_v_prefix() {
        let v = parse_tag("v0.2.0").unwrap();
        assert_eq!(v, Version::new(0, 2, 0));
    }

    #[test]
    fn parse_tag_without_v_prefix() {
        let v = parse_tag("1.0.3").unwrap();
        assert_eq!(v, Version::new(1, 0, 3));
    }

    #[test]
    fn parse_tag_invalid_returns_error() {
        assert!(parse_tag("not-a-version").is_err());
    }

    // ── should_check ──────────────────────────────────────────────────────────

    #[test]
    fn automatic_check_honours_auto_check_off() {
        assert!(automatic_check_allowed(true, false));
        assert!(!automatic_check_allowed(false, false));
        assert!(
            automatic_check_allowed(false, true),
            "Check Now ignores the setting"
        );
        assert!(automatic_check_allowed(true, true));
    }

    #[test]
    fn should_check_with_no_previous_check() {
        assert!(should_check(&None, false));
    }

    #[test]
    fn should_check_force_overrides_rate_limit() {
        let recent = now_iso8601();
        assert!(should_check(&Some(recent), true));
    }

    #[test]
    fn should_check_respects_rate_limit_within_one_hour() {
        let recent = now_iso8601();
        // Just stored — less than 1 hour ago
        assert!(!should_check(&Some(recent), false));
    }

    #[test]
    fn should_check_allows_check_after_one_hour() {
        let old_ts =
            (Utc::now() - chrono::Duration::seconds(MIN_CHECK_INTERVAL_SECS + 60)).to_rfc3339();
        assert!(should_check(&Some(old_ts), false));
    }

    #[test]
    fn should_check_treats_invalid_timestamp_as_no_previous_check() {
        assert!(should_check(&Some("not-a-timestamp".to_string()), false));
    }

    // ── build commit time (#5652) ─────────────────────────────────────────────

    #[test]
    fn build_commit_time_is_normalised_to_utc() {
        assert_eq!(
            normalize_build_commit_time("2026-11-13T10:42:07+01:00\n").as_deref(),
            Some("2026-11-13T09:42:07Z")
        );
    }

    #[test]
    fn missing_or_malformed_build_commit_time_is_none() {
        assert!(normalize_build_commit_time("").is_none());
        assert!(normalize_build_commit_time("2026-11-13").is_none());
        assert!(normalize_build_commit_time("not a date").is_none());
    }

    #[test]
    fn app_info_serialises_build_commit_time_as_camel_case() {
        let info = AppInfo {
            version: "0.1.0".into(),
            git_hash: "abc1234".into(),
            is_dev: false,
            build_branch: "main".into(),
            build_commit_time: None,
        };
        let json = serde_json::to_value(&info).unwrap();
        assert!(json["buildCommitTime"].is_null());
    }

    // ── fetch_update_info (mock) ──────────────────────────────────────────────

    fn make_release_json(tag: &str, prerelease: bool, body: &str) -> String {
        serde_json::json!({
            "tag_name": tag,
            "prerelease": prerelease,
            "body": body,
            "html_url": "https://github.com/armaxri/termiHub/releases/tag/v0.2.0"
        })
        .to_string()
    }

    /// Parse mock JSON into a GitHubRelease and run the stable-channel logic.
    fn detect_from_json(running: &str, json: &str) -> UpdateInfo {
        let release: GitHubRelease = serde_json::from_str(json).unwrap();
        evaluate_stable_release(release, running).unwrap()
    }

    #[test]
    fn stable_channel_result_is_tagged_stable() {
        let info = detect_from_json("0.1.0", &make_release_json("v0.2.0", false, "x"));
        assert_eq!(info.channel, UpdateChannel::Stable);
        assert!(info.build_commit.is_none());
        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["channel"], "stable");
        assert!(json.get("buildCommit").is_none());
    }

    #[test]
    fn stable_channel_ignores_prerelease() {
        let info = detect_from_json("0.1.0", &make_release_json("v0.9.0", true, "x"));
        assert!(!info.available);
        assert_eq!(info.latest_version, "0.1.0");
    }

    #[test]
    fn detects_newer_version_as_available() {
        let json = make_release_json("v0.2.0", false, "New features");
        let info = detect_from_json("0.1.0", &json);
        assert!(info.available);
        assert_eq!(info.latest_version, "0.2.0");
        assert!(!info.is_security);
    }

    #[test]
    fn running_same_version_is_up_to_date() {
        let json = make_release_json("v0.1.0", false, "Nothing new");
        let info = detect_from_json("0.1.0", &json);
        assert!(!info.available);
    }

    #[test]
    fn running_newer_than_release_is_up_to_date() {
        let json = make_release_json("v0.1.0", false, "Old release");
        let info = detect_from_json("0.2.0", &json);
        assert!(!info.available);
    }

    #[test]
    fn detects_security_marker_in_release_body() {
        let json = make_release_json("v0.1.1", false, "<!-- security -->\nFixes CVE-2026-0001");
        let info = detect_from_json("0.1.0", &json);
        assert!(info.available);
        assert!(info.is_security);
    }

    #[test]
    fn inline_quoted_marker_is_not_a_security_release() {
        // The CHANGELOG update-checker entry quotes the marker in prose (#4389).
        let body = "### Added\n\n- Update checker: Security releases (marked \
                    `<!-- security -->` in the release notes) show a red dot.";
        let info = detect_from_json("0.1.0", &make_release_json("v0.2.0", false, body));
        assert!(info.available);
        assert!(!info.is_security);
    }

    #[test]
    fn pipeline_emitted_marker_is_a_security_release() {
        // Exactly what emit-release-notes.mjs prepends.
        let body = "<!-- security -->\n\n### Security\n\n- patched a CVE";
        let info = detect_from_json("0.1.0", &make_release_json("v0.1.1", false, body));
        assert!(info.is_security);
    }

    #[test]
    fn security_marker_tolerates_crlf_and_bom() {
        assert!(is_security_release(
            "<!-- security -->\r\n\r\n### Security\r\n"
        ));
        assert!(is_security_release("\u{feff}<!-- security -->\n\nnotes"));
        assert!(is_security_release(
            "### Security\r\n<!-- security -->\r\nmore"
        ));
        assert!(!is_security_release("- see `<!-- security -->` docs\r\n"));
    }

    /// One case of the contract shared with emit-release-notes.test.mjs.
    #[derive(Deserialize)]
    struct MarkerCase {
        name: String,
        body: String,
        marked: bool,
    }

    #[test]
    fn security_marker_matches_shared_contract_cases() {
        let raw = include_str!("../../../../scripts/internal/security-marker-cases.json");
        let cases: Vec<MarkerCase> = serde_json::from_str(raw).unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            assert_eq!(
                is_security_release(&case.body),
                case.marked,
                "shared marker case {:?}",
                case.name
            );
        }
    }

    #[test]
    fn no_security_marker_means_regular_update() {
        let json = make_release_json("v0.2.0", false, "New feature release");
        let info = detect_from_json("0.1.0", &json);
        assert!(!info.is_security);
    }

    #[test]
    fn patch_release_detected_as_available() {
        let json = make_release_json("v0.1.1", false, "Bug fixes");
        let info = detect_from_json("0.1.0", &json);
        assert!(info.available);
        assert_eq!(info.latest_version, "0.1.1");
    }

    #[test]
    fn major_version_bump_detected() {
        let json = make_release_json("v2.0.0", false, "Breaking changes");
        let info = detect_from_json("1.9.9", &json);
        assert!(info.available);
        assert_eq!(info.latest_version, "2.0.0");
    }

    // ── dev build version comparison ──────────────────────────────────────────

    /// The release `v0.1.0` is semver-greater than the pre-release `0.1.0-dev`,
    /// so a dev build should be offered an update to the matching release.
    #[test]
    fn dev_build_offered_matching_release_as_update() {
        let json = make_release_json("v0.1.0", false, "First stable release");
        let info = detect_from_json("0.1.0-dev", &json);
        assert!(info.available);
        assert_eq!(info.latest_version, "0.1.0");
    }

    /// A dev build running ahead of any release should not be offered a downgrade.
    #[test]
    fn dev_build_ahead_of_release_is_up_to_date() {
        let json = make_release_json("v0.1.0", false, "Old release");
        let info = detect_from_json("0.2.0-dev", &json);
        assert!(!info.available);
    }

    /// A dev build is offered a newer release when one exists.
    #[test]
    fn dev_build_offered_newer_release() {
        let json = make_release_json("v0.2.0", false, "New release");
        let info = detect_from_json("0.1.0-dev", &json);
        assert!(info.available);
        assert_eq!(info.latest_version, "0.2.0");
    }

    /// The `-dev` suffix is valid semver pre-release syntax and parses correctly.
    #[test]
    fn parse_tag_dev_suffix() {
        let v = parse_tag("0.1.0-dev").unwrap();
        assert_eq!(v.major, 0);
        assert_eq!(v.minor, 1);
        assert_eq!(v.patch, 0);
        assert!(!v.pre.is_empty());
    }

    // ── run_update_check: one explicit outcome per path (#5651) ─────────────

    fn settings(auto_check: bool, last_check_time: Option<String>) -> UpdateSettings {
        UpdateSettings {
            auto_check,
            last_check_time,
            skipped_version: None,
        }
    }

    /// Run a check with a stub feed; returns the result, whether the feed was
    /// read, and whether the check was recorded (last_check_time persisted).
    fn run_with_feed(
        channel: UpdateChannel,
        update_settings: &UpdateSettings,
        force: bool,
        feed: anyhow::Result<UpdateInfo>,
    ) -> (UpdateInfo, bool, bool) {
        let mut fetched = false;
        let mut recorded = false;
        let info = tauri::async_runtime::block_on(run_update_check(
            channel,
            "0.1.0",
            update_settings,
            force,
            || {
                fetched = true;
                async move { feed }
            },
            || recorded = true,
        ));
        (info, fetched, recorded)
    }

    fn feed_release(tag: &str) -> anyhow::Result<UpdateInfo> {
        let release: GitHubRelease =
            serde_json::from_str(&make_release_json(tag, false, "notes")).unwrap();
        evaluate_stable_release(release, "0.1.0")
    }

    #[test]
    fn outcome_up_to_date_when_the_feed_has_nothing_newer() {
        let (info, fetched, recorded) = run_with_feed(
            UpdateChannel::Stable,
            &settings(true, None),
            false,
            feed_release("v0.1.0"),
        );
        assert!(fetched && recorded);
        assert_eq!(info.outcome, UpdateCheckOutcome::UpToDate);
        assert!(!info.available);
        assert!(info.failure_reason.is_none());
    }

    #[test]
    fn outcome_update_available_when_the_feed_is_newer() {
        let (info, fetched, recorded) = run_with_feed(
            UpdateChannel::Stable,
            &settings(true, None),
            true,
            feed_release("v0.2.0"),
        );
        assert!(fetched && recorded);
        assert_eq!(info.outcome, UpdateCheckOutcome::UpdateAvailable);
        assert!(info.available);
    }

    #[test]
    fn outcome_not_checking_for_a_build_without_a_channel() {
        let (info, fetched, recorded) = run_with_feed(
            UpdateChannel::None,
            &settings(true, None),
            true,
            feed_release("v0.2.0"),
        );
        assert!(!fetched && !recorded);
        assert_eq!(info.outcome, UpdateCheckOutcome::NotChecking);
        assert_eq!(info.channel, UpdateChannel::None);
        assert!(!info.available);
    }

    #[test]
    fn outcome_skipped_auto_off_for_an_automatic_check() {
        let (info, fetched, recorded) = run_with_feed(
            UpdateChannel::Stable,
            &settings(false, None),
            false,
            feed_release("v0.2.0"),
        );
        assert!(!fetched && !recorded);
        assert_eq!(info.outcome, UpdateCheckOutcome::SkippedAutoOff);
        assert!(!info.available);
    }

    #[test]
    fn forced_check_reads_the_feed_even_with_auto_check_off() {
        let (info, fetched, _) = run_with_feed(
            UpdateChannel::Stable,
            &settings(false, Some(now_iso8601())),
            true,
            feed_release("v0.1.0"),
        );
        assert!(fetched);
        assert_eq!(info.outcome, UpdateCheckOutcome::UpToDate);
    }

    #[test]
    fn outcome_skipped_rate_limited_within_the_hour() {
        let (info, fetched, recorded) = run_with_feed(
            UpdateChannel::Develop,
            &settings(true, Some(now_iso8601())),
            false,
            feed_release("v0.2.0"),
        );
        assert!(!fetched && !recorded);
        assert_eq!(info.outcome, UpdateCheckOutcome::SkippedRateLimited);
        assert_eq!(info.channel, UpdateChannel::Develop);
    }

    #[test]
    fn outcome_failed_with_reason_when_the_feed_fetch_fails() {
        for force in [false, true] {
            let (info, fetched, recorded) = run_with_feed(
                UpdateChannel::Stable,
                &settings(true, None),
                force,
                Err(anyhow::anyhow!("GitHub API returned HTTP 503")),
            );
            // A failed fetch still stamps last_check_time to avoid hammering the API.
            assert!(fetched && recorded);
            assert_eq!(info.outcome, UpdateCheckOutcome::Failed);
            assert!(!info.available);
            assert_eq!(
                info.failure_reason.as_deref(),
                Some("GitHub API returned HTTP 503")
            );
        }
    }

    #[test]
    fn outcome_failed_when_the_feed_cannot_be_evaluated() {
        let (info, _, _) = run_with_feed(
            UpdateChannel::Stable,
            &settings(true, None),
            true,
            feed_release("not-a-version"),
        );
        assert_eq!(info.outcome, UpdateCheckOutcome::Failed);
        assert!(info
            .failure_reason
            .as_deref()
            .is_some_and(|r| r.contains("not-a-version")));
    }

    #[test]
    fn stable_feed_404_is_no_stable_release_not_a_failure() {
        // #7233: `releases/latest` 404s while only prereleases are published.
        let info = stable_info_from_feed(Err(anyhow::Error::new(ReleaseNotFound)), "0.1.0")
            .expect("a 404 is not a failure");
        assert_eq!(info.outcome, UpdateCheckOutcome::NoStableRelease);
        assert!(!info.available);
        assert_eq!(info.channel, UpdateChannel::Stable);
        assert_eq!(info.latest_version, "0.1.0");
        assert_eq!(info.failure_reason, None);
    }

    #[test]
    fn stable_feed_404_survives_added_context() {
        let err = anyhow::Error::new(ReleaseNotFound).context("while checking");
        let info = stable_info_from_feed(Err(err), "0.1.0").unwrap();
        assert_eq!(info.outcome, UpdateCheckOutcome::NoStableRelease);
    }

    #[test]
    fn stable_feed_other_errors_stay_failures() {
        let result = stable_info_from_feed(
            Err(anyhow::anyhow!("GitHub API returned HTTP 503")),
            "0.1.0",
        );
        let info = finish_check(result, "0.1.0", UpdateChannel::Stable);
        assert_eq!(info.outcome, UpdateCheckOutcome::Failed);
        assert_eq!(
            info.failure_reason.as_deref(),
            Some("GitHub API returned HTTP 503")
        );
    }

    #[test]
    fn no_stable_release_reaches_the_frontend_through_a_forced_check() {
        let info = finish_check(
            stable_info_from_feed(Err(anyhow::Error::new(ReleaseNotFound)), "0.1.0"),
            "0.1.0",
            UpdateChannel::Stable,
        );
        assert_eq!(info.outcome, UpdateCheckOutcome::NoStableRelease);
        assert_eq!(info.failure_reason, None);
    }

    #[test]
    fn a_404_on_another_feed_still_reads_as_an_http_error() {
        // The develop feed keeps treating a 404 as a failure, worded like any
        // other HTTP error.
        let info = finish_check(
            Err(anyhow::Error::new(ReleaseNotFound)),
            "0.1.0",
            UpdateChannel::Develop,
        );
        assert_eq!(info.outcome, UpdateCheckOutcome::Failed);
        assert_eq!(
            info.failure_reason.as_deref(),
            Some("GitHub API returned HTTP 404 Not Found")
        );
    }

    #[test]
    fn no_stable_release_serialises_as_camel_case() {
        assert_eq!(
            serde_json::to_string(&UpdateCheckOutcome::NoStableRelease).unwrap(),
            "\"noStableRelease\""
        );
    }

    #[test]
    fn outcome_serialises_as_camel_case() {
        let info = UpdateInfo::failed("0.1.0".into(), UpdateChannel::Stable, "boom".into());
        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["outcome"], "failed");
        assert_eq!(json["failureReason"], "boom");
        let skipped = UpdateInfo::feedless(
            "0.1.0".into(),
            UpdateChannel::Stable,
            UpdateCheckOutcome::SkippedRateLimited,
        );
        let json = serde_json::to_value(&skipped).unwrap();
        assert_eq!(json["outcome"], "skippedRateLimited");
        assert!(json.get("failureReason").is_none());
    }

    // ── network bounds (#7670) ───────────────────────────────────────────────

    /// Short bounds so the stall tests settle in about a second.
    const TEST_TIMEOUTS: CheckTimeouts = CheckTimeouts {
        connect: Duration::from_secs(2),
        total: Duration::from_millis(800),
    };

    /// A guard far past the test bounds: the check must settle well within it.
    const GUARD: Duration = Duration::from_secs(10);

    #[tokio::test]
    async fn check_times_out_on_a_server_that_accepts_and_goes_silent() {
        use crate::commands::test_http_server::{Route, TestServer};
        let server = TestServer::start(vec![("/releases/latest", Route::Stall)]).await;
        let client = check_client("0.1.0", TEST_TIMEOUTS).unwrap();
        let started = std::time::Instant::now();
        let result = tokio::time::timeout(
            GUARD,
            get_json::<GitHubRelease>(&client, &server.url("/releases/latest")),
        )
        .await
        .expect("the update check must not hang on a silent server");
        let err = result.expect_err("a silent server is a failed check");
        assert!(started.elapsed() < Duration::from_secs(5));
        let text = format!("{err:#}");
        assert!(
            text.contains("did not respond in time"),
            "the reason names the timeout: {text}"
        );
    }

    #[tokio::test]
    async fn check_times_out_when_the_body_stalls() {
        use crate::commands::test_http_server::{Route, TestServer};
        let body = br#"{"tag_name":"v9.9.9","prerelease":false,"body":"","html_url":"x"}"#;
        let server = TestServer::start(vec![(
            "/releases/latest",
            Route::Dribble {
                body: body.to_vec(),
                interval: Duration::from_millis(1),
                stall_after: Some(5),
            },
        )])
        .await;
        let client = check_client("0.1.0", TEST_TIMEOUTS).unwrap();
        let result = tokio::time::timeout(
            GUARD,
            get_json::<GitHubRelease>(&client, &server.url("/releases/latest")),
        )
        .await
        .expect("the update check must not hang on a stalled body");
        let text = format!(
            "{:#}",
            result.expect_err("a stalled body is a failed check")
        );
        assert!(text.contains("did not respond in time"), "{text}");
    }

    #[test]
    fn default_check_bounds_match_the_small_feed() {
        assert_eq!(CheckTimeouts::DEFAULT.connect, Duration::from_secs(15));
        assert_eq!(CheckTimeouts::DEFAULT.total, Duration::from_secs(30));
    }
}
