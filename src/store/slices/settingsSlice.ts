import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import { collectWindowTabs, getActiveTab } from "../layoutHelpers";
import { monitorKeyForTab } from "../tabQueries";
import type {
  AppSettings,
  ShellIntegrationSettings,
  ShellIntegrationStatus,
} from "@/types/connection";
import {
  getSettings as readSavedSettings,
  saveSettings as persistSettings,
} from "@/services/storage";
import { saveShellIntegrationSettings } from "@/services/api";
import { applyEffectiveTheme } from "@/services/workspaceSettings";
import { currentSettingsView, mirrorSettingsIntent } from "@/store/settingsBridge";
import { diffSettings, patchRemovesField } from "@/store/settingsPatch";
import { frontendLog } from "@/utils/frontendLog";
import { readConfigBoolean } from "@/utils/connectionConfigFields";
import { errorMessage } from "@/utils/errorMessage";
import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";

/**
 * Settings domain slice (ARCH-001/FES-011, appStore god-module split via #2881):
 * the two settings setters, `updateSettings` and `updateShellIntegration`. The
 * persisted `AppSettings` document is region-authoritative (#2404) — it lives only
 * in the shared `settings` projection region, read via `useProjectedSettings()` /
 * `currentSettingsView()` — so this slice holds no state: both actions are thin
 * command wrappers that persist through the backend and dispatch the optimistic
 * `settings.*` intent, relying on the server-side fold (#2386 / #2407).
 * `updateSettings` also drives the cross-domain side effects of a settings change
 * (theme re-apply, monitoring disconnect, files-view fallback, frontend-plugin
 * reconcile) through the shared `get()` / `set`. Extracted verbatim from the
 * monolithic root store as a behavior-preserving Zustand slice — every action
 * still receives the shared `set`/`get` typed against the full {@link AppState},
 * so the public store shape and behavior are unchanged. Mirrors the
 * update-checker / credential-store / monitoring / etc. slices.
 */
/**
 * How a settings save reports a failure (#7135). Every save logs and toasts a
 * failure; these options name the setting in the toast, add a Retry, and tell
 * the caller so it can put its screen back to the stored value. The save never
 * rejects, so a caller that does not pass them needs no error handling.
 */
export interface SettingsSaveOptions {
  /**
   * The setting's visible name, for the failure title ("Couldn't save “Auto-lock
   * timeout”"). Without it the title says "settings".
   */
  setting?: string;
  /** Save again. Adds a Retry button to the failure toast. */
  retry?: () => void;
  /** Called once the save has failed and been toasted. */
  onFailed?: (err: unknown) => void;
}

export interface SettingsSlice {
  /**
   * Persist a whole settings document. Resolves once the save has finished,
   * whether or not it succeeded (a failure is logged, toasted and reported to
   * `options.onFailed`); it never rejects.
   */
  updateSettings: (settings: AppSettings, options?: SettingsSaveOptions) => Promise<void>;
  /**
   * Save a change computed from the freshest settings document (#7034). The
   * updater runs only once every save already in flight has finished, against
   * the document those saves left, so it cannot put back a field another save
   * just changed. Use it for edits of a few fields; `updateSettings` saves a
   * whole document built by the caller.
   *
   * With `base: "saved"` the updater gets the document the backend saved last
   * instead of this window's view (#7143). Another window may have saved since,
   * and its change can still be on its way to this window's view. Use it for a
   * write that waits (the debounced layout write), so it cannot put back what
   * another window saved meanwhile.
   */
  updateSettingsWith: (
    update: (latest: AppSettings) => AppSettings,
    options?: UpdateSettingsWithOptions
  ) => Promise<void>;
  /**
   * Persist edited shell-integration settings through the dedicated
   * `save_shell_integration_settings` command. Optimistically patches `nextSi`
   * into the authoritative `settings` region (a `settings.patch`), then on backend
   * failure rolls the region back to the previously-projected shell-integration
   * value and re-throws so the caller can surface the error. Resolves with the
   * refreshed {@link ShellIntegrationStatus} reporting the recomputed
   * registration / staleness state.
   */
  updateShellIntegration: (nextSi: ShellIntegrationSettings) => Promise<ShellIntegrationStatus>;
}

/**
 * Options of {@link SettingsSlice.updateSettingsWith}: how the save reports a
 * failure (#7135) and which document the updater builds on (#7143).
 */
export interface UpdateSettingsWithOptions extends SettingsSaveOptions {
  /**
   * The document the updater builds on: this window's freshest view (the
   * default) or the document the backend saved last (`"saved"`).
   */
  base?: "window" | "saved";
}

