//! The **host-mediated capability bridge** (#2018).
//!
//! A native plugin backend runs as a dynamic library *inside the host process*,
//! so the host cannot intercept a plugin's own syscalls. The permission
//! primitives from the security layer (`PermissionSet`, `FilesystemScope`) are
//! therefore only enforceable at the surfaces the host itself mediates. This
//! module defines one such surface: a [`PluginHostBridge`] the host passes into
//! `plugin_create_backend`, through which a **cooperating** plugin performs
//! network and filesystem access *by asking the host to do it*. The host runs the
//! operation only after checking the plugin's declared permissions, so
//! `network`/`filesystem` are enforced **at runtime**, not merely declared at
//! load.
//!
//! ```text
//!   plugin                         host (owns the PermissionSet)
//!   ------                         -----------------------------
//!   bridge.open_connection(h,p) ─▶ require(Network)?  ─ no ─▶ PermissionDenied
//!                                        │ yes
//!                                        ▼
//!                                  TcpStream::connect ─▶ mediated PluginTcpStream
//!
//!   bridge.read_file(path)      ─▶ FilesystemScope::check(path)? ─ no ─▶ PermissionDenied
//!                                        │ yes
//!                                        ▼
//!                                  std::fs::read ─▶ owned bytes
//!
//!   bridge.write_file(p,d,mode) ─▶ FilesystemScope::check(p)?    ─ no ─▶ PermissionDenied
//!                                        │ yes
//!                                        ▼
//!                                  OpenOptions(mode) + write_all
//!
//!   bridge.stat(path)           ─▶ FilesystemScope::check(path)? ─ no ─▶ PermissionDenied
//!   bridge.list_dir(path)       ─▶ FilesystemScope::check(path)? ─ no ─▶ PermissionDenied
//! ```
//!
//! Every filesystem operation — read, write, append, create, stat, list —
//! resolves its path through the same [`FilesystemScope::check`] guard, so a
//! plugin can only touch paths inside its declared roots (out-of-scope and `..`
//! traversal are rejected before the host performs any I/O).
//!
//! [`FilesystemScope::check`]: https://docs.rs/termihub-core
//!
//! # What this does and does not enforce
//!
//! This bridge mediates the operations a plugin routes *through it*: for those,
//! the host is the one that opens the socket / reads the file, and it refuses
//! when the permission or path-scope check fails. It is **not** an OS sandbox — a
//! malicious plugin could still call `std::net::TcpStream::connect` or
//! `std::fs::read` directly and bypass the bridge entirely; stopping that needs
//! OS-level process isolation termiHub does not have (documented as future work
//! in the security module). The bridge realises concept §13's "the host can deny
//! network access even if requested" for the cooperative path, which is the
//! enforceable slice today.
//!
//! # ABI shape
//!
//! Like [`crate::output::PluginOutputSender`], everything here is an opaque
//! context pointer plus `#[repr(C)]` `extern "C"` function pointers — no `String`,
//! `dyn Trait`, or allocator crosses the boundary. The host builds the bridge (its
//! context owns the granted permission set) and hands it to the plugin by value;
//! the plugin owns it thereafter and drops it, running the host-provided
//! destructor.

use core::ffi::c_void;
use std::io::{Read, Write};

use crate::error::{PluginError, PluginStatus};
use crate::ffi::{FfiByteSlice, FfiOwnedBytes, FfiStr};

/// Signature of the host callback that opens a network connection on the plugin's
/// behalf. The host enforces the `network` permission before connecting; on
/// success it writes a mediated [`PluginTcpStream`] into `out_stream`.
pub type PluginOpenConnectionFn = unsafe extern "C" fn(
    ctx: *mut c_void,
    host: FfiStr,
    port: u16,
    out_stream: *mut PluginTcpStream,
) -> PluginStatus;

/// Signature of the host callback that reads a file on the plugin's behalf. The
/// host resolves and authorizes `path` against the plugin's declared filesystem
/// scope before reading; on success it writes the file's contents into
/// `out_bytes`.
pub type PluginReadFileFn = unsafe extern "C" fn(
    ctx: *mut c_void,
    path: FfiStr,
    out_bytes: *mut FfiOwnedBytes,
) -> PluginStatus;

/// How a mediated filesystem write should open its target file.
///
/// A `#[repr(i32)]` field-less enum so it is FFI-safe and stable across the ABI.
/// Every variant is confined to the plugin's declared scope by the host before
/// any file is opened.
#[repr(i32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PluginWriteMode {
    /// Create the file if absent, **truncate** it if present, then write.
    Truncate = 0,
    /// Create the file if absent, **append** to it if present.
    Append = 1,
    /// **Create a new** file, failing with an I/O error if it already exists.
    CreateNew = 2,
}

/// Signature of the host callback that writes a file on the plugin's behalf. The
/// host resolves and authorizes `path` against the plugin's declared filesystem
/// scope, then opens it per `mode` and writes `data`.
pub type PluginWriteFileFn = unsafe extern "C" fn(
    ctx: *mut c_void,
    path: FfiStr,
    data: FfiByteSlice,
    mode: PluginWriteMode,
) -> PluginStatus;

