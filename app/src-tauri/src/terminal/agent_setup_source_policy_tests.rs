//! Which binary sources a build may install (#7672).

use super::*;

fn branch() -> AgentBinarySource {
    AgentBinarySource::BranchBuild {
        branch: "feature/666-my-branch".to_string(),
    }
}

fn local() -> AgentBinarySource {
    AgentBinarySource::LocalFile {
        path: "/tmp/termihub-agent".to_string(),
    }
}

#[test]
fn release_build_refuses_a_branch_build() {
    let err = check_binary_source_allowed(&branch(), BuildChannel::Release).unwrap_err();
    assert!(err.contains("Branch builds"), "{err}");
    assert!(err.contains("development builds"), "{err}");
}

#[test]
fn release_build_allows_github_download_and_local_file() {
    assert!(
        check_binary_source_allowed(&AgentBinarySource::GithubDownload, BuildChannel::Release)
            .is_ok()
    );
    assert!(check_binary_source_allowed(&local(), BuildChannel::Release).is_ok());
}

#[test]
fn dev_build_allows_every_source() {
    for source in [AgentBinarySource::GithubDownload, branch(), local()] {
        assert!(check_binary_source_allowed(&source, BuildChannel::Dev).is_ok());
    }
}

#[test]
fn only_dev_builds_offer_branch_builds() {
    assert!(BuildChannel::Dev.allows_branch_builds());
    assert!(!BuildChannel::Release.allows_branch_builds());
}

#[test]
fn channel_follows_the_agent_trust_policy_flag() {
    assert_eq!(BuildChannel::from_is_dev(true), BuildChannel::Dev);
    assert_eq!(BuildChannel::from_is_dev(false), BuildChannel::Release);
}

#[test]
fn release_build_hides_the_build_branch() {
    assert_eq!(
        offered_build_branch(Some("feature/666-x"), BuildChannel::Release),
        None
    );
    assert_eq!(
        offered_build_branch(Some("feature/666-x"), BuildChannel::Dev).as_deref(),
        Some("feature/666-x")
    );
}

#[test]
fn main_develop_and_unknown_are_never_offered_as_a_branch() {
    for b in ["", "unknown", "main", "develop"] {
        assert_eq!(
            offered_build_branch(Some(b), BuildChannel::Dev),
            None,
            "{b}"
        );
    }
    assert_eq!(offered_build_branch(None, BuildChannel::Dev), None);
}
