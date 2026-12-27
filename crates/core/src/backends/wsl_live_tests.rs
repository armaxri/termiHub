//! Live WSL tests against a **real** distribution (#4008).
//!
//! The unit tests in [`super::tests`] and [`super::super::wsl_init_script`]
//! prove the pure logic on every platform; these drive the real `wsl.exe`, the
//! real ConPTY and the real `\\wsl$` share, covering three walkthroughs that
//! used to be manual:
//!
//! - **Symlink listing (#1523)** — [`WslFileBrowser::list_dir`] over the UNC
//!   share flags a file link, a directory link and a dangling link, and reads
//!   the link target.
//! - **Init script (#2837)** — the distro-side create makes the file `0600` with
//!   the exact content and refuses to clobber it; a session with the opt-in
//!   hook shows only the `source` line, the script removes itself, and the
//!   sourced hook tracks the CWD via OSC 7.
//! - **No hook by default (#5013)** — a default session shows the shell's own
//!   startup output, no setup text, leaves history / environment / functions /
//!   `PROMPT_COMMAND` / `PS1` untouched, and still follows `cd`.
//! - **Exit status (#5796)** — `exit 3` in a session ends it, and the backend
//!   reports `3` (what `wsl.exe` returns for the Linux shell) as its exit code.
//! - **Staged upload (#7375)** — [`WslFileBrowser`]'s `replace_plan` /
//!   `replace_file` (what an agent-hosted WSL session's daemon answers):
//!   a plain file is staged, a cancel keeps it byte for byte, the swap moves
//!   the partial over it and keeps its mode, and a symbolic link or a file
//!   with a second hard link is written in place.
//! - **Queued folder copy (#3567)** — a folder with a file above the
//!   direct-copy threshold round-trips Windows → WSL → Windows through the
//!   local transfer queue, using the `//wsl$/<distro>/…` paths the frontend
//!   passes.
//!
//! # Gate
//!
//! Each test needs an installed distribution. Without one it prints a visible
//! `SKIPPED:` line and passes — unless `TERMIHUB_REQUIRE_WSL` is set (truthy),
//! in which case a missing distribution is a hard failure. The `WSL Live
//! (Windows)` workflow (`.github/workflows/wsl-live.yml`) installs a distro and
//! sets it, so a broken WSL setup reds that lane instead of skipping to a false
//! green — the WSL twin of `TERMIHUB_REQUIRE_DOCKER`. `TERMIHUB_WSL_DISTRO`
//! pins the distribution to use; otherwise the first installed one is taken.
//!
//! The whole module is Windows-only: the parent `wsl` module is compiled only
//! under `cfg(all(feature = "wsl", windows))`.

use std::process::{Child, Command, Output, Stdio};
use std::time::Duration;

use super::super::wsl_cwd::AMBIGUOUS_GAP;
use super::super::wsl_init_script::{echoed_init_uuid, EchoedUuid};
use super::*;

/// Env var that turns a missing distribution from a skip into a hard failure.
const REQUIRE_WSL_ENV: &str = "TERMIHUB_REQUIRE_WSL";

/// Env var that pins the distribution the tests run against.
const DISTRO_ENV: &str = "TERMIHUB_WSL_DISTRO";

/// How long to wait for a live session to show an expected byte sequence. A
/// cold WSL 2 VM can take tens of seconds to boot on a CI runner.
const SESSION_TIMEOUT: Duration = Duration::from_secs(90);

/// Whether [`REQUIRE_WSL_ENV`] is set to a truthy value (`1`, `true`, `yes`,
/// `on`; case-insensitive), mirroring `TERMIHUB_REQUIRE_DOCKER`.
fn wsl_required() -> bool {
    matches!(
        std::env::var(REQUIRE_WSL_ENV)
            .ok()
            .map(|v| v.trim().to_ascii_lowercase())
            .as_deref(),
        Some("1" | "true" | "yes" | "on")
    )
}

