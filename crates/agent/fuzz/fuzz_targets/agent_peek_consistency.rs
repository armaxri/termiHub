//! The agent's request pre-parsers (#7665): `is_secret_bearing_request`,
//! `carries_update_auth_token`, `Peeked::of` and `RequestScope::of` read every
//! line by the method and params jsonrpsee dispatches on.
#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    agent_wire_fuzz::agent_peek_consistency(data);
});
