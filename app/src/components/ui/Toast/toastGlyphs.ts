import { createElement, type ReactElement } from "react";
import { BLOCKED_GLYPH } from "@/components/Sidebar/wordMark";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/**
 * The meaning glyphs a toast may draw in place of its kind's (#8561). A toast
 * about something held back (a plugin request the sandbox blocked) is a
 * warning, amber and persistent like every Blocked mark, so it draws the
 * Blocked "no" sign (`BLOCKED_GLYPH`) rather than the warning triangle, in the
 * toast and in its Recent notifications row. A stopped run draws the stop
 * square (`MEANING_ICONS.stop`), the glyph its row, its output panel and its
 * History draw for Stopped, not the info "i" (#9030).
 *
 * Only these names can be passed (`ToastOptions.glyph`), never a lucide icon:
 * a glyph means one thing everywhere, and `toastPolicy.test.ts` fails when a
 * toast call passes an `icon` or a glyph that is not one of these.
 */
export const TOAST_GLYPHS = {
  blocked: BLOCKED_GLYPH,
  stopped: MEANING_ICONS.stop,
} as const;

/** A key of {@link TOAST_GLYPHS}. */
export type ToastGlyph = keyof typeof TOAST_GLYPHS;

/** The sonner `icon` for `glyph`, drawn like the toast layer's own icons; none without one. */
export function toastGlyphIcon(glyph: ToastGlyph | undefined): { icon?: ReactElement } {
  if (!glyph) return {};
  return {
    icon: createElement(TOAST_GLYPHS[glyph], {
      className: "th-toast__icon-svg",
      "aria-hidden": true,
    }),
  };
}
