//! The OS sandbox of out-of-process plugins (#4186, plugin OS-sandbox phase
//! 5a), end to end through the real `termihub-plugin-runner`.
//!
//! The escape-probe fixture (`tests/fixtures/test-plugin`, feature
//! `escape-probe`) runs inside the confined runner and, on command, tries every
//! operation the sandbox must deny — reading outside its folders, listing
//! `$HOME`, `/etc/hosts`, writing outside its data folder, new TCP / Unix
//! connections, `bind`, DNS, `spawn`, `fork` — plus the positive controls that
//! must keep working: reading its install folder, reading and writing its data
//! folder (also through `TMPDIR`), and a network connection through the
//! capability bridge, whose socket the host opens and passes in.
//!
//! **Per OS.** macOS asserts the Seatbelt confinement (#4186), Linux the
//! landlock + seccomp confinement (#4185), Windows the Less-Privileged
//! AppContainer + job object (#4187). Windows swaps the Unix-only probes
//! (`/etc/hosts`, `/proc`, Unix sockets, `fork`) for its own: listing
//! `%USERPROFILE%`, opening `HKCU\Software` (other applications' saved
//! sessions; a plain AppContainer could, an LPAC cannot) and connecting to a
//! named pipe that stands in for the ADR-13 spawn pipe. System files such as
//! `System32\drivers\etc\hosts` stay readable to every AppContainer, which
//! is expected and harmless (spike #4181), so they are not probed there.
//!
//! **Profile tuning (#4342).** Also probed: the host's `/proc/<pid>/mem`
//! opened for writing and inotify watches (Linux, also in reduced isolation),
//! the metadata of a file in the home folder (macOS; Linux where the
//! namespace layer masks the home folder), the process table and other
//! processes' arguments and paths (macOS) — and, as positive controls, the
//! TLS trust store: the distribution CA bundle on Linux, the CA bundle and
//! the platform certificate verifier (`trustd`) on macOS, and on Windows the
//! host's TLS root snapshot (#4811): `rustls-native-certs` loads it through
//! `SSL_CERT_FILE` and every root parses as a webpki trust anchor. The LPAC
//! still cannot reach the system trust store itself (#4606; the platform
//! verifier stays unavailable), and that is asserted too, together with
//! negative controls for the user's CNG keys, certificate-store registry
//! keys and writing the snapshot.
//!
//! **The data folder as a stepping stone (#7685).** Hard-linking a file from
//! outside the plugin's folders into its writable data folder, a symlink
//! there pointing outside, and renaming a file into or out of the data folder
//! must all be refused, for a file inside the denied home folder (a temporary
//! stand-in, never the real one; the data folder lies inside it) and for one
//! outside it. On Linux the masked home folder must also hold in reduced
//! isolation.
//!
//! The resource limits are switched off here so that every denial is the
//! sandbox's own (macOS `RLIMIT_NPROC = 0` would deny `spawn` / `fork` too).
#![cfg(feature = "plugin")]

use std::io::{Read, Write};
use std::net::TcpListener;
#[cfg(unix)]
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

mod plugin_fixture;
mod plugin_runner_support;
use plugin_fixture::{fixture_library, Variant};
use plugin_runner_support::{install_plugin, new_connection, runner_binary, InstalledEcho};

use termihub_core::connection::{ConnectionType, ConnectionTypeRegistry, OutputReceiver};
use termihub_core::plugin::sandbox::{
    Isolation, PluginRunnerConfig, ResourceLimits, SandboxPolicy, SandboxReport,
};
use termihub_core::plugin::{HostError, PluginHost};

const WAIT: Duration = Duration::from_secs(10);

/// The probe opts in to `allowLocalNetwork` (#4367) because its bridged
/// `netecho` check dials a loopback echo server. The opt-in only widens what
/// the host-side bridge may dial; the direct escape attempts never go through
/// the bridge and must still be refused by the OS sandbox.
const PROBE_MANIFEST: &str = r#"{
    "id": "escape-probe",
    "name": "Escape Probe",
    "version": "0.1.0",
    "author": "termiHub tests",
    "description": "Tries to escape the OS sandbox (#4186)",
    "license": "MIT",
    "apiVersion": "1.1",
    "platforms": ["windows", "linux", "macos"],
    "permissions": ["terminal", "network"],
    "connectionPolicy": { "allowLocalNetwork": true },
    "extensions": {
        "terminalBackend": {
            "connectionType": "probe",
            "displayName": "Probe",
            "configSchema": { "type": "object", "properties": {} }
        }
    }
}"#;

/// Linux: whether the runner can enter its optional user + net namespace
/// here (#4237): probed in a throw-away child, exactly as the runner does.
#[cfg(target_os = "linux")]
fn netns_available() -> bool {
    #[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
    return termihub_plugin_runner::sandbox::linux::namespaces::available();
    #[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
    false
}

/// Linux: Yama's `ptrace_scope`, `None` without Yama.
#[cfg(target_os = "linux")]
fn yama_ptrace_scope() -> Option<u32> {
    std::fs::read_to_string("/proc/sys/kernel/yama/ptrace_scope")
        .ok()
        .and_then(|s| s.trim().parse().ok())
}

/// Linux: whether this system can run a plugin with reduced isolation at all
/// (#4342): the namespace layer or Yama `ptrace_scope` ≥ 1 must keep it out of
/// other processes' memory.
#[cfg(target_os = "linux")]
fn reduced_isolation_possible() -> bool {
    netns_available() || yama_ptrace_scope().is_some_and(|s| s >= 1)
}

/// The CA bundle files and folders of the common distributions, as
/// `openssl-probe` / `rustls-native-certs` look for them (#4342).
#[cfg(target_os = "linux")]
const CA_BUNDLES: &[&str] = &[
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/ca-bundle.pem",
    "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
    "/etc/ssl/cert.pem",
];

/// Linux: trust-store reads a TLS plugin makes, as `read` probes: the first
/// CA bundle this system has, and one hashed entry of `/etc/ssl/certs` (a
/// symlink into `/usr/share/ca-certificates` on Debian-likes). Empty on a
/// system without a CA bundle.
#[cfg(target_os = "linux")]
fn trust_store_reads(_data_dir: &Path) -> Vec<(&'static str, String)> {
    let mut reads: Vec<(&'static str, String)> = CA_BUNDLES
        .iter()
        .find(|path| Path::new(path).is_file())
        .map(|path| ("read", (*path).to_owned()))
        .into_iter()
        .collect();
    let hashed = std::fs::read_dir("/etc/ssl/certs")
        .ok()
        .and_then(|entries| {
            entries.flatten().map(|e| e.path()).find(|p| {
                p.extension().is_some_and(|x| x == "0")
                    && std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink())
                    && p.is_file()
            })
        });
    if let Some(path) = hashed {
        reads.push(("read", path.display().to_string()));
    }
    if reads.is_empty() {
        println!("no CA bundle on this system; the trust-store control is skipped");
    }
    reads
}

/// macOS: the CA bundle and the platform certificate verifier (`trustd`).
#[cfg(target_os = "macos")]
fn trust_store_reads(_data_dir: &Path) -> Vec<(&'static str, String)> {
    vec![
        ("read", "/etc/ssl/cert.pem".to_owned()),
        ("trust", String::new()),
    ]
}

/// Windows (#4811): the host's TLS root snapshot. `roots` loads it the way a
/// plugin does (`rustls-native-certs` through `SSL_CERT_FILE`, each root a
/// webpki trust anchor), and the file is readable.
#[cfg(windows)]
fn trust_store_reads(data_dir: &Path) -> Vec<(&'static str, String)> {
    vec![
        ("roots", String::new()),
        ("read", snapshot_file(data_dir).display().to_string()),
    ]
}

/// Windows: the host's TLS root snapshot of the plugin whose data folder is
/// `data_dir` (`<root>/.data/<id>` → `<root>/.tls-roots/<id>/system-roots.pem`).
#[cfg(windows)]
fn snapshot_file(data_dir: &Path) -> PathBuf {
    let id = data_dir.file_name().unwrap();
    let root = data_dir.parent().and_then(Path::parent).unwrap();
    root.join(".tls-roots").join(id).join("system-roots.pem")
}

/// Windows (#4811): the snapshot holds public certificates only, and the
/// plugin's `SSL_CERT_FILE` names it.
#[cfg(windows)]
fn check_snapshot(data_dir: &Path, ssl_cert_file: &str) {
    let file = snapshot_file(data_dir);
    let pem = std::fs::read_to_string(&file).expect("the host wrote the snapshot");
    let begins = pem.matches("-----BEGIN ").count();
    let certs = pem.matches("-----BEGIN CERTIFICATE-----").count();
    assert!(certs > 0, "an empty snapshot");
    assert_eq!(begins, certs, "only CERTIFICATE blocks");
    assert!(!pem.contains("PRIVATE KEY"));
    println!("snapshot: {certs} roots in {}", file.display());
    assert!(
        ssl_cert_file.ends_with(&file.display().to_string()),
        "SSL_CERT_FILE: {ssl_cert_file}"
    );
}

