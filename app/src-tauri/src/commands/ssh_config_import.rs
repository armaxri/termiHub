//! Tauri command for importing a `ProxyJump` chain from the user's OpenSSH
//! client config (`~/.ssh/config`, plus any `Include`d files) into the
//! first-class jump-host editor (#1702).
//!
//! This reads the OpenSSH *client* config — distinct from termiHub's own
//! `config`/`ssh_config` modules — enumerates the `Host` stanzas that declare a
//! `ProxyJump`, resolves each hop against its own `Host` stanza
//! (`Hostname`/`User`/`Port`/`IdentityFile`), and returns the chain as
//! [`JumpHostConfig`]-shaped data the editor can drop straight into a
//! connection's `proxyJump` array. It never creates connections: the frontend
//! only pre-populates the editor fields, which the user reviews before saving.
//!
//! Parsing is delegated to the maintained [`ssh2_config`] crate (library-first
//! per the repo rules) rather than hand-rolling the tokenizer / `Include` /
//! `Match` semantics.

use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};

use serde::Serialize;
use ssh2_config::{ParseRule, SshConfig};

use termihub_core::config::JumpHostConfig;
use termihub_core::errors::FileErrorKind;

use super::ssh_config_proxy_command::{
    translate_proxy_command, ImportedProxy, JumpHop, ProxyCommandRoute,
};
use crate::utils::errors::TerminalError;

/// A host stanza from `~/.ssh/config` that declares a `ProxyJump`, offered to
/// the editor as an importable jump-host chain.
///
/// `name` is the `Host` alias (what the user typed as the SSH connection name);
/// `proxy_jump` is the ordered, resolved hop chain (outermost → innermost,
/// matching the shipped chain order).
///
/// Generated to TypeScript as `SshConfigImportHost` via ts-rs.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(
    test,
    ts(
        export,
        export_to = "../../src/types/generated/",
        rename = "SshConfigImportHost"
    )
)]
#[serde(rename_all = "camelCase")]
pub struct ImportableHost {
    pub name: String,
    // `JumpHostConfig` lives in `termihub-core`, whose ts-rs derive is only
    // compiled under core's own tests, so it does not implement `TS` here.
    // Reference core's generated binding through an inline `import()` type.
    #[cfg_attr(test, ts(type = "Array<import(\"./JumpHostConfig\").JumpHostConfig>"))]
    pub proxy_jump: Vec<JumpHostConfig>,
}

/// A whole SSH connection resolved from a `~/.ssh/config` `Host` stanza (#1722),
/// offered to the connection editor to pre-populate a new SSH connection.
///
/// Unlike [`ImportableHost`] (which carries only a jump-host chain), this is the
/// *target* connection: `name` is the `Host` alias, and the remaining fields are
/// the resolved `Hostname`/`Port`/`User`/`IdentityFile` plus the target's own
/// resolved `ProxyJump` chain (empty for a direct connection). The frontend
/// drops these straight into the editor's SSH fields, which the user reviews and
/// edits before saving.
///
/// Generated to TypeScript as `SshConfigImportConnection` via ts-rs.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(
    test,
    ts(
        export,
        export_to = "../../src/types/generated/",
        rename = "SshConfigImportConnection"
    )
)]
#[serde(rename_all = "camelCase")]
pub struct ImportableConnection {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    /// `"key"` when an `IdentityFile` is configured, otherwise `"agent"`
    /// (mirrors the jump-host import's auth mapping).
    pub auth_method: String,
    /// Omitted from the wire when no `IdentityFile` is configured, matching the
    /// frontend's optional `keyPath?: string`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub key_path: Option<String>,
    /// See [`ImportableHost::proxy_jump`] for the `import()` type override.
    #[cfg_attr(test, ts(type = "Array<import(\"./JumpHostConfig\").JumpHostConfig>"))]
    pub proxy_jump: Vec<JumpHostConfig>,
    /// The host's `ProxyCommand` when termiHub cannot run it (#7756). Imported,
    /// the connection dials the host directly, so the preview leaves such a
    /// host unselected. Omitted when absent, `none`, or translated (#7857): an
    /// `ssh -W` command becomes [`proxy_jump`](Self::proxy_jump), an `nc -X` /
    /// `ncat --proxy` command becomes [`proxy`](Self::proxy).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub proxy_command: Option<String>,
    /// The outbound proxy translated from an `nc -X` / `ncat --proxy`
    /// `ProxyCommand` (#7857), for the SSH connection's **Proxy** settings.
    /// Omitted when the host has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub proxy: Option<ImportedProxy>,
    /// One entry per directive this host uses that the imported connection
    /// cannot carry (#7756), shown on the host's row in the preview. Omitted
    /// when empty.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<ImportWarning>>", optional))]
    pub warnings: Vec<ImportWarning>,
}

/// A directive from a `~/.ssh/config` host that the imported connection does
/// not carry (#7756): `ProxyCommand`, `HostKeyAlias`, `UserKnownHostsFile`,
/// `GlobalKnownHostsFile`, or `IdentityFile`s past the first. Covers the target
/// stanza and the stanzas of its `ProxyJump` hops.
///
/// Generated to TypeScript as `SshConfigImportWarning` via ts-rs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(
    test,
    ts(
        export,
        export_to = "../../src/types/generated/",
        rename = "SshConfigImportWarning"
    )
)]
#[serde(rename_all = "camelCase")]
pub struct ImportWarning {
    /// The OpenSSH directive name in its usual spelling (`ProxyCommand`).
    pub directive: String,
    /// A sentence for the preview saying what is lost and what happens instead.
    pub message: String,
}

