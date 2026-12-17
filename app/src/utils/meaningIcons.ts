import { ChevronsRight, PanelBottom, type LucideIcon } from "lucide-react";

/**
 * Glyphs for app-wide meanings that are not a connection type (#8078). One
 * glyph means one thing: a connection-type glyph (`TYPE_ICONS` in
 * `connectionIcons.tsx`) is reserved for its type, so the generic meanings
 * below draw their own glyph from this map rather than importing one.
 *
 * - `terminal`: a terminal pane or the terminal itself (Settings ▸ Terminal,
 *   "New terminal", "Show terminal", a process that exited). Never the SSH
 *   framed `>_` or the local-shell `>_`.
 * - `command`: a palette command that has no glyph of its own.
 *
 * `meaningIcons.guard.test.ts` fails when a production file
 * imports a connection-type glyph for anything but its type.
 */
export const MEANING_ICONS = {
  terminal: PanelBottom,
  command: ChevronsRight,
} as const satisfies Record<string, LucideIcon>;

/** A key of {@link MEANING_ICONS}. */
export type IconMeaning = keyof typeof MEANING_ICONS;
