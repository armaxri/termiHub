//! In-process SFTP server for tests of when a remote file is closed (#6040).
//!
//! It keeps its files in memory, and opens them as Win32-OpenSSH does: while a
//! handle is open for writing, no other handle of any session opens the file,
//! and a file with an open handle is not removed. Both answer a bare `Failure`.
//! A close can be slow, or fail.
//!
//! It can also offer `posix-rename@openssh.com` and report links and modes,
//! for the tests of how an upload replaces a file (#7299).
//!
//! [`serve_tcp`] listens on a loopback TCP port, so the SSH client can live in
//! **another process**: the agent's session daemon in the staged-upload agent
//! suite (`crates/agent/tests/ssh_staged_upload_integration.rs`, #7370). Like an
//! OpenSSH host with `ForceCommand internal-sftp` it refuses a shell, so the
//! session an agent opens to it is files-only. The host key is the
//! keyboard-interactive test server's fixed key.
//!
//! Compiled for this crate's tests and, behind the `ssh-test-support` feature,
//! for other crates' tests. Never part of a shipping build.

// Test-support code: a poisoned lock is a bug in the test, and panicking is the
// right way to report it.
#![allow(clippy::expect_used)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::server::{Auth, Msg, Session};
use russh::{Channel, ChannelId};
use russh_sftp::protocol::{
    Attrs, Data, File, FileAttributes, Handle, Name, OpenFlags, Packet, Status, StatusCode, Version,
};

use super::ki_test_server::server_config;

/// What the server holds and how it behaves.
#[derive(Default)]
pub struct Disk {
    pub files: HashMap<String, Vec<u8>>,
    /// Open handles per path: `(readers, writers)`.
    open: HashMap<String, (usize, usize)>,
    /// How long a close takes.
    pub close_lag: Duration,
    /// How long each read takes to answer. The server answers one request at
    /// a time, so pipelined reads queue behind each other, as on a slow link.
    pub read_lag: Duration,
    /// How long each write takes to acknowledge, queued like [`Self::read_lag`].
    pub write_lag: Duration,
    /// How long a `stat` or `readdir` takes to answer.
    pub listing_lag: Duration,
    /// How long a new `sftp` subsystem takes to answer the client's `init`,
    /// like a loaded Windows host starting `sftp-server.exe` (#10039). Read
    /// when the `init` arrives.
    pub subsystem_start_lag: Duration,
    /// How many closes of a written file fail (the handle is closed then, as
    /// POSIX `close` does, but the data may not have landed).
    pub failing_closes: usize,
    /// How many writes fail.
    pub failing_writes: usize,
    /// Writes wait while this is set.
    pub hold_writes: bool,
    /// Writes that arrived.
    pub writes: usize,
    /// Advertise and serve `posix-rename@openssh.com`.
    pub posix_rename: bool,
    /// Advertise and serve `statvfs@openssh.com`, reporting this many free
    /// 4 KiB blocks (#9130).
    pub statvfs_free_blocks: Option<u64>,
    /// Paths that are symbolic links (to a file of the same contents).
    pub symlinks: std::collections::HashSet<String>,
    /// Link counts the folder listing reports (default 1).
    pub links: HashMap<String, u64>,
    /// Permission bits per path (default `0o644`).
    pub modes: HashMap<String, u32>,
    /// `posix-rename@openssh.com` requests served: `(from, to)`.
    pub renames: Vec<(String, String)>,
    /// Folders. A folder is removed only while it holds nothing.
    pub folders: std::collections::HashSet<String>,
    /// Symbolic links by path, to their target path. `stat` follows one to a
    /// folder or file (a dangling link answers `NoSuchFile`), `lstat` reports
    /// the link, `remove` removes the link, and `rmdir` refuses it.
    pub link_targets: HashMap<String, String>,
    /// What `realpath(".")` answers, as Win32-OpenSSH names the home folder
    /// (`/C:/Users/alice`); `.` itself when unset.
    pub home: Option<String>,
    /// Paths whose open for writing answers `PermissionDenied` (#9157).
    pub write_denied: std::collections::HashSet<String>,
}

impl Disk {
    /// Open handles of `path`, `(readers, writers)`.
    pub fn open(&self, path: &str) -> (usize, usize) {
        self.open.get(path).copied().unwrap_or_default()
    }

