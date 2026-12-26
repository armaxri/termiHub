//! Open ports listing for Unix platforms (macOS + Linux).
//!
//! - **macOS**: spawns `lsof -iTCP -sTCP:LISTEN -iUDP -P -n` and parses output.
//! - **Linux**: reads `/proc/net/tcp`, `/proc/net/tcp6`, `/proc/net/udp`,
//!   `/proc/net/udp6` and correlates PIDs via `/proc/<pid>/fd/`.
//!
//! Neither sees everything without root rights, and the listing says so
//! (#9211): `lsof` omits other users' sockets entirely, `/proc` lists them
//! but cannot read which process owns them.

#[cfg(target_os = "linux")]
use std::collections::HashMap;

use crate::network::error::NetworkError;
use crate::network::types::{
    OpenPort, OpenPortsListing, OpenPortsPartial, OpenPortsPartialReason, Protocol,
};

/// Who the listing runs as: root sees every socket and every owner.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ListingUser {
    is_root: bool,
    name: Option<String>,
}

impl ListingUser {
    /// The effective user of this process.
    fn current() -> Self {
        // SAFETY: `geteuid` has no preconditions and never fails.
        let euid = unsafe { libc::geteuid() };
        Self {
            is_root: euid == 0,
            name: crate::files::owner::OwnerNames::default()
                .owner(euid, 0)
                .user,
        }
    }
}

/// The partial marker of an `lsof` listing: without root, `lsof` shows only
/// the user's own sockets, so the system's and other users' are missing.
#[cfg_attr(target_os = "linux", allow(dead_code))]
fn lsof_partial(user: &ListingUser) -> Option<OpenPortsPartial> {
    (!user.is_root).then(|| OpenPortsPartial {
        reason: OpenPortsPartialReason::OwnPortsOnly,
        user: user.name.clone(),
        hidden_owners: 0,
    })
}

/// The partial marker of a `/proc` listing: every socket is there, but
/// without root the owning process of other users' sockets cannot be read.
/// Root sees every owner, so an ownerless socket then is a kernel one.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn proc_partial(ports: &[OpenPort], user: &ListingUser) -> Option<OpenPortsPartial> {
    if user.is_root {
        return None;
    }
    let hidden = ports.iter().filter(|p| p.pid.is_none()).count();
    (hidden > 0).then(|| OpenPortsPartial {
        reason: OpenPortsPartialReason::OtherUsersProcessesHidden,
        user: user.name.clone(),
        hidden_owners: u32::try_from(hidden).unwrap_or(u32::MAX),
    })
}

pub fn list_open_ports() -> Result<OpenPortsListing, NetworkError> {
    #[cfg(target_os = "macos")]
    {
        list_via_lsof()
    }
    #[cfg(target_os = "linux")]
    {
        list_via_proc()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        // FreeBSD and other Unixes: fall back to lsof if available.
        list_via_lsof()
    }
}

// ── macOS (and other BSDs): lsof ─────────────────────────────────────────────

#[cfg(any(
    target_os = "macos",
    not(any(target_os = "macos", target_os = "linux"))
))]
fn list_via_lsof() -> Result<OpenPortsListing, NetworkError> {
    let output = std::process::Command::new("lsof")
        .args(["-iTCP", "-sTCP:LISTEN", "-iUDP", "-P", "-n"])
        .output()
        .map_err(|e| NetworkError::Platform(format!("lsof failed: {e}")))?;

    if !output.status.success() && output.stdout.is_empty() {
        return Err(NetworkError::Platform("lsof returned no output".into()));
    }

    let text = String::from_utf8_lossy(&output.stdout);
    Ok(parse_lsof_output(&text, &ListingUser::current()))
}

#[cfg(any(
    target_os = "macos",
    not(any(target_os = "macos", target_os = "linux"))
))]
fn parse_lsof_output(text: &str, user: &ListingUser) -> OpenPortsListing {
    let mut ports = Vec::new();

    for line in text.lines().skip(1) {
        // COMMAND   PID   USER   FD   TYPE  DEVICE  ...  NAME
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 9 {
            continue;
        }
        let process = cols[0].to_string();
        let pid: Option<u32> = cols[1].parse().ok();
        // NAME is the address column. For TCP, lsof appends the socket state as a
        // separate trailing column (`127.0.0.1:5432 (LISTEN)`), so the address
        // is the last column that is not a parenthesised state (#3692).
        let name_col = cols[8..]
            .iter()
            .rev()
            .find(|c| !(c.starts_with('(') && c.ends_with(')')))
            .copied()
            .unwrap_or(cols[cols.len() - 1]);
        let proto_col = cols[7]; // TYPE column (TCP or UDP)

        let protocol = if proto_col.contains("TCP") || name_col.contains("TCP") {
            Protocol::Tcp
        } else if proto_col.contains("UDP") || name_col.contains("UDP") {
            Protocol::Udp
        } else {
            continue;
        };

        // NAME column looks like: *:22 or 127.0.0.1:5432 or [::1]:443
        // For UDP it may be *:5353 (LISTEN) or just *:5353
        let local_addr = name_col
            .split("->")
            .next()
            .unwrap_or(name_col)
            .trim()
            .to_string();

        if local_addr.is_empty() {
            continue;
        }

        ports.push(OpenPort {
            protocol,
            local_addr,
            pid,
            process: Some(process),
        });
    }

    OpenPortsListing {
        ports,
        partial: lsof_partial(user),
    }
}

