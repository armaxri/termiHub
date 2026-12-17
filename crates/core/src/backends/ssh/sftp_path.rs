//! SFTP paths by their bytes (#7825).
//!
//! An SFTP server names files by byte strings, and russh-sftp's `raw-string`
//! feature keeps those bytes ([`SftpString`]). termiHub carries a path that
//! is not valid UTF-8 as a *raw address* ([`crate::files::raw_path`]), so
//! every SFTP operation turns the path it is given into the bytes the server
//! gets with [`wire`], and every path it reports from bytes the server sent
//! back into an address with [`address`]. One location then always has one
//! spelling, the same as on the local filesystem and on an agent.
//!
//! The decoding is pure: a desktop on any OS can address a name on a Unix
//! server.

use std::borrow::Cow;

use russh_sftp::protocol::SftpString;

use crate::errors::FileError;
use crate::files::raw_path::{self, address_of_bytes, is_raw_address};

/// The bytes the server gets for `path`: a raw address decoded, any other
/// path as its UTF-8. A raw address that does not decode, is empty or holds
/// a NUL is refused, never sent: a NUL ends a path on most servers, so the
/// request would act on another file.
pub fn wire(path: &str) -> Result<SftpString, FileError> {
    if !is_raw_address(path) {
        return Ok(SftpString::from(path));
    }
    match raw_path::raw_bytes(path) {
        Some(bytes) if !bytes.is_empty() && !bytes.contains(&0) => Ok(SftpString::from(bytes)),
        _ => Err(FileError::Io(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "a raw path is not valid base64url, is empty or holds a NUL",
        ))),
    }
}

/// The address of a path the server sent as `bytes`: the text when it is
/// valid UTF-8, else its raw address.
pub fn address(bytes: &[u8]) -> String {
    address_of_bytes(bytes)
}

/// `path` for a message: a raw address as the lossy decode of its bytes, so
/// an error names the file the way the listing shows it.
pub fn shown(path: &str) -> Cow<'_, str> {
    match raw_path::raw_bytes(path) {
        Some(bytes) => Cow::Owned(String::from_utf8_lossy(&bytes).into_owned()),
        None => Cow::Borrowed(path),
    }
}

/// The bytes of `dir` joined with the child name `name` by one `/`.
pub fn join_bytes(dir: &[u8], name: &[u8]) -> Vec<u8> {
    let mut joined = dir.to_vec();
    if !joined.ends_with(b"/") {
        joined.push(b'/');
    }
    joined.extend_from_slice(name);
    joined
}

/// The address of the child `name` (bytes) of the folder at `dir`.
pub fn child(dir: &str, name: &[u8]) -> Result<String, FileError> {
    Ok(address(&join_bytes(&wire(dir)?, name)))
}

/// The last name of the path `bytes` (after its last `/`), trailing slashes
/// ignored.
pub fn file_name(bytes: &[u8]) -> &[u8] {
    let end = bytes.len() - bytes.iter().rev().take_while(|&&b| b == b'/').count();
    let trimmed = &bytes[..end];
    match trimmed.iter().rposition(|&b| b == b'/') {
        Some(at) => &trimmed[at + 1..],
        None => trimmed,
    }
}

/// Split the path `bytes` into its folder (`.` for a bare name, `/` for a
/// name in the root) and its last name, trailing slashes ignored.
pub fn split(bytes: &[u8]) -> (&[u8], &[u8]) {
    let end = bytes.len() - bytes.iter().rev().take_while(|&&b| b == b'/').count();
    let trimmed = &bytes[..end];
    match trimmed.iter().rposition(|&b| b == b'/') {
        Some(0) => (b"/", &trimmed[1..]),
        Some(at) => (&trimmed[..at], &trimmed[at + 1..]),
        None => (b".", trimmed),
    }
}

/// The `raw_path` a [`FileEntry`](crate::files::FileEntry) carries for the
/// path `bytes`: their unpadded base64url when they are not valid UTF-8,
/// else `None` (#7824).
pub fn raw_path_of(bytes: &[u8]) -> Option<String> {
    std::str::from_utf8(bytes)
        .is_err()
        .then(|| raw_path::encode_bytes(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::raw_path::{encode_bytes, raw_address};

    const LATIN1: &[u8] = b"/srv/caf\xE9.txt";

    #[test]
    fn a_text_path_goes_out_as_its_utf8() {
        assert_eq!(wire("/srv/a.txt").unwrap().as_bytes(), b"/srv/a.txt");
        assert_eq!(
            wire("/srv/caf\u{FFFD}.txt").unwrap().as_bytes(),
            "/srv/caf\u{FFFD}.txt".as_bytes(),
            "a real name with U+FFFD is its own name"
        );
    }

    #[test]
    fn a_raw_address_goes_out_as_its_bytes_and_comes_back_the_same() {
        let address_text = raw_address(&encode_bytes(LATIN1));
        let bytes = wire(&address_text).unwrap();
        assert_eq!(bytes.as_bytes(), LATIN1);
        assert_eq!(address(bytes.as_bytes()), address_text);
        assert_eq!(address(b"/srv/a.txt"), "/srv/a.txt");
    }

    #[test]
    fn a_malformed_raw_address_is_refused_not_sent() {
        for bad in [
            raw_address("Z"),
            raw_address(""),
            raw_address(&encode_bytes(b"/srv/a\0b")),
        ] {
            let err = wire(&bad).expect_err("refused");
            assert!(
                matches!(&err, FileError::Io(e) if e.kind() == std::io::ErrorKind::InvalidInput),
                "{err}"
            );
        }
    }

    #[test]
    fn a_raw_address_is_shown_lossily() {
        let address_text = raw_address(&encode_bytes(LATIN1));
        assert_eq!(shown(&address_text), "/srv/caf\u{FFFD}.txt");
        assert_eq!(shown("/srv/a.txt"), "/srv/a.txt");
    }

    #[test]
    fn children_are_joined_on_the_bytes() {
        let folder = address(b"/srv/caf\xE9");
        let file = child(&folder, b"notes.txt").unwrap();
        assert_eq!(wire(&file).unwrap().as_bytes(), b"/srv/caf\xE9/notes.txt");
        assert_eq!(child("/", b"a").unwrap(), "/a");
        assert_eq!(child("/srv/", b"\xE9").unwrap(), address(b"/srv/\xE9"));
    }

    #[test]
    fn a_path_splits_into_folder_and_name() {
        assert_eq!(split(b"/srv/a\xE9"), (&b"/srv"[..], &b"a\xE9"[..]));
        assert_eq!(split(b"/a"), (&b"/"[..], &b"a"[..]));
        assert_eq!(split(b"a"), (&b"."[..], &b"a"[..]));
        assert_eq!(split(b"/srv/dir/"), (&b"/srv"[..], &b"dir"[..]));
        assert_eq!(file_name(b"/srv/caf\xE9/"), b"caf\xE9");
        assert_eq!(file_name(b"name"), b"name");
    }

    #[test]
    fn only_a_path_that_is_not_utf8_carries_a_raw_path() {
        assert_eq!(raw_path_of(b"/srv/a.txt"), None);
        assert_eq!(raw_path_of(LATIN1), Some(encode_bytes(LATIN1)));
    }
}
