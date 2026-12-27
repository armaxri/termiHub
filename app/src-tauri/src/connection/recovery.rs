use serde::Serialize;

/// What kind of startup warning a [`RecoveryWarning`] is (#8571, #9370).
///
/// The startup dialog words, marks and groups each kind differently, so its
/// lead sentence never contradicts a row: a repaired file is a failure that
/// was handled, a reset or unavailable feature is a loss for now, a
/// newer-version file is a warning that nothing was touched.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum RecoveryWarningKind {
    /// Something needed attention while starting; the message says what
    /// happened. Used when none of the more specific kinds fits.
    #[default]
    Recovered,
    /// A corrupt file was repaired: the unreadable parts were dropped or
    /// replaced and the rest was kept.
    Repaired,
    /// A file could not be used and its contents were reset to defaults.
    Reset,
    /// A feature could not start and is unavailable until termiHub restarts.
    UnavailableUntilRestart,
    /// Restoring a backup failed, in whole or in part.
    RestoreFailed,
    /// A file was written by a newer termiHub. It was left unchanged and is not
    /// used or written by this older build until the user updates.
    NewerVersion,
}

/// A warning generated during file recovery.
///
/// The TypeScript DTO is generated from this struct via ts-rs.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct RecoveryWarning {
    /// The file that was recovered (e.g. "connections.json").
    pub file_name: String,
    /// Human-readable summary of what happened.
    pub message: String,
    /// Optional technical details (e.g. the serde parse error).
    pub details: Option<String>,
    /// What kind of warning this is; decides the startup dialog's wording.
    pub kind: RecoveryWarningKind,
    /// Where the original file was backed up before it was changed, when it
    /// was (#9370). The startup dialog shows it and offers to open its folder.
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
}

/// Result of loading a file with recovery.
pub struct RecoveryResult<T> {
    pub data: T,
    pub warnings: Vec<RecoveryWarning>,
}
