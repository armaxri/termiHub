import { Toggle } from "@/components/ui";
import type { AppSettings } from "@/types/connection";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { EXPERIMENTAL_SETTING_LABEL } from "@/utils/experimentalSetting";
import { LOCAL_PROGRAMS_SETTING_LABEL } from "@/utils/localProcessGate";
import { SettingsField } from "./SettingsField";
import { SettingsPageLink } from "./SettingsPageLink";
import { registeredDefaultState } from "./settingDefaultRules";

interface LocalProgramsSwitchProps {
  /** The stored "Allow automations to run local programs" setting. */
  checked: boolean;
  /** Called with the new value when the user flips the switch. */
  onCheckedChange: (checked: boolean) => void;
  /** The settings the "Default" / "Reset to default" marker reads (#8402). */
  settings: AppSettings;
  /** Turns the switch back to its default, off. */
  onReset: () => void;
}

/** The hint while experimental features are on: what the switch does. */
export const LOCAL_PROGRAMS_HINT =
  "Master switch. While off, any “Run local process” step is refused.";

/** The hint while experimental features are off: what the switch waits for (#6701). */
export const LOCAL_PROGRAMS_NEEDS_EXPERIMENTAL =
  `Needs ${EXPERIMENTAL_SETTING_LABEL}, which is off: the “Run local process” step is ` +
  "experimental. Until that is on, this switch does nothing.";

/**
 * The "Allow automations to run local programs" switch (#1857, #6178). It only
 * matters while experimental features are on, so it is disabled while they are
 * off and says so, with a link to Settings ▸ General (#6701). It used to look
 * usable and silently do nothing.
 */
export function LocalProgramsSwitch({
  checked,
  onCheckedChange,
  settings,
  onReset,
}: LocalProgramsSwitchProps) {
  const experimental = useExperimentalFeatures();

  const hint = experimental ? (
    LOCAL_PROGRAMS_HINT
  ) : (
    <>
      {LOCAL_PROGRAMS_NEEDS_EXPERIMENTAL}{" "}
      <SettingsPageLink
        to={{ category: "general" }}
        data-testid="workflow-local-process-open-general"
      >
        General settings
      </SettingsPageLink>
    </>
  );

  return (
    <SettingsField
      label={LOCAL_PROGRAMS_SETTING_LABEL}
      hint={hint}
      hintTestId="workflow-local-process-hint"
      hintVariant={experimental ? "default" : "warning"}
      defaultState={registeredDefaultState("workflowLocalProcess", settings, onReset)}
    >
      <Toggle
        checked={checked}
        disabled={!experimental}
        onCheckedChange={onCheckedChange}
        aria-label={LOCAL_PROGRAMS_SETTING_LABEL}
        data-testid="workflow-local-process-toggle"
      />
    </SettingsField>
  );
}