// ── Linux: /proc/net ──────────────────────────────────────────────────────────

#[cfg(target_os = "linux")]
fn list_via_proc() -> Result<OpenPortsListing, NetworkError> {
    let inode_to_pid = build_inode_to_pid_map();
    let mut ports = Vec::new();

    for (path, proto) in &[
        ("/proc/net/tcp", Protocol::Tcp),
        ("/proc/net/tcp6", Protocol::Tcp),
        ("/proc/net/udp", Protocol::Udp),
        ("/proc/net/udp6", Protocol::Udp),
    ] {
        if let Ok(content) = std::fs::read_to_string(path) {
            for line in content.lines().skip(1) {
                if let Some(port) = parse_proc_net_line(line, proto.clone(), &inode_to_pid) {
                    ports.push(port);
                }
            }
        }
    }

    let partial = proc_partial(&ports, &ListingUser::current());
    Ok(OpenPortsListing { ports, partial })
}

/// TCP state 0x0A = LISTEN; UDP has no state — treat all as listening.
#[cfg(target_os = "linux")]
fn parse_proc_net_line(
    line: &str,
    protocol: Protocol,
    inode_to_pid: &HashMap<u64, (u32, String)>,
) -> Option<OpenPort> {
    let cols: Vec<&str> = line.split_whitespace().collect();
    // Columns: sl local_address rem_address st tx_queue rx_queue tr tm:when retrnsmt uid timeout inode
    if cols.len() < 10 {
        return None;
    }

    let state_hex = cols[3];
    // For TCP: only LISTEN (0x0A). For UDP: state is always 07 (close); include all.
    if protocol == Protocol::Tcp && state_hex != "0A" {
        return None;
    }

    let local_hex = cols[1]; // "0100007F:0035" (little-endian hex IP:port)
    let local_addr = hex_addr_to_string(local_hex)?;

    let inode: u64 = cols[9].parse().ok()?;
    let (pid, process) = inode_to_pid.get(&inode).cloned().unzip();

    Some(OpenPort {
        protocol,
        local_addr,
        pid,
        process,
    })
}

/// Convert `/proc/net/tcp` hex address `"0100007F:0050"` to `"127.0.0.1:80"`.
#[cfg(target_os = "linux")]
fn hex_addr_to_string(hex: &str) -> Option<String> {
    let (addr_hex, port_hex) = hex.split_once(':')?;

    // IPv4: 8 hex chars (little-endian u32)
    // IPv6: 32 hex chars (4 little-endian u32s)
    let port = u16::from_str_radix(port_hex, 16).ok()?;

    if addr_hex.len() == 8 {
        let n = u32::from_str_radix(addr_hex, 16).ok()?;
        let ip = std::net::Ipv4Addr::from(n.to_be());
        Some(format!("{ip}:{port}"))
    } else if addr_hex.len() == 32 {
        // Parse four little-endian u32s.
        let mut words = [0u32; 4];
        for (i, word) in words.iter_mut().enumerate() {
            *word = u32::from_str_radix(&addr_hex[i * 8..(i + 1) * 8], 16).ok()?;
        }
        let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_be_bytes()).collect();
        let ip = std::net::Ipv6Addr::from(<[u8; 16]>::try_from(bytes.as_slice()).ok()?);
        Some(format!("[{ip}]:{port}"))
    } else {
        None
    }
}

