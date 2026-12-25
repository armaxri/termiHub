import { save } from "@/services/nativeDialog";
import { downloadToLocal, type PaneRemote } from "@/services/paneTransfer";
import { quoteName } from "@/utils/joinWords";
import { pickPathOrReport, runButtonLeg } from "./transferFeedback";

/**
 * Download one session file to a path the user picks, with the feedback its
 * transport needs (a queued transfer or a blocking byte copy). The single
 * download path of the file browser's Download and of the editor's binary-file
 * pane (#8661), so both look and behave the same. Resolves to whether the file
 * was downloaded; `false` also when the user cancelled the picker.
 */
export async function downloadSessionFile(
  remote: PaneRemote,
  remotePath: string,
  fileName: string
): Promise<boolean> {
  const localPath = await pickPathOrReport(`Download ${quoteName(fileName)}`, () =>
    save({ title: "Save file as…", defaultPath: fileName })
  );
  if (!localPath) return false;
  // The Save dialog already asked before an existing file is replaced.
  return await runButtonLeg(remote.queueCapable, "Download", fileName, () =>
    downloadToLocal(remote, remotePath, localPath, true)
  );
}
