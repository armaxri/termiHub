//! Resize, then type a line: does every byte reach the shell? (#6078)
//!
//! The measurement and the report are in `common/resize_input.rs`; this file
//! runs them against the two sessions the nightly lost a first character in:
//!
//! - `local_bash_resize_then_type`: shells in a local pseudoterminal through
//!   the production spawner (on Windows ConPTY), so the session is ConPTY plus
//!   the shell and nothing of the app. On Windows these are every MSYS bash
//!   the runner has (Git Bash, MSYS2 UCRT64 bash, and MSYS2 bash on an
//!   up-to-date runtime when `TERMIHUB_TEST_MSYS2_UPDATED_ROOT` names one),
//!   each with its `msys-2.0.dll` path and runtime version, and two programs
//!   that read the console without MSYS as the control: cmd.exe and pwsh.
//!   Each is then also measured in a bare pseudoconsole without flags
//!   (`common/raw_conpty.rs`); `TERMIHUB_RESIZE_INPUT_FLAG_GRID=1` adds every
//!   flag set and the sideloaded OpenConsole host (when
//!   `TERMIHUB_TEST_CONPTY_DIR` holds it), which the third lane run found
//!   all lose bytes alike. After the reports, one table lists every session,
//!   and a conclusion line says which #6078 outcome the run shows: only MSYS
//!   loses bytes (and whether a newer runtime fixes it), or ConPTY does.
//!   Each MSYS bash runs through the production spawner twice: without the
//!   resize nudge (the control, expected to lose bytes) and as the app spawns
//!   it (a nudge record written right after each resize, before any input,
//!   `local_shell_resize_nudge`). A `#6078 mitigation:` line says whether the
//!   nudged sessions lost a byte; only the unmitigated MSYS sessions may lose
//!   one without failing;
//! - `ssh_resize_then_type`: the login shell of the native sshd fixture over
//!   the production SSH backend (the Windows SSH Host lane's `bash` leg sets
//!   Git Bash as the OpenSSH DefaultShell), twice (#6364): without the SSH
//!   resize nudge (the control, allowed to lose bytes) and as the app
//!   connects (the nudge behind each `window-change` to a Windows OpenSSH
//!   host, `backends::ssh::resize_nudge`). Each session runs the base grid
//!   (one row or column, as the local leg; it lost 0 of 80 over SSH in three
//!   runs) and an app-like grid: columns and rows by several cells, as two
//!   `window-change`s back to back, at 0, 250 and 500 ms, four times the
//!   rounds (nightly 47037918720 lost a key typed 244 ms after such a
//!   resize). A probe session first prints (`#6364 ssh probe:`) the shell's
//!   terminal and runtime, its size before and after a resize, and what the
//!   host sent back right after it. `#6364 ssh mitigation:` lines (both
//!   grids, then each) say whether the nudged session lost a byte, and how
//!   often the shell printed the nudge as text (its ConPTY did not take it
//!   as a key-up). Two knobs serve the stress dispatch of the Windows SSH
//!   Host lane (#6364): `TERMIHUB_RESIZE_INPUT_SSH_WAITS_MS` (comma list)
//!   replaces the app-like grid's waits, and
//!   `TERMIHUB_RESIZE_INPUT_SSH_LOAD=sftp-transfer` runs a large SFTP upload
//!   to the same sshd during both measured sessions (`common/sftp_load.rs`),
//!   as the nightly's transfer did; a `#6364 ssh load:` line says what it
//!   moved.
//!
//! Each prints its report (`--show-output`) and fails when a round lost bytes
//! or got no answer. Opt-in with `TERMIHUB_RESIZE_INPUT_REPRO=1`; the Windows
//! SSH Host lane runs both.
#![cfg(any(feature = "ssh", feature = "local-shell"))]

mod common;

#[path = "common/resize_input.rs"]
mod resize_input;

#[cfg(all(windows, feature = "local-shell"))]
#[path = "common/raw_conpty.rs"]
mod raw_conpty;

#[cfg(feature = "ssh")]
#[path = "common/sftp_load.rs"]
mod sftp_load;

use resize_input::{enabled_rounds, run_rounds, wait_ready, Output, Report, Session};

/// Print every report and then `trailer` (the summary table and the
/// conclusion), then fail when a round of a gating report did not run its
/// line whole: one session's failure must not hide the others' tables. The
/// unmitigated MSYS sessions are the controls (#6078): they are expected to
/// lose bytes and do not gate.
fn assert_whole(reports: &[(Report, bool)], trailer: &str) {
    for (report, _) in reports {
        println!("{}", report.render());
    }
    if !trailer.is_empty() {
        println!("{trailer}");
    }
    let failed: Vec<String> = reports
        .iter()
        .filter(|(_, gates)| *gates)
        .map(|(r, _)| r)
        .filter(|r| !r.failures().is_empty())
        .map(|r| format!("{}: {} of {}", r.label, r.failures().len(), r.rounds.len()))
        .collect();
    assert!(
        failed.is_empty(),
        "rounds that did not run their line whole (#6078): {failed:?}; see the reports above"
    );
}

