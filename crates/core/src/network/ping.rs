//! Ping implementation: ICMP via `surge-ping` with TCP-connect fallback.
//!
//! On platforms where ICMP raw sockets require elevated privileges, the
//! implementation transparently falls back to measuring a TCP connection
//! to port [`TCP_FALLBACK_PORT`] (80). The caller is informed via the
//! `tcp_fallback` flag on each [`PingResult`].
//!
//! Over the fallback only a completed handshake or a refused connection
//! (the host answered with a reset) counts as a reply; every other connect
//! error — unreachable, timed out, and the rest — is a lost reply (#8814).

use std::future::Future;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::str::FromStr;
use std::time::{Duration, Instant};

use surge_ping::{Client, Config, IcmpPacket, PingIdentifier, PingSequence, ICMP};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;

use super::error::NetworkError;
use super::types::{duration_to_latency_ms, PingResult, PingStats};

/// Send a single ICMP ping (or TCP fallback) to `host`.
///
/// Returns `Ok(PingResult)` regardless of whether the target responded —
/// timeouts are encoded as `timed_out: true`, not as errors.
/// Only returns `Err` for unrecoverable problems (e.g., DNS failure).
pub async fn ping_once(host: &str, seq: u32, timeout_ms: u64) -> Result<PingResult, NetworkError> {
    let ip = resolve_host(host).await?;
    match icmp_ping(ip, seq, timeout_ms).await {
        Ok(result) => Ok(result),
        Err(_) => tcp_ping(ip, seq, timeout_ms).await,
    }
}

/// Send repeated pings to `host`, streaming each result via `on_result`.
///
/// * `count` – Number of pings to send; `None` means infinite.
/// * `interval_ms` – Delay between pings in milliseconds.
/// * `cancel` – Token to stop the session early.
///
/// Returns aggregate [`PingStats`] when the session ends.
pub async fn ping_stream(
    host: &str,
    interval_ms: u64,
    count: Option<u32>,
    on_result: impl Fn(PingResult) + Send + 'static,
    cancel: CancellationToken,
) -> Result<PingStats, NetworkError> {
    let ip = resolve_host(host).await?;

    let mut seq: u32 = 1;
    let mut sent: u32 = 0;
    let mut received: u32 = 0;
    let mut latencies: Vec<f64> = Vec::new();
    // Once ICMP proves unusable (the socket can't be built, or the first echo is
    // silently dropped though the host is reachable over TCP), stick to the TCP
    // fallback for the rest of the session instead of re-probing ICMP each tick.
    let mut use_tcp = false;

    loop {
        if cancel.is_cancelled() {
            break;
        }
        if let Some(max) = count {
            if seq > max {
                break;
            }
        }

        let result = if use_tcp {
            tcp_ping(ip, seq, 2000).await?
        } else {
            match icmp_ping(ip, seq, 2000).await {
                Ok(r) if r.timed_out && seq == 1 => {
                    // ICMP created a socket but the first echo got no reply. This
                    // is the signature of an environment where ICMP is silently
                    // dropped (e.g. sandboxed CI runners) rather than the host
                    // being down. Probe once over TCP: if the host answers (or
                    // refuses) the connection it *is* reachable and ICMP is
                    // blocked, so switch to TCP for the rest of the session; if
                    // TCP also times out the host is genuinely unreachable, so
                    // keep the ICMP timeout and stay on ICMP.
                    let tcp = tcp_ping(ip, seq, 2000).await?;
                    if tcp.timed_out {
                        r
                    } else {
                        use_tcp = true;
                        tcp
                    }
                }
                Ok(r) => r,
                Err(_) => {
                    use_tcp = true;
                    tcp_ping(ip, seq, 2000).await?
                }
            }
        };

        sent += 1;
        if let Some(ms) = result.latency_ms {
            received += 1;
            latencies.push(ms);
        }

        on_result(result);
        seq += 1;

        if cancel.is_cancelled() {
            break;
        }
        if let Some(max) = count {
            if seq > max {
                break;
            }
        }

        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(interval_ms)) => {}
            _ = cancel.cancelled() => break,
        }
    }

    Ok(compute_stats(sent, received, &latencies))
}

