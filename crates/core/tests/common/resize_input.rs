//! Resize, then type a line: does every byte reach the shell? (#6078)
//!
//! On the Windows lanes the first character of a line typed shortly after a
//! terminal resize was lost twice in one nightly, in an MSYS2 bash, over SSH
//! (Win32-OpenSSH) and in a local ConPTY session. Our write path is ruled out
//! for SSH (`ssh_input_after_resize.rs`, #6074) and a local shell gets one
//! `write_all` of the whole line, so what is left is ConPTY and the MSYS2
//! (Cygwin) console.
//!
//! [`run_rounds`] measures it: for each kind of resize (none, as the control;
//! rows only; columns only) and each wait between the resize and the input (0, 100, 300 and
//! 1000 ms), `rounds` times: resize, wait, type `echo QX<marker>` with Enter,
//! and read what the shell did with it. A line the shell ran prints its
//! marker; a line that lost bytes runs a command bash does not know
//! (`bash: cho: command not found`), which names exactly what arrived. Every
//! round records how long our resize call took, how long after it the input
//! was written, how long the write took, and when the first output after the
//! write arrived. [`Report`] prints one line per round and a summary per kind
//! and wait, so one run says:
//!
//! - losses only right after a resize, and fewer the longer the wait: the
//!   shell's console loses input around a resize (ConPTY or the Cygwin
//!   console; compare the local and the SSH session and the two bashes);
//! - losses whatever the wait, or in the no-resize control too: not about the
//!   resize;
//! - no losses here but in the app: the app's own ordering (the frontend's
//!   hold after a resize, `shellRedrawWait.ts`), not the PTY.
//!
//! Opt-in (`TERMIHUB_RESIZE_INPUT_REPRO=1`): the Windows SSH Host lane runs it,
//! `TERMIHUB_RESIZE_INPUT_ROUNDS` sets the rounds (default 10).

use std::fmt::Write as _;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The env var that turns the repro on.
pub const ENABLE_ENV: &str = "TERMIHUB_RESIZE_INPUT_REPRO";
/// The env var that sets the rounds per kind and wait.
pub const ROUNDS_ENV: &str = "TERMIHUB_RESIZE_INPUT_ROUNDS";

/// Every kind, the control first.
pub const KINDS: [ResizeKind; 3] = [ResizeKind::None, ResizeKind::Rows, ResizeKind::Cols];

/// The waits between the resize and the input, in ms.
pub const WAITS_MS: [u64; 4] = [0, 100, 300, 1000];

/// How long a round waits for the shell to answer the line.
const ANSWER_DEADLINE: Duration = Duration::from_secs(10);

/// Whether the repro runs, and how many rounds; `None` when it is off.
pub fn enabled_rounds() -> Option<usize> {
    if std::env::var(ENABLE_ENV).ok().as_deref() != Some("1") {
        eprintln!("SKIPPED: set {ENABLE_ENV}=1 to run the resize-then-type repro (#6078)");
        return None;
    }
    Some(
        std::env::var(ROUNDS_ENV)
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(10),
    )
}

/// The output of a session, with the time each chunk arrived.
#[derive(Clone, Default)]
pub struct Output(Arc<Mutex<Vec<Chunk>>>);

/// When a chunk of output arrived, and its bytes.
type Chunk = (Instant, Vec<u8>);

impl Output {
    /// Record a chunk the session printed.
    pub fn push(&self, chunk: &[u8]) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push((Instant::now(), chunk.to_vec()));
    }

    /// Everything the session printed so far, as text. Only the SSH leg
    /// reads it (whether the shell printed the resize nudge, #6364).
    #[cfg(feature = "ssh")]
    pub fn text(&self) -> String {
        let chunks = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let bytes: Vec<u8> = chunks.iter().flat_map(|(_, c)| c.iter().copied()).collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    /// How many chunks the session printed so far.
    pub fn len(&self) -> usize {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// The text printed since chunk `from`, and when its first chunk at or
    /// after `after` arrived.
    pub fn since(&self, from: usize, after: Instant) -> (String, Option<Instant>) {
        let chunks = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut text = Vec::new();
        let mut first = None;
        for (at, chunk) in chunks.iter().skip(from) {
            if first.is_none() && *at >= after {
                first = Some(*at);
            }
            text.extend_from_slice(chunk);
        }
        (String::from_utf8_lossy(&text).into_owned(), first)
    }
}

/// What a resize changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResizeKind {
    /// No resize at all: the control. The line is typed after the same wait.
    None,
    Rows,
    Cols,
    /// The app's refit after a layout change (#6364): columns and rows
    /// change by several cells, as two resizes back to back (columns, then
    /// rows), like the two `window-change`s nightly 47037918720 sent 244 ms
    /// before the line that lost its first key. Not in [`KINDS`]: only the
    /// SSH leg measures it ([`run_grid`]).
    App,
}

