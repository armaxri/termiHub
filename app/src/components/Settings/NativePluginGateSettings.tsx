import { useCallback, useEffect, useMemo, useState } from "react";
import { useTauriListener } from "@/hooks/useTauriListener";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { usePluginSandbox } from "@/store/usePluginSandbox";
import {
  acknowledgeNativePlugin,
  enablePlugin,
  isTrustBindingRefusal,
  revokeNativePluginTrust,
  setNativePluginsEnabled,
} from "@/services/api";
import type { InstalledPlugin, NativePluginTrust } from "@/types/plugin";
import { ConfirmDialog, ListEmptyState, Toggle, toast } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { SettingsField } from "./SettingsField";
import { NativePluginRow, openSessionsLabel } from "./NativePluginRow";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { NATIVE_PLUGIN_GATE_ANCHOR } from "./settingsAnchors";
import { registeredDefaultState } from "./settingDefaultRules";
import { fetchNativePluginTrust, useKnownNativePluginsEnabled } from "./nativePluginGateState";
import { quoteName } from "@/utils/joinWords";

/**
 * The one id of the "couldn't load" toast, so repeated loads (the effect, a
 * plugin-changed event, Retry) replace it instead of stacking copies (#8452).
 */
export const NATIVE_PLUGIN_TRUST_LOAD_TOAST_ID = "native-plugin-trust-load";

/**
 * Settings → Plugins → the native plugin trust gate
 * and sandbox status (#4188).
 *
 * Native plugin backends are dynamic libraries. Each runs in its own sandboxed
 * plugin process (ADR-19), and every row shows its isolation, process status
 * and access from the backend `plugin-sandbox` region. To invert the former install-time trust
 * model, they are:
 *
 * 1. **Default-OFF globally** — no native plugin loads unless this switch is on;
 * 2. **Per-plugin acknowledged** — even then, each native plugin loads only after
 *    the user explicitly trusts it, bound to its exact library hash (a changed
 *    binary must be re-trusted).
 *
 * The disclosure text is fetched from the backend so it can never drift from the
 * gate it describes. Sandboxed-JS / theme plugins are a separate surface and are
 * unaffected by this setting (see {@link FrontendPluginGateSettings}).
 */
