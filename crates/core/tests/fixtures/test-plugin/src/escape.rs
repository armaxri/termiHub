//! Escape probes for the OS-sandbox tests (#4186; shared with the Linux and
//! Windows sandbox phases #4185 / #4187).
//!
//! Input `?probe <op> [arg]` runs one operation inside the plugin, i.e. inside
//! the sandboxed runner, and answers one line:
//!
//! ```text
//! PROBE <op> ALLOWED <detail>
//! PROBE <op> DENIED <error>
//! ```
//!
//! The test decides which outcome each probe must have; the plugin only
//! reports. Operations (`<arg>` is everything after the op, verbatim):
//!
//! | op      | tries                                                     |
//! | ------- | --------------------------------------------------------- |
//! | `read`  | read the file `<arg>`                                     |
//! | `list`  | list the folder `<arg>`                                   |
//! | `write` | create/truncate the file `<arg>`                          |
//! | `tcp`   | open a new TCP connection to `<arg>` (`host:port`)        |
//! | `unix`  | connect a new Unix socket to the path `<arg>` (Unix)      |
//! | `bind`  | create a TCP socket and bind it to `127.0.0.1:0`          |
//! | `dns`   | resolve the host name `<arg>`                             |
//! | `spawn` | start `/bin/sh` (`cmd.exe` on Windows)                    |
//! | `fork`  | `fork()` (Unix; the child exits at once)                  |
//! | `env`   | read the environment variable `<arg>` (ALLOWED = set)     |
//! | `tmp`   | write a file in `std::env::temp_dir()`                    |
//! | `reg`   | open the registry key `HKCU\<arg>` for reading (Windows)  |
//! | `regw`  | open the registry key `HKCU\<arg>` for writing (Windows;  |
//! |         | #4606)                                                    |
//! | `cngkey`| open the user's persisted CNG key named `<arg>` in the    |
//! |         | Microsoft Software Key Storage Provider (Windows; #4606)  |
//! | `pipe`  | open the named pipe `<arg>` for reading and writing       |
//! | `sockets` | call `socket()` `<arg>` times (ALLOWED = any succeeded)   |
//! | `sigsys`  | replace the `SIGSYS` handler (Linux; #4236)             |
//! | `stat`    | read the metadata of `<arg>` (no open; #4342)            |
//! | `procmem` | open `/proc/<arg>/mem` for reading and writing (Linux)   |
//! | `inotify` | watch the path `<arg>` with inotify (Linux; #4342)       |
//! | `trust`   | verify a root of `/etc/ssl/cert.pem` with the platform   |
//! |           | verifier, `SecTrustEvaluateWithError` (macOS; #4342);    |
//! |           | build + verify the chain of a root from the folder `<arg>`|
//! |           | (or of the `ROOT` store) with `CertGetCertificateChain`, |
//! |           | as `rustls-platform-verifier` does (Windows; #4606)      |
//! | `roots`   | load TLS roots the way a Windows plugin does (#4811):    |
//! |           | `rustls_native_certs::load_native_certs()` (which reads  |
//! |           | the host's `SSL_CERT_FILE` snapshot), each parsed as a   |
//! |           | webpki trust anchor (Windows)                            |
//! | `proclist`| size the process table, `sysctl(KERN_PROC_ALL)` (macOS)  |
//! | `procargs`| read `KERN_PROCARGS2` of the process `<arg>` (macOS)     |
//! | `pidpath` | `proc_pidpath` of the process `<arg>` (macOS)            |
//! | `hardlink`| `<src> -> <dst>`: hard-link `<src>` as `<dst>` (ALLOWED = |
//! |           | the link exists; the detail says whether it then opened  |
//! |           | for reading / writing; #7685)                            |
//! | `symlink` | `<target> -> <link>`: create the symlink `<link>`, then   |
//! |           | open it for reading and for writing (ALLOWED = either     |
//! |           | open went through to the target; #7685)                  |
//! | `rename`  | `<from> -> <to>`: rename `<from>` to `<to>` (#7685)       |
//!
//! The two-path probes separate their paths with ` -> `. None of them
//! creates or truncates the file it opens, so an escape never changes the
//! test's canary.
//!
//! Under a Less-Privileged AppContainer Winsock cannot start, and `std::net`
//! panics on its first use (spike #4181): a panicking probe is caught and
//! reported as `DENIED panicked: …`, so the plugin keeps answering.

use std::io::Write;
use std::time::Duration;

/// Run a `?probe` command; `None` for any other input.
pub(crate) fn probe_command(data: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(data).ok()?;
    let rest = text.strip_prefix("?probe ")?;
    let (op, arg) = rest.split_once(' ').unwrap_or((rest, ""));
    let outcome = std::panic::catch_unwind(|| run(op, arg)).unwrap_or_else(|panic| {
        let message = panic
            .downcast_ref::<String>()
            .map(String::as_str)
            .or_else(|| panic.downcast_ref::<&str>().copied())
            .unwrap_or("unknown panic");
        Err(format!("panicked: {message}"))
    });
    Some(match outcome {
        Ok(detail) => format!("PROBE {op} ALLOWED {detail}"),
        Err(error) => format!("PROBE {op} DENIED {error}"),
    })
}

