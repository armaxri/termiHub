import { useCallback, useContext } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { announce } from "@/services/announcer";
import { showUndoToast } from "@/utils/undoableDelete";
import { clearOverrides, getOverrides, setOverrides } from "@/services/keybindings";
import type { SettingsUpdate } from "./GeneralSettings";
import { resetSettingsTo, resetUndoPatch } from "./settingDefaultRules";
import { SettingsResetContext } from "./settingsResetUndo";

/** Test id of the Undo toast after "Reset this page". */
export const PAGE_RESET_UNDO_TEST_ID = "settings-page-reset-undo-toast";

/**
 * The tooltip of Keyboard's "Reset this page" (#8985): it also puts back the
 * built-in shortcuts, and says why those are the ones to have.
 */
export const KEYBOARD_PAGE_RESET_HINT =
  "Restore the built-in defaults, which are chosen to avoid common shell, tmux, vim, and SSH conflicts on Windows and Linux.";

/** "1 setting" / "3 shortcuts". */
function countOf(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * The toast (or, without Undo, the announcement) after resetting `count` settings and `shortcuts`
 * shortcuts of the page `label`.
 */
export function pageResetMessage(label: string, count: number, shortcuts = 0): string {
  const parts = [
    ...(count > 0 || shortcuts === 0 ? [countOf(count, "setting")] : []),
    ...(shortcuts > 0 ? [countOf(shortcuts, "shortcut")] : []),
  ];
  return `${label} page reset (${parts.join(", ")})`;
}

const NO_SHORTCUTS: readonly string[] = [];

/** Props for {@link SettingsPageReset}. */
export interface SettingsPageResetProps {
  /** The page's name, as the nav shows it. */
  label: string;
  /** The page's changed settings that reset by a document edit. */
  ids: readonly string[];
  /**
   * The shortcut actions the page also resets (#8985): on Keyboard, the changed
   * shortcuts, put back to the built-in ones with the settings in the same edit
   * and the same Undo. None elsewhere.
   */
  shortcutActions?: readonly string[];
  /** The button's tooltip, e.g. {@link KEYBOARD_PAGE_RESET_HINT}. */
  hint?: string;
  /** The settings panel's change handler, so the reset saves like any edit. */
  onChange: (update: SettingsUpdate) => void;
  /** Called after the reset, e.g. to move focus: the button goes away. */
  onDone?: () => void;
}

/**
 * "Reset this page (N changed)" at the top of a Settings page (#8912). It puts
 * the page's changed settings back to their defaults in one edit, through the
 * same per-setting rules as each field's "Reset to default", and offers one
 * Undo instead of a confirmation. On Keyboard it also resets the changed
 * shortcuts (#8985). Hidden while nothing on the page is changed.
 */
export function SettingsPageReset({
  label,
  ids,
  shortcutActions = NO_SHORTCUTS,
  hint,
  onChange,
  onDone,
}: SettingsPageResetProps) {
  const api = useContext(SettingsResetContext);
  const total = ids.length + shortcutActions.length;
  const handleReset = useCallback(() => {
    const before = api?.snapshot();
    const shortcuts = shortcutActions.length > 0 ? getOverrides() : null;
    // Only the shortcuts the page counts: a hidden (experimental) one stays.
    const kept = shortcuts?.filter((o) => !shortcutActions.includes(o.action)) ?? [];
    if (shortcuts) {
      if (kept.length === 0) clearOverrides();
      else setOverrides(kept);
    }
    onChange((prev) => {
      const next = resetSettingsTo(ids, prev);
      return shortcuts
        ? { ...next, keybindingOverrides: kept.length > 0 ? kept : undefined }
        : next;
    });
    const message = pageResetMessage(label, ids.length, shortcutActions.length);
    // The Undo toast is itself a live region, so it speaks the message; an
    // announcement too would say it twice (#9025). Announce only without one.
    if (!api || !before) announce(message, "polite");
    if (api && before) {
      const undo = resetUndoPatch(ids, before);
      showUndoToast(message, {
        testId: PAGE_RESET_UNDO_TEST_ID,
        // One Undo puts back the settings and the shortcuts together.
        onUndo: () => {
          if (shortcuts) setOverrides(shortcuts);
          api.restore(
            shortcuts
              ? { ...undo, keybindingOverrides: shortcuts.length > 0 ? shortcuts : undefined }
              : undo
          );
        },
      });
    }
    onDone?.();
  }, [api, ids, label, shortcutActions, onChange, onDone]);

  if (total === 0) return null;
  return (
    <div className="settings-page-reset" data-testid="settings-page-reset-bar">
      <Button
        variant="ghost"
        size="sm"
        icon={<RotateCcw size={ICON_SIZE.xs} aria-hidden="true" />}
        onClick={handleReset}
        data-testid="settings-page-reset"
        tooltip={hint}
      >
        Reset this page ({total} changed)
      </Button>
    </div>
  );
}
