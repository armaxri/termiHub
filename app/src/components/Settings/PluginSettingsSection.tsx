import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Puzzle } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { useKeyedDebouncedCallback } from "@/hooks/useDebounce";
import type { InstalledPlugin, JsonValue } from "@/types/plugin";
import { Button, EmptyState } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { ConnectionSettingsForm } from "@/components/DynamicForm";
import { hasSettings, pluginTypeIcon } from "@/components/Plugins/pluginPresentation";
import { pluginSettingsDefaults, pluginSettingsToSchema } from "./pluginSettingsSchema";
import "./PluginSettingsSection.css";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { clock } from "@/utils/clock";
import { scrollIntoViewRespectingMotion } from "@/utils/reduceMotion";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
/** Debounce before a plugin's edited settings are persisted. */
const SAVE_DEBOUNCE_MS = 300;
/** How long the inline per-plugin "Saved" acknowledgment stays visible. */
const SAVED_ACK_MS = 1500;

interface PluginSettingsSectionProps {
  /**
   * When set, scroll this plugin's group into view and briefly highlight it —
   * used when the Plugin Manager's "Settings…" action deep-links here (#2000).
   */
  focusPluginId?: string | null;
}

/**
 * The Plugins settings category (#2000): one group per installed plugin that
 * declares `settings` in its manifest, each rendered from that schema by the
 * generic `DynamicForm` and persisted through `get_plugin_settings` /
 * `update_plugin_settings`. Plugins that declare no settings never appear here.
 */