/// FFI-safe filesystem metadata returned by a mediated [`stat`](PluginHostBridge::stat).
///
/// `#[repr(C)]` with only FFI-safe scalar fields. When `exists` is `false` the
/// other fields are meaningless (`is_dir == false`, `len == 0`).
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PluginFileMetadata {
    /// Whether anything exists at the (in-scope) path.
    pub exists: bool,
    /// Whether the path is a directory. Only meaningful when `exists`.
    pub is_dir: bool,
    /// File size in bytes. `0` for directories and non-existent paths.
    pub len: u64,
}

impl PluginFileMetadata {
    /// The "nothing here" metadata for an in-scope path that does not exist.
    #[must_use]
    pub fn absent() -> Self {
        Self {
            exists: false,
            is_dir: false,
            len: 0,
        }
    }
}

/// Signature of the host callback that stats a path on the plugin's behalf. The
/// host authorizes `path` against the plugin's declared scope, then writes the
/// resolved [`PluginFileMetadata`] into `out_meta`. An in-scope but non-existent
/// path is **not** an error: it yields [`PluginFileMetadata::absent`].
pub type PluginStatPathFn = unsafe extern "C" fn(
    ctx: *mut c_void,
    path: FfiStr,
    out_meta: *mut PluginFileMetadata,
) -> PluginStatus;

/// Signature of the host callback that lists a directory on the plugin's behalf.
/// The host authorizes `path` against the plugin's declared scope, then writes
/// the directory's entry names into `out_entries` as owned bytes using a
/// length-prefixed framing (a `u32_le` count, then each name as a `u32_le`
/// length followed by its lossy-UTF-8 bytes). This is unambiguous for names
/// containing any byte, including newlines (CORE-035); decode it with
/// [`PluginHostBridge::list_dir`], which is the symmetric reader.
pub type PluginListDirFn = unsafe extern "C" fn(
    ctx: *mut c_void,
    path: FfiStr,
    out_entries: *mut FfiOwnedBytes,
) -> PluginStatus;

/// Signature of the destructor for the host-provided bridge context.
pub type PluginBridgeDestroyFn = unsafe extern "C" fn(ctx: *mut c_void);

/// Stable `#[repr(C)]` table of the host's capability-bridge callbacks.
///
/// **Host-owned** (normally a `'static` in the host) and reached through the
/// bridge's [`vtable`](PluginHostBridge) pointer, so it is the growth point for
/// host capabilities: an ABI **minor** may append a new callback at the end,
/// and a plugin built against an older minor simply never reads past the prefix
/// it was compiled with. A plugin built against the newer minor only reaches the
/// new entry on a host of at least that minor, because the load gate refuses a
/// plugin whose minor exceeds the host's. Existing entries are never reordered,
/// removed or retyped within a major (see [`crate::version`]).
#[repr(C)]
pub struct PluginHostBridgeVTable {
    /// Open a TCP connection (`network` permission). See [`PluginOpenConnectionFn`].
    pub open_connection: PluginOpenConnectionFn,
    /// Read a file (`filesystem` scope). See [`PluginReadFileFn`].
    pub read_file: PluginReadFileFn,
    /// Write / append / create a file (`filesystem` scope). See [`PluginWriteFileFn`].
    pub write_file: PluginWriteFileFn,
    /// Stat a path (`filesystem` scope). See [`PluginStatPathFn`].
    pub stat_path: PluginStatPathFn,
    /// List a directory (`filesystem` scope). See [`PluginListDirFn`].
    pub list_dir: PluginListDirFn,
    // Append-only (ABI 1.x): new host capabilities go here, at the end.
}

/// FFI-safe handle to the host's capability bridge.
///
/// Constructed by the host (its `ctx` owns the session's granted permission set),
/// passed **by value** into `plugin_create_backend`, then owned by the plugin's
/// backend. A plugin calls [`open_connection`](PluginHostBridge::open_connection)
/// and [`read_file`](PluginHostBridge::read_file) on it; both route through the
/// host's permission checks. Dropping the bridge runs the host-provided
/// `destroy`, releasing the context.
///
/// Because it is passed by value its own layout is **frozen for ABI 1.x**; new
/// host capabilities are appended to the pointed-to [`PluginHostBridgeVTable`]
/// instead.
#[repr(C)]
pub struct PluginHostBridge {
    ctx: *mut c_void,
    vtable: *const PluginHostBridgeVTable,
    destroy: Option<PluginBridgeDestroyFn>,
}

// SAFETY: the bridge uniquely owns `ctx`; the host guarantees (by constructing it
// from a `Send + Sync` permission set and thread-safe operations) that invoking
// the callbacks from the plugin's threads is sound. Backends run off the UI
// thread and may be driven from several threads, so this must be `Send + Sync`.
unsafe impl Send for PluginHostBridge {}
unsafe impl Sync for PluginHostBridge {}

