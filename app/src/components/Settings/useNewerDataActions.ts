import { useState } from "react";
import { useAppStore } from "@/store/appStore";
import { getConfigDir, localOpenFolder } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendWarn } from "@/utils/frontendLog";

/** What {@link useNewerDataActions} returns. */
export interface NewerDataActions {
  /** Check for updates and show the Updates view (About ▸ Check for updates). */
  getLatest: () => void;
  /** Open the data folder in the file manager. */
  showDataFolder: () => Promise<void>;
  /** Why opening the folder failed, or `null`. */
  folderError: string | null;
}

/**
 * The two ways forward from data a newer termiHub saved (#8571, #9368): get
 * the latest version, or show the data folder. The recovery dialog and every
 * locked list's state share them, so both act the same.
 */
export function useNewerDataActions(): NewerDataActions {
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);
  const openOverlayView = useAppStore((s) => s.openOverlayView);
  const [folderError, setFolderError] = useState<string | null>(null);

  // The same manual check as About ▸ Check for updates; the Updates view then
  // shows its result with the download or install action (#8409).
  const getLatest = () => {
    void checkForUpdates(true);
    openOverlayView("updates");
  };

  const showDataFolder = async () => {
    setFolderError(null);
    try {
      await localOpenFolder(await getConfigDir());
    } catch (err) {
      frontendWarn("settings", `opening the data folder failed: ${errorMessage(err)}`);
      setFolderError(`Couldn't open the folder: ${errorMessage(err)}`);
    }
  };

  return { getLatest, showDataFolder, folderError };
}