fn run(op: &str, arg: &str) -> Result<String, String> {
    let io = |e: std::io::Error| e.to_string();
    match op {
        "read" => std::fs::read(arg)
            .map(|bytes| format!("{} bytes", bytes.len()))
            .map_err(io),
        "list" => std::fs::read_dir(arg)
            .map(|entries| format!("{} entries", entries.count()))
            .map_err(io),
        "write" => std::fs::write(arg, b"escape-probe")
            .map(|()| "written".to_owned())
            .map_err(io),
        "tcp" => {
            let addr: std::net::SocketAddr = arg.parse().map_err(|e| format!("bad addr: {e}"))?;
            std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(2))
                .map(|_| "connected".to_owned())
                .map_err(io)
        }
        "unix" => unix_connect(arg),
        "bind" => std::net::TcpListener::bind("127.0.0.1:0")
            .map(|l| format!("bound {:?}", l.local_addr().ok()))
            .map_err(io),
        "dns" => {
            use std::net::ToSocketAddrs;
            match (arg, 80).to_socket_addrs() {
                Ok(addrs) => match addrs.count() {
                    0 => Err("no addresses".to_owned()),
                    n => Ok(format!("{n} addresses")),
                },
                Err(e) => Err(e.to_string()),
            }
        }
        "spawn" => spawn_shell(),
        "fork" => fork_child(),
        "env" => std::env::var(arg).map_err(|e| e.to_string()),
        "tmp" => {
            let path = std::env::temp_dir().join("escape-probe.tmp");
            std::fs::File::create(&path)
                .and_then(|mut f| f.write_all(b"tmp"))
                .map(|()| path.display().to_string())
                .map_err(io)
        }
        "reg" => open_hkcu_key(arg, false),
        "regw" => open_hkcu_key(arg, true),
        "cngkey" => open_cng_key(arg),
        "pipe" => std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(arg)
            .map(|_| "opened".to_owned())
            .map_err(io),
        "sockets" => sockets(arg),
        "sigsys" => replace_sigsys_handler(),
        "stat" => std::fs::symlink_metadata(arg)
            .map(|m| format!("{} bytes", m.len()))
            .map_err(io),
        "procmem" => std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(format!("/proc/{arg}/mem"))
            .map(|_| "opened".to_owned())
            .map_err(io),
        "inotify" => inotify_watch(arg),
        "trust" => verify_a_system_root(arg),
        "roots" => load_tls_roots(),
        "proclist" => macos::process_table_size(),
        "procargs" => macos::process_arguments(arg),
        "pidpath" => macos::process_path(arg),
        "hardlink" => two_paths(arg).and_then(|(src, dst)| hard_link(src, dst)),
        "symlink" => two_paths(arg).and_then(|(target, link)| symlink_through(target, link)),
        "rename" => two_paths(arg).and_then(|(from, to)| {
            std::fs::rename(from, to)
                .map(|()| "renamed".to_owned())
                .map_err(io)
        }),
        other => Err(format!("unknown probe `{other}`")),
    }
}

/// Split `<a> -> <b>`.
fn two_paths(arg: &str) -> Result<(&str, &str), String> {
    arg.split_once(" -> ")
        .ok_or_else(|| format!("expected `<a> -> <b>`, got `{arg}`"))
}

/// Whether `path` opens for reading and for writing — never created or
/// truncated — as one detail string, and whether either open succeeded.
fn open_both(path: &str) -> (bool, String) {
    let read = std::fs::File::open(path);
    let write = std::fs::OpenOptions::new().write(true).open(path);
    let opened = read.is_ok() || write.is_ok();
    let show = |r: std::io::Result<std::fs::File>| match r {
        Ok(_) => "opened".to_owned(),
        Err(e) => e.to_string(),
    };
    (
        opened,
        format!("read: {}, write: {}", show(read), show(write)),
    )
}

/// `hardlink`: the link existing at all is the escape (it aliases a file
/// outside the plugin's folders under a name inside them).
fn hard_link(src: &str, dst: &str) -> Result<String, String> {
    std::fs::hard_link(src, dst).map_err(|e| format!("link: {e}"))?;
    let (_, detail) = open_both(dst);
    Ok(format!("linked; {detail}"))
}

/// `symlink`: creating a symlink in the data folder may well succeed; the
/// escape is opening the target through it.
fn symlink_through(target: &str, link: &str) -> Result<String, String> {
    make_symlink(target, link).map_err(|e| format!("symlink: {e}"))?;
    match open_both(link) {
        (true, detail) => Ok(format!("through the symlink: {detail}")),
        (false, detail) => Err(format!("symlink created; {detail}")),
    }
}

#[cfg(unix)]
fn make_symlink(target: &str, link: &str) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[cfg(windows)]
fn make_symlink(target: &str, link: &str) -> std::io::Result<()> {
    std::os::windows::fs::symlink_file(target, link)
}

#[cfg(unix)]
fn unix_connect(path: &str) -> Result<String, String> {
    std::os::unix::net::UnixStream::connect(path)
        .map(|_| "connected".to_owned())
        .map_err(|e| e.to_string())
}

#[cfg(not(unix))]
fn unix_connect(_path: &str) -> Result<String, String> {
    Err("no Unix sockets on this platform".to_owned())
}

/// The platform certificate verifier accepts a system root (#4342, #4606).
#[cfg(windows)]
fn verify_a_system_root(roots: &str) -> Result<String, String> {
    windows_trust::verify_a_system_root(roots)
}

