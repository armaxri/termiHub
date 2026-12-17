import { useAppStore } from "@/store/appStore";
import { useInlineRename, type InlineRename } from "@/hooks/useInlineRename";
import { sessionTabId } from "@/components/SplitView/paneA11y";

/**
 * Inline rename of a panel's tabs (#7929), through the one inline-rename hook
 * of every named item (#7908): F2 on the focused tab, double-click or the
 * menus' "Rename" turn the tab's title into the field. Enter or leaving the
 * field saves, Escape cancels, and an empty name restores the tab's automatic
 * title. Focus goes back to the tab afterwards.
 */
export function useTabInlineRename(): InlineRename {
  const renameTabByUser = useAppStore((s) => s.renameTabByUser);
  return useInlineRename({
    rename: (id, name) => renameTabByUser(id, name),
    focusRow: (id) => document.getElementById(sessionTabId(id))?.focus(),
  });
}
