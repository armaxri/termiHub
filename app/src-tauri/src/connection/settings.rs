use std::fs;
use std::path::PathBuf;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};

use super::id_changes::ConnectionIdRemap;
use super::recovery::RecoveryResult;
use super::shell_integration::ShellIntegrationSettings;
use crate::utils::config_paths::{resolve_app_config_dir, resolve_config_dir};
use crate::utils::fs::write_atomic;
use crate::utils::migrate::{
    guard_not_newer, load_store_with_recovery, load_versioned, LoadOutcome, VersionedStore,
};

const FILE_NAME: &str = "settings.json";

/// Configuration for a single external connection file.
///
/// The TypeScript DTO is generated from this struct via ts-rs.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct ExternalFileConfig {
    pub path: String,
    pub enabled: bool,
}

/// A Linux `/dev` prefix entry for the serial port scanner.
///
/// Built-in entries (`built_in: true`) can be toggled but not deleted.
/// User-added entries (`built_in: false`) can also be deleted.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SerialPortScanPrefix {
    pub prefix: String,
    pub enabled: bool,
    pub built_in: bool,
}

/// Returns the full default list of built-in serial port scan prefixes,
/// all enabled, derived from [`termihub_core::session::serial::DEFAULT_EXTRA_LINUX_PREFIXES`].
pub fn default_serial_port_scan_prefixes() -> Vec<SerialPortScanPrefix> {
    termihub_core::session::serial::DEFAULT_EXTRA_LINUX_PREFIXES
        .iter()
        .map(|&prefix| SerialPortScanPrefix {
            prefix: prefix.to_string(),
            enabled: true,
            built_in: true,
        })
        .collect()
}

/// A user-customized keybinding override entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct KeybindingOverrideEntry {
    pub action: String,
    pub key: String,
}

/// A user-imported custom TextMate grammar for Monaco syntax highlighting.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct CustomLanguageGrammar {
    /// Monaco language ID (e.g. "my-lang").
    pub id: String,
    /// Display name shown in the language picker.
    pub name: String,
    /// Full TextMate grammar JSON (stored inline so the original file is not needed).
    #[cfg_attr(test, ts(type = "Record<string, unknown>"))]
    pub grammar: serde_json::Value,
}

/// Helper for serde default that returns `true`.
fn default_true() -> bool {
    true
}

/// Read and discard a retired setting's stored value, whatever its shape
/// (#10114), so an old settings file never fails to load over it.
fn drop_retired_value<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<(), D::Error> {
    serde::de::IgnoredAny::deserialize(deserializer).map(|_| ())
}

/// Default maximum number of retained session-history entries.
fn default_session_history_limit() -> u32 {
    50
}

/// Layout configuration for UI section positioning and visibility.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct LayoutConfig {
    /// Where the activity bar sits (`left` / `right` / `top` / `hidden`).
    #[cfg_attr(test, ts(type = "\"left\" | \"right\" | \"top\" | \"hidden\""))]
    pub activity_bar_position: String,
    /// Which side the sidebar sits on (`left` / `right`).
    #[cfg_attr(test, ts(type = "\"left\" | \"right\""))]
    pub sidebar_position: String,
    pub sidebar_visible: bool,
    pub status_bar_visible: bool,
    /// Activity bar views hidden by the user via context menu.
    #[serde(default)]
    pub hidden_activity_bar_views: Vec<String>,
    /// The currently active sidebar panel (e.g. "connections", "files").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub sidebar_view: Option<String>,
    /// Whether the sidebar is currently collapsed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub sidebar_collapsed: Option<bool>,
    /// Whether the file browser shows hidden (dot-prefixed) entries. Absent
    /// shows them (termiHub is an expert tool, #7145); `false` hides them. Before
    /// this field existed the frontend sent it but the settings round-trip
    /// dropped it, so the toggle never survived a restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub show_hidden_files: Option<bool>,
    /// The sidebar's width the user dragged to, in layout px (#10157). Absent
    /// keeps the default width. The frontend still caps it at display time, so
    /// a width saved on a large monitor leaves the terminal room on a small one.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<f64>", optional))]
    pub sidebar_width: Option<f64>,
    /// The Connections section's share of the Connections / Remote agents
    /// pair, in percent (#10157). Absent splits the pair evenly.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<f64>", optional))]
    pub sidebar_section_share: Option<f64>,
    /// The Transfers list's height the user dragged to, in layout px (#10157).
    /// Absent keeps the default height.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<f64>", optional))]
    pub transfer_panel_height: Option<f64>,
    /// The sidebar File browser's sort, as the user last chose it from a column
    /// header or "Sort by" (#10180). Absent sorts by name, ascending. An
    /// unreadable value (say, a column from a newer build) is dropped, not fatal.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<FileListSort>", optional))]
    pub file_browser_sort: Option<FileListSort>,
    /// The sort a transfer pane opens with: the last one chosen in either pane
    /// (#10180). Absent sorts by name, ascending.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<FileListSort>", optional))]
    pub transfer_sort: Option<FileListSort>,
}

/// When this machine last saved a backup, and to which file (#8577).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct LastBackup {
    /// ISO 8601 time the backup file was written and verified.
    pub time: String,
    /// The file's name, without its folder.
    pub file_name: String,
}

/// Keyboard shortcuts a backup restore wrote that the app has not checked yet
/// (#8935). The restore stamps it on the settings when the backup carries
/// `keybindingOverrides`; on the next start the frontend converts Cmd and Ctrl
/// when the backup comes from another platform, drops the entries this build
/// refuses or that collide, reports what it skipped, and clears the marker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct PendingKeybindingRestore {
    /// The platform the backup was made on (`mac`, `windows` or `linux`);
    /// `None` for a backup from before the field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub platform: Option<String>,
}

/// Persisted state for the update checker.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(default, rename_all = "camelCase")]
pub struct UpdateSettings {
    /// Whether to automatically check for updates on startup and every 24 hours.
    #[serde(default = "default_true")]
    pub auto_check: bool,
    /// ISO 8601 timestamp of the last completed update check.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub last_check_time: Option<String>,
    /// Version string the user chose to skip (e.g. `"0.2.0"`). Cleared when a
    /// newer version is released or the user manually clears it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub skipped_version: Option<String>,
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self {
            auto_check: true,
            last_check_time: None,
            skipped_version: None,
        }
    }
}

/// `#[serde(with = "lenient")]` for an optional settings field: serializes as
/// usual, but deserializes leniently — a value of the wrong shape (e.g. an
/// out-of-range union string written by a newer build, or a malformed broadcast
/// group) resolves to `None`, the frontend default, instead of failing the whole
/// `settings.json` load, which would back the file up and reset *every*
/// setting. Mirrors the frontend's "invalid value → default" guards (#3802).
mod lenient {
    use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<T: Serialize, S: Serializer>(
        value: &Option<T>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        value.serialize(serializer)
    }

    pub fn deserialize<'de, T: DeserializeOwned, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<T>, D::Error> {
        let value = Option::<serde_json::Value>::deserialize(deserializer)?;
        Ok(value.and_then(|v| serde_json::from_value(v).ok()))
    }
}

/// A settings string union modelled as a Rust enum with a stable wire string.
pub trait SettingsUnion: Sized + Copy {
    /// The persisted wire string for this value.
    fn as_str(self) -> &'static str;
    /// Parse the persisted wire string; `None` for an unknown value.
    fn parse(value: &str) -> Option<Self>;
}

