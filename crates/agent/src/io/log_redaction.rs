//! What the transport writes to the debug log for a line it received or sent
//! (#7729).
//!
//! File reads and writes carry the file's bytes as base64 in a `data` field:
//! up to 640 KiB in a request and 8 MiB in a reply. Raising the log level for
//! a diagnosis must not copy edited or transferred files (configs, keys) into
//! the agent's log, so those bodies are logged as their size. Every logged
//! line is also capped, so one line cannot rotate every other record out of
//! the size-capped log file.

use std::borrow::Cow;

use serde_json::Value;
use termihub_core::protocol::methods as pm;

use super::request_redaction::names_method;

/// The longest line the debug log carries whole, in bytes.
pub(crate) const MAX_LOGGED_LINE: usize = 4096;

/// Methods whose request `params.data` holds file bytes.
const FILE_PAYLOAD_REQUESTS: &[&str] =
    &[pm::CONNECTION_FILES_WRITE, pm::CONNECTION_FILES_WRITE_RANGE];

/// Request text fit for the debug log: a file write's body becomes its size.
///
/// The method is read as jsonrpsee reads it, in any spelling (JSON escapes,
/// a repeated `method` member, the positional envelope; #7781), so no
/// spelling of a file write logs its bytes. A line that does not parse is
/// logged as its size only.
pub(crate) fn request_for_log(line: &str) -> Cow<'_, str> {
    let Ok(mut value) = serde_json::from_str::<Value>(line) else {
        return Cow::Owned(format!("<unparsable request, {} bytes>", line.len()));
    };
    if !names_method(line, FILE_PAYLOAD_REQUESTS) {
        return capped(line);
    }
    // The params: a member of the object envelope, or the fourth element of
    // the positional `[jsonrpc, id, method, params]` one.
    let params = match &mut value {
        Value::Array(items) => items.get_mut(3),
        other => other.get_mut("params"),
    };
    summarise_data(params);
    // Re-serialised, so a repeated member's dropped copy is not logged either.
    Cow::Owned(capped(&value.to_string()).into_owned())
}

/// Response text fit for the debug log: a `result.data` string (the bytes of
/// a file read) becomes its size. A line that does not parse is logged as its
/// size only.
pub(crate) fn response_for_log(line: &str) -> Cow<'_, str> {
    let Ok(mut value) = serde_json::from_str::<Value>(line) else {
        return Cow::Owned(format!("<unparsable response, {} bytes>", line.len()));
    };
    if summarise_data(value.get_mut("result")) {
        return Cow::Owned(capped(&value.to_string()).into_owned());
    }
    capped(line)
}

/// Any line fit for the debug log: at most [`MAX_LOGGED_LINE`] bytes, cut on
/// a character boundary, with the full length noted.
pub(crate) fn capped(line: &str) -> Cow<'_, str> {
    if line.len() <= MAX_LOGGED_LINE {
        return Cow::Borrowed(line);
    }
    let mut end = MAX_LOGGED_LINE;
    while !line.is_char_boundary(end) {
        end -= 1;
    }
    Cow::Owned(format!(
        "{}… <cut, {} bytes in all>",
        &line[..end],
        line.len()
    ))
}

/// Replace the `data` field of `object` with the size of the bytes it
/// encodes, or with a placeholder when it is not a string. Returns whether
/// it did.
fn summarise_data(object: Option<&mut Value>) -> bool {
    let Some(data) = object.and_then(|o| o.get_mut("data")) else {
        return false;
    };
    *data = Value::String(match data.as_str() {
        Some(encoded) => format!("<{} bytes>", decoded_len(encoded)),
        None => "<redacted>".to_owned(),
    });
    true
}

/// The number of bytes standard base64 text encodes.
fn decoded_len(encoded: &str) -> usize {
    let padding = encoded.bytes().rev().take_while(|&b| b == b'=').count();
    (encoded.len() / 4 * 3).saturating_sub(padding.min(2))
}

#[cfg(test)]
#[path = "log_redaction_tests.rs"]
pub(crate) mod tests;
