//! Retention for the default session-transcript folder (#7761).
//!
//! Every auto-logged session writes a new `<name>-<timestamp>.log` (plus a
//! `.1.log` rotation archive) into the default `sessions` folder. Without a
//! sweep that folder grows without bound and keeps old secrets on disk
//! forever. [`prune_session_logs`] deletes transcripts older than a maximum
//! age, then the oldest ones until the folder fits a size cap.
//!
//! The caller owns which folder is swept: the desktop applies it only to the
//! default `sessions` folder, never to a path the user chose. The current time
//! is injected so tests do not depend on the wall clock.

use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Default maximum age of a transcript: 30 days.
pub const DEFAULT_MAX_AGE_DAYS: u32 = 30;

/// Default size cap for the whole folder: 1 GiB, in MiB.
pub const DEFAULT_MAX_TOTAL_MIB: u32 = 1024;

/// How much of the transcript folder to keep.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetentionPolicy {
    /// Transcripts last modified longer ago than this are deleted.
    pub max_age: Duration,
    /// Once the folder holds more than this many bytes, the oldest transcripts
    /// are deleted until it fits. Active transcripts count but are kept.
    pub max_total_bytes: u64,
}

impl RetentionPolicy {
    /// A policy from a maximum age in days and a folder cap in MiB.
    pub fn from_days_and_mib(max_age_days: u32, max_total_mib: u32) -> Self {
        Self {
            max_age: Duration::from_secs(u64::from(max_age_days) * 24 * 60 * 60),
            max_total_bytes: u64::from(max_total_mib) * 1024 * 1024,
        }
    }
}

impl Default for RetentionPolicy {
    fn default() -> Self {
        Self::from_days_and_mib(DEFAULT_MAX_AGE_DAYS, DEFAULT_MAX_TOTAL_MIB)
    }
}

/// What a sweep deleted.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct PruneReport {
    /// The transcripts that were deleted.
    pub deleted: Vec<PathBuf>,
    /// Bytes freed by the deletions.
    pub freed_bytes: u64,
}

