//! Which agent binary sources a build may install (#7672).
//!
//! A branch build (`agent-branch-<name>`) is never signed by a termiHub key,
//! so only a development build offers it. A release build refuses it here, in
//! the backend, whatever the dialog sent; the dialog hides it too, from
//! [`RemoteArchInfo::branch_builds_allowed`](super::agent_setup::RemoteArchInfo).
//! A local file stays allowed in every build: the dialog says it is not
//! verified and asks for a confirmation before it is installed.

use crate::terminal::agent_binary;
use crate::terminal::agent_setup::AgentBinarySource;

/// The channel of the running build, as far as agent installs are concerned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BuildChannel {
    /// A development build: debug, CI dev build or `-dev` version.
    Dev,
    /// A release build: only verified agent downloads (and confirmed local files).
    Release,
}

impl BuildChannel {
    /// The channel for a build whose agent trust policy is (`true`) or is not
    /// the relaxed dev one.
    pub fn from_is_dev(is_dev: bool) -> Self {
        if is_dev {
            Self::Dev
        } else {
            Self::Release
        }
    }

    /// The running build's channel. Follows the same flag as the agent
    /// download's signature policy, so both always agree.
    pub fn current() -> Self {
        Self::from_is_dev(agent_binary::is_dev_build(env!("CARGO_PKG_VERSION")))
    }

    /// Whether this build may install an (unsigned) branch build.
    pub fn allows_branch_builds(self) -> bool {
        self == Self::Dev
    }
}

/// Refuse a binary source the build's channel does not allow.
///
/// Returns the reason in plain words when it is refused.
pub fn check_binary_source_allowed(
    source: &AgentBinarySource,
    channel: BuildChannel,
) -> Result<(), String> {
    match source {
        AgentBinarySource::BranchBuild { .. } if !channel.allows_branch_builds() => Err(
            "Branch builds of the agent are not signed by termiHub and are only available in \
             development builds. Download the agent from GitHub, or use a local file."
                .to_string(),
        ),
        _ => Ok(()),
    }
}

/// The build branch the dialog pre-fills its branch-build option with.
///
/// `None` in a release build, which offers no branch build, and for
/// main/develop/unknown, which the regular download already serves.
pub fn offered_build_branch(build_branch: Option<&str>, channel: BuildChannel) -> Option<String> {
    if !channel.allows_branch_builds() {
        return None;
    }
    build_branch
        .filter(|b| !b.is_empty() && *b != "unknown" && *b != "main" && *b != "develop")
        .map(str::to_string)
}

#[cfg(test)]
#[path = "agent_setup_source_policy_tests.rs"]
mod tests;
