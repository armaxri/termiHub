//! Small utility helpers shared across the core crate.

pub mod backoff;
pub mod console_ctrl;
pub mod entry_extra;
pub mod host_env;
pub mod list_folders;
pub mod no_window;
pub mod persist;
pub mod program_dirs;
pub mod quote_name;
pub mod reorder;
pub mod service_cause;
pub mod service_host;
pub mod sha256;
pub mod shell_quote;
#[cfg(test)]
pub(crate) mod test_net;
pub mod time;
pub mod version;
