import { registeredDefaultState, isSettingAtDefault } from "./settingDefaultRules";
import { useState } from "react";
import { AppSettings } from "@/types/connection";
import { useAppStore } from "@/store/appStore";
import { Button, Select, TooltipProvider } from "@/components/ui";
import {
  DEFAULT_FONT_FAMILY,
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_HEIGHT,
  MAX_FONT_SIZE,
  MAX_LINE_HEIGHT,
  MIN_FONT_SIZE,
  MIN_LINE_HEIGHT,
} from "@/components/Terminal/terminalDefaults";
import { DefaultNumberInput, formatSettingNumber } from "./DefaultNumberInput";
import { SettingDefaultMarker } from "./SettingDefaultMarker";
import {
  createCustomTheme,
  customThemeSetting,
  dedupeThemeName,
  isCustomThemeSetting,
  resolveTheme,
} from "@/themes";
import type { ThemeDefinition } from "@/themes";
import { ThemeEditor } from "@/components/ThemeEditor/ThemeEditor";
import { ThemeOptionItems } from "./ThemeOptionItems";
import { ThemeFileTransferField } from "./ThemeFileTransferField";
import { useThemeFileTransfer } from "./useThemeFileTransfer";
import { FontPreview } from "./FontPreview";
import { fontWarnings } from "./fontCheck";
import { useFontResolution } from "./useFontResolution";
import { useInstalledMonospaceFonts } from "./useInstalledMonospaceFonts";
import { FontFamilyInput } from "./FontFamilyInput";
import { SettingsField } from "./SettingsField";
import { BUILTIN_THEME_OPTIONS } from "./themeOptions";
import { WorkspaceOverrideNotice } from "./WorkspaceOverrideNotice";
import { ConnectionOverrideNotice } from "./ConnectionOverrideNotice";
import { SettingsPageLink } from "./SettingsPageLink";
import { INTERFACE_ZOOM_ANCHOR, settingAnchor } from "./settingsAnchors";
import {
  applyEffectiveTheme,
  resolveEffectiveSettings,
  useActiveWorkspace,
} from "@/services/workspaceSettings";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { restoreTheme } from "./restoreTheme";
import "./AppearanceSettings.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

/** Built-in ids usable as a base for a brand-new custom theme. */
const BUILTIN_BASE_IDS = new Set([
  "dark",
  "light",
  "solarized-dark",
  "solarized-light",
  "high-contrast-dark",
  "high-contrast-light",
]);