    fn release(&mut self, handle: &Open) {
        let (readers, writers) = self.open.entry(handle.path.clone()).or_default();
        if handle.writes {
            *writers -= 1;
        } else {
            *readers -= 1;
        }
    }
}

/// A [`Disk`] shared between the server and the test that inspects it.
pub type SharedDisk = Arc<Mutex<Disk>>;

struct Open {
    path: String,
    writes: bool,
}

/// One `sftp` subsystem.
struct Subsystem {
    disk: SharedDisk,
    handles: HashMap<String, Open>,
    /// Folder handles: the folder until it has been listed.
    dirs: HashMap<String, Option<String>>,
    next: u64,
}

/// Split an SSH `string` off the front of `data`.
fn ssh_string(data: &[u8]) -> Option<(String, &[u8])> {
    let len = u32::from_be_bytes(data.get(..4)?.try_into().ok()?) as usize;
    let bytes = data.get(4..4 + len)?;
    Some((key(bytes), &data[4 + len..]))
}

/// The [`Disk`] key of the path `bytes`: the text when it is valid UTF-8,
/// else its raw address (#7825). Lossless, so a test seeds a name that is
/// not valid UTF-8 with [`key`] of its bytes and the server answers with
/// those bytes again.
pub fn key(bytes: impl AsRef<[u8]>) -> String {
    super::sftp_path::address(bytes.as_ref())
}

/// The bytes of the [`Disk`] key `key`.
fn bytes_of(key: &str) -> Vec<u8> {
    crate::files::raw_path::raw_bytes(key).unwrap_or_else(|| key.as_bytes().to_vec())
}

/// Whether the key `path` lies inside the folder key `dir`.
fn inside(path: &str, dir: &str) -> bool {
    let dir = bytes_of(dir);
    let path = bytes_of(path);
    path.len() > dir.len() + 1 && path.starts_with(&dir) && path[dir.len()] == b'/'
}

fn status(id: u32) -> Status {
    Status {
        id,
        status_code: StatusCode::Ok,
        error_message: "Ok".to_string(),
        language_tag: "en-US".to_string(),
    }
}

impl Drop for Subsystem {
    /// The session's server process ends: its handles close.
    fn drop(&mut self) {
        // A failed test may have poisoned it.
        let mut disk = self
            .disk
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for handle in self.handles.values() {
            disk.release(handle);
        }
    }
}

/// A `statvfs@openssh.com` reply for a 4 GiB filesystem with `free` 4 KiB
/// blocks left.
fn statvfs_reply(id: u32, free: u64) -> Result<Packet, StatusCode> {
    let stat = russh_sftp::extensions::Statvfs {
        block_size: 4096,
        fragment_size: 4096,
        blocks: 1 << 20,
        blocks_free: free,
        blocks_avail: free,
        inodes: 1 << 16,
        inodes_free: 1 << 15,
        inodes_avail: 1 << 15,
        fs_id: 1,
        flags: 0,
        name_max: 255,
    };
    let data = russh_sftp::ser::to_bytes(&stat).map_err(|_| StatusCode::Failure)?;
    Ok(Packet::ExtendedReply(russh_sftp::protocol::ExtendedReply {
        id,
        data: data.to_vec(),
    }))
}

impl russh_sftp::server::Handler for Subsystem {
    type Error = StatusCode;

    fn unimplemented(&self) -> Self::Error {
        StatusCode::OpUnsupported
    }

    async fn init(
        &mut self,
        _version: u32,
        _extensions: HashMap<String, String>,
    ) -> Result<Version, Self::Error> {
        let lag = self.disk.lock().expect("disk").subsystem_start_lag;
        if !lag.is_zero() {
            tokio::time::sleep(lag).await;
        }
        let mut version = Version::new();
        let disk = self.disk.lock().expect("disk");
        if disk.posix_rename {
            version
                .extensions
                .insert(super::POSIX_RENAME.to_string(), "1".to_string());
        }
        if disk.statvfs_free_blocks.is_some() {
            version
                .extensions
                .insert(russh_sftp::extensions::STATVFS.to_string(), "2".to_string());
        }
        Ok(version)
    }

