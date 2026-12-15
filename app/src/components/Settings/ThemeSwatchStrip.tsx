import type { ThemeColors, ThemeDefinition } from "@/themes/types";
import "./ThemeSwatchStrip.css";

/** The colours that tell themes apart at a glance, in display order. */
const STRIP_COLORS: (keyof ThemeColors)[] = [
  "bgPrimary",
  "terminalBg",
  "terminalFg",
  "accentColor",
  "ansiGreen",
  "ansiRed",
];

export interface ThemeSwatchStripProps {
  /** A fully-resolved theme (see `resolveTheme`). */
  theme: ThemeDefinition;
}

/**
 * A strip of colour chips summarising a theme, shown before each option of the
 * Appearance theme select (#6525) so themes can be told apart without opening
 * the hover preview. Decorative: the option's name carries its meaning.
 *
 * The chip fills are the theme's own colours (data, not design tokens).
 */
export function ThemeSwatchStrip({ theme }: ThemeSwatchStripProps) {
  return (
    <span className="theme-swatch-strip" aria-hidden="true" data-testid="theme-swatch-strip">
      {STRIP_COLORS.map((key) => (
        <span
          key={key}
          className="theme-swatch-strip__chip"
          style={{ backgroundColor: theme.colors[key] }}
        />
      ))}
    </span>
  );
}
