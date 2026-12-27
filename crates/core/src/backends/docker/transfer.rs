//! Streaming `docker exec` primitives for the queued Docker transfer executor
//! ([`crate::files::transfer::docker`], #3567).
//!
//! The browsing path ([`DockerFileBrowser`](super::file_browser::DockerFileBrowser))
//! moves whole files as one base64 blob. A queued transfer instead streams the
//! raw bytes through a dedicated exec per attempt, with bounded memory:
//!
//! - **download**: `cat < "$1"` (fresh) or `tail -c "+N" < "$1"` (resume from
//!   byte `N-1`), stdout exposed as an [`AsyncRead`] ([`ExecReader`]);
//! - **upload**: `cat > "$1"` (fresh) or `cat >> "$1"` (append at the verified
//!   offset), stdin exposed as an [`AsyncWrite`] ([`ExecWriter`]);
//! - **fingerprint / present size**: `stat -c '%s %Y' -- PATH` and
//!   `wc -c < "$1"`.
//!
//! **No shell injection.** Every script is a fixed constant; the path (and the
//! offset) reach it only as positional arguments (`sh -c SCRIPT sh PATH N`) and
//! are always referenced quoted (`"$1"`), so no path byte is ever parsed as
//! shell syntax. Reading through a redirection also keeps a path that starts
//! with `-` from being parsed as an option.
//!
//! **Busybox vs coreutils.** All commands are POSIX and exist in both, but
//! minimal images can lack individual tools, so the executor probes the
//! container once per transfer ([`DockerTransferTarget::probe`]) and refuses
//! an offset resume — restarting from zero instead — whenever it cannot read
//! at an offset or fingerprint the source. A resume is never guessed.

use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use bollard::container::LogOutput;
use bollard::exec::{CreateExecOptions, StartExecOptions, StartExecResults};
use futures_util::{Stream, StreamExt};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, ReadBuf};

use super::file_browser::{check_exec_exit_code, exec_command, with_c_locale, DockerFileBrowser};
use crate::errors::FileError;
use crate::files::replace_sh::{
    parse_replace_outcome, parse_replace_plan, PLAN_UPLOAD_SCRIPT, REPLACE_SCRIPT,
};
use crate::files::transfer::SourceFingerprint;
use crate::files::FileBrowser;
use crate::files::ReplacePreview;

/// Capability probe run once per transfer. Prints one token per usable tool:
/// `cat` (streaming at all), `tail` (read from an offset), `stat` (source
/// fingerprint), `wc` (destination size). Always exits `0`.
const PROBE_SCRIPT: &str = r#"command -v cat >/dev/null 2>&1 && echo cat
[ "$(printf abc | tail -c +2 2>/dev/null)" = bc ] && echo tail
[ -n "$(stat -c '%s %Y' / 2>/dev/null)" ] && echo stat
n=$(printf abc | wc -c 2>/dev/null) && [ $n -eq 3 ] 2>/dev/null && echo wc
exit 0"#;

/// Stream the whole file to stdout.
const READ_ALL_SCRIPT: &str = r#"exec cat < "$1""#;
/// Stream the file from 1-based byte `$2` (i.e. skip `$2 - 1` bytes).
const READ_FROM_SCRIPT: &str = r#"exec tail -c "+$2" < "$1""#;
/// Create/truncate the file from stdin.
const WRITE_SCRIPT: &str = r#"exec cat > "$1""#;
/// Append stdin to the existing file.
const APPEND_SCRIPT: &str = r#"exec cat >> "$1""#;
/// Print at most `$3` bytes of the file from 1-based byte `$2` (#3587). `head`
/// bounds the slice, so the producer stops at the slice's end instead of
/// streaming the rest of the file into a closed pipe.
const READ_SLICE_SCRIPT: &str = r#"if [ "$2" = 1 ]; then exec head -c "$3" < "$1"; fi
tail -c "+$2" < "$1" | head -c "$3""#;
/// Print the file's size in bytes.
const SIZE_SCRIPT: &str = r#"exec wc -c < "$1""#;
/// Shorten the file to `$2` bytes (#5611): `truncate` where the image has it,
/// else POSIX `dd`, which truncates its output at the seek point when it copies
/// nothing (`count=0`, no `conv=notrunc`). The caller re-measures the size, so
/// a container offering neither fails the trim instead of guessing.
const TRUNCATE_SCRIPT: &str = r#"if command -v truncate >/dev/null 2>&1; then exec truncate -s "$2" -- "$1"; fi
exec dd if=/dev/null of="$1" bs=1 seek="$2" count=0 2>/dev/null"#;

/// Print what holds `$1` without following a symlink (#5736): `link`,
/// `file` (a regular file), `other` (a directory, device or pipe) or
/// `missing`.
const FILE_KIND_SCRIPT: &str = r#"if [ -L "$1" ]; then echo link
elif [ -f "$1" ]; then echo file
elif [ -e "$1" ]; then echo other
else echo missing; fi"#;

/// Print the permission bits of the regular file `$1` in octal (#7727):
/// GNU/busybox `stat -c`, else BSD `stat -f`. Fails for anything else.
const MODE_SCRIPT: &str = r#"[ -f "$1" ] || exit 1
stat -c %a -- "$1" 2>/dev/null || stat -f %Lp -- "$1""#;

/// Make `$1` owner-only before any byte is written to it (#7727): created
/// so when missing (never truncated when there), and narrowed.
const MAKE_PRIVATE_SCRIPT: &str = r#"(umask 077 && : >> "$1") && exec chmod 600 -- "$1""#;

/// Parse [`MODE_SCRIPT`] output into the carried `rwx` bits. Pure.
fn parse_mode(output: &str) -> Option<u32> {
    u32::from_str_radix(output.trim(), 8)
        .ok()
        .map(crate::files::transfer::mode::carried_mode)
}

/// What [`FILE_KIND_SCRIPT`] found at a path (#5736).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FileKind {
    Regular,
    NotRegular,
    Missing,
}

/// Parse [`FILE_KIND_SCRIPT`] output as "is anything there": `None` for an
/// answer it does not know, so a caller never takes it as missing. Pure.
fn parse_existence(output: &str) -> Option<bool> {
    match output.trim() {
        "file" | "link" | "other" => Some(true),
        "missing" => Some(false),
        _ => None,
    }
}

/// Parse [`FILE_KIND_SCRIPT`] output. Anything unexpected is
/// [`FileKind::NotRegular`], so it is never shortened. Pure.
fn parse_file_kind(output: &str) -> FileKind {
    match output.trim() {
        "file" => FileKind::Regular,
        "missing" => FileKind::Missing,
        _ => FileKind::NotRegular,
    }
}

