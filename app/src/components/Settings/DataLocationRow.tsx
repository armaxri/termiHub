import { useCallback, useState } from "react";
import { FolderOpen } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button, InlineStatus } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { localOpenFolder } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendWarn } from "@/utils/frontendLog";
import { fileManagerActionLabel } from "@/utils/platform";
import { ConfigFileList } from "./ConfigFileList";
import { SettingsField } from "./SettingsField";
import { useConfigLocation } from "./useConfigLocation";
import "./DataLocationRow.css";

type Status = { kind: "success" | "error"; message: string } | null;

/**
 * The one data-location row (#7140, #8405): the folder termiHub keeps its
 * settings and connections in, selectable, with Copy and the platform's
 * "Reveal in Finder" / "Show in File Explorer", and which config files exist
 * there (the one data file list, #9837). Settings ▸ Stored data and
 * Settings ▸ Portable mode both render it, in installed and portable mode
 * alike, so the location has one look.
 */
export function DataLocationRow({ anchor }: { anchor?: string }) {
  const { dir, files, error: lookupFailure } = useConfigLocation();
  const [status, setStatus] = useState<Status>(null);

  const copy = useCallback(async () => {
    if (!dir) return;
    try {
      await writeText(dir);
      setStatus({ kind: "success", message: "Path copied" });
    } catch (err) {
      frontendWarn("settings", `copying the data folder path failed: ${errorMessage(err)}`);
      setStatus({ kind: "error", message: `Couldn't copy the path: ${errorMessage(err)}` });
    }
  }, [dir]);

  const reveal = useCallback(async () => {
    if (!dir) return;
    setStatus(null);
    try {
      await localOpenFolder(dir);
    } catch (err) {
      frontendWarn("settings", `opening the data folder failed: ${errorMessage(err)}`);
      setStatus({ kind: "error", message: `Couldn't open the folder: ${errorMessage(err)}` });
    }
  }, [dir]);

  return (
    <SettingsField
      anchor={anchor}
      label="Where termiHub keeps your data"
      hint="termiHub keeps its data files, listed below, and your installed plugins in this folder."
      hintTestId="stored-data-location-hint"
      actions={
        <>
          <Button
            variant="secondary"
            size="sm"
            disabled={!dir}
            icon={<MEANING_ICONS.copyPath size={ICON_SIZE.xs} aria-hidden="true" />}
            onClick={() => void copy()}
            data-testid="stored-data-location-copy"
          >
            Copy path
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!dir}
            icon={<FolderOpen size={ICON_SIZE.xs} aria-hidden="true" />}
            onClick={() => void reveal()}
            data-testid="stored-data-location-reveal"
          >
            {fileManagerActionLabel()}
          </Button>
          <InlineStatus
            kind={status?.kind ?? "success"}
            message={status?.message ?? null}
            testId="stored-data-location-status"
          />
        </>
      }
    >
      <div className="data-location" data-testid="stored-data-location">
        <code className="data-location__path" data-testid="stored-data-location-path">
          {dir ??
            (lookupFailure ? `Couldn't find the data folder: ${lookupFailure}` : "Looking up…")}
        </code>
        {files.length > 0 && (
          <ConfigFileList
            files={files}
            testId="stored-data-location-files"
            absentTestId="stored-data-location-files-absent"
          />
        )}
      </div>
    </SettingsField>
  );
}
