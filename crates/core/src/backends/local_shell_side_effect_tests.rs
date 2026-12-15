//! What termiHub's shell integration leaves behind in the user's own shell
//! (#5009): history entries, shell functions and variables, `PROMPT_COMMAND`
//! / `PS1` changes. Measured on a real `bash` / `zsh` through [`LocalShell`].
//!
//! `audit_injected_setup_side_effects` (ignored; run with `--ignored
//! --nocapture`) prints the table for the injected setup next to a plain
//! shell, which is the evidence for #5009's audit; with `TERMIHUB_REPORT_DIR`
//! set it also writes them as `shell-side-effects.json` (#5352). The other tests assert
//! that a session with the injection off leaves the shell exactly as a plain
//! shell, while the file browser still follows its directory.

use super::*;
use crate::backends::local_shell_scratch_env::ScratchShellEnv;
use serial_test::serial;
use std::path::Path;
use std::time::Duration;

fn installed(binary: &str) -> bool {
    ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"]
        .iter()
        .any(|dir| Path::new(dir).join(binary).exists())
}

/// One shell's observable state, as printed by [`PROBE`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(super) struct ShellState {
    /// History entries (in-session `fc -ln 1`) that mention termiHub.
    pub history_in_session: usize,
    /// Lines of the history file written at exit that mention termiHub.
    pub history_file: usize,
    /// Every line of the history file written at exit.
    pub history_lines: Vec<String>,
    /// Shell functions whose name or body mentions termiHub.
    pub functions: usize,
    /// Shell variables named like termiHub's.
    pub variables: usize,
    pub prompt_command: String,
    pub ps1: String,
    pub ps0: String,
    pub precmd: String,
}

/// Printed by the shell; every value on its own marked line. The `$((…))`
/// arithmetic keeps the markers out of the command's own echo.
const PROBE: &str = concat!(
    r#"echo "TH$((1))HIST:$(fc -ln 1 2>/dev/null | grep -c termihub)"; "#,
    r#"echo "TH$((1))FUNCS:$(typeset -f 2>/dev/null | grep -c termihub)"; "#,
    r#"echo "TH$((1))VARS:$(set 2>/dev/null | grep -c '^__termihub\|^__th_')"; "#,
    r#"echo "TH$((1))PC:${PROMPT_COMMAND[*]}"; "#,
    r#"echo "TH$((1))PS1:$PS1"; "#,
    r#"echo "TH$((1))PS0:$PS0"; "#,
    r#"echo "TH$((1))PRECMD:${precmd_functions[*]}"; "#,
    r#"echo "TH$((1))END""#,
);

fn field(out: &str, name: &str) -> String {
    let key = format!("TH1{name}:");
    out.lines()
        .rev()
        .find_map(|l| {
            l.find(&key)
                .map(|i| l[i + key.len()..].trim_end().to_string())
        })
        .unwrap_or_default()
}

async fn read_until(rx: &mut crate::connection::OutputReceiver, out: &mut String, needle: &str) {
    let ok = tokio::time::timeout(Duration::from_secs(60), async {
        while !out.contains(needle) {
            match rx.recv().await {
                Some(chunk) => out.push_str(&String::from_utf8_lossy(&chunk)),
                None => return false,
            }
        }
        true
    })
    .await
    .unwrap_or(false);
    assert!(ok, "timed out waiting for {needle:?}: {out:?}");
}

/// The command typed as the user, before the probe.
const USER_COMMAND: &str = "echo user-$((1))-command";