/// Define a settings string union as a Rust enum with a stable wire string.
///
/// Each variant's serde/ts-rs name is spelled out so the persisted JSON stays
/// byte-identical to the former plain-`String` field, and [`SettingsUnion`]
/// gives the few Rust callers the same string they used to read.
macro_rules! settings_union {
    (
        $(#[$meta:meta])*
        $name:ident { $( $(#[$vmeta:meta])* $variant:ident = $wire:literal ),+ $(,)? }
    ) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        #[cfg_attr(test, derive(ts_rs::TS))]
        #[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
        pub enum $name {
            $( $(#[$vmeta])* #[serde(rename = $wire)] $variant ),+
        }

        impl SettingsUnion for $name {
            fn as_str(self) -> &'static str {
                match self {
                    $( Self::$variant => $wire ),+
                }
            }

            fn parse(value: &str) -> Option<Self> {
                match value {
                    $( $wire => Some(Self::$variant), )+
                    _ => None,
                }
            }
        }
    };
}

settings_union! {
    /// The column a file list is sorted by.
    FileSortKey {
        /// The entry's name.
        Name = "name",
        /// The file size.
        Size = "size",
        /// The modification time.
        Modified = "modified",
    }
}

settings_union! {
    /// The direction a file list is sorted in.
    SortDirection {
        /// Ascending.
        Asc = "asc",
        /// Descending.
        Desc = "desc",
    }
}

/// A file list's sort: its column and direction (#10180).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct FileListSort {
    /// The sorted column.
    pub key: FileSortKey,
    /// The sort direction.
    pub dir: SortDirection,
}

settings_union! {
    /// Terminal cursor shape.
    CursorStyle {
        /// Solid block cursor.
        Block = "block",
        /// Underline cursor.
        Underline = "underline",
        /// Vertical bar cursor.
        Bar = "bar",
    }
}

settings_union! {
    /// How the previous session is restored on startup.
    RestoreLastSessionMode {
        /// Start fresh, never restore.
        Never = "never",
        /// Show a dialog offering to restore (the default).
        Ask = "ask",
        /// Restore silently.
        Always = "always",
    }
}

settings_union! {
    /// When closing something that holds a live session asks first (#5844).
    CloseLiveSessionConfirm {
        /// Ask for every close (the default).
        Always = "always",
        /// Ask only when a keyboard shortcut closes it.
        Shortcut = "shortcut",
        /// Ask only for pointer closes (tab X, middle-click, menu, panel close).
        Pointer = "pointer",
        /// Never ask.
        Never = "never",
        /// Ask only while a program is running in the session (#6751), told by
        /// the shell's OSC 133 command marks. A session whose shell reports no
        /// marks still asks: unknown never counts as idle.
        Running = "running",
    }
}

settings_union! {
    /// What happens to a shell tab when its shell exits normally (#6751).
    ShellExitTabAction {
        /// Close the tab (the default), with a Reopen toast.
        Close = "close",
        /// Keep the tab open on its session-end strip.
        Keep = "keep",
    }
}

settings_union! {
    /// Whether the app reduces motion (#6550). Overrides the OS
    /// `prefers-reduced-motion` preference unless it is `System`.
    ReduceMotion {
        /// Follow the operating system's "reduce motion" setting (the default).
        System = "system",
        /// Always reduce motion, whatever the operating system says.
        On = "on",
        /// Never reduce motion, whatever the operating system says.
        Off = "off",
    }
}

settings_union! {
    /// Where credentials are persisted.
    CredentialStorageMode {
        /// Encrypted with a user-provided master password.
        MasterPassword = "master_password",
        /// The native OS credential store.
        OsKeychain = "os_keychain",
        /// Not persisted.
        None = "none",
    }
}

settings_union! {
    /// What a right-click in the terminal does.
    RightClickBehavior {
        /// Open the context menu.
        ContextMenu = "contextMenu",
        /// Copy the selection, or paste when nothing is selected.
        QuickAction = "quickAction",
    }
}

settings_union! {
    /// Line ending sent on Enter and used to normalize pasted text.
    LineEnding {
        /// Carriage return (`\r`).
        Cr = "cr",
        /// Line feed (`\n`).
        Lf = "lf",
        /// Carriage return + line feed (`\r\n`).
        Crlf = "crlf",
    }
}

settings_union! {
    /// Durable log-file verbosity. Mirrors
    /// [`crate::utils::file_log::SELECTABLE_FILE_LOG_LEVELS`].
    FileLogLevel {
        /// File log disabled.
        Off = "off",
        /// Errors only.
        Error = "error",
        /// Warnings and errors.
        Warn = "warn",
        /// Informational (the default).
        Info = "info",
        /// Debug detail.
        Debug = "debug",
        /// Everything.
        Trace = "trace",
    }
}

/// A persistent named broadcast group (#3443).
///
/// Fields are declared in key order: groups used to round-trip through the
/// (sorted) `extra` map, so this order keeps existing files byte-identical.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct BroadcastGroup {
    /// Saved-connection ids that belong to the group.
    pub connection_ids: Vec<String>,
    /// Stable group id.
    pub id: String,
    /// User-visible group name (unique, case-insensitive).
    pub name: String,
}

/// The USB identity last seen on a serial port (#6969), so the "Same device"
/// ranking of the serial "port not found" picks survives a restart.
///
/// Only the identity is kept: no descriptions, no other ports. A USB serial
/// number identifies a device, not a secret, but it is this machine's own
/// data, so the key is left out of backups (`backup::sections`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct RememberedSerialDevice {
    /// The agent whose host has the port; absent for this computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub host: Option<String>,
    /// The configured port path (`/dev/ttyUSB0`, `COM5`).
    pub path: String,
    /// USB vendor id, hex (`"10c4"`).
    pub vendor_id: String,
    /// USB product id, hex (`"ea60"`).
    pub product_id: String,
    /// USB serial number, when the device reports one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub serial_number: Option<String>,
}

/// Application-wide settings persisted to disk.
///
/// The TypeScript `AppSettings` is generated from this struct via ts-rs
/// (#3802). Two kinds of ts-rs override keep the generated type equal to
/// the frontend contract without any change to the persisted JSON:
///
/// - Flags/values with a serde default (`default = "default_true"` etc.) are
///   always present on the Rust side, but a frontend-built settings object may
///   omit them (the frontend applies the same default), so they are emitted as
///   optional via `ts(as = "Option<…>", optional)`.
/// - Values the backend stores opaquely (`customThemes`, `syntaxHighlighting`)
///   or whose TS type is owned elsewhere (`theme`) are
///   typed via `ts(type = …)`, pointing at the frontend-owned type.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    pub version: String,
    pub external_connection_files: Vec<ExternalFileConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub default_user: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub default_ssh_key_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub default_shell: Option<String>,
    /// The program Settings ▸ Default shell ▸ Other shell… runs (#7896), read
    /// only while `default_shell` is `"custom"`. New terminal opens it the way
    /// a saved local-shell connection opens its `customShellPath`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub default_custom_shell_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(
            optional,
            type = "\"dark\" | \"light\" | \"solarized-dark\" | \"solarized-light\" | \"high-contrast-dark\" | \"high-contrast-light\" | \"system\" | `custom:${string}`"
        )
    )]
    pub theme: Option<String>,
    /// User-defined custom color themes (#1879). The full shape is owned by the
    /// frontend (`app/src/themes/types.ts` / `ThemeDefinition[]`); the backend only
    /// persists it verbatim, so it is stored as an opaque JSON value rather than
    /// mirrored as a typed struct. Absent → no custom themes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(
            optional,
            type = "Array<import(\"../../themes/types\").ThemeDefinition>"
        )
    )]
    pub custom_themes: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub font_family: Option<String>,
    #[serde(
        default,
        with = "super::settings_number::font_size",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub font_size: Option<u32>,
    /// Terminal line-height multiplier (e.g. `1.0`–`2.0`). `None` → the
    /// frontend default (`1.0`). Owned by the frontend `AppSettings.lineHeight`;
    /// the backend only persists it so it survives a restart (#1735).
    #[serde(
        default,
        with = "super::settings_number::line_height",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<f64>", optional))]
    pub line_height: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub default_horizontal_scrolling: Option<bool>,
    #[serde(
        default,
        with = "super::settings_number::scrollback",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub scrollback_buffer: Option<u32>,
    /// Days a transcript in the default session-log folder is kept (#7761).
    /// `None` → 30. Never applies to a transcript path the user chose.
    #[serde(
        default,
        with = "super::settings_number::session_log_retention_days",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub session_log_retention_days: Option<u32>,
    /// Size cap in MiB for the default session-log folder (#7761); the oldest
    /// transcripts are deleted beyond it. `None` → 1024 (1 GiB).
    #[serde(
        default,
        with = "super::settings_number::session_log_max_size_mb",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub session_log_max_size_mb: Option<u32>,
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<CursorStyle>", optional))]
    pub cursor_style: Option<CursorStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub cursor_blink: Option<bool>,
    /// Enable xterm's screen-reader mode (#2071). `None`/`Some(false)` keeps it
    /// off (the frontend default) — it is an opt-in accessibility aid. Owned by
    /// the frontend `AppSettings.screenReaderMode`; the backend only persists it
    /// so the toggle survives a restart (#2261).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub screen_reader_mode: Option<bool>,
    /// Reduce-motion override (#6550): follow the OS preference (`None` or
    /// `"system"`), or force reduced motion `"on"` / `"off"`. Owned by the
    /// frontend `AppSettings.reduceMotion`; the backend only persists it.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<ReduceMotion>", optional))]
    pub reduce_motion: Option<ReduceMotion>,
    /// Persisted interface zoom factor (#6550), `1.0` = 100 %. The zoom
    /// shortcuts and Settings ▸ Accessibility both change it. `None` → 100 %.
    /// Owned by the frontend `AppSettings.interfaceZoom`; the backend only
    /// persists it so the zoom level survives a restart.
    #[serde(
        default,
        with = "super::settings_number::interface_zoom",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<f64>", optional))]
    pub interface_zoom: Option<f64>,
    /// Raise the terminal's minimum glyph contrast from the default 3:1 to
    /// 7:1 (#6550). `None`/`Some(false)` keeps the default. Owned by the
    /// frontend `AppSettings.strongerTerminalContrast`; the backend only
    /// persists it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub stronger_terminal_contrast: Option<bool>,
    #[serde(default = "default_true")]
    pub power_monitoring_enabled: bool,
    #[serde(default = "default_true")]
    pub file_browser_enabled: bool,
    /// When closing a tab, split panel or tab group that holds a live session
    /// asks for confirmation (#5844): `"always"`, only for the close-tab /
    /// close-tab-group keyboard `"shortcut"`, only for `"pointer"` closes (tab
    /// X, middle-click, menu, panel close), or `"never"`. `None` → the frontend
    /// default `"always"`. Replaces the former overlapping
    /// `confirmCloseTabOnShortcut` / `confirmCloseLiveSession` flags; the v2 → v3
    /// schema step derives it from them (see `migrate_close_confirm`).
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<CloseLiveSessionConfirm>", optional))]
    pub close_live_session_confirm: Option<CloseLiveSessionConfirm>,
    /// What a local, WSL or Docker shell tab does when its shell exits normally
    /// (exit code 0, or the shell ended at its prompt with its last command's
    /// status; not ended by the user or a dropped link) (#6751, #6992):
    /// `"close"` the tab, or `"keep"` it open on its session-end strip.
    /// `None` → the frontend default `"close"`. Any other non-zero exit, a drop
    /// or a crash always keeps the tab. Owned by the frontend
    /// `AppSettings.shellExitTabAction`; the backend only persists it.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<ShellExitTabAction>", optional))]
    pub shell_exit_tab_action: Option<ShellExitTabAction>,
    /// Ask before closing a tab attached to a background session (#10158).
    /// Closing only detaches the tab, so by default it closes at once with a
    /// toast that offers Reattach; `true` asks first in the shared close
    /// dialog, whose "Don't ask again" flips it back to `false`. `None` → the
    /// frontend default (treated as `false`). Owned by the frontend
    /// `AppSettings.confirmCloseBackgroundTab`; the backend only persists it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub confirm_close_background_tab: Option<bool>,
    /// The retired one-time notice switch for a background session's tab
    /// (#10158), on by default: every saved file holds it, so its value says
    /// nothing about a choice. The opt-in confirm above replaces it, off for
    /// everyone. A stored `confirmCloseAttachedTab` of any shape is read and
    /// dropped here, so it neither fails the load nor lingers in
    /// [`Self::extra`]; it is never written again.
    #[serde(
        rename = "confirmCloseAttachedTab",
        default,
        skip_serializing,
        deserialize_with = "drop_retired_value"
    )]
    #[cfg_attr(test, ts(skip))]
    #[expect(dead_code, reason = "only read off disk and dropped (#10158)")]
    pub retired_confirm_close_attached_tab: (),
    /// Show a confirmation dialog before a delete that offers an Undo toast
    /// (a connection folder, a custom theme, an idle tunnel). The dialog's
    /// "Don't ask again" opt-out flips this to `false`; the Undo toast still
    /// appears. `None` → the frontend default (treated as `true`). Owned by
    /// the frontend `AppSettings.confirmUndoableDelete`; the backend only
    /// persists it so the opt-out survives a restart (#5158).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub confirm_undoable_delete: Option<bool>,
    /// Ask before a paste that holds a line break into a terminal whose
    /// program has bracketed paste off, where each line runs as a command as
    /// it arrives (#6748). The dialog's "Don't ask again" opt-out flips this to
    /// `false`. `None` → the frontend default (treated as `true`). Owned by the
    /// frontend `AppSettings.warnMultiLinePaste`; persisted here so the opt-out
    /// survives a restart.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub warn_multi_line_paste: Option<bool>,
    /// The retired "Ask to open saved file in a tab" switch (#10114): Save to
    /// file now confirms with a toast that offers Open, so there is nothing to
    /// ask. A stored `askOpenSavedFileInTab` of any shape is read and dropped
    /// here, so it neither fails the load nor lingers in [`Self::extra`]; it
    /// is never written again.
    #[serde(
        rename = "askOpenSavedFileInTab",
        default,
        skip_serializing,
        deserialize_with = "drop_retired_value"
    )]
    #[cfg_attr(test, ts(skip))]
    #[expect(dead_code, reason = "only read off disk and dropped (#10114)")]
    pub retired_ask_open_saved_file_in_tab: (),
    /// Show a warning before starting a Port Scanner scan whose estimated probe
    /// count is very large. The warning's "Don't warn again" opt-out flips this
    /// to `false`. Defaults to `true`. Owned by the frontend
    /// `AppSettings.warnLargePortScan`; persisted here so it survives a restart
    /// (#2261).
    #[serde(default = "default_true")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub warn_large_port_scan: bool,
    /// Show a warning before starting a Ping Sweep across a very large number of
    /// hosts. The warning's "Don't warn again" opt-out flips this to `false`.
    /// Defaults to `true`. Owned by the frontend `AppSettings.warnLargePingSweep`;
    /// persisted here so it survives a restart (#2261).
    #[serde(default = "default_true")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub warn_large_ping_sweep: bool,
    /// Default value for the Command Marks (Shell Hook) toggle in new local,
    /// SSH and WSL connections. Off by default: the hook is typed into the
    /// shell, so it is opt-in (#5042). A v1 file's `true` is switched off once
    /// on load (the v1 → v2 schema step).
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub default_shell_integration: bool,
    /// Default value for X11 Forwarding toggle in new SSH connections. Off by
    /// default, like OpenSSH's `ForwardX11 no` (#5555): forwarding lets the
    /// remote host open windows on, and read input from, the local X server.
    /// The field is always written, so a profile saved while the default was
    /// on keeps its stored `true` (no migration).
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub default_x11_forwarding: bool,
    /// Whether termiHub automatically provides a local X server for SSH X11
    /// forwarding (epic #1047). `None` means "use the platform default":
    /// prompt-then-download on Windows, off elsewhere. See
    /// [`crate::terminal::xserver::resolve_provide_automatically`].
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub provide_x_server_automatically: Option<bool>,
    /// Whether a termiHub-managed X server is stopped once its last X11 session
    /// closes (idle shutdown). Defaults to `true`.
    #[serde(default = "default_true")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub stop_x_server_when_idle: bool,
    /// When `true` (default), the open tab groups and layout are auto-saved on
    /// every change and restored on the next startup. When `false`, the app
    /// always starts with a fresh empty session.
    #[serde(default = "default_true")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub restore_last_session_on_startup: bool,
    /// How the previous session is restored on startup: `"never"`, `"ask"`, or
    /// `"always"`. `None` migrates from `restore_last_session_on_startup`
    /// (`false` → `"never"`, otherwise the frontend default `"ask"`). The
    /// frontend owns the resolution (`resolveRestoreMode`); the backend only
    /// persists the chosen value.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<RestoreLastSessionMode>", optional))]
    pub restore_last_session_mode: Option<RestoreLastSessionMode>,
    /// When true (default), every terminal session opened is recorded to the
    /// browsable session history (`session-history.json`). Turning it off stops
    /// all automatic recording (existing entries are kept).
    #[serde(default = "default_true")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub session_history_enabled: bool,
    /// Maximum number of history entries to retain. When the limit is reached,
    /// the least-recently-used unpinned entry is evicted. Defaults to 50.
    #[serde(default = "default_session_history_limit")]
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub session_history_limit: u32,
    /// When true (default), the "Recent Sessions" sidebar panel is shown.
    #[serde(default = "default_true")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub show_recent_sessions: bool,
    /// When true (default), every finished network-tool run (ping, traceroute,
    /// port scan, …) is recorded to the local run history
    /// (`network-tool-history.json`), and every HTTP monitor check to
    /// the monitor check history (`http-monitor-history.json`, #3462). Turning
    /// it off stops recording (existing entries are kept until cleared).
    #[serde(default = "default_true")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub network_tool_history_enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub layout: Option<LayoutConfig>,
    /// Credential storage mode: "master_password" or "none".
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<CredentialStorageMode>", optional))]
    pub credential_storage_mode: Option<CredentialStorageMode>,
    /// Whether the user has made a credential-storage choice (#5187): set by
    /// the first-use storage chooser (including "Don't save") and by every
    /// store switch. Absent on installs that never chose; a persisted
    /// `credential_storage_mode` also counts as chosen. Owned by the backend:
    /// a frontend whole-document save never changes it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub credential_storage_chosen: Option<bool>,
    /// Auto-lock timeout in minutes for master password mode. None = never.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub credential_auto_lock_minutes: Option<u32>,
    /// Right-click behavior: "contextMenu" or "quickAction". None = platform default.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<RightClickBehavior>", optional))]
    pub right_click_behavior: Option<RightClickBehavior>,
    /// Copy terminal text to the clipboard as soon as it is selected
    /// (#6755). `None` → the platform default (on for Linux, off elsewhere).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub copy_on_select: Option<bool>,
    /// Paste with a middle-click in the terminal (#6755); on Linux the
    /// primary selection, else the clipboard. `None` → the platform default
    /// (on for Linux, off elsewhere).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub middle_click_paste: Option<bool>,
    /// Default line ending sent on Enter and used to normalize pasted text:
    /// "cr", "lf", or "crlf". None = frontend default ("lf").
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<LineEnding>", optional))]
    pub default_line_ending: Option<LineEnding>,
    /// User-customized keybinding overrides.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub keybinding_overrides: Option<Vec<KeybindingOverrideEntry>>,
    /// When `true` (default), application shortcuts that collide with standard
    /// shell, tmux, vim, or SSH-to-remote keys are suppressed while the
    /// terminal pane is focused so the keystroke reaches the PTY.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub terminal_key_passthrough: Option<bool>,
    /// When `true` (default), an active editor or input-bearing tab handles its
    /// own editing shortcuts (Find, Replace, Select All) — the global keyboard
    /// dispatcher steps aside so the focused widget receives the key.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub editor_shortcut_delegation: Option<bool>,
    /// User-defined file extension / filename → language ID mappings.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "Record<string, string>"))]
    pub file_language_mappings: Option<std::collections::HashMap<String, String>>,
    /// IDs of user-installed Shiki language packages.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub installed_language_packages: Option<Vec<String>>,
    /// User-imported custom TextMate grammars (stored inline).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub custom_language_grammars: Option<Vec<CustomLanguageGrammar>>,
    /// Whether experimental features are enabled.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub experimental_features_enabled: Option<bool>,
    /// Experimental opt-in for executing frontend (JavaScript) plugins (#2048).
    /// `None`/`Some(false)` keeps the full-IPC plugin JS surface off by default.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub frontend_plugins_enabled: Option<bool>,
    /// Opt-in periodic plugin update check. `None`/`Some(false)` keeps
    /// it off: plugins with an `updateUrl` are only checked when the user asks.
    /// A check never installs anything.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub plugin_update_check_enabled: Option<bool>,
    /// URL of the curated plugin index browsed in Settings → Plugins.
    /// `None` (or empty) uses the maintainer-hosted default. Must be
    /// `https://`; the index is fetched only when the user asks.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub plugin_index_url: Option<String>,
    /// Update checker configuration and state.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<UpdateSettings>", optional))]
    pub updates: UpdateSettings,
    /// Linux `/dev` prefixes scanned to discover serial ports not found by the
    /// `serialport` crate. `None` means use all built-in defaults (all enabled).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub serial_port_scan_prefixes: Option<Vec<SerialPortScanPrefix>>,
    /// Shell context-menu / CLI-spawn integration configuration (epic #1363).
    /// `#[serde(default)]` keeps older settings files forward-compatible.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<ShellIntegrationSettings>", optional))]
    pub shell_integration: ShellIntegrationSettings,
    /// Terminal output syntax-highlighting configuration (epic #1696).
    ///
    /// The full config shape is owned by the frontend
    /// (`app/src/types/syntaxHighlighting.ts` / `SyntaxHighlightingConfig`); the
    /// backend only persists it verbatim, so it is stored as an opaque JSON
    /// value here rather than mirrored as a typed struct. Absent → the frontend
    /// resolves the built-in defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(
            optional,
            type = "import(\"../syntaxHighlighting\").SyntaxHighlightingConfig"
        )
    )]
    pub syntax_highlighting: Option<serde_json::Value>,
    /// Master opt-in for the guarded `run-local-process` workflow step (#1857).
    ///
    /// Defaults to `false`: a workflow can spawn a local program on the user's
    /// machine only after the user explicitly enables this. Owned by the
    /// frontend `AppSettings.workflowLocalProcessEnabled`; the backend both
    /// persists it and **re-checks it in the spawn command** (defence-in-depth)
    /// so a step can never run without opt-in. `#[serde(default)]` keeps older
    /// settings files forward-compatible (missing → `false`).
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub workflow_local_process_enabled: bool,
    /// Programs the user has chosen to always allow a `run-local-process` step
    /// to spawn without re-confirming (#1857). Independent of automation data,
    /// so an imported automation can never add an entry. The backend matches it
    /// when a program starts (`commands::local_process_policy`, #5994), but the
    /// window writes it like every other setting.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub workflow_local_process_allowlist: Vec<String>,
    /// Local script files the user picked or confirmed on this machine for a
    /// `run-script` workflow step's `sourcePath` (#4310). The runner
    /// reads a `sourcePath` only when it is on this list. Owned by the frontend
    /// `AppSettings.workflowScriptSourceAllowlist`; persisted here so the
    /// confirmation survives a restart. Independent of workflow data, so an
    /// imported workflow can never add an entry. Omitted when empty so older
    /// settings files round-trip byte-identically.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub workflow_script_source_allowlist: Vec<String>,
    /// Imported workspace commands and inline connection configs the user has
    /// confirmed on this machine (#4434). Each entry is `cmd:<sha256>` of a
    /// command's exact text or `conn:<sha256>` of an inline config's canonical
    /// JSON, so changing the text needs a new confirmation. Owned by the
    /// frontend `AppSettings.workspaceImportAllowlist`; independent of workspace
    /// data, so no import file can add an entry.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub workspace_import_allowlist: Vec<String>,
    /// Durable log file verbosity chosen in Settings.
    ///
    /// One of `"off"`/`"error"`/`"warn"`/`"info"`/`"debug"`/`"trace"` (see
    /// [`crate::utils::file_log::SELECTABLE_FILE_LOG_LEVELS`]). `None` → the
    /// built-in default (INFO). The backend only persists it; it is applied to
    /// `termihub.log` at startup and live via the `set_file_log_level` command.
    /// The `TERMIHUB_FILE_LOG` env var overrides it at startup.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<FileLogLevel>", optional))]
    pub file_log_level: Option<FileLogLevel>,
    /// Show the next-start notice after a crash. `None` → shown (the
    /// default); the notice's "Don't show again" persists `false`. Owned by the
    /// frontend `AppSettings.showCrashReportNotice`; the backend only persists it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub show_crash_report_notice: Option<bool>,
    /// Persistent named broadcast groups (#3443). Formerly carried in
    /// [`Self::extra`]; promoted to a typed field for the ts-rs mirror (#3802).
    ///
    /// The three promoted fields sit last, in key order, so a file that held
    /// them in the (sorted) catch-all serializes byte-identically.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<Vec<BroadcastGroup>>", optional))]
    pub broadcast_groups: Option<Vec<BroadcastGroup>>,
    /// Show a success/failure mark in the terminal gutter next to each finished
    /// command (OSC 133, #3415). `None` → the frontend default (on).
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub terminal_command_decorations: Option<bool>,
    /// Render inline images (SIXEL / iTerm2) in the terminal.
    /// `None` → the frontend default (on).
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub terminal_inline_images: Option<bool>,
    /// Combine emoji grapheme clusters (ZWJ sequences, skin-tone modifiers,
    /// flags) into one double-width cell via `@xterm/addon-unicode-graphemes`
    /// (#4177). Experimental and opt-in: `None`/`Some(false)` keeps the
    /// Unicode 11 width tables (the frontend default).
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub combine_emoji: Option<bool>,
    /// Mark a terminal tab that is not shown when it prints new output (#8360).
    /// `None` → the frontend default (on). A bell always marks its tab. Owned
    /// by the frontend `AppSettings.backgroundTabOutputMark`; the backend only
    /// persists it.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub background_tab_output_mark: Option<bool>,
    /// What a terminal bell (BEL) does beyond its background tab's mark
    /// (#8495): `"visual"` (the shown terminal flashes its edge and an
    /// unfocused window asks the OS for attention) or `"off"`. `None` → the
    /// frontend default (`"visual"`). Owned by the frontend
    /// `AppSettings.terminalBell`; the backend only persists it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(type = "\"visual\" | \"off\"", optional))]
    pub terminal_bell: Option<String>,
    /// Where Settings ▸ General ▸ New terminal starts in opens a new local
    /// terminal (#8847): `"home"` (the home folder, or the workspace's
    /// directory) or `"current"` (the folder of the current terminal). `None`
    /// → the frontend default (`"current"`). Owned by the frontend
    /// `AppSettings.newTerminalStartFolder`; the backend only persists it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(type = "\"home\" | \"current\"", optional))]
    pub new_terminal_start_folder: Option<String>,
    /// Row order of Network Tools host lists (Ping Sweep, Port Scanner, #5067):
    /// `"address"` (numeric address order) or `"response"` (the order hosts
    /// answered). `None` → the frontend default (`"address"`). Owned by the
    /// frontend `AppSettings.networkHostOrder`; the backend only persists it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(type = "\"address\" | \"response\"", optional))]
    pub network_host_order: Option<String>,
    /// What the macOS ⌘ Command key sends to a remote desktop (#6930):
    /// `"ctrl"` (Ctrl, so ⌘C/⌘V copy and paste on Windows) or `"meta"` (the
    /// Windows / Super key). `None` → the frontend default (`"ctrl"`). Only
    /// read on macOS; owned by the frontend
    /// `AppSettings.remoteDesktopCommandKey`, the backend only persists it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(type = "\"ctrl\" | \"meta\"", optional))]
    pub remote_desktop_command_key: Option<String>,
    /// Collect host metrics (CPU, memory, disk, network) for local shell tabs
    /// (#5754). `None`/`Some(false)` keeps them off, the frontend default: the
    /// machine termiHub runs on has its own system monitor. Remote sessions
    /// keep monitoring on through `power_monitoring_enabled`. A local
    /// connection's own `enableMonitoring` still wins. Owned by the frontend
    /// `AppSettings.monitorLocalShells`; the backend only persists it.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub monitor_local_shells: Option<bool>,
    /// The host-metric chips shown in the status bar (#5754). `None` → the
    /// frontend default set (CPU, memory, disk, network); swap is selectable
    /// but not in the default set. An explicit list is kept verbatim. Owned by
    /// the frontend `AppSettings.statusBarMetrics`; the backend only persists it.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(
            optional,
            type = "Array<\"cpu\" | \"memory\" | \"disk\" | \"swap\" | \"network\">"
        )
    )]
    pub status_bar_metrics: Option<Vec<String>>,
    /// Where host usage (CPU, memory, disk, swap) turns amber, in percent
    /// (#9205): one scale for the status-bar chips, the host menu and its
    /// legend. `None` → the frontend default (90). Clamped to 1–100. Owned by
    /// the frontend `AppSettings.monitoringWarnPercent`; the backend only
    /// persists it.
    #[serde(
        default,
        with = "super::settings_number::monitoring_percent",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub monitoring_warn_percent: Option<u32>,
    /// Where host usage turns red, in percent (#9205). `None` → the frontend
    /// default (95). Clamped to 1–100; see `monitoring_warn_percent`.
    #[serde(
        default,
        with = "super::settings_number::monitoring_percent",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub monitoring_critical_percent: Option<u32>,
    /// Refresh interval new host monitors start at, in milliseconds (#9209).
    /// `None` → the frontend default (2000). Clamped to 1000–10000; the
    /// frontend snaps it to one of the host menu's Refresh options. Owned by
    /// the frontend `AppSettings.monitoringIntervalMs`; the backend only
    /// persists it.
    #[serde(
        default,
        with = "super::settings_number::monitoring_interval_ms",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub monitoring_interval_ms: Option<u32>,
    /// Alert when a monitored host in a background tab turns critical or goes
    /// offline (#9206): a toast, a notification-bell entry and a status-bar
    /// chip. `None` → the frontend default (on). Owned by the frontend
    /// `AppSettings.monitoringHostAlerts`; the backend only persists it.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub monitoring_host_alerts: Option<bool>,
    /// What was picked in the command palette lately (#6676), newest first, as
    /// palette entry keys (`"command:new-terminal"`, `"connection:<id>"`). The
    /// frontend caps and prunes the list; `None` → nothing picked yet. Owned by
    /// the frontend `AppSettings.paletteRecents`; the backend only persists it
    /// so the "Recent" part survives a restart and is shared by every window.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "Array<string>"))]
    pub palette_recents: Option<Vec<String>>,
    /// The USB identity last seen per serial port and host (#6969), newest
    /// first, so a renamed adapter is still marked "Same device" after a
    /// restart. The frontend caps the list (least recently seen dropped) and
    /// forgets a deleted agent's entries; `None` → nothing seen yet. Owned by
    /// the frontend; the backend only persists it, and backups leave it out.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<Vec<RememberedSerialDevice>>", optional))]
    pub serial_device_memory: Option<Vec<RememberedSerialDevice>>,
    /// The user's order of the Favorites group (#7977): its row keys
    /// (`saved:<connectionId>`, `agent:<agentId>:<definitionId>`). A favorite
    /// it does not name goes after the named ones; `None` → the group's own
    /// order (saved connections, then each agent's). Set by
    /// `reorder_favorites`, see `connection::favorites_order`.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "Array<string>"))]
    pub favorites_order: Option<Vec<String>>,
    /// The last backup this machine saved (#8577), so Settings ▸ Backup &
    /// restore can say when the setup was last protected. Stamped by the
    /// backend after a backup file is written and verified (`save_backup_file`);
    /// `None` → never backed up. This machine's own record: backups leave it
    /// out and a restore keeps it (`backup::sections`).
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<LastBackup>", optional))]
    pub last_backup: Option<LastBackup>,
    /// Keyboard shortcuts a backup restore wrote that the frontend still has to
    /// check (#8935); see [`PendingKeybindingRestore`]. Set only by a restore
    /// and cleared by the frontend on the next start; backups leave it out.
    #[serde(default, with = "lenient", skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<PendingKeybindingRestore>", optional))]
    pub pending_keybinding_restore: Option<PendingKeybindingRestore>,
    /// Forward-compatibility catch-all (#2311).
    ///
    /// Preserves any field the frontend `AppSettings` interface
    /// (`app/src/types/connection.ts`) carries that this struct does not model
    /// explicitly. Without it, an unmodelled key is silently dropped when
    /// settings are saved and the user loses that setting on the next restart —
    /// the exact defect class behind #2261 (`warnLargePortScan` etc.) and
    /// #2309. Unknown keys round-trip verbatim instead. Empty by default, so a
    /// flattened empty map contributes nothing to the serialized output.
    #[serde(flatten)]
    #[cfg_attr(test, ts(skip))]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

