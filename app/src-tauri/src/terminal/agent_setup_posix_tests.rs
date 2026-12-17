//! The POSIX setup script never loses a working agent (#5999).
//!
//! The script runs under every POSIX shell here, in a scratch dir with a
//! scratch `HOME` and a `PATH` of its own (no `sudo`, no real `systemctl`). It
//! is made to fail, interrupted and killed at every `#@` point.

use super::*;

#[test]
fn the_uploaded_script_has_no_test_markers_or_placeholders() {
    let script = generate_setup_script("~/.local/bin/termihub-agent", "/up/a");
    assert!(SETUP_SCRIPT_TEMPLATE.lines().any(|l| l.trim() == "#@"));
    assert!(!script.lines().any(|l| l.trim() == "#@"));
    assert!(!script.contains("__"), "unfilled placeholder");
    assert!(script.ends_with('\n') && !script.contains('\r'));
}

#[test]
fn the_legacy_service_removal_fits_inside_single_quotes() {
    // The deploy runs it as `sh -c '...'` (#7662): one quote would end it.
    assert!(!LEGACY_SERVICE_SCRIPT.contains('\''));
    let command = legacy_service_cleanup_command();
    assert!(command.starts_with("sh -c '") && command.ends_with("remove_legacy_service\n'"));
    assert_eq!(command.matches('\'').count(), 2, "{command}");
}

#[test]
fn the_legacy_service_probe_fits_inside_single_quotes() {
    let command = legacy_service_probe_command();
    assert!(command.starts_with("sh -c '") && command.ends_with("fi\n'"));
    assert_eq!(command.matches('\'').count(), 2, "{command}");
}

#[test]
fn the_legacy_service_probe_output_is_read_strictly() {
    assert_eq!(
        parse_legacy_service_probe("legacy-service-present\n"),
        Some(true)
    );
    assert_eq!(
        parse_legacy_service_probe("motd\nlegacy-service-absent"),
        Some(false)
    );
    assert_eq!(parse_legacy_service_probe(""), None);
    assert_eq!(parse_legacy_service_probe("sh: not found"), None);
}

#[test]
fn the_installed_agent_is_only_ever_replaced_by_a_rename() {
    for line in SETUP_SCRIPT_TEMPLATE.lines().map(str::trim) {
        if line.starts_with('#') {
            continue;
        }
        let writes_target = line.ends_with(" \"$TARGET\"")
            && ["cp ", "tee ", "cat "].iter().any(|c| line.contains(c));
        assert!(!writes_target && !line.contains("> \"$TARGET\""), "{line}");
    }
    let at = |part: &str| SETUP_SCRIPT_TEMPLATE.find(part).expect(part);
    let proven = at("VERSION_OUT=$(\"$NEW\" --version");
    let kept = at("rename \"$PREVIOUS.$$\" \"$PREVIOUS\"");
    let swapped = at("$SUDO mv -f \"$NEW\" \"$TARGET\"");
    let verified = at("DONE=true");
    let legacy = at("remove_legacy_service || true");
    assert!(proven < kept && kept < swapped && swapped < verified && verified < legacy);
}