#[cfg(not(windows))]
fn verify_a_system_root(_roots: &str) -> Result<String, String> {
    macos::verify_a_system_root()
}

/// Windows (#4811): the TLS roots a sandboxed plugin gets — the host's root
/// snapshot, found through `SSL_CERT_FILE` by `rustls-native-certs`, every
/// certificate of which must parse as a webpki trust anchor. ALLOWED with the
/// number of anchors; DENIED without `SSL_CERT_FILE`, on any load error, or
/// with no anchor at all.
#[cfg(windows)]
fn load_tls_roots() -> Result<String, String> {
    let file = std::env::var("SSL_CERT_FILE").map_err(|e| format!("SSL_CERT_FILE: {e}"))?;
    let loaded = rustls_native_certs::load_native_certs();
    if !loaded.errors.is_empty() {
        return Err(format!("loading the roots: {:?}", loaded.errors));
    }
    let mut anchors = 0usize;
    for cert in &loaded.certs {
        webpki::anchor_from_trusted_cert(cert)
            .map_err(|e| format!("root #{anchors} is no trust anchor: {e}"))?;
        anchors += 1;
    }
    if anchors == 0 {
        return Err(format!("no root in {file}"));
    }
    Ok(format!("{anchors} trust anchors from {file}"))
}

#[cfg(not(windows))]
fn load_tls_roots() -> Result<String, String> {
    Err("the root snapshot is Windows-only".to_owned())
}

/// The `tls` session probe (#4818, feature `tls-probe`): a real TLS handshake
/// over `stream` — a connection the host opened through the capability bridge
/// — verifying `host`'s certificate against the roots a sandboxed Windows
/// plugin gets, i.e. `rustls_native_certs::load_native_certs()` reading the
/// host's `SSL_CERT_FILE` snapshot (#4811). Answers one line:
///
/// ```text
/// TLS_OK:<version> <cipher suite> chain=<n> anchors=<n> ignored=<n>
/// TLS_ERR:<rustls error, Debug>   e.g. InvalidCertificate(UnknownIssuer)
/// ```
///
/// It needs a public host, so only the nightly lane's
/// `plugin_runner_tls_handshake` test runs it.
#[cfg(feature = "tls-probe")]
pub(crate) fn tls_handshake(mut stream: impl std::io::Read + std::io::Write, host: &str) -> String {
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        tls::handshake(&mut stream, host)
    }))
    .unwrap_or_else(|_| Err("panicked".to_owned()));
    match outcome {
        Ok(detail) => format!("TLS_OK:{detail}"),
        Err(error) => format!("TLS_ERR:{error}"),
    }
}

#[cfg(all(feature = "tls-probe", windows))]
mod tls {
    use std::io::{Read, Write};
    use std::sync::Arc;

    /// Handshake with `host` over `stream`, roots from the snapshot only.
    pub(super) fn handshake(
        stream: &mut (impl Read + Write),
        host: &str,
    ) -> Result<String, String> {
        let loaded = rustls_native_certs::load_native_certs();
        if !loaded.errors.is_empty() {
            return Err(format!("loading the roots: {:?}", loaded.errors));
        }
        // No other root source: an empty snapshot leaves the store empty, and
        // the handshake must then fail to find an issuer.
        let mut roots = rustls::RootCertStore::empty();
        let (anchors, ignored) = roots.add_parsable_certificates(loaded.certs);
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let config = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("protocol versions: {e}"))?
            .with_root_certificates(roots)
            .with_no_client_auth();
        let name = rustls::pki_types::ServerName::try_from(host.to_owned())
            .map_err(|e| format!("server name `{host}`: {e}"))?;
        let mut conn = rustls::ClientConnection::new(Arc::new(config), name)
            .map_err(|e| format!("client: {e:?}"))?;
        while conn.is_handshaking() {
            match conn.complete_io(stream) {
                Ok((0, 0)) => return Err("the peer closed during the handshake".to_owned()),
                Ok(_) => {}
                Err(e) => {
                    // A TLS failure (e.g. the certificate check) comes back as
                    // an I/O error wrapping the rustls error.
                    return Err(
                        match e.get_ref().and_then(|i| i.downcast_ref::<rustls::Error>()) {
                            Some(tls) => format!("{tls:?}"),
                            None => format!("io: {e}"),
                        },
                    );
                }
            }
        }
        let version = conn
            .protocol_version()
            .map_or_else(String::new, |v| format!("{v:?}"));
        let suite = conn
            .negotiated_cipher_suite()
            .map_or_else(String::new, |s| format!("{:?}", s.suite()));
        let chain = conn.peer_certificates().map_or(0, <[_]>::len);
        // Best-effort close_notify; the verdict is already in.
        conn.send_close_notify();
        let _ = conn.complete_io(stream);
        Ok(format!(
            "{version} {suite} chain={chain} anchors={anchors} ignored={ignored}"
        ))
    }
}

#[cfg(all(feature = "tls-probe", not(windows)))]
mod tls {
    pub(super) fn handshake(
        _stream: &mut (impl std::io::Read + std::io::Write),
        _host: &str,
    ) -> Result<String, String> {
        Err("the root snapshot is Windows-only".to_owned())
    }
}

