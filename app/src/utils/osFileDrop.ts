import { toast } from "@/components/ui/Toast";
import { localStat } from "@/services/api";
import type { FileEntry } from "@/types/connection";
import type { FileWriteRequest } from "@/hooks/useFileMoveTransfer";
import { refuseAgentChangeWhileReconnecting } from "@/utils/agentReconnectingGate";
import { quoteName } from "@/utils/joinWords";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { getBasename, joinPath, normalizeDirPath } from "@/utils/paths";

/**
 * Whether an OS file drop (from Finder or Explorer) into `dir` is refused,
 * saying why, for the File browser and the Transfer panes alike (#8999):
 * changes are unavailable (`blocked`, the session's link is down, #8997), or
 * the folder row it landed on (`dir`, #8932) is read-only. `entries` is the
 * list the drop landed on.
 */
export function refuseOsFileDrop(
  blocked: string | null,
  dir: string | null,
  entries: readonly FileEntry[]
): boolean {
  // The overlay already said why; the release says it once more (#8997).
  if (refuseAgentChangeWhileReconnecting(blocked)) return true;
  const destEntry = dir ? entries.find((e) => e.path === dir) : undefined;
  if (destEntry?.writable === false) {
    // toast-policy: explains-outcome — the drop did nothing; this says why
    toast.error(`Couldn't upload into ${quoteName(destEntry.name)}: it is read-only`);
    return true;
  }
  return false;
}

/**
 * The conflict-checked write of one dropped or picked local path into
 * `destDir` (#5157, #8932): named after the path, sized from its stat (an
 * unreadable path counts as a file of unknown size), written by `upload`.
 * `local`: the destination is on this computer, where dropping a file onto
 * its own folder is a no-op (`null`), not a conflict.
 */
export async function osDropWriteRequest(
  localPath: string,
  destDir: string,
  local: boolean,
  upload: (destName: string, overwrite: boolean) => Promise<void>
): Promise<FileWriteRequest | null> {
  const name = getBasename(localPath) || (local ? "file" : "upload");
  if (local && normalizeDirPath(localPath) === joinPath(destDir, name)) return null;
  // Shapes the "Keep Both" name and the prompt's size/date line.
  const stat = await withLoggedFallback(
    localStat(localPath),
    null,
    "file_browser",
    `stat of ${localPath} before upload`,
    "debug"
  );
  return {
    verb: "Upload",
    destDir,
    name,
    isDirectory: stat?.isDirectory ?? false,
    allowKeepBoth: true,
    // Lets a merge count the files it replaces (#9154).
    ...(stat?.isDirectory && { source: { path: localPath, sessionId: null } }),
    // Shown beside the existing file's size and date in the prompt (#6621).
    incoming:
      stat && !stat.isDirectory ? { size: stat.size, modified: stat.modified || null } : null,
    // The upload legs own their progress/success/error feedback, except a
    // no-clobber refusal, which re-opens the prompt. Only a confirmed
    // Replace writes over the file there (#7734).
    run: upload,
  };
}