/// Print the real spelling of `$1` (#5330): symlinks, `.` and `..` resolved.
/// A folder resolves with `pwd -P`, an existing entry with `readlink -f`, and
/// a missing one (a copy destination) through its parent folder. Exits
/// non-zero when the path cannot be resolved.
pub(crate) const RESOLVE_PATH_SCRIPT: &str = r#"p=$1
while [ "${#p}" -gt 1 ] && [ "${p%/}" != "$p" ]; do p=${p%/}; done
if [ -d "$p" ]; then cd -P -- "$p" 2>/dev/null && pwd -P; exit; fi
if [ -L "$p" ] || [ -e "$p" ]; then
  r=$(readlink -f -- "$p" 2>/dev/null) && [ -n "$r" ] && { printf '%s\n' "$r"; exit 0; }
fi
case $p in */*) d=${p%/*}; b=${p##*/};; *) d=.; b=$p;; esac
[ -n "$d" ] || d=/
case $b in ''|.|..) exit 1;; esac
d=$(cd -P -- "$d" 2>/dev/null && pwd -P) || exit 1
[ "$d" = / ] && d=
printf '%s/%s\n' "$d" "$b""#;

/// The path [`RESOLVE_PATH_SCRIPT`] printed, or `None` when it printed none.
/// Pure.
pub(crate) fn parse_resolved_path(output: &str) -> Option<String> {
    let path = output.strip_suffix('\n').unwrap_or(output);
    path.starts_with('/').then(|| path.to_string())
}

/// How an upload writes a container file (#7360): the plan every staged
/// upload shares ([`ReplacePlan`](crate::files::ReplacePlan)), decided inside
/// the container by [`plan_upload`](DockerTransferTarget::plan_upload).
pub type UploadPlan = crate::files::ReplacePlan;

/// Upper bound on the stderr kept per exec for error reporting.
const STDERR_CAP: usize = 16 * 1024;

/// How long to wait for the daemon to record an exec's exit after its stream
/// ended, before treating the exit code as unknown (a failure).
const EXIT_WAIT: Duration = Duration::from_secs(5);
const EXIT_POLL: Duration = Duration::from_millis(50);

/// Which streaming tools a container provides, from `PROBE_SCRIPT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ContainerCaps {
    /// `cat` — required for any streaming transfer.
    pub cat: bool,
    /// `tail -c +N` — required to resume a download from an offset.
    pub offset_read: bool,
    /// `stat -c '%s %Y'` — required to fingerprint a container-side source.
    pub stat: bool,
    /// `wc -c` — required to measure a container-side partial destination.
    pub size: bool,
}

impl ContainerCaps {
    /// Parse the `PROBE_SCRIPT` output (one token per line). Pure.
    pub fn parse(output: &str) -> Self {
        let mut caps = Self::default();
        for token in output.split_whitespace() {
            match token {
                "cat" => caps.cat = true,
                "tail" => caps.offset_read = true,
                "stat" => caps.stat = true,
                "wc" => caps.size = true,
                _ => {}
            }
        }
        caps
    }
}

/// Argv for streaming `path` from byte `offset` to stdout. Pure.
fn read_argv(path: &str, offset: u64) -> Vec<String> {
    if offset == 0 {
        vec![
            "sh".into(),
            "-c".into(),
            READ_ALL_SCRIPT.into(),
            "sh".into(),
            path.into(),
        ]
    } else {
        // `tail -c +N` is 1-based: `+N` starts at byte N, skipping N-1 bytes.
        vec![
            "sh".into(),
            "-c".into(),
            READ_FROM_SCRIPT.into(),
            "sh".into(),
            path.into(),
            offset.saturating_add(1).to_string(),
        ]
    }
}

/// Argv printing at most `len` bytes of `path` from byte `offset`. Pure.
fn read_slice_argv(path: &str, offset: u64, len: u32) -> Vec<String> {
    vec![
        "sh".into(),
        "-c".into(),
        READ_SLICE_SCRIPT.into(),
        "sh".into(),
        path.into(),
        // `tail -c +N` is 1-based: `+N` starts at byte N, skipping N-1 bytes.
        offset.saturating_add(1).to_string(),
        len.to_string(),
    ]
}

/// Argv for writing stdin to `path` (append or create/truncate). Pure.
fn write_argv(path: &str, append: bool) -> Vec<String> {
    let script = if append { APPEND_SCRIPT } else { WRITE_SCRIPT };
    vec![
        "sh".into(),
        "-c".into(),
        script.into(),
        "sh".into(),
        path.into(),
    ]
}

/// Argv printing `path`'s size and mtime (epoch seconds). Pure.
fn fingerprint_argv(path: &str) -> Vec<String> {
    vec![
        "stat".into(),
        "-c".into(),
        "%s %Y".into(),
        "--".into(),
        path.into(),
    ]
}

/// Argv printing `path`'s size in bytes. Pure.
fn size_argv(path: &str) -> Vec<String> {
    vec![
        "sh".into(),
        "-c".into(),
        SIZE_SCRIPT.into(),
        "sh".into(),
        path.into(),
    ]
}

/// Argv shortening `path` to `len` bytes. Pure.
fn truncate_argv(path: &str, len: u64) -> Vec<String> {
    vec![
        "sh".into(),
        "-c".into(),
        TRUNCATE_SCRIPT.into(),
        "sh".into(),
        path.into(),
        len.to_string(),
    ]
}

/// Argv removing `path` (a missing file is not an error). Pure.
fn remove_argv(path: &str) -> Vec<String> {
    vec!["rm".into(), "-f".into(), "--".into(), path.into()]
}

/// Parse `stat -c '%s %Y'` output into a fingerprint. Pure.
fn parse_fingerprint(output: &str) -> Option<SourceFingerprint> {
    let mut fields = output.split_whitespace();
    let size = fields.next()?.parse().ok()?;
    let mtime = fields.next()?.parse().ok()?;
    Some(SourceFingerprint {
        size,
        mtime: Some(mtime),
    })
}

/// Parse `wc -c` output (busybox pads with spaces) into a size. Pure.
fn parse_size(output: &str) -> Option<u64> {
    output.trim().parse().ok()
}

/// Borrow an owned argv as the `&str` slice the exec helpers take.
fn as_strs(argv: &[String]) -> Vec<&str> {
    argv.iter().map(String::as_str).collect()
}

/// Map an exec transport error into a [`FileError`].
fn op_err(what: &str, e: impl std::fmt::Display) -> FileError {
    FileError::OperationFailed(format!("{what}: {e}"))
}

/// Append a stderr frame to the capped buffer.
fn push_stderr(buf: &Mutex<Vec<u8>>, message: &[u8]) {
    if let Ok(mut buf) = buf.lock() {
        let room = STDERR_CAP.saturating_sub(buf.len());
        buf.extend_from_slice(&message[..message.len().min(room)]);
    }
}

pub(crate) type OutputStream =
    Pin<Box<dyn Stream<Item = Result<LogOutput, bollard::errors::Error>> + Send>>;