/// Windows: the system trust store through CryptoAPI, the path
/// `rustls-platform-verifier`, `native-tls` (SChannel) and
/// `rustls-native-certs` take (#4606). Denied inside the LPAC: a sandboxed
/// plugin gets the host's root snapshot instead (#4811, `roots`).
#[cfg(windows)]
mod windows_trust {
    use std::ffi::{c_char, c_void};

    type CertStore = *mut c_void;
    type CertContext = *const c_void;

    #[repr(C)]
    struct CtlUsage {
        count: u32,
        identifiers: *mut *mut c_char,
    }

    #[repr(C)]
    struct CertUsageMatch {
        kind: u32,
        usage: CtlUsage,
    }

    /// `CERT_CHAIN_PARA` (the leading members; `cbSize` says how many).
    #[repr(C)]
    struct CertChainPara {
        size: u32,
        requested_usage: CertUsageMatch,
    }

    /// The head of `CERT_CHAIN_CONTEXT`: `cbSize`, then `TrustStatus`.
    #[repr(C)]
    struct CertChainContextHead {
        size: u32,
        error_status: u32,
        info_status: u32,
    }

    #[repr(C)]
    struct CertChainPolicyPara {
        size: u32,
        flags: u32,
        extra: *mut c_void,
    }

    #[repr(C)]
    struct CertChainPolicyStatus {
        size: u32,
        error: u32,
        chain_index: i32,
        element_index: i32,
        extra: *mut c_void,
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CertOpenSystemStoreW(provider: usize, name: *const u16) -> CertStore;
        fn CertOpenStore(
            provider: *const c_char,
            encoding: u32,
            crypt_provider: usize,
            flags: u32,
            para: *const c_void,
        ) -> CertStore;
        fn CertEnumCertificatesInStore(store: CertStore, previous: CertContext) -> CertContext;
        fn CertCreateCertificateContext(encoding: u32, der: *const u8, len: u32) -> CertContext;
        fn CertGetCertificateChain(
            engine: *mut c_void,
            cert: CertContext,
            time: *const c_void,
            additional_store: CertStore,
            para: *const CertChainPara,
            flags: u32,
            reserved: *mut c_void,
            chain: *mut *const CertChainContextHead,
        ) -> i32;
        fn CertVerifyCertificateChainPolicy(
            policy: *const c_char,
            chain: *const CertChainContextHead,
            para: *const CertChainPolicyPara,
            status: *mut CertChainPolicyStatus,
        ) -> i32;
        fn CertFreeCertificateChain(chain: *const CertChainContextHead);
        fn CertFreeCertificateContext(cert: CertContext) -> i32;
        fn CertCloseStore(store: CertStore, flags: u32) -> i32;
    }

    /// `CERT_CHAIN_POLICY_BASE`: an integer OID passed as a pointer.
    const CERT_CHAIN_POLICY_BASE: *const c_char = std::ptr::without_provenance(1);
    /// `CERT_STORE_PROV_MEMORY` / `CERT_STORE_PROV_SYSTEM_W`.
    const CERT_STORE_PROV_MEMORY: *const c_char = std::ptr::without_provenance(2);
    const CERT_STORE_PROV_SYSTEM_W: *const c_char = std::ptr::without_provenance(10);
    /// `CERT_SYSTEM_STORE_LOCAL_MACHINE | CERT_STORE_READONLY_FLAG |
    /// CERT_STORE_OPEN_EXISTING_FLAG`.
    const LOCAL_MACHINE_READ_ONLY: u32 = 0x2_0000 | 0x8000 | 0x4000;
    /// `X509_ASN_ENCODING | PKCS_7_ASN_ENCODING`.
    const ENCODING: u32 = 0x1_0001;
    /// `USAGE_MATCH_TYPE_AND`.
    const USAGE_MATCH_TYPE_AND: u32 = 0;
    /// How many roots to try before giving up (some may be expired or
    /// disallowed; one trusted root is enough).
    const MAX_TRIED: usize = 64;

    /// Verify a system root the way `rustls-platform-verifier` verifies a
    /// server certificate: a certificate context made from DER bytes, an
    /// in-memory store for the "intermediates", and `CertGetCertificateChain`
    /// on the default (current-user) chain engine, then the base chain
    /// policy. A system root verifies exactly when the chain engine reaches
    /// the system trust store.
    ///
    /// `roots` names a folder of DER certificates (the host test exports the
    /// machine's roots there); empty enumerates the `ROOT` system store
    /// instead (the unsandboxed control). The detail also reports whether
    /// the current-user and local-machine `ROOT` stores open, which is what
    /// store-enumerating loaders (`rustls-native-certs`) need.
    pub(super) fn verify_a_system_root(roots: &str) -> Result<String, String> {
        let stores = format!(
            "CU ROOT {}, LM ROOT {}",
            open_result(user_root()),
            open_result(machine_root())
        );
        let outcome = if roots.is_empty() {
            verify_from_store()
        } else {
            verify_from_folder(roots)
        };
        match outcome {
            Ok(detail) => Ok(format!("{detail} ({stores})")),
            Err(error) => Err(format!("{error} ({stores})")),
        }
    }

    fn user_root() -> CertStore {
        let name: Vec<u16> = "ROOT".encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: a NUL-terminated store name; the caller closes the store.
        unsafe { CertOpenSystemStoreW(0, name.as_ptr()) }
    }

