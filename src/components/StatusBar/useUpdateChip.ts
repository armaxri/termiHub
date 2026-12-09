import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { updateChipState, type UpdateChip } from "./updateChipState";

/**
 * The update chip for the current update (#6899), or `null` when there is no
 * update. The status-bar chip renders it; the gear button and its "Updates"
 * item show its dot (#6901), so a hidden status bar does not hide an update.
 */
export function useUpdateChip(): UpdateChip | null {
  const updateInfo = useAppStore((s) => s.updateInfo);
  const updateCheckState = useAppStore((s) => s.updateCheckState);
  const install = useAppStore((s) => s.appUpdateInstall);
  const skippedVersion = useProjectedSettings().updates?.skippedVersion;
  const update = updateCheckState === "available" && updateInfo?.available ? updateInfo : null;
  return update ? updateChipState(update, install, skippedVersion) : null;
}
