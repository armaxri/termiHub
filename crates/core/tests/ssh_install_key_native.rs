#![cfg(all(feature = "ssh", unix))]
//! "Install on server…" (#7076) against the **native** loopback sshd fixture
//! with a scratch `HOME`: the key lands in the scratch home's
//! `~/.ssh/authorized_keys` once, and a second install adds nothing. The
//! fixture authorizes logins from its own state dir, so the file written here
//! never changes who can log in, and the real `~/.ssh` is never touched.
//!
//! Run locally with:
//!
//! ```sh
//! eval "$(scripts/internal/native-sshd-fixture.sh up --scratch-home)"
//! cargo test -p termihub-core --features ssh --test ssh_install_key_native
//! scripts/internal/native-sshd-fixture.sh down
//! ```

mod common;

use std::path::PathBuf;

use common::require_native_sshd;
use termihub_core::backends::ssh::install_key::{install_public_key, KeyInstallOutcome};

/// A public key used only by this test; it is removed again afterwards.
const KEY: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDVFpwE5hEtAx73ql355V98pVGqsV+iXY6RE9gSQQPA3 termihub-install-key-native-test";

#[tokio::test]
async fn installs_the_key_once_in_the_scratch_home() {
    let sshd = require_native_sshd!();
    let Some(home) = sshd.scratch_home.clone() else {
        eprintln!("SKIPPED: the native sshd fixture has no scratch home (--scratch-home)");
        return;
    };
    let file = PathBuf::from(&home).join(".ssh/authorized_keys");
    let before = std::fs::read_to_string(&file).ok();

    let config = sshd.key_config();
    let first = install_public_key(&config, KEY, None).await.unwrap();
    let second = install_public_key(&config, KEY, None).await.unwrap();

    let after = std::fs::read_to_string(&file).unwrap_or_default();
    // Put the file back the way it was before asserting.
    match &before {
        Some(content) => std::fs::write(&file, content).unwrap(),
        None => std::fs::remove_file(&file).unwrap(),
    }

    assert_eq!(first, KeyInstallOutcome::Installed);
    assert_eq!(second, KeyInstallOutcome::AlreadyInstalled);
    assert_eq!(after.lines().filter(|l| *l == KEY).count(), 1, "{after}");
}
