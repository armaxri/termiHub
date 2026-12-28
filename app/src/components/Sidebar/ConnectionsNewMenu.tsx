import { FolderPlus, Plus } from "lucide-react";
import type { ToolbarAction } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import { actionMenuEntry } from "@/services/actionLabel";
import type { LocalShellChoice, LocalShellChoices } from "@/utils/localShellChoices";
import { shellChoiceMenuEntries } from "@/components/Terminal/shellChoiceMenu";

/** Handlers of {@link connectionsNewAction}. */
export interface ConnectionsNewMenuProps {
  /** Opens the new-connection editor. */
  onNewConnection: () => void;
  /** Shows the inline new-folder input (runs once the menu has closed). */
  onNewFolder: () => void;
  /** The local shell choices New terminal offers (#8845). */
  shellChoices: LocalShellChoices;
  /** Opens a terminal with the chosen shell. */
  onNewTerminal: (choice: LocalShellChoice) => void;
  /**
   * Why a new connection or folder cannot be saved (a newer termiHub saved the
   * connections, #9368): those rows say it and do nothing. New terminal stays.
   */
  lockedReason?: string | null;
}

/**
 * The Connections toolbar's one "New ▾" action (#5848), the first action of
 * its `SidebarToolbar` (#8144).
 *
 * It replaces three bare icons (new folder, "+", import) that a first-time
 * user could not tell apart without hovering each one. It opens a menu of
 * kinds, so it reads "New ▾" (docs/design-system.md, "Header order"), and each
 * entry names what it creates. The test ids are the ones the icons had, so the
 * harness keeps finding them once the menu is open. It holds only new things:
 * import and export sit in the toolbar's "…" (#8178). "New terminal" opens
 * the local shell choices, the same rows as the tab bar's "+ ▾" (#8845), its empty-state row
 * included: the submenu opens even while the list is empty (#8979).
 */
export function connectionsNewAction({
  onNewConnection,
  onNewFolder,
  shellChoices,
  onNewTerminal,
  lockedReason = null,
}: ConnectionsNewMenuProps): ToolbarAction {
  return {
    id: "new",
    label: "New",
    tooltip: "New connection, folder or terminal",
    icon: <Plus size={ICON_SIZE.sm} />,
    primary: true,
    testId: "connection-list-new-menu",
    menuTestId: "connection-list-new-menu-content",
    menu: [
      {
        id: "connection",
        // The key bound to New connection… (#9777), under the first-step
        // menu label (#8537).
        ...actionMenuEntry("new-connection"),
        label: FIRST_STEP_ACTIONS.newConnection.label,
        icon: <FIRST_STEP_ACTIONS.newConnection.icon size={ICON_SIZE.sm} />,
        onSelect: onNewConnection,
        disabledReason: lockedReason,
        testId: "connection-list-new-connection",
      },
      {
        id: "folder",
        label: "New folder",
        icon: <FolderPlus size={ICON_SIZE.sm} />,
        onSelect: onNewFolder,
        disabledReason: lockedReason,
        // The folder input would lose focus to the trigger as the menu closes
        // and cancel itself on blur, so it opens only after the menu has closed.
        afterClose: true,
        testId: "connection-list-new-folder",
      },
      {
        type: "submenu",
        id: "terminal",
        label: FIRST_STEP_ACTIONS.newTerminal.label,
        icon: <FIRST_STEP_ACTIONS.newTerminal.icon size={ICON_SIZE.sm} />,
        entries: shellChoiceMenuEntries(shellChoices, onNewTerminal, "connection-list-new-shell"),
        testId: "connection-list-new-terminal",
        contentTestId: "connection-list-new-terminal-menu",
      },
    ],
  };
}
