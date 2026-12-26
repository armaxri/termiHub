//! What an "Upload and replace" will do to the destination, asked before the
//! user confirms it (#9214).
//!
//! The plan an upload follows is decided only when it starts
//! ([`ReplacePlan`](super::ReplacePlan)), and every backend's planner has side
//! effects: it creates the staged partial, and FTP's writes and renames probe
//! files. The conflict question cannot run those, so each backend offers a
//! preview that only reads: [`ReplacePreview`]. It answers
//! [`InPlace`](ReplacePreview::InPlace) only when it knows the upload will
//! write the destination itself, so a stopped upload leaves it incomplete;
//! anything it cannot tell is [`Unknown`](ReplacePreview::Unknown), and the
//! question then says nothing about it.

use serde::{Deserialize, Serialize};

/// How an upload over an existing file would write it, as far as a preview
/// that changes nothing can tell (#9214).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum ReplacePreview {
    /// The upload writes a hidden partial and swaps it into place: the old
    /// file stays whole until the new one has fully arrived.
    Staged,
    /// The upload writes the destination itself: if it stops, the file is
    /// left incomplete.
    InPlace,
    /// The preview cannot tell without changing something on the server.
    Unknown,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_as_the_frontend_reads_it() {
        let names: Vec<_> = [
            ReplacePreview::Staged,
            ReplacePreview::InPlace,
            ReplacePreview::Unknown,
        ]
        .iter()
        .map(|p| serde_json::to_value(p).expect("json"))
        .collect();
        assert_eq!(names, ["staged", "inPlace", "unknown"]);
    }
}
