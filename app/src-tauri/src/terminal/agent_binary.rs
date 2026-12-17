//! Agent binary resolution: cache → bundled → download.
//!
//! When the desktop needs to deploy the agent to a remote host, this module
//! figures out where to get the binary from:
//!
//! 1. **Local cache** — `~/.cache/termihub/agent-binaries/<channel>/<version>/<asset>`,
//!    where `<channel>` is `release` for release builds and the dev download tag
//!    (`dev-develop-latest` / `dev-latest`) for dev builds, so a dev and a
//!    release desktop on one machine never share an entry (#7666)
//! 2. **Bundled resource** — shipped inside the Tauri app bundle
//! 3. **GitHub Releases download** — fetched on demand and cached locally
//!
//! Every resolution is verified before it is handed to a deploy path:
//!
//! - **SHA-256 checksum** against the `.sha256` sidecar;
//! - **Ed25519 signature** against the `.sig` sidecar and the keys this build's
//!   channel trusts (#3330, #7666): a release desktop trusts only the release
//!   key (`crates/agent/keys/update-signing.pub.pem`); a dev desktop also trusts
//!   the dev key (`update-signing-dev.pub.pem`), using
//!   the same `termihub_core::agent_update_signature` code the agent gates its
//!   own self-updates on.
//!
//! Release builds fail closed on both (missing, malformed or non-verifying
//! sidecars, and the placeholder key, all reject). Dev/branch builds stay
//! relaxed: a missing sidecar is tolerated with a warning, but a present one must
//! still verify. Because verification happens at resolution, it covers every
//! deploy path — the immediate shutdown + install over SSH, the Windows fallback,
//! and the coordinated push.
//!
//! `<asset>` is the published release-asset file name from the shared scheme in
//! [`termihub_core::agent_release_asset`] (`termihub-agent-<suffix>`, plus `.exe`
//! for Windows), the same names the agent's self-updater and the release
//! workflows use (#4302).

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
pub use termihub_core::agent_release_asset::is_windows_os;
use termihub_core::agent_release_asset::{agent_asset_suffix, agent_release_asset_name};
// The `.sha256` sidecar gate, shared with the agent's self-updater (#4365).
use termihub_core::agent_update_checksum::{
    checksum_sidecar_path, file_sha256_hex, parse_sha256_sidecar, verify_file_checksum,
    CHECKSUM_EXT,
};
use termihub_core::agent_update_signature::{
    signature_sidecar_path, SignaturePolicy, SignatureVerdict, SigningChannel, SIGNATURE_EXT,
};
use tracing::{debug, info, warn};

use crate::utils::download::download_to_file;
use crate::utils::fs::is_nonempty_file;

/// GitHub repository for release downloads.
const GITHUB_REPO: &str = "armaxri/termiHub";

/// Map a remote OS string and architecture string to the artifact suffix we use.
///
/// The OS string may come from `uname -s` (Linux, macOS, or a MinGW/MSYS/Cygwin
/// shell on Windows) or from Windows environment probing (`%OS%` → `Windows_NT`).
/// The architecture string may come from `uname -m` (e.g. `"x86_64"`) or from
/// `%PROCESSOR_ARCHITECTURE%` (e.g. `"AMD64"`).
///
/// Delegates to the shared [`agent_asset_suffix`] so the deployer and the
/// agent's self-updater can never drift apart (#4302).
///
/// Returns `None` for unsupported OS/architecture combinations.
pub fn artifact_name_for_os_arch(uname_os: &str, uname_arch: &str) -> Option<&'static str> {
    agent_asset_suffix(uname_os, uname_arch)
}

/// Return the cache directory for agent binaries.
///
/// Installed mode: `termihub/agent-binaries/` under the platform cache
/// directory (`dirs::cache_dir()`, e.g. `~/.cache` on Linux). Portable mode:
/// `data/cache/agent-binaries/` in the portable folder (#5764), see
/// [`crate::utils::app_dirs::agent_binary_cache_dir`].
pub fn cache_dir() -> PathBuf {
    let mode = crate::utils::portable::detect_app_mode()
        .unwrap_or(crate::utils::portable::AppMode::Installed);
    crate::utils::app_dirs::agent_binary_cache_dir(&mode, dirs::cache_dir())
}

/// Return the expected path for a cached binary of a given version and arch,
/// under this build's cache channel ([`cache_channel`]).
pub fn cached_binary_path(version: &str, arch_suffix: &str) -> PathBuf {
    let channel = cache_channel(is_dev_build(version), env!("TERMIHUB_BUILD_BRANCH"));
    channel_cache_path(&cache_dir(), &channel, version, arch_suffix)
}

/// The cache channel directory of a build (#7666): `release` for release
/// builds, and the dev download tag (`dev-develop-latest` / `dev-latest`) for
/// dev builds. Keying the cache by channel keeps a dev desktop's downloads from
/// ever being a release desktop's cache hit on the same machine. Branch builds
/// use their own `branch-<name>` keys ([`resolve_branch_build_binary`]).
fn cache_channel(is_dev: bool, branch: &str) -> String {
    if is_dev {
        dev_download_tag(branch).to_string()
    } else {
        "release".to_string()
    }
}

/// `<root>/<channel>/<version>/<asset>`.
fn channel_cache_path(root: &Path, channel: &str, version: &str, arch_suffix: &str) -> PathBuf {
    root.join(channel)
        .join(version)
        .join(agent_release_asset_name(arch_suffix))
}

/// Return the expected path of a bundled binary inside a resource directory.
fn bundled_binary_path(resource_dir: &Path, arch_suffix: &str) -> PathBuf {
    resource_dir.join(agent_release_asset_name(arch_suffix))
}

/// Look for a bundled binary in the Tauri resource directory.
///
/// The binary is expected at `resources/<asset>` inside the app bundle, where
/// `<asset>` is the published release-asset name for `arch_suffix`.
pub fn find_bundled_binary(app_handle: &tauri::AppHandle, arch_suffix: &str) -> Option<PathBuf> {
    use tauri::Manager;

    let resource_dir = app_handle.path().resource_dir().ok()?;
    let path = bundled_binary_path(&resource_dir, arch_suffix);

    if path.is_file() {
        debug!("Found bundled agent binary: {}", path.display());
        Some(path)
    } else {
        debug!("No bundled agent binary at {}", path.display());
        None
    }
}

