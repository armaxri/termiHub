//! Current per-process CPU for Linux-like remotes (SSH / Docker / WSL, #9339).
//!
//! `ps pcpu` is CPU time divided by time since the process started — a
//! lifetime average. A daemon that idled for a week and has spun at 100% for
//! five minutes reads ~0.5% and drops out of the top 50. The local and agent
//! hosts measure *current* use (two `sysinfo` refreshes), so the remote path
//! must too.
//!
//! `process_list_script!` builds one shell command that, where `/proc` is
//! readable, prints the `cpu*` lines of `/proc/stat` and every
//! `/proc/<pid>/stat` twice about half a second apart, then the usual `ps`
//! table (still needed for the user name and `pmem`). The parser turns the two
//! samples into a current per-core percentage per pid:
//!
//! ```text
//! cpu% = Δ(utime + stime) / (Δ(total jiffies) / cores) × 100
//! ```
//!
//! The same per-core convention as `ps`, `top` and `sysinfo`: a process busy
//! on two cores reads 200%. Using the host's own jiffy totals avoids assuming a
//! clock-tick rate or trusting `sleep`'s accuracy.
//!
//! Where `/proc` is missing (a macOS remote, a stripped host) or the samples
//! are unusable, the `ps` value stays and the result says the CPU column is an
//! average ([`ProcessSample::cpu_is_average`]), so the UI can say so.

use std::collections::HashMap;

use super::process::{parse_ps_rows, ProcessInfo};

/// Marker line before each `/proc` sample in the list script's output.
pub const SAMPLE_MARKER: &str = "@@termihub-proc-sample";

/// Marker line before the `ps` table in the list script's output.
pub const PS_MARKER: &str = "@@termihub-ps";

/// The list script for a `ps --sort` key. Both sort keys share it; the key is a
/// literal spliced in at compile time, never runtime text. No single quote
/// appears inside: the body is wrapped in `sh -c '…'` so it runs the same
/// under any login shell (fish, zsh, BusyBox ash).
macro_rules! process_list_script {
    ($sort:literal) => {
        concat!(
            "sh -c 'export LC_ALL=C LANG=C; ",
            "s() { echo @@termihub-proc-sample; ",
            "while read -r l; do case \"$l\" in cpu*) echo \"$l\";; esac; done < /proc/stat; ",
            "cat /proc/[0-9]*/stat 2>/dev/null; }; ",
            "if [ -r /proc/stat ]; then s; sleep 0.5 2>/dev/null || sleep 1; s; fi; ",
            "echo @@termihub-ps; ",
            "ps -eo pid,user,pcpu,pmem,comm --sort=",
            $sort,
            " 2>/dev/null || ps -eo pid,user,pcpu,pmem,comm'"
        )
    };
}
pub(crate) use process_list_script;

/// Processes parsed from the list script's output.
#[derive(Debug, Clone, PartialEq)]
pub struct ProcessSample {
    /// Every row of the `ps` table, with `cpu_percent` replaced by the
    /// measured current value when the samples allowed it.
    pub processes: Vec<ProcessInfo>,
    /// `true` when no current value could be measured and `cpu_percent` is
    /// `ps`'s own figure — an average, not current use.
    pub cpu_is_average: bool,
}

/// One `/proc` snapshot: the host's jiffy total, its core count, and each
/// pid's `utime + stime`.
#[derive(Debug, Clone, PartialEq, Default)]
struct ProcSnapshot {
    total_jiffies: u64,
    cores: usize,
    process_jiffies: HashMap<u32, u64>,
}

