/**
 * The result of a connection import (#6812): a toast that says how many
 * connections landed where, with "Show" (reveal them in the Connections view)
 * and "Undo" (remove exactly what this import created, with the usual 10 s
 * window to take that back too). A partial import (#9021) leads with
 * "Retry N", which imports only the connections that failed.
 *
 * Kept out of `connectionTreeSlice` so the slice stays readable; it reaches the
 * other domains only through the functions it is handed, never `../appStore`.
 */

import { toast } from "@/components/ui";
import {
  removeConnection as removeConnectionFromDisk,
  removeFolder as removeFolderFromDisk,
} from "@/services/storage";
import { currentConnectionsView, persistWithOverlay } from "@/store/connectionsBridge";
import {
  removeConnection as removeConnectionFold,
  removeFolder as removeFolderFold,
} from "@/store/connectionsOverlay";
import type { ConnectionFolder } from "@/types/connection";
import { tf } from "@/i18n/catalog";
import { failureListText, type NamedFailure } from "@/utils/failureList";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { revealConnectionRow } from "@/utils/revealConnectionRow";
import { deferDelete, isDeleteUndone, showUndoToast } from "@/utils/undoableDelete";

type FolderLink = Pick<ConnectionFolder, "id" | "name" | "parentId">;

/** The folder ids from the root down to `folderId` (inclusive); `[]` for root. */
export function folderChain(folderId: string | null, folders: readonly FolderLink[]): string[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain: string[] = [];
  let current = folderId;
  while (current && byId.has(current) && !chain.includes(current)) {
    chain.unshift(current);
    current = byId.get(current)?.parentId ?? null;
  }
  return chain;
}

/**
 * The folder an import went into: the deepest folder holding every imported
 * connection (`null` = the top level). For PuTTY that is the chosen folder;
 * for MobaXterm, whose folder tree is recreated below it, the chosen folder
 * or the one subfolder everything landed in.
 */
export function importDestination(
  connections: readonly { folderId?: string | null }[],
  folders: readonly FolderLink[]
): string | null {
  let common: string[] | null = null;
  for (const conn of connections) {
    const chain = folderChain(conn.folderId ?? null, folders);
    if (common === null) {
      common = chain;
      continue;
    }
    let n = 0;
    while (n < common.length && n < chain.length && common[n] === chain[n]) n += 1;
    common = common.slice(0, n);
  }
  return common && common.length > 0 ? common[common.length - 1] : null;
}

/** `Work / Lab` for a folder, `Connections` for the top level. */
export function folderPathLabel(folderId: string | null, folders: readonly FolderLink[]): string {
  const names = new Map(folders.map((f) => [f.id, f.name]));
  const chain = folderChain(folderId, folders);
  return chain.length === 0 ? "Connections" : chain.map((id) => names.get(id) ?? id).join(" / ");
}

/** "Imported 12 connections into Work / Lab". */
export function importResultMessage(count: number, destination: string): string {
  return `Imported ${count} ${count === 1 ? "connection" : "connections"} into ${destination}`;
}

/** What the result toast offers. */
export interface ImportResultToast {
  count: number;
  destination: string;
  onShow: () => void;
  onUndo: () => void;
  /** The connections that could not be saved (#7197); none on a full success. */
  failures?: readonly NamedFailure[];
  /**
   * Import only the failed connections again, into the same folders (#9021).
   * With failures it is the toast's main button, "Retry N".
   */
  onRetry?: () => void;
  /**
   * The line to show instead of "Imported 12 connections into Work", for an
   * import that has more to say, such as what it skipped (#8700).
   */
  message?: string;
  /** Notes behind the toast's Details, such as the import's warnings (#8700). */
  notes?: readonly string[];
}

/** An import the backend has already saved (#8700), for its result toast. */
export interface SavedImport {
  /** The connections the import added. */
  connectionIds: readonly string[];
  /** The folders the import created, parents first; Undo removes them too. */
  createdFolderIds: readonly string[];
  /** The toast's line for the folder the import went into, when it has more to say. */
  message?: (destination: string) => string;
  /** Notes behind the toast's Details. */
  notes?: readonly string[];
}

/** A handler that acts once, however often it is pressed. */
function once(handler: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    handler();
  };
}

/**
 * Raise the import result: an undo offer like every other one (#9110), with
 * Undo as its button and Show as the link under the message. When some
 * connections could not be saved (#7197) it is one failure toast instead:
 * "Imported 9 of 12 connections into Work", which of the rest failed and why.
 * Its main button is "Retry 3" (#9021), because what is left to do is the 3
 * that are missing: it imports only those, once the cause is fixed. Undo for
 * the 9 that were saved stays as the quieter button, and Show moves to the
 * link under the description.
 */
export function showImportResultToast({
  count,
  destination,
  onShow,
  onUndo,
  failures = [],
  onRetry,
  message,
  notes,
}: ImportResultToast) {
  const show = { label: "Show", onClick: onShow, testId: "connection-import-result-show" };
  const undo = { label: "Undo", onClick: once(onUndo), testId: "connection-import-result-undo" };
  if (failures.length > 0) {
    const { list, details } = failureListText(failures);
    const retry = onRetry && {
      label: tf("import.connections.partial.retry", { count: failures.length }),
      onClick: once(onRetry),
      testId: "connection-import-result-retry",
    };
    toast.failure({
      title: tf("import.connections.partial.title", {
        saved: count,
        total: count + failures.length,
        destination,
      }),
      reason: tf("import.connections.partial.reason", { count: failures.length, list }),
      details,
      // toast-decline: undo — takes back the connections the import saved
      ...(retry ? { action: retry, cancel: undo, link: show } : { action: undo, link: show }),
      testId: "connection-import-result-toast",
    });
    return;
  }
  // One undo look (#9110): the info glyph and one Undo button; Show is the link.
  showUndoToast(message ?? importResultMessage(count, destination), {
    details: notes,
    testId: "connection-import-result-toast",
    undoTestId: undo.testId,
    link: show,
    onUndo: undo.onClick,
  });
}

