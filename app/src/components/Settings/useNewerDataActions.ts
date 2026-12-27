import { useState } from "react";
import { useAppStore } from "@/store/appStore";
import { openUpdatesPage } from "@/components/UpdateNotification/openUpdatesPage";
import { getConfigDir, localOpenFolder } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendWarn } from "@/utils/frontendLog";

/** What {@link useNewerDataActions} returns. */
export interface NewerDataActions {
  /** Check for updates and open Settings ▸ Updates (as About ▸ Check for updates). */
  getLatest: () => void;
  /**
   * Open the data folder in the file manager, or `folder` when given (the
   * recovery dialog passes the folder a backup was written to, #9370).
   */
  showDataFolder: (folder?: string) => Promise<void>;
  /** Why opening the folder failed, or `null`. */
  folderError: string | null;
}

/**
 * The two ways forward from data a newer termiHub saved (#8571, #9368): get
 * the latest version, or show the data folder. The recovery dialog and every
 * locked list's state share them, so both act the same. The recovery dialog
 * also shows a backup's folder through {@link NewerDataActions.showDataFolder}
 * (#9370), so every "Show in folder" there opens and fails the same way.
 */
export function useNewerDataActions(): NewerDataActions {
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);
  const [folderError, setFolderError] = useState<string | null>(null);

  // The same manual check as About ▸ Check for updates; Settings ▸ Updates,
  // the one home of Updates, then shows its result with the download or
  // install action (#8409, #9373).
  const getLatest = () => {
    void checkForUpdates(true);
    openUpdatesPage();
  };

  const showDataFolder = async (folder?: string) => {
    setFolderError(null);
    try {
      await localOpenFolder(folder ?? (await getConfigDir()));
    } catch (err) {
      frontendWarn("settings", `opening the data folder failed: ${errorMessage(err)}`);
      setFolderError(`Couldn't open the folder: ${errorMessage(err)}`);
    }
  };

  return { getLatest, showDataFolder, folderError };
}