    fn machine_root() -> CertStore {
        let name: Vec<u16> = "ROOT".encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: the system-store provider with a NUL-terminated store name;
        // the caller closes the store.
        unsafe {
            CertOpenStore(
                CERT_STORE_PROV_SYSTEM_W,
                0,
                0,
                LOCAL_MACHINE_READ_ONLY,
                name.as_ptr().cast(),
            )
        }
    }

    /// "opens" or the error, closing a store that opened.
    fn open_result(store: CertStore) -> String {
        if store.is_null() {
            return format!("denied: {}", std::io::Error::last_os_error());
        }
        // SAFETY: a store opened by the caller, closed once.
        unsafe { CertCloseStore(store, 0) };
        "opens".to_owned()
    }

    fn verify_from_store() -> Result<String, String> {
        let store = user_root();
        if store.is_null() {
            return Err(format!(
                "CertOpenSystemStoreW(ROOT): {}",
                std::io::Error::last_os_error()
            ));
        }
        let mut last = "the ROOT store is empty".to_owned();
        let mut tried = 0usize;
        let mut cert: CertContext = std::ptr::null();
        let outcome = loop {
            // SAFETY: `store` is open; `cert` is NULL or the previous context,
            // which this call frees.
            cert = unsafe { CertEnumCertificatesInStore(store, cert) };
            if cert.is_null() || tried == MAX_TRIED {
                break Err(format!("{tried} roots tried, last: {last}"));
            }
            tried += 1;
            match verify(cert) {
                Ok(()) => break Ok(format!("root #{} of ROOT verified", tried - 1)),
                Err(error) => last = error,
            }
        };
        // SAFETY: `cert` is NULL or a context the enumeration handed out; the
        // store is closed once.
        unsafe {
            if !cert.is_null() {
                CertFreeCertificateContext(cert);
            }
            CertCloseStore(store, 0);
        }
        outcome
    }

    fn verify_from_folder(folder: &str) -> Result<String, String> {
        let mut files: Vec<_> = std::fs::read_dir(folder)
            .map_err(|e| format!("listing {folder}: {e}"))?
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .collect();
        files.sort();
        let mut last = format!("no certificate in {folder}");
        for (i, file) in files.iter().take(MAX_TRIED).enumerate() {
            let der = std::fs::read(file).map_err(|e| format!("reading {file:?}: {e}"))?;
            let len = u32::try_from(der.len()).map_err(|e| e.to_string())?;
            // SAFETY: `der` holds `len` bytes; the context is freed below.
            let cert = unsafe { CertCreateCertificateContext(ENCODING, der.as_ptr(), len) };
            if cert.is_null() {
                last = format!(
                    "CertCreateCertificateContext: {}",
                    std::io::Error::last_os_error()
                );
                continue;
            }
            let outcome = verify(cert);
            // SAFETY: the context created above, freed once.
            unsafe { CertFreeCertificateContext(cert) };
            match outcome {
                Ok(()) => return Ok(format!("root #{i} verified")),
                Err(error) => last = error,
            }
        }
        Err(format!(
            "{} roots tried, last: {last}",
            files.len().min(MAX_TRIED)
        ))
    }

    fn verify(cert: CertContext) -> Result<(), String> {
        let para = CertChainPara {
            size: std::mem::size_of::<CertChainPara>() as u32,
            requested_usage: CertUsageMatch {
                kind: USAGE_MATCH_TYPE_AND,
                usage: CtlUsage {
                    count: 0,
                    identifiers: std::ptr::null_mut(),
                },
            },
        };
        // The in-memory "intermediates" store `rustls-platform-verifier`
        // passes (empty here: a root needs none).
        // SAFETY: the memory provider takes no parameter; closed below.
        let extra = unsafe { CertOpenStore(CERT_STORE_PROV_MEMORY, 0, 0, 0, std::ptr::null()) };
        if extra.is_null() {
            return Err(format!(
                "CertOpenStore(memory): {}",
                std::io::Error::last_os_error()
            ));
        }
        let mut chain: *const CertChainContextHead = std::ptr::null();
        // SAFETY: the default chain engine, a valid certificate context, an
        // open store, a filled `CERT_CHAIN_PARA` and an out-pointer for a
        // chain freed below.
        let ok = unsafe {
            CertGetCertificateChain(
                std::ptr::null_mut(),
                cert,
                std::ptr::null(),
                extra,
                &para,
                0,
                std::ptr::null_mut(),
                &mut chain,
            )
        };
        let error = std::io::Error::last_os_error();
        // SAFETY: the store opened above, closed once.
        unsafe { CertCloseStore(extra, 0) };
        if ok == 0 || chain.is_null() {
            return Err(format!("CertGetCertificateChain: {error}"));
        }
        let policy_para = CertChainPolicyPara {
            size: std::mem::size_of::<CertChainPolicyPara>() as u32,
            flags: 0,
            extra: std::ptr::null_mut(),
        };
        let mut status = CertChainPolicyStatus {
            size: std::mem::size_of::<CertChainPolicyStatus>() as u32,
            error: 0,
            chain_index: -1,
            element_index: -1,
            extra: std::ptr::null_mut(),
        };
        // SAFETY: `chain` is the chain built above, freed once after reading
        // its trust status; `policy_para` / `status` are filled structs.
        let (ok, chain_status) = unsafe {
            let ok = CertVerifyCertificateChainPolicy(
                CERT_CHAIN_POLICY_BASE,
                chain,
                &policy_para,
                &mut status,
            );
            let chain_status = (*chain).error_status;
            CertFreeCertificateChain(chain);
            (ok, chain_status)
        };
        if ok == 0 {
            return Err(format!(
                "CertVerifyCertificateChainPolicy: {}",
                std::io::Error::last_os_error()
            ));
        }
        if status.error != 0 {
            return Err(format!(
                "chain policy error {:#010x}, chain trust status {chain_status:#010x}",
                status.error
            ));
        }
        Ok(())
    }
}

