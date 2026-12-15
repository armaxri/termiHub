//! Tests for the CLIPRDR `clipDataId` fix-up (#7518): a File Contents Request
//! shaped like xrdp's (a `clipDataId` of 0 with no lock, as chansrv 0.10
//! always sends) reaches the backend and is served from the offered files.

use std::sync::mpsc::Receiver;

use ironrdp_cliprdr::pdu::{
    Capabilities, ClipboardGeneralCapabilityFlags, ClipboardPdu, ClipboardProtocolVersion,
    FileContentsFlags, FileContentsRequest, FormatListResponse,
};
use ironrdp_svc::SvcProcessor;

use super::SidecarCliprdr;
use crate::clipboard::{ClipboardEvent, SidecarClipboardBackend};

const CB_FILECONTENTS_REQUEST: u16 = 0x0008;
const CB_FILECONTENTS_RANGE: u32 = 0x0000_0002;

fn encode(pdu: &ClipboardPdu<'_>) -> Vec<u8> {
    ironrdp_core::encode_vec(pdu).expect("encode a server PDU")
}

/// A File Contents Request byte for byte as xrdp 0.10's chansrv sends it
/// (`clipboard_request_file_data`): `dataLen` 28, a `clipDataId` of 0, and four
/// trailing zero bytes after the declared body.
fn xrdp_range_request(stream_id: u32, index: u32, position: u32, len: u32) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&CB_FILECONTENTS_REQUEST.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&28u32.to_le_bytes());
    for field in [
        stream_id,
        index,
        CB_FILECONTENTS_RANGE,
        position,
        0,
        len,
        0,
        0,
    ] {
        out.extend_from_slice(&field.to_le_bytes());
    }
    out
}

/// A channel serving a shared folder holding `alpha.txt`, taken through the
/// initialization sequence against a server with `server_flags`, with the
/// folder's files offered on the clipboard.
fn serving_channel(
    server_flags: ClipboardGeneralCapabilityFlags,
) -> (SidecarCliprdr, Receiver<ClipboardEvent>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    std::fs::write(root.join("alpha.txt"), b"alpha 7518").unwrap();
    let (backend, rx) = SidecarClipboardBackend::with_host_clip_reader(Some(root), false, Vec::new);
    let mut channel = SidecarCliprdr::new(Box::new(backend));

    let caps = Capabilities::new(ClipboardProtocolVersion::V2, server_flags);
    channel
        .process(&encode(&ClipboardPdu::Capabilities(caps)))
        .unwrap();
    channel
        .process(&encode(&ClipboardPdu::MonitorReady))
        .unwrap();
    assert_eq!(rx.try_recv(), Ok(ClipboardEvent::AdvertiseLocal));
    channel.initiate_copy(&[]).unwrap();
    channel
        .process(&encode(&ClipboardPdu::FormatListResponse(
            FormatListResponse::Ok,
        )))
        .unwrap();
    let files = match rx.try_recv() {
        Ok(ClipboardEvent::AdvertiseFiles(files)) => files,
        other => panic!("expected the shared folder's file offer, got {other:?}"),
    };
    channel.initiate_file_copy(files).unwrap();
    (channel, rx, dir)
}

fn xrdp_flags() -> ClipboardGeneralCapabilityFlags {
    ClipboardGeneralCapabilityFlags::STREAM_FILECLIP_ENABLED
        | ClipboardGeneralCapabilityFlags::USE_LONG_FORMAT_NAMES
}

#[test]
fn an_xrdp_range_request_without_a_lock_is_served_from_the_offered_file() {
    let (mut channel, rx, _dir) = serving_channel(xrdp_flags());

    let replies = channel.process(&xrdp_range_request(1, 0, 0, 4096)).unwrap();

    assert_eq!(
        replies.len(),
        0,
        "the channel must not answer the request itself (CB_RESPONSE_FAIL)"
    );
    match rx.try_recv() {
        Ok(ClipboardEvent::ProvideFileContents(response)) => {
            assert!(!response.is_error(), "the backend serves the file");
            assert_eq!(response.stream_id(), 1);
            assert_eq!(response.data(), b"alpha 7518");
        }
        other => panic!("the request must reach the backend, got {other:?}"),
    }
}

#[test]
fn a_size_request_carrying_a_clip_data_id_without_locking_is_served() {
    let (mut channel, rx, _dir) = serving_channel(xrdp_flags());
    let request = FileContentsRequest {
        stream_id: 2,
        index: 0,
        flags: FileContentsFlags::SIZE,
        position: 0,
        requested_size: 8,
        data_id: Some(5),
    };

    let replies = channel
        .process(&encode(&ClipboardPdu::FileContentsRequest(request)))
        .unwrap();

    assert_eq!(replies.len(), 0);
    match rx.try_recv() {
        Ok(ClipboardEvent::ProvideFileContents(response)) => {
            assert_eq!(response.data_as_size().unwrap(), 10);
        }
        other => panic!("the request must reach the backend, got {other:?}"),
    }
}

#[test]
fn a_clip_data_id_is_kept_when_locking_was_negotiated() {
    // Both peers lock: the clipDataId names a real lock, so it stays and
    // IronRDP's lock check applies.
    let (mut channel, _rx, _dir) = serving_channel(xrdp_flags());
    channel
        .downcast_backend_mut::<SidecarClipboardBackend>()
        .unwrap()
        .set_clip_data_locking_for_test(true);
    let payload = xrdp_range_request(3, 0, 0, 16);
    assert_eq!(channel.normalize(&payload).as_ref(), payload.as_slice());
}

#[test]
fn other_pdus_pass_through_unchanged() {
    let (channel, _rx, _dir) = serving_channel(xrdp_flags());
    for payload in [
        encode(&ClipboardPdu::MonitorReady),
        encode(&ClipboardPdu::FormatListResponse(FormatListResponse::Ok)),
        vec![0x08],
        // A malformed File Contents Request is left for IronRDP to refuse.
        vec![0x08, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 1, 2, 3, 4],
    ] {
        assert_eq!(channel.normalize(&payload).as_ref(), payload.as_slice());
    }
}

#[test]
fn a_request_without_a_clip_data_id_is_left_as_is() {
    let (channel, _rx, _dir) = serving_channel(xrdp_flags());
    let request = FileContentsRequest {
        stream_id: 4,
        index: 0,
        flags: FileContentsFlags::RANGE,
        position: 0,
        requested_size: 16,
        data_id: None,
    };
    let payload = encode(&ClipboardPdu::FileContentsRequest(request));
    assert_eq!(channel.normalize(&payload).as_ref(), payload.as_slice());
}

#[test]
fn locking_is_negotiated_only_when_the_capabilities_carry_it() {
    let (mut backend, _rx) = SidecarClipboardBackend::with_host_clip_reader(None, false, Vec::new);
    assert!(!backend.clip_data_locking(), "off until negotiated");
    use ironrdp_cliprdr::backend::CliprdrBackend;
    backend.on_process_negotiated_capabilities(
        xrdp_flags() | ClipboardGeneralCapabilityFlags::CAN_LOCK_CLIPDATA,
    );
    assert!(backend.clip_data_locking());
    backend.on_process_negotiated_capabilities(xrdp_flags());
    assert!(!backend.clip_data_locking());
}
