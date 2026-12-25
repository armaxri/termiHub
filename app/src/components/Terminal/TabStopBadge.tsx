import type { ReactNode } from "react";
import { Tooltip } from "@/components/ui";
import "./TabStopBadge.css";

/** Props of {@link TabStopBadge}. */
export interface TabStopBadgeProps {
  /** What runs, as the badge's accessible name: "Recording what you type here". */
  label: string;
  /** The tooltip; names the click: "… Click to stop." */
  tooltip: string;
  /** The capture's glyph, decorative (`aria-hidden`). */
  icon: ReactNode;
  /** The kind's class, which gives its colour (`tab__stop-badge` gives the rest). */
  className: string;
  testId: string;
  onStop?: () => void;
}

/**
 * The one look and behaviour of a tab's "something captures this tab" mark
 * (#5818 slice 8, #8817): recording and session logging alike. A labelled
 * image inside the tab, clickable with the pointer to stop; not a nested
 * button (a focusable control inside `role="tab"` is invalid), so keyboard
 * users stop it in the toolbar or the tab's context menu.
 */
export function TabStopBadge({
  label,
  tooltip,
  icon,
  className,
  testId,
  onStop,
}: TabStopBadgeProps) {
  return (
    <Tooltip content={tooltip} side="bottom">
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- a pointer shortcut on a labelled image inside role="tab" (no nested control); keyboard users use the tab's context menu (Stop …) */}
      <span
        className={`tab__stop-badge ${className}`}
        role="img"
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation();
          onStop?.();
        }}
        data-testid={testId}
      >
        {icon}
      </span>
    </Tooltip>
  );
}
