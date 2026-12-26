//! DNS lookup using `hickory-resolver`.

use crate::util::quote_name::quote_name;
use std::net::{IpAddr, SocketAddr};
use std::time::Instant;

use hickory_resolver::config::{NameServerConfig, ResolverConfig, ResolverOpts};
use hickory_resolver::net::runtime::TokioRuntimeProvider;
use hickory_resolver::net::{DnsError, NetError};
use hickory_resolver::proto::op::ResponseCode;
use hickory_resolver::proto::rr::{Name, RecordType};
use hickory_resolver::TokioResolver;

use super::error::NetworkError;
use super::types::{DnsRecord, DnsRecordType, DnsResult};

/// Look up DNS records for `hostname`.
///
/// A PTR lookup of an IP address asks its reverse name (`in-addr.arpa` /
/// `ip6.arpa`, #9343) and reports that name in [`DnsResult::query_name`].
///
/// * `record_type` – The record type to query.
/// * `server` – Optional custom nameserver: an IP (e.g. `"8.8.8.8"`, queried on
///   port 53) or an `ip:port` / `[ipv6]:port` socket address (e.g.
///   `"127.0.0.1:5353"`) for a resolver on a non-standard port. Pass `None` to
///   use the system resolver.
pub async fn dns_lookup(
    hostname: &str,
    record_type: DnsRecordType,
    server: Option<&str>,
) -> Result<DnsResult, NetworkError> {
    let resolver = build_resolver(server)?;
    let rtype = to_hickory_type(&record_type);
    let query_name = reverse_query_name(hostname, &record_type);
    let asked = query_name.as_deref().unwrap_or(hostname);

    let started = Instant::now();
    let lookup = match resolver.lookup(asked, rtype).await {
        Ok(lookup) => lookup,
        Err(e) => {
            return match lookup_failure(&e) {
                // The name exists but has no record of this type (#8815):
                // an empty answer, not a failure.
                LookupFailure::NoData => Ok(DnsResult {
                    records: Vec::new(),
                    query_ms: started.elapsed().as_millis() as u64,
                    query_name,
                }),
                failure => Err(failure.into_error(asked, &e)),
            };
        }
    };

    let query_ms = started.elapsed().as_millis() as u64;
    let mut records = Vec::new();

    for record in lookup.answers() {
        if let Some(value) = format_rdata(&record.data) {
            records.push(DnsRecord {
                record_type: record_type_from_hickory(record.record_type()),
                name: record.name.to_utf8(),
                value,
                ttl: record.ttl,
            });
        }
    }

    Ok(DnsResult {
        records,
        query_ms,
        query_name,
    })
}

/// Best-effort reverse-DNS (PTR) lookup for an IP address.
///
/// Returns the first resolved hostname (with the trailing root dot trimmed), or
/// `None` if the address has no PTR record or the system resolver is
/// unavailable. Never errors — reverse resolution is advisory (e.g. the NAME
/// column of the ping sweep), so a failure simply means "no name".
pub async fn reverse_lookup(ip: std::net::IpAddr) -> Option<String> {
    use hickory_resolver::proto::rr::RData;
    let resolver = build_resolver(None).ok()?;
    let lookup = resolver.reverse_lookup(ip).await.ok()?;
    lookup.answers().iter().find_map(|record| {
        if let RData::PTR(name) = &record.data {
            let s = name.to_utf8();
            Some(s.strip_suffix('.').unwrap_or(&s).to_string())
        } else {
            None
        }
    })
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/// The reverse name a PTR lookup of an IP address asks (#9343): `8.8.8.8` →
/// `8.8.8.8.in-addr.arpa.`, an IPv6 address → its nibble `ip6.arpa.` name.
///
/// `None` when the name is asked as typed: any other record type, or an input
/// that is not an IP literal (a hostname, or an already-reverse `arpa` name).
/// The name comes from hickory's `Name::from(IpAddr)`, the same conversion its
/// resolver's `reverse_lookup` (used by [`reverse_lookup`]) asks.
fn reverse_query_name(input: &str, record_type: &DnsRecordType) -> Option<String> {
    if *record_type != DnsRecordType::Ptr {
        return None;
    }
    let ip = input.trim().parse::<IpAddr>().ok()?;
    Some(Name::from(ip).to_ascii())
}

/// What a failed hickory lookup means (#8815). hickory 0.26 reports both
/// "the name does not exist" and "the name has no record of this type" as a
/// `NoRecordsFound` error; only the response code tells them apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LookupFailure {
    /// NXDOMAIN: the name does not exist.
    NxDomain,
    /// NOERROR with no answer (NODATA): the name exists, but has no record
    /// of the queried type.
    NoData,
    /// The DNS server did not answer in time.
    Timeout,
    /// No DNS server could be reached (none configured, or the connection was
    /// refused or reset).
    NoServer,
    /// Anything else: a server error code (SERVFAIL, REFUSED, …), a malformed
    /// response, a protocol error.
    Other,
}

