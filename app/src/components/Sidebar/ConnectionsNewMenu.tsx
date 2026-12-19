import { FolderPlus, Plus } from "lucide-react";
import { ImportIcon } from "@/components/ui/transferIcons";
import type { ToolbarAction } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** Handlers of {@link connectionsNewAction}. */
export interface ConnectionsNewMenuProps {
  /** Opens the new-connection editor. */
  onNewConnection: () => void;
  /** Shows the inline new-folder input (runs once the menu has closed). */
  onNewFolder: () => void;
  /** Opens Settings ▸ Import & Migration (#5195). */
  onImport: () => void;
}

/**
 * The Connections toolbar's one "New ▾" action (#5848), the first action of
 * its `SidebarToolbar` (#8144).
 *
 * It replaces three bare icons (new folder, "+", import) that a first-time
 * user could not tell apart without hovering each one. It opens a menu of
 * kinds, so it reads "New ▾" (docs/design-system.md, "Header order"), and each
 * entry names what it creates. The test ids are the ones the icons had, so the
 * harness keeps finding them once the menu is open.
 */
export function connectionsNewAction({
  onNewConnection,
  onNewFolder,
  onImport,
}: ConnectionsNewMenuProps): ToolbarAction {
  return {
    id: "new",
    label: "New",
    tooltip: "New connection, folder or import",
    icon: <Plus size={ICON_SIZE.sm} />,
    primary: true,
    testId: "connection-list-new-menu",
    menuTestId: "connection-list-new-menu-content",
    menu: [
      {
        id: "connection",
        label: "New connection",
        icon: <Plus size={ICON_SIZE.sm} />,
        onSelect: onNewConnection,
        testId: "connection-list-new-connection",
      },
      {
        id: "folder",
        label: "New folder",
        icon: <FolderPlus size={ICON_SIZE.sm} />,
        onSelect: onNewFolder,
        // The folder input would lose focus to the trigger as the menu closes
        // and cancel itself on blur, so it opens only after the menu has closed.
        afterClose: true,
        testId: "connection-list-new-folder",
      },
      { type: "separator", id: "import-sep" },
      {
        id: "import",
        label: "Import connections…",
        icon: <ImportIcon size={ICON_SIZE.sm} />,
        onSelect: onImport,
        testId: "connection-list-open-import-settings",
      },
    ],
  };
}