impl PluginHostBridge {
    /// Assemble a bridge from raw FFI parts.
    ///
    /// For the host loader (and tests wiring a bridge directly). Most host code
    /// builds the bridge through the higher-level constructor in
    /// `termihub_core::plugin` that binds it to a session's `PermissionSet`.
    ///
    /// # Safety
    ///
    /// * Every callback in `vtable`, and `destroy` (if any), must be safe to call
    ///   with `ctx`.
    /// * `ctx` must remain valid until `destroy` is invoked; ownership of it is
    ///   transferred to the returned bridge.
    #[must_use]
    pub unsafe fn from_raw(
        ctx: *mut c_void,
        vtable: &'static PluginHostBridgeVTable,
        destroy: Option<PluginBridgeDestroyFn>,
    ) -> Self {
        Self {
            ctx,
            vtable,
            destroy,
        }
    }

    fn vtable(&self) -> &PluginHostBridgeVTable {
        // SAFETY: `vtable` came from a `&'static` in `from_raw` and is never
        // mutated, so it is valid for the bridge's whole lifetime.
        unsafe { &*self.vtable }
    }

    /// Ask the host to open a TCP connection to `host:port`.
    ///
    /// The host refuses with [`PluginError::PermissionDenied`] unless the plugin
    /// holds the `network` permission, and with
    /// [`PluginError::ResourceLimit`] when the session is already at its
    /// concurrent-connection ceiling (#2030) — distinct so the plugin can back off
    /// and retry the latter. Otherwise it connects and returns a mediated
    /// [`HostTcpStream`] the plugin can read from and write to.
    pub fn open_connection(&self, host: &str, port: u16) -> Result<HostTcpStream, PluginError> {
        let mut stream = PluginTcpStream::null();
        // SAFETY: `ctx`/`open_connection` were validated at construction; `host`
        // outlives the call; `&mut stream` is a valid out-parameter the host fills
        // in on `Ok`.
        let status = unsafe {
            (self.vtable().open_connection)(self.ctx, FfiStr::new(host), port, &mut stream)
        };
        status.into_result()?;
        // SAFETY: on `Ok` the host wrote a live, host-owned stream handle whose
        // ownership now transfers to the wrapper.
        Ok(unsafe { HostTcpStream::from_raw(stream) })
    }

    /// Ask the host to read the file at `path`.
    ///
    /// The host refuses with [`PluginError::PermissionDenied`] unless the plugin
    /// holds the `filesystem` permission *and* `path` resolves inside its declared
    /// scope; otherwise it returns the file's contents.
    pub fn read_file(&self, path: &str) -> Result<Vec<u8>, PluginError> {
        let mut bytes = FfiOwnedBytes::empty();
        // SAFETY: `ctx`/`read_file` were validated at construction; `path` outlives
        // the call; `&mut bytes` is a valid out-parameter the host fills in on `Ok`.
        let status = unsafe { (self.vtable().read_file)(self.ctx, FfiStr::new(path), &mut bytes) };
        status.into_result()?;
        Ok(bytes.into_vec())
    }

    /// Ask the host to write `data` to the file at `path`, opening it per `mode`.
    ///
    /// The host refuses with [`PluginError::PermissionDenied`] unless the plugin
    /// holds the `filesystem` permission *and* `path` resolves inside its declared
    /// scope. Prefer the [`write_new`](Self::write_new), [`overwrite`](Self::overwrite)
    /// and [`append`](Self::append) convenience wrappers.
    pub fn write_file(
        &self,
        path: &str,
        data: &[u8],
        mode: PluginWriteMode,
    ) -> Result<(), PluginError> {
        // SAFETY: `ctx`/`write_file` were validated at construction; `path` and
        // `data` outlive the call.
        let status = unsafe {
            (self.vtable().write_file)(
                self.ctx,
                FfiStr::new(path),
                FfiByteSlice::from_slice(data),
                mode,
            )
        };
        status.into_result()
    }

    /// Create-or-truncate the file at `path` and write `data`
    /// ([`PluginWriteMode::Truncate`]).
    pub fn overwrite(&self, path: &str, data: &[u8]) -> Result<(), PluginError> {
        self.write_file(path, data, PluginWriteMode::Truncate)
    }

    /// Append `data` to the file at `path`, creating it if absent
    /// ([`PluginWriteMode::Append`]).
    pub fn append(&self, path: &str, data: &[u8]) -> Result<(), PluginError> {
        self.write_file(path, data, PluginWriteMode::Append)
    }

    /// Create a **new** file at `path` and write `data`, failing if it already
    /// exists ([`PluginWriteMode::CreateNew`]).
    pub fn write_new(&self, path: &str, data: &[u8]) -> Result<(), PluginError> {
        self.write_file(path, data, PluginWriteMode::CreateNew)
    }

