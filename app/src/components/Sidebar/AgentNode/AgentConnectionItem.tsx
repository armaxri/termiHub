import { memo, useCallback, useMemo, useRef } from "react";
import { useDraggable } from "@dnd-kit/core";
import { Play, Square, Link, Activity, Star } from "lucide-react";
import { CONNECTION_NETWORK_TOOLS, connectionNetworkTarget } from "@/utils/networkToolActions";
import type { NetworkTool } from "@/types/terminal";
import { type FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import { ConnectionIcon } from "@/utils/connectionIcons";
import {
  Button,
  DeleteMenuItem,
  DuplicateMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  RenameMenuItem,
  Tooltip,
} from "@/components/ui";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useIsJustSavedRow } from "@/hooks/useJustSavedRow";
import { agentDefinitionRowKey } from "@/store/savedRows";
import { currentAgentsView } from "@/store/agentsBridge";
import { agentDefinitionRenameError } from "@/utils/connectionRename";
import { TreeItemRenameRow, TreeRowMenu } from "../TreeRowMenu";
import { TreeRowActions } from "../TreeRowActions";
import { useAppStore } from "@/store/appStore";
import { AgentDefinitionInfo } from "@/services/api";
import { AgentDefFileMenuItems } from "../AgentDefFileMenuItems";
import { AgentReconnectingMenuNote, useAgentChangesBlocked } from "../AgentReconnectingMenuNote";
import { refuseAgentChangeWhileReconnecting } from "@/utils/agentReconnectingGate";
import {
  agentTreeScope,
  captureNeighborFocus,
  handleTreeRowActionKey,
  treeRowKeyShortcuts,
} from "@/utils/treeRowKeys";
import { localKeyShortcut } from "@/services/localKeys";
import { PersistentStateDot } from "../PersistentStateDot";
import {
  TreeItemRow,
  TreeLabel,
  treeItemPaddingLeft,
  treeItemRowClassName,
  treeRowPaddingLeft,
} from "../TreeRow";
import { rowActionsClassName } from "@/components/ui/rowState";
import { FavoriteToggleButton } from "../FavoriteToggleButton";
import { favoriteToggleLabel, toggleAgentDefinitionFavorite } from "@/utils/connectionFavorites";
import { useAgentDefinitionStarred } from "@/hooks/useAgentDefinitionStarred";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { agentDefinitionHighlight, type AgentItemNavProps } from "./agentTreeModel";
import { MarkedText } from "./MarkedText";
import { useAgentItemDelete } from "./useAgentItemDelete";
import { AgentDefMoveToFolder } from "./AgentDefMoveToFolder";

export interface AgentConnectionItemProps extends AgentItemNavProps {
  agentId: string;
  definition: AgentDefinitionInfo;
  depth: number;
  /**
   * A root row: it starts in the folder rows' chevron column, so it lines up
   * with the root folders and never reads as a child of the last expanded
   * folder (#7496). Rows inside a folder keep the chevron column free, so
   * their icons line up with their sibling folders' icons (#640).
   */
  atRoot?: boolean;
  /** The names shown at this row's level, for its name's cut (#6461). */
  siblingNames?: readonly string[];
  /** The filter's normalized query: highlights why the row matched (#6848). */
  highlightQuery?: string;
  isSelected: boolean;
  /**
   * The definitions a drag of this row carries: the whole selection when the
   * row is part of a multi-selection, else the row alone. Read when the drag
   * reads its data, so a selection change does not re-render every row (#6623).
   */
  dragSelection: (defId: string) => string[];
  /** Open the definition; `onOpened` gets the new tab (#7099). */
  onOpen: (def: AgentDefinitionInfo, onOpened?: (tabId: string) => void) => void;
  onEdit: (def: AgentDefinitionInfo) => void;
  onDuplicate: (def: AgentDefinitionInfo) => void;
  /** Open a network tool on the connection's host, run on this agent (#6878). */
  onNetworkTool: (def: AgentDefinitionInfo, tool: NetworkTool) => void;
  onConnectionClick: (defId: string, event: React.MouseEvent) => void;
  onStartPersistent: (agentId: string, def: AgentDefinitionInfo) => void;
  onAttachPersistent: (agentId: string, def: AgentDefinitionInfo) => void;
  onStopPersistent: (agentId: string, def: AgentDefinitionInfo) => void;
  /** This agent's folders, in tree order, for the Move to Folder submenu (#4641). */
  folderTargets: FolderMoveTarget[];
  /** Move the definition (or the selection holding it) into a folder; `null` = agent root. */
  onMoveToFolder: (defId: string, folderId: string | null) => void;
}

