//! Carry a test instance's identity across the Windows Installer restart (#6298).
//!
//! On macOS and Linux an in-app update relaunches the app through
//! [`crate::utils::relaunch`], which passes the instance's environment on. On
//! Windows the MSI is started by the updater plugin and the app exits; the
//! Windows Installer starts the new version (`AUTOLAUNCHAPP`), with the
//! arguments in the `LAUNCHAPPARGS` property and **without** this process's
//! environment. A dev or test instance on an isolated profile would come back
//! on the real one, so release builds refuse the in-place update for such an
//! instance (`ReleasePageReason::IsolatedInstance`).
//!
//! The update rehearsal (`.github/workflows/update-rehearsal.yml`) has to drive
//! that update through the test bridge, which needs `TERMIHUB_*` variables. This
//! module is the seam, compiled **only** into test-bridge builds:
//!
//! * [`msi_restart_properties`] turns every `TERMIHUB_*` variable into a
//!   `--termihub-env=NAME=VALUE` argument (value percent-encoded, so no
//!   argument holds a space, a quote or a bracket that `msiexec` or the
//!   installer's formatted strings would interpret) and returns the
//!   `AUTOLAUNCHAPP=True LAUNCHAPPARGS="…"` installer properties that restart
//!   the app with them.
//! * [`adopt_identity_args`], first thing in `run()`, sets those variables in
//!   the restarted process before anything reads them. A malformed one stops
//!   the process: a restart that lost its isolation must never fall back to
//!   the default profile.
//!
//! A release build has neither half: it never reads its environment from its
//! arguments, and the install route keeps refusing.

use std::ffi::{OsStr, OsString};

use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};

/// The argument prefix of one carried variable: `--termihub-env=NAME=VALUE`.
pub const ENV_ARG_PREFIX: &str = "--termihub-env=";

/// Prefix of the variables that make up an instance's identity.
const IDENTITY_PREFIX: &str = "TERMIHUB_";

/// Exit code of a restarted process whose carried identity is malformed
/// (`EX_CONFIG`, as [`crate::utils::relaunch::IDENTITY_LOST_EXIT_CODE`]).
pub const MALFORMED_IDENTITY_EXIT_CODE: i32 = 78;

/// Whether `name` is a carried identity variable: `TERMIHUB_` followed by
/// upper-case ASCII letters, digits or underscores.
fn is_identity_name(name: &str) -> bool {
    name.strip_prefix(IDENTITY_PREFIX).is_some_and(|rest| {
        !rest.is_empty()
            && rest
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
    })
}

/// Everything but ASCII letters, digits, `-`, `_` and `.` is percent-encoded.
const ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.');

/// Percent-encode `value`: everything but ASCII letters, digits, `-`, `_` and
/// `.` becomes `%XX`.
pub fn encode_value(value: &str) -> String {
    utf8_percent_encode(value, ENCODE_SET).to_string()
}

/// Reverse [`encode_value`]. `None` for a bad escape, a character
/// [`encode_value`] never leaves plain, or a non-UTF-8 result.
pub fn decode_value(encoded: &str) -> Option<String> {
    let bytes = encoded.as_bytes();
    for (i, &byte) in bytes.iter().enumerate() {
        if byte == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            if !hex.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
        } else if !(byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.')) {
            return None;
        }
    }
    percent_decode_str(encoded)
        .decode_utf8()
        .ok()
        .map(|v| v.into_owned())
}

/// The `--termihub-env=NAME=VALUE` arguments for every identity variable of
/// `env`, sorted by name. Variables that are not valid identity names, or whose
/// value is not UTF-8, are left out.
pub fn identity_args(env: &[(OsString, OsString)]) -> Vec<String> {
    let mut pairs: Vec<(&str, &str)> = env
        .iter()
        .filter_map(|(name, value)| Some((name.to_str()?, value.to_str()?)))
        .filter(|(name, _)| is_identity_name(name))
        .collect();
    pairs.sort();
    pairs.dedup_by(|a, b| a.0 == b.0);
    pairs
        .into_iter()
        .map(|(name, value)| format!("{ENV_ARG_PREFIX}{name}={}", encode_value(value)))
        .collect()
}