export function NativePluginGateSettings() {
  const plugins = useAppStore((s) => s.plugins);
  const settings = useProjectedSettings();
  // Re-render the marker when the switch's known state changes (#8402).
  useKnownNativePluginsEnabled();
  const loadPlugins = useAppStore((s) => s.loadPlugins);
  const sandbox = usePluginSandbox();
  const [trust, setTrust] = useState<NativePluginTrust | null>(null);
  // Switching native plugins off ends every open plugin session; with any
  // open, it waits for this confirmation first (#4379).
  const [confirmDisable, setConfirmDisable] = useState(false);

  const load = useCallback(async function loadTrust(): Promise<void> {
    try {
      // The marker and the "changed" filter read the switch from the same
      // loader (#8402); an empty answer is the default state (#8452).
      setTrust(await fetchNativePluginTrust());
      toast.dismiss(NATIVE_PLUGIN_TRUST_LOAD_TOAST_ID);
    } catch (err) {
      // The raw error goes to the log; the toast says it in plain words (#8452).
      frontendLog("native_plugin_gate", `failed to load native-plugin trust: ${errorMessage(err)}`);
      toast.failure({
        id: NATIVE_PLUGIN_TRUST_LOAD_TOAST_ID,
        title: `Couldn't load native-plugin trust`,
        reason: "termiHub couldn't read which native plugins you trust.",
        next: "Native plugins stay off until it loads.",
        retry: () => void loadTrust(),
      });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Enabling/acknowledging/revoking (here or on the plugin detail panel) emits
  // the plugin-changed event; re-fetch so the acknowledgment list stays current.
  useTauriListener<void>("plugin-changed", () => void load(), "native_plugin_gate");

  /** Installed native plugins — those declaring a terminal-backend extension. */
  const nativePlugins = useMemo(
    () => plugins.filter((p) => p.manifest.extensions.terminalBackend != null),
    [plugins]
  );

  /** Open sessions across every native plugin, from the `plugin-sandbox` region. */
  const openSessions = useMemo(
    () =>
      nativePlugins.reduce(
        (sum, p) => sum + (sandbox.plugins[p.manifest.id]?.process?.sessions ?? 0),
        0
      ),
    [nativePlugins, sandbox]
  );

  const acknowledgments = useMemo(
    () => new Map((trust?.acknowledged ?? []).map((a) => [a.id, a])),
    [trust]
  );

  const applyGlobal = useCallback(
    async (checked: boolean) => {
      try {
        await setNativePluginsEnabled(checked);
        await load();
      } catch (err) {
        toast.failure({ title: `Couldn't update native plugins`, reason: err });
        throw err;
      }
    },
    [load]
  );

  const handleToggleGlobal = useCallback(
    async (checked: boolean) => {
      if (!checked && openSessions > 0) {
        setConfirmDisable(true);
        return;
      }
      await applyGlobal(checked);
    },
    [applyGlobal, openSessions]
  );

  const handleConfirmDisable = useCallback(async () => {
    await applyGlobal(false);
    setConfirmDisable(false);
  }, [applyGlobal]);

  /**
   * Acknowledge `plugin` with the trust binding its row rendered (#4419). When
   * the host refuses because the plugin changed since it was shown, re-fetch
   * the plugin list and the trust state so the row shows the current build and
   * access, and resolve (the dialog closes) instead of throwing.
   */
  const acknowledge = useCallback(
    async (
      plugin: InstalledPlugin,
      options: { acceptUnverifiedToolchain: boolean; acceptReducedIsolation?: boolean },
      verb: "trust" | "load"
    ) => {
      try {
        await acknowledgeNativePlugin(plugin.manifest.id, plugin.trustSnapshot, options);
        // The plugin's row shows it trusted and loaded (#5859).
        await load();
      } catch (err) {
        if (isTrustBindingRefusal(err)) {
          frontendLog(
            "native_plugin_gate",
            `trust for ${plugin.manifest.id} refused (${err.code}); re-fetching`
          );
          toast.failure({
            title: `Couldn't ${verb} ${quoteName(plugin.manifest.name)}`,
            reason: err.message,
          });
          await Promise.all([loadPlugins(), load()]);
          return;
        }
        toast.failure({
          title: `Couldn't ${verb} ${quoteName(plugin.manifest.name)}`,
          reason: err,
        });
        throw err;
      }
    },
    [load, loadPlugins]
  );

  const handleTrust = useCallback(
    (plugin: InstalledPlugin, acceptUnverifiedToolchain: boolean) => {
      return acknowledge(plugin, { acceptUnverifiedToolchain }, "trust");
    },
    [acknowledge]
  );

  const handleAcceptReducedIsolation = useCallback(
    (plugin: InstalledPlugin, acceptUnverifiedToolchain: boolean) => {
      return acknowledge(
        plugin,
        { acceptUnverifiedToolchain, acceptReducedIsolation: true },
        "load"
      );
    },
    [acknowledge]
  );

  const handleRestart = useCallback(
    async (plugin: InstalledPlugin, reenable: boolean) => {
      const name = plugin.manifest.name;
      try {
        // Enabling re-runs the load path: a running plugin restarts, one
        // disabled after crashes gets a fresh crash budget.
        await enablePlugin(plugin.manifest.id);
        await load();
        // toast-policy: no-in-place-surface — a restart leaves the plugin's row unchanged
        toast.success(reenable ? `Switched on ${name}` : `Restarted ${name}`);
      } catch (err) {
        toast.failure({
          title: `Couldn't ${reenable ? "switch on" : "restart"} ${quoteName(name)}`,
          reason: err,
        });
        throw err;
      }
    },
    [load]
  );

  const handleRevoke = useCallback(
    async (plugin: InstalledPlugin) => {
      const name = plugin.manifest.name;
      try {
        await revokeNativePluginTrust(plugin.manifest.id);
        await load();
      } catch (err) {
        toast.failure({ title: `Couldn't revoke ${quoteName(name)}`, reason: err });
        throw err;
      }
    },
    [load]
  );

  const enabled = trust?.enabled ?? false;

  return (
    <div className="settings-panel__category">
      <div className="settings-panel__section" data-testid="settings-native-plugin-gate">
        <SettingsSectionHeading>Native plugins</SettingsSectionHeading>
        <p className="settings-panel__description" data-testid="native-plugin-disclosure">
          {trust?.disclosure ?? "Native plugins run in a separate, sandboxed process."}
        </p>

        <SettingsField
          label="Enable native plugins"
          hint="Each native plugin must still be trusted below before it loads."
          help="Theme and JavaScript plugins are unaffected by this setting."
          hintTestId="settings-native-plugins-enabled-hint"
          helpTestId="settings-native-plugins-enabled-help"
          hintVariant="warning"
          anchor={NATIVE_PLUGIN_GATE_ANCHOR}
          // Reset turns the switch off the way the switch does, through the
          // confirmation while native plugin sessions are open.
          defaultState={registeredDefaultState(
            "nativePluginsEnabled",
            settings,
            () => void handleToggleGlobal(false)
          )}
        >
          <Toggle
            checked={enabled}
            onCheckedChange={handleToggleGlobal}
            data-testid="settings-native-plugins-enabled"
          />
        </SettingsField>
        <ConfirmDialog
          open={confirmDisable}
          variant="warn"
          title="Switch off native plugins?"
          message={`This ends the ${openSessionsLabel(openSessions)} of your native plugins.`}
          confirmLabel="Switch off"
          confirmVariant="danger"
          confirmErrorToast={false}
          onConfirm={handleConfirmDisable}
          onCancel={() => setConfirmDisable(false)}
          testIdBase="native-plugins-disable"
          data-testid="native-plugins-disable-dialog"
        />

        <div className="settings-panel__subsection-title">Trusted native plugins</div>
        <p className="settings-panel__description">
          Each native plugin loads only after you trust it, bound to its exact library. If a
          plugin&apos;s library changes, you must trust it again. Revoking trust unloads it
          immediately.
        </p>

        {nativePlugins.length === 0 ? (
          <ListEmptyState
            title="No native plugins yet"
            hint="A native plugin you install is listed here for you to trust."
            data-testid="native-plugins-empty"
          />
        ) : (
          <ul className="settings-panel__file-list">
            {nativePlugins.map((p) => (
              <NativePluginRow
                key={p.manifest.id}
                plugin={p}
                ack={acknowledgments.get(p.manifest.id)}
                nativeEnabled={enabled}
                sandbox={sandbox}
                onTrust={handleTrust}
                onAcceptReducedIsolation={handleAcceptReducedIsolation}
                onRestart={handleRestart}
                onRevoke={handleRevoke}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
