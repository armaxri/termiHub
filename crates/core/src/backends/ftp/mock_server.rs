//! A minimal in-process FTP server for unit tests (#3206).
//!
//! Speaks just enough of RFC 959 / RFC 3659 for the transfer executor to run a
//! real `suppaftp` client against it on loopback: login, `TYPE`, `FEAT`,
//! `SIZE`, `MDTM`, `REST`, `EPSV`/`PASV`, `RETR`, `STOR`, `APPE`, `CWD`, `PWD`,
//! `MLSD`, `RNFR`/`RNTO`, `DELE` and `QUIT`. The login directory `PWD` reports is [`MOCK_HOME`]. Once
//! a test registers folders ([`MockFtpServer::put_dir`]), `CWD` enters only
//! those (a symlinked folder lands on its real path, as a server's `PWD`
//! reports it) and `PWD` reports the working directory (#5333). Which of
//! `FEAT`, `REST` and `MDTM` the server supports is configurable, so a test can
//! stand up the server shapes the resume logic has to cope with — a modern
//! server advertising `REST STREAM` and `MDTM`, one without `REST`, one without
//! `MDTM`, or a legacy server that does not answer `FEAT` at all — without the
//! Docker fixture. Every `RETR`/`STOR`/`APPE` is logged with the offset it
//! started from, so a test can assert whether a transfer resumed or restarted.
//! A `RETR` whose data connection the client closes early is answered `426`,
//! like a real server, so ranged reads can prove the control connection stays
//! in step after cutting a transfer short. `RNFR`/`RNTO` of a registered
//! folder, or onto one, answers as a POSIX server's `rename(2)` does (#9154).
//!
//! For the editor's staged save (#7740) it can also report a file's mode and
//! kind (`MLST` with `UNIX.mode`, a `LIST` long name with the link count),
//! change the mode (`SITE CHMOD`) and fail an upload half-way. `STOR` and
//! `APPE` refuse a file without the owner's write bit.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

use crate::config::FtpConfig;

/// The login directory the mock server's `PWD` reports.
pub(crate) const MOCK_HOME: &str = "/home/user";

/// Which optional commands the mock server supports.
#[derive(Debug, Clone, Copy)]
pub(crate) struct MockFtpOptions {
    /// Answer `FEAT` (with the features below). `false` answers `500`, like a
    /// legacy server that predates RFC 2389.
    pub feat: bool,
    /// Accept `REST <offset>` (and advertise `REST STREAM`).
    pub rest: bool,
    /// Answer `MDTM` (and advertise it).
    pub mdtm: bool,
    /// Answer `CWD`. `false` answers `500`, like a server without it.
    pub cwd: bool,
    /// Refuse the `CWD` back to [`MOCK_HOME`] once the connection left it,
    /// so a test can see the client drop a connection stuck elsewhere.
    pub refuse_return: bool,
    /// `RNTO` onto an existing file replaces it, as POSIX servers do (#7299).
    /// `false` refuses it with `553`, as a server that never overwrites does.
    pub rename_overwrites: bool,
    /// Answer `MLST` with `type`, `size`, `modify` and `UNIX.mode` (#7740).
    pub mlst: bool,
    /// Answer `LIST <file>` with an `ls -l` style long name (#7740).
    pub list: bool,
    /// Accept `SITE CHMOD <octal> <path>` (#7740).
    pub site_chmod: bool,
}

impl Default for MockFtpOptions {
    fn default() -> Self {
        Self {
            feat: true,
            rest: true,
            mdtm: true,
            cwd: true,
            refuse_return: false,
            rename_overwrites: false,
            mlst: false,
            list: false,
            site_chmod: false,
        }
    }
}

/// One stored file: its bytes and its `MDTM` timestamp (`YYYYMMDDHHMMSS`).
#[derive(Debug, Clone)]
struct MockFile {
    data: Vec<u8>,
    mtime: String,
    /// Its permission bits, as `MLST`/`LIST` report them.
    mode: u32,
    /// The path is a symbolic link (to a file of the same contents).
    symlink: bool,
    /// Its hard-link count, as `LIST` reports it.
    links: u32,
    /// The size `SIZE` reports instead of the bytes' length, so a test can
    /// offer a file too large for the disk without holding it (#9200).
    claimed_size: Option<u64>,
}

impl MockFile {
    fn new(data: Vec<u8>, mtime: &str) -> Self {
        Self {
            data,
            mtime: mtime.to_string(),
            mode: 0o644,
            symlink: false,
            links: 1,
            claimed_size: None,
        }
    }
}