/// The distribution to test against, or `None` (after a `SKIPPED:` line) when
/// none is installed and none is required. Panics when one is required but
/// absent.
///
/// Docker Desktop's internal distributions have no usable shell, so they are
/// never picked automatically.
fn live_distro() -> Option<String> {
    let distro = std::env::var(DISTRO_ENV)
        .ok()
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty())
        .or_else(|| {
            crate::session::shell::detect_wsl_distros()
                .into_iter()
                .find(|d| !d.starts_with("docker-desktop"))
        });
    match distro {
        Some(distro) => Some(distro),
        None if wsl_required() => panic!(
            "REQUIRED WSL distribution unavailable: `wsl.exe --list --quiet` reports none \
             but {REQUIRE_WSL_ENV} is set — a missing distro is a hard failure here, not a skip"
        ),
        None => {
            eprintln!(
                "SKIPPED: no WSL distribution installed \
                 (set {REQUIRE_WSL_ENV}=1 to make this a failure)"
            );
            None
        }
    }
}

/// Run `program` with `sh -c` inside `distro` (positional args as `$1…`).
fn wsl_sh(distro: &str, program: &str, args: &[&str]) -> Output {
    Command::new("wsl.exe")
        .args(distro_sh_args(distro, program, args))
        .stdin(Stdio::null())
        .output()
        .expect("spawn wsl.exe")
}

