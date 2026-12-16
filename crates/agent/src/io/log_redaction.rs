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

/// The longest line the debug log carries whole, in bytes.
pub(crate) const MAX_LOGGED_LINE: usize = 4096;

/// Methods whose request `params.data` holds file bytes.
const FILE_PAYLOAD_REQUESTS: &[&str] =
    &[pm::CONNECTION_FILES_WRITE, pm::CONNECTION_FILES_WRITE_RANGE];

/// Request text fit for the debug log: a file write's body becomes its size.
pub(crate) fn request_for_log(line: &str) -> Cow<'_, str> {
    // Cheap pre-check, so ordinary requests are not parsed twice.
    if !FILE_PAYLOAD_REQUESTS.iter().any(|m| line.contains(m)) {
        return capped(line);
    }
    let Ok(mut value) = serde_json::from_str::<Value>(line) else {
        // It names a file write but does not parse: log none of it.
        return Cow::Owned(format!("<unparsable request, {} bytes>", line.len()));
    };
    let is_file_write = value
        .get("method")
        .and_then(Value::as_str)
        .is_some_and(|m| FILE_PAYLOAD_REQUESTS.contains(&m));
    if is_file_write && summarise_data(value.get_mut("params")) {
        return Cow::Owned(capped(&value.to_string()).into_owned());
    }
    capped(line)
}

/// Response text fit for the debug log: a `result.data` string (the bytes of
/// a file read) becomes its size.
pub(crate) fn response_for_log(line: &str) -> Cow<'_, str> {
    if !line.contains("\"data\"") {
        return capped(line);
    }
    let Ok(mut value) = serde_json::from_str::<Value>(line) else {
        return capped(line);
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

/// Replace a string `data` field of `object` with the size of the bytes it
/// encodes. Returns whether it did.
fn summarise_data(object: Option<&mut Value>) -> bool {
    let Some(data) = object.and_then(|o| o.get_mut("data")) else {
        return false;
    };
    let Some(encoded) = data.as_str() else {
        return false;
    };
    *data = Value::String(format!("<{} bytes>", decoded_len(encoded)));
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
