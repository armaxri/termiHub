//! "Export diagnostics" bundle (OBS-010).
//!
//! Builds a zip the user can attach to a bug report: the recent application log
//! files, the local crash reports, and a version/platform summary — every text
//! run through the shared [`Redactor`] before it is written. The export command
//! may append crash reports pulled from connected remote agents
//! ([`super::agent_crash_reports`], #3574) as text entries, redacted the same way. The bundle is only
//! ever written to a destination the user picked in a save dialog; nothing is
//! uploaded anywhere.
//!
//! The file list is computed by [`plan_bundle`] so the UI can show exactly what
//! will be included *before* anything is written ([`BundleEntryInfo`]).
//!
//! Deliberately **excluded**: session transcripts (`logs/sessions/`), terminal
//! scrollback, connection/workspace configs, the credential store, and anything
//! else outside the two sources above.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Serialize;
use termihub_core::diagnostics::crash_report::{self, format_utc};
use termihub_core::diagnostics::redact::Redactor;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use super::file_log;

/// Where one bundle entry's content comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BundleSource {
    /// A file on disk, redacted when written.
    File(PathBuf),
    /// Generated text, redacted when written.
    Text(String),
}

/// One file in the bundle, as shown in the preview.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "DiagnosticsBundleEntry"))]
#[serde(rename_all = "camelCase")]
pub struct BundleEntryInfo {
    /// Path inside the zip, e.g. `logs/termihub.log`.
    pub name: String,
    /// Size of the source before redaction, in bytes.
    #[cfg_attr(test, ts(type = "number"))]
    pub size: u64,
    /// Short human description.
    pub description: String,
}

/// A planned bundle entry: what to show and where the bytes come from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BundleEntry {
    /// Preview metadata.
    pub info: BundleEntryInfo,
    /// Content source.
    pub source: BundleSource,
}

/// Build-time facts for `system-info.txt`.
#[derive(Debug, Clone)]
pub struct BuildInfo {
    /// App version.
    pub version: String,
    /// Git commit the binary was built from.
    pub git_hash: String,
    /// Git branch the binary was built from.
    pub build_branch: String,
    /// Commit time of the build's git commit (RFC 3339 UTC), or `None` when
    /// unknown; the line is then left out of `system-info.txt`.
    pub build_commit_time: Option<String>,
}

impl BuildInfo {
    /// The running binary's build info.
    pub fn current() -> Self {
        Self {
            version: env!("CARGO_PKG_VERSION").to_string(),
            git_hash: env!("GIT_HASH").to_string(),
            build_branch: env!("TERMIHUB_BUILD_BRANCH").to_string(),
            build_commit_time: crate::commands::update::normalize_build_commit_time(env!(
                "TERMIHUB_BUILD_COMMIT_TIME"
            )),
        }
    }
}

const README: &str = "termiHub diagnostics bundle\n\
===========================\n\
\n\
Created locally at your request. termiHub never sends diagnostics anywhere;\n\
share this file only if you choose to (e.g. attach it to a bug report).\n\
\n\
Contents:\n\
  system-info.txt   app version, build and platform\n\
  logs/             the recent termiHub application log files\n\
  crash-reports/    local crash reports, if termiHub has crashed\n\
  agents/           crash reports of connected remote agents you chose to add\n\
\n\
Every file was redacted before it was written: passwords, tokens, keys and\n\
other credential-shaped values, host names, IP addresses, usernames and home\n\
directory paths are masked. Terminal session content, session transcripts,\n\
connection settings and the credential store are never included.\n";

/// Compute the bundle's contents from the app log directory.
pub fn plan_bundle(log_dir: Option<&Path>, build: &BuildInfo, now: SystemTime) -> Vec<BundleEntry> {
    let system_info = render_system_info(build, now);
    let mut entries = vec![
        text_entry(
            "README.txt",
            "What this bundle contains",
            README.to_string(),
        ),
        text_entry(
            "system-info.txt",
            "App version, build and platform",
            system_info,
        ),
    ];
    let Some(log_dir) = log_dir else {
        return entries;
    };
    for path in file_log::existing_log_files_in(log_dir) {
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            entries.push(file_entry(
                format!("logs/{name}"),
                "Application log",
                path.clone(),
            ));
        }
    }
    let crash_dir = crash_report::crash_dir_in(log_dir);
    for report in crash_report::list_reports(&crash_dir) {
        entries.push(file_entry(
            format!("{}/{}", crash_report::CRASH_DIR_NAME, report.name),
            "Crash report",
            report.path,
        ));
    }
    entries
}

