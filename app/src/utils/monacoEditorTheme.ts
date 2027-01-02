/**
 * The parts of the Monaco editor theme that come from the active termiHub
 * theme rather than from Shiki's dark-plus / light-plus palettes (#8579).
 *
 * - The base: a high contrast app theme runs the editor on Monaco's own
 *   `hc-black` / `hc-light` base, so the editor chrome (find widget, hovers,
 *   suggest list, focus outlines) uses Monaco's high contrast rules.
 * - Find: editor find matches look like find-in-terminal matches. Both take
 *   their colours from {@link terminalSearchColors}, one implementation for one
 *   look: the current match is a solid fill in the theme's warning hue with
 *   readable text and an outline, every other match a tint outlined in that
 *   hue. Text keeps 7:1 under a high contrast theme, 4.5:1 otherwise.
 * - The find widget: the same surface and border as the terminal find bar
 *   (`--bg-secondary`, `--border-primary`), and under high contrast the
 *   theme's border and focus tokens for Monaco's contrast borders. Its option
 *   toggles take the terminal find bar's toggle colours (#10308).
 *
 * Monaco only parses hex colours, so a token that is not one is left out and
 * Monaco's default for the base stays in place.
 */

import type { ThemeDefinition } from "@/themes/types";
import { terminalSearchColors } from "@/components/Terminal/terminalSearchColors";

/** Monaco's built-in theme bases. */
type MonacoBase = "vs" | "vs-dark" | "hc-black" | "hc-light";

/** Monaco only parses hex colours (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`). */
export const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** The Monaco base for `theme`: high contrast first, then the colour scheme. */
export function getMonacoBase(
  theme: Pick<ThemeDefinition, "colorScheme" | "highContrast">
): MonacoBase {
  const light = theme.colorScheme === "light";
  if (theme.highContrast) return light ? "hc-light" : "hc-black";
  return light ? "vs" : "vs-dark";
}

/** `#rrggbb` plus a two-digit alpha for `share` (0-1). */
function withAlpha(hex: string, share: number): string {
  const alpha = Math.round(Math.min(1, Math.max(0, share)) * 255);
  return `${hex}${alpha.toString(16).padStart(2, "0")}`;
}

/**
 * Monaco colour keys for editor find and the find widget, derived from
 * `theme`'s tokens.
 *
 * Monaco 0.57 swaps the two find foreground keys in its theming rule:
 * `editor.findMatchHighlightForeground` colours the *current* match's text
 * (`.currentFindMatchInline`) and `editor.findMatchForeground` the other
 * matches'. The current match's text colour is therefore set through
 * `editor.findMatchHighlightForeground`, and the other matches keep their
 * syntax colours. `monacoEditorTheme.test.ts` pins the swap, so a Monaco
 * upgrade that fixes it fails a test instead of drawing dark text on the dim
 * tint.
 */
export function monacoThemeColors(theme: ThemeDefinition): Record<string, string> {
  const find = terminalSearchColors(theme);
  const c = theme.colors;
  const colors: Record<string, string> = {
    // The current match: solid hue, readable text, outlined in the terminal text colour.
    "editor.findMatchBackground": find.activeMatchBackground,
    "editor.findMatchHighlightForeground": find.activeMatchForeground,
    "editor.findMatchBorder": find.activeMatchBorder,
    // Other matches: the same tint as the terminal, as the hue at the tint's
    // share (Monaco needs this fill translucent so it never hides other
    // decorations); outline only when no tint keeps the text readable.
    "editor.findMatchHighlightBackground": withAlpha(find.matchBorder, find.matchTintShare ?? 0),
    "editor.findMatchHighlightBorder": find.matchBorder,
    "editorOverviewRuler.findMatchForeground": find.matchOverviewRuler,
  };

  // The find widget: the terminal find bar's surface and border.
  const widget: Record<string, string> = {
    "editorWidget.background": c.bgSecondary,
    "editorWidget.foreground": c.textPrimary,
    "editorWidget.border": c.borderPrimary,
    "widget.border": c.borderPrimary,
    // Its option toggles (match case, whole word, regex, preserve case): the
    // terminal find bar's pressed toggle, a `secondary` Button (ui.css), and
    // the hover surface under the pointer (#10308). The off and hover icon
    // colours have no Monaco key; FileEditor.css sets them.
    "inputOption.activeBackground": c.bgTertiary,
    "inputOption.activeForeground": c.textPrimary,
    "inputOption.activeBorder": theme.controls?.secondaryButtonBorder ?? c.borderPrimary,
    "inputOption.hoverBackground": c.bgHover,
  };
  if (theme.highContrast) {
    // Monaco's high contrast borders (find widget outline, focused inputs).
    widget.contrastBorder = c.borderPrimary;
    widget.contrastActiveBorder = c.focusBorder;
    widget.focusBorder = c.focusBorder;
  }
  for (const [key, value] of Object.entries(widget)) {
    if (HEX_COLOR.test(value)) colors[key] = value;
  }
  return colors;
}
