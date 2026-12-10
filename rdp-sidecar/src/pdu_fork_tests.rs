//! Regression tests for the upstream IronRDP fixes the vendored `ironrdp-pdu`
//! fork carried on 0.9.0 (#4461, #4923) and that are upstream since 0.11.0, plus
//! the deltas the 0.11.0 fork still carries (licensing secrets withheld from
//! `Debug`, #4923 / #5117; the VRDP pointer and version-1 redirection fixes,
//! #5809; the FreeRDP window support level, #6869). The vendored crate's own unit tests need
//! dev-dependencies the excluded sidecar graph does not lock, so the behaviour
//! is exercised here through the `ironrdp_pdu` crate the sidecar actually links.

use ironrdp_core::{decode, encode_vec, ReadCursor};
use ironrdp_pdu::gcc::{
    ServerCoreData, ServerCoreOptionalData, ServerGccBlocks, ServerNetworkData, ServerSecurityData,
};
use ironrdp_pdu::pointer::{ColorPointerAttribute, Point16, PointerAttribute, PointerUpdateData};
use ironrdp_pdu::rdp::capability_sets::{CapabilitySet, WindowSupportLevel};
use ironrdp_pdu::rdp::headers::{BasicSecurityHeader, BasicSecurityHeaderFlags};
use ironrdp_pdu::rdp::headers::{ServerDeactivateAll, VRDP_POINTER_DECLARED_LENGTH};
use ironrdp_pdu::rdp::headers::{
    ShareControlHeader, ShareControlPdu, ShareDataHeader, ShareDataPdu,
};
use ironrdp_pdu::rdp::server_error_info::{
    ErrorInfo, ProtocolIndependentCode, ServerSetErrorInfoPdu,
};
use ironrdp_pdu::rdp::server_license::cert::{
    CertificateType, ProprietaryCertificate, RsaPublicKey,
};
use ironrdp_pdu::rdp::server_license::{
    ClientLicenseInfo, ClientNewLicenseRequest, LicenseHeader, PreambleFlags, PreambleType,
    PreambleVersion, ProductInfo, ServerCertificate, ServerLicenseRequest,
};
use ironrdp_pdu::rdp::server_redirection::ServerRedirectionPdu;
use ironrdp_pdu::rdp::session_info::ServerAutoReconnect;
use ironrdp_pdu::slow_path::decode_slow_path_pointer;

/// A Data PDU (Share Control + Share Data headers, 18 bytes) with the given
/// `pduType2` and a zero `totalLength`, which the tests then patch.
fn data_pdu(pdu_type2: u8) -> [u8; 18] {
    [
        0x00, 0x00, // totalLength
        0x17, 0x00, // pduType (Data PDU) + protocolVersion
        0xE9, 0x03, // pduSource
        0xDD, 0xCC, 0xBB, 0xAA, // shareId
        0x00, // pad1
        0x04, // streamId (Medium)
        0x00, 0x00, // uncompressedLength
        pdu_type2, 0x00, // pduType2, compressedType
        0x00, 0x00, // compressedLength
    ]
}

/// Upstream 33506e61: a frame whose declared length is smaller than its own
/// header is refused instead of being handed to the framed reader.
#[test]
fn find_size_rejects_undersized_frames() {
    assert!(
        ironrdp_pdu::find_size(&[0x00, 0x01]).is_err(),
        "fast-path, 1 byte"
    );
    assert!(
        ironrdp_pdu::find_size(&[0x00, 0x80, 0x02]).is_err(),
        "fast-path, long form"
    );
    assert!(
        ironrdp_pdu::find_size(&[0x03, 0x00, 0x00, 0x06]).is_err(),
        "TPKT under 7"
    );
    // A well-formed minimal TPKT still sizes.
    let info = ironrdp_pdu::find_size(&[0x03, 0x00, 0x00, 0x07])
        .unwrap()
        .unwrap();
    assert_eq!(info.length, 7);
}

/// Upstream 33506e61: an empty Update / Pointer PDU with `totalLength` 0 is a
/// no-op; any other zero-length Data PDU is still refused.
#[test]
fn zero_length_empty_output_pdus_are_no_ops() {
    for pdu_type2 in [0x02, 0x1B] {
        let decoded: ShareControlHeader = decode(&data_pdu(pdu_type2)).expect("empty output PDU");
        assert!(matches!(
            decoded.share_control_pdu,
            ShareControlPdu::Data(_)
        ));
    }
    assert!(decode::<ShareControlHeader>(&data_pdu(0x25)).is_err());
}