impl LookupFailure {
    /// The [`NetworkError`] a failure (other than NODATA) reports.
    fn into_error(self, host: &str, e: &NetError) -> NetworkError {
        let host = host.to_string();
        let reason = e.to_string();
        match self {
            Self::NxDomain => NetworkError::DnsResolution { host, reason },
            Self::Timeout => NetworkError::Timeout(format!(
                "DNS server did not answer for {}",
                quote_name(&host)
            )),
            Self::NoServer => {
                NetworkError::HostUnreachable(format!("no DNS server could be reached: {reason}"))
            }
            Self::NoData | Self::Other => NetworkError::DnsQuery { host, reason },
        }
    }
}

/// Classify a hickory lookup error into a [`LookupFailure`].
fn lookup_failure(e: &NetError) -> LookupFailure {
    use std::io::ErrorKind;
    match e {
        NetError::Dns(DnsError::NoRecordsFound(no_records)) => match no_records.response_code {
            ResponseCode::NXDomain => LookupFailure::NxDomain,
            ResponseCode::NoError => LookupFailure::NoData,
            _ => LookupFailure::Other,
        },
        NetError::Timeout => LookupFailure::Timeout,
        NetError::NoConnections => LookupFailure::NoServer,
        NetError::Io(io) => match io.kind() {
            ErrorKind::TimedOut => LookupFailure::Timeout,
            ErrorKind::ConnectionRefused
            | ErrorKind::ConnectionReset
            | ErrorKind::ConnectionAborted
            | ErrorKind::NotConnected
            | ErrorKind::NetworkUnreachable
            | ErrorKind::HostUnreachable
            | ErrorKind::AddrNotAvailable => LookupFailure::NoServer,
            _ => LookupFailure::Other,
        },
        _ => LookupFailure::Other,
    }
}

fn build_resolver(server: Option<&str>) -> Result<TokioResolver, NetworkError> {
    if let Some(server_str) = server {
        let addr = parse_server(server_str)?;
        let mut name_server = NameServerConfig::udp(addr.ip());
        for conn in &mut name_server.connections {
            conn.port = addr.port();
        }

        let config = ResolverConfig::from_parts(None, vec![], vec![name_server]);
        TokioResolver::builder_with_config(config, TokioRuntimeProvider::default())
            .with_options(ResolverOpts::default())
            .build()
            .map_err(|e| NetworkError::Platform(e.to_string()))
    } else {
        TokioResolver::builder_tokio()
            .map_err(|e| NetworkError::Platform(e.to_string()))?
            .build()
            .map_err(|e| NetworkError::Platform(e.to_string()))
    }
}

/// Default DNS port, used when the custom server is given as a bare IP.
const DNS_PORT: u16 = 53;

/// Parse a custom nameserver: a bare IP (port 53) or an `ip:port` /
/// `[ipv6]:port` socket address.
fn parse_server(server: &str) -> Result<SocketAddr, NetworkError> {
    let trimmed = server.trim();
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return Ok(SocketAddr::new(ip, DNS_PORT));
    }
    trimmed.parse::<SocketAddr>().map_err(|_| {
        NetworkError::InvalidParameter(format!(
            "invalid DNS server: {server} (expected an IP or ip:port)",
            server = quote_name(&server)
        ))
    })
}

fn to_hickory_type(rt: &DnsRecordType) -> RecordType {
    match rt {
        DnsRecordType::A => RecordType::A,
        DnsRecordType::Aaaa => RecordType::AAAA,
        DnsRecordType::Mx => RecordType::MX,
        DnsRecordType::Cname => RecordType::CNAME,
        DnsRecordType::Ns => RecordType::NS,
        DnsRecordType::Txt => RecordType::TXT,
        DnsRecordType::Srv => RecordType::SRV,
        DnsRecordType::Soa => RecordType::SOA,
        DnsRecordType::Ptr => RecordType::PTR,
        DnsRecordType::Any => RecordType::ANY,
    }
}