/// The concrete target params resolved from a single `Host` stanza's own
/// directives (`Hostname`/`Port`/`User`/`IdentityFile`), with OpenSSH's
/// fallbacks applied. Shared by the target-connection importer and the per-hop
/// resolver so both agree on how a stanza dereferences.
struct ResolvedTarget {
    host: String,
    port: u16,
    username: String,
    auth_method: String,
    key_path: Option<String>,
}

/// Default OpenSSH client-config path: `~/.ssh/config`
/// (`%USERPROFILE%\.ssh\config` on Windows). `None` when no home dir resolves.
fn default_ssh_config_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".ssh").join("config"))
}

/// Parse the OpenSSH client config at `path`, or `Ok(None)` when the file does
/// not exist (the friendly empty state — a missing config is not an error).
///
/// A file that exists but cannot be opened or parsed (no permission, an
/// unreadable `Include`) returns `Err` with the reason; the picker shows it
/// with Try again (#9360).
fn parse_config(path: &Path) -> Result<Option<SshConfig>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let file = File::open(path).map_err(|e| format!("Couldn't open {}: {e}", path.display()))?;
    let mut reader = BufReader::new(file);
    // Permissive parsing: a real `~/.ssh/config` routinely carries directives
    // ssh2-config doesn't model. STRICT would reject the whole file, so allow
    // unknown/unsupported fields and simply ignore them.
    let config = SshConfig::default()
        .parse(
            &mut reader,
            ParseRule::ALLOW_UNKNOWN_FIELDS | ParseRule::ALLOW_UNSUPPORTED_FIELDS,
        )
        .map_err(|e| format!("Couldn't parse {}: {e}", path.display()))?;
    Ok(Some(config))
}

/// Parse the OpenSSH client config at `path` and return the host stanzas that
/// declare an importable `ProxyJump` chain.
///
/// A missing file is not an error — it yields an empty list (the friendly empty
/// state). A file that cannot be opened or parsed returns `Err` with the reason.
pub fn parse_ssh_config_hosts(path: &Path) -> Result<Vec<ImportableHost>, String> {
    Ok(parse_config(path)?
        .as_ref()
        .map(extract_importable_hosts)
        .unwrap_or_default())
}

/// Parse the OpenSSH client config at `path` and return every concrete `Host`
/// alias as a whole, importable SSH connection (#1722) — direct hosts and hosts
/// behind a `ProxyJump` alike. A missing file and an unreadable one behave
/// exactly as in [`parse_ssh_config_hosts`].
pub fn parse_ssh_config_connections(path: &Path) -> Result<Vec<ImportableConnection>, String> {
    Ok(parse_config(path)?
        .as_ref()
        .map(extract_importable_connections)
        .unwrap_or_default())
}

/// A host pattern is a concrete, importable alias only when it is neither a
/// wildcard (`*`/`?`) nor a `Match`-style token — i.e. a literal host name the
/// user could type as a connection.
fn is_concrete_alias(pattern: &str) -> bool {
    !pattern.is_empty() && !pattern.contains('*') && !pattern.contains('?')
}

/// Walk the parsed config's `Host` stanzas and turn each one that declares a
/// usable `ProxyJump` into an [`ImportableHost`] (one per concrete alias in the
/// stanza). Wildcard/negated patterns and `ProxyJump none` are skipped.
fn extract_importable_hosts(config: &SshConfig) -> Vec<ImportableHost> {
    let mut out = Vec::new();
    for host in config.get_hosts() {
        // `ProxyJump` first; without one, an `ssh -W` `ProxyCommand` is the same
        // chain written the old way (#7857). `ProxyJump none` → nothing.
        let hops = match command_jump_hops(&host.params) {
            Some(hops) if jump_specs(&host.params).is_empty() => resolve_jump_hops(config, &hops),
            _ => resolve_target_proxy_jump(config, &host.params),
        };
        if hops.is_empty() {
            continue;
        }
        for clause in &host.pattern {
            if clause.negated || !is_concrete_alias(&clause.pattern) {
                continue;
            }
            out.push(ImportableHost {
                name: clause.pattern.clone(),
                proxy_jump: hops.clone(),
            });
        }
    }
    out
}

/// Dereference a config `alias`'s own stanza into concrete target params,
/// applying OpenSSH's fallbacks: a missing `Hostname` falls back to the alias
/// itself, a missing `Port` to 22, and `IdentityFile` → `key` auth (else the
/// `agent` default, the usual bastion setup — the user can change it after
/// import). Shared by the whole-connection importer and the per-hop resolver.
fn resolve_target(config: &SshConfig, alias: &str) -> ResolvedTarget {
    let params = config.query(alias);
    let host = params
        .host_name
        .clone()
        .unwrap_or_else(|| alias.to_string());
    let port = params.port.unwrap_or(22);
    let username = params.user.unwrap_or_default();
    let (auth_method, key_path) = match params.identity_file.as_ref().and_then(|f| f.first()) {
        Some(path) => ("key".to_string(), Some(path.to_string_lossy().into_owned())),
        None => ("agent".to_string(), None),
    };
    ResolvedTarget {
        host,
        port,
        username,
        auth_method,
        key_path,
    }
}