impl AppSettings {
    /// Re-point the saved-connection references these settings hold along
    /// `remap` (#3596): every broadcast group's `connectionIds` and every
    /// shell-integration entry's `connectionId`. Returns whether any changed.
    pub fn follow_connection_id_changes(&mut self, remap: &ConnectionIdRemap) -> bool {
        let mut changed = false;
        for entry in &mut self.shell_integration.entries {
            if let Some(id) = entry.connection_id.as_mut() {
                changed |= remap.apply(id);
            }
        }
        for group in self.broadcast_groups.iter_mut().flatten() {
            changed |= remap.apply_all(group.connection_ids.iter_mut());
        }
        changed
    }

    /// Carry the backend-owned credential-storage keys over from `current`
    /// (#5187). The storage mode and the storage choice change only through
    /// the credential commands (store switch, first-use chooser); a frontend
    /// whole-document save holding an older copy of the document must not
    /// revert them.
    pub fn keep_credential_storage_keys(&mut self, current: &AppSettings) {
        self.credential_storage_mode = current.credential_storage_mode;
        self.credential_storage_chosen = current.credential_storage_chosen;
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            version: <Self as crate::utils::migrate::VersionedStore>::CURRENT_VERSION.to_string(),
            external_connection_files: Vec::new(),
            default_user: None,
            default_ssh_key_path: None,
            default_shell: None,
            default_custom_shell_path: None,
            theme: None,
            custom_themes: None,
            font_family: None,
            font_size: None,
            line_height: None,
            default_horizontal_scrolling: None,
            scrollback_buffer: None,
            session_log_retention_days: None,
            session_log_max_size_mb: None,
            cursor_style: None,
            cursor_blink: None,
            screen_reader_mode: None,
            reduce_motion: None,
            interface_zoom: None,
            stronger_terminal_contrast: None,
            power_monitoring_enabled: true,
            file_browser_enabled: true,
            close_live_session_confirm: None,
            shell_exit_tab_action: None,
            confirm_close_background_tab: None,
            retired_confirm_close_attached_tab: (),
            confirm_undoable_delete: None,
            warn_multi_line_paste: None,
            retired_ask_open_saved_file_in_tab: (),
            warn_large_port_scan: true,
            warn_large_ping_sweep: true,
            default_shell_integration: false,
            default_x11_forwarding: false,
            provide_x_server_automatically: None,
            stop_x_server_when_idle: true,
            restore_last_session_on_startup: true,
            restore_last_session_mode: None,
            session_history_enabled: true,
            session_history_limit: default_session_history_limit(),
            show_recent_sessions: true,
            network_tool_history_enabled: true,
            layout: None,
            credential_storage_mode: None,
            credential_storage_chosen: None,
            credential_auto_lock_minutes: None,
            right_click_behavior: None,
            copy_on_select: None,
            middle_click_paste: None,
            default_line_ending: None,
            keybinding_overrides: None,
            terminal_key_passthrough: None,
            editor_shortcut_delegation: None,
            file_language_mappings: None,
            installed_language_packages: None,
            custom_language_grammars: None,
            experimental_features_enabled: None,
            frontend_plugins_enabled: None,
            plugin_update_check_enabled: None,
            plugin_index_url: None,
            updates: UpdateSettings::default(),
            serial_port_scan_prefixes: None,
            shell_integration: ShellIntegrationSettings::default(),
            syntax_highlighting: None,
            workflow_local_process_enabled: false,
            workflow_local_process_allowlist: Vec::new(),
            workflow_script_source_allowlist: Vec::new(),
            workspace_import_allowlist: Vec::new(),
            file_log_level: None,
            show_crash_report_notice: None,
            broadcast_groups: None,
            terminal_command_decorations: None,
            terminal_inline_images: None,
            combine_emoji: None,
            background_tab_output_mark: None,
            terminal_bell: None,
            new_terminal_start_folder: None,
            network_host_order: None,
            remote_desktop_command_key: None,
            monitor_local_shells: None,
            status_bar_metrics: None,
            monitoring_warn_percent: None,
            monitoring_critical_percent: None,
            monitoring_interval_ms: None,
            monitoring_host_alerts: None,
            palette_recents: None,
            serial_device_memory: None,
            favorites_order: None,
            last_backup: None,
            pending_keybinding_restore: None,
            extra: serde_json::Map::new(),
        }
    }
}

impl crate::utils::migrate::VersionedStore for AppSettings {
    const STORE_NAME: &'static str = "settings.json";
    /// v2 (#5042) switches the app-level shell-hook default off once: a v1
    /// file's `defaultShellIntegration: true` was written by the old default,
    /// so it loads as `false`. Saving at v2 records that the reset ran, so an
    /// opt-in made afterwards is kept.
    ///
    /// v3 (#5844) folds the two overlapping close-confirm flags into the single
    /// `closeLiveSessionConfirm` choice (`migrate_close_confirm`).
    ///
    /// v4 (#5818) replaces the `macros` and `workflows` sidebar views with the
    /// one `automations` view (`migrate_automations_view`).
    ///
    /// v5 (#6028) replaces the `tunnels` view with the `services` view, which shows
    /// both (`migrate_services_view`).
    ///
    /// Each bump is also downgrade-safe: an older build refuses to overwrite a
    /// newer file.
    const CURRENT_VERSION: u32 = 5;

    fn migrate(
        mut value: serde_json::Value,
        from_version: u32,
    ) -> anyhow::Result<serde_json::Value> {
        if let Some(obj) = value.as_object_mut() {
            if from_version < 2 {
                obj.insert(
                    "defaultShellIntegration".to_string(),
                    serde_json::Value::Bool(false),
                );
            }
            if from_version < 3 {
                migrate_close_confirm(obj);
            }
            if from_version < 4 {
                migrate_automations_view(obj);
            }
            if from_version < 5 {
                migrate_services_view(obj);
            }
            obj.insert(
                "version".to_string(),
                serde_json::Value::String(Self::CURRENT_VERSION.to_string()),
            );
        }
        Ok(value)
    }
}

/// The v2 → v3 settings step (#5844): replace `confirmCloseTabOnShortcut`
/// (gates shortcut closes) and `confirmCloseLiveSession` (gates pointer closes)
/// with the one `closeLiveSessionConfirm` choice that keeps both answers.
///
/// A missing or non-boolean flag counts as its default, `true`. Both on is the
/// default `"always"`, so nothing is written and the setting keeps following
/// the default; every other combination maps to the choice that asks for
/// exactly the same closes, so no opt-out is lost.
fn migrate_close_confirm(obj: &mut serde_json::Map<String, serde_json::Value>) {
    let flag = |obj: &serde_json::Map<String, serde_json::Value>, key: &str| {
        obj.get(key)
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true)
    };
    let shortcut = flag(obj, "confirmCloseTabOnShortcut");
    let pointer = flag(obj, "confirmCloseLiveSession");
    obj.remove("confirmCloseTabOnShortcut");
    obj.remove("confirmCloseLiveSession");
    let choice = match (shortcut, pointer) {
        (true, true) => return,
        (true, false) => CloseLiveSessionConfirm::Shortcut,
        (false, true) => CloseLiveSessionConfirm::Pointer,
        (false, false) => CloseLiveSessionConfirm::Never,
    };
    obj.insert(
        "closeLiveSessionConfirm".to_string(),
        serde_json::Value::String(choice.as_str().to_string()),
    );
}

/// The v3 → v4 settings step (#5818): the `macros` and `workflows` views are one
/// `automations` view.
fn migrate_automations_view(obj: &mut serde_json::Map<String, serde_json::Value>) {
    merge_views(obj, ["macros", "workflows"], "automations");
}

/// The v4 → v5 settings step (#6028): the `tunnels` and `services` views are one
/// `services` view.
fn migrate_services_view(obj: &mut serde_json::Map<String, serde_json::Value>) {
    merge_views(obj, ["tunnels", "services"], "services");
}

/// Merge two sidebar views into one that replaces both.
///
/// A user who hid both keeps it hidden, at the place of the first one in the
/// list; a user who hid only one had chosen to see the other, so the new view
/// shows. Every other hidden view keeps its order. A last-open view of either
/// name becomes the new one. `merged` may be the name of one of them.
fn merge_views(
    obj: &mut serde_json::Map<String, serde_json::Value>,
    retired_views: [&str; 2],
    merged: &str,
) {
    let Some(layout) = obj
        .get_mut("layout")
        .and_then(serde_json::Value::as_object_mut)
    else {
        return;
    };
    let retired = |value: &serde_json::Value| {
        value
            .as_str()
            .is_some_and(|view| retired_views.contains(&view))
    };
    if let Some(hidden) = layout
        .get_mut("hiddenActivityBarViews")
        .and_then(serde_json::Value::as_array_mut)
    {
        let hid_both = retired_views
            .iter()
            .all(|view| hidden.iter().any(|v| v.as_str() == Some(view)));
        let mut placed =
            !retired_views.contains(&merged) && hidden.iter().any(|v| v.as_str() == Some(merged));
        let mut kept = Vec::with_capacity(hidden.len());
        for value in hidden.drain(..) {
            if !retired(&value) {
                kept.push(value);
            } else if hid_both && !placed {
                placed = true;
                kept.push(serde_json::Value::String(merged.to_string()));
            }
        }
        *hidden = kept;
    }
    if layout.get("sidebarView").is_some_and(retired) {
        layout.insert(
            "sidebarView".to_string(),
            serde_json::Value::String(merged.to_string()),
        );
    }
}

/// The theme a brand-new profile starts with (#7229): follow the OS light/dark
/// setting.
pub const FIRST_RUN_THEME: &str = "system";

/// Files whose presence shows a profile was used before (#7229).
///
/// A profile with none of these and no `settings.json` is brand new. An older
/// profile that never wrote `settings.json` still has its connections or last
/// session, so it is not mistaken for a new one and keeps its dark look.
const PROFILE_MARKER_FILES: [&str; 6] = [
    "connections.json",
    "workspaces.json",
    "last-session.json",
    "session-history.json",
    "tunnels.json",
    "named_credentials.json",
];

impl AppSettings {
    /// The settings a brand-new profile starts with (#7229).
    ///
    /// Only the theme differs from [`AppSettings::default`]: a new profile
    /// follows the OS (`"system"`). An existing profile whose `theme` is unset
    /// keeps resolving that to Dark, so its look never changes on upgrade. The
    /// first boot writes these settings, so the explicit `"system"` is the
    /// first-run marker from then on.
    pub fn first_run() -> Self {
        Self {
            theme: Some(FIRST_RUN_THEME.to_string()),
            ..Self::default()
        }
    }
}

/// Handles reading/writing the settings JSON file.
pub struct SettingsStorage {
    file_path: PathBuf,
}

impl SettingsStorage {
    /// Create a new settings storage instance, resolving the config directory.
    ///
    /// Uses the same directory as `ConnectionStorage` (respects `TERMIHUB_CONFIG_DIR`).
    pub fn new<R: Runtime>(app_handle: &AppHandle<R>) -> Result<Self> {
        let config_dir = resolve_app_config_dir(app_handle)?;

        fs::create_dir_all(&config_dir).context("Failed to create config directory")?;

        Ok(Self {
            file_path: config_dir.join(FILE_NAME),
        })
    }

    /// Create a settings storage instance without a Tauri [`AppHandle`].
    ///
    /// Used by the pre-init CLI subcommands (`install/uninstall-shell-integration`)
    /// which run before the Tauri app — and its path resolver — exist. Passing
    /// `None` to [`resolve_config_dir`] selects the pre-init resolution branch,
    /// which detects portable mode itself (it runs *before* `run()` exports
    /// `TERMIHUB_CONFIG_DIR`) and otherwise reconstructs the OS config dir from
    /// the bundle identifier — equivalent to Tauri's `app_config_dir()`.
    pub fn new_standalone() -> Result<Self> {
        let config_dir = resolve_config_dir(None)?;
        fs::create_dir_all(&config_dir).context("Failed to create config directory")?;
        Ok(Self {
            file_path: config_dir.join(FILE_NAME),
        })
    }

