import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { ITEM_DESCRIPTION_MAX_LENGTH, normalizeItemDescription } from "@/utils/itemDescription";
import { Pencil, Plus, X } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useEditorSave } from "@/hooks/useEditorSave";
import { saveShortcutTooltip, useSaveShortcut } from "@/hooks/useSaveShortcut";
import { EDITOR_SAVE_UNAVAILABLE, SAVE_NEEDS_FIELDS } from "@/utils/editorSave";
import { useLayoutRenderTree } from "@/store/layoutSelectors";
import { WorkspaceEditorMeta } from "@/types/terminal";
import {
  WorkspaceDefinition,
  WorkspaceLayoutNode,
  WorkspaceSettings,
  WorkspaceTabGroupDef,
  WorkspaceWindowDef,
} from "@/types/workspace";
import { loadWorkspace } from "@/services/workspaceApi";
import { getWorkspaceLeaves, countWorkspaceTabs } from "@/utils/workspaceLayout";
import {
  Button,
  ConfirmDialog,
  Input,
  Field,
  InlineStatus,
  Tooltip,
  UnsavedChangesDialog,
  toast,
} from "@/components/ui";
import { showUndoToast } from "@/utils/undoableDelete";
import { frontendLog } from "@/utils/frontendLog";
import { confirmWorkspaceSaved } from "@/components/WorkspaceSidebar/workspaceSaveConfirm";
import { LayoutDesigner } from "./LayoutDesigner";
import { WorkspaceSettingsSection } from "./WorkspaceSettingsSection";
import { ImportedItemsSection } from "./ImportedItemsSection";
import { WorkspaceCarriedDraftNotice, WorkspaceLoadFailure } from "./WorkspaceLoadFailure";
import { holdUnloadedWorkspace, UNLOADED_WORKSPACE_SAVE_REFUSED } from "@/store/unloadedWorkspaces";
import { ServiceEditorShell } from "@/components/ServiceEditor/ServiceEditorShell";
import { normalizeWorkspaceSettings } from "@/services/workspaceSettings";
import { newId } from "@/services/transport/ids";
import { useConnectionIdChanges } from "@/hooks/useFollowConnectionIdChanges";
import { useCarriedFormDraft, useFormDraftProvider } from "@/hooks/useFormDraftHandoff";
import { prepareDraftSecrets } from "@/utils/formDraftSecrets";
import { remapWorkspaceTabGroups } from "@/utils/connectionIdChanges";
import "./WorkspaceEditor.css";
import { isImeComposing } from "@/utils/imeComposition";
import { errorMessage } from "@/utils/errorMessage";
import { draftKey } from "@/utils/draftKey";
import { findLeafByTab } from "@/utils/panelTree";
import { rovingTabIndexFromKey, focusRovingTab } from "@/utils/rovingTablist";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { leaveUnsavedDialog, unsavedSaveBlocked } from "@/components/ui/unsavedSaveBlocked";
import { t } from "@/i18n/catalog";
import { StillNeededMessage } from "@/components/ui/StillNeededMessage";
import { useRefusedSave } from "@/components/ui/useRefusedSave";
import { workspaceNameError } from "@/utils/workspaceName";
interface WorkspaceEditorProps {
  tabId: string;
  meta: WorkspaceEditorMeta;
  isVisible: boolean;
}

const DEFAULT_LAYOUT: WorkspaceLayoutNode = {
  type: "leaf",
  tabs: [],
};

const DEFAULT_GROUP_NAME = "Main";

/** Inline error on Name when Save finds it empty (#6679). */
const NAME_REQUIRED = "Enter a name for the workspace.";

/**
 * Where a saved workspace's load stands: `loaded` once its definition is in
 * the editor (a new workspace starts `loaded`), `failed` with the reason when
 * it could not be read (#8958).
 */
type WorkspaceLoadState =
  | { kind: "loading" }
  | { kind: "loaded" }
  | { kind: "failed"; reason: string };

/** The editable part of a workspace draft, compared to its baseline for dirtiness. */
function workspaceDraftKey(
  name: string,
  description: string,
  tabGroupDefs: WorkspaceTabGroupDef[],
  settings: WorkspaceSettings
): string {
  return draftKey({ name, description, tabGroupDefs, settings });
}

