//! The opt-in X11 fallback's cookie file on a Windows host (#7763): a valid
//! `MIT-MAGIC-COOKIE-1` entry for `localhost:N` written over SFTP, only its
//! path typed into the shell, and the file removed again.

// Test code: a failed setup step is a bug in the test.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::sync::{Arc, Mutex};

use super::*;
use crate::backends::ssh::locking_sftp_test_server::{self as server, Disk, SharedDisk};
use crate::backends::ssh::remote_shell::{x11_setup_lines, xauthority_setup_line};

const COOKIE: &str = "00112233445566778899aabbccddeeff";
const HOME: &str = "/C:/Users/alice";

/// One entry read back the way libXau's `XauReadAuth` does.
#[derive(Debug, PartialEq, Eq)]
struct Entry {
    family: u16,
    address: Vec<u8>,
    number: Vec<u8>,
    name: Vec<u8>,
    data: Vec<u8>,
}

fn read_entries(mut bytes: &[u8]) -> Vec<Entry> {
    fn u16_at(bytes: &mut &[u8]) -> u16 {
        let v = u16::from_be_bytes([bytes[0], bytes[1]]);
        *bytes = &bytes[2..];
        v
    }
    fn counted(bytes: &mut &[u8]) -> Vec<u8> {
        let len = usize::from(u16_at(bytes));
        let field = bytes[..len].to_vec();
        *bytes = &bytes[len..];
        field
    }
    let mut entries = Vec::new();
    while !bytes.is_empty() {
        let family = u16_at(&mut bytes);
        entries.push(Entry {
            family,
            address: counted(&mut bytes),
            number: counted(&mut bytes),
            name: counted(&mut bytes),
            data: counted(&mut bytes),
        });
    }
    entries
}

/// libXau's `XauGetBestAuthByAddr` match for one entry: what an X client on
/// the host looks up for `localhost:<display>` (a loopback TCP display is
/// looked up as `FamilyLocal` with the host's name).
fn xau_matches(entry: &Entry, family: u16, address: &[u8], display: &str) -> bool {
    let family_ok = family == FAMILY_WILD
        || entry.family == FAMILY_WILD
        || (entry.family == family && entry.address == address);
    let number_ok = entry.number.is_empty() || entry.number == display.as_bytes();
    family_ok && number_ok
}

fn disk(home: Option<&str>) -> SharedDisk {
    let mut disk = Disk::default();
    disk.home = home.map(str::to_string);
    Arc::new(Mutex::new(disk))
}

// ── The entry ───────────────────────────────────────────────────────────

#[test]
fn the_entry_is_a_valid_mit_magic_cookie_for_the_display() {
    let bytes = xauthority_entry(10, COOKIE).expect("hex cookie");
    let entries = read_entries(&bytes);
    assert_eq!(
        entries,
        vec![Entry {
            family: FAMILY_WILD,
            address: Vec::new(),
            number: b"10".to_vec(),
            name: b"MIT-MAGIC-COOKIE-1".to_vec(),
            data: hex::decode(COOKIE).unwrap(),
        }]
    );
    assert_eq!(entries[0].data.len(), 16);
}

#[test]
fn an_x_client_on_any_host_name_finds_the_entry_for_its_display_only() {
    let entries = read_entries(&xauthority_entry(12, COOKIE).unwrap());
    // FamilyLocal (256) with whatever the Windows host is called.
    assert!(xau_matches(&entries[0], 256, b"WIN-HOST", "12"));
    assert!(xau_matches(&entries[0], 0, &[127, 0, 0, 1], "12"));
    assert!(!xau_matches(&entries[0], 256, b"WIN-HOST", "13"));
}

#[test]
fn a_cookie_that_is_not_hex_makes_no_entry() {
    for cookie in ["", "zz", "abc", "ab; rm", "0011\n"] {
        assert_eq!(xauthority_entry(10, cookie), None, "{cookie:?}");
    }
}

// ── Paths ───────────────────────────────────────────────────────────────

#[test]
fn sftp_home_paths_become_windows_paths() {
    let cases = [
        ("/C:/Users/alice", Some("C:\\Users\\alice")),
        ("/c:/Users/Ann O'Neil/", Some("c:\\Users\\Ann O'Neil\\")),
        ("C:/Users/bob", Some("C:\\Users\\bob")),
        ("/D:", Some("D:\\")),
        ("/home/alice", None),
        ("/", None),
        ("", None),
        ("/1:/x", None),
        ("/C:x", None),
    ];
    for (sftp, windows) in cases {
        assert_eq!(windows_path_from_sftp(sftp).as_deref(), windows, "{sftp:?}");
    }
}

#[test]
fn every_session_gets_its_own_file_name() {
    let a = xauthority_file_name();
    let b = xauthority_file_name();
    assert_ne!(a, b);
    assert!(a.starts_with(".termihub-xauth-"), "{a}");
    assert_eq!(a.len(), ".termihub-xauth-".len() + 16);
}