/// Resolve a single `ProxyJump` spec (`[user@]host[:port]`) into a
/// [`JumpHostConfig`], dereferencing the hop's own `Host` stanza for the real
/// `Hostname`/`User`/`Port`/`IdentityFile`. Inline `user@`/`:port` in the spec
/// take precedence over the stanza, matching OpenSSH.
fn resolve_hop(config: &SshConfig, spec: &str) -> JumpHostConfig {
    let inline_user = spec.split_once('@').map(|(user, _)| user.to_string());
    let alias = hop_alias(spec);
    let host_port = spec.split_once('@').map_or(spec, |(_, rest)| rest);
    let inline_port = host_port
        .rsplit_once(':')
        .and_then(|(_, p)| p.parse::<u16>().ok());

    let target = resolve_target(config, alias);
    // Inline `user@`/`:port` from the spec win over the stanza, matching OpenSSH.
    let port = inline_port.unwrap_or(target.port);
    let username = inline_user.unwrap_or(target.username);

    JumpHostConfig {
        connection_id: None,
        host: target.host,
        port,
        username,
        auth_method: target.auth_method,
        password: None,
        key_path: target.key_path,
        connect_timeout_secs: None,
    }
}

/// The hops of an `ssh -W` `ProxyCommand` in `params` (#7857), or `None` when
/// it has no `ProxyCommand` or one that isn't the `ssh -W` form.
fn command_jump_hops(params: &ssh2_config::HostParams) -> Option<Vec<JumpHop>> {
    match translate_proxy_command(&proxy_command(params)?)? {
        ProxyCommandRoute::Jump(hops) => Some(hops),
        ProxyCommandRoute::Proxy(_) => None,
    }
}

/// Resolve translated `ssh -W` hops like `ProxyJump` specs; the command's own
/// `-i` key wins over the hop stanza's `IdentityFile`.
fn resolve_jump_hops(config: &SshConfig, hops: &[JumpHop]) -> Vec<JumpHostConfig> {
    hops.iter()
        .map(|hop| {
            let mut resolved = resolve_hop(config, &hop.spec);
            if let Some(key) = &hop.key_path {
                resolved.auth_method = "key".to_string();
                resolved.key_path = Some(key.clone());
            }
            resolved
        })
        .collect()
}

/// Resolve a target host's own `ProxyJump` chain (empty for a direct
/// connection), applying the same skip rules as the chain importer: an absent
/// or empty `ProxyJump`, or an explicit `ProxyJump none`, yields no hops.
fn resolve_target_proxy_jump(
    config: &SshConfig,
    params: &ssh2_config::HostParams,
) -> Vec<JumpHostConfig> {
    jump_specs(params)
        .iter()
        .map(|spec| resolve_hop(config, spec))
        .collect()
}

/// A stanza's `ProxyJump` specs, or none when absent, empty or `none`.
fn jump_specs(params: &ssh2_config::HostParams) -> &[String] {
    match params.proxy_jump.as_deref() {
        Some([only]) if only.eq_ignore_ascii_case("none") => &[],
        Some(specs) => specs,
        None => &[],
    }
}

/// The config alias a `ProxyJump` spec (`[user@]host[:port]`) names, without
/// the inline `user@` and `:port`.
fn hop_alias(spec: &str) -> &str {
    let host_port = spec.split_once('@').map_or(spec, |(_, rest)| rest);
    // Split a trailing `:port` only when it parses as a port — leaves bare hosts
    // and (best-effort) bracketed IPv6 literals intact.
    match host_port.rsplit_once(':') {
        Some((h, p)) if p.parse::<u16>().is_ok() => h,
        _ => host_port,
    }
}

/// The value of a directive ssh2-config parsed but does not model, from its
/// `unsupported_fields` map (keys are lower-case directive names).
fn unsupported_value(params: &ssh2_config::HostParams, key: &str) -> Option<String> {
    params
        .unsupported_fields
        .get(key)
        .filter(|args| !args.is_empty())
        .map(|args| args.join(" "))
}

/// The stanza's `ProxyCommand`, or `None` when absent or `none`.
fn proxy_command(params: &ssh2_config::HostParams) -> Option<String> {
    unsupported_value(params, "proxycommand").filter(|cmd| !cmd.eq_ignore_ascii_case("none"))
}