#[cfg(feature = "local-shell")]
mod local {
    use std::collections::HashMap;
    use std::io::{Read, Write};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    use termihub_core::backends::local_shell::{MsysResizeNudge, NativeLocalShellSpawner};
    use termihub_core::session::shell::ShellCommand;

    use super::resize_input::{conclusion, mitigation, summary_table, Group, Row, Tally};
    use super::*;

    /// An up-to-date MSYS2 installed beside the image's (`setup-msys2` in the
    /// lane): its root, holding `usr\bin\bash.exe`.
    const UPDATED_MSYS2_ENV: &str = "TERMIHUB_TEST_MSYS2_UPDATED_ROOT";

    /// What reads a session's input.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Family {
        /// A bash on the MSYS runtime the runner image has.
        Msys,
        /// MSYS2 bash on an up-to-date runtime, installed beside the image's.
        MsysUpdated,
        /// A program that reads the console without MSYS: the control.
        Native,
    }

    /// How a session's input is written after a resize (#6078).
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Hold {
        /// A bare pseudoconsole (`common/raw_conpty.rs`, Windows only):
        /// never held.
        #[cfg_attr(not(windows), allow(dead_code))]
        Bare,
        /// The production spawner with the nudge turned off: the control.
        Unmitigated,
        /// The production spawner as the app spawns it
        /// ([`MsysResizeNudge::Detect`]).
        Production,
    }

    impl Hold {
        fn policy(self) -> MsysResizeNudge {
            match self {
                Self::Bare | Self::Unmitigated => MsysResizeNudge::Off,
                Self::Production => MsysResizeNudge::Detect,
            }
        }
    }

    /// A measured session: its shell, how its input was held, its report.
    struct Measured<'a> {
        shell: &'a Shell,
        hold: Hold,
        report: Report,
    }

    impl Measured<'_> {
        /// An MSYS session the mitigation nudged.
        fn mitigated(&self) -> bool {
            self.shell.family != Family::Native && self.hold == Hold::Production
        }

        /// Its losses fail the test: all but the unmitigated MSYS controls.
        fn gates(&self) -> bool {
            self.shell.family == Family::Native || self.mitigated()
        }
    }

    /// A shell to measure.
    struct Shell {
        label: String,
        program: String,
        args: Vec<String>,
        env: Vec<(String, String)>,
        family: Family,
        /// The MSYS runtime version (`uname -r`), for an MSYS bash.
        runtime: Option<String>,
        /// What reads the input, for the summary table.
        reader: String,
    }

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    const BASH_ARGS: [&str; 3] = ["--noprofile", "--norc", "-i"];

    fn bash(label: &str, program: &str, env: &[(&str, &str)], family: Family) -> Shell {
        Shell {
            label: label.to_owned(),
            program: program.to_owned(),
            args: strings(&BASH_ARGS),
            env: env
                .iter()
                .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
                .collect(),
            family,
            runtime: None,
            reader: String::new(),
        }
    }

    const UCRT64: [(&str, &str); 2] = [("MSYSTEM", "UCRT64"), ("CHERE_INVOKING", "1")];

    /// The shells this machine has. On Windows: the MSYS bashes of the
    /// image, MSYS2 bash on an up-to-date runtime when the lane installed
    /// one, and two programs that read the console without MSYS, as the
    /// control (#6078): cmd.exe, whose line is edited by the console host
    /// itself (cooked input), and pwsh, whose PSReadLine reads key events
    /// as bash's MSYS console layer does.
    fn shells() -> Vec<Shell> {
        let mut candidates = Vec::new();
        if cfg!(windows) {
            candidates.push(bash(
                "Git Bash",
                r"C:\Program Files\Git\usr\bin\bash.exe",
                &[],
                Family::Msys,
            ));
            candidates.push(bash(
                "MSYS2 UCRT64 bash",
                r"C:\msys64\usr\bin\bash.exe",
                &UCRT64,
                Family::Msys,
            ));
            match std::env::var(UPDATED_MSYS2_ENV) {
                Ok(root) if !root.is_empty() => {
                    let program = Path::new(&root).join(r"usr\bin\bash.exe");
                    candidates.push(bash(
                        "MSYS2 UCRT64 bash, up-to-date runtime",
                        &program.display().to_string(),
                        &UCRT64,
                        Family::MsysUpdated,
                    ));
                }
                _ => println!(
                    "MSYS2 bash on an up-to-date runtime: {UPDATED_MSYS2_ENV} not set, \
                     not measured"
                ),
            }
            let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
            candidates.push(Shell {
                label: "cmd.exe".into(),
                program: format!(r"{system_root}\System32\cmd.exe"),
                // No AutoRun commands; the prompt is `$ `, like bash's.
                args: strings(&["/D"]),
                env: vec![("PROMPT".into(), "$$$S".into())],
                family: Family::Native,
                runtime: None,
                reader: "no MSYS: cmd.exe, cooked console input".into(),
            });
            match on_path("pwsh.exe") {
                Some(pwsh) => candidates.push(Shell {
                    label: "pwsh".into(),
                    program: pwsh.display().to_string(),
                    // PowerShell joins the words after -Command into one
                    // command (no argument needs quoting). Nothing is saved
                    // to the user's PSReadLine history.
                    args: strings(&[
                        "-NoLogo",
                        "-NoProfile",
                        "-NoExit",
                        "-Command",
                        "Set-PSReadLineOption",
                        "-HistorySaveStyle",
                        "SaveNothing",
                        "-PredictionSource",
                        "None",
                    ]),
                    env: vec![],
                    family: Family::Native,
                    runtime: None,
                    reader: "no MSYS: pwsh + PSReadLine, key-event input".into(),
                }),
                None => println!("pwsh: pwsh.exe not on PATH, not measured"),
            }
        } else {
            let mut sh = bash("bash", "/bin/bash", &[], Family::Native);
            sh.reader = "bash, native pty".into();
            candidates.push(sh);
        }
        candidates
            .into_iter()
            .filter(|shell| {
                let there = Path::new(&shell.program).is_file();
                if !there {
                    println!("{}: {} not found, not measured", shell.label, shell.program);
                }
                there
            })
            .map(|mut shell| {
                if shell.family != Family::Native {
                    describe_runtime(&mut shell);
                }
                println!(
                    "{}: {}; reads the input: {}",
                    shell.label, shell.program, shell.reader
                );
                shell
            })
            .collect()
    }

    fn on_path(exe: &str) -> Option<PathBuf> {
        let path = std::env::var_os("PATH")?;
        std::env::split_paths(&path)
            .map(|dir| dir.join(exe))
            .find(|p| p.is_file())
    }

    /// The MSYS runtime an MSYS bash runs on: `msys-2.0.dll` beside it and
    /// its version (`uname -r`, e.g. `3.5.4-0bc1222b.x86_64`).
    fn describe_runtime(shell: &mut Shell) {
        let dll = Path::new(&shell.program)
            .parent()
            .map(|dir| dir.join("msys-2.0.dll"));
        let dll = match dll {
            Some(dll) if dll.is_file() => dll.display().to_string(),
            Some(dll) => format!("{} (missing)", dll.display()),
            None => "msys-2.0.dll (not located)".to_owned(),
        };
        // A scratch HOME: nothing of the user's is read or written.
        let scratch = tempfile::tempdir().expect("scratch HOME");
        let version = std::process::Command::new(&shell.program)
            .args(["--noprofile", "--norc", "-c", "uname -r"])
            .envs(shell.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            .env("HOME", scratch.path())
            .output()
            .ok()
            .filter(|out| out.status.success())
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
            .filter(|v| !v.is_empty());
        shell.reader = format!(
            "MSYS runtime {} ({dll})",
            version.as_deref().unwrap_or("of unknown version")
        );
        shell.runtime = version;
    }

    /// The environment and cwd every session of a shell gets.
    struct Setup {
        vars: HashMap<String, String>,
        /// Holds the cwd and HISTFILE (never the user's history).
        scratch: tempfile::TempDir,
    }

    fn setup(env: &[(String, String)]) -> Setup {
        let mut vars: HashMap<String, String> = env.iter().cloned().collect();
        vars.insert("TERM".into(), "xterm-256color".into());
        vars.insert("PS1".into(), "$ ".into());
        let scratch = tempfile::tempdir().unwrap();
        // Nothing of the user's is read or written.
        for key in ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"] {
            vars.insert(key.into(), scratch.path().display().to_string());
        }
        vars.insert(
            "HISTFILE".into(),
            scratch.path().join("history").display().to_string(),
        );
        Setup { vars, scratch }
    }

    /// Wait for the shell, run the rounds, report. A shell that never
    /// answers is left out with a note, so the other sessions still report.
    fn run(label: &str, session: &Session<'_>, rounds: usize) -> Option<Report> {
        if !wait_ready(session) {
            println!("{label}: never answered `echo QXready`, not measured");
            return None;
        }
        Some(run_rounds(label, session, rounds))
    }

    /// The shell through the production spawner (portable-pty), nudged
    /// after a resize as `hold` says.
    fn measure(shell: &Shell, hold: Hold, rounds: usize) -> Option<Report> {
        let setup = setup(&shell.env);
        let command = ShellCommand {
            program: shell.program.clone(),
            args: shell.args.clone(),
            env: setup.vars.clone(),
            cwd: Some(setup.scratch.path().to_path_buf()),
            cols: 120,
            rows: 30,
        };
        let spawned = NativeLocalShellSpawner
            .spawn_with_resize_nudge(&command, hold.policy())
            .unwrap_or_else(|e| panic!("spawn {}: {e}", shell.program));
        let output = Output::default();
        let sink = output.clone();
        let mut reader = spawned.reader;
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    return;
                }
                sink.push(&buf[..n]);
            }
        });
        let writer = Mutex::new(spawned.writer);
        let write = |data: &[u8]| {
            let mut w = writer.lock().unwrap();
            w.write_all(data).expect("write to the shell");
            w.flush().expect("flush to the shell");
        };
        let resize = |cols: u16, rows: u16| (spawned.resize)(cols, rows).expect("resize");
        let session = Session {
            write: &write,
            resize: &resize,
            output,
            enter: "\r",
        };
        let held = if hold.policy().applies_to(&shell.program) {
            "nudge after a resize"
        } else {
            "no resize nudge"
        };
        let label = match hold {
            Hold::Production => {
                format!("local {}, production spawner ({held})", shell.label)
            }
            _ => format!(
                "local {}, production spawner, {hold:?} ({held})",
                shell.label
            ),
        };
        let report = run(&label, &session, rounds);
        (spawned.kill)();
        report
    }

    /// The tally and runtimes of the measured sessions `pick` chooses.
    fn group_of(measured: &[Measured<'_>], pick: impl Fn(&Measured<'_>) -> bool) -> Option<Group> {
        let of: Vec<&Measured<'_>> = measured.iter().filter(|m| pick(m)).collect();
        if of.is_empty() {
            return None;
        }
        let tally = of
            .iter()
            .fold(Tally::default(), |t, m| t.add(m.report.tally()));
        let mut runtimes: Vec<String> = of.iter().filter_map(|m| m.shell.runtime.clone()).collect();
        runtimes.sort();
        runtimes.dedup();
        Some(Group { tally, runtimes })
    }

    /// The unmitigated sessions of `family`, for the cause's conclusion.
    fn group(measured: &[Measured<'_>], family: Family) -> Option<Group> {
        group_of(measured, |m| m.shell.family == family && !m.mitigated())
    }

    /// The MSYS sessions through the production spawner nudged as `hold`.
    fn msys_group(measured: &[Measured<'_>], hold: Hold) -> Option<Group> {
        group_of(measured, |m| {
            m.shell.family != Family::Native && m.hold == hold
        })
    }

    /// How the production spawner measures `shell`: an MSYS bash without
    /// the nudge (the control) and as the app spawns it; any other program
    /// as the app spawns it (no nudge).
    fn holds(shell: &Shell) -> &'static [Hold] {
        if shell.family == Family::Native {
            &[Hold::Production]
        } else {
            &[Hold::Unmitigated, Hold::Production]
        }
    }

    #[test]
    fn local_bash_resize_then_type() {
        let Some(rounds) = enabled_rounds() else {
            return;
        };
        let shells = shells();
        assert!(!shells.is_empty(), "no shell to measure on this machine");
        // The production spawner first: portable-pty loads its ConPTY host
        // once per process, on its first spawn, and must find the inbox one
        // (no `conpty.dll` is loaded yet), as in every other core test.
        #[allow(unused_mut)]
        let mut measured: Vec<Measured<'_>> = shells
            .iter()
            .flat_map(|shell| holds(shell).iter().map(move |hold| (shell, *hold)))
            .filter_map(|(shell, hold)| {
                measure(shell, hold, rounds).map(|report| Measured {
                    shell,
                    hold,
                    report,
                })
            })
            .collect();
        assert!(!measured.is_empty(), "no shell answered");
        #[cfg(windows)]
        for shell in &shells {
            for report in raw::measure_variants(shell, rounds) {
                measured.push(Measured {
                    shell,
                    hold: Hold::Bare,
                    report,
                });
            }
        }
        let rows: Vec<Row<'_>> = measured
            .iter()
            .map(|m| Row {
                reader: m.shell.reader.clone(),
                report: &m.report,
            })
            .collect();
        let trailer = format!(
            "{}{}\n{}",
            summary_table(&rows),
            conclusion(
                group(&measured, Family::Msys).as_ref(),
                group(&measured, Family::Native).as_ref(),
                group(&measured, Family::MsysUpdated).as_ref(),
            ),
            mitigation(
                msys_group(&measured, Hold::Unmitigated).as_ref(),
                &[(
                    "production (nudge, no hold)",
                    msys_group(&measured, Hold::Production).as_ref()
                )],
            )
        );
        let reports: Vec<(Report, bool)> = measured
            .into_iter()
            .map(|m| {
                let gates = m.gates();
                (m.report, gates)
            })
            .collect();
        assert_whole(&reports, &trailer);
    }

    /// The bare-pseudoconsole variants (Windows only, see the file doc).
    #[cfg(windows)]
    mod raw {
        use std::path::PathBuf;

        use super::super::raw_conpty::{
            Host, RawConpty, Spawn, INHERIT_CURSOR, PORTABLE_PTY_FLAGS, RESIZE_QUIRK,
            WIN32_INPUT_MODE,
        };
        use super::*;

        /// The staged `conpty.dll` + `OpenConsole.exe` (fetch-conpty.sh).
        const CONPTY_DIR_ENV: &str = "TERMIHUB_TEST_CONPTY_DIR";
        /// `1`: every flag and host variant, not only the bare inbox one.
        const FLAG_GRID_ENV: &str = "TERMIHUB_RESIZE_INPUT_FLAG_GRID";

        /// Each variant changes one thing against portable-pty's session.
        /// By default only the bare inbox pseudoconsole without flags: the
        /// third lane run (#6078) found every flag set and both hosts lose
        /// bytes alike, so the full grid is opt-in.
        fn variants() -> Vec<(Host, u32)> {
            if std::env::var(FLAG_GRID_ENV).ok().as_deref() != Some("1") {
                return vec![(Host::Inbox, 0)];
            }
            vec![
                // The same flags and host as portable-pty: does the bare
                // session lose bytes like the production one?
                (Host::Inbox, PORTABLE_PTY_FLAGS),
                (Host::Inbox, PORTABLE_PTY_FLAGS & !INHERIT_CURSOR),
                (Host::Inbox, PORTABLE_PTY_FLAGS & !WIN32_INPUT_MODE),
                (Host::Inbox, PORTABLE_PTY_FLAGS & !RESIZE_QUIRK),
                (Host::Inbox, 0),
                (Host::OpenConsole, PORTABLE_PTY_FLAGS),
                (Host::OpenConsole, 0),
            ]
        }

        fn flag_names(flags: u32) -> String {
            let names: Vec<&str> = [
                (INHERIT_CURSOR, "INHERIT_CURSOR"),
                (RESIZE_QUIRK, "RESIZE_QUIRK"),
                (WIN32_INPUT_MODE, "WIN32_INPUT_MODE"),
            ]
            .into_iter()
            .filter(|(bit, _)| flags & bit != 0)
            .map(|(_, name)| name)
            .collect();
            if names.is_empty() {
                "no flags".to_owned()
            } else {
                names.join("|")
            }
        }

        pub(super) fn measure_variants(shell: &Shell, rounds: usize) -> Vec<Report> {
            // Empty when the lane could not stage it.
            let conpty_dir = std::env::var_os(CONPTY_DIR_ENV)
                .filter(|dir| !dir.is_empty())
                .map(PathBuf::from);
            let mut reports = Vec::new();
            for (host, flags) in variants() {
                let label = format!(
                    "local {}, bare ConPTY, {host:?} host, {}",
                    shell.label,
                    flag_names(flags)
                );
                if host == Host::OpenConsole && conpty_dir.is_none() {
                    println!("{label}: {CONPTY_DIR_ENV} not set, not measured");
                    continue;
                }
                reports.extend(measure_one(
                    &label,
                    shell,
                    host,
                    conpty_dir.as_deref(),
                    flags,
                    rounds,
                ));
            }
            reports
        }

        fn measure_one(
            label: &str,
            shell: &Shell,
            host: Host,
            conpty_dir: Option<&std::path::Path>,
            flags: u32,
            rounds: usize,
        ) -> Option<Report> {
            let setup = setup(&shell.env);
            let env: Vec<(String, String)> = setup.vars.clone().into_iter().collect();
            let args: Vec<&str> = shell.args.iter().map(String::as_str).collect();
            let spawn = Spawn {
                program: &shell.program,
                args: &args,
                env: &env,
                cwd: setup.scratch.path(),
                cols: 120,
                rows: 30,
            };
            let mut pty = RawConpty::spawn(host, conpty_dir, flags, &spawn)
                .unwrap_or_else(|e| panic!("{label}: {e}"));
            let output = Output::default();
            let sink = output.clone();
            pty.read_into(move |chunk| sink.push(chunk));
            let write = |data: &[u8]| pty.write(data);
            let resize = |cols: u16, rows: u16| pty.resize(cols, rows);
            let session = Session {
                write: &write,
                resize: &resize,
                output,
                enter: "\r",
            };
            run(label, &session, rounds)
        }
    }
}

