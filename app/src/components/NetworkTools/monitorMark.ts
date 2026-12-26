import { failureGlyph } from "@/components/Sidebar/wordMark";
import { runStateMark, type RunStateMark } from "@/components/Sidebar/runStateMark";
import { monitorMarkWord, monitorRunState, type MonitorStateKind } from "./monitorRow";

/**
 * The mark of a monitor in state `kind` (#9039): the service row's mark for
 * the same state (`runStateMark`), so no mark means stopped in Services and
 * Network tools alike. Paused and stopped after a failed check have no service
 * twin and keep their word: "Paused", and "Stopped" beside the failure octagon
 * (#8333). `null` for one the user stopped. Its sidebar row and the monitor
 * page's header (#9093) both draw it, so they can never disagree.
 */
export function monitorMark(
  kind: MonitorStateKind,
  text: string,
  stopOwed: boolean
): RunStateMark | null {
  const state = monitorRunState(kind, stopOwed);
  if (state) return runStateMark(state, text);
  const word = monitorMarkWord(kind);
  if (!word) return null;
  return kind === "lastCheckFailed"
    ? { word, text, tone: "error", children: failureGlyph() }
    : { word, text, tone: "muted" };
}