    async fn extended(
        &mut self,
        id: u32,
        request: String,
        data: Vec<u8>,
    ) -> Result<Packet, Self::Error> {
        let mut disk = self.disk.lock().expect("disk");
        if let (russh_sftp::extensions::STATVFS, Some(free)) =
            (request.as_str(), disk.statvfs_free_blocks)
        {
            return statvfs_reply(id, free);
        }
        if request != super::POSIX_RENAME || !disk.posix_rename {
            return Err(StatusCode::OpUnsupported);
        }
        let (from, rest) = ssh_string(&data).ok_or(StatusCode::BadMessage)?;
        let (to, _) = ssh_string(rest).ok_or(StatusCode::BadMessage)?;
        if disk.open(&from) != (0, 0) {
            return Err(StatusCode::Failure);
        }
        let file = disk.files.remove(&from).ok_or(StatusCode::NoSuchFile)?;
        disk.files.insert(to.clone(), file);
        let mode = disk.modes.remove(&from);
        match mode {
            Some(mode) => disk.modes.insert(to.clone(), mode),
            None => disk.modes.remove(&to),
        };
        disk.symlinks.remove(&to);
        disk.links.remove(&to);
        disk.renames.push((from, to));
        Ok(Packet::Status(status(id)))
    }

    async fn opendir(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
    ) -> Result<Handle, Self::Error> {
        let path = key(&path);
        self.next += 1;
        let handle = format!("d{}", self.next);
        self.dirs.insert(handle.clone(), Some(path));
        Ok(Handle {
            id,
            handle: handle.into(),
        })
    }

    async fn readdir(
        &mut self,
        id: u32,
        handle: russh_sftp::protocol::SftpHandle,
    ) -> Result<Name, Self::Error> {
        let lag = self.disk.lock().expect("disk").listing_lag;
        tokio::time::sleep(lag).await;
        let handle = String::from_utf8_lossy(handle.as_bytes()).into_owned();
        let dir = self
            .dirs
            .get_mut(&handle)
            .ok_or(StatusCode::Failure)?
            .take()
            .ok_or(StatusCode::Eof)?;
        let mut prefix = bytes_of(&dir);
        if !prefix.ends_with(b"/") {
            prefix.push(b'/');
        }
        let disk = self.disk.lock().expect("disk");
        let files = disk
            .files
            .keys()
            .filter_map(|p| {
                let name = bytes_of(p).strip_prefix(prefix.as_slice())?.to_vec();
                Some((p, name))
            })
            .filter(|(_, name)| !name.contains(&b'/'))
            .map(|(path, name)| {
                let links = disk.links.get(path).copied().unwrap_or(1);
                let shown = String::from_utf8_lossy(&name).into_owned();
                File {
                    filename: name.into(),
                    longname: format!("-rw-r--r-- {links} u g 0 Jan 01 2025 {shown}"),
                    attrs: FileAttributes::default(),
                }
            })
            .collect();
        Ok(Name { id, files })
    }

    async fn open(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
        flags: OpenFlags,
        _attrs: FileAttributes,
    ) -> Result<Handle, Self::Error> {
        let path = key(&path);
        let writes = flags.contains(OpenFlags::WRITE);
        let mut disk = self.disk.lock().expect("disk");
        if writes && disk.write_denied.contains(&path) {
            return Err(StatusCode::PermissionDenied);
        }
        let (readers, writers) = disk.open(&path);
        if writers > 0 || (writes && readers > 0) {
            return Err(StatusCode::Failure);
        }
        match disk.files.get_mut(&path) {
            Some(data) if flags.contains(OpenFlags::TRUNCATE) => data.clear(),
            Some(_) => {}
            None if flags.contains(OpenFlags::CREATE) => {
                disk.files.insert(path.clone(), Vec::new());
            }
            None => return Err(StatusCode::NoSuchFile),
        }
        let entry = disk.open.entry(path.clone()).or_default();
        if writes {
            entry.1 += 1;
        } else {
            entry.0 += 1;
        }
        self.next += 1;
        let handle = format!("h{}", self.next);
        self.handles.insert(handle.clone(), Open { path, writes });
        Ok(Handle {
            id,
            handle: handle.into(),
        })
    }

