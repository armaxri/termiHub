//! The opt-in X11 fallback's fake cookie on a Windows host (#7763).
//!
//! On a Unix host the fallback types `xauth add localhost:N
//! MIT-MAGIC-COOKIE-1 <fake cookie>` into the shell (#7752). A Windows host
//! (PowerShell or cmd.exe on Win32-OpenSSH) has no `xauth`, so an X client
//! there had no cookie to present and every connection was refused.
//!
//! Instead, the session writes the fake cookie into an Xauthority file of its
//! own over SFTP — never through the shell — under the user's SFTP home (the
//! profile folder), and types only `XAUTHORITY=<that file>` into the shell.
//! The file is removed again when the shell channel ends (best-effort).
//!
//! The entry uses the `FamilyWild` address family, which every Xau lookup
//! matches whatever host name it asks for, so the client finds it without
//! termiHub knowing the Windows host's name.

use std::time::Duration;

use russh_sftp::client::SftpSession as RusshSftp;
use russh_sftp::protocol::OpenFlags;
use tokio::io::AsyncWriteExt;

use super::handler::SshSession;
use super::remote_shell::RemoteShell;
use super::sftp::open_sftp_subsystem;
use super::x11_req::MIT_MAGIC_COOKIE_1;

/// Xauthority's `FamilyWild`: the entry matches any host address.
pub(crate) const FAMILY_WILD: u16 = 0xffff;

/// How long writing or removing the file may take before giving up.
const SFTP_STEP: Duration = Duration::from_secs(5);

/// Whether a fallback session on `shell` installs its cookie with a file:
/// PowerShell or cmd.exe on a Windows host, which have no `xauth`.
pub(crate) fn uses_xauthority_file(shell: RemoteShell) -> bool {
    matches!(shell, RemoteShell::PowerShell | RemoteShell::Cmd)
}

/// One Xauthority file entry granting `MIT-MAGIC-COOKIE-1` `cookie_hex` for
/// display `display` on any host, or `None` when the cookie is not an even
/// run of hex digits.
///
/// The format is libXau's: a big-endian `u16` family, then the address,
/// display number, auth name and auth data, each as a big-endian `u16`
/// length followed by that many bytes.
pub(crate) fn xauthority_entry(display: u32, cookie_hex: &str) -> Option<Vec<u8>> {
    if cookie_hex.is_empty() || !cookie_hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let data = hex::decode(cookie_hex).ok()?;
    let number = display.to_string();
    let mut entry = Vec::with_capacity(10 + number.len() + MIT_MAGIC_COOKIE_1.len() + data.len());
    entry.extend_from_slice(&FAMILY_WILD.to_be_bytes());
    for field in [
        &[][..],
        number.as_bytes(),
        MIT_MAGIC_COOKIE_1.as_bytes(),
        &data[..],
    ] {
        let len = u16::try_from(field.len()).ok()?;
        entry.extend_from_slice(&len.to_be_bytes());
        entry.extend_from_slice(field);
    }
    Some(entry)
}

/// The Windows form of a folder path as Win32-OpenSSH's SFTP server names it
/// (`/C:/Users/alice` → `C:\Users\alice`), or `None` when it is not a drive
/// path.
pub(crate) fn windows_path_from_sftp(path: &str) -> Option<String> {
    let path = path.strip_prefix('/').unwrap_or(path);
    let mut chars = path.chars();
    let drive = chars.next()?;
    if !drive.is_ascii_alphabetic() || chars.next()? != ':' {
        return None;
    }
    let rest = chars.as_str();
    if !(rest.is_empty() || rest.starts_with(['/', '\\'])) {
        return None;
    }
    let path = path.replace('/', "\\");
    // `C:` alone is the drive's current folder, not its root.
    Some(if rest.is_empty() {
        format!("{path}\\")
    } else {
        path
    })
}

/// A fresh, unguessable file name for one session's Xauthority file.
pub(crate) fn xauthority_file_name() -> String {
    let bytes: [u8; 8] = rand::random();
    format!(".termihub-xauth-{}", hex::encode(bytes))
}

/// The Xauthority file a session installed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InstalledXauthority {
    /// The file as the SFTP server names it, for removing it again.
    pub sftp_path: String,
    /// The file as a Windows path, for the shell's `XAUTHORITY`.
    pub windows_path: String,
}

/// Write the fake cookie for `display` into a new Xauthority file under the
/// user's SFTP home over a fresh SFTP channel. Never types anything.
pub(crate) async fn install(
    session: &SshSession,
    display: u32,
    cookie_hex: &str,
) -> Result<InstalledXauthority, String> {
    let entry = xauthority_entry(display, cookie_hex).ok_or("the X11 cookie is not hex")?;
    let step = async {
        let sftp = open_sftp_subsystem(session)
            .await
            .map_err(|e| e.to_string())?;
        let installed = write_entry(&sftp, &entry).await;
        let _ = sftp.close().await;
        installed
    };
    tokio::time::timeout(SFTP_STEP, step)
        .await
        .map_err(|_| "the SFTP server did not answer in time".to_string())?
}

async fn write_entry(sftp: &RusshSftp, entry: &[u8]) -> Result<InstalledXauthority, String> {
    let home = sftp
        .canonicalize(".")
        .await
        .map_err(|e| format!("could not resolve the home folder: {e}"))?
        .to_string_lossy()
        .into_owned();
    let folder = windows_path_from_sftp(&home)
        .ok_or_else(|| "the home folder is not a Windows drive path".to_string())?;
    let name = xauthority_file_name();
    let sftp_path = format!("{}/{name}", home.trim_end_matches('/'));
    let windows_path = format!("{}\\{name}", folder.trim_end_matches('\\'));
    // `EXCLUDE`: never write through a file (or link) that is already there.
    let mut file = sftp
        .open_with_flags(
            sftp_path.clone(),
            OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
        )
        .await
        .map_err(|e| format!("could not create the Xauthority file: {e}"))?;
    let written = async {
        file.write_all(entry).await?;
        file.shutdown().await
    }
    .await;
    if let Err(e) = written {
        // Closed first: a Windows server keeps an open file from removal.
        let _ = file.shutdown().await;
        drop(file);
        let _ = sftp.remove_file(sftp_path).await;
        return Err(format!("could not write the Xauthority file: {e}"));
    }
    Ok(InstalledXauthority {
        sftp_path,
        windows_path,
    })
}

/// Remove an installed Xauthority file again, best-effort: a failure (the
/// connection is gone, the server does not answer) is only logged.
pub(crate) async fn remove(session: &SshSession, sftp_path: &str) {
    let step = async {
        let sftp = open_sftp_subsystem(session)
            .await
            .map_err(|e| e.to_string())?;
        let removed = sftp
            .remove_file(sftp_path.to_string())
            .await
            .map_err(|e| e.to_string());
        let _ = sftp.close().await;
        removed
    };
    match tokio::time::timeout(SFTP_STEP, step).await {
        Ok(Ok(())) => tracing::debug!("removed the session's X11 Xauthority file"),
        Ok(Err(e)) => tracing::info!("could not remove the session's X11 Xauthority file: {e}"),
        Err(_) => tracing::info!("timed out removing the session's X11 Xauthority file"),
    }
}

#[cfg(test)]
#[path = "x11_xauth_file_tests.rs"]
mod tests;
