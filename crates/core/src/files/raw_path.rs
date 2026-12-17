//! Paths that are not valid UTF-8, carried by their raw bytes (#7824).
//!
//! A Unix file name is a byte string (so is an SFTP server's), and a listing
//! has to decode it to show it: a name that is not valid UTF-8 is shown
//! lossily (each undecodable byte becomes U+FFFD), and that lossy string
//! addresses nothing, or another file whose name really is the lossy string.
//! So the local listing (on the desktop and on the agent) and the SFTP
//! listing also send such an entry's raw path, as
//! [`FileEntry::raw_path`](super::FileEntry::raw_path): the path's bytes in
//! unpadded base64url.
//!
//! An operation addresses that entry by its *raw address*: [`RAW_PATH_PREFIX`]
//! followed by the `raw_path`, given wherever a request takes a path. The
//! prefix starts with a NUL, which no real path can hold, so a raw address
//! never collides with a path. Only the local filesystem ([`fs_path`]) and
//! SFTP (`backends::ssh::sftp_path`, #7825) decode it; every layer above
//! passes it through as an ordinary string, and an older agent or another
//! backend fails on the NUL instead of acting on another file.
//!
//! Local names on Unix only: a Windows name is UTF-16, and the only names there that are not
//! valid Unicode hold an unpaired surrogate. Such an entry is still flagged
//! `undecodable_name` but carries no `raw_path`, and a raw address is refused.

use std::borrow::Cow;
use std::path::{Path, PathBuf};

/// What a raw address starts with: a NUL, which no real path can hold.
pub const RAW_PATH_PREFIX: &str = "\0raw:";

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

/// Encode `bytes` as unpadded base64url (RFC 4648 §5). Its alphabet holds
/// neither `/` nor a backslash, so no path normalisation on the way can change it.
pub fn encode_bytes(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Decode unpadded base64url, or `None` when `text` is not such an encoding.
pub fn decode_bytes(text: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text).ok()
}

/// The `raw_path` of `path` when it is not valid UTF-8, else `None`.
#[cfg(unix)]
pub fn raw_path_of(path: &Path) -> Option<String> {
    use std::os::unix::ffi::OsStrExt;
    if path.to_str().is_some() {
        return None;
    }
    Some(encode_bytes(path.as_os_str().as_bytes()))
}

/// Never on Windows: its names are UTF-16, not bytes (see the module docs).
#[cfg(not(unix))]
pub fn raw_path_of(_path: &Path) -> Option<String> {
    None
}

/// The raw address of an entry whose `raw_path` is `raw_path`.
pub fn raw_address(raw_path: &str) -> String {
    format!("{RAW_PATH_PREFIX}{raw_path}")
}

/// Whether `path` is a raw address.
pub fn is_raw_address(path: &str) -> bool {
    path.starts_with(RAW_PATH_PREFIX)
}

fn invalid(message: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidInput, message.to_string())
}

/// The path a raw address stands for (`None` when `path` is not one).
pub fn decode_raw_address(path: &str) -> Option<std::io::Result<PathBuf>> {
    let encoded = path.strip_prefix(RAW_PATH_PREFIX)?;
    let Some(bytes) = decode_bytes(encoded) else {
        return Some(Err(invalid("a raw path is not valid base64url")));
    };
    Some(path_from_bytes(bytes))
}

#[cfg(unix)]
fn path_from_bytes(bytes: Vec<u8>) -> std::io::Result<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    if bytes.is_empty() || bytes.contains(&0) {
        return Err(invalid("a raw path is empty or holds a NUL"));
    }
    Ok(PathBuf::from(std::ffi::OsString::from_vec(bytes)))
}

#[cfg(not(unix))]
fn path_from_bytes(_bytes: Vec<u8>) -> std::io::Result<PathBuf> {
    Err(invalid(
        "a raw path addresses a Unix name; Windows names are UTF-16",
    ))
}

