//! Per-session output logging to a file (#1960).
//!
//! termiHub keeps a 1 MiB scrollback ring per session and a rotating app
//! diagnostics log, but neither is a durable transcript of a session's output:
//! when a tab closes the evidence is gone. This module adds the missing piece —
//! an opt-in per-session sink that mirrors every output byte the core already
//! sees ([`crate::output::coalescer`] / the session output reader) into a file,
//! the way PuTTY / Termius / iTerm log sessions.
//!
//! # Design notes
//!
//! **Timestamps are injected, not computed here.** Producing a wall-clock
//! timestamp string means pulling in a date library, and the core crate is
//! deliberately dependency-light. So [`SessionLogger`] takes a [`Clock`]
//! closure that returns the timestamp string; the desktop wires in a
//! `chrono`-based clock, and tests inject a fixed one for deterministic output.
//!
//! **Synchronous writes, flushed per batch.** Output volume for an interactive
//! session is modest, and a durable transcript must not lose its tail if the
//! process dies — so writes go straight to the file rather than through a
//! background channel that a crash would discard. The [`BufWriter`] only
//! gathers the pieces of **one** [`SessionLogger::write`] call (the per-line
//! timestamp prefixes): every call ends with a flush to the OS (#7304). An app
//! quit runs no [`Drop`], and a quiet device can stay under the buffer size for
//! hours, so anything held back across calls was lost on quit or crash and the
//! file lagged behind the session.
//!
//! **Per-line timestamping is opt-in and line-boundary aware.** Raw PTY output
//! arrives in arbitrary chunks; a single logical line can straddle two writes.
//! The logger tracks whether it is at the start of a line so a timestamp is
//! emitted once per line, never mid-line, regardless of how the bytes were
//! chunked.
//!
//! **Size-based rotation gives a hard ceiling.** When the active file grows past
//! [`SessionLogConfig::max_bytes`] it is rolled to a single `<name>.1` archive,
//! bounding on-disk use at roughly `2 × max_bytes` per session without depending
//! on how long the session runs.
//!
//! **Transcripts are private to the owner (#7761).** A transcript holds
//! everything the remote side printed, secrets included. On Unix every file
//! the logger creates (the transcript and the file reopened after a rotation)
//! is created `0600`, and every folder it creates is `0700`, at creation time
//! rather than by a later `chmod`, so there is no window in which another
//! local user can open them. An existing file keeps the mode its owner chose.
//! [`ensure_private_dir`] also tightens an existing folder (the desktop uses it
//! for the default `sessions` folder). On Windows the files inherit the ACLs of
//! the per-user profile folder they live in.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};

/// Mode for transcript files the logger creates (owner read/write).
#[cfg(unix)]
const PRIVATE_FILE_MODE: u32 = 0o600;

/// Mode for folders the logger creates (owner only).
#[cfg(unix)]
const PRIVATE_DIR_MODE: u32 = 0o700;

/// Default size at which the active log file is rolled to an archive (50 MiB).
pub const DEFAULT_MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;

/// A clock returning the current timestamp string for per-line prefixes.
///
/// Injected so the core crate needs no date dependency and tests stay
/// deterministic. The desktop supplies a `chrono`-formatted clock.
pub type Clock = Box<dyn Fn() -> String + Send>;

/// Configuration for opening a [`SessionLogger`].
#[derive(Debug, Clone)]
pub struct SessionLogConfig {
    /// Destination file path. Parent directories are created if absent.
    pub path: PathBuf,
    /// When `true`, each output line is prefixed with `[<timestamp>] `.
    pub timestamps: bool,
    /// When `true`, an existing file is appended to; otherwise it is truncated.
    /// Ignored when [`create_new`](Self::create_new) is set.
    pub append: bool,
    /// When `true`, an existing file is never opened (#10232): the transcript
    /// is created new, and when `path` is taken `-2`, `-3`, … is inserted
    /// before the extension until a free name is found. The name actually used
    /// is [`SessionLogger::path`]. Default transcripts use this so two sessions
    /// never write into one file; a path the user chose keeps
    /// [`append`](Self::append).
    pub create_new: bool,
    /// Roll the active file to `<name>.1` once it exceeds this many bytes.
    pub max_bytes: u64,
}

