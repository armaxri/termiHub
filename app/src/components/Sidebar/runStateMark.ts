import { createElement, type ReactElement } from "react";
import { Spinner } from "@/components/ui/Spinner";
import { StatusDot } from "@/components/ui/StatusDot";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { serviceStateDot } from "@/utils/serviceState";
import type { TreeRowMarkTone, TreeRowMarkWord } from "./TreeListRow";
import { failureMark, warningMark, wordMark } from "./wordMark";

/**
 * The states a long-running background job's row shows, wherever it is listed
 * (#9039): a service, a tunnel, a file server and an HTTP monitor. Each list
 * maps its own states onto these, so one state looks one way in every list.
 *
 * - `running`: it works now.
 * - `stopped`: stopped by the user; no mark, as a closed connection.
 * - `starting`, `reconnecting`, `stopping`, `checking`, `launching`: on its
 *   way, each with its own word beside the shared spinner (#8414), never one
 *   spinner for all. `launching` is a workspace that opens its tabs (#9276).
 * - `stopPending`: a stop that waits for its agent: "Pending", no spinner, as
 *   nothing happens until the agent is back (#8414).
 * - `failed`: its last attempt failed.
 * - `failing`: it runs, but something is off.
 * - `offline`: its agent is not connected.
 */
export type RunState =
  | "running"
  | "stopped"
  | "starting"
  | "reconnecting"
  | "stopping"
  | "checking"
  | "launching"
  | "stopPending"
  | "failed"
  | "failing"
  | "offline";

/** A state on its way: the spinner and its word. */
export type OnItsWayState = "starting" | "reconnecting" | "stopping" | "checking" | "launching";

/** The word each state on its way shows beside the spinner (#8414, #9039). */
export const ON_ITS_WAY_WORDS = {
  starting: "service.state.starting",
  reconnecting: "service.state.reconnecting",
  stopping: "service.state.stopping",
  checking: "monitor.state.checking",
  launching: "workspace.state.launching",
} as const satisfies Record<OnItsWayState, TreeRowMarkWord>;

/** What a run-state mark is given; spread it on a `TreeRowMark`. */
export interface RunStateMark {
  /** Its tooltip and accessible name. */
  text: string;
  tone?: TreeRowMarkTone;
  word?: TreeRowMarkWord;
  children?: ReactElement;
}

/** A detail of what a mark says; empty ones are left out. */
type Detail = string | null | undefined | false;

/** The green "running" dot every list draws for a job that works now (#8164). */
function runningDot(): ReactElement {
  return createElement(StatusDot, { ...serviceStateDot("running"), size: "sm", ariaHidden: true });
}

/**
 * The one mark of a job in `state` (#9039), the same in Services and Network
 * tools: the green dot while it runs, none once the user stopped it, the
 * spinner with its own word while it is on its way ("Pending" while its stop
 * waits for its agent), the failure mark when it
 * failed, the warning mark when it runs but something is off, and "Offline"
 * when its agent is gone. `details` are what it says after its word (its
 * tooltip). `null` for a stopped one.
 */
export function runStateMark(state: "stopped", ...details: readonly Detail[]): null;
export function runStateMark(
  state: Exclude<RunState, "stopped">,
  ...details: readonly Detail[]
): RunStateMark;
export function runStateMark(state: RunState, ...details: readonly Detail[]): RunStateMark | null;
export function runStateMark(state: RunState, ...details: readonly Detail[]): RunStateMark | null {
  const said = details.filter((detail): detail is string => !!detail && detail.trim() !== "");
  switch (state) {
    case "running":
      return { text: said.join(" · "), children: runningDot() };
    case "stopped":
      return null;
    case "starting":
    case "reconnecting":
    case "stopping":
    case "checking":
    case "launching":
      return {
        ...wordMark(ON_ITS_WAY_WORDS[state], ...said),
        tone: "strong",
        children: createElement(Spinner, { size: ICON_SIZE.xs, label: null }),
      };
    case "stopPending":
      return wordMark("service.mark.pending", ...said);
    case "failed":
      return failureMark(said.join(" · "));
    case "failing":
      return warningMark(said.join(" · "));
    case "offline":
      return wordMark("treeRow.mark.offline", ...said);
  }
}