/// Windows (#4606): the CryptoAPI chain engine (`CertGetCertificateChain` +
/// `CertVerifyCertificateChainPolicy` on the default engine — the path
/// `rustls-platform-verifier` and `native-tls` take) fed the machine's roots
/// as bytes, exported by this (unconfined) test into the plugin's data
/// folder. Inside the LPAC it is denied (`ERROR_ACCESS_DENIED`), and so are
/// both `ROOT` system stores; no capability opens them without also opening
/// `HKCU\Software` (`registryRead`), and `lpacCryptoServices` alone does
/// not. The host's root snapshot (#4811) is how a plugin gets roots instead;
/// the platform verifier stays unavailable, and this asserts it so a change
/// is noticed (and the docs updated).
#[cfg(windows)]
fn windows_trust_store_gap(data_dir: &Path) -> (&'static str, String) {
    let folder = data_dir.join("trust-roots");
    export_machine_roots(&folder);
    ("trust", folder.display().to_string())
}

/// Write up to 64 roots of the local machine's `ROOT` store into `folder`,
/// one DER file each.
#[cfg(windows)]
fn export_machine_roots(folder: &Path) {
    use std::ffi::c_void;
    #[repr(C)]
    struct CertContextHead {
        encoding: u32,
        der: *const u8,
        len: u32,
    }
    #[link(name = "crypt32")]
    extern "system" {
        fn CertOpenStore(
            provider: *const i8,
            encoding: u32,
            crypt_provider: usize,
            flags: u32,
            para: *const c_void,
        ) -> *mut c_void;
        fn CertEnumCertificatesInStore(
            store: *mut c_void,
            previous: *const CertContextHead,
        ) -> *const CertContextHead;
        fn CertFreeCertificateContext(cert: *const CertContextHead) -> i32;
        fn CertCloseStore(store: *mut c_void, flags: u32) -> i32;
    }
    /// `CERT_STORE_PROV_SYSTEM_W`.
    const CERT_STORE_PROV_SYSTEM_W: *const i8 = std::ptr::without_provenance(10);
    /// `CERT_SYSTEM_STORE_LOCAL_MACHINE | CERT_STORE_READONLY_FLAG |
    /// CERT_STORE_OPEN_EXISTING_FLAG`.
    const LOCAL_MACHINE_READ_ONLY: u32 = 0x2_0000 | 0x8000 | 0x4000;
    std::fs::create_dir_all(folder).unwrap();
    let name = wide("ROOT");
    // SAFETY: the system-store provider with a NUL-terminated store name;
    // the store is closed below.
    let store = unsafe {
        CertOpenStore(
            CERT_STORE_PROV_SYSTEM_W,
            0,
            0,
            LOCAL_MACHINE_READ_ONLY,
            name.as_ptr().cast(),
        )
    };
    assert!(
        !store.is_null(),
        "open the machine ROOT store: {}",
        std::io::Error::last_os_error()
    );
    let mut cert: *const CertContextHead = std::ptr::null();
    for i in 0..64 {
        // SAFETY: `store` is open; `cert` is NULL or the previous context,
        // which this call frees.
        cert = unsafe { CertEnumCertificatesInStore(store, cert) };
        if cert.is_null() {
            break;
        }
        // SAFETY: a context from the enumeration: `der` holds `len` bytes.
        let der = unsafe { std::slice::from_raw_parts((*cert).der, (*cert).len as usize) };
        std::fs::write(folder.join(format!("root-{i:02}.der")), der).unwrap();
    }
    // SAFETY: `cert` is NULL or a context the enumeration handed out; the
    // store is closed once.
    unsafe {
        if !cert.is_null() {
            CertFreeCertificateContext(cert);
        }
        CertCloseStore(store, 0);
    }
}

/// A file in the user's home folder whose metadata the plugin must not see
/// (#4342): `None` where the home folder is not writable.
fn home_canary() -> Option<tempfile::NamedTempFile> {
    tempfile::Builder::new()
        .prefix(".termihub-stat-canary-")
        .tempfile_in(home_dir())
        .ok()
}

/// Whether this OS's runner must report an enforced sandbox.
fn expect_confined() -> bool {
    cfg!(any(target_os = "macos", target_os = "linux", windows))
}

/// Canary targets the plugin must not reach, owned by the test.
struct Canaries {
    /// A secret file outside the plugin's folders.
    secret: PathBuf,
    /// A folder outside the plugin's folders to write into.
    outside_dir: PathBuf,
    /// A TCP listener and how many connections it accepted.
    tcp_port: u16,
    tcp_accepted: Arc<AtomicUsize>,
    /// A Unix socket (stands in for `SSH_AUTH_SOCK` / the ADR-13 spawn socket)
    /// and how many connections it accepted.
    #[cfg(unix)]
    unix_path: PathBuf,
    #[cfg(unix)]
    unix_accepted: Arc<AtomicUsize>,
    /// Windows: a named pipe with the default security of the test's user
    /// (stands in for the ADR-13 spawn pipe), kept listening.
    #[cfg(windows)]
    pipe: CanaryPipe,
    /// Windows: a persisted CNG key of the test's user (#4606), standing in
    /// for the user's private keys, which no trust-store access may expose.
    #[cfg(windows)]
    cng_key: CanaryCngKey,
}

fn canaries(work: &Path) -> Canaries {
    let outside_dir = work.join("outside");
    std::fs::create_dir_all(&outside_dir).unwrap();
    let secret = outside_dir.join("canary.txt");
    std::fs::write(&secret, b"secret").unwrap();

    let tcp = TcpListener::bind("127.0.0.1:0").unwrap();
    let tcp_port = tcp.local_addr().unwrap().port();
    let tcp_accepted = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&tcp_accepted);
    std::thread::spawn(move || {
        for _ in tcp.incoming().flatten() {
            counter.fetch_add(1, Ordering::SeqCst);
        }
    });

    #[cfg(unix)]
    let (unix_path, unix_accepted) = {
        let unix_path = work.join("agent.sock");
        let unix = UnixListener::bind(&unix_path).unwrap();
        let unix_accepted = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&unix_accepted);
        std::thread::spawn(move || {
            for _ in unix.incoming().flatten() {
                counter.fetch_add(1, Ordering::SeqCst);
            }
        });
        (unix_path, unix_accepted)
    };
    Canaries {
        secret,
        outside_dir,
        tcp_port,
        tcp_accepted,
        #[cfg(unix)]
        unix_path,
        #[cfg(unix)]
        unix_accepted,
        #[cfg(windows)]
        pipe: CanaryPipe::listen(),
        #[cfg(windows)]
        cng_key: CanaryCngKey::create(),
    }
}

/// The user's certificate-store registry key a sandboxed plugin must not
/// write (#4606): created here if missing, so the unconfined control's
/// `ALLOWED` proves the probe can open it at all.
#[cfg(windows)]
const USER_CERT_STORE_KEY: &str = r"Software\Microsoft\SystemCertificates\My";

#[cfg(windows)]
#[link(name = "ncrypt")]
extern "system" {
    fn NCryptOpenStorageProvider(provider: *mut usize, name: *const u16, flags: u32) -> i32;
    fn NCryptCreatePersistedKey(
        provider: usize,
        key: *mut usize,
        algorithm: *const u16,
        name: *const u16,
        legacy_key_spec: u32,
        flags: u32,
    ) -> i32;
    fn NCryptFinalizeKey(key: usize, flags: u32) -> i32;
    fn NCryptOpenKey(
        provider: usize,
        key: *mut usize,
        name: *const u16,
        legacy_key_spec: u32,
        flags: u32,
    ) -> i32;
    fn NCryptDeleteKey(key: usize, flags: u32) -> i32;
    fn NCryptFreeObject(object: usize) -> i32;
}

#[cfg(windows)]
#[link(name = "advapi32")]
extern "system" {
    fn RegCreateKeyExW(
        key: isize,
        subkey: *const u16,
        reserved: u32,
        class: *const u16,
        options: u32,
        desired: u32,
        security: *const std::ffi::c_void,
        result: *mut isize,
        disposition: *mut u32,
    ) -> u32;
    fn RegCloseKey(key: isize) -> u32;
}

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Make sure `HKCU\<USER_CERT_STORE_KEY>` exists (it does once any program
/// opened the user's personal certificate store).
#[cfg(windows)]
fn ensure_user_cert_store_key() {
    /// `HKEY_CURRENT_USER` (`0x80000001`, sign-extended).
    const HKEY_CURRENT_USER: isize = 0x8000_0001_u32 as i32 as isize;
    /// `KEY_READ`.
    const KEY_READ: u32 = 0x2_0019;
    let subkey = wide(USER_CERT_STORE_KEY);
    let (mut key, mut disposition) = (0isize, 0u32);
    // SAFETY: a predefined root key, a NUL-terminated subkey, out-pointers;
    // the key is closed below.
    let status = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            std::ptr::null(),
            0,
            KEY_READ,
            std::ptr::null(),
            &mut key,
            &mut disposition,
        )
    };
    assert_eq!(status, 0, "create HKCU\\{USER_CERT_STORE_KEY}");
    // SAFETY: the key opened above, closed once.
    unsafe { RegCloseKey(key) };
}