/// Executes the script under each available POSIX shell.
#[cfg(unix)]
mod executed {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};
    use std::path::{Path, PathBuf};
    use std::process::Command;

    const OLD: &str = "#!/bin/sh\necho termihub-agent 1.0.0\n";
    const NEW: &str = "#!/bin/sh\necho termihub-agent 2.0.0\n";
    const OTHER: &str = "#!/bin/sh\necho termihub-agent 3.0.0\n";
    const BROKEN: &str = "#!/bin/sh\necho termihub-agent 2.0.0\nexit 3\n";
    const NOT_AN_AGENT: &str = "#!/bin/sh\necho hello\n";
    /// Starts under the staged name only: the verify after the swap fails.
    const FAILS_FINAL: &str =
        "#!/bin/sh\necho termihub-agent 2.0.0\ncase \"$0\" in *.new.*) ;; *) exit 3 ;; esac\n";
    const KEPT: Option<i32> = Some(EXIT_PREVIOUS_KEPT);

    /// The tools the script may use; no `sudo`, no `systemctl`.
    const TOOLS: &[&str] = &[
        "sh", "cat", "cp", "mv", "ln", "rm", "mkdir", "rmdir", "chmod", "dirname", "head", "cksum",
        "wc", "id", "readlink", "ps", "find", "tee", "ls", "uname", "grep",
    ];

    fn shells() -> Vec<&'static str> {
        let all = [
            "/bin/sh",
            "/bin/dash",
            "/usr/bin/dash",
            "/bin/bash",
            "/bin/ksh",
        ];
        all.into_iter().filter(|s| Path::new(s).exists()).collect()
    }

    fn write_exec(path: &Path, body: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, body).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn mode(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    fn is_root() -> bool {
        let out = Command::new("id").arg("-u").output().unwrap();
        out.stdout.starts_with(b"0")
    }

    struct Host {
        dir: tempfile::TempDir,
        shell: &'static str,
    }

    impl Host {
        fn new(shell: &'static str) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let host = Self { dir, shell };
            std::fs::create_dir_all(host.path("home")).unwrap();
            for tool in TOOLS {
                let real = ["/bin", "/usr/bin"]
                    .iter()
                    .map(|d| Path::new(d).join(tool))
                    .find(|p| p.exists())
                    .unwrap_or_else(|| panic!("no {tool} on this machine"));
                std::fs::create_dir_all(host.path("bin")).unwrap();
                symlink(real, host.path("bin").join(tool)).unwrap();
            }
            // Retries and flushes need no real waiting here.
            host.tool("sleep", "exit 0");
            host.tool("sync", "exit 0");
            host.strict_mv("");
            host
        }

        /// A host with `OLD` installed and `upload` staged.
        fn update(shell: &'static str, upload: &str) -> Self {
            let host = Self::new(shell);
            write_exec(&host.target(), OLD);
            host.stage(upload);
            host
        }

        fn path(&self, rel: &str) -> PathBuf {
            self.dir.path().join(rel)
        }

        fn target(&self) -> PathBuf {
            self.path("opt/termihub-agent")
        }

        fn file(&self, suffix: &str) -> PathBuf {
            self.path(&format!("opt/termihub-agent{suffix}"))
        }

        /// Replace a tool by a shell script.
        fn tool(&self, name: &str, body: &str) {
            let path = self.path("bin").join(name);
            let _ = std::fs::remove_file(&path);
            write_exec(&path, &format!("#!/bin/sh\n{body}\n"));
        }

        /// `mv` as GNU coreutils has it: two names of one file (hard links) are
        /// refused. BSD `mv` accepts them, so macOS alone never showed it
        /// (#6010). `first` runs before, for a test's own fault.
        fn strict_mv(&self, first: &str) {
            let mv = ["/bin/mv", "/usr/bin/mv"];
            let mv = mv.iter().find(|p| Path::new(p).exists()).unwrap();
            self.tool(
                "mv",
                &format!(
                    "{first}\nif [ \"$2\" -ef \"$3\" ]; then\n\
                     echo \"mv: $2 and $3 are the same file\" | tee -a '{}' >&2\nexit 1\nfi\n\
                     exec {mv} \"$@\"",
                    self.path("same-file.log").display()
                ),
            );
        }

        fn upload_dir(&self) -> PathBuf {
            self.path("home/.config/termihub-agent/updates/upload.Ab12Cd")
        }

        fn stage(&self, body: &str) {
            std::fs::create_dir_all(self.upload_dir()).unwrap();
            std::fs::write(self.upload_dir().join("termihub-agent"), body).unwrap();
        }

        fn script(&self, install: &Path) -> String {
            fill_setup_script(
                install.to_str().unwrap(),
                self.upload_dir().join("termihub-agent").to_str().unwrap(),
            )
            .replace(LEGACY_UNIT_DIR_LINE, &self.unit_dir_line())
        }

        /// The legacy unit dir of the scripts, moved into the scratch dir.
        fn unit_dir_line(&self) -> String {
            format!("LEGACY_UNIT_DIR={}", self.path("units").display())
        }

        fn run(&self, script: &str) -> (Option<i32>, String) {
            self.run_as(script, "exec")
        }

        /// Run `script` after `prefix` in the same shell process.
        fn run_as(&self, script: &str, prefix: &str) -> (Option<i32>, String) {
            std::fs::create_dir_all(self.upload_dir()).unwrap();
            let path = self.upload_dir().join("setup.sh");
            std::fs::write(&path, script).unwrap();
            let out = Command::new("/bin/sh")
                .arg("-c")
                .arg(format!("{prefix} {} '{}'", self.shell, path.display()))
                .env_clear()
                .env("PATH", self.path("bin"))
                .env("HOME", self.path("home"))
                .env("HISTFILE", self.path("home/.history"))
                .env("LC_ALL", "C")
                .current_dir(self.path("home"))
                .output()
                .unwrap();
            // The script's own last line stays last.
            let text = [out.stderr, out.stdout].concat();
            (
                out.status.code(),
                String::from_utf8_lossy(&text).into_owned(),
            )
        }

        fn setup(&self) -> (Option<i32>, String) {
            self.run(&without_markers(&self.script(&self.target())))
        }

        /// `body` is installed (or nothing is), with nothing next to it and no
        /// upload left.
        fn assert_only(&self, body: Option<&str>, what: &str) {
            let what = format!("{}: {what}", self.shell);
            assert_eq!(
                std::fs::read_to_string(self.target()).ok().as_deref(),
                body,
                "{what}"
            );
            let mut left: Vec<String> = std::fs::read_dir(self.path("opt"))
                .map(|d| {
                    d.map(|e| e.unwrap().file_name().into_string().unwrap())
                        .collect()
                })
                .unwrap_or_default();
            left.retain(|n| n != "termihub-agent");
            assert!(left.is_empty(), "left behind {left:?}: {what}");
            assert!(!self.upload_dir().exists(), "upload left: {what}");
            let refused = std::fs::read_to_string(self.path("same-file.log"));
            assert!(refused.is_err(), "{refused:?}: {what}");
        }

        fn starts(&self) -> bool {
            Command::new(self.target())
                .arg("--version")
                .output()
                .is_ok_and(|o| o.status.success() && o.stdout.starts_with(b"termihub-agent "))
        }
    }

    fn last_line(text: &str) -> &str {
        text.lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("")
    }

    fn markers() -> usize {
        SETUP_SCRIPT_TEMPLATE
            .lines()
            .filter(|l| l.trim() == "#@")
            .count()
    }

    /// `script` with the `at`-th marker replaced by `fault`.
    fn faulty(script: &str, at: usize, fault: &str) -> String {
        let mut seen = 0;
        let mut out = String::new();
        for line in script.lines() {
            if line.trim() == "#@" {
                if seen == at {
                    out.push_str(fault);
                }
                seen += 1;
            } else {
                out.push_str(line);
            }
            out.push('\n');
        }
        out
    }

    /// Index of the marker in front of the first line starting with `line`.
    fn marker_before(line: &str) -> usize {
        assert!(
            SETUP_SCRIPT_TEMPLATE.contains(line),
            "not in the script: {line}"
        );
        let head = SETUP_SCRIPT_TEMPLATE.split(line).next().unwrap();
        head.lines().filter(|l| l.trim() == "#@").count() - 1
    }

    #[test]
    fn a_working_update_replaces_the_agent_and_leaves_no_copies() {
        for shell in shells() {
            let host = Host::update(shell, NEW);
            let (status, out) = host.setup();
            assert_eq!(status, Some(0), "{shell}: {out}");
            assert!(
                last_line(&out).starts_with("Agent v2.0.0 installed at "),
                "{out}"
            );
            host.assert_only(Some(NEW), &out);

            let host = Host::new(shell);
            host.stage(NEW);
            let (status, out) = host.setup();
            assert_eq!(status, Some(0), "{shell}: first install: {out}");
            host.assert_only(Some(NEW), &out);
            assert!(host.starts());
        }
    }

    #[test]
    fn an_update_that_cannot_work_keeps_the_previous_agent_and_says_so() {
        for shell in shells() {
            for (upload, error) in [
                (Some(BROKEN), "does not start on this host"),
                (Some(NOT_AN_AGENT), "is not a termiHub agent"),
                (Some(""), "does not start on this host"),
                (
                    Some("#!/nonexistent/interpreter\n"),
                    "does not start on this host",
                ),
                (Some(FAILS_FINAL), "does not start."),
                (None, "was not uploaded"),
            ] {
                let host = Host::update(shell, upload.unwrap_or_default());
                if upload.is_none() {
                    std::fs::remove_file(host.upload_dir().join("termihub-agent")).unwrap();
                }
                let before = std::fs::metadata(host.target()).unwrap();
                let (status, out) = host.setup();
                if upload == Some("") && status == Some(0) {
                    panic!("{shell}: an empty upload was installed: {out}");
                }
                assert!(out.contains("[error] "), "{shell} {upload:?}: {out}");
                assert!(
                    last_line(&out).starts_with("Agent setup failed: "),
                    "{shell} {upload:?}: {out}"
                );
                if upload != Some("") {
                    assert!(last_line(&out).contains(error), "{shell} {upload:?}: {out}");
                }
                host.assert_only(Some(OLD), &format!("{upload:?}: {out}"));
                use std::os::unix::fs::MetadataExt;
                let after = std::fs::metadata(host.target()).unwrap();
                assert_eq!(before.ino(), after.ino(), "the very same file");
                // Before the path is even looked at, nothing is known about it.
                if upload.is_some() {
                    assert_eq!(status, KEPT, "{shell} {upload:?}: {out}");
                    assert!(out.contains("The previous agent is still in place and starts."));
                } else {
                    assert_eq!(status, Some(1), "{out}");
                }
            }
        }
    }

    #[test]
    fn a_failure_or_signal_at_any_point_keeps_a_working_agent() {
        for shell in shells() {
            let mut faults = vec!["exit 7", "kill -HUP $$"];
            if shell == shells()[0] {
                faults.extend(["kill -INT $$", "kill -TERM $$"]);
            }
            for fault in faults {
                for at in 0..markers() {
                    let host = Host::update(shell, NEW);
                    let script = faulty(&host.script(&host.target()), at, fault);
                    let (status, out) = host.run(&script);
                    let what = format!("{fault} at {at}: {out}");
                    match status {
                        Some(0) => host.assert_only(Some(NEW), &what),
                        _ => {
                            assert_eq!(status, KEPT, "{shell}: {what}");
                            host.assert_only(Some(OLD), &what);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn a_reinstall_of_the_same_build_survives_a_failure_at_any_point() {
        // The kept copy, the installed agent and the new one look the same.
        for shell in shells() {
            for fault in ["exit 7", "kill -KILL $$"] {
                for at in 0..markers() {
                    let host = Host::update(shell, OLD);
                    let script = faulty(&host.script(&host.target()), at, fault);
                    let (status, out) = host.run(&script);
                    let what = format!("{fault} at {at}: {out}");
                    if fault.contains("KILL") {
                        assert!(host.starts(), "{shell}: {what}");
                        host.stage(OLD);
                        let (status, out) = host.setup();
                        assert_eq!(status, Some(0), "{shell}: {what}\nthen {out}");
                    } else {
                        assert!(status == KEPT || status == Some(0), "{shell}: {what}");
                    }
                    host.assert_only(Some(OLD), &what);
                }
            }
        }
    }

    #[test]
    fn the_next_deploy_can_back_up_the_agent_after_a_setup_was_killed() {
        use crate::terminal::agent_install::posix_install_plan;
        for shell in shells() {
            for at in 0..markers() {
                let host = Host::update(shell, NEW);
                let script = faulty(&host.script(&host.target()), at, "kill -KILL $$");
                let (_, out) = host.run(&script);
                let installed = std::fs::read_to_string(host.target()).unwrap();
                let plan = posix_install_plan(host.target().to_str().unwrap(), "/unused");
                let done = Command::new(shell)
                    .args(["-c", &plan.backup_command])
                    .output()
                    .unwrap();
                assert!(done.status.success(), "{shell} at {at}: {done:?}\n{out}");
                // A copy of its own: the install may be replaced or restored.
                use std::os::unix::fs::MetadataExt;
                let ino = |p: &Path| std::fs::metadata(p).unwrap().ino();
                let backup = host.file(".previous");
                assert_ne!(ino(&host.target()), ino(&backup), "{shell} at {at}");
                assert_eq!(std::fs::read_to_string(&backup).unwrap(), installed);
            }
        }
    }

    #[test]
    fn a_failed_first_install_leaves_nothing() {
        for shell in shells() {
            for at in 0..markers() {
                let host = Host::new(shell);
                host.stage(NEW);
                let script = faulty(&host.script(&host.target()), at, "exit 7");
                let (status, out) = host.run(&script);
                let what = format!("at {at}: {out}");
                match status {
                    Some(0) => host.assert_only(Some(NEW), &what),
                    _ => {
                        assert_eq!(status, Some(1), "{shell}: {what}");
                        host.assert_only(None, &what);
                    }
                }
            }
            let host = Host::new(shell);
            host.stage(FAILS_FINAL);
            let (status, out) = host.setup();
            assert_eq!(status, Some(1), "{out}");
            host.assert_only(None, &out);
        }
    }

    #[test]
    fn a_kill_at_any_point_leaves_an_agent_that_starts_and_the_next_setup_cleans_up() {
        for shell in shells() {
            for at in 0..markers() {
                // Both follow-ups under the first shell, one of them elsewhere.
                let nexts = match (shell == shells()[0], at % 2) {
                    (true, _) => vec![NEW, BROKEN],
                    (_, 0) => vec![NEW],
                    _ => vec![BROKEN],
                };
                for next in nexts {
                    let host = Host::update(shell, NEW);
                    let script = faulty(&host.script(&host.target()), at, "kill -KILL $$");
                    let (status, out) = host.run(&script);
                    let what = format!("{shell} killed at {at}: {out}");
                    // There is an agent at the install path at every moment.
                    assert!(host.starts(), "{what}");
                    let survivor = std::fs::read_to_string(host.target()).unwrap();
                    assert!(survivor == OLD || survivor == NEW, "{what}");
                    assert!(status.is_none() || status == Some(0), "{what}");
                    host.stage(next);
                    let (status, out) = host.setup();
                    let what = format!("{what}\nthen {out}");
                    if next == NEW {
                        assert_eq!(status, Some(0), "{what}");
                        host.assert_only(Some(NEW), &what);
                    } else {
                        assert_eq!(status, KEPT, "{what}");
                        host.assert_only(Some(&survivor), &what);
                    }
                }
            }
        }
    }

    #[test]
    fn a_full_disk_keeps_the_previous_agent() {
        let big = |agent: &str| format!("{agent}{}", "# padding\n".repeat(30_000));
        for shell in shells() {
            // The new binary does not fit.
            let host = Host::update(shell, &big(NEW));
            let script = without_markers(&host.script(&host.target()));
            let (status, out) = host.run_as(&script, "ulimit -f 100; exec");
            assert_eq!(status, KEPT, "{shell}: {out}");
            assert!(last_line(&out).contains("could not be written"), "{out}");
            host.assert_only(Some(OLD), &out);

            // The copy of the old one does not fit, where links are not possible.
            let host = Host::update(shell, NEW);
            write_exec(&host.target(), &big(OLD));
            host.tool("ln", "exit 1");
            let script = without_markers(&host.script(&host.target()));
            let (status, out) = host.run_as(&script, "ulimit -f 100; exec");
            assert_eq!(status, KEPT, "{shell}: {out}");
            assert!(last_line(&out).contains("could not be kept"), "{out}");
            host.assert_only(Some(&big(OLD)), &out);
        }
    }

    #[test]
    fn incomplete_copies_are_noticed() {
        for shell in shells() {
            // A short write that nobody reported.
            let host = Host::update(shell, NEW);
            host.tool("tee", "head -c 35 >\"$1\"; cat >/dev/null");
            let (status, out) = host.setup();
            assert_eq!(status, KEPT, "{shell}: {out}");
            assert!(last_line(&out).contains("is not complete"), "{out}");
            host.assert_only(Some(OLD), &out);
            // The same for the copy of the installed agent.
            let host = Host::update(shell, NEW);
            host.tool("ln", "exit 1");
            let cp = ["/bin/cp", "/usr/bin/cp"];
            let cp = cp.iter().find(|p| Path::new(p).exists()).unwrap();
            host.tool(
                "cp",
                &format!(
                    "case \"$3\" in *.previous.*) head -c 5 \"$2\" >\"$3\" ;; *) exec {cp} \"$@\" ;; esac"
                ),
            );
            let (status, out) = host.setup();
            assert_eq!(status, KEPT, "{shell}: {out}");
            assert!(last_line(&out).contains("could not be kept"), "{out}");
            host.assert_only(Some(OLD), &out);
        }
    }

    #[test]
    fn without_hard_links_or_cksum_the_update_still_works_and_rolls_back() {
        for shell in shells() {
            for (upload, want, code) in [(NEW, NEW, 0), (FAILS_FINAL, OLD, EXIT_PREVIOUS_KEPT)] {
                let host = Host::update(shell, upload);
                host.tool("ln", "exit 1");
                std::fs::remove_file(host.path("bin/cksum")).unwrap();
                let (status, out) = host.setup();
                assert_eq!(status, Some(code), "{shell}: {out}");
                host.assert_only(Some(want), &out);
            }
        }
    }

    #[test]
    fn a_read_only_install_dir_keeps_the_agent_or_uses_sudo() {
        if is_root() {
            eprintln!("SKIPPED: root writes everywhere");
            return;
        }
        for shell in shells() {
            let set = |host: &Host, m| {
                let p = std::fs::Permissions::from_mode(m);
                std::fs::set_permissions(host.path("opt"), p).unwrap();
            };
            let host = Host::update(shell, NEW);
            set(&host, 0o555);
            let (status, out) = host.setup();
            set(&host, 0o755);
            assert_eq!(status, KEPT, "{shell}: {out}");
            assert!(last_line(&out).contains("permission denied"), "{out}");
            host.assert_only(Some(OLD), &out);

            // sudo: every change goes through it.
            for (upload, want, code) in [(NEW, NEW, 0), (FAILS_FINAL, OLD, EXIT_PREVIOUS_KEPT)] {
                let host = Host::update(shell, upload);
                let dir = host.path("opt").display().to_string();
                host.tool(
                    "sudo",
                    &format!("chmod 755 '{dir}'; \"$@\"; r=$?; chmod 555 '{dir}'; exit $r"),
                );
                set(&host, 0o555);
                let (status, out) = host.setup();
                set(&host, 0o755);
                assert_eq!(status, Some(code), "{shell}: {out}");
                host.assert_only(Some(want), &out);
            }

            // A refusal never asks for a password.
            let host = Host::update(shell, NEW);
            write_exec(&host.target(), NOT_AN_AGENT);
            host.tool(
                "sudo",
                &format!("echo \"$@\" >>'{}'", host.path("sudo.log").display()),
            );
            set(&host, 0o555);
            let (status, out) = host.setup();
            set(&host, 0o755);
            assert_eq!(status, Some(1), "{out}");
            assert!(!host.path("sudo.log").exists(), "{out}");
            host.assert_only(Some(NOT_AN_AGENT), &out);
        }
    }

    #[test]
    fn the_mode_of_the_installed_agent_is_kept() {
        for shell in shells() {
            for m in [0o700, 0o750, 0o755, 0o555] {
                let host = Host::update(shell, NEW);
                let p = std::fs::Permissions::from_mode(m);
                std::fs::set_permissions(host.target(), p).unwrap();
                let (status, out) = host.setup();
                assert_eq!(status, Some(0), "{shell}: {out}");
                // Only the owner's write bit may be added.
                assert_eq!(mode(&host.target()) & !0o200, m & !0o200, "{shell}");
                host.assert_only(Some(NEW), &out);
            }
        }
    }

    #[test]
    fn a_symbolic_link_stays_a_link_and_its_target_is_updated_or_kept() {
        for shell in shells() {
            for (upload, want, code) in [(NEW, NEW, 0), (FAILS_FINAL, OLD, EXIT_PREVIOUS_KEPT)] {
                let host = Host::update(shell, upload);
                std::fs::create_dir_all(host.path("link")).unwrap();
                symlink("second", host.path("link/agent")).unwrap();
                symlink("../opt/termihub-agent", host.path("link/second")).unwrap();
                let script = without_markers(&host.script(&host.path("link/agent")));
                let (status, out) = host.run(&script);
                assert_eq!(status, Some(code), "{shell}: {out}");
                assert!(host.path("link/agent").is_symlink());
                assert_eq!(std::fs::read_dir(host.path("link")).unwrap().count(), 2);
                host.assert_only(Some(want), &out);
            }
            // Dangling: the file it names is created.
            let host = Host::new(shell);
            host.stage(NEW);
            std::fs::create_dir_all(host.path("link")).unwrap();
            symlink(host.target(), host.path("link/agent")).unwrap();
            let script = without_markers(&host.script(&host.path("link/agent")));
            let (status, out) = host.run(&script);
            assert_eq!(status, Some(0), "{shell}: {out}");
            host.assert_only(Some(NEW), &out);
            // A loop is refused.
            let host = Host::update(shell, NEW);
            symlink("agent", host.path("loop")).unwrap();
            symlink("loop", host.path("agent")).unwrap();
            let script = without_markers(&host.script(&host.path("agent")));
            let (status, out) = host.run(&script);
            assert_eq!(status, Some(1), "{shell}: {out}");
            assert!(last_line(&out).contains("cannot be followed"), "{out}");
        }
    }

    #[test]
    fn leftovers_are_recovered_or_cleaned_and_nothing_else_is_touched() {
        for shell in shells() {
            // The agent does not start, the previous one is next to it, and this
            // update fails too.
            for broken in [Some(BROKEN), None] {
                let host = Host::update(shell, FAILS_FINAL);
                match broken {
                    Some(body) => write_exec(&host.target(), body),
                    None => std::fs::remove_file(host.target()).unwrap(),
                }
                write_exec(&host.file(".previous"), OLD);
                let (status, out) = host.setup();
                assert_eq!(status, KEPT, "{shell} {broken:?}: {out}");
                host.assert_only(Some(OLD), &out);
            }
            // A previous copy never replaces an agent that starts.
            let host = Host::update(shell, BROKEN);
            write_exec(&host.target(), OTHER);
            write_exec(&host.file(".previous"), OLD);
            let (status, out) = host.setup();
            assert_eq!(status, KEPT, "{shell}: {out}");
            host.assert_only(Some(OTHER), &out);
            // Stale new binaries go; a running setup's and a user's file stay.
            let host = Host::update(shell, NEW);
            let live = format!(".new.{}", std::process::id());
            for suffix in [
                ".new.999999",
                ".previous.999999",
                live.as_str(),
                ".new.notes",
            ] {
                write_exec(&host.file(suffix), BROKEN);
            }
            let (status, out) = host.setup();
            assert_eq!(status, Some(0), "{shell}: {out}");
            assert!(!host.file(".new.999999").exists());
            assert!(!host.file(".previous.999999").exists());
            assert!(host.file(&live).exists() && host.file(".new.notes").exists());
            // A folder where the copy belongs is refused before any change.
            let host = Host::update(shell, NEW);
            std::fs::create_dir_all(host.file(".previous")).unwrap();
            let (status, out) = host.setup();
            assert_eq!(status, Some(1), "{shell}: {out}");
            assert_eq!(std::fs::read_to_string(host.target()).unwrap(), OLD);
        }
    }

    #[test]
    fn a_restore_that_fails_keeps_the_copy_for_the_next_setup() {
        for shell in shells() {
            let host = Host::update(shell, FAILS_FINAL);
            host.strict_mv("case \"$2\" in *.previous) exit 1 ;; esac");
            let (status, out) = host.setup();
            assert_eq!(status, Some(1), "{shell}: {out}");
            assert!(!out.contains("still in place"), "{out}");
            let kept = std::fs::read_to_string(host.file(".previous")).ok();
            assert_eq!(kept.as_deref(), Some(OLD), "{shell}: the only working copy");

            host.strict_mv("");
            host.stage(BROKEN);
            let (status, out) = host.setup();
            assert_eq!(status, KEPT, "{shell}: {out}");
            host.assert_only(Some(OLD), &out);
        }
    }

    #[test]
    fn a_failed_setup_leaves_a_file_of_the_user_named_like_the_copy() {
        for shell in shells() {
            let host = Host::update(shell, BROKEN);
            write_exec(&host.file(".previous"), NOT_AN_AGENT);
            let (status, out) = host.setup();
            assert_eq!(status, KEPT, "{shell}: {out}");
            let kept = std::fs::read_to_string(host.file(".previous")).ok();
            assert_eq!(kept.as_deref(), Some(NOT_AN_AGENT), "{out}");
        }
    }

    #[test]
    fn uploads_of_killed_setups_are_removed_after_two_days() {
        for shell in shells() {
            let host = Host::update(shell, NEW);
            let updates = host.path("home/.config/termihub-agent/updates");
            for name in ["upload.old123", "upload.new123", "staged"] {
                std::fs::create_dir_all(updates.join(name)).unwrap();
                std::fs::write(updates.join(name).join("termihub-agent"), "x").unwrap();
            }
            for name in ["upload.old123", "staged"] {
                let done = Command::new("touch")
                    .args(["-t", "202001010000"])
                    .arg(updates.join(name))
                    .status()
                    .unwrap();
                assert!(done.success());
            }
            let (status, out) = host.setup();
            assert_eq!(status, Some(0), "{shell}: {out}");
            assert!(!updates.join("upload.old123").exists());
            assert!(updates.join("upload.new123").exists());
            assert!(updates.join("staged").exists());
        }
    }

    #[test]
    fn a_file_that_is_not_an_agent_is_replaced_only_at_termihubs_own_path() {
        for shell in shells() {
            let host = Host::update(shell, NEW);
            std::fs::write(host.target(), "half a binary").unwrap();
            let (status, out) = host.setup();
            assert_eq!(status, Some(1), "{shell}: {out}");
            host.assert_only(Some("half a binary"), &out);

            for (upload, want, code) in [(NEW, NEW, 0), (FAILS_FINAL, "half a binary", 1)] {
                let host = Host::new(shell);
                host.stage(upload);
                let own = host.path("home/.local/bin/termihub-agent");
                std::fs::create_dir_all(own.parent().unwrap()).unwrap();
                std::fs::write(&own, "half a binary").unwrap();
                let script = host.script(Path::new("~/.local/bin/termihub-agent"));
                let (status, out) = host.run(&without_markers(&script));
                assert_eq!(status, Some(code), "{shell}: {out}");
                assert_eq!(std::fs::read_to_string(&own).unwrap(), want, "{out}");
            }
        }
    }

    #[test]
    fn a_roll_back_never_replaces_a_newer_install() {
        for shell in shells() {
            let host = Host::update(shell, NEW);
            let after_swap = marker_before("flush \"$TARGET_DIR\"");
            let newer = host.path("newer");
            write_exec(&newer, OTHER);
            let fault = format!(
                "mv -f '{}' '{}'; exit 7",
                newer.display(),
                host.target().display()
            );
            let script = faulty(&host.script(&host.target()), after_swap, &fault);
            let (status, out) = host.run(&script);
            assert_eq!(status, KEPT, "{shell}: {out}");
            host.assert_only(Some(OTHER), &out);
        }
    }

    // ── The root service of earlier setups (#7662) ──────────────────

    /// The unit the removed "Install as service" option wrote, for an agent
    /// at `path`: no `User=`, so systemd ran the agent as root.
    fn legacy_unit_text(path: &Path) -> String {
        format!(
            "[Unit]\nDescription=termiHub Agent\nAfter=network.target\n\n[Service]\n\
             ExecStart={} --listen 127.0.0.1:7685\nRestart=on-failure\n\n[Install]\n\
             WantedBy=multi-user.target\n",
            path.display()
        )
    }

    /// The unit `crates/agent/install.sh` writes: another user, not ours.
    const OTHER_UNIT: &str = "[Unit]\nDescription=termiHub Remote Agent\n\n[Service]\n\
        User=pi\nExecStart=/usr/local/bin/termihub-agent --listen 127.0.0.1:7685\n";

    /// A fake `systemctl`: `active` and `enabled` are files, every call is
    /// logged. `unit` is written to the scratch unit dir when given.
    fn fake_systemd(host: &Host, unit: Option<&str>) {
        let dir = host.path("systemd");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(host.path("units")).unwrap();
        host.tool(
            "systemctl",
            &format!(
                "cd '{}'\necho \"$*\" >>log\n\
                 case $1 in\n\
                 is-active) [ -f active ] ;;\nis-enabled) [ -f enabled ] ;;\n\
                 start | restart) : >active ;;\nstop) rm -f active ;;\n\
                 enable) : >enabled ;;\ndisable) rm -f enabled ;;\nesac",
                dir.display()
            ),
        );
        if let Some(text) = unit {
            std::fs::write(dir.join("active"), "").unwrap();
            std::fs::write(dir.join("enabled"), "").unwrap();
            std::fs::write(unit_path(host), text).unwrap();
        }
    }

    fn unit_path(host: &Host) -> PathBuf {
        host.path("units/termihub-agent.service")
    }

    fn systemctl_log(host: &Host) -> String {
        std::fs::read_to_string(host.path("systemd/log")).unwrap_or_default()
    }

    /// The legacy unit is gone, stopped, disabled and systemd reloaded.
    fn assert_legacy_service_removed(host: &Host, what: &str) {
        assert!(!unit_path(host).exists(), "unit left: {what}");
        assert!(
            !host.path("systemd/active").exists(),
            "still active: {what}"
        );
        assert!(
            !host.path("systemd/enabled").exists(),
            "still enabled: {what}"
        );
        let log = systemctl_log(host);
        assert!(log.contains("daemon-reload"), "no reload: {log} {what}");
        for verb in ["enable", "start", "restart"] {
            assert!(
                !log.lines()
                    .any(|l| l.split_whitespace().next() == Some(verb)),
                "systemctl {verb} was run: {log} {what}"
            );
        }
    }

    #[test]
    fn a_setup_removes_the_root_service_an_earlier_setup_installed() {
        for shell in shells() {
            for install in [true, false] {
                let host = if install {
                    Host::new(shell)
                } else {
                    Host::update(shell, NEW)
                };
                if install {
                    host.stage(NEW);
                }
                fake_systemd(&host, Some(&legacy_unit_text(&host.target())));
                let (status, out) = host.setup();
                let what = format!("{shell} first install {install}: {out}");
                assert_eq!(status, Some(0), "{what}");
                assert!(last_line(&out).contains("installed at"), "{what}");
                assert!(out.contains("[ok] Service removed"), "{what}");
                host.assert_only(Some(NEW), &what);
                assert_legacy_service_removed(&host, &what);
            }
        }
    }

    #[test]
    fn a_setup_without_a_legacy_service_never_runs_systemctl() {
        for shell in shells() {
            let host = Host::update(shell, NEW);
            fake_systemd(&host, None);
            let (status, out) = host.setup();
            assert_eq!(status, Some(0), "{shell}: {out}");
            assert!(systemctl_log(&host).is_empty(), "{shell}: {out}");
            assert!(!out.contains("Service"), "{shell}: {out}");
        }
    }

    #[test]
    fn a_unit_termihubs_setup_did_not_write_is_left_alone() {
        let ours_for_another_user = |host: &Host| {
            legacy_unit_text(&host.target()).replace("[Service]\n", "[Service]\nUser=me\n")
        };
        for shell in shells() {
            for unit in [
                OTHER_UNIT.to_string(),
                ours_for_another_user(&Host::new(shell)),
            ] {
                let host = Host::update(shell, NEW);
                fake_systemd(&host, Some(&unit));
                let (status, out) = host.setup();
                let what = format!("{shell}: {out}");
                assert_eq!(status, Some(0), "{what}");
                assert_eq!(std::fs::read_to_string(unit_path(&host)).unwrap(), unit);
                assert!(host.path("systemd/active").exists(), "{what}");
                assert!(systemctl_log(&host).is_empty(), "{what}");
            }
        }
    }

    #[test]
    fn a_legacy_service_that_cannot_be_removed_keeps_the_new_agent_and_says_how() {
        if is_root() {
            return;
        }
        for shell in shells() {
            let host = Host::update(shell, NEW);
            fake_systemd(&host, Some(&legacy_unit_text(&host.target())));
            let units = host.path("units");
            std::fs::set_permissions(&units, std::fs::Permissions::from_mode(0o555)).unwrap();
            let (status, out) = host.setup();
            std::fs::set_permissions(&units, std::fs::Permissions::from_mode(0o755)).unwrap();
            let what = format!("{shell}: {out}");
            assert_eq!(status, Some(0), "{what}");
            host.assert_only(Some(NEW), &what);
            assert!(unit_path(&host).exists(), "{what}");
            assert!(
                out.contains("[warn] The service could not be removed"),
                "{what}"
            );
            assert!(
                out.contains("systemctl disable --now termihub-agent"),
                "{what}"
            );
        }
    }

    #[test]
    fn a_failed_update_leaves_the_legacy_service_to_the_next_setup() {
        for shell in shells() {
            for upload in [BROKEN, FAILS_FINAL] {
                let host = Host::update(shell, upload);
                let unit = legacy_unit_text(&host.target());
                fake_systemd(&host, Some(&unit));
                let (status, out) = host.setup();
                assert_eq!(status, KEPT, "{shell}: {out}");
                assert!(systemctl_log(&host).is_empty(), "{shell}: {out}");
                assert_eq!(std::fs::read_to_string(unit_path(&host)).unwrap(), unit);
            }
        }
    }

    /// The deploy/update path runs the same removal over a plain exec, where
    /// sudo cannot ask for a password (`sudo -n`).
    fn run_deploy_cleanup(host: &Host, sudo: &str) -> (Option<i32>, String) {
        host.tool("sudo", sudo);
        let command =
            legacy_service_cleanup_command().replace(LEGACY_UNIT_DIR_LINE, &host.unit_dir_line());
        let out = Command::new("/bin/sh")
            .arg("-c")
            .arg(&command)
            .env_clear()
            .env("PATH", host.path("bin"))
            .env("HOME", host.path("home"))
            .env("LC_ALL", "C")
            .current_dir(host.path("home"))
            .output()
            .unwrap();
        let text = [out.stdout, out.stderr].concat();
        (
            out.status.code(),
            String::from_utf8_lossy(&text).into_owned(),
        )
    }

    /// A `sudo -n` that runs the command (passwordless sudo).
    const SUDO_OK: &str =
        "[ \"$1\" = -n ] || { echo 'sudo prompted' >&2; exit 9; }\nshift\nexec \"$@\"";
    /// A `sudo -n` that needs a password.
    const SUDO_NEEDS_PASSWORD: &str = "echo 'sudo: a password is required' >&2\nexit 1";

    #[test]
    fn a_deploy_removes_the_legacy_service_without_prompting() {
        let host = Host::new("/bin/sh");
        fake_systemd(&host, Some(&legacy_unit_text(&host.target())));
        let (status, out) = run_deploy_cleanup(&host, SUDO_OK);
        assert_eq!(status, Some(0), "{out}");
        assert!(out.contains("[ok] Service removed"), "{out}");
        assert_legacy_service_removed(&host, &out);
    }

    #[test]
    fn a_deploy_without_a_legacy_service_does_nothing() {
        let host = Host::new("/bin/sh");
        fake_systemd(&host, None);
        let (status, out) = run_deploy_cleanup(&host, SUDO_OK);
        assert_eq!(status, Some(0), "{out}");
        assert!(out.trim().is_empty(), "{out}");
        assert!(systemctl_log(&host).is_empty(), "{out}");

        let host = Host::new("/bin/sh");
        fake_systemd(&host, Some(OTHER_UNIT));
        let (status, out) = run_deploy_cleanup(&host, SUDO_OK);
        assert_eq!(status, Some(0), "{out}");
        assert_eq!(
            std::fs::read_to_string(unit_path(&host)).unwrap(),
            OTHER_UNIT
        );
        assert!(systemctl_log(&host).is_empty(), "{out}");
    }

    /// Run the read-only probe of a finished setup (#7858), with no sudo at all.
    fn run_probe(host: &Host) -> Option<bool> {
        let command =
            legacy_service_probe_command().replace(LEGACY_UNIT_DIR_LINE, &host.unit_dir_line());
        let out = Command::new("/bin/sh")
            .arg("-c")
            .arg(&command)
            .env_clear()
            .env("PATH", host.path("bin"))
            .env("HOME", host.path("home"))
            .env("LC_ALL", "C")
            .current_dir(host.path("home"))
            .output()
            .unwrap();
        parse_legacy_service_probe(&String::from_utf8_lossy(&out.stdout))
    }

    #[test]
    fn the_probe_finds_only_the_root_unit_and_changes_nothing() {
        let host = Host::new("/bin/sh");
        let unit = legacy_unit_text(&host.target());
        fake_systemd(&host, Some(&unit));
        assert_eq!(run_probe(&host), Some(true));
        assert_eq!(std::fs::read_to_string(unit_path(&host)).unwrap(), unit);
        assert!(systemctl_log(&host).is_empty());

        let host = Host::new("/bin/sh");
        fake_systemd(&host, None);
        assert_eq!(run_probe(&host), Some(false));

        let host = Host::new("/bin/sh");
        fake_systemd(&host, Some(OTHER_UNIT));
        assert_eq!(run_probe(&host), Some(false));
    }

    #[test]
    fn a_deploy_that_needs_a_password_keeps_the_unit_and_says_how() {
        if is_root() {
            return;
        }
        let host = Host::new("/bin/sh");
        fake_systemd(&host, Some(&legacy_unit_text(&host.target())));
        let units = host.path("units");
        std::fs::set_permissions(&units, std::fs::Permissions::from_mode(0o555)).unwrap();
        let (status, out) = run_deploy_cleanup(&host, SUDO_NEEDS_PASSWORD);
        std::fs::set_permissions(&units, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_ne!(status, Some(0), "{out}");
        assert!(unit_path(&host).exists(), "{out}");
        assert!(
            out.contains("[warn] The service could not be removed"),
            "{out}"
        );
        assert!(!out.contains("sudo prompted"), "{out}");
    }

    /// A `sync` that logs its arguments, answers `--version` as GNU coreutils
    /// when `gnu`, and otherwise blocks for `block` seconds, like a flush
    /// stuck on a slow disk.
    fn blocking_sync(host: &Host, gnu: bool, block: u32) {
        let version = if gnu {
            "echo 'sync (GNU coreutils) 9.4'"
        } else {
            "true"
        };
        host.tool(
            "sync",
            &format!(
                "echo \"sync $*\" >> '{}'\n\
                 [ \"$1\" = --version ] && {{ {version}; exit 0; }}\n\
                 echo $$ >> '{}'\n\
                 exec /bin/sleep {block}",
                host.path("sync.log").display(),
                host.path("sync.pids").display()
            ),
        );
    }

    fn sync_calls(host: &Host) -> Vec<String> {
        std::fs::read_to_string(host.path("sync.log"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    #[test]
    fn macos_and_bsd_never_run_the_global_sync() {
        // BSD/macOS `sync` ignores its argument and flushes every mount, which
        // blocked an install for good on a Mac with a slow disk (#6689).
        for shell in shells() {
            for os in ["Darwin", "FreeBSD"] {
                let host = Host::update(shell, NEW);
                host.tool("uname", &format!("echo {os}"));
                blocking_sync(&host, false, 600);
                let (status, out) = host.setup();
                let what = format!("{shell} {os}: {out}");
                assert_eq!(status, Some(0), "{what}");
                host.assert_only(Some(NEW), &what);
                assert!(sync_calls(&host).is_empty(), "{what}");
            }
        }
    }

    #[test]
    fn linux_flushes_only_the_new_agent_and_its_dir() {
        for shell in shells() {
            let host = Host::update(shell, NEW);
            host.tool("uname", "echo Linux");
            host.tool("sleep", "exec /bin/sleep \"$@\"");
            blocking_sync(&host, true, 0);
            let (status, out) = host.setup();
            let what = format!("{shell}: {out}");
            assert_eq!(status, Some(0), "{what}");
            host.assert_only(Some(NEW), &what);
            assert!(!out.contains("Still flushing"), "{what}");
            let flushed: Vec<String> = sync_calls(&host)
                .into_iter()
                .filter(|c| c != "sync --version")
                .collect();
            let new = host.file(".new.");
            let expected_dir = format!("sync {}", host.path("opt").display());
            assert_eq!(flushed.len(), 2, "{flushed:?}: {what}");
            assert!(
                flushed[0].starts_with(&format!("sync {}", new.display())),
                "{flushed:?}: {what}"
            );
            assert_eq!(flushed[1], expected_dir, "{what}");
        }
    }

    #[test]
    fn a_flush_that_never_ends_does_not_stop_the_setup() {
        for shell in shells() {
            let host = Host::update(shell, NEW);
            host.tool("uname", "echo Linux");
            host.tool("sleep", "exec /bin/sleep \"$@\"");
            blocking_sync(&host, true, 600);
            let script = without_markers(&host.script(&host.target()))
                .replace("FLUSH_SECONDS=20", "FLUSH_SECONDS=2");
            let started = std::time::Instant::now();
            let (status, out) = host.run(&script);
            let what = format!("{shell}: {out}");
            assert!(started.elapsed().as_secs() < 30, "{what}");
            assert_eq!(status, Some(0), "{what}");
            host.assert_only(Some(NEW), &what);
            assert!(
                out.contains("[..] Still flushing") && out.contains("continuing without it"),
                "{what}"
            );
            // The blocked flushes are left to themselves; end them here.
            let pids = std::fs::read_to_string(host.path("sync.pids")).unwrap_or_default();
            assert_eq!(pids.lines().count(), 2, "{what}");
            for pid in pids.lines() {
                let _ = Command::new("/bin/kill").arg(pid.trim()).status();
            }
        }
    }
}