/** Report an import where no connection could be saved (#7197): which, and why. */
export function showImportFailedToast(failures: readonly NamedFailure[]): void {
  const { list, details } = failureListText(failures);
  toast.failure({
    title:
      failures.length === 1
        ? tf("import.connections.failed.title.one", { name: failures[0].name })
        : tf("import.connections.failed.title", { count: failures.length }),
    reason: failures.length === 1 ? failures[0].reason : list,
    details,
    testId: "connection-import-failed-toast",
  });
}

/** One deferred connection removal and its settled overlay. */
interface PendingRemoval {
  name: string;
  cancel: () => boolean;
  committed: Promise<void>;
  persisted: Promise<unknown>;
}

/** Hide one connection now; remove it from disk (credentials included) once the window ends. */
function deferConnectionRemoval(
  conn: { id: string; name: string; sourceFile?: string | null },
  sweep: (ids: readonly string[]) => void
): PendingRemoval {
  const pending = deferDelete(() => removeConnectionFromDisk(conn.id, conn.sourceFile));
  const persisted = persistWithOverlay(removeConnectionFold(conn.id), () => pending.promise);
  // Sweep sessions, tabs and bookmarks only once the delete is durable.
  void persisted.then(
    () => sweep([conn.id]),
    () => {}
  );
  return { name: conn.name, cancel: pending.cancel, committed: pending.promise, persisted };
}

/**
 * Undo an import (#6812): hide exactly `connectionIds` and the import's new
 * `folderIds` (parents first) at once, and commit their removal when the 10 s
 * window of the "Removed …" toast ends — connections first, which also deletes
 * their stored credentials, then the folders, deepest first. Undo on that toast
 * drops every commit, so nothing is written. Ids no longer present are skipped.
 */
export function removeImportWithUndo(
  connectionIds: readonly string[],
  folderIds: readonly string[],
  sweep: (ids: readonly string[]) => void
): void {
  const view = currentConnectionsView();
  const ids = new Set(connectionIds);
  const conns = view.connections.filter((c) => ids.has(c.id));
  const folders = folderIds.filter((id) => view.folders.some((f) => f.id === id));
  if (conns.length === 0 && folders.length === 0) return;
  frontendLog("connection_sync", `removeImportWithUndo: ${conns.length} conns, ${folders.length}`);

  const removals = conns.map((c) => deferConnectionRemoval(c, sweep));
  if (folders.length > 0) {
    // Captured now: `removals` gains the folders' own entry below.
    const connectionsCommitted = removals.map((r) => r.committed);
    const folderDelete = deferDelete(async () => {
      await Promise.allSettled(connectionsCommitted);
      for (const id of [...folders].reverse()) await removeFolderFromDisk(id);
    });
    removals.push({
      name: "folders",
      cancel: folderDelete.cancel,
      committed: folderDelete.promise,
      persisted: Promise.all(
        folders.map((id) => persistWithOverlay(removeFolderFold(id), () => folderDelete.promise))
      ),
    });
  }
  reportRemovalFailures(removals);

  const n = conns.length;
  showUndoToast(`Removed the ${n} imported ${n === 1 ? "connection" : "connections"}`, {
    testId: "connection-import-undo-toast",
    onUndo: () => {
      const late = removals.filter((r) => !r.cancel());
      if (late.length > 0) toast.error("Some imported connections were already removed");
    },
  });
}

/** One error toast for every removal that failed (an undone one is not a failure). */
function reportRemovalFailures(removals: readonly PendingRemoval[]): void {
  const failures: string[] = [];
  void Promise.allSettled(
    removals.map((r) =>
      r.persisted.catch((err: unknown) => {
        if (isDeleteUndone(err)) return;
        frontendLog("app_store", `Failed to remove imported ${r.name}: ${errorMessage(err)}`);
        failures.push(`${r.name}: ${errorMessage(err)}`);
      })
    )
  ).then(() => {
    if (failures.length > 0)
      toast.failure({ title: "Couldn't undo the import", reason: failures.join("; ") });
  });
}

/** The store functions "Show" drives. */
export interface RevealDeps {
  /** Make the Connections view the visible sidebar. */
  showConnectionsView: () => void;
  /** Flip a folder's expansion (persisted). */
  toggleFolder: (folderId: string) => void;
}

/**
 * "Show" (#6812): switch to the Connections view, expand the destination and
 * its ancestors, and scroll the first imported connection (or the folder) into
 * view.
 */
export function revealImport(
  destination: string | null,
  firstConnectionId: string | undefined,
  deps: RevealDeps
): void {
  deps.showConnectionsView();
  const { folders } = currentConnectionsView();
  const chain = folderChain(destination, folders);
  for (const id of chain) {
    if (folders.find((f) => f.id === id)?.isExpanded === false) deps.toggleFolder(id);
  }
  revealConnectionRow(firstConnectionId ?? "", chain);
}
