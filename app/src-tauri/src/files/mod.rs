pub mod bookmarks;
pub mod bookmarks_manager;
pub mod bookmarks_storage;
pub mod drag_out;
#[cfg(target_os = "linux")]
pub(crate) mod drag_out_gtk;
pub mod local;
pub mod local_copy;
pub mod off_main;
pub mod open_folder;
pub mod sftp;
pub mod transfer;
/// "Edit in VS Code" for a remote file: the copy, its upload and its sweep (#7726).
pub mod vscode_edit;
pub mod watcher;

pub use termihub_core::files::FileEntry;
