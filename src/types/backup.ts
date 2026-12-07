// Unified backup and restore DTOs (PROD-068), generated from their Rust source
// of truth (`src-tauri/src/backup`) via ts-rs. Errors reuse the credential
// vault's `VaultError` (`kind` + `message`), see `isVaultError` in api.ts.
export type { BackupCredentialsPreview } from "./generated/BackupCredentialsPreview";
export type { BackupExportOptions } from "./generated/BackupExportOptions";
export type { BackupExportResult } from "./generated/BackupExportResult";
export type { BackupHeader } from "./generated/BackupHeader";
export type { BackupRestorePreview } from "./generated/BackupRestorePreview";
export type { BackupRestoreRequest } from "./generated/BackupRestoreRequest";
export type { BackupRestoreResult } from "./generated/BackupRestoreResult";
export type { BackupSectionInfo } from "./generated/BackupSectionInfo";
export type { BackupSectionPreview } from "./generated/BackupSectionPreview";
export type { RestoredStart } from "./generated/RestoredStart";
export type { OtherFileKind } from "./generated/OtherFileKind";
export type { RestoreMode } from "./generated/RestoreMode";
export type { RestoreSafetyNotice } from "./generated/RestoreSafetyNotice";
export type { SafetyCopyRecord } from "./generated/SafetyCopyRecord";
export type { SafetyNoticeKind } from "./generated/SafetyNoticeKind";
