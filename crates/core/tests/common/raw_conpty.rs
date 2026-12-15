//! A bare ConPTY session with chosen flags and host, for the #6078 repro.
//!
//! portable-pty fixes two things about the pseudoconsole it creates: the
//! flags (`PSEUDOCONSOLE_INHERIT_CURSOR | PSEUDOCONSOLE_RESIZE_QUIRK |
//! PSEUDOCONSOLE_WIN32_INPUT_MODE`) and the host (a `conpty.dll` found by bare
//! name, else the inbox one in `kernel32`), and it loads that host once per
//! process. To tell which of them makes a local bash lose the first byte of a
//! line, the repro also runs bash in a pseudoconsole made here, where both
//! are chosen per session: the inbox host (`kernel32`) or the sideloaded
//! OpenConsole (`conpty.dll` + `OpenConsole.exe` from a staged directory,
//! loaded by full path), with any set of flags.
//!
//! Test code only. Like the production reader seam
//! (`backends::conpty_cursor`), the reader answers the host's opening cursor
//! query (`ESC [ 6 n`, sent with `PSEUDOCONSOLE_INHERIT_CURSOR`) and the DA1
//! query OpenConsole sends right after it (`ESC [ c`), with the same replies,
//! so a session starts the same way the app's does. The output is passed on
//! unchanged.

use std::ffi::OsStr;
use std::fs::File;
use std::io::{Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::path::Path;
use std::sync::{Arc, Mutex};

use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Console::{COORD, HPCON};
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, InitializeProcThreadAttributeList,
    TerminateProcess, UpdateProcThreadAttribute, CREATE_UNICODE_ENVIRONMENT,
    EXTENDED_STARTUPINFO_PRESENT, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
    STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

/// `PSEUDOCONSOLE_INHERIT_CURSOR`: the host asks for the cursor position at
/// start and holds the output until it is answered.
pub const INHERIT_CURSOR: u32 = 0x1;
/// `PSEUDOCONSOLE_RESIZE_QUIRK`.
pub const RESIZE_QUIRK: u32 = 0x2;
/// `PSEUDOCONSOLE_WIN32_INPUT_MODE`: the host asks the terminal for
/// win32-input-mode (`ESC [ ? 9001 h`).
pub const WIN32_INPUT_MODE: u32 = 0x4;
/// The flags portable-pty 0.9 passes.
pub const PORTABLE_PTY_FLAGS: u32 = INHERIT_CURSOR | RESIZE_QUIRK | WIN32_INPUT_MODE;

const CURSOR_QUERY: &[u8] = b"\x1b[6n";
const CURSOR_REPLY: &[u8] = b"\x1b[1;1R";
const DA1_QUERY: &[u8] = b"\x1b[c";
const DA1_REPLY: &[u8] = b"\x1b[?1;2c";
/// Only the opening output is searched for the two queries, as in production.
const QUERY_SCAN_LIMIT: usize = 1024;

type CreateFn = unsafe extern "system" fn(COORD, HANDLE, HANDLE, u32, *mut HPCON) -> i32;
type ResizeFn = unsafe extern "system" fn(HPCON, COORD) -> i32;
type CloseFn = unsafe extern "system" fn(HPCON);
/// What `GetProcAddress` hands back.
type Proc = unsafe extern "system" fn() -> isize;

/// Which pseudoconsole host creates the session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Host {
    /// `kernel32!CreatePseudoConsole` (the inbox conhost).
    Inbox,
    /// The staged `conpty.dll`, which starts the `OpenConsole.exe` beside it.
    OpenConsole,
}

/// The three ConPTY entry points of one host.
#[derive(Clone, Copy)]
struct Funcs {
    create: CreateFn,
    resize: ResizeFn,
    close: CloseFn,
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain([0]).collect()
}

/// Load the entry points from `dll` (a module name or a full path).
fn load(dll: &OsStr) -> Result<Funcs, String> {
    let name = wide(dll);
    // SAFETY: `name` is a NUL-terminated UTF-16 string that outlives the call.
    // The module is never freed: its functions are used for the process's life.
    let module = unsafe { LoadLibraryW(name.as_ptr()) };
    if module.is_null() {
        return Err(format!(
            "LoadLibraryW({}): {}",
            dll.to_string_lossy(),
            std::io::Error::last_os_error()
        ));
    }
    let get = |symbol: &[u8]| {
        // SAFETY: `symbol` is NUL-terminated; `module` is a loaded module.
        unsafe { GetProcAddress(module, symbol.as_ptr()) }
            .ok_or_else(|| format!("{} has no {}", dll.to_string_lossy(), symbol_name(symbol)))
    };
    let (create, resize, close) = (
        get(b"CreatePseudoConsole\0")?,
        get(b"ResizePseudoConsole\0")?,
        get(b"ClosePseudoConsole\0")?,
    );
    // SAFETY: the symbols are the documented ConPTY functions, whose
    // signatures the three fn types spell out.
    unsafe {
        Ok(Funcs {
            create: std::mem::transmute::<Proc, CreateFn>(create),
            resize: std::mem::transmute::<Proc, ResizeFn>(resize),
            close: std::mem::transmute::<Proc, CloseFn>(close),
        })
    }
}

