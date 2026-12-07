import { useCallback, useState } from "react";
import { History, Network, Trash2 } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { ConfirmDialog, SearchInput, toast, EmptyState, SidebarEmptyState } from "@/components/ui";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { useConnectSavedConnection } from "@/hooks/useConnectSavedConnection";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useListFilter } from "@/hooks/useListFilter";
import type { ConnectionConfig } from "@/types/terminal";
import type { SavedConnection } from "@/types/connection";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import { QuickConnectBar } from "./QuickConnectBar";
import { RecentSessionItem } from "./RecentSessionItem";
import { SaveAsConnectionDialog } from "./SaveAsConnectionDialog";
import { fireAndForget } from "@/utils/frontendLog";
import { connectionString } from "./connectionString";
import "./RecentSessionsSidebar.css";
import { errorMessage } from "@/utils/errorMessage";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Searchable text of a recent session: its title, dedup key, and connection
 * type. Passed to {@link useListFilter} — the recent-sessions entries carry
 * title/dedupKey/connectionType rather than the default name/description/tags
 * shape (UISF-020).
 */
function entryFields(entry: SessionHistoryEntry): string[] {
  return [entry.title, entry.dedupKey, entry.connectionType];
}

/**
 * The "Recent Sessions" panel: a quick-connect bar plus a searchable,
 * pinnable list of automatically recorded sessions. Rows reconnect on
 * double-click and expose pin / save-as-connection / copy / remove actions.
 * Recording, deduplication, and eviction live in the store + backend; this
 * panel is the browse-and-reconnect surface.
 */
