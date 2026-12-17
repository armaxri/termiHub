//! Translation of the common `~/.ssh/config` `ProxyCommand` forms into routes
//! termiHub runs natively (#7857), for the `~/.ssh/config` import
//! ([`super::ssh_config_import`]):
//!
//! - `ssh -W %h:%p [opts] <host>` is the pre-`ProxyJump` way to write a jump
//!   host, so it becomes a jump-host chain.
//! - `nc -X 5|4|connect -x proxy[:port] %h %p` and
//!   `ncat --proxy proxy[:port] --proxy-type … %h %p` become the SSH
//!   connection's own outbound **Proxy** settings.
//!
//! Anything else (`cloudflared`, `aws ssm`, plain `nc %h %p`, shell pipelines,
//! extra options that change the route) is left untranslated, and the import
//! keeps warning that it can't run it.

use serde::Serialize;

/// What a `ProxyCommand` translates to (#7857), when termiHub can do the same
/// thing natively.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProxyCommandRoute {
    /// `ssh -W %h:%p [opts] <host>`: a jump-host chain. Each entry is one hop,
    /// outermost first (the `-J` hops, then the destination).
    Jump(Vec<JumpHop>),
    /// `nc -X … -x proxy:port %h %p` / `ncat --proxy …`: the SSH connection's
    /// own outbound proxy.
    Proxy(ImportedProxy),
}

/// One hop of a translated `ssh -W` command: a `ProxyJump`-style spec
/// (`[user@]host[:port]`) plus the command's own `-i` key, if any.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JumpHop {
    /// The hop as a `ProxyJump` spec: `[user@]host[:port]`.
    pub spec: String,
    /// The command's `-i` identity file, which wins over the hop's stanza.
    pub key_path: Option<String>,
}

/// An outbound proxy translated from a `ProxyCommand` (#7857), in the shape of
/// the SSH connection's **Proxy** settings rows (`proxyType`, `proxyHost`,
/// `proxyPort`, `proxyUsername`).
///
/// Generated to TypeScript as `SshConfigImportProxy` via ts-rs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(
    test,
    ts(
        export,
        export_to = "../../src/types/generated/",
        rename = "SshConfigImportProxy"
    )
)]
#[serde(rename_all = "camelCase")]
pub struct ImportedProxy {
    /// `"socks4"`, `"socks5"` or `"http"` — the values of the `proxyType` select.
    pub proxy_type: String,
    pub host: String,
    pub port: u16,
    /// The proxy user (`nc -P user`), omitted when none is given.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub username: Option<String>,
}

/// The program a command token names, without any directory (`/usr/bin/ssh` →
/// `ssh`).
fn program_name(token: &str) -> &str {
    token.rsplit('/').next().unwrap_or(token)
}

/// Split a `ProxyCommand` into words, or `None` when it uses shell syntax this
/// translation does not model (quotes, escapes, pipes, redirects, `;`, `$`…).
/// A leading `exec` is dropped, as the shell would.
fn proxy_command_words(cmd: &str) -> Option<Vec<&str>> {
    const SHELL: &[char] = &[
        '"', '\'', '\\', '|', '&', ';', '<', '>', '$', '`', '(', ')', '{', '}',
    ];
    if cmd.contains(SHELL) {
        return None;
    }
    let mut words: Vec<&str> = cmd.split_whitespace().collect();
    if words.first() == Some(&"exec") {
        words.remove(0);
    }
    (!words.is_empty()).then_some(words)
}

/// Translate a `ProxyCommand` into a native termiHub route (#7857), or `None`
/// when it is anything other than the `ssh -W` or `nc -X` / `ncat --proxy`
/// forms — those keep the "isn't supported" warning.
pub fn translate_proxy_command(cmd: &str) -> Option<ProxyCommandRoute> {
    let words = proxy_command_words(cmd)?;
    let (program, args) = words.split_first()?;
    match program_name(program) {
        "ssh" => translate_ssh_w(args).map(ProxyCommandRoute::Jump),
        "nc" | "netcat" => translate_nc(args).map(ProxyCommandRoute::Proxy),
        "ncat" => translate_ncat(args).map(ProxyCommandRoute::Proxy),
        _ => None,
    }
}

