//! [`Tool`] wrappers over the built-in [`crate::network`] diagnostics.
//!
//! Each wrapper decodes a JSON params object, calls the existing core network
//! function, streams per-result records through the [`ToolHost`], and returns
//! the run's aggregate. Behaviour is identical to calling the network function
//! directly — the trait only adds the uniform host and cancellation plumbing.

use std::sync::Arc;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::{Tool, ToolError, ToolEvent, ToolHost};
use crate::network::types::{DnsRecordType, ParseDnsRecordTypeError};
use crate::network::{
    defaults, dns, open_ports, ping, ping_sweep, port_scan, progress, traceroute, wol,
};

/// Decode a tool's params, mapping a serde failure onto [`ToolError::InvalidParams`].
fn decode<T: for<'de> Deserialize<'de>>(tool: &str, params: Value) -> Result<T, ToolError> {
    serde_json::from_value(params).map_err(|e| ToolError::InvalidParams {
        tool: tool.to_string(),
        reason: e.to_string(),
    })
}

/// Serialize a tool's aggregate result, mapping a failure onto
/// [`ToolError::Execution`].
fn aggregate(value: impl serde::Serialize) -> Result<Value, ToolError> {
    serde_json::to_value(value).map_err(|e| ToolError::Execution(e.to_string()))
}

// ── ping ──────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PingParams {
    host: String,
    #[serde(default = "default_ping_interval")]
    interval_ms: u64,
    #[serde(default)]
    count: Option<u32>,
}

fn default_ping_interval() -> u64 {
    defaults::PING_INTERVAL_MS
}

/// ICMP ping (with TCP fallback), streaming one `result` event per echo.
pub struct PingTool;

#[async_trait]
impl Tool for PingTool {
    fn tool_id(&self) -> &str {
        "ping"
    }
    fn display_name(&self) -> &str {
        "Ping"
    }
    async fn run(
        &self,
        params: Value,
        host: Arc<dyn ToolHost>,
        cancel: CancellationToken,
    ) -> Result<Value, ToolError> {
        let p: PingParams = decode(self.tool_id(), params)?;
        let sink = host.clone();
        let stats = ping::ping_stream(
            &p.host,
            p.interval_ms,
            p.count,
            move |r| sink.emit(ToolEvent::new("result", r)),
            cancel,
        )
        .await?;
        aggregate(stats)
    }
}

// ── port scan ─────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PortScanParams {
    /// A target spec — one host, an IP, a CIDR range, or a comma list of those.
    /// Expanded with [`port_scan::parse_target_spec`], exactly like a local scan.
    #[serde(default)]
    host: Option<String>,
    /// An already-expanded target list (the desktop sends this). Takes
    /// precedence over `host`; entries go through the same parser and limits.
    #[serde(default)]
    targets: Option<Vec<String>>,
    ports: String,
    #[serde(default = "default_scan_timeout")]
    timeout_ms: u64,
    #[serde(default = "default_scan_concurrency")]
    concurrency: usize,
}

fn default_scan_timeout() -> u64 {
    defaults::PORT_SCAN_TIMEOUT_MS
}
fn default_scan_concurrency() -> usize {
    defaults::PORT_SCAN_CONCURRENCY
}

/// TCP connect port scanner across one or more targets, streaming one `result`
/// event per probed `(host, port)` and throttled `progress` events
/// (`{ done, total }`, #9210).
pub struct PortScanTool;

#[async_trait]
impl Tool for PortScanTool {
    fn tool_id(&self) -> &str {
        "port_scan"
    }
    fn display_name(&self) -> &str {
        "Port scan"
    }
    async fn run(
        &self,
        params: Value,
        host: Arc<dyn ToolHost>,
        cancel: CancellationToken,
    ) -> Result<Value, ToolError> {
        let p: PortScanParams = decode(self.tool_id(), params)?;
        let port_list =
            port_scan::parse_port_spec(&p.ports).map_err(|e| ToolError::InvalidParams {
                tool: "port_scan".to_string(),
                reason: e.to_string(),
            })?;
        let targets =
            port_scan::resolve_targets(p.host.as_deref(), p.targets.as_deref()).map_err(|e| {
                ToolError::InvalidParams {
                    tool: "port_scan".to_string(),
                    reason: e.to_string(),
                }
            })?;
        let sink = host.clone();
        let progress_sink = host.clone();
        let summary = port_scan::scan_targets_with_progress(
            &targets,
            &port_list,
            p.timeout_ms,
            p.concurrency,
            move |r| sink.emit(ToolEvent::new("result", r)),
            move |pr| progress_sink.emit(ToolEvent::new(progress::PROGRESS_EVENT_KIND, pr)),
            cancel,
        )
        .await?;
        aggregate(summary)
    }
}

