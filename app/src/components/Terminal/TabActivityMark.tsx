import { ICON_SIZE } from "@/components/ui/iconSize";
import { Tooltip } from "@/components/ui/Tooltip";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { TAB_ACTIVITY_LABELS, type TabActivity } from "./tabActivity";
import "./TabBar.css";

/** Props of {@link TabActivityMark}. */
export interface TabActivityMarkProps {
  activity: TabActivity;
  testId?: string;
  /** Extra classes, e.g. a palette row's spacing. */
  className?: string;
  /**
   * The mark beside words that already say it (a tab-list row's hint): hidden
   * from assistive tech and without a tooltip, so it is not said twice.
   */
  decorative?: boolean;
  /**
   * The mark's name and tooltip when it stands for several tabs (a tab
   * group's chip, #8436: "1 bell, 2 with new output"); a tab's own mark says
   * "Bell rang" or "New output".
   */
  label?: string;
  /**
   * Whether the mark opens its own tooltip (the shared `Tooltip`, #9751).
   * `false` inside a tab: the tab's own tooltip names the activity, so
   * hovering the mark shows that one tooltip, not a second.
   */
  tooltip?: boolean;
}

/**
 * A tab's unseen-activity mark (#8360): a calm dot for output that arrived
 * while the tab was not shown, the ringing bell for a bell (BEL). The tab
 * strip, the tab list and the palette's open-tab rows draw this one mark, with
 * its glyph from `MEANING_ICONS`; it is named by its tooltip and accessible
 * name, so the tab reads "build, New output".
 */
export function TabActivityMark({
  activity,
  testId,
  className,
  decorative = false,
  label: labelProp,
  tooltip = true,
}: TabActivityMarkProps) {
  const Icon = activity === "bell" ? MEANING_ICONS.terminalBell : MEANING_ICONS.newOutput;
  const label = labelProp ?? TAB_ACTIVITY_LABELS[activity];
  const named = decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label };
  const mark = (
    <span
      className={`tab__activity tab__activity--${activity}${className ? ` ${className}` : ""}`}
      {...named}
      data-testid={testId}
      data-activity={activity}
    >
      <Icon size={ICON_SIZE.xs} aria-hidden />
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