/// `ssh -W %h:%p [-q] [-p port] [-l user] [-i key] [-J hops] [user@]host`.
/// Options may come before or after the destination, as `ssh` allows; any
/// other option, a remote command, or a `-W` target other than `%h:%p` makes
/// the command untranslatable.
fn translate_ssh_w(args: &[&str]) -> Option<Vec<JumpHop>> {
    // Flags without an argument that do not change where the hop goes.
    const NO_ARG_FLAGS: &str = "qTtAaxXYNnCv46Kk";
    let mut forward = None;
    let mut port = None;
    let mut user = None;
    let mut key = None;
    let mut jumps: Vec<&str> = Vec::new();
    let mut destination = None;

    let mut i = 0;
    while i < args.len() {
        let arg = args[i];
        i += 1;
        let Some(opts) = arg.strip_prefix('-').filter(|o| !o.is_empty()) else {
            if destination.replace(arg).is_some() {
                return None; // a remote command after the destination
            }
            continue;
        };
        let mut chars = opts.char_indices();
        while let Some((at, flag)) = chars.next() {
            if NO_ARG_FLAGS.contains(flag) {
                continue;
            }
            // An option with an argument: the rest of this word, else the next.
            let attached = &opts[at + flag.len_utf8()..];
            let value = if attached.is_empty() {
                let next = *args.get(i)?;
                i += 1;
                next
            } else {
                attached
            };
            match flag {
                'W' => forward = Some(value),
                'p' => port = Some(value.parse::<u16>().ok()?),
                'l' => user = Some(value),
                'i' => key = Some(value),
                'J' => jumps.extend(value.split(',').filter(|s| !s.is_empty())),
                _ => return None,
            }
            break;
        }
    }

    if !matches!(forward?, "%h:%p" | "[%h]:%p") {
        return None;
    }
    let destination = destination?;
    if destination.contains('%') || destination.starts_with("ssh://") {
        return None;
    }
    // `user@host` in the destination wins over `-l`, as in OpenSSH.
    let (dest_user, dest_host) = match destination.split_once('@') {
        Some((u, h)) => (Some(u), h),
        None => (user, destination),
    };
    if dest_host.is_empty() {
        return None;
    }
    let mut spec = String::new();
    if let Some(u) = dest_user {
        spec.push_str(u);
        spec.push('@');
    }
    spec.push_str(dest_host);
    if let Some(p) = port {
        spec.push(':');
        spec.push_str(&p.to_string());
    }

    let mut hops: Vec<JumpHop> = jumps
        .into_iter()
        .map(|j| JumpHop {
            spec: j.to_string(),
            key_path: None,
        })
        .collect();
    hops.push(JumpHop {
        spec,
        key_path: key.map(str::to_string),
    });
    Some(hops)
}

/// Split `host[:port]` (`[v6]:port` too) into its parts; `None` for an empty
/// host or a port that isn't a number.
fn proxy_host_port(value: &str) -> Option<(String, Option<u16>)> {
    if let Some(rest) = value.strip_prefix('[') {
        let (host, tail) = rest.split_once(']')?;
        let port = match tail.strip_prefix(':') {
            Some(p) => Some(p.parse().ok()?),
            None if tail.is_empty() => None,
            None => return None,
        };
        return (!host.is_empty()).then(|| (host.to_string(), port));
    }
    let (host, port) = match value.split_once(':') {
        Some((h, p)) => (h, Some(p.parse().ok()?)),
        None => (value, None),
    };
    (!host.is_empty()).then(|| (host.to_string(), port))
}

/// Build the proxy, filling in the port the command itself would use when it
/// names none (1080 for SOCKS, 3128 for HTTP CONNECT — the `nc`/`ncat`
/// defaults).
fn imported_proxy(proxy_type: &str, value: &str, username: Option<&str>) -> Option<ImportedProxy> {
    let (host, port) = proxy_host_port(value)?;
    let default_port = if proxy_type == "http" { 3128 } else { 1080 };
    Some(ImportedProxy {
        proxy_type: proxy_type.to_string(),
        host,
        port: port.filter(|p| *p != 0).unwrap_or(default_port),
        username: username.map(str::to_string),
    })
}

/// Whether the positional arguments are exactly the target `%h %p`.
fn targets_host_and_port(positional: &[&str]) -> bool {
    matches!(positional, ["%h", "%p"] | ["[%h]", "%p"])
}