impl SessionLogConfig {
    /// Build a config for `path` with sensible defaults (append, 50 MiB cap).
    pub fn new(path: impl Into<PathBuf>, timestamps: bool) -> Self {
        Self {
            path: path.into(),
            timestamps,
            append: true,
            create_new: false,
            max_bytes: DEFAULT_MAX_FILE_BYTES,
        }
    }

    /// Build a config for a new transcript of its own at `path` or, when that
    /// is taken, at the first free `-2`, `-3`, … variant of it (#10232).
    pub fn new_file(path: impl Into<PathBuf>, timestamps: bool) -> Self {
        Self {
            append: false,
            create_new: true,
            ..Self::new(path, timestamps)
        }
    }
}

/// How many numbered variants [`SessionLogConfig::create_new`] tries before it
/// gives up.
const MAX_NUMBERED_VARIANTS: u32 = 10_000;

/// A per-session output-to-file sink.
///
/// Write raw session output with [`write`](Self::write); the logger handles
/// optional per-line timestamping, size-based rotation, and flushing. Every
/// [`write`](Self::write) hands its bytes to the OS before it returns.
pub struct SessionLogger {
    writer: BufWriter<File>,
    path: PathBuf,
    timestamps: bool,
    max_bytes: u64,
    /// Whether the next byte written begins a new line (drives timestamp
    /// prefixing across chunk boundaries).
    at_line_start: bool,
    /// Bytes written to the current active file (reset on rotation).
    bytes_written: u64,
    clock: Clock,
    /// The failure of the latest [`write`](Self::write), cleared by the next
    /// one that succeeds — what a logging status shows the user (#7304).
    last_error: Option<String>,
}

impl SessionLogger {
    /// Open (or create) the log file described by `config`.
    ///
    /// `clock` supplies the per-line timestamp string; it is only invoked when
    /// `config.timestamps` is `true`. Creates any missing parent directories.
    pub fn open(config: SessionLogConfig, clock: Clock) -> io::Result<Self> {
        if let Some(parent) = config.path.parent() {
            if !parent.as_os_str().is_empty() {
                create_private_dir_all(parent)?;
            }
        }

        let (file, path) = if config.create_new {
            create_unique(&config.path)?
        } else {
            let mut opts = private_open_options();
            if config.append {
                opts.append(true);
            } else {
                opts.truncate(true);
            }
            (opts.open(&config.path)?, config.path)
        };
        let bytes_written = file.metadata().map(|m| m.len()).unwrap_or(0);

        Ok(Self {
            writer: BufWriter::new(file),
            path,
            timestamps: config.timestamps,
            max_bytes: config.max_bytes.max(1),
            // A freshly appended-to file that does not end in a newline is still
            // mid-line, but treating the first write as a line start is the safe
            // and predictable choice for a transcript.
            at_line_start: true,
            bytes_written,
            clock,
            last_error: None,
        })
    }

    /// The path of the active log file.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Whether per-line timestamping is enabled for this logger.
    pub fn timestamps_enabled(&self) -> bool {
        self.timestamps
    }

    /// Write raw session output to the log file.
    ///
    /// With timestamps disabled the bytes are written verbatim (an exact
    /// transcript). With timestamps enabled, `[<timestamp>] ` is inserted at the
    /// start of every line — correctly, even when a line spans multiple calls.
    ///
    /// The bytes are handed to the OS before this returns (#7304), so the
    /// transcript on disk is complete up to the last call even if the process
    /// exits without running [`Drop`]. A failure is also kept for
    /// [`last_error`](Self::last_error) until a later write succeeds.
    pub fn write(&mut self, data: &[u8]) -> io::Result<()> {
        if data.is_empty() {
            return Ok(());
        }
        let result = self.write_batch(data);
        self.last_error = result.as_ref().err().map(ToString::to_string);
        result
    }