/// Parse a `/proc/<pid>/stat` line into `(pid, utime + stime)`.
///
/// The command name sits in parentheses and may itself hold spaces or `)`, so
/// the fields are counted from the *last* `)`. `None` for anything malformed.
fn parse_pid_stat(line: &str) -> Option<(u32, u64)> {
    let open = line.find('(')?;
    let close = line.rfind(')')?;
    if close < open {
        return None;
    }
    let pid = line[..open].trim().parse().ok()?;
    // After `)`: state(0) ppid pgrp session tty_nr tpgid flags minflt cminflt
    // majflt cmajflt utime(11) stime(12).
    let mut fields = line[close + 1..].split_whitespace().skip(11);
    let utime: u64 = fields.next()?.parse().ok()?;
    let stime: u64 = fields.next()?.parse().ok()?;
    Some((pid, utime.saturating_add(stime)))
}

/// Sum the jiffy columns of a `/proc/stat` `cpu` line. `None` if malformed.
fn parse_cpu_total(line: &str) -> Option<u64> {
    let mut sum = 0u64;
    let mut count = 0;
    for field in line.split_whitespace().skip(1) {
        sum = sum.saturating_add(field.parse::<u64>().ok()?);
        count += 1;
    }
    (count >= 4).then_some(sum)
}

/// Parse one sample section (the lines after a [`SAMPLE_MARKER`]).
fn parse_snapshot(section: &[&str]) -> Option<ProcSnapshot> {
    let mut snapshot = ProcSnapshot::default();
    let mut have_total = false;
    for line in section {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("cpu") {
            if rest.starts_with(char::is_whitespace) {
                snapshot.total_jiffies = parse_cpu_total(line)?;
                have_total = true;
            } else if rest.starts_with(|c: char| c.is_ascii_digit()) {
                snapshot.cores += 1;
            }
        } else if let Some((pid, jiffies)) = parse_pid_stat(line) {
            snapshot.process_jiffies.insert(pid, jiffies);
        }
    }
    have_total.then_some(snapshot)
}

/// Current per-core CPU% for every pid in `after`, from two snapshots.
///
/// A pid missing from `before` started during the interval, so all its
/// jiffies fall inside it. `None` when the host's total did not advance (no
/// interval to divide by).
fn current_cpu_percents(before: &ProcSnapshot, after: &ProcSnapshot) -> Option<HashMap<u32, f64>> {
    let total = after.total_jiffies.checked_sub(before.total_jiffies)?;
    if total == 0 {
        return None;
    }
    let per_core = total as f64 / after.cores.max(1) as f64;
    Some(
        after
            .process_jiffies
            .iter()
            .map(|(pid, now)| {
                let then = before.process_jiffies.get(pid).copied().unwrap_or(0);
                // A reused pid can read lower than before: count it as idle.
                let used = now.saturating_sub(then) as f64;
                let percent = (used / per_core * 100.0 * 10.0).round() / 10.0;
                (*pid, percent)
            })
            .collect(),
    )
}

