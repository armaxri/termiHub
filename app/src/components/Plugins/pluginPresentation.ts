/**
 * Presentation helpers shared by the Plugin Manager UI (#1997).
 *
 * Pure mappings from the plugin data model ({@link InstalledPlugin} and friends)
 * to icons, labels, and plain-language descriptions used by the sidebar list,
 * the detail panel, and the install dialog. Keeping these here (rather than
 * inline in the components) makes them unit-testable and keeps a single source
 * of truth for how a plugin's type/permissions/state are surfaced.
 */
import type { LucideIcon } from "lucide-react";
import {
  Binary,
  KeyRound,
  LayoutDashboard,
  Network,
  Palette,
  Puzzle,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
} from "lucide-react";
import type {
  InstalledPlugin,
  PluginExtensions,
  PluginManifest,
  PluginPermission,
  PluginState,
  PluginTrustInfo,
  ResolvedFilesystemPath,
} from "@/types/plugin";
import { BLOCKED_WORD, blockedMark } from "@/components/Sidebar/wordMark";
import { t, tf } from "@/i18n/catalog";
import { updateCount, type AttentionTone } from "@/utils/attention";
import { rowTooltip } from "@/utils/rowTooltip";

/**
 * Coarse visual state of a plugin's status dot. `waiting` is a plugin that is
 * switched on but held back by a Settings ▸ Plugins switch or trust step
 * (#6922): it is neither running nor broken.
 */
export type PluginDotState = "enabled" | "disabled" | "error" | "waiting";

/**
 * What a plugin the user switched on still waits for before it runs (#6922):
 *
 * - `nativeOff` — the global "Enable native plugins" switch is off;
 * - `nativeUntrusted` — native plugins are on, but this plugin is not trusted
 *   for its current library and access;
 * - `frontendOff` — a JavaScript plugin while "Enable frontend (JavaScript)
 *   plugins" is off, so nothing of it is loaded.
 */
export type PluginGateWait = "nativeOff" | "nativeUntrusted" | "frontendOff";

/**
 * A plugin's state as the Plugins view shows it: the backend
 * {@link PluginState}, or `waiting` when a switch or trust step holds a
 * switched-on plugin back (#6922, see {@link pluginGateWait}).
 */
export type PluginDisplayState = PluginState | "waiting";

/**
 * The start of the host's refusal while native plugins are switched off
 * (`HostError::NativePluginsDisabled` in `crates/core/src/plugin/host.rs`). A Rust
 * test pins the backend text to this prefix.
 */
export const NATIVE_PLUGINS_DISABLED_ERROR = "native plugins are disabled";

/**
 * Matches the host's refusal of a native plugin that is not trusted for its
 * current library and access (`HostError::NativePluginNotTrusted`).
 */