// ── Internal helpers ─────────────────────────────────────────────────────────

/// Resolve a hostname or IP string to an [`IpAddr`].
async fn resolve_host(host: &str) -> Result<IpAddr, NetworkError> {
    if let Ok(ip) = IpAddr::from_str(host) {
        return Ok(ip);
    }

    let host = host.to_string();
    tokio::task::spawn_blocking(move || {
        use std::net::ToSocketAddrs;
        let addrs =
            format!("{host}:0")
                .to_socket_addrs()
                .map_err(|e| NetworkError::DnsResolution {
                    host: host.clone(),
                    reason: e.to_string(),
                })?;
        addrs
            .map(|a| a.ip())
            .next()
            .ok_or_else(|| NetworkError::DnsResolution {
                host: host.clone(),
                reason: "no addresses returned".into(),
            })
    })
    .await
    .map_err(|e| NetworkError::Platform(e.to_string()))?
}

/// Attempt an ICMP echo using `surge-ping`.
async fn icmp_ping(ip: IpAddr, seq: u32, timeout_ms: u64) -> Result<PingResult, NetworkError> {
    let icmp_kind = if ip.is_ipv6() { ICMP::V6 } else { ICMP::V4 };
    let config = Config::builder().kind(icmp_kind).build();
    let client = Client::new(&config).map_err(|e| NetworkError::InsufficientPrivileges {
        operation: "ICMP ping".into(),
        reason: e.to_string(),
    })?;

    let mut pinger = client
        .pinger(ip, PingIdentifier(rand::random::<u16>()))
        .await;
    pinger.timeout(Duration::from_millis(timeout_ms));

    let payload = b"termihub";

    match pinger.ping(PingSequence(seq as u16), payload).await {
        Ok((packet, duration)) => Ok(PingResult {
            seq,
            latency_ms: Some(rtt_ms(duration)),
            ttl: reply_ttl(&packet),
            timed_out: false,
            tcp_fallback: false,
        }),
        Err(surge_ping::SurgeError::Timeout { .. }) => Ok(PingResult {
            seq,
            latency_ms: None,
            ttl: None,
            timed_out: true,
            tcp_fallback: false,
        }),
        Err(e) => Err(NetworkError::Platform(e.to_string())),
    }
}

/// The TCP port the ICMP fallback times a connection to.
pub const TCP_FALLBACK_PORT: u16 = 80;

/// What one TCP-connect probe says about the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TcpProbeOutcome {
    /// The handshake completed or the host refused it: the host answered.
    Reachable,
    /// No answer came back: timed out, unreachable, or another connect error.
    Lost,
}

/// Classify the result of a TCP connect attempt.
///
/// Only a completed connect, or `ConnectionRefused` (the host sent a reset),
/// proves the host is there. Host/network unreachable, timeouts, resets
/// from elsewhere and every other error kind come back without the host
/// answering, so they count as a lost reply (#8814).
fn classify_tcp_connect(result: &io::Result<()>) -> TcpProbeOutcome {
    match result {
        Ok(()) => TcpProbeOutcome::Reachable,
        Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => TcpProbeOutcome::Reachable,
        Err(_) => TcpProbeOutcome::Lost,
    }
}

/// TCP-connect fallback: measures the time to establish a TCP connection to
/// port [`TCP_FALLBACK_PORT`]. Used when ICMP raw sockets are unavailable.
async fn tcp_ping(ip: IpAddr, seq: u32, timeout_ms: u64) -> Result<PingResult, NetworkError> {
    let addr = SocketAddr::new(ip, TCP_FALLBACK_PORT);
    tcp_probe(seq, timeout_ms, || async move {
        TcpStream::connect(addr).await.map(|_| ())
    })
    .await
}