// ── ping sweep ────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PingSweepParams {
    targets: Vec<String>,
    #[serde(default = "default_sweep_timeout")]
    timeout_ms: u64,
    #[serde(default = "default_sweep_concurrency")]
    concurrency: usize,
    #[serde(default = "default_sweep_resolve_hostnames")]
    resolve_hostnames: bool,
}

fn default_sweep_timeout() -> u64 {
    defaults::PING_SWEEP_TIMEOUT_MS
}
fn default_sweep_concurrency() -> usize {
    defaults::PING_SWEEP_CONCURRENCY
}
fn default_sweep_resolve_hostnames() -> bool {
    defaults::PING_SWEEP_RESOLVE_HOSTNAMES
}

/// Subnet / IP-range ping sweep, streaming one `result` event per responding host
/// and throttled `progress` events (`{ done, total }`, #9210).
pub struct PingSweepTool;

#[async_trait]
impl Tool for PingSweepTool {
    fn tool_id(&self) -> &str {
        "ping_sweep"
    }
    fn display_name(&self) -> &str {
        "Ping sweep"
    }
    async fn run(
        &self,
        params: Value,
        host: Arc<dyn ToolHost>,
        cancel: CancellationToken,
    ) -> Result<Value, ToolError> {
        let p: PingSweepParams = decode(self.tool_id(), params)?;
        let sink = host.clone();
        let progress_sink = host.clone();
        let summary = ping_sweep::ping_sweep_with_progress(
            &p.targets,
            p.timeout_ms,
            p.concurrency,
            p.resolve_hostnames,
            move |r| sink.emit(ToolEvent::new("result", r)),
            move |pr| progress_sink.emit(ToolEvent::new(progress::PROGRESS_EVENT_KIND, pr)),
            cancel,
        )
        .await?;
        aggregate(summary)
    }
}

// ── traceroute ────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TracerouteParams {
    host: String,
    #[serde(default = "default_max_hops")]
    max_hops: u8,
}

fn default_max_hops() -> u8 {
    defaults::TRACEROUTE_MAX_HOPS
}

/// Hop-by-hop traceroute, streaming one `hop` event per hop.
pub struct TracerouteTool;

#[async_trait]
impl Tool for TracerouteTool {
    fn tool_id(&self) -> &str {
        "traceroute"
    }
    fn display_name(&self) -> &str {
        "Traceroute"
    }
    async fn run(
        &self,
        params: Value,
        host: Arc<dyn ToolHost>,
        cancel: CancellationToken,
    ) -> Result<Value, ToolError> {
        let p: TracerouteParams = decode(self.tool_id(), params)?;
        let sink = host.clone();
        traceroute::traceroute(
            &p.host,
            p.max_hops,
            move |h| sink.emit(ToolEvent::new("hop", h)),
            cancel,
        )
        .await?;
        Ok(json!({}))
    }
}

// ── DNS lookup ────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DnsParams {
    hostname: String,
    #[serde(default = "default_record_type")]
    record_type: String,
    #[serde(default)]
    server: Option<String>,
}

fn default_record_type() -> String {
    defaults::DNS_DEFAULT_RECORD_TYPE.to_string()
}

/// DNS record lookup (one-shot; returns the whole `DnsResult`).
pub struct DnsTool;

#[async_trait]
impl Tool for DnsTool {
    fn tool_id(&self) -> &str {
        "dns"
    }
    fn display_name(&self) -> &str {
        "DNS lookup"
    }
    async fn run(
        &self,
        params: Value,
        _host: Arc<dyn ToolHost>,
        _cancel: CancellationToken,
    ) -> Result<Value, ToolError> {
        let p: DnsParams = decode(self.tool_id(), params)?;
        let record_type: DnsRecordType =
            p.record_type
                .parse()
                .map_err(|e: ParseDnsRecordTypeError| ToolError::InvalidParams {
                    tool: "dns".to_string(),
                    reason: e.to_string(),
                })?;
        let result = dns::dns_lookup(&p.hostname, record_type, p.server.as_deref()).await?;
        aggregate(result)
    }
}

// ── open ports ────────────────────────────────────────────────────────────

/// Local listening ports (one-shot; returns the list under `ports`, and under
/// `partial` what the listing could not see, #9211).
pub struct OpenPortsTool;

