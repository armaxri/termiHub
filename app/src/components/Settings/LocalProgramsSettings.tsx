import { useCallback, useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { AllowedPrograms } from "./AllowedPrograms";
import { ConfirmedCommands } from "./ConfirmedCommands";
import { LocalProgramsSwitch } from "./LocalProgramsSwitch";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";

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
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);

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
      void updateSettingsWith((latest) => ({ ...latest, workflowLocalProcessEnabled: enabled }));
    },
    [updateSettingsWith]
  );

  const handleRemoveAllowedProgram = useCallback(
    (program: string) => {
      void updateSettingsWith((latest) => ({
        ...latest,
        workflowLocalProcessAllowlist: (latest.workflowLocalProcessAllowlist ?? []).filter(
          (p) => p !== program
        ),
      }));
    },
    [updateSettingsWith]
  );

  if (!show("workflowLocalProcess")) return null;

  return (
    <div className="settings-panel__category">
      <div
        {...settingAnchorProps(settingAnchor("workflowLocalProcess"))}
        className="settings-panel__section"
        data-testid="settings-local-programs"
      >
        <SettingsSectionHeading>Local programs run by automations</SettingsSectionHeading>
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
