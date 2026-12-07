import { useState } from "react";
import { Puzzle } from "lucide-react";
import { open, save } from "@/services/nativeDialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { AppSettings } from "@/types/connection";
import { useAppStore } from "@/store/appStore";
import {
  Button,
  Select,
  SelectItem,
  SelectGroup,
  SelectSeparator,
  SelectLabel,
  Tooltip,
  TooltipProvider,
  toast,
} from "@/components/ui";
import type { SelectOption } from "@/components/ui";
import {
  DEFAULT_FONT_FAMILY,
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_HEIGHT,
} from "@/components/Terminal/terminalDefaults";
import { DefaultNumberInput, formatSettingNumber, isAtDefault } from "./DefaultNumberInput";
import { SettingDefaultMarker } from "./SettingDefaultMarker";
import {
  createCustomTheme,
  customThemeId,
  customThemeSetting,
  dedupeThemeName,
  findCustomTheme,
  isCustomThemeSetting,
  parseThemeFile,
  resolveTheme,
  serializeTheme,
  themeFileName,
} from "@/themes";
import type { ThemeDefinition, ThemeImportResult } from "@/themes";
import { ThemeEditor } from "@/components/ThemeEditor/ThemeEditor";
import { ThemePreview } from "./ThemePreview";
import { ThemeSwatchStrip } from "./ThemeSwatchStrip";
import { FontPreview } from "./FontPreview";
import { fontWarnings } from "./fontCheck";
import { useFontResolution } from "./useFontResolution";
import { useInstalledMonospaceFonts } from "./useInstalledMonospaceFonts";
import { FontFamilyInput } from "./FontFamilyInput";
import { SettingsField } from "./SettingsField";
import { WorkspaceOverrideNotice } from "./WorkspaceOverrideNotice";
import {
  applyEffectiveTheme,
  resolveEffectiveSettings,
  useActiveWorkspace,
} from "@/services/workspaceSettings";
import { ConfirmDeleteDialog } from "@/components/Sidebar/ConfirmDeleteDialog";
import { useUndoableDeleteOptOut } from "@/hooks/useUndoableDeleteOptOut";
import { showUndoToast } from "@/utils/undoableDelete";
import { restoreTheme } from "./restoreTheme";
import "./AppearanceSettings.css";
import { errorMessage } from "@/utils/errorMessage";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

