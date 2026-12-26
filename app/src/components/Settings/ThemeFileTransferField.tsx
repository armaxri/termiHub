import { useId } from "react";
import { FileTransferActions } from "./FileTransferActions";
import { FileTransferHint } from "./FileTransferHint";
import { SettingsField } from "./SettingsField";
import type { ThemeFileTransfer } from "./useThemeFileTransfer";

/** Why "Export theme…" is unavailable: it saves the custom theme in use. */
export const THEME_EXPORT_NEEDS_CUSTOM_HINT = "To export a theme, switch to a custom theme first.";

/** Props of {@link ThemeFileTransferField}. */
export interface ThemeFileTransferFieldProps {
  /** The page's {@link import("./useThemeFileTransfer").useThemeFileTransfer}. */
  transfer: ThemeFileTransfer;
  /** Deep-link anchor; only the Import & migration row carries it. */
  anchor?: string;
  importTestId: string;
  exportTestId: string;
  /** Test id of the reason shown while Export is off. */
  needsCustomTestId: string;
}

/**
 * The theme file row (#9145): one row for Settings ▸ Appearance and Settings ▸
 * Import & migration, so both look and behave the same. Export is off, with
 * the reason, while a built-in theme is in use.
 */
export function ThemeFileTransferField({
  transfer,
  anchor,
  importTestId,
  exportTestId,
  needsCustomTestId,
}: ThemeFileTransferFieldProps) {
  const reasonId = useId();
  const exportBlocked = transfer.selectedCustom
    ? undefined
    : { id: reasonId, text: THEME_EXPORT_NEEDS_CUSTOM_HINT, testId: needsCustomTestId };
  return (
    <SettingsField
      anchor={anchor}
      label="Import / export themes"
      hint={
        <FileTransferHint exportBlocked={exportBlocked}>
          Move a custom theme as a JSON file. An imported theme is added and used at once.
        </FileTransferHint>
      }
      actions={
        <FileTransferActions
          noun="theme"
          onImport={() => void transfer.importTheme()}
          onExport={() => void transfer.exportTheme()}
          exportBlocked={exportBlocked}
          importTestId={importTestId}
          exportTestId={exportTestId}
        />
      }
    />
  );
}