/// How a [`DockerTransferTarget`] runs a command in its container (#7360):
/// through the container runtime's exec API, or — in unit tests — a fake
/// that runs the very same argv on the host.
#[async_trait::async_trait]
pub(crate) trait ContainerExec: Send + Sync {
    /// Run `argv` to completion and return its stdout; a non-zero or unknown
    /// exit is an error carrying its stderr.
    async fn run(&self, argv: &[&str]) -> Result<String, FileError>;
    /// Start `argv` with its output attached (and its stdin, when `stdin`).
    async fn start(&self, argv: &[&str], stdin: bool) -> Result<StartedExec, FileError>;
}

/// A command [`ContainerExec::start`] started.
pub(crate) struct StartedExec {
    /// Its stdout and stderr frames, ending when it exits.
    pub(crate) output: OutputStream,
    /// Its stdin (a sink that discards when stdin was not attached).
    pub(crate) input: Pin<Box<dyn AsyncWrite + Send>>,
    /// How to learn its exit code once its output has ended.
    pub(crate) exit: Box<dyn ExecExit>,
}

/// The exit of a started command.
#[async_trait::async_trait]
pub(crate) trait ExecExit: Send + Sync {
    /// The exit code once the command has exited, or `None` when it is still
    /// unknown after a bounded wait.
    async fn exit_code(&self) -> Result<Option<i64>, FileError>;
}

/// Wait for a started command's exit code, then map a non-zero or unknown
/// code to an error carrying the captured stderr.
async fn wait_exit(exit: &dyn ExecExit, stderr: &Mutex<Vec<u8>>) -> Result<(), FileError> {
    let code = exit.exit_code().await?;
    let stderr = stderr.lock().map(|b| b.clone()).unwrap_or_default();
    check_exec_exit_code(code, &stderr)
}

/// [`ContainerExec`] over the container runtime's exec API.
struct RuntimeExec {
    client: bollard::Docker,
    container_id: String,
}

/// The exit of an exec, read back from the runtime.
struct RuntimeExit {
    client: bollard::Docker,
    exec_id: String,
}

#[async_trait::async_trait]
impl ExecExit for RuntimeExit {
    /// Poll the daemon until it records the exec's exit, for at most
    /// [`EXIT_WAIT`] after its stream ended.
    async fn exit_code(&self) -> Result<Option<i64>, FileError> {
        let deadline = tokio::time::Instant::now() + EXIT_WAIT;
        loop {
            let inspect = self
                .client
                .inspect_exec(&self.exec_id)
                .await
                .map_err(|e| op_err("Failed to inspect exec", e))?;
            if inspect.running != Some(true) || tokio::time::Instant::now() >= deadline {
                return Ok(inspect.exit_code);
            }
            tokio::time::sleep(EXIT_POLL).await;
        }
    }
}

#[async_trait::async_trait]
impl ContainerExec for RuntimeExec {
    async fn run(&self, argv: &[&str]) -> Result<String, FileError> {
        exec_command(&self.client, &self.container_id, argv.to_vec()).await
    }

    /// Create and attach a streaming exec (under the C locale).
    async fn start(&self, argv: &[&str], stdin: bool) -> Result<StartedExec, FileError> {
        let exec = self
            .client
            .create_exec(
                &self.container_id,
                CreateExecOptions {
                    attach_stdin: Some(stdin),
                    attach_stdout: Some(true),
                    attach_stderr: Some(true),
                    cmd: Some(with_c_locale(argv.to_vec())),
                    ..Default::default()
                },
            )
            .await
            .map_err(|e| op_err("Failed to create exec", e))?;
        let started = self
            .client
            .start_exec(
                &exec.id,
                Some(StartExecOptions {
                    detach: false,
                    ..Default::default()
                }),
            )
            .await
            .map_err(|e| op_err("Failed to start exec", e))?;
        match started {
            StartExecResults::Attached { output, input } => Ok(StartedExec {
                output,
                input,
                exit: Box::new(RuntimeExit {
                    client: self.client.clone(),
                    exec_id: exec.id,
                }),
            }),
            StartExecResults::Detached => Err(FileError::OperationFailed(
                "Exec started in detached mode".to_string(),
            )),
        }
    }
}

/// A container's stdout, streamed as an [`AsyncRead`] with bounded memory
/// (one daemon frame at a time). Reaching EOF does **not** mean success — the
/// process may have been killed mid-file — so the caller must [`finish`]
/// before trusting the bytes.
///
/// [`finish`]: ExecReader::finish
pub struct ExecReader {
    exit: Box<dyn ExecExit>,
    reader: Pin<Box<dyn AsyncRead + Send>>,
    stderr: Arc<Mutex<Vec<u8>>>,
}

impl ExecReader {
    fn new(exit: Box<dyn ExecExit>, output: OutputStream) -> Self {
        let stderr = Arc::new(Mutex::new(Vec::new()));
        let sink = stderr.clone();
        let stdout = output.filter_map(move |frame| {
            let item = match frame {
                Ok(LogOutput::StdOut { message }) => Some(Ok(message)),
                Ok(LogOutput::StdErr { message }) => {
                    push_stderr(&sink, &message);
                    None
                }
                Ok(_) => None,
                Err(e) => Some(Err(std::io::Error::other(e))),
            };
            std::future::ready(item)
        });
        Self {
            exit,
            reader: Box::pin(tokio_util::io::StreamReader::new(stdout)),
            stderr,
        }
    }

    /// Confirm the producing command exited `0` after its stdout hit EOF.
    pub async fn finish(self) -> Result<(), FileError> {
        wait_exit(self.exit.as_ref(), &self.stderr).await
    }
}

impl AsyncRead for ExecReader {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        self.reader.as_mut().poll_read(cx, buf)
    }
}

/// A container command's stdin, as an [`AsyncWrite`]. Call [`finish`] to
/// close stdin and confirm the command wrote everything and exited `0`.
///
/// Every write first checks whether the command has already exited (its
/// output stream ended): a `cat` that could not open its destination, or was
/// killed, fails the next write at once with its stderr — instead of the
/// write blocking on a stdin nobody reads until the stall watchdog fires.
///
/// A write can also race the command's exit: it reaches stdin after the
/// command died but before its output stream is seen to end, and stdin
/// answers with a bare broken pipe. That is read as the command having
/// exited too, so [`finish`] still reports the command's own exit code and
/// stderr (a typed "Permission denied", #9629) rather than the pipe error.
///
/// [`finish`]: ExecWriter::finish
pub struct ExecWriter {
    exit: Box<dyn ExecExit>,
    input: Pin<Box<dyn AsyncWrite + Send>>,
    output: OutputStream,
    stderr: Mutex<Vec<u8>>,
    exited: bool,
    /// Stdin refused a write, flush or close because its reader is gone:
    /// the command has exited, whether or not its output has ended yet.
    stdin_closed: bool,
}

/// Whether a stdin error means the command on the other end has gone (its
/// end of the pipe or the exec connection is closed), rather than a
/// transport failure of its own.
fn stdin_reader_gone(e: &std::io::Error) -> bool {
    matches!(
        e.kind(),
        std::io::ErrorKind::BrokenPipe | std::io::ErrorKind::ConnectionReset
    )
}

