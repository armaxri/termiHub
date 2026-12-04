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
//!   host, `backends::ssh::resize_nudge`). A `#6364 ssh mitigation:` line
//!   says whether the nudged session lost a byte, and how often the shell
//!   printed the nudge as text (its ConPTY did not take it as a key-up).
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
    use termihub_core::backends::ssh::connector::RusshSshConnector;
    use termihub_core::backends::ssh::resize_nudge::SshResizeNudge;
    use termihub_core::backends::ssh::Ssh;
    use termihub_core::connection::ConnectionType;

    use super::*;
    use crate::common;
    use crate::common::require_native_sshd;
    use resize_input::{mitigation, Group, MITIGATION_PREFIX};

    /// The prefix of the SSH mitigation line (the lane copies it out, #6364).
    const SSH_MITIGATION_PREFIX: &str = "#6364 ssh mitigation:";

    /// What of the resize nudge's text would show if the host's ConPTY did
    /// not take it as a key-up record but passed it to the shell as text.
    const NUDGE_TEXT: &str = "42;0;0;0;1_";

    /// The login shell over SSH twice (#6364): without the resize nudge (the
    /// control, which may lose bytes on a Windows OpenSSH host into Git Bash)
    /// and as the app connects (the nudge behind each `window-change` when
    /// the host is Windows OpenSSH, nothing on any other host). Only the
    /// production session gates, and it also fails when the nudge came back
    /// as text.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn ssh_resize_then_type() {
        let Some(rounds) = enabled_rounds() else {
            return;
        };
        let sshd = require_native_sshd!();
        let control = measure(&sshd, SshResizeNudge::Off, rounds).await;
        let production = measure(&sshd, SshResizeNudge::Detect, rounds).await;
        let group = |report: &Report| Group {
            tally: report.tally(),
            runtimes: Vec::new(),
        };
        let line = mitigation(
            Some(&group(&control.0)),
            &[(
                "production (nudge on a Windows OpenSSH host)",
                Some(&group(&production.0)),
            )],
        )
        .replacen(MITIGATION_PREFIX, SSH_MITIGATION_PREFIX, 1);
        let leaked = production.1;
        let trailer = format!(
            "{line}\n{SSH_MITIGATION_PREFIX} nudge text echoed by the shell: {leaked} time(s)"
        );
        assert_whole(&[(control.0, false), (production.0, true)], &trailer);
        assert_eq!(
            leaked, 0,
            "the shell printed the resize nudge as text: the host's ConPTY did not take it \
             as a key-up record (#6364)"
        );
    }

    /// One session's report, and how often the nudge's text showed in its
    /// output.
    async fn measure(
        sshd: &common::NativeSshd,
        nudge: SshResizeNudge,
        rounds: usize,
    ) -> (Report, usize) {
        let label = match nudge {
            SshResizeNudge::Off => "ssh login shell, no nudge (control)",
            SshResizeNudge::Detect => "ssh login shell, as the app connects",
        };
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
        let all = output.clone();
        let report = tokio::task::block_in_place(|| {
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
            run_rounds(label, &session, rounds)
        });
        ssh.disconnect().await.expect("disconnect cleanly");
        let leaked = all.text().matches(NUDGE_TEXT).count();
        (report, leaked)
    }
}
