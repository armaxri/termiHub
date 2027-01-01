//! The plugin **management layer**: installed-plugin state and the on-disk
//! layout.
//!
//! Where [`super::package`] and [`super::manifest`] define the *format*
//! contract, [`PluginManager`] owns what is actually installed on this machine:
//! it scans `<app-data>/plugins/`, installs and uninstalls packages, and
//! persists each plugin's enabled/disabled state and settings. It performs
//! **no** code loading — no dynamic
//! libraries, no theme/JS registration. Enabling or disabling a plugin flips
//! persisted state and calls a [`PluginLifecycleHook`] seam that a later
//! plugin-host issue implements; the default hook is a no-op, which is what lets
//! this layer merge independently.
//!
//! # On-disk layout
//!
//! ```text
//! <app-data>/plugins/
//! ├── plugin-state.json      # per-plugin enabled/disabled + install time
//! ├── plugin-settings.json   # per-plugin user configuration
//! ├── <id-a>/                # one directory per installed plugin (extracted)
//! │   ├── manifest.json
//! │   └── …
//! └── <id-b>/
//!     └── manifest.json
//! ```
//!
//! The two JSON files live alongside the per-plugin directories; scanning only
//! considers sub*directories*, so they are skipped naturally.
//!
//! # Concurrency
//!
//! Install and uninstall (and the state/settings mutations behind
//! enable/disable) are serialized by an internal mutex so two concurrent
//! operations cannot race on the same directory or clobber each other's
//! read-modify-write of the state files.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use thiserror::Error;

use crate::util::persist;

use super::manifest::{is_valid_plugin_id, parse_manifest, ApiCompatibility, PluginManifest};
use super::native_trust::{manifest_library_hash, NativeTrustSnapshot};
use super::package::{
    check_entry_count, check_host_platform, check_package_size, read_entry_bounded,
    validate_package, PluginPackageError, MANIFEST_FILE_NAME, MAX_DECOMPRESSED_ENTRY_BYTES,
    MAX_DECOMPRESSED_TOTAL_BYTES, MAX_PACKAGE_ENTRIES,
};
use super::path_placeholders::{resolve_filesystem_paths_for_host, ResolvedFilesystemPath};
use super::plugin_state::{self, PluginStateRecord, StateError, StateStore, VerifiedBackend};
use super::protected_locations::{
    refused_filesystem_paths, ProtectedLocations, RefusedFilesystemPath,
};
use super::security::{assess_trust, TrustAssessment, TrustLevel};
use super::settings_migration::migrate_settings;
use super::signature::{self, PackageSignature, VerifiedArchive};
use super::signer_change::{classify_signer_change, InstalledSigner, PackageSigner, SignerChange};
use super::trust_store::{TrustStore, TrustStoreError, TrustedPublisher};
use super::version_change::{
    classify_version_change, InstalledSnapshot, VersionChange, VersionChangeKind,
};

/// File holding per-plugin enabled/disabled state and install timestamps.
/// File holding per-plugin user settings.
const SETTINGS_FILE_NAME: &str = "plugin-settings.json";

/// The lifecycle state of an installed plugin, as surfaced to the frontend.
///
/// JSON values are the lowercase state names:
/// `installed` / `active` / `disabled` / `error` / `incompatible`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum PluginState {
    /// Extracted and enabled, but not (yet) loaded into a running host — the
    /// resting state before load, and the state an enabled plugin reports when
    /// no host is wired (e.g. the management layer in isolation). Once a host
    /// loads it, it advances to [`Active`].
    ///
    /// [`Active`]: PluginState::Active
    Installed,
    /// Loaded and running: the lifecycle host has activated the plugin (a backend
    /// library, or a frontend-only theme/JS plugin) and its extension points are
    /// live. The management layer promotes an enabled, compatible plugin to this
    /// once the host reports it active
    /// ([`PluginLifecycleHook::is_active`]) — #2234.
    Active,
    /// The user has turned the plugin off; it stays extracted but is not loaded.
    Disabled,
    /// The plugin is enabled but failed — e.g. its lifecycle hook returned an
    /// error. [`InstalledPlugin::error_message`] carries the detail.
    Error,
    /// The plugin's declared `apiVersion` is not compatible with this host, so
    /// it must not be loaded even though it is enabled.
    Incompatible,
}

/// One installed plugin: its trusted manifest plus the management-layer state
/// this crate tracks for it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct InstalledPlugin {
    /// The plugin's validated `manifest.json`.
    pub manifest: PluginManifest,
    /// The plugin's current lifecycle state.
    pub state: PluginState,
    /// Human-readable detail when [`state`](InstalledPlugin::state) is
    /// [`PluginState::Error`], or why the host auto-disabled a
    /// [`PluginState::Disabled`] plugin ("Switched off after 3 crashes", #4184);
    /// `null`/absent otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub error_message: Option<String>,
    /// `true` when the plugin is in [`PluginState::Error`] because its
    /// `manifest.json` no longer parses or validates (#4392), as opposed to a
    /// load failure. Such a plugin is listed under a placeholder manifest, can
    /// never be enabled (only uninstalled), so the UI hides Retry and the empty
    /// manifest fields for it (#4578). Omitted from the wire when `false`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub invalid_manifest: bool,
    /// The manifest's `filesystemPaths` and `filesystemReadPaths` entries
    /// that start with a
    /// `${home}`/`${config}` placeholder, each with the folder it resolves to
    /// on this computer (#4533), so the access summary can show both forms.
    /// Derived on every listing, never persisted; omitted when empty.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<ResolvedFilesystemPath>>", optional))]
    pub resolved_filesystem_paths: Vec<ResolvedFilesystemPath>,
    /// For a native plugin, the trust binding the Settings row renders and
    /// sends back when the user trusts it (#4419): the hash of the library this
    /// host would load and a digest of the access shown above, derived from the
    /// same manifest as this listing. Absent for a non-native plugin, or when
    /// the library cannot be read (it then cannot be trusted).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub trust_snapshot: Option<NativeTrustSnapshot>,
    /// When the plugin was installed, as milliseconds since the Unix epoch.
    #[cfg_attr(test, ts(type = "number"))]
    pub installed_at: u64,
    /// The setting keys an update just reset to their defaults, because the
    /// stored values no longer fit the new version's schema (#6924). Set only
    /// on the plugin an install returns, so the UI can name them; never
    /// persisted and empty in every listing. Omitted when empty.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub reset_settings: Vec<String>,
}

/// The seam through which a later plugin-*host* issue actually loads and unloads
/// plugin code.
///
/// The management layer calls these hooks around the enable/disable/uninstall
/// bookkeeping; the default [`NoopLifecycleHook`] does nothing, which is what
/// lets this layer ship and merge before any host exists. A hook error on
/// enable is surfaced as [`PluginState::Error`] rather than failing the whole
/// operation — the plugin stays enabled but is reported as errored.
pub trait PluginLifecycleHook: Send + Sync {
    /// Called after a plugin is enabled (or on install of an enabled plugin).
    fn on_enable(&self, _plugin: &InstalledPlugin) -> Result<(), String> {
        Ok(())
    }
    /// Called before a plugin is disabled.
    fn on_disable(&self, _id: &str) -> Result<(), String> {
        Ok(())
    }
    /// Called before a plugin's directory is removed (the "shutdown hook").
    fn on_uninstall(&self, _id: &str) -> Result<(), String> {
        Ok(())
    }
    /// Whether the plugin `id` is currently loaded and running in the host.
    ///
    /// This is the seam through which the management layer learns that an
    /// enabled, compatible plugin has actually been activated, so it can promote
    /// it from [`PluginState::Installed`] to [`PluginState::Active`] (#2234). The
    /// default (no host wired) reports `false`, so an enabled plugin rests at
    /// `Installed`; the [`HostLifecycleHook`](super::host::HostLifecycleHook)
    /// reports `true` once [`on_enable`](Self::on_enable) has loaded it,
    /// including for frontend-only plugins that register no backend library.
    fn is_active(&self, _id: &str) -> bool {
        false
    }
}

/// The default no-op [`PluginLifecycleHook`] used until a real host is wired in.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopLifecycleHook;

impl PluginLifecycleHook for NoopLifecycleHook {}

/// Everything that can go wrong in the management layer.
#[derive(Debug, Error)]
pub enum PluginManagerError {
    /// A filesystem operation failed.
    #[error("plugin storage I/O error: {0}")]
    Io(#[from] std::io::Error),

    /// Validating the package to install failed (bad format, incompatible API,
    /// …). Wraps the format-layer error.
    #[error(transparent)]
    Package(#[from] PluginPackageError),

    /// No installed plugin has the given id.
    #[error("no installed plugin with id `{0}`")]
    NotFound(String),

    /// The package archive could not be extracted.
    #[error("failed to extract plugin package: {0}")]
    Extract(String),

    /// A package entry has an unsafe path (absolute or `..`-escaping) — a
    /// zip-slip attempt. The install is refused.
    #[error("plugin package contains an unsafe entry path: `{0}`")]
    UnsafePath(String),

    /// A package entry is a symbolic link. Even when its own path is contained,
    /// an extracted symlink can point outside the plugin directory and be
    /// followed by a later step (or the plugin at runtime), escaping the sandbox.
    /// Such an entry is refused rather than created.
    #[error("plugin package contains a symbolic-link entry: `{0}`")]
    SymlinkEntry(String),

    /// A requested plugin file path escapes the plugin directory.
    #[error("path `{0}` escapes the plugin directory")]
    PathTraversal(String),

    /// A state or settings file could not be (de)serialized.
    #[error("plugin state store error: {0}")]
    Store(String),

    /// The package is from an unverified (unsigned) source and the caller did not
    /// explicitly accept the risk, so installation was refused before extraction
    /// (the install trust gate). See [`PluginManager::assess_trust`].
    #[error("plugin is from an untrusted source and the risk was not accepted")]
    UntrustedSourceNotAccepted,

    /// The package carries a signature that did not verify — treated as tampering.
    /// Installation is refused with no override (`Tampered` is a hard block).
    #[error("plugin signature is invalid; the package may have been tampered with")]
    SignatureTampered,

    /// The publisher trust store could not be read or written.
    #[error("plugin trust store error: {0}")]
    TrustStore(#[from] TrustStoreError),

    /// Installing the package would replace the installed plugin with an older
    /// version, a different build under the same version, or a version that
    /// cannot be compared — and the caller did not confirm it.
    /// Nothing was changed; re-issue the install with
    /// [`InstallOptions::confirm_version_change`] set once the user has agreed.
    /// Carries both versions for the confirmation prompt.
    #[error(
        "installing {} {} over installed {} requires confirmation ({:?})",
        .0.plugin_id,
        .0.incoming_version,
        .0.installed_version.as_deref().unwrap_or("unknown version"),
        .0.kind
    )]
    VersionChangeUnconfirmed(Box<VersionChange>),

    /// Installing the package would replace the installed plugin with one signed
    /// by a **different** key, an **unsigned** package replacing a signed one, or
    /// a package whose installed signer cannot be determined — and the caller did
    /// not confirm it (#3489). Nothing was changed; re-issue the install with
    /// [`InstallOptions::confirm_signer_change`] set once the user has agreed.
    ///
    /// When the same install *also* needs an unconfirmed version change, that
    /// change rides along in `version` so the UI can ask for both in one prompt
    /// (and must then set [`InstallOptions::confirm_version_change`] too).
    #[error(
        "installing {} over the installed copy requires confirmation: the publisher key changed ({:?})",
        .signer.plugin_id,
        .signer.kind
    )]
    SignerChangeUnconfirmed {
        /// Both signer fingerprints and the kind of change.
        signer: Box<SignerChange>,
        /// A pending (unconfirmed) version change for the same install, if any.
        version: Option<Box<VersionChange>>,
    },

    /// The installed plugin's `manifest.json` no longer parses or validates
    /// (e.g. a stricter validation rule landed after it was installed, #4392).
    /// It is listed in the [`PluginState::Error`] state so the user can see
    /// why and uninstall it, but it is never enabled or loaded.
    #[error("plugin `{id}` has an invalid manifest and cannot be loaded: {reason}")]
    InvalidManifest {
        /// The plugin id (its install directory name).
        id: String,
        /// Why the manifest was rejected.
        reason: String,
    },

    /// The package declares `filesystemPaths` entries termiHub refuses on this
    /// computer: its home folder, its own folders, its install folder or a
    /// location whose files run as code outside the sandbox (#7715). The
    /// plugin would fail to load, so the install is refused before anything is
    /// pinned or extracted, with the reasons the install preview shows (#7699).
    #[error("{}", describe_refused(.0))]
    ProtectedFilesystemPath(Vec<RefusedFilesystemPath>),
}

/// One sentence per refused entry, worded like the load-time refusal.
fn describe_refused(refused: &[RefusedFilesystemPath]) -> String {
    refused
        .iter()
        .map(|r| {
            format!(
                "plugin `filesystemPaths` entry `{}` is not allowed: it {}",
                r.declared, r.reason
            )
        })
        .collect::<Vec<_>>()
        .join("; ")
}

/// The protected folders the install gate checks a package's
/// `filesystemPaths` against, when not the host's own (tests use a fake home).
#[derive(Debug, Clone)]
struct ProtectedRoots {
    home: Option<PathBuf>,
    locations: ProtectedLocations,
}

/// The caller's consent flags for [`PluginManager::install_with`].
///
/// Every flag defaults to `false` — the most conservative install: an unsigned
/// package, an unpinned key, and any downgrade / same-version rebuild are all
/// refused until the user explicitly agrees.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct InstallOptions {
    /// The user acknowledged the risk of an unsigned (untrusted) package.
    pub accept_untrusted: bool,
    /// Pin a signed-but-unknown publisher key (trust-on-first-use).
    pub trust_publisher: bool,
    /// The user confirmed replacing the installed plugin with an older version,
    /// a different build of the same version, or an uncomparable version.
    /// Without it such an install is refused with
    /// [`PluginManagerError::VersionChangeUnconfirmed`].
    pub confirm_version_change: bool,
    /// The user confirmed replacing the installed plugin with a package signed
    /// by a different key, an unsigned package replacing a signed one, or a
    /// package whose installed signer is unknown (#3489). Without it such an
    /// install is refused with [`PluginManagerError::SignerChangeUnconfirmed`].
    pub confirm_signer_change: bool,
}

/// The schema version of `plugin-settings.json` this build reads and writes
/// (#4334). An unversioned file is the original v1 shape.
const SETTINGS_VERSION: u32 = 1;

/// The whole `plugin-settings.json` document: per-plugin free-form settings.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct SettingsStore {
    /// Schema version, gated by [`crate::util::persist`]; absent → v1.
    #[serde(default = "settings_version")]
    version: u32,
    /// Settings objects keyed by plugin id.
    #[serde(default)]
    plugins: BTreeMap<String, Map<String, Value>>,
    /// Unknown top-level fields, carried forward unchanged.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

fn settings_version() -> u32 {
    SETTINGS_VERSION
}

impl Default for SettingsStore {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            plugins: BTreeMap::new(),
            extra: Map::new(),
        }
    }
}

/// Owns the installed-plugin directory and its state; the entry point for the
/// Tauri command layer.
pub struct PluginManager {
    /// The `<app-data>/plugins/` root.
    root: PathBuf,
    /// Serializes install/uninstall/state mutations against each other.
    lock: Mutex<()>,
    /// The loading seam; a no-op until a host issue supplies a real one.
    hook: Arc<dyn PluginLifecycleHook>,
    /// The protected folders the install gate checks against; `None` means
    /// the host's own, the same ones the plugin host checks at load (#7715).
    protected: Option<ProtectedRoots>,
}

impl PluginManager {
    /// Create a manager rooted at `plugins_root` (`<app-data>/plugins/`), using
    /// the no-op lifecycle hook.
    ///
    /// The directory is created lazily on first write; it does not need to exist
    /// yet.
    pub fn new(plugins_root: impl Into<PathBuf>) -> Self {
        Self::with_hook(plugins_root, Arc::new(NoopLifecycleHook))
    }

    /// Create a manager with an explicit [`PluginLifecycleHook`] — used by the
    /// later plugin-host issue to wire in real loading.
    pub fn with_hook(plugins_root: impl Into<PathBuf>, hook: Arc<dyn PluginLifecycleHook>) -> Self {
        Self {
            root: plugins_root.into(),
            lock: Mutex::new(()),
            hook,
            protected: None,
        }
    }

    /// Check installs against the home folder `home` and the protected
    /// `locations` instead of the host's own (#7715). Tests use it with a fake
    /// home; the app keeps the host's, which the plugin host checks at load.
    #[must_use]
    pub fn with_protected_locations(
        mut self,
        home: Option<PathBuf>,
        locations: ProtectedLocations,
    ) -> Self {
        self.protected = Some(ProtectedRoots { home, locations });
        self
    }

    /// The `filesystemPaths` entries of `manifest` the plugin host would refuse
    /// to load, each with its reason (#7699). Empty when it would load.
    pub fn refused_filesystem_paths(
        &self,
        manifest: &PluginManifest,
    ) -> Vec<RefusedFilesystemPath> {
        match &self.protected {
            Some(p) => {
                refused_filesystem_paths(manifest, &self.root, p.home.as_deref(), &p.locations)
            }
            None => refused_filesystem_paths(
                manifest,
                &self.root,
                crate::config::home_directory().as_deref(),
                &ProtectedLocations::for_host(),
            ),
        }
    }

    /// The `<app-data>/plugins/` root this manager owns.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Validate a `.termihub-plugin` package without installing it, returning
    /// its trusted manifest. [`validate_package`] plus the host-platform check
    /// — so the install preview already reports a multi-platform
    /// package that lacks this platform — behind a single command entry point.
    pub fn validate(&self, package_path: &Path) -> Result<PluginManifest, PluginPackageError> {
        let manifest = validate_package(package_path)?;
        check_host_platform(&manifest)?;
        Ok(manifest)
    }

