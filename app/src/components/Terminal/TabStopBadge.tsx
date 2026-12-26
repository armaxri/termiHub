import type { ReactNode } from "react";
import { TabBadgeMenu } from "./TabBadgeMenu";
import "./TabStopBadge.css";

/** Props of {@link TabStopBadge}. */
export interface TabStopBadgeProps {
  /** What runs, as the badge's accessible name and tooltip: "Recording what you type here". */
  label: string;
  /** The menu's stop action: "Stop recording". */
  stopLabel: string;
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
 * image inside the tab; a click selects the tab and opens the shared badge
 * menu (#9033), which says what runs and offers the stop. Keyboard users stop
 * it in the toolbar or the tab's context menu.
 */
export function TabStopBadge({
  label,
  stopLabel,
  icon,
  className,
  testId,
  onStop,
}: TabStopBadgeProps) {
  return (
    <TabBadgeMenu
      label={label}
      tooltip={label}
      className={`tab__stop-badge ${className}`}
      testId={testId}
      action={onStop ? { label: stopLabel, danger: true, onSelect: onStop } : undefined}
    >
      {icon}
    </TabBadgeMenu>
  );
}