/// Warnings for the directives in `params` that an imported connection cannot
/// carry (#7756). `hop` names the jump host the params belong to, or `None` for
/// the target itself.
fn unsupported_directives(
    params: &ssh2_config::HostParams,
    hop: Option<&str>,
) -> Vec<ImportWarning> {
    let prefix = hop.map_or_else(String::new, |alias| format!("Jump host {alias}: "));
    let mut warnings = Vec::new();
    let mut warn = |directive: &str, message: String| {
        warnings.push(ImportWarning {
            directive: directive.to_string(),
            message: format!("{prefix}{message}"),
        });
    };

    if let Some(cmd) = proxy_command(params) {
        warn(
            "ProxyCommand",
            format!(
                "ProxyCommand isn't supported ({cmd}). Imported, this host connects \
                 directly, not through that command."
            ),
        );
    }
    if let Some(alias) = unsupported_value(params, "hostkeyalias") {
        warn(
            "HostKeyAlias",
            format!(
                "HostKeyAlias {alias} isn't used. termiHub looks up the host key under \
                 the host name, so you may be asked to trust it again."
            ),
        );
    }
    for (key, directive) in [
        ("userknownhostsfile", "UserKnownHostsFile"),
        ("globalknownhostsfile", "GlobalKnownHostsFile"),
    ] {
        if let Some(files) = unsupported_value(params, key) {
            warn(
                directive,
                format!(
                    "{directive} {files} isn't used. termiHub checks ~/.ssh/known_hosts, \
                     so you may be asked to trust the host key again."
                ),
            );
        }
    }
    if let Some([_, extra @ ..]) = params.identity_file.as_deref() {
        if !extra.is_empty() {
            let extra = extra
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join(", ");
            warn(
                "IdentityFile",
                format!("Only the first IdentityFile is used. Not offered: {extra}."),
            );
        }
    }
    warnings
}

/// Walk the parsed config's `Host` stanzas and turn each concrete alias into a
/// whole, importable [`ImportableConnection`] — direct hosts and hosts behind a
/// `ProxyJump` alike. Wildcard/negated patterns (`*`, `?`, `!host`, `Match`) are
/// skipped, mirroring the chain importer.
fn extract_importable_connections(config: &SshConfig) -> Vec<ImportableConnection> {
    let mut out = Vec::new();
    for host in config.get_hosts() {
        for clause in &host.pattern {
            if clause.negated || !is_concrete_alias(&clause.pattern) {
                continue;
            }
            out.push(importable_connection(config, &host.params, &clause.pattern));
        }
    }
    out
}

/// How a host is reached: its jump chain (with the config aliases of the hops,
/// for their warnings), its outbound proxy, and the `ProxyCommand` left
/// untranslated, if any.
struct Route {
    proxy_jump: Vec<JumpHostConfig>,
    hop_aliases: Vec<String>,
    proxy: Option<ImportedProxy>,
    proxy_command: Option<String>,
}

/// Resolve how `params` (the merged params of the target) reach the host. A
/// `ProxyJump` in the host's own stanza (`stanza`) wins; otherwise an `ssh -W`
/// or `nc -X` / `ncat --proxy` `ProxyCommand` is translated (#7857). Any other
/// `ProxyCommand` stays untranslated.
fn resolve_route(
    config: &SshConfig,
    stanza: &ssh2_config::HostParams,
    params: &ssh2_config::HostParams,
) -> Route {
    let command = proxy_command(params);
    let specs = jump_specs(stanza);
    let translated = if specs.is_empty() {
        command.as_deref().and_then(translate_proxy_command)
    } else {
        None
    };
    match translated {
        Some(ProxyCommandRoute::Jump(hops)) => Route {
            proxy_jump: resolve_jump_hops(config, &hops),
            hop_aliases: hops
                .iter()
                .map(|h| hop_alias(&h.spec).to_string())
                .collect(),
            proxy: None,
            proxy_command: None,
        },
        Some(ProxyCommandRoute::Proxy(proxy)) => Route {
            proxy_jump: Vec::new(),
            hop_aliases: Vec::new(),
            proxy: Some(proxy),
            proxy_command: None,
        },
        None => Route {
            proxy_jump: resolve_target_proxy_jump(config, stanza),
            hop_aliases: specs.iter().map(|s| hop_alias(s).to_string()).collect(),
            proxy: None,
            proxy_command: command,
        },
    }
}

/// Build the importable connection for the concrete `alias` of a stanza.
fn importable_connection(
    config: &SshConfig,
    stanza: &ssh2_config::HostParams,
    alias: &str,
) -> ImportableConnection {
    let target = resolve_target(config, alias);
    let params = config.query(alias);
    let route = resolve_route(config, stanza, &params);
    let mut warnings = unsupported_directives(&params, None);
    if route.proxy_command.is_none() {
        // Translated (or none): the connection does what the command did.
        warnings.retain(|w| w.directive != "ProxyCommand");
    }
    for hop in &route.hop_aliases {
        warnings.extend(unsupported_directives(&config.query(hop), Some(hop)));
    }
    ImportableConnection {
        name: alias.to_string(),
        host: target.host,
        port: target.port,
        username: target.username,
        auth_method: target.auth_method,
        key_path: target.key_path,
        proxy_jump: route.proxy_jump,
        proxy_command: route.proxy_command,
        proxy: route.proxy,
        warnings,
    }
}

/// The failure of reading the user's OpenSSH config: the reason, for the picker.
fn read_failure(message: String) -> TerminalError {
    TerminalError::FileOperation {
        backend: "ssh_config",
        kind: FileErrorKind::Failed,
        message,
    }
}

/// The jump-host chains of the config at `path`; no path (no home dir) is an
/// empty list.
fn import_hosts_at(path: Option<&Path>) -> Result<Vec<ImportableHost>, TerminalError> {
    match path {
        Some(path) => parse_ssh_config_hosts(path).map_err(read_failure),
        None => Ok(Vec::new()),
    }
}

/// The whole connections of the config at `path`; no path (no home dir) is an
/// empty list.
fn import_connections_at(path: Option<&Path>) -> Result<Vec<ImportableConnection>, TerminalError> {
    match path {
        Some(path) => parse_ssh_config_connections(path).map_err(read_failure),
        None => Ok(Vec::new()),
    }
}

