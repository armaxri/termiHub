//! Error paths of the two load steps and the teardown contract of
//! [`PluginLibrary`] (#4341).
use super::*;

use std::sync::atomic::{AtomicUsize, Ordering};

fn info() -> LoadedPluginInfo {
    LoadedPluginInfo {
        id: "probe".to_owned(),
        name: "Probe".to_owned(),
        version: "0.0.0".to_owned(),
        abi_version: CURRENT_PLUGIN_ABI_VERSION,
        toolchain: None,
    }
}

/// The `sha256:<hex>` digest of `path`, as the host approves it.
fn digest_of(path: &std::path::Path) -> String {
    use sha2::{Digest, Sha256};
    let bytes = std::fs::read(path).unwrap();
    format!("{DIGEST_ALGORITHM}:{}", hex::encode(Sha256::digest(bytes)))
}

/// #7709: the runner maps no library that is not pinned to a digest. A load
/// without one is refused at the pin step, before `dlopen` is attempted (a
/// garbage file would otherwise fail with `Open`).
#[test]
fn a_load_without_an_expected_digest_is_refused_before_anything_is_mapped() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("garbage.plugin");
    std::fs::write(&path, b"not a shared library").unwrap();
    let err = prepare_plugin_library(&path, &BackendLoadOptions::default())
        .err()
        .expect("a load without a digest is refused");
    assert!(err.to_string().contains("no expected digest"), "{err}");
    assert!(!err.is_incompatible());
    let err = load_plugin_library(&path, &BackendLoadOptions::default())
        .err()
        .expect("a load without a digest is refused");
    assert!(err.to_string().contains("no expected digest"), "{err}");
}

/// A matching digest pins the library and the load goes on to `dlopen`: the
/// garbage file then fails to open, so the pin step accepted it.
#[test]
fn a_matching_digest_pins_the_library_and_the_load_proceeds() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("garbage.plugin");
    std::fs::write(&path, b"not a shared library").unwrap();
    let digest = digest_of(&path);
    let options = BackendLoadOptions {
        expected_digest: Some(&digest),
        ..BackendLoadOptions::default()
    };
    let prepared = prepare_plugin_library(&path, &options).expect("the digest matches");
    let err = prepared.load().err().expect("garbage never loads");
    assert!(matches!(err, LoadError::Open { .. }), "{err}");
    assert!(!err.is_incompatible());
}

#[test]
fn a_digest_mismatch_is_refused_before_anything_is_mapped() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lib.plugin");
    std::fs::write(&path, b"bytes").unwrap();
    let wrong = format!("sha256:{}", "0".repeat(64));
    let options = BackendLoadOptions {
        expected_digest: Some(&wrong),
        ..BackendLoadOptions::default()
    };
    assert!(matches!(
        prepare_plugin_library(&path, &options),
        Err(LoadError::LibraryDigestMismatch { .. })
    ));
}

#[test]
fn a_digest_bound_load_of_a_missing_library_fails_closed() {
    let dir = tempfile::tempdir().unwrap();
    let options = BackendLoadOptions {
        expected_digest: Some("sha256:00"),
        ..BackendLoadOptions::default()
    };
    assert!(prepare_plugin_library(&dir.path().join("absent"), &options).is_err());
}

static SHUTDOWNS: AtomicUsize = AtomicUsize::new(0);

unsafe extern "C" fn count_shutdown() {
    SHUTDOWNS.fetch_add(1, Ordering::SeqCst);
}

#[test]
fn dropping_a_library_calls_plugin_shutdown_exactly_once() {
    let library = PluginLibrary::for_teardown_test(info(), count_shutdown).unwrap();
    assert_eq!(library.info().id, "probe");
    assert!(library.supports(CURRENT_PLUGIN_ABI_VERSION));
    assert_eq!(SHUTDOWNS.load(Ordering::SeqCst), 0);
    drop(library);
    assert_eq!(SHUTDOWNS.load(Ordering::SeqCst), 1);
}

/// The last field of `struct <name>` in `source`, by declaration order.
fn last_field(source: &str, name: &str) -> String {
    let start = source
        .find(&format!("struct {name} {{"))
        .unwrap_or_else(|| panic!("struct {name} not found"));
    let body = &source[start..];
    let body = &body[..body.find("\n}").expect("struct end")];
    body.lines()
        .map(|l| l.trim().trim_start_matches("pub ").trim_start())
        .filter(|l| !l.starts_with("//") && !l.starts_with('#') && !l.starts_with(')'))
        .filter_map(|l| l.split_once(':').map(|(field, _)| field.trim().to_owned()))
        .rfind(|f| f.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
        .expect("a field")
}

#[test]
fn the_library_mapping_is_the_last_field_so_it_unmaps_last() {
    // Rust drops fields in declaration order: `library` must come after
    // everything that points into the mapping.
    assert_eq!(
        last_field(include_str!("mod.rs"), "PluginLibrary"),
        "library"
    );
    // The check itself notices a reorder.
    let reordered = "struct S {\n    library: Library,\n    /// doc: x\n    info: Info,\n}";
    assert_eq!(last_field(reordered, "S"), "info");
}
