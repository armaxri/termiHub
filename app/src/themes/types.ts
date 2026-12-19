/** All color tokens that define a termiHub theme. */
export interface ThemeColors {
  // Backgrounds
  bgPrimary: string;
  bgSecondary: string;
  bgTertiary: string;
  bgHover: string;
  bgActive: string;
  bgInput: string;
  bgDropdown: string;

  // Activity bar
  activityBarBg: string;
  activityBarActive: string;
  activityBarInactive: string;
  activityBarIndicator: string;

  // Sidebar
  sidebarBg: string;
  sidebarHeaderBg: string;

  // Tab bar
  tabBg: string;
  tabActiveBg: string;
  tabBorder: string;

  // Text
  textPrimary: string;
  textSecondary: string;
  /**
   * `textSecondary` for labels drawn on a hovered or selected row (`bgHover` /
   * `bgActive`), where plain `textSecondary` can fall below AA (#5249). Built-in
   * themes pin it; custom and plugin themes derive it like
   * `textMutedOnSelection`.
   */
  textSecondaryOnSelection: string;
  textMuted: string;
  /**
   * `textMuted` for hints drawn on a hovered or selected row (`bgHover` /
   * `bgActive`), which sit closer to the muted tone than the plain surfaces do
   * (#5200). Built-in themes pin it; custom and plugin themes derive it from
   * `textMuted` against those two row backgrounds.
   */
  textMutedOnSelection: string;
  textDisabled: string;
  textAccent: string;
  textLink: string;

  // Borders
  borderPrimary: string;
  borderSecondary: string;
  /** Boundary of inputs, selects and text areas: 3:1 on the input and the surface around it (#6154). */
  borderInput: string;

  // Accent / focus
  accentColor: string;
  accentHover: string;
  focusBorder: string;
  /**
   * Foreground for text and icons drawn on the accent surface (primary buttons,
   * checked checkboxes, active chips). Built-in themes pin it; custom and
   * plugin themes derive it from `accentColor` by WCAG contrast.
   */
  textOnAccent: string;

  /**
   * Status colors. `colorSuccess` is the one green for running, connected and
   * OK: rows, state dots, marks and the status bar (#8165). There is no
   * separate "connected" token.
   */
  colorSuccess: string;
  colorWarning: string;
  colorError: string;
  colorInfo: string;

  // State indicator dots (connected is colorSuccess, #8165)
  stateConnecting: string;
  stateDisconnected: string;

  // Terminal
  terminalBg: string;
  terminalFg: string;
  terminalCursor: string;
  terminalSelection: string;

  // Terminal ANSI (16 colors)
  ansiBlack: string;
  ansiRed: string;
  ansiGreen: string;
  ansiYellow: string;
  ansiBlue: string;
  ansiMagenta: string;
  ansiCyan: string;
  ansiWhite: string;
  ansiBrightBlack: string;
  ansiBrightRed: string;
  ansiBrightGreen: string;
  ansiBrightYellow: string;
  ansiBrightBlue: string;
  ansiBrightMagenta: string;
  ansiBrightCyan: string;
  ansiBrightWhite: string;

  // Indicators (#6154): per theme, so each reads on light surfaces too.
  /** "Update available" dots and counts. */
  colorNotice: string;
  /** Broadcast input rings, badges and the status-bar pill. */
  broadcastAccent: string;
  /** The per-tab "running automation" badge. */
  macroAccent: string;

  // Scrollbar
  scrollbarThumb: string;
  scrollbarThumbHover: string;
}

/** A complete theme definition with metadata and all color values. */
export interface ThemeDefinition {
  id: string;
  name: string;
  /** Controls the CSS `color-scheme` property so WebKit renders system UI (scrollbars, inputs) in the matching mode. */
  colorScheme: "dark" | "light";
  colors: ThemeColors;
  /**
   * For user-defined custom themes only: the id of the built-in theme this
   * theme was derived from (e.g. `"dark"`). Used as the source for per-token
   * "reset to base" in the editor and as a fallback for any missing color.
   * Absent on the built-in themes.
   */
  baseTheme?: string;
  /**
   * Optional opaque surfaces for selected rows (#5562, #5591), drawn on
   * `sidebarBg` (connection tree, file browser, plugin list) and, through
   * `secondary`, on `bgSecondary` (transfer panes). Without it, those rows
   * paint the `--bg-selected` / `--bg-selected-hover` accent tints (see
   * `styles/variables.css`) with an `accentColor` indicator bar (#5888). A theme built from a
   * fixed palette (Solarized Light and Dark) sets palette colours here, so a
   * selection never reads as a blended, off-palette grey. Built-in themes
   * only: custom and plugin themes always use the tint defaults.
   */
  selection?: ThemeSelection;
  /**
   * Optional form-control colours (#5639) for a theme whose plain tokens make
   * placeholders, off toggles or secondary buttons hard to read. Each omitted
   * entry falls back to its `variables.css` default. Built-in themes only.
   */
  controls?: ThemeControls;
  /**
   * Built-in high-contrast themes only (#6569): sets `data-contrast="high"` on
   * the document root, which turns on the stronger chrome in
   * `styles/high-contrast.css` (thicker focus ring, outlined hovered and
   * highlighted rows, a visible border on every button). Custom and plugin
   * themes never set it.
   */
  highContrast?: boolean;
}

/** Form-control colours a theme may supply in place of the plain-token defaults. */
export interface ThemeControls {
  /** Input, textarea and select placeholder text (`--input-placeholder`). */
  placeholder?: string;
  /** Off-state toggle track (`--toggle-off-track`). */
  toggleOffTrack?: string;
  /** Off-state toggle knob (`--toggle-off-thumb`). */
  toggleOffThumb?: string;
  /** Secondary button border (`--btn-secondary-border`). */
  secondaryButtonBorder?: string;
}

/** Opaque selected-row surfaces a theme may supply in place of the accent tints. */
export interface ThemeSelection {
  /** Selected row background on the sidebar (`--selected-row-bg`). */
  bg: string;
  /** Hovered selected row background on the sidebar (`--selected-row-hover-bg`). */
  bgHover: string;
  /** The 2px left bar on a selected row, on every surface (`--selected-row-indicator`). */
  indicator: string;
  /**
   * A 1px outline around the selected row (`--selected-row-outline`), for a
   * theme whose opaque `bg` sits below 3:1 against the sidebar (#5853): the
   * outline gives the row a WCAG 1.4.11 boundary. Omitted, no outline is drawn.
   */
  outline?: string;
  /**
   * Rows on a `bgSecondary` pane (the transfer view), for a theme whose
   * `bgSecondary` equals or sits too close to `bg`
   * (`--selected-row-secondary-bg` / `--selected-row-secondary-hover-bg`).
   * Omitted, those rows use `bg` / `bgHover`.
   */
  secondary?: { bg: string; bgHover: string };
}