/// Upstream 9b04c90c / e496b7b8: VirtualBox VRDP declares a Server Font Map as
/// its two headers only (18 bytes), with or without the 8-byte body present.
#[test]
fn vrdp_under_declared_font_map_decodes() {
    let mut with_body = [0u8; 26];
    with_body[..18].copy_from_slice(&data_pdu(0x28));
    with_body[0] = 18;
    let mut header_only = data_pdu(0x28);
    header_only[0] = 18;

    for bytes in [&with_body[..], &header_only[..]] {
        let decoded: ShareControlHeader = decode(bytes).expect("VRDP Font Map");
        assert!(matches!(
            decoded.share_control_pdu,
            ShareControlPdu::Data(ShareDataHeader {
                share_data_pdu: ShareDataPdu::FontMap(_),
                ..
            })
        ));
    }
}

/// The under-declaration carve-out stays limited to the Font Map.
#[test]
fn other_under_declared_data_pdus_are_refused() {
    let mut shutdown_denied = data_pdu(0x25);
    shutdown_denied[0] = 17;
    assert!(decode::<ShareControlHeader>(&shutdown_denied).is_err());

    for pdu_type2 in [0x02, 0x1B] {
        for total_length in 1u16..18 {
            let mut bytes = data_pdu(pdu_type2);
            bytes[..2].copy_from_slice(&total_length.to_le_bytes());
            assert!(
                decode::<ShareControlHeader>(&bytes).is_err(),
                "{pdu_type2:#04x}/{total_length}"
            );
        }
    }
}

/// Upstream 629a8024: a server user-data block IronRDP does not model is
/// skipped instead of failing the GCC Conference Create Response.
#[test]
fn unknown_server_gcc_block_is_skipped() {
    let blocks = ServerGccBlocks {
        core: ServerCoreData {
            version: ironrdp_pdu::gcc::RdpVersion::V5_PLUS,
            optional_data: ServerCoreOptionalData::default(),
        },
        network: ServerNetworkData {
            channel_ids: vec![1004],
            io_channel: 1003,
        },
        security: ServerSecurityData::no_security(),
        message_channel: None,
        multi_transport_channel: None,
    };
    let mut bytes = encode_vec(&blocks).unwrap();
    bytes.extend_from_slice(&[0xFF, 0xC0, 0x08, 0x00, 0x01, 0x02, 0x03, 0x04]);

    let decoded: ServerGccBlocks = decode(&bytes).expect("unknown block is skipped");
    assert_eq!(decoded, blocks);
}

/// Upstream d2bb7376: ERRINFO_SERVER_SHUTDOWN / ERRINFO_SERVER_REBOOT decode, so a
/// server going down reports why instead of failing with a decode error.
#[test]
fn server_shutdown_and_reboot_error_info_decode() {
    for (code, expected) in [
        (0x19u8, ProtocolIndependentCode::ServerShutdown),
        (0x1A, ProtocolIndependentCode::ServerReboot),
    ] {
        let decoded: ServerSetErrorInfoPdu = decode(&[code, 0x00, 0x00, 0x00]).unwrap();
        assert_eq!(
            decoded,
            ServerSetErrorInfoPdu(ErrorInfo::ProtocolIndependentCode(expected))
        );
    }
}

/// Upstream d0948faa: the auto-reconnect random is credential material and
/// must not reach logs through `Debug`.
#[test]
fn server_auto_reconnect_random_is_redacted() {
    let cookie = ServerAutoReconnect {
        logon_id: 42,
        random_bits: [0xAB; 16],
    };
    let rendered = format!("{cookie:?}");
    assert!(!rendered.contains("171"), "leaked the random: {rendered}");
    assert!(rendered.contains("42"));
}

/// A Server License Request whose proprietary certificate carries `modulus`
/// (little-endian, followed by its 8 zero padding bytes).
fn license_request_with_modulus(modulus: &[u8]) -> ServerLicenseRequest {
    ServerLicenseRequest {
        license_header: LicenseHeader {
            security_header: BasicSecurityHeader {
                flags: BasicSecurityHeaderFlags::LICENSE_PKT,
            },
            preamble_message_type: PreambleType::LicenseRequest,
            preamble_flags: PreambleFlags::empty(),
            preamble_version: PreambleVersion::V3,
            preamble_message_size: 0,
        },
        server_random: vec![0x44; 32],
        product_info: ProductInfo {
            version: 0x60000,
            company_name: "Microsoft Corporation".to_owned(),
            product_id: "A02".to_owned(),
        },
        server_certificate: Some(ServerCertificate {
            issued_permanently: true,
            certificate: CertificateType::Proprietary(ProprietaryCertificate {
                public_key: RsaPublicKey {
                    public_exponent: 0x0001_0001,
                    modulus: [modulus, &[0; 8]].concat(),
                },
                signature: vec![0; 72],
            }),
        }),
        scope_list: Vec::new(),
    }
}

