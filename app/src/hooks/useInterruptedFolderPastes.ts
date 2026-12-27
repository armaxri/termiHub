import { useEffect } from "react";
import { toast } from "@/components/ui";
import { folderPasteTakeInterrupted, type InterruptedFolderPaste } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { displayAddress } from "@/utils/rawPath";
import {
  endpointLabel,
  folderName,
  FolderPasteEndpointUnavailable,
  retryInterruptedFolderPaste,
} from "./sessionFolderPaste";

/** The notice detail for an interrupted paste. */
function interruptedPasteDescription(paste: InterruptedFolderPaste): string {
  return (
    `Some files may not have been copied to ${endpointLabel(paste.destination)}` +
    ` (${displayAddress(paste.destination.path)}). Retry copies only the missing files.`
  );
}

/**
 * Show the notice for an interrupted paste. Its title names the outcome; it is
 * written out here so the error toast guard can read it (#7012).
 */
function showNotice(paste: InterruptedFolderPaste, description: string): void {
  const name = folderName(paste.source.path);
  toast.error(
    paste.operation === "cut"
      ? `Moving “${name}” did not finish`
      : `Pasting “${name}” did not finish`,
    {
      id: `folder-paste-${paste.id}`,
      description,
      action: { label: "Retry", onClick: () => void retryFromNotice(paste) },
    }
  );
}

/** Show the persistent notice for one interrupted paste, with a Retry action. */
function showInterruptedPasteNotice(paste: InterruptedFolderPaste): void {
  showNotice(paste, interruptedPasteDescription(paste));
}

/**
 * Continue an interrupted paste from its notice: a progress toast that resolves
 * into success, or back into the notice (with its Retry) on failure — so a
 * half-copied folder is never reported as complete.
 */
export async function retryFromNotice(paste: InterruptedFolderPaste): Promise<void> {
  const name = folderName(paste.source.path);
  // The shared progress toast (#9518): Hide while the missing files copy.
  const toastId = toast.progress({
    id: `folder-paste-retry-${paste.id}`,
    title: `Finishing “${name}”…`,
  });
  try {
    await retryInterruptedFolderPaste(paste);
    // toast-policy: background — an interrupted paste from an earlier run finished
    toast.success(`Finished pasting “${name}”`, { id: toastId });
  } catch (err) {
    toast.dismiss(toastId);
    const reason =
      err instanceof FolderPasteEndpointUnavailable
        ? err.message
        : `Retry failed: ${errorMessage(err)}`;
    frontendLog("folder_paste", `Retry of ${paste.source.path} failed: ${errorMessage(err)}`);
    showNotice(paste, reason);
  }
}

/**
 * On startup, tell the user about every folder paste a previous run left
 * unfinished (#3630) — a quit, crash or failure part-way through a
 * cross-session folder paste — and offer a Retry that copies the rest.
 * Each interrupted paste is reported once (the backend hands it out once).
 */
export function useInterruptedFolderPastes(): void {
  useEffect(() => {
    // No cancellation guard: the backend hands each paste out once, so a
    // re-run effect (StrictMode) must still show what the first run took.
    folderPasteTakeInterrupted()
      .then((pastes) => pastes.forEach(showInterruptedPasteNotice))
      .catch((err) =>
        frontendLog("folder_paste", `Could not load interrupted pastes: ${errorMessage(err)}`)
      );
  }, []);
}