/// Parse the output of the process list command
/// ([`PROCESS_LIST_COMMAND`](super::PROCESS_LIST_COMMAND)).
///
/// Output without the markers (a plain `ps` table) is accepted too and
/// reported as an average. Malformed lines are skipped, never panicked on:
/// this output comes from an untrusted remote.
pub fn parse_process_list_output(output: &str) -> ProcessSample {
    let lines: Vec<&str> = output.lines().collect();
    let Some(ps_at) = lines.iter().position(|l| l.trim() == PS_MARKER) else {
        return ProcessSample {
            processes: parse_ps_rows(output),
            cpu_is_average: true,
        };
    };
    let mut processes = parse_ps_rows(&lines[ps_at + 1..].join("\n"));

    let sample_lines = &lines[..ps_at];
    let starts: Vec<usize> = sample_lines
        .iter()
        .enumerate()
        .filter(|(_, l)| l.trim() == SAMPLE_MARKER)
        .map(|(i, _)| i)
        .collect();
    let current = match starts.as_slice() {
        [first, second] => parse_snapshot(&sample_lines[first + 1..*second])
            .zip(parse_snapshot(&sample_lines[second + 1..]))
            .and_then(|(before, after)| current_cpu_percents(&before, &after)),
        _ => None,
    };

    let Some(current) = current else {
        return ProcessSample {
            processes,
            cpu_is_average: true,
        };
    };
    for process in &mut processes {
        // A process that started after the second sample has no reading yet.
        process.cpu_percent = current.get(&process.pid).copied().unwrap_or(0.0);
    }
    ProcessSample {
        processes,
        cpu_is_average: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A `/proc/<pid>/stat` line with the given utime/stime.
    fn stat(pid: u32, comm: &str, utime: u64, stime: u64) -> String {
        format!("{pid} ({comm}) S 1 {pid} {pid} 0 -1 4194560 100 0 0 0 {utime} {stime} 0 0 20 0 1 0 50 1000 200")
    }

    /// Recorded from a 4-core host: `idled-daemon` idled for a week and is
    /// now spinning one full core; `old-build` used lots of CPU long ago and
    /// is idle now. `ps pcpu` ranks them the wrong way round.
    fn recorded_output() -> String {
        let mut out = String::new();
        out.push_str("@@termihub-proc-sample\n");
        out.push_str("cpu  10000 0 5000 85000 0 0 0 0 0 0\n");
        for i in 0..4 {
            out.push_str(&format!("cpu{i} 2500 0 1250 21250 0 0 0 0 0 0\n"));
        }
        out.push_str(&stat(1, "systemd", 500, 300));
        out.push('\n');
        out.push_str(&stat(700, "idled-daemon", 4000, 1000));
        out.push('\n');
        out.push_str(&stat(900, "old-build", 90000, 9000));
        out.push('\n');
        out.push_str(&stat(950, "multi thread (x)", 100, 0));
        out.push('\n');
        // 200 jiffies of wall time per core pass = 800 in total.
        out.push_str("@@termihub-proc-sample\n");
        out.push_str("cpu  10500 0 5100 85200 0 0 0 0 0 0\n");
        for i in 0..4 {
            out.push_str(&format!("cpu{i} 2625 0 1275 21300 0 0 0 0 0 0\n"));
        }
        out.push_str(&stat(1, "systemd", 500, 302));
        out.push('\n');
        out.push_str(&stat(700, "idled-daemon", 4190, 1010));
        out.push('\n');
        out.push_str(&stat(900, "old-build", 90000, 9000));
        out.push('\n');
        out.push_str(&stat(950, "multi thread (x)", 400, 100));
        out.push('\n');
        out.push_str(&stat(990, "new-job", 40, 10));
        out.push('\n');
        out.push_str("@@termihub-ps\n");
        out.push_str("  PID USER     %CPU %MEM COMMAND\n");
        out.push_str("  900 builder  45.0  2.0 old-build\n");
        out.push_str("    1 root      0.1  0.1 systemd\n");
        out.push_str("  700 svc       0.5  1.0 idled-daemon\n");
        out.push_str("  950 app       0.2  0.5 multi thread (x)\n");
        out.push_str("  990 app       0.0  0.1 new-job\n");
        out.push_str(" 1200 app       0.0  0.1 after-sample\n");
        out
    }

    fn cpu_of(sample: &ProcessSample, pid: u32) -> f64 {
        sample
            .processes
            .iter()
            .find(|p| p.pid == pid)
            .map(|p| p.cpu_percent)
            .unwrap_or_else(|| panic!("pid {pid} missing"))
    }

    #[test]
    fn pid_stat_counts_fields_after_the_last_paren() {
        assert_eq!(
            parse_pid_stat(&stat(42, "a) b (c", 7, 3)),
            Some((42, 10)),
            "a comm holding spaces and parens must not shift the fields"
        );
        assert_eq!(parse_pid_stat("garbage"), None);
        assert_eq!(parse_pid_stat("12 (x) S 1 2"), None, "too few fields");
        assert_eq!(parse_pid_stat("x (y) S 1 2 3 4 5 6 7 8 9 10 11 12"), None);
    }

    #[test]
    fn cpu_total_sums_every_column() {
        assert_eq!(parse_cpu_total("cpu  1 2 3 4 5"), Some(15));
        assert_eq!(parse_cpu_total("cpu 1 x 3 4"), None);
        assert_eq!(parse_cpu_total("cpu 1 2"), None);
    }

    #[test]
    fn current_cpu_is_the_delta_per_core() {
        let sample = parse_process_list_output(&recorded_output());
        assert!(!sample.cpu_is_average);
        // 200 of 200 per-core jiffies: one full core.
        assert_eq!(cpu_of(&sample, 700), 100.0);
        // Idle now, whatever its lifetime average says.
        assert_eq!(cpu_of(&sample, 900), 0.0);
        assert_eq!(cpu_of(&sample, 1), 1.0);
        // Busy on more than one core: past 100%, the per-core convention.
        assert_eq!(cpu_of(&sample, 950), 200.0);
        // Started inside the interval: all its jiffies count.
        assert_eq!(cpu_of(&sample, 990), 25.0);
        // Started after the second sample: no reading yet.
        assert_eq!(cpu_of(&sample, 1200), 0.0);
        // `pmem` and the user still come from `ps`.
        let daemon = sample.processes.iter().find(|p| p.pid == 700).unwrap();
        assert_eq!(daemon.user, "svc");
        assert_eq!(daemon.memory_percent, 1.0);
        assert_eq!(daemon.name, "idled-daemon");
    }

    #[test]
    fn no_proc_samples_falls_back_to_the_ps_average() {
        let output = "@@termihub-ps\n  PID USER %CPU %MEM COMMAND\n  12 u 3.5 1.0 sshd\n";
        let sample = parse_process_list_output(output);
        assert!(sample.cpu_is_average);
        assert_eq!(sample.processes.len(), 1);
        assert_eq!(sample.processes[0].cpu_percent, 3.5);
    }

    #[test]
    fn a_plain_ps_table_is_an_average() {
        let sample =
            parse_process_list_output("  PID USER %CPU %MEM COMMAND\n  12 u 3.5 1.0 sshd\n");
        assert!(sample.cpu_is_average);
        assert_eq!(sample.processes[0].cpu_percent, 3.5);
    }

    #[test]
    fn unusable_samples_fall_back_to_the_ps_average() {
        // One sample only (the host died mid-script), a stalled jiffy total,
        // and a garbled cpu line: all keep `ps`'s figure and say so.
        let ps = "@@termihub-ps\n  PID USER %CPU %MEM COMMAND\n  12 u 3.5 1.0 sshd\n";
        let one = format!(
            "@@termihub-proc-sample\ncpu  1 2 3 4\n{}\n{ps}",
            stat(12, "sshd", 1, 1)
        );
        let stalled = format!(
            "@@termihub-proc-sample\ncpu  1 2 3 4\n{s}\n@@termihub-proc-sample\ncpu  1 2 3 4\n{s}\n{ps}",
            s = stat(12, "sshd", 1, 1)
        );
        let garbled =
            format!("@@termihub-proc-sample\ncpu  x\n@@termihub-proc-sample\ncpu  1 2 3 4\n{ps}");
        for output in [one, stalled, garbled] {
            let sample = parse_process_list_output(&output);
            assert!(sample.cpu_is_average, "{output}");
            assert_eq!(sample.processes[0].cpu_percent, 3.5, "{output}");
        }
    }

    #[test]
    fn script_runs_under_sh_with_no_inner_single_quote() {
        let script = process_list_script!("-pcpu");
        let body = script
            .strip_prefix("sh -c '")
            .and_then(|s| s.strip_suffix('\''))
            .expect("wrapped in sh -c '…'");
        assert!(!body.contains('\''), "{body}");
        assert!(body.contains("/proc/stat"));
        assert!(body.contains("ps -eo pid,user,pcpu,pmem,comm --sort=-pcpu"));
        // macOS/BusyBox `ps` rejects `--sort`: retry without it.
        assert!(body.ends_with("|| ps -eo pid,user,pcpu,pmem,comm"));
    }
}
