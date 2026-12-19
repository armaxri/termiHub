import { FolderOpen } from "lucide-react";
import { Button, InlineStatus } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { fileManagerActionLabel } from "@/utils/platform";
import { revealBackupFolder, type BackupSaved } from "./BackupExportDialog";

/** Props for {@link BackupSavedLine}. */
export interface BackupSavedLineProps {
  /** The backup just written; `null` before one was saved on this page. */
  saved: BackupSaved | null;
}

/**
 * The result of "Back up…" shown in place on Backup & restore (#8117): the page
 * is visible once the dialog closes, so the saved file, what was left out and
 * the way to reveal it sit under the button instead of in a toast over the page
 * (design rule #5859). The empty status line stays mounted, so a screen reader
 * announces the message when it arrives.
 */
export function BackupSavedLine({ saved }: BackupSavedLineProps) {
  const leftOut = saved && saved.warnings.length > 0;
  return (
    <div className="backup-restore__saved" data-testid="backup-saved">
      <InlineStatus
        kind={leftOut ? "info" : "success"}
        message={
          saved ? (leftOut ? `${saved.message} Some items were left out.` : saved.message) : null
        }
        detail={leftOut ? saved.warnings.join(" ") : undefined}
        testId="backup-saved-status"
      />
      {saved && (
        <Button
          variant="secondary"
          size="sm"
          icon={<FolderOpen size={ICON_SIZE.xs} aria-hidden="true" />}
          onClick={() => revealBackupFolder(saved.filePath)}
          data-testid="backup-saved-reveal"
        >
          {fileManagerActionLabel()}
        </Button>
      )}
    </div>
  );
}
