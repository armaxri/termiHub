import { Merge } from "lucide-react";
import { MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { actionLabel } from "@/services/actionLabel";
import { getActionAccelerator } from "@/services/keybindings";
import { mergePanel, panelMergeTarget } from "@/utils/panelMove";

/** Props for {@link MergePanelMenuItem}. */
export interface MergePanelMenuItemProps {
  /** The panel the menu was opened in. */
  panelId: string;
}

/**
 * "Merge panel" in the terminal menu's split group (#9750): the way back from
 * Split right / Split down, named and keyed as the toolbar's "…" menu and the
 * palette name it. Shown only while the panel has a neighbour to merge into;
 * it merges this panel, keeping its sessions (#6750). Rendered inside the open
 * menu, so it reads the layout only then.
 */
export function MergePanelMenuItem({ panelId }: MergePanelMenuItemProps) {
  if (panelMergeTarget(panelId) === null) return null;
  return (
    <MenuItem
      icon={<Merge size={ICON_SIZE.sm} />}
      shortcut={getActionAccelerator("merge-panel")}
      onSelect={() => mergePanel(panelId)}
      data-testid="terminal-context-merge-panel"
    >
      {actionLabel("merge-panel")}
    </MenuItem>
  );
}
