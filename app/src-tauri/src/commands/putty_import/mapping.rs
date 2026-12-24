//! Map saved PuTTY sessions onto termiHub connection settings (#6583).
//!
//! PuTTY's per-session values (names as PuTTY writes them, see its
//! `settings.c`):
//!
//! | Protocol | Values used |
//! |----------|-------------|
//! | `ssh` | `HostName` (may be `user@host`), `PortNumber`, `UserName`, `PublicKeyFile`, `ProxyMethod` / `ProxyHost` / `ProxyPort` / `ProxyUsername` |
//! | `telnet` | `HostName`, `PortNumber` |
//! | `serial` | `SerialLine`, `SerialSpeed`, `SerialDataBits`, `SerialStopHalfbits`, `SerialParity`, `SerialFlowControl` |
//!
//! `ProxyMethod` 1 / 2 / 3 (SOCKS4, SOCKS5, HTTP) becomes the SSH outbound
//! proxy, and 6 (PuTTY 0.77's "SSH to proxy and use port forwarding") becomes a
//! one-hop jump host — taken from the saved session of that name when
//! `ProxyHost` names one, as PuTTY itself does. Telnet and local-command
//! proxies, the SSH-exec proxies, port forwardings and a remote command stay
//! preview notes. Raw, Rlogin, SUPDUP and bare `ssh-connection` sessions have
//! no termiHub counterpart and are skipped with a reason.
//!
//! Passwords are never imported. PuTTY does not store session passwords at
//! all, and the one secret it can store, `ProxyPassword`, is never read.

use serde_json::{json, Map, Value};
use termihub_core::util::quote_name::quote_name;

use termihub_core::connection::proxy_settings::SSH_PROXY_KEYS;

use super::source::RawPuttySession;

/// A session mapped to a termiHub connection, or the reason it was skipped.
#[derive(Debug, Clone, PartialEq)]
pub struct Mapped {
    /// Human label of the PuTTY protocol (`"SSH"`, `"Serial"`, …).
    pub session_type: String,
    /// One-line target summary (`user@host:port`, `COM3 @ 9600`).
    pub target: String,
    /// The connection to create, or why there is none.
    pub outcome: Outcome,
    /// Settings that were not carried over, or assumptions that were made.
    pub notes: Vec<String>,
}

/// What a session turns into.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// Create a termiHub connection of `connection_type` with `settings`.
    Import {
        connection_type: &'static str,
        settings: Value,
    },
    /// Do not import; the reason is shown in the preview.
    Skip(String),
}

/// PuTTY's protocol for a session (`Protocol`, default `ssh`).
fn protocol(session: &RawPuttySession) -> String {
    session
        .str("Protocol")
        .unwrap_or_else(|| "ssh".to_string())
        .to_ascii_lowercase()
}

/// Human label for a PuTTY protocol name.
fn type_label(protocol: &str) -> String {
    match protocol {
        "ssh" => "SSH".to_string(),
        "telnet" => "Telnet".to_string(),
        "serial" => "Serial".to_string(),
        "raw" => "Raw".to_string(),
        "rlogin" => "Rlogin".to_string(),
        "supdup" => "SUPDUP".to_string(),
        "ssh-connection" => "Bare ssh-connection".to_string(),
        other => other.to_string(),
    }
}

/// `user@host:port`, omitting an absent user and the protocol's default port.
fn host_target(user: Option<&str>, host: &str, port: u16, default_port: u16) -> String {
    let port = if port == default_port {
        String::new()
    } else {
        format!(":{port}")
    };
    match user {
        Some(u) => format!("{u}@{host}{port}"),
        None => format!("{host}{port}"),
    }
}

fn skip(label: String, target: String, reason: impl Into<String>) -> Mapped {
    Mapped {
        session_type: label,
        target,
        outcome: Outcome::Skip(reason.into()),
        notes: Vec::new(),
    }
}

