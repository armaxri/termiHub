//! `connection.files.read_range` / `connection.files.write_range` (protocol
//! 0.26.0, #3587).
//!
//! Offset-addressed slices of a file, so the desktop can run a queued,
//! resumable transfer against an agent-hosted session one bounded request at a
//! time. The target resolves exactly as for every other `connection.files.*`
//! method ([`resolve_file_browser`]): the agent host, or the session's own
//! backend — run in the session daemon for a persistent session — which must
//! offer [`FileBrowser::ranged`](termihub_core::files::FileBrowser::ranged).
//! A backend without it, or a session started by an older session daemon,
//! answers `-32013` (file browsing not supported).
//!
//! A read of `length: 0` moves no file data: it only answers whether the
//! target supports ranged access, which is the desktop's per-session
//! capability probe. It asks the live backend
//! ([`RangedFileAccess::probe`]) — forwarded to the session daemon for a
//! persistent session — so a backend that learns on connect that it cannot
//! serve slices (FTP without `REST STREAM`) refuses the probe and the desktop
//! falls back to whole-file transfers (#4146).
//!
//! A write with `create_new: true` (protocol 0.30.0, #4433) is an exclusive
//! create: only at `offset: 0`, it creates the file only if nothing holds the
//! path yet ([`RangedFileAccess::create_new`]) and answers `-32030` (file
//! already exists) without writing otherwise. The agent host's own file system
//! performs it atomically; a target without an atomic exclusive create answers
//! `-32013` rather than emulating one.
//!
//! `connection.files.truncate` (protocol 0.41.0, #5736) shortens a regular
//! file to `length` bytes through the same ranged capability
//! ([`RangedFileAccess::shorten`]) and answers the size it holds afterwards.
//! It never extends a file, never follows a symlink in the path's place and
//! refuses directories and special files; a backend that cannot shorten
//! answers `-32013`, and a resumed upload then restarts from zero.
//!
//! `connection.files.rename` with `replace: true` (protocol 0.57.0, #7361)
//! is the last step of a staged upload ([`replace`]): the hidden partial the
//! upload wrote is moved over the destination in one step
//! ([`RangedFileAccess::replace_file`]). With `plan: true` nothing moves; the
//! agent answers whether that is possible
//! ([`RangedFileAccess::replace_plan`]) before the first byte is written. A
//! backend that cannot rename over a file answers `-32013`, and the upload
//! writes in place.

use base64::Engine;
use jsonrpsee::core::server::RpcModule;
use jsonrpsee::types::ErrorObjectOwned;
use serde_json::{json, Value};
use tokio::sync::Mutex;

use termihub_core::files::{FileBrowser, RangedFileAccess, MAX_RANGE_BYTES};
use termihub_core::protocol::methods::{
    FilesReadRangeParams, FilesReadRangeResult, FilesRenameParams, FilesReplacePlanResult,
    FilesTruncateParams, FilesTruncateResult, FilesWriteRangeParams,
};

use super::{
    get_file_managers, invalid_params, map_file_error, resolve_file_browser, rpc_err,
    to_result_value, HandlerState,
};
use crate::protocol::errors;
use crate::protocol::methods as pm;

/// Register both ranged file methods.
pub(super) fn register(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    register_read_range(module)?;
    register_write_range(module)?;
    register_truncate(module)?;
    Ok(())
}

/// The ranged capability of a resolved browser, or `-32013`.
fn ranged(
    browser: &(dyn FileBrowser + Send + Sync),
) -> Result<&dyn RangedFileAccess, ErrorObjectOwned> {
    browser.ranged().ok_or_else(|| {
        rpc_err(
            errors::FILE_BROWSING_NOT_SUPPORTED,
            "Ranged file access is not supported for this session; \
             if it was started before the agent was updated, reopen it",
        )
    })
}