    /// Scan the plugins root and return every installed plugin, sorted by id.
    ///
    /// Each sub*directory* with a readable, valid `manifest.json` becomes an
    /// [`InstalledPlugin`]; its state is derived from API compatibility and the
    /// persisted enabled/disabled flag. Directories without a `manifest.json`
    /// are skipped (they were never installed through this manager).
    ///
    /// A plugin whose `manifest.json` exists but no longer parses or validates
    /// (e.g. installed before a validation rule was tightened) is **not**
    /// hidden: it is listed as [`PluginState::Error`] with the rejection reason
    /// as its message, under a placeholder manifest carrying only its id (the
    /// directory name) and a leniently-read name/version/author (#4392). It is
    /// never loaded and cannot be enabled, but it can be uninstalled.
    pub fn list(&self) -> Result<Vec<InstalledPlugin>, PluginManagerError> {
        if !self.root.exists() {
            return Ok(Vec::new());
        }
        let state = self.read_state_store()?;
        let mut out = Vec::new();
        for entry in std::fs::read_dir(&self.root)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let dir = entry.path();
            match read_listed_manifest(&dir) {
                ListedManifest::Valid(manifest) => {
                    out.push(self.installed_plugin_from(manifest, &state, &dir));
                }
                ListedManifest::Invalid(invalid) => {
                    out.push(invalid_plugin_from(invalid, &state, &dir));
                }
                ListedManifest::Absent => {}
            }
        }
        out.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
        Ok(out)
    }

    /// Look up a single installed plugin by id.
    ///
    /// Like [`list`](Self::list), a plugin whose manifest no longer validates is
    /// returned in the [`PluginState::Error`] state rather than reported missing.
    pub fn get(&self, id: &str) -> Result<InstalledPlugin, PluginManagerError> {
        if !is_valid_plugin_id(id) {
            return Err(PluginManagerError::NotFound(id.into()));
        }
        let dir = self.plugin_dir(id);
        match read_listed_manifest(&dir) {
            ListedManifest::Valid(manifest) => {
                let state = self.read_state_store()?;
                Ok(self.installed_plugin_from(manifest, &state, &dir))
            }
            ListedManifest::Invalid(invalid) => {
                let state = self.read_state_store()?;
                Ok(invalid_plugin_from(invalid, &state, &dir))
            }
            ListedManifest::Absent => Err(PluginManagerError::NotFound(id.into())),
        }
    }

    /// Assess how much a `.termihub-plugin` package can be trusted before
    /// installing it: open it, verify any embedded signature, and consult the
    /// publisher trust store (see
    /// `docs/architecture/plugins.md#signing-and-the-trust-store`).
    ///
    /// Reports [`TrustLevel::Verified`](super::TrustLevel::Verified) for a signed
    /// package whose key is trusted, [`TrustLevel::Signed`](super::TrustLevel::Signed)
    /// for a valid but unknown key (offer trust-on-first-use),
    /// [`TrustLevel::Untrusted`](super::TrustLevel::Untrusted) for an unsigned one
    /// (the `accept_untrusted` gate), and
    /// [`TrustLevel::Tampered`](super::TrustLevel::Tampered) for an invalid
    /// signature (blocked). A trust store that cannot be read degrades safely to
    /// bundled-only, so a corrupt file never makes an untrusted key read trusted.
    #[must_use]
    pub fn assess_trust(&self, package_path: &Path) -> TrustAssessment {
        let store =
            TrustStore::load(&self.root).unwrap_or_else(|_| TrustStore::bundled_only(&self.root));
        assess_trust(package_path, &store)
    }

    /// Every trusted publisher key (bundled and user-pinned), for the Trusted
    /// Publishers settings group.
    pub fn trusted_publishers(&self) -> Result<Vec<TrustedPublisher>, PluginManagerError> {
        Ok(TrustStore::load(&self.root)?.list())
    }

    /// Pin a publisher key into the trust store (a manual add from Settings, or a
    /// direct trust-on-first-use accept outside an install).
    pub fn pin_publisher(
        &self,
        key_id: &str,
        public_key: &str,
        label: &str,
    ) -> Result<(), PluginManagerError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut store = TrustStore::load(&self.root)?;
        store.pin(key_id, public_key, label)?;
        Ok(())
    }

    /// Revoke (remove) a user-pinned publisher key. Bundled keys cannot be
    /// revoked; an unknown key id is a no-op. Does not uninstall already-installed
    /// plugins — it only affects future install/update gates.
    pub fn revoke_publisher(&self, key_id: &str) -> Result<(), PluginManagerError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut store = TrustStore::load(&self.root)?;
        store.revoke(key_id)?;
        Ok(())
    }

    /// Run `change` on the native-plugin trust store under the manager's lock
    /// (#10041), so two writers of `native-plugin-trust.json` cannot load the
    /// same copy and save over each other's change. The store is loaded after
    /// the lock is taken.
    ///
    /// `change` must not call back into a locking method of this manager
    /// (`enable`, `load_enabled_plugins`, …): the lock is not re-entrant.
    pub fn update_native_trust<R>(
        &self,
        change: impl FnOnce(&mut super::native_trust::NativeTrustStore) -> R,
    ) -> R {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut store = super::native_trust::NativeTrustStore::load(&self.root);
        change(&mut store)
    }

    /// Install a plugin from a `.termihub-plugin` package.
    ///
    /// Validates the package (format + API compatibility), extracts it into
    /// `plugins/<id>/` (replacing any prior install of the same id), records it
    /// as enabled, and runs the enable hook. Serialized against other
    /// install/uninstall operations.
    ///
    /// The install is gated on the package's assessed trust:
    ///
    /// * **Tampered** (invalid signature) → refused with
    ///   [`PluginManagerError::SignatureTampered`], no override;
    /// * **Untrusted** (unsigned) → requires `accept_untrusted = true`, else
    ///   [`PluginManagerError::UntrustedSourceNotAccepted`];
    /// * **Signed** (valid, unknown key) → installed; if `trust_publisher` is
    ///   `true` the signing key is pinned to the trust store (trust-on-first-use);
    /// * **Verified** (valid, trusted key) → installed with no risk gate.
    ///
    /// All gates are checked **before** anything is extracted.
    ///
    /// Equivalent to [`install_with`](Self::install_with) with
    /// `confirm_version_change = false`: a downgrade or same-version rebuild is
    /// refused with [`PluginManagerError::VersionChangeUnconfirmed`].
    pub fn install(
        &self,
        package_path: &Path,
        accept_untrusted: bool,
        trust_publisher: bool,
    ) -> Result<InstalledPlugin, PluginManagerError> {
        self.install_with(
            package_path,
            InstallOptions {
                accept_untrusted,
                trust_publisher,
                confirm_version_change: false,
                confirm_signer_change: false,
            },
        )
    }

    /// Install a plugin from a `.termihub-plugin` package with explicit consent
    /// flags — see [`install`](Self::install) for the trust gate.
    ///
    /// In addition to the trust gate, an install that would **replace** an
    /// installed plugin is version-gated: a downgrade, a different
    /// build under the same version, or a version that cannot be compared is
    /// refused with [`PluginManagerError::VersionChangeUnconfirmed`] (carrying
    /// both versions) unless [`InstallOptions::confirm_version_change`] is set.
    /// Fresh installs, upgrades, and byte-identical reinstalls proceed. The
    /// version gate runs under the install lock, before anything is pinned or
    /// extracted.
    ///
    /// It is also signer-gated (#3489): replacing a plugin signed by key A with a
    /// package signed by key B, an unsigned package, or over an installed copy
    /// whose signer is unknown is refused with
    /// [`PluginManagerError::SignerChangeUnconfirmed`] (carrying both
    /// fingerprints, plus any still-pending version change) unless
    /// [`InstallOptions::confirm_signer_change`] is set. The same key, a newly
    /// signed replacement for an unsigned install, and unsigned-over-unsigned
    /// proceed; the incoming signer is recorded for the next comparison.
    pub fn install_with(
        &self,
        package_path: &Path,
        options: InstallOptions,
    ) -> Result<InstalledPlugin, PluginManagerError> {
        let InstallOptions {
            accept_untrusted,
            trust_publisher,
            confirm_version_change,
            confirm_signer_change,
        } = options;
        // Reject an oversize (compressed) package up front, before trust
        // assessment opens and reads the archive. The compressed-size gate used to
        // live only inside `validate_package`, which runs *after* the trust gate —
        // so trust assessment would decompress an unbounded archive first (#2046).
        // Per-entry decompression is separately bounded while reading.
        check_package_size(package_path)?;

        // Trust gate: assessed before touching the
        // package. A tampered signature is a hard block; an unsigned package needs
        // the risk accepted; signed/verified proceed.
        let assessment = self.assess_trust(package_path);
        if assessment.is_blocked() {
            return Err(PluginManagerError::SignatureTampered);
        }
        if matches!(assessment.level, TrustLevel::Untrusted) && !accept_untrusted {
            return Err(PluginManagerError::UntrustedSourceNotAccepted);
        }

        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());

        let manifest = validate_package(package_path)?;
        // A multi-platform package without this host's platform is refused
        // before anything is pinned or extracted.
        check_host_platform(&manifest)?;
        // A package declaring a protected folder would fail to load (#7683), so
        // no install path may put it on disk (#7715): refused here, under the
        // lock and before anything is pinned or extracted, for every caller.
        let refused = self.refused_filesystem_paths(&manifest);
        if !refused.is_empty() {
            tracing::warn!(
                plugin_id = %manifest.id,
                refused = ?refused.iter().map(|r| &r.declared).collect::<Vec<_>>(),
                "plugin install refused: it declares a protected filesystem path"
            );
            return Err(PluginManagerError::ProtectedFilesystemPath(refused));
        }
        let id = manifest.id.clone();
        let dest = self.plugin_dir(&id);

        // Version gate: replacing an installed plugin with an older or
        // different same-version build needs explicit confirmation. Checked under
        // the lock so the installed copy cannot change between compare and swap.
        let package_sha256 = signature::sha256_file(package_path)?;
        let change = self.classify_against_installed(&manifest, &package_sha256)?;
        let version_pending = change.requires_confirmation() && !confirm_version_change;

        // Signer gate (#3489): replacing a signed plugin with a package from a
        // different key, or with an unsigned package, needs its own explicit
        // confirmation. The incoming signer is the key the trust gate verified
        // (and extraction below re-binds to), so it cannot be swapped afterwards.
        let incoming_signer = PackageSigner::from_key_id(match &assessment.level {
            TrustLevel::Verified { .. } | TrustLevel::Signed { .. } => assessment.key_id.as_deref(),
            TrustLevel::Untrusted | TrustLevel::Tampered => None,
        });
        let signer_change = self.classify_signer_against_installed(&manifest, &incoming_signer)?;
        if signer_change.requires_confirmation() {
            if !confirm_signer_change {
                tracing::info!(
                    plugin_id = %signer_change.plugin_id,
                    installed_key_id = signer_change.installed_key_id.as_deref().unwrap_or("none"),
                    incoming_key_id = signer_change.incoming_key_id.as_deref().unwrap_or("unsigned"),
                    kind = ?signer_change.kind,
                    "plugin install refused pending publisher-key-change confirmation"
                );
                return Err(PluginManagerError::SignerChangeUnconfirmed {
                    signer: Box::new(signer_change),
                    version: version_pending.then(|| Box::new(change)),
                });
            }
            tracing::warn!(
                plugin_id = %signer_change.plugin_id,
                installed_key_id = signer_change.installed_key_id.as_deref().unwrap_or("none"),
                incoming_key_id = signer_change.incoming_key_id.as_deref().unwrap_or("unsigned"),
                kind = ?signer_change.kind,
                "replacing installed plugin with a confirmed publisher-key change"
            );
        }

        if change.requires_confirmation() {
            if !confirm_version_change {
                tracing::info!(
                    plugin_id = %change.plugin_id,
                    installed_version = change.installed_version.as_deref().unwrap_or("unknown"),
                    incoming_version = %change.incoming_version,
                    kind = ?change.kind,
                    "plugin install refused pending version-change confirmation"
                );
                return Err(PluginManagerError::VersionChangeUnconfirmed(Box::new(
                    change,
                )));
            }
            tracing::warn!(
                plugin_id = %change.plugin_id,
                installed_version = change.installed_version.as_deref().unwrap_or("unknown"),
                incoming_version = %change.incoming_version,
                kind = ?change.kind,
                "replacing installed plugin with a confirmed downgrade / different build"
            );
        }

        // Trust-on-first-use: pin the signing key when the user opted in on a
        // signed-but-unknown package, labelling it with the manifest's author
        // (the pinned key is shown under the plugin's author).
        // Done before extraction so a pin failure aborts before anything lands.
        if trust_publisher {
            if let TrustLevel::Signed { key_id } = &assessment.level {
                if let Some(public_key) = &assessment.public_key {
                    let mut store = TrustStore::load(&self.root)?;
                    store.pin(key_id, public_key, &manifest.author)?;
                }
            }
        }

        std::fs::create_dir_all(&self.root)?;

        // Extract into a staging directory on the same filesystem, then swap it
        // into place, so a failed extraction never leaves a half-written plugin
        // dir behind.
        //
        // The trust gate above assessed a *separate* open of the package; the
        // extractor re-opens the path and must bind the bytes it writes to what was
        // verified, or a swap between the two opens (verify-then-use TOCTOU) would
        // land unsigned/attacker bytes on disk (#2045). For a signed/verified
        // package we hand the extractor the signer's fingerprint it must still see;
        // an unsigned (accepted-risk) package has no signature to bind to.
        let expected_key_id = match &assessment.level {
            TrustLevel::Verified { .. } | TrustLevel::Signed { .. } => assessment.key_id.as_deref(),
            TrustLevel::Untrusted | TrustLevel::Tampered => None,
        };
        let staging = self.root.join(format!(".staging-{id}"));
        if staging.exists() {
            std::fs::remove_dir_all(&staging)?;
        }
        let extract_result = extract_package(package_path, &staging, expected_key_id);
        if let Err(e) = extract_result {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(e);
        }
        if dest.exists() {
            std::fs::remove_dir_all(&dest)?;
        }
        std::fs::rename(&staging, &dest)?;

        // Settings migration: replacing an installed copy with a
        // different version reconciles the stored settings against the new
        // manifest's declared schema — values that still fit carry over, the rest
        // are dropped so the new defaults apply. A fresh install has nothing
        // stored and a byte-identical reinstall changes no schema.
        // The dropped keys are returned on the plugin so the UI can name the
        // settings that went back to their defaults (#6924).
        let reset_settings = if matches!(
            change.kind,
            VersionChangeKind::Fresh | VersionChangeKind::Reinstall
        ) {
            Vec::new()
        } else {
            self.migrate_stored_settings(&manifest)?
        };

        // Bind the installed backend library out of band (#2796): its digest, and
        // whether its signing key is trusted as of this install, are recorded in
        // `plugin-state.json` — outside the plugin directory an attacker would
        // rewrite — so the host refuses a load whose library no longer matches.
        let signer_trusted = incoming_signer.key_id().is_some_and(|key_id| {
            TrustStore::load(&self.root).is_ok_and(|store| store.is_trusted(key_id))
        });
        let verified_backend = installed_backend_binding(&dest, &manifest, signer_trusted)?;

        // Record the enabled state with the install timestamp. A fresh install
        // starts enabled; replacing an installed copy keeps its enabled flag, so
        // an update never turns a disabled plugin back on (#6924). A plugin the
        // host turned off keeps its reason while it stays off.
        let replaces_installed = !matches!(change.kind, VersionChangeKind::Fresh);
        let (enabled, state) = plugin_state::update(&self.root, |state| {
            let prior = state
                .plugins
                .get(&id)
                .filter(|_| replaces_installed)
                .map(|r| (r.enabled, r.auto_disabled_reason.clone()));
            let (enabled, auto_disabled_reason) = match prior {
                Some((false, reason)) => (false, reason),
                _ => (true, None),
            };
            state.plugins.insert(
                id.clone(),
                PluginStateRecord {
                    enabled,
                    installed_at: now_millis(),
                    package_sha256: Some(package_sha256),
                    signer: Some(incoming_signer),
                    verified_backend,
                    auto_disabled_reason,
                    extra: Map::new(),
                },
            );
            enabled
        })?;

        let mut plugin = self.installed_plugin_from(manifest, &state, &dest);
        plugin.reset_settings = reset_settings;
        // A plugin that stays disabled is not loaded; an enabled one is
        // (re)loaded, which replaces a running previous version.
        if enabled {
            match self.hook.on_enable(&plugin) {
                Ok(()) => self.reflect_activation(&mut plugin),
                Err(msg) => {
                    plugin.state = PluginState::Error;
                    plugin.error_message = Some(msg);
                }
            }
        }
        Ok(plugin)
    }

    /// Uninstall a plugin by id: run its shutdown hook, remove its directory,
    /// and drop its persisted state and settings. Serialized against other
    /// install/uninstall operations. Idempotent-ish: a missing directory is a
    /// [`PluginManagerError::NotFound`].
    pub fn uninstall(&self, id: &str) -> Result<(), PluginManagerError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());

        let dir = self.plugin_dir(id);
        if !dir.exists() {
            return Err(PluginManagerError::NotFound(id.into()));
        }

        // Shutdown hook first (no-op today); a hook failure must not strand the
        // plugin on disk, so we log-and-continue rather than abort.
        let _ = self.hook.on_uninstall(id);

        std::fs::remove_dir_all(&dir)?;
        // The plugin's private data directory (ABI 1.1 host context, #3576)
        // survives updates but not an uninstall.
        super::host_context::remove_plugin_data_dir(&self.root, id)?;
        // Its TLS root snapshot (Windows, #4811), regenerated at every start.
        super::sandbox::remove_tls_roots_snapshot(&self.root, id)?;
        // Its Windows sandbox profile (the per-plugin AppContainer, #4187).
        #[cfg(windows)]
        super::sandbox::remove_app_container_profile(id);

        // The directory is gone, so the plugin is uninstalled; a record left
        // behind by a refused write (a newer or unbackable file) is harmless —
        // a scan only lists directories — so these never fail the uninstall.
        if let Err(e) = plugin_state::update(&self.root, |state| state.plugins.remove(id)) {
            tracing::warn!(plugin_id = %id, "could not drop the plugin's state record: {e}");
        }
        let settings = self.read_settings_store().and_then(|mut settings| {
            settings.plugins.remove(id);
            self.write_settings_store(&settings)
        });
        if let Err(e) = settings {
            tracing::warn!(plugin_id = %id, "could not drop the plugin's settings: {e}");
        }

        // Its native-plugin trust acknowledgment (#4294): a later
        // reinstall under the same id must be trusted again, never inherit it.
        super::native_trust::NativeTrustStore::load(&self.root)
            .revoke(id)
            .map_err(|e| match e {
                super::native_trust::NativeTrustError::Io(io) => PluginManagerError::Io(io),
                other => PluginManagerError::Store(other.to_string()),
            })?;

        Ok(())
    }

    /// Enable a plugin, persisting the flag and running the enable hook. Returns
    /// the refreshed [`InstalledPlugin`].
    pub fn enable(&self, id: &str) -> Result<InstalledPlugin, PluginManagerError> {
        self.set_enabled(id, true)
    }

    /// Disable a plugin, persisting the flag and running the disable hook.
    pub fn disable(&self, id: &str) -> Result<InstalledPlugin, PluginManagerError> {
        self.set_enabled(id, false)
    }

    /// Auto-disable every installed plugin that has become **incompatible** with
    /// the current host plugin-API version while it was still enabled, and return
    /// the ids that were disabled so the caller can notify the user.
    ///
    /// When an app update changes the plugin API version, incompatible plugins
    /// are auto-disabled with a notification: run
    /// it at startup after a host upgrade. An incompatible plugin is never loaded
    /// regardless (its derived state is [`PluginState::Incompatible`]); this also
    /// flips the *persisted* enabled flag off so the plugin does not silently
    /// re-activate if a later host once again supports its API version. Idempotent:
    /// a second run finds nothing to disable.
    pub fn reconcile_compatibility(&self) -> Result<Vec<String>, PluginManagerError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());

        if !self.root.exists() {
            return Ok(Vec::new());
        }
        let incompatible: Vec<String> = installed_manifests(&self.root)
            .into_iter()
            .filter(|(_, m)| m.api_compatibility() == ApiCompatibility::Incompatible)
            .map(|(_, m)| m.id)
            .collect();
        if incompatible.is_empty() {
            return Ok(Vec::new());
        }
        let (mut disabled, _) = plugin_state::update(&self.root, |state| {
            let mut disabled = Vec::new();
            for id in &incompatible {
                if let Some(record) = state.plugins.get_mut(id) {
                    if record.enabled {
                        record.enabled = false;
                        disabled.push(id.clone());
                    }
                }
            }
            disabled
        })?;
        disabled.sort();
        Ok(disabled)
    }

    /// Load every installed plugin whose persisted state is **enabled and
    /// compatible**, through the same lifecycle-hook `on_enable` path a fresh
    /// enable uses. Call this once at startup, after the host is wired in.
    ///
    /// The management layer restores each plugin's persisted enabled flag during
    /// its scan but does **no** loading, so without this an already-enabled
    /// plugin sits un-loaded until the user toggles it off/on — its
    /// connection type never gets registered, and a persisted connection of that
    /// type cannot resolve after a restart. This drives the host's load path for
    /// each enabled plugin so its `ConnectionType` is registered automatically.
    ///
    /// Only plugins the scan resolves to [`PluginState::Installed`] (enabled *and*
    /// compatible) are loaded: disabled plugins are skipped, and an incompatible
    /// plugin is never loaded regardless of its flag (run
    /// [`reconcile_compatibility`](Self::reconcile_compatibility) first to
    /// auto-disable ones that became incompatible). A plugin whose load **fails**
    /// surfaces as [`PluginState::Error`] in the returned vector rather than
    /// aborting startup — it stays installed and enabled, and is retried on the
    /// next launch or an explicit re-enable.
    ///
    /// Returns every plugin it attempted to load, each with its state reflecting
    /// the outcome ([`PluginState::Active`] once the host has loaded it —
    /// [`PluginState::Installed`] if no host is wired — and
    /// [`PluginState::Error`] on failure), so the caller can notify the user of
    /// any that failed.
    pub fn load_enabled_plugins(&self) -> Result<Vec<InstalledPlugin>, PluginManagerError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());

        let mut attempted = Vec::new();
        for mut plugin in self.list()? {
            // `list()` resolves an enabled+compatible plugin to `Installed`, a
            // disabled one to `Disabled`, and an incompatible one to
            // `Incompatible`. Only the first should be loaded — this naturally
            // honors both the persisted flag and API compatibility.
            if plugin.state != PluginState::Installed {
                continue;
            }
            match self.hook.on_enable(&plugin) {
                Ok(()) => self.reflect_activation(&mut plugin),
                Err(msg) => {
                    plugin.state = PluginState::Error;
                    plugin.error_message = Some(msg);
                }
            }
            attempted.push(plugin);
        }
        Ok(attempted)
    }

    fn set_enabled(&self, id: &str, enabled: bool) -> Result<InstalledPlugin, PluginManagerError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());

        let dir = self.plugin_dir(id);
        let manifest = match read_listed_manifest(&dir) {
            ListedManifest::Valid(manifest) => manifest,
            // Never enable (or load) a plugin whose manifest fails validation —
            // fail closed with the reason, leaving its persisted flag untouched.
            ListedManifest::Invalid(invalid) => {
                return Err(PluginManagerError::InvalidManifest {
                    id: id.into(),
                    reason: invalid.reason,
                });
            }
            ListedManifest::Absent => return Err(PluginManagerError::NotFound(id.into())),
        };

        let ((), state) = plugin_state::update(&self.root, |state| {
            let record = state
                .plugins
                .entry(id.to_string())
                .or_insert_with(|| PluginStateRecord {
                    enabled,
                    installed_at: now_millis(),
                    ..PluginStateRecord::default()
                });
            record.enabled = enabled;
            if enabled {
                // Re-enabling clears an auto-disable (#4184); the host starts
                // the plugin with a fresh crash budget.
                record.auto_disabled_reason = None;
            }
        })?;

        let mut plugin = self.installed_plugin_from(manifest, &state, &dir);

        // Run the loading seam. Compatibility is decided before the hook: an
        // incompatible plugin must not be loaded regardless of the flag.
        if plugin.state != PluginState::Incompatible {
            let hook_result = if enabled {
                self.hook.on_enable(&plugin)
            } else {
                self.hook.on_disable(id)
            };
            match hook_result {
                Ok(()) if enabled => self.reflect_activation(&mut plugin),
                Ok(()) => {}
                Err(msg) => {
                    plugin.state = PluginState::Error;
                    plugin.error_message = Some(msg);
                }
            }
        }
        Ok(plugin)
    }

    /// Reconcile `manifest.id`'s stored settings against `manifest`'s declared
    /// schema ([`migrate_settings`]), persisting only when something was dropped.
    /// Returns the dropped keys (sorted), empty when nothing changed.
    fn migrate_stored_settings(
        &self,
        manifest: &PluginManifest,
    ) -> Result<Vec<String>, PluginManagerError> {
        let mut store = self.read_settings_store()?;
        let Some(stored) = store.plugins.remove(&manifest.id) else {
            return Ok(Vec::new());
        };
        let migration = migrate_settings(stored, manifest.settings.as_ref());
        if migration.dropped.is_empty() {
            return Ok(Vec::new());
        }
        tracing::info!(
            plugin_id = %manifest.id,
            version = %manifest.version,
            dropped = ?migration.dropped,
            "dropped plugin settings that no longer fit the updated manifest schema"
        );
        if !migration.kept.is_empty() {
            store.plugins.insert(manifest.id.clone(), migration.kept);
        }
        self.write_settings_store(&store)?;
        Ok(migration.dropped)
    }

    /// Return a plugin's stored settings (the raw persisted object, empty if the
    /// user has set none). Schema defaults live in the manifest and are applied
    /// by the caller.
    pub fn get_settings(&self, id: &str) -> Result<Map<String, Value>, PluginManagerError> {
        if !self.plugin_dir(id).exists() {
            return Err(PluginManagerError::NotFound(id.into()));
        }
        let settings = self.read_settings_store()?;
        Ok(settings.plugins.get(id).cloned().unwrap_or_default())
    }

    /// Replace a plugin's stored settings with `values`.
    pub fn update_settings(
        &self,
        id: &str,
        values: Map<String, Value>,
    ) -> Result<(), PluginManagerError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());

        if !self.plugin_dir(id).exists() {
            return Err(PluginManagerError::NotFound(id.into()));
        }
        let mut settings = self.read_settings_store()?;
        settings.plugins.insert(id.to_string(), values);
        self.write_settings_store(&settings)?;
        Ok(())
    }

    /// Read a file from inside an installed plugin's directory. `relative` is a
    /// path *within* `plugins/<id>/`; absolute or `..`-escaping paths are
    /// refused. This is the helper the (later) theme/JS loaders use to pull
    /// asset bytes out of an installed plugin.
    pub fn read_file(&self, id: &str, relative: &str) -> Result<Vec<u8>, PluginManagerError> {
        // `id` reaches this method from the renderer over IPC (the
        // `read_plugin_file` command), so it is untrusted. Re-validate it with
        // the same slug rule enforced at manifest time before it is joined into
        // a filesystem path — otherwise a traversing id (`..`, separators) would
        // escape the plugin root and turn this into an arbitrary-file read.
        if !is_valid_plugin_id(id) {
            return Err(PluginManagerError::PathTraversal(id.into()));
        }
        let dir = self.plugin_dir(id);
        if !dir.exists() {
            return Err(PluginManagerError::NotFound(id.into()));
        }
        let safe = safe_relative(relative)
            .ok_or_else(|| PluginManagerError::PathTraversal(relative.into()))?;
        let full = dir.join(safe);
        Ok(std::fs::read(full)?)
    }

    // --- internal helpers -------------------------------------------------

    /// Classify installing `manifest` (whose package digest is `package_sha256`)
    /// against the currently installed plugin of the same id. The caller holds
    /// the install lock.
    fn classify_against_installed(
        &self,
        manifest: &PluginManifest,
        package_sha256: &str,
    ) -> Result<VersionChange, PluginManagerError> {
        let dir = self.plugin_dir(&manifest.id);
        let installed_manifest = read_manifest(&dir);
        let state = self.read_state_store()?;
        let recorded_hash = state
            .plugins
            .get(&manifest.id)
            .and_then(|r| r.package_sha256.as_deref());
        let snapshot = match &installed_manifest {
            Some(m) => InstalledSnapshot::Present {
                version: &m.version,
                package_sha256: recorded_hash,
            },
            // A directory with no readable manifest is an installed-but-unknown
            // plugin: fail closed to "confirm" rather than treat it as fresh.
            None if dir.exists() => InstalledSnapshot::Unreadable,
            None => InstalledSnapshot::Absent,
        };
        let kind = classify_version_change(snapshot, &manifest.version, package_sha256);
        Ok(VersionChange {
            plugin_id: manifest.id.clone(),
            plugin_name: manifest.name.clone(),
            installed_version: installed_manifest.map(|m| m.version),
            incoming_version: manifest.version.clone(),
            kind,
        })
    }

    /// Classify installing a package signed by `incoming` (or unsigned) against
    /// the signer of the currently installed plugin of the same id (#3489). The
    /// caller holds the install lock.
    ///
    /// The installed signer comes from the state record when one was written;
    /// installs that predate the record fall back to the `signature.json` that
    /// extraction left in the plugin directory (its absence means the installed
    /// package was unsigned). A `signature.json` that cannot be read or parsed
    /// makes the installed signer unknown, which fails closed to "confirm".
    fn classify_signer_against_installed(
        &self,
        manifest: &PluginManifest,
        incoming: &PackageSigner,
    ) -> Result<SignerChange, PluginManagerError> {
        let dir = self.plugin_dir(&manifest.id);
        let state = self.read_state_store()?;
        let recorded = state
            .plugins
            .get(&manifest.id)
            .and_then(|r| r.signer.clone());
        let fallback;
        let installed = if !dir.exists() {
            InstalledSigner::Absent
        } else if let Some(signer) = &recorded {
            InstalledSigner::Known(signer)
        } else {
            fallback = installed_signer_from_dir(&dir);
            match &fallback {
                Some(signer) => InstalledSigner::Known(signer),
                None => InstalledSigner::Unknown,
            }
        };
        let installed_key_id = match installed {
            InstalledSigner::Known(s) => s.key_id().map(str::to_owned),
            InstalledSigner::Absent | InstalledSigner::Unknown => None,
        };
        let kind = classify_signer_change(installed, incoming);
        Ok(SignerChange {
            plugin_id: manifest.id.clone(),
            plugin_name: manifest.name.clone(),
            installed_key_id,
            incoming_key_id: incoming.key_id().map(str::to_owned),
            kind,
        })
    }

    /// Absolute directory for a plugin id. The id is validated at manifest time
    /// to a filesystem-safe slug, so it cannot contain separators.
    fn plugin_dir(&self, id: &str) -> PathBuf {
        self.root.join(id)
    }

    /// Promote a just-enabled plugin to [`PluginState::Active`] if the lifecycle
    /// host now reports it loaded (#2234). Called after a successful `on_enable`;
    /// a no-op when the plugin is not resting at [`PluginState::Installed`] or no
    /// host is wired (the default hook reports every plugin inactive, so the
    /// management layer alone rests an enabled plugin at `Installed`).
    fn reflect_activation(&self, plugin: &mut InstalledPlugin) {
        if plugin.state == PluginState::Installed && self.hook.is_active(&plugin.manifest.id) {
            plugin.state = PluginState::Active;
        }
    }

    /// Build an [`InstalledPlugin`], deriving its state from API compatibility,
    /// the persisted enabled flag, and — for an enabled, compatible plugin —
    /// whether the lifecycle host reports it active (#2234).
    fn installed_plugin_from(
        &self,
        manifest: PluginManifest,
        state: &StateStore,
        dir: &Path,
    ) -> InstalledPlugin {
        let record = state.plugins.get(&manifest.id);
        let enabled = record.map(|r| r.enabled).unwrap_or(true);
        let installed_at = record
            .map(|r| r.installed_at)
            .unwrap_or_else(|| dir_install_time(dir));

        let plugin_state = if manifest.api_compatibility() == ApiCompatibility::Incompatible {
            PluginState::Incompatible
        } else if enabled {
            // Enabled and compatible: `active` once the host has actually loaded
            // it (a backend library, or a frontend-only theme/JS plugin), else
            // `installed` — the resting state before load, or when no host is
            // wired (#2234).
            if self.hook.is_active(&manifest.id) {
                PluginState::Active
            } else {
                PluginState::Installed
            }
        } else {
            PluginState::Disabled
        };

        // An auto-disabled plugin (#4184) is `Disabled` with the reason, so the
        // plugin list can say "Switched off after 3 crashes" next to Switch on.
        let error_message = match plugin_state {
            PluginState::Disabled => record.and_then(|r| r.auto_disabled_reason.clone()),
            _ => None,
        };
        let resolved_filesystem_paths =
            resolve_filesystem_paths_for_host(&manifest.all_filesystem_paths());
        // Only a native plugin has a trust binding; a library that cannot be
        // read leaves it absent, and the host then refuses to trust it.
        let trust_snapshot = manifest.extensions.terminal_backend.as_ref().and_then(|_| {
            manifest_library_hash(dir, &manifest)
                .ok()
                .map(|hash| NativeTrustSnapshot::new(hash, &manifest))
        });
        InstalledPlugin {
            manifest,
            state: plugin_state,
            error_message,
            invalid_manifest: false,
            resolved_filesystem_paths,
            trust_snapshot,
            installed_at,
            reset_settings: Vec::new(),
        }
    }

    fn settings_path(&self) -> PathBuf {
        self.root.join(SETTINGS_FILE_NAME)
    }

    fn read_state_store(&self) -> Result<StateStore, PluginManagerError> {
        Ok(plugin_state::read(&self.root)?)
    }

    #[cfg(test)]
    fn write_state_store(&self, store: &StateStore) -> Result<(), PluginManagerError> {
        Ok(plugin_state::write(&self.root, store)?)
    }

    fn read_settings_store(&self) -> Result<SettingsStore, PluginManagerError> {
        read_settings_file(&self.settings_path())
    }

    /// Persist the settings store through the shared layer (#4334): refused
    /// over a newer file, a corrupt file is backed up first, then a unique
    /// fsynced temp file is renamed over the target.
    fn write_settings_store(&self, store: &SettingsStore) -> Result<(), PluginManagerError> {
        let path = self.settings_path();
        persist::prepare_overwrite::<SettingsStore>(&path, SETTINGS_FILE_NAME, SETTINGS_VERSION)
            .map_err(|e| PluginManagerError::Store(e.to_string()))?;
        std::fs::create_dir_all(&self.root)?;
        let mut out = store.clone();
        out.version = SETTINGS_VERSION;
        let json = serde_json::to_string_pretty(&out)
            .map_err(|e| PluginManagerError::Store(e.to_string()))?;
        persist::write_atomic(&path, json)?;
        Ok(())
    }
}