#[cfg(feature = "ssh")]
mod ssh {
    use std::time::{Duration, Instant};

    use termihub_core::backends::ssh::connector::RusshSshConnector;
    use termihub_core::backends::ssh::resize_nudge::SshResizeNudge;
    use termihub_core::backends::ssh::Ssh;
    use termihub_core::connection::ConnectionType;

    use super::*;
    use crate::common;
    use crate::common::require_native_sshd;
    use resize_input::{mitigation, run_grid, Group, ResizeKind, MITIGATION_PREFIX};

    /// The prefix of the SSH mitigation line (the lane copies it out, #6364).
    const SSH_MITIGATION_PREFIX: &str = "#6364 ssh mitigation:";

    /// The prefix of the probe's lines: what the host's shell and console
    /// made of a resize, before any round (#6364).
    const SSH_PROBE_PREFIX: &str = "#6364 ssh probe:";

    /// What of the resize nudge's text would show if the host's ConPTY did
    /// not take it as a key-up record but passed it to the shell as text.
    const NUDGE_TEXT: &str = "42;0;0;0;1_";

    /// The waits of the app-like grid (#6364): right away, the app's input
    /// hold after a resize (`RESIZE_REDRAW_WAIT_MS`, 250 ms: nightly
    /// 47037918720 typed 244 ms after the `window-change`) and twice that.
    const APP_WAITS_MS: [u64; 3] = [0, 250, 500];

