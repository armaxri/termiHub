//! Plugin package format and manifest contract.
//!
//! This module is the *foundation* of termiHub's plugin system (see
//! `docs/architecture/plugins.md`): it defines the on-disk package
//! format, the `manifest.json` data model and validator, and the
//! [`PluginManager`] management layer that installs, scans, and tracks
//! installed plugins.
//!
//! It also provides the **native host loader** (#1995): [`PluginHost`] runs a
//! plugin's backend dynamic library in its own sandboxed
//! `termihub-plugin-runner` process (ADR-19, [`sandbox`]) — never in termiHub
//! itself — over the stable ABI ([`termihub_plugin_api`]), and registers the
//! resulting [`PluginConnectionType`] into a [`ConnectionTypeRegistry`]. The management
//! layer stays decoupled from loading through the [`PluginLifecycleHook`] seam:
//! [`HostLifecycleHook`] wires a [`PluginHost`] into that seam so enabling or
//! disabling a plugin loads or unloads its backend. JS/theme registration and
//! connection-editor/session wiring remain later issues.
//!
//! [`ConnectionTypeRegistry`]: crate::connection::ConnectionTypeRegistry
//!
//! # The `.termihub-plugin` package format
//!
//! A plugin is distributed as a single `.termihub-plugin` file: a ZIP archive
//! with a fixed layout.
//!
//! ```text
//! my-plugin.termihub-plugin (ZIP)
//! ├── manifest.json           # required — plugin metadata and declarations
//! ├── backend/                # optional — Rust dynamic library
//! │   ├── my_plugin.dll       #   Windows
//! │   ├── libmy_plugin.so     #   Linux
//! │   └── libmy_plugin.dylib  #   macOS
//! ├── frontend/               # optional — JavaScript/CSS assets
//! │   ├── index.js            #   frontend entry point
//! │   └── styles.css          #   styles
//! ├── themes/                 # optional — ThemeDefinition JSON files
//! │   └── dracula.json
//! └── README.md               # optional — plugin documentation
//! ```
//!
//! Only `manifest.json` is required. The whole file must not exceed
//! [`MAX_PACKAGE_SIZE_BYTES`] (50 MB), which is enforced before the archive is
//! opened.
//!
//! # Validation
//!
//! [`validate_package`] is the entry point: it checks the size, opens the ZIP,
//! reads and parses `manifest.json`, runs semantic validation, and confirms
//! API-version compatibility — returning a trusted [`PluginManifest`] or a
//! descriptive [`PluginPackageError`]. API incompatibility is surfaced as its
//! own distinct outcome so callers can prompt the user to update rather than
//! treating it as a malformed package.
//!
//! # Packaging
//!
//! [`pack_plugin`] is the write side of the format: it turns a plugin *source
//! directory* into a `<id>-<version>.termihub-plugin` archive and then runs
//! [`validate_package`] over its own output, so the packaging tool can never emit
//! an artifact the host would reject. The `scripts/package-plugin.{sh,cmd}`
//! helpers build a backend crate's dynamic library and drive this function via
//! the `termihub-plugin-pack` binary.

mod abi_check;
mod access_diff;
mod anchored_fs;
mod capabilities;
mod connection;
mod fat_pack;
mod host;
mod host_context;
mod index_signature;
#[cfg(test)]
mod invalid_manifest_tests;
mod log_rate_limit;
mod manager;
mod manifest;
mod native_trust;
mod pack;
mod package;
#[cfg(test)]
mod path_placeholder_scope_tests;
mod path_placeholders;
#[cfg(test)]
mod persist_tests;
mod platform;
mod plugin_index;
mod plugin_state;
mod protected_locations;
#[cfg(test)]
mod protected_locations_tests;
mod pseudo_fs;
#[cfg(test)]
mod pseudo_fs_tests;
#[cfg(test)]
mod read_only_paths_tests;
pub mod sandbox;
mod security;
mod settings_migration;
mod signature;
mod signer_change;
mod trust_store;
mod update_check;
mod version_change;

