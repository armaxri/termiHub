//! The desktop classifying agent stderr lines, the `@termihub-log/1` side-band
//! (#7665): any line classifies, and every frame round-trips.
#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    agent_wire_fuzz::log_frame(data);
});
