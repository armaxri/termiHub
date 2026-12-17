import { ThemeColors, ThemeDefinition } from "./types";
import { darkTheme } from "./dark";
import { lightTheme } from "./light";
import { solarizedDarkTheme } from "./solarized-dark";
import { solarizedLightTheme } from "./solarized-light";
import { highContrastDarkTheme } from "./high-contrast-dark";
import { highContrastLightTheme } from "./high-contrast-light";
import {
  customThemeId,
  findCustomTheme,
  isCustomThemeSetting,
  resolveCustomTheme,
} from "./customThemes";
import { findRegisteredPluginTheme, isPluginThemeSetting } from "./pluginThemes";
import { rememberBootTheme } from "./bootTheme";

/**
 * Maps camelCase ThemeColors keys to their corresponding CSS custom
 * property names (kebab-case with `--` prefix).
 */
export const COLOR_TO_CSS_VAR: Record<keyof ThemeColors, string> = {
  bgPrimary: "--bg-primary",
  bgSecondary: "--bg-secondary",
  bgTertiary: "--bg-tertiary",
  bgHover: "--bg-hover",
  bgActive: "--bg-active",
  bgInput: "--bg-input",
  bgDropdown: "--bg-dropdown",

  activityBarBg: "--activity-bar-bg",
  activityBarActive: "--activity-bar-active",
  activityBarInactive: "--activity-bar-inactive",
  activityBarIndicator: "--activity-bar-indicator",

  sidebarBg: "--sidebar-bg",
  sidebarHeaderBg: "--sidebar-header-bg",

  tabBg: "--tab-bg",
  tabActiveBg: "--tab-active-bg",
  tabBorder: "--tab-border",

  textPrimary: "--text-primary",
  textSecondary: "--text-secondary",
  textSecondaryOnSelection: "--text-secondary-on-selection",
  textMuted: "--text-muted",
  textMutedOnSelection: "--text-muted-on-selection",
  textDisabled: "--text-disabled",
  textAccent: "--text-accent",
  textLink: "--text-link",

  borderPrimary: "--border-primary",
  borderSecondary: "--border-secondary",
  borderInput: "--border-input",

  accentColor: "--accent-color",
  accentHover: "--accent-hover",
  focusBorder: "--focus-border",
  textOnAccent: "--text-on-accent",

  colorSuccess: "--color-success",
  colorWarning: "--color-warning",
  colorError: "--color-error",
  colorInfo: "--color-info",

  stateConnected: "--state-connected",
  stateConnecting: "--state-connecting",
  stateDisconnected: "--state-disconnected",

  terminalBg: "--terminal-bg",
  terminalFg: "--terminal-fg",
  terminalCursor: "--terminal-cursor",
  terminalSelection: "--terminal-selection",

  ansiBlack: "--ansi-black",
  ansiRed: "--ansi-red",
  ansiGreen: "--ansi-green",
  ansiYellow: "--ansi-yellow",
  ansiBlue: "--ansi-blue",
  ansiMagenta: "--ansi-magenta",
  ansiCyan: "--ansi-cyan",
  ansiWhite: "--ansi-white",
  ansiBrightBlack: "--ansi-bright-black",
  ansiBrightRed: "--ansi-bright-red",
  ansiBrightGreen: "--ansi-bright-green",
  ansiBrightYellow: "--ansi-bright-yellow",
  ansiBrightBlue: "--ansi-bright-blue",
  ansiBrightMagenta: "--ansi-bright-magenta",
  ansiBrightCyan: "--ansi-bright-cyan",
  ansiBrightWhite: "--ansi-bright-white",

  colorNotice: "--color-notice",
  broadcastAccent: "--broadcast-accent",
  macroAccent: "--macro-accent",

  scrollbarThumb: "--scrollbar-thumb",
  scrollbarThumbHover: "--scrollbar-thumb-hover",
};

/**
 * Elevation shadow tokens, tuned per color scheme. The dark scheme's
 * heavy dark-alpha shadows read as muddy smudges on the light theme's pale
 * surfaces, flattening depth. Light schemes therefore get softer, lower-alpha
 * shadows (and drop the dark scheme's inset white top-highlight, which is
 * meaningless on a light surface). The engine writes the set matching the active
 * theme's `colorScheme`, so every dark/light theme — built-in, solarized,
 * custom, or plugin — gets depth that reads correctly. variables.css keeps the
 * dark set as the static `:root` default for pre-engine / SSR / test rendering.
 */
