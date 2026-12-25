import React from "react";
import { ChevronRight } from "lucide-react";
import { ResponsiveToolbar, Tooltip, TruncatedText } from "@/components/ui";
import type { ToolbarAction, ToolbarMenuEntry } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./SidebarSectionHeader.css";

/** The disclosure state of a collapsible section. */
export interface SidebarSectionCollapse {
  /** Whether the section's content shows. */
  expanded: boolean;
  /** Show or hide the content. */
  onToggle: () => void;
  /** Id of the content element, named by `aria-controls` while it is shown. */
  controls: string;
  /** `data-testid` of the disclosure button (and `<testId>-chevron` of its chevron). */
  testId?: string;
}

/**
 * A section header that is itself a row of a roving tree (Services' groups):
 * the header is the `treeitem`, so the arrow keys reach it with the rows.
 */
export interface SidebarSectionTreeItem {
  /** The roving navigation's ref for the row. */
  ref: (el: HTMLDivElement | null) => void;
  /** The roving navigation's props for the row (tabIndex, role, key handling). */
  props: React.HTMLAttributes<HTMLDivElement>;
}

/**
 * Props for {@link SidebarSectionHeader}. The header is a ref-forwarding element
 * so a caller can measure it (e.g. with `useElementWidth`).
 */
export interface SidebarSectionHeaderProps {
  /** Section title (sentence case, #5848). */
  title: React.ReactNode;
  /** Optional leading icon (decorative). */
  icon?: React.ReactNode;
  /** Optional count, shown after the title as " (n)". */
  count?: number;
  /** Optional suffix shown after the title (and count), truncating with it. */
  suffix?: React.ReactNode;
  /**
   * One sentence on what the section is for (#6580): the title's tooltip and
   * the toggle's accessible description, so it explains itself while closed.
   */
  hint?: string;
  /**
   * Make the section collapsible (#5818): the title becomes a disclosure button
   * with the one chevron. The section's content is the caller's to render.
   */
  collapse?: SidebarSectionCollapse;
  /**
   * Trailing controls. A {@link ToolbarAction} array makes them
   * width-responsive (#4709): they stay buttons while they fit beside the
   * title, else fold into one "…" menu. Other content never shrinks or clips.
   */
  actions?: React.ReactNode | ToolbarAction[];
  /**
   * The section's own tools, always in the header's one "…" menu (with array
   * or no `actions`; #8180), as `SidebarToolbar`'s `menuEntries`. A
   * destructive one (Clear history…) goes here with `danger`, never as an
   * inline button: a section header follows the toolbar rules, so its right
   * edge is never a lone trash button.
   */
  menuEntries?: ToolbarMenuEntry[];
  /** Accessible name of the responsive action group (array `actions` only). */
  actionsLabel?: string;
  /** The header is a row of a roving tree (see {@link SidebarSectionTreeItem}). */
  treeItem?: SidebarSectionTreeItem;
  /** `tabIndex` of the heading, so a script can move the focus to it. */
  headingTabIndex?: number;
  /** `data-testid` of the heading. */
  headingTestId?: string;
  /** Extra class(es) for the header element. */
  className?: string;
  /** `data-testid` of the header element. */
  "data-testid"?: string;
}

/**
 * Width (px) kept for the chevron and a few letters of the title before
 * responsive actions start folding into the "…" menu.
 */
const TITLE_MIN_WIDTH = 80;

/** The one chevron of a collapsible section: points right, turns down when open. */
function SectionChevron({ open, testId }: { open: boolean; testId?: string }) {
  return (
    <ChevronRight
      size={ICON_SIZE.sm}
      aria-hidden="true"
      data-testid={testId}
      className={
        open
          ? "sidebar-section-header__chevron sidebar-section-header__chevron--open"
          : "sidebar-section-header__chevron"
      }
    />
  );
}

/** Keys that open or close a header that is a tree row. */
function treeToggleKey(e: React.KeyboardEvent, open: boolean): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  return e.key === " " || (e.key === "ArrowLeft" && open) || (e.key === "ArrowRight" && !open);
}

/**
 * The one sidebar section header (#7904): every collapsible or plain section
 * of every sidebar view (Saved, Remote agents, Favorites, All automations,
 * History, Schedules, Services' groups, Network tools' and Plugins' sections).
 * A sentence-case title that takes the leftover width and ellipsizes (full
 * title in a tooltip), an optional count, hint and leading icon, the one
 * chevron, and trailing controls that keep their size or fold responsively.
 */
