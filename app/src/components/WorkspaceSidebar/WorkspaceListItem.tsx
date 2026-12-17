import type React from "react";
import { Play, Pencil, Copy, Trash2, Check } from "lucide-react";
import { Button, Tooltip, Spinner } from "@/components/ui";
import { SidebarListItem } from "@/components/SidebarListItem";
import { WorkspaceSummary } from "@/types/workspace";
import { t, tf } from "@/i18n/catalog";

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
  /** Roving-tabindex ref wiring the row into the sidebar's keyboard navigation. */
  rowRef?: (el: HTMLDivElement | null) => void;
  /** Roving-tabindex row props (role, tabIndex, aria-level, onFocus) for keyboard nav. */
  rowProps?: React.HTMLAttributes<HTMLDivElement>;
}

export function WorkspaceListItem({
  workspace,
  onLaunch,
  onEdit,
  onDuplicate,
  onDelete,
  launchDisabled = false,
  active = false,
  rowRef,
  rowProps,
}: WorkspaceListItemProps) {
  return (
    <SidebarListItem
      ref={rowRef}
      {...rowProps}
      className={active ? "workspace-list-item--active" : undefined}
      active={active}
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
      actions={
        <>
          <Tooltip content={launchDisabled ? "Launching…" : "Launch"} side="top">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label="Launch"
              data-testid={`workspace-launch-${workspace.id}`}
              disabled={launchDisabled}
              icon={
                launchDisabled ? <Spinner size="xs" label={null} /> : <Play size={ICON_SIZE.xs} />
              }
              onClick={(e) => {
                e.stopPropagation();
                onLaunch(workspace.id);
              }}
            />
          </Tooltip>
          <Tooltip content="Edit" side="top">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label="Edit"
              data-testid={`workspace-edit-${workspace.id}`}
              icon={<Pencil size={ICON_SIZE.xs} />}
              onClick={(e) => {
                e.stopPropagation();
                onEdit(workspace.id);
              }}
            />
          </Tooltip>
          <Tooltip content="Duplicate" side="top">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label="Duplicate"
              data-testid={`workspace-duplicate-${workspace.id}`}
              icon={<Copy size={ICON_SIZE.xs} />}
              onClick={(e) => {
                e.stopPropagation();
                onDuplicate(workspace.id);
              }}
            />
          </Tooltip>
          <Tooltip content="Delete" side="top">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label="Delete"
              data-testid={`workspace-delete-${workspace.id}`}
              icon={<Trash2 size={ICON_SIZE.xs} />}
              onClick={(e) => {
                e.stopPropagation();
                onDelete(workspace.id);
              }}
            />
          </Tooltip>
        </>
      }
      description={workspace.description}
      descriptionTestId={`workspace-description-${workspace.id}`}
      tooltip={workspaceRowTooltip(workspace, active)}
      tooltipTestId={`workspace-tooltip-${workspace.id}`}
    />
  );
}
