//! Thunar's `uca.xml`: the user's custom actions, which termiHub shares (#1370).
//!
//! termiHub's actions are appended to the file and removed again on
//! unregistering; every other action, with the comments and whitespace between
//! them, is kept byte for byte.
//!
//! The file is the user's own, so it is handled strictly (REL-23, #7316):
//!
//! - Only a file that does not exist counts as "no actions yet". A file that
//!   cannot be read, is not UTF-8 (a Latin-1 save), has no `<actions>` element
//!   or ends before `</actions>` is refused with an error, and nothing is
//!   written: rebuilding from it would drop the actions termiHub could not see.
//! - The new content replaces the file atomically (a temporary file renamed
//!   over it), so a crash mid-write cannot truncate it. The file keeps its
//!   mode, and a symlinked `uca.xml` (a dotfiles checkout) stays a symlink.
//!
//! Compiled for tests on every platform, so the rules are checked wherever the
//! tests run; only Linux registers Thunar actions.

use std::path::Path;

use anyhow::{Context, Result};
use quick_xml::events::{BytesDecl, BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};

/// Icon name of every termiHub action.
pub const ICON: &str = "termihub";

/// One termiHub custom action to embed in `uca.xml`.
pub struct Action {
    pub name: String,
    pub unique_id: String,
    pub command: String,
    /// Show for directories.
    pub directories: bool,
    /// Show for regular files.
    pub other_files: bool,
}

/// Produce the new `uca.xml` content: preserve every foreign `<action>`
/// verbatim — together with the comments and whitespace between them —
/// drop any prior termiHub action (unique-id starting `our_id_prefix`),
/// then append `ours`. A `None` or blank `existing` yields a fresh document
/// containing only `ours`; a document that is not well-formed or has no
/// complete `<actions>` element is an error, never an empty start.
pub fn rewrite(existing: Option<&str>, ours: &[Action], our_id_prefix: &str) -> Result<String> {
    let mut writer = Writer::new(Vec::new());
    writer
        .write_event(Event::Decl(BytesDecl::new("1.0", Some("UTF-8"), None)))
        .context("write xml decl")?;
    writer
        .write_event(Event::Start(BytesStart::new("actions")))
        .context("write <actions>")?;
    if let Some(xml) = existing {
        let foreign = copy_foreign_actions(xml, our_id_prefix)?;
        // Inject the preserved source bytes verbatim so comments and
        // whitespace between foreign actions survive byte-for-byte.
        writer.get_mut().extend_from_slice(foreign.as_bytes());
    }
    for action in ours {
        write_action(&mut writer, action)?;
    }
    writer
        .write_event(Event::End(BytesEnd::new("actions")))
        .context("write </actions>")?;
    let bytes = writer.into_inner();
    let mut out = String::from_utf8(bytes).context("uca.xml is not valid UTF-8")?;
    out.push('\n');
    Ok(out)
}

/// Return the verbatim source bytes of the existing document's
/// `<actions>` body, minus any top-level `<action>` subtree termiHub
/// owns (its `<unique-id>` starts with `our_id_prefix`).
///
/// Rather than replaying parsed events — which would normalise comments
/// and insignificant whitespace — this walks the reader only to learn
/// the byte offsets (`reader.buffer_position()`) of the body and of each
/// top-level `<action>…</action>` span, then copies the body slice while
/// skipping the owned spans. Foreign actions, and every comment and
/// whitespace run between them, are preserved exactly. A blank document
/// yields an empty string; one without a complete `<actions>` root is an
/// error.
fn copy_foreign_actions(xml: &str, our_id_prefix: &str) -> Result<String> {
    if xml.trim().is_empty() {
        return Ok(String::new());
    }
    let mut reader = Reader::from_str(xml);
    // Depth relative to the <actions> root: 0 = outside, 1 = directly
    // inside <actions>, >=2 = inside an <action> subtree.
    let mut depth = 0usize;
    // Byte range of the <actions> body: from just after the opening tag
    // to just before the closing tag.
    let mut body_start: Option<usize> = None;
    let mut body_end: Option<usize> = None;
    // Start offset of the top-level <action> currently being scanned.
    let mut action_start: Option<usize> = None;
    // Byte ranges of termiHub-owned <action> subtrees to drop, in order.
    let mut owned: Vec<(usize, usize)> = Vec::new();
    let owned_marker = format!("<unique-id>{our_id_prefix}");

    loop {
        // buffer_position() is the offset just past the previously
        // emitted event, i.e. the start of the event about to be read.
        let before = reader.buffer_position() as usize;
        let event = reader.read_event().context("parse uca.xml")?;
        let after = reader.buffer_position() as usize;
        match &event {
            Event::Eof => break,
            Event::Start(e) if e.name().as_ref() == b"actions" && depth == 0 => {
                depth = 1;
                body_start = Some(after);
            }
            Event::End(e) if e.name().as_ref() == b"actions" && depth == 1 => {
                depth = 0;
                body_end = Some(before);
            }
            Event::Start(e) if e.name().as_ref() == b"action" && depth == 1 => {
                depth = 2;
                action_start = Some(before);
            }
            Event::End(e) if e.name().as_ref() == b"action" && depth == 2 => {
                depth = 1;
                if let Some(start) = action_start.take() {
                    if xml[start..after].contains(&owned_marker) {
                        owned.push((start, after));
                    }
                }
            }
            // `<actions/>`: a complete document with no actions.
            Event::Empty(e) if e.name().as_ref() == b"actions" && depth == 0 => {
                body_start = Some(after);
                body_end = Some(after);
            }
            Event::Start(e) if depth == 0 => {
                anyhow::bail!(
                    "its root element is <{}>, not <actions>",
                    String::from_utf8_lossy(e.name().as_ref())
                );
            }
            Event::Start(_) => depth += 1,
            Event::End(_) => depth = depth.saturating_sub(1),
            _ => {}
        }
    }

    let Some(start) = body_start else {
        anyhow::bail!("it has no <actions> element");
    };
    let Some(end) = body_end else {
        anyhow::bail!("it ends before </actions> (the file is incomplete)");
    };
    // Copy the body verbatim, skipping the termiHub-owned action spans.
    let mut foreign = String::new();
    let mut cursor = start;
    for (drop_start, drop_end) in owned {
        foreign.push_str(&xml[cursor..drop_start]);
        cursor = drop_end;
    }
    foreign.push_str(&xml[cursor..end]);
    Ok(foreign)
}

