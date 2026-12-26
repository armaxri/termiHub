import { useCallback, useState, type ReactElement } from "react";
import { ConfirmDialog } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { useLayoutRenderTree } from "@/store/layoutSelectors";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import type { InstalledPlugin } from "@/types/plugin";
import { withLoggedFallback } from "@/utils/loggedFallback";
import {
  countPluginSavedConnections,
  countPluginSessions,
  openSessionsText,
  uninstallMessage,
} from "./pluginSessionImpact";

/** What {@link usePluginActions} returns. */
export interface PluginActions {
  /** Enable (or retry) the plugin; the store toasts the progress and a failure. */
  enable: (plugin: InstalledPlugin) => Promise<void>;
  /** Disable it: asks first when that would end its open sessions (#6924). */
  requestDisable: (plugin: InstalledPlugin) => Promise<void> | void;
  /** Uninstall it: always asks, naming the sessions and connections it affects. */
  requestUninstall: (plugin: InstalledPlugin) => void;
  /** The two confirmations. Render them once, beside the actions. */
  dialogs: ReactElement;
}

/**
 * The one way to enable, disable and uninstall a plugin (#7967): the detail
 * panel's buttons and the Plugins list's row menu and keys use it, so both
 * ask the same questions. An uninstall cannot be undone, so it always asks
 * ("Uninstall …?", naming the open sessions it ends and the saved connections
 * that stop working); a disable asks only when it would end open sessions.
 */
export function usePluginActions(): PluginActions {
  const enablePlugin = useAppStore((s) => s.enablePlugin);
  const disablePlugin = useAppStore((s) => s.disablePlugin);
  const uninstallPlugin = useAppStore((s) => s.uninstallPlugin);
  const rootPanel = useLayoutRenderTree();
  const { connections } = useProjectedConnections();
  const [uninstalling, setUninstalling] = useState<InstalledPlugin | null>(null);
  const [disabling, setDisabling] = useState<InstalledPlugin | null>(null);

  const enable = useCallback(
    (plugin: InstalledPlugin) => enablePlugin(plugin.manifest.id),
    [enablePlugin]
  );

  const requestDisable = useCallback(
    (plugin: InstalledPlugin): Promise<void> | void => {
      if (countPluginSessions(plugin, rootPanel) > 0) {
        setDisabling(plugin);
        return;
      }
      return disablePlugin(plugin.manifest.id);
    },
    [rootPanel, disablePlugin]
  );

  const requestUninstall = useCallback((plugin: InstalledPlugin) => setUninstalling(plugin), []);

  // The confirm closes first (#7160): the uninstall then closes the plugin's
  // tab, and its confirmation toast must not land in the closing dialog's
  // status line. The loading toast shows the progress; a failure toasts its
  // reason.
  const handleUninstall = () => {
    const plugin = uninstalling;
    setUninstalling(null);
    if (!plugin) return;
    return withLoggedFallback(
      uninstallPlugin(plugin.manifest.id),
      undefined,
      "plugin_actions",
      "uninstall failed (the store toasted it)",
      "debug"
    );
  };
  const handleConfirmDisable = async () => {
    if (!disabling) return;
    await disablePlugin(disabling.manifest.id);
    setDisabling(null);
  };

  const dialogs = (
    <>
      <ConfirmDialog
        confirmVariant="danger"
        open={uninstalling !== null}
        title={`Uninstall ${uninstalling?.manifest.name ?? ""}?`}
        variant="danger"
        confirmLabel="Uninstall"
        message={uninstallMessage(
          countPluginSessions(uninstalling ?? undefined, rootPanel),
          countPluginSavedConnections(uninstalling ?? undefined, connections)
        )}
        confirmErrorToast={false}
        onConfirm={handleUninstall}
        onCancel={() => setUninstalling(null)}
        testIdBase="plugin-uninstall"
      />
      <ConfirmDialog
        confirmVariant="danger"
        open={disabling !== null}
        title={tf("plugin.confirm.switchOff", { name: disabling?.manifest.name ?? "" })}
        variant="warn"
        confirmLabel={t("plugin.menu.switchOff")}
        message={`This ends its ${openSessionsText(countPluginSessions(disabling ?? undefined, rootPanel))}.`}
        confirmErrorToast={false}
        onConfirm={handleConfirmDisable}
        onCancel={() => setDisabling(null)}
        testIdBase="plugin-disable"
      />
    </>
  );

  return { enable, requestDisable, requestUninstall, dialogs };
}
