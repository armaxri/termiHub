//! known_hosts reader (#7754) — stub, implemented in the next commit.

use std::path::{Path, PathBuf};

use russh::keys::{Algorithm, PublicKey};

use super::host_key::{KnownHostsStatus, RecordedHostKey};

/// What the known_hosts files say about a presented key.
pub(crate) struct KnownHostsLookup {
    pub status: KnownHostsStatus,
    pub previous: Vec<RecordedHostKey>,
}

pub(crate) fn lookup(
    _host: &str,
    _port: u16,
    _key: &PublicKey,
    _files: &[PathBuf],
) -> KnownHostsLookup {
    KnownHostsLookup {
        status: KnownHostsStatus::Unknown,
        previous: Vec::new(),
    }
}

pub(crate) fn recorded_algorithms(_host: &str, _port: u16, _files: &[PathBuf]) -> Vec<Algorithm> {
    Vec::new()
}

pub(crate) fn preferred_key_order(
    _recorded: &[Algorithm],
    default: &[Algorithm],
) -> Vec<Algorithm> {
    default.to_vec()
}

pub(crate) fn host_matches(_patterns: &str, _name: &str) -> bool {
    false
}

pub(crate) fn known_hosts_files(_home: Option<&Path>, _global: Option<&Path>) -> Vec<PathBuf> {
    Vec::new()
}

pub(crate) fn global_known_hosts_file() -> Option<PathBuf> {
    None
}

#[cfg(test)]
#[path = "known_hosts_tests.rs"]
mod tests;