    /// The failure of the latest write, or `None` when it succeeded.
    pub fn last_error(&self) -> Option<&str> {
        self.last_error.as_deref()
    }

    /// One output batch: write, flush to the OS, rotate when over the cap.
    fn write_batch(&mut self, data: &[u8]) -> io::Result<()> {
        if self.timestamps {
            self.write_timestamped(data)?;
        } else {
            self.write_raw(data)?;
        }
        self.writer.flush()?;
        if self.bytes_written >= self.max_bytes {
            self.rotate()?;
        }
        Ok(())
    }

    /// Write `data` verbatim, tracking line position and byte count.
    fn write_raw(&mut self, data: &[u8]) -> io::Result<()> {
        self.writer.write_all(data)?;
        self.bytes_written += data.len() as u64;
        self.at_line_start = data.last() == Some(&b'\n');
        Ok(())
    }

    /// Write `data`, prefixing each line with the clock timestamp.
    fn write_timestamped(&mut self, data: &[u8]) -> io::Result<()> {
        for &byte in data {
            if self.at_line_start {
                let prefix = format!("[{}] ", (self.clock)());
                self.writer.write_all(prefix.as_bytes())?;
                self.bytes_written += prefix.len() as u64;
                self.at_line_start = false;
            }
            self.writer.write_all(&[byte])?;
            self.bytes_written += 1;
            if byte == b'\n' {
                self.at_line_start = true;
            }
        }
        Ok(())
    }

    /// Flush buffered bytes to the underlying file.
    pub fn flush(&mut self) -> io::Result<()> {
        self.writer.flush()
    }

    /// Roll the active file to a single `<name>.1` archive and reopen empty.
    ///
    /// Best-effort: the previous archive is replaced. On any filesystem error
    /// the current writer is left intact so logging continues rather than
    /// aborting the session.
    fn rotate(&mut self) -> io::Result<()> {
        self.writer.flush()?;

        let archive = rotated_path(&self.path);
        // Replacing the archive and renaming are best-effort; ignore errors so a
        // rotation hiccup never tears down an active session's logging.
        let _ = fs::remove_file(&archive);
        if fs::rename(&self.path, &archive).is_err() {
            // Could not roll (e.g. cross-device); keep writing to the same file.
            return Ok(());
        }

        let file = private_open_options().truncate(true).open(&self.path)?;
        self.writer = BufWriter::new(file);
        self.bytes_written = 0;
        self.at_line_start = true;
        Ok(())
    }
}

impl Drop for SessionLogger {
    fn drop(&mut self) {
        // Best-effort final flush so a closed session's tail is not lost.
        let _ = self.writer.flush();
    }
}

/// `OpenOptions` for writing that create a missing file owner-only on Unix.
///
/// The mode applies only when the file is created; an existing file keeps its
/// mode. The rotation archive is a rename of the active file, so it keeps the
/// active file's mode.
fn private_open_options() -> OpenOptions {
    let mut opts = OpenOptions::new();
    opts.create(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(PRIVATE_FILE_MODE);
    }
    opts
}

/// Create a new file at `path` or at its first free numbered variant
/// (`name-2.log`, `name-3.log`, …), never opening a file that exists (#10232).
///
/// Creation is atomic (`create_new`), so two loggers racing for one name each
/// get a file of their own.
fn create_unique(path: &Path) -> io::Result<(File, PathBuf)> {
    for n in 1..=MAX_NUMBERED_VARIANTS {
        let candidate = numbered_path(path, n);
        let mut opts = private_open_options();
        opts.create_new(true);
        match opts.open(&candidate) {
            Ok(file) => return Ok((file, candidate)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        format!(
            "no free transcript name beside {} after {MAX_NUMBERED_VARIANTS} tries",
            path.display()
        ),
    ))
}

/// The `n`th candidate name for `path`: `path` itself for `1`, otherwise `-n`
/// inserted before the extension (`bash-20261225-120000.log` →
/// `bash-20261225-120000-2.log`; an extension-less path gains a `-n` suffix).
fn numbered_path(path: &Path, n: u32) -> PathBuf {
    if n <= 1 {
        return path.to_path_buf();
    }
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let name = match path.extension() {
        Some(ext) => format!("{stem}-{n}.{}", ext.to_string_lossy()),
        None => format!("{stem}-{n}"),
    };
    path.with_file_name(name)
}

/// Create `dir` and any missing parents, each new folder owner-only on Unix.
fn create_private_dir_all(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(PRIVATE_DIR_MODE);
    }
    builder.create(dir)
}