/// Time one connect attempt made by `connect` and turn it into a
/// [`PingResult`]. `connect` is the seam the tests use to supply each kind
/// of connect result without a network.
async fn tcp_probe<F, Fut>(
    seq: u32,
    timeout_ms: u64,
    connect: F,
) -> Result<PingResult, NetworkError>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = io::Result<()>>,
{
    let connect_start = Instant::now();
    let result = tokio::time::timeout(Duration::from_millis(timeout_ms), connect()).await;

    let latency_ms = match result {
        Ok(outcome) => match classify_tcp_connect(&outcome) {
            TcpProbeOutcome::Reachable => Some(rtt_ms(connect_start.elapsed())),
            TcpProbeOutcome::Lost => None,
        },
        Err(_) => None,
    };

    Ok(PingResult {
        seq,
        latency_ms,
        // A TCP handshake exposes no IP TTL to user space; report it as unknown
        // rather than inventing a value.
        ttl: None,
        // Any probe without a reply is lost, whether it ran out the clock or
        // failed fast with an unreachable error.
        timed_out: latency_ms.is_none(),
        tcp_fallback: true,
    })
}

/// The IP TTL (IPv4) or hop limit (IPv6) carried by an echo reply, when the
/// socket delivered it.
///
/// IPv4 replies read through a raw socket — or a datagram ICMP socket on
/// macOS — include the IP header, so the TTL is known. Linux datagram ICMP
/// sockets strip it (surge-ping reports `None`), and the kernel always strips
/// the IPv6 header, for which surge-ping reports a hop limit of `0`. Both mean
/// "unknown", so they map to `None` (#4337).
fn reply_ttl(packet: &IcmpPacket) -> Option<u8> {
    match packet {
        IcmpPacket::V4(p) => p.get_ttl(),
        IcmpPacket::V6(p) => Some(p.get_max_hop_limit()).filter(|&hops| hops != 0),
    }
}

/// Round-trip time in fractional milliseconds (microsecond precision), so a
/// 0.2 ms LAN reply reads as 0.2 ms rather than 0 ms (#4542).
fn rtt_ms(duration: Duration) -> f64 {
    duration_to_latency_ms(duration)
}

