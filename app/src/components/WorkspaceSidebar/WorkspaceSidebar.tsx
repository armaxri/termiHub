import { useCallback, useState } from "react";
import { Plus, Save, RefreshCw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  activeTreeTabs,
  getAllTabsAcrossGroupTrees,
  useActiveTabGroupId,
  useLayoutTabGroups,
} from "@/store/layoutSelectors";
import { toast, ConfirmDialog, SidebarNoResults, SidebarSearch } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { getAllLeaves } from "@/utils/panelTree";
import { exportWorkspaces, importWorkspaces, loadWorkspace } from "@/services/workspaceApi";
import { formatUntrustedImportNotice } from "@/services/workspaceImportTrust";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useJustSavedRowOf } from "@/hooks/useJustSavedRow";
import { useJsonFileExport, useJsonFileImport } from "@/hooks/useJsonFile";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { hiddenWorkspaces } from "@/store/hiddenWhileDeleting";
import { itemId, useWithoutHidden } from "@/utils/undoableDelete";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { exportImportActions } from "@/components/Sidebar/ExportImportButtons";
import type { WorkspaceSummary } from "@/types/workspace";
import { WORKSPACE_REORDER_TYPE, WorkspaceListItem } from "./WorkspaceListItem";
import { useListMoves } from "@/hooks/useListReorder";
import { ReorderList } from "@/components/ui/ReorderList";
import { WorkspacesEmptyState } from "./WorkspacesEmptyState";
import { updateDropsTabs, useActiveWorkspaceSummary } from "./activeWorkspace";
import { SaveWorkspaceDialog, SaveWorkspaceScope } from "./SaveWorkspaceDialog";
import "./WorkspaceSidebar.css";
import { errorMessage } from "@/utils/errorMessage";

import { ICON_SIZE } from "@/components/ui/iconSize";

