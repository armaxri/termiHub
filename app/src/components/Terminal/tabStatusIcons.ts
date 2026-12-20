import {
  Circle,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  CircleStop,
  LoaderCircle,
  MonitorX,
} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { LucideIcon } from "lucide-react";
import type { TabStatus } from "@/utils/tabStatus";
import { connectionStateWord, processExitedWord } from "@/utils/connectionStateCopy";
import { t } from "@/i18n/catalog";

/**
 * Human-readable label for each connection status, used as the dot's tooltip.
 * The connection states take the one wording (#6159): a session that dropped
 * or was ended reads "Session ended".
 */
export const STATUS_LABELS: Record<TabStatus, string> = {
  connecting: connectionStateWord("connecting"),
  starting: "Waiting for the shell's first prompt",
  connected: connectionStateWord("connected"),
  failed: connectionStateWord("failed"),
  disconnected: connectionStateWord("ended"),
  exited: processExitedWord(),
  evicted: t("terminal.evicted.status"),
  finished: "Finished",
  checking: "Checking the agent…",
  unknown: "Agent setup outcome unknown",
};

/**
 * A distinct icon shape per status. The status indicator was previously
 * a colour-only dot, legible only on hover — failing the WCAG "use of colour"
 * criterion and unclear at a glance. Each state now has its own silhouette
 * (filled disc / spinner / the failure glyph, `MEANING_ICONS.failure` / unplugged) so it is distinguishable
 * without relying on colour or a tooltip; colour and the persistent `aria-label`
 * remain as redundant cues.
 */
export const STATUS_ICON: Record<TabStatus, LucideIcon> = {
  connecting: LoaderCircle,
  starting: CircleDashed,
  connected: Circle,
  failed: MEANING_ICONS.failure,
  disconnected: MEANING_ICONS.disconnect,
  // A process that exited is no lost connection (#5955): a neutral stop sign.
  exited: CircleStop,
  evicted: MonitorX,
  finished: CheckCircle2,
  checking: CircleDashed,
  unknown: CircleHelp,
};
