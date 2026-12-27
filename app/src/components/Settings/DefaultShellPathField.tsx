import { useId } from "react";
import { useShellPathCheck, shellPathProblemMessage } from "@/hooks/useShellPathCheck";
import type { AppSettings } from "@/types/connection";
import { useAppStore } from "@/store/appStore";
import { FilePathInput } from "@/components/DynamicForm/FilePathInput";
import { shellDisplayName } from "@/utils/shellLabels";
import { SettingsField } from "./SettingsField";
import type { SettingsUpdate } from "./GeneralSettings";

/** The local shell schema's path field, for its label and placeholder. */
const CUSTOM_SHELL_PATH_KEY = "customShellPath";

/** Used until the connection types have loaded. */
const FALLBACK_LABEL = "Shell executable path";
const FALLBACK_PLACEHOLDER = "/usr/local/bin/myshell";

interface DefaultShellPathFieldProps {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
}

/**
 * Settings ▸ Default shell ▸ Other shell… (#7896): the program New terminal
 * opens, typed or chosen, and checked the way a saved local-shell
 * connection's Shell executable path is checked when it connects. Label and
 * placeholder come from that connection field.
 *
 * A path that cannot start is a warning, not an error (#8240): it is saved as
 * typed and only New terminal is affected, so the field shows the amber
 * triangle hint and no red invalid border or `aria-invalid`.
 */
export function DefaultShellPathField({ settings, onChange }: DefaultShellPathFieldProps) {
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const platformDefaultShell = useAppStore((s) => s.defaultShell);
  const schemaField = useAppStore((s) =>
    s.connectionTypes
      .find((t) => t.typeId === "local")
      ?.schema.groups.flatMap((g) => g.fields)
      .find((f) => f.key === CUSTOM_SHELL_PATH_KEY)
  );
  const label = schemaField?.label ?? FALLBACK_LABEL;
  const path = settings.defaultCustomShellPath ?? "";
  const trimmed = path.trim();
  // The same check as a local-shell connection's path field (#9502).
  const problem = useShellPathCheck(path);
  const hint = !trimmed
    ? `Enter the shell's path. Until then New terminal opens ${shellDisplayName(platformDefaultShell)}.`
    : problem
      ? shellPathProblemMessage(trimmed, problem, "New terminal")
      : "The program New terminal opens. ~ and environment variables are expanded.";

  return (
    <SettingsField
      label={label}
      htmlFor={inputId}
      hint={hint}
      hintVariant={!trimmed || problem ? "warning" : "default"}
      hintTestId="settings-default-shell-path-hint"
      hintId={hintId}
    >
      <FilePathInput
        id={inputId}
        value={path}
        onChange={(value) => onChange((prev) => ({ ...prev, defaultCustomShellPath: value }))}
        placeholder={schemaField?.placeholder ?? FALLBACK_PLACEHOLDER}
        directory={false}
        browseTitle={`Select ${label}`}
        testId="settings-default-shell-path"
        aria-describedby={hintId}
      />
    </SettingsField>
  );
}
