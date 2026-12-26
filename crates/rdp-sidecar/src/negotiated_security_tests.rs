//! Which security the sidecar reports for a connect (#9119): the protocol the
//! server selected in its X.224 Connection Confirm, not the configured mode.
//! In Auto mode a server that selects plain TLS skips CredSSP, so the host's
//! Test must not claim the credentials were checked. Driven through IronRDP's
//! connector state machine with a scripted confirm — no RDP server needed.

use std::net::SocketAddr;

use ironrdp_connector::{ClientConnector, Sequence as _};
use ironrdp_core::WriteBuf;
use ironrdp_pdu::nego::{ConnectionConfirm, ResponseFlags, SecurityProtocol};
use ironrdp_pdu::x224::X224;
use termihub_core::backends::rdp_sidecar::config::RdpConfig;
use termihub_core::connection::NegotiatedSecurity;

use super::{hop_connector_config, negotiated_security, Hop};

/// The security reported after the server answers a connect in `mode` by
/// selecting `selected`.
fn security_for(mode: &str, selected: SecurityProtocol) -> NegotiatedSecurity {
    let cfg = RdpConfig {
        host: "rdp.example".to_string(),
        username: "user".to_string(),
        password: "secret".to_string(),
        security_mode: mode.to_string(),
        ..RdpConfig::default()
    };
    let config = hop_connector_config(&cfg, &Hop::origin(&cfg)).expect("connector config");
    let addr: SocketAddr = "127.0.0.1:50000".parse().unwrap();
    let mut connector = ClientConnector::new(config, addr);
    let mut buf = WriteBuf::new();
    // The X.224 Connection Request.
    connector
        .step_no_input(&mut buf)
        .expect("connection request");
    let confirm = ironrdp_core::encode_vec(&X224(ConnectionConfirm::Response {
        flags: ResponseFlags::empty(),
        protocol: selected,
    }))
    .expect("encode the confirm");
    buf.clear();
    connector
        .step(&confirm, None, &mut buf)
        .expect("the server's selection is accepted");
    connector.mark_security_upgrade_as_done();
    negotiated_security(&connector)
}

#[test]
fn auto_mode_with_a_server_that_selects_tls_reports_tls() {
    assert_eq!(
        security_for("auto", SecurityProtocol::SSL),
        NegotiatedSecurity::Tls
    );
}

#[test]
fn auto_mode_with_a_server_that_selects_credssp_reports_credssp() {
    assert_eq!(
        security_for("auto", SecurityProtocol::HYBRID),
        NegotiatedSecurity::CredSsp
    );
}

#[test]
fn the_explicit_modes_report_their_protocol() {
    assert_eq!(
        security_for("nla", SecurityProtocol::HYBRID),
        NegotiatedSecurity::CredSsp
    );
    assert_eq!(
        security_for("tls", SecurityProtocol::SSL),
        NegotiatedSecurity::Tls
    );
}
