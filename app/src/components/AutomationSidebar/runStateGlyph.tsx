import type { ReactElement } from "react";
import { Spinner, type StatusTone } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { failureGlyph } from "@/components/Sidebar/wordMark";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { runOutcomeGlyph } from "./RunOutcomeIcon";

/** A run's state: still running, or how it ended. */
export type RunGlyphState = "running" | AutomationRun["status"];

/**
 * The tone of how a run ended, so an ended run draws the History's one outcome
 * glyph ({@link runOutcomeGlyph}, #8585): a stopped run is neutral, the stop square.
 */
const RUN_STATUS_TONE: Record<AutomationRun["status"], StatusTone> = {
  completed: "success",
  failed: "error",
  cancelled: "neutral",
};

/**
 * The one glyph of a run's state (#8584), wherever a run is shown: an
 * automation row's running and failed marks and a program's output panel.
 * Running is the shared spinner; failed is the failure glyph of every row
 * mark; an ended run draws the History's outcome glyph (#8585). Decorative:
 * the state is said in words beside it.
 */
export function runStateGlyph(state: RunGlyphState): ReactElement {
  if (state === "running") return <Spinner size={ICON_SIZE.xs} label={null} />;
  if (state === "failed") return failureGlyph();
  const Icon = runOutcomeGlyph(RUN_STATUS_TONE[state]);
  return <Icon size={ICON_SIZE.xs} aria-hidden="true" data-icon={state} />;
}