    /// Ask the host for filesystem metadata about `path`.
    ///
    /// The host refuses with [`PluginError::PermissionDenied`] unless `path`
    /// resolves inside the plugin's declared scope. An in-scope path that does
    /// not exist is reported as [`PluginFileMetadata::absent`], not an error.
    pub fn stat(&self, path: &str) -> Result<PluginFileMetadata, PluginError> {
        let mut meta = PluginFileMetadata::absent();
        // SAFETY: `ctx`/`stat_path` were validated at construction; `path` outlives
        // the call; `&mut meta` is a valid out-parameter the host fills in on `Ok`.
        let status = unsafe { (self.vtable().stat_path)(self.ctx, FfiStr::new(path), &mut meta) };
        status.into_result()?;
        Ok(meta)
    }

    /// Ask the host to list the directory at `path`, returning its entry names.
    ///
    /// The host refuses with [`PluginError::PermissionDenied`] unless `path`
    /// resolves inside the plugin's declared scope. Entry names are the final
    /// path component only, in the host's directory order.
    ///
    /// The host frames the entries with an unambiguous length-prefixed encoding
    /// (a `u32_le` count, then each name as a `u32_le` length followed by its
    /// bytes) so a name that legally contains a newline is returned as a single
    /// entry rather than being split (CORE-035). A truncated or malformed buffer
    /// is decoded defensively — it yields the entries that parse cleanly and
    /// stops, never panicking.
    pub fn list_dir(&self, path: &str) -> Result<Vec<String>, PluginError> {
        let mut entries = FfiOwnedBytes::empty();
        // SAFETY: `ctx`/`list_dir` were validated at construction; `path` outlives
        // the call; `&mut entries` is a valid out-parameter the host fills in on `Ok`.
        let status = unsafe { (self.vtable().list_dir)(self.ctx, FfiStr::new(path), &mut entries) };
        status.into_result()?;
        Ok(decode_dir_entries(&entries.into_vec()))
    }
}

/// Decode the length-prefixed directory listing produced by the host's
/// `list_dir` callback (see [`PluginHostBridge::list_dir`]).
///
/// The framing is a `u32_le` count followed by, for each entry, a `u32_le` byte
/// length and that many raw bytes (decoded as lossy UTF-8). Decoding is
/// defensive: a short or malformed buffer stops at the first entry that does not
/// fit rather than panicking, so a misbehaving host cannot crash the plugin.
fn decode_dir_entries(raw: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let Some((count, mut rest)) = split_u32(raw) else {
        return out;
    };
    for _ in 0..count {
        let Some((len, tail)) = split_u32(rest) else {
            break;
        };
        let len = len as usize;
        if tail.len() < len {
            break;
        }
        let (name, tail) = tail.split_at(len);
        out.push(String::from_utf8_lossy(name).into_owned());
        rest = tail;
    }
    out
}

/// Split a little-endian `u32` off the front of `bytes`, returning the value and
/// the remainder, or `None` if fewer than four bytes remain.
fn split_u32(bytes: &[u8]) -> Option<(u32, &[u8])> {
    if bytes.len() < 4 {
        return None;
    }
    let (head, tail) = bytes.split_at(4);
    let arr: [u8; 4] = head.try_into().ok()?;
    Some((u32::from_le_bytes(arr), tail))
}

impl Drop for PluginHostBridge {
    fn drop(&mut self) {
        if let Some(destroy) = self.destroy.take() {
            // SAFETY: called once (guarded by taking `destroy`) with the `ctx` this
            // bridge has owned since construction.
            unsafe { destroy(self.ctx) };
        }
    }
}

/// Stable `#[repr(C)]` vtable of a host-mediated TCP stream.
///
/// The host owns the real socket (behind the opaque `state`); the plugin drives
/// it through these `extern "C"` pointers, so no OS handle crosses the ABI.
#[repr(C)]
pub struct PluginTcpStreamVTable {
    /// Read up to `len` bytes into `buf`, writing the count read into `out_read`
    /// (0 at end-of-stream).
    pub read: unsafe extern "C" fn(
        state: *mut c_void,
        buf: *mut u8,
        len: usize,
        out_read: *mut usize,
    ) -> PluginStatus,
    /// Write `data`, writing the count written into `out_written`.
    pub write: unsafe extern "C" fn(
        state: *mut c_void,
        data: FfiByteSlice,
        out_written: *mut usize,
    ) -> PluginStatus,
    /// Drop the stream and free its `state`. Called exactly once.
    pub destroy: unsafe extern "C" fn(state: *mut c_void),
    // Append-only (ABI 1.x): host-owned, so later minors may add entries here.
}

/// FFI-safe handle to a host-mediated TCP stream: an opaque host-owned `state`
/// plus a pointer to its vtable. A null `state`/`vtable` denotes "no stream".
#[repr(C)]
pub struct PluginTcpStream {
    /// Opaque host-owned stream state; only the host may interpret it.
    pub state: *mut c_void,
    /// Pointer to the vtable implementing this stream's behavior.
    pub vtable: *const PluginTcpStreamVTable,
}

impl PluginTcpStream {
    /// The "no stream" sentinel the plugin passes as the out-parameter.
    #[must_use]
    pub fn null() -> Self {
        Self {
            state: std::ptr::null_mut(),
            vtable: std::ptr::null(),
        }
    }