/// [`wsl_sh`], asserting success; returns stdout.
fn wsl_ok(distro: &str, program: &str, args: &[&str]) -> Vec<u8> {
    let out = wsl_sh(distro, program, args);
    assert!(
        out.status.success(),
        "wsl.exe `{program}` failed with {}: stdout={:?} stderr={:?}",
        out.status,
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
}

/// Keeps the distribution (and, on WSL 2, its VM) running for the test's
/// lifetime, so the `\\wsl$` share and the helper `wsl.exe` spawns never race
/// an idle shutdown. Killed on drop.
struct KeepAlive(Child);

impl KeepAlive {
    fn start(distro: &str) -> Self {
        let child = Command::new("wsl.exe")
            .args(["-d", distro, "--exec", "sleep", "900"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn keep-alive wsl.exe");
        // Fail fast with a clear message when the distro cannot start at all.
        wsl_ok(distro, "true", &[]);
        // The keep-alive has a terminal of its own, so a session spawned right
        // after it counts as started together with it and is not followed
        // (`wsl_cwd`): let it grow older than that first.
        std::thread::sleep(AMBIGUOUS_GAP + Duration::from_millis(500));
        Self(child)
    }
}

impl Drop for KeepAlive {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A unique scratch directory inside the distribution, removed on drop.
struct Scratch {
    distro: String,
    path: String,
}

impl Scratch {
    fn new(distro: &str) -> Self {
        let path = format!("/tmp/termihub-4008-{}", uuid::Uuid::new_v4());
        wsl_ok(distro, "mkdir -p \"$1\"", &[&path]);
        Self {
            distro: distro.to_string(),
            path,
        }
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = wsl_sh(&self.distro, "rm -rf \"$1\"", &[&self.path]);
    }
}

/// Normalize a link target read over the UNC share for comparison.
fn norm(target: Option<&str>) -> String {
    target.unwrap_or_default().replace('\\', "/")
}

// ---------------------------------------------------------------------------
// #1523 — symlink icon and target over the UNC share
// ---------------------------------------------------------------------------

#[tokio::test]
async fn live_wsl_list_dir_reports_symlinks_and_targets() {
    let Some(distro) = live_distro() else {
        return;
    };
    let _alive = KeepAlive::start(&distro);
    let dir = Scratch::new(&distro);
    wsl_ok(
        &distro,
        "cd \"$1\" && printf hello > real.txt && mkdir realdir \
         && ln -s real.txt link.txt && ln -s realdir linkdir \
         && ln -s does-not-exist dangling",
        &[&dir.path],
    );

    let browser = WslFileBrowser::new(distro.clone());
    let entries = browser
        .list_dir(&dir.path)
        .await
        .expect("list_dir over the WSL share (a dangling link must not fail the listing)");
    let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
    let find = |name: &str| {
        entries
            .iter()
            .find(|e| e.name == name)
            .unwrap_or_else(|| panic!("{name} missing from listing {names:?}"))
    };

    let real = find("real.txt");
    assert!(!real.is_symlink, "regular file flagged as a link: {real:?}");
    assert!(!real.is_directory);
    assert_eq!(real.symlink_target, None);
    assert_eq!(real.path, format!("{}/real.txt", dir.path));

    let realdir = find("realdir");
    assert!(realdir.is_directory, "directory not flagged: {realdir:?}");
    assert!(!realdir.is_symlink);

    let link = find("link.txt");
    assert!(link.is_symlink, "file symlink not flagged: {link:?}");
    assert!(
        norm(link.symlink_target.as_deref()).ends_with("real.txt"),
        "file symlink target not read: {link:?}"
    );

    let linkdir = find("linkdir");
    assert!(
        linkdir.is_symlink,
        "directory symlink not flagged: {linkdir:?}"
    );
    assert!(
        norm(linkdir.symlink_target.as_deref()).ends_with("realdir"),
        "directory symlink target not read: {linkdir:?}"
    );

    let dangling = find("dangling");
    assert!(
        dangling.is_symlink,
        "dangling symlink not flagged: {dangling:?}"
    );
}

// ---------------------------------------------------------------------------
// #7375 — staged uploads into an agent-hosted WSL session
// ---------------------------------------------------------------------------

#[tokio::test]
async fn live_wsl_staged_upload_keeps_the_original_on_cancel_and_swaps_on_completion() {
    use crate::files::{RangedFileAccess, ReplacePlan};
    let Some(distro) = live_distro() else {
        return;
    };
    let _alive = KeepAlive::start(&distro);
    let dir = Scratch::new(&distro);
    wsl_ok(
        &distro,
        "cd \"$1\" && printf original > a.txt && chmod 640 a.txt \
         && printf x > b.txt && ln b.txt b2.txt && ln -s a.txt link.txt",
        &[&dir.path],
    );
    let browser = WslFileBrowser::new(distro.clone());
    let dest = format!("{}/a.txt", dir.path);
    let partial = format!("{}/.a.txt.t7375.termihub-part", dir.path);

    // Staged: the partial is created, the destination untouched.
    let plan = browser.replace_plan(&dest, &partial).await.expect("plan");
    assert_eq!(plan, ReplacePlan::Staged);
    browser
        .write_range(&partial, 0, b"half")
        .await
        .expect("write the partial over the share");
    // Cancel: only the partial goes.
    browser.delete(&partial).await.expect("remove the partial");
    assert_eq!(wsl_ok(&distro, "cat \"$1\"", &[&dest]), b"original");

    // Completed: the partial is swapped into place and keeps the mode.
    let plan = browser.replace_plan(&dest, &partial).await.expect("plan");
    assert_eq!(plan, ReplacePlan::Staged);
    browser
        .write_range(&partial, 0, b"the new contents")
        .await
        .expect("write the partial over the share");
    browser.replace_file(&partial, &dest).await.expect("swap");
    assert_eq!(wsl_ok(&distro, "cat \"$1\"", &[&dest]), b"the new contents");
    assert_eq!(
        wsl_ok(&distro, "stat -c %a \"$1\"", &[&dest]),
        b"640\n",
        "the swap keeps the replaced file's mode"
    );
    let left = wsl_sh(&distro, "test -e \"$1\"", &[&partial]);
    assert!(!left.status.success(), "the partial is gone after the swap");

    // A second hard link and a symbolic link keep the in-place write.
    for name in ["b.txt", "link.txt"] {
        let dest = format!("{}/{name}", dir.path);
        let partial = format!("{}/.{name}.t7375.termihub-part", dir.path);
        let plan = browser.replace_plan(&dest, &partial).await.expect("plan");
        assert_eq!(plan, ReplacePlan::InPlace { existed: true }, "{name}");
    }
}

// ---------------------------------------------------------------------------
// #2837 — init script created inside the distro with mode 0600
// ---------------------------------------------------------------------------

/// Removes a distro-side file on drop (the test's own init-script path).
struct RemoveOnDrop<'a>(&'a str, &'a str);

impl Drop for RemoveOnDrop<'_> {
    fn drop(&mut self) {
        let _ = wsl_sh(self.0, "rm -f \"$1\"", &[self.1]);
    }
}

#[test]
fn live_wsl_init_script_is_created_0600_with_exact_content_and_never_clobbered() {
    let Some(distro) = live_distro() else {
        return;
    };
    let _alive = KeepAlive::start(&distro);
    let path = init_script_linux_path();
    let _cleanup = RemoveOnDrop(&distro, &path);
    let contents = init_script_contents("echo live-4008", &path);

    create_init_script_in_distro(&distro, None, &path, contents.as_bytes())
        .expect("distro-side 0600 create");

    let probe = "stat -c %a \"$1\" && cat \"$1\"";
    let stdout = wsl_ok(&distro, probe, &[&path]);
    assert_eq!(
        String::from_utf8_lossy(&stdout),
        format!("600\n{contents}"),
        "init script must be mode 0600 with exactly the generated content"
    );

    // A second create on the same path is refused and leaves the file as is.
    let clobber = create_init_script_in_distro(&distro, None, &path, b"clobbered\n");
    assert!(
        clobber.is_err(),
        "an existing init script must not be overwritten"
    );
    let stdout = wsl_ok(&distro, probe, &[&path]);
    assert_eq!(String::from_utf8_lossy(&stdout), format!("600\n{contents}"));
}

/// Drop every CSI escape sequence (`ESC [ … final`) from terminal output,
/// keeping the text and OSC sequences (OSC 7 is asserted on).
///
/// Bash's readline and ConPTY interleave CSI sequences with echoed text — e.g.
/// readline turns bracketed paste off (`ESC [?2004l`) in the middle of the
/// echoed `source …` line once Enter is processed — so a byte-exact match on
/// the raw stream misses text that is plainly on screen.
fn strip_csi(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == 0x1b && i + 1 == raw.len() {
            // A lone trailing ESC may start a CSI whose rest is still in
            // flight; hold it back so offsets into the output stay stable.
            break;
        } else if raw[i] == 0x1b && raw.get(i + 1) == Some(&b'[') {
            i += 2;
            while i < raw.len() && !(0x40..=0x7e).contains(&raw[i]) {
                i += 1;
            }
            i += 1; // the final byte
        } else {
            out.push(raw[i]);
            i += 1;
        }
    }
    out
}

/// Everything a live session printed, searchable (CSI-stripped, see
/// [`strip_csi`]) while it streams in.
struct Transcript<'a> {
    rx: &'a mut OutputReceiver,
    distro: String,
    raw: Vec<u8>,
    plain: Vec<u8>,
}

impl<'a> Transcript<'a> {
    fn new(rx: &'a mut OutputReceiver, distro: &str) -> Self {
        Self {
            rx,
            distro: distro.to_string(),
            raw: Vec::new(),
            plain: Vec::new(),
        }
    }

    /// Wait until one of `needles` appears in the CSI-stripped output at or
    /// after offset `from`; returns `(needle index, match offset)`. Panics on
    /// timeout with the raw transcript plus a non-interactive probe of the
    /// distro, so a failure says whether WSL itself works.
    async fn wait_any(&mut self, needles: &[&[u8]], from: usize) -> (usize, usize) {
        let deadline = tokio::time::Instant::now() + SESSION_TIMEOUT;
        loop {
            for (i, needle) in needles.iter().enumerate() {
                if let Some(pos) = self
                    .plain
                    .get(from..)
                    .and_then(|hay| hay.windows(needle.len()).position(|w| w == *needle))
                {
                    return (i, from + pos);
                }
            }
            let what = format!(
                "none of {:?}",
                needles
                    .iter()
                    .map(|n| String::from_utf8_lossy(n))
                    .collect::<Vec<_>>()
            );
            self.recv_more(deadline, &what).await;
        }
    }

    /// Append the next output chunk, or panic with `what` (what was awaited),
    /// the raw transcript and a non-interactive probe once `deadline` passes.
    async fn recv_more(&mut self, deadline: tokio::time::Instant, what: &str) {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        match tokio::time::timeout(remaining, self.rx.recv()).await {
            Ok(Some(chunk)) => {
                self.raw.extend_from_slice(&chunk);
                self.plain = strip_csi(&self.raw);
            }
            _ => panic!(
                "{what} appeared in the WSL session output:\n{:?}\n\n\
                 non-interactive probe of {}: {}",
                self.text(),
                self.distro,
                probe_distro(&self.distro)
            ),
        }
    }

    /// Read the init-script UUID that starts at offset `from` (right after the
    /// echoed path prefix). The echo can be split across PTY reads, so keep
    /// reading until the id is terminated rather than taking a fragment.
    async fn wait_for_init_uuid(&mut self, from: usize) -> String {
        let deadline = tokio::time::Instant::now() + SESSION_TIMEOUT;
        loop {
            match echoed_init_uuid(&self.plain[from..]) {
                EchoedUuid::Complete(uuid) => return uuid,
                EchoedUuid::Malformed(id) => panic!(
                    "init-script path not a UUID path: {id:?}\n{:?}",
                    self.text()
                ),
                EchoedUuid::Incomplete => {
                    self.recv_more(deadline, "no complete init-script UUID")
                        .await;
                }
            }
        }
    }

    async fn wait_for(&mut self, needle: &[u8], from: usize) -> usize {
        self.wait_any(&[needle], from).await.1
    }

    /// The raw transcript, for diagnostics.
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.raw).into_owned()
    }
}

