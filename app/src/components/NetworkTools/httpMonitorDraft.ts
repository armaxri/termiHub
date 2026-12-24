import type { HttpMonitorState } from "@/types/network";
import { hostChoice } from "@/utils/hostChoice";
import { THIS_COMPUTER, type RunLocation } from "@/utils/runLocation";
import { isValidHttpUrl, validateIntRange } from "@/utils/fieldValidation";
import { normalizeItemDescription } from "@/utils/itemDescription";

/**
 * The HTTP monitor form's values (#6343): a new monitor's, or a saved one's
 * while it is edited. Its times are in milliseconds, as every network tool's
 * are ("Every (ms)", "Timeout (ms)", #8341), and as the API takes them.
 */
export interface HttpMonitorDraft {
  url: string;
  intervalMs: number | "";
  method: string;
  expectedStatus: number | "";
  timeoutMs: number | "";
  /** Opt-in for loopback / private targets (#4017). */
  allowPrivateNetwork: boolean;
  /** The row name the sidebar shows (#5789); blank falls back to the URL. */
  name: string;
  /** The one-line description, a line of the row's tooltip; blank shows none. */
  description: string;
  /** Where it runs; `null` while that is the question to answer. */
  runLocation: RunLocation | null;
}

/** The shortest interval between checks: the backend's `MIN_INTERVAL_MS`. */
export const MIN_INTERVAL_MS = 1_000;
/** The longest interval between checks: a day. */
export const MAX_INTERVAL_MS = 86_400_000;
/** The shortest timeout of a check. */
export const MIN_TIMEOUT_MS = 100;
/** The longest timeout of a check: an hour. */
export const MAX_TIMEOUT_MS = 3_600_000;

/**
 * Where the description shows (#8341): the monitor row is one line, its name
 * and its mark, so the description is its tooltip's line, not a second row line.
 */
export const MONITOR_DESCRIPTION_HINT = "Shown when you hover the monitor in the sidebar.";

/**
 * A time field's value in words under it (#8341), "= 30 s", so a value in
 * milliseconds is never read 1000 times off; nothing while it is empty.
 */
export function msInWords(ms: number | ""): string | undefined {
  if (ms === "" || !Number.isFinite(ms) || ms <= 0) return undefined;
  if (ms < 1000) return `= ${ms} ms`;
  const secs = ms / 1000;
  if (secs < 60) return `= ${Number(secs.toFixed(1))} s`;
  const mins = secs / 60;
  if (mins < 60) return `= ${Number(mins.toFixed(1))} min`;
  return `= ${Number((mins / 60).toFixed(1))} h`;
}

/** A new monitor's draft. */
export const NEW_DRAFT: HttpMonitorDraft = {
  url: "https://",
  intervalMs: 30_000,
  method: "GET",
  expectedStatus: 200,
  timeoutMs: 10_000,
  allowPrivateNetwork: false,
  name: "",
  description: "",
  runLocation: THIS_COMPUTER,
};

/** Where a saved monitor runs, as the form's Run on; `null` when unreadable. */
export function runLocationOf(monitor: HttpMonitorState): RunLocation | null {
  const host = hostChoice(monitor.config.host);
  if (host.kind === "agent") return { kind: "agent", agentId: host.agentId };
  return host.kind === "thisComputer" ? THIS_COMPUTER : null;
}

/** A saved monitor's settings as the form's values. */
export function draftFromMonitor(monitor: HttpMonitorState): HttpMonitorDraft {
  const { config } = monitor;
  return {
    url: config.url,
    intervalMs: config.intervalMs,
    method: config.method,
    expectedStatus: config.expectedStatus ?? "",
    timeoutMs: config.timeoutMs,
    allowPrivateNetwork: config.allowPrivateNetwork ?? false,
    name: config.name ?? "",
    description: config.description ?? "",
    runLocation: runLocationOf(monitor),
  };
}

/** What is wrong with a draft's fields; `url` only once it was left. */
export interface DraftErrors {
  url: string | null;
  interval: string | null;
  timeout: string | null;
  status: string | null;
  /** Whether it can be saved. */
  valid: boolean;
}

/** Check a draft. `urlLeft`: the URL field was left, so it may say it is wrong. */
export function draftErrors(draft: HttpMonitorDraft, urlLeft: boolean): DraftErrors {
  const urlValid = isValidHttpUrl(draft.url);
  // The bare "https://" it starts with is not yet an answer to complain about.
  const urlTyped = draft.url.trim() !== "" && draft.url.trim() !== "https://";
  // At least a second between checks, as the backend clamps it; at most a day.
  const interval = validateIntRange(draft.intervalMs, {
    min: MIN_INTERVAL_MS,
    max: MAX_INTERVAL_MS,
    label: "Interval",
  });
  const timeout = validateIntRange(draft.timeoutMs, {
    min: MIN_TIMEOUT_MS,
    max: MAX_TIMEOUT_MS,
    label: "Timeout",
  });
  const status = validateIntRange(draft.expectedStatus, {
    min: 100,
    max: 599,
    label: "Expected status",
    allowEmpty: true,
  });
  return {
    url: urlLeft && urlTyped && !urlValid ? "Enter a valid http(s) URL" : null,
    interval,
    timeout,
    status,
    valid: urlValid && !interval && !timeout && !status && draft.runLocation !== null,
  };
}

/** The arguments the start and update commands take, after the id. */
export type DraftArgs = [
  url: string,
  intervalMs: number,
  method: string,
  expectedStatus: number | undefined,
  timeoutMs: number,
  runLocation: RunLocation,
  allowPrivateNetwork: boolean,
  name: string | undefined,
  description: string | undefined,
];

/** A valid draft as the start / update commands' arguments. */
export function draftArgs(draft: HttpMonitorDraft, runLocation: RunLocation): DraftArgs {
  return [
    draft.url.trim(),
    Number(draft.intervalMs),
    draft.method,
    draft.expectedStatus !== "" ? draft.expectedStatus : undefined,
    Number(draft.timeoutMs),
    runLocation,
    draft.allowPrivateNetwork,
    normalizeItemDescription(draft.name),
    normalizeItemDescription(draft.description),
  ];
}
