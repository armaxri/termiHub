import { useEffect, useRef } from "react";
import {
  Field,
  Input,
  NumberInput,
  Select,
  SelectItem,
  SelectSeparator,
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
import { MAX_FONT_SIZE, MIN_FONT_SIZE } from "@/services/workspaceSettings";
import { EnvVarList } from "@/components/EnvVarList/EnvVarList";
import { ENV_PLAIN_TEXT_NOTE } from "@/utils/envVars";
import type { WorkspaceSettings } from "@/types/workspace";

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
 * Editor for a workspace's settings overrides: theme, terminal font,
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
          label="Terminal and editor font family"
          // The select already says what an empty field inherits (#8544): the
          // hint only warns about an override font.
          hint={fontWarning || undefined}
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
          label="Terminal and editor font size"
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
          Added to new local shells only; running sessions are not changed. {ENV_PLAIN_TEXT_NOTE}
        </span>
        <EnvVarList
          rows={envVars}
          onChange={(next) => update({ envVars: next })}
          testIdBase="workspace-settings-env"
        />
      </div>
    </section>
  );
}
