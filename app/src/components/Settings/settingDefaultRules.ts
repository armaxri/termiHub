/**
 * Which settings follow their built-in default, by registry id (#7920).
 *
 * The one place that knows a setting's stored key and default. The Settings
 * pages read their "Default" / "Reset to default" marker from it
 * ({@link registeredDefaultState}, {@link isSettingAtDefault}) and the
 * Settings search's "changed" filter reads it too ({@link changedSettingIds}),
 * so the marker and the filter cannot disagree.
 *
 * Every {@link SETTINGS_REGISTRY} entry is either here or in
 * {@link SETTINGS_WITHOUT_DEFAULT}; `settingDefaultRules.test.ts` fails when a
 * new entry is in neither.
 */
import { t } from "@/i18n/catalog";
import type { AppSettings } from "@/types/connection";
import { getPlatform, type Platform } from "@/utils/platform";
import { DEFAULT_LINE_ENDING } from "@/utils/lineEndings";
import {
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_HEIGHT,
  DEFAULT_SCROLLBACK,
  DEFAULT_SESSION_LOG_MAX_SIZE_MB,
  DEFAULT_SESSION_LOG_RETENTION_DAYS,
} from "@/components/Terminal/terminalDefaults";
import { DEFAULT_TERMINAL_BELL } from "@/components/Terminal/terminalBell";
import { DEFAULT_NEW_TERMINAL_START_FOLDER } from "@/utils/defaultShellConfig";
import { DEFAULT_STATUS_BAR_METRICS } from "@/components/StatusBar/statusBarMetrics";
import {
  DEFAULT_HIGHLIGHTING_ENABLED,
  defaultHighlightingConfig,
} from "@/services/syntaxHighlightingConfig";
import type { SettingDefaultState } from "./settingDefault";
import { defaultShellIntegrationSettings } from "./shellIntegrationEntries";
import { knownNativePluginsEnabled } from "./nativePluginGateState";

/** What a default can depend on besides the settings themselves. */
export interface SettingDefaultContext {
  platform: Platform;
  /**
   * Whether native plugins are on (#8402). The backend keeps this switch with
   * the native-plugin trust, not in {@link AppSettings}. Unset reads as off.
   */
  nativePluginsEnabled?: boolean;
}

/** The context of this app: its platform and the native-plugin switch. */
export function currentSettingDefaultContext(): SettingDefaultContext {
  return { platform: getPlatform(), nativePluginsEnabled: knownNativePluginsEnabled() };
}

/** One setting's default, as the marker and the "changed" filter need it. */
export interface SettingDefaultRule {
  /** Whether the setting currently follows its default. */
  isDefault: (settings: AppSettings, ctx: SettingDefaultContext) => boolean;
  /**
   * The default value, where the setting has a single stored one. A boolean
   * default names itself ("on"/"off") in the reset button, a number shows as
   * is, and a string default is looked up in the select's options.
   */
  defaultValue?: (ctx: SettingDefaultContext) => unknown;
}

/** Whether a stored value follows `defaultValue`: unset, or equal to it. */
function followsDefault<T>(value: T | undefined, defaultValue: T): boolean {
  return value === undefined || value === defaultValue;
}

/** Keys of {@link AppSettings} whose value is a primitive. */
type PrimitiveKey = {
  [K in keyof AppSettings]-?: NonNullable<AppSettings[K]> extends string | number | boolean
    ? K
    : never;
}[keyof AppSettings];

/** A setting stored under `key` that follows `defaultValue` while unset or equal to it. */
function valueRule<K extends PrimitiveKey>(
  key: K,
  defaultValue: NonNullable<AppSettings[K]> | ((ctx: SettingDefaultContext) => AppSettings[K])
): SettingDefaultRule {
  const resolve = (ctx: SettingDefaultContext) =>
    typeof defaultValue === "function" ? defaultValue(ctx) : defaultValue;
  return {
    isDefault: (settings, ctx) => followsDefault(settings[key], resolve(ctx)),
    defaultValue: resolve,
  };
}

/**
 * A setting that follows its default only while unset: storing the default
 * choice explicitly counts as changed, because the user picked it.
 */
function unsetRule(key: keyof AppSettings): SettingDefaultRule {
  return { isDefault: (settings) => settings[key] === undefined };
}

