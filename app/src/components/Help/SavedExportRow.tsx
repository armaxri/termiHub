import { FolderOpen } from "lucide-react";
import { revealDownloadLabel } from "@/components/TransferQueue/revealDownload";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { getBasename } from "@/utils/paths";
import "./SavedExportRow.css";

/** Props for {@link SavedExportRow}. */
export interface SavedExportRowProps {
  /** Where the zip was written. */
  path: string;
  /** Number of files in it. */
  fileCount: number;
  /** Show the zip in the OS file manager; no link is offered without it. */
  onReveal?: (path: string) => void;
  /** `data-testid` of the row. */
  testId: string;
  /** `data-testid` of the Show in folder link. */
  revealTestId: string;
}

/**
 * "Saved **termihub-diagnostics-….zip** (4 files) · Show in folder" (#7020,
 * #10270): a saved diagnostics export named by its file, not its full path,
 * with the platform's file-manager link. One row for Report a problem and the
 * root crash screen, which has no toast host for the saved-file toast. It uses
 * no store, so the root crash screen can render it after the app tree is gone.
 */
export function SavedExportRow({
  path,
  fileCount,
  onReveal,
  testId,
  revealTestId,
}: SavedExportRowProps) {
  return (
    <div className="saved-export-row" role="status" data-testid={testId}>
      <span className="saved-export-row__text">
        Saved <code className="saved-export-row__file">{getBasename(path)}</code> ({fileCount}{" "}
        {fileCount === 1 ? "file" : "files"})
      </span>
      {onReveal && (
        <Button
          variant="link"
          size="sm"
          icon={<FolderOpen size={ICON_SIZE.xs} />}
          onClick={() => onReveal(path)}
          data-testid={revealTestId}
        >
          {revealDownloadLabel()}
        </Button>
      )}
    </div>
  );
}
