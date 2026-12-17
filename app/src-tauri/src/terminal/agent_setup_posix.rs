//! The agent setup script for POSIX hosts (#5822, #5999).
//!
//! The script itself is `agent_setup_posix.sh`; its head says how it keeps a
//! working agent through a failure at any point. The setup uploads it next to
//! the agent and `exec`s it in the setup tab's shell, so its exit code is the
//! tab's: 0 installed, anything else failed, with one code that says more.
//!
//! The setup installs no service. An earlier "Install as service" option
//! wrote a root systemd unit; the setup and every deploy or update remove it
//! (#7662, [`legacy_service_cleanup_command`]).

/// The script's exit code when the setup failed and the agent that was
/// installed before is still in place and starts. The setup tab reads it
/// (`agentSetupTabNotice`).
pub(super) const EXIT_PREVIOUS_KEPT: i32 = 10;

/// The script, with `__PLACEHOLDER__`s for [`generate_setup_script`].
pub(super) const SETUP_SCRIPT_TEMPLATE: &str = include_str!("agent_setup_posix.sh");

/// `remove_legacy_service`, which the setup script and
/// [`legacy_service_cleanup_command`] share (#7662).
const LEGACY_SERVICE_SCRIPT: &str = include_str!("agent_legacy_service.sh");

/// Generate the POSIX setup script that installs `binary_src` to `remote_path`.
///
/// `remote_path` was checked by `validate_posix_agent_path` and `binary_src`
/// is inside a dir checked by `parse_prepared_upload_dir`, so both are safe
/// inside double quotes.
pub fn generate_setup_script(remote_path: &str, binary_src: &str) -> String {
    without_markers(&fill_setup_script(remote_path, binary_src))
}

fn fill_setup_script(remote_path: &str, binary_src: &str) -> String {
    SETUP_SCRIPT_TEMPLATE
        .replace("__BINARY_SRC__", binary_src)
        .replace("__INSTALL_PATH__", remote_path)
        .replace("__EXIT_PREVIOUS_KEPT__", &EXIT_PREVIOUS_KEPT.to_string())
        .replace("__LEGACY_SERVICE__\n", LEGACY_SERVICE_SCRIPT)
}

/// The line of the script that names the dir of the legacy unit; the tests
/// move it into a scratch dir.
#[cfg(all(test, unix))]
const LEGACY_UNIT_DIR_LINE: &str = "LEGACY_UNIT_DIR=/etc/systemd/system";

/// The command a deploy or update runs on a POSIX host to remove the root
/// systemd unit that the setup's old "Install as service" option wrote
/// (#7662): the setup script's own `remove_legacy_service`, run through `sh -c`
/// whatever the login shell is.
///
/// It runs over a plain exec, where sudo cannot ask for a password, so it uses
/// `sudo -n`: with passwordless sudo, or as root, the unit is stopped, disabled
/// and removed; otherwise it prints how to remove it and exits non-zero, and
/// the next setup (whose sudo may ask) removes it. It prints nothing when
/// there is no such unit.
pub(crate) fn legacy_service_cleanup_command() -> String {
    // The script holds no single quote, so it needs no escaping inside them.
    format!(
        "sh -c 'say() {{ printf \"%s\\n\" \"$*\"; }}\n{LEGACY_SERVICE_SCRIPT}\
         LEGACY_SUDO=\"\"\n\
         if [ \"$(id -u)\" -ne 0 ]; then LEGACY_SUDO=\"sudo -n\"; fi\n\
         remove_legacy_service\n'"
    )
}

/// What [`legacy_service_probe_command`] prints when the root unit is there.
pub(crate) const LEGACY_SERVICE_PRESENT: &str = "legacy-service-present";
/// What [`legacy_service_probe_command`] prints when it is not.
pub(crate) const LEGACY_SERVICE_ABSENT: &str = "legacy-service-absent";

/// A read-only check for the root unit [`legacy_service_cleanup_command`]
/// removes (#7858): it prints [`LEGACY_SERVICE_PRESENT`] or
/// [`LEGACY_SERVICE_ABSENT`] and changes nothing, so it needs no sudo. A
/// finished setup runs it to learn whether its own removal worked.
pub(crate) fn legacy_service_probe_command() -> String {
    format!(
        "sh -c '{LEGACY_SERVICE_SCRIPT}\
         if legacy_service_present; then echo {LEGACY_SERVICE_PRESENT}; \
         else echo {LEGACY_SERVICE_ABSENT}; fi\n'"
    )
}

/// Read the output of [`legacy_service_probe_command`]: `Some(true)` when the
/// unit is there, `Some(false)` when it is not, `None` when the output says
/// neither (the check did not run).
pub(crate) fn parse_legacy_service_probe(output: &str) -> Option<bool> {
    output.lines().map(str::trim).find_map(|line| match line {
        LEGACY_SERVICE_PRESENT => Some(true),
        LEGACY_SERVICE_ABSENT => Some(false),
        _ => None,
    })
}

/// Drop the `#@` lines, which only the tests use.
fn without_markers(script: &str) -> String {
    script
        .lines()
        .filter(|line| line.trim() != "#@")
        .map(|line| format!("{line}\n"))
        .collect()
}

#[cfg(test)]
#[path = "agent_setup_posix_tests.rs"]
mod tests;