fn symbol_name(symbol: &[u8]) -> String {
    String::from_utf8_lossy(&symbol[..symbol.len() - 1]).into_owned()
}

/// What to run in the pseudoconsole.
pub struct Spawn<'a> {
    pub program: &'a str,
    pub args: &'a [&'a str],
    /// Set on top of this process's environment.
    pub env: &'a [(String, String)],
    pub cwd: &'a Path,
    pub cols: u16,
    pub rows: u16,
}

/// A running bare ConPTY session.
pub struct RawConpty {
    funcs: Funcs,
    hpc: HPCON,
    process: OwnedHandle,
    writer: Arc<Mutex<File>>,
    reader: Option<File>,
}

impl RawConpty {
    /// Create a pseudoconsole on `host` with `flags` and start `spawn` in it.
    /// `conpty_dir` holds the staged `conpty.dll` for [`Host::OpenConsole`].
    pub fn spawn(
        host: Host,
        conpty_dir: Option<&Path>,
        flags: u32,
        spawn: &Spawn<'_>,
    ) -> Result<Self, String> {
        let funcs = match host {
            Host::Inbox => load(OsStr::new("kernel32.dll"))?,
            Host::OpenConsole => {
                let dir = conpty_dir.ok_or("no staged conpty.dll for OpenConsole")?;
                load(dir.join("conpty.dll").as_os_str())?
            }
        };
        let (in_read, in_write) = pipe()?;
        let (out_read, out_write) = pipe()?;
        let mut hpc: HPCON = 0;
        let size = COORD {
            X: spawn.cols as i16,
            Y: spawn.rows as i16,
        };
        // SAFETY: the pipe ends are open handles; `hpc` is a valid out-pointer.
        let hr = unsafe { (funcs.create)(size, raw(&in_read), raw(&out_write), flags, &mut hpc) };
        if hr != 0 {
            return Err(format!(
                "CreatePseudoConsole(flags {flags:#x}): HRESULT {hr:#x}"
            ));
        }
        let process = match start(hpc, spawn) {
            Ok(p) => p,
            Err(e) => {
                // SAFETY: `hpc` was created above and is closed once.
                unsafe { (funcs.close)(hpc) };
                return Err(e);
            }
        };
        // The pseudoconsole holds its own copies of these ends.
        drop(in_read);
        drop(out_write);
        Ok(Self {
            funcs,
            hpc,
            process,
            writer: Arc::new(Mutex::new(File::from(in_write))),
            reader: Some(File::from(out_read)),
        })
    }

    /// Write `data` to the session's input in one `write_all`.
    pub fn write(&self, data: &[u8]) {
        let mut w = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        w.write_all(data).expect("write to the pseudoconsole");
        w.flush().expect("flush to the pseudoconsole");
    }

    /// `ResizePseudoConsole`.
    pub fn resize(&self, cols: u16, rows: u16) {
        let size = COORD {
            X: cols as i16,
            Y: rows as i16,
        };
        // SAFETY: `hpc` is open until `drop`.
        let hr = unsafe { (self.funcs.resize)(self.hpc, size) };
        assert_eq!(hr, 0, "ResizePseudoConsole: HRESULT {hr:#x}");
    }

    /// Start a thread that reads the output into `sink`, answering the
    /// opening cursor and DA1 queries on the way (see the module doc).
    pub fn read_into(&mut self, sink: impl Fn(&[u8]) + Send + 'static) {
        let mut reader = self.reader.take().expect("read_into called once");
        let writer = self.writer.clone();
        std::thread::spawn(move || {
            let mut opening = Vec::new();
            let (mut cursor_answered, mut da1_answered) = (false, false);
            let mut buf = [0u8; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    return;
                }
                if opening.len() < QUERY_SCAN_LIMIT {
                    opening.extend_from_slice(&buf[..n]);
                    let answer = |query: &[u8], reply: &[u8], done: &mut bool| {
                        if !*done && opening.windows(query.len()).any(|w| w == query) {
                            *done = true;
                            let mut w = writer.lock().unwrap_or_else(|e| e.into_inner());
                            let _ = w.write_all(reply);
                            let _ = w.flush();
                        }
                    };
                    answer(CURSOR_QUERY, CURSOR_REPLY, &mut cursor_answered);
                    answer(DA1_QUERY, DA1_REPLY, &mut da1_answered);
                }
                sink(&buf[..n]);
            }
        });
    }
}

impl Drop for RawConpty {
    fn drop(&mut self) {
        // SAFETY: the process handle and `hpc` are open; each is ended once.
        unsafe {
            TerminateProcess(raw(&self.process), 1);
            (self.funcs.close)(self.hpc);
        }
    }
}

