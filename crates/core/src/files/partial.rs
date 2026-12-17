//! Write-then-rename for a file that may replace another (#7299, #7315).
//!
//! Anything that receives a file under a name the user already has a file at —
//! a queued download, an upload to the embedded TFTP server — writes its bytes
//! into a hidden sibling ([`partial_path`]) and moves it over the destination
//! ([`promote`]) only once every byte has arrived. Until then the destination
//! holds whatever was there before, so a cancel, a failure or a crash can
//! neither delete nor truncate it; the receiver only ever removes its own
//! partial ([`discard`]). A transfer names its partial after its id
//! ([`partial_path`]) so a resume finds it again; a writer without an id gets a
//! fresh one ([`create_unique`]).
//!
//! The partial lives in the destination's own folder, so the final rename never
//! crosses a filesystem and replaces the destination in one step.
//!
//! The filesystem calls run on the blocking pool, so this module needs no
//! optional tokio feature and every consumer of core can use it.

use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};

/// Extension that marks a partial file written by termiHub.
pub const PARTIAL_SUFFIX: &str = "termihub-part";

/// Longest file name (in bytes) most filesystems accept.
const NAME_MAX: usize = 255;

/// The hidden sibling a transfer to `dest` writes into before the final
/// rename: `.<name>.<tag>.termihub-part` in the same folder. Pure.
///
/// `tag` tells two writers to the same name apart (its first eight ASCII
/// letters and digits are used). A transfer derives it from its id, so a
/// relaunched transfer finds its own partial again. A very long `name` is
/// shortened so the result still fits in a file name.
pub fn partial_path(dest: &Path, tag: &str) -> PathBuf {
    let name = dest
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    dest.with_file_name(partial_name(&name, tag))
}

/// [`partial_path`] for a path on a remote host (an SFTP or FTP server), which
/// always separates folders with `/` whatever the local OS. Pure.
///
/// A raw address (#7842) gets the raw address of its partial, built on the
/// path's bytes, so a save to a name that is not valid UTF-8 on an agent
/// stages beside it like any other.
pub fn remote_partial_path(dest: &str, tag: &str) -> String {
    if let Some(partial) = super::raw_path::map_raw_bytes(dest, |bytes| {
        let at = bytes
            .iter()
            .rposition(|&b| b == b'/')
            .map_or(0, |at| at + 1);
        let name = String::from_utf8_lossy(&bytes[at..]);
        [&bytes[..at], partial_name(&name, tag).as_bytes()].concat()
    }) {
        return partial;
    }
    match dest.rfind('/') {
        Some(at) => format!("{}{}", &dest[..=at], partial_name(&dest[at + 1..], tag)),
        None => partial_name(dest, tag),
    }
}

/// The file name of a partial for a file named `name`.
fn partial_name(name: &str, tag: &str) -> String {
    let tag: String = tag
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(8)
        .collect();
    // ".", ".", "." around the three parts.
    let room = NAME_MAX.saturating_sub(tag.len() + PARTIAL_SUFFIX.len() + 3);
    let mut keep = name.len().min(room);
    while !name.is_char_boundary(keep) {
        keep -= 1;
    }
    format!(".{}.{tag}.{PARTIAL_SUFFIX}", &name[..keep])
}

/// The file a write to `dest` really replaces: `dest` itself, or the file it
/// points at when `dest` is a symbolic link (so the link survives the rename,
/// as it survives a write through it). A dangling or unreadable link resolves
/// to `dest`.
pub fn resolve_destination_sync(dest: &Path) -> PathBuf {
    match std::fs::symlink_metadata(dest) {
        Ok(meta) if meta.file_type().is_symlink() => {
            std::fs::canonicalize(dest).unwrap_or_else(|_| dest.to_path_buf())
        }
        _ => dest.to_path_buf(),
    }
}