    /// The app-like grid runs this many times the base grid's rounds per
    /// wait: three runs of the base grid lost 0 of 80 over SSH, so a loss
    /// rarer than locally (one resize in eight) needs more rounds to show.
    const APP_ROUNDS_FACTOR: usize = 4;

    /// Replaces [`APP_WAITS_MS`] (comma-separated milliseconds), e.g. `250`
    /// to type only where the nightly typed (#6364 stress dispatch).
    const SSH_WAITS_ENV: &str = "TERMIHUB_RESIZE_INPUT_SSH_WAITS_MS";

    /// The prefix of the load's lines: what the concurrent SFTP upload moved
    /// while a session was measured (#6364).
    const SSH_LOAD_PREFIX: &str = "#6364 ssh load:";

    /// The waits in `value` (the [`SSH_WAITS_ENV`] value), or the default
    /// [`APP_WAITS_MS`] when it is unset or blank. A value that is not a
    /// comma list of milliseconds up to 10 s is refused.
    fn parse_waits(value: Option<&str>) -> Result<Vec<u64>, String> {
        let Some(text) = value.map(str::trim).filter(|t| !t.is_empty()) else {
            return Ok(APP_WAITS_MS.to_vec());
        };
        text.split(',')
            .map(|part| match part.trim().parse::<u64>() {
                Ok(ms) if ms <= 10_000 => Ok(ms),
                _ => Err(format!(
                    "{SSH_WAITS_ENV}={text:?}: expected a comma list of milliseconds (0..=10000)"
                )),
            })
            .collect()
    }

