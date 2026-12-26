import { StateCreator } from "zustand";

import { toast } from "@/components/ui";
import {
  loadConnections,
  persistConnection,
  removeConnection,
  moveConnectionToFile as apiMoveConnectionToFile,
  saveConnectionToFile as apiSaveConnectionToFile,
  persistFolder,
  persistFolderMove,
  removeFolder,
  reorderConnections as persistConnectionOrder,
  reloadExternalConnections as apiReloadExternalConnections,
} from "@/services/storage";
import { currentConnectionsView, persistWithOverlay } from "@/store/connectionsBridge";
import {
  moveConnection,
  moveFolder as moveFolderFold,
  orderConnections,
  removeConnection as removeConnectionFold,
  removeFolder as removeFolderFold,
  replaceConnection,
  setFolderExpanded,
  upsertConnection,
  upsertFolder,
} from "@/store/connectionsOverlay";
import { SavedConnection, ConnectionFolder, ConnectionIdChange } from "@/types/connection";
import { TabContent } from "@/types/terminal";
import { frontendLog } from "@/utils/frontendLog";
import { connectionBookmarkScope } from "@/utils/fileBookmarkScope";
import { remapPersistentSessions, remapTabContentConnectionIds } from "@/utils/connectionIdChanges";
import { useFileBookmarksStore } from "@/store/fileBookmarksStore";
import { readConfigBoolean, readConfigString } from "@/utils/connectionConfigFields";

import type { AppState } from "../appStore";
import { errorMessage } from "@/utils/errorMessage";
import { failureReasonLine } from "@/utils/failureList";
import { deferDelete, isDeleteUndone, showUndoToast } from "@/utils/undoableDelete";
import { duplicateConnections, type DuplicateTarget } from "./connectionDuplicate";
import { setFoldersExpandedPersisted, sortLevelByName } from "./connectionTreeTools";
import {
  currentFolderPlacement,
  folderMoveRefusal,
  type FolderPlacement,
} from "@/utils/folderMove";
import {
  folderPathLabel,
  importDestination,
  removeImportWithUndo,
  revealImport,
  showImportFailedToast,
  showImportResultToast,
  type RevealDeps,
  type SavedImport,
} from "./connectionImportResult";
import { quoteName } from "@/utils/joinWords";

/**
 * Connection-tree domain slice — a cut of the appStore god-module split,
 * following the file-browser (#2880), transfers (#2890)
 * and monitoring (#2902) slices.
 *
 * The saved-connection / folder tree is **region-authoritative** (#2401): it
 * lives only in the shared `connections` projection region, read via
 * `useProjectedConnections()` (components) or `currentConnectionsView()`
 * (store-side). `appStore` holds no connections/folders slice. The lifecycle
 * actions below are thin backend-command wrappers around `persistWithOverlay`
 * (#2831): the persist command is the single writer of the region — it writes
 * disk and folds the disk truth (persisted id, dedup rename, external overlay)
 * into the region in one backend step, success or failure — while a
 * client-local optimistic overlay gives instant feedback until the persist
 * settles. A rejected persist therefore leaves the region exactly equal to disk
 * with no compensating write.
 *
 * The referential-integrity sweep after a delete ({@link sweepDeletedConnectionRefs}
 * in the factory) reaches other domains — persistent sessions, open tabs, bookmarks —
 * purely through the composed `AppState` via `get()` / `set()`, so it stays local
 * to this slice without importing those domains directly.
 */