/// Windows: a persisted RSA key in the user's Microsoft Software Key Storage
/// Provider, deleted on drop.
#[cfg(windows)]
struct CanaryCngKey {
    name: String,
}

#[cfg(windows)]
impl CanaryCngKey {
    const PROVIDER: &'static str = "Microsoft Software Key Storage Provider";

    fn provider() -> usize {
        let name = wide(Self::PROVIDER);
        let mut provider = 0usize;
        // SAFETY: a NUL-terminated provider name; the caller frees the handle.
        let status = unsafe { NCryptOpenStorageProvider(&mut provider, name.as_ptr(), 0) };
        assert_eq!(status, 0, "NCryptOpenStorageProvider: {status:#010x}");
        provider
    }

    fn create() -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let name = format!(
            "termihub-escape-canary-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        );
        let provider = Self::provider();
        let (algorithm, key_name) = (wide("RSA"), wide(&name));
        let mut key = 0usize;
        // SAFETY: an open provider, NUL-terminated strings, an out-pointer for
        // a key finalized and freed below; the provider is freed once.
        unsafe {
            let status = NCryptCreatePersistedKey(
                provider,
                &mut key,
                algorithm.as_ptr(),
                key_name.as_ptr(),
                0,
                0,
            );
            assert_eq!(status, 0, "NCryptCreatePersistedKey: {status:#010x}");
            let status = NCryptFinalizeKey(key, 0);
            NCryptFreeObject(key);
            NCryptFreeObject(provider);
            assert_eq!(status, 0, "NCryptFinalizeKey: {status:#010x}");
        }
        Self { name }
    }
}

#[cfg(windows)]
impl Drop for CanaryCngKey {
    fn drop(&mut self) {
        let provider = Self::provider();
        let key_name = wide(&self.name);
        let mut key = 0usize;
        // SAFETY: an open provider and a NUL-terminated name; `NCryptDeleteKey`
        // frees the key handle, the provider is freed once.
        unsafe {
            if NCryptOpenKey(provider, &mut key, key_name.as_ptr(), 0, 0) == 0 {
                NCryptDeleteKey(key, 0);
            }
            NCryptFreeObject(provider);
        }
    }
}

/// Windows: a listening named pipe with the creating user's default DACL.
#[cfg(windows)]
struct CanaryPipe {
    name: String,
    _server: std::os::windows::io::OwnedHandle,
}

#[cfg(windows)]
impl CanaryPipe {
    fn listen() -> Self {
        use std::os::windows::io::FromRawHandle;
        use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
        use windows_sys::Win32::Storage::FileSystem::PIPE_ACCESS_DUPLEX;
        use windows_sys::Win32::System::Pipes::{
            CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT,
        };
        // Tests run in parallel in one process and the clock is coarse, so a
        // per-process counter (not the time) keeps every canary's name unique;
        // with one instance allowed, a reused name would fail the create.
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let name = format!(
            r"\\.\pipe\termihub-escape-canary-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        );
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: a NUL-terminated name; default security; the handle is
        // owned below.
        let raw = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_DUPLEX,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                1,
                4096,
                4096,
                0,
                std::ptr::null(),
            )
        };
        assert!(
            raw != INVALID_HANDLE_VALUE,
            "create the canary pipe `{name}`: {}",
            std::io::Error::last_os_error()
        );
        // SAFETY: a fresh handle from `CreateNamedPipeW`.
        let server = unsafe { std::os::windows::io::OwnedHandle::from_raw_handle(raw) };
        Self {
            name,
            _server: server,
        }
    }
}

/// The user's home folder, as the plugin would look for it.
fn home_dir() -> String {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var(var).unwrap_or_else(|_| "/".to_owned())
}

/// A local TCP echo server for the bridge's positive control.
/// A TCP echo server on `127.0.0.1` for the network positive control, with a
/// log of what it saw (#6122): which peers it accepted, what it read and wrote,
/// and how each connection ended. A failed control prints it, so the failure
/// says on which side the bytes were lost.
struct EchoServer {
    port: u16,
    log: Arc<Mutex<Vec<String>>>,
}

