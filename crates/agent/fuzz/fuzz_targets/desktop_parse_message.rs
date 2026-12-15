//! The desktop parsing JSON-RPC lines from an agent (#7665): the untrusted
//! direction, as a compromised host controls the agent's stdout.
#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    agent_wire_fuzz::desktop_parse_message(data);
});