    #[test]
    fn waits_default_to_the_app_grid_and_take_a_comma_list() {
        assert_eq!(parse_waits(None).unwrap(), APP_WAITS_MS.to_vec());
        assert_eq!(parse_waits(Some(" ")).unwrap(), APP_WAITS_MS.to_vec());
        assert_eq!(parse_waits(Some("250")).unwrap(), vec![250]);
        assert_eq!(
            parse_waits(Some("200, 250,300")).unwrap(),
            vec![200, 250, 300]
        );
        assert!(parse_waits(Some("250ms")).is_err());
        assert!(parse_waits(Some("20000")).is_err());
    }

    #[test]
    fn the_load_is_sftp_transfer_or_none() {
        use crate::sftp_load::wants_sftp_load;
        assert_eq!(wants_sftp_load(None), Ok(false));
        assert_eq!(wants_sftp_load(Some("none")), Ok(false));
        assert_eq!(wants_sftp_load(Some("sftp-transfer")), Ok(true));
        assert!(wants_sftp_load(Some("sftp")).is_err());
    }

    #[test]
    fn the_load_uploads_into_the_scratch_home_when_there_is_one() {
        use crate::sftp_load::{remote_path, REMOTE_NAME};
        assert_eq!(remote_path(None), REMOTE_NAME);
        assert_eq!(remote_path(Some("")), REMOTE_NAME);
        assert_eq!(
            remote_path(Some("/tmp/h/")),
            format!("/tmp/h/{REMOTE_NAME}")
        );
    }

