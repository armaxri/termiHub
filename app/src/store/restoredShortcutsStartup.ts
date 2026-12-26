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

/**
 * Settle the keyboard shortcuts a backup restore left marked (#8935): keep
 * only what the import checks accept, converted for this platform, save that
 * and clear the mark, and report what changed or was skipped in one warning
 * toast. Returns the overrides to apply.
 */
export function settleRestoredShortcuts(
  settings: AppSettings,
  updateSettingsWith: UpdateSettingsWith
): KeybindingOverrideEntry[] {
  const result = checkRestoredKeybindings(
    settings.keybindingOverrides ?? [],
    settings.pendingKeybindingRestore?.platform
  );
  void updateSettingsWith((latest) => settleRestoredKeybindings(latest, result.entries));
  const report = restoredKeybindingsReport(result);
  if (report) {
    frontendLog("keybindings", `restored shortcuts: ${report.title}; ${report.description ?? ""}`);
    toast.warning(report.title, {
      id: "restored-shortcuts",
      description: report.description,
      details: report.details.length > 0 ? report.details : undefined,
      testId: "restored-shortcuts-toast",
    });
  }
  return result.entries;
}