/// The 512-bit proprietary-certificate modulus of MS-RDPBCGR 4.1.4,
/// little-endian, without its padding.
const SPEC_EXAMPLE_MODULUS: [u8; 64] = [
    0xcb, 0x81, 0xfe, 0xba, 0x6d, 0x61, 0xc3, 0x55, 0x05, 0xd5, 0x5f, 0x2e, 0x87, 0xf8, 0x71, 0x94,
    0xd6, 0xf1, 0xa5, 0xcb, 0xf1, 0x5f, 0x0c, 0x3d, 0xf8, 0x70, 0x02, 0x96, 0xc4, 0xfb, 0x9b, 0xc8,
    0x3c, 0x2d, 0x55, 0xae, 0xe8, 0xff, 0x32, 0x75, 0xea, 0x68, 0x79, 0xe5, 0xa2, 0x01, 0xfd, 0x31,
    0xa0, 0xb1, 0x1f, 0x55, 0xa6, 0x1f, 0xc1, 0xf6, 0xd1, 0x83, 0x88, 0x63, 0x26, 0x56, 0x12, 0xbc,
];

/// Upstream c3386173 (IronRDP#2225, #4923): a hostile server's all-zero (or
/// sub-512-bit) licensing modulus is refused with an error instead of making
/// the premaster-secret encryption panic.
#[test]
fn licensing_rejects_moduli_below_512_bits() {
    let cases: [(&[u8], bool); 3] = [
        (&[0; 64], false),
        (&[0xff; 32], false),
        (&SPEC_EXAMPLE_MODULUS, true),
    ];
    for (modulus, accepted) in cases {
        let request = license_request_with_modulus(modulus);
        let new_license = ClientNewLicenseRequest::from_server_license_request(
            &request,
            &[0x11; 32],
            &[0x22; 48],
            "user",
            "machine",
        );
        assert_eq!(
            new_license.is_ok(),
            accepted,
            "new license, {} bytes",
            modulus.len()
        );
        let info = ClientLicenseInfo::from_server_license_request(
            &request,
            &[0x11; 32],
            &[0x22; 48],
            [0; 4],
            vec![0x33; 16],
        );
        assert_eq!(
            info.is_ok(),
            accepted,
            "license info, {} bytes",
            modulus.len()
        );
    }
}

/// Upstream 5c4dcfa7 (IronRDP#2344, #4923): licensing secrets, the client's
/// user and machine names and the certificate material print as their length
/// only, so a debug/trace log of the license exchange can be shared.
#[test]
fn licensing_secrets_are_withheld_from_debug() {
    let request = license_request_with_modulus(&SPEC_EXAMPLE_MODULUS);
    let rendered = format!("{request:?}");
    assert!(rendered.contains("<32 bytes withheld>"), "{rendered}");
    assert!(rendered.contains("<72 bytes withheld>"), "{rendered}");
    assert!(
        !rendered.contains("68,"),
        "leaked the server random: {rendered}"
    );
    assert!(rendered.contains("Microsoft Corporation"));

    let (new_license, encryption) = ClientNewLicenseRequest::from_server_license_request(
        &request,
        &[0x11; 32],
        &[0x22; 48],
        "alice",
        "workstation",
    )
    .unwrap();
    let rendered = format!("{new_license:?}");
    assert!(
        !rendered.contains("alice"),
        "leaked the user name: {rendered}"
    );
    assert!(
        !rendered.contains("workstation"),
        "leaked the machine name: {rendered}"
    );
    assert!(
        !rendered.contains("17,"),
        "leaked the client random: {rendered}"
    );
    let rendered = format!("{encryption:?}");
    assert!(rendered.contains("withheld"), "{rendered}");
    assert!(
        !rendered.contains("34,"),
        "leaked the premaster secret: {rendered}"
    );
}

/// A slow-path `New` pointer update (32 bpp, 2x1) in a Data PDU declaring
/// `total_length`, followed by `trailing` extra bytes.
fn pointer_pdu_declaring(total_length: u16, trailing: &[u8]) -> Vec<u8> {
    let pointer = PointerAttribute {
        xor_bpp: 32,
        color_pointer: ColorPointerAttribute {
            cache_index: 0,
            hot_spot: Point16 { x: 1, y: 0 },
            width: 2,
            height: 1,
            xor_mask: &[0x10, 0x20, 0x30, 0xFF, 0x40, 0x50, 0x60, 0xFF],
            and_mask: &[0x00, 0x00],
        },
    };
    let mut bytes = data_pdu(0x1B).to_vec();
    bytes[..2].copy_from_slice(&total_length.to_le_bytes());
    bytes[6..10].copy_from_slice(&[0x01, 0x00, 0x00, 0x00]);
    bytes.extend_from_slice(&[0x08, 0x00, 0x00, 0x00]); // TS_PTRMSGTYPE_POINTER + pad2Octets
    bytes.extend(encode_vec(&pointer).unwrap());
    bytes.extend_from_slice(trailing);
    bytes
}

