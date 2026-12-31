import { useContext, useEffect } from "react";
import { useAppStore } from "@/store/appStore";
import { NETWORK_TOOL_TAB_LABEL } from "@/utils/networkToolTabTitle";
import { NetworkToolTabContext } from "./networkToolTab";

/**
 * Names the HTTP monitor page's tab after the monitor it shows (#9934), as a
 * service editor's tab carries its item's name; `null` gives it the tool's
 * name back. A tab the user renamed keeps their name, and a page outside a
 * tab (a unit test) does nothing.
 */
export function useMonitorTabTitle(name: string | null): void {
  const tabId = useContext(NetworkToolTabContext);
  const title = name?.trim() || NETWORK_TOOL_TAB_LABEL["http-monitor"];
  useEffect(() => {
    if (!tabId) return;
    const state = useAppStore.getState();
    const content = state.tabContent[tabId];
    if (!content || content.autoTitle !== undefined || content.title === title) return;
    state.renameTab(tabId, title);
  }, [tabId, title]);
}
