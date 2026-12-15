import { useCallback, useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { getComposedLayout } from "@/store/layoutHelpers";
import { findSerialPortHolderTab } from "@/store/tabQueries";
import { findLeafByTab } from "@/utils/panelTree";
import type { SerialPortHolder } from "@/utils/serialPortHolder";

/**
 * The other tab holding this tab's serial port (#7109), while `active` (a
 * busy failure on a serial tab); `null` otherwise. Re-derived as tabs connect
 * and close, so the screen falls back to the plain busy copy once that tab
 * lets the port go.
 */
export function useSerialPortHolder(tabId: string, active: boolean): SerialPortHolder | null {
  // A string key keeps the selector's result stable between store updates.
  const key = useAppStore((s) => {
    if (!active) return "";
    const holder = findSerialPortHolderTab(s, tabId);
    return holder ? JSON.stringify([holder.tabId, holder.title, holder.panelId]) : "";
  });
  return useMemo(() => {
    if (!key) return null;
    const [holderTabId, title, panelId] = JSON.parse(key) as [string, string, string];
    return { tabId: holderTabId, title, panelId };
  }, [key]);
}

/** Bring `holder`'s tab to the front, switching tab group when it is in another one. */
export function useSwitchToHolderTab(): (holder: SerialPortHolder) => void {
  const setActiveTabGroup = useAppStore((s) => s.setActiveTabGroup);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  return useCallback(
    (holder: SerialPortHolder) => {
      const { tabGroups } = getComposedLayout(useAppStore.getState());
      const group = tabGroups.find((g) => findLeafByTab(g.rootPanel, holder.tabId) !== null);
      if (group) setActiveTabGroup(group.id);
      setActiveTab(holder.tabId, holder.panelId);
    },
    [setActiveTabGroup, setActiveTab]
  );
}