/** Built-in theme options, hoisted so they are not rebuilt on every render. */
const BUILTIN_THEME_OPTIONS: SelectOption[] = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  // eslint-disable-next-line copy/copy-style -- "Solarized Dark" is the theme's name
  { value: "solarized-dark", label: "Solarized Dark" },
  // eslint-disable-next-line copy/copy-style -- "Solarized Light" is the theme's name
  { value: "solarized-light", label: "Solarized Light" },
  { value: "high-contrast-dark", label: "High contrast dark" },
  { value: "high-contrast-light", label: "High contrast light" },
  { value: "system", label: "System" },
];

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

  /** The custom theme awaiting delete confirmation (#5158). */
  const [pendingDelete, setPendingDelete] = useState<ThemeDefinition | null>(null);
  const themeOptOut = useUndoableDeleteOptOut();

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
  const themeOptions: SelectOption[] = [
    ...BUILTIN_THEME_OPTIONS,
    ...customThemes.map((t) => ({ value: customThemeSetting(t.id), label: t.name })),
  ];

  const selectedCustomId = customThemeId(settings.theme);
  const selectedCustom = selectedCustomId
    ? findCustomTheme(customThemes, selectedCustomId)
    : undefined;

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

  /** Delete `deleted`, then offer a 10 s Undo that restores it (#5158). */
  const deleteTheme = (deleted: ThemeDefinition, optOut: boolean) => {
    const index = customThemes.findIndex((t) => t.id === deleted.id);
    const nextThemes = customThemes.filter((t) => t.id !== deleted.id);
    // Fall back to Dark when the theme being deleted is the active one.
    const previousTheme = settings.theme;
    const nextTheme = isCustomThemeSetting(previousTheme) ? "dark" : previousTheme;
    onChange({
      ...settings,
      customThemes: nextThemes,
      theme: nextTheme,
      ...(optOut ? { confirmUndoableDelete: false } : {}),
    });
    showUndoToast(`Theme "${deleted.name}" deleted`, {
      testId: "theme-delete-undo-toast",
      onUndo: () => {
        restoreTheme(deleted, index, previousTheme, nextTheme);
      },
    });
  };

  const handleDeleteTheme = () => {
    if (!selectedCustom) return;
    if (themeOptOut.shouldConfirm) {
      setPendingDelete(selectedCustom);
      return;
    }
    deleteTheme(selectedCustom, false);
  };

  const handleExportTheme = async () => {
    if (!selectedCustom) return;
    try {
      const filePath = await save({
        title: "Export theme",
        defaultPath: themeFileName(selectedCustom.name),
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!filePath) return; // dialog cancelled
      await writeTextFile(filePath, serializeTheme(selectedCustom));
      // toast-policy: no-in-place-surface — the export is a file on disk
      toast.success(`Theme "${selectedCustom.name}" exported`);
    } catch (err) {
      toast.error(`Failed to export theme: ${errorMessage(err)}`);
    }
  };

  const handleImportTheme = async () => {
    let filePath: string | string[] | null;
    try {
      filePath = await open({
        multiple: false,
        title: "Import theme",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
    } catch {
      return; // dialog cancelled / unavailable
    }
    if (!filePath || Array.isArray(filePath)) return;

    let text: string;
    try {
      text = await readTextFile(filePath);
    } catch (err) {
      toast.error(`Could not read theme file: ${errorMessage(err)}`);
      return;
    }

    let result: ThemeImportResult;
    try {
      result = parseThemeFile(text);
    } catch (err) {
      toast.error(`Invalid theme file: ${errorMessage(err)}`);
      return;
    }

    // Regenerate id-free name collisions with a "(2)" suffix, matching the
    // concept's import-rename behavior, then add and select the new theme.
    const name = dedupeThemeName(result.theme.name, customThemes);
    const imported: ThemeDefinition = { ...result.theme, name };
    onChange({
      ...settings,
      customThemes: [...customThemes, imported],
      theme: customThemeSetting(imported.id),
    });
    // The imported theme is applied at once; that is the confirmation (#5859).
    if (result.hadInvalidColors) {
      // toast-policy: explains-outcome — some colors fell back, which the theme alone does not say
      toast.info(`Theme "${name}" imported with fallback colors`, {
        description: "Some colors were invalid and fell back to the base theme's defaults.",
      });
    }
  };

  return (
    <div className="settings-panel__category">
      <SettingsSectionHeading>Appearance</SettingsSectionHeading>
      {show("theme") && (
        <>
          <WorkspaceOverrideNotice settingKey="theme" label="Theme" />
          <SettingsField label="Theme" hint="Application color theme.">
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
                {themeOptions.map((opt) => {
                  const theme = resolveTheme(opt.value, customThemes);
                  return (
                    <Tooltip
                      key={opt.value}
                      side="right"
                      content={<ThemePreview theme={theme} />}
                      data-testid={`appearance-theme-preview-${opt.value}`}
                    >
                      <SelectItem value={opt.value}>
                        <span className="appearance-settings__theme-option">
                          <ThemeSwatchStrip theme={theme} />
                          {opt.label}
                        </span>
                      </SelectItem>
                    </Tooltip>
                  );
                })}
                {pluginThemes.length > 0 && (
                  <SelectGroup data-testid="appearance-theme-plugins-group">
                    <SelectSeparator />
                    <SelectLabel>Plugins</SelectLabel>
                    {pluginThemes.map((theme) => (
                      <Tooltip
                        key={theme.id}
                        side="right"
                        content={<ThemePreview theme={theme} />}
                        data-testid={`appearance-theme-preview-${theme.id}`}
                      >
                        <SelectItem value={theme.id}>
                          <span className="appearance-settings__theme-option">
                            <ThemeSwatchStrip theme={theme} />
                            <Puzzle
                              className="appearance-settings__plugin-badge"
                              width={13}
                              height={13}
                              aria-hidden="true"
                            />
                            {theme.name}
                          </span>
                        </SelectItem>
                      </Tooltip>
                    ))}
                  </SelectGroup>
                )}
              </Select>
            </TooltipProvider>
          </SettingsField>
          {/* Edit, Export and Delete act on a custom theme, so they appear only
              while one is selected instead of sitting there disabled (#5561). */}
          <div className="appearance-settings__theme-actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={openNewTheme}
              data-testid="appearance-theme-new"
            >
              New theme
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleImportTheme}
              data-testid="appearance-theme-import"
            >
              Import
            </Button>
            {selectedCustom && (
              <div
                className="appearance-settings__custom-theme-actions"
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
                  Edit
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleExportTheme}
                  data-testid="appearance-theme-export"
                >
                  Export
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={handleDeleteTheme}
                  data-testid="appearance-theme-delete"
                >
                  Delete
                </Button>
              </div>
            )}
          </div>
        </>
      )}
      <ConfirmDeleteDialog
        open={pendingDelete !== null}
        message={pendingDelete ? `Delete theme “${pendingDelete.name}”?` : ""}
        dontAskAgain={themeOptOut.dontAskAgain}
        onConfirm={() => {
          const target = pendingDelete;
          setPendingDelete(null);
          if (target) deleteTheme(target, themeOptOut.take());
        }}
        onCancel={() => {
          themeOptOut.reset();
          setPendingDelete(null);
        }}
      />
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
          label="Font family"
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
              Pick an installed font or type a CSS font list. Empty uses the default chain.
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
              isDefault={!settings.fontFamily}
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
          label="Font size"
          hint="Terminal font size (8–32)."
          hintTestId="settings-font-size-hint"
          labelAccessory={
            <SettingDefaultMarker
              isDefault={isAtDefault(settings.fontSize, DEFAULT_FONT_SIZE)}
              onReset={() => onChange({ ...settings, fontSize: undefined })}
              name="Font size"
              defaultText={formatSettingNumber(DEFAULT_FONT_SIZE)}
              data-testid="settings-font-size"
            />
          }
        >
          <DefaultNumberInput
            min={8}
            max={32}
            unit="px"
            value={settings.fontSize}
            defaultValue={DEFAULT_FONT_SIZE}
            onChange={(v) => onChange({ ...settings, fontSize: v })}
            data-testid="settings-font-size"
          />
        </SettingsField>
      )}
      {show("lineHeight") && (
        <SettingsField
          label="Line height"
          hint="Terminal line height (0.8–2.0)."
          help="Use 1.0 for seamless box-drawing characters."
          helpTestId="settings-line-height-help"
          hintTestId="settings-line-height-hint"
          labelAccessory={
            <SettingDefaultMarker
              isDefault={isAtDefault(settings.lineHeight, DEFAULT_LINE_HEIGHT)}
              onReset={() => onChange({ ...settings, lineHeight: undefined })}
              name="Line height"
              defaultText={formatSettingNumber(DEFAULT_LINE_HEIGHT, 0.1)}
              data-testid="settings-line-height"
            />
          }
        >
          <DefaultNumberInput
            min={0.8}
            max={2.0}
            step={0.1}
            value={settings.lineHeight}
            defaultValue={DEFAULT_LINE_HEIGHT}
            onChange={(v) => onChange({ ...settings, lineHeight: v })}
            data-testid="settings-line-height"
          />
        </SettingsField>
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