fn record_type_from_hickory(rt: RecordType) -> DnsRecordType {
    match rt {
        RecordType::A => DnsRecordType::A,
        RecordType::AAAA => DnsRecordType::Aaaa,
        RecordType::MX => DnsRecordType::Mx,
        RecordType::CNAME => DnsRecordType::Cname,
        RecordType::NS => DnsRecordType::Ns,
        RecordType::TXT => DnsRecordType::Txt,
        RecordType::SRV => DnsRecordType::Srv,
        RecordType::SOA => DnsRecordType::Soa,
        RecordType::PTR => DnsRecordType::Ptr,
        _ => DnsRecordType::Any,
    }
}

fn format_rdata(data: &hickory_resolver::proto::rr::RData) -> Option<String> {
    use hickory_resolver::proto::rr::RData;
    Some(match data {
        RData::A(ip) => ip.to_string(),
        RData::AAAA(ip) => ip.to_string(),
        RData::CNAME(name) => name.to_utf8(),
        RData::NS(name) => name.to_utf8(),
        RData::PTR(name) => name.to_utf8(),
        RData::MX(mx) => format!("{} {}", mx.preference, mx.exchange.to_utf8()),
        RData::TXT(txt) => txt
            .txt_data
            .iter()
            .map(|b| String::from_utf8_lossy(b).into_owned())
            .collect::<Vec<_>>()
            .join(" "),
        RData::SRV(srv) => format!(
            "{} {} {} {}",
            srv.priority,
            srv.weight,
            srv.port,
            srv.target.to_utf8()
        ),
        RData::SOA(soa) => format!(
            "{} {} {} {} {} {} {}",
            soa.mname.to_utf8(),
            soa.rname.to_utf8(),
            soa.serial,
            soa.refresh,
            soa.retry,
            soa.expire,
            soa.minimum
        ),
        other => return Some(format!("{other:?}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dns_record_type_roundtrip() {
        let types = [
            DnsRecordType::A,
            DnsRecordType::Aaaa,
            DnsRecordType::Mx,
            DnsRecordType::Cname,
            DnsRecordType::Ns,
            DnsRecordType::Txt,
        ];
        for rt in &types {
            let hickory = to_hickory_type(rt);
            let back = record_type_from_hickory(hickory);
            assert_eq!(*rt, back, "roundtrip failed for {rt:?}");
        }
    }

    #[test]
    fn lookup_invalid_server_ip() {
        let result = build_resolver(Some("not-an-ip"));
        assert!(result.is_err());
        assert!(matches!(result, Err(NetworkError::InvalidParameter(_))));
    }

    #[test]
    fn parse_server_accepts_bare_ip_and_socket_addr() {
        assert_eq!(
            parse_server("8.8.8.8").unwrap(),
            "8.8.8.8:53".parse::<SocketAddr>().unwrap()
        );
        assert_eq!(
            parse_server(" ::1 ").unwrap(),
            "[::1]:53".parse::<SocketAddr>().unwrap()
        );
        assert_eq!(
            parse_server("127.0.0.1:5353").unwrap(),
            "127.0.0.1:5353".parse::<SocketAddr>().unwrap()
        );
        assert_eq!(
            parse_server("[::1]:5353").unwrap(),
            "[::1]:5353".parse::<SocketAddr>().unwrap()
        );
        for bad in ["", "dns.example", "1.2.3.4:", "1.2.3.4:99999", "::1:53x"] {
            assert!(
                matches!(parse_server(bad), Err(NetworkError::InvalidParameter(_))),
                "{bad:?} must be rejected"
            );
        }
    }

    /// In-process stub DNS server (MT-NET-15, #3692): a UDP responder on a free
    /// loopback port serving fixed MX/CNAME/NS/TXT records for one zone, so the
    /// real `dns_lookup` path (hickory resolver → wire → parse → format) is
    /// graded deterministically, with no network and no privileged port.
    mod stub {
        use hickory_resolver::proto::op::{Message, MessageType, ResponseCode};
        use hickory_resolver::proto::rr::rdata::{CNAME, MX, NS, PTR, TXT};
        use hickory_resolver::proto::rr::{Name, RData, Record, RecordType};
        use tokio::net::UdpSocket;

        pub const ZONE: &str = "stub.termihub.test.";
        pub const TTL: u32 = 300;
        /// Names under this label do not exist: the stub answers NXDOMAIN.
        pub const MISSING: &str = "missing.stub.termihub.test.";
        /// The PTR target the stub serves for [`PTR_V4`] and [`PTR_V6`] (#9343).
        pub const PTR_HOST: &str = "host.stub.termihub.test.";
        /// Reverse name of `192.0.2.7`, which has a PTR record in the stub.
        pub const PTR_V4: &str = "7.2.0.192.in-addr.arpa.";
        /// Reverse name of `2001:db8::7`, which has a PTR record in the stub.
        pub const PTR_V6: &str =
            "7.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa.";

        fn name(s: &str) -> Name {
            Name::from_ascii(s).expect("valid stub name")
        }

        /// The fixed answers for `(qname, qtype)`; empty → an empty NOERROR
        /// answer (NODATA). Names under [`MISSING`] get NXDOMAIN instead.
        fn answers(qname: &Name, qtype: RecordType) -> Vec<Record> {
            let zone = name(ZONE);
            let alias = name(&format!("www.{ZONE}"));
            let rdata: Vec<(Name, RData)> = match qtype {
                RecordType::MX if *qname == zone => vec![
                    (
                        zone.clone(),
                        RData::MX(MX::new(10, name(&format!("mx1.{ZONE}")))),
                    ),
                    (
                        zone.clone(),
                        RData::MX(MX::new(20, name(&format!("mx2.{ZONE}")))),
                    ),
                ],
                RecordType::NS if *qname == zone => vec![
                    (zone.clone(), RData::NS(NS(name(&format!("ns1.{ZONE}"))))),
                    (zone.clone(), RData::NS(NS(name(&format!("ns2.{ZONE}"))))),
                ],
                RecordType::TXT if *qname == zone => vec![(
                    zone.clone(),
                    RData::TXT(TXT::new(vec!["v=spf1 -all".to_string()])),
                )],
                RecordType::PTR if *qname == name(PTR_V4) || *qname == name(PTR_V6) => {
                    vec![(qname.clone(), RData::PTR(PTR(name(PTR_HOST))))]
                }
                RecordType::CNAME if *qname == alias => vec![(
                    alias.clone(),
                    RData::CNAME(CNAME(name(&format!("target.{ZONE}")))),
                )],
                _ => vec![],
            };
            rdata
                .into_iter()
                .map(|(n, d)| Record::from_rdata(n, TTL, d))
                .collect()
        }

        /// Bind the stub on `127.0.0.1:0` and serve until the test's runtime
        /// drops. Returns the bound address (`ip:port`) for `dns_lookup`.
        pub async fn spawn() -> std::net::SocketAddr {
            let socket = UdpSocket::bind("127.0.0.1:0").await.expect("bind stub");
            let addr = socket.local_addr().expect("stub addr");
            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                loop {
                    let Ok((len, peer)) = socket.recv_from(&mut buf).await else {
                        return;
                    };
                    let Ok(query) = Message::from_vec(&buf[..len]) else {
                        continue;
                    };
                    let mut reply = Message::response(query.metadata.id, query.metadata.op_code);
                    reply.metadata.message_type = MessageType::Response;
                    reply.metadata.authoritative = true;
                    reply.metadata.recursion_desired = query.metadata.recursion_desired;
                    reply.metadata.recursion_available = true;
                    reply.metadata.response_code = ResponseCode::NoError;
                    for q in &query.queries {
                        reply.add_query(q.clone());
                        if name(MISSING).zone_of(&q.name) {
                            reply.metadata.response_code = ResponseCode::NXDomain;
                        } else {
                            reply.add_answers(answers(&q.name, q.query_type));
                        }
                    }
                    if let Ok(bytes) = reply.to_vec() {
                        let _ = socket.send_to(&bytes, peer).await;
                    }
                }
            });
            addr
        }
    }

    async fn stub_lookup(host: &str, rt: DnsRecordType) -> DnsResult {
        let addr = stub::spawn().await;
        dns_lookup(host, rt.clone(), Some(&addr.to_string()))
            .await
            .unwrap_or_else(|e| panic!("{rt:?} lookup of {host} via stub {addr}: {e}"))
    }

    fn values(result: &DnsResult, rt: DnsRecordType) -> Vec<String> {
        let mut v: Vec<String> = result
            .records
            .iter()
            .inspect(|r| {
                assert_eq!(r.record_type, rt, "record type: {r:?}");
                assert_eq!(r.ttl, stub::TTL, "ttl: {r:?}");
            })
            .map(|r| r.value.clone())
            .collect();
        v.sort();
        v
    }

    #[tokio::test]
    async fn stub_server_mx_records() {
        let result = stub_lookup(stub::ZONE, DnsRecordType::Mx).await;
        assert_eq!(
            values(&result, DnsRecordType::Mx),
            vec![
                "10 mx1.stub.termihub.test.".to_string(),
                "20 mx2.stub.termihub.test.".to_string()
            ]
        );
        assert!(result.records.iter().all(|r| r.name == stub::ZONE));
    }

    #[tokio::test]
    async fn stub_server_cname_record() {
        let alias = format!("www.{}", stub::ZONE);
        let result = stub_lookup(&alias, DnsRecordType::Cname).await;
        assert_eq!(
            values(&result, DnsRecordType::Cname),
            vec!["target.stub.termihub.test.".to_string()]
        );
        assert_eq!(result.records[0].name, alias);
    }

    #[tokio::test]
    async fn stub_server_ns_records() {
        let result = stub_lookup(stub::ZONE, DnsRecordType::Ns).await;
        assert_eq!(
            values(&result, DnsRecordType::Ns),
            vec![
                "ns1.stub.termihub.test.".to_string(),
                "ns2.stub.termihub.test.".to_string()
            ]
        );
    }

    #[tokio::test]
    async fn stub_server_txt_record() {
        let result = stub_lookup(stub::ZONE, DnsRecordType::Txt).await;
        assert_eq!(
            values(&result, DnsRecordType::Txt),
            vec!["v=spf1 -all".to_string()]
        );
    }

    // ── NXDOMAIN / NODATA / timeout classification (#8815) ──────────────────

    fn no_records(code: ResponseCode) -> NetError {
        use hickory_resolver::net::NoRecords;
        use hickory_resolver::proto::op::Query;
        use hickory_resolver::proto::rr::Name;
        let query = Query::query(Name::from_ascii("example.com.").unwrap(), RecordType::AAAA);
        NoRecords::new(query, code).into()
    }

    #[test]
    fn nxdomain_is_name_not_found() {
        let e = no_records(ResponseCode::NXDomain);
        assert_eq!(lookup_failure(&e), LookupFailure::NxDomain);
        let err = lookup_failure(&e).into_error("example.com", &e);
        assert!(matches!(err, NetworkError::DnsResolution { .. }), "{err:?}");
        assert_eq!(err.code(), Some("dns"));
    }

    #[test]
    fn noerror_without_answer_is_nodata() {
        assert_eq!(
            lookup_failure(&no_records(ResponseCode::NoError)),
            LookupFailure::NoData
        );
    }

    #[test]
    fn other_negative_response_codes_are_not_name_not_found() {
        for code in [ResponseCode::ServFail, ResponseCode::Refused] {
            let e = no_records(code);
            assert_eq!(lookup_failure(&e), LookupFailure::Other, "{code:?}");
            let err = lookup_failure(&e).into_error("example.com", &e);
            assert!(matches!(err, NetworkError::DnsQuery { .. }), "{err:?}");
            assert_eq!(err.code(), None);
        }
        let e = NetError::from(DnsError::ResponseCode(ResponseCode::ServFail));
        assert_eq!(lookup_failure(&e), LookupFailure::Other);
    }

    #[test]
    fn timeouts_are_timeouts() {
        let io = NetError::from(std::io::Error::from(std::io::ErrorKind::TimedOut));
        for e in [NetError::Timeout, io] {
            assert_eq!(lookup_failure(&e), LookupFailure::Timeout, "{e:?}");
            let err = lookup_failure(&e).into_error("example.com", &e);
            assert_eq!(err.code(), Some("timeout"), "{err:?}");
        }
    }

    #[test]
    fn unreachable_servers_are_no_server() {
        let refused = NetError::from(std::io::Error::from(std::io::ErrorKind::ConnectionRefused));
        for e in [NetError::NoConnections, refused] {
            assert_eq!(lookup_failure(&e), LookupFailure::NoServer, "{e:?}");
            let err = lookup_failure(&e).into_error("example.com", &e);
            assert_eq!(err.code(), Some("unreachable"), "{err:?}");
        }
    }

    #[test]
    fn anything_else_is_other() {
        assert_eq!(
            lookup_failure(&NetError::Msg("boom".into())),
            LookupFailure::Other
        );
    }

    #[tokio::test]
    async fn stub_server_nodata_is_an_empty_answer() {
        // The zone exists but has no AAAA record: NOERROR with no answer.
        let result = stub_lookup(stub::ZONE, DnsRecordType::Aaaa).await;
        assert!(result.records.is_empty(), "{result:?}");
    }

    // ── PTR on an IP address asks the reverse name (#9343) ──────────────────

    #[test]
    fn ptr_on_ipv4_queries_in_addr_arpa() {
        assert_eq!(
            reverse_query_name("8.8.8.8", &DnsRecordType::Ptr).as_deref(),
            Some("8.8.8.8.in-addr.arpa.")
        );
        assert_eq!(
            reverse_query_name(" 192.0.2.7 ", &DnsRecordType::Ptr).as_deref(),
            Some(stub::PTR_V4)
        );
    }

    #[test]
    fn ptr_on_ipv6_queries_ip6_arpa() {
        assert_eq!(
            reverse_query_name("2001:db8::7", &DnsRecordType::Ptr).as_deref(),
            Some(stub::PTR_V6)
        );
    }

    #[test]
    fn ptr_on_a_name_queries_it_unchanged() {
        for input in ["8.8.8.8.in-addr.arpa", stub::PTR_V4, "example.com", "host"] {
            assert_eq!(
                reverse_query_name(input, &DnsRecordType::Ptr),
                None,
                "{input:?}"
            );
        }
    }

    #[test]
    fn other_types_on_an_ip_query_it_unchanged() {
        for rt in [DnsRecordType::A, DnsRecordType::Aaaa, DnsRecordType::Any] {
            assert_eq!(reverse_query_name("8.8.8.8", &rt), None, "{rt:?}");
        }
    }

    #[tokio::test]
    async fn stub_server_ptr_on_ipv4_answers_the_name() {
        let result = stub_lookup("192.0.2.7", DnsRecordType::Ptr).await;
        assert_eq!(
            values(&result, DnsRecordType::Ptr),
            vec![stub::PTR_HOST.to_string()]
        );
        assert_eq!(result.records[0].name, stub::PTR_V4);
        assert_eq!(result.query_name.as_deref(), Some(stub::PTR_V4));
    }

    #[tokio::test]
    async fn stub_server_ptr_on_ipv6_answers_the_name() {
        let result = stub_lookup("2001:db8::7", DnsRecordType::Ptr).await;
        assert_eq!(
            values(&result, DnsRecordType::Ptr),
            vec![stub::PTR_HOST.to_string()]
        );
        assert_eq!(result.records[0].name, stub::PTR_V6);
        assert_eq!(result.query_name.as_deref(), Some(stub::PTR_V6));
    }

    #[tokio::test]
    async fn stub_server_ptr_on_an_arpa_name_is_asked_as_typed() {
        let result = stub_lookup(stub::PTR_V4, DnsRecordType::Ptr).await;
        assert_eq!(
            values(&result, DnsRecordType::Ptr),
            vec![stub::PTR_HOST.to_string()]
        );
        assert_eq!(result.query_name, None);
    }

    #[tokio::test]
    async fn stub_server_ptr_on_a_hostname_is_asked_as_typed() {
        // The zone has no PTR record: an empty answer for the name itself.
        let result = stub_lookup(stub::ZONE, DnsRecordType::Ptr).await;
        assert!(result.records.is_empty(), "{result:?}");
        assert_eq!(result.query_name, None);
    }

    #[tokio::test]
    async fn stub_server_nxdomain_is_name_not_found() {
        let addr = stub::spawn().await;
        let host = format!("nope.{}", stub::MISSING);
        let err = dns_lookup(&host, DnsRecordType::A, Some(&addr.to_string()))
            .await
            .expect_err("NXDOMAIN must fail");
        assert!(matches!(err, NetworkError::DnsResolution { .. }), "{err:?}");
    }
}
