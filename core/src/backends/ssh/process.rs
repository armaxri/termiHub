//! SSH process listing + termination (PROD-0028).
//!
//! A remote host reachable over SSH is a Linux-like target, so its process
//! table and kills are gathered exactly like the SSH monitoring stats — running
//! a command over an SSH exec channel and parsing the output. The only
//! SSH-specific part is *how* the command runs; the `ps` parsing, the kill-signal
//! mapping, and the kill-result classification are all provided by the shared
//! [`ExecProcessManager`](crate::monitoring::ExecProcessManager).
//!
//! The exec channel runs on the tab's own connection when the shell lent it
//! (#7424), so a one-time-code host is never asked for a second code.
//! Otherwise it is opened on a dedicated SSH session cached behind an
//! `Arc<Mutex<Option<…>>>` (mirroring [`SftpFileBrowser`](super::SftpFileBrowser)):
//! the first list/kill connects, and subsequent operations reuse the same
//! authenticated session so a 5-second process-table refresh does not re-run the
//! SSH handshake (and never re-prompts for credentials) each tick. A transport
//! failure drops the cached session and reconnects once.

use std::sync::{Arc, Weak};

use tokio::sync::Mutex;

use crate::config::SshConfig;
use crate::errors::CoreError;
use crate::monitoring::{ExecProcessManager, ProcessCommandOutput, ProcessExecSource};

use super::exec::ssh_exec_with_stdin;
use super::handler::SshSession;
use super::side_session::{unattended_side_login, LentSession, OwnLogin};

/// A [`ProcessExecSource`] that runs commands over the tab's own connection
/// when it is lent one (#7424), else over a cached login of its own.
struct SshProcessExecSource {
    config: SshConfig,
    state: Arc<Mutex<Option<OwnLogin>>>,
    /// The connection name scoped around the connect that built this source
    /// (#5943): its own later login's host-key prompt names it.
    prompt_connection_name: Option<String>,
    /// The tab's own authenticated connection, when the shell lent it.
    lent: Option<LentSession>,
}

impl SshProcessExecSource {
    fn new(config: SshConfig, session: Option<Weak<SshSession>>) -> Self {
        Self {
            config,
            state: Arc::new(Mutex::new(None)),
            prompt_connection_name: super::prompt_owner::current_prompt_connection_name(),
            lent: session.map(LentSession::new),
        }
    }

    /// Establish a login of its own, never prompting (#7424).
    async fn connect(&self) -> Result<OwnLogin, CoreError> {
        unattended_side_login(&self.config, self.prompt_connection_name.as_deref(), None).await
    }
}

/// Convert a captured SSH exec result into the transport-agnostic
/// [`ProcessCommandOutput`] the shared manager classifies.
fn to_command_output(output: super::exec::SshExecOutput) -> ProcessCommandOutput {
    ProcessCommandOutput {
        stdout: output.stdout,
        stderr: output.stderr,
        exit_status: Some(output.exit_status),
    }
}

#[async_trait::async_trait]
impl ProcessExecSource for SshProcessExecSource {
    async fn exec(&self, command: &str) -> Result<ProcessCommandOutput, CoreError> {
        // The tab's own connection: no login at all, and none once it ended.
        if let Some(lent) = &self.lent {
            let session = lent.get()?;
            let output = ssh_exec_with_stdin(&session, command, "").await?;
            return Ok(to_command_output(output));
        }
        let mut guard = self.state.lock().await;

        // Connect lazily on first use so opening a session costs nothing until
        // the process table is actually opened.
        if guard.is_none() {
            *guard = Some(self.connect().await?);
        }

        // First attempt on the cached session.
        let first = match guard.as_ref() {
            Some(c) => ssh_exec_with_stdin(&c.session, command, "").await,
            None => Err(CoreError::Other("ssh process session missing".into())),
        };
        match first {
            Ok(output) => Ok(to_command_output(output)),
            Err(_transport_error) => {
                // The cached session is likely dead (idle timeout, dropped TCP).
                // Drop it and reconnect exactly once — a second failure is a real
                // error the caller surfaces honestly.
                *guard = None;
                let reconnected = self.connect().await?;
                let output = ssh_exec_with_stdin(&reconnected.session, command, "").await?;
                *guard = Some(reconnected);
                Ok(to_command_output(output))
            }
        }
    }
}

/// Build the SSH process manager for a connected host.
///
/// Called from [`Ssh::connect`](super::Ssh) with a clone of the SSH config and
/// the tab's own connection (#7424), mirroring how the monitoring provider and file browser are wired. The
/// returned manager connects lazily on the first list/kill.
pub(crate) fn ssh_process_manager(
    config: SshConfig,
    session: Option<Weak<SshSession>>,
) -> ExecProcessManager {
    ExecProcessManager::new(Arc::new(SshProcessExecSource::new(config, session)))
}

#[cfg(test)]
mod prompt_name_tests {
    use super::*;

    /// A process source built inside a connect's connection-name scope keeps
    /// it for its own later login's host-key prompt (#5943).
    #[tokio::test]
    async fn the_source_remembers_the_connection_name_it_was_built_under() {
        let named =
            crate::backends::ssh::prompt_owner::with_prompt_connection_name(Some("prod"), async {
                SshProcessExecSource::new(SshConfig::default(), None)
            })
            .await;
        assert_eq!(named.prompt_connection_name.as_deref(), Some("prod"));
        let unnamed = SshProcessExecSource::new(SshConfig::default(), None);
        assert_eq!(unnamed.prompt_connection_name, None);
    }
}