/// The host and user of a session: `HostName` may be `user@host`, whose user
/// counts only when `UserName` is empty (PuTTY's own precedence).
fn host_and_user(session: &RawPuttySession) -> (Option<String>, Option<String>) {
    let user = session.str("UserName");
    match session.str("HostName") {
        Some(host) => match host.rsplit_once('@') {
            Some((u, h)) if !h.trim().is_empty() => {
                let embedded = (!u.trim().is_empty()).then(|| u.trim().to_string());
                (Some(h.trim().to_string()), user.or(embedded))
            }
            _ => (Some(host), user),
        },
        None => (None, user),
    }
}

/// The session's port, or `default` (with a note when `PortNumber` held
/// something that is not a valid port).
fn port(session: &RawPuttySession, notes: &mut Vec<String>, default: u16) -> u16 {
    match session.dword("PortNumber") {
        None => default,
        Some(n) => match u16::try_from(n) {
            Ok(p) if p > 0 => p,
            _ => {
                notes.push(format!("Invalid port {n}; using {default}."));
                default
            }
        },
    }
}

/// Map one session. `all` is every session of the same source, consulted when
/// an SSH proxy names another saved session. Never fails.
pub fn map_session(session: &RawPuttySession, all: &[RawPuttySession]) -> Mapped {
    let protocol = protocol(session);
    let label = type_label(&protocol);
    match protocol.as_str() {
        "ssh" => map_ssh(session, all, label),
        "telnet" => map_telnet(session, label),
        "serial" => map_serial(session, label),
        "raw" | "rlogin" | "supdup" => {
            let target = session.str("HostName").unwrap_or_default();
            skip(
                label.clone(),
                target,
                format!("termiHub has no {label} connection type."),
            )
        }
        "ssh-connection" => skip(
            label,
            session.str("HostName").unwrap_or_default(),
            "termiHub has no bare ssh-connection type (SSH without encryption and login).",
        ),
        other => skip(
            label.clone(),
            String::new(),
            format!(
                "Unknown PuTTY protocol {other}.",
                other = quote_name(&other)
            ),
        ),
    }
}

fn map_telnet(session: &RawPuttySession, label: String) -> Mapped {
    let (host, _) = host_and_user(session);
    let Some(host) = host else {
        return skip(label, String::new(), "No host is set.");
    };
    let mut notes = Vec::new();
    let port = port(session, &mut notes, 23);
    let mut settings = Map::new();
    settings.insert("host".into(), json!(host));
    settings.insert("port".into(), json!(port));
    proxy_note_only(
        session,
        &mut notes,
        "termiHub's Telnet connections do not use a proxy.",
    );
    Mapped {
        session_type: label,
        target: host_target(None, &host, port, 23),
        outcome: Outcome::Import {
            connection_type: "telnet",
            settings: Value::Object(settings),
        },
        notes,
    }
}

fn map_ssh(session: &RawPuttySession, all: &[RawPuttySession], label: String) -> Mapped {
    let (host, user) = host_and_user(session);
    let Some(host) = host else {
        return skip(label, String::new(), "No host is set.");
    };
    let mut notes = Vec::new();
    let port = port(session, &mut notes, 22);
    let mut settings = Map::new();
    settings.insert("host".into(), json!(host));
    settings.insert("port".into(), json!(port));
    settings.insert("username".into(), json!(user.clone().unwrap_or_default()));
    match session.str("PublicKeyFile") {
        Some(key) => {
            settings.insert("authMethod".into(), json!("key"));
            settings.insert("keyPath".into(), json!(key));
        }
        None => {
            settings.insert("authMethod".into(), json!("password"));
        }
    }
    apply_ssh_proxy(session, all, &mut settings, &mut notes);
    if let Some(command) = session.str("RemoteCommand") {
        notes.push(format!(
            "The remote command {command} was not imported: termiHub opens a login shell.",
            command = quote_name(&command)
        ));
    }
    if session.str("PortForwardings").is_some() {
        notes.push(
            "Port forwardings were not imported; set them up as SSH tunnels in termiHub."
                .to_string(),
        );
    }
    Mapped {
        session_type: label,
        target: host_target(user.as_deref(), &host, port, 22),
        outcome: Outcome::Import {
            connection_type: "ssh",
            settings: Value::Object(settings),
        },
        notes,
    }
}

