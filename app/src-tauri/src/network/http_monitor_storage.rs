//! Persistent storage for HTTP monitor configurations.
//!
//! Only the monitor **configs** (url, interval, method, expected status,
//! timeout, id) are persisted — never runtime state (last result, running
//! flag). On the next launch [`NetworkManager::init`](super::NetworkManager)
//! reloads these configs and auto-starts a poll loop for each, so a configured
//! monitor survives an app restart instead of silently disappearing.
//!
//! Mirrors the Wake-on-LAN persistence in [`super::wol_storage`].

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::http_monitor::HttpMonitorConfig;
use crate::connection::recovery::RecoveryResult;
use crate::utils::fs::write_atomic;
use crate::utils::migrate::{
    guard_not_newer, load_store_with_recovery, read_unknown_fields, salvage_list_store, Salvage,
    VersionedStore,
};
use termihub_core::util::list_folders::{self, ListFolder};

const HTTP_MONITORS_FILE: &str = "http-monitors.json";

/// On-disk shape of `http-monitors.json` (also read by the unified backup).
#[derive(Serialize, Deserialize)]
pub(crate) struct HttpMonitorsFile {
    /// Schema version. Files written before versioning have none and are read
    /// as v1.
    #[serde(default = "current_version")]
    pub(crate) version: String,
    pub(crate) monitors: Vec<HttpMonitorConfig>,
    /// The Monitors folders (#9935), in sibling order; each monitor names its
    /// own in `folderId`. A file from before folders has none, and every
    /// monitor of it is at the top level.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) folders: Vec<ListFolder>,
    /// Unknown top-level fields, carried through a save verbatim.
    #[serde(flatten, default)]
    pub(crate) extra: Map<String, Value>,
}

fn current_version() -> String {
    <HttpMonitorsFile as VersionedStore>::CURRENT_VERSION.to_string()
}

impl Default for HttpMonitorsFile {
    fn default() -> Self {
        Self {
            version: current_version(),
            monitors: Vec::new(),
            folders: Vec::new(),
            extra: Map::new(),
        }
    }
}

impl VersionedStore for HttpMonitorsFile {
    const STORE_NAME: &'static str = HTTP_MONITORS_FILE;
    /// Bump together with a `migrate` step if the shape ever changes; the
    /// unified backup takes the version from here.
    const CURRENT_VERSION: u32 = 1;

    fn salvage(value: serde_json::Value, file_name: &str) -> Salvage<Self> {
        salvage_list_store::<Self, HttpMonitorConfig>(value, file_name, "monitors")
    }
}

/// Resolve the path to the HTTP monitors file.
fn monitors_path(config_dir: &Path) -> PathBuf {
    config_dir.join(HTTP_MONITORS_FILE)
}

/// Load saved HTTP monitor configs with recovery: a missing file is an empty
/// list, a newer file is left untouched (empty list + warning), and a corrupt
/// file is backed up and salvaged per monitor (or reset when even that fails).
pub fn load_http_monitors_with_recovery(
    config_dir: &Path,
) -> Result<RecoveryResult<Vec<HttpMonitorConfig>>> {
    let result = load_store_with_recovery::<HttpMonitorsFile>(
        &monitors_path(config_dir),
        HTTP_MONITORS_FILE,
    )?;
    Ok(RecoveryResult {
        data: result.data.monitors,
        warnings: result.warnings,
    })
}

/// Load saved HTTP monitor configs, logging (not returning) any recovery
/// warnings. The app reads them with their folders
/// ([`load_http_monitor_store`]); the tests read the list alone.
#[cfg(test)]
pub fn load_http_monitors(config_dir: &Path) -> Result<Vec<HttpMonitorConfig>> {
    let result = load_http_monitors_with_recovery(config_dir)?;
    for w in &result.warnings {
        tracing::warn!("{}: {}", w.file_name, w.message);
    }
    Ok(result.data)
}

/// The monitors and their folders as stored (#9935).
#[derive(Debug, Default, Clone)]
pub struct HttpMonitorStore {
    pub monitors: Vec<HttpMonitorConfig>,
    pub folders: Vec<ListFolder>,
}

