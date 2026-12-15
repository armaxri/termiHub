//! Plugin **security hardening**: permission enforcement, filesystem
//! path-scoping, untrusted-source assessment, and the error-recovery state
//! machine.
//!
//! This module is the pure, host-agnostic core of the security layer; the
//! [`super::host::PluginHost`] wires it into the load/execute path. Nothing here
//! performs I/O, so it is exhaustively unit-testable.
//!
//! # The enforcement boundary
//!
//! A native plugin backend runs in its own `termihub-plugin-runner` process,
//! confined by the operating-system sandbox before the library is loaded
//! (ADR-19, [`super::sandbox`]): landlock + seccomp on Linux, Seatbelt on
//! macOS, a Less-Privileged AppContainer on Windows. The OS refuses the
//! plugin's own syscalls outside its data folder and install folder — direct
//! sockets, file access elsewhere, spawning processes — so the capability
//! bridge is its only route to the network and to its declared paths. This
//! module is the policy that bridge (and the load gate) applies:
//!
//! * **Permission consistency at load** — a plugin whose declared extensions need
//!   a permission it did not request is refused ([`PermissionSet::check_consistency`]),
//!   so the mismatch is caught before the library is registered rather than
//!   surfacing as a mysterious runtime failure.
//! * **A path-scope guard** ([`FilesystemScope::check`]) — the primitive any
//!   host-mediated filesystem access resolves a plugin-supplied path through. It
//!   requires the `filesystem` permission and rejects paths outside the plugin's
//!   declared roots (including `..` traversal).
//! * **A permission query** ([`PermissionSet::require`]) — the gate a host-mediated
//!   network/settings/etc. capability checks before acting for a plugin.
//! * **Signature-based trust assessment** ([`assess_trust`]) — opens the package,
//!   verifies its embedded `signature.json` (if any) through [`super::signature`],
//!   and consults a [`TrustStore`] to classify it as [`TrustLevel::Verified`],
//!   [`TrustLevel::Signed`], [`TrustLevel::Untrusted`], or [`TrustLevel::Tampered`].
//!   The install gate blocks tampered packages, skips the warning for verified
//!   publishers, offers trust-on-first-use pinning for signed-but-unknown keys,
//!   and keeps the explicit acceptance for unsigned ones.
//! * **An error-recovery counter** ([`RestartTracker`]) — bounded auto-restart of
//!   a crashing plugin, then auto-disable.
//!
//! Signing proves **provenance and integrity**; containment is the sandbox's
//! job. What the sandbox does not cover is what a trusted plugin *shows*: it
//! still draws its own terminal.

use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};

use super::manifest::{PluginExtensions, PluginManifest, PluginPermission};
use super::path_placeholders::{self, PlaceholderBases};
use super::protected_locations::{self, ProtectedLocations};
use super::pseudo_fs;
use super::signature::{self, PackageVerification, SignatureError};
use super::trust_store::TrustStore;

/// A plugin may auto-restart at most this many times after a crash before it is
/// auto-disabled.
pub const MAX_RESTART_ATTEMPTS: u32 = 3;

/// A permission or path-scope enforcement failure.
///
/// Every variant represents *graceful degradation*, not a host crash: the plugin
/// is refused the operation (and typically marked errored/disabled), while the
/// host continues normally.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PermissionError {
    /// The plugin did not request the permission the operation requires.
    #[error("plugin does not hold the `{0:?}` permission")]
    Denied(PluginPermission),

    /// A write lies inside a root the plugin declared read-only
    /// (`filesystemReadPaths`, #7698) and inside no read-write root.
    #[error("path `{path}` is in a folder the plugin may only read")]
    ReadOnlyPath {
        /// The offending path (as requested, before normalization).
        path: PathBuf,
    },

    /// A filesystem path lies outside every root the plugin declared.
    #[error("path `{path}` is outside the plugin's declared filesystem scope")]
    PathOutsideScope {
        /// The offending path (as requested, before normalization).
        path: PathBuf,
    },

    /// The plugin requested the `filesystem` permission but declared no paths to
    /// scope it to — access is confined to declared paths, so a plugin with none
    /// can access nothing and the declaration is a mistake worth surfacing.
    #[error("plugin requests the `filesystem` permission but declares no paths")]
    FilesystemWithoutPaths,

    /// The plugin declared filesystem paths but did not request the `filesystem`
    /// permission, so those paths would never be honoured.
    #[error("plugin declares filesystem paths but did not request the `filesystem` permission")]
    PathsWithoutFilesystem,

    /// The plugin provides a terminal backend but did not request the `terminal`
    /// permission it needs to create sessions.
    #[error("plugin provides a terminal backend but did not request the `terminal` permission")]
    TerminalWithoutPermission,

    /// A declared `filesystemPaths` entry is not an absolute, normalised path
    /// below a filesystem root (see [`check_declared_filesystem_path`]). Such an
    /// entry could resolve against the host's working directory or, once
    /// normalised to the empty path, match every path on the disk (#4293).
    #[error("plugin `{field}` entry `{path}` is invalid: it {reason}")]
    InvalidFilesystemPath {
        /// The manifest field holding the entry: `filesystemPaths` or
        /// `filesystemReadPaths` (#7698).
        field: &'static str,
        /// The offending entry, verbatim.
        path: String,
        /// What is wrong with it.
        reason: &'static str,
    },

    /// A declared `filesystemPaths` entry is too broad: it is or contains the
    /// user's home folder, or it overlaps termiHub's own config or plugins
    /// folder (settings, credentials, other plugins and their data) (#4293),
    /// termiHub's install folder or a location whose files run as code
    /// outside the sandbox (#7683).
    #[error("plugin `{field}` entry `{path}` is not allowed: it {reason}")]
    OverBroadFilesystemPath {
        /// The manifest field holding the entry: `filesystemPaths` or
        /// `filesystemReadPaths` (#7698).
        field: &'static str,
        /// The offending entry, as declared.
        path: String,
        /// Why it is too broad.
        reason: &'static str,
    },
}

/// The kind of access a host-mediated filesystem operation needs (#7698).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FilesystemAccess {
    /// Read, stat or list: allowed below any declared root.
    Read,
    /// Write, create, truncate or append: allowed only below a read-write
    /// (`filesystemPaths`) root.
    Write,
}

/// The set of permissions a plugin holds, plus its filesystem scope.
///
/// Built once from a validated [`PluginManifest`] and consulted at every gated
/// call site. Cloneable so a loaded session can carry its own copy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PermissionSet {
    granted: BTreeSet<PluginPermission>,
    filesystem: FilesystemScope,
}

impl PermissionSet {
    /// Derive the permission set from a plugin's manifest, expanding any
    /// `${home}`/`${config}` placeholder in its `filesystemPaths` against this
    /// host's folders (#4533).
    #[must_use]
    pub fn from_manifest(manifest: &PluginManifest) -> Self {
        Self::from_manifest_with_bases(manifest, &PlaceholderBases::host())
    }

    /// [`from_manifest`](Self::from_manifest), expanding placeholders against
    /// explicit `bases` instead of this host's folders.
    #[must_use]
    pub fn from_manifest_with_bases(manifest: &PluginManifest, bases: &PlaceholderBases) -> Self {
        Self::from_scoped_parts_with_bases(
            manifest.permissions.iter().copied(),
            &manifest.filesystem_paths,
            &manifest.filesystem_read_paths,
            bases,
        )
    }

    /// Build a permission set from explicit granted permissions and declared
    /// filesystem paths — the manifest-free constructor used by host wiring and
    /// tests. The filesystem scope is granted iff
    /// [`Filesystem`](PluginPermission::Filesystem) is among `permissions`.
    ///
    /// Placeholders in `filesystem_paths` are expanded against this host's
    /// folders, as in [`from_manifest`](Self::from_manifest).
    #[must_use]
    pub fn from_parts(
        permissions: impl IntoIterator<Item = PluginPermission>,
        filesystem_paths: &[String],
    ) -> Self {
        Self::from_parts_with_bases(permissions, filesystem_paths, &PlaceholderBases::host())
    }

    /// [`from_parts`](Self::from_parts), expanding placeholders against
    /// explicit `bases`.
    #[must_use]
    pub fn from_parts_with_bases(
        permissions: impl IntoIterator<Item = PluginPermission>,
        filesystem_paths: &[String],
        bases: &PlaceholderBases,
    ) -> Self {
        Self::from_scoped_parts_with_bases(permissions, filesystem_paths, &[], bases)
    }

    /// [`from_parts`](Self::from_parts) with read-only roots as well
    /// (`filesystemReadPaths`, #7698).
    #[must_use]
    pub fn from_scoped_parts(
        permissions: impl IntoIterator<Item = PluginPermission>,
        read_write_paths: &[String],
        read_only_paths: &[String],
    ) -> Self {
        Self::from_scoped_parts_with_bases(
            permissions,
            read_write_paths,
            read_only_paths,
            &PlaceholderBases::host(),
        )
    }

