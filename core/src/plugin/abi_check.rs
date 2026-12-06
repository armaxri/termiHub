//! Packaging-time check that a native plugin's manifest `apiVersion` mirrors
//! the ABI its library actually exports (#3372, PLG-002).
//!
//! The host already refuses a mismatch at **load** time
//! (`HostError::ManifestAbiMismatch`), but by then the package has been built,
//! signed and installed. This check moves the failure to [`super::pack_plugin`].
//!
//! # Reading the ABI without loading the library
//!
//! The library's version is read from the **ABI marker** that
//! `termihub_plugin_api::export_plugin_abi_version!` embeds (see
//! `termihub_plugin_api::marker`): a fixed magic byte string followed by the
//! version, found by a plain byte scan. This is deliberate:
//!
//! * **No code runs.** Calling `termihub_plugin_abi_version` would mean
//!   `dlopen`ing the library, which runs its initializers inside the packaging
//!   tool — untrusted code in a build/CI step.
//! * **Every target, from any host.** The packer builds packages for platforms
//!   other than the one it runs on (`--target`, `--merge`); a foreign `.dll` or
//!   `.dylib` cannot be loaded at all, but its bytes can be scanned. A macOS
//!   universal binary carries one marker per slice; all must agree.
//!
//! A library without a marker (a plugin that hand-writes the entry point and
//! skips `embed_plugin_abi_marker!`) cannot be verified. It is **not** refused —
//! the marker is not part of the frozen ABI — but the packer reports a
//! [`PackWarning::UnverifiedLibraryAbi`], never silently passing it.

use std::fmt;
use std::fs;
use std::path::Path;

use termihub_plugin_api::{AbiVersion, ABI_MARKER_MAGIC};

use super::pack::PluginPackError;
use super::platform::BACKEND_DIR;

/// Dynamic-library extensions scanned under `backend/`.
const LIBRARY_EXTENSIONS: &[&str] = &["dll", "so", "dylib"];

/// A non-fatal packaging finding the author should see.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PackWarning {
    /// The library carries no ABI marker, so the manifest `apiVersion` could not
    /// be checked against it at packaging time (it still is at load time).
    UnverifiedLibraryAbi {
        /// The library's `/`-separated path inside the package.
        library: String,
        /// The manifest's `apiVersion`.
        manifest: String,
    },
}

impl fmt::Display for PackWarning {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnverifiedLibraryAbi { library, manifest } => write!(
                f,
                "cannot verify manifest `apiVersion` \"{manifest}\" against `{library}`: the \
                 library embeds no ABI marker. Export the version with \
                 `termihub_plugin_api::export_plugin_abi_version!()` (or add \
                 `embed_plugin_abi_marker!`) so packaging can check it; a mismatch is \
                 otherwise only refused when termiHub loads the plugin"
            ),
        }
    }
}

/// Check every native library under `source_dir/backend/` against the manifest
/// `apiVersion`, returning the warnings for libraries that could not be checked.
///
/// Fails with [`PluginPackError::LibraryAbiMismatch`] when a library's marker
/// names another version, and [`PluginPackError::AmbiguousLibraryAbi`] when one
/// library carries markers that disagree.
pub(super) fn check_backend_abi(
    source_dir: &Path,
    manifest_api_version: &str,
) -> Result<Vec<PackWarning>, PluginPackError> {
    let mut libraries = Vec::new();
    collect_libraries(&source_dir.join(BACKEND_DIR), BACKEND_DIR, &mut libraries)?;

    let declared = AbiVersion::parse(manifest_api_version);
    let mut warnings = Vec::new();
    for (library, path) in libraries {
        let markers = find_abi_markers(&fs::read(&path)?);
        let Some(&library_abi) = markers.first() else {
            warnings.push(PackWarning::UnverifiedLibraryAbi {
                library,
                manifest: manifest_api_version.to_owned(),
            });
            continue;
        };
        if markers.iter().any(|m| *m != library_abi) {
            let found = markers.iter().map(ToString::to_string).collect();
            return Err(PluginPackError::AmbiguousLibraryAbi { library, found });
        }
        if declared != Some(library_abi) {
            return Err(PluginPackError::LibraryAbiMismatch {
                library,
                manifest: manifest_api_version.to_owned(),
                library_abi,
            });
        }
    }
    Ok(warnings)
}