/// The filesystem path `path` stands for: a raw address decoded, any other
/// path as it is.
pub fn fs_path(path: &str) -> std::io::Result<PathBuf> {
    decode_raw_address(path).unwrap_or_else(|| Ok(PathBuf::from(path)))
}

/// The bytes a raw address names, without asking the local OS (`None` when
/// `path` is not a raw address or does not decode). Pure, so a desktop on any
/// OS can build the address of a sibling on a Unix agent (#7842).
pub fn raw_bytes(path: &str) -> Option<Vec<u8>> {
    decode_bytes(path.strip_prefix(RAW_PATH_PREFIX)?)
}

/// The address of a path given as bytes (#7842): the text itself when the
/// bytes are valid UTF-8, else their raw address. Every layer that builds a
/// path from bytes uses this, so one location always has one spelling: a raw
/// folder's child is `raw parent bytes + b"/" + child bytes`, and the parent
/// of a raw path whose undecodable part is gone is a plain text path again.
pub fn address_of_bytes(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(_) => raw_address(&encode_bytes(bytes)),
    }
}

/// The address of a local path (#7842): its text when it is valid UTF-8,
/// else its raw address. What a walk hands on for each path it found, so a
/// later step opens that path and never its lossy twin.
#[cfg(unix)]
pub fn address_of(path: &Path) -> String {
    use std::os::unix::ffi::OsStrExt;
    address_of_bytes(path.as_os_str().as_bytes())
}

