//! The transport loop's request pre-parsers must agree with jsonrpsee (#7665).
//!
//! The loop reads each request line up to four times, with different code,
//! before jsonrpsee dispatches it: [`is_secret_bearing_request`] and
//! [`carries_update_auth_token`] decide what is logged, [`Peeked::of`] what
//! the loop does first (register, cancel, shut down), and
//! [`RequestScope::of`] where the request runs and what it holds. Each must
//! see the method and params that jsonrpsee dispatches on, whatever the
//! spelling of the line: member order, whitespace, escapes, unknown members,
//! the positional (array) form of the envelope.
//!
//! [`check_request_line`] states that property for one line. The property
//! test in `wire_agreement_tests.rs` runs it over the lines
//! [`render_request`] builds, and the out-of-workspace fuzz crate
//! (`crates/agent/fuzz`, target `agent_peek_consistency`) over raw bytes too.

use std::fmt::Write as _;

use jsonrpsee::types::Request;
use serde_json::Value;

use super::connect_cancels::Peeked;
use super::in_flight::RequestScope;
use super::request_redaction::{carries_update_auth_token, is_secret_bearing_request};
use crate::protocol::methods as pm;

/// The methods whose lines carry the update auth token.
const UPDATE_METHODS: [&str; 3] = [
    pm::AGENT_REQUEST_UPDATE,
    pm::AGENT_REQUEST_DEFERRED_UPDATE,
    pm::AGENT_CANCEL_DEFERRED_UPDATE,
];

/// Check that every pre-parser reads `line` as jsonrpsee does.
///
/// - Whenever jsonrpsee parses `line` as a request, the secret and update
///   checks are true exactly for their methods, and [`Peeked::of`] and
///   [`RequestScope::of`] give the same answer for `line` as for the plain
///   envelope of the method, id and params jsonrpsee read from it.
/// - Redaction never misses: a line that holds a JSON object whose `method`
///   member (any of them, when a member repeats) names a secret-bearing
///   method is redacted, whether or not jsonrpsee would dispatch it. It is
///   still logged otherwise.
///
/// Returns a description of the first disagreement. Never panics.
pub fn check_request_line(line: &str) -> Result<(), String> {
    let secret = is_secret_bearing_request(line);
    let update = carries_update_auth_token(line);
    let peeked = Peeked::of(line);
    let scope = RequestScope::of(line);

    // serde_json keeps the last of a repeated member; a redaction check must
    // not miss it.
    if let Ok(Value::Object(object)) = serde_json::from_str::<Value>(line) {
        match object.get("method").and_then(Value::as_str) {
            Some(pm::SSH_KEYBOARD_INTERACTIVE_RESPOND) if !secret => {
                return Err(format!("a keyboard-interactive answer is logged: {line}"));
            }
            Some(method) if UPDATE_METHODS.contains(&method) && !update => {
                return Err(format!("an update auth token is logged: {line}"));
            }
            _ => {}
        }
    }

    let Ok(request) = serde_json::from_str::<Request<'_>>(line) else {
        // jsonrpsee answers a parse error; nothing is dispatched.
        return Ok(());
    };
    let method: &str = &request.method;
    if secret != (method == pm::SSH_KEYBOARD_INTERACTIVE_RESPOND) {
        return Err(format!(
            "is_secret_bearing_request is {secret} for a dispatched {method:?}: {line}"
        ));
    }
    if update != UPDATE_METHODS.contains(&method) {
        return Err(format!(
            "carries_update_auth_token is {update} for a dispatched {method:?}: {line}"
        ));
    }

    let plain = plain_envelope(&request)?;
    let plain_peeked = Peeked::of(&plain);
    let follows_method = match method {
        pm::CONNECTION_CREATE => matches!(plain_peeked, Peeked::Create(_)),
        pm::AGENT_SHUTDOWN => plain_peeked == Peeked::Shutdown,
        pm::REQUEST_CANCEL => matches!(plain_peeked, Peeked::Cancel { .. }),
        pm::SERVICE_STOP => matches!(plain_peeked, Peeked::ServiceStop(_) | Peeked::Other),
        _ => plain_peeked == Peeked::Other,
    };
    if !follows_method {
        return Err(format!(
            "Peeked::of is {plain_peeked:?} for the plain {method:?} request {plain}"
        ));
    }
    if peeked != plain_peeked {
        return Err(format!(
            "Peeked::of is {peeked:?} for {line} but {plain_peeked:?} for its plain form {plain}"
        ));
    }
    let plain_scope = RequestScope::of(&plain);
    if scope != plain_scope {
        return Err(format!(
            "RequestScope::of is {scope:?} for {line} but {plain_scope:?} for its plain form {plain}"
        ));
    }
    Ok(())
}

