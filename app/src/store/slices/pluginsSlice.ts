import { StateCreator } from "zustand";

import { toast } from "@/components/ui";
import { reconcileFrontendPlugins } from "@/plugins/frontendPlugins";
import {
  listPlugins as apiListPlugins,
  installPlugin as apiInstallPlugin,
  uninstallPlugin as apiUninstallPlugin,
  enablePlugin as apiEnablePlugin,
  disablePlugin as apiDisablePlugin,
  getPluginSettings as apiGetPluginSettings,
  updatePluginSettings as apiUpdatePluginSettings,
  readPluginFile,
} from "@/services/api";
import { currentSettingsView } from "@/store/settingsBridge";
import { loadPluginThemes, setRegisteredPluginThemes } from "@/themes";
import { applyEffectiveTheme } from "@/services/workspaceSettings";
import type { ThemeDefinition } from "@/themes";
import type {
  InstalledPlugin,
  JsonValue,
  PluginBackendType,
  PluginInstallConfirmations,
  PluginInstallFeedback,
  PluginInstallPendingConfirmation,
} from "@/types/plugin";
import { frontendLog } from "@/utils/frontendLog";
import { getAllLeaves } from "@/utils/panelTree";
import { getComposedLayout } from "@/store/layoutHelpers";
import { pluginShownInPlace } from "@/store/shownInPlace";

import type { AppState } from "../appStore";
import { errorMessage } from "@/utils/errorMessage";
import { resetSettingsMessage } from "@/utils/pluginResetSettings";
import { quoteName } from "@/utils/joinWords";

/**
 * Project the connection-type selector's plugin-backend entries from the
 * installed-plugin list (#1993): every *active* plugin that declares a
 * `terminalBackend` extension contributes one entry. Disabled/error/incompatible
 * plugins register no backend.
 */
function derivePluginBackendTypes(plugins: InstalledPlugin[]): PluginBackendType[] {
  const result: PluginBackendType[] = [];
  for (const plugin of plugins) {
    const backend = plugin.manifest.extensions.terminalBackend;
    if (plugin.state === "active" && backend) {
      result.push({
        pluginId: plugin.manifest.id,
        connectionType: backend.connectionType,
        displayName: backend.displayName,
      });
    }
  }
  return result;
}

/**
 * Read, validate, and collect the color themes contributed by every *active*
 * theme plugin (#1996). Each plugin's declared `themes/*.json` files are loaded
 * via {@link readPluginFile} and validated against the theme engine's schema;
 * an individual bad theme is logged and skipped rather than blocking the rest.
 * Disabled/error/incompatible plugins contribute nothing. The result is both
 * mirrored into store state (for the selector) and pushed into the theme
 * engine's registry so `plugin:` settings resolve.
 */
async function loadActivePluginThemes(plugins: InstalledPlugin[]): Promise<ThemeDefinition[]> {
  const all: ThemeDefinition[] = [];
  for (const plugin of plugins) {
    const theme = plugin.manifest.extensions.theme;
    if (plugin.state !== "active" || !theme || theme.themes.length === 0) continue;
    const { themes, errors } = await loadPluginThemes(
      plugin.manifest.id,
      theme.themes,
      readPluginFile,
      { pluginName: plugin.manifest.name }
    );
    for (const err of errors) {
      frontendLog(
        "app_store",
        `Skipped plugin theme ${err.pluginId}:${err.themeId} (${err.file}): ${err.message}`
      );
    }
    all.push(...themes);
  }
  return all;
}

/**
 * Plugins domain slice (#2115): the installed-plugin list, the backend-type and
 * theme registries derived from it (#1993/#1996), the frontend-plugin
 * reconciliation (#1998, gated by the experimental opt-in #2048), and the
 * install/enable/disable/settings actions that drive them. Extracted verbatim
 * from the monolithic root store as a behavior-preserving Zustand slice — every
 * action still receives the shared `set`/`get` typed against the full
 * {@link AppState}, so the public store shape and behavior are unchanged.
 * Mirrors the SSH tunnel slice (#2077).
 *
 * Note: `selectPlugin` is intentionally NOT part of this slice — it opens the
 * plugin-detail tab via the root store's `createTab` factory and moves with the
 * panel/tab slice when that domain is extracted (same caveat as
 * `openTunnelEditorTab`). It still writes {@link selectedPluginId}, which lives
 * here.
 */