/// The two sizes an [`ResizeKind::App`] round switches between.
const APP_SIZES: [(u16, u16); 2] = [(120, 30), (96, 24)];

/// What the shell did with a typed line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// It ran the line: every byte arrived.
    Ran,
    /// It ran a command it does not know, named `word`: bytes were lost.
    Lost { word: String },
    /// No answer within the deadline.
    Silent,
}

/// What the shell did with `echo QX<marker>`, from its output `text`.
pub fn verdict(text: &str, marker: &str) -> Verdict {
    let printed = format!("QX{marker}");
    // Only this round's line counts: a console repaints the screen after a
    // resize, so earlier rounds' lines (and their errors) come back too.
    let mut lost = None;
    for line in text.split(['\r', '\n']) {
        let line = strip_csi(line);
        let line = line.trim_end();
        let Some(at) = find_marker(line, &printed) else {
            continue;
        };
        let before = line[..at].trim_end();
        if before.is_empty() {
            // Its output, on a line of its own: the line ran whole.
            return Verdict::Ran;
        }
        // The typed line as the shell echoed it: the word before the marker
        // is what arrived of `echo`.
        // Only its letters: a prompt drawn right before it (`$` and a cursor
        // move, which leave `$echo` once the move is stripped) is not typed.
        let tail = before.rsplit(char::is_whitespace).next().unwrap_or(before);
        let word = tail
            .rsplit(|c: char| !c.is_ascii_alphanumeric())
            .next()
            .unwrap_or(tail);
        if word != "echo" && lost.is_none() {
            lost = Some(word.to_owned());
        }
    }
    match lost {
        Some(word) => Verdict::Lost { word },
        None => Verdict::Silent,
    }
}

/// Where `printed` stands in `line` as a whole word (`QXr0x1`, not the start
/// of `QXr0x10`).
fn find_marker(line: &str, printed: &str) -> Option<usize> {
    line.match_indices(printed).map(|(at, _)| at).find(|&at| {
        !line[at + printed.len()..]
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
    })
}

/// `line` without ANSI CSI sequences (a prompt's colours, a redraw).
fn strip_csi(line: &str) -> String {
    let mut out = String::new();
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() || c == '~' {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// One round's measurements.
#[derive(Debug, Clone)]
pub struct Round {
    pub kind: ResizeKind,
    pub wait_ms: u64,
    pub round: usize,
    /// How long our resize call took.
    pub resize_ms: f64,
    /// From the resize call's return to the input write's start.
    pub resize_to_write_ms: f64,
    /// How long our write call took.
    pub write_ms: f64,
    /// From the write's start to the first output after it.
    pub first_output_ms: Option<f64>,
    pub verdict: Verdict,
    /// The output of a round that did not run its line.
    pub output: String,
}

/// All rounds of one session.
#[derive(Debug, Default)]
pub struct Report {
    pub label: String,
    pub rounds: Vec<Round>,
}

fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1000.0
}

impl Report {
    /// One line per round, the output of every round that lost bytes, and a
    /// summary per kind and wait.
    pub fn render(&self) -> String {
        let mut s = format!("== resize then type (#6078): {}\n", self.label);
        let _ = writeln!(
            s,
            "kind  wait  round  resize_ms  resize->write_ms  write_ms  first_output_ms  verdict"
        );
        for r in &self.rounds {
            let _ = writeln!(
                s,
                "{:<5} {:>4}  {:>5}  {:>9.2}  {:>16.2}  {:>8.2}  {:>15}  {:?}",
                format!("{:?}", r.kind),
                r.wait_ms,
                r.round,
                r.resize_ms,
                r.resize_to_write_ms,
                r.write_ms,
                r.first_output_ms
                    .map_or("-".to_owned(), |v| format!("{v:.2}")),
                r.verdict
            );
            if r.verdict != Verdict::Ran {
                let _ = writeln!(s, "      output: {:?}", r.output);
            }
        }
        // Every kind and wait the run measured, in the order it ran them.
        let mut cells: Vec<(ResizeKind, u64)> = Vec::new();
        for r in &self.rounds {
            if !cells.contains(&(r.kind, r.wait_ms)) {
                cells.push((r.kind, r.wait_ms));
            }
        }
        for (kind, wait) in cells {
            let of: Vec<&Round> = self
                .rounds
                .iter()
                .filter(|r| r.kind == kind && r.wait_ms == wait)
                .collect();
            let lost = of
                .iter()
                .filter(|r| matches!(r.verdict, Verdict::Lost { .. }))
                .count();
            let silent = of.iter().filter(|r| r.verdict == Verdict::Silent).count();
            let _ = writeln!(
                s,
                "summary {:?} wait {wait} ms: {lost} lost, {silent} silent of {}",
                kind,
                of.len()
            );
        }
        s
    }

    /// The rounds that did not run their line whole.
    pub fn failures(&self) -> Vec<&Round> {
        self.rounds
            .iter()
            .filter(|r| r.verdict != Verdict::Ran)
            .collect()
    }
}

/// The lost and silent rounds of a report, with and without a resize.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tally {
    /// Rounds after a resize (rows or columns) that lost bytes.
    pub lost_after_resize: usize,
    /// Rounds after a resize that got no answer.
    pub silent_after_resize: usize,
    pub resize_rounds: usize,
    /// No-resize control rounds that lost bytes or got no answer.
    pub failed_without_resize: usize,
    pub no_resize_rounds: usize,
}

