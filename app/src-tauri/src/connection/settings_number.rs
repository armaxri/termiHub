//! Clamped numeric settings (#7136).
//!
//! The terminal font size, line height, scrollback, interface zoom and the
//! session-transcript retention limits (#7761) are read
//! from `settings.json` (and from the frontend's `save_settings` payload)
//! through these `#[serde(with = "…")]` modules. Any JSON number is accepted
//! and brought into the range Settings enforces: a fraction is rounded, an
//! out-of-range value is clamped, and a non-number resolves to `None` (the
//! frontend default). A hand-edited `"fontSize": 14.5` or
//! `"scrollbackBuffer": -5` therefore never fails the whole load or save, and
//! never reaches xterm, which throws on a negative scrollback or a line height
//! below 1.
//!
//! The ranges mirror `app/src/components/Terminal/terminalDefaults.ts` and
//! `app/src/utils/interfaceZoom.ts`.

use serde::{Deserialize, Deserializer};

/// Smallest accepted terminal font size, in pixels.
pub const MIN_FONT_SIZE: u32 = 8;
/// Largest accepted terminal font size, in pixels.
pub const MAX_FONT_SIZE: u32 = 32;
/// Smallest accepted line height; xterm rejects anything below 1.
pub const MIN_LINE_HEIGHT: f64 = 1.0;
/// Largest accepted line height.
pub const MAX_LINE_HEIGHT: f64 = 2.0;
/// Smallest accepted scrollback, in lines.
pub const MIN_SCROLLBACK: u32 = 100;
/// Largest accepted scrollback, in lines.
pub const MAX_SCROLLBACK: u32 = 1_000_000;
/// Smallest accepted session-transcript retention, in days.
pub const MIN_SESSION_LOG_RETENTION_DAYS: u32 = 1;
/// Largest accepted session-transcript retention, in days (10 years).
pub const MAX_SESSION_LOG_RETENTION_DAYS: u32 = 3650;
/// Smallest accepted session-transcript folder cap, in MiB.
pub const MIN_SESSION_LOG_MAX_SIZE_MB: u32 = 10;
/// Largest accepted session-transcript folder cap, in MiB (1 TiB).
pub const MAX_SESSION_LOG_MAX_SIZE_MB: u32 = 1_048_576;
/// Smallest accepted host-usage threshold, in percent (#9205).
pub const MIN_MONITORING_PERCENT: u32 = 1;
/// Largest accepted host-usage threshold, in percent (#9205).
pub const MAX_MONITORING_PERCENT: u32 = 100;
/// Smallest accepted default monitoring refresh interval, in ms (#9209).
pub const MIN_MONITORING_INTERVAL_MS: u32 = 1000;
/// Largest accepted default monitoring refresh interval, in ms (#9209).
pub const MAX_MONITORING_INTERVAL_MS: u32 = 10_000;
/// Smallest accepted interface zoom factor (50 %).
pub const MIN_INTERFACE_ZOOM: f64 = 0.5;
/// Largest accepted interface zoom factor (300 %).
pub const MAX_INTERFACE_ZOOM: f64 = 3.0;

/// Read an optional value as a finite number; anything else is `None`.
fn finite_number<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<f64>, D::Error> {
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(value
        .as_ref()
        .and_then(serde_json::Value::as_f64)
        .filter(|n| n.is_finite()))
}

/// Round `n` to a whole number inside `min..=max`.
pub fn clamp_whole(n: f64, min: u32, max: u32) -> u32 {
    // The clamp keeps the value inside `u32`, so the cast cannot truncate.
    n.round().clamp(f64::from(min), f64::from(max)) as u32
}

/// Clamp `n` into `min..=max`, rounded to two decimals.
pub fn clamp_fraction(n: f64, min: f64, max: f64) -> f64 {
    (n.clamp(min, max) * 100.0).round() / 100.0
}

/// Defines a `with` module for one clamped optional field.
macro_rules! clamped_field {
    ($(#[$meta:meta])* $name:ident: $ty:ty => |$n:ident| $clamp:expr) => {
        $(#[$meta])*
        pub mod $name {
            use super::*;
            use serde::{Serialize, Serializer};

            /// Serialize the value unchanged.
            pub fn serialize<S: Serializer>(
                value: &Option<$ty>,
                serializer: S,
            ) -> Result<S::Ok, S::Error> {
                value.serialize(serializer)
            }

            /// Deserialize any number, clamped into range; junk → `None`.
            pub fn deserialize<'de, D: Deserializer<'de>>(
                deserializer: D,
            ) -> Result<Option<$ty>, D::Error> {
                Ok(finite_number(deserializer)?.and_then(|$n| $clamp))
            }
        }
    };
}

clamped_field!(
    /// Terminal font size, a whole number of pixels in 8–32.
    font_size: u32 => |n| Some(clamp_whole(n, MIN_FONT_SIZE, MAX_FONT_SIZE))
);
clamped_field!(
    /// Scrollback, a whole number of lines in 100–1,000,000.
    scrollback: u32 => |n| Some(clamp_whole(n, MIN_SCROLLBACK, MAX_SCROLLBACK))
);
clamped_field!(
    /// Session-transcript retention, a whole number of days in 1–3650.
    session_log_retention_days: u32 => |n| Some(clamp_whole(
        n,
        MIN_SESSION_LOG_RETENTION_DAYS,
        MAX_SESSION_LOG_RETENTION_DAYS
    ))
);
clamped_field!(
    /// Session-transcript folder cap, a whole number of MiB in 10–1,048,576.
    session_log_max_size_mb: u32 => |n| Some(clamp_whole(
        n,
        MIN_SESSION_LOG_MAX_SIZE_MB,
        MAX_SESSION_LOG_MAX_SIZE_MB
    ))
);
clamped_field!(
    /// A host-usage threshold (#9205), a whole percentage in 1–100.
    monitoring_percent: u32 => |n| Some(clamp_whole(n, MIN_MONITORING_PERCENT, MAX_MONITORING_PERCENT))
);
clamped_field!(
    /// The default monitoring refresh interval (#9209), whole ms in 1000–10000.
    monitoring_interval_ms: u32 => |n| Some(clamp_whole(
        n,
        MIN_MONITORING_INTERVAL_MS,
        MAX_MONITORING_INTERVAL_MS
    ))
);
clamped_field!(
    /// Line height in 1.0–2.0.
    line_height: f64 => |n| Some(clamp_fraction(n, MIN_LINE_HEIGHT, MAX_LINE_HEIGHT))
);
clamped_field!(
    /// Interface zoom factor in 0.5–3.0; zero or negative → `None` (100 %),
    /// like the frontend's `normalizeInterfaceZoom`.
    interface_zoom: f64 => |n| (n > 0.0).then(|| clamp_fraction(n, MIN_INTERFACE_ZOOM, MAX_INTERFACE_ZOOM))
);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_whole_rounds_and_clamps() {
        assert_eq!(clamp_whole(14.5, 8, 32), 15);
        assert_eq!(clamp_whole(14.4, 8, 32), 14);
        assert_eq!(clamp_whole(-5.0, 8, 32), 8);
        assert_eq!(clamp_whole(200.0, 8, 32), 32);
        assert_eq!(clamp_whole(1e300, 100, 1_000_000), 1_000_000);
    }

    #[test]
    fn clamp_fraction_clamps_and_rounds() {
        assert_eq!(clamp_fraction(0.8, 1.0, 2.0), 1.0);
        assert_eq!(clamp_fraction(5.0, 1.0, 2.0), 2.0);
        assert_eq!(clamp_fraction(1.234, 1.0, 2.0), 1.23);
    }
}