/// Start `shell_name` with the injection on or off, let it settle, run a
/// user command ([`USER_COMMAND`]), probe its state ([`PROBE`]), `exit`, and
/// read the history file.
pub(super) async fn measure(shell_name: &str, integration: Option<bool>) -> ShellState {
    let home = tempfile::tempdir().expect("temp HOME");
    let hist = home.path().join(".th_history");
    let h = hist.to_string_lossy().to_string();
    // No /etc/zshrc & co. (#5452): Debian/Ubuntu's runs `compinit`, which
    // on a runner whose completion directories `compaudit` finds insecure
    // stops at an "Ignore insecure directories?" question that eats the
    // typed command.
    // Both measurements (plain and injected) skip them alike.
    std::fs::write(home.path().join(".zshenv"), "setopt no_global_rcs\n").expect("zshenv");
    // History on, written at exit, no ignorespace — the default on macOS
    // and Fedora (Debian/Ubuntu's .bashrc sets ignoreboth).
    std::fs::write(
        home.path().join(".zshrc"),
        format!("HISTFILE='{h}'\nSAVEHIST=1000\nHISTSIZE=1000\n"),
    )
    .expect("zshrc");
    let bash_rc = format!("HISTFILE='{h}'\nHISTSIZE=1000\nHISTFILESIZE=1000\nset -o history\n");
    std::fs::write(home.path().join(".bash_profile"), &bash_rc).expect("profile");
    std::fs::write(home.path().join(".bashrc"), &bash_rc).expect("bashrc");
    let home_str = home.path().to_string_lossy().to_string();
    let mut shell = ScratchShellEnv::new().local_shell();
    let mut settings = serde_json::json!({
            "shell": shell_name,
            "envVars": [
                { "key": "HOME", "value": home_str },
                { "key": "ZDOTDIR", "value": home_str },
                { "key": "XDG_CONFIG_HOME", "value": format!("{home_str}/.config") },
                { "key": "XDG_DATA_HOME", "value": format!("{home_str}/.local/share") },
                { "key": "XDG_STATE_HOME", "value": format!("{home_str}/.local/state") },
                { "key": "XDG_CACHE_HOME", "value": format!("{home_str}/.cache") },
                // Like an app started from Finder/Dock: no Terminal.app
                // session history or cwd hooks inherited from the test runner.
                { "key": "TERM_PROGRAM", "value": "" },
                { "key": "SHELL_SESSION_HISTORY", "value": "0" },
            ],
    });
    if let Some(on) = integration {
        settings["shellIntegration"] = serde_json::Value::Bool(on);
    }
    shell.connect(settings).await.expect("connect");
    let mut rx = shell.subscribe_output();
    let mut out = String::new();
    // Let startup (and any setup) finish, then type like a user.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    while let Ok(Some(c)) = tokio::time::timeout(Duration::from_millis(200), rx.recv()).await {
        out.push_str(&String::from_utf8_lossy(&c));
    }
    shell
        .write(format!("{USER_COMMAND}\r").as_bytes())
        .expect("write");
    read_until(&mut rx, &mut out, "user-1-command").await;
    shell.write(format!("{PROBE}\r").as_bytes()).expect("write");
    read_until(&mut rx, &mut out, "TH1END").await;
    shell.write(b"exit\r").expect("write");
    let _ = tokio::time::timeout(Duration::from_secs(5), async {
        while rx.recv().await.is_some() {}
    })
    .await;
    // The shell writes its history file as it exits.
    for _ in 0..50 {
        if hist.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    shell.disconnect().await.ok();
    let file = std::fs::read_to_string(&hist).unwrap_or_default();
    ShellState {
        history_in_session: field(&out, "HIST").parse().unwrap_or(usize::MAX),
        history_file: file.lines().filter(|l| l.contains("termihub")).count(),
        history_lines: file.lines().map(str::to_string).collect(),
        functions: field(&out, "FUNCS").parse().unwrap_or(usize::MAX),
        variables: field(&out, "VARS").parse().unwrap_or(usize::MAX),
        prompt_command: field(&out, "PC"),
        ps1: field(&out, "PS1"),
        ps0: field(&out, "PS0"),
        precmd: field(&out, "PRECMD"),
    }
}