    /// [`from_scoped_parts`](Self::from_scoped_parts), expanding placeholders
    /// against explicit `bases`.
    #[must_use]
    pub fn from_scoped_parts_with_bases(
        permissions: impl IntoIterator<Item = PluginPermission>,
        read_write_paths: &[String],
        read_only_paths: &[String],
        bases: &PlaceholderBases,
    ) -> Self {
        let granted: BTreeSet<PluginPermission> = permissions.into_iter().collect();
        let filesystem = FilesystemScope::new(
            granted.contains(&PluginPermission::Filesystem),
            read_write_paths,
            read_only_paths,
            bases,
        );
        Self {
            granted,
            filesystem,
        }
    }

    /// Whether the plugin holds `permission`.
    #[must_use]
    pub fn grants(&self, permission: PluginPermission) -> bool {
        self.granted.contains(&permission)
    }

    /// Require that the plugin holds `permission`, or fail with
    /// [`PermissionError::Denied`]. This is the gate a host-mediated capability
    /// (network, settings, …) checks before acting on the plugin's behalf.
    pub fn require(&self, permission: PluginPermission) -> Result<(), PermissionError> {
        if self.grants(permission) {
            Ok(())
        } else {
            Err(PermissionError::Denied(permission))
        }
    }

    /// The plugin's filesystem scope (the roots access is confined to).
    #[must_use]
    pub fn filesystem(&self) -> &FilesystemScope {
        &self.filesystem
    }

    /// Resolve and authorize a plugin-supplied filesystem path for reading
    /// against the plugin's declared scope. Convenience for
    /// `self.filesystem().check(path)`.
    pub fn check_path(&self, requested: &Path) -> Result<PathBuf, PermissionError> {
        self.filesystem.check(requested)
    }

    /// [`check_path`](Self::check_path) for the given kind of `access`: a
    /// [`Write`](FilesystemAccess::Write) below a read-only root only fails
    /// with [`PermissionError::ReadOnlyPath`] (#7698).
    pub fn check_path_for(
        &self,
        requested: &Path,
        access: FilesystemAccess,
    ) -> Result<PathBuf, PermissionError> {
        self.filesystem
            .check_anchored(requested, access)
            .map(|scoped| scoped.resolved)
    }

    /// [`check_path_for`](Self::check_path_for), also returning the canonical
    /// root the path lies under, for opening it through a root-anchored handle
    /// (#4391).
    pub(crate) fn check_path_anchored(
        &self,
        requested: &Path,
        access: FilesystemAccess,
    ) -> Result<ScopedPath, PermissionError> {
        self.filesystem.check_anchored(requested, access)
    }

    /// Validate that the plugin's declared permissions are consistent with the
    /// extensions it provides, before it is loaded.
    ///
    /// A terminal backend needs the `terminal` permission; the `filesystem`
    /// permission needs at least one declared path (and declared paths need the
    /// permission). Catching these at load turns a would-be silent runtime denial
    /// into an actionable [`PluginState::Error`](super::PluginState).
    pub fn check_consistency(&self, extensions: &PluginExtensions) -> Result<(), PermissionError> {
        if extensions.terminal_backend.is_some() && !self.grants(PluginPermission::Terminal) {
            return Err(PermissionError::TerminalWithoutPermission);
        }
        if let Some((field, path, reason)) = self.filesystem.rejected.first() {
            return Err(PermissionError::InvalidFilesystemPath {
                field,
                path: path.clone(),
                reason,
            });
        }
        let has_fs_perm = self.grants(PluginPermission::Filesystem);
        let has_paths = self.filesystem.declared > 0;
        if has_fs_perm && !has_paths {
            return Err(PermissionError::FilesystemWithoutPaths);
        }
        if has_paths && !has_fs_perm {
            return Err(PermissionError::PathsWithoutFilesystem);
        }
        Ok(())
    }

    /// Refuse a declared filesystem root that is too broad for this host:
    /// the user's `home` folder or any folder containing it, and anything that
    /// is, contains or lies inside one of termiHub's own folders (`app_dirs`:
    /// the config folder and the plugins folder, which hold settings,
    /// credentials, and every plugin's files and data). A root on a system
    /// pseudo-filesystem (`/proc`, `/sys`, `/dev`, by name or by filesystem
    /// type) is refused too: the host opens files for the plugin outside the
    /// OS sandbox, so it would reach the host's own memory and descriptors
    /// (#7679).
    ///
    /// Compared both lexically and with symlinks resolved, so `/var` and
    /// `/private/var` (macOS) or a differently-cased existing Windows path
    /// cannot slip past.
    ///
    /// A root expanded from a `${home}`/`${config}` placeholder (#4533) must
    /// also stay inside that folder once symlinks are resolved, so a symlink
    /// such as `~/.kube -> /etc` cannot turn a home-relative declaration into
    /// access elsewhere.
    ///
    /// A read-write root that is, contains or lies inside a location where
    /// writing runs code outside the sandbox is refused too (#7683), and so
    /// is a read-only root (#7698), which would still read the credentials
    /// and configuration kept there: the code-execution locations [`ProtectedLocations::new`]
    /// derives from `home`. [`check_protected_folders_with`] also takes
    /// termiHub's install folder; the host passes
    /// [`ProtectedLocations::for_host`].
    ///
    /// [`check_protected_folders_with`]: Self::check_protected_folders_with
    pub fn check_protected_folders(
        &self,
        home: Option<&Path>,
        app_dirs: &[&Path],
    ) -> Result<(), PermissionError> {
        self.check_protected_folders_with(home, app_dirs, &ProtectedLocations::new(home, None))
    }

    /// [`check_protected_folders`](Self::check_protected_folders) against
    /// explicit `protected` locations: termiHub's install folder and the
    /// code-execution locations of this host.
    pub fn check_protected_folders_with(
        &self,
        home: Option<&Path>,
        app_dirs: &[&Path],
        protected: &ProtectedLocations,
    ) -> Result<(), PermissionError> {
        let forms = |p: &Path| -> Vec<PathBuf> {
            let lexical = normalize_lexical(p);
            let mut out = vec![lexical.clone()];
            if let Some(canonical) = resolve_existing_prefix(&lexical) {
                out.push(canonical);
            }
            out
        };
        let home_forms = home.map(forms).unwrap_or_default();
        let app_forms: Vec<PathBuf> = app_dirs.iter().flat_map(|d| forms(d)).collect();
        let install_forms: Vec<PathBuf> = protected
            .install_folders()
            .iter()
            .flat_map(|d| forms(d))
            .collect();
        let exec_forms: Vec<PathBuf> = protected
            .code_execution_locations()
            .iter()
            .flat_map(|d| forms(d))
            .collect();
        for ((field, declared, root), anchor) in self
            .filesystem
            .declared_roots()
            .zip(self.filesystem.anchors.iter())
        {
            let root_forms = forms(root);
            let over_broad = |reason| PermissionError::OverBroadFilesystemPath {
                field,
                path: declared.to_owned(),
                reason,
            };
            // Judged after symlinks resolve, so a link to `/proc` (or a
            // `//proc/…` entry, which names `/proc/…` on Unix) is caught too.
            if root_forms
                .iter()
                .any(|form| pseudo_fs::path_is_pseudo(form))
            {
                return Err(over_broad(pseudo_fs::PSEUDO_FS_REASON));
            }
            if let Some(anchor) = anchor {
                if !stays_inside_anchor(root, anchor) {
                    return Err(over_broad(
                        "leaves its placeholder's folder through a symlink",
                    ));
                }
            }
            let contains = |outer: &[PathBuf], inner: &[PathBuf]| {
                outer.iter().any(|o| inner.iter().any(|i| i.starts_with(o)))
            };
            if contains(&root_forms, &home_forms) {
                return Err(over_broad("is or contains your home folder"));
            }
            if contains(&root_forms, &app_forms) || contains(&app_forms, &root_forms) {
                return Err(over_broad(
                    "overlaps termiHub's own config or plugins folder",
                ));
            }
            let overlaps_any = |protected: &[PathBuf]| {
                root_forms.iter().any(|r| {
                    protected
                        .iter()
                        .any(|p| protected_locations::overlaps(r, p))
                })
            };
            if overlaps_any(&install_forms) {
                return Err(over_broad(protected_locations::INSTALL_REASON));
            }
            if overlaps_any(&exec_forms) {
                return Err(over_broad(protected_locations::CODE_EXEC_REASON));
            }
        }
        Ok(())
    }
}

/// Whether the scope root expanded from a placeholder stays inside the
/// placeholder's folder `anchor`, both lexically and with symlinks resolved.
///
/// The canonical root is compared against the canonical anchor (so a
/// symlinked home such as `/home -> /usr/home` still matches), and a root
/// whose existing prefix cannot be resolved (a dangling symlink) is refused.
fn stays_inside_anchor(root: &Path, anchor: &Path) -> bool {
    let lexical_anchor = normalize_lexical(anchor);
    if !root.starts_with(&lexical_anchor) || root == lexical_anchor {
        return false;
    }
    let Some(canonical_root) = resolve_existing_prefix(root) else {
        return false;
    };
    let canonical_anchor = resolve_existing_prefix(&lexical_anchor).unwrap_or(lexical_anchor);
    canonical_root != canonical_anchor && canonical_root.starts_with(&canonical_anchor)
}