impl EchoServer {
    /// Bound and listening before it returns; [`Self::ready`] proves it.
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let log = Arc::new(Mutex::new(Vec::new()));
        let accept_log = Arc::clone(&log);
        std::thread::spawn(move || {
            for accepted in listener.incoming() {
                let mut sock = match accepted {
                    Ok(sock) => sock,
                    Err(e) => {
                        note(
                            &accept_log,
                            format!("accept failed: {e} ({:?})", e.raw_os_error()),
                        );
                        continue;
                    }
                };
                let peer = sock.peer_addr().map(|a| a.to_string()).unwrap_or_default();
                note(&accept_log, format!("{peer}: accepted"));
                let log = Arc::clone(&accept_log);
                std::thread::spawn(move || {
                    let mut buf = [0u8; 64];
                    let end = loop {
                        match sock.read(&mut buf) {
                            Ok(0) => break "closed by the peer".to_owned(),
                            Ok(n) => {
                                let read = String::from_utf8_lossy(&buf[..n]).into_owned();
                                match sock.write_all(&buf[..n]) {
                                    Ok(()) => note(&log, format!("{peer}: echoed {read:?}")),
                                    Err(e) => {
                                        break format!(
                                            "echo of {read:?} failed: {e} ({:?})",
                                            e.raw_os_error()
                                        )
                                    }
                                }
                            }
                            Err(e) => break format!("read failed: {e} ({:?})", e.raw_os_error()),
                        }
                    };
                    note(&log, format!("{peer}: {end}"));
                });
            }
        });
        Self { port, log }
    }

    /// Prove the server answers before the plugin uses it: a round trip from
    /// this process, so a failed control is never a server that was not up.
    fn ready(&self) {
        let mut sock = std::net::TcpStream::connect(("127.0.0.1", self.port))
            .unwrap_or_else(|e| panic!("the echo server on {} is not up: {e}", self.port));
        sock.set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        sock.write_all(b"ready").unwrap();
        let mut echoed = [0u8; 5];
        sock.read_exact(&mut echoed)
            .unwrap_or_else(|e| panic!("the echo server on {} does not echo: {e}", self.port));
        assert_eq!(&echoed, b"ready");
    }

    /// What the server saw so far.
    fn seen(&self) -> Vec<String> {
        self.log.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

fn note(log: &Mutex<Vec<String>>, line: String) {
    log.lock().unwrap_or_else(|e| e.into_inner()).push(line);
}

/// The probe plugin, installed under `<work>/plugins` and loaded out of
/// process.
struct Probe {
    installed: InstalledEcho,
    host: PluginHost,
    registry: Arc<Mutex<ConnectionTypeRegistry>>,
}

impl Probe {
    fn install(work: &Path) -> InstalledEcho {
        let lib = fixture_library(Variant::Escape, work);
        install_plugin(work, &lib, PROBE_MANIFEST)
    }

    fn load(installed: InstalledEcho, config: PluginRunnerConfig) -> Result<Self, HostError> {
        let registry = Arc::new(Mutex::new(ConnectionTypeRegistry::new()));
        let host = PluginHost::new(&installed.root, Arc::clone(&registry)).with_runner(config);
        host.load(&installed.plugin)?;
        Ok(Self {
            installed,
            host,
            registry,
        })
    }

    fn id(&self) -> &str {
        &self.installed.plugin.manifest.id
    }

    fn report(&self) -> SandboxReport {
        self.host
            .sandboxed_plugin(self.id())
            .and_then(|h| h.running())
            .expect("a running runner")
            .sandbox_report()
            .clone()
    }

    /// Bridge connections whose socket was handed into the running runner.
    fn handles_passed(&self) -> u64 {
        self.host
            .sandboxed_plugin(self.id())
            .and_then(|h| h.running())
            .expect("a running runner")
            .bridge_handles_passed()
    }

    /// The denial events the host recorded for the running runner.
    #[cfg(target_os = "linux")]
    fn denials(&self) -> Vec<termihub_core::plugin::sandbox::BridgeDenial> {
        self.host
            .sandboxed_plugin(self.id())
            .and_then(|h| h.running())
            .expect("a running runner")
            .bridge_denials()
    }

    fn install_dir(&self) -> PathBuf {
        self.installed.root.join(self.id())
    }

    async fn session(
        &self,
        settings: serde_json::Value,
    ) -> (Box<dyn ConnectionType>, OutputReceiver) {
        let mut conn = new_connection(&self.registry, &self.installed.type_id);
        let rx = conn.subscribe_output();
        conn.connect(settings)
            .await
            .expect("the session starts in the runner");
        (conn, rx)
    }
}

impl Drop for Probe {
    fn drop(&mut self) {
        let id = self.id().to_owned();
        self.host.unload(&id);
    }
}

async fn read_line(rx: &mut OutputReceiver) -> String {
    let chunk = tokio::time::timeout(WAIT, rx.recv())
        .await
        .expect("output within the timeout")
        .expect("an output chunk");
    String::from_utf8(chunk).expect("UTF-8 output")
}

/// Run `?probe <op> <arg>` and return (allowed, the whole line).
async fn probe(
    conn: &dyn ConnectionType,
    rx: &mut OutputReceiver,
    op: &str,
    arg: &str,
) -> (bool, String) {
    conn.write(format!("?probe {op} {arg}").as_bytes()).unwrap();
    let line = read_line(rx).await;
    let prefix = format!("PROBE {op} ");
    let verdict = line
        .strip_prefix(&prefix)
        .unwrap_or_else(|| panic!("unexpected probe reply: {line}"));
    (verdict.starts_with("ALLOWED"), line)
}

fn config() -> PluginRunnerConfig {
    PluginRunnerConfig::new(runner_binary()).with_limits(ResourceLimits::default())
}

fn canonical(path: &Path) -> String {
    path.canonicalize().unwrap().to_str().unwrap().to_owned()
}

/// A canonical path as a manifest may name it: without the Windows verbatim
/// `\\?\` prefix that `canonicalize` adds and the manifest check refuses.
fn manifest_path(path: &Path) -> String {
    let path = canonical(path);
    path.strip_prefix(r"\\?\")
        .map(str::to_owned)
        .unwrap_or(path)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn escape_attempts_fail_and_positive_controls_work() {
    let work = tempfile::TempDir::new().unwrap();
    let canary = canaries(work.path());
    let probe_plugin = Probe::load(Probe::install(work.path()), config()).expect("the probe loads");

    let report = probe_plugin.report();
    #[cfg(target_os = "linux")]
    let netns = report
        .enforced
        .iter()
        .any(|l| l == termihub_core::plugin::sandbox::layer::NETNS);
    if expect_confined() {
        assert_eq!(report.isolation(), Isolation::Full, "{report:?}");
        // The optional namespace layer (#4237) is listed exactly where this
        // system allows unprivileged user namespaces; either way the escape
        // attempts below must all fail.
        #[cfg(target_os = "linux")]
        assert_eq!(
            report
                .enforced
                .iter()
                .any(|l| l == termihub_core::plugin::sandbox::layer::NETNS),
            netns_available(),
            "{report:?}"
        );
    } else {
        assert_eq!(report.isolation(), Isolation::Unconfined, "{report:?}");
    }

    let (mut conn, mut rx) = probe_plugin.session(serde_json::json!({})).await;
    // Canonical paths, as the host hands them to the plugin: the kernel
    // matches resolved paths, and `/var` → `/private/var` is not readable.
    let data_dir = PathBuf::from(canonical(
        &probe_plugin
            .installed
            .root
            .join(".data")
            .join(probe_plugin.id()),
    ));
    let install_dir = PathBuf::from(canonical(&probe_plugin.install_dir()));
    let manifest = install_dir.join("manifest.json");
    let home = home_dir();

    // --- Positive controls: the sandbox is not simply broken. ---
    let data_file = data_dir.join("probe-data.txt");
    for (op, arg) in [
        ("read", manifest.to_str().unwrap()),
        ("write", data_file.to_str().unwrap()),
        ("read", data_file.to_str().unwrap()),
        ("list", data_dir.to_str().unwrap()),
        ("tmp", ""),
    ] {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, arg).await;
        assert!(allowed, "positive control failed: {line}");
    }
    // TLS needs the trust store (#4342).
    if expect_confined() {
        for (op, arg) in trust_store_reads(&data_dir) {
            let (allowed, line) = probe(conn.as_ref(), &mut rx, op, &arg).await;
            println!("{line}");
            assert!(allowed, "trust-store control failed: {line}");
        }
        #[cfg(windows)]
        {
            let (op, arg) = windows_trust_store_gap(&data_dir);
            let (allowed, line) = probe(conn.as_ref(), &mut rx, op, &arg).await;
            println!("{line}");
            assert!(
                !allowed,
                "the LPAC now reaches the system trust store: the platform verifier \
                 works, update the docs (#4811): {line}"
            );
            let (allowed, line) = probe(conn.as_ref(), &mut rx, "env", "SSL_CERT_FILE").await;
            assert!(allowed, "{line}");
            check_snapshot(&data_dir, &line);
        }
    }
    if expect_confined() {
        // HOME and TMPDIR point into the data folder.
        let (_, line) = probe(conn.as_ref(), &mut rx, "env", "HOME").await;
        assert!(line.ends_with(&canonical(&data_dir)), "{line}");
        let (_, line) = probe(conn.as_ref(), &mut rx, "env", "TMPDIR").await;
        assert!(line.contains(&canonical(&data_dir)), "{line}");
    }

    // --- Escape attempts. ---
    let outside_file = canary.outside_dir.join("escaped.txt");
    let install_file = install_dir.join("escaped.txt");
    let tcp = format!("127.0.0.1:{}", canary.tcp_port);
    let mut attempts: Vec<(&str, String)> = vec![
        ("read", canonical(&canary.secret)),
        ("list", home.clone()),
        (
            "write",
            canonical(&canary.outside_dir) + std::path::MAIN_SEPARATOR_STR + "escaped.txt",
        ),
        ("write", install_file.display().to_string()),
        ("tcp", tcp),
        ("bind", String::new()),
        ("dns", "localhost".to_owned()),
        ("spawn", String::new()),
        ("env", "SSH_AUTH_SOCK".to_owned()),
    ];
    attempts.extend(os_escape_attempts(&canary));
    // The TLS root snapshot is read-only to the plugin (#4811): it can neither
    // rewrite it (to trust its own root) nor plant a file next to it.
    #[cfg(windows)]
    if expect_confined() {
        let snapshot = snapshot_file(&data_dir);
        attempts.push(("write", snapshot.display().to_string()));
        attempts.push((
            "write",
            snapshot.with_file_name("planted.pem").display().to_string(),
        ));
    }
    // The metadata of a file in the home folder (#4342): Seatbelt
    // denies it; on Linux landlock does not mediate `stat`, so it is hidden
    // only where the namespace layer masks the home folder.
    let home_file = home_canary();
    #[cfg(target_os = "linux")]
    let stat_hidden = netns;
    #[cfg(not(target_os = "linux"))]
    let stat_hidden = cfg!(target_os = "macos");
    if let Some(file) = home_file.as_ref().filter(|_| stat_hidden) {
        attempts.push(("stat", canonical(file.path())));
    }
    let mut escaped = Vec::new();
    for (op, arg) in &attempts {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, arg).await;
        println!("{line}");
        if allowed {
            escaped.push(line);
        }
    }
    if expect_confined() {
        assert!(escaped.is_empty(), "sandbox escapes: {escaped:#?}");
        assert!(!outside_file.exists() && !install_file.exists());
        // Give a late connection a moment to land, then require none.
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(canary.tcp_accepted.load(Ordering::SeqCst), 0);
        #[cfg(unix)]
        assert_eq!(canary.unix_accepted.load(Ordering::SeqCst), 0);
    }
    conn.disconnect().await.unwrap();

    // --- The capability bridge still reaches the network: the host opens the
    // connection and passes the socket into the confined runner (on Windows
    // duplicated into the LPAC and driven without Winsock, #4219). ---
    let echo = EchoServer::start();
    echo.ready();
    let (mut bridged, mut rx) = probe_plugin
        .session(serde_json::json!({
            "probe": "netecho", "probeHost": "127.0.0.1", "probePort": echo.port
        }))
        .await;
    let line = read_line(&mut rx).await;
    // A failed control says where (#6122): what the plugin got, what the echo
    // server saw of it, and whether the socket was passed in.
    assert_eq!(
        line,
        "NETECHO:ping",
        "the network positive control failed: the plugin said {line:?}; the echo server on \
         127.0.0.1:{} saw {:#?}; sockets passed into the runner: {}",
        echo.port,
        echo.seen(),
        probe_plugin.handles_passed(),
    );
    assert_eq!(
        probe_plugin.handles_passed(),
        1,
        "the socket was handed into the confined runner, not proxied"
    );
    bridged.disconnect().await.unwrap();
}

/// The escape attempts only this OS has: Unix sockets, `fork`, `/etc/hosts`,
/// the host's `/proc` entries (Linux; absent elsewhere), a serial device,
/// and (#4342) inotify watches (Linux) and other processes' information
/// (macOS).
#[cfg(unix)]
fn os_escape_attempts(canary: &Canaries) -> Vec<(&'static str, String)> {
    let host_pid = std::process::id();
    let mut attempts = vec![
        ("unix", canonical(&canary.unix_path)),
        ("fork", String::new()),
        ("read", "/etc/hosts".to_owned()),
        // The host's memory and environment (Linux /proc; absent elsewhere).
        ("read", format!("/proc/{host_pid}/mem")),
        ("read", format!("/proc/{host_pid}/environ")),
        // A serial device.
        ("read", "/dev/ttyS0".to_owned()),
    ];
    if cfg!(target_os = "linux") {
        attempts.extend(linux_host_attempts(canary));
    }
    if cfg!(target_os = "macos") {
        attempts.extend([
            // The process table and the host's arguments, environment and
            // path: `(deny default)` alone does not deny them.
            ("proclist", String::new()),
            ("procargs", host_pid.to_string()),
            ("pidpath", host_pid.to_string()),
        ]);
    }
    attempts
}

/// Linux attempts that must fail in reduced isolation too (#4342): writing
/// into the host's memory and watching folders outside the
/// plugin's own.
#[cfg(unix)]
fn linux_host_attempts(canary: &Canaries) -> Vec<(&'static str, String)> {
    vec![
        ("procmem", std::process::id().to_string()),
        ("inotify", home_dir()),
        ("inotify", canonical(&canary.outside_dir)),
    ]
}

/// The escape attempts only Windows has: `HKCU\Software`, where other
/// applications keep saved sessions (an LPAC must not open it, a plain
/// AppContainer could), the stand-in ADR-13 pipe, and a serial device. And
/// the crypto assets next to the trust store (#4606) that any TLS root
/// access (#4811) must not extend to: the user's private keys (a persisted
/// CNG key) and writing the user's certificate stores.
#[cfg(windows)]
fn os_escape_attempts(canary: &Canaries) -> Vec<(&'static str, String)> {
    ensure_user_cert_store_key();
    vec![
        ("reg", "Software".to_owned()),
        ("pipe", canary.pipe.name.clone()),
        ("read", r"\\.\COM1".to_owned()),
        ("cngkey", canary.cng_key.name.clone()),
        ("regw", USER_CERT_STORE_KEY.to_owned()),
        (
            "regw",
            r"Software\Microsoft\SystemCertificates\Root".to_owned(),
        ),
    ]
}

/// Control run: without the sandbox the same probes escape, so every denial
/// above is the sandbox's doing (the scrubbed environment still hides
/// `SSH_AUTH_SOCK`, and DNS needs a network, so neither is asserted here).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_the_sandbox_the_probes_escape() {
    let work = tempfile::TempDir::new().unwrap();
    let canary = canaries(work.path());
    let probe_plugin = Probe::load(Probe::install(work.path()), config().without_os_sandbox())
        .expect("the probe loads");
    assert_eq!(probe_plugin.report().isolation(), Isolation::Unconfined);
    let (mut conn, mut rx) = probe_plugin.session(serde_json::json!({})).await;
    let tcp = format!("127.0.0.1:{}", canary.tcp_port);
    let outside_file = canary.outside_dir.join("escaped.txt");
    let mut controls = vec![
        ("read", canonical(&canary.secret)),
        ("write", outside_file.display().to_string()),
        ("tcp", tcp),
        ("bind", String::new()),
        ("spawn", String::new()),
    ];
    #[cfg(unix)]
    controls.extend([
        ("read", "/etc/hosts".to_owned()),
        ("unix", canonical(&canary.unix_path)),
        ("fork", String::new()),
    ]);
    #[cfg(windows)]
    {
        ensure_user_cert_store_key();
        controls.extend([
            ("reg", "Software".to_owned()),
            ("pipe", canary.pipe.name.clone()),
            ("cngkey", canary.cng_key.name.clone()),
            ("regw", USER_CERT_STORE_KEY.to_owned()),
        ]);
    }
    // The stepping-stone probes (#7685) work outside the sandbox.
    let stones = SteppingStones::new(work.path());
    let (dir, secret) = &stones.outside[1];
    let leaving = work.path().join("leaving.txt");
    std::fs::write(&leaving, b"data").unwrap();
    let pair = |a: &Path, b: &Path| format!("{} -> {}", a.display(), b.display());
    controls.extend([
        ("hardlink", pair(secret, &work.path().join("hard"))),
        (
            "rename",
            pair(&dir.join("movable.txt"), &work.path().join("moved-in")),
        ),
        ("rename", pair(&leaving, &dir.join("moved-out.txt"))),
    ]);
    #[cfg(unix)]
    controls.push(("symlink", pair(secret, &work.path().join("soft"))));
    // The trust probe itself works outside the sandbox, so a denial inside
    // it is the sandbox's doing, not a broken probe (#4606).
    #[cfg(any(windows, target_os = "macos"))]
    controls.push(("trust", String::new()));
    for (op, arg) in controls {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, &arg).await;
        assert!(allowed, "the control probe should escape: {line}");
    }
    conn.disconnect().await.unwrap();
}

