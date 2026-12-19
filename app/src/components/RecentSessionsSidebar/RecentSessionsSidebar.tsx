import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { History, Network, Trash2, Zap } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { toast, SidebarEmptyState, SidebarNoResults, SidebarSearch } from "@/components/ui";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { useConnectSavedConnection } from "@/hooks/useConnectSavedConnection";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useListFilter } from "@/hooks/useListFilter";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { hiddenHistoryEntries } from "@/store/hiddenWhileDeleting";
import { useWithoutHidden } from "@/utils/undoableDelete";
import type { ConnectionConfig } from "@/types/terminal";
import type { SavedConnection } from "@/types/connection";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import { QuickConnectBar, type QuickConnectCloseReason } from "./QuickConnectBar";
import { RecentSessionItem } from "./RecentSessionItem";
import { ClearSessionHistoryDialog } from "./ClearSessionHistoryDialog";
import { SaveAsConnectionDialog } from "./SaveAsConnectionDialog";
import { fireAndForget } from "@/utils/frontendLog";
import { connectionString } from "./connectionString";
import "./RecentSessionsSidebar.css";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Searchable text of a recent session: its title, dedup key, and connection
 * type. Passed to {@link useListFilter} — the recent-sessions entries carry
 * title/dedupKey/connectionType rather than the default name/description/tags
 * shape.
 */
function entryFields(entry: SessionHistoryEntry): string[] {
  return [entry.title, entry.dedupKey, entry.connectionType];
}

/**
 * The "Recent Sessions" panel: a quick-connect field (opened from the toolbar's
 * "Quick connect…" action, in the toolbar strip) plus a searchable,
 * pinnable list of automatically recorded sessions. Rows reconnect on
 * double-click and expose pin / save-as-connection / copy / remove actions.
 * Recording, deduplication, and eviction live in the store + backend; this
 * panel is the browse-and-reconnect surface.
 */
/** A history entry's id: its dedup key. */
function historyKey(entry: SessionHistoryEntry): string {
  return entry.dedupKey;
}

