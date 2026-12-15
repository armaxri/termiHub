//! `connection.serialLineState` / `connection.serialLine` (protocol 0.49.0,
//! #6761; the baud rate switch since 0.51.0, #6931).
//!
//! Line control of a held serial session's port on the agent host: the DTR /
//! RTS levels for the desktop's terminal menus, and a BREAK, a DTR / RTS
//! change or a DTR pulse. A daemon-backed session runs it in its session
//! daemon, which owns the port. A session without a serial line to control —
//! not a serial session, a port being reopened, or one whose daemon was
//! started by an older agent — answers `{"state": null}` to the state query,
//! so the desktop hides the rows, and [`SERIAL_LINE_NOT_SUPPORTED`] to an
//! action. The session must exist, be running and be held by the calling
//! client, exactly as for `connection.processes.*`.
//!
//! [`SERIAL_LINE_NOT_SUPPORTED`]: crate::protocol::errors::SERIAL_LINE_NOT_SUPPORTED

use jsonrpsee::core::server::RpcModule;
use jsonrpsee::types::ErrorObjectOwned;
use tokio::sync::Mutex;

use termihub_core::connection::SerialLineError;
use termihub_core::protocol::methods::{
    SerialLineParams, SerialLineStateParams, SerialLineStateResult,
};

use super::ssh_algorithms::session_error;
use super::{get_file_managers, invalid_params, rpc_err, to_result_value, HandlerState};
use crate::protocol::errors;
use crate::protocol::methods as pm;
use crate::session::manager::SessionProcessError;

/// Register `connection.serialLineState` and `connection.serialLine`.
pub(super) fn register(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_SERIAL_LINE_STATE,
        |params, ctx, _ext| async move {
            let (session_manager, _) = get_file_managers(&ctx).await?;
            let p: SerialLineStateParams = params
                .parse()
                .map_err(|e| invalid_params(pm::CONNECTION_SERIAL_LINE_STATE, e))?;
            let state = match session_manager.session_serial_line(&p.session_id).await {
                // A port that cannot answer right now hides the rows too.
                Ok(line) => line.line_state().await.ok(),
                Err(SessionProcessError::Unsupported(_)) => None,
                Err(e) => return Err(session_error(&p.session_id, e)),
            };
            to_result_value(&SerialLineStateResult { state })
        },
    )?;
    module.register_async_method(pm::CONNECTION_SERIAL_LINE, |params, ctx, _ext| async move {
        let (session_manager, _) = get_file_managers(&ctx).await?;
        let p: SerialLineParams = params
            .parse()
            .map_err(|e| invalid_params(pm::CONNECTION_SERIAL_LINE, e))?;
        let line = match session_manager.session_serial_line(&p.session_id).await {
            Ok(line) => line,
            Err(SessionProcessError::Unsupported(message)) => {
                return Err(rpc_err(errors::SERIAL_LINE_NOT_SUPPORTED, message))
            }
            Err(e) => return Err(session_error(&p.session_id, e)),
        };
        let state = line.apply_action(p.action).await.map_err(line_error)?;
        to_result_value(&SerialLineStateResult { state: Some(state) })
    })?;
    Ok(())
}

/// Map a failed line action to its JSON-RPC error: a refused action is the
/// caller's mistake, anything else a port failure.
fn line_error(e: SerialLineError) -> ErrorObjectOwned {
    let code = match e {
        SerialLineError::RtsFlowControlled
        | SerialLineError::InvalidDuration(_)
        | SerialLineError::InvalidBaudRate(_)
        | SerialLineError::BaudRateUnsupported => errors::INVALID_PARAMS,
        SerialLineError::Io(_) | SerialLineError::Remote(_) => errors::SERIAL_LINE_FAILED,
    };
    rpc_err(code, e.to_string())
}
