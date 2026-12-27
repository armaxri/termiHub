import { useAppStore } from "@/store/appStore";
import { useToastHistory } from "@/components/ui/Toast/toastHistory";
import { NotificationBell } from "./NotificationBell";
import { ScheduleStatus, useScheduleStatusShown } from "./ScheduleStatus";
import "./StatusBar.css";

/**
 * The line under Customize layout ▸ Status bar ▸ Visible that says what stays
 * shown while the bar is hidden (#9500): what {@link HiddenStatusBarPill} draws.
 */
export const HIDDEN_STATUS_BAR_HINT =
  "When it is hidden, missed notifications and active schedules still show at the top right.";

/**
 * The status bar's fallback while the bar is hidden (Customize layout ▸
 * Status bar ▸ Visible off, or the Zen preset, #9500). Two of its items must
 * never vanish with it: the bell's missed count, the only count of a failure
 * raised while away, and the Schedules chip, since scheduled runs type into
 * remote hosts unattended. This pill sits at the trailing end of the terminal
 * toolbar, the window's top-right corner, and draws those two items with the very same components as the bar
 * ({@link NotificationBell}, {@link ScheduleStatus}): same words, same marks,
 * same clicks. It renders nothing while the bar is shown, and nothing when
 * nothing is missed and no schedule is on.
 */
export function HiddenStatusBarPill() {
  const statusBarVisible = useAppStore((s) => s.layoutConfig.statusBarVisible);
  const { missed } = useToastHistory();
  const schedulesShown = useScheduleStatusShown();
  if (statusBarVisible) return null;
  if (missed === 0 && !schedulesShown) return null;
  return (
    <div className="status-bar-pill" role="group" aria-label="Status" data-testid="status-bar-pill">
      {missed > 0 && <NotificationBell />}
      {schedulesShown && <ScheduleStatus />}
    </div>
  );
}
