import { LayoutGrid } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { MenuItem, Spinner } from "@/components/ui";
import {
  isOverriddenByWorkspace,
  useActiveWorkspace,
  type ActiveWorkspaceInfo,
  type WorkspaceOverridableKey,
} from "@/services/workspaceSettings";
import {
  useActiveWorkspaceChanged,
  useActiveWorkspaceSummary,
} from "@/components/WorkspaceSidebar/activeWorkspace";
import { useSaveCurrentWorkspace } from "@/components/WorkspaceSidebar/useSaveCurrentWorkspace";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { LeaveWorkspaceMenuItem } from "@/components/WorkspaceSidebar/LeaveWorkspaceMenuItem";
import { t, tf } from "@/i18n/catalog";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { StatusBarName } from "./StatusBarLabel";
import { StatusBarMenu } from "./StatusBarMenu";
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
 * tabs. While the open tabs differ from the saved workspace it says
 * "· changed", and the menu's Update saves them back through the same flow as
 * the Workspaces toolbar (#8956). While a workspace launches it reads
 * "Launching “X”…" beside the shared spinner, wherever the launch came from
 * (the sidebar, the palette, `--workspace`; #9276). Renders nothing while no
 * workspace is active or launching.
 */
export function WorkspaceStatus() {
  const summary = useActiveWorkspaceSummary();
  const storeName = useAppStore((s) => s.activeWorkspaceName);
  const info = useActiveWorkspace();
  const name = summary?.name ?? storeName ?? info?.name ?? null;
  const change = useActiveWorkspaceChanged();
  // Update, with its drop-tabs confirm: the one flow the toolbar uses (#8956).
  const saveFlow = useSaveCurrentWorkspace();
  const launchingName = useAppStore((s) =>
    s.launchingWorkspaceId === null
      ? null
      : (s.workspaces.find((ws) => ws.id === s.launchingWorkspaceId)?.name ?? "")
  );

  if (launchingName !== null) return <WorkspaceLaunchingStatus name={launchingName} />;
  if (name === null) return null;

  // Only the overrides of the workspace this item names.
  const sameWorkspace = info !== null && (summary ? info.id === summary.id : info.name === name);
  const overrides = sameWorkspace ? workspaceOverrideSummary(info) : null;
  const tooltip =
    `Workspace ${quoteName(name)} is active.` +
    (change === "changed" ? ` ${t("workspace.tooltip.changed")}.` : "") +
    (overrides ? ` It overrides ${overrides}.` : "") +
    " Click to show workspaces or leave it.";

  const showWorkspaces = () => {
    const { sidebarView, setSidebarView } = useAppStore.getState();
    const sidebarHidden = !sidebarShown(useAppStore.getState());
    if (sidebarView !== "workspaces" || sidebarHidden) setSidebarView("workspaces");
  };

  return (
    <>
      <StatusBarMenu
        label={tooltip}
        testId="workspace-status"
        className="status-bar__item--with-icon"
        menuTestId="workspace-status-menu"
        value={
          <>
            <LayoutGrid size={ICON_SIZE.xs} aria-hidden="true" />
            <StatusBarName text={name} />
            {change === "changed" && (
              <span className="status-bar__label" data-testid="workspace-status-changed">
                · {t("workspace.changedMarker")}
              </span>
            )}
            {overrides && (
              <span className="status-bar__label" data-testid="workspace-status-overrides">
                · overrides {overrides}
              </span>
            )}
          </>
        }
      >
        <MenuItem
          icon={<LayoutGrid size={ICON_SIZE.sm} aria-hidden="true" />}
          onSelect={showWorkspaces}
          data-testid="workspace-status-show"
        >
          {t("workspace.show")}
        </MenuItem>
        {summary && (
          <MenuItem
            icon={<MEANING_ICONS.updateSaved size={ICON_SIZE.sm} aria-hidden="true" />}
            disabledReason={change === "unchanged" ? t("workspace.update.matches") : null}
            description={change === "unchanged" ? t("workspace.update.matches") : undefined}
            onSelect={() => void saveFlow.updateActive()}
            data-testid="workspace-status-update"
          >
            {`Update ${quoteName(summary.name)}`}
          </MenuItem>
        )}
        <LeaveWorkspaceMenuItem testId="workspace-status-leave" />
      </StatusBarMenu>
      {saveFlow.dialogs}
    </>
  );
}

/** Props of {@link WorkspaceLaunchingStatus}. */
interface WorkspaceLaunchingStatusProps {
  /** The launching workspace's name; empty when it is not listed. */
  name: string;
}

/**
 * The workspace item while a launch runs (#9276): the shared spinner and
 * "Launching “X”…", the on-its-way look of the status bar's monitoring item.
 */
function WorkspaceLaunchingStatus({ name }: WorkspaceLaunchingStatusProps) {
  const text = name
    ? tf("workspace.launching", { name: quoteName(name) })
    : `${t("workspace.state.launching")}…`;
  return (
    <span
      className="status-bar__item status-bar__item--with-icon"
      data-testid="workspace-status-launching"
    >
      <Spinner size="xs" label={null} />
      <span className="status-bar__label">{text}</span>
    </span>
  );
}