/// Load the monitors with their folders (#9935), logging (not returning) any
/// recovery warnings. Whatever a hand-edited file holds, the folders hold
/// together and a monitor whose folder is gone is at the top level.
pub fn load_http_monitor_store(config_dir: &Path) -> Result<HttpMonitorStore> {
    let result = load_store_with_recovery::<HttpMonitorsFile>(
        &monitors_path(config_dir),
        HTTP_MONITORS_FILE,
    )?;
    for w in &result.warnings {
        tracing::warn!("{}: {}", w.file_name, w.message);
    }
    let HttpMonitorsFile {
        mut monitors,
        mut folders,
        ..
    } = result.data;
    list_folders::repair_loaded(&mut folders, &mut monitors);
    Ok(HttpMonitorStore { monitors, folders })
}

/// Persist the current HTTP monitor config list to disk, keeping the stored
/// folders (#9935).
///
/// Refuses to overwrite a file written by a newer schema (the version is
/// re-read from disk here, so this holds across restarts), stamps the current
/// version, and carries the file's unknown top-level fields forward.
pub fn save_http_monitors(config_dir: &Path, monitors: &[HttpMonitorConfig]) -> Result<()> {
    let mut extra = read_unknown_fields(&monitors_path(config_dir), &["version", "monitors"]);
    let folders = extra
        .remove("folders")
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default();
    write_store(config_dir, monitors, folders, extra)
}

/// Persist the monitors and their folders (#9935), as [`save_http_monitors`].
pub fn save_http_monitor_store(config_dir: &Path, store: &HttpMonitorStore) -> Result<()> {
    let extra = read_unknown_fields(
        &monitors_path(config_dir),
        &["version", "monitors", "folders"],
    );
    write_store(config_dir, &store.monitors, store.folders.clone(), extra)
}