/// Read the default `~/.ssh/config` and return its importable jump-host chains.
///
/// A missing or empty config is an empty list (the picker's empty state). A
/// config that exists but cannot be read or parsed is an error carrying the
/// reason, which the picker shows with Try again (#9360).
#[tauri::command]
pub fn import_ssh_config_hosts() -> Result<Vec<ImportableHost>, TerminalError> {
    import_hosts_at(default_ssh_config_path().as_deref())
}

/// Read the default `~/.ssh/config` and return every concrete `Host` alias as a
/// whole, importable SSH connection (#1722).
///
/// A missing or empty config is an empty list; an unreadable one is an error
/// carrying the reason, as in [`import_ssh_config_hosts`].
#[tauri::command]
pub fn import_ssh_config_connections() -> Result<Vec<ImportableConnection>, TerminalError> {
    import_connections_at(default_ssh_config_path().as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::TempDir;

    /// Write `contents` to `<dir>/<name>` and return the full path.
    fn write_file(dir: &TempDir, name: &str, contents: &str) -> PathBuf {
        let path = dir.path().join(name);
        let mut f = File::create(&path).expect("create fixture");
        f.write_all(contents.as_bytes()).expect("write fixture");
        path
    }

    #[test]
    fn missing_config_is_an_empty_list_not_an_error() {
        let missing = Path::new("/nonexistent/does/not/exist/ssh_config");
        assert!(import_hosts_at(Some(missing)).unwrap().is_empty());
        assert!(import_connections_at(Some(missing)).unwrap().is_empty());
        assert!(import_hosts_at(None).unwrap().is_empty());
        assert!(import_connections_at(None).unwrap().is_empty());
    }

    /// A config path that exists but cannot be read (here a folder) is an
    /// error naming the file, not a silent empty list (#9360).
    #[test]
    fn unreadable_config_is_an_error_with_the_reason() {
        let dir = TempDir::new().expect("tempdir");
        let path = dir.path().join("config");
        std::fs::create_dir(&path).expect("create folder in place of the config");
        for err in [
            import_hosts_at(Some(&path)).map(|_| ()).unwrap_err(),
            import_connections_at(Some(&path)).map(|_| ()).unwrap_err(),
        ] {
            let message = err.display_message();
            assert!(
                message.contains(&path.display().to_string()),
                "reason names the file: {message}"
            );
            assert!(message.starts_with("Couldn't "), "reason: {message}");
        }
    }

    #[test]
    fn missing_file_yields_empty_list() {
        let missing = Path::new("/nonexistent/does/not/exist/ssh_config");
        assert!(parse_ssh_config_hosts(missing).unwrap().is_empty());
    }

    #[test]
    fn single_hop_resolves_hostname_user_and_port() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host target
    HostName target.internal
    User alice
    ProxyJump bastion

Host bastion
    HostName bastion.example.com
    User bob
    Port 2222
",
        );

        let hosts = parse_ssh_config_hosts(&path).unwrap();
        let target = hosts
            .iter()
            .find(|h| h.name == "target")
            .expect("target host present");
        assert_eq!(target.proxy_jump.len(), 1);
        let hop = &target.proxy_jump[0];
        assert_eq!(hop.host, "bastion.example.com");
        assert_eq!(hop.username, "bob");
        assert_eq!(hop.port, 2222);
    }

    #[test]
    fn multi_hop_preserves_outer_to_inner_order() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host target
    ProxyJump edge,bastion

Host edge
    HostName edge.example.com
    User e

Host bastion
    HostName bastion.example.com
    User b
",
        );

        let hosts = parse_ssh_config_hosts(&path).unwrap();
        let target = hosts.iter().find(|h| h.name == "target").unwrap();
        assert_eq!(target.proxy_jump.len(), 2);
        assert_eq!(target.proxy_jump[0].host, "edge.example.com");
        assert_eq!(target.proxy_jump[1].host, "bastion.example.com");
    }

    #[test]
    fn proxy_jump_none_is_excluded() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host direct
    HostName direct.example.com
    ProxyJump none
",
        );

        let hosts = parse_ssh_config_hosts(&path).unwrap();
        assert!(
            !hosts.iter().any(|h| h.name == "direct"),
            "a `ProxyJump none` host must not be importable"
        );
    }

    #[test]
    fn identity_file_maps_to_key_auth() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host target
    ProxyJump bastion

Host bastion
    HostName bastion.example.com
    IdentityFile /home/me/.ssh/id_bastion
",
        );

        let hosts = parse_ssh_config_hosts(&path).unwrap();
        let hop = &hosts
            .iter()
            .find(|h| h.name == "target")
            .unwrap()
            .proxy_jump[0];
        assert_eq!(hop.auth_method, "key");
        assert_eq!(hop.key_path.as_deref(), Some("/home/me/.ssh/id_bastion"));
    }

    #[test]
    fn wildcard_and_negated_host_patterns_are_skipped() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host *.example.com !secret.example.com
    ProxyJump bastion

Host bastion
    HostName bastion.example.com
