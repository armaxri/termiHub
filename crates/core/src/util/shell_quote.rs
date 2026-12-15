//! Quote a value as one literal word for a POSIX shell or PowerShell (#7567).
//!
//! These are the single shared implementations; a quoting bug is a command
//! injection, so every caller that builds a shell command line from a value it
//! does not control goes through here instead of hand-rolling the escape.
//!
//! Both dialects use the shell's *verbatim* single-quoted string, inside which
//! nothing expands: no `$`, no backticks, no `$(...)`, no globbing, no
//! backslash escapes. The only character that needs care is the quote itself.
//!
//! Neither helper makes a value safe to *type* into an interactive terminal:
//! a control character (CR, LF, `^C`, `^U`, ...) is acted on by the tty or the
//! line editor before the shell parses any quoting. Callers that type a line
//! must reject or replace control characters first.

use std::fmt;

/// The value contains a NUL byte, which no POSIX shell word can carry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NulByteError;

impl fmt::Display for NulByteError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("value contains a NUL byte and cannot be passed to a shell")
    }
}

impl std::error::Error for NulByteError {}

/// Quote `value` as one POSIX `sh` single-quoted word.
///
/// The value is wrapped in `'...'` and every `'` becomes `'\''` (close the
/// quote, an escaped quote, reopen). Everything else — spaces, newlines,
/// `$`, backticks, `"`, `\`, `;`, `|`, `&`, `*` — is literal inside single
/// quotes. The empty string becomes `''`, so it stays one (empty) argument.
///
/// Fails on a NUL byte: command lines are C strings, so a NUL would silently
/// truncate the command — possibly mid-quote, or dropping whatever follows
/// the word — instead of passing the value through.
pub fn posix_quote(value: &str) -> Result<String, NulByteError> {
    if value.contains('\0') {
        return Err(NulByteError);
    }
    let mut out = String::with_capacity(value.len() + 2);
    out.push('\'');
    for c in value.chars() {
        if c == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(c);
        }
    }
    out.push('\'');
    Ok(out)
}

/// Whether PowerShell's tokenizer treats `c` as a single quote.
///
/// Besides `'`, PowerShell accepts the typographic single quotes U+2018 ‘,
/// U+2019 ’, U+201A ‚ and U+201B ‛ as string delimiters. The typographic
/// *double* quotes U+201C “, U+201D ” and U+201E „ are delimiters only for
/// double-quoted strings and are literal inside a single-quoted one.
fn is_powershell_single_quote(c: char) -> bool {
    matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}')
}

/// Quote `value` as a PowerShell single-quoted (verbatim) string literal.
///
/// Nothing inside `'...'` expands — `$`, `` ` ``, `"`, `$(...)` and `;` are
/// literal. The only special characters are the single quotes, in all the
/// forms PowerShell recognises (`'` and U+2018–U+201B); each is escaped by
/// doubling it, which PowerShell reads back as one literal quote. The double
/// quotes (`"`, U+201C–U+201E) need no escape inside a single-quoted string.
///
/// A NUL is kept as-is: PowerShell strings are counted, so a NUL neither ends
/// the literal nor the script. A caller passing the script through a C-string
/// command line must encode it (e.g. `-EncodedCommand`) as it already must
/// for any non-ASCII text.
pub fn powershell_quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('\'');
    for c in value.chars() {
        if is_powershell_single_quote(c) {
            out.push(c);
        }
        out.push(c);
    }
    out.push('\'');
    out
}

#[cfg(test)]
#[path = "shell_quote_tests.rs"]
mod tests;