export interface PluginsSlice {
  /** Installed plugins with their current install/runtime state. */
  plugins: InstalledPlugin[];
  /**
   * Whether {@link plugins} has been loaded from the backend at least once.
   * Until then an empty list means "not known yet", not "nothing installed", so
   * the sidebar's missing-plugin marker (#3344) stays hidden.
   */
  pluginsLoaded: boolean;
  /**
   * Terminal-backend connection types contributed by active plugins, projected
   * from {@link plugins} for the connection-type selector. Derived by
   * {@link loadPlugins}; not set directly.
   */
  pluginBackendTypes: PluginBackendType[];
  /**
   * Color themes contributed by active theme plugins (#1996), for the theme
   * selector's "Plugins" group. Loaded and validated by {@link loadPlugins} and
   * mirrored into the theme engine's registry so `plugin:` settings resolve; not
   * set directly.
   */
  pluginThemes: ThemeDefinition[];
  /**
   * Load the installed-plugin list from the backend and refresh derived state.
   *
   * `frontendEnabled` overrides the experimental frontend-plugin gate (#2048) for
   * the reconcile step. Callers reacting to a gate toggle pass the known-new value
   * (#2630) because the authoritative `settings` region is eventually-consistent:
   * reading it back here can still return the stale pre-toggle value, so a live
   * disable would keep the plugin loaded. Omitted (the common refresh case) reads
   * the current projected gate value.
   */
  loadPlugins: (frontendEnabled?: boolean) => Promise<void>;
  /**
   * Install a `.termihub-plugin` package from `filePath`, then refresh the list.
   * Surfaces a pending → success/error toast; rejects on failure. An update
   * that reset settings to their defaults says which ones (#6924).
   *
   * Resolves `null` once installed. Resolves a
   * {@link PluginInstallPendingConfirmation} instead — with nothing installed —
   * when the backend requires confirmation of a downgrade / same-version rebuild
   * and/or a publisher-key change (#3489); re-call with the matching
   * `confirmations` once the user agrees.
   *
   * `feedback` names the failure, "Couldn't update “X”", and makes it quiet
   * while the install dialog shows it in place (#9844).
   */
  installPlugin: (
    filePath: string,
    acceptUntrusted: boolean,
    trustPublisher: boolean,
    confirmations?: PluginInstallConfirmations,
    feedback?: PluginInstallFeedback
  ) => Promise<PluginInstallPendingConfirmation | null>;
  /**
   * Uninstall a plugin by id, then refresh the list. On success it closes the
   * plugin's detail tab and confirms with a toast (#7160); on failure it toasts
   * the reason and rejects.
   */
  uninstallPlugin: (pluginId: string) => Promise<void>;
  /**
   * Switch a plugin on by id, then refresh the list. The row is the feedback;
   * a failure toasts only while the row is off screen (#9845). Rejects on failure.
   */
  enablePlugin: (pluginId: string) => Promise<void>;
  /** Switch a plugin off by id, as {@link enablePlugin} switches it on. */
  disablePlugin: (pluginId: string) => Promise<void>;
  /**
   * Read a plugin's stored settings (#2000). Resolves to the persisted key→value
   * object (empty when unset); rejects (logging) on failure so the caller can
   * fall back to schema defaults.
   */
  getPluginSettings: (pluginId: string) => Promise<Record<string, JsonValue>>;
  /**
   * Persist a plugin's settings (#2000). Toasts a recoverable error and rejects
   * on failure; resolves silently on success (the settings section shows its own
   * inline "Saved" acknowledgment).
   */
  updatePluginSettings: (pluginId: string, settings: Record<string, JsonValue>) => Promise<void>;
  /**
   * The manifest id of the plugin currently selected in the Plugins sidebar
   * (#1997), or `null` when none is selected. Drives the sidebar row highlight.
   */
  selectedPluginId: string | null;
}

/**
 * Close every detail tab that shows `pluginId` (#7160): after an uninstall it
 * would only say "This plugin is no longer installed."
 */
function closePluginDetailTabs(get: () => AppState, pluginId: string): void {
  for (const leaf of getAllLeaves(getComposedLayout(get()).rootPanel)) {
    for (const tab of leaf.tabs) {
      if (tab.contentType === "plugin-detail" && tab.pluginDetailMeta?.pluginId === pluginId) {
        get().closeTab(tab.id, leaf.id);
      }
    }
  }
}

/** The plugin's name for feedback, or its id when it is not in the list. */
function pluginName(get: () => AppState, pluginId: string): string {
  return get().plugins.find((p) => p.manifest.id === pluginId)?.manifest.name ?? pluginId;
}

/**
 * Switch plugin `pluginId` on or off (#9845), as a service is started or
 * stopped from its row (#9820): no loading toast, the row's mark and the
 * detail panel's pill are the feedback. A failure refreshes the list, so the
 * row shows its Error mark and reason with Retry, and is recorded quietly
 * while the Plugins view or the plugin's page shows it; elsewhere (the
 * palette, Settings) it toasts. Rejects on failure.
 */
async function switchPlugin(
  get: () => AppState,
  pluginId: string,
  to: "on" | "off"
): Promise<void> {
  const name = pluginName(get, pluginId);
  try {
    await (to === "on" ? apiEnablePlugin(pluginId) : apiDisablePlugin(pluginId));
    await get().loadPlugins();
  } catch (err) {
    await get().loadPlugins();
    toast.failure({
      title: `Couldn't switch ${to} ${quoteName(name)}`,
      reason: err,
      quiet: pluginShownInPlace(get(), pluginId),
    });
    throw err;
  }
}

