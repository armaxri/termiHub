// The monitoring DTOs are generated from their Rust source of truth via ts-rs
// (ts-rs rollout #3088): `SystemStats`, `MonitorStatus`,
// `MonitorStatusReason`, `ProcessInfo`, `KillSignal` and the process-list
// query/listing (#9208) from core
// `crates/core/src/monitoring/`, and `MonitoringEntry` from the projection record in
// `app/src-tauri/src/system_monitor_projection/store.rs` (as is the history-ring
// `MonitorHistorySample`, #3204).
export type { MonitorHistorySample } from "./generated/MonitorHistorySample";
export type { MonitorStatus } from "./generated/MonitorStatus";
export type { MonitorStatusReason } from "./generated/MonitorStatusReason";
export type { MonitoringEntry } from "./generated/MonitoringEntry";
export type { SystemStats } from "./generated/SystemStats";
export type { ProcessInfo } from "./generated/ProcessInfo";
export type { KillSignal } from "./generated/KillSignal";
export type { ProcessListQuery } from "./generated/ProcessListQuery";
export type { ProcessListing } from "./generated/ProcessListing";
export type { ProcessSortKey } from "./generated/ProcessSortKey";

/** Selectable monitoring refresh intervals, in milliseconds (#1233). */
export const MONITORING_INTERVAL_OPTIONS = [1000, 2000, 5000, 10000] as const;

/** Default monitoring refresh interval in milliseconds (#1233). */
export const DEFAULT_MONITORING_INTERVAL_MS = 2000;
