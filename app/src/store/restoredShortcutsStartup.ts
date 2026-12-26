import type { AppSettings } from "@/types/connection";
import type { KeybindingOverrideEntry } from "@/types/keybindings";
import {
  checkRestoredKeybindings,
  restoredKeybindingsReport,
  settleRestoredKeybindings,
} from "@/services/restoredKeybindings";
import { toast } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";

type UpdateSettingsWith = (update: (latest: AppSettings) => AppSettings) => Promise<void>;

/** The label of the notice's link that opens the changed shortcuts (#8988, #9226). */
export const SHOW_IN_KEYBOARD_LABEL = "Show in Keyboard";

/**
 * Settle the keyboard shortcuts a backup restore left marked (#8935): keep
 * only what the import checks accept, converted for this platform, save that
 * and clear the mark, and report what changed or was skipped in one toast.
 * The toast is info for a plain conversion and a warning when shortcuts were
 * skipped or need checking; its "Show in Keyboard" link calls
 * `showChangedShortcuts`, which opens Settings ▸ Keyboard with "Changed only"
 * on (#8988). Returns the overrides to apply.
 */
export function settleRestoredShortcuts(
  settings: AppSettings,
  updateSettingsWith: UpdateSettingsWith,
  showChangedShortcuts: () => void
): KeybindingOverrideEntry[] {
  const result = checkRestoredKeybindings(
    settings.keybindingOverrides ?? [],
    settings.pendingKeybindingRestore?.platform
  );
  void updateSettingsWith((latest) => settleRestoredKeybindings(latest, result.entries));
  const report = restoredKeybindingsReport(result);
  if (report) {
    frontendLog("keybindings", `restored shortcuts: ${report.title}; ${report.description ?? ""}`);
    const options = {
      id: "restored-shortcuts",
      description: report.description,
      details: report.details.length > 0 ? report.details : undefined,
      link: { label: SHOW_IN_KEYBOARD_LABEL, onClick: showChangedShortcuts },
      testId: "restored-shortcuts-toast",
    };
    if (report.level === "warning") {
      toast.warning(report.title, options);
    } else {
      // toast-policy: background
      toast.info(report.title, options);
    }
  }
  return result.entries;
}
