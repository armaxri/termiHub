pub mod about;
pub mod agent;
pub mod agent_docker;
pub mod agent_serial;
pub mod automations;
pub mod backup;
pub mod connection;
pub mod connection_path;
pub mod credential;
pub mod credential_vault;
pub mod diagnostics;
pub mod embedded_servers;
pub mod export_file;
pub mod file_bookmarks;
pub mod files;
pub mod import_local_paths;
pub mod inventory_import;
pub mod local_process;
pub mod local_process_interpreters;
pub mod local_process_policy;
pub mod logs;
pub mod mobaxterm_import;
pub mod named_credential;
pub mod network;
pub mod open_external;
pub mod os_auth;
pub mod plugin;
pub mod plugin_fetch;
pub mod plugin_index;
pub mod plugin_update;
pub mod portable;
pub mod projection;
pub mod putty_import;
// Test-bridge-only diagnostic projection region (#2164). Gated so it
// is compiled out of release builds along with the rest of the test bridge.
#[cfg(feature = "test-bridge")]
pub mod projection_diag;
pub mod remote_desktop;
pub mod remote_desktop_browse;
pub mod remote_desktop_image;
pub mod remote_desktop_monitors;
pub mod restore_mode;
pub mod saved_secrets;
pub mod schedules;
pub mod session;
pub mod session_history;
pub mod shell_integration;
pub mod spawn;
pub mod ssh_config_import;
pub mod ssh_config_proxy_command;
pub mod ssh_host_key;
pub mod ssh_keygen;
// Test-bridge-only fs grant for stubbed native dialogs (#4122). Gated
// so release builds have no command that widens the fs scope.
#[cfg(feature = "test-bridge")]
pub mod test_dialog;
#[cfg(test)]
mod test_http_server;
pub mod transfer;
pub mod update;
pub mod update_develop;
pub mod update_install;
pub mod window;
/// Tab tear-off placement (#7059).
pub mod window_drop;
/// Saved window position and size (#7057).
pub mod window_geometry;
// Static guard: no synchronous command may reach window creation (#4024).
#[cfg(test)]
mod window_creation_guard;
pub mod workspace;
pub mod xserver;
