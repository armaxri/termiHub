import { useId } from "react";
import { FileTransferActions } from "./FileTransferActions";
import { FileTransferHint } from "./FileTransferHint";
import { SettingsField } from "./SettingsField";
import type { KeybindingFileTransfer } from "./useKeybindingFileTransfer";

/** Why "Export shortcuts…" is off: there is no custom shortcut to save (#9145). */
export const SHORTCUT_EXPORT_EMPTY_HINT =
  "No custom shortcuts yet. Every shortcut uses its default.";

/** Props of {@link ShortcutFileTransferField}. */
export interface ShortcutFileTransferFieldProps {
  /** The page's {@link import("./useKeybindingFileTransfer").useKeybindingFileTransfer}. */
  transfer: KeybindingFileTransfer;
  /** Deep-link anchor; only the Import & migration row carries it. */
  anchor?: string;
  importTestId: string;
  exportTestId: string;
  /** Test id of the reason shown while Export is off. */
  emptyTestId: string;
}

/**
 * The keyboard shortcut file row (#9145): one row for Settings ▸ Keyboard and
 * Settings ▸ Import & migration, so both look and behave the same.
 */
export function ShortcutFileTransferField({
  transfer,
  anchor,
  importTestId,
  exportTestId,
  emptyTestId,
}: ShortcutFileTransferFieldProps) {
  const reasonId = useId();
  const exportBlocked = transfer.hasCustom
    ? undefined
    : { id: reasonId, text: SHORTCUT_EXPORT_EMPTY_HINT, testId: emptyTestId };
  return (
    <SettingsField
      anchor={anchor}
      label="Import / export keyboard shortcuts"
      hint={
        <FileTransferHint exportBlocked={exportBlocked}>
          Move your custom keyboard shortcuts as a JSON file. You see what changes before anything
          is replaced.
        </FileTransferHint>
      }
      actions={
        <FileTransferActions
          noun="shortcuts"
          onImport={transfer.importShortcuts}
          onExport={transfer.exportShortcuts}
          exportBlocked={exportBlocked}
          importTestId={importTestId}
          exportTestId={exportTestId}
        />
      }
    />
  );
}
