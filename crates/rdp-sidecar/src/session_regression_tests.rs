//! Regression tests for `ironrdp-session` fixes termiHub once carried in a
//! vendored fork (#6284, #6289), upstream since 0.14.0; the fork retired with
//! 0.14.0 (#5139). The `x224::Processor` half of upstream IronRDP 6cdd9cc2
//! (IronRDP#1536): VirtualBox's VRDP server declares a complete slow-path
//! pointer shape update with a Share Control `totalLength` of 24, so 0.13.0
//! split the MCS user data at byte 24 as if it held concatenated PDUs and
//! ended the session on the first pointer shape. The `ironrdp-pdu` half
//! (`ShareControlHeader::decode` accepting the declaration) is guarded in
//! `pdu_regression_tests.rs`; these tests drive whole frames through
//! `ActiveStage`.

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

// ---------------------------------------------------------------------------
// #6289: upstream session robustness fixes after 0.13.0.
//
// Both ported fixes stop server-supplied geometry from wrapping u16. The
// sidecar builds with `overflow-checks = true` in release, so before them a
// hostile or buggy server ended the session with an arithmetic-overflow panic.
// ---------------------------------------------------------------------------

mod rfx_geometry {
    //! Port of upstream 56d691e3 (IronRDP#2096): RemoteFX tile and clip
    //! rectangles no longer wrap u16. The frames are the MS-RDPRFX 4.2.2,
    //! 4.2.3 and 4.2.4.1 sample messages (as in upstream's
    //! `ironrdp-testsuite-core`), with one field edited per case.

    use ironrdp_core::encode_vec;
    use ironrdp_graphics::image_processing::PixelFormat;
    use ironrdp_pdu::codecs::rfx::{Block, CodecChannel};
    use ironrdp_pdu::geometry::InclusiveRectangle;
    use ironrdp_pdu::{Decode as _, ReadCursor};
    use ironrdp_session::image::DecodedImage;
    use ironrdp_session::rfx::DecodingContext;

    /// MS-RDPRFX 4.2.2 headers, 4.2.3 frame/region and 4.2.4.1 tileset: one
    /// 64x64 tile on a 64x64 channel.
    const SAMPLE_MESSAGES: &[u8] = include_bytes!("testdata/rfx_sample_messages.bin");
    const DIM: u16 = 64;

    #[derive(Clone, Copy, Debug)]
    enum Edit {
        None,
        TileX,
        TileY,
        RegionWidth,
        RegionHeight,
        RegionX,
        RegionY,
        ChannelWidth,
        ChannelHeight,
    }

    fn edited_messages(edit: Edit) -> Vec<u8> {
        let mut src = ReadCursor::new(SAMPLE_MESSAGES);
        let mut encoded = Vec::new();
        while !src.is_empty() {
            let mut block = Block::decode(&mut src).expect("sample block decodes");
            match (edit, &mut block) {
                // 1024 * 64 does not fit in u16.
                (Edit::TileX, Block::CodecChannel(CodecChannel::TileSet(set))) => {
                    set.tiles[0].x = 1024
                }
                (Edit::TileY, Block::CodecChannel(CodecChannel::TileSet(set))) => {
                    set.tiles[0].y = 1024
                }
                (Edit::RegionWidth, Block::CodecChannel(CodecChannel::Region(region))) => {
                    region.rectangles[0].width = 0
                }
                (Edit::RegionHeight, Block::CodecChannel(CodecChannel::Region(region))) => {
                    region.rectangles[0].height = 0
                }
                // The channel is 64x64.
                (Edit::RegionX, Block::CodecChannel(CodecChannel::Region(region))) => {
                    region.rectangles[0].x = 100
                }
                (Edit::RegionY, Block::CodecChannel(CodecChannel::Region(region))) => {
                    region.rectangles[0].y = 100
                }
                (Edit::ChannelWidth, Block::Channels(channels)) => channels.0[0].width = 0,
                (Edit::ChannelHeight, Block::Channels(channels)) => channels.0[0].height = 0,
                _ => {}
            }
            encoded.extend(encode_vec(&block).expect("block re-encodes"));
        }
        encoded
    }

    fn decode(messages: &[u8]) -> DecodedImage {
        let destination = InclusiveRectangle {
            left: 0,
            top: 0,
            right: DIM - 1,
            bottom: DIM - 1,
        };
        let mut image = DecodedImage::new(PixelFormat::BgrX32, DIM, DIM);
        DecodingContext::default()
            .decode(&mut image, &destination, &mut ReadCursor::new(messages))
            .expect("the RemoteFX frame must not end the session");
        image
    }

    /// The unedited sample draws, so the "draws nothing" cases below are not
    /// vacuous.
    #[test]
    fn unedited_sample_draws_the_tile() {
        let image = decode(&edited_messages(Edit::None));
        assert!(image.data().iter().any(|&byte| byte != 0));
    }

    /// Server-controlled geometry that no clip rectangle can reach (a tile
    /// placed past the u16 range, an empty region rectangle or channel, a
    /// rectangle outside the channel) draws nothing instead of overflowing.
    #[test]
    fn unreachable_geometry_draws_nothing_instead_of_overflowing() {
        for edit in [
            Edit::TileX,
            Edit::TileY,
            Edit::RegionWidth,
            Edit::RegionHeight,
            Edit::RegionX,
            Edit::RegionY,
            Edit::ChannelWidth,
            Edit::ChannelHeight,
        ] {
            let messages = edited_messages(edit);
            let outcome = std::panic::catch_unwind(|| decode(&messages));
            let image = outcome.unwrap_or_else(|_| panic!("{edit:?}: the decoder panicked"));
            assert!(
                image.data().iter().all(|&byte| byte == 0),
                "{edit:?}: unreachable geometry drew pixels"
            );
        }
    }
}

