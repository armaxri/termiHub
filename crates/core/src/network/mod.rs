//! Built-in network diagnostic tools shared between the termiHub desktop and
//! remote agent.
//!
//! All diagnostic logic lives here so both the Tauri desktop backend and the
//! remote agent can call these functions directly. Transport / event-streaming
//! concerns stay in the consumer crates.
//!
//! # Available tools
//!
//! | Module | Tool |
//! |---|---|
//! | [`port_scan`] | TCP connect scanner |
//! | [`ping`] | ICMP ping (with TCP fallback) |
//! | [`ping_sweep`] | Subnet / IP-range ping sweep |
//! | [`dns`] | DNS record lookup |
//! | [`traceroute`] | Hop-by-hop traceroute |
//! | [`wol`] | Wake-on-LAN magic packet |
//! | [`open_ports`] | Local listening ports |
//! | [`address_guard`] | Blocked-address guard for outbound connections (SSRF) |

pub mod address_guard;
pub mod defaults;
pub mod dns;
pub mod error;
pub mod open_ports;
pub mod ping;
pub mod ping_sweep;
pub mod port_scan;
pub mod progress;
pub mod traceroute;
pub mod types;
pub mod wol;

pub use error::NetworkError;
pub use port_scan::{parse_port_spec, parse_target_spec, resolve_targets, MAX_EXPANDED_TARGETS};
pub use types::{
    duration_to_latency_ms, round_latency_for_legacy_client, DnsRecord, DnsRecordType, DnsResult,
    NetworkProgress, OpenPort, OpenPortsListing, OpenPortsPartial, OpenPortsPartialReason,
    ParseDnsRecordTypeError, PingResult, PingStats, PingSweepResult, PingSweepSummary,
    PortScanResult, PortScanSummary, PortState, Protocol, TracerouteHop, WolDevice,
};