/// Why a declared `filesystemPaths` entry cannot be a filesystem scope root,
/// or `Ok` if it can (#4293).
///
/// The check is textual and host-independent, so a manifest validates the same
/// on every OS: an entry must be absolute in either the POSIX form (`/var/log/app`)
/// or a Windows form (`C:\Logs\app`, `D:/captures`, `\\server\share\folder`), and
/// must not be
///
/// * empty, or contain a NUL byte;
/// * carrying a `${` — placeholders are expanded before this check
///   (`path_placeholders`, #4533), so one that reaches it is unknown
///   or misplaced, and is never taken as a literal folder name;
/// * relative (`docs`, `~/captures`, `C:docs`, `\Windows`) — it would resolve
///   against the host process's working directory, which differs between a
///   desktop and a terminal launch;
/// * a Windows verbatim or device path (`\\?\…`, `\\.\…`), which skips
///   normalisation;
/// * carrying a `.` or `..` segment — a declared path must already be in its
///   final, normalised form, so what the user approved is what is granted;
/// * in Windows form, carrying a folder name Win32 would rewrite or treat as
///   a device or stream (a trailing `.` or space, `:`, a reserved name such
///   as `CON`; see `check_windows_segment`);
/// * a filesystem root (`/`, `C:\`) or a bare network share (`\\server\share`),
///   which would grant everything on that volume;
/// * in POSIX form, on a system pseudo-filesystem (`/proc`, `/sys`, `/dev`
///   and anything below them, in any letter case), which would hand the
///   plugin the host process's memory, environment and descriptors (#7679).
///
/// An entry in another OS's form passes validation but grants nothing on this
/// host (see [`FilesystemScope`]). Host-specific breadth limits (the home
/// folder, termiHub's own folders) are applied at load by
/// [`PermissionSet::check_protected_folders`].
pub fn check_declared_filesystem_path(raw: &str) -> Result<(), &'static str> {
    if raw.is_empty() {
        return Err("is empty");
    }
    if raw.contains('\0') {
        return Err("contains a NUL byte");
    }
    if raw.contains("${") {
        return Err(path_placeholders::UNKNOWN_PLACEHOLDER);
    }
    const WINDOWS_SEPARATORS: &[char] = &['\\', '/'];
    let bytes = raw.as_bytes();
    let (body, separators, min_segments, root_reason): (&str, &[char], usize, &'static str) =
        if raw.starts_with("\\\\") || raw.starts_with("//") {
            let rest = &raw[2..];
            let first = rest.split(WINDOWS_SEPARATORS).next().unwrap_or_default();
            if first == "?" || first == "." {
                return Err("uses a Windows verbatim or device prefix");
            }
            // `\\server\share` itself is the root of a network share.
            (rest, WINDOWS_SEPARATORS, 3, "is a network share root")
        } else if raw.starts_with('/') {
            (raw, &['/'], 1, "is the filesystem root")
        } else if bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'\\' | b'/')
        {
            (&raw[3..], WINDOWS_SEPARATORS, 1, "is the filesystem root")
        } else {
            return Err("is not an absolute path");
        };
    let segments: Vec<&str> = body.split(separators).filter(|s| !s.is_empty()).collect();
    if segments.iter().any(|s| *s == "." || *s == "..") {
        return Err("contains a `.` or `..` segment");
    }
    if separators == ['/']
        && segments
            .first()
            .is_some_and(|s| pseudo_fs::is_pseudo_top_level(s))
    {
        return Err(pseudo_fs::PSEUDO_FS_REASON);
    }
    if separators == WINDOWS_SEPARATORS {
        for segment in &segments {
            check_windows_segment(segment)?;
        }
    }
    if segments.len() < min_segments {
        return Err(root_reason);
    }
    Ok(())
}

/// Device names Win32 reserves in every folder, compared case-insensitively
/// against a segment's name up to its first `.` (so `nul.txt` is `NUL`).
const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON",
    "PRN",
    "AUX",
    "NUL",
    "CONIN$",
    "CONOUT$",
    "COM0",
    "COM1",
    "COM2",
    "COM3",
    "COM4",
    "COM5",
    "COM6",
    "COM7",
    "COM8",
    "COM9",
    "COM\u{b9}",
    "COM\u{b2}",
    "COM\u{b3}",
    "LPT0",
    "LPT1",
    "LPT2",
    "LPT3",
    "LPT4",
    "LPT5",
    "LPT6",
    "LPT7",
    "LPT8",
    "LPT9",
    "LPT\u{b9}",
    "LPT\u{b2}",
    "LPT\u{b3}",
];

/// Why one folder name of a declared path could mean something other than
/// what it says once Win32 opens it, or `Ok` if it is taken literally (#4762).
///
/// Applied to every segment of a Windows-form entry (drive letter or UNC) and
/// to every segment after a `${home}`/`${config}` placeholder, which may
/// resolve onto a Windows folder. The check is textual, so a manifest is
/// rejected on every OS. It refuses:
///
/// * a `.` or `..` segment;
/// * a name ending in `.` or a space — Win32 strips them, so `.. ` becomes
///   `..` and `x.` becomes `x`;
/// * a `:` — after the drive letter it names an alternate data stream;
/// * a character Win32 does not allow in a name (`<>"|?*` and control
///   characters), some of which are wildcards to Win32 file APIs;
/// * a reserved device name (`CON`, `NUL`, `COM1`, `LPT1`, …), with or
///   without an extension, which opens the device instead of a folder.
///
/// POSIX-form entries are not passed through it: POSIX does not rewrite
/// names, and such an entry grants nothing on Windows.
pub(crate) fn check_windows_segment(segment: &str) -> Result<(), &'static str> {
    if segment == "." || segment == ".." {
        return Err("contains a `.` or `..` segment");
    }
    if segment.ends_with('.') || segment.ends_with(' ') {
        return Err("has a folder name that ends in `.` or a space");
    }
    if segment.contains(':') {
        return Err("contains `:` after the drive, which names an alternate data stream");
    }
    if segment
        .chars()
        .any(|c| c.is_ascii_control() || matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
    {
        return Err("contains a character Windows does not allow in a folder name");
    }
    let stem = segment.split('.').next().unwrap_or_default().trim_end();
    if WINDOWS_RESERVED_NAMES
        .iter()
        .any(|name| name.eq_ignore_ascii_case(stem))
    {
        return Err("names a reserved Windows device such as `CON`, `NUL` or `COM1`");
    }
    Ok(())
}

/// Whether `path` is a Windows network path (`\\server\share\…` or
/// `//server/share/…`) on a host that is not Windows.
///
/// Such an entry is in another OS's form and grants nothing here. Unix takes
/// `//server/share/x` as absolute and would collapse it onto the POSIX folder
/// `/server/share/x`, which is not what the consent screen showed (#7688).
fn is_foreign_network_path(path: &str) -> bool {
    !cfg!(windows) && (path.starts_with("//") || path.starts_with("\\\\"))
}

/// The filesystem paths a plugin is confined to. A plugin requesting the
/// `filesystem` permission must declare which paths it needs; the Plugin
/// Manager enforces those restrictions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilesystemScope {
    /// Whether the plugin holds the `filesystem` permission at all.
    granted: bool,
    /// Normalized, allowed root paths. Access is confined to these subtrees.
    /// Every root is absolute and below a filesystem root; never empty.
    roots: Vec<PathBuf>,
    /// The declared entry each of [`roots`](Self::roots) came from, in order.
    declared_for_root: Vec<String>,
    /// Whether each of [`roots`](Self::roots) is read-only
    /// (`filesystemReadPaths`, #7698).
    read_only: Vec<bool>,
    /// For each of [`roots`](Self::roots), the lexically normalised folder its
    /// placeholder expanded from (#4533), or `None` for a plain absolute entry.
    anchors: Vec<Option<PathBuf>>,
    /// How many paths were declared (valid or not, for this OS or another).
    declared: usize,
    /// Declared entries refused by [`check_declared_filesystem_path`], with
    /// their manifest field and the reason. They never become roots; a
    /// non-empty list fails the load.
    rejected: Vec<(&'static str, String, &'static str)>,
}

impl FilesystemScope {
    /// Build a scope from the `filesystem` permission flag and declared paths.
    ///
    /// Each entry is re-validated here, independently of manifest validation
    /// (defence in depth, #4293): an invalid entry is recorded as rejected and
    /// never becomes a root. A `${home}`/`${config}` placeholder is expanded
    /// against `bases` first, and the expanded path is validated the same way
    /// (#4533); one that cannot be expanded on this host is rejected. A valid
    /// entry in another OS's form (`C:\…` or `//server/share/…` on Unix, `/…`
    /// on Windows) grants nothing on this host. Roots are lexically normalized so scope checks do
    /// not depend on the filesystem's state.
    ///
    /// `read_write` roots come from `filesystemPaths`, `read_only` roots from
    /// `filesystemReadPaths` (#7698).
    fn new(
        granted: bool,
        read_write: &[String],
        read_only: &[String],
        bases: &PlaceholderBases,
    ) -> Self {
        let mut roots = Vec::new();
        let mut declared_for_root = Vec::new();
        let mut root_read_only = Vec::new();
        let mut anchors = Vec::new();
        let mut rejected = Vec::new();
        let entries = read_write
            .iter()
            .map(|raw| (false, raw))
            .chain(read_only.iter().map(|raw| (true, raw)));
        for (is_read_only, raw) in entries {
            let field = field_name(is_read_only);
            let resolved = match path_placeholders::resolve(raw, bases) {
                Ok(resolved) => resolved,
                Err(reason) => {
                    rejected.push((field, raw.clone(), reason));
                    continue;
                }
            };
            let path = Path::new(&resolved.path);
            if !path.is_absolute() || is_foreign_network_path(&resolved.path) {
                continue;
            }
            let root = normalize_lexical(path);
            if root.as_os_str().is_empty() || root.parent().is_none() {
                rejected.push((field, raw.clone(), "is the filesystem root"));
                continue;
            }
            roots.push(root);
            declared_for_root.push(raw.clone());
            root_read_only.push(is_read_only);
            anchors.push(
                resolved
                    .anchor
                    .map(|anchor| normalize_lexical(Path::new(&anchor))),
            );
        }
        Self {
            granted,
            roots,
            declared_for_root,
            read_only: root_read_only,
            anchors,
            declared: read_write.len() + read_only.len(),
            rejected,
        }
    }