export interface ConnectionTreeSlice {
  reloadExternalConnections: () => Promise<void>;
  /** Reload connections from the backend using the versioned reload guard. */
  reloadConnectionsFromBackend: () => void;
  toggleFolder: (folderId: string) => void;
  /**
   * Expand or collapse many folders at once (#6842): Collapse all / Expand all
   * and Alt+click on a folder's subtree. Persists each folder that changes.
   */
  setFoldersExpanded: (folderIds: readonly string[], expanded: boolean) => void;
  /**
   * Sort the subfolders and connections directly in `parentId` (`null` = the
   * top level) by name (#6842): a one-shot, persisted reorder (natural order,
   * folders first) with an Undo toast that restores the old order in one step.
   */
  sortFolderByName: (parentId: string | null) => void;
  /**
   * Add a connection: optimistic overlay, then persist. Resolves with the id it
   * was stored under (the backend recomputes it from folder + name), or `null`
   * when the persist failed (already toasted). Callers may ignore the promise;
   * Save and connect awaits it to bind its tab to the saved connection (#5257).
   */
  addConnection: (connection: SavedConnection) => Promise<string | null>;
  /**
   * Persist imported connections, then raise the import result (#6812): how
   * many landed in which folder, with "Show" and "Undo". `createdFolders` are
   * the folders this import created (parents first), which Undo removes too.
   */
  bulkAddConnections: (connections: SavedConnection[], createdFolders?: ConnectionFolder[]) => void;
  /**
   * Undo an import (#6812): remove exactly these connections (with their
   * stored credentials) and these new folders, behind a 10 s Undo toast like
   * {@link deleteConnectionsWithUndo}.
   */
  removeImportWithUndo: (connectionIds: readonly string[], folderIds: readonly string[]) => void;
  /**
   * Raise the result of an import the backend has already saved (#8700), with
   * the same toast, Show and Undo as {@link bulkAddConnections}. Reads the
   * saved tree once to find where the connections landed.
   */
  announceSavedImport: (saved: SavedImport) => Promise<void>;
  /**
   * Persist an imported folder tree (#4850): `folders` (parents first) are
   * saved one after another so each exists before its children and
   * connections, then `connections` go through {@link bulkAddConnections}.
   * Resolves once the folders are written; a folder failure is toasted and
   * stops the import before any connection is created.
   */
  importConnectionTree: (
    folders: ConnectionFolder[],
    connections: SavedConnection[]
  ) => Promise<void>;
  /**
   * Replace a connection: optimistic overlay, then persist. Resolves with the id
   * it is stored under now (a rename changes it), or `null` when the persist
   * failed (already toasted). See {@link addConnection}.
   */
  updateConnection: (connection: SavedConnection) => Promise<string | null>;
  deleteConnection: (connectionId: string) => void;
  bulkDeleteConnections: (connectionIds: string[]) => void;
  /**
   * Delete one or more saved connections with a 10 s Undo toast (#6837), the
   * connection counterpart of {@link deleteFolderWithUndo}. The rows disappear
   * at once, but nothing is written until the undo window ends: the backend
   * delete (which also removes the connection's stored credentials) and the
   * referential sweep of sessions, tabs and bookmarks run only on commit. Undo
   * therefore restores each connection's id, order, folder, credentials and
   * references exactly. A delete still pending when the app quits is committed
   * then (`flushPendingDeletes`), so no secret is orphaned. A commit that fails
   * drops its overlay and the row shows again from disk.
   */
  deleteConnectionsWithUndo: (connectionIds: readonly string[]) => void;
  addFolder: (folder: ConnectionFolder) => void;
  /**
   * Replace a folder's persisted fields (e.g. its icon colour / emoji, #5020).
   * Optimistic overlay, then persist; a rejected persist drops the overlay.
   */
  updateFolder: (folder: ConnectionFolder) => void;
  deleteFolder: (folderId: string) => void;
  /**
   * Delete a folder with a 10 s Undo toast (#5158). The folder disappears at
   * once (its children move up to its parent), but the delete is only
   * committed when the undo window ends — so Undo restores the folder, its
   * children's parent, their ids and credentials exactly, with nothing written.
   */
  deleteFolderWithUndo: (folderId: string) => void;
  /**
   * Move a folder under `parentId` (`null` = the top level) to `index` among
   * its new siblings (`null` = last) (#6839) — drag, menu and keyboard all
   * land here. A move into the folder itself, one of its subfolders or onto a
   * sibling's name is refused with a toast that says why. The folder moves at
   * once (optimistic); the backend recomputes the path ids of the folder and
   * everything under it, and credentials, tabs and references follow. An Undo
   * toast moves it back to where it was.
   */
  moveFolder: (folderId: string, parentId: string | null, index: number | null) => void;
  /**
   * Duplicate one connection (#6841): the copy appears right after it, with
   * its stored secrets. Resolves with the copy's persisted id, or `null` when
   * it failed (already toasted).
   */
  duplicateConnection: (connectionId: string) => Promise<string | null>;
  /**
   * Duplicate several connections in order (#6841) — bulk Duplicate, and
   * Paste with `target.folderId` set to the folder the copies go into.
   * Resolves with the persisted ids of the copies that were saved.
   */
  duplicateConnections: (
    connectionIds: readonly string[],
    target?: DuplicateTarget
  ) => Promise<string[]>;
  moveConnectionToFolder: (connectionId: string, folderId: string | null) => void;
  bulkMoveConnectionsToFolder: (connectionIds: string[], folderId: string | null) => void;
  /**
   * Reorder a saved connection among its siblings by moving the connection at
   * `oldIndex` to `newIndex` in the authoritative region connection list. Backs the
   * connection-tree intra-folder drag-reorder (#2594); the new order is persisted to
   * disk so it survives a reload.
   */
  reorderConnections: (oldIndex: number, newIndex: number) => void;
  moveConnectionToFile: (connectionId: string, targetSource: string | null) => Promise<void>;
  /**
   * Save an edit that also changes the connection's storage file (#3590): one
   * backend command writes the edited connection to `connection.sourceFile` and
   * removes it from `currentSource`, so it ends up there exactly once. Resolves
   * to the connection as persisted (its id may change), or `null` when the save
   * failed — the failure is toasted and the region reverted.
   */
  saveConnectionToFile: (
    connection: SavedConnection,
    currentSource: string | null
  ) => Promise<SavedConnection | null>;
  /**
   * Re-point open tabs at their connections' new ids after a rename or move
   * (#3579) — the frontend side of the backend `connection-ids-changed` event —
   * and re-read the workflow list, whose on-connect triggers the backend
   * re-pointed (#3596). See `app/src/utils/connectionIdChanges.ts` for which
   * references follow.
   */
  followConnectionIdChanges: (changes: readonly ConnectionIdChange[]) => void;
  /**
   * Point an open connection editor's target folder (`connectionEditorMeta.folderId`)
   * at a folder's new id after the folder was renamed, moved or deleted (#3622).
   * No-op for a tab that is not a connection editor.
   */
  retargetConnectionEditorFolder: (tabId: string, folderId: string | null) => void;
  /**
   * Turn an open new-connection editor into the editor of the connection it
   * just saved (#8888): its `connectionEditorMeta.connectionId` becomes the
   * saved id and the tab is titled "Edit: <name>". A prefill no longer applies.
   * No-op for a tab that is not a connection editor.
   */
  retargetConnectionEditor: (tabId: string, connectionId: string, name: string) => void;
}

