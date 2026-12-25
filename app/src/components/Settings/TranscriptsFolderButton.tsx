import { useCallback, useState } from "react";
import { FolderOpen } from "lucide-react";
import { Button, InlineStatus } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { getLogFilePath, localOpenFolder, localStat } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendWarn } from "@/utils/frontendLog";
import { joinPath, parentDir } from "@/utils/paths";
import { SettingsField } from "./SettingsField";

/**
 * The default transcript folder (#8816): `sessions` beside the app log file,
 * as the backend's `default_session_log_dir` puts it. `null` when this build
 * keeps no log file on disk.
 */
export async function transcriptsFolder(): Promise<string | null> {
  const logFile = await getLogFilePath();
  return logFile ? joinPath(parentDir(logFile), "sessions") : null;
}

type Status = { kind: "error" | "info"; message: string } | null;

/** Why the folder could not be opened, in words. */
async function openFailure(dir: string, err: unknown): Promise<Status> {
  try {
    await localStat(dir);
  } catch {
    // The folder is made by the first logged session.
    return {
      kind: "info",
      message: "No session has been logged yet, so there is no transcripts folder.",
    };
  }
  return { kind: "error", message: `Couldn't open the folder: ${errorMessage(err)}` };
}

/**
 * Settings ▸ Terminal ▸ Session transcripts ▸ Open transcripts folder (#8816):
 * the folder logged session output goes to by default, in the system file
 * manager, so a transcript can be found from termiHub. A row of its own, its
 * button in the shared `actions` slot; a failed open shows in place beside it.
 */
export function TranscriptsFolderButton() {
  const [status, setStatus] = useState<Status>(null);
  const open = useCallback(async () => {
    setStatus(null);
    let dir: string | null = null;
    try {
      dir = await transcriptsFolder();
      if (!dir) {
        setStatus({ kind: "info", message: "This build keeps no files on disk." });
        return;
      }
      await localOpenFolder(dir);
    } catch (err) {
      frontendWarn("settings", `opening the transcripts folder failed: ${errorMessage(err)}`);
      setStatus(
        dir
          ? await openFailure(dir, err)
          : { kind: "error", message: `Couldn't find the folder: ${errorMessage(err)}` }
      );
    }
  }, []);
  return (
    <SettingsField
      label="Transcripts folder"
      hint="Where logged session output is saved unless you choose a file yourself."
      actions={
        <>
          <Button
            variant="secondary"
            size="sm"
            icon={<FolderOpen size={ICON_SIZE.xs} aria-hidden="true" />}
            onClick={() => void open()}
            data-testid="settings-open-transcripts-folder"
          >
            Open transcripts folder
          </Button>
          <InlineStatus
            kind={status?.kind ?? "success"}
            message={status?.message ?? null}
            testId="settings-open-transcripts-folder-status"
          />
        </>
      }
    />
  );
}
