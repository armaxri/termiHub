pub mod agent_crash_notice;
pub mod agent_crash_reports;
pub mod agent_logs;
/// Every app-owned write location, resolved for installed/portable mode (#5764).
pub mod app_dirs;
/// Run a blocking host probe off the main thread (#6423).
pub mod blocking_probe;
/// Ending a child with everything it started: Windows job objects (#7335).
pub(crate) mod child_job;
pub mod config_paths;
/// Exclusive OS lock on the portable `data/` dir so the same portable folder
/// cannot run twice and clobber its own config (#3100).
pub mod data_dir_lock;
pub mod diagnostics_bundle;
pub mod docker_detect;
/// Skip-or-hard-fail gate for the in-crate Docker-backed tests (#3978).
#[cfg(test)]
pub(crate) mod docker_fixture_gate;
pub mod download;
pub mod errors;
pub mod expand;
pub mod export_save;
pub mod file_log;
/// Rotating, size-capped application log file written to the platform's
/// conventional log directory (#1570).
/// Percent-encoded `file://` URIs for the Linux clipboard (#1815). Also built
/// for unit tests on every Unix, so macOS runs the encoding tests too.
#[cfg(any(target_os = "linux", all(unix, test)))]
pub mod file_uri;
pub mod fs;
/// Carries a test instance's `TERMIHUB_*` identity across the Windows
/// Installer restart of an in-app update (#6298). Test-bridge-only, like the
/// bridge itself: a release build never reads its environment from arguments.
#[cfg(feature = "test-bridge")]
pub mod installer_identity;
/// Efficient byte transport across the Tauri IPC boundary via base64.
pub mod ipc_bytes;
pub mod log_capture;
/// macOS anti-throttling for the headless full-app E2E test bridge (#2480).
/// Test-bridge-only; compiled out of release builds.
#[cfg(all(target_os = "macos", feature = "test-bridge"))]
pub mod macos_unthrottle;
/// Schema-version migration + downgrade data-safety for the JSON config stores.
pub mod migrate;
/// External links opened with the host environment from an AppImage (#7347).
pub mod open_external;
pub mod panic_hook;
pub mod portable;
/// Owner-only folders and files for data other local users must not read
/// (#7674, #7726).
pub mod private_dir;
/// The path that starts this termiHub again: the `.AppImage` file, or the
/// executable (#7316).
pub mod program_path;
/// Self-relaunch that keeps the instance's environment and identity (#5647).
pub mod relaunch;
pub mod remote_exec;
/// The one reorder of every user-ordered list (#7906).
pub mod reorder;
pub mod shell_detect;
/// Single-instance enforcement (per user) for installed release builds.
/// Prevents two copies clobbering shared config/session
/// files by focusing the running window and exiting the second launch.
pub mod single_instance;
pub mod ssh_auth;
pub mod ssh_key_convert;
pub mod ssh_key_validate;
/// Ed25519 key generation and public-key lookup for the key path field (#6967).
pub mod ssh_keygen;
/// Cross-platform WebSocket test bridge (#801) + its CSP relaxation.
/// Test-only; compiled out of release builds via the `test-bridge`
/// feature so the shipped binary can never be switched into bridge mode.
#[cfg(feature = "test-bridge")]
pub mod test_bridge;
pub mod vscode;
/// Linux-only WebKitGTK webview console + page-load diagnostics for the full-app
/// test bridge (#2646). Test-bridge-only; compiled out of release.
#[cfg(all(target_os = "linux", feature = "test-bridge"))]
pub mod webview_console;