/// Read a plugin's persisted settings object directly from the settings store
/// under `plugins_root`, returning an empty map when the store or the plugin's
/// entry is absent (or unreadable).
///
/// This is the read half of [`PluginManager::get_settings`] exposed without a
/// [`PluginManager`] instance, so the plugin **host** — which is rooted at the
/// same `plugins_root` — can deliver a plugin's stored settings to its backend
/// at session creation without coupling to a manager.
#[must_use]
pub fn read_stored_settings(plugins_root: &Path, id: &str) -> Map<String, Value> {
    read_settings_file(&plugins_root.join(SETTINGS_FILE_NAME))
        .ok()
        .and_then(|mut store| store.plugins.remove(id))
        .unwrap_or_default()
}

/// The **effective** plugin-level settings delivered to a plugin's backend at
/// session creation: every setting the manifest declares, defaulted
/// from its schema, then overlaid with the user's stored overrides.
///
/// Applying the manifest defaults here is what makes a declared setting (e.g.
/// `defaultNamespace`) actually take effect even when the user never changed it;
/// a stored override for the same key wins. A plugin that declares no settings
/// and has none stored yields an empty map — an empty `{}` JSON reaches the
/// backend, so existing plugin sessions are unaffected.
#[must_use]
pub fn resolve_plugin_settings(
    plugins_root: &Path,
    manifest: &PluginManifest,
) -> Map<String, Value> {
    let mut effective = Map::new();
    if let Some(declared) = manifest.settings.as_ref() {
        for (key, schema) in declared {
            effective.insert(key.clone(), schema.default.clone());
        }
    }
    for (key, value) in read_stored_settings(plugins_root, &manifest.id) {
        effective.insert(key, value);
    }
    effective
}

/// Serialize the [`resolve_plugin_settings`] map to a JSON object string for
/// delivery over the plugin ABI, falling back to `"{}"` on the (practically
/// impossible) serialization failure of a plain JSON object.
#[must_use]
pub fn resolve_plugin_settings_json(plugins_root: &Path, manifest: &PluginManifest) -> String {
    let effective = resolve_plugin_settings(plugins_root, manifest);
    serde_json::to_string(&effective).unwrap_or_else(|_| "{}".to_string())
}

/// Current time as milliseconds since the Unix epoch (0 if the clock predates
/// the epoch, which cannot happen in practice).
pub(crate) fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Best-effort install time for a plugin directory that has no state record
/// (e.g. dropped in by hand): its created time, falling back to modified, then
/// to now.
pub(crate) fn dir_install_time(dir: &Path) -> u64 {
    let meta = match std::fs::metadata(dir) {
        Ok(m) => m,
        Err(_) => return now_millis(),
    };
    meta.created()
        .or_else(|_| meta.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or_else(now_millis)
}

/// Read and validate `manifest.json` from a plugin directory, or `None` if it
/// is missing, unreadable, unparseable, or fails semantic validation.
/// The `(plugin_id, connectionType)` of every installed plugin under
/// `plugins_root` that declares a terminal backend — enabled or not.
///
/// This reads only the manifests (no library is loaded), so persistence layers
/// can call it at load time to map legacy, load-order-disambiguated plugin type
/// ids to their stable namespaced form (see
/// [`LegacyTypeIdResolver`](crate::connection::LegacyTypeIdResolver)). A missing
/// root or an unreadable entry yields fewer pairs, never an error. The result is
/// sorted by plugin id.
pub fn installed_backend_types(plugins_root: &Path) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = installed_manifests(plugins_root)
        .into_iter()
        .filter_map(|(_, manifest)| {
            let backend = manifest.extensions.terminal_backend?;
            Some((manifest.id, backend.connection_type))
        })
        .collect();
    out.sort();
    out
}

