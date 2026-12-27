/**
 * The palette's workspace command (#8543): "Leave workspace: <name>" while a
 * workspace is active, the same action as the active row's menu and the
 * status-bar workspace menu.
 */
import type { AppCommand } from "@/services/appCommands";
import { getActiveWorkspace } from "@/services/workspaceSettings";
import { useAppStore } from "@/store/appStore";
import { tf } from "@/i18n/catalog";
import {
  LEAVE_WORKSPACE_ICON,
  leaveActiveWorkspace,
} from "@/components/WorkspaceSidebar/LeaveWorkspaceMenuItem";

/** What else finds "Leave workspace", in the palette and Settings ▸ Keyboard (#9478). */
export const LEAVE_WORKSPACE_ALIASES: readonly string[] = [
  "Close workspace",
  "Exit workspace",
  "Stop using workspace settings",
];

/** Why "Leave workspace" is not offered (#9653): no workspace is active. */
export const LEAVE_WORKSPACE_UNAVAILABLE = "You're not in a workspace";

/** "Leave workspace: <name>" while a workspace is active, else nothing. */
export function workspaceCommands(): AppCommand[] {
  const name = getActiveWorkspace()?.name ?? useAppStore.getState().activeWorkspaceName;
  if (name === null) return [];
  return [
    {
      id: "leave-workspace",
      label: tf("workspace.leave.palette", { name }),
      icon: LEAVE_WORKSPACE_ICON,
      aliases: LEAVE_WORKSPACE_ALIASES,
      run: leaveActiveWorkspace,
    },
  ];
}