export const SidebarSectionHeader = React.forwardRef<HTMLElement, SidebarSectionHeaderProps>(
  function SidebarSectionHeader(props, ref) {
    const {
      title,
      icon,
      count,
      suffix,
      hint,
      collapse,
      actions,
      menuEntries,
      actionsLabel,
      treeItem,
      headingTabIndex,
      headingTestId,
      className,
      "data-testid": testId,
    } = props;
    const label = (
      <>
        {icon}
        <TruncatedText className="sidebar-section-header__text">
          {title}
          {count !== undefined && ` (${count})`}
          {suffix}
        </TruncatedText>
      </>
    );
    const classes = ["sidebar-section-header", className ?? ""].filter(Boolean).join(" ");

    if (treeItem && collapse) {
      // A row of a roving tree: the row itself is the disclosure.
      const { onKeyDown, ...rowProps } = treeItem.props;
      return (
        <Tooltip content={hint} side="right" disabled={!hint}>
          {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the roving nav's props make this a focusable treeitem; the lint cannot see through the spread */}
          <div
            ref={(el) => {
              treeItem.ref(el);
              if (typeof ref === "function") ref(el);
              else if (ref) ref.current = el;
            }}
            {...rowProps}
            className={`${classes} sidebar-section-header--tree-item`}
            aria-expanded={collapse.expanded}
            onClick={collapse.onToggle}
            onKeyDown={(e) => {
              if (treeToggleKey(e, collapse.expanded)) {
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) collapse.onToggle();
                return;
              }
              onKeyDown?.(e);
            }}
            data-testid={collapse.testId ?? testId}
          >
            <span className="ui-section-label sidebar-section-header__title">
              <SectionChevron
                open={collapse.expanded}
                testId={collapse.testId ? `${collapse.testId}-chevron` : undefined}
              />
              {label}
            </span>
            {actions != null && !Array.isArray(actions) && (
              <span className="sidebar-section-header__actions">{actions}</span>
            )}
          </div>
        </Tooltip>
      );
    }

    const titleEl = collapse ? (
      // eslint-disable-next-line jsx-a11y/role-supports-aria-props -- aria-description is an ARIA 1.3 global attribute the lint does not know yet; it carries the hint like every sidebar row's tooltip
      <button
        type="button"
        className="ui-section-label sidebar-section-header__title sidebar-section-header__toggle"
        aria-expanded={collapse.expanded}
        aria-controls={collapse.expanded ? collapse.controls : undefined}
        aria-description={hint}
        onClick={collapse.onToggle}
        data-testid={collapse.testId}
      >
        <SectionChevron
          open={collapse.expanded}
          testId={collapse.testId ? `${collapse.testId}-chevron` : undefined}
        />
        {label}
      </button>
    ) : (
      <span className="ui-section-label sidebar-section-header__title">{label}</span>
    );
    const tipped = hint ? (
      <Tooltip
        content={hint}
        side="top"
        align="start"
        data-testid={testId ? `${testId}-hint` : undefined}
      >
        {titleEl}
      </Tooltip>
    ) : (
      titleEl
    );
    // A section of the sidebar view (whose title is the h2), so heading
    // navigation can jump to it (#6598). The heading holds the disclosure
    // button, as in the WAI accordion pattern.
    const heading = (
      <h3
        className="sidebar-section-header__heading"
        tabIndex={headingTabIndex}
        data-testid={headingTestId}
      >
        {tipped}
      </h3>
    );

    // The header only groups the heading and its tools; `role="none"` keeps it
    // out of the landmark list, where an unnamed header is noise (#8594).
    const hasMenu = menuEntries !== undefined && menuEntries.length > 0;
    if (Array.isArray(actions) || hasMenu) {
      return (
        <header ref={ref} role="none" className={classes} data-testid={testId}>
          <ResponsiveToolbar
            className="sidebar-section-header__toolbar"
            aria-label={actionsLabel ?? "Section actions"}
            leading={heading}
            leadingMinWidth={TITLE_MIN_WIDTH}
            overflowLabel={actionsLabel ? `More ${actionsLabel.toLowerCase()}` : undefined}
            overflowTestId={testId ? `${testId}-overflow` : undefined}
            overflowMenuTestId={testId ? `${testId}-overflow-menu` : undefined}
            actions={Array.isArray(actions) ? actions : []}
            menuEntries={menuEntries}
          />
        </header>
      );
    }
    return (
      <header ref={ref} role="none" className={classes} data-testid={testId}>
        {heading}
        {actions != null && <span className="sidebar-section-header__actions">{actions}</span>}
      </header>
    );
  }
);