/// Run a few commands in `distro` without a terminal and describe the result,
/// for failure messages: separates "WSL is broken" from "the session is".
fn probe_distro(distro: &str) -> String {
    let out = wsl_sh(
        distro,
        "echo ok; id; echo \"shell=$(getent passwd \"$(id -un)\" | cut -d: -f7)\"",
        &[],
    );
    let cwd = wsl_sh(distro, super::super::wsl_cwd::WSL_CWD_SCRIPT, &[]);
    format!(
        "{} stdout={:?} stderr={:?}; cwd probe: {:?}",
        out.status,
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr),
        String::from_utf8_lossy(&cwd.stdout)
    )
}

#[test]
fn strip_csi_removes_csi_but_keeps_text_and_osc() {
    let raw =
        b"# source /tmp/.termihub_i\x1b[?2004lnit-1 2>/dev/null\r\n\x1b]7;file:///root\x07\x1b[K";
    assert_eq!(
        strip_csi(raw),
        b"# source /tmp/.termihub_init-1 2>/dev/null\r\n\x1b]7;file:///root\x07".to_vec()
    );
    assert_eq!(strip_csi(b"tail\x1b[1;2"), b"tail".to_vec());
    // A read split right after ESC must not leak the ESC into the text.
    assert_eq!(strip_csi(b"init-9a70\x1b"), b"init-9a70".to_vec());
}

