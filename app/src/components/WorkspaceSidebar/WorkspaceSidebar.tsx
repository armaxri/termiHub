import { useLockedStores } from "@/hooks/useLockedStores";
import { lockedCreateReason } from "@/utils/lockedStores";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import { FolderPlus, Plus, Save } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { useLayoutTabGroups } from "@/store/layoutSelectors";
import { toast, SidebarSearch } from "@/components/ui";
import { getAllLeaves } from "@/utils/panelTree";
import { isSavedInWorkspace } from "@/utils/workspaceTabKinds";
import { loadWorkspace } from "@/services/workspaceApi";
import { showOpenTabs } from "@/services/showOpenTabs";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useListSelection } from "@/hooks/useListSelection";
import { SelectionCountLine } from "@/components/Sidebar/SelectionCountLine";
import { bulkNamesList } from "@/components/Sidebar/connectionSelection";
import { deleteTitleMany } from "@/utils/deleteWording";
import { handleFolderTreeKey } from "@/hooks/folderTreeKeys";
import { useFolderRename } from "@/hooks/useFolderRename";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useJustSavedRowOf } from "@/hooks/useJustSavedRow";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { captureDeleteFocus } from "@/utils/deleteFocus";
import { hiddenWorkspaces } from "@/store/hiddenWhileDeleting";
import { itemId, useWithoutHidden } from "@/utils/undoableDelete";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { withImportExportEntry } from "@/components/Sidebar/ImportExportMenuEntry";
import { folderTreeMenuEntries } from "@/components/Sidebar/FolderTreeMenu";
import { FolderTreeRoot } from "@/components/Sidebar/FolderTreeRoot";
import { InlineFolderInput } from "@/components/Sidebar/InlineFolderInput";
import type { ToolbarMenuEntry } from "@/components/ui";
import { IMPORT_WORKSPACES_ANCHOR } from "@/components/Settings/settingsAnchors";
import type { WorkspaceSummary } from "@/types/workspace";
import { WorkspaceListItem } from "./WorkspaceListItem";
import { WorkspaceFolderNode } from "./WorkspaceFolderNode";
import {
  WORKSPACE_FOLDER_DRAG_TYPE,
  WORKSPACE_REORDER_TYPE,
  WORKSPACE_ROOT_DROP_ID,
  WORKSPACE_ROOT_DROP_TYPE,
  useWorkspaceTree,
  workspaceAncestorFolderIds,
  workspaceSearchFields,
  type WorkspaceTreeNode,
} from "./useWorkspaceTree";
import { useWorkspaceRowFacts } from "./useWorkspaceRowFacts";
import { reorderShortcutDelta } from "@/hooks/useListReorder";
import { itemCountsByFolder } from "@/utils/folderTree";
import { matchCountLabel, searchHit } from "@/utils/searchHighlight";
import { ReorderList } from "@/components/ui/ReorderList";
import { WorkspacesEmptyState } from "./WorkspacesEmptyState";
import { useActiveWorkspaceChanged, useActiveWorkspaceSummary } from "./activeWorkspace";
import { useSaveCurrentWorkspace } from "./useSaveCurrentWorkspace";
import "./WorkspaceSidebar.css";
import { quoteName } from "@/utils/joinWords";
import { workspaceNameError } from "@/utils/workspaceName";
import { t } from "@/i18n/catalog";

import { ICON_SIZE } from "@/components/ui/iconSize";

/** A tree row's name, for type-ahead. */
const nodeName = (node: WorkspaceTreeNode) => node.folder?.name ?? node.item?.name ?? "";

/** The id a row joins the multi-selection by (#9685); a folder joins none. */
const selectableId = (node: WorkspaceTreeNode) => (node.kind === "folder" ? null : node.id);

/**
 * The toolbar "…" of the Workspaces list (#9419): New folder, then Collapse /
 * Expand all and Sort, as in every foldered list. "Import or export…" ends it.
 */
function workspaceMoreMenu({
  hasFolders,
  lockedReason,
  onNewFolder,
  onSetAllExpanded,
  onSortByName,
}: {
  hasFolders: boolean;
  lockedReason: string | null;
  onNewFolder: () => void;
  onSetAllExpanded: (expanded: boolean) => void;
  onSortByName: () => void;
}): ToolbarMenuEntry[] {
  const treeEntries = folderTreeMenuEntries({
    testIdPrefix: "workspace-list",
    hasFolders,
    onCollapseAll: () => onSetAllExpanded(false),
    onExpandAll: () => onSetAllExpanded(true),
    onSortByName,
  });
  return withImportExportEntry(
    [
      {
        id: "new-folder",
        label: "New folder",
        icon: <FolderPlus size={ICON_SIZE.sm} />,
        onSelect: onNewFolder,
        disabledReason: lockedReason,
        // The name field opens once the menu has closed, or its focus return
        // would blur and so cancel it (#5323).
        afterClose: true,
        testId: "workspace-new-folder",
      },
      ...(treeEntries.length > 0
        ? [{ type: "separator", id: "new-folder-sep" } as const, ...treeEntries]
        : []),
    ],
    // Import and export live on Settings ▸ Import & migration (#5195); the
    // "…" links there, the same as in Connections and Automations (#8178).
    { section: IMPORT_WORKSPACES_ANCHOR, testId: "workspace-import-export-btn" }
  );
}