impl ExecWriter {
    fn new(
        exit: Box<dyn ExecExit>,
        input: Pin<Box<dyn AsyncWrite + Send>>,
        output: OutputStream,
    ) -> Self {
        Self {
            exit,
            input,
            output,
            stderr: Mutex::new(Vec::new()),
            exited: false,
            stdin_closed: false,
        }
    }

    /// Map a stdin `result` whose error says the command has gone to the
    /// command's early-exit error, carrying whatever stderr has arrived.
    /// Any other result passes through.
    fn stdin_result<T>(
        &mut self,
        cx: &mut Context<'_>,
        result: Poll<std::io::Result<T>>,
    ) -> Poll<std::io::Result<T>> {
        match result {
            Poll::Ready(Err(e)) if stdin_reader_gone(&e) => {
                self.stdin_closed = true;
                self.poll_exited(cx);
                Poll::Ready(Err(self.exited_error()))
            }
            other => other,
        }
    }

    /// Drain whatever output is ready without blocking; returns whether the
    /// command's output has ended (the command exited). Registers the waker
    /// so a blocked write is re-polled when the command dies.
    fn poll_exited(&mut self, cx: &mut Context<'_>) -> bool {
        while !self.exited {
            match self.output.as_mut().poll_next(cx) {
                Poll::Ready(Some(Ok(LogOutput::StdErr { message }))) => {
                    push_stderr(&self.stderr, &message);
                }
                Poll::Ready(Some(Ok(_))) => {}
                Poll::Ready(Some(Err(_)) | None) => self.exited = true,
                Poll::Pending => break,
            }
        }
        self.exited
    }

    /// The error a write returns once the command has exited early.
    fn exited_error(&self) -> std::io::Error {
        let stderr = self.stderr.lock().map(|b| b.clone()).unwrap_or_default();
        let stderr = String::from_utf8_lossy(&stderr);
        let detail = match stderr.trim() {
            "" => String::new(),
            text => format!(": {text}"),
        };
        std::io::Error::new(
            std::io::ErrorKind::BrokenPipe,
            format!("container command exited before reading all input{detail}"),
        )
    }

    /// Close stdin (EOF for the command), drain its output, and confirm it
    /// exited `0` — only then have the bytes landed in the file.
    ///
    /// A stdin that is already gone (the command exited) is not an error of
    /// its own: the command's exit code and stderr say why it stopped.
    pub async fn finish(mut self) -> Result<(), FileError> {
        if !self.stdin_closed {
            match self.input.shutdown().await {
                Ok(()) => {}
                Err(e) if stdin_reader_gone(&e) => self.stdin_closed = true,
                Err(e) => return Err(op_err("Failed to close stdin", e)),
            }
        }
        while !self.exited {
            match self.output.next().await {
                Some(Ok(LogOutput::StdErr { message })) => push_stderr(&self.stderr, &message),
                Some(Ok(_)) => {}
                // The exec connection that refused stdin may end its output
                // with an error too: the command is gone either way.
                Some(Err(_)) if self.stdin_closed => self.exited = true,
                Some(Err(e)) => return Err(op_err("Exec output error", e)),
                None => self.exited = true,
            }
        }
        wait_exit(self.exit.as_ref(), &self.stderr).await
    }
}

impl AsyncWrite for ExecWriter {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        let this = self.get_mut();
        if this.poll_exited(cx) {
            return Poll::Ready(Err(this.exited_error()));
        }
        let written = this.input.as_mut().poll_write(cx, buf);
        this.stdin_result(cx, written)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        let this = self.get_mut();
        if this.poll_exited(cx) {
            return Poll::Ready(Err(this.exited_error()));
        }
        let flushed = this.input.as_mut().poll_flush(cx);
        this.stdin_result(cx, flushed)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        let this = self.get_mut();
        let closed = this.input.as_mut().poll_shutdown(cx);
        this.stdin_result(cx, closed)
    }
}

/// A cloneable handle to one container for a background streaming transfer —
/// the Docker counterpart of an SFTP dedicated channel. It owns its own client
/// handle, so a transfer never holds the session lock and browsing stays live.
#[derive(Clone)]
pub struct DockerTransferTarget {
    container_id: String,
    exec: Arc<dyn ContainerExec>,
}

impl std::fmt::Debug for DockerTransferTarget {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DockerTransferTarget")
            .field("container_id", &self.container_id)
            .finish_non_exhaustive()
    }
}

/// Recover the streaming transfer handle from a Docker session's
/// `&dyn FileBrowser`, or `None` for any other backend.
pub fn docker_transfer_target_of(browser: &dyn FileBrowser) -> Option<DockerTransferTarget> {
    browser
        .as_any()?
        .downcast_ref::<DockerFileBrowser>()
        .map(DockerFileBrowser::transfer_target)
}

impl DockerTransferTarget {
    /// Build a target for `container_id` on `client`.
    pub fn new(client: bollard::Docker, container_id: String) -> Self {
        let exec = Arc::new(RuntimeExec {
            client,
            container_id: container_id.clone(),
        });
        Self { container_id, exec }
    }

    /// A target whose commands run through `exec` instead of the container
    /// runtime: the unit tests' seam (#7360). Only the unix tests use it:
    /// their fake runs the commands with the host's POSIX `sh`.
    #[cfg(all(test, unix))]
    pub(crate) fn with_exec(container_id: &str, exec: Arc<dyn ContainerExec>) -> Self {
        Self {
            container_id: container_id.to_string(),
            exec,
        }
    }

    /// The container this target streams into / out of.
    pub fn container_id(&self) -> &str {
        &self.container_id
    }

    /// Probe which streaming tools the container provides.
    pub async fn probe(&self) -> Result<ContainerCaps, FileError> {
        let out = self.exec.run(&["sh", "-c", PROBE_SCRIPT]).await?;
        Ok(ContainerCaps::parse(&out))
    }

    /// Size + mtime of a container file, or `None` when absent / un-stattable.
    pub async fn fingerprint(&self, path: &str) -> Option<SourceFingerprint> {
        let argv = fingerprint_argv(path);
        let out = self.exec.run(&as_strs(&argv)).await.ok()?;
        parse_fingerprint(&out)
    }

    /// Size of a container file, or `None` when absent / unmeasurable.
    pub async fn file_size(&self, path: &str) -> Option<u64> {
        let argv = size_argv(path);
        let out = self.exec.run(&as_strs(&argv)).await.ok()?;
        parse_size(&out)
    }

    /// Shorten a container file to `len` bytes and confirm the new size — how
    /// a resumed upload drops the bytes a crash left past its last checkpoint
    /// (#5611). Fails when the container can neither `truncate` nor `dd`, or
    /// the file does not hold `len` bytes afterwards.
    pub async fn truncate_file(&self, path: &str, len: u64) -> Result<(), FileError> {
        let argv = truncate_argv(path, len);
        self.exec.run(&as_strs(&argv)).await?;
        match self.file_size(path).await {
            Some(size) if size == len => Ok(()),
            other => Err(FileError::OperationFailed(format!(
                "container file holds {other:?} bytes after the trim, expected {len}"
            ))),
        }
    }

