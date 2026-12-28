import { useAppStore } from "@/store/appStore";
import { revealSidebarView } from "@/services/sidebarFocus";
import { modalIsOpen, onEachFrame } from "@/services/frameFocus";

/** The rendered row of `pluginId` in the Plugins list, if any. */
function pluginRow(pluginId: string): HTMLElement | undefined {
  const testId = `plugin-row-${pluginId}`;
  return Array.from(document.querySelectorAll<HTMLElement>('[role="treeitem"]')).find(
    (row) => row.dataset.testid === testId
  );
}

/**
 * Show one plugin (#9843): the Plugins view, the plugin selected (its detail
 * panel opens, where the fix is) and its row focused once it renders. The
 * plugins chip and "Review plugin updates" use it, as the Agents chip uses
 * `showRemoteAgent`. A Plugins view that already shows stays open.
 */
export function showPlugin(pluginId: string): void {
  const { layoutConfig, updateLayoutConfig, selectPlugin } = useAppStore.getState();
  if (!layoutConfig.sidebarVisible) updateLayoutConfig({ sidebarVisible: true });
  revealSidebarView("plugins");
  selectPlugin(pluginId);
  onEachFrame(() => {
    if (useAppStore.getState().sidebarView !== "plugins") return true;
    // The palette still closing: its focus trap would pull focus straight back.
    if (modalIsOpen()) return false;
    const row = pluginRow(pluginId);
    if (!row) return false;
    row.scrollIntoView?.({ block: "nearest" });
    row.focus();
    return true;
  });
}
