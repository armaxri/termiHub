//! `connection.telnetCommand` (protocol 0.67.0, #9568, #9570).
//!
//! A telnet command (RFC 854) on a held telnet session: a break (`IAC BRK`),
//! which a console server passes on to its serial port as a BREAK, or an Are
//! You There (`IAC AYT`). Telnet sessions run in-process, so the agent writes
//! it through the session's own backend. A session that cannot send one —
//! not a telnet session — answers
//! [`TELNET_COMMAND_NOT_SUPPORTED`]; a command the backend could not write (not
//! connected, a failed write) answers [`TELNET_COMMAND_FAILED`]. The session
//! must exist, be running and be held by the calling client, exactly as for
//! `connection.processes.*`.
//!
//! [`TELNET_COMMAND_NOT_SUPPORTED`]: crate::protocol::errors::TELNET_COMMAND_NOT_SUPPORTED
//! [`TELNET_COMMAND_FAILED`]: crate::protocol::errors::TELNET_COMMAND_FAILED

use jsonrpsee::core::server::RpcModule;
use tokio::sync::Mutex;

use termihub_core::protocol::methods::TelnetCommandParams;

use super::ssh_algorithms::session_error;
use super::{get_file_managers, invalid_params, rpc_err, HandlerState};
use crate::protocol::errors;
use crate::protocol::methods as pm;
use crate::session::manager::SessionProcessError;

/// Register `connection.telnetCommand`.
pub(super) fn register(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_TELNET_COMMAND,
        |params, ctx, _ext| async move {
            let (session_manager, _) = get_file_managers(&ctx).await?;
            let p: TelnetCommandParams = params
                .parse()
                .map_err(|e| invalid_params(pm::CONNECTION_TELNET_COMMAND, e))?;
            match session_manager
                .session_telnet_command(&p.session_id, p.command)
                .await
            {
                Ok(Ok(())) => Ok(serde_json::json!({})),
                Ok(Err(e)) => Err(rpc_err(errors::TELNET_COMMAND_FAILED, e.to_string())),
                Err(SessionProcessError::Unsupported(message)) => {
                    Err(rpc_err(errors::TELNET_COMMAND_NOT_SUPPORTED, message))
                }
                Err(e) => Err(session_error(&p.session_id, e)),
            }
        },
    )?;
    Ok(())
}