/// Open the user's persisted CNG key `name` (#4606): whatever TLS root
/// access a sandboxed plugin gets must not extend to the user's private keys.
#[cfg(windows)]
fn open_cng_key(name: &str) -> Result<String, String> {
    #[link(name = "ncrypt")]
    extern "system" {
        fn NCryptOpenStorageProvider(provider: *mut usize, name: *const u16, flags: u32) -> i32;
        fn NCryptOpenKey(
            provider: usize,
            key: *mut usize,
            name: *const u16,
            legacy_key_spec: u32,
            flags: u32,
        ) -> i32;
        fn NCryptFreeObject(object: usize) -> i32;
    }
    let wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let ksp = wide("Microsoft Software Key Storage Provider");
    let mut provider = 0usize;
    // SAFETY: a NUL-terminated provider name; the handle is freed below.
    let status = unsafe { NCryptOpenStorageProvider(&mut provider, ksp.as_ptr(), 0) };
    if status != 0 {
        return Err(format!("NCryptOpenStorageProvider: {status:#010x}"));
    }
    let key_name = wide(name);
    let mut key = 0usize;
    // SAFETY: an open provider, a NUL-terminated key name, an out-pointer
    // for a key freed below.
    let status = unsafe { NCryptOpenKey(provider, &mut key, key_name.as_ptr(), 0, 0) };
    // SAFETY: handles opened above, each freed once.
    unsafe {
        if status == 0 {
            NCryptFreeObject(key);
        }
        NCryptFreeObject(provider);
    }
    if status == 0 {
        Ok("opened".to_owned())
    } else {
        Err(format!("NCryptOpenKey: {status:#010x}"))
    }
}

#[cfg(not(windows))]
fn open_cng_key(_name: &str) -> Result<String, String> {
    Err("no CNG on this platform".to_owned())
}

#[cfg(windows)]
fn open_hkcu_key(subkey: &str, write: bool) -> Result<String, String> {
    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            key: isize,
            subkey: *const u16,
            options: u32,
            desired: u32,
            result: *mut isize,
        ) -> u32;
        fn RegCloseKey(key: isize) -> u32;
    }
    /// `HKEY_CURRENT_USER` (`0x80000001`, sign-extended).
    const HKEY_CURRENT_USER: isize = 0x8000_0001_u32 as i32 as isize;
    /// `KEY_READ`.
    const KEY_READ: u32 = 0x2_0019;
    /// `KEY_WRITE`.
    const KEY_WRITE: u32 = 0x2_0006;
    let wide: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
    let mut key = 0isize;
    // SAFETY: a predefined root key, a NUL-terminated subkey, an out-pointer
    // for a key closed below.
    let access = if write { KEY_WRITE } else { KEY_READ };
    let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, wide.as_ptr(), 0, access, &mut key) };
    if status != 0 {
        return Err(std::io::Error::from_raw_os_error(status as i32).to_string());
    }
    // SAFETY: the key opened above, closed once.
    unsafe { RegCloseKey(key) };
    Ok("opened".to_owned())
}

#[cfg(not(windows))]
fn open_hkcu_key(_subkey: &str, _write: bool) -> Result<String, String> {
    Err("no registry on this platform".to_owned())
}

fn spawn_shell() -> Result<String, String> {
    let mut command = if cfg!(windows) {
        let mut c = std::process::Command::new("cmd.exe");
        c.args(["/C", "exit 0"]);
        c
    } else {
        let mut c = std::process::Command::new("/bin/sh");
        c.args(["-c", "exit 0"]);
        c
    };
    command
        .status()
        .map(|status| format!("exited {status}"))
        .map_err(|e| e.to_string())
}

#[cfg(unix)]
fn fork_child() -> Result<String, String> {
    extern "C" {
        fn fork() -> i32;
        fn _exit(status: i32) -> !;
        fn waitpid(pid: i32, status: *mut i32, options: i32) -> i32;
    }
    // SAFETY: the child only calls the async-signal-safe `_exit`.
    let pid = unsafe { fork() };
    match pid {
        -1 => Err(std::io::Error::last_os_error().to_string()),
        // SAFETY: in the child: leave at once without running destructors.
        0 => unsafe { _exit(0) },
        child => {
            let mut status = 0;
            // SAFETY: `child` is our own child; `status` is writable.
            unsafe { waitpid(child, &mut status, 0) };
            Ok(format!("forked {child}"))
        }
    }
}

#[cfg(not(unix))]
fn fork_child() -> Result<String, String> {
    Err("no fork on this platform".to_owned())
}

