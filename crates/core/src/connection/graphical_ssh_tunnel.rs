//! The **SSH route** of the graphical connection types (VNC #1681, RDP #4865):
//! reaching the server through one or more SSH jump hosts (#9101). Telnet
//! reads the same chain (#9147, `backends::telnet`); it never had the old
//! tunnel rows below.
//!
//! A graphical connection can reach its server through an SSH local forward —
//! what `ssh -L` does — instead of a direct TCP connect. The route is the same
//! **Jump host** chain an SSH connection uses: the settings key `proxyJump`
//! (legacy alias `jumpHosts`), a list of [`JumpHostConfig`] hops ordered
//! outermost → innermost, each inline or a saved SSH connection the desktop
//! layer resolves to inline fields before the settings reach core. The editor
//! renders one shared Jump host section for every type that has it, so there is
//! no schema group here. The innermost hop is the SSH server the forward runs
//! on; the outer hops are its own `proxy_jump` chain ([`SshConfig::proxy_jump`]).
//! The connection's own Proxy rows
//! ([`DIRECT_PROXY_KEYS`](crate::connection::proxy_settings::DIRECT_PROXY_KEYS))
//! then apply to the
//! first hop, as they do for an SSH connection.
//!
//! **Saved connections from before #9101** carry the old one-hop "SSH tunnel"
//! rows instead: `useSshTunnel`, `sshHost`, `sshPort`, `sshUsername`,
//! `sshAuthMethod`, `sshKeyPath`, `sshPassword` and the `sshProxy*` rows
//! ([`SSH_TUNNEL_PROXY_KEYS`], #4887). They still connect exactly as before
//! while `useSshTunnel` is on and there is no `proxyJump` chain. The editor
//! migrates them on read into a one-hop chain and drops `useSshTunnel`; the
//! other old rows stay, inert, so the secrets saved for them keep meaning
//! something: a hop with no password whose identity (`user@host:port`) is the
//! old SSH host's takes the saved `sshPassword`, and a Proxy row set with no
//! password on the old proxy's host and port takes the saved
//! `sshProxyPassword`. Nothing saved is rewritten or lost.
//!
//! The tunnel itself (the authenticated SSH session plus the loopback
//! forwarder) is `backends::ssh_tunnel`, compiled only with the `ssh` feature;
//! this module carries no SSH dependency, so the RDP sidecar's slim core build
//! can still parse the settings.
//!
//! Secrets: the hop passwords, [`SshTunnelSettings::ssh_password`] and both
//! proxy passwords are credential-store secrets (#4289) filled in only at
//! connect time. `Debug` redacts them.

use serde::{Deserialize, Deserializer};

use crate::config::{JumpHostConfig, SshConfig, SshProxyConfig};
use crate::connection::proxy_settings::{
    parse_proxy_with_keys, DirectProxy, SSH_TUNNEL_PROXY_KEYS,
};

/// The boolean settings key that turned the old one-hop tunnel on.
pub const USE_SSH_TUNNEL_KEY: &str = "useSshTunnel";

/// The settings key of the route's jump-host chain, shared with the SSH type.
pub const ROUTE_KEY: &str = "proxyJump";

/// The value the editor derives for visibility conditions while the Jump host
/// section has hops (`true`), like `<key>.host` for a saved-connection field
/// (#4194). Core never derives it.
pub const ROUTE_ENABLED_VALUE: &str = "proxyJump.enabled";

/// The value the editor derives for conditions and notice placeholders: the
/// innermost jump host's host name (a saved connection's own host). Core
/// never derives it.
pub const ROUTE_HOST_VALUE: &str = "proxyJump.host";

/// Default SSH gateway port.
pub const DEFAULT_SSH_TUNNEL_PORT: u16 = 22;

/// The outbound proxy of an old SSH tunnel's SSH hop (#4887), parsed from
/// the [`SSH_TUNNEL_PROXY_KEYS`] rows; `None` for a direct connection.
///
/// Its `Deserialize` reads the whole settings object, so a config struct
/// takes it with `#[serde(flatten)]` next to its other fields. `Debug` redacts
/// the password (see [`SshProxyConfig`]).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SshTunnelProxy(pub Option<SshProxyConfig>);

