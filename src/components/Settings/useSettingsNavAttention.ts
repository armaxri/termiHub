import { useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { useUpdateChip } from "@/components/StatusBar/useUpdateChip";
import { usePluginUpdateCount } from "@/plugins/usePluginUpdateCount";
import { settingsNavAttention, type Attention } from "@/utils/attention";
import type { SettingsCategory } from "./settingsRegistry";

/**
 * The Settings nav dots (#7141), live: Passwords, Updates and Plugins carry
 * the dot the status bar and the gear show for the same thing (#6901).
 */
export function useSettingsNavAttention(): Partial<Record<SettingsCategory, Attention>> {
  const credentialStatus = useAppStore((s) => s.credentialStoreStatus);
  const updateChip = useUpdateChip();
  const pluginUpdates = usePluginUpdateCount();
  return useMemo(
    () => settingsNavAttention({ credentialStatus, updateChip, pluginUpdates }),
    [credentialStatus, updateChip, pluginUpdates]
  );
}