fn text_entry(name: &str, description: &str, text: String) -> BundleEntry {
    BundleEntry {
        info: BundleEntryInfo {
            name: name.to_string(),
            size: text.len() as u64,
            description: description.to_string(),
        },
        source: BundleSource::Text(text),
    }
}

fn file_entry(name: String, description: &str, path: PathBuf) -> BundleEntry {
    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    BundleEntry {
        info: BundleEntryInfo {
            name,
            size,
            description: description.to_string(),
        },
        source: BundleSource::File(path),
    }
}

fn render_system_info(build: &BuildInfo, now: SystemTime) -> String {
    let build_date = build
        .build_commit_time
        .as_deref()
        .map(|t| format!("build date:    {t} (commit time)\n"))
        .unwrap_or_default();
    format!(
        "termiHub system info\n\
         ====================\n\
         version:       {}\n\
         build commit:  {}\n\
         {}\
         build branch:  {}\n\
         os:            {}\n\
         os family:     {}\n\
         arch:          {}\n\
         exported at:   {}\n",
        build.version,
        build.git_hash,
        build_date,
        build.build_branch,
        std::env::consts::OS,
        std::env::consts::FAMILY,
        std::env::consts::ARCH,
        format_utc(now),
    )
}

/// Write the planned entries into a zip at `dest`, redacting every text.
///
/// Written to a sibling temp file first and renamed into place, so a failure
/// part-way never leaves a truncated bundle at the user's chosen path. A source
/// file that vanished since planning (e.g. rotated away) is skipped.
pub fn write_bundle(
    dest: &Path,
    entries: &[BundleEntry],
    redactor: &Redactor,
) -> io::Result<usize> {
    let tmp = dest.with_extension("zip.partial");
    let result = write_zip(&tmp, entries, redactor);
    match result {
        Ok(count) => {
            fs::rename(&tmp, dest)?;
            Ok(count)
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// The redacted text `entry` holds in the zip: exactly what [`write_bundle`]
/// writes for it. `None` when its source file vanished since planning (it is
/// then skipped).
pub fn redacted_entry_text(entry: &BundleEntry, redactor: &Redactor) -> io::Result<Option<String>> {
    let text = match &entry.source {
        BundleSource::Text(t) => t.clone(),
        BundleSource::File(p) => match fs::read(p) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        },
    };
    Ok(Some(redactor.redact(&text)))
}

/// The redacted text of the planned entry called `name` (its path inside the
/// zip), for the export dialog's preview (#7020). Only a name the plan lists
/// can be read, so the preview never opens any other file.
pub fn preview_entry(
    entries: &[BundleEntry],
    name: &str,
    redactor: &Redactor,
) -> Result<String, String> {
    let entry = entries
        .iter()
        .find(|e| e.info.name == name)
        .ok_or_else(|| format!("{name} is not part of the diagnostics bundle"))?;
    redacted_entry_text(entry, redactor)
        .map_err(|e| format!("could not read {name}: {e}"))?
        .ok_or_else(|| format!("{name} no longer exists"))
}

fn write_zip(path: &Path, entries: &[BundleEntry], redactor: &Redactor) -> io::Result<usize> {
    let mut zip = ZipWriter::new(File::create(path)?);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut written = 0;
    for entry in entries {
        let Some(text) = redacted_entry_text(entry, redactor)? else {
            continue;
        };
        zip.start_file(entry.info.name.as_str(), options)
            .map_err(io::Error::other)?;
        zip.write_all(text.as_bytes())?;
        written += 1;
    }
    zip.finish().map_err(io::Error::other)?;
    Ok(written)
}

#[cfg(test)]
#[path = "diagnostics_bundle_tests.rs"]
mod tests;