/// Every installed plugin under `plugins_root` with a valid manifest, as
/// `(plugin dir, manifest)`. A missing root or an unreadable entry yields
/// fewer plugins, never an error.
pub(crate) fn installed_manifests(plugins_root: &Path) -> Vec<(PathBuf, PluginManifest)> {
    let Ok(entries) = std::fs::read_dir(plugins_root) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|entry| {
            let dir = entry.path();
            read_manifest(&dir).map(|manifest| (dir, manifest))
        })
        .collect()
}

fn read_manifest(dir: &Path) -> Option<PluginManifest> {
    match read_listed_manifest(dir) {
        ListedManifest::Valid(manifest) => Some(manifest),
        ListedManifest::Invalid(_) | ListedManifest::Absent => None,
    }
}

/// Longest leniently-read display string (name/version/author) carried by the
/// placeholder manifest of an [`ListedManifest::Invalid`] plugin.
const MAX_LENIENT_FIELD_CHARS: usize = 128;

/// What a plugin directory's `manifest.json` resolves to for listing.
enum ListedManifest {
    /// The manifest parses and validates — a loadable plugin.
    Valid(PluginManifest),
    /// The manifest exists but does not parse or validate (#4392).
    Invalid(InvalidManifest),
    /// No `manifest.json`, or a directory name that is not a plugin id — not
    /// an installed plugin.
    Absent,
}

/// An installed plugin whose manifest was rejected: a display-only placeholder
/// manifest plus the rejection reason.
struct InvalidManifest {
    /// Placeholder carrying only the id (directory name) and a leniently-read
    /// name/version/author. Every capability-bearing field (extensions,
    /// permissions, filesystem paths, update URL, settings, …) is left empty, so
    /// nothing from the rejected manifest can be acted on.
    manifest: PluginManifest,
    /// Why the manifest was rejected (parse or validation error).
    reason: String,
}

/// Read and classify `dir`'s `manifest.json` (#4392).
///
/// Only directories named by a valid plugin id that contain a `manifest.json`
/// count as installed plugins; anything else is [`ListedManifest::Absent`]. A
/// manifest that cannot be read, parsed or validated becomes
/// [`ListedManifest::Invalid`] with the reason, so it is surfaced instead of
/// silently dropped.
fn read_listed_manifest(dir: &Path) -> ListedManifest {
    let path = dir.join(MANIFEST_FILE_NAME);
    let Some(id) = dir
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| is_valid_plugin_id(n))
    else {
        return ListedManifest::Absent;
    };
    let json = match std::fs::read_to_string(&path) {
        Ok(json) => json,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return ListedManifest::Absent,
        Err(e) => {
            return ListedManifest::Invalid(invalid_manifest(
                id,
                None,
                format!("could not read plugin manifest: {e}"),
            ));
        }
    };
    let manifest = match parse_manifest(&json) {
        Ok(manifest) => manifest,
        Err(e) => {
            return ListedManifest::Invalid(invalid_manifest(id, Some(&json), e.to_string()));
        }
    };
    if let Err(e) = manifest.validate() {
        return ListedManifest::Invalid(invalid_manifest(id, Some(&json), e.to_string()));
    }
    if manifest.id != id {
        // An install always extracts into `<root>/<manifest.id>`, so a mismatch
        // means the directory was tampered with or renamed.
        return ListedManifest::Invalid(invalid_manifest(
            id,
            Some(&json),
            format!(
                "plugin manifest id `{}` does not match its install directory `{id}`",
                manifest.id
            ),
        ));
    }
    ListedManifest::Valid(manifest)
}

/// Build the display-only placeholder for a rejected manifest. `json` is the
/// raw manifest text, read leniently (any JSON object) for name/version/author.
fn invalid_manifest(id: &str, json: Option<&str>, reason: String) -> InvalidManifest {
    let raw: Option<Map<String, Value>> = json.and_then(|j| serde_json::from_str(j).ok());
    let field = |key: &str| -> Option<String> {
        let value = raw.as_ref()?.get(key)?.as_str()?.trim();
        let clean: String = value
            .chars()
            .filter(|c| !c.is_control())
            .take(MAX_LENIENT_FIELD_CHARS)
            .collect();
        (!clean.is_empty()).then_some(clean)
    };
    let manifest = PluginManifest {
        id: id.to_owned(),
        name: field("name").unwrap_or_else(|| id.to_owned()),
        version: field("version").unwrap_or_default(),
        author: field("author").unwrap_or_default(),
        description: String::new(),
        license: String::new(),
        api_version: String::new(),
        platforms: Vec::new(),
        permissions: Vec::new(),
        filesystem_paths: Vec::new(),
        filesystem_read_paths: Vec::new(),
        extensions: Default::default(),
        connection_policy: None,
        settings: None,
        update_url: None,
    };
    InvalidManifest { manifest, reason }
}

/// The [`InstalledPlugin`] for a plugin whose manifest was rejected: always
/// [`PluginState::Error`] with the reason, regardless of its persisted flag.
fn invalid_plugin_from(
    invalid: InvalidManifest,
    state: &StateStore,
    dir: &Path,
) -> InstalledPlugin {
    let installed_at = state
        .plugins
        .get(&invalid.manifest.id)
        .map(|r| r.installed_at)
        .unwrap_or_else(|| dir_install_time(dir));
    InstalledPlugin {
        manifest: invalid.manifest,
        state: PluginState::Error,
        error_message: Some(invalid.reason),
        invalid_manifest: true,
        resolved_filesystem_paths: Vec::new(),
        trust_snapshot: None,
        installed_at,
        reset_settings: Vec::new(),
    }
}

/// Recover who signed an installed plugin from the `signature.json` extraction
/// left in its directory — the fallback for installs whose state record predates
/// signer tracking (#3489).
///
/// * no `signature.json` → the installed package was unsigned;
/// * a parseable `signature.json` whose `keyId` matches its public key → signed
///   by that key;
/// * anything else (unreadable, malformed, inconsistent) → `None`: the signer is
///   unknown, and the caller fails closed to "confirm".
fn installed_signer_from_dir(dir: &Path) -> Option<PackageSigner> {
    use base64::Engine;

    let path = dir.join(signature::SIGNATURE_FILE_NAME);
    let json = match std::fs::read_to_string(&path) {
        Ok(json) => json,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Some(PackageSigner::Unsigned);
        }
        Err(_) => return None,
    };
    let sig: PackageSignature = serde_json::from_str(&json).ok()?;
    let public = base64::engine::general_purpose::STANDARD
        .decode(sig.public_key.as_bytes())
        .ok()?;
    if signature::key_id_from_public_key(&public) != sig.key_id {
        return None;
    }
    Some(PackageSigner::Signed { key_id: sig.key_id })
}

/// Sanitize a caller-supplied relative path to one that stays inside a plugin
/// directory. Returns `None` for absolute paths, roots, or any `..` component.
fn safe_relative(relative: &str) -> Option<PathBuf> {
    let path = Path::new(relative);
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => out.push(part),
            // Reject anything that could escape or re-root the path.
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
            Component::CurDir => {}
        }
    }
    if out.as_os_str().is_empty() {
        return None;
    }
    Some(out)
}

/// Extract a validated `.termihub-plugin` (ZIP) into `dest`, creating it.
///
/// Every entry path is resolved through `enclosed_name`, which yields `None` for
/// any path that would escape the destination (zip-slip); such an entry aborts
/// the extraction with [`PluginManagerError::UnsafePath`].
///
/// # Binding extraction to the verified signature (TOCTOU)
///
/// The install trust gate verifies the signature on a *separate, earlier* open of
/// the package path; this extractor re-opens the path, so on its own it would
/// write whatever the file holds *now* — a verify-then-use gap where the loaded
/// library need not be the signed one (#2045). To close it, extraction re-verifies
/// the signature against **this** freshly-opened archive and binds every byte it
/// writes to the signed digest map:
///
/// * `expected_key_id = Some(k)` — the gate approved a signature from key `k`.
///   This archive must present a valid signature from that same key, and each
///   extracted entry's SHA-256 must match the signed map (and the signed set must
///   be exactly present). Any deviation — tampered content, a different signer, a
///   dropped signature, a missing signed entry — is
///   [`PluginManagerError::SignatureTampered`].
/// * `expected_key_id = None` — the gate accepted the package as *unsigned*
///   (accepted-risk install); there is nothing to bind to, so only the zip-slip
///   check applies, as before.
fn extract_package(
    package_path: &Path,
    dest: &Path,
    expected_key_id: Option<&str>,
) -> Result<(), PluginManagerError> {
    extract_package_with_limits(
        package_path,
        dest,
        expected_key_id,
        MAX_DECOMPRESSED_ENTRY_BYTES,
        MAX_DECOMPRESSED_TOTAL_BYTES,
        MAX_PACKAGE_ENTRIES,
    )
}

/// [`extract_package`] with explicit decompression and entry-count limits, so the
/// zip-bomb and many-entry guards on the extraction path can be exercised in tests
/// with tiny fixtures.
fn extract_package_with_limits(
    package_path: &Path,
    dest: &Path,
    expected_key_id: Option<&str>,
    per_entry_limit: u64,
    total_limit: u64,
    max_entries: usize,
) -> Result<(), PluginManagerError> {
    let file = std::fs::File::open(package_path)?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| PluginManagerError::Extract(e.to_string()))?;

    // Reject an absurd entry count before extracting anything — a many-entry
    // archive is a resource-exhaustion vector (one create per entry) independent
    // of each entry's decompressed size, which is bounded separately below.
    check_entry_count(archive.len(), max_entries)?;

    // Re-verify against this open archive and resolve the digest map the written
    // bytes must match. `Some(map)` means "bind every entry to this"; `None` means
    // an unsigned, accepted-risk package with nothing to bind.
    let signed_files: Option<BTreeMap<String, String>> =
        match signature::verify_signed_archive(&mut archive)
            .map_err(|e| PluginManagerError::Extract(e.to_string()))?
        {
            VerifiedArchive::Signed(verified) => {
                // The signer must be exactly the key the trust gate approved — this
                // rejects a swap to a *different* (even validly-signed) package
                // between verification and extraction.
                match expected_key_id {
                    Some(k) if k == verified.identity.key_id => Some(verified.files),
                    _ => return Err(PluginManagerError::SignatureTampered),
                }
            }
            // A present-but-invalid signature is tampering regardless of the gate.
            VerifiedArchive::Tampered(_) => return Err(PluginManagerError::SignatureTampered),
            VerifiedArchive::Unsigned => {
                // The gate verified a signature but the archive now presents none:
                // a signed → unsigned swap between verify and extract.
                if expected_key_id.is_some() {
                    return Err(PluginManagerError::SignatureTampered);
                }
                None
            }
        };

    std::fs::create_dir_all(dest)?;

    // Signed entries still owed an extraction — drained as we see them, so a signed
    // entry absent from the archive at extract time is caught as tampering.
    let mut unseen: BTreeSet<&String> = signed_files
        .as_ref()
        .map(|m| m.keys().collect())
        .unwrap_or_default();

    let mut remaining = total_limit;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| PluginManagerError::Extract(e.to_string()))?;
        let raw_name = entry
            .name()
            .map_err(|e| PluginManagerError::Extract(e.to_string()))?
            .into_owned();

        // Reject symlink entries outright: a symlink extracted to disk can point
        // outside the plugin dir and be followed later, escaping the sandbox even
        // when its own archive path is contained. Checked before `enclosed_name`
        // so a symlink is refused regardless of where it claims to live.
        if entry.is_symlink() {
            return Err(PluginManagerError::SymlinkEntry(raw_name));
        }

        let safe = entry
            .enclosed_name()
            .ok_or_else(|| PluginManagerError::UnsafePath(raw_name.clone()))?;
        let out_path = dest.join(safe);

        if entry.is_dir() {
            std::fs::create_dir_all(&out_path)?;
            continue;
        }
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        // Bound decompression: an over-budget entry aborts extraction (surfaced as
        // `PluginManagerError::Io`) instead of exhausting memory/disk (#2046).
        let mut buf = Vec::new();
        read_entry_bounded(&mut entry, per_entry_limit, &mut remaining, &mut buf)?;

        // Bind the exact bytes about to be written to the signed digest map. The
        // signature entry itself is not part of the signed set, so skip it.
        if let Some(files) = &signed_files {
            if raw_name != signature::SIGNATURE_FILE_NAME {
                let actual = signature::sha256_digest(&buf);
                match files.get(&raw_name) {
                    Some(expected) if *expected == actual => {
                        unseen.remove(&raw_name);
                    }
                    _ => return Err(PluginManagerError::SignatureTampered),
                }
            }
        }

        let mut out = std::fs::File::create(&out_path)?;
        std::io::Write::write_all(&mut out, &buf)?;
    }

    // Every signed entry must have actually been written.
    if !unseen.is_empty() {
        return Err(PluginManagerError::SignatureTampered);
    }

    Ok(())
}

/// Read the settings store at `path` (#4334). A missing file is empty; a file
/// written by a newer schema is read leniently (saves over it are refused); a
/// corrupt file reads as empty — never a hard error — and is backed up before
/// the next save replaces it ([`persist::prepare_overwrite`]).
fn read_settings_file(path: &Path) -> Result<SettingsStore, PluginManagerError> {
    match std::fs::read_to_string(path) {
        Ok(s) => Ok(serde_json::from_str(&s).unwrap_or_else(|e| {
            tracing::warn!(
                "{} is corrupt ({e}); reading it as empty until the next save backs it up",
                path.display()
            );
            SettingsStore::default()
        })),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(SettingsStore::default()),
        Err(e) => Err(PluginManagerError::Io(e)),
    }
}

/// The install-time backend binding recorded for `manifest`'s extracted plugin
/// at `plugin_dir` (#2796): the host library the loader will select and the
/// digest of its bytes as just extracted (bound to the verified signature by
/// [`extract_package`]). `None` for a plugin without a native backend, or when
/// no library for this host resolves — such a plugin cannot load anyway, and
/// the load reports why.
fn installed_backend_binding(
    plugin_dir: &Path,
    manifest: &PluginManifest,
    signer_trusted: bool,
) -> Result<Option<VerifiedBackend>, PluginManagerError> {
    let Some(backend) = manifest.extensions.terminal_backend.as_ref() else {
        return Ok(None);
    };
    let Ok(lib) = super::host::select_backend_library(plugin_dir, backend) else {
        return Ok(None);
    };
    let Ok(rel) = lib.strip_prefix(plugin_dir) else {
        return Ok(None);
    };
    Ok(Some(VerifiedBackend {
        library: super::host::rel_to_slash(rel),
        sha256: signature::sha256_file(&lib)?,
        signer_trusted,
    }))
}

impl From<StateError> for PluginManagerError {
    fn from(e: StateError) -> Self {
        match e {
            StateError::Io(io) => Self::Io(io),
            other => Self::Store(other.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::{
        SignerChangeKind, VersionChangeKind, SIGNATURE_FILE_NAME as SIGNATURE_FILE,
    };
    use std::io::{Read, Write};
    use tempfile::TempDir;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn manifest_json(id: &str, api_version: &str) -> String {
        manifest_json_v(id, api_version, "1.0.0")
    }

    /// [`manifest_json`] with an explicit plugin `version` (tests).
    fn manifest_json_v(id: &str, api_version: &str, version: &str) -> String {
        format!(
            r#"{{
                "id": "{id}",
                "name": "Test Plugin",
                "version": "{version}",
                "author": "tester",
                "description": "A plugin for tests",
                "license": "MIT",
                "apiVersion": "{api_version}",
                "platforms": ["linux", "macos", "windows"],
                "permissions": ["terminal"],
                "extensions": {{
                    "theme": {{
                        "themes": [
                            {{ "id": "dark", "name": "Dark", "file": "themes/dark.json" }}
                        ]
                    }}
                }}
            }}"#
        )
    }

    /// Build a `.termihub-plugin` package on disk with the given manifest and
    /// extra files.
    fn make_package(dir: &Path, manifest: &str, extra: &[(&str, &[u8])]) -> PathBuf {
        let path = dir.join("plugin.termihub-plugin");
        let file = std::fs::File::create(&path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        zip.start_file(MANIFEST_FILE_NAME, opts).unwrap();
        zip.write_all(manifest.as_bytes()).unwrap();
        for (name, bytes) in extra {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    /// A manager rooted in a fresh temp dir, returned with the temp dir so it
    /// outlives the manager.
    fn manager() -> (PluginManager, TempDir) {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");
        (PluginManager::new(root), tmp)
    }

    /// A manifest declaring a plugin-level `settings` block (one string setting
    /// with a default) plus a terminal backend so it validates — the shape the
    /// finding calls out (`defaultNamespace`).
    fn manifest_with_settings(id: &str) -> String {
        format!(
            r#"{{
                "id": "{id}",
                "name": "Settings Plugin",
                "version": "1.0.0",
                "author": "tester",
                "description": "declares plugin-level settings",
                "license": "MIT",
                "apiVersion": "1.0",
                "platforms": ["linux", "macos", "windows"],
                "permissions": ["terminal"],
                "extensions": {{
                    "terminalBackend": {{
                        "connectionType": "{id}",
                        "displayName": "Settings",
                        "configSchema": {{}},
                        "libraries": {{ "{host}": "{lib}" }}
                    }}
                }},
                "settings": {{
                    "defaultNamespace": {{
                        "type": "string",
                        "default": "default",
                        "description": "Namespace used when none is set."
                    }}
                }}
            }}"#,
            host = crate::plugin::host_target_triple(),
            lib = settings_lib(),
        )
    }

    /// The library [`manifest_with_settings`] maps for this host; a package of
    /// that manifest must carry it.
    fn settings_lib() -> String {
        format!("backend/{}/lib.bin", crate::plugin::host_target_triple())
    }

    #[test]
    fn resolve_plugin_settings_applies_manifest_defaults_when_none_stored() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");
        let manifest = parse_manifest(&manifest_with_settings("s1")).unwrap();
        // No settings store on disk: the declared default is delivered, so the
        // setting takes effect even though the user never changed it.
        let effective = resolve_plugin_settings(&root, &manifest);
        assert_eq!(
            effective.get("defaultNamespace"),
            Some(&Value::String("default".to_string()))
        );
    }

    #[test]
    fn resolve_plugin_settings_lets_stored_overrides_win() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");
        std::fs::create_dir_all(&root).unwrap();
        // A stored override for the declared setting must win over the default.
        let store = serde_json::json!({
            "plugins": { "s1": { "defaultNamespace": "kube-system" } }
        });
        std::fs::write(
            root.join(SETTINGS_FILE_NAME),
            serde_json::to_string_pretty(&store).unwrap(),
        )
        .unwrap();
        let manifest = parse_manifest(&manifest_with_settings("s1")).unwrap();
        let effective = resolve_plugin_settings(&root, &manifest);
        assert_eq!(
            effective.get("defaultNamespace"),
            Some(&Value::String("kube-system".to_string()))
        );
    }