/// The request as one plain JSON-RPC object: `jsonrpc`, `id`, `method` and
/// (when present) `params`, in that order, the params copied verbatim.
fn plain_envelope(request: &Request<'_>) -> Result<String, String> {
    let id = serde_json::to_string(&request.id).map_err(|e| e.to_string())?;
    let method = serde_json::to_string(request.method.as_ref()).map_err(|e| e.to_string())?;
    Ok(match &request.params {
        Some(params) => format!(
            r#"{{"jsonrpc":"2.0","id":{id},"method":{method},"params":{}}}"#,
            params.get()
        ),
        None => format!(r#"{{"jsonrpc":"2.0","id":{id},"method":{method}}}"#),
    })
}

/// The methods [`render_request`] picks from: the four [`Peeked`] knows, the
/// redacted ones, the two that run alone, and one of each routing kind.
const METHODS: [&str; 18] = [
    pm::CONNECTION_CREATE,
    pm::AGENT_SHUTDOWN,
    pm::REQUEST_CANCEL,
    pm::SERVICE_STOP,
    pm::SSH_KEYBOARD_INTERACTIVE_RESPOND,
    pm::AGENT_REQUEST_UPDATE,
    pm::AGENT_REQUEST_DEFERRED_UPDATE,
    pm::AGENT_CANCEL_DEFERRED_UPDATE,
    pm::INITIALIZE,
    pm::TOOL_RUN,
    pm::CONNECTION_WRITE,
    pm::CONNECTION_FILES_LIST,
    pm::CONNECTION_FILES_WRITE,
    pm::TUNNEL_START,
    pm::SERVICE_STATUS,
    pm::CONNECTIONS_LIST,
    pm::HEALTH_CHECK,
    "no.such_method",
];

/// The JSON texts [`render_request`] picks an id from.
const IDS: [&str; 7] = ["1", "7", "\"7\"", "null", "-1", "1.5", "\"r-1\""];

/// The params members [`render_request`] picks from: every field a
/// pre-parser reads, and two it does not.
const PARAM_FIELDS: [&str; 11] = [
    "session_id",
    "stream_id",
    "host",
    "runId",
    "connection_id",
    "tunnelId",
    "instanceId",
    "serverId",
    "id",
    "responses",
    "note",
];

/// The JSON texts [`render_request`] picks a params member's value from.
const PARAM_VALUES: [&str; 7] = [
    "\"a\"",
    "\"b\"",
    "null",
    "7",
    "[\"x\"]",
    "{\"k\":1}",
    "\"\"",
];

/// Reads the choices [`render_request`] makes from its input bytes; past the
/// end every choice is the first option.
struct Choices<'a> {
    bytes: &'a [u8],
}

impl Choices<'_> {
    fn pick(&mut self, options: usize) -> usize {
        match self.bytes.split_first() {
            Some((first, rest)) if options > 0 => {
                self.bytes = rest;
                usize::from(*first) % options
            }
            _ => 0,
        }
    }

    fn chance(&mut self, one_in: usize) -> bool {
        self.pick(one_in) == 0
    }

    fn pick_from<'s>(&mut self, options: &[&'s str]) -> &'s str {
        options.get(self.pick(options.len())).copied().unwrap_or("")
    }
}