export function RecentSessionsSidebar() {
  const history = useAppStore((s) => s.sessionHistory);
  const { folders } = useProjectedConnections();
  const defaultUser = useProjectedSettings().defaultUser;
  const setSidebarView = useAppStore((s) => s.setSidebarView);
  const addConnection = useAppStore((s) => s.addConnection);
  const pinHistoryEntry = useAppStore((s) => s.pinHistoryEntry);
  const removeHistoryEntry = useAppStore((s) => s.removeHistoryEntry);
  const clearSessionHistory = useAppStore((s) => s.clearSessionHistory);
  const markHistoryPromoted = useAppStore((s) => s.markHistoryPromoted);
  const splitPanel = useAppStore((s) => s.splitPanel);
  const { connect } = useConnectSavedConnection();

  const [saveEntry, setSaveEntry] = useState<SessionHistoryEntry | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const { query, setQuery, filtered } = useListFilter(history, entryFields);

  // Reconnect by reusing the credential-aware saved-connection flow with a
  // synthetic (unsaved) connection: SSH password/passphrase prompts and stored
  // credentials work exactly as they do from the Connections tree.
  const openConnection = useCallback(
    async (config: ConnectionConfig, name: string) => {
      const synthetic: SavedConnection = { id: "", name, config, folderId: null };
      try {
        await connect(synthetic);
      } catch (err) {
        toast.error(`Failed to connect: ${errorMessage(err)}`);
      }
    },
    [connect]
  );

  const handleConnect = useCallback(
    (entry: SessionHistoryEntry) => void openConnection(entry.config, entry.title),
    [openConnection]
  );

  // Split the active panel first, then connect: the freshly created panel
  // becomes active, so the shared connect flow opens its tab there instead of
  // the current panel.
  const handleConnectInNewPanel = useCallback(
    (entry: SessionHistoryEntry) => {
      splitPanel();
      void openConnection(entry.config, entry.title);
    },
    [splitPanel, openConnection]
  );

  const handleTogglePin = useCallback(
    (entry: SessionHistoryEntry) => {
      void pinHistoryEntry(entry.dedupKey, !entry.pinned).catch((err) => {
        toast.error(`Failed to update pin: ${errorMessage(err)}`);
      });
    },
    [pinHistoryEntry]
  );

  const handleRemove = useCallback(
    (entry: SessionHistoryEntry) => {
      // The row goes away; that is the confirmation (#5859).
      void removeHistoryEntry(entry.dedupKey).catch((err) => {
        toast.error(`Failed to remove entry: ${errorMessage(err)}`);
      });
    },
    [removeHistoryEntry]
  );

  const handleCopyString = useCallback((entry: SessionHistoryEntry) => {
    const text = connectionString(entry);
    writeClipboard(text)
      // toast-policy: no-in-place-surface — the string is on the clipboard
      .then(() => toast.success("Copied connection string"))
      .catch(() => toast.error("Failed to copy connection string"));
  }, []);

  const handleSaveConnection = useCallback(
    async (connection: SavedConnection, dedupKey: string) => {
      addConnection(connection);
      // Best-effort bookkeeping: the connection is already saved, so a failed
      // promote-mark only affects the history badge — log it rather than swallow.
      fireAndForget(markHistoryPromoted(dedupKey), `mark history entry ${dedupKey} promoted`);
    },
    [addConnection, markHistoryPromoted]
  );

  const handleConfirmClear = useCallback(() => {
    setConfirmClear(false);
    // The emptied list is the confirmation (#5859).
    void clearSessionHistory().catch((err) => {
      toast.error(`Failed to clear history: ${errorMessage(err)}`);
    });
  }, [clearSessionHistory]);

  const handleActivate = useCallback(
    (entry: SessionHistoryEntry) => handleConnect(entry),
    [handleConnect]
  );
  const nav = useFlatRovingNav<SessionHistoryEntry, HTMLDivElement>(
    filtered,
    (entry) => entry.dedupKey,
    handleActivate
  );

  return (
    <div className="recent-sessions" data-testid="recent-sessions-sidebar">
      <QuickConnectBar history={history} defaultUser={defaultUser} onConnect={openConnection} />
      <SidebarToolbar
        justify="end"
        aria-label="Recent session actions"
        actions={[
          {
            id: "clear",
            label: "Clear all history",
            icon: <Trash2 size={ICON_SIZE.sm} />,
            onClick: () => setConfirmClear(true),
            disabled: history.length === 0,
            iconOnly: true,
            testId: "recent-sessions-clear",
          },
        ]}
      />
      {history.length > 0 && (
        <div className="recent-sessions__search">
          <SearchInput
            value={query}
            onValueChange={setQuery}
            placeholder="Search history"
            aria-label="Search history"
            clearLabel="Clear history search"
            data-testid="recent-sessions-search"
          />
        </div>
      )}
      {history.length === 0 ? (
        <SidebarEmptyState
          icon={History}
          title="No recent sessions yet"
          purpose="Each host you connect to shows up here, so you can reconnect in one click."
          primaryAction={{
            label: "Show connections",
            icon: <Network size={ICON_SIZE.sm} />,
            onClick: () => setSidebarView("connections"),
            testId: "recent-sessions-empty-show-connections",
          }}
          data-testid="recent-sessions-empty"
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title={<>No sessions match &quot;{query}&quot;.</>}
          data-testid="recent-sessions-no-results"
        />
      ) : (
        // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys
        <div
          className="recent-sessions__list"
          data-testid="recent-sessions-list"
          role="tree"
          aria-label="Recent sessions"
          onKeyDown={nav.onKeyDown}
        >
          {filtered.map((entry, index) => {
            const { ref, ...itemProps } = nav.getItemProps(index);
            return (
              <RecentSessionItem
                key={entry.dedupKey}
                entry={entry}
                onConnect={handleConnect}
                onConnectInNewPanel={handleConnectInNewPanel}
                onTogglePin={handleTogglePin}
                onSaveAsConnection={setSaveEntry}
                onCopyString={handleCopyString}
                onRemove={handleRemove}
                rowRef={ref}
                rowProps={itemProps}
              />
            );
          })}
        </div>
      )}
      <SaveAsConnectionDialog
        entry={saveEntry}
        folders={folders}
        onOpenChange={(open) => {
          if (!open) setSaveEntry(null);
        }}
        onSave={handleSaveConnection}
      />
      <ConfirmDialog
        open={confirmClear}
        title="Clear session history"
        message="Remove all recorded sessions? Pinned entries are removed too. This cannot be undone."
        confirmLabel="Clear history"
        onConfirm={handleConfirmClear}
        onCancel={() => setConfirmClear(false)}
      />
    </div>
  );
}
