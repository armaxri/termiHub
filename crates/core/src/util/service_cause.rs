//! Why a service does not run, as far as its row can offer a remedy (#6063).

use serde::{Deserialize, Serialize};

/// The kind of cause behind a service's reason. The reason is for reading, this
/// is for choosing the button beside it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum ServiceCause {
    /// Something else listens on its port.
    PortInUse,
    /// The agent it runs on is not connected.
    AgentOffline,
    /// The agent it runs on is connected and does not answer about it.
    AgentSilent,
    /// A password it needs is behind the locked credential store.
    StoreLocked,
    /// Its SSH connection could not be made.
    Connection,
    /// Its SSH server did not answer in time (#6028, slice 10).
    ServerSilent,
    /// Its SSH server refused the sign-in.
    SignInRefused,
    /// The host key of its SSH server is not trusted: changed, or turned down.
    HostKeyUntrusted,
    /// The host key of its SSH server is marked revoked in `known_hosts`
    /// (#7818): reviewing the key cannot help.
    HostKeyRevoked,
    /// Its SSH server did not allow the port of a remote tunnel.
    RemotePortRefused,
    /// The folder of a file server does not exist.
    FolderMissing,
    /// Its port is below 1024, which only an administrator may open on Linux
    /// (#10149).
    PortPrivileged,
    /// The address it listens on is no longer one of this computer's, as after
    /// a network change (#10149).
    AddressGone,
    /// A cause of a newer build.
    #[serde(other)]
    Other,
}

/// The reason to show for a file server whose folder is gone (#6028, slice 10).
pub fn folder_missing_reason(folder: &str) -> String {
    format!("The folder {folder} does not exist.")
}

/// Whether `text`, as an agent relayed it, says that a folder is gone. Only for
/// what an agent sends, which carries no cause; this computer looks itself.
pub fn says_folder_missing(text: &str) -> bool {
    text.contains("The folder ") && text.contains(" does not exist.")
}

/// Whether `text`, as an agent relayed it, says that a port is taken.
pub fn says_port_in_use(text: &str) -> bool {
    text.contains(" is already in use")
}

/// Whether something else already listens on TCP `host`:`port`.
pub fn tcp_port_in_use(host: &str, port: u16) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    matches!(
        std::net::TcpListener::bind((host, port)),
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse
    )
}

/// Whether something else already listens on UDP `host`:`port`.
pub fn udp_port_in_use(host: &str, port: u16) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    matches!(
        std::net::UdpSocket::bind((host, port)),
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse
    )
}

/// How many ports after a taken one [`next_free_tcp_port`] and
/// [`next_free_udp_port`] try before they give up.
const FREE_PORT_TRIES: u16 = 100;

/// The first port after `port` that TCP `host` can listen on now, for a row to
/// offer instead of a taken one (#9051); `None` when none of the next 100
/// ports is.
pub fn next_free_tcp_port(host: &str, port: u16) -> Option<u16> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    next_free(port, |next| {
        std::net::TcpListener::bind((host, next)).is_ok()
    })
}

/// The first port after `port` that UDP `host` can listen on now; see
/// [`next_free_tcp_port`].
pub fn next_free_udp_port(host: &str, port: u16) -> Option<u16> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    next_free(port, |next| std::net::UdpSocket::bind((host, next)).is_ok())
}

fn next_free(port: u16, free: impl Fn(u16) -> bool) -> Option<u16> {
    (1..=FREE_PORT_TRIES)
        .map_while(|step| port.checked_add(step))
        .find(|&next| free(next))
}

/// Ports below this one need administrator rights on Linux (#10149).
pub const FIRST_UNPRIVILEGED_PORT: u16 = 1024;

/// How far a privileged port moves for the one offered instead: 80 becomes
/// 8080, 443 becomes 8443, as people usually pick (#10149).
const UNPRIVILEGED_SHIFT: u16 = 8000;

/// The cause behind a listener on `port` that could not open with `error`,
/// when a row has a remedy for it (#6063, #10149): taken, a privileged port,
/// or an address this computer no longer has.
pub fn bind_failure_cause(error: &std::io::Error, port: u16) -> Option<ServiceCause> {
    use std::io::ErrorKind;
    match error.kind() {
        ErrorKind::AddrInUse => Some(ServiceCause::PortInUse),
        ErrorKind::PermissionDenied if port < FIRST_UNPRIVILEGED_PORT => {
            Some(ServiceCause::PortPrivileged)
        }
        ErrorKind::AddrNotAvailable => Some(ServiceCause::AddressGone),
        _ => None,
    }
}

