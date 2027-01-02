import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { History, Network, Trash2 } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import { toast, SidebarEmptyState, SidebarSearch, type SidebarEmptyAction } from "@/components/ui";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { useConnectInNewPanel } from "@/components/Sidebar/ConnectMenuItems";
import { useOpenUnsavedConnection, useQuickConnectDefaults } from "@/hooks/useQuickConnect";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useListFilter } from "@/hooks/useListFilter";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { hiddenHistoryEntries } from "@/store/hiddenWhileDeleting";
import { useWithoutHidden } from "@/utils/undoableDelete";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import { QuickConnectBar, type QuickConnectCloseReason } from "./QuickConnectBar";
import { QuickConnectError } from "./QuickConnectError";
import { QUICK_CONNECT_LABEL, useQuickConnectRequest } from "./quickConnectRequest";
import { RecentSessionItem } from "./RecentSessionItem";
import { ClearSessionHistoryDialog } from "./ClearSessionHistoryDialog";
import { editorPrefillFromSession } from "@/utils/unsavedSessionPrefill";
import { connectionString } from "./connectionString";
import "./RecentSessionsSidebar.css";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { revealSidebarView } from "@/services/sidebarFocus";
import { modalIsOpen, onEachFrame } from "@/services/frameFocus";
import { actionLabel } from "@/services/actionLabel";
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
  const { connections } = useProjectedConnections();
  const { agentDefinitions } = useProjectedAgents();
  // Anything saved, locally or on an agent (#9988): only then does "Show
  // connections" lead somewhere other than a second empty list.
  const hasSavedConnections =
    connections.length > 0 || Object.values(agentDefinitions).some((defs) => defs.length > 0);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const quickConnectDefaults = useQuickConnectDefaults();
  const pinHistoryEntry = useAppStore((s) => s.pinHistoryEntry);
  const removeHistoryEntry = useAppStore((s) => s.removeHistoryEntry);

  const [confirmClear, setConfirmClear] = useState(false);
  // Quick connect is the toolbar's first action (#8179): it opens its field in
  // the strip itself, so the search stays the one field under the toolbar.
  const [quickConnectOpen, setQuickConnectOpen] = useState(false);
  // Why the field refused its text (#9356): shown on the strip's own row under
  // the field, so the field and the "…" keep their row (#10255).
  const [quickConnectError, setQuickConnectError] = useState<string | null>(null);
  const quickConnectErrorId = useId();
  const refocusQuickConnect = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const closeQuickConnect = useCallback((reason: QuickConnectCloseReason) => {
    // Escape hands the focus back to the action; a blur leaves it where it went.
    refocusQuickConnect.current = reason === "escape";
    setQuickConnectOpen(false);
    setQuickConnectError(null);
  }, []);
  useEffect(() => {
    if (quickConnectOpen || !refocusQuickConnect.current) return;
    refocusQuickConnect.current = false;
    rootRef.current
      ?.querySelector<HTMLElement>('[data-testid="recent-sessions-quick-connect"]')
      ?.focus();
  }, [quickConnectOpen]);

  // "Quick connect…" from the palette or a bound key (#10100): open the field
  // and focus it once a closing palette has let go of the focus. The field
  // does not focus itself then, or the palette's focus trap would blur it
  // empty, which closes it.
  const quickConnectRequested = useQuickConnectRequest((s) => s.requested);
  const [openedByRequest, setOpenedByRequest] = useState(false);
  useEffect(() => {
    if (!quickConnectRequested) return;
    useQuickConnectRequest.getState().take();
    setOpenedByRequest(true);
    setQuickConnectOpen(true);
    onEachFrame(() => {
      if (modalIsOpen()) return false;
      const field = rootRef.current?.querySelector<HTMLElement>(
        '[data-testid="quick-connect-input"]'
      );
      if (!field) return false;
      field.focus();
      return true;
    });
  }, [quickConnectRequested]);
  const openQuickConnectField = useCallback(() => {
    setOpenedByRequest(false);
    setQuickConnectOpen(true);
  }, []);

  const { query, setQuery, filtered, countLabel, hitOf } = useListFilter(history, entryFields);

  // Reconnect through the one unsaved-connection open (#8467), shared with
  // the Connections search's "Connect to <host>".
  const openConnection = useOpenUnsavedConnection();

  const handleConnect = useCallback(
    (entry: SessionHistoryEntry) => void openConnection(entry.config, entry.title),
    [openConnection]
  );

  // The shared "Connect in new panel" (#8201): split, then connect there.
  const connectInNewPanel = useConnectInNewPanel();
  const handleConnectInNewPanel = useCallback(
    (entry: SessionHistoryEntry) =>
      connectInNewPanel(() => void openConnection(entry.config, entry.title)),
    [connectInNewPanel, openConnection]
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

  // Save as new connection… opens the one connection editor, prefilled from the
  // entry (#10235): the same fields, Test and jump hosts as any connection,
  // never a second form. The entry is marked promoted once the editor saves.
  const handleSaveAsConnection = useCallback(
    (entry: SessionHistoryEntry) =>
      openConnectionEditorTab(
        "new",
        null,
        undefined,
        editorPrefillFromSession(entry.config, entry.dedupKey)
      ),
    [openConnectionEditorTab]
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

  // The empty state's first step (#9988). With nothing saved, "Show
  // connections" would open a second empty list, so it offers the header's own
  // Quick connect… (the same field, focused) and New connection instead.
  const showConnectionsAction: SidebarEmptyAction = {
    label: actionLabel("show-view-connections"),
    action: "show-view-connections",
    icon: <Network size={ICON_SIZE.sm} />,
    onClick: () => revealSidebarView("connections"),
    testId: "recent-sessions-empty-show-connections",
  };
  const quickConnectAction: SidebarEmptyAction = {
    label: QUICK_CONNECT_LABEL,
    icon: <MEANING_ICONS.connect size={ICON_SIZE.sm} />,
    onClick: openQuickConnectField,
    testId: "recent-sessions-empty-quick-connect",
  };
  const { newConnection } = FIRST_STEP_ACTIONS;
  const newConnectionAction: SidebarEmptyAction = {
    label: newConnection.label,
    action: "new-connection",
    icon: <newConnection.icon size={ICON_SIZE.sm} />,
    onClick: () => openConnectionEditorTab("new"),
    testId: "recent-sessions-empty-new-connection",
  };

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
              defaults={quickConnectDefaults}
              onConnect={openConnection}
              autoFocus={!openedByRequest}
              onClose={closeQuickConnect}
              error={quickConnectError}
              onErrorChange={setQuickConnectError}
              errorId={quickConnectErrorId}
            />
          ) : undefined
        }
        below={
          quickConnectOpen && quickConnectError !== null ? (
            <QuickConnectError id={quickConnectErrorId} message={quickConnectError} />
          ) : undefined
        }
        actions={
          quickConnectOpen
            ? []
            : [
                {
                  id: "quick-connect",
                  label: QUICK_CONNECT_LABEL,
                  icon: <MEANING_ICONS.connect size={ICON_SIZE.sm} />,
                  primary: true,
                  onClick: openQuickConnectField,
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
        matchCount={countLabel}
        countTestId="recent-sessions-search-count"
        nothingMatches={history.length > 0 && filtered.length === 0}
        noResultsTestId="recent-sessions-no-results"
        noResultsClearTestId="recent-sessions-clear-search"
        data-testid="recent-sessions-search"
        // Enter reconnects the top hit, the same as Enter on its row (#8576).
        onActivateTopHit={() => filtered[0] && handleActivate(filtered[0])}
      />
      {history.length === 0 ? (
        <SidebarEmptyState
          icon={History}
          title="No recent sessions yet"
          purpose="Each host you connect to shows up here, so you can reconnect in one click."
          primaryAction={hasSavedConnections ? showConnectionsAction : quickConnectAction}
          secondaryAction={hasSavedConnections ? undefined : newConnectionAction}
          data-testid="recent-sessions-empty"
        />
      ) : filtered.length === 0 ? null : (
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
                onSaveAsConnection={handleSaveAsConnection}
                onCopyString={handleCopyString}
                onRemove={handleRemove}
                siblingNames={titles}
                rowProps={nav.getRowProps(index)}
                searchHit={hitOf(entry)}
              />
            );
          })}
        </div>
      )}
      <ClearSessionHistoryDialog
        open={confirmClear}
        onClose={closeConfirmClear}
        onError={handleClearError}
      />
    </div>
  );
}
