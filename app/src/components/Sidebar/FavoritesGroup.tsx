import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui";
import { ReorderList } from "@/components/ui/ReorderList";
import { useInlineRename } from "@/hooks/useInlineRename";
import { reorderShortcutDelta, useListMoves } from "@/hooks/useListReorder";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { agentDefinitionRenameError, savedConnectionRenameError } from "@/utils/connectionRename";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import type { ConnectionFolder, SavedConnection } from "@/types/connection";
import { connectionFolderPath } from "@/utils/jumpHost";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import { listAgentConnections } from "@/services/api";
import {
  reorderFavoriteEntries,
  toggleAgentDefinitionFavorite,
  toggleConnectionFavorite,
  type FavoriteEntry,
} from "@/utils/connectionFavorites";
import { openAgentDefinition } from "@/utils/openAgentDefinition";
import { handleTreeRowActionKey } from "@/utils/treeRowKeys";
import { FAVORITE_REORDER_TYPE, FavoriteRow, type FavoriteRowMoves } from "./FavoriteRow";
import { SidebarSectionHeader } from "./SidebarSectionHeader";
import { useSidebarSection } from "./sidebarSections";

export { agentFavoriteStateWord } from "./FavoriteRow";

/** Props of {@link FavoritesGroup}. */
export interface FavoritesGroupProps {
  /** The rows, from `favoriteEntries`; the group is not shown when empty. */
  entries: readonly FavoriteEntry[];
  /** Connect a saved connection, as a double-click in the tree does. */
  onConnect: (connection: SavedConnection) => void;
  /** Open a saved connection's editor. */
  onEdit: (connectionId: string) => void;
  /** The tree's folders: a saved favorite's tooltip names its folder (#8229). */
  folders?: readonly ConnectionFolder[];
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

/** The name the entry's row shows. */
function entryName(entry: FavoriteEntry): string {
  return entry.kind === "saved" ? entry.connection.name : entry.details.name;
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
export function FavoritesGroup({ entries, onConnect, onEdit, folders = [] }: FavoritesGroupProps) {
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
  // The user's order (#7977): drag, the move keys and the menu's Move up /
  // down, through the shared list moves (#7906).
  const items = useMemo(() => entries.map((entry) => ({ id: entry.key, entry })), [entries]);
  const reorder = useCallback(
    (oldIndex: number, newIndex: number) => {
      setActiveIndex(newIndex);
      return reorderFavoriteEntries(entries, oldIndex, newIndex);
    },
    [entries]
  );
  const moves = useListMoves({
    visible: items,
    all: items,
    reorder,
    nameOf: (item) => entryName(item.entry),
  });
  const rowMoves = (entry: FavoriteEntry): FavoriteRowMoves => ({
    onMove: (delta) => moves.moveBy(entry.key, delta),
    canMove: (delta) => moves.canMoveBy(entry.key, delta),
  });
  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const entry = entries[index];
    const delta = e.target === e.currentTarget ? reorderShortcutDelta(e) : null;
    if (delta !== null) {
      e.preventDefault();
      e.stopPropagation();
      rowMoves(entry).onMove(delta);
      return;
    }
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
          <ReorderList
            type={FAVORITE_REORDER_TYPE}
            items={items}
            onReorder={moves.onReorder}
            nameOf={(key) => {
              const entry = entries.find((e) => e.key === key);
              return entry ? entryName(entry) : key;
            }}
          >
            {entries.map((entry, index) => (
              <FavoriteRow
                key={entry.key}
                entry={entry}
                folder={
                  entry.kind === "saved"
                    ? connectionFolderPath(entry.connection.folderId, folders)
                    : null
                }
                tabStop={index === tabStop}
                buttonRef={(el) => {
                  rows.current[index] = el;
                }}
                rename={renaming.fieldFor(entry.key, entryName(entry))}
                canRename={canRename(entry)}
                onOpen={() => open(entry)}
                onEdit={() => edit(entry)}
                onRename={() => renaming.start(entry.key)}
                onUnstar={() => unstar(entry)}
                onKeyDown={(e) => handleKeyDown(e, index)}
                onActivate={() => setActiveIndex(index)}
                moves={rowMoves(entry)}
              />
            ))}
          </ReorderList>
        </div>
      )}
    </div>
  );
}
