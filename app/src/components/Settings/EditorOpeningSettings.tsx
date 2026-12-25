import { registeredDefaultState } from "./settingDefaultRules";
import { AppSettings } from "@/types/connection";
import { Toggle } from "@/components/ui";
import { SettingsField } from "./SettingsField";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { settingAnchor } from "./settingsAnchors";

interface EditorOpeningSettingsProps {
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
  visibleFields?: Set<string>;
}

/**
 * The "Opening files" group at the top of Settings ▸ Editor (#6548): whether
 * termiHub asks to open a just-saved file in an editor tab. It used to sit on
 * the Terminal page, but it is about editor tabs, not terminal behaviour.
 *
 * Kept out of the lazy {@link EditorSettingsSection} chunk on purpose: it pulls
 * in no Monaco / Shiki code, so it renders without waiting for that chunk.
 */
export function EditorOpeningSettings({
  settings,
  onChange,
  visibleFields,
}: EditorOpeningSettingsProps) {
  const show = (field: string) => !visibleFields || visibleFields.has(field);
  if (!show("askOpenSavedFileInTab")) return null;

  return (
    <div className="settings-panel__category" data-testid="settings-editor-opening">
      <SettingsSectionHeading>Opening files</SettingsSectionHeading>
      <SettingsField
        anchor={settingAnchor("askOpenSavedFileInTab")}
        label="Open saved file in tab"
        hint="After you save terminal output to a file, ask to open it in an editor tab."
        help="This is the question shown after Save to file. When off, the file is saved without asking and is not opened."
        hintTestId="settings-ask-open-saved-file-in-tab-hint"
        helpTestId="settings-ask-open-saved-file-in-tab-help"
        defaultState={registeredDefaultState("askOpenSavedFileInTab", settings, () =>
          onChange({ ...settings, askOpenSavedFileInTab: undefined })
        )}
      >
        <Toggle
          checked={settings.askOpenSavedFileInTab ?? true}
          onCheckedChange={(checked) => onChange({ ...settings, askOpenSavedFileInTab: checked })}
          data-testid="settings-ask-open-saved-file-in-tab"
        />
      </SettingsField>
    </div>
  );
}
