import type React from "react";
import { Play, Check } from "lucide-react";
import {
  Button,
  DeleteMenuItem,
  MoveMenuItems,
  DuplicateMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  RenameMenuItem,
  RowMenu,
  Spinner,
  Tooltip,
  type InlineRenameInputProps,
} from "@/components/ui";
import { SidebarListItem } from "@/components/SidebarListItem";
import { useReorderRow } from "@/hooks/useListReorder";
import { WorkspaceSummary } from "@/types/workspace";
import { t, tf } from "@/i18n/catalog";
import { localKeyShortcut } from "@/services/localKeys";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * The workspace row's tooltip lines (#5770): how many tabs it opens, and in
 * how many groups. The row shows only the name and the description.
 */
export function workspaceRowTooltip(workspace: WorkspaceSummary, active = false): string[] {
  const count = workspace.connectionCount;
  // The active workspace says so first (#6523): the open tabs come from it.
  const lines = active ? [t("workspace.tooltip.active")] : [];
  if (count === 0) return lines;
  return [
    ...lines,
    workspace.groupCount && workspace.groupCount > 1
      ? tf("workspace.tooltip.tabsInGroups", { count, groups: workspace.groupCount })
      : tf(count === 1 ? "workspace.tooltip.tab" : "workspace.tooltip.tabs", { count }),
  ];
}

interface WorkspaceListItemProps {
  workspace: WorkspaceSummary;
  onLaunch: (workspaceId: string) => void;
  onEdit: (workspaceId: string) => void;
  /** Rename it in place (F2, the menu's Rename). */
  onRename: (workspaceId: string) => void;
  onDuplicate: (workspaceId: string) => void;
  onDelete: (workspaceId: string) => void;
  /**
   * True while any workspace launch is in flight. The Launch control is disabled
   * and double-click is suppressed so a second press cannot start a concurrent
   * launch (#1146).
   */
  launchDisabled?: boolean;
  /**
   * The open tabs come from this workspace (#6523): the row is marked with a
   * check and "Active", and carries `aria-current` (#7905: a marker, not a
   * second selection style).
   */
  active?: boolean;
  /** It was just saved from its editor: the shared just-saved mark (#8029). */
  justSaved?: boolean;
  /** Roving-tabindex ref wiring the row into the sidebar's keyboard navigation. */
  rowRef?: (el: HTMLDivElement | null) => void;
  /** Roving-tabindex row props (role, tabIndex, aria-level, onFocus) for keyboard nav. */
  rowProps?: React.HTMLAttributes<HTMLDivElement>;
  /** The inline rename field while the row is being renamed (#7908). */
  rename?: InlineRenameInputProps;
  /** Move it one row up (`-1`) or down (`1`) in the user's order (#7906). */
  onMove?: (workspaceId: string, delta: -1 | 1) => void;
  /** Whether it can move up / down (the first / last row cannot). */
  canMove?: (workspaceId: string, delta: -1 | 1) => boolean;
}

/** The drag type of a workspace row (#7906). */
export const WORKSPACE_REORDER_TYPE = "workspace";

export function WorkspaceListItem({
  workspace,
  onLaunch,
  onEdit,
  onRename,
  onDuplicate,
  onDelete,
  launchDisabled = false,
  active = false,
  justSaved = false,
  rowRef,
  rowProps,
  rename,
  onMove,
  canMove,
}: WorkspaceListItemProps) {
  const id = workspace.id;
  // The shared reorder row (#7906): drag it onto another workspace to put it
  // there, as in Connections. Not while its name is being edited.
  const reorder = useReorderRow({
    id,
    type: WORKSPACE_REORDER_TYPE,
    disabled: rename !== undefined,
  });
  // One item list for the right-click menu, "…" and Shift+F10 (#7908). Launch
  // stays on the row as its run control.
  const menu = (
    <>
      <MenuItem
        icon={<Play size={ICON_SIZE.sm} />}
        disabled={launchDisabled}
        shortcut={localKeyShortcut("listRow", "activate")}
        onSelect={() => onLaunch(id)}
        data-testid={`workspace-menu-launch-${id}`}
      >
        Launch
      </MenuItem>
      <MenuSeparator />
      <EditMenuItem onSelect={() => onEdit(id)} testId={`workspace-edit-${id}`} />
      <RenameMenuItem onSelect={() => onRename(id)} testId={`workspace-rename-${id}`} />
      <DuplicateMenuItem onSelect={() => onDuplicate(id)} testId={`workspace-duplicate-${id}`} />
      {onMove && (
        <MoveMenuItems
          onMove={(delta) => onMove(id, delta)}
          canMoveUp={canMove?.(id, -1) ?? true}
          canMoveDown={canMove?.(id, 1) ?? true}
          testIdOf={(d) => `workspace-move-${d}-${id}`}
        />
      )}
      <DeleteMenuItem onSelect={() => onDelete(id)} testId={`workspace-delete-${id}`} />
    </>
  );
  return (
    <RowMenu
      items={menu}
      label={tf("rowMenu.more", { name: workspace.name })}
      buttonTestId={`workspace-more-${id}`}
      disabled={rename !== undefined}
    >
      {(more) => (
        <SidebarListItem
          ref={rowRef}
          {...rowProps}
          reorder={reorder}
          rename={rename}
          className={active ? "workspace-list-item--active" : undefined}
          active={active}
          justSaved={justSaved}
          data-active={active ? "true" : undefined}
          testId={`workspace-item-${workspace.id}`}
          nameTestId={`workspace-name-${workspace.id}`}
          name={workspace.name}
          nameSuffix={
            active && (
              <span
                className="workspace-list-item__active"
                data-testid={`workspace-active-${workspace.id}`}
              >
                <Check size={ICON_SIZE.xs} aria-hidden="true" />
                {t("workspace.activeMarker")}
              </span>
            )
          }
          onDoubleClick={() => {
            if (!launchDisabled) onLaunch(workspace.id);
          }}
          primaryAction={
            <Tooltip content={launchDisabled ? "Launching…" : "Launch"} side="top">
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                aria-label="Launch"
                data-testid={`workspace-launch-${id}`}
                disabled={launchDisabled}
                icon={
                  launchDisabled ? <Spinner size="xs" label={null} /> : <Play size={ICON_SIZE.xs} />
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onLaunch(id);
                }}
              />
            </Tooltip>
          }
          primaryActionTestId={`workspace-primary-${id}`}
          moreActionsLabel={tf("rowMenu.more", { name: workspace.name })}
          actions={more}
          description={workspace.description}
          descriptionTestId={`workspace-description-${workspace.id}`}
          tooltip={workspaceRowTooltip(workspace, active)}
          tooltipTestId={`workspace-tooltip-${workspace.id}`}
        />
      )}
    </RowMenu>
  );
}
