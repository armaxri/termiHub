import { useCallback, useRef, useState } from "react";
import { Pencil, Play, Star } from "lucide-react";
import {
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuItem,
  MenuSeparator,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { localKeyShortcut } from "@/services/localKeys";
import type { SavedConnection } from "@/types/connection";
import { ConnectionIcon } from "@/utils/connectionIcons";
import {
  REMOVE_FROM_FAVORITES,
  toggleAgentDefinitionFavorite,
  toggleConnectionFavorite,
  type FavoriteEntry,
} from "@/utils/connectionFavorites";
import { openAgentDefinition } from "@/utils/openAgentDefinition";
import { handleTreeRowActionKey, treeRowKeyShortcuts } from "@/utils/treeRowKeys";
import { FavoriteToggleButton } from "./FavoriteToggleButton";
import { SidebarGroupHeader } from "./SidebarGroupHeader";
import { TreeItemRow, TreeLabel, treeItemPaddingLeft } from "./TreeRow";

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

/** Open an agent's starred definition, connecting the agent first when needed. */
async function openAgentFavorite(entry: Extract<FavoriteEntry, { kind: "agent" }>) {
  const store = useAppStore.getState();
  const agentId = entry.agent.id;
  const connected = () =>
    currentAgentsView().remoteAgents.find((a) => a.id === agentId)?.connectionState === "connected";
  if (!connected()) {
    await store.connectRemoteAgent(agentId);
    if (!connected()) return;
  }
  if (entry.definition.persistent) {
    void store.startAndAttachAgentPersistentSession(agentId, entry.definition);
  } else {
    openAgentDefinition(agentId, entry.definition);
  }
}

/** Star or unstar the entry's connection. */
function unstar(entry: FavoriteEntry): void {
  if (entry.kind === "saved") void toggleConnectionFavorite(entry.connection.id);
  else toggleAgentDefinitionFavorite(entry.agent.id, entry.definition.id);
}

/**
 * The pinned Favorites group at the top of the connection sidebar (#7230): the
 * starred saved connections and the starred connections saved on remote
 * agents, collapsible, and shown only while something is starred. Arrow keys,
 * Home and End move between rows; Enter connects, F2 edits, Delete removes the
 * row from the favorites, and Shift+F10 opens its menu.
 */
export function FavoritesGroup({ entries, onConnect, onEdit }: FavoritesGroupProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const tabStop = Math.min(activeIndex, entries.length - 1);

  const open = useCallback(
    (entry: FavoriteEntry) => {
      if (entry.kind === "saved") onConnect(entry.connection);
      else void openAgentFavorite(entry);
    },
    [onConnect]
  );
  const edit = useCallback(
    (entry: FavoriteEntry) => {
      if (entry.kind === "saved") onEdit(entry.connection.id);
      else useAppStore.getState().openAgentDefinitionEditorTab(entry.agent.id, entry.definition.id);
    },
    [onEdit]
  );

  const focusRow = (index: number) => {
    setActiveIndex(index);
    rows.current[index]?.focus();
  };
  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const entry = entries[index];
    if (
      handleTreeRowActionKey(e, {
        onRename: () => edit(entry),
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
      <SidebarGroupHeader
        title="Favorites"
        hint={FAVORITES_PURPOSE}
        expanded={!collapsed}
        onToggle={() => setCollapsed((c) => !c)}
        headerTestId="sidebar-group-header-favorites"
        toggleTestId="favorites-group-toggle"
      />
      {!collapsed && (
        <div className="connection-list__favorites-tree" role="tree" aria-label="Favorites">
          {entries.map((entry, index) => {
            const name = entry.kind === "saved" ? entry.connection.name : entry.definition.name;
            const config =
              entry.kind === "saved"
                ? entry.connection.config
                : {
                    type: "remote-session",
                    config: {
                      sessionType: entry.definition.sessionType,
                      shell: (entry.definition.config as Record<string, unknown>).shell as
                        | string
                        | undefined,
                    },
                  };
            const look = entry.kind === "saved" ? entry.connection : entry.definition;
            return (
              <ContextMenuRoot key={entry.key}>
                <ContextMenuTrigger asChild>
                  <TreeItemRow
                    buttonRef={(el) => {
                      rows.current[index] = el;
                    }}
                    indentPx={treeItemPaddingLeft(0)}
                    ariaLevel={1}
                    tabIndex={index === tabStop ? 0 : -1}
                    described={entry.kind === "agent"}
                    title={`Double-click to connect: ${name}`}
                    testId={`favorite-item-${entry.key}`}
                    onClick={() => setActiveIndex(index)}
                    onDoubleClick={() => open(entry)}
                    onKeyDown={(e) => handleKeyDown(e, index)}
                    onFocus={() => setActiveIndex(index)}
                    aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
                  >
                    <ConnectionIcon
                      config={config}
                      customIcon={look.icon}
                      iconColor={look.iconColor}
                      iconEmoji={look.iconEmoji}
                      size={ICON_SIZE.md}
                    />
                    {entry.kind === "agent" ? (
                      <span className="connection-tree__text">
                        <TreeLabel>{name}</TreeLabel>
                        <span
                          className="connection-tree__description"
                          data-testid={`favorite-agent-${entry.key}`}
                        >
                          {`On ${entry.agent.name}`}
                        </span>
                      </span>
                    ) : (
                      <TreeLabel>{name}</TreeLabel>
                    )}
                    <FavoriteToggleButton
                      starred
                      onToggle={() => unstar(entry)}
                      testId={`favorite-unstar-${entry.key}`}
                    />
                  </TreeItemRow>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <MenuItem
                    onSelect={() => open(entry)}
                    shortcut={localKeyShortcut("treeRow", "activate")}
                    data-testid="context-favorite-connect"
                  >
                    <Play size={ICON_SIZE.sm} /> Connect
                  </MenuItem>
                  <MenuItem
                    onSelect={() => edit(entry)}
                    shortcut={localKeyShortcut("treeRow", "rename")}
                    data-testid="context-favorite-edit"
                  >
                    <Pencil size={ICON_SIZE.sm} /> Edit
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    onSelect={() => unstar(entry)}
                    shortcut={localKeyShortcut("treeRow", "delete")}
                    data-testid="context-favorite-remove"
                  >
                    <Star size={ICON_SIZE.sm} /> {REMOVE_FROM_FAVORITES}
                  </MenuItem>
                </ContextMenuContent>
              </ContextMenuRoot>
            );
          })}
        </div>
      )}
    </div>
  );
}