#[test]
fn only_windows_powershell_and_cmd_use_the_file() {
    assert!(uses_xauthority_file(RemoteShell::PowerShell));
    assert!(uses_xauthority_file(RemoteShell::Cmd));
    for shell in [
        RemoteShell::Posix,
        RemoteShell::WindowsPosix,
        RemoteShell::UnixPowerShell,
        RemoteShell::Fish {
            native_integration: false,
            windows: true,
        },
        RemoteShell::Unknown,
    ] {
        assert!(!uses_xauthority_file(shell), "{shell:?}");
    }
}

// ── The typed setup ─────────────────────────────────────────────────────

const PATH: &str = "C:\\Users\\alice\\.termihub-xauth-0123456789abcdef";

#[test]
fn the_windows_setup_sets_xauthority_and_never_the_cookie() {
    assert_eq!(
        xauthority_setup_line(RemoteShell::PowerShell, PATH).as_deref(),
        Some(format!("$env:XAUTHORITY='{PATH}'\r").as_str())
    );
    assert_eq!(
        xauthority_setup_line(RemoteShell::Cmd, PATH).as_deref(),
        Some(format!("set \"XAUTHORITY={PATH}\"\r").as_str())
    );
    for shell in [RemoteShell::PowerShell, RemoteShell::Cmd] {
        let mut typed = x11_setup_lines(shell, 10, Some(COOKIE));
        typed.extend(xauthority_setup_line(shell, PATH));
        let typed = typed.concat();
        assert!(typed.contains("DISPLAY"), "{shell:?}: {typed:?}");
        assert!(typed.contains("XAUTHORITY"), "{shell:?}: {typed:?}");
        assert!(!typed.contains(COOKIE), "{shell:?}: {typed:?}");
    }
}

#[test]
fn other_shells_get_no_xauthority_line() {
    for shell in [
        RemoteShell::Posix,
        RemoteShell::WindowsPosix,
        RemoteShell::UnixPowerShell,
        RemoteShell::Unknown,
    ] {
        assert_eq!(xauthority_setup_line(shell, PATH), None, "{shell:?}");
    }
}

#[test]
fn an_untypeable_path_is_never_typed() {
    assert_eq!(
        xauthority_setup_line(RemoteShell::PowerShell, "C:\\a\r\nrm x"),
        None
    );
    assert_eq!(xauthority_setup_line(RemoteShell::Cmd, "C:\\100%\\x"), None);
    assert_eq!(xauthority_setup_line(RemoteShell::Cmd, ""), None);
    // PowerShell's single quote is doubled, so the path stays one literal.
    assert_eq!(
        xauthority_setup_line(RemoteShell::PowerShell, "C:\\Users\\O'Neil\\x").as_deref(),
        Some("$env:XAUTHORITY='C:\\Users\\O''Neil\\x'\r")
    );
}

// ── Over SFTP ───────────────────────────────────────────────────────────

#[tokio::test]
async fn install_writes_the_entry_under_the_home_folder_and_remove_deletes_it() {
    let disk = disk(Some(HOME));
    let session = server::session(&disk).await;
    let installed = install(&session, 10, COOKIE).await.expect("installed");

    let name = installed
        .sftp_path
        .strip_prefix(&format!("{HOME}/"))
        .expect("under the home folder");
    assert!(name.starts_with(".termihub-xauth-"), "{name}");
    assert_eq!(installed.windows_path, format!("C:\\Users\\alice\\{name}"));
    {
        let disk = disk.lock().unwrap();
        let bytes = disk.files.get(&installed.sftp_path).expect("file written");
        assert_eq!(bytes, &xauthority_entry(10, COOKIE).unwrap());
        assert_eq!(disk.open(&installed.sftp_path), (0, 0), "handle closed");
    }

    remove(&session, &installed.sftp_path).await;
    assert!(disk.lock().unwrap().files.is_empty(), "file removed");
}

#[tokio::test]
async fn a_home_folder_that_is_no_drive_path_installs_nothing() {
    let disk = disk(Some("/home/alice"));
    let session = server::session(&disk).await;
    let err = install(&session, 10, COOKIE).await.unwrap_err();
    assert!(err.contains("Windows"), "{err}");
    assert!(disk.lock().unwrap().files.is_empty());
}

#[tokio::test]
async fn a_failed_write_leaves_no_file_behind() {
    let disk = disk(Some(HOME));
    disk.lock().unwrap().failing_writes = 1;
    let session = server::session(&disk).await;
    assert!(install(&session, 10, COOKIE).await.is_err());
    assert!(disk.lock().unwrap().files.is_empty());
}

#[tokio::test]
async fn a_non_hex_cookie_installs_nothing() {
    let disk = disk(Some(HOME));
    let session = server::session(&disk).await;
    assert!(install(&session, 10, "not hex").await.is_err());
    assert!(disk.lock().unwrap().files.is_empty());
}

#[tokio::test]
async fn removing_a_missing_file_is_quiet() {
    let disk = disk(Some(HOME));
    let session = server::session(&disk).await;
    remove(&session, "/C:/Users/alice/.termihub-xauth-gone").await;
}
