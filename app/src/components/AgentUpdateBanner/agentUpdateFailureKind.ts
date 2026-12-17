/*
 * The agent update failure kinds, in a module of their own so the store can
 * name them without importing the toast and copy code (a type cycle).
 */

/**
 * Why an agent update did not happen (#7126). The first three are the agent's
 * own refusals, carried as typed IPC error codes; `rolledBack`, `notStarting`
 * and `versionMismatch` (#7668) are the outcomes the Update agent dialog reads
 * from the deploy result; `diskFull` and `noWriteAccess` (#7882) are the
 * common causes of an apply that failed on the host, as setup names them;
 * `failed` is everything else.
 */
export type AgentUpdateFailureKind =
  | "signature"
  | "downgrade"
  | "unauthorized"
  | "noWriteAccess"
  | "diskFull"
  | "rolledBack"
  | "notStarting"
  | "versionMismatch"
  | "failed";

/** Every kind, for the copy-table tests. */
export const AGENT_UPDATE_FAILURE_KINDS: readonly AgentUpdateFailureKind[] = [
  "signature",
  "downgrade",
  "unauthorized",
  "noWriteAccess",
  "diskFull",
  "rolledBack",
  "notStarting",
  "versionMismatch",
  "failed",
];
