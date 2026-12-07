import React from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { ResponsiveToolbar, Tooltip } from "@/components/ui";
import type { ToolbarAction } from "@/components/ui";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Shared collapsible group header for the connection sidebar (UISF-019).
 *
 * The Connections and Remote Agents section headers in `ConnectionList` were
 * near-identical markup: a `connection-list__group-header` row holding a
 * `connection-list__group-toggle` button (chevron + sentence-case title, with
 * `aria-expanded`) and a trailing `connection-list__group-actions` slot of ghost
 * buttons. This component owns that shell so the two headers stop hand-rolling
 * the same DOM; the caller passes the title, the expanded state, the toggle
 * handler, and the action buttons.
 *
 * The BEM classes are unchanged (they are shared with `AgentNode`'s per-agent
 * header and keyed off by CSS + tests), so the rendered header is byte-identical
 * to the previous inline markup.
 */
export interface SidebarGroupHeaderProps {
  /** Section label (sentence case, #5848). */
  title: React.ReactNode;
  /** Whether the group is expanded — drives the chevron and `aria-expanded`. */
  expanded: boolean;
  /** Toggle the group's collapsed state. */
  onToggle: () => void;
  /**
   * Action controls rendered in the trailing `group-actions` slot. Pass a
   * {@link ToolbarAction} array to make them width-responsive (#4709): they
   * stay icon buttons while they all fit beside the title; below that the
   * `primary` action stays and the rest move into one overflow "…" menu
   * (#4824), instead of clipping in a narrow sidebar.
   */
  actions?: React.ReactNode | ToolbarAction[];
  /** Accessible name of the responsive action group (array `actions` only). */
  actionsLabel?: string;
  /**
   * One sentence on what the group is for (#6580). Shown as the title's
   * tooltip and given as the toggle's accessible description, so the label
   * explains itself while the group is collapsed.
   */
  hint?: string;
  /** `data-testid` for the header wrapper. */
  headerTestId?: string;
  /** `data-testid` for the toggle button. */
  toggleTestId?: string;
}

/**
 * Width (px) kept for the chevron + a few letters of the title before the
 * responsive actions start collapsing into the overflow menu.
 */
const GROUP_TITLE_MIN_WIDTH = 80;

/** The collapsible section header shared by the connection sidebar groups. */
export function SidebarGroupHeader({
  title,
  expanded,
  onToggle,
  actions,
  headerTestId,
  toggleTestId,
  actionsLabel,
  hint,
}: SidebarGroupHeaderProps) {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const button = (
    // eslint-disable-next-line jsx-a11y/role-supports-aria-props -- aria-description is an ARIA 1.3 global attribute the lint does not know yet; it carries the hint like every sidebar row's tooltip (rowTooltipDescription)
    <button
      className="ui-section-label connection-list__group-toggle"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-description={hint}
      data-testid={toggleTestId}
    >
      <Chevron
        size={ICON_SIZE.md}
        className="connection-tree__chevron"
        aria-hidden
        data-testid={toggleTestId ? `${toggleTestId}-chevron` : undefined}
      />
      <span className="connection-list__group-title">{title}</span>
    </button>
  );
  const tip = hint ? (
    <Tooltip
      content={hint}
      side="top"
      align="start"
      data-testid={headerTestId ? `${headerTestId}-hint` : undefined}
    >
      {button}
    </Tooltip>
  ) : (
    button
  );
  // A section of the sidebar view (whose title is the h2), so heading
  // navigation can jump to it (#6598). The heading holds the disclosure
  // button, as in the WAI accordion pattern.
  const toggle = <h3 className="connection-list__group-heading">{tip}</h3>;
  if (Array.isArray(actions)) {
    return (
      <ResponsiveToolbar
        className="connection-list__group-header"
        data-testid={headerTestId}
        aria-label={actionsLabel ?? "Section actions"}
        leading={toggle}
        leadingMinWidth={GROUP_TITLE_MIN_WIDTH}
        overflowLabel={actionsLabel ? `More ${actionsLabel.toLowerCase()}` : undefined}
        overflowTestId={headerTestId ? `${headerTestId}-overflow` : undefined}
        actions={actions}
      />
    );
  }
  return (
    <div className="connection-list__group-header" data-testid={headerTestId}>
      {toggle}
      {actions !== undefined && <div className="connection-list__group-actions">{actions}</div>}
    </div>
  );
}
