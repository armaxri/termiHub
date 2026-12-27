import { Circle, CircleDashed, CircleStop, Hourglass, LoaderCircle, MonitorX } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { LucideIcon } from "lucide-react";
import type { TabStatus } from "@/utils/tabStatus";
import type { SessionEndKind } from "./dropCopy";
import { SESSION_END_ICONS, SESSION_END_TONES } from "./sessionEndIcons";
import { SETUP_OUTCOME_HEADINGS, SETUP_OUTCOME_ICONS } from "./agentSetupOutcomeIcons";
import { connectionStateWord, processExitedWord } from "@/utils/connectionStateCopy";
import { t } from "@/i18n/catalog";

/**
 * Human-readable label for each connection status, used as the dot's tooltip.
 * The connection states take the one wording (#6159): a session that dropped
 * or was ended reads "Session ended".
 */
export const STATUS_LABELS: Record<TabStatus, string> = {
  connecting: connectionStateWord("connecting"),
  // Named by what it waits for (`tabWaitingLabel`, #9390); this is the word.
  waiting: t("terminal.waiting.status"),
  starting: "Waiting for the shell's first prompt",
  connected: connectionStateWord("connected"),
  degraded: t("service.tab.targetRefused"),
  failed: connectionStateWord("failed"),
  disconnected: connectionStateWord("ended"),
  exited: processExitedWord(),
  evicted: t("terminal.evicted.status"),
  finished: "Finished",
  cancelled: SETUP_OUTCOME_HEADINGS.cancelled,
  checking: SETUP_OUTCOME_HEADINGS.checking,
  unknown: SETUP_OUTCOME_HEADINGS.unknown,
};

/**
 * A distinct icon shape per status. The status indicator was previously
 * a colour-only dot, legible only on hover — failing the WCAG "use of colour"
 * criterion and unclear at a glance. Each state now has its own silhouette
 * (filled disc / spinner / the failure glyph, `MEANING_ICONS.failure` / an
 * ended session's mark) so it is distinguishable without relying on colour or
 * a tooltip; colour and the persistent `aria-label` remain as redundant cues.
 * An ended session's mark follows its cause ({@link sessionEndMarkIcon}); the
 * `disconnected` entry is the mark of an end with no known cause, which the
 * session-end notice reads as a dropped link too.
 */
export const STATUS_ICON: Record<TabStatus, LucideIcon> = {
  connecting: LoaderCircle,
  // Waits for its device or its agent (#9390): steady, since nothing is
  // being tried; the hourglass, as a held initial command's notice draws.
  waiting: Hourglass,
  starting: CircleDashed,
  connected: Circle,
  // Runs but does not work (#8414): the warning triangle, as its row's mark.
  degraded: MEANING_ICONS.warning,
  failed: MEANING_ICONS.failure,
  disconnected: SESSION_END_ICONS.link,
  // A process that exited is no lost connection (#5955): a neutral stop sign.
  exited: CircleStop,
  evicted: MonitorX,
  // An agent setup tab's outcome draws its notice's icon (#8282); a failed
  // setup is `failed`, the failure octagon above.
  finished: SETUP_OUTCOME_ICONS.installed,
  cancelled: SETUP_OUTCOME_ICONS.cancelled,
  checking: SETUP_OUTCOME_ICONS.checking,
  unknown: SETUP_OUTCOME_ICONS.unknown,
};

/**
 * The mark of a session that ended, by its kind of end (#8279): the icon the
 * terminal's session-end notice draws for the same cause (`SESSION_END_ICONS`),
 * so a tab, the agent's session list, the terminal banner and a remote
 * desktop's "Session ended" never disagree. The unplug is drawn only when the
 * user disconnected. A process exit keeps the tab's stop sign: in a tab strip
 * the notice's terminal glyph would read as "a terminal tab", not a state.
 */
export function sessionEndMarkIcon(kind: SessionEndKind): LucideIcon {
  return kind === "exited" ? STATUS_ICON.exited : SESSION_END_ICONS[kind];
}

/**
 * Whether an ended session's mark is calm (#8279): the notice's tone for the
 * same cause (`SESSION_END_TONES`). Only a dropped link and a lost device are
 * a warning, drawn in the alert colour.
 */
export function isCalmSessionEnd(kind: SessionEndKind): boolean {
  return SESSION_END_TONES[kind] === "neutral";
}