const NATIVE_PLUGIN_NOT_TRUSTED_ERROR = /^native plugin `[^`]*` is not trusted\b/;

/** True when a plugin declares a JavaScript entry point (parser or status-bar widget). */
function hasFrontendEntryPoint(extensions: PluginExtensions): boolean {
  return Boolean(extensions.protocolParser?.entryPoint || extensions.statusBarWidget?.entryPoint);
}

/**
 * True when the plugin ships **JavaScript** that runs inside termiHub — a
 * protocol parser or status-bar widget entry point (#6923). Such code runs in
 * the main WebView with only weak isolation: the manifest's permissions do not
 * limit it, so the install dialog warns about it like Settings ▸ Plugins does.
 */
export function pluginRunsJavaScript(extensions: PluginExtensions): boolean {
  return hasFrontendEntryPoint(extensions);
}

/**
 * What a frontend (JavaScript) plugin can reach (#6923). One phrase shared by
 * Settings ▸ Plugins ▸ Frontend plugins and the install dialog's JavaScript
 * call-out, so the two cannot drift apart.
 */
export const FRONTEND_PLUGIN_ACCESS =
  "full access to the app and your connections, and only weak isolation";

/** The install dialog's JavaScript call-out title (#6923). */
export const FRONTEND_PLUGIN_RISK_TITLE = "JavaScript — weakly isolated";

/** The install dialog's JavaScript call-out text (#6923). */
export const FRONTEND_PLUGIN_RISK_DESCRIPTION =
  `This plugin runs JavaScript inside termiHub with ${FRONTEND_PLUGIN_ACCESS}, ` +
  "whatever it lists below. Frontend plugins are experimental, so only install them from " +
  "sources you trust.";

/**
 * The permission-list heading in the install dialog (#6923). For a JavaScript
 * plugin the list is what the manifest says it uses, not a limit on it.
 */
export function pluginPermissionsHeading(extensions: PluginExtensions): string {
  return pluginRunsJavaScript(extensions) ? "What it says it uses" : "Requested permissions";
}

/**
 * The install dialog's text when the manifest lists no permissions (#6923).
 * A JavaScript plugin must not read as harmless: listing nothing does not
 * limit what its code can reach.
 */
export function pluginNoPermissionsText(extensions: PluginExtensions): string {
  return pluginRunsJavaScript(extensions)
    ? "It lists no permissions. That does not limit its JavaScript, which can still reach the app and your connections."
    : "This plugin requests no special permissions.";
}

/**
 * What a switched-on plugin still waits for before it runs (#6922), or `null`
 * when nothing holds it back. A native plugin the host refused because native
 * plugins are off or it is not trusted is waiting, not broken; an active
 * JavaScript plugin is waiting while the frontend-plugin switch is off,
 * because nothing of it is loaded then. Only reads state: the host's trust
 * gate decides what loads.
 */
export function pluginGateWait(
  plugin: Pick<InstalledPlugin, "manifest" | "state" | "errorMessage">,
  frontendPluginsEnabled: boolean
): PluginGateWait | null {
  const { extensions } = plugin.manifest;
  if (plugin.state === "error" && pluginHasNativeCode(extensions)) {
    const message = plugin.errorMessage ?? "";
    if (message.startsWith(NATIVE_PLUGINS_DISABLED_ERROR)) return "nativeOff";
    if (NATIVE_PLUGIN_NOT_TRUSTED_ERROR.test(message)) return "nativeUntrusted";
    return null;
  }
  if (plugin.state === "active" && !frontendPluginsEnabled && hasFrontendEntryPoint(extensions)) {
    return "frontendOff";
  }
  return null;
}

/** The state the Plugins view shows for a plugin (#6922): `waiting` when a gate holds it back. */
export function pluginDisplayState(
  plugin: Pick<InstalledPlugin, "manifest" | "state" | "errorMessage">,
  frontendPluginsEnabled: boolean
): PluginDisplayState {
  return pluginGateWait(plugin, frontendPluginsEnabled) ? "waiting" : plugin.state;
}

/**
 * The install dialog's line on what else a plugin needs before it runs
 * (#6922), or `null` when it runs once installed. A native plugin always waits
 * for the native switch and its own trust step; a JavaScript plugin waits for
 * the frontend switch while that is off.
 */
export function pluginInstallGateNote(
  extensions: PluginExtensions,
  frontendPluginsEnabled: boolean
): string | null {
  if (pluginHasNativeCode(extensions)) {
    return "After installing, turn on native plugins and trust this plugin in Settings ▸ Plugins before it runs.";
  }
  if (!frontendPluginsEnabled && hasFrontendEntryPoint(extensions)) {
    return "After installing, turn on frontend (JavaScript) plugins in Settings ▸ Plugins before it runs.";
  }
  return null;
}

/** The detail panel's copy for a plugin that waits for a switch or trust (#6922). */
export interface PluginGateWaitCopy {
  /** What holds it back, naming the next step: "Native plugins are switched off. …". */
  why: string;
  /**
   * The same led by the row's word (#8200): "Blocked · Native plugins are
   * switched off. …", as the row's mark says it.
   */
  reason: string;
  /** The button that opens the switch or trust step in Settings ▸ Plugins. */
  action: string;
}

/** What holds a plugin back for `wait`, and the step that frees it (#6922). */
function pluginGateWhy(wait: PluginGateWait, name: string): Omit<PluginGateWaitCopy, "reason"> {
  switch (wait) {
    case "nativeOff":
      return {
        why: `Native plugins are switched off. Turn them on and trust ${name} in Settings ▸ Plugins.`,
        action: "Open native plugin settings",
      };
    case "nativeUntrusted":
      return {
        why: `${name} is not trusted yet. Review its access and trust it in Settings ▸ Plugins.`,
        action: `Review and trust ${name}`,
      };
    case "frontendOff":
      return {
        why: "Frontend (JavaScript) plugins are switched off. Turn them on in Settings ▸ Plugins.",
        action: "Open frontend plugin settings",
      };
  }
}

/** The reason and the button for a plugin that waits for `wait` (#6922). */
export function pluginGateWaitCopy(wait: PluginGateWait, name: string): PluginGateWaitCopy {
  const copy = pluginGateWhy(wait, name);
  return { ...copy, reason: blockedMark(copy.why).text };
}

/**
 * Collapse the five install/runtime {@link PluginState}s into the visual dot
 * states shown in the list and detail panel: green (enabled), grey
 * (disabled/installed), red (error/incompatible), and a hollow ring for a
 * plugin that waits for a switch or trust (#6922).
 */
export function pluginDotState(state: PluginDisplayState): PluginDotState {
  switch (state) {
    case "active":
      return "enabled";
    case "waiting":
      return "waiting";
    case "error":
    case "incompatible":
      return "error";
    default:
      return "disabled";
  }
}

/**
 * Why the host switched a plugin off, in the words of the Plugins list
 * (#8176): the host says "Disabled after 3 crashes"; the list says "Off" and
 * "Switch on", so this reads "Switched off after 3 crashes". `undefined` when
 * the user switched it off (or it is on).
 */
export function pluginOffReason(reason: string | undefined): string | undefined {
  const said = reason?.trim();
  if (!said) return undefined;
  return said.replace(/^Disabled\b/, "Switched off").replace(/\bre-enable it\b/gi, "switch it on");
}

/**
 * Whether the host switched the plugin off after it crashed (#8176), not the
 * user: such a plugin shows "Crashed" instead of "Off", in the row's warning
 * colour, so a crash reads without opening the plugin.
 */
export function pluginCrashed(state: PluginDisplayState, offReason: string | undefined): boolean {
  return (state === "disabled" || state === "installed") && /\bcrash/i.test(offReason ?? "");
}

/**
 * The one word for a plugin's state (#8176), the same in the row's mark, its
 * tooltip and the detail panel's status pill: "On", "Off" (the row's word
 * mark), "Crashed" (switched off by the host after crashes), "Blocked"
 * (held back by a switch or trust, #6922, #8200), "Error" or "Incompatible".
 */
export function pluginStatusLabel(state: PluginDisplayState, crashed = false): string {
  switch (state) {
    case "active":
      return t("plugin.state.on");
    case "waiting":
      return t(BLOCKED_WORD);
    case "disabled":
    case "installed":
      return t(crashed ? "plugin.mark.crashed" : "treeRow.mark.off");
    case "error":
      return "Error";
    case "incompatible":
      return "Incompatible";
  }
}

/**
 * Icon for a plugin, chosen from its primary (first-declared) extension point.
 * Terminal backends read as connections, themes as palettes, and so on; a plugin
 * with no recognised extension falls back to the generic puzzle piece.
 */
export function pluginTypeIcon(extensions: PluginExtensions): LucideIcon {
  if (extensions.terminalBackend) return Network;
  if (extensions.theme) return Palette;
  // Not the sliders icon: that one means "settings" elsewhere (#5931).
  if (extensions.protocolParser) return Binary;
  if (extensions.statusBarWidget) return LayoutDashboard;
  return Puzzle;
}

/**
 * The name of a plugin's type icon (#5931), shown as the icon's tooltip and
 * accessible name on the plugin row: "Terminal backend", "Theme",
 * "Protocol parser", "Status bar widget" or "Plugin".
 */
export function pluginTypeName(extensions: PluginExtensions): string {
  const label = pluginTypeLabel(extensions);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * The label of a plugin row's status dot (#5931), shown as its tooltip and
 * accessible name: "On", "Off", "Crashed", "Error" or "Blocked", matching
 * the dot. The words of {@link pluginStatusLabel} collapsed like the dot.
 */
export function pluginDotLabel(state: PluginDisplayState, crashed = false): string {
  switch (pluginDotState(state)) {
    case "enabled":
      return pluginStatusLabel("active");
    case "waiting":
      return pluginStatusLabel("waiting");
    case "error":
      return pluginStatusLabel("error");
    default:
      return pluginStatusLabel("disabled", crashed);
  }
}

/** The status bar's plugin item: its visible text and its tooltip/accessible name. */
export interface PluginsIndicatorCopy {
  /** Visible text, e.g. "1 plugin", "3 plugins" or "3 plugins · 1 failed · 1 update". */
  text: string;
  /** Tooltip and accessible name; starts with {@link text} (label in name). */
  label: string;
  /**
   * The attention dot (#9843): red for a failed or crashed plugin, amber for a
   * blocked one or an update, `null` when nothing needs a look.
   */
  tone: AttentionTone | null;
}

/** The plugins that need a look, by kind (#9843). */
export interface PluginLookCounts {
  failed?: number;
  crashed?: number;
  blocked?: number;
}

/**
 * The attention tone of the plugins that need a look (#9843, #9853): red for a
 * failed or crashed plugin, amber for a blocked one or an update, `null` when
 * nothing needs a look. The status-bar chip and the activity-bar badge share it.
 */
export function pluginsAttentionTone(
  updates: number,
  { failed = 0, crashed = 0, blocked = 0 }: PluginLookCounts
): AttentionTone | null {
  return failed + crashed > 0 ? "error" : blocked + updates > 0 ? "notice" : null;
}

/**
 * The plugins chip's short-form number (#9915): the failed and crashed
 * plugins beside the red mark, else the blocked ones and the updates beside
 * the amber one. "2 plugins · 1 crashed" shrinks to 1; with no mark the chip
 * keeps its leading number (`undefined`).
 */
export function pluginsShortCount(
  updates: number,
  { failed = 0, crashed = 0, blocked = 0 }: PluginLookCounts
): number | undefined {
  if (failed + crashed > 0) return failed + crashed;
  return blocked + updates > 0 ? blocked + updates : undefined;
}

/**
 * Each kind of plugin that needs a look by its row's word, the update last:
 * ["1 failed", "2 blocked", "1 update"] (#9843). The chip joins them with
 * " · ", the activity-bar badge's name with ", " (#9853).
 */
export function pluginLookWords(
  updates: number,
  { failed = 0, crashed = 0, blocked = 0 }: PluginLookCounts
): string[] {
  return [
    failed > 0 && `${failed} failed`,
    crashed > 0 && `${crashed} crashed`,
    blocked > 0 && `${blocked} blocked`,
    updates > 0 && updateCount(updates),
  ].filter((word): word is string => Boolean(word));
}

/**
 * The status bar's plugin item (#5931): "N plugin(s)" in words, counting the
 * installed plugins, with the enabled count and what a click does in the
 * tooltip. A failed, crashed or blocked plugin and a waiting update are said
 * on the chip (#6901, #9843), each by its row's word: "5 plugins · 1 failed ·
 * 2 blocked · 1 update", the update last. With any of them a click shows the
 * first one, as the Agents chip shows the agent that failed.
 */
export function pluginsIndicatorCopy(
  installed: number,
  enabled: number,
  updates = 0,
  looks: PluginLookCounts = {}
): PluginsIndicatorCopy {
  const plugins = `${installed} ${installed === 1 ? "plugin" : "plugins"}`;
  const tone = pluginsAttentionTone(updates, looks);
  if (tone === null) {
    return {
      text: plugins,
      label: `${plugins} installed, ${enabled} on — click to open the plugin list`,
      tone,
    };
  }
  const text = [plugins, ...pluginLookWords(updates, looks)].join(" · ");
  return {
    text,
    label: `${text}${updates > 0 ? " available" : ""}, ${enabled} on — click to show the first that needs a look`,
    tone,
  };
}

/**
 * Short lower-case type label for the detail-panel meta line
 * (e.g. `terminal backend`). Picks the primary extension point.
 */
export function pluginTypeLabel(extensions: PluginExtensions): string {
  if (extensions.terminalBackend) return "terminal backend";
  if (extensions.theme) return "theme";
  if (extensions.protocolParser) return "protocol parser";
  if (extensions.statusBarWidget) return "status bar widget";
  return "plugin";
}

/** A single extension-point row for the detail panel's "Extension Points" list. */
export interface ExtensionPointInfo {
  /** Stable key for React lists. */
  key: string;
  icon: LucideIcon;
  /** The extension-point kind, e.g. "Terminal backend". */
  label: string;
  /** Optional specifics (connection type, parser name, theme count). */
  detail?: string;
}

/**
 * Enumerate every extension point a plugin declares, in a stable order, for the
 * detail panel. Returns an empty array only for a manifest that declares none
 * (which the backend rejects at validation).
 */
export function extensionPoints(extensions: PluginExtensions): ExtensionPointInfo[] {
  const points: ExtensionPointInfo[] = [];
  if (extensions.terminalBackend) {
    points.push({
      key: "terminalBackend",
      icon: Network,
      label: "Terminal backend",
      detail: extensions.terminalBackend.connectionType,
    });
  }
  if (extensions.protocolParser) {
    points.push({
      key: "protocolParser",
      icon: Binary,
      label: "Protocol parser",
      detail: extensions.protocolParser.name,
    });
  }
  if (extensions.theme) {
    const count = extensions.theme.themes.length;
    points.push({
      key: "theme",
      icon: Palette,
      label: "Theme",
      detail: `${count} ${count === 1 ? "theme" : "themes"}`,
    });
  }
  if (extensions.statusBarWidget) {
    points.push({
      key: "statusBarWidget",
      icon: LayoutDashboard,
      label: "Status bar widget",
      detail: extensions.statusBarWidget.position,
    });
  }
  return points;
}

/** Display name for a permission (e.g. `filesystem` → "Files", #6517). */
export const PERMISSION_LABELS: Record<PluginPermission, string> = {
  terminal: "Terminal",
  network: "Network",
  filesystem: "Files",
  ui: "UI",
  settings: "Settings",
};

/**
 * Plain-language explanation of what each permission grants, shown beside the
 * permission name in the detail panel and the install prompt.
 */
export const PERMISSION_DESCRIPTIONS: Record<PluginPermission, string> = {
  terminal: "create and manage terminal sessions",
  network: "make outbound network connections",
  filesystem: "read and write files in the declared folders",
  ui: "render UI components in designated slots",
  settings: "store and read plugin configuration",
};

/**
 * What the filesystem permission grants, given how many declared folders the
 * plugin may read and write (`filesystemPaths`) and how many it may only read
 * (`filesystemReadPaths`, #7698).
 */
export function filesystemPermissionDescription(readWrite: number, readOnly: number): string {
  if (readOnly === 0) return PERMISSION_DESCRIPTIONS.filesystem;
  if (readWrite === 0) return "read files in the declared folders";
  return "read files in the declared folders, and write files in those not marked read-only";
}

/**
 * The permission description shown for `perm` in the install dialog and the
 * detail panel: the filesystem one names what the declared folders grant.
 */
export function permissionDescription(perm: PluginPermission, manifest: PluginManifest): string {
  if (perm !== "filesystem") return PERMISSION_DESCRIPTIONS[perm];
  return filesystemPermissionDescription(
    manifest.filesystemPaths?.length ?? 0,
    manifest.filesystemReadPaths?.length ?? 0
  );
}

/** True when the plugin declares at least one user-configurable setting. */
export function hasSettings(manifest: PluginManifest): boolean {
  return manifest.settings != null && Object.keys(manifest.settings).length > 0;
}

/**
 * True when the plugin ships **native code** — a `terminalBackend` extension is a
 * compiled Rust dynamic library (see {@link PluginExtensions.terminalBackend}).
 * Native code runs in its own sandboxed plugin process (ADR-19), but it is
 * still third-party native code that draws its own terminal, so the
 * install/trust prompt must call this out explicitly alongside the coarse
 * permissions the manifest lists. The other
 * extension points (protocol parsers, themes, status-bar widgets) are JS/JSON
 * data and carry no native-code risk.
 */
export function pluginHasNativeCode(extensions: PluginExtensions): boolean {
  return extensions.terminalBackend != null;
}

/**
 * Render a `sha256:`-prefixed key fingerprint truncated for display
 * (e.g. `sha256:ab12…9f0e`), so the full 64-hex digest does not dominate a
 * banner or settings row. Short or missing values are returned unchanged.
 */
export function fingerprintShort(keyId: string | null | undefined): string {
  if (!keyId) return "";
  const [scheme, hex] = keyId.split(":", 2);
  if (!hex || hex.length <= 12) return keyId;
  return `${scheme}:${hex.slice(0, 4)}…${hex.slice(-4)}`;
}

/** The colour tone of the install dialog's provenance banner. */
export type TrustBannerTone = "success" | "warning" | "danger";

/** The presentation of the provenance banner for one trust level. */
export interface TrustBanner {
  tone: TrustBannerTone;
  icon: LucideIcon;
  /** Bold banner heading. */
  title: string;
  /** Supporting sentence (includes the truncated fingerprint where relevant). */
  description: string;
}

/**
 * Map a package's {@link PluginTrustInfo} to its provenance-banner presentation
 * at the install gate: a green shield for a
 * verified publisher, an amber key for a signed-but-unknown one, an amber shield
 * for an unsigned package, and a red shield-x for a tampered one.
 */
export function trustBanner(trust: PluginTrustInfo): TrustBanner {
  const fp = fingerprintShort(trust.keyId);
  switch (trust.level) {
    case "verified":
      return {
        tone: "success",
        icon: ShieldCheck,
        title: "Verified publisher",
        description: `Signed by ${trust.publisher ?? "a trusted publisher"} (trusted). ${fp}`,
      };
    case "signed":
      return {
        tone: "warning",
        icon: KeyRound,
        title: "Signed — new publisher",
        description: `Valid signature from an unrecognised key. ${fp}`,
      };
    case "tampered":
      return {
        tone: "danger",
        icon: ShieldX,
        title: "Signature invalid",
        description: trust.warning,
      };
    case "untrusted":
      return {
        tone: "warning",
        icon: ShieldAlert,
        title: "Untrusted source",
        description: trust.warning,
      };
  }
}

/**
 * How a declared `filesystemPaths` entry is shown in the install dialog and
 * the access summary (#4533). An entry with a `${home}`/`${config}`
 * placeholder shows the folder it resolves to on this computer next to the
 * declared form, so consent always names the real folder; an entry that
 * cannot be resolved here says so. Other entries are shown verbatim.
 */
export function describeFilesystemPath(
  declared: string,
  resolved: readonly ResolvedFilesystemPath[] | undefined
): string {
  const match = resolved?.find((r) => r.declared === declared);
  if (!match) return declared;
  return match.resolved
    ? `${declared} → ${match.resolved}`
    : `${declared} (not available on this computer)`;
}

/**
 * The state marker a plugin row in the Plugins sidebar shows (#5789), only
 * when the state needs attention: error, incompatible, disabled or not running
 * (#6922). An enabled plugin has none; its green dot says so.
 */
export function pluginRowMarker(state: PluginDisplayState, crashed = false): string | null {
  return state === "active" ? null : pluginStatusLabel(state, crashed);
}

/** A plugin's version, author and id, a line each (#5789): Settings' native plugin row. */
export function pluginIdentityLines(manifest: PluginManifest): string[] {
  return [
    tf("plugin.tooltip.version", { version: manifest.version }),
    manifest.author.trim() ? tf("plugin.tooltip.author", { author: manifest.author }) : null,
    tf("plugin.tooltip.id", { id: manifest.id }),
  ].filter((line): line is string => line !== null);
}

/** What {@link pluginRowTooltip} needs beyond the manifest. */
export interface PluginRowTooltipInput {
  /** The name of its type ("Terminal plugin"). */
  typeName: string;
  /** What its one mark says, or nothing when it shows none. */
  mark?: { kind: string; text: string } | null;
  updateAvailable?: boolean;
  updateCheckFailed?: boolean;
}

/**
 * The plugin row's tooltip lines under its name (#5789, #8199), the shared
 * recipe: what its mark says, once ("On" without one), with an update it has
 * beside it; then its description, its type, its version with its author, and
 * its id. See
 * docs/design-system.md -> "Rows".
 */
export function pluginRowTooltip(
  manifest: PluginManifest,
  { typeName, mark, updateAvailable = false, updateCheckFailed = false }: PluginRowTooltipInput
): string[] {
  const update =
    updateAvailable && mark?.kind !== "update"
      ? t("plugin.row.updateAvailable")
      : updateCheckFailed && !updateAvailable && mark?.kind !== "updateFailed"
        ? t("plugin.row.updateCheckFailed")
        : null;
  const version = tf("plugin.tooltip.version", { version: manifest.version });
  return rowTooltip({
    // Without a mark it is on: the word its status pill says (#5931).
    state: [mark?.text ?? pluginStatusLabel("active"), update].filter(Boolean).join(" · "),
    facts: [
      manifest.description.trim(),
      typeName,
      manifest.author.trim()
        ? `${version} · ${tf("plugin.tooltip.author", { author: manifest.author })}`
        : version,
      tf("plugin.tooltip.id", { id: manifest.id }),
    ],
  });
}
