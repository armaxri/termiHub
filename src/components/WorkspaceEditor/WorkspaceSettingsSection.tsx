import { useEffect, useRef } from "react";
import { Plus, X } from "lucide-react";

import {
  Button,
  Field,
  Input,
  NumberInput,
  Select,
  SelectItem,
  SelectSeparator,
  Tooltip,
  TooltipProvider,
} from "@/components/ui";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useAppStore } from "@/store/appStore";
import { DEFAULT_FONT_SIZE } from "@/components/Terminal/terminalDefaults";
import { ThemeOptionItems } from "@/components/Settings/ThemeOptionItems";
import { themeLabel } from "@/components/Settings/themeOptions";
import { FontFamilyInput } from "@/components/Settings/FontFamilyInput";
import { fontWarnings, parseFontFamilyList } from "@/components/Settings/fontCheck";
import { useFontResolution } from "@/components/Settings/useFontResolution";
import { useInstalledMonospaceFonts } from "@/components/Settings/useInstalledMonospaceFonts";
import {
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  envVarRowError,
  looksLikeSecretName,
} from "@/services/workspaceSettings";
import type { WorkspaceEnvVar, WorkspaceSettings } from "@/types/workspace";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Select sentinel for "no override" (Radix Select rejects an empty value). */
const INHERIT = "__inherit__";

/** How an empty override field names the global value it inherits (#6680). */
function inheritedText(value: string): string {
  return `Using global: ${value}`;
}

interface WorkspaceSettingsSectionProps {
  /** The workspace's current (unsaved) overrides. */
  value: WorkspaceSettings;
  /** Called with the edited overrides. */
  onChange: (next: WorkspaceSettings) => void;
  /**
   * Focus the default working directory field; a new value focuses it again
   * (#6757: a local shell could not start in it).
   */
  focusDefaultDirectory?: number;
}

/**
 * Editor for a workspace's settings overrides (PROD-052): theme, terminal font,
 * and defaults for new local shells. Every field is optional — leaving it empty
 * inherits the global setting. A connection's own values still win.
 */
