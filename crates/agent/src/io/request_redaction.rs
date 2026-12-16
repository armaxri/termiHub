//! Which request lines carry secrets, read before the request is dispatched.
//!
//! The transport loop logs every line it reads, and `call_raw` logs every line
//! it dispatches. Two kinds of request must never reach a log:
//!
//! - `ssh.keyboard_interactive.respond` carries one-time codes and passwords
//!   (#3375). The transport loop also dispatches it at once, even while
//!   another request (the `connection.create` waiting for this very answer) is
//!   in flight.
//! - The update RPCs carry the update auth token (#3213).
//!
//! Both checks read only the envelope (the params are skipped or borrowed,
//! never copied), so a check itself never duplicates the secrets. Both read
//! the method as jsonrpsee does, and also every top-level `method` member,
//! so no spelling of a request slips past them (#7665).

use std::borrow::Cow;

use jsonrpsee::types::Request;
use serde::de::{Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::Deserialize;
use termihub_core::protocol::methods::SSH_KEYBOARD_INTERACTIVE_RESPOND;

use crate::protocol::methods::{
    AGENT_CANCEL_DEFERRED_UPDATE, AGENT_REQUEST_DEFERRED_UPDATE, AGENT_REQUEST_UPDATE,
};

/// Whether a raw JSON-RPC line is an `ssh.keyboard_interactive.respond`
/// request — which carries one-time codes / passwords and so must never be
/// logged, and which the transport loop must dispatch even while another
/// request (the `connection.create` waiting on this very answer) is in flight.
pub fn is_secret_bearing_request(line: &str) -> bool {
    names_method(line, &[SSH_KEYBOARD_INTERACTIVE_RESPOND])
}

/// Whether a raw request line is an update RPC — it carries the update auth
/// token, so its body must never be logged.
pub fn carries_update_auth_token(line: &str) -> bool {
    names_method(
        line,
        &[
            AGENT_REQUEST_UPDATE,
            AGENT_REQUEST_DEFERRED_UPDATE,
            AGENT_CANCEL_DEFERRED_UPDATE,
        ],
    )
}

/// Whether `line` is a request for one of `methods`, in any spelling (#7665):
///
/// - as jsonrpsee reads it, which includes the positional
///   `[jsonrpc, id, method, params]` form of the envelope; or
/// - by any of its top-level `method` members, so a line that repeats the
///   member (which jsonrpsee refuses, but which is still logged) is caught
///   whichever copy names the method.
pub(crate) fn names_method(line: &str, methods: &[&str]) -> bool {
    serde_json::from_str::<Request<'_>>(line).is_ok_and(|r| methods.contains(&r.method.as_ref()))
        || serde_json::from_str::<MethodMembers<'_>>(line)
            .is_ok_and(|m| m.0.iter().any(|name| methods.contains(&name.as_ref())))
}

/// The string values of every top-level `method` member of a JSON object.
struct MethodMembers<'a>(Vec<Cow<'a, str>>);

impl<'de> Deserialize<'de> for MethodMembers<'de> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Members;

        impl<'de> Visitor<'de> for Members {
            type Value = MethodMembers<'de>;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a JSON object")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut names = Vec::new();
                while let Some(key) = map.next_key::<Cow<'de, str>>()? {
                    if key == "method" {
                        if let MethodValue(Some(name)) = map.next_value()? {
                            names.push(name);
                        }
                    } else {
                        map.next_value::<IgnoredAny>()?;
                    }
                }
                Ok(MethodMembers(names))
            }
        }

        deserializer.deserialize_map(Members)
    }
}

/// A `method` member's value: its text when it is a string, else nothing
/// (skipped without being copied).
struct MethodValue<'a>(Option<Cow<'a, str>>);

impl<'de> Deserialize<'de> for MethodValue<'de> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Value;

        impl<'de> Visitor<'de> for Value {
            type Value = MethodValue<'de>;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("any JSON value")
            }

            fn visit_borrowed_str<E>(self, v: &'de str) -> Result<Self::Value, E> {
                Ok(MethodValue(Some(Cow::Borrowed(v))))
            }

            fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
                Ok(MethodValue(Some(Cow::Owned(v.to_owned()))))
            }

            fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
                Ok(MethodValue(Some(Cow::Owned(v))))
            }

            fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E> {
                Ok(MethodValue(None))
            }

            fn visit_i64<E>(self, _: i64) -> Result<Self::Value, E> {
                Ok(MethodValue(None))
            }

            fn visit_u64<E>(self, _: u64) -> Result<Self::Value, E> {
                Ok(MethodValue(None))
            }

            fn visit_f64<E>(self, _: f64) -> Result<Self::Value, E> {
                Ok(MethodValue(None))
            }

            fn visit_unit<E>(self) -> Result<Self::Value, E> {
                Ok(MethodValue(None))
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(MethodValue(None))
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(MethodValue(None))
            }
        }

        deserializer.deserialize_any(Value)
    }
}

#[cfg(test)]
#[path = "request_redaction_tests.rs"]
mod tests;
