/**
 * Picking another serial port for a tab whose configured port is missing
 * (#6932): the "Use COM5" actions of the "Serial port not found" screen.
 *
 * The chosen port is put into the tab's in-memory config and a fresh connect
 * starts with it, so it holds for this session only. Saving it to the
 * connection is a separate, explicit choice.
 */
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { tf } from "@/i18n/catalog";
import type { ConnectionConfig } from "@/types/terminal";
import { markTerminalRefocusPending } from "@/components/Terminal/terminalRefocus";

/** Reconnect `tabId` on serial port `port`, for this session only. */
export function connectTabOnSerialPort(tabId: string, port: string): void {
  const store = useAppStore.getState();
  const tab = collectLiveTabs(store).find((t) => t.id === tabId);
  if (!tab || tab.config.type !== "serial") return;
  const settings: Record<string, unknown> = { ...(tab.config.config ?? {}), port };
  store.setTabConnectionConfig(tabId, { ...tab.config, config: settings } as ConnectionConfig);
  markTerminalRefocusPending(tabId);
  store.startFreshShellForTab(tabId);
}

/** Write `port` into the saved connection `connectionId` (the explicit "Save" step). */
export async function saveSerialPortToConnection(
  connectionId: string,
  port: string
): Promise<void> {
  const saved = currentConnectionsView().connections.find((c) => c.id === connectionId);
  if (!saved) return;
  const persisted = await useAppStore.getState().updateConnection({
    ...saved,
    config: { ...saved.config, config: { ...saved.config.config, port } },
  });
  // toast-policy: off-screen (the saved connection is in the editor, not the tab)
  if (persisted) toast.success(tf("serialPort.pick.saved", { port }));
}
