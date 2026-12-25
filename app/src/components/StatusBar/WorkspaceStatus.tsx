import { LayoutGrid } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  Tooltip,
} from "@/components/ui";
import {
  isOverriddenByWorkspace,
  useActiveWorkspace,
  type ActiveWorkspaceInfo,
  type WorkspaceOverridableKey,
} from "@/services/workspaceSettings";
import { useActiveWorkspaceSummary } from "@/components/WorkspaceSidebar/activeWorkspace";
import { LeaveWorkspaceMenuItem } from "@/components/WorkspaceSidebar/LeaveWorkspaceMenuItem";
import { t } from "@/i18n/catalog";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { StatusBarName } from "./StatusBarLabel";
import { quoteName } from "@/utils/joinWords";

/** The overridable settings, in the words the status item uses. */
const OVERRIDE_WORDS: readonly [WorkspaceOverridableKey, string][] = [
  ["theme", "theme"],
  ["fontFamily", "font"],
  ["fontSize", "font size"],
];

/** The settings `info` overrides, in words ("theme, font size"), or `null`. */
export function workspaceOverrideSummary(info: ActiveWorkspaceInfo | null): string | null {
  const words = OVERRIDE_WORDS.filter(([key]) => isOverriddenByWorkspace(info, key)).map(
    ([, word]) => word
  );
  return words.length > 0 ? words.join(", ") : null;
}

/**
 * Status-bar item for the active workspace (#6523): its name, and which
 * global settings it overrides, so a theme that "won't change" explains
 * itself. Clicking it opens a menu (#8543): "Show workspaces" and "Leave
 * workspace", which stops applying the workspace's settings and keeps the
 * tabs. Renders nothing while no workspace is active.
 */
export function WorkspaceStatus() {
  const summary = useActiveWorkspaceSummary();
  const storeName = useAppStore((s) => s.activeWorkspaceName);
  const info = useActiveWorkspace();
  const name = summary?.name ?? storeName ?? info?.name ?? null;

  if (name === null) return null;

  // Only the overrides of the workspace this item names.
  const sameWorkspace = info !== null && (summary ? info.id === summary.id : info.name === name);
  const overrides = sameWorkspace ? workspaceOverrideSummary(info) : null;
  const tooltip =
    `Workspace ${quoteName(name)} is active.` +
    (overrides ? ` It overrides ${overrides}.` : "") +
    " Click to show workspaces or leave it.";

  const showWorkspaces = () => {
    const { sidebarView, sidebarCollapsed, setSidebarView } = useAppStore.getState();
    if (sidebarView !== "workspaces" || sidebarCollapsed) setSidebarView("workspaces");
  };

  return (
    <DropdownMenuRoot>
      <Tooltip content={tooltip} side="top">
        <DropdownMenuTrigger asChild>
          <button
            className="status-bar__item status-bar__item--interactive status-bar__item--with-icon"
            aria-label={tooltip}
            data-testid="workspace-status"
          >
            <LayoutGrid size={ICON_SIZE.xs} aria-hidden="true" />
            <StatusBarName text={name} />
            {overrides && (
              <span className="status-bar__label" data-testid="workspace-status-overrides">
                · overrides {overrides}
              </span>
            )}
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={4}
        data-testid="workspace-status-menu"
      >
        <MenuItem
          icon={<LayoutGrid size={ICON_SIZE.sm} aria-hidden="true" />}
          onSelect={showWorkspaces}
          data-testid="workspace-status-show"
        >
          {t("workspace.show")}
        </MenuItem>
        <LeaveWorkspaceMenuItem testId="workspace-status-leave" />
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
