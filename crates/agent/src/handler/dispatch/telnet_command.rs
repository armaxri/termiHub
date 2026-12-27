//! `connection.telnetBreak` (protocol 0.67.0, #9568).
//!
//! A telnet break (`IAC BRK`, RFC 854) on a held telnet session, which a
//! console server passes on to its serial port as a BREAK. Telnet sessions
//! run in-process, so the agent writes it through the session's own backend.
//! A session that cannot send one — not a telnet session — answers
//! [`TELNET_BREAK_NOT_SUPPORTED`]; a break the backend could not write (not
//! connected, a failed write) answers [`TELNET_BREAK_FAILED`]. The session
//! must exist, be running and be held by the calling client, exactly as for
//! `connection.processes.*`.
//!
//! [`TELNET_BREAK_NOT_SUPPORTED`]: crate::protocol::errors::TELNET_BREAK_NOT_SUPPORTED
//! [`TELNET_BREAK_FAILED`]: crate::protocol::errors::TELNET_BREAK_FAILED

use jsonrpsee::core::server::RpcModule;
use tokio::sync::Mutex;

use termihub_core::protocol::methods::TelnetBreakParams;

use super::ssh_algorithms::session_error;
use super::{get_file_managers, invalid_params, rpc_err, HandlerState};
use crate::protocol::errors;
use crate::protocol::methods as pm;
use crate::session::manager::SessionProcessError;

/// Register `connection.telnetBreak`.
pub(super) fn register(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_TELNET_BREAK,
        |params, ctx, _ext| async move {
            let (session_manager, _) = get_file_managers(&ctx).await?;
            let p: TelnetBreakParams = params
                .parse()
                .map_err(|e| invalid_params(pm::CONNECTION_TELNET_BREAK, e))?;
            match session_manager.session_telnet_break(&p.session_id).await {
                Ok(Ok(())) => Ok(serde_json::json!({})),
                Ok(Err(e)) => Err(rpc_err(errors::TELNET_BREAK_FAILED, e.to_string())),
                Err(SessionProcessError::Unsupported(message)) => {
                    Err(rpc_err(errors::TELNET_BREAK_NOT_SUPPORTED, message))
                }
                Err(e) => Err(session_error(&p.session_id, e)),
            }
        },
    )?;
    Ok(())
}