",
        );

        let hosts = parse_ssh_config_hosts(&path).unwrap();
        assert!(
            hosts.is_empty(),
            "wildcard/negated patterns are not concrete importable hosts"
        );
    }

    /// The `Include` argument that ssh2-config treats as absolute and that
    /// resolves to `path`, so the Include test never touches the real
    /// `~/.ssh` (#7756).
    ///
    /// ssh2-config resolves a *relative* `Include` against `$HOME/.ssh`, and
    /// treats a path as absolute only when it starts with the platform
    /// separator. On Unix an absolute temp path qualifies as-is. On Windows a
    /// drive path (`C:\...`) does not, so the drive is dropped to give a
    /// root-relative `\...` path, which Windows resolves on the current drive.
    #[cfg(unix)]
    fn absolute_include_arg(path: &Path) -> String {
        path.display().to_string()
    }

    #[cfg(windows)]
    fn absolute_include_arg(path: &Path) -> String {
        use std::path::Component;
        let mut out = String::new();
        for component in path.components() {
            match component {
                Component::Prefix(_) => {}
                Component::RootDir => out.push('\\'),
                other => {
                    if !out.ends_with('\\') {
                        out.push('\\');
                    }
                    out.push_str(&other.as_os_str().to_string_lossy());
                }
            }
        }
        out
    }

    /// A scratch directory whose root-relative path resolves to itself.
    ///
    /// On Windows a root-relative path resolves on the *current* drive, and the
    /// temp dir may sit on another one (CI checks out on `D:`, `%TEMP%` is on
    /// `C:`). Then the directory is created under the current directory (the
    /// crate dir under `cargo test`) instead; it is removed on drop.
    fn include_scratch_dir() -> TempDir {
        #[cfg(windows)]
        {
            use std::path::Component;
            fn drive(path: &Path) -> Option<std::ffi::OsString> {
                match path.components().next() {
                    Some(Component::Prefix(p)) => Some(p.as_os_str().to_ascii_uppercase()),
                    _ => None,
                }
            }
            let cwd = std::env::current_dir().expect("current dir");
            if drive(&std::env::temp_dir()) != drive(&cwd) {
                return tempfile::Builder::new()
                    .prefix(".termihub-include-test-")
                    .tempdir_in(cwd)
                    .expect("create include scratch dir");
            }
        }
        TempDir::new().expect("create include scratch dir")
    }

    // Cross-platform (#1724) and hermetic (#7756): the included fixture lives in
    // a scratch dir and is referenced by an absolute path, so the test neither
    // reads nor writes the developer's real `~/.ssh`.
    #[test]
    fn include_pulls_hosts_from_referenced_file() {
        let dir = include_scratch_dir();
        let included = write_file(
            &dir,
            "included.conf",
            "\
Host target
    ProxyJump bastion

Host bastion
    HostName bastion.example.com
    User b
",
        );
        let path = write_file(
            &dir,
            "config",
            &format!("Include {}\n", absolute_include_arg(&included)),
        );

        let hosts = parse_ssh_config_hosts(&path).unwrap();
        let target = hosts.iter().find(|h| h.name == "target");
        assert!(target.is_some(), "host from Included file must appear");
        assert_eq!(target.unwrap().proxy_jump[0].host, "bastion.example.com");
    }

    #[test]
    fn hop_without_own_stanza_falls_back_to_alias() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host target
    ProxyJump lonelybastion
",
        );

        let hosts = parse_ssh_config_hosts(&path).unwrap();
        let hop = &hosts
            .iter()
            .find(|h| h.name == "target")
            .unwrap()
            .proxy_jump[0];
        assert_eq!(hop.host, "lonelybastion");
        assert_eq!(hop.port, 22);
    }

    #[test]
    fn inline_user_and_port_in_proxyjump_spec_win() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host target
    ProxyJump carol@bastion:2201

Host bastion
    HostName bastion.example.com
    User ignored
    Port 22
",
        );

        let hosts = parse_ssh_config_hosts(&path).unwrap();
        let hop = &hosts
            .iter()
            .find(|h| h.name == "target")
            .unwrap()
            .proxy_jump[0];
        assert_eq!(hop.host, "bastion.example.com");
        assert_eq!(hop.username, "carol");
        assert_eq!(hop.port, 2201);
    }

    // ── Whole-connection import (#1722) ──────────────────────────────────────

    #[test]
    fn connections_missing_file_yields_empty_list() {
        let missing = Path::new("/nonexistent/does/not/exist/ssh_config");
        assert!(parse_ssh_config_connections(missing).unwrap().is_empty());
    }

    #[test]
    fn direct_host_resolves_hostname_user_port_without_proxy_jump() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host web
    HostName web.internal
    User alice
    Port 2022
",
        );

        let conns = parse_ssh_config_connections(&path).unwrap();
        let web = conns.iter().find(|c| c.name == "web").expect("web present");
        assert_eq!(web.host, "web.internal");
        assert_eq!(web.username, "alice");
        assert_eq!(web.port, 2022);
        assert!(
            web.proxy_jump.is_empty(),
            "a direct host has no jump-host chain"
        );
    }

    #[test]
    fn connection_with_proxy_jump_populates_resolved_chain() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host target
    HostName target.internal
    User alice
    ProxyJump bastion

Host bastion
    HostName bastion.example.com
    User bob
    Port 2222