#[tokio::test]
async fn live_wsl_opt_in_hook_sources_init_script_self_cleans_and_tracks_cwd() {
    let Some(distro) = live_distro() else {
        return;
    };
    let _alive = KeepAlive::start(&distro);

    let mut wsl = Wsl::new();
    // Subscribe before connecting so no early output is lost.
    let mut rx = wsl.subscribe_output();
    // The typed setup is the opt-in command-marks path (#5013).
    wsl.connect(serde_json::json!({ "distribution": distro, "shellIntegration": true }))
        .await
        .expect("connect");
    // Wide enough that the echoed `source` line never wraps mid-path.
    wsl.resize(400, 50).expect("resize");
    let mut out = Transcript::new(&mut rx, &distro);

    // 1. Only the `source` line is injected; the script's own notice follows.
    let prefix = format!("source {INIT_SCRIPT_PREFIX}");
    let (which, at) = out.wait_any(&[prefix.as_bytes(), OOBE_PROMPT], 0).await;
    assert_eq!(
        which,
        0,
        "distribution {distro} is still in its first-launch user setup (OOBE), so the \
         session never reached a shell; create a default user or clear its RunOOBE \
         registry value:\n{:?}",
        out.text()
    );
    let uuid = out.wait_for_init_uuid(at + prefix.len()).await;
    let init_path = format!("{INIT_SCRIPT_PREFIX}{uuid}");
    let notice = b"# [termiHub] Shell integration: setting up OSC 7 CWD tracking";
    let after_notice = out.wait_for(notice, at).await;

    // 2. The hook from the sourced file is installed in the live shell.
    wsl.write(b"echo \"HOOK_$(type -t __termihub_osc7)_END\"\n")
        .expect("write");
    out.wait_for(b"HOOK_function_END", after_notice).await;

    // 3. The script removed itself after being sourced.
    let probe =
        format!("echo \"PROBE$((40+2))_$(test -e {init_path} && echo present || echo absent)\"\n");
    wsl.write(probe.as_bytes()).expect("write");
    let (which, after_probe) = out
        .wait_any(&[b"PROBE42_absent", b"PROBE42_present"], after_notice)
        .await;
    assert_eq!(which, 0, "init script {init_path} was not self-cleaned");

    // 4. CWD tracking: a `cd` produces an OSC 7 for the new directory.
    wsl.write(b"cd /usr/share\n").expect("write");
    out.wait_for(b"\x1b]7;file:///usr/share\x07", after_probe)
        .await;

    // 5. The setup body itself never reached the terminal (no direct injection).
    let text = out.text();
    assert!(
        !text.contains("__termihub_osc7(){"),
        "setup body was visible in the terminal (direct-injection fallback?):\n{text:?}"
    );

    wsl.disconnect().await.expect("disconnect");
}