/// Every ABI marker in `bytes` (a library's raw contents), in file order.
///
/// A candidate counts only when the magic is followed by a **well-formed**
/// version (see [`parse_marker_version`]). The magic can also turn up where it
/// is not a marker — the arm64 Linux test fixture carries a second copy followed
/// by the ASCII text `"char"` (#6568) — and such a stray copy must not make a
/// legitimate library ambiguous. Real markers that disagree (a universal binary
/// with mismatched slices) are still all reported, so the caller still refuses
/// them.
fn find_abi_markers(bytes: &[u8]) -> Vec<AbiVersion> {
    let magic = &ABI_MARKER_MAGIC[..];
    let mut found = Vec::new();
    let mut start = 0;
    while let Some(offset) = bytes
        .get(start..)
        .and_then(|rest| rest.windows(magic.len()).position(|w| w == magic))
    {
        let at = start + offset + magic.len();
        if let Some(version) = bytes.get(at..at + 4).and_then(parse_marker_version) {
            found.push(version);
        }
        start = at;
    }
    found
}

/// Decode the 4 version bytes that follow [`ABI_MARKER_MAGIC`], or `None` when
/// they cannot be a real marker's version.
///
/// The on-disk format is frozen (major then minor, big-endian `u16`s — see
/// `termihub_plugin_api::abi_marker`), so it cannot gain a terminator or a
/// checksum without breaking the markers in plugins already built. Instead the
/// parse is strict about the values a real marker can hold:
///
/// * **major `1..=255`** — major `0` is the pre-1.0 exact-match era, which never
///   embedded a marker, and a plugin ABI major past 255 is not a version this
///   contract will reach;
/// * **minor `0..=255`** — minors are append-only steps within a major.
///
/// So a real version is always `00 MM 00 mm` with `MM != 0`. Text, pointers or
/// other data after a stray magic have non-zero high bytes and are ignored:
/// `"char"` (`63 68 61 72`), which the scanner used to read as `25448.24946`,
/// does not parse.
fn parse_marker_version(bytes: &[u8]) -> Option<AbiVersion> {
    match *bytes {
        [0, major @ 1..=u8::MAX, 0, minor] => Some(AbiVersion::new(major.into(), minor.into())),
        _ => None,
    }
}

