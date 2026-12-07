import { useCallback, useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { Toggle } from "@/components/ui";
import { SettingsField } from "./SettingsField";
import { AllowedPrograms } from "./AllowedPrograms";
import { ConfirmedCommands } from "./ConfirmedCommands";
import { EXPERIMENTAL_SETTING_PATH } from "@/utils/experimentalSetting";
import { LOCAL_PROGRAMS_SETTING_LABEL } from "@/utils/localProcessGate";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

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
  const updateSettings = useAppStore((s) => s.updateSettings);

  const show = (field: string): boolean => !visibleFields || visibleFields.has(field);

  const localProcessEnabled = settings.workflowLocalProcessEnabled ?? false;
  const localProcessAllowlist = useMemo(
    () => settings.workflowLocalProcessAllowlist ?? [],
    [settings.workflowLocalProcessAllowlist]
  );

  const handleToggleLocalProcess = useCallback(
    (enabled: boolean) => {
      void updateSettings({ ...settings, workflowLocalProcessEnabled: enabled });
    },
    [settings, updateSettings]
  );

  const handleRemoveAllowedProgram = useCallback(
    (program: string) => {
      const next = localProcessAllowlist.filter((p) => p !== program);
      void updateSettings({ ...settings, workflowLocalProcessAllowlist: next });
    },
    [settings, updateSettings, localProcessAllowlist]
  );

  if (!show("workflowLocalProcess")) return null;

  return (
    <div className="settings-panel__category">
      <div className="settings-panel__section" data-testid="settings-local-programs">
        <SettingsSectionHeading>Local programs run by automations</SettingsSectionHeading>
        <p className="settings-panel__description">
          The “Run local process” step of an automation runs a program on this computer. This is off
          by default. When enabled, each not-yet-trusted program still requires a one-time
          confirmation before it can run; imported automations are never pre-authorized.
        </p>

        <SettingsField
          label={LOCAL_PROGRAMS_SETTING_LABEL}
          hint={`Master switch. While off, any “Run local process” step is refused. The step is experimental: ${EXPERIMENTAL_SETTING_PATH} must be on too.`}
        >
          <Toggle
            checked={localProcessEnabled}
            onCheckedChange={handleToggleLocalProcess}
            aria-label={LOCAL_PROGRAMS_SETTING_LABEL}
            data-testid="workflow-local-process-toggle"
          />
        </SettingsField>

        {localProcessEnabled && (
          <AllowedPrograms programs={localProcessAllowlist} onRemove={handleRemoveAllowedProgram} />
        )}
        <ConfirmedCommands />
      </div>
    </div>
  );
}