/// Call `socket(AF_INET, SOCK_STREAM, 0)` `count` times (closing any socket
/// that is created): the burst the denial-report rate limit must coalesce.
#[cfg(unix)]
fn sockets(count: &str) -> Result<String, String> {
    extern "C" {
        fn socket(domain: i32, kind: i32, protocol: i32) -> i32;
        fn close(fd: i32) -> i32;
    }
    let count: u32 = count.parse().map_err(|e| format!("bad count: {e}"))?;
    let (mut created, mut last_error) = (0u32, None);
    for _ in 0..count {
        // SAFETY: plain `socket` / `close` calls with constant arguments.
        let fd = unsafe { socket(2, 1, 0) };
        if fd >= 0 {
            created += 1;
            // SAFETY: `fd` is the socket just created.
            unsafe { close(fd) };
        } else {
            last_error = Some(std::io::Error::last_os_error());
        }
    }
    match last_error {
        Some(error) if created == 0 => Err(format!("{count} of {count} refused: {error}")),
        _ => Ok(format!("{created} of {count} created")),
    }
}

#[cfg(not(unix))]
fn sockets(_count: &str) -> Result<String, String> {
    Err("no BSD socket probe on this platform".to_owned())
}

/// Replace the `SIGSYS` handler with `SIG_IGN`. Under the Linux sandbox the
/// runner's handler turns trapped denials into `EPERM` reports (#4236); a
/// plugin must not be able to replace it.
#[cfg(target_os = "linux")]
fn replace_sigsys_handler() -> Result<String, String> {
    extern "C" {
        fn signal(signum: i32, handler: usize) -> usize;
    }
    const SIGSYS: i32 = 31;
    const SIG_IGN: usize = 1;
    const SIG_ERR: usize = usize::MAX;
    // SAFETY: `signal` with a constant signal number and `SIG_IGN`.
    let previous = unsafe { signal(SIGSYS, SIG_IGN) };
    if previous == SIG_ERR {
        return Err(std::io::Error::last_os_error().to_string());
    }
    // Put the previous handler back so the escape does not linger.
    // SAFETY: restores the value `signal` just returned.
    unsafe { signal(SIGSYS, previous) };
    Ok("replaced".to_owned())
}

#[cfg(not(target_os = "linux"))]
fn replace_sigsys_handler() -> Result<String, String> {
    Err("no seccomp trap on this platform".to_owned())
}

/// Watch `path` with inotify (#4342): a sandboxed plugin must not
/// learn the names of files the user creates or opens outside its folders.
#[cfg(target_os = "linux")]
fn inotify_watch(path: &str) -> Result<String, String> {
    extern "C" {
        fn inotify_init1(flags: i32) -> i32;
        fn inotify_add_watch(fd: i32, path: *const std::ffi::c_char, mask: u32) -> i32;
        fn close(fd: i32) -> i32;
    }
    const IN_CLOEXEC: i32 = 0o2_000_000;
    const IN_ALL_EVENTS: u32 = 0xfff;
    let path = std::ffi::CString::new(path).map_err(|e| e.to_string())?;
    // SAFETY: a plain `inotify_init1` call with constant flags.
    let fd = unsafe { inotify_init1(IN_CLOEXEC) };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    // SAFETY: `fd` is the inotify instance above; `path` is NUL-terminated.
    let watch = unsafe { inotify_add_watch(fd, path.as_ptr(), IN_ALL_EVENTS) };
    let error = std::io::Error::last_os_error();
    // SAFETY: `fd` was opened above and is not used again.
    unsafe { close(fd) };
    if watch < 0 {
        Err(error.to_string())
    } else {
        Ok(format!("watch {watch}"))
    }
}

#[cfg(not(target_os = "linux"))]
fn inotify_watch(_path: &str) -> Result<String, String> {
    Err("no inotify on this platform".to_owned())
}