/// Sanitize a git branch name for use as a GitHub release tag component.
///
/// Replaces any character that is not alphanumeric or `-` with `-`, then
/// collapses consecutive dashes and strips leading/trailing dashes.
pub fn sanitize_branch_name(branch: &str) -> String {
    let sanitized: String = branch
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    sanitized
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

/// Build the full GitHub Releases download URL for an agent built from a specific branch.
///
/// Branch release tags follow the pattern `agent-branch-{sanitized-branch}`.
pub fn compute_branch_build_url(branch: &str, arch_suffix: &str) -> String {
    let tag = format!("agent-branch-{}", sanitize_branch_name(branch));
    format!(
        "https://github.com/{GITHUB_REPO}/releases/download/{tag}/{}",
        agent_release_asset_name(arch_suffix)
    )
}

/// Lowercase-hex SHA-256 of an in-memory byte slice. The coordinated update
/// path hashes exactly the bytes it uploads to the agent, so it can send the
/// agent the `expectedSha256` to re-verify the staged binary against before the
/// swap. Shared core primitive (#4365).
pub use termihub_core::util::sha256::sha256_hex_of_bytes;

/// Read the base64 Ed25519 signature from the `.sig` sidecar next to a resolved
/// agent binary, if one exists (#3213).
///
/// Returned verbatim (trimmed) for the `signature` param of
/// `agent.request_update`; the agent re-verifies it before the swap (the desktop
/// has already verified it at resolution, #3330). `None` for local dev builds
/// and unsigned dev/branch downloads — a release desktop never resolves such a
/// binary, and a release-built agent refuses it.
pub fn read_signature_sidecar(binary_path: &Path) -> Option<String> {
    fs::read_to_string(signature_sidecar_path(binary_path))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Best-effort fetch of the `.sig` sidecar published next to `url` into
/// `<dest>.sig`. A missing signature is not an error *here* — the caller then
/// runs [`verify_adjacent_signature`], which fails closed on it for release
/// builds. Any stale sidecar from a previous download is removed first so it can
/// never be paired with new bytes.
fn fetch_signature_sidecar(url: &str, dest: &Path) {
    let sig_sidecar = signature_sidecar_path(dest);
    let _ = fs::remove_file(&sig_sidecar);
    let sig_url = format!("{url}.{SIGNATURE_EXT}");
    if let Err(e) = download_to_file(&sig_url, &sig_sidecar, |_, _| {}) {
        let _ = fs::remove_file(&sig_sidecar);
        debug!("No signature sidecar at {sig_url} ({e})");
    }
}

/// The signature policy for a resolution, by the same rule that relaxes the
/// checksum requirement: `require_verified` (release builds) trusts the release
/// key only and refuses unsigned binaries; otherwise (dev/branch builds) the
/// dev key is trusted too and a missing signature is tolerated (#7666).
fn signature_policy(require_verified: bool) -> SignaturePolicy {
    let channel = if require_verified {
        SigningChannel::Release
    } else {
        SigningChannel::Dev
    };
    SignaturePolicy::for_channel(channel, !require_verified)
}

/// Verify the `.sig` sidecar next to `binary_path` over `digest_hex` — the
/// SHA-256 of the exact bytes that will be deployed (#3330).
///
/// Fails closed under a strict (release) policy on a missing, malformed or
/// non-verifying signature and on the placeholder key; a relaxed (dev) policy
/// tolerates only a *missing* signature. Callers that re-read the binary before
/// deploying (the coordinated push) pass the digest of the bytes they actually
/// upload, so a file swapped after resolution is still caught.
///
/// Returns the verdict, so a caller can tell a verified binary from an unsigned
/// one a dev build let through (#7810).
pub fn verify_signature_for_digest(
    binary_path: &Path,
    digest_hex: &str,
    policy: &SignaturePolicy,
) -> Result<SignatureVerdict> {
    let signature = read_signature_sidecar(binary_path);
    match policy.verify(digest_hex, signature.as_deref()) {
        Ok(SignatureVerdict::Verified) => {
            debug!("Agent binary signature verified: {}", binary_path.display());
            Ok(SignatureVerdict::Verified)
        }
        Ok(SignatureVerdict::UnsignedDevBuild) => {
            warn!(
                "No signature sidecar for {} — deploying an unsigned agent binary (dev build only)",
                binary_path.display()
            );
            Ok(SignatureVerdict::UnsignedDevBuild)
        }
        Err(e) => bail!(
            "Signature verification failed for {}: {e}. Refusing to deploy this agent binary.",
            binary_path.display()
        ),
    }
}

/// The signature policy a deploy of the resolved agent binary for `version`
/// must satisfy — strict for release builds, relaxed for dev/branch builds
/// (same rule as [`resolve_agent_binary`]).
pub fn deploy_signature_policy(version: &str) -> SignaturePolicy {
    signature_policy(!is_dev_build(version))
}

/// Re-verify the signature over the exact bytes a deploy path is about to
/// upload (read after resolution), closing the window in which the resolved file
/// could be swapped between verification and upload. Returns the verdict.
pub fn verify_deploy_bytes(
    binary_path: &Path,
    bytes: &[u8],
    version: &str,
) -> Result<SignatureVerdict> {
    verify_signature_for_digest(
        binary_path,
        &sha256_hex_of_bytes(bytes),
        &deploy_signature_policy(version),
    )
}

/// Verify the `.sig` sidecar next to a resolved binary against the binary's
/// on-disk bytes. See [`verify_signature_for_digest`].
fn verify_adjacent_signature(binary_path: &Path, policy: &SignaturePolicy) -> Result<()> {
    let digest = file_sha256_hex(binary_path)?;
    verify_signature_for_digest(binary_path, &digest, policy).map(|_| ())
}

/// Verify a resolved binary before it may be deployed: the `.sha256` checksum
/// and then the `.sig` signature (#3330).
fn verify_resolved_binary(
    binary_path: &Path,
    require_checksum: bool,
    policy: &SignaturePolicy,
) -> Result<()> {
    verify_with_adjacent_sidecar(binary_path, require_checksum)?;
    verify_adjacent_signature(binary_path, policy)
}

/// Verify a resolved binary against a `.sha256` sidecar sitting next to it.
///
/// - Sidecar present and matching → `Ok(())`.
/// - Sidecar present but the binary does not match, or the sidecar is malformed
///   → `Err` (the binary is rejected; it must never be installed or executed).
/// - Sidecar absent → depends on `require_checksum`:
///   - `true` (release builds, where [`release.yml`] publishes a sidecar for
///     every agent asset) → **fail closed**: a missing sidecar is a hard error,
///     so a cache or bundle entry with no published checksum is never installed
///     or executed. This closes the substitution hole where an attacker could
///     strip the `.sha256` to bypass verification.
///   - `false` (dev/branch builds, which do not publish checksums yet) → tolerate
///     with a warning: integrity cannot be verified but local iteration is not
///     broken (e.g. a legacy cache entry or an out-of-scope dev/branch build).
fn verify_with_adjacent_sidecar(binary_path: &Path, require_checksum: bool) -> Result<()> {
    let sidecar = checksum_sidecar_path(binary_path);
    match fs::read_to_string(&sidecar) {
        Ok(content) => {
            let expected = parse_sha256_sidecar(&content).ok_or_else(|| {
                anyhow::anyhow!(
                    "Malformed checksum sidecar {} — refusing to use an unverifiable agent binary",
                    sidecar.display()
                )
            })?;
            Ok(verify_file_checksum(binary_path, &expected)?)
        }
        Err(_) if require_checksum => {
            // Release build: a published checksum is mandatory. Refuse to use an
            // agent binary whose integrity cannot be verified.
            bail!(
                "No checksum sidecar for {} — refusing to use an unverifiable agent binary in a \
                 release build",
                binary_path.display()
            )
        }
        Err(_) => {
            warn!(
                "No checksum sidecar for {} — skipping integrity verification",
                binary_path.display()
            );
            Ok(())
        }
    }
}

/// Download a binary and verify it against its published `.sha256` sidecar.
///
/// The binary is fetched to `dest`, then the sidecar at `<url>.sha256` is
/// fetched next to it and the binary is verified against it — a mismatch or a
/// malformed sidecar aborts with both files removed, so a tampered download is
/// never left on disk to masquerade as a valid cache hit.
///
/// `require_checksum` controls the missing-sidecar case:
/// - `true` (release `v{version}` downloads, where [`release.yml`] always
///   publishes a sidecar) → a missing sidecar fails closed. This is the primary
///   substitution defense: an attacker cannot bypass verification by simply
///   omitting the `.sha256`.
/// - `false` (out-of-scope dev/branch builds that do not publish checksums yet)
///   → a missing sidecar is tolerated with a warning.
///
/// After the checksum passes, the `.sig` sidecar is fetched and verified under
/// `policy` (#3330); a rejected signature removes the binary and both
/// sidecars, exactly like a checksum mismatch.
fn download_binary_with_checksum<F>(
    url: &str,
    dest: &Path,
    require_checksum: bool,
    policy: &SignaturePolicy,
    progress_cb: F,
) -> Result<()>
where
    F: Fn(u64, u64),
{
    download_to_file(url, dest, progress_cb)?;

    let checksum_url = format!("{url}.{CHECKSUM_EXT}");
    let sidecar = checksum_sidecar_path(dest);
    if let Err(e) = download_to_file(&checksum_url, &sidecar, |_, _| {}) {
        if require_checksum {
            // A release asset must have a published checksum; refusing to
            // install an unverifiable binary is the whole point of the feature.
            let _ = fs::remove_file(dest);
            return Err(e).with_context(|| {
                format!(
                    "No published SHA-256 checksum at {checksum_url} — refusing to install an \
                     unverifiable agent binary"
                )
            });
        }
        // Out-of-scope dev/branch build with no published checksum — keep the
        // binary but warn that integrity could not be verified. Still honour a
        // published signature: a present one must verify.
        warn!(
            "No checksum available at {checksum_url} ({e}) — installing agent binary \
             without integrity verification"
        );
        fetch_signature_sidecar(url, dest);
        if let Err(e) = verify_adjacent_signature(dest, policy) {
            remove_download(dest);
            return Err(e);
        }
        return Ok(());
    }

    // The sidecar was just fetched next to `dest`; verify against it and clean
    // up both files on any mismatch or malformed sidecar.
    if let Err(e) = verify_with_adjacent_sidecar(dest, require_checksum) {
        remove_download(dest);
        return Err(e);
    }
    // #3330: the binary must also carry a valid release signature
    // (release builds) before it may become a cache hit or be deployed.
    fetch_signature_sidecar(url, dest);
    if let Err(e) = verify_adjacent_signature(dest, policy) {
        remove_download(dest);
        return Err(e);
    }
    Ok(())
}

/// Remove a rejected download and its sidecars so it can never masquerade as a
/// valid cache hit.
fn remove_download(dest: &Path) {
    let _ = fs::remove_file(dest);
    let _ = fs::remove_file(checksum_sidecar_path(dest));
    let _ = fs::remove_file(signature_sidecar_path(dest));
}

/// Download the agent binary from an explicit URL and cache it under `cache_key/<asset>`.
///
/// When a `.sha256` sidecar is published next to the URL the download is
/// verified against it (see [`download_binary_with_checksum`]). This is used for
/// branch builds, which do not publish checksums yet (out of scope for #1350),
/// so a missing sidecar is tolerated with a warning rather than failing closed.
pub fn download_agent_binary_from_url<F>(
    url: &str,
    cache_key: &str,
    arch_suffix: &str,
    progress_cb: F,
) -> Result<PathBuf>
where
    F: Fn(u64, u64),
{
    let dest = cache_dir()
        .join(cache_key)
        .join(agent_release_asset_name(arch_suffix));
    // Relaxed (dev/branch) posture for both checksum and signature: a missing
    // sidecar is tolerated, a present one must verify.
    download_binary_with_checksum(
        url,
        &dest,
        /* require_checksum */ false,
        &signature_policy(/* require_verified */ false),
        progress_cb,
    )?;
    Ok(dest)
}

/// Resolve the agent binary for a specific branch build.
///
/// Checks the local cache first (under `branch-{sanitized}/<asset>`),
/// then downloads from the branch release on GitHub.
pub fn resolve_branch_build_binary<F>(
    branch: &str,
    arch_suffix: &str,
    progress_cb: F,
) -> Result<PathBuf>
where
    F: Fn(u64, u64),
{
    let cache_key = format!("branch-{}", sanitize_branch_name(branch));
    let cached = cache_dir()
        .join(&cache_key)
        .join(agent_release_asset_name(arch_suffix));

    if is_nonempty_file(&cached) {
        debug!("Using cached branch build binary: {}", cached.display());
        // Branch builds do not publish checksums yet (out of scope for #1350), so
        // a missing sidecar is tolerated — same relaxed posture as their download.
        verify_resolved_binary(
            &cached,
            /* require_checksum */ false,
            &signature_policy(/* require_verified */ false),
        )?;
        return Ok(cached);
    }

    let url = compute_branch_build_url(branch, arch_suffix);
    download_agent_binary_from_url(&url, &cache_key, arch_suffix, progress_cb)
}

/// Return `true` when the current build downloads agents from a dev/branch tag
/// (`dev-latest` / `dev-develop-latest`) rather than a release `v{version}` tag.
///
/// Dev builds are identified by debug mode, the CI dev-build flag, or a dev
/// version (`-dev.N`, stamped by Dev Build CI, or the older `-dev`). Release downloads are the negation, and only they are gated
/// on a mandatory checksum and release signature (see
/// [`download_binary_with_checksum`]).
pub(crate) fn is_dev_build(version: &str) -> bool {
    cfg!(debug_assertions)
        || env!("TERMIHUB_IS_DEV_BUILD") == "1"
        || termihub_core::util::version::is_dev_version(version)
}

/// Return the release tag the current build downloads agents from.
///
/// Dev builds (debug mode, `-dev` version suffix, or CI dev-build flag) use a
/// branch-specific tag: `dev-develop-latest` for develop, `dev-latest` for everything
/// else. Release builds use `v{version}`.
fn download_tag(version: &str, is_dev: bool, branch: &str) -> String {
    if is_dev {
        dev_download_tag(branch).to_string()
    } else {
        format!("v{version}")
    }
}

/// The dev release tag a dev build of `branch` downloads agents from.
fn dev_download_tag(branch: &str) -> &'static str {
    if branch == "develop" {
        "dev-develop-latest"
    } else {
        "dev-latest"
    }
}

/// The branch whose rolling dev build a build downloads agents from (#7879):
/// `develop` for `dev-develop-latest`, `main` for `dev-latest`, and `None` for
/// a release build. The setup dialog names it instead of "the released agent".
fn dev_channel(is_dev: bool, branch: &str) -> Option<&'static str> {
    if !is_dev {
        return None;
    }
    Some(if dev_download_tag(branch) == "dev-develop-latest" {
        "develop"
    } else {
        "main"
    })
}