    /// Each root with its manifest field and the entry it was declared as.
    fn declared_roots(&self) -> impl Iterator<Item = (&'static str, &str, &Path)> {
        self.read_only
            .iter()
            .zip(self.declared_for_root.iter())
            .zip(self.roots.iter())
            .map(|((ro, declared), root)| (field_name(*ro), declared.as_str(), root.as_path()))
    }

    /// The normalized roots this scope permits, read-write and read-only.
    #[must_use]
    pub fn roots(&self) -> &[PathBuf] {
        &self.roots
    }

    /// The normalized roots this scope permits for reading only (#7698).
    #[must_use]
    pub fn read_only_roots(&self) -> Vec<PathBuf> {
        self.roots
            .iter()
            .zip(&self.read_only)
            .filter(|(_, ro)| **ro)
            .map(|(root, _)| root.clone())
            .collect()
    }

    /// Authorize access to `requested`, returning the **canonical** (symlink-
    /// resolved) path on success — the path callers must then use for the actual
    /// I/O.
    ///
    /// Fails with [`PermissionError::Denied`] if the plugin lacks the
    /// `filesystem` permission, or [`PermissionError::PathOutsideScope`] if the
    /// resolved path is not contained in any declared root.
    ///
    /// The path is first collapsed lexically (so a purely textual `..` traversal
    /// is rejected even where the filesystem cannot be consulted), then its
    /// existing prefix is **canonicalized** so a symlink *inside* a root that
    /// points outside it cannot smuggle access out of scope:
    /// a lexical `starts_with` alone follows such a link. The declared roots are
    /// canonicalized the same way, so the containment test compares
    /// symlink-for-symlink. For a not-yet-existing write target the trailing,
    /// absent components are appended to the canonical existing prefix; a dangling
    /// symlink is refused, since its target cannot be proven in-scope.
    ///
    /// This authorizes reading; a write goes through
    /// [`PermissionSet::check_path_for`] with [`FilesystemAccess::Write`],
    /// which a read-only root alone does not satisfy (#7698).
    pub fn check(&self, requested: &Path) -> Result<PathBuf, PermissionError> {
        self.check_anchored(requested, FilesystemAccess::Read)
            .map(|scoped| scoped.resolved)
    }

    /// [`check`](Self::check), also returning the **canonical root** the
    /// resolved path was found under.
    ///
    /// The guarded bridge operations open the path through a handle anchored at
    /// that root (`plugin::anchored_fs`, #4391), so a component swapped for a
    /// symlink *after* this check cannot carry the open out of scope.
    ///
    /// For a [`Write`](FilesystemAccess::Write) only read-write roots count:
    /// a path inside a read-only root and no read-write one fails with
    /// [`PermissionError::ReadOnlyPath`] (#7698). The root returned for a
    /// write is always a read-write one, so the anchored open stays inside it.
    pub(crate) fn check_anchored(
        &self,
        requested: &Path,
        access: FilesystemAccess,
    ) -> Result<ScopedPath, PermissionError> {
        if !self.granted {
            return Err(PermissionError::Denied(PluginPermission::Filesystem));
        }
        let outside = || PermissionError::PathOutsideScope {
            path: requested.to_path_buf(),
        };
        // A relative request would resolve against the host process's working
        // directory, which the plugin neither controls nor was granted.
        if !requested.is_absolute() {
            return Err(outside());
        }
        // Collapse `.`/`..` first: this is sound on its own and also removes
        // traversal before any filesystem lookup.
        let lexical = normalize_lexical(requested);
        let resolved = resolve_existing_prefix(&lexical).ok_or_else(outside)?;
        let mut read_only_match = false;
        for (root, read_only) in self.roots.iter().zip(&self.read_only) {
            // `Path::starts_with` holds for every path when the base is empty,
            // so an empty or relative root must never take part (#4293).
            // `new` admits neither; this keeps `check` sound on its own.
            if root.as_os_str().is_empty() || !root.is_absolute() {
                continue;
            }
            // Canonicalize the declared root the same way, so a symlinked root
            // component (e.g. macOS `/var` → `/private/var`) matches the equally
            // resolved requested path. A root that cannot be resolved (does not
            // exist on disk) falls back to its lexical form — nothing can be read
            // or written under a missing root anyway.
            let canonical_root = resolve_existing_prefix(root).unwrap_or_else(|| root.clone());
            // A root that became a link to a pseudo-filesystem after load
            // grants nothing there (#7679).
            if canonical_root.parent().is_none() || pseudo_fs::path_is_pseudo(&canonical_root) {
                continue;
            }
            if resolved == canonical_root || resolved.starts_with(&canonical_root) {
                if *read_only && access == FilesystemAccess::Write {
                    read_only_match = true;
                    continue;
                }
                return Ok(ScopedPath {
                    root: canonical_root,
                    resolved,
                });
            }
        }
        if read_only_match {
            return Err(PermissionError::ReadOnlyPath {
                path: requested.to_path_buf(),
            });
        }
        Err(outside())
    }
}

/// The manifest field a root was declared in.
fn field_name(read_only: bool) -> &'static str {
    if read_only {
        super::manifest::FILESYSTEM_READ_PATHS_FIELD
    } else {
        super::manifest::FILESYSTEM_PATHS_FIELD
    }
}

/// A path authorized by [`FilesystemScope::check_anchored`]: the canonical
/// resolved path and the canonical declared root it lies under.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ScopedPath {
    /// The canonical (symlink-resolved) root that contains [`resolved`](Self::resolved).
    pub(crate) root: PathBuf,
    /// The canonical requested path; equal to or below [`root`](Self::root).
    pub(crate) resolved: PathBuf,
}

/// Resolve the longest existing prefix of an (already lexically normalized) path
/// with [`std::fs::canonicalize`], re-appending any trailing components that do
/// not yet exist.
///
/// This resolves every symlink in the parts of the path that exist, so the result
/// can be compared against a canonical scope root without a symlink smuggling the
/// path out of the sandbox. A trailing not-yet-existing component (a write
/// target) cannot itself be a symlink, so appending its literal name is safe. A
/// component that *exists as a symlink* but fails to canonicalize is a dangling
/// symlink whose target cannot be proven in-scope, so the whole path is refused
/// (`None`).
fn resolve_existing_prefix(path: &Path) -> Option<PathBuf> {
    if let Ok(canonical) = std::fs::canonicalize(path) {
        return Some(canonical);
    }
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut current = path;
    loop {
        // A component that exists as a symlink but did not canonicalize above is a
        // dangling symlink; treating its name as an in-scope literal would let a
        // following create/open follow it out of scope, so refuse it outright.
        if let Ok(meta) = std::fs::symlink_metadata(current) {
            if meta.file_type().is_symlink() {
                return None;
            }
        }
        let parent = current.parent()?;
        let name = current.file_name()?;
        tail.push(name.to_os_string());
        if let Ok(mut base) = std::fs::canonicalize(parent) {
            for component in tail.iter().rev() {
                base.push(component);
            }
            return Some(base);
        }
        current = parent;
    }
}

/// Lexically normalize a path — collapse `.` and `..` and redundant separators
/// **without** touching the filesystem (no symlink resolution).
///
/// `..` pops the preceding normal component; at the root (or the start of a
/// relative path) it is dropped rather than escaping upward, so the result can
/// never rise above its own anchor. This is what makes it sound to compare the
/// result against a scope root with [`Path::starts_with`].
fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out: Vec<Component> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => match out.last() {
                Some(Component::Normal(_)) => {
                    out.pop();
                }
                // At a root or an empty relative path, `..` cannot escape upward.
                Some(Component::RootDir) | Some(Component::Prefix(_)) | None => {}
                // Preserve a leading run of `..` in a relative path.
                Some(Component::ParentDir) => out.push(Component::ParentDir),
                Some(Component::CurDir) => unreachable!("CurDir is never pushed"),
            },
            other => out.push(other),
        }
    }
    out.iter().map(|c| c.as_os_str()).collect()
}

