//! Tests for the `send_input` byte log (#6361).

use super::*;

#[test]
fn hidden_input_never_shows_a_typed_byte() {
    let text = describe_input(b"hunter2\r", false);
    assert_eq!(text, "(hidden)");
    assert!(!text.contains("hunter2"));
}

#[test]
fn revealed_input_is_escaped_so_control_bytes_are_visible() {
    // The line the nightly lost the `e` of, with its Enter, an arrow key and
    // a non-ASCII byte: each comes out as one unambiguous token.
    assert_eq!(
        describe_input(b"echo TQ_SIZE:\r\x1b[A\xc3\xa4", true),
        "echo TQ_SIZE:\\r\\x1b[A\\xc3\\xa4"
    );
}

#[test]
fn revealed_input_keeps_quotes_and_backslashes_distinct() {
    assert_eq!(describe_input(b"a\\'\"", true), "a\\\\\\'\\\"");
}

#[test]
fn a_long_write_shows_its_head_and_how_much_follows() {
    let data = vec![b'x'; SHOWN_BYTES + 5];
    let text = describe_input(&data, true);
    assert!(text.starts_with(&"x".repeat(SHOWN_BYTES)));
    assert!(text.ends_with("… (+5 bytes)"), "{text}");
}

#[test]
fn an_empty_write_is_an_empty_string() {
    assert_eq!(describe_input(b"", true), "");
}