/// [`dev_channel`] of the running build.
pub fn current_dev_channel(version: &str) -> Option<&'static str> {
    dev_channel(is_dev_build(version), env!("TERMIHUB_BUILD_BRANCH"))
}

/// The release download directory URL (ending in `/`) for a tag.
fn download_dir_url(tag: &str) -> String {
    format!("https://github.com/{GITHUB_REPO}/releases/download/{tag}/")
}

/// Return the base download URL (without arch suffix) for the current build.
///
/// Ends in `termihub-agent-`: appending a non-Windows suffix (e.g.
/// `"linux-arm64"`) yields that asset's URL. Windows assets additionally carry
/// `.exe` — use [`compute_download_url`] to resolve any suffix correctly.
pub fn compute_download_base_url(version: &str) -> String {
    let tag = download_tag(
        version,
        is_dev_build(version),
        env!("TERMIHUB_BUILD_BRANCH"),
    );
    format!(
        "{}{}-",
        download_dir_url(&tag),
        termihub_core::agent_release_asset::AGENT_ASSET_BASE
    )
}

/// Build the full GitHub Releases download URL for a given version and arch suffix.
pub fn compute_download_url(version: &str, arch_suffix: &str) -> String {
    let tag = download_tag(
        version,
        is_dev_build(version),
        env!("TERMIHUB_BUILD_BRANCH"),
    );
    format!(
        "{}{}",
        download_dir_url(&tag),
        agent_release_asset_name(arch_suffix)
    )
}

// Test helpers with explicit flags so tests are not affected by
// whether the test runner itself is a debug or release build.
#[cfg(test)]
pub(crate) fn compute_download_base_url_impl(
    version: &str,
    is_debug_build: bool,
    branch: &str,
) -> String {
    let is_dev = is_debug_build || termihub_core::util::version::is_dev_version(version);
    format!(
        "{}{}-",
        download_dir_url(&download_tag(version, is_dev, branch)),
        termihub_core::agent_release_asset::AGENT_ASSET_BASE
    )
}

#[cfg(test)]
pub(crate) fn compute_download_url_impl(
    version: &str,
    arch_suffix: &str,
    is_debug_build: bool,
    branch: &str,
) -> String {
    let is_dev = is_debug_build || termihub_core::util::version::is_dev_version(version);
    format!(
        "{}{}",
        download_dir_url(&download_tag(version, is_dev, branch)),
        agent_release_asset_name(arch_suffix)
    )
}

/// Download the agent binary from GitHub Releases and cache it locally.
///
/// `progress_cb` is called with `(bytes_downloaded, total_bytes)` — total may
/// be 0 if the server doesn't send Content-Length.
pub fn download_agent_binary<F>(version: &str, arch_suffix: &str, progress_cb: F) -> Result<PathBuf>
where
    F: Fn(u64, u64),
{
    prepare_cache_root()?;
    let url = compute_download_url(version, arch_suffix);
    let dest = cached_binary_path(version, arch_suffix);
    // Release downloads (`v{version}`) must carry a published checksum; dev tags
    // (`dev-latest` / `dev-develop-latest`) do not publish one yet (out of scope).
    // Release downloads must also carry a valid release signature (#3330).
    let require_verified = !is_dev_build(version);
    download_binary_with_checksum(
        &url,
        &dest,
        require_verified,
        &signature_policy(require_verified),
        progress_cb,
    )?;
    Ok(dest)
}

/// Create the installed-mode cache root owner-only (#7674).
///
/// The root and its `termihub` parent are created with mode `0700` and refused
/// when they are symlinks or owned by another user, so a directory another
/// local user pre-created (e.g. in a shared temp dir) can never feed this
/// cache. Portable mode keeps its cache in the user's own portable folder,
/// which may sit on a file system without Unix permissions.
fn prepare_cache_root() -> Result<()> {
    let mode = crate::utils::portable::detect_app_mode()
        .unwrap_or(crate::utils::portable::AppMode::Installed);
    if mode.is_portable() {
        return Ok(());
    }
    let root = cache_dir();
    if let Some(parent) = root.parent() {
        ensure_private_dir(parent)?;
    }
    ensure_private_dir(&root)
}

/// Create `dir` if needed and make sure only the current user can use it:
/// not a symlink, owned by the current user, no group/other permissions.
fn ensure_private_dir(dir: &Path) -> Result<()> {
    crate::utils::private_dir::ensure_private_dir(dir, "Agent binary cache")
}

/// Copy a verified binary and both of its sidecars into the cache at
/// `cache_path`, atomically (#7674).
///
/// Every file is first staged as a temp file next to its target, then renamed
/// into place: sidecars first, the binary last. The binary's presence is what
/// makes a cache entry, so a reader never sees a binary without the sidecars
/// that verify it, and a crash or full disk mid-copy leaves no truncated
/// binary behind. A source without a `.sha256` or `.sig` is not cached at all:
/// such an entry would be unusable (a release build refuses it on every hit).
fn populate_cache_atomically(src: &Path, cache_path: &Path) -> Result<()> {
    let parent = cache_path
        .parent()
        .context("Agent binary cache path has no parent directory")?;
    let files = [
        (
            checksum_sidecar_path(src),
            checksum_sidecar_path(cache_path),
        ),
        (
            signature_sidecar_path(src),
            signature_sidecar_path(cache_path),
        ),
        (src.to_path_buf(), cache_path.to_path_buf()),
    ];
    for (from, _) in &files[..2] {
        if !from.is_file() {
            bail!(
                "{} is missing — not caching an agent binary without its sidecars",
                from.display()
            );
        }
    }
    fs::create_dir_all(parent).with_context(|| format!("Failed to create {}", parent.display()))?;

    // Stage everything; on any error the temp files drop and delete themselves.
    let mut staged = Vec::with_capacity(files.len());
    for (from, to) in &files {
        staged.push((stage_copy(from, parent)?, to));
    }

    // Drop any old entry first so a stale sidecar is never paired with new bytes.
    remove_download(cache_path);
    for (tmp, to) in staged {
        if let Err(e) = tmp.persist(to) {
            remove_download(cache_path);
            return Err(e.error)
                .with_context(|| format!("Failed to move cached file into {}", to.display()));
        }
    }
    Ok(())
}

/// Copy `from` into a fresh temp file in `dir`, synced and with `from`'s
/// permissions, ready to be renamed into place.
fn stage_copy(from: &Path, dir: &Path) -> Result<tempfile::NamedTempFile> {
    let mut tmp = tempfile::Builder::new()
        .prefix(".cache-")
        .tempfile_in(dir)
        .with_context(|| format!("Failed to create a temp file in {}", dir.display()))?;
    let mut source =
        fs::File::open(from).with_context(|| format!("Failed to open {}", from.display()))?;
    std::io::copy(&mut source, tmp.as_file_mut())
        .with_context(|| format!("Failed to copy {}", from.display()))?;
    tmp.as_file()
        .sync_all()
        .with_context(|| format!("Failed to flush the copy of {}", from.display()))?;
    let permissions = source
        .metadata()
        .with_context(|| format!("Failed to read {}", from.display()))?
        .permissions();
    fs::set_permissions(tmp.path(), permissions)
        .with_context(|| format!("Failed to set permissions for {}", from.display()))?;
    Ok(tmp)
}