/** The default chain as readable text for the Font family hint (no CSS quotes). */
const DEFAULT_FONT_CHAIN_TEXT = DEFAULT_FONT_FAMILY.replace(/'/g, "");

interface AppearanceSettingsProps {
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
  visibleFields?: Set<string>;
}

export function AppearanceSettings({ settings, onChange, visibleFields }: AppearanceSettingsProps) {
  const show = (field: string) => !visibleFields || visibleFields.has(field);

  /** The theme currently open in the editor (new or a copy of an existing one). */
  const [editing, setEditing] = useState<ThemeDefinition | null>(null);

  const [fontSizeError, setFontSizeError] = useState<string | undefined>();
  const [lineHeightError, setLineHeightError] = useState<string | undefined>();

  /** The family the terminal really draws with, for the font warnings (#6525). */
  const fontResolution = useFontResolution(settings.fontFamily);
  const fontWarning = fontResolution ? fontWarnings(fontResolution).join(" ") : "";
  /** Installed monospace fonts for the Font family picker (#6536). */
  const installedFonts = useInstalledMonospaceFonts();

  /**
   * The font preview shows what the terminal really uses: these settings with
   * the active workspace's theme and font overrides on top (#6525).
   */
  const activeWorkspace = useActiveWorkspace();
  const previewSettings = resolveEffectiveSettings(settings, activeWorkspace?.settings);

  /** Themes contributed by active theme plugins (#1996), shown under a separator. */
  const pluginThemes = useAppStore((s) => s.pluginThemes);

  const customThemes = settings.customThemes ?? [];

  // Theme file export and import, shared with Settings ▸ Import & migration (#8914).
  const themeFiles = useThemeFileTransfer(settings, onChange);
  const { selectedCustom } = themeFiles;

  const openNewTheme = () => {
    const baseId = settings.theme && BUILTIN_BASE_IDS.has(settings.theme) ? settings.theme : "dark";
    const fresh = createCustomTheme(baseId, dedupeThemeName("Custom theme", customThemes));
    setEditing(fresh);
  };

  const openEditTheme = () => {
    if (!selectedCustom) return;
    // Edit a deep copy so live preview edits never mutate persisted state.
    setEditing({ ...selectedCustom, colors: { ...selectedCustom.colors } });
  };

  const closeEditor = () => {
    setEditing(null);
    // The editor previewed unsaved edits live; restore the persisted theme.
    applyEffectiveTheme(settings);
  };

  const handleSaveTheme = (theme: ThemeDefinition) => {
    const others = customThemes.filter((t) => t.id !== theme.id);
    const saved: ThemeDefinition = { ...theme, name: dedupeThemeName(theme.name, others) };
    const exists = customThemes.some((t) => t.id === theme.id);
    const nextThemes = exists
      ? customThemes.map((t) => (t.id === theme.id ? saved : t))
      : [...customThemes, saved];
    onChange({ ...settings, customThemes: nextThemes, theme: customThemeSetting(saved.id) });
    setEditing(null);
  };

  /**
   * Delete `deleted` and return the Undo that restores it (#5158). The shared
   * delete flow asks and shows the Undo toast (#7940); "Don't ask again" is
   * saved in the same change, so the Settings draft cannot overwrite it.
   */
  const removeTheme = (deleted: ThemeDefinition, optedOut: boolean) => {
    const index = customThemes.findIndex((t) => t.id === deleted.id);
    const nextThemes = customThemes.filter((t) => t.id !== deleted.id);
    // Switch away from the deleted theme: fall back to Dark when it is active.
    const previousTheme = settings.theme;
    const nextTheme = isCustomThemeSetting(previousTheme) ? "dark" : previousTheme;
    onChange({
      ...settings,
      customThemes: nextThemes,
      theme: nextTheme,
      ...(optedOut ? { confirmUndoableDelete: false } : {}),
    });
    return () => restoreTheme(deleted, index, previousTheme, nextTheme);
  };

  const themeDelete = useUndoableDelete<ThemeDefinition>({
    entity: "theme",
    describe: (theme) => ({ name: theme.name }),
    removal: { removeNow: removeTheme, toastTestId: "theme-delete-undo-toast" },
  });

  const handleDeleteTheme = () => {
    if (selectedCustom) themeDelete.request(selectedCustom);
  };

  return (
    <div className="settings-panel__category">
      <SettingsSectionHeading>Appearance</SettingsSectionHeading>
      {show("theme") && (
        <>
          <WorkspaceOverrideNotice settingKey="theme" label="Theme" />
          <SettingsField
            anchor={settingAnchor("theme")}
            label="Theme"
            hint="Colors of the app and the terminal."
            defaultState={registeredDefaultState(
              "theme",
              settings,
              () => onChange({ ...settings, theme: undefined }),
              // The Select sits inside a TooltipProvider, so name the marker here.
              { options: BUILTIN_THEME_OPTIONS, testId: "appearance-theme-select" }
            )}
          >
            {/* Local provider so each option can reveal a hover preview even when
                this panel renders outside the app-root TooltipProvider. */}
            <TooltipProvider>
              <Select
                data-testid="appearance-theme-select"
                value={settings.theme ?? "dark"}
                onChange={(value) =>
                  onChange({ ...settings, theme: value as AppSettings["theme"] })
                }
              >
                <ThemeOptionItems
                  customThemes={customThemes}
                  pluginThemes={pluginThemes}
                  testIdPrefix="appearance-theme"
                />
              </Select>
            </TooltipProvider>
          </SettingsField>
        </>
      )}
      {/* Not a setting, so the "changed" filter never lists it (#9434). Edit
          and Delete act on a custom theme, so they appear only while one is
          selected instead of sitting there disabled (#5561). */}
      {show("customThemes") && (
        <>
          <SettingsField
            anchor={settingAnchor("customThemes")}
            label="Custom themes"
            hint={
              selectedCustom
                ? `Make a new theme, or change or delete ${selectedCustom.name}.`
                : "Make your own colors, starting from the built-in theme in use."
            }
            actions={
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={openNewTheme}
                  data-testid="appearance-theme-new"
                >
                  New theme…
                </Button>
                {selectedCustom && (
                  // Names the theme these act on; lays out as part of the row.
                  <span
                    className="appearance-settings__custom-theme-group"
                    role="group"
                    aria-label={`Custom theme ${selectedCustom.name}`}
                    data-testid="appearance-theme-custom-actions"
                  >
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={openEditTheme}
                      data-testid="appearance-theme-edit"
                    >
                      Edit…
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={handleDeleteTheme}
                      data-testid="appearance-theme-delete"
                    >
                      Delete
                    </Button>
                  </span>
                )}
              </>
            }
          />
          {/* The same row as Import & migration's (#9145). */}
          <ThemeFileTransferField
            transfer={themeFiles}
            importTestId="appearance-theme-import"
            exportTestId="appearance-theme-export"
            emptyTestId="appearance-theme-export-empty"
          />
        </>
      )}
      {themeDelete.dialog}
      {editing && (
        <ThemeEditor
          open={editing !== null}
          initialTheme={editing}
          onSave={handleSaveTheme}
          onCancel={closeEditor}
        />
      )}
      {show("fontFamily") && (
        <WorkspaceOverrideNotice settingKey="fontFamily" label="Font family" />
      )}
      {show("fontFamily") && (
        <SettingsField
          anchor={settingAnchor("fontFamily")}
          label="Font family"
          notes={<ConnectionOverrideNotice optionKey="fontFamily" />}
          hint={
            <>
              {fontWarning && (
                <span
                  className="settings-form__hint--warning"
                  role="status"
                  data-testid="settings-font-family-warning"
                >
                  {fontWarning}
                </span>
              )}
              Terminal and editor font. Pick an installed font or type a CSS font list. Empty uses
              the default chain.
            </>
          }
          help={
            <>
              Default chain:{" "}
              <span className="appearance-settings__font-chain">{DEFAULT_FONT_CHAIN_TEXT}</span>
            </>
          }
          helpTestId="settings-font-family-help"
          hintTestId="settings-font-family-hint"
          labelAccessory={
            <SettingDefaultMarker
              isDefault={isSettingAtDefault("fontFamily", settings)}
              onReset={() => onChange({ ...settings, fontFamily: undefined })}
              name="Font family"
              data-testid="settings-font-family"
            />
          }
        >
          <FontFamilyInput
            value={settings.fontFamily}
            fonts={installedFonts}
            onChange={(v) => onChange({ ...settings, fontFamily: v })}
            data-testid="settings-font-family"
          />
        </SettingsField>
      )}
      {show("fontSize") && <WorkspaceOverrideNotice settingKey="fontSize" label="Font size" />}
      {show("fontSize") && (
        <SettingsField
          anchor={settingAnchor("fontSize")}
          label="Font size"
          notes={<ConnectionOverrideNotice optionKey="fontSize" />}
          hint={`Terminal and editor font size (${formatSettingNumber(MIN_FONT_SIZE)}–${formatSettingNumber(MAX_FONT_SIZE)}).`}
          hintTestId="settings-font-size-hint"
          error={fontSizeError}
          labelAccessory={
            <SettingDefaultMarker
              isDefault={isSettingAtDefault("fontSize", settings)}
              onReset={() => onChange({ ...settings, fontSize: undefined })}
              name="Font size"
              defaultText={formatSettingNumber(DEFAULT_FONT_SIZE)}
              data-testid="settings-font-size"
            />
          }
        >
          <DefaultNumberInput
            min={MIN_FONT_SIZE}
            max={MAX_FONT_SIZE}
            unit="px"
            value={settings.fontSize}
            defaultValue={DEFAULT_FONT_SIZE}
            onChange={(v) => onChange({ ...settings, fontSize: v })}
            onErrorChange={setFontSizeError}
            data-testid="settings-font-size"
          />
        </SettingsField>
      )}
      {show("lineHeight") && (
        <SettingsField
          anchor={settingAnchor("lineHeight")}
          label="Line height"
          notes={<ConnectionOverrideNotice optionKey="lineHeight" />}
          hint={`Terminal and editor line height (${formatSettingNumber(MIN_LINE_HEIGHT, 0.1)}–${formatSettingNumber(MAX_LINE_HEIGHT, 0.1)}).`}
          error={lineHeightError}
          help={`Use ${formatSettingNumber(1, 0.1)} for seamless box-drawing characters.`}
          helpTestId="settings-line-height-help"
          hintTestId="settings-line-height-hint"
          labelAccessory={
            <SettingDefaultMarker
              isDefault={isSettingAtDefault("lineHeight", settings)}
              onReset={() => onChange({ ...settings, lineHeight: undefined })}
              name="Line height"
              defaultText={formatSettingNumber(DEFAULT_LINE_HEIGHT, 0.1)}
              data-testid="settings-line-height"
            />
          }
        >
          <DefaultNumberInput
            min={MIN_LINE_HEIGHT}
            max={MAX_LINE_HEIGHT}
            step={0.1}
            value={settings.lineHeight}
            defaultValue={DEFAULT_LINE_HEIGHT}
            onChange={(v) => onChange({ ...settings, lineHeight: v })}
            onErrorChange={setLineHeightError}
            data-testid="settings-line-height"
          />
        </SettingsField>
      )}
      {/* Looked for here first; it lives under Accessibility (#8720). */}
      {!visibleFields && (
        <p
          className="settings-panel__description settings-panel__link-line"
          data-testid="settings-appearance-zoom-link-line"
        >
          Interface size is under Accessibility.
          <SettingsPageLink
            to={{ category: "accessibility", section: INTERFACE_ZOOM_ANCHOR }}
            data-testid="settings-appearance-zoom-link"
          >
            Open accessibility
          </SettingsPageLink>
        </p>
      )}
      {(show("fontFamily") || show("fontSize") || show("lineHeight")) && (
        <FontPreview
          fontFamily={previewSettings.fontFamily}
          fontSize={previewSettings.fontSize ?? DEFAULT_FONT_SIZE}
          lineHeight={previewSettings.lineHeight ?? DEFAULT_LINE_HEIGHT}
          theme={resolveTheme(previewSettings.theme, customThemes)}
          workspaceName={activeWorkspace?.name}
        />
      )}
    </div>
  );
}
