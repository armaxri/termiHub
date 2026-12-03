import type { HttpMonitorState } from "@/types/network";
import { hostChoice } from "@/utils/hostChoice";
import { THIS_COMPUTER, type RunLocation } from "@/utils/runLocation";
import { isValidHttpUrl, validateIntRange } from "@/utils/fieldValidation";
import { normalizeItemDescription } from "@/utils/itemDescription";

/**
 * The HTTP monitor form's values (#6343): a new monitor's, or a saved one's
 * while it is edited. The panel shows seconds; the API takes milliseconds.
 */
export interface HttpMonitorDraft {
  url: string;
  intervalSecs: number | "";
  method: string;
  expectedStatus: number | "";
  timeoutSecs: number | "";
  /** SEC-008 opt-in for loopback / private targets (#4017). */
  allowPrivateNetwork: boolean;
  /** The row name the sidebar shows (#5789); blank falls back to the URL. */
  name: string;
  /** The one-line description under the name; blank shows none. */
  description: string;
  /** Where it runs; `null` while that is the question to answer (F-009). */
  runLocation: RunLocation | null;
}

/** A new monitor's draft. */
export const NEW_DRAFT: HttpMonitorDraft = {
  url: "https://",
  intervalSecs: 30,
  method: "GET",
  expectedStatus: 200,
  timeoutSecs: 10,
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
    intervalSecs: Math.round(config.intervalMs / 1000),
    method: config.method,
    expectedStatus: config.expectedStatus ?? "",
    timeoutSecs: Math.round(config.timeoutMs / 1000),
    allowPrivateNetwork: config.allowPrivateNetwork ?? false,
    name: config.name ?? "",
    description: config.description ?? "",
    runLocation: runLocationOf(monitor),
  };
}

/** What is wrong with a draft's fields; `url` only once it was left (F-009). */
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
  const interval = validateIntRange(draft.intervalSecs, {
    min: 1,
    max: 86_400,
    label: "Interval",
  });
  const timeout = validateIntRange(draft.timeoutSecs, { min: 1, max: 3600, label: "Timeout" });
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
    Number(draft.intervalSecs) * 1000,
    draft.method,
    draft.expectedStatus !== "" ? draft.expectedStatus : undefined,
    Number(draft.timeoutSecs) * 1000,
    runLocation,
    draft.allowPrivateNetwork,
    normalizeItemDescription(draft.name),
    normalizeItemDescription(draft.description),
  ];
}