impl Tally {
    /// Add `other`'s rounds to this one.
    pub fn add(self, other: Tally) -> Tally {
        Tally {
            lost_after_resize: self.lost_after_resize + other.lost_after_resize,
            silent_after_resize: self.silent_after_resize + other.silent_after_resize,
            resize_rounds: self.resize_rounds + other.resize_rounds,
            failed_without_resize: self.failed_without_resize + other.failed_without_resize,
            no_resize_rounds: self.no_resize_rounds + other.no_resize_rounds,
        }
    }

    fn after_resize(&self) -> String {
        let mut s = format!(
            "{} lost of {} after a resize",
            self.lost_after_resize, self.resize_rounds
        );
        if self.silent_after_resize > 0 {
            let _ = write!(s, " ({} silent)", self.silent_after_resize);
        }
        s
    }
}

impl Report {
    /// The lost and silent rounds, with and without a resize.
    pub fn tally(&self) -> Tally {
        let mut t = Tally::default();
        for r in &self.rounds {
            if r.kind == ResizeKind::None {
                t.no_resize_rounds += 1;
                if r.verdict != Verdict::Ran {
                    t.failed_without_resize += 1;
                }
                continue;
            }
            t.resize_rounds += 1;
            match r.verdict {
                Verdict::Ran => {}
                Verdict::Lost { .. } => t.lost_after_resize += 1,
                Verdict::Silent => t.silent_after_resize += 1,
            }
        }
        t
    }

    /// Lost (and silent) rounds of one kind, as `lost/rounds`.
    fn cell(&self, kind: ResizeKind) -> String {
        let of: Vec<&Round> = self.rounds.iter().filter(|r| r.kind == kind).collect();
        let lost = of
            .iter()
            .filter(|r| matches!(r.verdict, Verdict::Lost { .. }))
            .count();
        let silent = of.iter().filter(|r| r.verdict == Verdict::Silent).count();
        let mut s = format!("{lost}/{}", of.len());
        if silent > 0 {
            let _ = write!(s, " (+{silent} silent)");
        }
        s
    }
}

/// The line that starts the one-table summary (the lane copies it out).
pub const TABLE_BEGIN: &str = "#6078 table begin";
/// The line that ends it.
pub const TABLE_END: &str = "#6078 table end";
/// The prefix of the conclusion line (the lane copies it out).
pub const CONCLUSION_PREFIX: &str = "#6078 conclusion:";

/// One row of the summary table: a session, what reads its input, and its
/// report.
pub struct Row<'a> {
    /// What reads the input: an MSYS runtime and its version, or a native
    /// console program.
    pub reader: String,
    pub report: &'a Report,
}