export function WorkspaceSettingsSection({
  value,
  onChange,
  focusDefaultDirectory,
}: WorkspaceSettingsSectionProps) {
  const defaultDirRef = useRef<HTMLInputElement>(null);
  const global = useProjectedSettings();
  const customThemes = global.customThemes ?? [];
  /** Themes from active theme plugins (#1996), offered here as in Appearance. */
  const pluginThemes = useAppStore((s) => s.pluginThemes);
  /** Installed monospace fonts, the same picker Appearance uses (#6536). */
  const installedFonts = useInstalledMonospaceFonts();
  /** Warn about an override font that is missing or not monospace (#6525). */
  const fontResolution = useFontResolution(value.fontFamily);
  const fontWarning =
    value.fontFamily && fontResolution ? fontWarnings(fontResolution).join(" ") : "";

  // What each empty field inherits, so it never just says "global setting".
  const globalTheme = inheritedText(themeLabel(global.theme, customThemes, pluginThemes));
  const globalFont = inheritedText(
    parseFontFamilyList(global.fontFamily)[0] ?? "default font chain"
  );
  const globalFontSize = inheritedText(String(global.fontSize ?? DEFAULT_FONT_SIZE));
  const envVars = value.envVars ?? [];

  // A "starting directory not found" strip asked for this field (#6757).
  useEffect(() => {
    if (focusDefaultDirectory === undefined) return;
    const input = defaultDirRef.current;
    input?.scrollIntoView?.({ block: "center" });
    input?.focus();
    input?.select();
  }, [focusDefaultDirectory]);

  const update = (patch: Partial<WorkspaceSettings>) => onChange({ ...value, ...patch });
  const updateEnv = (next: WorkspaceEnvVar[]) => update({ envVars: next });
  const updateEnvRow = (index: number, patch: Partial<WorkspaceEnvVar>) =>
    updateEnv(envVars.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  return (
    <section className="workspace-settings" data-testid="workspace-settings-section">
      <div className="workspace-settings__header">
        <span className="workspace-editor__label">Workspace settings</span>
        <span className="workspace-settings__hint">
          Override global settings while this workspace is active. Empty fields use the global
          setting; a connection&apos;s own values still win.
        </span>
      </div>

      <div className="workspace-settings__grid">
        <Field label="Theme" htmlFor="ws-theme">
          {/* Local provider so each option's hover preview works wherever the
              editor renders, as in Appearance. */}
          <TooltipProvider>
            <Select
              id="ws-theme"
              value={value.theme ?? INHERIT}
              onChange={(v) => update({ theme: v === INHERIT ? undefined : v })}
              data-testid="workspace-settings-theme"
            >
              <SelectItem value={INHERIT}>{globalTheme}</SelectItem>
              <SelectSeparator />
              <ThemeOptionItems
                customThemes={customThemes}
                pluginThemes={pluginThemes}
                testIdPrefix="workspace-settings-theme"
              />
            </Select>
          </TooltipProvider>
        </Field>
        <Field
          label="Terminal font family"
          hint={fontWarning || (value.fontFamily ? undefined : globalFont)}
          hintVariant={fontWarning ? "warning" : "default"}
          hintTestId="workspace-settings-font-family-hint"
        >
          <FontFamilyInput
            value={value.fontFamily}
            fonts={installedFonts}
            defaultLabel={globalFont}
            onChange={(v) => update({ fontFamily: v })}
            data-testid="workspace-settings-font-family"
          />
        </Field>
        <Field
          label="Terminal font size"
          htmlFor="ws-font-size"
          hint={`${MIN_FONT_SIZE}–${MAX_FONT_SIZE} pixels`}
        >
          <NumberInput
            id="ws-font-size"
            min={MIN_FONT_SIZE}
            max={MAX_FONT_SIZE}
            value={value.fontSize ?? ""}
            placeholder={globalFontSize}
            onValueChange={(v) => update({ fontSize: v === "" ? undefined : v })}
            data-testid="workspace-settings-font-size"
          />
        </Field>
        <Field
          label="Default working directory"
          htmlFor="ws-default-dir"
          hint="For new local shells that do not set their own starting directory."
        >
          <Input
            ref={defaultDirRef}
            id="ws-default-dir"
            value={value.defaultWorkingDirectory ?? ""}
            placeholder="e.g. ~/projects/app"
            onChange={(e) => update({ defaultWorkingDirectory: e.target.value || undefined })}
            data-testid="workspace-settings-default-dir"
          />
        </Field>
      </div>

      <div className="workspace-settings__env">
        <span className="workspace-editor__label">Environment variables</span>
        <span className="workspace-settings__hint">
          Added to new local shells only; running sessions are not changed. Stored in plain text —
          never put passwords or tokens here.
        </span>
        {envVars.map((row, index) => {
          const error = envVarRowError(envVars, index);
          const secret = !error && looksLikeSecretName(row.key);
          return (
            <div key={index} className="workspace-settings__env-row">
              <Field
                label="Name"
                error={error ?? undefined}
                hint={
                  secret
                    ? "This looks like a secret — it would be stored in plain text."
                    : undefined
                }
                hintVariant="warning"
                data-testid={`workspace-settings-env-field-${index}`}
              >
                <Input
                  value={row.key}
                  placeholder="NAME"
                  onChange={(e) => updateEnvRow(index, { key: e.target.value })}
                  data-testid={`workspace-settings-env-key-${index}`}
                />
              </Field>
              <Field label="Value">
                <Input
                  value={row.value}
                  onChange={(e) => updateEnvRow(index, { value: e.target.value })}
                  data-testid={`workspace-settings-env-value-${index}`}
                />
              </Field>
              <Tooltip content="Remove variable" side="top">
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  className="workspace-settings__env-remove"
                  aria-label="Remove variable"
                  onClick={() => updateEnv(envVars.filter((_, i) => i !== index))}
                  data-testid={`workspace-settings-env-remove-${index}`}
                >
                  <X size={ICON_SIZE.xs} />
                </Button>
              </Tooltip>
            </div>
          );
        })}
        <div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => updateEnv([...envVars, { key: "", value: "" }])}
            data-testid="workspace-settings-env-add"
          >
            <Plus size={ICON_SIZE.xs} />
            Add variable
          </Button>
        </div>
      </div>
    </section>
  );
}
