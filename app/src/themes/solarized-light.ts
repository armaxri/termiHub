import { ThemeDefinition } from "./types";

/** Solarized Light — Ethan Schoonover's Solarized palette, light variant. */
export const solarizedLightTheme: ThemeDefinition = {
  id: "solarized-light",
  name: "Solarized Light",
  colorScheme: "light",
  colors: {
    // Backgrounds — derived from the Solarized base0x monotone ramp
    bgPrimary: "#fdf6e3", // base3
    bgSecondary: "#eee8d5", // base2
    bgTertiary: "#e2dcc9",
    bgHover: "#e2dcc9",
    bgActive: "#d5cfbd",
    bgInput: "#fdf6e3",
    bgDropdown: "#fdf6e3",

    // Activity bar — #5853: base2 with dark icons, like the cream sidebar and
    // editor beside it (the dark teal bar pulled the eye to the icon column).
    // Inactive base00 3.64:1, active base03 12.25:1, bar = accentColor 4.41:1.
    activityBarBg: "#eee8d5", // base2
    activityBarActive: "#002b36", // base03
    activityBarInactive: "#657b83", // base00
    activityBarIndicator: "#1f6fa6", // accentColor

    // Sidebar — #5457: base3, like the editor, so the text levels keep their
    // contrast (on base2 they all had to collapse to near-black base02/base03).
    // The panel border (borderPrimary) separates the sidebar from the editor.
    sidebarBg: "#fdf6e3", // base3
    sidebarHeaderBg: "#fdf6e3", // base3

    // Tab bar
    tabBg: "#eee8d5",
    tabActiveBg: "#fdf6e3",
    tabBorder: "#fdf6e3",

    // Text — #5190: remapped within the canonical Solarized palette so every
    // text role reaches WCAG AA. base00/base1/#acb0a7 measured 3.64 / 2.18 /
    // 1.80:1 on the old base2 sidebar. base01 only reaches 4.39:1 on base2,
    // which the status bar and tab bar (bgSecondary / tabBg) still paint, so
    // the first canonical tone that passes everywhere is base02.
    // #5459: with the sidebar on base3, muted takes the canonical third level,
    // base01, so secondary and muted read as distinct. Surfaces that still
    // paint base2 / bgTertiary behind muted text (search bar, transfer queue,
    // badges) redirect it to textMutedOnSelection (base02).
    // Locked by contrast.test.ts, which also checks palette membership.
    textPrimary: "#002b36", // base03: 13.92:1 on sidebar, 9.64:1 on bgActive
    textSecondary: "#073642", // base02: 10.61:1 on bgSecondary / tabBg
    textSecondaryOnSelection: "#073642", // base02: 8.35:1 on bgActive
    textMuted: "#586e75", // base01: 4.99:1 on bgPrimary, sidebar and bgDropdown
    textMutedOnSelection: "#073642", // base02
    textDisabled: "#c5bfae",
    // #5399: canonical blue measured 3.00:1 on base2 (bgSecondary). Darkened
    // along its hue (mixed towards black in 1% steps) just until it reaches AA
    // on every text surface; locked by contrast.test.ts.
    textAccent: "#1e6ca4",
    // #5853: links take a little more margin (5:1, was 4.59:1 on base2): thin
    // 12-13px underlined text. Same derivation, 5:1 target.
    textLink: "#1c6599",

    // Borders
    borderPrimary: "#cac4b3",
    borderSecondary: "#eee8d5",
    borderInput: "#848479", // #6154: 3:1 on the input and around it; #8079: and on bgSecondary

    // Accent / focus
    // #5164: blue darkened (same hue) so white button text reaches AA
    // (#268bd2 measured 3.68:1). #5562: #227bba sat at 4.56:1, right on the AA
    // edge for 13px button labels, so filled buttons take a little more
    // margin: now 5.41:1, hover 6.84:1. Locked by contrast.test.ts.
    accentColor: "#1f6fa6",
    accentHover: "#155f90",
    focusBorder: "#2381c3", // #5399: blue nudged to 3:1 on bgTertiary (was 2.68:1)
    textOnAccent: "#ffffff",

    // Status — #5399: canonical green / yellow / red / blue darkened along their
    // hue just until they reach AA (4.5:1) on every text surface.
    // #5639: canonical green sat 23° of hue from the yellow, so "connected" read
    // as a warning. Success starts from green rotated to OKLCH hue 140° (same
    // lightness and chroma, #56a345), then takes the same minimal nudge.
    colorSuccess: "#3e7532", // green
    colorWarning: "#846400", // yellow
    // #10290: red also counts bgTertiary/bgHover (the outlined danger button's
    // fill), where #c42d2a measured 4.08:1.
    colorError: "#b72a27", // red
    colorInfo: "#1e6ca4", // blue

    // State dots — connected is colorSuccess (#8165).
    // #5399: nudged the same way to the 3:1 UI minimum.
    stateConnecting: "#a87f00", // yellow
    stateDisconnected: "#dc322f", // red, canonical (already 3.77:1)

    // Terminal
    terminalBg: "#fdf6e3",
    terminalFg: "#657b83",
    terminalCursor: "#657b83",
    terminalSelection: "rgba(38, 139, 210, 0.25)",

    // ANSI 16 — canonical Solarized mapping (same palette as dark variant)
    ansiBlack: "#073642", // base02
    ansiRed: "#dc322f",
    ansiGreen: "#859900",
    ansiYellow: "#b58900",
    ansiBlue: "#268bd2",
    ansiMagenta: "#d33682",
    ansiCyan: "#2aa198",
    ansiWhite: "#eee8d5", // base2
    ansiBrightBlack: "#002b36", // base03
    ansiBrightRed: "#cb4b16", // orange
    ansiBrightGreen: "#586e75", // base01
    ansiBrightYellow: "#657b83", // base00
    ansiBrightBlue: "#839496", // base0
    ansiBrightMagenta: "#6c71c4", // violet
    ansiBrightCyan: "#93a1a1", // base1
    ansiBrightWhite: "#fdf6e3", // base3

    // Scrollbar
    // Indicators (#6154): text on the status bar at 4.5:1, marks at 3:1. The
    // broadcast accent also reaches 4.5:1 on bgHover (the toolbar chip, #9459).
    colorNotice: "#9c4a00",
    broadcastAccent: "#a43e0d",
    macroAccent: "#5f63b8",

    // 3:1 against every surface it sits on (#6167; graded in tokenContrast.test.ts).
    scrollbarThumb: "rgba(7, 54, 66, 0.65)",
    scrollbarThumbHover: "rgba(7, 54, 66, 0.85)",
  },

  // #5562: an 18% accent tint over base3 painted off-palette greys (#d6e0dc
  // selected, #e7eadf hovered). Selected rows use a ramp tone with an accent
  // left bar instead. #5639: base2 was only 1.14:1 on the base3 sidebar, so
  // the bar alone marked the row; selected rows take the theme's active tone
  // (1.44:1, bar 3.47:1) and hovering one steps darker again (1.12:1).
  // #5853: no fill with base03 text on it can reach 3:1 against base3, so the
  // row takes a base01 outline (4.99:1 on the sidebar, 4.39:1 on base2 panes).
  selection: {
    bg: "#d5cfbd", // bgActive
    bgHover: "#cac4b3", // borderPrimary tone
    indicator: "#1f6fa6", // accentColor
    outline: "#586e75", // base01
    // #5591: transfer panes paint base2 (bgSecondary), so a base2 selection
    // would vanish there. Rows on those panes step up to base3, the editor
    // surface (1.14:1 against the pane, base03 text 13.92:1, bar 5.01:1),
    // and hover to the theme's hover tone like the sidebar.
    secondary: {
      bg: "#fdf6e3", // base3
      bgHover: "#e2dcc9", // bgHover
    },
  },

  // #5639: textSecondary is base02 (AA on base2 chrome), which made
  // placeholders look like entered base03 text and drew a dark, "on"-looking
  // knob on the off toggle. Placeholders take muted base01 (4.99:1 on the
  // base3 input); the off toggle a base3 knob on a base01 track (#5853: 4.99:1,
  // was base00 at 4.13:1); secondary buttons a base1 border so they read as
  // buttons.
  controls: {
    placeholder: "#586e75", // base01
    toggleOffTrack: "#586e75", // base01
    toggleOffThumb: "#fdf6e3", // base3
    secondaryButtonBorder: "#93a1a1", // base1
  },
};