/// A line appended to the distro user's `~/.bashrc` for one test (a stand-in
/// for a login banner / MOTD); removed again on drop.
struct BashrcLine {
    distro: String,
    line: String,
}

/// The distro user's `~/.bashrc`, without relying on `$HOME` under `--exec`.
const BASHRC: &str = "\"$(getent passwd \"$(id -un)\" | cut -d: -f6)/.bashrc\"";

impl BashrcLine {
    fn add(distro: &str, line: &str) -> Self {
        wsl_ok(
            distro,
            &format!("printf '\\n%s\\n' \"$1\" >> {BASHRC}"),
            &[line],
        );
        Self {
            distro: distro.to_string(),
            line: line.to_string(),
        }
    }
}

impl Drop for BashrcLine {
    fn drop(&mut self) {
        let _ = wsl_sh(
            &self.distro,
            &format!("f={BASHRC}; grep -vxF -- \"$1\" \"$f\" > \"$f.th\"; mv \"$f.th\" \"$f\""),
            &[&self.line],
        );
    }
}

/// Print what one cwd probe costs and returns (for the PR's measurements),
/// and whether `\\wsl.localhost` can read `/proc/<pid>/cwd` at all.
fn report_probe_cost(distro: &str) {
    use super::super::wsl_cwd::probe_args;
    for i in 0..3 {
        let started = std::time::Instant::now();
        let out = Command::new("wsl.exe")
            .args(probe_args(distro))
            .stdin(Stdio::null())
            .output()
            .expect("spawn probe");
        eprintln!(
            "cwd probe #{i}: {} ms, {}, stdout={:?} stderr={:?}",
            started.elapsed().as_millis(),
            out.status,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
    }
    let unc = format!("\\\\wsl.localhost\\{distro}\\proc\\1\\cwd");
    let started = std::time::Instant::now();
    eprintln!(
        "UNC read_link {unc}: {:?} in {} ms",
        std::fs::read_link(&unc),
        started.elapsed().as_millis()
    );
}

/// #5796: `exit 3` in a WSL session ends the session — the output channel
/// closes — and the backend reports the Linux shell's status, `3`, as the exit
/// code `wsl.exe` returned.
#[tokio::test]
async fn live_wsl_exit_reports_the_shell_exit_code() {
    let Some(distro) = live_distro() else {
        return;
    };
    let _alive = KeepAlive::start(&distro);

    let mut wsl = Wsl::new();
    let mut rx = wsl.subscribe_output();
    wsl.connect(serde_json::json!({ "distribution": distro }))
        .await
        .expect("connect");
    let mut out = Transcript::new(&mut rx, &distro);

    // The shell is up once termiHub reports its directory.
    out.wait_for(b"\x1b]7;file:///", 0).await;
    wsl.write(b"exit 3\n").expect("write");

    // The output ends on its own …
    let deadline = tokio::time::Instant::now() + SESSION_TIMEOUT;
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        match tokio::time::timeout(remaining, out.rx.recv()).await {
            Ok(Some(_)) => continue,
            Ok(None) => break,
            Err(_) => panic!("the session never ended after `exit 3`:\n{:?}", out.text()),
        }
    }
    // … and the status is known by then.
    assert_eq!(wsl.exit_code(), Some(3), "transcript:\n{:?}", out.text());
    assert!(!wsl.is_connected());
    wsl.disconnect().await.expect("disconnect");
}

