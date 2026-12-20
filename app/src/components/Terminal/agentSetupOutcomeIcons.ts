import { CheckCircle2, CircleHelp, ScanSearch, type LucideIcon } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/**
 * How an agent setup tab's setup ended, as its strip says it (#5865, #5992).
 * The one list the setup notice and the tab's status mark share (#8282).
 */
export type AgentSetupOutcomeKind = "installed" | "failed" | "cancelled" | "checking" | "unknown";

/**
 * The icon per setup outcome (#8282): the one source the setup tab's notice
 * and the tab's status mark draw, so a failed setup shows the failure
 * octagon and a cancelled one the stop glyph on both. An installed agent's
 * notice may swap its check for its reachability (#7546); the base is the
 * check here.
 */
export const SETUP_OUTCOME_ICONS: Record<AgentSetupOutcomeKind, LucideIcon> = {
  installed: CheckCircle2,
  failed: MEANING_ICONS.failure,
  cancelled: MEANING_ICONS.stop,
  checking: ScanSearch,
  unknown: CircleHelp,
};

/**
 * The tone of each outcome's icon (#8282), shared by the notice's icon and the
 * tab's mark: only a failure is drawn in the error colour, an install in the
 * success colour, everything else neutral.
 */
export const SETUP_OUTCOME_TONES: Record<AgentSetupOutcomeKind, "success" | "error" | "neutral"> = {
  installed: "success",
  failed: "error",
  cancelled: "neutral",
  checking: "neutral",
  unknown: "neutral",
};

/** The heading of each outcome's notice, also the tab mark's name (#8282). */
export const SETUP_OUTCOME_HEADINGS: Record<AgentSetupOutcomeKind, string> = {
  installed: "Agent installed",
  failed: "Agent setup failed",
  cancelled: "Agent setup cancelled",
  checking: "Checking the agent…",
  unknown: "Agent setup outcome unknown",
};
