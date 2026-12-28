import type { TabStatus } from "@/utils/tabStatus";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { Tooltip } from "@/components/ui/Tooltip";
import type { SessionEndKind } from "./dropCopy";
import { STATUS_ICON, isCalmSessionEnd, sessionEndMarkIcon } from "./tabStatusIcons";
import "./TabBar.css";

/** Props of {@link TabStatusMark}. */
export interface TabStatusMarkProps {
  status: TabStatus;
  /**
   * How an ended session ended (#8279): its mark then draws the icon and
   * tone the session-end notice draws for the same cause. Ignored while the
   * session has not ended.
   */
  endKind?: SessionEndKind;
  /** The state in words: the mark's tooltip and accessible name. */
  label: string;
  testId?: string;
  /** Extra classes, e.g. the sidebar row's spacing. */
  className?: string;
  /**
   * The mark beside words that already name the state, e.g. a tab-list row
   * or the "N more" button whose own name says it (#7935): hidden from
   * assistive tech and without a tooltip, so the state is not said twice.
   */
  decorative?: boolean;
  /**
   * Whether the mark opens its own tooltip (the shared `Tooltip`, #9751).
   * `false` inside a tab: the tab's own tooltip names its state, so hovering
   * the mark shows that one tooltip, not a second.
   */
  tooltip?: boolean;
}

/**
 * A tab's status mark: one silhouette per state, coloured per state,
 * named by its tooltip (the shared `Tooltip`) and accessible name. An ended session's mark follows
 * its cause (#8279), with the session-end notice's icon and tone. The tab strip and the agent
 * sidebar's session rows (#7498) draw the same mark for the same session,
 * as do the tab list's rows and its "N more" button (#7935).
 */
export function TabStatusMark({
  status,
  endKind,
  label,
  testId,
  className,
  decorative = false,
  tooltip = true,
}: TabStatusMarkProps) {
  const end = endKind && (status === "disconnected" || status === "exited") ? endKind : undefined;
  const StatusIcon = end ? sessionEndMarkIcon(end) : STATUS_ICON[status];
  const endClass = end
    ? ` tab__state-dot--end-${end}${isCalmSessionEnd(end) ? " tab__state-dot--calm" : ""}`
    : "";
  const named = decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label };
  const mark = (
    <span
      className={`tab__state-dot tab__state-dot--${status}${endClass}${className ? ` ${className}` : ""}`}
      {...named}
      data-testid={testId}
    >
      <StatusIcon
        size={ICON_SIZE.xs}
        aria-hidden
        className={status === "connecting" ? "motion-essential-spinner" : undefined}
      />
    </span>
  );
  return decorative || !tooltip ? (
    mark
  ) : (
    <Tooltip content={label} side="bottom">
      {mark}
    </Tooltip>
  );
}