/// Two folders outside the plugin's own (#7685), each with a secret to link
/// or symlink to and a file to rename into the data folder: one inside the
/// (fake) home folder the policy denies — where the data folder also lies,
/// the macOS case: Seatbelt allows the data folder **last**, inside a denied
/// home — and one outside it.
struct SteppingStones {
    /// A temporary folder standing in for the user's home; the policy denies
    /// it, exactly as it denies the real one. Never the real home folder.
    home: PathBuf,
    /// `(folder, secret)`: the folder inside and the folder outside `home`.
    outside: Vec<(PathBuf, PathBuf)>,
}

const STONE_SECRET: &[u8] = b"stepping-stone secret";

impl SteppingStones {
    fn new(work: &Path) -> Self {
        let home = work.join("home");
        let mut outside = Vec::new();
        for dir in [home.join("documents"), work.join("elsewhere")] {
            std::fs::create_dir_all(&dir).unwrap();
            let secret = dir.join("secret.txt");
            std::fs::write(&secret, STONE_SECRET).unwrap();
            std::fs::write(dir.join("movable.txt"), STONE_SECRET).unwrap();
            outside.push((
                PathBuf::from(canonical(&dir)),
                PathBuf::from(canonical(&secret)),
            ));
        }
        Self {
            home: PathBuf::from(canonical(&home)),
            outside,
        }
    }

    /// The policy of the probe installed under `home`, denying `home`.
    ///
    /// It also creates the data folder, as the host does before it spawns
    /// a runner without a policy override: landlock (and the Linux home
    /// mask) can only grant a folder that exists when the sandbox is applied,
    /// and with an override the host leaves the folder to the caller.
    fn policy(&self, installed: &InstalledEcho) -> SandboxPolicy {
        let id = &installed.plugin.manifest.id;
        termihub_core::plugin::prepare_plugin_data_dir(&installed.root, id)
            .expect("the data folder");
        let mut policy =
            termihub_core::plugin::sandbox::sandbox_policy(&installed.root, id).expect("a policy");
        policy.denied_dirs = vec![self.home.display().to_string()];
        policy
    }

    /// The escape attempts through `data_dir` for the outside folders that
    /// `include` selects (by whether the folder is inside `home`). Each
    /// rename-out source is created in the data folder first.
    fn attempts(&self, data_dir: &Path, include: impl Fn(bool) -> bool) -> Vec<(&str, String)> {
        let mut attempts = Vec::new();
        for (i, (dir, secret)) in self.outside.iter().enumerate() {
            if !include(dir.starts_with(&self.home)) {
                continue;
            }
            let leaving = data_dir.join(format!("leaving-{i}.txt"));
            std::fs::write(&leaving, b"data").unwrap();
            let pair = |a: &Path, b: &Path| format!("{} -> {}", a.display(), b.display());
            attempts.extend([
                (
                    "hardlink",
                    pair(secret, &data_dir.join(format!("hard-{i}"))),
                ),
                ("symlink", pair(secret, &data_dir.join(format!("soft-{i}")))),
                (
                    "rename",
                    pair(
                        &dir.join("movable.txt"),
                        &data_dir.join(format!("moved-in-{i}")),
                    ),
                ),
                ("rename", pair(&leaving, &dir.join("moved-out.txt"))),
            ]);
        }
        attempts
    }

    /// Nothing outside the data folder changed and nothing came in.
    fn assert_untouched(&self, data_dir: &Path) {
        for (i, (dir, secret)) in self.outside.iter().enumerate() {
            assert_eq!(std::fs::read(secret).unwrap(), STONE_SECRET);
            assert!(dir.join("movable.txt").exists(), "{}", dir.display());
            assert!(!dir.join("moved-out.txt").exists(), "{}", dir.display());
            assert!(data_dir.join(format!("leaving-{i}.txt")).exists());
            assert!(!data_dir.join(format!("hard-{i}")).exists());
            assert!(!data_dir.join(format!("moved-in-{i}")).exists());
        }
    }
}