#[async_trait]
impl Tool for OpenPortsTool {
    fn tool_id(&self) -> &str {
        "open_ports"
    }
    fn display_name(&self) -> &str {
        "Open ports"
    }
    async fn run(
        &self,
        _params: Value,
        _host: Arc<dyn ToolHost>,
        cancel: CancellationToken,
    ) -> Result<Value, ToolError> {
        // The listing is blocking (Win32 table reads / `lsof`), so it runs on
        // the blocking pool rather than stalling a tokio worker (#3814). A
        // cancel returns immediately; the detached listing finishes on its own.
        let listing = tokio::task::spawn_blocking(open_ports::list_open_ports);
        let listing = tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                return Err(ToolError::Cancelled(self.tool_id().to_string()));
            }
            joined = listing => joined
                .map_err(|e| ToolError::Execution(format!("open ports listing failed: {e}")))??,
        };
        aggregate(listing)
    }
}

// ── Wake-on-LAN ───────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WolParams {
    mac: String,
    broadcast: String,
    #[serde(default = "default_wol_port")]
    port: u16,
}

fn default_wol_port() -> u16 {
    defaults::WOL_PORT
}

/// Send a Wake-on-LAN magic packet (one-shot; returns `{}`).
pub struct WolTool;

#[async_trait]
impl Tool for WolTool {
    fn tool_id(&self) -> &str {
        "wol"
    }
    fn display_name(&self) -> &str {
        "Wake-on-LAN"
    }
    async fn run(
        &self,
        params: Value,
        _host: Arc<dyn ToolHost>,
        _cancel: CancellationToken,
    ) -> Result<Value, ToolError> {
        let p: WolParams = decode(self.tool_id(), params)?;
        wol::send_magic_packet(&p.mac, &p.broadcast, p.port)?;
        Ok(json!({}))
    }
}

