use std::fs;
use std::io::Read;

use termihub_core::diagnostics::crash_report::CRASH_DIR_NAME;
use termihub_core::diagnostics::redact::RedactionContext;

use super::*;

fn build() -> BuildInfo {
    BuildInfo {
        version: "9.9.9".into(),
        git_hash: "abc1234".into(),
        build_branch: "develop".into(),
        build_commit_time: Some("2026-11-13T09:42:07Z".into()),
    }
}

fn redactor() -> Redactor {
    Redactor::new(RedactionContext {
        home_dirs: vec!["/Users/alice".into()],
        usernames: vec!["alice".into()],
        hostnames: vec!["alice-mbp".into()],
    })
}

/// A log dir with two log generations, a crash report, a session transcript
/// and an unrelated file.
fn populated_log_dir() -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    fs::write(
        dir.join("termihub.log"),
        "INFO connect alice@alice-mbp password=hunter2 to 10.0.0.5\n",
    )
    .unwrap();
    fs::write(dir.join("termihub.1.log"), "INFO older run\n").unwrap();
    fs::create_dir_all(dir.join(CRASH_DIR_NAME)).unwrap();
    fs::write(
        dir.join(CRASH_DIR_NAME)
            .join("crash-20260101T000000Z-1.txt"),
        "panic at /Users/alice/x.rs",
    )
    .unwrap();
    fs::create_dir_all(dir.join("sessions")).unwrap();
    fs::write(
        dir.join("sessions").join("ssh-session.log"),
        "$ secret output",
    )
    .unwrap();
    fs::write(dir.join("unrelated.txt"), "nope").unwrap();
    tmp
}

fn names(entries: &[BundleEntry]) -> Vec<String> {
    entries.iter().map(|e| e.info.name.clone()).collect()
}

fn read_zip(path: &Path) -> Vec<(String, String)> {
    let mut archive = zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
    (0..archive.len())
        .map(|i| {
            let mut f = archive.by_index(i).unwrap();
            let mut text = String::new();
            f.read_to_string(&mut text).unwrap();
            (f.name().unwrap().into_owned(), text)
        })
        .collect()
}

#[test]
fn plan_lists_readme_system_info_logs_and_crash_reports_only() {
    let tmp = populated_log_dir();
    let entries = plan_bundle(Some(tmp.path()), &build(), SystemTime::now());
    assert_eq!(
        names(&entries),
        vec![
            "README.txt",
            "system-info.txt",
            "logs/termihub.log",
            "logs/termihub.1.log",
            "crash-reports/crash-20260101T000000Z-1.txt",
        ]
    );
    assert!(entries.iter().all(|e| e.info.size > 0));
}

#[test]
fn plan_includes_every_per_process_log_file_of_the_family() {
    // #4319: logs are written per process (`termihub-<role>-<pid>.log`, with
    // their own archives). Export Diagnostics must pick all of them up, after
    // the main `termihub.log` family, and still skip unrelated `.log` files.
    let tmp = populated_log_dir();
    let dir = tmp.path();
    fs::write(dir.join("termihub-helper-4242.log"), "INFO helper\n").unwrap();
    fs::write(dir.join("termihub-helper-4242.1.log"), "INFO helper old\n").unwrap();
    fs::write(dir.join("termihubby.log"), "not ours").unwrap();
    fs::write(dir.join("other-app.log"), "not ours").unwrap();

    let entries = plan_bundle(Some(dir), &build(), SystemTime::now());

    let logs: Vec<String> = names(&entries)
        .into_iter()
        .filter(|n| n.starts_with("logs/"))
        .collect();
    assert_eq!(
        logs,
        vec![
            "logs/termihub.log",
            "logs/termihub.1.log",
            "logs/termihub-helper-4242.log",
            "logs/termihub-helper-4242.1.log",
        ]
    );
}

#[test]
fn plan_never_includes_session_transcripts() {
    let tmp = populated_log_dir();
    let entries = plan_bundle(Some(tmp.path()), &build(), SystemTime::now());
    assert!(!names(&entries).iter().any(|n| n.contains("session")));
}

#[test]
fn plan_without_a_log_dir_still_has_system_info() {
    let entries = plan_bundle(None, &build(), SystemTime::now());
    assert_eq!(names(&entries), vec!["README.txt", "system-info.txt"]);
}

#[test]
fn system_info_carries_version_build_and_platform() {
    let entries = plan_bundle(None, &build(), SystemTime::now());
    let BundleSource::Text(info) = &entries[1].source else {
        panic!("system-info is generated text");
    };
    assert!(info.contains("9.9.9"));
    assert!(info.contains("abc1234"));
    assert!(info.contains(std::env::consts::OS));
    assert!(info.contains(std::env::consts::ARCH));
}