/** Status bar metrics follow the default while exactly the default set is shown. */
function statusBarMetricsAtDefault(settings: AppSettings): boolean {
  const shown = new Set(settings.statusBarMetrics ?? DEFAULT_STATUS_BAR_METRICS);
  return (
    shown.size === DEFAULT_STATUS_BAR_METRICS.length &&
    DEFAULT_STATUS_BAR_METRICS.every((metric) => shown.has(metric))
  );
}

/** Default history size kept in Settings ▸ Sessions. */
export const DEFAULT_SESSION_HISTORY_LIMIT = 50;

/** Default verbosity of the log file. */
export const DEFAULT_FILE_LOG_LEVEL: NonNullable<AppSettings["fileLogLevel"]> = "info";

/** Default auto-lock timeout of the master password store, in minutes. */
export const DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES = 15;

/** Default restore-last-session choice. */
export const DEFAULT_RESTORE_LAST_SESSION_MODE = "ask";

const cursorBlink = valueRule("cursorBlink", true);

/** Whether termiHub provides the X server: stored, or this platform's default. */
function providesXServer(settings: AppSettings, ctx: SettingDefaultContext): boolean {
  return settings.provideXServerAutomatically ?? ctx.platform === "windows";
}

/** The file-manager integration's defaults, mirrored from the backend. */
const SHELL_INTEGRATION_DEFAULTS = defaultShellIntegrationSettings();

/** A file-manager integration field that follows its default while unset or equal to it. */
function shellIntegrationRule<K extends "fallback" | "openInNewWindow">(
  key: K
): SettingDefaultRule {
  const defaultValue = SHELL_INTEGRATION_DEFAULTS[key];
  return {
    isDefault: (settings) => followsDefault(settings.shellIntegration?.[key], defaultValue),
    defaultValue: () => defaultValue,
  };
}
const linuxDefault = (ctx: SettingDefaultContext) => ctx.platform === "linux";

/**
 * The default of every registry entry that has one, by registry id. Two ids may
 * share a stored key (`cursorBlink` and `a11yCursorBlink` are one setting).
 */
