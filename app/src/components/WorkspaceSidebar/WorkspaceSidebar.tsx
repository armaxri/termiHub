import { useLockedStores } from "@/hooks/useLockedStores";
import { lockedCreateReason } from "@/utils/lockedStores";
import { useCallback } from "react";
import { Plus, Save } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { useLayoutTabGroups } from "@/store/layoutSelectors";
import { toast, SidebarSearch } from "@/components/ui";
import { getAllLeaves } from "@/utils/panelTree";
import { isSavedInWorkspace } from "@/utils/workspaceTabKinds";
import { loadWorkspace } from "@/services/workspaceApi";
import { showOpenTabs } from "@/services/showOpenTabs";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useJustSavedRowOf } from "@/hooks/useJustSavedRow";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { hiddenWorkspaces } from "@/store/hiddenWhileDeleting";
import { itemId, useWithoutHidden } from "@/utils/undoableDelete";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { withImportExportEntry } from "@/components/Sidebar/ImportExportMenuEntry";
import { IMPORT_WORKSPACES_ANCHOR } from "@/components/Settings/settingsAnchors";
import type { WorkspaceSummary } from "@/types/workspace";
import { WORKSPACE_REORDER_TYPE, WorkspaceListItem } from "./WorkspaceListItem";
import { useWorkspaceRowFacts } from "./useWorkspaceRowFacts";
import { useListMoves } from "@/hooks/useListReorder";
import { ReorderList } from "@/components/ui/ReorderList";
import { WorkspacesEmptyState } from "./WorkspacesEmptyState";
import { useActiveWorkspaceChanged, useActiveWorkspaceSummary } from "./activeWorkspace";
import { useSaveCurrentWorkspace } from "./useSaveCurrentWorkspace";
import "./WorkspaceSidebar.css";
import { quoteName } from "@/utils/joinWords";
import { workspaceNameError } from "@/utils/workspaceName";
import { t } from "@/i18n/catalog";

import { ICON_SIZE } from "@/components/ui/iconSize";

/** A workspace's name, for the move announcement. */
const workspaceName = (workspace: WorkspaceSummary) => workspace.name;

/**
 * Searchable text of a workspace (#8161): its name and description, through
 * the shared list search. Module-level so the filter memo stays stable.
 */
const workspaceSearchFields: ListFilterFields<WorkspaceSummary> = (workspace) => [
  workspace.name,
  workspace.description,
];