/// The cache → bundle → download chain over explicit sources (#7674).
///
/// - A cache hit that fails verification is logged, evicted with its sidecars,
///   and resolution falls through — a bad entry never blocks deploys.
/// - A verified bundle is returned and copied into the cache atomically
///   ([`populate_cache_atomically`]); a failed copy only skips caching. A
///   bundle that fails verification falls through to the download.
/// - The download is the last resort; its error is the result, annotated with
///   the bundle's rejection when there was one.
fn resolve_from_sources<D>(
    cache_path: &Path,
    bundled: Option<&Path>,
    require_checksum: bool,
    policy: &SignaturePolicy,
    download: D,
) -> Result<PathBuf>
where
    D: FnOnce() -> Result<PathBuf>,
{
    // 1. Local cache
    if is_nonempty_file(cache_path) {
        info!("Using cached agent binary: {}", cache_path.display());
        // Reject a cache entry that has been tampered with or truncated since it
        // was written, and (release builds) one without a checksum or signature.
        match verify_resolved_binary(cache_path, require_checksum, policy) {
            Ok(()) => return Ok(cache_path.to_path_buf()),
            Err(e) => {
                warn!(
                    "Evicting unusable cached agent binary {}: {e:#}",
                    cache_path.display()
                );
                remove_download(cache_path);
            }
        }
    }

    // 2. Bundled resources
    let mut bundle_error = None;
    if let Some(path) = bundled {
        info!("Using bundled agent binary: {}", path.display());
        // Verify against a bundled `.sha256` sidecar; a release build rejects a
        // bundle that ships no sidecar at all. The same holds for the signature.
        match verify_resolved_binary(path, require_checksum, policy) {
            Ok(()) => {
                if let Err(e) = populate_cache_atomically(path, cache_path) {
                    warn!("Not caching bundled agent binary: {e:#}");
                }
                return Ok(path.to_path_buf());
            }
            Err(e) => {
                warn!("Rejecting bundled agent binary {}: {e:#}", path.display());
                bundle_error = Some(e);
            }
        }
    }

    // 3. Download
    download().map_err(|e| match bundle_error {
        Some(bundle_error) => e.context(format!(
            "The bundled agent binary was rejected too: {bundle_error:#}"
        )),
        None => e,
    })
}