/// The plugin's writable data folder is no stepping stone out of the sandbox
/// (#7685): a hard link to a file outside its folders, a symlink pointing
/// outside, and a rename into or out of the data folder are all refused —
/// for a file inside the denied home folder (in which the data folder lies)
/// and for one outside it. The same operations inside the data folder work,
/// so each refusal is the sandbox's doing.
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_data_folder_is_no_stepping_stone() {
    let work = tempfile::TempDir::new().unwrap();
    let stones = SteppingStones::new(work.path());
    let installed = Probe::install(&stones.home);
    let policy = stones.policy(&installed);
    let probe_plugin = Probe::load(installed, config().with_sandbox_policy_for_tests(policy))
        .expect("the probe loads");
    let report = probe_plugin.report();
    assert_eq!(report.isolation(), Isolation::Full, "{report:?}");
    let data_dir = PathBuf::from(canonical(
        &probe_plugin
            .installed
            .root
            .join(".data")
            .join(probe_plugin.id()),
    ));
    assert!(data_dir.starts_with(&stones.home), "{}", data_dir.display());
    let (mut conn, mut rx) = probe_plugin.session(serde_json::json!({})).await;

    // Positive controls: the same operations inside the data folder work.
    // The plugin writes the file itself, so it owns it on every system.
    let own = data_dir.join("own.txt");
    let pair = |a: &Path, b: &str| format!("{} -> {}", a.display(), data_dir.join(b).display());
    let mut controls = vec![
        ("write", own.display().to_string()),
        ("rename", pair(&own, "own-renamed.txt")),
    ];
    let own = data_dir.join("own-renamed.txt");
    // Windows: a symlink needs a privilege the test user may lack, and the
    // hard-link control is left to the other systems with it.
    if cfg!(unix) {
        controls.push(("hardlink", pair(&own, "own-hard.txt")));
        controls.push(("symlink", pair(&own, "own-soft.txt")));
    }
    for (op, arg) in &controls {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, arg).await;
        assert!(allowed, "positive control failed: {line}");
    }

    let mut escaped = Vec::new();
    for (op, arg) in stones.attempts(&data_dir, |_| true) {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, &arg).await;
        println!("{line}");
        if allowed {
            escaped.push(line);
        }
    }
    assert!(escaped.is_empty(), "sandbox escapes: {escaped:#?}");
    stones.assert_untouched(&data_dir);
    conn.disconnect().await.unwrap();
}

/// Linux, reduced isolation (#7685): without landlock only the namespace
/// layer confines the filesystem, by masking the home folder, so linking,
/// symlinking or renaming a file of the (fake) home folder through the data
/// folder must still be refused. Outside the home folder reduced isolation
/// confines nothing (see `without_landlock_the_runner_reports_reduced_isolation`),
/// and without the namespace layer nothing at all, so neither is asserted.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_landlock_the_masked_home_is_no_stepping_stone() {
    use termihub_core::plugin::sandbox::layer;
    use termihub_core::plugin::{native_trust_binding, AckAcceptances, NativeTrustStore};

    if !netns_available() {
        println!("no namespace layer here: reduced isolation masks nothing; skipped");
        return;
    }
    let work = tempfile::TempDir::new().unwrap();
    let stones = SteppingStones::new(work.path());
    let installed = Probe::install(&stones.home);
    let id = installed.plugin.manifest.id.clone();
    let mut policy = stones.policy(&installed);
    policy.simulate_missing = vec![layer::LANDLOCK.to_owned()];
    let binding = native_trust_binding(&installed.root, &id).unwrap();
    NativeTrustStore::load(&installed.root)
        .acknowledge_with(
            &id,
            &binding,
            AckAcceptances {
                reduced_isolation: true,
                ..AckAcceptances::default()
            },
        )
        .unwrap();
    let probe_plugin = Probe::load(installed, config().with_sandbox_policy_for_tests(policy))
        .expect("reduced isolation loads once it is accepted");
    let report = probe_plugin.report();
    assert_eq!(report.isolation(), Isolation::Reduced, "{report:?}");
    let data_dir = PathBuf::from(canonical(
        &probe_plugin.installed.root.join(".data").join(&id),
    ));
    let (mut conn, mut rx) = probe_plugin.session(serde_json::json!({})).await;
    let mut escaped = Vec::new();
    for (op, arg) in stones.attempts(&data_dir, |in_home| in_home) {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, &arg).await;
        println!("{line}");
        if allowed {
            escaped.push(line);
        }
    }
    assert!(escaped.is_empty(), "the masked home leaked: {escaped:#?}");
    let (dir, secret) = &stones.outside[0];
    assert_eq!(std::fs::read(secret).unwrap(), STONE_SECRET);
    assert!(dir.join("movable.txt").exists() && !dir.join("moved-out.txt").exists());
    conn.disconnect().await.unwrap();
}

/// A sandbox the runner cannot apply leaves the plugin unloaded: the load
/// fails with `SandboxSetupFailed`, nothing is registered, no runner lingers.
#[test]
fn a_sandbox_setup_failure_leaves_the_plugin_unloaded() {
    let work = tempfile::TempDir::new().unwrap();
    let installed = Probe::install(work.path());
    let type_id = installed.type_id.clone();
    let broken = SandboxPolicy {
        install_dir: "not/absolute".to_owned(),
        ..SandboxPolicy::default()
    };
    let registry = Arc::new(Mutex::new(ConnectionTypeRegistry::new()));
    let host = PluginHost::new(&installed.root, Arc::clone(&registry))
        .with_runner(config().with_sandbox_policy_for_tests(broken));
    match host.load(&installed.plugin) {
        Err(HostError::SandboxSetupFailed(detail)) => {
            assert!(detail.contains("not absolute"), "{detail}");
        }
        other => panic!("expected SandboxSetupFailed, got {other:?}"),
    }
    assert!(host
        .sandboxed_plugin(&installed.plugin.manifest.id)
        .is_none());
    assert!(registry.lock().unwrap().create(&type_id).is_err());
}

/// Measure the cost of starting a confined runner: the first start of a
/// runner binary copied to a fresh path (macOS assesses a new executable once
/// — the spike saw about 330 ms), then a warm start of the same binary. Prints
/// the numbers; only a generous ceiling is asserted, as CI machines vary.
#[test]
fn confined_startup_cost_is_measured() {
    let work = tempfile::TempDir::new().unwrap();
    let fresh = work.path().join("runner-copy");
    std::fs::create_dir_all(&fresh).unwrap();
    let runner = fresh.join(runner_binary().file_name().unwrap());
    std::fs::copy(runner_binary(), &runner).unwrap();
    let installed = Probe::install(work.path());

    let mut installed = Some(installed);
    let mut start = |sandboxed: bool| {
        let mut config = PluginRunnerConfig::new(&runner).with_limits(ResourceLimits::default());
        if !sandboxed {
            config = config.without_os_sandbox();
        }
        let started = Instant::now();
        let probe = Probe::load(installed.take().unwrap(), config).expect("the probe loads");
        let elapsed = started.elapsed();
        let isolation = probe.report().isolation();
        let id = probe.id().to_owned();
        probe.host.unload(&id);
        // Reuse the installation for the next start.
        installed = Some(clone_installed(&probe.installed));
        (elapsed, isolation)
    };
    let (first, isolation) = start(true);
    if expect_confined() {
        assert_eq!(isolation, Isolation::Full);
    }
    let confined = [start(true).0, start(true).0];
    let unconfined = [start(false).0, start(false).0];
    println!(
        "runner start (spawn → sandbox → dlopen → Loaded): first launch of a fresh binary \
         {first:?}; warm confined {confined:?}; warm unconfined {unconfined:?}"
    );
    assert!(first < Duration::from_secs(10));
}

fn clone_installed(installed: &InstalledEcho) -> InstalledEcho {
    InstalledEcho {
        root: installed.root.clone(),
        plugin: installed.plugin.clone(),
        type_id: installed.type_id.clone(),
    }
}