    /// Wrap a host-owned [`std::net::TcpStream`] into the FFI-safe handle.
    ///
    /// Host-side constructor: the returned handle owns the stream and frees it
    /// when the plugin drops its [`HostTcpStream`] wrapper (via the vtable's
    /// `destroy`).
    #[must_use]
    pub fn from_std(stream: std::net::TcpStream) -> Self {
        Self::from_mediated(MediatedTcpStream {
            stream,
            _guard: None,
        })
    }

    /// Wrap a host-owned [`std::net::TcpStream`] together with a host-side drop
    /// `guard` that runs when the plugin drops the stream.
    ///
    /// The guard lets the host release a per-session resource the connection
    /// reserved — a concurrent-connection slot in the session's connection policy
    /// (#2028), say — the moment the mediated stream is closed. Like the stream
    /// itself, the guard is opaque host state behind the handle's `state` pointer:
    /// it never crosses the FFI boundary.
    #[must_use]
    pub fn from_std_guarded(stream: std::net::TcpStream, guard: StreamDropGuard) -> Self {
        Self::from_mediated(MediatedTcpStream {
            stream,
            _guard: Some(guard),
        })
    }

    /// Box the host-owned [`MediatedTcpStream`] state behind the shared vtable.
    fn from_mediated(state: MediatedTcpStream) -> Self {
        Self {
            state: Box::into_raw(Box::new(state)).cast::<c_void>(),
            vtable: &TCP_STREAM_VTABLE,
        }
    }
}

/// A host-side drop guard carried by a mediated [`PluginTcpStream`].
///
/// It runs (host-side) when the plugin drops the stream, so the host can release
/// whatever per-session resource the connection reserved — for example a
/// concurrent-connection slot in the session's connection policy (#2028). It is
/// **opaque host state**: it lives behind the stream's `state` pointer and is
/// never handed across the FFI boundary, so `dyn Send` here does not weaken the
/// ABI's "no trait objects cross the boundary" guarantee.
pub type StreamDropGuard = Box<dyn Send>;

/// Host-owned state behind a mediated [`PluginTcpStream`]: the real socket plus an
/// optional [`StreamDropGuard`].
///
/// Declaration order matters: `stream` is dropped **before** `_guard`, so the
/// socket is closed before the guard releases the session resource it accounts
/// for.
struct MediatedTcpStream {
    /// The host-owned socket the plugin drives through the vtable.
    stream: std::net::TcpStream,
    /// Optional guard dropped after `stream`; `None` for unguarded streams.
    _guard: Option<StreamDropGuard>,
}

/// Upper bound on how many times [`retry_interrupted`] re-issues a call that
/// failed with [`std::io::ErrorKind::Interrupted`] before giving up.
///
/// An `EINTR` means a signal arrived mid-syscall (on Linux the sandbox runner
/// installs a `SIGSYS` handler), not that the socket failed, so the call is
/// simply re-issued. The bound keeps a pathological signal storm from spinning
/// the host thread forever; only then does the interruption surface as an error.
const MAX_INTERRUPTED_RETRIES: usize = 1024;

/// Run `op`, re-issuing it while it fails with
/// [`std::io::ErrorKind::Interrupted`] (at most [`MAX_INTERRUPTED_RETRIES`]
/// extra times). Any other outcome is returned unchanged (#6482).
fn retry_interrupted<T>(mut op: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    let mut retries = 0;
    loop {
        match op() {
            Err(e)
                if e.kind() == std::io::ErrorKind::Interrupted
                    && retries < MAX_INTERRUPTED_RETRIES =>
            {
                retries += 1;
            }
            other => return other,
        }
    }
}

/// [`Read::read`] on `reader`, retrying `EINTR` via [`retry_interrupted`].
fn read_retrying(reader: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
    retry_interrupted(|| reader.read(buf))
}

/// [`Write::write`] on `writer`, retrying `EINTR` via [`retry_interrupted`].
fn write_retrying(writer: &mut impl Write, data: &[u8]) -> std::io::Result<usize> {
    retry_interrupted(|| writer.write(data))
}

unsafe extern "C" fn tcp_vt_read(
    state: *mut c_void,
    buf: *mut u8,
    len: usize,
    out_read: *mut usize,
) -> PluginStatus {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        // SAFETY: `state` is a live `*mut MediatedTcpStream` produced by
        // `from_mediated`; `buf`/`len` describe a writable region the plugin owns
        // for the call.
        let stream = unsafe { &mut (*state.cast::<MediatedTcpStream>()).stream };
        let slice = if len == 0 {
            &mut [][..]
        } else {
            unsafe { std::slice::from_raw_parts_mut(buf, len) }
        };
        read_retrying(stream, slice)
    }));
    match result {
        Ok(Ok(n)) => {
            // SAFETY: `out_read` is a valid, writable pointer supplied by the plugin.
            unsafe { out_read.write(n) };
            PluginStatus::Ok
        }
        Ok(Err(_)) => PluginStatus::Io,
        Err(_) => PluginStatus::Panic,
    }
}

