//! A fake container exec for unit tests (#7360): it runs the very argv a
//! [`DockerTransferTarget`](super::DockerTransferTarget) would send to the
//! container runtime, but as a process on the host, against a scratch folder.
//! The transfer scripts are POSIX `sh`, so the host's `sh`, `cat`, `mv`,
//! `stat` and `wc` stand in for a container's busybox or coreutils.
//!
//! Every write into a started command's stdin passes through a [`WriteGate`],
//! so a test can hold an upload mid-write and cancel it deterministically.

use std::future::Future;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use bollard::container::LogOutput;
use tokio::io::{AsyncReadExt, AsyncWrite};
use tokio::process::{Child, Command};

use super::{check_exec_exit_code, ContainerExec, ExecExit, OutputStream, StartedExec};
use crate::errors::FileError;

/// The `PATH` the fake commands run with: system tools only.
const HOST_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";

/// Holds, and counts, the writes into started commands' stdin.
#[derive(Default)]
pub(crate) struct WriteGate {
    hold: AtomicBool,
    writes: AtomicUsize,
}

impl WriteGate {
    /// Hold (`true`) or release (`false`) every write.
    pub(crate) fn hold(&self, hold: bool) {
        self.hold.store(hold, Ordering::SeqCst);
    }

    /// How many writes were attempted, held ones included.
    pub(crate) fn writes(&self) -> usize {
        self.writes.load(Ordering::SeqCst)
    }
}

/// A [`ContainerExec`] that runs each command on the host.
#[derive(Default)]
pub(crate) struct HostExec {
    /// The gate every started command's stdin passes through.
    pub(crate) gate: Arc<WriteGate>,
    /// The argv of every command run or started, in order.
    pub(crate) commands: Mutex<Vec<Vec<String>>>,
}

impl HostExec {
    fn command(&self, argv: &[&str]) -> Result<Command, FileError> {
        self.commands
            .lock()
            .expect("command log")
            .push(argv.iter().map(|a| a.to_string()).collect());
        let (program, args) = argv
            .split_first()
            .ok_or_else(|| FileError::OperationFailed("empty argv".to_string()))?;
        let mut cmd = Command::new(program);
        cmd.args(args)
            .env_clear()
            .env("PATH", HOST_PATH)
            .env("LC_ALL", "C")
            .env("LANG", "C");
        Ok(cmd)
    }

    /// Whether any command removed `path`.
    pub(crate) fn removed(&self, path: &str) -> bool {
        self.commands
            .lock()
            .expect("command log")
            .iter()
            .any(|argv| argv.first().is_some_and(|p| p == "rm") && argv.iter().any(|a| a == path))
    }
}

#[async_trait::async_trait]
impl ContainerExec for HostExec {
    async fn run(&self, argv: &[&str]) -> Result<String, FileError> {
        let out = self
            .command(argv)?
            .stdin(Stdio::null())
            .output()
            .await
            .map_err(|e| FileError::OperationFailed(format!("spawn: {e}")))?;
        check_exec_exit_code(out.status.code().map(i64::from), &out.stderr)?;
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }

    async fn start(&self, argv: &[&str], stdin: bool) -> Result<StartedExec, FileError> {
        let mut child = self
            .command(argv)?
            .stdin(if stdin { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| FileError::OperationFailed(format!("spawn: {e}")))?;
        let input: Pin<Box<dyn AsyncWrite + Send>> = match child.stdin.take() {
            Some(pipe) => Box::pin(GatedStdin {
                pipe: Some(pipe),
                gate: self.gate.clone(),
                wait: None,
            }),
            None => Box::pin(tokio::io::sink()),
        };
        let output = output_frames(&mut child);
        Ok(StartedExec {
            output,
            input,
            exit: Box::new(HostExit(tokio::sync::Mutex::new(child))),
        })
    }
}

/// The child's stdout and stderr as daemon-style frames, ending once both
/// pipes are closed.
fn output_frames(child: &mut Child) -> OutputStream {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    if let Some(mut out) = child.stdout.take() {
        let tx = tx.clone();
        tokio::spawn(async move {
            let mut buf = vec![0u8; 64 * 1024];
            while let Ok(n @ 1..) = out.read(&mut buf).await {
                let message = buf[..n].to_vec().into();
                let _ = tx.send(Ok(LogOutput::StdOut { message }));
            }
        });
    }
    if let Some(mut err) = child.stderr.take() {
        tokio::spawn(async move {
            let mut buf = vec![0u8; 4096];
            while let Ok(n @ 1..) = err.read(&mut buf).await {
                let message = buf[..n].to_vec().into();
                let _ = tx.send(Ok(LogOutput::StdErr { message }));
            }
        });
    }
    Box::pin(tokio_stream_from(rx))
}

/// An unbounded receiver as a stream.
fn tokio_stream_from<T: Send + 'static>(
    mut rx: tokio::sync::mpsc::UnboundedReceiver<T>,
) -> impl futures_util::Stream<Item = T> + Send {
    futures_util::stream::poll_fn(move |cx| rx.poll_recv(cx))
}

/// A host child's exit.
struct HostExit(tokio::sync::Mutex<Child>);

#[async_trait::async_trait]
impl ExecExit for HostExit {
    async fn exit_code(&self) -> Result<Option<i64>, FileError> {
        let status = self
            .0
            .lock()
            .await
            .wait()
            .await
            .map_err(|e| FileError::OperationFailed(format!("wait: {e}")))?;
        Ok(status.code().map(i64::from))
    }
}

/// A child's stdin behind a [`WriteGate`].
struct GatedStdin {
    /// `None` once shut down: dropping the pipe is what closes it (a tokio
    /// `ChildStdin` shutdown alone leaves it open).
    pipe: Option<tokio::process::ChildStdin>,
    gate: Arc<WriteGate>,
    wait: Option<Pin<Box<tokio::time::Sleep>>>,
}

impl AsyncWrite for GatedStdin {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        if self.wait.is_none() {
            self.gate.writes.fetch_add(1, Ordering::SeqCst);
        }
        while self.gate.hold.load(Ordering::SeqCst) {
            let wait = self
                .wait
                .get_or_insert_with(|| Box::pin(tokio::time::sleep(Duration::from_millis(5))));
            match wait.as_mut().poll(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(()) => {
                    self.wait = Some(Box::pin(tokio::time::sleep(Duration::from_millis(5))))
                }
            }
        }
        self.wait = None;
        match self.pipe.as_mut() {
            Some(pipe) => Pin::new(pipe).poll_write(cx, buf),
            None => Poll::Ready(Err(std::io::ErrorKind::BrokenPipe.into())),
        }
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.pipe.as_mut() {
            Some(pipe) => Pin::new(pipe).poll_flush(cx),
            None => Poll::Ready(Ok(())),
        }
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        if let Some(pipe) = self.pipe.as_mut() {
            std::task::ready!(Pin::new(pipe).poll_flush(cx))?;
        }
        self.pipe = None;
        Poll::Ready(Ok(()))
    }
}
