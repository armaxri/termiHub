import { CircleDot, Radio, type LucideIcon } from "lucide-react";
import { StopIcon } from "@/components/ui/StopIcon";
import { t } from "@/i18n/catalog";
import { actionMenuEntry } from "@/services/actionLabel";

/**
 * The one source of a terminal's session-action rows (#9750): Broadcast,
 * Log session output and Record. The toolbar's "…" menu, the tab menu and
 * the in-terminal menu all build these rows from here, which names them from
 * the palette's action ids and state labels (`actionMenuEntry`), so every
 * menu says the same words, shows the same key and draws the same icon.
 */

/** A command row: its words, its key and its icon. */
export interface SessionActionRow {
  label: string;
  shortcut: string | null;
  icon: LucideIcon;
}

/** An on/off row: its words, key, description and whether it is on. */
export interface SessionToggleRow {
  label: string;
  shortcut: string | null;
  description: string;
  checked: boolean;
}

/**
 * Broadcast: "Start broadcasting input…" while none runs (a click asks for the
 * scope, #1956, so the idle row never names one), "Stop broadcasting input"
 * while one runs.
 */
export function broadcastRow(broadcasting: boolean): SessionActionRow {
  return {
    ...actionMenuEntry("toggle-broadcast", { broadcasting }),
    icon: broadcasting ? StopIcon : Radio,
  };
}

/**
 * Log session output: an on/off setting, so the label stays put and the check
 * box says whether it is on (#5849, #8044).
 */
export function loggingRow(logging: boolean): SessionToggleRow {
  return {
    ...actionMenuEntry("toggle-session-logging"),
    description: t("terminalToolbar.logging.description"),
    checked: logging,
  };
}

/**
 * Record: "Start recording in <terminal>" or "Stop recording", the palette's
 * words (#8734). `target` is the terminal a new recording starts in.
 */
export function recordRow(recording: boolean, target: string | null): SessionActionRow {
  return {
    ...actionMenuEntry("toggle-macro-recording", { recording, runTarget: target }),
    icon: recording ? StopIcon : CircleDot,
  };
}
