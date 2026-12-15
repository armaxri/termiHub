import { Puzzle } from "lucide-react";
import { SelectGroup, SelectItem, SelectLabel, SelectSeparator, Tooltip } from "@/components/ui";
// Direct module imports: callers' tests often stub the "@/themes" barrel.
import { resolveTheme } from "@/themes/engine";
import type { ThemeDefinition } from "@/themes/types";
import { ThemePreview } from "./ThemePreview";
import { ThemeSwatchStrip } from "./ThemeSwatchStrip";
import { buildThemeOptions } from "./themeOptions";
import "./ThemeOptionItems.css";

export interface ThemeOptionItemsProps {
  /** The user's custom themes. */
  customThemes: readonly ThemeDefinition[];
  /** Themes contributed by active theme plugins (#1996). */
  pluginThemes: readonly ThemeDefinition[];
  /** Prefix of the per-option preview and plugin-group test ids. */
  testIdPrefix: string;
}

/**
 * The theme options of a theme `Select` (#6680), shared by Settings ▸
 * Appearance and the workspace editor: each option shows its colour strip
 * (#6525) and reveals a preview on hover; plugin themes follow under a
 * "Plugins" separator with a puzzle-piece badge. Render inside a `Select`
 * wrapped in a `TooltipProvider`.
 */
export function ThemeOptionItems({
  customThemes,
  pluginThemes,
  testIdPrefix,
}: ThemeOptionItemsProps) {
  const options = buildThemeOptions(customThemes, pluginThemes);
  const own = options.filter((o) => !o.plugin);
  const plugins = options.filter((o) => o.plugin);
  const themes = [...customThemes];

  const item = (value: string, label: string, plugin: boolean) => {
    const theme = plugin
      ? (pluginThemes.find((t) => t.id === value) ?? resolveTheme(value, themes))
      : resolveTheme(value, themes);
    return (
      <Tooltip
        key={value}
        side="right"
        content={<ThemePreview theme={theme} />}
        data-testid={`${testIdPrefix}-preview-${value}`}
      >
        <SelectItem value={value}>
          <span className="theme-option">
            <ThemeSwatchStrip theme={theme} />
            {plugin && (
              <Puzzle
                className="theme-option__plugin-badge"
                width={13}
                height={13}
                aria-hidden="true"
              />
            )}
            {label}
          </span>
        </SelectItem>
      </Tooltip>
    );
  };

  return (
    <>
      {own.map((o) => item(o.value, o.label, false))}
      {plugins.length > 0 && (
        <SelectGroup data-testid={`${testIdPrefix}-plugins-group`}>
          <SelectSeparator />
          <SelectLabel>Plugins</SelectLabel>
          {plugins.map((o) => item(o.value, o.label, true))}
        </SelectGroup>
      )}
    </>
  );
}
