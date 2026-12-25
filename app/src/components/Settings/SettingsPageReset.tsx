import { useCallback, useContext } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { announce } from "@/services/announcer";
import { showUndoToast } from "@/utils/undoableDelete";
import type { SettingsUpdate } from "./GeneralSettings";
import { resetSettingsTo, resetUndoPatch } from "./settingDefaultRules";
import { SettingsResetContext } from "./settingsResetUndo";

/** Test id of the Undo toast after "Reset this page". */
export const PAGE_RESET_UNDO_TEST_ID = "settings-page-reset-undo-toast";

/** The toast and announcement after resetting `count` settings of the page `label`. */
export function pageResetMessage(label: string, count: number): string {
  return `${label} page reset (${count} ${count === 1 ? "setting" : "settings"})`;
}

/** Props for {@link SettingsPageReset}. */
export interface SettingsPageResetProps {
  /** The page's name, as the nav shows it. */
  label: string;
  /** The page's changed settings that reset by a document edit. */
  ids: readonly string[];
  /** The settings panel's change handler, so the reset saves like any edit. */
  onChange: (update: SettingsUpdate) => void;
  /** Called after the reset, e.g. to move focus: the button goes away. */
  onDone?: () => void;
}

/**
 * "Reset this page (N changed)" at the top of a Settings page (#8912). It puts
 * the page's changed settings back to their defaults in one edit, through the
 * same per-setting rules as each field's "Reset to default", and offers one
 * Undo instead of a confirmation. Hidden while nothing on the page is changed.
 */
export function SettingsPageReset({ label, ids, onChange, onDone }: SettingsPageResetProps) {
  const api = useContext(SettingsResetContext);
  const handleReset = useCallback(() => {
    const before = api?.snapshot();
    onChange((prev) => resetSettingsTo(ids, prev));
    const message = pageResetMessage(label, ids.length);
    announce(message, "polite");
    if (api && before) {
      const undo = resetUndoPatch(ids, before);
      showUndoToast(message, {
        testId: PAGE_RESET_UNDO_TEST_ID,
        onUndo: () => api.restore(undo),
      });
    }
    onDone?.();
  }, [api, ids, label, onChange, onDone]);

  if (ids.length === 0) return null;
  return (
    <div className="settings-page-reset" data-testid="settings-page-reset-bar">
      <Button
        variant="ghost"
        size="sm"
        icon={<RotateCcw size={ICON_SIZE.xs} aria-hidden="true" />}
        onClick={handleReset}
        data-testid="settings-page-reset"
      >
        Reset this page ({ids.length} changed)
      </Button>
    </div>
  );
}