/// #7000: a starting directory that does not exist inside the distribution
/// starts the shell in home instead of failing the launch, says so in the
/// terminal, and reports the fallback for the desktop's strip.
#[tokio::test]
async fn live_wsl_missing_starting_directory_starts_in_home() {
    let Some(distro) = live_distro() else {
        return;
    };
    let _alive = KeepAlive::start(&distro);

    let missing = "/no/such/dir/termihub-7000";
    let mut wsl = Wsl::new();
    let mut rx = wsl.subscribe_output();
    wsl.connect(serde_json::json!({
        "distribution": distro,
        "startingDirectory": missing,
    }))
    .await
    .expect("connect");
    let mut out = Transcript::new(&mut rx, &distro);

    // The notice comes first, then the shell is up in home.
    out.wait_for(
        b"starting directory /no/such/dir/termihub-7000 not found",
        0,
    )
    .await;
    out.wait_for(b"\x1b]7;file:///", 0).await;
    let fallback = wsl.directory_fallback().expect("the fallback is reported");
    assert_eq!(fallback.missing, missing);
    let home = fallback.started_in.expect("home is named");
    assert!(
        home.starts_with('/'),
        "home inside the distribution: {home:?}"
    );
    assert!(wsl.is_connected(), "transcript:\n{:?}", out.text());
    wsl.disconnect().await.expect("disconnect");
}

/// #5013: a default WSL session types nothing and changes nothing in the
/// distro shell, shows the shell's own startup output, and the file browser
/// still follows `cd` (OSC 7 added by termiHub from the shell's `/proc` cwd).
#[tokio::test]
async fn live_wsl_default_session_follows_cwd_with_nothing_typed() {
    let Some(distro) = live_distro() else {
        return;
    };
    let _alive = KeepAlive::start(&distro);
    let banner = format!("echo TH_BANNER_{}", std::process::id());
    let _rc = BashrcLine::add(&distro, &banner);
    report_probe_cost(&distro);

    let mut wsl = Wsl::new();
    let mut rx = wsl.subscribe_output();
    wsl.connect(serde_json::json!({ "distribution": distro }))
        .await
        .expect("connect");
    wsl.resize(400, 50).expect("resize");
    let mut out = Transcript::new(&mut rx, &distro);

    // 1. The shell's own startup output is shown.
    let shown = &banner["echo ".len()..];
    let (which, at) = out.wait_any(&[shown.as_bytes(), OOBE_PROMPT], 0).await;
    assert_eq!(which, 0, "never reached a shell:\n{:?}", out.text());

    // 2. The start directory (wsl.exe's, translated from the Windows cwd) and
    //    a `cd` are followed without a hook.
    out.wait_for(b"\x1b]7;file:///", at).await;
    wsl.write(b"cd /usr/share\n").expect("write");
    let after_cd = out.wait_for(b"\x1b]7;file:///usr/share\x07", at).await;

    // 3. Nothing of termiHub's is in the shell: history, environment,
    //    functions, PROMPT_COMMAND, PS1. (Patterns are bracketed so the typed
    //    line itself never matches.)
    wsl.write(
        concat!(
            "echo \"CHK$((40+2))",
            "_h$(history | grep -c -e '__termih[u]b' -e '[.]termihub[_]init')",
            "_e$(env | grep -c -e '^TERMIH[U]B' -e '^PROMPT_COMMAN[D]=')",
            "_f$(compgen -A function | grep -c -i 'termih[u]b')",
            "_p$(printf %s \"$PROMPT_COMMAND\" | grep -c -e 'termih[u]b' -e '7[;]file')",
            "_s$(printf %s \"$PS1\" | grep -c '13[3];')",
            "_E\"\"ND\"\n"
        )
        .as_bytes(),
    )
    .expect("write");
    let (which, _) = out
        .wait_any(&[b"CHK42_h0_e0_f0_p0_s0_END", b"_END"], after_cd)
        .await;
    assert_eq!(which, 0, "the shell was changed:\n{:?}", out.text());

    // 4. No setup text ever reached the terminal.
    let text = out.text();
    for needle in ["termihub_init", "[termiHub]", "__termihub", "source /tmp"] {
        assert!(
            !text.contains(needle),
            "setup text {needle:?} reached the terminal:\n{text:?}"
        );
    }
    wsl.disconnect().await.expect("disconnect");
}

/// Prompt of a distribution's first-launch user setup (OOBE). An interactive
/// session that shows it never reaches a shell.
const OOBE_PROMPT: &[u8] = b"Enter new UNIX username";

/// Prefix of every per-session init-script path.
const INIT_SCRIPT_PREFIX: &str = super::super::wsl_init_script::INIT_SCRIPT_PATH_PREFIX;

// ---------------------------------------------------------------------------
// #3567 — queued Windows <-> WSL folder copy through the local transfer queue
// ---------------------------------------------------------------------------