/// PuTTY's `ProxyMethod` values (`proxy.h`).
const PROXY_NONE: u32 = 0;
const PROXY_SOCKS4: u32 = 1;
const PROXY_SOCKS5: u32 = 2;
const PROXY_HTTP: u32 = 3;
const PROXY_TELNET: u32 = 4;
const PROXY_CMD: u32 = 5;
const PROXY_SSH_TCPIP: u32 = 6;
const PROXY_SSH_EXEC: u32 = 7;
const PROXY_SSH_SUBSYSTEM: u32 = 8;

/// A readable name for a proxy method, for notes.
fn proxy_kind(method: u32) -> &'static str {
    match method {
        PROXY_SOCKS4 => "SOCKS4 proxy",
        PROXY_SOCKS5 => "SOCKS5 proxy",
        PROXY_HTTP => "HTTP proxy",
        PROXY_TELNET => "Telnet proxy",
        PROXY_CMD => "local proxy command",
        PROXY_SSH_TCPIP => "SSH proxy",
        PROXY_SSH_EXEC => "SSH proxy command",
        PROXY_SSH_SUBSYSTEM => "SSH proxy subsystem",
        _ => "network proxy",
    }
}

/// `host:port` of the session's proxy, for a note; empty without a host.
fn proxy_at(session: &RawPuttySession) -> String {
    match (session.str("ProxyHost"), session.dword("ProxyPort")) {
        (Some(host), Some(port)) if port > 0 => format!(" {host}:{port}"),
        (Some(host), _) => format!(" {host}"),
        _ => String::new(),
    }
}

/// For a type without proxy support: note a configured proxy.
fn proxy_note_only(session: &RawPuttySession, notes: &mut Vec<String>, reason: &str) {
    let method = session.dword("ProxyMethod").unwrap_or(PROXY_NONE);
    if method != PROXY_NONE {
        notes.push(format!(
            "The {}{} was not imported: {reason}",
            proxy_kind(method),
            proxy_at(session)
        ));
    }
}

/// Map the session's proxy onto the SSH outbound proxy or the jump-host chain.
fn apply_ssh_proxy(
    session: &RawPuttySession,
    all: &[RawPuttySession],
    settings: &mut Map<String, Value>,
    notes: &mut Vec<String>,
) {
    let method = session.dword("ProxyMethod").unwrap_or(PROXY_NONE);
    let proxy_type = match method {
        PROXY_NONE => return,
        PROXY_SOCKS4 => "socks4",
        PROXY_SOCKS5 => "socks5",
        PROXY_HTTP => "http",
        PROXY_SSH_TCPIP => {
            apply_jump_host(session, all, settings, notes);
            return;
        }
        other => {
            notes.push(format!(
                "The {}{} was not imported: termiHub SSH connections support only SOCKS4, \
                 SOCKS5, HTTP and SSH jump-host proxies.",
                proxy_kind(other),
                proxy_at(session)
            ));
            return;
        }
    };
    let Some(host) = session.str("ProxyHost") else {
        notes.push("The proxy has no host and was not imported.".to_string());
        return;
    };
    let default_port = if proxy_type == "http" { 8080 } else { 1080 };
    let port = session
        .dword("ProxyPort")
        .and_then(|p| u16::try_from(p).ok())
        .filter(|p| *p > 0)
        .unwrap_or(default_port);
    settings.insert(SSH_PROXY_KEYS.proxy_type.into(), json!(proxy_type));
    settings.insert(SSH_PROXY_KEYS.host.into(), json!(host));
    settings.insert(SSH_PROXY_KEYS.port.into(), json!(port));
    if let Some(user) = session.str("ProxyUsername") {
        settings.insert(SSH_PROXY_KEYS.username.into(), json!(user));
    }
}

