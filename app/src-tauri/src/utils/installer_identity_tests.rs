//! Tests for the test-bridge-only identity seam across the Windows Installer
//! restart (#6298).

use super::*;

fn os(pairs: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
    pairs
        .iter()
        .map(|(n, v)| (OsString::from(n), OsString::from(v)))
        .collect()
}

fn args(list: &[&str]) -> Vec<OsString> {
    list.iter().map(OsString::from).collect()
}

/// What the update rehearsal's harness launches the app with on Windows.
fn harness_env() -> Vec<(OsString, OsString)> {
    os(&[
        ("PATH", r"C:\Windows\System32"),
        ("TERMIHUB_TEST_BRIDGE_PORT", "51234"),
        ("TERMIHUB_TEST_HTTP_BASE", "http://127.0.0.1:18947"),
        (
            "TERMIHUB_CONFIG_DIR",
            r"C:\Users\runner admin\AppData\Local\Temp\th [1]\config",
        ),
        ("TERMIHUB_DEV_NAME", "rehearsal \"quoted\" 100%"),
    ])
}

#[test]
fn encoded_values_hold_nothing_msiexec_or_a_formatted_string_interprets() {
    let encoded = encode_value(r#"C:\a b\"[x]"%{y};'z'"#);
    assert!(
        encoded
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'%')),
        "{encoded}"
    );
    assert_eq!(
        decode_value(&encoded).as_deref(),
        Some(r#"C:\a b\"[x]"%{y};'z'"#)
    );
}

#[test]
fn values_round_trip_including_unicode() {
    for value in ["", "51234", "http://127.0.0.1:18947", "Grüße ✓", "a%20b"] {
        assert_eq!(decode_value(&encode_value(value)).as_deref(), Some(value));
    }
}

#[test]
fn a_bad_escape_or_a_raw_special_character_does_not_decode() {
    for bad in ["%", "%4", "%zz", "a b", "a\"b", "%FF"] {
        assert_eq!(decode_value(bad), None, "{bad:?}");
    }
}

#[test]
fn identity_args_carry_every_termihub_variable_and_nothing_else() {
    let carried = identity_args(&harness_env());
    assert_eq!(carried.len(), 4, "{carried:?}");
    assert!(carried.iter().all(|a| a.starts_with(ENV_ARG_PREFIX)));
    assert!(!carried.iter().any(|a| a.contains("PATH=")));
    assert!(carried.contains(&"--termihub-env=TERMIHUB_TEST_BRIDGE_PORT=51234".to_string()));
    // Sorted by name, so the restart command is deterministic.
    let mut sorted = carried.clone();
    sorted.sort();
    assert_eq!(carried, sorted);
}

#[test]
fn invalid_identity_names_are_not_carried() {
    let env = os(&[
        ("TERMIHUB_", "x"),
        ("TERMIHUB_lower", "x"),
        ("TERMIHUB_A=B", "x"),
        ("XTERMIHUB_A", "x"),
    ]);
    assert!(identity_args(&env).is_empty());
}

#[test]
fn the_restarted_app_reads_back_exactly_the_carried_variables() {
    let env = harness_env();
    let carried = args(
        &identity_args(&env)
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>(),
    );
    let mut with_others = args(&["--workspace", "dev"]);
    with_others.extend(carried);
    let mut parsed = parse_identity_args(&with_others).unwrap();
    parsed.sort();
    let mut expected: Vec<(String, String)> = env
        .iter()
        .filter(|(n, _)| n.to_string_lossy().starts_with("TERMIHUB_"))
        .map(|(n, v)| {
            (
                n.to_string_lossy().into_owned(),
                v.to_string_lossy().into_owned(),
            )
        })
        .collect();
    expected.sort();
    assert_eq!(parsed, expected);
}

#[test]
fn a_malformed_carried_variable_is_an_error_not_a_silent_drop() {
    for bad in [
        "--termihub-env=TERMIHUB_CONFIG_DIR",
        "--termihub-env=PATH=x",
        "--termihub-env=TERMIHUB_CONFIG_DIR=%zz",
    ] {
        assert_eq!(
            parse_identity_args(&args(&[bad])),
            Err(MalformedIdentityArg(bad.to_string()))
        );
    }
}

#[test]
fn without_carried_variables_nothing_is_adopted() {
    assert_eq!(
        parse_identity_args(&args(&["--workspace", "dev"])),
        Ok(vec![])
    );
}

#[test]
fn msi_properties_restart_the_app_with_the_identity_and_its_own_args() {
    let props = msi_restart_properties(
        &harness_env(),
        &args(&[
            "--workspace",
            "my space",
            "--termihub-env=TERMIHUB_OLD=1", // an earlier restart's: env already has it
        ]),
    );
    assert_eq!(props[0], "AUTOLAUNCHAPP=True");
    let launch = props[1]
        .strip_prefix("LAUNCHAPPARGS=\"")
        .and_then(|p| p.strip_suffix('"'))
        .expect("LAUNCHAPPARGS=\"…\"");
    let tokens: Vec<&str> = launch.split(' ').collect();
    assert!(tokens.contains(&"--termihub-env=TERMIHUB_TEST_BRIDGE_PORT=51234"));
    assert!(!launch.contains("TERMIHUB_OLD"));
    assert!(launch.ends_with("--workspace \"\"my space\"\""), "{launch}");
    // The identity tokens never need msiexec quoting.
    for token in tokens.iter().filter(|t| t.starts_with(ENV_ARG_PREFIX)) {
        assert!(!token.contains('"'), "{token}");
    }
}

#[test]
fn msi_property_escaping_matches_the_updater_plugin() {
    // The plugin's own `it_escapes_correctly_for_msi` cases (tauri-plugin-updater 2.14).
    let cases = [
        ("something", "something"),
        ("--flag", "--flag"),
        ("--empty=", "--empty="),
        ("--arg=value", "--arg=value"),
        ("some space", "\"\"some space\"\""),
        ("--arg value", "\"\"--arg value\"\""),
        ("--arg=unwrapped space", "--arg=\"\"unwrapped space\"\""),
        ("--arg=\"wrapped\"", r#"--arg=""""""wrapped"""""""#),
        (
            "--arg=\"wrapped space\"",
            r#"--arg=""""""wrapped space"""""""#,
        ),
        (
            "--arg=midword\"wrapped space\"",
            r#"--arg=""midword""""wrapped space"""""""#,
        ),
        ("", "\"\"\"\""),
    ];
    for (arg, escaped) in cases {
        assert_eq!(escape_msi_property_arg(OsStr::new(arg)), escaped, "{arg:?}");
    }
}