pub use abi_check::PackWarning;
pub use access_diff::{AccessDelta, AccessDiffPath, ConnectionPolicyChange, PluginAccessDiff};
pub use capabilities::{ConnectionPolicy, DEFAULT_CONNECT_TIMEOUT, DEFAULT_MAX_CONNECTIONS};
pub use connection::{config_schema_to_settings_schema, PluginConnectionType};
pub use fat_pack::{
    merge_packages, package_platform_entries, platform_library_map, MultiPlatformPackError,
    PlatformEntry,
};
pub use host::{
    select_backend_library, BackendLoadOptions, HostError, HostLifecycleHook, LoadedPluginInfo,
    PluginHost,
};
pub use host_context::{
    prepare_plugin_data_dir, remove_plugin_data_dir, PluginDataDirError, PLUGIN_DATA_DIR_NAME,
    PLUGIN_LOG_TARGET,
};
#[cfg(feature = "plugin-index-signing-test-support")]
pub use index_signature::test_support as index_signature_test_support;
pub use index_signature::{
    embedded_index_keys, index_signed_message, IndexSignatureError, IndexSignaturePolicy,
    IndexSignatureStatus, INDEX_KEY_PLACEHOLDER_MARKER, INDEX_SIGNATURE_EXT, INDEX_SIGNING_DOMAIN,
    MAX_INDEX_SIGNATURE_BYTES,
};
pub use manager::{
    installed_backend_types, read_stored_settings, resolve_plugin_settings,
    resolve_plugin_settings_json, InstallOptions, InstalledPlugin, NoopLifecycleHook,
    PluginLifecycleHook, PluginManager, PluginManagerError, PluginState,
};
pub use manifest::{
    check_api_compatibility, is_valid_plugin_id, parse_manifest, ApiCompatibility,
    ConnectionPolicyManifest, ManifestParseError, ManifestValidationError, Platform,
    PluginExtensions, PluginManifest, PluginPermission, PluginSettingSchema,
    ProtocolParserExtension, SettingType, StatusBarWidgetExtension, TerminalBackendExtension,
    ThemeEntry, ThemeExtension, WidgetPosition, MAX_CONNECT_TIMEOUT_MS, MAX_MAX_CONNECTIONS,
    MIN_CONNECT_TIMEOUT_MS, MIN_MAX_CONNECTIONS,
};
pub use native_trust::{
    native_library_hash, native_trust_binding, native_trust_binding_with_snapshot,
    normalize_declared_path, AckAcceptances, AckStatus, ApprovedAccess, NativeAck,
    NativeTrustError, NativeTrustSnapshot, NativeTrustStore, TrustBinding, ACCESS_DIGEST_PREFIX,
    NATIVE_TRUST_DISCLOSURE, NATIVE_TRUST_FILE_NAME,
};
pub use pack::{
    pack_plugin, pack_plugin_signed, pack_plugin_with_report, sign_package, PackedPlugin,
    PluginPackError,
};
pub use package::{
    check_host_platform, validate_package, PluginPackageError, MANIFEST_FILE_NAME,
    MAX_PACKAGE_SIZE_BYTES,
};
pub use path_placeholders::{
    check_manifest_filesystem_path, resolve_filesystem_paths, resolve_filesystem_paths_for_host,
    PathPlaceholder, PlaceholderBases, ResolvedFilesystemPath, CONFIG_PLACEHOLDER,
    HOME_PLACEHOLDER,
};
pub use platform::{
    host_target_triple, is_valid_library_path, is_valid_target_triple,
    library_file_name_for_triple, BACKEND_DIR, HOST_TARGET_TRIPLE,
};
pub use plugin_index::{
    evaluate_index_entry, is_valid_sha256_hex, parse_plugin_index, HostFacts, IndexToolchain,
    InstallStatus, PluginIndex, PluginIndexEntry, PluginIndexEntryView, PluginIndexError,
    PluginIndexPackage, ToolchainStatus, ANY_PLATFORM, INDEX_SCHEMA_VERSION, MAX_INDEX_BYTES,
};
pub use protected_locations::{
    refused_filesystem_paths, ProtectedLocations, RefusedFilesystemPath,
};
pub use security::{
    assess_trust, check_declared_filesystem_path, FilesystemAccess, FilesystemScope,
    PermissionError, PermissionSet, RecoveryAction, RecoveryState, RestartTracker, TrustAssessment,
    TrustLevel, MAX_RESTART_ATTEMPTS,
};
pub use settings_migration::{migrate_settings, SettingsMigration};
pub use signature::{
    generate_keypair, key_id_from_public_key, sha256_digest, sign_digests, signing_key_from_base64,
    signing_payload, verify as verify_signature, verify_reader, verify_signed_archive,
    PackageSignature, PackageVerification, SignatureError, SigningKeyFile, VerifiedArchive,
    VerifiedIdentity, VerifiedSignature, DIGEST_ALGORITHM, SIGNATURE_ALGORITHM,
    SIGNATURE_FILE_NAME, SIGNATURE_FORMAT_VERSION,
};
pub use signer_change::{
    classify_signer_change, InstalledSigner, PackageSigner, SignerChange, SignerChangeKind,
};
/// The one authoritative plugin version: the native plugin ABI.
pub use termihub_plugin_api::{
    AbiIncompatibility, AbiVersion, PanicStrategy, Toolchain, ToolchainIncompatibility, ABI_1_1,
    CURRENT_PLUGIN_ABI_VERSION,
};
pub use trust_store::{
    first_party_trust_anchor_configured, TrustSource, TrustStore, TrustStoreError,
    TrustedPublisher, FIRST_PARTY_KEY_PLACEHOLDER_MARKER, FIRST_PARTY_PUBLISHER_LABEL,
};
pub use update_check::{
    evaluate_update, parse_update_document, validate_https_url, verify_package_sha256,
    UpdateCheckError, UpdateCheckOutcome, UpdateDocument, UpdateStatus, MAX_UPDATE_DOCUMENT_BYTES,
    MAX_UPDATE_URL_LEN,
};
pub use version_change::{
    classify_version_change, InstalledSnapshot, VersionChange, VersionChangeKind,
};
