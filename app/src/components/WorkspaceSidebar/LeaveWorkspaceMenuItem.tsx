import { DoorOpen } from "lucide-react";
import { MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { getActionAccelerator } from "@/services/keybindings";
import { actionLabel } from "@/services/actionLabel";

/**
 * The glyph of "Leave workspace" (#8543), on every surface that offers it: the
 * active row's menu, the status-bar workspace menu and the palette.
 */
export const LEAVE_WORKSPACE_ICON = DoorOpen;

/** Leave the active workspace: its settings stop applying, the tabs stay. */
export function leaveActiveWorkspace(): void {
  void useAppStore.getState().leaveWorkspace();
}

/**
 * "Leave workspace" (#8543), one item for the active workspace row's menu and
 * the status-bar workspace menu, so the two look and act alike.
 */
export function LeaveWorkspaceMenuItem({ testId }: { testId: string }) {
  return (
    <MenuItem
      icon={<LEAVE_WORKSPACE_ICON size={ICON_SIZE.sm} aria-hidden="true" />}
      onSelect={leaveActiveWorkspace}
      data-testid={testId}
      shortcut={getActionAccelerator("leave-workspace")}
    >
      {actionLabel("leave-workspace")}
    </MenuItem>
  );
}
