import { Button } from "@/components/ui";
import { ExportIcon, ImportIcon } from "@/components/ui/transferIcons";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** Why Export is off, shown in the row's hint and named by the button (#9145). */
export interface FileTransferBlockedReason {
  /** `id` of the reason text, so the disabled Export button can name it. */
  id: string;
  /** The reason, e.g. "No custom shortcuts yet. Every shortcut uses its default." */
  text: string;
  testId?: string;
}

export interface FileTransferActionsProps {
  /** What moves, after the verb: "theme" gives "Import theme…" / "Export theme…". */
  noun: string;
  onImport: () => void;
  onExport: () => void;
  /**
   * Set while there is nothing to export: Export is disabled and names this
   * reason, which {@link import("./FileTransferHint").FileTransferHint} shows in the row's hint.
   */
  exportBlocked?: FileTransferBlockedReason;
  /**
   * Why Import is off; left out while it is on. Set while a newer termiHub
   * saved the store it would write (#9383): Import stays reachable by Tab and
   * says why.
   */
  importBlockedReason?: string;
  importTestId: string;
  exportTestId: string;
}

/**
 * The one Import / Export pair of every file transfer row in Settings (#9145):
 * Appearance, Keyboard and Import & migration alike. Import comes first, both
 * carry the shared transfer icons and a "…" because a dialog follows. Render
 * it in a {@link import("./SettingsField").SettingsField}'s `actions`.
 */
export function FileTransferActions({
  noun,
  onImport,
  onExport,
  exportBlocked,
  importBlockedReason,
  importTestId,
  exportTestId,
}: FileTransferActionsProps) {
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        icon={<ImportIcon size={ICON_SIZE.sm} />}
        onClick={onImport}
        disabledReason={importBlockedReason}
        data-testid={importTestId}
      >
        {`Import ${noun}…`}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        icon={<ExportIcon size={ICON_SIZE.sm} />}
        onClick={onExport}
        disabled={exportBlocked !== undefined}
        aria-describedby={exportBlocked?.id}
        data-testid={exportTestId}
      >
        {`Export ${noun}…`}
      </Button>
    </>
  );
}
