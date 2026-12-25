import { useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { useUpdateChip } from "@/components/StatusBar/useUpdateChip";
import { usePluginUpdateCount } from "@/plugins/usePluginUpdateCount";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { findKeybindingCollisions } from "@/services/keybindings";
import { settingsNavAttention, type Attention } from "@/utils/attention";
import type { SettingsCategory } from "./settingsRegistry";

/**
 * The Settings nav dots (#7141), live: Passwords, Updates and Plugins carry
 * the dot the status bar and the gear show for the same thing (#6901);
 * Keyboard carries one while two shortcuts share a key (#8910).
 */
export function useSettingsNavAttention(): Partial<Record<SettingsCategory, Attention>> {
  const credentialStatus = useAppStore((s) => s.credentialStoreStatus);
  const updateChip = useUpdateChip();
  const pluginUpdates = usePluginUpdateCount();
  const keybindingOverrides = useProjectedSettings().keybindingOverrides;
  // From the saved overrides, so a key brought in by an update, an import or a
  // reset shows without opening the Keyboard page.
  const keyboardCollisions = useMemo(
    () => findKeybindingCollisions(keybindingOverrides ?? []).size,
    [keybindingOverrides]
  );
  return useMemo(
    () => settingsNavAttention({ credentialStatus, updateChip, pluginUpdates, keyboardCollisions }),
    [credentialStatus, updateChip, pluginUpdates, keyboardCollisions]
  );
}
