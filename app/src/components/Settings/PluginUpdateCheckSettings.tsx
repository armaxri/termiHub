import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { Toggle } from "@/components/ui";
import { SettingsField } from "./SettingsField";
import { registeredDefaultState } from "./settingDefaultRules";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { settingAnchor } from "./settingsAnchors";

/**
 * Settings → Plugins → the opt-in periodic plugin update check.
 *
 * termiHub has no plugin registry for 0.1: plugins are installed from local
 * files. A plugin may publish an HTTPS update URL; its Plugins-view entry can
 * then be checked for a newer version on demand. This toggle additionally
 * checks such plugins once a day in the background. It is **off by default**,
 * and a check only ever reports "update available" — installing still goes
 * through the normal install dialog and its confirmations.
 */
export function PluginUpdateCheckSettings() {
  const settings = useProjectedSettings();
  const enabled = settings.pluginUpdateCheckEnabled ?? false;
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);

  const handleToggle = useCallback(
    (checked: boolean) => {
      void updateSettingsWith((s) => ({ ...s, pluginUpdateCheckEnabled: checked }));
    },
    [updateSettingsWith]
  );

  return (
    <div className="settings-panel__category">
      <div className="settings-panel__section" data-testid="settings-plugin-update-check">
        <SettingsSectionHeading>Plugin updates</SettingsSectionHeading>
        <p className="settings-panel__description">
          “Check for updates” in the Plugins view checks plugins that publish an update URL and
          plugins listed in the plugin index, and marks the ones with a newer, compatible version.
          Updates are never installed automatically — you always confirm them in the install dialog.
        </p>

        <SettingsField
          anchor={settingAnchor("pluginUpdateCheckEnabled")}
          label="Check for plugin updates automatically"
          hint="Checks update URLs and the plugin index once a day while termiHub runs."
          defaultState={registeredDefaultState("pluginUpdateCheckEnabled", settings, () => {
            void updateSettingsWith((s) => ({ ...s, pluginUpdateCheckEnabled: undefined }));
          })}
        >
          <Toggle
            checked={enabled}
            onCheckedChange={handleToggle}
            data-testid="settings-plugin-update-check-enabled"
          />
        </SettingsField>
      </div>
    </div>
  );
}