export function WorkspaceSidebar() {
  // A deleted workspace is hidden while its delete can be undone (#7909).
  const workspaces = useWithoutHidden(
    hiddenWorkspaces,
    useAppStore((s) => s.workspaces),
    itemId
  );
  // The list is a folder tree (#9419), the one Automations and Services have:
  // folders, the user's order within each, and the one sidebar search (#8161),
  // which shows matches inside their folders.
  const [query, setQuery] = useState("");
  const tree = useWorkspaceTree(workspaces, query);
  const { nodes, folders } = tree;
  const counts = useMemo(
    () => itemCountsByFolder(folders, tree.workspaces),
    [folders, tree.workspaces]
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
  // The multi-selection (#9685), the one Connections has: Shift/Ctrl/Cmd+click,
  // Shift+Arrow, Ctrl/Cmd+A, and the menu's bulk Move to folder and Delete.
  const listSelection = useListSelection(nodes, selectableId);
  const listRef = useRef<HTMLDivElement>(null);
  const { targetsFor, bulkCountOf } = listSelection;
  const clearSelection = listSelection.selection.clearSelection;
  // The delete flow comes from the shared sidebar hook.
  const workspaceDelete = useUndoableDelete<{ ids: string[] }>({
    entity: "workspace",
    describe: ({ ids }) => {
      const nameOf = (id: string) => workspaces.find((w) => w.id === id)?.name ?? id;
      if (ids.length === 1) return { name: nameOf(ids[0]) };
      // A bulk delete names what goes and always asks, as Connections' does.
      return {
        name: "",
        title: deleteTitleMany("workspace", ids.length),
        details: [`${bulkNamesList(ids.map(nameOf))}.`],
        alwaysAsk: true,
      };
    },
    removal: {
      hidden: hiddenWorkspaces,
      id: ({ ids }) => ids,
      // The store removes each from local state only once the backend resolved.
      commit: async ({ ids }) => {
        for (const id of ids) await deleteWorkspace(id);
      },
      toastTestId: "workspace-delete-undo-toast",
    },
    onDeleted: ({ ids }) => {
      if (ids.length > 1) clearSelection();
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
  // A row of a multi-selection deletes the whole selection, as in Connections.
  const handleDelete = useCallback(
    (workspaceId: string) => {
      const ids = targetsFor(workspaceId).filter((id) => workspaces.some((ws) => ws.id === id));
      // Focus goes on to the next row, and back after Undo (#9723).
      const focus = captureDeleteFocus(
        () => listRef.current,
        ids.map((id) => `workspace-item-${id}`)
      );
      if (ids.length > 0) requestDelete({ ids }, focus);
    },
    [workspaces, requestDelete, targetsFor]
  );

  // Roving-tabindex keyboard navigation over the flat workspace list, matching
  // the Connections tree's arrow-key + Enter model. Enter launches the focused
  // workspace (the same action as double-click); while a launch is in flight
  // the store refuses it with a toast that says so (#9276). On the active
  // workspace it shows its tabs, as its double-click (#9152).
  // On a folder, Enter opens or closes it (#9419).
  const activeWorkspaceId = activeWorkspace?.id;
  const toggleFolder = tree.toggle;
  const handleActivate = useCallback(
    (node: WorkspaceTreeNode) => {
      if (node.kind === "folder") toggleFolder(node.id);
      else if (node.id === activeWorkspaceId) handleShowTabs();
      else handleLaunch(node.id);
    },
    [activeWorkspaceId, handleLaunch, handleShowTabs, toggleFolder]
  );
  // A closed folder holding the active workspace carries the connection
  // tree's "contains the active" cue (#9419, #5706); its stored state is kept.
  const activeFolderIds = useMemo(
    () =>
      workspaceAncestorFolderIds(
        folders,
        tree.workspaces.find((w) => w.id === activeWorkspaceId)?.folderId
      ),
    [folders, tree.workspaces, activeWorkspaceId]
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
    focusRow: (id) => nav.focusRow(nodes.findIndex((n) => n.id === id)),
  });
  // Folders (#9419): created, renamed, moved and deleted as every list's are.
  const folderActions = useAppStore((s) => s.workspaceFolderActions);
  /** Where the new-folder input shows: `null` = the top level; `undefined` = nowhere. */
  const [creatingIn, setCreatingIn] = useState<string | null | undefined>(undefined);
  const folderRename = useFolderRename({
    folders,
    updateFolder: (folder) => folderActions.update(folder),
    getNodeIndex: (id) => nodes.findIndex((n) => n.id === id),
    focusRow: (index) => nav.focusRow(index),
  });
  const requestDeleteOfFolder = tree.requestFolderDelete;
  // Focus goes on to the next row, and back to the folder after Undo (#9734).
  const requestFolderDelete = useCallback(
    (id: string) =>
      requestDeleteOfFolder(
        id,
        captureDeleteFocus(() => listRef.current, [`workspace-folder-toggle-${id}`])
      ),
    [requestDeleteOfFolder]
  );
  // A row of a multi-selection moves the whole selection, as in Connections.
  const handleMoveToFolder = useCallback(
    (id: string, folderId: string | null) => {
      const ids = targetsFor(id);
      folderActions.moveItemsToFolder(ids, folderId);
      if (ids.length > 1) clearSelection();
    },
    [folderActions, targetsFor, clearSelection]
  );
  // The user's order (#7906): drag, the move keys and the menu's Move up /
  // down, among the rows of the workspace's folder, the same as in
  // Automations. While searching, a move steps past the shown neighbour.
  const allWorkspaces = useAppStore((s) => s.workspaces);
  // The workspace just saved from its editor shows the shared mark (#8029).
  const justSaved = useJustSavedRowOf("workspaces", (id) => workspaces.some((w) => w.id === id));
  const reorderWorkspaces = useAppStore((s) => s.reorderWorkspaces);
  // The names beside each other, for the shared sibling-aware cut (#6461).
  const workspaceNames = useSiblingNames(nodes.map(nodeName));
  const nav = useFlatRovingNav<WorkspaceTreeNode, HTMLElement>(nodes, nodeName, handleActivate, {
    onRename: (node) =>
      node.kind === "folder" ? folderRename.start(node.id) : renaming.start(node.id),
    onDelete: (node) =>
      node.kind === "folder" ? requestFolderDelete(node.id) : handleDelete(node.id),
    onMove: (node, delta) => tree.moveItem(node.id, delta),
    select: listSelection.select,
  });
  // A moved folder keeps focus by its id: its rows move with it (#9419).
  const refocusFolderRef = useRef<string | null>(null);
  useEffect(() => {
    const id = refocusFolderRef.current;
    if (id === null) return;
    const index = nodes.findIndex((n) => n.id === id);
    if (index < 0) return;
    refocusFolderRef.current = null;
    nav.focusRow(index);
  }, [nodes, nav]);
  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    // A row's open menu is portaled out of the list, but its key events reach
    // here through the React tree: Enter on "Delete…" must not run the row.
    if (!e.currentTarget.contains(target)) return;
    const onRow = target.getAttribute("role") === "treeitem";
    const index = Number(target.dataset?.rovingIndex);
    const node = onRow && Number.isInteger(index) ? nodes[index] : undefined;
    // The folder keys every foldered tree shares (#7907).
    if (node && handleFolderTreeKey(e, { nodes, index, toggleFolder, focusRow: nav.focusRow }))
      return;
    // A folder moves among its sibling folders, keeping focus by its id.
    const moveDelta = node?.kind === "folder" ? reorderShortcutDelta(e) : null;
    if (node && moveDelta !== null) {
      e.preventDefault();
      e.stopPropagation();
      refocusFolderRef.current = node.id;
      tree.folderMoves.moveBy(node.id, moveDelta);
      return;
    }
    nav.onKeyDown(e);
  };
  const hasRows = workspaces.length > 0 || folders.length > 0;
  const nothingMatches = hasRows && nodes.length === 0 && creatingIn === undefined;

  /** One row of the tree, with what shows below a folder (#9419). */
  const renderNode = (node: WorkspaceTreeNode, index: number) => {
    const level = node.depth + 1;
    if (node.kind === "folder") {
      return (
        <WorkspaceFolderNode
          key={node.id}
          node={node}
          count={counts.get(node.id) ?? 0}
          containsActive={activeFolderIds.has(node.id)}
          siblingNames={workspaceNames}
          filter={tree.filter}
          rowProps={{ ...nav.getItemProps(index), "aria-level": level }}
          rename={folderRename}
          moves={tree.folderMoves}
          creatingIn={creatingIn}
          setCreatingIn={setCreatingIn}
          onCreate={(name, parentId) => void folderActions.add(name, parentId)}
          onToggle={toggleFolder}
          onSortByName={(id) => folderActions.sortByName(id)}
          onDelete={requestFolderDelete}
          onSaveLayoutHere={saveFlow.openSaveDialogIn}
          saveOffReason={lockedReason ?? (hasSavableTabs ? null : t("workspace.saveCurrent.empty"))}
        />
      );
    }
    const workspace = node.item as WorkspaceSummary;
    return (
      <WorkspaceListItem
        key={workspace.id}
        workspace={workspace}
        depth={node.depth}
        onLaunch={handleLaunch}
        onShowTabs={handleShowTabs}
        onRevert={handleRevert}
        onOpenInNewWindow={handleOpenInNewWindow}
        onEdit={handleEdit}
        onRename={renaming.start}
        rename={renaming.fieldFor(workspace.id, workspace.name)}
        onDuplicate={handleDuplicate}
        onDelete={handleDelete}
        bulkCount={bulkCountOf(workspace.id)}
        launchingName={launchingName}
        launching={workspace.id === launchingWorkspaceId}
        opensNothing={opensNothing[workspace.id] ?? null}
        active={workspace.id === activeWorkspace?.id}
        changed={workspace.id === activeWorkspace?.id && activeChange === "changed"}
        revertable={activeChange !== "unchanged"}
        justSaved={workspace.id === justSaved?.id}
        heldImports={heldImports[workspace.id] ?? 0}
        rowProps={{ ...nav.getRowProps(index), "aria-level": level }}
        siblingNames={workspaceNames}
        onMove={tree.moveItem}
        canMove={tree.canMoveItem}
        folderTargets={tree.folderTargets}
        onMoveToFolder={handleMoveToFolder}
        searchHit={searchHit(workspaceSearchFields(workspace), query)}
      />
    );
  };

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
        menuEntries={workspaceMoreMenu({
          hasFolders: folders.length > 0,
          lockedReason,
          onNewFolder: () => {
            setQuery("");
            setCreatingIn(null);
          },
          onSetAllExpanded: (expanded) => {
            setQuery("");
            tree.setAllExpanded(expanded);
          },
          onSortByName: () => folderActions.sortByName(null),
        })}
      />
      <SidebarSearch
        things="workspaces"
        hasItems={hasRows}
        value={query}
        onValueChange={setQuery}
        matchCount={tree.filter ? matchCountLabel(tree.filter.matchCount) : null}
        countTestId="workspace-search-count"
        nothingMatches={nothingMatches}
        noResultsTestId="workspace-list-no-results"
        noResultsClearTestId="workspace-clear-search"
        data-testid="workspace-search"
        // Enter launches the top hit, the same as Enter on its row (#8576).
        onActivateTopHit={() => nodes[0] && handleActivate(nodes[0])}
      />
      {!hasRows && creatingIn === undefined ? (
        <WorkspacesEmptyState
          hasSavableTabs={hasSavableTabs}
          onNew={handleNew}
          onSaveCurrent={saveFlow.openSaveDialog}
        />
      ) : nothingMatches ? null : (
        <>
          {/* "3 selected · Clear" while workspaces are multi-selected (#9685). Always
              mounted, so a screen reader hears the count and the clear (#9722). */}
          <SelectionCountLine
            count={listSelection.count}
            onClear={clearSelection}
            noun="workspaces"
            testIdPrefix="workspace-selection"
          />
          {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys; a click on empty space clears the selection, as Escape on a row does (#9723) */}
          <div
            ref={listRef}
            className="workspace-sidebar__list"
            data-testid="workspace-list"
            role="tree"
            aria-label="Workspaces"
            aria-multiselectable="true"
            onKeyDown={handleListKeyDown}
            onClick={listSelection.selection.handleAreaClick}
          >
            <ReorderList
              type={WORKSPACE_REORDER_TYPE}
              items={allWorkspaces}
              onReorder={(move) => void reorderWorkspaces(move.oldIndex, move.newIndex)}
              onDrop={tree.onDrop}
              previewTypes={[WORKSPACE_FOLDER_DRAG_TYPE]}
              nameOf={(id) =>
                allWorkspaces.find((w) => w.id === id)?.name ??
                folders.find((f) => `folder-drag:${f.id}` === id)?.name ??
                id
              }
            >
              <FolderTreeRoot
                dropId={WORKSPACE_ROOT_DROP_ID}
                dropType={WORKSPACE_ROOT_DROP_TYPE}
                enabled={folders.length > 0}
                testId="workspace-tree-root"
              >
                {creatingIn === null && (
                  <InlineFolderInput
                    depth={0}
                    validate={(name) => folderRename.validateNew(null, name)}
                    onConfirm={(name) => {
                      setCreatingIn(undefined);
                      void folderActions.add(name, null);
                    }}
                    onCancel={() => setCreatingIn(undefined)}
                  />
                )}
                {nodes.map((node, index) => renderNode(node, index))}
              </FolderTreeRoot>
            </ReorderList>
          </div>
        </>
      )}
      {saveFlow.dialogs}
      {workspaceDelete.dialog}
      {tree.folderDeleteDialog}
    </div>
  );
}
