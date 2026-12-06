/**
 * Installed monospace fonts for the Font family picker (#6536).
 *
 * The webview cannot list system fonts: WKWebView (macOS) and WebKitGTK
 * (Linux) have no `queryLocalFonts()`, and on WebView2 it asks the user for a
 * permission first. A backend list would need a native font crate (font-kit
 * pulls in fontconfig and freetype system libraries on Linux). Instead the
 * picker offers a curated list of common terminal families and keeps the ones
 * the running webview can draw with and that really are monospace, using the
 * same canvas probe as the font warnings ({@link FontProbe}, #6525). Anything
 * else stays reachable through the free-text field.
 */

import { DEFAULT_TERMINAL_FACE } from "@/components/Terminal/terminalDefaults";
import { compareNames } from "@/utils/locale";
import { cssFamily, parseFontFamilyList, type FontProbe } from "./fontCheck";

/**
 * Monospace families worth offering: the platforms' own terminal fonts, the
 * popular programming fonts and their Nerd Font builds. Sorted by name in the
 * picker, so the order here does not matter.
 */
export const MONOSPACE_FONT_CANDIDATES: readonly string[] = [
  // macOS
  "SF Mono",
  "Menlo",
  "Monaco",
  "Andale Mono",
  "Courier",
  "PT Mono",
  // Windows
  "Cascadia Code",
  "Cascadia Mono",
  "Consolas",
  "Lucida Console",
  "Courier New",
  // Linux
  "DejaVu Sans Mono",
  "Liberation Mono",
  "Noto Sans Mono",
  "Ubuntu Mono",
  "Droid Sans Mono",
  "Nimbus Mono PS",
  "FreeMono",
  // Programming fonts
  "JetBrains Mono",
  "Fira Code",
  "Fira Mono",
  "Source Code Pro",
  "Hack",
  "Inconsolata",
  "IBM Plex Mono",
  "Roboto Mono",
  "Iosevka",
  "Iosevka Term",
  "Victor Mono",
  "Anonymous Pro",
  "Monaspace Neon",
  "Monaspace Argon",
  "Geist Mono",
  "Commit Mono",
  "Intel One Mono",
  "Space Mono",
  "Overpass Mono",
  "Input Mono",
  "Terminus",
  "Meslo LG S",
  "Meslo LG M",
  "Meslo LG L",
  // Nerd Font builds
  "MesloLGS NF",
  "MesloLGS Nerd Font Mono",
  "MesloLGM Nerd Font Mono",
  "JetBrainsMono Nerd Font Mono",
  "JetBrainsMono Nerd Font",
  "FiraCode Nerd Font Mono",
  "FiraCode Nerd Font",
  "Hack Nerd Font Mono",
  "Hack Nerd Font",
  "CaskaydiaCove Nerd Font Mono",
  "CaskaydiaCove Nerd Font",
  "SauceCodePro Nerd Font Mono",
  "DejaVuSansM Nerd Font",
  "Iosevka Nerd Font Mono",
  "UbuntuMono Nerd Font Mono",
  "BlexMono Nerd Font Mono",
  "Inconsolata Nerd Font Mono",
  "RobotoMono Nerd Font Mono",
];

/**
 * The candidates that are installed and monospace in the running webview,
 * sorted by name. The bundled default face is left out: the picker offers it
 * as its own "default" entry.
 */
export function installedMonospaceFonts(
  probe: FontProbe,
  candidates: readonly string[] = MONOSPACE_FONT_CANDIDATES
): string[] {
  const seen = new Set<string>([DEFAULT_TERMINAL_FACE.toLowerCase()]);
  const fonts: string[] = [];
  for (const family of candidates) {
    const key = family.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (probe.isAvailable(family) && probe.isMonospace(family)) fonts.push(family);
  }
  return fonts.sort(compareNames);
}

/** The CSS font list the picker writes for a chosen family. */
export function fontListFor(family: string): string {
  return cssFamily(family);
}

/**
 * The picked family a font family setting stands for: the family when the
 * setting lists exactly one and it is one of `fonts` (matched
 * case-insensitively), else `undefined` — a longer list is the user's own.
 */
export function pickedFont(
  setting: string | undefined,
  fonts: readonly string[]
): string | undefined {
  const families = parseFontFamilyList(setting);
  if (families.length !== 1) return undefined;
  const lower = families[0].toLowerCase();
  return fonts.find((f) => f.toLowerCase() === lower);
}