/// Every session in one Markdown table, lost first bytes per resize kind,
/// between [`TABLE_BEGIN`] and [`TABLE_END`].
pub fn summary_table(rows: &[Row<'_>]) -> String {
    let mut s = format!("{TABLE_BEGIN}\n");
    s.push_str("| Session | Reads the input | No resize | Rows | Cols |\n");
    s.push_str("|---|---|---|---|---|\n");
    for row in rows {
        let _ = writeln!(
            s,
            "| {} | {} | {} | {} | {} |",
            row.report.label,
            row.reader,
            row.report.cell(ResizeKind::None),
            row.report.cell(ResizeKind::Rows),
            row.report.cell(ResizeKind::Cols)
        );
    }
    s.push_str(TABLE_END);
    s.push('\n');
    s
}

/// The rounds of one group of sessions, for [`conclusion`].
#[derive(Debug, Clone)]
pub struct Group {
    pub tally: Tally,
    /// The MSYS runtime versions in the group (`uname -r`), if any.
    pub runtimes: Vec<String>,
}

/// What one run of the grid settles (#6078), as one line after
/// [`CONCLUSION_PREFIX`]:
///
/// - `msys`: the MSYS bashes the runner image has (Git Bash, MSYS2 UCRT64);
/// - `control`: the programs that read the console without MSYS (cmd.exe,
///   pwsh) in the same pseudoconsoles;
/// - `updated`: MSYS2 bash with an up-to-date runtime, installed beside the
///   image's.
pub fn conclusion(
    msys: Option<&Group>,
    control: Option<&Group>,
    updated: Option<&Group>,
) -> String {
    let body = conclude(msys, control, updated);
    format!("{CONCLUSION_PREFIX} {body}")
}

fn conclude(msys: Option<&Group>, control: Option<&Group>, updated: Option<&Group>) -> String {
    let Some(msys) = msys else {
        return "inconclusive: no MSYS bash was measured.".to_owned();
    };
    let Some(control) = control else {
        return "inconclusive: no non-MSYS control (cmd.exe, pwsh) was measured.".to_owned();
    };
    let failed_controls = msys.tally.failed_without_resize + control.tally.failed_without_resize;
    let mut notes = String::new();
    if failed_controls > 0 {
        let _ = write!(
            notes,
            " Note: {failed_controls} no-resize round(s) failed too, so not every loss is about \
             the resize."
        );
    }
    if control.tally.lost_after_resize > 0 {
        return format!(
            "it is ConPTY: the non-MSYS control lost bytes too ({}; MSYS: {}). Look at the \
             resize-then-input ordering in core::backends::local_shell again.{notes}",
            control.tally.after_resize(),
            msys.tally.after_resize()
        );
    }
    if msys.tally.lost_after_resize == 0 {
        return format!(
            "inconclusive: no session lost a byte this run (MSYS: {}; control: {}). Run it \
             again.{notes}",
            msys.tally.after_resize(),
            control.tally.after_resize()
        );
    }
    let only_msys = format!(
        "only MSYS loses bytes (MSYS {}: {}; non-MSYS control: {})",
        msys.runtimes.join(", "),
        msys.tally.after_resize(),
        control.tally.after_resize()
    );
    let Some(updated) = updated else {
        return format!("{only_msys}; no up-to-date MSYS2 runtime was measured.{notes}");
    };
    let newer: Vec<&String> = updated
        .runtimes
        .iter()
        .filter(|v| !msys.runtimes.contains(v))
        .collect();
    if newer.is_empty() {
        return format!(
            "{only_msys}; the up-to-date MSYS2 has the same runtime as the image ({}), so \
             no newer runtime was tried. It loses {}.{notes}",
            updated.runtimes.join(", "),
            updated.tally.after_resize()
        );
    }
    if updated.tally.lost_after_resize == 0 && updated.tally.silent_after_resize == 0 {
        return format!(
            "{only_msys}, and the newer runtime {} fixes it ({}). Document it as the minimum \
             runtime and warn in the shell picker when Git Bash's is older.{notes}",
            updated.runtimes.join(", "),
            updated.tally.after_resize()
        );
    }
    format!(
        "{only_msys}, and the newer runtime {} does not fix it ({}). An external MSYS/Cygwin \
         bug: document it as a known limitation; the maintainer reports it upstream.{notes}",
        updated.runtimes.join(", "),
        updated.tally.after_resize()
    )
}

/// The prefix of the mitigation line (the lane copies it out).
pub const MITIGATION_PREFIX: &str = "#6078 mitigation:";

/// What one run says about the MSYS resize nudge (#6078), as one line after
/// [`MITIGATION_PREFIX`]: `control` is the MSYS bashes through the production
/// spawner without the nudge, each `(name, group)` of `variants` the same
/// bashes mitigated. A variant works when it loses nothing after a resize
/// (nor in its no-resize rounds); the control should lose bytes, or the run
/// proves nothing.
pub fn mitigation(control: Option<&Group>, variants: &[(&str, Option<&Group>)]) -> String {
    let mut parts = Vec::new();
    for (name, group) in variants {
        let Some(group) = group else {
            parts.push(format!("{name}: not measured"));
            continue;
        };
        let t = &group.tally;
        let whole =
            t.lost_after_resize == 0 && t.silent_after_resize == 0 && t.failed_without_resize == 0;
        parts.push(format!(
            "{name}: {} ({})",
            t.after_resize(),
            if whole { "whole" } else { "NOT whole" }
        ));
    }
    let control = match control {
        Some(c) if c.tally.lost_after_resize > 0 => {
            format!("unmitigated control: {}", c.tally.after_resize())
        }
        Some(c) => format!(
            "unmitigated control: {}, so this run cannot show the nudge works; run it again",
            c.tally.after_resize()
        ),
        None => "no unmitigated MSYS control was measured".to_owned(),
    };
    format!("{MITIGATION_PREFIX} {}; {control}.", parts.join("; "))
}

/// A session to measure: how to write to it and how to resize it.
pub struct Session<'a> {
    pub write: &'a dyn Fn(&[u8]),
    pub resize: &'a dyn Fn(u16, u16),
    pub output: Output,
    /// What ends a typed line: CR, as the terminal sends Enter.
    pub enter: &'a str,
}