export const SETTING_DEFAULT_RULES = {
  // General
  defaultShell: unsetRule("defaultShell"),
  newTerminalStartFolder: valueRule("newTerminalStartFolder", DEFAULT_NEW_TERMINAL_START_FOLDER),
  experimentalFeaturesEnabled: valueRule("experimentalFeaturesEnabled", false),
  fileLogLevel: valueRule("fileLogLevel", DEFAULT_FILE_LOG_LEVEL),
  showCrashReportNotice: valueRule("showCrashReportNotice", true),
  // Connection defaults
  defaultX11Forwarding: valueRule("defaultX11Forwarding", false),
  fileBrowser: valueRule("fileBrowserEnabled", true),
  // Appearance
  theme: valueRule("theme", "dark"),
  fontFamily: { isDefault: (settings) => !settings.fontFamily },
  fontSize: valueRule("fontSize", DEFAULT_FONT_SIZE),
  lineHeight: valueRule("lineHeight", DEFAULT_LINE_HEIGHT),
  // Terminal
  defaultHorizontalScrolling: valueRule("defaultHorizontalScrolling", false),
  scrollbackBuffer: valueRule("scrollbackBuffer", DEFAULT_SCROLLBACK),
  sessionLogRetentionDays: valueRule("sessionLogRetentionDays", DEFAULT_SESSION_LOG_RETENTION_DAYS),
  sessionLogMaxSizeMb: valueRule("sessionLogMaxSizeMb", DEFAULT_SESSION_LOG_MAX_SIZE_MB),
  cursorStyle: valueRule("cursorStyle", "block"),
  cursorBlink,
  defaultLineEnding: valueRule("defaultLineEnding", DEFAULT_LINE_ENDING),
  rightClickBehavior: unsetRule("rightClickBehavior"),
  copyOnSelect: valueRule("copyOnSelect", linuxDefault),
  middleClickPaste: valueRule("middleClickPaste", linuxDefault),
  terminalCommandDecorations: valueRule("terminalCommandDecorations", true),
  defaultShellIntegration: valueRule("defaultShellIntegration", false),
  terminalInlineImages: valueRule("terminalInlineImages", true),
  combineEmoji: valueRule("combineEmoji", false),
  backgroundTabOutputMark: valueRule("backgroundTabOutputMark", true),
  terminalBell: valueRule("terminalBell", DEFAULT_TERMINAL_BELL),
  // Editor
  askOpenSavedFileInTab: valueRule("askOpenSavedFileInTab", true),
  syntaxHighlighting: {
    isDefault: (settings) =>
      (settings.syntaxHighlighting ?? defaultHighlightingConfig()).enabled ===
      DEFAULT_HIGHLIGHTING_ENABLED,
    defaultValue: () => DEFAULT_HIGHLIGHTING_ENABLED,
  },
  // Accessibility
  screenReaderMode: valueRule("screenReaderMode", false),
  reduceMotion: unsetRule("reduceMotion"),
  a11yCursorBlink: cursorBlink,
  interfaceZoom: unsetRule("interfaceZoom"),
  strongerTerminalContrast: valueRule("strongerTerminalContrast", false),
  // File-manager integration
  shellIntegrationFallback: shellIntegrationRule("fallback"),
  shellIntegrationNewWindow: shellIntegrationRule("openInNewWindow"),
  // Keyboard
  terminalKeyPassthrough: valueRule("terminalKeyPassthrough", true),
  editorShortcutDelegation: valueRule("editorShortcutDelegation", true),
  remoteDesktopCommandKey: {
    // The select only shows on macOS, so elsewhere it never counts as changed.
    isDefault: (settings, ctx) =>
      ctx.platform !== "macos" || followsDefault(settings.remoteDesktopCommandKey, "ctrl"),
    defaultValue: () => "ctrl",
  },
  // Sessions
  restoreLastSessionOnStartup: {
    // While no mode is stored, the legacy boolean decides as `resolveRestoreMode`
    // does: `false` resolves to "never", anything else to the default "ask". The
    // backend writes the boolean (`true`) on every save, so `true` is no change.
    isDefault: (settings) =>
      settings.restoreLastSessionMode === undefined
        ? settings.restoreLastSessionOnStartup !== false
        : settings.restoreLastSessionMode === DEFAULT_RESTORE_LAST_SESSION_MODE,
    defaultValue: () => DEFAULT_RESTORE_LAST_SESSION_MODE,
  },
  sessionHistoryEnabled: valueRule("sessionHistoryEnabled", true),
  sessionHistoryLimit: valueRule("sessionHistoryLimit", DEFAULT_SESSION_HISTORY_LIMIT),
  showRecentSessions: valueRule("showRecentSessions", true),
  networkToolHistoryEnabled: valueRule("networkToolHistoryEnabled", true),
  // Safety prompts
  closeLiveSessionConfirm: unsetRule("closeLiveSessionConfirm"),
  shellExitTabAction: unsetRule("shellExitTabAction"),
  confirmCloseAttachedTab: valueRule("confirmCloseAttachedTab", true),
  warnMultiLinePaste: valueRule("warnMultiLinePaste", true),
  confirmUndoableDelete: valueRule("confirmUndoableDelete", true),
  warnLargePortScan: valueRule("warnLargePortScan", true),
  warnLargePingSweep: valueRule("warnLargePingSweep", true),
  // Security
  credentialAutoLockMinutes: {
    // The timeout only shows while the master password stores the passwords,
    // so in any other mode it never counts as changed.
    isDefault: (settings) =>
      settings.credentialStorageMode !== "master_password" ||
      followsDefault(settings.credentialAutoLockMinutes, DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES),
    defaultValue: () => DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES,
  },
  // Automation
  workflowLocalProcess: valueRule("workflowLocalProcessEnabled", false),
  // Plugins
  pluginUpdateCheckEnabled: valueRule("pluginUpdateCheckEnabled", false),
  frontendPluginsEnabled: valueRule("frontendPluginsEnabled", false),
  nativePluginsEnabled: {
    isDefault: (_settings, ctx) => ctx.nativePluginsEnabled !== true,
    defaultValue: () => false,
  },
  // X server
  provideXServerAutomatically: valueRule(
    "provideXServerAutomatically",
    (ctx) => ctx.platform === "windows"
  ),
  stopXServerWhenIdle: {
    // While termiHub does not provide the X server the switch shows off with no
    // marker, so it does not count as changed either.
    isDefault: (settings, ctx) =>
      !providesXServer(settings, ctx) || followsDefault(settings.stopXServerWhenIdle, true),
    defaultValue: () => true,
  },
  // Monitoring
  powerMonitoring: valueRule("powerMonitoringEnabled", true),
  monitorLocalShells: valueRule("monitorLocalShells", false),
  statusBarMetrics: { isDefault: statusBarMetricsAtDefault },
  // Updates
  updateAutoCheck: {
    isDefault: (settings) => followsDefault(settings.updates?.autoCheck, true),
    defaultValue: () => true,
  },
} satisfies Record<string, SettingDefaultRule>;