/// How much a plugin package is trusted at install time, keyed on its embedded
/// signature and the host trust store (see
/// `docs/architecture/plugins.md#signing-and-the-trust-store`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrustLevel {
    /// No signature present — origin cannot be verified. The user must accept the
    /// risk to install (the `accept_untrusted` gate).
    Untrusted,
    /// A signature is present but did not verify (digest mismatch, bad signature,
    /// malformed/unsupported signature). Treated as evidence of tampering:
    /// installation is **blocked with no override**.
    Tampered,
    /// A valid signature from a key that is **not** in the trust store. Install is
    /// allowed; the UI shows the fingerprint and offers trust-on-first-use pinning.
    Signed {
        /// The signing key's `sha256:` fingerprint.
        key_id: String,
    },
    /// A valid signature from a **trusted** (bundled or pinned) key. No risk gate;
    /// the install proceeds straight to the permission prompt.
    Verified {
        /// The trust-store label for the signing publisher.
        publisher: String,
    },
}

/// The outcome of assessing a package's trust at install time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustAssessment {
    /// The assessed trust level.
    pub level: TrustLevel,
    /// A user-facing warning to surface before extraction (empty for
    /// [`TrustLevel::Verified`]).
    pub warning: String,
    /// The signing key's `sha256:` fingerprint for a signed or verified package —
    /// shown in the provenance banner so the user can compare it. `None` when
    /// unsigned or tampered.
    pub key_id: Option<String>,
    /// Base64 of the signing public key for a signed package — carried so the
    /// manager can pin it on a trust-on-first-use accept. `None` otherwise.
    pub public_key: Option<String>,
}

impl TrustAssessment {
    /// Whether the install gate must surface a trust affordance before proceeding:
    /// the risk acknowledgement for [`TrustLevel::Untrusted`], or the
    /// trust-on-first-use prompt for [`TrustLevel::Signed`]. A
    /// [`TrustLevel::Verified`] package needs none, and a [`TrustLevel::Tampered`]
    /// one is blocked outright ([`is_blocked`](Self::is_blocked)).
    #[must_use]
    pub fn requires_acceptance(&self) -> bool {
        matches!(
            self.level,
            TrustLevel::Untrusted | TrustLevel::Signed { .. }
        )
    }

    /// Whether installation is hard-blocked with no override — true only for
    /// [`TrustLevel::Tampered`]. A broken signature is treated as tampering, never
    /// downgraded to "unsigned".
    #[must_use]
    pub fn is_blocked(&self) -> bool {
        matches!(self.level, TrustLevel::Tampered)
    }
}

/// The warning shown for an unsigned (untrusted-source) package.
fn untrusted_warning() -> String {
    "This plugin comes from an unverified source. termiHub cannot check who \
     built it, and a native plugin runs with the same privileges as the app. \
     Only install plugins you trust."
        .to_owned()
}

/// The warning shown for a package whose signature did not verify, tailored to
/// the specific failure (a future format version gets an actionable "update"
/// message; everything else reads as tampering).
fn tampered_warning(err: &SignatureError) -> String {
    match err {
        SignatureError::UnsupportedFormatVersion(_) => {
            "This package was signed with a newer signature format than this \
             version of termiHub understands. Update termiHub to verify and \
             install it."
                .to_owned()
        }
        _ => "This package carries a signature that does not match its contents. \
              It may have been altered after signing. Installation is blocked."
            .to_owned(),
    }
}

/// Assess how much a `.termihub-plugin` package can be trusted at install time.
///
/// Opens the package, verifies any embedded `signature.json` through
/// [`super::signature::verify_reader`], and consults `trust_store` to decide
/// between [`Verified`](TrustLevel::Verified) and [`Signed`](TrustLevel::Signed):
///
/// * no signature → [`Untrusted`](TrustLevel::Untrusted);
/// * present-but-invalid signature → [`Tampered`](TrustLevel::Tampered) (blocked);
/// * valid signature, key in the trust store → [`Verified`](TrustLevel::Verified);
/// * valid signature, key not pinned → [`Signed`](TrustLevel::Signed).
///
/// A package that cannot even be opened as an archive is reported
/// [`Untrusted`](TrustLevel::Untrusted); the subsequent `validate_package` step
/// surfaces the real structural error.
#[must_use]
pub fn assess_trust(package_path: &Path, trust_store: &TrustStore) -> TrustAssessment {
    let verification = match std::fs::File::open(package_path) {
        Ok(file) => signature::verify_reader(file),
        Err(_) => return untrusted(),
    };

    match verification {
        Ok(PackageVerification::Unsigned) | Err(_) => untrusted(),
        Ok(PackageVerification::Tampered(err)) => TrustAssessment {
            level: TrustLevel::Tampered,
            warning: tampered_warning(&err),
            key_id: None,
            public_key: None,
        },
        Ok(PackageVerification::Signed(identity)) => {
            if trust_store.is_trusted(&identity.key_id) {
                let publisher = trust_store
                    .label_for(&identity.key_id)
                    .unwrap_or("this publisher")
                    .to_owned();
                TrustAssessment {
                    level: TrustLevel::Verified { publisher },
                    warning: String::new(),
                    key_id: Some(identity.key_id),
                    public_key: Some(identity.public_key),
                }
            } else {
                TrustAssessment {
                    level: TrustLevel::Signed {
                        key_id: identity.key_id.clone(),
                    },
                    warning: "This plugin is signed by a publisher termiHub does not yet \
                              recognise. Compare the fingerprint against the publisher's \
                              site before trusting it."
                        .to_owned(),
                    key_id: Some(identity.key_id),
                    public_key: Some(identity.public_key),
                }
            }
        }
    }
}

/// The [`TrustLevel::Untrusted`] assessment (unsigned or unreadable package).
fn untrusted() -> TrustAssessment {
    TrustAssessment {
        level: TrustLevel::Untrusted,
        warning: untrusted_warning(),
        key_id: None,
        public_key: None,
    }
}

/// The lifecycle state in the plugin error-recovery machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryState {
    /// Running normally.
    Healthy,
    /// A crash occurred and `attempts` auto-restarts have been made so far.
    Recovering {
        /// Number of restarts attempted since the last healthy state.
        attempts: u32,
    },
    /// The restart budget was exhausted; the plugin is auto-disabled and will not
    /// be retried until the user re-enables it.
    Disabled,
}

/// What the host should do in response to a recorded plugin failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryAction {
    /// Attempt to reload the plugin (restart budget not yet exhausted).
    Restart,
    /// Give up and auto-disable the plugin (budget exhausted).
    Disable,
}

/// Bounded restart-then-disable counter for one plugin.
///
/// Implements the recovery policy: a crashing plugin is auto-restarted
/// up to [`MAX_RESTART_ATTEMPTS`] times; the failure that would exceed the budget
/// auto-disables it instead. A successful run resets the counter.
#[derive(Debug, Clone)]
pub struct RestartTracker {
    state: RecoveryState,
    max_attempts: u32,
}

impl Default for RestartTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl RestartTracker {
    /// A fresh tracker in the [`Healthy`](RecoveryState::Healthy) state with the
    /// default budget of [`MAX_RESTART_ATTEMPTS`].
    #[must_use]
    pub fn new() -> Self {
        Self::with_max(MAX_RESTART_ATTEMPTS)
    }

    /// A tracker with a custom restart budget (used in tests).
    #[must_use]
    pub fn with_max(max_attempts: u32) -> Self {
        Self {
            state: RecoveryState::Healthy,
            max_attempts,
        }
    }

    /// The current recovery state.
    #[must_use]
    pub fn state(&self) -> RecoveryState {
        self.state
    }

    /// Whether the plugin has been auto-disabled.
    #[must_use]
    pub fn is_disabled(&self) -> bool {
        matches!(self.state, RecoveryState::Disabled)
    }

    /// Record a plugin failure and decide what to do.
    ///
    /// Increments the restart count; while it stays within the budget the caller
    /// should [`Restart`](RecoveryAction::Restart), and the tracker moves to
    /// [`Recovering`](RecoveryState::Recovering). The failure that would exceed
    /// the budget returns [`Disable`](RecoveryAction::Disable) and latches the
    /// tracker in [`Disabled`](RecoveryState::Disabled); every subsequent failure
    /// also returns `Disable` until [`record_success`](Self::record_success) or a
    /// reset.
    pub fn record_failure(&mut self) -> RecoveryAction {
        let attempts = match self.state {
            RecoveryState::Disabled => return RecoveryAction::Disable,
            RecoveryState::Healthy => 0,
            RecoveryState::Recovering { attempts } => attempts,
        };
        let next = attempts + 1;
        if next > self.max_attempts {
            self.state = RecoveryState::Disabled;
            RecoveryAction::Disable
        } else {
            self.state = RecoveryState::Recovering { attempts: next };
            RecoveryAction::Restart
        }
    }