/// What [`MockFtpServer::put_with`] stores beside the bytes (#7740).
#[derive(Debug, Clone, Copy)]
pub(crate) struct MockMeta {
    pub mode: u32,
    pub symlink: bool,
    pub links: u32,
}

impl Default for MockMeta {
    fn default() -> Self {
        Self {
            mode: 0o644,
            symlink: false,
            links: 1,
        }
    }
}

/// A data transfer the server ran: the command, its path, and the byte offset
/// it started from (the accepted `REST`, or `0`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MockTransfer {
    pub command: &'static str,
    pub path: String,
    pub offset: u64,
}

#[derive(Default)]
struct State {
    files: HashMap<String, MockFile>,
    transfers: Vec<MockTransfer>,
    rest_commands: usize,
    /// Folders `CWD` enters, each with the real path `PWD` then reports.
    dirs: HashMap<String, String>,
    /// Control connections accepted so far.
    connections: usize,
    /// How many more `EPSV`/`PASV` requests to refuse with `425`, the way a
    /// server answers when every port in its passive range is taken (#6232).
    passive_refusals: usize,
    /// A `STOR`/`APPE` stops reading its data connection after its first
    /// bytes while this is set, so a test can act mid-upload (#7299).
    hold_stor: bool,
    /// Bytes received by `STOR`/`APPE` so far, across all uploads.
    received: usize,
    /// Successful `RNFR`/`RNTO` pairs, probe files left out.
    renames: Vec<(String, String)>,
    /// A `STOR` that receives bytes keeps only half of them and answers
    /// `451`, as an upload cut off half-way does (#7740).
    fail_stor: bool,
}

/// `RNTO` of a folder, or onto one, the way a POSIX server's `rename(2)`
/// answers (#9154): a folder or file never lands on a folder that holds files
/// and a file never replaces a folder, so neither merges; a folder onto a
/// free name or an empty folder moves with everything inside it.
fn rename_folder(st: &mut State, from: &str, to: &str) -> &'static str {
    let inside = |dir: &str, path: &str| path.starts_with(&format!("{dir}/"));
    let to_holds_files = st.files.keys().any(|p| inside(to, p));
    if st.dirs.contains_key(to) && (to_holds_files || !st.dirs.contains_key(from)) {
        return "550 rename failed";
    }
    if st.files.contains_key(to) {
        return "550 rename failed";
    }
    let moved: Vec<String> = st
        .files
        .keys()
        .filter(|p| inside(from, p))
        .cloned()
        .collect();
    for path in moved {
        if let Some(file) = st.files.remove(&path) {
            st.files
                .insert(format!("{to}{}", &path[from.len()..]), file);
        }
    }
    st.dirs.remove(to);
    if st.dirs.remove(from).is_some() {
        st.dirs.insert(to.to_string(), to.to_string());
    }
    st.renames.push((from.to_string(), to.to_string()));
    "250 renamed"
}

/// Whether `path` is one of the rename probe files a client writes once per
/// server (#7299): not a data transfer, so it is left out of the log.
fn is_probe(path: &str) -> bool {
    path.contains(".termihub-rename-probe.")
}

/// A running mock server. Dropping it leaves the accept loop running until the
/// test's runtime shuts down, which is when the test ends.
pub(crate) struct MockFtpServer {
    port: u16,
    state: Arc<Mutex<State>>,
}