const ELEVATION_SHADOWS: Record<"dark" | "light", Record<string, string>> = {
  dark: {
    "--shadow-sm": "0 1px 4px rgba(0, 0, 0, 0.5), 0 0 1px rgba(0, 0, 0, 0.3)",
    "--shadow-md": "0 4px 12px rgba(0, 0, 0, 0.3)",
    "--shadow-dropdown":
      "0 8px 28px rgba(0, 0, 0, 0.6), 0 2px 8px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.04)",
    "--shadow-overlay":
      "0 24px 64px rgba(0, 0, 0, 0.75), 0 8px 24px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.055)",
  },
  light: {
    "--shadow-sm": "0 1px 3px rgba(0, 0, 0, 0.12), 0 0 1px rgba(0, 0, 0, 0.08)",
    "--shadow-md": "0 4px 12px rgba(0, 0, 0, 0.12)",
    "--shadow-dropdown": "0 8px 28px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.1)",
    "--shadow-overlay": "0 24px 64px rgba(0, 0, 0, 0.22), 0 8px 24px rgba(0, 0, 0, 0.14)",
  },
};

/**
 * Tab drop preview tint strengths per color scheme (#7936). On a pale terminal
 * the dark-scheme washes all but vanish, so light themes tint harder.
 */
const DROP_PREVIEW_TINTS: Record<"dark" | "light", Record<string, string>> = {
  dark: {
    "--drop-preview-fill": "15%",
    "--drop-preview-edge": "50%",
    "--drop-preview-center-fill": "8%",
    "--drop-preview-center-edge": "30%",
  },
  light: {
    "--drop-preview-fill": "22%",
    "--drop-preview-edge": "75%",
    "--drop-preview-center-fill": "14%",
    "--drop-preview-center-edge": "60%",
  },
};

type ThemeChangeCallback = () => void;

let currentTheme: ThemeDefinition = darkTheme;
/** Whether the applied theme follows the OS ("System"); a preview never does. */
let followsSystem = false;
let mediaQuery: MediaQueryList | null = null;
let mediaListener: EventListener | null = null;
const changeCallbacks = new Set<ThemeChangeCallback>();
/**
 * Monotonic counter bumped every time a theme is (re-)applied. Lets consumers
 * that bake resolved colours into something CSS cannot reach (a uPlot canvas)
 * key a rebuild on it via `useSyncExternalStore`.
 */
let themeRevision = 0;

/** Bump the theme revision and run every registered change callback. */
function notifyThemeChange(): void {
  themeRevision += 1;
  for (const cb of changeCallbacks) cb();
}

/**
 * Resolve a theme setting string (`"dark"`, `"light"`, `"system"`,
 * `"custom:<id>"`, `"plugin:<pluginId>:<themeId>"`, …) to a fully-resolved
 * {@link ThemeDefinition}. Custom themes are run through
 * {@link resolveCustomTheme} so every color falls back to its base; plugin
 * themes are looked up in the runtime registry (see `pluginThemes.ts`). A
 * missing/deleted custom or plugin theme and any unknown setting fall back to
 * dark. `"system"` reads `prefers-color-scheme`, treating a missing `matchMedia`
 * (e.g. under jsdom) as light.
 */
export function resolveTheme(
  setting: string | undefined,
  customThemes: ThemeDefinition[] = []
): ThemeDefinition {
  if (setting === "light") return lightTheme;
  if (setting === "solarized-dark") return solarizedDarkTheme;
  if (setting === "solarized-light") return solarizedLightTheme;
  if (setting === "high-contrast-dark") return highContrastDarkTheme;
  if (setting === "high-contrast-light") return highContrastLightTheme;
  if (setting === "system") {
    const prefersDark =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    return prefersDark ? darkTheme : lightTheme;
  }
  if (isPluginThemeSetting(setting)) {
    // Plugin themes carry a complete, pre-validated palette, so no base
    // fallback is needed. A theme whose plugin is disabled/uninstalled is no
    // longer registered and falls back to dark.
    return findRegisteredPluginTheme(setting) ?? darkTheme;
  }
  if (isCustomThemeSetting(setting)) {
    const id = customThemeId(setting);
    const custom = id ? findCustomTheme(customThemes, id) : undefined;
    // A deleted or missing custom theme falls back to dark.
    return custom ? resolveCustomTheme(custom) : darkTheme;
  }
  return darkTheme;
}