/// Recursively collect `(package path, filesystem path)` for every library file
/// under `dir`, skipping dotfiles and symlinks exactly as the archive writer
/// does, so only what is packaged is checked.
fn collect_libraries(
    dir: &Path,
    prefix: &str,
    out: &mut Vec<(String, std::path::PathBuf)>,
) -> Result<(), PluginPackError> {
    if !dir.is_dir() {
        return Ok(());
    }
    let mut entries: Vec<_> = fs::read_dir(dir)?.collect::<Result<_, _>>()?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        let file_type = entry.file_type()?;
        if name.starts_with('.') || file_type.is_symlink() {
            continue;
        }
        let package_path = format!("{prefix}/{name}");
        if file_type.is_dir() {
            collect_libraries(&entry.path(), &package_path, out)?;
        } else if Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| LIBRARY_EXTENSIONS.contains(&e))
        {
            out.push((package_path, entry.path()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use termihub_plugin_api::abi_marker;

    /// Fake library bytes carrying one marker per version.
    fn library(versions: &[AbiVersion]) -> Vec<u8> {
        let mut bytes = b"\x7fELF code".to_vec();
        for v in versions {
            bytes.extend_from_slice(&abi_marker(*v));
            bytes.extend_from_slice(b"padding");
        }
        bytes
    }

    fn source(files: &[(&str, Vec<u8>)]) -> tempfile::TempDir {
        let dir = tempfile::TempDir::new().unwrap();
        for (path, bytes) in files {
            let path = dir.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        }
        dir
    }

    const V1_0: AbiVersion = AbiVersion::new(1, 0);
    const V1_1: AbiVersion = AbiVersion::new(1, 1);

    #[test]
    fn scan_finds_markers_and_ignores_a_truncated_one() {
        assert_eq!(find_abi_markers(&library(&[V1_1])), vec![V1_1]);
        assert_eq!(find_abi_markers(&library(&[V1_1, V1_0])), vec![V1_1, V1_0]);
        assert!(find_abi_markers(b"no marker here").is_empty());
        let mut truncated = b"x".to_vec();
        truncated.extend_from_slice(&ABI_MARKER_MAGIC);
        truncated.extend_from_slice(&[0, 1]);
        assert!(find_abi_markers(&truncated).is_empty());
    }

    /// The exact bytes from the arm64 Linux fixture (#6568): one real 1.1
    /// marker plus a stray copy of the magic followed by the text `"char"`,
    /// which the old scanner read as version `25448.24946`.
    fn arm64_fixture_bytes() -> Vec<u8> {
        let mut bytes = b"\x7fELF rodata ".to_vec();
        bytes.extend_from_slice(&abi_marker(V1_1));
        bytes.extend_from_slice(b" debug info ");
        bytes.extend_from_slice(&ABI_MARKER_MAGIC);
        bytes.extend_from_slice(b"char");
        bytes.extend_from_slice(b"\0more strings\0");
        bytes
    }

    #[test]
    fn a_stray_magic_followed_by_text_is_not_a_marker() {
        let bytes = arm64_fixture_bytes();
        // Sanity: the stray copy decodes to the reported bogus version.
        assert_eq!(
            AbiVersion::new(u16::from_be_bytes(*b"ch"), u16::from_be_bytes(*b"ar")).to_string(),
            "25448.24946"
        );
        assert_eq!(find_abi_markers(&bytes), vec![V1_1]);

        // Order does not matter: a stray copy before the real marker too.
        let mut before = ABI_MARKER_MAGIC.to_vec();
        before.extend_from_slice(b"char");
        before.extend_from_slice(&abi_marker(V1_1));
        assert_eq!(find_abi_markers(&before), vec![V1_1]);
    }

    #[test]
    fn a_library_with_a_stray_magic_packs() {
        let src = source(&[(
            "backend/aarch64-unknown-linux-gnu/libtermihub_test_plugin.so",
            arm64_fixture_bytes(),
        )]);
        assert_eq!(check_backend_abi(src.path(), "1.1").unwrap(), vec![]);
    }

    #[test]
    fn only_stray_magic_copies_is_unverified_not_ambiguous() {
        let mut bytes = ABI_MARKER_MAGIC.to_vec();
        bytes.extend_from_slice(b"char");
        bytes.extend_from_slice(&ABI_MARKER_MAGIC);
        bytes.extend_from_slice(&[0xff, 0xff, 0xff, 0xff]);
        let src = source(&[("backend/libp.so", bytes)]);
        assert!(matches!(
            check_backend_abi(src.path(), "1.1").unwrap().as_slice(),
            [PackWarning::UnverifiedLibraryAbi { .. }]
        ));
    }

    #[test]
    fn two_different_real_markers_are_still_ambiguous_despite_a_stray_copy() {
        let mut bytes = library(&[V1_1, V1_0]);
        bytes.extend_from_slice(&ABI_MARKER_MAGIC);
        bytes.extend_from_slice(b"char");
        assert_eq!(find_abi_markers(&bytes), vec![V1_1, V1_0]);
        let src = source(&[("backend/libp.dylib", bytes)]);
        match check_backend_abi(src.path(), "1.1") {
            Err(PluginPackError::AmbiguousLibraryAbi { found, .. }) => {
                assert_eq!(found, vec!["1.1".to_owned(), "1.0".to_owned()]);
            }
            other => panic!("expected AmbiguousLibraryAbi, got {other:?}"),
        }
    }

    #[test]
    fn marker_version_parse_is_strict() {
        assert_eq!(parse_marker_version(&[0, 1, 0, 0]), Some(V1_0));
        assert_eq!(parse_marker_version(&[0, 1, 0, 1]), Some(V1_1));
        assert_eq!(
            parse_marker_version(&[0, 255, 0, 255]),
            Some(AbiVersion::new(255, 255))
        );
        // Every version the export macro can produce for the current major.
        for minor in 0..=u8::MAX {
            let v = AbiVersion::new(1, minor.into());
            let marker = abi_marker(v);
            assert_eq!(
                parse_marker_version(&marker[ABI_MARKER_MAGIC.len()..]),
                Some(v)
            );
        }
        // Major 0 (pre-1.0, never marked), out-of-range halves, text, short.
        assert_eq!(parse_marker_version(&[0, 0, 0, 1]), None);
        assert_eq!(parse_marker_version(&[1, 0, 0, 1]), None);
        assert_eq!(parse_marker_version(&[0, 1, 1, 0]), None);
        assert_eq!(parse_marker_version(b"char"), None);
        assert_eq!(parse_marker_version(&[0xff; 4]), None);
        assert_eq!(parse_marker_version(&[0, 1, 0]), None);
    }

    #[test]
    fn matching_library_passes_without_warnings() {
        let src = source(&[("backend/libp.so", library(&[V1_1]))]);
        assert_eq!(check_backend_abi(src.path(), "1.1").unwrap(), vec![]);
    }

    #[test]
    fn mismatch_in_any_platform_directory_is_refused() {
        let src = source(&[
            ("backend/x86_64-unknown-linux-gnu/libp.so", library(&[V1_1])),
            ("backend/x86_64-pc-windows-msvc/p.dll", library(&[V1_0])),
        ]);
        let err = check_backend_abi(src.path(), "1.1").unwrap_err();
        match err {
            PluginPackError::LibraryAbiMismatch {
                ref library,
                ref manifest,
                library_abi,
            } => {
                assert_eq!(library, "backend/x86_64-pc-windows-msvc/p.dll");
                assert_eq!(manifest, "1.1");
                assert_eq!(library_abi, V1_0);
            }
            other => panic!("expected LibraryAbiMismatch, got {other:?}"),
        }
        assert_eq!(
            err.to_string(),
            "manifest `apiVersion` is \"1.1\" but `backend/x86_64-pc-windows-msvc/p.dll` \
             exports plugin ABI 1.0; set `apiVersion` to \"1.0\" (the library's ABI is \
             authoritative)"
        );
    }

    #[test]
    fn a_universal_binary_must_agree_across_slices() {
        let same = source(&[("backend/libp.dylib", library(&[V1_1, V1_1]))]);
        assert!(check_backend_abi(same.path(), "1.1").unwrap().is_empty());

        let mixed = source(&[("backend/libp.dylib", library(&[V1_1, V1_0]))]);
        assert!(matches!(
            check_backend_abi(mixed.path(), "1.1"),
            Err(PluginPackError::AmbiguousLibraryAbi { .. })
        ));
    }

    #[test]
    fn unmarked_library_is_a_warning_not_an_error() {
        let src = source(&[("backend/libp.so", b"\x7fELF plain".to_vec())]);
        let warnings = check_backend_abi(src.path(), "1.1").unwrap();
        assert_eq!(
            warnings,
            vec![PackWarning::UnverifiedLibraryAbi {
                library: "backend/libp.so".into(),
                manifest: "1.1".into(),
            }]
        );
        assert!(warnings[0]
            .to_string()
            .contains("export_plugin_abi_version!"));
    }

    #[test]
    fn non_library_files_and_dotfiles_are_not_checked() {
        let src = source(&[
            ("backend/README.txt", library(&[V1_0])),
            ("backend/.hidden.so", library(&[V1_0])),
            ("themes/t.json", b"{}".to_vec()),
        ]);
        assert!(check_backend_abi(src.path(), "1.1").unwrap().is_empty());
    }

    #[test]
    fn no_backend_directory_is_fine() {
        let src = source(&[("manifest.json", b"{}".to_vec())]);
        assert!(check_backend_abi(src.path(), "1.1").unwrap().is_empty());
    }
}