impl<'de> Deserialize<'de> for SshTunnelProxy {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let settings = serde_json::Value::deserialize(deserializer)?;
        Ok(Self(parse_proxy_with_keys(
            &settings,
            &SSH_TUNNEL_PROXY_KEYS,
        )))
    }
}

/// Read a route's hops. A hop that only references a saved connection
/// (`connectionId`) and has not been resolved to inline fields yet is kept
/// with its reference and an empty host, so settings parsed before the
/// desktop layer resolves them still parse; establishing the route refuses it.
pub fn deserialize_route_hops<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<JumpHostConfig>, D::Error> {
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    let Some(serde_json::Value::Array(hops)) = value else {
        return Ok(Vec::new());
    };
    hops.into_iter()
        .map(|hop| {
            let reference = hop
                .get("connectionId")
                .and_then(serde_json::Value::as_str)
                .filter(|id| !id.is_empty())
                .map(str::to_owned);
            match serde_json::from_value::<JumpHostConfig>(hop) {
                Ok(parsed) => Ok(parsed),
                Err(_) if reference.is_some() => Ok(JumpHostConfig {
                    connection_id: reference,
                    ..JumpHostConfig::default()
                }),
                Err(e) => Err(serde::de::Error::custom(format!("invalid jump host: {e}"))),
            }
        })
        .collect()
}

/// The SSH route settings of a graphical connection: the shared jump-host
/// chain, plus the old one-hop tunnel rows of connections saved before #9101.
///
/// Parsed from the same settings object as the protocol config; unknown keys
/// are ignored, so it reads only its own rows.
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SshTunnelSettings {
    /// The route's jump hosts, outermost → innermost (`proxyJump`, #9101).
    /// Non-empty means the server is reached through them; it wins over the
    /// old tunnel rows below.
    #[serde(alias = "jumpHosts", deserialize_with = "deserialize_route_hops")]
    pub proxy_jump: Vec<JumpHostConfig>,
    /// The connection's own Proxy rows: with a route, the first hop is dialed
    /// through them, as for an SSH connection.
    #[serde(flatten)]
    pub route_proxy: DirectProxy,
    /// Old tunnel: connect through an SSH tunnel when `true`.
    pub use_ssh_tunnel: bool,
    /// Old tunnel: SSH gateway host.
    pub ssh_host: String,
    /// Old tunnel: SSH gateway port.
    pub ssh_port: u16,
    /// Old tunnel: SSH gateway username.
    pub ssh_username: String,
    /// Old tunnel: SSH gateway authentication method: `"password"`, `"key"`,
    /// or `"agent"`. Empty is treated as `"password"` (connections saved
    /// before key/agent auth existed).
    pub ssh_auth_method: String,
    /// Old tunnel: private key file when the auth method is `"key"`.
    pub ssh_key_path: Option<String>,
    /// Old tunnel: SSH gateway password; doubles as the key passphrase for
    /// `"key"`, ignored for `"agent"`.
    pub ssh_password: String,
    /// Old tunnel: outbound proxy for the SSH hop (#4887).
    #[serde(flatten)]
    pub ssh_proxy: SshTunnelProxy,
}

impl Default for SshTunnelSettings {
    fn default() -> Self {
        Self {
            proxy_jump: Vec::new(),
            route_proxy: DirectProxy::default(),
            use_ssh_tunnel: false,
            ssh_host: String::new(),
            ssh_port: DEFAULT_SSH_TUNNEL_PORT,
            ssh_username: String::new(),
            ssh_auth_method: "password".to_string(),
            ssh_key_path: None,
            ssh_password: String::new(),
            ssh_proxy: SshTunnelProxy::default(),
        }
    }
}

