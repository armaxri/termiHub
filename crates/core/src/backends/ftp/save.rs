//! The FTP editor save: a whole file written through a partial (#7740).
//!
//! `STOR` truncates the file at its first byte, so a save cut off half-way
//! (a dropped connection, a full disk) left the user's file truncated. Where
//! the server allows it, the save now writes a hidden partial beside the file
//! and moves it over the file with `RNFR`/`RNTO`, as uploads do
//! ([`replace`](super::replace), #7299), and as the other backends' saves do
//! (#7725).
//!
//! The partial takes the file's mode with `SITE CHMOD`, before its bytes are
//! written and once more after. The save writes in place, as before, when:
//!
//! - `RNTO` does not replace an existing file on this server (probed once per
//!   server, see [`overwrites_on_rename`]);
//! - the file is a symbolic link (`MLST` `type=OS.unix=slink`, or an `l` in
//!   the `LIST` long name): a rename would replace the link, not the file it
//!   points at;
//! - the file has more than one hard link (the `LIST` long name's link
//!   count; a server that leaves it out is taken at one link, as for SFTP);
//! - its mode cannot be read (no `UNIX.mode` from `MLST`, no long name from
//!   `LIST`) or set (`SITE CHMOD` refused): a rename could drop an executable
//!   bit;
//! - we may not write the file (an empty `APPE` is refused): a rename would get
//!   around its write protection;
//! - its folder does not let us create the partial, or the final rename fails
//!   (the file is still unchanged then).
//!
//! A new file is written through the partial too, without a mode to carry.

use std::io::Cursor;

use suppaftp::FtpError;
use tracing::debug;

use super::replace::{folder_of, is_missing, overwrites_on_rename};
use super::AsyncRustlsFtpStream;
use crate::config::FtpConfig;

/// How a save writes its file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SavePlan {
    /// Write the file itself.
    InPlace,
    /// Write the partial, give it `mode` (none for a new file), move it over
    /// the file.
    Staged { mode: Option<u32> },
}

/// What the server's listings say about an existing file.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct FileFacts {
    symlink: bool,
    mode: Option<u32>,
    links: Option<u64>,
}

impl FileFacts {
    /// Add what `other` knows and this does not.
    fn merge(self, other: FileFacts) -> FileFacts {
        FileFacts {
            symlink: self.symlink || other.symlink,
            mode: self.mode.or(other.mode),
            links: self.links.or(other.links),
        }
    }
}

/// The facts in an `MLST` reply line (`type=file;UNIX.mode=0644; /path`).
fn mlst_facts(line: &str) -> FileFacts {
    let facts = line.split_once(' ').map_or(line, |(facts, _)| facts);
    let mut out = FileFacts::default();
    for fact in facts.split(';') {
        let Some((key, value)) = fact.split_once('=') else {
            continue;
        };
        match key.trim().to_ascii_lowercase().as_str() {
            "type" => {
                let kind = value.trim().to_ascii_lowercase();
                out.symlink = kind == "link" || kind.starts_with("os.unix=s");
            }
            "unix.mode" => out.mode = u32::from_str_radix(value.trim(), 8).ok(),
            _ => {}
        }
    }
    out
}

/// The facts in an `ls -l` style `LIST` line
/// (`-rwxr-xr-x  1 user group 12 Jan 01  2024 name`). `None` when it is not
/// one.
fn list_facts(line: &str) -> Option<FileFacts> {
    let mut fields = line.split_whitespace();
    let column = fields.next()?;
    let kind = column.chars().next()?;
    let mode = mode_from_column(column.get(1..10)?)?;
    Some(FileFacts {
        symlink: kind == 'l',
        mode: Some(mode),
        links: fields.next().and_then(|n| n.parse().ok()),
    })
}

/// The mode bits of `rwxr-sr-t` (nine characters), with set-id and sticky.
fn mode_from_column(column: &str) -> Option<u32> {
    let chars: Vec<char> = column.chars().collect();
    if chars.len() != 9 {
        return None;
    }
    let mut mode = 0u32;
    for (i, &c) in chars.iter().enumerate() {
        let bit = 0o400 >> i;
        let (class, slot) = (i / 3, i % 3);
        // The execute slot shows set-uid / set-gid (`s`) and sticky (`t`),
        // upper case when the execute bit itself is off.
        let special = [0o4000, 0o2000, 0o1000][class];
        let marker = if class == 2 { 't' } else { 's' };
        mode |= match (slot, c) {
            (_, '-') => 0,
            (0, 'r') | (1, 'w') | (2, 'x') => bit,
            (2, c) if c == marker => bit | special,
            (2, c) if c == marker.to_ascii_uppercase() => special,
            _ => return None,
        };
    }
    Some(mode)
}

/// Read what `MLST` and `LIST` say about the existing file `path`. A
/// connection error is passed on, so the caller reconnects.
async fn file_facts(stream: &mut AsyncRustlsFtpStream, path: &str) -> Result<FileFacts, FtpError> {
    let mut facts = FileFacts::default();
    match stream.mlst(Some(path)).await {
        Ok(line) => facts = mlst_facts(&line),
        Err(FtpError::ConnectionError(e)) => return Err(FtpError::ConnectionError(e)),
        Err(_) => {}
    }
    match stream.list(Some(path)).await {
        Ok(lines) => {
            if let Some(listed) = lines.iter().find_map(|l| list_facts(l)) {
                facts = facts.merge(listed);
            }
        }
        Err(FtpError::ConnectionError(e)) => return Err(FtpError::ConnectionError(e)),
        Err(_) => {}
    }
    Ok(facts)
}

