import { CheckCircle2, type LucideIcon } from "lucide-react";
import type { ReactElement } from "react";
import { Spinner } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { failureGlyph } from "@/components/Sidebar/wordMark";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/**
 * The icon of how a run ended, beside its outcome word in the History and on
 * a program's output panel (#6214, #8584): its shape, not only its colour,
 * differs.
 */
export const RUN_OUTCOME_ICON: Record<AutomationRun["status"], LucideIcon> = {
  completed: CheckCircle2,
  failed: MEANING_ICONS.failure,
  cancelled: MEANING_ICONS.stop,
};

/** A run's state: still running, or how it ended. */
export type RunGlyphState = "running" | AutomationRun["status"];

/**
 * The one glyph of a run's state (#8584), wherever a run is shown: an
 * automation row's running and failed marks and a program's output panel.
 * Running is the shared spinner; failed is the failure glyph of every row
 * mark; an ended run draws its {@link RUN_OUTCOME_ICON}. Decorative: the state
 * is said in words beside it.
 */
export function runStateGlyph(state: RunGlyphState): ReactElement {
  if (state === "running") return <Spinner size={ICON_SIZE.xs} label={null} />;
  if (state === "failed") return failureGlyph();
  const Icon = RUN_OUTCOME_ICON[state];
  return <Icon size={ICON_SIZE.xs} aria-hidden="true" data-icon={state} />;
}