/// Resolve the agent binary through the cache → bundled → download chain.
///
/// Returns the local path to the binary, ready to be uploaded via SFTP. See
/// [`resolve_from_sources`] for how a bad cache entry or bundle is handled.
pub fn resolve_agent_binary<F>(
    app_handle: &tauri::AppHandle,
    version: &str,
    arch_suffix: &str,
    progress_cb: F,
) -> Result<PathBuf>
where
    F: Fn(u64, u64),
{
    // Release builds must fail closed on a missing checksum on every resolution
    // path (cache, bundle, download) — not just the download. Dev/branch builds
    // stay relaxed so local iteration is not broken.
    let require_checksum = !is_dev_build(version);
    // The same rule governs the release signature (#3330): a release
    // desktop deploys only an agent binary signed by the embedded release key.
    let policy = signature_policy(require_checksum);
    let bundled = find_bundled_binary(app_handle, arch_suffix);

    if let Err(e) = prepare_cache_root() {
        // An unusable cache directory must not block a deploy that the bundle
        // can serve; it does block caching and downloading into it.
        warn!("Agent binary cache unavailable: {e:#}");
        let path = bundled.ok_or(e)?;
        verify_resolved_binary(&path, require_checksum, &policy)?;
        return Ok(path);
    }

    resolve_from_sources(
        &cached_binary_path(version, arch_suffix),
        bundled.as_deref(),
        require_checksum,
        &policy,
        || {
            info!(
                "No usable cached or bundled binary found, downloading v{} for {}",
                version, arch_suffix
            );
            download_agent_binary(version, arch_suffix, progress_cb)
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use termihub_core::agent_update_signature::test_support::{
        sign_digest, sign_digest_in_domain, test_signing_key,
    };
    use termihub_core::agent_update_signature::SigningChannel;

    #[test]
    fn artifact_name_linux_x86_64() {
        assert_eq!(
            artifact_name_for_os_arch("Linux", "x86_64"),
            Some("linux-x64")
        );
        assert_eq!(
            artifact_name_for_os_arch("Linux", "amd64"),
            Some("linux-x64")
        );
    }

    #[test]
    fn artifact_name_linux_aarch64() {
        assert_eq!(
            artifact_name_for_os_arch("Linux", "aarch64"),
            Some("linux-arm64")
        );
        assert_eq!(
            artifact_name_for_os_arch("Linux", "arm64"),
            Some("linux-arm64")
        );
    }

    #[test]
    fn artifact_name_linux_armv7() {
        assert_eq!(
            artifact_name_for_os_arch("Linux", "armv7l"),
            Some("linux-armv7")
        );
        assert_eq!(
            artifact_name_for_os_arch("Linux", "armhf"),
            Some("linux-armv7")
        );
    }

    #[test]
    fn artifact_name_macos() {
        assert_eq!(
            artifact_name_for_os_arch("Darwin", "arm64"),
            Some("macos-arm64")
        );
        assert_eq!(
            artifact_name_for_os_arch("Darwin", "aarch64"),
            Some("macos-arm64")
        );
        assert_eq!(
            artifact_name_for_os_arch("Darwin", "x86_64"),
            Some("macos-x64")
        );
        assert_eq!(
            artifact_name_for_os_arch("Darwin", "amd64"),
            Some("macos-x64")
        );
    }

    #[test]
    fn artifact_name_windows_x64() {
        // `%PROCESSOR_ARCHITECTURE%` reports "AMD64"; `uname -m` reports "x86_64".
        assert_eq!(
            artifact_name_for_os_arch("Windows_NT", "AMD64"),
            Some("windows-x64")
        );
        assert_eq!(
            artifact_name_for_os_arch("Windows_NT", "x86_64"),
            Some("windows-x64")
        );
        assert_eq!(
            artifact_name_for_os_arch("Windows", "amd64"),
            Some("windows-x64")
        );
    }

    #[test]
    fn artifact_name_windows_arm64() {
        assert_eq!(
            artifact_name_for_os_arch("Windows_NT", "ARM64"),
            Some("windows-arm64")
        );
        assert_eq!(
            artifact_name_for_os_arch("Windows_NT", "aarch64"),
            Some("windows-arm64")
        );
        assert_eq!(
            artifact_name_for_os_arch("Windows_NT", "arm64"),
            Some("windows-arm64")
        );
    }

    #[test]
    fn artifact_name_windows_mingw_uname_not_linux() {
        // `uname -s` on MinGW/MSYS/Cygwin shells reports these — must resolve to
        // Windows artifacts, never the Linux fallback.
        assert_eq!(
            artifact_name_for_os_arch("MINGW64_NT-10.0-19045", "x86_64"),
            Some("windows-x64")
        );
        assert_eq!(
            artifact_name_for_os_arch("MSYS_NT-10.0-19045", "x86_64"),
            Some("windows-x64")
        );
        assert_eq!(
            artifact_name_for_os_arch("CYGWIN_NT-10.0-19045", "x86_64"),
            Some("windows-x64")
        );
        assert_eq!(
            artifact_name_for_os_arch("MINGW64_NT-10.0", "aarch64"),
            Some("windows-arm64")
        );
    }

    #[test]
    fn artifact_name_windows_unknown_arch() {
        assert_eq!(artifact_name_for_os_arch("Windows_NT", "mips"), None);
        assert_eq!(artifact_name_for_os_arch("Windows_NT", ""), None);
        // 32-bit x86 Windows has no published artifact.
        assert_eq!(artifact_name_for_os_arch("Windows_NT", "x86"), None);
    }

    #[test]
    fn is_windows_os_recognizes_windows_markers() {
        assert!(is_windows_os("Windows_NT"));
        assert!(is_windows_os("Windows"));
        assert!(is_windows_os("MINGW64_NT-10.0-19045"));
        assert!(is_windows_os("MSYS_NT-10.0"));
        assert!(is_windows_os("CYGWIN_NT-10.0"));
    }

    #[test]
    fn is_windows_os_rejects_posix() {
        assert!(!is_windows_os("Linux"));
        assert!(!is_windows_os("Darwin"));
        assert!(!is_windows_os(""));
    }

    #[test]
    fn artifact_name_unknown_os_is_unsupported() {
        // No agent is published for e.g. FreeBSD; resolving it to a Linux binary
        // would only fail later at exec time on the remote (#4302).
        assert_eq!(artifact_name_for_os_arch("FreeBSD", "x86_64"), None);
    }

    #[test]
    fn artifact_name_delegates_to_the_shared_core_scheme() {
        use termihub_core::agent_release_asset::agent_asset_suffix;
        for os in [
            "Linux",
            "Darwin",
            "Windows_NT",
            "MINGW64_NT-10.0",
            "FreeBSD",
        ] {
            for arch in [
                "x86_64", "amd64", "AMD64", "aarch64", "arm64", "armv7l", "mips",
            ] {
                assert_eq!(
                    artifact_name_for_os_arch(os, arch),
                    agent_asset_suffix(os, arch),
                    "{os}/{arch}"
                );
            }
        }
    }

    #[test]
    fn windows_download_url_requests_the_published_exe_asset() {
        // Release.yml publishes termihub-agent-windows-<arch>.exe.
        for (suffix, asset) in [
            ("windows-x64", "termihub-agent-windows-x64.exe"),
            ("windows-arm64", "termihub-agent-windows-arm64.exe"),
        ] {
            assert_eq!(
                compute_download_url_impl("1.2.3", suffix, false, "main"),
                format!("https://github.com/armaxri/termiHub/releases/download/v1.2.3/{asset}")
            );
            assert_eq!(
                compute_download_url_impl("1.2.3", suffix, true, "develop"),
                format!(
                    "https://github.com/armaxri/termiHub/releases/download/dev-develop-latest/{asset}"
                )
            );
        }
    }

    #[test]
    fn download_url_sidecars_match_the_published_sidecar_names() {
        use termihub_core::agent_release_asset::{
            agent_checksum_asset_name, agent_release_asset_name, agent_signature_asset_name,
            AGENT_ASSET_SUFFIXES,
        };
        for suffix in AGENT_ASSET_SUFFIXES {
            let url = compute_download_url_impl("1.2.3", suffix, false, "main");
            let dir = "https://github.com/armaxri/termiHub/releases/download/v1.2.3/";
            assert_eq!(url, format!("{dir}{}", agent_release_asset_name(suffix)));
            // download_binary_with_checksum fetches `<url>.sha256` / `<url>.sig`.
            assert_eq!(
                format!("{url}.{CHECKSUM_EXT}"),
                format!("{dir}{}", agent_checksum_asset_name(suffix))
            );
            assert_eq!(
                format!("{url}.{SIGNATURE_EXT}"),
                format!("{dir}{}", agent_signature_asset_name(suffix))
            );
        }
    }

    #[test]
    fn windows_cache_and_bundle_paths_use_the_exe_asset_name() {
        let cached = cached_binary_path("0.1.0", "windows-arm64");
        assert!(
            cached.ends_with("0.1.0/termihub-agent-windows-arm64.exe"),
            "got {}",
            cached.display()
        );
        let bundled = bundled_binary_path(Path::new("/res"), "windows-x64");
        assert_eq!(bundled, Path::new("/res/termihub-agent-windows-x64.exe"));
        let bundled = bundled_binary_path(Path::new("/res"), "linux-x64");
        assert_eq!(bundled, Path::new("/res/termihub-agent-linux-x64"));
    }

    #[test]
    fn windows_branch_build_url_uses_the_exe_asset_name() {
        assert_eq!(
            compute_branch_build_url("main", "windows-x64"),
            "https://github.com/armaxri/termiHub/releases/download/agent-branch-main/termihub-agent-windows-x64.exe"
        );
    }

    #[test]
    fn download_base_url_plus_suffix_still_names_non_windows_assets() {
        // The setup dialog builds `<base><suffix>` for display; it appends .exe
        // itself for Windows suffixes.
        assert_eq!(
            compute_download_base_url_impl("1.2.3", false, "main"),
            "https://github.com/armaxri/termiHub/releases/download/v1.2.3/termihub-agent-"
        );
    }

    #[test]
    fn artifact_name_unknown_arch() {
        assert_eq!(artifact_name_for_os_arch("Linux", "mips"), None);
        assert_eq!(artifact_name_for_os_arch("Linux", ""), None);
        assert_eq!(artifact_name_for_os_arch("Darwin", "mips"), None);
    }

    #[test]
    fn cache_dir_is_under_termihub() {
        let dir = cache_dir();
        assert!(
            dir.ends_with("termihub/agent-binaries"),
            "Expected path ending with termihub/agent-binaries, got: {}",
            dir.display()
        );
    }

    #[test]
    fn cached_binary_path_structure() {
        let path = cached_binary_path("0.1.0", "linux-x64");
        let path_str = path.to_string_lossy();
        assert!(path_str.contains("0.1.0"), "Path should contain version");
        assert!(
            path_str.ends_with("termihub-agent-linux-x64"),
            "Path should end with binary name, got: {path_str}"
        );
    }

    #[test]
    fn cached_binary_path_includes_version() {
        let tmpdir = tempfile::tempdir().unwrap();
        let version_dir = tmpdir.path().join("0.1.0");
        fs::create_dir_all(&version_dir).unwrap();
        let binary_path = version_dir.join("termihub-agent-linux-x64");
        fs::write(&binary_path, b"fake-binary-content").unwrap();

        // This won't find it because cache_dir() points elsewhere,
        // but we can verify the path construction is correct
        let expected = cached_binary_path("0.1.0", "linux-x64");
        assert!(expected.to_string_lossy().contains("0.1.0"));
    }

    // Tests use compute_download_url_impl with explicit flags so they are not
    // affected by whether the test suite itself runs as a debug or release build.

    #[test]
    fn compute_download_url_release_build_uses_version_tag() {
        let url = compute_download_url_impl("1.2.3", "linux-x64", false, "main");
        assert_eq!(
            url,
            "https://github.com/armaxri/termiHub/releases/download/v1.2.3/termihub-agent-linux-x64"
        );
    }

    #[test]
    fn compute_download_url_debug_build_uses_dev_latest() {
        let url = compute_download_url_impl("1.2.3", "linux-x64", true, "main");
        assert_eq!(
            url,
            "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-linux-x64"
        );
    }

    #[test]
    fn compute_download_url_dev_version_suffix_uses_dev_latest() {
        let url = compute_download_url_impl("0.1.0-dev", "linux-arm64", false, "main");
        assert_eq!(
            url,
            "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-linux-arm64"
        );
    }

    #[test]
    fn compute_download_url_dev_version_armv7() {
        let url = compute_download_url_impl("2.0.0-dev", "linux-armv7", false, "main");
        assert!(url.contains("dev-latest"));
        assert!(url.contains("linux-armv7"));
        assert!(!url.contains("v2.0.0"));
    }

    #[test]
    fn compute_download_url_release_build_does_not_use_dev_latest() {
        let url = compute_download_url_impl("1.0.0", "linux-x64", false, "main");
        assert!(!url.contains("dev-latest"));
        assert!(url.contains("v1.0.0"));
    }

    #[test]
    fn compute_download_url_develop_branch_debug_uses_dev_develop_latest() {
        let url = compute_download_url_impl("1.2.3", "linux-x64", true, "develop");
        assert_eq!(
            url,
            "https://github.com/armaxri/termiHub/releases/download/dev-develop-latest/termihub-agent-linux-x64"
        );
    }

    #[test]
    fn compute_download_url_develop_branch_dev_version_uses_dev_develop_latest() {
        let url = compute_download_url_impl("0.1.0-dev", "linux-arm64", false, "develop");
        assert_eq!(
            url,
            "https://github.com/armaxri/termiHub/releases/download/dev-develop-latest/termihub-agent-linux-arm64"
        );
    }

    #[test]
    fn compute_download_url_develop_branch_release_build_uses_version_tag() {
        let url = compute_download_url_impl("1.2.3", "linux-x64", false, "develop");
        assert_eq!(
            url,
            "https://github.com/armaxri/termiHub/releases/download/v1.2.3/termihub-agent-linux-x64"
        );
    }

    #[test]
    fn sanitize_branch_name_replaces_slash() {
        assert_eq!(
            sanitize_branch_name("feature/666-my-branch"),
            "feature-666-my-branch"
        );
    }

    #[test]
    fn sanitize_branch_name_replaces_underscores() {
        assert_eq!(sanitize_branch_name("feature_foo_bar"), "feature-foo-bar");
    }

    #[test]
    fn sanitize_branch_name_collapses_dashes() {
        assert_eq!(sanitize_branch_name("foo//bar"), "foo-bar");
        assert_eq!(sanitize_branch_name("foo--bar"), "foo-bar");
    }

    #[test]
    fn sanitize_branch_name_strips_leading_trailing() {
        assert_eq!(sanitize_branch_name("/foo/"), "foo");
    }

    #[test]
    fn compute_branch_build_url_structure() {
        let url = compute_branch_build_url("feature/666-my-feature", "linux-arm64");
        assert_eq!(
            url,
            "https://github.com/armaxri/termiHub/releases/download/agent-branch-feature-666-my-feature/termihub-agent-linux-arm64"
        );
    }

    #[test]
    fn compute_branch_build_url_main() {
        let url = compute_branch_build_url("main", "linux-x64");
        assert!(url.contains("agent-branch-main"));
        assert!(url.contains("linux-x64"));
    }

    // --- SHA-256 integrity verification -----------------------------------

    /// Known SHA-256 of the ASCII string "abc" (NIST test vector), used to pin
    /// the hashing implementation.
    const SHA256_OF_ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    // The checksum primitives themselves (`parse_sha256_sidecar`,
    // `verify_file_checksum`, `checksum_sidecar_path`) are tested once, in
    // `termihub_core::agent_update_checksum` (#4365). The tests below pin this
    // consumer's fail-closed use of them.

    #[test]
    fn verify_with_adjacent_sidecar_ok_when_matching() {
        let tmp = tempfile::tempdir().unwrap();
        let binary = tmp.path().join("termihub-agent-linux-x64");
        fs::write(&binary, b"abc").unwrap();
        fs::write(
            checksum_sidecar_path(&binary),
            format!("{SHA256_OF_ABC}  termihub-agent-linux-x64\n"),
        )
        .unwrap();

        // A present, matching sidecar is accepted in both postures — including a
        // release build (require_checksum = true), which is the valid case.
        assert!(verify_with_adjacent_sidecar(&binary, false).is_ok());
        assert!(verify_with_adjacent_sidecar(&binary, true).is_ok());
    }

    #[test]
    fn verify_with_adjacent_sidecar_rejects_tampered_binary() {
        let tmp = tempfile::tempdir().unwrap();
        let binary = tmp.path().join("termihub-agent-linux-x64");
        // Sidecar claims the "abc" digest, but the binary has been tampered with.
        fs::write(&binary, b"tampered").unwrap();
        fs::write(checksum_sidecar_path(&binary), SHA256_OF_ABC).unwrap();

        // A checksum mismatch is rejected regardless of posture — dev and release.
        assert!(
            verify_with_adjacent_sidecar(&binary, false).is_err(),
            "a binary that does not match its sidecar must be rejected"
        );
        assert!(
            verify_with_adjacent_sidecar(&binary, true).is_err(),
            "a release build must reject a binary that does not match its sidecar"
        );
    }

    #[test]
    fn verify_with_adjacent_sidecar_dev_ok_when_sidecar_absent() {
        // Dev/branch posture (require_checksum = false): no sidecar present →
        // cannot verify, but must not fail (legacy cache entries and out-of-scope
        // dev builds have no published checksum yet).
        let tmp = tempfile::tempdir().unwrap();
        let binary = tmp.path().join("termihub-agent-linux-x64");
        fs::write(&binary, b"abc").unwrap();

        assert!(verify_with_adjacent_sidecar(&binary, false).is_ok());
    }

    #[test]
    fn verify_with_adjacent_sidecar_release_fails_closed_when_sidecar_absent() {
        // Release posture (require_checksum = true): a missing sidecar is a hard
        // failure so an unverifiable cache/bundle entry is never used.
        let tmp = tempfile::tempdir().unwrap();
        let binary = tmp.path().join("termihub-agent-linux-x64");
        fs::write(&binary, b"abc").unwrap();

        let err = verify_with_adjacent_sidecar(&binary, true).unwrap_err();
        assert!(
            err.to_string().to_ascii_lowercase().contains("checksum"),
            "error should explain the missing checksum, got: {err}"
        );
    }

    #[test]
    fn verify_with_adjacent_sidecar_errors_on_malformed_sidecar() {
        let tmp = tempfile::tempdir().unwrap();
        let binary = tmp.path().join("termihub-agent-linux-x64");
        fs::write(&binary, b"abc").unwrap();
        fs::write(checksum_sidecar_path(&binary), "this-is-not-a-checksum").unwrap();

        // A malformed sidecar is an integrity failure even in the relaxed posture.
        assert!(
            verify_with_adjacent_sidecar(&binary, false).is_err(),
            "a malformed sidecar must be treated as an integrity failure"
        );
    }

    // --- download + verify integration ------------------------------------

    /// A loopback HTTP server serving the agent binary plus optional `.sha256`
    /// and `.sig` sidecars, so `download_binary_with_checksum` can be exercised
    /// end-to-end. The response is chosen by the requested path's suffix; an
    /// absent sidecar answers 404. The server stops (and its thread is joined)
    /// when the guard drops, however many requests the code under test made.
    struct AgentDownloadServer {
        url: String,
        stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl Drop for AgentDownloadServer {
        fn drop(&mut self) {
            self.stop.store(true, std::sync::atomic::Ordering::SeqCst);
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    fn serve_agent_download(
        binary: &'static [u8],
        sidecar: Option<String>,
        signature: Option<String>,
    ) -> AgentDownloadServer {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);
        let handle = std::thread::spawn(move || {
            while !stop_thread.load(Ordering::SeqCst) {
                let mut stream = match listener.accept() {
                    Ok((s, _)) => s,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                        continue;
                    }
                    Err(_) => return,
                };
                let _ = stream.set_nonblocking(false);
                let mut buf = [0u8; 1024];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let path = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("")
                    .to_string();

                let served = if path.ends_with(".sha256") {
                    sidecar.clone().map(String::into_bytes)
                } else if path.ends_with(".sig") {
                    signature.clone().map(String::into_bytes)
                } else {
                    Some(binary.to_vec())
                };
                let (status, body) = match served {
                    Some(body) => ("200 OK", body),
                    None => ("404 Not Found", Vec::new()),
                };
                let header = format!(
                    "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });
        AgentDownloadServer {
            url: format!("http://{addr}/termihub-agent-linux-x64"),
            stop,
            handle: Some(handle),
        }
    }

    /// Seed of the test signing key the download/resolution tests trust.
    const TEST_KEY_SEED: u8 = 7;

    /// A strict (release) policy trusting only the test key.
    fn release_policy() -> SignaturePolicy {
        SignaturePolicy::strict(vec![test_signing_key(TEST_KEY_SEED).verifying_key()])
    }

    /// A relaxed (dev/branch) policy trusting only the test key.
    fn dev_policy() -> SignaturePolicy {
        SignaturePolicy::new(vec![test_signing_key(TEST_KEY_SEED).verifying_key()], true)
    }

    /// The test key's signature over the SHA-256 of `abc`.
    fn sig_of_abc() -> String {
        sign_digest(&test_signing_key(TEST_KEY_SEED), SHA256_OF_ABC)
    }

    #[test]
    fn download_with_checksum_accepts_matching_sidecar() {
        let server = serve_agent_download(
            b"abc",
            Some(format!("{SHA256_OF_ABC}  bin\n")),
            Some(sig_of_abc()),
        );
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("termihub-agent-linux-x64");

        download_binary_with_checksum(&server.url, &dest, true, &release_policy(), |_, _| {})
            .unwrap();

        assert_eq!(fs::read(&dest).unwrap(), b"abc");
        assert!(
            checksum_sidecar_path(&dest).is_file(),
            "the verified sidecar must be cached next to the binary"
        );
        assert!(
            signature_sidecar_path(&dest).is_file(),
            "the verified signature must be cached next to the binary"
        );
    }

    #[test]
    fn download_with_checksum_rejects_mismatched_sidecar_and_removes_binary() {
        // Sidecar advertises a digest the body does not have.
        let wrong = "0".repeat(64);
        let server = serve_agent_download(b"abc", Some(wrong), Some(sig_of_abc()));
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("termihub-agent-linux-x64");

        let err =
            download_binary_with_checksum(&server.url, &dest, true, &release_policy(), |_, _| {})
                .unwrap_err();

        assert!(
            err.to_string().to_ascii_lowercase().contains("checksum"),
            "error should mention checksum, got: {err}"
        );
        assert!(
            !dest.exists(),
            "a mismatched download must be removed, not left as a cache hit"
        );
        assert!(!checksum_sidecar_path(&dest).exists());
    }

    #[test]
    fn download_with_checksum_fails_closed_when_release_sidecar_missing() {
        let server = serve_agent_download(b"abc", None, Some(sig_of_abc()));
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("termihub-agent-linux-x64");

        // require_checksum = true (a release download) → a missing sidecar is a
        // hard failure and the binary must not be left on disk.
        let err =
            download_binary_with_checksum(&server.url, &dest, true, &release_policy(), |_, _| {})
                .unwrap_err();

        assert!(
            err.to_string().contains("checksum"),
            "error should explain the missing checksum, got: {err}"
        );
        assert!(
            !dest.exists(),
            "a release binary with no checksum must not be installed"
        );
    }

    #[test]
    fn download_with_checksum_tolerates_missing_sidecar_for_dev_builds() {
        let server = serve_agent_download(b"abc", None, None);
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("termihub-agent-linux-x64");

        // require_checksum = false (dev/branch build) → a missing sidecar (and
        // a missing signature) is tolerated and the binary is kept.
        download_binary_with_checksum(&server.url, &dest, false, &dev_policy(), |_, _| {}).unwrap();

        assert_eq!(fs::read(&dest).unwrap(), b"abc");
    }

    // ── Desktop-side signature verification (#3330) ───────────────────────

    /// Download under the release policy with a valid checksum and the given
    /// `.sig` body; returns the result and whether anything was left on disk.
    fn release_download_with_sig(signature: Option<String>) -> (Result<()>, bool) {
        let server =
            serve_agent_download(b"abc", Some(format!("{SHA256_OF_ABC}  bin\n")), signature);
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("termihub-agent-linux-x64");
        let result =
            download_binary_with_checksum(&server.url, &dest, true, &release_policy(), |_, _| {});
        let left = dest.exists()
            || checksum_sidecar_path(&dest).exists()
            || signature_sidecar_path(&dest).exists();
        (result, left)
    }

    #[test]
    fn release_download_rejects_missing_signature_and_removes_everything() {
        let (result, left) = release_download_with_sig(None);
        let err = result.unwrap_err().to_string();
        assert!(err.contains("Signature verification failed"), "got: {err}");
        assert!(
            !left,
            "an unsigned release download must not become a cache hit"
        );
    }

    #[test]
    fn release_download_rejects_tampered_or_foreign_signature() {
        // Signature over a different binary ("abd") — i.e. the bytes were swapped.
        let over_other = sign_digest(
            &test_signing_key(TEST_KEY_SEED),
            "a52d159f262b2c6ddb724a61840befc36eb30c88877a4030b65cbe86298449c9",
        );
        // Signature by a key the build does not trust.
        let foreign = sign_digest(&test_signing_key(99), SHA256_OF_ABC);
        for sig in [over_other, foreign, "not base64!!".to_string()] {
            let (result, left) = release_download_with_sig(Some(sig));
            assert!(result.is_err());
            assert!(!left, "a rejected download must be removed");
        }
    }

    #[test]
    fn dev_download_rejects_a_present_but_bad_signature() {
        let server = serve_agent_download(
            b"abc",
            Some(format!("{SHA256_OF_ABC}  bin\n")),
            Some(sign_digest(&test_signing_key(99), SHA256_OF_ABC)),
        );
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("termihub-agent-linux-x64");
        assert!(
            download_binary_with_checksum(&server.url, &dest, false, &dev_policy(), |_, _| {})
                .is_err()
        );
        assert!(!dest.exists());
    }

    /// Write `abc` + a matching checksum sidecar (+ optional `.sig`) into a
    /// temp dir, as a cache or bundle entry would look.
    fn resolved_entry(signature: Option<&str>) -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let bin = tmp.path().join("termihub-agent-linux-x64");
        fs::write(&bin, b"abc").unwrap();
        fs::write(checksum_sidecar_path(&bin), format!("{SHA256_OF_ABC}\n")).unwrap();
        if let Some(sig) = signature {
            fs::write(signature_sidecar_path(&bin), sig).unwrap();
        }
        (tmp, bin)
    }

    #[test]
    fn resolved_entry_with_valid_signature_is_accepted() {
        let (_tmp, bin) = resolved_entry(Some(&sig_of_abc()));
        verify_resolved_binary(&bin, true, &release_policy()).unwrap();
    }

    #[test]
    fn resolved_entry_with_tampered_binary_is_rejected() {
        let (_tmp, bin) = resolved_entry(Some(&sig_of_abc()));
        // Tamper the bytes AND the checksum sidecar consistently — only the
        // signature can catch this substitution.
        fs::write(&bin, b"abd").unwrap();
        fs::write(
            checksum_sidecar_path(&bin),
            "a52d159f262b2c6ddb724a61840befc36eb30c88877a4030b65cbe86298449c9",
        )
        .unwrap();
        let err = verify_resolved_binary(&bin, true, &release_policy()).unwrap_err();
        assert!(err.to_string().contains("does not verify"), "got: {err}");
    }

    /// Regression (#4365): a signature by the trusted key over the right digest
    /// but under another domain (the plugin-index one) is refused.
    #[test]
    fn resolved_entry_with_wrong_domain_signature_is_rejected() {
        let foreign = sign_digest_in_domain(
            &test_signing_key(TEST_KEY_SEED),
            b"termihub-plugin-index-v1\0",
            SHA256_OF_ABC,
        );
        let (_tmp, bin) = resolved_entry(Some(&foreign));
        for policy in [release_policy(), dev_policy()] {
            let err = verify_resolved_binary(&bin, true, &policy).unwrap_err();
            assert!(err.to_string().contains("does not verify"), "got: {err}");
        }
    }

    /// Regression (#4365): the shared checksum gate keeps the exact mismatch
    /// wording, and a missing binary is still an "open for checksum" error.
    #[test]
    fn checksum_rejections_keep_their_wording() {
        let tmp = tempfile::tempdir().unwrap();
        let binary = tmp.path().join("termihub-agent-linux-x64");
        fs::write(&binary, b"tampered").unwrap();
        fs::write(checksum_sidecar_path(&binary), SHA256_OF_ABC).unwrap();
        let err = verify_with_adjacent_sidecar(&binary, true).unwrap_err();
        let actual = termihub_core::util::sha256::sha256_hex_of_bytes(b"tampered");
        assert_eq!(
            err.to_string(),
            format!(
                "Checksum verification failed for {}: expected SHA-256 {SHA256_OF_ABC}, computed \
                 {actual}. Refusing to use an agent binary that does not match its published \
                 checksum.",
                binary.display()
            )
        );

        let missing = tmp.path().join("gone");
        let err = verify_adjacent_signature(&missing, &release_policy()).unwrap_err();
        assert_eq!(
            err.to_string(),
            format!("Failed to open {} for checksum", missing.display())
        );
    }

    #[test]
    fn resolved_entry_without_signature_fails_closed_for_release_only() {
        let (_tmp, bin) = resolved_entry(None);
        let err = verify_resolved_binary(&bin, true, &release_policy()).unwrap_err();
        assert!(err.to_string().contains("no signature"), "got: {err}");
        // Dev/branch builds stay relaxed.
        verify_resolved_binary(&bin, false, &dev_policy()).unwrap();
    }

    #[test]
    fn placeholder_key_refuses_every_release_deploy() {
        let (_tmp, bin) = resolved_entry(Some(&sig_of_abc()));
        // A build made from the placeholder key file trusts no key: signed or
        // not, nothing verifies.
        let no_key = SignaturePolicy::strict(Vec::new());
        let err = verify_resolved_binary(&bin, true, &no_key).unwrap_err();
        assert!(err.to_string().contains("placeholder"), "got: {err}");
        let (_tmp2, unsigned) = resolved_entry(None);
        assert!(verify_resolved_binary(&unsigned, true, &no_key).is_err());

        // The committed key file is still the placeholder until the maintainer
        // generates the real key; while it is, the embedded release policy must
        // refuse even a validly test-signed binary.
        let embedded = signature_policy(/* require_verified */ true);
        if !embedded.has_trusted_keys() {
            assert!(verify_resolved_binary(&bin, true, &embedded).is_err());
        }
    }

    #[test]
    fn signature_is_checked_over_the_deployed_bytes() {
        let (_tmp, bin) = resolved_entry(Some(&sig_of_abc()));
        assert_eq!(
            verify_signature_for_digest(&bin, SHA256_OF_ABC, &release_policy()).unwrap(),
            SignatureVerdict::Verified
        );
        // The file on disk still verifies, but the bytes about to be uploaded
        // were swapped after resolution — refused.
        assert!(
            verify_signature_for_digest(&bin, &sha256_hex_of_bytes(b"abd"), &release_policy())
                .is_err()
        );
    }

    /// A dev build reports whether the bytes it lets through were signed, so a
    /// verified dev update can clear the unverified-agent mark (#7810).
    #[test]
    fn a_dev_policy_reports_signed_and_unsigned_verdicts() {
        let (_tmp, signed) = resolved_entry(Some(&sig_of_abc()));
        assert_eq!(
            verify_signature_for_digest(&signed, SHA256_OF_ABC, &dev_policy()).unwrap(),
            SignatureVerdict::Verified
        );
        let (_tmp2, unsigned) = resolved_entry(None);
        assert_eq!(
            verify_signature_for_digest(&unsigned, SHA256_OF_ABC, &dev_policy()).unwrap(),
            SignatureVerdict::UnsignedDevBuild
        );
    }

    #[test]
    fn deploy_policy_follows_the_dev_build_rule() {
        assert_eq!(
            deploy_signature_policy("1.2.3").allows_unsigned(),
            is_dev_build("1.2.3")
        );
        assert!(deploy_signature_policy("1.2.3-dev").allows_unsigned());
        assert!(!signature_policy(true).allows_unsigned());
    }

    // ── Signature sidecar forwarding (#3213) ──────────────────────────────

    #[test]
    fn signature_sidecar_path_appends_sig() {
        assert_eq!(
            signature_sidecar_path(Path::new("/c/termihub-agent-linux-x64")),
            PathBuf::from("/c/termihub-agent-linux-x64.sig")
        );
    }

    #[test]
    fn read_signature_sidecar_trims_and_tolerates_absence() {
        let tmp = tempfile::tempdir().unwrap();
        let bin = tmp.path().join("termihub-agent-linux-x64");
        std::fs::write(&bin, b"abc").unwrap();
        assert_eq!(read_signature_sidecar(&bin), None);

        std::fs::write(signature_sidecar_path(&bin), "  c2lnbmF0dXJl\n").unwrap();
        assert_eq!(
            read_signature_sidecar(&bin).as_deref(),
            Some("c2lnbmF0dXJl")
        );

        std::fs::write(signature_sidecar_path(&bin), "\n").unwrap();
        assert_eq!(
            read_signature_sidecar(&bin),
            None,
            "blank sidecar = unsigned"
        );
    }

    // ── #7674: cache robustness ──────────────────────────────────────────

    /// Write a correctly checksummed and signed `abc` agent binary at `path`.
    fn write_signed_abc(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"abc").unwrap();
        fs::write(
            checksum_sidecar_path(path),
            format!("{SHA256_OF_ABC}  bin\n"),
        )
        .unwrap();
        fs::write(signature_sidecar_path(path), sig_of_abc()).unwrap();
    }

    /// Every file name in `dir` (empty when the directory does not exist).
    fn dir_entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    fn no_download() -> Result<PathBuf> {
        panic!("resolution must not reach the download step")
    }

    #[test]
    fn corrupt_cache_hit_is_evicted_and_resolution_falls_back_to_bundle() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = tmp.path().join("cache/0.1.0/termihub-agent-linux-x64");
        let bundle = tmp.path().join("bundle/termihub-agent-linux-x64");
        write_signed_abc(&cache);
        // Truncated / tampered cache entry: the checksum no longer matches.
        fs::write(&cache, b"ab").unwrap();
        write_signed_abc(&bundle);

        let resolved =
            resolve_from_sources(&cache, Some(&bundle), true, &release_policy(), no_download)
                .unwrap();

        assert_eq!(resolved, bundle, "the verified bundle must be used");
        // The bad entry was evicted and replaced by a good copy of the bundle.
        assert_eq!(fs::read(&cache).unwrap(), b"abc");
        verify_resolved_binary(&cache, true, &release_policy()).unwrap();
    }

    #[test]
    fn unsigned_cache_hit_is_evicted_and_resolution_falls_back_to_download() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = tmp.path().join("cache/0.1.0/termihub-agent-linux-x64");
        write_signed_abc(&cache);
        // A release build refuses a cache entry with no signature.
        fs::remove_file(signature_sidecar_path(&cache)).unwrap();

        let downloaded = tmp.path().join("downloaded");
        let dl = downloaded.clone();
        let cache_for_dl = cache.clone();
        let resolved = resolve_from_sources(&cache, None, true, &release_policy(), move || {
            // The download runs against an evicted entry.
            assert!(!cache_for_dl.exists(), "bad entry must be evicted first");
            assert!(!checksum_sidecar_path(&cache_for_dl).exists());
            Ok(dl)
        })
        .unwrap();

        assert_eq!(resolved, downloaded);
    }

    #[test]
    fn bad_cache_hit_with_failing_fallbacks_reports_an_error() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = tmp.path().join("cache/0.1.0/termihub-agent-linux-x64");
        write_signed_abc(&cache);
        fs::write(&cache, b"evil").unwrap();

        let err = resolve_from_sources(&cache, None, true, &release_policy(), || bail!("offline"))
            .unwrap_err();

        assert!(format!("{err:#}").contains("offline"), "got: {err:#}");
        assert!(!cache.exists(), "the bad entry must not survive");
    }

    #[test]
    fn good_cache_hit_is_used_without_touching_bundle_or_download() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = tmp.path().join("cache/0.1.0/termihub-agent-linux-x64");
        write_signed_abc(&cache);
        let bundle = tmp.path().join("bundle/termihub-agent-linux-x64");

        let resolved =
            resolve_from_sources(&cache, Some(&bundle), true, &release_policy(), no_download)
                .unwrap();
        assert_eq!(resolved, cache);
    }

    #[test]
    fn bundle_without_signature_is_not_cached() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = tmp.path().join("cache/0.1.0/termihub-agent-linux-x64");
        let bundle = tmp.path().join("bundle/termihub-agent-linux-x64");
        write_signed_abc(&bundle);
        fs::remove_file(signature_sidecar_path(&bundle)).unwrap();

        // A dev build may deploy the unsigned bundle, but must not cache it.
        let resolved =
            resolve_from_sources(&cache, Some(&bundle), false, &dev_policy(), no_download).unwrap();

        assert_eq!(resolved, bundle);
        assert!(
            dir_entries(cache.parent().unwrap()).is_empty(),
            "an entry without its .sig is unusable and must not be cached, got {:?}",
            dir_entries(cache.parent().unwrap())
        );
    }

    #[test]
    fn interrupted_cache_copy_leaves_no_half_entry() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = tmp.path().join("cache/0.1.0/termihub-agent-linux-x64");
        let bundle = tmp.path().join("bundle/termihub-agent-linux-x64");
        write_signed_abc(&bundle);
        // Make the `.sig` copy fail mid-population: a directory cannot be copied.
        let sig = signature_sidecar_path(&bundle);
        fs::remove_file(&sig).unwrap();
        fs::create_dir(&sig).unwrap();

        let err = populate_cache_atomically(&bundle, &cache).unwrap_err();
        assert!(!format!("{err:#}").is_empty());
        assert!(
            dir_entries(cache.parent().unwrap()).is_empty(),
            "a failed population must leave no binary, sidecar or temp file, got {:?}",
            dir_entries(cache.parent().unwrap())
        );
    }

    #[test]
    fn cache_copy_failing_mid_stream_leaves_no_half_entry() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = tmp.path().join("cache/0.1.0/termihub-agent-linux-x64");
        let bundle = tmp.path().join("bundle/termihub-agent-linux-x64");
        write_signed_abc(&bundle);
        // The sidecars stage fine; reading the binary itself then fails.
        fs::remove_file(&bundle).unwrap();
        fs::create_dir(&bundle).unwrap();

        populate_cache_atomically(&bundle, &cache).unwrap_err();
        assert!(
            dir_entries(cache.parent().unwrap()).is_empty(),
            "staged sidecars must not be left behind, got {:?}",
            dir_entries(cache.parent().unwrap())
        );
    }

    #[test]
    fn cache_population_replaces_an_old_entry_completely() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = tmp.path().join("cache/0.1.0/termihub-agent-linux-x64");
        let bundle = tmp.path().join("bundle/termihub-agent-linux-x64");
        fs::create_dir_all(cache.parent().unwrap()).unwrap();
        fs::write(&cache, b"stale").unwrap();
        fs::write(signature_sidecar_path(&cache), "stale-sig").unwrap();
        write_signed_abc(&bundle);

        populate_cache_atomically(&bundle, &cache).unwrap();

        assert_eq!(fs::read(&cache).unwrap(), b"abc");
        verify_resolved_binary(&cache, true, &release_policy()).unwrap();
        assert_eq!(
            dir_entries(cache.parent().unwrap()),
            vec![
                "termihub-agent-linux-x64".to_string(),
                "termihub-agent-linux-x64.sha256".to_string(),
                "termihub-agent-linux-x64.sig".to_string(),
            ],
            "no temp files may be left behind"
        );
    }

    #[cfg(unix)]
    #[test]
    fn private_cache_dir_is_created_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("termihub").join("agent-binaries");

        ensure_private_dir(&dir).unwrap();
        assert_eq!(
            fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
            0o700
        );

        // A pre-existing, group/world-readable directory is tightened.
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        ensure_private_dir(&dir).unwrap();
        assert_eq!(
            fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }

    #[cfg(unix)]
    #[test]
    fn private_cache_dir_rejects_a_symlink() {
        let tmp = tempfile::tempdir().unwrap();
        let elsewhere = tmp.path().join("elsewhere");
        fs::create_dir(&elsewhere).unwrap();
        let dir = tmp.path().join("agent-binaries");
        std::os::unix::fs::symlink(&elsewhere, &dir).unwrap();

        let err = ensure_private_dir(&dir).unwrap_err();
        assert!(format!("{err:#}").contains("symlink"), "got: {err:#}");
    }

    // ── #7666: dev signing key, channel-keyed cache ──────────────────────

    /// Seed of the stand-in dev signing key (the release one is TEST_KEY_SEED).
    const DEV_KEY_SEED: u8 = 8;

    /// A policy for `channel` trusting the test release key and the test dev key
    /// exactly as the embedded policy trusts the real ones.
    fn channel_policy(channel: SigningChannel, allow_unsigned: bool) -> SignaturePolicy {
        SignaturePolicy::trusting(
            channel,
            vec![test_signing_key(TEST_KEY_SEED).verifying_key()],
            vec![test_signing_key(DEV_KEY_SEED).verifying_key()],
            allow_unsigned,
        )
    }

    /// Regression (#7666): a release desktop refuses to deploy an agent signed
    /// with the dev key, from the cache, a bundle or a download alike.
    #[test]
    fn release_desktop_rejects_a_dev_signed_agent() {
        let dev_sig = sign_digest(&test_signing_key(DEV_KEY_SEED), SHA256_OF_ABC);
        let (_tmp, bin) = resolved_entry(Some(&dev_sig));
        let release = channel_policy(SigningChannel::Release, false);
        let err = verify_resolved_binary(&bin, true, &release).unwrap_err();
        assert!(
            format!("{err:#}").contains("does not verify"),
            "got: {err:#}"
        );
        // A dev desktop deploys the same dev-signed binary.
        verify_resolved_binary(&bin, false, &channel_policy(SigningChannel::Dev, true)).unwrap();
    }

    /// The desktop picks its trusted set by its own channel: release
    /// resolutions are the release channel, dev resolutions the dev channel.
    #[test]
    fn resolution_policy_is_keyed_by_the_build_channel() {
        assert_eq!(signature_policy(true).channel(), SigningChannel::Release);
        assert_eq!(signature_policy(false).channel(), SigningChannel::Dev);
        assert_eq!(
            deploy_signature_policy("0.1.0-dev.12").channel(),
            SigningChannel::Dev
        );
    }

    /// Dev desktops (a `-dev.N` version) are dev builds, whatever the profile.
    #[test]
    fn dev_suffixed_versions_are_dev_builds() {
        assert!(is_dev_build("0.1.0-dev.12"));
        assert!(is_dev_build("0.1.0-dev"));
        assert_eq!(is_dev_build("0.1.0"), is_dev_build("0.2.0-beta.1"));
    }

    /// #7879: the setup dialog names the dev channel a dev build downloads
    /// from. It is the branch the dev tag is published from: `dev-develop-latest`
    /// from develop, `dev-latest` from main (also for feature-branch builds).
    #[test]
    fn dev_channel_names_the_branch_of_the_dev_download_tag() {
        assert_eq!(dev_channel(false, "develop"), None);
        assert_eq!(dev_channel(false, "main"), None);
        assert_eq!(dev_channel(true, "develop"), Some("develop"));
        assert_eq!(dev_channel(true, "main"), Some("main"));
        assert_eq!(dev_channel(true, "feature/7879-x"), Some("main"));
        for branch in ["develop", "main", "feature/7879-x"] {
            let channel = dev_channel(true, branch).unwrap();
            let tag = dev_download_tag(branch);
            let expected = if channel == "develop" {
                "dev-develop-latest"
            } else {
                "dev-latest"
            };
            assert_eq!(tag, expected, "branch {branch}");
        }
    }

    /// Regression (#7666): the cache is keyed by channel, so a dev and a release
    /// build of the same version never share a cache entry.
    #[test]
    fn dev_and_release_cache_entries_never_share_a_path() {
        assert_eq!(cache_channel(false, "develop"), "release");
        assert_eq!(cache_channel(false, "main"), "release");
        assert_eq!(cache_channel(true, "develop"), "dev-develop-latest");
        assert_eq!(cache_channel(true, "main"), "dev-latest");

        let root = Path::new("/cache");
        let release =
            channel_cache_path(root, &cache_channel(false, "develop"), "0.1.0", "linux-x64");
        for dev_channel in [cache_channel(true, "develop"), cache_channel(true, "main")] {
            let dev = channel_cache_path(root, &dev_channel, "0.1.0", "linux-x64");
            assert_ne!(dev, release);
            assert!(!release.starts_with(dev.parent().unwrap()));
            assert!(!dev.starts_with(release.parent().unwrap()));
        }
        assert_eq!(
            release,
            root.join("release/0.1.0/termihub-agent-linux-x64"),
            "release entries live under release/<version>/"
        );
        // This build's own cache path carries its channel.
        let own = cached_binary_path("0.1.0", "linux-x64");
        let own_channel = cache_channel(is_dev_build("0.1.0"), env!("TERMIHUB_BUILD_BRANCH"));
        assert!(
            own.parent()
                .unwrap()
                .parent()
                .unwrap()
                .ends_with(&own_channel),
            "{} is not under the {own_channel} channel",
            own.display()
        );
    }

    /// Regression (#7666): a dev desktop's cache entry (validly signed, with a
    /// matching checksum) is never a release desktop's cache hit.
    #[test]
    fn a_dev_cache_entry_is_never_a_release_cache_hit() {
        let tmp = tempfile::tempdir().unwrap();
        let dev_entry = channel_cache_path(
            tmp.path(),
            &cache_channel(true, "develop"),
            "0.1.0",
            "linux-x64",
        );
        write_signed_abc(&dev_entry);
        let release_entry = channel_cache_path(
            tmp.path(),
            &cache_channel(false, "develop"),
            "0.1.0",
            "linux-x64",
        );

        let err = resolve_from_sources(&release_entry, None, true, &release_policy(), || {
            bail!("downloaded instead")
        })
        .unwrap_err();

        assert!(
            format!("{err:#}").contains("downloaded instead"),
            "got: {err:#}"
        );
        assert!(dev_entry.exists(), "the dev entry is left alone");
        assert!(!release_entry.exists());
    }
}