/// Move the finished partial `part` over `dest`: flush it to disk, give it the
/// permission bits of the file it replaces (a file written in place would have
/// kept them), and rename it into place. On any error `dest` is unchanged and
/// `part` is still there.
///
/// A folder that compares names without case or normalization (macOS and
/// Windows by default) would let a rename to `Readme.md` replace `README.md`,
/// a file the user never confirmed replacing (#7728). Such a `dest` is
/// refused with [`io::ErrorKind::AlreadyExists`]; a confirmed replacement
/// names the existing file by its own spelling.
pub fn promote_sync(part: &Path, dest: &Path) -> io::Result<()> {
    if let Some(existing) = other_spelling_sync(dest) {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!(
                "{}: {} already exists in this folder, and the folder does not tell \
                 names apart by case; it was not replaced",
                dest.display(),
                existing.to_string_lossy()
            ),
        ));
    }
    let file = std::fs::OpenOptions::new().write(true).open(part)?;
    file.sync_all()?;
    drop(file);
    if let Ok(meta) = std::fs::metadata(dest) {
        if meta.is_file() {
            // Best-effort: a refused chmod must not fail a finished transfer.
            let _ = std::fs::set_permissions(part, meta.permissions());
        }
    }
    std::fs::rename(part, dest)
}

/// The refusal of a write onto `dest`, which already exists (#7734).
fn already_exists(dest: &Path) -> io::Error {
    io::Error::new(
        io::ErrorKind::AlreadyExists,
        format!("{}: already exists; it was not replaced", dest.display()),
    )
}