/// Why TCP `host`:`port` cannot be listened on now; `None` when it can.
pub fn tcp_bind_error(host: &str, port: u16) -> Option<std::io::Error> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    std::net::TcpListener::bind((host, port)).err()
}

/// Why UDP `host`:`port` cannot be listened on now; `None` when it can.
pub fn udp_bind_error(host: &str, port: u16) -> Option<std::io::Error> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    std::net::UdpSocket::bind((host, port)).err()
}

/// The first port from which [`unprivileged_free_tcp_port`] and
/// [`unprivileged_free_udp_port`] look for one instead of privileged `port`.
fn unprivileged_from(port: u16) -> u16 {
    if port < FIRST_UNPRIVILEGED_PORT {
        port + UNPRIVILEGED_SHIFT
    } else {
        port
    }
}

/// A port TCP `host` can listen on now instead of privileged `port`, for a
/// row to offer (#10149): 8080 for 80 when it is free, else the next free one
/// after it.
pub fn unprivileged_free_tcp_port(host: &str, port: u16) -> Option<u16> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    next_free(unprivileged_from(port) - 1, |next| {
        std::net::TcpListener::bind((host, next)).is_ok()
    })
}

/// A port UDP `host` can listen on now instead of privileged `port`; see
/// [`unprivileged_free_tcp_port`].
pub fn unprivileged_free_udp_port(host: &str, port: u16) -> Option<u16> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    next_free(unprivileged_from(port) - 1, |next| {
        std::net::UdpSocket::bind((host, next)).is_ok()
    })
}

/// The reason to show for a privileged port on this computer (#10149).
pub fn port_privileged_reason(port: u16) -> String {
    format!("Port {port} needs administrator rights on this computer.")
}

/// The reason to show for an address this computer no longer has (#10149).
pub fn address_gone_reason(host: &str) -> String {
    format!("This computer no longer has the address {host}.")
}

/// The reason to show, on the machine that tried it, for a listener on
/// `host`:`port` that could not open for `cause` (#10149, #10161): a desktop
/// for a service on this computer, an agent for one on its own. `None` for a
/// cause that is not about a listener.
pub fn bind_failure_reason(cause: ServiceCause, host: &str, port: u16) -> Option<String> {
    match cause {
        ServiceCause::PortInUse => Some(port_in_use_reason(port)),
        ServiceCause::PortPrivileged => Some(port_privileged_reason(port)),
        ServiceCause::AddressGone => Some(address_gone_reason(host)),
        _ => None,
    }
}

/// Whether a listener that could not open for `cause` has a port to offer
/// instead: a taken or a privileged one does, a gone address does not.
pub fn bind_failure_offers_port(cause: ServiceCause) -> bool {
    matches!(
        cause,
        ServiceCause::PortInUse | ServiceCause::PortPrivileged
    )
}