/// OpenBSD `nc -X 5|4|connect -x proxy[:port] [-P user] %h %p`. Without `-X`,
/// `nc` speaks SOCKS5.
fn translate_nc(args: &[&str]) -> Option<ImportedProxy> {
    let mut protocol = None;
    let mut proxy = None;
    let mut user = None;
    let mut positional = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let arg = args[i];
        i += 1;
        let Some(flag) = arg.strip_prefix('-').filter(|f| !f.is_empty()) else {
            positional.push(arg);
            continue;
        };
        let (name, attached) = flag.split_at(1);
        let value = if attached.is_empty() {
            let next = *args.get(i)?;
            i += 1;
            next
        } else {
            attached
        };
        match name {
            "X" => protocol = Some(value),
            "x" => proxy = Some(value),
            "P" => user = Some(value),
            // `-w timeout` only bounds the connect; it doesn't change the route.
            "w" => {}
            _ => return None,
        }
    }
    if !targets_host_and_port(&positional) {
        return None;
    }
    let proxy_type = match protocol.map(str::to_ascii_lowercase).as_deref() {
        None | Some("5") => "socks5",
        Some("4") => "socks4",
        Some("connect") => "http",
        Some(_) => return None,
    };
    imported_proxy(proxy_type, proxy?, user)
}