/**
 * The selected-row CSS variables a theme sets (#5562, #5591), or `null` for
 * each one that falls back to its `variables.css` default (the accent tint,
 * an accent indicator bar; the `-secondary` pair falls back to the plain pair).
 */
export function selectionVariables(theme: ThemeDefinition): Record<string, string | null> {
  const sel = theme.selection;
  return {
    "--selected-row-bg": sel?.bg ?? null,
    "--selected-row-hover-bg": sel?.bgHover ?? null,
    "--selected-row-indicator": sel?.indicator ?? null,
    "--selected-row-outline": sel?.outline ?? null,
    "--selected-row-secondary-bg": sel?.secondary?.bg ?? null,
    "--selected-row-secondary-hover-bg": sel?.secondary?.bgHover ?? null,
  };
}

/**
 * The form-control CSS variables a theme sets (#5639), or `null` for each one
 * that falls back to its `variables.css` default (the plain tokens).
 */
export function controlVariables(theme: ThemeDefinition): Record<string, string | null> {
  const ctl = theme.controls;
  return {
    "--input-placeholder": ctl?.placeholder ?? null,
    "--toggle-off-track": ctl?.toggleOffTrack ?? null,
    "--toggle-off-thumb": ctl?.toggleOffThumb ?? null,
    "--btn-secondary-border": ctl?.secondaryButtonBorder ?? null,
  };
}

/** Write all theme colors as CSS custom properties on the document root. */
function setCssVariables(theme: ThemeDefinition): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  for (const [key, cssVar] of Object.entries(COLOR_TO_CSS_VAR)) {
    root.style.setProperty(cssVar, theme.colors[key as keyof ThemeColors]);
  }
  // Elevation shadows are tuned per color scheme: light themes get
  // softer, lower-alpha shadows so depth reads on pale surfaces. Written every
  // apply so switching light->dark (or vice versa) restores the correct set.
  for (const [token, value] of Object.entries(ELEVATION_SHADOWS[theme.colorScheme])) {
    root.style.setProperty(token, value);
  }
  for (const [token, value] of Object.entries(DROP_PREVIEW_TINTS[theme.colorScheme])) {
    root.style.setProperty(token, value);
  }
  // Selected-row surfaces (#5562, #5591): a theme's opaque palette colours,
  // or (removed) the accent-tint defaults from variables.css. Cleared on every
  // apply so switching away from such a theme restores the tints.
  // Form-control overrides (#5639) are cleared the same way.
  const overrides = { ...selectionVariables(theme), ...controlVariables(theme) };
  for (const [token, value] of Object.entries(overrides)) {
    if (value === null) root.style.removeProperty(token);
    else root.style.setProperty(token, value);
  }
  // High-contrast chrome (#6569): styles/high-contrast.css keys on this.
  if (theme.highContrast) root.dataset.contrast = "high";
  else delete root.dataset.contrast;
  // Tell WebKit which color scheme is active so system UI elements (scrollbars,
  // form controls) render in the matching dark/light style.
  root.style.colorScheme = theme.colorScheme;
}

/** Remove the current matchMedia listener if one exists. */
function removeMediaListener(): void {
  if (mediaQuery && mediaListener) {
    mediaQuery.removeEventListener("change", mediaListener);
  }
  mediaQuery = null;
  mediaListener = null;
}

/**
 * Apply a theme based on the setting value (`"dark"`, `"light"`, or
 * `"system"`). When `"system"` is chosen, a `matchMedia` listener is
 * registered that automatically re-applies the theme when the OS
 * preference changes.
 */
