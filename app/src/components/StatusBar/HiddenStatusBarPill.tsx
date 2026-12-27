import { useAppStore } from "@/store/appStore";
import { useToastHistory } from "@/components/ui/Toast/toastHistory";
import { NotificationBell } from "./NotificationBell";
import { ScheduleStatus, useScheduleStatusShown } from "./ScheduleStatus";
import { AutomationRunStatus, useAutomationRunStatusShown } from "./AutomationRunStatus";
import "./StatusBar.css";

/**
 * The line under Customize layout ▸ Status bar ▸ Visible that says what stays
 * shown while the bar is hidden (#9500): what {@link HiddenStatusBarPill} draws.
 */
export const HIDDEN_STATUS_BAR_HINT =
  "When it is hidden, missed notifications, active schedules and running automations still show at the top right.";

/**
 * The status bar's fallback while the bar is hidden (Customize layout ▸
 * Status bar ▸ Visible off, or the Zen preset, #9500). Three of its items must
 * never vanish with it: the bell's missed count, the only count of a failure
 * raised while away, the Schedules chip, since scheduled runs type into
 * remote hosts unattended, and the Automations chip (#9552), since a running
 * automation types into them too. This pill sits at the trailing end of the
 * terminal toolbar, the window's top-right corner, and draws those items with
 * the very same components as the bar ({@link NotificationBell},
 * {@link ScheduleStatus}, {@link AutomationRunStatus}): same words, same
 * marks, same clicks. It renders nothing while the bar is shown, and nothing when
 * nothing is missed, no schedule is on and no automation runs.
 */
export function HiddenStatusBarPill() {
  const statusBarVisible = useAppStore((s) => s.layoutConfig.statusBarVisible);
  const { missed } = useToastHistory();
  const schedulesShown = useScheduleStatusShown();
  const automationsShown = useAutomationRunStatusShown();
  if (statusBarVisible) return null;
  if (missed === 0 && !schedulesShown && !automationsShown) return null;
  return (
    <div className="status-bar-pill" role="group" aria-label="Status" data-testid="status-bar-pill">
      {missed > 0 && <NotificationBell />}
      {schedulesShown && <ScheduleStatus />}
      {automationsShown && <AutomationRunStatus />}
    </div>
  );
}
