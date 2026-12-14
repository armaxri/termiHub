//! Tests for the virtual-channel message caps (#7512): an over-declared message
//! is refused on its first chunk, before the declared size is buffered, and
//! normal-sized traffic still flows.

use ironrdp_dvc::DrdynvcClient;
use ironrdp_rdpsnd::client::{NoopRdpsndBackend, Rdpsnd};
use ironrdp_svc::{StaticChannelSet, StaticVirtualChannel};

use super::{
    bound_static_channels, drdynvc_client, MAX_DRDYNVC_CARRIER_BYTES,
    MAX_STATIC_CHANNEL_MESSAGE_BYTES,
};

const FLAG_FIRST: u32 = 0x0000_0001;
const FLAG_LAST: u32 = 0x0000_0002;

/// One static-channel chunk: `CHANNEL_PDU_HEADER` (declared total length,
/// flags) followed by `data`.
fn chunk(declared_length: usize, flags: u32, data: &[u8]) -> Vec<u8> {
    let length = u32::try_from(declared_length).expect("test length fits u32");
    let mut out = Vec::with_capacity(8 + data.len());
    out.extend_from_slice(&length.to_le_bytes());
    out.extend_from_slice(&flags.to_le_bytes());
    out.extend_from_slice(data);
    out
}

/// A sidecar-shaped set: bounded, holding rdpsnd and the DRDYNVC carrier.
fn bounded_set() -> StaticChannelSet {
    let mut set = StaticChannelSet::new();
    set.insert(Rdpsnd::new(Box::new(NoopRdpsndBackend)));
    bound_static_channels(&mut set);
    // Registered after the bound, as the connector may add channels later.
    set.insert(drdynvc_client());
    set
}

fn rdpsnd(set: &mut StaticChannelSet) -> &mut StaticVirtualChannel {
    set.get_by_type_mut::<Rdpsnd>().expect("rdpsnd registered")
}

fn drdynvc(set: &mut StaticChannelSet) -> &mut StaticVirtualChannel {
    set.get_by_type_mut::<DrdynvcClient>()
        .expect("drdynvc registered")
}

#[test]
fn static_message_declared_over_the_cap_is_refused_on_its_first_chunk() {
    let mut set = bounded_set();
    let first = chunk(MAX_STATIC_CHANNEL_MESSAGE_BYTES + 1, FLAG_FIRST, &[0; 16]);

    assert!(
        rdpsnd(&mut set).process(&first).is_err(),
        "a static message declared over the cap must be refused, not buffered"
    );
}

#[test]
fn static_message_declared_at_the_cap_is_still_reassembled() {
    let mut set = bounded_set();
    let first = chunk(MAX_STATIC_CHANNEL_MESSAGE_BYTES, FLAG_FIRST, &[0; 16]);

    let out = rdpsnd(&mut set)
        .process(&first)
        .expect("a message at the cap is accepted for reassembly");
    assert!(
        out.is_empty(),
        "an incomplete message produces no output yet"
    );
}

#[test]
fn drdynvc_carrier_declared_over_its_cap_is_refused_on_its_first_chunk() {
    let mut set = bounded_set();
    // Over the carrier cap, yet far under the static-set cap: only the
    // DRDYNVC-specific limit refuses it.
    let first = chunk(MAX_DRDYNVC_CARRIER_BYTES + 1, FLAG_FIRST, &[0; 16]);

    assert!(
        drdynvc(&mut set).process(&first).is_err(),
        "a DRDYNVC carrier message declared over its cap must be refused"
    );
}

#[test]
fn drdynvc_carrier_cap_holds_outside_a_bounded_set() {
    let mut channel = StaticVirtualChannel::new(drdynvc_client());
    let first = chunk(MAX_DRDYNVC_CARRIER_BYTES + 1, FLAG_FIRST, &[0; 16]);

    assert!(channel.process(&first).is_err());
}

#[test]
fn drdynvc_capabilities_request_still_flows() {
    let mut set = bounded_set();
    // DYNVC_CAPS_VERSION1: Cmd = Capabilities (0x5), Pad, Version = 1.
    let caps = [0x50, 0x00, 0x01, 0x00];
    let pdu = chunk(caps.len(), FLAG_FIRST | FLAG_LAST, &caps);

    let responses = drdynvc(&mut set)
        .process(&pdu)
        .expect("a normal-sized DRDYNVC message is processed");
    assert_eq!(responses.len(), 1, "the client answers the capabilities");
}