    #[test]
    fn resolve_plugin_settings_is_empty_when_nothing_declared_or_stored() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");
        // No `settings` block and no store => empty map => "{}" JSON, so an
        // existing plugin session that declares no settings is unaffected.
        let manifest = parse_manifest(&manifest_json("nosettings", "1.0")).unwrap();
        assert!(resolve_plugin_settings(&root, &manifest).is_empty());
        assert_eq!(resolve_plugin_settings_json(&root, &manifest), "{}");
    }

    #[test]
    fn read_stored_settings_is_empty_when_store_absent() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");
        assert!(read_stored_settings(&root, "anything").is_empty());
    }

    #[test]
    fn list_is_empty_when_root_absent() {
        let (mgr, _t) = manager();
        assert!(mgr.list().unwrap().is_empty());
    }

    // --- Multi-platform packages ---

    /// A native terminal-backend manifest for `id`, with an optional
    /// `libraries` map JSON object (empty string = no map).
    fn native_manifest(id: &str, libraries: &str) -> String {
        let libs = if libraries.is_empty() {
            String::new()
        } else {
            format!(", \"libraries\": {libraries}")
        };
        format!(
            r#"{{
                "id": "{id}",
                "name": "Native",
                "version": "1.0.0",
                "author": "tester",
                "description": "native plugin",
                "license": "MIT",
                "apiVersion": "1.0",
                "platforms": ["linux", "macos", "windows"],
                "permissions": ["terminal"],
                "extensions": {{
                    "terminalBackend": {{
                        "connectionType": "native",
                        "displayName": "Native",
                        "configSchema": {{}}{libs}
                    }}
                }}
            }}"#
        )
    }

    const FOREIGN_TRIPLE: &str = "riscv64gc-unknown-none-elf";

    #[test]
    fn a_flat_backend_package_without_a_library_map_is_refused() {
        let (mgr, tmp) = manager();
        let lib = format!(
            "backend/{}flat{}",
            std::env::consts::DLL_PREFIX,
            std::env::consts::DLL_SUFFIX
        );
        let pkg = make_package(
            tmp.path(),
            &native_manifest("flat", ""),
            &[(lib.as_str(), b"flat-bytes")],
        );
        let err = mgr.validate(&pkg).unwrap_err();
        let message = err.to_string();
        assert!(message.contains("termihub-plugin-pack"), "{message}");
        assert!(message.contains("backend/<target-triple>/"), "{message}");
        assert!(mgr.install(&pkg, true, false).is_err());
        assert!(!mgr.root().join("flat").exists());
    }

    #[test]
    fn fat_package_with_this_platform_installs_every_entry() {
        let (mgr, tmp) = manager();
        let host = crate::plugin::host_target_triple();
        let host_lib = format!("backend/{host}/lib.bin");
        let foreign_lib = format!("backend/{FOREIGN_TRIPLE}/lib.bin");
        let map = format!(r#"{{ "{host}": "{host_lib}", "{FOREIGN_TRIPLE}": "{foreign_lib}" }}"#);
        let pkg = make_package(
            tmp.path(),
            &native_manifest("fat", &map),
            &[
                (host_lib.as_str(), b"host-bytes"),
                (foreign_lib.as_str(), b"foreign-bytes"),
            ],
        );
        let manifest = mgr.validate(&pkg).expect("fat package validates here");
        assert_eq!(
            manifest
                .extensions
                .terminal_backend
                .as_ref()
                .unwrap()
                .libraries
                .len(),
            2
        );
        mgr.install(&pkg, true, false)
            .expect("fat package installs");
        assert_eq!(
            std::fs::read(mgr.root().join("fat").join(&host_lib)).unwrap(),
            b"host-bytes"
        );
    }

    #[test]
    fn fat_package_without_this_platform_is_refused_before_extraction() {
        let (mgr, tmp) = manager();
        let foreign_lib = format!("backend/{FOREIGN_TRIPLE}/lib.bin");
        let map = format!(r#"{{ "{FOREIGN_TRIPLE}": "{foreign_lib}" }}"#);
        let pkg = make_package(
            tmp.path(),
            &native_manifest("elsewhere", &map),
            &[(foreign_lib.as_str(), b"foreign-bytes")],
        );

        // The install preview already reports it...
        match mgr.validate(&pkg) {
            Err(PluginPackageError::PlatformUnavailable {
                id,
                host,
                available,
            }) => {
                assert_eq!(id, "elsewhere");
                assert_eq!(host, crate::plugin::host_target_triple());
                assert_eq!(available, FOREIGN_TRIPLE);
            }
            other => panic!("expected PlatformUnavailable, got {other:?}"),
        }
        // ...and the install refuses it with the clear message, extracting nothing.
        let err = mgr.install(&pkg, true, false).unwrap_err();
        assert!(
            err.to_string().contains("not available for this platform"),
            "{err}"
        );
        assert!(!mgr.root().join("elsewhere").exists());
    }

    #[test]
    fn fat_package_naming_a_library_it_lacks_is_invalid() {
        let (mgr, tmp) = manager();
        let host = crate::plugin::host_target_triple();
        let map = format!(r#"{{ "{host}": "backend/{host}/lib.bin" }}"#);
        let pkg = make_package(tmp.path(), &native_manifest("hollow", &map), &[]);
        assert!(matches!(
            mgr.validate(&pkg),
            Err(PluginPackageError::MissingPlatformLibrary { .. })
        ));
    }

    #[test]
    fn install_then_list_and_get() {
        let (mgr, tmp) = manager();
        let pkg = make_package(
            tmp.path(),
            &manifest_json("my-theme", "1.0"),
            &[("themes/dark.json", b"{\"bg\":\"#000\"}")],
        );

        let installed = mgr.install(&pkg, true, false).unwrap();
        assert_eq!(installed.manifest.id, "my-theme");
        assert_eq!(installed.state, PluginState::Installed);
        assert!(installed.installed_at > 0);

        // Extracted to plugins/<id>/ with its files.
        let plugin_dir = mgr.root().join("my-theme");
        assert!(plugin_dir.join(MANIFEST_FILE_NAME).exists());
        assert!(plugin_dir.join("themes/dark.json").exists());

        let list = mgr.list().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].manifest.id, "my-theme");

        let got = mgr.get("my-theme").unwrap();
        assert_eq!(got.manifest.id, "my-theme");
    }

    #[test]
    fn install_replaces_previous_version() {
        let (mgr, tmp) = manager();
        let pkg1 = make_package(
            tmp.path(),
            &manifest_json("dup", "1.0"),
            &[("old.txt", b"old")],
        );
        mgr.install(&pkg1, true, false).unwrap();
        assert!(mgr.root().join("dup/old.txt").exists());

        // Upgrade with different contents; the old file must be gone.
        let tmp2 = TempDir::new().unwrap();
        let pkg2 = make_package(
            tmp2.path(),
            &manifest_json_v("dup", "1.0", "1.1.0"),
            &[("new.txt", b"new")],
        );
        mgr.install(&pkg2, true, false).unwrap();
        assert!(mgr.root().join("dup/new.txt").exists());
        assert!(!mgr.root().join("dup/old.txt").exists());
        assert_eq!(mgr.list().unwrap().len(), 1);
    }

    /// Install `version` of plugin `id` from a fresh temp dir with a marker file
    /// named after the version, returning the temp dir (keeps the package alive).
    fn install_version(
        mgr: &PluginManager,
        id: &str,
        version: &str,
        options: InstallOptions,
    ) -> Result<InstalledPlugin, PluginManagerError> {
        let tmp = TempDir::new().unwrap();
        let pkg = make_package(
            tmp.path(),
            &manifest_json_v(id, "1.0", version),
            &[(&format!("v-{version}.txt"), version.as_bytes())],
        );
        mgr.install_with(&pkg, options)
    }

    const UNCONFIRMED: InstallOptions = InstallOptions {
        accept_untrusted: true,
        trust_publisher: false,
        confirm_version_change: false,
        confirm_signer_change: false,
    };
    const CONFIRMED: InstallOptions = InstallOptions {
        accept_untrusted: true,
        trust_publisher: false,
        confirm_version_change: true,
        confirm_signer_change: false,
    };

    #[test]
    fn version_change_migrates_stored_settings_to_the_new_schema() {
        let (mgr, tmp) = manager();
        let v1 = make_package(
            tmp.path(),
            &manifest_with_settings("mig"),
            &[(settings_lib().as_str(), b"lib")],
        );
        mgr.install(&v1, true, false).unwrap();
        let mut stored = Map::new();
        stored.insert("defaultNamespace".into(), Value::String("prod".into()));
        stored.insert("legacy".into(), Value::String("x".into()));
        mgr.update_settings("mig", stored).unwrap();

        // Upgrade keeping the declared schema: the still-declared value carries
        // over, the undeclared one is dropped.
        let tmp2 = TempDir::new().unwrap();
        let v2 = make_package(
            tmp2.path(),
            &manifest_with_settings("mig").replace("\"1.0.0\"", "\"1.1.0\""),
            &[(settings_lib().as_str(), b"lib")],
        );
        let updated = mgr.install(&v2, true, false).unwrap();
        let settings = mgr.get_settings("mig").unwrap();
        assert_eq!(settings.len(), 1);
        assert_eq!(settings["defaultNamespace"], Value::String("prod".into()));
        // The install names what it reset (#6924), and a listing does not.
        assert_eq!(updated.reset_settings, vec!["legacy".to_string()]);
        assert!(mgr.get("mig").unwrap().reset_settings.is_empty());

        // An upgrade whose schema no longer declares it drops it too.
        let updated = install_version(&mgr, "mig", "2.0.0", UNCONFIRMED).unwrap();
        assert!(mgr.get_settings("mig").unwrap().is_empty());
        assert_eq!(updated.reset_settings, vec!["defaultNamespace".to_string()]);
    }

    #[test]
    fn update_that_keeps_every_setting_resets_nothing() {
        let (mgr, tmp) = manager();
        let v1 = make_package(
            tmp.path(),
            &manifest_with_settings("same"),
            &[(settings_lib().as_str(), b"lib")],
        );
        mgr.install(&v1, true, false).unwrap();
        let mut stored = Map::new();
        stored.insert("defaultNamespace".into(), Value::String("prod".into()));
        mgr.update_settings("same", stored).unwrap();

        let tmp2 = TempDir::new().unwrap();
        let v2 = make_package(
            tmp2.path(),
            &manifest_with_settings("same").replace("\"1.0.0\"", "\"1.1.0\""),
            &[(settings_lib().as_str(), b"lib")],
        );
        let updated = mgr.install(&v2, true, false).unwrap();
        assert!(updated.reset_settings.is_empty());
    }

    #[test]
    fn update_keeps_a_disabled_plugin_disabled() {
        let (mgr, _tmp) = manager();
        install_version(&mgr, "off", "1.0.0", UNCONFIRMED).unwrap();
        mgr.disable("off").unwrap();

        // #6924: updating must not turn a disabled plugin back on.
        let updated = install_version(&mgr, "off", "1.1.0", UNCONFIRMED).unwrap();
        assert_eq!(updated.state, PluginState::Disabled);
        assert_eq!(updated.manifest.version, "1.1.0");
        assert_eq!(mgr.get("off").unwrap().state, PluginState::Disabled);
    }

    #[test]
    fn update_keeps_an_enabled_plugin_enabled() {
        let (mgr, _tmp) = manager();
        install_version(&mgr, "on", "1.0.0", UNCONFIRMED).unwrap();
        let updated = install_version(&mgr, "on", "1.1.0", UNCONFIRMED).unwrap();
        assert_eq!(updated.state, PluginState::Installed);
    }

    #[test]
    fn update_of_an_auto_disabled_plugin_keeps_it_off_with_its_reason() {
        let (mgr, _tmp) = manager();
        install_version(&mgr, "crashy", "1.0.0", UNCONFIRMED).unwrap();
        plugin_state::update(mgr.root(), |state| {
            let record = state.plugins.get_mut("crashy").unwrap();
            record.enabled = false;
            record.auto_disabled_reason = Some("Switched off after 3 crashes".into());
        })
        .unwrap();

        let updated = install_version(&mgr, "crashy", "1.1.0", UNCONFIRMED).unwrap();
        assert_eq!(updated.state, PluginState::Disabled);
        assert_eq!(
            updated.error_message.as_deref(),
            Some("Switched off after 3 crashes")
        );
    }

    #[test]
    fn fresh_install_over_a_stale_disabled_record_is_enabled() {
        let (mgr, _tmp) = manager();
        install_version(&mgr, "gone", "1.0.0", UNCONFIRMED).unwrap();
        mgr.disable("gone").unwrap();
        mgr.uninstall("gone").unwrap();
        // A leftover record from an uninstall that could not drop it.
        plugin_state::update(mgr.root(), |state| {
            state.plugins.insert(
                "gone".into(),
                PluginStateRecord {
                    enabled: false,
                    ..PluginStateRecord::default()
                },
            );
        })
        .unwrap();

        let fresh = install_version(&mgr, "gone", "1.0.0", UNCONFIRMED).unwrap();
        assert_eq!(fresh.state, PluginState::Installed);
    }

    #[test]
    fn update_of_a_disabled_plugin_does_not_run_the_enable_hook() {
        #[derive(Default)]
        struct CountingHook {
            enables: Mutex<u32>,
        }
        impl PluginLifecycleHook for CountingHook {
            fn on_enable(&self, _plugin: &InstalledPlugin) -> Result<(), String> {
                *self.enables.lock().unwrap() += 1;
                Ok(())
            }
        }
        let tmp = TempDir::new().unwrap();
        let hook = Arc::new(CountingHook::default());
        let mgr = PluginManager::with_hook(tmp.path().join("plugins"), hook.clone());
        install_version(&mgr, "quiet", "1.0.0", UNCONFIRMED).unwrap();
        mgr.disable("quiet").unwrap();
        let before = *hook.enables.lock().unwrap();

        install_version(&mgr, "quiet", "1.1.0", UNCONFIRMED).unwrap();
        assert_eq!(*hook.enables.lock().unwrap(), before);
    }

    #[test]
    fn identical_reinstall_leaves_stored_settings_alone() {
        let (mgr, tmp) = manager();
        let pkg = make_package(
            tmp.path(),
            &manifest_with_settings("keep"),
            &[(settings_lib().as_str(), b"lib")],
        );
        mgr.install(&pkg, true, false).unwrap();
        let mut stored = Map::new();
        stored.insert("legacy".into(), Value::String("x".into()));
        mgr.update_settings("keep", stored.clone()).unwrap();
        mgr.install(&pkg, true, false).unwrap();
        assert_eq!(mgr.get_settings("keep").unwrap(), stored);
    }

    #[test]
    fn downgrade_requires_confirmation_and_leaves_install_untouched() {
        let (mgr, _tmp) = manager();
        install_version(&mgr, "vc", "1.4.0", UNCONFIRMED).unwrap();

        let err = install_version(&mgr, "vc", "1.2.0", UNCONFIRMED).unwrap_err();
        let PluginManagerError::VersionChangeUnconfirmed(change) = err else {
            panic!("expected VersionChangeUnconfirmed, got {err:?}");
        };
        assert_eq!(change.kind, VersionChangeKind::Downgrade);
        assert_eq!(change.installed_version.as_deref(), Some("1.4.0"));
        assert_eq!(change.incoming_version, "1.2.0");
        assert_eq!(change.plugin_id, "vc");

        // Nothing changed on disk: the newer install is still in place.
        assert_eq!(mgr.get("vc").unwrap().manifest.version, "1.4.0");
        assert!(mgr.root().join("vc/v-1.4.0.txt").exists());
        assert!(!mgr.root().join("vc/v-1.2.0.txt").exists());
    }

    #[test]
    fn confirmed_downgrade_proceeds() {
        let (mgr, _tmp) = manager();
        install_version(&mgr, "vc", "1.4.0", UNCONFIRMED).unwrap();
        let installed = install_version(&mgr, "vc", "1.2.0", CONFIRMED).unwrap();
        assert_eq!(installed.manifest.version, "1.2.0");
        assert!(mgr.root().join("vc/v-1.2.0.txt").exists());
        assert!(!mgr.root().join("vc/v-1.4.0.txt").exists());
    }

    #[test]
    fn upgrade_and_fresh_install_need_no_confirmation() {
        let (mgr, _tmp) = manager();
        install_version(&mgr, "vc", "1.2.0", UNCONFIRMED).unwrap();
        let up = install_version(&mgr, "vc", "1.4.0", UNCONFIRMED).unwrap();
        assert_eq!(up.manifest.version, "1.4.0");
    }

    #[test]
    fn identical_reinstall_needs_no_confirmation() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("same", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();
        // The exact same package again — a harmless reinstall.
        mgr.install(&pkg, true, false).unwrap();
    }

    #[test]
    fn same_version_different_build_requires_confirmation() {
        let (mgr, tmp) = manager();
        let pkg1 = make_package(tmp.path(), &manifest_json("same", "1.0"), &[("a", b"1")]);
        mgr.install(&pkg1, true, false).unwrap();

        let tmp2 = TempDir::new().unwrap();
        let pkg2 = make_package(tmp2.path(), &manifest_json("same", "1.0"), &[("a", b"2")]);
        let err = mgr.install(&pkg2, true, false).unwrap_err();
        assert!(
            matches!(&err, PluginManagerError::VersionChangeUnconfirmed(c)
                if c.kind == VersionChangeKind::SameVersionChanged),
            "{err:?}"
        );
        let options = InstallOptions {
            confirm_version_change: true,
            ..UNCONFIRMED
        };
        mgr.install_with(&pkg2, options).unwrap();
        assert_eq!(std::fs::read(mgr.root().join("same/a")).unwrap(), b"2");
    }

    #[test]
    fn prerelease_of_installed_release_is_a_downgrade() {
        let (mgr, _tmp) = manager();
        install_version(&mgr, "vc", "1.2.0", UNCONFIRMED).unwrap();
        let err = install_version(&mgr, "vc", "1.2.0-rc.1", UNCONFIRMED).unwrap_err();
        assert!(
            matches!(&err, PluginManagerError::VersionChangeUnconfirmed(c)
                if c.kind == VersionChangeKind::Downgrade),
            "{err:?}"
        );
    }

    #[test]
    fn unparseable_version_requires_confirmation() {
        let (mgr, _tmp) = manager();
        install_version(&mgr, "vc", "nightly", UNCONFIRMED).unwrap();
        let err = install_version(&mgr, "vc", "1.0.0", UNCONFIRMED).unwrap_err();
        assert!(
            matches!(&err, PluginManagerError::VersionChangeUnconfirmed(c)
                if c.kind == VersionChangeKind::Unverifiable),
            "{err:?}"
        );
        install_version(&mgr, "vc", "1.0.0", CONFIRMED).unwrap();
    }

    #[test]
    fn install_over_a_dir_without_manifest_requires_confirmation() {
        let (mgr, _tmp) = manager();
        std::fs::create_dir_all(mgr.root().join("vc")).unwrap();
        let err = install_version(&mgr, "vc", "1.0.0", UNCONFIRMED).unwrap_err();
        let PluginManagerError::VersionChangeUnconfirmed(change) = err else {
            panic!("expected VersionChangeUnconfirmed, got {err:?}");
        };
        assert_eq!(change.kind, VersionChangeKind::Unverifiable);
        assert_eq!(change.installed_version, None);
    }

    #[test]
    fn legacy_install_without_recorded_hash_requires_confirmation_on_same_version() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("legacy", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();
        // Simulate a pre-PLG-012 state file (no packageSha256).
        let mut state = mgr.read_state_store().unwrap();
        state.plugins.get_mut("legacy").unwrap().package_sha256 = None;
        mgr.write_state_store(&state).unwrap();

        let err = mgr.install(&pkg, true, false).unwrap_err();
        assert!(
            matches!(&err, PluginManagerError::VersionChangeUnconfirmed(c)
                if c.kind == VersionChangeKind::SameVersionChanged),
            "{err:?}"
        );
    }

    #[test]
    fn uninstall_then_install_older_is_a_fresh_install() {
        let (mgr, _tmp) = manager();
        install_version(&mgr, "vc", "1.4.0", UNCONFIRMED).unwrap();
        mgr.uninstall("vc").unwrap();
        install_version(&mgr, "vc", "1.2.0", UNCONFIRMED).unwrap();
    }

    // --- signer continuity (#3489) ---------------------------------------

    /// Build version `version` of plugin `id` (with a version-named marker file),
    /// signed by `key` when given. Returns the temp dir keeping the package alive.
    fn signer_pkg(
        id: &str,
        version: &str,
        key: Option<&crate::plugin::SigningKeyFile>,
    ) -> (TempDir, PathBuf) {
        let tmp = TempDir::new().unwrap();
        let pkg = make_package(
            tmp.path(),
            &manifest_json_v(id, "1.0", version),
            &[(&format!("v-{version}.txt"), version.as_bytes())],
        );
        if let Some(key) = key {
            crate::plugin::sign_package(&pkg, key).unwrap();
        }
        (tmp, pkg)
    }

    /// Accepts unsigned packages but confirms nothing else.
    const PLAIN: InstallOptions = InstallOptions {
        accept_untrusted: true,
        trust_publisher: false,
        confirm_version_change: false,
        confirm_signer_change: false,
    };
    const SIGNER_CONFIRMED: InstallOptions = InstallOptions {
        confirm_signer_change: true,
        ..PLAIN
    };

    fn expect_signer_refusal(
        err: PluginManagerError,
    ) -> (SignerChange, Option<Box<VersionChange>>) {
        match err {
            PluginManagerError::SignerChangeUnconfirmed { signer, version } => (*signer, version),
            other => panic!("expected SignerChangeUnconfirmed, got {other:?}"),
        }
    }

    fn recorded_signer(mgr: &PluginManager, id: &str) -> Option<PackageSigner> {
        mgr.read_state_store()
            .unwrap()
            .plugins
            .get(id)
            .and_then(|r| r.signer.clone())
    }

    #[test]
    fn same_key_update_needs_no_signer_confirmation() {
        let (mgr, _tmp) = manager();
        let key = crate::plugin::generate_keypair("A");
        let (_t1, v1) = signer_pkg("sc", "1.0.0", Some(&key));
        mgr.install_with(&v1, PLAIN).unwrap();
        assert_eq!(
            recorded_signer(&mgr, "sc"),
            Some(PackageSigner::Signed {
                key_id: key.key_id.clone()
            })
        );
        let (_t2, v2) = signer_pkg("sc", "1.1.0", Some(&key));
        let up = mgr.install_with(&v2, PLAIN).unwrap();
        assert_eq!(up.manifest.version, "1.1.0");
    }

    #[test]
    fn key_change_requires_confirmation_and_leaves_install_untouched() {
        let (mgr, _tmp) = manager();
        let key_a = crate::plugin::generate_keypair("A");
        let key_b = crate::plugin::generate_keypair("B");
        let (_t1, v1) = signer_pkg("sc", "1.0.0", Some(&key_a));
        mgr.install_with(&v1, PLAIN).unwrap();

        let (_t2, v2) = signer_pkg("sc", "1.1.0", Some(&key_b));
        // Even an upgrade (which the version gate allows) is refused, and even
        // with every other consent flag set — only the signer flag unlocks it.
        let all_but_signer = InstallOptions {
            accept_untrusted: true,
            trust_publisher: true,
            confirm_version_change: true,
            confirm_signer_change: false,
        };
        let (change, version) =
            expect_signer_refusal(mgr.install_with(&v2, all_but_signer).unwrap_err());
        assert_eq!(change.kind, SignerChangeKind::KeyChanged);
        assert_eq!(
            change.installed_key_id.as_deref(),
            Some(key_a.key_id.as_str())
        );
        assert_eq!(
            change.incoming_key_id.as_deref(),
            Some(key_b.key_id.as_str())
        );
        assert_eq!(change.plugin_id, "sc");
        assert!(
            version.is_none(),
            "an upgrade has no pending version change"
        );

        // Nothing changed: old version on disk, key B not pinned, record intact.
        assert_eq!(mgr.get("sc").unwrap().manifest.version, "1.0.0");
        assert!(!mgr.root().join("sc/v-1.1.0.txt").exists());
        assert!(!mgr
            .trusted_publishers()
            .unwrap()
            .iter()
            .any(|p| p.key_id == key_b.key_id));
        assert_eq!(
            recorded_signer(&mgr, "sc").and_then(|s| s.key_id().map(str::to_owned)),
            Some(key_a.key_id.clone())
        );

        // Confirmed: proceeds and records key B as the new signer…
        mgr.install_with(&v2, SIGNER_CONFIRMED).unwrap();
        assert_eq!(mgr.get("sc").unwrap().manifest.version, "1.1.0");
        assert_eq!(
            recorded_signer(&mgr, "sc").and_then(|s| s.key_id().map(str::to_owned)),
            Some(key_b.key_id.clone())
        );
        // …so going back to key A is itself a key change.
        let (_t3, v3) = signer_pkg("sc", "1.2.0", Some(&key_a));
        let (change, _) = expect_signer_refusal(mgr.install_with(&v3, PLAIN).unwrap_err());
        assert_eq!(change.kind, SignerChangeKind::KeyChanged);
    }

    #[test]
    fn legacy_install_api_cannot_skip_the_signer_gate() {
        let (mgr, _tmp) = manager();
        let key_a = crate::plugin::generate_keypair("A");
        let key_b = crate::plugin::generate_keypair("B");
        let (_t1, v1) = signer_pkg("sc", "1.0.0", Some(&key_a));
        mgr.install(&v1, true, true).unwrap();
        let (_t2, v2) = signer_pkg("sc", "1.1.0", Some(&key_b));
        expect_signer_refusal(mgr.install(&v2, true, true).unwrap_err());
    }

    #[test]
    fn signature_removed_requires_confirmation() {
        let (mgr, _tmp) = manager();
        let key = crate::plugin::generate_keypair("A");
        let (_t1, v1) = signer_pkg("sc", "1.0.0", Some(&key));
        mgr.install_with(&v1, PLAIN).unwrap();

        let (_t2, v2) = signer_pkg("sc", "1.1.0", None);
        let (change, _) = expect_signer_refusal(mgr.install_with(&v2, PLAIN).unwrap_err());
        assert_eq!(change.kind, SignerChangeKind::SignatureRemoved);
        assert_eq!(
            change.installed_key_id.as_deref(),
            Some(key.key_id.as_str())
        );
        assert_eq!(change.incoming_key_id, None);
        assert_eq!(mgr.get("sc").unwrap().manifest.version, "1.0.0");

        mgr.install_with(&v2, SIGNER_CONFIRMED).unwrap();
        assert_eq!(recorded_signer(&mgr, "sc"), Some(PackageSigner::Unsigned));
        // Unsigned over (now) unsigned proceeds.
        let (_t3, v3) = signer_pkg("sc", "1.2.0", None);
        mgr.install_with(&v3, PLAIN).unwrap();
    }

    #[test]
    fn newly_signed_proceeds_and_records_the_key() {
        let (mgr, _tmp) = manager();
        let key_a = crate::plugin::generate_keypair("A");
        let key_b = crate::plugin::generate_keypair("B");
        let (_t1, v1) = signer_pkg("sc", "1.0.0", None);
        mgr.install_with(&v1, PLAIN).unwrap();
        assert_eq!(recorded_signer(&mgr, "sc"), Some(PackageSigner::Unsigned));

        let (_t2, v2) = signer_pkg("sc", "1.1.0", Some(&key_a));
        mgr.install_with(&v2, PLAIN).unwrap();
        assert_eq!(
            recorded_signer(&mgr, "sc").and_then(|s| s.key_id().map(str::to_owned)),
            Some(key_a.key_id.clone())
        );
        // The recorded key is now what later updates are compared against.
        let (_t3, v3) = signer_pkg("sc", "1.2.0", Some(&key_b));
        let (change, _) = expect_signer_refusal(mgr.install_with(&v3, PLAIN).unwrap_err());
        assert_eq!(change.kind, SignerChangeKind::KeyChanged);
    }

    /// Strip the `signer` field from a plugin's state record, as a state file
    /// written before #3489 would look.
    fn forget_signer(mgr: &PluginManager, id: &str) {
        let mut state = mgr.read_state_store().unwrap();
        state.plugins.get_mut(id).unwrap().signer = None;
        mgr.write_state_store(&state).unwrap();
    }

    #[test]
    fn legacy_signed_install_falls_back_to_the_extracted_signature() {
        let (mgr, _tmp) = manager();
        let key_a = crate::plugin::generate_keypair("A");
        let key_b = crate::plugin::generate_keypair("B");
        let (_t1, v1) = signer_pkg("sc", "1.0.0", Some(&key_a));
        mgr.install_with(&v1, PLAIN).unwrap();
        forget_signer(&mgr, "sc");
        assert!(mgr.root().join("sc").join(SIGNATURE_FILE).exists());

        let (_t2, v2) = signer_pkg("sc", "1.1.0", Some(&key_b));
        let (change, _) = expect_signer_refusal(mgr.install_with(&v2, PLAIN).unwrap_err());
        assert_eq!(change.kind, SignerChangeKind::KeyChanged);
        assert_eq!(
            change.installed_key_id.as_deref(),
            Some(key_a.key_id.as_str())
        );

        // Same key on a legacy install proceeds, and the first replace records it.
        let (_t3, v3) = signer_pkg("sc", "1.2.0", Some(&key_a));
        mgr.install_with(&v3, PLAIN).unwrap();
        assert_eq!(
            recorded_signer(&mgr, "sc").and_then(|s| s.key_id().map(str::to_owned)),
            Some(key_a.key_id.clone())
        );
    }

    #[test]
    fn legacy_unsigned_install_is_recognised_as_unsigned() {
        let (mgr, _tmp) = manager();
        let key = crate::plugin::generate_keypair("A");
        let (_t1, v1) = signer_pkg("sc", "1.0.0", None);
        mgr.install_with(&v1, PLAIN).unwrap();
        forget_signer(&mgr, "sc");

        let (_t2, v2) = signer_pkg("sc", "1.1.0", Some(&key));
        mgr.install_with(&v2, PLAIN).unwrap();
        assert!(recorded_signer(&mgr, "sc").is_some());
    }

    #[test]
    fn legacy_install_with_unreadable_signature_is_unverifiable() {
        let (mgr, _tmp) = manager();
        let key_a = crate::plugin::generate_keypair("A");
        let (_t1, v1) = signer_pkg("sc", "1.0.0", Some(&key_a));
        mgr.install_with(&v1, PLAIN).unwrap();
        forget_signer(&mgr, "sc");
        std::fs::write(mgr.root().join("sc").join(SIGNATURE_FILE), b"not json").unwrap();

        // Even the same key cannot be proven — fail closed.
        let (_t2, v2) = signer_pkg("sc", "1.1.0", Some(&key_a));
        let (change, _) = expect_signer_refusal(mgr.install_with(&v2, PLAIN).unwrap_err());
        assert_eq!(change.kind, SignerChangeKind::Unverifiable);
        assert_eq!(change.installed_key_id, None);
        mgr.install_with(&v2, SIGNER_CONFIRMED).unwrap();
    }

    #[test]
    fn inconsistent_legacy_signature_is_unverifiable() {
        let (mgr, _tmp) = manager();
        let key_a = crate::plugin::generate_keypair("A");
        let key_b = crate::plugin::generate_keypair("B");
        let (_t1, v1) = signer_pkg("sc", "1.0.0", Some(&key_a));
        mgr.install_with(&v1, PLAIN).unwrap();
        forget_signer(&mgr, "sc");
        // Rewrite the on-disk keyId to claim key B while keeping key A's public key.
        let path = mgr.root().join("sc").join(SIGNATURE_FILE);
        let mut sig: PackageSignature =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        sig.key_id = key_b.key_id.clone();
        std::fs::write(&path, serde_json::to_string(&sig).unwrap()).unwrap();

        let (_t2, v2) = signer_pkg("sc", "1.1.0", Some(&key_b));
        let (change, _) = expect_signer_refusal(mgr.install_with(&v2, PLAIN).unwrap_err());
        assert_eq!(change.kind, SignerChangeKind::Unverifiable);
    }

    #[test]
    fn key_change_combined_with_downgrade_needs_both_confirmations() {
        let (mgr, _tmp) = manager();
        let key_a = crate::plugin::generate_keypair("A");
        let key_b = crate::plugin::generate_keypair("B");
        let (_t1, v1) = signer_pkg("sc", "1.4.0", Some(&key_a));
        mgr.install_with(&v1, PLAIN).unwrap();
        let (_t2, older) = signer_pkg("sc", "1.2.0", Some(&key_b));

        // Nothing confirmed: one refusal carrying both changes.
        let (signer, version) = expect_signer_refusal(mgr.install_with(&older, PLAIN).unwrap_err());
        assert_eq!(signer.kind, SignerChangeKind::KeyChanged);
        let version = version.expect("the pending downgrade rides along");
        assert_eq!(version.kind, VersionChangeKind::Downgrade);

        // Version confirmed only: still refused on the signer, no pending version.
        let version_only = InstallOptions {
            confirm_version_change: true,
            ..PLAIN
        };
        let (_, version) =
            expect_signer_refusal(mgr.install_with(&older, version_only).unwrap_err());
        assert!(version.is_none());

        // Signer confirmed only: the version gate still refuses.
        let err = mgr.install_with(&older, SIGNER_CONFIRMED).unwrap_err();
        assert!(
            matches!(&err, PluginManagerError::VersionChangeUnconfirmed(c)
                if c.kind == VersionChangeKind::Downgrade),
            "{err:?}"
        );
        assert_eq!(mgr.get("sc").unwrap().manifest.version, "1.4.0");

        // Both confirmed: proceeds.
        let both = InstallOptions {
            confirm_version_change: true,
            confirm_signer_change: true,
            ..PLAIN
        };
        mgr.install_with(&older, both).unwrap();
        assert_eq!(mgr.get("sc").unwrap().manifest.version, "1.2.0");
    }

    #[test]
    fn uninstall_then_install_other_key_is_fresh() {
        let (mgr, _tmp) = manager();
        let key_a = crate::plugin::generate_keypair("A");
        let key_b = crate::plugin::generate_keypair("B");
        let (_t1, v1) = signer_pkg("sc", "1.0.0", Some(&key_a));
        mgr.install_with(&v1, PLAIN).unwrap();
        mgr.uninstall("sc").unwrap();
        let (_t2, v2) = signer_pkg("sc", "1.0.0", Some(&key_b));
        mgr.install_with(&v2, PLAIN).unwrap();
    }

    #[test]
    fn uninstall_removes_dir_state_and_settings() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("gone", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();

        let mut s = Map::new();
        s.insert("k".into(), Value::from("v"));
        mgr.update_settings("gone", s).unwrap();
        // The plugin's private data directory (#3576) goes too.
        let data_dir = crate::plugin::prepare_plugin_data_dir(mgr.root(), "gone").unwrap();
        std::fs::write(Path::new(&data_dir).join("cache"), b"x").unwrap();

        mgr.uninstall("gone").unwrap();
        assert!(!mgr.root().join("gone").exists());
        assert!(!Path::new(&data_dir).exists());
        assert!(mgr.list().unwrap().is_empty());
        // Settings and state records are dropped.
        assert!(!mgr
            .read_settings_store()
            .unwrap()
            .plugins
            .contains_key("gone"));
        assert!(!mgr.read_state_store().unwrap().plugins.contains_key("gone"));
    }

    /// #4294: uninstall drops the plugin's native trust
    /// acknowledgment, so a reinstall under the same id asks again.
    #[test]
    fn uninstall_revokes_the_native_trust_acknowledgment() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("gone", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();
        let mut trust = crate::plugin::NativeTrustStore::load(mgr.root());
        trust.set_native_enabled(true).unwrap();
        let binding = crate::plugin::TrustBinding::new("hash", &mgr.get("gone").unwrap().manifest);
        trust.acknowledge("gone", &binding).unwrap();
        trust.acknowledge("kept", &binding).unwrap();

        mgr.uninstall("gone").unwrap();
        let trust = crate::plugin::NativeTrustStore::load(mgr.root());
        assert!(trust.ack("gone").is_none());
        assert!(
            trust.ack("kept").is_some(),
            "other plugins keep their trust"
        );
        assert!(trust.is_native_enabled(), "the global switch is untouched");
    }

    /// #10041: trust writes on several threads at once each keep their change;
    /// none saves an older copy of `native-plugin-trust.json` over another.
    #[test]
    fn parallel_native_trust_writes_keep_every_change() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("p", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();
        let binding = crate::plugin::TrustBinding::new("hash", &mgr.get("p").unwrap().manifest);
        mgr.update_native_trust(|s| s.acknowledge("doomed", &binding))
            .unwrap();
        const WRITERS: usize = 12;
        let barrier = std::sync::Barrier::new(WRITERS + 2);
        std::thread::scope(|scope| {
            for i in 0..WRITERS {
                let (mgr, binding, barrier) = (&mgr, &binding, &barrier);
                scope.spawn(move || {
                    barrier.wait();
                    mgr.update_native_trust(|s| s.acknowledge(&format!("p{i}"), binding))
                        .unwrap();
                });
            }
            scope.spawn(|| {
                barrier.wait();
                mgr.update_native_trust(|s| s.set_native_enabled(true))
                    .unwrap();
            });
            scope.spawn(|| {
                barrier.wait();
                mgr.update_native_trust(|s| s.revoke("doomed")).unwrap();
            });
        });
        let trust = crate::plugin::NativeTrustStore::load(mgr.root());
        for i in 0..WRITERS {
            assert!(trust.ack(&format!("p{i}")).is_some(), "p{i} was lost");
        }
        assert!(trust.ack("doomed").is_none(), "the revoke was lost");
        assert!(trust.is_native_enabled(), "the switch was lost");
    }

    /// #4419: a listed native plugin carries the trust binding the Settings
    /// row renders, derived from the listed manifest; a theme plugin has none.
    #[test]
    fn listing_carries_the_native_trust_snapshot() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("theme", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();
        let dir = mgr.root().join("nat");
        let host = crate::plugin::host_target_triple();
        std::fs::create_dir_all(dir.join("backend").join(host)).unwrap();
        std::fs::write(
            dir.join("backend").join(host).join("lib.bin"),
            b"native bytes",
        )
        .unwrap();
        std::fs::write(
            dir.join(MANIFEST_FILE_NAME),
            format!(
                r#"{{
                "id": "nat", "name": "N", "version": "1.0.0", "author": "a",
                "description": "d", "license": "MIT", "apiVersion": "1.1",
                "platforms": ["linux", "macos", "windows"], "permissions": ["terminal"],
                "extensions": {{ "terminalBackend": {{
                    "connectionType": "nat", "displayName": "N", "configSchema": {{}},
                    "libraries": {{ "{host}": "backend/{host}/lib.bin" }}
                }} }}
            }}"#
            ),
        )
        .unwrap();

        let listed = mgr.list().unwrap();
        let native = listed.iter().find(|p| p.manifest.id == "nat").unwrap();
        let (_, on_disk) =
            crate::plugin::native_trust_binding_with_snapshot(mgr.root(), "nat").unwrap();
        assert_eq!(native.trust_snapshot.as_ref(), Some(&on_disk));
        let theme = listed.iter().find(|p| p.manifest.id == "theme").unwrap();
        assert!(theme.trust_snapshot.is_none());
        // On the wire as `trustSnapshot`, omitted when absent.
        let json = serde_json::to_value(native).unwrap();
        assert_eq!(
            json["trustSnapshot"]["librarySha256"],
            on_disk.library_sha256
        );
        assert!(serde_json::to_value(theme)
            .unwrap()
            .get("trustSnapshot")
            .is_none());
    }

    /// Windows: uninstall also deletes the plugin's AppContainer profile
    /// (#4187).
    #[cfg(windows)]
    #[test]
    fn uninstall_removes_the_appcontainer_profile() {
        use termihub_plugin_runner::appcontainer::{profile_exists, AppContainer};
        let (mgr, tmp) = manager();
        let id = format!("ac-gone-{}", std::process::id());
        let pkg = make_package(tmp.path(), &manifest_json(&id, "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();
        AppContainer::ensure(&id).unwrap();
        assert!(profile_exists(&id).unwrap());
        mgr.uninstall(&id).unwrap();
        assert!(!profile_exists(&id).unwrap());
    }

    #[test]
    fn uninstall_unknown_is_not_found() {
        let (mgr, _t) = manager();
        assert!(matches!(
            mgr.uninstall("nope"),
            Err(PluginManagerError::NotFound(_))
        ));
    }

    #[test]
    fn disable_then_enable_persists() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("toggle", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();

        let disabled = mgr.disable("toggle").unwrap();
        assert_eq!(disabled.state, PluginState::Disabled);
        // Persisted across a fresh scan.
        assert_eq!(mgr.get("toggle").unwrap().state, PluginState::Disabled);
        assert_eq!(mgr.list().unwrap()[0].state, PluginState::Disabled);

        let enabled = mgr.enable("toggle").unwrap();
        assert_eq!(enabled.state, PluginState::Installed);
        assert_eq!(mgr.get("toggle").unwrap().state, PluginState::Installed);
    }

    #[test]
    fn an_auto_disabled_plugin_shows_its_reason_until_re_enabled() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("crashy", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();

        // What the host persists when the crash budget is spent (#4184).
        super::super::plugin_state::record_auto_disable(
            mgr.root(),
            "crashy",
            "Switched off after 3 crashes",
        )
        .unwrap();
        let plugin = mgr.get("crashy").unwrap();
        assert_eq!(plugin.state, PluginState::Disabled);
        assert_eq!(
            plugin.error_message.as_deref(),
            Some("Switched off after 3 crashes")
        );

        // Re-enable clears the reason; a later user disable shows none.
        assert_eq!(mgr.enable("crashy").unwrap().error_message, None);
        let disabled = mgr.disable("crashy").unwrap();
        assert_eq!(disabled.state, PluginState::Disabled);
        assert_eq!(disabled.error_message, None);
    }

    #[test]
    fn enable_unknown_is_not_found() {
        let (mgr, _t) = manager();
        assert!(matches!(
            mgr.enable("ghost"),
            Err(PluginManagerError::NotFound(_))
        ));
    }

    #[test]
    fn settings_round_trip() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("cfg", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();

        // Empty by default.
        assert!(mgr.get_settings("cfg").unwrap().is_empty());

        let mut values = Map::new();
        values.insert("namespace".into(), Value::from("prod"));
        values.insert("retries".into(), Value::from(3));
        mgr.update_settings("cfg", values.clone()).unwrap();

        let read_back = mgr.get_settings("cfg").unwrap();
        assert_eq!(read_back, values);

        // Survives a fresh manager over the same root.
        let mgr2 = PluginManager::new(mgr.root());
        assert_eq!(mgr2.get_settings("cfg").unwrap(), values);
    }

    #[test]
    fn settings_of_unknown_plugin_is_not_found() {
        let (mgr, _t) = manager();
        assert!(matches!(
            mgr.get_settings("nope"),
            Err(PluginManagerError::NotFound(_))
        ));
        assert!(matches!(
            mgr.update_settings("nope", Map::new()),
            Err(PluginManagerError::NotFound(_))
        ));
    }

    #[test]
    fn incompatible_api_version_surfaces_as_state() {
        // Install a compatible plugin, then hand-edit its manifest to an
        // incompatible API version — simulating a host upgrade under a plugin
        // that was installed while still compatible.
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("legacy", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();

        let manifest_path = mgr.root().join("legacy").join(MANIFEST_FILE_NAME);
        let bumped = manifest_json("legacy", "2.0");
        std::fs::write(&manifest_path, bumped).unwrap();

        assert_eq!(mgr.get("legacy").unwrap().state, PluginState::Incompatible);
        assert_eq!(mgr.list().unwrap()[0].state, PluginState::Incompatible);
    }

    #[test]
    fn install_refuses_incompatible_package() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("future", "2.0"), &[]);
        assert!(matches!(
            mgr.install(&pkg, true, false),
            Err(PluginManagerError::Package(
                PluginPackageError::IncompatibleApiVersion { .. }
            ))
        ));
        // Nothing was extracted.
        assert!(!mgr.root().join("future").exists());
    }

    #[test]
    fn read_file_returns_bytes_and_blocks_traversal() {
        let (mgr, tmp) = manager();
        let pkg = make_package(
            tmp.path(),
            &manifest_json("assets", "1.0"),
            &[("themes/dark.json", b"{\"bg\":\"#111\"}")],
        );
        mgr.install(&pkg, true, false).unwrap();

        let bytes = mgr.read_file("assets", "themes/dark.json").unwrap();
        assert_eq!(bytes, b"{\"bg\":\"#111\"}");

        for bad in ["../secret", "/etc/passwd", "themes/../../escape", ""] {
            assert!(
                matches!(
                    mgr.read_file("assets", bad),
                    Err(PluginManagerError::PathTraversal(_))
                ),
                "path {bad:?} should be refused"
            );
        }
    }

    #[test]
    fn read_file_blocks_traversing_id() {
        let (mgr, tmp) = manager();
        let pkg = make_package(
            tmp.path(),
            &manifest_json("assets", "1.0"),
            &[("themes/dark.json", b"{\"bg\":\"#111\"}")],
        );
        mgr.install(&pkg, true, false).unwrap();

        // A secret file living *outside* the plugin root that a traversing id
        // would otherwise reach.
        let secret = mgr.root().parent().unwrap().join("secret.json");
        std::fs::write(&secret, b"top secret").unwrap();

        // The `id` argument comes straight from the renderer over IPC and must
        // be validated with the same slug rule as at manifest time: anything
        // containing path separators, `..`, or non-slug characters is refused
        // before it is joined into a filesystem path.
        for bad_id in [
            "..",
            "../secret",
            "../../etc",
            "assets/../..",
            "/etc",
            "foo/bar",
            "as..sets",
            "",
        ] {
            assert!(
                matches!(
                    mgr.read_file(bad_id, "secret.json"),
                    Err(PluginManagerError::PathTraversal(_))
                ),
                "id {bad_id:?} should be refused"
            );
        }

        // The valid id still resolves normally.
        let bytes = mgr.read_file("assets", "themes/dark.json").unwrap();
        assert_eq!(bytes, b"{\"bg\":\"#111\"}");
    }

    #[test]
    fn extraction_rejects_zip_slip() {
        // A package whose entry tries to escape via `..`. `enclosed_name`
        // returns None for it, so install fails with UnsafePath and writes
        // nothing outside the plugin dir.
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("evil.termihub-plugin");
        let file = std::fs::File::create(&path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        zip.start_file(MANIFEST_FILE_NAME, opts).unwrap();
        zip.write_all(manifest_json("evil", "1.0").as_bytes())
            .unwrap();
        // Escaping entry.
        zip.start_file("../escaped.txt", opts).unwrap();
        zip.write_all(b"pwned").unwrap();
        zip.finish().unwrap();

        let (mgr, _t) = manager();
        let result = mgr.install(&path, true, false);
        assert!(
            matches!(result, Err(PluginManagerError::UnsafePath(_))),
            "got: {result:?}"
        );
        assert!(!mgr.root().join("evil").exists());
        assert!(!tmp.path().join("escaped.txt").exists());
    }

    #[test]
    fn scan_skips_dirs_without_manifest_and_surfaces_broken_ones() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("real", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();

        // A stray directory with no manifest (skipped), and one with garbage —
        // surfaced as `Error` so the user can see and uninstall it (#4392).
        std::fs::create_dir_all(mgr.root().join("stray")).unwrap();
        std::fs::create_dir_all(mgr.root().join("broken")).unwrap();
        std::fs::write(mgr.root().join("broken").join(MANIFEST_FILE_NAME), "{ bad").unwrap();

        let list = mgr.list().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].manifest.id, "broken");
        assert_eq!(list[0].state, PluginState::Error);
        assert!(list[0].error_message.is_some());
        assert_eq!(list[1].manifest.id, "real");
        assert_eq!(list[1].state, PluginState::Installed);
    }

    #[test]
    fn lifecycle_hook_error_surfaces_as_error_state() {
        struct FailingHook;
        impl PluginLifecycleHook for FailingHook {
            fn on_enable(&self, _plugin: &InstalledPlugin) -> Result<(), String> {
                Err("boom".into())
            }
        }

        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");
        let mgr = PluginManager::with_hook(root, Arc::new(FailingHook));
        let pkg = make_package(tmp.path(), &manifest_json("hooked", "1.0"), &[]);

        // Install runs on_enable, which fails: state is Error with the message.
        let installed = mgr.install(&pkg, true, false).unwrap();
        assert_eq!(installed.state, PluginState::Error);
        assert_eq!(installed.error_message.as_deref(), Some("boom"));

        // But the plugin is on disk and enabled; a plain scan (no hook) reports
        // it as installed.
        assert!(mgr.root().join("hooked").exists());
    }

    #[test]
    fn install_refuses_untrusted_source_without_acceptance() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("untrusted", "1.0"), &[]);

        // Every package is unsigned → untrusted; installing without accepting
        // the risk is refused before anything is extracted.
        assert!(matches!(
            mgr.install(&pkg, false, false),
            Err(PluginManagerError::UntrustedSourceNotAccepted)
        ));
        assert!(!mgr.root().join("untrusted").exists());

        // The trust assessment surfaces the warning the UI shows.
        let trust = mgr.assess_trust(&pkg);
        assert!(trust.requires_acceptance());
        assert!(!trust.warning.is_empty());

        // Accepting the risk installs it.
        let installed = mgr.install(&pkg, true, false).unwrap();
        assert_eq!(installed.manifest.id, "untrusted");
        assert!(mgr.root().join("untrusted").exists());
    }

    /// Sign an on-disk package in place, returning the key that signed it.
    fn sign(pkg: &Path) -> crate::plugin::SigningKeyFile {
        let key = crate::plugin::generate_keypair("Test Publisher");
        crate::plugin::sign_package(pkg, &key).unwrap();
        key
    }

    #[test]
    fn install_verified_key_needs_no_acceptance() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("verified", "1.0"), &[]);
        let key = sign(&pkg);
        // Pin the key so the package assesses as Verified.
        mgr.pin_publisher(&key.key_id, &key.public_key, "Test Publisher")
            .unwrap();

        assert_eq!(
            mgr.assess_trust(&pkg).level,
            TrustLevel::Verified {
                publisher: "Test Publisher".into()
            }
        );
        // Installs with neither accept_untrusted nor trust_publisher.
        let installed = mgr.install(&pkg, false, false).unwrap();
        assert_eq!(installed.manifest.id, "verified");
        assert!(mgr.root().join("verified").exists());
    }

    #[test]
    fn install_signed_unknown_pins_key_on_trust() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("signed", "1.0"), &[]);
        let key = sign(&pkg);

        // Signed-but-unknown: installs without accept_untrusted, and pins the key
        // when the user opts in — after which it re-assesses as Verified.
        assert!(matches!(
            mgr.assess_trust(&pkg).level,
            TrustLevel::Signed { .. }
        ));
        let installed = mgr.install(&pkg, false, true).unwrap();
        assert_eq!(installed.manifest.id, "signed");

        assert!(mgr
            .trusted_publishers()
            .unwrap()
            .iter()
            .any(|p| p.key_id == key.key_id));
        assert!(matches!(
            mgr.assess_trust(&pkg).level,
            TrustLevel::Verified { .. }
        ));
    }

    #[test]
    fn install_signed_unknown_without_trust_does_not_pin() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("once", "1.0"), &[]);
        let key = sign(&pkg);

        // Install once without pinning — allowed, but the key is not trusted.
        mgr.install(&pkg, false, false).unwrap();
        assert!(!mgr
            .trusted_publishers()
            .unwrap()
            .iter()
            .any(|p| p.key_id == key.key_id));
    }

    #[test]
    fn install_blocks_tampered_package_with_no_override() {
        use crate::plugin::{
            generate_keypair, sha256_digest, sign_digests, signing_key_from_base64,
        };
        let (mgr, tmp) = manager();

        // A valid manifest, but a signature.json whose digest is over different
        // bytes than the actual manifest → digest mismatch → Tampered.
        let key = generate_keypair("Attacker");
        let signing_key = signing_key_from_base64(&key.private_key).unwrap();
        let digests =
            std::iter::once((MANIFEST_FILE_NAME.to_owned(), sha256_digest(b"different"))).collect();
        let sig = sign_digests(&signing_key, digests, "t".into());
        let sig_json = serde_json::to_vec(&sig).unwrap();
        let pkg = make_package(
            tmp.path(),
            &manifest_json("evil", "1.0"),
            &[("signature.json", &sig_json)],
        );

        assert_eq!(mgr.assess_trust(&pkg).level, TrustLevel::Tampered);
        // Blocked even with both flags set — a tampered signature has no override.
        assert!(matches!(
            mgr.install(&pkg, true, true),
            Err(PluginManagerError::SignatureTampered)
        ));
        assert!(!mgr.root().join("evil").exists());
    }

    /// Read a single entry's bytes from a `.termihub-plugin` on disk.
    fn read_zip_entry(pkg: &Path, name: &str) -> Vec<u8> {
        let file = std::fs::File::open(pkg).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        let mut entry = archive.by_name(name).unwrap();
        let mut buf = Vec::new();
        entry.read_to_end(&mut buf).unwrap();
        buf
    }

    #[test]
    fn extract_binds_signed_package_and_writes_verified_bytes() {
        // The happy path: extracting a signed package whose bytes match the
        // signer the trust gate approved writes every entry to disk.
        let tmp = TempDir::new().unwrap();
        let pkg = make_package(
            tmp.path(),
            &manifest_json("bound", "1.0"),
            &[("backend/lib.so", b"\x7fELF-GOOD")],
        );
        let key = sign(&pkg);

        let dest = tmp.path().join("out");
        extract_package(&pkg, &dest, Some(&key.key_id)).unwrap();
        assert!(dest.join(MANIFEST_FILE_NAME).exists());
        assert_eq!(
            std::fs::read(dest.join("backend/lib.so")).unwrap(),
            b"\x7fELF-GOOD"
        );
    }

    #[test]
    fn extract_rejects_content_altered_between_verify_and_extract() {
        // Regression for #2045 (verify-then-use TOCTOU): the trust gate verified a
        // signed package under `key`, then the package file was swapped for one
        // whose backend bytes differ from what was signed (its old signature.json
        // reused). Extraction must re-bind to the signed digest map and refuse,
        // never landing the attacker's bytes on disk.
        let tmp = TempDir::new().unwrap();
        let good = make_package(
            tmp.path(),
            &manifest_json("toctou", "1.0"),
            &[("backend/lib.so", b"GOOD-BYTES")],
        );
        let key = sign(&good);
        let sig_json = read_zip_entry(&good, signature::SIGNATURE_FILE_NAME);

        // The swapped-in archive: same manifest, ATTACKER backend bytes, but the
        // original signature.json (signed over the GOOD bytes) reused verbatim.
        let evil_dir = tmp.path().join("evil");
        std::fs::create_dir_all(&evil_dir).unwrap();
        let tampered = make_package(
            &evil_dir,
            &manifest_json("toctou", "1.0"),
            &[
                ("backend/lib.so", b"ATTACKER-BYTES"),
                (signature::SIGNATURE_FILE_NAME, &sig_json),
            ],
        );

        let dest = tmp.path().join("out");
        let err = extract_package(&tampered, &dest, Some(&key.key_id)).unwrap_err();
        assert!(matches!(err, PluginManagerError::SignatureTampered));
        // Nothing signed-but-mismatched was written.
        assert!(!dest.join("backend/lib.so").exists());
    }

    #[test]
    fn extract_rejects_swap_to_a_different_signer() {
        // The gate approved signer A; the file was swapped for a package validly
        // signed by a *different* key B. Even though B's signature is internally
        // valid, extraction must refuse — the bytes are not the ones the gate
        // trusted.
        let tmp = TempDir::new().unwrap();
        let approved = make_package(tmp.path(), &manifest_json("signer", "1.0"), &[]);
        let key_a = sign(&approved);

        let other_dir = tmp.path().join("other");
        std::fs::create_dir_all(&other_dir).unwrap();
        let other = make_package(&other_dir, &manifest_json("signer", "1.0"), &[]);
        let key_b = sign(&other);
        assert_ne!(key_a.key_id, key_b.key_id);

        let dest = tmp.path().join("out");
        let err = extract_package(&other, &dest, Some(&key_a.key_id)).unwrap_err();
        assert!(matches!(err, PluginManagerError::SignatureTampered));
        assert!(!dest.join(MANIFEST_FILE_NAME).exists());
    }

    #[test]
    fn extract_rejects_signed_to_unsigned_swap() {
        // The gate verified a signature; the file was swapped for an unsigned
        // package. A signature the gate saw must still be present at extract time.
        let tmp = TempDir::new().unwrap();
        let unsigned = make_package(tmp.path(), &manifest_json("dropped", "1.0"), &[]);
        let dest = tmp.path().join("out");
        let err = extract_package(&unsigned, &dest, Some("sha256:approved")).unwrap_err();
        assert!(matches!(err, PluginManagerError::SignatureTampered));
        assert!(!dest.join(MANIFEST_FILE_NAME).exists());
    }

    #[test]
    fn extract_rejects_an_entry_over_the_decompression_budget() {
        // A package entry whose decompressed size exceeds the per-entry cap is
        // rejected while extracting, not read into memory — the extraction-path
        // half of the zip-bomb guard (#2046). Unsigned + `None` so the signature
        // binding does not short-circuit before the read.
        let tmp = TempDir::new().unwrap();
        let pkg = make_package(
            tmp.path(),
            &manifest_json("bomb", "1.0"),
            &[("bomb.bin", &[0u8; 4096])],
        );
        let dest = tmp.path().join("out");
        let err =
            extract_package_with_limits(&pkg, &dest, None, 64, 1_000_000, MAX_PACKAGE_ENTRIES)
                .unwrap_err();
        assert!(
            matches!(&err, PluginManagerError::Io(e) if e.kind() == std::io::ErrorKind::InvalidData),
            "expected an InvalidData io error, got: {err:?}"
        );
    }

    #[test]
    fn extract_rejects_when_total_budget_is_exhausted() {
        // Every entry is under the per-entry cap, but their sum blows the whole-
        // package budget — the running total must catch it on the extract path.
        let tmp = TempDir::new().unwrap();
        let pkg = make_package(
            tmp.path(),
            &manifest_json("many", "1.0"),
            &[("a.bin", &[0u8; 400]), ("b.bin", &[0u8; 400])],
        );
        let dest = tmp.path().join("out");
        let err = extract_package_with_limits(&pkg, &dest, None, 10_000, 600, MAX_PACKAGE_ENTRIES)
            .unwrap_err();
        assert!(
            matches!(&err, PluginManagerError::Io(e) if e.kind() == std::io::ErrorKind::InvalidData),
            "expected an InvalidData io error, got: {err:?}"
        );
    }

    #[test]
    fn extract_accepts_content_within_the_budget() {
        // Content comfortably under both budgets still extracts — the guard does
        // not reject legitimate packages.
        let tmp = TempDir::new().unwrap();
        let pkg = make_package(
            tmp.path(),
            &manifest_json("ok", "1.0"),
            &[("backend/lib.so", b"\x7fELF-small")],
        );
        let dest = tmp.path().join("out");
        extract_package_with_limits(&pkg, &dest, None, 1_000_000, 1_000_000, MAX_PACKAGE_ENTRIES)
            .expect("content within budget must extract");
        assert_eq!(
            std::fs::read(dest.join("backend/lib.so")).unwrap(),
            b"\x7fELF-small"
        );
    }

    #[test]
    fn extract_rejects_a_symlink_entry() {
        // A package carrying a symlink entry (pointing outside the plugin dir) is
        // refused before it can be written — even though its own path is contained,
        // an extracted symlink can escape the sandbox when followed later.
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("linky.termihub-plugin");
        let file = std::fs::File::create(&path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        zip.start_file(MANIFEST_FILE_NAME, opts).unwrap();
        zip.write_all(manifest_json("linky", "1.0").as_bytes())
            .unwrap();
        // A symlink entry whose target escapes the plugin directory.
        zip.add_symlink("themes/escape", "../../../../etc/passwd", opts)
            .unwrap();
        zip.finish().unwrap();

        let dest = tmp.path().join("out");
        let err = extract_package_with_limits(
            &path,
            &dest,
            None,
            1_000_000,
            1_000_000,
            MAX_PACKAGE_ENTRIES,
        )
        .unwrap_err();
        assert!(
            matches!(&err, PluginManagerError::SymlinkEntry(name) if name == "themes/escape"),
            "expected SymlinkEntry, got: {err:?}"
        );
        // Nothing about the symlink landed on disk.
        assert!(!dest.join("themes/escape").exists());
    }

    #[test]
    fn install_rejects_a_symlink_entry() {
        // End-to-end: install refuses a package with a symlink entry and leaves no
        // plugin directory behind.
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("linky.termihub-plugin");
        let file = std::fs::File::create(&path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        zip.start_file(MANIFEST_FILE_NAME, opts).unwrap();
        zip.write_all(manifest_json("linky", "1.0").as_bytes())
            .unwrap();
        zip.add_symlink("evil-link", "/etc/passwd", opts).unwrap();
        zip.finish().unwrap();

        let (mgr, _t) = manager();
        let result = mgr.install(&path, true, false);
        assert!(
            matches!(result, Err(PluginManagerError::SymlinkEntry(_))),
            "got: {result:?}"
        );
        assert!(!mgr.root().join("linky").exists());
    }

    #[test]
    fn extract_rejects_over_the_entry_count_cap() {
        // Two entries (manifest + one file) against an injected entry-count cap of
        // 1 — the extractor refuses the archive before writing anything.
        let tmp = TempDir::new().unwrap();
        let pkg = make_package(
            tmp.path(),
            &manifest_json("crowded", "1.0"),
            &[("themes/dark.json", b"{}")],
        );
        let dest = tmp.path().join("out");
        let err =
            extract_package_with_limits(&pkg, &dest, None, 1_000_000, 1_000_000, 1).unwrap_err();
        match err {
            PluginManagerError::Package(PluginPackageError::TooManyEntries { actual, max }) => {
                assert_eq!(actual, 2);
                assert_eq!(max, 1);
            }
            other => panic!("expected TooManyEntries, got: {other:?}"),
        }
        assert!(!dest.join("themes/dark.json").exists());
    }

    #[test]
    fn install_verified_signed_package_with_files_lands_on_disk() {
        // End-to-end: a signed package with real backend bytes, whose key is
        // trusted, still installs as Verified and lands every file — the binding
        // does not break the happy path.
        let (mgr, tmp) = manager();
        let pkg = make_package(
            tmp.path(),
            &manifest_json("verified-files", "1.0"),
            &[("backend/lib.so", b"\x7fELF-REAL")],
        );
        let key = sign(&pkg);
        mgr.pin_publisher(&key.key_id, &key.public_key, "Test Publisher")
            .unwrap();
        assert_eq!(
            mgr.assess_trust(&pkg).level,
            TrustLevel::Verified {
                publisher: "Test Publisher".into()
            }
        );

        let installed = mgr.install(&pkg, false, false).unwrap();
        assert_eq!(installed.manifest.id, "verified-files");
        let dir = mgr.root().join("verified-files");
        assert!(dir.join(MANIFEST_FILE_NAME).exists());
        assert_eq!(
            std::fs::read(dir.join("backend/lib.so")).unwrap(),
            b"\x7fELF-REAL"
        );
    }

    #[test]
    fn revoke_returns_signed_to_unknown() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("rev", "1.0"), &[]);
        let key = sign(&pkg);
        mgr.pin_publisher(&key.key_id, &key.public_key, "Pub")
            .unwrap();
        assert!(matches!(
            mgr.assess_trust(&pkg).level,
            TrustLevel::Verified { .. }
        ));

        // Revoking drops the package back to Signed (unknown).
        mgr.revoke_publisher(&key.key_id).unwrap();
        assert!(matches!(
            mgr.assess_trust(&pkg).level,
            TrustLevel::Signed { .. }
        ));
    }

    #[test]
    fn reconcile_disables_incompatible_after_api_bump() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("legacy", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();

        // Simulate a host upgrade under the plugin: its manifest now targets an
        // incompatible API version.
        let manifest_path = mgr.root().join("legacy").join(MANIFEST_FILE_NAME);
        std::fs::write(&manifest_path, manifest_json("legacy", "2.0")).unwrap();

        // Reconcile auto-disables it and reports it for notification.
        let disabled = mgr.reconcile_compatibility().unwrap();
        assert_eq!(disabled, vec!["legacy".to_string()]);
        // The persisted enabled flag is now off.
        assert!(!mgr.read_state_store().unwrap().plugins["legacy"].enabled);
        // Idempotent: a second run finds nothing (already disabled).
        assert!(mgr.reconcile_compatibility().unwrap().is_empty());
    }

    #[test]
    fn load_enabled_plugins_loads_enabled_and_skips_disabled_and_incompatible() {
        // A hook that records the ids it is asked to load, so we can assert the
        // startup path fires `on_enable` for exactly the enabled+compatible ones.
        #[derive(Default)]
        struct RecordingHook {
            enabled: Mutex<Vec<String>>,
        }
        impl PluginLifecycleHook for RecordingHook {
            fn on_enable(&self, plugin: &InstalledPlugin) -> Result<(), String> {
                self.enabled
                    .lock()
                    .unwrap()
                    .push(plugin.manifest.id.clone());
                Ok(())
            }
            // Simulate a real host: a plugin whose load succeeded is now active,
            // so the manager promotes it to `Active` (#2234).
            fn is_active(&self, id: &str) -> bool {
                self.enabled.lock().unwrap().iter().any(|i| i == id)
            }
        }

        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");

        // Session 1: install three plugins with a plain (no-op) manager, then
        // disable one and bump another to an incompatible API version — the state
        // a previous session would persist.
        {
            let mgr = PluginManager::new(&root);
            for id in ["keep-on", "turn-off", "too-new"] {
                let pkg_dir = TempDir::new().unwrap();
                let pkg = make_package(pkg_dir.path(), &manifest_json(id, "1.0"), &[]);
                mgr.install(&pkg, true, false).unwrap();
            }
            mgr.disable("turn-off").unwrap();
            // Make "too-new" incompatible by rewriting its manifest.
            let manifest_path = root.join("too-new").join(MANIFEST_FILE_NAME);
            std::fs::write(&manifest_path, manifest_json("too-new", "2.0")).unwrap();
        }

        // Session 2 (simulated restart): a manager with the recording hook. The
        // startup load must fire on_enable for the enabled+compatible plugin only.
        let hook = Arc::new(RecordingHook::default());
        let mgr2 = PluginManager::with_hook(&root, hook.clone());
        let loaded = mgr2.load_enabled_plugins().unwrap();

        assert_eq!(
            hook.enabled.lock().unwrap().as_slice(),
            &["keep-on".to_string()],
            "only the enabled, compatible plugin should be loaded"
        );
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].manifest.id, "keep-on");
        // A successful host load promotes the plugin to `Active` (#2234) — it is
        // no longer left at `Installed`.
        assert_eq!(loaded[0].state, PluginState::Active);
        assert!(loaded[0].error_message.is_none());
    }

    #[test]
    fn load_enabled_plugins_surfaces_a_failure_as_error_without_aborting() {
        // Fails to load one specific plugin; every other load succeeds.
        // Stateful like the real host: a plugin is only active once its load
        // actually succeeded, so `is_active` is false until `on_enable` ran (the
        // failing one never becomes active).
        struct FailFor {
            fail: &'static str,
            active: Mutex<Vec<String>>,
        }
        impl PluginLifecycleHook for FailFor {
            fn on_enable(&self, plugin: &InstalledPlugin) -> Result<(), String> {
                if plugin.manifest.id == self.fail {
                    return Err("boom".into());
                }
                self.active.lock().unwrap().push(plugin.manifest.id.clone());
                Ok(())
            }
            fn is_active(&self, id: &str) -> bool {
                self.active.lock().unwrap().iter().any(|i| i == id)
            }
        }

        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");
        {
            let mgr = PluginManager::new(&root);
            for id in ["broken", "healthy"] {
                let pkg_dir = TempDir::new().unwrap();
                let pkg = make_package(pkg_dir.path(), &manifest_json(id, "1.0"), &[]);
                mgr.install(&pkg, true, false).unwrap();
            }
        }

        let mgr2 = PluginManager::with_hook(
            &root,
            Arc::new(FailFor {
                fail: "broken",
                active: Mutex::new(Vec::new()),
            }),
        );
        let loaded = mgr2.load_enabled_plugins().unwrap();

        // Both enabled+compatible plugins were attempted; the failing one surfaces
        // as Error with its message, the other loads cleanly — startup carried on.
        let broken = loaded.iter().find(|p| p.manifest.id == "broken").unwrap();
        assert_eq!(broken.state, PluginState::Error);
        assert_eq!(broken.error_message.as_deref(), Some("boom"));
        let healthy = loaded.iter().find(|p| p.manifest.id == "healthy").unwrap();
        assert_eq!(healthy.state, PluginState::Active);
        assert!(healthy.error_message.is_none());
    }

    /// End-to-end through the **real** [`HostLifecycleHook`]/[`PluginHost`]: a
    /// frontend-only plugin (theme, no `terminalBackend` library) installed and
    /// enabled must reach `Active`, and `get`/`list` — the frontend's source of
    /// truth — must report it, so the theme/JS loaders that gate on `active`
    /// actually pick it up (#2234). Disable/re-enable round-trips the state.
    #[test]
    fn real_host_activates_a_frontend_only_plugin() {
        use crate::connection::ConnectionTypeRegistry;
        use crate::plugin::{HostLifecycleHook, PluginHost};

        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");
        let host = Arc::new(PluginHost::new(
            root.clone(),
            Arc::new(Mutex::new(ConnectionTypeRegistry::new())),
        ));
        let mgr =
            PluginManager::with_hook(&root, Arc::new(HostLifecycleHook::new(Arc::clone(&host))));

        let pkg_dir = TempDir::new().unwrap();
        let pkg = make_package(pkg_dir.path(), &manifest_json("themer", "1.0"), &[]);
        let installed = mgr.install(&pkg, true, false).unwrap();

        // Install enables + loads: the plugin is Active, and the list()/get() the
        // frontend reads report Active too — not stuck at Installed.
        assert_eq!(installed.state, PluginState::Active);
        assert_eq!(mgr.get("themer").unwrap().state, PluginState::Active);
        assert_eq!(mgr.list().unwrap()[0].state, PluginState::Active);
        // Active without a backend library (frontend-only).
        assert!(host.is_active("themer"));
        assert!(!host.is_loaded("themer"));

        // Disable tears it down; re-enable brings it back to Active.
        assert_eq!(mgr.disable("themer").unwrap().state, PluginState::Disabled);
        assert!(!host.is_active("themer"));
        assert_eq!(mgr.get("themer").unwrap().state, PluginState::Disabled);

        assert_eq!(mgr.enable("themer").unwrap().state, PluginState::Active);
        assert!(host.is_active("themer"));
        assert_eq!(mgr.get("themer").unwrap().state, PluginState::Active);
    }

    /// The startup path through the real host: a plugin persisted as enabled in a
    /// previous session (installed with no host, so left at `Installed`) is
    /// promoted to `Active` when `load_enabled_plugins` drives the host at boot.
    #[test]
    fn real_host_activates_enabled_plugins_at_startup() {
        use crate::connection::ConnectionTypeRegistry;
        use crate::plugin::{HostLifecycleHook, PluginHost};

        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");

        // Session 1: install with a plain manager (no host) — nothing loads, so
        // the plugin persists as enabled-but-not-active.
        {
            let mgr = PluginManager::new(&root);
            let pkg_dir = TempDir::new().unwrap();
            let pkg = make_package(pkg_dir.path(), &manifest_json("persisted", "1.0"), &[]);
            mgr.install(&pkg, true, false).unwrap();
            assert_eq!(mgr.get("persisted").unwrap().state, PluginState::Installed);
        }

        // Session 2 (restart): a real host loads already-enabled plugins at
        // startup, which promotes the persisted plugin to Active.
        let host = Arc::new(PluginHost::new(
            root.clone(),
            Arc::new(Mutex::new(ConnectionTypeRegistry::new())),
        ));
        let mgr =
            PluginManager::with_hook(&root, Arc::new(HostLifecycleHook::new(Arc::clone(&host))));
        let loaded = mgr.load_enabled_plugins().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].state, PluginState::Active);
        assert_eq!(mgr.get("persisted").unwrap().state, PluginState::Active);
    }

    #[test]
    fn installed_backend_types_lists_backend_plugins_sorted_by_id() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plugins");
        // Written straight to disk in reverse order: the scan must not depend on
        // directory order, and includes a plugin regardless of its enabled flag.
        for id in ["zeta", "alpha"] {
            let dir = root.join(id);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(MANIFEST_FILE_NAME), manifest_with_settings(id)).unwrap();
        }
        // A theme-only plugin declares no connection type.
        let theme = root.join("themer");
        std::fs::create_dir_all(&theme).unwrap();
        std::fs::write(
            theme.join(MANIFEST_FILE_NAME),
            manifest_json("themer", "1.0"),
        )
        .unwrap();

        assert_eq!(
            installed_backend_types(&root),
            vec![
                ("alpha".to_string(), "alpha".to_string()),
                ("zeta".to_string(), "zeta".to_string()),
            ]
        );
        assert!(installed_backend_types(&tmp.path().join("missing")).is_empty());
    }

    #[test]
    fn reconcile_leaves_compatible_plugins_enabled() {
        let (mgr, tmp) = manager();
        let pkg = make_package(tmp.path(), &manifest_json("fine", "1.0"), &[]);
        mgr.install(&pkg, true, false).unwrap();

        assert!(mgr.reconcile_compatibility().unwrap().is_empty());
        assert!(mgr.read_state_store().unwrap().plugins["fine"].enabled);
        assert_eq!(mgr.get("fine").unwrap().state, PluginState::Installed);
    }
}
