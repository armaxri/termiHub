//! Serial ports as devices (#6932): a port path with the name of the device
//! behind it, and the macOS filter that keeps the port list to one entry per
//! device.
//!
//! The listing itself is platform code (`session::serial`, behind the `serial`
//! feature). This module holds the wire type, which the agent protocol carries
//! too (`serial.list_ports` `details`, protocol 0.52.0), and the pure filter,
//! so both compile and test on every platform.

use serde::{Deserialize, Serialize};

/// One detected serial port and what the OS says about its device.
///
/// Every field but `path` is optional: a built-in UART, a virtual port or a
/// platform that names nothing carries the path only.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SerialPortInfo {
    /// The port to open: a device path (`/dev/cu.usbserial-110`,
    /// `/dev/ttyUSB0`) or a COM name (`COM5`).
    pub path: String,
    /// The device's name: the USB product string on macOS and Linux
    /// (`CP2102 USB to UART Bridge Controller`), the device manager's friendly
    /// name on Windows (`USB Serial Device (COM5)`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// The USB manufacturer string (`Silicon Labs`, `FTDI`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub manufacturer: Option<String>,
    /// USB vendor id, four lowercase hex digits (`10c4`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub vendor_id: Option<String>,
    /// USB product id, four lowercase hex digits (`ea60`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub product_id: Option<String>,
    /// The USB serial number, when the device reports one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub serial_number: Option<String>,
}

impl SerialPortInfo {
    /// A port known by its path only.
    pub fn bare(path: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            ..Self::default()
        }
    }
}

/// macOS device names that are never a console a user wants: the Bluetooth
/// serial service and the system's debug consoles (compared without case,
/// after the `cu.` / `tty.` prefix).
const MACOS_NOISE_PORTS: &[&str] = &["bluetooth-incoming-port", "debug-console", "wlan-debug"];

/// The `cu.` / `tty.` split of a macOS device path: `(is_dialin, name)`, or
/// `None` for a path that is neither.
fn macos_port_name(path: &str) -> Option<(bool, &str)> {
    let file = path.rsplit('/').next().unwrap_or(path);
    if let Some(name) = file.strip_prefix("cu.") {
        Some((false, name))
    } else {
        file.strip_prefix("tty.").map(|name| (true, name))
    }
}

/// Whether `path` is one of the macOS entries hidden from the port list
/// (Bluetooth-Incoming-Port, debug consoles), in either its `cu.` or `tty.`
/// form.
pub fn is_macos_noise_port(path: &str) -> bool {
    macos_port_name(path).is_some_and(|(_, name)| {
        MACOS_NOISE_PORTS
            .iter()
            .any(|noise| name.eq_ignore_ascii_case(noise))
    })
}