/**
 * A workspace editor's unsaved values as "Move tabs" carries them to another
 * window (#4500). Secret-named strings (an inline connection's password) are
 * always empty here.
 */
interface WorkspaceEditorDraft {
  name: string;
  description: string;
  tabGroupDefs: WorkspaceTabGroupDef[];
  settings: WorkspaceSettings;
  activeGroupIndex: number;
}

export function WorkspaceEditor({ tabId, meta, isVisible }: WorkspaceEditorProps) {
  const saveWorkspace = useAppStore((s) => s.saveWorkspaceToBackend);
  const closeTab = useAppStore((s) => s.closeTab);
  const setEditorDirty = useAppStore((s) => s.setEditorDirty);
  const pendingCloseRequest = useAppStore((s) => s.pendingCloseRequest);
  const setPendingCloseRequest = useAppStore((s) => s.setPendingCloseRequest);
  const rootPanel = useLayoutRenderTree();

  // Unsaved values carried in from another window by "Move tabs" (#4500). A new
  // workspace starts from them; a saved one takes them in place of the loaded
  // values, while the baseline stays the saved workspace, so the editor is dirty.
  const carriedDraft = useCarriedFormDraft<WorkspaceEditorDraft>(tabId, "workspace-editor");
  const [name, setName] = useState(carriedDraft?.name ?? "");
  const [description, setDescription] = useState(carriedDraft?.description ?? "");
  const [tabGroupDefs, setTabGroupDefs] = useState<WorkspaceTabGroupDef[]>(
    carriedDraft?.tabGroupDefs ?? [{ name: DEFAULT_GROUP_NAME, layout: DEFAULT_LAYOUT }]
  );
  const [activeGroupIndex, setActiveGroupIndex] = useState(carriedDraft?.activeGroupIndex ?? 0);
  const [loadState, setLoadState] = useState<WorkspaceLoadState>(() =>
    meta.workspaceId ? { kind: "loading" } : { kind: "loaded" }
  );
  const loading = loadState.kind === "loading";
  // A saved workspace whose definition is not in the editor (still loading, or
  // the load failed): Save must never write a draft over it (#8958).
  const unloadedExisting = !!meta.workspaceId && loadState.kind !== "loaded";
  // Bumped by Retry to read the saved workspace again.
  const [loadNonce, setLoadNonce] = useState(0);
  // Save on a carried draft over an unloaded workspace asks first (#8958).
  const [confirmReplaceOpen, setConfirmReplaceOpen] = useState(false);
  const savedName = useAppStore((s) =>
    meta.workspaceId ? s.workspaces.find((w) => w.id === meta.workspaceId)?.name : undefined
  );
  const [renamingGroupIndex, setRenamingGroupIndex] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [settings, setSettings] = useState<WorkspaceSettings>(carriedDraft?.settings ?? {});
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  // A name another workspace has (#8955): shown on the field at once and
  // blocks Save, as a connection's duplicate name does.
  const allWorkspaces = useAppStore((s) => s.workspaces);
  const nameTaken = workspaceNameError(allWorkspaces, meta.workspaceId ?? null, name);
  const nameInputRef = useRef<HTMLInputElement>(null);
  // Carried through unchanged so editing a multi-window workspace keeps its windows.
  const [windows, setWindows] = useState<WorkspaceWindowDef[] | undefined>(undefined);
  // The tab groups the editor was opened with (a new workspace's defaults, or
  // the loaded ones), kept as data rather than a key so a connection rename can
  // be followed in the baseline too (#4413).
  const [baselineGroups, setBaselineGroups] = useState<WorkspaceTabGroupDef[]>(() => [
    { name: DEFAULT_GROUP_NAME, layout: DEFAULT_LAYOUT },
  ]);
  // A saved connection renamed while the editor is open: re-point the draft's
  // tab refs, or saving would write the old id back over the backend's follow (#3603).
  // The remap is not a user edit, so the baseline follows it as well: an
  // unedited editor stays clean, and undoing an edit is clean again (#4413).
  useConnectionIdChanges((remap) => {
    setTabGroupDefs((prev) => remapWorkspaceTabGroups(prev, remap));
    setBaselineGroups((prev) => remapWorkspaceTabGroups(prev, remap));
  });
  // The rest of the values the editor was opened with: the draft differing from
  // the baseline marks the tab dirty.
  const [baselineFields, setBaselineFields] = useState<{
    name: string;
    description: string;
    settings: WorkspaceSettings;
  }>({ name: "", description: "", settings: {} });
  const baselineKey = useMemo(
    () =>
      workspaceDraftKey(
        baselineFields.name,
        baselineFields.description,
        baselineGroups,
        baselineFields.settings
      ),
    [baselineFields, baselineGroups]
  );

  useEffect(() => {
    const workspaceId = meta.workspaceId;
    if (!workspaceId) return;
    let cancelled = false;
    setLoadState({ kind: "loading" });
    loadWorkspace(workspaceId)
      .then((ws) => {
        if (cancelled) return;
        const groups =
          ws.tabGroups.length > 0
            ? ws.tabGroups
            : [{ name: DEFAULT_GROUP_NAME, layout: DEFAULT_LAYOUT }];
        // A carried draft's values (and any edits made on it since) stay: the
        // draft fields started from it, so only the baseline comes from disk.
        if (!carriedDraft) {
          setName(ws.name);
          setDescription(ws.description ?? "");
          setSettings(ws.settings ?? {});
          setTabGroupDefs(groups);
          setActiveGroupIndex(0);
        }
        setWindows(ws.windows);
        setBaselineGroups(groups);
        setBaselineFields({
          name: ws.name,
          description: ws.description ?? "",
          settings: ws.settings ?? {},
        });
        setLoadState({ kind: "loaded" });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // A failed load is a failure state, never a fresh draft under the
        // stored id that Save would write over the real workspace (#8958).
        const reason = errorMessage(err);
        frontendLog("workspace_editor", `Failed to load workspace ${workspaceId}: ${reason}`);
        setLoadState({ kind: "failed", reason });
      });
    return () => {
      cancelled = true;
    };
    // `carriedDraft` is fixed at mount, so it never re-triggers the load.
  }, [meta.workspaceId, carriedDraft, loadNonce]);

  // Tell the store this workspace is not loaded here, so any save of it from
  // this editor is refused below the UI as well (#8958).
  useEffect(() => {
    if (!unloadedExisting || !meta.workspaceId) return;
    return holdUnloadedWorkspace(meta.workspaceId);
  }, [unloadedExisting, meta.workspaceId]);

  const retryLoad = useCallback(() => setLoadNonce((n) => n + 1), []);

  const updateActiveGroupLayout = useCallback(
    (layout: WorkspaceLayoutNode) => {
      setTabGroupDefs((prev) =>
        prev.map((g, i) => (i === activeGroupIndex ? { ...g, layout } : g))
      );
    },
    [activeGroupIndex]
  );

  const handleAddGroup = useCallback(() => {
    const newGroup: WorkspaceTabGroupDef = {
      name: `Group ${tabGroupDefs.length + 1}`,
      layout: DEFAULT_LAYOUT,
    };
    setTabGroupDefs((prev) => [...prev, newGroup]);
    setActiveGroupIndex(tabGroupDefs.length);
  }, [tabGroupDefs.length]);

  // The latest groups, for an Undo that runs after later edits (#6679).
  const tabGroupDefsRef = useRef(tabGroupDefs);
  useEffect(() => {
    tabGroupDefsRef.current = tabGroupDefs;
  }, [tabGroupDefs]);
  // Undo toasts still offered for removed groups: withdrawn when the editor closes.
  const groupUndoToastsRef = useRef(new Set<string | number>());
  useEffect(() => {
    const offers = groupUndoToastsRef.current;
    return () => offers.forEach((id) => toast.dismiss(id));
  }, []);

  const restoreGroup = useCallback((group: WorkspaceTabGroupDef, index: number) => {
    const current = tabGroupDefsRef.current;
    const at = Math.min(index, current.length);
    setTabGroupDefs([...current.slice(0, at), group, ...current.slice(at)]);
    setActiveGroupIndex(at);
  }, []);

  const handleCloseGroup = useCallback(
    (index: number) => {
      if (tabGroupDefs.length <= 1) return;
      const removed = tabGroupDefs[index];
      const newDefs = tabGroupDefs.filter((_, i) => i !== index);
      setTabGroupDefs(newDefs);
      setActiveGroupIndex((prev) => {
        if (prev < index) return prev;
        if (prev === index) return Math.max(0, index - 1);
        return prev - 1;
      });
      // An empty group goes at once; one holding tabs can be brought back
      // without Cancel throwing away every other edit (#6679).
      if (!removed || countWorkspaceTabs(removed.layout) === 0) return;
      const toastId = showUndoToast(`Removed group \u201c${removed.name}\u201d`, {
        testId: "workspace-group-removed-toast",
        onUndo: () => {
          groupUndoToastsRef.current.delete(toastId);
          restoreGroup(removed, index);
        },
      });
      groupUndoToastsRef.current.add(toastId);
    },
    [tabGroupDefs, restoreGroup]
  );

  const startRename = useCallback((index: number, currentName: string) => {
    setRenamingGroupIndex(index);
    setRenameValue(currentName);
  }, []);

  // Group tab buttons, so focus can return to a tab after its inline rename
  // input unmounts (the input replaces the tab while editing) or after a
  // keyboard Delete removes the focused tab (#4349).
  const groupTabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const refocusGroupIndexRef = useRef<number | null>(null);
  const endRename = useCallback((index: number) => {
    refocusGroupIndexRef.current = index;
    setRenamingGroupIndex(null);
  }, []);
  const groupCount = tabGroupDefs.length;
  useEffect(() => {
    if (renamingGroupIndex !== null || refocusGroupIndexRef.current === null) return;
    groupTabRefs.current[refocusGroupIndexRef.current]?.focus();
    refocusGroupIndexRef.current = null;
  }, [renamingGroupIndex, groupCount]);

  const commitRename = useCallback(
    (index: number) => {
      const trimmed = renameValue.trim();
      if (trimmed) {
        setTabGroupDefs((prev) => prev.map((g, i) => (i === index ? { ...g, name: trimmed } : g)));
      }
      endRename(index);
    },
    [renameValue, endRename]
  );

  // A workspace needs a name: say so on the field rather than saving it as
  // "Untitled Workspace" (#6679). Returns true when the name is missing.
  const flagMissingName = useCallback(() => {
    if (name.trim()) return false;
    setNameError(NAME_REQUIRED);
    nameInputRef.current?.focus();
    return true;
  }, [name]);

  // Save needs a name no other workspace has (#8955). Like the connection
  // editor, Save stays focusable but aria-disabled, and a click says why.
  const canSave = name.trim() !== "" && !nameTaken;
  const refusedSave = useRefusedSave(canSave);
  const markSaveRefused = refusedSave.markRefused;
  /** A refused Save: say so in the footer and go to the name. */
  const refuseSave = useCallback(() => {
    markSaveRefused();
    if (!flagMissingName()) nameInputRef.current?.focus();
  }, [markSaveRefused, flagMissingName]);

  const handleSave = useCallback(
    async (options?: { replaceUnloaded?: boolean }) => {
      // Callers check the name first; a missing one never saves as "Untitled".
      if (flagMissingName()) throw new Error(NAME_REQUIRED);
      if (nameTaken) throw new Error(nameTaken);
      // A saved workspace that never loaded is not written from this draft
      // unless the user confirmed replacing it (#8958); the store refuses too.
      if (unloadedExisting && !options?.replaceUnloaded) {
        throw new Error(UNLOADED_WORKSPACE_SAVE_REFUSED);
      }
      // Throws a user-facing message on an invalid override; the async Button toasts it.
      const normalizedSettings = normalizeWorkspaceSettings(settings);
      const definition: WorkspaceDefinition = {
        id: meta.workspaceId ?? newId("ws"),
        name: name.trim(),
        description: normalizeItemDescription(description),
        tabGroups: tabGroupDefs,
        ...(windows ? { windows } : {}),
        ...(normalizedSettings ? { settings: normalizedSettings } : {}),
      };

      try {
        await (options?.replaceUnloaded
          ? saveWorkspace(definition, { replaceUnloaded: true })
          : saveWorkspace(definition));
        // The one workspace-save confirmation (#8953): its row's just-saved
        // mark (#8029), and a toast when the Workspaces list is not on screen.
        confirmWorkspaceSaved({
          id: definition.id,
          name: definition.name,
          tabCount: definition.tabGroups.reduce((n, g) => n + countWorkspaceTabs(g.layout), 0),
          skippedTabs: [],
        });
        const { findLeafByTab } = await import("@/utils/panelTree");
        const leaf = findLeafByTab(rootPanel, tabId);
        if (leaf) {
          closeTab(tabId, leaf.id);
        }
      } catch (err) {
        // Save failed — surface it via the async Button's error toast and stay open.
        frontendLog("workspace_editor", `Failed to save workspace: ${errorMessage(err)}`);
        throw err instanceof Error ? err : new Error("Failed to save workspace");
      }
    },
    [
      meta.workspaceId,
      unloadedExisting,
      name,
      description,
      tabGroupDefs,
      settings,
      windows,
      saveWorkspace,
      flagMissingName,
      nameTaken,
      closeTab,
      rootPanel,
      tabId,
    ]
  );

  // The bulk close dialogs save this editor as its own "Save and close" does
  // (#9148): the plain save, which closes the tab once written. Replacing a
  // workspace that never loaded asks first, so that one is left to the editor.
  useEditorSave(tabId, async () => {
    if (!canSave) return { saved: false, reason: SAVE_NEEDS_FIELDS };
    if (unloadedExisting) return { saved: false, reason: EDITOR_SAVE_UNAVAILABLE };
    await handleSave();
    return { saved: true };
  });

  // Save from the form: a carried draft over a workspace that never loaded
  // asks before it replaces the stored one (#8958).
  const requestSave = useCallback(() => {
    if (!canSave) {
      refuseSave();
      return undefined;
    }
    if (unloadedExisting) {
      setConfirmReplaceOpen(true);
      return undefined;
    }
    return handleSave();
  }, [canSave, refuseSave, unloadedExisting, handleSave]);

  // Cmd/Ctrl+S clicks Save from any field, as in every tab editor (#10061).
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const handleKeyDown = useSaveShortcut(useCallback(() => saveButtonRef.current?.click(), []));

  /**
   * Why Save cannot save, in the connection editor's words (#8955): a missing
   * name is "Still needed: a name" with its link, a taken one is said in full.
   */
  const renderSaveBlocker = (
    lead: string | undefined,
    onGoToField: () => void,
    testIdPrefix: string
  ) =>
    !name.trim() ? (
      <StillNeededMessage
        lead={lead}
        fields={[{ key: "name", label: t("server.editor.missing.name") }]}
        onGoToField={onGoToField}
        testIdPrefix={testIdPrefix}
      />
    ) : nameTaken ? (
      `Not saved: Name: ${nameTaken}`
    ) : null;

  // Report unsaved edits like ConnectionEditor does, so the tab-bar close guard
  // and every bulk close (panel, group, window) see this tab as dirty.
  // A draft carried in from another window is unsaved even before the saved
  // workspace has loaded to compare against (#4500).
  // A saved workspace that has not loaded (or failed to) has nothing of its
  // own to lose: only a carried draft is unsaved then (#8958).
  const isDirty = unloadedExisting
    ? carriedDraft !== null
    : workspaceDraftKey(name, description, tabGroupDefs, settings) !== baselineKey;
  useEffect(() => {
    setEditorDirty(tabId, isDirty);
  }, [tabId, isDirty, setEditorDirty]);

  // Hand the unsaved draft to "Move tabs" on window close (#4500), with any
  // secret-named string (an inline connection's password) cleared; kept only
  // within this window (#9250). The zoom overlay closing hands its draft back.
  useFormDraftProvider<WorkspaceEditorDraft>(
    tabId,
    ({ keepSecrets }) => {
      if (!isDirty) return null;
      // Still loading a moved-in workspace: its carried draft is the current one.
      const draft: WorkspaceEditorDraft =
        carriedDraft && loading
          ? carriedDraft
          : {
              name,
              description,
              tabGroupDefs,
              settings,
              activeGroupIndex,
            };
      const { values, cleared } = prepareDraftSecrets(draft, keepSecrets);
      return {
        kind: "workspace-editor",
        values: values as unknown as Record<string, unknown>,
        ...(cleared.length > 0 ? { clearedSecrets: cleared } : {}),
      };
    },
    {
      kind: "workspace-editor",
      apply: (values) => {
        setName(values.name);
        setDescription(values.description);
        setTabGroupDefs(values.tabGroupDefs);
        setSettings(values.settings);
        setActiveGroupIndex(values.activeGroupIndex);
      },
    }
  );

  const closeThisTab = useCallback(() => {
    const leaf = findLeafByTab(rootPanel, tabId);
    if (leaf) closeTab(tabId, leaf.id);
  }, [rootPanel, tabId, closeTab]);

  // Cancel shares the tab-bar close guard: with unsaved edits it
  // raises the unsaved-changes prompt via pendingCloseRequest; otherwise the
  // tab closes at once.
  const handleCancel = useCallback(() => {
    if (useAppStore.getState().editorDirtyTabs[tabId]) {
      const leaf = findLeafByTab(rootPanel, tabId);
      if (leaf) setPendingCloseRequest({ tabId, panelId: leaf.id });
      return;
    }
    closeThisTab();
  }, [rootPanel, tabId, setPendingCloseRequest, closeThisTab]);

  const stopAsking = () => setPendingCloseRequest(null);
  // Rendered on every branch, including while hidden: a tab-bar close request
  // can target this tab when it is not the visible one.
  const unsavedDialog = (
    <UnsavedChangesDialog
      open={pendingCloseRequest?.tabId === tabId}
      subject="workspace"
      name={name.trim() || undefined}
      onCancel={stopAsking}
      onJustClose={() => {
        stopAsking();
        closeThisTab();
      }}
      onSaveAndClose={async () => {
        // No name yet (#8893): leave the prompt and go to the name field, as
        // the connection editor does (#8886), instead of an error toast.
        if (!canSave) return leaveUnsavedDialog(stopAsking, refuseSave);
        // A carried draft over a workspace that never loaded: ask before
        // replacing the stored one (#8958).
        if (unloadedExisting) {
          stopAsking();
          setConfirmReplaceOpen(true);
          return;
        }
        // Save closes the tab on success; on failure it throws, the Button
        // toasts the error and the prompt stays up.
        await handleSave();
        stopAsking();
      }}
      saveBlocked={
        nameTaken
          ? renderSaveBlocker(undefined, refuseSave, "unsaved-changes-still-needed-")
          : unsavedSaveBlocked(
              name.trim() ? [] : [{ key: "name", label: t("server.editor.missing.name") }],
              () => leaveUnsavedDialog(stopAsking, flagMissingName)
            )
      }
    />
  );

  // Why Save cannot save, in the footer: while the name is missing, or once a
  // click was refused.
  const footerBlocker =
    refusedSave.refused || !name.trim()
      ? renderSaveBlocker(refusedSave.lead, refuseSave, "workspace-editor-still-needed-")
      : null;

  const replaceDialog = (
    <ConfirmDialog
      open={confirmReplaceOpen}
      variant="warn"
      title="Replace the saved workspace?"
      message="The saved workspace couldn't be loaded. Saving replaces it with these edits, and its saved window arrangement is dropped."
      confirmLabel="Replace"
      confirmVariant="danger"
      confirmOnEnter={false}
      onConfirm={async () => {
        await handleSave({ replaceUnloaded: true });
        setConfirmReplaceOpen(false);
      }}
      onCancel={() => setConfirmReplaceOpen(false)}
      testIdBase="workspace-replace-confirm"
    />
  );
  const dialogs = (
    <>
      {unsavedDialog}
      {replaceDialog}
    </>
  );

  if (!isVisible) return dialogs;

  if (loadState.kind === "failed" && !carriedDraft) {
    return (
      <>
        <WorkspaceLoadFailure
          name={savedName}
          reason={loadState.reason}
          onRetry={retryLoad}
          onClose={closeThisTab}
        />
        {dialogs}
      </>
    );
  }

  if (loading) {
    return (
      <div className="workspace-editor" data-testid="workspace-editor">
        <div className="workspace-editor__loading">Loading workspace…</div>
      </div>
    );
  }

  const activeGroup = tabGroupDefs[activeGroupIndex] ?? tabGroupDefs[0];
  // The strip shows even for one group, so "Main" can be renamed (#6679).
  const multiGroup = tabGroupDefs.length > 1;

  const totalLeaves = tabGroupDefs.reduce((sum, g) => sum + getWorkspaceLeaves(g.layout).length, 0);
  const totalTabs = tabGroupDefs.reduce((sum, g) => sum + countWorkspaceTabs(g.layout), 0);

  const infoLine = multiGroup
    ? `${tabGroupDefs.length} groups · ${totalLeaves} ${totalLeaves === 1 ? "panel" : "panels"} · ${totalTabs} ${totalTabs === 1 ? "tab" : "tabs"}`
    : `${totalLeaves} ${totalLeaves === 1 ? "panel" : "panels"}, ${totalTabs} ${totalTabs === 1 ? "tab" : "tabs"}`;

  return (
    // The editor shell the service editors use (#8544): only the fields scroll,
    // so Cancel and Save stay on screen in a small window.
    <>
      <ServiceEditorShell
        testId="workspace-editor"
        isVisible
        onKeyDown={handleKeyDown}
        title={meta.workspaceId ? "Edit workspace" : "New workspace"}
        // Why Save is refused once clicked; a missing name is said before (#8955).
        note={
          // An info line with its icon, as in every editor (#9713).
          footerBlocker === null ? null : (
            <InlineStatus
              kind="info"
              testId="workspace-editor-still-needed"
              message={footerBlocker}
            />
          )
        }
        actions={
          <>
            <Button variant="secondary" onClick={handleCancel} data-testid="workspace-cancel-btn">
              Cancel
            </Button>
            <Button
              ref={saveButtonRef}
              variant="primary"
              // A missing or taken name is shown on the field, not as an error toast.
              onClick={requestSave}
              aria-disabled={!canSave}
              data-invalid={!canSave || undefined}
              tooltip={saveShortcutTooltip("Save")}
              data-testid="workspace-save-btn"
            >
              Save
            </Button>
          </>
        }
      >
        {loadState.kind === "failed" && (
          <WorkspaceCarriedDraftNotice
            name={savedName}
            reason={loadState.reason}
            onRetry={retryLoad}
          />
        )}
        <Field
          label="Name"
          htmlFor="ws-name"
          required
          error={nameError ?? nameTaken ?? undefined}
          className="workspace-editor__field"
        >
          <Input
            id="ws-name"
            ref={nameInputRef}
            type="text"
            value={name}
            aria-required="true"
            onChange={(e) => {
              setName(e.target.value);
              if (nameError && e.target.value.trim()) setNameError(undefined);
            }}
            placeholder="Workspace name"
            data-testid="workspace-name-input"
          />
        </Field>

        <Field label="Description" htmlFor="ws-description" className="workspace-editor__field">
          <Input
            id="ws-description"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={ITEM_DESCRIPTION_MAX_LENGTH}
            placeholder="What this workspace is for"
            data-testid="workspace-description-input"
          />
        </Field>

        <div className="workspace-editor__layout-section">
          <div className="workspace-editor__layout-header">
            <span className="workspace-editor__label">Layout</span>
            <span className="workspace-editor__layout-info">{infoLine}</span>
          </div>

          <div
            className={`workspace-group-strip${multiGroup ? "" : " workspace-group-strip--single"}`}
            data-testid="workspace-group-strip"
          >
            {/* A roving tablist of group tabs (the TabBar pattern, #4349): only
                  the active group is a Tab stop, Arrow/Home/End move focus,
                  Enter/Space/click activate, F2 (or Enter on the active tab)
                  renames and Delete removes. */}
            {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tablist: focus lives on its tabs (WAI-ARIA APG), and this catches their keys */}
            <div
              className="workspace-group-strip__tabs"
              role="tablist"
              aria-label="Tab groups"
              aria-orientation="horizontal"
              onKeyDown={(e) => {
                const current = rovingTabIndexFromKey(e);
                if (current !== -1) focusRovingTab(e, current);
              }}
            >
              {tabGroupDefs.map((group, index) => (
                <div
                  key={index}
                  className={`workspace-group-chip${index === activeGroupIndex ? " workspace-group-chip--active" : ""}`}
                  // Not a control: the tab inside is (so the tablist owns only
                  // tabs). A click on the chip's padding activates it too.
                  role="presentation"
                  onClick={() => setActiveGroupIndex(index)}
                  data-testid={`workspace-group-chip-${index}`}
                >
                  {renamingGroupIndex === index ? (
                    <Input
                      inline
                      autoFocus
                      className="workspace-group-chip__rename-input"
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onBlur={() => commitRename(index)}
                      onKeyDown={(e) => {
                        if (isImeComposing(e)) return;
                        if (e.key === "Enter") commitRename(index);
                        if (e.key === "Escape") endRename(index);
                        e.stopPropagation();
                      }}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`Rename group ${group.name}`}
                      data-testid={`workspace-group-rename-input-${index}`}
                    />
                  ) : (
                    <button
                      type="button"
                      ref={(el) => {
                        groupTabRefs.current[index] = el;
                      }}
                      className="workspace-group-chip__name"
                      role="tab"
                      aria-selected={index === activeGroupIndex}
                      aria-keyshortcuts={multiGroup ? "F2 Delete" : "F2"}
                      tabIndex={index === activeGroupIndex ? 0 : -1}
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveGroupIndex(index);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setActiveGroupIndex(index);
                        startRename(index, group.name);
                      }}
                      onKeyDown={(e) => {
                        // Enter on an inactive tab falls through to the
                        // native click (activate); on the active tab it renames.
                        const renameKey =
                          e.key === "F2" || (e.key === "Enter" && index === activeGroupIndex);
                        if (renameKey) {
                          e.preventDefault();
                          setActiveGroupIndex(index);
                          startRename(index, group.name);
                        } else if (e.key === "Delete" && tabGroupDefs.length > 1) {
                          e.preventDefault();
                          // Keep focus in the tablist on the neighbouring tab.
                          refocusGroupIndexRef.current = Math.max(0, index - 1);
                          handleCloseGroup(index);
                        }
                      }}
                      data-testid={`workspace-group-tab-${index}`}
                    >
                      {group.name}
                    </button>
                  )}
                  {/* Mouse affordance only: keyboard users remove a group with
                        Delete on its tab, and a button inside the tablist is not
                        an allowed tablist child. */}
                  {multiGroup && (
                    <Tooltip content="Remove group" side="top">
                      <button
                        type="button"
                        className="workspace-group-chip__close"
                        tabIndex={-1}
                        aria-hidden="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCloseGroup(index);
                        }}
                        data-testid={`workspace-group-close-${index}`}
                      >
                        <X size={ICON_SIZE.xs} />
                      </button>
                    </Tooltip>
                  )}
                </div>
              ))}
            </div>
            <Tooltip content="Rename group" side="top">
              <button
                type="button"
                className="workspace-group-strip__add"
                onClick={() => startRename(activeGroupIndex, activeGroup.name)}
                aria-label="Rename group"
                aria-keyshortcuts="F2"
                data-testid="workspace-group-rename"
              >
                <Pencil size={ICON_SIZE.xs} />
              </button>
            </Tooltip>
            <Tooltip content="Add group" side="top">
              <button
                type="button"
                className="workspace-group-strip__add"
                onClick={handleAddGroup}
                aria-label="Add group"
                data-testid="workspace-group-add"
              >
                <Plus size={ICON_SIZE.xs} />
                {!multiGroup && "Add group"}
              </button>
            </Tooltip>
          </div>

          <LayoutDesigner layout={activeGroup.layout} onChange={updateActiveGroupLayout} />
        </div>

        <ImportedItemsSection
          tabGroupDefs={tabGroupDefs}
          reveal={
            meta.focusRequest?.field === "importedItems" ? meta.focusRequest.nonce : undefined
          }
        />

        <WorkspaceSettingsSection
          value={settings}
          onChange={setSettings}
          focusDefaultDirectory={
            meta.focusRequest?.field === "defaultWorkingDirectory"
              ? meta.focusRequest.nonce
              : undefined
          }
        />
      </ServiceEditorShell>
      {dialogs}
    </>
  );
}