unsafe extern "C" fn tcp_vt_write(
    state: *mut c_void,
    data: FfiByteSlice,
    out_written: *mut usize,
) -> PluginStatus {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        // SAFETY: `state` is a live `*mut MediatedTcpStream`; `data` is a valid
        // borrowed slice for the duration of the call.
        let stream = unsafe { &mut (*state.cast::<MediatedTcpStream>()).stream };
        let bytes = unsafe { data.as_slice() };
        write_retrying(stream, bytes)
    }));
    match result {
        Ok(Ok(n)) => {
            // SAFETY: `out_written` is a valid, writable pointer supplied by the plugin.
            unsafe { out_written.write(n) };
            PluginStatus::Ok
        }
        Ok(Err(_)) => PluginStatus::Io,
        Err(_) => PluginStatus::Panic,
    }
}

unsafe extern "C" fn tcp_vt_destroy(state: *mut c_void) {
    if state.is_null() {
        return;
    }
    // SAFETY: reclaims the box leaked in `from_mediated`, exactly once. Dropping
    // it closes the socket, then runs any [`StreamDropGuard`] the stream carried.
    let boxed = unsafe { Box::from_raw(state.cast::<MediatedTcpStream>()) };
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || drop(boxed)));
}

/// The single shared TCP-stream vtable — generic-free, so one `'static` instance
/// serves every mediated stream.
static TCP_STREAM_VTABLE: PluginTcpStreamVTable = PluginTcpStreamVTable {
    read: tcp_vt_read,
    write: tcp_vt_write,
    destroy: tcp_vt_destroy,
};

/// Safe, plugin-side wrapper over a host-mediated [`PluginTcpStream`].
///
/// Implements [`Read`] and [`Write`], so a plugin uses it like any socket while
/// the host owns the underlying connection. Dropping it frees the host's stream
/// via the vtable's `destroy`.
pub struct HostTcpStream {
    inner: PluginTcpStream,
}

// SAFETY: the wrapper uniquely owns the host stream state; the vtable functions
// only touch that owned state. Backends run off the UI thread.
unsafe impl Send for HostTcpStream {}

impl HostTcpStream {
    /// Adopt a raw [`PluginTcpStream`] returned by the host bridge.
    ///
    /// # Safety
    ///
    /// `stream.state`/`stream.vtable` must be valid and produced by a compatible
    /// host, and ownership of them transfers to the wrapper (which calls `destroy`
    /// exactly once, on drop).
    #[must_use]
    pub unsafe fn from_raw(stream: PluginTcpStream) -> Self {
        Self { inner: stream }
    }

    fn vtable(&self) -> &PluginTcpStreamVTable {
        // SAFETY: `vtable` is valid for the wrapper's lifetime (upheld by the
        // `from_raw` contract; host streams point at `TCP_STREAM_VTABLE`).
        unsafe { &*self.inner.vtable }
    }
}

impl std::fmt::Debug for HostTcpStream {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HostTcpStream").finish_non_exhaustive()
    }
}

impl Read for HostTcpStream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let mut n_read: usize = 0;
        // SAFETY: `state` is owned and valid; `buf` outlives the call; `&mut n_read`
        // is a valid out-parameter.
        let status = unsafe {
            (self.vtable().read)(self.inner.state, buf.as_mut_ptr(), buf.len(), &mut n_read)
        };
        status
            .into_result()
            .map(|()| n_read)
            .map_err(std::io::Error::other)
    }
}

impl Write for HostTcpStream {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let mut n_written: usize = 0;
        // SAFETY: `state` is owned and valid; `buf` outlives the call; `&mut
        // n_written` is a valid out-parameter.
        let status = unsafe {
            (self.vtable().write)(
                self.inner.state,
                FfiByteSlice::from_slice(buf),
                &mut n_written,
            )
        };
        status
            .into_result()
            .map(|()| n_written)
            .map_err(std::io::Error::other)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        // Writes go straight to the host socket; there is no plugin-side buffer.
        Ok(())
    }
}

impl Drop for HostTcpStream {
    fn drop(&mut self) {
        if self.inner.state.is_null() || self.inner.vtable.is_null() {
            return;
        }
        // SAFETY: `state` is owned and valid; `destroy` is called exactly once.
        unsafe { (self.vtable().destroy)(self.inner.state) };
    }
}

#[cfg(test)]
mod tests {
    use super::{decode_dir_entries, split_u32};

    /// Encode names with the host's length-prefixed framing, mirroring
    /// `core::plugin::capabilities::encode_dir_entries`, so the decoder can be
    /// tested against the exact wire format the host emits.
    fn encode(names: &[&[u8]]) -> Vec<u8> {
        let mut buf = Vec::new();
        buf.extend_from_slice(&(names.len() as u32).to_le_bytes());
        for name in names {
            buf.extend_from_slice(&(name.len() as u32).to_le_bytes());
            buf.extend_from_slice(name);
        }
        buf
    }