export function RecentSessionsSidebar() {
  // A removed entry is hidden while its removal can be undone (#7909).
  const history = useWithoutHidden(
    hiddenHistoryEntries,
    useAppStore((s) => s.sessionHistory),
    historyKey
  );
  const { folders } = useProjectedConnections();
  const defaultUser = useProjectedSettings().defaultUser;
  const setSidebarView = useAppStore((s) => s.setSidebarView);
  const addConnection = useAppStore((s) => s.addConnection);
  const pinHistoryEntry = useAppStore((s) => s.pinHistoryEntry);
  const removeHistoryEntry = useAppStore((s) => s.removeHistoryEntry);
  const markHistoryPromoted = useAppStore((s) => s.markHistoryPromoted);
  const splitPanel = useAppStore((s) => s.splitPanel);
  const { connect } = useConnectSavedConnection();

  const [saveEntry, setSaveEntry] = useState<SessionHistoryEntry | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  // Quick connect is the toolbar's first action (#8179): it opens its field in
  // the strip itself, so the search stays the one field under the toolbar.
  const [quickConnectOpen, setQuickConnectOpen] = useState(false);
  const refocusQuickConnect = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const closeQuickConnect = useCallback((reason: QuickConnectCloseReason) => {
    // Escape hands the focus back to the action; a blur leaves it where it went.
    refocusQuickConnect.current = reason === "escape";
    setQuickConnectOpen(false);
  }, []);
  useEffect(() => {
    if (quickConnectOpen || !refocusQuickConnect.current) return;
    refocusQuickConnect.current = false;
    rootRef.current
      ?.querySelector<HTMLElement>('[data-testid="recent-sessions-quick-connect"]')
      ?.focus();
  }, [quickConnectOpen]);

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
        toast.failure({ title: `Couldn't connect`, reason: err });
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
        toast.failure({ title: `Couldn't update pin`, reason: err });
      });
    },
    [pinHistoryEntry]
  );

  // The one delete flow (#7909), without the confirmation: the row goes away,
  // that is the confirmation (#5859), and the toast offers Undo.
  const historyRemoval = useUndoableDelete<SessionHistoryEntry>({
    entity: "historyEntry",
    confirm: false,
    describe: (entry) => ({ name: entry.title }),
    removal: {
      hidden: hiddenHistoryEntries,
      id: (entry) => entry.dedupKey,
      commit: (entry) => removeHistoryEntry(entry.dedupKey),
      toastTestId: "history-remove-undo-toast",
    },
  });
  const handleRemove = historyRemoval.request;

  const handleCopyString = useCallback((entry: SessionHistoryEntry) => {
    const text = connectionString(entry);
    writeClipboard(text)
      // toast-policy: no-in-place-surface — the string is on the clipboard
      .then(() => toast.success("Copied connection string"))
      .catch((err: unknown) =>
        toast.failure({ title: "Couldn't copy the connection string", reason: err })
      );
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

  const closeConfirmClear = useCallback(() => setConfirmClear(false), []);
  // The emptied list is the confirmation (#5859); only a failure needs a toast.
  const handleClearError = useCallback((message: string) => {
    toast.failure({ title: `Couldn't clear history`, reason: message });
  }, []);

  const handleActivate = useCallback(
    (entry: SessionHistoryEntry) => handleConnect(entry),
    [handleConnect]
  );
  const titles = useMemo(() => filtered.map((entry) => entry.title), [filtered]);
  // A history entry has no name to rename; Delete removes it, with Undo (#7908).
  const nav = useFlatRovingNav<SessionHistoryEntry, HTMLElement>(
    filtered,
    (entry) => entry.dedupKey,
    handleActivate,
    { onDelete: (entry) => handleRemove(entry) }
  );

  return (
    <div ref={rootRef} className="recent-sessions" data-testid="recent-sessions-sidebar">
      {/* The one header order (#8144, #8179): Recent's own action, Quick
          connect…, first; the one "…" at the right edge, holding the
          destructive Clear history… (it still asks first). Opened, the
          quick-connect field takes the action's place in the strip. */}
      <SidebarToolbar
        aria-label="Recent session actions"
        overflowLabel="More recent session actions"
        overflowTestId="recent-sessions-toolbar-overflow"
        leading={
          quickConnectOpen ? (
            <QuickConnectBar
              history={history}
              defaultUser={defaultUser}
              onConnect={openConnection}
              autoFocus
              onClose={closeQuickConnect}
            />
          ) : undefined
        }
        actions={
          quickConnectOpen
            ? []
            : [
                {
                  id: "quick-connect",
                  label: "Quick connect…",
                  icon: <Zap size={ICON_SIZE.sm} />,
                  primary: true,
                  onClick: () => setQuickConnectOpen(true),
                  testId: "recent-sessions-quick-connect",
                },
              ]
        }
        menuEntries={[
          {
            id: "clear",
            label: "Clear history…",
            icon: <Trash2 size={ICON_SIZE.sm} />,
            onSelect: () => setConfirmClear(true),
            disabled: history.length === 0,
            danger: true,
            testId: "recent-sessions-clear",
          },
        ]}
      />
      <SidebarSearch
        things="sessions"
        hasItems={history.length > 0}
        value={query}
        onValueChange={setQuery}
        data-testid="recent-sessions-search"
      />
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
        <SidebarNoResults
          things="sessions"
          query={query}
          onClear={() => setQuery("")}
          clearTestId="recent-sessions-clear-search"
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
                siblingNames={titles}
                rowProps={nav.getRowProps(index)}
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
      <ClearSessionHistoryDialog
        open={confirmClear}
        onClose={closeConfirmClear}
        onError={handleClearError}
      />
    </div>
  );
}
