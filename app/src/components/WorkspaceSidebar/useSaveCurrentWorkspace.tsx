import { useCallback, useState, type ReactNode } from "react";
import { useAppStore } from "@/store/appStore";
import {
  activeTreeTabs,
  getAllTabsAcrossGroupTrees,
  useActiveTabGroupId,
  useLayoutTabGroups,
} from "@/store/layoutSelectors";
import { toast, ConfirmDialog } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { quoteName } from "@/utils/joinWords";
import { itemId, useWithoutHidden } from "@/utils/undoableDelete";
import { hiddenWorkspaces } from "@/store/hiddenWhileDeleting";
import type { WorkspaceDefinition, WorkspaceSummary } from "@/types/workspace";
import { loadWorkspace } from "@/services/workspaceApi";
import { savedTabCount, updateDropsTabs, useActiveWorkspaceSummary } from "./activeWorkspace";
import { confirmWorkspaceSaved, type WorkspaceSaveResult } from "./workspaceSaveConfirm";
import {
  SaveWorkspaceDialog,
  type SaveWorkspaceMode,
  type SaveWorkspaceScope,
} from "./SaveWorkspaceDialog";
import { findWorkspaceByName } from "@/utils/workspaceName";

/** What an update of the active workspace captures and saves (#6558). */
interface UpdateEdits {
  scope: SaveWorkspaceScope;
  description?: string;
}

/** Options of {@link useSaveCurrentWorkspace}. */
export interface SaveCurrentWorkspaceOptions {
  /** Called once the open layout was saved (as new, overwritten or updated). */
  onSaved?: () => void;
  /** Called when the save dialog is cancelled. */
  onCancel?: () => void;
}

/** What {@link useSaveCurrentWorkspace} hands its caller. */
export interface SaveCurrentWorkspaceFlow {
  /**
   * Open the save dialog. `"new"` saves a new workspace only (the toolbar's
   * "Save as new workspace", #9417); the default also offers Update.
   */
  openSaveDialog: (mode?: SaveWorkspaceMode) => void;
  /**
   * Open the save dialog for a new workspace inside `folderId` (a folder's
   * "Save current layout here", #9823). An overwrite keeps its own folder.
   */
  openSaveDialogIn: (folderId: string) => void;
  /**
   * Save the open layout back into the active workspace (#6523), confirming
   * first when it would drop tabs. Without `edits` it captures every group and
   * keeps the saved description.
   */
  updateActive: (edits?: UpdateEdits) => void | Promise<void>;
  /** The save dialog and its overwrite / update confirmations, to render. */
  dialogs: ReactNode;
}

/**
 * Undo an Update (#9417): store the workspace's previous definition again and
 * refresh the list. Through the store, so the active workspace's "changed"
 * state compares the open tabs with the restored layout.
 */
async function restoreWorkspace(previous: WorkspaceDefinition): Promise<void> {
  try {
    // The definition was read from storage just before the update, so it is
    // the stored workspace itself, never an unloaded editor draft.
    await useAppStore.getState().saveWorkspaceToBackend(previous, { replaceUnloaded: true });
  } catch (err) {
    toast.failure({ title: "Couldn't undo the workspace update", reason: err });
  }
}

/**
 * The one "save the open layout as a workspace" flow: the save dialog, the
 * overwrite confirmation for a taken name and the update confirmation that
 * drops tabs. The Workspaces sidebar and the launch confirm's "Save layout
 * first…" (#8542) both use it, so saving reads and behaves the same from both.
 */
