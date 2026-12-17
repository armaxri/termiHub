import { useCallback, useRef, useState } from "react";
import { Play, Star } from "lucide-react";
import {
  Button,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  RenameMenuItem,
  Tooltip,
  toast,
} from "@/components/ui";
import { useInlineRename } from "@/hooks/useInlineRename";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { agentDefinitionRenameError, savedConnectionRenameError } from "@/utils/connectionRename";
import { TreeItemRenameRow, TreeRowMenu } from "./TreeRowMenu";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { localKeyShortcut } from "@/services/localKeys";
import type { RemoteAgentDefinition, SavedConnection } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import { listAgentConnections } from "@/services/api";
import { connectionStateWord } from "@/utils/connectionStateCopy";
import { ConnectionIcon } from "@/utils/connectionIcons";
import {
  REMOVE_FROM_FAVORITES,
  favoriteDetailsIconConfig,
  toggleAgentDefinitionFavorite,
  toggleConnectionFavorite,
  type FavoriteEntry,
} from "@/utils/connectionFavorites";
import { openAgentDefinition } from "@/utils/openAgentDefinition";
import { handleTreeRowActionKey, treeRowKeyShortcuts } from "@/utils/treeRowKeys";
import { FavoriteToggleButton } from "./FavoriteToggleButton";
import { SidebarSectionHeader } from "./SidebarSectionHeader";
import { useSidebarSection } from "./sidebarSections";
import { TreeItemRow, TreeLabel, treeItemRowClassName, treeRowPaddingLeft } from "./TreeRow";
import { rowActionsClassName } from "@/components/ui/rowState";

/** Props of {@link FavoritesGroup}. */
export interface FavoritesGroupProps {
  /** The rows, from `favoriteEntries`; the group is not shown when empty. */
  entries: readonly FavoriteEntry[];
  /** Connect a saved connection, as a double-click in the tree does. */
  onConnect: (connection: SavedConnection) => void;
  /** Open a saved connection's editor. */
  onEdit: (connectionId: string) => void;
}

/** What the group is for, said in its header's tooltip. */
const FAVORITES_PURPOSE = "Your starred connections, pinned above the tree.";

type AgentFavorite = Extract<FavoriteEntry, { kind: "agent" }>;

/** "Connect agent" as {@link useConnectAgent} gives it: `false` when it did not connect. */
type ConnectAgent = (agentId: string) => Promise<boolean>;

/**
 * The entry's definition, connecting its agent first when needed (#7237): a
 * favorite listed while its agent is offline has only its kept look. The
 * agent connects the way every "Connect agent" does (#7307): it unlocks the
 * credential store, asks for the password, and says why it failed. `null`
 * when the agent did not connect, or no longer has the definition (said in a
 * toast; the star is dropped once the agent's definitions arrive).
 */
async function resolveAgentFavorite(
  entry: AgentFavorite,
  connectAgent: ConnectAgent
): Promise<AgentDefinitionInfo | null> {
  const agentId = entry.agent.id;
  const connected =
    currentAgentsView().remoteAgents.find((a) => a.id === agentId)?.connectionState === "connected";
  if (!connected && !(await connectAgent(agentId))) return null;
  const known =
    entry.definition ??
    currentAgentsView().agentDefinitions[agentId]?.find((d) => d.id === entry.definitionId);
  if (known) return known;
  // Just connected: its definitions may still be on their way, so ask.
  try {
    const { connections } = await listAgentConnections(agentId);
    const definition = connections.find((d) => d.id === entry.definitionId);
    if (definition) return definition;
  } catch {
    // The connect's own refresh reports a failure to list.
    return null;
  }
  // toast-policy: explains-outcome — nothing opens, so the row says nothing
  toast.info(`${entry.details.name} is no longer saved on ${entry.agent.name}.`);
  return null;
}

/** Open an agent's starred definition, connecting the agent first when needed. */
async function openAgentFavorite(entry: AgentFavorite, connectAgent: ConnectAgent) {
  const definition = await resolveAgentFavorite(entry, connectAgent);
  if (!definition) return;
  const store = useAppStore.getState();
  if (definition.persistent) {
    void store.startAndAttachAgentPersistentSession(entry.agent.id, definition);
  } else {
    openAgentDefinition(entry.agent.id, definition);
  }
}