/// Upstream 6cdd9cc2 (IronRDP#1536, #5809): VirtualBox VRDP declares a complete
/// slow-path pointer shape update as 24 bytes. It decodes when the shape
/// consumes the whole payload (plus at most the optional pad byte).
#[test]
fn vrdp_under_declared_pointer_shape_decodes() {
    let declared = u16::try_from(VRDP_POINTER_DECLARED_LENGTH).unwrap();
    assert_eq!(declared, 24);
    for trailing in [&[][..], &[0x00][..]] {
        let decoded: ShareControlHeader =
            decode(&pointer_pdu_declaring(declared, trailing)).expect("VRDP pointer shape");
        let ShareControlPdu::Data(ShareDataHeader {
            share_data_pdu: ShareDataPdu::Pointer(data),
            ..
        }) = decoded.share_control_pdu
        else {
            panic!("expected a Pointer Share Data PDU");
        };
        let mut cursor = ReadCursor::new(&data);
        let pointer = decode_slow_path_pointer(&mut cursor).expect("complete pointer");
        assert!(matches!(pointer, PointerUpdateData::New(attr) if attr.color_pointer.width == 2));
    }
}

/// The pointer carve-out needs exactly 24 and a complete shape: more than one
/// trailing byte, or any other under-declared length, is still refused.
#[test]
fn other_under_declared_pointer_pdus_are_refused() {
    let declared = u16::try_from(VRDP_POINTER_DECLARED_LENGTH).unwrap();
    assert!(decode::<ShareControlHeader>(&pointer_pdu_declaring(declared, &[0, 0])).is_err());
    for total_length in [18u16, 23, 25] {
        assert!(
            decode::<ShareControlHeader>(&pointer_pdu_declaring(total_length, &[])).is_err(),
            "{total_length}"
        );
    }
}

/// Upstream 8fa6bdea (IronRDP#2495, #5809): FreeRDP-based servers such as
/// gnome-remote-desktop send the Server Redirection PDU with PDU version 1;
/// every other Share Control PDU still needs version 1.
#[test]
fn server_redirection_with_pdu_version_one_decodes() {
    let redirection = ServerRedirectionPdu {
        session_id: 7,
        target_net_address: Some("192.0.2.10".to_string()),
        ..ServerRedirectionPdu::default()
    };
    let mut bytes = encode_vec(&ShareControlHeader {
        share_control_pdu: ShareControlPdu::ServerRedirect(redirection.clone()),
        pdu_source: 1002,
        share_id: 0,
    })
    .unwrap();
    assert_eq!(bytes[2], 0x0A, "IronRDP still sends version 0");
    bytes[2] = 0x1A;
    let decoded: ShareControlHeader = decode(&bytes).expect("version 1 redirection");
    let ShareControlPdu::ServerRedirect(decoded) = decoded.share_control_pdu else {
        panic!("expected a Server Redirection PDU");
    };
    assert_eq!(decoded.session_id, redirection.session_id);
    assert_eq!(decoded.target_net_address, redirection.target_net_address);

    let mut deactivate_all = encode_vec(&ShareControlHeader {
        share_control_pdu: ShareControlPdu::ServerDeactivateAll(ServerDeactivateAll),
        pdu_source: 1002,
        share_id: 0x0001_0000,
    })
    .unwrap();
    assert_eq!(deactivate_all[2], 0x16);
    deactivate_all[2] = 0x06;
    assert!(decode::<ShareControlHeader>(&deactivate_all).is_err());
}

/// Upstream 0da9d48e (IronRDP#2570, #6869): FreeRDP-based servers send a Window
/// List capability set with wndSupportLevel 3 (`TS_WINDOW_LEVEL_SUPPORTED |
/// TS_WINDOW_LEVEL_SUPPORTED_EX`). It must decode as the extended level instead
/// of failing the capability exchange in the server's Demand Active PDU; any
/// other unknown level is still refused.
#[test]
fn freerdp_combined_window_support_level_decodes() {
    // capabilitySetType 0x0018 (Window List), lengthCapability 11, then
    // wndSupportLevel (u32), numIconCaches (u8), numIconCacheEntries (u16).
    let capability = |level: u8| [0x18, 0x00, 0x0B, 0x00, level, 0, 0, 0, 0x03, 0x0C, 0x00];

    let decoded: CapabilitySet = decode(capability(3).as_slice()).expect("level 3 decodes");
    let CapabilitySet::WindowList(window_list) = decoded else {
        panic!("expected a Window List capability set");
    };
    assert_eq!(window_list.support_level, WindowSupportLevel::SupportedEx);

    assert!(decode::<CapabilitySet>(capability(4).as_slice()).is_err());
}