/// `connection.files.rename` with `replace: true` (#7361): plan the staged
/// upload, or move its finished partial (`old_path`) over `new_path`.
pub(super) async fn replace(
    browser: &(dyn FileBrowser + Send + Sync),
    p: &FilesRenameParams,
) -> Result<Value, ErrorObjectOwned> {
    let access = ranged(browser)?;
    if p.plan {
        let plan = access
            .replace_plan(&p.new_path, &p.old_path)
            .await
            .map_err(map_file_error)?;
        return to_result_value(&FilesReplacePlanResult::from(plan));
    }
    access
        .replace_file(&p.old_path, &p.new_path)
        .await
        .map_err(map_file_error)?;
    Ok(json!({}))
}

fn register_read_range(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_FILES_READ_RANGE,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;
            let p: FilesReadRangeParams = params
                .parse()
                .map_err(|e| invalid_params("connection.files.read_range", e))?;
            if p.length > MAX_RANGE_BYTES {
                return Err(rpc_err(
                    errors::INVALID_PARAMS,
                    format!(
                        "length {} exceeds the {MAX_RANGE_BYTES}-byte limit",
                        p.length
                    ),
                ));
            }
            let browser =
                resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;
            let access = ranged(browser.as_ref())?;
            if p.length == 0 {
                // The capability probe: nothing is read, but the backend —
                // the session daemon's live browser for a persistent session
                // — confirms it can serve slices on its connection (#4146).
                access.probe().await.map_err(map_file_error)?;
                return to_result_value(&FilesReadRangeResult {
                    data: String::new(),
                    eof: false,
                });
            }
            let data = access
                .read_range(&p.path, p.offset, p.length)
                .await
                .map_err(map_file_error)?;
            to_result_value(&FilesReadRangeResult {
                eof: data.len() < p.length as usize,
                data: base64::engine::general_purpose::STANDARD.encode(&data),
            })
        },
    )?;
    Ok(())
}

fn register_write_range(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_FILES_WRITE_RANGE,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;
            let p: FilesWriteRangeParams = params
                .parse()
                .map_err(|e| invalid_params("connection.files.write_range", e))?;
            let data = base64::engine::general_purpose::STANDARD
                .decode(&p.data)
                .map_err(|e| {
                    rpc_err(errors::INVALID_PARAMS, format!("Invalid base64 data: {e}"))
                })?;
            if data.len() > MAX_RANGE_BYTES as usize {
                return Err(rpc_err(
                    errors::INVALID_PARAMS,
                    format!(
                        "{} bytes exceed the {MAX_RANGE_BYTES}-byte limit",
                        data.len()
                    ),
                ));
            }
            if p.create_new && p.offset != 0 {
                return Err(rpc_err(
                    errors::INVALID_PARAMS,
                    format!("create_new needs offset 0, not {}", p.offset),
                ));
            }
            let browser =
                resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;
            let access = ranged(browser.as_ref())?;
            if p.create_new {
                access.create_new(&p.path, &data).await
            } else {
                access.write_range(&p.path, p.offset, &data).await
            }
            .map_err(map_file_error)?;
            Ok::<Value, ErrorObjectOwned>(json!({}))
        },
    )?;
    Ok(())
}

fn register_truncate(module: &mut RpcModule<Mutex<HandlerState>>) -> anyhow::Result<()> {
    module.register_async_method(
        pm::CONNECTION_FILES_TRUNCATE,
        |params, ctx, _ext| async move {
            let (session_manager, connection_store) = get_file_managers(&ctx).await?;
            let p: FilesTruncateParams = params
                .parse()
                .map_err(|e| invalid_params("connection.files.truncate", e))?;
            let browser =
                resolve_file_browser(&session_manager, &connection_store, p.connection_id).await?;
            let size = ranged(browser.as_ref())?
                .shorten(&p.path, p.length)
                .await
                .map_err(map_file_error)?;
            to_result_value(&FilesTruncateResult { size })
        },
    )?;
    Ok(())
}
