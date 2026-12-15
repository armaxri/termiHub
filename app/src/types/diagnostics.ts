/**
 * Local crash-report and diagnostics-export types, generated from
 * their Rust source of truth via ts-rs (#3088):
 * `app/src-tauri/src/commands/diagnostics.rs`,
 * `app/src-tauri/src/utils/diagnostics_bundle.rs`,
 * `app/src-tauri/src/utils/agent_crash_reports.rs`,
 * `app/src-tauri/src/utils/agent_logs.rs` and the agent protocol's
 * `CrashReportSummary` / `LogFileSummary` (`crates/core/src/protocol/methods.rs`).
 */

/** The newest crash report the user has not yet been told about. */
export type { CrashReportNotice } from "./generated/CrashReportNotice";

/** One local crash report, for the list in Settings ▸ Diagnostics (#7020). */
export type { LocalCrashReport } from "./generated/LocalCrashReport";

/** One file a diagnostics export would include (Rust `BundleEntryInfo`). */
export type { DiagnosticsBundleEntry } from "./generated/DiagnosticsBundleEntry";

/** Result of writing a diagnostics bundle. */
export type { DiagnosticsExportResult } from "./generated/DiagnosticsExportResult";

/** A connected agent's crash reports, for the export preview (#3574). */
export type { AgentCrashReports } from "./generated/AgentCrashReports";

/** A remote agent crash report the user chose to include in the export. */
export type { AgentCrashReportRef } from "./generated/AgentCrashReportRef";

/** A connected agent's log files, for the export preview (#4519). */
export type { AgentLogs } from "./generated/AgentLogs";

/** A remote agent log file the user chose to include in the export. */
export type { AgentLogRef } from "./generated/AgentLogRef";

/**
 * A remote agent that crashed since it was last connected (#3593): its newest
 * new crash report. Generated from `AgentCrashNotice` in
 * `app/src-tauri/src/utils/agent_crash_notice.rs` via ts-rs (#3088).
 */
export type { AgentCrashNotice } from "./generated/AgentCrashNotice";