export function WorkspaceSidebar() {
  // A deleted workspace is hidden while its delete can be undone (#7909).
  const workspaces = useWithoutHidden(
    hiddenWorkspaces,
    useAppStore((s) => s.workspaces),
    itemId
  );
  // The one sidebar search (#8161): it keeps the user's order.
  const { query, setQuery, filtered, countLabel, hitOf } = useListFilter(
    workspaces,
    workspaceSearchFields
  );
  // Imported tabs that wait for confirmation keep their workspace marked
  // (#8545), and so does a workspace that would open nothing (#9277).
  const { held: heldImports, opensNothing } = useWorkspaceRowFacts(workspaces);
  const deleteWorkspace = useAppStore((s) => s.deleteWorkspaceFromBackend);
  const duplicateWorkspace = useAppStore((s) => s.duplicateWorkspaceInBackend);
  const openWorkspaceEditorTab = useAppStore((s) => s.openWorkspaceEditorTab);
  const requestLaunchWorkspace = useAppStore((s) => s.requestLaunchWorkspace);
  const launchInNewWindow = useAppStore((s) => s.launchWorkspaceInNewWindow);
  const launchingWorkspaceId = useAppStore((s) => s.launchingWorkspaceId);
  // The launching workspace's name, for the other rows' reason (#9276).
  const launchingName =
    launchingWorkspaceId === null
      ? null
      : (workspaces.find((w) => w.id === launchingWorkspaceId)?.name ?? null);
  const tabGroups = useLayoutTabGroups();
  // Whether saving would keep a tab: a Settings tab alone is never saved (#8953),
  // so it leaves "Save current layout" off too, in the toolbar (#9152) and in
  // the empty state (#9277).
  const hasSavableTabs = tabGroups.some((g) =>
    getAllLeaves(g.rootPanel).some((l) => l.tabs.some(isSavedInWorkspace))
  );
  // The workspace the open tabs come from (#6523).
  const activeWorkspace = useActiveWorkspaceSummary();
  // Whether the open tabs still match it (#8956).
  const activeChange = useActiveWorkspaceChanged();
  // Save as new / Update, with their confirmations (shared with the launch confirm, #8542).
  const saveFlow = useSaveCurrentWorkspace();
  // A newer termiHub saved the workspaces: nothing can be saved over them (#9368).
  const lockedReason = useLockedStores().includes("workspaces")
    ? lockedCreateReason(["workspaces"])
    : null;
  // The delete flow comes from the shared sidebar hook.
  const workspaceDelete = useUndoableDelete<{ id: string; name: string }>({
    entity: "workspace",
    describe: ({ name }) => ({ name }),
    removal: {
      hidden: hiddenWorkspaces,
      id: ({ id }) => id,
      // The store removes it from local state only once the backend resolved.
      commit: ({ id }) => deleteWorkspace(id),
      toastTestId: "workspace-delete-undo-toast",
    },
  });
  const requestDelete = workspaceDelete.request;

  const handleNew = useCallback(() => {
    openWorkspaceEditorTab(null);
  }, [openWorkspaceEditorTab]);

  // Launching tears down every live session. The live-session confirm
  // sits in the shared `requestLaunchWorkspace` entry point, rendered
  // by the app-level ConfirmWorkspaceLaunchDialog, so every launch path shares it.
  const handleLaunch = useCallback(
    (workspaceId: string) => requestLaunchWorkspace(workspaceId),
    [requestLaunchWorkspace]
  );

  // The active row shows its tabs instead of launching again (#9152).
  const handleShowTabs = useCallback(() => void showOpenTabs(), []);
  const handleRevert = useCallback(
    (workspaceId: string) => requestLaunchWorkspace(workspaceId, { revert: true }),
    [requestLaunchWorkspace]
  );
  const handleOpenInNewWindow = useCallback(
    (workspaceId: string) => void launchInNewWindow(workspaceId),
    [launchInNewWindow]
  );

  const handleEdit = useCallback(
    (workspaceId: string) => {
      openWorkspaceEditorTab(workspaceId);
    },
    [openWorkspaceEditorTab]
  );

  const handleDuplicate = useCallback(
    (workspaceId: string) => {
      duplicateWorkspace(workspaceId);
    },
    [duplicateWorkspace]
  );

  // Open the confirmation dialog rather than deleting immediately — delete is a
  // destructive one-click action on a named workspace.
  const handleDelete = useCallback(
    (workspaceId: string) => {
      const workspace = workspaces.find((ws) => ws.id === workspaceId);
      if (!workspace) return;
      requestDelete({ id: workspace.id, name: workspace.name });
    },
    [workspaces, requestDelete]
  );

  // Roving-tabindex keyboard navigation over the flat workspace list, matching
  // the Connections tree's arrow-key + Enter model. Enter launches the focused
  // workspace (the same action as double-click); while a launch is in flight
  // the store refuses it with a toast that says so (#9276). On the active
  // workspace it shows its tabs, as its double-click (#9152).
  const activeWorkspaceId = activeWorkspace?.id;
  const handleActivate = useCallback(
    (workspace: WorkspaceSummary) => {
      if (workspace.id === activeWorkspaceId) handleShowTabs();
      else handleLaunch(workspace.id);
    },
    [activeWorkspaceId, handleLaunch, handleShowTabs]
  );
  // F2 and the row menu's Rename rename a workspace in place (#7908).
  const saveWorkspace = useAppStore((s) => s.saveWorkspaceToBackend);
  const renaming = useInlineRename({
    rename: async (id, name) => {
      try {
        const definition = await loadWorkspace(id);
        await saveWorkspace({ ...definition, name });
      } catch (err) {
        toast.failure({ title: `Couldn't rename workspace`, reason: err });
      }
    },
    // A name another workspace has is refused in place (#8955), hidden ones too.
    validate: (id, name) => workspaceNameError(useAppStore.getState().workspaces, id, name),
    focusRow: (id) => nav.focusRow(filtered.findIndex((w) => w.id === id)),
  });
  // The user's order (#7906): drag, the move keys and the menu's Move up /
  // down, the same as in Connections. While searching, a move steps past the
  // shown neighbour, the same as in the other searchable lists.
  const allWorkspaces = useAppStore((s) => s.workspaces);
  // The workspace just saved from its editor shows the shared mark (#8029).
  const justSaved = useJustSavedRowOf("workspaces", (id) => workspaces.some((w) => w.id === id));
  const reorderWorkspaces = useAppStore((s) => s.reorderWorkspaces);
  const moves = useListMoves({
    visible: filtered,
    all: allWorkspaces,
    reorder: reorderWorkspaces,
    nameOf: workspaceName,
  });
  // The names beside each other, for the shared sibling-aware cut (#6461).
  const workspaceNames = useSiblingNames(filtered.map((w) => w.name));
  const nav = useFlatRovingNav<WorkspaceSummary, HTMLElement>(
    filtered,
    (workspace) => workspace.name,
    handleActivate,
    {
      onRename: (workspace) => renaming.start(workspace.id),
      onDelete: (workspace) => handleDelete(workspace.id),
      onMove: (workspace, delta) => moves.moveBy(workspace.id, delta),
    }
  );

  return (
    <div className="workspace-sidebar" data-testid="workspace-sidebar">
      <SidebarToolbar
        aria-label="Workspace actions"
        overflowLabel="More workspace actions"
        overflowTestId="workspace-toolbar-overflow"
        actions={[
          {
            id: "new",
            label: "New workspace",
            icon: <Plus size={ICON_SIZE.sm} />,
            onClick: handleNew,
            primary: true,
            ...(lockedReason ? { disabled: true, tooltip: lockedReason } : {}),
            testId: "workspace-new-btn",
          },
          // With an active workspace, saving offers both paths (#6523).
          ...(activeWorkspace
            ? [
                {
                  id: "update-active",
                  label: `Update ${quoteName(activeWorkspace.name)}`,
                  shortLabel: "Update",
                  icon: <MEANING_ICONS.updateSaved size={ICON_SIZE.sm} />,
                  onClick: () => void saveFlow.updateActive(),
                  // Nothing to update while the open tabs match it (#8956).
                  disabled: activeChange === "unchanged",
                  ...(activeChange === "unchanged"
                    ? { tooltip: t("workspace.update.matches") }
                    : {}),
                  testId: "workspace-update-active-btn",
                },
              ]
            : []),
          {
            id: "save-current",
            label: activeWorkspace ? "Save as new workspace" : "Save current layout",
            shortLabel: activeWorkspace ? "Save as new" : "Save current",
            icon: <Save size={ICON_SIZE.sm} />,
            // With an active workspace this saves a new one only: Update has
            // its own button, so the dialog never offers it (#9417).
            onClick: () => saveFlow.openSaveDialog(activeWorkspace ? "new" : "new-or-update"),
            // An empty layout saves a workspace with nothing to launch (#9152).
            disabled: !hasSavableTabs || lockedReason !== null,
            ...(lockedReason
              ? { tooltip: lockedReason }
              : hasSavableTabs
                ? {}
                : { tooltip: t("workspace.saveCurrent.empty") }),
            testId: "workspace-save-current-btn",
          },
        ]}
        // Import and export live on Settings ▸ Import & migration (#5195); the
        // "…" links there, the same as in Connections and Automations (#8178).
        menuEntries={withImportExportEntry([], {
          section: IMPORT_WORKSPACES_ANCHOR,
          testId: "workspace-import-export-btn",
        })}
      />
      <SidebarSearch
        things="workspaces"
        hasItems={workspaces.length > 0}
        value={query}
        onValueChange={setQuery}
        matchCount={countLabel}
        countTestId="workspace-search-count"
        nothingMatches={workspaces.length > 0 && filtered.length === 0}
        noResultsTestId="workspace-list-no-results"
        noResultsClearTestId="workspace-clear-search"
        data-testid="workspace-search"
        // Enter launches the top hit, the same as Enter on its row (#8576).
        onActivateTopHit={() => filtered[0] && handleActivate(filtered[0])}
      />
      {workspaces.length === 0 ? (
        <WorkspacesEmptyState
          hasSavableTabs={hasSavableTabs}
          onNew={handleNew}
          onSaveCurrent={saveFlow.openSaveDialog}
        />
      ) : filtered.length === 0 ? null : (
        // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys
        <div
          className="workspace-sidebar__list"
          data-testid="workspace-list"
          role="tree"
          aria-label="Workspaces"
          onKeyDown={nav.onKeyDown}
        >
          <ReorderList
            type={WORKSPACE_REORDER_TYPE}
            items={allWorkspaces}
            onReorder={moves.onReorder}
            nameOf={(id) => allWorkspaces.find((w) => w.id === id)?.name ?? id}
          >
            {filtered.map((workspace, index) => {
              return (
                <WorkspaceListItem
                  key={workspace.id}
                  workspace={workspace}
                  onLaunch={handleLaunch}
                  onShowTabs={handleShowTabs}
                  onRevert={handleRevert}
                  onOpenInNewWindow={handleOpenInNewWindow}
                  onEdit={handleEdit}
                  onRename={renaming.start}
                  rename={renaming.fieldFor(workspace.id, workspace.name)}
                  onDuplicate={handleDuplicate}
                  onDelete={handleDelete}
                  launchingName={launchingName}
                  launching={workspace.id === launchingWorkspaceId}
                  opensNothing={opensNothing[workspace.id] ?? null}
                  active={workspace.id === activeWorkspace?.id}
                  changed={workspace.id === activeWorkspace?.id && activeChange === "changed"}
                  revertable={activeChange !== "unchanged"}
                  justSaved={workspace.id === justSaved?.id}
                  heldImports={heldImports[workspace.id] ?? 0}
                  rowProps={nav.getRowProps(index)}
                  siblingNames={workspaceNames}
                  onMove={moves.moveBy}
                  canMove={moves.canMoveBy}
                  searchHit={hitOf(workspace)}
                />
              );
            })}
          </ReorderList>
        </div>
      )}
      {saveFlow.dialogs}
      {workspaceDelete.dialog}
    </div>
  );
}
