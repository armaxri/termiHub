//! Local path → `file://` URI conversion for the Linux clipboard binding
//! (#1815) and its X11 / Wayland owners.
//!
//! They hand a `text/uri-list` to a GTK/X11/Wayland file manager, which expects
//! RFC 8089 `file://` URIs with the path percent-encoded. An unencoded path
//! breaks on `#`/`?` (read as fragment/query), `%` (read as a bad escape),
//! spaces and non-ASCII names.

use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use percent_encoding::{percent_encode, AsciiSet, NON_ALPHANUMERIC};

/// Percent-encoding set for a `file://` URI path: everything that is not an RFC
/// 3986 *unreserved* character (`ALPHA` / `DIGIT` / `-` / `.` / `_` / `~`) is
/// encoded, except `/`, which stays literal as the path separator. This matches
/// what file managers emit and what the clipboard sidecar's `parse_uri_list`
/// percent-decodes on the read side.
const PATH_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'/')
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

/// Converts an absolute local `path` to a percent-encoded `file://` URI.
///
/// The raw path **bytes** are encoded (via [`std::os::unix::ffi::OsStrExt`]) so a
/// non-UTF-8 or non-ASCII filename survives losslessly as the UTF-8/byte sequence
/// its percent-encoding represents. An absolute path begins with `/`, so the
/// result is the empty-authority form `file:///abs/path`.
pub fn path_to_file_uri(path: &Path) -> String {
    let encoded = percent_encode(path.as_os_str().as_bytes(), PATH_ENCODE_SET);
    format!("file://{encoded}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn uri(path: &str) -> String {
        path_to_file_uri(&PathBuf::from(path))
    }

    #[test]
    fn plain_paths_stay_readable() {
        assert_eq!(uri("/tmp/dir/a.txt"), "file:///tmp/dir/a.txt");
        assert_eq!(uri("/tmp/a-b_c.d~e"), "file:///tmp/a-b_c.d~e");
    }

    #[test]
    fn spaces_are_percent_encoded() {
        assert_eq!(uri("/tmp/my dir/a b.txt"), "file:///tmp/my%20dir/a%20b.txt");
    }

    #[test]
    fn percent_hash_and_question_mark_are_encoded() {
        // `%` must be encoded first-class, or `100%.txt` would read as a bad escape;
        // `#` and `?` would otherwise start a URI fragment / query.
        assert_eq!(uri("/tmp/100%.txt"), "file:///tmp/100%25.txt");
        assert_eq!(uri("/tmp/#x.txt"), "file:///tmp/%23x.txt");
        assert_eq!(uri("/tmp/what?.txt"), "file:///tmp/what%3F.txt");
        assert_eq!(uri("/tmp/%20.txt"), "file:///tmp/%2520.txt");
    }

    #[test]
    fn unicode_is_encoded_as_utf8_bytes() {
        // `ü` is U+00FC = UTF-8 C3 BC; `日` is U+65E5 = E6 97 A5.
        assert_eq!(uri("/tmp/ümlaut.txt"), "file:///tmp/%C3%BCmlaut.txt");
        assert_eq!(uri("/tmp/日.txt"), "file:///tmp/%E6%97%A5.txt");
    }

    #[test]
    fn raw_non_utf8_bytes_are_encoded_losslessly() {
        use std::ffi::OsStr;
        let path = PathBuf::from(OsStr::from_bytes(b"/tmp/bad\xff.bin"));
        assert_eq!(path_to_file_uri(&path), "file:///tmp/bad%FF.bin");
    }
}