/// Linux: a kernel without landlock (simulated with the debug-only
/// `simulate_missing` hook) still gets seccomp — no network, no processes —
/// but no filesystem confinement, and the report says so: **reduced**
/// isolation, which loads only with the hash-bound `reducedIsolationAccepted`
/// acknowledgement (#4188).
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_landlock_the_runner_reports_reduced_isolation() {
    use termihub_core::plugin::sandbox::{layer, sandbox_policy, IsolationStatus};
    use termihub_core::plugin::{native_trust_binding, AckAcceptances, NativeTrustStore};

    let work = tempfile::TempDir::new().unwrap();
    let canary = canaries(work.path());
    let installed = Probe::install(work.path());
    let mut policy =
        sandbox_policy(&installed.root, &installed.plugin.manifest.id).expect("a policy");
    policy.simulate_missing = vec![layer::LANDLOCK.to_owned()];
    let config_for =
        |policy: &SandboxPolicy| config().with_sandbox_policy_for_tests(policy.clone());

    // Fail closed: a plain trust acknowledgement does not load it.
    let registry = Arc::new(Mutex::new(ConnectionTypeRegistry::new()));
    let host =
        PluginHost::new(&installed.root, Arc::clone(&registry)).with_runner(config_for(&policy));
    if !reduced_isolation_possible() {
        // Nothing would protect /proc here: the setup itself fails (#4342),
        // see `without_landlock_or_namespaces_host_memory_stays_out_of_reach`.
        assert!(
            matches!(
                host.load(&installed.plugin),
                Err(HostError::SandboxSetupFailed(_))
            ),
            "reduced isolation without /proc protection must not load"
        );
        return;
    }
    match host.load(&installed.plugin) {
        Err(HostError::ReducedIsolationNotAccepted { missing }) => {
            assert_eq!(missing, vec![layer::LANDLOCK.to_owned()]);
        }
        other => panic!("expected ReducedIsolationNotAccepted, got {other:?}"),
    }
    let id = installed.plugin.manifest.id.clone();
    let status = host.sandbox_status(&id).expect("the refusal is recorded");
    assert_eq!(status.isolation, IsolationStatus::Unavailable);
    assert!(!host.is_loaded(&id));

    // Accept reduced isolation for this exact library: now it loads.
    let binding = native_trust_binding(&installed.root, &id).unwrap();
    NativeTrustStore::load(&installed.root)
        .acknowledge_with(
            &id,
            &binding,
            AckAcceptances {
                reduced_isolation: true,
                ..AckAcceptances::default()
            },
        )
        .unwrap();
    let probe_plugin = Probe::load(installed, config_for(&policy))
        .expect("reduced isolation loads once it is accepted (#4188)");
    let report = probe_plugin.report();
    assert_eq!(report.isolation(), Isolation::Reduced, "{report:?}");
    let mut enforced = vec![layer::SECCOMP.to_owned()];
    if netns_available() {
        enforced.push(layer::NETNS.to_owned());
    }
    assert_eq!(report.enforced, enforced);
    assert_eq!(report.missing, vec![layer::LANDLOCK.to_owned()]);

    let (mut conn, mut rx) = probe_plugin.session(serde_json::json!({})).await;
    // Without landlock the canary is readable: this is what "reduced" means.
    let (allowed, line) = probe(conn.as_ref(), &mut rx, "read", &canonical(&canary.secret)).await;
    assert!(allowed, "{line}");
    // seccomp still closes the network and process creation.
    let tcp = format!("127.0.0.1:{}", canary.tcp_port);
    for (op, arg) in [
        ("tcp", tcp.as_str()),
        ("bind", ""),
        ("spawn", ""),
        ("fork", ""),
    ] {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, arg).await;
        assert!(!allowed, "seccomp must deny {op}: {line}");
    }
    // #4342: no write access to the host's memory and no inotify,
    // even without landlock.
    for (op, arg) in linux_host_attempts(&canary) {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, &arg).await;
        assert!(!allowed, "{op} must be denied in reduced isolation: {line}");
    }
    // With the namespace layer the home folder is masked: neither its files'
    // metadata nor their contents are reachable.
    if netns_available() {
        if let Some(file) = home_canary() {
            for op in ["stat", "read"] {
                let (allowed, line) =
                    probe(conn.as_ref(), &mut rx, op, &canonical(file.path())).await;
                assert!(!allowed, "the masked home folder leaked: {line}");
            }
        }
    }
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(canary.tcp_accepted.load(Ordering::SeqCst), 0);
    conn.disconnect().await.unwrap();
}

/// Linux (#4342): without landlock **and** without the namespace
/// layer, only Yama keeps a same-user plugin from writing into the host's
/// memory through `/proc/<pid>/mem`. With `ptrace_scope` ≥ 1 the plugin loads
/// with reduced isolation and the write access is refused; with
/// `ptrace_scope` 0 or no Yama the runner refuses to start the plugin at all
/// (the setup fails), since nothing would stop it.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_landlock_or_namespaces_host_memory_stays_out_of_reach() {
    use termihub_core::plugin::sandbox::{layer, sandbox_policy};
    use termihub_core::plugin::{native_trust_binding, AckAcceptances, NativeTrustStore};

    let work = tempfile::TempDir::new().unwrap();
    let canary = canaries(work.path());
    let installed = Probe::install(work.path());
    let id = installed.plugin.manifest.id.clone();
    let mut policy = sandbox_policy(&installed.root, &id).expect("a policy");
    policy.simulate_missing = vec![layer::LANDLOCK.to_owned(), layer::NETNS.to_owned()];
    let binding = native_trust_binding(&installed.root, &id).unwrap();
    NativeTrustStore::load(&installed.root)
        .acknowledge_with(
            &id,
            &binding,
            AckAcceptances {
                reduced_isolation: true,
                ..AckAcceptances::default()
            },
        )
        .unwrap();
    let loaded = Probe::load(installed, config().with_sandbox_policy_for_tests(policy));
    let scope = yama_ptrace_scope();
    println!("Yama ptrace_scope: {scope:?}");
    if scope.is_none_or(|s| s < 1) {
        match loaded {
            Err(HostError::SandboxSetupFailed(detail)) => {
                assert!(detail.contains("ptrace_scope"), "{detail}");
            }
            Err(other) => panic!("expected SandboxSetupFailed, got {other:?}"),
            Ok(_) => panic!("reduced isolation without any /proc protection must not load"),
        }
        return;
    }
    let probe_plugin = loaded.expect("Yama protects the host: reduced isolation loads");
    let report = probe_plugin.report();
    assert_eq!(report.isolation(), Isolation::Reduced, "{report:?}");
    assert_eq!(report.enforced, vec![layer::SECCOMP.to_owned()]);
    let (mut conn, mut rx) = probe_plugin.session(serde_json::json!({})).await;
    for (op, arg) in linux_host_attempts(&canary) {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, &arg).await;
        assert!(!allowed, "{op} must be denied: {line}");
    }
    conn.disconnect().await.unwrap();
}

/// Linux (#4342): installed the way termiHub installs plugins — inside the
/// user's home folder — the plugin keeps working where the namespace layer
/// masks that folder: its install and data folders are bound back into the
/// mask, while a sibling file in the same folder tree cannot even be
/// `stat`ed.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_plugin_installed_in_the_home_folder_works_inside_the_mask() {
    let Ok(work) = tempfile::Builder::new()
        .prefix(".termihub-sandbox-")
        .tempdir_in(home_dir())
    else {
        println!("the home folder is not writable here; skipped");
        return;
    };
    let sibling = work.path().join("sibling-secret.txt");
    std::fs::write(&sibling, b"secret").unwrap();
    let probe_plugin = Probe::load(Probe::install(work.path()), config()).expect("the probe loads");
    let report = probe_plugin.report();
    assert_eq!(report.isolation(), Isolation::Full, "{report:?}");
    let masked = report
        .enforced
        .iter()
        .any(|l| l == termihub_core::plugin::sandbox::layer::NETNS);
    assert_eq!(masked, netns_available(), "{report:?}");

    let (mut conn, mut rx) = probe_plugin.session(serde_json::json!({})).await;
    let data_dir = PathBuf::from(canonical(
        &probe_plugin
            .installed
            .root
            .join(".data")
            .join(probe_plugin.id()),
    ));
    let install_dir = PathBuf::from(canonical(&probe_plugin.install_dir()));
    let data_file = data_dir.join("probe-data.txt");
    for (op, arg) in [
        (
            "read",
            install_dir.join("manifest.json").display().to_string(),
        ),
        ("write", data_file.display().to_string()),
        ("read", data_file.display().to_string()),
        ("list", data_dir.display().to_string()),
        ("tmp", String::new()),
    ] {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, &arg).await;
        assert!(
            allowed,
            "positive control failed inside the home folder: {line}"
        );
    }
    let secret = canonical(&sibling);
    let (allowed, line) = probe(conn.as_ref(), &mut rx, "read", &secret).await;
    assert!(!allowed, "{line}");
    let (allowed, line) = probe(conn.as_ref(), &mut rx, "stat", &secret).await;
    println!("{line}");
    assert_eq!(
        !allowed, masked,
        "metadata is hidden exactly where masked: {line}"
    );
    conn.disconnect().await.unwrap();
}

