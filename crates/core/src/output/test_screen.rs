//! What the user would see: a byte stream rendered on a real terminal-screen
//! emulator (`vt100`, test-only), for the setup-echo tests (#7562).
//!
//! The emulator understands every sequence a shell's line editor redraws with
//! (cursor positioning, insert/delete characters, scroll regions, ...), so a
//! filter regression that leaves stale text behind through any of them shows
//! up here.

use std::num::NonZeroU16;

/// Rows on the emulated screen: enough that no test output scrolls, so the
/// rendered lines are the whole session.
const ROWS: u16 = 500;

/// The screen after `bytes`, `cols` wide: one string per row with trailing
/// blanks trimmed, without the empty rows below the last written one.
pub(crate) fn screen_lines(bytes: &[u8], cols: u16) -> Vec<String> {
    let rows = NonZeroU16::new(ROWS).expect("rows");
    let width = NonZeroU16::new(cols).expect("a terminal is at least one column wide");
    let mut parser = vt100::Parser::new(rows, width, 0);
    parser.process(bytes);
    let mut lines: Vec<String> = parser
        .screen()
        .rows(0, cols)
        .map(|row| row.trim_end().to_string())
        .collect();
    while lines.last().is_some_and(|line| line.is_empty()) {
        lines.pop();
    }
    lines
}