/** What an update of the active workspace captures and saves (#6558). */
interface UpdateEdits {
  scope: SaveWorkspaceScope;
  description?: string;
}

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
  const { query, setQuery, filtered } = useListFilter(workspaces, workspaceSearchFields);
  const deleteWorkspace = useAppStore((s) => s.deleteWorkspaceFromBackend);
  const duplicateWorkspace = useAppStore((s) => s.duplicateWorkspaceInBackend);
  const openWorkspaceEditorTab = useAppStore((s) => s.openWorkspaceEditorTab);
  const requestLaunchWorkspace = useAppStore((s) => s.requestLaunchWorkspace);
  const launchingWorkspaceId = useAppStore((s) => s.launchingWorkspaceId);
  const saveCurrentAsWorkspace = useAppStore((s) => s.saveCurrentAsWorkspace);
  const tabGroups = useLayoutTabGroups();
  // Whether there is a layout to save: offered first when empty (#6580).
  const hasOpenTabs = tabGroups.some((g) =>
    getAllLeaves(g.rootPanel).some((l) => l.tabs.length > 0)
  );
  const activeTabGroupId = useActiveTabGroupId();
  // The workspace the open tabs come from (#6523).
  const activeWorkspace = useActiveWorkspaceSummary();

  const [showSaveDialog, setShowSaveDialog] = useState(false);
  // The save that is waiting on an overwrite confirmation because its name
  // collides with an existing workspace. `id` is the existing
  // workspace's id, reused so overwriting is a true in-place update.
  const [pendingOverwrite, setPendingOverwrite] = useState<{
    id: string;
    name: string;
    scope: SaveWorkspaceScope;
    description?: string;
  } | null>(null);
  // The delete/export/import flows come from the shared sidebar hooks.
  const exportWorkspacesToFile = useJsonFileExport("workspaces");
  const importWorkspacesFromFile = useJsonFileImport("workspaces");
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

  // Persist the current layout as a workspace. `overwriteId` reuses an existing
  // workspace's id so the save is a true update rather than a duplicate.
  const persistWorkspace = useCallback(
    async (
      name: string,
      scope: SaveWorkspaceScope,
      description?: string,
      overwriteId?: string
    ): Promise<boolean> => {
      try {
        await saveCurrentAsWorkspace(name, scope, description, overwriteId);
        setPendingOverwrite(null);
        setShowSaveDialog(false);
        return true;
      } catch (err) {
        // Keep the dialog open so the user does not falsely believe the save
        // succeeded (disk full / permission / lock poisoned would otherwise
        // vanish silently).
        const message = errorMessage(err);
        frontendLog("workspace", `Failed to save workspace "${name}": ${message}`);
        toast.failure({ title: `Couldn't save workspace`, reason: message });
        return false;
      }
    },
    [saveCurrentAsWorkspace]
  );

  const handleSaveCurrent = useCallback(
    async (name: string, scope: SaveWorkspaceScope, description?: string) => {
      // Saving over an existing name used to silently create a second,
      // indistinguishable workspace. Detect the collision (trimmed,
      // case-insensitive — matching the connection editor's unique-name check)
      // and defer to an overwrite confirmation instead of writing straight away.
      const target = name.trim().toLowerCase();
      const existing = workspaces.find((ws) => ws.name.trim().toLowerCase() === target);
      if (existing) {
        setPendingOverwrite({ id: existing.id, name, scope, description });
        return;
      }
      await persistWorkspace(name, scope, description);
    },
    [workspaces, persistWorkspace]
  );

  // Save the open layout back into the active workspace (#6523), keeping its
  // id and name so no near-duplicate is created. From the save dialog the
  // Capture choice and the edited description come along (#6558); the toolbar
  // button captures every group and keeps the saved description.
  // The update waiting on confirmation because it would drop tabs, with how
  // many tabs are open now.
  const [pendingUpdate, setPendingUpdate] = useState<{
    workspace: WorkspaceSummary;
    openTabs: number;
    edits: UpdateEdits;
  } | null>(null);
  const updateActive = useCallback(
    async (workspace: WorkspaceSummary, edits: UpdateEdits) => {
      const saved = await persistWorkspace(
        workspace.name,
        edits.scope,
        edits.description,
        workspace.id
      );
      setPendingUpdate(null);
      // toast-policy: no-in-place-surface — the open tabs look the same after the update
      if (saved) toast.success(`Updated workspace "${workspace.name}"`);
    },
    [persistWorkspace]
  );
  const handleUpdateActive = useCallback(
    (edits?: UpdateEdits): void | Promise<void> => {
      if (!activeWorkspace) return;
      const resolved: UpdateEdits = edits ?? {
        scope: "all",
        description: activeWorkspace.description,
      };
      // Fewer tabs captured than the workspace holds: confirm before dropping
      // them. "Active group only" captures just that group's tabs.
      const openTabs =
        resolved.scope === "active"
          ? activeTreeTabs(useAppStore.getState()).length
          : getAllTabsAcrossGroupTrees().length;
      if (updateDropsTabs(activeWorkspace, openTabs)) {
        setPendingUpdate({ workspace: activeWorkspace, openTabs, edits: resolved });
        return;
      }
      return updateActive(activeWorkspace, resolved);
    },
    [activeWorkspace, updateActive]
  );

  const handleConfirmOverwrite = useCallback((): Promise<void> | undefined => {
    if (!pendingOverwrite) return undefined;
    const { id, name, scope, description } = pendingOverwrite;
    return persistWorkspace(name, scope, description, id).then(() => undefined);
  }, [pendingOverwrite, persistWorkspace]);

  const loadWorkspaces = useAppStore((s) => s.loadWorkspaces);

  // A cancelled file dialog is a silent no-op (no toast). Only a genuine failure
  // surfaces an error.
  //
  // A tab bound to a connection id that several connection files hold has no
  // portable name and is exported by id (#3625). Once the file is written, each
  // such warning is surfaced like an import warning so the user knows the
  // reference will not travel.
  const handleExport = useCallback(() => {
    let warnings: string[] = [];
    void exportWorkspacesToFile({
      defaultPath: "termihub-workspaces.json",
      content: async () => {
        const result = await exportWorkspaces();
        warnings = result.warnings;
        return result.json;
      },
      successMessage: "Exported workspaces",
      onWritten: () => {
        // The outcome is the title, the backend's warning the detail (#7012).
        for (const warning of warnings) {
          toast.error("Exported workspace needs attention", { description: warning });
        }
      },
    });
  }, [exportWorkspacesToFile]);

  // A cancelled file dialog is a silent no-op. A parse failure or duplicate-skip
  // must be reported so the user can tell if 0, some, or all workspaces imported.
  //
  // Dangling connection references (a tab pointing at a connection that no longer
  // exists) are non-fatal: the workspace still imports and the tab is kept, but
  // the user must learn it will not connect until the connection is restored.
  // Surface each such warning as a persistent error toast alongside the success
  // count so the partial breakage is never silent (#3013).
  //
  // Security surfacing (#4434): tabs that carry a command or an inline
  // connection config are held until confirmed on this machine. Name each one
  // with its real command and connection in a persistent notice so nothing an
  // imported file wants to run is ever silently trusted.
  const handleImport = useCallback(() => {
    void importWorkspacesFromFile(async (json) => {
      const { importedCount, warnings, untrustedTabs } = await importWorkspaces(json);
      await loadWorkspaces();
      const summary = `Imported ${importedCount} workspace${importedCount === 1 ? "" : "s"}`;
      const untrusted = formatUntrustedImportNotice(untrustedTabs);
      // The imported rows show in the list (#5859); only the trust notice needs a toast.
      if (untrusted) {
        // toast-policy: explains-outcome — the rows do not show which tabs need confirming
        toast.info(summary, { description: untrusted, duration: Infinity });
      }
      for (const warning of warnings) {
        toast.error("Imported workspace needs attention", { description: warning });
      }
    });
  }, [loadWorkspaces, importWorkspacesFromFile]);

  const activeGroup = tabGroups.find((g) => g.id === activeTabGroupId);
  const activeGroupName = activeGroup?.name ?? "Main";

  // Roving-tabindex keyboard navigation over the flat workspace list, matching
  // the Connections tree's arrow-key + Enter model. Enter launches the focused
  // workspace (the same action as double-click), unless a launch is in flight.
  const handleActivate = useCallback(
    (workspace: WorkspaceSummary) => {
      if (launchingWorkspaceId === null) handleLaunch(workspace.id);
    },
    [launchingWorkspaceId, handleLaunch]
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
            testId: "workspace-new-btn",
          },
          // With an active workspace, saving offers both paths (#6523).
          ...(activeWorkspace
            ? [
                {
                  id: "update-active",
                  label: `Update "${activeWorkspace.name}"`,
                  shortLabel: "Update",
                  icon: <RefreshCw size={ICON_SIZE.sm} />,
                  onClick: () => void handleUpdateActive(),
                  testId: "workspace-update-active-btn",
                },
              ]
            : []),
          {
            id: "save-current",
            label: activeWorkspace ? "Save as new workspace" : "Save current layout",
            shortLabel: activeWorkspace ? "Save as new" : "Save current",
            icon: <Save size={ICON_SIZE.sm} />,
            onClick: () => setShowSaveDialog(true),
            testId: "workspace-save-current-btn",
          },
          ...exportImportActions({
            onExport: handleExport,
            onImport: handleImport,
            exportLabel: "Export workspaces",
            importLabel: "Import workspaces",
            exportTestId: "workspace-export-btn",
            importTestId: "workspace-import-btn",
          }),
        ]}
      />
      <SidebarSearch
        things="workspaces"
        hasItems={workspaces.length > 0}
        value={query}
        onValueChange={setQuery}
        data-testid="workspace-search"
      />
      {workspaces.length === 0 ? (
        <WorkspacesEmptyState
          hasOpenTabs={hasOpenTabs}
          onNew={handleNew}
          onSaveCurrent={() => setShowSaveDialog(true)}
        />
      ) : filtered.length === 0 ? (
        <SidebarNoResults
          things="workspaces"
          query={query}
          onClear={() => setQuery("")}
          clearTestId="workspace-clear-search"
          data-testid="workspace-list-no-results"
        />
      ) : (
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
                  onEdit={handleEdit}
                  onRename={renaming.start}
                  rename={renaming.fieldFor(workspace.id, workspace.name)}
                  onDuplicate={handleDuplicate}
                  onDelete={handleDelete}
                  launchDisabled={launchingWorkspaceId !== null}
                  active={workspace.id === activeWorkspace?.id}
                  justSaved={workspace.id === justSaved?.id}
                  rowProps={nav.getRowProps(index)}
                  siblingNames={workspaceNames}
                  onMove={moves.moveBy}
                  canMove={moves.canMoveBy}
                />
              );
            })}
          </ReorderList>
        </div>
      )}
      {showSaveDialog && (
        <SaveWorkspaceDialog
          tabGroupCount={tabGroups.length}
          activeGroupName={activeGroupName}
          onSave={handleSaveCurrent}
          updateName={activeWorkspace?.name}
          updateDescription={activeWorkspace?.description}
          onUpdate={
            activeWorkspace
              ? (scope, description) => handleUpdateActive({ scope, description })
              : undefined
          }
          onCancel={() => setShowSaveDialog(false)}
        />
      )}
      <ConfirmDialog
        open={pendingUpdate !== null}
        variant="danger"
        title={pendingUpdate ? `Update "${pendingUpdate.workspace.name}"?` : "Update workspace?"}
        description="Replace the workspace's saved layout with the open tabs."
        message={
          pendingUpdate
            ? `"${pendingUpdate.workspace.name}" holds ${pendingUpdate.workspace.connectionCount} ` +
              `tabs, but only ${pendingUpdate.openTabs} ` +
              `${pendingUpdate.openTabs === 1 ? "is" : "are"} open. Updating removes the ` +
              `others from the workspace.`
            : ""
        }
        confirmLabel="Update"
        confirmVariant="danger"
        confirmErrorToast={false}
        testIdBase="confirm-update-workspace"
        data-testid="confirm-update-workspace-dialog"
        onConfirm={() =>
          pendingUpdate ? updateActive(pendingUpdate.workspace, pendingUpdate.edits) : undefined
        }
        onCancel={() => setPendingUpdate(null)}
      />
      <ConfirmDialog
        open={pendingOverwrite !== null}
        variant="danger"
        title="Overwrite workspace?"
        description="Replace the existing workspace's saved layout with the current one."
        message={
          pendingOverwrite
            ? `A workspace named "${pendingOverwrite.name}" already exists. Overwrite it with ` +
              `the current layout, or cancel to save under a different name.`
            : ""
        }
        confirmLabel="Overwrite"
        confirmVariant="danger"
        confirmErrorToast={false}
        testIdBase="confirm-overwrite-workspace"
        data-testid="confirm-overwrite-workspace-dialog"
        onConfirm={handleConfirmOverwrite}
        onCancel={() => setPendingOverwrite(null)}
      />
      {workspaceDelete.dialog}
    </div>
  );
}
