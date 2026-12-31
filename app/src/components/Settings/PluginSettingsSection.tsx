import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Puzzle } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useKeyedDebouncedCallback } from "@/hooks/useDebounce";
import type { InstalledPlugin, JsonValue } from "@/types/plugin";
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  ListEmptyState,
  InlineStatus,
  toast,
} from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { ConnectionSettingsForm } from "@/components/DynamicForm";
import { hasSettings, pluginTypeIcon } from "@/components/Plugins/pluginPresentation";
import { pluginSettingsDefaults, pluginSettingsToSchema } from "./pluginSettingsSchema";
import "./PluginSettingsSection.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { clock } from "@/utils/clock";
import { scrollIntoViewRespectingMotion } from "@/utils/reduceMotion";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
import { revealSidebarView } from "@/services/sidebarFocus";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { quoteName } from "@/utils/joinWords";
import { SettingsNotSavedMark, SettingsSavedMark } from "./settingsSavedAck";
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
  // The latest values per plugin, for a save retried outside a render.
  const valuesRef = useRef(values);
  valuesRef.current = values;
  // Per-plugin reason the stored settings could not be read (#9951). A plugin
  // with a read failure mounts no form, so its defaults can never be saved
  // over the values it really has.
  const [readErrors, setReadErrors] = useState<Record<string, string>>({});
  // Per-plugin reason its last save failed (#9951), shown on its card.
  const [saveErrors, setSaveErrors] = useState<Record<string, string>>({});
  const [savedAckId, setSavedAckId] = useState<string | null>(null);
  // Whether the section is on screen: a save that fails after it is gone
  // (flushed on unmount) can only be told in a toast (#9951).
  const mountedRef = useRef(true);
  // `ackTimer` is a plain clear-the-ack delay, not a debounce.
  const ackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const groupRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Bumped by every (re)load of the configurable set, so a read that resolves
  // after the set changed or the section unmounted is ignored.
  const loadGeneration = useRef(0);

  /**
   * Read one plugin's persisted settings, layered over the schema defaults. A
   * failed read records its reason instead of falling back to the defaults
   * (#9951): showing them as saved would let the next edit overwrite the
   * stored values.
   */
  const loadSettings = useCallback(
    (p: InstalledPlugin) => {
      const { id, settings } = p.manifest;
      const generation = loadGeneration.current;
      const defaults = pluginSettingsDefaults(settings ?? {});
      getPluginSettings(id).then(
        (stored) => {
          if (generation !== loadGeneration.current || !mountedRef.current) return;
          setReadErrors(({ [id]: _cleared, ...rest }) => rest);
          setValues((prev) => ({ ...prev, [id]: { ...defaults, ...stored } }));
        },
        (err: unknown) => {
          if (generation !== loadGeneration.current || !mountedRef.current) return;
          setReadErrors((prev) => ({ ...prev, [id]: errorMessage(err) }));
        }
      );
    },
    [getPluginSettings]
  );

  // Load each configurable plugin's settings. Runs whenever the configurable
  // set changes (install/enable).
  useEffect(() => {
    loadGeneration.current += 1;
    for (const p of configurable) loadSettings(p);
    return () => {
      loadGeneration.current += 1;
    };
  }, [configurable, loadSettings]);

  /** Read a plugin's settings again after a failed read (#9951). */
  const retryRead = useCallback(
    (p: InstalledPlugin) => {
      setReadErrors(({ [p.manifest.id]: _cleared, ...rest }) => rest);
      loadSettings(p);
    },
    [loadSettings]
  );

  /**
   * Persist one plugin's settings. A failure is shown on its card with Retry
   * (#9951) and kept quietly in the notification record; once the section is
   * gone, a toast is the only place left to say it.
   */
  const persist = useCallback(
    (pluginId: string, typed: Record<string, JsonValue>) => {
      updatePluginSettings(pluginId, typed)
        .then(() => {
          if (!mountedRef.current) return;
          setSaveErrors(({ [pluginId]: _cleared, ...rest }) => rest);
          setSavedAckId(pluginId);
          if (ackTimer.current) clock.clearTimeout(ackTimer.current);
          ackTimer.current = clock.setTimeout(() => setSavedAckId(null), SAVED_ACK_MS);
        })
        .catch((err: unknown) => {
          frontendLog("plugin_settings", `save ${pluginId} failed: ${errorMessage(err)}`);
          const name =
            useAppStore.getState().plugins.find((p) => p.manifest.id === pluginId)?.manifest.name ??
            pluginId;
          const shownInPlace = mountedRef.current;
          toast.failure({
            title: `Couldn't save ${quoteName(name)} settings`,
            reason: err,
            quiet: shownInPlace,
          });
          if (!shownInPlace) return;
          setSavedAckId((current) => (current === pluginId ? null : current));
          setSaveErrors((prev) => ({ ...prev, [pluginId]: errorMessage(err) }));
        });
    },
    [updatePluginSettings]
  );

  // One independent debounced save per plugin id, so edits to one plugin never
  // delay or drop another's pending save. Pending saves are flushed on unmount
  // (#9951), so an edit made just before leaving Settings is not lost.
  const debouncedSave = useKeyedDebouncedCallback(persist, SAVE_DEBOUNCE_MS, {
    flushOnUnmount: true,
  });

  /** Save a plugin's current values again after a failed save (#9951). */
  const retrySave = useCallback(
    (pluginId: string) => {
      const current = valuesRef.current[pluginId];
      if (!current) return;
      debouncedSave.cancel(pluginId);
      persist(pluginId, current);
    },
    [debouncedSave, persist]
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
        {none ? (
          // With nothing installed the next step is the "Add a plugin" section
          // below, which the text points at; the sidebar has nothing to show (#8452).
          <ListEmptyState
            title="No plugins yet"
            hint="Add one with Browse, From file or From URL below."
            data-testid="plugin-settings-empty"
          />
        ) : (
          <EmptyState
            variant="panel"
            title="Installed plugins have no settings."
            description="Switch them on or off, or uninstall them, in the Plugins view."
            action={<OpenPluginsViewButton />}
            data-testid="plugin-settings-empty"
          />
        )}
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
          readError={readErrors[plugin.manifest.id]}
          saveError={saveErrors[plugin.manifest.id]}
          saved={savedAckId === plugin.manifest.id}
          onRetryRead={() => retryRead(plugin)}
          onRetrySave={() => retrySave(plugin.manifest.id)}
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
    revealSidebarView("plugins");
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
  /** Why the persisted settings could not be read; the form is then not mounted. */
  readError: string | undefined;
  /** Why the last save failed, shown on the card until a save succeeds. */
  saveError: string | undefined;
  saved: boolean;
  onRetryRead: () => void;
  onRetrySave: () => void;
  highlighted: boolean;
  onChange: (next: Record<string, unknown>) => void;
  registerRef: (el: HTMLDivElement | null) => void;
}