/// Off Unix a path is UTF-16 and has no raw address (see the module docs).
#[cfg(not(unix))]
pub fn address_of(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// Rewrite the bytes of the raw address `path` with `edit` and give the
/// address of the result (`None` when `path` is not a raw address). Pure.
pub fn map_raw_bytes(path: &str, edit: impl FnOnce(&[u8]) -> Vec<u8>) -> Option<String> {
    raw_bytes(path).map(|bytes| address_of_bytes(&edit(&bytes)))
}

/// `path` for a message: a raw address as its lossy decode, so an error
/// names the file the way the listing shows it. Decoded from the bytes, not
/// through the local OS: a Windows desktop names a file on a Unix end too.
pub fn display_path(path: &str) -> Cow<'_, str> {
    match raw_bytes(path) {
        Some(bytes) if !bytes.is_empty() && !bytes.contains(&0) => {
            Cow::Owned(String::from_utf8_lossy(&bytes).into_owned())
        }
        _ => Cow::Borrowed(path),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bytes_round_trip_through_base64url_for_every_length() {
        let all: Vec<u8> = (0..=255).collect();
        for len in 0..all.len() {
            let encoded = encode_bytes(&all[..len]);
            assert!(!encoded.contains('/') && !encoded.contains('\\') && !encoded.contains('='));
            assert_eq!(decode_bytes(&encoded).as_deref(), Some(&all[..len]));
        }
    }

    #[test]
    fn the_encoding_matches_rfc_4648_base64url() {
        assert_eq!(encode_bytes(b""), "");
        assert_eq!(encode_bytes(b"f"), "Zg");
        assert_eq!(encode_bytes(b"fo"), "Zm8");
        assert_eq!(encode_bytes(b"foo"), "Zm9v");
        assert_eq!(encode_bytes(b"caf\xE9.txt"), "Y2Fm6S50eHQ");
        assert_eq!(encode_bytes(&[0xFB, 0xFF]), "-_8");
    }

    #[test]
    fn a_malformed_encoding_is_refused() {
        assert_eq!(decode_bytes("Z"), None, "a lone character");
        assert_eq!(decode_bytes("Zh"), None, "stray bits past the last byte");
        assert_eq!(decode_bytes("Zm9v="), None, "padding");
        assert_eq!(decode_bytes("Zm/v"), None, "the standard alphabet");
        let err = decode_raw_address("\0raw:Z")
            .expect("raw")
            .expect_err("refused");
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput);
    }

    #[test]
    fn an_ordinary_path_is_not_a_raw_address() {
        assert!(!is_raw_address("/home/user/caf\u{FFFD}.txt"));
        assert!(decode_raw_address("/home/user/a.txt").is_none());
        assert_eq!(fs_path("/a/b.txt").unwrap(), PathBuf::from("/a/b.txt"));
        assert_eq!(display_path("/a/b.txt"), "/a/b.txt");
        assert_eq!(raw_path_of(Path::new("/a/caf\u{E9}.txt")), None);
    }

    /// On every OS: a Windows desktop names a file on a Unix end the way the
    /// listing shows it, not by its raw address.
    #[test]
    fn a_raw_address_displays_as_its_lossy_bytes_on_any_os() {
        let address = raw_address(&encode_bytes(b"/in/caf\xE9.txt"));
        assert_eq!(display_path(&address), "/in/caf\u{FFFD}.txt");
        let nul = raw_address(&encode_bytes(b"/tmp/a\0b"));
        assert_eq!(display_path(&nul), nul);
        assert_eq!(display_path(&raw_address("")), raw_address(""));
    }

    #[cfg(unix)]
    #[test]
    fn a_raw_path_round_trips_through_its_address() {
        use std::os::unix::ffi::OsStrExt;
        let path = Path::new(std::ffi::OsStr::from_bytes(b"/tmp/caf\xE9.txt"));
        let raw = raw_path_of(path).expect("not utf-8");
        let address = raw_address(&raw);
        assert!(is_raw_address(&address));
        assert_eq!(fs_path(&address).unwrap(), path);
        assert_eq!(display_path(&address), "/tmp/caf\u{FFFD}.txt");
    }

    #[cfg(unix)]
    #[test]
    fn a_raw_address_holding_a_nul_is_refused() {
        let address = raw_address(&encode_bytes(b"/tmp/a\0b"));
        assert!(fs_path(&address).is_err());
        assert!(fs_path(&raw_address("")).is_err());
    }

    #[test]
    fn an_address_of_bytes_is_text_when_it_decodes() {
        assert_eq!(address_of_bytes(b"/home/me/a.txt"), "/home/me/a.txt");
        let raw = address_of_bytes(b"/home/caf\xE9/a.txt");
        assert!(is_raw_address(&raw));
        assert_eq!(
            raw_bytes(&raw).as_deref(),
            Some(&b"/home/caf\xE9/a.txt"[..])
        );
        assert_eq!(raw_bytes("/home/me/a.txt"), None);
    }

    #[test]
    fn a_child_of_a_raw_folder_round_trips_to_its_parent() {
        let folder = address_of_bytes(b"/srv/caf\xE9");
        let child = map_raw_bytes(&folder, |b| [b, &b"/notes.txt"[..]].concat()).expect("raw");
        assert_eq!(
            raw_bytes(&child).as_deref(),
            Some(&b"/srv/caf\xE9/notes.txt"[..])
        );
        let parent = map_raw_bytes(&child, |b| {
            let at = b.iter().rposition(|&c| c == b'/').expect("slash");
            b[..at].to_vec()
        });
        assert_eq!(parent.as_deref(), Some(folder.as_str()));
        // Once the undecodable part is gone the parent is plain text again.
        let grand = map_raw_bytes(&folder, |b| b[..4].to_vec());
        assert_eq!(grand.as_deref(), Some("/srv"));
        assert_eq!(map_raw_bytes("/srv/a", |b| b.to_vec()), None);
    }

    #[cfg(unix)]
    #[test]
    fn the_address_of_a_local_path_is_its_raw_address_only_when_needed() {
        use std::os::unix::ffi::OsStrExt;
        let raw = Path::new(std::ffi::OsStr::from_bytes(b"/tmp/caf\xE9"));
        assert_eq!(fs_path(&address_of(raw)).unwrap(), raw);
        assert_eq!(address_of(Path::new("/tmp/cafe")), "/tmp/cafe");
    }

    #[cfg(not(unix))]
    #[test]
    fn a_raw_address_is_refused_off_unix() {
        let address = raw_address(&encode_bytes(b"C:/caf\xE9.txt"));
        assert!(fs_path(&address).is_err());
    }
}
