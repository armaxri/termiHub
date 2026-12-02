//! Regression tests for the delta the vendored `ironrdp-session` fork carries
//! (#6284): the `x224::Processor` half of upstream IronRDP 6cdd9cc2
//! (IronRDP#1536). VirtualBox's VRDP server declares a complete slow-path
//! pointer shape update with a Share Control `totalLength` of 24, so 0.13.0
//! split the MCS user data at byte 24 as if it held concatenated PDUs and
//! ended the session on the first pointer shape. The `ironrdp-pdu` half
//! (`ShareControlHeader::decode` accepting the declaration) is guarded in
//! `pdu_fork_tests.rs`; these tests drive whole frames through `ActiveStage`.

use std::borrow::Cow;

use ironrdp_core::encode_vec;
use ironrdp_graphics::image_processing::PixelFormat;
use ironrdp_pdu::mcs::SendDataIndication;
use ironrdp_pdu::pointer::{ColorPointerAttribute, Point16, PointerAttribute};
use ironrdp_pdu::rdp::headers::{
    ServerDeactivateAll, ShareControlHeader, ShareControlPdu, VRDP_POINTER_DECLARED_LENGTH,
};
use ironrdp_pdu::x224::X224;
use ironrdp_pdu::Action;
use ironrdp_session::image::DecodedImage;
use ironrdp_session::{ActiveStage, ActiveStageBuilder, ActiveStageOutput};

const USER_CHANNEL: u16 = 1002;
const IO_CHANNEL: u16 = 1003;
const SHARE_ID: u32 = 0x0001_03EA;
const POINTER_SIZE: u16 = 32;

fn stage() -> ActiveStage {
    ActiveStageBuilder {
        static_channels: ironrdp_svc::StaticChannelSet::new(),
        user_channel_id: USER_CHANNEL,
        io_channel_id: IO_CHANNEL,
        message_channel_id: None,
        share_id: SHARE_ID,
        compression_type: None,
        enable_server_pointer: true,
        pointer_software_rendering: false,
    }
    .build()
}

/// The Share Control + Share Data headers (18 bytes) of a slow-path Pointer
/// Data PDU declaring `total_length`.
fn pointer_headers(total_length: u16) -> Vec<u8> {
    let mut bytes = total_length.to_le_bytes().to_vec();
    bytes.extend_from_slice(&[0x17, 0x00]); // pduType (Data PDU) + protocolVersion
    bytes.extend_from_slice(&USER_CHANNEL.to_le_bytes()); // pduSource
    bytes.extend_from_slice(&SHARE_ID.to_le_bytes());
    bytes.extend_from_slice(&[
        0x00, // pad1
        0x04, // streamId (Medium)
        0x00, 0x00, // uncompressedLength
        0x1B, // pduType2: Pointer
        0x00, // compressedType
        0x00, 0x00, // compressedLength
    ]);
    bytes
}

/// A complete 32x32, 32 bpp New Pointer Update as VirtualBox's VRDP sends it:
/// `totalLength` declares 24 bytes (headers, the 4-byte pointer prefix and
/// `xorBpp`), and the 4,232-byte attribute body follows uncounted.
fn vrdp_pointer_pdu() -> Vec<u8> {
    let pixels = usize::from(POINTER_SIZE) * usize::from(POINTER_SIZE);
    let xor_mask: Vec<u8> = (0..pixels)
        .flat_map(|i| [0x10, 0x20, (i % 256) as u8, 0xFF])
        .collect();
    let and_mask = vec![0x00; pixels / 8];
    let pointer = PointerAttribute {
        xor_bpp: 32,
        color_pointer: ColorPointerAttribute {
            cache_index: 0,
            hot_spot: Point16 { x: 3, y: 4 },
            width: POINTER_SIZE,
            height: POINTER_SIZE,
            xor_mask: &xor_mask,
            and_mask: &and_mask,
        },
    };
    let declared = u16::try_from(VRDP_POINTER_DECLARED_LENGTH).unwrap();
    assert_eq!(declared, 24);
    let mut bytes = pointer_headers(declared);
    bytes.extend_from_slice(&[0x08, 0x00, 0x00, 0x00]); // TS_PTRMSGTYPE_POINTER + pad2Octets
    bytes.extend(encode_vec(&pointer).unwrap());
    assert!(bytes.len() > 4_000, "the body is far past the declared 24");
    bytes
}