/** One plugin's settings card: identity/badge header plus its `DynamicForm`. */
function PluginSettingsGroup({
  plugin,
  values,
  readError,
  saveError,
  saved,
  onRetryRead,
  onRetrySave,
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
        <Badge>plugin</Badge>
        {/* The shared "Saved" / "Not saved" marks other settings show (#9951),
            announced through the live region beside them. */}
        <span className="plugin-settings__saved">
          {saveError ? <SettingsNotSavedMark /> : saved ? <SettingsSavedMark /> : null}
          <span
            className="sr-only"
            role="status"
            aria-live="polite"
            data-testid={`plugin-settings-saved-${manifest.id}`}
          >
            {saved && !saveError ? "Saved" : ""}
          </span>
        </span>
      </div>
      {manifest.description && (
        <p className="settings-panel__description">{manifest.description}</p>
      )}

      {saveError && (
        <InlineStatus
          kind="error"
          role="alert"
          testId={`plugin-settings-save-error-${manifest.id}`}
          message={
            <>
              Couldn&apos;t save the last change. {reasonLine(saveError)}{" "}
              <Button
                variant="link"
                size="sm"
                onClick={onRetrySave}
                errorToast={false}
                data-testid={`plugin-settings-save-retry-${manifest.id}`}
              >
                Retry
              </Button>
            </>
          }
        />
      )}

      {/* A failed read mounts no form (#9951): its defaults are not the stored
          values, and the first edit would save them over those. Otherwise gate
          the form on loaded values: ConnectionSettingsForm seeds its state from
          `settings` only on mount, so mounting before the persisted values
          arrive would strand them. Until then, show a light placeholder. */}
      {readError !== undefined ? (
        <Callout
          tone="danger"
          role="alert"
          title="Couldn't read the saved settings"
          data-testid={`plugin-settings-read-error-${manifest.id}`}
          actions={
            <Button
              variant="secondary"
              size="sm"
              icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
              onClick={onRetryRead}
              errorToast={false}
              data-testid={`plugin-settings-read-retry-${manifest.id}`}
            >
              Retry
            </Button>
          }
        >
          <p>{reasonLine(readError)}</p>
          <p>Nothing was changed. Editing is off until they load.</p>
        </Callout>
      ) : values ? (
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

/** The first line of a failure's reason, first letter capitalised. */
function reasonLine(message: string): string {
  const first = message.trim().split(/\r?\n/, 1)[0].trim();
  return first.charAt(0).toUpperCase() + first.slice(1);
}
