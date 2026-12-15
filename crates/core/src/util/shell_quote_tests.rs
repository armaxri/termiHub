use super::*;

/// Model POSIX parsing of a sequence of `'...'` and `\'` parts.
fn posix_unquote(q: &str) -> Option<String> {
    let mut out = String::new();
    let mut chars = q.chars();
    loop {
        match chars.next() {
            None => return Some(out),
            Some('\'') => loop {
                match chars.next()? {
                    '\'' => break,
                    c => out.push(c),
                }
            },
            Some('\\') => out.push(chars.next()?),
            Some(_) => return None,
        }
    }
}

/// Model PowerShell's verbatim-string scan: a quote character ends the
/// string unless the next one is a quote too, which makes it literal.
fn powershell_unquote(q: &str) -> Option<String> {
    let mut chars = q.chars().peekable();
    if !is_powershell_single_quote(chars.next()?) {
        return None;
    }
    let mut out = String::new();
    while let Some(c) = chars.next() {
        if !is_powershell_single_quote(c) {
            out.push(c);
            continue;
        }
        match chars.peek() {
            Some(&n) if is_powershell_single_quote(n) => {
                chars.next();
                out.push(n);
            }
            // The closing quote must be the very last character.
            _ => return chars.next().is_none().then_some(out),
        }
    }
    None
}

/// Values that try every trick on either shell.
const HOSTILE: &[&str] = &[
    "",
    " ",
    "plain",
    "a b",
    "'",
    "''",
    "it's",
    "'\\''",
    "\"",
    "\"'\"",
    "a\nb",
    "a\r\nb",
    "\t",
    "$HOME",
    "${IFS}",
    "$(id)",
    "`id`",
    "\\",
    "a\\'b",
    "; rm -rf ~; ",
    "'; rm -rf ~; '",
    "| & < > * ? [ ] { } ~ # !",
    "-n",
    "--",
    "\u{2018}\u{2019}\u{201A}\u{201B}",
    "\u{201C}\u{201D}\u{201E}",
    "'\u{2019}; Remove-Item -Recurse ~; \u{2018}'",
    "$env:PATH",
    "@(1)",
    "\u{00e9}\u{4e2d}\u{1F600}",
];

#[test]
fn posix_empty_string_is_one_empty_word() {
    assert_eq!(posix_quote("").as_deref(), Ok("''"));
}

#[test]
fn posix_single_quote_closes_escapes_and_reopens() {
    assert_eq!(posix_quote("it's").as_deref(), Ok("'it'\\''s'"));
    assert_eq!(posix_quote("'").as_deref(), Ok("''\\'''"));
}

#[test]
fn posix_leaves_everything_else_literal_inside_the_quotes() {
    for v in ["\"", "a\nb", "`id`", "$HOME", "$(id)", "\\", "*", "a b"] {
        assert_eq!(posix_quote(v), Ok(format!("'{v}'")), "{v:?}");
    }
}

#[test]
fn posix_quote_round_trips() {
    for v in HOSTILE {
        let q = posix_quote(v).expect("no NUL");
        assert_eq!(posix_unquote(&q).as_deref(), Some(*v), "{v:?} -> {q:?}");
    }
}

#[test]
fn posix_refuses_a_nul_byte() {
    assert_eq!(posix_quote("a\0b"), Err(NulByteError));
    assert_eq!(posix_quote("\0"), Err(NulByteError));
    assert!(NulByteError.to_string().contains("NUL"));
}

/// The real `sh` reads every quoted value back unchanged and runs nothing.
/// Non-interactive `sh -c` with an empty environment reads no rc file and
/// writes no history.
#[cfg(unix)]
#[test]
fn posix_quote_survives_a_real_sh() {
    for v in HOSTILE {
        let q = posix_quote(v).expect("no NUL");
        let out = std::process::Command::new("/bin/sh")
            .env_clear()
            .arg("-c")
            .arg(format!("printf '%s' {q}"))
            .output()
            .expect("run /bin/sh");
        assert!(out.status.success(), "{v:?}: {out:?}");
        assert_eq!(String::from_utf8_lossy(&out.stdout), *v, "{v:?} -> {q:?}");
    }
}

#[test]
fn powershell_empty_string_is_an_empty_literal() {
    assert_eq!(powershell_quote(""), "''");
}

#[test]
fn powershell_doubles_every_single_quote_kind() {
    assert_eq!(
        powershell_quote("a'b\u{2018}c\u{2019}d\u{201A}e\u{201B}f"),
        "'a''b\u{2018}\u{2018}c\u{2019}\u{2019}d\u{201A}\u{201A}e\u{201B}\u{201B}f'"
    );
    assert_eq!(
        powershell_quote("'; Remove-Item -Recurse ~; '"),
        "'''; Remove-Item -Recurse ~; '''"
    );
}

#[test]
fn powershell_leaves_double_quotes_and_expansions_literal() {
    // U+201C..U+201E are *double* quotes: literal inside '...', not doubled.
    for v in [
        "\"",
        "\u{201C}x\u{201D}\u{201E}",
        "$env:PATH",
        "$(Remove-Item ~)",
        "`n",
        "a\nb",
        "@(1); exit",
        "\\",
    ] {
        assert_eq!(powershell_quote(v), format!("'{v}'"), "{v:?}");
    }
}

#[test]
fn powershell_keeps_a_nul_literally() {
    assert_eq!(powershell_quote("a\0b"), "'a\0b'");
}

#[test]
fn powershell_quote_round_trips_through_the_tokenizer_rules() {
    for v in HOSTILE.iter().copied().chain(["a\0b"]) {
        let q = powershell_quote(v);
        assert_eq!(powershell_unquote(&q).as_deref(), Some(v), "{v:?} -> {q:?}");
    }
}
