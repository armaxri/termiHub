import { ThemeDefinition } from "./types";

/**
 * High contrast light (#6569): black text on white for users who need stronger
 * contrast across the whole app, not only in the terminal.
 *
 * Targets, graded in `highContrastThemes.test.ts`:
 * - every text role reaches WCAG AAA (7:1) on every surface it is drawn on,
 *   including hovered and selected rows;
 * - borders, focus ring, indicators and state dots reach at least 3:1;
 * - all ANSI colours except the two whites reach 7:1 on the terminal
 *   background, and each bright colour differs visibly from its normal colour.
 *
 * Exceptions, kept at AA or better or exempt by role:
 * - `ansiWhite` / `ansiBrightWhite` are the whites themselves. Programs use
 *   them for backgrounds, so they cannot contrast with a white terminal; when
 *   a program draws text in them, the terminal's minimum-contrast rule darkens
 *   it.
 * - Bright ANSI colours: on white, AAA leaves no room for a lighter "bright"
 *   tint (any lighter tint of these hues falls below 7:1). The bright colours
 *   therefore step darker within the same hue, which keeps them AAA and still
 *   1.4:1 or more apart from the normal colour.
 * - `activityBarInactive` sits at 3:1 (WCAG 1.4.11), so the active icon stays
 *   clearly apart from it (#5192).
 * - `textDisabled` is exempt from WCAG 1.4.3 (inactive controls) and still
 *   reaches AA (4.5:1) on every surface.
 *
 * `highContrast` also turns on the stronger chrome in `styles/high-contrast.css`.
 */
export const highContrastLightTheme: ThemeDefinition = {
  id: "high-contrast-light",
  name: "High contrast light",
  colorScheme: "light",
  highContrast: true,
  colors: {
    // Backgrounds: white and a light ramp, kept light enough for AAA text.
    bgPrimary: "#ffffff",
    bgSecondary: "#f5f5f5",
    bgTertiary: "#ededed",
    bgHover: "#e6e6e6",
    bgActive: "#dbdbdb",
    bgInput: "#ffffff",
    bgDropdown: "#ffffff",

    // Activity bar: light, with black icons and the accent bar.
    activityBarBg: "#f0f0f0",
    activityBarActive: "#000000",
    // Inactive icons sit at 3:1 (WCAG 1.4.11), not AAA: the active icon must
    // stay clearly darker (more than 3x the inactive contrast, #5192), and
    // black leaves no room below a 7:1 grey. The active item also has a bar.
    activityBarInactive: "#767676", // 3.99:1
    activityBarIndicator: "#0038a8",

    // Sidebar
    sidebarBg: "#f5f5f5",
    sidebarHeaderBg: "#f5f5f5",

    // Tab bar
    tabBg: "#ededed",
    tabActiveBg: "#ffffff",
    tabBorder: "#6e6e6e",

    // Text: 7:1 or more on bgActive (#dbdbdb), the darkest surface.
    textPrimary: "#000000",
    textSecondary: "#1f1f1f",
    textSecondaryOnSelection: "#1f1f1f",
    textMuted: "#2e2e2e",
    textMutedOnSelection: "#2e2e2e",
    textDisabled: "#595959", // exempt; AA on bgActive
    textAccent: "#00348f",
    textLink: "#002f80",

    // Borders: every border reaches 3:1 on the surfaces it separates.
    borderPrimary: "#595959",
    borderSecondary: "#6e6e6e",
    borderInput: "#3d3d3d",

    // Accent / focus: deep blue with white text; an orange focus ring so it
    // never reads as the accent or a selection.
    accentColor: "#0038a8",
    accentHover: "#002a80",
    focusBorder: "#a34400",
    textOnAccent: "#ffffff",

    // Status: 7:1 or more on every text surface.
    colorSuccess: "#004d12",
    colorWarning: "#5c3900",
    colorError: "#850016",
    colorInfo: "#00348f",

    // State dots (connected is colorSuccess, #8165)
    stateConnecting: "#5c3900",
    stateDisconnected: "#850016",

    // Terminal
    terminalBg: "#ffffff",
    terminalFg: "#000000",
    terminalCursor: "#0038a8",
    terminalSelection: "rgba(0, 56, 168, 0.25)",

    // ANSI 16: 7:1 or more on white (the whites excepted, see above).
    ansiBlack: "#000000",
    ansiRed: "#a8001c",
    ansiGreen: "#005a16",
    ansiYellow: "#6b4200",
    ansiBlue: "#0038a8",
    ansiMagenta: "#8a008a",
    ansiCyan: "#005b66",
    ansiWhite: "#e0e0e0",
    ansiBrightBlack: "#4d4d4d",
    ansiBrightRed: "#6e0012",
    ansiBrightGreen: "#003a0d",
    ansiBrightYellow: "#472c00",
    ansiBrightBlue: "#00226b",
    ansiBrightMagenta: "#5c005c",
    ansiBrightCyan: "#003a42",
    ansiBrightWhite: "#ffffff",

    // Indicators
    colorNotice: "#7a3300",
    broadcastAccent: "#8a3a00",
    macroAccent: "#5b21b6",

    // Scrollbar
    scrollbarThumb: "rgba(0, 0, 0, 0.6)",
    scrollbarThumbHover: "rgba(0, 0, 0, 0.8)",
  },

  // Selected rows: a pale blue fill, the accent bar and a full accent outline,
  // so a selection shows by shape (bar + outline) and not only by colour.
  selection: {
    bg: "#d6e4ff",
    bgHover: "#c2d6ff",
    indicator: "#0038a8",
    outline: "#0038a8",
  },

  controls: {
    placeholder: "#3d3d3d",
    toggleOffTrack: "#6e6e6e",
    toggleOffThumb: "#ffffff",
    secondaryButtonBorder: "#1f1f1f",
  },
};
