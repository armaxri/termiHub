import { useCallback, useMemo } from "react";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { AllowedPrograms } from "./AllowedPrograms";
import { ConfirmedCommands } from "./ConfirmedCommands";
import { LocalProgramsSwitch } from "./LocalProgramsSwitch";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
import { useSettingsSave } from "./settingsSave";
import { useSettingsSaveScope } from "./settingsSavedAck";

/** The setting this page saves, named in a failed save's toast (#9431). */
const ALLOWED_PROGRAMS_SETTING = "Allowed programs";

interface LocalProgramsSettingsProps {
  visibleFields?: Set<string>;
}

/**
 * Settings ▸ Automation ▸ Local programs (#6677): the switch that lets
 * automations run programs on this computer, the programs allowed without
 * asking, and the commands confirmed for imported automations. It sat under
 * Security until #6677; the setting keys are unchanged.
 */
export function LocalProgramsSettings({ visibleFields }: LocalProgramsSettingsProps) {
  const settings = useProjectedSettings();
  const saveSettings = useSettingsSave();
  const saveScope = useSettingsSaveScope();

  const show = (field: string): boolean => !visibleFields || visibleFields.has(field);

  const localProcessEnabled = settings.workflowLocalProcessEnabled ?? false;
  const localProcessAllowlist = useMemo(
    () => settings.workflowLocalProcessAllowlist ?? [],
    [settings.workflowLocalProcessAllowlist]
  );

  // Each change is applied to the freshest document when it is saved, never to
  // this render's copy: a save still in flight (experimental features turned on
  // a moment ago) would otherwise be put back, or put back this change (#7034).
  const handleToggleLocalProcess = useCallback(
    (enabled: boolean) => {
      void saveSettings((latest) => ({ ...latest, workflowLocalProcessEnabled: enabled }));
    },
    [saveSettings]
  );

  const handleRemoveAllowedProgram = useCallback(
    (program: string) => {
      void saveSettings(
        (latest) => ({
          ...latest,
          workflowLocalProcessAllowlist: (latest.workflowLocalProcessAllowlist ?? []).filter(
            (p) => p !== program
          ),
        }),
        { setting: ALLOWED_PROGRAMS_SETTING }
      );
    },
    [saveSettings]
  );

  if (!show("workflowLocalProcess")) return null;

  return (
    <div className="settings-panel__category">
      <div
        {...saveScope.scopeProps}
        {...settingAnchorProps(settingAnchor("workflowLocalProcess"))}
        className="settings-panel__section"
        data-testid="settings-local-programs"
      >
        <SettingsSectionHeading>
          Local programs run by automations
          {saveScope.mark}
        </SettingsSectionHeading>
        <p className="settings-panel__description">
          The “Run local process” step of an automation runs a program on this computer. When
          enabled, each not-yet-trusted program still requires a one-time confirmation before it can
          run; imported automations are never pre-authorized.
        </p>

        <LocalProgramsSwitch
          checked={localProcessEnabled}
          onCheckedChange={handleToggleLocalProcess}
          settings={settings}
          onReset={() => handleToggleLocalProcess(false)}
        />

        {localProcessEnabled && (
          <AllowedPrograms programs={localProcessAllowlist} onRemove={handleRemoveAllowedProgram} />
        )}
        <ConfirmedCommands />
      </div>
    </div>
  );
}