/// Refuse `dest` with [`io::ErrorKind::AlreadyExists`] when an entry is there
/// (#7734): a file, a folder or a link, also one spelled in another case in a
/// folder that does not tell names apart by case (the lookup folds it). A
/// `dest` that cannot be looked up for another reason answers that error.
pub fn ensure_absent_sync(dest: &Path) -> io::Result<()> {
    match std::fs::symlink_metadata(dest) {
        Ok(_) => Err(already_exists(dest)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// Like [`promote_sync`], but never replaces anything (#7734): a `dest` that
/// exists — under any spelling the folder treats as the same name — is
/// refused with [`io::ErrorKind::AlreadyExists`], and `part` is kept.
///
/// The move is a hard link of `part` at `dest`, which the filesystem refuses
/// on its own when `dest` appeared meanwhile, followed by the removal of
/// `part`. A filesystem without hard links gets the checked rename.
pub fn promote_new_sync(part: &Path, dest: &Path) -> io::Result<()> {
    ensure_absent_sync(dest)?;
    let file = std::fs::OpenOptions::new().write(true).open(part)?;
    file.sync_all()?;
    drop(file);
    match std::fs::hard_link(part, dest) {
        Ok(()) => {
            // The file is in place under both names; a partial that cannot be
            // removed is left behind, never the file.
            let _ = std::fs::remove_file(part);
            Ok(())
        }
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Err(already_exists(dest)),
        Err(_) => {
            ensure_absent_sync(dest)?;
            std::fs::rename(part, dest)
        }
    }
}

/// The name of the entry `dest` really names when that entry is spelled
/// differently (`README.md` for `Readme.md` in a case-insensitive folder), or
/// `None` when `dest` is missing, is spelled as given, or its folder cannot be
/// listed. The folder is listed only when `dest` exists.
fn other_spelling_sync(dest: &Path) -> Option<std::ffi::OsString> {
    let name = dest.file_name()?;
    let meta = std::fs::symlink_metadata(dest).ok()?;
    let folder = match dest.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let mut other = None;
    for entry in std::fs::read_dir(folder).ok()?.flatten() {
        let entry_name = entry.file_name();
        if entry_name == name {
            return None;
        }
        if other.is_none() && is_entry_of(&entry, &meta, name) {
            other = Some(entry_name);
        }
    }
    other
}

/// Whether the folder entry `entry` is the file `meta` describes (named
/// `name`): the same inode, which the listing carries without a stat.
#[cfg(unix)]
fn is_entry_of(entry: &std::fs::DirEntry, meta: &std::fs::Metadata, _name: &OsStr) -> bool {
    use std::os::unix::fs::{DirEntryExt, MetadataExt};
    entry.ino() == meta.ino()
}

/// Whether the folder entry `entry` is the file named `name`. Windows folders
/// compare names without case, so a name that matches without case is it.
#[cfg(not(unix))]
fn is_entry_of(entry: &std::fs::DirEntry, _meta: &std::fs::Metadata, name: &OsStr) -> bool {
    entry.file_name().to_string_lossy().to_lowercase() == name.to_string_lossy().to_lowercase()
}

/// Remove the partial `part`. A partial that is already gone is not an error.
pub fn discard_sync(part: &Path) -> io::Result<()> {
    match std::fs::remove_file(part) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// A random tag for the partial of a writer without an id of its own: eight
/// lowercase ASCII letters and digits.
pub fn random_tag() -> String {
    use rand::Rng;
    const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let mut rng = rand::thread_rng();
    (0..8)
        .map(|_| char::from(ALPHABET[rng.gen_range(0..ALPHABET.len())]))
        .collect()
}

/// Create a new, empty partial for a write to `dest` whose writer has no id of
/// its own (an upload to the embedded TFTP server): the tag is random, and the
/// file is created exclusively, so it is never an existing file or a link
/// someone put there. Returns the open file and its path.
pub fn create_unique_sync(dest: &Path) -> io::Result<(std::fs::File, PathBuf)> {
    let mut last = None;
    for _ in 0..8 {
        let part = partial_path(dest, &random_tag());
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part)
        {
            Ok(file) => return Ok((file, part)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => last = Some(e),
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap_or_else(|| io::Error::other("no free partial name")))
}

/// [`create_unique_sync`] off the async runtime.
pub async fn create_unique(dest: &Path) -> io::Result<(std::fs::File, PathBuf)> {
    let dest = dest.to_path_buf();
    blocking(move || create_unique_sync(&dest)).await
}

/// Run a blocking filesystem step on the blocking pool.
async fn blocking<T, F>(step: F) -> io::Result<T>
where
    T: Send + 'static,
    F: FnOnce() -> io::Result<T> + Send + 'static,
{
    tokio::task::spawn_blocking(step)
        .await
        .map_err(io::Error::other)?
}

/// [`resolve_destination_sync`] off the async runtime.
pub async fn resolve_destination(dest: &Path) -> PathBuf {
    let owned = dest.to_path_buf();
    blocking(move || Ok(resolve_destination_sync(&owned)))
        .await
        .unwrap_or_else(|_| dest.to_path_buf())
}

/// [`promote_new_sync`] off the async runtime.
pub async fn promote_new(part: &Path, dest: &Path) -> io::Result<()> {
    let (part, dest) = (part.to_path_buf(), dest.to_path_buf());
    blocking(move || promote_new_sync(&part, &dest)).await
}

/// [`ensure_absent_sync`] off the async runtime.
pub async fn ensure_absent(dest: &Path) -> io::Result<()> {
    let dest = dest.to_path_buf();
    blocking(move || ensure_absent_sync(&dest)).await
}

/// [`promote_sync`] off the async runtime.
pub async fn promote(part: &Path, dest: &Path) -> io::Result<()> {
    let (part, dest) = (part.to_path_buf(), dest.to_path_buf());
    blocking(move || promote_sync(&part, &dest)).await
}

/// [`discard_sync`] off the async runtime.
pub async fn discard(part: &Path) -> io::Result<()> {
    let part = part.to_path_buf();
    blocking(move || discard_sync(&part)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_path_is_a_hidden_tagged_sibling() {
        let p = partial_path(Path::new("/data/out/big.iso"), "3f2a-9b1c-77de-0000");
        assert_eq!(p, Path::new("/data/out/.big.iso.3f2a9b1c.termihub-part"));
    }

    #[test]
    fn a_raw_address_gets_the_raw_address_of_its_partial() {
        use crate::files::raw_path::{address_of_bytes, raw_bytes};
        let dest = address_of_bytes(b"/srv/caf\xE9/notes.txt");
        let partial = remote_partial_path(&dest, "t1");
        assert_eq!(
            raw_bytes(&partial).as_deref(),
            Some(&b"/srv/caf\xE9/.notes.txt.t1.termihub-part"[..])
        );
        // A name that is not valid UTF-8 stages under its lossy spelling,
        // beside it in the same folder.
        let dest = address_of_bytes(b"/srv/caf\xE9.txt");
        assert_eq!(
            remote_partial_path(&dest, "t1"),
            "/srv/.caf\u{FFFD}.txt.t1.termihub-part"
        );
    }

    #[test]
    fn remote_partial_path_is_a_hidden_sibling_on_any_host_os() {
        assert_eq!(
            remote_partial_path("/srv/up/data.bin", "3f2a-9b1c"),
            "/srv/up/.data.bin.3f2a9b1c.termihub-part"
        );
        assert_eq!(
            remote_partial_path("data.bin", "t1"),
            ".data.bin.t1.termihub-part"
        );
        assert_eq!(
            remote_partial_path("/a.txt", "t1"),
            "/.a.txt.t1.termihub-part"
        );
    }

    #[test]
    fn partial_path_shortens_a_name_that_would_not_fit() {
        let long = "é".repeat(140); // 280 bytes
        let p = partial_path(&Path::new("/d").join(&long), "abcdef123456");
        let name = p.file_name().expect("name").to_string_lossy().into_owned();
        assert!(name.len() <= NAME_MAX, "{} bytes", name.len());
        assert!(name.starts_with(".é") && name.ends_with(".abcdef12.termihub-part"));
    }

    #[test]
    fn promote_replaces_the_destination_and_removes_the_partial() {
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("a.conf");
        std::fs::write(&dest, b"old").expect("seed");
        let part = partial_path(&dest, "t1");
        std::fs::write(&part, b"new content").expect("part");

        promote_sync(&part, &dest).expect("promote");

        assert_eq!(std::fs::read(&dest).expect("read"), b"new content");
        assert!(!part.exists());
    }

    #[test]
    fn promote_creates_a_destination_that_was_not_there() {
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("fresh.bin");
        let part = partial_path(&dest, "t2");
        std::fs::write(&part, b"x").expect("part");
        promote_sync(&part, &dest).expect("promote");
        assert_eq!(std::fs::read(&dest).expect("read"), b"x");
    }

    #[test]
    fn a_failed_promote_leaves_the_destination_alone() {
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("a.conf");
        std::fs::write(&dest, b"old").expect("seed");
        let missing = partial_path(&dest, "gone");
        assert!(promote_sync(&missing, &dest).is_err());
        assert_eq!(std::fs::read(&dest).expect("read"), b"old");
    }

    /// Whether `dir` is on a case-insensitive filesystem (macOS, Windows).
    fn folds_case(dir: &Path) -> bool {
        std::fs::write(dir.join("CaseProbe"), b"").expect("probe");
        let folds = dir.join("caseprobe").exists();
        std::fs::remove_file(dir.join("CaseProbe")).expect("probe");
        folds
    }

    #[test]
    fn promote_never_replaces_a_file_spelled_in_another_case() {
        let dir = tempfile::tempdir().expect("tempdir");
        if !folds_case(dir.path()) {
            return; // Readme.md and README.md are two files here.
        }
        let existing = dir.path().join("README.md");
        std::fs::write(&existing, b"keep").expect("seed");
        let dest = dir.path().join("Readme.md");
        let part = partial_path(&dest, "t5");
        std::fs::write(&part, b"incoming").expect("part");

        let err = promote_sync(&part, &dest).expect_err("refused");

        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert!(err.to_string().contains("README.md"), "{err}");
        assert_eq!(std::fs::read(&existing).expect("read"), b"keep");
        assert!(part.exists(), "the partial is kept");
        // The same spelling still replaces it.
        promote_sync(&part, &existing).expect("promote");
        assert_eq!(std::fs::read(&existing).expect("read"), b"incoming");
    }

    #[test]
    fn promote_new_never_replaces_an_existing_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("report.txt");
        std::fs::write(&dest, b"keep").expect("seed");
        let part = partial_path(&dest, "n1");
        std::fs::write(&part, b"incoming").expect("part");

        let err = promote_new_sync(&part, &dest).expect_err("refused");

        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert!(err.to_string().contains("already exists"), "{err}");
        assert_eq!(std::fs::read(&dest).expect("read"), b"keep");
        assert!(part.exists(), "the partial is kept");
    }

    #[test]
    fn promote_new_never_replaces_a_file_spelled_in_another_case() {
        let dir = tempfile::tempdir().expect("tempdir");
        if !folds_case(dir.path()) {
            return; // Readme.md and README.md are two files here.
        }
        let existing = dir.path().join("README.md");
        std::fs::write(&existing, b"keep").expect("seed");
        let dest = dir.path().join("Readme.md");
        let part = partial_path(&dest, "n2");
        std::fs::write(&part, b"incoming").expect("part");

        let err = promote_new_sync(&part, &dest).expect_err("refused");

        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&existing).expect("read"), b"keep");
        assert!(part.exists(), "the partial is kept");
    }

    #[test]
    fn promote_new_moves_the_partial_to_a_free_name() {
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("fresh.bin");
        let part = partial_path(&dest, "n3");
        std::fs::write(&part, b"incoming").expect("part");

        promote_new_sync(&part, &dest).expect("promote");

        assert_eq!(std::fs::read(&dest).expect("read"), b"incoming");
        assert!(!part.exists(), "the partial is gone");
    }

    #[test]
    fn ensure_absent_refuses_an_existing_destination() {
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("there.txt");
        ensure_absent_sync(&dest).expect("free");
        std::fs::write(&dest, b"keep").expect("seed");
        let err = ensure_absent_sync(&dest).expect_err("refused");
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert!(err.to_string().contains("already exists"), "{err}");
    }

    #[cfg(unix)]
    #[test]
    fn promote_keeps_the_permissions_of_the_file_it_replaces() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("secret.key");
        std::fs::write(&dest, b"old").expect("seed");
        std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o600)).expect("chmod");
        let part = partial_path(&dest, "t3");
        std::fs::write(&part, b"new").expect("part");
        std::fs::set_permissions(&part, std::fs::Permissions::from_mode(0o644)).expect("chmod");

        promote_sync(&part, &dest).expect("promote");

        let mode = std::fs::metadata(&dest).expect("meta").permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_at_the_destination_resolves_to_its_target() {
        let dir = tempfile::tempdir().expect("tempdir");
        let real = dir.path().join("real.txt");
        std::fs::write(&real, b"old").expect("seed");
        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&real, &link).expect("symlink");

        let resolved = resolve_destination_sync(&link);
        assert_eq!(resolved, std::fs::canonicalize(&real).expect("canon"));
        // A plain file and a missing one resolve to themselves.
        assert_eq!(resolve_destination_sync(&real), real);
        let missing = dir.path().join("missing");
        assert_eq!(resolve_destination_sync(&missing), missing);
    }

    #[test]
    fn create_unique_makes_a_new_tagged_partial_each_time() {
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("up.bin");
        let (_a, first) = create_unique_sync(&dest).expect("first");
        let (_b, second) = create_unique_sync(&dest).expect("second");
        assert_ne!(first, second);
        for part in [&first, &second] {
            let name = part
                .file_name()
                .expect("name")
                .to_string_lossy()
                .into_owned();
            assert!(
                name.starts_with(".up.bin.") && name.ends_with(".termihub-part"),
                "{name}"
            );
            assert_eq!(part.parent(), dest.parent());
        }
        assert!(!dest.exists(), "the destination is not created");
    }

    #[test]
    fn discard_removes_the_partial_and_tolerates_a_missing_one() {
        let dir = tempfile::tempdir().expect("tempdir");
        let part = dir.path().join(".x.t.termihub-part");
        std::fs::write(&part, b"x").expect("part");
        discard_sync(&part).expect("discard");
        assert!(!part.exists());
        discard_sync(&part).expect("already gone");
    }
}
