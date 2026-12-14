//! Size caps on inbound RDP virtual-channel messages (#7512).
//!
//! A static virtual channel message arrives in chunks whose header declares the
//! whole message's length as a server-chosen `u32`. `ironrdp-svc` reassembles up
//! to that declared length, so without a cap a hostile or compromised server (or
//! a MITM) could make the sidecar buffer up to 4 GiB per channel message before
//! any processor sees it. The 2026-12-11 IronRDP releases added opt-in caps that
//! default to "no limit"; this module picks the sidecar's values and applies them.
//!
//! A message over its cap fails the channel's processing, which `ironrdp-session`
//! surfaces as a session error: the session ends instead of buffering further.
//! The caps sit well above any legitimate message, so only a misbehaving server
//! hits them.
//!
//! Not yet capped: reassembly of a Display Control DVC message across carrier
//! messages. `ironrdp-dvc` bounds that only through the DVC processor's own
//! `max_message_size`, which `ironrdp-displaycontrol` 0.11's
//! `DisplayControlClient` leaves unset, and a wrapper would break
//! `ActiveStage`'s typed lookup for resizes (#7516).

use ironrdp_dvc::DrdynvcClient;
use ironrdp_svc::{StaticChannelSet, MAX_CHANNEL_CHUNK_LENGTH};
use termihub_core::backends::rdp_sidecar::protocol::MAX_MESSAGE_BYTES;
use termihub_core::connection::clipboard_dib::MAX_DIB_BYTES;

/// Cap on one reassembled static-channel message (CLIPRDR, RDPSND, RDPDR), in
/// bytes, excluding the channel PDU header: 64 MiB.
///
/// The largest legitimate inbound static message is a CLIPRDR Format Data
/// Response:
/// - an image (`CF_DIB`) is refused by the decoder above [`MAX_DIB_BYTES`]
///   (32 MiB + 64 KiB, a full 4K screenshot) anyway;
/// - clipboard text (`CF_UNICODETEXT`) is UTF-16, so 64 MiB still carries a
///   32-million-character paste;
/// - File Contents Responses answer the sidecar's own range requests, at most
///   8 MiB each (`CLIPBOARD_CHUNK_BYTES`).
///
/// RDPDR write IRPs and RDPSND wave PDUs are kilobytes to a few MiB. 64 MiB is
/// twice the image cap and half the 128 MiB sidecar IPC frame cap
/// ([`MAX_MESSAGE_BYTES`]), so anything accepted here can still be forwarded to
/// the desktop. Each static channel reassembles one message at a time, so the
/// worst case is this cap per registered channel (three at most) instead of
/// 4 GiB each.
pub const MAX_STATIC_CHANNEL_MESSAGE_BYTES: usize = 64 * 1024 * 1024;

/// Cap on one reassembled DRDYNVC carrier message, in bytes: 64 KiB.
///
/// MS-RDPEDYC fragments dynamic-channel data with DATA_FIRST / DATA PDUs so
/// each DRDYNVC PDU fits a single static-channel chunk (1,600 bytes by default,
/// at most [`MAX_CHANNEL_CHUNK_LENGTH`] = 16,256 when the server negotiates a
/// larger chunk size). The control PDUs (Capabilities, Create, Close,
/// Soft-Sync) are smaller still. 64 KiB is four times the largest chunk.
pub const MAX_DRDYNVC_CARRIER_BYTES: usize = 64 * 1024;

const _: () = {
    assert!(MAX_STATIC_CHANNEL_MESSAGE_BYTES as u64 > MAX_DIB_BYTES);
    assert!(MAX_STATIC_CHANNEL_MESSAGE_BYTES < MAX_MESSAGE_BYTES as usize);
    assert!(MAX_DRDYNVC_CARRIER_BYTES >= 4 * MAX_CHANNEL_CHUNK_LENGTH);
};

/// The DRDYNVC static channel with its carrier cap. Its own limit takes
/// precedence over the static set's [`MAX_STATIC_CHANNEL_MESSAGE_BYTES`].
pub fn drdynvc_client() -> DrdynvcClient {
    DrdynvcClient::new().with_max_transport_message_size(MAX_DRDYNVC_CARRIER_BYTES)
}

/// Bounds every static channel in `channels` (already registered or added
/// later) whose processor sets no tighter limit of its own.
pub fn bound_static_channels(channels: &mut StaticChannelSet) {
    channels.set_max_message_size(MAX_STATIC_CHANNEL_MESSAGE_BYTES);
}

#[cfg(test)]
#[path = "channel_limits_tests.rs"]
mod tests;
