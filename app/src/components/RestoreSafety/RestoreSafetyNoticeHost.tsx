import { useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  deleteRestoreSafetyCopy,
  dismissRestoreSafetyNotice,
  getRestoreSafetyNotice,
  isVaultError,
  localOpenFolder,
  restartAfterBackupRestore,
  undoBackupRestore,
} from "@/services/api";
import type { RestoreSafetyNotice as Notice } from "@/types/backup";
import { MAIN_WINDOW_LABEL } from "@/types/window";
import { useAppStore } from "@/store/appStore";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { RestoreSafetyNotice } from "./RestoreSafetyNotice";

/**
 * Shows, once per start and in the main window, the notice that offers to undo
 * the last restore or reports an undo (#6811). It waits for the dialogs a start
 * may need first.
 */
export function RestoreSafetyNoticeHost() {
  const isMain = getCurrentWindow().label === MAIN_WINDOW_LABEL;
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState("");
  const busy = useAppStore((s) => s.unlockDialogOpen || s.recoveryDialogOpen);

  const reload = useCallback(async () => {
    try {
      setNotice(await getRestoreSafetyNotice());
    } catch (err) {
      frontendLog("restore_safety", `Failed to read the restore notice: ${errorMessage(err)}`);
    }
  }, []);

  useEffect(() => {
    if (isMain) void reload();
  }, [isMain, reload]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setError("");
    try {
      await action();
    } catch (err) {
      setError(isVaultError(err) ? err.message : errorMessage(err));
    }
  }, []);

  const handleUndo = useCallback(
    () =>
      run(async () => {
        const result = await undoBackupRestore();
        if (result.restartRequired) {
          await restartAfterBackupRestore();
        } else {
          await reload();
        }
      }),
    [run, reload]
  );
  const handleShowFile = useCallback(
    () =>
      run(async () => {
        if (notice) await localOpenFolder(notice.folder);
      }),
    [run, notice]
  );
  const handleDelete = useCallback(
    () =>
      run(async () => {
        await deleteRestoreSafetyCopy();
        setNotice(null);
      }),
    [run]
  );
  const handleClose = useCallback(
    () =>
      run(async () => {
        await dismissRestoreSafetyNotice();
        setNotice(null);
      }),
    [run]
  );

  if (!notice || busy) return null;
  return (
    <RestoreSafetyNotice
      notice={notice}
      error={error}
      onUndo={handleUndo}
      onShowFile={handleShowFile}
      onDelete={handleDelete}
      onClose={handleClose}
    />
  );
}