/**
 * A saved connection's row on an agent. Memoised (#6623): its parent passes
 * only values and stable callbacks, so a row re-renders only when its own
 * definition, selection, tab stop or name cut changes.
 */
export const AgentConnectionItem = memo(function AgentConnectionItem({
  agentId,
  definition,
  depth,
  atRoot = false,
  siblingNames,
  highlightQuery = "",
  isSelected,
  dragSelection,
  onOpen,
  onEdit,
  onDuplicate,
  onNetworkTool,
  onConnectionClick,
  onStartPersistent,
  onAttachPersistent,
  onStopPersistent,
  folderTargets,
  onMoveToFolder,
  rowIndex,
  tabStop,
  getRowRef,
  onTreeKeyDown,
  onRowFocus,
}: AgentConnectionItemProps) {
  // Starred in this agent's favorites (#7230): a boolean, so other rows don't re-render.
  const starred = useAgentDefinitionStarred(agentId, definition.id);
  // Just saved from the editor: the shared mark (#8029).
  const justSaved = useIsJustSavedRow(agentDefinitionRowKey(agentId, definition.id));
  // Why the row matched the filter (#6848).
  const hit = useMemo(
    () => agentDefinitionHighlight(definition, highlightQuery),
    [definition, highlightQuery]
  );
  // The one delete flow (#7909): confirm, then Undo. A keyboard-started
  // delete moves focus to a neighbor once the row is gone (#5181).
  const deletion = useAgentItemDelete(agentId, "connection");
  const requestDelete = () => deletion.request({ id: definition.id, name: definition.name });
  const persistentEntry = useAppStore((s) => s.persistentSessions[`${agentId}:${definition.id}`]);
  // Where the connection connects to, for its "Network tools" submenu (#6878).
  const hasNetworkTarget = useMemo(
    () => connectionNetworkTarget(definition.sessionType, definition.config) !== null,
    [definition.sessionType, definition.config]
  );
  const runState = persistentEntry?.state ?? null;

  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: `agent-def:${agentId}:${definition.id}`,
    data: {
      type: "agent-connection",
      definition,
      agentId,
      // Getters: the selection is read when the drag reads its data, not
      // passed to every row as a prop (#6623).
      get selectedDefIds() {
        return dragSelection(definition.id);
      },
      get selectionCount() {
        return dragSelection(definition.id).length;
      },
    },
  });

  // The agent is reconnecting (#7346): it refuses changes to its saved
  // connections, so Edit, Duplicate, Move and Delete are disabled and say why.
  const changesBlocked = useAgentChangesBlocked();

  const rowRef = getRowRef(rowIndex);
  const rowElRef = useRef<HTMLButtonElement | null>(null);
  // Merge the draggable ref with the roving-nav row ref so the definition button
  // is both draggable and a focusable roving-tabindex row.
  const setRowNode = useCallback(
    (el: HTMLButtonElement | null) => {
      setDragRef(el);
      rowRef(el);
      rowElRef.current = el;
    },
    [setDragRef, rowRef]
  );

  const isRunning = runState === "running" || runState === "attached";

  // Inline rename (#7966): F2 and the menu's Rename, the shared field and
  // hook of every saved-item list. An agent definition keeps its id, so focus
  // goes back to the same row.
  const renaming = useInlineRename({
    rename: (id, name) => useAppStore.getState().updateAgentDef(agentId, { id, name }),
    validate: (id, name) =>
      agentDefinitionRenameError(currentAgentsView().agentDefinitions[agentId] ?? [], id, name),
    focusRow: () => rowElRef.current?.focus(),
  });
  const startRename = () => {
    if (!refuseAgentChangeWhileReconnecting(changesBlocked)) renaming.start(definition.id);
  };
  const rename = renaming.fieldFor(definition.id, definition.name);
  const indentPx = atRoot ? treeRowPaddingLeft(depth) : treeItemPaddingLeft(depth);
  const icon = (
    <ConnectionIcon
      config={{
        type: "remote-session",
        config: {
          sessionType: definition.sessionType,
          shell: (definition.config as Record<string, unknown>).shell as string | undefined,
        },
      }}
      customIcon={definition.icon}
      iconColor={definition.iconColor}
      iconEmoji={definition.iconEmoji}
      size={ICON_SIZE.sm}
    />
  );

  // The row's one item list (#7966): right-click, "…" and Shift+F10.
  const menu = (
    <>
      <AgentReconnectingMenuNote blocked={changesBlocked} />
      {definition.persistent && (!runState || runState === "stopped" || runState === "error") && (
        <>
          <MenuItem
            onSelect={() => onStartPersistent(agentId, definition)}
            data-testid="context-agent-def-start-persistent"
          >
            <Play size={ICON_SIZE.sm} />
            Start session
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      {definition.persistent && isRunning && (
        <>
          <MenuItem
            onSelect={() => onAttachPersistent(agentId, definition)}
            data-testid="context-agent-def-attach-persistent"
          >
            <Link size={ICON_SIZE.sm} />
            Attach new tab
          </MenuItem>
          <MenuItem
            danger
            onSelect={() => onStopPersistent(agentId, definition)}
            data-testid="context-agent-def-stop-persistent"
          >
            <Square size={ICON_SIZE.sm} />
            Stop session
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      {!definition.persistent && (
        <MenuItem
          onSelect={() => onOpen(definition)}
          shortcut={localKeyShortcut("treeRow", "activate")}
        >
          <Play size={ICON_SIZE.sm} />
          Connect
        </MenuItem>
      )}
      {/* The tools run on this agent, where the connection connects from (#6878). */}
      {hasNetworkTarget && (
        <MenuSub>
          <MenuSubTrigger data-testid="context-agent-def-network-tools">
            <Activity size={ICON_SIZE.sm} /> Network tools
          </MenuSubTrigger>
          <MenuSubContent data-testid="context-agent-def-network-tools-submenu">
            {CONNECTION_NETWORK_TOOLS.map(({ tool, label, testId }) => (
              <MenuItem
                key={tool}
                onSelect={() => onNetworkTool(definition, tool)}
                data-testid={`context-agent-def-${testId}`}
              >
                {label}
              </MenuItem>
            ))}
          </MenuSubContent>
        </MenuSub>
      )}
      <AgentDefFileMenuItems agentId={agentId} definition={definition} onOpen={onOpen} />
      <EditMenuItem
        disabled={changesBlocked}
        onSelect={() => onEdit(definition)}
        testId="context-agent-def-edit"
      />
      <RenameMenuItem
        disabled={changesBlocked}
        onSelect={startRename}
        testId="context-agent-def-rename"
      />
      <MenuItem
        onSelect={() => toggleAgentDefinitionFavorite(agentId, definition.id)}
        data-testid="context-agent-def-favorite"
      >
        <Star size={ICON_SIZE.sm} />
        {favoriteToggleLabel(starred)}
      </MenuItem>
      <DuplicateMenuItem
        disabled={changesBlocked}
        onSelect={() => onDuplicate(definition)}
        testId="context-agent-def-duplicate"
      />
      <MenuSeparator />
      <AgentDefMoveToFolder
        definition={definition}
        folderTargets={folderTargets}
        onMoveToFolder={onMoveToFolder}
        disabled={changesBlocked}
      />
      <DeleteMenuItem
        disabled={changesBlocked}
        onSelect={requestDelete}
        testId="context-agent-def-delete"
      />
    </>
  );

  if (rename) {
    return (
      <TreeItemRenameRow
        indentPx={indentPx}
        icon={icon}
        rename={rename}
        testId={`agent-definition-rename-${definition.id}`}
      />
    );
  }

  return (
    <>
      <TreeRowMenu
        items={menu}
        name={definition.name}
        buttonTestId={`agent-definition-more-${definition.id}`}
      >
        {(more) => (
          <div
            className={treeItemRowClassName({ selected: isSelected, justSaved })}
            data-just-saved={justSaved ? "true" : undefined}
            role="none"
          >
            <TreeItemRow
              buttonRef={setRowNode}
              indentPx={indentPx}
              ariaLevel={depth}
              tabIndex={tabStop ? 0 : -1}
              ariaSelected={isSelected}
              dragging={isDragging}
              selected={isSelected}
              persistent={definition.persistent}
              described={!!definition.description}
              testId={`agent-definition-${definition.id}`}
              title={`${definition.name} (${definition.sessionType}${definition.persistent ? ", background session" : ""})`}
              dragAttributes={attributes}
              dragListeners={listeners}
              onClick={(e) => onConnectionClick(definition.id, e)}
              onDoubleClick={() => {
                if (definition.persistent) {
                  // Persistent shells must always go through the persistent-session
                  // machinery so the sidebar state dot reflects the real state.
                  // Routing a stopped shell through onOpen would create an unmanaged
                  // tab via createTerminal and leave the dot grey.
                  onAttachPersistent(agentId, definition);
                } else {
                  onOpen(definition);
                }
              }}
              onKeyDown={(e) => {
                // Row-action keys (#5181): Shift+F10 menu, F2 rename in place
                // (#7966), Delete confirm.
                const handled = handleTreeRowActionKey(e, {
                  onRename: startRename,
                  onDelete: (row) => {
                    if (refuseAgentChangeWhileReconnecting(changesBlocked)) return;
                    deletion.focusAfter.current = captureNeighborFocus(
                      row,
                      undefined,
                      agentTreeScope(agentId)
                    );
                    requestDelete();
                  },
                });
                if (!handled) onTreeKeyDown(e, definition.id);
              }}
              onFocus={() => onRowFocus(rowIndex)}
              aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
            >
              {icon}
              {definition.persistent && (
                <PersistentStateDot
                  runState={runState}
                  connectionId={`${agentId}:${definition.id}`}
                  dotTestId={`persistent-state-dot-${definition.id}`}
                />
              )}
              {/* The user's description (#5769), muted under the name — the same
              two-line row a local saved connection uses (#5757). */}
              {definition.description ? (
                <span className="connection-tree__text">
                  <TreeLabel siblings={siblingNames} highlight={hit.name}>
                    {definition.name}
                  </TreeLabel>
                  <span
                    className="connection-tree__description"
                    data-testid={`agent-definition-description-${definition.id}`}
                  >
                    <MarkedText text={definition.description} match={hit.description} />
                  </span>
                </span>
              ) : (
                <TreeLabel siblings={siblingNames} highlight={hit.name}>
                  {definition.name}
                </TreeLabel>
              )}
              {/* Agent-backed persistence (#2086): the ∞ is reserved for sessions
              that live on the remote agent and survive closing termiHub AND
              powering off / restarting this machine. The tooltip states exactly
              that so the strong claim is never confused with the desktop-local
              (app-open-only) tier. */}
              {definition.persistent && (
                <span
                  className="connection-tree__persistent-badge"
                  title="Background session — lives on the agent and survives closing termiHub and restarting this machine."
                  data-testid={`persistent-badge-${definition.id}`}
                >
                  ∞
                </span>
              )}
            </TreeItemRow>
            {/* Beside the row button, not in it (#7270): a button holds no other.
                One order in every state (#8115): the star, a background
                session's Start or Attach and Stop (Tab reaches each), the "…". */}
            <TreeRowActions
              star={
                <FavoriteToggleButton
                  starred={starred}
                  pinned={starred}
                  onToggle={() => toggleAgentDefinitionFavorite(agentId, definition.id)}
                  testId={`agent-definition-favorite-${definition.id}`}
                />
              }
              action={
                definition.persistent ? (
                  <span className={`connection-tree__persistent-actions ${rowActionsClassName()}`}>
                    {!runState || runState === "stopped" || runState === "error" ? (
                      <Tooltip content="Start session" side="top">
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          icon={<Play size={ICON_SIZE.xs} />}
                          aria-label="Start session"
                          // Tab reaches only the current row's actions (#7915).
                          tabIndex={tabStop ? undefined : -1}
                          data-testid={`persistent-start-${definition.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onStartPersistent(agentId, definition);
                          }}
                        />
                      </Tooltip>
                    ) : isRunning ? (
                      <>
                        <Tooltip content="Attach new tab" side="top">
                          <Button
                            variant="ghost"
                            size="xs"
                            iconOnly
                            icon={<Link size={ICON_SIZE.xs} />}
                            aria-label="Attach new tab"
                            // Tab reaches only the current row's actions (#7915).
                            tabIndex={tabStop ? undefined : -1}
                            data-testid={`persistent-attach-${definition.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onAttachPersistent(agentId, definition);
                            }}
                          />
                        </Tooltip>
                        <Tooltip content="Stop session" side="top">
                          <Button
                            variant="ghost"
                            size="xs"
                            iconOnly
                            icon={<Square size={ICON_SIZE.xs} />}
                            aria-label="Stop session"
                            // Tab reaches only the current row's actions (#7915).
                            tabIndex={tabStop ? undefined : -1}
                            data-testid={`persistent-stop-${definition.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onStopPersistent(agentId, definition);
                            }}
                          />
                        </Tooltip>
                      </>
                    ) : null}
                  </span>
                ) : null
              }
              more={more}
            />
          </div>
        )}
      </TreeRowMenu>
      {deletion.dialog}
    </>
  );
});