export function PluginSettingsSection({ focusPluginId }: PluginSettingsSectionProps) {
  const plugins = useAppStore((s) => s.plugins);
  const getPluginSettings = useAppStore((s) => s.getPluginSettings);
  const updatePluginSettings = useAppStore((s) => s.updatePluginSettings);

  // Plugins with at least one declared setting, in install-list order.
  const configurable = useMemo(() => plugins.filter((p) => hasSettings(p.manifest)), [plugins]);

  // Per-plugin form values, populated once the persisted settings load. A
  // plugin is considered loaded exactly when it has an entry here — the form is
  // gated on this so its (init-only) default values are the correct ones.
  const [values, setValues] = useState<Record<string, Record<string, JsonValue>>>({});
  const [savedAckId, setSavedAckId] = useState<string | null>(null);
  // `ackTimer` is a plain clear-the-ack delay, not a debounce.
  const ackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const groupRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  // Load each configurable plugin's persisted settings, layered over the
  // schema defaults. Runs whenever the configurable set changes (install/enable).
  useEffect(() => {
    let cancelled = false;
    for (const p of configurable) {
      const { id, settings } = p.manifest;
      const defaults = pluginSettingsDefaults(settings ?? {});
      void withLoggedFallback(
        getPluginSettings(id),
        {} as Record<string, JsonValue>,
        "plugin_settings",
        `read the settings of plugin ${id}`
      ).then((stored) => {
        if (cancelled) return;
        setValues((prev) => ({ ...prev, [id]: { ...defaults, ...stored } }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [configurable, getPluginSettings]);

  // One independent debounced save per plugin id, so edits to one plugin never
  // delay or drop another's pending save. Pending saves are cancelled (not
  // flushed) on unmount, by the hook.
  const debouncedSave = useKeyedDebouncedCallback(
    (pluginId: string, typed: Record<string, JsonValue>) => {
      updatePluginSettings(pluginId, typed)
        .then(() => {
          setSavedAckId(pluginId);
          if (ackTimer.current) clock.clearTimeout(ackTimer.current);
          ackTimer.current = clock.setTimeout(() => setSavedAckId(null), SAVED_ACK_MS);
        })
        .catch((err: unknown) => {
          // The store already surfaced a recoverable error toast; only keep a trace.
          frontendLog("plugin_settings", `save ${pluginId} failed: ${errorMessage(err)}`);
        });
    },
    SAVE_DEBOUNCE_MS
  );

  // Clear the ack timer on unmount.
  useEffect(() => {
    return () => {
      if (ackTimer.current) clock.clearTimeout(ackTimer.current);
    };
  }, []);

  // Scroll the deep-linked plugin into view once its group has mounted.
  useEffect(() => {
    if (!focusPluginId) return;
    const el = groupRefs.current.get(focusPluginId);
    if (el) scrollIntoViewRespectingMotion(el, { block: "start" });
  }, [focusPluginId, values]);

  const handleChange = useCallback(
    (pluginId: string) => (next: Record<string, unknown>) => {
      const typed = next as Record<string, JsonValue>;
      setValues((prev) => ({ ...prev, [pluginId]: typed }));

      debouncedSave(pluginId, typed);
    },
    [debouncedSave]
  );

  if (configurable.length === 0) {
    // Say which empty it is (#6476): nothing installed reads differently from
    // installed plugins that simply declare no settings.
    const none = plugins.length === 0;
    return (
      <div
        {...settingAnchorProps(settingAnchor("pluginSettings"))}
        className="settings-panel__category"
        data-testid="plugin-settings-section"
      >
        <SettingsSectionHeading>Installed plugins</SettingsSectionHeading>
        <EmptyState
          variant="panel"
          title={none ? "No plugins installed yet." : "Installed plugins have no settings."}
          description={
            none
              ? "Add one with Browse, From file or From URL below."
              : "Enable, disable or remove them in the Plugins view."
          }
          // With nothing installed the next step is the "Add a plugin" section
          // below, which the text points at; the sidebar has nothing to show (#8452).
          action={none ? undefined : <OpenPluginsViewButton />}
          data-testid="plugin-settings-empty"
        />
      </div>
    );
  }

  return (
    <div
      {...settingAnchorProps(settingAnchor("pluginSettings"))}
      className="settings-panel__category"
      data-testid="plugin-settings-section"
    >
      <SettingsSectionHeading>Installed plugins</SettingsSectionHeading>
      <p className="settings-panel__description">
        Configure settings for installed plugins that declare them. Changes are saved automatically.
      </p>
      <div className="plugin-settings__view-link">
        <OpenPluginsViewButton />
      </div>

      {configurable.map((plugin) => (
        <PluginSettingsGroup
          key={plugin.manifest.id}
          plugin={plugin}
          values={values[plugin.manifest.id]}
          saved={savedAckId === plugin.manifest.id}
          highlighted={focusPluginId === plugin.manifest.id}
          onChange={handleChange(plugin.manifest.id)}
          registerRef={(el) => {
            if (el) groupRefs.current.set(plugin.manifest.id, el);
            else groupRefs.current.delete(plugin.manifest.id);
          }}
        />
      ))}
    </div>
  );
}

/**
 * Shows the Plugins sidebar view, where installed plugins are listed and
 * managed (#6476). Selecting the view that already shows would close the
 * sidebar, so an open Plugins view is left as it is.
 */
function OpenPluginsViewButton() {
  const showPluginsView = useCallback(() => {
    const { sidebarView, setSidebarView } = useAppStore.getState();
    const sidebarHidden = !sidebarShown(useAppStore.getState());
    if (sidebarView !== "plugins" || sidebarHidden) setSidebarView("plugins");
  }, []);
  return (
    <Button
      variant="secondary"
      size="sm"
      icon={<Puzzle size={ICON_SIZE.sm} />}
      onClick={showPluginsView}
      data-testid="plugin-settings-open-view"
    >
      Show plugins in the sidebar
    </Button>
  );
}

interface PluginSettingsGroupProps {
  plugin: InstalledPlugin;
  /** Loaded form values, or undefined until the persisted settings resolve. */
  values: Record<string, JsonValue> | undefined;
  saved: boolean;
  highlighted: boolean;
  onChange: (next: Record<string, unknown>) => void;
  registerRef: (el: HTMLDivElement | null) => void;
}

/** One plugin's settings card: identity/badge header plus its `DynamicForm`. */
function PluginSettingsGroup({
  plugin,
  values,
  saved,
  highlighted,
  onChange,
  registerRef,
}: PluginSettingsGroupProps) {
  const { manifest } = plugin;
  const Icon = pluginTypeIcon(manifest.extensions) ?? Puzzle;
  const schema = useMemo(
    () => pluginSettingsToSchema(manifest.settings ?? {}, manifest.id),
    [manifest.settings, manifest.id]
  );

  return (
    <div
      ref={registerRef}
      className={`settings-panel__section plugin-settings__group${
        highlighted ? " plugin-settings__group--highlighted" : ""
      }`}
      data-testid={`plugin-settings-${manifest.id}`}
    >
      <div className="plugin-settings__header">
        <Icon size={ICON_SIZE.md} className="plugin-settings__icon" aria-hidden="true" />
        <SettingsSectionHeading>{manifest.name}</SettingsSectionHeading>
        <span className="settings-panel__badge">plugin</span>
        <span
          className={`plugin-settings__saved${saved ? " plugin-settings__saved--visible" : ""}`}
          role="status"
          aria-live="polite"
          data-testid={`plugin-settings-saved-${manifest.id}`}
        >
          {saved && (
            <>
              <Check size={ICON_SIZE.xs} aria-hidden="true" />
              Saved
            </>
          )}
        </span>
      </div>
      {manifest.description && (
        <p className="settings-panel__description">{manifest.description}</p>
      )}

      {/* Gate the form on loaded values: ConnectionSettingsForm seeds its state
          from `settings` only on mount, so mounting before the persisted values
          arrive would strand them. Until then, show a light placeholder. */}
      {values ? (
        <ConnectionSettingsForm schema={schema} settings={values} onChange={onChange} />
      ) : (
        <EmptyState
          variant="panel"
          loading
          data-testid={`plugin-settings-loading-${manifest.id}`}
        />
      )}
    </div>
  );
}
