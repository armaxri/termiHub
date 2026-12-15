//! The agent reading session-daemon frames `[type][len BE][payload]` (#7665):
//! no allocation past the cap, and every frame and payload round-trips.
#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    agent_wire_fuzz::daemon_frame(data);
});
