import { save } from "@/services/nativeDialog";
import { downloadToLocal, type PaneRemote } from "@/services/paneTransfer";
import { quoteName } from "@/utils/joinWords";
import {
  folderOfPickedFile,
  rememberDownloadFolder,
  saveDialogDefaultPath,
} from "./lastDownloadFolder";
import { pickPathOrReport, runButtonLeg } from "./transferFeedback";

/**
 * Download one session file to a path the user picks, with the feedback its
 * transport needs (a queued transfer or a blocking byte copy). The editor's
 * binary-file pane (#8661) uses it. Its Save dialog carries the file browser's
 * Download title and opens in the folder the last download went to (#9407).
 * Resolves to whether the file was downloaded; `false` also when the user
 * cancelled the picker.
 */
export async function downloadSessionFile(
  remote: PaneRemote,
  remotePath: string,
  fileName: string
): Promise<boolean> {
  const action = `Download ${quoteName(fileName)}`;
  const localPath = await pickPathOrReport(action, () =>
    save({ title: `${action} to…`, defaultPath: saveDialogDefaultPath(fileName) })
  );
  if (!localPath) return false;
  const folder = folderOfPickedFile(localPath);
  if (folder) rememberDownloadFolder(folder);
  // The Save dialog already asked before an existing file is replaced.
  return await runButtonLeg(remote.queueCapable, "Download", fileName, () =>
    downloadToLocal(remote, remotePath, localPath, true)
  );
}
