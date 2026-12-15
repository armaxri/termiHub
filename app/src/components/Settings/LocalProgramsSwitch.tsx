import { ChevronRight } from "lucide-react";
import { Button, Toggle } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { useAppStore } from "@/store/appStore";
import { EXPERIMENTAL_SETTING_LABEL } from "@/utils/experimentalSetting";
import { LOCAL_PROGRAMS_SETTING_LABEL } from "@/utils/localProcessGate";
import { SettingsField } from "./SettingsField";

interface LocalProgramsSwitchProps {
  /** The stored "Allow automations to run local programs" setting. */
  checked: boolean;
  /** Called with the new value when the user flips the switch. */
  onCheckedChange: (checked: boolean) => void;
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
export function LocalProgramsSwitch({ checked, onCheckedChange }: LocalProgramsSwitchProps) {
  const experimental = useExperimentalFeatures();
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);

  const hint = experimental ? (
    LOCAL_PROGRAMS_HINT
  ) : (
    <>
      {LOCAL_PROGRAMS_NEEDS_EXPERIMENTAL}{" "}
      <Button
        variant="ghost"
        size="xs"
        onClick={() => openSettingsTab({ category: "general" })}
        data-testid="workflow-local-process-open-general"
      >
        General settings
        <ChevronRight size={ICON_SIZE.sm} aria-hidden="true" />
      </Button>
    </>
  );

  return (
    <SettingsField
      label={LOCAL_PROGRAMS_SETTING_LABEL}
      hint={hint}
      hintTestId="workflow-local-process-hint"
      hintVariant={experimental ? "default" : "warning"}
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