    #[test]
    fn name_with_newline_round_trips_as_one_entry() {
        // The whole point of CORE-035: a filename containing a newline must come
        // back as a single entry, not split into two.
        let encoded = encode(&[b"normal.txt", b"weird\nname.txt", b"another"]);
        let decoded = decode_dir_entries(&encoded);
        assert_eq!(
            decoded,
            vec![
                "normal.txt".to_owned(),
                "weird\nname.txt".to_owned(),
                "another".to_owned()
            ]
        );
    }

    #[test]
    fn empty_listing_decodes_to_no_entries() {
        let encoded = encode(&[]);
        assert!(decode_dir_entries(&encoded).is_empty());
        // A completely empty buffer is also handled (no count present).
        assert!(decode_dir_entries(&[]).is_empty());
    }

    #[test]
    fn truncated_buffer_is_decoded_defensively() {
        // A count claiming three entries but a body carrying only one must not
        // panic — it yields the entries that parse and stops.
        let mut encoded = encode(&[b"first"]);
        // Overwrite the count with 3.
        encoded[0..4].copy_from_slice(&3u32.to_le_bytes());
        let decoded = decode_dir_entries(&encoded);
        assert_eq!(decoded, vec!["first".to_owned()]);

        // A length prefix that overruns the remaining bytes stops cleanly.
        let mut overrun = Vec::new();
        overrun.extend_from_slice(&1u32.to_le_bytes()); // count = 1
        overrun.extend_from_slice(&99u32.to_le_bytes()); // name_len = 99
        overrun.extend_from_slice(b"short"); // only 5 bytes follow
        assert!(decode_dir_entries(&overrun).is_empty());
    }

    #[test]
    fn split_u32_needs_four_bytes() {
        assert_eq!(split_u32(&[1, 0, 0, 0, 7]), Some((1, &[7u8][..])));
        assert!(split_u32(&[1, 0, 0]).is_none());
    }
}

#[cfg(test)]
mod interrupted_tests {
    //! EINTR handling in the mediated TCP read/write path (#6482): an
    //! interrupted call is re-issued, never reported as a failure.
    use super::{read_retrying, retry_interrupted, write_retrying, MAX_INTERRUPTED_RETRIES};
    use std::io::{Error, ErrorKind, Read, Write};

    /// A reader/writer that fails with `Interrupted` for the first
    /// `interrupts` calls, then succeeds (or fails with `then_err`).
    struct Flaky {
        interrupts: usize,
        calls: usize,
        then_err: Option<ErrorKind>,
        written: Vec<u8>,
    }

    impl Flaky {
        fn new(interrupts: usize) -> Self {
            Self {
                interrupts,
                calls: 0,
                then_err: None,
                written: Vec::new(),
            }
        }

        fn step(&mut self) -> std::io::Result<()> {
            self.calls += 1;
            if self.calls <= self.interrupts {
                return Err(Error::from(ErrorKind::Interrupted));
            }
            match self.then_err {
                Some(kind) => Err(Error::from(kind)),
                None => Ok(()),
            }
        }
    }

    impl Read for Flaky {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.step()?;
            buf[..3].copy_from_slice(b"abc");
            Ok(3)
        }
    }

    impl Write for Flaky {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            self.step()?;
            self.written.extend_from_slice(data);
            Ok(data.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn interrupted_read_is_retried() {
        let mut r = Flaky::new(1);
        let mut buf = [0u8; 8];
        assert_eq!(read_retrying(&mut r, &mut buf).unwrap(), 3);
        assert_eq!(&buf[..3], b"abc");
        assert_eq!(r.calls, 2);
    }

    #[test]
    fn interrupted_write_is_retried() {
        let mut w = Flaky::new(1);
        assert_eq!(write_retrying(&mut w, b"hello").unwrap(), 5);
        assert_eq!(w.written, b"hello");
        assert_eq!(w.calls, 2);
    }

    #[test]
    fn real_errors_are_not_retried() {
        let mut r = Flaky::new(0);
        r.then_err = Some(ErrorKind::ConnectionReset);
        let mut buf = [0u8; 8];
        let err = read_retrying(&mut r, &mut buf).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::ConnectionReset);
        assert_eq!(r.calls, 1);
    }

    #[test]
    fn retries_are_bounded() {
        let mut calls = 0;
        let err = retry_interrupted::<()>(|| {
            calls += 1;
            Err(Error::from(ErrorKind::Interrupted))
        })
        .unwrap_err();
        assert_eq!(err.kind(), ErrorKind::Interrupted);
        assert_eq!(calls, MAX_INTERRUPTED_RETRIES + 1);
    }
}

#[cfg(test)]
mod teardown_tests {
    //! FFI teardown/drop soundness for the two owned handles this module hands a
    //! plugin (TBE-010): the mediated TCP stream and the capability bridge. Each
    //! must run its host-provided destructor exactly once on drop (no double-free,
    //! no leak), and a "no resource" sentinel (null stream / absent destructor)
    //! must drop as a harmless no-op rather than dereferencing a null pointer.
    use super::*;

    use core::sync::atomic::{AtomicUsize, Ordering};

    fn dangling_state() -> *mut c_void {
        core::ptr::NonNull::<c_void>::dangling().as_ptr()
    }

