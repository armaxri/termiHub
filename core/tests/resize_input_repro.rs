//! Resize, then type a line: does every byte reach the shell? (#6078)
//!
//! The measurement and the report are in `common/resize_input.rs`; this file
//! runs them against the two sessions the nightly lost a first character in:
//!
//! - `local_bash_resize_then_type`: bash in a local pseudoterminal through the
//!   production spawner (on Windows ConPTY, with every bash the runner has:
//!   Git Bash and the MSYS2 UCRT64 bash), so the session is ConPTY plus the
//!   MSYS2 console and nothing of the app. On Windows each bash is then also
//!   measured in bare pseudoconsoles (`common/raw_conpty.rs`) that change one
//!   thing at a time: the flags portable-pty passes, each of them dropped,
//!   none, and the sideloaded OpenConsole host instead of the inbox one (when
//!   `TERMIHUB_TEST_CONPTY_DIR` holds it). Only the local ConPTY sessions lose
//!   bytes, the same bash over Win32-OpenSSH does not, so these say whether a
//!   flag or the host is the cause;
//! - `ssh_resize_then_type`: the login shell of the native sshd fixture over
//!   the production SSH backend (the Windows SSH Host lane's `bash` leg sets
//!   Git Bash as the OpenSSH DefaultShell).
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

/// Fail with the whole report when a round did not run its line.
/// Print every report, then fail when a round of any of them did not run its
/// line whole: one session's failure must not hide the others' tables.
fn assert_whole(reports: &[Report]) {
    for report in reports {
        println!("{}", report.render());
    }
    let failed: Vec<String> = reports
        .iter()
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
    use std::path::Path;
    use std::sync::Mutex;

    use termihub_core::backends::local_shell::NativeLocalShellSpawner;
    use termihub_core::session::shell::ShellCommand;
    use termihub_core::session::traits::LocalShellSpawner;

    use super::*;

    /// A bash to measure: its label, program and extra env.
    struct Bash {
        label: &'static str,
        program: &'static str,
        env: Vec<(&'static str, &'static str)>,
    }

    /// The bashes this machine has.
    fn bashes() -> Vec<Bash> {
        let candidates = if cfg!(windows) {
            vec![
                Bash {
                    label: "Git Bash",
                    program: r"C:\Program Files\Git\usr\bin\bash.exe",
                    env: vec![],
                },
                Bash {
                    label: "MSYS2 UCRT64 bash",
                    program: r"C:\msys64\usr\bin\bash.exe",
                    env: vec![("MSYSTEM", "UCRT64"), ("CHERE_INVOKING", "1")],
                },
            ]
        } else {
            vec![Bash {
                label: "bash",
                program: "/bin/bash",
                env: vec![],
            }]
        };
        candidates
            .into_iter()
            .filter(|bash| {
                let there = Path::new(bash.program).is_file();
                if !there {
                    println!("{}: {} not found, not measured", bash.label, bash.program);
                }
                there
            })
            .collect()
    }

    /// The environment and cwd every session of a bash gets.
    struct Setup {
        vars: HashMap<String, String>,
        /// Holds the cwd and HISTFILE (never the user's history).
        scratch: tempfile::TempDir,
    }

    fn setup(env: &[(&str, &str)]) -> Setup {
        let mut vars: HashMap<String, String> = env
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        vars.insert("TERM".into(), "xterm-256color".into());
        vars.insert("PS1".into(), "$ ".into());
        let scratch = tempfile::tempdir().unwrap();
        vars.insert(
            "HISTFILE".into(),
            scratch.path().join("history").display().to_string(),
        );
        Setup { vars, scratch }
    }

    const ARGS: [&str; 3] = ["--noprofile", "--norc", "-i"];

    /// Wait for the shell, run the rounds, report.
    fn run(label: &str, session: &Session<'_>, rounds: usize) -> Report {
        assert!(wait_ready(session), "{label} never answered");
        run_rounds(label, session, rounds)
    }

    /// bash through the production spawner (portable-pty).
    fn measure(bash: &Bash, rounds: usize) -> Report {
        let setup = setup(&bash.env);
        let command = ShellCommand {
            program: bash.program.to_owned(),
            args: ARGS.iter().map(|a| (*a).to_owned()).collect(),
            env: setup.vars.clone(),
            cwd: Some(setup.scratch.path().to_path_buf()),
            cols: 120,
            rows: 30,
        };
        let spawned = NativeLocalShellSpawner
            .spawn(&command)
            .unwrap_or_else(|e| panic!("spawn {}: {e}", bash.program));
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
        let label = if cfg!(windows) {
            format!("local {}, portable-pty (production spawner)", bash.label)
        } else {
            format!("local {}", bash.label)
        };
        let report = run(&label, &session, rounds);
        (spawned.kill)();
        report
    }

    #[test]
    fn local_bash_resize_then_type() {
        let Some(rounds) = enabled_rounds() else {
            return;
        };
        let bashes = bashes();
        assert!(!bashes.is_empty(), "no bash to measure on this machine");
        // The production spawner first: portable-pty loads its ConPTY host
        // once per process, on its first spawn, and must find the inbox one
        // (no `conpty.dll` is loaded yet), as in every other core test.
        let reports: Vec<Report> = bashes.iter().map(|b| measure(b, rounds)).collect();
        #[cfg(windows)]
        let reports: Vec<Report> = reports
            .into_iter()
            .chain(bashes.iter().flat_map(|b| raw::measure_variants(b, rounds)))
            .collect();
        assert_whole(&reports);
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

        /// Each variant changes one thing against portable-pty's session.
        fn variants() -> Vec<(Host, u32)> {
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

        pub(super) fn measure_variants(bash: &Bash, rounds: usize) -> Vec<Report> {
            // Empty when the lane could not stage it.
            let conpty_dir = std::env::var_os(CONPTY_DIR_ENV)
                .filter(|dir| !dir.is_empty())
                .map(PathBuf::from);
            let mut reports = Vec::new();
            for (host, flags) in variants() {
                let label = format!(
                    "local {}, bare ConPTY, {host:?} host, {}",
                    bash.label,
                    flag_names(flags)
                );
                if host == Host::OpenConsole && conpty_dir.is_none() {
                    println!("{label}: {CONPTY_DIR_ENV} not set, not measured");
                    continue;
                }
                reports.push(measure_one(
                    &label,
                    bash,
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
            bash: &Bash,
            host: Host,
            conpty_dir: Option<&std::path::Path>,
            flags: u32,
            rounds: usize,
        ) -> Report {
            let setup = setup(&bash.env);
            let env: Vec<(String, String)> = setup.vars.clone().into_iter().collect();
            let spawn = Spawn {
                program: bash.program,
                args: &ARGS,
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
    use termihub_core::backends::ssh::Ssh;
    use termihub_core::connection::ConnectionType;

    use super::*;
    use crate::common;
    use crate::common::require_native_sshd;

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn ssh_resize_then_type() {
        let Some(rounds) = enabled_rounds() else {
            return;
        };
        let sshd = require_native_sshd!();
        let mut ssh = Ssh::new();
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
        let report = tokio::task::block_in_place(|| {
            let write = |data: &[u8]| ssh.write(data).expect("write to the shell");
            let resize = |cols: u16, rows: u16| ssh.resize(cols, rows).expect("resize");
            let session = Session {
                write: &write,
                resize: &resize,
                output,
                enter: "\r",
            };
            assert!(wait_ready(&session), "the login shell never answered");
            run_rounds("ssh login shell", &session, rounds)
        });
        ssh.disconnect().await.expect("disconnect cleanly");
        assert_whole(std::slice::from_ref(&report));
    }
}
