import { ThemeDefinition } from "./types";

/**
 * High contrast dark (#6569): white text on black for users who need stronger
 * contrast across the whole app, not only in the terminal.
 *
 * Targets, graded in `highContrastThemes.test.ts`:
 * - every text role reaches WCAG AAA (7:1) on every surface it is drawn on,
 *   including hovered and selected rows;
 * - borders, focus ring, indicators and state dots reach at least 3:1;
 * - all ANSI colours except black reach 7:1 on the terminal background, and
 *   each bright colour differs visibly from its normal colour.
 *
 * Exceptions, kept at AA or better or exempt by role:
 * - `ansiBlack` is the black itself. Programs use it for backgrounds and for
 *   "invisible" text, so it cannot contrast with a black terminal; when a
 *   program draws text in it, the terminal's minimum-contrast rule lifts it.
 * - `activityBarInactive` sits at 3:1 (WCAG 1.4.11), so the active icon stays
 *   clearly apart from it (#5192).
 * - `textDisabled` is exempt from WCAG 1.4.3 (inactive controls) and still
 *   reaches AA (4.5:1) on every surface, so a disabled label stays legible.
 *
 * `highContrast` also turns on the stronger chrome in `styles/high-contrast.css`:
 * a thicker focus ring, outlined hovered and highlighted rows, and visible
 * borders on every button.
 */
export const highContrastDarkTheme: ThemeDefinition = {
  id: "high-contrast-dark",
  name: "High contrast dark",
  colorScheme: "dark",
  highContrast: true,
  colors: {
    // Backgrounds: black and a near-black ramp. The steps are small on
    // purpose: hover and selection are shown by outlines and bars
    // (high-contrast.css), so the surfaces can stay dark enough for AAA text.
    bgPrimary: "#000000",
    bgSecondary: "#0a0a0a",
    bgTertiary: "#141414",
    bgHover: "#262626",
    bgActive: "#333333",
    bgInput: "#000000",
    bgDropdown: "#0a0a0a",

    // Activity bar
    activityBarBg: "#000000",
    activityBarActive: "#ffffff",
    // Inactive icons sit at 3:1 (WCAG 1.4.11), not AAA: the active icon must
    // stay clearly brighter (more than 3x the inactive contrast, #5192), and
    // white leaves no room above a 7:1 grey. The active item also has a bar.
    activityBarInactive: "#6b6b6b", // 3.94:1
    activityBarIndicator: "#75d6ff",

    // Sidebar
    sidebarBg: "#0a0a0a",
    sidebarHeaderBg: "#0a0a0a",

    // Tab bar
    tabBg: "#0a0a0a",
    tabActiveBg: "#000000",
    tabBorder: "#8a8a8a",

    // Text: 7:1 or more on bgActive (#333333), the lightest surface.
    textPrimary: "#ffffff", // 12.63:1 on bgActive
    textSecondary: "#e6e6e6", // 10.12:1 on bgActive
    textSecondaryOnSelection: "#e6e6e6",
    textMuted: "#d6d6d6", // 8.69:1 on bgActive
    textMutedOnSelection: "#d6d6d6",
    textDisabled: "#9e9e9e", // exempt; 4.72:1 on bgActive
    textAccent: "#8cd0ff", // 7.57:1 on bgActive
    textLink: "#9cd5ff", // 8.05:1 on bgActive

    // Borders: every border reaches 3:1 on the surfaces it separates.
    borderPrimary: "#9e9e9e",
    borderSecondary: "#8a8a8a",
    borderInput: "#c4c4c4",

    // Accent / focus: a light cyan accent carries black text (12.82:1); the
    // focus ring is yellow so it never reads as the accent or a selection.
    accentColor: "#75d6ff",
    accentHover: "#c7eeff", // 1.33:1 from the accent, black text 17.10:1
    focusBorder: "#ffcc00",
    textOnAccent: "#000000",

    // Status: 7:1 or more on every text surface.
    colorSuccess: "#7ee787",
    colorWarning: "#ffd75e",
    colorError: "#ffadad",
    colorInfo: "#8cd0ff",

    // State dots (connected is colorSuccess, #8165)
    stateConnecting: "#ffd75e",
    stateDisconnected: "#ffadad",

    // Terminal
    terminalBg: "#000000",
    terminalFg: "#ffffff",
    terminalCursor: "#ffcc00",
    terminalSelection: "rgba(117, 214, 255, 0.4)",

    // ANSI 16: 7:1 or more on black (ansiBlack excepted, see above). Bright
    // colours are lighter tints of the same hue.
    ansiBlack: "#000000",
    ansiRed: "#ff6b6b",
    ansiGreen: "#3fd95b",
    ansiYellow: "#e6cf00",
    ansiBlue: "#6cb6ff",
    ansiMagenta: "#f080f0",
    ansiCyan: "#00cccc",
    ansiWhite: "#c4c4c4",
    ansiBrightBlack: "#9e9e9e",
    ansiBrightRed: "#ffadad",
    ansiBrightGreen: "#a3f7ad",
    ansiBrightYellow: "#fff59e",
    ansiBrightBlue: "#b8deff",
    ansiBrightMagenta: "#fcc2fa",
    ansiBrightCyan: "#adfafa",
    ansiBrightWhite: "#ffffff",

    // Indicators
    colorNotice: "#ffb35c",
    broadcastAccent: "#ff9d4d",
    macroAccent: "#d2b0ff",

    // Scrollbar
    scrollbarThumb: "rgba(196, 196, 196, 0.85)",
    scrollbarThumbHover: "rgba(255, 255, 255, 0.95)",
  },

  // Selected rows: a dark blue fill, the accent bar and a full accent outline,
  // so a selection shows by shape (bar + outline) and not only by colour.
  selection: {
    bg: "#002e47",
    bgHover: "#003d5e",
    indicator: "#75d6ff",
    outline: "#75d6ff",
  },

  controls: {
    placeholder: "#c4c4c4",
    // The off track needs a 3:1 boundary against the black surfaces.
    toggleOffTrack: "#6b6b6b",
    toggleOffThumb: "#ffffff",
    secondaryButtonBorder: "#c4c4c4",
  },
};
