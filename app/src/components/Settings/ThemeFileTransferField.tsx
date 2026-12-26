import { useId, useMemo, useState } from "react";
import { ExportPickerDialog } from "@/components/ExportImport/ExportPickerDialog";
import type { PickItem } from "@/utils/exportPick";
import { FileTransferActions } from "./FileTransferActions";
import { FileTransferHint } from "./FileTransferHint";
import { SettingsField } from "./SettingsField";
import type { ThemeFileTransfer } from "./useThemeFileTransfer";

const THEME_NOUN = { one: "theme", many: "themes" };

/** Why "Export theme…" is off: there is no custom theme to save (#9198). */
export const THEME_EXPORT_EMPTY_HINT = "No custom themes yet.";

/** Props of {@link ThemeFileTransferField}. */
export interface ThemeFileTransferFieldProps {
  /** The page's {@link import("./useThemeFileTransfer").useThemeFileTransfer}. */
  transfer: ThemeFileTransfer;
  /** Deep-link anchor; only the Import & migration row carries it. */
  anchor?: string;
  importTestId: string;
  exportTestId: string;
  /** Test id of the reason shown while Export is off. */
  emptyTestId: string;
}

/**
 * The theme file row (#9145): one row for Settings ▸ Appearance and Settings ▸
 * Import & migration, so both look and behave the same. Export opens the
 * shared picker (#8203, #9198) over every custom theme, the one in use ticked;
 * it is off, with the reason, while there is no custom theme.
 */
export function ThemeFileTransferField({
  transfer,
  anchor,
  importTestId,
  exportTestId,
  emptyTestId,
}: ThemeFileTransferFieldProps) {
  const reasonId = useId();
  const [picking, setPicking] = useState(false);
  const { customThemes, selectedCustom } = transfer;
  const exportBlocked =
    customThemes.length > 0
      ? undefined
      : { id: reasonId, text: THEME_EXPORT_EMPTY_HINT, testId: emptyTestId };
  const items = useMemo<PickItem[]>(
    () =>
      customThemes.map((t) => ({
        id: t.id,
        name: t.name,
        ...(t.id === selectedCustom?.id ? { detail: "In use" } : {}),
      })),
    [customThemes, selectedCustom]
  );
  const initiallyTicked = useMemo(
    () => (selectedCustom ? [selectedCustom.id] : undefined),
    [selectedCustom]
  );
  return (
    <>
      <SettingsField
        anchor={anchor}
        label="Import / export themes"
        hint={
          <FileTransferHint exportBlocked={exportBlocked}>
            Move custom themes as a JSON file. An imported theme is added and used at once.
          </FileTransferHint>
        }
        actions={
          <FileTransferActions
            noun="theme"
            onImport={() => void transfer.importTheme()}
            onExport={() => {
              // Even a forced click opens no picker with nothing to pick.
              if (customThemes.length > 0) setPicking(true);
            }}
            exportBlocked={exportBlocked}
            importTestId={importTestId}
            exportTestId={exportTestId}
          />
        }
      />
      <ExportPickerDialog
        open={picking}
        onOpenChange={setPicking}
        title="Export themes"
        description="Pick the custom themes to export. Built-in themes are not included: every install has them."
        items={items}
        initiallyTicked={initiallyTicked}
        noun={THEME_NOUN}
        onExport={(picked) => void transfer.exportThemes(picked)}
        testIdPrefix="theme-export"
      />
    </>
  );
}