impl std::fmt::Debug for SshTunnelSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let hops: Vec<String> = self
            .proxy_jump
            .iter()
            .map(|h| format!("{}@{}:{}", h.username, h.host, h.port))
            .collect();
        f.debug_struct("SshTunnelSettings")
            .field("proxy_jump", &hops)
            .field("route_proxy", &self.route_proxy)
            .field("use_ssh_tunnel", &self.use_ssh_tunnel)
            .field("ssh_host", &self.ssh_host)
            .field("ssh_port", &self.ssh_port)
            .field("ssh_username", &self.ssh_username)
            .field("ssh_auth_method", &self.ssh_auth_method)
            .field("ssh_key_path", &self.ssh_key_path)
            .field(
                "ssh_password",
                &if self.ssh_password.is_empty() {
                    ""
                } else {
                    "<redacted>"
                },
            )
            .field("ssh_proxy", &self.ssh_proxy)
            .finish()
    }
}

/// The identity of a hop, `user@host:port`, as the credential store keys an
/// inline hop's secret ([`crate::connection::secrets::hop_identity`]).
fn identity(username: &str, host: &str, port: u16) -> String {
    format!("{username}@{host}:{port}")
}

impl SshTunnelSettings {
    /// Parse the route rows from a connection's settings, treating an explicit
    /// `null` member like a missing one (#4017).
    pub fn from_settings(settings: &serde_json::Value) -> Result<Self, serde_json::Error> {
        serde_json::from_value(crate::backends::without_null_fields(settings.clone()))
    }

    /// Whether the server is reached through SSH: a jump-host chain, or the
    /// old tunnel toggle.
    pub fn is_enabled(&self) -> bool {
        self.uses_route() || self.use_ssh_tunnel
    }

    /// Whether the jump-host chain (`proxyJump`) is set; it wins over the old
    /// tunnel rows.
    pub fn uses_route(&self) -> bool {
        !self.proxy_jump.is_empty()
    }

    /// The effective auth method of the old tunnel, defaulting to
    /// `"password"` when unset.
    pub fn auth_method(&self) -> &str {
        if self.ssh_auth_method.trim().is_empty() {
            "password"
        } else {
            self.ssh_auth_method.as_str()
        }
    }

    /// Build the [`SshConfig`] of the SSH server the forward runs on.
    ///
    /// With a jump-host chain it is the innermost hop, with the outer hops as
    /// its [`SshConfig::proxy_jump`] and the connection's Proxy rows as the
    /// first hop's proxy; host, username and key path are `${VAR}`/`~`
    /// expanded as for an SSH connection's hops. Otherwise it is the old
    /// tunnel's gateway: `"password"`, `"key"` (key path plus an optional
    /// passphrase in the password), or `"agent"`, with empty password /
    /// key-path values mapped to `None` so an unencrypted key is not mistaken
    /// for a passphrase-protected one, and the `sshProxy*` rows as its proxy.
    pub fn ssh_config(&self) -> SshConfig {
        if self.uses_route() {
            return self.route_ssh_config();
        }
        let password = (!self.ssh_password.is_empty()).then(|| self.ssh_password.clone());
        let key_path = self.ssh_key_path.clone().filter(|p| !p.trim().is_empty());
        SshConfig {
            host: self.ssh_host.clone(),
            port: self.ssh_port,
            username: self.ssh_username.clone(),
            auth_method: self.auth_method().to_string(),
            password,
            key_path,
            proxy: self.ssh_proxy.0.clone(),
            ..SshConfig::default()
        }
    }

    /// The host the forward runs on and the account used there, as
    /// `(host, username)`: the innermost jump host with a chain (#9101), else
    /// the old tunnel's gateway. It is the file host of the session's SSH file
    /// side channel (#4191, #9244), so it matches [`Self::ssh_config`].
    pub fn forward_endpoint(&self) -> (String, String) {
        let config = self.ssh_config();
        (config.host, config.username)
    }

    fn route_ssh_config(&self) -> SshConfig {
        let mut hops: Vec<JumpHostConfig> = self
            .proxy_jump
            .iter()
            .cloned()
            .map(|hop| self.with_old_tunnel_password(hop.expand()))
            .collect();
        let innermost = hops.pop().unwrap_or_default();
        let mut config = innermost.to_ssh_config();
        config.key_path = config.key_path.filter(|p| !p.trim().is_empty());
        config.proxy_jump = hops;
        config.proxy = self.route_proxy_with_old_password();
        config
    }