impl MockFtpServer {
    /// Bind a loopback port and start serving.
    pub(crate) async fn start(options: MockFtpOptions) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind mock");
        let port = listener.local_addr().expect("local addr").port();
        let state = Arc::new(Mutex::new(State::default()));
        let shared = state.clone();
        // A port a finished test's server used may come back: forget what
        // that server answered to the rename probe.
        super::replace::forget_server(&Self::config_for(port));
        tokio::spawn(async move {
            while let Ok((control, _)) = listener.accept().await {
                let state = shared.clone();
                tokio::spawn(async move {
                    let _ = serve(control, options, state).await;
                });
            }
        });
        Self { port, state }
    }

    /// A plain-FTP config pointing at this server.
    pub(crate) fn config(&self) -> FtpConfig {
        Self::config_for(self.port)
    }

    fn config_for(port: u16) -> FtpConfig {
        FtpConfig {
            host: "127.0.0.1".to_string(),
            port,
            username: "user".to_string(),
            password: Some("pass".to_string()),
            ..FtpConfig::default()
        }
    }

    /// Store `data` at `path` with the `MDTM` timestamp `mtime`.
    pub(crate) fn put(&self, path: &str, data: &[u8], mtime: &str) {
        self.lock()
            .files
            .insert(path.to_string(), MockFile::new(data.to_vec(), mtime));
    }

    /// Store `data` at `path`, with `SIZE` reporting `claimed` bytes (#9200).
    pub(crate) fn put_claiming_size(&self, path: &str, data: &[u8], claimed: u64) {
        let mut file = MockFile::new(data.to_vec(), "20240101000000");
        file.claimed_size = Some(claimed);
        self.lock().files.insert(path.to_string(), file);
    }

    /// Store `data` at `path` with the mode, kind and link count `meta`.
    pub(crate) fn put_with(&self, path: &str, data: &[u8], meta: MockMeta) {
        let mut file = MockFile::new(data.to_vec(), "20240101000000");
        file.mode = meta.mode;
        file.symlink = meta.symlink;
        file.links = meta.links;
        self.lock().files.insert(path.to_string(), file);
    }

    /// The permission bits of `path`, if it exists.
    pub(crate) fn mode(&self, path: &str) -> Option<u32> {
        self.lock().files.get(path).map(|f| f.mode)
    }

    /// Cut every later `STOR` that receives bytes off half-way (#7740).
    pub(crate) fn fail_stor(&self, fail: bool) {
        self.lock().fail_stor = fail;
    }

    /// Register the folder `path`, which `CWD` enters and where `PWD` then
    /// reports `real` (a symlinked folder's target, or `path` itself).
    pub(crate) fn put_dir(&self, path: &str, real: &str) {
        self.lock().dirs.insert(path.to_string(), real.to_string());
    }

    /// Refuse the next `count` `EPSV`/`PASV` requests with
    /// `425 EPSV: Address already in use`, as ProFTPD does when its whole
    /// passive-port range is busy (#6232).
    pub(crate) fn refuse_passive(&self, count: usize) {
        self.lock().passive_refusals = count;
    }

    /// How many control connections the server accepted.
    pub(crate) fn connections(&self) -> usize {
        self.lock().connections
    }

    /// The bytes stored at `path`, if any.
    pub(crate) fn get(&self, path: &str) -> Option<Vec<u8>> {
        self.lock().files.get(path).map(|f| f.data.clone())
    }

    /// Whether the folder `path` is registered ([`Self::put_dir`]).
    pub(crate) fn has_dir(&self, path: &str) -> bool {
        self.lock().dirs.contains_key(path)
    }

    /// Every `RETR`/`STOR`/`APPE` the server ran, in order.
    pub(crate) fn transfers(&self) -> Vec<MockTransfer> {
        self.lock().transfers.clone()
    }

    /// Hold (or release) every `STOR`/`APPE` after its first bytes (#7299).
    pub(crate) fn hold_stor(&self, hold: bool) {
        self.lock().hold_stor = hold;
    }

    /// Bytes `STOR`/`APPE` received so far.
    pub(crate) fn received(&self) -> usize {
        self.lock().received
    }

    /// Every path the server holds.
    pub(crate) fn paths(&self) -> Vec<String> {
        self.lock().files.keys().cloned().collect()
    }

    /// Successful renames, in order.
    pub(crate) fn renames(&self) -> Vec<(String, String)> {
        self.lock().renames.clone()
    }

    /// How many `REST` commands the server received (accepted or not).
    pub(crate) fn rest_commands(&self) -> usize {
        self.lock().rest_commands
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().expect("mock state")
    }
}

/// `rwxr-xr-x` for the permission bits `mode`.
fn rwx(mode: u32) -> String {
    (0..9)
        .map(|i| {
            if mode & (0o400 >> i) == 0 {
                '-'
            } else {
                ['r', 'w', 'x'][i % 3]
            }
        })
        .collect()
}

async fn reply(w: &mut tokio::net::tcp::OwnedWriteHalf, line: &str) -> std::io::Result<()> {
    w.write_all(format!("{line}\r\n").as_bytes()).await
}

/// Consume one pending passive refusal; `true` when this request is refused.
fn take_passive_refusal(state: &Mutex<State>) -> bool {
    let mut st = state.lock().expect("mock state");
    if st.passive_refusals == 0 {
        return false;
    }
    st.passive_refusals -= 1;
    true
}