    /// The real spelling of `path` inside the container (symlinks, `.` and
    /// `..` resolved; a missing final name resolves through its parent), or
    /// `None` when it cannot be resolved (#5330).
    pub async fn resolve_path(&self, path: &str) -> Option<String> {
        let argv = ["sh", "-c", RESOLVE_PATH_SCRIPT, "sh", path];
        let out = self.exec.run(&argv).await.ok()?;
        parse_resolved_path(&out)
    }

    /// Whether anything (a file, a folder, a link, even a dangling one) is at
    /// `path`: `Some(false)` only when the container says it is missing,
    /// `None` when it cannot be asked. How a cancelled upload tells a file it
    /// created from one the user had (#7299).
    pub async fn exists(&self, path: &str) -> Option<bool> {
        let argv = ["sh", "-c", FILE_KIND_SCRIPT, "sh", path];
        let out = self.exec.run(&argv).await.ok()?;
        parse_existence(&out)
    }

    /// The `rwx` bits of a container file, which a file a transfer creates
    /// from it carries (#7727). `None` when it is not a regular file or the
    /// container cannot tell.
    pub async fn mode(&self, path: &str) -> Option<u32> {
        let out = self
            .exec
            .run(&["sh", "-c", MODE_SCRIPT, "sh", path])
            .await
            .ok()?;
        parse_mode(&out)
    }

    /// Give a container file the bits `mode` (`chmod`).
    pub async fn set_mode(&self, path: &str, mode: u32) -> Result<(), FileError> {
        let mode = format!("{mode:o}");
        self.exec.run(&["chmod", &mode, "--", path]).await?;
        Ok(())
    }

    /// Make a container file owner-only before any byte is written to it
    /// (#7727): created so when missing, narrowed when there.
    pub async fn make_private(&self, path: &str) -> Result<(), FileError> {
        self.exec
            .run(&["sh", "-c", MAKE_PRIVATE_SCRIPT, "sh", path])
            .await?;
        Ok(())
    }

    /// Remove a container file (best-effort partial cleanup; missing is fine).
    pub async fn remove_file(&self, path: &str) -> Result<(), FileError> {
        let argv = remove_argv(path);
        self.exec.run(&as_strs(&argv)).await?;
        Ok(())
    }

    /// Decide how an upload to `dest` writes it, before any byte is written
    /// (#7360). `partial` is the hidden sibling a staged upload writes; it is
    /// created (empty, or kept when a resumed upload already wrote it) to
    /// prove the folder lets us.
    ///
    /// Never fails: a relative path, or anything it cannot establish, writes
    /// in place. An in-place plan asks [`exists`](Self::exists) whether
    /// something is already there (#7299), so a cancel removes the
    /// destination only when the upload created it; unknown counts as there.
    pub async fn plan_upload(&self, dest: &str, partial: &str) -> UploadPlan {
        if dest.starts_with('/') && partial.starts_with('/') {
            match self
                .exec
                .run(&["sh", "-c", PLAN_UPLOAD_SCRIPT, "sh", dest, partial])
                .await
            {
                Ok(out) if parse_replace_plan(&out) == UploadPlan::Staged => {
                    return UploadPlan::Staged
                }
                Ok(_) => {}
                Err(e) => {
                    tracing::debug!(error = %e, "could not plan the container upload; writing in place");
                }
            }
        }
        UploadPlan::InPlace {
            existed: self.exists(dest).await != Some(false),
        }
    }

    /// Move the finished `partial` over `dest` in one step (#7360), giving it
    /// the mode (and, where allowed, the owner) of the file it replaces
    /// first. A `dest` that has since become a symbolic link, a directory, a
    /// special file or a file with another hard link is refused with
    /// [`FileError::NotSupported`] (#7375). On any error `dest` is unchanged
    /// and `partial` is still there.
    pub async fn replace_with(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        self.exec
            .run(&["sh", "-c", REPLACE_SCRIPT, "sh", partial, dest])
            .await
            .and_then(|out| parse_replace_outcome(&out))
    }

    /// Start streaming `path` from byte `offset` (needs
    /// [`ContainerCaps::offset_read`] when `offset > 0`).
    pub async fn open_read(&self, path: &str, offset: u64) -> Result<ExecReader, FileError> {
        let argv = read_argv(path, offset);
        let started = self.exec.start(&as_strs(&argv), false).await?;
        Ok(ExecReader::new(started.exit, started.output))
    }

    /// Start writing `path` from stdin — appending to the existing file, or
    /// creating/truncating it.
    pub async fn open_write(&self, path: &str, append: bool) -> Result<ExecWriter, FileError> {
        let argv = write_argv(path, append);
        let started = self.exec.start(&as_strs(&argv), true).await?;
        Ok(ExecWriter::new(started.exit, started.input, started.output))
    }
}

/// Print how an upload over `$1` would write it (#9214), changing nothing:
/// `inplace` when `$1` is a symbolic link, not a plain file, has more than
/// one hard link, or the container lacks `mv` or a writable folder for the
/// partial (the checks of [`PLAN_UPLOAD_SCRIPT`], without creating the
/// partial); `staged` otherwise. The folder is `$1` up to its last `/`.
const PREVIEW_UPLOAD_SCRIPT: &str = r#"if [ -L "$1" ]; then echo inplace; exit 0; fi
if [ -e "$1" ]; then
  [ -f "$1" ] || { echo inplace; exit 0; }
  n=$(stat -c %h -- "$1" 2>/dev/null || stat -f %l -- "$1" 2>/dev/null)
  case $n in ''|*[!0-9]*) ;; *) [ "$n" -gt 1 ] && { echo inplace; exit 0; } ;; esac
fi
command -v mv >/dev/null 2>&1 || { echo inplace; exit 0; }
d="${1%/*}"
[ -n "$d" ] || d=/
if [ -w "$d" ]; then echo staged; else echo inplace; fi
exit 0"#;

/// Parse [`PREVIEW_UPLOAD_SCRIPT`] output. Anything unexpected is unknown.
/// Pure.
fn parse_replace_preview(output: &str) -> ReplacePreview {
    match output.trim() {
        "staged" => ReplacePreview::Staged,
        "inplace" => ReplacePreview::InPlace,
        _ => ReplacePreview::Unknown,
    }
}

impl DockerTransferTarget {
    /// Tell, without changing anything in the container, how an upload over
    /// `dest` would write it (#9214): the conflict question asks before the
    /// user confirms "Upload and replace", where
    /// [`plan_upload`](Self::plan_upload) cannot run (it creates the
    /// partial). A relative path, or a container that cannot answer, is
    /// [`ReplacePreview::Unknown`].
    pub async fn preview_upload(&self, dest: &str) -> ReplacePreview {
        if !dest.starts_with('/') {
            return ReplacePreview::Unknown;
        }
        match self
            .exec
            .run(&["sh", "-c", PREVIEW_UPLOAD_SCRIPT, "sh", dest])
            .await
        {
            Ok(out) => parse_replace_preview(&out),
            Err(e) => {
                tracing::debug!(error = %e, "could not preview the container upload");
                ReplacePreview::Unknown
            }
        }
    }
}