#[test]
fn system_info_carries_the_build_date() {
    let entries = plan_bundle(None, &build(), SystemTime::now());
    let BundleSource::Text(info) = &entries[1].source else {
        panic!("system-info is generated text");
    };
    assert!(info.contains("build date:    2026-11-13T09:42:07Z (commit time)\n"));
}

#[test]
fn system_info_omits_an_unknown_build_date() {
    let unknown = BuildInfo {
        build_commit_time: None,
        ..build()
    };
    let entries = plan_bundle(None, &unknown, SystemTime::now());
    let BundleSource::Text(info) = &entries[1].source else {
        panic!("system-info is generated text");
    };
    assert!(!info.contains("build date"));
    assert!(info.contains("build commit:  abc1234\nbuild branch:  develop\n"));
}

#[test]
fn the_build_date_survives_redaction() {
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("diag.zip");
    let entries = plan_bundle(None, &build(), SystemTime::now());
    write_bundle(&dest, &entries, &redactor()).unwrap();
    let files = read_zip(&dest);
    let (_, info) = files.iter().find(|(n, _)| n == "system-info.txt").unwrap();
    assert!(info.contains("2026-11-13T09:42:07Z"), "{info}");
}

#[test]
fn written_bundle_matches_the_plan_and_is_redacted() {
    let tmp = populated_log_dir();
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("diag.zip");
    let entries = plan_bundle(Some(tmp.path()), &build(), SystemTime::now());

    let count = write_bundle(&dest, &entries, &redactor()).unwrap();

    assert_eq!(count, entries.len());
    let files = read_zip(&dest);
    let zipped: Vec<String> = files.iter().map(|(n, _)| n.clone()).collect();
    assert_eq!(zipped, names(&entries));
    let all: String = files.iter().map(|(_, t)| t.as_str()).collect();
    for leak in ["alice", "hunter2", "10.0.0.5", "secret output"] {
        assert!(!all.contains(leak), "{leak} leaked into the bundle");
    }
    assert!(all.contains("older run"));
    // No partial file is left behind.
    assert!(!out.path().join("diag.zip.partial").exists());
}

#[test]
fn a_vanished_source_file_is_skipped() {
    let tmp = populated_log_dir();
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("diag.zip");
    let entries = plan_bundle(Some(tmp.path()), &build(), SystemTime::now());
    fs::remove_file(tmp.path().join("termihub.1.log")).unwrap();

    let count = write_bundle(&dest, &entries, &redactor()).unwrap();

    assert_eq!(count, entries.len() - 1);
}

#[test]
fn a_failed_write_leaves_nothing_at_the_destination() {
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("missing-dir").join("diag.zip");
    let entries = plan_bundle(None, &build(), SystemTime::now());
    assert!(write_bundle(&dest, &entries, &redactor()).is_err());
    assert!(!dest.exists());
}

#[test]
fn every_entry_preview_is_exactly_what_the_zip_holds() {
    let tmp = populated_log_dir();
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("diag.zip");
    let entries = plan_bundle(Some(tmp.path()), &build(), SystemTime::now());

    write_bundle(&dest, &entries, &redactor()).unwrap();

    for (name, zipped) in read_zip(&dest) {
        let preview = preview_entry(&entries, &name, &redactor()).unwrap();
        assert_eq!(
            preview, zipped,
            "the preview of {name} differs from the zip"
        );
    }
}

#[test]
fn an_entry_preview_is_redacted() {
    let tmp = populated_log_dir();
    let entries = plan_bundle(Some(tmp.path()), &build(), SystemTime::now());

    let log = preview_entry(&entries, "logs/termihub.log", &redactor()).unwrap();

    for leak in ["alice", "hunter2", "10.0.0.5"] {
        assert!(!log.contains(leak), "{leak} leaked into the preview: {log}");
    }
}

#[test]
fn only_a_planned_entry_can_be_previewed() {
    let tmp = populated_log_dir();
    let entries = plan_bundle(Some(tmp.path()), &build(), SystemTime::now());

    for name in [
        "sessions/ssh-session.log",
        "unrelated.txt",
        "../unrelated.txt",
    ] {
        assert!(
            preview_entry(&entries, name, &redactor()).is_err(),
            "{name}"
        );
    }
}

#[test]
fn a_vanished_entry_preview_says_so() {
    let tmp = populated_log_dir();
    let entries = plan_bundle(Some(tmp.path()), &build(), SystemTime::now());
    fs::remove_file(tmp.path().join("termihub.1.log")).unwrap();

    let err = preview_entry(&entries, "logs/termihub.1.log", &redactor()).unwrap_err();

    assert!(err.contains("no longer exists"), "{err}");
}
