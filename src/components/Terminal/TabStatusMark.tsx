import type { TabStatus } from "@/utils/tabStatus";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { STATUS_ICON } from "./tabStatusIcons";
import "./TabBar.css";

/** Props of {@link TabStatusMark}. */
export interface TabStatusMarkProps {
  status: TabStatus;
  /** The state in words: the mark's tooltip and accessible name. */
  label: string;
  testId?: string;
  /** Extra classes, e.g. the sidebar row's spacing. */
  className?: string;
}

/**
 * A tab's status mark (UX-014): one silhouette per state, coloured per state,
 * named by its tooltip and accessible name. The tab strip and the agent
 * sidebar's session rows (#7498) draw the same mark for the same session.
 */
export function TabStatusMark({ status, label, testId, className }: TabStatusMarkProps) {
  const StatusIcon = STATUS_ICON[status];
  return (
    <span
      className={`tab__state-dot tab__state-dot--${status}${className ? ` ${className}` : ""}`}
      role="img"
      aria-label={label}
      title={label}
      data-testid={testId}
    >
      <StatusIcon
        size={ICON_SIZE.xs}
        aria-hidden
        className={status === "connecting" ? "motion-essential-spinner" : undefined}
      />
    </span>
  );
}
