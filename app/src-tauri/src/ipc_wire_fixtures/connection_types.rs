//! The built-in connection types as `get_connection_types` sends them, for the
//! visual harness's per-type connection editor captures (#6648, #6663).
//!
//! [`super::write_ipc_wire_fixtures`] writes them to
//! `tests/visual/harness/builtinConnectionTypes.json` from the desktop's own
//! registry ([`build_desktop_registry`]): every backend's `ConnectionTypeInfo`,
//! so a schema change regenerates the file and the CI staleness gate fails
//! until it is committed. Two types would otherwise depend on the generating
//! machine, so they get fixed inputs:
//!
//! - **Local shell** — its shell list is what the machine has installed. It is
//!   built with [`local_shell_settings_schema`] from [`SHELLS`].
//! - **WSL** — it registers only on Windows, and its distribution list is the
//!   machine's. It is built with [`wsl_schema::settings_schema`] from
//!   [`DISTROS`], the same schema code the Windows backend runs, and placed
//!   right after Docker, where `register_core_backends` registers it.
//! - **Serial** — its port placeholder is `COM3` on Windows. It is pinned to
//!   [`SERIAL_PORT_PLACEHOLDER`], the one macOS and Linux show.
//!
//! So the file is identical whichever platform generates it (the CI gate runs
//! on Linux, `scripts/ci-local.cmd` runs the same gate on Windows).
//!
//! Test-only backends (`mock-remote-desktop`) are left out: they never ship.

use termihub_core::backends::local_shell::local_shell_settings_schema;
use termihub_core::backends::wsl_schema;
use termihub_core::connection::ConnectionTypeInfo;

use crate::session::registry::build_desktop_registry;

/// Where the fixture is written, relative to the repo root.
pub(super) const FILE: &str = "tests/visual/harness/builtinConnectionTypes.json";

/// The local shells offered, as `(kind, binary)`; the first is the default.
const SHELLS: [(&str, &str); 3] = [
    ("zsh", "/bin/zsh"),
    ("bash", "/bin/bash"),
    ("sh", "/bin/sh"),
];

/// The WSL distributions offered; the first is the default.
const DISTROS: [&str; 2] = ["Ubuntu-24.04", "Debian"];

/// The serial port placeholder off Windows.
const SERIAL_PORT_PLACEHOLDER: &str = "e.g. /dev/ttyUSB0";

/// Type ids registered only by test/demo builds, never shipped.
const TEST_ONLY_TYPES: [&str; 1] = ["mock-remote-desktop"];

/// The local shell schema for [`SHELLS`].
fn local_schema() -> termihub_core::connection::SettingsSchema {
    let kinds: Vec<String> = SHELLS.iter().map(|(kind, _)| kind.to_string()).collect();
    local_shell_settings_schema(&kinds, Some(SHELLS[0].0), |kind| {
        SHELLS
            .iter()
            .find(|(k, _)| *k == kind)
            .map(|(_, path)| path.to_string())
    })
}

/// `serial` with its `port` placeholder pinned to [`SERIAL_PORT_PLACEHOLDER`].
fn pin_serial_port_placeholder(mut serial: ConnectionTypeInfo) -> ConnectionTypeInfo {
    let port = serial
        .schema
        .groups
        .iter_mut()
        .flat_map(|g| g.fields.iter_mut())
        .find(|f| f.key == "port")
        .expect("the serial schema has a port field");
    port.placeholder = Some(SERIAL_PORT_PLACEHOLDER.to_string());
    serial
}

/// The WSL type for [`DISTROS`].
fn wsl_type() -> ConnectionTypeInfo {
    let distros: Vec<String> = DISTROS.iter().map(|d| d.to_string()).collect();
    ConnectionTypeInfo {
        type_id: wsl_schema::TYPE_ID.to_string(),
        display_name: wsl_schema::DISPLAY_NAME.to_string(),
        icon: wsl_schema::ICON.to_string(),
        schema: wsl_schema::settings_schema(&distros),
        capabilities: wsl_schema::capabilities(),
    }
}

/// Every shipped built-in connection type, in registration order, with the
/// machine-dependent inputs fixed (see the module docs).
pub(super) fn builtin_connection_types() -> Vec<ConnectionTypeInfo> {
    let mut types: Vec<ConnectionTypeInfo> = build_desktop_registry()
        .available_types()
        .into_iter()
        // On Windows the registry has WSL with this machine's distributions;
        // it is re-added below with the fixed ones.
        .filter(|t| t.type_id != wsl_schema::TYPE_ID)
        .filter(|t| !TEST_ONLY_TYPES.contains(&t.type_id.as_str()))
        .map(|t| match t.type_id.as_str() {
            "local" => ConnectionTypeInfo {
                schema: local_schema(),
                ..t
            },
            "serial" => pin_serial_port_placeholder(t),
            _ => t,
        })
        .collect();
    let after_docker = types
        .iter()
        .position(|t| t.type_id == "docker")
        .map_or(types.len(), |i| i + 1);
    types.insert(after_docker, wsl_type());
    types
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_shipped_type_is_present_once_in_registration_order() {
        let ids: Vec<String> = builtin_connection_types()
            .into_iter()
            .map(|t| t.type_id)
            .collect();
        assert_eq!(
            ids,
            ["local", "serial", "ssh", "telnet", "docker", "wsl", "ftp", "vnc", "rdp"]
        );
    }

    #[test]
    fn local_and_wsl_use_the_fixed_lists() {
        let types = builtin_connection_types();
        let field = |id: &str, key: &str| {
            types
                .iter()
                .find(|t| t.type_id == id)
                .and_then(|t| {
                    t.schema
                        .groups
                        .iter()
                        .flat_map(|g| &g.fields)
                        .find(|f| f.key == key)
                })
                .cloned()
                .unwrap_or_else(|| panic!("{id}.{key}"))
        };
        assert_eq!(
            field("local", "shell").default,
            Some(serde_json::json!("zsh"))
        );
        assert_eq!(
            field("wsl", "distribution").default,
            Some(serde_json::json!("Ubuntu-24.04"))
        );
        assert_eq!(
            field("serial", "port").placeholder.as_deref(),
            Some(SERIAL_PORT_PLACEHOLDER)
        );
    }
}