/// Make sure `dir` exists and, on Unix, that only its owner can enter it.
///
/// Missing folders are created `0700`. An existing `dir` that group or others
/// can access (for example a folder an older build created with the umask
/// default `0755`) is tightened to `0700`. On Windows this only creates the
/// folder; it inherits the per-user profile ACLs.
pub fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    create_private_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(dir)?.permissions().mode();
        if mode & 0o077 != 0 {
            fs::set_permissions(dir, fs::Permissions::from_mode(PRIVATE_DIR_MODE))?;
        }
    }
    Ok(())
}

/// Compute the archive path for `path` by inserting `.1` before the extension
/// (`app-2026.log` → `app-2026.1.log`; extension-less paths gain a `.1` suffix).
fn rotated_path(path: &Path) -> PathBuf {
    match path.extension() {
        Some(ext) => path.with_extension(format!("1.{}", ext.to_string_lossy())),
        None => {
            let mut s = path.as_os_str().to_os_string();
            s.push(".1");
            PathBuf::from(s)
        }
    }
}

/// Sanitize a connection name into a filesystem-safe filename fragment.
///
/// Path separators, control characters, and characters illegal on common
/// filesystems (including Windows) are replaced with `_`; the result is trimmed
/// and capped so the default filename stays reasonable. Empty or all-invalid
/// input yields `"session"`.
pub fn sanitize_connection_name(name: &str) -> String {
    let mut out: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c if c.is_whitespace() => '_',
            c => c,
        })
        .collect();
    out = out.trim_matches(|c| c == '_' || c == '.').to_string();
    if out.len() > 64 {
        // Cut on a character boundary: a tab name may be any text (#10232).
        let mut end = 64;
        while !out.is_char_boundary(end) {
            end -= 1;
        }
        out.truncate(end);
    }
    if out.is_empty() {
        "session".to_string()
    } else {
        out
    }
}