/// A carried variable that could not be read back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MalformedIdentityArg(pub String);

/// The variables carried in `args` (the process arguments without the program
/// name), in order. Other arguments are ignored. Any malformed
/// `--termihub-env=` argument is an error.
pub fn parse_identity_args(
    args: &[OsString],
) -> Result<Vec<(String, String)>, MalformedIdentityArg> {
    let mut vars = Vec::new();
    for arg in args {
        let Some(arg) = arg.to_str() else { continue };
        let Some(pair) = arg.strip_prefix(ENV_ARG_PREFIX) else {
            continue;
        };
        let malformed = || MalformedIdentityArg(arg.to_string());
        let (name, encoded) = pair.split_once('=').ok_or_else(malformed)?;
        if !is_identity_name(name) {
            return Err(malformed());
        }
        let value = decode_value(encoded).ok_or_else(malformed)?;
        vars.push((name.to_string(), value));
    }
    Ok(vars)
}

/// The process arguments of `args` that are not carried variables.
fn passthrough_args(args: &[OsString]) -> Vec<&OsStr> {
    args.iter()
        .map(OsString::as_os_str)
        .filter(|arg| !arg.to_str().is_some_and(|a| a.starts_with(ENV_ARG_PREFIX)))
        .collect()
}

/// Escape one argument for the `LAUNCHAPPARGS="…"` property the way
/// `tauri-plugin-updater` escapes the app's own arguments: inside the property
/// a quote is doubled, and an argument with a space or a quote is wrapped in
/// doubled quotes (after the `=` of a `--flag=value`), so `msiexec` keeps it
/// one argument. An empty argument becomes `""""`.
pub fn escape_msi_property_arg(arg: &OsStr) -> String {
    let arg = arg.to_string_lossy();
    if arg.is_empty() {
        return "\"\"\"\"".to_string();
    }
    if !arg.contains(' ') && !arg.contains('"') {
        return arg.into_owned();
    }
    let arg = arg.replace('"', "\"\"\"\"");
    match arg.split_once('=') {
        Some((flag, value)) if arg.starts_with('-') => format!("{flag}=\"\"{value}\"\""),
        _ => format!("\"\"{arg}\"\""),
    }
}

/// The installer properties that restart the app after the MSI with this
/// instance's identity: `AUTOLAUNCHAPP=True` and `LAUNCHAPPARGS="…"` holding
/// [`identity_args`] of `env` followed by the app's own `args` (without the
/// program name; carried variables of an earlier restart are dropped, `env`
/// already holds them).
///
/// The caller turns the plugin's own restart off: it would append a second
/// `LAUNCHAPPARGS` with the bare arguments.
pub fn msi_restart_properties(env: &[(OsString, OsString)], args: &[OsString]) -> Vec<String> {
    let mut launch: Vec<String> = identity_args(env);
    launch.extend(
        passthrough_args(args)
            .into_iter()
            .map(escape_msi_property_arg),
    );
    vec![
        "AUTOLAUNCHAPP=True".to_string(),
        format!("LAUNCHAPPARGS=\"{}\"", launch.join(" ")),
    ]
}

/// Run first thing in `run()` of a test-bridge build: set the variables a
/// Windows Installer restart carried in the arguments. Without any, nothing
/// happens. A malformed one prints why and exits with
/// [`MALFORMED_IDENTITY_EXIT_CODE`] before any profile or keychain is touched.
pub fn adopt_identity_args() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    match parse_identity_args(&args) {
        Ok(vars) => {
            for (name, value) in vars {
                std::env::set_var(name, value);
            }
        }
        Err(MalformedIdentityArg(arg)) => {
            eprintln!("termiHub: refusing to start: malformed carried identity {arg} (#6298)");
            std::process::exit(MALFORMED_IDENTITY_EXIT_CODE);
        }
    }
}

#[cfg(test)]
#[path = "installer_identity_tests.rs"]
mod tests;
