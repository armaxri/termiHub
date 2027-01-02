import { ThemeDefinition } from "./types";

/** Solarized Dark — Ethan Schoonover's Solarized palette, dark variant. */
export const solarizedDarkTheme: ThemeDefinition = {
  id: "solarized-dark",
  name: "Solarized Dark",
  colorScheme: "dark",
  colors: {
    // Backgrounds — derived from the Solarized base0x monotone ramp
    bgPrimary: "#002b36", // base03
    bgSecondary: "#073642", // base02
    bgTertiary: "#093945", // #6154: base1 text at 4.5:1 on raised surfaces
    bgHover: "#0d3f4d",
    bgActive: "#174858",
    bgInput: "#073642",
    bgDropdown: "#073642",

    // Activity bar
    activityBarBg: "#002b36",
    activityBarActive: "#eee8d5", // base2
    activityBarInactive: "#5d737a", // base01, lifted to 3:1 (#5192)
    activityBarIndicator: "#268bd2",

    // Sidebar
    sidebarBg: "#073642",
    sidebarHeaderBg: "#073642",

    // Tab bar
    tabBg: "#073642",
    tabActiveBg: "#002b36",
    tabBorder: "#002b36",

    // Text — #5190: remapped within the canonical Solarized palette so every
    // text role reaches WCAG AA. base0/base00/base01 measured 3.16-4.11 /
    // 2.92 / 2.42:1 on the sidebar and selected rows. Each role moved up the
    // base ramp to the first canonical tone that passes on its surfaces
    // (locked by contrast.test.ts, which also checks palette membership).
    textPrimary: "#eee8d5", // base2: 8.14:1 on bgActive, 10.61:1 on sidebar
    textSecondary: "#93a1a1", // base1: 4.86:1 on bgSecondary / tabBg
    // base1 drops to 4.28:1 on bgHover; hovered/selected rows use base2.
    textSecondaryOnSelection: "#eee8d5", // base2
    textMuted: "#93a1a1", // base1: 5.61:1 on bgPrimary, 4.86:1 on sidebar
    textMutedOnSelection: "#eee8d5", // base2
    textDisabled: "#3d5862",
    // #5399: canonical blue measured 3.53:1 on base02 (sidebar). Lightened
    // along its hue (mixed towards white in 1% steps) just until it reaches AA
    // on every text surface; locked by contrast.test.ts.
    textAccent: "#4b9fda",
    // #5853: links sat at exactly 4.50:1 on base02 and read faint at 12-13px.
    // Same derivation with a 5:1 target.
    textLink: "#5ca8dd",

    // Borders
    borderPrimary: "#586e75", // base01
    borderSecondary: "#073642",
    borderInput: "#6e8890", // #6154: 3:1 on the input and around it

    // Accent / focus
    // #5164: blue darkened (same hue) so white button text reaches AA
    // (#268bd2 measured 3.68:1). Now 4.56:1, hover 5.51:1.
    accentColor: "#227bba",
    accentHover: "#176ea5",
    focusBorder: "#268bd2",
    textOnAccent: "#ffffff",

    // Status — #5399: canonical green / yellow / red / blue lightened along
    // their hue just until they reach AA (4.5:1) on every text surface.
    // #5639: success starts from green rotated clear of the yellow (OKLCH hue
    // 140°, same lightness and chroma), see solarized-light.ts.
    colorSuccess: "#60a950", // green
    colorWarning: "#bc9417", // yellow
    // #10290: red also counts bgTertiary/bgHover (the outlined danger button's
    // fill), where #e87674 measured 4.32:1.
    colorError: "#eb8886", // red
    colorInfo: "#4b9fda", // blue

    // State dots — connected is colorSuccess (#8165).
    // #5399: only red missed the 3:1 UI minimum (2.81:1).
    stateConnecting: "#b58900", // yellow, canonical
    stateDisconnected: "#de3e3b", // red, nudged to 3:1

    // Terminal
    terminalBg: "#002b36",
    terminalFg: "#839496",
    terminalCursor: "#839496",
    terminalSelection: "rgba(38, 139, 210, 0.3)",

    // ANSI 16 — canonical Solarized mapping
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
    colorNotice: "#f59e0b",
    broadcastAccent: "#f0902a",
    macroAccent: "#b48cf2",

    // 3:1 against every surface it sits on (#6167; graded in tokenContrast.test.ts).
    scrollbarThumb: "rgba(147, 161, 161, 0.75)",
    scrollbarThumbHover: "rgba(147, 161, 161, 0.95)",
  },

  // #5582: an 18% accent tint over the base02 sidebar painted an off-palette
  // blue-grey. The sidebar already is base02, so the selected row steps down
  // the ramp to base03, the same surface as the active tab and the editor,
  // and gains the canonical blue left bar of the activity bar. Hovering a
  // selected row lifts it to the theme's hover tone, as on unselected rows.
  // base2 text: 12.25:1 selected, 9.34:1 hovered. Bar: 4.08:1 on base03,
  // 3.11:1 on the hover tone, 3.53:1 against the base02 sidebar.
  // (accentColor #227bba is darkened for button labels: 3.30 / 2.51 / 2.85:1.)
  // #5853: base03 sits ~1.1:1 from the base02 sidebar, so the row takes a base0
  // outline (4.11:1 on the sidebar) as its WCAG 1.4.11 boundary.
  selection: {
    bg: "#002b36", // base03
    bgHover: "#0d3f4d", // bgHover
    indicator: "#268bd2", // blue, canonical (activityBarIndicator)
    outline: "#839496", // base0
  },
};