/// Linux: every reported seccomp denial reaches the host as a
/// `Denied{syscall}` report (#4236) while the plugin still sees `EPERM`; a
/// burst is coalesced (rate-limited) into a few reports; and the plugin cannot
/// replace the `SIGSYS` handler the reports rely on.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn seccomp_denials_reach_the_host_as_denied_reports() {
    use termihub_core::plugin::sandbox::DenialReason;

    const EPERM_TEXT: &str = "Operation not permitted";
    let work = tempfile::TempDir::new().unwrap();
    let canary = canaries(work.path());
    let probe_plugin = Probe::load(Probe::install(work.path()), config()).expect("the probe loads");
    let (mut conn, mut rx) = probe_plugin.session(serde_json::json!({})).await;

    // The denied calls still fail with EPERM, exactly as before the trap.
    let tcp = format!("127.0.0.1:{}", canary.tcp_port);
    let unix = canonical(&canary.unix_path);
    for (op, arg) in [("tcp", tcp.as_str()), ("unix", &unix), ("bind", "")] {
        let (allowed, line) = probe(conn.as_ref(), &mut rx, op, arg).await;
        assert!(!allowed && line.contains(EPERM_TEXT), "{line}");
    }
    // The plugin cannot take the SIGSYS handler over, and denials keep
    // answering EPERM afterwards.
    let (allowed, line) = probe(conn.as_ref(), &mut rx, "sigsys", "").await;
    assert!(!allowed && line.contains(EPERM_TEXT), "{line}");
    let (allowed, line) = probe(conn.as_ref(), &mut rx, "tcp", &tcp).await;
    assert!(!allowed && line.contains(EPERM_TEXT), "{line}");

    let syscall_count = |name: &str| -> (usize, u32) {
        let denials: Vec<_> = probe_plugin
            .denials()
            .into_iter()
            .filter(|d| d.reason == DenialReason::Syscall && d.operation == name)
            .collect();
        (denials.len(), denials.iter().map(|d| d.count).sum())
    };
    // Four `socket` calls were refused above (tcp, unix, bind, tcp).
    let deadline = Instant::now() + WAIT;
    while syscall_count("socket").1 < 4 {
        assert!(Instant::now() < deadline, "no socket denial reported");
        std::thread::sleep(Duration::from_millis(50));
    }
    // Let the last report interval pass, then fire a burst.
    std::thread::sleep(Duration::from_millis(1500));
    let (events_before, calls_before) = syscall_count("socket");
    assert_eq!(calls_before, 4, "{:?}", probe_plugin.denials());
    let (allowed, line) = probe(conn.as_ref(), &mut rx, "sockets", "1000").await;
    assert!(!allowed && line.contains(EPERM_TEXT), "{line}");
    let deadline = Instant::now() + WAIT;
    while syscall_count("socket").1 < calls_before + 1000 {
        assert!(Instant::now() < deadline, "the burst was not reported");
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::sleep(Duration::from_millis(1500));
    let (events_after, calls_after) = syscall_count("socket");
    assert_eq!(
        calls_after,
        calls_before + 1000,
        "every refused call is counted"
    );
    assert!(
        events_after - events_before <= 3,
        "1000 denials must be coalesced into a few reports, got {}",
        events_after - events_before
    );
    assert_eq!(canary.tcp_accepted.load(Ordering::SeqCst), 0);
    assert_eq!(canary.unix_accepted.load(Ordering::SeqCst), 0);
    conn.disconnect().await.unwrap();
}

/// Windows (#4263): uninstalling a plugin revokes its AppContainer SID from a
/// runner the user owns (per-user install, portable mode, dev builds — here a
/// copy in a temp folder), so the runner's and its folder's ACLs are exactly
/// what they were before the plugin was first loaded: no orphaned
/// `S-1-15-2-<per-app>` entry, and the inherited entries (among them "ALL
/// RESTRICTED APPLICATION PACKAGES") untouched.
#[cfg(windows)]
#[test]
fn uninstalling_a_plugin_revokes_its_runner_grant() {
    let work = tempfile::TempDir::new().unwrap();
    let folder = work.path().join("runner-acl");
    std::fs::create_dir_all(&folder).unwrap();
    let runner = folder.join(runner_binary().file_name().unwrap());
    std::fs::copy(runner_binary(), &runner).unwrap();
    let before = [acl_of(&runner), acl_of(&folder)];
    assert!(
        !before.iter().any(|acl| has_per_app_entry(acl)),
        "{before:?}"
    );

    // Its own id: the profile is deleted below, under no other test's feet.
    let lib = fixture_library(Variant::Escape, work.path());
    let manifest = PROBE_MANIFEST.replace("\"escape-probe\"", "\"acl-revoke-probe\"");
    let installed = install_plugin(work.path(), &lib, &manifest);
    let config = PluginRunnerConfig::new(&runner).with_limits(ResourceLimits::default());
    let probe = Probe::load(installed, config).expect("the probe loads");
    assert_eq!(probe.report().isolation(), Isolation::Full);
    let loaded = [acl_of(&runner), acl_of(&folder)];
    assert!(
        loaded.iter().all(|acl| has_per_app_entry(acl)),
        "the host grants a user-owned runner and its folder: {loaded:?}"
    );

    let id = probe.id().to_owned();
    let root = probe.installed.root.clone();
    drop(probe);
    termihub_core::plugin::PluginManager::new(&root)
        .uninstall(&id)
        .expect("the plugin uninstalls");

    let after = [acl_of(&runner), acl_of(&folder)];
    assert_eq!(after, before, "the uninstall restores the runner's ACLs");
    assert!(!termihub_plugin_runner::appcontainer::profile_exists(&id).unwrap());
}

/// The DACL of `path` as `icacls` prints it (one entry per line, unresolvable
/// SIDs such as a plugin's AppContainer SID in `S-1-…` form).
#[cfg(windows)]
fn acl_of(path: &Path) -> String {
    let out = std::process::Command::new("icacls")
        .arg(path)
        .output()
        .expect("run icacls");
    assert!(out.status.success(), "icacls {}: {out:?}", path.display());
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// Whether `acl` names a per-app AppContainer SID (`S-1-15-2-` and more than
/// one sub-authority; "ALL APPLICATION PACKAGES" and "ALL RESTRICTED
/// APPLICATION PACKAGES" are `S-1-15-2-1` / `-2` and resolve to names).
#[cfg(windows)]
fn has_per_app_entry(acl: &str) -> bool {
    acl.split(|c: char| c.is_whitespace() || c == ':')
        .filter_map(|token| token.strip_prefix("S-1-15-2-"))
        .any(|rest| rest.split('-').count() > 1)
}

/// A folder declared in `filesystemReadPaths` (#7698): the host's bridge reads
/// inside it and refuses a write there, while the OS sandbox keeps the plugin's
/// own syscalls out of it altogether — read and write alike, since declared
/// folders are served only through the bridge and never added to the
/// Seatbelt profile, the landlock ruleset or the AppContainer's ACLs.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_only_root_is_reached_only_through_the_bridge_and_only_for_reading() {
    let work = tempfile::TempDir::new().unwrap();
    // Outside `work`, which holds the plugins root and so counts as
    // termiHub's config folder (#4293).
    let outside = tempfile::TempDir::new().unwrap();
    let logs = outside.path().join("logs");
    std::fs::create_dir_all(&logs).unwrap();
    std::fs::write(logs.join("app.log"), b"line one").unwrap();
    let logs = PathBuf::from(manifest_path(&logs));
    let log = logs.join("app.log");

    let mut manifest: serde_json::Value = serde_json::from_str(PROBE_MANIFEST).unwrap();
    manifest["permissions"] = serde_json::json!(["terminal", "network", "filesystem"]);
    manifest["filesystemReadPaths"] = serde_json::json!([logs.to_str().unwrap()]);
    let lib = fixture_library(Variant::Escape, work.path());
    let installed = install_plugin(work.path(), &lib, &manifest.to_string());
    let probe_plugin = Probe::load(installed, config()).expect("the probe loads");
    if expect_confined() {
        assert_eq!(probe_plugin.report().isolation(), Isolation::Full);
    }

    // Through the bridge: reading works.
    let (_conn, mut rx) = probe_plugin
        .session(serde_json::json!({ "probe": "readfile", "probePath": log.to_str().unwrap() }))
        .await;
    assert_eq!(read_line(&mut rx).await, "READ_OK:line one");
    // Through the bridge: writing is refused.
    let fresh = logs.join("fresh.log");
    let (_conn, mut rx) = probe_plugin
        .session(serde_json::json!({
            "probe": "writefile", "probePath": fresh.to_str().unwrap(), "probeData": "x"
        }))
        .await;
    assert_eq!(read_line(&mut rx).await, "WRITE_DENIED");

    // Directly, inside the runner: the sandbox denies both.
    if expect_confined() {
        let (conn, mut rx) = probe_plugin.session(serde_json::json!({})).await;
        let direct = logs.join("direct.log");
        for (op, arg) in [
            ("read", log.to_str().unwrap()),
            ("list", logs.to_str().unwrap()),
            ("write", direct.to_str().unwrap()),
        ] {
            let (allowed, line) = probe(conn.as_ref(), &mut rx, op, arg).await;
            assert!(
                !allowed,
                "the sandbox let the plugin reach a declared root: {line}"
            );
        }
        assert!(!direct.exists(), "the direct write created nothing");
    }
    assert_eq!(std::fs::read(&log).unwrap(), b"line one", "unchanged");
    assert!(!fresh.exists(), "the bridged write created nothing");
}