/** Saves started by `updateSettings` that have not finished yet. */
const inFlightSaves = new Set<Promise<void>>();

/**
 * The document the last finished save wrote, and the projected view at that
 * moment. Until the region's next view arrives, that document is newer than
 * the view: the save's own region diff is still on its way.
 */
let lastSave: { doc: AppSettings; view: AppSettings } | null = null;

/**
 * The freshest settings document this window knows, right after the saves an
 * edit waited for (#7034).
 */
function freshestSettings(): AppSettings {
  const view = currentSettingsView();
  return lastSave && lastSave.view === view ? lastSave.doc : view;
}

/**
 * The document the backend saved last, which may be newer than this window's
 * view (#7143). If it cannot be read, or the answer holds no document, the
 * freshest document this window knows.
 */
async function savedSettingsDocument(): Promise<AppSettings> {
  try {
    const saved = await readSavedSettings();
    if (saved !== null && typeof saved === "object") return saved;
    frontendLog("app_store", "Saved settings came back empty; using this window's settings");
    return freshestSettings();
  } catch (err) {
    frontendLog("app_store", `Failed to read saved settings: ${errorMessage(err)}`);
    return freshestSettings();
  }
}

/** Remember a finished save, for {@link freshestSettings}. */
function noteSaved(doc: AppSettings): void {
  lastSave = { doc, view: currentSettingsView() };
}

/**
 * Persist a whole settings document, reflect it into the region and run the
 * side effects of the fields it changed. A failure is logged and toasted, with
 * the setting's name and a Retry when `options` give them (#7135).
 */
async function saveSettingsDocument(
  newSettings: AppSettings,
  set: (partial: Partial<AppState>) => void,
  get: () => AppState,
  options: SettingsSaveOptions = {}
): Promise<void> {
  try {
    // The settings document is region-authoritative (#2404): read the
    // previous document from the projection to drive the side-effect diffs.
    const oldSettings = currentSettingsView();
    await persistSettings(newSettings);
    // Reflect the save into the authoritative region. The persist above folds
    // `save_settings` into the region server-side (#2386); this dispatch
    // reflects it client-side instantly, and `useProjectedSettings` renders it
    // back. There is no `appStore` slice to set any more.
    //
    // Only the fields this save changed (#7320). The whole document used to be
    // sent here: a region-only replace built from this window's copy, which
    // took a field the backend had just written and folded (the X server
    // consent, an update-check stamp) back out of the region — and the next
    // save, built on that view, then removed it from disk. A removed field
    // still needs the whole document (a patch cannot remove one).
    const changed = diffSettings(oldSettings, newSettings);
    if (patchRemovesField(changed)) {
      mirrorSettingsIntent("settings.replace", { settings: newSettings });
    } else if (Object.keys(changed).length > 0) {
      mirrorSettingsIntent("settings.patch", { patch: changed });
    }
    noteSaved(newSettings);

    // Re-apply when the selection changes or when the active custom theme's
    // colors were edited (the customThemes array reference changes on save).
    if (
      oldSettings.theme !== newSettings.theme ||
      oldSettings.customThemes !== newSettings.customThemes
    ) {
      applyEffectiveTheme(newSettings);
    }

    // Side-effects when global defaults are toggled off.
    // Only disconnect if the active tab doesn't have an explicit override.
    if (oldSettings.powerMonitoringEnabled && !newSettings.powerMonitoringEnabled) {
      const activeTab = getActiveTab(get());
      const hasOverride = readConfigBoolean(activeTab?.config, "enableMonitoring") === true;
      if (!hasOverride) {
        get().disconnectMonitoring();
      }
    }
    // Turning "Monitor local shells" off stops every local tab's monitor,
    // except a connection that opted in itself (#5754). Remote monitors stay.
    if (oldSettings.monitorLocalShells && !newSettings.monitorLocalShells) {
      for (const tab of collectWindowTabs(get())) {
        const hasOverride = readConfigBoolean(tab.config, "enableMonitoring") === true;
        const key = monitorKeyForTab(tab);
        if (tab.connectionType === "local" && !hasOverride && key) {
          void get().disconnectMonitoring(key);
        }
      }
    }
    if (oldSettings.fileBrowserEnabled && !newSettings.fileBrowserEnabled) {
      const activeTab = getActiveTab(get());
      const hasOverride = readConfigBoolean(activeTab?.config, "enableFileBrowser") === true;
      if (!hasOverride) {
        if (get().sidebarView === "files") {
          set({ sidebarView: "connections" });
        }
      }
    }
    // Toggling the experimental frontend-plugin gate (#2048) reconciles the
    // injected plugin scripts: enabling loads active frontend plugins,
    // disabling tears them down. Pass the known-new gate value straight into
    // loadPlugins rather than let it read the eventually-consistent region
    // (#2630): the `settings.replace` above is fire-and-forget, so a re-read
    // of `currentSettingsView()` can still return the stale pre-toggle value
    // and skip the teardown, leaving the widget mounted after a live disable.
    const nextGate = newSettings.frontendPluginsEnabled ?? false;
    if ((oldSettings.frontendPluginsEnabled ?? false) !== nextGate) {
      void get().loadPlugins(nextGate);
    }
  } catch (err) {
    frontendLog("app_store", `Failed to save settings: ${errorMessage(err)}`);
    toast.failure({
      title: options.setting
        ? tf("settings.save.failed.named", { setting: options.setting })
        : t("settings.save.failed"),
      reason: err,
      retry: options.retry,
      retryTestId: options.retry ? "save-settings-retry" : undefined,
      id: "save-settings-error",
    });
    options.onFailed?.(err);
  }
}