    /// `hop` with the old tunnel's saved password when it has none of its own
    /// and is the old tunnel's SSH host (see the module docs).
    fn with_old_tunnel_password(&self, mut hop: JumpHostConfig) -> JumpHostConfig {
        let has_password = hop.password.as_deref().is_some_and(|p| !p.is_empty());
        let old_host = self.ssh_host.trim();
        if !has_password
            && hop.connection_id.is_none()
            && !self.ssh_password.is_empty()
            && !old_host.is_empty()
            && identity(&hop.username, &hop.host, hop.port)
                == identity(&self.ssh_username, old_host, self.ssh_port)
        {
            hop.password = Some(self.ssh_password.clone());
        }
        hop
    }

    /// The connection's Proxy rows, with the old tunnel proxy's saved password
    /// when they name the same proxy and carry none of their own.
    fn route_proxy_with_old_password(&self) -> Option<SshProxyConfig> {
        let mut proxy = self.route_proxy.0.clone()?;
        if proxy.password.as_deref().is_none_or(str::is_empty) {
            if let Some(old) = &self.ssh_proxy.0 {
                if old.host == proxy.host && old.port == proxy.port {
                    proxy.password = old.password.clone();
                }
            }
        }
        Some(proxy)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_off_port_22_password_auth() {
        let s = SshTunnelSettings::default();
        assert!(!s.use_ssh_tunnel);
        assert_eq!(s.ssh_port, 22);
        assert_eq!(s.auth_method(), "password");
    }

    #[test]
    fn from_settings_reads_only_the_tunnel_rows_and_tolerates_nulls() {
        let s = SshTunnelSettings::from_settings(&serde_json::json!({
            "host": "desk", "port": 3389, "domain": "CORP",
            "useSshTunnel": true, "sshHost": "bastion", "sshPort": 2222,
            "sshUsername": "arne", "sshAuthMethod": null, "sshKeyPath": null,
            "sshPassword": null,
        }))
        .unwrap();
        assert!(s.use_ssh_tunnel);
        assert_eq!(s.ssh_host, "bastion");
        assert_eq!(s.ssh_port, 2222);
        assert_eq!(s.ssh_username, "arne");
        assert_eq!(s.auth_method(), "password");
        assert_eq!(s.ssh_key_path, None);
        assert_eq!(s.ssh_password, "");
    }

    #[test]
    fn ssh_config_maps_empty_secrets_to_none_and_blank_method_to_password() {
        let s = SshTunnelSettings {
            use_ssh_tunnel: true,
            ssh_host: "gw".to_string(),
            ssh_username: "u".to_string(),
            ssh_auth_method: "  ".to_string(),
            ssh_key_path: Some("  ".to_string()),
            ..SshTunnelSettings::default()
        };
        let c = s.ssh_config();
        assert_eq!(c.host, "gw");
        assert_eq!(c.port, 22);
        assert_eq!(c.auth_method, "password");
        assert_eq!(c.password, None);
        assert_eq!(c.key_path, None);
    }

    #[test]
    fn ssh_config_carries_key_and_passphrase() {
        let s = SshTunnelSettings {
            ssh_auth_method: "key".to_string(),
            ssh_key_path: Some("~/.ssh/id".to_string()),
            ssh_password: "pp".to_string(),
            ..SshTunnelSettings::default()
        };
        let c = s.ssh_config();
        assert_eq!(c.auth_method, "key");
        assert_eq!(c.key_path.as_deref(), Some("~/.ssh/id"));
        assert_eq!(c.password.as_deref(), Some("pp"));
    }

    #[test]
    fn debug_redacts_the_password() {
        let s = SshTunnelSettings {
            ssh_password: "hunter2".to_string(),
            ..SshTunnelSettings::default()
        };
        let printed = format!("{s:?}");
        assert!(!printed.contains("hunter2"), "{printed}");
        assert!(printed.contains("<redacted>"));
    }

    #[test]
    fn from_settings_reads_the_proxy_rows() {
        let s = SshTunnelSettings::from_settings(&serde_json::json!({
            "useSshTunnel": true, "sshHost": "bastion",
            "sshProxyType": "socks5", "sshProxyHost": " proxy.corp ",
            "sshProxyPort": "1081", "sshProxyUsername": "alice",
            "sshProxyPassword": " pw ",
            // The SSH type's own proxy keys are not the tunnel's.
            "proxyType": "http", "proxyHost": "other",
        }))
        .unwrap();
        let proxy = s.ssh_proxy.0.clone().expect("proxy");
        assert_eq!(proxy.proxy_type, crate::config::SshProxyType::Socks5);
        assert_eq!(proxy.host, "proxy.corp");
        assert_eq!(proxy.port, 1081);
        assert_eq!(proxy.username.as_deref(), Some("alice"));
        assert_eq!(proxy.password.as_deref(), Some(" pw "));
        assert_eq!(s.ssh_config().proxy, Some(proxy));
    }

    #[test]
    fn no_proxy_without_a_type_or_host() {
        for settings in [
            serde_json::json!({ "useSshTunnel": true }),
            serde_json::json!({ "sshProxyType": "none", "sshProxyHost": "p" }),
            serde_json::json!({ "sshProxyType": "http", "sshProxyHost": null }),
            serde_json::json!({ "proxyType": "socks5", "proxyHost": "p" }),
        ] {
            let s = SshTunnelSettings::from_settings(&settings).unwrap();
            assert_eq!(s.ssh_proxy, SshTunnelProxy(None), "{settings}");
            assert_eq!(s.ssh_config().proxy, None);
        }
    }

    #[test]
    fn debug_redacts_the_proxy_password() {
        let s = SshTunnelSettings::from_settings(&serde_json::json!({
            "sshProxyType": "http", "sshProxyHost": "p", "sshProxyPassword": "hunter2",
        }))
        .unwrap();
        let printed = format!("{s:?}");
        assert!(!printed.contains("hunter2"), "{printed}");
        assert!(printed.contains("<redacted>"), "{printed}");
    }

    fn route_settings(extra: serde_json::Value) -> SshTunnelSettings {
        let mut settings = serde_json::json!({
            "host": "desk", "port": 3389,
            "proxyJump": [
                { "host": "edge", "port": 22, "username": "e", "authMethod": "agent" },
                { "host": "bastion", "port": 2222, "username": "arne", "authMethod": "key",
                  "keyPath": "~/.ssh/id_ed25519" },
            ],
        });
        if let (Some(map), Some(more)) = (settings.as_object_mut(), extra.as_object()) {
            map.extend(more.clone());
        }
        SshTunnelSettings::from_settings(&settings).unwrap()
    }

    /// #9101: the jump-host chain is the route; the innermost hop runs the
    /// forward and the outer hops are its own chain.
    #[test]
    fn a_jump_host_chain_is_the_route() {
        let s = route_settings(serde_json::json!({}));
        assert!(s.is_enabled());
        assert!(s.uses_route());
        let c = s.ssh_config();
        assert_eq!(c.host, "bastion");
        assert_eq!(c.port, 2222);
        assert_eq!(c.username, "arne");
        assert_eq!(c.auth_method, "key");
        assert!(
            c.key_path.is_some_and(|p| !p.starts_with('~')),
            "key path expanded"
        );
        assert_eq!(c.proxy_jump.len(), 1);
        assert_eq!(c.proxy_jump[0].host, "edge");
        assert_eq!(c.proxy, None);
    }

    /// #9101: the legacy `jumpHosts` key is read too, as for SSH.
    #[test]
    fn the_legacy_jump_hosts_key_is_read() {
        let s = SshTunnelSettings::from_settings(&serde_json::json!({
            "jumpHosts": [{ "host": "gw", "username": "u", "authMethod": "agent" }],
        }))
        .unwrap();
        assert_eq!(s.ssh_config().host, "gw");
        assert_eq!(s.ssh_config().port, 22);
    }

    /// The chain wins over the old tunnel rows.
    #[test]
    fn the_route_wins_over_the_old_tunnel_rows() {
        let s = route_settings(serde_json::json!({
            "useSshTunnel": true, "sshHost": "old", "sshUsername": "x",
        }));
        assert_eq!(s.ssh_config().host, "bastion");
    }

    /// The connection's own Proxy rows dial the first hop, as for SSH.
    #[test]
    fn the_proxy_rows_dial_the_first_hop() {
        let s = route_settings(serde_json::json!({
            "proxyType": "socks5", "proxyHost": "proxy.corp", "proxyPort": 1080,
        }));
        let proxy = s.ssh_config().proxy.expect("proxy");
        assert_eq!(proxy.host, "proxy.corp");
    }

    /// An unresolved saved-connection hop still parses (the desktop layer
    /// resolves it before connect); a malformed inline hop does not.
    #[test]
    fn an_unresolved_reference_parses_and_a_broken_hop_does_not() {
        let s = SshTunnelSettings::from_settings(&serde_json::json!({
            "proxyJump": [{ "connectionId": "Servers/Bastion" }],
        }))
        .unwrap();
        assert_eq!(
            s.proxy_jump[0].connection_id.as_deref(),
            Some("Servers/Bastion")
        );
        assert_eq!(s.ssh_config().host, "");
        assert!(SshTunnelSettings::from_settings(&serde_json::json!({
            "proxyJump": [{ "port": 22 }],
        }))
        .is_err());
    }

    /// #9101: an old tunnel migrated by the editor keeps its saved password:
    /// the hop that is the old SSH host takes the restored `sshPassword`.
    #[test]
    fn a_migrated_hop_takes_the_old_saved_password() {
        let s = SshTunnelSettings::from_settings(&serde_json::json!({
            "proxyJump": [{ "host": "bastion", "port": 2222, "username": "arne",
                            "authMethod": "password" }],
            "sshHost": "bastion", "sshPort": 2222, "sshUsername": "arne",
            "sshPassword": "hunter2",
        }))
        .unwrap();
        assert_eq!(s.ssh_config().password.as_deref(), Some("hunter2"));
        // A different hop never gets it.
        let other = SshTunnelSettings::from_settings(&serde_json::json!({
            "proxyJump": [{ "host": "elsewhere", "port": 2222, "username": "arne",
                            "authMethod": "password" }],
            "sshHost": "bastion", "sshPort": 2222, "sshUsername": "arne",
            "sshPassword": "hunter2",
        }))
        .unwrap();
        assert_eq!(other.ssh_config().password, None);
        // A password of the hop's own wins.
        let own = SshTunnelSettings::from_settings(&serde_json::json!({
            "proxyJump": [{ "host": "bastion", "port": 2222, "username": "arne",
                            "authMethod": "password", "password": "new" }],
            "sshHost": "bastion", "sshPort": 2222, "sshUsername": "arne",
            "sshPassword": "hunter2",
        }))
        .unwrap();
        assert_eq!(own.ssh_config().password.as_deref(), Some("new"));
    }

    /// The migrated proxy keeps the old tunnel proxy's saved password.
    #[test]
    fn a_migrated_proxy_takes_the_old_saved_proxy_password() {
        let s = route_settings(serde_json::json!({
            "proxyType": "http", "proxyHost": "p", "proxyPort": 3128,
            "sshProxyType": "http", "sshProxyHost": "p", "sshProxyPort": 3128,
            "sshProxyPassword": "pw",
        }));
        assert_eq!(
            s.ssh_config().proxy.unwrap().password.as_deref(),
            Some("pw")
        );
    }

    #[test]
    fn debug_never_prints_a_hop_password() {
        let s = SshTunnelSettings::from_settings(&serde_json::json!({
            "proxyJump": [{ "host": "gw", "username": "u", "authMethod": "password",
                            "password": "hunter2" }],
        }))
        .unwrap();
        assert!(!format!("{s:?}").contains("hunter2"));
    }
}