/// The reason to show for a taken port.
pub fn port_in_use_reason(port: u16) -> String {
    format!("Port {port} is already in use. Choose another one, or stop what uses it.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_taken_port_is_told_from_a_free_one_and_from_another_failure() {
        let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let taken = tcp.local_addr().unwrap().port();
        assert!(tcp_port_in_use("127.0.0.1", taken));
        drop(tcp);
        let udp = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        assert!(udp_port_in_use(
            "127.0.0.1",
            udp.local_addr().unwrap().port()
        ));
        assert!(!udp_port_in_use("127.0.0.1", 0));
        assert!(!tcp_port_in_use("[::1]", 0));
        // Not an address of this machine: no port is taken there.
        assert!(!tcp_port_in_use("192.0.2.1", taken));
        assert!(!tcp_port_in_use("no such host.invalid", 80));
    }

    /// The port a row offers instead of a taken one is the next one that can
    /// listen now (#9051).
    /// Asks `next_free` for the port after `taken` and binds it with `bind`.
    /// The offered port is free when it is found, not reserved: another test
    /// or process can take it before the bind (run 52060321434). Such a lost
    /// race asks again from the port it lost, a few times; every offer must
    /// still come after `taken`.
    fn bind_offered<S>(
        taken: u16,
        next_free: impl Fn(u16) -> Option<u16>,
        bind: impl Fn(u16) -> std::io::Result<S>,
    ) -> (u16, S) {
        let mut after = taken;
        for _ in 0..5 {
            let free = next_free(after).expect("a free port");
            assert!(free > after, "{free} after {after}");
            match bind(free) {
                Ok(socket) => return (free, socket),
                Err(_) => after = free,
            }
        }
        panic!("every port offered after {taken} was taken before it could be bound");
    }

    /// The port a row offers instead of a taken one is the next one that can
    /// listen now (#9051).
    #[test]
    fn the_next_free_port_skips_taken_ones() {
        let first = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let taken = first.local_addr().unwrap().port();
        let (free, _held) = bind_offered(
            taken,
            |after| next_free_tcp_port("127.0.0.1", after),
            |port| std::net::TcpListener::bind(("127.0.0.1", port)),
        );
        assert!(free > taken, "{free} after {taken}");
        let udp = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let taken = udp.local_addr().unwrap().port();
        let (free, _held) = bind_offered(
            taken,
            |after| next_free_udp_port("127.0.0.1", after),
            |port| std::net::UdpSocket::bind(("127.0.0.1", port)),
        );
        assert!(free > taken, "{free} after {taken}");
        // Taken ports are skipped; there is none after the last.
        assert_eq!(next_free(8080, |p| p > 8082), Some(8083));
        assert_eq!(next_free(65535, |_| true), None);
        assert_eq!(next_free(8080, |_| false), None);
        // Not an address of this machine: nothing can listen there.
        assert_eq!(next_free_tcp_port("192.0.2.1", 8080), None);
    }

    /// A listener that cannot open says why by the error's kind, which no
    /// language changes (#10149). The OS errors are made, not provoked: no
    /// test needs root or a vanished address.
    #[test]
    fn a_bind_error_is_read_for_its_cause() {
        use std::io::{Error, ErrorKind};
        let cause = |kind: ErrorKind, port| bind_failure_cause(&Error::from(kind), port);
        assert_eq!(
            cause(ErrorKind::AddrInUse, 8080),
            Some(ServiceCause::PortInUse)
        );
        assert_eq!(
            cause(ErrorKind::PermissionDenied, 80),
            Some(ServiceCause::PortPrivileged)
        );
        assert_eq!(
            cause(ErrorKind::PermissionDenied, 1023),
            Some(ServiceCause::PortPrivileged)
        );
        // Denied above 1023 is not about administrator rights.
        assert_eq!(cause(ErrorKind::PermissionDenied, 1024), None);
        assert_eq!(
            cause(ErrorKind::AddrNotAvailable, 8080),
            Some(ServiceCause::AddressGone)
        );
        assert_eq!(cause(ErrorKind::Other, 80), None);
        // The raw numbers the systems give (EACCES, EADDRNOTAVAIL) read the same.
        let raw = |code, port| bind_failure_cause(&Error::from_raw_os_error(code), port);
        #[cfg(unix)]
        assert_eq!(raw(13, 443), Some(ServiceCause::PortPrivileged));
        #[cfg(target_os = "linux")]
        assert_eq!(raw(99, 8080), Some(ServiceCause::AddressGone));
        #[cfg(target_os = "macos")]
        assert_eq!(raw(49, 8080), Some(ServiceCause::AddressGone));
        #[cfg(windows)]
        {
            assert_eq!(raw(10013, 443), Some(ServiceCause::PortPrivileged));
            assert_eq!(raw(10049, 8080), Some(ServiceCause::AddressGone));
        }
    }

    #[test]
    fn a_bind_error_is_probed_and_a_free_unprivileged_port_offered() {
        let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let taken = tcp.local_addr().unwrap().port();
        let error = tcp_bind_error("127.0.0.1", taken).expect("taken");
        assert_eq!(error.kind(), std::io::ErrorKind::AddrInUse);
        // Not an address of this machine.
        let gone = tcp_bind_error("192.0.2.1", 8080).expect("not ours");
        assert_eq!(
            bind_failure_cause(&gone, 8080),
            Some(ServiceCause::AddressGone)
        );
        assert!(udp_bind_error("192.0.2.1", 8080).is_some());
        assert!(tcp_bind_error("127.0.0.1", 0).is_none());
        // 80 offers 8080 and onwards, never a port below 1024.
        assert_eq!(unprivileged_from(80), 8080);
        assert_eq!(unprivileged_from(443), 8443);
        assert_eq!(unprivileged_from(1023), 9023);
        let offered = unprivileged_free_tcp_port("127.0.0.1", 80).expect("a free port");
        assert!((8080..=8180).contains(&offered), "{offered}");
        let offered = unprivileged_free_udp_port("127.0.0.1", 69).expect("a free port");
        assert!((8069..=8169).contains(&offered), "{offered}");
        assert_eq!(unprivileged_free_tcp_port("192.0.2.1", 80), None);
        assert_eq!(
            port_privileged_reason(80),
            "Port 80 needs administrator rights on this computer."
        );
        assert_eq!(
            address_gone_reason("192.168.1.20"),
            "This computer no longer has the address 192.168.1.20."
        );
    }

    /// Each bind cause has its sentence and says whether a port is offered;
    /// other causes have neither (#10161).
    #[test]
    fn a_bind_cause_has_its_words_and_its_offer() {
        assert_eq!(
            bind_failure_reason(ServiceCause::PortPrivileged, "0.0.0.0", 80).as_deref(),
            Some("Port 80 needs administrator rights on this computer.")
        );
        assert_eq!(
            bind_failure_reason(ServiceCause::AddressGone, "10.0.0.7", 8080).as_deref(),
            Some("This computer no longer has the address 10.0.0.7.")
        );
        assert_eq!(
            bind_failure_reason(ServiceCause::PortInUse, "127.0.0.1", 2121),
            Some(port_in_use_reason(2121))
        );
        assert_eq!(
            bind_failure_reason(ServiceCause::FolderMissing, "127.0.0.1", 2121),
            None
        );
        assert!(bind_failure_offers_port(ServiceCause::PortInUse));
        assert!(bind_failure_offers_port(ServiceCause::PortPrivileged));
        assert!(!bind_failure_offers_port(ServiceCause::AddressGone));
    }

    #[test]
    fn what_an_agent_says_is_read_for_its_cause() {
        assert!(says_folder_missing(&folder_missing_reason("/srv/fw")));
        assert!(says_folder_missing(
            "Not started: its agent could not start it: The folder ~/fw does not exist."
        ));
        assert!(!says_folder_missing("The folder is fine."));
        assert!(!says_folder_missing("Port 8080 does not exist."));
        assert!(says_port_in_use(&port_in_use_reason(8080)));
        assert!(!says_port_in_use("Port 8080 cannot be opened: denied"));
    }

    #[test]
    fn the_wire_names_are_stable_and_a_newer_cause_still_reads() {
        for (cause, wire) in [
            (ServiceCause::PortInUse, "\"portInUse\""),
            (ServiceCause::AgentOffline, "\"agentOffline\""),
            (ServiceCause::AgentSilent, "\"agentSilent\""),
            (ServiceCause::StoreLocked, "\"storeLocked\""),
            (ServiceCause::Connection, "\"connection\""),
            (ServiceCause::ServerSilent, "\"serverSilent\""),
            (ServiceCause::SignInRefused, "\"signInRefused\""),
            (ServiceCause::HostKeyUntrusted, "\"hostKeyUntrusted\""),
            (ServiceCause::HostKeyRevoked, "\"hostKeyRevoked\""),
            (ServiceCause::RemotePortRefused, "\"remotePortRefused\""),
            (ServiceCause::FolderMissing, "\"folderMissing\""),
            (ServiceCause::PortPrivileged, "\"portPrivileged\""),
            (ServiceCause::AddressGone, "\"addressGone\""),
        ] {
            assert_eq!(serde_json::to_string(&cause).unwrap(), wire);
            assert_eq!(serde_json::from_str::<ServiceCause>(wire).unwrap(), cause);
        }
        let newer: ServiceCause = serde_json::from_str("\"diskFull\"").unwrap();
        assert_eq!(newer, ServiceCause::Other);
    }
}
