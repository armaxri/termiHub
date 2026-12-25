/**
 * Duplicating saved connections (#6841): Duplicate, Ctrl/Cmd+D, bulk
 * duplicate and Paste all end here.
 *
 * Each copy is persisted by the backend's `duplicate_connection`, which puts
 * it right after its original (when they share a folder) and copies the
 * original's stored secrets inside the credential store. The copy shows at
 * once through the optimistic overlay, at the same place.
 */

import { toast } from "@/components/ui";
import { persistDuplicate } from "@/services/storage";
import type { DuplicateSecrets } from "@/services/api";
import { newId } from "@/services/transport/ids";
import { currentConnectionsView, persistWithOverlay } from "@/store/connectionsBridge";
import { insertConnectionAfter } from "@/store/connectionsOverlay";
import type { SavedConnection } from "@/types/connection";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { quoteName } from "@/utils/joinWords";

/** Where {@link duplicateConnections} puts the copies. */
export interface DuplicateTarget {
  /**
   * Paste target: the folder every copy goes into (`null` = top level).
   * Omitted = each copy stays in its original's folder, right after it.
   */
  folderId?: string | null;
}

/**
 * The name of a copy of `original` placed in `folderId`: "Copy of …" next to
 * the original, the original's own name in another folder (so the same host
 * reads the same in "Prod" and "Customer A"). The backend still makes a
 * clashing name unique.
 */
export function copyName(original: SavedConnection, folderId: string | null): string {
  return folderId === original.folderId ? `Copy of ${original.name}` : original.name;
}

/** A copy of `original` in `folderId`, with a fresh id and no password. */
function buildCopy(original: SavedConnection, folderId: string | null): SavedConnection {
  const cfg = original.config.config;
  return {
    ...original,
    id: newId("conn"),
    name: copyName(original, folderId),
    folderId,
    // A copy has never connected: it ranks as unused (#5940).
    lastUsedAt: undefined,
    // A copy is not starred: Favorites lists what the user starred (#7230).
    favorite: undefined,
    // Secrets are copied by the backend, never through the frontend.
    config: { ...original.config, config: { ...cfg, password: undefined } },
  };
}

/** Explain a copy that could not take its original's saved secrets along. */
function noteSecretsNotCopied(name: string, copyId: string, onEdit: (id: string) => void): void {
  // toast-policy: explains-outcome — the copy looks complete but has no saved password; this says so
  toast.info(`Saved password not copied to “${name}”`, {
    description:
      "The credential store was locked or unavailable. Enter the password on first connect, or in Edit.",
    testId: "connection-duplicate-secrets-toast",
    action: { label: "Edit", onClick: () => onEdit(copyId) },
  });
}

/** Persist one copy; resolves with its persisted id, or `null` on failure (toasted). */
async function duplicateOne(
  original: SavedConnection,
  target: DuplicateTarget,
  onEdit: (id: string) => void
): Promise<{ id: string; secrets: DuplicateSecrets } | null> {
  const folderId = target.folderId === undefined ? original.folderId : target.folderId;
  const copy = buildCopy(original, folderId);
  const afterId = folderId === original.folderId ? original.id : null;
  frontendLog("connection_sync", `duplicateConnections: persisting copy of ${original.id}`);
  try {
    // A rejected persist drops the overlay, so a never-persisted copy disappears
    // (#2831).
    const result = await persistWithOverlay(
      insertConnectionAfter(copy, afterId),
      () => persistDuplicate(copy, original.id, original.sourceFile ?? null),
      { previewId: copy.id }
    );
    if (result.secrets === "notCopied") noteSecretsNotCopied(copy.name, result.id, onEdit);
    return result;
  } catch (err) {
    frontendLog("app_store", `Failed to persist duplicated connection: ${errorMessage(err)}`);
    toast.failure({ title: `Couldn't duplicate ${quoteName(original.name)}`, reason: err });
    return null;
  }
}

/**
 * Duplicate the connections `connectionIds`, one after another in the given
 * order, and resolve with the persisted ids of the copies that were saved.
 * Unknown ids are skipped. `onEdit` opens a copy's editor (from a toast).
 */
export async function duplicateConnections(
  connectionIds: readonly string[],
  target: DuplicateTarget,
  onEdit: (id: string) => void
): Promise<string[]> {
  const byId = new Map(currentConnectionsView().connections.map((c) => [c.id, c]));
  const originals = connectionIds.flatMap((id) => byId.get(id) ?? []);
  const ids: string[] = [];
  for (const original of originals) {
    const result = await duplicateOne(original, target, onEdit);
    if (result) ids.push(result.id);
  }
  return ids;
}