/// Write one termiHub `<action>` element.
fn write_action(writer: &mut Writer<Vec<u8>>, action: &Action) -> Result<()> {
    writer
        .write_event(Event::Start(BytesStart::new("action")))
        .context("write <action>")?;
    text_element(writer, "icon", ICON)?;
    text_element(writer, "name", &action.name)?;
    text_element(writer, "unique-id", &action.unique_id)?;
    text_element(writer, "command", &action.command)?;
    text_element(writer, "description", "Open in termiHub")?;
    text_element(writer, "patterns", "*")?;
    if action.directories {
        writer
            .write_event(Event::Empty(BytesStart::new("directories")))
            .context("write <directories/>")?;
    }
    if action.other_files {
        writer
            .write_event(Event::Empty(BytesStart::new("other-files")))
            .context("write <other-files/>")?;
    }
    writer
        .write_event(Event::End(BytesEnd::new("action")))
        .context("write </action>")?;
    Ok(())
}

/// Write `<name>value</name>`, escaping `value` via the writer.
fn text_element(writer: &mut Writer<Vec<u8>>, name: &str, value: &str) -> Result<()> {
    writer
        .write_event(Event::Start(BytesStart::new(name)))
        .with_context(|| format!("write <{name}>"))?;
    writer
        .write_event(Event::Text(BytesText::new(value)))
        .with_context(|| format!("write text for <{name}>"))?;
    writer
        .write_event(Event::End(BytesEnd::new(name)))
        .with_context(|| format!("write </{name}>"))?;
    Ok(())
}

/// Read `path`: `None` when the file does not exist. Any other failure,
/// including content that is not UTF-8, is an error: the file is there, so
/// its actions must not be replaced by a document built without them.
pub fn read(path: &Path) -> Result<Option<String>> {
    match std::fs::read(path) {
        Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| {
            anyhow::anyhow!(
                "{} is not UTF-8 text; termiHub left it unchanged. Save it as UTF-8 in a text \
                 editor, then register again",
                path.display()
            )
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(anyhow::Error::new(e).context(format!(
            "could not read {}; termiHub left it unchanged",
            path.display()
        ))),
    }
}

/// The content `path` gets when `ours` replace termiHub's earlier actions.
/// Reads and parses strictly and writes nothing; see the module docs.
pub fn plan(path: &Path, ours: &[Action], our_id_prefix: &str) -> Result<String> {
    let existing = read(path)?;
    rewrite(existing.as_deref(), ours, our_id_prefix).with_context(|| {
        format!(
            "{} is not a complete Thunar actions file; termiHub left it unchanged",
            path.display()
        )
    })
}

/// Atomically replace `path` with `xml`, keeping the file's mode and, when
/// `path` is a symlink, the link (the file it points to is replaced).
pub fn write(path: &Path, xml: &str) -> Result<()> {
    let target = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let permissions = std::fs::metadata(&target).ok().map(|m| m.permissions());
    crate::utils::fs::write_atomic(&target, xml)
        .with_context(|| format!("write Thunar uca.xml {}", target.display()))?;
    if let Some(permissions) = permissions {
        std::fs::set_permissions(&target, permissions)
            .with_context(|| format!("restore the mode of {}", target.display()))?;
    }
    Ok(())
}

/// Remove termiHub's actions from `path`, keeping everything else. Nothing is
/// written when the file does not exist or holds none of them; a file that
/// cannot be read or parsed is an error and stays as it is.
pub fn strip(path: &Path, our_id_prefix: &str) -> Result<()> {
    let Some(existing) = read(path)? else {
        return Ok(());
    };
    if !existing.contains(&format!("<unique-id>{our_id_prefix}")) {
        return Ok(());
    }
    let xml = plan(path, &[], our_id_prefix)?;
    write(path, &xml)
}

#[cfg(test)]
#[path = "thunar_uca_tests.rs"]
mod tests;
