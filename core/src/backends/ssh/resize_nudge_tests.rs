use super::*;

/// Identification lines of hosts that are not Windows OpenSSH: none of them
/// has a ConPTY in front of its shell, so none may get the nudge (#6364).
const OTHER_HOSTS: [&str; 6] = [
    "SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13.5",
    "SSH-2.0-OpenSSH_9.8",
    "SSH-2.0-dropbear_2022.83",
    "SSH-2.0-russh_0.65.1",
    "SSH-2.0-libssh_0.10.6",
    "",
];

#[test]
fn detect_nudges_a_windows_openssh_host() {
    for id in [
        "SSH-2.0-OpenSSH_for_Windows_9.5",
        "SSH-2.0-OpenSSH_for_Windows_8.1",
        "SSH-2.0-OpenSSH_for_Windows_9.5p1, LibreSSL 3.8.2",
    ] {
        assert!(SshResizeNudge::Detect.applies_to(Some(id)), "{id}");
    }
}

#[test]
fn detect_never_nudges_another_host() {
    for id in OTHER_HOSTS {
        assert!(!SshResizeNudge::Detect.applies_to(Some(id)), "{id:?}");
    }
    // A server whose identification is not known yet gets nothing.
    assert!(!SshResizeNudge::Detect.applies_to(None));
}

#[test]
fn off_never_nudges() {
    assert!(!SshResizeNudge::Off.applies_to(Some("SSH-2.0-OpenSSH_for_Windows_9.5")));
    for id in OTHER_HOSTS {
        assert!(!SshResizeNudge::Off.applies_to(Some(id)));
    }
    assert!(!SshResizeNudge::Off.applies_to(None));
}

#[test]
fn the_default_is_detect() {
    assert_eq!(SshResizeNudge::default(), SshResizeNudge::Detect);
}

#[test]
fn a_window_change_sends_the_nudge_only_when_it_applies() {
    assert_eq!(
        SshResizeNudge::after_window_change(true),
        Some(&b"\x1b[16;42;0;0;0;1_"[..])
    );
    assert_eq!(SshResizeNudge::after_window_change(false), None);
}

/// The SSH nudge is the local MSYS nudge's record (#6078): one Shift key-up.
#[cfg(feature = "local-shell")]
#[test]
fn the_nudge_is_the_local_msys_nudge() {
    assert_eq!(
        RESIZE_NUDGE,
        crate::backends::local_shell_resize_nudge::RESIZE_NUDGE
    );
}