#[tokio::test]
#[serial(local_pty)]
#[ignore = "audit: prints the side-effect table; lane: integration-fixtures.yml#native-sshd"]
async fn audit_injected_setup_side_effects() {
    let mut rows = Vec::new();
    for shell in ["bash", "zsh"] {
        if !installed(shell) {
            continue;
        }
        let plain = measure(shell, Some(false)).await;
        let injected = measure(shell, Some(true)).await;
        eprintln!("AUDIT {shell} plain    = {plain:?}");
        eprintln!("AUDIT {shell} injected = {injected:?}");
        rows.extend(audit_rows(shell, &plain, &injected));
    }
    write_audit_report(&rows);
}

/// Whether a prompt hook value carries termiHub's setup.
fn prompt_touched(value: &str) -> usize {
    usize::from(value.contains("termihub") || value.contains("133;"))
}

/// The audit's report rows for one shell (#5352): each count with the injected
/// setup, next to the same count for a plain shell. Reported, not asserted —
/// the injected setup is opt-in and #5009 documents what it leaves behind.
fn audit_rows(shell: &str, plain: &ShellState, injected: &ShellState) -> Vec<serde_json::Value> {
    let counts = |s: &ShellState| {
        [
            (
                "history entries mentioning termihub (in session)",
                s.history_in_session,
            ),
            ("history file lines mentioning termihub", s.history_file),
            ("shell functions mentioning termihub", s.functions),
            ("termiHub shell variables", s.variables),
            ("PROMPT_COMMAND changed", prompt_touched(&s.prompt_command)),
            ("PS1 changed", prompt_touched(&s.ps1)),
            ("PS0 changed", prompt_touched(&s.ps0)),
            ("precmd_functions changed", prompt_touched(&s.precmd)),
        ]
    };
    counts(injected)
        .into_iter()
        .zip(counts(plain))
        .map(|((metric, value), (_, baseline))| {
            serde_json::json!({
                "metric": format!("{shell} · {metric}"),
                "value": value,
                "baseline": baseline,
                "baseline_label": "plain shell",
                "verdict": "info",
            })
        })
        .collect()
}

/// Write `shell-side-effects.json` into `$TERMIHUB_REPORT_DIR` when it is set
/// (the nightly lane renders it with `scripts/internal/render-report-summary.mjs`
/// and uploads it); otherwise write nothing.
fn write_audit_report(rows: &[serde_json::Value]) {
    let Some(dir) = std::env::var_os("TERMIHUB_REPORT_DIR") else {
        return;
    };
    let dir = std::path::PathBuf::from(dir);
    std::fs::create_dir_all(&dir).expect("create TERMIHUB_REPORT_DIR");
    let report = serde_json::json!({
        "schema": 1,
        "report": "shell-side-effects",
        "title": "Injected shell setup side effects",
        "rows": rows,
    });
    let text = serde_json::to_string_pretty(&report).expect("serialise the audit report");
    std::fs::write(dir.join("shell-side-effects.json"), text).expect("write the audit report");
}

#[test]
fn audit_rows_pair_each_injected_count_with_the_plain_shell() {
    let plain = ShellState::default();
    let injected = ShellState {
        history_file: 2,
        prompt_command: "__termihub_precmd".into(),
        ..ShellState::default()
    };
    let rows = audit_rows("bash", &plain, &injected);
    assert_eq!(rows.len(), 8);
    assert_eq!(
        rows[1],
        serde_json::json!({
            "metric": "bash · history file lines mentioning termihub",
            "value": 2,
            "baseline": 0,
            "baseline_label": "plain shell",
            "verdict": "info",
        })
    );
    assert_eq!(rows[4]["value"], 1, "PROMPT_COMMAND carries the hook");
    assert_eq!(rows[5]["value"], 0, "PS1 untouched");
}