/// Wait until the shell answers `echo QXready` (it is up and reading).
pub fn wait_ready(session: &Session<'_>) -> bool {
    let from = session.output.len();
    (session.write)(format!("echo QXready{}", session.enter).as_bytes());
    let deadline = Instant::now() + Duration::from_secs(60);
    while Instant::now() < deadline {
        let (text, _) = session.output.since(from, Instant::now());
        if verdict(&text, "ready") == Verdict::Ran {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

/// Run the rounds: see the module doc. Starts from 120x30.
pub fn run_rounds(label: &str, session: &Session<'_>, rounds: usize) -> Report {
    run_grid(label, session, rounds, &KINDS, &WAITS_MS)
}

/// [`run_rounds`] over the given `kinds` and `waits_ms` (each `rounds`
/// times): the SSH leg's app-like grid (#6364) runs [`ResizeKind::App`] at
/// the waits around the app's input hold.
pub fn run_grid(
    label: &str,
    session: &Session<'_>,
    rounds: usize,
    kinds: &[ResizeKind],
    waits_ms: &[u64],
) -> Report {
    let mut report = Report {
        label: label.to_owned(),
        ..Report::default()
    };
    let (mut cols, mut rows) = (120u16, 30u16);
    for &kind in kinds {
        for &wait_ms in waits_ms {
            for round in 0..rounds {
                // An App round resizes twice: to the new columns, then to
                // the new rows as well.
                let mut steps: Vec<(u16, u16)> = Vec::new();
                match kind {
                    ResizeKind::None => {}
                    ResizeKind::Rows => {
                        rows = if rows == 30 { 31 } else { 30 };
                        steps.push((cols, rows));
                    }
                    ResizeKind::Cols => {
                        cols = if cols == 120 { 121 } else { 120 };
                        steps.push((cols, rows));
                    }
                    ResizeKind::App => {
                        let (to_cols, to_rows) = if (cols, rows) == APP_SIZES[0] {
                            APP_SIZES[1]
                        } else {
                            APP_SIZES[0]
                        };
                        steps.push((to_cols, rows));
                        steps.push((to_cols, to_rows));
                        (cols, rows) = (to_cols, to_rows);
                    }
                }
                let prefix = match kind {
                    ResizeKind::None => "n",
                    ResizeKind::Rows => "r",
                    ResizeKind::Cols => "c",
                    ResizeKind::App => "a",
                };
                let marker = format!("{prefix}{wait_ms}x{round}");
                let from = session.output.len();
                let t0 = Instant::now();
                for (c, r) in steps {
                    (session.resize)(c, r);
                }
                let t1 = Instant::now();
                std::thread::sleep(Duration::from_millis(wait_ms));
                let t2 = Instant::now();
                (session.write)(format!("echo QX{marker}{}", session.enter).as_bytes());
                let t3 = Instant::now();
                let deadline = t3 + ANSWER_DEADLINE;
                let (verdict, text, first) = loop {
                    let (text, first) = session.output.since(from, t2);
                    let v = verdict(&text, &marker);
                    if v != Verdict::Silent || Instant::now() >= deadline {
                        break (v, text, first);
                    }
                    std::thread::sleep(Duration::from_millis(10));
                };
                report.rounds.push(Round {
                    kind,
                    wait_ms,
                    round,
                    resize_ms: ms(t1 - t0),
                    resize_to_write_ms: ms(t2 - t1),
                    write_ms: ms(t3 - t2),
                    first_output_ms: first.map(|f| ms(f.saturating_duration_since(t2))),
                    output: if verdict == Verdict::Ran {
                        String::new()
                    } else {
                        text
                    },
                    verdict,
                });
            }
        }
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_that_ran_prints_its_marker_on_a_line_of_its_own() {
        let text = "$ echo QXr0x1\r\nQXr0x1\r\n$ ";
        assert_eq!(verdict(text, "r0x1"), Verdict::Ran);
        // Coloured output and a redraw around it.
        let text = "\x1b[?2004l\r\x1b[KQXr0x1\x1b[0m\r\n";
        assert_eq!(verdict(text, "r0x1"), Verdict::Ran);
    }

    #[test]
    fn a_lost_first_byte_names_what_arrived() {
        let text = "$ cho QXr0x1\r\nbash: cho: command not found\r\n$ ";
        assert_eq!(verdict(text, "r0x1"), Verdict::Lost { word: "cho".into() });
        let text = "eho QXc100x3\r\n/usr/bin/bash: eho: command not found\r\n";
        assert_eq!(
            verdict(text, "c100x3"),
            Verdict::Lost { word: "eho".into() }
        );
    }

    /// The Windows lane's first run (#6078): ConPTY repaints the screen after
    /// a resize, so the output after this round's input also holds earlier
    /// rounds' lines, a lost one among them. Only this round's line counts.
    #[test]
    fn a_repainted_earlier_round_is_not_this_rounds_verdict() {
        let text = "\x1b[?25l\x1b[H$ cho QXr0x1\x1b[K\r\nbash: cho: command not found\x1b[K\r\n\
                    $ echo QXr0x2\x1b[K\r\nQXr0x2\x1b[K\r\n$\x1b[K\r\n";
        assert_eq!(verdict(text, "r0x2"), Verdict::Ran);
        assert_eq!(verdict(text, "r0x1"), Verdict::Lost { word: "cho".into() });
        // This round's line not repainted yet: no answer so far.
        assert_eq!(verdict(text, "r0x3"), Verdict::Silent);
    }

    /// The Windows lane's second run (#6078): the MSYS2 prompt's `$` comes
    /// right before the echoed line with only a cursor move between, which
    /// read as `$echo` and counted as lost.
    #[test]
    fn a_prompt_glued_to_the_echoed_line_is_not_a_lost_byte() {
        let text = "\x1b[32m\r\nuser@host \x1b[35mUCRT64\x1b[m\r\n$\x1b[1Gecho QXr0x3\x1b[K\r\n\
                    QXr0x3\x1b[K\r\n";
        assert_eq!(verdict(text, "r0x3"), Verdict::Ran);
        let lost = "$\x1b[1Gcho QXr0x4\x1b[K\r\nbash: cho: command not found\r\n";
        assert_eq!(verdict(lost, "r0x4"), Verdict::Lost { word: "cho".into() });
    }

    #[test]
    fn a_zsh_login_shell_names_it_the_other_way_round() {
        let text = "% cho QXr0x1\r\nzsh: command not found: cho\r\n";
        assert_eq!(verdict(text, "r0x1"), Verdict::Lost { word: "cho".into() });
    }

    /// A shell stand-in that loses the first byte of a line typed within
    /// `window` of a resize, as the nightly saw (#6078).
    #[test]
    fn a_run_reports_each_lost_byte_with_its_kind_and_wait() {
        use std::sync::atomic::{AtomicU64, Ordering};
        let output = Output::default();
        let sink = output.clone();
        let window = Duration::from_millis(50);
        // Long before the run: the no-resize control rounds lose nothing.
        let start = Instant::now();
        let resized_at = Mutex::new(start.checked_sub(window * 100).unwrap_or(start));
        let lost = AtomicU64::new(0);
        let write = |data: &[u8]| {
            let line = String::from_utf8_lossy(data).trim_end().to_owned();
            let recent = resized_at.lock().unwrap().elapsed() < window;
            let typed = if recent && line != "echo QXready" {
                lost.fetch_add(1, Ordering::SeqCst);
                line[1..].to_owned()
            } else {
                line
            };
            let answer = match typed.strip_prefix("echo ") {
                Some(rest) => format!("$ {typed}\r\n{rest}\r\n"),
                None => {
                    let word = typed.split(' ').next().unwrap_or("");
                    format!("$ {typed}\r\nbash: {word}: command not found\r\n")
                }
            };
            sink.push(answer.as_bytes());
        };
        let resize = |_: u16, _: u16| *resized_at.lock().unwrap() = Instant::now();
        let session = Session {
            write: &write,
            resize: &resize,
            output,
            enter: "\r",
        };
        assert!(wait_ready(&session));
        let report = run_rounds("stand-in", &session, 1);
        let failures = report.failures();
        // Only the rounds typed right after the resize lost their first byte.
        assert_eq!(failures.len() as u64, lost.load(Ordering::SeqCst));
        assert!(!failures.is_empty());
        assert!(failures
            .iter()
            .all(|r| r.wait_ms == 0 && r.verdict == Verdict::Lost { word: "cho".into() }));
        let rendered = report.render();
        assert!(
            rendered.contains("summary Rows wait 0 ms: 1 lost, 0 silent of 1"),
            "{rendered}"
        );
        assert!(
            rendered.contains("summary Rows wait 1000 ms: 0 lost, 0 silent of 1"),
            "{rendered}"
        );
        assert!(
            rendered.contains("summary None wait 0 ms: 0 lost, 0 silent of 1"),
            "{rendered}"
        );
        assert!(
            rendered.contains("bash: cho: command not found"),
            "{rendered}"
        );
    }

    /// An app-like round resizes twice, columns first, and switches
    /// between the two app sizes (#6364); its summary names its own kind
    /// and waits.
    #[test]
    fn an_app_round_resizes_columns_then_rows_between_the_app_sizes() {
        let output = Output::default();
        let sink = output.clone();
        let resizes = Mutex::new(Vec::new());
        let write = |data: &[u8]| {
            let line = String::from_utf8_lossy(data).trim_end().to_owned();
            let rest = line.strip_prefix("echo ").unwrap_or(&line).to_owned();
            sink.push(format!("$ {line}\r\n{rest}\r\n").as_bytes());
        };
        let resize = |cols: u16, rows: u16| resizes.lock().unwrap().push((cols, rows));
        let session = Session {
            write: &write,
            resize: &resize,
            output,
            enter: "\r",
        };
        let report = run_grid("stand-in", &session, 2, &[ResizeKind::App], &[0, 250]);
        assert!(report.failures().is_empty(), "{}", report.render());
        assert_eq!(
            *resizes.lock().unwrap(),
            vec![
                (96, 30),
                (96, 24),
                (120, 24),
                (120, 30),
                (96, 30),
                (96, 24),
                (120, 24),
                (120, 30)
            ]
        );
        let rendered = report.render();
        assert!(
            rendered.contains("summary App wait 250 ms: 0 lost, 0 silent of 2"),
            "{rendered}"
        );
        assert!(!rendered.contains("summary Rows"), "{rendered}");
        assert_eq!(report.tally().resize_rounds, 4);
    }

    fn round(kind: ResizeKind, verdict: Verdict) -> Round {
        Round {
            kind,
            wait_ms: 0,
            round: 0,
            resize_ms: 0.0,
            resize_to_write_ms: 0.0,
            write_ms: 0.0,
            first_output_ms: None,
            verdict,
            output: String::new(),
        }
    }

    fn lost() -> Verdict {
        Verdict::Lost { word: "cho".into() }
    }

    #[test]
    fn a_tally_counts_resize_rounds_apart_from_the_control() {
        let report = Report {
            label: "s".into(),
            rounds: vec![
                round(ResizeKind::None, Verdict::Ran),
                round(ResizeKind::None, Verdict::Silent),
                round(ResizeKind::Rows, lost()),
                round(ResizeKind::Rows, Verdict::Ran),
                round(ResizeKind::Cols, Verdict::Silent),
                round(ResizeKind::Cols, lost()),
            ],
        };
        assert_eq!(
            report.tally(),
            Tally {
                lost_after_resize: 2,
                silent_after_resize: 1,
                resize_rounds: 4,
                failed_without_resize: 1,
                no_resize_rounds: 2,
            }
        );
        // Groups of sessions add up.
        let twice = report.tally().add(report.tally());
        assert_eq!((twice.lost_after_resize, twice.resize_rounds), (4, 8));
        let table = summary_table(&[Row {
            reader: "msys-2.0.dll 3.5.4".into(),
            report: &report,
        }]);
        assert!(table.starts_with(TABLE_BEGIN), "{table}");
        assert!(table.trim_end().ends_with(TABLE_END), "{table}");
        assert!(
            table.contains("| s | msys-2.0.dll 3.5.4 | 0/2 (+1 silent) | 1/2 | 1/2 (+1 silent) |"),
            "{table}"
        );
    }

    fn group(lost: usize, runtimes: &[&str]) -> Group {
        Group {
            tally: Tally {
                lost_after_resize: lost,
                resize_rounds: 80,
                no_resize_rounds: 40,
                ..Tally::default()
            },
            runtimes: runtimes.iter().map(|v| (*v).to_owned()).collect(),
        }
    }

    /// Each outcome of the #6078 next step names what to do.
    #[test]
    fn the_conclusion_names_each_outcome() {
        let msys = group(11, &["3.5.4"]);
        let clean = group(0, &[]);
        let it = conclusion;
        let both_lose = it(Some(&msys), Some(&group(3, &[])), None);
        assert!(both_lose.starts_with(CONCLUSION_PREFIX), "{both_lose}");
        assert!(both_lose.contains("it is ConPTY"), "{both_lose}");
        let fixed = it(Some(&msys), Some(&clean), Some(&group(0, &["3.6.5"])));
        assert!(fixed.contains("newer runtime 3.6.5 fixes it"), "{fixed}");
        let not_fixed = it(Some(&msys), Some(&clean), Some(&group(4, &["3.6.5"])));
        assert!(not_fixed.contains("does not fix it"), "{not_fixed}");
        let same = it(Some(&msys), Some(&clean), Some(&group(0, &["3.5.4"])));
        assert!(same.contains("no newer runtime was tried"), "{same}");
        let no_update = it(Some(&msys), Some(&clean), None);
        assert!(no_update.contains("no up-to-date MSYS2"), "{no_update}");
        let quiet = it(Some(&clean), Some(&clean), None);
        assert!(quiet.contains("inconclusive: no session lost"), "{quiet}");
        let no_control = it(Some(&msys), None, None);
        assert!(no_control.contains("no non-MSYS control"), "{no_control}");
    }

    #[test]
    fn the_mitigation_line_names_each_variant_and_the_control() {
        let line = mitigation(
            Some(&group(5, &[])),
            &[
                ("production", Some(&group(0, &[]))),
                ("zero hold", Some(&group(2, &[]))),
                ("x", None),
            ],
        );
        assert!(line.starts_with(MITIGATION_PREFIX), "{line}");
        assert!(
            line.contains("production: 0 lost of 80 after a resize (whole)"),
            "{line}"
        );
        assert!(
            line.contains("zero hold: 2 lost of 80 after a resize (NOT whole)"),
            "{line}"
        );
        assert!(line.contains("x: not measured"), "{line}");
        assert!(line.contains("unmitigated control: 5 lost"), "{line}");
        let quiet = mitigation(Some(&group(0, &[])), &[]);
        assert!(quiet.contains("cannot show the nudge works"), "{quiet}");
    }

    #[test]
    fn only_the_echo_of_the_typed_line_is_not_an_answer() {
        assert_eq!(verdict("$ echo QXr0x1", "r0x1"), Verdict::Silent);
        // Another round's marker is not this one's.
        assert_eq!(verdict("QXr0x10\r\n", "r0x1"), Verdict::Silent);
    }
}