fn compute_stats(sent: u32, received: u32, latencies: &[f64]) -> PingStats {
    let loss_percent = if sent == 0 {
        0.0
    } else {
        ((sent - received) as f64 / sent as f64) * 100.0
    };

    if latencies.is_empty() {
        return PingStats {
            sent,
            received,
            loss_percent,
            min_ms: 0.0,
            avg_ms: 0.0,
            max_ms: 0.0,
            jitter_ms: 0.0,
        };
    }

    let min_ms = latencies.iter().cloned().fold(f64::INFINITY, f64::min);
    let max_ms = latencies.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let avg_ms = latencies.iter().sum::<f64>() / latencies.len() as f64;

    // Jitter: mean absolute deviation between consecutive samples.
    let jitter_ms = if latencies.len() < 2 {
        0.0
    } else {
        let sum: f64 = latencies.windows(2).map(|w| (w[1] - w[0]).abs()).sum();
        sum / (latencies.len() - 1) as f64
    };

    PingStats {
        sent,
        received,
        loss_percent,
        min_ms,
        avg_ms,
        max_ms,
        jitter_ms,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_stats_empty_latencies() {
        let stats = compute_stats(5, 0, &[]);
        assert_eq!(stats.sent, 5);
        assert_eq!(stats.received, 0);
        assert!((stats.loss_percent - 100.0).abs() < 0.01);
        assert_eq!(stats.min_ms, 0.0);
        assert_eq!(stats.avg_ms, 0.0);
    }

    #[test]
    fn compute_stats_single_sample() {
        let stats = compute_stats(1, 1, &[42.0]);
        assert_eq!(stats.sent, 1);
        assert_eq!(stats.received, 1);
        assert!((stats.loss_percent).abs() < 0.01);
        assert!((stats.min_ms - 42.0).abs() < 0.01);
        assert!((stats.max_ms - 42.0).abs() < 0.01);
        assert!((stats.avg_ms - 42.0).abs() < 0.01);
        assert_eq!(stats.jitter_ms, 0.0);
    }

    #[test]
    fn compute_stats_multiple_samples() {
        let stats = compute_stats(3, 3, &[10.0, 20.0, 30.0]);
        assert!((stats.min_ms - 10.0).abs() < 0.01);
        assert!((stats.max_ms - 30.0).abs() < 0.01);
        assert!((stats.avg_ms - 20.0).abs() < 0.01);
        // jitter = (|20-10| + |30-20|) / 2 = 10
        assert!((stats.jitter_ms - 10.0).abs() < 0.01);
    }

    #[test]
    fn compute_stats_partial_loss() {
        let stats = compute_stats(4, 2, &[10.0, 20.0]);
        assert!((stats.loss_percent - 50.0).abs() < 0.01);
    }

    /// A raw-socket IPv4 echo reply (20-byte IP header + 8-byte ICMP echo
    /// reply) carrying `ttl`, as macOS/Windows/raw sockets deliver it.
    fn ipv4_echo_reply(ttl: u8) -> Vec<u8> {
        let mut buf = vec![
            0x45, 0x00, 0x00, 0x1c, // version/IHL, DSCP, total length 28
            0x00, 0x00, 0x00, 0x00, // id, flags/fragment
            ttl, 0x01, 0x00, 0x00, // TTL, protocol ICMP, header checksum
            127, 0, 0, 1, // source
            127, 0, 0, 1, // destination
        ];
        // ICMP echo reply: type 0, code 0, checksum, identifier 0x1234, seq 1.
        buf.extend_from_slice(&[0x00, 0x00, 0x00, 0x00, 0x12, 0x34, 0x00, 0x01]);
        buf
    }

    #[test]
    fn ipv4_reply_ttl_is_reported() {
        // Regression for #4337: the reply TTL was dropped.
        let local = std::net::Ipv4Addr::LOCALHOST;
        let packet = surge_ping::Icmpv4Packet::decode(
            &ipv4_echo_reply(57),
            socket2_surge::Type::RAW,
            local,
            local,
        )
        .expect("decode echo reply");
        assert_eq!(reply_ttl(&surge_ping::IcmpPacket::V4(packet)), Some(57));
    }

    #[test]
    fn ipv6_reply_without_hop_limit_reports_no_ttl() {
        // The kernel strips the IPv6 header from ICMPv6 replies, so surge-ping
        // reports a hop limit of 0. That is "unknown", not a real TTL of 0.
        let reply = [0x81, 0x00, 0x00, 0x00, 0x12, 0x34, 0x00, 0x01];
        let packet = surge_ping::Icmpv6Packet::decode(&reply, std::net::Ipv6Addr::LOCALHOST)
            .expect("decode echo reply");
        assert_eq!(reply_ttl(&surge_ping::IcmpPacket::V6(packet)), None);
    }

    #[test]
    fn round_trip_time_keeps_sub_millisecond_precision() {
        // #4542: a LAN reply below 1 ms is no longer rounded to 0 or 1.
        assert_eq!(rtt_ms(Duration::from_micros(200)), 0.2);
        assert_eq!(rtt_ms(Duration::from_micros(420)), 0.42);
        assert_eq!(rtt_ms(Duration::from_micros(1_499)), 1.499);
        assert_eq!(rtt_ms(Duration::from_millis(12)), 12.0);
        // Sub-microsecond noise is rounded away.
        assert_eq!(rtt_ms(Duration::from_nanos(419_667)), 0.42);
    }

    #[tokio::test]
    async fn tcp_fallback_reports_ttl_as_unavailable() {
        // A TCP connect carries no IP TTL; the result must say so with `None`
        // rather than inventing one.
        let r = tcp_ping(IpAddr::from_str("127.0.0.1").unwrap(), 1, 2000)
            .await
            .expect("tcp ping loopback");
        assert!(r.tcp_fallback);
        assert_eq!(r.ttl, None);
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn macos_icmp_loopback_reply_reports_ttl() {
        // macOS datagram ICMP sockets deliver the IPv4 header, so a real echo
        // reply must carry a TTL. Skipped silently where ICMP is unavailable or
        // dropped (sandboxed runners) — the decode tests above cover the logic.
        let ip = IpAddr::from_str("127.0.0.1").unwrap();
        if let Ok(r) = icmp_ping(ip, 1, 2000).await {
            if !r.timed_out {
                assert!(r.ttl.is_some(), "ICMP reply without TTL: {r:?}");
            }
        }
    }

    #[tokio::test]
    async fn resolve_ip_passthrough() {
        let ip = resolve_host("127.0.0.1").await.unwrap();
        assert_eq!(ip, IpAddr::from_str("127.0.0.1").unwrap());
    }

    #[tokio::test]
    async fn resolve_localhost() {
        let ip = resolve_host("localhost").await.unwrap();
        assert!(ip.is_loopback());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn ping_stream_loopback_receives_a_reply() {
        // Pinging loopback must yield at least one reply on any host — including
        // sandboxed CI runners with no working ICMP — because the TCP fallback
        // engages when ICMP is unavailable or its first echo is silently dropped
        // (127.0.0.1 always answers or refuses a TCP connection immediately).
        // This is the unit-lane counterpart to the `test_ping_streams_stats_and_chart`
        // integration case (#2684) and pins the loopback determinism it relies on.
        use std::sync::{Arc, Mutex};

        let results = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&results);
        let cancel = CancellationToken::new();

        let stats = ping_stream(
            "127.0.0.1",
            50,
            Some(2),
            move |r| sink.lock().expect("results lock").push(r),
            cancel,
        )
        .await
        .expect("ping loopback");

        assert_eq!(stats.sent, 2, "both requested pings were sent");
        assert!(
            stats.received >= 1,
            "loopback must answer at least one ping (ICMP or TCP fallback); got {stats:?}"
        );
        let received = results.lock().expect("results lock");
        assert!(
            received
                .iter()
                .any(|r| r.latency_ms.is_some() && !r.timed_out),
            "at least one streamed result carries a latency: {received:?}"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn unlimited_ping_runs_until_cancelled() {
        // #6362: an unlimited ping (count = None) must never end by itself — not
        // after a few replies, not after a timed-out echo. Only the cancel token
        // ends it, and then it still returns its closing stats.
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let cancel = CancellationToken::new();
        let run = tokio::spawn(ping_stream(
            "127.0.0.1",
            10,
            None,
            move |r| {
                let _ = tx.send(r);
            },
            cancel.clone(),
        ));

        for _ in 0..5 {
            tokio::time::timeout(Duration::from_secs(10), rx.recv())
                .await
                .expect("a reply streams in within the timeout")
                .expect("the stream is still running");
        }
        assert!(!run.is_finished(), "an unlimited ping ended by itself");

        cancel.cancel();
        let stats = tokio::time::timeout(Duration::from_secs(10), run)
            .await
            .expect("a cancelled ping returns promptly")
            .expect("ping task joins")
            .expect("a cancelled ping returns its stats");
        assert!(
            stats.sent >= 5,
            "closing stats count the sent pings: {stats:?}"
        );
    }

    #[tokio::test]
    async fn tcp_probe_of_an_unreachable_host_times_out_without_error() {
        // A lost probe is a `timed_out` result, never an `Err` — an `Err` would
        // end a running ping stream (#6362). 192.0.2.1 is TEST-NET-1 (RFC 5737),
        // which never answers, so it must not count as a reply (#8814).
        let r = tcp_ping(IpAddr::from_str("192.0.2.1").unwrap(), 1, 100)
            .await
            .expect("an unreachable host is a result, not an error");
        assert!(r.timed_out, "{r:?}");
        assert_eq!(r.latency_ms, None, "{r:?}");
    }

    fn connect_error(kind: io::ErrorKind) -> io::Result<()> {
        Err(io::Error::from(kind))
    }

    #[test]
    fn connect_success_counts_as_reachable() {
        assert_eq!(classify_tcp_connect(&Ok(())), TcpProbeOutcome::Reachable);
    }

    #[test]
    fn connection_refused_counts_as_reachable() {
        // A reset means the host itself answered on the port.
        assert_eq!(
            classify_tcp_connect(&connect_error(io::ErrorKind::ConnectionRefused)),
            TcpProbeOutcome::Reachable
        );
    }

    #[test]
    fn host_unreachable_counts_as_lost() {
        assert_eq!(
            classify_tcp_connect(&connect_error(io::ErrorKind::HostUnreachable)),
            TcpProbeOutcome::Lost
        );
    }

    #[test]
    fn network_unreachable_counts_as_lost() {
        assert_eq!(
            classify_tcp_connect(&connect_error(io::ErrorKind::NetworkUnreachable)),
            TcpProbeOutcome::Lost
        );
    }

    #[test]
    fn connect_timeout_error_counts_as_lost() {
        assert_eq!(
            classify_tcp_connect(&connect_error(io::ErrorKind::TimedOut)),
            TcpProbeOutcome::Lost
        );
    }

    #[test]
    fn other_connect_errors_count_as_lost() {
        for kind in [
            io::ErrorKind::ConnectionReset,
            io::ErrorKind::ConnectionAborted,
            io::ErrorKind::AddrNotAvailable,
            io::ErrorKind::PermissionDenied,
            io::ErrorKind::Other,
        ] {
            assert_eq!(
                classify_tcp_connect(&connect_error(kind)),
                TcpProbeOutcome::Lost,
                "{kind:?}"
            );
        }
    }

    #[tokio::test]
    async fn tcp_probe_reports_a_reply_on_connect_success() {
        let r = tcp_probe(3, 1000, || async { Ok(()) }).await.unwrap();
        assert_eq!(r.seq, 3);
        assert!(r.latency_ms.is_some(), "{r:?}");
        assert!(!r.timed_out);
        assert!(r.tcp_fallback);
    }

    #[tokio::test]
    async fn tcp_probe_reports_a_reply_on_connection_refused() {
        let r = tcp_probe(1, 1000, || async {
            connect_error(io::ErrorKind::ConnectionRefused)
        })
        .await
        .unwrap();
        assert!(r.latency_ms.is_some(), "{r:?}");
        assert!(!r.timed_out);
    }

    #[tokio::test]
    async fn tcp_probe_reports_lost_on_unreachable() {
        // Regression for #8814: a fast "host unreachable" used to show a reply.
        for kind in [
            io::ErrorKind::HostUnreachable,
            io::ErrorKind::NetworkUnreachable,
        ] {
            let r = tcp_probe(1, 1000, || async move { connect_error(kind) })
                .await
                .unwrap();
            assert_eq!(r.latency_ms, None, "{kind:?}: {r:?}");
            assert!(r.timed_out, "{kind:?}: {r:?}");
            assert!(r.tcp_fallback);
        }
    }

    #[tokio::test]
    async fn tcp_probe_reports_lost_when_the_connect_times_out() {
        let r = tcp_probe(1, 20, std::future::pending::<io::Result<()>>)
            .await
            .unwrap();
        assert_eq!(r.latency_ms, None, "{r:?}");
        assert!(r.timed_out);
        assert!(r.tcp_fallback);
    }
}