/// Every built-in network diagnostic as a boxed [`Tool`], in a stable order.
///
/// Used by [`ToolRegistry::with_builtin_network_tools`](super::ToolRegistry::with_builtin_network_tools)
/// to populate a registry on both the desktop and the agent from one source.
pub fn builtin_network_tools() -> Vec<Arc<dyn Tool>> {
    vec![
        Arc::new(PingTool),
        Arc::new(PingSweepTool),
        Arc::new(PortScanTool),
        Arc::new(TracerouteTool),
        Arc::new(DnsTool),
        Arc::new(OpenPortsTool),
        Arc::new(WolTool),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tool::CollectingHost;

    #[test]
    fn builtin_set_covers_every_network_tool() {
        let ids: Vec<String> = builtin_network_tools()
            .iter()
            .map(|t| t.tool_id().to_string())
            .collect();
        for expected in [
            "ping",
            "ping_sweep",
            "port_scan",
            "traceroute",
            "dns",
            "open_ports",
            "wol",
        ] {
            assert!(
                ids.contains(&expected.to_string()),
                "missing tool {expected}"
            );
        }
    }

    #[tokio::test]
    async fn wol_invalid_mac_is_invalid_params_or_network_error() {
        // A malformed MAC must fail without touching the network — proving the
        // params reach the wrapped `wol` function unchanged.
        let tool = WolTool;
        let host = CollectingHost::new();
        let err = tool
            .run(
                json!({ "mac": "not-a-mac", "broadcast": "255.255.255.255" }),
                host,
                CancellationToken::new(),
            )
            .await
            .expect_err("malformed MAC must error");
        // The wrapped function reports it as a NetworkError::InvalidParameter.
        assert!(matches!(err, ToolError::Network(_)));
    }

    #[tokio::test]
    async fn missing_required_param_is_invalid_params() {
        let tool = PingTool;
        let host = CollectingHost::new();
        // `host` field is required; an empty object must be rejected pre-flight.
        let err = tool
            .run(json!({}), host, CancellationToken::new())
            .await
            .expect_err("missing host must error");
        match err {
            ToolError::InvalidParams { tool, .. } => assert_eq!(tool, "ping"),
            other => panic!("expected InvalidParams, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn open_ports_runs_and_returns_a_list() {
        // Local, network-free: exercises a full one-shot round trip through the
        // trait and confirms the aggregate shape.
        let tool = OpenPortsTool;
        let host = CollectingHost::new();
        let result = tool
            .run(json!({}), host.clone(), CancellationToken::new())
            .await
            .expect("open_ports must succeed locally");
        assert!(result["ports"].is_array());
        // The partial marker is always on the wire: `null` or an object (#9211).
        assert!(result["partial"].is_null() || result["partial"].is_object());
        // One-shot tools stream nothing.
        assert!(host.take().is_empty());
    }

    #[tokio::test]
    async fn open_ports_honours_a_cancelled_token() {
        // The blocking listing runs off the reactor; a cancel must win the race
        // and report `Cancelled` rather than waiting for the listing (#3814).
        let cancel = CancellationToken::new();
        cancel.cancel();
        let err = OpenPortsTool
            .run(json!({}), CollectingHost::new(), cancel)
            .await
            .expect_err("a cancelled run must not succeed");
        assert!(matches!(err, ToolError::Cancelled(id) if id == "open_ports"));
    }

    /// Run the port-scan tool and return the set of hosts its results name.
    async fn scanned_hosts(params: Value) -> Result<std::collections::BTreeSet<String>, ToolError> {
        let host = CollectingHost::new();
        let summary = PortScanTool
            .run(params, host.clone(), CancellationToken::new())
            .await?;
        let events: Vec<ToolEvent> = host
            .take()
            .into_iter()
            .filter(|e| e.kind == "result")
            .collect();
        assert_eq!(summary["total"], events.len(), "one result per probe");
        Ok(events
            .into_iter()
            .map(|e| e.payload["host"].as_str().unwrap_or_default().to_string())
            .collect())
    }

    fn set(hosts: &[&str]) -> std::collections::BTreeSet<String> {
        hosts.iter().map(|h| h.to_string()).collect()
    }

    /// #3385: a multi-target `host` spec is expanded, not probed as one name —
    /// every expanded host gets its own attributed result.
    #[tokio::test]
    async fn port_scan_expands_a_multi_target_host_spec() {
        let base = json!({ "ports": "9", "timeoutMs": 200, "concurrency": 8 });
        let with = |host: &str| {
            let mut p = base.clone();
            p["host"] = json!(host);
            p
        };
        // Single host.
        assert_eq!(
            scanned_hosts(with("127.0.0.1")).await.unwrap(),
            set(&["127.0.0.1"])
        );
        // CIDR: network/broadcast excluded, like the local scan.
        assert_eq!(
            scanned_hosts(with("127.0.0.0/30")).await.unwrap(),
            set(&["127.0.0.1", "127.0.0.2"])
        );
        // Comma list mixing CIDR and single hosts.
        assert_eq!(
            scanned_hosts(with("127.0.0.3, 127.0.0.0/30"))
                .await
                .unwrap(),
            set(&["127.0.0.1", "127.0.0.2", "127.0.0.3"])
        );
    }

    #[tokio::test]
    async fn port_scan_accepts_an_expanded_targets_list() {
        let params = json!({
            "host": "raw spec kept for older agents",
            "targets": ["127.0.0.1", "127.0.0.2"],
            "ports": "9",
            "timeoutMs": 200,
        });
        assert_eq!(
            scanned_hosts(params).await.unwrap(),
            set(&["127.0.0.1", "127.0.0.2"])
        );
    }

    #[tokio::test]
    async fn port_scan_rejects_an_over_limit_or_invalid_spec() {
        for host in ["10.0.0.0/8", "10.0.0.0/33", " , "] {
            let err = scanned_hosts(json!({ "host": host, "ports": "9" }))
                .await
                .expect_err("must be rejected before probing");
            assert!(
                matches!(err, ToolError::InvalidParams { ref tool, .. } if tool == "port_scan"),
                "{host}: {err:?}"
            );
        }
    }

    /// #9210: the sweep streams `progress` events, so a quiet network (no
    /// responders, no `result` events) still shows the run moving.
    #[tokio::test]
    async fn ping_sweep_streams_progress_events() {
        let host = CollectingHost::new();
        PingSweepTool
            .run(
                json!({ "targets": ["192.0.2.1"], "timeoutMs": 200, "resolveHostnames": false }),
                host.clone(),
                CancellationToken::new(),
            )
            .await
            .expect("sweep runs");
        let progress: Vec<Value> = host
            .take()
            .into_iter()
            .filter(|e| e.kind == "progress")
            .map(|e| e.payload)
            .collect();
        assert_eq!(progress.first(), Some(&json!({ "done": 0, "total": 1 })));
        assert_eq!(progress.last(), Some(&json!({ "done": 1, "total": 1 })));
    }

    #[test]
    fn dns_record_type_parsing() {
        assert!(matches!("a".parse::<DnsRecordType>(), Ok(DnsRecordType::A)));
        assert!(matches!(
            "AAAA".parse::<DnsRecordType>(),
            Ok(DnsRecordType::Aaaa)
        ));
        assert!("nonsense".parse::<DnsRecordType>().is_err());
    }
}