/// Build a map from inode → (pid, process_name) by scanning `/proc/<pid>/fd/`.
#[cfg(target_os = "linux")]
fn build_inode_to_pid_map() -> HashMap<u64, (u32, String)> {
    let mut map = HashMap::new();

    let proc_dir = match std::fs::read_dir("/proc") {
        Ok(d) => d,
        Err(_) => return map,
    };

    for entry in proc_dir.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let pid: u32 = match name_str.parse() {
            Ok(p) => p,
            Err(_) => continue,
        };

        let comm_path = entry.path().join("comm");
        let process_name = std::fs::read_to_string(&comm_path)
            .map(|s| s.trim().to_string())
            .unwrap_or_default();

        let fd_dir = entry.path().join("fd");
        let fd_entries = match std::fs::read_dir(&fd_dir) {
            Ok(d) => d,
            Err(_) => continue,
        };

        for fd_entry in fd_entries.flatten() {
            if let Ok(link) = std::fs::read_link(fd_entry.path()) {
                let link_str = link.to_string_lossy();
                // socket:[12345] format
                if let Some(inode_str) = link_str
                    .strip_prefix("socket:[")
                    .and_then(|s| s.strip_suffix(']'))
                {
                    if let Ok(inode) = inode_str.parse::<u64>() {
                        map.insert(inode, (pid, process_name.clone()));
                    }
                }
            }
        }
    }

    map
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "linux")]
    use super::*;

    /// lsof prints the TCP socket state as its own trailing column; the parser
    /// must take the address, not `(LISTEN)` (found by the live agent Open
    /// Ports test, #3692).
    #[cfg(any(
        target_os = "macos",
        not(any(target_os = "macos", target_os = "linux"))
    ))]
    #[test]
    fn lsof_tcp_address_skips_trailing_state_column() {
        use super::{parse_lsof_output, Protocol};
        let text = "\
COMMAND     PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
postgres    101 arne    7u  IPv4 0x1234567890abcdef      0t0  TCP 127.0.0.1:5432 (LISTEN)
sshd        102 root    3u  IPv6 0x1234567890abcdee      0t0  TCP [::1]:22 (LISTEN)
mDNSRespo   103 root    5u  IPv4 0x1234567890abcded      0t0  UDP *:5353
";
        let root = super::ListingUser {
            is_root: true,
            name: Some("root".into()),
        };
        let listing = parse_lsof_output(text, &root);
        let got: Vec<(Protocol, &str, Option<u32>)> = listing
            .ports
            .iter()
            .map(|p| (p.protocol.clone(), p.local_addr.as_str(), p.pid))
            .collect();
        assert_eq!(
            got,
            vec![
                (Protocol::Tcp, "127.0.0.1:5432", Some(101)),
                (Protocol::Tcp, "[::1]:22", Some(102)),
                (Protocol::Udp, "*:5353", Some(103)),
            ]
        );
    }

    /// `lsof` run without root lists only the user's own sockets, so the
    /// listing is marked partial and names the user (#9211); run as root it
    /// sees every socket and is complete.
    #[cfg(any(
        target_os = "macos",
        not(any(target_os = "macos", target_os = "linux"))
    ))]
    #[test]
    fn lsof_listing_without_root_is_partial() {
        use super::{parse_lsof_output, ListingUser};
        use crate::network::types::OpenPortsPartialReason;
        let text = "\
COMMAND     PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
postgres    101 arne    7u  IPv4 0x1234567890abcdef      0t0  TCP 127.0.0.1:5432 (LISTEN)
";
        let user = ListingUser {
            is_root: false,
            name: Some("arne".into()),
        };
        let listing = parse_lsof_output(text, &user);
        assert_eq!(listing.ports.len(), 1);
        let partial = listing.partial.expect("a non-root lsof listing is partial");
        assert_eq!(partial.reason, OpenPortsPartialReason::OwnPortsOnly);
        assert_eq!(partial.user.as_deref(), Some("arne"));

        let root = ListingUser {
            is_root: true,
            name: Some("root".into()),
        };
        assert!(parse_lsof_output(text, &root).partial.is_none());
    }

    /// A `/proc` listing without root marks the sockets whose owner it could
    /// not read (#9211); with every owner read, or as root, it is complete.
    #[test]
    fn proc_listing_with_unreadable_owners_is_partial() {
        use super::{proc_partial, ListingUser};
        use crate::network::types::{OpenPort, OpenPortsPartialReason, Protocol};
        let port = |pid: Option<u32>| OpenPort {
            protocol: Protocol::Tcp,
            local_addr: "0.0.0.0:22".into(),
            pid,
            process: pid.map(|_| "sshd".to_string()),
        };
        let user = ListingUser {
            is_root: false,
            name: Some("arne".into()),
        };
        let mixed = [port(Some(7)), port(None), port(None)];
        let partial = proc_partial(&mixed, &user).expect("unowned sockets make it partial");
        assert_eq!(
            partial.reason,
            OpenPortsPartialReason::OtherUsersProcessesHidden
        );
        assert_eq!(partial.hidden_owners, 2);
        assert_eq!(partial.user.as_deref(), Some("arne"));

        assert!(proc_partial(&[port(Some(7))], &user).is_none());
        let root = ListingUser {
            is_root: true,
            name: None,
        };
        assert!(proc_partial(&mixed, &root).is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn hex_addr_ipv4() {
        // 0100007F = 127.0.0.1 (little-endian), port 0x0016 = 22
        let result = hex_addr_to_string("0100007F:0016").unwrap();
        assert_eq!(result, "127.0.0.1:22");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn hex_addr_any() {
        // 00000000 = 0.0.0.0, port 0x0050 = 80
        let result = hex_addr_to_string("00000000:0050").unwrap();
        assert_eq!(result, "0.0.0.0:80");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn hex_addr_invalid() {
        assert!(hex_addr_to_string("ZZZZ:0050").is_none());
    }
}
