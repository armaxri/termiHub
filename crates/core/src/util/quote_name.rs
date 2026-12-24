//! Curly quotes around a name in a user-facing message (#8484).
//!
//! termiHub's copy style quotes names a user typed or picked (a connection,
//! a serial port, a file) with typographic double quotes: `“name”`. The
//! frontend has `quoteName()` for the same job; this is its Rust twin so
//! backend errors that reach the UI verbatim read the same way.
//!
//! Use it only for prose shown to people. Shell, CSV, JSON and log output keep
//! their own quoting.

use std::fmt::Display;

/// Wrap `name` in curly double quotes: `quote_name("dev")` is `“dev”`.
///
/// The name is not escaped: a curly quote inside it stays as it is, which is
/// harmless in prose.
pub fn quote_name<T: Display + ?Sized>(name: &T) -> String {
    format!("\u{201C}{name}\u{201D}")
}

#[cfg(test)]
mod tests {
    use super::quote_name;

    #[test]
    fn wraps_in_curly_double_quotes() {
        assert_eq!(quote_name("COM3"), "“COM3”");
        assert_eq!(quote_name(&42), "“42”");
        assert_eq!(quote_name(""), "“”");
    }

    #[test]
    fn keeps_quotes_inside_the_name() {
        assert_eq!(quote_name("a \"b\" c"), "“a \"b\" c”");
    }
}
