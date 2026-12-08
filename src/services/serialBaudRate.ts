/**
 * Switching an open serial tab's baud rate (#6931), and saving the switched
 * rate back to its connection.
 *
 * The switch itself is a serial line action (`setBaudRate`, see
 * {@link runSerialLineAction}); the backend reports the port's rate in the
 * line state only when it can switch it in place, so the menus offer the
 * switch exactly then. Saving is a separate, explicit step: a switched rate
 * holds for this session only until the user saves it.
 */
import { create } from "zustand";
import { toast } from "@/components/ui";
import { getComposedLayout, useAppStore } from "@/store/appStore";
import { findLeafByTab } from "@/utils/panelTree";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { tf } from "@/i18n/catalog";
import { connectionConfigFields } from "@/utils/connectionConfigFields";
import { runSerialLineAction, useSerialLineStore } from "@/services/serialLine";
import type { TerminalTab } from "@/types/terminal";

/** A serial tab and its session. */
export interface SerialTabRef {
  id: string;
  sessionId: string;
}

interface BaudRatePromptStore {
  /** The tab whose "Custom rate…" dialog is open, if any. */
  tab: SerialTabRef | null;
  open: (tab: SerialTabRef) => void;
  close: () => void;
}

/**
 * The open "Custom rate…" dialog. Menus close when a row is chosen, so the
 * dialog lives outside them and is opened through this store.
 */
export const useBaudRatePrompt = create<BaudRatePromptStore>((set) => ({
  tab: null,
  open: (tab) => set({ tab }),
  close: () => set({ tab: null }),
}));

/** Switch a serial tab's open port to `rate`. */
export function switchBaudRate(tab: SerialTabRef, rate: number): Promise<void> {
  return runSerialLineAction(tab, { kind: "setBaudRate", baudRate: rate });
}

/** The rate a session's port currently runs at, when it can be switched live. */
export function useLiveBaudRate(sessionId: string | null | undefined): number | undefined {
  return useSerialLineStore((s) => (sessionId ? s.states[sessionId]?.baudRate : undefined));
}

/** The rate a config stores, as a number, or `undefined` when it has none. */
export function configuredBaudRate(config: TerminalTab["config"] | undefined): number | undefined {
  if (!config) return undefined;
  const raw = connectionConfigFields(config).baudRate;
  const rate = typeof raw === "string" ? Number(raw) : raw;
  return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : undefined;
}

/**
 * The live rate when it differs from the one the tab's saved connection
 * stores, so "Save to connection" is worth offering. `undefined` when the
 * tab has no saved local connection or nothing differs. Agent-hosted
 * definitions are saved on the agent and are not offered here.
 */
export function unsavedBaudRate(
  tab: Pick<TerminalTab, "connectionId" | "config"> | null | undefined,
  liveRate: number | undefined
): number | undefined {
  if (!tab || liveRate === undefined || tab.config.type !== "serial" || !tab.connectionId) {
    return undefined;
  }
  const saved = currentConnectionsView().connections.find((c) => c.id === tab.connectionId);
  if (!saved) return undefined;
  return configuredBaudRate(saved.config) === liveRate ? undefined : liveRate;
}

/** A tab of the current layout by id (read once, for a menu that is open). */
export function tabById(tabId: string): TerminalTab | undefined {
  const leaf = findLeafByTab(getComposedLayout(useAppStore.getState()).rootPanel, tabId);
  return leaf?.tabs.find((t) => t.id === tabId);
}

/** Write `rate` into the tab's saved connection (the explicit "Save" step). */
export async function saveBaudRateToConnection(connectionId: string, rate: number): Promise<void> {
  const saved = currentConnectionsView().connections.find((c) => c.id === connectionId);
  if (!saved) return;
  const persisted = await useAppStore.getState().updateConnection({
    ...saved,
    config: { ...saved.config, config: { ...saved.config.config, baudRate: String(rate) } },
  });
  // toast-policy: off-screen (the saved connection is in the editor, not the tab)
  if (persisted) toast.success(tf("serialLine.baudRate.saved", { rate }));
}
