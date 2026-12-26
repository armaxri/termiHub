//! Replacing a remote file safely after an FTP upload (#7299).
//!
//! `STOR` truncates the destination at its first byte, so a cancelled or
//! failed upload over an existing file used to leave neither the old file nor
//! the new one. Where the server allows it, an upload now writes a hidden
//! partial beside the destination and moves it over the destination with
//! `RNFR`/`RNTO` once every byte has arrived.
//!
//! RFC 959 leaves open whether `RNTO` may name an existing file: POSIX servers
//! (vsftpd, ProFTPD, Pure-FTPd) replace it in one step, others refuse. Which
//! one a server is is probed once per server (host, port, user) in the
//! upload's folder: two tiny probe files are written, one is renamed onto the
//! other, and both are removed again. A server that refuses, or a folder that
//! does not let us write, keeps the in-place write every upload used before.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use suppaftp::FtpError;
use suppaftp::Status;
use tracing::debug;

use super::{establish, AsyncRustlsFtpStream};
use crate::config::FtpConfig;
use crate::errors::SessionError;
use crate::files::ReplacePreview;

/// How an FTP upload to a remote path writes it (#7299).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FtpUploadPlan {
    /// Write the partial, then [`replace_file`] it over the destination.
    Staged,
    /// Write the destination itself. `existed`: a file was there (or might
    /// be), so a cancel must not remove it.
    InPlace { existed: bool },
}

/// A server: host, port, user.
type ServerKey = (String, u16, String);

/// Which servers let `RNTO` replace an existing file.
fn overwrite_memo() -> &'static Mutex<HashMap<ServerKey, bool>> {
    static MEMO: OnceLock<Mutex<HashMap<ServerKey, bool>>> = OnceLock::new();
    MEMO.get_or_init(Mutex::default)
}

fn server_key(config: &FtpConfig) -> ServerKey {
    (config.host.clone(), config.port, config.username.clone())
}

/// Forget what the server of `config` answered to the rename probe. A test's
/// mock server can get the port of one an earlier test used.
#[cfg(test)]
pub(super) fn forget_server(config: &FtpConfig) {
    overwrite_memo()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .remove(&server_key(config));
}

/// The folder of a remote path (`""` for a bare name, `/` for the root).
pub(super) fn folder_of(path: &str) -> &str {
    match path.rfind('/') {
        Some(0) => "/",
        Some(at) => &path[..at],
        None => "",
    }
}

/// `name` inside `folder`.
fn join(folder: &str, name: &str) -> String {
    match folder {
        "" => name.to_string(),
        "/" => format!("/{name}"),
        dir => format!("{dir}/{name}"),
    }
}

/// Whether the server answered "no such file" (`550`).
pub(super) fn is_missing(e: &FtpError) -> bool {
    matches!(e, FtpError::UnexpectedResponse(r) if r.status == Status::FileUnavailable)
}

/// Whether `RNTO` onto an existing file replaces it on this server, probed in
/// `folder` once per server. `None` when the folder does not let us write the
/// probe files (not remembered: another folder may).
pub(super) async fn overwrites_on_rename(
    stream: &mut AsyncRustlsFtpStream,
    config: &FtpConfig,
    folder: &str,
) -> Option<bool> {
    let key = server_key(config);
    if let Some(known) = overwrite_memo()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(&key)
    {
        return Some(*known);
    }
    let tag: String = {
        use rand::Rng;
        let mut rng = rand::thread_rng();
        (0..8)
            .map(|_| char::from(b'a' + rng.gen_range(0..26u8)))
            .collect()
    };
    let from = join(folder, &format!(".termihub-rename-probe.{tag}.a"));
    let onto = join(folder, &format!(".termihub-rename-probe.{tag}.b"));
    if let Err(e) = stream.put_file(&from, &mut &b"a"[..]).await {
        debug!(error = %e, folder, "cannot write the FTP rename probe");
        return None;
    }
    if let Err(e) = stream.put_file(&onto, &mut &b"b"[..]).await {
        debug!(error = %e, folder, "cannot write the FTP rename probe");
        let _ = stream.rm(&from).await;
        return None;
    }
    let overwrites = stream.rename(&from, &onto).await.is_ok();
    let _ = stream.rm(&onto).await;
    if !overwrites {
        let _ = stream.rm(&from).await;
    }
    overwrite_memo()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .insert(key, overwrites);
    Some(overwrites)
}