/// Delete expired and excess transcripts from `dir`.
///
/// Only regular `*.log` files directly inside `dir` are considered; rotation
/// archives (`*.1.log`) count like any transcript. Subfolders, symlinks and
/// other files are left alone. A file in `active` (a transcript being written
/// right now) is never deleted, but its size counts toward the cap.
///
/// First every transcript last modified more than `policy.max_age` before
/// `now` is deleted; then, while the folder is still above
/// `policy.max_total_bytes`, the oldest remaining one. A file that cannot be
/// deleted is skipped. A missing `dir` is not an error.
pub fn prune_session_logs(
    dir: &Path,
    policy: &RetentionPolicy,
    now: SystemTime,
    active: &[PathBuf],
) -> io::Result<PruneReport> {
    let _ = (dir, policy, now, active);
    Ok(PruneReport::default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};

    const DAY: Duration = Duration::from_secs(24 * 60 * 60);

    /// A fixed "now" well after every file's mtime.
    fn now() -> SystemTime {
        SystemTime::UNIX_EPOCH + Duration::from_secs(2_000_000_000)
    }

    /// Write `len` bytes to `dir/name`, last modified `age` before [`now`].
    fn transcript(dir: &Path, name: &str, len: usize, age: Duration) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, vec![b'x'; len]).unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(now() - age)
            .unwrap();
        path
    }

    fn policy(max_age: Duration, max_total_bytes: u64) -> RetentionPolicy {
        RetentionPolicy {
            max_age,
            max_total_bytes,
        }
    }

    #[test]
    fn default_policy_is_thirty_days_and_one_gib() {
        let p = RetentionPolicy::default();
        assert_eq!(p.max_age, 30 * DAY);
        assert_eq!(p.max_total_bytes, 1024 * 1024 * 1024);
    }

    #[test]
    fn deletes_transcripts_older_than_the_max_age() {
        let dir = tempfile::tempdir().unwrap();
        let old = transcript(dir.path(), "old-20260101.log", 10, 31 * DAY);
        let fresh = transcript(dir.path(), "fresh-20260201.log", 10, 29 * DAY);

        let report =
            prune_session_logs(dir.path(), &policy(30 * DAY, u64::MAX), now(), &[]).unwrap();

        assert!(!old.exists());
        assert!(fresh.exists());
        assert_eq!(report.deleted, vec![old]);
        assert_eq!(report.freed_bytes, 10);
    }

    #[test]
    fn deletes_the_oldest_until_the_folder_fits_the_cap() {
        let dir = tempfile::tempdir().unwrap();
        let oldest = transcript(dir.path(), "a.log", 40, 3 * DAY);
        let middle = transcript(dir.path(), "b.log", 40, 2 * DAY);
        let newest = transcript(dir.path(), "c.log", 40, DAY);

        // 120 bytes against a 90-byte cap: only the oldest must go.
        let report = prune_session_logs(dir.path(), &policy(365 * DAY, 90), now(), &[]).unwrap();

        assert!(!oldest.exists());
        assert!(middle.exists());
        assert!(newest.exists());
        assert_eq!(report.deleted, vec![oldest]);
        assert_eq!(report.freed_bytes, 40);
    }

    #[test]
    fn never_deletes_an_active_transcript_but_counts_its_size() {
        let dir = tempfile::tempdir().unwrap();
        // The active file is both the oldest and past the max age.
        let active = transcript(dir.path(), "live.log", 80, 40 * DAY);
        let other = transcript(dir.path(), "other.log", 40, DAY);

        // 120 bytes against a 100-byte cap: the active file stays, so the
        // other one has to go to bring the folder down.
        let report = prune_session_logs(
            dir.path(),
            &policy(30 * DAY, 100),
            now(),
            std::slice::from_ref(&active),
        )
        .unwrap();

        assert!(active.exists());
        assert!(!other.exists());
        assert_eq!(report.deleted, vec![other]);
    }

    #[test]
    fn rotation_archives_count_and_are_pruned() {
        let dir = tempfile::tempdir().unwrap();
        let active = transcript(dir.path(), "sess-1.log", 30, Duration::ZERO);
        let archive = transcript(dir.path(), "sess-1.1.log", 60, DAY);

        // 90 bytes against a 50-byte cap: the archive of the live session goes.
        let report = prune_session_logs(
            dir.path(),
            &policy(365 * DAY, 50),
            now(),
            std::slice::from_ref(&active),
        )
        .unwrap();

        assert!(active.exists());
        assert!(!archive.exists());
        assert_eq!(report.deleted, vec![archive]);
    }

    #[test]
    fn leaves_other_files_and_subfolders_alone() {
        let dir = tempfile::tempdir().unwrap();
        let note = transcript(dir.path(), "notes.txt", 10, 400 * DAY);
        let sub = dir.path().join("keep");
        fs::create_dir(&sub).unwrap();
        let nested = transcript(&sub, "nested.log", 10, 400 * DAY);

        let report = prune_session_logs(dir.path(), &policy(DAY, 0), now(), &[]).unwrap();

        assert!(note.exists());
        assert!(nested.exists());
        assert!(report.deleted.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let target = transcript(outside.path(), "elsewhere.log", 10, 400 * DAY);
        let link = dir.path().join("link.log");
        std::os::unix::fs::symlink(&target, &link).unwrap();

        let report = prune_session_logs(dir.path(), &policy(DAY, 0), now(), &[]).unwrap();

        assert!(target.exists());
        assert!(link.symlink_metadata().is_ok());
        assert!(report.deleted.is_empty());
    }

    #[test]
    fn a_missing_folder_is_not_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let report = prune_session_logs(
            &dir.path().join("absent"),
            &RetentionPolicy::default(),
            now(),
            &[],
        )
        .unwrap();
        assert_eq!(report, PruneReport::default());
    }
}
