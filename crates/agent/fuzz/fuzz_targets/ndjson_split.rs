//! The desktop's `LineSplitter` over agent stdout and the agent's
//! `read_line_resumable` over desktop requests (#7665): the same lines however
//! the input is chunked, and no allocation past the cap.
#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    agent_wire_fuzz::ndjson_split(data);
});