    async fn close(
        &mut self,
        id: u32,
        handle: russh_sftp::protocol::SftpHandle,
    ) -> Result<Status, Self::Error> {
        let handle = String::from_utf8_lossy(handle.as_bytes()).into_owned();
        if self.dirs.remove(&handle).is_some() {
            return Ok(status(id));
        }
        let lag = self.disk.lock().expect("disk").close_lag;
        tokio::time::sleep(lag).await;
        let open = self.handles.remove(&handle).ok_or(StatusCode::Failure)?;
        let mut disk = self.disk.lock().expect("disk");
        disk.release(&open);
        if open.writes && disk.failing_closes > 0 {
            disk.failing_closes -= 1;
            return Err(StatusCode::Failure);
        }
        Ok(status(id))
    }

    async fn write(
        &mut self,
        id: u32,
        handle: russh_sftp::protocol::SftpHandle,
        offset: u64,
        bytes: Vec<u8>,
    ) -> Result<Status, Self::Error> {
        let handle = String::from_utf8_lossy(handle.as_bytes()).into_owned();
        let lag = {
            let mut disk = self.disk.lock().expect("disk");
            disk.writes += 1;
            disk.write_lag
        };
        tokio::time::sleep(lag).await;
        while self.disk.lock().expect("disk").hold_writes {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let path = &self.handles.get(&handle).ok_or(StatusCode::Failure)?.path;
        let mut disk = self.disk.lock().expect("disk");
        if disk.failing_writes > 0 {
            disk.failing_writes -= 1;
            return Err(StatusCode::Failure);
        }
        let file = disk.files.entry(path.clone()).or_default();
        let start = usize::try_from(offset).map_err(|_| StatusCode::Failure)?;
        if file.len() < start + bytes.len() {
            file.resize(start + bytes.len(), 0);
        }
        file[start..start + bytes.len()].copy_from_slice(&bytes);
        Ok(status(id))
    }

    async fn read(
        &mut self,
        id: u32,
        handle: russh_sftp::protocol::SftpHandle,
        offset: u64,
        len: u32,
    ) -> Result<Data, Self::Error> {
        let lag = self.disk.lock().expect("disk").read_lag;
        tokio::time::sleep(lag).await;
        let handle = String::from_utf8_lossy(handle.as_bytes()).into_owned();
        let path = &self.handles.get(&handle).ok_or(StatusCode::Failure)?.path;
        let disk = self.disk.lock().expect("disk");
        let file = disk.files.get(path).ok_or(StatusCode::NoSuchFile)?;
        let start = usize::try_from(offset).map_err(|_| StatusCode::Failure)?;
        if start >= file.len() {
            return Err(StatusCode::Eof);
        }
        let end = file.len().min(start + len as usize);
        Ok(Data {
            id,
            data: file[start..end].to_vec(),
        })
    }

    async fn stat(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
    ) -> Result<Attrs, Self::Error> {
        let lag = self.disk.lock().expect("disk").listing_lag;
        tokio::time::sleep(lag).await;
        let path = key(&path);
        let disk = self.disk.lock().expect("disk");
        let path = disk.link_targets.get(&path).cloned().unwrap_or(path);
        if disk.folders.contains(&path) {
            return Ok(Attrs {
                id,
                attrs: FileAttributes {
                    size: Some(0),
                    permissions: Some(0o040_755),
                    ..FileAttributes::default()
                },
            });
        }
        let file = disk.files.get(&path).ok_or(StatusCode::NoSuchFile)?;
        let mode = disk.modes.get(&path).copied().unwrap_or(0o644);
        Ok(Attrs {
            id,
            attrs: FileAttributes {
                size: Some(file.len() as u64),
                permissions: Some(0o100_000 | mode),
                mtime: Some(1_762_862_400),
                atime: Some(1_762_862_400),
                ..FileAttributes::default()
            },
        })
    }

    async fn lstat(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
    ) -> Result<Attrs, Self::Error> {
        let path = key(&path);
        if self
            .disk
            .lock()
            .expect("disk")
            .link_targets
            .contains_key(&path)
        {
            return Ok(Attrs {
                id,
                attrs: FileAttributes {
                    size: Some(0),
                    permissions: Some(0o120_777),
                    ..FileAttributes::default()
                },
            });
        }
        let link = self.disk.lock().expect("disk").symlinks.contains(&path);
        let mut attrs = self.stat(id, path.into()).await?;
        if link {
            attrs.attrs.permissions = Some(0o120_777);
        }
        Ok(attrs)
    }

    async fn setstat(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
        attrs: FileAttributes,
    ) -> Result<Status, Self::Error> {
        let path = key(&path);
        let mut disk = self.disk.lock().expect("disk");
        if disk.open(&path).1 > 0 {
            return Err(StatusCode::Failure);
        }
        let file = disk.files.get_mut(&path).ok_or(StatusCode::NoSuchFile)?;
        if let Some(size) = attrs.size {
            file.resize(usize::try_from(size).map_err(|_| StatusCode::Failure)?, 0);
        }
        if let Some(mode) = attrs.permissions {
            disk.modes.insert(path, mode & 0o7777);
        }
        Ok(status(id))
    }

    async fn remove(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
    ) -> Result<Status, Self::Error> {
        let path = key(&path);
        let mut disk = self.disk.lock().expect("disk");
        if disk.open(&path) != (0, 0) {
            return Err(StatusCode::Failure);
        }
        if disk.link_targets.remove(&path).is_some() {
            return Ok(status(id));
        }
        if disk.folders.contains(&path) {
            return Err(StatusCode::Failure);
        }
        disk.files
            .remove(&path)
            .map(|_| status(id))
            .ok_or(StatusCode::NoSuchFile)
    }

    async fn rmdir(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
    ) -> Result<Status, Self::Error> {
        let path = key(&path);
        let mut disk = self.disk.lock().expect("disk");
        // A link is not a folder, whatever it points at (POSIX `ENOTDIR`).
        if !disk.folders.contains(&path) {
            return Err(StatusCode::Failure);
        }
        let holds_anything = disk.files.keys().any(|p| inside(p, &path))
            || disk.folders.iter().any(|p| inside(p, &path))
            || disk.link_targets.keys().any(|p| inside(p, &path));
        if holds_anything {
            return Err(StatusCode::Failure);
        }
        disk.folders.remove(&path);
        Ok(status(id))
    }

    async fn realpath(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
    ) -> Result<Name, Self::Error> {
        let path = key(&path);
        let home = self.disk.lock().expect("disk").home.clone();
        let path = match home {
            Some(home) if path == "." => home,
            _ => path,
        };
        Ok(Name {
            id,
            files: vec![File::dummy(bytes_of(&path))],
        })
    }

    async fn mkdir(
        &mut self,
        id: u32,
        path: russh_sftp::protocol::SftpString,
        _attrs: FileAttributes,
    ) -> Result<Status, Self::Error> {
        let path = key(&path);
        let mut disk = self.disk.lock().expect("disk");
        if disk.folders.contains(&path) || disk.files.contains_key(&path) {
            return Err(StatusCode::Failure);
        }
        disk.folders.insert(path);
        Ok(status(id))
    }

    /// SFTP v3 `rename`: a file or an empty folder, never over an existing
    /// name.
    async fn rename(
        &mut self,
        id: u32,
        oldpath: russh_sftp::protocol::SftpString,
        newpath: russh_sftp::protocol::SftpString,
    ) -> Result<Status, Self::Error> {
        let (from, to) = (key(&oldpath), key(&newpath));
        let mut disk = self.disk.lock().expect("disk");
        if disk.files.contains_key(&to) || disk.folders.contains(&to) {
            return Err(StatusCode::Failure);
        }
        if disk.folders.remove(&from) {
            disk.folders.insert(to);
            return Ok(status(id));
        }
        if disk.open(&from) != (0, 0) {
            return Err(StatusCode::Failure);
        }
        let file = disk.files.remove(&from).ok_or(StatusCode::NoSuchFile)?;
        disk.files.insert(to.clone(), file);
        if let Some(mode) = disk.modes.remove(&from) {
            disk.modes.insert(to, mode);
        }
        Ok(status(id))
    }
}

struct Server {
    disk: SharedDisk,
    channels: HashMap<ChannelId, Channel<Msg>>,
}

impl Server {
    /// Refuse a shell or exec request the way `ForceCommand internal-sftp`
    /// does: a failure reply, then the channel closes.
    fn refuse(&mut self, channel: ChannelId, session: &mut Session) -> Result<(), russh::Error> {
        self.channels.remove(&channel);
        session.channel_failure(channel)?;
        session.close(channel)?;
        Ok(())
    }
}

impl russh::server::Handler for Server {
    type Error = russh::Error;