    /// Create a storage instance pointing directly at `file_path`.
    /// Only available in tests; production code must go through `new()`.
    #[cfg(test)]
    pub fn new_for_test(file_path: PathBuf) -> Self {
        Self { file_path }
    }

    /// Load with recovery via the shared schema-migration layer.
    ///
    /// A current/older file is used as-is (or migrated forward), a **newer** file
    /// is left untouched and reported as a warning (never reset), and
    /// only a genuinely unparseable file is backed up to `.bak` and reset.
    /// Partial field corruption is still absorbed by `#[serde(default)]`, and
    /// unknown keys round-trip through the `extra` catch-all (#2311).
    ///
    /// A brand-new profile ([`is_fresh_profile`](Self::is_fresh_profile))
    /// loads [`AppSettings::first_run`]; nothing is written here.
    pub fn load_with_recovery(&self) -> Result<RecoveryResult<AppSettings>> {
        if self.is_fresh_profile() {
            return Ok(RecoveryResult {
                data: AppSettings::first_run(),
                warnings: Vec::new(),
            });
        }
        load_store_with_recovery::<AppSettings>(&self.file_path, FILE_NAME)
    }

    /// [`load_with_recovery`](Self::load_with_recovery) for the app's boot
    /// (#7229): a brand-new profile's first-run settings are also saved, so the
    /// explicit System theme survives later runs, when other files exist.
    /// Best-effort: a failed save only logs.
    pub fn load_at_boot(&self) -> Result<RecoveryResult<AppSettings>> {
        let fresh = self.is_fresh_profile();
        let result = self.load_with_recovery()?;
        if fresh {
            if let Err(e) = self.save(&result.data) {
                tracing::warn!("Could not save the first-run settings: {e}");
            }
        }
        Ok(result)
    }

    /// Whether this is a brand-new profile (#7229): no `settings.json` and none
    /// of the [`PROFILE_MARKER_FILES`] next to it.
    pub fn is_fresh_profile(&self) -> bool {
        if self.file_path.exists() {
            return false;
        }
        let Some(dir) = self.file_path.parent() else {
            return false;
        };
        !PROFILE_MARKER_FILES
            .iter()
            .any(|name| dir.join(name).exists())
    }

    /// [`peek`](Self::peek), but a brand-new profile reads as
    /// [`AppSettings::first_run`] (#7229). Used for the startup appearance,
    /// which runs before boot has saved the first-run settings.
    pub fn peek_or_first_run(&self) -> Option<AppSettings> {
        if self.is_fresh_profile() {
            return Some(AppSettings::first_run());
        }
        self.peek()
    }

    /// Read the settings **without any recovery side effects** (#4017).
    ///
    /// Returns the parsed (and, in memory only, migrated) settings, or `None` when
    /// the file is missing, unreadable, corrupt, or written by a newer schema. It
    /// never backs up, resets or rewrites the file. Pre-init readers (the
    /// file-log level in `boot::logging`) must use this: if they ran
    /// [`load_with_recovery`](Self::load_with_recovery) first, a corrupt file
    /// would be backed up and reset before boot's own load, and the user-facing
    /// recovery warning would be silently lost.
    pub fn peek(&self) -> Option<AppSettings> {
        let raw = fs::read_to_string(&self.file_path).ok()?;
        match load_versioned::<AppSettings>(&raw) {
            LoadOutcome::Loaded { data, .. } => Some(data),
            LoadOutcome::Newer(_) | LoadOutcome::Corrupt(_) => None,
        }
    }

    /// Save settings to disk (pretty-printed JSON).
    ///
    /// Before writing, [`guard_not_newer`] refuses to overwrite a file written by
    /// a newer schema version.
    pub fn save(&self, settings: &AppSettings) -> Result<()> {
        guard_not_newer(
            &self.file_path,
            AppSettings::STORE_NAME,
            AppSettings::CURRENT_VERSION,
        )?;

        // Stamp the current version: the frontend can hand back a document
        // still labelled with an older one (its pre-hydration seed), and a file
        // saved at v1 would have its shell-hook opt-in reset on the next load.
        let stamped = AppSettings {
            version: AppSettings::CURRENT_VERSION.to_string(),
            ..settings.clone()
        };
        let data =
            serde_json::to_string_pretty(&stamped).context("Failed to serialize settings")?;

        write_atomic(&self.file_path, &data).context("Failed to write settings file")?;

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn create_test_storage(dir: &TempDir) -> SettingsStorage {
        SettingsStorage {
            file_path: dir.path().join(FILE_NAME),
        }
    }

    /// Regression (#2320): a `save` that cannot durably complete must fail
    /// **without** clobbering the previously-saved settings. The old
    /// truncate-in-place `fs::write` would succeed by overwriting the existing
    /// file, so this fails red on it; the atomic temp+rename write cannot create
    /// its temp file in a read-only directory and therefore leaves the prior
    /// `settings.json` untouched.
    #[cfg(unix)]
    #[test]
    fn failed_save_preserves_previous_settings() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        let original = AppSettings {
            theme: Some("dark".to_string()),
            ..Default::default()
        };
        storage.save(&original).unwrap();
        let before = fs::read_to_string(&storage.file_path).unwrap();

        let restore = fs::metadata(dir.path()).unwrap().permissions();
        let mut ro = restore.clone();
        ro.set_mode(0o500);
        fs::set_permissions(dir.path(), ro).unwrap();

        // A privileged/root process can create files regardless of mode — skip.
        let probe = dir.path().join(".probe");
        if fs::write(&probe, b"x").is_ok() {
            let _ = fs::remove_file(&probe);
            fs::set_permissions(dir.path(), restore).unwrap();
            return;
        }

        let updated = AppSettings {
            theme: Some("light".to_string()),
            ..Default::default()
        };
        let result = storage.save(&updated);
        fs::set_permissions(dir.path(), restore).unwrap();

        assert!(
            result.is_err(),
            "a save that cannot durably complete must report an error"
        );
        let after = fs::read_to_string(&storage.file_path).unwrap();
        assert_eq!(
            before, after,
            "a failed save must leave the previous settings fully intact"
        );
        serde_json::from_str::<AppSettings>(&after).expect("preserved settings still parse");
    }