/** A registry id with a default. */
export type DefaultedSettingId = keyof typeof SETTING_DEFAULT_RULES;

/**
 * Registry entries without a single default to compare against: actions,
 * lists, links to another page, and status. The "changed" filter never lists
 * them.
 */
export const SETTINGS_WITHOUT_DEFAULT: readonly string[] = [
  "defaultUser",
  "defaultSshKeyPath",
  "a11yCursorStyle",
  "a11yTextSize",
  "a11yTheme",
  "shellIntegrationRegistration",
  "shellIntegrationEntries",
  "shellIntegrationLinux",
  "keybindings",
  "credentialStorageMode",
  "savedConnectionSecrets",
  "sharedCredentials",
  "credentialVaultBackup",
  "rdpTrustedCertificates",
  "sshTrustedHostKeys",
  "workspaceImportConfirmations",
  "fileLanguageMappings",
  "installedLanguagePackages",
  "customLanguageGrammars",
  "serialPortScanPrefixes",
  "pluginBrowse",
  "pluginInstallFromFile",
  "pluginInstallFromUrl",
  "pluginIndexUrl",
  "pluginSettings",
  "backupRestore",
  "backupOlderPasswordExport",
  "storedData",
  "storedDataLocation",
  "storedDataSessionHistory",
  "storedDataNetworkHistory",
  "storedDataSshHostKeys",
  "storedDataRdpCertificates",
  "storedDataImportedConfirmations",
  "storedDataSavedPasswords",
  "storedDataSkippedUpdate",
  "resetAllSettings",
  "importMobaxterm",
  "importPutty",
  "importSshConfig",
  "importInventory",
  "importExportConnections",
  "importExportAutomations",
  "importExportWorkspaces",
  "portableMode",
  "portableMigration",
  "schedules",
  "externalConnectionFiles",
  "trustedPublishers",
  "updateStatus",
  "aboutTermihub",
];

function ruleFor(id: string): SettingDefaultRule | undefined {
  return Object.prototype.hasOwnProperty.call(SETTING_DEFAULT_RULES, id)
    ? SETTING_DEFAULT_RULES[id as DefaultedSettingId]
    : undefined;
}

/** Whether the registry entry `id` follows its default. */
export function isSettingAtDefault(
  id: DefaultedSettingId,
  settings: AppSettings,
  ctx: SettingDefaultContext = currentSettingDefaultContext()
): boolean {
  return SETTING_DEFAULT_RULES[id].isDefault(settings, ctx);
}

/** The registry ids whose setting differs from its default, i.e. shows "Reset to default". */
export function changedSettingIds(
  settings: AppSettings,
  ctx: SettingDefaultContext = currentSettingDefaultContext()
): Set<string> {
  const changed = new Set<string>();
  for (const id of Object.keys(SETTING_DEFAULT_RULES)) {
    if (!ruleFor(id)?.isDefault(settings, ctx)) changed.add(id);
  }
  return changed;
}

/** Options for {@link registeredDefaultState}. */
export interface RegisteredDefaultOptions {
  /** The select's options; the default option's label names the default. */
  options?: readonly { value: string; label: string }[];
  /** The default as shown to the user, where neither On/Off nor an option names it. */
  defaultText?: string;
  /** Test-id prefix of the marker; see {@link SettingDefaultState.testId}. */
  testId?: string;
  /** Defaults to {@link currentSettingDefaultContext}; injected by tests. */
  ctx?: SettingDefaultContext;
}

/**
 * The marker state of the registry entry `id` for `SettingsField`'s
 * `defaultState`, read from {@link SETTING_DEFAULT_RULES}.
 */
export function registeredDefaultState(
  id: DefaultedSettingId,
  settings: AppSettings,
  onReset: () => void,
  {
    options,
    defaultText,
    testId,
    ctx = currentSettingDefaultContext(),
  }: RegisteredDefaultOptions = {}
): SettingDefaultState {
  const rule: SettingDefaultRule = SETTING_DEFAULT_RULES[id];
  const value = rule.defaultValue?.(ctx);
  const text =
    defaultText ??
    (typeof value === "boolean"
      ? t(value ? "settings.default.on" : "settings.default.off")
      : typeof value === "number"
        ? String(value)
        : options?.find((o) => o.value === value)?.label);
  return {
    isDefault: rule.isDefault(settings, ctx),
    onReset,
    defaultText: text,
    ...(testId ? { testId } : {}),
  };
}