    unsafe extern "C" fn stub_stream_read(
        _s: *mut c_void,
        _buf: *mut u8,
        _len: usize,
        _out: *mut usize,
    ) -> PluginStatus {
        PluginStatus::Ok
    }
    unsafe extern "C" fn stub_stream_write(
        _s: *mut c_void,
        _data: FfiByteSlice,
        _out: *mut usize,
    ) -> PluginStatus {
        PluginStatus::Ok
    }

    #[test]
    fn host_tcp_stream_drop_calls_destroy_exactly_once() {
        // The plugin-side wrapper frees the host-owned socket via exactly one
        // `destroy` call when it drops — the ownership handoff is released once.
        static DESTROYS: AtomicUsize = AtomicUsize::new(0);
        unsafe extern "C" fn count_destroy(_s: *mut c_void) {
            DESTROYS.fetch_add(1, Ordering::SeqCst);
        }
        DESTROYS.store(0, Ordering::SeqCst);

        let vtable = PluginTcpStreamVTable {
            read: stub_stream_read,
            write: stub_stream_write,
            destroy: count_destroy,
        };
        let raw = PluginTcpStream {
            state: dangling_state(),
            vtable: &vtable,
        };
        // SAFETY: `vtable` outlives the wrapper; `count_destroy` ignores `state`.
        let stream = unsafe { HostTcpStream::from_raw(raw) };
        drop(stream);
        assert_eq!(
            DESTROYS.load(Ordering::SeqCst),
            1,
            "the mediated stream must free the host socket exactly once"
        );
    }

    #[test]
    fn null_host_tcp_stream_drops_without_calling_destroy() {
        // The "no stream" sentinel (null state/vtable) must drop as a no-op: the
        // Drop guard checks for null before dereferencing the vtable, so a failed
        // `open_connection` out-parameter left as `null()` cannot cause a null
        // deref on teardown.
        // SAFETY: `PluginTcpStream::null()` is the documented no-stream sentinel.
        let stream = unsafe { HostTcpStream::from_raw(PluginTcpStream::null()) };
        drop(stream); // must not dereference the null vtable
    }

    unsafe extern "C" fn stub_open(
        _ctx: *mut c_void,
        _host: FfiStr,
        _port: u16,
        _out: *mut PluginTcpStream,
    ) -> PluginStatus {
        PluginStatus::Other
    }
    unsafe extern "C" fn stub_read_file(
        _ctx: *mut c_void,
        _path: FfiStr,
        _out: *mut FfiOwnedBytes,
    ) -> PluginStatus {
        PluginStatus::Other
    }
    unsafe extern "C" fn stub_write_file(
        _ctx: *mut c_void,
        _path: FfiStr,
        _data: FfiByteSlice,
        _mode: PluginWriteMode,
    ) -> PluginStatus {
        PluginStatus::Other
    }
    unsafe extern "C" fn stub_stat(
        _ctx: *mut c_void,
        _path: FfiStr,
        _out: *mut PluginFileMetadata,
    ) -> PluginStatus {
        PluginStatus::Other
    }
    unsafe extern "C" fn stub_list(
        _ctx: *mut c_void,
        _path: FfiStr,
        _out: *mut FfiOwnedBytes,
    ) -> PluginStatus {
        PluginStatus::Other
    }

    fn bridge_with_destroy(destroy: Option<PluginBridgeDestroyFn>) -> PluginHostBridge {
        // SAFETY: the callbacks are safe to call with the (ignored) dangling ctx,
        // and `destroy` (if any) reclaims it exactly once — but no test here calls
        // a mediated operation, only exercises teardown.
        static STUB_VTABLE: PluginHostBridgeVTable = PluginHostBridgeVTable {
            open_connection: stub_open,
            read_file: stub_read_file,
            write_file: stub_write_file,
            stat_path: stub_stat,
            list_dir: stub_list,
        };
        unsafe { PluginHostBridge::from_raw(dangling_state(), &STUB_VTABLE, destroy) }
    }

    #[test]
    fn bridge_drop_calls_destroy_exactly_once() {
        // Dropping the bridge frees the host context via exactly one `destroy`
        // call — the context the host leaked to cross the ABI is reclaimed once.
        static DESTROYS: AtomicUsize = AtomicUsize::new(0);
        unsafe extern "C" fn count_destroy(_ctx: *mut c_void) {
            DESTROYS.fetch_add(1, Ordering::SeqCst);
        }
        DESTROYS.store(0, Ordering::SeqCst);

        let bridge = bridge_with_destroy(Some(count_destroy));
        drop(bridge);
        assert_eq!(
            DESTROYS.load(Ordering::SeqCst),
            1,
            "the bridge context must be reclaimed exactly once"
        );
    }

    #[test]
    fn bridge_without_destructor_drops_as_a_no_op() {
        // A bridge carrying no destructor (`destroy == None`) owns no host context
        // to free, so dropping it must be a harmless no-op rather than calling
        // through a null pointer.
        let bridge = bridge_with_destroy(None);
        drop(bridge);
    }
}