/** Open the editor of an agent's starred definition, connecting the agent first. */
async function editAgentFavorite(entry: AgentFavorite, connectAgent: ConnectAgent) {
  const definition = await resolveAgentFavorite(entry, connectAgent);
  if (!definition) return;
  useAppStore.getState().openAgentDefinitionEditorTab(entry.agent.id, definition.id);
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

/** Star or unstar the entry's connection. */
function unstar(entry: FavoriteEntry): void {
  if (entry.kind === "saved") void toggleConnectionFavorite(entry.connection.id);
  else toggleAgentDefinitionFavorite(entry.agent.id, entry.definitionId);
}

/**
 * Whether the entry can be renamed in place (#7966): an agent's starred
 * connection only once the agent has reported it.
 */
function canRename(entry: FavoriteEntry): boolean {
  return entry.kind === "saved" || entry.definition !== null;
}

/** Save the entry's new name, as F2 in the tree it comes from does. */
function renameEntry(entry: FavoriteEntry, name: string): Promise<unknown> {
  const store = useAppStore.getState();
  if (entry.kind === "saved") return store.updateConnection({ ...entry.connection, name });
  return store.updateAgentDef(entry.agent.id, { id: entry.definitionId, name });
}

/** Why `name` cannot be the entry's new name, as its tree would say, or `null`. */
function entryRenameError(entry: FavoriteEntry, name: string): string | null {
  if (entry.kind === "saved") {
    return savedConnectionRenameError(
      currentConnectionsView().connections,
      entry.connection.id,
      name
    );
  }
  return agentDefinitionRenameError(
    currentAgentsView().agentDefinitions[entry.agent.id] ?? [],
    entry.definitionId,
    name
  );
}

/** Id of the Favorites tree, named by its header's `aria-controls`. */
const FAVORITES_TREE_ID = "connection-list-favorites-tree";

/**
 * The pinned Favorites group at the top of the connection sidebar (#7230): the
 * starred saved connections and the starred connections saved on remote
 * agents, collapsible, and shown only while something is starred. Arrow keys,
 * Home and End move between rows; Enter connects, F2 renames in place (#7966),
 * Delete removes the row from the favorites, and Shift+F10 opens its menu,
 * the same one as right-click and the row's "…".
 */
export function FavoritesGroup({ entries, onConnect, onEdit }: FavoritesGroupProps) {
  const section = useSidebarSection("connections.favorites");
  const collapsed = !section.open;
  const [activeIndex, setActiveIndex] = useState(0);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const tabStop = Math.min(activeIndex, entries.length - 1);
  const connectAgent = useConnectAgent();

  const open = useCallback(
    (entry: FavoriteEntry) => {
      if (entry.kind === "saved") onConnect(entry.connection);
      else void openAgentFavorite(entry, connectAgent);
    },
    [onConnect, connectAgent]
  );
  const edit = useCallback(
    (entry: FavoriteEntry) => {
      if (entry.kind === "saved") onEdit(entry.connection.id);
      else void editAgentFavorite(entry, connectAgent);
    },
    [onEdit, connectAgent]
  );

  const focusRow = (index: number) => {
    setActiveIndex(index);
    rows.current[index]?.focus();
  };
  // Inline rename (#7966): the shared field and hook, saving through the
  // entry's own tree's action and name check.
  const renaming = useInlineRename({
    rename: (key, name) => {
      const entry = entries.find((e) => e.key === key);
      return entry ? renameEntry(entry, name) : undefined;
    },
    validate: (key, name) => {
      const entry = entries.find((e) => e.key === key);
      return entry ? entryRenameError(entry, name) : null;
    },
    focusRow: (key) => {
      const index = entries.findIndex((e) => e.key === key);
      if (index >= 0) focusRow(index);
    },
  });
  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const entry = entries[index];
    if (
      handleTreeRowActionKey(e, {
        onRename: canRename(entry) ? () => renaming.start(entry.key) : undefined,
        onDelete: () => {
          unstar(entry);
          // Keep focus in the group: on the row that takes this one's place.
          window.requestAnimationFrame(() =>
            rows.current[Math.min(index, entries.length - 2)]?.focus()
          );
        },
      })
    )
      return;
    const last = entries.length - 1;
    const next =
      e.key === "ArrowDown"
        ? Math.min(index + 1, last)
        : e.key === "ArrowUp"
          ? Math.max(index - 1, 0)
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : null;
    if (next !== null) {
      e.preventDefault();
      focusRow(next);
    } else if (e.key === "Enter") {
      e.preventDefault();
      open(entry);
    }
  };

  if (entries.length === 0) return null;
  return (
    <div
      className="connection-list__group connection-list__favorites"
      data-testid="favorites-group"
    >
      <SidebarSectionHeader
        title="Favorites"
        hint={FAVORITES_PURPOSE}
        collapse={{
          expanded: !collapsed,
          onToggle: section.toggle,
          controls: FAVORITES_TREE_ID,
          testId: "favorites-group-toggle",
        }}
        data-testid="sidebar-group-header-favorites"
      />
      {!collapsed && (
        <div
          id={FAVORITES_TREE_ID}
          className="connection-list__favorites-tree"
          role="tree"
          aria-label="Favorites"
        >
          {entries.map((entry, index) => {
            const name = entry.kind === "saved" ? entry.connection.name : entry.details.name;
            const config =
              entry.kind === "saved"
                ? entry.connection.config
                : favoriteDetailsIconConfig(entry.details);
            const look = entry.kind === "saved" ? entry.connection : entry.details;
            // An agent favorite while its agent is offline: muted, with the
            // agent's state after its name (#7237).
            const stateWord =
              entry.kind === "agent" ? agentFavoriteStateWord(entry.agent.connectionState) : null;
            const icon = (
              <ConnectionIcon
                config={config}
                customIcon={look.icon}
                iconColor={look.iconColor}
                iconEmoji={look.iconEmoji}
                size={ICON_SIZE.md}
              />
            );
            const rename = renaming.fieldFor(entry.key, name);
            if (rename) {
              return (
                <TreeItemRenameRow
                  key={entry.key}
                  indentPx={treeRowPaddingLeft(0)}
                  icon={icon}
                  rename={rename}
                  testId={`favorite-rename-${entry.key}`}
                />
              );
            }
            return (
              <TreeRowMenu
                key={entry.key}
                items={
                  <>
                    <MenuItem
                      onSelect={() => open(entry)}
                      shortcut={localKeyShortcut("treeRow", "activate")}
                      data-testid="context-favorite-connect"
                    >
                      <Play size={ICON_SIZE.sm} /> Connect
                    </MenuItem>
                    <EditMenuItem onSelect={() => edit(entry)} testId="context-favorite-edit" />
                    <RenameMenuItem
                      disabled={!canRename(entry)}
                      onSelect={() => renaming.start(entry.key)}
                      testId="context-favorite-rename"
                    />
                    <MenuSeparator />
                    <MenuItem
                      onSelect={() => unstar(entry)}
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
                      buttonRef={(el) => {
                        rows.current[index] = el;
                      }}
                      // Flat, like Saved's root rows (#7500): they start in the
                      // folder chevron column (favorites-2, #7524).
                      indentPx={treeRowPaddingLeft(0)}
                      ariaLevel={1}
                      tabIndex={index === tabStop ? 0 : -1}
                      described={entry.kind === "agent"}
                      unavailable={stateWord !== null}
                      title={`Double-click to connect: ${name}`}
                      testId={`favorite-item-${entry.key}`}
                      onClick={() => setActiveIndex(index)}
                      onDoubleClick={() => open(entry)}
                      onKeyDown={(e) => handleKeyDown(e, index)}
                      onFocus={() => setActiveIndex(index)}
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
                    {/* Beside the row button, not in it: a button holds no other. */}
                    {/* The tree row's hover Connect, with the star after it (#7307). */}
                    <Tooltip content="Connect" side="right">
                      <Button
                        variant="ghost"
                        size="xs"
                        iconOnly
                        className={`connection-tree__connect ${rowActionsClassName()}`}
                        icon={<Play size={ICON_SIZE.sm} />}
                        aria-label={`Connect to ${name}`}
                        tabIndex={-1}
                        onClick={(e) => {
                          e.stopPropagation();
                          open(entry);
                        }}
                        onDoubleClick={(e) => e.stopPropagation()}
                        data-testid={`favorite-connect-${entry.key}`}
                      />
                    </Tooltip>
                    <FavoriteToggleButton
                      starred
                      onToggle={() => unstar(entry)}
                      testId={`favorite-unstar-${entry.key}`}
                    />
                    {more}
                  </div>
                )}
              </TreeRowMenu>
            );
          })}
        </div>
      )}
    </div>
  );
}