export function applyTheme(
  setting: string | undefined,
  customThemes: ThemeDefinition[] = []
): void {
  removeMediaListener();
  currentTheme = resolveTheme(setting, customThemes);
  followsSystem = setting === "system";
  setCssVariables(currentTheme);
  // The next window or start paints this theme before it loads (#7229).
  rememberBootTheme(setting, currentTheme);
  // Settings-driven applies (theme switch, custom-theme save, workspace
  // override) notify too, so canvas consumers recolour live.
  notifyThemeChange();

  if (setting === "system" && typeof window !== "undefined") {
    mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    mediaListener = ((e: MediaQueryListEvent) => {
      currentTheme = e.matches ? darkTheme : lightTheme;
      setCssVariables(currentTheme);
      notifyThemeChange();
    }) as EventListener;
    mediaQuery.addEventListener("change", mediaListener);
  }
}

/**
 * Apply a full theme definition directly, bypassing the settings-string
 * resolver. Used by the theme editor to render live, unsaved edits to the whole
 * app (CSS variables + open terminals) without persisting anything. The passed
 * theme is resolved through {@link resolveCustomTheme} so any missing color
 * falls back to its base. Any `"system"` media listener is torn down first;
 * restore the persisted theme afterwards with {@link applyTheme}.
 */
export function previewTheme(theme: ThemeDefinition): void {
  removeMediaListener();
  currentTheme = resolveCustomTheme(theme);
  followsSystem = false;
  setCssVariables(currentTheme);
  notifyThemeChange();
}

/**
 * Returns an xterm.js-compatible `ITheme` object derived from the
 * current theme's terminal and ANSI colors, passed through unchanged. The ANSI
 * palette is used for both foreground and background cells, so it is never
 * nudged here: text readability is enforced per cell at render time by the
 * terminal's `minimumContrastRatio` (#5191, #5309).
 */
export function getXtermTheme(): Record<string, string> {
  const c = currentTheme.colors;
  return {
    background: c.terminalBg,
    foreground: c.terminalFg,
    cursor: c.terminalCursor,
    selectionBackground: c.terminalSelection,
    black: c.ansiBlack,
    red: c.ansiRed,
    green: c.ansiGreen,
    yellow: c.ansiYellow,
    blue: c.ansiBlue,
    magenta: c.ansiMagenta,
    cyan: c.ansiCyan,
    white: c.ansiWhite,
    brightBlack: c.ansiBrightBlack,
    brightRed: c.ansiBrightRed,
    brightGreen: c.ansiBrightGreen,
    brightYellow: c.ansiBrightYellow,
    brightBlue: c.ansiBrightBlue,
    brightMagenta: c.ansiBrightMagenta,
    brightCyan: c.ansiBrightCyan,
    brightWhite: c.ansiBrightWhite,
    // xterm.js 6 draws its own scrollbar via the built-in scrollable element;
    // mirror the rest of the UI by reusing the global scrollbar tokens.
    scrollbarSliderBackground: c.scrollbarThumb,
    scrollbarSliderHoverBackground: c.scrollbarThumbHover,
    scrollbarSliderActiveBackground: c.scrollbarThumbHover,
  };
}

/** Returns the currently active ThemeDefinition. */
export function getCurrentTheme(): ThemeDefinition {
  return currentTheme;
}

/**
 * Register a callback that fires whenever the active theme is (re-)applied:
 * a settings-driven {@link applyTheme}, a {@link previewTheme} from the theme
 * editor, or an OS color-scheme change while in "system" mode. Returns an
 * unsubscribe function.
 */
export function onThemeChange(callback: ThemeChangeCallback): () => void {
  changeCallbacks.add(callback);
  return () => {
    changeCallbacks.delete(callback);
  };
}

/**
 * Whether the active theme is the "System" theme, which follows the OS color
 * scheme (#7187): the native title bar then follows the OS as well.
 */
export function themeFollowsSystem(): boolean {
  return followsSystem;
}

/** The current theme revision; changes whenever the active theme is re-applied. */
export function getThemeRevision(): number {
  return themeRevision;
}

/**
 * Clean up the matchMedia listener and all registered callbacks.
 *
 * @internal Test-only teardown; the app keeps the engine for its whole lifetime.
 */
export function dispose(): void {
  removeMediaListener();
  changeCallbacks.clear();
}