// ── Offset-addressed access (#3587) ────────────────────────────────

impl DockerTransferTarget {
    /// Read at most `len` bytes of `path` from `offset` through one bounded
    /// exec (`head -c`, after `tail -c +N` past byte zero). A pipeline's exit
    /// status is only `head`'s, so a short slice — which claims the end of the
    /// file — is confirmed against the file's size: a killed `tail`, a missing
    /// file or a missing tool fails instead of looking like the end.
    pub async fn read_range(
        &self,
        path: &str,
        offset: u64,
        len: u32,
    ) -> Result<Vec<u8>, FileError> {
        use tokio::io::AsyncReadExt;
        let argv = read_slice_argv(path, offset, len);
        let started = self.exec.start(&as_strs(&argv), false).await?;
        let mut reader = ExecReader::new(started.exit, started.output);
        let mut data = Vec::with_capacity(len as usize);
        (&mut reader)
            .take(u64::from(len))
            .read_to_end(&mut data)
            .await
            .map_err(|e| op_err("Failed to read container file", e))?;
        reader.finish().await?;
        if data.len() < len as usize {
            let end = offset + data.len() as u64;
            match self.file_size(path).await {
                Some(size) if size == end => {}
                Some(size) => {
                    return Err(FileError::OperationFailed(format!(
                        "{path}: short read at {end} of {size} bytes"
                    )))
                }
                None => {
                    return Err(FileError::OperationFailed(format!(
                        "{path}: cannot read the container file"
                    )))
                }
            }
        }
        Ok(data)
    }

    /// Write `data` to `path` at `offset`: create/truncate at zero, otherwise
    /// append once `wc -c` confirms the file holds exactly `offset` bytes.
    pub async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError> {
        if offset > 0 {
            let present = self.file_size(path).await.ok_or_else(|| {
                FileError::OperationFailed(format!(
                    "{path}: cannot measure the destination to append at {offset}"
                ))
            })?;
            if present != offset {
                return Err(crate::files::ranged::offset_mismatch(path, present, offset));
            }
        }
        let mut writer = self.open_write(path, offset > 0).await?;
        writer
            .write_all(data)
            .await
            .map_err(|e| op_err("Failed to write container file", e))?;
        writer.finish().await
    }
}

/// The Docker browser's offset-addressed access (#3587): what an agent-hosted
/// Docker session's queued transfer moves through, one exec per slice.
#[async_trait::async_trait]
impl crate::files::RangedFileAccess for DockerFileBrowser {
    async fn read_range(&self, path: &str, offset: u64, len: u32) -> Result<Vec<u8>, FileError> {
        self.transfer_target().read_range(path, offset, len).await
    }

    async fn write_range(&self, path: &str, offset: u64, data: &[u8]) -> Result<(), FileError> {
        self.transfer_target().write_range(path, offset, data).await
    }

    /// Shorten a regular container file (#5736): a symlink, directory or
    /// special file is refused, a `len` past the current size never extends
    /// it, and the trim is confirmed by measuring the size again.
    async fn shorten(&self, path: &str, len: u64) -> Result<u64, FileError> {
        let target = self.transfer_target();
        let argv = ["sh", "-c", FILE_KIND_SCRIPT, "sh", path];
        let kind = target.exec.run(&argv).await?;
        match parse_file_kind(&kind) {
            FileKind::Regular => {}
            FileKind::Missing => return Err(FileError::NotFound(path.to_string())),
            FileKind::NotRegular => return Err(crate::files::ranged::shorten_not_regular(path)),
        }
        let present = target.file_size(path).await.ok_or_else(|| {
            FileError::OperationFailed(format!("{path}: cannot measure the file"))
        })?;
        if len > present {
            return Err(crate::files::ranged::shorten_would_extend(
                path, present, len,
            ));
        }
        target.truncate_file(path, len).await?;
        Ok(len)
    }

    /// How an upload through an agent writes `dest` (#7375): what the session
    /// daemon of an agent-hosted Docker session answers a
    /// `connection.files.rename` plan with. The decision a direct Docker
    /// upload takes ([`DockerTransferTarget::plan_upload`]): staged when
    /// `dest` is missing or a plain file with one name and its folder takes
    /// the partial, in place otherwise. Never fails: what the container
    /// cannot answer writes in place over a file taken to exist.
    async fn replace_plan(
        &self,
        dest: &str,
        partial: &str,
    ) -> Result<crate::files::ReplacePlan, FileError> {
        Ok(self.transfer_target().plan_upload(dest, partial).await)
    }