mod surface_bits_geometry {
    //! Port of upstream 325dcd6e (IronRDP#2490): Set/Stream Surface Bits are
    //! placed at destLeft/destTop with the Extended Bitmap Data's size, so a
    //! zero or inverted destRight/destBottom no longer underflows.

    use ironrdp_core::encode_vec;
    use ironrdp_graphics::image_processing::PixelFormat;
    use ironrdp_pdu::fast_path::{
        EncryptionFlags, FastPathHeader, FastPathUpdatePdu, Fragmentation, UpdateCode,
    };
    use ironrdp_pdu::geometry::ExclusiveRectangle;
    use ironrdp_pdu::surface_commands::{ExtendedBitmapDataPdu, SurfaceBitsPdu, SurfaceCommand};
    use ironrdp_pdu::Action;
    use ironrdp_session::image::DecodedImage;

    use super::stage;

    const DIM: u16 = 64;
    /// One BGRX pixel of an uncompressed 32bpp surface bitmap.
    const PIXEL: [u8; 4] = [0x30, 0x20, 0x10, 0xff];

    fn surface_bits_frame(destination: ExclusiveRectangle, width: u16, height: u16) -> Vec<u8> {
        let pixels = PIXEL.repeat(usize::from(width) * usize::from(height));
        let command = SurfaceCommand::SetSurfaceBits(SurfaceBitsPdu {
            destination,
            extended_bitmap_data: ExtendedBitmapDataPdu {
                bpp: 32,
                codec_id: 0, // CODEC_ID_NONE
                width,
                height,
                header: None,
                data: &pixels,
            },
        });
        let commands = encode_vec(&command).expect("encode surface command");
        let update = encode_vec(&FastPathUpdatePdu {
            fragmentation: Fragmentation::Single,
            update_code: UpdateCode::SurfaceCommands,
            compression_flags: None,
            compression_type: None,
            data: &commands,
        })
        .expect("encode fast-path update");
        let mut frame = encode_vec(&FastPathHeader::new(EncryptionFlags::empty(), update.len()))
            .expect("encode fast-path header");
        frame.extend(update);
        frame
    }

    fn render(frame: &[u8]) -> DecodedImage {
        let mut image = DecodedImage::new(PixelFormat::RgbA32, DIM, DIM);
        let mut stage = stage();
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            stage.process(&mut image, Action::FastPath, frame, None)
        }));
        outcome
            .expect("the surface bits must not panic the session")
            .expect("the surface bits must not end the session");
        image
    }

    fn rgb_at(image: &DecodedImage, x: usize, y: usize) -> [u8; 3] {
        let offset = (y * usize::from(DIM) + x) * 4;
        let pixel = &image.data()[offset..offset + 3];
        [pixel[0], pixel[1], pixel[2]]
    }

    /// Asserts the bitmap was drawn as `width` x `height` at the origin and
    /// nothing else was.
    fn assert_drawn_at_origin(image: &DecodedImage, width: usize, height: usize) {
        let drawn = [PIXEL[2], PIXEL[1], PIXEL[0]];
        for y in 0..usize::from(DIM) {
            for x in 0..usize::from(DIM) {
                let expected = if x < width && y < height {
                    drawn
                } else {
                    [0, 0, 0]
                };
                assert_eq!(rgb_at(image, x, y), expected, "pixel {x},{y}");
            }
        }
    }

    /// A zero destBottom (the input upstream's fuzzer found) once underflowed;
    /// destRight/destBottom SHOULD be ignored (MS-RDPBCGR 2.2.9.2.1), so the
    /// bitmap is drawn at the size it gives.
    #[test]
    fn zero_destination_bottom_is_drawn_at_the_bitmap_size() {
        let destination = ExclusiveRectangle {
            left: 0,
            top: 0,
            right: 2,
            bottom: 0,
        };
        assert_drawn_at_origin(&render(&surface_bits_frame(destination, 2, 2)), 2, 2);
    }

    /// A destination larger than the bitmap no longer sets the stride the
    /// bitmap is read with.
    #[test]
    fn destination_larger_than_the_bitmap_draws_the_bitmap() {
        let destination = ExclusiveRectangle {
            left: 0,
            top: 0,
            right: 4,
            bottom: 4,
        };
        assert_drawn_at_origin(&render(&surface_bits_frame(destination, 2, 2)), 2, 2);
    }

    /// Bitmaps with no pixels, or that would run past 65535, are skipped
    /// instead of overflowing.
    #[test]
    fn empty_or_out_of_range_surface_bits_draw_nothing() {
        let cases = [
            (
                ExclusiveRectangle {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 2,
                },
                0,
                2,
            ),
            (
                ExclusiveRectangle {
                    left: 0,
                    top: 0,
                    right: 2,
                    bottom: 0,
                },
                2,
                0,
            ),
            (
                ExclusiveRectangle {
                    left: u16::MAX,
                    top: 0,
                    right: 1,
                    bottom: 1,
                },
                2,
                1,
            ),
        ];
        for (destination, width, height) in cases {
            let image = render(&surface_bits_frame(destination.clone(), width, height));
            assert!(
                image.data().iter().all(|&byte| byte == 0),
                "{destination:?} {width}x{height} drew pixels"
            );
        }
    }
}