/**
 * Strip an unsaved / non-persistable password from a connection before persisting:
 * a non-empty password with `savePassword` is left in place so the backend can
 * route it to the credential store; otherwise any password field is cleared so it
 * is never written to the plain config file.
 */
function stripPassword(connection: SavedConnection): SavedConnection {
  const cfg = connection.config.config;
  const password = readConfigString(connection.config, "password");
  const hasNonEmptyPassword = password !== undefined && password.length > 0;
  if (hasNonEmptyPassword && readConfigBoolean(connection.config, "savePassword")) {
    return connection; // Let backend route non-empty password to credential store
  }
  if (cfg.password !== undefined) {
    return {
      ...connection,
      config: {
        ...connection.config,
        config: { ...cfg, password: undefined },
      },
    };
  }
  return connection;
}

export const createConnectionTreeSlice: StateCreator<AppState, [], [], ConnectionTreeSlice> = (
  set,
  get
) => {
  /** What an import result's "Show" drives (#6812). */
  const revealDeps = (): RevealDeps => ({
    showConnectionsView: () => {
      if (get().sidebarNarrow) {
        // A narrow window shows the view in its drawer; the user's collapsed
        // state is left as it is (#8770).
        set({ sidebarView: "connections", sidebarDrawerOpen: true });
        get().updateLayoutConfig({ sidebarView: "connections" });
        return;
      }
      const layout = { sidebarView: "connections" as const, sidebarCollapsed: false };
      set(layout);
      get().updateLayoutConfig(layout);
    },
    toggleFolder: (id) => get().toggleFolder(id),
  });

  /**
   * Referential-integrity sweep after saved connections are deleted.
   *
   * `deleteConnection` / `bulkDeleteConnections` remove the entity from the
   * `connections` region and persist the deletion, but several pieces of state are
   * keyed off the connection id and were left dangling once it was gone: a live
   * persistent/background session (an orphan reconnect target + badge), open tabs
   * still pointing at the removed id, and SSH tunnels that reference it. This
   * sweeps each frontend-owned dependent so a delete leaves no quiet
   * inconsistency behind.
   *
   * **Ordering vs a failed persist.** The persistent-session teardown kills a
   * backend process and is not revertible, so the sweep must run only once the
   * delete is confirmed durable on disk — the callers invoke it from the persist
   * `.then()`, per id, as each id's own persist resolves. A persist that *rejects*
   * (the overlay dropped, the connection still shown from disk) therefore never
   * races an irreversible teardown of a session for a connection that stays.
   *
   * Per dependent:
   * - **persistentSessions** — tear the live session down via the normal
   *   {@link AppState.stopPersistentSession} path (kills the backend process), then
   *   drop the map entry so no orphan remains even if the backend `stopped` event
   *   is never delivered.
   * - **open tabs** — clear the now-dangling `connectionId` /
   *   `persistentConnectionId` from every tab's content (a content-only mutation,
   *   #2562). The tab keeps running from its own captured config snapshot; it just
   *   no longer points at a removed connection (the restore path already tolerates
   *   every referenced connection having been deleted).
   * - **tunnels** — not swept here: the backend cascade (#2850) stops a tunnel
   *   whose SSH connection was deleted and projects it as `missingConnection`
   *   through the `tunnels` region, so every client shows it the same way.
   * - **file-browser bookmarks** — the backend `delete_connection` already pruned
   *   the `connection:<id>` list (#3562); drop it from the UI cache too.
   */
  const sweepDeletedConnectionRefs = (deletedIds: readonly string[]): void => {
    const idSet = new Set(deletedIds);

    // 1. Persistent sessions — tear down live sessions, then drop their entries.
    const staleSessionIds = Object.keys(get().persistentSessions).filter((id) => idSet.has(id));
    for (const connectionId of staleSessionIds) {
      void get().stopPersistentSession(connectionId);
    }
    if (staleSessionIds.length > 0) {
      set((state) => {
        const remaining = { ...state.persistentSessions };
        for (const id of staleSessionIds) delete remaining[id];
        return { persistentSessions: remaining };
      });
    }

    // 2. Open tabs — clear the now-dangling connection references (content-only,
    // #2562), leaving each tab running from its own captured config snapshot.
    set((state) => {
      let changed = false;
      const nextContent: Record<string, TabContent> = { ...state.tabContent };
      for (const [tabId, content] of Object.entries(state.tabContent)) {
        const patch: Partial<TabContent> = {};
        if (content.connectionId != null && idSet.has(content.connectionId)) {
          patch.connectionId = undefined;
        }
        if (content.persistentConnectionId != null && idSet.has(content.persistentConnectionId)) {
          patch.persistentConnectionId = undefined;
        }
        if (Object.keys(patch).length > 0) {
          nextContent[tabId] = { ...content, ...patch };
          changed = true;
        }
      }
      return changed ? { tabContent: nextContent } : {};
    });

    // 3. File-browser bookmarks — mirror the backend prune in the UI cache (#3562).
    const deletedScopes = new Set(deletedIds.map(connectionBookmarkScope));
    useFileBookmarksStore.getState().forgetScopes((scope) => deletedScopes.has(scope));
  };

  /** Where a folder now is, for the move's toast. */
  const describePlacement = (placement: FolderPlacement, sameParent: boolean): string => {
    if (sameParent) return "";
    if (placement.parentId === null) return " to the top level";
    const parent = currentConnectionsView().folders.find((f) => f.id === placement.parentId);
    return parent ? ` into \u201c${parent.name}\u201d` : "";
  };

  /**
   * Run a folder move (#6839). With `offerUndo`, a successful move shows an
   * Undo toast that moves the folder (by its id after the move) back to its
   * old place; the undo itself offers no further undo.
   */
  const runFolderMove = (folderId: string, placement: FolderPlacement, offerUndo: boolean) => {
    const { folders } = currentConnectionsView();
    const folder = folders.find((f) => f.id === folderId);
    const from = currentFolderPlacement(folders, folderId);
    if (!folder || !from) return;
    const sameParent = from.parentId === placement.parentId;
    if (sameParent && (placement.index ?? Number.MAX_SAFE_INTEGER) === from.index) return;
    const refusal = folderMoveRefusal(folders, folderId, placement.parentId);
    if (refusal) {
      toast.failure({ title: `Couldn't move \u201c${folder.name}\u201d`, reason: refusal });
      return;
    }
    frontendLog("connection_sync", `moveFolder: ${folderId} -> ${placement.parentId ?? "<root>"}`);
    persistWithOverlay(moveFolderFold(folderId, placement), () =>
      persistFolderMove(folderId, placement.parentId, placement.index)
    )
      .then((movedId) => {
        if (!offerUndo) return;
        const where = describePlacement(placement, sameParent);
        showUndoToast(`Moved \u201c${folder.name}\u201d${where}`, {
          testId: "folder-move-undo-toast",
          onUndo: () => runFolderMove(movedId, from, false),
        });
      })
      .catch((err) => {
        frontendLog("app_store", `Failed to move folder: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't move folder \u201c${folder.name}\u201d`, reason: err });
      });
  };

  return {
    moveFolder: (folderId, parentId, index) => runFolderMove(folderId, { parentId, index }, true),

    followConnectionIdChanges: (changes) => {
      // Content-only mutation (#2562), like the delete sweep above: the tabs keep
      // running; they just point at the connection's new id.
      // Persistent sessions move with them (#3595): the backend re-keyed its
      // registry before announcing the change, so attach / stop by the new id
      // reach the running session. Both maps move in one update.
      set((state) => {
        const tabContent = remapTabContentConnectionIds(state.tabContent, changes);
        const persistentSessions = remapPersistentSessions(state.persistentSessions, changes);
        return {
          ...(tabContent ? { tabContent } : {}),
          ...(persistentSessions ? { persistentSessions } : {}),
        };
      });
      // The backend re-pointed the saved records before announcing the change
      // (#3596). Workflows have no change event of their own, so re-read them
      // for the on-connect triggers; schedules, tunnels and settings update
      // through their own event / regions.
      if (changes.length > 0) void get().loadAutomations();
    },

    retargetConnectionEditorFolder: (tabId, folderId) => {
      set((state) => {
        const content = state.tabContent[tabId];
        const meta = content?.connectionEditorMeta;
        if (!meta || meta.folderId === folderId) return {};
        return {
          tabContent: {
            ...state.tabContent,
            [tabId]: { ...content, connectionEditorMeta: { ...meta, folderId } },
          },
        };
      });
    },

    retargetConnectionEditor: (tabId, connectionId, name) => {
      set((state) => {
        const content = state.tabContent[tabId];
        const meta = content?.connectionEditorMeta;
        if (!meta) return {};
        const { prefill: _prefill, ...rest } = meta;
        return {
          tabContent: {
            ...state.tabContent,
            [tabId]: {
              ...content,
              title: `Edit: ${name}`,
              autoTitle: undefined,
              connectionEditorMeta: { ...rest, connectionId },
            },
          },
        };
      });
    },

    reloadExternalConnections: async () => {
      try {
        // Re-reads the configured external files and folds the refreshed unified
        // view into the authoritative `connections` region server-side (#2394), so
        // every reader updates via the region diff — no frontend slice to splice.
        await apiReloadExternalConnections();
      } catch (err) {
        frontendLog("app_store", `Failed to reload external connections: ${errorMessage(err)}`);
        toast.failure({
          title: `Couldn't reload external connections`,
          reason: err,
          retry: () => void get().reloadExternalConnections(),
          id: "reload-external-connections-error",
        });
      }
    },

    toggleFolder: (folderId) => {
      const existing = currentConnectionsView().folders.find((f) => f.id === folderId);
      if (!existing) return;
      const toggled = { ...existing, isExpanded: !existing.isExpanded };
      // Set-shaped overlay (not a flip), so it stays correct while layered over a
      // base that already carries the persisted value (#2831).
      persistWithOverlay(setFolderExpanded(folderId, toggled.isExpanded), () =>
        persistFolder(toggled)
      ).catch((err) => {
        frontendLog("app_store", `Failed to persist folder toggle: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't save folder state`, reason: err });
      });
    },

    setFoldersExpanded: (folderIds, expanded) => setFoldersExpandedPersisted(folderIds, expanded),

    sortFolderByName: (parentId) => sortLevelByName(parentId),

    reloadConnectionsFromBackend: () => {
      frontendLog("connection_sync", "focus reload: triggered by external event");
      // Re-reads the unified connection view and re-folds it into the authoritative
      // `connections` region server-side (#2401), so the UI refreshes via the region
      // diff. No frontend slice to set.
      void loadConnections().catch((err) => {
        frontendLog("app_store", `focus reload failed: ${errorMessage(err)}`);
      });
    },

    addConnection: (connection) => {
      // Optimistic overlay, then persist. The persist command recomputes the
      // name-derived id and folds the authoritative view into the region (#2389),
      // echoing the optimistic `conn-<ulid>` id in the region's `savedAs` map, so
      // the preview gives way to the persisted row the moment that fold lands —
      // never shown next to it (#3961). A rejected persist drops the overlay (#2831).
      frontendLog("connection_sync", `addConnection: persisting ${connection.id}`);
      return persistWithOverlay(
        upsertConnection(connection),
        () => persistConnection(stripPassword(connection)),
        { previewId: connection.id }
      )
        .then((persistedId): string | null => {
          return persistedId || connection.id;
        })
        .catch((err): string | null => {
          frontendLog("app_store", `Failed to persist new connection: ${errorMessage(err)}`);
          toast.failure({ title: `Couldn't save ${quoteName(connection.name)}`, reason: err });
          return null;
        });
    },

    bulkAddConnections: (newConnections, createdFolders = []) => {
      if (newConnections.length === 0) return;
      frontendLog(
        "connection_sync",
        `bulkAddConnections: persisting ${newConnections.length} connections`
      );
      // One overlay per item: a partial import failure leaves exactly the rows
      // that reached disk (#2831), and Undo offers exactly those.
      void Promise.allSettled(
        newConnections.map((c) =>
          persistWithOverlay(upsertConnection(c), () => persistConnection(stripPassword(c)), {
            previewId: c.id,
          }).then((persistedId) => ({ ...c, id: persistedId || c.id }))
        )
      ).then((results) => {
        // One outcome for the whole import (#7197): how many were saved, and
        // which of the rest failed and why.
        const failures = results.flatMap((r, i) =>
          r.status === "rejected"
            ? [{ name: newConnections[i].name, reason: failureReasonLine(r.reason) }]
            : []
        );
        results.forEach((r, i) => {
          if (r.status !== "rejected") return;
          const why = errorMessage(r.reason);
          frontendLog("app_store", `Failed to persist imported ${newConnections[i].name}: ${why}`);
        });
        const saved = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
        if (saved.length === 0) {
          showImportFailedToast(failures);
          return;
        }
        const folders = [...currentConnectionsView().folders, ...createdFolders];
        const destination = importDestination(saved, folders);
        const failed = results.flatMap((r, i) =>
          r.status === "rejected" ? [newConnections[i]] : []
        );
        showImportResultToast({
          count: saved.length,
          failures,
          // Only the failed rows, into the folders they were meant for; the
          // import's folders exist already, so nothing is created twice (#9021).
          onRetry: () => get().bulkAddConnections(failed),
          destination: folderPathLabel(destination, folders),
          onShow: () => revealImport(destination, saved[0]?.id, revealDeps()),
          onUndo: () =>
            get().removeImportWithUndo(
              saved.map((c) => c.id),
              createdFolders.map((f) => f.id)
            ),
        });
      });
    },

    removeImportWithUndo: (connectionIds, folderIds) => {
      removeImportWithUndo(connectionIds, folderIds, sweepDeletedConnectionRefs);
    },

    announceSavedImport: async ({ connectionIds, createdFolderIds, message, notes }) => {
      let tree: { connections: readonly SavedConnection[]; folders: readonly ConnectionFolder[] };
      try {
        tree = await loadConnections();
      } catch (err) {
        frontendLog("app_store", `announceSavedImport: reload failed: ${errorMessage(err)}`);
        tree = currentConnectionsView();
      }
      const ids = new Set(connectionIds);
      const landed = tree.connections.filter((c) => ids.has(c.id));
      const destination = importDestination(landed, tree.folders);
      const label = folderPathLabel(destination, tree.folders);
      showImportResultToast({
        count: connectionIds.length,
        destination: label,
        message: message?.(label),
        notes,
        onShow: () => revealImport(destination, landed[0]?.id, revealDeps()),
        onUndo: () => get().removeImportWithUndo(connectionIds, createdFolderIds),
      });
    },

    importConnectionTree: async (folders, connections) => {
      frontendLog(
        "connection_sync",
        `importConnectionTree: ${folders.length} folders, ${connections.length} connections`
      );
      try {
        for (const folder of folders) {
          await persistWithOverlay(upsertFolder(folder), () => persistFolder(folder));
        }
      } catch (err) {
        frontendLog("app_store", `Failed to persist imported folders: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't import connections`, reason: err });
        return;
      }
      get().bulkAddConnections(connections, folders);
    },

    updateConnection: (connection) => {
      // Optimistic overlay, then persist. A rename changes the name-derived
      // persisted id; the persist command's fold (#2389) lands it in the region
      // under the new id before the overlay settles, so a connect fired after the
      // save resolves reads the correct id (#875). A rejected persist drops the
      // overlay, leaving the on-disk value (#2831).
      frontendLog("connection_sync", `updateConnection: persisting ${connection.id}`);
      return persistWithOverlay(replaceConnection(connection), () =>
        persistConnection(stripPassword(connection))
      )
        .then((persistedId): string | null => {
          return persistedId || connection.id;
        })
        .catch((err): string | null => {
          frontendLog("app_store", `Failed to persist connection update: ${errorMessage(err)}`);
          toast.failure({ title: `Couldn't save ${quoteName(connection.name)}`, reason: err });
          return null;
        });
    },

    deleteConnection: (connectionId) => {
      const conn = currentConnectionsView().connections.find((c) => c.id === connectionId);
      frontendLog("connection_sync", `deleteConnection: removing ${connectionId} optimistically`);
      // A rejected on-disk delete drops the overlay: the connection is shown again
      // exactly where disk has it (#2831).
      persistWithOverlay(removeConnectionFold(connectionId), () =>
        removeConnection(connectionId, conn?.sourceFile)
      )
        .then(() => {
          frontendLog("connection_sync", `deleteConnection: backend confirmed`);
          // Referential-integrity sweep: only now that the delete is
          // durable — so a rejected persist (rolled back) never tears
          // down a live session for a connection that is coming back.
          sweepDeletedConnectionRefs([connectionId]);
        })
        .catch((err) => {
          frontendLog("app_store", `Failed to persist connection deletion: ${errorMessage(err)}`);
          toast.failure({
            title: conn
              ? `Couldn't delete ${quoteName(conn.name)}`
              : "Couldn't delete the connection",
            reason: err,
          });
        });
    },

    bulkDeleteConnections: (connectionIds) => {
      const idSet = new Set(connectionIds);
      const toDelete = currentConnectionsView().connections.filter((c) => idSet.has(c.id));
      frontendLog(
        "connection_sync",
        `bulkDeleteConnections: removing ${connectionIds.join(", ")} optimistically`
      );
      // One overlay per item: a partial failure shows exactly the rows still on
      // disk (#2831).
      Promise.all(
        toDelete.map((c) => {
          const persistDone = persistWithOverlay(removeConnectionFold(c.id), () =>
            removeConnection(c.id, c.sourceFile)
          );
          // Sweep per id on its OWN durable success: a sibling whose
          // persist rejected is still on disk and must not be swept, so
          // this cannot gate on the whole batch resolving. Kept as a side-effect
          // branch (the unmodified promise is what the batch awaits) so the
          // batch's own rejection timing / error toast is unchanged.
          void persistDone.then(
            () => sweepDeletedConnectionRefs([c.id]),
            () => {}
          );
          return persistDone;
        })
      )
        .then(() => {
          frontendLog("connection_sync", `bulkDeleteConnections: backend confirmed`);
        })
        .catch((err) => {
          frontendLog(
            "app_store",
            `Failed to persist bulk connection deletion: ${errorMessage(err)}`
          );
          toast.failure({ title: `Couldn't delete connections`, reason: err });
        });
    },

    deleteConnectionsWithUndo: (connectionIds) => {
      const idSet = new Set(connectionIds);
      const toDelete = currentConnectionsView().connections.filter((c) => idSet.has(c.id));
      if (toDelete.length === 0) return;
      frontendLog(
        "connection_sync",
        `deleteConnectionsWithUndo: hiding ${toDelete.map((c) => c.id).join(", ")}`
      );
      // One deferred commit + overlay per connection: a commit that fails shows
      // exactly that row again from disk, and its siblings still go.
      const deferred = toDelete.map((c) => {
        const pending = deferDelete(() => removeConnection(c.id, c.sourceFile));
        const persisted = persistWithOverlay(removeConnectionFold(c.id), () => pending.promise);
        // Sweep only once this id's delete is durable: an undone or
        // failed delete keeps its sessions, tabs and bookmarks.
        void persisted.then(
          () => sweepDeletedConnectionRefs([c.id]),
          () => {}
        );
        return { conn: c, pending, persisted };
      });
      const failures: { name: string; err: unknown }[] = [];
      void Promise.allSettled(
        deferred.map(({ conn, persisted }) =>
          persisted.catch((err: unknown) => {
            if (isDeleteUndone(err)) return;
            frontendLog(
              "app_store",
              `Failed to persist connection deletion of ${conn.id}: ${errorMessage(err)}`
            );
            failures.push({ name: conn.name, err });
          })
        )
      ).then(() => {
        if (failures.length === 0) return;
        // One toast for the batch (#6972): the title names what was not
        // deleted, the reasons go in the description.
        toast.failure(
          failures.length === 1
            ? { title: `Couldn't delete \u201c${failures[0].name}\u201d`, reason: failures[0].err }
            : {
                title: `Couldn't delete ${failures.length} connections`,
                reason: failures.map((f) => `${f.name}: ${errorMessage(f.err)}`).join("; "),
              }
        );
      });

      const message =
        toDelete.length === 1
          ? `Deleted \u201c${toDelete[0].name}\u201d`
          : `Deleted ${toDelete.length} connections`;
      showUndoToast(message, {
        testId: "connection-delete-undo-toast",
        onUndo: () => {
          // Cancel every delete still inside its window; one that already ran
          // (the app flushed it) cannot come back.
          const late = deferred.filter(({ pending }) => !pending.cancel());
          if (late.length > 0) {
            toast.error(
              late.length === 1
                ? `\u201c${late[0].conn.name}\u201d was already deleted`
                : `${late.length} connections were already deleted`
            );
          }
        },
      });
    },

    addFolder: (folder) => {
      frontendLog("connection_sync", `addFolder: persisting ${folder.id}`);
      persistWithOverlay(upsertFolder(folder), () => persistFolder(folder)).catch((err) => {
        frontendLog("app_store", `Failed to persist new folder: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't create folder ${quoteName(folder.name)}`, reason: err });
      });
    },

    updateFolder: (folder) => {
      frontendLog("connection_sync", `updateFolder: persisting ${folder.id}`);
      persistWithOverlay(upsertFolder(folder), () => persistFolder(folder)).catch((err) => {
        frontendLog("app_store", `Failed to persist folder update: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't save folder ${quoteName(folder.name)}`, reason: err });
      });
    },

    deleteFolder: (folderId) => {
      // The overlay re-homes the folder's children the way the backend does, and
      // the `removeFolder` command folds the authoritative result (recomputed
      // child ids included) into the region (#2389, #2831).
      frontendLog("connection_sync", `deleteFolder: removing ${folderId}`);
      persistWithOverlay(removeFolderFold(folderId), () => removeFolder(folderId)).catch((err) => {
        frontendLog("app_store", `Failed to persist folder deletion: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't delete folder`, reason: err });
      });
    },

    deleteFolderWithUndo: (folderId) => {
      const folder = currentConnectionsView().folders.find((f) => f.id === folderId);
      if (!folder) return;
      frontendLog("connection_sync", `deleteFolderWithUndo: hiding ${folderId}`);
      const deferred = deferDelete(() => removeFolder(folderId));
      persistWithOverlay(removeFolderFold(folderId), () => deferred.promise).catch((err) => {
        if (isDeleteUndone(err)) return;
        frontendLog("app_store", `Failed to persist folder deletion: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't delete folder`, reason: err });
      });
      showUndoToast(`Deleted folder ${quoteName(folder.name)}`, {
        testId: "folder-delete-undo-toast",
        onUndo: () => {
          if (!deferred.cancel()) {
            toast.error(`Folder ${quoteName(folder.name)} was already deleted`);
          }
        },
      });
    },

    duplicateConnection: async (connectionId) => {
      const [id] = await get().duplicateConnections([connectionId]);
      return id ?? null;
    },

    duplicateConnections: (connectionIds, target = {}) =>
      duplicateConnections(connectionIds, target, (id) => get().openConnectionEditorTab(id)),

    moveConnectionToFile: async (connectionId, targetSource) => {
      const conn = currentConnectionsView().connections.find((c) => c.id === connectionId);
      if (!conn) return;
      const currentSource = conn.sourceFile ?? null;
      if (currentSource === targetSource) return;
      try {
        // The move command relocates the entry between config files and folds the
        // refreshed unified view into the region (#2394); the overlay shows the
        // new file at once, and the promise settles once the region caught up.
        await persistWithOverlay(replaceConnection({ ...conn, sourceFile: targetSource }), () =>
          apiMoveConnectionToFile(connectionId, currentSource, targetSource)
        );
      } catch (err) {
        frontendLog("app_store", `Failed to move connection to file: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't move ${quoteName(conn.name)}`, reason: err });
      }
    },

    saveConnectionToFile: async (connection, currentSource) => {
      frontendLog(
        "connection_sync",
        `saveConnectionToFile: persisting ${connection.id} from ${currentSource ?? "main"}`
      );
      try {
        // The command folds the refreshed view into the region (#2394) before the
        // overlay settles, so the region holds `saved` when this resolves.
        const saved = await persistWithOverlay(replaceConnection(connection), () =>
          apiSaveConnectionToFile(stripPassword(connection), currentSource)
        );
        return saved;
      } catch (err) {
        frontendLog("app_store", `Failed to save connection to file: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't save ${quoteName(connection.name)}`, reason: err });
        return null;
      }
    },

    moveConnectionToFolder: (connectionId, folderId) => {
      const existing = currentConnectionsView().connections.find((c) => c.id === connectionId);
      if (!existing) return;
      // Optimistic overlay, then persist; the persist command folds any dedup
      // rename (e.g. moving a connection into a folder with a same-named sibling)
      // into the region (#2389, #2831).
      const moved = { ...existing, folderId };
      frontendLog("connection_sync", `moveConnectionToFolder: persisting ${connectionId}`);
      persistWithOverlay(moveConnection(connectionId, folderId), () =>
        persistConnection(stripPassword(moved))
      ).catch((err) => {
        frontendLog("app_store", `Failed to persist connection move: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't move ${quoteName(moved.name)}`, reason: err });
      });
    },

    bulkMoveConnectionsToFolder: (connectionIds, folderId) => {
      const idSet = new Set(connectionIds);

      // One overlay per item, each settled by its own persist (#2389, #2831).
      const moved = currentConnectionsView()
        .connections.filter((c) => idSet.has(c.id))
        .map((c) => ({ ...c, folderId }));
      frontendLog(
        "connection_sync",
        `bulkMoveConnectionsToFolder: persisting ${moved.length} connections`
      );
      Promise.all(
        moved.map((conn) =>
          persistWithOverlay(moveConnection(conn.id, folderId), () =>
            persistConnection(stripPassword(conn))
          )
        )
      ).catch((err) => {
        frontendLog("app_store", `Failed to persist bulk connection move: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't move connections`, reason: err });
      });
    },

    reorderConnections: (oldIndex, newIndex) => {
      // Compute the new id order from the effective region view, show it at once
      // through the overlay, then persist the new array
      // order to disk so an intra-folder reorder survives a reload (#2594). Twin of
      // `reorderRemoteAgents`.
      const conns = [...currentConnectionsView().connections];
      if (
        oldIndex < 0 ||
        newIndex < 0 ||
        oldIndex >= conns.length ||
        newIndex >= conns.length ||
        oldIndex === newIndex
      ) {
        return;
      }
      const [moved] = conns.splice(oldIndex, 1);
      conns.splice(newIndex, 0, moved);
      const connectionIds = conns.map((c) => c.id);
      // Set-shaped (an explicit id order, not an index move), so it stays correct
      // over a base that already carries the persisted order (#2831).
      persistWithOverlay(orderConnections(connectionIds), () =>
        persistConnectionOrder(connectionIds)
      ).catch((err) => {
        frontendLog("app_store", `Failed to persist connection reorder: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't save connection order`, reason: err });
      });
    },
  };
};
