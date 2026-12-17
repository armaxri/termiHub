//! Setup reads the agent binary once, checks those bytes and uploads them
//! (#7776).

use std::path::{Path, PathBuf};

use termihub_core::agent_update_signature::test_support::{sign_digest, test_signing_key};
use termihub_core::agent_update_signature::SignaturePolicy;
use termihub_core::util::sha256::sha256_hex_of_bytes;

use super::*;

const KEY_SEED: u8 = 7;
const OTHER_KEY_SEED: u8 = 9;
const AGENT: &[u8] = b"the termihub agent";

fn release_policy() -> SignaturePolicy {
    SignaturePolicy::strict(vec![test_signing_key(KEY_SEED).verifying_key()])
}

fn dev_policy() -> SignaturePolicy {
    SignaturePolicy::new(vec![test_signing_key(KEY_SEED).verifying_key()], true)
}

fn signature(seed: u8, bytes: &[u8]) -> String {
    sign_digest(&test_signing_key(seed), &sha256_hex_of_bytes(bytes))
}

/// Write `bytes` as an agent binary in `dir`, with an optional `.sig` and
/// `.sha256` sidecar.
fn agent_file(dir: &Path, bytes: &[u8], sig: Option<String>, checksum: bool) -> PathBuf {
    let path = dir.join("termihub-agent");
    std::fs::write(&path, bytes).unwrap();
    if let Some(sig) = sig {
        std::fs::write(dir.join("termihub-agent.sig"), sig).unwrap();
    }
    if checksum {
        std::fs::write(
            dir.join("termihub-agent.sha256"),
            format!("{}  termihub-agent\n", sha256_hex_of_bytes(bytes)),
        )
        .unwrap();
    }
    path
}

// ── A binary termiHub resolved ─────────────────────────────────────────────

#[test]
fn a_signed_resolved_binary_is_read_once_and_verified() {
    let dir = tempfile::tempdir().unwrap();
    let path = agent_file(dir.path(), AGENT, Some(signature(KEY_SEED, AGENT)), true);
    let binary = read_resolved_binary(&path, &release_policy()).unwrap();
    assert_eq!(binary.bytes, AGENT);
    assert_eq!(binary.trust, BinaryTrust::Verified);
}

#[test]
fn a_resolved_binary_swapped_after_resolution_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = agent_file(dir.path(), AGENT, Some(signature(KEY_SEED, AGENT)), true);
    // Resolution checked the file; then someone swaps it before the upload.
    std::fs::write(&path, b"a swapped binary").unwrap();
    let err = read_resolved_binary(&path, &release_policy()).unwrap_err();
    assert!(err.contains("changed after it was checked"), "{err}");
}

#[test]
fn a_swap_without_a_checksum_sidecar_is_caught_by_the_signature() {
    let dir = tempfile::tempdir().unwrap();
    let path = agent_file(dir.path(), AGENT, Some(signature(KEY_SEED, AGENT)), false);
    std::fs::write(&path, b"a swapped binary").unwrap();
    let err = read_resolved_binary(&path, &release_policy()).unwrap_err();
    assert!(err.contains("Signature verification failed"), "{err}");
}

#[test]
fn a_release_build_refuses_an_unsigned_resolved_binary() {
    let dir = tempfile::tempdir().unwrap();
    let path = agent_file(dir.path(), AGENT, None, true);
    assert!(read_resolved_binary(&path, &release_policy()).is_err());
}

#[test]
fn a_dev_build_installs_an_unsigned_resolved_binary_as_unverified() {
    let dir = tempfile::tempdir().unwrap();
    let path = agent_file(dir.path(), AGENT, None, false);
    let binary = read_resolved_binary(&path, &dev_policy()).unwrap();
    assert_eq!(binary.trust, BinaryTrust::Unverified);
    assert_eq!(binary.bytes, AGENT);
}

// ── A local file ───────────────────────────────────────────────────────────

#[test]
fn a_local_file_without_a_signature_is_unverified() {
    let dir = tempfile::tempdir().unwrap();
    let path = agent_file(dir.path(), AGENT, None, false);
    let binary = read_local_binary(&path, &release_policy()).unwrap();
    assert_eq!(binary.trust, BinaryTrust::Unverified);
    assert_eq!(binary.bytes, AGENT);
    assert_eq!(
        check_local_binary(&path, &release_policy()),
        LocalAgentBinaryCheck::Unverified
    );
}

#[test]
fn a_local_file_with_a_trusted_signature_is_verified() {
    let dir = tempfile::tempdir().unwrap();
    let path = agent_file(dir.path(), AGENT, Some(signature(KEY_SEED, AGENT)), false);
    let binary = read_local_binary(&path, &release_policy()).unwrap();
    assert_eq!(binary.trust, BinaryTrust::Verified);
    assert_eq!(
        check_local_binary(&path, &release_policy()),
        LocalAgentBinaryCheck::Verified
    );
}

#[test]
fn a_local_file_signed_by_an_untrusted_key_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = agent_file(
        dir.path(),
        AGENT,
        Some(signature(OTHER_KEY_SEED, AGENT)),
        false,
    );
    assert!(read_local_binary(&path, &release_policy()).is_err());
    assert!(matches!(
        check_local_binary(&path, &dev_policy()),
        LocalAgentBinaryCheck::Rejected { .. }
    ));
}

#[test]
fn a_local_file_changed_after_signing_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = agent_file(dir.path(), AGENT, Some(signature(KEY_SEED, AGENT)), false);
    std::fs::write(&path, b"an edited binary").unwrap();
    let err = read_local_binary(&path, &release_policy()).unwrap_err();
    assert!(err.contains("does not verify"), "{err}");
}

#[test]
fn a_missing_local_file_is_rejected_with_a_reason() {
    let dir = tempfile::tempdir().unwrap();
    let check = check_local_binary(&dir.path().join("nope"), &release_policy());
    let LocalAgentBinaryCheck::Rejected { reason } = check else {
        panic!("expected Rejected, got {check:?}");
    };
    assert!(reason.contains("Cannot read"), "{reason}");
}

#[test]
fn the_check_serializes_with_a_status_tag() {
    assert_eq!(
        serde_json::to_value(LocalAgentBinaryCheck::Verified).unwrap(),
        serde_json::json!({ "status": "verified" })
    );
    assert_eq!(
        serde_json::to_value(LocalAgentBinaryCheck::Rejected { reason: "x".into() }).unwrap(),
        serde_json::json!({ "status": "rejected", "reason": "x" })
    );
}
