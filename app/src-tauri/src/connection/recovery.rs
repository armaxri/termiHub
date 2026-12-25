use serde::Serialize;

/// What kind of startup warning a [`RecoveryWarning`] is (#8571).
///
/// The startup dialog words and marks each kind differently: a repaired file is
/// a failure that was handled, a newer-version file is a warning that nothing
/// was touched.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum RecoveryWarningKind {
    /// A file needed recovery: it was repaired, reset or partly dropped, with
    /// the original backed up where possible.
    #[default]
    Recovered,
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
}

/// Result of loading a file with recovery.
pub struct RecoveryResult<T> {
    pub data: T,
    pub warnings: Vec<RecoveryWarning>,
}
