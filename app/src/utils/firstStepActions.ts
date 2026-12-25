import { Plus, type LucideIcon } from "lucide-react";
import { ImportIcon } from "@/components/ui/transferIcons";
import { MEANING_ICONS } from "./meaningIcons";

/**
 * The label and glyph of one first-step action (#8537).
 */
export interface FirstStepAction {
  /** The button and menu label. */
  label: string;
  /**
   * The palette's label, where it differs from {@link label}: a command that
   * opens an editor or a dialog ends in "…" there.
   */
  commandLabel: string;
  /** The one glyph every surface draws for this action. */
  icon: LucideIcon;
}

/**
 * The first steps a new user is offered, defined once (#8537). The start
 * screen (`EmptyWindowState`), the Connections empty state and "New" menu, the
 * file browser's empty state and the command palette (`appCommands`,
 * `commandIcons`) all read the label and glyph from here, so one action looks
 * the same on every surface: same look, same implementation.
 *
 * - `newConnection`: the plus, as on every "New …" in the sidebar.
 * - `newTerminal`: the terminal meaning glyph (`MEANING_ICONS.terminal`).
 * - `importFromTool`: the import glyph, data coming in from another tool.
 * - `restoreFromBackup`: its own meaning glyph (`MEANING_ICONS.restoreBackup`),
 *   so it never looks like Import beside it.
 *
 * Each surface keeps its own handler, because the scope differs (a panel's
 * "New terminal" opens in that panel, the palette's in the active one).
 */
export const FIRST_STEP_ACTIONS = {
  newConnection: {
    label: "New connection",
    commandLabel: "New connection…",
    icon: Plus,
  },
  newTerminal: {
    label: "New terminal",
    commandLabel: "New terminal",
    icon: MEANING_ICONS.terminal,
  },
  importFromTool: {
    label: "Import from another tool…",
    commandLabel: "Import from another tool…",
    icon: ImportIcon,
  },
  restoreFromBackup: {
    label: "Restore from backup…",
    commandLabel: "Restore from backup…",
    icon: MEANING_ICONS.restoreBackup,
  },
} as const satisfies Record<string, FirstStepAction>;

/** The import route's label on the first-run surfaces (#6578). */
export const IMPORT_FROM_TOOL_LABEL = FIRST_STEP_ACTIONS.importFromTool.label;

/** The backup route's label on the start screen and in the palette (#8535). */
export const RESTORE_FROM_BACKUP_LABEL = FIRST_STEP_ACTIONS.restoreFromBackup.label;