fn raw(handle: &OwnedHandle) -> HANDLE {
    use std::os::windows::io::AsRawHandle;
    handle.as_raw_handle() as HANDLE
}

fn pipe() -> Result<(OwnedHandle, OwnedHandle), String> {
    let (mut read, mut write): (HANDLE, HANDLE) = (std::ptr::null_mut(), std::ptr::null_mut());
    // SAFETY: both out-pointers are valid; default security, default size.
    if unsafe { CreatePipe(&mut read, &mut write, std::ptr::null(), 0) } == 0 {
        return Err(format!("CreatePipe: {}", std::io::Error::last_os_error()));
    }
    // SAFETY: CreatePipe returned two new handles this function now owns.
    Ok(unsafe {
        (
            OwnedHandle::from_raw_handle(read),
            OwnedHandle::from_raw_handle(write),
        )
    })
}

/// `"program" arg arg`, quoting the program (a path with spaces).
fn command_line(program: &str, args: &[&str]) -> Vec<u16> {
    let mut line = format!("\"{program}\"");
    for arg in args {
        line.push(' ');
        line.push_str(arg);
    }
    wide(OsStr::new(&line))
}

/// This process's environment with `extra` on top, as a sorted
/// `CREATE_UNICODE_ENVIRONMENT` block.
fn environment_block(extra: &[(String, String)]) -> Vec<u16> {
    let mut vars: std::collections::BTreeMap<String, (String, String)> = std::env::vars()
        .map(|(k, v)| (k.to_uppercase(), (k, v)))
        .collect();
    for (k, v) in extra {
        vars.insert(k.to_uppercase(), (k.clone(), v.clone()));
    }
    let mut block = Vec::new();
    for (k, v) in vars.values() {
        block.extend(OsStr::new(&format!("{k}={v}")).encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}

/// Start `spawn` attached to the pseudoconsole `hpc`.
fn start(hpc: HPCON, spawn: &Spawn<'_>) -> Result<OwnedHandle, String> {
    let mut size = 0usize;
    // SAFETY: the sizing call takes a null list and writes the size it needs.
    unsafe { InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut size) };
    let mut list = vec![0u8; size];
    let attrs = list.as_mut_ptr().cast();
    // SAFETY: `list` holds `size` bytes, as the sizing call asked for.
    if unsafe { InitializeProcThreadAttributeList(attrs, 1, 0, &mut size) } == 0 {
        return Err(format!(
            "InitializeProcThreadAttributeList: {}",
            std::io::Error::last_os_error()
        ));
    }
    // SAFETY: the pseudoconsole attribute takes the HPCON value itself.
    let updated = unsafe {
        UpdateProcThreadAttribute(
            attrs,
            0,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
            hpc as *const core::ffi::c_void,
            std::mem::size_of::<HPCON>(),
            std::ptr::null_mut(),
            std::ptr::null(),
        )
    };
    let result = if updated == 0 {
        Err(format!(
            "UpdateProcThreadAttribute: {}",
            std::io::Error::last_os_error()
        ))
    } else {
        create_process(attrs, spawn)
    };
    // SAFETY: `attrs` was initialized above and is deleted once.
    unsafe { DeleteProcThreadAttributeList(attrs) };
    result
}

fn create_process(
    attrs: windows_sys::Win32::System::Threading::LPPROC_THREAD_ATTRIBUTE_LIST,
    spawn: &Spawn<'_>,
) -> Result<OwnedHandle, String> {
    // SAFETY: an all-zero STARTUPINFOEXW is a valid starting value.
    let mut si: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
    si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
    // Not this process's redirected stdio: only the pseudoconsole (as
    // portable-pty does).
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
    si.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
    si.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
    si.lpAttributeList = attrs;
    let mut cmdline = command_line(spawn.program, spawn.args);
    let env = environment_block(spawn.env);
    let cwd = wide(spawn.cwd.as_os_str());
    // SAFETY: an all-zero PROCESS_INFORMATION is a valid out-value.
    let mut pi: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    // SAFETY: every pointer is valid for the call; `cmdline` is mutable as
    // CreateProcessW requires; `si` carries the initialized attribute list.
    let ok = unsafe {
        CreateProcessW(
            std::ptr::null(),
            cmdline.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
            env.as_ptr().cast(),
            cwd.as_ptr(),
            &si.StartupInfo,
            &mut pi,
        )
    };
    if ok == 0 {
        return Err(format!(
            "CreateProcessW({}): {}",
            spawn.program,
            std::io::Error::last_os_error()
        ));
    }
    // SAFETY: CreateProcessW returned two new handles; the thread one is
    // closed right away by dropping it.
    unsafe {
        drop(OwnedHandle::from_raw_handle(pi.hThread));
        Ok(OwnedHandle::from_raw_handle(pi.hProcess))
    }
}
