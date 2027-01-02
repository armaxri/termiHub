import React from "react";
import { ResponsiveToolbar } from "@/components/ui";
import type { ToolbarAction, ToolbarMenuEntry } from "@/components/ui";
import "./SidebarToolbar.css";

/**
 * Shared sidebar toolbar (actions bar) chrome.
 *
 * Every management sidebar opens with a top actions row — a flex strip of ghost
 * buttons (New / Record / export / import) sitting above the list, with a
 * bottom border. Each sidebar used to hand-roll this as its own
 * `X-sidebar__actions` div plus a near-identical per-file CSS rule
 * (`display: flex; padding: 4px 8px; gap: 4px; border-bottom`). This component
 * owns that shell so the sidebars stop duplicating — and drifting — the same
 * markup and layout; callers pass the action buttons as `children`.
 *
 * Width-responsive (#4709): pass `actions` (not `children`) and the strip is a
 * {@link ResponsiveToolbar} — labelled buttons while they all fit, otherwise the
 * `primary` action next to a single overflow "…" menu holding the rest (#4824) —
 * so no control is ever clipped or hidden in a narrow sidebar. `children` remains for
 * content that is not a list of actions; it renders verbatim, and never next to
 * `actions`.
 *
 * One layout for every view (#8144): **New…** first, the other actions after
 * it, and at most one "…" at the right edge. That "…" holds both the actions
 * that do not fit and the list's own tools (`menuEntries`, e.g. a foldered
 * list's Collapse all, #7907), so a view never shows two "…" side by side. A
 * view with no action of its own (Recent) shows just that "…" (#8160) — the
 * right edge is never a lone icon-only or destructive button.
 *
 * `leading` puts a control in front of the actions, taking the strip's free
 * width: Recent's open quick-connect field takes the place of its "Quick
 * connect…" action there, beside the one "…" (#8179). `below` puts a full-width
 * row under the controls, such as that field's error line (#10255).
 */
export interface SidebarToolbarProps {
  /** Free-form content laid out in the strip (prefer `actions`). */
  children?: React.ReactNode;
  /** The actions, in priority order; makes the strip width-responsive. */
  actions?: ToolbarAction[];
  /** Accessible name of the action group (with `actions`). */
  "aria-label"?: string;
  /** Accessible name of the overflow "…" trigger (with `actions`). */
  overflowLabel?: string;
  /** `data-testid` of the overflow "…" trigger (with `actions`). */
  overflowTestId?: string;
  /** `data-testid` of the overflow "…" menu's content (with `actions`). */
  overflowMenuTestId?: string;
  /**
   * The list's own tools, always in the one "…" menu after any folded actions
   * (with `actions`; #8144). With them the "…" shows at every width.
   */
  menuEntries?: ToolbarMenuEntry[];
  /** Content before the actions that takes the free width (with `actions`). */
  leading?: React.ReactNode;
  /**
   * A full-width row under the strip's controls (with `actions`; #10255), such
   * as `leading`'s error line, so the field and the "…" keep their row.
   */
  below?: React.ReactNode;
  /**
   * `align-items` override. Default is the flex initial (`stretch`); pass
   * `"center"` to vertically centre controls of differing heights.
   */
  align?: "center";
  /** Optional extra class(es) appended to the shared `sidebar-toolbar` class. */
  className?: string;
  /** Optional `data-testid` for the toolbar wrapper. */
  "data-testid"?: string;
}

/** The top actions strip shared by the management sidebars. */
export function SidebarToolbar({
  children,
  actions,
  "aria-label": ariaLabel,
  overflowLabel,
  overflowTestId,
  overflowMenuTestId,
  menuEntries,
  leading,
  below,
  align,
  className,
  "data-testid": testId,
}: SidebarToolbarProps) {
  const classes = ["sidebar-toolbar"];
  if (align === "center") classes.push("sidebar-toolbar--align-center");
  if (className) classes.push(className);
  if (actions) {
    return (
      <ResponsiveToolbar
        actions={actions}
        aria-label={ariaLabel ?? "Actions"}
        overflowLabel={overflowLabel}
        overflowTestId={overflowTestId}
        overflowMenuTestId={overflowMenuTestId}
        menuEntries={menuEntries}
        leading={leading}
        below={below}
        className={classes.join(" ")}
        data-testid={testId}
      />
    );
  }
  return (
    <div className={classes.join(" ")} data-testid={testId}>
      {children}
    </div>
  );
}