export function useSaveCurrentWorkspace({
  onSaved,
  onCancel,
}: SaveCurrentWorkspaceOptions = {}): SaveCurrentWorkspaceFlow {
  const workspaces = useWithoutHidden(
    hiddenWorkspaces,
    useAppStore((s) => s.workspaces),
    itemId
  );
  const saveCurrentAsWorkspace = useAppStore((s) => s.saveCurrentAsWorkspace);
  const tabGroups = useLayoutTabGroups();
  const activeTabGroupId = useActiveTabGroupId();
  // The workspace the open tabs come from (#6523).
  const activeWorkspace = useActiveWorkspaceSummary();

  // The open save dialog's mode, or null while it is closed.
  const [saveDialogMode, setSaveDialogMode] = useState<SaveWorkspaceMode | null>(null);
  // The folder a new workspace goes into (its menu opened the dialog), or null.
  const [saveIntoFolder, setSaveIntoFolder] = useState<string | null>(null);
  // The save that is waiting on an overwrite confirmation because its name
  // collides with an existing workspace. `id` is the existing
  // workspace's id, reused so overwriting is a true in-place update.
  const [pendingOverwrite, setPendingOverwrite] = useState<{
    id: string;
    name: string;
    scope: SaveWorkspaceScope;
    description?: string;
  } | null>(null);
  // The update waiting on confirmation because it would drop tabs, with how
  // many of the open tabs it would save.
  const [pendingUpdate, setPendingUpdate] = useState<{
    workspace: WorkspaceSummary;
    openTabs: number;
    edits: UpdateEdits;
  } | null>(null);

  // Persist the current layout as a workspace. `overwriteId` reuses an existing
  // workspace's id so the save is a true update rather than a duplicate.
  const persistWorkspace = useCallback(
    async (
      name: string,
      scope: SaveWorkspaceScope,
      description?: string,
      overwriteId?: string,
      previous?: WorkspaceDefinition
    ): Promise<boolean> => {
      let saved: WorkspaceSaveResult;
      try {
        saved = await saveCurrentAsWorkspace(name, scope, description, overwriteId);
      } catch (err) {
        // Keep the dialog open so the user does not falsely believe the save
        // succeeded (disk full / permission / lock poisoned would otherwise
        // vanish silently).
        const message = errorMessage(err);
        frontendLog("workspace", `Failed to save workspace "${name}": ${message}`);
        toast.failure({ title: `Couldn't save workspace`, reason: message });
        return false;
      }
      setPendingOverwrite(null);
      setSaveDialogMode(null);
      setSaveIntoFolder(null);
      // A new workspace from a folder's menu goes into it; an overwrite or an
      // update stays where it is.
      if (saveIntoFolder && !overwriteId) {
        useAppStore.getState().workspaceFolderActions.moveItemsToFolder([saved.id], saveIntoFolder);
      }
      // Every save path confirms the same way (#8953); an Update offers Undo
      // of what it replaced (#9417).
      confirmWorkspaceSaved(
        saved,
        previous ? { onUndo: () => void restoreWorkspace(previous) } : undefined
      );
      onSaved?.();
      return true;
    },
    [saveCurrentAsWorkspace, onSaved, saveIntoFolder]
  );

  const handleSaveCurrent = useCallback(
    async (name: string, scope: SaveWorkspaceScope, description?: string) => {
      // Saving over an existing name used to silently create a second,
      // indistinguishable workspace. Detect the collision (trimmed,
      // case-insensitive — matching the connection editor's unique-name check)
      // and defer to an overwrite confirmation instead of writing straight away.
      // The one name rule (#8955): `workspaceName.ts`.
      const existing = findWorkspaceByName(workspaces, name);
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
  //
  // Update replaces the saved layout without asking (unless it drops tabs), so
  // it reads the saved definition first and its toast offers Undo (#9417).
  const commitUpdate = useCallback(
    async (workspace: WorkspaceSummary, edits: UpdateEdits) => {
      let previous: WorkspaceDefinition | undefined;
      try {
        previous = await loadWorkspace(workspace.id);
      } catch (err) {
        // Still update; there is just nothing to undo to.
        frontendLog(
          "workspace",
          `Couldn't read workspace "${workspace.name}" before updating it: ${errorMessage(err)}`
        );
      }
      await persistWorkspace(
        workspace.name,
        edits.scope,
        edits.description,
        workspace.id,
        previous
      );
      setPendingUpdate(null);
    },
    [persistWorkspace]
  );
  const updateActive = useCallback(
    (edits?: UpdateEdits): void | Promise<void> => {
      if (!activeWorkspace) return;
      const resolved: UpdateEdits = edits ?? {
        scope: "all",
        description: activeWorkspace.description,
      };
      // Fewer tabs captured than the workspace holds: confirm before dropping
      // them. "Active group only" captures just that group's tabs, and only
      // the tabs a workspace can hold count (#8953).
      const tabs =
        resolved.scope === "active"
          ? activeTreeTabs(useAppStore.getState())
          : getAllTabsAcrossGroupTrees();
      if (updateDropsTabs(activeWorkspace, tabs)) {
        setPendingUpdate({
          workspace: activeWorkspace,
          openTabs: savedTabCount(tabs),
          edits: resolved,
        });
        return;
      }
      return commitUpdate(activeWorkspace, resolved);
    },
    [activeWorkspace, commitUpdate]
  );

  const handleConfirmOverwrite = useCallback((): Promise<void> | undefined => {
    if (!pendingOverwrite) return undefined;
    const { id, name, scope, description } = pendingOverwrite;
    return persistWorkspace(name, scope, description, id).then(() => undefined);
  }, [pendingOverwrite, persistWorkspace]);

  // Anything but "new" (e.g. a click event passed straight through) opens the
  // combined dialog.
  const openSaveDialog = useCallback((mode?: SaveWorkspaceMode) => {
    setSaveIntoFolder(null);
    setSaveDialogMode(mode === "new" ? "new" : "new-or-update");
  }, []);
  const openSaveDialogIn = useCallback((folderId: string) => {
    setSaveIntoFolder(folderId);
    setSaveDialogMode("new");
  }, []);

  const activeGroup = tabGroups.find((g) => g.id === activeTabGroupId);
  const activeGroupName = activeGroup?.name ?? "Main";

  const dialogs = (
    <>
      {saveDialogMode !== null && (
        <SaveWorkspaceDialog
          mode={saveDialogMode}
          tabGroupCount={tabGroups.length}
          activeGroupName={activeGroupName}
          onSave={handleSaveCurrent}
          updateName={activeWorkspace?.name}
          updateDescription={activeWorkspace?.description}
          onUpdate={
            activeWorkspace
              ? (scope, description) => updateActive({ scope, description })
              : undefined
          }
          // The same rule as the Overwrite check on Save (#9802), so the
          // warning shows exactly when Save will ask to replace a workspace.
          nameTaken={(name) => findWorkspaceByName(workspaces, name) !== undefined}
          onCancel={() => {
            setSaveDialogMode(null);
            setSaveIntoFolder(null);
            onCancel?.();
          }}
        />
      )}
      <ConfirmDialog
        open={pendingUpdate !== null}
        variant="danger"
        title={
          pendingUpdate ? `Update ${quoteName(pendingUpdate.workspace.name)}?` : "Update workspace?"
        }
        description="Replace the workspace's saved layout with the open tabs."
        message={
          pendingUpdate
            ? `${quoteName(pendingUpdate.workspace.name)} holds ${pendingUpdate.workspace.connectionCount} ` +
              `tabs, but only ${pendingUpdate.openTabs} of the open tabs ` +
              `${pendingUpdate.openTabs === 1 ? "is" : "are"} saved in a workspace. Updating ` +
              `removes the others from the workspace.`
            : ""
        }
        confirmLabel="Update"
        confirmVariant="danger"
        confirmErrorToast={false}
        testIdBase="confirm-update-workspace"
        data-testid="confirm-update-workspace-dialog"
        onConfirm={() =>
          pendingUpdate ? commitUpdate(pendingUpdate.workspace, pendingUpdate.edits) : undefined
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
            ? `A workspace named ${quoteName(pendingOverwrite.name)} already exists. Overwrite it with ` +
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
    </>
  );

  return { openSaveDialog, openSaveDialogIn, updateActive, dialogs };
}