export const createPluginsSlice: StateCreator<AppState, [], [], PluginsSlice> = (set, get) => ({
  plugins: [],
  pluginsLoaded: false,
  pluginBackendTypes: [],
  pluginThemes: [],

  loadPlugins: async (frontendEnabled) => {
    try {
      const plugins = await apiListPlugins();
      // Load plugin-provided themes (#1996) and register them into the theme
      // engine before publishing state, so a `plugin:` theme selection can
      // resolve as soon as the selector renders it.
      const pluginThemes = await loadActivePluginThemes(plugins);
      setRegisteredPluginThemes(pluginThemes);
      set({
        plugins,
        pluginsLoaded: true,
        pluginBackendTypes: derivePluginBackendTypes(plugins),
        pluginThemes,
      });
      // Load/unload frontend JS plugins — protocol parsers + status-bar
      // widgets (#1998). Reconciles the sandbox against the active set: each
      // plugin's entry point is `importScripts`-ed from the `plugin://` origin,
      // so a load failure now surfaces as a `loadError` inside the worker (#2266)
      // rather than here. Frontend-plugin execution is gated behind the
      // experimental opt-in (#2048): when it is off, reconcile loads nothing and
      // unloads anything already loaded. Prefer the caller-supplied gate value
      // (#2630) over reading the eventually-consistent region, so a live toggle
      // reconciles against the known-new value rather than a possibly-stale read.
      const gate = frontendEnabled ?? currentSettingsView().frontendPluginsEnabled ?? false;
      reconcileFrontendPlugins(plugins, gate);
      // Re-apply the active theme: a just-registered plugin theme now takes
      // effect, and a theme whose plugin was disabled/uninstalled falls back
      // to the default.
      applyEffectiveTheme(currentSettingsView());
    } catch (err) {
      // Read-only refresh: log rather than toast, matching loadAutomations.
      frontendLog("app_store", `Failed to load plugins: ${errorMessage(err)}`);
    }
  },

  installPlugin: async (
    filePath,
    acceptUntrusted,
    trustPublisher,
    confirmations = {},
    feedback = {}
  ) => {
    const toastId = toast.loading("Installing plugin…");
    try {
      const result = await apiInstallPlugin(
        filePath,
        acceptUntrusted,
        trustPublisher,
        confirmations.confirmVersionChange ?? false,
        confirmations.confirmSignerChange ?? false
      );
      if (result.status === "confirmationRequired") {
        // Nothing was installed: the caller asks the user to confirm.
        toast.dismiss(toastId);
        return { version: result.change, signer: null };
      }
      if (result.status === "signerConfirmationRequired") {
        // Nothing was installed: the publisher key changed (#3489).
        toast.dismiss(toastId);
        return { version: result.version, signer: result.signer };
      }
      await get().loadPlugins();
      toast.dismiss(toastId);
      const resetNotice = resetSettingsMessage(
        result.plugin.manifest.name,
        result.plugin.resetSettings
      );
      if (resetNotice) {
        // toast-policy: explains-outcome — the install dialog closes, and nothing on screen says which settings went back to their defaults (#6924)
        toast.info(resetNotice, { duration: 15000 });
      }
      return null;
    } catch (err) {
      // Named, as the install dialog names it in place (#9844).
      const { name, verb = "install" } = feedback;
      const title = `Couldn't ${verb} ${name ? quoteName(name) : "plugin"}`;
      toast.failure({
        title,
        reason: err,
        id: toastId,
        quiet: feedback.quiet,
      });
      throw err;
    }
  },

  uninstallPlugin: async (pluginId) => {
    const name = pluginName(get, pluginId);
    // No loading toast over the row: the confirm's button shows the wait (#9845).
    try {
      await apiUninstallPlugin(pluginId);
      await get().loadPlugins();
    } catch (err) {
      toast.failure({ title: `Couldn't uninstall ${quoteName(name)}`, reason: err });
      throw err;
    }
    closePluginDetailTabs(get, pluginId);
    if (get().selectedPluginId === pluginId) set({ selectedPluginId: null });
    // toast-policy: explains-outcome — the detail tab that showed the plugin closes, so nothing on screen says it was removed (#7160)
    toast.success(`Uninstalled ${name}`);
  },

  enablePlugin: (pluginId) => switchPlugin(get, pluginId, "on"),

  disablePlugin: (pluginId) => switchPlugin(get, pluginId, "off"),

  getPluginSettings: async (pluginId) => {
    try {
      return await apiGetPluginSettings(pluginId);
    } catch (err) {
      // Read-only fetch: log rather than toast; the caller falls back to
      // schema defaults so the form still renders.
      frontendLog(
        "app_store",
        `Failed to load settings for plugin ${pluginId}: ${errorMessage(err)}`
      );
      throw err;
    }
  },

  updatePluginSettings: async (pluginId, settings) => {
    const name = get().plugins.find((p) => p.manifest.id === pluginId)?.manifest.name ?? pluginId;
    try {
      await apiUpdatePluginSettings(pluginId, settings);
    } catch (err) {
      toast.failure({ title: `Couldn't save ${quoteName(name)} settings`, reason: err });
      throw err;
    }
  },

  selectedPluginId: null,
});