/// #5009 (c): a session with default settings leaves the user's shell as a
/// plain shell — no history entry, no function or variable, `PROMPT_COMMAND`,
/// `precmd_functions`, `PS1` and `PS0` untouched.
#[tokio::test]
#[serial(local_pty)]
async fn a_default_session_leaves_the_shell_untouched() {
    for shell in ["bash", "zsh"] {
        if !installed(shell) {
            continue;
        }
        let state = measure(shell, None).await;
        // The history holds exactly what the test typed — nothing termiHub
        // typed. (#5061: this is the line-by-line evidence; the counts below
        // only see lines that mention termihub.)
        assert_eq!(
            state.history_lines,
            [USER_COMMAND, PROBE, "exit"],
            "{shell}: only the test's own commands: {state:?}"
        );
        // The probe line itself is the one history entry that mentions
        // termihub. In session, bash 5 lists it from the probe's own `fc`;
        // macOS's /bin/bash 3.2 leaves the running line out (#5061), and zsh
        // only adds it after the line has run.
        let own = usize::from(shell == "bash");
        assert!(
            state.history_in_session <= own,
            "{shell}: in-session history: {state:?}"
        );
        assert_eq!(
            state.history_file, 1,
            "{shell}: only the probe line: {state:?}"
        );
        assert_eq!(
            (state.functions, state.variables),
            (0, 0),
            "{shell}: {state:?}"
        );
        for value in [&state.prompt_command, &state.ps1, &state.ps0, &state.precmd] {
            assert!(
                !value.contains("termihub") && !value.contains("133;"),
                "{shell}: the prompt was changed: {state:?}"
            );
        }
    }
}

/// #5009 (a, b, d): a default session shows the rc output, nothing of
/// termiHub's, and the file browser still follows the shell — from the OSC 7
/// the backend adds after reading the directory from the OS.
#[tokio::test]
#[serial(local_pty)]
async fn a_default_session_follows_cwd_without_typing_anything() {
    for shell_name in ["bash", "zsh"] {
        if !installed(shell_name) {
            continue;
        }
        let home = tempfile::tempdir().expect("temp HOME");
        let rc = "echo 'RC-BANNER-LINE'\n";
        for f in [".zshrc", ".bash_profile", ".bashrc"] {
            std::fs::write(home.path().join(f), rc).expect("rc");
        }
        let target = tempfile::tempdir().expect("target dir");
        let home_str = home.path().to_string_lossy().to_string();
        let mut shell = ScratchShellEnv::new().local_shell();
        shell
            .connect(serde_json::json!({
                "shell": shell_name,
                "startingDirectory": home_str,
                "envVars": [
                    { "key": "HOME", "value": home_str },
                    { "key": "ZDOTDIR", "value": home_str },
                    { "key": "TERM_PROGRAM", "value": "" },
                    { "key": "SHELL_SESSION_HISTORY", "value": "0" },
                ],
            }))
            .await
            .expect("connect");
        let mut rx = shell.subscribe_output();
        let mut out = String::new();
        let home_name = home
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .to_string();
        read_until(&mut rx, &mut out, &home_name).await;
        assert!(out.contains("RC-BANNER-LINE"), "{shell_name}: {out:?}");
        // The start directory is reported once the first prompt settles.
        read_until(&mut rx, &mut out, "\x1b]7;file://").await;

        let cd = format!("cd '{}'\r", target.path().display());
        shell.write(cd.as_bytes()).expect("write");
        let target_name = target
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .to_string();
        let osc_target = format!("{target_name}\x07");
        read_until(&mut rx, &mut out, &osc_target).await;
        for leak in [
            "__termihub",
            "[termiHub]",
            "PROMPT_COMMAND",
            "precmd_functions",
            "6973;",
        ] {
            assert!(!out.contains(leak), "{shell_name}: {leak:?} shown: {out:?}");
        }
        assert!(
            !out.contains("\x1b]133;"),
            "{shell_name}: no hook installed: {out:?}"
        );
        shell.disconnect().await.ok();
    }
}