    /// Record that the plugin is running healthily again, resetting the counter.
    pub fn record_success(&mut self) {
        self.state = RecoveryState::Healthy;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::manifest::parse_manifest;

    fn manifest_with(permissions: &str, filesystem_paths: &str) -> PluginManifest {
        let fs_line = if filesystem_paths.is_empty() {
            String::new()
        } else {
            format!("\"filesystemPaths\": {filesystem_paths},")
        };
        let json = format!(
            r#"{{
                "id": "sec-test",
                "name": "Sec Test",
                "version": "1.0.0",
                "author": "tester",
                "description": "security test plugin",
                "license": "MIT",
                "apiVersion": "1.0",
                "platforms": ["linux", "macos", "windows"],
                "permissions": {permissions},
                {fs_line}
                "extensions": {{
                    "terminalBackend": {{
                        "connectionType": "sec",
                        "displayName": "Sec",
                        "configSchema": {{}}
                    }}
                }}
            }}"#
        );
        parse_manifest(&json).expect("manifest should parse")
    }

    #[test]
    fn grants_and_require_reflect_declared_permissions() {
        let m = manifest_with(r#"["terminal", "network"]"#, "");
        let perms = PermissionSet::from_manifest(&m);
        assert!(perms.grants(PluginPermission::Terminal));
        assert!(perms.grants(PluginPermission::Network));
        assert!(!perms.grants(PluginPermission::Filesystem));

        assert!(perms.require(PluginPermission::Network).is_ok());
        // A backend plugin without `network` is denied the network capability.
        let no_net = PermissionSet::from_manifest(&manifest_with(r#"["terminal"]"#, ""));
        assert_eq!(
            no_net.require(PluginPermission::Network),
            Err(PermissionError::Denied(PluginPermission::Network))
        );
    }

    #[test]
    fn consistency_requires_terminal_permission_for_backend() {
        // Terminal backend but no `terminal` permission → rejected.
        let m = manifest_with(r#"["network"]"#, "");
        let perms = PermissionSet::from_manifest(&m);
        assert_eq!(
            perms.check_consistency(&m.extensions),
            Err(PermissionError::TerminalWithoutPermission)
        );

        // With the permission it is consistent.
        let ok = manifest_with(r#"["terminal"]"#, "");
        assert!(PermissionSet::from_manifest(&ok)
            .check_consistency(&ok.extensions)
            .is_ok());
    }

    #[test]
    fn consistency_ties_filesystem_permission_and_paths() {
        // filesystem permission but no declared paths → rejected.
        let no_paths = manifest_with(r#"["terminal", "filesystem"]"#, "");
        assert_eq!(
            PermissionSet::from_manifest(&no_paths).check_consistency(&no_paths.extensions),
            Err(PermissionError::FilesystemWithoutPaths)
        );

        // declared paths but no filesystem permission → rejected.
        let no_perm = manifest_with(r#"["terminal"]"#, r#"["/data"]"#);
        assert_eq!(
            PermissionSet::from_manifest(&no_perm).check_consistency(&no_perm.extensions),
            Err(PermissionError::PathsWithoutFilesystem)
        );

        // both present → consistent.
        let ok = manifest_with(r#"["terminal", "filesystem"]"#, r#"["/data"]"#);
        assert!(PermissionSet::from_manifest(&ok)
            .check_consistency(&ok.extensions)
            .is_ok());
    }

    #[test]
    fn filesystem_scope_denies_without_permission() {
        let m = manifest_with(r#"["terminal"]"#, "");
        let perms = PermissionSet::from_manifest(&m);
        assert_eq!(
            perms.check_path(Path::new("/anything")),
            Err(PermissionError::Denied(PluginPermission::Filesystem))
        );
    }

    // Uses POSIX-absolute path literals and asserts exact canonical-path
    // equality. On Windows `std::fs::canonicalize` resolves a leading `/` against
    // the current drive and returns a `\\?\D:\…` verbatim path, so the literal
    // comparison only holds on Unix. Cross-platform containment/canonicalize
    // coverage lives in `filesystem_scope_contains_and_rejects_with_real_paths`.
    #[test]
    #[cfg(unix)]
    fn filesystem_scope_allows_declared_paths_only() {
        let m = manifest_with(
            r#"["terminal", "filesystem"]"#,
            r#"["/data/plugin", "/var/log/app"]"#,
        );
        let perms = PermissionSet::from_manifest(&m);

        // Inside a declared root (the root itself and a descendant).
        assert_eq!(
            perms.check_path(Path::new("/data/plugin")).unwrap(),
            PathBuf::from("/data/plugin")
        );
        assert_eq!(
            perms
                .check_path(Path::new("/data/plugin/sub/file.txt"))
                .unwrap(),
            PathBuf::from("/data/plugin/sub/file.txt")
        );
        assert!(perms.check_path(Path::new("/var/log/app/x.log")).is_ok());

        // Outside every declared root.
        assert!(matches!(
            perms.check_path(Path::new("/etc/passwd")),
            Err(PermissionError::PathOutsideScope { .. })
        ));
        // A sibling that merely shares a prefix string is not contained.
        assert!(matches!(
            perms.check_path(Path::new("/data/plugin-evil/secret")),
            Err(PermissionError::PathOutsideScope { .. })
        ));
    }

    // POSIX-absolute path literals with exact canonical-path equality — Unix-only
    // for the same reason as `filesystem_scope_allows_declared_paths_only`.
    #[test]
    #[cfg(unix)]
    fn filesystem_scope_rejects_traversal_escape() {
        let m = manifest_with(r#"["terminal", "filesystem"]"#, r#"["/data/plugin"]"#);
        let perms = PermissionSet::from_manifest(&m);

        // `..` that climbs out of the declared root is rejected.
        for escape in [
            "/data/plugin/../../etc/passwd",
            "/data/plugin/../plugin-evil/x",
            "/data/../etc/shadow",
        ] {
            assert!(
                matches!(
                    perms.check_path(Path::new(escape)),
                    Err(PermissionError::PathOutsideScope { .. })
                ),
                "traversal {escape:?} should be rejected"
            );
        }

        // `..` that stays inside the root is fine and is normalized away.
        assert_eq!(
            perms
                .check_path(Path::new("/data/plugin/sub/../file.txt"))
                .unwrap(),
            PathBuf::from("/data/plugin/file.txt")
        );
    }

    // Cross-platform coverage of containment, `..` handling, and the canonical
    // return path, using a real on-disk root so it runs on Windows too (where
    // POSIX-literal path assertions cannot). Complements the Unix-only tests
    // above and the symlink test below.
    #[test]
    fn filesystem_scope_contains_and_rejects_with_real_paths() {
        let tmp = tempfile::TempDir::new().unwrap();
        let root = tmp.path().join("root");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub").join("file.txt"), b"hello").unwrap();
        // A sibling directory that merely shares a path prefix string.
        let sibling = tmp.path().join("root-evil");
        std::fs::create_dir_all(&sibling).unwrap();
        std::fs::write(sibling.join("secret"), b"private").unwrap();

        let canonical_root = std::fs::canonicalize(&root).unwrap();
        let perms = PermissionSet::from_parts(
            [PluginPermission::Filesystem, PluginPermission::Terminal],
            &[root.to_string_lossy().into_owned()],
        );

        // The root itself and a descendant are authorized; the returned path is
        // canonical and stays under the canonical root.
        let inside = perms
            .check_path(&root.join("sub").join("file.txt"))
            .unwrap();
        assert!(inside.starts_with(&canonical_root));
        assert!(perms.check_path(&root).is_ok());

        // A not-yet-existing in-root write target is accepted (parent canonicalized).
        let new_target = perms.check_path(&root.join("new-file.txt")).unwrap();
        assert!(new_target.starts_with(&canonical_root));

        // `..` that stays inside the root is normalized and remains contained.
        let normalized = perms
            .check_path(&root.join("sub").join("..").join("file2.txt"))
            .unwrap();
        assert!(normalized.starts_with(&canonical_root));
        assert!(!normalized.to_string_lossy().contains(".."));

        // A sibling sharing a prefix string is not contained.
        assert!(matches!(
            perms.check_path(&sibling.join("secret")),
            Err(PermissionError::PathOutsideScope { .. })
        ));

        // `..` that climbs out of the declared root is rejected.
        assert!(matches!(
            perms.check_path(&root.join("..").join("root-evil").join("secret")),
            Err(PermissionError::PathOutsideScope { .. })
        ));
    }

    #[test]
    #[cfg(unix)]
    fn filesystem_scope_rejects_symlink_escape() {
        use std::os::unix::fs::symlink;

        // A real granted root with a symlink inside it pointing OUT of the root.
        let tmp = tempfile::TempDir::new().unwrap();
        let root = tmp.path().join("root");
        std::fs::create_dir_all(&root).unwrap();
        let outside = tmp.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret"), b"private key").unwrap();
        // The symlink and a legitimate in-root file are both created in-scope.
        symlink(&outside, root.join("escape")).unwrap();
        std::fs::write(root.join("ok.txt"), b"hello").unwrap();

        let perms = PermissionSet::from_parts(
            [PluginPermission::Filesystem, PluginPermission::Terminal],
            &[root.to_string_lossy().into_owned()],
        );

        // A path that traverses the in-scope symlink resolves outside the root and
        // must be rejected — the lexical `starts_with` check would have allowed it.
        assert!(
            matches!(
                perms.check_path(&root.join("escape").join("secret")),
                Err(PermissionError::PathOutsideScope { .. })
            ),
            "reading through an in-scope symlink must not escape the sandbox"
        );

        // A legitimate in-root file is still accepted, and its returned path stays
        // within the (canonical) root.
        let ok = perms.check_path(&root.join("ok.txt")).unwrap();
        let canonical_root = std::fs::canonicalize(&root).unwrap();
        assert!(ok.starts_with(&canonical_root));

        // A not-yet-existing in-root write target is accepted (parent canonicalized).
        let new_target = perms.check_path(&root.join("new-file.txt")).unwrap();
        assert!(new_target.starts_with(&canonical_root));

        // A dangling in-scope symlink cannot be proven in-scope, so it is refused.
        symlink(outside.join("missing"), root.join("dangling")).unwrap();
        assert!(matches!(
            perms.check_path(&root.join("dangling")),
            Err(PermissionError::PathOutsideScope { .. })
        ));
    }

    /// A real file outside every declared root, to probe a scope against.
    fn outside_file() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::TempDir::new().unwrap();
        let file = tmp.path().join("secret.txt");
        std::fs::write(&file, b"top secret").unwrap();
        (tmp, file)
    }

    /// Regression test for the `Path::starts_with("")` bypass:
    /// an empty, `.` or relative root used to normalise to the empty
    /// path, which "contains" every path and so granted the whole disk.
    #[test]
    fn empty_dot_and_relative_roots_never_grant_anything() {
        let (_tmp, secret) = outside_file();
        for root in ["", ".", "./", "relative", "docs/sub", "~/captures"] {
            let m = manifest_with(
                r#"["terminal", "filesystem"]"#,
                &format!("[{}]", serde_json::to_string(root).unwrap()),
            );
            let perms = PermissionSet::from_manifest(&m);
            assert!(
                perms.check_path(&secret).is_err(),
                "root {root:?} must not grant {}",
                secret.display()
            );
            assert!(
                matches!(
                    perms.check_consistency(&m.extensions),
                    Err(PermissionError::InvalidFilesystemPath { .. })
                ),
                "root {root:?} must fail the load"
            );
            assert!(perms.filesystem().roots().is_empty());
        }
    }

    /// A filesystem root, or a root that normalises to one through `..`, would
    /// grant the whole disk.
    #[test]
    fn filesystem_roots_never_grant_anything() {
        let (_tmp, secret) = outside_file();
        let roots: &[&str] = if cfg!(windows) {
            &["C:\\", "C:/", "C:\\Windows\\..", "\\\\server\\share"]
        } else {
            &["/", "//", "/data/..", "/data/../"]
        };
        for root in roots {
            let perms =
                PermissionSet::from_parts([PluginPermission::Filesystem], &[(*root).to_owned()]);
            assert!(
                perms.check_path(&secret).is_err(),
                "root {root:?} must not grant {}",
                secret.display()
            );
            assert!(
                matches!(
                    perms.check_consistency(&crate::plugin::PluginExtensions::default()),
                    Err(PermissionError::InvalidFilesystemPath { .. })
                ),
                "root {root:?} must fail the load"
            );
        }
    }

    /// A plugin-supplied relative path must never be resolved against the host
    /// process's working directory.
    #[test]
    fn relative_requested_paths_are_refused() {
        let cwd = std::env::current_dir().unwrap();
        let perms = PermissionSet::from_parts(
            [PluginPermission::Filesystem],
            &[cwd.to_string_lossy().into_owned()],
        );
        assert!(perms.check_path(&cwd.join("Cargo.toml")).is_ok());
        for relative in ["Cargo.toml", "./Cargo.toml", "src", ""] {
            assert!(
                perms.check_path(Path::new(relative)).is_err(),
                "relative {relative:?} must be refused"
            );
        }
    }

    /// An entry in another OS's absolute form is valid in the manifest (one
    /// manifest serves every platform) but grants nothing on this host.
    #[test]
    fn another_platforms_absolute_path_grants_nothing_here() {
        let (_tmp, secret) = outside_file();
        let foreign = if cfg!(windows) {
            "/var/log/app"
        } else {
            "C:\\Logs\\app"
        };
        let perms =
            PermissionSet::from_parts([PluginPermission::Filesystem], &[foreign.to_owned()]);
        assert!(perms
            .check_consistency(&crate::plugin::PluginExtensions::default())
            .is_ok());
        assert!(perms.filesystem().roots().is_empty());
        assert!(perms.check_path(&secret).is_err());
    }

    /// A network-path entry (`//server/share/x`, `\\server\share\x`) is in
    /// Windows form, so on Unix it grants nothing. Unix treats `//srv/...` as
    /// absolute and would otherwise collapse it onto the POSIX folder
    /// `/srv/...` (#7688).
    #[test]
    #[cfg(unix)]
    fn network_path_entry_grants_no_posix_folder_on_unix() {
        let tmp = tempfile::TempDir::new().unwrap();
        let folder = tmp.path().canonicalize().unwrap().join("share").join("x");
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("f");
        std::fs::write(&file, b"secret").unwrap();
        let posix = folder.to_string_lossy().into_owned();
        let forward = format!("/{posix}");
        let backward = format!("\\{}", posix.replace('/', "\\"));
        for entry in ["//srv/share/x", "\\\\srv\\share\\x", &forward, &backward] {
            let perms =
                PermissionSet::from_parts([PluginPermission::Filesystem], &[entry.to_owned()]);
            assert!(
                perms
                    .check_consistency(&crate::plugin::PluginExtensions::default())
                    .is_ok(),
                "{entry:?} is a valid foreign-form entry"
            );
            assert!(
                perms.filesystem().roots().is_empty(),
                "{entry:?} must grant no root on Unix"
            );
            assert!(
                perms.check_path(Path::new("/srv/share/x/f")).is_err(),
                "{entry:?} must not grant /srv/share/x"
            );
            assert!(
                perms.check_path(&file).is_err(),
                "{entry:?} must not grant {posix}"
            );
        }
        // The same folder in plain POSIX form is still granted.
        let perms = PermissionSet::from_parts([PluginPermission::Filesystem], &[posix]);
        assert!(perms.check_path(&file).is_ok());
    }

    #[test]
    fn protected_folders_refuse_home_and_termihub_folders() {
        let tmp = tempfile::TempDir::new().unwrap();
        let home = tmp.path().join("home").join("someone");
        let config = tmp.path().join("config");
        let plugins = config.join("plugins");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&plugins).unwrap();
        let check = |root: &Path| {
            PermissionSet::from_parts(
                [PluginPermission::Filesystem],
                &[root.to_string_lossy().into_owned()],
            )
            .check_protected_folders(Some(&home), &[&plugins, &config])
        };
        for refused in [
            home.clone(),
            home.parent().unwrap().to_path_buf(),
            tmp.path().to_path_buf(),
            config.clone(),
            config.join("credentials"),
            plugins.clone(),
            plugins.join(".data").join("other"),
        ] {
            assert!(
                matches!(
                    check(&refused),
                    Err(PermissionError::OverBroadFilesystemPath { .. })
                ),
                "{} must be refused",
                refused.display()
            );
        }
        for allowed in [home.join("captures"), tmp.path().join("shared")] {
            assert!(check(&allowed).is_ok(), "{} is allowed", allowed.display());
        }
    }

    #[test]
    fn declared_path_rules() {
        for (path, reason) in [
            ("", "is empty"),
            ("relative", "is not an absolute path"),
            ("~/x", "is not an absolute path"),
            ("C:x", "is not an absolute path"),
            ("/", "is the filesystem root"),
            ("C:\\", "is the filesystem root"),
            ("\\\\server\\share", "is a network share root"),
            ("//server/share/", "is a network share root"),
            ("\\\\?\\C:\\x", "uses a Windows verbatim or device prefix"),
            ("\\\\.\\pipe\\x", "uses a Windows verbatim or device prefix"),
            ("/a/../b", "contains a `.` or `..` segment"),
            ("C:\\a\\.\\b", "contains a `.` or `..` segment"),
        ] {
            assert_eq!(
                check_declared_filesystem_path(path),
                Err(reason),
                "{path:?}"
            );
        }
        for ok in ["/a", "/a/b/", "C:\\a", "c:/a", "\\\\srv\\share\\a"] {
            assert_eq!(check_declared_filesystem_path(ok), Ok(()), "{ok:?}");
        }
    }

    /// #4762: a Windows-form entry whose meaning changes under Win32 name
    /// rewriting is refused, on every OS.
    #[test]
    fn windows_entries_reject_names_win32_rewrites() {
        const TRAILING: &str = "has a folder name that ends in `.` or a space";
        const STREAM: &str = "contains `:` after the drive, which names an alternate data stream";
        const CHAR: &str = "contains a character Windows does not allow in a folder name";
        const DEVICE: &str = "names a reserved Windows device such as `CON`, `NUL` or `COM1`";
        for (path, reason) in [
            (r"C:\data\.. \tools", TRAILING),
            (r"C:\data\... \tools", TRAILING),
            (r"C:\data\x.", TRAILING),
            (r"C:\data\x ", TRAILING),
            (r"C:\data\x.\y", TRAILING),
            ("D:/captures/x /y", TRAILING),
            (r"\\server.\share\x", TRAILING),
            (r"\\server\share \x", TRAILING),
            (r"C:\data\x:stream", STREAM),
            (r"C:\data\x::$DATA", STREAM),
            (r"C:\a\C:\b", STREAM),
            (r"C:\data\*", CHAR),
            (r"C:\data\what?", CHAR),
            (r"C:\data\a<b", CHAR),
            ("C:\\data\\a\tb", CHAR),
            (r"C:\data\CON", DEVICE),
            (r"C:\data\nul", DEVICE),
            (r"C:\data\nul.txt", DEVICE),
            (r"C:\data\Aux.tar.gz\x", DEVICE),
            (r"C:\data\COM1", DEVICE),
            (r"C:\data\lpt9.log", DEVICE),
            ("C:\\data\\COM\u{b9}", DEVICE),
            (r"C:\data\CON .txt", DEVICE),
            (r"C:\data\CONOUT$", DEVICE),
            (r"\\srv\share\PRN", DEVICE),
            (r"\\?\C:\data", "uses a Windows verbatim or device prefix"),
            ("//./COM1", "uses a Windows verbatim or device prefix"),
        ] {
            assert_eq!(
                check_declared_filesystem_path(path),
                Err(reason),
                "{path:?}"
            );
        }
        for ok in [
            r"C:\data\.config",
            r"C:\data\x.y",
            r"C:\data\.x",
            r"C:\data\a b",
            r"C:\data\ x",
            r"C:\data\CONSOLE",
            r"C:\data\console.log",
            r"C:\data\COM10",
            r"C:\data\LPT",
            r"C:\data\NULL",
            r"C:\data\x.CON",
            r"C:\data\con-x",
            r"\\srv\share\data.v2",
            "D:/captures/app",
        ] {
            assert_eq!(check_declared_filesystem_path(ok), Ok(()), "{ok:?}");
        }
        // POSIX names are taken literally, so POSIX-form entries keep them.
        for ok in [
            "/data/x.",
            "/data/x ",
            "/data/CON",
            "/data/a:b",
            "/data/what?",
        ] {
            assert_eq!(check_declared_filesystem_path(ok), Ok(()), "{ok:?}");
        }
    }

    #[test]
    fn normalize_lexical_cannot_escape_root() {
        // A pile of `..` at the root collapses to the root, never above it.
        assert_eq!(
            normalize_lexical(Path::new("/../../../etc")),
            PathBuf::from("/etc")
        );
    }

    /// Write a `.termihub-plugin` on disk from `(name, bytes)` entries.
    fn write_zip(dir: &Path, name: &str, entries: &[(&str, &[u8])]) -> PathBuf {
        use std::io::Write;
        use zip::write::SimpleFileOptions;
        let path = dir.join(name);
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        let opts = SimpleFileOptions::default();
        for (n, b) in entries {
            zip.start_file(*n, opts).unwrap();
            zip.write_all(b).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    /// A signed package on disk plus the key that signed it.
    fn write_signed(dir: &Path, name: &str) -> (PathBuf, crate::plugin::SigningKeyFile) {
        use crate::plugin::{
            generate_keypair, sha256_digest, sign_digests, signing_key_from_base64,
        };
        let key = generate_keypair("ACME Terminals");
        let content: &[(&str, &[u8])] = &[("manifest.json", b"{}")];
        let digests = content
            .iter()
            .map(|(n, b)| ((*n).to_owned(), sha256_digest(b)))
            .collect();
        let signing_key = signing_key_from_base64(&key.private_key).unwrap();
        let sig = sign_digests(&signing_key, digests, "t".into());
        let sig_json = serde_json::to_vec(&sig).unwrap();
        let mut entries: Vec<(&str, &[u8])> = content.to_vec();
        entries.push(("signature.json", &sig_json));
        (write_zip(dir, name, &entries), key)
    }

    #[test]
    fn assess_trust_unsigned_is_untrusted() {
        let tmp = tempfile::TempDir::new().unwrap();
        let pkg = write_zip(tmp.path(), "p.termihub-plugin", &[("manifest.json", b"{}")]);
        let store = TrustStore::load(tmp.path()).unwrap();
        let a = assess_trust(&pkg, &store);
        assert_eq!(a.level, TrustLevel::Untrusted);
        assert!(a.requires_acceptance());
        assert!(!a.is_blocked());
    }

    #[test]
    fn assess_trust_signed_unknown_key_is_signed() {
        let tmp = tempfile::TempDir::new().unwrap();
        let (pkg, key) = write_signed(tmp.path(), "p.termihub-plugin");
        let store = TrustStore::load(tmp.path()).unwrap();
        let a = assess_trust(&pkg, &store);
        assert_eq!(
            a.level,
            TrustLevel::Signed {
                key_id: key.key_id.clone()
            }
        );
        assert_eq!(a.key_id.as_deref(), Some(key.key_id.as_str()));
        assert_eq!(a.public_key.as_deref(), Some(key.public_key.as_str()));
        assert!(a.requires_acceptance());
        assert!(!a.is_blocked());
    }

    #[test]
    fn assess_trust_signed_trusted_key_is_verified() {
        let tmp = tempfile::TempDir::new().unwrap();
        let (pkg, key) = write_signed(tmp.path(), "p.termihub-plugin");
        let mut store = TrustStore::load(tmp.path()).unwrap();
        store
            .pin(&key.key_id, &key.public_key, "ACME Terminals")
            .unwrap();
        let a = assess_trust(&pkg, &store);
        assert_eq!(
            a.level,
            TrustLevel::Verified {
                publisher: "ACME Terminals".into()
            }
        );
        // No risk gate for a verified publisher; the fingerprint is still shown.
        assert!(!a.requires_acceptance());
        assert!(!a.is_blocked());
        assert!(a.warning.is_empty());
        assert_eq!(a.key_id.as_deref(), Some(key.key_id.as_str()));
    }

    #[test]
    fn assess_trust_signed_by_compiled_in_first_party_key_is_verified_without_pin() {
        use base64::Engine as _;
        let tmp = tempfile::TempDir::new().unwrap();
        let (pkg, key) = write_signed(tmp.path(), "p.termihub-plugin");
        // The signer's public key as the committed first-party PEM file (#3980).
        let raw: [u8; 32] = base64::engine::general_purpose::STANDARD
            .decode(&key.public_key)
            .unwrap()
            .try_into()
            .unwrap();
        let vk = ed25519_dalek::VerifyingKey::from_bytes(&raw).unwrap();
        let pem = crate::ed25519_pem::public_key_pem(&vk);
        let store = TrustStore::load_with_bundled_pem(tmp.path(), &pem).unwrap();
        let a = assess_trust(&pkg, &store);
        assert_eq!(
            a.level,
            TrustLevel::Verified {
                publisher: crate::plugin::trust_store::FIRST_PARTY_PUBLISHER_LABEL.into()
            }
        );
        assert!(!a.requires_acceptance());
        // Nothing was pinned: no trust-store.json exists.
        assert!(!tmp
            .path()
            .join(crate::plugin::trust_store::TRUST_STORE_FILE_NAME)
            .exists());
    }

    #[test]
    fn assess_trust_tampered_is_blocked() {
        let tmp = tempfile::TempDir::new().unwrap();
        // Sign one content, then swap the manifest bytes so the digest no longer
        // matches — a tampered package.
        use crate::plugin::{
            generate_keypair, sha256_digest, sign_digests, signing_key_from_base64,
        };
        let key = generate_keypair("ACME");
        let digests =
            std::iter::once(("manifest.json".to_owned(), sha256_digest(b"good"))).collect();
        let signing_key = signing_key_from_base64(&key.private_key).unwrap();
        let sig = sign_digests(&signing_key, digests, "t".into());
        let sig_json = serde_json::to_vec(&sig).unwrap();
        let pkg = write_zip(
            tmp.path(),
            "p.termihub-plugin",
            &[("manifest.json", b"EVIL"), ("signature.json", &sig_json)],
        );

        let store = TrustStore::load(tmp.path()).unwrap();
        let a = assess_trust(&pkg, &store);
        assert_eq!(a.level, TrustLevel::Tampered);
        assert!(a.is_blocked());
        assert!(!a.requires_acceptance());
    }

    #[test]
    fn restart_tracker_restarts_up_to_max_then_disables() {
        let mut t = RestartTracker::new();
        assert_eq!(t.state(), RecoveryState::Healthy);

        // Three failures each ask for a restart.
        for attempt in 1..=MAX_RESTART_ATTEMPTS {
            assert_eq!(t.record_failure(), RecoveryAction::Restart);
            assert_eq!(t.state(), RecoveryState::Recovering { attempts: attempt });
        }
        // The fourth failure exceeds the budget → auto-disable, and it latches.
        assert_eq!(t.record_failure(), RecoveryAction::Disable);
        assert!(t.is_disabled());
        assert_eq!(t.record_failure(), RecoveryAction::Disable);
    }

    #[test]
    fn restart_tracker_success_resets_the_counter() {
        let mut t = RestartTracker::with_max(2);
        assert_eq!(t.record_failure(), RecoveryAction::Restart);
        assert_eq!(t.record_failure(), RecoveryAction::Restart);
        // A healthy run resets, so the budget is available again.
        t.record_success();
        assert_eq!(t.state(), RecoveryState::Healthy);
        assert_eq!(t.record_failure(), RecoveryAction::Restart);
        assert_eq!(t.record_failure(), RecoveryAction::Restart);
        assert_eq!(t.record_failure(), RecoveryAction::Disable);
    }
}