",
        );

        let conns = parse_ssh_config_connections(&path).unwrap();
        let target = conns
            .iter()
            .find(|c| c.name == "target")
            .expect("target present");
        assert_eq!(target.host, "target.internal");
        assert_eq!(target.username, "alice");
        assert_eq!(target.proxy_jump.len(), 1);
        assert_eq!(target.proxy_jump[0].host, "bastion.example.com");
        assert_eq!(target.proxy_jump[0].username, "bob");
        assert_eq!(target.proxy_jump[0].port, 2222);
    }

    #[test]
    fn connection_identity_file_maps_to_key_auth() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host keyed
    HostName keyed.example.com
    IdentityFile /home/me/.ssh/id_keyed
",
        );

        let conns = parse_ssh_config_connections(&path).unwrap();
        let keyed = conns.iter().find(|c| c.name == "keyed").unwrap();
        assert_eq!(keyed.auth_method, "key");
        assert_eq!(keyed.key_path.as_deref(), Some("/home/me/.ssh/id_keyed"));
    }

    #[test]
    fn connection_without_identity_file_defaults_to_agent_auth() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host agentless
    HostName agentless.example.com
    User carol
",
        );

        let conns = parse_ssh_config_connections(&path).unwrap();
        let c = conns.iter().find(|c| c.name == "agentless").unwrap();
        assert_eq!(c.auth_method, "agent");
        assert!(c.key_path.is_none());
    }

    #[test]
    fn connection_missing_hostname_falls_back_to_alias_and_default_port() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host bare
    User dave
",
        );

        let conns = parse_ssh_config_connections(&path).unwrap();
        let bare = conns.iter().find(|c| c.name == "bare").unwrap();
        assert_eq!(bare.host, "bare");
        assert_eq!(bare.port, 22);
        assert_eq!(bare.username, "dave");
    }

    #[test]
    fn wildcard_and_negated_patterns_are_skipped_for_connections() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host *.example.com !secret.example.com
    User shared

Host concrete
    HostName concrete.example.com
",
        );

        let conns = parse_ssh_config_connections(&path).unwrap();
        assert!(
            conns.iter().all(|c| c.name == "concrete"),
            "only concrete aliases are importable connections"
        );
        assert_eq!(conns.len(), 1);
    }

    #[test]
    fn proxy_jump_none_yields_a_direct_importable_connection() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host direct
    HostName direct.example.com
    ProxyJump none