/// Build one request line from `bytes`: a JSON-RPC request in any spelling
/// jsonrpsee may accept, and many it refuses.
///
/// The bytes choose the method, id and params, then the spelling: member
/// order, whitespace around every token, `\u` escapes in member names and
/// strings, an unknown member, a repeated `method` or `params`, a missing
/// member, and the positional `[jsonrpc, id, method, params]` form.
pub fn render_request(bytes: &[u8]) -> String {
    let mut c = Choices { bytes };
    let method = c.pick_from(&METHODS);
    let id = c.pick_from(&IDS);

    let params = match c.pick(6) {
        0 => None,
        1 => Some("null".to_owned()),
        2 => Some("[\"a\",7]".to_owned()),
        _ => {
            let mut members = Vec::new();
            for _ in 0..c.pick(5) {
                let name = c.pick_from(&PARAM_FIELDS);
                let value = c.pick_from(&PARAM_VALUES);
                members.push((string(&mut c, name), value.to_owned()));
            }
            Some(object(&mut c, &members))
        }
    };

    let jsonrpc = match c.pick(8) {
        0 => None,
        1 => Some("\"1.0\"".to_owned()),
        _ => Some(string(&mut c, "2.0")),
    };

    if c.chance(8) {
        // The positional form: serde reads a struct from a sequence too.
        let items: Vec<String> = [
            jsonrpc.unwrap_or_else(|| "\"2.0\"".to_owned()),
            id.to_owned(),
            string(&mut c, method),
            params.unwrap_or_else(|| "null".to_owned()),
        ]
        .into_iter()
        .collect();
        let mut line = String::from("[");
        for (index, item) in items.iter().enumerate() {
            if index > 0 {
                line.push(',');
            }
            space(&mut c, &mut line);
            line.push_str(item);
            space(&mut c, &mut line);
        }
        line.push(']');
        return line;
    }

    let mut members: Vec<(String, String)> = Vec::new();
    if let Some(jsonrpc) = jsonrpc {
        members.push((string(&mut c, "jsonrpc"), jsonrpc));
    }
    if !c.chance(10) {
        members.push((string(&mut c, "id"), id.to_owned()));
    }
    let method_text = string(&mut c, method);
    members.push((string(&mut c, "method"), method_text));
    if let Some(params) = params {
        members.push((string(&mut c, "params"), params));
    }
    if c.chance(6) {
        let other = c.pick_from(&METHODS);
        members.push((string(&mut c, "method"), string(&mut c, other)));
    }
    if c.chance(6) {
        members.push((
            string(&mut c, "params"),
            "{\"session_id\":\"z\"}".to_owned(),
        ));
    }
    if c.chance(6) {
        members.push((
            string(&mut c, "extra"),
            "{\"method\":\"agent.shutdown\"}".to_owned(),
        ));
    }
    // Shuffle: move one member to the front a few times.
    for _ in 0..c.pick(4) {
        let from = c.pick(members.len());
        if from < members.len() {
            let member = members.remove(from);
            members.insert(0, member);
        }
    }
    object(&mut c, &members)
}

/// A JSON object of the members (name and value already JSON text).
fn object(c: &mut Choices<'_>, members: &[(String, String)]) -> String {
    let mut text = String::from("{");
    for (index, (name, value)) in members.iter().enumerate() {
        if index > 0 {
            text.push(',');
        }
        space(c, &mut text);
        text.push_str(name);
        space(c, &mut text);
        text.push(':');
        space(c, &mut text);
        text.push_str(value);
        space(c, &mut text);
    }
    text.push('}');
    text
}

/// `value` as a JSON string, some characters spelled as `\u` escapes.
fn string(c: &mut Choices<'_>, value: &str) -> String {
    let mut text = String::from("\"");
    for ch in value.chars() {
        if c.chance(6) {
            let mut units = [0u16; 2];
            for unit in ch.encode_utf16(&mut units) {
                let _ = write!(text, "\\u{unit:04x}");
            }
        } else {
            text.push(ch);
        }
    }
    text.push('"');
    text
}

/// JSON whitespace other than a newline (a newline ends the line).
fn space(c: &mut Choices<'_>, text: &mut String) {
    text.push_str(match c.pick(6) {
        0 => " ",
        1 => "\t",
        2 => "\r",
        _ => "",
    });
}

#[cfg(test)]
#[path = "wire_agreement_tests.rs"]
mod tests;
