import { useCallback, useEffect, useState } from "react";
import { FolderOpen } from "lucide-react";
import { Button, InlineStatus } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { getLogFilePath, localOpenFolder, localStat } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendWarn } from "@/utils/frontendLog";
import { joinPath, parentDir } from "@/utils/paths";
import { SettingsField } from "./SettingsField";
import "./DataLocationRow.css";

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
 * The transcripts folder's path, once looked up (#10113); `null` before, when
 * this build keeps no files, or when the lookup failed.
 */
function useTranscriptsFolder(): string | null {
  const [dir, setDir] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    transcriptsFolder()
      .then((found) => {
        if (!cancelled) setDir(found);
      })
      .catch((err: unknown) => {
        frontendWarn("settings", `looking up the transcripts folder failed: ${errorMessage(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return dir;
}

/**
 * Settings ▸ Terminal ▸ Session transcripts ▸ Transcripts folder (#8816):
 * where logged session output goes, its path shown under the label in the
 * same selectable look as the data folder's (#10113), and Open transcripts
 * folder to see it in the system file manager. The folder is fixed; a failed
 * open shows in place beside the button.
 */
export function TranscriptsFolderButton() {
  const dir = useTranscriptsFolder();
  const [status, setStatus] = useState<Status>(null);
  const open = useCallback(async () => {
    setStatus(null);
    let folder: string | null = null;
    try {
      folder = await transcriptsFolder();
      if (!folder) {
        setStatus({ kind: "info", message: "This build keeps no files on disk." });
        return;
      }
      await localOpenFolder(folder);
    } catch (err) {
      frontendWarn("settings", `opening the transcripts folder failed: ${errorMessage(err)}`);
      setStatus(
        folder
          ? await openFailure(folder, err)
          : { kind: "error", message: `Couldn't find the folder: ${errorMessage(err)}` }
      );
    }
  }, []);
  return (
    <SettingsField
      label="Transcripts folder"
      hint="Where logged session output is saved."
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
    >
      {dir ? (
        <code className="data-location__path" data-testid="settings-transcripts-folder-path">
          {dir}
        </code>
      ) : undefined}
    </SettingsField>
  );
}