/// PuTTY's SSH proxy: one jump host. `ProxyHost` may name a saved session,
/// whose host, port, user and key are then used — like PuTTY does.
fn apply_jump_host(
    session: &RawPuttySession,
    all: &[RawPuttySession],
    settings: &mut Map<String, Value>,
    notes: &mut Vec<String>,
) {
    let Some(proxy_host) = session.str("ProxyHost") else {
        notes.push("The SSH proxy has no host and was not imported.".to_string());
        return;
    };
    let saved = all
        .iter()
        .find(|s| s.name == proxy_host && s.name != session.name && protocol(s) == "ssh");
    let mut hop = Map::new();
    match saved {
        Some(saved) => {
            let (host, user) = host_and_user(saved);
            let Some(host) = host else {
                notes.push(format!(
                    "The SSH proxy session {proxy_host} has no host and was not imported.",
                    proxy_host = quote_name(&proxy_host)
                ));
                return;
            };
            let mut ignored = Vec::new();
            hop.insert("host".into(), json!(host));
            hop.insert("port".into(), json!(port(saved, &mut ignored, 22)));
            hop.insert("username".into(), json!(user.unwrap_or_default()));
            match saved.str("PublicKeyFile") {
                Some(key) => {
                    hop.insert("authMethod".into(), json!("key"));
                    hop.insert("keyPath".into(), json!(key));
                }
                None => {
                    hop.insert("authMethod".into(), json!("password"));
                }
            }
        }
        None => {
            let (host, embedded_user) = match proxy_host.rsplit_once('@') {
                Some((u, h)) if !h.is_empty() => (h.to_string(), Some(u.to_string())),
                _ => (proxy_host.clone(), None),
            };
            let port = session
                .dword("ProxyPort")
                .and_then(|p| u16::try_from(p).ok())
                .filter(|p| *p > 0)
                .unwrap_or(22);
            let user = session.str("ProxyUsername").or(embedded_user);
            hop.insert("host".into(), json!(host));
            hop.insert("port".into(), json!(port));
            hop.insert("username".into(), json!(user.unwrap_or_default()));
            hop.insert("authMethod".into(), json!("password"));
        }
    }
    settings.insert("proxyJump".into(), Value::Array(vec![Value::Object(hop)]));
}

fn map_serial(session: &RawPuttySession, label: String) -> Mapped {
    let mut notes = Vec::new();
    let Some(line) = session.str("SerialLine") else {
        return skip(label, String::new(), "No serial line is set.");
    };
    let baud = match session.dword("SerialSpeed") {
        Some(rate) if (50..=4_000_000).contains(&rate) => rate,
        Some(rate) => {
            notes.push(format!("The serial speed {rate} is not valid; using 9600."));
            9600
        }
        None => 9600,
    };
    let data_bits = match session.dword("SerialDataBits") {
        Some(bits @ 5..=8) => bits,
        Some(bits) => {
            notes.push(format!("{bits} data bits are not supported; using 8."));
            8
        }
        None => 8,
    };
    // PuTTY counts stop bits in halves: 2 = 1, 3 = 1.5, 4 = 2.
    let stop_bits = match session.dword("SerialStopHalfbits") {
        Some(4) => "2",
        Some(3) => {
            notes.push("1.5 stop bits are not supported; using 1.".to_string());
            "1"
        }
        _ => "1",
    };
    let parity = match session.dword("SerialParity") {
        Some(1) => "odd",
        Some(2) => "even",
        Some(0) | None => "none",
        Some(_) => {
            notes.push("Mark/space parity is not supported; using none.".to_string());
            "none"
        }
    };
    // PuTTY's default flow control is XON/XOFF.
    let flow = match session.dword("SerialFlowControl") {
        Some(0) => "none",
        Some(1) | None => "software",
        Some(2) => "hardware",
        Some(_) => {
            notes.push("DSR/DTR flow control is not supported; using none.".to_string());
            "none"
        }
    };
    let mut settings = Map::new();
    settings.insert("port".into(), json!(line));
    settings.insert("baudRate".into(), json!(baud.to_string()));
    settings.insert("dataBits".into(), json!(data_bits.to_string()));
    settings.insert("stopBits".into(), json!(stop_bits));
    settings.insert("parity".into(), json!(parity));
    settings.insert("flowControl".into(), json!(flow));
    Mapped {
        session_type: label,
        target: format!("{line} @ {baud}"),
        outcome: Outcome::Import {
            connection_type: "serial",
            settings: Value::Object(settings),
        },
        notes,
    }
}
