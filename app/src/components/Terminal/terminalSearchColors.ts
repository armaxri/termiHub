/**
 * Colours for find-in-terminal matches (#8493), derived from the active
 * theme's tokens so they follow every built-in, custom and plugin theme.
 *
 * - The current match is the strongest mark on screen: a solid fill in the
 *   theme's warning (amber) hue, outlined in the terminal foreground, with
 *   text in whichever terminal colour reads best on it. Its hue is never the
 *   accent/selection blue, so it cannot be mistaken for a selection.
 * - Every other match is quieter: a tint of the same hue mixed into the
 *   terminal background, outlined in that hue, with the terminal's own text
 *   colour on top.
 *
 * Text on either keeps at least 4.5:1 (7:1 under a high-contrast theme).
 * xterm.js decorations only take solid `#RRGGBB`, so every colour returned
 * here is one.
 */

import type { ThemeDefinition } from "@/themes/types";
import {
  AA_NORMAL_TEXT,
  TEXT_ON_ACCENT_DARK,
  TEXT_ON_ACCENT_LIGHT,
  contrastRatio,
  mixHex,
  toSolidHex,
} from "@/themes/contrast";

/** WCAG AAA minimum contrast for normal-size text, held under high contrast. */
export const AAA_NORMAL_TEXT = 7;

/** The decoration colours of a terminal search. */
export interface TerminalSearchColors {
  /**
   * Fill of every match but the current one; `undefined` (outline only) when
   * even the lightest tint would drop the terminal text below the target, as
   * on a theme whose own text sits near it (Solarized).
   */
  matchBackground: string | undefined;
  /**
   * Share (0-1) of the match hue in {@link matchBackground}, or `undefined`
   * with it. Lets a surface that needs a translucent fill (Monaco's editor
   * find, #8579) paint the same tint as the hue at this alpha.
   */
  matchTintShare: number | undefined;
  /** Outline of every match but the current one. */
  matchBorder: string;
  /** Overview-ruler mark of every match but the current one. */
  matchOverviewRuler: string;
  /** Fill of the current match. */
  activeMatchBackground: string;
  /** Text on the current match. */
  activeMatchForeground: string;
  /** Outline of the current match. */
  activeMatchBorder: string;
  /** Overview-ruler mark of the current match. */
  activeMatchOverviewRuler: string;
  /** The text contrast both kinds of match keep. */
  minContrast: number;
}

/** Share of the match hue mixed into the terminal background for other matches. */
const MATCH_TINT_STEPS = [0.35, 0.3, 0.25, 0.2, 0.15, 0.1];

/** The candidate with the highest contrast against `background`. */
function mostReadable(background: string, candidates: string[]): string {
  return candidates.reduce((best, c) =>
    contrastRatio(c, background) > contrastRatio(best, background) ? c : best
  );
}

/** Derive the find-in-terminal decoration colours from `theme`. */
export function terminalSearchColors(theme: ThemeDefinition): TerminalSearchColors {
  const c = theme.colors;
  const minContrast = theme.highContrast ? AAA_NORMAL_TEXT : AA_NORMAL_TEXT;
  const bg =
    toSolidHex(c.terminalBg) ??
    (theme.colorScheme === "dark" ? TEXT_ON_ACCENT_DARK : TEXT_ON_ACCENT_LIGHT);
  const fg =
    toSolidHex(c.terminalFg) ?? mostReadable(bg, [TEXT_ON_ACCENT_DARK, TEXT_ON_ACCENT_LIGHT]);
  // The match hue: the warning (amber) token, never the accent/selection blue.
  const hue =
    toSolidHex(c.colorWarning) ?? toSolidHex(c.ansiYellow) ?? toSolidHex(c.ansiBrightYellow) ?? fg;

  // The current match: a solid fill with the terminal colour that reads best
  // on it; plain black or white only when neither terminal colour does.
  let activeFg = mostReadable(hue, [bg, fg]);
  if (contrastRatio(activeFg, hue) < minContrast) {
    activeFg = mostReadable(hue, [activeFg, TEXT_ON_ACCENT_DARK, TEXT_ON_ACCENT_LIGHT]);
  }

  // Other matches: the strongest tint that keeps the terminal text readable,
  // else an outline alone, so a match never makes the text harder to read.
  const matchTintShare = MATCH_TINT_STEPS.find(
    (share) => contrastRatio(fg, mixHex(bg, hue, share)) >= minContrast
  );
  const matchBg = matchTintShare === undefined ? undefined : mixHex(bg, hue, matchTintShare);

  return {
    matchBackground: matchBg,
    matchTintShare,
    matchBorder: hue,
    matchOverviewRuler: hue,
    activeMatchBackground: hue,
    activeMatchForeground: activeFg,
    activeMatchBorder: fg,
    activeMatchOverviewRuler: fg,
    minContrast,
  };
}
