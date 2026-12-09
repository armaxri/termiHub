/**
 * Effective terminal defaults used when neither the tab, the connection nor the
 * app settings set a value. Shared by the terminal and the settings UI, so the
 * value Settings shows as "Default" is the one the terminal actually uses (#5554).
 */

/** Terminal font size in pixels. */
export const DEFAULT_FONT_SIZE = 14;
/** Accepted terminal font size range, in pixels (Settings, workspaces, backend clamp). */
export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 32;

/** Line height of 1.0 ensures box-drawing characters connect without gaps. */
export const DEFAULT_LINE_HEIGHT = 1.0;
/**
 * Accepted line height range. xterm rejects a line height below 1 (#7136), so
 * the minimum is 1.0; the backend clamps a saved value into the same range.
 */
export const MIN_LINE_HEIGHT = 1.0;
export const MAX_LINE_HEIGHT = 2.0;

/** Lines kept in the terminal scrollback. */
export const DEFAULT_SCROLLBACK = 10000;
/** Accepted scrollback range, in lines (Settings and the backend clamp). */
export const MIN_SCROLLBACK = 100;
export const MAX_SCROLLBACK = 1000000;

/**
 * The bundled default terminal face (src/styles/fonts.css): DejaVu Sans Mono
 * with the Nerd Font glyph sets. Its hyphen spans 42 % of the advance and its
 * colon dots match its period, so both stay legible at 1x and 1.5x (#6380).
 */
export const DEFAULT_TERMINAL_FACE = "DejaVuSansM Nerd Font Mono";

/**
 * The default terminal font stack. The bundled face leads, so every platform
 * renders the same glyphs whatever is installed; the rest only fill in for a
 * build that failed to load it. MesloLGS (Menlo's design) is no longer first:
 * its hyphen spans 86 % of the advance and, in xterm's cell floored to whole
 * device pixels, ran into its neighbours on 1x/1.5x displays (#6380).
 */
export const DEFAULT_FONT_FAMILY = [
  `'${DEFAULT_TERMINAL_FACE}'`,
  "'DejaVu Sans Mono'",
  "'MesloLGS Nerd Font Mono'",
  "'MesloLGS NF'",
  "'CaskaydiaCove Nerd Font'",
  "'FiraCode Nerd Font'",
  "'Hack Nerd Font'",
  "'Cascadia Code'",
  "'Fira Code'",
  "Menlo",
  "Monaco",
  "'Courier New'",
  "monospace",
].join(", ");

/**
 * The font list the terminal renders with for a font family setting (#6525).
 * A user list is followed by the default chain, so a family that is not
 * installed falls back to the bundled face instead of the browser's default
 * (often a proportional serif). An empty setting is the default chain itself.
 */
export function terminalFontFamily(setting: string | undefined): string {
  const list = setting?.trim().replace(/,\s*$/, "");
  return list ? `${list}, ${DEFAULT_FONT_FAMILY}` : DEFAULT_FONT_FAMILY;
}