    #[test]
    fn load_with_recovery_missing_file_returns_defaults() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        let result = storage.load_with_recovery().unwrap();
        assert!(result.warnings.is_empty());
        assert_eq!(result.data.version, "5");
        assert!(result.data.power_monitoring_enabled);
    }

    /// #7229: a brand-new profile follows the OS theme.
    #[test]
    fn a_fresh_profile_starts_on_the_system_theme() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        assert!(storage.is_fresh_profile());
        let result = storage.load_with_recovery().unwrap();
        assert_eq!(result.data.theme.as_deref(), Some("system"));
        let mut expected = serde_json::to_value(AppSettings::default()).unwrap();
        expected["theme"] = serde_json::json!("system");
        assert_eq!(
            serde_json::to_value(&result.data).unwrap(),
            expected,
            "only the theme differs from the defaults"
        );
        assert!(
            !storage.file_path.exists(),
            "a plain load must not write the file"
        );
        assert_eq!(
            storage.peek_or_first_run().and_then(|s| s.theme).as_deref(),
            Some("system")
        );
        assert!(storage.peek().is_none());
    }

    /// #7229: the first boot saves the System theme, so the profile keeps it
    /// once other files exist.
    #[test]
    fn the_first_boot_records_the_system_theme() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        let booted = storage.load_at_boot().unwrap();
        assert_eq!(booted.data.theme.as_deref(), Some("system"));
        assert!(
            storage.file_path.exists(),
            "the first boot saves the settings"
        );

        fs::write(dir.path().join("last-session.json"), "{}").unwrap();
        assert!(!storage.is_fresh_profile());
        let again = storage.load_at_boot().unwrap();
        assert_eq!(again.data.theme.as_deref(), Some("system"));
    }

    /// #7229: an existing settings file with no theme keeps resolving to Dark
    /// (an unset theme), and the boot does not add one.
    #[test]
    fn an_existing_profile_without_a_theme_is_unchanged() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let raw = r#"{"version":"5","externalConnectionFiles":[]}"#;
        fs::write(&storage.file_path, raw).unwrap();

        assert!(!storage.is_fresh_profile());
        let result = storage.load_at_boot().unwrap();
        assert_eq!(result.data.theme, None);
        assert_eq!(storage.peek_or_first_run().unwrap().theme, None);
        assert_eq!(fs::read_to_string(&storage.file_path).unwrap(), raw);
    }

    /// #7229: an older profile that never wrote `settings.json` but has other
    /// data is not a new profile.
    #[test]
    fn a_used_profile_without_a_settings_file_is_not_fresh() {
        for marker in PROFILE_MARKER_FILES {
            let dir = TempDir::new().unwrap();
            let storage = create_test_storage(&dir);
            fs::write(dir.path().join(marker), "{}").unwrap();

            assert!(!storage.is_fresh_profile(), "{marker} marks a used profile");
            let result = storage.load_at_boot().unwrap();
            assert_eq!(result.data.theme, None, "{marker}");
            assert!(!storage.file_path.exists(), "{marker}: nothing written");
        }
    }

    /// #7229: an explicit theme choice is kept as it is.
    #[test]
    fn an_explicit_theme_is_kept() {
        for theme in ["dark", "light", "system", "solarized-light", "custom:x"] {
            let dir = TempDir::new().unwrap();
            let storage = create_test_storage(&dir);
            let settings = AppSettings {
                theme: Some(theme.to_string()),
                ..AppSettings::default()
            };
            storage.save(&settings).unwrap();

            let result = storage.load_at_boot().unwrap();
            assert_eq!(result.data.theme.as_deref(), Some(theme));
        }
    }

    #[test]
    fn load_with_recovery_valid_settings() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        let settings = AppSettings {
            theme: Some("dark".to_string()),
            ..Default::default()
        };
        storage.save(&settings).unwrap();

        let result = storage.load_with_recovery().unwrap();
        assert!(result.warnings.is_empty());
        assert_eq!(result.data.theme.as_deref(), Some("dark"));
    }

    #[test]
    fn load_with_recovery_corrupt_settings() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        std::fs::write(&storage.file_path, "not valid json {{{").unwrap();

        let result = storage.load_with_recovery().unwrap();
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].message.contains("corrupt"));
        assert!(result.warnings[0].details.is_some());
        // Returns defaults
        assert_eq!(result.data.version, "5");
        assert!(result.data.power_monitoring_enabled);

        // Backup should exist
        let backup = storage.file_path.with_extension("json.bak");
        assert!(backup.exists());
        assert_eq!(
            std::fs::read_to_string(&backup).unwrap(),
            "not valid json {{{"
        );
    }

    /// Regression (#4017): the pre-init file-log-level read ran
    /// `load_with_recovery`, which backed up and reset a corrupt settings.json
    /// *before* boot's own load — so boot saw a healthy file and the user never
    /// got the "settings reset" recovery warning. `peek` must leave the corrupt
    /// file untouched so the later recovery load still reports it.
    #[test]
    fn peek_leaves_corrupt_settings_for_recovery_to_report() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        std::fs::write(&storage.file_path, "{ not valid json").unwrap();

        assert!(storage.peek().is_none(), "a corrupt file peeks as None");
        assert_eq!(
            std::fs::read_to_string(&storage.file_path).unwrap(),
            "{ not valid json",
            "peek must not reset the corrupt file"
        );
        let backup = storage.file_path.with_extension("json.bak");
        assert!(!backup.exists(), "peek must not back the file up");

        let result = storage.load_with_recovery().unwrap();
        assert_eq!(result.warnings.len(), 1, "boot's load still warns");
        assert!(backup.exists());
    }

    #[test]
    fn peek_reads_valid_settings_and_tolerates_a_missing_file() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        assert!(storage.peek().is_none(), "no file peeks as None");

        let settings = AppSettings {
            theme: Some("light".to_string()),
            ..Default::default()
        };
        storage.save(&settings).unwrap();
        let before = std::fs::read_to_string(&storage.file_path).unwrap();

        let peeked = storage.peek().expect("a valid file peeks as Some");
        assert_eq!(peeked.theme.as_deref(), Some("light"));
        assert_eq!(std::fs::read_to_string(&storage.file_path).unwrap(), before);
    }

    #[test]
    fn peek_leaves_a_newer_schema_file_untouched() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let newer = r#"{"version":"99","theme":"dark"}"#;
        std::fs::write(&storage.file_path, newer).unwrap();

        assert!(storage.peek().is_none());
        assert_eq!(std::fs::read_to_string(&storage.file_path).unwrap(), newer);
    }

    #[test]
    fn deserialize_legacy_json_without_new_fields() {
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert_eq!(settings.version, "1");
        assert!(settings.external_connection_files.is_empty());
        assert!(settings.default_user.is_none());
        assert!(settings.font_size.is_none());
        assert!(settings.cursor_blink.is_none());
        assert!(settings.power_monitoring_enabled);
        assert!(settings.file_browser_enabled);
        assert!(settings.credential_storage_mode.is_none());
        assert!(settings.credential_auto_lock_minutes.is_none());
    }

    #[test]
    fn deserialize_with_new_fields() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "defaultUser": "admin",
            "fontSize": 16,
            "cursorStyle": "underline",
            "cursorBlink": false,
            "scrollbackBuffer": 10000,
            "defaultHorizontalScrolling": true
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert_eq!(settings.default_user.as_deref(), Some("admin"));
        assert_eq!(settings.font_size, Some(16));
        assert_eq!(
            settings.cursor_style.map(SettingsUnion::as_str),
            Some("underline")
        );
        assert_eq!(settings.cursor_blink, Some(false));
        assert_eq!(settings.scrollback_buffer, Some(10000));
        assert_eq!(settings.default_horizontal_scrolling, Some(true));
    }

    #[test]
    fn default_settings_have_features_enabled() {
        let settings = AppSettings::default();
        assert!(settings.power_monitoring_enabled);
        assert!(settings.file_browser_enabled);
        assert!(
            !settings.default_shell_integration,
            "the shell hook is opt-in (#5042)"
        );
        assert!(
            !settings.default_x11_forwarding,
            "X11 forwarding is opt-in, like OpenSSH's ForwardX11 no (#5555)"
        );
        assert!(settings.restore_last_session_on_startup);
    }

    #[test]
    fn backward_compat_deserializes_missing_fields_as_true() {
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(settings.power_monitoring_enabled);
        assert!(settings.file_browser_enabled);
        // The defaults that are not on: the shell hook (#5042) and X11
        // forwarding (#5555) are opt-in.
        assert!(!settings.default_shell_integration);
        assert!(!settings.default_x11_forwarding);
        assert!(settings.restore_last_session_on_startup);
    }

    /// #10114: the retired `askOpenSavedFileInTab` switch, in any shape a
    /// stored file holds, loads cleanly, is not kept in `extra`, and is gone
    /// from the file once it is saved again.
    #[test]
    fn retired_ask_open_saved_file_in_tab_is_dropped() {
        for stored in ["true", "false", "\"yes\"", "null", "{\"a\":1}"] {
            let json = format!(
                r#"{{"version":"5","externalConnectionFiles":[],"askOpenSavedFileInTab":{stored}}}"#
            );
            let settings: AppSettings = serde_json::from_str(&json).unwrap();
            assert!(settings.extra.is_empty(), "{stored}: {:?}", settings.extra);
            let saved = serde_json::to_string(&settings).unwrap();
            assert!(
                !saved.contains("askOpenSavedFileInTab"),
                "{stored}: {saved}"
            );
        }
    }

    /// #10158: the retired `confirmCloseAttachedTab` notice switch, in any
    /// shape a stored file holds, loads cleanly, is not kept in `extra`, is
    /// gone from the file once it is saved again, and leaves the opt-in
    /// background-tab confirm unset (off), whatever it held.
    #[test]
    fn retired_confirm_close_attached_tab_is_dropped() {
        for stored in ["true", "false", "\"yes\"", "null", "{\"a\":1}"] {
            let json = format!(
                r#"{{"version":"5","externalConnectionFiles":[],"confirmCloseAttachedTab":{stored}}}"#
            );
            let settings: AppSettings = serde_json::from_str(&json).unwrap();
            assert!(settings.extra.is_empty(), "{stored}: {:?}", settings.extra);
            assert!(settings.confirm_close_background_tab.is_none(), "{stored}");
            let saved = serde_json::to_string(&settings).unwrap();
            assert!(
                !saved.contains("confirmCloseAttachedTab"),
                "{stored}: {saved}"
            );
        }
    }

    /// #5555: only the fresh-profile default changed. A stored `true` (every
    /// profile saved while the default was on) keeps X11 forwarding on, at
    /// every schema version, and a stored `false` stays off.
    #[test]
    fn a_stored_x11_forwarding_default_is_kept() {
        for version in ["1", "2", "3", "4", "5"] {
            for stored in [true, false] {
                let json = format!(
                    r#"{{"version":"{version}","externalConnectionFiles":[],"defaultX11Forwarding":{stored}}}"#
                );
                let (_storage, settings, _dir) = load_raw(&json);
                assert_eq!(
                    settings.default_x11_forwarding, stored,
                    "version {version}, stored {stored}"
                );
            }
        }
    }

    #[test]
    fn custom_themes_round_trip_verbatim() {
        // The backend stores customThemes as an opaque JSON passthrough (#1879).
        // A save/load cycle must preserve the full frontend-owned shape so custom
        // themes are not silently dropped.
        let themes = serde_json::json!([{
            "id": "abc-123",
            "name": "Ocean",
            "colorScheme": "dark",
            "baseTheme": "dark",
            "colors": { "bgPrimary": "#012", "accentColor": "#3af" }
        }]);
        let settings = AppSettings {
            theme: Some("custom:abc-123".to_string()),
            custom_themes: Some(themes.clone()),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.theme.as_deref(), Some("custom:abc-123"));
        assert_eq!(deserialized.custom_themes, Some(themes));
    }

    #[test]
    fn custom_themes_absent_by_default() {
        assert!(AppSettings::default().custom_themes.is_none());
        // A legacy file without the field deserializes with no custom themes.
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(settings.custom_themes.is_none());
    }

    #[test]
    fn restore_last_session_on_startup_round_trips() {
        let settings = AppSettings {
            restore_last_session_on_startup: false,
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert!(!deserialized.restore_last_session_on_startup);
    }

    #[test]
    fn restore_last_session_mode_round_trips() {
        // Unset by default and omitted from the serialized JSON.
        let default = AppSettings::default();
        assert!(default.restore_last_session_mode.is_none());
        let default_json = serde_json::to_string(&default).unwrap();
        assert!(!default_json.contains("restoreLastSessionMode"));

        // A set value survives a serialize/deserialize round-trip.
        let settings = AppSettings {
            restore_last_session_mode: SettingsUnion::parse("ask"),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("restoreLastSessionMode"));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(
            deserialized
                .restore_last_session_mode
                .map(SettingsUnion::as_str),
            Some("ask")
        );

        // A legacy file without the field deserializes to None.
        let legacy = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let legacy_settings: AppSettings = serde_json::from_str(legacy).unwrap();
        assert!(legacy_settings.restore_last_session_mode.is_none());
    }

    #[test]
    fn x_server_defaults() {
        let settings = AppSettings::default();
        // Provisioning preference is unset (platform default resolved elsewhere).
        assert!(settings.provide_x_server_automatically.is_none());
        // Idle shutdown is on by default.
        assert!(settings.stop_x_server_when_idle);
    }

    #[test]
    fn x_server_provide_none_omitted_but_stop_idle_serialized() {
        let settings = AppSettings::default();
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("provideXServerAutomatically"));
        assert!(json.contains("stopXServerWhenIdle"));
    }

    #[test]
    fn x_server_settings_round_trip() {
        let settings = AppSettings {
            provide_x_server_automatically: Some(true),
            stop_x_server_when_idle: false,
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.provide_x_server_automatically, Some(true));
        assert!(!deserialized.stop_x_server_when_idle);
    }

    #[test]
    fn x_server_legacy_json_defaults_stop_idle_true() {
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(settings.provide_x_server_automatically.is_none());
        assert!(settings.stop_x_server_when_idle);
    }

    /// Write `raw` as the settings file and load it back through the store.
    fn load_raw(raw: &str) -> (SettingsStorage, AppSettings, TempDir) {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        std::fs::write(&storage.file_path, raw).unwrap();
        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
        (storage, loaded.data, dir)
    }

    /// #7136: out-of-range, fractional and negative numbers in a hand-edited
    /// file are clamped on load instead of failing it or reaching xterm.
    #[test]
    fn numeric_terminal_settings_are_clamped_on_load() {
        let (_, settings, _dir) = load_raw(
            r#"{"version":"5","externalConnectionFiles":[],"fontSize":14.5,
            "lineHeight":0.5,"scrollbackBuffer":-5,"interfaceZoom":9}"#,
        );
        assert_eq!(settings.font_size, Some(15));
        assert_eq!(settings.line_height, Some(1.0));
        assert_eq!(settings.scrollback_buffer, Some(100));
        assert_eq!(settings.interface_zoom, Some(3.0));
    }

    /// #7136: values above the range clamp to its maximum.
    #[test]
    fn numeric_terminal_settings_clamp_to_maximum() {
        let (_, settings, _dir) = load_raw(
            r#"{"version":"5","externalConnectionFiles":[],"fontSize":200,
            "lineHeight":7,"scrollbackBuffer":5000000,"interfaceZoom":0.1}"#,
        );
        assert_eq!(settings.font_size, Some(32));
        assert_eq!(settings.line_height, Some(2.0));
        assert_eq!(settings.scrollback_buffer, Some(1_000_000));
        assert_eq!(settings.interface_zoom, Some(0.5));
    }

    /// #7136: a non-number, or a zero zoom, falls back to the default and
    /// keeps every other setting.
    #[test]
    fn junk_numeric_settings_fall_back_to_default() {
        let (_, settings, _dir) = load_raw(
            r#"{"version":"5","externalConnectionFiles":[],"theme":"light","fontSize":"big",
            "scrollbackBuffer":null,"interfaceZoom":0}"#,
        );
        assert_eq!(settings.theme.as_deref(), Some("light"));
        assert!(settings.font_size.is_none());
        assert!(settings.scrollback_buffer.is_none());
        assert!(settings.interface_zoom.is_none());
    }

    /// #7136: the frontend's save payload goes through the same clamp, so a
    /// fractional font size saves instead of failing with a raw serde error.
    #[test]
    fn save_payload_with_fractional_font_size_deserializes() {
        let settings: AppSettings =
            serde_json::from_str(r#"{"version":"5","externalConnectionFiles":[],"fontSize":14.5}"#)
                .expect("a fractional font size must not fail the save");
        assert_eq!(settings.font_size, Some(15));
    }

    /// #7136: valid values round-trip unchanged and absent ones stay absent.
    #[test]
    fn valid_numeric_settings_round_trip() {
        let settings = AppSettings {
            font_size: Some(16),
            line_height: Some(1.4),
            scrollback_buffer: Some(10000),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("interfaceZoom"));
        let back: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.font_size, Some(16));
        assert_eq!(back.line_height, Some(1.4));
        assert_eq!(back.scrollback_buffer, Some(10000));
        assert!(back.interface_zoom.is_none());
    }

    /// #5042: a v1 file carries `defaultShellIntegration: true` only because the
    /// old default wrote it. Loading switches it off once.
    #[test]
    fn v1_shell_hook_default_is_switched_off_on_load() {
        let (_, settings, _dir) = load_raw(
            r#"{"version":"1","externalConnectionFiles":[],"defaultShellIntegration":true}"#,
        );
        assert!(!settings.default_shell_integration);
        assert_eq!(settings.version, "5");
    }

    /// The reset only touches the shell-hook default, not its sibling toggles.
    #[test]
    fn v1_reset_leaves_other_defaults_alone() {
        let (_, settings, _dir) = load_raw(
            r#"{"version":"1","externalConnectionFiles":[],
                "defaultShellIntegration":true,"defaultX11Forwarding":false,
                "theme":"dark"}"#,
        );
        assert!(!settings.default_shell_integration);
        assert!(!settings.default_x11_forwarding);
        assert_eq!(settings.theme.as_deref(), Some("dark"));
    }

    /// An opt-in made after the reset is saved at the current version and is never reset again.
    #[test]
    fn shell_hook_opt_in_after_the_reset_survives_reload() {
        let (storage, mut settings, _dir) = load_raw(
            r#"{"version":"1","externalConnectionFiles":[],"defaultShellIntegration":true}"#,
        );
        settings.default_shell_integration = true;
        storage.save(&settings).unwrap();

        let raw = std::fs::read_to_string(&storage.file_path).unwrap();
        let on_disk: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(on_disk["version"], serde_json::json!("5"));

        let reloaded = storage.load_with_recovery().unwrap().data;
        assert!(reloaded.default_shell_integration);
    }

    /// The save stamps the current version even when the caller hands back a
    /// document still labelled v1 (the frontend's pre-hydration seed is "1"),
    /// so an opt-in is never mistaken for the old default on the next load.
    #[test]
    fn save_stamps_the_current_version() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let settings = AppSettings {
            version: "1".to_string(),
            default_shell_integration: true,
            ..Default::default()
        };
        storage.save(&settings).unwrap();

        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.version, "5");
        assert!(reloaded.default_shell_integration);
    }

    /// Settings ▸ Default shell ▸ Other shell… (#7896): the custom default
    /// shell and its path survive a save and a reload.
    #[test]
    fn custom_default_shell_path_survives_reload() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let settings = AppSettings {
            default_shell: Some("custom".to_string()),
            default_custom_shell_path: Some("/opt/local/bin/tcsh".to_string()),
            ..Default::default()
        };
        storage.save(&settings).unwrap();

        let raw = std::fs::read_to_string(&storage.file_path).unwrap();
        let on_disk: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(on_disk["defaultShell"], serde_json::json!("custom"));
        assert_eq!(
            on_disk["defaultCustomShellPath"],
            serde_json::json!("/opt/local/bin/tcsh")
        );

        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.default_shell.as_deref(), Some("custom"));
        assert_eq!(
            reloaded.default_custom_shell_path.as_deref(),
            Some("/opt/local/bin/tcsh")
        );
    }

    /// Unset, the path is left out of the file, like every optional setting.
    #[test]
    fn unset_custom_default_shell_path_is_not_written() {
        let json = serde_json::to_value(AppSettings::default()).unwrap();
        assert!(json.get("defaultCustomShellPath").is_none());
    }

    #[test]
    fn ssh_defaults_round_trip() {
        let settings = AppSettings {
            default_shell_integration: false,
            default_x11_forwarding: false,
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert!(!deserialized.default_shell_integration);
        assert!(!deserialized.default_x11_forwarding);
    }

    #[test]
    fn deserializes_explicit_false_values() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "powerMonitoringEnabled": false,
            "fileBrowserEnabled": false
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(!settings.power_monitoring_enabled);
        assert!(!settings.file_browser_enabled);
    }

    #[test]
    fn deserialize_without_layout_field() {
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(settings.layout.is_none());
    }

    #[test]
    fn deserialize_with_layout_field() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "layout": {
                "activityBarPosition": "right",
                "sidebarPosition": "left",
                "sidebarVisible": true,
                "statusBarVisible": false
            }
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        let layout = settings.layout.unwrap();
        assert_eq!(layout.activity_bar_position, "right");
        assert!(!layout.status_bar_visible);
        // New optional fields default to empty/None when absent
        assert!(layout.hidden_activity_bar_views.is_empty());
        assert!(layout.sidebar_view.is_none());
        assert!(layout.sidebar_collapsed.is_none());
    }

    #[test]
    fn layout_config_persists_sidebar_state() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "layout": {
                "activityBarPosition": "left",
                "sidebarPosition": "left",
                "sidebarVisible": true,
                "statusBarVisible": true,
                "hiddenActivityBarViews": ["tunnels", "services"],
                "sidebarView": "files",
                "sidebarCollapsed": true
            }
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        {
            let layout = settings.layout.as_ref().unwrap();
            assert_eq!(
                layout.hidden_activity_bar_views,
                vec!["tunnels", "services"]
            );
            assert_eq!(layout.sidebar_view.as_deref(), Some("files"));
            assert_eq!(layout.sidebar_collapsed, Some(true));
        }

        // Round-trip
        let serialized = serde_json::to_string(&settings).unwrap();
        let deserialized: AppSettings = serde_json::from_str(&serialized).unwrap();
        let layout2 = deserialized.layout.unwrap();
        assert_eq!(
            layout2.hidden_activity_bar_views,
            vec!["tunnels", "services"]
        );
        assert_eq!(layout2.sidebar_view.as_deref(), Some("files"));
        assert_eq!(layout2.sidebar_collapsed, Some(true));
    }

    #[test]
    fn layout_config_round_trips_show_hidden_files() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "layout": {
                "activityBarPosition": "left",
                "sidebarPosition": "left",
                "sidebarVisible": true,
                "statusBarVisible": true,
                "showHiddenFiles": true
            }
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        let value = serde_json::to_value(&settings).unwrap();
        assert_eq!(value["layout"]["showHiddenFiles"], serde_json::json!(true));

        // Absent stays absent, so older settings files serialize unchanged.
        let mut settings = settings;
        settings.layout.as_mut().unwrap().show_hidden_files = None;
        let value = serde_json::to_value(&settings).unwrap();
        assert!(value["layout"].get("showHiddenFiles").is_none());
    }

    #[test]
    fn layout_config_round_trips_file_list_sorts() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "layout": {
                "activityBarPosition": "left",
                "sidebarPosition": "left",
                "sidebarVisible": true,
                "statusBarVisible": true,
                "fileBrowserSort": { "key": "modified", "dir": "desc" },
                "transferSort": { "key": "size", "dir": "asc" }
            }
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        let layout = settings.layout.as_ref().unwrap();
        assert_eq!(
            layout.file_browser_sort,
            Some(FileListSort {
                key: FileSortKey::Modified,
                dir: SortDirection::Desc,
            })
        );
        assert_eq!(
            layout.transfer_sort,
            Some(FileListSort {
                key: FileSortKey::Size,
                dir: SortDirection::Asc,
            })
        );
        let value = serde_json::to_value(&settings).unwrap();
        assert_eq!(
            value["layout"]["fileBrowserSort"],
            serde_json::json!({ "key": "modified", "dir": "desc" })
        );
        assert_eq!(
            value["layout"]["transferSort"],
            serde_json::json!({ "key": "size", "dir": "asc" })
        );

        // Absent stays absent, so older settings files serialize unchanged.
        let mut settings = settings;
        let layout = settings.layout.as_mut().unwrap();
        layout.file_browser_sort = None;
        layout.transfer_sort = None;
        let value = serde_json::to_value(&settings).unwrap();
        assert!(value["layout"].get("fileBrowserSort").is_none());
        assert!(value["layout"].get("transferSort").is_none());
    }

    #[test]
    fn layout_config_drops_an_unreadable_file_list_sort() {
        // A sort from a newer build (an unknown column) or a hand-edited file
        // must not stop the settings from loading: the list falls back to Name.
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "layout": {
                "activityBarPosition": "left",
                "sidebarPosition": "left",
                "sidebarVisible": true,
                "statusBarVisible": true,
                "fileBrowserSort": { "key": "owner", "dir": "asc" },
                "transferSort": "size"
            }
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        let layout = settings.layout.unwrap();
        assert_eq!(layout.file_browser_sort, None);
        assert_eq!(layout.transfer_sort, None);
    }

    #[test]
    fn layout_config_round_trips_panel_sizes() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "layout": {
                "activityBarPosition": "left",
                "sidebarPosition": "left",
                "sidebarVisible": true,
                "statusBarVisible": true,
                "sidebarWidth": 380,
                "sidebarSectionShare": 62.5,
                "transferPanelHeight": 240
            }
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        let layout = settings.layout.as_ref().unwrap();
        assert_eq!(layout.sidebar_width, Some(380.0));
        assert_eq!(layout.sidebar_section_share, Some(62.5));
        assert_eq!(layout.transfer_panel_height, Some(240.0));
        let value = serde_json::to_value(&settings).unwrap();
        assert_eq!(value["layout"]["sidebarWidth"], serde_json::json!(380.0));
        assert_eq!(
            value["layout"]["sidebarSectionShare"],
            serde_json::json!(62.5)
        );
        assert_eq!(
            value["layout"]["transferPanelHeight"],
            serde_json::json!(240.0)
        );
    }

    #[test]
    fn layout_config_without_panel_sizes_loads_and_serializes_unchanged() {
        // A settings file from before #10157 has none of the size fields.
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "layout": {
                "activityBarPosition": "left",
                "sidebarPosition": "right",
                "sidebarVisible": true,
                "statusBarVisible": true
            }
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        let layout = settings.layout.as_ref().unwrap();
        assert_eq!(layout.sidebar_width, None);
        assert_eq!(layout.sidebar_section_share, None);
        assert_eq!(layout.transfer_panel_height, None);
        let value = serde_json::to_value(&settings).unwrap();
        for key in ["sidebarWidth", "sidebarSectionShare", "transferPanelHeight"] {
            assert!(
                value["layout"].get(key).is_none(),
                "{key} should stay absent"
            );
        }
    }

    #[test]
    fn layout_config_drops_a_malformed_panel_size_instead_of_failing() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "layout": {
                "activityBarPosition": "left",
                "sidebarPosition": "left",
                "sidebarVisible": false,
                "statusBarVisible": true,
                "sidebarWidth": "wide",
                "transferPanelHeight": 200
            }
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        let layout = settings.layout.unwrap();
        assert_eq!(layout.sidebar_width, None);
        assert_eq!(layout.transfer_panel_height, Some(200.0));
        assert!(!layout.sidebar_visible);
    }

    #[test]
    fn deserialize_without_credential_fields() {
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(settings.credential_storage_mode.is_none());
        assert!(settings.credential_auto_lock_minutes.is_none());
    }

    #[test]
    fn deserialize_with_credential_fields() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "credentialStorageMode": "master_password",
            "credentialAutoLockMinutes": 15
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert_eq!(
            settings.credential_storage_mode.map(SettingsUnion::as_str),
            Some("master_password")
        );
        assert_eq!(settings.credential_auto_lock_minutes, Some(15));
    }

    #[test]
    fn credential_fields_round_trip_all_modes() {
        for mode in &["master_password", "none"] {
            let settings = AppSettings {
                credential_storage_mode: SettingsUnion::parse(mode),
                credential_auto_lock_minutes: Some(30),
                ..Default::default()
            };

            let json = serde_json::to_string(&settings).unwrap();
            let deserialized: AppSettings = serde_json::from_str(&json).unwrap();

            assert_eq!(
                deserialized
                    .credential_storage_mode
                    .map(SettingsUnion::as_str),
                Some(*mode)
            );
            assert_eq!(deserialized.credential_auto_lock_minutes, Some(30));
        }
    }

    #[test]
    fn credential_none_values_omitted_from_json() {
        let settings = AppSettings::default();
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("credentialStorageMode"));
        assert!(!json.contains("credentialStorageChosen"));
        assert!(!json.contains("credentialAutoLockMinutes"));
    }

    #[test]
    fn keep_credential_storage_keys_ignores_a_stale_frontend_copy() {
        let current = AppSettings {
            credential_storage_mode: SettingsUnion::parse("os_keychain"),
            credential_storage_chosen: Some(true),
            ..Default::default()
        };
        let mut incoming = AppSettings {
            credential_auto_lock_minutes: Some(5),
            ..Default::default()
        };
        incoming.keep_credential_storage_keys(&current);
        assert_eq!(
            incoming.credential_storage_mode.map(SettingsUnion::as_str),
            Some("os_keychain")
        );
        assert_eq!(incoming.credential_storage_chosen, Some(true));
        // Frontend-owned credential settings still come from the save.
        assert_eq!(incoming.credential_auto_lock_minutes, Some(5));
    }

    #[test]
    fn credential_storage_chosen_round_trips() {
        let settings = AppSettings {
            credential_storage_chosen: Some(true),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains(r#""credentialStorageChosen":true"#));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.credential_storage_chosen, Some(true));
    }

    #[test]
    fn deserialize_without_right_click_behavior() {
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(settings.right_click_behavior.is_none());
    }

    #[test]
    fn deserialize_with_right_click_behavior() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "rightClickBehavior": "quickAction"
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert_eq!(
            settings.right_click_behavior.map(SettingsUnion::as_str),
            Some("quickAction")
        );
    }

    #[test]
    fn right_click_behavior_round_trip() {
        for mode in &["contextMenu", "quickAction"] {
            let settings = AppSettings {
                right_click_behavior: SettingsUnion::parse(mode),
                ..Default::default()
            };

            let json = serde_json::to_string(&settings).unwrap();
            let deserialized: AppSettings = serde_json::from_str(&json).unwrap();

            assert_eq!(
                deserialized.right_click_behavior.map(SettingsUnion::as_str),
                Some(*mode)
            );
        }
    }

    #[test]
    fn right_click_behavior_none_omitted_from_json() {
        let settings = AppSettings::default();
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("rightClickBehavior"));
    }

    #[test]
    fn deserialize_without_keybinding_overrides() {
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(settings.keybinding_overrides.is_none());
    }

    #[test]
    fn deserialize_with_keybinding_overrides() {
        let json = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "keybindingOverrides": [
                {"action": "toggle-sidebar", "key": "Ctrl+Shift+B"},
                {"action": "copy", "key": "Ctrl+C"}
            ]
        }"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        let overrides = settings.keybinding_overrides.unwrap();
        assert_eq!(overrides.len(), 2);
        assert_eq!(overrides[0].action, "toggle-sidebar");
        assert_eq!(overrides[0].key, "Ctrl+Shift+B");
        assert_eq!(overrides[1].action, "copy");
    }

    #[test]
    fn keybinding_overrides_round_trip() {
        let settings = AppSettings {
            keybinding_overrides: Some(vec![KeybindingOverrideEntry {
                action: "paste".to_string(),
                key: "Ctrl+V".to_string(),
            }]),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        let overrides = deserialized.keybinding_overrides.unwrap();
        assert_eq!(overrides.len(), 1);
        assert_eq!(overrides[0].action, "paste");
        assert_eq!(overrides[0].key, "Ctrl+V");
    }

    #[test]
    fn keybinding_overrides_none_omitted_from_json() {
        let settings = AppSettings::default();
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("keybindingOverrides"));
    }

    #[test]
    fn deserialize_without_editor_language_fields() {
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(settings.file_language_mappings.is_none());
        assert!(settings.installed_language_packages.is_none());
        assert!(settings.custom_language_grammars.is_none());
    }

    #[test]
    fn editor_language_fields_round_trip() {
        use std::collections::HashMap;

        let mut mappings = HashMap::new();
        mappings.insert(".s16".to_string(), "s16".to_string());

        let grammar_json = serde_json::json!({
            "name": "S16 Assembly",
            "scopeName": "source.s16",
            "patterns": []
        });

        let settings = AppSettings {
            file_language_mappings: Some(mappings),
            installed_language_packages: Some(vec!["lua".to_string(), "rust".to_string()]),
            custom_language_grammars: Some(vec![CustomLanguageGrammar {
                id: "s16".to_string(),
                name: "S16 Assembly".to_string(),
                grammar: grammar_json,
            }]),
            ..Default::default()
        };

        let json = serde_json::to_string(&settings).unwrap();
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();

        let mappings = deserialized.file_language_mappings.unwrap();
        assert_eq!(mappings.get(".s16").map(String::as_str), Some("s16"));

        let packages = deserialized.installed_language_packages.unwrap();
        assert_eq!(packages, vec!["lua", "rust"]);

        let grammars = deserialized.custom_language_grammars.unwrap();
        assert_eq!(grammars.len(), 1);
        assert_eq!(grammars[0].id, "s16");
        assert_eq!(grammars[0].name, "S16 Assembly");
        assert_eq!(
            grammars[0].grammar["scopeName"].as_str(),
            Some("source.s16")
        );
    }

    #[test]
    fn editor_language_fields_none_omitted_from_json() {
        let settings = AppSettings::default();
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("fileLanguageMappings"));
        assert!(!json.contains("installedLanguagePackages"));
        assert!(!json.contains("customLanguageGrammars"));
    }

    #[test]
    fn workflow_local_process_settings_default_off_and_round_trip() {
        // Default: opt-in OFF, empty allowlist (#1857).
        let defaults = AppSettings::default();
        assert!(!defaults.workflow_local_process_enabled);
        assert!(defaults.workflow_local_process_allowlist.is_empty());

        let settings = AppSettings {
            workflow_local_process_enabled: true,
            workflow_local_process_allowlist: vec!["/usr/bin/notify-send".to_string()],
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("workflowLocalProcessEnabled"));
        assert!(json.contains("workflowLocalProcessAllowlist"));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert!(deserialized.workflow_local_process_enabled);
        assert_eq!(
            deserialized.workflow_local_process_allowlist,
            vec!["/usr/bin/notify-send".to_string()]
        );
    }

    #[test]
    fn workspace_import_allowlist_defaults_empty_omitted_and_round_trips() {
        // #4434: empty by default, left out of the file, kept across a restart.
        let defaults = AppSettings::default();
        assert!(defaults.workspace_import_allowlist.is_empty());
        let default_json = serde_json::to_string(&defaults).unwrap();
        assert!(!default_json.contains("workspaceImportAllowlist"));

        let settings = AppSettings {
            workspace_import_allowlist: vec!["cmd:abc".to_string()],
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("\"workspaceImportAllowlist\":[\"cmd:abc\"]"));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(
            deserialized.workspace_import_allowlist,
            vec!["cmd:abc".to_string()]
        );
    }

    #[test]
    fn workflow_local_process_missing_fields_default_to_disabled() {
        // An older settings file without the fields must load as disabled/empty.
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let deserialized: AppSettings = serde_json::from_str(json).unwrap();
        assert!(!deserialized.workflow_local_process_enabled);
        assert!(deserialized.workflow_local_process_allowlist.is_empty());
    }

    #[test]
    fn workflow_script_source_allowlist_defaults_empty_omitted_and_round_trips() {
        // #4310: empty by default and omitted from JSON so legacy files stay
        // byte-identical; a confirmed path round-trips.
        let defaults = AppSettings::default();
        assert!(defaults.workflow_script_source_allowlist.is_empty());
        let default_json = serde_json::to_string(&defaults).unwrap();
        assert!(!default_json.contains("workflowScriptSourceAllowlist"));

        let settings = AppSettings {
            workflow_script_source_allowlist: vec!["/home/u/deploy.sh".to_string()],
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("\"workflowScriptSourceAllowlist\":[\"/home/u/deploy.sh\"]"));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(
            deserialized.workflow_script_source_allowlist,
            vec!["/home/u/deploy.sh".to_string()]
        );
    }

    #[test]
    fn file_log_level_round_trips_and_defaults_to_none() {
        // Absent by default and omitted from serialized JSON.
        let defaults = AppSettings::default();
        assert!(defaults.file_log_level.is_none());
        let default_json = serde_json::to_string(&defaults).unwrap();
        assert!(!default_json.contains("fileLogLevel"));

        // A chosen level survives a serialize/deserialize round-trip.
        let settings = AppSettings {
            file_log_level: SettingsUnion::parse("debug"),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("fileLogLevel"));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(
            deserialized.file_log_level.map(SettingsUnion::as_str),
            Some("debug")
        );

        // A legacy file without the key deserializes to None.
        let legacy = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let legacy_settings: AppSettings = serde_json::from_str(legacy).unwrap();
        assert!(legacy_settings.file_log_level.is_none());
    }

    #[test]
    fn experimental_features_enabled_round_trip() {
        let settings = AppSettings {
            experimental_features_enabled: Some(true),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("experimentalFeaturesEnabled"));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.experimental_features_enabled, Some(true));
    }

    #[test]
    fn experimental_features_enabled_none_omitted_from_json() {
        let settings = AppSettings::default();
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("experimentalFeaturesEnabled"));
    }

    #[test]
    fn frontend_plugins_enabled_round_trip() {
        let settings = AppSettings {
            frontend_plugins_enabled: Some(true),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("frontendPluginsEnabled"));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.frontend_plugins_enabled, Some(true));
    }

    #[test]
    fn frontend_plugins_enabled_defaults_off_and_omitted() {
        // Off by default (#2048): the field is None on a fresh settings object and
        // omitted from serialized JSON, so v0.1.0 ships with frontend plugins off.
        let settings = AppSettings::default();
        assert_eq!(settings.frontend_plugins_enabled, None);
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("frontendPluginsEnabled"));
    }

    #[test]
    fn plugin_index_url_defaults_unset_and_round_trips() {
        let settings = AppSettings::default();
        assert_eq!(settings.plugin_index_url, None);
        assert!(!serde_json::to_string(&settings)
            .unwrap()
            .contains("pluginIndexUrl"));
        let settings = AppSettings {
            plugin_index_url: Some("https://example.com/index.json".into()),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("\"pluginIndexUrl\":\"https://example.com/index.json\""));
        let back: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.plugin_index_url, settings.plugin_index_url);
    }

    #[test]
    fn plugin_update_check_defaults_off_and_round_trips() {
        let settings = AppSettings::default();
        assert_eq!(settings.plugin_update_check_enabled, None);
        assert!(!serde_json::to_string(&settings)
            .unwrap()
            .contains("pluginUpdateCheckEnabled"));

        let settings = AppSettings {
            plugin_update_check_enabled: Some(true),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("\"pluginUpdateCheckEnabled\":true"));
        let back: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.plugin_update_check_enabled, Some(true));
    }

    #[test]
    fn syntax_highlighting_round_trip_preserves_opaque_config() {
        let config = serde_json::json!({
            "enabled": true,
            "builtinRules": { "error-keywords": true, "quoted-strings": false },
            "customRules": [
                {
                    "id": "c1",
                    "name": "Custom",
                    "pattern": "foo",
                    "style": { "color": "#123456" },
                    "enabled": true,
                    "priority": 5,
                    "builtin": false
                }
            ]
        });
        let settings = AppSettings {
            syntax_highlighting: Some(config.clone()),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("syntaxHighlighting"));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.syntax_highlighting, Some(config));
    }

    #[test]
    fn syntax_highlighting_none_omitted_from_json() {
        let settings = AppSettings::default();
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("syntaxHighlighting"));
    }

    #[test]
    fn deserialize_without_line_height_and_close_confirm() {
        let json = r#"{"version":"3","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(settings.line_height.is_none());
        assert!(settings.close_live_session_confirm.is_none());
    }

    #[test]
    fn line_height_and_close_confirm_round_trip() {
        // Regression for #1735: frontend-owned AppSettings fields must survive
        // save→load instead of being silently dropped.
        let settings = AppSettings {
            line_height: Some(1.4),
            close_live_session_confirm: Some(CloseLiveSessionConfirm::Shortcut),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("lineHeight"));
        assert!(json.contains(r#""closeLiveSessionConfirm":"shortcut""#));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.line_height, Some(1.4));
        assert_eq!(
            deserialized.close_live_session_confirm,
            Some(CloseLiveSessionConfirm::Shortcut)
        );
    }

    /// Load a settings file through the real storage path (with migration).
    fn load_migrated(raw: &str) -> AppSettings {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        std::fs::write(&storage.file_path, raw).unwrap();
        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
        loaded.data
    }

    #[test]
    fn v2_close_confirm_flags_migrate_to_the_single_choice() {
        // #5844: every combination of the two old flags maps to the choice that
        // asks for exactly the same closes; both on stays "follow the default".
        let cases = [
            (None, None, None),
            (Some(true), Some(true), None),
            (Some(true), None, None),
            (
                Some(true),
                Some(false),
                Some(CloseLiveSessionConfirm::Shortcut),
            ),
            (None, Some(false), Some(CloseLiveSessionConfirm::Shortcut)),
            (
                Some(false),
                Some(true),
                Some(CloseLiveSessionConfirm::Pointer),
            ),
            (Some(false), None, Some(CloseLiveSessionConfirm::Pointer)),
            (
                Some(false),
                Some(false),
                Some(CloseLiveSessionConfirm::Never),
            ),
        ];
        for (shortcut, pointer, expected) in cases {
            let mut doc = serde_json::json!({"version": "2", "externalConnectionFiles": []});
            if let Some(v) = shortcut {
                doc["confirmCloseTabOnShortcut"] = serde_json::Value::Bool(v);
            }
            if let Some(v) = pointer {
                doc["confirmCloseLiveSession"] = serde_json::Value::Bool(v);
            }
            let settings = load_migrated(&doc.to_string());
            assert_eq!(
                settings.close_live_session_confirm, expected,
                "shortcut {shortcut:?}, pointer {pointer:?}"
            );
            assert_eq!(settings.version, "5");
            // The old flags are gone, not parked in the catch-all.
            assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        }
    }

    #[test]
    fn v1_close_confirm_flags_migrate_through_both_steps() {
        let settings = load_migrated(
            r#"{"version":"1","externalConnectionFiles":[],"defaultShellIntegration":true,
                "confirmCloseTabOnShortcut":false,"confirmCloseLiveSession":false}"#,
        );
        assert_eq!(
            settings.close_live_session_confirm,
            Some(CloseLiveSessionConfirm::Never)
        );
        assert!(!settings.default_shell_integration);
    }

    #[test]
    fn v3_close_confirm_choice_is_not_migrated_again() {
        // A v3 file keeps its choice even if a stale writer left an old flag.
        let settings = load_migrated(
            r#"{"version":"3","externalConnectionFiles":[],
                "closeLiveSessionConfirm":"pointer","confirmCloseLiveSession":false}"#,
        );
        assert_eq!(
            settings.close_live_session_confirm,
            Some(CloseLiveSessionConfirm::Pointer)
        );
    }

    #[test]
    fn v3_hidden_macro_and_workflow_views_become_automations() {
        // #5818: both hidden stays hidden, at the first one's place; one hidden
        // shows Automations; the other hidden views keep their order.
        let cases: [(&[&str], &[&str]); 9] = [
            (&[], &[]),
            (&["macros"], &[]),
            (&["workflows"], &[]),
            (&["macros", "workflows"], &["automations"]),
            (&["workflows", "macros"], &["automations"]),
            (
                &["tunnels", "macros", "services", "workflows", "plugins"],
                &["services", "automations", "plugins"],
            ),
            (&["tunnels", "workflows", "files"], &["files"]),
            // A hand-edited file that lists a view twice.
            (&["macros", "macros"], &[]),
            (&["automations", "macros", "workflows"], &["automations"]),
        ];
        for (before, after) in cases {
            let settings = load_migrated(
                &serde_json::json!({
                    "version": "3",
                    "externalConnectionFiles": [],
                    "layout": {
                        "activityBarPosition": "left",
                        "sidebarPosition": "left",
                        "sidebarVisible": true,
                        "statusBarVisible": true,
                        "hiddenActivityBarViews": before,
                    },
                })
                .to_string(),
            );
            let layout = settings.layout.expect("layout kept");
            assert_eq!(layout.hidden_activity_bar_views, after, "from {before:?}");
            assert_eq!(settings.version, "5");
        }
    }

    #[test]
    fn v4_hidden_tunnel_and_service_views_become_services() {
        // #6028: hidden only when both were; one hidden shows the one view.
        let cases: [(&[&str], &[&str]); 8] = [
            (&[], &[]),
            (&["tunnels"], &[]),
            (&["services"], &[]),
            (&["tunnels", "services"], &["services"]),
            (&["services", "tunnels"], &["services"]),
            (
                &["files", "tunnels", "plugins", "services"],
                &["files", "services", "plugins"],
            ),
            (&["services", "services"], &[]),
            (&["automations", "macros"], &["automations", "macros"]),
        ];
        for (before, after) in cases {
            let settings = load_migrated(
                &serde_json::json!({
                    "version": "4",
                    "externalConnectionFiles": [],
                    "layout": {
                        "activityBarPosition": "left",
                        "sidebarPosition": "left",
                        "sidebarVisible": true,
                        "statusBarVisible": true,
                        "hiddenActivityBarViews": before,
                        "sidebarView": "tunnels",
                    },
                })
                .to_string(),
            );
            let layout = settings.layout.expect("layout kept");
            assert_eq!(layout.hidden_activity_bar_views, after, "from {before:?}");
            assert_eq!(layout.sidebar_view.as_deref(), Some("services"));
            assert_eq!(settings.version, "5");
        }
    }

    #[test]
    fn v5_hidden_services_stays_hidden() {
        let doc = serde_json::json!({
            "version": "5",
            "layout": {"hiddenActivityBarViews": ["services"]},
        });
        let kept = <AppSettings as crate::utils::migrate::VersionedStore>::migrate(doc.clone(), 5)
            .unwrap();
        assert_eq!(kept["layout"], doc["layout"]);
    }

    #[test]
    fn v3_last_open_macro_or_workflow_view_becomes_automations() {
        for (before, after) in [
            ("macros", "automations"),
            ("workflows", "automations"),
            ("files", "files"),
        ] {
            let settings = load_migrated(
                &serde_json::json!({
                    "version": "3",
                    "externalConnectionFiles": [],
                    "layout": {
                        "activityBarPosition": "left",
                        "sidebarPosition": "left",
                        "sidebarVisible": true,
                        "statusBarVisible": true,
                        "sidebarView": before,
                    },
                })
                .to_string(),
            );
            let layout = settings.layout.expect("layout kept");
            assert_eq!(layout.sidebar_view.as_deref(), Some(after));
            assert!(layout.hidden_activity_bar_views.is_empty());
        }
    }

    #[test]
    fn v3_settings_without_a_usable_layout_migrate_untouched() {
        // No layout, and layout fields of the wrong shape: the step changes
        // nothing and never fails the load.
        let mut no_layout = serde_json::json!({"version": "3", "externalConnectionFiles": []});
        let migrated =
            <AppSettings as crate::utils::migrate::VersionedStore>::migrate(no_layout.clone(), 3)
                .unwrap();
        no_layout["version"] = serde_json::json!("5");
        assert_eq!(migrated, no_layout);

        let odd = serde_json::json!({"version": "3", "layout": {"hiddenActivityBarViews": "macros", "sidebarView": 7}});
        let migrated =
            <AppSettings as crate::utils::migrate::VersionedStore>::migrate(odd.clone(), 3)
                .unwrap();
        assert_eq!(migrated["layout"], odd["layout"]);
    }

    #[test]
    fn v4_hidden_views_are_not_migrated_again_and_survive_a_restart() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        std::fs::write(
            &storage.file_path,
            r#"{"version":"3","externalConnectionFiles":[],"layout":{
                "activityBarPosition":"left","sidebarPosition":"left",
                "sidebarVisible":true,"statusBarVisible":true,
                "hiddenActivityBarViews":["macros","workflows"]}}"#,
        )
        .unwrap();
        let first = storage.load_with_recovery().unwrap().data;
        storage.save(&first).unwrap();
        let again = storage.load_with_recovery().unwrap().data;
        assert_eq!(
            again.layout.unwrap().hidden_activity_bar_views,
            vec!["automations"]
        );
        // Shown again by the user, it stays shown.
        let mut shown = first;
        shown
            .layout
            .as_mut()
            .unwrap()
            .hidden_activity_bar_views
            .clear();
        storage.save(&shown).unwrap();
        let reloaded = storage.load_with_recovery().unwrap().data;
        assert!(reloaded
            .layout
            .unwrap()
            .hidden_activity_bar_views
            .is_empty());
    }

    #[test]
    fn unknown_close_confirm_choice_falls_back_to_default() {
        let settings = load_migrated(
            r#"{"version":"3","externalConnectionFiles":[],"closeLiveSessionConfirm":"sometimes"}"#,
        );
        assert!(settings.close_live_session_confirm.is_none());
    }

    #[test]
    fn copy_on_select_and_middle_click_paste_round_trip_and_are_omitted_when_unset() {
        // #6755: both opt-ins must survive save→load and stay absent when unset.
        let settings = AppSettings {
            copy_on_select: Some(true),
            middle_click_paste: Some(false),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("\"copyOnSelect\":true"));
        assert!(json.contains("\"middleClickPaste\":false"));
        let back: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.copy_on_select, Some(true));
        assert_eq!(back.middle_click_paste, Some(false));
        let unset = serde_json::to_string(&AppSettings::default()).unwrap();
        assert!(!unset.contains("copyOnSelect"));
        assert!(!unset.contains("middleClickPaste"));
    }

    #[test]
    fn warn_multi_line_paste_round_trips_and_is_omitted_when_unset() {
        // #6748: the multi-line paste opt-out must survive save→load.
        let settings = AppSettings {
            warn_multi_line_paste: Some(false),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("\"warnMultiLinePaste\":false"));
        let back: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.warn_multi_line_paste, Some(false));
        let unset = serde_json::to_string(&AppSettings::default()).unwrap();
        assert!(!unset.contains("warnMultiLinePaste"));
    }

    #[test]
    fn confirm_undoable_delete_round_trips_and_is_omitted_when_unset() {
        // #5158: the delete-confirm opt-out must survive save→load.
        let settings = AppSettings {
            confirm_undoable_delete: Some(false),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("\"confirmUndoableDelete\":false"));
        let back: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.confirm_undoable_delete, Some(false));
        let unset = serde_json::to_string(&AppSettings::default()).unwrap();
        assert!(!unset.contains("confirmUndoableDelete"));
    }

    #[test]
    fn line_height_and_close_confirm_none_omitted_from_json() {
        let settings = AppSettings::default();
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("lineHeight"));
        assert!(!json.contains("closeLiveSessionConfirm"));
        assert!(!json.contains("confirmCloseTabOnShortcut"));
    }

    #[test]
    fn round_trip_serialization() {
        let settings = AppSettings {
            default_user: Some("testuser".to_string()),
            font_family: Some("Fira Code".to_string()),
            font_size: Some(18),
            theme: Some("light".to_string()),
            power_monitoring_enabled: false,
            ..Default::default()
        };

        let json = serde_json::to_string(&settings).unwrap();
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();

        assert_eq!(deserialized.default_user.as_deref(), Some("testuser"));
        assert_eq!(deserialized.font_family.as_deref(), Some("Fira Code"));
        assert_eq!(deserialized.font_size, Some(18));
        assert_eq!(deserialized.theme.as_deref(), Some("light"));
        assert!(!deserialized.power_monitoring_enabled);
        assert!(deserialized.file_browser_enabled);
        // Fields left as None should not appear in JSON
        assert!(!json.contains("cursorBlink"));
        assert!(!json.contains("scrollbackBuffer"));
    }

    #[test]
    fn update_settings_default_auto_check_is_true() {
        let settings = UpdateSettings::default();
        assert!(settings.auto_check, "auto_check must default to true");
        assert!(settings.last_check_time.is_none());
        assert!(settings.skipped_version.is_none());
    }

    #[test]
    fn app_settings_default_update_auto_check_is_true() {
        let settings = AppSettings::default();
        assert!(
            settings.updates.auto_check,
            "AppSettings default must have auto_check = true"
        );
    }

    #[test]
    fn update_settings_deserializes_missing_auto_check_as_true() {
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(settings.updates.auto_check);
    }

    #[test]
    fn update_settings_respects_explicit_false() {
        let json = r#"{"version":"1","externalConnectionFiles":[],"updates":{"autoCheck":false}}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(!settings.updates.auto_check);
    }

    #[test]
    fn shell_integration_absent_deserializes_to_default() {
        // Forward-compat: legacy settings files without the shellIntegration
        // key deserialize into the default (empty, unregistered) shape.
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert_eq!(
            settings.shell_integration,
            super::super::shell_integration::ShellIntegrationSettings::default()
        );
        assert!(settings.shell_integration.entries.is_empty());
        assert!(!settings.shell_integration.registered);
    }

    #[test]
    fn shell_integration_round_trips_within_app_settings() {
        use super::super::shell_integration::{
            ShellEntry, ShellEntryVisibility, ShellIntegrationFallback, ShellIntegrationSettings,
            ShowForTargets,
        };
        use crate::spawn::SpawnKind;
        use termihub_core::config::ContainerRuntime;
        let settings = AppSettings {
            shell_integration: ShellIntegrationSettings {
                entries: vec![ShellEntry {
                    id: "open".to_string(),
                    name: "Open in termiHub".to_string(),
                    connection_id: Some("saved-a".to_string()),
                    visibility: ShellEntryVisibility::Always,
                    show_for: ShowForTargets::default(),
                    container_image: Some("alpine:3".to_string()),
                    container_mount: Some("/src".to_string()),
                    spawn_kind: SpawnKind::Auto,
                    shell: None,
                    container_runtime: ContainerRuntime::Auto,
                }],
                fallback: ShellIntegrationFallback::SystemDefaultShell,
                open_in_new_window: true,
                registered: true,
                registered_exe_path: Some("/opt/termihub/termiHub".to_string()),
                ..Default::default()
            },
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("shellIntegration"));
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.shell_integration, settings.shell_integration);
    }

    fn remap(changes: &[(&str, &str)]) -> ConnectionIdRemap {
        let changes: Vec<super::super::id_changes::ConnectionIdChange> = changes
            .iter()
            .map(|(o, n)| super::super::id_changes::ConnectionIdChange::new(*o, *n))
            .collect();
        ConnectionIdRemap::new(&changes)
    }

    // ── Legacy settings.json byte-compatibility (#3802) ─────────────────────
    //
    // The fixtures were written by the pre-#3802 backend (plain-`String`
    // unions, broadcast groups and the two terminal toggles in the flattened
    // `extra` map). Loading and re-saving them must reproduce the file byte for
    // byte, so promoting fields / typing unions is invisible on disk — apart
    // from the v1 → v2 step's own two changes (see `as_current`).
    // (`fileLanguageMappings` is a `HashMap`, so the fixture keeps it to one
    // entry: its multi-key order was never deterministic.)

    const LEGACY_FULL: &str = include_str!("testdata/settings_legacy_full.json");
    const LEGACY_DEFAULTS: &str = include_str!("testdata/settings_legacy_defaults.json");
    const LEGACY_UNKNOWN_KEYS: &str = include_str!("testdata/settings_legacy_unknown_keys.json");

    /// The bytes a legacy (v1) fixture re-saves as: the same file, stamped v4,
    /// with the old shell-hook default switched off (#5042) and the two old
    /// close-confirm flags folded into `closeLiveSessionConfirm` (#5844), and the
    /// hidden `workflows` view, hidden on its own, gone (#5818) — the only
    /// on-disk changes the v1 → v4 steps make. Both flags on is the default, so
    /// that fold just drops the line. The retired `askOpenSavedFileInTab`
    /// (#10114) and `confirmCloseAttachedTab` (#10158) are dropped on load and
    /// never written again.
    fn as_current(legacy: &str) -> String {
        legacy
            .trim_end()
            .replacen("  \"confirmCloseAttachedTab\": true,\n", "", 1)
            .replacen("  \"confirmCloseAttachedTab\": false,\n", "", 1)
            .replacen("  \"askOpenSavedFileInTab\": true,\n", "", 1)
            .replacen("  \"askOpenSavedFileInTab\": false,\n", "", 1)
            .replacen(r#""version": "1""#, r#""version": "5""#, 1)
            .replacen(
                r#""defaultShellIntegration": true"#,
                r#""defaultShellIntegration": false"#,
                1,
            )
            .replacen(
                "\"confirmCloseTabOnShortcut\": false,\n  \"confirmCloseLiveSession\": false,",
                "\"closeLiveSessionConfirm\": \"never\",",
                1,
            )
            .replacen("  \"confirmCloseTabOnShortcut\": true,\n", "", 1)
            .replacen(
                "\"hiddenActivityBarViews\": [\n      \"workflows\"\n    ]",
                "\"hiddenActivityBarViews\": []",
                1,
            )
    }

    /// Load `raw` through the real storage path and return the re-saved file.
    fn load_and_resave(raw: &str) -> (AppSettings, String) {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        std::fs::write(&storage.file_path, raw).unwrap();
        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
        storage.save(&loaded.data).unwrap();
        let saved = std::fs::read_to_string(&storage.file_path).unwrap();
        (loaded.data, saved)
    }

    #[test]
    fn legacy_full_settings_round_trip_byte_identical() {
        let (settings, saved) = load_and_resave(LEGACY_FULL);
        assert_eq!(saved, as_current(LEGACY_FULL));

        // The formerly-untyped values now land in typed fields…
        assert_eq!(settings.cursor_style, Some(CursorStyle::Bar));
        assert_eq!(
            settings.restore_last_session_mode,
            Some(RestoreLastSessionMode::Always)
        );
        assert_eq!(
            settings.credential_storage_mode,
            Some(CredentialStorageMode::OsKeychain)
        );
        assert_eq!(
            settings.right_click_behavior,
            Some(RightClickBehavior::QuickAction)
        );
        assert_eq!(settings.default_line_ending, Some(LineEnding::Crlf));
        assert_eq!(settings.file_log_level, Some(FileLogLevel::Debug));
        assert_eq!(settings.terminal_command_decorations, Some(false));
        assert_eq!(settings.terminal_inline_images, Some(true));
        assert_eq!(
            settings.broadcast_groups,
            Some(vec![BroadcastGroup {
                connection_ids: vec!["Work/web-1".into(), "Work/web-2".into()],
                id: "g1".into(),
                name: "Web".into(),
            }])
        );
        // …and nothing is left behind in the catch-all.
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
    }

    #[test]
    fn legacy_default_settings_round_trip_byte_identical() {
        let (_, saved) = load_and_resave(LEGACY_DEFAULTS);
        assert_eq!(saved, as_current(LEGACY_DEFAULTS));
        // A fresh default serializes to the same bytes, at the current version with the hook
        // and X11 forwarding off.
        assert_eq!(
            serde_json::to_string_pretty(&AppSettings::default()).unwrap(),
            as_fresh(LEGACY_DEFAULTS)
        );
    }

    #[test]
    fn legacy_minimal_settings_save_as_old_backend_did() {
        let (_, saved) = load_and_resave(r#"{"version":"1","externalConnectionFiles":[]}"#);
        assert_eq!(saved, as_fresh(LEGACY_DEFAULTS));
    }

    /// The bytes a profile with no stored X11 default saves as: [`as_current`] with
    /// X11 forwarding off, the fresh-profile default since #5555. A stored
    /// `true` is kept ([`as_current`] leaves it alone).
    fn as_fresh(legacy: &str) -> String {
        as_current(legacy).replacen(
            r#""defaultX11Forwarding": true"#,
            r#""defaultX11Forwarding": false"#,
            1,
        )
    }

    #[test]
    fn legacy_unknown_keys_round_trip_semantically() {
        // Unknown keys still round-trip through `extra`. The only on-disk change
        // is key order: an unknown key sorting *before* a promoted key
        // (`aFutureKey` < `broadcastGroups`) is now written after it.
        let (settings, saved) = load_and_resave(LEGACY_UNKNOWN_KEYS);
        let before: serde_json::Value =
            serde_json::from_str(&as_current(LEGACY_UNKNOWN_KEYS)).unwrap();
        let after: serde_json::Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(before, after);
        assert_eq!(
            settings.extra.keys().collect::<Vec<_>>(),
            vec!["aFutureKey", "zFutureKey"]
        );
        assert_eq!(settings.terminal_inline_images, Some(false));
    }

    #[test]
    fn out_of_shape_typed_values_fall_back_instead_of_resetting() {
        // An unknown union string (e.g. written by a newer build) or a malformed
        // broadcast group must not fail the load — that would back up and reset
        // every setting. The bad value resolves to unset; the rest survives.
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        std::fs::write(
            &storage.file_path,
            r#"{
                "version": "1",
                "externalConnectionFiles": [],
                "fontSize": 17,
                "cursorStyle": "beam",
                "restoreLastSessionMode": 3,
                "credentialStorageMode": "cloud",
                "rightClickBehavior": null,
                "defaultLineEnding": "lf",
                "fileLogLevel": "verbose",
                "broadcastGroups": [{ "id": "g1" }],
                "terminalCommandDecorations": "yes",
                "terminalInlineImages": false
            }"#,
        )
        .unwrap();
        let loaded = storage.load_with_recovery().unwrap();
        assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
        let settings = loaded.data;
        assert_eq!(settings.font_size, Some(17));
        assert_eq!(settings.cursor_style, None);
        assert_eq!(settings.restore_last_session_mode, None);
        assert_eq!(settings.credential_storage_mode, None);
        assert_eq!(settings.right_click_behavior, None);
        assert_eq!(settings.default_line_ending, Some(LineEnding::Lf));
        assert_eq!(settings.file_log_level, None);
        assert_eq!(settings.broadcast_groups, None);
        assert_eq!(settings.terminal_command_decorations, None);
        assert_eq!(settings.terminal_inline_images, Some(false));
    }

    #[test]
    fn settings_unions_parse_and_print_their_wire_strings() {
        for level in crate::utils::file_log::SELECTABLE_FILE_LOG_LEVELS {
            let parsed = FileLogLevel::parse(level).expect(level);
            assert_eq!(parsed.as_str(), *level);
            assert_eq!(serde_json::to_value(parsed).unwrap(), *level);
        }
        assert_eq!(FileLogLevel::parse("verbose"), None);
        for mode in ["master_password", "os_keychain", "none"] {
            let parsed = CredentialStorageMode::parse(mode).unwrap();
            assert_eq!(parsed.as_str(), mode);
            // Stays in step with the credential store's own string form.
            assert_eq!(
                crate::credential::types::StorageMode::from_settings_str(Some(mode))
                    .to_settings_str(),
                mode
            );
        }
    }

    #[test]
    fn broadcast_groups_follow_connection_id_changes() {
        let mut settings: AppSettings = serde_json::from_value(serde_json::json!({
            "version": "1",
            "externalConnectionFiles": [],
            "broadcastGroups": [
                { "id": "g1", "name": "Web", "connectionIds": ["Work/a", "Work/b", "c"] },
                { "id": "g2", "name": "Other", "connectionIds": ["c"] }
            ]
        }))
        .unwrap();

        // A folder rename moves `a` and `b`; a swap-like chain is simultaneous.
        assert!(settings
            .follow_connection_id_changes(&remap(&[("Work/a", "Job/a"), ("Work/b", "Job/b"),])));

        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(
            json["broadcastGroups"][0]["connectionIds"],
            serde_json::json!(["Job/a", "Job/b", "c"])
        );
        assert_eq!(
            json["broadcastGroups"][1]["connectionIds"],
            serde_json::json!(["c"])
        );
        assert_eq!(json["broadcastGroups"][0]["name"], "Web");
    }

    #[test]
    fn shell_integration_entries_follow_connection_id_changes() {
        use super::super::shell_integration::ShellEntry;
        let mut settings = AppSettings::default();
        let entry: ShellEntry = serde_json::from_value(serde_json::json!({
            "id": "e1", "name": "Open", "connectionId": "a"
        }))
        .unwrap();
        let unbound: ShellEntry = serde_json::from_value(serde_json::json!({
            "id": "e2", "name": "Pick"
        }))
        .unwrap();
        settings.shell_integration.entries = vec![entry, unbound];

        assert!(settings.follow_connection_id_changes(&remap(&[("a", "b"), ("b", "a")])));
        assert_eq!(
            settings.shell_integration.entries[0]
                .connection_id
                .as_deref(),
            Some("b")
        );
        assert_eq!(settings.shell_integration.entries[1].connection_id, None);
    }

    #[test]
    fn settings_without_matching_references_report_no_change() {
        let mut settings: AppSettings = serde_json::from_value(serde_json::json!({
            "version": "1",
            "broadcastGroups": [{ "id": "g", "name": "G", "connectionIds": ["x"] }]
        }))
        .unwrap();
        assert!(!settings.follow_connection_id_changes(&remap(&[("a", "b")])));
        assert!(!AppSettings::default().follow_connection_id_changes(&remap(&[("a", "b")])));
    }

    #[test]
    fn update_settings_round_trip() {
        let settings = AppSettings {
            updates: UpdateSettings {
                auto_check: false,
                last_check_time: Some("2026-04-17T14:32:00Z".to_string()),
                skipped_version: Some("0.2.0".to_string()),
            },
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        let deserialized: AppSettings = serde_json::from_str(&json).unwrap();
        assert!(!deserialized.updates.auto_check);
        assert_eq!(
            deserialized.updates.last_check_time.as_deref(),
            Some("2026-04-17T14:32:00Z")
        );
        assert_eq!(
            deserialized.updates.skipped_version.as_deref(),
            Some("0.2.0")
        );
    }

    #[test]
    fn dropped_frontend_keys_survive_save_load() {
        // Regression for #2261: confirmCloseBackgroundTab, warnLargePortScan,
        // warnLargePingSweep and screenReaderMode existed only in the frontend
        // AppSettings, so save_settings silently dropped them when deserializing
        // into the backend struct — flipping an opt-out off did not survive a
        // restart. This guards the actual persistence path (save→reload the file)
        // against future frontend/backend AppSettings drift.
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        // Each opt-out / toggle flipped away from its default.
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "confirmCloseBackgroundTab": true,
            "warnLargePortScan": false,
            "warnLargePingSweep": false,
            "screenReaderMode": true
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        storage.save(&settings).unwrap();

        // Read the persisted file back as raw JSON: every key must have survived
        // the deserialize→serialize round-trip that save_settings performs.
        let persisted = std::fs::read_to_string(&storage.file_path).unwrap();
        let value: serde_json::Value = serde_json::from_str(&persisted).unwrap();
        assert_eq!(value["confirmCloseBackgroundTab"], serde_json::json!(true));
        assert_eq!(value["warnLargePortScan"], serde_json::json!(false));
        assert_eq!(value["warnLargePingSweep"], serde_json::json!(false));
        assert_eq!(value["screenReaderMode"], serde_json::json!(true));

        // And they must reload into the typed struct with the flipped values.
        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.confirm_close_background_tab, Some(true));
        assert!(!reloaded.warn_large_port_scan);
        assert!(!reloaded.warn_large_ping_sweep);
        assert_eq!(reloaded.screen_reader_mode, Some(true));
    }

    #[test]
    fn combine_emoji_defaults_off_and_survives_save_load() {
        // #4177: the experimental "Combine emoji" toggle is opt-in. Absent means
        // off (the frontend keeps Unicode 11 widths); an opt-in must persist.
        assert!(AppSettings::default().combine_emoji.is_none());
        let legacy: AppSettings =
            serde_json::from_str(r#"{"version":"1","externalConnectionFiles":[]}"#).unwrap();
        assert!(legacy.combine_emoji.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "combineEmoji": true
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        storage.save(&settings).unwrap();

        let persisted = std::fs::read_to_string(&storage.file_path).unwrap();
        let value: serde_json::Value = serde_json::from_str(&persisted).unwrap();
        assert_eq!(value["combineEmoji"], serde_json::json!(true));
        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.combine_emoji, Some(true));
    }

    #[test]
    fn new_terminal_start_folder_defaults_unset_and_survives_save_load() {
        // #8847: unset means the frontend default ("current"); a choice of the
        // home folder must persist.
        assert!(AppSettings::default().new_terminal_start_folder.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "newTerminalStartFolder": "home"
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        storage.save(&settings).unwrap();

        let persisted = std::fs::read_to_string(&storage.file_path).unwrap();
        let value: serde_json::Value = serde_json::from_str(&persisted).unwrap();
        assert_eq!(value["newTerminalStartFolder"], serde_json::json!("home"));
        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.new_terminal_start_folder.as_deref(), Some("home"));
    }

    #[test]
    fn background_tab_output_mark_defaults_unset_and_survives_save_load() {
        // #8360: the "new output" tab mark is on unless switched off. Absent
        // means the frontend default (on); an opt-out must persist.
        assert!(AppSettings::default().background_tab_output_mark.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "backgroundTabOutputMark": false
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        storage.save(&settings).unwrap();

        let persisted = std::fs::read_to_string(&storage.file_path).unwrap();
        let value: serde_json::Value = serde_json::from_str(&persisted).unwrap();
        assert_eq!(value["backgroundTabOutputMark"], serde_json::json!(false));
        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.background_tab_output_mark, Some(false));
    }

    #[test]
    fn palette_recents_default_unset_and_survive_save_load() {
        // #6676: the command palette's "Recent" part is remembered across restarts.
        assert!(AppSettings::default().palette_recents.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "paletteRecents": ["connection:c1", "command:new-terminal"]
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        storage.save(&settings).unwrap();

        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(
            reloaded.palette_recents,
            Some(vec![
                "connection:c1".to_string(),
                "command:new-terminal".to_string()
            ])
        );
    }

    #[test]
    fn remote_desktop_command_key_defaults_unset_and_survives_save_load() {
        // #6930: what ⌘ sends to a remote desktop is remembered. Absent means
        // the frontend default (Ctrl).
        assert!(AppSettings::default().remote_desktop_command_key.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "remoteDesktopCommandKey": "meta"
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        storage.save(&settings).unwrap();

        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.remote_desktop_command_key.as_deref(), Some("meta"));
    }

    #[test]
    fn serial_device_memory_default_unset_and_survives_save_load() {
        // #6969: the last-seen USB identity of a serial port survives a restart.
        assert!(AppSettings::default().serial_device_memory.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "serialDeviceMemory": [
                { "path": "/dev/ttyUSB0", "vendorId": "0403", "productId": "6001",
                  "serialNumber": "A50285BI" },
                { "host": "agent-1", "path": "COM5", "vendorId": "10c4", "productId": "ea60" }
            ]
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        storage.save(&settings).unwrap();

        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(
            reloaded.serial_device_memory,
            Some(vec![
                RememberedSerialDevice {
                    host: None,
                    path: "/dev/ttyUSB0".to_string(),
                    vendor_id: "0403".to_string(),
                    product_id: "6001".to_string(),
                    serial_number: Some("A50285BI".to_string()),
                },
                RememberedSerialDevice {
                    host: Some("agent-1".to_string()),
                    path: "COM5".to_string(),
                    vendor_id: "10c4".to_string(),
                    product_id: "ea60".to_string(),
                    serial_number: None,
                },
            ])
        );
        let json = serde_json::to_value(&reloaded).unwrap();
        assert!(json["serialDeviceMemory"][0].get("host").is_none());
        assert!(json["serialDeviceMemory"][1].get("serialNumber").is_none());
    }

    #[test]
    fn serial_device_memory_malformed_reads_as_unset() {
        // `lenient`: a broken list must not fail the whole settings load.
        let settings: AppSettings = serde_json::from_str(
            r#"{ "version": "1", "externalConnectionFiles": [], "serialDeviceMemory": 3 }"#,
        )
        .unwrap();
        assert!(settings.serial_device_memory.is_none());
    }

    #[test]
    fn last_backup_reads_back_and_malformed_reads_as_never() {
        let settings: AppSettings = serde_json::from_str(
            r#"{ "version": "1", "lastBackup": { "time": "2026-12-20T09:30:00Z",
                 "fileName": "termihub-backup.json" } }"#,
        )
        .unwrap();
        assert_eq!(
            settings.last_backup,
            Some(LastBackup {
                time: "2026-12-20T09:30:00Z".to_string(),
                file_name: "termihub-backup.json".to_string(),
            })
        );
        // `lenient`: a broken record must not fail the whole settings load (#8577).
        let broken: AppSettings =
            serde_json::from_str(r#"{ "version": "1", "lastBackup": "yesterday" }"#).unwrap();
        assert!(broken.last_backup.is_none());
        assert!(AppSettings::default().last_backup.is_none());
    }

    #[test]
    fn network_host_order_defaults_unset_and_survives_save_load() {
        // #5067: the Network Tools host-list order is remembered across restarts.
        // Absent means the frontend default (address order).
        assert!(AppSettings::default().network_host_order.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "networkHostOrder": "response"
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        storage.save(&settings).unwrap();

        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.network_host_order.as_deref(), Some("response"));
    }

    #[test]
    fn terminal_bell_defaults_unset_and_survives_save_load() {
        // #8495: the terminal bell setting is remembered across restarts.
        // Absent means the frontend default (a visual bell).
        assert!(AppSettings::default().terminal_bell.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "terminalBell": "off"
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        storage.save(&settings).unwrap();

        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.terminal_bell.as_deref(), Some("off"));
    }

    #[test]
    fn monitoring_chip_settings_default_unset_and_survive_save_load() {
        // #5754: unset means the frontend defaults (local shells off, the
        // CPU/memory/disk/network chip set), so existing files pick them up;
        // an explicit choice round-trips verbatim.
        let defaults = AppSettings::default();
        assert!(defaults.monitor_local_shells.is_none());
        assert!(defaults.status_bar_metrics.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "monitorLocalShells": true,
            "statusBarMetrics": ["cpu", "swap"]
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        storage.save(&settings).unwrap();

        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.monitor_local_shells, Some(true));
        assert_eq!(
            reloaded.status_bar_metrics,
            Some(vec!["cpu".to_string(), "swap".to_string()])
        );

        // A malformed value falls back to the default instead of failing the load.
        let bad = r#"{"version":"1","externalConnectionFiles":[],"statusBarMetrics":"cpu"}"#;
        let lenient: AppSettings = serde_json::from_str(bad).unwrap();
        assert!(lenient.status_bar_metrics.is_none());
    }

    #[test]
    fn monitoring_threshold_interval_and_alert_settings_round_trip_clamped() {
        // #9205 / #9206 / #9209: unset means the frontend defaults; a set value
        // round-trips, and an out-of-range one is clamped instead of failing the load.
        let defaults = AppSettings::default();
        assert!(defaults.monitoring_warn_percent.is_none());
        assert!(defaults.monitoring_critical_percent.is_none());
        assert!(defaults.monitoring_interval_ms.is_none());
        assert!(defaults.monitoring_host_alerts.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "monitoringWarnPercent": 80,
            "monitoringCriticalPercent": 250,
            "monitoringIntervalMs": 10000,
            "monitoringHostAlerts": false
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        assert!(settings.extra.is_empty(), "{:?}", settings.extra);
        storage.save(&settings).unwrap();

        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.monitoring_warn_percent, Some(80));
        assert_eq!(reloaded.monitoring_critical_percent, Some(100));
        assert_eq!(reloaded.monitoring_interval_ms, Some(10000));
        assert_eq!(reloaded.monitoring_host_alerts, Some(false));

        let bad = r#"{"version":"1","externalConnectionFiles":[],"monitoringIntervalMs":"x","monitoringHostAlerts":"yes"}"#;
        let lenient: AppSettings = serde_json::from_str(bad).unwrap();
        assert!(lenient.monitoring_interval_ms.is_none());
        assert!(lenient.monitoring_host_alerts.is_none());
    }

    #[test]
    fn accessibility_settings_default_absent_and_survive_save_load() {
        // #6550: reduce-motion override, interface zoom and stronger terminal
        // contrast are absent-means-default and must persist once set.
        let settings = AppSettings::default();
        assert!(settings.reduce_motion.is_none());
        assert!(settings.interface_zoom.is_none());
        assert!(settings.stronger_terminal_contrast.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "1",
            "externalConnectionFiles": [],
            "reduceMotion": "on",
            "interfaceZoom": 1.25,
            "strongerTerminalContrast": true
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        storage.save(&settings).unwrap();
        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(reloaded.reduce_motion, Some(ReduceMotion::On));
        assert_eq!(reloaded.interface_zoom, Some(1.25));
        assert_eq!(reloaded.stronger_terminal_contrast, Some(true));

        // An unknown reduce-motion value falls back to the default.
        let bad = r#"{"version":"1","externalConnectionFiles":[],"reduceMotion":"sometimes"}"#;
        let lenient: AppSettings = serde_json::from_str(bad).unwrap();
        assert!(lenient.reduce_motion.is_none());
    }

    #[test]
    fn close_tab_settings_default_absent_and_survive_save_load() {
        // #6751: the clean-exit tab action and the "running" close-confirm
        // choice are absent-means-default and must persist once set.
        let settings = AppSettings::default();
        assert!(settings.shell_exit_tab_action.is_none());

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let incoming = r#"{
            "version": "3",
            "externalConnectionFiles": [],
            "shellExitTabAction": "keep",
            "closeLiveSessionConfirm": "running"
        }"#;
        let settings: AppSettings = serde_json::from_str(incoming).unwrap();
        storage.save(&settings).unwrap();
        let reloaded = storage.load_with_recovery().unwrap().data;
        assert_eq!(
            reloaded.shell_exit_tab_action,
            Some(ShellExitTabAction::Keep)
        );
        assert_eq!(
            reloaded.close_live_session_confirm,
            Some(CloseLiveSessionConfirm::Running)
        );

        // An unknown value falls back to the default instead of failing the load.
        let bad = r#"{"version":"3","externalConnectionFiles":[],"shellExitTabAction":"maybe"}"#;
        let lenient: AppSettings = serde_json::from_str(bad).unwrap();
        assert!(lenient.shell_exit_tab_action.is_none());
    }

    #[test]
    fn dropped_frontend_keys_defaults() {
        // The two warn opt-outs default on (true); the background-tab confirm
        // and the screen-reader toggle are absent-means-off Options (frontend
        // default false, #10158).
        let settings = AppSettings::default();
        assert!(settings.confirm_close_background_tab.is_none());
        assert!(settings.warn_large_port_scan);
        assert!(settings.warn_large_ping_sweep);
        assert!(settings.screen_reader_mode.is_none());

        // A legacy file without any of the keys loads with those same defaults.
        let json = r#"{"version":"1","externalConnectionFiles":[]}"#;
        let legacy: AppSettings = serde_json::from_str(json).unwrap();
        assert!(legacy.confirm_close_background_tab.is_none());
        assert!(legacy.warn_large_port_scan);
        assert!(legacy.warn_large_ping_sweep);
        assert!(legacy.screen_reader_mode.is_none());
    }

    #[test]
    fn app_settings_flatten_preserves_unknown_frontend_field() {
        // #2311: a field the backend does not model must round-trip through the
        // `#[serde(flatten)] extra` catch-all instead of being silently dropped
        // on save — the exact failure mode of #2261/#2309. Without the catch-all
        // this assertion fails, which is what makes it a guard.
        let json = serde_json::json!({
            "version": "1",
            "externalConnectionFiles": [],
            "theme": "dark",
            "someFutureSetting": { "a": 1, "b": [true, false] },
            "anotherNewToggle": true,
        });

        let settings: AppSettings = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(
            settings.extra.get("someFutureSetting"),
            json.get("someFutureSetting"),
            "unknown key was not captured by the flatten catch-all",
        );

        let round_tripped = serde_json::to_value(&settings).unwrap();
        assert_eq!(
            round_tripped.get("someFutureSetting"),
            json.get("someFutureSetting")
        );
        assert_eq!(
            round_tripped.get("anotherNewToggle"),
            json.get("anotherNewToggle")
        );
        // A modelled field still deserializes correctly alongside the catch-all.
        assert_eq!(settings.theme.as_deref(), Some("dark"));
    }

    #[test]
    fn app_settings_empty_extra_keeps_serialized_output_clean() {
        // An empty catch-all must not leak an `extra` key into the JSON.
        let settings = AppSettings::default();
        let json = serde_json::to_value(&settings).unwrap();
        assert!(json.get("extra").is_none(), "flatten leaked an `extra` key");
    }
}
