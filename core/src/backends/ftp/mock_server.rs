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
//! in step after cutting a transfer short.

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
        }
    }
}

/// One stored file: its bytes and its `MDTM` timestamp (`YYYYMMDDHHMMSS`).
#[derive(Debug, Clone)]
struct MockFile {
    data: Vec<u8>,
    mtime: String,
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
        FtpConfig {
            host: "127.0.0.1".to_string(),
            port: self.port,
            username: "user".to_string(),
            password: Some("pass".to_string()),
            ..FtpConfig::default()
        }
    }

    /// Store `data` at `path` with the `MDTM` timestamp `mtime`.
    pub(crate) fn put(&self, path: &str, data: &[u8], mtime: &str) {
        self.lock().files.insert(
            path.to_string(),
            MockFile {
                data: data.to_vec(),
                mtime: mtime.to_string(),
            },
        );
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
                    .map(|f| f.data.len());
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
                    let file = st.files.entry(arg.clone()).or_insert_with(|| MockFile {
                        data: Vec::new(),
                        mtime: "20240101000000".to_string(),
                    });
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
                loop {
                    let n = conn.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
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
                reply(&mut w, "226 transfer complete").await?;
            }
            "RNFR" => {
                if state.lock().expect("mock state").files.contains_key(&arg) {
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
                    if st.files.contains_key(&arg) && !options.rename_overwrites {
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
