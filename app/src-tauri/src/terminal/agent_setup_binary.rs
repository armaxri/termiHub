//! The agent binary a setup uploads (#7776).
//!
//! Setup reads the binary **once** into memory, checks those bytes and uploads
//! the same bytes, the way the deploy path does (`verify_deploy_bytes`, #3330).
//! A file swapped on disk after it was resolved is caught by the check, and
//! one swapped after the read is never uploaded.
//!
//! - A binary termiHub resolved (download or cache) is checked against its
//!   `.sha256` sidecar when one is present, and its `.sig` sidecar under the
//!   build's signature policy.
//! - A local file is verified when a `.sig` sidecar sits next to it. A
//!   signature that does not verify refuses the file; a file without one is
//!   unverified, which the user confirmed in the dialog (#7672).
//!
//! The [`BinaryTrust`] of the uploaded bytes decides whether the agent row
//! carries the "unverified agent" badge after the install.

use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use termihub_core::agent_update_checksum::{checksum_sidecar_path, parse_sha256_sidecar};
use termihub_core::agent_update_signature::{SignaturePolicy, SignatureVerdict};
use termihub_core::util::sha256::sha256_hex_of_bytes;

use crate::terminal::agent_binary::read_signature_sidecar;

/// Whether a trusted termiHub key verified the bytes a setup installs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinaryTrust {
    /// A key this build trusts verified the signature over these bytes.
    Verified,
    /// No signature was checked: a local file without a `.sig` sidecar, or
    /// an unsigned dev/branch build a dev build tolerates.
    Unverified,
}

/// The bytes a setup uploads, read once, and how far they were verified.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupBinary {
    /// The exact bytes that were checked and are uploaded.
    pub bytes: Vec<u8>,
    /// What the check found.
    pub trust: BinaryTrust,
}

/// Read a binary termiHub resolved (download or cache) and check exactly the
/// bytes read: the `.sha256` sidecar when present, then the `.sig` sidecar
/// under `policy`. Resolution already checked the file on disk; this closes
/// the window in which it could have been swapped since.
pub fn read_resolved_binary(path: &Path, policy: &SignaturePolicy) -> Result<SetupBinary, String> {
    let bytes = read_binary(path)?;
    let digest = sha256_hex_of_bytes(&bytes);
    check_checksum_sidecar(path, &digest)?;
    let signature = read_signature_sidecar(path);
    let verdict = policy.verify(&digest, signature.as_deref()).map_err(|e| {
        format!(
            "Signature verification failed for {}: {e}. Refusing to install this agent binary.",
            path.display()
        )
    })?;
    Ok(SetupBinary {
        bytes,
        trust: trust_of(verdict),
    })
}

/// Read a local agent file and verify the `.sig` sidecar next to it, if any,
/// under `policy`, over exactly the bytes read.
///
/// No sidecar: the bytes are [`BinaryTrust::Unverified`]. A sidecar that does
/// not verify (a wrong key, a changed file, a malformed signature) refuses the
/// file: it claims a signature it does not have.
pub fn read_local_binary(path: &Path, policy: &SignaturePolicy) -> Result<SetupBinary, String> {
    let bytes = read_binary(path)?;
    let Some(signature) = read_signature_sidecar(path) else {
        return Ok(SetupBinary {
            bytes,
            trust: BinaryTrust::Unverified,
        });
    };
    let digest = sha256_hex_of_bytes(&bytes);
    let verdict = policy.verify(&digest, Some(&signature)).map_err(|e| {
        format!(
            "The signature next to {} does not verify: {e}. termiHub will not install this file.",
            path.display()
        )
    })?;
    Ok(SetupBinary {
        bytes,
        trust: trust_of(verdict),
    })
}

/// What the setup dialog shows for a local agent file before setup starts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase", tag = "status")]
pub enum LocalAgentBinaryCheck {
    /// A `.sig` sidecar next to the file verifies with a key this build trusts.
    Verified,
    /// No `.sig` sidecar: the user must confirm installing it unverified.
    Unverified,
    /// The file cannot be installed: it is unreadable, or its signature does
    /// not verify.
    Rejected {
        /// Why, in plain words.
        reason: String,
    },
}

/// Check a local agent file for the dialog, by the same rule the setup applies
/// ([`read_local_binary`]).
pub fn check_local_binary(path: &Path, policy: &SignaturePolicy) -> LocalAgentBinaryCheck {
    match read_local_binary(path, policy) {
        Ok(SetupBinary {
            trust: BinaryTrust::Verified,
            ..
        }) => LocalAgentBinaryCheck::Verified,
        Ok(_) => LocalAgentBinaryCheck::Unverified,
        Err(reason) => LocalAgentBinaryCheck::Rejected { reason },
    }
}

fn read_binary(path: &Path) -> Result<Vec<u8>, String> {
    fs::read(path).map_err(|e| format!("Cannot read the agent binary {}: {e}", path.display()))
}

fn trust_of(verdict: SignatureVerdict) -> BinaryTrust {
    match verdict {
        SignatureVerdict::Verified => BinaryTrust::Verified,
        SignatureVerdict::UnsignedDevBuild => BinaryTrust::Unverified,
    }
}

/// Compare `digest` with the `.sha256` sidecar next to `path`, if there is
/// one. Whether a sidecar is required was decided when the binary was
/// resolved; here a present one must match the bytes read.
fn check_checksum_sidecar(path: &Path, digest: &str) -> Result<(), String> {
    let sidecar = checksum_sidecar_path(path);
    let Ok(content) = fs::read_to_string(&sidecar) else {
        return Ok(());
    };
    let expected = parse_sha256_sidecar(&content)
        .ok_or_else(|| format!("Malformed checksum sidecar {}", sidecar.display()))?;
    if expected.eq_ignore_ascii_case(digest) {
        Ok(())
    } else {
        Err(format!(
            "The agent binary {} changed after it was checked (SHA-256 mismatch). Refusing to \
             install it.",
            path.display()
        ))
    }
}

#[cfg(test)]
#[path = "agent_setup_binary_tests.rs"]
mod tests;