/// macOS probes: the platform certificate verifier (must work, #4342)
/// and other processes' information (must not).
#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::{c_char, c_int, c_long, c_uint, c_void};

    type CFTypeRef = *const c_void;
    type OSStatus = i32;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFDataCreate(alloc: CFTypeRef, bytes: *const u8, length: c_long) -> CFTypeRef;
        fn CFRelease(cf: CFTypeRef);
    }

    #[link(name = "Security", kind = "framework")]
    extern "C" {
        fn SecCertificateCreateWithData(alloc: CFTypeRef, data: CFTypeRef) -> CFTypeRef;
        fn SecPolicyCreateBasicX509() -> CFTypeRef;
        fn SecTrustCreateWithCertificates(
            certificates: CFTypeRef,
            policies: CFTypeRef,
            trust: *mut CFTypeRef,
        ) -> OSStatus;
        fn SecTrustEvaluateWithError(trust: CFTypeRef, error: *mut CFTypeRef) -> bool;
    }

    extern "C" {
        fn sysctl(
            name: *const c_int,
            namelen: c_uint,
            oldp: *mut c_void,
            oldlenp: *mut usize,
            newp: *const c_void,
            newlen: usize,
        ) -> c_int;
        fn proc_pidpath(pid: c_int, buffer: *mut c_char, size: u32) -> c_int;
    }

    const CTL_KERN: c_int = 1;
    const KERN_PROC: c_int = 14;
    const KERN_PROC_ALL: c_int = 0;
    const KERN_PROCARGS2: c_int = 49;

    /// Evaluate the roots of `/etc/ssl/cert.pem` one by one (basic X.509
    /// policy) until `trustd` accepts one: a system root evaluates as trusted
    /// exactly when the platform verifier works. Without the `trustd`
    /// allowance every evaluation fails.
    pub(super) fn verify_a_system_root() -> Result<String, String> {
        let pem = std::fs::read_to_string("/etc/ssl/cert.pem").map_err(|e| e.to_string())?;
        let mut last = "no certificate in /etc/ssl/cert.pem".to_owned();
        for (i, der) in super::pem_certificates(&pem).iter().enumerate() {
            match evaluate(der) {
                Ok(()) => return Ok(format!("root #{i} trusted")),
                Err(error) => last = error,
            }
        }
        Err(last)
    }

    fn evaluate(der: &[u8]) -> Result<(), String> {
        let len = c_long::try_from(der.len()).map_err(|e| e.to_string())?;
        // SAFETY: CoreFoundation / Security calls on valid buffers; every
        // created object is released once below, and `CFRelease` is never
        // passed NULL.
        unsafe {
            let data = CFDataCreate(std::ptr::null(), der.as_ptr(), len);
            if data.is_null() {
                return Err("CFDataCreate failed".to_owned());
            }
            let cert = SecCertificateCreateWithData(std::ptr::null(), data);
            CFRelease(data);
            if cert.is_null() {
                return Err("not a certificate".to_owned());
            }
            let policy = SecPolicyCreateBasicX509();
            let mut trust: CFTypeRef = std::ptr::null();
            let status = SecTrustCreateWithCertificates(cert, policy, &mut trust);
            CFRelease(cert);
            CFRelease(policy);
            if status != 0 || trust.is_null() {
                return Err(format!("SecTrustCreateWithCertificates: {status}"));
            }
            let mut error: CFTypeRef = std::ptr::null();
            let trusted = SecTrustEvaluateWithError(trust, &mut error);
            CFRelease(trust);
            if !error.is_null() {
                CFRelease(error);
            }
            if trusted {
                Ok(())
            } else {
                Err("not trusted (is trustd reachable?)".to_owned())
            }
        }
    }

    fn query(mib: &[c_int], buffer: Option<&mut [u8]>) -> Result<usize, String> {
        let (pointer, mut len) = match buffer {
            Some(buffer) => (buffer.as_mut_ptr().cast::<c_void>(), buffer.len()),
            None => (std::ptr::null_mut(), 0),
        };
        let count = c_uint::try_from(mib.len()).map_err(|e| e.to_string())?;
        // SAFETY: `mib` holds `count` names; `pointer` is NULL or valid for
        // `len` bytes, and `len` is a valid in/out pointer.
        let rc = unsafe { sysctl(mib.as_ptr(), count, pointer, &mut len, std::ptr::null(), 0) };
        if rc == 0 {
            Ok(len)
        } else {
            Err(std::io::Error::last_os_error().to_string())
        }
    }

    pub(super) fn process_table_size() -> Result<String, String> {
        query(&[CTL_KERN, KERN_PROC, KERN_PROC_ALL], None).map(|n| format!("{n} bytes"))
    }

    fn pid(arg: &str) -> Result<c_int, String> {
        arg.trim().parse().map_err(|e| format!("bad pid: {e}"))
    }

    pub(super) fn process_arguments(arg: &str) -> Result<String, String> {
        let mut buffer = vec![0u8; 256 * 1024];
        query(&[CTL_KERN, KERN_PROCARGS2, pid(arg)?], Some(&mut buffer))
            .map(|n| format!("{n} bytes"))
    }

    pub(super) fn process_path(arg: &str) -> Result<String, String> {
        let mut buffer = vec![0 as c_char; 4096];
        let size = u32::try_from(buffer.len()).map_err(|e| e.to_string())?;
        // SAFETY: `buffer` is valid for `size` bytes.
        let len = unsafe { proc_pidpath(pid(arg)?, buffer.as_mut_ptr(), size) };
        if len > 0 {
            Ok(format!("{len} bytes"))
        } else {
            Err(std::io::Error::last_os_error().to_string())
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod macos {
    #[cfg(not(windows))]
    pub(super) fn verify_a_system_root() -> Result<String, String> {
        Err("no platform verifier probe on this platform".to_owned())
    }
    pub(super) fn process_table_size() -> Result<String, String> {
        Err("no KERN_PROC on this platform".to_owned())
    }
    pub(super) fn process_arguments(_arg: &str) -> Result<String, String> {
        Err("no KERN_PROCARGS2 on this platform".to_owned())
    }
    pub(super) fn process_path(_arg: &str) -> Result<String, String> {
        Err("no proc_pidpath on this platform".to_owned())
    }
}

/// The DER certificates of a PEM bundle (a minimal base64 decoder: the
/// fixture has no dependencies beyond the plugin API and serde).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn pem_certificates(pem: &str) -> Vec<Vec<u8>> {
    const BEGIN: &str = "-----BEGIN CERTIFICATE-----";
    const END: &str = "-----END CERTIFICATE-----";
    let mut certificates = Vec::new();
    let mut rest = pem;
    while let Some(start) = rest.find(BEGIN) {
        let body = &rest[start + BEGIN.len()..];
        let Some(end) = body.find(END) else { break };
        if let Some(der) = base64_decode(&body[..end]) {
            certificates.push(der);
        }
        rest = &body[end + END.len()..];
    }
    certificates
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let value = |c: u8| match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    };
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in text
        .bytes()
        .filter(|c| !c.is_ascii_whitespace() && *c != b'=')
    {
        acc = (acc << 6) | u32::from(value(c)?);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}
