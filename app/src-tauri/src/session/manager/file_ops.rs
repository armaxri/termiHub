//! File-operation seam for [`SessionManager`].
//!
//! Carved out of `session/manager.rs` as a behavior-preserving prod slice: the
//! cohesive SFTP / file-browser family (`list_files`, `read_file`, `stat_file`,
//! `write_file`, `delete_file`, `rename_file`, `mkdir_file`,
//! `set_file_permissions`, and the session-scoped SFTP advanced ops /
//! transfers) lives here in a second `impl SessionManager` block. Signatures,
//! visibility, and behavior are unchanged; the block reaches the struct's
//! fields exactly as before because this is a submodule of `session::manager`.

use std::sync::Arc;

use termihub_core::backends::ssh::SftpFileBrowser;
use termihub_core::files::listing::ListPage;
use termihub_core::files::FileEntry;

use crate::files::sftp::{ElevatedWriteResult, Writability};
use crate::files::transfer::TransferDirection;
use crate::session::file_ops::FileOps;
use crate::utils::errors::TerminalError;

use super::SessionManager;

impl SessionManager {
    /// Borrow a [`FileOps`] facade over this manager's sessions (#2076).
    ///
    /// The facade is stateless — it holds only a borrow of the `sessions` map —
    /// so the public `*_file` methods below construct one per call and forward
    /// to it. This keeps the file-browser plumbing out of the manager while
    /// leaving the public API and behavior unchanged.
    fn file_ops(&self) -> FileOps<'_> {
        FileOps::new(&self.sessions).with_side_channels(&self.side_channels)
    }

    /// List directory contents via a session's file browser capability.
    pub async fn list_files(
        &self,
        session_id: &str,
        path: &str,
    ) -> Result<Vec<FileEntry>, TerminalError> {
        self.file_ops().list_dir(session_id, path).await
    }

    /// One page of a directory listing via a session's file browser
    /// capability (#7747); see [`FileOps::list_dir_page`].
    pub async fn list_files_page(
        &self,
        session_id: &str,
        path: &str,
        cursor: Option<&str>,
        limit: Option<u32>,
    ) -> Result<ListPage, TerminalError> {
        self.file_ops()
            .list_dir_page(session_id, path, cursor, limit)
            .await
    }

    /// Read a file via a session's file browser capability.
    pub async fn read_file(&self, session_id: &str, path: &str) -> Result<Vec<u8>, TerminalError> {
        self.file_ops().read_file(session_id, path).await
    }

    /// Get metadata for a single file via a session's file browser capability.
    ///
    /// Backs the editor's remote external-change detection (#1627): the frontend
    /// polls this to compare `modified`/`size` against the last-seen values. It
    /// routes through the same `connection.files.stat` RPC the file browser
    /// already uses — no new protocol.
    pub async fn stat_file(
        &self,
        session_id: &str,
        path: &str,
    ) -> Result<FileEntry, TerminalError> {
        self.file_ops().stat(session_id, path).await
    }

    /// Refuse a queued single-file transfer whose source is a folder (#3944).
    ///
    /// `session_download` / `session_upload` stream one file. Handed a folder,
    /// every executor creates the destination file first and only then fails on
    /// the read (SFTP, Docker) or the `RETR` (FTP), after its retries, leaving an
    /// empty file behind. So the source is checked up front: the remote path via
    /// the session's `stat` for a download, the local path for an upload, and a
    /// folder is refused with [`TerminalError::IsDirectory`]. A failed check is
    /// not a refusal; the transfer then reports its own error as before.
    pub async fn ensure_transfer_source_is_file(
        &self,
        session_id: &str,
        direction: TransferDirection,
        remote_path: &str,
        local_path: &str,
    ) -> Result<(), TerminalError> {
        let (source, is_folder) = match direction {
            TransferDirection::Download => (
                remote_path,
                self.stat_file(session_id, remote_path)
                    .await
                    .is_ok_and(|entry| entry.is_directory),
            ),
            TransferDirection::Upload => (
                local_path,
                // A raw address (#7853) is stat'ed as the path it names.
                match termihub_core::files::raw_path::fs_path(local_path) {
                    Ok(path) => tokio::fs::metadata(path)
                        .await
                        .is_ok_and(|meta| meta.is_dir()),
                    Err(_) => false,
                },
            ),
        };
        if is_folder {
            return Err(TerminalError::IsDirectory(source.to_string()));
        }
        Ok(())
    }

    /// Write a file via a session's file browser capability.
    pub async fn write_file(
        &self,
        session_id: &str,
        path: &str,
        data: &[u8],
    ) -> Result<(), TerminalError> {
        self.file_ops().write_file(session_id, path, data).await
    }

    /// Delete a file via a session's file browser capability.
    pub async fn delete_file(&self, session_id: &str, path: &str) -> Result<(), TerminalError> {
        self.file_ops().delete(session_id, path).await
    }

    /// Rename a file via a session's file browser capability.
    pub async fn rename_file(
        &self,
        session_id: &str,
        from: &str,
        to: &str,
    ) -> Result<(), TerminalError> {
        self.file_ops().rename(session_id, from, to).await
    }

    /// Create a directory via a session's file browser capability.
    pub async fn mkdir_file(&self, session_id: &str, path: &str) -> Result<(), TerminalError> {
        self.file_ops().mkdir(session_id, path).await
    }

    /// Change the permission bits (chmod) of a file via a session's file browser
    /// capability. `mode` is the low 12 bits of a Unix mode (e.g. `0o755`).
    pub async fn set_file_permissions(
        &self,
        session_id: &str,
        path: &str,
        mode: u32,
    ) -> Result<(), TerminalError> {
        self.file_ops()
            .set_permissions(session_id, path, mode)
            .await
    }

    /// Change the owner/group (chown) of a file via a session's file browser
    /// capability. A `None` id leaves that side unchanged.
    pub async fn set_file_owner(
        &self,
        session_id: &str,
        path: &str,
        uid: Option<u32>,
        gid: Option<u32>,
    ) -> Result<(), TerminalError> {
        self.file_ops().set_owner(session_id, path, uid, gid).await
    }

    /// Create a symlink at `link_path` pointing at `target` via a session's file
    /// browser capability.
    pub async fn create_file_symlink(
        &self,
        session_id: &str,
        target: &str,
        link_path: &str,
    ) -> Result<(), TerminalError> {
        self.file_ops()
            .create_symlink(session_id, target, link_path)
            .await
    }

    /// Copy `src` → `dest` within a session's backend (same-backend copy).
    pub async fn copy_file(
        &self,
        session_id: &str,
        src: &str,
        dest: &str,
    ) -> Result<(), TerminalError> {
        self.file_ops().copy(session_id, src, dest).await
    }

    /// Refuse a same-session paste of `src` onto itself, or of the folder
    /// `src` into its own subtree, before anything is written (#5330). Both
    /// paths are resolved on the session's backend (SFTP `realpath`, the
    /// container's `readlink -f`, the local `canonicalize`, FTP's `CWD` +
    /// `PWD`, an agent's `connection.files.realpath` (#5333), or a `.`/`..`
    /// normalisation), so a symlink alias or a respelled path is caught. See
    /// [`termihub_core::files::paste_guard`].
    pub async fn ensure_paste_allowed(
        &self,
        session_id: &str,
        src: &str,
        dest: &str,
    ) -> Result<(), TerminalError> {
        self.file_ops()
            .ensure_paste_allowed(session_id, src, dest)
            .await
    }

    /// Refuse a paste from `src_session` to the other session `dest_session`
    /// of a file onto itself, or of a folder into its own subtree, when both
    /// sessions reach one filesystem (#5355). See
    /// [`termihub_core::files::paste_guard::ensure_paste_across_allowed`].
    pub async fn ensure_paste_across_allowed(
        &self,
        src_session: &str,
        dest_session: &str,
        src: &str,
        dest: &str,
    ) -> Result<(), TerminalError> {
        self.file_ops()
            .ensure_paste_across_allowed(src_session, dest_session, src, dest)
            .await
    }

    // --- Session-scoped SFTP advanced operations & transfers (#2312) ---
    //
    // These reach the SSH-specific SFTP capabilities that do not fit on the shared
    // `FileBrowser` trait (realpath / writability probe / elevated write / exec
    // probe) and hand out an owned transfer handle, so a session-backed SSH
    // connection can drive the same advanced ops and cancellable transfers the
    // standalone `sftp_*` path offers. They only succeed for an SFTP-backed
    // session; other backends get a "not supported" `RemoteError`.

    /// Resolve a remote path to its canonical absolute form via a session's SFTP
    /// realpath (session-path mirror of `sftp_realpath`, #2312).
    pub async fn session_realpath(
        &self,
        session_id: &str,
        path: &str,
    ) -> Result<String, TerminalError> {
        self.file_ops().realpath(session_id, path).await
    }

    /// Authoritatively probe whether a remote file is writable by the connecting
    /// user via a session's SFTP write-open probe (session-path mirror of
    /// `sftp_check_writable`, #2312).
    pub async fn session_check_writable(
        &self,
        session_id: &str,
        remote_path: &str,
    ) -> Result<Writability, TerminalError> {
        self.file_ops()
            .check_writable(session_id, remote_path)
            .await
    }

    /// Write `content` to `remote_path` with `sudo`-elevated privileges over a
    /// session's SFTP connection (session-path mirror of
    /// `sftp_write_file_content_elevated`, #2312).
    pub async fn session_write_file_elevated(
        &self,
        session_id: &str,
        remote_path: &str,
        content: &str,
        sudo_password: &str,
    ) -> Result<ElevatedWriteResult, TerminalError> {
        self.file_ops()
            .write_file_elevated(session_id, remote_path, content, sudo_password)
            .await
    }

    /// Report which attribute operations (chmod / chown / symlink) a session's
    /// file browser performs (#4353).
    pub async fn session_file_capabilities(
        &self,
        session_id: &str,
    ) -> Result<termihub_core::files::FileAttributeOps, TerminalError> {
        self.file_ops().attribute_ops(session_id).await
    }

    /// Report whether a session's file browser holds names as bytes and
    /// takes a raw address (#7853), so a name that is not valid UTF-8 can be
    /// copied onto it by its bytes. See
    /// [`FilesystemId::keeps_raw_names`](termihub_core::files::shared_fs::FilesystemId::keeps_raw_names).
    pub async fn session_keeps_raw_names(&self, session_id: &str) -> Result<bool, TerminalError> {
        self.file_ops().keeps_raw_names(session_id).await
    }

    /// Report whether a session's SFTP connection can open an exec channel
    /// (session-path mirror of `sftp_has_exec_capability`, #2312).
    pub async fn session_has_exec_capability(
        &self,
        session_id: &str,
    ) -> Result<bool, TerminalError> {
        self.file_ops().has_exec_capability(session_id).await
    }

    /// Resolve an owned [`Arc<SftpFileBrowser>`] for a session so a cancellable
    /// background transfer can own its channel independently of the sessions lock
    /// (#1245/#2312). See [`FileOps::sftp_browser`](crate::session::file_ops).
    pub async fn sftp_transfer_browser(
        &self,
        session_id: &str,
    ) -> Result<Arc<SftpFileBrowser>, TerminalError> {
        self.file_ops().sftp_browser(session_id).await
    }

    /// Resolve the streaming Docker transfer target behind a Docker session so a
    /// background transfer can run its own `docker exec`, mirroring
    /// [`sftp_transfer_browser`](Self::sftp_transfer_browser) (#3567).
    /// See [`FileOps::docker_transfer_target`](crate::session::file_ops).
    pub async fn docker_transfer_target(
        &self,
        session_id: &str,
    ) -> Result<termihub_core::backends::docker::DockerTransferTarget, TerminalError> {
        self.file_ops().docker_transfer_target(session_id).await
    }

    /// Resolve the agent proxy behind an agent-hosted session for a ranged
    /// queued transfer (#3587), mirroring
    /// [`docker_transfer_target`](Self::docker_transfer_target). See
    /// [`FileOps::ranged_transfer_target`](crate::session::file_ops).
    pub async fn ranged_transfer_target(
        &self,
        session_id: &str,
    ) -> Result<Arc<crate::session::remote_proxy::RemoteFileBrowserProxy>, TerminalError> {
        self.file_ops().ranged_transfer_target(session_id).await
    }

    /// Every live agent-hosted session serving ranged slices, with its
    /// identity (#4114): how a relaunched agent-hosted transfer finds its
    /// session once the user has reconnected the agent. See
    /// [`FileOps::agent_ranged_sessions`](crate::session::file_ops).
    pub(crate) async fn agent_ranged_sessions(
        &self,
    ) -> Vec<(
        crate::files::transfer::relaunch_agent::AgentSessionIdentity,
        Arc<crate::session::remote_proxy::RemoteFileBrowserProxy>,
    )> {
        self.file_ops().agent_ranged_sessions().await
    }

    /// Find a live Docker session's transfer target for exactly `container_id`
    /// (#3585): how a relaunched Docker transfer re-attaches once the user has
    /// reconnected the container's session under a new session id.
    pub async fn docker_transfer_target_for_container(
        &self,
        container_id: &str,
    ) -> Option<termihub_core::backends::docker::DockerTransferTarget> {
        self.file_ops()
            .docker_transfer_target_for_container(container_id)
            .await
    }

    /// Resolve the [`FtpConfig`](termihub_core::config::FtpConfig) backing an
    /// FTP session so a background transfer can run on its own connection,
    /// mirroring [`sftp_transfer_browser`](Self::sftp_transfer_browser).
    ///
    /// The settings are resolved server-side from the live session's file
    /// browser, so FTP credentials are never round-tripped through the frontend.
    /// See [`FileOps::ftp_transfer_config`](crate::session::file_ops).
    #[cfg(feature = "ftp")]
    pub async fn ftp_transfer_config(
        &self,
        session_id: &str,
    ) -> Result<termihub_core::config::FtpConfig, TerminalError> {
        self.file_ops().ftp_transfer_config(session_id).await
    }
}