    async fn auth_password(&mut self, _user: &str, _password: &str) -> Result<Auth, Self::Error> {
        Ok(Auth::Accept)
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: russh::server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.channels.insert(channel.id(), channel);
        reply.accept().await;
        Ok(())
    }

    async fn pty_request(
        &mut self,
        channel: ChannelId,
        _term: &str,
        _col_width: u32,
        _row_height: u32,
        _pix_width: u32,
        _pix_height: u32,
        _modes: &[(russh::Pty, u32)],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        Ok(())
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.refuse(channel, session)
    }

    async fn exec_request(
        &mut self,
        channel: ChannelId,
        _data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.refuse(channel, session)
    }

    async fn subsystem_request(
        &mut self,
        channel: ChannelId,
        _name: &str,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let Some(stream) = self.channels.remove(&channel) else {
            return session.channel_failure(channel);
        };
        session.channel_success(channel)?;
        let subsystem = Subsystem {
            disk: self.disk.clone(),
            handles: HashMap::new(),
            dirs: HashMap::new(),
            next: 0,
        };
        russh_sftp::server::run(stream.into_stream(), subsystem).await;
        Ok(())
    }
}

/// The server listening on a loopback TCP port. Stops accepting when dropped.
pub struct TcpServer {
    /// The bound address (`127.0.0.1:<ephemeral port>`).
    pub addr: std::net::SocketAddr,
    accept_task: tokio::task::JoinHandle<()>,
}

impl Drop for TcpServer {
    fn drop(&mut self) {
        self.accept_task.abort();
    }
}

/// Serve `disk` on `127.0.0.1:0`, to any user and password. Must be called
/// inside a Tokio runtime, which then drives the server.
pub async fn serve_tcp(disk: &SharedDisk) -> std::io::Result<TcpServer> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let addr = listener.local_addr()?;
    let config = server_config();
    let disk = disk.clone();
    let accept_task = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let handler = Server {
                disk: disk.clone(),
                channels: HashMap::new(),
            };
            let config = config.clone();
            tokio::spawn(async move {
                if let Ok(running) = russh::server::run_stream(config, stream, handler).await {
                    let _ = running.await;
                }
            });
        }
    });
    Ok(TcpServer { addr, accept_task })
}