    /// Move the finished partial over `dest` with `mv -f` inside the
    /// container (#7375), keeping the mode and, where allowed, the owner of
    /// the file it replaces. On any error `dest` is unchanged.
    async fn replace_file(&self, partial: &str, dest: &str) -> Result<(), FileError> {
        self.transfer_target().replace_with(partial, dest).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A hostile path: quotes, `$(...)`, backticks, `;`, spaces, newline, and
    /// a leading dash — every shell metacharacter class at once.
    const HOSTILE: &str = "-x '$(rm -rf /)`id`; echo \"pwn\"\n.bin";

    #[test]
    fn mode_output_is_the_carried_rwx_bits() {
        assert_eq!(parse_mode("600\n"), Some(0o600));
        assert_eq!(parse_mode("4755"), Some(0o755));
        assert_eq!(parse_mode(""), None);
        assert_eq!(parse_mode("rw-"), None);
    }

    #[test]
    fn file_kind_output_is_parsed_conservatively() {
        assert_eq!(parse_file_kind("file\n"), FileKind::Regular);
        assert_eq!(parse_file_kind("missing\n"), FileKind::Missing);
        assert_eq!(parse_file_kind("link\n"), FileKind::NotRegular);
        assert_eq!(parse_file_kind("other\n"), FileKind::NotRegular);
        assert_eq!(parse_file_kind(""), FileKind::NotRegular);
    }

    #[test]
    fn existence_output_is_never_read_as_missing_by_mistake() {
        assert_eq!(parse_existence("file\n"), Some(true));
        assert_eq!(parse_existence("link\n"), Some(true));
        assert_eq!(parse_existence("other\n"), Some(true));
        assert_eq!(parse_existence("missing\n"), Some(false));
        assert_eq!(parse_existence(""), None);
        assert_eq!(parse_existence("sh: not found"), None);
    }

    #[test]
    fn probe_output_parses_every_capability() {
        let caps = ContainerCaps::parse("cat\ntail\nstat\nwc\n");
        assert_eq!(
            caps,
            ContainerCaps {
                cat: true,
                offset_read: true,
                stat: true,
                size: true,
            }
        );
    }

    #[test]
    fn probe_output_missing_tools_are_absent() {
        let caps = ContainerCaps::parse("cat\nwc\n");
        assert!(caps.cat && caps.size);
        assert!(!caps.offset_read && !caps.stat);
        assert_eq!(ContainerCaps::parse(""), ContainerCaps::default());
    }

    #[test]
    fn fresh_read_streams_whole_file_via_redirect() {
        assert_eq!(
            read_argv("/tmp/a b.bin", 0),
            ["sh", "-c", READ_ALL_SCRIPT, "sh", "/tmp/a b.bin"]
        );
    }

    #[test]
    fn offset_read_uses_one_based_tail() {
        // Skipping 1000 bytes starts at the 1001st byte.
        assert_eq!(
            read_argv("/f", 1000),
            ["sh", "-c", READ_FROM_SCRIPT, "sh", "/f", "1001"]
        );
        assert_eq!(read_argv("/f", 1)[5], "2");
    }

    #[test]
    fn write_argv_selects_truncate_or_append() {
        assert_eq!(write_argv("/f", false)[2], WRITE_SCRIPT);
        assert_eq!(write_argv("/f", true)[2], APPEND_SCRIPT);
        assert!(WRITE_SCRIPT.contains("cat > \"$1\""));
        assert!(APPEND_SCRIPT.contains("cat >> \"$1\""));
    }

    #[test]
    fn hostile_paths_are_passed_as_a_single_positional_argument() {
        for argv in [
            read_argv(HOSTILE, 0),
            read_argv(HOSTILE, 7),
            read_slice_argv(HOSTILE, 0, 16),
            read_slice_argv(HOSTILE, 9, 16),
            write_argv(HOSTILE, false),
            write_argv(HOSTILE, true),
            size_argv(HOSTILE),
            truncate_argv(HOSTILE, 5),
        ] {
            // The path is exactly one argv element after the `sh` $0 marker,
            // and the script itself never contains it.
            assert_eq!(argv[..2], ["sh", "-c"]);
            assert_eq!(argv[3], "sh");
            assert_eq!(argv[4], HOSTILE);
            assert!(!argv[2].contains(HOSTILE));
        }
        assert_eq!(
            fingerprint_argv(HOSTILE).last().map(String::as_str),
            Some(HOSTILE)
        );
        assert_eq!(remove_argv(HOSTILE), ["rm", "-f", "--", HOSTILE]);
    }

    #[test]
    fn scripts_only_reference_quoted_positionals() {
        for script in [
            READ_ALL_SCRIPT,
            READ_FROM_SCRIPT,
            WRITE_SCRIPT,
            APPEND_SCRIPT,
            SIZE_SCRIPT,
            READ_SLICE_SCRIPT,
            TRUNCATE_SCRIPT,
            MODE_SCRIPT,
            MAKE_PRIVATE_SCRIPT,
        ] {
            // Every `$` is a quoted positional (`"$1"` / `"+$2"` / `"$3"`), so
            // no path byte is ever word-split, globbed, or evaluated.
            for (i, _) in script.match_indices('$') {
                let next = &script[i + 1..i + 2];
                assert!(next == "1" || next == "2" || next == "3", "{script}");
                assert_eq!(&script[i + 2..i + 3], "\"", "{script}");
            }
        }
    }

    /// An agent-hosted Docker session plans and swaps through its browser
    /// (#7375). A container it cannot reach answers the plan with an in-place
    /// write over a file taken to exist, so a cancel never removes what may
    /// be the user's file, and the swap fails without being "not supported".
    #[tokio::test]
    async fn the_browser_plans_in_place_over_an_existing_file_when_unreachable() {
        use crate::files::{RangedFileAccess, ReplacePlan};
        let client = bollard::Docker::connect_with_http(
            "http://127.0.0.1:1",
            1,
            bollard::API_DEFAULT_VERSION,
        )
        .expect("client");
        let browser = DockerFileBrowser::new(client, "c".to_string());
        let plan = browser
            .replace_plan("/srv/a.txt", "/srv/.a.txt.t.termihub-part")
            .await
            .expect("the plan never fails");
        assert_eq!(plan, ReplacePlan::InPlace { existed: true });
        let err = browser
            .replace_file("/srv/.a.txt.t.termihub-part", "/srv/a.txt")
            .await
            .expect_err("nothing to run the swap in");
        assert!(!matches!(err, FileError::NotSupported), "{err}");
    }

    #[test]
    fn a_slice_reads_from_a_one_based_offset_for_a_bounded_length() {
        let argv = read_slice_argv("/f", 0, 4096);
        assert_eq!(argv[5..], ["1", "4096"]);
        let argv = read_slice_argv("/f", 262_144, 4096);
        assert_eq!(argv[5..], ["262145", "4096"]);
        assert!(READ_SLICE_SCRIPT.contains(r#"head -c "$3""#));
    }

    /// The trim script really shortens a file to `$2` bytes — through
    /// `truncate` and through the `dd` fallback — and leaves a hostile name
    /// intact (#5611). Runs the script with the host's `sh`.
    #[cfg(unix)]
    #[test]
    fn truncate_script_shortens_the_file_with_truncate_or_dd() {
        let dir = tempfile::tempdir().expect("tempdir");
        let home = tempfile::tempdir().expect("scratch home");
        let file = dir.path().join("-x '$(id)`id`; \"q\" .part");
        for (label, path) in [("truncate", "/usr/bin:/bin"), ("dd", "")] {
            std::fs::write(&file, b"0123456789").expect("seed");
            let argv = truncate_argv(file.to_str().expect("utf8"), 4);
            let mut cmd = std::process::Command::new("/bin/sh");
            cmd.args(&argv[1..]).env_clear().env("HOME", home.path());
            if path.is_empty() {
                // No `truncate` on PATH: only the absolute `dd` fallback runs.
                let bin = tempfile::tempdir().expect("bin dir");
                let dd = which_dd();
                std::os::unix::fs::symlink(dd, bin.path().join("dd")).expect("link dd");
                cmd.env("PATH", bin.path());
                let status = cmd.status().expect("run sh");
                assert!(status.success(), "{label}");
            } else {
                cmd.env("PATH", path);
                assert!(cmd.status().expect("run sh").success(), "{label}");
            }
            assert_eq!(std::fs::read(&file).expect("read"), b"0123", "{label}");
        }
    }

    #[cfg(unix)]
    fn which_dd() -> &'static str {
        ["/bin/dd", "/usr/bin/dd"]
            .into_iter()
            .find(|p| std::path::Path::new(p).exists())
            .expect("dd on the host")
    }

    #[test]
    fn fingerprint_parses_size_and_mtime() {
        assert_eq!(
            parse_fingerprint("1048576 1700000000\n"),
            Some(SourceFingerprint {
                size: 1_048_576,
                mtime: Some(1_700_000_000),
            })
        );
        assert_eq!(parse_fingerprint(""), None);
        assert_eq!(parse_fingerprint("abc 1"), None);
        assert_eq!(parse_fingerprint("12"), None);
    }

    #[test]
    fn size_parses_busybox_padding() {
        assert_eq!(parse_size("   4096\n"), Some(4096));
        assert_eq!(parse_size("0"), Some(0));
        assert_eq!(parse_size(""), None);
        assert_eq!(parse_size("wc: can't open"), None);
    }

    #[test]
    fn stderr_buffer_is_capped() {
        let buf = Mutex::new(Vec::new());
        push_stderr(&buf, &vec![b'x'; STDERR_CAP + 100]);
        push_stderr(&buf, b"more");
        assert_eq!(buf.lock().expect("lock").len(), STDERR_CAP);
    }

    fn offline_client() -> bollard::Docker {
        bollard::Docker::connect_with_http("http://127.0.0.1:1", 1, bollard::API_DEFAULT_VERSION)
            .expect("client")
    }

    /// An exit that reports success at once.
    struct ExitedOk;

    #[async_trait::async_trait]
    impl ExecExit for ExitedOk {
        async fn exit_code(&self) -> Result<Option<i64>, FileError> {
            Ok(Some(0))
        }
    }

    fn exited_ok() -> Box<dyn ExecExit> {
        Box::new(ExitedOk)
    }

    #[test]
    fn transfer_target_is_recovered_only_from_a_docker_browser() {
        let docker = DockerFileBrowser::new(offline_client(), "c0ffee".into());
        let target = docker_transfer_target_of(&docker).expect("docker browser");
        assert_eq!(target.container_id(), "c0ffee");
        let local = crate::files::local::LocalFileBrowser;
        assert!(docker_transfer_target_of(&local).is_none());
    }

    #[tokio::test]
    async fn exec_writer_fails_fast_with_stderr_once_the_command_exited() {
        let frames: Vec<Result<LogOutput, bollard::errors::Error>> = vec![Ok(LogOutput::StdErr {
            message: b"sh: can't create /nope/x: nonexistent directory\n"
                .to_vec()
                .into(),
        })];
        let output: OutputStream = Box::pin(futures_util::stream::iter(frames));
        let mut writer = ExecWriter::new(exited_ok(), Box::pin(tokio::io::sink()), output);
        let err = writer.write_all(b"data").await.expect_err("exited early");
        assert_eq!(err.kind(), std::io::ErrorKind::BrokenPipe);
        assert!(err.to_string().contains("nonexistent directory"), "{err}");
    }

    /// A stdin whose reader is gone: every write, flush and close fails
    /// with a bare broken pipe, as a pipe or exec connection does once the
    /// command exited.
    struct GoneStdin;

    impl AsyncWrite for GoneStdin {
        fn poll_write(
            self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
            _buf: &[u8],
        ) -> Poll<std::io::Result<usize>> {
            Poll::Ready(Err(std::io::ErrorKind::BrokenPipe.into()))
        }

        fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            Poll::Ready(Err(std::io::ErrorKind::BrokenPipe.into()))
        }

        fn poll_shutdown(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            Poll::Ready(Err(std::io::ErrorKind::BrokenPipe.into()))
        }
    }

    /// An exit that reports code 2, as `sh` does when its redirect fails.
    struct ExitedTwo;

    #[async_trait::async_trait]
    impl ExecExit for ExitedTwo {
        async fn exit_code(&self) -> Result<Option<i64>, FileError> {
            Ok(Some(2))
        }
    }

    /// Output whose stderr arrives only after the first poll found nothing:
    /// the end of the command's output is noticed after its stdin broke.
    fn late_stderr(message: &'static [u8]) -> OutputStream {
        let mut polled = false;
        let mut frames = vec![Ok(LogOutput::StdErr {
            message: message.to_vec().into(),
        })]
        .into_iter();
        Box::pin(futures_util::stream::poll_fn(move |cx| {
            if !polled {
                polled = true;
                cx.waker().wake_by_ref();
                return Poll::Pending;
            }
            Poll::Ready(frames.next())
        }))
    }

    /// A write that races the command's exit gets a bare broken pipe from
    /// stdin before the end of the output is seen; the copy must still fail
    /// with the command's own typed cause, not a retryable pipe error (#9629).
    #[tokio::test]
    async fn exec_writer_types_a_broken_stdin_by_the_commands_exit() {
        let output = late_stderr(b"sh: 1: cannot create /ro/x: Permission denied\n");
        let mut writer = ExecWriter::new(Box::new(ExitedTwo), Box::pin(GoneStdin), output);
        let write = writer.write_all(b"data").await.expect_err("stdin is gone");
        assert_eq!(write.kind(), std::io::ErrorKind::BrokenPipe);
        let err = writer.finish().await.expect_err("the command failed");
        assert!(matches!(err, FileError::PermissionDenied(_)), "{err:?}");
        let failure = crate::files::transfer::TransferFailure::from_file_error(
            &err,
            crate::files::transfer::TransferSide::Remote,
        );
        assert!(!failure.retry_may_help(), "{failure:?}");
    }

    /// Closing a stdin that is already gone is not an error of its own: the
    /// exit code and stderr decide.
    #[tokio::test]
    async fn exec_writer_finish_reads_the_exit_when_closing_stdin_fails() {
        let output = late_stderr(b"cat: /ro/x: Permission denied\n");
        let writer = ExecWriter::new(Box::new(ExitedTwo), Box::pin(GoneStdin), output);
        let err = writer.finish().await.expect_err("the command failed");
        assert!(matches!(err, FileError::PermissionDenied(_)), "{err:?}");
    }

    #[tokio::test]
    async fn exec_writer_passes_writes_through_while_the_command_runs() {
        let output: OutputStream = Box::pin(futures_util::stream::pending());
        let mut writer = ExecWriter::new(exited_ok(), Box::pin(tokio::io::sink()), output);
        writer.write_all(b"data").await.expect("write");
        writer.flush().await.expect("flush");
    }

    #[tokio::test]
    async fn exec_reader_yields_stdout_only_and_captures_stderr() {
        use tokio::io::AsyncReadExt;
        let frames: Vec<Result<LogOutput, bollard::errors::Error>> = vec![
            Ok(LogOutput::StdOut {
                message: b"hello ".to_vec().into(),
            }),
            Ok(LogOutput::StdErr {
                message: b"warn".to_vec().into(),
            }),
            Ok(LogOutput::StdOut {
                message: b"world".to_vec().into(),
            }),
        ];
        let output: OutputStream = Box::pin(futures_util::stream::iter(frames));
        let mut reader = ExecReader::new(exited_ok(), output);
        let mut out = Vec::new();
        reader.read_to_end(&mut out).await.expect("read");
        assert_eq!(out, b"hello world");
        assert_eq!(reader.stderr.lock().expect("lock").as_slice(), b"warn");
    }
}

#[cfg(all(test, unix))]
#[path = "transfer_resolve_tests.rs"]
mod resolve_tests;

#[cfg(all(test, unix))]
#[path = "host_exec_tests.rs"]
pub(crate) mod host_exec;

#[cfg(all(test, unix))]
#[path = "replace_preview_tests.rs"]
mod replace_preview_tests;