    /// What one stress dispatch asked for (#6364): the app-like grid's
    /// waits and whether the SFTP load runs.
    #[derive(Clone)]
    struct Knobs {
        waits: Vec<u64>,
        sftp_load: bool,
    }

    impl Knobs {
        fn from_env() -> Self {
            let waits = parse_waits(std::env::var(SSH_WAITS_ENV).ok().as_deref())
                .unwrap_or_else(|e| panic!("{e}"));
            let sftp_load = crate::sftp_load::wants_sftp_load(
                std::env::var(crate::sftp_load::LOAD_ENV).ok().as_deref(),
            )
            .unwrap_or_else(|e| panic!("{e}"));
            Self { waits, sftp_load }
        }
    }

    /// The login shell over SSH twice (#6364): without the resize nudge (the
    /// control, which may lose bytes on a Windows OpenSSH host into Git Bash)
    /// and as the app connects (the nudge behind each `window-change` when
    /// the host is Windows OpenSSH, nothing on any other host). Each session
    /// runs the base grid (one row or column, as the local leg) and the
    /// app-like grid (columns and rows by several cells, as two
    /// `window-change`s back to back, at the waits around the app's input
    /// hold). A probe session first prints what the host made of a resize.
    /// Only the production session gates, and it also fails when the nudge
    /// came back as text.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn ssh_resize_then_type() {
        let Some(rounds) = enabled_rounds() else {
            return;
        };
        let sshd = require_native_sshd!();
        let knobs = Knobs::from_env();
        probe(&sshd).await;
        let control = measure(&sshd, SshResizeNudge::Off, rounds, &knobs).await;
        let production = measure(&sshd, SshResizeNudge::Detect, rounds, &knobs).await;
        let group = |reports: &[&Report]| Group {
            tally: reports
                .iter()
                .fold(Default::default(), |t: resize_input::Tally, r| {
                    t.add(r.tally())
                }),
            runtimes: Vec::new(),
        };
        let line = |name: &str, control: &[&Report], production: &[&Report]| {
            mitigation(
                Some(&group(control)),
                &[(
                    &format!("production (nudge on a Windows OpenSSH host), {name}"),
                    Some(&group(production)),
                )],
            )
            .replacen(MITIGATION_PREFIX, SSH_MITIGATION_PREFIX, 1)
        };
        let lines = [
            line(
                "both grids",
                &[&control.grid, &control.app],
                &[&production.grid, &production.app],
            ),
            line("base grid", &[&control.grid], &[&production.grid]),
            line("app-like grid", &[&control.app], &[&production.app]),
        ];
        let leaked = production.leaked;
        let mut trailer = format!(
            "{}\n{SSH_MITIGATION_PREFIX} nudge text echoed by the shell: {leaked} time(s)",
            lines.join("\n")
        );
        for (name, load) in [("control", &control.load), ("production", &production.load)] {
            if let Some(load) = load {
                trailer.push_str(&format!("\n{SSH_LOAD_PREFIX} {name}: {load}"));
            }
        }
        assert_whole(
            &[
                (control.grid, false),
                (control.app, false),
                (production.grid, true),
                (production.app, true),
            ],
            &trailer,
        );
        assert_eq!(
            leaked, 0,
            "the shell printed the resize nudge as text: the host's ConPTY did not take it \
             as a key-up record (#6364)"
        );
    }

    /// One session's reports, and how often the nudge's text showed in its
    /// output.
    struct Measured {
        /// The base grid: one row or one column, as the local leg.
        grid: Report,
        /// The app-like grid ([`ResizeKind::App`] at [`APP_WAITS_MS`]).
        app: Report,
        leaked: usize,
        /// What the concurrent SFTP upload moved, when it ran.
        load: Option<String>,
    }

    /// A connected shell session and its collected output.
    struct Connected {
        ssh: Ssh,
        output: Output,
    }

    async fn connect(sshd: &common::NativeSshd, nudge: SshResizeNudge) -> Connected {
        let mut ssh = Ssh::with_connector(Box::new(RusshSshConnector::with_resize_nudge(nudge)));
        let mut settings = sshd.key_settings();
        // The plain shell path: nothing of ours is typed into it.
        settings["shellIntegration"] = serde_json::Value::Bool(false);
        ssh.connect(settings).await.expect("shell session connects");
        let output = Output::default();
        let sink = output.clone();
        let mut rx = ssh.subscribe_output();
        tokio::spawn(async move {
            while let Some(chunk) = rx.recv().await {
                sink.push(&chunk);
            }
        });
        Connected { ssh, output }
    }

    async fn measure(
        sshd: &common::NativeSshd,
        nudge: SshResizeNudge,
        rounds: usize,
        knobs: &Knobs,
    ) -> Measured {
        let label = match nudge {
            SshResizeNudge::Off => "ssh login shell, no nudge (control)",
            SshResizeNudge::Detect => "ssh login shell, as the app connects",
        };
        let Connected { mut ssh, output } = connect(sshd, nudge).await;
        let all = output.clone();
        let load = if knobs.sftp_load {
            let load = crate::sftp_load::SftpLoad::start(
                sshd.key_config(),
                crate::sftp_load::remote_path(sshd.scratch_home.as_deref()),
            );
            // Let the upload get going before the first round.
            tokio::time::sleep(Duration::from_secs(2)).await;
            Some(load)
        } else {
            None
        };
        let (grid, app) = tokio::task::block_in_place(|| {
            let write = |data: &[u8]| ssh.write(data).expect("write to the shell");
            let resize = |cols: u16, rows: u16| ssh.resize(cols, rows).expect("resize");
            let session = Session {
                write: &write,
                resize: &resize,
                output,
                enter: "\r",
            };
            assert!(
                wait_ready(&session),
                "{label}: the login shell never answered"
            );
            let grid = run_rounds(label, &session, rounds);
            let app = run_grid(
                &format!("{label}, app-like resize"),
                &session,
                rounds * APP_ROUNDS_FACTOR,
                &[ResizeKind::App],
                &knobs.waits,
            );
            (grid, app)
        });
        let load = match load {
            Some(load) => {
                let tally = load.stop().await;
                let line = tally.describe();
                println!("{SSH_LOAD_PREFIX} {label}: {line}");
                Some(line)
            }
            None => None,
        };
        ssh.disconnect().await.expect("disconnect cleanly");
        let leaked = all.text().matches(NUDGE_TEXT).count();
        Measured {
            grid,
            app,
            leaked,
            load,
        }
    }

    /// What the host made of a resize, in a session of its own (no nudge),
    /// so the measured sessions stay as they were. Prints, never fails: the
    /// shell's terminal, runtime and size before and after one app-like
    /// resize (did the `window-change` reach the shell's console?), and
    /// what the host sent back in the 500 ms after it with no input (a
    /// ConPTY repaints the screen after a resize).
    async fn probe(sshd: &common::NativeSshd) {
        let Connected { mut ssh, output } = connect(sshd, SshResizeNudge::Off).await;
        tokio::task::block_in_place(|| {
            let write = |data: &[u8]| ssh.write(data).expect("write to the shell");
            let resize = |cols: u16, rows: u16| ssh.resize(cols, rows).expect("resize");
            let session = Session {
                write: &write,
                resize: &resize,
                output: output.clone(),
                enter: "\r",
            };
            if !wait_ready(&session) {
                println!("{SSH_PROBE_PREFIX} the login shell never answered");
                return;
            }
            let info = ask(
                &session,
                "echo QXinfo:tty=$(tty):MSYSTEM=$MSYSTEM:TERM=$TERM:runtime=$(uname -r)",
                "info",
            );
            println!("{SSH_PROBE_PREFIX} {info}");
            let before = ask(&session, "echo QXsize:$(stty size)", "size");
            println!("{SSH_PROBE_PREFIX} before the resize: {before}");
            let from = output.len();
            (session.resize)(96, 24);
            (session.resize)(96, 23);
            std::thread::sleep(Duration::from_millis(500));
            let (answer, _) = output.since(from, Instant::now());
            let shown: String = format!("{answer:?}").chars().take(600).collect();
            println!(
                "{SSH_PROBE_PREFIX} the host's output in the 500 ms after a resize to 96x23 \
                 (no input): {} byte(s): {shown}",
                answer.len()
            );
            // This line is typed 500 ms after a resize, so it may lose its
            // first key itself: that shows here as `cho`.
            let after = ask(&session, "echo QXsize:$(stty size)", "size");
            println!("{SSH_PROBE_PREFIX} after the resize to 96x23 (expect `23 96`): {after}");
        });
        ssh.disconnect().await.expect("disconnect cleanly");
    }

    /// Type `command` and return the shell's answer: the first output line
    /// holding `QX<tag>:` that is not the echoed command itself, or what the
    /// shell printed instead within 10 s.
    fn ask(session: &Session<'_>, command: &str, tag: &str) -> String {
        let needle = format!("QX{tag}:");
        let from = session.output.len();
        (session.write)(format!("{command}{}", session.enter).as_bytes());
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let (text, _) = session.output.since(from, Instant::now());
            let answer = text
                .split(['\r', '\n'])
                .filter(|line| !line.contains("$("))
                .find_map(|line| line.find(&needle).map(|at| line[at..].to_owned()));
            if let Some(answer) = answer {
                return format!("{answer:?}");
            }
            if Instant::now() >= deadline {
                let tail: String = format!("{text:?}").chars().take(600).collect();
                return format!("no answer within 10 s; the shell printed: {tail}");
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