/// Serve one control connection until `QUIT` or EOF.
async fn serve(
    control: TcpStream,
    options: MockFtpOptions,
    state: Arc<Mutex<State>>,
) -> std::io::Result<()> {
    let (read, mut w) = control.into_split();
    let mut lines = BufReader::new(read).lines();
    let mut data_listener: Option<TcpListener> = None;
    let mut rest: u64 = 0;
    let mut cwd = MOCK_HOME.to_string();
    let mut rename_from: Option<String> = None;
    state.lock().expect("mock state").connections += 1;
    reply(&mut w, "220 mock FTP ready").await?;
    while let Some(line) = lines.next_line().await? {
        let (cmd, arg) = match line.split_once(' ') {
            Some((c, a)) => (c.to_ascii_uppercase(), a.to_string()),
            None => (line.trim().to_ascii_uppercase(), String::new()),
        };
        match cmd.as_str() {
            "USER" => reply(&mut w, "331 password please").await?,
            "PASS" => reply(&mut w, "230 logged in").await?,
            "TYPE" => reply(&mut w, "200 type set").await?,
            "NOOP" => reply(&mut w, "200 ok").await?,
            "CWD" if !options.cwd => reply(&mut w, "500 unknown command").await?,
            "CWD" => {
                let target = if arg.starts_with('/') {
                    arg.clone()
                } else {
                    format!("{cwd}/{arg}")
                };
                let target = crate::files::paste_guard::normalize_lexically(&target);
                let entered = {
                    let st = state.lock().expect("mock state");
                    if target == MOCK_HOME && options.refuse_return && cwd != MOCK_HOME {
                        None
                    } else if st.dirs.is_empty() || target == MOCK_HOME || target == "/" {
                        Some(target)
                    } else {
                        st.dirs.get(&target).cloned()
                    }
                };
                match entered {
                    Some(dir) => {
                        cwd = dir;
                        reply(&mut w, "250 ok").await?
                    }
                    None => reply(&mut w, "550 no such directory").await?,
                }
            }
            "FEAT" if options.feat => {
                let mut out = String::from("211-Features:\r\n SIZE\r\n");
                if options.mdtm {
                    out.push_str(" MDTM\r\n");
                }
                if options.rest {
                    out.push_str(" REST STREAM\r\n");
                }
                out.push_str("211 End\r\n");
                w.write_all(out.as_bytes()).await?;
            }
            "SIZE" => {
                let size = state
                    .lock()
                    .expect("mock state")
                    .files
                    .get(&arg)
                    .map(|f| f.claimed_size.unwrap_or(f.data.len() as u64));
                match size {
                    Some(size) => reply(&mut w, &format!("213 {size}")).await?,
                    None => reply(&mut w, "550 no such file").await?,
                }
            }
            "MDTM" if options.mdtm => {
                let mtime = state
                    .lock()
                    .expect("mock state")
                    .files
                    .get(&arg)
                    .map(|f| f.mtime.clone());
                match mtime {
                    Some(mtime) => reply(&mut w, &format!("213 {mtime}")).await?,
                    None => reply(&mut w, "550 no such file").await?,
                }
            }
            "REST" => {
                state.lock().expect("mock state").rest_commands += 1;
                match arg.trim().parse::<u64>() {
                    Ok(offset) if options.rest => {
                        rest = offset;
                        reply(&mut w, &format!("350 restarting at {offset}")).await?;
                    }
                    _ => reply(&mut w, "502 REST not implemented").await?,
                }
            }
            "EPSV" if take_passive_refusal(&state) => {
                reply(&mut w, "425 EPSV: Address already in use").await?;
            }
            "EPSV" => {
                let listener = TcpListener::bind("127.0.0.1:0").await?;
                let port = listener.local_addr()?.port();
                data_listener = Some(listener);
                reply(
                    &mut w,
                    &format!("229 Entering Extended Passive Mode (|||{port}|)"),
                )
                .await?;
            }
            "PASV" if take_passive_refusal(&state) => {
                reply(&mut w, "425 PASV: Address already in use").await?;
            }
            "PASV" => {
                let listener = TcpListener::bind("127.0.0.1:0").await?;
                let port = listener.local_addr()?.port();
                data_listener = Some(listener);
                reply(
                    &mut w,
                    &format!(
                        "227 Entering Passive Mode (127,0,0,1,{},{})",
                        port / 256,
                        port % 256
                    ),
                )
                .await?;
            }
            "RETR" => {
                let offset = std::mem::take(&mut rest);
                let data = {
                    let mut st = state.lock().expect("mock state");
                    let data = st.files.get(&arg).map(|f| f.data.clone());
                    if data.is_some() {
                        st.transfers.push(MockTransfer {
                            command: "RETR",
                            path: arg.clone(),
                            offset,
                        });
                    }
                    data
                };
                // On a refusal keep the data listener open (like a real
                // server) so the client's data connect, sent right after the
                // command, is not refused before it reads the `550`.
                let Some(data) = data else {
                    reply(&mut w, "550 no such file").await?;
                    continue;
                };
                let Some(listener) = data_listener.take() else {
                    reply(&mut w, "425 no data connection").await?;
                    continue;
                };
                reply(&mut w, "150 opening data connection").await?;
                let (mut conn, _) = listener.accept().await?;
                let start = usize::try_from(offset)
                    .unwrap_or(usize::MAX)
                    .min(data.len());
                let sent = conn.write_all(&data[start..]).await;
                let _ = conn.shutdown().await;
                drop(conn);
                if sent.is_ok() {
                    reply(&mut w, "226 transfer complete").await?;
                } else {
                    reply(&mut w, "426 connection closed; transfer aborted").await?;
                }
            }
            "STOR" | "APPE" => {
                let command = if cmd == "APPE" { "APPE" } else { "STOR" };
                let offset = std::mem::take(&mut rest);
                let protected = state
                    .lock()
                    .expect("mock state")
                    .files
                    .get(&arg)
                    .is_some_and(|f| f.mode & 0o200 == 0);
                if protected {
                    reply(&mut w, "550 permission denied").await?;
                    continue;
                }
                let Some(listener) = data_listener.take() else {
                    reply(&mut w, "425 no data connection").await?;
                    continue;
                };
                reply(&mut w, "150 opening data connection").await?;
                let (mut conn, _) = listener.accept().await?;
                {
                    let mut st = state.lock().expect("mock state");
                    if !is_probe(&arg) {
                        st.transfers.push(MockTransfer {
                            command,
                            path: arg.clone(),
                            offset,
                        });
                    }
                    let file = st
                        .files
                        .entry(arg.clone())
                        .or_insert_with(|| MockFile::new(Vec::new(), "20240101000000"));
                    // `APPE` keeps everything; `STOR` keeps the `REST` prefix,
                    // and drops the rest at once, as a real server does.
                    if command == "STOR" {
                        let keep = usize::try_from(offset)
                            .unwrap_or(usize::MAX)
                            .min(file.data.len());
                        file.data.truncate(keep);
                    }
                }
                let mut buf = vec![0u8; 64 * 1024];
                let mut got = 0usize;
                loop {
                    let n = conn.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    got += n;
                    {
                        let mut st = state.lock().expect("mock state");
                        if !is_probe(&arg) {
                            st.received += n;
                        }
                        if let Some(file) = st.files.get_mut(&arg) {
                            file.data.extend_from_slice(&buf[..n]);
                        }
                    }
                    while !is_probe(&arg) && state.lock().expect("mock state").hold_stor {
                        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                    }
                }
                let cut = {
                    let mut st = state.lock().expect("mock state");
                    let cut = st.fail_stor && got > 0 && !is_probe(&arg);
                    if let Some(file) = st.files.get_mut(&arg).filter(|_| cut) {
                        let keep = file.data.len() - got + got / 2;
                        file.data.truncate(keep);
                    }
                    cut
                };
                if cut {
                    reply(&mut w, "451 local error: transfer cut off").await?;
                } else {
                    reply(&mut w, "226 transfer complete").await?;
                }
            }
            "RNFR" => {
                let known = {
                    let st = state.lock().expect("mock state");
                    st.files.contains_key(&arg) || st.dirs.contains_key(&arg)
                };
                if known {
                    rename_from = Some(arg.clone());
                    reply(&mut w, "350 ready for RNTO").await?;
                } else {
                    reply(&mut w, "550 no such file").await?;
                }
            }
            "RNTO" => {
                let Some(from) = rename_from.take() else {
                    reply(&mut w, "503 RNFR first").await?;
                    continue;
                };
                let answer = {
                    let mut st = state.lock().expect("mock state");
                    if st.dirs.contains_key(&arg) || st.dirs.contains_key(&from) {
                        rename_folder(&mut st, &from, &arg)
                    } else if st.files.contains_key(&arg) && !options.rename_overwrites {
                        "553 file exists"
                    } else {
                        if let Some(file) = st.files.remove(&from) {
                            st.files.insert(arg.clone(), file);
                            if !is_probe(&arg) {
                                st.renames.push((from, arg.clone()));
                            }
                        }
                        "250 renamed"
                    }
                };
                reply(&mut w, answer).await?;
            }
            "DELE" => {
                let removed = state.lock().expect("mock state").files.remove(&arg);
                match removed {
                    Some(_) => reply(&mut w, "250 deleted").await?,
                    None => reply(&mut w, "550 no such file").await?,
                }
            }
            "MLST" if options.mlst => {
                let file = state.lock().expect("mock state").files.get(&arg).cloned();
                match file {
                    Some(file) => {
                        let kind = if file.symlink {
                            "OS.unix=slink"
                        } else {
                            "file"
                        };
                        let out = format!(
                            "250-Listing {arg}\r\n type={kind};size={};modify={};UNIX.mode={:04o}; {arg}\r\n250 End\r\n",
                            file.data.len(),
                            file.mtime,
                            file.mode
                        );
                        w.write_all(out.as_bytes()).await?;
                    }
                    None => reply(&mut w, "550 no such file").await?,
                }
            }
            "LIST" if options.list => {
                let file = state.lock().expect("mock state").files.get(&arg).cloned();
                // On a refusal keep the data listener, as for `RETR`.
                let Some(file) = file else {
                    reply(&mut w, "550 no such file").await?;
                    continue;
                };
                let Some(listener) = data_listener.take() else {
                    reply(&mut w, "425 no data connection").await?;
                    continue;
                };
                let name = arg.rsplit('/').next().unwrap_or(&arg);
                let line = format!(
                    "{}{} {:>3} user group {:>8} Jan 01  2024 {name}{}\r\n",
                    if file.symlink { 'l' } else { '-' },
                    rwx(file.mode),
                    file.links,
                    file.data.len(),
                    if file.symlink { " -> target" } else { "" },
                );
                reply(&mut w, "150 opening data connection").await?;
                let (mut conn, _) = listener.accept().await?;
                let _ = conn.write_all(line.as_bytes()).await;
                let _ = conn.shutdown().await;
                drop(conn);
                reply(&mut w, "226 transfer complete").await?;
            }
            "SITE" if options.site_chmod => {
                let mut parts = arg.splitn(3, ' ');
                let verb = parts.next().unwrap_or("").to_ascii_uppercase();
                let mode = parts.next().and_then(|m| u32::from_str_radix(m, 8).ok());
                let path = parts.next().unwrap_or("");
                let answer = match (verb.as_str(), mode) {
                    ("CHMOD", Some(mode)) => {
                        let mut st = state.lock().expect("mock state");
                        match st.files.get_mut(path) {
                            Some(file) => {
                                file.mode = mode;
                                "200 SITE CHMOD command ok"
                            }
                            None => "550 no such file",
                        }
                    }
                    _ => "500 unknown SITE command",
                };
                reply(&mut w, answer).await?;
            }
            "PWD" | "XPWD" => {
                reply(&mut w, &format!("257 \"{cwd}\" is the current directory")).await?
            }
            "MLSD" => {
                // Direct children of the requested directory (the working
                // directory when no argument is given).
                let dir = if arg.is_empty() {
                    MOCK_HOME
                } else {
                    arg.as_str()
                };
                let prefix = format!("{}/", dir.trim_end_matches('/'));
                let listing: String = {
                    let st = state.lock().expect("mock state");
                    let mut names: Vec<_> = st
                        .files
                        .iter()
                        .filter_map(|(path, file)| {
                            let name = path.strip_prefix(&prefix)?;
                            (!name.contains('/')).then(|| (name.to_string(), file.clone()))
                        })
                        .collect();
                    names.sort_by(|a, b| a.0.cmp(&b.0));
                    names
                        .into_iter()
                        .map(|(name, file)| {
                            format!(
                                "type=file;size={};modify={}; {name}\r\n",
                                file.data.len(),
                                file.mtime
                            )
                        })
                        .collect()
                };
                if listing.is_empty() {
                    reply(&mut w, "550 no such directory").await?;
                    continue;
                }
                let Some(listener) = data_listener.take() else {
                    reply(&mut w, "425 no data connection").await?;
                    continue;
                };
                reply(&mut w, "150 opening data connection").await?;
                let (mut conn, _) = listener.accept().await?;
                let _ = conn.write_all(listing.as_bytes()).await;
                let _ = conn.shutdown().await;
                drop(conn);
                reply(&mut w, "226 transfer complete").await?;
            }
            "QUIT" => {
                reply(&mut w, "221 bye").await?;
                break;
            }
            _ => reply(&mut w, "500 unknown command").await?,
        }
    }
    Ok(())
}