/// Build the default per-session log filename: `<connection>-<timestamp>.log`.
///
/// `connection` is sanitized via [`sanitize_connection_name`]; `timestamp` is a
/// caller-supplied stamp (e.g. `20260725-140302`) so the core stays date-library
/// free and the result is deterministic in tests.
pub fn default_log_filename(connection: &str, timestamp: &str) -> String {
    format!("{}-{}.log", sanitize_connection_name(connection), timestamp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fixed_clock(stamp: &'static str) -> Clock {
        Box::new(move || stamp.to_string())
    }

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "termihub-session-log-test-{}-{}",
            std::process::id(),
            uuid_like()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Small unique-ish token without pulling `uuid` into the test.
    fn uuid_like() -> u128 {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    }

    #[test]
    fn raw_write_is_byte_exact() {
        let dir = temp_dir();
        let path = dir.join("raw.log");
        let mut logger =
            SessionLogger::open(SessionLogConfig::new(&path, false), fixed_clock("T")).unwrap();
        logger.write(b"hello\nwo").unwrap();
        logger.write(b"rld\n").unwrap();
        logger.flush().unwrap();

        let contents = fs::read(&path).unwrap();
        assert_eq!(contents, b"hello\nworld\n");
    }

    #[test]
    fn per_line_timestamps_prefix_each_line() {
        let dir = temp_dir();
        let path = dir.join("ts.log");
        let mut logger = SessionLogger::open(
            SessionLogConfig::new(&path, true),
            fixed_clock("2026-07-25"),
        )
        .unwrap();
        logger.write(b"first\nsecond\n").unwrap();
        logger.flush().unwrap();

        let contents = String::from_utf8(fs::read(&path).unwrap()).unwrap();
        assert_eq!(contents, "[2026-07-25] first\n[2026-07-25] second\n");
    }

    #[test]
    fn timestamp_not_repeated_when_line_spans_chunks() {
        let dir = temp_dir();
        let path = dir.join("split.log");
        let mut logger =
            SessionLogger::open(SessionLogConfig::new(&path, true), fixed_clock("TS")).unwrap();
        // A single logical line delivered across three writes must get exactly
        // one timestamp, and the next line a fresh one.
        logger.write(b"hel").unwrap();
        logger.write(b"lo").unwrap();
        logger.write(b" world\nnext\n").unwrap();
        logger.flush().unwrap();

        let contents = String::from_utf8(fs::read(&path).unwrap()).unwrap();
        assert_eq!(contents, "[TS] hello world\n[TS] next\n");
    }

    #[test]
    fn no_trailing_timestamp_emitted_for_unterminated_line() {
        let dir = temp_dir();
        let path = dir.join("partial.log");
        let mut logger =
            SessionLogger::open(SessionLogConfig::new(&path, true), fixed_clock("TS")).unwrap();
        logger.write(b"line\n").unwrap();
        logger.write(b"tail-without-newline").unwrap();
        logger.flush().unwrap();

        let contents = String::from_utf8(fs::read(&path).unwrap()).unwrap();
        // No dangling "[TS] " after the final line since no new line started.
        assert_eq!(contents, "[TS] line\n[TS] tail-without-newline");
    }

    #[test]
    fn append_mode_preserves_existing_content() {
        let dir = temp_dir();
        let path = dir.join("append.log");
        fs::write(&path, b"existing\n").unwrap();
        let mut logger =
            SessionLogger::open(SessionLogConfig::new(&path, false), fixed_clock("T")).unwrap();
        logger.write(b"more\n").unwrap();
        logger.flush().unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"existing\nmore\n");
    }

    #[test]
    fn truncate_mode_replaces_existing_content() {
        let dir = temp_dir();
        let path = dir.join("truncate.log");
        fs::write(&path, b"old-content\n").unwrap();
        let mut config = SessionLogConfig::new(&path, false);
        config.append = false;
        let mut logger = SessionLogger::open(config, fixed_clock("T")).unwrap();
        logger.write(b"fresh\n").unwrap();
        logger.flush().unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"fresh\n");
    }

    #[test]
    fn open_creates_missing_parent_directories() {
        let dir = temp_dir();
        let path = dir.join("nested/sub/dir/out.log");
        let mut logger =
            SessionLogger::open(SessionLogConfig::new(&path, false), fixed_clock("T")).unwrap();
        logger.write(b"x").unwrap();
        logger.flush().unwrap();
        assert!(path.exists());
    }

    #[test]
    fn drop_flushes_pending_bytes() {
        let dir = temp_dir();
        let path = dir.join("drop.log");
        {
            let mut logger =
                SessionLogger::open(SessionLogConfig::new(&path, false), fixed_clock("T")).unwrap();
            logger.write(b"buffered-but-not-flushed").unwrap();
            // No explicit flush — Drop must persist it.
        }
        assert_eq!(fs::read(&path).unwrap(), b"buffered-but-not-flushed");
    }

    #[test]
    fn each_write_reaches_the_file_without_flush_or_drop() {
        // #7304: an app quit runs no Drop, so nothing may wait in the buffer.
        for timestamps in [false, true] {
            let dir = temp_dir();
            let path = dir.join("tail.log");
            let mut logger =
                SessionLogger::open(SessionLogConfig::new(&path, timestamps), fixed_clock("T"))
                    .unwrap();
            logger.write(b"login: ").unwrap();
            let expected: &[u8] = if timestamps {
                b"[T] login: "
            } else {
                b"login: "
            };
            assert_eq!(fs::read(&path).unwrap(), expected);
            // The process "dies" here: the logger is never flushed nor dropped.
            std::mem::forget(logger);
            assert_eq!(fs::read(&path).unwrap(), expected);
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn a_failed_write_is_kept_until_a_write_succeeds() {
        let dir = temp_dir();
        let path = dir.join("status.log");
        let mut logger =
            SessionLogger::open(SessionLogConfig::new(&path, false), fixed_clock("T")).unwrap();
        assert_eq!(logger.last_error(), None);
        logger.write(b"ok").unwrap();
        assert_eq!(logger.last_error(), None);

        // Swap in a file handle that cannot be written to (opened read-only).
        let good = std::mem::replace(
            &mut logger.writer,
            BufWriter::new(File::open(&path).unwrap()),
        );
        assert!(logger.write(b"lost").is_err());
        assert!(logger.last_error().is_some());

        logger.writer = good;
        logger.write(b"!").unwrap();
        assert_eq!(logger.last_error(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rotation_rolls_to_archive_and_continues() {
        let dir = temp_dir();
        let path = dir.join("rot.log");
        let mut config = SessionLogConfig::new(&path, false);
        config.max_bytes = 8;
        let mut logger = SessionLogger::open(config, fixed_clock("T")).unwrap();

        logger.write(b"12345678").unwrap(); // hits the 8-byte threshold → rotate
        logger.write(b"9").unwrap(); // lands in the fresh active file
        logger.flush().unwrap();

        let archive = rotated_path(&path);
        assert_eq!(fs::read(&archive).unwrap(), b"12345678");
        assert_eq!(fs::read(&path).unwrap(), b"9");
    }

    /// Permission bits (`rwxrwxrwx`) of `path`.
    #[cfg(unix)]
    fn mode_of(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[cfg(unix)]
    #[test]
    fn new_transcript_is_private_to_the_owner() {
        // #7761: transcripts hold whatever the session printed (secrets
        // included), so they must not inherit a 0644 umask default.
        let dir = temp_dir();
        let path = dir.join("private.log");
        let mut logger =
            SessionLogger::open(SessionLogConfig::new(&path, false), fixed_clock("T")).unwrap();
        logger.write(b"secret\n").unwrap();
        assert_eq!(mode_of(&path), 0o600);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn created_parent_directories_are_private_to_the_owner() {
        let dir = temp_dir();
        let path = dir.join("nested/sub/out.log");
        SessionLogger::open(SessionLogConfig::new(&path, false), fixed_clock("T")).unwrap();
        assert_eq!(mode_of(&dir.join("nested")), 0o700);
        assert_eq!(mode_of(&dir.join("nested/sub")), 0o700);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn rotated_active_file_and_archive_are_private_to_the_owner() {
        let dir = temp_dir();
        let path = dir.join("rot-private.log");
        let mut config = SessionLogConfig::new(&path, false);
        config.max_bytes = 4;
        let mut logger = SessionLogger::open(config, fixed_clock("T")).unwrap();
        logger.write(b"1234").unwrap(); // rotate
        logger.write(b"5").unwrap();
        assert_eq!(mode_of(&rotated_path(&path)), 0o600);
        assert_eq!(mode_of(&path), 0o600);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn existing_user_file_keeps_its_mode() {
        use std::os::unix::fs::PermissionsExt;
        // A file the user created and chose a mode for is neither loosened
        // nor silently rewritten.
        let dir = temp_dir();
        let path = dir.join("mine.log");
        fs::write(&path, b"old\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        let mut logger =
            SessionLogger::open(SessionLogConfig::new(&path, false), fixed_clock("T")).unwrap();
        logger.write(b"new\n").unwrap();
        assert_eq!(mode_of(&path), 0o640);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn ensure_private_dir_creates_missing_dir_private() {
        let dir = temp_dir();
        let target = dir.join("logs/sessions");
        ensure_private_dir(&target).unwrap();
        assert_eq!(mode_of(&target), 0o700);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn ensure_private_dir_tightens_an_existing_open_dir() {
        use std::os::unix::fs::PermissionsExt;
        // A `sessions` folder created by an older build with the umask default.
        let dir = temp_dir();
        let target = dir.join("sessions");
        fs::create_dir(&target).unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).unwrap();
        ensure_private_dir(&target).unwrap();
        assert_eq!(mode_of(&target), 0o700);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rotated_path_inserts_generation_before_extension() {
        assert_eq!(
            rotated_path(Path::new("/tmp/sess-2026.log")),
            PathBuf::from("/tmp/sess-2026.1.log")
        );
        assert_eq!(
            rotated_path(Path::new("/tmp/sess-no-ext")),
            PathBuf::from("/tmp/sess-no-ext.1")
        );
    }

    #[test]
    fn sanitize_connection_name_replaces_unsafe_chars() {
        assert_eq!(sanitize_connection_name("SSH: user@host"), "SSH__user@host");
        assert_eq!(sanitize_connection_name("a/b\\c:d"), "a_b_c_d");
        assert_eq!(sanitize_connection_name(""), "session");
        assert_eq!(sanitize_connection_name("///"), "session");
    }

    #[test]
    fn default_log_filename_combines_name_and_timestamp() {
        assert_eq!(
            default_log_filename("Serial: /dev/tty", "20260725-140302"),
            "Serial___dev_tty-20260725-140302.log"
        );
    }

    #[test]
    fn sanitize_connection_name_cuts_long_names_on_a_char_boundary() {
        // 63 ASCII bytes then a two-byte "ü": byte 64 falls inside it.
        let name = format!("{}ü-tail", "a".repeat(63));
        assert_eq!(sanitize_connection_name(&name), "a".repeat(63));
    }

    #[test]
    fn new_file_never_shares_a_taken_name() {
        // #10232: two sessions that start logging in the same second build the
        // same default name; each must get a file of its own.
        let dir = temp_dir();
        let path = dir.join("bash-20261225-120000.log");
        let mut first =
            SessionLogger::open(SessionLogConfig::new_file(&path, false), fixed_clock("T"))
                .unwrap();
        let mut second =
            SessionLogger::open(SessionLogConfig::new_file(&path, false), fixed_clock("T"))
                .unwrap();
        assert_eq!(first.path(), path);
        assert_eq!(second.path(), dir.join("bash-20261225-120000-2.log"));
        first.write(b"one\n").unwrap();
        second.write(b"two\n").unwrap();
        assert_eq!(fs::read(first.path()).unwrap(), b"one\n");
        assert_eq!(fs::read(second.path()).unwrap(), b"two\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn new_file_leaves_an_existing_file_alone() {
        let dir = temp_dir();
        let path = dir.join("api-20261225-120000.log");
        fs::write(&path, b"another session\n").unwrap();
        fs::write(dir.join("api-20261225-120000-2.log"), b"and another\n").unwrap();
        let mut logger =
            SessionLogger::open(SessionLogConfig::new_file(&path, false), fixed_clock("T"))
                .unwrap();
        logger.write(b"mine\n").unwrap();
        assert_eq!(logger.path(), dir.join("api-20261225-120000-3.log"));
        assert_eq!(fs::read(&path).unwrap(), b"another session\n");
        assert_eq!(fs::read(logger.path()).unwrap(), b"mine\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn numbered_path_inserts_the_number_before_the_extension() {
        let p = Path::new("/tmp/a-1.log");
        assert_eq!(numbered_path(p, 1), PathBuf::from("/tmp/a-1.log"));
        assert_eq!(numbered_path(p, 2), PathBuf::from("/tmp/a-1-2.log"));
        assert_eq!(
            numbered_path(Path::new("/tmp/no-ext"), 3),
            PathBuf::from("/tmp/no-ext-3")
        );
    }
}
