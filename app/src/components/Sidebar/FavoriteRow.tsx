import { useCallback } from "react";
import { Star } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import {
  Button,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  MoveMenuItems,
  RenameMenuItem,
  Tooltip,
  type InlineRenameInputProps,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { useReorderRow } from "@/hooks/useListReorder";
import { localKeyShortcut } from "@/services/localKeys";
import { ConnectionIcon } from "@/utils/connectionIcons";
import {
  REMOVE_FROM_FAVORITES,
  favoriteDetailsIconConfig,
  type FavoriteEntry,
} from "@/utils/connectionFavorites";
import { treeRowKeyShortcuts } from "@/utils/treeRowKeys";
import type { RemoteAgentDefinition } from "@/types/connection";
import { connectionStateWord } from "@/utils/connectionStateCopy";
import { connectAutomationsLine } from "@/utils/automationDependents";
import { getJumpHosts } from "@/utils/jumpHost";
import { useAppStore } from "@/store/appStore";
import { connectionRowTitle, connectionRowTooltip } from "./connectionRowTooltip";
import { ConnectMenuItems, useConnectInNewPanel } from "./ConnectMenuItems";
import { FavoriteToggleButton } from "./FavoriteToggleButton";
import { TreeItemRenameRow, TreeRowMenu } from "./TreeRowMenu";
import { TreeRowActions } from "./TreeRowActions";
import { TreeItemRow, TreeLabel, treeItemRowClassName, treeRowPaddingLeft } from "./TreeRow";

/** The drag type of a Favorites row (#7977). */
export const FAVORITE_REORDER_TYPE = "favorite";

/** Why an agent's starred connection cannot be renamed yet (#7966, #9283). */
export const RENAME_WAITS_FOR_AGENT = "Available once its agent has reported this connection";

/** A row's moves in the user's order (#7977), from the group's shared list moves. */
export interface FavoriteRowMoves {
  /** Move it one place up (`-1`) or down (`1`). */
  onMove: (delta: -1 | 1) => void;
  /** Whether it can move that way. */
  canMove: (delta: -1 | 1) => boolean;
}

/** Props of {@link FavoriteRow}. */
export interface FavoriteRowProps {
  entry: FavoriteEntry;
  /** A saved favorite's folder path, which the flat list does not show (#8229). */
  folder?: string | null;
  /** The row is the group's tab stop. */
  tabStop: boolean;
  /** The row button's element, for the group's arrow keys. */
  buttonRef: (el: HTMLButtonElement | null) => void;
  /** The inline rename field while the row is being renamed (#7966). */
  rename: InlineRenameInputProps | undefined;
  /** Whether the row can be renamed in place now. */
  canRename: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onRename: () => void;
  onUnstar: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
  /** The row took the focus or a click: it becomes the tab stop. */
  onActivate: () => void;
  moves: FavoriteRowMoves;
}

/**
 * The state word an agent favorite shows after its agent's name while the
 * agent is not connected (#7237), or `null` once it is.
 */
export function agentFavoriteStateWord(
  connectionState: RemoteAgentDefinition["connectionState"]
): string | null {
  switch (connectionState) {
    case "connected":
      return null;
    case "connecting":
    case "reconnecting":
      return connectionStateWord(connectionState);
    default:
      return connectionStateWord("notConnected");
  }
}

/**
 * A favorite's tooltip lines under its name (#8229): the Connections row's, so
 * a starred connection says what its tree row says, plus its folder; an agent
 * favorite says its agent's state when it is not connected and the agent it
 * is saved on.
 */
function useFavoriteTooltip(
  entry: FavoriteEntry,
  stateWord: string | null,
  folder: string | null | undefined
): string[] {
  const savedId = entry.kind === "saved" ? entry.connection.id : null;
  const type = entry.kind === "saved" ? entry.connection.config.type : entry.details.sessionType;
  const typeName = useAppStore(
    (s) => s.connectionTypes.find((t) => t.typeId === type)?.displayName
  );
  const connectLine = useAppStore((s) =>
    savedId === null ? null : connectAutomationsLine(s.automations, savedId)
  );
  if (entry.kind === "saved") {
    return connectionRowTooltip({
      type,
      config: entry.connection.config.config as Record<string, unknown> | undefined,
      typeName,
      jumpHosts: getJumpHosts(entry.connection.config),
      folder,
      connectLine,
    });
  }
  return connectionRowTooltip({
    type,
    config: entry.definition?.config as Record<string, unknown> | undefined,
    state: stateWord,
    agentName: entry.agent.name,
    background: entry.definition?.persistent ?? false,
  });
}

/**
 * One row of the Favorites group (#7230): Connect on double-click and Enter,
 * the row menu, the star, and the shared reorder row (#7977), so it drags onto
 * another favorite and moves with the move keys and Move up / Move down.
 */
export function FavoriteRow({
  entry,
  folder,
  tabStop,
  buttonRef,
  rename,
  canRename,
  onOpen,
  onEdit,
  onRename,
  onUnstar,
  onKeyDown,
  onActivate,
  moves,
}: FavoriteRowProps) {
  const connectInNewPanel = useConnectInNewPanel();
  const reorder = useReorderRow({
    id: entry.key,
    type: FAVORITE_REORDER_TYPE,
    disabled: rename !== undefined,
  });
  const setReorderNode = reorder.setNodeRef;
  const setRowNode = useCallback(
    (el: HTMLButtonElement | null) => {
      setReorderNode(el);
      buttonRef(el);
    },
    [setReorderNode, buttonRef]
  );
  const name = entry.kind === "saved" ? entry.connection.name : entry.details.name;
  const config =
    entry.kind === "saved" ? entry.connection.config : favoriteDetailsIconConfig(entry.details);
  const look = entry.kind === "saved" ? entry.connection : entry.details;
  // An agent favorite while its agent is offline: muted, with the agent's
  // state after its name (#7237).
  const stateWord =
    entry.kind === "agent" ? agentFavoriteStateWord(entry.agent.connectionState) : null;
  const tooltipLines = useFavoriteTooltip(entry, stateWord, folder);
  const icon = (
    <ConnectionIcon
      config={config}
      customIcon={look.icon}
      iconColor={look.iconColor}
      iconEmoji={look.iconEmoji}
      size={ICON_SIZE.md}
    />
  );
  if (rename) {
    return (
      <TreeItemRenameRow
        indentPx={treeRowPaddingLeft(0)}
        icon={icon}
        rename={rename}
        testId={`favorite-rename-${entry.key}`}
      />
    );
  }
  return (
    <TreeRowMenu
      items={
        <>
          <ConnectMenuItems
            onConnect={onOpen}
            onConnectInNewPanel={() => connectInNewPanel(onOpen)}
            shortcut={localKeyShortcut("treeRow", "activate")}
            connectTestId="context-favorite-connect"
            newPanelTestId="context-favorite-connect-new-panel"
          />
          <EditMenuItem onSelect={onEdit} testId="context-favorite-edit" />
          <RenameMenuItem
            disabledReason={canRename ? null : RENAME_WAITS_FOR_AGENT}
            onSelect={onRename}
            testId="context-favorite-rename"
          />
          <MoveMenuItems
            onMove={moves.onMove}
            canMoveUp={moves.canMove(-1)}
            canMoveDown={moves.canMove(1)}
            testIdOf={(d) => `favorite-move-${d}-${entry.key}`}
          />
          <MenuSeparator />
          <MenuItem
            onSelect={onUnstar}
            shortcut={localKeyShortcut("treeRow", "delete")}
            data-testid="context-favorite-remove"
          >
            <Star size={ICON_SIZE.sm} /> {REMOVE_FROM_FAVORITES}
          </MenuItem>
        </>
      }
      name={name}
      buttonTestId={`favorite-more-${entry.key}`}
    >
      {(more) => (
        <div className={treeItemRowClassName()} role="none">
          <TreeItemRow
            buttonRef={setRowNode}
            // Flat, like Saved's root rows (#7500): they start in the folder
            // chevron column (favorites-2, #7524).
            indentPx={treeRowPaddingLeft(0)}
            ariaLevel={1}
            tabIndex={tabStop ? 0 : -1}
            described={entry.kind === "agent"}
            unavailable={stateWord !== null}
            dragging={reorder.dragging}
            reorderOver={reorder.reorderOver}
            dragAttributes={reorder.attributes}
            dragListeners={reorder.listeners}
            title={connectionRowTitle(name, tooltipLines)}
            // The lines under the name, as every list row's (#8199).
            aria-description={tooltipLines.join("\n") || undefined}
            testId={`favorite-item-${entry.key}`}
            onClick={onActivate}
            onDoubleClick={onOpen}
            onKeyDown={onKeyDown}
            onFocus={onActivate}
            aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
          >
            {icon}
            {entry.kind === "agent" ? (
              <span className="connection-tree__text">
                <TreeLabel>{name}</TreeLabel>
                <span
                  className="connection-tree__description"
                  data-testid={`favorite-agent-${entry.key}`}
                >
                  {stateWord === null
                    ? `On ${entry.agent.name}`
                    : `On ${entry.agent.name} · ${stateWord}`}
                </span>
              </span>
            ) : (
              <TreeLabel>{name}</TreeLabel>
            )}
          </TreeItemRow>
          {/* Beside the row button, not in it: a button holds no other. The
              tree row's one order (#7307, #8115): star, Connect, "…". */}
          <TreeRowActions
            star={
              <FavoriteToggleButton
                starred
                onToggle={onUnstar}
                testId={`favorite-unstar-${entry.key}`}
              />
            }
            action={
              <Tooltip content="Connect" side="right">
                <Button
                  variant="ghost"
                  size={ROW_ACTION_BUTTON_SIZE}
                  iconOnly
                  className={`connection-tree__connect ${rowActionsClassName()}`}
                  icon={<MEANING_ICONS.connect size={ROW_ACTION_ICON_SIZE} />}
                  aria-label={`Connect to ${name}`}
                  // Pointer-only, as the row's "…": a tree owns only its tree items
                  // (#9354); Enter on the row and its menu connect.
                  aria-hidden="true"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen();
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  data-testid={`favorite-connect-${entry.key}`}
                />
              </Tooltip>
            }
            more={more}
          />
        </div>
      )}
    </TreeRowMenu>
  );
}
