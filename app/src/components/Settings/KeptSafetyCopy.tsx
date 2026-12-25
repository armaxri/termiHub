import { useCallback, useEffect, useState } from "react";
import { Button, ConfirmDialog, InlineStatus } from "@/components/ui";
import { UndoRestoreConfirm, undoRestoreAndRestart } from "../RestoreSafety/UndoRestoreConfirm";
import {
  deleteRestoreSafetyCopy,
  getKeptRestoreSafetyCopy,
  isVaultError,
  localOpenFolder,
} from "@/services/api";
import type { RestoreSafetyNotice as Kept } from "@/types/backup";
import { errorMessage } from "@/utils/errorMessage";
import { formatCalendarDate } from "@/utils/formatters";
import { frontendLog } from "@/utils/frontendLog";
import { DELETE_CONFIRM_TEXT } from "../RestoreSafety/RestoreSafetyNotice";
import { SettingsField } from "./SettingsField";

/** "From before restoring old-laptop.json on Dec 7, 2026 · kept until Jan 6, 2027". */
export function keptSafetyCopyText(kept: Kept): string {
  const created = formatCalendarDate(kept.record.createdAt);
  const until = formatCalendarDate(kept.expiresAt);
  const on = created ? ` on ${created}` : "";
  const keptUntil = until ? ` · kept until ${until}` : "";
  return `From before restoring ${kept.record.source}${on}${keptUntil}`;
}

/** The kept copy, or `null` for anything that is not one. */
async function loadKept(): Promise<Kept | null> {
  try {
    const kept = await getKeptRestoreSafetyCopy();
    return kept && typeof kept === "object" && kept.kind === "restored" ? kept : null;
  } catch (err) {
    frontendLog("restore_safety", `Failed to read the kept safety copy: ${errorMessage(err)}`);
    return null;
  }
}

/**
 * The last restore's kept safety copy on Settings ▸ Backup & restore (#7895):
 * after the one-time notice is closed, the restore can still be undone here
 * until the copy expires. Undo runs the same sealed, all-or-nothing undo as
 * the notice, behind the same shared {@link UndoRestoreConfirm} (#8049);
 * nothing shows without a copy.
 */
export function KeptSafetyCopy() {
  const [kept, setKept] = useState<Kept | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    void loadKept().then((next) => {
      if (live) setKept(next);
    });
    return () => {
      live = false;
    };
  }, []);

  const run = useCallback(async (action: () => Promise<void>) => {
    setError("");
    try {
      await action();
    } catch (err) {
      setError(isVaultError(err) ? err.message : errorMessage(err));
    }
  }, []);

  const handleUndo = useCallback(
    () => run(() => undoRestoreAndRestart(async () => setKept(await loadKept()))),
    [run]
  );
  const closeUndo = useCallback(() => setConfirmUndo(false), []);
  const handleShowFile = useCallback(
    () =>
      run(async () => {
        if (kept) await localOpenFolder(kept.folder);
      }),
    [run, kept]
  );
  const handleDelete = useCallback(
    () =>
      run(async () => {
        try {
          await deleteRestoreSafetyCopy();
          setKept(null);
        } finally {
          setConfirmDelete(false);
        }
      }),
    [run]
  );

  if (!kept) return null;
  return (
    <div className="backup-restore__kept" data-testid="backup-kept-safety-copy">
      {/* The same settings row as "Restored, still off" and the older export (#8704). */}
      <SettingsField
        label="Safety copy"
        hint={keptSafetyCopyText(kept)}
        hintTestId="backup-kept-safety-copy-text"
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setConfirmUndo(true)}
              data-testid="backup-kept-safety-copy-undo"
            >
              Undo that restore…
            </Button>
            <Button
              variant="link"
              size="sm"
              onClick={handleShowFile}
              errorToast={false}
              data-testid="backup-kept-safety-copy-show"
            >
              Show
            </Button>
            {/* A link, not a red button: the danger confirm behind it asks first. */}
            <Button
              variant="link"
              size="sm"
              onClick={() => setConfirmDelete(true)}
              data-testid="backup-kept-safety-copy-delete"
            >
              Delete…
            </Button>
            {error && (
              <InlineStatus kind="error" role="alert" message={error} testId="backup-kept-error" />
            )}
          </>
        }
      />
      <UndoRestoreConfirm
        open={confirmUndo}
        notice={kept}
        onUndo={handleUndo}
        onClose={closeUndo}
      />
      <ConfirmDialog
        open={confirmDelete}
        title="Delete the safety copy?"
        variant="danger"
        message={DELETE_CONFIRM_TEXT}
        confirmLabel="Delete safety copy"
        confirmVariant="danger"
        confirmErrorToast={false}
        confirmOnEnter={false}
        testIdBase="backup-kept-delete"
        data-testid="backup-kept-delete-dialog"
        onConfirm={handleDelete}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}