fn write_store(
    config_dir: &Path,
    monitors: &[HttpMonitorConfig],
    folders: Vec<ListFolder>,
    extra: Map<String, Value>,
) -> Result<()> {
    let path = monitors_path(config_dir);
    guard_not_newer(
        &path,
        HttpMonitorsFile::STORE_NAME,
        <HttpMonitorsFile as VersionedStore>::CURRENT_VERSION,
    )?;
    let file = HttpMonitorsFile {
        version: current_version(),
        monitors: monitors.to_vec(),
        folders,
        extra,
    };
    let content = serde_json::to_string_pretty(&file).context("serialising HTTP monitors")?;
    write_atomic(&path, &content).with_context(|| format!("writing {}", path.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn make_config(url: &str) -> HttpMonitorConfig {
        HttpMonitorConfig::new(url.to_string(), 30_000, "GET".into(), 200, 5_000)
    }

    fn folder(id: &str, name: &str, parent: Option<&str>) -> ListFolder {
        ListFolder {
            id: id.into(),
            name: name.into(),
            parent_id: parent.map(str::to_string),
            is_expanded: true,
            extra: Map::new(),
        }
    }

    /// #9935: a file from before folders loads with none, every monitor at
    /// the top level, and saves without a `folders` key.
    #[test]
    fn a_file_from_before_folders_loads_every_monitor_at_the_top() {
        let dir = TempDir::new().unwrap();
        let legacy = serde_json::json!({
            "version": "1",
            "monitors": [config_json("https://a.example.com"), config_json("https://b.example.com")]
        });
        std::fs::write(monitors_path(dir.path()), legacy.to_string()).unwrap();

        let store = load_http_monitor_store(dir.path()).unwrap();
        assert!(store.folders.is_empty());
        assert_eq!(store.monitors.len(), 2);
        assert!(store.monitors.iter().all(|m| m.folder_id.is_none()));

        save_http_monitor_store(dir.path(), &store).unwrap();
        let raw: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(monitors_path(dir.path())).unwrap())
                .unwrap();
        assert!(raw.get("folders").is_none(), "{raw}");
        assert!(raw["monitors"][0].get("folderId").is_none(), "{raw}");
    }

    /// #9935: the folders and each monitor's folder round-trip.
    #[test]
    fn folders_round_trip_with_each_monitors_folder() {
        let dir = TempDir::new().unwrap();
        let mut a = make_config("https://a.example.com");
        a.folder_id = Some("prod".into());
        let b = make_config("https://b.example.com");
        let store = HttpMonitorStore {
            monitors: vec![a.clone(), b.clone()],
            folders: vec![
                folder("prod", "Prod", None),
                folder("eu", "EU", Some("prod")),
            ],
        };
        save_http_monitor_store(dir.path(), &store).unwrap();

        let back = load_http_monitor_store(dir.path()).unwrap();
        assert_eq!(back.folders, store.folders);
        assert_eq!(back.monitors[0].folder_id.as_deref(), Some("prod"));
        assert_eq!(back.monitors[1].folder_id, None);
    }

    /// #9935: a save of the monitors alone (add, edit, delete, reorder)
    /// keeps the stored folders.
    #[test]
    fn saving_the_monitors_keeps_the_folders() {
        let dir = TempDir::new().unwrap();
        let mut a = make_config("https://a.example.com");
        a.folder_id = Some("prod".into());
        save_http_monitor_store(
            dir.path(),
            &HttpMonitorStore {
                monitors: vec![a.clone()],
                folders: vec![folder("prod", "Prod", None)],
            },
        )
        .unwrap();

        save_http_monitors(dir.path(), &[a, make_config("https://b.example.com")]).unwrap();

        let back = load_http_monitor_store(dir.path()).unwrap();
        assert_eq!(back.folders, vec![folder("prod", "Prod", None)]);
        assert_eq!(back.monitors.len(), 2);
        assert_eq!(back.monitors[0].folder_id.as_deref(), Some("prod"));
    }

    /// #9935: a monitor whose folder is gone (a hand-edited file) loads at
    /// the top level, so it never hides.
    #[test]
    fn a_monitor_in_a_missing_folder_loads_at_the_top() {
        let dir = TempDir::new().unwrap();
        let mut a = make_config("https://a.example.com");
        a.folder_id = Some("gone".into());
        save_http_monitor_store(
            dir.path(),
            &HttpMonitorStore {
                monitors: vec![a],
                folders: vec![folder("prod", "Prod", None)],
            },
        )
        .unwrap();

        let back = load_http_monitor_store(dir.path()).unwrap();
        assert_eq!(back.monitors[0].folder_id, None);
    }

    #[test]
    fn roundtrip_empty() {
        let dir = TempDir::new().unwrap();
        let monitors = load_http_monitors(dir.path()).unwrap();
        assert!(monitors.is_empty());
    }

    #[test]
    fn roundtrip_with_monitors() {
        let dir = TempDir::new().unwrap();
        let original = vec![
            make_config("https://a.example.com"),
            make_config("https://b.example.com"),
        ];
        save_http_monitors(dir.path(), &original).unwrap();
        let loaded = load_http_monitors(dir.path()).unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].url, "https://a.example.com");
        assert_eq!(loaded[1].url, "https://b.example.com");
        // IDs must survive the round-trip so reloaded monitors keep identity.
        assert_eq!(loaded[0].id, original[0].id);
        assert_eq!(loaded[1].id, original[1].id);
    }

    #[test]
    fn roundtrip_preserves_all_config_fields() {
        let dir = TempDir::new().unwrap();
        let cfg = HttpMonitorConfig::new(
            "https://api.example.com/health".into(),
            15_000,
            "HEAD".into(),
            204,
            8_000,
        );
        save_http_monitors(dir.path(), std::slice::from_ref(&cfg)).unwrap();
        let loaded = load_http_monitors(dir.path()).unwrap();
        assert_eq!(loaded.len(), 1);
        let got = &loaded[0];
        assert_eq!(got.id, cfg.id);
        assert_eq!(got.url, "https://api.example.com/health");
        assert_eq!(got.interval_ms, 15_000);
        assert_eq!(got.method, "HEAD");
        assert_eq!(got.expected_status, 204);
        assert_eq!(got.timeout_ms, 8_000);
    }

    /// Regression (#2320): a save that cannot durably complete must fail
    /// **without** clobbering the previously-saved monitors. The old
    /// truncate-in-place `fs::write` would succeed by overwriting the existing
    /// file, so this fails red on it; the atomic temp+rename write cannot create
    /// its temp file in a read-only directory and therefore leaves the prior
    /// `http-monitors.json` untouched.
    #[cfg(unix)]
    #[test]
    fn failed_save_preserves_previous_monitors() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new().unwrap();
        save_http_monitors(dir.path(), &[make_config("https://original.example.com")]).unwrap();
        let path = monitors_path(dir.path());
        let before = std::fs::read_to_string(&path).unwrap();

        let restore = std::fs::metadata(dir.path()).unwrap().permissions();
        let mut ro = restore.clone();
        ro.set_mode(0o500);
        std::fs::set_permissions(dir.path(), ro).unwrap();

        // A privileged/root process can create files regardless of mode — skip.
        let probe = dir.path().join(".probe");
        if std::fs::write(&probe, b"x").is_ok() {
            let _ = std::fs::remove_file(&probe);
            std::fs::set_permissions(dir.path(), restore).unwrap();
            return;
        }

        let result = save_http_monitors(
            dir.path(),
            &[make_config("https://replacement.example.com")],
        );
        std::fs::set_permissions(dir.path(), restore).unwrap();

        assert!(
            result.is_err(),
            "a save that cannot durably complete must report an error"
        );
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            before,
            "a failed save must leave the previous monitors fully intact"
        );
    }

    #[test]
    fn overwrite_updates_list() {
        let dir = TempDir::new().unwrap();
        save_http_monitors(dir.path(), &[make_config("https://old.example.com")]).unwrap();
        save_http_monitors(
            dir.path(),
            &[
                make_config("https://new.example.com"),
                make_config("https://extra.example.com"),
            ],
        )
        .unwrap();
        let loaded = load_http_monitors(dir.path()).unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].url, "https://new.example.com");
    }

    // ── Schema versioning + downgrade safety (#3946, part of #2744) ────────

    fn config_json(url: &str) -> serde_json::Value {
        serde_json::to_value(make_config(url)).unwrap()
    }

    /// A file written by a newer schema must never be overwritten by this build.
    #[test]
    fn save_refuses_to_overwrite_newer_file() {
        let dir = TempDir::new().unwrap();
        let path = monitors_path(dir.path());
        let newer = serde_json::json!({
            "version": "99",
            "monitors": [config_json("https://future.example.com")],
            "fromTheFuture": true,
        })
        .to_string();
        std::fs::write(&path, &newer).unwrap();

        let result = save_http_monitors(dir.path(), &[make_config("https://mine.example.com")]);
        assert!(result.is_err(), "saving over a newer file must be refused");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
    }

    /// A newer file is not interpreted by this build, and loading it leaves it
    /// untouched (no backup, no rewrite).
    #[test]
    fn load_leaves_newer_file_intact() {
        let dir = TempDir::new().unwrap();
        let path = monitors_path(dir.path());
        let newer = r#"{"version": "99", "monitors": "a new shape"}"#;
        std::fs::write(&path, newer).unwrap();

        let result = load_http_monitors_with_recovery(dir.path()).unwrap();
        assert!(result.data.is_empty());
        assert_eq!(result.warnings.len(), 1);
        assert_eq!(
            result.warnings[0].kind,
            crate::connection::recovery::RecoveryWarningKind::NewerVersion
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
        assert!(!path.with_extension("json.bak").exists());
    }

    /// One corrupt monitor must not cost the user every other saved monitor.
    #[test]
    fn corrupt_entry_is_dropped_and_rest_survive() {
        let dir = TempDir::new().unwrap();
        let path = monitors_path(dir.path());
        let raw = serde_json::json!({
            "monitors": [config_json("https://good.example.com"), {"id": "broken"}],
        })
        .to_string();
        std::fs::write(&path, &raw).unwrap();

        let loaded = load_http_monitors(dir.path()).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].url, "https://good.example.com");
        let backup = path.with_extension("json.bak");
        assert_eq!(std::fs::read_to_string(backup).unwrap(), raw);
    }

    /// An unparseable file is backed up before it is reset.
    #[test]
    fn unparseable_file_is_backed_up_and_reset() {
        let dir = TempDir::new().unwrap();
        let path = monitors_path(dir.path());
        std::fs::write(&path, "not json {").unwrap();

        let result = load_http_monitors_with_recovery(dir.path()).unwrap();
        assert!(result.data.is_empty());
        assert_eq!(result.warnings.len(), 1);
        let backup = path.with_extension("json.bak");
        assert_eq!(std::fs::read_to_string(backup).unwrap(), "not json {");
    }

    /// A save stamps the schema version and keeps top-level fields this build
    /// does not know (written by a newer same-schema build).
    #[test]
    fn save_stamps_version_and_preserves_unknown_fields() {
        let dir = TempDir::new().unwrap();
        let path = monitors_path(dir.path());
        let raw = serde_json::json!({
            "monitors": [config_json("https://a.example.com")],
            "futureSetting": {"nested": [1, 2]},
        })
        .to_string();
        std::fs::write(&path, raw).unwrap();

        let monitors = load_http_monitors(dir.path()).unwrap();
        save_http_monitors(dir.path(), &monitors).unwrap();

        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["version"], "1");
        assert_eq!(
            saved["futureSetting"],
            serde_json::json!({"nested": [1, 2]})
        );
        assert_eq!(saved["monitors"].as_array().unwrap().len(), 1);
    }

    /// A pre-versioning (legacy) file has no `version` and loads as v1.
    #[test]
    fn legacy_unversioned_file_loads_as_v1() {
        let dir = TempDir::new().unwrap();
        let path = monitors_path(dir.path());
        let raw = serde_json::json!({
            "monitors": [config_json("https://a.example.com"), config_json("https://b.example.com")],
        });
        std::fs::write(&path, raw.to_string()).unwrap();

        let result = load_http_monitors_with_recovery(dir.path()).unwrap();
        assert!(result.warnings.is_empty());
        assert_eq!(result.data.len(), 2);
    }

    // ── Unknown per-entry fields (#3951, part of #2744) ────────────────────

    fn saved_monitors(dir: &Path) -> Vec<serde_json::Value> {
        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(monitors_path(dir)).unwrap()).unwrap();
        saved["monitors"].as_array().unwrap().clone()
    }

    /// Fields a newer build wrote into a single monitor survive an older
    /// build's load → save.
    #[test]
    fn unknown_monitor_fields_survive_load_save_round_trip() {
        let dir = TempDir::new().unwrap();
        let mut entry = config_json("https://a.example.com");
        entry["futureField"] = serde_json::json!({"nested": [1, 2]});
        let raw = serde_json::json!({
            "version": "1",
            "monitors": [entry, config_json("https://b.example.com")],
        });
        std::fs::write(monitors_path(dir.path()), raw.to_string()).unwrap();

        let monitors = load_http_monitors(dir.path()).unwrap();
        save_http_monitors(dir.path(), &monitors).unwrap();

        let saved = saved_monitors(dir.path());
        assert_eq!(saved.len(), 2);
        assert_eq!(
            saved[0]["futureField"],
            serde_json::json!({"nested": [1, 2]})
        );
        assert!(saved[1].get("futureField").is_none());
    }

    /// Granular salvage keeps the surviving monitors' unknown fields.
    #[test]
    fn salvage_keeps_unknown_monitor_fields() {
        let dir = TempDir::new().unwrap();
        let mut entry = config_json("https://good.example.com");
        entry["futureField"] = serde_json::json!(7);
        let raw = serde_json::json!({"monitors": [entry, {"id": "broken"}]});
        std::fs::write(monitors_path(dir.path()), raw.to_string()).unwrap();

        let monitors = load_http_monitors(dir.path()).unwrap();
        assert_eq!(monitors.len(), 1);
        save_http_monitors(dir.path(), &monitors).unwrap();
        assert_eq!(saved_monitors(dir.path())[0]["futureField"], 7);
    }
}