/// Pass a connection error on; any other error is the server's "no".
fn refused<T>(result: Result<T, FtpError>) -> Result<bool, FtpError> {
    match result {
        Ok(_) => Ok(false),
        Err(FtpError::ConnectionError(e)) => Err(FtpError::ConnectionError(e)),
        Err(e) => {
            debug!(error = %e, "the FTP server refused a step of the staged save");
            Ok(true)
        }
    }
}

/// Decide how a save to `path` writes it, before any byte is written.
async fn plan_save(
    stream: &mut AsyncRustlsFtpStream,
    config: &FtpConfig,
    path: &str,
) -> Result<SavePlan, FtpError> {
    if overwrites_on_rename(stream, config, folder_of(path)).await != Some(true) {
        return Ok(SavePlan::InPlace);
    }
    match stream.size(path).await {
        Ok(_) => {}
        Err(FtpError::ConnectionError(e)) => return Err(FtpError::ConnectionError(e)),
        Err(e) if is_missing(&e) => return Ok(SavePlan::Staged { mode: None }),
        Err(_) => return Ok(SavePlan::InPlace),
    }
    let facts = file_facts(stream, path).await?;
    let Some(mode) = facts.mode else {
        return Ok(SavePlan::InPlace);
    };
    if facts.symlink || facts.links.is_some_and(|n| n > 1) {
        return Ok(SavePlan::InPlace);
    }
    // An empty `APPE` writes nothing; a refusal means we may not write.
    if refused(stream.append_file(path, &mut &b""[..]).await)? {
        return Ok(SavePlan::InPlace);
    }
    Ok(SavePlan::Staged {
        mode: Some(mode & 0o7777),
    })
}

/// `SITE CHMOD` the partial; `true` when the server refused.
async fn chmod_refused(
    stream: &mut AsyncRustlsFtpStream,
    partial: &str,
    mode: Option<u32>,
) -> Result<bool, FtpError> {
    match mode {
        Some(mode) => refused(stream.site(format!("CHMOD {mode:o} {partial}")).await),
        None => Ok(false),
    }
}

/// Write `data` as the whole file `path` with `STOR`.
async fn write_in_place(
    stream: &mut AsyncRustlsFtpStream,
    path: &str,
    data: &[u8],
) -> Result<(), FtpError> {
    stream.put_file(path, &mut Cursor::new(data)).await?;
    Ok(())
}

/// Save `data` as the whole file `path` through the partial `partial` where
/// the server allows it, in place otherwise (see the module docs). On an
/// error writing the partial, the file is unchanged and the partial removed;
/// a connection error is passed on for the caller to reconnect and retry.
pub(super) async fn save(
    stream: &mut AsyncRustlsFtpStream,
    config: &FtpConfig,
    path: &str,
    partial: &str,
    data: &[u8],
) -> Result<(), FtpError> {
    let SavePlan::Staged { mode } = plan_save(stream, config, path).await? else {
        return write_in_place(stream, path, data).await;
    };
    // An empty partial first, so it has the mode before it has the bytes.
    if refused(stream.put_file(partial, &mut &b""[..]).await)?
        || chmod_refused(stream, partial, mode).await?
    {
        let _ = stream.rm(partial).await;
        return write_in_place(stream, path, data).await;
    }
    if let Err(e) = write_in_place(stream, partial, data).await {
        let _ = stream.rm(partial).await;
        return Err(e);
    }
    // Again, for a server that stores an upload as a new file.
    if chmod_refused(stream, partial, mode).await? || refused(stream.rename(partial, path).await)? {
        let _ = stream.rm(partial).await;
        return write_in_place(stream, path, data).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mlst_lines_give_kind_and_mode() {
        assert_eq!(
            mlst_facts("type=file;size=3;UNIX.mode=0755; /srv/a"),
            FileFacts {
                symlink: false,
                mode: Some(0o755),
                links: None,
            }
        );
        assert!(mlst_facts("type=OS.unix=slink:/x;UNIX.mode=0777; /srv/a").symlink);
        assert!(mlst_facts("type=OS.unix=symlink; /srv/a").symlink);
        assert_eq!(mlst_facts("type=file;size=3; /srv/a").mode, None);
    }

    #[test]
    fn list_lines_give_kind_mode_and_links() {
        assert_eq!(
            list_facts("-rwxr-x---   2 u g 12 Jan 01  2024 a"),
            Some(FileFacts {
                symlink: false,
                mode: Some(0o750),
                links: Some(2),
            })
        );
        let link = list_facts("lrwxrwxrwx 1 u g 4 Jan 01  2024 a -> b").expect("a link");
        assert!(link.symlink);
        assert_eq!(list_facts("12-01-24  10:00AM  12 a"), None);
        assert_eq!(list_facts("total 8"), None);
    }

    #[test]
    fn mode_columns_keep_set_id_and_sticky_bits() {
        assert_eq!(mode_from_column("rwsr-sr-t"), Some(0o7755));
        assert_eq!(mode_from_column("rwSr-Sr-T"), Some(0o7644));
        assert_eq!(mode_from_column("rw-r--r--"), Some(0o644));
        assert_eq!(mode_from_column("rw-r--r-"), None);
        assert_eq!(mode_from_column("rw-r--r-q"), None);
    }

    #[test]
    fn facts_merge_fills_gaps_and_any_link_wins() {
        let mlst = FileFacts {
            symlink: false,
            mode: Some(0o600),
            links: None,
        };
        let list = FileFacts {
            symlink: true,
            mode: Some(0o777),
            links: Some(1),
        };
        assert_eq!(
            mlst.merge(list),
            FileFacts {
                symlink: true,
                mode: Some(0o600),
                links: Some(1),
            }
        );
    }
}
