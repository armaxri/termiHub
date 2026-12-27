import { ClipboardCopy, ClipboardPaste, Link, Puzzle, Route, Server, Star } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import {
  DeleteMenuItem,
  DuplicateMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  MoveMenuItems,
  RenameMenuItem,
  StopIcon,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { localKeyShortcut } from "@/services/localKeys";
import type { SavedConnection } from "@/types/connection";
import type { NetworkTool } from "@/types/terminal";
import {
  bulkFavoriteLabel,
  bulkFavoriteUnstars,
  favoriteToggleLabel,
  setConnectionsFavorite,
  toggleConnectionFavorite,
} from "@/utils/connectionFavorites";
import type { ConnectionFileActions } from "@/utils/connectionFileActions";
import type { FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import type { PluginConnectionIssue } from "@/utils/pluginConnectionTypes";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { bulkEditLabel, useBulkEditRequest } from "./bulkEditRequest";
import { ConnectionFileMenuItems } from "./ConnectionFileMenuItems";
import { ConnectMenuItems } from "./ConnectMenuItems";
import { modKeyHint } from "./connectionSelection";
import type { FolderMoveActions } from "./FolderMoveMenuItems";
import { MoveToFolderSubmenu } from "./MoveToFolderSubmenu";
import { NetworkToolsSubmenu } from "./NetworkToolsSubmenu";
import type { ConnectionClipboardActions } from "./useConnectionClipboard";
import { quoteName } from "@/utils/joinWords";

/**
 * Keyboard / menu alternatives to dragging a connection in the tree (#4528):
 * Move Up / Move Down within its folder and Move to Folder. They reuse the
 * store actions the drag path calls.
 */
export interface ConnectionMoveActions {
  /** Every folder, in tree order, for the Move to Folder submenu. */
  folderTargets: FolderMoveTarget[];
  /** Whether the connection can move one place up (`-1`) or down (`1`). */
  canMoveBy: (connectionId: string, delta: -1 | 1) => boolean;
  /** Move the connection one place up or down among its siblings. */
  moveBy: (connectionId: string, delta: -1 | 1) => void;
  /** Move the connection (or the multi-selection holding it) into a folder; `null` = top level. */
  moveToFolder: (connectionId: string, folderId: string | null) => void;
  /** Drag, menu and keyboard moves for folder rows (#6839). */
  folders: FolderMoveActions;
  /** Copy and Paste of connections between folders (#6841). */
  clipboard: ConnectionClipboardActions;
}

/** A desktop background session's state and controls (#1881). */
export interface ConnectionPersistentMenu {
  /** Its type can run as a background session. */
  capable: boolean;
  running: boolean;
  stopped: boolean;
  transitioning: boolean;
  onStart: () => void;
  onAttach: () => void;
  onStop: () => void;
}

/** Props of {@link ConnectionRowMenuItems}. */
export interface ConnectionRowMenuItemsProps {
  connection: SavedConnection;
  /** Size of the multi-selection the row is in, 0 for a single row (#6838). */
  bulkCount: number;
  persistent: ConnectionPersistentMenu;
  /** Its plugin is missing or off (#3344), with how to fix it. */
  pluginIssue: PluginConnectionIssue | null;
  onManagePlugin: () => void;
  fileActions: ConnectionFileActions;
  onBrowseFiles: () => void;
  onOpenTransferView: () => void;
  /** It has a host for the Network tools submenu (#6833). */
  hasNetworkTarget: boolean;
  /** It goes through jump hosts (#5850). */
  hasJumpHosts: boolean;
  /** Connects the row, or every row of its multi-selection (#8464). */
  onConnect: () => void;
  /** Connects in a new panel beside the active one (#8201); a selection all goes there. */
  onConnectInNewPanel: () => void;
  onEdit: () => void;
  /** Starts the inline rename (F2 does the same, #7966). */
  onRename: () => void;
  onDuplicate: () => void;
  onNetworkTool: (tool: NetworkTool) => void;
  onNewTunnel: (() => void) | null;
  /** Opens a New remote agent copied from this SSH connection (#9470); null hides it. */
  onUseAsRemoteAgent: (() => void) | null;
  onOpenJumpHost: () => void;
  onShowPath: () => void;
  onDelete: () => void;
  moveActions: ConnectionMoveActions;
}

/**
 * A saved connection's one item list (#7966): its right-click menu, its "…"
 * menu and Shift+F10 show these, with the shared row-menu items ("Edit…",
 * "Rename", "Duplicate", "Delete…") in their usual words and places. On a
 * multi-selection the items name the count and act on the whole selection.
 */
export function ConnectionRowMenuItems({
  connection,
  bulkCount,
  persistent,
  pluginIssue,
  onManagePlugin,
  fileActions,
  onBrowseFiles,
  onOpenTransferView,
  hasNetworkTarget,
  hasJumpHosts,
  onConnect,
  onConnectInNewPanel,
  onEdit,
  onRename,
  onDuplicate,
  onNetworkTool,
  onNewTunnel,
  onUseAsRemoteAgent,
  onOpenJumpHost,
  onShowPath,
  onDelete,
  moveActions,
}: ConnectionRowMenuItemsProps) {
  const bulk = bulkCount > 0;
  return (
    <>
      {persistent.capable && persistent.stopped && (
        <MenuItem onSelect={persistent.onStart} data-testid="context-connection-start-persistent">
          <MEANING_ICONS.connect size={ICON_SIZE.sm} /> Start session
        </MenuItem>
      )}
      {persistent.capable && persistent.running && (
        <>
          <MenuItem
            onSelect={persistent.onAttach}
            data-testid="context-connection-attach-persistent"
          >
            <Link size={ICON_SIZE.sm} /> Attach new tab
          </MenuItem>
          <MenuItem
            danger
            onSelect={persistent.onStop}
            data-testid="context-connection-stop-persistent"
          >
            <StopIcon size={ICON_SIZE.sm} /> Stop session
          </MenuItem>
        </>
      )}
      {persistent.capable && !persistent.transitioning && <MenuSeparator />}
      <ConnectMenuItems
        onConnect={onConnect}
        onConnectInNewPanel={onConnectInNewPanel}
        shortcut={localKeyShortcut("treeRow", "activate")}
        count={bulkCount}
        connectTestId="context-connection-connect"
        newPanelTestId="context-connection-connect-new-panel"
      />
      {pluginIssue && (
        <MenuItem onSelect={onManagePlugin} data-testid="context-connection-manage-plugin">
          <Puzzle size={ICON_SIZE.sm} />{" "}
          {pluginIssue.installed
            ? `Manage plugin ${quoteName(pluginIssue.pluginName)}`
            : `Install plugin ${quoteName(pluginIssue.pluginId)}…`}
        </MenuItem>
      )}
      <ConnectionFileMenuItems
        actions={fileActions}
        onBrowseFiles={onBrowseFiles}
        onOpenTransferView={onOpenTransferView}
        testIdPrefix="context-connection"
      />
      {hasNetworkTarget && (
        <NetworkToolsSubmenu testIdPrefix="context-connection" onTool={onNetworkTool} />
      )}
      {/* A tunnel through this server, without Edit ▸ SSH tunnels (#7089). */}
      {onNewTunnel && (
        <MenuItem onSelect={onNewTunnel} data-testid="context-connection-new-tunnel">
          <MEANING_ICONS.service size={ICON_SIZE.sm} /> New tunnel…
        </MenuItem>
      )}
      {/* An agent on this host, without typing it again (#9470). */}
      {onUseAsRemoteAgent && !bulk && (
        <MenuItem onSelect={onUseAsRemoteAgent} data-testid="context-connection-use-as-agent">
          <Server size={ICON_SIZE.sm} /> Use as remote agent…
        </MenuItem>
      )}
      {/* On a multi-selection, Edit changes their shared fields at once (#7231). */}
      {bulk ? (
        <EditMenuItem
          label={bulkEditLabel(bulkCount)}
          onSelect={() => {
            const request = useBulkEditRequest.getState();
            request.open(request.selection);
          }}
          testId="context-connection-bulk-edit"
        />
      ) : (
        <>
          <EditMenuItem onSelect={onEdit} testId="context-connection-edit" />
          {/* F2 renames in place (#7966); Edit… opens the editor. */}
          <RenameMenuItem onSelect={onRename} testId="context-connection-rename" />
        </>
      )}
      {/* On a multi-selection, the star acts on all of it too (#7307). */}
      {bulk ? (
        <BulkFavoriteMenuItem />
      ) : (
        <MenuItem
          onSelect={() => void toggleConnectionFavorite(connection.id)}
          data-testid="context-connection-favorite"
        >
          <Star size={ICON_SIZE.sm} /> {favoriteToggleLabel(connection.favorite === true)}
        </MenuItem>
      )}
      {hasJumpHosts && (
        <>
          <MenuSeparator />
          <MenuItem onSelect={onOpenJumpHost} data-testid="context-connection-open-jump-host">
            <MEANING_ICONS.host size={ICON_SIZE.sm} /> Open jump host terminal
          </MenuItem>
          <MenuItem onSelect={onShowPath} data-testid="context-connection-show-path">
            <Route size={ICON_SIZE.sm} /> Show connection path
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      {/* Duplicate and Copy act on the whole selection (#6841). */}
      <DuplicateMenuItem
        onSelect={() => {
          moveActions.clipboard.claimMenuFocus();
          onDuplicate();
        }}
        label={bulk ? `Duplicate ${bulkCount} connections` : undefined}
        shortcut={modKeyHint("D")}
        testId="context-connection-duplicate"
      />
      <MenuItem
        icon={<ClipboardCopy size={ICON_SIZE.sm} />}
        onSelect={() => moveActions.clipboard.copy(connection.id)}
        shortcut={modKeyHint("C")}
        data-testid="context-connection-copy"
      >
        {bulk ? `Copy ${bulkCount} connections` : "Copy"}
      </MenuItem>
      <MenuSeparator />
      <ConnectionMoveItems
        connection={connection}
        moveActions={moveActions}
        bulkCount={bulkCount}
      />
      <DeleteMenuItem
        onSelect={onDelete}
        label={bulk ? `Delete ${bulkCount} connections…` : undefined}
        testId="context-connection-delete"
      />
    </>
  );
}

/**
 * "Add N to favorites" for the tree's multi-selection (#7307), or "Remove N
 * from favorites" once all of it is starred. It acts on the selection the tree
 * publishes: its visible rows, as Edit N connections… does. Rendered only
 * while the menu is open, so the rows do not follow the selection themselves.
 */
function BulkFavoriteMenuItem() {
  const ids = useBulkEditRequest((s) => s.selection);
  const { connections } = useProjectedConnections();
  const selected = connections.filter((c) => ids.includes(c.id));
  const unstars = bulkFavoriteUnstars(selected);
  return (
    <MenuItem
      onSelect={() => void setConnectionsFavorite(ids, !unstars)}
      data-testid="context-connection-favorite"
    >
      <Star size={ICON_SIZE.sm} /> {bulkFavoriteLabel(ids.length, unstars)}
    </MenuItem>
  );
}

/** "Paste" into a folder or the top level (#6841); disabled until something is copied. */
export function PasteMenuItem({
  clipboard,
  folderId,
  testId,
}: {
  clipboard: ConnectionClipboardActions;
  folderId: string | null;
  testId: string;
}) {
  return (
    <MenuItem
      disabled={!clipboard.canPaste}
      onSelect={() => {
        clipboard.claimMenuFocus();
        clipboard.paste(folderId);
      }}
      data-testid={testId}
    >
      <ClipboardPaste size={ICON_SIZE.sm} /> Paste
      <span className="ui-menu__hint">{modKeyHint("V")}</span>
    </MenuItem>
  );
}

/** Context-menu items that move a connection without dragging it (#4528). */
function ConnectionMoveItems({
  connection,
  moveActions,
  bulkCount,
}: {
  connection: SavedConnection;
  moveActions: ConnectionMoveActions;
  /** Size of the multi-selection the row is in, 0 for a single row (#6838). */
  bulkCount: number;
}) {
  const { folderTargets, canMoveBy, moveBy, moveToFolder } = moveActions;
  // A selection moves as a whole into a folder, so "current" and the
  // disabled state apply only to a single row.
  return (
    <>
      <MoveToFolderSubmenu
        label={bulkCount > 0 ? `Move ${bulkCount} to folder` : undefined}
        currentFolderId={bulkCount === 0 ? connection.folderId : undefined}
        targets={folderTargets}
        onMove={(folderId) => moveToFolder(connection.id, folderId)}
        testIdPrefix="context-connection-move-folder"
      />
      {/* Move up / down reorder one row; a selection only moves into a folder. */}
      {bulkCount === 0 && (
        <MoveMenuItems
          onMove={(delta) => moveBy(connection.id, delta)}
          canMoveUp={canMoveBy(connection.id, -1)}
          canMoveDown={canMoveBy(connection.id, 1)}
          testIdOf={(d) => `context-connection-move-${d}`}
        />
      )}
    </>
  );
}