/// Decide how an upload to `dest` writes it, before any byte is written
/// (#7299). `partial` is the hidden sibling a staged upload writes; it is
/// created (empty, or kept when a resumed upload already wrote it) to prove
/// the folder lets us.
///
/// Never fails: anything it cannot establish writes in place and keeps
/// whatever is there.
pub async fn plan_upload(config: &FtpConfig, dest: &str, partial: &str) -> FtpUploadPlan {
    let mut stream = match establish(config).await {
        Ok(stream) => stream,
        Err(e) => {
            debug!(error = %e, "could not plan the FTP upload; writing in place");
            return FtpUploadPlan::InPlace { existed: true };
        }
    };
    let existed = match stream.size(dest).await {
        Ok(_) => true,
        Err(e) => !is_missing(&e),
    };
    let plan = match overwrites_on_rename(&mut stream, config, folder_of(dest)).await {
        Some(true) => {
            let ready = match stream.size(partial).await {
                Ok(_) => true,
                Err(_) => stream.put_file(partial, &mut &b""[..]).await.is_ok(),
            };
            if ready {
                FtpUploadPlan::Staged
            } else {
                FtpUploadPlan::InPlace { existed }
            }
        }
        _ => FtpUploadPlan::InPlace { existed },
    };
    let _ = stream.quit().await;
    plan
}

/// Tell, without touching the server, how an upload over an existing file on
/// the server of `config` would write it (#9214): the conflict question asks
/// before the user confirms "Upload and replace", where [`plan_upload`]
/// cannot run (it writes the probe files and the partial).
///
/// Whether `RNTO` replaces an existing file is a property of the server, so
/// this reads the answer an earlier upload's probe remembered:
/// [`ReplacePreview::InPlace`] when the server refused, `Staged` when it
/// replaced, and [`ReplacePreview::Unknown`] before any upload asked.
pub fn preview_upload(config: &FtpConfig) -> ReplacePreview {
    match overwrite_memo()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(&server_key(config))
    {
        Some(true) => ReplacePreview::Staged,
        Some(false) => ReplacePreview::InPlace,
        None => ReplacePreview::Unknown,
    }
}

/// Move the finished `partial` over `dest` with `RNFR`/`RNTO` (#7299). Only
/// for a server [`plan_upload`] staged. On an error `dest` is unchanged.
pub async fn replace_file(
    config: &FtpConfig,
    partial: &str,
    dest: &str,
) -> Result<(), SessionError> {
    let mut stream = establish(config)
        .await
        .map_err(|e| SessionError::SpawnFailed(format!("FTP connect to replace: {e}")))?;
    let renamed = stream.rename(partial, dest).await;
    let _ = stream.quit().await;
    renamed.map_err(|e| SessionError::SpawnFailed(format!("FTP RNFR/RNTO: {e}")))
}

/// Remove `path` (`DELE`) — a cancelled upload's partial. A file that is
/// already gone is not an error.
pub async fn remove_file(config: &FtpConfig, path: &str) -> Result<(), SessionError> {
    let mut stream = establish(config)
        .await
        .map_err(|e| SessionError::SpawnFailed(format!("FTP connect to remove: {e}")))?;
    let removed = stream.rm(path).await;
    let _ = stream.quit().await;
    match removed {
        Err(e) if !is_missing(&e) => Err(SessionError::SpawnFailed(format!("FTP DELE: {e}"))),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_split_into_folder_and_join_back() {
        assert_eq!(folder_of("/srv/a.bin"), "/srv");
        assert_eq!(folder_of("/a.bin"), "/");
        assert_eq!(folder_of("a.bin"), "");
        assert_eq!(join("/srv", "x"), "/srv/x");
        assert_eq!(join("/", "x"), "/x");
        assert_eq!(join("", "x"), "x");
    }
}

#[cfg(test)]
#[path = "replace_preview_tests.rs"]
mod preview_tests;