/// Nmap `ncat --proxy proxy[:port] [--proxy-type socks4|socks5|http] %h %p`
/// (also `--opt=value`). Without `--proxy-type`, `ncat` speaks HTTP CONNECT.
/// `--proxy-auth` carries a password the import can't store, so it is not
/// translated.
fn translate_ncat(args: &[&str]) -> Option<ImportedProxy> {
    let mut proxy_type = None;
    let mut proxy = None;
    let mut positional = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let arg = args[i];
        i += 1;
        let Some(long) = arg.strip_prefix("--") else {
            if arg.starts_with('-') {
                return None;
            }
            positional.push(arg);
            continue;
        };
        let (name, value) = match long.split_once('=') {
            Some((n, v)) => (n, v),
            None => {
                let next = *args.get(i)?;
                i += 1;
                (long, next)
            }
        };
        match name {
            "proxy" => proxy = Some(value),
            "proxy-type" => proxy_type = Some(value),
            _ => return None,
        }
    }
    if !targets_host_and_port(&positional) {
        return None;
    }
    let proxy_type = match proxy_type.map(str::to_ascii_lowercase).as_deref() {
        None | Some("http") => "http",
        Some("socks4") => "socks4",
        Some("socks5") => "socks5",
        Some(_) => return None,
    };
    imported_proxy(proxy_type, proxy?, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jump_specs(cmd: &str) -> Vec<String> {
        match translate_proxy_command(cmd) {
            Some(ProxyCommandRoute::Jump(hops)) => hops.into_iter().map(|h| h.spec).collect(),
            other => panic!("{cmd}: expected a jump route, got {other:?}"),
        }
    }

    fn proxy(cmd: &str) -> ImportedProxy {
        match translate_proxy_command(cmd) {
            Some(ProxyCommandRoute::Proxy(p)) => p,
            other => panic!("{cmd}: expected a proxy route, got {other:?}"),
        }
    }

    fn socks(proxy_type: &str, host: &str, port: u16) -> ImportedProxy {
        ImportedProxy {
            proxy_type: proxy_type.to_string(),
            host: host.to_string(),
            port,
            username: None,
        }
    }

    #[test]
    fn ssh_w_forms_become_jump_hops() {
        for (cmd, want) in [
            ("ssh -W %h:%p bastion", vec!["bastion"]),
            ("ssh -W [%h]:%p bastion", vec!["bastion"]),
            ("ssh -q -W %h:%p bastion", vec!["bastion"]),
            ("ssh -qW %h:%p bastion", vec!["bastion"]),
            ("ssh -W%h:%p bastion", vec!["bastion"]),
            ("ssh bastion -W %h:%p", vec!["bastion"]),
            ("exec ssh -W %h:%p bastion", vec!["bastion"]),
            ("/usr/bin/ssh -W %h:%p bastion", vec!["bastion"]),
            ("ssh -W %h:%p -p 2201 bastion", vec!["bastion:2201"]),
            ("ssh -W %h:%p -l carol bastion", vec!["carol@bastion"]),
            ("ssh -W %h:%p carol@bastion", vec!["carol@bastion"]),
            // `user@` in the destination wins over `-l`, as in OpenSSH.
            ("ssh -l dave -W %h:%p carol@bastion", vec!["carol@bastion"]),
            (
                "ssh -J edge,mid -W %h:%p bastion",
                vec!["edge", "mid", "bastion"],
            ),
        ] {
            assert_eq!(jump_specs(cmd), want, "{cmd}");
        }
    }

    #[test]
    fn ssh_w_identity_file_rides_on_the_destination_hop() {
        let Some(ProxyCommandRoute::Jump(hops)) =
            translate_proxy_command("ssh -i /keys/id_b -J edge -W %h:%p bastion")
        else {
            panic!("expected a jump route");
        };
        assert_eq!(hops[0].key_path, None);
        assert_eq!(hops[1].key_path.as_deref(), Some("/keys/id_b"));
    }

    #[test]
    fn nc_x_forms_become_proxy_settings() {
        assert_eq!(
            proxy("nc -X 5 -x proxy:1080 %h %p"),
            socks("socks5", "proxy", 1080)
        );
        assert_eq!(
            proxy("nc -X 4 -x proxy:9050 %h %p"),
            socks("socks4", "proxy", 9050)
        );
        assert_eq!(
            proxy("nc -X connect -x proxy:8080 %h %p"),
            socks("http", "proxy", 8080)
        );
        // No `-X`: OpenBSD nc speaks SOCKS5. No port: nc's own defaults.
        assert_eq!(proxy("nc -x proxy %h %p"), socks("socks5", "proxy", 1080));
        assert_eq!(
            proxy("nc -X connect -x proxy %h %p"),
            socks("http", "proxy", 3128)
        );
        assert_eq!(
            proxy("/usr/bin/nc -w 30 -X5 -xproxy:1081 %h %p"),
            socks("socks5", "proxy", 1081)
        );
        assert_eq!(
            proxy("nc -X 5 -x [2001:db8::1]:1080 %h %p"),
            socks("socks5", "2001:db8::1", 1080)
        );
        let with_user = proxy("nc -X 5 -x proxy:1080 -P alice %h %p");
        assert_eq!(with_user.username.as_deref(), Some("alice"));
    }

    #[test]
    fn ncat_proxy_forms_become_proxy_settings() {
        assert_eq!(
            proxy("ncat --proxy proxy:1080 --proxy-type socks5 %h %p"),
            socks("socks5", "proxy", 1080)
        );
        assert_eq!(
            proxy("ncat --proxy=proxy:1080 --proxy-type=socks4 %h %p"),
            socks("socks4", "proxy", 1080)
        );
        // No `--proxy-type`: ncat speaks HTTP CONNECT.
        assert_eq!(
            proxy("ncat --proxy proxy %h %p"),
            socks("http", "proxy", 3128)
        );
    }

    #[test]
    fn other_commands_are_not_translated() {
        for cmd in [
            "cloudflared access ssh --hostname %h",
            "aws ssm start-session --target %h",
            "nc %h %p",
            "nc -X 5 -x proxy:1080 bastion 22",
            "nc -X 5 -x proxy:notaport %h %p",
            "nc -X 9 -x proxy:1080 %h %p",
            "nc -X 5 -x proxy:1080 -s 10.0.0.1 %h %p",
            "ncat --proxy proxy:1080 --proxy-auth bob:secret %h %p",
            "ncat --proxy proxy:1080 --proxy-type socks9 %h %p",
            "ssh bastion",
            "ssh -W %h:%p",
            "ssh -W bastion:22 jump",
            "ssh -W %h:%p bastion nc %h %p",
            "ssh -o StrictHostKeyChecking=no -W %h:%p bastion",
            "ssh -W %h:%p -p notaport bastion",
            "ssh -W %h:%p %r@bastion",
            "ssh -W %h:%p bastion | tee log",
            "ssh -W %h:%p \"bastion\"",
            "sh -c 'ssh -W %h:%p bastion'",
            "",
            "exec",
        ] {
            assert_eq!(translate_proxy_command(cmd), None, "{cmd}");
        }
    }
}