const buildSettingsSlice: StateCreator<AppState, [], [], SettingsSlice> = (set, get) => ({
  updateSettings: (newSettings, options) => {
    const save = saveSettingsDocument(newSettings, set, get, options);
    inFlightSaves.add(save);
    void save.finally(() => inFlightSaves.delete(save));
    return save;
  },

  updateSettingsWith: (update, options) => {
    const { base, ...saveOptions } = options ?? {};
    const fromSaved = base === "saved";
    // Pass the save options on only when given, so the save call stays one argument.
    const hasSaveOptions = Object.keys(saveOptions).length > 0;
    const save = (doc: AppSettings) =>
      hasSaveOptions ? get().updateSettings(doc, saveOptions) : get().updateSettings(doc);
    // Nothing in flight: save now, so an idle edit is as immediate as before.
    // Built on the freshest document, not the bare view (#7320): right after a
    // save the view can still be the one from before it — the save's region
    // diff is on its way — and an edit built on that would drop what the save
    // just wrote.
    if (!fromSaved && inFlightSaves.size === 0) {
      return save(update(freshestSettings()));
    }
    if (!fromSaved) lastSave = null;
    // After the saves in flight, build on the freshest document. The saved one
    // also holds what another window saved that this view has not received yet.
    const write = Promise.allSettled([...inFlightSaves])
      .then(() => (fromSaved ? savedSettingsDocument() : freshestSettings()))
      .then((latest) => save(update(latest)));
    if (fromSaved) {
      // A later edit of this window waits for this write too.
      inFlightSaves.add(write);
      // On either outcome: the caller handles a failed write, so this cleanup
      // must not report it again as an unhandled rejection.
      const done = () => inFlightSaves.delete(write);
      void write.then(done, done);
    }
    return write;
  },

  updateShellIntegration: async (nextSi) => {
    // Capture the previously-projected value for rollback. The shell-integration
    // write is a targeted field patch, so dispatch it as a `settings.patch`
    // (shallow-merge) rather than a whole-document replace — keeping a concurrent
    // general-settings edit intact. The backend `settings.patch` route reads the
    // partial from a `{ patch }` envelope (settings_projection/projection.rs), so
    // wrap the field there. This is the optimistic write into the authoritative
    // region (#2404); the persist below also folds server-side (#2407).
    const prevSi = currentSettingsView().shellIntegration;
    mirrorSettingsIntent("settings.patch", { patch: { shellIntegration: nextSi } });
    try {
      return await saveShellIntegrationSettings(nextSi);
    } catch (err) {
      // Roll the region back to the previously-projected shell-integration value.
      mirrorSettingsIntent("settings.patch", { patch: { shellIntegration: prevSi } });
      throw err;
    }
  },
});

/** The composed store's `get`, once the settings slice was created. */
let composedGet: (() => AppState) | null = null;

export const createSettingsSlice: StateCreator<AppState, [], [], SettingsSlice> = (
  set,
  get,
  api
) => {
  composedGet = get;
  return buildSettingsSlice(set, get, api);
};

/**
 * The composed store's {@link SettingsSlice.updateSettingsWith}, for a module the
 * store imports and so cannot import back without a cycle (#2881): the saved
 * connection confirmations (#7146). Rejects before the store exists.
 */
export function updateComposedSettingsWith(
  update: (latest: AppSettings) => AppSettings,
  options?: UpdateSettingsWithOptions
): Promise<void> {
  if (composedGet === null) {
    return Promise.reject(new Error("the settings store is not created yet"));
  }
  return composedGet().updateSettingsWith(update, options);
}