/// A self-consistent 24-byte Cached Pointer Update (MS-RDPBCGR 2.2.9.1.1.4.6).
fn cached_pointer_pdu() -> Vec<u8> {
    let mut bytes = pointer_headers(24);
    bytes.extend_from_slice(&[0x07, 0x00, 0x00, 0x00]); // TS_PTRMSGTYPE_CACHED + pad2Octets
    bytes.extend_from_slice(&[0x00, 0x00]); // cacheIndex
    assert_eq!(bytes.len(), 24);
    bytes
}

fn deactivate_all_pdu() -> Vec<u8> {
    encode_vec(&ShareControlHeader {
        share_control_pdu: ShareControlPdu::ServerDeactivateAll(ServerDeactivateAll),
        pdu_source: USER_CHANNEL,
        share_id: SHARE_ID,
    })
    .unwrap()
}

/// The IO channel Send Data Indication frame (TPKT + X.224 + MCS) carrying
/// `user_data`.
fn io_frame(user_data: Vec<u8>) -> Vec<u8> {
    encode_vec(&X224(SendDataIndication {
        initiator_id: USER_CHANNEL,
        channel_id: IO_CHANNEL,
        user_data: Cow::Owned(user_data),
    }))
    .unwrap()
}

fn process(frame: &[u8]) -> Vec<ActiveStageOutput> {
    let mut image = DecodedImage::new(PixelFormat::RgbA32, 64, 64);
    stage()
        .process(&mut image, Action::X224, frame, None)
        .expect("the frame must not end the session")
}

fn is_vrdp_pointer_bitmap(output: &ActiveStageOutput) -> bool {
    matches!(
        output,
        ActiveStageOutput::PointerBitmap(pointer)
            if (pointer.width, pointer.height) == (POINTER_SIZE, POINTER_SIZE)
                && (pointer.hotspot_x, pointer.hotspot_y) == (3, 4)
    )
}

/// The VirtualBox-shaped pointer shape update reaches the session as a pointer
/// bitmap instead of failing at byte 24.
#[test]
fn under_declared_vrdp_pointer_reaches_active_stage() {
    let outputs = process(&io_frame(vrdp_pointer_pdu()));
    let pointer = outputs
        .iter()
        .find_map(|output| match output {
            ActiveStageOutput::PointerBitmap(pointer) => Some(pointer),
            _ => None,
        })
        .expect("the pointer bitmap is delivered");
    assert!(outputs.iter().any(is_vrdp_pointer_bitmap));
    assert_eq!(
        pointer.bitmap_data.len(),
        usize::from(POINTER_SIZE) * usize::from(POINTER_SIZE) * 4 // RGBA
    );
}

/// The VRDP pointer update still decodes when another Share Control PDU
/// precedes it in the same Send Data Indication.
#[test]
fn concatenated_pdu_before_vrdp_pointer_reaches_active_stage() {
    let mut user_data = deactivate_all_pdu();
    user_data.extend(vrdp_pointer_pdu());
    let outputs = process(&io_frame(user_data));
    assert!(outputs
        .iter()
        .any(|output| matches!(output, ActiveStageOutput::DeactivateAll)));
    assert!(outputs.iter().any(is_vrdp_pointer_bitmap));
}

/// A genuine 24-byte PDU followed by another one is still split as
/// concatenated PDUs: the carve-out only takes a complete pointer shape.
#[test]
fn concatenated_24_byte_cached_pointer_still_splits() {
    let mut user_data = cached_pointer_pdu();
    user_data.extend(deactivate_all_pdu());
    let outputs = process(&io_frame(user_data));
    assert!(outputs
        .iter()
        .any(|output| matches!(output, ActiveStageOutput::DeactivateAll)));
}