",
        );

        let conns = parse_ssh_config_connections(&path).unwrap();
        let direct = conns
            .iter()
            .find(|c| c.name == "direct")
            .expect("a `ProxyJump none` host is still importable as a direct connection");
        assert!(direct.proxy_jump.is_empty());
    }

    // ── Directives termiHub can't carry (#7756) ──────────────────────────────

    fn connection(config: &str, name: &str) -> ImportableConnection {
        let dir = TempDir::new().unwrap();
        let path = write_file(&dir, "config", config);
        parse_ssh_config_connections(&path)
            .unwrap()
            .into_iter()
            .find(|c| c.name == name)
            .unwrap_or_else(|| panic!("{name} present"))
    }

    fn directives(conn: &ImportableConnection) -> Vec<&str> {
        conn.warnings.iter().map(|w| w.directive.as_str()).collect()
    }

    #[test]
    fn plain_host_has_no_warnings() {
        let conn = connection(
            "\
Host web
    HostName web.internal
    User alice
    IdentityFile /home/me/.ssh/id_web
",
            "web",
        );
        assert!(conn.warnings.is_empty(), "{:?}", conn.warnings);
        assert!(conn.proxy_command.is_none());
    }

    #[test]
    fn untranslatable_proxy_command_is_surfaced_and_warned() {
        let conn = connection(
            "\
Host corp
    HostName corp.internal
    ProxyCommand cloudflared access ssh --hostname %h
",
            "corp",
        );
        assert_eq!(
            conn.proxy_command.as_deref(),
            Some("cloudflared access ssh --hostname %h")
        );
        assert!(conn.proxy_jump.is_empty());
        assert!(conn.proxy.is_none());
        assert_eq!(directives(&conn), vec!["ProxyCommand"]);
        let message = &conn.warnings[0].message;
        assert!(message.contains("cloudflared access ssh"), "{message}");
        assert!(message.contains("directly"), "{message}");
    }

    // ── Translated ProxyCommands (#7857) ─────────────────────────────────────

    #[test]
    fn ssh_w_proxy_command_becomes_a_jump_host_resolved_through_the_config() {
        let conn = connection(
            "\
Host prod
    HostName prod.internal
    ProxyCommand ssh -W %h:%p bastion

Host bastion
    HostName bastion.example.com
    User bob
    Port 2222
    IdentityFile /home/me/.ssh/id_bastion
",
            "prod",
        );
        assert!(conn.proxy_command.is_none());
        assert!(conn.proxy.is_none());
        assert!(conn.warnings.is_empty(), "{:?}", conn.warnings);
        assert_eq!(conn.proxy_jump.len(), 1);
        let hop = &conn.proxy_jump[0];
        assert_eq!(hop.host, "bastion.example.com");
        assert_eq!(hop.username, "bob");
        assert_eq!(hop.port, 2222);
        assert_eq!(hop.auth_method, "key");
        assert_eq!(hop.key_path.as_deref(), Some("/home/me/.ssh/id_bastion"));
    }

    #[test]
    fn ssh_w_options_override_the_hop_stanza_and_prepend_dash_j_hops() {
        let conn = connection(
            "\
Host prod
    ProxyCommand ssh -q -J edge -p 2201 -i /keys/inner -W [%h]:%p carol@bastion

Host bastion
    HostName bastion.example.com
    User bob

Host edge
    HostName edge.example.com
",
            "prod",
        );
        assert!(conn.proxy_command.is_none());
        let hosts: Vec<&str> = conn.proxy_jump.iter().map(|h| h.host.as_str()).collect();
        assert_eq!(hosts, vec!["edge.example.com", "bastion.example.com"]);
        let inner = &conn.proxy_jump[1];
        assert_eq!(inner.username, "carol");
        assert_eq!(inner.port, 2201);
        assert_eq!(inner.key_path.as_deref(), Some("/keys/inner"));
        assert_eq!(inner.auth_method, "key");
    }

    #[test]
    fn ssh_w_hop_directives_are_warned_on_the_target() {
        let conn = connection(
            "\
Host prod
    ProxyCommand ssh -W %h:%p bastion

Host bastion
    HostKeyAlias bastion-key
",
            "prod",
        );
        assert_eq!(directives(&conn), vec!["HostKeyAlias"]);
        assert!(conn.warnings[0].message.starts_with("Jump host bastion: "));
    }

    #[test]
    fn nc_x_proxy_command_becomes_the_proxy_settings() {
        let conn = connection(
            "\
Host legacy
    HostName legacy.internal
    ProxyCommand nc -X 5 -x proxy.example.test:1080 %h %p
",
            "legacy",
        );
        assert!(conn.proxy_command.is_none());
        assert!(conn.proxy_jump.is_empty());
        assert!(conn.warnings.is_empty(), "{:?}", conn.warnings);
        let proxy = conn.proxy.expect("translated proxy");
        assert_eq!(proxy.proxy_type, "socks5");
        assert_eq!(proxy.host, "proxy.example.test");
        assert_eq!(proxy.port, 1080);
    }

    #[test]
    fn proxy_jump_wins_over_a_proxy_command_in_the_same_stanza() {
        let conn = connection(
            "\
Host both
    ProxyJump bastion
    ProxyCommand nc -X 5 -x proxy:1080 %h %p
",
            "both",
        );
        assert_eq!(conn.proxy_jump.len(), 1);
        assert!(conn.proxy.is_none());
        assert_eq!(directives(&conn), vec!["ProxyCommand"]);
    }

    #[test]
    fn ssh_w_host_is_offered_by_the_jump_chain_importer() {
        let dir = TempDir::new().unwrap();
        let path = write_file(
            &dir,
            "config",
            "\
Host prod
    ProxyCommand ssh -W %h:%p bastion

Host socks
    ProxyCommand nc -X 5 -x proxy:1080 %h %p

Host bastion
    HostName bastion.example.com
",
        );
        let hosts = parse_ssh_config_hosts(&path).unwrap();
        assert_eq!(hosts.len(), 1, "only the ssh -W host has a chain");
        assert_eq!(hosts[0].name, "prod");
        assert_eq!(hosts[0].proxy_jump[0].host, "bastion.example.com");
    }

    #[test]
    fn proxy_command_none_is_not_warned() {
        let conn = connection(
            "\
Host plain
    HostName plain.internal
    ProxyCommand none
",
            "plain",
        );
        assert!(conn.proxy_command.is_none());
        assert!(conn.warnings.is_empty(), "{:?}", conn.warnings);
    }

    #[test]
    fn host_key_alias_and_known_hosts_files_are_warned() {
        let conn = connection(
            "\
Host pinned
    HostName 10.0.0.5
    HostKeyAlias pinned-box
    UserKnownHostsFile ~/.ssh/known_hosts_lab
    GlobalKnownHostsFile /etc/ssh/lab_known_hosts
",
            "pinned",
        );
        assert_eq!(
            directives(&conn),
            vec!["HostKeyAlias", "UserKnownHostsFile", "GlobalKnownHostsFile"]
        );
        assert!(conn.warnings[0].message.contains("pinned-box"));
        assert!(conn.warnings[1].message.contains("known_hosts_lab"));
        assert!(conn.warnings[2].message.contains("lab_known_hosts"));
    }

    #[test]
    fn extra_identity_files_are_warned_and_the_first_is_used() {
        let conn = connection(
            "\
Host multi
    HostName multi.internal
    IdentityFile /home/me/.ssh/id_first
    IdentityFile /home/me/.ssh/id_second
    IdentityFile /home/me/.ssh/id_third
",
            "multi",
        );
        assert_eq!(conn.key_path.as_deref(), Some("/home/me/.ssh/id_first"));
        assert_eq!(directives(&conn), vec!["IdentityFile"]);
        let message = &conn.warnings[0].message;
        assert!(message.contains("id_second"), "{message}");
        assert!(message.contains("id_third"), "{message}");
    }

    #[test]
    fn jump_host_directives_are_warned_on_the_target() {
        let conn = connection(
            "\
Host target
    HostName target.internal
    ProxyJump bastion

Host bastion
    HostName bastion.example.com
    HostKeyAlias bastion-key
",
            "target",
        );
        assert_eq!(directives(&conn), vec!["HostKeyAlias"]);
        let message = &conn.warnings[0].message;
        assert!(message.contains("bastion"), "{message}");
        assert!(message.contains("bastion-key"), "{message}");
    }
}
