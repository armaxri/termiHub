import { registeredDefaultState } from "./settingDefaultRules";
import { useState } from "react";
import { AppSettings } from "@/types/connection";
import { Select, Toggle } from "@/components/ui";
import { DEFAULT_FONT_SIZE } from "@/components/Terminal/terminalDefaults";
import { useHighContrastThemeActive } from "@/components/Terminal/terminalContrast";
import { useSystemPrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { getActionAccelerator } from "@/services/keybindings";
import {
  DEFAULT_INTERFACE_ZOOM,
  MAX_INTERFACE_ZOOM,
  MIN_INTERFACE_ZOOM,
  percentToZoom,
  zoomToPercent,
  zoomToSetting,
} from "@/utils/interfaceZoom";
import {
  DEFAULT_REDUCE_MOTION,
  REDUCE_MOTION_CHOICES,
  resolveReduceMotion,
  type ReduceMotionChoice,
} from "@/utils/reduceMotion";
import { AccessibilityLinkRow } from "./AccessibilityLinkRow";
import { DefaultNumberInput } from "./DefaultNumberInput";
import { SettingsField } from "./SettingsField";
import type { SettingsUpdate } from "./GeneralSettings";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { INTERFACE_ZOOM_ANCHOR, settingAnchor } from "./settingsAnchors";

/** Visible label of each Reduce motion choice. */
export const REDUCE_MOTION_LABELS: Record<ReduceMotionChoice, string> = {
  system: "Follow system",
  on: "On",
  off: "Off",
};

/** How the hint names each terminal cursor style. */
const CURSOR_STYLE_TEXT: Record<NonNullable<AppSettings["cursorStyle"]>, string> = {
  block: "a block",
  underline: "an underline",
  bar: "a bar",
};

const MIN_ZOOM_PERCENT = zoomToPercent(MIN_INTERFACE_ZOOM);
const MAX_ZOOM_PERCENT = zoomToPercent(MAX_INTERFACE_ZOOM);
const DEFAULT_ZOOM_PERCENT = zoomToPercent(DEFAULT_INTERFACE_ZOOM);

interface AccessibilitySettingsProps {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
  visibleFields?: Set<string>;
}

/** The built-in high-contrast themes (#6569), by setting value. */
const HIGH_CONTRAST_THEME_NAMES: Record<string, string> = {
  "high-contrast-dark": "High contrast dark",
  "high-contrast-light": "High contrast light",
};

/**
 * The Theme and colors hint: names the high-contrast theme in use, or points
 * to the two high-contrast themes (#6569).
 */
function themeHint(theme: AppSettings["theme"]): string {
  const inUse = theme ? HIGH_CONTRAST_THEME_NAMES[theme] : undefined;
  if (inUse) return `You are using ${inUse}. Change the theme under Appearance.`;
  return "Every built-in theme is contrast-checked. For stronger contrast across the whole app, pick High contrast dark or High contrast light under Appearance.";
}

/**
 * Layouts where one interface size key has no natural key (#6782, #6783): said
 * plainly instead of taking a key a terminal program needs. It sits in the
 * row's "?" help, not the hint (#10213): the layout cannot be detected, so
 * every user would read it.
 */
const LAYOUT_GAP_HINT =
  "Swiss German keyboards have no natural key for Increase interface size, and French AZERTY (PC) none for Decrease interface size: use Shift with numpad + or -, the command palette, or a rebind under Keyboard shortcuts.";

/**
 * The Interface size help (#10213): "Shortcuts: Cmd+Shift+= / …", or the
 * action names where no shortcut is bound, where the terminal text size is
 * changed instead (#6754), and the layouts with a missing key.
 */
function zoomHelpText(): string {
  const keys = ["zoom-in", "zoom-out", "zoom-reset"].map(getActionAccelerator);
  const interfaceKeys = keys.every((k) => k)
    ? `Shortcuts: ${keys.join(" / ")}.`
    : "The Increase, Decrease and Reset interface size shortcuts change it too.";
  const textKeys = ["increase-terminal-text", "decrease-terminal-text", "reset-terminal-text"].map(
    getActionAccelerator
  );
  const textHint = textKeys.every((k) => k)
    ? ` ${textKeys.join(" / ")} change only the focused terminal's text size.`
    : "";
  return interfaceKeys + textHint + ` ${LAYOUT_GAP_HINT}`;
}

/**
 * Accessibility settings (#6550): the one place a user who needs
 * assistance finds every relevant control. Screen reader mode, the Reduce
 * motion override, the interface size and the stronger terminal contrast live
 * here. Cursor blink is a plain on/off, so it is a toggle here too, bound to
 * the same setting as Settings ▸ Terminal (#6559); text size, theme and cursor
 * style stay on their own pages and are shown as rows that link there.
 */
export function AccessibilitySettings({
  settings,
  onChange,
  visibleFields,
}: AccessibilitySettingsProps) {
  const systemReduced = useSystemPrefersReducedMotion();
  // A high-contrast theme always uses the 7:1 terminal floor (#6636), so the
  // toggle shows on and is locked while one is applied. The stored setting is
  // left alone and takes effect again under any other theme.
  const highContrastTheme = useHighContrastThemeActive();
  const show = (field: string) => !visibleFields || visibleFields.has(field);
  const showMotion = show("reduceMotion") || show("a11yCursorBlink") || show("a11yCursorStyle");
  const showSize = show("interfaceZoom") || show("a11yTextSize");
  const showContrast = show("strongerTerminalContrast") || show("a11yTheme");
  const [zoomError, setZoomError] = useState<string | undefined>();

  return (
    <>
      {show("screenReaderMode") && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Accessibility</SettingsSectionHeading>
          <SettingsField
            anchor={settingAnchor("screenReaderMode")}
            label="Screen reader mode"
            hint="Let screen readers such as VoiceOver, NVDA and JAWS read terminal output."
            help="Adds some rendering overhead, so turn it on only if you use a screen reader."
            hintTestId="settings-screen-reader-mode-hint"
            helpTestId="settings-screen-reader-mode-help"
            defaultState={registeredDefaultState("screenReaderMode", settings, () =>
              onChange((prev) => ({ ...prev, screenReaderMode: undefined }))
            )}
          >
            <Toggle
              checked={settings.screenReaderMode ?? false}
              onCheckedChange={(checked) =>
                onChange((prev) => ({ ...prev, screenReaderMode: checked }))
              }
              data-testid="settings-screen-reader-mode"
            />
          </SettingsField>
        </div>
      )}

      {showMotion && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Motion</SettingsSectionHeading>
          {show("reduceMotion") && (
            <SettingsField
              anchor={settingAnchor("reduceMotion")}
              label="Reduce motion"
              hint={`Your system currently asks for ${systemReduced ? "reduced" : "full"} motion.`}
              hintTestId="settings-reduce-motion-hint"
              help="Reduced motion stops animations and transitions. Follow system uses your operating system's setting; On and Off override it."
              helpTestId="settings-reduce-motion-help"
              defaultState={registeredDefaultState(
                "reduceMotion",
                settings,
                () => onChange((prev) => ({ ...prev, reduceMotion: undefined })),
                { defaultText: REDUCE_MOTION_LABELS[DEFAULT_REDUCE_MOTION] }
              )}
            >
              <Select
                value={resolveReduceMotion(settings)}
                onChange={(value) =>
                  onChange((prev) => ({ ...prev, reduceMotion: value as ReduceMotionChoice }))
                }
                options={REDUCE_MOTION_CHOICES.map((value) => ({
                  value,
                  label: REDUCE_MOTION_LABELS[value],
                }))}
                data-testid="settings-reduce-motion"
              />
            </SettingsField>
          )}
          {show("a11yCursorBlink") && (
            <SettingsField
              anchor={settingAnchor("a11yCursorBlink")}
              label="Cursor blink"
              hint="A blinking cursor can distract. The same setting as under Terminal."
              hintTestId="settings-a11y-cursor-blink-hint"
              defaultState={registeredDefaultState("a11yCursorBlink", settings, () =>
                onChange((prev) => ({ ...prev, cursorBlink: undefined }))
              )}
            >
              <Toggle
                checked={settings.cursorBlink ?? true}
                onCheckedChange={(checked) =>
                  onChange((prev) => ({ ...prev, cursorBlink: checked }))
                }
                data-testid="settings-a11y-cursor-blink"
              />
            </SettingsField>
          )}
          {show("a11yCursorStyle") && (
            <AccessibilityLinkRow
              anchor={settingAnchor("a11yCursorStyle")}
              label="Cursor style"
              hint={`The terminal cursor is ${CURSOR_STYLE_TEXT[settings.cursorStyle ?? "block"]}. Change it under Terminal.`}
              category="terminal"
              action="Terminal settings"
              data-testid="settings-a11y-cursor-style-link"
            />
          )}
        </div>
      )}

      {showSize && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Size</SettingsSectionHeading>
          {show("interfaceZoom") && (
            <SettingsField
              label="Interface size"
              anchor={INTERFACE_ZOOM_ANCHOR}
              hint={`Zoom for the whole window, from ${MIN_ZOOM_PERCENT} to ${MAX_ZOOM_PERCENT} %.`}
              hintTestId="settings-interface-zoom-hint"
              help={zoomHelpText()}
              helpTestId="settings-interface-zoom-help"
              error={zoomError}
              defaultState={registeredDefaultState(
                "interfaceZoom",
                settings,
                () => onChange((prev) => ({ ...prev, interfaceZoom: undefined })),
                { defaultText: `${DEFAULT_ZOOM_PERCENT} %` }
              )}
            >
              <DefaultNumberInput
                min={MIN_ZOOM_PERCENT}
                max={MAX_ZOOM_PERCENT}
                step={10}
                unit="%"
                value={
                  settings.interfaceZoom === undefined
                    ? undefined
                    : zoomToPercent(settings.interfaceZoom)
                }
                defaultValue={DEFAULT_ZOOM_PERCENT}
                // The spinner moves by 10 %, but any whole percentage is valid.
                validStep={1}
                // Only in-range whole percentages arrive here (#7136); a partial
                // "1" on the way to "150" shows an error instead of zooming.
                onChange={(percent) =>
                  onChange((prev) => ({
                    ...prev,
                    interfaceZoom:
                      percent === undefined ? undefined : zoomToSetting(percentToZoom(percent)),
                  }))
                }
                onErrorChange={setZoomError}
                data-testid="settings-interface-zoom"
              />
            </SettingsField>
          )}
          {show("a11yTextSize") && (
            <AccessibilityLinkRow
              anchor={settingAnchor("a11yTextSize")}
              label="Text size"
              hint={`The terminal and editor font is ${
                settings.fontSize ?? DEFAULT_FONT_SIZE
              } px. Change it, and the line height, under Appearance.`}
              category="appearance"
              action="Appearance settings"
              data-testid="settings-a11y-text-size-link"
            />
          )}
        </div>
      )}

      {showContrast && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Contrast</SettingsSectionHeading>
          {show("strongerTerminalContrast") && (
            <SettingsField
              anchor={settingAnchor("strongerTerminalContrast")}
              label="Stronger terminal contrast"
              hint={
                highContrastTheme
                  ? "Always on with a high-contrast theme: terminal text keeps at least 7:1. With other themes it follows this switch."
                  : "Raise the minimum contrast of terminal text from 3:1 to 7:1. High-contrast themes always use 7:1."
              }
              hintTestId="settings-stronger-terminal-contrast-hint"
              help="Only text that falls below the ratio is adjusted; theme colors that already pass stay as they are."
              helpTestId="settings-stronger-terminal-contrast-help"
              defaultState={registeredDefaultState("strongerTerminalContrast", settings, () =>
                onChange((prev) => ({ ...prev, strongerTerminalContrast: undefined }))
              )}
            >
              <Toggle
                checked={highContrastTheme || (settings.strongerTerminalContrast ?? false)}
                disabled={highContrastTheme}
                onCheckedChange={(checked) =>
                  onChange((prev) => ({ ...prev, strongerTerminalContrast: checked }))
                }
                data-testid="settings-stronger-terminal-contrast"
              />
            </SettingsField>
          )}
          {show("a11yTheme") && (
            <AccessibilityLinkRow
              anchor={settingAnchor("a11yTheme")}
              label="Theme and colors"
              hint={themeHint(settings.theme)}
              category="appearance"
              action="Appearance settings"
              data-testid="settings-a11y-theme-link"
            />
          )}
        </div>
      )}
    </>
  );
}
