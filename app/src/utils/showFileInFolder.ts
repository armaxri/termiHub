import { toast } from "@/components/ui";
import { localOpenFolder } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { quoteName } from "@/utils/joinWords";
import { parentDir } from "@/utils/paths";

/**
 * Show a local file's folder in the system file manager, so the user can open
 * the file with the app that reads it (#8661): the way on for a binary file,
 * from the file browser's double-click and from the editor's binary-file pane
 * alike. The backend opens folders only, so this never starts a program. A
 * failure is reported as a toast.
 */
export async function showFileInFolder(path: string, name: string): Promise<void> {
  try {
    await localOpenFolder(parentDir(path));
  } catch (err) {
    frontendLog("file_open", `show in folder failed for ${path}: ${errorMessage(err)}`);
    toast.failure({ title: `Couldn't show ${quoteName(name)} in its folder`, reason: err });
  }
}
