import { Columns2, FolderOpen } from "lucide-react";
import { MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { ConnectionFileActions } from "@/utils/connectionFileActions";

/** Props of {@link ConnectionFileMenuItems}. */
export interface ConnectionFileMenuItemsProps {
  /** What the connection offers for files; nothing renders when it offers none. */
  actions: ConnectionFileActions;
  onBrowseFiles: () => void;
  onOpenTransferView: () => void;
  /** Test-id prefix: `context-connection` or `context-agent-def`. */
  testIdPrefix: string;
}

/**
 * "Browse files" and "Open transfer view" on a saved connection's menu
 * (#7099), on the desktop's connections and on an agent's alike. Each
 * connects first when the connection has no open tab.
 */
export function ConnectionFileMenuItems({
  actions,
  onBrowseFiles,
  onOpenTransferView,
  testIdPrefix,
}: ConnectionFileMenuItemsProps) {
  return (
    <>
      {actions.browse && (
        <MenuItem onSelect={onBrowseFiles} data-testid={`${testIdPrefix}-browse-files`}>
          <FolderOpen size={ICON_SIZE.sm} /> Browse files
        </MenuItem>
      )}
      {actions.transfer && (
        <MenuItem onSelect={onOpenTransferView} data-testid={`${testIdPrefix}-transfer-view`}>
          <Columns2 size={ICON_SIZE.sm} /> Open transfer view
        </MenuItem>
      )}
    </>
  );
}
