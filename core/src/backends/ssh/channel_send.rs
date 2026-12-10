//! Sending on an SSH shell channel without stalling the connection.
//!
//! russh hands a channel's incoming messages to a bounded queue (100 by
//! default) and its connection task **waits** for room there before it reads
//! on. The same task takes every outgoing message from a second bounded queue
//! (10). So a channel task that sends while it reads nothing can hang the
//! whole connection: the server's output (the echo of what was typed) fills
//! the incoming queue, the connection task waits for room in it, the outgoing
//! queue fills, and the channel task waits on its send for good.
//!
//! Typed input queued faster than it is sent did exactly that: the channel
//! task took queued input before the server's output, so it read nothing
//! until the shell had echoed past the queue and the session hung (the daily
//! Windows run 48514747856 lost the rest of a resize test this way, after the
//! resize nudge of #6364 had added an echoed message per resize).
//!
//! [`send_while_reading`] keeps taking the channel's messages while a send
//! waits, into the task's own queue, which the task then handles before any
//! further input.

use std::collections::VecDeque;
use std::future::Future;

use russh::{ChannelMsg, ChannelReadHalf};

/// The most messages [`send_while_reading`] keeps for the task. Past it the
/// send waits without reading, as russh would: memory stays bounded when the
/// host neither takes the input nor stops its output.
pub(super) const MAX_TAKEN: usize = 256;

/// Run `send` while taking what arrives on `reader` into `taken` (in order,
/// up to [`MAX_TAKEN`]), so the connection task is never left waiting for room
/// in the channel's queue while this send waits for that task. A closed
/// channel stops the reading; `reader` reports the close again afterwards.
pub(super) async fn send_while_reading<T>(
    send: impl Future<Output = T>,
    reader: &mut ChannelReadHalf,
    taken: &mut VecDeque<ChannelMsg>,
) -> T {
    tokio::pin!(send);
    let mut open = true;
    loop {
        tokio::select! {
            biased;
            result = &mut send => return result,
            msg = reader.wait(), if open && taken.len() < MAX_TAKEN => match msg {
                Some(msg) => taken.push_back(msg),
                None => open = false,
            },
        }
    }
}