/// Keep one entry per device in a macOS port list.
///
/// macOS lists every serial device twice: `/dev/cu.*` (the call-out device,
/// which opens at once) and `/dev/tty.*` (the dial-in device, which blocks
/// waiting for carrier on most adapters, so choosing it hangs instead of
/// giving a console). A `tty.*` entry whose `cu.*` twin is listed is dropped,
/// as are the Bluetooth-Incoming-Port and debug-console entries
/// ([`is_macos_noise_port`]). A `tty.*` port without a `cu.*` twin is kept.
/// The order of the remaining entries is unchanged.
///
/// This only shapes what is offered: a typed `tty.*` path still opens.
pub fn hide_macos_duplicate_ports(ports: Vec<String>) -> Vec<String> {
    let callouts: Vec<(String, String)> = ports
        .iter()
        .filter_map(|p| {
            let (dialin, name) = macos_port_name(p)?;
            let dir = &p[..p.len() - p.rsplit('/').next().unwrap_or(p).len()];
            (!dialin).then(|| (dir.to_string(), name.to_string()))
        })
        .collect();
    ports
        .into_iter()
        .filter(|p| !is_macos_noise_port(p))
        .filter(|p| match macos_port_name(p) {
            Some((true, name)) => {
                let dir = &p[..p.len() - p.rsplit('/').next().unwrap_or(p).len()];
                !callouts.iter().any(|(d, n)| d == dir && n == name)
            }
            _ => true,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn macos_list_keeps_one_cu_entry_per_device() {
        // A typical Mac with two USB adapters (the enumeration `serial2`
        // reports, naturally sorted).
        let raw = names(&[
            "/dev/cu.Bluetooth-Incoming-Port",
            "/dev/cu.debug-console",
            "/dev/cu.usbmodem14201",
            "/dev/cu.usbserial-110",
            "/dev/tty.Bluetooth-Incoming-Port",
            "/dev/tty.debug-console",
            "/dev/tty.usbmodem14201",
            "/dev/tty.usbserial-110",
        ]);
        assert_eq!(
            hide_macos_duplicate_ports(raw),
            names(&["/dev/cu.usbmodem14201", "/dev/cu.usbserial-110"])
        );
    }

    #[test]
    fn macos_list_keeps_a_tty_port_without_a_cu_twin() {
        let raw = names(&["/dev/cu.usbserial-2", "/dev/tty.lonely"]);
        assert_eq!(
            hide_macos_duplicate_ports(raw.clone()),
            names(&["/dev/cu.usbserial-2", "/dev/tty.lonely"])
        );
    }

    #[test]
    fn macos_twins_must_share_the_directory() {
        let raw = names(&["/dev/cu.usbserial-2", "/tmp/tty.usbserial-2"]);
        assert_eq!(hide_macos_duplicate_ports(raw.clone()), raw);
    }

    #[test]
    fn macos_noise_is_matched_without_case_and_in_both_forms() {
        assert!(is_macos_noise_port("/dev/cu.Bluetooth-Incoming-Port"));
        assert!(is_macos_noise_port("/dev/tty.bluetooth-incoming-port"));
        assert!(is_macos_noise_port("/dev/cu.debug-console"));
        assert!(is_macos_noise_port("/dev/tty.wlan-debug"));
        assert!(!is_macos_noise_port("/dev/cu.usbserial-110"));
        // Only the device names count, not a path that merely contains them.
        assert!(!is_macos_noise_port("/dev/ttyUSB0"));
        assert!(!is_macos_noise_port("debug-console"));
    }

    #[test]
    fn other_platforms_lists_pass_through_unchanged() {
        let linux = names(&["/dev/ttyACM0", "/dev/ttyS0", "/dev/ttyUSB0"]);
        assert_eq!(hide_macos_duplicate_ports(linux.clone()), linux);
        let windows = names(&["COM3", "COM5", "COM10"]);
        assert_eq!(hide_macos_duplicate_ports(windows.clone()), windows);
    }

    #[test]
    fn serializes_camel_case_and_omits_unknown_fields() {
        let bare = serde_json::to_value(SerialPortInfo::bare("COM5")).expect("json");
        assert_eq!(bare, serde_json::json!({ "path": "COM5" }));
        let full = SerialPortInfo {
            path: "/dev/ttyUSB0".into(),
            description: Some("CP2102 USB to UART Bridge Controller".into()),
            manufacturer: Some("Silicon Labs".into()),
            vendor_id: Some("10c4".into()),
            product_id: Some("ea60".into()),
            serial_number: Some("0001".into()),
        };
        let v = serde_json::to_value(&full).expect("json");
        assert_eq!(v["vendorId"], "10c4");
        assert_eq!(v["serialNumber"], "0001");
        let back: SerialPortInfo = serde_json::from_value(v).expect("parse");
        assert_eq!(back, full);
        // A reader tolerates a bare object from any version.
        let parsed: SerialPortInfo =
            serde_json::from_value(serde_json::json!({ "path": "COM3" })).expect("parse");
        assert_eq!(parsed, SerialPortInfo::bare("COM3"));
    }
}
