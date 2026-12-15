//! What the transport writes to the debug log for a line it received or sent
//! (#7729).

use std::borrow::Cow;

/// The longest line the debug log carries whole, in bytes.
pub(crate) const MAX_LOGGED_LINE: usize = 4096;

/// Request text fit for the debug log.
pub(crate) fn request_for_log(line: &str) -> Cow<'_, str> {
    Cow::Borrowed(line)
}

/// Response text fit for the debug log.
pub(crate) fn response_for_log(line: &str) -> Cow<'_, str> {
    Cow::Borrowed(line)
}

/// Any line fit for the debug log.
pub(crate) fn capped(line: &str) -> Cow<'_, str> {
    Cow::Borrowed(line)
}

#[cfg(test)]
#[path = "log_redaction_tests.rs"]
mod tests;
