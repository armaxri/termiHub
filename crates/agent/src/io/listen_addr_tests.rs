use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use super::*;

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

#[test]
fn loopback_v4_is_accepted_without_the_flag() {
    let target = parse_listen_addr("127.0.0.1:7685", false).expect("loopback accepted");
    assert_eq!(target.addr, "127.0.0.1:7685".parse::<SocketAddr>().unwrap());
    assert!(!target.remote);
}

#[test]
fn any_127_slash_8_address_is_loopback() {
    let target = parse_listen_addr("127.0.0.2:0", false).expect("127/8 accepted");
    assert!(!target.remote);
}

#[test]
fn loopback_v6_is_accepted_without_the_flag() {
    let target = parse_listen_addr("[::1]:7685", false).expect("::1 accepted");
    assert_eq!(
        target.addr,
        SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), 7685)
    );
    assert!(!target.remote);
}

#[test]
fn ipv4_mapped_loopback_counts_as_loopback() {
    let target = parse_listen_addr("[::ffff:127.0.0.1]:7685", false).expect("mapped accepted");
    assert!(!target.remote);
}

#[test]
fn localhost_resolves_to_ipv4_loopback() {
    let target = parse_listen_addr("localhost:7685", false).expect("localhost accepted");
    assert_eq!(
        target.addr,
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 7685)
    );
    assert!(!target.remote);
}

#[test]
fn port_zero_is_allowed() {
    let target = parse_listen_addr("127.0.0.1:0", false).expect("port 0 accepted");
    assert_eq!(target.addr.port(), 0);
}

#[test]
fn wildcard_is_refused_without_the_flag() {
    let err = parse_listen_addr("0.0.0.0:7685", false).unwrap_err();
    assert!(matches!(err, ListenAddrError::NonLoopback(_)), "{err:?}");
    assert!(
        err.to_string().contains(INSECURE_REMOTE_FLAG),
        "the error must name the opt-in flag: {err}"
    );
}

#[test]
fn ipv6_wildcard_is_refused_without_the_flag() {
    let err = parse_listen_addr("[::]:7685", false).unwrap_err();
    assert!(matches!(err, ListenAddrError::NonLoopback(_)), "{err:?}");
}

#[test]
fn lan_address_is_refused_without_the_flag() {
    let err = parse_listen_addr("192.168.1.10:7685", false).unwrap_err();
    assert!(matches!(err, ListenAddrError::NonLoopback(_)), "{err:?}");
}

#[test]
fn non_loopback_is_accepted_with_the_flag_and_marked_remote() {
    let target = parse_listen_addr("0.0.0.0:7685", true).expect("opt-in accepted");
    assert_eq!(target.addr, "0.0.0.0:7685".parse::<SocketAddr>().unwrap());
    assert!(target.remote);
}

#[test]
fn loopback_with_the_flag_is_not_marked_remote() {
    let target = parse_listen_addr("127.0.0.1:7685", true).expect("loopback accepted");
    assert!(!target.remote);
}

#[test]
fn hostnames_other_than_localhost_are_refused() {
    // A name would need resolving, and what it resolves to can change after
    // the check: only IP literals (and `localhost`) are taken.
    let err = parse_listen_addr("example.com:7685", true).unwrap_err();
    assert!(matches!(err, ListenAddrError::Invalid(_)), "{err:?}");
}

#[test]
fn malformed_addresses_are_refused() {
    for raw in [
        "",
        "127.0.0.1",
        "127.0.0.1:",
        "127.0.0.1:99999",
        ":7685",
        "[::1",
    ] {
        let err = parse_listen_addr(raw, true).unwrap_err();
        assert!(
            matches!(err, ListenAddrError::Invalid(_)),
            "{raw:?}: {err:?}"
        );
    }
}

#[test]
fn listen_addr_arg_defaults_when_absent() {
    assert_eq!(listen_addr_arg(&args(&["agent", "--listen"])), None);
}

#[test]
fn listen_addr_arg_skips_flags() {
    assert_eq!(
        listen_addr_arg(&args(&["agent", "--listen", "--allow-self-update"])),
        None
    );
    assert_eq!(
        listen_addr_arg(&args(&["agent", "--listen", INSECURE_REMOTE_FLAG])),
        None
    );
}

#[test]
fn listen_addr_arg_takes_the_positional_address() {
    assert_eq!(
        listen_addr_arg(&args(&[
            "agent",
            "--listen",
            "127.0.0.1:9000",
            INSECURE_REMOTE_FLAG
        ])),
        Some("127.0.0.1:9000")
    );
}

#[test]
fn insecure_remote_flag_is_detected_anywhere() {
    assert!(!insecure_remote_requested(&args(&["agent", "--listen"])));
    assert!(insecure_remote_requested(&args(&[
        "agent",
        "--listen",
        "0.0.0.0:7685",
        INSECURE_REMOTE_FLAG,
    ])));
    assert!(insecure_remote_requested(&args(&[
        "agent",
        "--listen",
        INSECURE_REMOTE_FLAG,
        "0.0.0.0:7685",
    ])));
}

#[test]
fn listen_addr_arg_finds_the_address_after_the_flag() {
    assert_eq!(
        listen_addr_arg(&args(&[
            "agent",
            "--listen",
            INSECURE_REMOTE_FLAG,
            "0.0.0.0:7685"
        ])),
        Some("0.0.0.0:7685")
    );
}
