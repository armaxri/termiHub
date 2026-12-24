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

/**
 * The line height the terminal really renders with for a setting (#7137).
 * xterm throws on a line height below 1, so a value from an older settings
 * file or a connection's terminal options is clamped into the accepted range;
 * a missing or non-numeric value is the default. The font preview uses the
 * same value, so it never shows a spacing the terminal cannot draw.
 */
export function terminalLineHeight(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_LINE_HEIGHT;
  return Math.min(MAX_LINE_HEIGHT, Math.max(MIN_LINE_HEIGHT, value));
}

/**
 * Retention of the default session-transcript folder (#7761): transcripts are
 * deleted after this many days, and the oldest once the folder passes the
 * size limit. Ranges match the backend clamp (`settings_number.rs`).
 */
export const DEFAULT_SESSION_LOG_RETENTION_DAYS = 30;
export const MIN_SESSION_LOG_RETENTION_DAYS = 1;
export const MAX_SESSION_LOG_RETENTION_DAYS = 3650;
/** Size limit of the default session-transcript folder, in MB (1024 = 1 GB). */
export const DEFAULT_SESSION_LOG_MAX_SIZE_MB = 1024;
export const MIN_SESSION_LOG_MAX_SIZE_MB = 10;
export const MAX_SESSION_LOG_MAX_SIZE_MB = 1048576;

/** Lines kept in the terminal scrollback. */
export const DEFAULT_SCROLLBACK = 10000;
/** Accepted scrollback range, in lines (Settings and the backend clamp). */
export const MIN_SCROLLBACK = 100;
export const MAX_SCROLLBACK = 1000000;

/**
 * The bundled default terminal face (app/src/styles/fonts.css): DejaVu Sans Mono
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
  // eslint-disable-next-line copy/copy-style -- CSS font-family quoting, not copy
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