#[cfg(feature = "local-transfer")]
mod queued_copy {
    use std::path::Path;
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::files::transfer::local::{
        partial_path, DIRECT_COPY_MAX_BYTES, LOCAL_TRANSFER_SESSION,
    };
    use crate::files::transfer::local_folder::{
        lay_out_folder_copy, plan_folder_copy, run_local_transfer_in_group, FolderCopyLimits,
    };
    use crate::files::transfer::{
        ProgressSink, TransferDirection, TransferPhase, TransferProgress, TransferRegistry,
        TransferStateTag,
    };

    /// Deterministic, non-repeating-per-chunk test content.
    fn content(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    /// Copy the folder `src` to `dest` the way the desktop's folder paste does:
    /// plan, lay out (small files directly), then run every large file through
    /// the queue. Asserts the large file really was queued and completed.
    async fn queued_folder_copy(src: &Path, dest: &Path) {
        let plan = plan_folder_copy(src, &FolderCopyLimits::default()).expect("plan");
        assert_eq!(
            plan.queued.len(),
            1,
            "the big file must go through the queue"
        );
        lay_out_folder_copy(src, dest, &plan).expect("lay out");

        let registry = TransferRegistry::new();
        let ids: Vec<String> = (0..plan.queued.len())
            .map(|_| uuid::Uuid::new_v4().to_string())
            .collect();
        let group: Arc<[String]> = ids.iter().cloned().collect();
        for (file, id) in plan.queued.iter().zip(&ids) {
            let from = src.join(&file.rel).to_string_lossy().into_owned();
            let to = dest.join(&file.rel).to_string_lossy().into_owned();
            let handle = registry.enqueue(
                id,
                LOCAL_TRANSFER_SESSION,
                TransferDirection::Download,
                "big.bin",
                &to,
                file.size,
            );
            let phases = Arc::new(Mutex::new(Vec::new()));
            let rec = phases.clone();
            let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
                rec.lock().expect("lock").push(p.phase);
            });
            run_local_transfer_in_group(
                from,
                to.clone(),
                handle.clone(),
                registry.clone(),
                sink,
                group.clone(),
                0,
            )
            .await;
            assert_eq!(
                handle.state().tag(),
                TransferStateTag::Completed,
                "queued copy to {to} did not complete: {:?}",
                handle.snapshot()
            );
            assert_eq!(handle.snapshot().transferred, file.size);
            assert_eq!(
                phases.lock().expect("lock").last(),
                Some(&TransferPhase::Done)
            );
            assert!(
                !partial_path(&to, id).exists(),
                "temp file left behind for {to}"
            );
        }
    }

    #[tokio::test]
    async fn live_wsl_queued_folder_copy_round_trips_windows_and_wsl() {
        let Some(distro) = live_distro() else {
            return;
        };
        let _alive = KeepAlive::start(&distro);
        let scratch = Scratch::new(&distro);

        let win = tempfile::tempdir().expect("tempdir");
        let src = win.path().join("src");
        std::fs::create_dir_all(src.join("nested")).expect("mkdir");
        std::fs::write(src.join("small.txt"), b"small file").expect("write");
        let big = content(usize::try_from(DIRECT_COPY_MAX_BYTES).expect("fits") + 4097);
        std::fs::write(src.join("nested/big.bin"), &big).expect("write");

        // Windows -> WSL, through the `//wsl$/<distro>/…` path the frontend uses.
        let wsl_dest = format!("//wsl$/{distro}{}/copy", scratch.path);
        queued_folder_copy(&src, Path::new(&wsl_dest)).await;

        // Verify from inside the distribution, not back over the same share.
        let linux_copy = format!("{}/copy", scratch.path);
        let small = wsl_ok(&distro, "cat \"$1/small.txt\"", &[&linux_copy]);
        assert_eq!(small, b"small file");
        let copied = wsl_ok(&distro, "cat \"$1/nested/big.bin\"", &[&linux_copy]);
        assert!(
            copied == big,
            "big file corrupted on the Windows -> WSL copy"
        );

        // WSL -> Windows.
        let back = win.path().join("back");
        queued_folder_copy(Path::new(&wsl_dest), &back).await;
        assert_eq!(
            std::fs::read(back.join("small.txt")).expect("read"),
            b"small file"
        );
        let returned = std::fs::read(back.join("nested").join("big.bin")).expect("read");
        assert!(
            returned == big,
            "big file corrupted on the WSL -> Windows copy"
        );
    }
}
