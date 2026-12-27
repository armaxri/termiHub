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
