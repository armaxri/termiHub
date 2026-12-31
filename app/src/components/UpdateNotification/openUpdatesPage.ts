import { useAppStore } from "@/store/appStore";

/**
 * Open Updates in its one home, Settings ▸ Updates (#9373). Every entry point
 * goes through here: the status-bar chip, the gear menu's Updates item, the
 * command palette, About ▸ Check for updates, the welcome's "Change" link and
 * the recovery dialog's "Get the latest version". So Updates always opens as
 * the same non-blocking Settings tab, never a dialog.
 */
export function openUpdatesPage(): void {
  useAppStore.getState().openSettingsTab({ category: "updates" });
}

/**
 * Run the manual update check and open Settings ▸ Updates, which shows its
 * result with the download or install action (#8409, #9373). The one action
 * behind "Get the latest version" on data a newer termiHub saved and the
 * plugin catalog's "Check for updates" on a plugin that needs a newer
 * termiHub (#9975).
 */
export function checkForUpdatesAndOpen(): void {
  void useAppStore.getState().checkForUpdates(true);
  openUpdatesPage();
}