/// Serve one connection to `disk` over an in-memory stream.
#[cfg(any(test, feature = "ssh-test-support"))]
pub(crate) fn serve(disk: &SharedDisk) -> tokio::io::DuplexStream {
    let handler = Server {
        disk: disk.clone(),
        channels: HashMap::new(),
    };
    let (client, server) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move {
        if let Ok(running) = russh::server::run_stream(server_config(), server, handler).await {
            let _ = running.await;
        }
    });
    client
}

/// Trusts the test server's key without consulting any trust store.
#[cfg(any(test, feature = "ssh-test-support"))]
struct TrustAll;

#[cfg(any(test, feature = "ssh-test-support"))]
#[async_trait::async_trait]
impl super::host_key::HostKeyVerifier for TrustAll {
    async fn verify(&self, _info: &super::host_key::HostKeyInfo) -> bool {
        true
    }
}

/// An authenticated SSH session on its own connection to `disk`, over an
/// in-memory stream.
#[cfg(any(test, feature = "ssh-test-support"))]
pub(crate) async fn session(disk: &SharedDisk) -> super::handler::SshSession {
    let config = crate::config::SshConfig {
        host: "locking".to_string(),
        port: 22,
        username: "tester".to_string(),
        auth_method: "password".to_string(),
        password: Some("any".to_string()),
        ..crate::config::SshConfig::default()
    };
    let (session, _registry, _liveness) = super::auth::handshake_and_authenticate_with(
        &config,
        serve(disk),
        Some(Arc::new(TrustAll)),
    )
    .await
    .expect("login");
    session
}

/// A file browser on its own connection to `disk`, over an in-memory stream.
/// Also for other crates' tests (the desktop's "Edit in VS Code" upload, #7726).
#[cfg(any(test, feature = "ssh-test-support"))]
pub async fn browser(disk: &SharedDisk) -> Arc<super::SftpFileBrowser> {
    let session = session(disk).await;
    let browser = super::SftpFileBrowser::from_session(Arc::new(session))
        .await
        .expect("sftp");
    Arc::new(browser)
}
